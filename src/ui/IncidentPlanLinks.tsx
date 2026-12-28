import { ArrowUpRight, Network } from "lucide-react";
import type { DerivedStatement } from "../../vendor/culprit/app/src/gen/DerivedStatement";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import { w } from "./i18n";
import type { InvestigationScope } from "./investigationReads";
import type { ArchiveRange } from "./navigation";
import { useStatementInspector } from "./StatementInspector";
import { statementPlans } from "./statementTargets";

export function useIncidentPlanLinks(
  windows: InvestigationScope["windows"],
  range: ArchiveRange,
  native?: WarehouseWindowReport | null,
) {
  const { inspect, drawer, close } = useStatementInspector(windows, native);

  function links(statement: DerivedStatement) {
    return statementPlans(statement, range).map((target) => {
      const { identity } = target;
      const name = identity.plan_id + " · " + w.statement + " " + identity.query.query_id;
      const title = w.planId + " " + name;
      return (
        <button
          type="button"
          className="chip query-inspect-btn"
          key={JSON.stringify(identity)}
          onClick={() => inspect({ kind: "incident", target, sql: statement.sql, title })}
        >
          <Network size={12} />
          {w.incidentPlanOpen} {name}
          <ArrowUpRight size={12} />
        </button>
      );
    });
  }
  return { links, drawer, close };
}
