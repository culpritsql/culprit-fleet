import type { QueryTotals } from "../publishedPages";
import type { WindowTelemetry } from "../../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { ArchiveRange } from "../navigation";
import { engineResources } from "../engineResources";
import { resourceSamples, resourceSeries, waitIntervals } from "../resourceMeasurements";

const metrics = ["cpu_pct", "memory_pct", "data_io_pct", "log_write_pct", "workers_pct"] as const;
export type ResourceMetric = (typeof metrics)[number];
export type ResourceSeries = NonNullable<ReturnType<typeof resourceSeries>>;

interface WaitCategory {
  category: string;
  waitMs: number;
  counters?: { signalMs: number; tasks: number };
  names: Set<string>;
}

export function groupWaits(
  intervals: WindowTelemetry["wait_intervals"],
  query?: QueryTotals | null,
) {
  const groups = new Map<string, WaitCategory>();
  function accumulate(category: string, ms: number, name: string | null | undefined) {
    const row: WaitCategory = groups.get(category) ?? {
      category,
      waitMs: 0,
      names: new Set<string>(),
    };
    row.waitMs += ms;
    if (name) row.names.add(name);
    groups.set(category, row);
    return row;
  }

  for (const interval of intervals) {
    for (const wait of interval.waits) {
      const row = accumulate(wait.category, wait.wait_ms, wait.wait_type);
      const counters = (row.counters ??= { signalMs: 0, tasks: 0 });
      counters.signalMs += wait.signal_wait_ms;
      counters.tasks += wait.waiting_tasks;
    }
  }
  const database = groups.size > 0;
  if (!database && query) {
    for (const interval of query.intervals) {
      for (const wait of interval.waits ?? []) {
        accumulate(wait.class ?? "unclassified", wait.ms, wait.name);
      }
    }
  }
  const categories = [...groups.values()].sort((a, b) => b.waitMs - a.waitMs);
  const totalMs = categories.reduce((total, row) => total + row.waitMs, 0);
  return { categories, totalMs, database };
}

export type WaitSummary = ReturnType<typeof groupWaits>;

export function measurements(
  telemetry: WindowTelemetry | null | undefined,
  range: ArchiveRange,
  query?: QueryTotals | null,
) {
  const samples = resourceSamples(telemetry, range);
  const charts = metrics.flatMap((metric) => {
    const series = resourceSeries(samples, metric);
    return series ? [{ metric, series }] : [];
  });
  return {
    ...engineResources(telemetry),
    hasSamples: samples.length > 0,
    charts,
    waits: groupWaits(waitIntervals(telemetry, range), query),
  };
}
