import type { DerivedIncident, QueryStat } from "./archiveTypes";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Clock3,
  Fingerprint,
  Link2,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import type { Engine } from "../../vendor/culprit/app/src/gen/Engine";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { ArchiveScope as Archive } from "./api";
import { Evidence } from "./Evidence";
import { IncidentParticipants } from "./IncidentParticipants";
import { attribution, attributionSummary, caseEvidence, participantName } from "./caseFacts";
import { evidenceKey, evidenceLabel } from "./evidenceIdentity";
import { putRange, sectionUrl, spaClick, type ArchiveRange } from "./navigation";
import { ObservationTimes } from "./ObservationTimes";
import { QueryInspectorDrawer } from "./QueryInspectorDrawer";
import { formatDurationMs, relativeAge, stamp } from "./shared";
import { w } from "./i18n";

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

export function IncidentCase({
  incident,
  connection,
  resource,
  windowReport,
  dbName,
  engine,
  environment,
  range,
}: Archive & {
  incident: DerivedIncident;
  windowReport?: WarehouseWindowReport | null;
  dbName?: string;
  engine?: Engine | null;
  environment?: string | null;
  range: ArchiveRange;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const { copy, result } = useCopyFeedback();
  const [inspected, setInspected] = useState<{ analysisId: string; queryId: string } | null>(null);
  const originals = useMemo(() => {
    const refs = [incident.revision_reference, ...caseEvidence(incident.case)];
    return new Map(refs.map((ref) => [evidenceKey(ref), ref]));
  }, [incident]);
  const selected = selectedKey ? originals.get(selectedKey) : undefined;
  const { participants } = incident.case;
  const entry = incident.entry;
  const permalink = new URL(location.href);
  putRange(permalink.searchParams, range);
  permalink.searchParams.set("incident", entry.revision_id);

  const lifecycleTone =
    entry.lifecycle === "active" ? "danger" : entry.lifecycle === "resolved" ? "observed" : "partial";

  const spanMs = Date.parse(entry.last_seen_at) - Date.parse(entry.first_seen_at);
  const spanLabel = Number.isFinite(spanMs) && spanMs >= 0 ? `${formatDurationMs(spanMs)} span` : null;

  const refClock = range.recorded_before;
  const lastSeenRel = relativeAge(entry.last_seen_at, refClock);
  const firstSeenRel = relativeAge(entry.first_seen_at, refClock);

  // Check identity across all populations, but always show the selected population's own totals and plans.
  const sections =
    windowReport?.workload.kind === "evaluated" ? windowReport.workload.analysis.sections : [];
  const workloadQueries = sections.flatMap((section) => section.analysis.workload?.queries ?? []);
  function inspect(query: QueryStat) {
    const owner = sections.find((section) => section.analysis.workload?.queries.includes(query));
    if (owner) setInspected({ analysisId: owner.analysis_id, queryId: query.id });
  }
  const selectedSection = sections.find((section) => section.analysis_id === inspected?.analysisId);
  const drawerQueries = selectedSection?.analysis.workload?.queries ?? [];
  const selectedIndex = drawerQueries.findIndex((query) => query.id === inspected?.queryId);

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
    <article className="panel case">
      <div className="case-title">
        <div className="case-badges">
          <span className={`status ${lifecycleTone}`}>
            <i />
            {entry.lifecycle}
          </span>
          <span className="case-meta-pill">
            <ShieldCheck size={12} />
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

      <div className="case-columns">
        <div>
          <IncidentParticipants
            answer={incident.case}
            workloadQueries={workloadQueries}
            onInspectIndex={(idx) => inspect(workloadQueries[idx])}
          />
          <section className="case-section action-grid">
            <div className="action-box action-fix">
              <h3>
                <Wrench size={14} />
                {w.action}
              </h3>
              <p>{incident.developer_action}</p>
            </div>
            <div className="action-box action-verify">
              <h3>
                <CheckCircle2 size={14} />
                {w.verify}
              </h3>
              <p>{incident.verification}</p>
            </div>
          </section>
        </div>

        <aside className="case-intel-rail">
          <div className="intel-rail-block">
            <div className="intel-rail-head">
              <h3>
                <Users size={15} />
                Participants &amp; callers
              </h3>
              <a className="rail-jump-link" href={sectionUrl("resources")} onClick={spaClick}>
                {w.resourcesTab} <ArrowUpRight size={12} />
              </a>
            </div>
            <div className="attribution-stack">
              {participants.entries.map((actor) => (
                <div className="attr-card" key={actor.id}>
                  <div className="attr-card-eyebrow">{participantName(actor)}</div>
                  <strong className="attr-service-name">
                    {actor.client?.application ?? actor.client_library ?? "Application unknown"}
                  </strong>
                  <div className="attr-meta-tags">
                    {actor.client?.user && <code>{actor.client.user}</code>}
                    {actor.client?.host && <code>{actor.client.host}</code>}
                    {actor.client_process_id && <span>PID {actor.client_process_id}</span>}
                  </div>
                  {actor.sightings.map((seen, i) => (
                    <p className="attr-note" key={i}>
                      {[
                        stamp(seen.observed_at),
                        seen.state,
                        seen.command,
                        seen.wait?.wait_type,
                        seen.wait?.elapsed_ms != null && formatDurationMs(Number(seen.wait.elapsed_ms)),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  ))}
                </div>
              ))}
              {participants.entries.length === 0 && (
                <p className="muted rail-empty-note">No individual participants recorded.</p>
              )}
            </div>
          </div>
        </aside>
      </div>

      <footer className="case-provenance-strip">
        <div className="provenance-strip-head">
          <span className="provenance-strip-title">
            <Fingerprint size={13} />
            <strong>{w.orig}</strong>
            <small>
              {originals.size} {originals.size === 1 ? "record" : "records"} · {w.at} ·{" "}
              {attribution[incident.case.status]}
            </small>
          </span>
        </div>
        <div className="evidence-chip-grid">
          {Array.from(originals, ([key, ref]) => {
            const isSel = selectedKey === key;
            return (
              <button
                type="button"
                key={key}
                data-evidence-key={key}
                className="evidence-button"
                data-selected={Boolean(isSel)}
                onClick={() => setSelectedKey(isSel ? null : key)}
              >
                <span>
                  <strong>{ref.stream}</strong>
                  <small>{evidenceLabel(ref)}</small>
                </span>
                <ChevronRight
                  size={14}
                  className={isSel ? "select-chevron rotated" : "select-chevron"}
                />
              </button>
            );
          })}
        </div>
        {selected && (
          <Evidence key={selectedKey} reference={selected} connection={connection} resource={resource} />
        )}
      </footer>

      {selectedSection && selectedIndex >= 0 && (
        <QueryInspectorDrawer
          archive={{ scope: { connection, resource }, references: selectedSection.plan_references }}
          queries={drawerQueries}
          selectedIndex={selectedIndex}
          totals={{
            totalTime: drawerQueries.reduce((sum, q) => sum + q.total_time_ms, 0),
            totalCpu: drawerQueries.reduce((sum, q) => sum + (q.cpu_time_ms ?? 0), 0),
            totalReads: drawerQueries.reduce((sum, q) => sum + (q.logical_reads ?? 0), 0),
          }}
          onSelectIndex={(index) => inspect(drawerQueries[index])}
          onClose={() => setInspected(null)}
        />
      )}
    </article>
  );
}
