import { Radio, CheckCircle2, Clock3 } from "lucide-react";
import type { IncidentView } from "./incidentIndex";
import { selectedEpisodes, openBeforeWindow } from "./incidentEpisodes";
import { incidentStatus } from "./incidentStatus";
import { RevisionHistory } from "./RevisionHistory";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import { attribution } from "./caseFacts";
import { InvestigationStart } from "./InvestigationStart";
import { IncidentCase } from "./IncidentCase";
import { MissionTimeline } from "./MissionTimeline";
import { PublishedWindow } from "./PublishedWindow";
import { IncidentNote, WindowNotes } from "./ReportState";
import { advisorsFor } from "./publishedPages";
import type { DatabaseContext } from "./databaseDirectory";
import type { InvestigationScope } from "./investigationReads";
import type { ArchiveRange } from "./navigation";
import type { DatabaseReads } from "./databaseReads";
import { StateMessage, formatDurationMs, quantity, relativeAge, stamp } from "./shared";
import { resourceSamples, resourcePercent } from "./resourceMeasurements";
import { useLocale, w } from "./i18n";

type Incident = IncidentView["report"]["incidents"][number];

function observedTime(incident: Incident, reference: string) {
  const { entry } = incident;
  const timestamp = entry.last_seen_at;
  const label = w.seenAt.replace("{time}", relativeAge(timestamp, reference) || stamp(timestamp));
  const span = Date.parse(entry.last_seen_at) - Date.parse(entry.first_seen_at);
  return span > 0 ? label + " · " + w.lastedFor.replace("{span}", formatDurationMs(span)) : label;
}

function SituationBanner({
  view,
  incidents,
  windowReport,
}: {
  view: IncidentView;
  incidents: Incident[];
  windowReport: Pick<WarehouseWindowReport, "telemetry"> | null;
}) {
  useLocale();
  const active = incidents.filter(({entry}) => entry.lifecycle === "active");
  const uncertain = incidents.filter(({entry}) => entry.lifecycle === "uncertain");
  const open = active.length ? active : uncertain;
  const ongoing = open.length > 0;
  // A resolved case alone cannot claim recovery for a mixed or uncertain set.
  if (!ongoing && !incidents.every((item) => item.entry.lifecycle === "resolved")) return null;
  const primary = (ongoing ? open : incidents).reduce<Incident | null>(
    (latest, item) =>
      !latest || Date.parse(item.entry.last_seen_at) > Date.parse(latest.entry.last_seen_at)
        ? item
        : latest,
    null,
  );
  if (!primary) return null;
  const carried = openBeforeWindow(primary.entry, view.report.from);
  const unconfirmed = primary.entry.lifecycle === "uncertain";
  const label = incidentStatus(primary.entry, view.report.from);
  const time = observedTime(primary, view.report.recorded_before);
  const status = attribution[primary.case.status];
  const title =
    active.length > 1
      ? w.activeInWindow.replace("{n}", quantity(active.length))
      : primary.entry.title;
  const sample = resourceSamples(windowReport?.telemetry, view.report).at(-1);
  const Icon = carried || unconfirmed ? Clock3 : ongoing ? Radio : CheckCircle2;
  const tone = carried || unconfirmed ? "stale" : ongoing ? "ongoing" : "recovered";
  return (
    <section className={`situation-banner situation-${tone}`} aria-label={w.dbSituation}>
      <div className="situation-main">
        <span className={`situation-pill pill-${tone}`}>
          <Icon size={13} />
          {label}
        </span>
        <div className="situation-copy">
          <strong>{ongoing ? title : time}</strong>
          <span title={stamp(primary.entry.last_seen_at)}>
            {ongoing ? time : (primary.case.headline?.text ?? status)}
            {active.length === 1 && ` · ${status}`}
          </span>
        </div>
      </div>
      {sample && (
        <div className="situation-kpis" title={stamp(sample.at)}>
          {sample.cpu_pct != null && (
            <span>
              CPU <b>{resourcePercent(sample.cpu_pct)}</b>
            </span>
          )}
          {sample.memory_pct != null && (
            <span>
              {w.resourceMemory} <b>{resourcePercent(sample.memory_pct)}</b>
            </span>
          )}
          {sample.data_io_pct != null && (
            <span>
              {w.fleetIO} <b>{resourcePercent(sample.data_io_pct)}</b>
            </span>
          )}
        </div>
      )}
    </section>
  );
}

interface TriageProps {
  scope: InvestigationScope;
  range: ArchiveRange;
  reads: DatabaseReads;
  revisionId: string | null;
  knownMeta?: DatabaseContext | null;
}

export function Triage({ scope, range, reads, revisionId, knownMeta }: TriageProps) {
  const { view, report: windowReport, signals, publications, lookup, detail } = reads;
  const advisors = advisorsFor(publications.status === "ready" ? publications.value : null);
  const cases = selectedEpisodes(view?.report, revisionId);
  const selection = view?.report ?? range;
  const observed = windowReport ?? (signals && { telemetry: signals.telemetry });
  return (
    <div className="triage-stack">
      {lookup.status === "error" && <StateMessage error={lookup.message} retry={lookup.retry} />}
      {detail.status === "error" && <StateMessage error={detail.message} retry={detail.retry} />}
      {reads.waitingForCases && <StateMessage view="incident" />}
      {view && view.report.discovery_complete && !revisionId && (
        <SituationBanner
          view={view}
          incidents={cases.map((item) => item.selected)}
          windowReport={observed}
        />
      )}
      {view && cases.length > 0 && <IncidentNote report={view.report} />}
      {view && cases.length === 0 && (
        <InvestigationStart
          report={view.report}
          windowReport={observed}
          missingRevision={Boolean(revisionId)}
        />
      )}
      <MissionTimeline
        windowReport={observed}
        incidentReport={view?.report ?? null}
        publishedDeadlocks={signals?.deadlocks}
        totals={reads.totals}
        advisors={advisors}
        range={range}
      />
      {cases.map(({ key, selected, revisions }) => (
        <div className="episode-case" key={key}>
          <RevisionHistory revisions={revisions} selected={selected.entry} range={selection} />
          <IncidentCase
            key={selected.analysis_id + selected.entry.revision_id}
            incident={selected}
            published={!!view && "published_view" in view}
            windowReport={windowReport}
            dbName={knownMeta?.name}
            engine={knownMeta?.engine}
            environment={knownMeta?.environment}
            range={selection}
            {...scope}
          />
        </div>
      ))}
      {windowReport && view?.report.discovery_complete && <WindowNotes data={windowReport} />}
      <PublishedWindow {...scope} report={range} firstPage={publications} />
    </div>
  );
}
