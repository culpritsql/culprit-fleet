import { Layers } from "lucide-react";
import type { SectionEntry } from "../../../vendor/culprit/app/src/gen/SectionEntry";
import type { MemoryClerkReport } from "../archiveTypes";
import { w } from "../i18n";
import { ResourceHeader } from "./ResourcePanel";
import { allocationSize, gibibytes, KiB, share } from "./values";

const tones = ["seg-cpu", "seg-memory", "seg-io", "seg-lock", "seg-network"];

/** One memory clerk of the archived section. A value that the server didn't report stays unknown. */
function memoryClerk(entry: SectionEntry) {
  const cell = (key: string) => entry.values.find((value) => value.key === key)?.cell;
  const name = (key: string) => {
    const found = cell(key);
    return found?.kind === "name" ? found.value : "";
  };
  const pages = cell("pages_kb");
  const bytes = pages?.kind === "counter" ? Number(pages.value) * KiB : null;
  return {
    type: entry.title.text,
    name: name("name"),
    node: name("memory_node_id"),
    explanation: entry.explanation.text,
    bytes,
    display: allocationSize(bytes),
  };
}

export function MemoryClerks({ report }: { report: MemoryClerkReport }) {
  const clerks = report.body.entries.map(memoryClerk);
  const total = clerks.reduce((sum, clerk) => sum + (clerk.bytes ?? 0), 0);
  return (
    <section className="panel">
      <ResourceHeader icon={Layers} title={report.header.title.text} summary={report.body.summary?.text}>
        {total > 0 && <strong>{gibibytes(total)} tracked</strong>}
      </ResourceHeader>

      {total > 0 && (
        <div className="wait-proportion-bar" aria-hidden="true">
          {clerks.map((clerk, idx) => (
            <i
              key={idx}
              className={tones[idx % tones.length]}
              style={{ flex: clerk.bytes ?? 0 }}
              title={`${clerk.type}: ${clerk.display}`}
            />
          ))}
        </div>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Clerk / Allocator</th>
              <th>Subsystem</th>
              <th>Memory node</th>
              <th>Allocation</th>
              <th>{w.resourceShare}</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {clerks.map((clerk, index) => (
              <tr key={index}>
                <td>
                  <code>{clerk.type}</code>
                </td>
                <td>
                  <strong>{clerk.name || clerk.type}</strong>
                </td>
                <td>
                  <span className="category-pill">{clerk.node || "—"}</span>
                </td>
                <td>
                  <strong>{clerk.display}</strong>
                </td>
                <td>{share(clerk.bytes, total)}</td>
                <td className="ops-note-cell">{clerk.explanation}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
