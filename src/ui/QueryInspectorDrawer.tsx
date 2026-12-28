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
  onSelectIndex?: (idx: number) => void;
  onClose: () => void;
};

type Preview = { title: string; children: React.ReactNode; onClose: () => void };

export function QueryInspectorDrawer(props: InspectorProps | Preview) {
  if ("children" in props) return <InspectorDialog {...props} />;
  const { queries, selectedIndex, onSelectIndex, onClose, ...statement } = props;
  const query = queries[selectedIndex];
  if (!query) return null;
  // A shortened title must never replace the statement used for copying.
  const sql = statementText(query) ? query.text : "";
  const title =
    statement.label ||
    query.object_name ||
    sql.slice(0, 200).replace(/\s+/g, " ").trim() ||
    w.statement + " " + queryLabel(query);
  const selectionKey = JSON.stringify([
    statement.archive?.scope,
    query.id,
    query.native_identity,
    statement.initialPlanId,
  ]);
  return (
    <InspectorDialog
      title={title}
      selectionKey={selectionKey}
      selectedIndex={selectedIndex}
      count={queries.length}
      onSelectIndex={onSelectIndex}
      onClose={onClose}
    >
      <StatementDetails key={selectionKey} {...statement} query={query} sql={sql} />
    </InspectorDialog>
  );
}

function InspectorDialog({
  title,
  selectionKey,
  selectedIndex = 0,
  count = 1,
  onSelectIndex,
  onClose,
  children,
}: Preview & {
  selectionKey?: string;
  selectedIndex?: number;
  count?: number;
  onSelectIndex?: (index: number) => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const dialog = useModal(close);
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
        if (!onSelectIndex || !event.altKey || !["ArrowDown", "ArrowUp"].includes(event.key))
          return;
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
            {onSelectIndex && count > 1 && (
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
        {children}
      </div>
    </dialog>,
    document.body,
  );
}
