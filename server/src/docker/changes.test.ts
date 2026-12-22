import { PassThrough } from "node:stream";
import Docker from "dockerode";
import { describe, expect, it, vi } from "vitest";
import type { ResourceKind } from "../../../src/lib/api/types";
import { affectedKinds, subscribeToChanges } from "./changes";

describe("affectedKinds", () => {
  it("names every list a container's creation or removal changes, and only its own for the rest", () => {
    expect(affectedKinds({ Type: "container", Action: "create" })).toEqual(["containers", "images", "volumes", "networks"]);
    expect(affectedKinds({ Type: "container", Action: "die" })).toEqual(["containers"]);
    expect(affectedKinds({ Type: "container", Action: "health_status: healthy" })).toEqual(["containers"]);
    expect(affectedKinds({ Type: "image", Action: "pull" })).toEqual(["images"]);
    expect(affectedKinds({ Type: "network", Action: "connect" })).toEqual(["networks", "containers"]);
  });

  it("ignores events that change nothing on screen, such as health check runs", () => {
    for (const Action of ["exec_create: /bin/sh -c curl", "exec_die", "top", "attach", "resize"]) {
      expect(affectedKinds({ Type: "container", Action })).toEqual([]);
    }
    expect(affectedKinds({ Type: "volume", Action: "mount" })).toEqual([]);
    expect(affectedKinds({ Type: "daemon", Action: "reload" })).toEqual([]);
  });
});

describe("subscribeToChanges", () => {
  it("reads events split between chunks, survives a broken one, and reports the end", async () => {
    const stream = new PassThrough();
    const docker = new Docker();
    vi.spyOn(docker, "getEvents").mockImplementation(async () => stream);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: ResourceKind[][] = [];
    const onEnd = vi.fn();
    const stop = await subscribeToChanges(docker, (kinds) => seen.push(kinds), onEnd, new AbortController().signal);

    stream.write('{"Type":"image","Act');
    stream.write('ion":"tag"}\nnot json\n{"Type":"network","Action":"create"}\n');
    expect(seen).toEqual([["images"], ["networks"]]);
    expect(warn).toHaveBeenCalledTimes(1);

    stop();
    await vi.waitFor(() => expect(onEnd).toHaveBeenCalled());
    warn.mockRestore();
  });
});
