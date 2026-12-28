import { expect, test, type Page } from "@playwright/test";
import { around, view } from "../../demo/estate";
import type { DerivedIncident } from "../../src/ui/archiveTypes";
import { demo, openInvestigation, projectedArchive } from "./projectedArchive";

const at = (seconds: number) => new Date(Date.parse(around) - seconds * 1000).toISOString();
const range = { from: at(7200), until: around, asof: around };
const id = (n: number) => n.toString(16).padStart(64, "0");

// These two ordinals are indistinguishable as JavaScript numbers. The final
// revision also has an earlier analysis timestamp and arrives out of order.
const revisions = ["1", "3", "7", "9", "10", "20", "9007199254740992", "9007199254740993"];

function revision(position: number): DerivedIncident {
  const item = structuredClone(view.report.incidents[0]);
  item.analysis_id = id(200 + position);
  item.victim_summary = "Observation " + position;
  Object.assign(item.entry, {
    episode_id: id(100),
    controller_version: 1,
    revision_id: id(position + 1),
    revision: revisions[position],
    previous_revision: revisions[position - 1] ?? null,
    predecessor_selected: true,
    first_seen_at: at(3800),
    last_seen_at: at(3600 - position),
    recorded_at: at(100 + position),
    lifecycle: position === 7 ? "resolved" : "active",
  });
  item.revision_reference.record_id = id(300 + position);
  const native = item.revision_reference.native_key;
  if (native.kind === "operational") native.data.key = item.entry.revision_id;
  return item;
}

async function serveHistory(
  page: Page,
  incidents: DerivedIncident[],
  incomplete = false,
  history = incidents,
) {
  const { report } = structuredClone(view);
  Object.assign(report, {
    incidents,
    from: range.from,
    until: range.until,
    recorded_before: range.asof,
    discovery_complete: !incomplete,
    gaps: incomplete ? [{ kind: "candidate-limit" }] : [],
  });
  report.history.entries = history.map((item) => item.entry).reverse();
  report.history.selected_read_complete = !incomplete;
  const reads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/archive/")) reads.push(path);
  });
  await page.route("**/api/archive/incident", (route) =>
    route.fulfill({ json: { report, analysis_limitations: [] } }),
  );
  await page.route("**/api/archive/window", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.incidents = report;
    data.published = [];
    data.telemetry.deadlocks = [];
    return route.fulfill({ json: data });
  });
  return reads;
}

test("eight revisions have one case, marker and timeline entry, with exact earlier links", async ({
  page,
}) => {
  const reads = await serveHistory(page, [6, 1, 7, 0, 4, 2, 5, 3].map(revision));
  await openInvestigation(page, "incident", range);
  const card = page.locator("article.case");
  const marker = page.locator("a.corr-marker.kind-incident");
  const tabs = page.getByRole("navigation", { name: "Database views" });
  await expect(card).toHaveCount(1);
  await expect(card.locator(".lead")).toHaveText("Observation 7");
  await expect(tabs.locator(".tab-badge")).toHaveText("1");
  await expect(tabs.locator(".tab-badge-danger")).toHaveCount(0);
  await expect(page.locator(".situation-banner").getByText("Recovered", { exact: true })).toBeVisible();
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveAttribute("href", new RegExp("incident=" + id(8)));

  const history = page.locator(".episode-history");
  await expect(history.locator("summary")).toContainText("Visible revisions (8)");
  await expect(history.locator("li")).toHaveCount(0);
  const initialReads = reads.length;
  await history.locator("summary").click();
  await expect(history.locator("li")).toHaveCount(8);
  await expect(history.locator("li > :first-child")).toHaveText(
    [...revisions].reverse().map((ordinal) => "Revision #" + ordinal),
  );
  expect(reads.length).toBe(initialReads);
  const earlier = history.getByRole("link", { name: "Revision #9", exact: true });
  const href = new URL((await earlier.getAttribute("href"))!, demo);
  expect(Object.fromEntries(href.searchParams)).toMatchObject({ ...range, incident: id(4) });
  await earlier.click();
  await expect(card.locator(".lead")).toHaveText("Observation 3");
  await expect(page.getByText("Viewing an earlier revision")).toBeVisible();
  await expect(page.locator(".situation-banner")).toHaveCount(0);
  await page.reload();
  await expect(card.locator(".lead")).toHaveText("Observation 3");
  await expect(card.locator(".permalink-chip")).toHaveAttribute(
    "href",
    new RegExp("incident=" + id(4)),
  );
  await history.getByRole("link", { name: "Latest visible revision" }).click();
  await expect(card.locator(".lead")).toHaveText("Observation 7");

  await tabs.getByRole("link", { name: "Timeline & coverage" }).click();
  await expect(marker).toHaveCount(1);
  const stream = page.locator(".timeline-stream-item");
  await expect(stream).toHaveCount(1);
  await expect(stream.locator(".case-meta-pill")).toHaveText("Revision #" + revisions[7]);
  await stream.locator("summary").click();
  await expect(stream.locator(".episode-history li")).toHaveCount(8);
  await stream.getByRole("link", { name: "Revision #10", exact: true }).click();
  await expect(card.locator(".lead")).toHaveText("Observation 4");
  expect(reads).not.toContain("/api/archive/artifacts");
});

test("matching titles and clocks cannot merge different targets, episodes or controller versions", async ({
  page,
}) => {
  const rows = [revision(0), revision(7)];
  const distinct = [
    { target_id: id(30) },
    { scope_id: id(31) },
    { episode_id: id(32) },
    { controller_version: 2 },
  ];
  for (const [offset, identity] of distinct.entries()) {
    const other = revision(0);
    Object.assign(other.entry, identity, { revision_id: id(40 + offset) });
    rows.push(other);
  }
  await serveHistory(page, rows);
  await openInvestigation(page, "incident", range);
  await expect(page.locator("article.case")).toHaveCount(5);
  await expect(page.locator(".tabs .tab-badge-danger")).toHaveText("5");
  await expect(page.locator(".situation-banner")).toContainText("Active incidents (4)");
  await expect(page.locator(".episode-history summary")).toHaveCount(1);
  await expect(page.locator(".corr-marker b")).toHaveText("5");
});

test("a bounded history keeps its coverage warning and never substitutes the newest for a missing pin", async ({
  page,
}) => {
  await serveHistory(page, [revision(0), revision(7)], true);
  await openInvestigation(page, "incident", range);
  await expect(page.locator("article.case .lead")).toHaveText("Observation 7");
  await expect(page.getByText(/Some incidents may be missing/)).toBeVisible();
  await expect(page.locator(".situation-banner")).toHaveCount(0);
  await expect(page.locator(".episode-history summary")).toContainText("Visible revisions (2)");
  await openInvestigation(page, "incident", { ...range, incident: id(2) });
  await expect(
    page.getByText("This incident revision was not returned for this window."),
  ).toBeVisible();
  await expect(page.locator("article.case")).toHaveCount(0);
});

test("a history-only revision keeps its own evidence without an invented case link", async ({
  page,
}) => {
  const prior = revision(0);
  const latest = revision(1);
  prior.entry.original = prior.revision_reference;
  latest.entry.original = latest.revision_reference;
  await serveHistory(page, [latest], false, [latest, prior]);
  const receipts: string[] = [];
  await page.route("**/api/archive/artifacts", (route) => {
    const query = route.request().postDataJSON().request;
    receipts.push(query.references[0].record_id);
    return route.fulfill({ json: { query, records: [], gaps: [], qualifications: [] } });
  });
  await openInvestigation(page, "timeline", range);
  const stream = page.locator(".timeline-stream-item");
  await expect(stream).toHaveCount(1);
  await stream.locator("summary").click();
  const old = stream.locator(".episode-history li").filter({ hasText: "Revision #1" });
  await expect(old).toBeVisible();
  await expect(old.getByRole("link")).toHaveCount(0);
  expect(receipts).toEqual([]);
  await old.getByRole("button", { name: "Inspect revision 1" }).click();
  await expect(page.getByText("No original record was returned.")).toBeVisible();
  const receipt = page.locator(".timeline-evidence-drawer .case-meta-pill");
  await expect(receipt).toHaveText("Revision #1");
  expect(receipts).toEqual([prior.revision_reference.record_id]);
  await page.getByRole("button", { name: "Close evidence" }).click();
  await stream.getByRole("button", { name: "Inspect revision 3" }).click();
  await expect(page.getByText("No original record was returned.")).toBeVisible();
  await expect(receipt).toHaveText("Revision #3");
  expect(receipts).toEqual([
    prior.revision_reference.record_id,
    latest.revision_reference.record_id,
  ]);
});

test("a compact ADX history loads only the selected earlier case at the saved cutoff", async ({
  page,
}) => {
  const versions = revisions.map((_, i) => revision(i));
  const head = versions.at(-1)!;
  const earlier = versions
    .slice(0, -1)
    .reverse()
    .map(({ entry }) => ({
      revision_id: entry.revision_id,
      revision: entry.revision,
      lifecycle: entry.lifecycle,
      recorded_at: entry.recorded_at,
    }));
  const requests: (string | undefined)[] = [];
  const { open, reads } = await projectedArchive(page, {
    incidentIndex: (requested) => {
      requests.push(requested);
      const older = versions.filter((v) => v !== head && v.entry.revision_id === requested);
      return { incidents: [head, ...older], earlier: { [head.entry.revision_id]: earlier } };
    },
  });
  await open("incident", range);
  const card = page.locator("article.case");
  const history = page.locator(".episode-history");
  await expect(card.locator(".lead")).toHaveText("Observation 7");
  await history.locator("summary").click();
  await expect(history.locator("li")).toHaveCount(8);
  expect(requests).toEqual([undefined]);
  await history.getByRole("link", { name: "Revision #1", exact: true }).click();
  await expect(card.locator(".lead")).toHaveText("Observation 0");
  await expect(card).toHaveCount(1);
  await expect(page.getByText("Viewing an earlier revision")).toBeVisible();
  expect(requests).toEqual([undefined, id(1)]);
  await page.reload();
  await expect(card.locator(".lead")).toHaveText("Observation 0");
  await expect(page.getByText("Viewing an earlier revision")).toBeVisible();
  await history.getByRole("link", { name: "Latest visible revision" }).click();
  await expect(card.locator(".lead")).toHaveText("Observation 7");
  expect(requests).toEqual([undefined, id(1), id(1)]);
  // Only the full browser reload needs another copy of the other panels.
  expect(reads.filter((r) => r.purpose === "answers")).toHaveLength(2);
  expect(reads.filter((r) => r.purpose === "timeline")).toHaveLength(2);
  expect(reads.filter((r) => r.purpose === "incident")).toEqual(
    requests.map(() => ({ purpose: "incident", ...range })),
  );
});
