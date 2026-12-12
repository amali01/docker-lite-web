import { FileText, Play, RotateCcw, Square, Terminal, Trash2, ArrowUpCircle, Eye } from "lucide-react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Link } from "react-router-dom";
import { ContainerSummary } from "@/lib/api/types";
import { cn } from "@/lib/utils";

/**
 * Everything this row can ask its caller to do. The five container mutations
 * are handled by `useContainerActions` (which confirms `remove` and `rebuild`);
 * `logs` and `terminal` are presentation, and each caller decides where they go.
 */
export type ContainerActionButtonsAction = "start" | "stop" | "restart" | "rebuild" | "remove" | "logs" | "terminal";

interface ContainerActionButtonsProps {
  container: ContainerSummary;
  disabled?: boolean;
  compact?: boolean;
  logsActive?: boolean;
  terminalActive?: boolean;
  /** The container detail page renders this row too, where a link to the route already open goes nowhere. */
  showDetailsLink?: boolean;
  onAction: (action: ContainerActionButtonsAction, container: ContainerSummary) => void;
}

export function ContainerActionButtons({
  container,
  disabled = false,
  compact = false,
  logsActive,
  terminalActive,
  showDetailsLink = true,
  onAction,
}: ContainerActionButtonsProps) {
  const containerName = container.name.replace(/^\//, "");
  const [open, setOpen] = useState(false);
  const actions: [ContainerActionButtonsAction, string, LucideIcon][] = [
    ["logs", "Logs", FileText],
    ["terminal", "Terminal", Terminal],
    ["restart", "Restart", RotateCcw],
    ["rebuild", "Pull and recreate…", ArrowUpCircle],
    ["remove", "Remove…", Trash2],
  ];
  const buttonClassName = cn(
    "rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    compact ? "p-2.5 md:p-2" : "p-2",
  );
  const iconClassName = compact ? "w-3 h-3 md:w-3.5 md:h-3.5" : "w-3.5 h-3.5";

  return (
    <div className={cn("row-actions flex items-center justify-end", compact ? "gap-0.5 md:gap-1" : "gap-1")}>
      {showDetailsLink ? (
        <Link
          to={`/containers/${container.id}`}
          className={cn(buttonClassName, "hover:bg-muted text-muted-foreground")}
          title="Details"
          aria-label={`View details for ${containerName}`}
        >
          <Eye className={iconClassName} />
        </Link>
      ) : null}
      {container.status === "stopped" ? (
        <button
          disabled={disabled}
          onClick={() => onAction("start", container)}
          className={cn(buttonClassName, "hover:bg-success/10 text-success")}
          title="Start"
          aria-label={`Start container ${containerName}`}
        >
          <Play className={iconClassName} />
        </button>
      ) : (
        <button
          disabled={disabled}
          onClick={() => onAction("stop", container)}
          className={cn(buttonClassName, "hover:bg-destructive/10 text-destructive")}
          title="Stop"
          aria-label={`Stop container ${containerName}`}
        >
          <Square className={iconClassName} />
        </button>
      )}
      <button
        disabled={disabled}
        onClick={() => onAction("rebuild", container)}
        className={cn(buttonClassName, "hover:bg-primary/10 text-primary hidden lg:inline-flex")}
        title="Pull and recreate container"
        aria-label={`Pull and recreate container ${containerName}`}
      >
        <ArrowUpCircle className={iconClassName} />
      </button>
      <button
        disabled={disabled}
        onClick={() => onAction("restart", container)}
        className={cn(buttonClassName, "hover:bg-primary/10 text-primary hidden lg:inline-flex")}
        title="Restart"
        aria-label={`Restart container ${containerName}`}
      >
        <RotateCcw className={iconClassName} />
      </button>
      <button
        onClick={() => onAction("logs", container)}
        className={cn(
          buttonClassName,
          "hover:bg-muted hidden lg:inline-flex",
          logsActive ? "text-primary bg-primary/10" : "text-muted-foreground",
        )}
        title="Logs"
        aria-label={`View logs for ${containerName}`}
      >
        <FileText className={iconClassName} />
      </button>
      <button
        disabled={container.status !== "running"}
        onClick={() => onAction("terminal", container)}
        className={cn(
          buttonClassName,
          "hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed hidden lg:inline-flex",
          terminalActive ? "text-primary bg-primary/10" : "text-muted-foreground",
        )}
        title={container.status === "running" ? "Terminal" : "Terminal (container must be running)"}
        aria-label={
          container.status === "running"
            ? `Open terminal for ${containerName}`
            : `Open terminal for ${containerName} (container must be running)`
        }
      >
        <Terminal className={iconClassName} />
      </button>
      <button
        disabled={disabled}
        onClick={() => onAction("remove", container)}
        className={cn(buttonClassName, "hover:bg-destructive/10 text-destructive")}
        title="Remove"
        aria-label={`Remove container ${containerName}`}
      >
        <Trash2 className={iconClassName} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <button className="more-actions" aria-label={"More actions for " + containerName}>
            <MoreHorizontal size={20} />
          </button>
        </DialogTrigger>
        <DialogContent className="action-sheet" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle className="break-all">{containerName}</DialogTitle>
          </DialogHeader>
          {actions.map(([action, label, Icon]) => (
            <button
              key={action}
              className={cn("action-item", action === "remove" && "remove-action")}
              disabled={action === "terminal" ? container.status !== "running" : action !== "logs" && disabled}
              onClick={() => {
                setOpen(false);
                onAction(action, container);
              }}
            >
              <Icon
                aria-hidden
                size={16}
                className={action === "restart" || action === "rebuild" ? "text-primary" : undefined}
              />
              {label}
              {action === "terminal" && container.status !== "running" ? " · requires running container" : ""}
            </button>
          ))}
        </DialogContent>
      </Dialog>
    </div>
  );
}
