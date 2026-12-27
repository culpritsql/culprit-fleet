import { ShieldAlert } from "lucide-react";
import { Suspense, useState } from "react";
import type { WindowTelemetry } from "../../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { BlockingReport, BlockNode } from "../archiveTypes";
import { w } from "../i18n";
import { quantity, shortTime } from "../shared";
import { useTheme } from "../themes";
import { CapturedSql, LazyDeadlockViewer } from "../viewers";
import { ResourceHeader } from "./ResourcePanel";

function BlockingNodeTree({ node, depth = 0 }: { node: BlockNode; depth?: number }) {
  const ctx = node.context;
  return (
    <div className="block-tree-node" style={{ marginLeft: depth * 18 }}>
      <div className={`block-card ${depth === 0 ? "block-head" : "block-waiter"}`}>
        <div className="block-card-top">
          <span className="session-pill">
            {depth === 0 ? "HEAD BLOCKER" : "BLOCKED"} · Session {node.session}
          </span>
          {ctx?.state && <span className="status">{ctx.state}</span>}
          {ctx?.wait && (
            <span className="wait-pill wait-lock">
              {ctx.wait}
              {ctx.wait_ms != null && ` · ${quantity(ctx.wait_ms)} ms`}
            </span>
          )}
          {ctx?.transaction_ms != null && <small>Tx open {quantity(ctx.transaction_ms)} ms</small>}
        </div>
        <div className="block-meta">
          {ctx?.application && <span>App: {ctx.application}</span>}
          {ctx?.user && <span>User: {ctx.user}</span>}
          {node.waits_for && <span>Waiting for: {node.waits_for}</span>}
        </div>
        {ctx?.sql && (
          <div className="block-sql">
            <CapturedSql text={ctx.sql} />
          </div>
        )}
      </div>
      {node.children.map((child) => (
        <BlockingNodeTree key={child.key} node={child} depth={depth + 1} />
      ))}
    </div>
  );
}

function BlockingChain({ report }: { report: BlockingReport }) {
  return (
    <div className="blocking-section">
      <div className="blocking-summary">
        <strong>{report.title}</strong>
        <p>{report.summary}</p>
      </div>
      {report.blocking?.chains.map((chain, cIdx) => (
        <div key={cIdx} className="blocking-chain-wrap">
          <div className="chain-banner">
            <span>
              {chain.headline || `${chain.waiters} blocked session${chain.waiters === 1 ? "" : "s"}`}
              {chain.longest_wait_ms != null && ` · Longest wait ${quantity(chain.longest_wait_ms)} ms`}
            </span>
            <small>Head: {chain.head_kind}</small>
          </div>
          {chain.advice && <p className="muted">{chain.advice}</p>}
          <BlockingNodeTree node={chain.tree} />
        </div>
      ))}
    </div>
  );
}

export function BlockingReports({ activity }: { activity: WindowTelemetry["activity"] }) {
  return activity.map(({ blocking }, index) =>
    blocking ? <BlockingChain key={index} report={blocking} /> : null,
  );
}

export function DeadlockGraphs({ deadlocks }: { deadlocks: WindowTelemetry["deadlocks"] }) {
  const { colorMode } = useTheme();
  const [selectedDeadlock, setSelectedDeadlock] = useState(0);
  return (
    <section className="panel case">
      <ResourceHeader
        icon={ShieldAlert}
        title={`Captured deadlock graphs (${deadlocks.length})`}
        summary="Interactive lock-cycle graph and victim resolution"
      >
        {deadlocks.length > 1 && (
          <div className="switcher">
            {deadlocks.map((dl, idx) => (
              <button
                type="button"
                key={dl.id}
                aria-pressed={selectedDeadlock === idx}
                onClick={() => setSelectedDeadlock(idx)}
              >
                #{idx + 1} · {dl.at ? shortTime(dl.at) : dl.pattern}
              </button>
            ))}
          </div>
        )}
      </ResourceHeader>
      <Suspense fallback={<p role="status">{w.loading}</p>}>
        <LazyDeadlockViewer deadlock={deadlocks[selectedDeadlock] ?? deadlocks[0]} theme={colorMode} />
      </Suspense>
    </section>
  );
}
