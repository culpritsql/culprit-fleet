import type { WarehouseIncidentView } from "../../vendor/culprit/app/src/gen/WarehouseIncidentView";
import type { IncidentReadReport } from "./archiveTypes";

export type RevisionStamp = Pick<
  IncidentReadReport["incidents"][number]["entry"],
  "revision_id" | "revision" | "lifecycle" | "recorded_at"
>;

// An index contains published revisions. Only a full archive read authenticates
// the chain of inputs behind each one and can report history and relationships.
export type IncidentIndex = Pick<
  IncidentReadReport,
  "database" | "from" | "until" | "recorded_before" | "incidents" | "discovery_complete"
> & { earlier?: Record<string, RevisionStamp[]> };

export type IncidentPage = {
  published_view: "incidents";
  database_name?: string;
  data: IncidentIndex;
};

export type IncidentView =
  | WarehouseIncidentView
  | { published_view: "incidents"; database_name?: string; report: IncidentIndex };
