import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Columns3,
  Layers,
  Link2,
  Sparkles,
  TableProperties,
} from "lucide-react";
import { w } from "../i18n";
import { pct, quantity } from "../shared";
import { useTablePage } from "../TablePage";
import { fmtBytes, fmtCompactRows } from "./format";
import { IndexTable } from "./IndexTable";
import { CATALOG_PAGE_SIZE, type TableRow } from "./model";

function TableHeading({
  item,
  open,
  columnsKnown,
}: {
  item: TableRow;
  open: boolean;
  columnsKnown: boolean;
}) {
  const { table } = item;
  return (
    <div className="schema-tbl-ident">
      {open ? (
        <ChevronDown size={15} className="schema-chevron" />
      ) : (
        <ChevronRight size={15} className="schema-chevron" />
      )}
      <TableProperties size={15} className="schema-tbl-icon" />
      <div>
        <div className="schema-tbl-name-row">
          <strong>
            <span className="schema-prefix">{table.schema}.</span>
            {table.name}
          </strong>
          {table.is_heap ? (
            <span className="severity-pill sev-warn">HEAP</span>
          ) : table.has_primary_key ? (
            <span className="category-pill">PK</span>
          ) : (
            <span className="severity-pill sev-danger">NO PK</span>
          )}
          {table.partition_of && (
            <span className="case-meta-pill">partition of {table.partition_of}</span>
          )}
          {item.missingIndexes.length > 0 && (
            <span className="wait-pill wait-lock">
              <Sparkles size={11} />
              {item.missingIndexes.length} missing idx
            </span>
          )}
          {item.deadRowsWarning !== null && (
            <span className="wait-pill wait-io">
              <AlertTriangle size={11} />
              {pct(item.deadRowsWarning)} dead tuples
            </span>
          )}
        </div>
        <small>
          {columnsKnown && <>{item.columns.length} columns · </>}
          {item.indexes.length} indexes
          {item.foreignKeys.length > 0 ? ` · ${item.foreignKeys.length} foreign keys` : ""}
        </small>
      </div>
    </div>
  );
}

function TableMeasurements({ item }: { item: TableRow }) {
  const { table, dataPct } = item;
  return (
    <>
      <div className="schema-tbl-stat">
        <small>Rows</small>
        <strong>{fmtCompactRows(table.rows)}</strong>
      </div>

      <div className="schema-tbl-stat schema-size-cell">
        <small>Data / Index size</small>
        <strong>
          {fmtBytes(table.data_bytes)} / {fmtBytes(table.index_bytes)}
        </strong>
        {dataPct != null && (
          <div className="schema-split-bar" aria-hidden="true">
            <i className="seg-cpu" style={{ width: dataPct + "%" }} />
            <i className="seg-memory" style={{ width: 100 - dataPct + "%" }} />
          </div>
        )}
      </div>

      <div className="schema-tbl-stat">
        <small>{w.schemaIndexScans}</small>
        <strong>{quantity(table.index_scans)}</strong>
        {table.seq_scans != null && (
          <span className="schema-sub-num">
            {w.schemaSeqScans} {quantity(table.seq_scans)}
          </span>
        )}
      </div>
    </>
  );
}

function MissingIndexes({ indexes }: { indexes: TableRow["missingIndexes"] }) {
  if (!indexes.length) return null;
  return (
    <div className="schema-missing-banner">
      {indexes.map((index, position) => (
        <div key={position} className="schema-missing-item">
          <div className="schema-missing-head">
            <span className="severity-pill sev-warn">
              Optimizer missing index · {pct(index.avg_impact_pct)} est. impact
            </span>
            <small>
              {quantity(index.seeks)} would-be seeks · avg cost {index.avg_query_cost.toFixed(1)}
            </small>
          </div>
          <code>
            KEY ({[...index.equality, ...index.inequality].join(", ")})
            {index.include.length > 0 ? ` INCLUDE (${index.include.join(", ")})` : ""}
          </code>
        </div>
      ))}
    </div>
  );
}

function TableColumns({ item }: { item: TableRow }) {
  if (!item.columns.length) return null;
  const references = new Map<string, TableRow["foreignKeys"][number]>();
  for (const key of item.foreignKeys) {
    for (const column of key.columns) {
      if (!references.has(column)) references.set(column, key);
    }
  }
  return (
    <div className="schema-detail-section">
      <h4>
        <Columns3 size={14} />
        Columns &amp; foreign keys ({item.columns.length})
      </h4>
      <div className="schema-columns-grid">
        {item.columns.map((column) => {
          const reference = references.get(column.name);
          return (
            <div key={column.name} className="schema-col-chip">
              <div className="schema-col-top">
                <strong>{column.name}</strong>
                <code>{column.data_type}</code>
              </div>
              <div className="schema-col-meta">
                <span>{column.nullable ? "NULL" : "NOT NULL"}</span>
                {column.generated && <span>GENERATED</span>}
                {column.default && <span title={column.default}>DEFAULT {column.default}</span>}
                {reference && (
                  <span className="schema-fk-badge">
                    <Link2 size={10} />
                    {reference.ref_schema}.{reference.ref_table}({reference.ref_columns.join(",")})
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TableDetails({ item }: { item: TableRow }) {
  return (
    <div className="schema-table-detail">
      <MissingIndexes indexes={item.missingIndexes} />
      <div className="schema-detail-section">
        <h4>
          <Layers size={14} />
          Indexes on {item.table.schema}.{item.table.name} ({item.indexes.length})
        </h4>
        <IndexTable indexes={item.indexes} />
      </div>
      <TableColumns item={item} />
    </div>
  );
}

export function TableList({ tables, columnsKnown }: { tables: TableRow[]; columnsKnown: boolean }) {
  const page = useTablePage(tables, CATALOG_PAGE_SIZE);
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <>
      <div className="schema-table-list">
        {!tables.length && (
          <div className="empty-state-box">
            <p>No tables match the current filter.</p>
          </div>
        )}
        {page.rows.map((item) => {
          const open = expanded === item.key;
          return (
            <div key={item.key} className={`schema-table-card ${open ? "is-open" : ""}`}>
              <button
                type="button"
                className="schema-table-summary"
                aria-expanded={open}
                onClick={() => setExpanded(open ? null : item.key)}
              >
                <TableHeading item={item} open={open} columnsKnown={columnsKnown} />
                <TableMeasurements item={item} />
              </button>
              {open && <TableDetails item={item} />}
            </div>
          );
        })}
      </div>
      {page.controls}
    </>
  );
}
