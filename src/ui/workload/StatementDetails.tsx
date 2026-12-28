import { Suspense, useEffect, useState } from "react";
import { Check, Copy, Maximize2, Minimize2 } from "lucide-react";
import { ArchivedQueryPlan } from "../ArchivedQueryPlan";
import { planReference, type PlanArchive } from "../planArchive";
import type { PlanVariant, QueryStat } from "../archiveTypes";
import type { ExecutionOutcome } from "../publishedPages";
import { outcomeLabel } from "./outcomes";
import { w } from "../i18n";
import { quantity, stamp, rankedWaits, waitTone } from "../shared";
import {
  queryLabel,
  StatementChangeDetail,
  type Movement,
  type StatementComparison,
} from "../StatementChanges";
import { LazySql } from "../viewers";
import { PlanPanel } from "./PlanPanel";

export type StatementProps = {
  query: QueryStat;
  /** Undefined follows the current plan. Null waits for the reader to choose. */
  initialPlanId?: string | null;
  outcomes?: Record<ExecutionOutcome, PlanVariant>;
  archive?: PlanArchive;
  comparison?: StatementComparison | null;
  change?: Movement;
  source?: string;
  totals: {
    totalTime: number | null;
    totalCpu: number | null;
    totalReads: number | null;
  };
};

function CopyStatement({ sql }: { sql: string }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sql);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  };
  return (
    <button type="button" className="chip" onClick={copy} aria-live="polite">
      {feedback === "copied" ? <Check size={12} /> : <Copy size={12} />}
      {feedback === "copied" ? w.copied : feedback === "failed" ? w.copyFailed : w.copySql}
    </button>
  );
}

function Measurements({ query, totals }: Pick<StatementProps, "query" | "totals">) {
  const metrics = [
    { label: w.totalTime, value: query.total_time_ms, total: totals.totalTime },
    { label: w.meanTime, value: query.mean_time_ms },
    { label: w.calls, value: query.executions },
    { label: w.cpuTime, value: query.cpu_time_ms, total: totals.totalCpu },
    { label: w.logicalReads, value: query.logical_reads, total: totals.totalReads },
  ].filter(({ value }) => Number.isFinite(value));
  if (!metrics.length) return null;
  return (
    <section className="drawer-kpi-strip">
      {metrics.map(({ label, value, total }) => {
        const share =
          total != null && total > 0 && value != null && value <= total
            ? (100 * value) / total
            : null;
        return (
          <div key={label}>
            <small>{label}</small>
            <strong>{quantity(value)}</strong>
            {share != null && (
              <span className="kpi-sub">
                {share > 0 && share < 0.1 ? "<0.1" : quantity(share)}% {w.inspectorShare}
              </span>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function StatementSql({
  label,
  allowCopy = true,
  cut,
  source,
  sql,
}: {
  label: string;
  allowCopy?: boolean;
  cut?: boolean;
  source?: string;
  sql: string;
}) {
  const [sqlExpanded, setSqlExpanded] = useState(false);
  const isLongSql = sql.length > 220 || sql.split("\n", 6).length > 5;
  return (
    <section className="drawer-band-sql">
      <div className="drawer-band-head">
        <span className="drawer-eyebrow">
          {label}
          {source && <> · {source}</>}
          {sql && cut && <> · {w.cutAtSource}</>}
        </span>
        <div className="drawer-sql-actions">
          {isLongSql && (
            <button
              type="button"
              className="chip"
              aria-expanded={sqlExpanded}
              onClick={() => setSqlExpanded((v) => !v)}
            >
              {sqlExpanded ? (
                <>
                  <Minimize2 size={11} /> {w.inspectorCollapse}
                </>
              ) : (
                <>
                  <Maximize2 size={11} /> {w.inspectorExpand}
                </>
              )}
            </button>
          )}
          {allowCopy && sql && <CopyStatement sql={sql} />}
        </div>
      </div>
      <div className={`drawer-sql-flat ${sqlExpanded ? "is-expanded" : ""}`}>
        {sql ? (
          <Suspense fallback={<pre>{sql}</pre>}>
            <LazySql text={sql} pretty />
          </Suspense>
        ) : (
          <pre>{w.noPayload}</pre>
        )}
      </div>
    </section>
  );
}

function RecordedWaits({ query }: { query: QueryStat }) {
  const waits = rankedWaits(query);
  const maxWait = waits[0]?.wait_ms;
  if (!waits.length) return null;
  return (
    <div className="drawer-band-pane">
      <h3>{w.recordedWaits}</h3>
      <div className="drawer-waits-list">
        {waits.map((wait, idx) => (
          <div key={idx} className="drawer-wait-row">
            <div className="drawer-wait-top">
              <span>
                <span className={`wait-pill wait-${waitTone(wait.category)}`}>{wait.category}</span>
                {wait.wait_type && wait.wait_type !== wait.category && (
                  <code className="wait-native-code">{wait.wait_type}</code>
                )}
              </span>
              <strong>{wait.wait_ms === null ? "—" : quantity(wait.wait_ms) + " ms"}</strong>
            </div>
            <div className="track">
              <i
                className={`seg-${waitTone(wait.category)}`}
                style={{
                  width: wait.wait_ms && maxWait ? `${(100 * wait.wait_ms) / maxWait}%` : "0%",
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Variants({
  query,
  archive,
  selected,
  onSelect,
  outcomes,
}: {
  outcomes?: StatementProps["outcomes"];
  query: QueryStat;
  archive?: PlanArchive;
  selected: QueryStat["plan_id"];
  onSelect: (id: string) => void;
}) {
  if (!query.plans.length && !query.plan_history) return null;
  const rows = outcomes
    ? (["normal", "failed"] as const).map((end) => ({
        plan: outcomes[end],
        label: outcomeLabel(end),
      }))
    : query.plans.map((plan) => ({ plan, label: undefined }));
  return (
    <div className="drawer-band-pane">
      <h3>
        {outcomes
          ? w.planId + " " + outcomes.normal.native_identity?.plan_id
          : query.plan_history?.kind === "cache"
            ? w.cachedPlans
            : w.planMeasurements}
      </h3>
      {selected === null &&
        query.plans.length > 1 &&
        query.plans.some((p) => planReference(archive, p.id)) && (
          <p className="muted drawer-plan-note">{w.selectPlanToInspect}</p>
        )}
      {!outcomes && query.plan_history && (
        <p className="muted drawer-plan-note">
          {query.plan_history.source.text} {query.plan_history.note.text}
        </p>
      )}
      {query.plans.length > 0 && (
        <div className="table-scroll">
          <table className="drawer-variants-table">
            <thead>
              <tr>
                <th>{outcomes ? w.runOutcome : w.planId}</th>
                <th className="num-col">{w.calls}</th>
                <th className="num-col">{w.meanTime}</th>
                <th className="num-col">{w.logicalReads}</th>
                <th>{w.last}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ plan: p, label }) => (
                <tr key={label ?? p.id}>
                  <td>
                    {label ? (
                      label
                    ) : (query.plans.length > 1 || p.id !== query.plan_id) &&
                      (planReference(archive, p.id) || (p.id === query.plan_id && query.plan)) ? (
                      <button
                        type="button"
                        className={p.id === selected ? "chip chip-active" : "chip"}
                        aria-pressed={p.id === selected}
                        onClick={() => onSelect(p.id)}
                      >
                        {w.planId} {p.native_identity?.plan_id ?? p.id}
                      </button>
                    ) : (
                      <code>{p.native_identity?.plan_id ?? p.id}</code>
                    )}
                  </td>
                  <td className="num-col">{quantity(p.executions)}</td>
                  <td className="num-col">{quantity(p.mean_time_ms)}</td>
                  <td className="num-col">{quantity(p.logical_reads)}</td>
                  <td>{p.last_seen ? stamp(p.last_seen) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function StatementDetails({
  query,
  initialPlanId,
  outcomes,
  sql,
  totals,
  change,
  comparison,
  source,
  archive,
}: StatementProps & { sql: string }) {
  // Follow the current plan until the reader chooses a variant. A section's
  // reference map alone cannot prove that the plan still belongs to this query.
  const [choice, select] = useState<string | null>(initialPlanId ?? null);
  const selected =
    choice && query.plans.some((plan) => plan.id === choice) && planReference(archive, choice)
      ? choice
      : initialPlanId === null
        ? null
        : query.plan_id;
  useEffect(() => {
    if (choice !== null && selected !== choice) select(null);
  }, [choice, selected]);
  const reference = planReference(archive, selected);
  // Some engines supply a diagram directly without a plan ID. Only an
  // explicit request to choose a variant should hide that diagram.
  const awaitingChoice = initialPlanId === null && selected === null;
  const inline = !awaitingChoice && selected === query.plan_id ? query.plan : null;
  return (
    <div className="query-drawer-body query-drawer-unified">
      {!outcomes && <Measurements query={query} totals={totals} />}
      {change && comparison && <StatementChangeDetail comparison={comparison} change={change} />}
      <StatementSql
        label={w.statement + " " + queryLabel(query)}
        cut={query.text_is_cut}
        sql={sql}
        source={source}
      />
      <section className="drawer-band-telemetry">
        {!outcomes && <RecordedWaits query={query} />}
        <Variants
          query={query}
          archive={archive}
          selected={selected}
          onSelect={select}
          outcomes={outcomes}
        />
      </section>
      {inline ? (
        <PlanPanel key={selected} query={query} selected={selected} plan={inline} />
      ) : archive && reference ? (
        <ArchivedQueryPlan
          key={JSON.stringify(reference)}
          scope={archive.scope}
          reference={reference}
        >
          {(plan) => <PlanPanel query={query} selected={selected} plan={plan} archived />}
        </ArchivedQueryPlan>
      ) : null}
    </div>
  );
}
