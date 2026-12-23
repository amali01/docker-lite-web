import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ApiState } from "@/components/ApiState";
import { destructiveActionLabel } from "@/components/ConfirmDestructiveDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { Button } from "@/components/ui/button";
import { ResourceTable } from "@/components/ResourceTable";
import { matchesText, matchesUsage, ReadError, SizesNotice, UsageFilter, useInventoryParams, usePage } from "@/components/Inventory";
import { Input } from "@/components/ui/input";
import { useConfirmDestructive } from "@/hooks/use-confirm-destructive";
import { outdateDiskUsage, useDiskUsage } from "@/hooks/use-disk-usage";
import { useTableSelection } from "@/hooks/use-table-selection";
import { formatDiskBytes, formatDiskTotal } from "@/lib/format-bytes";
import {
  useCreateVolume,
  useRemoveVolume,
  useVolumes,
  dropVolumeFromCache,
  volumesQueryKey,
} from "@/hooks/use-volumes";
import { removeVolume } from "@/lib/api/resources";
import { runBulkAction } from "@/lib/bulk-action";
import { VolumeSummary } from "@/lib/api/types";
import { inferComposeProjectFromName, keepGroupsTogether, sortByName, ungrouped } from "@/lib/resource-groups";

const projectOf = (volume: VolumeSummary) => inferComposeProjectFromName(volume.name);

/** Docker names a volume nobody named with 64 hex digits; the first 12 identify it, as for containers. */
const isAnonymous = (volume: VolumeSummary) => /^[0-9a-f]{64}$/.test(volume.name);

export default function Volumes() {
  const { filter, setFilter, params, update } = useInventoryParams();
  const [progress, setProgress] = useState("");
  const [failed, setFailed] = useState<string[]>([]);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  const volumesQuery = useVolumes();
  const queryClient = useQueryClient();
  const createMutation = useCreateVolume();
  const removeMutation = useRemoveVolume();
  const { confirm, confirmationDialog } = useConfirmDestructive();

  const volumes = volumesQuery.data ?? [];

  const identify = (item: VolumeSummary) => item.name;
  const reason = (item: VolumeSummary) => (item.inUse == null ? "Usage unknown" : item.inUse ? "In use" : "");
  const label = (item: VolumeSummary) => item.name;
  const shownName = (item: VolumeSummary) => (isAnonymous(item) ? item.name.slice(0, 12) : item.name);
  const usage = params.get("usage") ?? "";
  const filtered = volumes.filter(
    (item) =>
      matchesUsage(item.inUse, usage) &&
      matchesText(filter, [item.name, item.driver, item.mountpoint, item.created]),
  );
  // The volume list has no sizes; measuring them is slow, so they fill in when they arrive.
  const diskUsage = useDiskUsage();
  const sizes = diskUsage.data?.volumeSizes ?? {};
  const sizeOf = (item: VolumeSummary) =>
    Object.hasOwn(sizes, item.name) ? formatDiskBytes(sizes[item.name]) : diskUsage.isLoading ? "Measuring…" : item.size;
  const bytesOf = (item: VolumeSummary) => (Object.hasOwn(sizes, item.name) ? sizes[item.name] : undefined);
  const bySize = params.get("sort") === "size";
  const groupOf = bySize ? ungrouped : projectOf;
  const sorted = bySize
    ? filtered.sort((a, b) => (bytesOf(b) ?? 0) - (bytesOf(a) ?? 0))
    : params.get("sort") === "name"
      ? sortByName(filtered, shownName, projectOf)
      : keepGroupsTogether(filtered, projectOf);
  const { rows, pager } = usePage(sorted, groupOf);
  const eligible = rows.filter((item) => !reason(item));
  const selection = useTableSelection(eligible.map(identify));
  const selectedVolumes = eligible.filter((item) => selection.selectedIdSet.has(identify(item)));
  // Rows move when the sizes arrive, which would drop a selection made before that.
  const sorting = bySize && diskUsage.isFetching;
  const locked = !!(volumesQuery.error || progress || removeMutation.isPending || sorting);

  if (volumesQuery.isLoading) {
    return (
      <div className="p-6">
        <ApiState title="Loading volumes" description="DockLite is fetching Docker volumes." />
      </div>
    );
  }

  const confirmVolumeRemoval = (
    targets: VolumeSummary[],
    { title, description }: { title: string; description: string },
  ) =>
    confirm({
      title,
      description,
      items: targets.map((volume) => volume.name),
      consequence:
        targets.length === 1
          ? "The data in this volume is destroyed. DockLite keeps no backup and there is no undo."
          : "The data in these volumes is destroyed. DockLite keeps no backup and there is no undo.",
      confirmLabel: destructiveActionLabel("Delete", targets.length, "volume"),
    });

  const handleRemove = async (volume: VolumeSummary) => {
    const confirmed = await confirmVolumeRemoval([volume], {
      title: "Delete volume?",
      description: "DockLite will delete this volume from the engine.",
    });

    if (!confirmed) return;

    try {
      await removeMutation.mutateAsync(volume.name);
      toast.success(`Removed ${volume.name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to remove volume");
    }
  };

  const removeVolumes = (items: VolumeSummary[], project?: string) =>
    runBulkAction(
      items,
      async (volume) => {
        await removeVolume(volume.name);
        dropVolumeFromCache(queryClient, volume.name);
      },
      {
        onProgress: (n) => setProgress("Removing " + n + " of " + items.length),
        verb: "Removed",
        noun: "volume",
        ...(project ? { context: project } : {}),
      },
    ).finally(() => {
      outdateDiskUsage(queryClient);
      return queryClient.invalidateQueries({ queryKey: volumesQueryKey }); // one refetch per batch, not per item
    });

  const handleBulkAction = async () => {
    if (selectedVolumes.length === 0) return;

    const confirmed = await confirmVolumeRemoval(selectedVolumes, {
      title: `${destructiveActionLabel("Delete", selectedVolumes.length, "volume")}?`,
      description: `DockLite will delete ${selectedVolumes.length === 1 ? "this volume" : "these volumes"} from the engine.`,
    });

    if (!confirmed) return;

    const result = await removeVolumes(selectedVolumes);
    setProgress("");
    setFailed(result.failed.map(label));
    selection.replace(result.failed.map(identify));
  };
  return (
    <div className="page inventory">
      <header className="page-header">
        <div>
          <h1>Volumes</h1>
          <p>
            {filtered.length} volumes
            {rows.length !== eligible.length ? " · " + eligible.length + " removable on this page" : ""}
          </p>
        </div>
        <Button disabled={locked} onClick={() => setCreateDialogOpen(true)}>
          <Plus size={16} />
          Create Volume
        </Button>
      </header>
      <div className="tools-row">
        <div className="relative flex-1 min-w-36">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
          <Input
            type="search"
            aria-label="Filter volumes"
            placeholder="Filter volumes..."
            className="pl-9"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <UsageFilter noun="volumes" value={usage} onChange={(v) => update({ usage: v })} />
        <select
          className="sort"
          aria-label="Sort volumes"
          value={params.get("sort") ?? ""}
          onChange={(e) => update({ sort: e.target.value })}
        >
          <option value="">Engine order</option>
          <option value="name">Name A–Z</option>
          <option value="size">Largest</option>
        </select>
        {selection.selectedCount > 0 && (
          <Button
            disabled={locked}
            title="Delete selected"
            variant="destructive"
            onClick={() => void handleBulkAction()}
          >
            <Trash2 size={16} />
            Delete {selection.selectedCount} selected
            {diskUsage.data && " · " + formatDiskTotal(selectedVolumes.map(bytesOf))}
          </Button>
        )}
      </div>
      {progress && <p role="status">{progress}</p>}
      {!progress && failed.length > 0 && selection.selectedCount > 0 && (
        <p role="alert">Failed · {failed.join(", ")}. Selected for retry.</p>
      )}
      {volumesQuery.error && (
        <ReadError resource="volumes" retry={volumesQuery.refetch} updated={volumesQuery.dataUpdatedAt} />
      )}
      <SizesNotice query={diskUsage} />
      {rows.length ? (
        <ResourceTable
          items={rows}
          all={sorted}
          getId={identify}
          name={label}
          getProject={groupOf}
          protectedReason={reason}
          pending={locked}
          selection={selection}
          remove={handleRemove}
          columns={["Volume", "Driver", "Size", "Mount point"]}
          cells={(item) => (
            <>
              <td>
                <details>
                  <summary title={item.name}>{shownName(item) + (isAnonymous(item) ? "…" : "")}</summary>
                  {isAnonymous(item) && (
                    <>
                      <p>Anonymous: created for a container without being given a name</p>
                      <p className="select-all">{item.name}</p>
                    </>
                  )}
                  <p>
                    {item.driver} · {sizeOf(item)}
                  </p>
                  <p className="select-all">{item.mountpoint}</p>
                </details>
                <small>
                  {reason(item) || "Unused"}
                  <span className="size-inline"> · {sizeOf(item)}</span> · {item.created}
                </small>
              </td>
              <td>{item.driver}</td>
              <td>{sizeOf(item)}</td>
              <td>
                <span className="truncate block select-all" title={item.mountpoint}>
                  {item.mountpoint}
                </span>
              </td>
            </>
          )}
        />
      ) : (
        !volumesQuery.error && (
          <div className="empty">
            {filter || usage ? (
              <>
                No matches. <button onClick={() => update({ q: "", usage: "" })}>Clear filters</button>
              </>
            ) : (
              "No volumes yet."
            )}
          </div>
        )
      )}
      {pager}
      {confirmationDialog}
      <PromptDialog
        open={createDialogOpen}
        title="Create Volume"
        label="Volume name"
        placeholder="e.g. postgres-data"
        confirmLabel="Create Volume"
        pending={createMutation.isPending}
        onOpenChange={setCreateDialogOpen}
        onSubmit={async (value) => {
          const volume = await createMutation.mutateAsync({ name: value });
          toast.success(`Created ${volume.name}`);
        }}
      />
    </div>
  );
}
