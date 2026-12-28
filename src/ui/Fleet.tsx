import { useEffect, useMemo } from "react";
import { ChevronRight, RefreshCw, ServerCrash } from "lucide-react";
import type { WarehouseFleetReport } from "../../vendor/culprit/app/src/gen/WarehouseFleetReport";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import { archiveKey, type WarehouseConnectionRef, type PublishedResourceSelector } from "./api";
import { EngineBadge } from "./EngineBadge";
import { FleetControls } from "./FleetControls";
import { FleetTable, FleetPaging } from "./FleetTable";
import { missingChecks } from "./fleetCoverage";
import { useFleetReport, incompleteDiscovery, type FleetPages } from "./fleetPages";
import { fleetRequest } from "./fleetRequest";
import {
  type FleetSelection,
  type FleetChange,
  currentSelection,
  updateSelection,
  commonEngine,
  selectedRows,
  warehouseSelection,
} from "./fleetSelection";
import { StateMessage, humanizeGap, stamp } from "./shared";
import { useLocale, w } from "./i18n";
import "./fleet-overview.css";

export function Fleet({
  connection,
  pages,
  selection,
  onSelection,
  canInspect,
  onRowsLoaded,
}: {
  connection: WarehouseConnectionRef;
  pages: FleetPages;
  selection: FleetSelection | null;
  onSelection: (selection: FleetSelection) => void;
  canInspect: (resource: PublishedResourceSelector) => boolean;
  onRowsLoaded?: (rows: WarehouseFleetRow[]) => void;
}) {
  useLocale();
  const selected = currentSelection(selection, archiveKey(connection), pages.generation);
  const change: FleetChange = (patch) => onSelection(updateSelection(selected, patch));
  const { sort: backendSort, after } = warehouseSelection(selected);
  // A database can need attention because of an earlier open episode. ADX
  // must return the entire cursor page before that filter is applied.
  const attention = selected.attention && !pages.projects(connection);
  const request = useMemo(
    () =>
      fleetRequest(pages.first.as_of, pages.first.page_rows, attention, after, {
        sort: backendSort,
      }),
    [pages.first, attention, after, backendSort],
  );
  const data = useFleetReport(pages, connection, request);
  const report = data.status === "ready" ? data.value : null;

  useEffect(() => {
    if (report?.rows && onRowsLoaded) onRowsLoaded(report.rows);
  }, [report, onRowsLoaded]);
  const rows = selectedRows(report?.rows ?? [], selected);
  const engine = commonEngine(rows);
  const commonGaps = rows.length > 0 && rows.every(missingChecks);
  const effectiveAsOf = report?.request.as_of ?? request.as_of;

  return (
    <div className="fleet-overview">
      <header className="page-head">
        <div>
          <h1>{w.overview}</h1>
          <p>
            {w.asof} <time dateTime={effectiveAsOf}>{stamp(effectiveAsOf)}</time>
          </p>
          {report && <DiscoveryNotice report={report} />}
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="button"
            aria-busy={data.status === "loading" || data.refreshing}
            onClick={pages.refresh}
          >
            <RefreshCw size={15} className={data.refreshing ? "spin" : undefined} />
            {w.refresh}
          </button>
        </div>
      </header>
      <section className={`panel fleet-panel ${data.refreshing ? "is-refreshing" : ""}`}>
        <FleetControls
          rows={report?.rows}
          visible={rows}
          engine={engine}
          commonGaps={commonGaps}
          selected={selected}
          change={change}
        />
        {report ? (
          <>
            <FleetTable
              rows={rows}
              showEngine={!engine && rows.length > 0}
              commonGaps={commonGaps}
              groupByPool={selected.groupByPool}
              connection={connection}
              canInspect={canInspect}
              asOf={effectiveAsOf}
            />
            <FleetPaging
              cursors={selected.cursors}
              next={report.next}
              change={change}
              refreshing={!!data.refreshing}
              shown={rows.length}
            />
          </>
        ) : (
          <StateMessage view="fleet" error={data.status === "error" ? data.message : undefined} />
        )}
      </section>
      {report && <CollectorAlerts report={report} />}
    </div>
  );
}

function DiscoveryNotice({ report }: { report: WarehouseFleetReport }) {
  if (!incompleteDiscovery(report)) return null;
  const gaps = [...new Set(report.gaps.map((gap) => humanizeGap(gap.kind)))];
  if (!gaps.length) return <p className="fleet-discovery">{w.incompleteRead}</p>;
  return (
    <details className="fleet-discovery">
      <summary>
        {w.incompleteRead}
        <ChevronRight size={13} />
      </summary>
      <ul>
        {gaps.map((gap) => (
          <li key={gap}>{gap}</li>
        ))}
      </ul>
    </details>
  );
}

function CollectorAlerts({ report }: { report: WarehouseFleetReport }) {
  const collectorTargets =
    report.collector_targets?.filter((target) => target.connection_outcome !== "success") ?? [];
  if (!collectorTargets.length) return null;
  return (
    <section className="panel collector-targets-panel">
      <div className="panel-head">
        <div className="panel-head-copy">
          <h2 className="icon-heading">
            <ServerCrash size={18} />
            {w.collectorTargets}
          </h2>
        </div>
        <span className="count-pill pill-danger">{collectorTargets.length}</span>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">{w.fleetTarget}</th>
              <th scope="col">{w.engine}</th>
              <th scope="col">{w.fleetOutcome}</th>
              <th scope="col">{w.fleetDetail}</th>
              <th scope="col">{w.fleetAttempted}</th>
            </tr>
          </thead>
          <tbody>
            {collectorTargets.map((target) => (
              <tr key={target.connection_id}>
                <td>
                  <strong>{target.connection_name}</strong>
                  <small>{target.connection_id.slice(0, 12)}</small>
                </td>
                <td>
                  <EngineBadge engine={target.engine} />
                </td>
                <td>
                  <span
                    className={target.connection_outcome === "failure" ? "status danger" : "status"}
                  >
                    {target.connection_outcome}
                  </span>
                </td>
                <td>
                  {target.original_stop ??
                    target.original_status ??
                    (target.connection_outcome === "failure"
                      ? w.regionTargetFailure
                      : w.fleetUnknown)}
                </td>
                <td className="timestamp">{stamp(target.finished_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
