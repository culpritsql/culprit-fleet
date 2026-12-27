import { expect, test, type Page } from "@playwright/test";
import type { DerivedIncident } from "../../src/ui/archiveTypes";

const demo = "http://127.0.0.1:4391";

async function openCheckout(page: Page) {
  await page.goto(demo + "/?view=regions");
  await page.getByRole("article").filter({ hasText: "United States" })
    .getByRole("link", { name: "Open fleet" }).click();
  await page.getByRole("link", { name: "Checkout", exact: true }).click();
  return page.locator("article.case");
}

test("a known blocking session never promotes the affected query to responsible SQL", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: demo });
  const panel = await openCheckout(page);
  const answer = panel.locator('[data-attribution="actor-only"]');
  await expect(answer.getByRole("heading", { name: "Participants" })).toBeVisible();
  await expect(answer).toContainText("Session 112 waited for Session 84");
  await expect(answer).toContainText("high confidence");
  await expect(answer.locator('[data-statement-kind="suffered"]')).toContainText("Affected statement");
  await expect(answer.locator('[data-statement-kind="responsible"]')).toHaveCount(0);
  await panel.getByRole("button", { name: "Copy coding agent prompt" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("Affected statement");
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
  owner.statements = [{
    kind: "responsible",
    statement: {
      statement: { ...affected.statement, history },
      proof: { kind: "running-task" },
      relations: [{ when: owner.roles[0].when, request: null, transaction: null, held: null }],
      evidence: [proofRow],
    },
  }];
  for (const ref of [incident.revision_reference, ...owner.evidence, ...waiter.evidence, proofRow]) {
    ref.manifest_sha256 = ref.record_id = ref.payload_sha256 = "withheld";
  }
}

test("statement proof keeps its source row and a similar query cannot borrow its execution plan", async ({ page }) => {
  await page.route("**/api/archive/{incident,window}", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const report = json.report ?? json.incidents;
    for (const incident of report.incidents) confirmOwner(incident);
    await route.fulfill({ response, json });
  });
  const panel = await openCheckout(page);
  const answer = panel.locator('[data-attribution="statement-confirmed"]');
  await expect(answer).toContainText("The running task owns the resource.");
  const proved = answer.locator('[data-statement-kind="responsible"]');
  await expect(proved).toContainText("Responsible statement");
  await expect(answer.locator('[data-statement-kind="suffered"]').getByRole("button", { name: /Inspect SQL/ })).toBeVisible();
  await expect(proved.getByRole("button", { name: /Inspect/ })).toHaveCount(0);
  const evidence = panel.locator("[data-evidence-key]");
  await expect(evidence).toHaveCount(4);
  await expect(evidence.filter({ hasText: "row 9" })).toHaveCount(1);
  await expect(panel).not.toContainText("sha256:withheld");
});
