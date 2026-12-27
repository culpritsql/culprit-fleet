import { useState, type ReactNode } from "react";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { ArchiveScope, Plan } from "./api";
import type { CollectedWindowSection } from "./archiveTypes";
import { canRecoverMissingPlan, samePlanRecord, useArtifacts } from "./artifacts";
import { humanizeGap } from "./shared";
import { w } from "./i18n";

export type PlanArchive = {
  scope: ArchiveScope;
  references: CollectedWindowSection["plan_references"];
};

export function planReference(archive: PlanArchive | undefined, variant: string | null | undefined) {
  const ref = variant ? archive?.references[variant] : undefined;
  return ref?.stream === "plan-definitions" &&
    ref.native_key.kind === "plan-definition" &&
    ref.native_key.data === variant
    ? ref
    : undefined;
}

const complete = { kind: "complete" } as const;

type ArchivedPlanProps = {
  scope: ArchiveScope;
  reference: DiagnosticEvidenceRef;
  children: (plan: Plan) => ReactNode;
};

export function ArchivedQueryPlan(props: ArchivedPlanProps) {
  const [attempt, setAttempt] = useState(0);
  const [recover, setRecover] = useState(false);
  return (
    <SelectedPlan
      key={attempt}
      {...props}
      recover={recover}
      onRecover={() => setRecover(true)}
      onRetry={() => setAttempt((n) => n + 1)}
    />
  );
}

function SelectedPlan({
  scope,
  reference,
  children,
  recover,
  onRetry,
  onRecover,
}: ArchivedPlanProps & { recover: boolean; onRetry: () => void; onRecover: () => void }) {
  const result = useArtifacts(scope, reference, complete, recover);
  if (result.status !== "ready") {
    return (
      <div className="drawer-plan-stage drawer-status-msg">
        {result.status === "error" ? (
          <>
            <p role="alert">{result.message}</p>
            <button type="button" className="chip" onClick={onRetry}>
              {w.retry}
            </button>
          </>
        ) : (
          <p role="status">{w.loading}</p>
        )}
      </div>
    );
  }
  const matches = result.value.records.filter((row) => samePlanRecord(row.reference, reference));
  const record = matches.length === 1 ? matches[0] : undefined;
  const artifact = record?.artifacts.find((item) => item.kind === "plan");
  if (artifact?.plan) return children(artifact.plan);
  const missingPlan = !recover && canRecoverMissingPlan(result.value, scope, reference);
  const reasons = missingPlan
    ? [w.planNeedsOriginal]
    : [
        ...(artifact?.limitations ?? []),
        ...(result.value.gaps ?? []).map(({ kind }) => humanizeGap(kind)),
      ];
  return (
    <div className="drawer-plan-stage drawer-status-msg">
      <p role="status">{[...new Set(reasons)].join(" ") || w.miss}</p>
      {!recover && (record || missingPlan) && (
        <button type="button" className="chip" onClick={onRecover}>
          {w.readOriginal}
        </button>
      )}
    </div>
  );
}
