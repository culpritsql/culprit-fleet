import type { WarehouseWindowReport } from "../../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { WindowPurpose } from "../api";
import type { AdvisorPage, ArchivePage, Rankings } from "../publishedPages";
import type { IncidentPage } from "../incidentIndex";
import { incidentPage } from "./incidentPages";
import { operations, signals, totals } from "./measurements";

export type DemoPurpose = WindowPurpose | "incident-index";

function advisors(report: WarehouseWindowReport): AdvisorPage {
  const latest = report.published[0];
  const findings = (latest?.findings ?? []).flatMap(({ finding: item }) => {
    const { finding, case: evidence } = item;
    if (finding.inactive) return [];
    const entries = evidence.participants.entries.flatMap((p) =>
      p.statements.map((item) => ({ item })),
    );
    return [
      {
        id: finding.id,
        category: finding.category,
        severity: finding.severity,
        title: finding.title,
        summary: finding.summary,
        action: finding.fix?.summary ?? null,
        verification: finding.verify,
        statements: entries.length ? { status: evidence.status, entries } : undefined,
      },
    ];
  });
  const changes = (latest?.changes ?? []).map(({ change: item }) => {
    const { id, kind, source, at, minor, action, after, until, title, detail } = item.change;
    return {
      id,
      kind,
      source,
      at,
      minor,
      action,
      after,
      until,
      title: title.text,
      detail: detail?.text,
    };
  });
  return {
    recorded_at: latest?.context.description.recorded_at ?? null,
    partial: false,
    findings_incomplete: false,
    changes_incomplete: false,
    findings_total: findings.length,
    changes_total: changes.length,
    findings_assessed: !!latest,
    changes_compared: !!latest,
    inactive_findings: (latest?.findings.length ?? 0) - findings.length,
    findings,
    changes,
  };
}

function rankings(report: WarehouseWindowReport): Rankings {
  const sections = report.workload.kind === "evaluated" ? report.workload.analysis.sections : [];
  return {
    intervals: sections.length,
    partial: false,
    unranked: 0,
    sections: sections.flatMap((section) => {
      const workload = section.analysis.workload;
      if (!workload) return [];
      return [
        {
          source: section.scope_id,
          from: section.observed.from,
          until: section.observed.until,
          cohort: { id: workload.source, qualifiers: {} },
          population: section.population.kind === "population" ? section.population.identity : null,
          queries: workload.queries.map((query) => ({
            ...query,
            plan: null,
            plan_history: undefined,
          })),
          labels: {},
          origins: {},
          plan_references: section.plan_references,
          comparison: section.comparison?.changes ?? null,
        },
      ];
    }),
  };
}

// Both the static demo and the local HTTP demo follow the archive's page
// contract. A native report is still available through the normal evidence read.
export function project(
  report: WarehouseWindowReport,
  purpose?: DemoPurpose,
  revision?: string,
): ArchivePage | IncidentPage {
  const { telemetry } = report;
  switch (purpose) {
    case "incident-index":
      return incidentPage(report.incidents, revision);
    case "answers":
      return { published_view: "advisors", data: advisors(report) };
    case "timeline":
    case "resources":
      if (telemetry) return { published_view: "signals", data: signals(telemetry) };
      break;
    case "workload":
      return { published_view: "workload", data: rankings(report) };
    case "operations":
      return { published_view: "operations", data: telemetry ? operations(telemetry) : null };
    case "query-totals": {
      const analysis = report.workload.kind === "evaluated" && report.workload.analysis.sections[0];
      return {
        published_view: "query-totals",
        data: totals(
          analysis ? (analysis.analysis.workload ?? undefined) : undefined,
          report.incidents,
          report.incidents.recorded_before,
        ),
      };
    }
    case "schema":
      if (telemetry?.schema)
        return { published_view: "schema", data: { schema: telemetry.schema, limitations: [] } };
  }
  return report;
}
