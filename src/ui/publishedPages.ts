import type { WaitClass } from "../../vendor/culprit/app/src/gen/WaitClass";
import type { Severity } from "../../vendor/culprit/app/src/gen/Severity";
import type { StatementComparison } from "./StatementChanges";
import type { StatementOrigin } from "../../vendor/culprit/app/src/gen/StatementOrigin";
import type { NativeIdentity } from "../../vendor/culprit/app/src/gen/NativeIdentity";
import type { CollectedWindowSection, DerivedCase, ParticipantStatement, QueryStat } from "./archiveTypes";
import type { WarehouseWindowReport } from "../../vendor/culprit/packages/culprit-archive-client/src";
import type { ChangeEvent } from "../../vendor/culprit/app/src/gen/ChangeEvent";
import type { TableStat } from "../../vendor/culprit/app/src/gen/TableStat";
import type { IndexStat } from "../../vendor/culprit/app/src/gen/IndexStat";
import type { ForeignKey } from "../../vendor/culprit/app/src/gen/ForeignKey";
import type { WindowSchemaCatalog } from "../../vendor/culprit/app/src/gen/WindowSchemaCatalog";
import type { WindowTelemetry } from "../../vendor/culprit/app/src/gen/WindowTelemetry";

export type PublicationCoverage = {
  source: string;
  family?: "retained-samples" | "activity" | "retained-events" | "wait-counters";
  captures: number;
  rows: number;
  first: string;
  last: string;
  complete: boolean;
};

export type DatabaseOperations = {
  observed_at: string;
  files: {
    name: string;
    kind: "data" | "log" | "temp" | "other";
    description: string | null;
    basis: "allocated" | "container-used" | "snapshot-maximum" | "unknown";
    bytes: string;
    used_bytes: string | null;
    state: string | null;
  }[];
  allocations: {
    name: string | null;
    kind: "data" | "log";
    total_bytes: string | null;
    used_bytes: string | null;
    limit_bytes: string | null;
    growth_enabled: boolean | null;
  }[];
  log_usage_denied: boolean;
  queues: {
    kind: "memory-grants" | "compilation-requests" | "worker-tasks";
    count: string;
    minimum_wait_ms: number;
    longest_wait_ms: string | null;
  }[];
  version_store: {
    off_row_kibibytes: string | null;
    online_index_kibibytes: string | null;
    aborted_transactions: string | null;
  } | null;
};

export type QueryInterval = {
  from: string;
  until: string;
  runtime: { executions: number; duration_ms: number } | null;
  waits: { name: string; class: WaitClass | null; ms: number }[] | null;
};

export type QueryTotals = {
  intervals: QueryInterval[];
  incomplete: boolean;
  latest_interval?: Pick<QueryInterval, "from" | "until">;
};

export type SignalPage = {
  telemetry: WindowTelemetry;
  wait_reset_unknown?: boolean;
  partial: boolean;
  coverage: PublicationCoverage[];
  deadlocks: { at: string; processes: number; victims: number; resources: number }[];
};

// Shared by the compact ADX projection and the verified catalog.
type Table = Pick<
  TableStat,
  | "schema"
  | "name"
  | "rows"
  | "data_bytes"
  | "index_bytes"
  | "has_primary_key"
  | "is_heap"
  | "seq_scans"
  | "index_scans"
  | "dead_rows"
  | "forwarded_records"
  | "partition_of"
>;
export type CatalogIndex = Pick<
  IndexStat,
  | "schema"
  | "table"
  | "name"
  | "kind"
  | "columns"
  | "include"
  | "filter"
  | "is_unique"
  | "is_primary_key"
  | "is_exclusion"
  | "is_clustered"
  | "is_disabled"
  | "state"
  | "maintained"
  | "size_bytes"
  | "reads"
  | "writes"
  | "seeks"
  | "scans"
  | "lookups"
  | "unread_days"
  | "partition_of"
> &
  Partial<Pick<IndexStat, "native">>;
type Reference = Pick<
  ForeignKey,
  "schema" | "table" | "columns" | "ref_schema" | "ref_table" | "ref_columns"
>;
export type Catalog = Pick<WindowSchemaCatalog, "observed_at" | "columns" | "missing_indexes"> & {
  tables: Table[];
  indexes: CatalogIndex[];
  foreign_keys?: Reference[];
};
export type CatalogPage = { schema: Catalog; limitations: string[] };

export type PublishedChange = Pick<
  ChangeEvent<unknown>,
  "id" | "kind" | "at" | "source" | "minor"
> &
  Partial<Pick<ChangeEvent<unknown>, "action" | "after" | "until">> & { title: string; detail?: string | null };

export type FindingStatements = {
  status: DerivedCase["status"];
  entries: { item: ParticipantStatement; label?: string }[];
};

export type AdvisorPage = {
  recorded_at: string | null;
  partial: boolean;
  findings_incomplete: boolean;
  changes_incomplete: boolean;
  findings_total: number;
  changes_total: number;
  findings_assessed: boolean;
  changes_compared: boolean;
  inactive_findings: number;
  findings: {
    id: string;
    title: string;
    summary: string;
    category: string;
    severity: Severity;
    action: string | null;
    verification: string[];
    statements?: FindingStatements;
  }[];
  changes: PublishedChange[];
};

export type ExecutionOutcome = "normal" | "failed";

export type RankingSection = {
  run_end?: ExecutionOutcome;
  source: string;
  cohort: NativeIdentity;
  population?: NativeIdentity | null;
  from: string;
  until: string;
  queries: QueryStat[];
  labels: Record<string, string>;
  origins: Record<string, StatementOrigin>;
  comparison: StatementComparison | null;
  plan_references: CollectedWindowSection["plan_references"];
};

export type Rankings = {
  sections: RankingSection[];
  partial: boolean;
  intervals: number;
  unranked: number;
  latest_interval?: { from: string; until: string };
  earlier_until?: string;
  oversized?: boolean;
};

type PublishedPage =
  | { published_view: "workload"; data: Rankings }
  | { published_view: "advisors"; data: AdvisorPage }
  | { published_view: "signals"; data: SignalPage }
  | { published_view: "query-totals"; data: QueryTotals }
  | { published_view: "operations"; data: DatabaseOperations | null }
  | { published_view: "schema"; data: CatalogPage };

export type ArchivePage = WarehouseWindowReport | (PublishedPage & { database_name?: string });

export function verifiedPage(page: ArchivePage | null) {
  return page && !("published_view" in page) ? page : null;
}

export function signalsFor(page: ArchivePage | null) {
  return page && "published_view" in page && page.published_view === "signals" ? page.data : null;
}

export function advisorsFor(page: ArchivePage | null) {
  return page && "published_view" in page && page.published_view === "advisors" ? page.data : null;
}
