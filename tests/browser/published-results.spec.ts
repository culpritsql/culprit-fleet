import { expect, test, type Page } from "@playwright/test";
import { around, resource } from "../../demo/estate";
import {
  affected,
  nativePlan,
  nativeQuery,
  receipt,
  recordedIncident,
  source,
} from "./recordedStatements";
import type { Severity } from "../../vendor/culprit/app/src/gen/Severity";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { WindowPublishedAnalysis } from "../../vendor/culprit/app/src/gen/WindowPublishedAnalysis";

const demo = "http://127.0.0.1:4391";

function capture(base: WindowPublishedAnalysis, position: number, severity: Severity) {
  const analysis = structuredClone(base);
  const { description, capture } = analysis.context;
  capture.capture.observation_id = String(position).repeat(64);
  description.analysis_id = String(position).repeat(64);
  description.recorded_at = new Date(Date.parse(around) - position * 60000).toISOString();
  description.rules_version = "release-" + position;

  const coverage = description.finding_evaluations;
  const [check] = coverage.checks;
  coverage.assessment_count = 500;
  coverage.checks = [
    { ...check, check: "maintenance", status: "findings" },
    { ...check, check: "configuration", status: position === 1 ? "assessed" : "unavailable" },
    { ...check, check: "other", status: "insufficient-evidence" },
    { ...check, check: "optional", status: "not-applicable" },
  ];

  // The same underlying finding can occur in more than one capture.
  const [row] = analysis.findings;
  row.finding.analysis_id = description.analysis_id;
  row.finding.finding.category = "maintenance";
  row.finding.finding.title = "Diagnosis " + position;
  row.finding.finding.severity = severity;
  row.finding.case.participants.entries[0].evidence[0].row_ordinal = position;
  analysis.findings = [row];
  analysis.changes = [];
  if (position === 1) {
    const event = structuredClone(base.changes[0]);
    event.change.change.kind = "setting";
    event.change.change.title.text = "Configuration change";
    analysis.changes = [event];
  }
  return analysis;
}

async function nativeResults(
  page: Page,
  prepare?: (report: WarehouseWindowReport, purpose: "answers" | "workload") => void,
) {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const params = new URLSearchParams({
    revision: reference.revision,
    namespace: resource.namespace_id,
    database: resource.database,
    around,
  });
  const evidence: number[] = [];
  let reads = 0;
  await page.route("**/api/archive/artifacts", (route) => {
    const query = route.request().postDataJSON().request;
    evidence.push(query.references[0].row_ordinal);
    return route.fulfill({ json: { query, records: [], gaps: [], qualifications: [] } });
  });
  await page.route("**/api/archive/window", async (route) => {
    const { purpose } = route.request().postDataJSON();
    if (purpose !== "answers" && !(purpose === "workload" && prepare)) return route.continue();
    reads++;
    const report: WarehouseWindowReport = await (await route.fetch()).json();
    if (purpose === "workload") {
      prepare?.(report, purpose);
      return route.fulfill({ json: report });
    }
    const [base] = report.published;
    report.published = [
      capture(base, 1, "low"),
      capture(base, 2, "high"),
      capture(base, 3, "medium"),
      capture(base, 4, "high"),
    ];
    report.next = null;
    prepare?.(report, "answers");
    return route.fulfill({ json: report });
  });
  await page.goto(
    demo + "/archives/" + encodeURIComponent(reference.name) + "/investigate/schema?" + params,
  );
  await page.getByRole("button", { name: "Advisors and changes", exact: true }).click();
  const panel = page.locator(".published-panel");
  await expect(panel.locator(".diag-card")).toHaveCount(4);
  return { panel, evidence, reads: () => reads };
}

test("native findings rank across captures, keeping tied order and each row's own evidence", async ({
  page,
}) => {
  const { panel, evidence } = await nativeResults(page);
  const cards = panel.locator(".diag-card");
  await expect(panel.locator(".diag-card > h3")).toHaveText([
    "Diagnosis 2",
    "Diagnosis 4",
    "Diagnosis 3",
    "Diagnosis 1",
  ]);
  await expect(cards.first()).toContainText("Rules release-2");
  await expect(cards.nth(1)).toContainText("Rules release-4");
  await expect(panel.locator(".change-event-card")).toContainText("Rules release-1");
  await expect(panel.getByRole("button", { name: "Next page" })).toHaveCount(0);
  expect(evidence).toEqual([]);
  await cards.nth(1).locator(".diag-ref-buttons button").first().click();
  await expect.poll(() => evidence).toEqual([4]);
});

test("native filters have one empty state and one distinct assessed count for the page", async ({
  page,
}) => {
  const { panel, reads } = await nativeResults(page);
  const coverage = panel.locator(".verified-checks-details");
  await expect(coverage.locator("summary")).toHaveText("Check coverage · Distinct checks assessed (2)");
  await coverage.locator("summary").click();
  await expect(coverage.locator(".verified-checks-grid")).toHaveCount(4);
  await expect(coverage.getByText("Unavailable", { exact: true })).toHaveCount(3);
  await expect(coverage.getByText("Insufficient evidence", { exact: true })).toHaveCount(4);
  await expect(coverage.getByText("Not applicable", { exact: true })).toHaveCount(4);
  await panel.getByRole("button", { name: "Indexes & DDL (0)" }).click();
  await expect(
    panel.getByText("No matching findings or changes in this published analysis."),
  ).toHaveCount(1);
  await expect(panel.locator(".diag-card, .change-event-card")).toHaveCount(0);
  await panel.getByRole("button", { name: "Operations & config (5)" }).click();
  await expect(panel.locator(".diag-card")).toHaveCount(4);
  await expect(panel.getByText("Configuration change", { exact: true })).toBeVisible();
  expect(reads()).toBe(1);
});

test("a full advisor report resolves its own statement and plan on demand", async ({ page }) => {
  const { panel, evidence, reads } = await nativeResults(page, (report, purpose) => {
    if (purpose === "answers") {
      const statement = affected(recordedIncident());
      statement.history = {
        kind: "exact",
        query: nativeQuery(1),
        evidence: [receipt(1)],
        plans: [{ identity: nativePlan(1), link: "running", plan_hash: null }],
      };
      report.published[1].findings[0].finding.case.participants.entries[0].statements = [
        { kind: "suffered", statement },
      ];
      return;
    }
    if (report.workload.kind !== "evaluated") throw Error("Native workload required");
    const section = report.workload.analysis.sections[0];
    section.scope_id = source;
    const query = section.analysis.workload!.queries.find((row) => row.plan)!;
    query.native_identity = nativeQuery(1);
    query.native_plan_identity = nativePlan(1);
    query.plan_id = "plan-1";
    query.plans = [];
  });
  expect(reads()).toBe(1);
  const row = panel.locator(".diag-card").filter({ hasText: "Diagnosis 2" });
  await row.getByRole("button", { name: /Inspect SQL & plan · Statement 1 · Plan ID 101/ }).click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  expect(reads()).toBe(2);
  expect(evidence).toEqual([]);
});
