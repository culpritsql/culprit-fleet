import { expect, test, type Page } from "@playwright/test";
import type { WarehouseFleetReport } from "../../vendor/culprit/app/src/gen/WarehouseFleetReport";

const assessed = {
  incidents: { state: "evaluated" },
  findings: { state: "evaluated" },
  changes: { state: "evaluated" },
} as const;

async function syntheticFleet(page: Page, variant: "empty" | "quiet" | "mixed") {
  await page.route("**/api/archive/fleet", async (route) => {
    const response = await route.fetch();
    const report: WarehouseFleetReport = await response.json();
    const readings = [0.07, 0, null, 78.9, 3.2];
    report.rows = report.rows.slice(0, 5).map((row, i) => ({
      ...row,
      engine: "mssql",
      database_name: "services-" + (i + 1) + "-west-db",
      environment: null,
      connection_alias: "services-" + (i + 1),
      shared_group: null,
      active_incidents: 0,
      uncertain_incidents: 0,
      recent_regressions: 0,
      high_findings: 0,
      latest_collected_until: "2026-10-11T12:12:4" + i + "Z",
      freshness: "partial",
      input_read_complete: false,
      output_coverage: assessed,
      needs_attention: true,
      telemetry:
        variant === "empty"
          ? undefined
          : {
              cpu_pct: readings[i],
              memory_pct: null,
              data_io_pct: i % 2 ? 10 : 0.4,
              workers_pct: 1 + i,
              dominant_wait: i === 4 ? "Lock" : null,
            },
    }));
    report.summary = {
      evaluated_resources: 5,
      attention_resources: 5,
      stale_or_partial_resources: 5,
      active_incidents: 0,
      high_finding_resources: 0,
      regression_resources: 0,
    };
    report.collector_targets = [];
    report.qualifications = ["Synthetic technical detail"];
    if (variant === "mixed") {
      report.rows.forEach((row, i) => {
        row.freshness = (
          ["observed", "partial", "stale", "unknown-clock", "no-derived-diagnosis"] as const
        )[i];
        row.input_read_complete = i !== 1;
      });
      report.rows[0].active_incidents = 2;
      report.rows[0].high_findings = 3;
      report.rows[1].uncertain_incidents = 1;
      report.rows[1].recent_regressions = 1;
      report.rows[3].latest_collected_until = "bad timestamp";
      report.summary.active_incidents = 2;
      report.summary.high_finding_resources = 1;
      report.discovery_complete = false;
      report.gaps = [{ kind: "more-candidates" }];
    }
    await route.fulfill({ json: report });
  });
  await page.goto("http://127.0.0.1:4391/archives/Demo%20estate");
  await page.locator(".fleet-table tbody tr").first().waitFor();
}

test("a quiet fleet keeps every database visible and reports shared unavailable checks once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 820 });
  await syntheticFleet(page, "empty");
  const rows = page.locator(".fleet-table tbody tr");
  await expect(rows).toHaveCount(5);
  await expect(rows.first().locator(".fleet-count")).toHaveText(["—", "—"]);
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("Some checks unavailable", { exact: true })).toHaveCount(1);
  await expect(page.locator(".fleet-overview")).not.toContainText(
    /Partial|No active incidents|Data details|Synthetic technical detail/,
  );
  await expect(page.getByRole("columnheader", { name: "Resource use" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Next page" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Previous page" })).toHaveCount(0);
  await expect(rows.first().locator("time")).toHaveAttribute("datetime", "2026-10-11T12:12:40Z");
});

test("utilization preserves very small values, measured zero and unavailable readings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1360, height: 820 });
  await syntheticFleet(page, "quiet");
  const rows = page.locator(".fleet-table tbody tr");
  await expect(rows.last()).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("columnheader")).toHaveText([
    "Database",
    "Active incidents",
    "High findings",
    "Last collected",
    "Dominant wait",
    "Resource use",
  ]);
  expect(
    await rows
      .first()
      .locator("td")
      .evaluateAll((cells) => cells.slice(-3).map((cell) => cell.className)),
  ).toEqual(["fleet-collected", "fleet-waits", "fleet-usage"]);
  const cpu = (index: number) => rows.nth(index).locator(".fleet-reading b").first();
  await expect(cpu(0)).toHaveText("<0.1%");
  await expect(cpu(1)).toHaveText("0%");
  await expect(cpu(2)).toHaveText("—");
  await expect(rows.first()).not.toContainText("MEM");
  await page.getByRole("button", { name: "Sort resources" }).click();
  await page.getByRole("option", { name: /CPU \/ Memory pressure/ }).click();
  await expect(cpu(0)).toHaveText("78.9%");
  await expect(cpu(3)).toHaveText("0%");
  await expect(cpu(4)).toHaveText("—");
});

test("a narrow fleet keeps discovery gaps, clock issues and missing diagnoses distinct under filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await syntheticFleet(page, "mixed");
  const rows = page.locator(".fleet-table tbody tr");
  const summary = page.locator(".fleet-visible");
  await expect(summary).toContainText("Active incidents 2");
  await expect(rows.nth(1)).toContainText("Some checks unavailable");
  await expect(rows.nth(1)).toContainText("Incidents with uncertain status");
  await expect(rows.nth(2)).toContainText("Stale");
  await expect(rows.nth(2).locator(".fleet-count")).toHaveText(["—", "—"]);
  await expect(rows.nth(3)).toContainText("Clock unknown");
  await expect(rows.nth(3)).not.toContainText("just now");
  await expect(rows.nth(3).locator(".fleet-count")).toHaveText(["—", "—"]);
  await expect(rows.nth(4)).toContainText("No diagnosis");
  await expect(rows.nth(4).locator(".fleet-count")).toHaveText(["—", "—"]);
  await page.locator(".fleet-discovery summary").click();
  await expect(page.getByText(/Additional resources exist beyond/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole("textbox", { name: /Filter databases/ }).fill("services-2");
  await expect(rows).toHaveCount(1);
  await expect(summary).not.toContainText("Active incidents 2");
  await expect(summary.getByRole("heading")).toContainText("Database resources 1");
});

test("zero counts require complete evidence for that particular output", async ({ page }) => {
  const cases: Partial<WarehouseFleetReport["rows"][number]>[] = [
    { freshness: "observed" },
    {
      output_coverage: {
        ...assessed,
        incidents: { state: "context-unavailable", reason: "no-diagnostic-revisions" },
      },
    },
    { output_coverage: { ...assessed, findings: { state: "evidence-only", used_for: "report" } } },
    { left_out: { incidents: 1, findings: {} } },
    { left_out: { incidents: 0, findings: { "large-index": 1 } } },
    { output_coverage: null, freshness: "no-derived-diagnosis" },
    { input_read_complete: false, high_findings: 2, active_incidents: 1 },
    {
      output_coverage: {
        ...assessed,
        changes: { state: "context-unavailable", reason: "catalog-comparison-unavailable" },
      },
    },
  ];
  await page.route("**/api/archive/fleet", async (route) => {
    const report: WarehouseFleetReport = await (await route.fetch()).json();
    report.rows = cases.map((coverage, index) => ({
      ...report.rows[index],
      active_incidents: 0,
      uncertain_incidents: 0,
      high_findings: 0,
      recent_regressions: 0,
      input_read_complete: true,
      output_coverage: assessed,
      freshness: "partial",
      ...coverage,
    }));
    report.collector_targets = [];
    await route.fulfill({ json: report });
  });
  await page.goto("http://127.0.0.1:4391/archives/Demo%20estate");
  const rows = page.locator(".fleet-table tbody tr");
  await expect(rows).toHaveCount(cases.length);
  await expect(rows.locator(".fleet-count")).toHaveText([
    "0",
    "0",
    "—",
    "0",
    "0",
    "—",
    "—",
    "0",
    "0",
    "—",
    "—",
    "—",
    "1",
    "2",
    "0",
    "0",
  ]);
  await expect(rows.nth(1).getByRole("img", { name: "Unknown" })).toHaveCount(1);
});

test("regional cards, matrix and totals only show a zero when the relevant outputs were read", async ({
  page,
}) => {
  let phase: "omitted" | "active" | "offline" = "omitted";
  await page.route("**/api/archive/fleet", async (route) => {
    const demo = route.request().postDataJSON().connection.name === "Demo estate";
    if (demo && phase === "offline") return route.fulfill({ status: 503, body: "Offline" });
    const report: WarehouseFleetReport = await (await route.fetch()).json();
    const active = demo && phase === "active" ? 3 : 0;
    report.rows = [
      {
        ...report.rows[0],
        active_incidents: active,
        uncertain_incidents: 0,
        high_findings: 0,
        recent_regressions: 0,
        input_read_complete: true,
        output_coverage: assessed,
        needs_attention: demo,
        left_out: demo ? { incidents: 1, findings: {} } : undefined,
        freshness: demo ? "partial" : "observed",
      },
    ];
    report.summary = {
      evaluated_resources: 1,
      attention_resources: Number(demo),
      active_incidents: active,
      high_finding_resources: 0,
      regression_resources: 0,
      stale_or_partial_resources: Number(demo),
    };
    report.collector_targets = [];
    await route.fulfill({ json: report });
  });
  await page.goto("http://127.0.0.1:4391/");
  const totals = page.locator(".region-summary dd");
  await expect(totals).toHaveText(["3", "—", "0", "0", "1"]);
  const cards = page.locator(".region-card");
  await expect(cards.filter({ hasText: "Demo estate" }).locator("dd")).toHaveText(["1", "—", "1", "1"]);
  await expect(cards.filter({ hasText: "eu-production" }).locator("dd")).toHaveText([
    "1",
    "0",
    "0",
    "0",
  ]);
  await expect(page.locator(".triage-feed")).toContainText("Some checks unavailable");
  await page.getByRole("button", { name: "Matrix" }).click();
  const affected = page.locator(".region-matrix tbody tr").filter({ hasText: "Demo estate" });
  await expect(affected.locator("td").nth(2)).toHaveText("—");
  phase = "active";
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(affected.locator("td").nth(2)).toHaveText("3");
  await expect(totals).toHaveText(["3", "3", "0", "0", "1"]);
  phase = "offline";
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(affected.getByRole("alert")).toBeVisible();
  await expect(totals).toHaveText(["2", "—", "—", "—", "—"]);
});
