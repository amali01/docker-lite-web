import { useMemo, useState } from "react";
import { Copy, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { copyToClipboard } from "@/lib/clipboard";
import type { ContainerInspectView } from "@/lib/api/types";

interface ContainerInspectTabProps {
  inspect: ContainerInspectView;
}

export function ContainerInspectTab({ inspect }: ContainerInspectTabProps) {
  const [filter, setFilter] = useState("");
  const rawJson = useMemo(() => JSON.stringify(inspect.raw, null, 2), [inspect.raw]);
  const matches = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const found: Array<{ path: string; value: string }> = [];
    function walk(value: unknown, path: string) {
      if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) walk(v, path ? path + "." + k : k);
      } else if ((path + " " + String(value)).toLowerCase().includes(needle))
        found.push({ path, value: JSON.stringify(value) });
    }
    if (needle) walk(inspect.raw, "");
    return found;
  }, [filter, inspect.raw]);

  return (
    <div className="space-y-4 rounded-md border border-border bg-card p-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="font-mono text-sm font-semibold">Inspect JSON</h2>
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            Inspect data may contain credentials. Check before sharing.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5 font-mono text-xs"
          onClick={async () => {
            const copied = await copyToClipboard(rawJson);
            if (copied) {
              toast.success("Copied inspect JSON");
            } else {
              toast.error("Unable to copy inspect JSON");
            }
          }}
        >
          <Copy className="h-3.5 w-3.5" />
          Copy full JSON
        </Button>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          aria-label="Filter inspect keys and values"
          placeholder="Filter inspect keys..."
          className="h-9 border-border bg-background pl-9 font-mono text-sm"
        />
      </div>

      {filter.trim() ? (
        <div className="max-h-96 overflow-auto">
          <p role="status">{matches.length} matches</p>
          {matches.slice(0, 200).map(({ path, value }, i) => (
            <details className="p-2 border-b" key={i}>
              <summary className="break-all">{path}</summary>
              <pre className="whitespace-pre-wrap break-all">{value}</pre>
              <button
                className="text-link"
                onClick={async () => {
                  if (await copyToClipboard(value)) toast.success("Copied value");
                  else toast.error("Copy failed");
                }}
              >
                Copy value
              </button>
            </details>
          ))}
          {matches.length > 200 && <p>Showing the first 200. Refine your search.</p>}
        </div>
      ) : (
        <pre className="max-h-[28rem] overflow-auto rounded-md border border-border/70 bg-background/70 p-4 font-mono text-[11px] leading-5 text-foreground">
          {rawJson}
        </pre>
      )}
    </div>
  );
}
