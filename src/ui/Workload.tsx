import type {
  CollectedWindowSection,
  QueryStat,
  WindowWorkload,
} from "./archiveTypes";
import { useMemo, useState } from "react";
import type { ArchiveScope } from "./api";
import type { ArchiveRange } from "./navigation";
import {
  ArrowUpRight,
  GitCompareArrows,
  Search,
  TrendingUp,
  X,
} from "lucide-react";
import { WorkloadTimeline } from "./WorkloadTimeline";
import { QueryInspectorDrawer } from "./QueryInspectorDrawer";
import {
  humanizeGap,
  pct,
  quantity,
  stamp,
  rankedWaits,
  waitTone,
} from "./shared";
import { useTablePage } from "./TablePage";
import { useLocale, w } from "./i18n";

const STATEMENTS_PER_PAGE = 20;

const METRIC_COLUMNS = [
  "total_time_ms",
  "mean_time_ms",
  "executions",
  "cpu_time_ms",
  "logical_reads",
] as const;
type Metric = (typeof METRIC_COLUMNS)[number];

function total(queries: QueryStat[], metric: Metric): number | null {
  let sum = 0;
  for (const query of queries) {
    const value = query[metric];
    if (value == null) return null;
    sum += value;
  }
  return queries.length ? sum : null;
}

function descending(a: number | null, b: number | null): number {
  if (a == null) return b == null ? 0 : 1;
  return b == null ? -1 : b - a;
}

function StatementRow({
  query,
  rank,
  maximum,
  metricSum,
  metric,
  secondary,
  selected,
  onSelect,
}: {
  query: QueryStat;
  rank: number;
  maximum: number;
  metricSum: number | null;
  metric: Metric;
  secondary: Metric[];
  selected: boolean;
  onSelect: () => void;
}) {
  const topWait = rankedWaits(query).find((wait) => wait.wait_ms !== null);
  const variants = query.plans.length;
  const comparable = Boolean(query.plan && query.plan_history?.captured_plan);
  const planCount = comparable ? Math.max(2, variants) : variants;
  const val = query[metric];
  const share =
    val != null &&
    metric !== "mean_time_ms" &&
    metricSum != null &&
    metricSum > 0
      ? (100 * val) / metricSum
      : null;
  const barPct =
    val != null && val > 0 && maximum > 0
      ? Math.max(3, (100 * val) / maximum)
      : 0;
  const barTone = topWait ? `seg-${waitTone(topWait.category)}` : "";

  return (
    <tr
      className={
        selected ? "statement-selected-row" : "statement-clickable-row"
      }
      onClick={onSelect}
    >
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
          <span className={`stmt-rank ${rank <= 3 ? "stmt-rank-top" : ""}`}>
            #{rank}
          </span>
          <span className="sql-summary">
            {query.object_name || query.text || query.id}
          </span>
          <span className="stmt-inspect-cue">
            Inspect <ArrowUpRight size={12} />
          </span>
        </button>
        <div className="statement-badges">
          {topWait && (
            <span className={`wait-pill wait-${waitTone(topWait.category)}`}>
              {topWait.category}
            </span>
          )}
          {planCount > 1 && (
            <span
              className="plan-flip-pill"
              title={comparable ? w.comparePlans : w.planMeasurements}
            >
              <GitCompareArrows size={11} />
              {planCount} plans
            </span>
          )}
        </div>
      </td>
      <td className="num-col metric-primary-cell">
        <div className="query-bar-stack">
          <div className="metric-val-row">
            <strong>{quantity(val)}</strong>
            {share !== null && (
              <span className="metric-share-pill">{pct(share)}</span>
            )}
          </div>
          <div className="track metric-bar-track" aria-hidden="true">
            <i className={barTone} style={{ width: `${barPct}%` }} />
          </div>
        </div>
      </td>
      {secondary.map((key) => (
        <td className="num-col" key={key}>
          {quantity(query[key])}
        </td>
      ))}
    </tr>
  );
}

function CoverageNotes({ section }: { section: CollectedWindowSection }) {
  const counts = new Map<string, number>();
  for (const reason of [
    ...section.comparison.gaps.map((gap) => gap.kind),
    ...section.analysis.limitations.map((limitation) => limitation.reason),
  ]) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return (
    <>
      {Array.from(counts, ([reason, count]) => (
        <p className="muted" key={reason}>
          {humanizeGap(reason)}
          {count > 1 && ` (×${count})`}
        </p>
      ))}
    </>
  );
}

function Population({
  section,
  range,
  scope,
}: {
  scope: ArchiveScope;
  section: CollectedWindowSection;
  range: ArchiveRange;
}) {
  useLocale();
  const metrics: Record<Metric, string> = {
    total_time_ms: w.totalTime,
    cpu_time_ms: w.cpuTime,
    logical_reads: w.logicalReads,
    mean_time_ms: w.meanTime,
    executions: w.calls,
  };
  const [metric, setMetric] = useState<Metric>("total_time_ms");
  const secondary = METRIC_COLUMNS.filter((key) => key !== metric);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const allQueries = section.analysis.workload?.queries ?? [];

  const totals = useMemo(
    () => ({
      totalTime: total(allQueries, "total_time_ms"),
      totalCpu: total(allQueries, "cpu_time_ms"),
      totalReads: total(allQueries, "logical_reads"),
    }),
    [allQueries],
  );

  const queries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...allQueries]
      .filter((item) => {
        if (!q) return true;
        return (
          (item.text?.toLowerCase().includes(q) ?? false) ||
          (item.object_name?.toLowerCase().includes(q) ?? false) ||
          item.id.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => descending(a[metric], b[metric]));
  }, [allQueries, metric, search]);

  const page = useTablePage(queries, STATEMENTS_PER_PAGE);
  const filter = (value: string) => {
    setSearch(value);
    page.reveal(0);
  };
  const metricSum = useMemo(() => total(queries, metric), [queries, metric]);

  const selectedIndex =
    selectedId !== null ? queries.findIndex((q) => q.id === selectedId) : -1;

  const changes = section.comparison.changes?.queries ?? [];
  const runtimeTotals = section.analysis.runtime_totals;

  const summary = (
    <div className="population">
      {section.population.kind === "population" && (
        <span className="pop-source-pill">
          {section.population.identity.id}
        </span>
      )}
      {runtimeTotals && (
        <span>
          <b>{Number(runtimeTotals.executions).toLocaleString()}</b>{" "}
          {w.calls.toLowerCase()} · <b>{runtimeTotals.query_identities}</b>{" "}
          {w.identities}
        </span>
      )}
      {allQueries.length > 0 && (
        <span>
          {w.cpuTime} <b>{quantity(totals.totalCpu)}</b> · {w.logicalReads}{" "}
          <b>{quantity(totals.totalReads)}</b>
        </span>
      )}
      <span className="pop-scope">
        {w.sourceScope}{" "}
        <code title={section.scope_id}>{section.scope_id.slice(0, 10)}</code>
      </span>
    </div>
  );

  if (!allQueries.length) {
    return (
      <section className="panel">
        <p>{w.noRanked}</p>
        <small>
          {stamp(section.observed.from)} – {stamp(section.observed.until)}
        </small>
        {summary}
        <CoverageNotes section={section} />
      </section>
    );
  }
  return (
    <section className="panel workload">
      <header className="panel-head workload-head">
        <div className="panel-head-copy">
          <h2>{w.topStatements}</h2>
          <small>
            {stamp(section.observed.from)} – {stamp(section.observed.until)} ·
            Click any query to open the full-width plan &amp; wait inspector
          </small>
        </div>
        <div className="fleet-controls">
          <div className="search-box compact-search">
            <Search size={13} />
            <input
              value={search}
              placeholder="Filter SQL or object…"
              aria-label="Filter statements"
              onChange={(e) => filter(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="clear-search"
                aria-label="Clear SQL filter"
                onClick={() => filter("")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="switcher" role="group" aria-label={w.rankBy}>
            {(Object.keys(metrics) as Metric[]).map((key) => (
              <button
                type="button"
                key={key}
                aria-pressed={metric === key}
                onClick={() => {
                  setMetric(key);
                  page.reveal(0);
                }}
              >
                {metrics[key]}
              </button>
            ))}
          </div>
        </div>
      </header>
      {summary}
      {section.analysis.workload?.timeline && (
        <WorkloadTimeline
          timeline={section.analysis.workload.timeline}
          range={range}
        />
      )}
      {queries.length ? (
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
              {page.rows.map((query, idx) => (
                <StatementRow
                  key={query.id}
                  query={query}
                  rank={page.start + idx + 1}
                  maximum={queries[0]?.[metric] ?? 0}
                  metricSum={metricSum}
                  metric={metric}
                  secondary={secondary}
                  selected={query.id === selectedId}
                  onSelect={() =>
                    setSelectedId(query.id === selectedId ? null : query.id)
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="notice">{w.noRanked}</p>
      )}

      {page.controls}
      {selectedIndex >= 0 && (
        <QueryInspectorDrawer
          archive={{ scope, references: section.plan_references }}
          queries={queries}
          selectedIndex={selectedIndex}
          totals={totals}
          onSelectIndex={(idx) => {
            const next = queries[idx];
            if (next) {
              setSelectedId(next.id);
              page.reveal(idx);
            }
          }}
          onClose={() => setSelectedId(null)}
        />
      )}

      <section className="comparison">
        <div className="comparison-head">
          <TrendingUp size={15} />
          <h3>{w.periodChanges}</h3>
        </div>
        {changes.length ? (
          <div className="period-changes-grid">
            {changes.map((change) => (
              <div key={change.query_id} className="period-change-card">
                <div className="period-change-top">
                  <strong>{change.headline}</strong>
                  <span className="count-pill pill-danger">
                    +{quantity(change.impact_ms)} ms
                  </span>
                </div>
                {change.reason && <p>{change.reason}</p>}
              </div>
            ))}
          </div>
        ) : (
          <small>{w.noComparison}</small>
        )}
        <CoverageNotes section={section} />
      </section>
    </section>
  );
}

export function Workload({
  workload,
  range,
  scope,
}: {
  scope: ArchiveScope;
  workload: WindowWorkload;
  range: ArchiveRange;
}) {
  if (workload.kind !== "evaluated")
    return <p className="notice">{w.noWorkload}</p>;
  return (
    <>
      {!workload.analysis.sections.length && (
        <p className="panel notice">{w.noWorkload}</p>
      )}
      {[...workload.analysis.sections]
        .sort(
          (a, b) =>
            Number(Boolean(b.analysis.workload?.queries.length)) -
            Number(Boolean(a.analysis.workload?.queries.length)),
        )
        .map((section) => (
          <Population
            key={section.analysis_id}
            section={section}
            range={range}
            scope={scope}
          />
        ))}
      {workload.analysis.gaps.map((gap, i) => (
        <p className="muted" key={i}>
          {humanizeGap(gap.kind)}
        </p>
      ))}
    </>
  );
}
