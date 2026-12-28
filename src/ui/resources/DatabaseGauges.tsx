import { HardDrive, ListFilter, Info } from "lucide-react";
import { useLocale, w } from "../i18n";
import type { DatabaseReads } from "../databaseReads";
import type { DatabaseOperations } from "../publishedPages";
import { resourcePercent } from "../resourceMeasurements";
import { StateMessage, formatDurationMs, quantity, stamp } from "../shared";
import { ResourceHeader } from "./ResourcePanel";
import { KiB, allocationSize, percentage } from "./values";

type File = DatabaseOperations["files"][number];
type Allocation = DatabaseOperations["allocations"][number];

function size(bytes: string | null) {
  return allocationSize(bytes == null ? null : Number(bytes));
}

function FileGroup({ group }: { group: Allocation }) {
  const { used_bytes: used, total_bytes: allocated } = group;
  const fraction = percentage(
    used === null ? null : Number(used),
    allocated === null ? null : Number(allocated),
  );
  return (
    <div>
      <small>
        {group.kind === "log" ? w.storageLog : group.name || w.storageData} · {w.storageAllocation}
      </small>
      <strong>
        {size(used)} / {size(allocated)}
      </strong>
      {fraction !== null && (
        <div className="ops-inline-meter">
          <div className="track">
            <i className="seg-cpu" style={{ width: String(Math.min(fraction, 100)) + "%" }} />
          </div>
          <span>{resourcePercent(fraction)}</span>
        </div>
      )}
      {group.growth_enabled === false ? (
        <small>{w.storageNoGrowth}</small>
      ) : (
        group.limit_bytes !== null && (
          <small>
            {w.storageLimit} · {size(group.limit_bytes)}
          </small>
        )
      )}
    </div>
  );
}

function FileRows({ files }: { files: File[] }) {
  return (
    <details className="ops-files">
      <summary>{w.storageFiles.replace("{n}", quantity(files.length))}</summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{w.storageName}</th>
              <th>{w.storageKind}</th>
              <th>{w.storageState}</th>
              <th>{w.storageSize}</th>
              <th>{w.storageUsed}</th>
            </tr>
          </thead>
          <tbody>
            {files.map((file) => (
              <tr key={file.name}>
                <td>
                  <code>{file.name}</code>
                </td>
                <td>
                  {file.kind === "data"
                    ? w.storageData
                    : file.kind === "log"
                      ? w.storageLog
                      : (file.description ?? file.kind)}
                </td>
                <td>{file.state ?? "—"}</td>
                <td>
                  {file.basis === "allocated" ? (
                    size(file.bytes)
                  ) : file.basis === "snapshot-maximum" ? (
                    <span>
                      {w.storageSnapshot} · {size(file.bytes)}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td>
                  {file.basis === "container-used" ? (
                    <span>
                      {w.storageContainer} · {size(file.bytes)}
                    </span>
                  ) : (
                    size(file.used_bytes)
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function DatabaseFiles({ data }: { data: DatabaseOperations }) {
  const { allocations, files } = data;
  if (!allocations.length && !files.length) return null;
  const logs = files.filter((file) => file.kind === "log");
  const showLog =
    logs.length > 0 &&
    logs.every((file) => file.basis === "allocated") &&
    !allocations.some((group) => group.kind === "log");
  return (
    <section className="panel">
      <ResourceHeader icon={HardDrive} title={w.storagePanel} summary={stamp(data.observed_at)} />
      {(allocations.length > 0 || showLog) && (
        <div className="ops-kpi-band ops-file-band">
          {allocations.map((group) => (
            <FileGroup key={JSON.stringify([group.kind, group.name])} group={group} />
          ))}
          {showLog && (
            <div>
              <small>
                {w.storageLog} · {w.storageSize}
              </small>
              <strong>{allocationSize(logs.reduce((n, f) => n + Number(f.bytes), 0))}</strong>
              {data.log_usage_denied && (
                <small className="ops-source-note">
                  <Info size={13} />
                  {w.logDenied}
                </small>
              )}
            </div>
          )}
        </div>
      )}
      {files.length > 0 && <FileRows files={files} />}
    </section>
  );
}

function Queues({ data }: { data: DatabaseOperations }) {
  const { queues, version_store: store } = data;
  const labels = {
    "memory-grants": w.pendingGrants,
    "worker-tasks": w.pendingWorkers,
    "compilation-requests": w.pendingCompilers,
  };
  const versions = [
    [w.rowVersions, store?.off_row_kibibytes],
    [w.indexVersions, store?.online_index_kibibytes],
  ] as const;
  if (!queues.length && !versions.some(([, v]) => v != null) && store?.aborted_transactions == null)
    return null;
  return (
    <section className="panel">
      <ResourceHeader icon={ListFilter} title={w.queuePanel} summary={stamp(data.observed_at)} />
      <div className="ops-kpi-band">
        {queues.map((queue) => (
          <div key={queue.kind}>
            <small>{labels[queue.kind]}</small>
            <strong>{quantity(Number(queue.count))}</strong>
            {queue.minimum_wait_ms > 0 && (
              <small>
                {w.queueMinimum.replace("{duration}", formatDurationMs(queue.minimum_wait_ms))}
              </small>
            )}
            {queue.longest_wait_ms !== null && (
              <small>
                {w.queueLongest} · {formatDurationMs(Number(queue.longest_wait_ms))}
              </small>
            )}
          </div>
        ))}
        {versions.map(
          ([label, value]) =>
            value != null && (
              <div key={label}>
                <small>{label}</small>
                <strong>{allocationSize(Number(value) * KiB)}</strong>
              </div>
            ),
        )}
        {store?.aborted_transactions != null && (
          <div>
            <small>{w.abortedTransactions}</small>
            <strong>{quantity(Number(store.aborted_transactions))}</strong>
          </div>
        )}
      </div>
    </section>
  );
}

export function DatabaseGauges({ read }: { read: NonNullable<DatabaseReads["gauges"]> }) {
  useLocale();
  if (read.status === "error") return <StateMessage error={read.message} retry={read.retry} />;
  if (
    read.status !== "ready" ||
    !("published_view" in read.value) ||
    read.value.published_view !== "operations" ||
    !read.value.data
  )
    return null;
  return (
    <div className="resources-stack">
      <DatabaseFiles data={read.value.data} />
      <Queues data={read.value.data} />
    </div>
  );
}
