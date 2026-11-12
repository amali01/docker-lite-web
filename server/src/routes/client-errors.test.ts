import { ZodError } from "zod";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientErrorsRouter } from "./client-errors";

function createTestApp(now?: () => number) {
  const app = express();
  app.use(express.json());
  app.use("/api/client-errors", createClientErrorsRouter(now));
  app.use(((error, _req, res, _next) => {
    res.status(error instanceof ZodError ? 400 : 500).end();
  }) satisfies express.ErrorRequestHandler);
  return app;
}

const valid = { kind: "error", message: "boom", stack: "Error: boom\n  at a\n  at b", url: "/containers" };

describe("POST /api/client-errors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs a valid report and answers 204", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await request(createTestApp()).post("/api/client-errors").send(valid);
    expect(response.status).toBe(204);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toMatch(/^\[client-error\] error boom @ \/containers\n/);
    expect(error.mock.calls[0][0]).toContain("at a");
  });

  it("answers 400 for an invalid body", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await request(createTestApp()).post("/api/client-errors").send({ kind: "nope", message: "" });
    expect(response.status).toBe(400);
    expect(error).not.toHaveBeenCalled();
  });

  it("answers 429 on the 31st report in a minute and logs the limit once", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createTestApp(() => 1_000_000);
    for (let i = 0; i < 30; i += 1) {
      expect((await request(app).post("/api/client-errors").send(valid)).status).toBe(204);
    }
    expect((await request(app).post("/api/client-errors").send(valid)).status).toBe(429);
    expect((await request(app).post("/api/client-errors").send(valid)).status).toBe(429);
    const limitLines = error.mock.calls.filter(([line]) => String(line).includes("rate limit reached"));
    expect(limitLines).toHaveLength(1);
  });

  it("accepts reports again after the minute passes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let clock = 1_000_000;
    const app = createTestApp(() => clock);
    for (let i = 0; i < 31; i += 1) await request(app).post("/api/client-errors").send(valid);
    clock += 60_000;
    expect((await request(app).post("/api/client-errors").send(valid)).status).toBe(204);
  });

  it("does not let a message forge an extra log line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await request(createTestApp())
      .post("/api/client-errors")
      .send({ kind: "api", message: "a\nb\r[server-error] fake", url: "/x\ny" });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0]).split("\n")).toHaveLength(1);
  });

  it("redacts credentials from the message, the stack and the url", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.c2lnbmF0dXJl";
    await request(createTestApp())
      .post("/api/client-errors")
      .send({
        kind: "api",
        message: "GET http://127.0.0.1:9010/api/x/logs/stream?%74icket=abc123&tail=5 failed",
        stack: `Error: Authorization: Bearer ${jwt}\n  at fetch (/app?token=s3cret)`,
        url: "/containers?access_token=zzz",
      });
    const logged = String(error.mock.calls[0][0]);
    expect(logged).not.toMatch(/abc123|s3cret|zzz|eyJhbGci/);
    expect(logged).toContain("/logs/stream?[query removed] failed");
    expect(logged).toContain("Bearer [redacted]");
  });

  it("removes a query even when it contains ')' and keeps a stack frame's line and column", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await request(createTestApp())
      .post("/api/client-errors")
      .send({
        kind: "error",
        message: "failed https://example.test/a?x=)&token=secret now",
        stack: "Error: x\n  at f (http://localhost/assets/app.js?v=42:12:34)",
      });
    const logged = String(error.mock.calls[0][0]);
    expect(logged).not.toContain("secret");
    expect(logged).toContain("/a?[query removed] now");
    expect(logged).toContain("app.js?[query removed]:12:34)");
  });
});
