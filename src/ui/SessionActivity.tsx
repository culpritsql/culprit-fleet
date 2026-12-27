import { Activity, ArrowUpRight, ChevronRight } from "lucide-react";
import { useId, useMemo, type ReactNode } from "react";
import type { WindowTelemetry } from "../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { ArchiveScope } from "./api";
import { useClockZone } from "./clock";
import { w } from "./i18n";
import { focusedRange } from "./investigationClock";
import { investigationUrl, putRange, spaClick, type ArchiveRange } from "./navigation";
import { quantity, shortTime, stamp } from "./shared";
import { waitIntervals } from "./resourceMeasurements";
import { useTablePage } from "./TablePage";
import "./session-activity.css";

type Point = WindowTelemetry["activity"][number];
type SeriesKey = "active_sessions" | "blocked_sessions" | "idle_in_transaction_sessions";

const RAW_PAGE_SIZE = 10;
const FEATURED_SAMPLES = 3;

function sampleUrl(scope: ArchiveScope, at: string, cutoff: string) {
  const url = new URL(investigationUrl(scope.connection, scope.resource, at), location.href);
  putRange(url.searchParams, focusedRange(at, cutoff));
  return url.pathname + url.search;
}

export function sessionObservation(point: Point) {
  const clock = point.native_clock;
  const at = clock.kind === "unknown" ? null : clock.from;
  const ms = at ? Date.parse(at) : NaN;
  const known = Number.isFinite(ms);
  return {
    point,
    at: known ? at : null,
    ms: known ? ms : -Infinity,
    complete: point.read_complete && point.blocking?.read_complete !== false,
  };
}

type Sample = ReturnType<typeof sessionObservation>;

export function hasBlocking({ point }: Sample) {
  return (
    point.blocked_sessions > 0 ||
    point.waiting_on_lock_sessions > 0 ||
    Boolean(point.blocking?.blocking?.chains.length)
  );
}

function milliseconds(value: number | bigint | null) {
  return value == null ? "—" : quantity(Number(value)) + " ms";
}

function summarize(telemetry: WindowTelemetry, discoveryComplete: boolean, range: ArchiveRange) {
  const waitsInRange = waitIntervals(telemetry, range);
  const samples = telemetry.activity.map(sessionObservation).sort((a, b) => b.ms - a.ms);
  const sampleGaps = samples.some((sample) => !sample.point.read_complete);
  const incomplete =
    !discoveryComplete ||
    samples.some((sample) => !sample.complete || !sample.at) ||
    waitsInRange.some((interval) => !interval.read_complete);
  const lockCounters = waitsInRange.some((interval) =>
    interval.waits.some(
      (wait) => wait.category.toLowerCase() === "lock" && (wait.wait_ms > 0 || wait.waiting_tasks > 0),
    ),
  );
  const waits = samples.flatMap(({ point }) =>
    point.max_wait_ms == null ? [] : [Number(point.max_wait_ms)],
  );
  // A pair of positive samples says nothing about the time between them.
  // Rank measured observations, keeping the newest first for equal counts.
  const positive = samples.filter(hasBlocking);
  const featured = positive
    .filter((sample) => sample.at !== null)
    .sort(
      (a, b) =>
        b.point.blocked_sessions - a.point.blocked_sessions ||
        b.point.waiting_on_lock_sessions - a.point.waiting_on_lock_sessions,
    )
    .slice(0, FEATURED_SAMPLES);
  return {
    samples,
    featured,
    sampleGaps,
    lockCounters,
    longest: waits.length ? Math.max(...waits) : null,
    quiet: samples.length > 0 && !incomplete && !positive.length && !lockCounters,
  };
}

export function AxisTimes({ from, until }: { from: string; until: string }) {
  const zone = useClockZone();
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone === "utc" ? "UTC" : undefined,
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const start = Date.parse(from);
  const end = Date.parse(until);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const showDates = day.format(start) !== day.format(end);
  const seconds = !showDates && start !== end && shortTime(from) === shortTime(until);
  const detailed = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone === "utc" ? "UTC" : undefined,
    timeZoneName: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return (
    <>
      {(from === until ? [from] : [from, until]).map((at) => (
        <time key={at} dateTime={at} title={stamp(at)}>
          {showDates && <span>{day.format(Date.parse(at))}</span>}
          {seconds ? detailed.format(Date.parse(at)) : shortTime(at)}
        </time>
      ))}
    </>
  );
}

function SessionSeries({
  label,
  metric,
  samples,
  range,
}: {
  label: string;
  metric: SeriesKey;
  samples: Sample[];
  range: ArchiveRange;
}) {
  const peak = samples.reduce((max, { point }) => Math.max(max, point[metric]), 0);
  const latest = samples[0];
  const start = Date.parse(range.from);
  const span = Date.parse(range.until) - start;
  return (
    <tr className={metric}>
      <th scope="row">{label}</th>
      <td>
        <svg
          role="img"
          aria-label={label + " · " + w.activityPeak + " " + quantity(peak)}
          className="activity-plot"
          width="100%"
          height="32"
        >
          {samples.map(({ at, ms, point, complete }, index) => {
            const ratio = (ms - start) / span;
            if (!at || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) return null;
            const x = 100 * ratio + "%";
            const count = point[metric];
            return (
              <line
                key={index}
                x1={x}
                x2={x}
                y1="28"
                y2={28 - (24 * count) / Math.max(peak, 1)}
                className={!complete ? "sample-partial" : !count ? "sample-zero" : undefined}
              >
                <title>
                  {stamp(at)} · {label} {quantity(count)}
                  {!complete && " · " + w.states.partial}
                </title>
              </line>
            );
          })}
        </svg>
      </td>
      <td>{latest?.at ? quantity(latest.point[metric]) : "—"}</td>
      <td>{quantity(peak)}</td>
    </tr>
  );
}

function SampleTable({ samples }: { samples: Sample[] }) {
  const page = useTablePage(samples, RAW_PAGE_SIZE);
  return (
    <details className="activity-table">
      <summary>
        <ChevronRight size={14} aria-hidden />
        {w.activityRaw} ({quantity(samples.length)})
      </summary>
      <div className="table-scroll">
        <table aria-label={w.activityRaw}>
          <thead>
            <tr>
              <th>{w.when}</th>
              <th>{w.activityActive}</th>
              <th>{w.activityBlocked}</th>
              <th>{w.activityLockWait}</th>
              <th>{w.activityIdleTx}</th>
              <th>{w.activityMaxWait}</th>
              <th>{w.activityOldestTx}</th>
              <th>{w.readStatus}</th>
            </tr>
          </thead>
          <tbody>
            {page.rows.map(({ at, point, complete }, index) => (
              <tr key={index}>
                <td>{at ? <time dateTime={at}>{stamp(at)}</time> : w.states["unknown-clock"]}</td>
                <td>{quantity(point.active_sessions)}</td>
                <td>{quantity(point.blocked_sessions)}</td>
                <td>{quantity(point.waiting_on_lock_sessions)}</td>
                <td>{quantity(point.idle_in_transaction_sessions)}</td>
                <td>{milliseconds(point.max_wait_ms)}</td>
                <td>{milliseconds(point.max_transaction_age_ms)}</td>
                <td>{complete ? w.complete : w.states.partial}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {page.controls}
    </details>
  );
}

export function SessionActivity({
  telemetry,
  discoveryComplete,
  scope,
  range,
  children,
}: {
  telemetry: WindowTelemetry;
  discoveryComplete: boolean;
  scope: ArchiveScope;
  range: ArchiveRange;
  children: ReactNode;
}) {
  const title = useId();
  const { samples, featured, sampleGaps, quiet, lockCounters, longest } = useMemo(
    () => summarize(telemetry, discoveryComplete, range),
    [telemetry, discoveryComplete, range.from, range.until],
  );
  return (
    <section className="panel session-activity" aria-labelledby={title}>
      <header className="panel-head">
        <h2 className="icon-heading" id={title}>
          <Activity size={17} aria-hidden />
          {w.sessionActivity}
        </h2>
        {sampleGaps && <small>{w.sampleGaps}</small>}
        {quiet && (
          <small>
            {samples.length === 1
              ? w.activityQuietSingle
              : w.activityQuiet.replace("{n}", quantity(samples.length))}
          </small>
        )}
        {lockCounters && !featured.length && <small>{w.activityLockCounters}</small>}
        <span className="activity-max">
          {w.activityMaxWait} <b>{milliseconds(longest)}</b>
        </span>
      </header>

      <div className="activity-summary">
        <table aria-label={w.sessionActivity}>
          <thead>
            <tr>
              <td />
              <th scope="col">
                <span className="activity-axis">
                  <AxisTimes from={range.from} until={range.until} />
                </span>
              </th>
              <th scope="col">{w.last}</th>
              <th scope="col">{w.activityPeak}</th>
            </tr>
          </thead>
          <tbody>
            <SessionSeries
              metric="active_sessions"
              label={w.activityActive}
              samples={samples}
              range={range}
            />
            <SessionSeries
              metric="blocked_sessions"
              label={w.activityBlocked}
              samples={samples}
              range={range}
            />
            <SessionSeries
              metric="idle_in_transaction_sessions"
              label={w.activityIdleTx}
              samples={samples}
              range={range}
            />
          </tbody>
        </table>
      </div>

      {featured.length > 0 && (
        <div className="activity-evidence">
          {featured.map(
            ({ point, at, complete }, index) =>
              at && (
                <a key={index} href={sampleUrl(scope, at, range.recorded_before)} onClick={spaClick}>
                  <time dateTime={at}>{stamp(at)}</time>
                  {point.blocked_sessions > 0 && (
                    <span>
                      {w.activityBlocked} <b>{quantity(point.blocked_sessions)}</b>
                    </span>
                  )}
                  {point.waiting_on_lock_sessions > 0 && (
                    <span>
                      {w.activityLockWait} <b>{quantity(point.waiting_on_lock_sessions)}</b>
                    </span>
                  )}
                  {point.max_wait_ms != null && (
                    <span>
                      {w.activityMaxWait} <b>{milliseconds(point.max_wait_ms)}</b>
                    </span>
                  )}
                  {!complete && <span className="status partial">{w.states.partial}</span>}
                  <strong>
                    {w.activityInspect} <ArrowUpRight size={14} aria-hidden />
                  </strong>
                </a>
              ),
          )}
        </div>
      )}
      <SampleTable samples={samples} />
      {children}
    </section>
  );
}
