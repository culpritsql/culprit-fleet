import type { WarehouseFleetRow } from "../../vendor/culprit/app/src/gen/WarehouseFleetRow";
import type { WarehouseFleetRowTelemetry } from "../../vendor/culprit/app/src/gen/WarehouseFleetRowTelemetry";
import { Sparkline, quantity, relativeAge, stamp } from "./shared";
import { w } from "./i18n";

const usageKeys = ["cpu_pct", "memory_pct", "data_io_pct", "workers_pct"] as const;
type UsageKey = (typeof usageKeys)[number];

function usageLabel(key: UsageKey) {
  switch (key) {
    case "cpu_pct":
      return "CPU";
    case "memory_pct":
      return "MEM";
    case "data_io_pct":
      return w.fleetIO;
    case "workers_pct":
      return w.fleetWorkers;
  }
}

function history(telemetry?: WarehouseFleetRowTelemetry) {
  const samples = telemetry?.load_sparkline ?? telemetry?.cpu_sparkline;
  return samples && samples.length > 1 && samples.every(Number.isFinite) ? samples : null;
}

export function telemetryColumns(rows: WarehouseFleetRow[]) {
  const usage = usageKeys.filter((key) =>
    rows.some(({ telemetry }) => Number.isFinite(telemetry?.[key])),
  );
  const trend = rows.some(({ telemetry }) => history(telemetry));
  const waits = rows.some(({ telemetry }) => telemetry?.dominant_wait);
  return {
    usage,
    cpuTrend: trend && !rows.some(({ telemetry }) => telemetry?.load_sparkline?.length),
    trend,
    waits,
    count: Number(usage.length > 0) + Number(trend || waits),
  };
}

export type TelemetryColumns = ReturnType<typeof telemetryColumns>;

function Reading({ label, value }: { label: string; value?: number | null }) {
  const measured = value != null && Number.isFinite(value) && value >= 0;
  const text = !measured ? "—" : value > 0 && value < 0.1 ? "<0.1%" : quantity(value) + "%";
  return (
    <span className="fleet-reading">
      <span>{label}</span>
      <b>{text}</b>
      {measured && (
        <span className="fleet-meter" aria-hidden="true">
          <i style={{ width: Math.min(100, value) + "%" }} />
        </span>
      )}
    </span>
  );
}

export function trendLabel(columns: TelemetryColumns) {
  if (!columns.trend) return w.fleetWait;
  return columns.cpuTrend ? w.cpuTrend : w.trend;
}

export function FleetCharts({
  columns,
  telemetry,
  asOf,
}: {
  asOf: string;
  columns: TelemetryColumns;
  telemetry?: WarehouseFleetRowTelemetry & { measuredAt?: string };
}) {
  const samples = history(telemetry);
  const wait = telemetry?.dominant_wait;
  const sampled = telemetry?.measuredAt;
  const description = sampled && `${w.sampleAt} ${relativeAge(sampled, asOf)} · ${stamp(sampled)}`;
  return (
    <>
      {(columns.trend || columns.waits) && (
        <td className="fleet-waits" data-label={trendLabel(columns)}>
          <div>
            {samples && <Sparkline values={samples} />}
            {wait || (!samples && "—")}
          </div>
        </td>
      )}
      {columns.usage.length > 0 && (
        <td className="fleet-usage" data-label={w.fleetPressure}>
          <div className="fleet-meters" title={description} role="group" aria-label={description}>
            {columns.usage.map((key) => (
              <Reading key={key} label={usageLabel(key)} value={telemetry?.[key]} />
            ))}
          </div>
        </td>
      )}
    </>
  );
}
