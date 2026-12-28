import { useEffect, useMemo, useState } from "react";
import type { ArchiveRange, Section } from "./navigation";
import type { Load, WindowPurpose } from "./api";
import {
  acceptsIncidentRange,
  projectedRange,
  tabRange,
  type InvestigationClock,
} from "./investigationClock";
import {
  useIncidentPage,
  useWindowPage,
  type InvestigationScope,
  type useInvestigation,
} from "./investigationReads";
import { verifiedPage, signalsFor } from "./publishedPages";

export type SchemaView = "schema" | "answers";

interface Selection {
  investigation: ReturnType<typeof useInvestigation>;
  section: Section;
  schemaView: SchemaView;
  clock: InvestigationClock;
  bounds: ArchiveRange | null;
  revisionId: string | null;
  projected: boolean;
}

// One request per visible panel. An explicit broad range needs the native
// report for its incident index. A signals-only reply cannot answer that.
function detailFor(
  selection: Selection,
  exact: boolean,
  hasCases: boolean,
): WindowPurpose | undefined {
  switch (selection.section) {
    case "schema":
      return selection.schemaView;
    case "resources":
    case "workload":
      return selection.section;
    case "incident":
    case "timeline":
      if (exact) return selection.projected ? "timeline" : selection.section;
      if (selection.projected) return "verified";
      if (selection.section === "timeline" || selection.bounds || hasCases)
        return selection.section;
  }
}

/** First visits stream independent results. On a refresh keep one complete
 * snapshot, including its original range and drill-down reader. Swap it as
 * a unit so old incident markers can never acquire a new cutoff. A failed
 * refresh reveals its error and the available panels of the new read. */
function useVisibleSnapshot<T>(
  owner: object,
  version: object,
  required: Load<unknown>[],
  current: T,
) {
  const [last, remember] = useState<{ owner: object; version: object; value: T }>();
  const failed = required.some((result) => result.status === "error");
  const pending = required.some((result) => result.status === "loading" || result.refreshing);
  const sameOwner = last?.owner === owner;
  useEffect(() => {
    if (failed || pending) {
      if (last && (failed || !sameOwner)) remember(undefined);
    } else if (!sameOwner || version !== last.version) {
      remember({ owner, version, value: current });
    }
  }, [failed, pending, last, sameOwner, owner, version, current]);
  const keep = !failed && pending && sameOwner && last.version !== version;
  return {
    ...(keep ? last.value : current),
    refreshing: keep || required.some((result) => result.refreshing),
  };
}

// Let incidents and findings share the first round of warehouse work. Either
// response frees the charts to start. A slow pair cannot hold them indefinitely.
const MAX_CHART_DEFERRAL_MS = 1_000;

function useChartReader(windows: InvestigationScope["windows"], waitingForTriage: boolean) {
  const [expired, setExpired] = useState<typeof windows>();
  useEffect(() => {
    if (!waitingForTriage) {
      setExpired(undefined);
      return;
    }
    const timer = window.setTimeout(() => setExpired(windows), MAX_CHART_DEFERRAL_MS);
    return () => window.clearTimeout(timer);
  }, [windows, waitingForTriage]);
  return waitingForTriage && expired !== windows ? undefined : windows;
}

export function useDatabaseReads(selection: Selection) {
  const { investigation, section, bounds, clock, revisionId, projected, schemaView } = selection;
  const pinned = !!revisionId;
  const { scope } = investigation;
  const { windows } = scope;
  const requested = bounds ?? (projected ? projectedRange(section, clock, pinned) : undefined);
  const overview = section === "incident" || section === "timeline";
  // A permalink must be able to open its own case even if loading the
  // supplementary warehouse report fails or hits its independent limit.
  const exact = Boolean(
    (projected || pinned) && overview && requested && acceptsIncidentRange(requested),
  );
  const index = useIncidentPage(scope, exact ? requested : undefined, projected, revisionId);
  const lookup = exact ? index : investigation.anchor;
  const incident = lookup.status === "ready" ? lookup.value : null;
  const anchor = incident?.report;
  const hasCases = !!anchor?.incidents.length;
  const range = requested ?? (anchor && !pinned ? tabRange(section, anchor, hasCases) : anchor);

  const purpose = detailFor(selection, exact, hasCases);
  const needPublications = section === "incident" || (section === "timeline" && projected);
  const publications = useWindowPage(needPublications ? windows : undefined, range, "answers");
  const waitingForTriage =
    projected &&
    section === "incident" &&
    exact &&
    !pinned &&
    lookup.status === "loading" &&
    publications.status === "loading";
  const charts = useChartReader(windows, waitingForTriage);
  const detail = useWindowPage(purpose ? charts : undefined, range, purpose ?? section);
  const needsGauges = projected && section === "resources";
  const gauges = useWindowPage(needsGauges ? windows : undefined, range, "operations");
  const needsTotals = projected && (overview || section === "resources") && purpose !== "verified";
  const history = useWindowPage(needsTotals ? charts : undefined, range, "query-totals");
  const totals = history.status === "ready" && "published_view" in history.value &&
    history.value.published_view === "query-totals" ? history.value.data : null;
  const page = detail.status === "ready" ? detail.value : null;
  const report = verifiedPage(page);
  const signals = signalsFor(page);
  const verifiedHistory = report && {
    report: report.incidents,
    analysis_limitations: report.incident_limitations,
  };
  const view = section === "timeline" ? (verifiedHistory ?? incident) : (incident ?? verifiedHistory);
  const needsIndex = exact || (!projected && !bounds);
  const required: Load<unknown>[] = [];
  if (needsIndex) required.push(lookup);
  if (purpose) required.push(detail);
  if (needPublications) required.push(publications);
  if (needsTotals) required.push(history);
  if (needsGauges) required.push(gauges);
  const screen = section === "schema" ? schemaView : section;
  const owner = useMemo(
    () => ({ investigation: windows.owner, screen, revisionId }),
    [windows.owner, screen, revisionId],
  );
  return useVisibleSnapshot(owner, windows, required, {
    scope,
    range,
    view,
    report,
    signals,
    totals,
    history: needsTotals ? history : null,
    pendingTimeline: needsTotals && (detail.status === "loading" || history.status === "loading")
      ? { signals: detail.status === "loading", totals: history.status === "loading" }
      : undefined,
    gauges: needsGauges ? gauges : null,
    publications,
    lookup,
    detail,
    waitingForCases:
      !view && (needsIndex ? lookup.status === "loading" : detail.status === "loading"),
  });
}

export type DatabaseReads = ReturnType<typeof useDatabaseReads>;
