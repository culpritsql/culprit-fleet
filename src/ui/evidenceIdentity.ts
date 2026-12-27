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

export function evidenceLabel(ref: DiagnosticEvidenceRef) {
  return `${ref.capture.observation_id.slice(0, 8)} · ${ref.batch_id.slice(0, 8)} · row ${ref.row_ordinal}`;
}
