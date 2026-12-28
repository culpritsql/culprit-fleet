import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { NativePlanIdentity } from "../../vendor/culprit/app/src/gen/NativePlanIdentity";
import type { NativeQueryIdentity } from "../../vendor/culprit/app/src/gen/NativeQueryIdentity";
import type { ArchiveScope } from "./api";
import { planReference, samePlanRecord } from "./planArchive";
import type { QueryStat } from "./archiveTypes";
import { sameQualifiers, sameQuery } from "./caseFacts";
import { acceptsIncidentRange } from "./investigationClock";
import type { ArchiveRange } from "./navigation";
import type { ArchivePage, RankingSection } from "./publishedPages";

type Period = Pick<ArchiveRange, "from" | "until">;

export type IncidentPlan = {
  identity: NativePlanIdentity;
  source?: string;
  range: ArchiveRange;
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
 * member's own periods at the incident's read cutoff, never at the current time. */
function recordedRange(periods: { interval: Period }[], cutoff: string): ArchiveRange | null {
  if (!periods.length) return null;
  let { from, until } = periods[0].interval;
  for (const { interval } of periods) {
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
export function incidentPlans({ history }: DerivedStatement, selection: ArchiveRange) {
  const targets: IncidentPlan[] = [];
  if (history?.kind !== "exact" && history?.kind !== "recorded") return targets;
  const sources = new Set(
    history.evidence
      .filter(({ stream }) =>
        ["query-runtime", "query-definitions", "plan-definitions"].includes(stream),
      )
      .map((ref) => ref.source_scope_id),
  );
  if (sources.size > 1) return targets;
  const [source] = sources;
  function add(
    query: NativeQueryIdentity,
    identity: NativePlanIdentity,
    range: ArchiveRange,
    link: IncidentPlan["link"],
  ) {
    if (!sameQuery(query, identity.query)) return;
    if (targets.some((item) => samePlan(item.identity, identity))) return;
    targets.push({ identity, source, range, link });
  }
  if (history.kind === "exact" && acceptsIncidentRange(selection)) {
    for (const { identity, link } of history.plans) add(history.query, identity, selection, link);
  } else if (history.kind === "recorded" && history.family.basis === "verified-definition") {
    for (const member of history.family.members) {
      const range = recordedRange(member.periods, selection.recorded_before);
      if (!range) continue;
      for (const plan of member.plans) add(member.query, plan, range, "recorded");
    }
  }
  return targets;
}

function populations(page: ArchivePage) {
  if ("published_view" in page) return page.published_view === "workload" ? page.data.sections : [];
  if (page.workload.kind !== "evaluated") return [];
  return page.workload.analysis.sections.map((section) => ({
    source: section.scope_id,
    ...section.observed,
    queries: section.analysis.workload?.queries ?? [],
    plan_references: section.plan_references,
  }));
}

function matchingVariant(query: QueryStat, identity: NativePlanIdentity) {
  const variants = query.plans.filter(
    (plan) => plan.native_identity && samePlan(identity, plan.native_identity),
  );
  if (variants.length > 1) return;
  const attached = query.native_plan_identity && samePlan(query.native_plan_identity, identity);
  const id = variants[0]?.id ?? (attached ? query.plan_id : undefined);
  if (!id || (attached && query.plan_id !== id)) return;
  if (id === query.plan_id && query.native_plan_identity && !attached) return;
  const named = query.plans.filter((plan) => plan.id === id);
  if (named.length > 1 || (named[0]?.native_identity && !variants.length)) return;
  return id;
}

type Population = Pick<RankingSection, "source" | "from" | "until" | "plan_references"> &
  Partial<Pick<RankingSection, "population" | "cohort" | "run_end">>;
type Candidate = { section: Population; query: QueryStat };

// The engine has already identified different outcomes. They must be the
// only dimension that changes, including in engines that add new qualifiers.
function differsOnlyByOutcome(left: Record<string, string>, right: Record<string, string>) {
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  let differences = 0;
  for (const key of keys) {
    if (!Object.hasOwn(right, key)) return false;
    if (left[key] !== right[key]) differences++;
  }
  return differences === 1;
}

function samePopulation(a: Population, b: Population) {
  return (
    a.source === b.source &&
    a.from === b.from &&
    a.until === b.until &&
    a.population &&
    b.population &&
    !a.population.original &&
    !b.population.original &&
    a.population.id === b.population.id &&
    sameQualifiers(a.population.qualifiers, b.population.qualifiers) &&
    a.cohort &&
    b.cohort &&
    !a.cohort.original &&
    !b.cohort.original &&
    a.cohort.id === b.cohort.id &&
    differsOnlyByOutcome(a.cohort.qualifiers, b.cohort.qualifiers)
  );
}

function sameDefinition(a: QueryStat, b: QueryStat) {
  return (
    a.id === b.id &&
    a.text === b.text &&
    a.text_is_cut === b.text_is_cut &&
    a.object_name === b.object_name
  );
}

function measuredVariant(
  { query, section }: Candidate,
  identity: NativePlanIdentity,
  variant: string,
) {
  if (query.plan_id === variant && query.plan) return;
  if (matchingVariant(query, identity) !== variant) return;
  const receipt = section.plan_references[variant];
  if (!receipt || receipt.source_scope_id !== section.source) return;
  const plan = query.plans.find((item) => item.id === variant);
  if (!plan?.native_identity || !samePlan(plan.native_identity, identity)) return;
  return { plan, receipt };
}

// Two execution outcomes can identify one diagram. Require an unambiguous
// row for each outcome and the same physical receipt, including its scope.
// Neither row's aggregate totals describe the other.
function sharedMeasurements(matches: Candidate[], identity: NativePlanIdentity, variant: string) {
  if (matches.length !== 2) return;
  const completed = matches.find((item) => item.section.run_end === "normal");
  const failed = matches.find((item) => item.section.run_end === "failed");
  if (!completed || !failed || !samePopulation(completed.section, failed.section)) return;
  if (!sameDefinition(completed.query, failed.query)) return;
  const normalRun = measuredVariant(completed, identity, variant);
  const failedRun = measuredVariant(failed, identity, variant);
  if (!normalRun || !failedRun || !samePlanRecord(normalRun.receipt, failedRun.receipt)) return;
  return { normal: normalRun.plan, failed: failedRun.plan };
}

export function incidentPlanMatch(page: ArchivePage, scope: ArchiveScope, target: IncidentPlan) {
  const { identity, source, range } = target;
  const matches = populations(page).flatMap((section) => {
    if (source !== undefined && source !== section.source) return [];
    const start = Date.parse(section.from);
    const end = Date.parse(section.until);
    if (!(start < end && start < Date.parse(range.until) && end > Date.parse(range.from)))
      return [];
    return section.queries
      .filter((query) => query.native_identity && sameQuery(identity.query, query.native_identity))
      .map((query) => ({ section, query }));
  });
  if (!matches.length) return;
  const [{ query, section }] = matches;
  const variant = matchingVariant(query, identity);
  if (!variant) return;
  const { connection, resource } = scope;
  const archive = { scope: { connection, resource }, references: section.plan_references };
  const inline = query.plan && query.plan_id === variant;
  const receipt = planReference(archive, variant);
  if (!inline && (!receipt || receipt.source_scope_id !== section.source)) return;
  const outcomes = matches.length > 1 ? sharedMeasurements(matches, identity, variant) : undefined;
  if (matches.length > 1 && !outcomes) return;
  return { query, archive, variant, section, outcomes };
}
