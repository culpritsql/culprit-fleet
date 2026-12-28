import { ArrowUpRight, Database, History } from "lucide-react";
import { clockRange } from "./ArchiveRange";
import { w } from "./i18n";
import { putRange, rangeUrl, sectionUrl, spaClick, type ArchiveRange } from "./navigation";
import type { QueryTotals } from "./publishedPages";
import { formatDurationMs, quantity, waitTone } from "./shared";
import { groupWaits } from "./resources/measurements";
import { waitClassLabel } from "./resources/waitLabel";

function duration(ms: number) {
  return ms > 0 && ms < 1 ? "<1 ms" : formatDurationMs(ms);
}

/** Show the scalar values with their real time bounds and the leading contributors. */
function IntervalTotals({ totals, range }: { totals: QueryTotals; range: ArchiveRange }) {
  const { runtime, waits } = totals.intervals[0];
  const { categories, totalMs } = groupWaits([], totals);
  const resources = new URL(sectionUrl("resources"), location.href);
  putRange(resources.searchParams, range);
  return (
    <div className="interval-totals">
      {runtime && (
        <>
          <span>
            {w.calls} <b>{quantity(runtime.executions)}</b>
          </span>
          <span>
            {w.timelineExecution}{" "}
            <b title={quantity(runtime.duration_ms) + " ms"}>{duration(runtime.duration_ms)}</b>
          </span>
        </>
      )}
      {waits && (
        <>
          <span>
            {w.timelineWait} <b title={quantity(totalMs) + " ms"}>{duration(totalMs)}</b>
          </span>
          {totalMs > 0 && (
            <a
              className="interval-waits"
              href={resources.pathname + resources.search}
              onClick={spaClick}
              aria-label={w.resourceWaits}
              title={w.resourceWaits}
            >
              {categories
                .filter((row) => row.waitMs > 0)
                .slice(0, 3)
                .map((row) => (
                  <span key={row.category}>
                    <i className={"seg-" + waitTone(row.category)} aria-hidden />
                    {waitClassLabel(row.category)} <b>{duration(row.waitMs)}</b>
                  </span>
                ))}
              <ArrowUpRight size={13} aria-hidden />
            </a>
          )}
        </>
      )}
    </div>
  );
}

export function QueryStoreCoverage({
  totals,
  range,
  summarize,
}: {
  totals: QueryTotals;
  range: ArchiveRange;
  summarize?: boolean;
}) {
  const { intervals, latest_interval: latest } = totals;
  const first = intervals.at(0);
  const last = intervals.at(-1);
  if (!first || !last) {
    if (!latest && !totals.incomplete) return null;
    return (
      <div className="query-store-coverage">
        <Database size={14} aria-hidden />
        <strong>Query Store</strong>
        <span>{latest ? w.queryStoreMissing : w.queryStoreGaps}</span>
        {latest && (
          <a
            onClick={spaClick}
            href={rangeUrl({ ...latest, recorded_before: range.recorded_before })}
          >
            <History size={14} aria-hidden />{" "}
            <span>
              {w.latestInterval} <span className="interval-clock">{clockRange(latest)}</span>
            </span>
          </a>
        )}
      </div>
    );
  }
  const exact = { from: first.from, until: last.until, recorded_before: range.recorded_before };
  const workload = new URL(sectionUrl("workload"), location.href);
  putRange(workload.searchParams, exact);
  const gaps =
    totals.incomplete ||
    intervals.some(
      ({ from }, i) => i > 0 && Date.parse(from) !== Date.parse(intervals[i - 1].until),
    );
  return (
    <div className="query-store-coverage">
      <Database size={14} aria-hidden />
      <strong>Query Store</strong>
      <span>
        {intervals.length === 1
          ? w.interval
          : w.queryStoreHours.replace("{n}", quantity(intervals.length))}
      </span>
      <span>{clockRange(exact)}</span>
      {gaps && <span>{w.queryStoreGaps}</span>}
      <a onClick={spaClick} href={workload.pathname + workload.search}>
        {w.workloadTopSql} <ArrowUpRight size={14} aria-hidden />
      </a>
      {summarize && intervals.length === 1 && <IntervalTotals totals={totals} range={exact} />}
    </div>
  );
}
