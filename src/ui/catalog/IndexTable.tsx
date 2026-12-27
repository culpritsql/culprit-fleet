import { KeyRound } from "lucide-react";
import { w } from "../i18n";
import type { CatalogIndex } from "../publishedPages";
import { quantity } from "../shared";
import { useTablePage } from "../TablePage";
import { fmtBytes } from "./format";
import { CATALOG_PAGE_SIZE, indexSignal } from "./model";

function usageWarning(index: CatalogIndex) {
  switch (indexSignal(index)) {
    case "disabled":
      return { label: w.schemaDisabled, tone: "danger" };
    case "inactive":
      return { label: index.state?.replaceAll("-", " "), tone: "partial" };
    case "no-reads":
      return { label: w.schemaNoReads, tone: "stale" };
    case "lookups":
      return { label: "High key lookups", tone: "partial" };
    case "contention":
      return { label: "Lock contention", tone: "danger" };
    case null:
      return null;
  }
}

function IndexUsage({ index }: { index: CatalogIndex }) {
  const signal = usageWarning(index);
  if (signal)
    return (
      <span className={"status " + signal.tone}>
        <i />
        {signal.label}
      </span>
    );
  if (index.reads == null) return <span className="muted">{w.schemaUsageUnavailable}</span>;
  return <span className="category-pill">{index.reads === 0 ? w.schemaNoReads : w.schemaObserved}</span>;
}

function IndexRow({ index, showTable }: { index: CatalogIndex; showTable: boolean }) {
  return (
    <tr>
      <td>
        <div className="schema-idx-name">
          {index.is_primary_key && <KeyRound size={12} />}
          <strong>{index.name}</strong>
        </div>
        {showTable && (
          <small className="schema-sub-num">
            {index.schema}.{index.table}
          </small>
        )}
      </td>
      <td>
        <span className="category-pill">
          {index.is_clustered ? "CLUSTERED" : index.kind.toUpperCase()}
        </span>
        {index.is_unique && !index.is_primary_key && <span className="case-meta-pill">UNIQUE</span>}
      </td>
      <td className="schema-cols-cell">
        <code>({index.columns.join(", ")})</code>
        {index.include.length > 0 && (
          <span className="schema-inc-pill">INCLUDE ({index.include.join(", ")})</span>
        )}
        {index.filter && <span className="schema-filter-pill">WHERE {index.filter}</span>}
      </td>
      <td>{fmtBytes(index.size_bytes)}</td>
      <td>{quantity(index.reads)}</td>
      <td>{quantity(index.seeks)}</td>
      <td>{quantity(index.scans)}</td>
      <td>{quantity(index.lookups)}</td>
      <td>{quantity(index.writes)}</td>
      <td>
        <IndexUsage index={index} />
      </td>
    </tr>
  );
}

export function IndexTable({
  indexes,
  showTable = false,
}: {
  indexes: CatalogIndex[];
  showTable?: boolean;
}) {
  const page = useTablePage(indexes, CATALOG_PAGE_SIZE);
  return (
    <>
      <div className="table-scroll">
        <table className={showTable ? undefined : "schema-inner-table"}>
          <thead>
            <tr>
              <th>Index</th>
              <th>Type</th>
              <th>Key &amp; included columns</th>
              <th>Size</th>
              <th>{w.schemaReads}</th>
              <th>Seeks</th>
              <th>Scans</th>
              <th>Lookups</th>
              <th>Writes</th>
              <th>{w.schemaUsage}</th>
            </tr>
          </thead>
          <tbody>
            {page.rows.map((index) => (
              <IndexRow
                key={JSON.stringify([index.schema, index.table, index.name])}
                index={index}
                showTable={showTable}
              />
            ))}
          </tbody>
        </table>
      </div>
      {page.controls}
    </>
  );
}
