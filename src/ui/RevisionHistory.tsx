import { useState } from "react";
import type { RevisionStamp } from "./incidentIndex";
import { ChevronRight, History } from "lucide-react";
import type { DerivedIncident } from "./archiveTypes";
import { w } from "./i18n";
import { putRange, sectionUrl, spaClick, type ArchiveRange } from "./navigation";
import { quantity, stamp } from "./shared";
import "./revision-history.css";

type Revision = {
  entry: RevisionStamp & Partial<Pick<DerivedIncident["entry"], "original">>;
  hasCase?: boolean;
};

function revisionLink(id: string, range: ArchiveRange) {
  const url = new URL(sectionUrl("incident"), location.href);
  putRange(url.searchParams, range);
  url.searchParams.set("incident", id);
  return url.pathname + url.search;
}

export function revisionLabel(revision: string) {
  return w.revisionNumber.replace("{revision}", revision);
}

export function RevisionHistory({
  revisions,
  selected,
  range,
  onInspect,
}: {
  revisions: Revision[];
  selected?: DerivedIncident["entry"];
  range: ArchiveRange;
  onInspect?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (revisions.length < 2) return null;
  const latest = revisions[0].entry;
  const earlier = selected && selected.revision_id !== latest.revision_id;
  return (
    <div className="episode-history">
      {earlier && (
        <div className="episode-earlier">
          <strong>{w.earlierRevision}</strong>
          <a href={revisionLink(latest.revision_id, range)} onClick={spaClick}>
            {w.latestVisibleRevision} <ChevronRight size={13} aria-hidden />
          </a>
        </div>
      )}
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          <History size={14} aria-hidden />
          {selected && <span>{revisionLabel(selected.revision)}</span>}
          {w.visibleRevisions.replace("{n}", quantity(revisions.length))}
          <ChevronRight size={14} aria-hidden />
        </summary>
        {open && (
          <ol>
            {revisions.map(({ entry, hasCase }) => {
              const current = entry.revision_id === selected?.revision_id;
              const label = revisionLabel(entry.revision);
              return (
                <li key={entry.revision_id} aria-current={current ? "true" : undefined}>
                  {current || hasCase === false ? (
                    <span>{label}</span>
                  ) : (
                    <a href={revisionLink(entry.revision_id, range)} onClick={spaClick}>
                      {label}
                    </a>
                  )}
                  <time dateTime={entry.recorded_at}>{stamp(entry.recorded_at)}</time>
                  <span>{entry.lifecycle}</span>
                  {onInspect && entry !== latest && entry.original && (
                    <button
                      className="chip"
                      type="button"
                      onClick={() => onInspect(entry.revision_id)}
                    >
                      {w.inspectRevision} {entry.revision}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </details>
    </div>
  );
}
