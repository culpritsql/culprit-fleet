import { expect, test } from "@playwright/test";
import { projectedArchive } from "./projectedArchive";

const at = (hours: number) =>
  new Date(Date.parse("2026-10-11T09:00:00Z") + hours * 3_600_000).toISOString();
const bounds = { from: at(0), until: at(1), asof: at(4) };
const native = (hour: number) => at(hour).replace(".000Z", ".0000000Z");
const interval = (hour: number) => ({
  from: native(hour),
  until: native(hour + 1),
  runtime: { executions: 136284, duration_ms: 58140 },
  waits: [{ name: "Lock", class: "lock" as const, ms: 40440 }],
});

test("one complete Query Store hour has totals, no artificial trend and a cached wait drilldown", async ({
  page,
}) => {
  const archive = await projectedArchive(page, {
    totals: { intervals: [interval(0)], incomplete: false },
  });
  await archive.open("timeline", bounds);
  const totals = page.locator(".interval-totals");
  await expect(totals).toHaveCount(1);
  await expect(totals).toContainText("136,284");
  await expect(totals).toContainText("58s");
  await expect(totals).toContainText("40s");
  await expect(page.locator(".corr-track-bars")).toHaveCount(0);
  await totals.getByRole("link", { name: "Wait class breakdown" }).click();
  await expect(page.getByRole("heading", { name: "Wait class breakdown" })).toBeVisible();
  expect(archive.reads.filter((r) => r.purpose === "query-totals")).toHaveLength(1);
  expect(archive.reads.some((r) => r.purpose === "verified")).toBe(false);
});

test("several hours show their individual intervals without filling the missing hour", async ({
  page,
}) => {
  const archive = await projectedArchive(page, {
    totals: {
      intervals: [interval(0), { ...interval(2), waits: null }],
      incomplete: true,
    },
  });
  await archive.open("timeline", { ...bounds, until: at(3) });
  await expect(page.locator(".query-store-coverage")).toContainText(
    "Some measurements are missing",
  );
  await expect(page.locator(".interval-totals")).toHaveCount(0);
  const bars = page.locator(".corr-bar-col");
  await expect(bars).toHaveCount(3);
  const positions = await bars.evaluateAll((nodes) =>
    nodes.map((node) => {
      const parent = node.parentElement!.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return Math.round(((rect.left - parent.left) / parent.width) * 3);
    }),
  );
  expect(positions.sort()).toEqual([0, 0, 2]);
});

test("a short range offers the latest full hour without including it in the current window", async ({
  page,
}) => {
  const archive = await projectedArchive(page, {
    totals: {
      intervals: [],
      incomplete: false,
      latest_interval: { from: native(0), until: native(1) },
    },
  });
  await archive.open("resources", { from: at(2), until: at(2.25), asof: at(3) });
  const link = page.getByRole("link", { name: /Show latest interval/ });
  await expect(link).toBeVisible();
  await expect(page.locator(".corr-track-bars, .interval-totals")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Wait class breakdown" })).toHaveCount(0);
  await link.click();
  await expect
    .poll(() =>
      archive.reads.some(
        (r) =>
          r.purpose === "query-totals" &&
          Date.parse(r.from) === Date.parse(at(0)) &&
          Date.parse(r.until) === Date.parse(at(1)),
      ),
    )
    .toBe(true);
});
