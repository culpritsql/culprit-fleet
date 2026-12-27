import { Database, Flame } from "lucide-react";
import type { WindowMemoryGrantPoint } from "../../../vendor/culprit/app/src/gen/WindowMemoryGrantPoint";
import type { CompletedSpillReport } from "../archiveTypes";
import { CapturedSql } from "../viewers";
import { MetricChips, ResourceHeader } from "./ResourcePanel";

function Grants({ point }: { point: WindowMemoryGrantPoint }) {
  const { report, kind } = point;
  return (
    <div className="panel">
      <ResourceHeader
        icon={Database}
        title={report.title || "Active request memory grants"}
        summary={report.summary}
      >
        <span className="category-pill">{kind}</span>
      </ResourceHeader>
      <div className="ops-cards-stack">
        {report.entries.map((entry) => (
          <div key={entry.observation_key} className="ops-subcard">
            <div className="ops-subcard-top">
              <strong>{entry.title}</strong>
              {entry.mechanism && <span className="wait-pill wait-memory">{entry.mechanism}</span>}
            </div>
            <p>{entry.explanation}</p>
            <details className="ops-Fold">
              <summary>Investigation &amp; verification</summary>
              <div className="ops-fold-body">
                <p>
                  <b>Investigate:</b> {entry.investigation}
                </p>
                <p>
                  <b>Verify:</b> {entry.verify}
                </p>
              </div>
            </details>
          </div>
        ))}
      </div>
    </div>
  );
}

function Spills({ report }: { report: CompletedSpillReport }) {
  return (
    <div className="panel">
      <ResourceHeader
        icon={Flame}
        title={report.title || "TempDB, sort & hash spills"}
        summary={report.summary}
      >
        {report.entries.length > 0 && <span className="status stale">{report.entries.length}</span>}
      </ResourceHeader>
      {report.entries.length > 0 && (
        <div className="ops-cards-stack">
          {report.entries.map((entry, idx) => (
            <div key={idx} className="ops-subcard">
              <div className="ops-subcard-top">
                <strong>{entry.title}</strong>
                <span className="severity-pill sev-warn">{entry.state}</span>
              </div>
              <p>{entry.explanation}</p>
              <MetricChips items={entry.metrics} />
              {entry.statement_preview && (
                <div className="diag-sql-wrap">
                  <CapturedSql text={entry.statement_preview} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function MemoryPressure({
  grants,
  spills,
}: {
  grants?: WindowMemoryGrantPoint;
  spills?: CompletedSpillReport;
}) {
  return (
    <section className="ops-dual-grid">
      {grants && <Grants point={grants} />}
      {spills && <Spills report={spills} />}
    </section>
  );
}
