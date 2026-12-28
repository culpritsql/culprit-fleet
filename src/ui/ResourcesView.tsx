import { Cpu } from "lucide-react";
import { useMemo } from "react";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { ArchiveScope } from "./api";
import type { ArchiveRange } from "./navigation";
import { w } from "./i18n";
import { EmptyResult } from "./ReportState";
import { SessionActivity } from "./SessionActivity";
import { HostCapacity, Replication } from "./resources/Cluster";
import { BlockingReports, DeadlockGraphs } from "./resources/LockEvidence";
import { measurements } from "./resources/measurements";
import { MemoryClerks } from "./resources/MemoryClerks";
import { MemoryPressure } from "./resources/MemoryPressure";
import { ScheduledJobs } from "./resources/ScheduledJobs";
import { Storage } from "./resources/Storage";
import { UsageCharts } from "./resources/UsageCharts";
import { Waits } from "./resources/Waits";

import type { QueryTotals } from "./publishedPages";

export function ResourcesView({
  data,
  range,
  scope,
  showEmpty = true,
  totals,
}: {
  showEmpty?: boolean;
  totals?: QueryTotals | null;
  data: Pick<WarehouseWindowReport, "telemetry" | "discovery_complete">;
  range: ArchiveRange;
  scope: ArchiveScope;
}) {
  const { telemetry } = data;
  const { charts, waits, hasSamples, nodeResources, latestStorage, latestClerks } = useMemo(
    () => measurements(telemetry, range, totals),
    [telemetry, range.from, range.until, totals],
  );
  const activity = telemetry?.activity ?? [];
  const deadlocks = telemetry?.deadlocks ?? [];
  const replication = telemetry?.replication?.at(-1)?.report;
  const grants = telemetry?.memory_grants?.at(-1);
  const spills = telemetry?.spills?.at(-1)?.report;
  const jobs = telemetry?.jobs?.at(-1)?.section;

  // A panel's visibility also determines whether the window has anything to show.
  const panels = [
    charts.length > 0 && <UsageCharts key="usage" charts={charts} />,
    nodeResources.length > 0 && <HostCapacity key="hosts" captures={nodeResources} />,
    waits.categories.length > 0 && <Waits key="waits" {...waits} />,
    telemetry && activity.length > 0 && (
      <SessionActivity
        key="activity"
        telemetry={telemetry}
        discoveryComplete={data.discovery_complete}
        range={range}
        scope={scope}
      >
        <BlockingReports activity={activity} />
      </SessionActivity>
    ),
    deadlocks.length > 0 && <DeadlockGraphs key="deadlocks" deadlocks={deadlocks} />,
    replication && <Replication key="replication" report={replication} />,
    latestStorage && <Storage key="storage" report={latestStorage} />,
    latestClerks && <MemoryClerks key="clerks" report={latestClerks} />,
    (grants || spills) && <MemoryPressure key="pressure" grants={grants} spills={spills} />,
    jobs && <ScheduledJobs key="jobs" section={jobs} />,
  ];
  if (panels.some(Boolean)) return <div className="resources-stack">{panels}</div>;
  if (!showEmpty) return null;
  const empty = hasSamples ? w.resourceNoSample : w.emptyResources;
  return (
    <EmptyResult icon={Cpu} range={range} title={data.discovery_complete ? empty : w.incompleteRead} />
  );
}
