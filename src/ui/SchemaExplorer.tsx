import { useMemo, useState } from "react";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUpAZ,
  ArrowUpWideNarrow,
  Database,
  Search,
  X,
} from "lucide-react";
import { fmtBytes, fmtCompactRows } from "./catalog/format";
import { IndexTable } from "./catalog/IndexTable";
import {
  catalogRows,
  catalogStats,
  type CatalogOrder,
  type CatalogStats,
  type ViewMode,
} from "./catalog/model";
import { TableList } from "./catalog/TableList";
import { getLocaleSpec, useLocale, w } from "./i18n";
import type { Catalog } from "./publishedPages";
import { SelectMenu } from "./SelectMenu";
import { stamp } from "./shared";
import "./schema-explorer.css";

function CatalogSort({
  order,
  mode,
  onChange,
}: {
  order: CatalogOrder;
  mode: ViewMode;
  onChange: (value: CatalogOrder) => void;
}) {
  const size = mode === "tables" ? w.schemaTableSpace : w.schemaIndexSpace;
  return (
    <SelectMenu<CatalogOrder>
      label={mode === "tables" ? w.catalogTableOrder : w.catalogIndexOrder}
      value={order}
      onChange={onChange}
      options={[
        {
          value: "largest",
          label: w.largestFirst,
          detail: size,
          icon: <ArrowDownWideNarrow size={15} />,
        },
        {
          value: "smallest",
          label: w.smallestFirst,
          detail: size,
          icon: <ArrowUpWideNarrow size={15} />,
        },
        { value: "ascending", label: w.nameAscending, icon: <ArrowDownAZ size={15} /> },
        { value: "descending", label: w.nameDescending, icon: <ArrowUpAZ size={15} /> },
      ]}
    />
  );
}

function CatalogTitle({ catalog }: { catalog: Catalog }) {
  return (
    <div className="panel-head-copy">
      <h2 className="icon-heading">
        <Database size={18} />
        Schema &amp; index catalog
      </h2>
      {catalog.observed_at && (
        <small>
          {w.schemaObserved} <time dateTime={catalog.observed_at}>{stamp(catalog.observed_at)}</time>
        </small>
      )}
    </div>
  );
}

function CatalogSummary({ stats }: { stats: CatalogStats }) {
  const { tables, indexes } = stats;
  return (
    <div className="ops-kpi-band schema-kpi-band">
      <div>
        <small>Cataloged tables &amp; rows</small>
        <strong>
          {tables.length} tables · {fmtCompactRows(stats.totalRows)} rows
        </strong>
      </div>
      <div>
        <small>Data / heap footprint</small>
        <strong>{fmtBytes(stats.totalDataBytes)}</strong>
      </div>
      <div>
        <small>Index storage ({indexes.length} indexes)</small>
        <strong>{fmtBytes(stats.totalIndexBytes)}</strong>
      </div>
      <div>
        <small>{w.schemaUsage}</small>
        <strong>
          {!indexes.length ? (
            "—"
          ) : !stats.measuredIndexes ? (
            w.schemaUsageUnavailable
          ) : (
            <>
              {w.schemaCounters} {stats.measuredIndexes} / {indexes.length}
            </>
          )}
        </strong>
      </div>
    </div>
  );
}

function CatalogFilters({
  mode,
  order,
  search,
  attentionOnly,
  attentionCount,
  onSort,
  onSearch,
  onAttention,
}: {
  mode: ViewMode;
  order: CatalogOrder;
  search: string;
  attentionOnly: boolean;
  attentionCount: number;
  onSort: (order: CatalogOrder) => void;
  onSearch: (search: string) => void;
  onAttention: (attentionOnly: boolean) => void;
}) {
  return (
    <div className="fleet-controls catalog-tools">
      <div className="search-box compact-search">
        <Search size={13} />
        <input
          value={search}
          placeholder="Filter tables, columns, indexes…"
          aria-label="Filter schema catalog"
          onChange={(e) => onSearch(e.target.value)}
        />
        {search && (
          <button
            type="button"
            className="clear-search"
            aria-label="Clear schema filter"
            onClick={() => onSearch("")}
          >
            <X size={12} />
          </button>
        )}
      </div>

      <CatalogSort order={order} mode={mode} onChange={onSort} />

      <div className="switcher" role="group" aria-label="Schema filter">
        <button type="button" aria-pressed={!attentionOnly} onClick={() => onAttention(false)}>
          All objects
        </button>
        <button type="button" aria-pressed={attentionOnly} onClick={() => onAttention(true)}>
          Needs attention ({attentionCount})
        </button>
      </div>
    </div>
  );
}

export function SchemaExplorer({ catalog }: { catalog: Catalog }) {
  if (catalog.tables.length || catalog.indexes.length) return <CatalogBrowser catalog={catalog} />;
  return (
    <section className="panel schema-explorer-panel">
      <header className="panel-head schema-explorer-head">
        <CatalogTitle catalog={catalog} />
      </header>
      <div className="empty-state-box" role="status">
        <p>{catalog.observed_at ? w.schemaEmpty : w.incompleteRead}</p>
      </div>
    </section>
  );
}

function CatalogBrowser({ catalog }: { catalog: Catalog }) {
  const { tables, indexes } = catalog;
  const [mode, setMode] = useState<ViewMode>(tables.length ? "tables" : "indexes");
  const [search, setSearch] = useState("");
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [order, setOrder] = useState<CatalogOrder>("largest");
  const locale = useLocale();
  const stats = useMemo(() => catalogStats(catalog), [catalog]);
  const query = search.trim().toLowerCase();
  const visible = useMemo(
    () => catalogRows(stats, { mode, query, attentionOnly, order }, getLocaleSpec(locale).htmlLang),
    [stats, mode, query, attentionOnly, order, locale],
  );
  const pageKey = JSON.stringify([query, attentionOnly, order]);

  return (
    <section className="panel schema-explorer-panel">
      <header className="panel-head schema-explorer-head">
        <CatalogTitle catalog={catalog} />

        <div className="switcher" role="group" aria-label="Catalog view">
          <button type="button" aria-pressed={mode === "tables"} onClick={() => setMode("tables")}>
            Tables ({tables.length})
          </button>
          <button type="button" aria-pressed={mode === "indexes"} onClick={() => setMode("indexes")}>
            Indexes ({indexes.length})
          </button>
        </div>
      </header>
      <CatalogSummary stats={stats} />
      <CatalogFilters
        mode={mode}
        order={order}
        search={search}
        attentionOnly={attentionOnly}
        attentionCount={mode === "tables" ? stats.attentionTables : stats.attentionIndexes}
        onSort={setOrder}
        onSearch={setSearch}
        onAttention={setAttentionOnly}
      />
      {visible.mode === "tables" ? (
        <TableList key={pageKey} tables={visible.rows} columnsKnown={catalog.columns !== undefined} />
      ) : visible.rows.length ? (
        <IndexTable key={pageKey} indexes={visible.rows} showTable />
      ) : (
        <div className="empty-state-box">
          <p>{w.schemaNoMatches}</p>
        </div>
      )}
    </section>
  );
}
