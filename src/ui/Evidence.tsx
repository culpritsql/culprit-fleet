import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactReport } from "../../vendor/culprit/app/src/gen/WarehouseArtifactReport";
import type { WarehouseArtifactTextRead } from "../../vendor/culprit/app/src/gen/WarehouseArtifactTextRead";
import { useReadDefaults, type ArchiveScope } from "./api";
import { useArtifacts } from "./artifacts";
import { ExportEvidence } from "./ExportEvidence";
import { CapturedPlan } from "./CapturedPlan";
import { ReadDetails } from "./ReportState";
import { humanizeGap, quantity, stamp } from "./shared";
import { w } from "./i18n";
import "./query-inspector.css";

type EvidenceProps = { reference: DiagnosticEvidenceRef } & ArchiveScope;
type Artifact = WarehouseArtifactReport["records"][number]["artifacts"][number];
type Chunk = Extract<WarehouseArtifactTextRead, { kind: "chunk" }>;

export function Evidence(props: EvidenceProps) {
  const { artifact_chunk_chars: chunkChars } = useReadDefaults();
  const { connection, resource, reference } = props;
  // A continuation and permission to load the full original belong to exactly this receipt.
  const key = JSON.stringify([connection, resource, reference, chunkChars]);
  return <RecordBrowser key={key} {...props} chunkChars={chunkChars} />;
}

function RecordBrowser({ chunkChars, ...props }: EvidenceProps & { chunkChars: number }) {
  const [full, setFull] = useState(false);
  const [chunk, setChunk] = useState<Chunk | null>(null);
  const inventory = useMemo(
    () => ({ kind: "inventory", chunk_chars: chunkChars }) as const,
    [chunkChars],
  );
  const result = useArtifacts(props, props.reference, inventory, full);
  return (
    <section className="records evidence-records">
      <header>
        <h3>{w.artifactScope}</h3>
        {chunk ? (
          <button type="button" className="chip" onClick={() => setChunk(null)}>
            {w.backInventory}
          </button>
        ) : (
          !full &&
          result.status === "ready" && (
            <button type="button" className="chip" onClick={() => setFull(true)}>
              {w.readOriginal}
            </button>
          )
        )}
      </header>
      {chunk ? (
        <ReadChunk {...props} chunk={chunk} full={full} onRead={setChunk} />
      ) : (
        <Records result={result} connection={props.connection} onRead={setChunk} />
      )}
    </section>
  );
}

// Keep the small inventory mounted for Back. Only the requested chunk is read and retained.
function ReadChunk({
  chunk,
  full,
  onRead,
  ...props
}: EvidenceProps & {
  chunk: Chunk;
  full: boolean;
  onRead: (chunk: Chunk) => void;
}) {
  const result = useArtifacts(props, props.reference, chunk, full);
  return <Records result={result} connection={props.connection} onRead={onRead} />;
}

function Records({
  result,
  connection,
  onRead,
}: {
  result: ReturnType<typeof useArtifacts>;
  connection: ArchiveScope["connection"];
  onRead: (chunk: Chunk) => void;
}) {
  if (result.status === "error") return <p role="alert">{result.message}</p>;
  if (result.status !== "ready") return <p role="status">{w.loading}</p>;
  const report = result.value;
  return (
    <>
      {!report.records.length && <p role="status">{w.miss}</p>}
      {report.records.map((row, i) => (
        <div className="evidence-record" key={i}>
          <div className="evidence-origin">
            <strong>{row.source}</strong>
            <small>
              {stamp(row.collected_from)}
              {row.collected_until !== row.collected_from && " – " + stamp(row.collected_until)}
            </small>
          </div>
          {row.artifacts.map((item, index) => (
            <ArtifactText key={index} item={item} onRead={onRead} />
          ))}
          <TextDisclosure label={w.more} text={() => JSON.stringify(row, null, 2)} />
        </div>
      ))}
      <ReadDetails
        reasons={[...report.gaps.map((gap) => humanizeGap(gap.kind)), ...report.qualifications]}
      />
      <ExportEvidence connection={connection} query={report.query} />
    </>
  );
}

function ArtifactText({ item, onRead }: { item: Artifact; onRead: (chunk: Chunk) => void }) {
  const { payload } = item;
  const next = payload.kind === "complete" ? null : payload.next;
  const complete = payload.kind === "complete" ? payload.payload : null;
  return (
    <section className="evidence-item">
      <header>
        <h4>{item.label}</h4>
        {payload.kind === "metadata" && (
          <small>
            {w.inspectorCharacters} {quantity(payload.characters)}
          </small>
        )}
        {payload.kind === "chunk" && (
          <small>
            {w.inspectorCharacters} {quantity(payload.from_character + 1)}–
            {quantity(payload.until_character)} / {quantity(payload.total_characters)}
          </small>
        )}
      </header>
      {item.plan && <CapturedPlan plan={item.plan} />}
      {complete?.state === "unavailable" && <p>{complete.reason}</p>}
      {complete?.state === "available" && (
        <>
          {complete.is_cut && <small>{w.cutAtSource}</small>}
          {item.kind === "plan" ? (
            <TextDisclosure label={w.readText} text={() => complete.text} />
          ) : (
            <pre>{complete.text}</pre>
          )}
        </>
      )}
      {payload.kind === "chunk" && <pre>{payload.text}</pre>}
      {next && (
        <button type="button" className="chip" onClick={() => onRead({ kind: "chunk", cursor: next })}>
          {payload.kind === "chunk" ? w.nextChunk : w.readText}
        </button>
      )}
      <ReadDetails reasons={item.limitations} />
    </section>
  );
}

function TextDisclosure({ label, text }: { label: string; text: () => string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="evidence-text" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <ChevronRight aria-hidden size={14} />
        {label}
      </summary>
      {open && <pre>{text()}</pre>}
    </details>
  );
}
