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
  pending?: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (value: string) => Promise<void> | void;
}

export function PromptDialog({
  open,
  title,
  label,
  placeholder,
  confirmLabel,
  pending,
  onOpenChange,
  onSubmit,
}: PromptDialogProps) {
  const [value, setValue] = useState("");
  const [prevOpen, setPrevOpen] = useState(open);

  // Clear the field on close during render, not in an effect (no extra commit).
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setValue("");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border max-w-md">
        <DialogHeader>
          <DialogTitle className="font-mono text-base">{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 pt-2">
          <div>
            <label className="text-xs font-mono text-muted-foreground block mb-1.5">{label}</label>
            <Input
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={placeholder}
              className="bg-background border-border font-mono text-sm"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" className="font-mono text-xs" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              className="font-mono text-xs"
              disabled={!value.trim() || pending}
              onClick={async () => {
                try {
                  await onSubmit(value);
                  onOpenChange(false);
                } catch {
                  // Every caller already shows an error toast and rethrows so we land
                  // here; keep the dialog open with the typed value instead of closing
                  // on failure, and don't raise a second toast on top of theirs.
                }
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
