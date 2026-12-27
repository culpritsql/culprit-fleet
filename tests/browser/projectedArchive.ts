import { expect, type Page } from "@playwright/test";
import { around, resource, view } from "../../demo/estate";
import type { WarehouseConnectionRef } from "../../src/ui/api";
import type { AdvisorPage, PublishedChange } from "../../src/ui/publishedPages";

export const demo = "http://127.0.0.1:4391";
export async function demoReference(page: Page): Promise<WarehouseConnectionRef> {
  const [{ reference }] = await (await page.request.get(demo + "/api/archive/connections")).json();
  return reference;
}

export async function openInvestigation(
  page: Page,
  tab: string,
  range: Record<string, string>,
  connection?: WarehouseConnectionRef,
) {
  const reference = connection ?? (await demoReference(page));
  const params = new URLSearchParams({
    revision: reference.revision,
    namespace: resource.namespace_id,
    database: resource.database,
    around,
    ...range,
  });
  await page.goto(
    demo + "/archives/" + encodeURIComponent(reference.name) + "/investigate/" + tab + "?" + params,
  );
}

export type Read = { purpose: string; from: string; until: string; asof: string };

export async function projectedArchive(
  page: Page,
  options: {
    changes?: PublishedChange[];
    includeIncident?: boolean;
    beforeRead?: (request: Read) => Promise<void>;
  } = {},
) {
  const { changes = [], beforeRead } = options;
  const sample = await demoReference(page);
  const reference = { name: "timeline-region", revision: "a".repeat(64) };
  const session = await (await page.request.get(demo + "/api/session")).json();
  session.access.archives = { [reference.name]: session.access.archives[sample.name] };
  await page.route("**/api/session", (route) => route.fulfill({ json: session }));
  await page.route("**/api/archive/connections", (route) =>
    route.fulfill({ json: [{ reference, projected: true }] }),
  );

  const reads: Read[] = [];
  await page.route("**/api/archive/{incident,window}", async (route) => {
    const body = route.request().postDataJSON();
    const incident = route.request().url().endsWith("/incident");
    const purpose = incident ? "incident" : (body.purpose ?? "verified");
    const { window, as_of, resource: selected } = incident ? body : body.request;
    expect(body.connection).toEqual(reference);
    expect(selected).toEqual(resource);
    const read = { purpose, from: window.from, until: window.until, asof: as_of };
    reads.push(read);
    await beforeRead?.(read);
    if (incident) {
      expect(body).toEqual({ connection: reference, resource, window, as_of });
      const { report } = structuredClone(view);
      report.from = window.from;
      report.until = window.until;
      report.recorded_before = as_of;
      report.discovery_complete = true;
      if (!options.includeIncident) {
        report.incidents = [];
        report.history.entries = [];
      }
      return route.fulfill({ json: { report, analysis_limitations: [] } });
    }
    if (purpose === "verified") {
      expect(body.purpose).toBeUndefined();
      const response = await route.fetch({ postData: { ...body, connection: sample } });
      return route.fulfill({ response });
    }
    if (purpose === "timeline" || purpose === "resources") {
      expect(body.request.view).toBe("compatible-workload");
      return route.fulfill({
        json: {
          published_view: "signals",
          database_name: "Checkout",
          data: {
            coverage: [],
            deadlocks: [],
            partial: false,
            telemetry: {
              resources: [],
              wait_intervals: [],
              deadlocks: [],
              replication: [],
              activity: [],
            },
          },
        },
      });
    }
    expect(purpose).toBe("answers");
    expect(body.request.view).toBe("published-answers");
    const data: AdvisorPage = {
      recorded_at: as_of,
      partial: false,
      findings_assessed: true,
      findings_incomplete: false,
      findings_total: 0,
      inactive_findings: 0,
      findings: [],
      changes_compared: true,
      changes_incomplete: false,
      changes_total: changes.length,
      changes,
    };
    return route.fulfill({ json: { published_view: "advisors", data } });
  });
  return {
    reference,
    reads,
    open: (tab: string, range: Record<string, string>) => openInvestigation(page, tab, range, reference),
  };
}
