import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, ArrowUpRight, Box, Play, Plus, RotateCcw, Search, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { MonitoringRow } from "@/components/MonitoringRow";
import { GroupRow } from "@/components/GroupRow";
import { ApiState } from "@/components/ApiState";
import { ContainerActionButtons } from "@/components/ContainerActionButtons";
import { ContainerNameLink } from "@/components/ContainerNameLink";
import { PortLinks } from "@/components/PortLinks";
import { ContainerLogs } from "@/components/ContainerLogs";
import { ContainerExec } from "@/components/ContainerExec";
import { RunContainerDialog } from "@/components/RunContainerDialog";
import { StatusBadge } from "@/components/StatusBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  useContainers,
  useRemoveComposeProject,
  useRunContainer,
  useStartComposeProject,
  useStopComposeProject,
} from "@/hooks/use-containers";
import { describeContainerRemoval, useContainerActions } from "@/hooks/use-container-actions";
import { useDiskUsage } from "@/hooks/use-disk-usage";
import { useTableSelection } from "@/hooks/use-table-selection";
import { formatDiskBytes, formatDiskTotal } from "@/lib/format-bytes";
import { useEngineInfo } from "@/hooks/use-engine";
import { ContainerSummary, RunContainerPayload } from "@/lib/api/types";
import { usePage, useInventoryParams, ReadError, SizesNotice } from "@/components/Inventory";
import { engineHostFromEndpoint } from "@/lib/port-links";
import { keepGroupsTogether, sortByName, ungrouped, useResourceGroups } from "@/lib/resource-groups";

const EMPTY: ContainerSummary[] = [];
const projectOf = (c: ContainerSummary) => c.composeProject;
const idOf = (c: ContainerSummary) => c.id;
/** The name a row shows: under its stack's heading, without the stack's name in front. */
function shownName(c: ContainerSummary, nested: boolean) {
  const name = c.name.replace(/^\//, "");
  const prefix = nested && c.composeProject ? c.composeProject + "-" : "";
  return name.startsWith(prefix) ? name.slice(prefix.length) || name : name;
}
// Restarting and paused are rare and worth noticing; most stopped containers were simply shut down.
const STATUS_ORDER = { restarting: 0, paused: 1, running: 2, stopped: 3 };
const MEMORY_UNITS = ["B", "KB", "MB", "GB", "TB"];
/** The amount the row shows. Not the share of the limit: that puts a small container with a low limit first. */
function usedMemory({ memUsage }: ContainerSummary) {
  const [amount, unit] = memUsage?.split(" ") ?? [];
  return amount ? Number(amount) * 1024 ** MEMORY_UNITS.indexOf(unit.replace("i", "")) : -1;
}
export default function Containers() {
  return <ContainerInventory />;
}
export function ContainerInventory({ dashboard = false }: { dashboard?: boolean }) {
  const { filter, setFilter, params, update } = useInventoryParams();
  const status = params.get("status") || "all";
  const sort = params.get("sort") || (dashboard ? "attention" : "default");
  const [failures, setFailures] = useState<string[]>([]);
  const [terminalContainer, setTerminalContainer] = useState<ContainerSummary | null>(null);
  const [logsContainer, setLogsContainer] = useState<ContainerSummary | null>(null);
  const [monitorId, setMonitorId] = useState<string | null>(null);
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  const containersQuery = useContainers();
  const engineQuery = useEngineInfo();
  const runMutation = useRunContainer();
  const { runAction, runBulk, busy, progress, confirm, confirmationDialog } = useContainerActions();
  const startComposeProjectMutation = useStartComposeProject();
  const stopComposeProjectMutation = useStopComposeProject();
  const removeComposeProjectMutation = useRemoveComposeProject();
  const containers = containersQuery.data ?? EMPTY;
  // Measured only for someone who asks for it: the list itself is polled, and this is slow.
  const bySize = sort === "size";
  const ranked = bySize || sort === "cpu" || sort === "memory";
  const groupOf = ranked ? ungrouped : projectOf;
  const diskUsage = useDiskUsage(bySize);
  // Rows move when the sizes arrive, which would drop a selection made before that.
  const settling = bySize && diskUsage.isFetching;
  const sizes = bySize ? diskUsage.data?.containerSizes : undefined;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const matches = containers.filter(
      (c) =>
        (status === "all" || c.status === status) &&
        (!q ||
          [c.name, c.image, c.id, c.composeProject, c.composeService, c.ports].some((v) =>
            v?.toLowerCase().includes(q),
          )),
    );
    if (sort === "name") return sortByName(matches, shownName, projectOf);
    if (sort === "attention") matches.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
    if (sort === "cpu") matches.sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1));
    if (sort === "memory") matches.sort((a, b) => usedMemory(b) - usedMemory(a));
    if (sizes) matches.sort((a, b) => (sizes[b.id] ?? 0) - (sizes[a.id] ?? 0));
    return keepGroupsTogether(matches, groupOf);
  }, [containers, filter, status, sort, sizes, groupOf]);
  const { rows, pager } = usePage(filtered, groupOf, dashboard ? 8 : 32);
  const selection = useTableSelection(rows.map(idOf));
  const selectedContainers = rows.filter((c) => selection.selectedIdSet.has(c.id));
  const hasSelection = selectedContainers.length > 0;
  const { rowEntries, expandedGroups, toggleGroup, groupSelectionState } = useResourceGroups({
    persistenceKey: "docklite-groups:" + engineQuery.data?.selectedEngineId + ":" + dashboard,
    items: rows,
    all: filtered,
    getProject: groupOf,
    getId: idOf,
    selectedIds: selection.selectedIds,
  });
  const host = engineHostFromEndpoint(engineQuery.data?.endpoint);
  const stackPending =
    startComposeProjectMutation.isPending ||
    stopComposeProjectMutation.isPending ||
    removeComposeProjectMutation.isPending;
  const prefix = dashboard ? "dashboard " : "";
  const locked = Boolean(
    engineQuery.data?.connected === false ||
    containersQuery.error ||
    engineQuery.error ||
    stackPending ||
    progress,
  );
  const [retry, setRetry] = useState<"start" | "stop" | "restart" | "remove" | null>(null);
  const handleAction = async (
    action: "start" | "stop" | "restart" | "remove" | "logs" | "terminal" | "rebuild",
    container: ContainerSummary,
  ) => {
    if (action === "logs") {
      setTerminalContainer(null);
      setLogsContainer((current) => (current?.id === container.id ? null : container));
      return;
    }

    if (action === "terminal") {
      setLogsContainer(null);
      setTerminalContainer((current) => (current?.id === container.id ? null : container));
      return;
    }

    const succeeded = await runAction(action, container);

    if (succeeded && action === "remove" && terminalContainer?.id === container.id) setTerminalContainer(null);
    if (succeeded && action === "remove" && logsContainer?.id === container.id) {
      setLogsContainer(null);
    }
  };

  const handleRunContainer = async (payload: RunContainerPayload) => {
    try {
      const container = await runMutation.mutateAsync(payload);
      toast.success(`Container ${container.name} started`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to run container";
      toast.error(message);
      throw error;
    }
  };

  const handleGroupAction = async (action: "start" | "stop" | "remove", project: string) => {
    // Removing a stack takes every labelled member in one call, so the
    // confirmation lists them rather than just naming the project.
    const labeledContainers = containers.filter((container) => container.composeProject === project);
    if (!labeledContainers.length) return;
    if (action === "remove" && !(await confirm(describeContainerRemoval(labeledContainers, project)))) {
      return;
    }

    try {
      if (action === "start") {
        await startComposeProjectMutation.mutateAsync({ project, ids: labeledContainers.map((c) => c.id) });
        toast.success(`Started compose stack ${project}`);
        return;
      }

      if (action === "stop") {
        await stopComposeProjectMutation.mutateAsync({ project, ids: labeledContainers.map((c) => c.id) });
        toast.success(`Stopped compose stack ${project}`);
        return;
      }

      await removeComposeProjectMutation.mutateAsync({ project, ids: labeledContainers.map((c) => c.id) });

      if (logsContainer && labeledContainers.some((container) => container.id === logsContainer.id)) {
        setLogsContainer(null);
      }

      if (terminalContainer && labeledContainers.some((c) => c.id === terminalContainer.id)) setTerminalContainer(null);
      toast.success(`Deleted compose stack ${project}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Compose stack action failed";
      toast.error(message);
    }
  };

  const handleBulkAction = async (action: "start" | "stop" | "restart" | "remove") => {
    const currentSelection = [...selectedContainers];

    if (currentSelection.length === 0) {
      return;
    }

    const outcome = await runBulk(action, currentSelection);

    // A declined confirmation leaves the selection exactly as it was.
    if (!outcome) {
      return;
    }

    if (
      action === "remove" &&
      logsContainer &&
      outcome.succeeded.some((container) => container.id === logsContainer.id)
    ) {
      setLogsContainer(null);
    }

    if (action === "remove" && terminalContainer && outcome.succeeded.some((c) => c.id === terminalContainer.id))
      setTerminalContainer(null);
    selection.replace(outcome.failed.map((c) => c.id));
    setFailures(outcome.failed.map((c) => c.name));
    setRetry(outcome.failed.length ? action : null);
  };

  function row(c: ContainerSummary, nested = false) {
    const name = c.name.replace(/^\//, "");
    const stale = c.sampledAt && containersQuery.dataUpdatedAt - Date.parse(c.sampledAt) > 25000;
    const expanded = monitorId === c.id;
    const toggle = () => setMonitorId(expanded ? null : c.id);
    return (
      <Fragment key={c.id}>
        <tr
          className={"container-row" + (nested ? " child" : "")}
          onClick={(e) => {
            const target = e.target as Element;
            if (
              !e.currentTarget.contains(target) ||
              target.closest('button, a, input, [role="checkbox"], summary') ||
              window.getSelection()?.toString()
            )
              return;
            toggle();
          }}
        >
          <td>
            <Checkbox
              aria-label={"Select " + prefix + "container " + name}
              disabled={settling}
              checked={selection.selectedIdSet.has(c.id)}
              onCheckedChange={(v) => selection.toggleOne(c.id, v === true)}
            />
          </td>
          <td>
            <ContainerNameLink containerId={c.id} containerName={name} displayName={shownName(c, nested)} />
            <button
              type="button"
              id={"monitor-" + c.id}
              className="monitor-toggle subline"
              aria-label={"Monitoring options for " + name}
              aria-expanded={expanded}
              title={"Monitoring options · " + c.id}
              onClick={toggle}
            >
              <Activity size={13} aria-hidden />
              <span>{c.id.slice(0, 12)}</span>
            </button>
            {c.watch && (
              <button className="watch-summary" type="button" onClick={toggle}>
                {c.watch.state === "watching"
                  ? c.watch.matches
                    ? c.watch.matches + " matches"
                    : "Watching"
                  : c.watch.state}
              </button>
            )}
            {sizes && <span className="subline">{c.id in sizes ? formatDiskBytes(sizes[c.id]) + " written" : "Size not measured yet"}</span>}
            <span className="phone-status">
              <StatusBadge status={c.status} />
            </span>
          </td>
          <td className="image-col">
            <div className="line-clamp-2 text-xs" title={c.image}>
              {c.image}
            </div>
          </td>
          <td className="state-col">
            <StatusBadge status={c.status} />
            <span className="subline" title={c.state}>
              {c.state}
            </span>
          </td>
          <td className="usage-col" title={c.sampledAt}>
            {c.cpuPercent == null ? "—" : c.cpuPercent + "%"}
            {stale && <span className="subline">Stale</span>}
          </td>
          <td className="usage-col" title={c.memUsage ?? "Unknown"}>
            <MemoryUsage container={c} />
          </td>
          <td className="io-col">
            <NetworkUsage value={c.netIO} />
          </td>
          <td className="ports-col">
            <PortLinks ports={c.ports} engineHost={host} />
          </td>
          <td>
            <ContainerActionButtons
              container={c}
              disabled={locked || busy.has(c.id)}
              onAction={handleAction}
              logsActive={logsContainer?.id === c.id}
              terminalActive={terminalContainer?.id === c.id}
            />
          </td>
        </tr>
        {expanded && (
          <MonitoringRow
            container={c}
            disabled={locked || busy.has(c.id)}
            nested={nested}
            onClose={() => {
              toggle();
              document.getElementById("monitor-" + c.id)?.focus();
            }}
          />
        )}
      </Fragment>
    );
  }
  return (
    <div className={dashboard ? "inventory" : "page inventory"}>
      {!dashboard && (
        <header className="page-header">
          <div>
            <h1>Containers</h1>
            <p>
              {filtered.length} of {containers.length} · {containers.filter((c) => c.status === "running").length}{" "}
              running
            </p>
          </div>
          <Button disabled={locked} onClick={() => setRunDialogOpen(true)}>
            <Plus size={16} />
            Run Container
          </Button>
        </header>
      )}
      <div className="tools-row">
        {dashboard && (
          <h2 className="inventory-heading">
            <Box size={16} className="text-primary" />
            Containers
          </h2>
        )}
        {!dashboard && (
          <div className="relative flex-1 min-w-36">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
            <Input
              type="search"
              aria-label="Filter containers by name, image, ID, port or project"
              placeholder="Filter containers..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="pl-9"
            />
          </div>
        )}
        <ToggleGroup
          type="single"
          value={status}
          onValueChange={(v) => v && update({ status: v })}
          variant="outline"
          size="sm"
          className="states"
        >
          {["all", "running", "stopped", "paused", "restarting"].map((v) => (
            <ToggleGroupItem key={v} value={v} aria-label={"Show " + v + " containers"}>
              {v[0].toUpperCase() + v.slice(1)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <select
          className="sort"
          value={sort}
          aria-label="Sort containers"
          onChange={(e) => update({ sort: e.target.value })}
        >
          <option value="default">Engine order</option>
          <option value="name">Name A–Z</option>
          <option value="attention">Status</option>
          <option value="cpu">Highest CPU</option>
          <option value="memory">Highest memory</option>
          <option value="size">Most disk space</option>
        </select>
        {dashboard && (
          <Link className="text-sm text-link inline-flex gap-1 items-center" to="/containers">
            Open inventory <ArrowUpRight size={16} />
          </Link>
        )}
      </div>
      <fieldset disabled={locked || busy.size > 0}>
        {hasSelection && (
          <div className="bulk-actions">
            <span className="font-mono text-[11px] text-muted-foreground whitespace-nowrap">
              {selection.selectedCount} selected
              {sizes && " · " + formatDiskTotal(selectedContainers.map((c) => sizes[c.id]))}
            </span>
            <button
              type="button"
              onClick={() => void handleBulkAction("start")}
              className="text-success"
              title="Start selected containers"
            >
              <Play className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleBulkAction("stop")}
              className="text-destructive"
              title="Stop selected containers"
            >
              <Square className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleBulkAction("restart")}
              className="text-primary"
              title="Restart selected containers"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleBulkAction("remove")}
              className="text-destructive ml-2"
              title="Delete selected containers"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </fieldset>
      {busy.size > 0 && (
        <p role="status">
          Updating{" "}
          {containers
            .filter((c) => busy.has(c.id))
            .map((c) => c.name)
            .join(", ")}
          …
        </p>
      )}
      {(progress || stackPending) && <p role="status">{progress || "Updating project…"}</p>}
      {!!failures.length && hasSelection && (
        <p role="alert">
          Failed · {failures.join(", ")}.{" "}
          {retry && (
            <button className="text-link" disabled={locked} onClick={() => void handleBulkAction(retry)}>
              Retry selected · {retry}
            </button>
          )}
        </p>
      )}
      {containersQuery.error && (
        <ReadError resource="containers" retry={containersQuery.refetch} updated={containersQuery.dataUpdatedAt} />
      )}
      {bySize && <SizesNotice query={diskUsage} />}
      {containersQuery.isLoading ? (
        <ApiState title="Loading containers" description="Reading the engine inventory…" />
      ) : !rows.length ? (
        !containersQuery.error && (
          <div className="empty">
            {filter || status !== "all" ? (
              <>
                No {status === "all" ? "" : status} containers match.{" "}
                <button onClick={() => update({ status: "", q: "" })}>Clear filters</button>
              </>
            ) : (
              "No containers yet. Run a container to get started."
            )}
          </div>
        )
      ) : (
        <div className="table-frame">
          <table className="fleet">
            <thead>
              <tr>
                <th scope="col">
                  <Checkbox
                    aria-label={"Select all " + prefix + "containers"}
                    disabled={settling}
                    checked={selection.allSelected || (selection.partiallySelected ? "indeterminate" : false)}
                    onCheckedChange={(v) => selection.toggleAll(v === true)}
                  />
                </th>
                <th scope="col">Container</th>
                <th scope="col" className="image-col">
                  Image
                </th>
                <th scope="col" className="state-col">
                  Status
                </th>
                <th scope="col" className="usage-col">
                  CPU
                </th>
                <th scope="col" className="usage-col">
                  Memory
                </th>
                <th scope="col" className="io-col">
                  Net I/O
                </th>
                <th scope="col" className="ports-col">
                  Ports
                </th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rowEntries.flatMap((entry) => {
                if (entry.type === "item") return [row(entry.item)];
                const { project, items } = entry;
                const full = containers.filter((c) => c.composeProject === project);
                const running = full.some((c) => c.status === "running");
                const group = groupSelectionState(items);
                const expanded = expandedGroups[project];
                return [
                  <GroupRow
                    key={"group-" + project}
                    name={project}
                    compose
                    expanded={expanded}
                    onToggle={() => toggleGroup(project)}
                    count={
                      full.length === items.length
                        ? full.length + " containers"
                        : items.length + " of " + full.length + " visible"
                    }
                    selection={
                      <Checkbox
                        aria-label={"Select visible members of " + project}
                        disabled={settling}
                        checked={group.allSelected || (group.partiallySelected ? "indeterminate" : false)}
                        onCheckedChange={(v) => items.forEach((c) => selection.toggleOne(c.id, v === true))}
                      />
                    }
                  >
                    <td className="image-col" />
                    <td className="state-col">
                      {full.filter((c) => c.status === "running").length} of {full.length} running
                    </td>
                    <td className="usage-col" />
                    <td className="usage-col" />
                    <td className="io-col" />
                    <td className="ports-col" />
                    <td>
                      <div className="stack-actions">
                        <button
                          disabled={locked || busy.size > 0}
                          className={running ? "text-destructive" : "text-success"}
                          title={running ? "Stop stack" : "Start stack"}
                          aria-label={
                            (running ? "Stop" : "Start") + " entire project " + project + " (" + full.length + ")"
                          }
                          onClick={() => void handleGroupAction(running ? "stop" : "start", project)}
                        >
                          {running ? <Square size={16} /> : <Play size={16} />}
                        </button>
                        <button
                          disabled={locked || busy.size > 0}
                          title="Delete stack"
                          aria-label={"Delete entire project " + project}
                          onClick={() => void handleGroupAction("remove", project)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </td>
                  </GroupRow>,
                  ...(expanded ? items.map((c) => row(c, true)) : []),
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      {pager}
      {logsContainer && (
        <div className="live-panel">
          <ContainerLogs
            key={logsContainer.id}
            containerId={logsContainer.id}
            containerName={logsContainer.name}
            onClose={() => setLogsContainer(null)}
          />
        </div>
      )}
      {terminalContainer && (
        <div className="live-panel terminal">
          <ContainerExec
            mock={engineQuery.data?.mock}
            key={terminalContainer.id}
            containerId={terminalContainer.id}
            containerName={terminalContainer.name}
            onClose={() => setTerminalContainer(null)}
          />
        </div>
      )}
      {confirmationDialog}
      <RunContainerDialog
        open={runDialogOpen}
        pending={runMutation.isPending}
        onOpenChange={setRunDialogOpen}
        onRun={handleRunContainer}
      />
    </div>
  );
}

function MemoryUsage({ container: { memPercent, memUsage } }: { container: ContainerSummary }) {
  const used = memUsage?.split("/")[0].trim();
  if (memPercent == null) return used || "—";
  const percent = Math.max(0, Math.min(100, memPercent));
  return (
    <div className="memory-gauge">
      <svg viewBox="0 0 48 26" aria-hidden="true">
        <path d="M4 23a20 20 0 0 1 40 0" />
        <path
          d="M4 23a20 20 0 0 1 40 0"
          pathLength="100"
          strokeDasharray="100"
          strokeDashoffset={100 - percent}
          stroke={percent > 80 ? "var(--danger-ink)" : "hsl(var(--primary))"}
        />
      </svg>
      <span>{Math.round(percent)}%</span>
      {used && <small>{used}</small>}
    </div>
  );
}

function NetworkUsage({ value }: { value: ContainerSummary["netIO"] }) {
  const [down, up] = value?.split(/[,/]/) ?? [];
  if (!up) return value || "—";
  return (
    <>
      <div title="Download">
        <span className="text-link">↓</span> {down.replace("↓", "").trim()}
      </div>
      <div title="Upload">
        <span className="text-success">↑</span> {up.replace("↑", "").trim()}
      </div>
    </>
  );
}
