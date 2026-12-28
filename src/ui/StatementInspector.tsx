import { useMemo, useState } from "react";
import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import { clockRange } from "./ArchiveRange";
import { w } from "./i18n";
import { matchStatementPlan } from "./statementPlans";
import type { StatementPlan, StatementTarget } from "./statementTargets";
import { useWindowPage, type InvestigationScope } from "./investigationReads";
import { QueryInspectorDrawer } from "./QueryInspectorDrawer";
import { ReadProgress } from "./shared";
import { StatementSql } from "./workload/StatementDetails";
import { statementPopulation } from "./workload/ranking";

type Reader = InvestigationScope["windows"];
type Match = NonNullable<ReturnType<typeof matchStatementPlan>>;
type Sql = DerivedStatement["sql"];
export type FindingInspection = {
  kind: "finding";
  target?: StatementTarget;
  sql: Sql;
  title: string;
  role: string;
  representative: boolean;
};

type Inspection =
  { kind: "incident"; target: StatementPlan; sql: Sql; title: string } | FindingInspection;

type Selection = Inspection & { reader: Reader; local?: Match };

function SqlPreview({ selection }: { selection: Selection }) {
  const { sql, target } = selection;
  return (
    <StatementSql
      label={selection.kind === "finding" ? selection.role : w.incidentSql}
      allowCopy={selection.kind === "finding" && !selection.representative}
      cut={sql.state === "available" && sql.is_cut}
      sql={sql.state === "available" ? sql.text : ""}
      source={target && clockRange(target.range)}
    />
  );
}

function findingNote(target: StatementTarget, role: string) {
  if (target.link === "running") return role + " · " + w.incidentPlanRunning;
  if (target.link === "historical") return role + " · " + w.historicalPlan;
  return role;
}

function PlanDrawer({
  selection,
  target,
  close,
}: {
  selection: Selection;
  target: StatementTarget;
  close: () => void;
}) {
  const { reader, local } = selection;
  const page = useWindowPage(local ? undefined : reader, target.range, "workload");
  const report = page.status === "ready" ? page.value : undefined;
  const match = useMemo(() => {
    if (local) return local;
    if (report) return matchStatementPlan(report, reader.owner, target);
  }, [local, report, reader, target]);
  const totals = useMemo(() => {
    if (!match || match.outcomes) return { totalTime: null, totalCpu: null, totalReads: null };
    const { totals } = statementPopulation(match.section.queries, undefined, "all", new Map());
    return {
      totalTime: totals.total_time_ms,
      totalCpu: totals.cpu_time_ms,
      totalReads: totals.logical_reads,
    };
  }, [match]);

  // A report can show representative SQL for a whole family. Only the
  // matched definition below can supply the selected member's copy action.
  if (!match) {
    return (
      <QueryInspectorDrawer title={selection.title} onClose={close}>
        <div className="query-drawer-body query-drawer-unified">
          <SqlPreview selection={selection} />
          {page.status === "loading" ? (
            <ReadProgress />
          ) : (
            <div className="drawer-status-msg">
              {page.status === "error" ? (
                <>
                  <p role="alert">{page.message}</p>
                  <button type="button" className="chip" onClick={page.retry}>
                    {w.retry}
                  </button>
                </>
              ) : (
                <p role="status">{w.incidentPlanMissing}</p>
              )}
            </div>
          )}
        </div>
      </QueryInspectorDrawer>
    );
  }
  const { query, variant, archive, section } = match;
  const note =
    selection.kind === "finding"
      ? findingNote(target, selection.role)
      : target.link === "running"
        ? w.incidentPlanRunning + " · " + w.planId + " " + target.identity.plan_id
        : w.incidentPlanMember;
  return (
    <QueryInspectorDrawer
      queries={[query]}
      selectedIndex={0}
      label={selection.kind === "finding" ? selection.title : undefined}
      initialPlanId={variant}
      outcomes={match.outcomes}
      archive={archive}
      source={clockRange(section) + " · " + note}
      totals={totals}
      onClose={close}
    />
  );
}

function Inspector({ selection, close }: { selection: Selection; close: () => void }) {
  if (selection.target) {
    return <PlanDrawer selection={selection} target={selection.target} close={close} />;
  }
  return (
    <QueryInspectorDrawer title={selection.title} onClose={close}>
      <div className="query-drawer-body query-drawer-unified">
        <SqlPreview selection={selection} />
      </div>
    </QueryInspectorDrawer>
  );
}

/** Pin the initiating reader and its cutoff across Live ticks. A change of
 * archive or database invalidates the selection. Only a click starts a read. */
export function useStatementInspector(windows: Reader, native?: WarehouseWindowReport | null) {
  const [picked, pick] = useState<Selection | null>(null);
  const selected = picked?.reader.owner === windows.owner ? picked : null;
  const close = () => pick(null);
  function inspect(selection: Inspection) {
    const { target } = selection;
    const local = native && target ? matchStatementPlan(native, windows.owner, target) : undefined;
    pick({ ...selection, reader: windows, local });
  }
  const drawer = selected && <Inspector selection={selected} close={close} />;
  return { inspect, drawer, close };
}
