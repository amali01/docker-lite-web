import { useMemo, useState } from "react";
import { inferComposeProjectFromName } from "./compose-project";

/**
 * One deep module for the compose-grouped resource list shared by the
 * Containers, Images, Volumes, Networks, and Dashboard pages. It owns the
 * group/flat row construction and the expand/collapse + group-selection
 * state; the compose-project name heuristic itself lives in
 * `./compose-project` so the server can share it (display grouping only —
 * see that module's doc comment). Callers keep their own filtering,
 * selection, and table markup and cross this seam through `getProject`
 * (per-resource skip/label rule) and `getId` (per-resource identity).
 */

export type ResourceRowEntry<T> = { type: "group"; project: string; items: T[] } | { type: "item"; item: T };

// Re-exported for existing consumers (`src/pages/*`, tests) — the heuristic
// itself now lives in `./compose-project`.
export { inferComposeProjectFromName };

/**
 * Build compose-grouped rows in original item order. A project with more than
 * one member collapses into a single group row at the position of its first
 * member; everything else stays a flat item row.
 */
export function buildResourceRowEntries<T>(
  items: T[],
  getProject: (item: T) => string | null,
  // The whole list when `items` is one page of it, so a project split across pages still groups.
  all: T[] = items,
): ResourceRowEntry<T>[] {
  const sizes = new Map<string, number>();
  for (const item of all) {
    const project = getProject(item);
    if (project) sizes.set(project, (sizes.get(project) ?? 0) + 1);
  }
  const composeGroups = new Map<string, T[]>();

  for (const item of items) {
    const project = getProject(item);

    if (project) {
      const group = composeGroups.get(project);
      if (group) group.push(item);
      else composeGroups.set(project, [item]);
    }
  }

  const seenGroups = new Set<string>();
  const entries: ResourceRowEntry<T>[] = [];

  for (const item of items) {
    const project = getProject(item);

    if (project && (sizes.get(project) ?? 0) > 1) {
      if (!seenGroups.has(project)) {
        entries.push({ type: "group", project, items: composeGroups.get(project)! });
        seenGroups.add(project);
      }
      continue;
    }

    entries.push({ type: "item", item });
  }

  return entries;
}

/** For lists ranked by a measurement: grouping would put small items above larger ones. */
export const ungrouped = () => null;

/** Items by project, each project at the position of its first item; an item without one stands alone. */
function byProject<T>(items: T[], getProject: (item: T) => string | null): T[][] {
  const groups = new Map<string | T, T[]>();
  for (const item of items) {
    const key = getProject(item) || item;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

/** Moves each project's items up to its first one. */
export function keepGroupsTogether<T>(items: T[], getProject: (item: T) => string | null): T[] {
  return byProject(items, getProject).flatMap((group) => group);
}

const MAX_PAGE_SIZE = 50;

/** Pages of `size` items that grow, up to 50, rather than break a project in two. Only a larger one is split. */
export function splitIntoPages<T>(items: T[], size: number, getProject: (item: T) => string | null): T[][] {
  const pages: T[][] = [];
  let page: T[] = [];
  for (const group of byProject(items, getProject)) {
    if (page.length >= size || (page.length > 0 && page.length + group.length > MAX_PAGE_SIZE)) {
      pages.push(page);
      page = [];
    }
    page.push(...group);
    while (page.length > MAX_PAGE_SIZE) pages.push(page.splice(0, MAX_PAGE_SIZE));
  }
  if (page.length > 0 || pages.length === 0) pages.push(page);
  return pages;
}

const byName = new Intl.Collator(undefined, { numeric: true }).compare;

/** Sorts by the names as they are read on screen: a group by its heading, and its items within it. `getName` is told
 * whether the item stands under a heading, where a list may show a shorter name. */
export function sortByName<T>(
  items: T[],
  getName: (item: T, grouped: boolean) => string,
  getProject: (item: T) => string | null,
): T[] {
  const headings = new Map<T, string>();
  for (const entry of buildResourceRowEntries(items, getProject)) {
    if (entry.type === "group") entry.items.forEach((item) => headings.set(item, entry.project));
  }
  const name = (item: T) => getName(item, headings.has(item));
  const heading = (item: T) => headings.get(item) ?? name(item);
  const sorted = [...items].sort((a, b) => byName(heading(a), heading(b)) || byName(name(a), name(b)));
  return keepGroupsTogether(sorted, getProject);
}

export interface GroupSelectionState {
  allSelected: boolean;
  partiallySelected: boolean;
}

export interface UseResourceGroupsResult<T> {
  rowEntries: ResourceRowEntry<T>[];
  expandedGroups: Record<string, boolean>;
  toggleGroup: (project: string) => void;
  groupSelectionState: (items: T[]) => GroupSelectionState;
}

/**
 * React binding around the row construction: memoizes the grouped rows, keeps
 * an expand/collapse map that defaults new groups to expanded and prunes groups
 * that disappear (unless the map is persisted), and derives group-level selection state from the caller's
 * current selected ids.
 *
 * `getProject` must be a stable reference (define it at module scope) — it is a
 * memoization dependency for the grouped rows.
 */
export function useResourceGroups<T>({
  items,
  all,
  getProject,
  getId,
  selectedIds,
  persistenceKey,
}: {
  items: T[];
  all?: T[];
  getProject: (item: T) => string | null;
  getId: (item: T) => string;
  selectedIds: string[];
  persistenceKey?: string;
}): UseResourceGroupsResult<T> {
  const rowEntries = useMemo(() => buildResourceRowEntries(items, getProject, all), [items, getProject, all]);

  const visibleGroupIds = useMemo(
    () =>
      rowEntries
        .filter((entry): entry is Extract<ResourceRowEntry<T>, { type: "group" }> => entry.type === "group")
        .map((entry) => entry.project),
    [rowEntries],
  );

  // Only the user's toggles are state; every visible group defaults to expanded.
  const [toggledGroups, setToggledGroups] = useState<Record<string, boolean>>(() => {
    if (!persistenceKey) return {};
    try {
      return JSON.parse(sessionStorage.getItem(persistenceKey) || "{}") ?? {};
    } catch {
      return {};
    }
  });

  // By the whole list, not this page of it: a group on another page still exists.
  const knownGroups = useMemo(
    () =>
      new Set(
        buildResourceRowEntries(all ?? items, getProject).map((entry) => (entry.type === "group" ? entry.project : null)),
      ),
    [all, items, getProject],
  );
  const keptToggles = Object.entries(toggledGroups).filter(([groupId]) => knownGroups.has(groupId));
  // A ranked list shows no groups for now; they come back with the next sort, as they were left.
  if (!persistenceKey && getProject !== ungrouped && keptToggles.length !== Object.keys(toggledGroups).length) {
    setToggledGroups(Object.fromEntries(keptToggles));
  }

  const expandedGroups = useMemo(
    () => Object.fromEntries(visibleGroupIds.map((groupId) => [groupId, toggledGroups[groupId] ?? true])),
    [visibleGroupIds, toggledGroups],
  );

  const toggleGroup = (project: string) => {
    const next = { ...toggledGroups, [project]: !(toggledGroups[project] ?? true) };
    setToggledGroups(next);
    if (persistenceKey) sessionStorage.setItem(persistenceKey, JSON.stringify(next));
  };

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const groupSelectionState = (groupItems: T[]): GroupSelectionState => {
    const selected = groupItems.filter((item) => selectedSet.has(getId(item))).length;
    return {
      allSelected: selected === groupItems.length && groupItems.length > 0,
      partiallySelected: selected > 0 && selected < groupItems.length,
    };
  };

  return { rowEntries, expandedGroups, toggleGroup, groupSelectionState };
}
