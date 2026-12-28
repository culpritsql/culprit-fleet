import type { DerivedIncident, IncidentReadReport } from "./archiveTypes";
import type { IncidentIndex } from "./incidentIndex";

type Revision = Pick<DerivedIncident, "database" | "entry">;
// An open head may be carried into a later window. Its publication time
// says when the analysis arrived, not when the problem was last observed.
export function openBeforeWindow(entry: Pick<Revision["entry"], "lifecycle" | "last_seen_at">, from: string) {
  return (entry.lifecycle === "active" || entry.lifecycle === "uncertain") &&
    Date.parse(entry.last_seen_at) < Date.parse(from);
}

export function incidentTone(entry: Revision["entry"], from: string) {
  if (entry.lifecycle === "resolved") return "observed";
  if (entry.lifecycle === "active" && !openBeforeWindow(entry, from)) return "danger";
  return "partial";
}

type Episode<T extends Revision> = {
  key: string;
  head: T;
  revisions: T[];
};

// episode_id binds the native scope, opening observation and signal. The
// database selector alone cannot distinguish historical target incarnations.
function episodeKey(database: string, { database: target, entry }: Revision) {
  return JSON.stringify([
    database,
    target ?? database,
    entry.target_id,
    entry.scope_id,
    entry.controller_version,
    entry.episode_id,
  ]);
}

// The controller emits canonical decimal strings. They can exceed JS integer
// precision and skip numbers. Neither the analysis time nor delivery order
// determines which revision supersedes another.
function newestFirst(left: Revision, right: Revision) {
  const a = left.entry.revision;
  const b = right.entry.revision;
  return b.length - a.length || (a === b ? 0 : a > b ? -1 : 1);
}

function episodes<T extends Revision>(database: string, rows: T[]): Episode<T>[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = episodeKey(database, row);
    const revisions = groups.get(key);
    if (revisions) revisions.push(row);
    else groups.set(key, [row]);
  }
  return Array.from(groups, ([key, revisions]) => {
    revisions.sort(newestFirst);
    return { key, head: revisions[0], revisions };
  });
}

export function incidentEpisodes(report?: IncidentIndex | null) {
  return report ? episodes(report.database, report.incidents) : [];
}

// A native history can include a receipt without a rendered case. Its
// evidence still belongs in the timeline, without inventing a case link.
export function historyEpisodes(report: IncidentReadReport) {
  const cases = new Map(report.incidents.map((item) => [item.entry.revision_id, item]));
  const rows = report.history.entries.map((entry) => {
    const incident = cases.get(entry.revision_id);
    cases.delete(entry.revision_id);
    return { entry, database: incident?.database ?? null, hasCase: !!incident };
  });
  // A bounded history can also omit the receipt for a case in this page.
  for (const { entry, database } of cases.values()) {
    rows.push({ entry, database, hasCase: true });
  }
  return episodes(report.database, rows);
}

export function timelineEpisodes(report?: IncidentIndex | IncidentReadReport | null) {
  if (!report) return [];
  return "history" in report ? historyEpisodes(report) : selectedEpisodes(report, null);
}

export function selectedEpisodes(report: IncidentIndex | undefined, revisionId: string | null) {
  return incidentEpisodes(report).flatMap((episode) => {
    const selected = revisionId
      ? episode.revisions.find((item) => item.entry.revision_id === revisionId)
      : episode.head;
    if (!selected) return [];
    const earlier = report?.earlier?.[episode.head.entry.revision_id];
    const revisions = earlier
      ? [episode.head, ...earlier.map((entry) => ({ entry }))]
      : episode.revisions;
    return [{ ...episode, selected, revisions }];
  });
}
