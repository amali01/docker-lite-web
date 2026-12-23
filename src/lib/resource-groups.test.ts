import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  buildResourceRowEntries,
  inferComposeProjectFromName,
  keepGroupsTogether,
  sortByName,
  splitIntoPages,
  useResourceGroups,
} from "./resource-groups";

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

describe("ordering", () => {
  const named = (...names: string[]) => names.map((name) => ({ id: name, name }));
  const names = (items: Item[]) => items.map((item) => item.name);

  it("moves a scattered project up to its first item and leaves the rest in order", () => {
    expect(names(keepGroupsTogether(named("b-1x", "solo", "a-x", "b-2x", "other"), project))).toEqual([
      "b-1x", "b-2x", "solo", "a-x", "other",
    ]);
  });

  it("treats an empty project label as none", () => {
    expect(names(keepGroupsTogether(named("a", "b", "c"), (item) => (item.name === "b" ? null : "")))).toEqual(["a", "b", "c"]);
  });

  it("sorts by name with numbers in counting order, and a group by its heading", () => {
    const heading = (item: Item) => (item.name.startsWith("z") ? "beta" : null);
    expect(names(sortByName(named("web10", "z-two", "Alpha", "web2", "z-one", "gamma"), (i) => i.name, heading))).toEqual([
      "Alpha", "z-one", "z-two", "gamma", "web2", "web10",
    ]);
  });

  it("sorts the only item of a project by its own name, as no heading is shown for it", () => {
    const heading = (item: Item) => (item.name === "zed" ? "aaa" : null);
    expect(names(sortByName(named("zed", "mid"), (i) => i.name, heading))).toEqual(["mid", "zed"]);
  });
});

describe("splitIntoPages", () => {
  /** "a3" is three items of project a; "-2" is two items without a project. */
  const list = (...parts: string[]) =>
    parts.flatMap((part, at) => Array.from({ length: Number(part.slice(1)) }, () => ({ project: part[0] === "-" ? null : part[0], at })));
  const pageSizes = (size: number, ...parts: string[]) =>
    splitIntoPages(list(...parts), size, (item) => item.project).map((page) => page.length);

  it("fills pages to the usual size when there are no projects", () => {
    expect(pageSizes(8, "-20")).toEqual([8, 8, 4]);
    expect(pageSizes(8, "-8")).toEqual([8]);
    expect(pageSizes(8)).toEqual([0]);
  });

  it("grows a page to finish a project, up to exactly 50", () => {
    expect(pageSizes(8, "a7", "b7", "-3")).toEqual([14, 3]);
    expect(pageSizes(8, "-7", "a43", "-1")).toEqual([50, 1]);
  });

  it("starts a project on a new page when it would pass 50, and splits only one that is larger itself", () => {
    expect(pageSizes(8, "-7", "a44")).toEqual([7, 44]);
    expect(pageSizes(8, "-2", "a120", "-3")).toEqual([2, 50, 50, 20, 3]);
  });

  it("loses and repeats nothing", () => {
    const items = list("-7", "a44", "b120", "-9", "c8");
    expect(splitIntoPages(items, 8, (item) => item.project).flat()).toEqual(items);
  });
});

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
  it("keeps a group collapsed while another page is shown", () => {
    const all = ["app-a", "app-b", "solo"].map((name) => ({ id: name, name }));
    const { result, rerender } = renderHook(
      ({ items }) => useResourceGroups({ items, all, getProject: project, getId: (i) => i.id, selectedIds: [] }),
      { initialProps: { items: all.slice(0, 2) } },
    );
    act(() => result.current.toggleGroup("app"));
    rerender({ items: all.slice(2) });
    rerender({ items: all.slice(0, 2) });
    expect(result.current.expandedGroups).toEqual({ app: false });
  });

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
