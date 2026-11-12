import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { AuthConfigStore } from "../auth/config";
import { DockLiteAuth } from "../auth/middleware";
import { createAuthRouter, createLoginThrottle } from "./auth";

const verify = vi.hoisted(() => vi.fn(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return false;
}));
vi.mock("../auth/password", async (importOriginal) => {
  const original = await importOriginal<typeof import("../auth/password")>();
  return { ...original, verifyPassword: verify };
});

describe("login throttle", () => {
  it("limits concurrent password verifications per client", async () => {
    const dir = await mkdtemp(join(tmpdir(), "docklite-throttle-"));
    try {
      const store = new AuthConfigStore({ filePath: join(dir, "auth.json"), env: {
        DOCKLITE_ADMIN_USERNAME: "admin", DOCKLITE_ADMIN_PASSWORD: "admin", DOCKLITE_AUTH_JWT_SECRET: "test-secret-at-least-16-chars",
      } });
      await store.read();
      const app = express();
      app.use(express.json(), createAuthRouter(new DockLiteAuth({ configStore: store })));
      verify.mockClear();
      const responses = await Promise.all(Array.from({ length: 10 }, () => request(app).post("/login").send({ username: "admin", password: "wrong" })));
      expect(verify).toHaveBeenCalledTimes(5);
      expect(responses.filter((response) => response.status === 429)).toHaveLength(5);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("login throttle key bound", () => {
  it("evicts the oldest idle entries once 1,000 live keys are tracked", () => {
    const throttle = createLoginThrottle();
    const fail = (key: string) => {
      const reservation = throttle.reserve(key);
      if (!reservation) throw new Error(`${key} refused`);
      throttle.finish(key, reservation, "failure");
    };

    for (let i = 0; i < 5; i += 1) fail("first");
    expect(throttle.retryAfterSeconds("first")).not.toBeNull();

    for (let i = 0; i < 1_000; i += 1) fail(`other-${i}`);

    // Every entry is still inside its window, so only bounded eviction can have dropped it.
    expect(throttle.retryAfterSeconds("first")).toBeNull();
  });

  it("refuses a new client while every slot has a sign-in in flight, and admits it once one settles", () => {
    const throttle = createLoginThrottle();
    const inFlight = Array.from({ length: 1_000 }, (_, i) => {
      const reservation = throttle.reserve(`busy-${i}`);
      if (!reservation) throw new Error(`slot ${i} refused below the bound`);
      return reservation;
    });

    expect(throttle.reserve("newcomer")).toBeNull();

    throttle.finish("busy-0", inFlight[0], "failure");
    expect(throttle.reserve("newcomer")).not.toBeNull();
  });

  it("keeps in-flight sign-ins counting across a window rollover", () => {
    let clock = 0;
    const throttle = createLoginThrottle(() => clock);
    const pending = Array.from({ length: 5 }, () => {
      const reservation = throttle.reserve("burst");
      if (!reservation) throw new Error("refused below the bound");
      return reservation;
    });
    expect(throttle.retryAfterSeconds("burst")).not.toBeNull();

    clock += 24 * 60 * 60 * 1000; // far past any window
    expect(throttle.retryAfterSeconds("burst")).not.toBeNull(); // five still in flight

    for (const reservation of pending) throttle.finish("burst", reservation, "failure");
    expect(throttle.retryAfterSeconds("burst")).not.toBeNull(); // and they count as failures in the new window
  });
});
