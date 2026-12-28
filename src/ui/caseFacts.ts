import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { NativeQueryIdentity } from "../../vendor/culprit/app/src/gen/NativeQueryIdentity";
import type { DerivedCase, Participant, ParticipantStatement, QueryStat } from "./archiveTypes";
import { w, type Words } from "./i18n";
import { evidenceKey } from "./evidenceIdentity";

export const attribution = {
  unestablished: "Cause unconfirmed",
  "actor-only": "Actor identified",
  ring: "Wait cycle",
  "candidates-only": "Candidates only",
  narrowed: "Possible statements narrowed down",
  "part-confirmed": "Responsible component identified",
  "statement-confirmed": "Statement confirmed",
} satisfies Record<DerivedCase["status"], string>;

const statementRole = {
  possible: "possibleStatement",
  suffered: "affectedStatement",
  current: "currentStatement",
  previous: "previousStatement",
  "in-ring": "waitCycleStatement",
  "in-line": "blockingWaitStatement",
  supported: "candidateStatement",
  disputed: "disputedStatement",
  responsible: "responsibleStatement",
} satisfies Record<ParticipantStatement["kind"] | "possible", keyof Words>;

/** Match AnsweredStatementKind::in_case. Proof for one wait may not settle the whole case. */
export function statementVerdict(status: DerivedCase["status"], item?: ParticipantStatement) {
  let kind: keyof typeof statementRole = item?.kind ?? "possible";
  if (status === "ring" && ["responsible", "supported", "disputed", "possible"].includes(kind)) {
    kind = "current";
  } else if (kind === "responsible" && status !== "statement-confirmed") {
    kind = "supported";
  }
  let label = w[statementRole[kind]];
  if (item) {
    const { sql, code } = statementOf(item);
    const batch =
      sql.state !== "available" &&
      code?.content.kind === "batch" &&
      code.content.text.state === "available";
    if (batch && kind === "supported") label = w.candidateBatch;
    if (batch && kind === "in-ring") label = w.waitCycleBatch;
    if (
      kind === "responsible" &&
      item.kind === "responsible" &&
      item.statement.proof.kind === "measured-work"
    ) {
      label = w.measuredStatement;
    }
  }
  return { kind, label };
}

export function statementOf(item: ParticipantStatement): DerivedStatement {
  return item.kind === "responsible" || item.kind === "disputed"
    ? item.statement.statement
    : item.statement;
}

export function participantName({ actor }: Participant) {
  switch (actor?.kind) {
    case "activity":
      return `Session ${actor.data.session.id}`;
    case "shared":
      return `Session ${actor.data.key.session.id} on ${actor.data.member_id}`;
    case "wait-owner":
      if (actor.data.kind === "session") return `Session ${actor.data.id}`;
      if (actor.data.kind === "transaction") return `Transaction ${actor.data.native_id}`;
      return `Unknown owner ${actor.data.native_id}`;
    default:
      return "Measured work";
  }
}

function historyEvidence({ history }: DerivedStatement) {
  return history && "evidence" in history ? history.evidence : [];
}

/** Redacted digests can be identical. Keep every independently addressable original. */
export function caseEvidence({ participants }: DerivedCase): DiagnosticEvidenceRef[] {
  const links: DiagnosticEvidenceRef[] = [];
  for (const actor of participants.entries) {
    links.push(...actor.evidence, ...actor.sightings.map((seen) => seen.evidence));
    for (const item of actor.statements) {
      links.push(...historyEvidence(statementOf(item)));
      if (item.kind === "responsible" || item.kind === "disputed") {
        links.push(...item.statement.evidence);
      } else if (item.kind === "supported") {
        for (const { why } of item.support) {
          if ("evidence" in why) links.push(...why.evidence);
        }
      }
    }
    for (const group of actor.narrowed) {
      links.push(...group.evidence, ...group.statements.flatMap(historyEvidence));
    }
  }
  for (const source of [
    ...participants.edges,
    ...participants.shared_waits,
    ...participants.parts,
  ]) {
    links.push(...source.evidence);
  }
  return [...new Map(links.map((ref) => [evidenceKey(ref), ref])).values()];
}

export function sameQualifiers(
  left: NativeQueryIdentity["qualifiers"],
  right: NativeQueryIdentity["qualifiers"],
) {
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) && right[key] === value)
  );
}

export function sameQuery(left: NativeQueryIdentity, right: NativeQueryIdentity) {
  return left.query_id === right.query_id && sameQualifiers(left.qualifiers, right.qualifiers);
}

/** Keep the native Top SQL action for a named query without a named plan.
 * A failed plan lookup must never fall back to the query's default variant. */
export function queryOnlyLinks({ history, identity }: DerivedStatement): NativeQueryIdentity[] {
  if (history?.kind === "exact" && !history.plans.length) return [history.query];
  if (history?.kind === "recorded" && history.family.basis === "verified-definition") {
    return history.family.members
      .filter((member) => !member.plans.length)
      .map((member) => member.query);
  }
  if (!history && (identity?.kind === "query-history" || identity?.kind === "statement-counters")) {
    return [identity.data];
  }
  return [];
}

/** Only an unambiguous archive identity can link a named history member to a workload row. */
export function workloadIndex(
  target: NativeQueryIdentity,
  queries: QueryStat[],
): number | undefined {
  let match: number | undefined;
  for (const [index, { native_identity }] of queries.entries()) {
    if (!native_identity || !sameQuery(target, native_identity)) continue;
    if (match !== undefined) return;
    match = index;
  }
  return match;
}

/** Never promote a waiting statement, a candidate or another sample's blocker in a handoff. */
export function attributionSummary(answer: DerivedCase, includeSql = false): string {
  const details = [
    `${attribution[answer.status]} · ${answer.confidence.level} confidence`,
    answer.headline?.text,
    ...answer.confidence.reasons.map((reason) => reason.text),
    ...answer.claims.map((claim) => `${claim.kind} — ${claim.text.text}`),
  ];
  for (const actor of answer.participants.entries) {
    const roles = [...new Set(actor.roles.flatMap((at) => at.roles))];
    details.push(
      [participantName(actor), actor.client?.application, ...roles].filter(Boolean).join(" · "),
    );
    if (!includeSql) continue;
    for (const item of actor.statements) {
      const { sql } = statementOf(item);
      if (sql.state !== "available") continue;
      const { label } = statementVerdict(answer.status, item);
      details.push(`${label}${sql.is_cut ? " (partial)" : ""}\n${sql.text}`);
    }
  }
  return details.filter(Boolean).join("\n");
}
