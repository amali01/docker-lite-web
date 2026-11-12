import { Duplex } from "node:stream";
import type { RawData, WebSocket } from "ws";
import type { ExecSession } from "./types";

function rawDataToBuffer(data: RawData) {
  if (Buffer.isBuffer(data)) {
    return data;
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }

  if (Array.isArray(data)) {
    return Buffer.concat(data.map((chunk) => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
  }

  return Buffer.from(data);
}

export function bridgeExec(ws: WebSocket, { stream, exec }: ExecSession) {
  ws.on("message", (msg: RawData) => {
    const text = typeof msg === "string" ? msg : rawDataToBuffer(msg).toString("utf8");

    if (text) {
      try {
        const payload = JSON.parse(text);
        if (payload.type === "resize") {
          exec.resize({ w: payload.cols, h: payload.rows }).catch(() => {});
          return;
        }
      } catch {
        // ignore resize parse errors and pass raw data through
      }
    }
    stream.write(rawDataToBuffer(msg));
  });

  stream.on("data", (chunk: Buffer) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(chunk);
    }
  });

  stream.on("end", () => {
    ws.close();
  });

  ws.on("close", () => {
    stream.end();
  });
  stream.on("error", (error: Error) => {
    console.error("Exec stream error", error);
    ws.close();
  });

  ws.on("error", (error: Error) => {
    console.error("Exec WebSocket error", error);
    if (stream instanceof Duplex) stream.destroy();
    else stream.end();
  });
}
