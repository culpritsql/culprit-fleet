import type { WindowTelemetry } from "../../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { Workload } from "../archiveTypes";
import type { DatabaseOperations, QueryInterval, QueryTotals, SignalPage } from "../publishedPages";

export function signals({
  resources,
  wait_intervals,
  activity,
  deadlocks,
}: WindowTelemetry): SignalPage {
  // The graph and the native server reports are only present in the evidence read.
  const samples = resources.flatMap((capture) => capture.samples);
  const first = samples.at(0)?.at;
  const last = samples.at(-1)?.at;
  return {
    telemetry: { resources, wait_intervals, activity, deadlocks: [], replication: [] },
    deadlocks: deadlocks.flatMap((lock) =>
      lock.at
        ? [
            {
              at: lock.at,
              processes: lock.processes.length,
              victims: lock.processes.filter((process) => process.victim).length,
              resources: lock.resources.length,
            },
          ]
        : [],
    ),
    partial: false,
    wait_reset_unknown: false,
    coverage:
      first && last
        ? [
            {
              source: "resource-samples",
              family: "retained-samples",
              captures: resources.length,
              rows: samples.length,
              first,
              last,
              complete: resources.every((capture) => capture.read_complete),
            },
          ]
        : [],
  };
}

export function totals(
  workload: Workload | undefined,
  window: Pick<QueryInterval, "from" | "until">,
  cutoff: string,
): QueryTotals {
  const timeline = workload?.timeline;
  const intervals: QueryInterval[] = [];
  let latest_interval: QueryTotals["latest_interval"];
  if (timeline) {
    for (const [i, from] of timeline.starts.entries()) {
      const until = timeline.starts[i + 1] ?? timeline.end;
      const duration_ms = timeline.time_ms[i];
      const executions = timeline.executions[i];
      if (executions == null || duration_ms == null || Date.parse(until) > Date.parse(cutoff))
        continue;
      latest_interval = { from, until };
      if (
        Date.parse(from) < Date.parse(window.from) ||
        Date.parse(until) > Date.parse(window.until)
      )
        continue;
      intervals.push({
        from,
        until,
        runtime: { duration_ms, executions: Number(executions) },
        waits: null,
      });
    }
  }
  return { intervals, incomplete: false, latest_interval };
}

export function operations(telemetry: WindowTelemetry): DatabaseOperations | null {
  for (const { report } of telemetry.engine_reports ?? []) {
    if (report.engine !== "mssql" || report.report.kind !== "storage") continue;
    const files = report.report.body.file_summary;
    if (!files?.observed_at) continue;
    return {
      observed_at: files.observed_at,
      files: [],
      allocations: [
        {
          name: null,
          kind: "data",
          total_bytes: files.data_allocated_bytes,
          used_bytes: files.data_used_bytes,
          limit_bytes: null,
          growth_enabled: null,
        },
        {
          name: null,
          kind: "log",
          total_bytes: files.log_catalog_allocated_bytes,
          used_bytes: null,
          limit_bytes: null,
          growth_enabled: null,
        },
      ],
      log_usage_denied: false,
      queues: [],
      version_store: null,
    };
  }
  return null;
}
