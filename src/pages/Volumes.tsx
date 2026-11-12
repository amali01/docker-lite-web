import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Boxes, ChevronDown, ChevronRight, HardDrive, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ApiState } from "@/components/ApiState";
import { destructiveActionLabel } from "@/components/ConfirmDestructiveDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useConfirmDestructive } from "@/hooks/use-confirm-destructive";
import { useTableSelection } from "@/hooks/use-table-selection";
import { useCreateVolume, useRemoveVolume, useVolumes, dropVolumeFromCache, volumesQueryKey } from "@/hooks/use-volumes";
import { removeVolume } from "@/lib/api/resources";
import { runBulkAction } from "@/lib/bulk-action";
import { VolumeSummary } from "@/lib/api/types";
import { inferComposeProjectFromName, useResourceGroups } from "@/lib/resource-groups";

const projectOf = (volume: VolumeSummary) => inferComposeProjectFromName(volume.name);

export default function Volumes() {
  const [filter, setFilter] = useState("");
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  const volumesQuery = useVolumes();
  const queryClient = useQueryClient();
  const createMutation = useCreateVolume();
  const removeMutation = useRemoveVolume();
  const { confirm, confirmationDialog } = useConfirmDestructive();

  const volumes = volumesQuery.data ?? [];
  const filtered = volumes.filter((volume) => volume.name.toLowerCase().includes(filter.toLowerCase()));
  const selection = useTableSelection(filtered.map((volume) => volume.name));

  const selectedVolumes = volumes.filter((volume) => selection.selectedIds.includes(volume.name));
  const hasSelection = selection.selectedCount > 0;

  const { rowEntries, expandedGroups, toggleGroup, groupSelectionState } = useResourceGroups({
    items: filtered,
    getProject: projectOf,
    getId: (volume) => volume.name,
    selectedIds: selection.selectedIds,
  });

  if (volumesQuery.isLoading) {
    return (
      <div className="p-6">
        <ApiState title="Loading volumes" description="DockLite is fetching Docker volumes." />
      </div>
    );
  }

  if (volumesQuery.error) {
    return (
      <div className="p-6">
        <ApiState title="Unable to load volumes" description="The backend could not list Docker volumes." />
      </div>
    );
  }

  // Deleting a volume deletes what is inside it, which is the one thing in
  // DockLite that no amount of re-pulling or recreating brings back.
  const confirmVolumeRemoval = (targets: VolumeSummary[], { title, description }: { title: string; description: string }) =>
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
    runBulkAction(items, async (volume) => {
        await removeVolume(volume.name);
        dropVolumeFromCache(queryClient, volume.name);
      }, {
      verb: "Removed",
      noun: "volume",
      ...(project ? { context: project } : {}),
    }).finally(() => queryClient.invalidateQueries({ queryKey: volumesQueryKey })); // one refetch per batch, not per item

  const handleBulkAction = async () => {
    if (selectedVolumes.length === 0) return;

    const confirmed = await confirmVolumeRemoval(selectedVolumes, {
      title: `${destructiveActionLabel("Delete", selectedVolumes.length, "volume")}?`,
      description: `DockLite will delete ${selectedVolumes.length === 1 ? "this volume" : "these volumes"} from the engine.`,
    });

    if (!confirmed) return;

    await removeVolumes(selectedVolumes);
    selection.toggleAll(false);
  };

  // Stack cleanup only touches volumes nothing is attached to.
  const handleGroupAction = async (project: string, items: VolumeSummary[]) => {
    const targets = items.filter((volume) => !volume.inUse);

    if (targets.length === 0) return;

    const confirmed = await confirmVolumeRemoval(targets, {
      title: `${destructiveActionLabel("Delete", targets.length, "volume")}?`,
      description: `DockLite will delete the unused ${targets.length === 1 ? "volume" : "volumes"} in ${project}. Volumes a container is still using are left alone.`,
    });

    if (!confirmed) return;

    await removeVolumes(targets, project);
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Volumes</h1>
          <p className="text-sm text-muted-foreground mt-0.5">{volumes.length} volumes</p>
        </div>
        <Button size="sm" className="gap-1.5 font-mono text-xs w-full sm:w-auto" onClick={() => setCreateDialogOpen(true)}>
          <Plus className="w-3.5 h-3.5" /> Create Volume
        </Button>
      </div>

      <div className="flex flex-col md:flex-row gap-3 md:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Filter volumes..." value={filter} onChange={(event) => setFilter(event.target.value)} className="pl-9 bg-card border-border font-mono text-sm h-9" />
        </div>
        {hasSelection && (
          <div className="flex items-center gap-2 rounded-md border border-border bg-card px-2 h-9 py-0 md:ml-auto">
            <span className="font-mono text-[11px] text-muted-foreground whitespace-nowrap">
              {selection.selectedCount} selected
            </span>
            <button type="button" onClick={() => void handleBulkAction()} className="inline-flex h-9 w-10 items-center justify-center rounded-md bg-destructive text-destructive-foreground transition-colors hover:bg-destructive/90" title="Delete selected"><Trash2 className="h-4 w-4" /></button>
          </div>
        )}
      </div>

      <div className="bg-card border border-border rounded-md overflow-hidden">
        <div className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground font-mono uppercase tracking-wider">
              <th className="w-10 p-3">
                <Checkbox aria-label="Select all" checked={selection.allSelected ? true : selection.partiallySelected ? "indeterminate" : false} onCheckedChange={(checked) => selection.toggleAll(checked === true)} />
              </th>
              <th className="text-left p-3">Name</th>
              <th className="text-left p-3">Driver</th>
              <th className="text-left p-3">Mount Point</th>
              <th className="text-left p-3">Size</th>
              <th className="text-left p-3">In Use</th>
              <th className="text-right p-3 sticky right-0 bg-card z-20 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="p-8 text-center font-mono text-muted-foreground">
                  {filter ? `No volumes match "${filter}".` : "No volumes yet — created volumes will show up here."}
                </td>
              </tr>
            )}
            {rowEntries.map((entry) => {
              if (entry.type === "group") {
                const groupState = groupSelectionState(entry.items);
                return (
                  <Fragment key={`group-${entry.project}`}>
                    <tr onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a, input, [role="checkbox"], .cursor-default')) toggleGroup(entry.project); }} className="cursor-pointer group border-b border-border/50 bg-muted/20 hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <Checkbox checked={groupState.allSelected ? true : groupState.partiallySelected ? "indeterminate" : false} onCheckedChange={(checked) => { entry.items.forEach((v) => selection.toggleOne(v.name, checked === true)); }} />
                      </td>
                      <td className="p-3 relative">
                        {expandedGroups[entry.project] && (
                          <div className="absolute left-[20px] top-1/2 -bottom-[1px] w-px bg-primary/50 z-0" />
                        )}
                        <button type="button" onClick={() => toggleGroup(entry.project)} className="flex items-center gap-2 text-left relative z-10">
                          {expandedGroups[entry.project] ? <ChevronDown className="h-4 w-4 text-primary" /> : <ChevronRight className="h-4 w-4 text-primary" />}
                          <Boxes className="h-4 w-4 text-primary" />
                          <div>
                            <div className="font-mono font-medium text-foreground">{entry.project}</div>
                            <div className="font-mono text-[10px] text-muted-foreground">Compose Stack • {entry.items.length} volumes</div>
                          </div>
                        </button>
                      </td>
                      <td className="p-3 text-muted-foreground">—</td>
                      <td className="p-3 text-muted-foreground">—</td>
                      <td className="p-3 text-muted-foreground">—</td>
                      <td className="p-3 text-muted-foreground">—</td>
                      <td className="p-3 sticky right-0 bg-muted z-10 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l group-hover:bg-muted transition-colors">
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => void handleGroupAction(entry.project, entry.items)} className="rounded p-2 text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Delete unused stack volumes">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {expandedGroups[entry.project] && entry.items.map((volume, index, arr) => (
                      <tr key={volume.name} className="group border-b border-border/50 hover:bg-muted/30 transition-colors">
                        <td className="p-3"><Checkbox checked={selection.selectedIds.includes(volume.name)} onCheckedChange={(checked) => selection.toggleOne(volume.name, checked === true)} /></td>
                        <td className="p-3 relative">
                          <div className="absolute left-[20px] top-0 bottom-1/2 w-px bg-primary/50 z-0" />
                          {index !== arr.length - 1 && (
                            <div className="absolute left-[20px] top-1/2 -bottom-[1px] w-px bg-primary/50 z-0" />
                          )}
                          <div className="absolute left-[20px] top-1/2 w-[20px] h-px bg-primary/50 z-0" />
                          <div className="flex items-center gap-2 pl-6 relative z-10">
                            <div className="h-2 w-2 rounded-full border border-primary/60 bg-background shrink-0" />
                            <div className="font-mono font-medium text-foreground max-w-[8rem] truncate md:max-w-[11rem] lg:max-w-[14rem] xl:max-w-[18rem]" title={volume.name}>{volume.name}</div>
                          </div>
                        </td>
                        <td className="p-3 font-mono text-muted-foreground">{volume.driver}</td>
                        <td className="p-3 font-mono text-muted-foreground text-[11px] max-w-[200px] truncate" title={volume.mountpoint}>{volume.mountpoint}</td>
                        <td className="p-3 font-mono text-muted-foreground">{volume.size}</td>
                        <td className="p-3"><span className={`font-mono text-[11px] px-1.5 py-0.5 rounded ${volume.inUse ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"}`}>{volume.inUse ? "Yes" : "No"}</span></td>
                        <td className="p-3 sticky right-0 bg-card z-10 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l group-hover:bg-muted">
                          <div className="flex items-center justify-end gap-1">
                            <button onClick={() => void handleRemove(volume)} className="p-2 rounded hover:bg-destructive/10 text-destructive disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" disabled={volume.inUse}><Trash2 className="w-3.5 h-3.5" /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                );
              }
              const volume = entry.item;
              return (
                <tr key={volume.name} className="border-b border-border/50 hover:bg-muted/30 transition-colors group">
                  <td className="p-3"><Checkbox checked={selection.selectedIds.includes(volume.name)} onCheckedChange={(checked) => selection.toggleOne(volume.name, checked === true)} /></td>
                  <td className="p-3 font-mono font-medium text-foreground flex items-center gap-2"><HardDrive className="w-3.5 h-3.5 text-primary" />{volume.name}</td>
                  <td className="p-3 font-mono text-muted-foreground">{volume.driver}</td>
                  <td className="p-3 font-mono text-muted-foreground text-[11px] max-w-[200px] truncate">{volume.mountpoint}</td>
                  <td className="p-3 font-mono text-muted-foreground">{volume.size}</td>
                  <td className="p-3"><span className={`font-mono text-[11px] px-1.5 py-0.5 rounded ${volume.inUse ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"}`}>{volume.inUse ? "Yes" : "No"}</span></td>
                  <td className="p-3 sticky right-0 bg-card z-10 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l group-hover:bg-muted">
                    <div className="flex items-center justify-end gap-1">
                      <button onClick={() => void handleRemove(volume)} className="p-2 rounded hover:bg-destructive/10 text-destructive disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" disabled={volume.inUse}><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>

      {confirmationDialog}

      <PromptDialog open={createDialogOpen} title="Create Volume" label="Volume name" placeholder="e.g. postgres-data" confirmLabel="Create Volume" pending={createMutation.isPending} onOpenChange={setCreateDialogOpen} onSubmit={async (value) => { try { const volume = await createMutation.mutateAsync({ name: value }); toast.success(`Created ${volume.name}`); } catch (e) { toast.error("Unable to create volume"); throw e; } }} />
    </div>
  );
}
