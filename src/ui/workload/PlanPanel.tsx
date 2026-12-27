import { Suspense, useCallback, useState } from "react";
import { Database, GitCompareArrows, ListTree, Network, TableProperties } from "lucide-react";
import type { PlanLook } from "@culpritsql/plan-viewer";
import { api, useRead, type Plan } from "../api";
import type { QueryStat } from "../archiveTypes";
import { w } from "../i18n";
import { useTheme } from "../themes";
import { LazyPlanViewer, LazyPlanDiffViewer } from "../viewers";

type PlanMode = "single" | "diff";

const PLAN_LOOKS = [
  { look: "diagram", label: "inspectorDiagram", icon: Network },
  { look: "tree", label: "inspectorTree", icon: ListTree },
  { look: "operations", label: "inspectorOperators", icon: TableProperties },
  { look: "objects", label: "inspectorTables", icon: Database },
] as const;

function InlinePlanDiff({
  query,
  planA,
  planB,
  colorMode,
}: {
  query: QueryStat;
  planA: Plan;
  planB: Plan;
  colorMode: "light" | "dark";
}) {
  const historical = query.plan_history?.captured_plan_id;
  const nameA = historical ? w.historicalPlan + " (" + historical + ")" : w.historicalPlan;
  const nameB = w.inspectorCurrent;
  const load = useCallback(
    (signal: AbortSignal) => api.diffPlans(planA, planB, nameA, nameB, null, signal),
    [planA, planB, nameA, nameB],
  );
  const res = useRead(load);
  if (res.status !== "ready") {
    return (
      <p className="muted drawer-status-msg" role={res.status === "error" ? "alert" : "status"}>
        {res.status === "error" ? res.message : w.loading}
      </p>
    );
  }

  return (
    <Suspense
      fallback={
        <p className="muted drawer-status-msg" role="status">
          {w.loading}
        </p>
      }
    >
      <LazyPlanDiffViewer
        a={planA}
        b={planB}
        diff={res.value}
        nameA={nameA}
        nameB={nameB}
        queryB={query}
        theme={colorMode}
      />
    </Suspense>
  );
}

export function PlanPanel({
  query,
  selected,
  plan,
  archived,
}: {
  query: QueryStat;
  selected: QueryStat["plan_id"];
  plan: Plan;
  archived?: boolean;
}) {
  const { colorMode } = useTheme();
  const [planMode, setPlanMode] = useState<PlanMode>("single");
  const [planLook, setPlanLook] = useState<PlanLook>("diagram");
  const historical = archived ? undefined : query.plan_history?.captured_plan;
  const comparing = planMode === "diff" && Boolean(historical);

  return (
    <section className="drawer-band-plan">
      <div className="drawer-plan-bar">
        <div className="drawer-plan-bar-title">
          <Network size={14} />
          <h3>{comparing ? w.comparePlans : archived ? w.inspectorArchived : w.executionPlan}</h3>
        </div>

        <div className="drawer-plan-bar-controls">
          {historical && (
            <div className="drawer-plan-looks" role="group" aria-label={w.inspectorCompare}>
              <button type="button" aria-pressed={!comparing} onClick={() => setPlanMode("single")}>
                {w.inspectorCurrent}
              </button>
              <button type="button" aria-pressed={comparing} onClick={() => setPlanMode("diff")}>
                <GitCompareArrows size={12} />
                {w.comparePlans}
              </button>
            </div>
          )}

          {!comparing && (
            <div className="drawer-plan-looks" role="group" aria-label={w.inspectorView}>
              {PLAN_LOOKS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.look}
                    type="button"
                    aria-pressed={planLook === item.look}
                    onClick={() => setPlanLook(item.look)}
                  >
                    <Icon size={12} />
                    {w[item.label]}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="drawer-plan-stage">
        {comparing && historical ? (
          <InlinePlanDiff query={query} planA={historical} planB={plan} colorMode={colorMode} />
        ) : (
          <Suspense
            fallback={
              <p className="muted drawer-status-msg" role="status">
                {w.loading}
              </p>
            }
          >
            <LazyPlanViewer
              plan={plan}
              query={{ id: query.id, plan_id: selected ?? null }}
              look={planLook}
              showToolbar={false}
              showStatement={false}
              theme={colorMode}
            />
          </Suspense>
        )}
      </div>
    </section>
  );
}
