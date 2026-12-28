import { w } from "../i18n";
import type { ExecutionOutcome } from "../publishedPages";

export function outcomeLabel(outcome: ExecutionOutcome) {
  return outcome === "normal" ? w.runsNormal : w.runsFailed;
}
