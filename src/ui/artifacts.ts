import { useCallback } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactTextRead } from "../../vendor/culprit/app/src/gen/WarehouseArtifactTextRead";
import { api, useRead, type ArchiveScope } from "./api";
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
