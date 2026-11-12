import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestLog } from "./request-log";

function createTestApp(elapsedMs: number) {
  let clock = 0;
  const app = express();
  app.use("/api", requestLog(() => clock));
  app.get("/api/fast", (_req, res) => {
    clock += elapsedMs;
    res.json({ ok: true });
  });
  app.get("/api/boom", (_req, res) => {
    clock += 34;
    res.status(500).json({});
  });
  app.get("/api/containers/abc/logs/stream", (_req, res) => {
    clock += 5000;
    res.status(500).end();
  });
  return app;
}

describe("requestLog", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs nothing for a fast 200", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await request(createTestApp(10)).get("/api/fast");
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("warns [slow-request] for a slow route, without the query string", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await request(createTestApp(812)).get("/api/fast?secret=1");
    expect(warn).toHaveBeenCalledWith("[slow-request] GET /api/fast 200 812ms");
  });

  it("errors [server-error] for a 500", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await request(createTestApp(0)).get("/api/boom");
    expect(error).toHaveBeenCalledWith("[server-error] GET /api/boom 500 34ms");
  });

  it("never logs the logs stream path", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await request(createTestApp(0)).get("/api/containers/abc/logs/stream");
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("caps a burst at 60 lines a minute with one suppression notice", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = createTestApp(0);
    for (let i = 0; i < 65; i += 1) await request(app).get("/api/boom");
    expect(error).toHaveBeenCalledTimes(60);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("suppressing"));
  });
});
