import { advisorsFor } from "./publishedPages";
import { PublicationCoverage, SignalSummary, VerifiedDetails } from "./PublishedSignals";
import { WindowNotes } from "./ReportState";
import { IncidentTimeline } from "./IncidentTimeline";
import { MissionTimeline } from "./MissionTimeline";
import { Coverage } from "./WindowData";
import { StateMessage } from "./shared";
import { w } from "./i18n";
import type { InvestigationScope } from "./investigationReads";
import type { DatabaseReads } from "./databaseReads";
import type { ArchiveRange } from "./navigation";

interface TimelineProps {
  range: ArchiveRange;
  scope: InvestigationScope;
  reads: DatabaseReads;
}

export function InvestigationTimeline({ scope, range, reads }: TimelineProps) {
  const { signals, view, publications, report, detail, lookup } = reads;
  const advisors = advisorsFor(publications.status === "ready" ? publications.value : null);
  const index = view?.report;
  const timeline = {
    windowReport: report ?? (signals && { telemetry: signals.telemetry }),
    incidentReport: index ?? null,
    publishedDeadlocks: signals?.deadlocks,
    totals: reads.totals,
    advisors,
    range,
  };
  return (
    <div className="timeline-coverage-stack">
      {detail.status === "error" && (
        <StateMessage error={w.timelineTitle + " · " + detail.message} retry={detail.retry} />
      )}
      {lookup.status === "error" && <StateMessage error={lookup.message} retry={lookup.retry} />}
      {publications.status === "error" && (
        <StateMessage error={publications.message} retry={publications.retry} />
      )}
      {detail.status === "loading" && !reads.pendingTimeline &&
        (index ? (
          <small className="timeline-comparison-note" role="status">
            {w.timelineTitle} · {w.loading}
          </small>
        ) : (
          <StateMessage view="timeline" />
        ))}
      <MissionTimeline {...timeline} pending={reads.pendingTimeline} />
      {advisors && (advisors.changes_incomplete || !advisors.changes_compared) && (
        <small className="timeline-comparison-note">
          {advisors.changes_incomplete ? w.advisorSomeChanges : w.advisorNoComparison}
        </small>
      )}
      <IncidentTimeline {...scope} timeline={timeline} />
      {signals && (
        <>
          <SignalSummary signals={signals} />
          <PublicationCoverage signals={signals} />
          <VerifiedDetails windows={scope.windows} range={range} view="timeline">
            {(verified) => (
              <>
                <IncidentTimeline
                  {...scope}
                  timeline={{ incidentReport: verified.incidents, windowReport: verified, range }}
                />
                <Coverage originals={verified.originals} range={range} />
                <WindowNotes data={verified} />
              </>
            )}
          </VerifiedDetails>
        </>
      )}
      {report && (
        <>
          <Coverage originals={report.originals} range={range} />
          <WindowNotes data={report} />
        </>
      )}
    </div>
  );
}
