import { useEffect, useRef, useState, type HTMLAttributes, type PointerEvent } from "react";
import { navigate, type ArchiveRange } from "./navigation";
import type { TimelineEvent } from "./timelineEvents";

const MIN_DRAG_PX = 8;
type Position = { ratio: number; width: number; track: HTMLElement };
export type MarkerGroup = { items: TimelineEvent[]; offset: number };
export type TimelineFocus = Position & { eventIds?: string[]; pinned?: boolean };
export type InspectMarker = (group: MarkerGroup, track: HTMLElement | null, pin?: boolean) => void;

type CursorEvent = PointerEvent<HTMLDivElement>;

function locate({ clientX, currentTarget, target }: CursorEvent, snap = false): Position | null {
  const element = target as Element;
  const track =
    element.closest<HTMLElement>(".corr-track") ??
    currentTarget.querySelector<HTMLElement>(".corr-track");
  if (!track) return null;
  const rect = track.getBoundingClientRect();
  const width = rect.width - 2 * track.clientLeft;
  if (width <= 0 || clientX < rect.left || clientX > rect.right) return null;

  // A four-pixel bar can cover several minutes. Its sample has a precise
  // position, whereas dragging a time range always follows the pointer.
  const sample = snap ? element.getAttribute("data-sample-ratio") : null;
  const pointer = (clientX - rect.left - track.clientLeft) / width;
  const ratio = sample !== null ? Number(sample) : Math.max(0, Math.min(1, pointer));
  return { ratio, width, track };
}

// A preview that flipped above the chart can only be reached by crossing
// other lanes. Resume sampling as soon as the pointer changes direction.
function movingToPreview({ currentTarget, clientX, clientY, movementY }: CursorEvent) {
  const rect = currentTarget.querySelector(".corr-floating-tooltip")?.getBoundingClientRect();
  if (!rect || clientX < rect.left || clientX > rect.right) return false;
  return (clientY > rect.bottom && movementY < 0) || (clientY < rect.top && movementY > 0);
}

export function useTimelineCursor(
  range: ArchiveRange,
  zoom: (from: number, until: number) => string,
) {
  const [hover, setHover] = useState<TimelineFocus | null>(null);
  const [brush, setBrush] = useState<[number, number] | null>(null);
  const start = useRef<number | null>(null);
  const pinned = hover?.pinned ? hover.eventIds?.[0] : undefined;

  function reset() {
    start.current = null;
    setHover(null);
    setBrush(null);
  }
  useEffect(reset, [range.from, range.until, range.recorded_before]);

  const inspect: InspectMarker = ({ items, offset }, track, pin = false) => {
    if (!track || start.current !== null || (pinned && !pin)) return;
    const { width } = track.getBoundingClientRect();
    if (!width) return;
    if (pin && pinned === items[0].id) return reset();
    setHover({ ratio: offset, width, track, eventIds: items.map((item) => item.id), pinned: pin });
  };

  const handlers: HTMLAttributes<HTMLDivElement> = {
    onPointerMove(e) {
      const target = e.target as Element;
      if (start.current === null) {
        if (pinned || !target.closest(".corr-track") || target.closest(".corr-marker")) return;
        if (hover?.eventIds && (target.closest(".corr-track-events") || movingToPreview(e))) return;
      }
      const point = locate(e, start.current === null);
      if (!point) return;
      setHover(point);
      if (start.current !== null) {
        setBrush([Math.min(start.current, point.ratio), Math.max(start.current, point.ratio)]);
      }
    },
    onPointerDown(e) {
      const target = e.target as Element;
      if (e.button !== 0 || !target.closest(".corr-track") || target.closest(".corr-marker"))
        return;
      reset();
      const point = locate(e);
      start.current = point?.ratio ?? null;
      setHover(point);
    },
    onPointerUp(e) {
      if (start.current === null) return;
      const point = locate(e);
      if (point && Math.abs(point.ratio - start.current) * point.width >= MIN_DRAG_PX) {
        navigate(zoom(Math.min(start.current, point.ratio), Math.max(start.current, point.ratio)), {
          preserveScroll: true,
        });
      }
      reset();
    },
    onPointerCancel: reset,
    onPointerLeave(e) {
      if (start.current !== null || (!pinned && !e.currentTarget.contains(document.activeElement)))
        reset();
    },
    onBlur(e) {
      if (!pinned && !e.currentTarget.contains(e.relatedTarget)) reset();
    },
    onKeyDown(e) {
      if (e.key === "Escape") reset();
    },
  };
  return { hover, brush, reset, inspect, pinned, handlers };
}
