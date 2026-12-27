// Bind the reader's generic records once, using the concrete payloads served by the archive.
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { MssqlReport } from "../../vendor/culprit/app/src/gen/MssqlReport";
import type { WindowTelemetry } from "../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { JobExecutionIdentity } from "../../vendor/culprit/app/src/gen/JobExecutionIdentity";
import type { Changes as ChangeSet } from "../../vendor/culprit/app/src/gen/Changes";
import type { JobExecutionEvent as Execution } from "../../vendor/culprit/app/src/gen/JobExecutionEvent";

export type WindowOriginal = WarehouseWindowReport["originals"][number];
export type IncidentReadReport = WarehouseWindowReport["incidents"];
export type DerivedIncident = IncidentReadReport["incidents"][number];
export type DerivedCase = DerivedIncident["case"];
export type Participant = DerivedCase["participants"]["entries"][number];
export type ParticipantStatement = Participant["statements"][number];
export type WindowWorkload = WarehouseWindowReport["workload"];
export type CollectedQueryWindowAnalysis = Extract<
  WindowWorkload,
  { kind: "evaluated" }
>["analysis"];
export type CollectedWindowSection =
  CollectedQueryWindowAnalysis["sections"][number];
export type Workload = NonNullable<
  CollectedWindowSection["analysis"]["workload"]
>;
export type QueryStat = Workload["queries"][number];
export type PlanVariant = QueryStat["plans"][number];
export type BlockingReport = NonNullable<
  WindowTelemetry["activity"][number]["blocking"]
>;
export type BlockNode = NonNullable<
  BlockingReport["blocking"]
>["chains"][number]["tree"];
export type StorageReport = Extract<MssqlReport, { kind: "storage" }>["body"];
export type MemoryClerkReport = Extract<
  MssqlReport,
  { kind: "memory_clerks" }
>["body"];
export type CompletedSpillReport = NonNullable<
  WindowTelemetry["spills"]
>[number]["report"];
export type CompletedSpillEntry = CompletedSpillReport["entries"][number];
export type Changes = ChangeSet<JobExecutionIdentity>;
export type JobExecutionEvent = Execution<JobExecutionIdentity>;
