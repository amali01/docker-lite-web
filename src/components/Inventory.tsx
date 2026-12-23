import { useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { splitIntoPages } from "@/lib/resource-groups";

export function useInventoryParams() {
  const [params, setParams] = useSearchParams();
  // Keep typing synchronous. Router transitions can trail rapid keystrokes.
  const [filter, setDraft] = useState(() => params.get("q") ?? "");
  function update(values: Record<string, string>) {
    if (values.q !== undefined) setDraft(values.q);
    const next = new URLSearchParams(params);
    next.delete("page");
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true, preventScrollReset: true });
  }
  return { params, update, filter, setFilter: (q: string) => update({ q }) };
}

/** `getProject` as the list groups its rows: a group is kept on one page where it fits. */
export function usePage<T>(rows: T[], getProject: (item: T) => string | null, size = 40) {
  const { params, update } = useInventoryParams();
  const split = splitIntoPages(rows, size, getProject);
  const pages = split.length;
  const page = Math.min(pages, Math.max(1, Math.floor(Number(params.get("page"))) || 1));
  const shown = split[page - 1];
  const start = split.slice(0, page - 1).reduce((sum, earlier) => sum + earlier.length, 0);
  function go(n: number) {
    update({ page: String(n) });
    document.querySelector(".inventory")?.scrollIntoView?.({ block: "start" });
  }
  return {
    rows: shown,
    pager: pages > 1 && (
      <nav aria-label="Inventory pages" className="pager">
        <span>
          {start + 1}–{start + shown.length} of {rows.length} · Select all applies to this page
        </span>
        <div className="flex gap-2">
          <button aria-label="Previous page" disabled={page === 1} onClick={() => go(page - 1)}>
            <ChevronLeft />
          </button>
          <button aria-label="Next page" disabled={page === pages} onClick={() => go(page + 1)}>
            <ChevronRight />
          </button>
        </div>
      </nav>
    ),
  };
}

const USAGES = { all: "All", used: "In use", unused: "Unused" };

/** Unknown usage matches neither side, so an item is never offered as unused on a guess. */
export function matchesUsage(inUse: boolean | null | undefined, usage: string | null) {
  return usage === "used" ? inUse === true : usage === "unused" ? inUse === false : true;
}

export function UsageFilter({ value, onChange, noun }: { value: string; onChange: (v: string) => void; noun: string }) {
  return (
    <ToggleGroup
      type="single"
      value={value || "all"}
      onValueChange={(v) => v && onChange(v === "all" ? "" : v)}
      variant="outline"
      size="sm"
      className="states"
    >
      {Object.entries(USAGES).map(([usage, label]) => (
        <ToggleGroupItem key={usage} value={usage} aria-label={`Show ${label.toLowerCase()} ${noun}`}>
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Whether any of the given texts contains the filter. Pass what the row shows, never hidden fields. */
export function matchesText(filter: string, texts: string[]) {
  return texts.join(" ").toLowerCase().includes(filter.trim().toLowerCase());
}

/** Says why sizes are missing next to a list that is sorted by them or shows them. */
export function SizesNotice({ query }: { query: Pick<UseQueryResult, "isFetching" | "error" | "refetch"> }) {
  if (query.isFetching) return <p role="status">Measuring sizes…</p>;
  if (!query.error) return null;
  return (
    <p role="alert">
      Couldn’t measure sizes. {query.error.message}{" "}
      <button className="text-link" onClick={() => void query.refetch()}>
        Retry
      </button>
    </p>
  );
}

interface ReadErrorProps {
  resource: string;
  retry: () => unknown;
  updated?: number;
  /** What the engine said, where that is more use than the general advice. */
  reason?: string;
}

export function ReadError({ resource, retry, updated, reason }: ReadErrorProps) {
  return (
    <div className="read-error" role="alert">
      <span>
        Couldn’t refresh {resource}. {reason && reason + " "}
        {updated
          ? "Showing data from " + new Date(updated).toLocaleTimeString()
          : !reason && "Check engine access and permissions."}
      </span>
      <button onClick={() => void retry()}>Retry</button>
      <Link to="/settings#connection">Open Settings</Link>
    </div>
  );
}
