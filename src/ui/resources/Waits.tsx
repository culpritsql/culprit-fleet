import { w } from "../i18n";
import { quantity, waitTone } from "../shared";
import type { WaitSummary } from "./measurements";
import { share } from "./values";

import { waitClassLabel } from "./waitLabel";
export function Waits({ categories, totalMs, database }: WaitSummary) {
  return (
    <section className="panel">
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2>{w.resourceWaits}</h2>
          {!database && <small>{w.recordedWaits} · Query Store</small>}
        </div>
        <strong>
          {w.timelineWait} {quantity(totalMs)} ms
        </strong>
      </header>
      {totalMs > 0 && (
        <div className="wait-proportion-bar" aria-hidden="true">
          {categories
            .filter((row) => row.waitMs > 0)
            .map((row) => (
              <i
                key={row.category}
                className={`seg-${waitTone(row.category)}`}
                style={{ flex: row.waitMs }}
              />
            ))}
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{w.waitClass}</th>
              <th>{w.resourceShare}</th>
              <th>{w.waitTime}</th>
              {database && <th>{w.resourceSignal}</th>}
              {database && <th>{w.waitTasks}</th>}
              <th>{database ? w.resourceWaitTypes : w.waitCategories}</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((row) => (
              <tr key={row.category}>
                <td>
                  <span className={`wait-pill wait-${waitTone(row.category)}`}>
                    {waitClassLabel(row.category)}
                  </span>
                </td>
                <td>{share(row.waitMs, totalMs)}</td>
                <td>{quantity(row.waitMs)}</td>
                {row.counters && <td>{quantity(row.counters.signalMs)}</td>}
                {row.counters && <td>{quantity(row.counters.tasks)}</td>}
                <td>
                  <code className="resource-wait-types">{[...row.names].join(", ") || "—"}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
