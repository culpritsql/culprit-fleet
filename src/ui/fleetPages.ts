import { useCallback, useMemo, useReducer, useState } from "react";
import type { WarehouseFleetReport } from "../../vendor/culprit/packages/culprit-archive-client/src";
import {
  api,
  archiveKey,
  fleetNowIso,
  useRead,
  type WarehouseConnectionRef,
  type WarehouseFleetRequest,
} from "./api";
import { fleetOverview } from "./fleetOverview";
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

function selectionKey(
  language: string,
  connection: WarehouseConnectionRef,
  request: WarehouseFleetRequest,
) {
  return JSON.stringify([language, archiveKey(connection), { ...request, as_of: null }]);
}

/** Workspace owns one authenticated set of pages. A refresh also replaces its cursor namespace. */
export function useFleetPages(
  connections: WarehouseConnectionRef[],
  active: boolean,
  projected?: ReadonlySet<string>,
) {
  const language = useLocale();
  const liveTick = useLiveTick();
  const [manual, refresh] = useReducer((serial: number) => serial + 1, 0);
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
    projects: (connection: WarehouseConnectionRef) => !!projected?.has(archiveKey(connection)),
    first,
    lookup: (connection: WarehouseConnectionRef, request = first) =>
      pages.get(key(connection, request)),
  };
}

export type FleetPages = ReturnType<typeof useFleetPages>;

export function useFleetReport(
  pages: FleetPages,
  connection: WarehouseConnectionRef,
  selection: WarehouseFleetRequest | "regional",
) {
  const request = selection === "regional" ? pages.first : selection;
  const cached = pages.lookup(connection, request);
  const { remember, language, generation } = pages;
  const projected = pages.projects(connection);
  const attempt = useMemo(
    () => ({ connection, request, generation, projected }),
    [connection, request, generation, projected],
  );
  const [preview, show] = useState<{ attempt: typeof attempt; report: WarehouseFleetReport }>();
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (cached) return cached;
      let report = await api.fleet(connection, request, signal);
      if (projected && !signal.aborted && report.rows.length) {
        // Stream the first directory before its independent measurements.
        show({ attempt, report: fleetOverview(report, []) });
        const overview = await api
          .overview(connection, request.as_of, report.rows, signal)
          .catch(() => null);
        report = fleetOverview(report, overview?.data ?? []);
      }
      if (!signal.aborted) {
        show(undefined);
        remember(key(connection, request), report);
      }
      return report;
    },
    [connection, request, remember, cached, projected, attempt],
  );
  // Regional refreshes retain the entire page together. An individual card
  // must not resurrect its own prior result after that page was released.
  const retained =
    selection === "regional" ? undefined : selectionKey(language, connection, request);
  const result = useRead(load, retained);
  if (cached) return { status: "ready" as const, value: cached, refreshing: false };
  if (result.status === "loading" && preview?.attempt === attempt) {
    return { status: "ready" as const, value: preview.report, refreshing: true };
  }
  return result;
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
