import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactReport } from "../../vendor/culprit/app/src/gen/WarehouseArtifactReport";
import type { ArchiveScope } from "./api";
import type { CollectedWindowSection } from "./archiveTypes";
import { sameDatabase } from "./archiveAccess";
import { evidenceKey } from "./evidenceIdentity";

export type PlanArchive = {
  scope: ArchiveScope;
  references: CollectedWindowSection["plan_references"];
};

export function planReference(
  archive: PlanArchive | undefined,
  variant: string | null | undefined,
) {
  const ref = variant ? archive?.references[variant] : undefined;
  return ref?.stream === "plan-definitions" &&
    ref.native_key.kind === "plan-definition" &&
    ref.native_key.data === variant
    ? ref
    : undefined;
}

export function samePlanRecord(a: DiagnosticEvidenceRef, b: DiagnosticEvidenceRef) {
  return (
    a.stream === "plan-definitions" &&
    evidenceKey(a) === evidenceKey(b) &&
    a.native_key.kind === "plan-definition" &&
    b.native_key.kind === a.native_key.kind &&
    a.native_key.data === b.native_key.data &&
    a.manifest_sha256 === b.manifest_sha256 &&
    a.representation_version === b.representation_version &&
    a.record_id === b.record_id &&
    a.payload_sha256 === b.payload_sha256
  );
}

/** Recovery needs a gap for the one requested physical row. The warehouse
 * can also report that the same selection yielded no definition payload. */
export function canRecoverMissingPlan(
  { records, gaps, query }: WarehouseArtifactReport,
  { resource }: ArchiveScope,
  reference: DiagnosticEvidenceRef,
) {
  if (records.length || !gaps?.length || gaps.length > 2) return false;
  if (
    !query ||
    query.full_payloads ||
    query.text.kind !== "complete" ||
    !sameDatabase(query.resource, resource) ||
    query.references.length !== 1 ||
    !samePlanRecord(query.references[0], reference)
  )
    return false;
  const missing = gaps.find((gap) => gap.kind === "original-unavailable");
  if (!missing || !samePlanRecord(missing.reference, reference) || missing.gaps.length !== 1)
    return false;
  if (
    gaps.length === 2 &&
    !gaps.some(
      (gap) => gap.kind === "no-definition-payload" && samePlanRecord(gap.reference, reference),
    )
  )
    return false;

  // EvidenceGap uses the one-based warehouse position. A receipt is zero-based.
  const [row] = missing.gaps;
  return (
    row.stream === reference.stream &&
    row.batch_id === reference.batch_id &&
    row.row_ordinal === reference.row_ordinal + 1 &&
    (row.reason === "too-large-for-archive" ||
      row.reason === "damaged" ||
      row.reason === "detail-in-recovery" ||
      row.reason === "native-representation-required")
  );
}
