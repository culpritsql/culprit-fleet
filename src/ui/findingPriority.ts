import type { Severity } from "../../vendor/culprit/app/src/gen/Severity";

const priority = { high: 3, medium: 2, low: 1 } satisfies Record<Severity, number>;

// Stable ties keep the diagnostic score order supplied by the source.
export function higherSeverityFirst(a: Severity, b: Severity) {
  return priority[b] - priority[a];
}
