import { evidenceKey } from "./evidenceIdentity";
import { changeKey, changeTime, type ChangeClock } from "./changeTime";
import type { IncidentReadReport } from "./archiveTypes";
import { historyEpisodes } from "./incidentEpisodes";
import { RevisionHistory, revisionLabel } from "./RevisionHistory";
import { IncidentNote } from "./ReportState";
import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  GitCommitHorizontal,
  History,
  ShieldAlert,
} from "lucide-react";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { PublishedResourceSelector, WarehouseConnectionRef } from "./api";
import { Evidence } from "./Evidence";
import { stamp } from "./shared";
import { w } from "./i18n";

type EventFilter = "all" | "revision" | "change" | "deadlock";

type UnifiedEvent =
  | {
      id: string;
      revisionId: string;
      kind: "revision";
      at: string;
      lifecycle: string;
      title: string;
      subtitle: string;
      detail: string;
      episode: ReturnType<typeof historyEpisodes>[number];
    }
  | {
      id: string;
      kind: "change";
      at: string;
      clock: ChangeClock;
      changeKind: string;
      title: string;
      detail: string | null;
    }
  | {
      id: string;
      kind: "deadlock";
      at: string;
      pattern: string;
      title: string;
      detail: string;
    };

export function IncidentTimeline({
  report,
  windowReport,
  connection,
  resource,
}: {
  report: IncidentReadReport;
  windowReport?: WarehouseWindowReport | null;
  connection: WarehouseConnectionRef;
  resource: PublishedResourceSelector;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = report.history.entries.find((entry) => entry.revision_id === selectedId);
  useEffect(() => {
    if (!selected?.original) setSelectedId(null);
  }, [selected]);
  const [filter, setFilter] = useState<EventFilter>("all");

  const items = useMemo<UnifiedEvent[]>(() => {
    const out: UnifiedEvent[] = [];
    for (const episode of historyEpisodes(report)) {
      const { entry } = episode.head;
      out.push({
        id: "rev:" + episode.key,
        revisionId: entry.revision_id,
        kind: "revision",
        at: entry.recorded_at,
        lifecycle: entry.lifecycle,
        title: entry.title,
        subtitle: `${w.first} ${stamp(entry.first_seen_at)} · ${w.last} ${stamp(entry.last_seen_at)}`,
        detail: entry.next_step,
        episode,
      });
    }
    const seenChanges = new Set<string>();
    for (const pub of windowReport?.published ?? []) {
      for (const ch of pub.changes) {
        const ev = ch.change.change;
        if (ev.kind === "not-compared") continue;
        const key = changeKey(ev);
        if (seenChanges.has(key)) continue;
        seenChanges.add(key);
        out.push({
          id: "chg:" + key,
          kind: "change",
          at: ev.at,
          clock: ev,
          changeKind: ev.kind,
          title: ev.title.text,
          detail: ev.detail?.text ?? null,
        });
      }
    }
    for (const dl of windowReport?.telemetry?.deadlocks ?? []) {
      if (dl.at) {
        out.push({
          id: "dl:" + dl.id,
          kind: "deadlock",
          at: dl.at,
          pattern: dl.pattern,
          title: dl.headline || `Deadlock cycle (${dl.pattern})`,
          detail: dl.explanation,
        });
      }
    }
    return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }, [report, windowReport]);

  const filtered = useMemo(
    () => (filter === "all" ? items : items.filter((item) => item.kind === filter)),
    [items, filter],
  );

  const hasExtraStreams = items.some((i) => i.kind !== "revision");

  return (
    <section className="panel case timeline-panel">
      <header className="timeline-head">
        <div className="panel-head-copy">
          <h2 className="icon-heading">
            <History size={19} />
            {w.incidentTimeline}
          </h2>
          <small>{w.timelineClock}</small>
        </div>

        {hasExtraStreams && (
          <div className="filter-chips" role="group" aria-label="Event type">
            {(
              [
                ["all", `All events (${items.length})`],
                [
                  "revision",
                  `${w.episodeFilter} (${items.filter((x) => x.kind === "revision").length})`,
                ],
                ["change", `Changes (${items.filter((x) => x.kind === "change").length})`],
                ["deadlock", `Deadlocks (${items.filter((x) => x.kind === "deadlock").length})`],
              ] as [EventFilter, string][]
            ).map(([key, label]) => (
              <button
                type="button"
                key={key}
                className="chip"
                data-active={filter === key}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </header>

      {items.length > 0 && <IncidentNote report={report} />}
      {!filtered.length ? (
        <div className="timeline-empty">
          {filter !== "all"
            ? w.timelineNoMatches
            : report.discovery_complete && !report.gaps.length && !report.incidents.length
              ? w.none
              : w.limitedIncidents}
        </div>
      ) : (
        <ol className="timeline-stream">
          {filtered.map((item) => {
            const tone =
              item.kind === "deadlock"
                ? "danger"
                : item.kind === "change"
                  ? "partial"
                  : item.lifecycle === "active"
                    ? "danger"
                    : item.lifecycle === "resolved"
                      ? "observed"
                      : "partial";
            return (
              <li key={item.id} className="timeline-stream-item">
                <div className="timeline-stream-time">
                  {item.kind === "change" ? (
                    changeTime(item.clock)
                  ) : (
                    <time dateTime={item.at}>{stamp(item.at)}</time>
                  )}
                </div>
                <div className={`timeline-stream-node node-${tone}`}>
                  {item.kind === "deadlock" ? (
                    <ShieldAlert size={13} />
                  ) : item.kind === "change" ? (
                    <GitCommitHorizontal size={13} />
                  ) : (
                    <Activity size={13} />
                  )}
                </div>
                <div className="timeline-stream-card">
                  <div className="timeline-card-badges">
                    <span className={`status ${tone}`}>
                      <i />
                      {item.kind === "revision"
                        ? item.lifecycle
                        : item.kind === "deadlock"
                          ? `deadlock · ${item.pattern}`
                          : item.changeKind}
                    </span>
                    {item.kind === "revision" && (
                      <span className="case-meta-pill">
                        {revisionLabel(item.episode.head.entry.revision)}
                      </span>
                    )}
                  </div>
                  <h3>{item.title}</h3>
                  {item.kind === "revision" && (
                    <small className="timeline-sub">{item.subtitle}</small>
                  )}
                  {item.detail && <p>{item.detail}</p>}
                  {item.kind === "revision" && (
                    <RevisionHistory
                      revisions={item.episode.revisions}
                      range={report}
                      onInspect={setSelectedId}
                    />
                  )}
                  {item.kind === "revision" && item.episode.head.entry.original && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => setSelectedId(item.revisionId)}
                    >
                      {w.inspectRevision} {item.episode.head.entry.revision}
                      <ChevronRight size={13} />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {selected?.original && (
        <div className="timeline-evidence-drawer">
          <div className="timeline-card-badges">
            <button type="button" className="button" onClick={() => setSelectedId(null)}>
              <ChevronLeft size={13} /> Close evidence
            </button>
            <span className="case-meta-pill">{revisionLabel(selected.revision)}</span>
            <time dateTime={selected.recorded_at}>{stamp(selected.recorded_at)}</time>
          </div>
          <Evidence
            key={evidenceKey(selected.original)}
            reference={selected.original}
            resource={resource}
            connection={connection}
          />
        </div>
      )}

      {report.history.limitations.length > 0 && (
        <details className="provenance-details">
          <summary>
            Archive provenance &amp; verification notes ({report.history.limitations.length})
          </summary>
          <div className="provenance-body">
            {report.history.limitations.map((reason, i) => (
              <p key={i} className="muted">
                {reason}
              </p>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
