import type { DerivedOutputCoverageSet } from "../../vendor/culprit/app/src/gen/DerivedOutputCoverageSet";
import type { WarehouseFleetReport } from "../../vendor/culprit/app/src/gen/WarehouseFleetReport";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { DirectoryRow } from "./fleetOverview";
import { incompleteDiscovery } from "./fleetPages";
import { w } from "./i18n";

type Output = keyof DerivedOutputCoverageSet;
type Metric = keyof WarehouseFleetReport["summary"];

// Partial can describe an unrelated output. A retained positive is useful even
// when the collector could not establish the absence of other results.
export function evaluated(row: DirectoryRow, output: Output) {
  if (output === "incidents" && row.episodesComplete !== undefined) return row.episodesComplete;
  if (
    (row.freshness !== "observed" && row.freshness !== "partial") ||
    !row.input_read_complete ||
    row.output_coverage?.[output]?.state !== "evaluated"
  )
    return false;
  switch (output) {
    case "incidents":
      return !row.left_out?.incidents;
    case "findings":
      return !Object.values(row.left_out?.findings ?? {}).some((count) => count > 0);
    case "changes":
      return true;
  }
}

export function missingChecks(row: WarehouseFleetRow) {
  // Other freshness states have a more specific label, e.g. stale or no diagnosis.
  return (
    row.freshness === "partial" ||
    (row.freshness === "observed" &&
      (!evaluated(row, "incidents") || !evaluated(row, "findings") || !evaluated(row, "changes")))
  );
}

// A row can need review without a confirmed incident. The per-archive
// filter and regional triage must agree without turning unknown into zero.
export function needsReview(row: WarehouseFleetRow) {
  return row.needs_attention || row.freshness !== "observed" || missingChecks(row);
}

function establishesZero(report: WarehouseFleetReport, metric: Metric) {
  if (incompleteDiscovery(report) || report.next || report.request.after) return false;
  if (metric === "evaluated_resources") return true;
  // A published summary precedes filtering. Don't infer coverage for rows
  // outside this page or for a collector target that could not be reached.
  if (
    !report.rows.length ||
    report.rows.length !== report.summary.evaluated_resources ||
    report.collector_targets?.some((target) => target.connection_outcome !== "success")
  )
    return false;
  switch (metric) {
    case "active_incidents":
      return report.rows.every((row) => evaluated(row, "incidents") && !row.uncertain_incidents);
    case "high_finding_resources":
      return report.rows.every((row) => evaluated(row, "findings"));
    case "regression_resources":
      return report.rows.every((row) => evaluated(row, "changes"));
    case "attention_resources":
    case "stale_or_partial_resources":
      return report.rows.every((row) => row.freshness === "observed" && !missingChecks(row));
  }
}

export function summaryCount(
  reports: WarehouseFleetReport[],
  metric: Metric,
  expected = reports.length,
) {
  const count = reports.reduce((sum, report) => sum + report.summary[metric], 0);
  if (count > 0) return count;
  return reports.length > 0 &&
    reports.length === expected &&
    reports.every((report) => establishesZero(report, metric))
    ? 0
    : null;
}

export function UnknownCount() {
  return (
    <span role="img" aria-label={w.fleetUnknown} title={w.fleetUnknown}>
      —
    </span>
  );
}
