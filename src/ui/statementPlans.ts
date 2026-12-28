import type { NativePlanIdentity } from "../../vendor/culprit/app/src/gen/NativePlanIdentity";
import type { ArchiveScope } from "./api";
import { planReference, samePlanRecord, type PlanArchive } from "./planArchive";
import type { PlanVariant, QueryStat } from "./archiveTypes";
import { sameQualifiers, sameQuery } from "./caseFacts";
import type { ArchivePage, RankingSection } from "./publishedPages";
import { readKey } from "./evidenceIdentity";
import { samePlan, type MeasuredQuery, type StatementTarget } from "./statementTargets";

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
type Candidate = { section: Population & Pick<RankingSection, "queries">; query: QueryStat };
type Match = Candidate & {
  archive: PlanArchive;
  variant: string | null;
  outcomes?: { normal: PlanVariant; failed: PlanVariant };
};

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

// This identifies the query's measured plans, not a plan implicated by the
// diagnosis. A second variant requires the user to choose one explicitly.
function measuredPlans(
  { query, section }: Candidate,
  target: MeasuredQuery,
  scope: ArchiveScope,
): Match | undefined {
  if (
    query.id !== target.definition ||
    Date.parse(section.from) !== Date.parse(target.range.from) ||
    Date.parse(section.until) !== Date.parse(target.range.until)
  )
    return;
  const archive: PlanArchive = { scope, references: {} };
  const references = { scope, references: section.plan_references };
  for (const plan of query.plans) {
    const identity = plan.native_identity;
    if (!identity || !sameQuery(target.query, identity.query)) continue;
    if (matchingVariant(query, identity) !== plan.id) continue;
    const receipt = planReference(references, plan.id);
    if (!receipt || readKey(receipt) !== target.capture) continue;
    archive.references[plan.id] = receipt;
  }
  if (!Object.keys(archive.references).length) return;
  const variant = query.plans.length === 1 ? query.plans[0].id : null;
  return { query, section, archive, variant };
}

export function matchStatementPlan(
  page: ArchivePage,
  scope: ArchiveScope,
  target: StatementTarget,
): Match | undefined {
  const { source, range } = target;
  const requested = target.link === "measured" ? target.query : target.identity.query;
  const matches = populations(page).flatMap((section) => {
    if (source !== undefined && source !== section.source) return [];
    const start = Date.parse(section.from);
    const end = Date.parse(section.until);
    if (!(start < end && start < Date.parse(range.until) && end > Date.parse(range.from)))
      return [];
    return section.queries
      .filter((query) => query.native_identity && sameQuery(requested, query.native_identity))
      .map((query) => ({ section, query }));
  });
  if (!matches.length) return;
  if (target.link === "measured") {
    if (matches.length !== 1) return;
    return measuredPlans(matches[0], target, {
      connection: scope.connection,
      resource: scope.resource,
    });
  }
  const { identity } = target;
  const [{ query, section }] = matches;
  const variant = matchingVariant(query, identity);
  if (!variant) return;
  const { connection, resource } = scope;
  const archive = { scope: { connection, resource }, references: section.plan_references };
  const inline = query.plan && query.plan_id === variant;
  const receipt = planReference(archive, variant);
  if (!inline && (!receipt || receipt.source_scope_id !== section.source)) return;
  if (target.captures && (!receipt || !target.captures.has(readKey(receipt)))) return;
  const outcomes = matches.length > 1 ? sharedMeasurements(matches, identity, variant) : undefined;
  if (matches.length > 1 && !outcomes) return;
  return { query, archive, variant, section, outcomes };
}
