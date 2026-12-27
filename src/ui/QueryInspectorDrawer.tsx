import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { QueryStat } from "./archiveTypes";
import { w } from "./i18n";
import { statementText, queryLabel } from "./StatementChanges";
import { useModal } from "./useModal";
import { StatementDetails, type StatementProps } from "./workload/StatementDetails";
import "./query-inspector.css";

type InspectorProps = Omit<StatementProps, "query"> & {
  label?: string;
  queries: QueryStat[];
  selectedIndex: number;
  onSelectIndex: (idx: number) => void;
  onClose: () => void;
};

export function QueryInspectorDrawer({ queries, selectedIndex, ...props }: InspectorProps) {
  const query = queries[selectedIndex];
  if (!query) return null;
  return (
    <InspectorDialog {...props} query={query} selectedIndex={selectedIndex} count={queries.length} />
  );
}

function InspectorDialog({
  selectedIndex,
  count,
  onSelectIndex,
  onClose,
  ...statement
}: Omit<InspectorProps, "queries"> & { query: QueryStat; count: number }) {
  const { query, label, archive } = statement;
  const close = useRef<HTMLButtonElement>(null);
  const dialog = useModal(close);

  // The display title may be shortened. The statement fed to the copy button must remain verbatim.
  const sql = statementText(query) ? query.text : "";
  const title =
    label ||
    query.object_name ||
    sql.slice(0, 200).replace(/\s+/g, " ").trim() ||
    w.statement + " " + queryLabel(query);
  const selectionKey = JSON.stringify([archive?.scope, query.id, query.native_identity]);
  useLayoutEffect(() => {
    // Stepping from a body control removes that control. Keep the next shortcut in this dialog.
    const active = document.activeElement;
    if (!dialog.current?.contains(active) || active?.matches(":disabled")) {
      close.current?.focus({ preventScroll: true });
    }
  }, [selectionKey]);
  const previous = selectedIndex > 0;
  const next = selectedIndex < count - 1;

  return createPortal(
    <dialog
      ref={dialog}
      className="drawer-backdrop"
      aria-label={w.inspectorTitle}
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (!event.altKey || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
        event.preventDefault();
        if (event.key === "ArrowDown" && next) onSelectIndex(selectedIndex + 1);
        if (event.key === "ArrowUp" && previous) onSelectIndex(selectedIndex - 1);
      }}
    >
      <div className="query-drawer">
        <header className="query-drawer-head">
          <strong className="drawer-sql-headline" title={title} aria-live="polite">
            {title}
          </strong>
          <div className="query-drawer-actions">
            {count > 1 && (
              <div className="drawer-stepper" role="group" aria-label={w.inspectorStep}>
                <button
                  type="button"
                  className="icon-button"
                  disabled={!previous}
                  title={w.inspectorPrevious + " (Alt+↑)"}
                  aria-label={w.inspectorPrevious}
                  aria-keyshortcuts="Alt+ArrowUp"
                  onClick={() => onSelectIndex(selectedIndex - 1)}
                >
                  <ChevronUp size={15} />
                </button>
                <small>
                  {selectedIndex + 1} / {count}
                </small>
                <button
                  type="button"
                  className="icon-button"
                  disabled={!next}
                  title={w.inspectorNext + " (Alt+↓)"}
                  aria-label={w.inspectorNext}
                  aria-keyshortcuts="Alt+ArrowDown"
                  onClick={() => onSelectIndex(selectedIndex + 1)}
                >
                  <ChevronDown size={15} />
                </button>
              </div>
            )}
            <button
              type="button"
              ref={close}
              className="icon-button"
              aria-label={w.inspectorClose}
              onClick={onClose}
            >
              <X size={17} />
            </button>
          </div>
        </header>
        {/* Reset variant, diff, copy feedback and scroll before rendering the next statement. */}
        <StatementDetails key={selectionKey} {...statement} sql={sql} />
      </div>
    </dialog>,
    document.body,
  );
}
