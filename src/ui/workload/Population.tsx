import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import type { ArchiveScope } from "../api";
import { clockRange } from "../ArchiveRange";
import { useLocale, w } from "../i18n";
import type { ArchiveRange } from "../navigation";
import { QueryInspectorDrawer } from "../QueryInspectorDrawer";
import { EmptyResult } from "../ReportState";
import { SelectMenu } from "../SelectMenu";
import { quantity } from "../shared";
import { MovementFilters, movements, type Direction } from "../StatementChanges";
import { useTablePage } from "../TablePage";
import { WorkloadTimeline } from "../WorkloadTimeline";
import {
  rankStatements,
  statementPopulation,
  type Metric,
  type SourceFilter,
  type StatementGroup,
  type StatementPopulation,
} from "./ranking";
import { StatementTable } from "./StatementTable";

const STATEMENTS_PER_PAGE = 20;
type Filters = { origin: SourceFilter; direction: Direction | null; metric: Metric; search: string };
type Update = (change: Partial<Filters>) => void;

function metricLabels(): Record<Metric, string> {
  return {
    total_time_ms: w.totalTime,
    cpu_time_ms: w.cpuTime,
    logical_reads: w.logicalReads,
    mean_time_ms: w.meanTime,
    executions: w.calls,
  };
}

function originLabel(origin: SourceFilter) {
  switch (origin) {
    case "all":
      return w.sqlAll;
    case "application":
      return w.sqlApp;
    case "culprit-monitoring":
      return w.sqlCollector;
    case "culprit":
      return "Culprit";
    case "engine-internal":
      return w.sqlEngine;
    case "unknown":
      return w.sqlUnknown;
  }
}

function PopulationHeader({
  observed,
  range,
  metric,
  search,
  metrics,
  update,
}: {
  observed: StatementGroup["observed"];
  range: ArchiveRange;
  metric: Metric;
  search: string;
  metrics: Record<Metric, string>;
  update: Update;
}) {
  return (
    <header className="panel-head workload-head">
      <div className="panel-head-copy">
        <h2>{w.topStatements}</h2>
        <small>
          {(Date.parse(observed.from) < Date.parse(range.from) ||
            Date.parse(observed.until) > Date.parse(range.until)) &&
            w.intervalTotals + " · "}
          {clockRange(observed)}
        </small>
      </div>
      <div className="fleet-controls">
        <div className="search-box compact-search">
          <Search size={13} />
          <input
            value={search}
            placeholder={w.sqlSearch}
            aria-label={w.sqlFilter}
            onChange={(e) => update({ search: e.target.value })}
          />
          {search && (
            <button
              type="button"
              className="clear-search"
              aria-label="Clear SQL filter"
              onClick={() => update({ search: "" })}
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
              onClick={() => update({ metric: key })}
            >
              {metrics[key]}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

function PopulationSummary({
  population,
  section,
  direction,
  update,
}: {
  population: StatementPopulation;
  section: StatementGroup;
  direction: Direction | null;
  update: Update;
}) {
  const { members, sources, origin, available, totals } = population;
  const options: SourceFilter[] = ["all", ...sources];
  const executions = section.totals?.executions ?? totals.executions;
  return (
    <div className="population">
      {sources.size > 1 && (
        <SelectMenu<SourceFilter>
          align="left"
          label={w.sqlSource}
          value={origin}
          options={options.map((value) => ({ value, label: originLabel(value) }))}
          onChange={(next) => update({ origin: next, direction: null })}
        />
      )}
      {section.label && <span className="pop-source-pill">{section.label}</span>}
      <span>
        <b>{executions == null ? "—" : Number(executions).toLocaleString()}</b>{" "}
        {w.calls.toLocaleLowerCase()} · <b>{section.totals?.query_identities ?? members.length}</b>{" "}
        {w.identities}
      </span>
      <span>
        {w.cpuTime} <b>{quantity(totals.cpu_time_ms)}</b> · {w.logicalReads}{" "}
        <b>{quantity(totals.logical_reads)}</b>
      </span>
      <MovementFilters
        items={available}
        selected={direction}
        filter={(next) => update({ direction: next })}
      />
    </div>
  );
}

export function Population({
  section,
  range,
  scope,
}: {
  scope: ArchiveScope;
  section: StatementGroup;
  range: ArchiveRange;
}) {
  useLocale();
  const metrics = metricLabels();
  const [filters, setFilters] = useState<Filters>({
    origin: "all",
    direction: null,
    metric: "total_time_ms",
    search: "",
  });
  const { origin, direction, metric, search } = filters;
  const changes = useMemo(() => movements(section.changes), [section.changes]);
  const population = useMemo(
    () => statementPopulation(section.queries, section.origins, origin, changes),
    [section.queries, section.origins, origin, changes],
  );
  const ranking = useMemo(
    () => rankStatements(population, direction, metric, search),
    [population, direction, metric, search],
  );
  const { queries } = ranking;
  const page = useTablePage(queries, STATEMENTS_PER_PAGE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIndex = selectedId === null ? -1 : queries.findIndex((query) => query.id === selectedId);
  const update: Update = (change) => {
    setFilters((current) => ({ ...current, ...change }));
    page.reveal(0);
  };
  const describe = (id: string) => {
    const source = section.origins?.[id];
    return {
      source: source && source !== "application" ? originLabel(source) : undefined,
      label: section.labels?.[id],
      change: changes.get(id),
    };
  };

  return (
    <section className="panel workload">
      <PopulationHeader
        observed={section.observed}
        range={range}
        metric={metric}
        search={search}
        metrics={metrics}
        update={update}
      />
      <PopulationSummary
        population={population}
        section={section}
        direction={ranking.direction}
        update={update}
      />
      {section.timeline && <WorkloadTimeline timeline={section.timeline} range={range} />}
      {queries.length ? (
        <StatementTable
          ranking={ranking}
          metrics={metrics}
          page={page}
          describe={describe}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      ) : (
        <EmptyResult
          icon={Search}
          title={w.noSearchResults}
          action={
            <button className="button" onClick={() => update({ search: "" })}>
              {w.resetSearch}
            </button>
          }
        />
      )}
      {page.controls}
      {selectedIndex >= 0 && (
        <QueryInspectorDrawer
          archive={{ scope, references: section.plans }}
          comparison={section.changes}
          {...describe(queries[selectedIndex].id)}
          queries={queries}
          selectedIndex={selectedIndex}
          totals={{
            totalTime: population.totals.total_time_ms,
            totalCpu: population.totals.cpu_time_ms,
            totalReads: population.totals.logical_reads,
          }}
          onSelectIndex={(index) => {
            const next = queries[index];
            if (next) {
              setSelectedId(next.id);
              page.reveal(index);
            }
          }}
          onClose={() => setSelectedId(null)}
        />
      )}
    </section>
  );
}
