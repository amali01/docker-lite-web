import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { RunContainerPayload } from "@/lib/api/types";

interface PortMapping {
  host: string;
  container: string;
}

interface EnvVar {
  key: string;
  value: string;
}

interface VolumeMount {
  source: string;
  target: string;
}

interface RunContainerDialogProps {
  open: boolean;
  pending?: boolean;
  onOpenChange: (open: boolean) => void;
  onRun: (payload: RunContainerPayload) => Promise<void>;
}

/** Which half of a two-field row is blank while the other is filled; null when complete or empty. */
function missingHalf(first: string, second: string): "first" | "second" | null {
  if (Boolean(first.trim()) === Boolean(second.trim())) return null;
  return first.trim() ? "second" : "first";
}

export function RunContainerDialog({ open, pending, onOpenChange, onRun }: RunContainerDialogProps) {
  const [imageName, setImageName] = useState("");
  const [containerName, setContainerName] = useState("");
  const [ports, setPorts] = useState<PortMapping[]>([{ host: "", container: "" }]);
  const [envVars, setEnvVars] = useState<EnvVar[]>([{ key: "", value: "" }]);
  const [volumes, setVolumes] = useState<VolumeMount[]>([{ source: "", target: "" }]);
  const [showRowErrors, setShowRowErrors] = useState(false);

  const addRow = <T,>(setter: Dispatch<SetStateAction<T[]>>, empty: T) => {
    setter((prev) => [...prev, empty]);
  };

  const removeRow = <T,>(setter: Dispatch<SetStateAction<T[]>>, index: number) => {
    setter((prev) => prev.filter((_, itemIndex) => itemIndex !== index));
  };

  const updateRow = <T,>(setter: Dispatch<SetStateAction<T[]>>, index: number, field: keyof T, value: string) => {
    setter((prev) => prev.map((item, itemIndex) => (itemIndex === index ? { ...item, [field]: value } : item)));
  };

  const reset = () => {
    setImageName("");
    setContainerName("");
    setPorts([{ host: "", container: "" }]);
    setEnvVars([{ key: "", value: "" }]);
    setVolumes([{ source: "", target: "" }]);
    setShowRowErrors(false);
  };

  const [failure, setFailure] = useState("");
  const missingKey = envVars.some((row) => row.value.trim() && !row.key.trim());
  const handleSubmit = async () => {
    setFailure("");
    setShowRowErrors(true);
    if (!imageName.trim()) {
      toast.error("Image name is required");
      return;
    }

    if (
      missingKey ||
      ports.some(({ host, container }) => missingHalf(host, container)) ||
      volumes.some(({ source, target }) => missingHalf(source, target))
    )
      return;

    try {
      await onRun({
        image: imageName.trim(),
        name: containerName.trim() || undefined,
        ports: ports.filter((port) => port.host.trim() && port.container.trim()),
        envVars: envVars.filter((envVar) => envVar.key.trim()),
        volumes: volumes.filter((volume) => volume.source.trim() && volume.target.trim()),
      });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "Unable to run container");
      return;
    }
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="bg-card border-border max-w-lg max-h-[85vh] overflow-y-auto"
        data-testid="run-container-dialog"
      >
        <DialogHeader>
          <DialogTitle className="font-mono text-base">Run New Container</DialogTitle>
        </DialogHeader>

        <form
          className="space-y-5 pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (pending) return;
            const form = event.currentTarget;
            void handleSubmit().then(() =>
              requestAnimationFrame(() => form.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus()),
            );
          }}
        >
          <div>
            <label className="text-xs font-mono text-muted-foreground block mb-1.5" htmlFor="run-image">
              Image *
            </label>
            <Input
              id="run-image"
              aria-invalid={showRowErrors && !imageName.trim()}
              aria-required="true"
              placeholder="e.g. nginx:alpine, postgres:16"
              value={imageName}
              onChange={(event) => setImageName(event.target.value)}
              className="bg-background border-border font-mono text-sm h-9"
              data-testid="image-input"
            />
          </div>

          <div>
            <label className="text-xs font-mono text-muted-foreground block mb-1.5" htmlFor="run-name">
              Container Name (optional)
            </label>
            <Input
              id="run-name"
              placeholder="Auto-generated if empty"
              value={containerName}
              onChange={(event) => setContainerName(event.target.value)}
              className="bg-background border-border font-mono text-sm h-9"
              data-testid="container-name-input"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-mono text-muted-foreground">Port Mappings</label>
              <button
                type="button"
                onClick={() => addRow(setPorts, { host: "", container: "" })}
                className="text-xs text-primary hover:underline font-mono flex items-center gap-0.5"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
            <div className="space-y-1.5">
              {ports.map((port, index) => {
                const missing = showRowErrors ? missingHalf(port.host, port.container) : null;
                const errorId = `port-row-${index}-error`;
                return (
                  <div key={index}>
                    <div className="flex items-center gap-2 pair-fields">
                      <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                        Host port
                        <Input
                          aria-label={"Host port " + (index + 1)}
                          placeholder="Host port"
                          aria-invalid={missing === "first" || undefined}
                          aria-describedby={missing === "first" ? errorId : undefined}
                          value={port.host}
                          onChange={(event) => updateRow(setPorts, index, "host", event.target.value)}
                          className="bg-background border-border font-mono text-sm h-8 flex-1"
                        />
                      </label>
                      <span className="text-muted-foreground text-xs font-mono">→</span>
                      <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                        Container port
                        <Input
                          aria-label={"Container port " + (index + 1)}
                          placeholder="Container port"
                          aria-invalid={missing === "second" || undefined}
                          aria-describedby={missing === "second" ? errorId : undefined}
                          value={port.container}
                          onChange={(event) => updateRow(setPorts, index, "container", event.target.value)}
                          className="bg-background border-border font-mono text-sm h-8 flex-1"
                        />
                      </label>
                      {ports.length > 1 && (
                        <button
                          type="button"
                          aria-label={"Remove Ports row " + (index + 1)}
                          onClick={() => removeRow(setPorts, index)}
                          className="p-1 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {missing && (
                      <p id={errorId} className="text-xs text-destructive" role="alert">
                        Port row {index + 1}: {missing === "second" ? "Container port" : "Host port"} is required
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-mono text-muted-foreground">Environment Variables</label>
              <button
                type="button"
                onClick={() => addRow(setEnvVars, { key: "", value: "" })}
                className="text-xs text-primary hover:underline font-mono flex items-center gap-0.5"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
            <div className="space-y-1.5">
              {envVars.map((envVar, index) => (
                <div key={index} className="flex items-center gap-2 pair-fields">
                  <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                    Variable name
                    <Input
                      aria-label={"Variable name " + (index + 1)}
                      aria-invalid={showRowErrors && !!envVar.value.trim() && !envVar.key.trim()}
                      placeholder="KEY"
                      value={envVar.key}
                      onChange={(event) => updateRow(setEnvVars, index, "key", event.target.value)}
                      className="bg-background border-border font-mono text-sm h-8 flex-1"
                    />
                    {showRowErrors && envVar.value.trim() && !envVar.key.trim() && (
                      <span role="alert" className="text-destructive">
                        Enter a variable name
                      </span>
                    )}
                  </label>
                  <span className="text-muted-foreground text-xs font-mono">=</span>
                  <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                    Variable value
                    <Input
                      aria-label={"Variable value " + (index + 1)}
                      placeholder="value"
                      value={envVar.value}
                      onChange={(event) => updateRow(setEnvVars, index, "value", event.target.value)}
                      className="bg-background border-border font-mono text-sm h-8 flex-1"
                    />
                  </label>
                  {envVars.length > 1 && (
                    <button
                      type="button"
                      aria-label={"Remove EnvVars row " + (index + 1)}
                      onClick={() => removeRow(setEnvVars, index)}
                      className="p-1 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-mono text-muted-foreground">Volume Mounts</label>
              <button
                type="button"
                onClick={() => addRow(setVolumes, { source: "", target: "" })}
                className="text-xs text-primary hover:underline font-mono flex items-center gap-0.5"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            </div>
            <div className="space-y-1.5">
              {volumes.map((volume, index) => {
                const missing = showRowErrors ? missingHalf(volume.source, volume.target) : null;
                const errorId = `volume-row-${index}-error`;
                return (
                  <div key={index}>
                    <div className="flex items-center gap-2 pair-fields">
                      <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                        Host path or volume
                        <Input
                          aria-label={"Host path or volume " + (index + 1)}
                          placeholder="Host path or volume"
                          aria-invalid={missing === "first" || undefined}
                          aria-describedby={missing === "first" ? errorId : undefined}
                          value={volume.source}
                          onChange={(event) => updateRow(setVolumes, index, "source", event.target.value)}
                          className="bg-background border-border font-mono text-sm h-8 flex-1"
                        />
                      </label>
                      <span className="text-muted-foreground text-xs font-mono">:</span>
                      <label className="min-w-0 flex-1 text-xs text-muted-foreground">
                        Container path
                        <Input
                          aria-label={"Container path " + (index + 1)}
                          placeholder="Container path"
                          aria-invalid={missing === "second" || undefined}
                          aria-describedby={missing === "second" ? errorId : undefined}
                          value={volume.target}
                          onChange={(event) => updateRow(setVolumes, index, "target", event.target.value)}
                          className="bg-background border-border font-mono text-sm h-8 flex-1"
                        />
                      </label>
                      {volumes.length > 1 && (
                        <button
                          type="button"
                          aria-label={"Remove Volumes row " + (index + 1)}
                          onClick={() => removeRow(setVolumes, index)}
                          className="p-1 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {missing && (
                      <p id={errorId} className="text-xs text-destructive" role="alert">
                        Volume row {index + 1}: {missing === "second" ? "Container path" : "Host path or volume"} is
                        required
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {showRowErrors && !imageName.trim() && (
            <p role="alert" className="text-destructive">
              Enter an image name.
            </p>
          )}
          {failure && (
            <p role="alert" className="text-destructive">
              {failure}
            </p>
          )}
          <footer className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="font-mono text-xs"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button size="sm" className="font-mono text-xs" type="submit" disabled={pending}>
              {pending ? "Starting…" : "Run Container"}
            </Button>
          </footer>
        </form>
      </DialogContent>
    </Dialog>
  );
}
