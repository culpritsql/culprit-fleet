import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Layers, ShieldAlert, Unlink } from "lucide-react";
import { EventIcon, eventTone } from "../../vendor/culprit/app/src/components/EventIcon";
import { w } from "./i18n";
import type { InspectMarker } from "./useTimelineCursor";
import { putRange, sectionUrl, spaClick, type ArchiveRange } from "./navigation";
import {
  eventTime,
  groupMarkers,
  percent,
  position,
  type Period,
  type TimelineEvent,
} from "./timelineEvents";

function icon(event: TimelineEvent) {
  if (event.kind === "incident") return <ShieldAlert size={14} />;
  if (event.kind === "deadlock") return <Unlink size={14} />;
  return <EventIcon kind={event.change.kind} size={14} />;
}

function tone(event: TimelineEvent) {
  if (event.kind !== "change") return event.kind;
  return event.change.minor ? "minor" : eventTone(event.change.kind);
}

function eventLink(event: TimelineEvent, selection: ArchiveRange) {
  const link = new URL(
    sectionUrl(event.kind === "deadlock" ? "resources" : "incident"),
    location.href,
  );
  putRange(link.searchParams, selection);
  if (event.kind === "incident") link.searchParams.set("incident", event.revision);
  return link.pathname + link.search;
}

function timing(event: TimelineEvent, range: Period) {
  const start = Math.max(range.from, event.from);
  const end = Math.min(range.until, event.until);
  return {
    left: percent(position(range, start)),
    width: percent((end - start) / (range.until - range.from)),
  };
}

export function TimelineEventRows({
  events,
  selection,
}: {
  events: TimelineEvent[];
  selection: ArchiveRange;
}) {
  return (
    <ol className="corr-event-rows">
      {events.map((event) => (
        <li key={event.id} className={"kind-" + tone(event)}>
          {icon(event)}
          <div>
            {event.kind === "change" ? (
              <strong>{event.label}</strong>
            ) : (
              <a href={eventLink(event, selection)} onClick={spaClick}>
                {event.label} <ArrowRight size={14} aria-hidden />
              </a>
            )}
            <small>{eventTime(event)}</small>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function TimelineMarkers({
  events,
  range,
  cursor,
  selection,
  inspect,
  pinned,
}: {
  events: TimelineEvent[];
  range: Period;
  cursor: ReactNode;
  selection: ArchiveRange;
  inspect: InspectMarker;
  pinned?: string;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useLayoutEffect(() => {
    if (!rail.current) return;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    resize.observe(rail.current);
    return () => resize.disconnect();
  }, []);
  const groups = groupMarkers(events, range, width);
  return (
    <div className="corr-row">
      <div className="corr-label">
        <span className="corr-label-main">
          <ShieldAlert size={13} />
          {w.timelineEvents}
        </span>
        <small>{events.length}</small>
      </div>
      <div className="corr-track corr-track-events" ref={rail}>
        <span className="corr-event-rail" />
        {events.map(
          (event) =>
            event.until > event.from && (
              <span
                key={event.id}
                aria-hidden="true"
                style={timing(event, range)}
                className={
                  "corr-event-duration kind-" +
                  tone(event) +
                  (event.kind === "change" && event.change.after ? " is-estimate" : "")
                }
              />
            ),
        )}
        {groups.map((group) => {
          const { items, offset } = group;
          const preview = () => inspect(group, rail.current);
          const event = items[0];
          const multiple = items.length > 1;
          const label =
            (multiple ? w.timelineEvents + " (" + items.length + ")" : event.label) +
            " · " +
            eventTime(event);
          const style = { left: percent(offset) };
          const span = event.kind === "incident" && event.until > event.from;
          const classes = "corr-marker kind-" + tone(event);
          if (!multiple && event.kind !== "change") {
            return (
              <a
                key={event.id}
                href={eventLink(event, selection)}
                onClick={spaClick}
                style={span ? timing(event, range) : style}
                onFocus={preview}
                onPointerEnter={preview}
                aria-label={label}
                className={classes + (span ? " corr-incident-span" : "")}
              >
                <span>{icon(event)}</span>
              </a>
            );
          }
          return (
            <button
              type="button"
              key={event.id}
              className={classes}
              style={style}
              onFocus={preview}
              onPointerEnter={preview}
              aria-label={label}
              aria-expanded={pinned === event.id}
              onClick={() => inspect(group, rail.current, true)}
            >
              <span>
                {multiple ? (
                  <>
                    <Layers size={13} />
                    <b>{items.length}</b>
                  </>
                ) : (
                  icon(event)
                )}
              </span>
            </button>
          );
        })}
        {cursor}
      </div>
    </div>
  );
}
