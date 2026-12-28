import type { WindowTelemetry } from "../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { ArchiveRange } from "./navigation";
import { resourcePercent, resourceSamples, validResourcePercent } from "./resourceMeasurements";
import { stamp } from "./shared";
import { w } from "./i18n";

interface Props {
  telemetry?: WindowTelemetry;
  range: ArchiveRange;
  pending?: boolean;
  compact: boolean;
}

export function TriageReadings({ telemetry, range, pending, compact }: Props) {
  const sample = resourceSamples(telemetry, range).at(-1);
  const metrics = [
    { label: "CPU", value: sample?.cpu_pct },
    { label: w.resourceMemory, value: sample?.memory_pct },
    { label: w.fleetIO, value: sample?.data_io_pct },
  ];
  if (!compact) metrics.push({ label: w.resourceWorker, value: sample?.workers_pct });

  const readings = metrics.flatMap<{ label: string; text: string | null }>(({ label, value }) => {
    if (pending) return [{ label, text: null }];
    return value !== undefined && validResourcePercent(value)
      ? [{ label, text: resourcePercent(value) }]
      : [];
  });
  if (!readings.length) return null;
  return (
    <dl
      className={compact ? "situation-kpis" : "triage-readings"}
      title={sample && stamp(sample.at)}
      aria-hidden={pending}
    >
      {readings.map(({ label, text }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{text ?? <i className="pending-reading" />}</dd>
        </div>
      ))}
    </dl>
  );
}
