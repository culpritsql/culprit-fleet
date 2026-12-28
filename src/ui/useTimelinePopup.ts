import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { TimelineFocus } from "./useTimelineCursor";

const EDGE = 12;

// Prefer the outside of the chart. If the chart fills the viewport, keep
// the hovered lane clear and let a long event list scroll inside the popup.
function verticalSpace(chart: DOMRect, lane: DOMRect, height: number) {
  const toolbar = document.querySelector(".top")?.getBoundingClientRect();
  const top = (toolbar?.bottom ?? 0) + EDGE;
  const bottom = document.documentElement.clientHeight - EDGE;
  if (chart.bottom + height <= bottom)
    return { top: chart.bottom, available: bottom - chart.bottom };
  if (chart.top - height >= top) return { top: chart.top - height, available: chart.top - top };

  const above = lane.top - top - EDGE;
  const below = bottom - lane.bottom - EDGE;
  return above > below
    ? { top: lane.top - EDGE - Math.min(height, above), available: above }
    : { top: lane.bottom + EDGE, available: below };
}

export function useTimelinePopup({ track, ratio }: TimelineFocus) {
  const ref = useRef<HTMLDivElement>(null);
  const position = useEffectEvent(() => {
    const popup = ref.current;
    const plot = track.closest(".corr-body");
    if (!popup || !plot) return;
    const lane = track.getBoundingClientRect();
    const chart = plot.getBoundingClientRect();
    const x = lane.left + lane.width * ratio;
    const right = document.documentElement.clientWidth - EDGE - popup.offsetWidth;
    const left = Math.max(EDGE, Math.min(x - popup.offsetWidth / 2, right));
    const clipped = popup.scrollHeight - popup.clientHeight;
    const height = Math.ceil(popup.getBoundingClientRect().height + clipped);
    const { top, available } = verticalSpace(chart, lane, height);
    popup.style.left = left + "px";
    popup.style.top = top + "px";
    popup.style.maxHeight = Math.max(0, available) + "px";
    popup.hidden = lane.bottom < 0 || lane.top > document.documentElement.clientHeight;
  });

  useLayoutEffect(() => position());
  useLayoutEffect(() => {
    const observer = new ResizeObserver(position);
    if (ref.current) observer.observe(ref.current);
    const chart = track.closest(".corr-body");
    if (chart) observer.observe(chart);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [track]);
  return ref;
}
