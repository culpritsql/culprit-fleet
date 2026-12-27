import {
  percent,
  position,
  stampMs,
  timelineEvents,
  eventTime,
  type TimelineProps,
  type TimelineEvent,
  type Period,
} from "./timelineEvents";
import { TimelineMarkers } from "./TimelineMarkers";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, ChevronDown, ChevronUp, Cpu, Layers, Users, ZoomIn } from "lucide-react";
import { navigate, rangeUrl, spaClick, type ArchiveRange } from "./navigation";
import { AxisTimes, hasBlocking, sessionObservation } from "./SessionActivity";
import {
  resourceCeiling,
  resourcePercent,
  resourceSamples,
  resourceSeries,
  waitIntervals,
} from "./resourceMeasurements";
import { quantity, shortTime, stamp, waitTone } from "./shared";
import { w } from "./i18n";
import "./mission-timeline.css";

type Bucket = Period & { ms: number; segments: { tone: string; ms: number }[] };
type Brush = [number, number];

const GRID = [25, 50, 75];
const MIN_ZOOM_MS = 60_000;
const MIN_DRAG_PX = 8;
const SAMPLE_HIT_PX = 8;
const duration = (range: Period) => range.until - range.from;

function telemetryLanes(report: TimelineProps["windowReport"], range: ArchiveRange) {
  const samples = resourceSamples(report?.telemetry, range);
  const series = [
    { label: "CPU", tone: "cpu", stats: resourceSeries(samples, "cpu_pct") },
    { label: "MEM", tone: "mem", stats: resourceSeries(samples, "memory_pct") },
    { label: "I/O", tone: "io", stats: resourceSeries(samples, "data_io_pct") },
  ].flatMap(({ stats, label, tone }) => (stats ? [{ stats, label, tone }] : []));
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
    .filter((sample) => sample.ms >= start && sample.ms < end);
  return { samples, series, ceiling, waits, execution, activity };
}

type Lanes = ReturnType<typeof telemetryLanes>;

function ActivityLane({
  observations,
  range,
  cursor,
}: {
  observations: Lanes["activity"];
  range: Period;
  cursor: ReactNode;
}) {
  const peak = observations.reduce(
    (value, { point }) =>
      Math.max(value, point.active_sessions, point.blocked_sessions, point.waiting_on_lock_sessions),
    0,
  );
  if (!peak && !observations.some(hasBlocking)) return null;
  return (
    <div className="corr-row">
      <div className="corr-label">
        <span className="corr-label-main">
          <Users size={13} />
          {w.sessionActivity}
        </span>
        <small>
          {w.activityPeak} {quantity(peak)}
        </small>
      </div>
      <div className="corr-track corr-sessions">
        {observations.map((sample, index) => {
          const { ms, point } = sample;
          const count = Math.max(
            point.active_sessions,
            point.blocked_sessions,
            point.waiting_on_lock_sessions,
          );
          if (!count && !hasBlocking(sample)) return null;
          return (
            <i
              key={index}
              className={hasBlocking(sample) ? "blocked" : ""}
              style={{ left: percent(position(range, ms)), height: percent(count / Math.max(peak, 1)) }}
            />
          );
        })}
        {cursor}
      </div>
    </div>
  );
}

function Curves({ lanes, range }: { lanes: Lanes; range: Period }) {
  const x = (ms: number) => 1000 * position(range, ms);
  const y = (value: number) => 52 - (value / lanes.ceiling) * 48;
  return (
    <svg viewBox="0 0 1000 56" preserveAspectRatio="none" className="corr-svg" aria-hidden="true">
      <line x1="0" x2="1000" y1="28" y2="28" className="lane-mid-line" />
      {lanes.series.map(({ tone, stats }) => (
        <g key={tone} className={"series-" + tone}>
          {stats.runs.map((run, index) =>
            run.length === 1 ? (
              <circle key={index} cx={x(run[0].ms)} cy={y(run[0].value)} r="2" />
            ) : (
              <polyline
                key={index}
                points={run.map((point) => x(point.ms) + "," + y(point.value)).join(" ")}
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            ),
          )}
        </g>
      ))}
    </svg>
  );
}

function CumulativeTime({
  buckets,
  range,
  title,
  cursor,
}: {
  buckets: Bucket[];
  range: Period;
  title: string;
  cursor: ReactNode;
}) {
  if (!buckets.length) return null;
  const peak = buckets.reduce((max, bucket) => Math.max(max, bucket.ms), 0);
  return (
    <div className="corr-row">
      <div className="corr-label">
        <span className="corr-label-main">
          <Activity size={13} />
          {title}
        </span>
        <small>0 – {quantity(peak)} ms</small>
      </div>
      <div className="corr-track corr-track-bars">
        {buckets.map((bucket, index) => (
          <div
            key={index}
            className="corr-bar-col"
            style={{
              left: percent(position(range, bucket.from)),
              width: percent(duration(bucket) / duration(range)),
              height: percent(bucket.ms / peak),
            }}
            title={
              stampMs(bucket.from) + " – " + stampMs(bucket.until) + " · " + quantity(bucket.ms) + " ms"
            }
          >
            {bucket.segments.map((seg, i) => (
              <span key={i} className={"corr-seg seg-" + seg.tone} style={{ flex: seg.ms }} />
            ))}
          </div>
        ))}
        {cursor}
      </div>
    </div>
  );
}

type Hover = { ratio: number; width: number; offset: number };

function HoverDetails({
  lanes,
  events,
  hover,
  range,
}: {
  lanes: Lanes;
  events: TimelineEvent[];
  hover: Hover;
  range: Period;
}) {
  const ms = range.from + hover.ratio * duration(range);
  const tolerance = (duration(range) * SAMPLE_HIT_PX) / hover.width;
  const containing = (interval: Period) => interval.from <= ms && ms < interval.until;
  const wait = lanes.waits.find(containing);
  const execution = lanes.execution.find(containing);
  const matching = events.filter((item) => Math.abs(item.at - ms) <= tolerance || containing(item));
  const activity = lanes.activity.reduce<(typeof lanes.activity)[number] | null>((best, sample) => {
    const distance = Math.abs(sample.ms - ms);
    return distance <= tolerance && (!best || distance < Math.abs(best.ms - ms)) ? sample : best;
  }, null);
  const nearest = lanes.samples.reduce<(typeof lanes.samples)[number] | null>((best, sample) => {
    const distance = Math.abs(Date.parse(sample.at) - ms);
    if (distance > tolerance || (best && Math.abs(Date.parse(best.at) - ms) < distance)) return best;
    return sample;
  }, null);
  const values =
    nearest &&
    [
      ["CPU", nearest.cpu_pct],
      ["MEM", nearest.memory_pct],
      ["I/O", nearest.data_io_pct],
    ].flatMap(([label, value]) =>
      typeof value === "number" && Number.isFinite(value) ? [label + " " + resourcePercent(value)] : [],
    );
  return (
    <div className="corr-floating-tooltip panel" style={{ left: hover.offset }}>
      <strong>{nearest && values?.length ? stamp(nearest.at) : stampMs(ms)}</strong>
      {values && (
        <div className="corr-tooltip-metrics">
          {values.map((text) => (
            <span key={text}>{text}</span>
          ))}
        </div>
      )}
      {wait && (
        <div>
          {w.timelineWait} {quantity(wait.ms)} ms
        </div>
      )}
      {execution && (
        <div>
          {w.timelineExecution} {quantity(execution.ms)} ms
        </div>
      )}
      {activity &&
        (activity.complete || activity.point.active_sessions > 0 || hasBlocking(activity)) && (
          <div className="corr-tooltip-session">
            <small>{stampMs(activity.ms)}</small>
            {(activity.complete || activity.point.active_sessions > 0) && (
              <span>
                {w.activityActive} {activity.point.active_sessions}
              </span>
            )}
            {(activity.complete || activity.point.blocked_sessions > 0) && (
              <span>
                {w.activityBlocked} {activity.point.blocked_sessions}
              </span>
            )}
            {activity.point.waiting_on_lock_sessions > 0 && (
              <span>
                {w.activityLockWait} {activity.point.waiting_on_lock_sessions}
              </span>
            )}
          </div>
        )}
      {matching.slice(0, 3).map((event) => (
        <div key={event.id} className="corr-tooltip-event">
          {event.label}
          <small>{eventTime(event)}</small>
        </div>
      ))}
      {matching.length > 3 && <small>+{matching.length - 3}</small>}
    </div>
  );
}

function focusAt(clientX: number, container: HTMLElement): Hover | null {
  const rect = container.querySelector(".corr-track")?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || clientX < rect.left || clientX > rect.right) return null;
  const bounds = container.getBoundingClientRect();
  const margin = Math.min(163, bounds.width / 2);
  return {
    ratio: (clientX - rect.left) / rect.width,
    width: rect.width,
    offset: Math.min(bounds.width - margin, Math.max(margin, clientX - bounds.left)),
  };
}

export function MissionTimeline(props: TimelineProps) {
  const { range, windowReport } = props;
  const [collapsed, setCollapsed] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const [brush, setBrush] = useState<Brush | null>(null);
  const start = useRef<number | null>(null);
  const bounds = { from: Date.parse(range.from), until: Date.parse(range.until) };
  const span = duration(bounds);
  const lanes = useMemo(
    () => telemetryLanes(windowReport, range),
    [windowReport, range.from, range.until],
  );
  const events = useMemo(
    () => timelineEvents(props, bounds),
    [
      props.advisors,
      props.incidentReport,
      props.publishedDeadlocks,
      windowReport,
      bounds.from,
      bounds.until,
    ],
  );
  const tracks = [lanes.series, lanes.waits, lanes.execution, events].filter((lane) => lane.length);
  const hasActivity = lanes.activity.some(
    (sample) => sample.point.active_sessions > 0 || hasBlocking(sample),
  );
  if (!Number.isFinite(span) || span <= 0 || (!tracks.length && !hasActivity)) return null;
  const zoom = (from: number, until: number) =>
    rangeUrl({
      from: new Date(bounds.from + from * span).toISOString(),
      until: new Date(bounds.from + until * span).toISOString(),
      recorded_before: range.recorded_before,
    });
  const reset = () => {
    start.current = null;
    setHover(null);
    setBrush(null);
  };
  const cursor = (
    <>
      {GRID.map((ratio) => (
        <i key={ratio} className="corr-gridline" style={{ left: ratio + "%" }} />
      ))}
      {brush && (
        <span
          className="corr-brush"
          style={{ left: percent(brush[0]), width: percent(brush[1] - brush[0]) }}
        />
      )}
      {hover && <span className="corr-cursor" style={{ left: percent(hover.ratio) }} />}
    </>
  );
  return (
    <section className="panel corr-strip" aria-label={w.timelineSignals}>
      <header className="corr-head">
        <div className="corr-title">
          <Layers size={15} />
          <strong>{w.timelineTitle}</strong>
        </div>
        <div className="corr-readout">
          {lanes.series.length > 0 && (
            <span className="mission-metrics">
              <small>{w.activityPeak}</small>
              {lanes.series.map(({ label, tone, stats }) => (
                <span key={tone} className={"legend-dot dot-" + tone}>
                  {label} <b>{resourcePercent(stats.peak)}</b>
                </span>
              ))}
            </span>
          )}
          {span >= MIN_ZOOM_MS * 2 && (
            <a className="chip corr-zoom-chip" href={zoom(0.25, 0.75)} onClick={spaClick}>
              <ZoomIn size={12} />
              {w.timelineZoom}
            </a>
          )}
          <button
            type="button"
            className="icon-button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? w.timelineExpand : w.timelineCollapse}
            onClick={() => {
              reset();
              setCollapsed(!collapsed);
            }}
          >
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </header>
      {!collapsed && (
        <div
          className="corr-body"
          onPointerMove={(e) => {
            const point = focusAt(e.clientX, e.currentTarget);
            setHover(point);
            if (start.current !== null && point) {
              setBrush([Math.min(start.current, point.ratio), Math.max(start.current, point.ratio)]);
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !(e.target as Element).closest(".corr-track")) return;
            start.current = focusAt(e.clientX, e.currentTarget)?.ratio ?? null;
          }}
          onPointerUp={(e) => {
            const point = focusAt(e.clientX, e.currentTarget);
            if (
              start.current !== null &&
              point &&
              Math.abs(point.ratio - start.current) * point.width >= MIN_DRAG_PX
            ) {
              navigate(
                zoom(Math.min(start.current, point.ratio), Math.max(start.current, point.ratio)),
                { preserveScroll: true },
              );
            }
            reset();
          }}
          onPointerCancel={reset}
          onPointerLeave={reset}
        >
          {hover && !brush && (
            <HoverDetails lanes={lanes} events={events} hover={hover} range={bounds} />
          )}
          <CumulativeTime buckets={lanes.waits} title={w.timelineWait} range={bounds} cursor={cursor} />
          <CumulativeTime
            buckets={lanes.execution}
            title={w.timelineExecution}
            range={bounds}
            cursor={cursor}
          />
          {lanes.series.length > 0 && (
            <div className="corr-row">
              <div className="corr-label">
                <span className="corr-label-main">
                  <Cpu size={13} />
                  {w.timelineUsage}
                </span>
                <small>0 – {resourcePercent(lanes.ceiling)}</small>
              </div>
              <div className="corr-track corr-track-curves">
                <Curves lanes={lanes} range={bounds} />
                {cursor}
              </div>
            </div>
          )}
          <ActivityLane observations={lanes.activity} range={bounds} cursor={cursor} />
          {events.length > 0 && (
            <TimelineMarkers events={events} range={bounds} selection={range} cursor={cursor} />
          )}
          <div className="corr-axis-row">
            <span className="corr-axis-hint">{w.timelineDrag}</span>
            <div className="corr-axis-ticks">
              <AxisTimes from={range.from} until={range.until} />
              {span >= 5 * MIN_ZOOM_MS &&
                GRID.map((tick) => {
                  const at = new Date(bounds.from + (span * tick) / 100).toISOString();
                  return (
                    <span key={tick} style={{ left: tick + "%" }} title={stamp(at)}>
                      {shortTime(at)}
                    </span>
                  );
                })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
