import type { Category } from "../../vendor/culprit/app/src/gen/Category";
import type { EventKind } from "../../vendor/culprit/app/src/gen/EventKind";
import type { WindowPublishedAnalysis } from "../../vendor/culprit/app/src/gen/WindowPublishedAnalysis";
import type { WindowPublishedChange } from "../../vendor/culprit/app/src/gen/WindowPublishedChange";
import type { WindowPublishedFinding } from "../../vendor/culprit/app/src/gen/WindowPublishedFinding";
import { captureKey } from "./evidenceIdentity";
import { higherSeverityFirst } from "./findingPriority";

export type PublishedArea = "changes" | "operations" | "schema";

// The unfiltered view also includes results outside either specialist area.
type SpecialistArea = Exclude<PublishedArea, "changes"> | null;
const findingArea: Record<Category, SpecialistArea> = {
  indexes: "schema",
  queries: null,
  maintenance: "operations",
  configuration: "operations",
  posture: "operations",
};
const changeArea: Record<EventKind, SpecialistArea> = {
  index: "schema",
  table: "schema",
  statistics: "schema",
  code: "schema",
  restart: "operations",
  throttle: "operations",
  "job-execution": "operations",
  version: "operations",
  "native-event": "operations",
  setting: "operations",
  "stats-reset": "operations",
  replication: null,
  mark: null,
  "not-compared": null,
};

export type Publication = { key: string; recordedAt: string; rules: string };
type Published<T> = { origin: Publication; item: T };
type Checks = WindowPublishedAnalysis["context"]["description"]["finding_evaluations"]["checks"];

export function nativePublishedPage(analyses: WindowPublishedAnalysis[], area: PublishedArea) {
  const findings: Published<WindowPublishedFinding>[] = [];
  const changes: Published<WindowPublishedChange>[] = [];
  const coverage: Published<Checks>[] = [];
  const assessed = new Set<string>();
  const totals = { schema: 0, operations: 0 };
  let high = 0;

  function countAndMatch(group: SpecialistArea) {
    if (group) totals[group]++;
    return area === "changes" || area === group;
  }

  for (const { context, findings: diagnoses, changes: events } of analyses) {
    const { capture, description } = context;
    const origin = {
      key: JSON.stringify([captureKey(capture), description.analysis_id]),
      recordedAt: description.recorded_at,
      rules: description.rules_version,
    };
    for (const item of diagnoses) {
      const { category, severity } = item.finding.finding;
      if (!countAndMatch(findingArea[category])) continue;
      findings.push({ origin, item });
      if (severity === "high") high++;
    }
    for (const item of events) {
      if (countAndMatch(changeArea[item.change.change.kind])) changes.push({ origin, item });
    }

    // Coverage describes the whole analysis. An assessment counts an input scope,
    // and the same check may have evaluated several scopes or several captures.
    const { checks } = description.finding_evaluations;
    if (checks.length) coverage.push({ origin, item: checks });
    for (const { check, status } of checks) {
      if (status === "assessed" || status === "findings") assessed.add(check);
    }
  }

  findings.sort((a, b) =>
    higherSeverityFirst(a.item.finding.finding.severity, b.item.finding.finding.severity),
  );
  return { findings, changes, high, totals, coverage, distinctAssessed: assessed.size };
}

export type NativePublishedPage = ReturnType<typeof nativePublishedPage>;
