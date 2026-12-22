import cors from "cors";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import express, { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { DockLiteAuth } from "./auth/middleware";
import { createContainersRouter } from "./routes/containers";
import { createDiskUsageRouter } from "./routes/disk-usage";
import { createEngineRouter } from "./routes/engine";
import { createEventsRouter } from "./routes/events";
import { createImagesRouter } from "./routes/images";
import { createLogsRouter } from "./routes/logs";
import { createNetworksRouter } from "./routes/networks";
import { createVolumesRouter } from "./routes/volumes";
import { BackendError } from "./types";
import { EngineManager } from "./engine-manager";
import { createAuthRouter } from "./routes/auth";
import { isLoopbackOrigin, requireTrustedOrigin } from "./http/origin";
import { requestLog } from "./http/request-log";
import { createClientErrorsRouter } from "./routes/client-errors";

export interface CreateAppOptions {
  auth?: DockLiteAuth;
  sameOriginMode?: boolean;
  staticDir?: string | null;
  // Invoked after the /api/shutdown response has flushed, to stop the process.
  // Optional so tests (and any embedding without a lifecycle owner) can omit it.
  onShutdown?: () => void;
}

export function createApp(engine: EngineManager, options: CreateAppOptions = {}) {
  const app = express();
  const auth = options.auth ?? new DockLiteAuth();
  const sameOriginMode = options.sameOriginMode ?? false;
  const resolveBackend = (revision?: string) => engine.getActiveBackend(revision);

  // Before CORS: CORS is not mounted in sameOriginMode, and never applies to
  // simple cross-origin POSTs at all. This is the CSRF gate for both modes.
  app.use("/api", requireTrustedOrigin);

  if (!sameOriginMode) {
    app.use(
      cors({
        origin(origin, callback) {
          if (isLoopbackOrigin(origin)) {
            callback(null, true);
            return;
          }

          callback(new Error("Origin is not allowed by DockLite"));
        },
      }),
    );
  }

  // After the origin gates, so requests rejected there never reach the log.
  app.use("/api", requestLog());
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_request, response) => {
    response.json({ ok: true });
  });

  app.use("/api/auth", createAuthRouter(auth));
  app.use("/api/engine", auth.requireAuth(), createEngineRouter(engine));
  // Before the containers mount: its requireAuth would spend the single-use stream ticket first.
  app.use("/api", createLogsRouter(resolveBackend, auth));
  app.use("/api", createEventsRouter(resolveBackend, auth));
  app.use("/api/containers", auth.requireAuth(), createContainersRouter(resolveBackend));
  app.use("/api/images", auth.requireAuth(), createImagesRouter(resolveBackend));
  app.use("/api/volumes", auth.requireAuth(), createVolumesRouter(resolveBackend));
  app.use("/api/networks", auth.requireAuth(), createNetworksRouter(resolveBackend));
  app.use("/api/disk-usage", auth.requireAuth(), createDiskUsageRouter(resolveBackend));
  app.use("/api/client-errors", auth.requireAuth(), createClientErrorsRouter());

  // Quit the app: stop the background server on the user's request. Auth-gated —
  // any caller that can authenticate here already has full Docker control, so
  // stopping the GUI grants no extra power. dockerd is separate and unaffected.
  app.post("/api/shutdown", auth.requireAuth(), (_request, response) => {
    response.on("finish", () => options.onShutdown?.());
    response.status(202).json({ stopping: true });
  });

  const staticDir = options.staticDir ? resolve(options.staticDir) : null;
  const indexHtmlPath = staticDir ? resolve(staticDir, "index.html") : null;

  if (sameOriginMode && staticDir && indexHtmlPath && existsSync(indexHtmlPath)) {
    // Vite fingerprints everything under assets/, so those can be cached forever;
    // everything else (index.html, favicon) must be revalidated on each load.
    const assetsPrefix = resolve(staticDir, "assets") + sep;
    app.get(/^\/assets\/[\w.-]+\.(?:js|css)$/, (req, res, next) => {
      const file = resolve(staticDir, "." + req.path);
      res.vary("Accept-Encoding");
      if (!req.get("Accept-Encoding") || !file.startsWith(assetsPrefix)) return next();
      const encoding = req.acceptsEncodings("br", "gzip", "identity");
      if (encoding !== "br" && encoding !== "gzip") return next();
      const suffix = encoding === "br" ? ".br" : ".gz";
      if (!existsSync(file + suffix)) return next();
      res.type(file.endsWith(".css") ? "css" : "js").set("Content-Encoding", encoding);
      // Relative to root: an absolute path through a dot directory (~/.local) is refused as a dotfile.
      res.sendFile(req.path.slice(1) + suffix, {
        root: staticDir,
        maxAge: "1y",
        immutable: true,
      });
    });
    app.use(
      express.static(staticDir, {
        setHeaders(response, filePath) {
          response.setHeader(
            "Cache-Control",
            filePath.startsWith(assetsPrefix) ? "public, max-age=31536000, immutable" : "no-cache",
          );
        },
      }),
    );
    app.get(/^(?!\/api\/).*/, (_request, response) => {
      response.setHeader("Cache-Control", "no-cache");
      response.sendFile("index.html", { root: staticDir });
    });
  }

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof ZodError) {
      response.status(400).json({
        error: {
          code: "invalid_request",
          message: "Request validation failed",
          details: error.issues.map((issue) => issue.message).join(", "),
        },
      });
      return;
    }

    if (error instanceof BackendError) {
      response.status(error.status).json({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      });
      return;
    }

    const message = error instanceof Error ? error.message : "Unexpected server error";

    response.status(500).json({
      error: {
        code: "internal_error",
        message,
      },
    });
  };

  app.use(errorHandler);

  return app;
}
