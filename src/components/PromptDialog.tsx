import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

interface PromptDialogProps {
  open: boolean;
  title: string;
  label: string;
  placeholder: string;
  confirmLabel: string;
  pendingLabel?: string;
  pending?: boolean;
  status?: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (value: string) => Promise<void> | void;
}

export function PromptDialog({
  open,
  title,
  label,
  placeholder,
  confirmLabel,
  pendingLabel = "Creating…",
  pending,
  status,
  onOpenChange,
  onSubmit,
}: PromptDialogProps) {
  const [failure, setFailure] = useState("");
  const [value, setValue] = useState("");
  const [prevOpen, setPrevOpen] = useState(open);

  // Clear the field on close during render, not in an effect (no extra commit).
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setFailure("");
      setValue("");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="bg-card border-border max-w-md">
        <DialogHeader>
          <DialogTitle className="font-mono text-base">{title}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4 pt-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!pending && value.trim())
              try {
                await onSubmit(value.trim());
                onOpenChange(false);
              } catch (err) {
                setFailure(err instanceof Error ? err.message : "Please retry.");
              }
          }}
        >
          <div>
            <label htmlFor="prompt-value" className="text-xs font-mono text-muted-foreground block mb-1.5">
              {label}
            </label>
            <Input
              id="prompt-value"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={placeholder}
              className="bg-background border-border font-mono text-sm"
            />
          </div>
          {pending && status && <p role="status">{status}</p>}
          {failure && (
            <p role="alert" className="text-destructive">
              {failure}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="font-mono text-xs"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button size="sm" className="font-mono text-xs" disabled={!value.trim() || pending} type="submit">
              {pending ? pendingLabel : confirmLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
