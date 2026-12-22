import { useState } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactTextRead } from "../../vendor/culprit/app/src/gen/WarehouseArtifactTextRead";
import { useReadDefaults, type ArchiveScope } from "./api";
import { useArtifacts } from "./artifacts";
import { ExportEvidence } from "./ExportEvidence";
import { CapturedPlan } from "./CapturedPlan";
import { StateMessage, stamp } from "./shared";
import { w } from "./i18n";
export function Evidence({
  connection,
  resource,
  reference,
}: { reference: DiagnosticEvidenceRef } & ArchiveScope) {
  const { artifact_chunk_chars: chunkChars } = useReadDefaults();
  const [fullPayloads, setFullPayloads] = useState(false);
  const [textRead, setTextRead] = useState<WarehouseArtifactTextRead>({
    kind: "inventory",
    chunk_chars: chunkChars,
  });
  const result = useArtifacts(
    { connection, resource },
    reference,
    textRead,
    fullPayloads,
  );
  if (result.status !== "ready")
    return (
      <StateMessage
        error={result.status === "error" ? result.message : undefined}
      />
    );
  const report = result.value;
  return (
    <div className="records">
      <h3>{w.artifactScope}</h3>
      <ExportEvidence connection={connection} query={report.query} />
      {!fullPayloads && (
        <button className="button" onClick={() => setFullPayloads(true)}>
          {w.readOriginal}
        </button>
      )}
      {textRead.kind === "chunk" && (
        <button
          className="button"
          onClick={() =>
            setTextRead({ kind: "inventory", chunk_chars: chunkChars })
          }
        >
          {w.backInventory}
        </button>
      )}
      {report.records.length === 0 && <p>{w.miss}</p>}
      {report.records.map((row, i) => (
        <div key={i}>
          <strong>{row.source}</strong>
          <p>
            {stamp(row.collected_from)} — {stamp(row.collected_until)}
          </p>
          {row.artifacts.map((item, index) => (
            <div key={index}>
              <h4>{item.label}</h4>
              {item.plan && <CapturedPlan plan={item.plan} />}
              {item.payload.kind === "complete" && (
                <pre>
                  {item.payload.payload.state === "available"
                    ? item.payload.payload.text
                    : item.payload.payload.reason}
                </pre>
              )}
              {item.payload.kind === "chunk" && <pre>{item.payload.text}</pre>}
              {item.payload.kind !== "complete" && item.payload.next && (
                <button
                  className="button"
                  onClick={() => {
                    if (item.payload.kind !== "complete" && item.payload.next)
                      setTextRead({ kind: "chunk", cursor: item.payload.next });
                  }}
                >
                  {item.payload.kind === "chunk" ? w.nextChunk : w.readText}
                </button>
              )}
              {item.limitations.map((reason, i) => (
                <p key={i}>{reason}</p>
              ))}
            </div>
          ))}
          <details>
            <summary>{w.more}</summary>
            <pre>{JSON.stringify(row, null, 2)}</pre>
          </details>
        </div>
      ))}
      {[...report.gaps.map((g) => g.kind), ...report.qualifications].map(
        (text, i) => (
          <p key={i}>{text}</p>
        ),
      )}
    </div>
  );
}
