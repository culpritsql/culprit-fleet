import { ArrowUpRight, GitCompareArrows } from "lucide-react";
import type { QueryStat } from "../archiveTypes";
import { w } from "../i18n";
import { pct, quantity, rankedWaits, waitTone } from "../shared";
import { MovementBadge, queryLabel, statementText, type Movement } from "../StatementChanges";
import type { Metric, StatementRanking } from "./ranking";

type StatementDescription = {
  change?: Movement;
  label?: string;
  source?: string;
};

function PrimaryMetric({
  query,
  ranking,
  barTone,
}: {
  query: QueryStat;
  ranking: StatementRanking;
  barTone: string;
}) {
  const { metric, metricSum, maximum } = ranking;
  const value = query[metric];
  const share = value != null && metricSum != null && metricSum > 0 ? (100 * value) / metricSum : null;
  const barPct = value != null && value > 0 && maximum > 0 ? Math.max(3, (100 * value) / maximum) : 0;
  return (
    <td className="num-col metric-primary-cell">
      <div className="query-bar-stack">
        <div className="metric-val-row">
          <strong>{quantity(value)}</strong>
          {share !== null && <span className="metric-share-pill">{pct(share)}</span>}
        </div>
        <div className="track metric-bar-track" aria-hidden="true">
          <i className={barTone} style={{ width: `${barPct}%` }} />
        </div>
      </div>
    </td>
  );
}

function StatementRow({
  query,
  description,
  rank,
  ranking,
  selected,
  onSelect,
}: {
  query: QueryStat;
  description: StatementDescription;
  rank: number;
  ranking: StatementRanking;
  selected: boolean;
  onSelect: () => void;
}) {
  const { change, label, source } = description;
  const topWait = rankedWaits(query).find((wait) => wait.wait_ms !== null);
  const variants = query.plans.length;
  const comparable = Boolean(query.plan && query.plan_history?.captured_plan);
  const planCount = comparable ? Math.max(2, variants) : variants;
  const barTone = topWait ? `seg-${waitTone(topWait.category)}` : "";

  return (
    <tr className={selected ? "statement-selected-row" : "statement-clickable-row"} onClick={onSelect}>
      <td className="stmt-cell">
        <button
          type="button"
          className="statement-toggle"
          aria-expanded={selected}
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
        >
          <span className={`stmt-rank ${rank <= 3 ? "stmt-rank-top" : ""}`}>#{rank}</span>
          <span className="sql-summary">
            {label || statementText(query).slice(0, 180) || query.object_name || w.unavailableSql}
          </span>
          <span className="stmt-inspect-cue">
            {w.sqlInspect} <ArrowUpRight size={12} />
          </span>
        </button>
        <div className="statement-badges">
          <span className="native-query-key" title={query.id}>
            {w.statement} {queryLabel(query)}
          </span>
          {source && <span className="statement-origin">{source}</span>}
          {change && <MovementBadge change={change} />}
          {topWait && (
            <span className={`wait-pill wait-${waitTone(topWait.category)}`}>{topWait.category}</span>
          )}
          {planCount > 1 && (
            <span className="plan-flip-pill" title={comparable ? w.comparePlans : w.planMeasurements}>
              <GitCompareArrows size={11} />
              {planCount} plans
            </span>
          )}
        </div>
      </td>
      <PrimaryMetric query={query} ranking={ranking} barTone={barTone} />
      {ranking.secondary.map((key) => (
        <td className="num-col" key={key}>
          {quantity(query[key])}
        </td>
      ))}
    </tr>
  );
}

export function StatementTable({
  ranking,
  metrics,
  page,
  describe,
  selectedId,
  onSelect,
}: {
  ranking: StatementRanking;
  metrics: Record<Metric, string>;
  page: { rows: QueryStat[]; start: number };
  describe: (id: string) => StatementDescription;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { metric, secondary } = ranking;
  return (
    <div className="table-scroll">
      <table className="workload-table">
        <colgroup>
          <col className="col-stmt" />
          <col className="col-primary-metric" />
          {secondary.map((key) => (
            <col key={key} className="col-num" />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th>{w.statement}</th>
            <th className="num-col" aria-sort="descending">
              {metrics[metric]}
            </th>
            {secondary.map((key) => (
              <th key={key} className="num-col">
                {metrics[key]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {page.rows.map((query, index) => (
            <StatementRow
              key={query.id}
              query={query}
              description={describe(query.id)}
              rank={page.start + index + 1}
              ranking={ranking}
              selected={query.id === selectedId}
              onSelect={() => onSelect(query.id === selectedId ? null : query.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
