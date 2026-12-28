import { useEffect, useRef, useState } from "react";
import { Bot, Check, ClipboardList, Clock3, Link2 } from "lucide-react";
import type { Engine } from "../../vendor/culprit/app/src/gen/Engine";
import type { ArchiveScope } from "./api";
import type { DerivedIncident } from "./archiveTypes";
import { attribution, attributionSummary } from "./caseFacts";
import { w } from "./i18n";
import { putRange, spaClick, type ArchiveRange } from "./navigation";
import { ObservationTimes } from "./ObservationTimes";
import { formatDurationMs, relativeAge, stamp } from "./shared";

type CopyAction = "brief" | "prompt" | "link";

function useCopyFeedback() {
  const [result, setResult] = useState<CopyAction | "failed" | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!result || result === "failed") return;
    const timeout = window.setTimeout(() => setResult(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [result]);

  async function copy(action: CopyAction, text: string) {
    const attempt = ++latest.current;
    setResult(null);
    try {
      await navigator.clipboard.writeText(text);
      if (attempt === latest.current) setResult(action);
    } catch {
      if (attempt === latest.current) setResult("failed");
    }
  }

  return { copy, result };
}

type Props = ArchiveScope & {
  incident: DerivedIncident;
  range: ArchiveRange;
  published: boolean;
  dbName?: string;
  engine?: Engine | null;
  environment?: string | null;
};

export function CaseHeader({
  incident,
  connection,
  resource,
  range,
  published,
  dbName,
  engine,
  environment,
}: Props) {
  const { copy, result } = useCopyFeedback();
  const entry = incident.entry;
  const permalink = new URL(location.href);
  putRange(permalink.searchParams, range);
  permalink.searchParams.set("incident", entry.revision_id);

  const lifecycleTone =
    entry.lifecycle === "active"
      ? "danger"
      : entry.lifecycle === "resolved"
        ? "observed"
        : "partial";

  const spanMs = Date.parse(entry.last_seen_at) - Date.parse(entry.first_seen_at);
  const spanLabel =
    Number.isFinite(spanMs) && spanMs >= 0 ? `${formatDurationMs(spanMs)} span` : null;

  const refClock = range.recorded_before;
  const lastSeenRel = relativeAge(entry.last_seen_at, refClock);
  const firstSeenRel = relativeAge(entry.first_seen_at, refClock);

  const targetLabel = [
    dbName ?? incident.display.database_name ?? incident.display.connection_alias ?? "Database",
    engine ? engine.toUpperCase() : null,
    environment ?? incident.display.environment ?? null,
    connection.name,
  ]
    .filter(Boolean)
    .join(" · ");

  const buildSlackBrief = () => {
    return [
      `*[${entry.lifecycle.toUpperCase()}] ${targetLabel}* — ${entry.title}`,
      `• *Window:* ${stamp(entry.first_seen_at)} → ${stamp(entry.last_seen_at)}${spanLabel ? ` (${spanLabel})` : ""}`,
      `• *Impact:* ${incident.victim_summary}`,
      `• *Attribution* ${attributionSummary(incident.case)}`,
      `• *Fix:* ${incident.developer_action}`,
      `• *Triage link:* ${permalink.href}`,
    ].join("\n");
  };

  const buildAgentPrompt = () => {
    return [
      `Investigate and fix database incident "${entry.title}" on ${targetLabel}.`,
      `Archive: "${connection.name}" | namespace_id: "${resource.namespace_id}" | database: "${resource.database}" | revision_id: "${entry.revision_id}" | around: "${entry.last_seen_at}"`,
      attributionSummary(incident.case, true),
      `Recommended remediation: ${incident.developer_action}`,
      `Verification check: ${incident.verification}`,
    ]
      .filter(Boolean)
      .join("\n");
  };

  return (
    <>
      <div className="case-title">
        <div className="case-badges">
          <span className={`status ${lifecycleTone}`}>
            <i />
            {entry.lifecycle}
          </span>
          <span className="case-meta-pill">
            <ClipboardList size={12} />
            {published && <span>{w.publishedDiagnosis} · </span>}
            {attribution[incident.case.status]}
          </span>
          {spanLabel && <span className="case-meta-pill">{spanLabel}</span>}
          {lastSeenRel && (
            <span className="case-meta-pill case-rel-pill">
              <Clock3 size={11} />
              {entry.lifecycle === "active"
                ? w.beganAt.replace("{time}", firstSeenRel || stamp(entry.first_seen_at))
                : w.seenAt.replace("{time}", lastSeenRel)}
            </span>
          )}
        </div>

        <div className="case-share-actions">
          <button
            type="button"
            className="chip case-action-chip"
            aria-label="Copy incident brief"
            onClick={() => copy("brief", buildSlackBrief())}
          >
            {result === "brief" ? <Check size={12} /> : <ClipboardList size={12} />}
            <span>{result === "brief" ? "Copied brief" : "Copy brief"}</span>
          </button>
          <button
            type="button"
            className="chip case-action-chip"
            aria-label="Copy coding agent prompt"
            onClick={() => copy("prompt", buildAgentPrompt())}
          >
            {result === "prompt" ? <Check size={12} /> : <Bot size={12} />}
            <span>{result === "prompt" ? "Copied prompt" : "Copy agent prompt"}</span>
          </button>
          <a
            className="permalink-chip"
            href={permalink.pathname + permalink.search}
            onClick={(e) => {
              spaClick(e);
              void copy("link", permalink.href);
            }}
          >
            {result === "link" ? <Check size={13} /> : <Link2 size={13} />}
            {w.permalink}
          </a>
        </div>
      </div>

      {result === "failed" && (
        <p role="alert" className="notice">
          Copy failed. Check clipboard access and try again.
        </p>
      )}
      <h2>{entry.title}</h2>
      <p className="lead">{incident.victim_summary}</p>
      <ObservationTimes
        first={entry.first_seen_at}
        last={entry.last_seen_at}
        recorded={entry.recorded_at}
        referenceIso={refClock}
      />
    </>
  );
}
