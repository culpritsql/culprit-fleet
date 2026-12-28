import { useMemo, useState } from "react";
import { ArrowUpRight, Network } from "lucide-react";
import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import { clockRange } from "./ArchiveRange";
import { w } from "./i18n";
import { incidentPlanMatch, incidentPlans, type IncidentPlan } from "./incidentPlans";
import { useWindowPage, type InvestigationScope } from "./investigationReads";
import type { ArchiveRange } from "./navigation";
import { QueryInspectorDrawer } from "./QueryInspectorDrawer";
import { ReadProgress } from "./shared";
import { StatementSql } from "./workload/StatementDetails";
import { statementPopulation } from "./workload/ranking";

type Reader = InvestigationScope["windows"];
type Match = NonNullable<ReturnType<typeof incidentPlanMatch>>;
type Selection = {
  target: IncidentPlan;
  reader: Reader;
  sql: DerivedStatement["sql"];
  local?: Match;
};

function PlanDrawer({ selection, close }: { selection: Selection; close: () => void }) {
  const { reader, target, sql, local } = selection;
  const page = useWindowPage(local ? undefined : reader, target.range, "workload");
  const report = page.status === "ready" ? page.value : undefined;
  const match = useMemo(() => {
    if (local) return local;
    if (report) return incidentPlanMatch(report, reader.owner, target);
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

  // An incident can show representative SQL for a whole family. Only the
  // matched definition below can supply the selected member's copy action.
  if (!match) {
    const { identity } = target;
    const label = w.planId + " " + identity.plan_id;
    return (
      <QueryInspectorDrawer
        title={label + " · " + w.statement + " " + identity.query.query_id}
        onClose={close}
      >
        <div className="query-drawer-body query-drawer-unified">
          <StatementSql
            label={w.incidentSql}
            allowCopy={false}
            cut={sql.state === "available" && sql.is_cut}
            sql={sql.state === "available" ? sql.text : ""}
            source={clockRange(target.range)}
          />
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
    target.link === "running"
      ? w.incidentPlanRunning + " · " + w.planId + " " + target.identity.plan_id
      : w.incidentPlanMember;
  return (
    <QueryInspectorDrawer
      queries={[query]}
      selectedIndex={0}
      initialPlanId={variant}
      outcomes={match.outcomes}
      archive={archive}
      source={clockRange(section) + " · " + note}
      totals={totals}
      onClose={close}
    />
  );
}

/** One outstanding selection per case. Pin the initiating reader and cutoff
 * across Live ticks. An archive change or a different case drops the selection. */
export function useIncidentPlanLinks(
  windows: Reader,
  range: ArchiveRange,
  native?: WarehouseWindowReport | null,
) {
  const [picked, pick] = useState<Selection | null>(null);
  const selected = picked?.reader.owner === windows.owner ? picked : null;
  const close = () => pick(null);
  const open = (target: IncidentPlan, sql: DerivedStatement["sql"]) =>
    pick({
      target,
      sql,
      reader: windows,
      local: native ? incidentPlanMatch(native, windows.owner, target) : undefined,
    });

  function links(statement: DerivedStatement) {
    return incidentPlans(statement, range).map((target) => {
      const { identity } = target;
      return (
        <button
          type="button"
          className="chip query-inspect-btn"
          key={JSON.stringify(identity)}
          onClick={() => open(target, statement.sql)}
        >
          <Network size={12} />
          {w.incidentPlanOpen} {identity.plan_id} · {w.statement} {identity.query.query_id}
          <ArrowUpRight size={12} />
        </button>
      );
    });
  }
  const drawer = selected && <PlanDrawer selection={selected} close={close} />;
  return { links, drawer, close };
}
