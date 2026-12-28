import { expect, test, type Page } from "@playwright/test";
import { resource, rows, view } from "../../demo/estate";
import { demo, demoReference, projectedArchive } from "./projectedArchive";

const now = "2026-10-11T12:45:00.000Z";
const earlier = "2026-10-11T12:35:00.000Z";
const next = "2026-10-11T13:00:00.000Z";
const peer = { name: "peer", revision: "c".repeat(64) };
const quiet = { active: 0, uncertain: 0, complete: true };

// Latest diagnosis and episode state are deliberately different. The newest
// diagnosis evaluated an unrelated check and the last sample is ten minutes old.
async function directory(page: Page, regional = false) {
  await page.clock.setFixedTime(new Date(now));
  const { reference } = await projectedArchive(page);
  if (regional) {
    const sample = await demoReference(page);
    const session = await (await page.request.get(demo + "/api/session")).json();
    const access = session.access.archives[sample.name];
    session.access.archives = { [reference.name]: access, [peer.name]: access };
    await page.route("**/api/session", (route) => route.fulfill({ json: session }));
    await page.route("**/api/archive/connections", (route) =>
      route.fulfill({
        json: [reference, peer].map((item) => ({ reference: item, projected: true })),
      }),
    );
  }
  const state = {
    episodes: { ...quiet, active: 1 },
    offline: false,
    missing: false,
    waiting: undefined as Promise<void> | undefined,
    reads: [] as string[],
    peerReads: 0,
  };
  await page.route("**/api/archive/fleet", async (route) => {
    const { connection, request } = route.request().postDataJSON();
    expect(request.filter.attention_only).toBe(false);
    const primary = connection.name === reference.name;
    if (primary && state.offline) return route.fulfill({ status: 503, body: "Archive offline" });
    const row = {
      ...rows[0],
      database_name: primary ? "Checkout" : "Replica",
      resource_id: (primary ? "d" : "e").repeat(64),
      selector: resource,
      latest_observed_until: earlier,
      latest_collected_until: earlier,
      freshness: "observed",
      needs_attention: false,
      input_read_complete: true,
      active_incidents: 0,
      uncertain_incidents: 0,
      recent_regressions: 0,
      high_findings: 0,
      shared_group: null,
      output_coverage: {
        incidents: { state: "evaluated" },
        findings: { state: "evaluated" },
        changes: { state: "evaluated" },
      },
      left_out: null,
      telemetry: undefined,
    };
    await route.fulfill({
      json: {
        request,
        rows: [row],
        gaps: [],
        next: null,
        collector_targets: [],
        discovery_complete: true,
        summary: {
          evaluated_resources: 1,
          active_incidents: 0,
          attention_resources: 0,
          regression_resources: 0,
          high_finding_resources: 0,
          stale_or_partial_resources: 0,
        },
      },
    });
  });
  await page.route("**/api/archive/overview", async (route) => {
    const { connection, request } = route.request().postDataJSON();
    state.reads.push(request.as_of);
    const primary = connection.name === reference.name;
    if (!primary) {
      state.peerReads++;
      await state.waiting;
    }
    if (primary && state.missing) return route.fulfill({ status: 503, body: "Overview offline" });
    await route.fulfill({
      json: {
        published_view: "overview",
        data: [{ ...request.rows[0], episodes: primary ? state.episodes : quiet }],
      },
    });
  });
  await page.goto(demo + (regional ? "/regions" : "/archives/" + reference.name));
  return state;
}

test("a stale sample cannot move projected triage behind the active episode cutoff", async ({
  page,
}) => {
  const state = await directory(page);
  const active = page.locator(".fleet-count").first();
  await expect(active).toHaveText("1");
  await page.getByRole("button", { name: "Needs attention" }).click();
  await expect(active).toHaveText("1");
  await page.route("**/api/archive/window", async (route) => {
    const { purpose, request } = route.request().postDataJSON();
    if (purpose !== "incident-index") return route.fallback();
    expect(request.window).toEqual({ from: "2026-10-11T11:45:00.000Z", until: now });
    expect(request.as_of).toBe(now);
    const incident = structuredClone(view.report.incidents[0]);
    Object.assign(incident.entry, {
      lifecycle: "active",
      first_seen_at: "2026-10-11T10:00:00Z",
      last_seen_at: "2026-10-11T10:15:00Z",
      recorded_at: "2026-10-11T10:16:00Z",
    });
    return route.fulfill({
      json: {
        published_view: "incidents",
        data: {
          database: resource.database,
          ...request.window,
          recorded_before: request.as_of,
          discovery_complete: true,
          incidents: [incident],
        },
      },
    });
  });
  const link = page.getByRole("link", { name: "Checkout", exact: true });
  const href = new URL((await link.getAttribute("href"))!, page.url());
  expect(href.searchParams.get("around")).toBe(earlier);
  await link.click();
  await expect(page.locator("article.case")).toBeVisible();
  await expect(page.locator(".situation-banner")).toHaveClass(/situation-stale/);
  await expect(page.locator("article.case")).toContainText("Open before this window");
  await expect(page.locator("article.case")).toContainText("Last seen");
  expect(state.reads).toEqual([now]);
});

test("attention retains incomplete and uncertain decisions until a complete resolution", async ({
  page,
}) => {
  const state = await directory(page);
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  const count = page.locator(".fleet-count").first();
  await expect(count).toHaveText("1");
  await page.getByRole("button", { name: "Needs attention" }).click();
  state.episodes = { ...quiet, complete: false };
  await refresh.click();
  await expect(count).toHaveText("—");
  await expect(page.locator(".fleet-visible")).toContainText("Some checks unavailable");
  state.episodes = { ...quiet, active: 1, uncertain: 2, complete: false };
  await refresh.click();
  await expect(count).toContainText("1");
  await expect(count).toContainText("Incidents with uncertain status");
  state.missing = true;
  await refresh.click();
  await expect(count).toHaveText("—");
  state.missing = false;
  state.episodes = quiet;
  await refresh.click();
  await expect(page.locator(".fleet-table tbody tr")).toHaveCount(0);
  await page.getByRole("button", { name: "All resources", exact: true }).click();
  await expect(count).toHaveText("0");
  expect(state.reads).toHaveLength(5);
});

test("regional Live publishes one coherent replacement without unmounting triage", async ({
  page,
}) => {
  const state = await directory(page, true);
  const totals = page.locator(".region-summary dd");
  const primary = page.locator("article.region-card").filter({ hasText: "timeline-region" });
  const clock = page.locator(".regional-fleet .page-head time");
  const filter = page.getByRole("textbox", { name: "Filter global triage" });
  await expect(totals).toHaveText(["2", "1", "0", "0", "0"]);
  await filter.fill("Checkout");
  const pending = Promise.withResolvers<void>();
  state.waiting = pending.promise;
  state.episodes = quiet;
  try {
    await page.clock.setFixedTime(new Date(next));
    // Trigger a real Live generation without moving focus out of the filter.
    await page.locator(".live-pill").evaluate((element) => (element as HTMLButtonElement).click());
    await expect.poll(() => state.reads).toEqual([now, now, next, next]);
    await expect(primary).toHaveAttribute("aria-busy", "true");
    await expect(primary.locator("dd")).toHaveText(["1", "1", "1", "0"]);
    await expect(clock).toHaveAttribute("datetime", now);
    await expect(totals).toHaveText(["2", "1", "0", "0", "0"]);
    await expect(filter).toBeFocused();
    await expect(page.locator(".triage-feed")).toContainText("Checkout");
  } finally {
    pending.resolve();
  }
  await expect(clock).toHaveAttribute("datetime", next);
  await expect(totals).toHaveText(["2", "0", "0", "0", "0"]);
  await expect(primary.locator("dd")).toHaveText(["1", "0", "0", "0"]);
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("Checkout");
  await expect(page.locator(".triage-feed")).toHaveCount(0);
  await page.locator(".live-pill").click();
  state.offline = true;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(primary.getByRole("alert")).toHaveText("Archive offline");
  await expect(totals).toHaveText(["1", "—", "—", "—", "—"]);
});

test("leaving a regional refresh cancels the unfinished archive and reopens it on return", async ({
  page,
}) => {
  const state = await directory(page, true);
  const totals = page.locator(".region-summary dd");
  await expect(totals).toHaveText(["2", "1", "0", "0", "0"]);
  const waiting = Promise.withResolvers<void>();
  state.waiting = waiting.promise;
  state.episodes = quiet;
  await page.clock.setFixedTime(new Date(next));
  const aborted = page.waitForEvent("requestfailed", {
    predicate: (request) =>
      request.url().endsWith("/api/archive/overview") &&
      request.postDataJSON().connection.name === peer.name,
  });
  try {
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect.poll(() => state.peerReads).toBe(2);
    const primary = page.locator("article.region-card").filter({ hasText: "timeline-region" });
    await primary.getByRole("link", { name: "Open fleet" }).click();
    await expect(page.locator(".fleet-count").first()).toHaveText("0");
  } finally {
    waiting.resolve();
  }
  await aborted;
  await page.goBack();
  await expect(totals).toHaveText(["2", "0", "0", "0", "0"]);
  expect(state.peerReads).toBe(3);
});
