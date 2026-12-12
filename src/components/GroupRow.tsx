import type { ReactNode } from "react";
import { Boxes, ChevronRight } from "lucide-react";

interface GroupRowProps {
  name: string;
  expanded: boolean;
  onToggle: () => void;
  selection: ReactNode;
  count: string;
  compose?: boolean;
  children: ReactNode;
}

/** A row-sized pointer target with a single, keyboard-operable disclosure. */
export function GroupRow({ name, expanded, onToggle, selection, count, compose, children }: GroupRowProps) {
  const kind = compose ? "Compose Stack" : "Name group";
  return (
    <tr
      className="stack"
      onClick={(event) => {
        if ((event.target as Element).closest('button, a, input, [role="checkbox"]')) return;
        onToggle();
      }}
    >
      <td>{selection}</td>
      <td>
        <button
          type="button"
          className="group-toggle"
          aria-label={(expanded ? "Collapse " : "Expand ") + kind.toLowerCase() + " " + name}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <ChevronRight size={16} aria-hidden />
          {compose && <Boxes size={16} aria-hidden />}
          <span>
            <span className="group-name" title={name}>
              {name}
            </span>
            <small>
              <span>{kind} · </span>
              <span>{count}</span>
            </small>
          </span>
        </button>
      </td>
      {children}
    </tr>
  );
}
