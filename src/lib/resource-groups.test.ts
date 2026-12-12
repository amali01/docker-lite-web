import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { buildResourceRowEntries, inferComposeProjectFromName, useResourceGroups } from "./resource-groups";

// The heuristic itself now lives in ./compose-project (moved for M24 —
// shared with the server, see ./compose-project.test.ts). This re-export
// smoke test guards the public API this module's existing consumers rely on.
it("re-exports inferComposeProjectFromName for existing consumers", () => {
  expect(inferComposeProjectFromName("myapp-db")).toBe("myapp");
});

interface Item {
  id: string;
  name: string;
}

const project = (item: Item) => inferComposeProjectFromName(item.name);

describe("buildResourceRowEntries", () => {
  it("keeps a lone project member as a flat item row", () => {
    const entries = buildResourceRowEntries([{ id: "1", name: "myapp-db" }], project);
    expect(entries).toEqual([{ type: "item", item: { id: "1", name: "myapp-db" } }]);
  });

  it("groups the one member on this page of a project that continues on another page", () => {
    const all: Item[] = [
      { id: "1", name: "myapp-db-1" },
      { id: "2", name: "myapp-web-1" },
    ];
    const entries = buildResourceRowEntries([all[0]], project, all);
    expect(entries).toEqual([{ type: "group", project: "myapp", items: [all[0]] }]);
  });

  it("collapses two members of one project into a single group row", () => {
    const items: Item[] = [
      { id: "1", name: "myapp-db-1" },
      { id: "2", name: "myapp-web-1" },
    ];
    const entries = buildResourceRowEntries(items, project);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: "group", project: "myapp", items });
  });

  it("places the group at the position of its first member and preserves order", () => {
    const items: Item[] = [
      { id: "solo", name: "redis" },
      { id: "1", name: "myapp-db-1" },
      { id: "2", name: "myapp-web-1" },
    ];
    const entries = buildResourceRowEntries(items, project);
    expect(entries.map((e) => (e.type === "group" ? `group:${e.project}` : `item:${e.item.id}`))).toEqual([
      "item:solo",
      "group:myapp",
    ]);
  });

  it("never groups items the project resolver rejects (e.g. <none> / default networks)", () => {
    const items: Item[] = [
      { id: "a", name: "bridge" },
      { id: "b", name: "bridge" },
    ];
    // resolver treats "bridge" as ungroupable
    const entries = buildResourceRowEntries(items, (item) => (item.name === "bridge" ? null : project(item)));
    expect(entries.every((e) => e.type === "item")).toBe(true);
  });
});

describe("useResourceGroups expansion", () => {
  const items: Item[] = [
    { id: "1", name: "myapp-db" },
    { id: "2", name: "myapp-web" },
  ];
  const getId = (item: Item) => item.id;

  it("expands every visible group by default and toggles one closed and open again", () => {
    const { result } = renderHook(() => useResourceGroups({ items, getProject: project, getId, selectedIds: [] }));

    expect(result.current.expandedGroups).toEqual({ myapp: true });
    act(() => result.current.toggleGroup("myapp"));
    expect(result.current.expandedGroups).toEqual({ myapp: false });
    act(() => result.current.toggleGroup("myapp"));
    expect(result.current.expandedGroups).toEqual({ myapp: true });
  });

  it("expands a collapsed group again after it disappears and returns", () => {
    const { result, rerender } = renderHook(({ current }: { current: Item[] }) =>
      useResourceGroups({ items: current, getProject: project, getId, selectedIds: [] }),
    { initialProps: { current: items } });
    act(() => result.current.toggleGroup("myapp"));
    rerender({ current: items.slice(0, 1) });
    expect(result.current.expandedGroups).toEqual({});
    rerender({ current: items });
    expect(result.current.expandedGroups).toEqual({ myapp: true });
  });

  it("keeps a group collapsed across fresh but equal item arrays", () => {
    const { result, rerender } = renderHook(({ current }: { current: Item[] }) =>
      useResourceGroups({ items: current, getProject: project, getId, selectedIds: [] }),
    { initialProps: { current: items } });
    act(() => result.current.toggleGroup("myapp"));
    rerender({ current: items.map((item) => ({ ...item })) });
    rerender({ current: items.map((item) => ({ ...item })) });
    expect(result.current.expandedGroups).toEqual({ myapp: false });
  });
});
