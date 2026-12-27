import { Network } from "lucide-react";
import type { NodeResources } from "../../../vendor/culprit/app/src/gen/NodeResources";
import type { ReplicationReport } from "../../../vendor/culprit/app/src/gen/ReplicationReport";
import { w } from "../i18n";
import { resourcePercent } from "../resourceMeasurements";
import { ResourceHeader } from "./ResourcePanel";
import { gibibytes } from "./values";

function cpuUsage(fraction: number | null) {
  return fraction == null ? "—" : resourcePercent(fraction * 100);
}

export function HostCapacity({ captures }: { captures: NodeResources[] }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2>Host &amp; cluster node capacity</h2>
          <small>Physical / VM memory and CPU utilization captured with operational telemetry</small>
        </div>
      </header>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Node</th>
              <th>Status</th>
              <th>Host RAM</th>
              <th>Available RAM</th>
              <th>User CPU</th>
              <th>System CPU</th>
            </tr>
          </thead>
          <tbody>
            {captures.flatMap(({ nodes }, capture) =>
              nodes.map((node, index) => (
                <tr key={`${capture}:${index}`}>
                  <td>
                    <strong>{node.node}</strong>
                  </td>
                  <td>
                    <span className={node.available ? "status observed" : "status stale"}>
                      <i />
                      {node.available ? w.states.observed : w.fleetUnknown}
                    </span>
                  </td>
                  <td>{gibibytes(node.host_memory_total_bytes)}</td>
                  <td>{gibibytes(node.host_memory_available_bytes)}</td>
                  <td>{cpuUsage(node.cpu_user_fraction)}</td>
                  <td>{cpuUsage(node.cpu_system_fraction)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function Replication({ report }: { report: ReplicationReport }) {
  return (
    <section className="panel">
      <ResourceHeader icon={Network} title="Replication &amp; HA health" summary={report.summary} />
      <div className="replication-entries">
        {report.entries.map((entry, index) => (
          <div key={index} className="diagnosis">
            <div className="case-title">
              <strong>{entry.title}</strong>
              {entry.conditions.length > 0 && (
                <span className="status stale">{entry.conditions.join(", ")}</span>
              )}
            </div>
            <p>{entry.explanation}</p>
            <div className="population">
              {entry.fields.map((m, mIdx) => (
                <span key={mIdx}>
                  {m.label}: <b>{m.value ?? "—"}</b>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
