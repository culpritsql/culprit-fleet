import { expect, test, type Page } from "@playwright/test";
import { around, resource, rows, workload } from "../../demo/estate";
import { demoPlans, readDemoPlans } from "../../src/ui/demo/planDefinitions";
import type { WarehouseWindowReport } from "../../vendor/culprit/app/src/gen/WarehouseWindowReport";

const demo = "http://127.0.0.1:4391";

async function open(page: Page, view: "workload" | "incident") {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const params = new URLSearchParams({
    revision: reference.revision,
    namespace: resource.namespace_id,
    database: resource.database,
    around,
  });
  const path = "/archives/" + encodeURIComponent(reference.name) + "/investigate/";
  await page.goto(demo + path + view + "?" + params);
}

const sql = "  \tSELECT N'原樣 🦊'\r\n-- " + "x".repeat(9000) + "\r\nFROM [Orders]  \r\n";

async function statements(page: Page) {
  await page.route("**/api/archive/window", async (route) => {
    const { request } = route.request().postDataJSON();
    if (request.view !== "query-history") return route.continue();
    const report: WarehouseWindowReport = await (await route.fetch()).json();
    if (report.workload.kind !== "evaluated") throw Error("missing workload");
    const [section] = report.workload.analysis.sections;
    const workload = section.analysis.workload;
    const sample = workload?.queries.find((q) => q.plan && q.plan_history?.captured_plan);
    if (!workload || !sample) throw Error("The demo should include a plan change.");
    workload.queries = [
      { ...sample, id: "first", total_time_ms: 3, text: sql, text_is_cut: false },
      { ...sample, id: "second", total_time_ms: 2, text: "SELECT 2", text_is_cut: true },
      {
        ...sample,
        id: "empty",
        total_time_ms: 1,
        text: "…",
        object_name: null,
        plan_id: null,
        plan_history: null,
        plan: null,
        plans: [],
        waits: [],
        cpu_time_ms: null,
      },
    ];
    report.workload.analysis.sections = [section];
    await route.fulfill({ json: report });
  });
  await open(page, "workload");
  const trigger = page.locator(".statement-toggle").first();
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.getByRole("button", { name: "Close statement inspector" })).toBeFocused();
  return { drawer, trigger };
}

test("copy preserves full SQL, whitespace and Unicode after a denied clipboard write", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let last = "";
    let denied = true;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(value: string) {
          if (denied) {
            denied = false;
            throw new DOMException("Permission denied", "NotAllowedError");
          }
          last = value;
        },
        async readText() {
          return last;
        },
      },
    });
  });
  const { drawer, trigger } = await statements(page);
  await drawer.getByRole("button", { name: "Copy SQL" }).click();
  await drawer.getByRole("button", { name: "Couldn’t copy SQL" }).click();
  await expect(drawer.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sql);
  await page.keyboard.press("Alt+ArrowDown");
  await expect(drawer.getByText(/Truncated at capture/)).toBeVisible();
  await drawer.getByRole("button", { name: "Copy SQL" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SELECT 2");
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(drawer.getByText(/Truncated at capture/)).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Close statement inspector" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
});

test("stepping never compares another row or exposes a stale plan, even on mobile", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/archive/artifacts" || pathname === "/api/plans/diff") requests.push(pathname);
  });
  await page.setViewportSize({ width: 320, height: 720 });
  const { drawer } = await statements(page);
  await drawer.getByRole("button", { name: "Expand SQL" }).click();
  await expect(drawer.locator(".drawer-plan-stage svg").first()).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Tables", exact: true })).toBeVisible();
  const overflow = await drawer
    .locator(".query-drawer-head,.query-drawer-body,.drawer-plan-bar,.drawer-sql-actions")
    .evaluateAll((nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.className));
  expect(overflow).toEqual([]);
  expect(requests).toEqual([]);
  await drawer.getByRole("button", { name: "Compare plans" }).click();
  await expect(drawer.getByText(/higher estimated cost/i)).toBeVisible();
  await drawer.getByRole("button", { name: "Next statement" }).click();
  await expect(drawer.getByRole("button", { name: "Selected plan" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(drawer.getByText(/higher estimated cost/i)).toHaveCount(0);
  await expect(drawer.locator(".drawer-plan-stage svg").first()).toBeVisible();
  await drawer.getByRole("button", { name: "Next statement" }).click();
  await expect(drawer.getByText("SQL text unavailable")).toBeVisible();
  await expect(drawer.locator(".drawer-plan-stage, .drawer-band-pane")).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Copy SQL" })).toHaveCount(0);
  await expect(drawer.locator(".drawer-kpi-strip")).not.toContainText("CPU");
  expect(requests).toEqual(["/api/plans/diff"]);
});

test("record inventory persists through text chunks and full recovery stays scoped to one receipt", async ({
  page,
}) => {
  const reads: { kind: string; full: boolean; offset?: number }[] = [];
  let incidentReads = 0;
  await page.route("**/api/archive/incident", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (++incidentReads > 1) json.report.incidents[0].entry.title = "Updated case, same evidence";
    await route.fulfill({ response, json });
  });
  await page.route("**/api/archive/artifacts", async (route) => {
    const { request } = route.request().postDataJSON();
    const [reference] = request.references;
    const { kind, cursor } = request.text;
    reads.push({ kind, full: request.full_payloads, offset: cursor?.next_character });
    const text = ["A🦊", "BC"];
    const next = (offset: number) => ({
      binding: "test",
      capture_key: "record",
      reference_key: "selected",
      payload_sha256: "a".repeat(64),
      location: "query",
      chunk_chars: 2,
      next_character: offset,
      previous_character: offset ? 0 : null,
    });
    const start = cursor?.next_character;
    const payload =
      kind === "inventory"
        ? { kind: "metadata", characters: 4, next: next(0) }
        : {
            kind: "chunk",
            text: text[start / 2],
            total_characters: 4,
            from_character: start,
            until_character: start + 2,
            next: start ? null : next(2),
          };
    await route.fulfill({
      json: {
        query: request,
        qualifications: [],
        gaps: [],
        records: [
          {
            reference,
            source: "Selected query",
            collected_from: around,
            collected_until: around,
            artifacts: [{ label: "SQL", kind: "sql", payload, limitations: [] }],
          },
        ],
      },
    });
  });
  await open(page, "incident");
  const evidence = page.locator("button.evidence-button");
  await expect(evidence.first()).toBeVisible();
  expect(reads).toEqual([]);
  await evidence.first().click();
  const records = page.locator(".evidence-records");
  await records.getByRole("button", { name: "Read captured text" }).click();
  await expect(records).toContainText("Characters 1–2 / 4");
  await expect(records.locator("pre")).toHaveText("A🦊");
  await page.locator(".live-pill").click();
  await expect(
    page.locator("article.case").getByRole("heading", { name: "Updated case, same evidence" }),
  ).toBeVisible();
  await expect(records.locator("pre")).toHaveText("A🦊");
  await page.locator(".live-pill").click();
  expect(reads).toHaveLength(2);
  await records.getByRole("button", { name: "Next text chunk" }).click();
  await expect(records).toContainText("Characters 3–4 / 4");
  await expect(records.locator("pre")).toHaveText("BC");
  await records.getByRole("button", { name: "Back to inventory" }).click();
  await expect(records.getByRole("button", { name: "Read captured text" })).toBeVisible();
  expect(reads).toEqual([
    { kind: "inventory", full: false },
    { kind: "chunk", offset: 0, full: false },
    { kind: "chunk", offset: 2, full: false },
  ]);
  await records.getByRole("button", { name: "Read full original" }).click();
  await expect(records.getByRole("button", { name: "Read captured text" })).toBeVisible();
  await evidence.nth(1).click();
  await expect(records.getByRole("button", { name: "Read full original" })).toBeVisible();
  expect(reads.slice(3)).toEqual([
    { kind: "inventory", full: true },
    { kind: "inventory", full: false },
  ]);
});

test("showing a plan already present in inventory makes no additional request", async ({ page }) => {
  // Model an archive that supplied the entire plan with its inventory.
  // An operational revision or an activity sample is not a plan definition.
  const archive = demoPlans(rows.find((row) => row.selector.database === resource.database)!, workload);
  const reference = archive.references["9"];
  await page.route("**/api/archive/incident", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.report.incidents[0].case.participants.entries[0].evidence.push(reference);
    await route.fulfill({ response, json });
  });
  let reads = 0;
  await page.route("**/api/archive/artifacts", async (route) => {
    const { request } = route.request().postDataJSON();
    reads++;
    expect(request.text.kind).toBe("inventory");
    expect(request.references).toEqual([reference]);
    const { records } = readDemoPlans({ ...request, text: { kind: "complete" } }, archive);
    await route.fulfill({ json: { query: request, records, qualifications: [], gaps: [] } });
  });
  await open(page, "incident");
  await page.getByRole("button", { name: /plan-definitions/ }).click();
  const records = page.locator(".evidence-records");
  await expect(records.getByText("Read captured text")).toBeVisible();
  await expect(records.locator("pre").filter({ hasText: /ShowPlanXML/ })).toHaveCount(0);
  await records.getByText("Read captured text").click();
  await expect(records.locator("pre").filter({ hasText: /ShowPlanXML/ })).toBeVisible();
  await records.getByText("Captured execution plan").click();
  await expect(records.locator(".pv-root")).toBeVisible();
  expect(reads).toBe(1);
});
