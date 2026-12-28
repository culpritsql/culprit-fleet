import type { WarehouseFleetReport } from "../../vendor/culprit/packages/culprit-archive-client/src";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { Overview } from "./api";
import { sameDatabase } from "./archiveAccess";

// Output coverage describes the latest diagnosis, which may have assessed
// something entirely different. The page-wide episode read owns its own zero.
export type DirectoryRow = WarehouseFleetRow & { episodesComplete?: boolean };
type Reading = Overview["data"][number];

function currentReading(row: WarehouseFleetRow, data: Reading[]) {
  const matches = data.filter(
    (item) => item.resource_id === row.resource_id && sameDatabase(item.selector, row.selector),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function applyEpisodes(
  row: WarehouseFleetRow,
  counts: Reading["episodes"] | undefined,
): DirectoryRow {
  if (!counts) return { ...row, episodesComplete: false };
  return {
    ...row,
    active_incidents: counts.active,
    uncertain_incidents: counts.uncertain,
    episodesComplete: counts.complete,
    needs_attention:
      counts.active > 0 ||
      counts.uncertain > 0 ||
      row.high_findings > 0 ||
      row.recent_regressions > 0 ||
      row.freshness !== "observed",
  };
}

// Apply one immutable snapshot before filtering or sorting. Counts may outlive
// recent telemetry, and a sample timestamp cannot serve as an incident cutoff.
export function fleetOverview(report: WarehouseFleetReport, data: Reading[]): WarehouseFleetReport {
  const asOf = Date.parse(report.request.as_of);
  const oldest = asOf - report.request.max_age_seconds * 1000;
  const summary = { ...report.summary };
  const rows = report.rows.map((row) => {
    const reading = currentReading(row, data);
    const next = applyEpisodes(row, reading?.episodes);
    summary.active_incidents += next.active_incidents - row.active_incidents;
    summary.attention_resources += Number(next.needs_attention) - Number(row.needs_attention);
    if (!reading?.at || !reading.telemetry) return next;
    const at = Date.parse(reading.at);
    if (!(at >= oldest && at <= asOf)) return next;
    return { ...next, telemetry: { ...reading.telemetry, measuredAt: reading.at } };
  });
  if (report.request.sort === "attention") {
    // Stable ties retain the warehouse order for all other ranking criteria.
    rows.sort(
      (a, b) =>
        Number(b.needs_attention) - Number(a.needs_attention) ||
        b.active_incidents - a.active_incidents ||
        b.high_findings - a.high_findings ||
        b.uncertain_incidents - a.uncertain_incidents,
    );
  }
  return { ...report, rows, summary };
}
