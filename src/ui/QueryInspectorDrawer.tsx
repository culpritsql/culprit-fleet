import { evidenceKey } from "./evidenceIdentity";
import {
  ArchivedQueryPlan,
  planReference,
  type PlanArchive,
} from "./ArchivedQueryPlan";
import type { Plan } from "./api";
import type { QueryStat } from "./archiveTypes";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  GitCompareArrows,
  ListTree,
  Maximize2,
  Minimize2,
  Network,
  TableProperties,
  X,
} from "lucide-react";
import type { PlanLook } from "@culpritsql/plan-viewer";
import { api, useRead } from "./api";
import { pct, quantity, stamp, rankedWaits, waitTone } from "./shared";
import { useTheme } from "./themes";
import { w } from "./i18n";

const LazySql = lazy(async () => {
  const [mod] = await Promise.all([
    import("@culpritsql/plan-viewer"),
    import("@culpritsql/plan-viewer/styles.css"),
  ]);
  return { default: mod.Sql };
});

const LazyPlanViewer = lazy(async () => {
  const [mod] = await Promise.all([
    import("@culpritsql/plan-viewer"),
    import("@culpritsql/plan-viewer/styles.css"),
  ]);
  return { default: mod.PlanViewer };
});

const LazyPlanDiffViewer = lazy(async () => {
  const [mod] = await Promise.all([
    import("@culpritsql/plan-viewer"),
    import("@culpritsql/plan-viewer/styles.css"),
  ]);
  return { default: mod.PlanDiffViewer };
});

type PlanMode = "single" | "diff";

const PLAN_LOOKS: Array<{
  look: PlanLook;
  label: string;
  icon: typeof Network;
}> = [
  { look: "diagram", label: "Diagram", icon: Network },
  { look: "tree", label: "Tree", icon: ListTree },
  { look: "operations", label: "Operators", icon: TableProperties },
  { look: "objects", label: "Tables", icon: Database },
];

function InlinePlanDiff({
  query,
  colorMode,
}: {
  query: QueryStat;
  colorMode: "light" | "dark";
}) {
  const planA = query.plan_history?.captured_plan ?? null;
  const planB = query.plan ?? null;
  const nameA = query.plan_history?.captured_plan_id
    ? `Baseline (${query.plan_history.captured_plan_id})`
    : "Baseline plan";
  const nameB = "Active plan";

  const load = useCallback(
    (signal: AbortSignal) => {
      if (!planA || !planB) throw new Error("Two plans required");
      return api.diffPlans(planA, planB, nameA, nameB, null, signal);
    },
    [planA, planB, nameA, nameB],
  );
  const res = useRead(load, `plan-diff:${query.id}`);

  if (!planA || !planB) return null;
  if (res.status !== "ready") {
    return (
      <p
        className="muted drawer-status-msg"
        role={res.status === "error" ? "alert" : "status"}
      >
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

function windowShare(value: number | null, total: number | null) {
  return value != null && total != null && total > 0
    ? (100 * value) / total
    : null;
}

export function QueryInspectorDrawer({
  archive,
  queries,
  selectedIndex,
  totals,
  onSelectIndex,
  onClose,
}: {
  archive?: PlanArchive;
  queries: QueryStat[];
  selectedIndex: number;
  totals: {
    totalTime: number | null;
    totalCpu: number | null;
    totalReads: number | null;
  };
  onSelectIndex: (idx: number) => void;
  onClose: () => void;
}) {
  const { colorMode } = useTheme();
  const query = queries[selectedIndex] ?? queries[0];
  const [planMode, setPlanMode] = useState<PlanMode>("single");
  const [planLook, setPlanLook] = useState<PlanLook>("diagram");
  const [sqlExpanded, setSqlExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const [selection, select] = useState<{
    query: string;
    variant: string;
  } | null>(null);
  const selected =
    selection && selection.query === query?.id
      ? selection.variant
      : query?.plan_id;
  const reference = planReference(archive, selected);
  const inline = selected === query?.plan_id ? query?.plan : null;
  const hasPlan = Boolean(inline || reference);
  const canCompare = Boolean(inline && query?.plan_history?.captured_plan);

  // Lock background document scrolling cleanly with scrollbar width compensation
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    const scrollbarGap =
      window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarGap > 0) {
      document.body.style.paddingRight = `${scrollbarGap}px`;
    }
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPaddingRight;
    };
  }, []);

  useEffect(() => {
    setPlanMode("single");
    setSqlExpanded(false);
    bodyRef.current?.scrollTo({ top: 0 });
  }, [query?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.altKey && e.key === "ArrowDown") {
        e.preventDefault();
        onSelectIndex(Math.min(queries.length - 1, selectedIndex + 1));
      } else if (e.altKey && e.key === "ArrowUp") {
        e.preventDefault();
        onSelectIndex(Math.max(0, selectedIndex - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onSelectIndex, queries.length, selectedIndex]);

  if (!query) return null;

  const showPlan = (plan: Plan) => (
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
  );

  const sortedWaits = rankedWaits(query);
  const maxWait = sortedWaits[0]?.wait_ms ?? null;
  const timeShare = windowShare(query.total_time_ms, totals.totalTime);
  const cpuShare = windowShare(query.cpu_time_ms, totals.totalCpu);
  const readShare = windowShare(query.logical_reads, totals.totalReads);

  const sqlHeadline = query.object_name
    ? query.object_name
    : query.text
      ? query.text.replace(/\s+/g, " ").trim()
      : `Query ${query.id}`;

  const isLongSql =
    (query.text?.length ?? 0) > 220 ||
    (query.text?.split("\n").length ?? 0) > 5;

  return createPortal(
    <div
      className="drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="query-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Statement inspector"
      >
        <header className="query-drawer-head">
          <div className="query-drawer-meta">
            <span className="drawer-rank-pill">#{selectedIndex + 1}</span>
            <strong className="drawer-sql-headline" title={sqlHeadline}>
              {sqlHeadline}
            </strong>
            {maxWait !== null && (
              <span
                className={`wait-pill wait-${waitTone(sortedWaits[0].category)}`}
              >
                {sortedWaits[0].category}
              </span>
            )}
            {canCompare && (
              <span className="plan-flip-pill">
                <GitCompareArrows size={11} />2 plans captured
              </span>
            )}
          </div>

          <div className="query-drawer-actions">
            <div
              className="drawer-stepper"
              role="group"
              aria-label="Step through statements"
            >
              <button
                type="button"
                className="icon-button"
                disabled={selectedIndex <= 0}
                title="Previous statement (Alt+↑)"
                aria-label="Previous statement"
                onClick={() => onSelectIndex(selectedIndex - 1)}
              >
                <ChevronUp size={15} />
              </button>
              <small>
                {selectedIndex + 1} / {queries.length}
              </small>
              <button
                type="button"
                className="icon-button"
                disabled={selectedIndex >= queries.length - 1}
                title="Next statement (Alt+↓)"
                aria-label="Next statement"
                onClick={() => onSelectIndex(selectedIndex + 1)}
              >
                <ChevronDown size={15} />
              </button>
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Close statement inspector"
              onClick={onClose}
            >
              <X size={17} />
            </button>
          </div>
        </header>

        <section className="drawer-kpi-strip">
          <div>
            <small>{w.totalTime}</small>
            <strong>{quantity(query.total_time_ms)} ms</strong>
            {timeShare != null && (
              <span className="kpi-sub">{pct(timeShare)} of window</span>
            )}
          </div>
          <div>
            <small>{w.meanTime}</small>
            <strong>{quantity(query.mean_time_ms)} ms</strong>
            <span className="kpi-sub">per execution</span>
          </div>
          <div>
            <small>{w.calls}</small>
            <strong>{quantity(query.executions)}</strong>
            <span className="kpi-sub">executions</span>
          </div>
          <div>
            <small>{w.cpuTime}</small>
            <strong>{quantity(query.cpu_time_ms)} ms</strong>
            {cpuShare !== null && (
              <span className="kpi-sub">{pct(cpuShare)} of DB CPU</span>
            )}
          </div>
          <div>
            <small>{w.logicalReads}</small>
            <strong>{quantity(query.logical_reads)}</strong>
            {readShare !== null && (
              <span className="kpi-sub">{pct(readShare)} of I/O</span>
            )}
          </div>
        </section>

        <div ref={bodyRef} className="query-drawer-body query-drawer-unified">
          <section className="drawer-band-sql">
            <div className="drawer-band-head">
              <span className="drawer-eyebrow">SQL statement</span>
              <div className="drawer-sql-actions">
                {isLongSql && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => setSqlExpanded((v) => !v)}
                  >
                    {sqlExpanded ? (
                      <>
                        <Minimize2 size={11} /> Collapse
                      </>
                    ) : (
                      <>
                        <Maximize2 size={11} /> Expand SQL
                      </>
                    )}
                  </button>
                )}
                {query.text && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      navigator.clipboard?.writeText(query.text!);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    }}
                  >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    {copied ? "Copied" : "Copy SQL"}
                  </button>
                )}
              </div>
            </div>
            <div
              className={`drawer-sql-flat ${sqlExpanded ? "is-expanded" : ""}`}
            >
              {query.text ? (
                <Suspense fallback={<pre>{query.text}</pre>}>
                  <LazySql text={query.text} pretty />
                </Suspense>
              ) : (
                <pre>{w.noPayload}</pre>
              )}
            </div>
          </section>

          <section className="drawer-band-telemetry">
            <div className="drawer-band-pane">
              <h3>{w.recordedWaits}</h3>
              {sortedWaits.length > 0 ? (
                <div className="drawer-waits-list">
                  {sortedWaits.map((wait, idx) => (
                    <div key={idx} className="drawer-wait-row">
                      <div className="drawer-wait-top">
                        <span>
                          <span
                            className={`wait-pill wait-${waitTone(wait.category)}`}
                          >
                            {wait.category}
                          </span>
                          {wait.wait_type && (
                            <code className="wait-native-code">
                              {wait.wait_type}
                            </code>
                          )}
                        </span>
                        <strong>
                          {wait.wait_ms === null
                            ? "—"
                            : quantity(wait.wait_ms) + " ms"}
                        </strong>
                      </div>
                      <div className="track">
                        <i
                          className={`seg-${waitTone(wait.category)}`}
                          style={{
                            width:
                              wait.wait_ms && maxWait
                                ? `${Math.max(4, (100 * wait.wait_ms) / maxWait)}%`
                                : "0%",
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <small className="muted">{w.noRecordedWaits}</small>
              )}
            </div>

            <div className="drawer-band-pane">
              <div className="drawer-pane-head">
                <h3>
                  {query.plan_history?.kind === "cache"
                    ? w.cachedPlans
                    : w.planMeasurements}
                </h3>
                {canCompare && (
                  <button
                    type="button"
                    className={`chip ${planMode === "diff" ? "chip-active" : ""}`}
                    onClick={() =>
                      setPlanMode((m) => (m === "diff" ? "single" : "diff"))
                    }
                  >
                    <GitCompareArrows size={12} />
                    {planMode === "diff" ? "Show active plan" : w.comparePlans}
                  </button>
                )}
              </div>
              {query.plan_history && (
                <p className="muted drawer-plan-note">
                  {query.plan_history.source.text}{" "}
                  {query.plan_history.note.text}
                </p>
              )}
              {query.plans.length > 0 ? (
                <div className="table-scroll">
                  <table className="drawer-variants-table">
                    <thead>
                      <tr>
                        <th>{w.planId}</th>
                        <th className="num-col">{w.calls}</th>
                        <th className="num-col">{w.meanTime}</th>
                        <th className="num-col">{w.logicalReads}</th>
                        <th>{w.last}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {query.plans.map((p) => (
                        <tr key={p.id}>
                          <td>
                            {query.plans.length > 1 &&
                            (planReference(archive, p.id) ||
                              (p.id === query.plan_id && query.plan)) ? (
                              <button
                                type="button"
                                className={
                                  p.id === selected
                                    ? "chip chip-active"
                                    : "chip"
                                }
                                aria-pressed={p.id === selected}
                                onClick={() => {
                                  setPlanMode("single");
                                  select({ query: query.id, variant: p.id });
                                }}
                              >
                                {w.planId} {p.native_identity?.plan_id ?? p.id}
                              </button>
                            ) : (
                              <code>{p.native_identity?.plan_id ?? p.id}</code>
                            )}
                          </td>
                          <td className="num-col">{quantity(p.executions)}</td>
                          <td className="num-col">
                            {quantity(p.mean_time_ms)}
                          </td>
                          <td className="num-col">
                            {quantity(p.logical_reads)}
                          </td>
                          <td>{p.last_seen ? stamp(p.last_seen) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <small className="muted">
                  Single plan variant observed in this interval.
                </small>
              )}
            </div>
          </section>

          {hasPlan && (
            <section className="drawer-band-plan">
              <div className="drawer-plan-bar">
                <div className="drawer-plan-bar-title">
                  <Network size={14} />
                  <h3>
                    {planMode === "diff" ? w.comparePlans : w.executionPlan}
                  </h3>
                </div>

                <div className="drawer-plan-bar-controls">
                  {canCompare && (
                    <div
                      className="drawer-plan-looks"
                      role="group"
                      aria-label="Plan comparison mode"
                    >
                      <button
                        type="button"
                        data-active={planMode === "single"}
                        onClick={() => setPlanMode("single")}
                      >
                        Active plan
                      </button>
                      <button
                        type="button"
                        data-active={planMode === "diff"}
                        onClick={() => setPlanMode("diff")}
                      >
                        <GitCompareArrows size={12} />
                        {w.comparePlans}
                      </button>
                    </div>
                  )}

                  {planMode === "single" && (
                    <div
                      className="drawer-plan-looks"
                      role="group"
                      aria-label="Execution plan view mode"
                    >
                      {PLAN_LOOKS.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.look}
                            type="button"
                            data-active={planLook === item.look}
                            onClick={() => setPlanLook(item.look)}
                          >
                            <Icon size={12} />
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <div className="drawer-plan-stage">
                {planMode === "diff" && canCompare ? (
                  <InlinePlanDiff query={query} colorMode={colorMode} />
                ) : inline ? (
                  showPlan(inline)
                ) : archive && reference ? (
                  <ArchivedQueryPlan
                    key={evidenceKey(reference)}
                    scope={archive.scope}
                    reference={reference}
                  >
                    {showPlan}
                  </ArchivedQueryPlan>
                ) : null}
              </div>
            </section>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
