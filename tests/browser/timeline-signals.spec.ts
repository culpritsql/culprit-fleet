import { expect, test, type Page } from "@playwright/test";
import { view } from "../../demo/estate";
import type { PublishedChange } from "../../src/ui/publishedPages";
import { demo, openInvestigation, projectedArchive } from "./projectedArchive";

const at = (seconds: number) =>
  new Date(Date.parse("2026-10-11T12:00:00Z") + seconds * 1000).toISOString();
const bounds = { from: at(0), until: at(600), asof: at(720) };

async function open(page: Page, section: string) {
  await openInvestigation(page, section, bounds);
}

async function projectedTimeline(page: Page, changes: PublishedChange[]) {
  const archive = await projectedArchive(page, { changes });
  await archive.open("timeline", bounds);
  return archive.reads;
}

async function signals(page: Page, kind: "active" | "deadlocks" | "delayed") {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/archive/window", async (route) => {
    const { purpose } = route.request().postDataJSON();
    if (purpose !== "timeline" && purpose !== "resources") return route.continue();
    if (kind === "delayed") await gate;
    const { telemetry } = await (await route.fetch()).json();
    const samples = [-1, 60, 120, 180, 240, 600].map((second, index) => ({
      ...telemetry.resources[0].samples[0],
      at: at(second),
      cpu_pct: [99, 0.3, null, 0.5, 0.04, 100][index],
      data_io_pct: null,
      memory_pct: null,
      workers_pct: null,
      log_write_pct: null,
    }));
    const wait = {
      ...telemetry.wait_intervals[0],
      from: at(120),
      until: at(180),
      read_complete: true,
      waits: [
        { category: "IO", wait_type: null, wait_ms: 10, signal_wait_ms: 0, waiting_tasks: 1 },
        { category: "Lock", wait_type: null, wait_ms: 20, signal_wait_ms: 0, waiting_tasks: 1 },
      ],
    };
    const deadlocks =
      kind === "active" || kind === "deadlocks"
        ? [{ at: at(150), processes: 2, victims: 1, resources: 2 }]
        : [];
    await route.fulfill({
      json: {
        published_view: "signals",
        data: {
          coverage: [
            {
              source: "deadlocks",
              first: at(0),
              last: at(599),
              complete: true,
              rows: deadlocks.length,
              captures: 6,
            },
          ],
          deadlocks,
          partial: false,
          telemetry: {
            resources: kind === "deadlocks" ? [] : [{ ...telemetry.resources[0], samples }],
            wait_intervals:
              kind === "active" ? [wait, { ...wait, from: at(-60), until: at(60) }] : [],
            deadlocks: [],
            replication: [],
            activity: [],
          },
        },
      },
    });
  });
  return release;
}

test("resources show only measured values in the selected window, without inventing event coverage", async ({
  page,
}) => {
  await signals(page, "active");
  await open(page, "resources");
  const cards = page.locator(".resource-chart-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.locator("strong")).toHaveText("0.04%");
  await expect(cards).toContainText("Peak 0.5%");
  await expect(cards.locator("svg circle")).toHaveCount(1);
  await expect(page.getByText("Total wait 30 ms")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recorded deadlocks" })).toBeVisible();
  await expect(page.locator(".corr-strip")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/No incidents or DDL|No recorded incidents/);
});

test("published events alone are useful without CPU samples", async ({ page }) => {
  await signals(page, "deadlocks");
  await open(page, "resources");
  await expect(page.getByRole("heading", { name: "Recorded deadlocks" })).toBeVisible();
  await expect(page.getByText(/No resource samples|No values reported/)).toHaveCount(0);
});

test("batch counts are distinct from deadlocks, and nothing reads as zero while loading", async ({
  page,
}) => {
  const release = await signals(page, "delayed");
  try {
    await open(page, "timeline");
    await expect(page.getByRole("status")).toContainText("Timeline");
    await expect(page.locator(".corr-strip, .publication-coverage")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.locator(".publication-coverage tbody tr td").nth(1)).toHaveText("6");
  await expect(page.locator(".publication-coverage tbody tr td").nth(2)).toHaveText("0");
  await expect(page.locator(".corr-track-events")).toHaveCount(0);
  await expect(page.getByText(/No incidents or DDL|No recorded incidents/)).toHaveCount(0);
});

test("correlation aligns normalized events and real sample clocks, without inventing a value in a gap", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  await signals(page, "active");
  await open(page, "timeline");
  const strip = page.getByRole("region", { name: "Synchronized window telemetry" });
  await expect(strip).toBeVisible();
  await expect(strip).toContainText("0 – 1%");
  await expect(strip).toContainText("Peak 30ms");
  await expect(strip.locator(".corr-bar-col")).toHaveCount(1);
  const event = strip.getByRole("link", { name: /Deadlock/ });
  await expect(event).toHaveAttribute("style", /left: 25%/);
  const track = strip.locator(".corr-track-curves");
  const box = (await track.boundingBox())!;
  await track.hover({ position: { x: box.width * 0.9, y: 30 } });
  await expect(strip.locator(".corr-floating-tooltip")).toBeVisible();
  await expect(strip.locator(".corr-floating-tooltip")).not.toContainText(/CPU|MEM|I\/O/);
  await track.hover({ position: { x: box.width * 0.1, y: 30 } });
  await expect(strip.locator(".corr-floating-tooltip")).toContainText("CPU 0.3%");
  const zoom = new URL(
    (await strip.getByRole("link", { name: "Zoom 2×" }).getAttribute("href"))!,
    demo,
  );
  expect(zoom.searchParams.get("from")).toBe(at(150));
  expect(zoom.searchParams.get("until")).toBe(at(450));
  expect(zoom.searchParams.get("asof")).toBe(bounds.asof);
  await page.setViewportSize({ width: 320, height: 800 });
  await event.click();
  await expect(page).toHaveURL(/investigate\/resources/);
  await expect(page.getByRole("heading", { name: "Recorded deadlocks" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("asof")).toBe(bounds.asof);
});

test("the event rail distinguishes scan ranges, exact restarts and cloud episodes even without CPU samples", async ({
  page,
}) => {
  await projectedTimeline(page, [
    {
      id: "parallel",
      kind: "setting",
      source: "scans",
      action: "changed",
      minor: false,
      title: "Parallelism changed from 4 to 8",
      after: at(-60),
      at: at(120),
    },
    {
      id: "restart",
      kind: "restart",
      source: "database",
      minor: false,
      title: "Database restarted",
      at: at(300),
    },
    {
      id: "throttle",
      kind: "throttle",
      source: "cloud",
      minor: false,
      title: "CPU throttling",
      at: at(510),
      until: at(660),
    },
    {
      id: "stale",
      kind: "throttle",
      source: "cloud",
      minor: false,
      title: "Earlier episode",
      at: at(-120),
      until: at(0),
    },
    {
      id: "next",
      kind: "restart",
      source: "database",
      minor: false,
      title: "Next restart",
      at: at(600),
    },
    {
      id: "missing",
      kind: "not-compared",
      source: "scans",
      minor: false,
      title: "No prior scan",
      at: at(210),
    },
  ]);
  const strip = page.getByRole("region", { name: "Synchronized window telemetry" });
  const rail = strip.locator(".corr-track-events");
  await expect(rail.getByRole("button")).toHaveCount(3);
  await expect(rail.locator(".corr-event-duration")).toHaveCount(2);
  await expect(rail.locator(".is-estimate")).toHaveAttribute("style", /left: 0%; width: 20%/);
  await expect(rail.locator(".corr-event-duration.kind-throttle")).toHaveAttribute(
    "style",
    /left: 85%; width: 15%/,
  );
  const setting = rail.getByRole("button", { name: /Parallelism changed from 4 to 8/ });
  const between = /Between scans .*11:59:00 UTC.*12:02:00 UTC/;
  await expect(setting).toHaveAccessibleName(between);
  const details = strip.locator(".corr-event-list");
  await setting.click();
  await expect(details).toContainText(between);
  await rail.getByRole("button", { name: /Database restarted/ }).click();
  await expect(details).toContainText(/Database restarted.*12:05:00 UTC/);
  await expect(details).not.toContainText("Between scans");
  await rail.getByRole("button", { name: /CPU throttling/ }).click();
  await expect(details).toContainText(/12:08:30 UTC.*12:11:00 UTC/);
  await expect(details).not.toContainText("Between scans");
});

test("grouped schema changes reveal both scan intervals and zoom keeps the publication cutoff", async ({
  page,
}) => {
  const reads = await projectedTimeline(page, [
    {
      id: "orders-index",
      kind: "index",
      source: "scans",
      action: "created",
      minor: false,
      title: "Index IX_Orders was created",
      after: at(120),
      at: at(300),
    },
    {
      id: "orders-table",
      kind: "table",
      source: "scans",
      action: "changed",
      minor: false,
      title: "Table Orders changed",
      after: at(240),
      at: at(301),
    },
    {
      id: "restart",
      kind: "restart",
      source: "database",
      minor: false,
      title: "Database restarted",
      at: at(90),
    },
  ]);
  const strip = page.getByRole("region", { name: "Synchronized window telemetry" });
  const group = strip.getByRole("button", { name: /^Events \(2\)/ });
  await expect(group).toHaveAttribute("style", /left: 50%/);
  await expect(strip.getByRole("button", { name: /Database restarted/ })).toBeVisible();
  await group.focus();
  const preview = strip.locator(".corr-floating-tooltip");
  await expect(preview.getByRole("listitem")).toHaveCount(2);
  await group.press("Escape");
  await expect(preview).toHaveCount(0);
  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  const details = strip.locator(".corr-event-list");
  const items = details.getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "Index IX_Orders" })).toContainText(
    /Between scans .*12:02:00 UTC.*12:05:00 UTC/,
  );
  await expect(items.filter({ hasText: "Table Orders" })).toContainText(
    /Between scans .*12:04:00 UTC.*12:05:01 UTC/,
  );
  await details.getByRole("button", { name: "Close" }).click();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(details).toHaveCount(0);

  const requested = (range: typeof bounds) =>
    ["incident", "timeline", "answers"].map((purpose) => ({ purpose, ...range }));
  await expect.poll(() => reads).toEqual(expect.arrayContaining(requested(bounds)));
  await strip.getByRole("link", { name: "Zoom 2×" }).click();
  const zoomed = { from: at(150), until: at(450), asof: bounds.asof };
  await expect.poll(() => reads).toEqual(expect.arrayContaining(requested(zoomed)));
  await expect(strip.getByRole("button", { name: /Database restarted/ })).toHaveCount(0);
  await expect(group).toBeVisible();
  await expect(strip.locator(".is-estimate").first()).toHaveAttribute(
    "style",
    /left: 0%; width: 50%/,
  );
  await group.click();
  await expect(items.filter({ hasText: "Index IX_Orders" })).toContainText(
    /Between scans .*12:02:00 UTC.*12:05:00 UTC/,
  );
});

test("an incident marker preserves its exact revision, time span and publication cutoff", async ({
  page,
}) => {
  let revision = "";
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose !== "timeline") return route.continue();
    const report = await (await route.fetch()).json();
    report.incidents.incidents = [structuredClone(view.report.incidents[0])];
    const entry = report.incidents.incidents[0].entry;
    revision = entry.revision_id;
    entry.first_seen_at = at(300);
    entry.last_seen_at = at(303);
    await route.fulfill({ json: report });
  });
  await open(page, "timeline");
  const marker = page.locator(".corr-incident-span").first();
  await expect(marker).toHaveAttribute("style", /left: 50%; width: 0.5%/);
  const chart = page.locator(".corr-body");
  const layout = () =>
    chart.evaluate((node) => [node.offsetHeight, document.documentElement.scrollHeight]);
  const before = await layout();
  await marker.hover();
  const panel = page.locator(".corr-floating-tooltip");
  const link = panel.getByRole("link");
  await expect(link).toHaveAttribute("href", (await marker.getAttribute("href"))!);
  const plot = (await chart.boundingBox())!;
  const tip = (await panel.boundingBox())!;
  expect(await layout()).toEqual(before);
  expect(
    tip.y >= plot.y + plot.height || tip.y + tip.height <= plot.y,
    JSON.stringify({ tip, plot }),
  ).toBe(true);
  await expect(panel).toBeInViewport({ ratio: 1 });
  const target = (await link.boundingBox())!;
  await page.mouse.move(target.x + 5, target.y + 5, { steps: 20 });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/investigate\/incident/);
  const params = new URL(page.url()).searchParams;
  expect(params.get("incident")).toBe(revision);
  expect(params.get("asof")).toBe(bounds.asof);
});

test("an incomplete history cannot imply a clean window or a verified manifest", async ({
  page,
}) => {
  await page.route("**/api/archive/window", async (route) => {
    const report = await (await route.fetch()).json();
    report.incidents.discovery_complete = false;
    report.incidents.incidents = [];
    report.incidents.history.entries = [];
    report.published = [];
    report.telemetry.deadlocks = [];
    const original = report.originals[0];
    report.originals = [
      { ...original, native_clock: { kind: "interval", from: at(150), until: at(153) } },
      { ...original, native_clock: { kind: "interval", from: at(-90), until: at(-1) } },
      { ...original, native_clock: { kind: "unknown" } },
    ];
    await route.fulfill({ json: report });
  });
  await open(page, "timeline");
  await expect(page.locator(".timeline-empty")).toContainText("Some incidents may be missing");
  await expect(page.locator("body")).not.toContainText(/SHA-256 verified|No recorded incidents/);
  const bars = page.locator(".coverage-gantt-track i");
  await expect(bars).toHaveCount(1);
  await expect(bars.first()).toHaveAttribute("style", /left: 25%; width: 0.5%/);
});

async function captureActivity(page: Page, pending?: Promise<void>) {
  const activity = (when: number, active: number) => ({
    native_clock: { kind: "interval", from: at(when), until: at(when + 1) },
    active_sessions: active,
    blocked_sessions: 0,
    waiting_on_lock_sessions: 0,
    read_complete: true,
  });
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose !== "timeline") return route.fallback();
    await pending;
    return route.fulfill({
      json: {
        published_view: "signals",
        data: {
          coverage: [],
          deadlocks: [],
          partial: false,
          telemetry: {
            resources: [
              { samples: [{ at: at(300), cpu_pct: 0.3, memory_pct: 0.79, data_io_pct: 0 }] },
            ],
            activity: [activity(249, 0), activity(309, 1), activity(369, 0)],
            wait_intervals: [],
            replication: [],
            deadlocks: [],
          },
        },
      },
    });
  });
}

test("late measurements do not displace the incident or imply an observed zero", async ({ page }) => {
  const signals = Promise.withResolvers<void>();
  const totals = Promise.withResolvers<void>();
  const archive = await projectedArchive(page, {
    includeIncident: true,
    totals: {
      incomplete: false,
      intervals: [-7200, -3600].map((second) => ({
        from: at(second),
        until: at(second + 3600),
        runtime: { executions: 10, duration_ms: 500 },
        waits: [{ name: "Lock", class: "lock", ms: 14 }],
      })),
    },
    async beforeRead({ purpose }) {
      if (purpose === "query-totals") await totals.promise;
    },
  });
  await captureActivity(page, signals.promise);
  const title = page.locator(".episode-case h2").first();
  const top = () => title.evaluate((node) => node.getBoundingClientRect().top);
  const chart = page.locator(".corr-strip");
  try {
    await archive.open("incident", { ...bounds, from: at(-10_800) });
    await expect(title).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect(chart).toHaveAttribute("aria-busy", "true");
    await expect(chart.locator(".corr-label-main")).toHaveCount(0);
    await expect(page.locator(".situation-kpis")).toHaveAttribute("aria-hidden", "true");
    const initial = await top();
    totals.resolve();
    await expect(chart.locator(".corr-label-main")).toHaveCount(2);
    expect(await top()).toBeCloseTo(initial, 0);
    signals.resolve();
    await expect(chart).toHaveAttribute("aria-busy", "false");
    await expect(chart.locator(".corr-label-main")).toHaveCount(4);
    await expect(page.locator(".situation-kpis")).toContainText("0.3%");
    expect(await top()).toBeCloseTo(initial, 0);
  } finally {
    signals.resolve();
    totals.resolve();
  }
});

test("the floating readout aligns both sample clocks and follows the exact activity bar on a busy time axis", async ({
  page,
}) => {
  const archive = await projectedArchive(page, { incidentIndex: () => ({ incidents: [] }) });
  const day = { ...bounds, from: at(600 - 86_400) };
  await captureActivity(page);
  await archive.open("timeline", day);
  const strip = page.locator(".corr-strip");
  const bar = strip.locator(".corr-sessions [data-sample-ratio]");
  const panel = strip.locator(".corr-floating-tooltip");
  const rows = panel.locator(".corr-tooltip-metrics");
  await expect(bar).toHaveCount(1);

  for (const width of [1320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.mouse.move(0, 0);
    await strip.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    const layout = () =>
      strip.evaluate((node) => [
        node.offsetHeight,
        document.documentElement.scrollHeight,
        document.documentElement.scrollWidth,
      ]);
    const before = await layout();
    // At this zoom, the left edge of the bar is closer to an idle sample.
    await bar.hover({ position: { x: 0.75, y: 5 } });
    await expect(panel).toBeInViewport({ ratio: 1 });
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("12:05:00");
    await expect(rows.first().locator("span")).toHaveText(["CPU 0.3%", "MEM 0.79%", "I/O 0%"]);
    await expect(rows.last()).toContainText("12:05:09");
    await expect(rows.last().locator("span")).toHaveText(["Active 1", "Blocked 0"]);
    await expect(rows.first().locator("time .lucide-cpu")).toBeVisible();
    await expect(rows.last().locator("time .lucide-users")).toBeVisible();
    const columns = await rows.evaluateAll((items) =>
      items.map((item) =>
        Array.from(item.children)
          .slice(0, 3)
          .map((child) => child.getBoundingClientRect().left),
      ),
    );
    expect(columns[0]).toEqual(columns[1]);
    expect(await layout()).toEqual(before);
    expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.mouse.move(0, 0);
    await expect(panel).toHaveCount(0);
  }
  expect(archive.reads.filter((r) => r.purpose === "incident")).toHaveLength(1);
});

test("a day of telemetry can retry independently while an incident remains accessible", async ({
  page,
}) => {
  const day = { ...bounds, from: at(600 - 86_400) };
  const entry = structuredClone(view.report.incidents[0]);
  entry.entry.first_seen_at = at(300);
  entry.entry.last_seen_at = at(303);
  const archive = await projectedArchive(page, { incidentIndex: () => ({ incidents: [entry] }) });
  let attempts = 0;
  await page.route("**/api/archive/window", async (route) => {
    const { purpose, request } = route.request().postDataJSON();
    if (purpose !== "timeline") return route.fallback();
    expect(request.window).toMatchObject({ from: day.from, until: day.until });
    expect(request.as_of).toBe(day.asof);
    if (++attempts === 1) return route.fulfill({ status: 503, body: "Temporary failure" });
    return route.fulfill({
      json: {
        published_view: "signals",
        data: {
          coverage: [],
          deadlocks: [],
          partial: false,
          telemetry: {
            resources: [
              {
                samples: Array.from({ length: 5760 }, (_, i) => ({
                  at: at(600 - 86_400 + 15 * i),
                  cpu_pct: i % 7,
                  memory_pct: 1,
                  data_io_pct: null,
                })),
              },
            ],
            wait_intervals: [],
            deadlocks: [],
            replication: [],
            activity: [
              {
                native_clock: { kind: "interval", from: at(300), until: at(301) },
                active_sessions: 2,
                blocked_sessions: 0,
                waiting_on_lock_sessions: 0,
                read_complete: true,
              },
            ],
          },
        },
      },
    });
  });
  await archive.open("timeline", day);
  const strip = page.locator(".corr-strip");
  const marker = strip.locator(".corr-incident-span").first();
  await expect(marker).toBeVisible();
  const failure = page.getByRole("alert").filter({ hasText: "Telemetry correlation" });
  await failure.getByRole("button", { name: "Retry" }).click();
  await expect(strip.locator(".corr-track-curves .series-cpu")).toBeVisible();
  await expect(strip.locator(".corr-sessions")).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(marker).toBeVisible();
  await marker.focus();
  const preview = strip.locator(".corr-floating-tooltip");
  await expect(preview.getByRole("link")).toHaveAttribute(
    "href",
    (await marker.getAttribute("href"))!,
  );
  await expect(preview).toContainText("CPU");
  await marker.press("Escape");
  await expect(preview).toHaveCount(0);
  expect(archive.reads.filter((r) => r.purpose === "incident")).toHaveLength(1);
  expect(attempts).toBe(2);
});
