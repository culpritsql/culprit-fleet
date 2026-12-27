import { expect, test, type Page } from "@playwright/test";
import { resource } from "../../demo/estate";

const demo = "http://127.0.0.1:4391";
const start = Date.parse("2026-10-11T11:00:00Z");
const at = (minute: number) => new Date(start + minute * 60_000).toISOString();

function point(minute: number, active = 0, blocked = 0, lockWaiters = blocked) {
  return {
    native_clock: { kind: "observation", from: at(minute), until: at(minute) },
    read_complete: true,
    active_sessions: active,
    blocked_sessions: blocked,
    idle_in_transaction_sessions: 0,
    waiting_on_lock_sessions: lockWaiters,
    max_elapsed_ms: null,
    max_wait_ms: lockWaiters ? lockWaiters * 100 : null,
    max_transaction_age_ms: null,
  };
}

async function openSignals(
  page: Page,
  points: object[],
  { partial = false, lockWait = false, minutes = 60 } = {},
) {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const params = new URLSearchParams({
    revision: reference.revision,
    namespace: resource.namespace_id,
    database: resource.database,
    around: at(30),
    from: at(0),
    until: at(minutes),
    asof: at(minutes + 1),
  });
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose !== "resources") return route.continue();
    const response = await route.fetch();
    const { telemetry } = await response.json();
    const original = telemetry.activity[0].original;
    const samples = [null, 0.2, 0, null, 0.04, null].map((cpu_pct, i) => ({
      ...telemetry.resources[0].samples[0],
      at: at(i * 5),
      cpu_pct,
      memory_pct: null,
      log_write_pct: null,
      data_io_pct: null,
      workers_pct: null,
    }));
    const wait = {
      ...telemetry.wait_intervals[0],
      from: at(0),
      until: at(5),
      read_complete: true,
      waits: [{ category: "Lock", wait_type: null, wait_ms: 2, signal_wait_ms: 0, waiting_tasks: 1 }],
    };
    return route.fulfill({
      json: {
        published_view: "signals",
        data: {
          coverage: [],
          deadlocks: [],
          partial,
          telemetry: {
            activity: points.map((entry) => ({ original, ...entry })),
            resources: [{ ...telemetry.resources[0], samples }],
            wait_intervals: lockWait ? [wait] : [],
            deadlocks: [],
            replication: [],
          },
        },
      },
    });
  });
  await page.goto(
    demo + "/archives/" + encodeURIComponent(reference.name) + "/investigate/resources?" + params,
  );
  const panel = page.getByRole("region", { name: "Session activity" });
  await expect(panel).toBeVisible();
  return panel;
}

test("quiet sessions stay compact and precise, with paged newest-first raw samples", async ({
  page,
}) => {
  const panel = await openSignals(
    page,
    Array.from({ length: 60 }, (_, i) => point(i)),
  );
  await expect(panel.getByText("No blocking observed in 60 samples")).toBeVisible();
  await expect(panel.getByRole("link")).toHaveCount(0);
  await expect(panel.getByRole("img")).toHaveCount(3);
  const raw = panel.getByRole("table", { name: "Raw samples" });
  await expect(raw).toBeHidden();
  expect((await panel.boundingBox())!.height).toBeLessThan(330);

  const chart = page.getByRole("article").filter({ hasText: "CPU utilization" });
  await expect(chart.locator("strong")).toHaveText("0.04%");
  await expect(chart.locator(".resource-axis span")).toHaveText(["1%", "0%"]);
  await expect(chart.locator("time").first()).toHaveAttribute("datetime", at(5));
  await expect(chart.locator("time").last()).toHaveAttribute("datetime", at(20));
  await expect(chart.locator(".resource-area-svg circle")).toHaveCount(1);
  await panel.getByText("Raw samples", { exact: false }).click();
  await expect(raw.locator("tbody tr")).toHaveCount(10);
  await expect(raw.locator("time").first()).toHaveAttribute("datetime", at(59));
  await panel.getByRole("button", { name: "Next page" }).click();
  await expect(raw.locator("time").first()).toHaveAttribute("datetime", at(49));
});

test("discrete observations follow the clock and open the peak sample without inferring an incident", async ({
  page,
}) => {
  const panel = await openSignals(page, [
    point(54, 2, 2),
    point(10, 4, 3),
    point(6, 8, 4),
    point(59, 0),
    { ...point(7, 2, 1), idle_in_transaction_sessions: 3 },
  ]);
  const blocked = panel.getByRole("row", { name: /^Blocked/ });
  await expect(blocked.locator("td").last()).toHaveText("4");
  await expect(blocked.locator("td").nth(1)).toHaveText("0");
  const positions = await blocked
    .locator("svg line")
    .evaluateAll((lines) => lines.map((item) => Number.parseFloat(item.getAttribute("x1")!)));
  expect(positions[1]).toBeCloseTo(90);
  expect(positions[4]).toBeCloseTo(10);
  await expect(panel.getByRole("link")).toHaveCount(3);
  await expect(panel.locator(".activity-max")).toContainText("400 ms");
  await expect(panel.getByText(/HEAD BLOCKER|No blocking observed/)).toHaveCount(0);
  await page.locator(".live-pill").click();
  const investigation = page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/archive/window") && request.postDataJSON().purpose === "incident",
  );
  const evidence = panel.getByRole("link", { name: /Inspect sample/ }).first();
  await evidence.click();
  const url = new URL(page.url());
  expect(url.pathname).toMatch(/investigate\/incident$/);
  expect(url.searchParams.get("around")).toBe(at(6));
  expect(url.searchParams.get("database")).toBe(resource.database);
  expect(url.searchParams.get("namespace")).toBe(resource.namespace_id);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    from: at(1),
    until: at(11),
    asof: at(61),
  });
  expect((await investigation).postDataJSON().request).toMatchObject({
    window: { from: at(1), until: at(11) },
    as_of: at(61),
    resource,
  });
});

test("unknown clocks and partial reads cannot imply quiet or invent a sample link", async ({ page }) => {
  const panel = await openSignals(page, [
    { ...point(10), read_complete: false },
    { ...point(20, 2, 1), native_clock: { kind: "unknown" } },
  ]);
  await expect(panel.getByText("Some session samples are missing")).toBeVisible();
  await expect(panel.getByText(/No blocking observed/)).toHaveCount(0);
  await expect(panel.getByRole("link")).toHaveCount(0);
  await panel.locator("summary").click();
  await expect(panel.getByText("Clock unknown")).toBeVisible();
  await expect(panel.getByText("Partial", { exact: true })).toBeVisible();
});

test("the session axis disambiguates the same hour on consecutive days", async ({ page }) => {
  const panel = await openSignals(page, [point(1), point(1439)], { minutes: 1440 });
  const axis = panel.locator(".activity-axis");
  await expect(axis).toContainText("11 Oct 2026");
  await expect(axis).toContainText("12 Oct 2026");
});

test("a partial all-zero page does not claim quiet", async ({ page }) => {
  const panel = await openSignals(page, [point(10), point(20)], { partial: true });
  await expect(panel.getByText(/Partial data|Some session samples are missing/)).toHaveCount(0);
  await expect(panel.getByText(/No blocking observed/)).toHaveCount(0);
});

test("measured lock waits prevent a quiet claim even when no session is blocked in a snapshot", async ({
  page,
}) => {
  const panel = await openSignals(page, [point(10), point(40)], { lockWait: true });
  await expect(panel.getByText(/No blocking observed/)).toHaveCount(0);
  await expect(panel.getByText(/Lock waits recorded/)).toBeVisible();
  await expect(panel.getByRole("link")).toHaveCount(0);
});

test("lock wait samples stay inspectable on a small screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const panel = await openSignals(page, [point(0), point(35, 1, 0, 1), point(59)]);
  await expect(panel.getByRole("link", { name: /Inspect sample/ })).toHaveCount(1);
  await expect(panel.getByText(/No blocking observed/)).toHaveCount(0);
  for (const expanded of [false, true]) {
    if (expanded) await panel.locator("summary").click();
    expect(
      await panel.evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
});
