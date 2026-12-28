import { incidentTone } from "./incidentEpisodes";
import { incidentStatus } from "./incidentStatus";
import { evidenceKey } from "./evidenceIdentity";
import { changeTime } from "./changeTime";
import {
  canOpenEvent,
  eventLink,
  recordedEvents,
  type TimelineEvent,
  type TimelineProps,
} from "./timelineEvents";
import { spaClick } from "./navigation";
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
import type { PublishedResourceSelector, WarehouseConnectionRef } from "./api";
import { Evidence } from "./Evidence";
import { stamp } from "./shared";
import { w } from "./i18n";

type EventFilter = "all" | TimelineEvent["kind"];

function recordedAt(event: TimelineEvent) {
  return event.kind === "incident"
    ? event.episode.head.entry.recorded_at
    : new Date(event.at).toISOString();
}

function eventDetail(event: TimelineEvent) {
  switch (event.kind) {
    case "change":
      return event.change.detail;
    case "deadlock":
      return event.detail;
    case "incident":
      return event.episode.head.entry.next_step;
  }
}

function eventBadge(event: TimelineEvent, from: string) {
  switch (event.kind) {
    case "change":
      return event.change.kind;
    case "deadlock":
      return event.pattern ? w.timelineDeadlock + " · " + event.pattern : w.timelineDeadlock;
    case "incident":
      return incidentStatus(event.episode.head.entry, from);
  }
}

export function IncidentTimeline({
  timeline,
  connection,
  resource,
}: {
  timeline: TimelineProps;
  connection: WarehouseConnectionRef;
  resource: PublishedResourceSelector;
}) {
  const report = timeline.incidentReport;
  const history = report && "history" in report ? report.history : null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = history?.entries.find((entry) => entry.revision_id === selectedId);
  useEffect(() => {
    if (!selected?.original) setSelectedId(null);
  }, [selected]);
  const [filter, setFilter] = useState<EventFilter>("all");
  const items = useMemo(
    () =>
      recordedEvents(timeline).sort(
        (a, b) => Date.parse(recordedAt(b)) - Date.parse(recordedAt(a)),
      ),
    [timeline],
  );
  const filtered = useMemo(
    () => (filter === "all" ? items : items.filter((item) => item.kind === filter)),
    [items, filter],
  );

  if (!items.length && !history) return report ? <IncidentNote report={report} /> : null;
  const hasExtraStreams = items.some((i) => i.kind !== "incident");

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
                  "incident",
                  `${w.episodeFilter} (${items.filter((x) => x.kind === "incident").length})`,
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

      {report && items.length > 0 && <IncidentNote report={report} />}
      {!filtered.length ? (
        <div className="timeline-empty">
          {filter !== "all"
            ? w.timelineNoMatches
            : report?.discovery_complete &&
                !("gaps" in report && report.gaps.length) &&
                !report.incidents.length
              ? w.none
              : w.limitedIncidents}
        </div>
      ) : (
        <ol className="timeline-stream">
          {filtered.map((item) => {
            const detail = eventDetail(item);
            const at = recordedAt(item);
            const tone =
              item.kind === "deadlock"
                ? "danger"
                : item.kind === "change"
                  ? "partial"
                  : incidentTone(item.episode.head.entry, timeline.range.from);
            return (
              <li key={item.id} className="timeline-stream-item">
                <div className="timeline-stream-time">
                  {item.kind === "change" ? (
                    changeTime(item.change)
                  ) : (
                    <time dateTime={at}>{stamp(at)}</time>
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
                      {eventBadge(item, timeline.range.from)}
                    </span>
                    {item.kind === "incident" && (
                      <span className="case-meta-pill">
                        {revisionLabel(item.episode.head.entry.revision)}
                      </span>
                    )}
                  </div>
                  <h3>
                    {canOpenEvent(item) ? (
                      <a href={eventLink(item, timeline.range)} onClick={spaClick}>
                        {item.label} <ChevronRight size={14} aria-hidden />
                      </a>
                    ) : (
                      item.label
                    )}
                  </h3>
                  {item.kind === "incident" && (
                    <small className="timeline-sub">
                      {w.first} {stamp(item.episode.head.entry.first_seen_at)} · {w.last}{" "}
                      {stamp(item.episode.head.entry.last_seen_at)}
                    </small>
                  )}
                  {detail && <p>{detail}</p>}
                  {item.kind === "incident" && (
                    <RevisionHistory
                      revisions={item.episode.revisions}
                      range={timeline.range}
                      onInspect={history ? setSelectedId : undefined}
                    />
                  )}
                  {history && item.kind === "incident" && item.episode.head.entry.original && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => setSelectedId(item.revision)}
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

      {history && history.limitations.length > 0 && (
        <details className="provenance-details">
          <summary>
            Archive provenance &amp; verification notes ({history.limitations.length})
          </summary>
          <div className="provenance-body">
            {history.limitations.map((reason, i) => (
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
