import { expect, test, type Page } from "@playwright/test";
import type { WarehouseFleetRequest } from "../../vendor/culprit/packages/culprit-archive-client/src";

const demo = "http://127.0.0.1:4391";
const initial = "2026-10-11T12:45:00.000Z";
const later = "2026-10-11T13:15:00.000Z";
const primary = { name: "primary", revision: "a".repeat(64) };

async function liveClockArchive(page: Page, projected = false) {
  // Use the ordinary server clock path with the sample estate as a data source.
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const session = await (await page.request.get(demo + "/api/session")).json();
  session.access.archives = { primary: session.access.archives[reference.name] };
  await page.route("**/api/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/archive/connections", (route) =>
    route.fulfill({ json: [{ reference: primary, projected }] }),
  );
  const reads: WarehouseFleetRequest[] = [];
  await page.route("**/api/archive/{incident,window,fleet}", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.connection).toEqual(primary);
    const response = await route.fetch({ postData: { ...body, connection: reference } });
    if (!route.request().url().endsWith("/fleet")) return route.fulfill({ response });
    reads.push(body.request);
    const report = await response.json();
    if (projected) for (const row of report.rows) delete row.telemetry;
    report.qualifications = ["Synthetic technical detail", "Synthetic technical detail"];
    report.next = body.request.after
      ? null
      : { selection_key: "b".repeat(64), resource_id: "c".repeat(64) };
    return route.fulfill({ json: report });
  });
  await page.clock.setFixedTime(new Date(initial));
  return reads;
}

test("regional cards, matrix and a matching Fleet page share a snapshot until refresh", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/archive/fleet")) {
      calls.push(request.postDataJSON().connection.name);
    }
  });
  await page.goto(demo);
  const us = page.getByRole("article").filter({ hasText: "United States" });
  await expect(page.locator("article.region-card dl")).toHaveCount(3);
  const triage = page.getByRole("textbox", { name: "Filter global triage" });
  await triage.fill("Checkout");
  await us.getByRole("link", { name: "Open fleet" }).click();
  await expect(page.getByRole("link", { name: "Checkout", exact: true })).toBeVisible();
  await page.goBack();
  await expect(triage).toHaveValue("Checkout");
  await expect(page.locator("article.region-card dl")).toHaveCount(3);
  await page.getByRole("button", { name: "Matrix" }).click();
  expect(calls).toHaveLength(3);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => calls.length).toBe(6);
  expect([...calls.slice(3)].sort()).toEqual([...calls.slice(0, 3)].sort());
});

test("a new language replaces each regional read and excludes an unavailable archive", async ({
  page,
}) => {
  const calls: string[] = [];
  await page.route("**/api/archive/fleet", (route) => {
    const language = route.request().headers()["x-culprit-lang"];
    calls.push(language);
    if (language === "de" && route.request().postDataJSON().connection.name === "Demo estate") {
      return route.fulfill({ status: 503, body: "Archive offline" });
    }
    return route.continue();
  });
  await page.goto(demo);
  const stats = page.locator("article.region-card dl");
  await expect(stats).toHaveCount(3);
  await page.getByRole("button", { name: "Language" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Deutsch/ })
    .click();
  await expect(page.getByRole("alert")).toHaveText("Archive offline");
  await expect(stats).toHaveCount(2);
  await expect(page.locator(".page-head")).toContainText(
    "2 von 3 Skalierungseinheiten auf dieser Seite",
  );
  expect(calls).toEqual(["en", "en", "en", "de", "de", "de"]);
});

test("a direct investigation opens its first Fleet at the time of navigation", async ({ page }) => {
  const reads = await liveClockArchive(page);
  const params = new URLSearchParams({
    revision: primary.revision,
    namespace: "1".repeat(64),
    database: "2".repeat(64),
    around: initial,
  });
  await page.goto(demo + "/archives/primary/investigate/incident?" + params);
  const fleet = page.locator("nav.crumb").getByRole("link", { name: "Fleet", exact: true });
  await expect(fleet).toBeVisible();
  expect(reads).toHaveLength(0);
  await page.clock.setFixedTime(new Date(later));
  await fleet.click();
  await expect(page.getByRole("link", { name: "Checkout", exact: true })).toBeVisible();
  expect(reads.map((request) => request.as_of)).toEqual([later]);
});

test("back navigation restores filters and a cursor only under the exact fleet cutoff", async ({
  page,
}) => {
  const reads = await liveClockArchive(page);
  await page.goto(demo + "/archives/primary");
  const checkout = page.getByRole("link", { name: "Checkout", exact: true });
  await expect(checkout).toBeVisible();
  expect(reads).toHaveLength(1);
  await expect(page.getByText("Synthetic technical detail")).toBeHidden();
  await expect(page.getByText("Data details", { exact: true })).toHaveCount(0);

  await page.clock.setFixedTime(new Date(later));
  await page.getByRole("button", { name: "Needs attention" }).click();
  await page.getByRole("button", { name: "Sort resources" }).click();
  await page.getByRole("option", { name: /Database name/ }).click();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
  const search = page.getByRole("textbox", { name: "Filter databases, aliases, pools…" });
  await search.fill("Checkout");
  await checkout.click();
  await expect(page.getByRole("navigation", { name: "Database views" })).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("Checkout");
  await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
  expect(reads).toHaveLength(4);
  expect(reads.every((input) => input.as_of === initial)).toBe(true);
  expect(reads[3]).toMatchObject({
    filter: { attention_only: true },
    sort: "resource",
    after: { selection_key: "b".repeat(64) },
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("button", { name: "Next page" })).toBeEnabled();
  expect(reads[4]).toMatchObject({ as_of: later, after: null, sort: "resource" });
});

test("a failed refresh cannot become a successful back-navigation cache hit", async ({ page }) => {
  const reads = await liveClockArchive(page);
  await page.goto(demo + "/archives/primary");
  const checkout = page.getByRole("link", { name: "Checkout", exact: true });
  await expect(checkout).toBeVisible();
  await page.route(
    "**/api/archive/fleet",
    (route) => route.fulfill({ status: 503, body: "Archive temporarily unavailable" }),
    { times: 1 },
  );
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await refresh.click();
  await expect(page.getByRole("alert")).toContainText("Archive temporarily unavailable");
  await expect(checkout).toHaveCount(0);
  await refresh.click();
  await expect(checkout).toBeVisible();
  expect(reads).toHaveLength(2);
  await page.clock.setFixedTime(new Date(later));
  await page.getByRole("button", { name: "Live off" }).click();
  await expect.poll(() => reads.length).toBe(3);
  expect(reads[2].as_of).toBe(later);
  await page.getByRole("button", { name: "Live · 15s" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("session-expired")));
  await expect.poll(() => reads.length).toBe(4);
});

test("Live keeps resource readings during the next request and retires them on an empty response", async ({
  page,
}) => {
  const reads = await liveClockArchive(page, true);
  const hold = Promise.withResolvers<void>();
  const samples: string[] = [];
  await page.route("**/api/archive/overview", async (route) => {
    const { request } = route.request().postDataJSON();
    samples.push(request.as_of);
    if (samples.length === 2) await hold.promise;
    const data =
      samples.length === 3
        ? []
        : [
            {
              ...request.rows[0],
              at: request.as_of,
              telemetry: {
                cpu_pct: samples.length === 1 ? 36 : 57,
                memory_pct: 12,
                data_io_pct: null,
                workers_pct: 3,
              },
            },
          ];
    return route.fulfill({ json: { published_view: "overview", data } });
  });
  const first = page.locator(".fleet-meters[title]").first();
  const live = page.locator(".live-pill");
  await page.goto(demo + "/archives/primary");
  await expect(first).toContainText("36%");
  await expect(first).toHaveAttribute("title", /Sampled/);
  await expect(first).not.toContainText("Sampled");
  const height = await first.evaluate((el) => el.closest("tr")!.offsetHeight);
  try {
    await page.clock.setFixedTime(new Date(later));
    await live.click();
    await expect.poll(() => samples).toEqual([initial, later]);
    await expect(first).toContainText("36%");
    expect(await first.evaluate((el) => el.closest("tr")!.offsetHeight)).toBe(height);
  } finally {
    hold.resolve();
  }
  await expect(first).toContainText("57%");
  await live.click();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(() => samples.length).toBe(3);
  await expect(first).toHaveCount(0);
  expect(reads).toHaveLength(3);
});
