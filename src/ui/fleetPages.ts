import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { WarehouseFleetReport } from "../../vendor/culprit/packages/culprit-archive-client/src";
import {
  api,
  archiveKey,
  fleetNowIso,
  useRead,
  type Overview,
  type WarehouseConnectionRef,
  type WarehouseFleetRequest,
} from "./api";
import { sameDatabase } from "./archiveAccess";
import { fleetRequest } from "./fleetRequest";
import { useLocale } from "./i18n";
import { useLiveTick } from "./livePulse";

export const REGION_PAGE_SIZE = 12;
const RESOURCE_PAGE_SIZE = 24;
// A page of archive summaries plus one selected, filtered or paged resource list.
const MAX_REPORTS = REGION_PAGE_SIZE + 1;
const empty = new Map<string, WarehouseFleetReport>();

type Reports = {
  generation: symbol;
  asOf: string;
  pages: Map<string, WarehouseFleetReport>;
};

function key(connection: WarehouseConnectionRef, query: WarehouseFleetRequest) {
  return JSON.stringify([archiveKey(connection), query]);
}

// A single visible page owns optional measurements. Keeping the last successful
// list separate from them avoids moving columns while ADX reads the next sample.
type Readings = {
  selection: string;
  report: WarehouseFleetReport;
  data: Overview["data"];
};

function selectionKey(
  language: string,
  connection: WarehouseConnectionRef,
  request: WarehouseFleetRequest,
) {
  return JSON.stringify([language, archiveKey(connection), { ...request, as_of: null }]);
}

/** Workspace owns one authenticated set of pages. A refresh also replaces its cursor namespace. */
export function useFleetPages(connections: WarehouseConnectionRef[], active: boolean) {
  const language = useLocale();
  const liveTick = useLiveTick();
  const [manual, refresh] = useReducer((serial: number) => serial + 1, 0);
  const [readings, setReadings] = useState<Readings | null>(null);
  const [saved, setSaved] = useState<Reports | null>(null);
  const generation = useMemo(() => Symbol(), [connections, language, liveTick, manual]);
  // A deep link into an investigation must not start the first Fleet clock.
  // After a successful read, keep that exact cutoff for all its cursor pages.
  const current = saved?.generation === generation ? saved : undefined;
  const openedAt = useMemo(() => fleetNowIso(connections), [connections, generation, active]);
  const asOf = current?.asOf ?? openedAt;
  const pages = current?.pages ?? empty;

  const remember = useCallback(
    (id: string, report: WarehouseFleetReport) => {
      setSaved((previous) => {
        const next = new Map(previous?.generation === generation ? previous.pages : empty);
        next.set(id, report);
        if (next.size > MAX_REPORTS) next.delete(next.keys().next().value!);
        return { generation, asOf, pages: next };
      });
    },
    [generation, asOf],
  );
  const first = useMemo(() => fleetRequest(asOf, RESOURCE_PAGE_SIZE), [asOf]);
  return {
    generation,
    asOf,
    language,
    refresh,
    remember,
    readings,
    setReadings,
    first,
    lookup: (connection: WarehouseConnectionRef, request = first) => pages.get(key(connection, request)),
  };
}

export type FleetPages = ReturnType<typeof useFleetPages>;

/** Refreshing the list and refreshing its charts have separate lifetimes.
 * Keep same-resource samples until the new selection settles. A successful
 * empty response, a failed read or a replaced resource retires old data. */
export function usePageReadings(
  pages: FleetPages,
  connection: WarehouseConnectionRef,
  request: WarehouseFleetRequest,
  report: WarehouseFleetReport | null,
  enabled: boolean,
) {
  const { readings, setReadings } = pages;
  const selection = selectionKey(pages.language, connection, request);
  const supported =
    enabled && report && report.rows.length > 0 && !report.rows.some((row) => row.telemetry);
  const current = supported && pages.lookup(connection, request) === report ? report : null;
  const previous = readings?.selection === selection ? readings : null;
  useEffect(() => {
    if (!current || current === previous?.report) return;
    const controller = new AbortController();
    const { signal } = controller;
    const settle = (data: Overview["data"]) => {
      if (!signal.aborted) setReadings({ selection, report: current, data });
    };
    api.overview(connection, request.as_of, current.rows, signal).then(
      ({ data }) => settle(data),
      () => settle([]),
    );
    return () => controller.abort();
  }, [current, previous, selection, connection, request.as_of, setReadings]);

  return useMemo(() => {
    if (!report || !supported || !previous?.data.length) return report;
    const asOf = Date.parse(report.request.as_of);
    const oldest = asOf - report.request.max_age_seconds * 1000;
    const rows = report.rows.map((row) => {
      const match = previous.data.find(
        (reading) =>
          reading.resource_id === row.resource_id &&
          sameDatabase(reading.selector, row.selector) &&
          Date.parse(reading.at) >= oldest &&
          Date.parse(reading.at) <= asOf,
      );
      if (!match) return row;
      return { ...row, telemetry: { ...match.telemetry, measuredAt: match.at } };
    });
    return { ...report, rows };
  }, [report, supported, previous]);
}

export function useFleetReport(
  pages: FleetPages,
  connection: WarehouseConnectionRef,
  request: WarehouseFleetRequest = pages.first,
) {
  const cached = pages.lookup(connection, request);
  const { remember, language } = pages;
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (cached) return cached;
      const report = await api.fleet(connection, request, signal);
      if (!signal.aborted) remember(key(connection, request), report);
      return report;
    },
    [connection, request, remember, cached],
  );
  // Keep the previous rows visible only for a refresh of the same selection.
  const scope = selectionKey(language, connection, request);
  const result = useRead(load, scope);
  return cached ? { status: "ready" as const, value: cached, refreshing: false } : result;
}

export function incompleteDiscovery(report: WarehouseFleetReport) {
  return !report.discovery_complete || report.gaps.length > 0;
}

export function latestCollection(report: WarehouseFleetReport) {
  let latest: string | undefined;
  for (const row of report.rows) {
    if (!latest || Date.parse(row.latest_collected_until) > Date.parse(latest)) {
      latest = row.latest_collected_until;
    }
  }
  return latest;
}
