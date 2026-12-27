import { expect, test, type Page } from "@playwright/test";
import { around, resource, rows, view } from "../../demo/estate";
import type { WarehouseWindowQuery } from "../../vendor/culprit/packages/culprit-archive-client/src";

const demo = "http://127.0.0.1:4391";

async function open(page: Page, tab: string, params: Record<string, string> = {}) {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const query = new URLSearchParams({
    revision: reference.revision,
    namespace: resource.namespace_id,
    database: resource.database,
    around,
    ...params,
  });
  const path = "/archives/" + encodeURIComponent(reference.name) + "/investigate/";
  await page.goto(demo + path + tab + "?" + query);
}

function select(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Database views" })
    .getByRole("link", { name, exact: true })
    .click();
}

function recordReads(page: Page) {
  const reads: string[] = [];
  const windows: WarehouseWindowQuery[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/archive/incident") reads.push("anchor");
    if (path === "/api/archive/window") {
      const body = request.postDataJSON();
      reads.push(body.purpose);
      windows.push(body.request);
    }
  });
  return { reads, windows };
}

test("only visible tabs read evidence and returning to a tab reuses its exact window", async ({
  page,
}) => {
  const { reads, windows } = recordReads(page);
  await open(page, "workload");
  const sql = page.getByRole("heading", { name: "Top SQL" });
  await expect(sql).toBeVisible();
  expect(reads).toEqual(["anchor", "workload"]);
  expect(windows[0]).toMatchObject({
    resource,
    view: "query-history",
    window: { from: "2026-10-11T10:13:47.000Z", until: new Date(view.report.until).toISOString() },
    as_of: view.report.recorded_before,
  });

  for (let visit = 0; visit < 2; visit++) {
    await select(page, "Resources & waits");
    await expect(page.getByText("CPU utilization", { exact: true })).toBeVisible();
    await select(page, "Schema & advisors");
    await expect(page.getByRole("heading", { name: "Schema & index catalog" })).toBeVisible();
    await select(page, "Timeline & coverage");
    await expect(page.getByRole("heading", { name: "Original evidence coverage" })).toBeVisible();
    await select(page, "Triage");
    await expect(page.getByRole("button", { name: /Inspect SQL/ }).first()).toBeVisible();
    await select(page, "Workload");
    await expect(sql).toBeVisible();
    expect(reads.slice(0, 5)).toEqual(["anchor", "workload", "resources", "schema", "timeline"]);
    expect(reads.slice(5).sort()).toEqual(["answers", "incident"]);
  }
  for (const window of windows.slice(1)) {
    if (window.view === "published-answers") continue;
    expect(window).toMatchObject({
      view: "compatible-workload",
      window: { from: view.report.from, until: view.report.until },
      as_of: view.report.recorded_before,
    });
  }
});

test("quiet triage arrives before asynchronous findings and schema reuses them", async ({ page }) => {
  const { reads, windows } = recordReads(page);
  const catalog = rows.find((row) => row.database_name === "Catalog")!;
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose === "answers") await gate.promise;
    return route.continue();
  });
  await open(page, "incident", { database: catalog.selector.database });
  try {
    await expect(page.locator(".triage-overview")).toBeVisible();
    await expect.poll(() => reads).toEqual(["anchor", "answers"]);
    expect(windows[0].view).toBe("published-answers");
  } finally {
    gate.resolve();
  }
  await expect(page.getByText(/Unused index idx_sku_prices_old_promo/)).toBeVisible();
  expect(
    await page.locator(".triage-stack").evaluate((el) => parseFloat(getComputedStyle(el).rowGap)),
  ).toBeGreaterThanOrEqual(12);
  await select(page, "Schema & advisors");
  await expect(page.getByRole("heading", { name: "Schema & index catalog" })).toBeVisible();
  await page.getByRole("button", { name: "Advisors and changes", exact: true }).click();
  await expect(page.getByText(/Unused index idx_sku_prices_old_promo/)).toBeVisible();
  expect(reads).toEqual(["anchor", "answers", "schema"]);
});

test("a failed supplement keeps the case visible and a retry preserves partial coverage", async ({
  page,
}) => {
  const { reads } = recordReads(page);
  let failed = false;
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose !== "incident") return route.continue();
    if (!failed) {
      failed = true;
      return route.fulfill({ status: 503, body: "Evidence temporarily unavailable" });
    }
    const response = await route.fetch();
    const report = await response.json();
    report.discovery_complete = false;
    report.qualifications = ["Only part of this sample is available."];
    return route.fulfill({ json: report });
  });
  await open(page, "incident");
  await expect(page.getByRole("alert")).toContainText("Evidence temporarily unavailable");
  await expect(page.locator("article.case").first()).toBeVisible();
  await select(page, "Workload");
  await expect(page.getByRole("heading", { name: "Top SQL" })).toBeVisible();
  await select(page, "Triage");
  await expect(page.getByText("Only part of this sample is available.")).toBeHidden();
  await expect(page.getByText("Partial data")).toHaveCount(0);
  await expect(page.locator(".read-note")).toHaveText("Some data could not be loaded");
  expect(reads.filter((r) => r !== "answers")).toEqual(["anchor", "incident", "workload", "incident"]);
  expect(reads.filter((r) => r === "answers")).toHaveLength(1);
});

test("a refresh and a replacement session each start a new investigation", async ({ page }) => {
  const { reads } = recordReads(page);
  await open(page, "workload");
  await expect(page.getByRole("heading", { name: "Top SQL" })).toBeVisible();
  await page.getByRole("button", { name: "Live off" }).click();
  await page.getByRole("button", { name: "Live · 15s" }).click();
  await expect.poll(() => reads).toEqual(["anchor", "workload", "anchor", "workload"]);
  // Hold session resolution to verify the previous user's data leaves the DOM immediately.
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/session", async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.evaluate(() => window.dispatchEvent(new Event("session-expired")));
  await expect(page.getByRole("navigation", { name: "Database views" })).toHaveCount(0);
  gate.resolve();
  await expect
    .poll(() => reads)
    .toEqual(["anchor", "workload", "anchor", "workload", "anchor", "workload"]);
});

test("an explicit range bypasses discovery and releases an abandoned tab", async ({ page }) => {
  const { reads, windows } = recordReads(page);
  const { from, until, recorded_before } = view.report;
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose === "workload") await gate.promise;
    await route.continue();
  });
  await open(page, "workload", { from, until, asof: recorded_before });
  await expect.poll(() => reads).toEqual(["workload"]);
  const abandoned = page.waitForEvent("requestfailed", {
    predicate: (req) => req.url().endsWith("/api/archive/window"),
    timeout: 5000,
  });
  await select(page, "Resources & waits");
  await expect(page.getByText("CPU utilization", { exact: true })).toBeVisible();
  gate.resolve();
  expect((await abandoned).postDataJSON().purpose).toBe("workload");

  await select(page, "Workload");
  await expect(page.getByRole("heading", { name: "Top SQL" })).toBeVisible();
  expect(reads).toEqual(["workload", "resources", "workload"]);
  expect(windows[2]).toMatchObject({ window: { from, until }, as_of: recorded_before });

  await page.locator(".range-control summary").click();
  await page.getByRole("button", { name: "Last 15m", exact: true }).click();
  await expect.poll(() => reads.length).toBe(4);
  expect(windows[3].window.from).not.toEqual(from);
  expect(windows[3].view).toBe("query-history");
});

test("the selected tab stays usable while a mobile investigation is opening", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { reads } = recordReads(page);
  const gate = Promise.withResolvers<void>();
  await page.route("**/api/archive/incident", async (route) => {
    await gate.promise;
    await route.continue();
  });
  await open(page, "timeline");
  const tabs = page.getByRole("navigation", { name: "Database views" });
  const timeline = tabs.getByRole("link", { name: "Timeline & coverage" });
  await expect(timeline).toBeInViewport({ ratio: 0.99 });
  const start = await tabs.boundingBox();
  await tabs.getByRole("link", { name: "Resources & waits" }).press("Enter");
  await expect(page.getByRole("status")).toContainText("Resources & waits");
  expect(reads).toEqual(["anchor"]);
  gate.resolve();

  await expect(page.getByText("CPU utilization", { exact: true })).toBeVisible();
  expect(reads).toEqual(["anchor", "resources"]);
  expect((await tabs.boundingBox())!.y).toBeCloseTo(start!.y, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
