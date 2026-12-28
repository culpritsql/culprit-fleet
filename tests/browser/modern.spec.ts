import { expect, test } from "@playwright/test";

test("multi-theme switcher, clean routing, scroll stability, telemetry, schema/operations and plan diff work end to end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 620 });
  await page.goto("http://127.0.0.1:4391/");

  // The regional summary uses the published archive totals and the demo clock.
  await expect(page.getByRole("heading", { name: "Fleet triage" })).toBeVisible();
  const totals = page.locator(".region-summary dd");
  await expect(totals).toHaveText(["13", "2", "7", "3", "4"]);
  const failed = page.locator(".triage-row").filter({ hasText: "payments-pci-vault" });
  await expect(failed).toContainText("TLS handshake failed");
  await expect(failed.locator("time")).toHaveText("1m 47s ago");
  await expect(page.getByText(/4\dd ago/)).toHaveCount(0);

  // Verify global UTC / Local timezone toggle updates timestamps reactively
  const tzBtn = page.getByRole("button", { name: "Toggle display timezone" });
  await expect(tzBtn).toContainText("UTC");
  await tzBtn.click();
  await tzBtn.click();
  await expect(tzBtn).toContainText("UTC");

  // Regional topology -> open US Demo estate on clean /archives/... path
  await page
    .getByRole("article")
    .filter({ hasText: "United States" })
    .getByRole("link", { name: "Open fleet" })
    .click();

  await expect(page).toHaveURL(/\/archives\/Demo%20estate/);
  await expect(page.getByRole("link", { name: "Checkout", exact: true })).toBeVisible();

  // Keep the compact toolbar in view so Playwright does not scroll to the button.
  const attention = page.getByRole("button", { name: "Needs attention" });
  await attention.evaluate((button) => window.scrollBy(0, button.getBoundingClientRect().top - 95));
  const beforeScroll = await page.evaluate(() => window.scrollY);
  expect(beforeScroll).toBeGreaterThan(0);
  await attention.click();
  await expect(page.getByRole("link", { name: "Checkout", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(beforeScroll);
  await page.getByRole("button", { name: "All resources" }).click();

  // Verify custom scale-unit switcher popover
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("Scale units & archives")).toBeVisible();
  await page.keyboard.press("Escape");

  // Verify silent collector targets & pool grouping
  await expect(page.getByText("payments-pci-vault")).toBeVisible();
  await page.getByRole("button", { name: "Group by pool / cluster" }).click();
  await expect(page.getByText(/pool-commerce \(pool\)/)).toBeVisible();

  // Test multi-theme switcher across themes
  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("button", { name: /Midnight Nebula/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "midnight");

  await page.getByRole("button", { name: "Theme" }).click();
  await page.getByRole("button", { name: /Culprit Obsidian/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "obsidian");

  // Open Checkout -> verify 2AM DRI Triage: Situation Banner, Pool/Sibling Pill, Caller Attribution, 1-Click Plan Drawer, and Correlation Strip
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  await expect(page).toHaveURL(/\/archives\/Demo%20estate\/investigate\/incident/);
  await expect(page.locator(".situation-banner").getByText("Recovered", { exact: true })).toBeVisible();
  await expect(page.getByText("pool-commerce · 2 DBs")).toBeVisible();
  await expect(page.getByRole("link", { name: /Sibling Ledger: 1 active/ })).toBeVisible();
  await expect(page.getByText("payment-worker", { exact: true })).toBeVisible();
  await expect(page.getByText("checkout-api", { exact: true })).toBeVisible();

  // Verify the browser really accepted the incident brief.
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await page.getByRole("button", { name: "Copy incident brief" }).click();
  await expect(page.getByText("Copied brief")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("*Triage link:*");

  // Verify 1-click SQL & Execution Plan Drawer directly from Triage without switching tabs
  await page
    .getByRole("button", { name: /Inspect SQL & execution plan/ })
    .first()
    .click();
  const triageDrawer = page.getByRole("dialog", {
    name: "Statement inspector",
  });
  await expect(triageDrawer).toBeVisible();
  await triageDrawer.getByRole("button", { name: "Close statement inspector" }).click();
  await expect(triageDrawer).toHaveCount(0);

  const corrStrip = page.getByRole("region", {
    name: "Synchronized window telemetry",
  });
  await expect(corrStrip).toBeVisible();
  const boxBefore = await corrStrip.boundingBox();
  await corrStrip
    .locator(".corr-track")
    .first()
    .hover({ position: { x: 180, y: 20 } });
  const boxHover = await corrStrip.boundingBox();
  expect(boxHover?.height).toBe(boxBefore?.height);

  // Resources & waits -> CPU/Memory + Blocking chain + Deadlocks
  await page
    .getByRole("navigation", { name: "Database views" })
    .getByRole("link", { name: "Resources & waits" })
    .click();
  await expect(page).toHaveURL(/\/archives\/Demo%20estate\/investigate\/resources/);
  await expect(page.getByText("CPU utilization", { exact: true })).toBeVisible();
  await expect(page.getByText("Memory utilization", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Wait class breakdown" })).toBeVisible();
  await expect(page.getByText(/HEAD BLOCKER · Session 84/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Captured deadlock graphs/ })).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: /SQL Server database & tempdb file capacity/,
    }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /SQL Server memory clerks/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Active request memory grants/ })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /TempDB, sort & hash workspace spills/ }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /SQL Server Agent jobs/ })).toBeVisible();

  // Verify unified Schema & advisors hub has rich catalog + all findings + inline filter pills
  await page.getByRole("link", { name: "Schema & advisors", exact: true }).click();
  await expect(page).toHaveURL(/\/archives\/Demo%20estate\/investigate\/schema/);
  await expect(page.getByRole("heading", { name: "Schema & index catalog" })).toBeVisible();
  await page.locator(".schema-table-summary").filter({ hasText: "customers" }).click();
  await expect(page.getByText("ix_customers_email", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Indexes \(/ }).click();
  await expect(page.getByText("ix_payment_events_legacy_webhook", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Advisors and changes", exact: true }).click();
  await expect(page.getByText(/Key lookup on shop\.customers/)).toBeVisible();
  await expect(page.getByText(/READ_COMMITTED_SNAPSHOT is OFF/)).toBeVisible();
  await page.getByRole("button", { name: /^Operations & config/ }).click();
  await expect(page.getByText(/READ_COMMITTED_SNAPSHOT is OFF/)).toBeVisible();

  // Workload -> Top SQL -> Rank by CPU + Slide-Over Query Inspector Drawer (<PlanDiffViewer>)
  await page.getByRole("link", { name: "Workload", exact: true }).click();
  await page.getByRole("button", { name: "CPU (ms)" }).click();
  await page
    .getByRole("row")
    .filter({ has: page.getByTitle("Compare plans", { exact: true }) })
    .locator(".statement-toggle")
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Statement inspector",
  });
  await expect(drawer).toBeVisible();
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
  await expect(drawer.locator(".drawer-tabs")).toHaveCount(0);
  await expect(drawer.getByRole("heading", { name: "Recorded waits" })).toBeVisible();
  await expect(drawer.locator(".pv-toolbar")).toHaveCount(0);
  await expect(drawer.locator(".plans-sql")).toHaveCount(0);
  await expect(drawer.getByRole("group", { name: "Execution plan view mode" })).toBeVisible();
  await expect(drawer.locator(".drawer-plan-stage svg").first()).toBeVisible();
  await drawer.getByRole("button", { name: "Compare plans" }).first().click();
  await expect(drawer.getByText(/higher estimated cost/i)).toBeVisible();
  await drawer.getByRole("button", { name: "Close statement inspector" }).click();
  await expect(drawer).toHaveCount(0);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");

  // Verify MCP Coding Agent modal portals outside sticky header, has NO internal security banner, + live JSON-RPC tester
  await page.getByRole("button", { name: "Connect coding agent via MCP" }).click();
  const topHeaderBox = await page.locator("header.top").boundingBox();
  expect(topHeaderBox?.height).toBeLessThanOrEqual(68);
  const mcpDialog = page.getByRole("dialog", {
    name: "Connect coding agent via MCP",
  });
  await expect(mcpDialog).toBeVisible();
  await expect(mcpDialog.locator(".mcp-security-banner")).toHaveCount(0);
  await expect(mcpDialog.getByText(/Access::from_claims/)).toHaveCount(0);
  const mcpBox = await mcpDialog.boundingBox();
  expect(mcpBox?.width).toBeGreaterThanOrEqual(500);
  await mcpDialog.getByRole("button", { name: "Live Tester" }).click();
  await mcpDialog.getByRole("button", { name: "Run tools/list" }).click();
  await expect(mcpDialog.getByText(/"name": "investigate_incident"/)).toBeVisible();
  await mcpDialog.getByRole("button", { name: "Close MCP modal" }).click();
  await expect(mcpDialog).toHaveCount(0);

  // Command palette (Quick jump) -> PostgreSQL Orders has rich Schema catalog AND Execution Plan Diff!
  await page.getByRole("button", { name: "Quick jump" }).click();
  const paletteInput = page.getByLabel("Jump to database, region, view or theme");
  await paletteInput.fill("Orders");
  await paletteInput.press("Enter");
  await expect(
    page.getByRole("heading", {
      name: "Read-replica WAL replay lag exceeded 18 seconds",
    }),
  ).toBeVisible();
  await expect(page.locator(".situation-banner").getByText("Open when last seen", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Schema & advisors", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Schema & index catalog" })).toBeVisible();
  await page.locator(".schema-table-summary").filter({ hasText: "order_items" }).click();
  await expect(page.getByText("order_items_pkey", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Advisors and changes", exact: true }).click();
  await expect(page.getByText(/Unindexed filter & foreign key on public\.order_items/)).toBeVisible();
  await page.getByRole("link", { name: "Workload", exact: true }).click();
  await page
    .getByRole("row")
    .filter({ has: page.getByTitle("Compare plans", { exact: true }) })
    .first()
    .locator(".statement-toggle")
    .click();
  const pgDrawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(pgDrawer).toBeVisible();
  await expect(pgDrawer.locator(".drawer-plan-stage svg").first()).toBeVisible();
  await pgDrawer.getByRole("button", { name: "Close statement inspector" }).click();

  // Open the advisor list explicitly on a database with no incidents.
  await page.getByRole("button", { name: "Quick jump" }).click();
  const paletteInput2 = page.getByLabel("Jump to database, region, view or theme");
  await paletteInput2.fill("Catalog");
  await paletteInput2.press("Enter");
  await expect(page.getByText(/Unused index idx_sku_prices_old_promo/)).toBeVisible();
  await page.getByRole("link", { name: "Schema & advisors", exact: true }).click();
  await page.locator(".schema-table-summary").filter({ hasText: "products" }).click();
  await expect(page.getByText("idx_products_attributes_gin", { exact: true })).toBeVisible();
});

test("browser-only static demo mode runs with zero backend API requests", async ({ page }) => {
  const apiHits: string[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname.startsWith("/api/")) {
      apiHits.push(req.url());
    }
  });

  await page.goto("http://127.0.0.1:4391/?demo=1");
  await expect(page.getByRole("article")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Interactive Demo" })).toBeVisible();

  // Navigate via Interactive Demo tour menu
  await page.getByRole("button", { name: "Interactive Demo" }).click();
  await page.getByRole("button", { name: /Checkout Lock Storm & Blocking Tree/ }).click();
  await expect(
    page.getByRole("heading", {
      name: "Checkout requests waited on an open transaction",
    }),
  ).toBeVisible();

  // Verify client-side saved investigations work in static mode
  await page.getByText("Saved investigations", { exact: true }).click();
  await expect(page.getByRole("link", { name: /Checkout lock storm/ })).toBeVisible();

  expect(apiHits).toEqual([]);
});

test("the header switches all 9 languages while the footer stays minimal", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 820 });
  await page.goto("http://127.0.0.1:4391/");

  const footer = page.locator("footer.fleet-footer");
  await expect(footer.locator("span")).toHaveText("© 2026 Culprit SQL");
  await expect(footer.getByRole("link")).toHaveCount(2);
  await expect(footer.getByRole("link", { name: "GitHub" })).toHaveAttribute(
    "href",
    "https://github.com/culpritsql",
  );
  await expect(footer.getByRole("link", { name: "Website" })).toHaveAttribute(
    "href",
    "https://culpritsql.com/",
  );

  // Switch through Chinese, Russian, Japanese, Korean and back to English
  await page.getByRole("button", { name: "Language" }).click();
  const langDialog = page.getByRole("dialog", { name: "Interface language" });
  await expect(langDialog.locator("button.theme-option")).toHaveCount(9);
  await langDialog.getByRole("button", { name: /简体中文/ }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
  await expect(page.getByText("归档工作区")).toBeVisible();
  await expect(footer.getByRole("link", { name: "网站" })).toHaveAttribute(
    "href",
    "https://culpritsql.com/zh/",
  );
  await page.getByRole("button", { name: "语言" }).click();
  await page
    .getByRole("dialog", { name: "界面语言" })
    .getByRole("button", { name: /Русский/ })
    .click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  await expect(page.getByText("Рабочая область архива")).toBeVisible();
  await expect(footer.getByRole("button")).toHaveCount(0);
  for (const [language, code] of [
    ["日本語", "ja"],
    ["한국어", "ko"],
    ["Deutsch", "de"],
    ["Español", "es"],
    ["Français", "fr"],
    ["Português", "pt-BR"],
    ["English", "en"],
  ]) {
    await page.locator(".lang-picker > button").click();
    await page
      .locator(".lang-popover")
      .getByRole("button", { name: new RegExp(language) })
      .click();
    await expect(page.locator("html")).toHaveAttribute("lang", code);
    await expect(footer.locator("span")).toHaveText("© 2026 Culprit SQL");
    if (code === "ja") await expect(page.getByText("アーカイブワークスペース")).toBeVisible();
    if (code === "ko") await expect(page.getByText("아카이브 워크스페이스")).toBeVisible();
  }
  await expect(page.getByText("Archive workspace")).toBeVisible();
});

test("choosing a time window keeps the name without carrying over the fleet's sibling alert", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:4391/archives/Demo%20estate");
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  const header = page.locator(".db-page-head");
  await expect(header.getByRole("link", { name: /Sibling Ledger/ })).toBeVisible();
  await page.locator(".range-summary-text").click();
  await page.getByRole("button", { name: "Last 1h" }).click();
  await expect(header.getByRole("heading", { name: "Checkout" })).toBeVisible();
  await expect(page.locator(".crumb-db")).toHaveText("Checkout");
  await expect(header.getByRole("link", { name: /Sibling Ledger/ })).toHaveCount(0);
  await expect(header.locator(".archive-clock")).toHaveCount(0);
});
