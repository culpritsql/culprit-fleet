import { useMemo, useReducer } from "react";
import { fleetNowIso, type WarehouseConnectionRef } from "./api";
import { isLiveEnabled, useLiveTick } from "./livePulse";
import {
  defaultResourceRange,
  defaultWorkloadRange,
  getRange,
  navigate,
  type ArchiveRange,
  type Section,
} from "./navigation";

export const PRESETS = { "15m": 15, "1h": 60, "2h": 120, "6h": 360, "24h": 1440 } as const;
export type Preset = keyof typeof PRESETS;

function recentRange(preset: Preset, now: string): ArchiveRange {
  return {
    from: new Date(Date.parse(now) - PRESETS[preset] * 60_000).toISOString(),
    until: now,
    recorded_before: now,
  };
}

// A focused investigation shows the five minutes on either side of the event.
// A wider aggregate tab may choose a lookback only for an unpinned point.
const FOCUS_RADIUS_MS = 5 * 60_000;
const MAX_INCIDENT_MS = 24 * 60 * 60_000;

export function focusedRange(around: string, cutoff: string): ArchiveRange {
  const center = Date.parse(around);
  return {
    from: new Date(center - FOCUS_RADIUS_MS).toISOString(),
    until: new Date(center + FOCUS_RADIUS_MS).toISOString(),
    recorded_before: cutoff,
  };
}

// Triage, timeline, resources and catalog share one range and cutoff so
// switching between them reuses the already loaded data. Workload needs
// enough history to include a closed Query Store interval.
export function projectedRange(section: Section, clock: InvestigationClock, pinned: boolean) {
  // A directory row's last sample can predate an open incident. The current
  // index carries open episodes forward only at the actual read cutoff.
  const focus = focusedRange(pinned ? clock.anchor : clock.cutoff, clock.cutoff);
  if (pinned) return focus;
  return section === "workload" ? defaultWorkloadRange(focus) : defaultResourceRange(focus);
}

export function acceptsIncidentRange(range: ArchiveRange) {
  return Date.parse(range.until) - Date.parse(range.from) <= MAX_INCIDENT_MS;
}

export function tabRange(section: Section, range: ArchiveRange, hasCases: boolean): ArchiveRange {
  if (section === "workload") return defaultWorkloadRange(range);
  if (!hasCases && (section === "resources" || section === "timeline"))
    return defaultResourceRange(range);
  return range;
}

export function useInvestigationClock(
  connection: WarehouseConnectionRef | undefined,
  params: URLSearchParams,
) {
  const tick = useLiveTick();
  const [revision, refresh] = useReducer((current: number) => current + 1, 0);
  const last = params.get("last");
  const preset = last && Object.hasOwn(PRESETS, last) ? (last as Preset) : null;
  const fixed = getRange(params);
  const around = params.get("around") ?? "";
  const pinned = params.has("incident");
  // A relative URL carries the duration. Its exact timestamps belong to one
  // refresh, shared by all panes, drill-downs and bookmarks of this selection.
  const follow = !fixed && !pinned;
  const pulse = follow ? tick : 0;
  // Pausing stops the pulse. Freeze its last instant rather than reopening
  // the anchor from the URL or issuing a second network request.
  const snapshot = useMemo(() => {
    const cutoff = connection ? fleetNowIso(connection) : "";
    const anchor = follow && isLiveEnabled() ? cutoff : around;
    return { anchor, cutoff };
  }, [connection, preset, around, pulse, revision, follow]);
  const { cutoff } = snapshot;
  const bounds = preset && cutoff ? recentRange(preset, cutoff) : null;
  const invalid = last !== null && (!preset || fixed !== null || pinned);
  return {
    bounds: invalid ? ("invalid" as const) : (bounds ?? fixed),
    around,
    preset,
    revision,
    cutoff,
    snapshot,
    anchor: snapshot.anchor,
    fleetAnchor: follow && !preset && snapshot.anchor === around ? around : null,
    refresh() {
      if (!connection || pinned || fixed || preset) return refresh();
      const query = new URLSearchParams(location.search);
      query.set("around", fleetNowIso(connection));
      navigate(location.pathname + "?" + query, { replace: true, preserveScroll: true });
    },
    select(next: Preset) {
      if (next === preset) return refresh();
      const query = new URLSearchParams(location.search);
      for (const key of ["from", "until", "asof", "incident"]) query.delete(key);
      query.set("last", next);
      navigate(location.pathname + "?" + query, { preserveScroll: true });
    },
  };
}

export type InvestigationClock = ReturnType<typeof useInvestigationClock>;
