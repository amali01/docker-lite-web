import { describe, expect, it } from "vitest";
import { isLoopbackOrigin, isTrustedOrigin } from "./origin";

describe("isLoopbackOrigin", () => {
  it("accepts an absent origin and the loopback literals", () => {
    expect(isLoopbackOrigin(undefined)).toBe(true);
    expect(isLoopbackOrigin("http://localhost:8080")).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:9001")).toBe(true);
    expect(isLoopbackOrigin("https://[::1]")).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isLoopbackOrigin("http://192.168.1.50:9001")).toBe(false);
    expect(isLoopbackOrigin("https://evil.example.com")).toBe(false);
    expect(isLoopbackOrigin("http://localhost.evil.example.com")).toBe(false);
  });
});

describe("isTrustedOrigin", () => {
  it("accepts an absent origin (non-browser client, not a CSRF vector)", () => {
    expect(isTrustedOrigin(undefined, "127.0.0.1:9001")).toBe(true);
  });

  it("accepts an origin matching the request's own host", () => {
    // The remote/sameOriginMode regression guard: the app is served from a LAN
    // IP there, so a loopback-only allowlist would reject every real request.
    expect(isTrustedOrigin("http://192.168.1.50:9001", "192.168.1.50:9001")).toBe(true);
    expect(isTrustedOrigin("https://docklite.lan", "docklite.lan")).toBe(true);
    expect(isTrustedOrigin("http://192.168.1.50:9001", "192.168.1.50:9002")).toBe(false);
  });

  it("accepts the split-port loopback dev origin", () => {
    expect(isTrustedOrigin("http://localhost:8080", "localhost:9001")).toBe(true);
  });

  it("rejects a foreign origin and an opaque one", () => {
    expect(isTrustedOrigin("https://evil.example.com", "127.0.0.1:9001")).toBe(false);
    expect(isTrustedOrigin("null", "127.0.0.1:9001")).toBe(false);
  });
});
