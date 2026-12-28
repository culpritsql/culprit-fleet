import type { WindowTelemetry } from "../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { ArchiveRange } from "./navigation";

type Sample = WindowTelemetry["resources"][number]["samples"][number];
type Metric = "cpu_pct" | "memory_pct" | "data_io_pct" | "workers_pct" | "log_write_pct";
const percentFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function resourcePercent(value: number) {
  return value > 0 && value < 0.01 ? "<0.01%" : percentFormat.format(value) + "%";
}

export function resourceCeiling(peak: number) {
  if (peak === 0) return 1;
  return [0.01, 0.1, 1, 5, 10, 25, 50, 100].find((ceiling) => ceiling >= peak) ?? Math.ceil(peak);
}

/** A capture may overlap the selected window while some of its samples lie outside it. */
export function resourceSamples(telemetry: WindowTelemetry | null | undefined, range: ArchiveRange) {
  const start = Date.parse(range.from);
  const end = Date.parse(range.until);
  return (telemetry?.resources.flatMap((capture) => capture.samples) ?? [])
    .filter(({ at }) => Date.parse(at) >= start && Date.parse(at) < end)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function validResourcePercent(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= 0;
}

export function resourceSeries(samples: Sample[], key: Metric) {
  const values = samples.flatMap((sample, index) => {
    const value = sample[key];
    return validResourcePercent(value)
      ? [{ at: sample.at, ms: Date.parse(sample.at), index, value }]
      : [];
  });
  if (!values.length) return null;
  const runs: (typeof values)[] = [];
  let total = 0;
  let peak = 0;
  for (const point of values) {
    total += point.value;
    peak = Math.max(peak, point.value);
    const previous = runs.at(-1)?.at(-1);
    // Never draw through a sample that omitted this measurement.
    if (!previous || previous.index + 1 !== point.index) runs.push([]);
    runs.at(-1)!.push(point);
  }
  return { peak, avg: total / values.length, first: values[0], latest: values.at(-1)!, values, runs };
}

/** Counter deltas cannot be split across an arbitrary range boundary. */
export function waitIntervals(telemetry: WindowTelemetry | null | undefined, range: ArchiveRange) {
  const start = Date.parse(range.from);
  const end = Date.parse(range.until);
  return (telemetry?.wait_intervals ?? []).filter((interval) => {
    const from = Date.parse(interval.from);
    const until = Date.parse(interval.until);
    return from >= start && until <= end && from < until;
  });
}
