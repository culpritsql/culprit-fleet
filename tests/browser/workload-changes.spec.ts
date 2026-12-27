import { expect, test, type Page } from "@playwright/test";
import { around, resource } from "../../demo/estate";
import type { QueryStat } from "../../src/ui/archiveTypes";
import type { Rankings, RankingSection } from "../../src/ui/publishedPages";
import type { StatementComparison } from "../../src/ui/StatementChanges";
import type { WarehouseWindowQuery } from "../../vendor/culprit/packages/culprit-archive-client/src";

const demo = "http://127.0.0.1:4391";
const hoursAgo = (hours: number) => new Date(Date.parse(around) - hours * 3_600_000).toISOString();
const range = { from: hoursAgo(7), until: hoursAgo(1), asof: around };
const label = "UPDATE inventory SET available = @units WHERE sku = @sku";
const statement = "  \t(@units int,@sku nvarchar(64)) /* application */\r\n" + label + "  \r\n";

type Verdict = StatementComparison["queries"][number];

function stats(executions: number, mean_ms: number) {
  return { executions, mean_ms, total_ms: executions * mean_ms, min_ms: mean_ms, max_ms: mean_ms };
}

function verdict(index: number): Verdict {
  const query_id = "published-" + index;
  if (index < 5)
    return {
      query_id,
      status: "regressed",
      baseline: stats(20, 8),
      recent: stats(25, 40),
      impact_ms: 800,
    };
  if (index < 10)
    return {
      query_id,
      status: "improved",
      baseline: stats(20, 40),
      recent: stats(25, 8),
      impact_ms: 800,
    };
  if (index < 15)
    return {
      query_id,
      status: "low-sample",
      baseline: stats(1, 2),
      recent: stats(1, 77),
      impact_ms: 75,
    };
  if (index < 20)
    return {
      query_id,
      status: "unchanged",
      baseline: stats(10, 10),
      recent: stats(10, 10),
      impact_ms: 0,
    };
  return index % 2
    ? { query_id, status: "stopped", baseline: stats(10, 5), recent: null, impact_ms: 50 }
    : { query_id, status: "new", baseline: null, recent: stats(10, 5), impact_ms: 50 };
}

function query({ query_id, baseline, recent }: Verdict, i: number): QueryStat {
  const executions = (baseline?.executions ?? 0) + (recent?.executions ?? 0);
  const duration = (baseline?.total_ms ?? 0) + (recent?.total_ms ?? 0);
  return {
    id: query_id,
    native_identity: { query_id: String(73100 + i), qualifiers: {} },
    text: i === 0 ? statement : i === 20 ? "… " : i === 21 ? "" : "SELECT " + i,
    object_name: null,
    query_hash: null,
    parameters: null,
    text_is_cut: false,
    executions,
    total_time_ms: duration,
    mean_time_ms: duration / executions,
    requests: null,
    resolved_write_target: null,
    max_time_ms: null,
    stddev_time_ms: null,
    cpu_time_ms: null,
    rows: null,
    logical_reads: null,
    physical_reads: null,
    temporary_work: null,
    first_seen: null,
    last_seen: null,
    plans: [],
    plan: null,
    waits: [],
    plan_id: null,
    trend: null,
    spread: null,
    costs: null,
    rows_affected: null,
  };
}

function rankings(from = range.from, until = range.until): Rankings {
  const middle = new Date((Date.parse(from) + Date.parse(until)) / 2).toISOString();
  const verdicts = Array.from({ length: 25 }, (_, i) => verdict(i));
  const section: RankingSection = {
    from,
    until,
    source: "mssql.query-history",
    cohort: { id: "regular", qualifiers: {} },
    queries: verdicts.map(query),
    labels: { "published-0": label },
    plan_references: {},
    origins: Object.fromEntries(
      verdicts.map((v) => [v.query_id, v.status === "improved" ? "culprit-monitoring" : "application"]),
    ),
    comparison: {
      baseline: { start: from, end: middle },
      recent: { start: middle, end: until },
      queries: verdicts,
    },
  };
  return { sections: [section], intervals: 2, partial: false, unranked: 0 };
}

async function open(
  page: Page,
  response: (request: WarehouseWindowQuery) => Rankings = () => rankings(),
) {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const requests: WarehouseWindowQuery[] = [];
  const reads: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    if (path === "/api/archive/window") reads.push(req.postDataJSON().purpose);
    if (path === "/api/archive/artifacts") reads.push("artifacts");
  });
  await page.route("**/api/archive/window", async (route) => {
    const { purpose, request } = route.request().postDataJSON();
    if (purpose !== "workload") return route.continue();
    requests.push(request);
    return route.fulfill({ json: { published_view: "workload", data: response(request) } });
  });
  const params = new URLSearchParams({
    revision: reference.revision,
    database: resource.database,
    namespace: resource.namespace_id,
    around,
    ...range,
  });
  await page.goto(
    demo + "/archives/" + encodeURIComponent(reference.name) + "/investigate/workload?" + params,
  );
  const panel = page.locator(".panel.workload");
  return { panel, rows: panel.locator("tbody tr"), reads, requests };
}

test("typed changes alone drive the filters and native statement IDs work across pages", async ({
  page,
}) => {
  const { panel, rows, reads } = await open(page);
  await expect(rows).toHaveCount(20);
  await expect(rows.locator(".movement.regressed")).toHaveCount(5);
  await expect(rows.locator(".movement.improved")).toHaveCount(5);
  const filters = panel.getByRole("group", { name: "Query performance" });
  const slower = filters.getByRole("button", { name: /Slower/ });
  const faster = filters.getByRole("button", { name: /Faster/ });
  await expect(slower).toContainText("5");
  await expect(faster).toContainText("5");
  await panel.getByRole("button", { name: "Next page" }).click();
  await expect(rows).toHaveCount(5);
  await expect(rows.locator(".movement")).toHaveCount(0);
  await slower.click();
  await expect(rows).toHaveCount(5);
  await expect(rows.locator(".movement.regressed")).toHaveCount(5);
  await expect(panel.locator(".table-foot")).toHaveCount(0);
  await faster.click();
  await expect(rows.locator(".movement.improved")).toHaveCount(5);
  await faster.click();
  await expect(rows).toHaveCount(20);
  const search = panel.getByRole("textbox", { name: "Filter statements" });
  await search.fill("73124");
  await expect(rows).toHaveCount(1);
  await expect(rows.locator(".native-query-key")).toHaveText("Statement 73124");
  await expect(rows.locator(".sql-summary")).toHaveText("SELECT 24");
  await search.clear();
  await panel.getByRole("button", { name: "Query source" }).click();
  await panel.getByRole("option", { name: "Culprit monitoring" }).click();
  await expect(rows).toHaveCount(5);
  await expect(slower).toHaveCount(0);
  await expect(faster).toContainText("5");
  expect(reads).toEqual(["workload"]);
});

test("the published label leaves copied declarations intact and both measured periods inspectable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let value = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(sql: string) {
          value = sql;
        },
        async readText() {
          return value;
        },
      },
    });
  });
  const { rows, reads } = await open(page);
  const first = rows.filter({ hasText: "Statement 73100" });
  await expect(first.locator(".sql-summary")).toHaveText(label);
  await expect(first.locator(".movement")).toContainText("8 → 40 ms");
  await first.locator(".statement-toggle").click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-sql-headline")).toHaveText(label);
  const change = drawer.getByRole("region", { name: "Query performance" });
  await expect(change).toContainText("Estimated extra time 800 ms");
  const periods = change.locator(":scope > div");
  await expect(periods.first()).toContainText("Before");
  await expect(periods.first()).toContainText("20 calls");
  await expect(periods.first().locator("strong")).toHaveText("8 ms");
  await expect(periods.last()).toContainText("After");
  await expect(periods.last()).toContainText("25 calls");
  await expect(periods.last().locator("strong")).toHaveText("40 ms");
  await drawer.getByRole("button", { name: "Copy SQL" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(statement);
  await drawer.getByRole("button", { name: "Close statement inspector" }).click();
  await rows.filter({ hasText: "Statement 73105" }).locator(".statement-toggle").click();
  await expect(change).toContainText("Estimated time saved 800 ms");
  await expect(change).toContainText("40 → 8 ms");
  expect(reads).toEqual(["workload"]);
});

test("missing and ellipsis-only statements expose neither placeholder SQL nor invented changes", async ({
  page,
}) => {
  const { panel, rows, reads } = await open(page);
  const search = panel.getByRole("textbox", { name: "Filter statements" });
  for (const id of ["73120", "73121"]) {
    await search.fill(id);
    await expect(rows).toHaveCount(1);
    await expect(rows.locator(".sql-summary")).toHaveText("SQL text unavailable");
    await rows.locator(".statement-toggle").click();
    const drawer = page.getByRole("dialog", { name: "Statement inspector" });
    await expect(drawer.locator(".drawer-sql-headline")).toHaveText("Statement " + id);
    await expect(drawer.getByText("SQL text unavailable")).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Copy SQL" })).toHaveCount(0);
    await expect(drawer.getByRole("region", { name: "Query performance" })).toHaveCount(0);
    await drawer.getByRole("button", { name: "Close statement inspector" }).click();
  }
  expect(reads).toEqual(["workload"]);
});

test("incomplete metrics cannot support a directional verdict", async ({ page }) => {
  const { panel, rows } = await open(page, () => {
    const data = rankings();
    const changes = data.sections[0].comparison!.queries;
    changes[0].baseline = null;
    changes[1].recent!.mean_ms = null;
    changes[2].recent!.executions = 0;
    changes[3].impact_ms = 0;
    changes[4].status = "not-comparable";
    return data;
  });
  await expect(rows).toHaveCount(20);
  await expect(rows.locator(".movement.regressed")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /Slower/ })).toHaveCount(0);
  await expect(rows.locator(".movement.improved")).toHaveCount(5);
});

test("earlier complete intervals narrow the native window and retain the independent publication cutoff", async ({
  page,
}) => {
  const boundary = hoursAgo(4);
  const { requests, reads } = await open(page, ({ window }) =>
    window.until === range.until
      ? { ...rankings(boundary, window.until), earlier_until: boundary }
      : rankings(window.from, window.until),
  );
  const earlier = page.getByRole("link", { name: "Earlier intervals" });
  await expect(earlier).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    resource,
    view: "query-history",
    window: { from: range.from, until: range.until },
    as_of: range.asof,
  });
  await earlier.click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(page.getByRole("heading", { name: "Top SQL" })).toBeVisible();
  await expect(earlier).toHaveCount(0);
  expect(requests[1]).toMatchObject({
    resource,
    view: "query-history",
    window: { from: range.from, until: boundary },
    as_of: range.asof,
  });
  const params = new URL(page.url()).searchParams;
  expect([params.get("from"), params.get("until"), params.get("asof")]).toEqual([
    range.from,
    boundary,
    range.asof,
  ]);
  expect(reads).toEqual(["workload", "workload"]);
});

test("a single oversized interval is distinguished from an empty workload", async ({ page }) => {
  const { rows, reads } = await open(page, () => ({
    oversized: true,
    partial: true,
    sections: [],
    intervals: 0,
    unranked: 0,
  }));
  await expect(
    page.getByRole("heading", { name: "One interval is too large to rank safely." }),
  ).toBeVisible();
  await expect(page.getByText("No ranked SQL for this window")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Earlier intervals" })).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  expect(reads).toEqual(["workload"]);
});

test("Top SQL centers both totals against the trend controls", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { panel } = await open(page);
  const strip = panel.locator(".population");
  await expect(strip.locator(".movement-filters")).toBeVisible();
  const centers = await strip.locator(":scope > span").evaluateAll((items) =>
    items.map((item) => {
      const rect = item.getBoundingClientRect();
      return rect.y + rect.height / 2;
    }),
  );
  expect(centers).toHaveLength(3);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await strip.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("repeated SQL resolves within its published source without another archive request", async ({
  page,
}) => {
  const { panel, reads } = await open(page, () => {
    const data = rankings();
    const [regular] = data.sections;
    const [query] = regular.queries;
    const section = {
      ...regular,
      queries: [{ ...query, text: "" }],
      labels: {},
      statement_indexes: { [query.id]: 0 },
    };
    return {
      ...data,
      statement_texts: [{ source: regular.source, id: query.id, text: statement }],
      sections: [section, { ...section, cohort: { ...regular.cohort, id: "aborted" } }],
    };
  });
  await expect(panel).toHaveCount(2);
  for (const item of await panel.all()) {
    await expect(item.locator(".sql-summary")).toContainText("inventory");
    await item.locator(".statement-toggle").click();
    const drawer = page.getByRole("dialog", { name: "Statement inspector" });
    await expect(drawer).toContainText(label);
    await drawer.getByRole("button", { name: "Close statement inspector" }).click();
  }
  expect(reads).toEqual(["workload"]);
});

test("a cross-source reference never assigns a different statement to a query", async ({ page }) => {
  const { panel } = await open(page, () => {
    const data = rankings();
    const [section] = data.sections;
    const [query] = section.queries;
    return {
      ...data,
      statement_texts: [{ source: "another-source", id: query.id, text: statement }],
      sections: [
        { ...section, queries: [{ ...query, text: "" }], statement_indexes: { [query.id]: 0 } },
      ],
    };
  });
  await expect(page.getByRole("alert")).toContainText("Could not match SQL to its recorded query.");
  await expect(panel).toHaveCount(0);
  await expect(page.getByText(label)).toHaveCount(0);
});
