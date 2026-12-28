import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { IncidentIndex } from "./incidentIndex";
import { incidentEpisodes } from "./incidentEpisodes";
import { changeKey, changeTime } from "./changeTime";
import { w } from "./i18n";
import type { ArchiveRange } from "./navigation";
import type { AdvisorPage, PublishedChange, SignalPage } from "./publishedPages";
import { stamp } from "./shared";

export type TimelineProps = {
  windowReport: Partial<
    Pick<WarehouseWindowReport, "workload" | "telemetry" | "incidents" | "published">
  > | null;
  incidentReport: IncidentIndex | null;
  publishedDeadlocks?: SignalPage["deadlocks"];
  advisors?: AdvisorPage | null;
  range: ArchiveRange;
};

export type Period = { from: number; until: number };
export type TimelineEvent = Period & {
  id: string;
  label: string;
  at: number;
} & (
    | { kind: "incident"; revision: string }
    | { kind: "deadlock" }
    | { kind: "change"; change: PublishedChange }
  );

export function position(range: Period, ms: number) {
  return (ms - range.from) / (range.until - range.from);
}

export const percent = (ratio: number) => ratio * 100 + "%";
export const stampMs = (ms: number) => stamp(new Date(ms).toISOString());

export function eventTime(event: TimelineEvent) {
  if (event.kind === "change") return changeTime(event.change);
  return stampMs(event.from) + (event.until > event.from ? " – " + stampMs(event.until) : "");
}

function recordedChanges({ advisors, windowReport }: TimelineProps) {
  return (
    advisors?.changes ??
    windowReport?.published?.flatMap((publication) =>
      publication.changes.map(({ change: { change } }) => ({
        ...change,
        title: change.title.text,
      })),
    ) ??
    []
  );
}

export function timelineEvents(props: TimelineProps, range: Period) {
  const events = new Map<string, TimelineEvent>();
  function include(event: TimelineEvent) {
    // A scan comparison can bracket the window even when first noticed later.
    // Last observed instants are inclusive. Episode end times are exclusive.
    const { from, until, at } = event;
    if (!(from <= at && at <= until && from < range.until && until >= range.from)) return;
    if (event.kind === "change" && event.change.until && until <= range.from) return;
    events.set(event.id, event);
  }
  const incidents = props.incidentReport ?? props.windowReport?.incidents;
  for (const {
    key,
    head: { entry },
  } of incidentEpisodes(incidents)) {
    const from = Date.parse(entry.first_seen_at);
    include({
      kind: "incident",
      from,
      at: from,
      until: Date.parse(entry.last_seen_at),
      id: "incident:" + key,
      revision: entry.revision_id,
      label: entry.title,
    });
  }
  const deadlocks = props.publishedDeadlocks ?? props.windowReport?.telemetry?.deadlocks ?? [];
  deadlocks.forEach((deadlock, i) => {
    if (!deadlock.at) return;
    const at = Date.parse(deadlock.at);
    const label = ("headline" in deadlock && deadlock.headline) || w.timelineDeadlock;
    include({
      kind: "deadlock",
      at,
      from: at,
      until: at,
      label,
      id: "deadlock:" + deadlock.at + ":" + i,
    });
  });
  for (const change of recordedChanges(props)) {
    if (change.kind === "not-compared") continue;
    const at = Date.parse(change.at);
    include({
      kind: "change",
      change,
      at,
      label: change.title,
      from: change.after ? Date.parse(change.after) : at,
      until: change.until ? Date.parse(change.until) : at,
      id: changeKey(change),
    });
  }
  return [...events.values()].sort((a, b) => a.at - b.at);
}

// Preserve the actual time of each event even when its marker shares space.
export function groupMarkers(events: TimelineEvent[], range: Period, trackWidth: number) {
  const groups: { offset: number; items: TimelineEvent[] }[] = [];
  const minDistance = 30 / trackWidth;
  for (const event of events) {
    const offset = Math.min(1, Math.max(0, position(range, event.at)));
    const previous = groups.at(-1);
    if (previous && offset - previous.offset < minDistance) previous.items.push(event);
    else groups.push({ offset, items: [event] });
  }
  return groups;
}
