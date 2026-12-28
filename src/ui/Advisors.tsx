import { higherSeverityFirst } from "./findingPriority";
import { changeKey, changeTime } from "./changeTime";
import { useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  FileSearch,
  GitCommitHorizontal,
  Layers3,
  Wrench,
} from "lucide-react";
import type { RenderStatements } from "./FindingStatements";
import type { AdvisorPage } from "./publishedPages";
import { ReadProgress, quantity, stamp } from "./shared";
import { w } from "./i18n";
import "./advisors.css";

type View = "findings" | "high" | "changes";
type AdvisorFinding = AdvisorPage["findings"][number];
type AdvisorChange = AdvisorPage["changes"][number];
const PAGE_SIZE = 8;

function Guidance({ finding }: { finding: AdvisorFinding }) {
  const { action, verification } = finding;
  if (!action && !verification.length) return null;
  return (
    <details className="advisor-guidance">
      <summary>
        <Wrench size={13} aria-hidden />
        {action ? w.action : w.verify}
        <ChevronRight size={14} aria-hidden />
      </summary>
      <div>
        {action && <p>{action}</p>}
        {verification.length > 0 && (
          <>
            {action && <h4>{w.verify}</h4>}
            <ol>
              {verification.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          </>
        )}
        {action && <small>{w.advisorRecheck}</small>}
      </div>
    </details>
  );
}

function Finding({
  finding,
  renderStatements,
}: {
  finding: AdvisorFinding;
  renderStatements: RenderStatements;
}) {
  const tone =
    finding.severity === "high" ? "danger" : finding.severity === "medium" ? "warn" : "neutral";
  return (
    <li>
      <div className="advisor-labels">
        <span className={`severity-pill sev-${tone}`}>{finding.severity}</span>
        <span>{finding.category}</span>
      </div>
      <div>
        <h3>{finding.title}</h3>
        {finding.summary !== finding.title && <p>{finding.summary}</p>}
        {renderStatements(finding.statements)}
        <Guidance finding={finding} />
      </div>
    </li>
  );
}

function Change({ change }: { change: AdvisorChange }) {
  return (
    <li>
      <div className="advisor-labels">
        <GitCommitHorizontal size={15} aria-hidden />
        <span>{change.kind.replaceAll("-", " ")}</span>
      </div>
      <div>
        <h3>{change.title}</h3>
        {change.after || change.until ? (
          <p>{changeTime(change)}</p>
        ) : (
          <time dateTime={change.at}>{changeTime(change)}</time>
        )}
      </div>
    </li>
  );
}

function Results({
  items,
  empty,
  renderStatements,
}: {
  items: (AdvisorFinding | AdvisorChange)[];
  empty: string;
  renderStatements: RenderStatements;
}) {
  const [offset, setOffset] = useState(0);
  if (!items.length) return <p className="advisor-empty">{empty}</p>;
  const last = Math.floor((items.length - 1) / PAGE_SIZE) * PAGE_SIZE;
  const start = Math.min(offset, last);
  return (
    <>
      <ul className="advisor-results">
        {items
          .slice(start, start + PAGE_SIZE)
          .map((item) =>
            "severity" in item ? (
              <Finding key={item.id} finding={item} renderStatements={renderStatements} />
            ) : (
              <Change key={changeKey(item)} change={item} />
            ),
          )}
      </ul>
      {last > 0 && (
        <footer className="table-foot">
          <span aria-live="polite">
            {quantity(start + 1)}–{quantity(Math.min(start + PAGE_SIZE, items.length))}
            {" / "}
            {quantity(items.length)}
          </span>
          <div>
            <button
              type="button"
              className="button"
              disabled={!start}
              onClick={() => setOffset(start - PAGE_SIZE)}
            >
              <ChevronLeft size={14} aria-hidden />
              {w.prev}
            </button>
            <button
              type="button"
              className="button"
              disabled={start === last}
              onClick={() => setOffset(start + PAGE_SIZE)}
            >
              {w.next}
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>
        </footer>
      )}
    </>
  );
}

function OriginalAnswers({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="advisor-originals" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <FileSearch size={16} aria-hidden />
        {w.guidance}
        <ChevronRight size={15} aria-hidden />
      </summary>
      {open && children}
    </details>
  );
}

function emptyMessage(report: AdvisorPage, view: View) {
  if (view === "changes") {
    if (!report.changes_compared) return w.advisorNoComparison;
    return report.changes_incomplete ? w.incompleteRead : w.advisorNoChanges;
  }
  if (!report.findings_assessed) return w.advisorUnassessed;
  return report.findings_incomplete ? w.incompleteRead : w.advisorNoFindings;
}

function shownCount(listed: number, total: number, assessed: boolean) {
  if (!assessed) return "—";
  return total > listed ? `${quantity(listed)} / ${quantity(total)}` : quantity(listed);
}

export function Advisors({
  report,
  renderStatements,
  refreshing,
  children,
}: {
  report: AdvisorPage;
  renderStatements: RenderStatements;
  refreshing?: boolean;
  children: ReactNode;
}) {
  const { changes, recorded_at } = report;
  const findings = [...report.findings].sort((a, b) => higherSeverityFirst(a.severity, b.severity));
  const [selected, setSelected] = useState<View>(
    !findings.length && changes.length ? "changes" : "findings",
  );
  const high = findings.filter((finding) => finding.severity === "high");
  const view = selected === "high" && !high.length ? "findings" : selected;
  const items = view === "changes" ? changes : view === "high" ? high : findings;
  const filters: [View, string, string][] = [
    [
      "findings",
      w.advisorFindings,
      shownCount(findings.length, report.findings_total, report.findings_assessed),
    ],
    [
      "changes",
      w.advisorChanges,
      shownCount(changes.length, report.changes_total, report.changes_compared),
    ],
  ];
  if (high.length) filters.splice(1, 0, ["high", w.findings, quantity(high.length)]);
  const incomplete = view === "changes" ? report.changes_incomplete : report.findings_incomplete;
  return (
    <section className="panel advisor-panel" aria-label={w.published}>
      {refreshing && <ReadProgress />}
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2 className="icon-heading">
            <Layers3 size={17} aria-hidden />
            {w.published}
          </h2>
          <div className="advisor-meta">
            {recorded_at && (
              <span>
                {w.publishedAt} <time dateTime={recorded_at}>{stamp(recorded_at)}</time>
              </span>
            )}
            {report.inactive_findings > 0 && (
              <span>
                {w.advisorInactive} {quantity(report.inactive_findings)}
              </span>
            )}
          </div>
        </div>
        <div className="switcher" role="group" aria-label={w.changes}>
          {filters.map(([id, label, count]) => (
            <button type="button" key={id} aria-pressed={view === id} onClick={() => setSelected(id)}>
              {label} <strong>{count}</strong>
            </button>
          ))}
        </div>
      </header>
      {incomplete && items.length > 0 && (
        <p className="advisor-note">
          {view === "changes" ? w.advisorSomeChanges : w.advisorSomeFindings}
        </p>
      )}
      <Results
        key={view}
        items={items}
        empty={emptyMessage(report, view)}
        renderStatements={renderStatements}
      />
      <OriginalAnswers>{children}</OriginalAnswers>
    </section>
  );
}
