import { expect, test, type Locator, type Page } from "@playwright/test";
import { around, resource } from "../../demo/estate";
import type { WindowSchemaCatalog } from "../../vendor/culprit/app/src/gen/WindowSchemaCatalog";

const demo = "http://127.0.0.1:4391";

async function openCatalog(page: Page, prepare: (catalog: WindowSchemaCatalog) => void) {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  const params = new URLSearchParams({
    revision: reference.revision,
    namespace: resource.namespace_id,
    database: resource.database,
    around,
  });
  await page.route("**/api/archive/window", async (route) => {
    if (route.request().postDataJSON().purpose !== "schema") return route.continue();
    const response = await route.fetch();
    const schema: WindowSchemaCatalog = (await response.json()).telemetry.schema;
    const table = schema.tables[0];
    const index = schema.indexes.find((idx) => idx.table === table.name)!;
    schema.tables = [table];
    schema.indexes = [
      {
        ...index,
        native: undefined,
        state: null,
        is_unique: false,
        is_primary_key: false,
        is_disabled: false,
        reads: null,
        seeks: null,
        scans: null,
        lookups: null,
        writes: null,
      },
    ];
    schema.missing_indexes = [];
    prepare(schema);
    return route.fulfill({ json: { published_view: "schema", data: { schema, limitations: [] } } });
  });
  await page.goto(
    demo + "/archives/" + encodeURIComponent(reference.name) + "/investigate/schema?" + params,
  );
  const panel = page.locator(".schema-explorer-panel").first();
  await expect(panel).toBeVisible();
  return panel;
}

test("the observed empty catalog needs no controls or second read", async ({ page }) => {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/archive/window")) reads.push(request.postDataJSON().purpose);
  });
  const observed = "2026-02-01T10:00:00Z";
  const panel = await openCatalog(page, (catalog) => {
    catalog.tables = [];
    catalog.indexes = [];
    catalog.columns = [];
    catalog.foreign_keys = [];
    catalog.observed_at = observed;
  });
  await expect(panel.getByRole("status")).toHaveText("No tables or indexes observed.");
  await expect(panel.locator("time")).toHaveAttribute("datetime", observed);
  await expect(panel.locator("button, input, .schema-kpi-band")).toHaveCount(0);
  expect(reads).toEqual(["schema"]);
});

test("both index views display total reads and each counter without substitution", async ({ page }) => {
  const panel = await openCatalog(page, (catalog) => {
    const [base] = catalog.indexes;
    catalog.indexes = [
      { ...base, name: "all_counts", reads: 14, seeks: 8, scans: 3, lookups: 3, writes: 6 },
      { ...base, name: "only_total", reads: 23 },
      { ...base, name: "observed_zero", reads: 0, writes: 800 },
    ];
  });
  const summary = panel.locator(".schema-table-summary");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await summary.click();
  const counters = async (name: string) => {
    const row = panel.getByRole("row").filter({ hasText: name });
    return (await row.locator("td").allTextContents()).slice(-6, -1);
  };
  for (const nested of [true, false]) {
    if (!nested) await panel.getByRole("button", { name: "Indexes (3)" }).click();
    expect(await counters("all_counts")).toEqual(["14", "8", "3", "3", "6"]);
    expect(await counters("only_total")).toEqual(["23", "—", "—", "—", "—"]);
    expect(await counters("observed_zero")).toEqual(["0", "—", "—", "—", "800"]);
    await expect(panel).not.toContainText(/Healthy|Unused/i);
  }
  await panel.getByRole("button", { name: "Needs attention (0)" }).click();
  await expect(panel.getByText("No indexes match the current filter.")).toBeVisible();
});

test("incomplete measures do not create healthy, empty or sized objects", async ({ page }) => {
  const panel = await openCatalog(page, (catalog) => {
    Object.assign(catalog.tables[0], {
      rows: null,
      total_bytes: 4096,
      data_bytes: null,
      in_row_bytes: 512,
      index_bytes: null,
      seq_scans: null,
      index_scans: null,
    });
    Object.assign(catalog.indexes[0], { name: "unknown", size_bytes: 4096, is_clustered: true });
  });
  const totals = panel.locator(".schema-kpi-band strong");
  await expect(totals.nth(0)).toContainText("— rows");
  await expect(totals.nth(1)).toHaveText("—");
  await expect(totals.nth(2)).toHaveText("—");
  await expect(totals.nth(3)).toHaveText("Usage unavailable");
  await expect(panel.locator(".schema-size-cell strong")).toHaveText("— / —");
  await expect(panel.locator(".schema-split-bar")).toHaveCount(0);
  const summary = panel.locator(".schema-table-summary");
  await summary.click();
  await expect(panel.getByRole("row").filter({ hasText: "unknown" })).toContainText("Usage unavailable");
  await expect(panel).not.toContainText(/healthy|Unused|idx seeks/i);
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByRole("table")).toHaveCount(0);
});

test("storage shares only use measured parts and a missing table prevents a false total", async ({
  page,
}) => {
  const panel = await openCatalog(page, (catalog) => {
    Object.assign(catalog.tables[0], {
      data_bytes: 60,
      index_bytes: 20,
      total_bytes: 1000,
      seq_scans: 0,
      index_scans: 5,
    });
    catalog.tables.push({ ...catalog.tables[0], name: "unknown", index_bytes: null });
  });
  const bars = panel.locator(".schema-split-bar");
  await expect(bars).toHaveCount(1);
  expect(await bars.locator("i").evaluateAll((parts) => parts.map((p) => p.style.width))).toEqual([
    "75%",
    "25%",
  ]);
  await expect(panel.locator(".schema-kpi-band strong").nth(2)).toHaveText("—");
  await expect(panel.locator(".schema-table-summary").first()).toContainText("Index scans5");
});

test("attention counts follow the current object type, protecting unknown and constraint usage", async ({
  page,
}) => {
  const panel = await openCatalog(page, (catalog) => {
    const base = { ...catalog.indexes[0], is_clustered: false, reads: 0, writes: 800, unread_days: 7 };
    catalog.indexes = [
      { ...base, name: "disabled", is_disabled: true },
      { ...base, name: "confirmed_zero" },
      { ...base, name: "unique_constraint", is_unique: true },
      { ...base, name: "exclusion_constraint", is_exclusion: true },
      { ...base, name: "recent_reset", unread_days: 2 },
      { ...base, name: "not_measured", reads: null },
    ];
  });
  await panel.getByRole("button", { name: "Needs attention (1)" }).click();
  await panel.getByRole("button", { name: "Indexes (6)" }).click();
  await expect(panel.getByRole("button", { name: "Needs attention (2)" })).toBeVisible();
  await expect(panel.locator("tbody tr")).toHaveCount(2);
  await expect(panel.locator("tbody")).toContainText("confirmed_zero");
  await expect(panel.locator("tbody")).toContainText("Disabled");
});

test("catalog pagination follows search in both views and bounds nested index lists", async ({
  page,
}) => {
  const panel = await openCatalog(page, (catalog) => {
    const [table] = catalog.tables;
    const [index] = catalog.indexes;
    catalog.tables = Array.from({ length: 85 }, (_, i) => ({
      ...table,
      name: "catalog_" + String(i).padStart(2, "0"),
    }));
    catalog.tables[0].name += "_a_long_database_identifier_that_should_wrap_well_on_a_phone";
    catalog.indexes = catalog.tables.map((row, i) => ({
      ...index,
      table: row.name,
      name: "idx_" + row.name,
      size_bytes: 100 - i,
    }));
    catalog.indexes.push(
      ...Array.from({ length: 15 }, (_, i) => ({
        ...index,
        table: catalog.tables[0].name,
        name: "child_" + i,
        size_bytes: 0,
      })),
    );
  });
  const cards = panel.locator(".schema-table-summary");
  await expect(cards).toHaveCount(10);
  await expect(panel.locator(".schema-table-detail")).toHaveCount(0);
  await expect(panel.locator(".table-foot")).toContainText("1 / 9");
  const search = panel.getByRole("textbox", { name: "Filter schema catalog" });
  const next = panel.getByRole("button", { name: "Next page" });
  await next.click();
  await expect(cards.first()).toContainText("catalog_10");
  await search.fill("catalog_84");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("catalog_84");
  await search.clear();
  await expect(cards.first()).toContainText("catalog_00");
  await cards.first().click();
  const nested = panel.locator(".schema-table-detail");
  await expect(nested.locator("tbody tr")).toHaveCount(10);
  await nested.getByRole("button", { name: "Next page" }).click();
  await expect(nested.locator("tbody tr")).toHaveCount(6);

  await panel.getByRole("button", { name: "Indexes (100)" }).click();
  const indexes = panel.locator("tbody tr");
  await expect(indexes).toHaveCount(10);
  await next.click();
  await expect(indexes.first()).toContainText("idx_catalog_10");
  await search.fill("idx_catalog_84");
  await expect(indexes).toHaveCount(1);
  await expect(indexes.first()).toContainText("idx_catalog_84");
  await search.clear();
  await expect(indexes.first()).toContainText("idx_catalog_00");

  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await panel.getByRole("button", { name: "Tables (85)" }).click();
  await expect(cards).toHaveCount(10);
  await expect(nested).toHaveCount(0);
  expect(await cards.first().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

function recordCatalogReads(page: Page) {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/archive/window") {
      reads.push(request.postDataJSON().purpose);
    }
  });
  return reads;
}

async function order(panel: Locator, objects: "tables" | "indexes", choice: string) {
  const trigger = panel.getByRole("button", { name: "Sort " + objects });
  await trigger.click();
  await panel.getByRole("option", { name: choice }).click();
  await expect(trigger).toHaveText(choice);
}

test("size uses measured table parts or index bytes, with unknown sizes always last", async ({
  page,
}) => {
  const reads = recordCatalogReads(page);
  const panel = await openCatalog(page, (catalog) => {
    const [table] = catalog.tables;
    const [index] = catalog.indexes;
    // Large reservations and a clustered index are not additional table data.
    catalog.tables = [
      { ...table, schema: "app", name: "part2", data_bytes: 60, index_bytes: 10, total_bytes: 5000 },
      { ...table, schema: "app", name: "part10", data_bytes: 20, index_bytes: 80, total_bytes: 120 },
      { ...table, schema: "app", name: "part3", data_bytes: 0, index_bytes: 0, total_bytes: 7500 },
      { ...table, schema: "app", name: "part11", data_bytes: 800, index_bytes: null, total_bytes: 9000 },
    ];
    catalog.indexes = catalog.tables.map((row, i) => ({
      ...index,
      schema: row.schema,
      table: row.name,
      name: "idx" + row.name.slice(4),
      is_clustered: true,
      size_bytes: [60, 0, 9, null][i],
    }));
  });
  const tables = panel.locator(".schema-tbl-name-row strong");
  await expect(tables).toHaveText(["app.part10", "app.part2", "app.part3", "app.part11"]);
  await order(panel, "tables", "Smallest first");
  await expect(tables).toHaveText(["app.part3", "app.part2", "app.part10", "app.part11"]);
  await expect(panel.locator(".schema-size-cell strong").first()).toHaveText("0 B / 0 B");
  await order(panel, "tables", "Name A–Z");
  await expect(tables).toHaveText(["app.part2", "app.part3", "app.part10", "app.part11"]);
  await order(panel, "tables", "Name Z–A");
  await expect(tables).toHaveText(["app.part11", "app.part10", "app.part3", "app.part2"]);

  await panel.getByRole("button", { name: "Indexes (4)" }).click();
  const indexes = panel.locator(".schema-idx-name strong");
  await order(panel, "indexes", "Largest first");
  await expect(indexes).toHaveText(["idx2", "idx3", "idx10", "idx11"]);
  await order(panel, "indexes", "Smallest first");
  await expect(indexes).toHaveText(["idx10", "idx3", "idx2", "idx11"]);
  await order(panel, "indexes", "Name A–Z");
  await expect(indexes).toHaveText(["idx2", "idx3", "idx10", "idx11"]);
  await order(panel, "indexes", "Name Z–A");
  await expect(indexes).toHaveText(["idx11", "idx10", "idx3", "idx2"]);
  expect(reads).toEqual(["schema"]);
});

test("sorting a later page preserves both the search and attention filter in either view", async ({
  page,
}) => {
  const reads = recordCatalogReads(page);
  const panel = await openCatalog(page, (catalog) => {
    const [table] = catalog.tables;
    const [index] = catalog.indexes;
    const names = [...Array.from({ length: 12 }, (_, i) => "batch" + (i + 1)), "batch99", "other"];
    catalog.tables = names.map((name, i) => ({
      ...table,
      name,
      schema: "app",
      data_bytes: i,
      index_bytes: 1,
      is_heap: false,
      has_primary_key: true,
      dead_rows: 0,
      forwarded_records: 0,
    }));
    catalog.indexes = names.map((name, i) => ({
      ...index,
      name: "ix_" + name,
      schema: "app",
      table: name,
      is_disabled: name !== "batch99",
      size_bytes: i,
    }));
  });
  const search = panel.getByRole("textbox", { name: "Filter schema catalog" });
  const attention = panel.getByRole("button", { name: "Needs attention (13)" });
  await search.fill("batch");
  await attention.click();
  const pages = panel.locator(".table-foot");
  const next = panel.getByRole("button", { name: "Next page" });
  for (const mode of ["tables", "indexes"] as const) {
    if (mode === "indexes") await panel.getByRole("button", { name: "Indexes (14)" }).click();
    await next.click();
    await expect(pages).toContainText("2 / 2 · 11–12 / 12");
    const ascending = mode === "tables";
    await order(panel, mode, ascending ? "Name A–Z" : "Name Z–A");
    await expect(pages).toContainText("1 / 2 · 1–10 / 12");
    await expect(search).toHaveValue("batch");
    await expect(attention).toHaveAttribute("aria-pressed", "true");
    const rows = panel.locator(ascending ? ".schema-tbl-name-row strong" : ".schema-idx-name strong");
    await expect(rows.first()).toHaveText(ascending ? "app.batch1" : "ix_batch12");
  }
  expect(reads).toEqual(["schema"]);
});

test("narrow catalog order menus fit the screen and expose the size basis", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const panel = await openCatalog(page, () => {});
  for (const [mode, basis] of [
    ["tables", "Data and index space"],
    ["indexes", "Index size"],
  ]) {
    if (mode === "indexes") await panel.getByRole("button", { name: "Indexes (1)" }).click();
    const trigger = panel.getByRole("button", { name: "Sort " + mode });
    await trigger.click();
    const menu = panel.getByRole("listbox", { name: "Sort " + mode });
    await expect(menu.getByRole("option", { name: "Smallest first" })).toContainText(basis);
    await expect(menu.getByRole("option")).toHaveCount(4);
    expect(
      await menu.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth && el.scrollWidth <= el.clientWidth;
      }),
    ).toBe(true);
    await menu.getByRole("option", { name: "Name Z–A" }).click();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  }
});
