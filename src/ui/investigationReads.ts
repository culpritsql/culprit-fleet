import type { IncidentView } from "./incidentIndex";
import type { InvestigationClock } from "./investigationClock";
import type { ArchivePage } from "./publishedPages";
import { useMemo, useReducer } from "react";
import type { WarehouseWindowQuery } from "../../vendor/culprit/packages/culprit-archive-client/src";
import { api, useRead, useReadDefaults, type ArchiveScope, type WindowPurpose } from "./api";
import { useLocale } from "./i18n";
import { rangeKey, type ArchiveRange } from "./navigation";

type Cursor = WarehouseWindowQuery["after"];

function windowReader(
  scope: ArchiveScope & { onDatabaseName: (name: string) => void },
  pageRows: number,
) {
  // One first page per purpose, for this investigation only. Cursors, failures
  // and canceled reads never occupy a slot. The initiating tab owns its signal.
  const firstPages = new Map<WindowPurpose, { key: string; report: ArchivePage }>();
  async function read(
    range: ArchiveRange,
    purpose: WindowPurpose,
    after: Cursor,
    signal: AbortSignal,
  ): Promise<ArchivePage> {
    const query: WarehouseWindowQuery = {
      resource: scope.resource,
      window: { from: range.from, until: range.until },
      as_of: range.recorded_before,
      view:
        purpose === "workload" || purpose === "verified-workload" || purpose === "query-totals"
          ? "query-history"
          : purpose === "answers" || purpose === "verified-answers"
            ? "published-answers"
            : "compatible-workload",
      page_rows: pageRows,
      after,
    };
    const key = JSON.stringify([query.view, rangeKey(range), after]);
    const previous = firstPages.get(purpose);
    if (previous?.key === key) return previous.report;
    const summary =
      purpose === "verified" || purpose === "verified-workload" || purpose === "verified-answers"
        ? undefined
        : purpose;
    const report = await api.window(scope.connection, query, signal, summary);
    if (!signal.aborted && after === null) {
      const display =
        "published_view" in report
          ? report.database_name
          : report.incidents?.incidents[0]?.display?.database_name;
      if (display) scope.onDatabaseName(display);
      firstPages.set(purpose, { key, report });
      // These two tabs share ADX's signal projection. Native verified views
      // keep their own cache slots even if their input clocks are identical.
      if ("published_view" in report && report.published_view === "signals") {
        firstPages.set("timeline", { key, report });
        firstPages.set("resources", { key, report });
      }
    }
    return report;
  }
  let lastIncident: { key: string; requested: string | null; report: IncidentView } | undefined;
  async function incidents(
    range: ArchiveRange,
    projected: boolean,
    revisionId: string | null,
    signal: AbortSignal,
  ) {
    const key = JSON.stringify([projected, rangeKey(range)]);
    if (lastIncident?.key === key) {
      const current = lastIncident.report;
      // A pinned read reserves space for the requested case. It can displace
      // other heads at the page limit, so only reuse that list when complete.
      const reusable = revisionId
        ? current.report.incidents.some(({ entry }) => entry.revision_id === revisionId)
        : !lastIncident.requested || current.report.discovery_complete;
      if (!projected || reusable) return current;
    }
    const report = projected
      ? await api.publishedIncidents(scope, range, signal, revisionId)
      : await api.incidentWindow(scope, range, signal);
    if (!signal.aborted) {
      const name =
        "published_view" in report
          ? report.database_name
          : report.report.incidents[0]?.display?.database_name;
      if (name) scope.onDatabaseName(name);
      lastIncident = { key, requested: revisionId, report };
    }
    return report;
  }
  return { owner: scope, read, incidents };
}

export type InvestigationScope = ArchiveScope & {
  windows: ReturnType<typeof windowReader>;
};

/** An investigation owns only successful page results. Components own the
 * lifetime of each request so switching tabs also cancels in-flight reads. */
export function useInvestigation(
  { connection, resource }: ArchiveScope,
  clock: InvestigationClock,
  onDatabaseName: (name: string) => void,
  needsAnchor: boolean,
) {
  const defaults = useReadDefaults();
  const locale = useLocale();
  const owner = useMemo(
    () => ({ connection, resource, defaults, locale, onDatabaseName }),
    [connection, resource, defaults, locale, onDatabaseName],
  );
  const [attempt, retry] = useReducer((current: number) => current + 1, 0);
  const point = needsAnchor ? clock.snapshot : null;
  const load = useMemo(() => {
    if (!point) return null;
    return async (signal: AbortSignal) => {
      const result = await api.incident(owner.connection, owner.resource, point.anchor, signal);
      const name = result.report.incidents[0]?.display?.database_name;
      if (name && !signal.aborted) owner.onDatabaseName(name);
      return result;
    };
  }, [owner, point, attempt]);
  const anchor = { ...useRead(load, owner), retry };
  // Replace a native point and its pages together on completion. A projected
  // or pinned selection already has its clock, so its reads can start now.
  const selection = point ? (anchor.status === "ready" ? anchor.value : null) : clock.snapshot;
  const windows = useMemo(() => windowReader(owner, defaults.window_page_rows), [owner, selection]);
  return { scope: { connection, resource, windows }, anchor };
}

export function useIncidentPage(
  { windows }: InvestigationScope,
  selection: ArchiveRange | undefined,
  projected: boolean,
  revisionId: string | null,
) {
  const [attempt, retry] = useReducer((current: number) => current + 1, 0);
  const { from, until, recorded_before } = selection ?? {};
  const load = useMemo(() => {
    if (!from || !until || !recorded_before) return null;
    return (signal: AbortSignal) =>
      windows.incidents({ from, until, recorded_before }, projected, revisionId, signal);
  }, [windows, from, until, recorded_before, projected, revisionId, attempt]);
  // A new permalink must never render the previously selected case as its answer.
  return { ...useRead(load), retry };
}

export function useWindowPage(
  windows: InvestigationScope["windows"] | undefined,
  range: ArchiveRange | undefined,
  purpose: WindowPurpose,
  after: Cursor = null,
) {
  const { from, until, recorded_before } = range ?? {};
  const [attempt, retry] = useReducer((current: number) => current + 1, 0);
  const pageScope = useMemo(
    () => ({ windows, purpose, from, until, recorded_before }),
    [windows, purpose, from, until, recorded_before],
  );
  const load = useMemo(() => {
    if (!windows || !from || !until || !recorded_before) return null;
    const requested = { from, until, recorded_before };
    return (signal: AbortSignal) => windows.read(requested, purpose, after, signal);
  }, [windows, from, until, recorded_before, purpose, after, attempt]);
  return { ...useRead(load, pageScope), retry };
}
