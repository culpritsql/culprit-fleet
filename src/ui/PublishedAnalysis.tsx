import { LazySql } from "./viewers";
import type { NativePublishedPage, Publication } from "./nativePublished";
import { changeTime } from "./changeTime";
import { evidenceKey, evidenceLabel } from "./evidenceIdentity";
import { Suspense, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  Fingerprint,
  GitCommitHorizontal,
  Sparkles,
  Wrench,
} from "lucide-react";
import type { CheckStatus } from "../../vendor/culprit/app/src/gen/CheckStatus";
import type { WindowPublishedFinding } from "../../vendor/culprit/app/src/gen/WindowPublishedFinding";
import type { WindowPublishedChange } from "../../vendor/culprit/app/src/gen/WindowPublishedChange";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { PublishedResourceSelector, WarehouseConnectionRef } from "./api";
import type { RenderStatements } from "./FindingStatements";
import { caseEvidence } from "./caseFacts";
import { IncidentParticipants } from "./IncidentParticipants";
import { Evidence } from "./Evidence";
import { pct, quantity, stamp } from "./shared";
import { w, type Words } from "./i18n";

type Scope = {
  connection: WarehouseConnectionRef;
  resource: PublishedResourceSelector;
};

function RecordedAt({ origin }: { origin: Publication }) {
  return (
    <span className="case-meta-pill">
      {w.publishedAt} <time dateTime={origin.recordedAt}>{stamp(origin.recordedAt)}</time>
      {origin.rules && origin.rules !== "presentation-only" && (
        <span>
          {" "}
          · {w.publishedRules} {origin.rules}
        </span>
      )}
    </span>
  );
}

function severityTone(sev: string): "danger" | "warn" | "neutral" {
  if (sev === "high" || sev === "critical") return "danger";
  if (sev === "medium") return "warn";
  return "neutral";
}

function CopySqlButton({ sql }: { sql: string }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(sql);
      setFeedback("copied");
    } catch {
      setFeedback("failed");
    }
  }

  return (
    <button className="chip copy-sql-btn" type="button" onClick={copy} aria-live="polite">
      {feedback === "copied" ? <Check size={12} /> : <Copy size={12} />}
      {feedback === "copied" ? w.copied : feedback === "failed" ? w.copyFailed : w.copySql}
    </button>
  );
}

function References({ references, scope }: { references: DiagnosticEvidenceRef[]; scope: Scope }) {
  const [selectedKey, select] = useState<string | null>(null);
  const selected = references.find((ref) => evidenceKey(ref) === selectedKey);
  if (!references.length) return null;
  return (
    <div className="diag-refs">
      <div className="diag-ref-buttons">
        {references.map((ref) => {
          const key = evidenceKey(ref);
          const active = selectedKey === key;
          return (
            <button
              type="button"
              className="chip"
              data-active={active}
              key={key}
              aria-pressed={active}
              onClick={() => select(active ? null : key)}
            >
              <Fingerprint size={12} />
              {ref.stream} · {evidenceLabel(ref)}
            </button>
          );
        })}
      </div>
      {selected && <Evidence key={evidenceKey(selected)} {...scope} reference={selected} />}
    </div>
  );
}

function PublishedFinding({
  item,
  origin,
  scope,
  renderStatements,
}: {
  origin: Publication;
  renderStatements: RenderStatements;
  item: WindowPublishedFinding;
  scope: Scope;
}) {
  const { finding, inputs, case: answer } = item.finding;
  const references = new Map([...inputs, ...caseEvidence(answer)].map((ref) => [evidenceKey(ref), ref]));
  const tone = severityTone(finding.severity);
  const metrics = finding.metrics ?? [];
  const qual = item.placement.qualification;
  const showQual = qual && qual !== "Original native clock unavailable" ? qual : null;

  return (
    <article className={`diag-card diag-${tone}`}>
      <div className="diag-card-top">
        <div className="diag-badges">
          <span className={`severity-pill sev-${tone}`}>
            {(finding.severity ?? "info").toUpperCase()}
          </span>
          {finding.category && <span className="category-pill">{finding.category}</span>}
          {finding.confidence && (
            <span className="case-meta-pill">
              {w.publishedConfidence} {finding.confidence}
            </span>
          )}
          <RecordedAt origin={origin} />
        </div>
        {showQual && <small className="diag-qual">{showQual}</small>}
      </div>

      <h3>{finding.title}</h3>
      <p className="diag-summary">{finding.summary}</p>
      {renderStatements({
        status: answer.status,
        entries: answer.participants.entries.flatMap(({ statements }) =>
          statements.map((item) => ({ item })),
        ),
      })}

      {metrics.length > 0 && (
        <div className="diag-metrics-row">
          {metrics.slice(0, 5).map((m, idx) => (
            <span key={idx} className="diag-metric-chip">
              <small>{m.label}</small>
              <b>{m.text ?? (m.unit === "ratio" ? pct(m.value * 100) : quantity(m.value))}</b>
            </span>
          ))}
        </div>
      )}

      <details className="diag-guidance" open={finding.severity === "high"}>
        <summary>
          <Sparkles size={13} />
          <span>{w.guidance}</span>
        </summary>
        <div className="diag-guidance-body">
          <IncidentParticipants answer={answer} />
          {finding.fix && (
            <div className="diag-fix-box">
              <div className="diag-fix-head">
                <h4>
                  <Wrench size={13} />
                  {w.action}
                </h4>
                {finding.fix.sql && <CopySqlButton sql={finding.fix.sql} />}
              </div>
              <p>{finding.fix.summary}</p>
              {finding.fix.sql && (
                <div className="diag-sql-wrap">
                  <Suspense fallback={<pre>{finding.fix.sql}</pre>}>
                    <LazySql text={finding.fix.sql} pretty />
                  </Suspense>
                </div>
              )}
            </div>
          )}
          {finding.verify.length > 0 && (
            <div className="diag-verify-box">
              <h4>
                <CheckCircle2 size={13} />
                {w.verify}
              </h4>
              <ul className="diag-verify-list">
                {finding.verify.map((text, i) => (
                  <li key={i}>{text}</li>
                ))}
              </ul>
            </div>
          )}
          {finding.caveats.map((text, i) => (
            <p key={i} className="muted diag-caveat">
              {text}
            </p>
          ))}
          <References references={[...references.values()]} scope={scope} />
        </div>
      </details>
    </article>
  );
}

function PublishedChange({
  item,
  origin,
  scope,
}: {
  origin: Publication;
  item: WindowPublishedChange;
  scope: Scope;
}) {
  const event = item.change.change;
  const qual = item.placement.qualification;
  const showQual = qual && qual !== "Original native clock unavailable" ? qual : null;

  return (
    <article className="change-event-card">
      <div className="change-event-icon">
        <GitCommitHorizontal size={16} />
      </div>
      <div className="change-event-content">
        <div className="diag-badges">
          <span className="category-pill">{event.kind}</span>
          <span className="change-time">
            <Clock3 size={12} />
            {changeTime(event)}
          </span>
          <RecordedAt origin={origin} />
          {event.object && <code className="sha-pill">{event.object}</code>}
          {event.job_execution?.status && (
            <span
              className={`status ${event.job_execution.status === "failed" ? "danger" : "observed"}`}
            >
              <i />
              {event.job_execution.status}
            </span>
          )}
        </div>
        <h3>{event.title.text}</h3>
        {event.detail && <p>{event.detail.text}</p>}
        {showQual && <small className="muted">{showQual}</small>}
        <References references={item.change.inputs} scope={scope} />
      </div>
    </article>
  );
}

const checkLabels = {
  assessed: "checkAssessed",
  findings: "checkFound",
  unavailable: "checkUnavailable",
  "insufficient-evidence": "checkInsufficient",
  "not-applicable": "checkNotApplicable",
} as const satisfies Record<CheckStatus, keyof Words>;

function CheckCoverage({ page }: { page: NativePublishedPage }) {
  if (!page.coverage.length) return null;
  return (
    <details className="verified-checks-details">
      <summary>
        {w.checkCoverage} · {w.publishedChecks} ({quantity(page.distinctAssessed)})
      </summary>
      {page.coverage.map(({ origin, item: checks }) => (
        <div key={origin.key} className="analysis-snapshot-block">
          <div className="analysis-snapshot-bar">
            <RecordedAt origin={origin} />
          </div>
          <div className="verified-checks-grid">
            {checks.map(({ check, status, reason }) => (
              <div key={check} className="verified-check-chip" title={reason ?? undefined}>
                <span>{check.replace(/_/g, " ")}</span>
                <small>{w[checkLabels[status]]}</small>
              </div>
            ))}
          </div>
        </div>
      ))}
    </details>
  );
}

export function PublishedAnalysis({
  page,
  scope,
  renderStatements,
}: {
  page: NativePublishedPage;
  scope: Scope;
  renderStatements: RenderStatements;
}) {
  return (
    <>
      {page.findings.length > 0 && (
        <div className="diag-list">
          {page.findings.map(({ origin, item }) => (
            <PublishedFinding
              key={JSON.stringify([origin.key, item.finding.finding.id])}
              renderStatements={renderStatements}
              origin={origin}
              item={item}
              scope={scope}
            />
          ))}
        </div>
      )}
      {page.changes.length > 0 && (
        <div className="change-event-list">
          {page.changes.map(({ origin, item }) => (
            <PublishedChange
              key={JSON.stringify([origin.key, item.change.change.id])}
              origin={origin}
              item={item}
              scope={scope}
            />
          ))}
        </div>
      )}
      {!page.findings.length && !page.changes.length && <p className="muted">{w.noMatchingFacts}</p>}
      <CheckCoverage page={page} />
    </>
  );
}
