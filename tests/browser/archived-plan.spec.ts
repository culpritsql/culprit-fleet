import { expect, test, type Page } from "@playwright/test";
import type { Plan } from "../../vendor/culprit/app/src/gen/Plan";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import type { WarehouseArtifactGap } from "../../vendor/culprit/app/src/gen/WarehouseArtifactGap";
import type { WarehouseArtifactQuery } from "../../vendor/culprit/app/src/gen/WarehouseArtifactQuery";

async function openWorkload(page: Page, live = false) {
  await page.goto("http://127.0.0.1:4391/");
  if (live) await page.locator(".live-pill").click();
  await page
    .getByRole("article")
    .filter({ hasText: "United States" })
    .getByRole("link", { name: "Open fleet" })
    .click();
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  await page.getByRole("link", { name: "Workload", exact: true }).click();
}

function receipt(index: number): DiagnosticEvidenceRef {
  return {
    capture: {
      observation_id: "a".repeat(64),
      revision: { outbox_id: "outbox", owner_epoch: "3", sequence: "11" },
    },
    source_scope_id: "b".repeat(64),
    manifest_sha256: "c".repeat(64),
    stream: "plan-definitions",
    native_key: { kind: "plan-definition", data: `variant-${index}` },
    batch_id: "e".repeat(64),
    record_id: String(index).repeat(64),
    payload_sha256: "d".repeat(64),
    representation_version: 2,
    row_ordinal: index,
  };
}

async function archiveVariants(page: Page, count: number, plans = { primary: 1, visible: count }) {
  const variants = Array.from({ length: count }, (_, index) => index + 1);
  let plan: Plan | null = null;
  let executions = 0;
  await page.route("**/api/archive/window", async (route) => {
    const { request } = route.request().postDataJSON();
    if (request.view !== "query-history") return route.continue();
    const response = await route.fetch();
    const report: WarehouseWindowReport = await response.json();
    if (report.workload.kind !== "evaluated") throw Error("missing workload");
    const section = report.workload.analysis.sections[0];
    const query = section.analysis.workload?.queries.find((q) => q.plan);
    if (!query?.plan) throw Error("missing sample plan");
    plan = query.plan;
    query.plan = null;
    query.plan_history = null;
    query.text = "SELECT [Archive lookup example]";
    query.plan_id = `variant-${plans.primary}`;
    executions += 1;
    query.plans = variants.slice(0, plans.visible).map((id) => ({
      ...query.plans[0],
      id: `variant-${id}`,
      native_identity: undefined,
      executions,
      mean_time_ms: 2,
      logical_reads: 3,
      last_seen: null,
    }));
    section.plan_references = Object.fromEntries(variants.map((id) => [`variant-${id}`, receipt(id)]));
    return route.fulfill({ json: report });
  });
  return () => plan;
}

test("Top SQL reads one selected plan on demand and never shows a different receipt", async ({
  page,
}) => {
  const requests: DiagnosticEvidenceRef[] = [];
  const recovery: boolean[] = [];
  const plans = { primary: 1, visible: 4 };
  const plan = await archiveVariants(page, 4, plans);
  await page.route("**/api/archive/artifacts", async (route) => {
    const { request } = route.request().postDataJSON();
    expect(request.text).toEqual({ kind: "complete" });
    expect(request.references).toHaveLength(1);
    const [reference] = request.references;
    requests.push(reference);
    if (reference.row_ordinal === 4) {
      recovery.push(request.full_payloads);
      if (recovery.length === 1) return route.fulfill({ status: 503, body: "Temporary outage" });
      if (!request.full_payloads) {
        const missing = { kind: "plan", plan: null, limitations: ["The plan needs recovery"] };
        return route.fulfill({ json: { records: [{ reference, artifacts: [missing] }] } });
      }
    } else {
      expect(request.full_payloads).toBe(false);
    }
    const response =
      reference.row_ordinal === 2 ? { ...reference, payload_sha256: "f".repeat(64) } : reference;
    return route.fulfill({
      json: {
        records: [{ reference: response, artifacts: [{ kind: "plan", plan: plan() }] }],
      },
    });
  });
  await openWorkload(page, true);
  const row = page.getByRole("row").filter({ hasText: "Archive lookup example" });
  await expect(row).toContainText("4 plans");
  expect(requests).toHaveLength(0);
  await row.locator(".statement-toggle").click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  const diagram = drawer.locator(".drawer-plan-stage .pv-root .pc-top");
  await expect(diagram.first()).toBeVisible();
  await drawer.getByRole("button", { name: "Tree", exact: true }).click();
  await drawer.getByRole("button", { name: "Diagram", exact: true }).click();
  await expect(diagram.first()).toBeVisible();
  expect(requests).toEqual([receipt(1)]);
  await drawer.getByRole("button", { name: /variant-2/ }).click();
  await expect(drawer.locator(".drawer-plan-stage [role=status]")).toBeVisible();
  await expect(diagram).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Read full original" })).toHaveCount(0);
  expect(requests).toEqual([receipt(1), receipt(2)]);
  await drawer.getByRole("button", { name: /variant-3/ }).click();
  await expect(diagram.first()).toBeVisible();
  expect(requests).toEqual([receipt(1), receipt(2), receipt(3)]);
  await drawer.getByRole("button", { name: /variant-4/ }).click();
  await expect(drawer.getByRole("alert")).toHaveText("Temporary outage");
  await expect(diagram).toHaveCount(0);
  await drawer.getByRole("button", { name: "Retry" }).click();
  await expect(drawer.getByRole("status")).toHaveText("The plan needs recovery");
  await drawer.getByRole("button", { name: "Read full original" }).click();
  await expect(diagram.first()).toBeVisible();
  // A new primary does not reopen the reader's selected plan.
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const selected = drawer.getByRole("row").filter({ hasText: "variant-4" });
  const executions = selected.locator("td").nth(1);
  const previous = await executions.innerText();
  plans.primary = 3;
  await refresh();
  await expect(executions).not.toHaveText(previous);
  await expect(selected.getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await expect(diagram.first()).toBeVisible();
  expect(recovery).toEqual([false, false, true]);
  expect(requests.slice(3)).toEqual([receipt(4), receipt(4), receipt(4)]);
  // The section still has a receipt for variant 4, but this query no longer does.
  plans.visible = 3;
  await refresh();
  await expect(selected).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: /variant-3/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(diagram.first()).toBeVisible();
  expect(requests.slice(6)).toEqual([receipt(3)]);
});

type MissingPlan = Extract<WarehouseArtifactGap, { kind: "original-unavailable" }>;

function missingPlan(reference: DiagnosticEvidenceRef): MissingPlan {
  return {
    kind: "original-unavailable",
    reference: structuredClone(reference),
    gaps: [
      {
        stream: reference.stream,
        batch_id: reference.batch_id,
        row_ordinal: reference.row_ordinal + 1,
        reason: "too-large-for-archive",
      },
    ],
  };
}

async function openArchivedStatement(page: Page) {
  await openWorkload(page);
  const row = page.getByRole("row").filter({ hasText: "Archive lookup example" });
  await row.locator(".statement-toggle").click();
  return page.getByRole("dialog", { name: "Statement inspector" });
}

test("a missing archived plan loads its original only after explicit selection", async ({ page }) => {
  const reasons = [
    "detail-in-recovery",
    "native-representation-required",
    "damaged",
    "too-large-for-archive",
  ] as const;
  const plan = await archiveVariants(page, reasons.length);
  const reads: WarehouseArtifactQuery[] = [];
  await page.route("**/api/archive/artifacts", (route) => {
    const request: WarehouseArtifactQuery = route.request().postDataJSON().request;
    reads.push(request);
    const [reference] = request.references;
    if (request.full_payloads) {
      return route.fulfill({
        json: {
          query: request,
          gaps: [],
          records: [{ reference, artifacts: [{ kind: "plan", plan: plan() }] }],
        },
      });
    }
    const missing = missingPlan(reference);
    missing.gaps[0].reason = reasons[reference.row_ordinal - 1];
    const gaps: WarehouseArtifactGap[] = [missing];
    if (reference.row_ordinal !== 1) gaps.push({ kind: "no-definition-payload", reference });
    return route.fulfill({ json: { query: request, records: [], gaps } });
  });
  const drawer = await openArchivedStatement(page);
  const recover = drawer.getByRole("button", { name: "Read full original" });
  for (let id = 1; id <= reasons.length; id++) {
    if (id > 1) await drawer.getByRole("button", { name: `Plan ID variant-${id}`, exact: true }).click();
    await expect.poll(() => reads.length).toBe(id);
    await expect(drawer.getByRole("status")).toHaveText(
      "The full plan may be available in the original capture.",
    );
    await expect(recover).toBeVisible();
    expect(reads[id - 1]).toMatchObject({
      references: [receipt(id)],
      full_payloads: false,
      text: { kind: "complete" },
    });
  }
  await recover.click();
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  await expect(recover).toHaveCount(0);
  expect(reads.slice(reasons.length)).toEqual([{ ...reads[reasons.length - 1], full_payloads: true }]);
});

test("an ambiguous or unrelated gap cannot trigger recovery of a plan", async ({ page }) => {
  type Response = {
    query: WarehouseArtifactQuery;
    missing: MissingPlan;
    summary: DiagnosticEvidenceRef;
  };
  const cases: Record<string, (response: Response) => void> = {
    "wrong receipt": ({ missing }) => {
      missing.reference.payload_sha256 = "f".repeat(64);
    },
    "wrong origin": ({ missing }) => {
      missing.reference.origin = "scan";
    },
    "wrong batch": ({ missing }) => {
      missing.gaps[0].batch_id = "f".repeat(64);
    },
    "wrong stream": ({ missing }) => {
      missing.gaps[0].stream = "query-definitions";
    },
    "off-by-one ordinal": ({ missing }) => {
      missing.gaps[0].row_ordinal = missing.reference.row_ordinal;
    },
    "missing publication": ({ missing }) => {
      missing.gaps[0].reason = "missing-rows";
    },
    "duplicate gap": ({ missing }) => {
      missing.gaps.push(missing.gaps[0]);
    },
    "conflicting summary": ({ summary }) => {
      summary.row_ordinal++;
    },
    "other database": ({ query }) => {
      query.resource.database = "f".repeat(64);
    },
  };
  const variants = Object.entries(cases);
  await archiveVariants(page, variants.length);
  const reads: WarehouseArtifactQuery[] = [];
  await page.route("**/api/archive/artifacts", (route) => {
    const request: WarehouseArtifactQuery = route.request().postDataJSON().request;
    reads.push(request);
    const [reference] = request.references;
    const query = structuredClone(request);
    const missing = missingPlan(reference);
    const summary = structuredClone(reference);
    variants[reference.row_ordinal - 1][1]({ query, missing, summary });
    return route.fulfill({
      json: {
        query,
        records: [],
        gaps: [missing, { kind: "no-definition-payload", reference: summary }],
      },
    });
  });
  const drawer = await openArchivedStatement(page);
  for (const [index, [name]] of variants.entries()) {
    await test.step(name, async () => {
      if (index)
        await drawer.getByRole("button", { name: `Plan ID variant-${index + 1}`, exact: true }).click();
      await expect.poll(() => reads.length).toBe(index + 1);
      await expect(drawer.getByRole("status")).toContainText(/original/i);
      await expect(drawer.getByRole("button", { name: "Read full original" })).toHaveCount(0);
    });
  }
  expect(reads.some((query) => query.full_payloads)).toBe(false);
});

test("Top SQL ranks and searches the whole hour before paging the results", async ({ page }) => {
  const count = 452;
  const title = (index: number) => "Ranked SQL " + String(index).padStart(3, "0");
  let reads = 0;
  await page.route("**/api/archive/window", async (route) => {
    const { request } = route.request().postDataJSON();
    if (request.view !== "query-history") return route.continue();
    reads++;
    expect(Date.parse(request.window.until) - Date.parse(request.window.from)).toBe(2 * 60 * 60 * 1_000);
    const response = await route.fetch();
    const report: WarehouseWindowReport = await response.json();
    if (report.workload.kind !== "evaluated") throw Error("missing workload");
    const section = report.workload.analysis.sections[0];
    const workload = section.analysis.workload;
    if (!workload?.queries.length) throw Error("missing workload rows");
    const sample = workload.queries[0];
    workload.queries = Array.from({ length: count }, (_, i) => ({
      ...sample,
      id: "statement-" + (i + 1),
      text: "SELECT [" + title(i + 1) + "]",
      total_time_ms: count - i,
      logical_reads: count - i,
      cpu_time_ms: i + 1,
      plan: null,
      plan_history: null,
      plan_id: null,
      plans: [],
    }));
    section.analysis.limitations = Array.from({ length: 472 }, (_, i) => ({
      reason: "metric-not-projected",
      record_id: "record-" + i,
    }));
    report.workload.analysis.sections = [section];
    report.discovery_complete = false;
    report.gaps = [];
    return route.fulfill({ json: report });
  });
  await openWorkload(page);
  const panel = page.locator(".panel.workload");
  const rows = panel.locator(".statement-toggle");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText(title(1));
  await expect(page.getByText("Some executions could not be ranked")).toHaveCount(1);
  await expect(panel.getByText(/metric-not-projected|×472/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Next page" }).click();
  await expect(rows.first()).toContainText(title(21));
  await panel.getByRole("button", { name: "CPU (ms)", exact: true }).click();
  await expect(rows.first()).toContainText(title(452));
  await expect(panel.getByRole("columnheader", { name: "CPU (ms)" })).toHaveCount(1);
  await expect(panel.getByRole("columnheader", { name: "Total time (ms)" })).toHaveCount(1);
  await expect(panel.locator("th[aria-sort=descending]")).toHaveText("CPU (ms)");
  await expect(panel.getByRole("button", { name: "Previous page" })).toBeDisabled();
  await panel.getByRole("button", { name: "Logical reads", exact: true }).click();
  await expect(rows.first()).toContainText(title(1));
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByLabel("Filter statements").fill(title(452));
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(title(452));
  await expect(panel.getByRole("button", { name: "Next page" })).toHaveCount(0);
  expect(reads).toBe(1);
});

test("switching windows hides the previous ranking until the new records arrive", async ({ page }) => {
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const spans: number[] = [];
  await page.route("**/api/archive/window", async (route) => {
    const { request } = route.request().postDataJSON();
    if (request.view !== "query-history") return route.continue();
    const span = (Date.parse(request.window.until) - Date.parse(request.window.from)) / 60_000;
    spans.push(span);
    const response = await route.fetch();
    const report: WarehouseWindowReport = await response.json();
    if (report.workload.kind !== "evaluated") throw Error("missing workload");
    const query = report.workload.analysis.sections[0].analysis.workload?.queries[0];
    if (!query) throw Error("missing sample query");
    query.text = "SELECT [Window of " + span + " minutes]";
    if (span === 60) await paused;
    return route.fulfill({ json: report });
  });
  await openWorkload(page);
  const old = page.getByText("Window of 120 minutes");
  await expect(old).toBeVisible();
  await page.locator(".range-control summary").click();
  try {
    await page.getByRole("button", { name: "Last 1h", exact: true }).click();
    await expect.poll(() => spans).toEqual([120, 60]);
    await expect(old).toHaveCount(0);
  } finally {
    resume();
  }
  await expect(page.getByText("Window of 60 minutes")).toBeVisible();
});
