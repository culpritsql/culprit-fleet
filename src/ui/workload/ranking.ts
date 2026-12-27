import type { CollectedWindowSection, QueryStat } from "../archiveTypes";
import type { ArchiveRange } from "../navigation";
import type { RankingSection } from "../publishedPages";
import type { Direction, Movement, StatementComparison } from "../StatementChanges";

export type StatementGroup = {
  origins?: RankingSection["origins"];
  queries: QueryStat[];
  observed: Pick<ArchiveRange, "from" | "until">;
  label?: string;
  plans: CollectedWindowSection["plan_references"];
  changes?: StatementComparison | null;
  labels?: Record<string, string>;
  timeline?: NonNullable<CollectedWindowSection["analysis"]["workload"]>["timeline"];
  totals?: CollectedWindowSection["analysis"]["runtime_totals"];
};

type Origin = RankingSection["origins"][string];
export type SourceFilter = Origin | "all";

const METRIC_COLUMNS = [
  "total_time_ms",
  "mean_time_ms",
  "executions",
  "cpu_time_ms",
  "logical_reads",
] as const;
export type Metric = (typeof METRIC_COLUMNS)[number];

function add(total: number | null, value: number | null) {
  return total == null || value == null ? null : total + value;
}

function totals(queries: QueryStat[]) {
  const zero = queries.length ? 0 : null;
  const sums: Record<Metric, number | null> = {
    total_time_ms: zero,
    mean_time_ms: null,
    executions: zero,
    cpu_time_ms: zero,
    logical_reads: zero,
  };
  for (const query of queries) {
    sums.total_time_ms = add(sums.total_time_ms, query.total_time_ms);
    sums.executions = add(sums.executions, query.executions);
    sums.cpu_time_ms = add(sums.cpu_time_ms, query.cpu_time_ms);
    sums.logical_reads = add(sums.logical_reads, query.logical_reads);
  }
  return sums;
}

// An origin changes the measured population. Searching or narrowing the
// change verdict only changes the rows shown, never the denominator.
export function statementPopulation(
  queries: QueryStat[],
  origins: StatementGroup["origins"],
  selected: SourceFilter,
  changes: Map<string, Movement>,
) {
  const sources = new Set<Origin>();
  if (origins) {
    for (const query of queries) sources.add(origins[query.id] ?? "unknown");
  }
  const origin: SourceFilter =
    selected !== "all" && sources.size > 1 && sources.has(selected) ? selected : "all";
  const members =
    origin === "all"
      ? queries
      : queries.filter((query) => (origins?.[query.id] ?? "unknown") === origin);
  const available: Movement[] = [];
  for (const query of members) {
    const change = changes.get(query.id);
    if (change) available.push(change);
  }
  return { sources, origin, members, available, changes, totals: totals(members) } as const;
}

export type StatementPopulation = ReturnType<typeof statementPopulation>;

function descending(a: number | null, b: number | null): number {
  if (a == null) return b == null ? 0 : 1;
  return b == null ? -1 : b - a;
}

function matches(query: QueryStat, search: string) {
  return (
    !search ||
    query.text?.toLowerCase().includes(search) ||
    query.object_name?.toLowerCase().includes(search) ||
    query.native_identity?.query_id?.toLowerCase().includes(search) ||
    query.id.toLowerCase().includes(search)
  );
}

export function rankStatements(
  population: StatementPopulation,
  direction: Direction | null,
  metric: Metric,
  search: string,
) {
  const active = population.available.some((change) => change.status === direction) ? direction : null;
  const text = search.trim().toLowerCase();
  const queries = population.members
    .filter(
      (query) =>
        (!active || population.changes.get(query.id)?.status === active) && matches(query, text),
    )
    .sort((a, b) => descending(a[metric], b[metric]));
  return {
    queries,
    direction: active,
    metric,
    secondary: METRIC_COLUMNS.filter((key) => key !== metric),
    metricSum: population.totals[metric],
    maximum: queries[0]?.[metric] ?? 0,
  };
}

export type StatementRanking = ReturnType<typeof rankStatements>;
