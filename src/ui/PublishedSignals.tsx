import { Activity, CircleAlert, Database } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ArchiveRange } from "./navigation";
import type { SignalPage } from "./publishedPages";
import { stamp, quantity, StateMessage } from "./shared";
import { ReadNote } from "./ReportState";
import { useTablePage } from "./TablePage";
import { useWindowPage, type InvestigationScope } from "./investigationReads";
import type { WarehouseWindowReport } from "../../vendor/culprit/packages/culprit-archive-client/src";
import { verifiedPage } from "./publishedPages";
import { w } from "./i18n";

export function VerifiedDetails({
  windows,
  range,
  view,
  children,
}: {
  windows: InvestigationScope["windows"];
  range: ArchiveRange;
  view: "resources" | "workload" | "schema" | "timeline";
  children: (report: WarehouseWindowReport) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const result = useWindowPage(
    open ? windows : undefined,
    range,
    view === "workload" ? "verified-workload" : "verified",
  );
  const report = result.status === "ready" && verifiedPage(result.value);
  return (
    <details className="verified-checks-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Database size={15} />
        {w.verifiedDetails}
      </summary>
      {open &&
        (report ? (
          children(report)
        ) : (
          <StateMessage
            view={view}
            error={
              result.status === "error"
                ? result.message
                : result.status === "ready"
                  ? w.error
                  : undefined
            }
          />
        ))}
    </details>
  );
}

export function PublicationCoverage({ signals }: { signals: SignalPage }) {
  if (!signals.coverage.length) return null;
  return (
    <section className="panel publication-coverage">
      <header className="panel-head">
        <h2 className="icon-heading">
          <Activity size={17} />
          {w.publicationCoverage}
        </h2>
      </header>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{w.dataset}</th>
              <th>{w.captures}</th>
              <th>{w.resourceRows}</th>
              <th>{w.first}</th>
              <th>{w.last}</th>
              <th>{w.readStatus}</th>
            </tr>
          </thead>
          <tbody>
            {signals.coverage.map((row) => (
              <tr key={row.source}>
                <td>
                  {row.source}
                  {row.family === "wait-counters" && signals.wait_reset_unknown && (
                    <small className="coverage-reason">{w.waitResetUnknown}</small>
                  )}
                  {row.family === "retained-events" && !row.complete && (
                    <small className="coverage-reason">{w.eventRetention}</small>
                  )}
                </td>
                <td>{quantity(row.captures)}</td>
                <td>{quantity(row.rows)}</td>
                <td>
                  <time dateTime={row.first}>{stamp(row.first)}</time>
                </td>
                <td>
                  <time dateTime={row.last}>{stamp(row.last)}</time>
                </td>
                <td>
                  <span className={row.complete ? "status observed" : "status partial"}>
                    <i />
                    {row.complete ? w.complete : w.states.partial}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function SignalSummary({ signals }: { signals: SignalPage }) {
  const events = useTablePage(
    [...signals.deadlocks].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    10,
  );
  return (
    <>
      {signals.deadlocks.length > 0 && (
        <section className="panel">
          <header className="panel-head">
            <h2 className="icon-heading">
              <CircleAlert size={16} />
              {w.deadlockEvents}
            </h2>
          </header>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{w.when}</th>
                  <th>{w.processes}</th>
                  <th>{w.victims}</th>
                  <th>{w.resources}</th>
                </tr>
              </thead>
              <tbody>
                {events.rows.map((item, index) => (
                  <tr key={index}>
                    <td>
                      <time dateTime={item.at}>{stamp(item.at)}</time>
                    </td>
                    <td>{quantity(item.processes)}</td>
                    <td>{quantity(item.victims)}</td>
                    <td>{quantity(item.resources)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {events.controls}
        </section>
      )}
      {signals.partial && <ReadNote>{w.signalGaps}</ReadNote>}
    </>
  );
}
