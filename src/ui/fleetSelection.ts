import type { WarehouseFleetCursor } from "../../vendor/culprit/app/src/gen/WarehouseFleetCursor";
import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { Engine } from "../../vendor/culprit/app/src/gen/Engine";
import { needsReview } from "./fleetCoverage";

export type SortMode = "attention" | "resource" | "utilization" | "incidents";

export interface FleetSelection {
  archive: string;
  generation: symbol;
  attention: boolean;
  search: string;
  envFilter: string | null;
  engineFilter: Engine | null;
  groupByPool: boolean;
  sort: SortMode;
  cursors: (WarehouseFleetCursor | null)[];
}

export type FleetPatch = Partial<Omit<FleetSelection, "archive" | "generation">>;
export type FleetChange = (patch: FleetPatch) => void;

export function currentSelection(
  previous: FleetSelection | null,
  archive: string,
  generation: symbol,
): FleetSelection {
  if (previous?.archive !== archive) {
    return {
      archive,
      generation,
      cursors: [null],
      attention: false,
      search: "",
      envFilter: null,
      engineFilter: null,
      groupByPool: false,
      sort: "attention",
    };
  }
  return previous.generation === generation
    ? previous
    : { ...previous, generation, cursors: [null] };
}

function warehouseOrder(sort: SortMode): "resource" | "attention" {
  return sort === "resource" ? "resource" : "attention";
}

export function warehouseSelection({ attention, sort, cursors }: FleetSelection) {
  return { attention, sort: warehouseOrder(sort), after: cursors.at(-1) ?? null };
}

// Every cursor belongs to one cutoff, filter and warehouse ordering.
// Local search, grouping and page-only sorts don't invalidate that cursor.
export function updateSelection(state: FleetSelection, patch: FleetPatch): FleetSelection {
  const next = { ...state, ...patch };
  const reset =
    next.attention !== state.attention || warehouseOrder(next.sort) !== warehouseOrder(state.sort);
  return reset ? { ...next, cursors: [null] } : next;
}

// Missing measurements sort after a measured zero.
function utilization(row: WarehouseFleetRow) {
  const values = [row.telemetry?.cpu_pct, row.telemetry?.memory_pct];
  const known = values.filter((value): value is number => Number.isFinite(value));
  return known.length ? Math.max(...known) : null;
}

function compareUtilization(a: WarehouseFleetRow, b: WarehouseFleetRow) {
  const left = utilization(a);
  const right = utilization(b);
  return left !== null && right !== null
    ? right - left
    : Number(right !== null) - Number(left !== null);
}

function matches(row: WarehouseFleetRow, search: string) {
  return (
    !search ||
    [
      row.database_name,
      row.connection_alias,
      row.environment,
      row.shared_group?.label,
      row.engine,
    ].some((field) => field?.toLowerCase().includes(search))
  );
}

export function selectedRows(
  rows: WarehouseFleetRow[],
  { envFilter, engineFilter, search, sort, attention }: FleetSelection,
) {
  const text = search.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      (!attention || needsReview(row)) &&
      (!envFilter || row.environment === envFilter) &&
      (!engineFilter || row.engine === engineFilter) &&
      matches(row, text),
  );
  if (sort === "utilization") visible.sort(compareUtilization);
  if (sort === "incidents") {
    visible.sort(
      (a, b) => b.active_incidents - a.active_incidents || b.high_findings - a.high_findings,
    );
  }
  return visible;
}

export function fleetOptions(rows: WarehouseFleetRow[]) {
  return {
    environments: [...new Set(rows.flatMap((row) => (row.environment ? [row.environment] : [])))],
    engines: [...new Set(rows.map((row) => row.engine))],
    pools: rows.some((row) => row.shared_group),
    utilization: rows.some((row) => utilization(row) !== null),
  };
}

export function commonEngine(rows: WarehouseFleetRow[]) {
  const engine = rows[0]?.engine;
  return engine && rows.every((row) => row.engine === engine) ? engine : null;
}

type RowGroup = { key: string; label: string | null; rows: WarehouseFleetRow[] };

export function groupRows(
  rows: WarehouseFleetRow[],
  byPool: boolean,
  ungrouped: string,
): RowGroup[] {
  if (!byPool) return [{ key: "all", label: null, rows }];
  const groups = new Map<string, RowGroup>();
  const standalone: WarehouseFleetRow[] = [];
  for (const row of rows) {
    const pool = row.shared_group;
    if (!pool) {
      standalone.push(row);
      continue;
    }
    const key = JSON.stringify([pool.member_kind, pool.member_id]);
    const group = groups.get(key) ?? {
      key,
      label: `${pool.label} (${pool.member_kind})`,
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  if (standalone.length) {
    groups.set("standalone", {
      key: "standalone",
      label: groups.size ? ungrouped : null,
      rows: standalone,
    });
  }
  return [...groups.values()];
}
