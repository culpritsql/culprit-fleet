import {
  Activity,
  ArrowUpRight,
  CircleCheck,
  Database,
  History,
  Info,
  ListOrdered,
} from "lucide-react";
import type { IncidentIndex } from "./incidentIndex";
import type { ReactNode } from "react";
import { sectionUrl, spaClick } from "./navigation";
import { stamp } from "./shared";
import { w } from "./i18n";
import "./investigation-start.css";

/** Empty triage describes only the incident index, never database health. */
export function InvestigationStart({
  report,
  readings,
  missingRevision,
}: {
  report: IncidentIndex;
  readings: ReactNode;
  missingRevision: boolean;
}) {
  const complete = !missingRevision && report.discovery_complete;
  const Icon = missingRevision ? History : complete ? CircleCheck : Info;
  const links = [
    { view: "workload", title: w.workload, detail: w.triageQueries, icon: ListOrdered },
    { view: "resources", title: w.resourcesTab, detail: w.triageResources, icon: Activity },
    { view: "schema", title: w.schema, detail: w.triageSchema, icon: Database },
  ] as const;
  return (
    <section className="panel triage-overview">
      <div className="triage-result">
        <Icon className={complete ? "triage-checked" : "triage-limited"} size={22} />
        <div>
          <h2>{missingRevision ? w.missingCase : complete ? w.none : w.limitedIncidents}</h2>
          <span>
            {w.asof} <time dateTime={report.recorded_before}>{stamp(report.recorded_before)}</time>
          </span>
        </div>
      </div>
      {readings}
      <div className="triage-links">
        {links.map(({ view, title, detail, icon: LinkIcon }) => (
          <a key={view} href={sectionUrl(view)} onClick={spaClick}>
            <LinkIcon size={17} aria-hidden />
            <strong>{title}</strong>
            <ArrowUpRight size={14} aria-hidden />
            <span>{detail}</span>
          </a>
        ))}
      </div>
    </section>
  );
}
