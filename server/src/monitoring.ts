import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { LogWatchStatus } from "../../src/lib/api/types";
import { BackendError, type DockerBackend } from "./types";

export const patternsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^,\r\n]+$/),
  )
  .max(12);
const configs = z
  .array(z.object({ id: z.string().regex(/^[\w.-]{1,64}$/), patterns: patternsSchema.min(1) }))
  .max(64);

type Watch = {
  id: string;
  patterns: string[];
  status: LogWatchStatus;
  close?: () => void;
  timer?: NodeJS.Timeout;
};

// Only the selected engine owns streams. Keep rules across restarts, never raw log text.
export class ContainerMonitors {
  private readonly watches = new Map<string, Watch>();
  private readonly file: string;
  private closed = false;
  private unreadable = false;

  constructor(
    private backend: DockerBackend,
    targetsPath: string,
    targetId: string,
  ) {
    const key = createHash("sha256").update(targetId).digest("hex").slice(0, 24);
    this.file = targetsPath + "." + key + ".monitors.json";
    try {
      const saved = configs.parse(JSON.parse(readFileSync(this.file, "utf8")));
      for (const rule of saved) this.start(rule.id, rule.patterns);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        this.unreadable = true;
        console.error("Unable to load container monitoring rules for this engine:", error);
      }
    }
  }

  status(shortId: string) {
    return this.watches.get(shortId.slice(0, 12))?.status;
  }

  settings(id: string) {
    if (this.closed) throw new BackendError(409, "engine_changed", "The active engine changed.");
    if (this.unreadable)
      throw new BackendError(
        500,
        "monitoring_unavailable",
        "Cannot read the monitoring rules. Check the server data directory.",
      );
    const watch = this.watches.get(id.slice(0, 12));
    return { patterns: watch?.patterns ?? [], watch: watch?.status };
  }

  configure(id: string, patterns: string[]) {
    this.settings(id);
    const remaining = [...this.watches.values()]
      .filter((w) => w.id !== id)
      .map(({ id, patterns }) => ({ id, patterns }));
    if (patterns.length) remaining.push({ id, patterns });
    if (remaining.length > 64) throw new BackendError(409, "monitor_limit", "This engine already has 64 log monitors.");
    const data = configs.parse(remaining);
    // Small bounded settings writes are serialized with the switch to the new stream.
    const tmp = this.file + "." + randomUUID();
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.file);
    } catch (error) {
      console.error("Unable to save container monitoring rules:", error);
      try {
        unlinkSync(tmp);
      } catch {
        /* file was not created */
      }
      throw new BackendError(
        500,
        "save_failed",
        "Cannot save monitoring rules. Check server disk space and permissions.",
      );
    }
    this.stop(id);
    if (patterns.length) this.start(id, patterns);
  }

  private start(id: string, patterns: string[]) {
    const watch: Watch = { id, patterns, status: { state: "connecting", matches: 0 } };
    this.watches.set(id.slice(0, 12), watch);
    void this.connect(watch);
  }

  private async connect(watch: Watch) {
    const { id, patterns, status } = watch;
    const current = () => this.watches.get(id.slice(0, 12)) === watch;
    let ended = false;
    const reconnect = (state: "waiting" | "retrying") => {
      if (ended || !current()) return;
      ended = true;
      status.state = state;
      watch.close?.();
      watch.close = undefined;
      watch.timer = setTimeout(() => void this.connect(watch), state === "waiting" ? 10000 : 15000);
      watch.timer.unref?.();
    };
    try {
      const source = await this.backend.readPolicy(id);
      if (!current()) return;
      if (source.id !== id || !source.running) return reconnect("waiting");
      const needles = patterns.map((p) => p.toLowerCase());
      const close = await this.backend.subscribeToContainerLogs(
        id,
        (chunk) => {
          if (ended || !current()) return;
          for (const line of chunk.lines) {
            const msg = line.msg.toLowerCase();
            const index = needles.findIndex((p) => msg.includes(p));
            if (index < 0) continue;
            status.matches++;
            status.lastMatch = { pattern: patterns[index], time: line.time };
          }
        },
        { onEnd: () => reconnect("retrying") },
      );
      if (ended || !current()) return close();
      watch.close = close;
      status.state = "watching";
    } catch (error) {
      if (!current()) return;
      if (error instanceof BackendError && error.status === 404) {
        try {
          this.configure(id, []);
          return;
        } catch {
          /* Retry on storage errors. */
        }
      }
      reconnect("retrying");
    }
  }

  private stop(id: string) {
    const watch = this.watches.get(id.slice(0, 12));
    if (!watch) return;
    this.watches.delete(id.slice(0, 12));
    clearTimeout(watch.timer);
    watch.close?.();
  }

  close() {
    this.closed = true;
    for (const w of this.watches.values()) this.stop(w.id);
  }
}
