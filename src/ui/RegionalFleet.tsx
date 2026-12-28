import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Database, LayoutGrid, List, RefreshCw, Search, X } from "lucide-react";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { WarehouseFleetReport } from "../../vendor/culprit/app/src/gen/WarehouseFleetReport";
import { archiveKey, type WarehouseConnectionRef } from "./api";
import { EngineBadge } from "./EngineBadge";
import { missingChecks, needsReview, summaryCount, UnknownCount } from "./fleetCoverage";
import {
  incompleteDiscovery,
  latestCollection,
  REGION_PAGE_SIZE,
  useFleetReport,
  type FleetPages,
} from "./fleetPages";
import { archiveUrl, investigationUrl, spaClick } from "./navigation";
import { MicroMeter, relativeAge, stamp } from "./shared";
import { useTablePage } from "./TablePage";
import { useLocale, w } from "./i18n";
import "./regional.css";

const TRIAGE_PAGE_SIZE = 8;
type ScaleView = "cards" | "table";
type Inspect = (
  connection: WarehouseConnectionRef,
  selector: WarehouseFleetRow["selector"],
) => boolean;
type Archive = { connection: WarehouseConnectionRef; region?: string };
type LoadedArchive = Archive & { report: WarehouseFleetReport };
type Snapshot = {
  scope: string;
  generation: symbol;
  asOf: string;
  reports: Map<string, WarehouseFleetReport>;
};

/** Cards, totals and triage share one displayed cutoff. Stream a first visit,
 * then retain a settled page only while refreshing those exact archives. */
function useRegionalSnapshot(pages: FleetPages, visible: WarehouseConnectionRef[]) {
  const [last, remember] = useState<Snapshot>();
  const release = useCallback(() => remember(undefined), []);
  const scope = JSON.stringify([pages.language, visible.map(archiveKey)]);
  const reports = new Map<string, WarehouseFleetReport>();
  for (const connection of visible) {
    const report = pages.lookup(connection);
    if (report) reports.set(archiveKey(connection), report);
  }
  const complete = reports.size === visible.length;
  const { generation, asOf } = pages;
  useEffect(() => {
    if (complete && (last?.generation !== generation || last.scope !== scope)) {
      remember({ scope, generation, asOf, reports });
    } else if (last && last.scope !== scope) {
      release();
    }
  }, [complete, last, generation, scope, asOf, reports, release]);
  const retained =
    !complete && last?.scope === scope && last.generation !== generation ? last : null;
  return {
    asOf: retained?.asOf ?? asOf,
    reports: retained?.reports ?? reports,
    refreshing: !!retained,
    release,
  };
}

function ArchiveSummary({
  connection,
  region,
  pages,
  layout,
  snapshot,
}: Archive & {
  pages: FleetPages;
  layout: ScaleView;
  snapshot: ReturnType<typeof useRegionalSnapshot>;
}) {
  const result = useFleetReport(pages, connection, "regional");
  const { refreshing, release } = snapshot;
  useEffect(() => {
    if (refreshing && result.status === "error") release();
  }, [refreshing, result.status, release]);
  const report =
    snapshot.reports.get(archiveKey(connection)) ??
    (result.status === "ready" ? result.value : null);
  const busy = refreshing || result.status === "loading" || result.refreshing;
  const latest = report && latestCollection(report);
  const observed = (
    <>
      {latest ? <time dateTime={latest}>{stamp(latest)}</time> : "—"}
      {report && incompleteDiscovery(report) && (
        <span className="region-gap">{w.partialArchive}</span>
      )}
      {busy && <span className="region-loading">{w.loading}</span>}
    </>
  );
  const status = !report && (
    <span className="region-state" role={result.status === "error" ? "alert" : "status"}>
      {result.status === "error" ? result.message : w.loading}
    </span>
  );
  const open = (
    <a className="db-link" href={archiveUrl(connection.name)} onClick={spaClick}>
      {w.openFleet}
      <ArrowRight size={13} />
    </a>
  );
  const metrics =
    report &&
    ([
      [w.resources, summaryCount([report], "evaluated_resources")],
      [w.incidents, summaryCount([report], "active_incidents")],
      [w.attention, summaryCount([report], "attention_resources")],
      [w.coverage, summaryCount([report], "stale_or_partial_resources")],
    ] as const);

  if (layout === "table") {
    return (
      <tr aria-busy={busy}>
        <th scope="row">{connection.name}</th>
        <td>{region || w.unassignedRegion}</td>
        {metrics ? (
          <>
            {metrics.map(([label, count]) => (
              <td key={label}>{count ?? <UnknownCount />}</td>
            ))}
            <td>{observed}</td>
          </>
        ) : (
          <td colSpan={5}>{status}</td>
        )}
        <td>{open}</td>
      </tr>
    );
  }
  return (
    <article aria-busy={busy} className="panel region-card">
      <header className="region-card-head">
        <div>
          <span className="region-kicker">{region || w.unassignedRegion}</span>
          <h2>{connection.name}</h2>
        </div>
        {open}
      </header>
      {metrics ? (
        <>
          <dl className="region-stats">
            {metrics.map(([label, count]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{count ?? <UnknownCount />}</dd>
              </div>
            ))}
          </dl>
          <small>
            {w.observed} {observed}
          </small>
        </>
      ) : (
        status
      )}
    </article>
  );
}

/** Only combine the summaries of archives read at this cutoff, never their cursor pages. */
function PageSummary({ archives, expected }: { archives: LoadedArchive[]; expected: number }) {
  const reports = archives.map(({ report }) => report);
  return (
    <dl className="panel region-summary" aria-label={w.summary}>
      {(
        [
          [w.resources, "evaluated_resources"],
          [w.incidents, "active_incidents"],
          [w.regionHigh, "high_finding_resources"],
          [w.regionRegressions, "regression_resources"],
          [w.coverage, "stale_or_partial_resources"],
        ] as const
      ).map(([label, key]) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd>{summaryCount(reports, key, expected) ?? <UnknownCount />}</dd>
        </div>
      ))}
    </dl>
  );
}

function rowSignals(row: WarehouseFleetRow) {
  const signals: string[] = [];
  if (row.active_incidents) signals.push(w.incidents + " " + row.active_incidents);
  if (row.uncertain_incidents) signals.push(w.regionUncertain + " " + row.uncertain_incidents);
  if (row.high_findings) signals.push(w.findings + " " + row.high_findings);
  if (row.recent_regressions)
    signals.push(w.regionRecentRegressions + " " + row.recent_regressions);
  if (missingChecks(row)) signals.push(w.analysisGaps);
  else if (row.freshness !== "observed") signals.push(w.states[row.freshness]);
  if (!signals.length) signals.push(row.needs_attention ? w.attentionOnly : w.states.observed);
  const wait = row.telemetry?.dominant_wait;
  if (wait && row.freshness === "observed") signals.push(w.recordedWaits + " · " + wait);
  return signals;
}

function triageEntries({ connection, region, report }: LoadedArchive) {
  const entries = report.rows.map((row) => ({
    connection,
    region,
    key: JSON.stringify([archiveKey(connection), "resource", row.resource_id]),
    name: row.database_name,
    engine: row.engine,
    at: row.latest_collected_until,
    signals: rowSignals(row),
    attention: needsReview(row),
    row,
  }));
  const targets = (report.collector_targets ?? [])
    .filter((target) => target.connection_outcome !== "success")
    .map((target) => ({
      connection,
      region,
      key: JSON.stringify([archiveKey(connection), "target", target.connection_id]),
      name: target.connection_name,
      engine: target.engine,
      at: target.finished_at,
      signals: [
        target.original_stop ||
          target.original_status ||
          (target.connection_outcome === "failure" ? w.regionTargetFailure : w.collectorTargets),
      ],
      attention: true,
      row: null,
    }));
  return [...targets, ...entries];
}

type Entry = ReturnType<typeof triageEntries>[number];

function compareEntries(a: Entry, b: Entry) {
  if (!a.row || !b.row) return Number(!!a.row) - Number(!!b.row);
  return (
    Number(b.attention) - Number(a.attention) ||
    b.row.active_incidents - a.row.active_incidents ||
    b.row.high_findings - a.row.high_findings
  );
}

function TriageLink({
  entry,
  canInspect,
  asOf,
}: {
  entry: Entry;
  canInspect: Inspect;
  asOf: string;
}) {
  const { connection, region, row, name, engine, signals, at } = entry;
  const inspect = row && canInspect(connection, row.selector);
  const href = inspect
    ? investigationUrl(
        connection,
        row.selector,
        row.latest_observed_until ?? row.latest_collected_until,
      )
    : archiveUrl(connection.name);
  const meta = [region, connection.name, row?.environment].filter(Boolean).join(" · ");
  const age = relativeAge(at, asOf);
  const critical = !row || row.active_incidents > 0;
  return (
    <a
      href={href}
      onClick={spaClick}
      className={critical ? "triage-row triage-critical" : "triage-row"}
    >
      <div className="triage-target">
        <div className="triage-target-top">
          <strong className="triage-db-name">{name}</strong>
          <EngineBadge engine={engine} />
        </div>
        <div className="triage-target-meta">
          <span>{meta}</span>
          {age && (
            <time dateTime={at} title={stamp(at)}>
              {age}
            </time>
          )}
        </div>
      </div>
      <div className="region-signals">
        {signals.map((signal, index) => (
          <span key={index}>{signal}</span>
        ))}
      </div>
      <div className="triage-telemetry">
        {row?.telemetry && (
          <div className="util-pair">
            <MicroMeter label="CPU" value={row.telemetry.cpu_pct} />
            <MicroMeter label="MEM" value={row.telemetry.memory_pct} />
          </div>
        )}
      </div>
      <span className="triage-cta">
        {inspect ? w.regionInvestigate : w.openFleet}
        <ArrowRight size={13} />
      </span>
    </a>
  );
}

/** Keep the scale selection when the user opens a database and comes back. */
export function useRegionalPage(
  connections: WarehouseConnectionRef[],
  regions: Record<string, string>,
) {
  const [triageQuery, setTriageQuery] = useState("");
  const [triageMode, setTriageMode] = useState<"attention" | "all">("attention");
  const [scaleView, setScaleView] = useState<ScaleView>("cards");
  const [regionFilter, setRegionFilter] = useState<string | null>(null);
  const visibleConnections = useMemo(
    () =>
      connections.filter((c) => regionFilter === null || (regions[c.name] || "") === regionFilter),
    [connections, regions, regionFilter],
  );
  const visiblePage = useTablePage(visibleConnections, REGION_PAGE_SIZE);
  return {
    triageQuery,
    setTriageQuery,
    triageMode,
    setTriageMode,
    scaleView,
    setScaleView,
    regionFilter,
    setRegionFilter,
    visiblePage,
  };
}

type Selection = ReturnType<typeof useRegionalPage>;

function Triage({
  archives,
  selection,
  canInspect,
  asOf,
}: {
  archives: LoadedArchive[];
  selection: Selection;
  canInspect: Inspect;
  asOf: string;
}) {
  const { triageMode, setTriageMode, triageQuery, setTriageQuery } = selection;
  const entries = archives.flatMap(triageEntries);
  const query = triageQuery.trim().toLowerCase();
  const matches = query
    ? entries.filter((entry) =>
        [
          entry.name,
          entry.engine,
          entry.region,
          entry.connection.name,
          entry.row?.environment,
          ...entry.signals,
        ].some((value) => value?.toLowerCase().includes(query)),
      )
    : entries;
  const issues = matches.filter((entry) => entry.attention);
  const hasMoreResources = archives.some(({ report }) => report.next !== null);
  const totalRows = archives.reduce((sum, { report }) => sum + report.rows.length, 0);
  const selected = triageMode === "all" ? matches : issues;
  const page = useTablePage(selected.sort(compareEntries), TRIAGE_PAGE_SIZE);
  const search = (value: string) => {
    setTriageQuery(value);
    page.reveal(0);
  };
  const filter = (value: typeof triageMode) => {
    setTriageMode(value);
    page.reveal(0);
  };
  if (!entries.length) return null;
  return (
    <section className="panel region-triage" aria-label={w.regionTriage}>
      <header className="panel-head">
        <div>
          <h2>{w.regionTriage}</h2>
          {hasMoreResources && (
            <small>
              {w.shown} {totalRows}
            </small>
          )}
        </div>
        <div className="fleet-controls">
          <div className="search-box">
            <Search size={14} />
            <input
              value={triageQuery}
              placeholder={w.regionSearch}
              aria-label={w.regionSearch}
              onChange={(e) => search(e.target.value)}
            />
            {triageQuery && (
              <button
                type="button"
                className="clear-search"
                aria-label={w.resetSearch}
                onClick={() => search("")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="switcher">
            <button
              type="button"
              aria-pressed={triageMode === "attention"}
              onClick={() => filter("attention")}
            >
              {w.regionIssues} ({issues.length})
            </button>
            <button type="button" aria-pressed={triageMode === "all"} onClick={() => filter("all")}>
              {w.all}
            </button>
          </div>
        </div>
      </header>
      {page.rows.length ? (
        <div className="triage-feed">
          {page.rows.map((entry) => (
            <TriageLink key={entry.key} entry={entry} canInspect={canInspect} asOf={asOf} />
          ))}
        </div>
      ) : (
        <p className="notice">{triageMode === "all" ? w.noRows : w.regionEmpty}</p>
      )}
      {page.controls}
    </section>
  );
}

function ScaleControls({
  connections,
  regions,
  selection,
}: {
  connections: WarehouseConnectionRef[];
  regions: Record<string, string>;
  selection: Selection;
}) {
  const { regionFilter, setRegionFilter, scaleView, setScaleView, visiblePage } = selection;
  const counts = new Map<string, number>();
  for (const { name } of connections) {
    const region = regions[name] || "";
    counts.set(region, (counts.get(region) ?? 0) + 1);
  }
  const filter = (value: string | null, label: string, count: number) => (
    <button
      key={JSON.stringify(value)}
      type="button"
      className="chip"
      data-active={regionFilter === value}
      aria-pressed={regionFilter === value}
      onClick={() => {
        visiblePage.reveal(0);
        setRegionFilter(value);
      }}
    >
      {label} ({count})
    </button>
  );
  return (
    <div className="scale-units-toolbar">
      {counts.size > 1 && (
        <div className="filter-chips" role="group" aria-label={w.regionFilter}>
          {filter(null, w.allRegions, connections.length)}
          {[...counts].map(([value, count]) => filter(value, value || w.unassignedRegion, count))}
        </div>
      )}
      <div className="switcher" role="group" aria-label={w.regionLayout}>
        <button
          type="button"
          aria-pressed={scaleView === "cards"}
          onClick={() => setScaleView("cards")}
        >
          <LayoutGrid size={13} />
          {w.cardsView}
        </button>
        <button
          type="button"
          aria-pressed={scaleView === "table"}
          onClick={() => setScaleView("table")}
        >
          <List size={13} />
          {w.matrixView}
        </button>
      </div>
    </div>
  );
}

export function RegionalFleet({
  connections,
  regions,
  pages,
  selection,
  canInspect,
}: {
  connections: WarehouseConnectionRef[];
  regions: Record<string, string>;
  pages: FleetPages;
  selection: Selection;
  canInspect: Inspect;
}) {
  useLocale();
  const { scaleView, visiblePage, regionFilter } = selection;
  const snapshot = useRegionalSnapshot(pages, visiblePage.rows);
  const loaded = visiblePage.rows.flatMap((connection) => {
    const report = snapshot.reports.get(archiveKey(connection));
    return report ? [{ connection, region: regions[connection.name], report }] : [];
  });
  const partial = loaded.some(({ report }) => incompleteDiscovery(report));
  const readCount = w.regionReadCount
    .replace("{loaded}", String(loaded.length))
    .replace("{total}", String(visiblePage.rows.length));
  const summaries = visiblePage.rows.map((connection) => (
    <ArchiveSummary
      key={archiveKey(connection)}
      connection={connection}
      region={regions[connection.name]}
      pages={pages}
      snapshot={snapshot}
      layout={scaleView}
    />
  ));
  return (
    <div className="regional-fleet">
      <header className="page-head">
        <div>
          <h1>{w.regionalFleet}</h1>
          <p>
            {w.asof} <time dateTime={snapshot.asOf}>{stamp(snapshot.asOf)}</time>
            {connections.length > 0 && <> · {readCount}</>}
            {partial && <span className="region-gap">{w.regionGaps}</span>}
          </p>
        </div>
        {connections.length > 0 && (
          <button type="button" className="button" onClick={pages.refresh}>
            <RefreshCw size={15} />
            {w.refresh}
          </button>
        )}
      </header>
      {connections.length > 1 && (
        <ScaleControls connections={connections} regions={regions} selection={selection} />
      )}
      {visiblePage.rows.length > 1 && (
        <PageSummary archives={loaded} expected={visiblePage.rows.length} />
      )}
      {!summaries.length ? (
        <p className="panel notice">
          <Database size={16} />
          {w.noRegionalFleets}
        </p>
      ) : scaleView === "cards" ? (
        <div className="region-grid">{summaries}</div>
      ) : (
        <section className="panel region-matrix">
          <div className="table-scroll">
            <table aria-label={w.scaleUnitsArchives}>
              <thead>
                <tr>
                  {[
                    w.scaleUnit,
                    w.regionCol,
                    w.resources,
                    w.incidents,
                    w.attention,
                    w.coverage,
                    w.observed,
                    w.openCol,
                  ].map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>{summaries}</tbody>
            </table>
          </div>
        </section>
      )}
      {visiblePage.controls}
      <Triage
        key={JSON.stringify([regionFilter, visiblePage.start])}
        archives={loaded}
        selection={selection}
        canInspect={canInspect}
        asOf={snapshot.asOf}
      />
    </div>
  );
}
