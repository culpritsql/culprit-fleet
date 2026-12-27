import { HardDrive } from "lucide-react";
import type { StorageFileSummary } from "../../../vendor/culprit/app/src/gen/StorageFileSummary";
import type { StorageReport } from "../archiveTypes";
import { w } from "../i18n";
import { resourcePercent } from "../resourceMeasurements";
import { quantity } from "../shared";
import { MetricChips, ResourceHeader } from "./ResourcePanel";
import { gibibytes, percentage } from "./values";

function byteCount(counter: string | null) {
  return counter == null ? null : Number(counter);
}

function FileSpace({ files }: { files: StorageFileSummary }) {
  const allocated = byteCount(files.data_allocated_bytes);
  const used = byteCount(files.data_used_bytes);
  const log = byteCount(files.log_catalog_allocated_bytes);
  const usedPct = percentage(used, allocated);
  return (
    <div className="ops-kpi-band">
      <div>
        <small>Data used / allocated</small>
        <strong>
          {gibibytes(used)} / {gibibytes(allocated)}
        </strong>
        {usedPct !== null && (
          <div className="ops-inline-meter">
            <div className="track">
              <i className="seg-cpu" style={{ width: `${Math.min(usedPct, 100)}%` }} />
            </div>
            <span>{resourcePercent(usedPct)}</span>
          </div>
        )}
      </div>
      <div>
        <small>Log / WAL allocated</small>
        <strong>{gibibytes(log)}</strong>
      </div>
      {files.fields.map((f) => (
        <div key={f.key}>
          <small>{f.label}</small>
          <strong>{f.value ?? "—"}</strong>
        </div>
      ))}
    </div>
  );
}

export function Storage({ report }: { report: StorageReport }) {
  const files = report.file_summary;
  return (
    <section className="panel">
      <ResourceHeader
        icon={HardDrive}
        title={report.title || "Storage & file space capacity"}
        summary={report.summary}
      >
        {files && (
          <span className="case-meta-pill">
            {w.resourceFileCounts
              .replace("{data}", quantity(files.data_file_count))
              .replace("{log}", quantity(files.log_file_count))}
          </span>
        )}
      </ResourceHeader>
      {files && <FileSpace files={files} />}
      {report.entries.length > 0 && (
        <div className="ops-cards-grid">
          {report.entries.map((entry) => (
            <div key={entry.observation_key} className="ops-subcard">
              <div className="ops-subcard-top">
                <strong>{entry.title}</strong>
                <span className="category-pill">{entry.scope}</span>
              </div>
              <p>{entry.explanation}</p>
              <MetricChips items={entry.fields} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
