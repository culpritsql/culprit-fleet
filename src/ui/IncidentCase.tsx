import { useState } from "react";
import { ArrowUpRight, CheckCircle2, Users, Wrench } from "lucide-react";
import type { DerivedIncident, QueryStat } from "./archiveTypes";
import type { Engine } from "../../vendor/culprit/app/src/gen/Engine";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { InvestigationScope } from "./investigationReads";
import { CaseEvidence } from "./CaseEvidence";
import { CaseHeader } from "./CaseHeader";
import { IncidentParticipants } from "./IncidentParticipants";
import { useIncidentPlanLinks } from "./IncidentPlanLinks";
import { participantName } from "./caseFacts";
import { sectionUrl, spaClick, type ArchiveRange } from "./navigation";
import { QueryInspectorDrawer } from "./QueryInspectorDrawer";
import { formatDurationMs, stamp } from "./shared";
import { w } from "./i18n";

export function IncidentCase({
  incident,
  published,
  connection,
  resource,
  windows,
  windowReport,
  dbName,
  engine,
  environment,
  range,
}: InvestigationScope & {
  incident: DerivedIncident;
  published: boolean;
  windowReport?: WarehouseWindowReport | null;
  dbName?: string;
  engine?: Engine | null;
  environment?: string | null;
  range: ArchiveRange;
}) {
  const [inspected, setInspected] = useState<{ analysisId: string; queryId: string } | null>(null);
  const plans = useIncidentPlanLinks(windows, range, windowReport);
  const { participants } = incident.case;
  // Check identity across all populations, but always show the selected population's own totals and plans.
  const sections =
    windowReport?.workload.kind === "evaluated" ? windowReport.workload.analysis.sections : [];
  const workloadQueries = sections.flatMap((section) => section.analysis.workload?.queries ?? []);
  function inspect(query: QueryStat) {
    plans.close();
    const owner = sections.find((section) => section.analysis.workload?.queries.includes(query));
    if (owner) setInspected({ analysisId: owner.analysis_id, queryId: query.id });
  }
  const selectedSection = sections.find((section) => section.analysis_id === inspected?.analysisId);
  const drawerQueries = selectedSection?.analysis.workload?.queries ?? [];
  const selectedIndex = drawerQueries.findIndex((query) => query.id === inspected?.queryId);

  return (
    <article className="panel case">
      <CaseHeader
        incident={incident}
        connection={connection}
        resource={resource}
        range={range}
        published={published}
        dbName={dbName}
        engine={engine}
        environment={environment}
      />
      <div className="case-columns">
        <div>
          <IncidentParticipants
            answer={incident.case}
            planLinks={plans.links}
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
                        seen.wait?.elapsed_ms != null &&
                          formatDurationMs(Number(seen.wait.elapsed_ms)),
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

      <CaseEvidence incident={incident} connection={connection} resource={resource} />
      {plans.drawer}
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
