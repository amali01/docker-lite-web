import { useMemo, useState } from "react";

export function useTableSelection(ids: string[]) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const validIds = useMemo(() => new Set(ids), [ids]);

  // Drop selections for rows that disappeared, during render rather than in an
  // effect. Compared by content: callers may pass a fresh `ids` array each render.
  if (selectedIds.some((id) => !validIds.has(id))) {
    setSelectedIds(selectedIds.filter((id) => validIds.has(id)));
  }

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allSelected = ids.length > 0 && ids.every((id) => selectedIdSet.has(id));
  const partiallySelected = !allSelected && ids.some((id) => selectedIdSet.has(id));

  const toggleAll = (checked: boolean) => {
    setSelectedIds(checked ? ids : []);
  };

  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds((current) => {
      if (checked) {
        return current.includes(id) ? current : [...current, id];
      }

      return current.filter((currentId) => currentId !== id);
    });
  };

  return {
    allSelected,
    partiallySelected,
    selectedIds,
    selectedIdSet,
    replace: setSelectedIds,
    selectedCount: selectedIds.length,
    toggleAll,
    toggleOne,
  };
}
