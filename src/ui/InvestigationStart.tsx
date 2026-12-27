import { Activity, ArrowUpRight, CircleCheck, Database, History, Info, ListOrdered } from "lucide-react";
import type { WarehouseIncidentView } from "../../vendor/culprit/app/src/gen/WarehouseIncidentView";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import { sectionUrl, spaClick } from "./navigation";
import { resourcePercent, resourceSamples } from "./resourceMeasurements";
import { stamp } from "./shared";
import { w } from "./i18n";
import "./investigation-start.css";

type Report = WarehouseIncidentView["report"];

function LastObservation({
  report,
  windowReport,
}: {
  report: Report;
  windowReport: Pick<WarehouseWindowReport, "telemetry"> | null;
}) {
  const sample = resourceSamples(windowReport?.telemetry, report).at(-1);
  if (!sample) return null;
  const readings = [
    { label: "CPU", value: sample.cpu_pct },
    { label: w.resourceMemory, value: sample.memory_pct },
    { label: w.fleetIO, value: sample.data_io_pct },
    { label: w.resourceWorker, value: sample.workers_pct },
  ].filter(({ value }) => value != null && Number.isFinite(value));
  if (!readings.length) return null;
  return (
    <dl className="triage-readings">
      {readings.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{resourcePercent(value!)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Empty triage describes only the incident index, never database health. */
export function InvestigationStart({
  report,
  windowReport,
  missingRevision,
}: {
  report: Report;
  windowReport: Pick<WarehouseWindowReport, "telemetry"> | null;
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
      <LastObservation report={report} windowReport={windowReport} />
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
