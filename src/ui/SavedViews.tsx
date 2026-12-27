import { useCallback, useEffect, useRef, useState } from "react";
import { Bookmark as BookmarkIcon, ChevronDown, Trash2 } from "lucide-react";
import { api, useRead, type SavedView } from "./api";
import { investigationUrl, putRange, spaClick } from "./navigation";
import { stamp } from "./shared";
import "./saved-views.css";
import { w } from "./i18n";

function href(view: SavedView) {
  const url = new URL(
    investigationUrl(view.connection, view.resource, view.around, view.view),
    location.origin,
  );
  if (view.bounds) putRange(url.searchParams, view.bounds);
  if (view.incident) url.searchParams.set("incident", view.incident);
  return url.pathname + url.search;
}

function Bookmarks({
  selected,
  onNavigate,
}: {
  selected: Omit<SavedView, "title"> | null;
  onNavigate: () => void;
}) {
  const [generation, refresh] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) => {
      void generation;
      return api.saved(signal);
    },
    [generation],
  );
  const result = useRead(load, "saved-bookmarks");
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = pending || (result.status === "ready" && result.refreshing);
  const views: Record<SavedView["view"], string> = {
    incident: w.progress,
    resources: w.resourcesTab,
    workload: w.workload,
    schema: w.schema,
    timeline: w.timeline,
  };
  async function change(action: () => Promise<void>) {
    if (busy) return;
    setPending(true);
    setError("");
    try {
      await action();
      refresh((v) => v + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : w.error);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="saved-menu panel" aria-busy={busy || result.status === "loading"}>
      {selected && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim()) return;
            void change(async () => {
              await api.save({ ...selected, title: title.trim() });
              setTitle("");
            });
          }}
        >
          <label>
            {w.saveTitle}
            <input
              value={title}
              disabled={pending}
              autoComplete="off"
              onChange={(event) => setTitle(event.target.value)}
              required
              maxLength={120}
            />
          </label>
          <button className="button button-accent" disabled={busy || !title.trim()}>
            {w.save}
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {result.status === "ready" ? (
        <ul>
          {result.value.length === 0 ? (
            <li className="saved-empty">{w.noSaved}</li>
          ) : (
            result.value.map((item) => (
              <li key={item.id}>
                <a
                  href={href(item)}
                  onClick={(e) => {
                    onNavigate();
                    spaClick(e);
                  }}
                >
                  <strong>{item.title}</strong>
                  <small>
                    {item.connection.name} · {views[item.view]}
                  </small>
                  <small>
                    <time dateTime={item.bounds?.until ?? item.around}>
                      {stamp(item.bounds?.until ?? item.around)}
                    </time>
                  </small>
                </a>
                <button
                  type="button"
                  className="icon-button"
                  disabled={busy}
                  aria-label={w.remove + " " + item.title}
                  onClick={() => void change(() => api.remove(item.id))}
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))
          )}
        </ul>
      ) : result.status === "error" ? (
        <div className="saved-error">
          <p role="alert">{result.message}</p>
          <button type="button" className="chip" onClick={() => refresh((v) => v + 1)}>
            {w.retry}
          </button>
        </div>
      ) : (
        <p role="status">{w.loading}</p>
      )}
    </div>
  );
}

export function SavedViews({ selected }: { selected: Omit<SavedView, "title"> | null }) {
  const [open, setOpen] = useState(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (detailsRef.current?.open && !detailsRef.current.contains(e.target as Node)) {
        detailsRef.current.open = false;
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detailsRef.current?.open && !document.querySelector("dialog[open]")) {
        detailsRef.current.open = false;
        detailsRef.current.querySelector("summary")?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <details className="saved" ref={detailsRef} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <BookmarkIcon size={14} />
        <span>{w.savedViews}</span>
        <ChevronDown size={13} className="select-chevron" />
      </summary>
      {open && (
        <Bookmarks
          selected={selected}
          onNavigate={() => {
            if (detailsRef.current) detailsRef.current.open = false;
          }}
        />
      )}
    </details>
  );
}
