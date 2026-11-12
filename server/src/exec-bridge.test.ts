import { PassThrough } from "node:stream";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { describe, expect, it, vi } from "vitest";
import { bridgeExec } from "./exec-bridge";

describe("exec bridge", () => {
  async function connectedWebSocket() {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test port");
    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    client.on("error", () => undefined);
    const [socket] = await once(server, "connection");
    if (!(socket instanceof WebSocket)) throw new Error("missing websocket");
    return { socket, client, server };
  }

  it("closes the websocket when the Docker stream errors", async () => {
    const { socket, client, server } = await connectedWebSocket();
    try {
      const stream = new PassThrough();
      const close = vi.spyOn(socket, "close");
      bridgeExec(socket, { stream, exec: { resize: async () => undefined } });
      expect(() => stream.emit("error", new Error("stream failed"))).not.toThrow();
      expect(close).toHaveBeenCalled();
    } finally {
      client.terminate();
      socket.terminate();
      server.close();
    }
  });

  it("destroys the Docker stream when the websocket errors", async () => {
    const { socket, client, server } = await connectedWebSocket();
    try {
      const stream = new PassThrough();
      bridgeExec(socket, { stream, exec: { resize: async () => undefined } });
      expect(() => socket.emit("error", new Error("websocket failed"))).not.toThrow();
      expect(stream.destroyed).toBe(true);
    } finally {
      client.terminate();
      socket.terminate();
      server.close();
    }
  });
});
