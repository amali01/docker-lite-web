import { Fragment, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { GroupRow } from "./GroupRow";
import { Checkbox } from "./ui/checkbox";
import { useResourceGroups } from "@/lib/resource-groups";
import type { useTableSelection } from "@/hooks/use-table-selection";

interface Props<T> {
  items: T[];
  all?: T[];
  selection: ReturnType<typeof useTableSelection>;
  getId: (item: T) => string;
  getProject: (item: T) => string | null;
  name: (item: T) => string;
  protectedReason: (item: T) => string;
  columns: string[];
  cells: (item: T) => ReactNode;
  extra?: (item: T) => ReactNode;
  remove: (item: T) => Promise<void>;
  pending: boolean;
}
export function ResourceTable<T>({
  items,
  all,
  selection,
  getId,
  getProject,
  name,
  protectedReason,
  columns,
  cells,
  extra,
  remove,
  pending,
}: Props<T>) {
  const { rowEntries, expandedGroups, toggleGroup, groupSelectionState } = useResourceGroups({
    items,
    all,
    getId,
    getProject,
    selectedIds: selection.selectedIds,
  });
  const eligible = items.filter((item) => !protectedReason(item));
  function row(item: T, grouped = false) {
    const id = getId(item);
    const reason = protectedReason(item);
    return (
      <tr key={id} className={grouped ? "child" : undefined}>
        <td>
          <Checkbox
            aria-label={"Select " + name(item)}
            title={reason || undefined}
            disabled={!!reason || pending}
            checked={selection.selectedIdSet.has(id)}
            onCheckedChange={(v) => selection.toggleOne(id, v === true)}
          />
        </td>
        {cells(item)}
        <td>
          <div className="resource-actions">
            {extra?.(item)}
            <button
              disabled={pending || !!reason}
              title={reason || "Remove"}
              aria-label={"Remove " + name(item) + (reason ? " · " + reason : "")}
              onClick={() => void remove(item)}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </td>
      </tr>
    );
  }
  return (
    <div className="table-frame">
      <table className="resources">
        <thead>
          <tr>
            <th scope="col">
              <Checkbox
                aria-label="Select all"
                disabled={!eligible.length || pending}
                checked={selection.allSelected || (selection.partiallySelected ? "indeterminate" : false)}
                onCheckedChange={(v) => selection.toggleAll(v === true)}
              />
            </th>
            {columns.map((c) => (
              <th scope="col" key={c}>
                {c}
              </th>
            ))}
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rowEntries.map((entry) => {
            if (entry.type === "item") return row(entry.item);
            const { project, items: members } = entry;
            const selectable = members.filter((m) => !protectedReason(m));
            const state = groupSelectionState(selectable);
            const open = expandedGroups[project];
            return (
              <Fragment key={"prefix-" + project}>
                <GroupRow
                  name={project}
                  expanded={open}
                  count={String(members.length)}
                  onToggle={() => toggleGroup(project)}
                  selection={
                    <Checkbox
                      aria-label={"Select removable items starting with " + project}
                      disabled={!selectable.length || pending}
                      checked={state.allSelected || (state.partiallySelected ? "indeterminate" : false)}
                      onCheckedChange={(v) => selectable.forEach((m) => selection.toggleOne(getId(m), v === true))}
                    />
                  }
                >
                  {columns.slice(1).map((c) => (
                    <td key={c} />
                  ))}
                  <td />
                </GroupRow>
                {open && members.map((member) => row(member, true))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
