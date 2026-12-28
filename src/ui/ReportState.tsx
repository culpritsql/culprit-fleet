import type { IncidentIndex } from "./incidentIndex";
import { ChevronRight, Clock3, History, Info, type LucideIcon } from "lucide-react";
import { w } from "./i18n";
import { rangeUrl, spaClick, type ArchiveRange } from "./navigation";
import { stamp } from "./shared";
import type { WarehouseWindowReport } from "../../vendor/culprit/packages/culprit-archive-client/src";
import "./report-state.css";

type Bounds = Pick<ArchiveRange, "from" | "until">;

export function EmptyResult({
  icon: Icon,
  title,
  range,
  hint,
  action,
}: {
  icon: LucideIcon;
  title: string;
  range?: ArchiveRange;
  hint?: string;
  action?: React.ReactNode;
}) {
  const previous = range && previousWindow(range);
  return (
    <div className="empty-result">
      <span className="empty-result-icon">
        <Icon size={20} aria-hidden />
      </span>
      <div className="empty-result-copy">
        <h3>{title}</h3>
        {hint && <p>{hint}</p>}
        {range && <ObservedRange range={range} />}
      </div>
      {action ??
        (previous && (
          <a className="button" onClick={spaClick} href={rangeUrl(previous)}>
            <History size={15} aria-hidden />
            {w.previousWindow}
          </a>
        ))}
    </div>
  );
}

function previousWindow({ from, until, recorded_before }: ArchiveRange) {
  const end = Date.parse(from);
  const duration = Date.parse(until) - end;
  const start = new Date(end - duration);
  if (!(duration > 0) || !Number.isFinite(start.valueOf())) return null;
  return { from: start.toISOString(), until: from, recorded_before };
}

export function ObservedRange({ range }: { range: Bounds }) {
  return (
    <span className="observed-range">
      <Clock3 size={13} aria-hidden />
      <span>
        <time dateTime={range.from}>{stamp(range.from)}</time> –{" "}
        <time dateTime={range.until}>{stamp(range.until)}</time>
      </span>
    </span>
  );
}

export function ReadNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="read-note">
      <Info size={14} aria-hidden />
      {children}
    </p>
  );
}

export function ReadDetails({
  reasons,
  partial = false,
}: {
  reasons: string[];
  partial?: boolean;
}) {
  const lines = [...new Set(reasons.map((item) => item.trim()).filter(Boolean))];
  if (partial) return <ReadNote>{w.incompleteRead}</ReadNote>;
  if (!lines.length) return null;
  return (
    <details className="read-details">
      <summary>
        <Info size={14} aria-hidden />
        {w.dataDetails}
        <ChevronRight size={14} aria-hidden />
      </summary>
      <ul>
        {lines.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </details>
  );
}

type IncidentReport = WarehouseWindowReport["incidents"] | IncidentIndex;

export function IncidentNote({ report }: { report: IncidentReport }) {
  const gaps = "gaps" in report ? report.gaps : [];
  if (
    gaps.some(
      ({ kind }) =>
        kind === "original-differs" || kind === "original-unavailable" || kind === "damaged-rows",
    )
  ) {
    return <ReadNote>{w.someUnverified}</ReadNote>;
  }
  if (report.discovery_complete) return null;
  const limited = gaps.some(
    ({ kind }) =>
      kind === "capture-limit" || kind === "candidate-limit" || kind === "episode-limit",
  );
  return (
    <ReadNote>
      {w.limitedIncidents}
      {limited && `. ${w.narrowRead}.`}
    </ReadNote>
  );
}

// Pagination and edge-aligned measurement intervals are normal. A page owns
// one notice only for a limit or missing evidence that affects its results.
export function WindowNotes({
  data,
  includeWorkload = false,
}: {
  data: WarehouseWindowReport;
  includeWorkload?: boolean;
}) {
  if (
    includeWorkload &&
    data.workload.kind === "evaluated" &&
    !data.workload.analysis.sections.some((s) => s.analysis.workload?.queries.length)
  )
    return null;
  const gaps = data.gaps.filter(
    ({ kind }) => kind !== "more-cases" && kind !== "more-published-analyses",
  );
  if (
    gaps.some(
      ({ kind }) =>
        kind === "unavailable-analysis-inputs" ||
        kind === "original-unavailable" ||
        kind === "damaged-rows" ||
        kind === "incomplete-published-analysis",
    )
  ) {
    return <ReadNote>{w.someUnverified}</ReadNote>;
  }
  if (gaps.some(({ kind }) => kind === "read-limit-reached" || kind === "original-limit")) {
    return <ReadNote>{w.narrowRead}</ReadNote>;
  }
  if (data.discovery_complete || (!gaps.length && data.gaps.length)) return null;
  return <ReadNote>{includeWorkload ? w.someRanked : w.incompleteRead}</ReadNote>;
}
