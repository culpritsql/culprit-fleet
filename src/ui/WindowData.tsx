import { SignalSummary, VerifiedDetails } from "./PublishedSignals";
import { WindowNotes } from "./ReportState";
import type { IncidentReadReport, WindowOriginal } from "./archiveTypes";
import { Database } from "lucide-react";
import { useTablePage } from "./TablePage";
import type { useWindowPage, InvestigationScope } from "./investigationReads";
import { ResourcesView } from "./ResourcesView";
import { StateMessage, stamp } from "./shared";
import { RankedWorkload, Workload } from "./Workload";
import { w } from "./i18n";

export function Coverage({
  originals,
  range,
}: {
  originals: WindowOriginal[];
  range: Pick<IncidentReadReport, "from" | "until">;
}) {
  const startMs = Date.parse(range.from);
  const endMs = Date.parse(range.until);
  const spanMs = Math.max(endMs - startMs, 1);
  const page = useTablePage(originals, 12);
  return (
    <section className="panel">
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2 className="icon-heading">
            <Database size={18} />
            {w.nativeCoverage}
          </h2>
          <small>{w.coverageExplanation}</small>
        </div>
      </header>
      {originals.length ? (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{w.dataset}</th>
                <th>{w.clock}</th>
                <th>{w.resourceWindow}</th>
                <th>{w.first}</th>
                <th>{w.last}</th>
                <th>{w.resourceManifest}</th>
                <th>{w.readStatus}</th>
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row, i) => {
                const source =
                  typeof row.collection === "string" ? row.collection : row.collection.snapshot;
                const label = typeof source === "string" ? source : Object.values(source)[0];
                const clock = row.native_clock;
                const first = clock.kind === "unknown" ? NaN : Date.parse(clock.from);
                const last = clock.kind === "unknown" ? NaN : Date.parse(clock.until);
                const from = Math.max(startMs, first);
                const until = Math.min(endMs, last);
                const inWindow = from <= until;
                const leftPct = ((from - startMs) / spanMs) * 100;
                const widthPct = ((until - from) / spanMs) * 100;
                return (
                  <tr key={i}>
                    <td>
                      <code>{label}</code>
                    </td>
                    <td>
                      <span className="case-meta-pill">{row.native_clock.kind}</span>
                    </td>
                    <td>
                      <div className="coverage-gantt-track" aria-hidden="true">
                        {inWindow && (
                          <i
                            style={{
                              left: `${leftPct}%`,
                              width: widthPct === 0 ? "2px" : `${widthPct}%`,
                              transform: widthPct === 0 ? "translateX(-1px)" : undefined,
                            }}
                          />
                        )}
                      </div>
                    </td>
                    <td>{row.native_clock.kind === "unknown" ? "—" : stamp(row.native_clock.from)}</td>
                    <td>{row.native_clock.kind === "unknown" ? "—" : stamp(row.native_clock.until)}</td>
                    <td>
                      <code className="sha-pill">{row.original.manifest_sha256.slice(0, 10)}</code>
                    </td>
                    <td>
                      <span className={row.read_complete ? "status observed" : "status partial"}>
                        <i />
                        {row.read_complete ? w.complete : w.states.partial}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="notice">{w.noOriginals}</p>
      )}
      {page.controls}
    </section>
  );
}

export function WindowData({
  connection,
  resource,
  windows,
  report,
  view,
  result,
}: InvestigationScope & {
  report: Pick<IncidentReadReport, "from" | "until" | "recorded_before">;
  view: "workload" | "resources";
  result: ReturnType<typeof useWindowPage>;
}) {
  if (result.status !== "ready")
    return (
      <StateMessage
        view={view}
        retry={result.retry}
        error={result.status === "error" ? result.message : undefined}
      />
    );
  const data = result.value;
  if ("published_view" in data) {
    if (data.published_view === "workload" && view === "workload") {
      return <RankedWorkload rankings={data.data} scope={{ connection, resource }} range={report} />;
    }
    if (data.published_view !== "signals" || view !== "resources")
      return <StateMessage error={w.error} />;
    const signals = data.data;
    const activity = signals.coverage.filter((row) => row.family === "activity");
    const summary = {
      telemetry: signals.telemetry,
      discovery_complete: activity.length ? activity.every((row) => row.complete) : !signals.partial,
    };
    return (
      <>
        <ResourcesView
          scope={{ connection, resource }}
          data={summary}
          range={report}
          showEmpty={!signals.deadlocks.length && !signals.partial}
        />
        <SignalSummary signals={signals} />
        <VerifiedDetails windows={windows} range={report} view="resources">
          {(verified) => (
            <>
              <ResourcesView
                scope={{ connection, resource }}
                data={verified}
                range={report}
                showEmpty={verified.discovery_complete}
              />
              <WindowNotes data={verified} />
            </>
          )}
        </VerifiedDetails>
      </>
    );
  }
  return (
    <>
      {view === "workload" ? (
        <Workload
          workload={data.workload}
          partial={!data.discovery_complete}
          range={report}
          scope={{ connection, resource }}
        />
      ) : (
        <ResourcesView
          scope={{ connection, resource }}
          data={data}
          range={report}
          showEmpty={data.discovery_complete}
        />
      )}
      <WindowNotes data={data} includeWorkload={view === "workload"} />
    </>
  );
}
