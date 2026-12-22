import { expect, test, type Page } from "@playwright/test";
import type { Plan } from "../../vendor/culprit/app/src/gen/Plan";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";

async function openWorkload(page: Page) {
  await page.goto("http://127.0.0.1:4391/");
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

test("Top SQL reads one selected plan on demand and never shows a different receipt", async ({
  page,
}) => {
  const requests: DiagnosticEvidenceRef[] = [];
  let plan: Plan | null = null;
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
    query.object_name = "Archive lookup example";
    query.plan_id = "variant-1";
    query.plans = [1, 2, 3].map((id) => ({
      ...query.plans[0],
      id: `variant-${id}`,
      native_identity: undefined,
      executions: 1,
      mean_time_ms: 2,
      logical_reads: 3,
      last_seen: null,
    }));
    section.plan_references = {
      "variant-1": receipt(1),
      "variant-2": receipt(2),
      "variant-3": receipt(3),
    };
    return route.fulfill({ json: report });
  });
  await page.route("**/api/archive/artifacts", async (route) => {
    const { request } = route.request().postDataJSON();
    expect(request.full_payloads).toBe(false);
    expect(request.text).toEqual({ kind: "complete" });
    expect(request.references).toHaveLength(1);
    const [reference] = request.references;
    requests.push(reference);
    const response =
      reference.row_ordinal === 2
        ? { ...reference, payload_sha256: "f".repeat(64) }
        : reference;
    return route.fulfill({
      json: {
        records: [{ reference: response, artifacts: [{ kind: "plan", plan }] }],
      },
    });
  });
  await openWorkload(page);
  const row = page
    .getByRole("row")
    .filter({ hasText: "Archive lookup example" });
  await expect(row).toContainText("3 plans");
  expect(requests).toHaveLength(0);
  await row.locator(".statement-toggle").click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  const diagram = drawer.locator(".drawer-plan-stage .pv-root .pc-top");
  await expect(diagram.first()).toBeVisible();
  expect(requests).toEqual([receipt(1)]);
  await drawer.getByRole("button", { name: /variant-2/ }).click();
  await expect(
    drawer.locator(".drawer-plan-stage [role=status]"),
  ).toBeVisible();
  await expect(diagram).toHaveCount(0);
  expect(requests).toEqual([receipt(1), receipt(2)]);
  await drawer.getByRole("button", { name: /variant-3/ }).click();
  await expect(diagram.first()).toBeVisible();
  expect(requests).toEqual([receipt(1), receipt(2), receipt(3)]);
});

test("Top SQL ranks and searches the whole hour before paging the results", async ({
  page,
}) => {
  const count = 452;
  const title = (index: number) =>
    "Ranked SQL " + String(index).padStart(3, "0");
  let reads = 0;
  await page.route("**/api/archive/window", async (route) => {
    const { request } = route.request().postDataJSON();
    if (request.view !== "query-history") return route.continue();
    reads++;
    expect(
      Date.parse(request.window.until) - Date.parse(request.window.from),
    ).toBe(2 * 60 * 60 * 1_000);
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
      object_name: title(i + 1),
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
    return route.fulfill({ json: report });
  });
  await openWorkload(page);
  const panel = page.locator(".panel.workload");
  const rows = panel.locator(".statement-toggle");
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText(title(1));
  await expect(panel.getByText(/×472/)).toHaveCount(1);
  await panel.getByRole("button", { name: "Next page" }).click();
  await expect(rows.first()).toContainText(title(21));
  await panel.getByRole("button", { name: "CPU (ms)", exact: true }).click();
  await expect(rows.first()).toContainText(title(452));
  await expect(
    panel.getByRole("columnheader", { name: "CPU (ms)" }),
  ).toHaveCount(1);
  await expect(
    panel.getByRole("columnheader", { name: "Total time (ms)" }),
  ).toHaveCount(1);
  await expect(panel.locator("th[aria-sort=descending]")).toHaveText(
    "CPU (ms)",
  );
  await expect(
    panel.getByRole("button", { name: "Previous page" }),
  ).toBeDisabled();
  await panel
    .getByRole("button", { name: "Logical reads", exact: true })
    .click();
  await expect(rows.first()).toContainText(title(1));
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByLabel("Filter statements").fill(title(452));
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(title(452));
  await expect(panel.getByRole("button", { name: "Next page" })).toHaveCount(0);
  expect(reads).toBe(1);
});

test("switching windows hides the previous ranking until the new records arrive", async ({
  page,
}) => {
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const spans: number[] = [];
  await page.route("**/api/archive/window", async (route) => {
    const { request } = route.request().postDataJSON();
    if (request.view !== "query-history") return route.continue();
    const span =
      (Date.parse(request.window.until) - Date.parse(request.window.from)) /
      60_000;
    spans.push(span);
    const response = await route.fetch();
    const report: WarehouseWindowReport = await response.json();
    if (report.workload.kind !== "evaluated") throw Error("missing workload");
    const query =
      report.workload.analysis.sections[0].analysis.workload?.queries[0];
    if (!query) throw Error("missing sample query");
    query.object_name = "Window of " + span + " minutes";
    if (span === 60) await paused;
    return route.fulfill({ json: report });
  });
  await openWorkload(page);
  const old = page.getByText("Window of 120 minutes");
  await expect(old).toBeVisible();
  await page.locator(".range-control summary").click();
  try {
    await page.getByRole("button", { name: "1h", exact: true }).click();
    await expect.poll(() => spans).toEqual([120, 60]);
    await expect(old).toHaveCount(0);
  } finally {
    resume();
  }
  await expect(page.getByText("Window of 60 minutes")).toBeVisible();
});
