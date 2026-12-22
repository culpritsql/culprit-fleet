import { useCallback } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactTextRead } from "../../vendor/culprit/app/src/gen/WarehouseArtifactTextRead";
import { api, useRead, type ArchiveScope } from "./api";

export function useArtifacts(
  { connection, resource }: ArchiveScope,
  reference: DiagnosticEvidenceRef,
  text: WarehouseArtifactTextRead,
  fullPayloads: boolean,
) {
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
    [connection, resource, reference, text, fullPayloads],
  );
  // A new receipt must never display the preceding row while it loads.
  return useRead(load);
}

export function samePlanRecord(
  a: DiagnosticEvidenceRef,
  b: DiagnosticEvidenceRef,
) {
  const left = a.capture.revision;
  const right = b.capture.revision;
  return (
    a.stream === "plan-definitions" &&
    b.stream === a.stream &&
    a.native_key.kind === "plan-definition" &&
    b.native_key.kind === a.native_key.kind &&
    a.native_key.data === b.native_key.data &&
    a.capture.observation_id === b.capture.observation_id &&
    left?.outbox_id === right?.outbox_id &&
    left?.owner_epoch === right?.owner_epoch &&
    left?.sequence === right?.sequence &&
    a.source_scope_id === b.source_scope_id &&
    a.manifest_sha256 === b.manifest_sha256 &&
    a.representation_version === b.representation_version &&
    a.record_id === b.record_id &&
    a.payload_sha256 === b.payload_sha256 &&
    a.batch_id === b.batch_id &&
    a.row_ordinal === b.row_ordinal
  );
}
