import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Copy, Download, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ApiState } from "@/components/ApiState";
import { destructiveActionLabel } from "@/components/ConfirmDestructiveDialog";
import { PromptDialog } from "@/components/PromptDialog";
import { Button } from "@/components/ui/button";
import { ResourceTable } from "@/components/ResourceTable";
import { matchesText, matchesUsage, ReadError, UsageFilter, useInventoryParams, usePage } from "@/components/Inventory";
import { Input } from "@/components/ui/input";
import { useConfirmDestructive } from "@/hooks/use-confirm-destructive";
import { outdateDiskUsage } from "@/hooks/use-disk-usage";
import { useTableSelection } from "@/hooks/use-table-selection";
import { formatDiskBytes } from "@/lib/format-bytes";
import { useImages, usePullImage, useRemoveImage, imagesQueryKey } from "@/hooks/use-images";
import { removeImage } from "@/lib/api/resources";
import { runBulkAction } from "@/lib/bulk-action";
import { copyToClipboard } from "@/lib/clipboard";
import { ImageSummary } from "@/lib/api/types";
import { inferComposeProjectFromName, keepGroupsTogether, sortByName, ungrouped } from "@/lib/resource-groups";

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
  const { filter, setFilter, params, update } = useInventoryParams();
  const [progress, setProgress] = useState("");
  const [failed, setFailed] = useState<string[]>([]);
  const [pullDialogOpen, setPullDialogOpen] = useState(false);

  const imagesQuery = useImages();
  const queryClient = useQueryClient();
  const [pullStatus, setPullStatus] = useState("");
  const pullMutation = usePullImage(setPullStatus);
  const removeMutation = useRemoveImage();
  const { confirm, confirmationDialog } = useConfirmDestructive();

  const images = imagesQuery.data ?? [];

  const identify = (item: ImageSummary) => item.id;
  const label = (item: ImageSummary) => item.repository + ":" + item.tag;
  const usage = params.get("usage") ?? "";
  const filtered = images.filter(
    (item) =>
      matchesUsage(item.inUse, usage) &&
      matchesText(filter, [item.repository, item.tag, ...(item.tags ?? []), item.id, item.size, item.created]),
  );
  const bySize = params.get("sort") === "size";
  const groupOf = bySize ? ungrouped : projectOf;
  const sorted = bySize
    ? filtered.sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))
    : params.get("sort") === "name"
      ? sortByName(filtered, label, projectOf)
      : keepGroupsTogether(filtered, projectOf);
  const { rows, pager } = usePage(sorted, groupOf);
  const selection = useTableSelection(rows.map(identify));
  const selectedImages = rows.filter((item) => selection.selectedIdSet.has(identify(item)));
  const selectedBytes = selectedImages.reduce((sum, image) => sum + (image.sizeBytes ?? 0), 0);
  const locked = !!(imagesQuery.error || progress || removeMutation.isPending);

  if (imagesQuery.isLoading) {
    return (
      <div className="p-6">
        <ApiState title="Loading images" description="DockLite is fetching the local image cache." />
      </div>
    );
  }

  const confirmImageRemoval = (
    targets: ImageSummary[],
    { title, description }: { title: string; description: string },
  ) =>
    confirm({
      title,
      description,
      items: targets.flatMap((image) => (image.tags?.length ? image.tags : [label(image)])),
      consequence:
        targets.length === 1
          ? "The removal is forced, so it goes even if a stopped container still references it. Getting it back means pulling or building it again."
          : "Removals are forced, so they go even if stopped containers still reference them. Getting them back means pulling or building them again.",
      confirmLabel: destructiveActionLabel("Remove", targets.length, "image"),
    });

  const handleRemove = async (image: ImageSummary) => {
    const confirmed = await confirmImageRemoval([image], {
      title: "Remove image?",
      description: "DockLite will remove this image from the engine cache.",
    });

    if (!confirmed) return;

    try {
      await removeMutation.mutateAsync({ id: image.id, tags: image.tags });
      toast.success(`Removed ${image.repository}:${image.tag}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to remove image");
    }
  };

  const removeTag = async (image: ImageSummary, tag: string) => {
    if (
      !(await confirm({
        title: "Remove tag?",
        description: "This removes one reference. The other tags keep the image available.",
        items: [tag],
        consequence: "Commands using this tag may need to pull the image again.",
        confirmLabel: "Remove tag",
      }))
    )
      return;
    try {
      await removeMutation.mutateAsync({ id: image.id, tags: image.tags, tag });
      toast.success("Removed " + tag);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Tag removal failed");
    }
  };
  const removeImages = (items: ImageSummary[], project?: string) =>
    runBulkAction(items, (image) => removeImage(image.id, image.tags), {
      onProgress: (n) => setProgress("Removing " + n + " of " + items.length),
      verb: "Removed",
      noun: "image",
      ...(project ? { context: project } : {}),
    }).finally(() => {
      outdateDiskUsage(queryClient);
      return queryClient.invalidateQueries({ queryKey: imagesQueryKey }); // one refetch per batch, not per item
    });

  const handleBulkAction = async () => {
    if (selectedImages.length === 0) return;

    const confirmed = await confirmImageRemoval(selectedImages, {
      title: `${destructiveActionLabel("Remove", selectedImages.length, "image")}?`,
      description: `DockLite will remove ${selectedImages.length === 1 ? "this image" : "these images"} from the engine cache.`,
    });

    if (!confirmed) return;

    const result = await removeImages(selectedImages);
    setProgress("");
    setFailed(result.failed.map(label));
    selection.replace(result.failed.map(identify));
  };
  return (
    <div className="page inventory">
      <header className="page-header">
        <div>
          <h1>Images</h1>
          <p>{filtered.length} images</p>
        </div>
        <Button disabled={locked} onClick={() => setPullDialogOpen(true)}>
          <Download size={16} />
          Pull Image
        </Button>
      </header>
      <div className="tools-row">
        <div className="relative flex-1 min-w-36">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
          <Input
            type="search"
            aria-label="Filter images"
            placeholder="Filter images..."
            className="pl-9"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <UsageFilter noun="images" value={usage} onChange={(v) => update({ usage: v })} />
        <select
          className="sort"
          aria-label="Sort images"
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
            {/* Layers shared with images that stay are not freed, so the sum is the most it can be. */}
            {selectedBytes > 0 && " · up to " + formatDiskBytes(selectedBytes)}
          </Button>
        )}
      </div>
      {progress && <p role="status">{progress}</p>}
      {!progress && failed.length > 0 && selection.selectedCount > 0 && (
        <p role="alert">Failed · {failed.join(", ")}. Selected for retry.</p>
      )}
      {imagesQuery.error && (
        <ReadError resource="images" retry={imagesQuery.refetch} updated={imagesQuery.dataUpdatedAt} />
      )}
      {rows.length ? (
        <ResourceTable
          items={rows}
          all={sorted}
          getId={identify}
          name={label}
          getProject={groupOf}
          protectedReason={() => ""}
          pending={locked}
          selection={selection}
          remove={handleRemove}
          columns={["Repository", "Image ID", "Size", "Created"]}
          cells={(item) => (
            <>
              <td>
                <details>
                  <summary title={item.repository + ":" + item.tag}>
                    {item.repository}
                    <span className="text-link">:{item.tag}</span>
                  </summary>
                  <p>{item.id}</p>
                  <p>
                    {item.size} · {item.created}
                  </p>
                  {item.tags?.map((tag) => (
                    <p key={tag}>
                      {tag}{" "}
                      {item.tags && item.tags.length > 1 && (
                        <button className="text-link" disabled={locked} onClick={() => void removeTag(item, tag)}>
                          Remove tag
                        </button>
                      )}
                    </p>
                  ))}
                </details>
                <small>
                  {item.inUse == null ? "Usage unknown" : item.inUse ? "In use" : "Unused"}
                  <span className="size-inline"> · {item.size}</span>
                </small>
              </td>
              <td>
                <span className="truncate block">{item.id}</span>
              </td>
              <td>{item.size}</td>
              <td>{item.created}</td>
            </>
          )}
          extra={(item) => (
            <button
              title="Copy ID"
              aria-label={"Copy ID for " + label(item)}
              onClick={() => void handleCopyId(item.id)}
            >
              <Copy size={16} />
            </button>
          )}
        />
      ) : (
        !imagesQuery.error && (
          <div className="empty">
            {filter || usage ? (
              <>
                No matches. <button onClick={() => update({ q: "", usage: "" })}>Clear filters</button>
              </>
            ) : (
              "No images yet."
            )}
          </div>
        )
      )}
      {pager}
      {confirmationDialog}
      <PromptDialog
        open={pullDialogOpen}
        title="Pull Image"
        label="Image"
        placeholder="e.g. postgres:16"
        confirmLabel="Pull Image"
        pendingLabel="Pulling image…"
        pending={pullMutation.isPending}
        status={pullStatus}
        onOpenChange={setPullDialogOpen}
        onSubmit={async (value) => {
          setPullStatus("");
          const image = await pullMutation.mutateAsync({ image: value });
          toast.success(`Pulled ${image.repository}:${image.tag}`);
        }}
      />
    </div>
  );
}
