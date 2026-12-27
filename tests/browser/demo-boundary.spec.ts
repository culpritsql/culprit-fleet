import { expect, test, type Page } from "@playwright/test";

const service = "http://127.0.0.1:4391/";
const browserOnly = service + "?demo=1";

function serviceReads(page: Page) {
  const paths: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") || path === "/mcp") paths.push(path);
  });
  return paths;
}

async function expectDemo(page: Page) {
  await expect(page.getByRole("button", { name: "Interactive Demo" })).toBeVisible();
  await expect(page.locator("article.region-card dl")).toHaveCount(3);
}

test("Home and browser history keep the browser demo offline", async ({ page }) => {
  const reads = serviceReads(page);
  await page.goto(browserOnly);
  await expectDemo(page);
  await page.getByRole("link", { name: "Open fleet" }).first().click();
  await expect(page).toHaveURL(/\/archives\/[^?]+\?demo=1$/);
  const fleet = page.url();
  const home = page.locator("a.brand");
  await expect(home).toHaveAttribute("href", "/?demo=1");
  await home.click();
  await expect(page).toHaveURL(browserOnly);
  await expectDemo(page);
  await page.goBack();
  await expect(page).toHaveURL(fleet);
  await page.goForward();
  await expectDemo(page);
  expect(reads).toEqual([]);
});

test("a same-origin link out of the demo starts a fresh service session", async ({ page }) => {
  const reads = serviceReads(page);
  await page.goto(browserOnly);
  await expectDemo(page);
  expect(reads).toEqual([]);

  // Exercise an explicit service destination through the app's SPA click handler.
  const home = page.locator("a.brand");
  await home.evaluate((link) => link.setAttribute("href", "/"));
  await home.click();
  await expect(page).toHaveURL(service);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.locator("article.region-card dl")).toHaveCount(3);
  expect(reads[0]).toBe("/api/session");
  expect(reads).toContain("/api/archive/connections");
});

test("Back into a browser-only entry from an older tab discards service state", async ({ page }) => {
  await page.goto(service);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.locator("article.region-card dl")).toHaveCount(3);
  const reads = serviceReads(page);
  // Recreate a mixed-mode history stack without a document navigation.
  await page.evaluate(() => {
    history.replaceState(null, "", "/?demo=1");
    history.pushState(null, "", "/");
    history.back();
  });
  await expect(page).toHaveURL(browserOnly);
  await expectDemo(page);
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  expect(reads).toEqual([]);
});
