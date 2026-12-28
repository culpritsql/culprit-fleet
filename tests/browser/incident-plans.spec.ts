import { expect, test, type Page } from "@playwright/test";
import { view } from "../../demo/estate";
import { openInvestigation } from "./projectedArchive";
import {
  affected,
  nativePlan,
  nativeQuery,
  population,
  publishedStatements,
  receipt,
  recordedIncident,
  source,
} from "./recordedStatements";

async function openRecorded(
  page: Page,
  sections = [population()],
  beforeRead?: () => Promise<void>,
) {
  const readings = await publishedStatements(
    page,
    { incidentIndex: () => ({ incidents: [recordedIncident()] }) },
    sections,
    beforeRead,
  );
  const open = (id: number) =>
    page.getByRole("button", { name: "View plan " + (100 + id) + " · Statement " + id });
  await expect(open(1)).toBeVisible();
  return { open, ...readings };
}

test("recorded members open their own plan diagrams on demand with one history page", async ({
  page,
}) => {
  const { open, pages, plans } = await openRecorded(page);
  expect(pages()).toBe(0);
  expect(plans).toHaveLength(0);
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  for (const id of [1, 2]) {
    await open(id).click();
    await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
    await expect(drawer).toContainText("Query history alone");
    await expect(drawer.getByRole("button", { name: "Plan ID " + (100 + id) })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await drawer.getByRole("button", { name: "Close statement inspector" }).click();
  }
  expect(pages()).toBe(1);
  expect(plans).toEqual([receipt(1), receipt(2)]);
});

test("a lookalike statement or plan cannot substitute its default diagram", async ({ page }) => {
  const section = population();
  section.queries[0].native_identity.qualifiers.context = "other";
  section.queries[1].plans[1].native_identity.qualifiers.compiled = "later";
  const { open, plans } = await openRecorded(page, [section]);
  for (const id of [1, 2]) {
    await open(id).click();
    const status = page.getByRole("status").filter({ hasText: "No unique matching plan" });
    await expect(status).toBeVisible();
    await page.getByRole("button", { name: "Close statement inspector" }).click();
  }
  expect(plans).toHaveLength(0);
});

function splitPopulation(run_end: "normal" | "failed") {
  const section = population();
  section.queries[0].plans[1].executions = run_end === "normal" ? 37 : 24;
  return {
    ...section,
    run_end,
    cohort: { id: "split-executions", qualifiers: { result: run_end, replica: "one" } },
    population: { id: "same-replica", qualifiers: {} },
  };
}

test("a shared plan separates successful and failed runs without choosing one group's totals", async ({
  page,
}) => {
  const { open, plans } = await openRecorded(page, [
    splitPopulation("failed"),
    splitPopulation("normal"),
  ]);
  await open(1).click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  await expect(drawer.locator(".drawer-kpi-strip")).toHaveCount(0);
  const rows = drawer.locator(".drawer-variants-table tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator("td").nth(0)).toHaveText("Completed normally");
  await expect(rows.nth(0).locator("td").nth(1)).toHaveText("37");
  await expect(rows.nth(1).locator("td").nth(0)).toHaveText("Failed or canceled");
  await expect(rows.nth(1).locator("td").nth(1)).toHaveText("24");
  expect(plans).toEqual([receipt(1)]);
});

const disagreements = {
  "second cohort dimension": (section: ReturnType<typeof splitPopulation>) => {
    section.cohort.qualifiers.replica = "two";
  },
  "cohort dimension names": (section: ReturnType<typeof splitPopulation>) => {
    Object.assign(section.cohort, { qualifiers: { result: section.run_end, region: "one" } });
  },
  "physical row": (section: ReturnType<typeof splitPopulation>) =>
    section.plan_references["plan-1"].row_ordinal++,
  "database replica": (section: ReturnType<typeof splitPopulation>) => {
    section.population.id = "different";
  },
  "statement definition": (section: ReturnType<typeof splitPopulation>) => {
    section.queries[0].id = "different";
  },
  "missing plan": (section: ReturnType<typeof splitPopulation>) => {
    section.queries[0].plans.pop();
  },
  "conflicting outcome": (section: ReturnType<typeof splitPopulation>) => {
    section.run_end = "normal";
  },
};

for (const [problem, change] of Object.entries(disagreements)) {
  test("a shared plan ID is insufficient with a mismatched " + problem, async ({ page }) => {
    const failed = splitPopulation("failed");
    change(failed);
    const { open, plans } = await openRecorded(page, [failed, splitPopulation("normal")]);
    await open(1).click();
    await expect(page.getByText("No unique matching plan", { exact: false })).toBeVisible();
    expect(plans).toHaveLength(0);
  });
}

test("multiple populations never resolve a plan by row order", async ({ page }) => {
  const { open, plans } = await openRecorded(page, [population(), population()]);
  await open(1).click();
  await expect(page.getByText("No unique matching plan", { exact: false })).toBeVisible();
  expect(plans).toHaveLength(0);
});

test("the receipt and the matching workload must belong to the incident's source", async ({
  page,
}) => {
  const section = population();
  const foreign = population();
  foreign.source = "f".repeat(64);
  section.plan_references["plan-1"].source_scope_id = foreign.source;
  foreign.plan_references["plan-1"].source_scope_id = foreign.source;
  const { open, plans } = await openRecorded(page, [section, foreign]);
  await open(1).click();
  await expect(page.getByText("No unique matching plan", { exact: false })).toBeVisible();
  expect(plans).toHaveLength(0);
});

test("canceling a history read cannot open a late plan", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { open, pages, plans } = await openRecorded(page, undefined, () => gate);
  const aborted = page.waitForEvent("requestfailed", {
    predicate: (request) =>
      request.url().endsWith("/api/archive/window") &&
      request.postDataJSON().purpose === "workload",
  });
  await open(1).click();
  await expect.poll(pages).toBe(1);
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Plan ID 101");
  await expect(drawer.locator(".drawer-band-sql")).toContainText("SQL captured for this incident");
  await expect(drawer.getByRole("button", { name: "Copy SQL" })).toHaveCount(0);
  await drawer.getByRole("button", { name: "Close statement inspector" }).click();
  release();
  await aborted;
  await expect(page.getByRole("dialog", { name: "Statement inspector" })).toHaveCount(0);
  expect(plans).toHaveLength(0);
});

test("native triage reuses an inline plan identified by the incident", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/archive/incident", async (route) => {
    const incident = structuredClone(view);
    const item = affected(incident.report.incidents[0]);
    item.history = {
      kind: "exact",
      query: nativeQuery(1),
      evidence: [receipt(1)],
      plans: [{ identity: nativePlan(1), link: "running", plan_hash: null }],
    };
    return route.fulfill({ json: incident });
  });
  await page.route("**/api/archive/window", async (route) => {
    const { purpose } = route.request().postDataJSON();
    if (purpose === "workload") requests++;
    const response = await route.fetch();
    const report = await response.json();
    if (report.workload?.kind === "evaluated") {
      const section = report.workload.analysis.sections[0];
      section.scope_id = source;
      const query = section.analysis.workload.queries.find((row: { plan: unknown }) => row.plan);
      query.native_identity = nativeQuery(1);
      query.native_plan_identity = nativePlan(1);
      query.plan_id = "plan-1";
      query.plans = [];
    }
    return route.fulfill({ json: report });
  });
  await openInvestigation(page, "incident", {});
  const button = page.getByRole("button", { name: "View plan 101 · Statement 1" });
  await expect(page.locator(".situation-banner")).toBeVisible();
  await button.click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  await expect(drawer).toContainText("Plan observed on this request");
  expect(requests).toBe(0);
});
