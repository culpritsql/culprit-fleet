import { w } from "../i18n";
import { quantity, waitTone } from "../shared";
import type { WaitSummary } from "./measurements";
import { share } from "./values";

export function Waits({ categories, totalMs }: WaitSummary) {
  return (
    <section className="panel">
      <header className="panel-head">
        <div className="panel-head-copy">
          <h2>{w.resourceWaits}</h2>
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
                className={`wait-bg-${waitTone(row.category)}`}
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
              <th>{w.resourceSignal}</th>
              <th>{w.waitTasks}</th>
              <th>{w.resourceWaitTypes}</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((row) => (
              <tr key={row.category}>
                <td>
                  <span className={`wait-pill wait-${waitTone(row.category)}`}>{row.category}</span>
                </td>
                <td>{share(row.waitMs, totalMs)}</td>
                <td>{quantity(row.waitMs)}</td>
                <td>{quantity(row.signalMs)}</td>
                <td>{quantity(row.tasks)}</td>
                <td>
                  <code className="resource-wait-types">{[...row.waitTypes].join(", ") || "—"}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
