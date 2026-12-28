import { expect, type Page } from "@playwright/test";
import { around, resource, view, workload } from "../../demo/estate";
import type { DerivedIncident } from "../../src/ui/archiveTypes";
import type { DiagnosticEvidenceRef } from "../../vendor/culprit/app/src/gen/DiagnosticEvidenceRef";
import { projectedArchive } from "./projectedArchive";

export const source = "b".repeat(64);
const before = (minutes: number) => new Date(Date.parse(around) - minutes * 60_000).toISOString();
export const period = { from: before(75), until: before(15) };
export const nativeQuery = (id: number) => ({
  query_id: String(id),
  qualifiers: { context: "main", generation: "1" },
});
export const nativePlan = (id: number) => ({
  plan_id: String(100 + id),
  query: nativeQuery(id),
  qualifiers: { compiled: "first" },
});

export function receipt(id: number): DiagnosticEvidenceRef {
  return {
    capture: { observation_id: "a".repeat(64), revision: null },
    source_scope_id: source,
    stream: "plan-definitions",
    native_key: { kind: "plan-definition", data: "plan-" + id },
    batch_id: "e".repeat(64),
    manifest_sha256: "f".repeat(64),
    record_id: "c".repeat(64),
    payload_sha256: "d".repeat(64),
    representation_version: 2,
    row_ordinal: id,
  };
}

export function affected(incident: DerivedIncident) {
  const item = incident.case.participants.entries[1].statements[0];
  if (item.kind !== "suffered") throw Error("The incident needs an affected statement.");
  return item.statement;
}

export function recordedIncident() {
  const incident = structuredClone(view.report.incidents[0]);
  const statement = affected(incident);
  const family = { kind: "text", schema: "dbo", text_digest: "0".repeat(64) } as const;
  statement.identity = { kind: "recorded", data: family };
  statement.history = {
    kind: "recorded",
    family: {
      id: family,
      basis: "verified-definition",
      differs_in: ["settings"],
      text_digest: family.text_digest,
      also_in_callers: false,
      omitted: null,
      members: [1, 2].map((id) => ({
        query: nativeQuery(id),
        object: null,
        plans: [nativePlan(id)],
        periods: [
          {
            interval: { native_id: "one-hour", ...period },
            intervals: 1,
            work: {
              extent: "exact",
              calls: 1,
              elapsed_ms: 1,
              longest_ms: 1,
              longest_normal_ms: 1,
              failed_calls: 0,
              cpu_ms: 1,
              totals: {
                rows: 1,
                logical_reads: 1,
                physical_reads: null,
                log_bytes: null,
                temporary_bytes: null,
                planning_ms: null,
                io_ms: null,
                waits: null,
              },
            },
          },
        ],
      })),
    },
    evidence: [receipt(1), receipt(2)],
  };
  return incident;
}

export function population() {
  const sample = workload.queries.find((query) => query.plan)!;
  return {
    source,
    ...period,
    plan_references: {
      "plan-1": receipt(1),
      "plan-2": receipt(2),
      "plan-3": receipt(3),
      "plan-4": receipt(4),
    },
    queries: [1, 2].map((id) => {
      const current = { ...nativePlan(id), plan_id: String(900 + id) };
      return {
        ...sample,
        id: "statement-" + id,
        native_identity: nativeQuery(id),
        plan: null,
        plan_id: "plan-" + (id + 2),
        native_plan_identity: current,
        plan_history: undefined,
        plans: [
          { ...sample.plans[0], id: "plan-" + (id + 2), native_identity: current },
          { ...sample.plans[0], id: "plan-" + id, native_identity: nativePlan(id) },
        ],
      };
    }),
  };
}

export async function publishedStatements(
  page: Page,
  options: Parameters<typeof projectedArchive>[1],
  sections = [population()],
  beforeRead?: () => Promise<void>,
) {
  const archive = await projectedArchive(page, options);
  const plans: DiagnosticEvidenceRef[] = [];
  let pages = 0;
  await page.route("**/api/archive/window", async (route) => {
    const { purpose, request, connection } = route.request().postDataJSON();
    if (purpose !== "workload") return route.fallback();
    pages++;
    expect(connection).toEqual(archive.reference);
    expect(request).toMatchObject({
      resource,
      window: period,
      view: "query-history",
      as_of: around,
      after: null,
    });
    await beforeRead?.();
    return route.fulfill({
      json: {
        published_view: "workload",
        data: { sections, intervals: 1, partial: false, unranked: 0 },
      },
    });
  });
  await page.route("**/api/archive/artifacts", async (route) => {
    const { connection, request } = route.request().postDataJSON();
    expect(connection).toEqual(archive.reference);
    expect(request).toMatchObject({ resource, full_payloads: false, text: { kind: "complete" } });
    expect(request.references).toHaveLength(1);
    const [reference] = request.references;
    plans.push(reference);
    const plan = workload.queries.find((query) => query.plan)!.plan;
    return route.fulfill({
      json: { records: [{ reference, artifacts: [{ kind: "plan", plan }] }] },
    });
  });
  await archive.open("incident", { from: before(10), until: around, asof: around });
  return { pages: () => pages, plans };
}
