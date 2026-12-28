import { expect, test } from "@playwright/test";
import type { AdvisorPage } from "../../src/ui/publishedPages";
import { demo } from "./projectedArchive";
import {
  affected,
  nativePlan,
  nativeQuery,
  period,
  population,
  publishedStatements,
  receipt,
  recordedIncident,
} from "./recordedStatements";

type Finding = AdvisorPage["findings"][number];

function update(id: number, column: string) {
  const title = "An update of orders accounts for database time";
  const label = "UPDATE orders SET " + column + " = @value";
  const text = "(@value int)" + label;
  const statement = affected(recordedIncident());
  statement.sql = { state: "available", text, sha256: "withheld", redaction_version: 1 };
  const history = statement.history;
  if (history?.kind !== "recorded") throw Error("Expected a recorded query");
  history.family.members = [history.family.members[id - 1]];
  history.evidence = [receipt(id)];
  const finding: Finding = {
    id: String(id),
    category: "Queries",
    severity: "high",
    title,
    summary: "The query spent time waiting.",
    action: "Investigate the wait.",
    verification: [],
    statements: {
      status: "unestablished",
      entries: [{ label, item: { kind: "suffered", statement } }],
    },
  };
  return { text, label, finding, statement, history };
}

function sampledUpdate(id: number) {
  const updateCase = update(id, "version");
  const { finding, history, statement, label } = updateCase;
  const definition = {
    ...receipt(id),
    stream: "query-definitions" as const,
    native_key: { kind: "query-definition" as const, data: "statement-" + id },
  };
  history.evidence = [definition, { ...receipt(id), stream: "query-runtime" }];
  const sampled = structuredClone(statement);
  sampled.identity = { kind: "query-history", data: nativeQuery(id) };
  sampled.observed_at = period.from;
  sampled.sql = { state: "available", text: label, sha256: "withheld", redaction_version: 1 };
  const exact = {
    kind: "exact" as const,
    query: nativeQuery(id),
    plans: [{ identity: nativePlan(id), link: "running" as const, plan_hash: null }],
    evidence: [structuredClone(definition), receipt(id)],
  };
  sampled.history = exact;
  const entries = finding.statements!.entries;
  entries.unshift({ item: { kind: "suffered", statement: sampled }, label });
  return { ...updateCase, entries, sampled, exact };
}

test("a sampled request and the same measured plan share one precise drill-down in either order", async ({
  page,
}) => {
  const first = sampledUpdate(1);
  const second = sampledUpdate(2);
  second.entries.reverse();
  second.statement.sql = { state: "unavailable", reason: "not-collected" };
  const section = population();
  section.queries[0].text = first.text;
  section.queries[1].text = second.text;
  const { pages, plans } = await publishedStatements(
    page,
    {
      findings: [first.finding, second.finding],
    },
    [section],
  );
  const rows = page.locator(".advisor-results > li");
  const links = rows.getByRole("button", { name: /Inspect SQL & plan/ });
  await expect(links).toHaveCount(2);
  expect(pages()).toBe(0);
  for (const id of [1, 2]) {
    const link = rows.nth(id - 1).getByRole("button", { name: /Inspect SQL & plan/ });
    await expect(link).toHaveCount(1);
    await expect(link.locator("code")).toHaveText(first.label);
    await link.click();
    const drawer = page.getByRole("dialog", { name: "Statement inspector" });
    await expect(drawer).toContainText("Plan observed on this request");
    await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
    await page.keyboard.press("Escape");
  }
  expect(pages()).toBe(1);
  expect(plans).toEqual([receipt(1), receipt(2)]);
});

test("matching labels cannot merge different evidence, plan variants, roles or time periods", async ({
  page,
}) => {
  const examples = Array.from({ length: 5 }, (_, i) => {
    const item = sampledUpdate(1);
    item.finding.id = String(i);
    return item;
  });
  const [revision, variant, role, time, plan] = examples;
  revision.exact.evidence[0].capture.observation_id = "9".repeat(64);
  variant.exact.plans[0].identity.qualifiers.compiled = "second";
  role.entries[0].item = { kind: "previous", statement: role.sampled };
  time.sampled.observed_at = period.until;
  plan.exact.plans[0].identity.plan_id = "202";
  await publishedStatements(page, { findings: examples.map(({ finding }) => finding) });
  const rows = page.locator(".advisor-results > li");
  await expect(rows).toHaveCount(examples.length);
  for (const row of await rows.all()) {
    await expect(row.getByRole("button", { name: /Inspect SQL & plan/ })).toHaveCount(2);
  }
});

test("findings with the same title open their own SQL and historical plan on demand", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: demo });
  const first = update(1, "version");
  const second = update(2, "order_sequence");
  const section = population();
  section.queries[0].text = first.text;
  section.queries[1].text = second.text;
  const { pages, plans } = await publishedStatements(
    page,
    { findings: [first.finding, second.finding] },
    [section],
  );
  const rows = page.locator(".advisor-results > li");
  const open = rows.nth(1).getByRole("button", {
    name: "Inspect SQL & plan · Statement 2 · Plan ID 102 · Affected statement",
  });
  await expect(rows.first().locator("code")).toHaveText(first.label);
  await expect(open.locator("code")).toHaveText(second.label);
  expect(pages()).toBe(0);
  expect(plans).toHaveLength(0);

  await open.click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Plan ID 102" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await drawer.getByRole("button", { name: "Copy SQL" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(second.text);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await rows
    .first()
    .getByRole("button", { name: /Inspect SQL & plan/ })
    .click();
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  expect(pages()).toBe(1);
  expect(plans).toEqual([receipt(2), receipt(1)]);
});

test("a later capture with matching native IDs cannot supply a finding's plan", async ({
  page,
}) => {
  const { finding, text } = update(1, "version");
  const section = population();
  section.queries[0].text = text;
  section.plan_references["plan-1"].capture.observation_id = "9".repeat(64);
  const { plans } = await publishedStatements(page, { findings: [finding] }, [section]);
  await page.getByRole("button", { name: /Inspect SQL & plan/ }).click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer).toContainText("No unique matching plan");
  await expect(drawer.locator(".drawer-band-sql")).toContainText("version");
  await expect(drawer.getByRole("button", { name: "Copy SQL" })).toBeVisible();
  expect(plans).toHaveLength(0);
});

test("a shared hash can show the published SQL but cannot imply a plan or query ID", async ({
  page,
}) => {
  const { finding, history } = update(1, "version");
  history.family.basis = "query-hash-only";
  const { pages, plans } = await publishedStatements(page, { findings: [finding] });
  const button = page.getByRole("button", { name: "Inspect SQL · Statement · Affected statement" });
  await expect(button).not.toContainText("Plan ID");
  await button.click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-sql-flat")).toContainText("version");
  await expect(drawer.getByRole("button", { name: "Copy SQL" })).toBeVisible();
  expect(pages()).toBe(0);
  expect(plans).toHaveLength(0);
});

test("advice alone does not become an offending query", async ({ page }) => {
  const { finding, statement } = update(1, "version");
  statement.sql = { state: "unavailable", reason: "not-collected" };
  statement.history = null;
  finding.action = "CREATE INDEX on orders";
  const { pages, plans } = await publishedStatements(page, { findings: [finding] });
  const row = page.locator(".advisor-results > li").first();
  await row.getByText("Recommended action").click();
  await expect(row).toContainText(finding.action);
  await expect(row.getByRole("button", { name: /Inspect SQL/ })).toHaveCount(0);
  expect(pages()).toBe(0);
  expect(plans).toHaveLength(0);
});

function measuredUpdate() {
  const { finding, statement, text } = update(1, "version");
  statement.identity = { kind: "query-history", data: nativeQuery(1) };
  statement.history = null;
  const section = population();
  const query = section.queries[0];
  query.text = text;
  const definition = receipt(1);
  definition.stream = "query-definitions";
  definition.native_key = { kind: "query-definition", data: query.id };
  const runtime = receipt(2);
  runtime.stream = "query-runtime";
  runtime.native_key = { kind: "runtime", data: { id: "run", qualifiers: {} } };
  finding.statements = {
    status: "statement-confirmed",
    entries: [
      {
        item: {
          kind: "responsible",
          statement: {
            statement,
            proof: { kind: "measured-work" },
            evidence: [runtime, definition],
            relations: [
              {
                when: { kind: "measured", ...period },
                request: null,
                transaction: null,
                held: null,
              },
            ],
          },
        },
      },
    ],
  };
  return { finding, section, query };
}

test("a measured query with several plans waits for a choice instead of opening the current plan", async ({
  page,
}) => {
  const { section, finding } = measuredUpdate();
  const { plans } = await publishedStatements(page, { findings: [finding] }, [section]);
  await page.getByRole("button", { name: /Inspect SQL & runtime · Statement 1/ }).click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.getByText("Choose a plan ID to view its diagram.")).toBeVisible();
  const historical = drawer.getByRole("button", { name: "Plan ID 101" });
  await expect(historical).toHaveAttribute("aria-pressed", "false");
  await expect(drawer.getByRole("button", { name: "Plan ID 901" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(plans).toHaveLength(0);
  await historical.click();
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  expect(plans).toEqual([receipt(1)]);
});

test("a measurement opens its single recorded plan for the matching definition", async ({
  page,
}) => {
  const { section, finding, query } = measuredUpdate();
  query.plans = [query.plans[0]];
  const { plans } = await publishedStatements(page, { findings: [finding] }, [section]);
  await page.getByRole("button", { name: /Inspect SQL & runtime · Statement 1/ }).click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
  await expect(drawer).toContainText("Responsible for measured work");
  expect(plans).toEqual([receipt(3)]);
});

test("the same query ID under a different definition cannot resolve a measurement", async ({
  page,
}) => {
  const { section, finding, query } = measuredUpdate();
  query.id = "different-definition";
  const { plans } = await publishedStatements(page, { findings: [finding] }, [section]);
  await page.getByRole("button", { name: /Inspect SQL & runtime/ }).click();
  const drawer = page.getByRole("dialog", { name: "Statement inspector" });
  await expect(drawer).toContainText("No unique matching plan");
  await expect(drawer.locator(".drawer-band-sql")).toContainText("version");
  expect(plans).toHaveLength(0);
});

test("mobile triage can read the SQL and leave while query history is still loading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "dark" });
  const { promise, resolve } = Promise.withResolvers<void>();
  const { finding, label } = update(1, "fulfillment_sequence");
  const { plans, pages } = await publishedStatements(
    page,
    { findings: [finding] },
    undefined,
    () => promise,
  );
  const open = page.getByRole("button", { name: /Inspect SQL & plan/ });
  await expect(open.locator("code")).toHaveText(label);
  expect(await open.evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  const aborted = page.waitForEvent("requestfailed", {
    predicate: (request) =>
      request.url().endsWith("/api/archive/window") &&
      request.postDataJSON().purpose === "workload",
  });
  try {
    await open.click();
    await expect.poll(pages).toBe(1);
    const drawer = page.getByRole("dialog", { name: "Statement inspector" });
    await expect(drawer.locator(".drawer-band-sql")).toContainText("fulfillment_sequence");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
  } finally {
    resolve();
  }
  await aborted;
  await page.getByRole("link", { name: "Resources & waits", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Statement inspector" })).toHaveCount(0);
  expect(plans).toHaveLength(0);
});
