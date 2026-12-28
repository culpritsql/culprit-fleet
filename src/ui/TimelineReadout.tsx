import { Activity, Clock3, Cpu, Users, X } from "lucide-react";
import { w } from "./i18n";
import type { ArchiveRange } from "./navigation";
import { resourcePercent, validResourcePercent } from "./resourceMeasurements";
import { hasBlocking } from "./SessionActivity";
import { quantity } from "./shared";
import { stampMs, type Period, type TimelineEvent } from "./timelineEvents";
import { nearestSample, resourceMetrics, type Lanes } from "./timelineMeasurements";
import { TimelineEventRows } from "./TimelineMarkers";
import { useTimelinePopup } from "./useTimelinePopup";
import type { TimelineFocus } from "./useTimelineCursor";

const SAMPLE_HIT_PX = 8;

type Props = {
  lanes: Lanes;
  events: TimelineEvent[];
  hover: TimelineFocus;
  range: Period;
  selection: ArchiveRange;
  dismiss: () => void;
};

function resourceRow(resource: Lanes["samples"][number] | null) {
  if (!resource) return null;
  const values = resourceMetrics.flatMap(({ key, tone, label }) => {
    const value = resource.sample[key];
    return validResourcePercent(value)
      ? [
          <span className={"legend-dot dot-" + tone} key={tone}>
            {label} <b>{resourcePercent(value)}</b>
          </span>,
        ]
      : [];
  });
  if (!values.length) return null;
  return (
    <div className="corr-tooltip-metrics">
      <time>
        <Cpu size={14} aria-label={w.timelineUsage} />
        {stampMs(resource.ms)}
      </time>
      {values}
    </div>
  );
}

function sessionRow(activity: Lanes["activity"][number] | null) {
  if (!activity) return null;
  const { point, complete, ms } = activity;
  if (!complete && !point.active_sessions && !hasBlocking(activity)) return null;
  return (
    <div className="corr-tooltip-metrics">
      <time>
        <Users size={14} aria-label={w.sessionActivity} />
        {stampMs(ms)}
      </time>
      {(complete || point.active_sessions > 0) && (
        <span>
          {w.activityActive} <b>{quantity(point.active_sessions)}</b>
        </span>
      )}
      {(complete || point.blocked_sessions > 0) && (
        <span>
          {w.activityBlocked} <b>{quantity(point.blocked_sessions)}</b>
        </span>
      )}
      {point.waiting_on_lock_sessions > 0 && (
        <span>
          {w.activityLockWait} <b>{quantity(point.waiting_on_lock_sessions)}</b>
        </span>
      )}
    </div>
  );
}

export function TimelineReadout({ lanes, events, hover, range, selection, dismiss }: Props) {
  const popup = useTimelinePopup(hover);
  const span = range.until - range.from;
  const ms = range.from + hover.ratio * span;
  const tolerance = (span * SAMPLE_HIT_PX) / hover.width;
  const contains = (interval: Period) => interval.from <= ms && ms < interval.until;
  const wait = lanes.waits.find(contains);
  const execution = lanes.execution.find(contains);
  const matching = events.filter((item) =>
    hover.eventIds
      ? hover.eventIds.includes(item.id)
      : Math.abs(item.at - ms) <= tolerance || contains(item),
  );
  const activity = sessionRow(nearestSample(lanes.activity, ms, tolerance));
  const resource = resourceRow(nearestSample(lanes.samples, ms, tolerance));
  const showCursor = !resource && !activity && !matching.length;
  return (
    <div ref={popup} className={"corr-floating-tooltip" + (hover.pinned ? " corr-event-list" : "")}>
      {matching.length > 0 && <TimelineEventRows events={matching} selection={selection} />}
      <div className="corr-sample-values">
        {resource}
        {activity}
        {(wait || execution || showCursor) && (
          <div className="corr-tooltip-metrics">
            <time>
              {wait || execution ? (
                <Activity size={14} aria-hidden />
              ) : (
                <Clock3 size={14} aria-hidden />
              )}
              {stampMs(ms)}
            </time>
            {(wait || execution) && (
              <div className="corr-interval-values">
                {wait && (
                  <span>
                    {w.timelineWait} <b>{quantity(wait.ms)} ms</b>
                  </span>
                )}
                {execution && (
                  <span>
                    {w.timelineExecution} <b>{quantity(execution.ms)} ms</b>
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      {hover.pinned && (
        <button type="button" className="icon-button" aria-label={w.close} onClick={dismiss}>
          <X size={15} />
        </button>
      )}
    </div>
  );
}
