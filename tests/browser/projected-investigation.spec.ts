import { expect, test, type Page } from "@playwright/test";
import { around } from "../../demo/estate";
import { projectedArchive, type Read } from "./projectedArchive";

const start = "2026-10-11T12:45:00.000Z";
const later = "2026-10-11T13:15:00.000Z";
const sections = ["Triage", "Workload", "Resources & waits", "Schema & advisors", "Timeline & coverage"];
const purposes = ["answers", "incident", "timeline", "query-totals"];

function requestsUntil(until: string, minutes: number): Read[] {
  const from = new Date(Date.parse(until) - minutes * 60_000).toISOString();
  return purposes.map((purpose) => ({ purpose, from, until, asof: until }));
}

test("Triage streams findings and chart data while incidents are pending at the same cutoff", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(start));
  const pending = Promise.withResolvers<void>();
  const archive = await projectedArchive(page, {
    async beforeRead({ purpose }) {
      if (purpose === "incident") await pending.promise;
    },
  });
  const panels = page.locator(".triage-overview");
  const tabs = page.locator("nav.tabs a");
  try {
    await archive.open("incident", { last: "15m" });
    await expect(tabs).toHaveText(sections);
    await expect(page.locator(".advisor-panel")).toBeVisible();
    await expect(page.locator(".crumb-db")).toContainText("Checkout");
    await expect.poll(() => archive.reads.length).toBe(purposes.length);
    expect(archive.reads).toEqual(expect.arrayContaining(requestsUntil(start, 15)));
    await expect(panels).toHaveCount(0);
  } finally {
    pending.resolve();
  }
  await expect(panels).toContainText("No recorded incidents");
  await tabs.getByText("Resources & waits").click();
  await expect(page.locator("nav.tabs a[aria-current=page]")).toHaveText("Resources & waits");
  await tabs.getByText("Timeline & coverage").click();
  await expect(page.locator(".timeline-coverage-stack")).toBeVisible();
  await tabs.getByText("Triage").click();
  await expect(panels).toBeVisible();
  expect(archive.reads.map(read => read.purpose).sort()).toEqual([...purposes, "operations"].sort());
});

async function holdTriage(page: Page) {
  await page.clock.install({ time: new Date(Date.parse(start) - 60_000) });
  await page.clock.pauseAt(new Date(start));
  const incident = Promise.withResolvers<void>();
  const answers = Promise.withResolvers<void>();
  const archive = await projectedArchive(page, {
    async beforeRead({ purpose }) {
      if (purpose === "incident") await incident.promise;
      if (purpose === "answers") await answers.promise;
    },
  });
  const requests = () => archive.reads.map((read) => read.purpose).sort();
  const release = () => {
    incident.resolve();
    answers.resolve();
  };
  await archive.open("incident", { last: "6h" });
  await expect.poll(requests).toEqual(["answers", "incident"]);
  return { archive, requests, incident, release };
}

for (const trigger of ["incident", "deadline"] as const) {
  test(`Triage prioritizes incidents and findings, then starts charts on ${trigger}`, async ({ page }) => {
    const { archive, requests, incident, release } = await holdTriage(page);
    try {
      await page.clock.fastForward(500);
      expect(requests()).toEqual(["answers", "incident"]);
      if (trigger === "incident") incident.resolve();
      else await page.clock.fastForward(500);
      await expect.poll(requests).toEqual([...purposes].sort());
      expect(archive.reads).toEqual(expect.arrayContaining(requestsUntil(start, 360)));
    } finally {
      release();
    }
    await expect(page.locator(".triage-overview")).toBeVisible();
    await expect(page.locator(".advisor-panel")).toBeVisible();
    expect(archive.reads).toHaveLength(purposes.length);
  });
}

test("leaving Triage frees Resources immediately and cancels deferred reads", async ({ page }) => {
  const { requests, release } = await holdTriage(page);
  const expected = ["answers", "incident", "operations", "query-totals", "resources"];
  try {
    await page.getByRole("link", { name: "Resources & waits" }).click();
    await expect.poll(requests).toEqual(expected);
  } finally {
    release();
  }
  await page.clock.fastForward(2_000);
  expect(requests()).toEqual(expected);
});

test("Last 15m moves on refresh and reload, a fixed investigation stays pinned", async ({ page }) => {
  await page.clock.setFixedTime(new Date(start));
  const archive = await projectedArchive(page);
  await archive.open("incident", { last: "15m" });
  const clock = page.locator(".range-summary-text");
  await expect(clock).toHaveText("Last 15m");
  await expect(page.locator(".triage-overview time")).toHaveAttribute("datetime", start);
  await page.clock.setFixedTime(new Date(later));
  await page.locator(".range-refresh").click();
  await expect(page.locator(".triage-overview time")).toHaveAttribute("datetime", later);
  await expect
    .poll(() => archive.reads.slice(purposes.length))
    .toEqual(expect.arrayContaining(requestsUntil(later, 15)));
  expect(archive.reads).toHaveLength(2 * purposes.length);
  await page.clock.setFixedTime(new Date("2026-10-11T14:00:00Z"));
  await page.reload();
  await expect(page.locator(".triage-overview time")).toHaveAttribute(
    "datetime",
    "2026-10-11T14:00:00.000Z",
  );
  await expect
    .poll(() => archive.reads.slice(2 * purposes.length))
    .toEqual(expect.arrayContaining(requestsUntil("2026-10-11T14:00:00.000Z", 15)));
  await clock.click();
  await page.getByRole("button", { name: "Last 24h" }).click();
  await expect(clock).toHaveText("Last 24h");
  await expect
    .poll(() => archive.reads.slice(3 * purposes.length))
    .toEqual(expect.arrayContaining(requestsUntil("2026-10-11T14:00:00.000Z", 1440)));
  const { from, until, asof } = requestsUntil(start, 60)[0];
  await archive.open("incident", { from, until, asof });
  await expect(page.locator(".triage-overview time")).toHaveAttribute("datetime", start);
  await page.clock.setFixedTime(new Date("2026-10-11T15:00:00Z"));
  await page.locator(".range-refresh").click();
  await expect
    .poll(() => archive.reads.slice(5 * purposes.length))
    .toEqual(expect.arrayContaining(requestsUntil(start, 60)));
  expect(archive.reads).toHaveLength(6 * purposes.length);
});

test("Live changes all timeline layers together, including the zoom cutoff", async ({ page }) => {
  await page.clock.setFixedTime(new Date(start));
  const pending = Promise.withResolvers<void>();
  const archive = await projectedArchive(page, {
    changes: [
      {
        id: "original",
        at: "2026-10-11T12:40:00Z",
        title: "First restart",
        kind: "restart",
        source: "database",
        minor: false,
      },
      {
        id: "next",
        at: "2026-10-11T13:10:00Z",
        title: "Second restart",
        kind: "restart",
        source: "database",
        minor: false,
      },
    ],
    async beforeRead({ purpose, asof }) {
      if (purpose === "incident" && asof === later) await pending.promise;
    },
  });
  const firstMarker = page.getByRole("button", { name: /First restart/ });
  const nextMarker = page.getByRole("button", { name: /Second restart/ });
  const stamp = page.locator(".triage-overview time");
  const zoom = page.getByRole("link", { name: "Zoom 2×" });
  const zoomCutoff = async () =>
    new URL((await zoom.getAttribute("href"))!, page.url()).searchParams.get("asof");
  await archive.open("incident", { last: "15m" });
  await expect(firstMarker).toBeVisible();
  await expect(stamp).toHaveAttribute("datetime", start);
  expect(await zoomCutoff()).toBe(start);
  try {
    await page.clock.setFixedTime(new Date(later));
    const completed = page.waitForResponse(
      (response) =>
        response.url().endsWith("/window") && response.request().postDataJSON().purpose === "answers",
    );
    await page.locator(".live-pill").click();
    await (await completed).finished();
    await expect
      .poll(() => archive.reads.slice(purposes.length))
      .toEqual(expect.arrayContaining(requestsUntil(later, 15)));
    await expect(stamp).toHaveAttribute("datetime", start);
    expect(await zoomCutoff()).toBe(start);
    await expect(firstMarker).toBeVisible();
    await expect(nextMarker).toHaveCount(0);
  } finally {
    pending.resolve();
  }
  await expect(stamp).toHaveAttribute("datetime", later);
  await expect(nextMarker).toBeVisible();
  await expect(firstMarker).toHaveCount(0);
  expect(await zoomCutoff()).toBe(later);
  await page.locator(".live-pill").click();
  expect(archive.reads).toHaveLength(2 * purposes.length);
});

test("ranges over a day load the full incident index instead of a signals-only timeline", async ({
  page,
}) => {
  const until = new Date(Date.parse(around) + 60_000).toISOString();
  const from = new Date(Date.parse(until) - 25 * 3_600_000).toISOString();
  const archive = await projectedArchive(page);
  await archive.open("incident", { from, until, asof: until });
  await expect(
    page.getByRole("heading", { name: "Checkout requests waited on an open transaction" }),
  ).toBeVisible();
  expect(archive.reads).toEqual(
    expect.arrayContaining(
      ["verified", "answers"].map((purpose) => ({ purpose, from, until, asof: until })),
    ),
  );
  await page.locator("nav.tabs a").getByText("Timeline & coverage").click();
  await expect(page.locator(".timeline-coverage-stack")).toBeVisible();
  expect(archive.reads).toHaveLength(2);
});
