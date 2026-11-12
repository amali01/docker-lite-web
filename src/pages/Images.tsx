import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Boxes, ChevronDown, ChevronRight, Copy, Download, Image as ImageIcon, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ApiState } from "@/components/ApiState";
import { destructiveActionLabel } from "@/components/ConfirmDestructiveDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useConfirmDestructive } from "@/hooks/use-confirm-destructive";
import { useTableSelection } from "@/hooks/use-table-selection";
import { useImages, usePullImage, useRemoveImage, imagesQueryKey } from "@/hooks/use-images";
import { removeImage } from "@/lib/api/resources";
import { runBulkAction } from "@/lib/bulk-action";
import { copyToClipboard } from "@/lib/clipboard";
import { ImageSummary } from "@/lib/api/types";
import { inferComposeProjectFromName, useResourceGroups } from "@/lib/resource-groups";

const projectOf = (image: ImageSummary) => {
  if (image.repository === "<none>") return null;

  const repoParts = image.repository.split("/");
  const baseName = repoParts[repoParts.length - 1];

  return inferComposeProjectFromName(baseName);
};

// navigator.clipboard is undefined outside a secure context, which is exactly
// what remote mode serves over. copyToClipboard falls back and never throws.
async function handleCopyId(id: string) {
  if (await copyToClipboard(id)) {
    toast.success("Copied ID");
    return;
  }

  toast.error("Unable to copy ID");
}

export default function Images() {
  const [filter, setFilter] = useState("");
  const [pullDialogOpen, setPullDialogOpen] = useState(false);

  const imagesQuery = useImages();
  const queryClient = useQueryClient();
  const pullMutation = usePullImage();
  const removeMutation = useRemoveImage();
  const { confirm, confirmationDialog } = useConfirmDestructive();

  const images = imagesQuery.data ?? [];
  const filtered = images.filter(
    (image) =>
      image.repository.toLowerCase().includes(filter.toLowerCase()) ||
      image.tag.toLowerCase().includes(filter.toLowerCase()),
  );
  const selection = useTableSelection(filtered.map((image) => image.id));

  const selectedImages = images.filter((image) => selection.selectedIds.includes(image.id));
  const hasSelection = selection.selectedCount > 0;

  const { rowEntries, expandedGroups, toggleGroup, groupSelectionState } = useResourceGroups({
    items: filtered,
    getProject: projectOf,
    getId: (image) => image.id,
    selectedIds: selection.selectedIds,
  });

  if (imagesQuery.isLoading) {
    return (
      <div className="p-6">
        <ApiState title="Loading images" description="DockLite is fetching the local image cache." />
      </div>
    );
  }

  if (imagesQuery.error) {
    return (
      <div className="p-6">
        <ApiState title="Unable to load images" description="The backend could not list Docker images." />
      </div>
    );
  }

  // The server removes images with force, so a stopped container still holding
  // a reference is not the safety net people assume it is.
  const confirmImageRemoval = (targets: ImageSummary[], { title, description }: { title: string; description: string }) =>
    confirm({
      title,
      description,
      items: targets.map((image) => `${image.repository}:${image.tag}`),
      consequence:
        targets.length === 1
          ? "The removal is forced, so it goes even if a stopped container still references it. Getting it back means pulling or building it again."
          : "Removals are forced, so they go even if stopped containers still reference them. Getting them back means pulling or building them again.",
      confirmLabel: destructiveActionLabel("Remove", targets.length, "image"),
    });

  const handleRemove = async (image: ImageSummary) => {
    const confirmed = await confirmImageRemoval([image], {
      title: "Remove image?",
      description: "DockLite will remove this image from the local cache.",
    });

    if (!confirmed) return;

    try {
      await removeMutation.mutateAsync(image.id);
      toast.success(`Removed ${image.repository}:${image.tag}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to remove image");
    }
  };

  const removeImages = (items: ImageSummary[], project?: string) =>
    runBulkAction(items, (image) => removeImage(image.id), {
      verb: "Removed",
      noun: "image",
      ...(project ? { context: project } : {}),
    }).finally(() => queryClient.invalidateQueries({ queryKey: imagesQueryKey })); // one refetch per batch, not per item

  const handleBulkAction = async () => {
    if (selectedImages.length === 0) return;

    const confirmed = await confirmImageRemoval(selectedImages, {
      title: `${destructiveActionLabel("Remove", selectedImages.length, "image")}?`,
      description: `DockLite will remove ${selectedImages.length === 1 ? "this image" : "these images"} from the local cache.`,
    });

    if (!confirmed) return;

    await removeImages(selectedImages);
    selection.toggleAll(false);
  };

  const handleGroupAction = async (project: string, items: ImageSummary[]) => {
    if (items.length === 0) return;

    const confirmed = await confirmImageRemoval(items, {
      title: `${destructiveActionLabel("Remove", items.length, "image")}?`,
      description: `DockLite will remove every image built for ${project} from the local cache.`,
    });

    if (!confirmed) return;

    await removeImages(items, project);
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Images</h1>
          <p className="text-sm text-muted-foreground mt-0.5">{images.length} images</p>
        </div>
        <Button size="sm" className="gap-1.5 font-mono text-xs w-full sm:w-auto" onClick={() => setPullDialogOpen(true)}>
          <Download className="w-3.5 h-3.5" /> Pull Image
        </Button>
      </div>

      <div className="flex flex-col md:flex-row gap-3 md:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input placeholder="Filter images..." value={filter} onChange={(event) => setFilter(event.target.value)} className="pl-9 bg-card border-border font-mono text-sm h-9" />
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
        <table className="w-full text-xs lg:min-w-[48rem]">
          <thead>
            <tr className="border-b border-border text-muted-foreground font-mono uppercase tracking-wider">
              <th className="w-10 p-3">
                <Checkbox aria-label="Select all" checked={selection.allSelected ? true : selection.partiallySelected ? "indeterminate" : false} onCheckedChange={(checked) => selection.toggleAll(checked === true)} />
              </th>
              <th className="text-left p-3">Repository</th>
              <th className="text-left p-3 hidden sm:table-cell">Tag</th>
              <th className="text-left p-3 hidden md:table-cell">Image ID</th>
              <th className="text-left p-3 hidden lg:table-cell">Size</th>
              <th className="text-left p-3 hidden lg:table-cell">Created</th>
              <th className="text-right p-3 sticky right-0 bg-card z-20 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="p-8 text-center font-mono text-muted-foreground">
                  {filter ? `No images match "${filter}".` : "No images yet — pulled and built images will show up here."}
                </td>
              </tr>
            )}
            {rowEntries.map((entry) => {
              if (entry.type === "group") {
                const groupState = groupSelectionState(entry.items);
                return (
                  <Fragment key={`group-${entry.project}`}>
                    <tr className="group border-b border-border/50 bg-muted/20 hover:bg-muted/30 transition-colors">
                      <td className="p-3">
                        <Checkbox checked={groupState.allSelected ? true : groupState.partiallySelected ? "indeterminate" : false} onCheckedChange={(checked) => { entry.items.forEach((i) => selection.toggleOne(i.id, checked === true)); }} />
                      </td>
                      <td className="p-3">
                        <button onClick={() => toggleGroup(entry.project)} className="flex items-center gap-2 text-left">
                          {expandedGroups[entry.project] ? <ChevronDown className="h-4 w-4 text-primary" /> : <ChevronRight className="h-4 w-4 text-primary" />}
                          <Boxes className="h-4 w-4 text-primary" />
                          <div>
                            <div className="font-mono font-medium text-foreground">{entry.project}</div>
                            <div className="font-mono text-[10px] text-muted-foreground">Compose Stack • {entry.items.length} images</div>
                          </div>
                        </button>
                      </td>
                      <td className="p-3 text-muted-foreground hidden sm:table-cell">—</td>
                      <td className="p-3 text-muted-foreground hidden md:table-cell">—</td>
                      <td className="p-3 text-muted-foreground hidden lg:table-cell">—</td>
                      <td className="p-3 text-muted-foreground hidden lg:table-cell">—</td>
                      <td className="p-3 sticky right-0 bg-muted z-10 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l group-hover:bg-muted transition-colors">
                        <div className="flex items-center justify-end gap-1">
                          <button onClick={() => void handleGroupAction(entry.project, entry.items)} className="rounded p-2 text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Delete stack images">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    {expandedGroups[entry.project] && entry.items.map((image) => (
                      <tr key={image.id} className="group border-b border-border/50 hover:bg-muted/30 transition-colors">
                        <td className="p-3"><Checkbox checked={selection.selectedIds.includes(image.id)} onCheckedChange={(checked) => selection.toggleOne(image.id, checked === true)} /></td>
                        <td className="p-3 font-mono text-foreground pl-8">
                          <div className="flex items-center gap-2">
                            <ImageIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                            <span style={{maxWidth:"20ch",display:"inline-block",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}} title={`${image.repository}:${image.tag}`}>{image.repository}<span className="sm:hidden text-muted-foreground">:{image.tag}</span></span>
                          </div>
                        </td>
                        <td className="p-3 hidden sm:table-cell"><span className="font-mono px-1.5 py-0.5 bg-muted rounded text-muted-foreground inline-block max-w-[10rem] lg:max-w-[14rem] truncate align-bottom" title={image.tag}>{image.tag}</span></td>
                        <td className="p-3 font-mono text-muted-foreground hidden md:table-cell">{image.id.slice(0, 19)}</td>
                        <td className="p-3 font-mono text-muted-foreground hidden lg:table-cell">{image.size}</td>
                        <td className="p-3 font-mono text-muted-foreground hidden lg:table-cell">{image.created}</td>
                        <td className="p-3 sticky right-0 bg-card z-10 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l group-hover:bg-muted">
                          <div className="flex items-center justify-end gap-1">
                            <button onClick={() => void handleCopyId(image.id)} className="p-2 rounded hover:bg-muted text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Copy ID"><Copy className="w-3.5 h-3.5" /></button>
                            <button onClick={() => void handleRemove(image)} className="p-2 rounded hover:bg-destructive/10 text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Trash2 className="w-3.5 h-3.5" /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                );
              }
              const image = entry.item;
              return (
                <tr key={image.id} className="border-b border-border/50 hover:bg-muted/30 transition-colors group">
                  <td className="p-3"><Checkbox checked={selection.selectedIds.includes(image.id)} onCheckedChange={(checked) => selection.toggleOne(image.id, checked === true)} /></td>
                  <td className="p-3 font-mono font-medium text-foreground">
                    <div className="flex items-center gap-2">
                      <ImageIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span style={{maxWidth:"20ch",display:"inline-block",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}} title={`${image.repository}:${image.tag}`}>{image.repository}<span className="sm:hidden text-muted-foreground">:{image.tag}</span></span>
                    </div>
                  </td>
                  <td className="p-3 hidden sm:table-cell"><span className="font-mono px-1.5 py-0.5 bg-muted rounded text-muted-foreground inline-block max-w-[10rem] lg:max-w-[14rem] truncate align-bottom" title={image.tag}>{image.tag}</span></td>
                  <td className="p-3 font-mono text-muted-foreground hidden md:table-cell">{image.id.slice(0, 19)}</td>
                  <td className="p-3 font-mono text-muted-foreground hidden lg:table-cell">{image.size}</td>
                  <td className="p-3 font-mono text-muted-foreground hidden lg:table-cell">{image.created}</td>
                  <td className="p-3 sticky right-0 bg-card z-10 shadow-[-12px_0_16px_-16px_rgba(0,0,0,0.85)] border-l group-hover:bg-muted">
                    <div className="flex items-center justify-end gap-1">
                      <button onClick={() => void handleCopyId(image.id)} className="p-2 rounded hover:bg-muted text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Copy ID"><Copy className="w-3.5 h-3.5" /></button>
                      <button onClick={() => void handleRemove(image)} className="p-2 rounded hover:bg-destructive/10 text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><Trash2 className="w-3.5 h-3.5" /></button>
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

      <PromptDialog open={pullDialogOpen} title="Pull Image" label="Image" placeholder="e.g. postgres:16" confirmLabel="Pull Image" pending={pullMutation.isPending} onOpenChange={setPullDialogOpen} onSubmit={async (value) => { try { const image = await pullMutation.mutateAsync({ image: value }); toast.success(`Pulled ${image.repository}:${image.tag}`); } catch (e) { toast.error("Unable to pull image"); throw e; } }} />
    </div>
  );
}
