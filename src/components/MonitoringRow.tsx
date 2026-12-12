import { useId, useLayoutEffect, useRef, useState } from "react";
import { Activity, X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getMonitoring, updateMonitoring, type MonitoringChange } from "@/lib/api/resources";
import type { ContainerSummary, RestartPolicy } from "@/lib/api/types";
import { useTargetKey } from "@/hooks/use-target";
import { containerDetailsQueryKey, containersQueryKey } from "@/hooks/use-containers";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Checkbox } from "./ui/checkbox";

const policyHints = {
  no: "Leave the container stopped when it exits.",
  "on-failure": "Restart after a nonzero exit. Set retries to 0 for unlimited attempts.",
  "unless-stopped": "Restart after an exit or engine restart unless you stopped it manually.",
  always: "Restart after an exit. A manual stop lasts until the engine restarts.",
};
const states = {
  connecting: "Connecting",
  watching: "Watching",
  waiting: "Waiting for the container to start",
  retrying: "Log stream unavailable. Retrying…",
};

interface Props {
  container: ContainerSummary;
  disabled: boolean;
  nested: boolean;
  onClose: () => void;
}

export function MonitoringRow({ container, disabled, nested, onClose }: Props) {
  const label = useId();
  // Hidden columns leave the table grid. A constant colspan would create phantom
  // columns on phones and squeeze the name and controls into the first few cells.
  const cell = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const host = cell.current;
    const table = host?.closest("table");
    const head = table?.tHead?.rows[0];
    if (!host || !table || !head) return;
    const measure = () => {
      const span = Array.from(head.cells).filter((th) => getComputedStyle(th).display !== "none").length;
      if (span && host.colSpan !== span) host.colSpan = span;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    for (const th of head.cells) observer.observe(th);
    return () => observer.disconnect();
  }, []);
  const client = useQueryClient();
  const key = useTargetKey(["monitoring", container.id]);
  const [policyDraft, setPolicy] = useState<RestartPolicy>();
  const [logDraft, setLog] = useState<{ enabled: boolean; text: string }>();
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getMonitoring(container.id, signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (q) => (q.state.data?.watch && !policyDraft && !logDraft ? 5000 : false),
  });
  const data = query.data;
  const save = useMutation({
    mutationFn: async (change: MonitoringChange) => {
      if (!data) throw new Error("Reload monitoring options.");
      await client.cancelQueries({ queryKey: key });
      return updateMonitoring(data.id, change);
    },
    onSuccess: (result, change) => {
      client.setQueryData(key, result);
      if (change.kind === "policy") {
        setPolicy(undefined);
        void client.invalidateQueries({ queryKey: containerDetailsQueryKey });
      } else setLog(undefined);
      void client.invalidateQueries({ queryKey: containersQueryKey });
    },
  });
  const policy = policyDraft ?? data?.policy;
  const log = logDraft ?? {
    enabled: !!data?.patterns.length,
    text: data?.patterns.join(", ") || "error, panic, fatal, exception",
  };
  const patterns = log.enabled
    ? [
        ...new Set(
          log.text
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean),
        ),
      ]
    : [];
  const invalid = log.enabled && (!patterns.length || patterns.length > 12 || patterns.some((p) => p.length > 80));
  const pending = disabled || save.isPending || !!query.error || query.isLoading;
  const watch = data?.watch;
  return (
    <tr className={"monitor-row" + (nested ? " nested" : "")}>
      <td ref={cell}>
        <section aria-labelledby={label} className="monitor">
          <header>
            <h3 id={label}>
              <Activity size={15} /> Monitoring options <span>{container.name.replace(/^\//, "")}</span>
            </h3>
            <button type="button" aria-label="Close monitoring options" onClick={onClose}>
              <X size={16} />
            </button>
          </header>
          {query.isLoading && <p role="status">Reading Docker settings…</p>}
          {query.error && (
            <p role="alert">
              {query.error.message}{" "}
              <button className="text-link" onClick={() => void query.refetch()}>
                Retry
              </button>
            </p>
          )}
          {data && policy && (
            <div className="monitor-fields">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!pending) save.mutate({ kind: "policy", expected: data.policy, policy });
                }}
              >
                <fieldset disabled={pending || data.autoRemove}>
                  <label htmlFor={label + "-policy"}>Auto-restart</label>
                  <select
                    id={label + "-policy"}
                    value={policy.name}
                    onChange={(e) => {
                      const name = e.target.value as RestartPolicy["name"];
                      setPolicy({ name, retries: name === "on-failure" ? data.policy.retries : 0 });
                      save.reset();
                    }}
                  >
                    <option value="no">Off</option>
                    <option value="on-failure">On failure</option>
                    <option value="unless-stopped">Unless stopped</option>
                    <option value="always">Always</option>
                  </select>
                  {policy.name === "on-failure" && (
                    <label>
                      Maximum retries
                      <Input
                        type="number"
                        required
                        min="0"
                        max="2147483647"
                        step="1"
                        value={Number.isNaN(policy.retries) ? "" : policy.retries}
                        onChange={(e) => setPolicy({ ...policy, retries: e.target.valueAsNumber })}
                      />
                    </label>
                  )}
                  <p>{data.autoRemove ? "Docker removes this container when it exits." : policyHints[policy.name]}</p>
                  <Button
                    size="sm"
                    disabled={policy.name === data.policy.name && policy.retries === data.policy.retries}
                  >
                    Apply restart policy
                  </Button>
                </fieldset>
              </form>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!pending && !invalid) save.mutate({ kind: "logs", expected: data.patterns, patterns });
                }}
              >
                <fieldset disabled={pending}>
                  <label>
                    <Checkbox
                      checked={log.enabled}
                      onCheckedChange={(v) => {
                        setLog({ ...log, enabled: v === true });
                        save.reset();
                      }}
                    />{" "}
                    Monitor logs
                  </label>
                  <Input
                    aria-label="Log patterns"
                    disabled={!log.enabled}
                    value={log.text}
                    onChange={(e) => {
                      setLog({ ...log, text: e.target.value });
                      save.reset();
                    }}
                  />
                  <p>
                    {invalid
                      ? "Enter 1–12 phrases, up to 80 characters each."
                      : "Separate phrases with commas. Matching ignores case. DockLite watches new lines while this engine is selected."}
                  </p>
                  {watch && (
                    <p role="status" className="match-status">
                      {states[watch.state]} · {watch.matches} matching lines this session
                      {watch.lastMatch && (
                        <>
                          {" "}
                          · Last match “{watch.lastMatch.pattern}” at {new Date(watch.lastMatch.time).toLocaleString()}
                        </>
                      )}
                    </p>
                  )}
                  <Button size="sm" disabled={invalid || JSON.stringify(patterns) === JSON.stringify(data.patterns)}>
                    {!log.enabled && watch ? "Stop monitoring" : "Save log monitoring"}
                  </Button>
                </fieldset>
              </form>
            </div>
          )}
          {save.isPending && <p role="status">Saving…</p>}
          {save.isSuccess && (
            <p role="status">
              {save.variables.kind === "policy" ? "Docker restart policy updated." : "Log monitoring updated."}
            </p>
          )}
          {save.error && (
            <p role="alert">
              {save.error.message}{" "}
              <button
                className="text-link"
                onClick={() => {
                  setLog(undefined);
                  setPolicy(undefined);
                  save.reset();
                  void query.refetch();
                }}
              >
                Reload settings
              </button>
            </p>
          )}
        </section>
      </td>
    </tr>
  );
}
