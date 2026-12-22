import { useState, type ReactNode } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { ArchiveScope, Plan } from "./api";
import type { CollectedWindowSection } from "./archiveTypes";
import { samePlanRecord, useArtifacts } from "./artifacts";
import { StateMessage } from "./shared";
import { w } from "./i18n";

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

const complete = { kind: "complete" } as const;

export function ArchivedQueryPlan({
  scope,
  reference,
  children,
}: {
  scope: ArchiveScope;
  reference: DiagnosticEvidenceRef;
  children: (plan: Plan) => ReactNode;
}) {
  const [recover, setRecover] = useState(false);
  const result = useArtifacts(scope, reference, complete, recover);
  if (result.status !== "ready") {
    return (
      <StateMessage
        error={result.status === "error" ? result.message : undefined}
      />
    );
  }
  const record = result.value.records.find((row) =>
    samePlanRecord(row.reference, reference),
  );
  const artifact = record?.artifacts.find((item) => item.kind === "plan");
  if (artifact?.plan) return children(artifact.plan);
  return (
    <div className="drawer-status-msg">
      <p role="status">{artifact?.limitations.join(" ") || w.miss}</p>
      {record && !recover && (
        <button type="button" className="chip" onClick={() => setRecover(true)}>
          {w.readOriginal}
        </button>
      )}
    </div>
  );
}
