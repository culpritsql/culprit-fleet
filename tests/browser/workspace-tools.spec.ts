import { expect, test, type Page } from "@playwright/test";
import { around, resource } from "../../demo/estate";

const demo = "http://127.0.0.1:4391/";
const phone = { width: 320, height: 720 };
const connect = "Connect coding agent via MCP";

async function openMcp(page: Page) {
  await page.getByRole("button", { name: connect }).click();
  const panel = page.getByRole("dialog", { name: connect });
  await expect(panel.getByRole("button", { name: "Close MCP modal" })).toBeFocused();
  return panel;
}

test("keyboard jump follows the highlighted destination and returns focus", async ({ page }) => {
  await page.setViewportSize(phone);
  await page.goto(demo);
  const trigger = page.getByRole("button", { name: "Quick jump" });
  await trigger.click();
  const input = page.getByRole("combobox", { name: "Jump to database, region, view or theme" });
  await expect(input).toBeFocused();
  for (let count = 0; count < 17; count++) await input.press("ArrowDown");
  const current = page.getByRole("option", { selected: true });
  await expect(current).toBeInViewport({ ratio: 0.95 });
  expect(await input.getAttribute("aria-activedescendant")).toBe(await current.getAttribute("id"));
  await input.fill("not-a-destination");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page.getByText("No matching destinations.")).toBeVisible();
  await input.press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Control+k");
  await input.fill("eu-production");
  await input.press("Enter");
  await expect(page).toHaveURL(/archives\/eu-production/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const browserOnly of [false, true]) {
  test(
    "MCP uses the selected archive in " + (browserOnly ? "browser-only mode" : "the local service"),
    async ({ page }) => {
      const calls: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/mcp")) calls.push(request.postDataJSON().params.arguments.archive);
      });
      await page.setViewportSize(phone);
      await page.goto(demo + (browserOnly ? "?demo=1" : ""));
      const panel = await openMcp(page);
      const overflow = await panel
        .locator(".mcp-modal-body,.mcp-tabs,.mcp-endpoint-bar,.mcp-code-head")
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.className),
        );
      expect(overflow).toEqual([]);
      await expect(panel.locator(".mcp-code-box pre")).toBeInViewport();
      await panel.getByRole("button", { name: "Live Tester" }).click();
      const picker = panel.getByRole("combobox", { name: "Archive" });
      await picker.selectOption("jp-production");
      expect(calls).toEqual([]);
      await panel.getByRole("button", { name: "Call fleet_overview" }).click();
      await expect(panel.locator(".mcp-playground-out")).toContainText("jp-production");
      await picker.selectOption("eu-production");
      await expect(panel.locator(".mcp-playground-out")).toHaveCount(0);
      await panel.getByRole("button", { name: "Call fleet_overview" }).click();
      await expect(panel.locator(".mcp-playground-out")).toContainText("eu-production");
      expect(calls).toEqual(browserOnly ? [] : ["jp-production", "eu-production"]);
    },
  );
}

test("MCP uses only fleet grants and a canceled test cannot outlive the dialog", async ({ page }) => {
  await page.route("**/api/session", async (route) => {
    const session = await (await route.fetch()).json();
    const grants = session.access.archives;
    for (const name of Object.keys(grants)) {
      if (name === "eu-production") continue;
      grants[name].view_fleet = false;
      grants[name].resources = [{ selector: resource, label: "Checkout", inspect_evidence: true }];
    }
    await route.fulfill({ json: session });
  });
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, options) => {
      if (input !== "/mcp") return original(input, options);
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          document.body.dataset.testAborted = "true";
          reject(new DOMException("Canceled", "AbortError"));
        });
      });
    };
  });
  await page.goto(demo);
  const panel = await openMcp(page);
  await panel.getByRole("button", { name: "Live Tester" }).click();
  const picker = panel.getByRole("combobox", { name: "Archive" });
  await expect(picker.locator("option")).toHaveText(["eu-production"]);
  await panel.getByRole("button", { name: "Call fleet_overview" }).click();
  await expect(panel.getByRole("status")).toContainText("Sending request");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).toHaveAttribute("data-test-aborted", "true");
  await expect(page.getByRole("button", { name: connect })).toBeFocused();
});

test("MCP never claims a denied copy worked and keeps protocol errors visible", async ({ page }) => {
  await page.addInitScript(() => {
    let denied = true;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text: string) {
          if (denied) {
            denied = false;
            throw new DOMException("Permission denied", "NotAllowedError");
          }
          document.body.dataset.endpoint = text;
        },
      },
    });
  });
  await page.route("**/mcp", (route) =>
    route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, content: [{ type: "text", text: "Scope unavailable" }] },
      },
    }),
  );
  await page.goto(demo);
  const panel = await openMcp(page);
  await panel.getByRole("button", { name: "Copy endpoint" }).click();
  await panel.getByRole("button", { name: "Couldn’t copy" }).click();
  await expect(panel.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-endpoint", demo + "mcp");
  await panel.getByRole("button", { name: "Live Tester" }).click();
  await panel.getByRole("button", { name: "Call list_archives" }).click();
  await expect(panel.getByRole("alert")).toContainText("Scope unavailable");
});

test("saved investigations recover from a failed read, preserve scope and fit on mobile", async ({
  page,
}) => {
  await page.setViewportSize(phone);
  const [{ reference }] = await (await page.request.get(demo + "api/archive/connections")).json();
  await page.route("**/api/session", async (route) => {
    const session = await (await route.fetch()).json();
    await route.fulfill({ json: { ...session, saved_views_enabled: true } });
  });
  const bookmarks = Array.from({ length: 15 }, (_, i) => ({
    id: i + 1,
    title: "Workload review " + (i + 1),
    connection: reference,
    resource,
    around,
    view: "workload",
    incident: null,
  }));
  let denied = true;
  await page.route("**/api/workspace/saved", async (route) => {
    if (route.request().method() === "POST") {
      bookmarks.unshift({ id: 16, ...route.request().postDataJSON() });
      return route.fulfill({ status: 204 });
    }
    if (denied) {
      denied = false;
      return route.fulfill({ status: 503, body: "Storage offline" });
    }
    await route.fulfill({ json: bookmarks });
  });
  await page.route("**/api/workspace/saved/16", (route) => {
    expect(route.request().method()).toBe("DELETE");
    bookmarks.shift();
    return route.fulfill({ status: 204 });
  });
  const params = new URLSearchParams({
    around,
    namespace: resource.namespace_id,
    database: resource.database,
    revision: reference.revision,
  });
  await page.goto(
    demo + "archives/" + encodeURIComponent(reference.name) + "/investigate/workload?" + params,
  );
  const trigger = page.locator("details.saved > summary");
  await trigger.click();
  const menu = page.locator(".saved-menu");
  await expect(menu.getByRole("alert")).toHaveText("Storage offline");
  await menu.getByRole("button", { name: "Retry" }).click();
  await expect(menu.getByRole("link")).toHaveCount(15);
  await expect(menu).toBeInViewport({ ratio: 0.99 });
  const last = menu.getByRole("link").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 0.95 });
  await menu.getByLabel("Investigation name").fill("   Review copy   ");
  await menu.getByRole("button", { name: "Save", exact: true }).click();
  const saved = menu.getByRole("link", { name: /Review copy/ });
  await expect(saved).toBeVisible();
  expect(bookmarks[0]).toMatchObject({
    title: "Review copy",
    resource,
    view: "workload",
    connection: reference,
  });
  const url = new URL((await saved.getAttribute("href")) ?? "", demo);
  expect(url.searchParams.get("database")).toBe(resource.database);
  expect(url.searchParams.get("namespace")).toBe(resource.namespace_id);
  await menu.getByRole("button", { name: "Remove Review copy" }).click();
  await expect(saved).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
