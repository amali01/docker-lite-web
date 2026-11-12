import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTableSelection } from "./use-table-selection";

describe("useTableSelection", () => {
  it("drops a selected id once its row disappears", () => {
    const { result, rerender } = renderHook(({ ids }) => useTableSelection(ids), {
      initialProps: { ids: ["a", "b"] },
    });

    act(() => result.current.toggleOne("a", true));
    act(() => result.current.toggleOne("b", true));
    rerender({ ids: ["b"] });

    expect(result.current.selectedIds).toEqual(["b"]);
  });

  it("keeps the selection when callers pass a fresh but equal ids array each render", () => {
    // Regression: comparing the ids by reference re-set state on every render and looped.
    const { result, rerender } = renderHook(() => useTableSelection(["a", "b"]));

    act(() => result.current.toggleOne("a", true));
    rerender();

    expect(result.current.selectedIds).toEqual(["a"]);
  });
});
