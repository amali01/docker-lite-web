import { useRef, type ReactNode } from "react";
import { Box, Eraser, HardDrive, Image as ImageIcon, Layers, RefreshCw, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { ApiState } from "@/components/ApiState";
import { ReadError } from "@/components/Inventory";
import { Button } from "@/components/ui/button";
import { useConfirmDestructive } from "@/hooks/use-confirm-destructive";
import { useClearBuildCache, useDiskUsage } from "@/hooks/use-disk-usage";
import type { DiskUsageEntry } from "@/lib/api/types";
import { pluralize } from "@/lib/bulk-action";
import { formatDiskBytes } from "@/lib/format-bytes";

export default function DiskUsage() {
  const query = useDiskUsage();
  const { clearing, clear } = useClearBuildCache();
  const heading = useRef<HTMLHeadingElement>(null);
  const { confirm, confirmationDialog } = useConfirmDestructive();
  const usage = query.data;

  if (query.isLoading) {
    return (
      <div className="p-6">
        <ApiState title="Measuring disk usage" description="Docker is adding up its files. Large volumes take longer." />
      </div>
    );
  }

  const handleClearCache = async (cache: DiskUsageEntry) => {
    const confirmed = await confirm({
      title: "Clear build cache?",
      description: "DockLite will remove all build cache that no running build is using.",
      items: [`${pluralize(cache.count, "cache record")}, about ${formatDiskBytes(cache.reclaimableBytes)}`],
      consequence:
        "The next build of each image starts from scratch and takes longer. Images, containers and volumes stay as they are.",
      confirmLabel: "Clear build cache",
    });
    if (!confirmed) return;
    try {
      const { freedBytes } = await clear();
      toast.success(`Freed ${formatDiskBytes(freedBytes)}`);
      // The button that was pressed goes away with the cache; without this a keyboard user starts over from the top.
      heading.current?.focus();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to clear the build cache");
    }
  };

  const entries = usage ? [usage.images, usage.volumes, usage.containers, usage.buildCache] : [];
  const largest = Math.max(1, ...entries.map((entry) => entry.sizeBytes));
  const total = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  const reclaimable = entries.reduce((sum, entry) => sum + entry.reclaimableBytes, 0);

  const row = (icon: LucideIcon, name: string, unit: string, unused: string, entry: DiskUsageEntry, action: ReactNode) => {
    const Icon = icon;
    return (
      <li key={name}>
        <div className="disk-name">
          <Icon size={16} aria-hidden />
          <h2>{name}</h2>
          <small>{pluralize(entry.count, unit)}</small>
        </div>
        <div className="disk-size">{formatDiskBytes(entry.sizeBytes)}</div>
        <div className="disk-bar" aria-hidden>
          <span style={{ width: `${(100 * (entry.sizeBytes - entry.reclaimableBytes)) / largest}%` }} />
          <span className="unused" style={{ width: `${(100 * entry.reclaimableBytes) / largest}%` }} />
        </div>
        <div className="disk-action">
          {entry.reclaimableBytes > 0 ? (
            <>
              <span>
                {formatDiskBytes(entry.reclaimableBytes)} {unused}
              </span>
              {action}
            </>
          ) : (
            <span>Nothing to clean up</span>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            Disk usage
          </h1>
          {usage && (
            <p>
              Docker uses {formatDiskBytes(total)}. {formatDiskBytes(reclaimable)} of that is not in use.{" "}
              <span role="status">
                {query.isFetching
                  ? "Measuring again; these figures are from "
                  : "Measured at "}
                {new Date(query.dataUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
              </span>
            </p>
          )}
        </div>
        <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCw size={16} />
          {query.isFetching ? "Measuring…" : "Measure again"}
        </Button>
      </header>
      {query.error && <ReadError resource="disk usage" retry={query.refetch} updated={query.dataUpdatedAt} reason={query.error.message} />}
      {usage && (
        <ul className="disk">
          {row(ImageIcon, "Images", "image", "not used by any container", usage.images, (
            <Link to="/images?usage=unused&sort=size">Review unused images</Link>
          ))}
          {row(HardDrive, "Volumes", "volume", "not used by any container", usage.volumes, (
            <Link to="/volumes?usage=unused&sort=size">Review unused volumes</Link>
          ))}
          {row(Box, "Containers", "container", "written by stopped containers", usage.containers, (
            <Link to="/containers?status=stopped&sort=size">Review stopped containers</Link>
          ))}
          {row(Layers, "Build cache", "record", "can be rebuilt when needed", usage.buildCache, (
            <Button
              variant="destructive"
              disabled={clearing || Boolean(query.error)}
              onClick={() => void handleClearCache(usage.buildCache)}
            >
              <Eraser size={16} />
              {clearing ? "Clearing…" : "Clear build cache"}
            </Button>
          ))}
        </ul>
      )}
      {confirmationDialog}
    </div>
  );
}
