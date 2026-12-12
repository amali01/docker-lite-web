import { useEffect, useRef, useState } from "react";
import { Download, Pause, Play, Trash2, X } from "lucide-react";
import { attachStreamTicket, resolveStreamEndpoint } from "@/lib/api/client";
import { ContainerLogLine, ContainerLogsChunk } from "@/lib/api/types";
import { Button } from "@/components/ui/button";

interface ContainerLogsProps {
  containerId: string;
  containerName: string;
  onClose: () => void;
}

// ponytail: cap at 2000 lines so a chatty container can't grow the array (and
// the re-render cost) without bound; raise this if a longer scrollback is needed.
const MAX_LOG_LINES = 2000;

const RECONNECT_DELAY_MS = 2000;

function appendCapped(existing: ContainerLogLine[], incoming: ContainerLogLine[]): ContainerLogLine[] {
  return [...existing, ...incoming].slice(-MAX_LOG_LINES);
}

export function ContainerLogs({ containerId, containerName, onClose }: ContainerLogsProps) {
  const [lines, setLines] = useState<ContainerLogLine[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  const [search, setSearch] = useState("");
  const [connection, setConnection] = useState("Connecting");
  const [following, setFollowing] = useState(true);
  const queue = useRef<ContainerLogLine[]>([]);
  const sequence = useRef(0);
  const [paused, setPaused] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(paused);
  // Lines received while paused, flushed into `lines` on resume so the view
  // catches up without re-fetching (and re-appending) the server's replay.
  const pendingRef = useRef<ContainerLogLine[]>([]);
  // Set when a reconnect replay arrives while paused: on resume, `pending` replaces the view.
  const replaceOnResumeRef = useRef(false);

  // The stream stays open across pause/resume: reopening on resume would make
  // the server replay its `tail: 500` backlog (server/src/docker/client.ts),
  // which — with no id/seq field to dedupe on, only time+msg — would either
  // duplicate the whole backlog or need fragile content-based dedup. Keeping
  // one connection alive for the component's lifetime sidesteps that entirely.
  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let replaceOnNextChunk = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const batch = queue.current;
      queue.current = [];
      if (batch.length) setLines((prev) => appendCapped(prev, batch));
    };

    const handleMessage = (event: MessageEvent<string>) => {
      let chunk: ContainerLogsChunk;
      try {
        chunk = JSON.parse(event.data) as ContainerLogsChunk;
      } catch (error) {
        console.error("Discarding malformed container log frame", error);
        return;
      }

      if (closed || !Array.isArray(chunk?.lines)) return;
      failures = 0;
      setConnection("Live");
      chunk.lines = chunk.lines.slice(-MAX_LOG_LINES).map((line) => ({ ...line, sequence: ++sequence.current }));
      if (replaceOnNextChunk) {
        queue.current = [];
        replaceOnNextChunk = false;
        pendingRef.current = appendCapped([], chunk.lines);
        if (pausedRef.current) {
          replaceOnResumeRef.current = true;
          return;
        }
        pendingRef.current = [];
        setLines(appendCapped([], chunk.lines));
        return;
      }

      if (pausedRef.current) {
        pendingRef.current = appendCapped(pendingRef.current, chunk.lines);
        return;
      }

      if (timer) {
        queue.current = appendCapped(queue.current, chunk.lines);
      } else {
        setLines((previous) => appendCapped(previous, chunk.lines));
        timer = setTimeout(flush, 60);
      }
    };

    const scheduleReconnect = () => {
      if (closed) return;
      setConnection("Reconnecting");
      const delay =
        failures === 0
          ? RECONNECT_DELAY_MS
          : Math.min(30000, RECONNECT_DELAY_MS * 2 ** failures) * (0.85 + Math.random() * 0.15);
      failures++;
      retry = setTimeout(() => {
        void connect();
      }, delay);
    };

    const connect = async () => {
      try {
        const url = await attachStreamTicket(resolveStreamEndpoint(`/api/containers/${containerId}/logs/stream`));

        if (closed) return;

        const eventSource = new EventSource(url.toString());
        source = eventSource;
        eventSource.onopen = () => {
          if (!closed) setConnection("Live");
        };
        eventSource.addEventListener("log", handleMessage as EventListener);

        // EventSource retries on its own, but it replays the same URL — and a
        // stream ticket is spent the moment the first connection redeemed it.
        // Take the retry over so each attempt fetches a fresh ticket; without
        // this, one blip would break the stream permanently.
        eventSource.onerror = () => {
          eventSource.close();
          replaceOnNextChunk = true;
          scheduleReconnect();
        };
      } catch (error) {
        console.error("Unable to open the container log stream", error);
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
      source?.removeEventListener("log", handleMessage as EventListener);
      source?.close();
    };
  }, [containerId]);

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused && (pendingRef.current.length > 0 || replaceOnResumeRef.current)) {
      const pending = pendingRef.current;
      const replace = replaceOnResumeRef.current;
      pendingRef.current = [];
      replaceOnResumeRef.current = false;
      setLines((previous) => appendCapped(replace ? [] : previous, pending));
    }
  }, [paused]);

  useEffect(() => {
    if (following && !paused && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, paused, following]);

  const visibleLines = search ? lines.filter((l) => l.msg.toLowerCase().includes(search.toLowerCase())) : lines;
  const getLineColor = (msg: string) => {
    if (msg.includes("[ERROR]")) return "text-destructive";
    if (msg.includes("[WARN]")) return "text-warning";
    if (msg.includes("[DEBUG]")) return "text-muted-foreground";
    if (msg.includes("✓")) return "text-success";
    return "text-foreground";
  };

  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="region"
      aria-label={"Logs for " + containerName}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      className="bg-card border border-border rounded-md overflow-hidden"
      data-testid="container-logs"
    >
      <div className="log-tools flex items-center justify-between px-4 py-2.5 border-b border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <span className={connection === "Live" && !paused ? "text-success text-xs" : "text-warning text-xs"}>
            {paused ? "Paused" : connection}
          </span>
          <span className="text-xs font-mono font-medium text-foreground">Logs — {containerName}</span>
          <span className="text-[10px] font-mono text-muted-foreground">({lines.length} lines)</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 p-0"
            onClick={() => {
              const batch = queue.current;
              queue.current = [];
              if (batch.length) setLines((prev) => appendCapped(prev, batch));
              setPaused((current) => !current);
            }}
            title={paused ? "Resume" : "Pause"}
          >
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 p-0"
            onClick={() => {
              pendingRef.current = [];
              queue.current = [];
              setLines([]);
            }}
            title="Clear"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 p-0"
            onClick={() => {
              const text = lines.map((line) => `${line.time} ${line.msg}`).join("\n");
              const blob = new Blob([text], { type: "text/plain" });
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement("a");
              anchor.href = url;
              anchor.download = `${containerName}-logs.txt`;
              anchor.click();
              URL.revokeObjectURL(url);
            }}
            title="Download"
            aria-label={"Download last " + lines.length + " lines"}
          >
            <Download className="w-3.5 h-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onClose} title="Close">
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 p-2">
        <input
          aria-label="Search retained logs"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search retained logs"
          className="w-full min-w-0 p-2 text-sm bg-background rounded"
        />
        {!following && (
          <button className="text-link shrink-0" onClick={() => setFollowing(true)}>
            Jump to latest
          </button>
        )}
      </div>
      <div
        onScroll={(event) => {
          const el = event.currentTarget;
          setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
        }}
        ref={scrollRef}
        className="h-72 overflow-y-auto p-3 font-mono text-[11px] leading-5 bg-background/50"
      >
        {visibleLines.length === 0 ? (
          <span className="text-muted-foreground">{search ? "No matching log lines" : "Waiting for logs..."}</span>
        ) : (
          visibleLines.map((line) => (
            <div
              key={line.sequence}
              style={{ contentVisibility: "auto", containIntrinsicSize: "auto 20px" }}
              className="flex gap-3 hover:bg-muted/20 px-1 -mx-1 rounded-sm"
            >
              <span className="text-muted-foreground shrink-0 select-none tabular-nums">
                {new Date(line.time).toLocaleTimeString()}
              </span>
              <span className={getLineColor(line.msg)}>{line.msg}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
