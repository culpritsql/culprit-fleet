import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { NativePlanIdentity } from "../../vendor/culprit/app/src/gen/NativePlanIdentity";
import type { NativeQueryIdentity } from "../../vendor/culprit/app/src/gen/NativeQueryIdentity";
import type { ParticipantStatement } from "./archiveTypes";
import { sameQualifiers, sameQuery } from "./caseFacts";
import { readKey } from "./evidenceIdentity";
import { acceptsIncidentRange } from "./investigationClock";
import type { ArchiveRange } from "./navigation";

type Period = Pick<ArchiveRange, "from" | "until">;

export type MeasuredQuery = {
  link: "measured";
  query: NativeQueryIdentity;
  definition: string;
  source: string;
  range: ArchiveRange;
  capture: string;
};

export type StatementTarget = StatementPlan | MeasuredQuery;

export type StatementPlan = {
  identity: NativePlanIdentity;
  source?: string;
  range: ArchiveRange;
  captures?: ReadonlySet<string>;
  link: "running" | "historical" | "recorded";
};

export function samePlan(left: NativePlanIdentity, right: NativePlanIdentity) {
  return (
    left.plan_id === right.plan_id &&
    sameQuery(left.query, right.query) &&
    sameQualifiers(left.qualifiers, right.qualifiers)
  );
}

/** Measured work can be published well after the period it describes. Open the
 * member's own periods at the report's read cutoff, never at the current time. */
function recordedRange(periods: Period[], cutoff: string): ArchiveRange | null {
  if (!periods.length) return null;
  let { from, until } = periods[0];
  for (const interval of periods) {
    const end = Date.parse(interval.until);
    if (!(Date.parse(interval.from) < end && end <= Date.parse(cutoff))) return null;
    if (Date.parse(interval.from) < Date.parse(from)) from = interval.from;
    if (Date.parse(interval.until) > Date.parse(until)) until = interval.until;
  }
  const range = { from, until, recorded_before: cutoff };
  return acceptsIncidentRange(range) ? range : null;
}

/** Only explicit query/plan pairs are actionable. In particular a shared
 * statement hash or the current default plan is never a substitute. */
export function statementPlans({ history }: DerivedStatement, selection: ArchiveRange) {
  const targets: StatementPlan[] = [];
  if (history?.kind !== "exact" && history?.kind !== "recorded") return targets;
  const references = history.evidence.filter(({ stream }) =>
    ["query-runtime", "query-definitions", "plan-definitions"].includes(stream),
  );
  const sources = new Set(references.map((ref) => ref.source_scope_id));
  // A later publication may replace an interval. Keep the capture that the
  // report actually cited, even if a different plan has reused a native ID.
  const captures =
    history.kind === "recorded" && references.length ? new Set(references.map(readKey)) : undefined;
  if (sources.size > 1) return targets;
  const [source] = sources;
  function add(
    query: NativeQueryIdentity,
    identity: NativePlanIdentity,
    range: ArchiveRange,
    link: StatementPlan["link"],
  ) {
    if (!sameQuery(query, identity.query)) return;
    if (targets.some((item) => samePlan(item.identity, identity))) return;
    targets.push({ identity, source, range, link, captures });
  }
  if (history.kind === "exact" && acceptsIncidentRange(selection)) {
    for (const { identity, link } of history.plans) add(history.query, identity, selection, link);
  } else if (history.kind === "recorded" && history.family.basis === "verified-definition") {
    for (const member of history.family.members) {
      const range = recordedRange(
        member.periods.map((p) => p.interval),
        selection.recorded_before,
      );
      if (!range) continue;
      for (const plan of member.plans) add(member.query, plan, range, "recorded");
    }
  }
  return targets;
}

/** A finding about measured work can name the exact definition without
 * blaming a plan. Reopen only the interval and capture supplying that work. */
export function measuredQuery(
  item: ParticipantStatement,
  selection: ArchiveRange,
): MeasuredQuery | undefined {
  if (item.kind !== "responsible" || item.statement.proof.kind !== "measured-work") return;
  const { statement, evidence, relations } = item.statement;
  if (statement.history || statement.identity?.kind !== "query-history") return;
  const [relation] = relations;
  if (relations.length !== 1 || relation.when.kind !== "measured") return;
  const range = recordedRange([relation.when], selection.recorded_before);
  if (!range) return;

  const definitions = evidence.filter((ref) => ref.stream === "query-definitions");
  const [definition] = definitions;
  if (definitions.length !== 1 || definition.native_key.kind !== "query-definition") return;
  const capture = readKey(definition);
  const runs = evidence.filter((ref) => ref.stream === "query-runtime");
  if (!runs.length || runs.some((ref) => readKey(ref) !== capture)) return;
  return {
    link: "measured",
    query: statement.identity.data,
    definition: definition.native_key.data,
    source: definition.source_scope_id,
    range,
    capture,
  };
}
