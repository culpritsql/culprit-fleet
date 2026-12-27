import { useCallback } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactReport } from "../../vendor/culprit/app/src/gen/WarehouseArtifactReport";
import type { WarehouseArtifactTextRead } from "../../vendor/culprit/app/src/gen/WarehouseArtifactTextRead";
import { api, useRead, type ArchiveScope } from "./api";
import { sameDatabase } from "./archiveAccess";
import { evidenceKey } from "./evidenceIdentity";
import { useLocale } from "./i18n";

export function useArtifacts(
  { connection, resource }: ArchiveScope,
  reference: DiagnosticEvidenceRef,
  text: WarehouseArtifactTextRead,
  fullPayloads: boolean,
) {
  const locale = useLocale();
  // Live responses recreate the receipt object. Keep an existing request
  // only when the entire wire selection and response language still match.
  const selection = JSON.stringify([connection, resource, reference, text, fullPayloads]);
  const load = useCallback(
    (signal: AbortSignal) =>
      api.artifacts(
        connection,
        {
          resource,
          references: [reference],
          full_payloads: fullPayloads,
          text,
          expected_sql_sha256: null,
        },
        signal,
      ),
    [selection, locale],
  );
  // A new receipt must never display the preceding row while it loads.
  return useRead(load);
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
    !gaps.some((gap) => gap.kind === "no-definition-payload" && samePlanRecord(gap.reference, reference))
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
