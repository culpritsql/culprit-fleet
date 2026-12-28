import type { Finding } from "../../../vendor/culprit/app/src/gen/Finding";
import type { DerivedCase, ParticipantStatement, QueryStat, Workload } from "../archiveTypes";

// The snapshot fixture has native statement and plan IDs. Bind a stored
// plan body only when the variant is explicit or the only measured plan.
export function identifyPlans(workload: Workload): Workload {
  for (const query of workload.queries) {
    const native = query.native_identity ?? { query_id: query.id, qualifiers: {} };
    query.native_identity = native;
    for (const variant of query.plans) {
      variant.native_identity ??= { plan_id: variant.id, query: native, qualifiers: {} };
    }
    const selected = query.plan_id
      ? query.plans.find((plan) => plan.id === query.plan_id)
      : query.plans.length === 1
        ? query.plans[0]
        : undefined;
    if (!selected || !query.plan) continue;
    query.plan_id = selected.id;
    query.native_plan_identity = selected.native_identity;
  }
  return workload;
}

function measuredStatement(row: QueryStat): ParticipantStatement {
  const identity = row.native_identity!;
  return {
    kind: "suffered",
    statement: {
      identity: { kind: "query-history", data: identity },
      sql: { state: "available", text: row.text, sha256: "withheld", redaction_version: 1 },
      query_hash: row.query_hash,
      code: null,
      history_name: null,
      object: null,
      observed_at: null,
      history: {
        kind: "exact",
        query: identity,
        plans: row.native_plan_identity
          ? [{ identity: row.native_plan_identity, link: "historical", plan_hash: null }]
          : [],
        evidence: [],
      },
    },
  };
}

export function indexFindingCase(
  template: DerivedCase,
  finding: Finding,
  workload: Workload,
): DerivedCase {
  const participants = template.participants;
  const statements = finding.queries.flatMap((ref) => {
    const row = workload.queries.find((q) => q.id === ref.id);
    return row?.native_identity ? [measuredStatement(row)] : [];
  });
  return {
    ...template,
    participants: {
      ...participants,
      entries: statements.length ? [{ ...participants.entries[0]!, statements }] : [],
      edges: [],
    },
  };
}
