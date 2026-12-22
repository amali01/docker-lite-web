import { StringDecoder } from "node:string_decoder";
import type Docker from "dockerode";
import type { ResourceKind } from "../../../src/lib/api/types";

/** Events that change nothing DockLite shows. Health checks alone send exec_* every few seconds. */
const IGNORED = /^(exec_|top$|attach$|detach$|resize$|export$|copy$|archive-path$|extract-to-dir$|mount$|unmount$)/;

/** Which lists an engine event makes out of date. */
export function affectedKinds(event: { Type?: string; Action?: string }): ResourceKind[] {
  const action = event.Action ?? "";
  if (IGNORED.test(action)) return [];
  switch (event.Type) {
    case "container":
      // Creating or removing one also changes what counts as in use elsewhere.
      return action === "create" || action === "destroy" ? ["containers", "images", "volumes", "networks"] : ["containers"];
    case "image":
      return ["images"];
    case "volume":
      return ["volumes"];
    case "network":
      return action === "connect" || action === "disconnect" ? ["networks", "containers"] : ["networks"];
    default:
      return [];
  }
}

export async function subscribeToChanges(
  docker: Docker,
  onChange: (kinds: ResourceKind[]) => void,
  onEnd: () => void,
  signal: AbortSignal,
) {
  const stream = await docker.getEvents({
    filters: { type: ["container", "image", "volume", "network"] },
    abortSignal: signal,
  });
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  stream.on("data", (chunk: Buffer) => {
    const lines = (buffer + decoder.write(chunk)).split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const kinds = affectedKinds(JSON.parse(line));
        if (kinds.length > 0) onChange(kinds);
      } catch (error) {
        console.warn("Skipping an unreadable engine event:", error instanceof Error ? error.message : error);
      }
    }
  });
  stream.once("end", onEnd);
  stream.once("close", onEnd);
  // Not `once`: aborting raises an error too, and one without a listener would crash the server.
  stream.on("error", onEnd);
  return () => {
    if ("destroy" in stream && typeof stream.destroy === "function") stream.destroy();
  };
}
