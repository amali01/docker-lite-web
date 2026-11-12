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

// ponytail: fixed delay, no backoff — a log panel is open for minutes, not
// days. Add backoff if reconnect storms ever show up in the server logs.
const RECONNECT_DELAY_MS = 2000;

function appendCapped(existing: ContainerLogLine[], incoming: ContainerLogLine[]): ContainerLogLine[] {
  return [...existing, ...incoming].slice(-MAX_LOG_LINES);
}

export function ContainerLogs({ containerId, containerName, onClose }: ContainerLogsProps) {
  const [lines, setLines] = useState<ContainerLogLine[]>([]);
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

    const handleMessage = (event: MessageEvent<string>) => {
      let chunk: ContainerLogsChunk;
      try {
        chunk = JSON.parse(event.data) as ContainerLogsChunk;
      } catch (error) {
        console.error("Discarding malformed container log frame", error);
        return;
      }

      if (replaceOnNextChunk) {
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

      setLines((previous) => appendCapped(previous, chunk.lines));
    };

    const scheduleReconnect = () => {
      if (closed) return;
      retry = setTimeout(() => {
        void connect();
      }, RECONNECT_DELAY_MS);
    };

    const connect = async () => {
      try {
        const url = await attachStreamTicket(
          resolveStreamEndpoint(`/api/containers/${containerId}/logs/stream`),
        );

        if (closed) return;

        const eventSource = new EventSource(url.toString());
        source = eventSource;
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
    if (!paused && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, paused]);

  const getLineColor = (msg: string) => {
    if (msg.includes("[ERROR]")) return "text-destructive";
    if (msg.includes("[WARN]")) return "text-warning";
    if (msg.includes("[DEBUG]")) return "text-muted-foreground";
    if (msg.includes("✓")) return "text-success";
    return "text-foreground";
  };

  return (
    <div className="bg-card border border-border rounded-md overflow-hidden" data-testid="container-logs">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-success animate-pulse-dot motion-reduce:animate-none" />
          <span className="text-xs font-mono font-medium text-foreground">Logs — {containerName}</span>
          <span className="text-[10px] font-mono text-muted-foreground">({lines.length} lines)</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 p-0"
            onClick={() => setPaused((current) => !current)}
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
          >
            <Download className="w-3.5 h-3.5" />
          </Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onClose} title="Close">
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      <div ref={scrollRef} className="h-72 overflow-y-auto p-3 font-mono text-[11px] leading-5 bg-background/50">
        {lines.length === 0 ? (
          <span className="text-muted-foreground">Waiting for logs...</span>
        ) : (
          lines.map((line, index) => (
            <div key={`${line.time}-${index}`} className="flex gap-3 hover:bg-muted/20 px-1 -mx-1 rounded-sm">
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
