import type { DiagnosticCaptureRef } from "../../vendor/culprit/app/src/gen/DiagnosticCaptureRef";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";

type CaptureLocation = Pick<DiagnosticCaptureRef, "capture" | "source_scope_id">;

function captureLocation({ capture, source_scope_id }: CaptureLocation) {
  const revision = capture.revision;
  return [
    source_scope_id,
    capture.observation_id,
    revision?.outbox_id,
    revision?.owner_epoch,
    revision?.sequence,
  ];
}

export function captureKey(ref: CaptureLocation) {
  return JSON.stringify(captureLocation(ref));
}

/** A scan and a committed capture may have the same local names. The
 * original digest can be withheld on the projected workload page. */
export function readKey(ref: DiagnosticEvidenceRef) {
  return JSON.stringify([ref.origin ?? "capture", ...captureLocation(ref)]);
}

// A digest can be withheld. The coordinates used to reopen the row stay public.
export function evidenceKey(ref: DiagnosticEvidenceRef) {
  return JSON.stringify([
    ref.origin ?? "capture",
    ...captureLocation(ref),
    ref.stream,
    ref.batch_id,
    ref.row_ordinal,
  ]);
}

export function sameDefinitionRecord(a: DiagnosticEvidenceRef, b: DiagnosticEvidenceRef) {
  return (
    ((a.stream === "plan-definitions" && a.native_key.kind === "plan-definition") ||
      (a.stream === "query-definitions" && a.native_key.kind === "query-definition")) &&
    evidenceKey(a) === evidenceKey(b) &&
    b.native_key.kind === a.native_key.kind &&
    a.native_key.data === b.native_key.data &&
    a.manifest_sha256 === b.manifest_sha256 &&
    a.representation_version === b.representation_version &&
    a.record_id === b.record_id &&
    a.payload_sha256 === b.payload_sha256
  );
}

export function evidenceLabel(ref: DiagnosticEvidenceRef) {
  return `${ref.capture.observation_id.slice(0, 8)} · ${ref.batch_id.slice(0, 8)} · row ${ref.row_ordinal}`;
}
