import type { ArchiveRange } from "./navigation";
import type { Period, TimelineProps } from "./timelineEvents";
import {
  resourceCeiling,
  resourceSamples,
  resourceSeries,
  waitIntervals,
} from "./resourceMeasurements";
import { hasBlocking, sessionObservation } from "./SessionActivity";
import { waitTone } from "./shared";

export type Bucket = Period & { ms: number; segments: { tone: string; ms: number }[] };

export const resourceMetrics = [
  { label: "CPU", tone: "cpu", key: "cpu_pct" },
  { label: "MEM", tone: "mem", key: "memory_pct" },
  { label: "I/O", tone: "io", key: "data_io_pct" },
] as const;

function sessionBars(activity: ReturnType<typeof sessionObservation>[]) {
  let peak = 0;
  const bars = activity.flatMap((sample) => {
    const { ms, point } = sample;
    const count = Math.max(
      point.active_sessions,
      point.blocked_sessions,
      point.waiting_on_lock_sessions,
    );
    const blocked = hasBlocking(sample);
    if (!count && !blocked) return [];
    peak = Math.max(peak, count);
    return [{ ms, count, blocked }];
  });
  return { bars, peak };
}

export function telemetryLanes(report: TimelineProps["windowReport"], range: ArchiveRange) {
  const samples = resourceSamples(report?.telemetry, range);
  const series = resourceMetrics.flatMap(({ key, label, tone }) => {
    const stats = resourceSeries(samples, key);
    return stats ? [{ stats, label, tone }] : [];
  });
  const ceiling = resourceCeiling(Math.max(0, ...series.map(({ stats }) => stats.peak)));
  const start = Date.parse(range.from);
  const end = Date.parse(range.until);
  // Do not attribute a whole native counter interval to a small overlap.
  const inside = (bucket: Bucket) =>
    bucket.from >= start &&
    bucket.until <= end &&
    bucket.from < bucket.until &&
    bucket.ms > 0 &&
    Number.isFinite(bucket.ms);
  const waits = waitIntervals(report?.telemetry, range)
    .map((interval) => {
      const segments = interval.waits
        .filter((entry) => entry.wait_ms > 0)
        .map((entry) => ({
          tone: waitTone(entry.category),
          ms: entry.wait_ms,
        }));
      return {
        from: Date.parse(interval.from),
        until: Date.parse(interval.until),
        ms: segments.reduce((sum, entry) => sum + entry.ms, 0),
        segments,
      };
    })
    .filter(inside);
  const workload = report?.workload;
  const timeline =
    workload?.kind === "evaluated" && workload.analysis.sections.length === 1
      ? workload.analysis.sections[0].analysis.workload?.timeline
      : null;
  const execution =
    timeline?.starts
      .flatMap((from, index) => {
        const ms = timeline.time_ms[index];
        return ms == null
          ? []
          : [
              {
                from: Date.parse(from),
                until: Date.parse(timeline.starts[index + 1] ?? timeline.end),
                ms,
                segments: [{ tone: "cpu", ms }],
              },
            ];
      })
      .filter(inside) ?? [];
  const activity = (report?.telemetry?.activity ?? [])
    .map(sessionObservation)
    .filter((sample) => sample.ms >= start && sample.ms < end)
    .sort((a, b) => a.ms - b.ms);
  return {
    samples: samples.map((sample) => ({ ms: Date.parse(sample.at), sample })),
    series,
    ceiling,
    waits,
    execution,
    activity,
    sessions: sessionBars(activity),
  };
}

export type Lanes = ReturnType<typeof telemetryLanes>;

// Both sequences are ordered by their own sample clock. A long range can have
// thousands of samples, so a pointer move should only inspect its neighbors.
export function nearestSample<T extends { ms: number }>(
  samples: T[],
  at: number,
  tolerance: number,
) {
  let left = 0;
  let right = samples.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (samples[mid].ms < at) left = mid + 1;
    else right = mid;
  }
  const before = samples[left - 1];
  const after = samples[left];
  const closest = before && (!after || at - before.ms < after.ms - at) ? before : after;
  return closest && Math.abs(closest.ms - at) <= tolerance ? closest : null;
}
