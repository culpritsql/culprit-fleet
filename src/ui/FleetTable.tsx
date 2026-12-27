import { ArrowRight, ChevronLeft, ChevronRight, FolderGit2 } from "lucide-react";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { WarehouseFleetCursor } from "../../vendor/culprit/app/src/gen/WarehouseFleetCursor";
import type { WarehouseConnectionRef, PublishedResourceSelector } from "./api";
import { EngineBadge } from "./EngineBadge";
import { groupRows, type FleetChange, type FleetSelection } from "./fleetSelection";
import { evaluated, missingChecks, UnknownCount } from "./fleetCoverage";
import { FleetCharts, telemetryColumns, trendLabel, type TelemetryColumns } from "./FleetCharts";
import { investigationUrl, spaClick } from "./navigation";
import { relativeAge, stamp } from "./shared";
import { w } from "./i18n";

export function FleetTable({
  rows,
  showEngine,
  commonGaps,
  groupByPool,
  connection,
  canInspect,
  asOf,
}: {
  rows: WarehouseFleetRow[];
  showEngine: boolean;
  commonGaps: boolean;
  groupByPool: boolean;
  connection: WarehouseConnectionRef;
  canInspect: (resource: PublishedResourceSelector) => boolean;
  asOf: string;
}) {
  const telemetry = telemetryColumns(rows);
  const groupedRows = groupRows(rows, groupByPool, w.fleetUngrouped);
  return (
    <>
      <div className="table-scroll">
        <table className="fleet-table" aria-label={w.table}>
          <thead>
            <tr>
              <th scope="col">{w.database}</th>
              {showEngine && <th scope="col">{w.engine}</th>}
              <th scope="col">{w.incidents}</th>
              <th scope="col">{w.findings}</th>
              <th scope="col">{w.observed}</th>
              {(telemetry.trend || telemetry.waits) && <th scope="col">{trendLabel(telemetry)}</th>}
              {telemetry.usage.length > 0 && <th scope="col">{w.fleetPressure}</th>}
            </tr>
          </thead>
          <tbody>
            {groupedRows.map((group) => (
              <GroupRows
                key={group.key}
                label={group.label}
                rows={group.rows}
                columns={{ engine: showEngine, commonGaps, telemetry }}
                connection={connection}
                canInspect={canInspect}
                asOf={asOf}
              />
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <div className="notice">{w.noRows}</div>}
    </>
  );
}

export function FleetPaging({
  next,
  cursors,
  refreshing,
  shown,
  change,
}: {
  next: WarehouseFleetCursor | null;
  cursors: FleetSelection["cursors"];
  refreshing: boolean;
  shown: number;
  change: FleetChange;
}) {
  if (!next && cursors.length === 1) return null;
  return (
    <footer className="table-foot">
      <span>
        {w.pages} {cursors.length} · {shown} {w.shown.toLowerCase()}
      </span>
      <div>
        <button
          type="button"
          className="button"
          disabled={refreshing || cursors.length === 1}
          onClick={() => change({ cursors: cursors.slice(0, -1) })}
        >
          <ChevronLeft size={14} />
          {w.prev}
        </button>
        <button
          type="button"
          className="button"
          disabled={refreshing || !next}
          onClick={() => {
            if (next) change({ cursors: [...cursors, next] });
          }}
        >
          {w.next}
          <ChevronRight size={14} />
        </button>
      </div>
    </footer>
  );
}

function LastCollection({
  row,
  asOf,
  commonGaps,
}: {
  row: WarehouseFleetRow;
  asOf: string;
  commonGaps: boolean;
}) {
  const until = row.latest_collected_until;
  const timestamp = Date.parse(until);
  const known = Number.isFinite(timestamp);
  const state = row.freshness;
  const comparable =
    state !== "clock-boundary" && state !== "unknown-clock" && timestamp <= Date.parse(asOf);
  const age = comparable ? relativeAge(until, asOf) : "";
  const stateLabel = state !== "partial" && state !== "observed" ? w.states[state] : null;
  return (
    <td className="fleet-collected" data-label={w.observed}>
      {known && (
        <time dateTime={until} title={stamp(until)}>
          {age || stamp(until)}
        </time>
      )}
      {stateLabel && <small data-freshness={state}>{stateLabel}</small>}
      {!known && state !== "unknown-clock" && <small>{w.states["unknown-clock"]}</small>}
      {missingChecks(row) && !commonGaps && <small>{w.analysisGaps}</small>}
    </td>
  );
}

function Count({ value, covered, tone }: { value: number; covered: boolean; tone: "danger" | "warn" }) {
  if (value) return <span className={"count-pill pill-" + tone}>{value}</span>;
  return <span className="zero-count">{covered ? 0 : <UnknownCount />}</span>;
}

function GroupRows({
  label,
  rows,
  columns,
  connection,
  canInspect,
  asOf,
}: {
  label: string | null;
  rows: WarehouseFleetRow[];
  columns: { engine: boolean; commonGaps: boolean; telemetry: TelemetryColumns };
  connection: WarehouseConnectionRef;
  canInspect: (resource: PublishedResourceSelector) => boolean;
  asOf: string;
}) {
  return (
    <>
      {label && (
        <tr className="group-header-row">
          <td colSpan={4 + Number(columns.engine) + columns.telemetry.count}>
            <FolderGit2 size={13} />
            <strong>{label}</strong>
            <small>{rows.length}</small>
          </td>
        </tr>
      )}
      {rows.map((row) => {
        const href = investigationUrl(
          connection,
          row.selector,
          row.latest_observed_until ?? row.latest_collected_until,
        );
        const envLabel = row.environment ?? row.connection_alias;
        return (
          <tr key={row.resource_id} className={row.active_incidents > 0 ? "row-attention" : undefined}>
            <td className="fleet-identity">
              <div className="db-cell">
                {canInspect(row.selector) ? (
                  <a className="db-link" href={href} onClick={spaClick}>
                    {row.database_name}
                    <ArrowRight size={13} />
                  </a>
                ) : (
                  <strong>{row.database_name}</strong>
                )}
                {(envLabel || (row.shared_group && !label)) && (
                  <div className="db-meta">
                    {envLabel && <span className="env-label">{envLabel}</span>}
                    {row.shared_group && !label && (
                      <span className="pool-pill" title={row.shared_group.member_kind}>
                        {row.shared_group.label}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </td>
            {columns.engine && (
              <td className="fleet-engine" data-label={w.engine}>
                <EngineBadge engine={row.engine} />
              </td>
            )}
            <td className="fleet-count" data-label={w.incidents}>
              <Count value={row.active_incidents} tone="danger" covered={evaluated(row, "incidents")} />
              {row.uncertain_incidents > 0 && (
                <small>
                  {w.regionUncertain}&nbsp;{row.uncertain_incidents}
                </small>
              )}
            </td>
            <td className="fleet-count" data-label={w.findings}>
              <Count value={row.high_findings} tone="warn" covered={evaluated(row, "findings")} />
              {row.recent_regressions > 0 && (
                <small>
                  {w.regionRecentRegressions}&nbsp;{row.recent_regressions}
                </small>
              )}
            </td>
            <LastCollection row={row} asOf={asOf} commonGaps={columns.commonGaps} />
            <FleetCharts columns={columns.telemetry} telemetry={row.telemetry} asOf={asOf} />
          </tr>
        );
      })}
    </>
  );
}
