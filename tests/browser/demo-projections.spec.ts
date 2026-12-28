import { expect, test } from "@playwright/test";
import { resource, rows, view, workload } from "../../demo/estate";
import type { Rankings } from "../../src/ui/publishedPages";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";

const demo = "http://127.0.0.1:4392";

test("the public demo opens only the archived plan identified by the requested receipt", async ({
  request,
}) => {
  const [{ reference: connection, projected }] = await (
    await request.get(demo + "/api/archive/connections")
  ).json();
  expect(projected).toBe(true);
  async function read(purpose: string, selected = resource) {
    const response = await request.post(demo + "/api/archive/window", {
      data: {
        connection,
        purpose,
        request: {
          resource: selected,
          window: { from: view.report.from, until: view.report.until },
          as_of: view.report.recorded_before,
          view: "query-history",
          page_rows: 8,
          after: null,
        },
      },
    });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const reply = await read("workload");
  expect(reply.published_view).toBe("workload");
  const section = (reply.data as Rankings).sections[0];
  expect(section.queries.every((q) => q.plan === null && !q.plan_history)).toBe(true);
  const receipts = section.plan_references;
  expect(receipts["47"]).toBeUndefined();
  expect(receipts["8"]).toBeUndefined();
  const definition = async (references: DiagnosticEvidenceRef[], selected = resource) => {
    const response = await request.post(demo + "/api/archive/artifacts", {
      data: {
        connection,
        request: {
          resource: selected,
          references,
          text: { kind: "complete" },
          expected_sql_sha256: null,
          full_payloads: false,
        },
      },
    });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const expected = ["281", "9", "plan-4189", "plan-4102"];
  const plans = await definition(expected.map((id) => receipts[id]));
  expect(plans.gaps).toHaveLength(0);
  expect(plans.records).toHaveLength(expected.length);
  for (const [index, id] of expected.entries()) {
    const record = plans.records[index];
    expect(record.reference).toEqual(receipts[id]);
    const measured =
      workload.queries.find((q) => q.plan_id === id)?.plan ??
      workload.queries.find((q) => q.plan_history?.captured_plan_id === id)?.plan_history
        ?.captured_plan;
    expect(measured).toBeTruthy();
    expect(record.artifacts).toHaveLength(1);
    expect(record.artifacts[0].kind).toBe("plan");
    expect(record.artifacts[0].plan.statement).toEqual(measured!.statement);
    expect(record.artifacts[0].plan.root).toEqual(measured!.root);
  }
  const other = rows.find((row) => row.engine === "postgres")!.selector;
  const unknown = await definition([{ ...receipts["281"], native_key: receipts["9"].native_key }]);
  expect(unknown.records).toHaveLength(0);
  expect(unknown.gaps).toHaveLength(1);
  expect((await definition([receipts["281"]], other)).records).toHaveLength(0);
  expect((await read("query-totals", other)).data.intervals).toHaveLength(0);
  expect((await read("query-totals")).data.intervals.length).toBeGreaterThan(1);
});

test("an earlier published revision does not borrow the later outcome or evidence", async ({
  request,
}) => {
  const [{ reference: connection }] = await (
    await request.get(demo + "/api/archive/connections")
  ).json();
  const { from, until, recorded_before, history } = view.report;
  const [first, , resolved] = history.entries;
  const read = async (as_of: string, revision?: string) => {
    const response = await request.post(demo + "/api/archive/window", {
      data: {
        connection,
        purpose: "incident-index",
        incident_revision: revision,
        request: {
          resource,
          window: { from, until },
          as_of,
          view: "published-answers",
          page_rows: 8,
          after: null,
        },
      },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).data;
  };
  const page = await read(recorded_before);
  expect(page.incidents[0].entry.revision_id).toBe(resolved.revision_id);
  expect(page.incidents[0].case.impact.waiting.requests).toBe(3);
  expect(page.earlier[resolved.revision_id]).toHaveLength(2);
  for (const earlier of [
    await read(recorded_before, first.revision_id),
    await read(first.recorded_at),
  ]) {
    const [item] = earlier.incidents;
    expect(item.entry.lifecycle).toBe("active");
    expect(item.revision_reference.native_key.data.key).toBe(first.revision_id);
    expect(item.messages.next_step.text).toBe(first.next_step);
    expect(item.case.impact.waiting).toBeNull();
    expect(item.case.participants.entries).toEqual([]);
    expect(item.case.status).toBe("unestablished");
    expect(item.developer_action).toBe("");
    expect(earlier.earlier[first.revision_id]).toEqual([]);
  }
});

for (const offline of [false, true]) {
  test(
    (offline ? "static" : "HTTP") + " demo opens the finding's SQL and plan on demand",
    async ({ page }) => {
      const requests: string[] = [];
      page.on("request", (r) => {
        if (r.url().includes("/api/")) requests.push(new URL(r.url()).pathname);
      });
      await page.goto(demo + (offline ? "/?demo=1" : "/?view=regions"));
      await page.getByRole("link", { name: "Open fleet" }).first().click();
      await page.getByRole("link", { name: "Checkout", exact: true }).click();
      const statement = page.locator(".finding-statement").filter({ hasText: "Statement 249" });
      await expect(statement).toBeVisible();
      expect(requests).not.toContain("/api/archive/artifacts");
      await statement.click();
      await expect(page.locator(".drawer-plan-stage .pv-root .pc-top").first()).toBeVisible();
      await expect(page.getByRole("dialog")).toContainText("shop.orders");
      if (offline) expect(requests).toEqual([]);
      else expect(requests.filter((path) => path === "/api/archive/artifacts")).toHaveLength(1);
    },
  );
}
