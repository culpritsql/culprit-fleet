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
  signalMs: number;
  tasks: number;
  waitTypes: Set<string>;
}

function groupWaits(intervals: WindowTelemetry["wait_intervals"]) {
  const groups = new Map<string, WaitCategory>();
  for (const interval of intervals) {
    for (const wait of interval.waits) {
      let row = groups.get(wait.category);
      if (!row) {
        row = { category: wait.category, waitMs: 0, signalMs: 0, tasks: 0, waitTypes: new Set() };
        groups.set(wait.category, row);
      }
      row.waitMs += wait.wait_ms;
      row.signalMs += wait.signal_wait_ms;
      row.tasks += wait.waiting_tasks;
      if (wait.wait_type) row.waitTypes.add(wait.wait_type);
    }
  }
  const categories = [...groups.values()].sort((a, b) => b.waitMs - a.waitMs);
  const totalMs = categories.reduce((total, row) => total + row.waitMs, 0);
  return { categories, totalMs };
}

export type WaitSummary = ReturnType<typeof groupWaits>;

export function measurements(telemetry: WindowTelemetry | null | undefined, range: ArchiveRange) {
  const samples = resourceSamples(telemetry, range);
  const charts = metrics.flatMap((metric) => {
    const series = resourceSeries(samples, metric);
    return series ? [{ metric, series }] : [];
  });
  return {
    ...engineResources(telemetry),
    hasSamples: samples.length > 0,
    charts,
    waits: groupWaits(waitIntervals(telemetry, range)),
  };
}
