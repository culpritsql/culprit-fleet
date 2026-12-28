import { statementOf } from "./caseFacts";
import { sameDefinitionRecord } from "./evidenceIdentity";
import type { ArchiveRange } from "./navigation";
import type { FindingStatements } from "./publishedPages";
import {
  measuredQuery,
  samePlan,
  statementPlans,
  type StatementPlan,
  type StatementTarget,
} from "./statementTargets";

type Entry = FindingStatements["entries"][number];
type Action = Entry & { target?: StatementTarget };
type PlanAction = Entry & { target: StatementPlan };

function actionsFor(entry: Entry, range: ArchiveRange): Action[] {
  const statement = statementOf(entry.item);
  const plans = statementPlans(statement, range);
  if (plans.length) return plans.map((target) => ({ ...entry, target }));
  const target = measuredQuery(entry.item, range);
  return target || statement.sql.state === "available" ? [{ ...entry, target }] : [];
}

function hasPlan(action: Action): action is PlanAction {
  return !!action.target && action.target.link !== "measured";
}

// A sampled request and measured work can cite the very same definition.
// Native IDs alone can be reused, and a family can represent several queries.
function coversRequest(recorded: PlanAction, request: PlanAction) {
  if (
    recorded.item.kind !== request.item.kind ||
    !recorded.target.source ||
    recorded.target.source !== request.target.source ||
    !samePlan(recorded.target.identity, request.target.identity)
  )
    return false;
  const { history } = statementOf(recorded.item);
  const observed = statementOf(request.item);
  if (
    history?.kind !== "recorded" ||
    history.family.omitted ||
    history.family.members.length !== 1 ||
    observed.history?.kind !== "exact" ||
    !observed.observed_at
  )
    return false;
  const at = Date.parse(observed.observed_at);
  const [member] = history.family.members;
  if (
    !member.periods.some(
      ({ interval }) => Date.parse(interval.from) <= at && at < Date.parse(interval.until),
    )
  )
    return false;
  const definitions = history.evidence.filter((ref) => ref.stream === "query-definitions");
  const sampled = observed.history.evidence.filter((ref) => ref.stream === "query-definitions");
  return (
    definitions.length === 1 &&
    sampled.length === 1 &&
    sameDefinitionRecord(definitions[0], sampled[0])
  );
}

// Keep the report's precise period and capture guard when a request adds
// evidence of the running plan. Its SQL can fill a missing report preview.
function withRequest(recorded: PlanAction, request: PlanAction): PlanAction {
  const entry = statementOf(recorded.item).sql.state === "available" ? recorded : request;
  const target = recorded.target;
  return {
    ...entry,
    target: request.target.link === "running" ? { ...target, link: "running" } : target,
  };
}

export function findingStatementActions(entries: Entry[], range: ArchiveRange): Action[] {
  const actions = entries.flatMap((entry) => actionsFor(entry, range));
  const recorded = actions.filter(hasPlan).filter(({ target }) => target.link === "recorded");
  if (!recorded.length) return actions;

  const combined = new Map<PlanAction, PlanAction>();
  const merged = new Set<Action>();
  for (const action of actions) {
    if (!hasPlan(action) || action.target.link === "recorded") continue;
    const matches = recorded.filter((item) => coversRequest(item, action));
    if (matches.length !== 1) continue;
    const [match] = matches;
    combined.set(match, withRequest(combined.get(match) ?? match, action));
    merged.add(action);
  }
  return actions
    .filter((action) => !merged.has(action))
    .map((action) => (hasPlan(action) ? (combined.get(action) ?? action) : action));
}
