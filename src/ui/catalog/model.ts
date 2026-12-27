import type { Catalog, CatalogIndex } from "../publishedPages";

export type ViewMode = "tables" | "indexes";
export type CatalogOrder = "largest" | "smallest" | "ascending" | "descending";
export const CATALOG_PAGE_SIZE = 10;
const DEAD_ROWS_PERCENT = 10;
const FORWARDED_RECORDS = 1_000;
const MIN_UNUSED_DAYS = 7;
const WRITE_THRESHOLD = 500;
const LOOKUP_THRESHOLD = 500;
const LOOKUPS_PER_SEEK = 0.25;
const LOCK_WAIT_THRESHOLD_MS = 1_000;

type IndexSignal = "disabled" | "inactive" | "no-reads" | "lookups" | "contention";

export function indexSignal(idx: CatalogIndex): IndexSignal | null {
  if (idx.is_disabled || idx.state === "disabled") {
    return "disabled";
  }
  if (idx.state && idx.state !== "active") {
    return "inactive";
  }
  // The provider owns total reads. SQL Server already includes seeks, scans
  // and lookups. A zero is an observation, never a lifetime verdict.
  if (
    !idx.is_primary_key &&
    !idx.is_unique &&
    !idx.is_exclusion &&
    !idx.partition_of &&
    idx.maintained !== false &&
    idx.reads === 0 &&
    idx.writes != null &&
    idx.writes > WRITE_THRESHOLD &&
    idx.unread_days != null &&
    idx.unread_days >= MIN_UNUSED_DAYS
  ) {
    return "no-reads";
  }
  if (
    idx.lookups != null &&
    idx.seeks != null &&
    idx.lookups > LOOKUP_THRESHOLD &&
    idx.lookups > idx.seeks * LOOKUPS_PER_SEEK
  ) {
    return "lookups";
  }
  const contention = idx.native?.engine === "mssql" ? idx.native.facts.contention : null;
  if (
    contention &&
    (contention.row_lock_wait_ms > LOCK_WAIT_THRESHOLD_MS ||
      contention.page_lock_wait_ms > LOCK_WAIT_THRESHOLD_MS)
  ) {
    return "contention";
  }
  return null;
}

function measuredTotal(values: (number | null)[]) {
  if (!values.length) return null;
  let total = 0;
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) return null;
    total += value;
  }
  return total;
}

function tableKey(schema: string, name: string) {
  return JSON.stringify([schema, name]);
}

function byTable<T extends { schema: string; table: string }>(rows: T[] = []) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = tableKey(row.schema, row.table);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function catalogStats(catalog: Catalog) {
  const { tables, indexes } = catalog;
  const indexesByTable = byTable(indexes);
  const columns = byTable(catalog.columns);
  const foreignKeys = byTable(catalog.foreign_keys);
  const missing = byTable(catalog.missing_indexes);
  const enriched = tables.map((table) => {
    const key = tableKey(table.schema, table.name);
    const tableIndexes = indexesByTable.get(key) ?? [];
    const missingIndexes = missing.get(key) ?? [];
    const deadRatio =
      table.dead_rows != null && table.rows != null && table.rows + table.dead_rows > 0
        ? (100 * table.dead_rows) / (table.rows + table.dead_rows)
        : null;
    const excessiveDeadRows = deadRatio !== null && deadRatio >= DEAD_ROWS_PERCENT;
    const needsAttention =
      !table.has_primary_key ||
      Boolean(table.is_heap) ||
      missingIndexes.length > 0 ||
      excessiveDeadRows ||
      (table.forwarded_records != null && table.forwarded_records > FORWARDED_RECORDS) ||
      tableIndexes.some(indexSignal);

    // Reserved bytes can include free space. A clustered index already
    // stores the data rows, so summing individual index sizes counts it twice.
    const { data_bytes: data, index_bytes: index } = table;
    const size = measuredTotal([data, index]);
    const dataPct = data != null && size != null && size > 0 ? (100 * data) / size : null;
    return {
      key,
      table,
      indexes: tableIndexes,
      missingIndexes,
      size,
      dataPct,
      needsAttention,
      deadRowsWarning: excessiveDeadRows ? deadRatio : null,
      columns: (columns.get(key) ?? []).sort((a, b) => a.ordinal - b.ordinal),
      foreignKeys: foreignKeys.get(key) ?? [],
    };
  });

  return {
    tables: enriched,
    indexes,
    totalRows: measuredTotal(tables.map((t) => t.rows)),
    totalDataBytes: measuredTotal(tables.map((t) => t.data_bytes)),
    totalIndexBytes: measuredTotal(tables.map((t) => t.index_bytes)),
    attentionTables: enriched.filter((item) => item.needsAttention).length,
    attentionIndexes: indexes.filter(indexSignal).length,
    measuredIndexes: indexes.filter((idx) => idx.reads != null).length,
  };
}

export type CatalogStats = ReturnType<typeof catalogStats>;
export type TableRow = CatalogStats["tables"][number];

type CatalogObject = { name: string; schema: string; table?: string };

function compareObjects(order: CatalogOrder, collator: Intl.Collator) {
  return (a: CatalogObject, b: CatalogObject, left: number | null, right: number | null) => {
    if (order === "largest" || order === "smallest") {
      // An unknown size is never a measured zero, in either direction.
      if (left == null || right == null) {
        if (left !== right) return left == null ? 1 : -1;
      } else if (left !== right) return order === "largest" ? right - left : left - right;
    }
    const compare = collator.compare;
    const byName =
      compare(a.name, b.name) || compare(a.schema, b.schema) || compare(a.table ?? "", b.table ?? "");
    return order === "descending" ? -byName : byName;
  };
}

function matchesTable(item: TableRow, search: string) {
  return (
    !search ||
    (item.table.schema + "." + item.table.name).toLowerCase().includes(search) ||
    item.indexes.some((index) => index.name.toLowerCase().includes(search)) ||
    item.columns.some((column) => column.name.toLowerCase().includes(search))
  );
}

function matchesIndex(index: CatalogIndex, search: string) {
  return (
    !search ||
    index.name.toLowerCase().includes(search) ||
    (index.schema + "." + index.table).toLowerCase().includes(search) ||
    index.columns.some((column) => column.toLowerCase().includes(search)) ||
    index.include.some((column) => column.toLowerCase().includes(search))
  );
}

type Selection = { mode: ViewMode; query: string; attentionOnly: boolean; order: CatalogOrder };

// Filtering returns a fresh array. Only sort the active view, never the source
// arrays or the indexes in the expanded table.
export function catalogRows(stats: CatalogStats, selection: Selection, locale: string) {
  const { mode, query, attentionOnly, order } = selection;
  const compare = compareObjects(order, new Intl.Collator(locale, { numeric: true }));
  if (mode === "tables") {
    const rows = stats.tables
      .filter((item) => (!attentionOnly || item.needsAttention) && matchesTable(item, query))
      .sort((a, b) => compare(a.table, b.table, a.size, b.size));
    return { mode, rows } as const;
  }
  const rows = stats.indexes
    .filter((index) => (!attentionOnly || indexSignal(index)) && matchesIndex(index, query))
    .sort((a, b) => compare(a, b, a.size_bytes, b.size_bytes));
  return { mode, rows } as const;
}
