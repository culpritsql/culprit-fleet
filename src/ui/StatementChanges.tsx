import { TrendingDown, TrendingUp } from "lucide-react";
import type { Changes, QueryStat } from "./archiveTypes";
import { quantity, stamp } from "./shared";
import { w } from "./i18n";
import "./statement-changes.css";

type Verdict = Pick<
  Changes["queries"][number],
  "query_id" | "status" | "baseline" | "recent" | "impact_ms"
>;

export type StatementComparison = Pick<Changes, "baseline" | "recent"> & {
  queries: Verdict[];
};

export type Direction = "regressed" | "improved";
type Measurement = { mean_ms: number; executions: number };
export type Movement = {
  status: Direction;
  before: Measurement;
  after: Measurement;
  impact: number;
};

function measured(point: Verdict["baseline"]): point is NonNullable<typeof point> & Measurement {
  return (
    point?.mean_ms != null &&
    Number.isFinite(point.mean_ms) &&
    point.executions != null &&
    point.executions > 0
  );
}

// A skipped comparison can still carry time spent in a period. Only the
// engine's two directional verdicts give that number a cost or saving.
export function movements(comparison?: StatementComparison | null) {
  const result = new Map<string, Movement>();
  for (const { status, query_id, baseline, recent, impact_ms } of comparison?.queries ?? []) {
    if (
      (status !== "regressed" && status !== "improved") ||
      !measured(baseline) ||
      !measured(recent) ||
      !Number.isFinite(impact_ms) ||
      impact_ms <= 0
    )
      continue;
    result.set(query_id, { status, before: baseline, after: recent, impact: impact_ms });
  }
  return result;
}

export function statementText(query: QueryStat) {
  const text = query.text.trim();
  return /^(?:…|\.{3}|\s)*$/.test(text) ? "" : text;
}

export function queryLabel(query: QueryStat) {
  const id = query.native_identity?.query_id || query.id;
  return id.length > 18 ? id.slice(0, 12) : id;
}

function DirectionLabel({ status }: { status: Direction }) {
  const slower = status === "regressed";
  const Icon = slower ? TrendingUp : TrendingDown;
  return (
    <>
      <Icon size={13} aria-hidden />
      {slower ? w.slowerQueries : w.fasterQueries}
    </>
  );
}

export function MovementBadge({ change }: { change: Movement }) {
  return (
    <span className={`movement ${change.status}`} title={w.changePerCall}>
      <DirectionLabel status={change.status} />
      {quantity(change.before.mean_ms)} → {quantity(change.after.mean_ms)} ms
    </span>
  );
}

export function MovementFilters({
  items,
  selected,
  filter,
}: {
  items: Movement[];
  selected: Direction | null;
  filter: (status: Direction | null) => void;
}) {
  if (!items.length) return null;
  return (
    <span role="group" aria-label={w.queryTrend} className="movement-filters">
      {(["regressed", "improved"] as const).map((status) => {
        const count = items.filter((item) => item.status === status).length;
        if (!count) return null;
        return (
          <button
            type="button"
            className={`movement ${status}`}
            key={status}
            aria-pressed={selected === status}
            onClick={() => filter(selected === status ? null : status)}
          >
            <DirectionLabel status={status} />
            <b>{quantity(count)}</b>
          </button>
        );
      })}
    </span>
  );
}

export function StatementChangeDetail({
  change,
  comparison,
}: {
  change: Movement;
  comparison: StatementComparison;
}) {
  const slower = change.status === "regressed";
  const periods = [
    { label: w.earlierPeriod, range: comparison.baseline, point: change.before },
    { label: w.laterPeriod, range: comparison.recent, point: change.after },
  ];
  return (
    <section className="statement-change" aria-label={w.queryTrend}>
      <header>
        <MovementBadge change={change} />
        <span>
          {slower ? w.slowerTime : w.fasterTime} <b>{quantity(change.impact)} ms</b>
        </span>
      </header>
      {periods.map(({ label, range, point }) => (
        <div key={label}>
          <b>{label}</b>
          <time dateTime={range.start}>
            {stamp(range.start)} – {stamp(range.end)}
          </time>
          <span>
            {quantity(point.executions)} {w.calls.toLocaleLowerCase()}
          </span>
          <strong>{quantity(point.mean_ms)} ms</strong>
        </div>
      ))}
    </section>
  );
}
