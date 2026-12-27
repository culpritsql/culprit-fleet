import type { NodeResources } from "../../vendor/culprit/app/src/gen/NodeResources";
import type { WindowTelemetry } from "../../vendor/culprit/app/src/gen/WindowTelemetry";
import type { MemoryClerkReport, StorageReport } from "./archiveTypes";

// Each engine owns its native reports. Unrelated points must not erase the latest
// reading of another kind in the same window.
export function engineResources(telemetry?: WindowTelemetry | null) {
  const nodeResources: NodeResources[] = [];
  let latestStorage: StorageReport | undefined;
  let latestClerks: MemoryClerkReport | undefined;

  for (const { report } of telemetry?.engine_reports ?? []) {
    const data = report.report;
    if (report.engine === "yugabyte" && data.kind === "node_resources") {
      nodeResources.push(data.body);
    }
    if (report.engine !== "mssql") continue;
    if (data.kind === "storage") latestStorage = data.body;
    if (data.kind === "memory_clerks") latestClerks = data.body;
  }
  return { nodeResources, latestStorage, latestClerks };
}
