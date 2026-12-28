import { expect, test, type Page } from "@playwright/test";
import { around, view } from "../../demo/estate";
import type { DerivedIncident } from "../../src/ui/archiveTypes";
import { projectedArchive } from "./projectedArchive";

const demo = "http://127.0.0.1:4391";

async function openCheckout(page: Page) {
  await page.goto(demo + "/?view=regions");
  await page
    .getByRole("article")
    .filter({ hasText: "United States" })
    .getByRole("link", { name: "Open fleet" })
    .click();
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  return page.locator("article.case");
}

test("a Live permalink and brief freeze the displayed incident and its publication clock", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: demo });
  const at = (seconds: number) => new Date(Date.parse(around) + seconds * 1000).toISOString();
  const time = (seconds: number) => at(seconds).slice(11, 19) + " UTC";
  await page.clock.setFixedTime(new Date(around));
  const archive = await projectedArchive(page, {
    includeIncident: true,
    changes: [
      {
        id: "setting",
        kind: "setting",
        source: "scans",
        minor: false,
        title: "Parallelism changed",
        after: at(-540),
        at: at(-300),
      },
      {
        id: "quota",
        kind: "throttle",
        source: "cloud",
        minor: false,
        title: "CPU throttled",
        at: at(-250),
        until: at(-90),
      },
    ],
  });
  await archive.open("incident", { last: "15m" });
  const panel = page.locator("article.case");
  await expect(panel).toBeVisible();
  await expect(panel).not.toContainText(/No DDL|Changes in window/);
  const changes = page.locator(".advisor-results li");
  const comparison = changes.filter({ hasText: "Parallelism changed" });
  await expect(comparison).toContainText("Between scans");
  await expect(comparison).toContainText(time(-540));
  await expect(comparison).toContainText(time(-300));
  const episode = changes.filter({ hasText: "CPU throttled" });
  await expect(episode).toContainText(time(-250));
  await expect(episode).toContainText(time(-90));
  await expect(episode).not.toContainText("Between scans");
  await page.clock.setFixedTime(new Date(at(45)));
  await page.locator(".live-pill").click();
  const link = panel.locator("a.permalink-chip");
  const href = async () => new URL((await link.getAttribute("href"))!, demo);
  await expect.poll(async () => (await href()).searchParams.get("asof")).toBe(at(45));
  const url = await href();
  const bounds = { from: at(45 - 900), until: at(45), asof: at(45) };
  expect(url.searchParams.has("last")).toBe(false);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    ...bounds,
    incident: view.report.incidents[0].entry.revision_id,
  });
  await panel.getByRole("button", { name: "Copy incident brief" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(url.href);
  await page.clock.setFixedTime(new Date(at(3600)));
  const before = archive.reads.length;
  await page.goto(url.href);
  await expect(panel).toBeVisible();
  await expect
    .poll(() => archive.reads.slice(before))
    .toEqual(
      expect.arrayContaining(
        ["incident", "answers", "timeline", "query-totals"].map((purpose) => ({ purpose, ...bounds })),
      ),
    );
});

test("a rejected clipboard write shows an error and allows retry", async ({ page }) => {
  const failures: Error[] = [];
  page.on("pageerror", (error) => failures.push(error));
  await page.addInitScript(() => {
    let denied = true;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText() {
          if (!denied) return;
          denied = false;
          throw new DOMException("Permission denied", "NotAllowedError");
        },
      },
    });
  });
  const panel = await openCheckout(page);
  const brief = panel.getByRole("button", { name: "Copy incident brief" });
  await brief.click();
  await expect(panel.getByRole("alert")).toContainText("Check clipboard access");
  await expect(brief).toHaveText("Copy brief");
  await brief.click();
  await expect(brief).toHaveText("Copied brief");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(failures).toEqual([]);
});

test("a known blocking session never promotes the affected query to responsible SQL", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: demo });
  const panel = await openCheckout(page);
  const answer = panel.locator('[data-attribution="actor-only"]');
  await expect(answer.getByRole("heading", { name: "Participants" })).toBeVisible();
  await expect(answer).toContainText("Session 112 waited for Session 84");
  await expect(answer).toContainText("high confidence");
  await expect(answer.locator('[data-statement-kind="suffered"]')).toContainText("Affected statement");
  await expect(answer.locator('[data-statement-kind="responsible"]')).toHaveCount(0);
  await panel.getByRole("button", { name: "Copy coding agent prompt" }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("Affected statement");
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain("Actor identified");
  expect(prompt).not.toContain("Responsible statement");
});

// The same SQL text can belong to a different query context. Only one of these statements has a matching plan.
function confirmOwner(incident: DerivedIncident) {
  const answer = incident.case;
  answer.status = "statement-confirmed";
  answer.confidence.reasons = [{ text: "The running task owns the resource." }];
  const [owner, waiter] = answer.participants.entries;
  const affected = waiter.statements[0];
  if (affected.kind !== "suffered" || affected.statement.history?.kind !== "exact") {
    throw new Error("Expected the archived checkout query.");
  }
  const history = structuredClone(affected.statement.history);
  history.query.qualifiers = { context: "another population" };
  const proofRow = { ...owner.evidence[0], row_ordinal: 9 };
  owner.statements = [
    {
      kind: "responsible",
      statement: {
        statement: { ...affected.statement, history },
        proof: { kind: "running-task" },
        relations: [{ when: owner.roles[0].when, request: null, transaction: null, held: null }],
        evidence: [proofRow],
      },
    },
  ];
  for (const ref of [incident.revision_reference, ...owner.evidence, ...waiter.evidence, proofRow]) {
    ref.manifest_sha256 = ref.record_id = ref.payload_sha256 = "withheld";
  }
}

test("statement proof keeps its source row and a similar query cannot borrow its execution plan", async ({
  page,
}) => {
  await page.route("**/api/archive/{incident,window}", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const report = json.published_view === "incidents" ? json.data : json.report ?? json.incidents;
    for (const incident of report?.incidents ?? []) confirmOwner(incident);
    await route.fulfill({ response, json });
  });
  const panel = await openCheckout(page);
  const answer = panel.locator('[data-attribution="statement-confirmed"]');
  await expect(answer).toContainText("The running task owns the resource.");
  const proved = answer.locator('[data-statement-kind="responsible"]');
  await expect(proved).toContainText("Responsible statement");
  await expect(
    answer.locator('[data-statement-kind="suffered"]').getByRole("button", { name: /Inspect SQL/ }),
  ).toBeVisible();
  await expect(proved.getByRole("button", { name: /Inspect/ })).toHaveCount(0);
  const evidence = panel.locator("[data-evidence-key]");
  await expect(evidence).toHaveCount(4);
  await expect(evidence.filter({ hasText: "row 9" })).toHaveCount(1);
  await expect(panel).not.toContainText("sha256:withheld");
});
