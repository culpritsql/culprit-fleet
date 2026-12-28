import {
  percent,
  position,
  timelineEvents,
  type TimelineProps,
  type Period,
} from "./timelineEvents";
import { TimelineMarkers } from "./TimelineMarkers";
import { memo, useMemo, useState, type ReactNode } from "react";
import { Activity, ChevronDown, ChevronUp, Cpu, Layers, Users, ZoomIn } from "lucide-react";
import { rangeUrl, spaClick } from "./navigation";
import { AxisTimes } from "./SessionActivity";
import { resourcePercent } from "./resourceMeasurements";
import { telemetryLanes, type Lanes, type Bucket } from "./timelineMeasurements";
import { QueryStoreCoverage } from "./QueryStoreCoverage";
import { TimelineReadout } from "./TimelineReadout";
import { useTimelineCursor } from "./useTimelineCursor";
import { formatDurationMs, quantity, shortTime, stamp } from "./shared";
import { w } from "./i18n";
import "./mission-timeline.css";

const GRID = [25, 50, 75];
const MIN_ZOOM_MS = 60_000;
const duration = (range: Period) => range.until - range.from;

function ActivityLane({
  sessions,
  range,
  cursor,
}: {
  sessions: Lanes["sessions"];
  range: Period;
  cursor: ReactNode;
}) {
  const { bars, peak } = sessions;
  const marks = useMemo(
    () =>
      bars.map(({ ms, count, blocked }, index) => {
        const ratio = position(range, ms);
        return (
          <i
            key={index}
            className={blocked ? "blocked" : ""}
            data-sample-ratio={ratio}
            style={{ left: percent(ratio), height: percent(count / Math.max(peak, 1)) }}
          />
        );
      }),
    [bars, peak, range],
  );
  if (!marks.length) return null;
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
        {marks}
        {cursor}
      </div>
    </div>
  );
}

const Curves = memo(function Curves({ lanes, range }: { lanes: Lanes; range: Period }) {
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
});

function CumulativeTime({
  buckets,
  range,
  title,
  queryStore,
  cursor,
}: {
  buckets: Bucket[];
  range: Period;
  title: string;
  queryStore: boolean;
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
        <small title={(queryStore ? "Query Store · " : "") + quantity(peak) + " ms"}>
          {w.activityPeak} {peak < 1 ? quantity(peak) + " ms" : formatDurationMs(peak)}
        </small>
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

// This only sizes the loading outline. Actual lanes always follow the source intervals.
const COMPACT_PREVIEW_MS = 60 * 60_000;

function PendingTrack({ size }: { size: string }) {
  return (
    <div className="corr-row corr-placeholder" aria-hidden="true">
      <span />
      <div className={size} />
    </div>
  );
}

type TimelineLoad = { signals: boolean; totals: boolean };

export function MissionTimeline({ pending, ...props }: TimelineProps & { pending?: TimelineLoad }) {
  const { range, windowReport } = props;
  const [collapsed, setCollapsed] = useState(false);
  const bounds = useMemo(
    () => ({ from: Date.parse(range.from), until: Date.parse(range.until) }),
    [range.from, range.until],
  );
  const span = duration(bounds);
  const lanes = useMemo(
    () => telemetryLanes(windowReport, range, props.totals),
    [windowReport, range.from, range.until, props.totals],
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
  const hasData = [lanes.series, lanes.waits, lanes.execution, lanes.sessions.bars, events].some(
    (lane) => lane.length,
  );
  const zoom = (from: number, until: number) =>
    rangeUrl({
      from: new Date(bounds.from + from * span).toISOString(),
      until: new Date(bounds.from + until * span).toISOString(),
      recorded_before: range.recorded_before,
    });
  const { hover, brush, reset, inspect, pinned, handlers } = useTimelineCursor(range, zoom);
  if (!Number.isFinite(span) || span <= 0) return null;
  const coverage = props.totals && <QueryStoreCoverage totals={props.totals} range={range} summarize />;
  if (!hasData && !pending) return coverage ?? null;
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
    <section className="panel corr-strip" aria-label={w.timelineSignals} aria-busy={!!pending}>
      <header className="corr-head">
        <div className="corr-title">
          <Layers size={15} />
          <strong>{w.timelineTitle}</strong>
        </div>
        <div className="corr-readout">
          {pending && !lanes.series.length && (
            <small className="mission-metrics" role="status">{w.loading}</small>
          )}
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
        <div className="corr-body" {...handlers}>
          {pending?.totals && span > COMPACT_PREVIEW_MS && (
            <>
              {!lanes.waits.length && <PendingTrack size="corr-track-bars" />}
              {!lanes.execution.length && <PendingTrack size="corr-track-bars" />}
            </>
          )}
          <CumulativeTime
            buckets={lanes.waits}
            queryStore={lanes.queryWaits}
            title={w.timelineWait}
            range={bounds}
            cursor={cursor}
          />
          <CumulativeTime
            buckets={lanes.execution}
            queryStore={lanes.queryExecution}
            title={w.timelineExecution}
            range={bounds}
            cursor={cursor}
          />
          {pending?.signals && (
            <>
              <PendingTrack size="corr-track-curves" />
              <PendingTrack size="corr-sessions" />
            </>
          )}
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
          <ActivityLane sessions={lanes.sessions} range={bounds} cursor={cursor} />
          {events.length > 0 && (
            <TimelineMarkers
              events={events}
              range={bounds}
              cursor={cursor}
              selection={range}
              inspect={inspect}
              pinned={pinned}
            />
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
          {hover && !brush && (
            <TimelineReadout
              lanes={lanes}
              events={events}
              hover={hover}
              range={bounds}
              selection={range}
              dismiss={reset}
            />
          )}
        </div>
      )}
      {!collapsed && pending?.totals && <div className="corr-placeholder-footer" aria-hidden />}
      {!collapsed && coverage}
    </section>
  );
}
