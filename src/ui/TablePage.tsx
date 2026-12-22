import { useState } from "react";
import { w } from "./i18n";

/** Page a complete in-memory ranking. Remote cursor pages have a separate owner. */
export function useTablePage<T>(items: readonly T[], size: number) {
  const [requested, setRequested] = useState(0);
  const pages = Math.ceil(items.length / size);
  const page = Math.max(0, Math.min(requested, pages - 1));
  const start = page * size;
  const rows = items.slice(start, start + size);
  return {
    rows,
    start,
    reveal: (index: number) => setRequested(Math.floor(index / size)),
    controls: pages > 1 && (
      <footer className="table-foot">
        <span aria-live="polite">
          {w.pages} {page + 1} / {pages} · {start + 1}–{start + rows.length} /{" "}
          {items.length}
        </span>
        <div>
          <button
            type="button"
            className="button"
            disabled={!page}
            onClick={() => setRequested(page - 1)}
          >
            {w.prev}
          </button>
          <button
            type="button"
            className="button"
            disabled={page + 1 >= pages}
            onClick={() => setRequested(page + 1)}
          >
            {w.next}
          </button>
        </div>
      </footer>
    ),
  };
}
