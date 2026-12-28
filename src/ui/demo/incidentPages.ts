import type { WarehouseIncidentView } from "../../../vendor/culprit/app/src/gen/WarehouseIncidentView";
import type { WarehouseWindowQuery } from "../../../vendor/culprit/app/src/gen/WarehouseWindowQuery";
import type { DerivedIncident, IncidentReadReport } from "../archiveTypes";
import type { IncidentPage, RevisionStamp } from "../incidentIndex";

type Entry = DerivedIncident["entry"];

function visibleAt(entry: Entry, { window, as_of }: WarehouseWindowQuery) {
  return (
    Date.parse(entry.recorded_at) <= Date.parse(as_of) &&
    Date.parse(entry.first_seen_at) < Date.parse(window.until) &&
    Date.parse(entry.last_seen_at) >= Date.parse(window.from)
  );
}

function describe(
  entry: Entry,
  victim: string,
  action: string,
  verification: string,
): DerivedIncident["messages"] {
  const message = (text: string) => ({ kind: "text" as const, text });
  return {
    title: message(entry.title),
    scope_label: message(entry.scope_label),
    phase: message(entry.phase),
    next_step: message(entry.next_step),
    reasons: entry.reasons.map(message),
    victim_summary: message(victim),
    developer_action: message(action),
    verification: message(verification),
    evidence: [],
  };
}

// A pending revision predates the investigation. It cannot inherit the eventual
// diagnosis, waiting measurements or recovery advice.
export function atRevision(incident: DerivedIncident, entry: Entry): DerivedIncident {
  const pending = entry.analysis === "pending";
  const revision = structuredClone(incident.revision_reference);
  revision.capture.observation_id = entry.revision_id;
  if (revision.native_key.kind === "operational") revision.native_key.data.key = entry.revision_id;
  const victim = pending ? entry.next_step : incident.victim_summary;
  const action = pending ? "" : incident.developer_action;
  const verification = pending ? "" : incident.verification;
  return {
    ...incident,
    analysis_id: entry.revision_id,
    revision_reference: revision,
    entry,
    case: pending
      ? {
          headline: { text: entry.title },
          status: "unestablished",
          confidence: { level: "low", reasons: [] },
          impact: { score: 0, waiting: null, shares: [], over_day: [] },
          claims: [],
          participants: {
            entries: [],
            edges: [],
            shared_waits: [],
            parts: [],
            counted_ends: [],
            small_holders: null,
            omitted_entries: 0,
            omitted_edges: 0,
            omitted_shared_waits: 0,
            omits_looks: false,
            shortens_texts: false,
          },
        }
      : incident.case,
    victim_summary: victim,
    developer_action: action,
    verification,
    messages: describe(entry, victim, action, verification),
    earlier: null,
  };
}

export function visibleIncidents(
  view: WarehouseIncidentView,
  request: WarehouseWindowQuery,
): IncidentReadReport {
  const { report } = view;
  const entries = report.history.entries.filter((entry) => visibleAt(entry, request));
  const incidents = report.incidents.flatMap((incident) => {
    const latest = entries
      .slice()
      .reverse()
      .find((entry) => entry.episode_id === incident.entry.episode_id);
    return latest ? [atRevision(incident, latest)] : [];
  });
  return {
    ...report,
    ...request.window,
    recorded_before: request.as_of,
    incidents,
    history: { ...report.history, entries },
  };
}

export function incidentPage(report: IncidentReadReport, revisionId?: string): IncidentPage {
  const { database, from, until, recorded_before, discovery_complete } = report;
  const earlier: Record<string, RevisionStamp[]> = {};
  const incidents = report.incidents.flatMap((incident) => {
    const entries = report.history.entries
      .filter((e) => e.episode_id === incident.entry.episode_id)
      .reverse();
    const selected = revisionId
      ? entries.find((e) => e.revision_id === revisionId)
      : incident.entry;
    if (!selected) return [];
    earlier[selected.revision_id] = entries
      .slice(entries.findIndex((e) => e.revision_id === selected.revision_id) + 1)
      .map(({ revision_id, revision, lifecycle, recorded_at }) => ({
        revision_id,
        revision,
        lifecycle,
        recorded_at,
      }));
    return [atRevision(incident, selected)];
  });
  return {
    published_view: "incidents",
    data: { database, from, until, recorded_before, incidents, discovery_complete, earlier },
  };
}
