import type { Plan } from "../../../vendor/culprit/app/src/gen/Plan";
import type { WarehouseArtifactQuery } from "../../../vendor/culprit/app/src/gen/WarehouseArtifactQuery";
import type { WarehouseArtifactReport } from "../../../vendor/culprit/app/src/gen/WarehouseArtifactReport";
import type { WarehouseFleetRow } from "../../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { Workload } from "../archiveTypes";
import { samePlanRecord, type PlanArchive } from "../planArchive";

type Definition = { id: string; plan: Plan };

// Use the same definition IDs for rankings and reads. An unattributed body cannot
// identify one of several variants and the demo must never guess by position.
function definitions(workload: Workload) {
  const bodies: Definition[] = [];
  const seen = new Set<string>();
  for (const row of workload.queries) {
    for (const variant of row.plans) {
      if (seen.has(variant.id)) throw new Error("Repeated plan ID in the demo database");
      seen.add(variant.id);
      const plan =
        variant.id === row.plan_id
          ? row.plan
          : variant.id === row.plan_history?.captured_plan_id
            ? row.plan_history.captured_plan
            : undefined;
      if (plan) bodies.push({ id: variant.id, plan });
    }
  }
  return bodies;
}

export function demoPlans(row: WarehouseFleetRow, workload: Workload) {
  const { database, namespace_id } = row.selector;
  const scope = database;
  const plans = definitions(workload);
  const references: PlanArchive["references"] = {};
  for (const [ordinal, { id }] of plans.entries()) {
    references[id] = {
      capture: { observation_id: database, revision: null },
      source_scope_id: scope,
      stream: "plan-definitions",
      native_key: { kind: "plan-definition", data: id },
      batch_id: namespace_id,
      record_id: ordinal.toString(16).padStart(64, "0"),
      representation_version: 2,
      row_ordinal: ordinal,
    };
  }
  return { scope, references, plans, row, workload };
}

export function readDemoPlans(
  query: WarehouseArtifactQuery,
  archive?: ReturnType<typeof demoPlans>,
): WarehouseArtifactReport {
  const records: WarehouseArtifactReport["records"] = [];
  const gaps: WarehouseArtifactReport["gaps"] = [];
  for (const reference of query.references) {
    const entry = archive?.plans[reference.row_ordinal];
    if (
      !archive ||
      !entry ||
      !samePlanRecord(archive.references[entry.id], reference) ||
      query.text.kind !== "complete" ||
      query.expected_sql_sha256 != null
    ) {
      gaps.push({ kind: "no-definition-payload", reference });
      continue;
    }
    const { row, workload } = archive;
    const { plan } = entry;
    records.push({
      reference,
      engine: row.engine,
      scope: { kind: "database", database: row.selector.database, label: row.database_name },
      source: workload.source,
      native_clock: { kind: "unknown" },
      collected_from: workload.window_start!,
      collected_until: workload.window_end!,
      linked_from: [],
      artifacts: [
        {
          location: "/plan",
          kind: "plan",
          label: entry.id,
          plan,
          matches_requested_sql: false,
          payload: {
            kind: "complete",
            payload: plan.raw
              ? { state: "available", text: plan.raw, sha256: "withheld", redaction_version: 1 }
              : { state: "unavailable", reason: "not-collected" },
          },
          limitations: [],
        },
      ],
    });
  }
  return {
    query,
    records,
    gaps,
    qualifications: [],
    archive_work: {
      selected_rows: query.references.length,
      returned_rows: records.length,
      queries: 0,
      pages: 0,
      response_bytes: 0n,
      expanded_bytes: 0n,
      proof_bytes: 0n,
      recovery_objects: 0,
      recovery_bytes: 0n,
    },
  };
}
