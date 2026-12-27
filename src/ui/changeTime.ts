import { w } from "./i18n";
import type { PublishedChange } from "./publishedPages";
import { stamp } from "./shared";

export type ChangeClock = Pick<PublishedChange, "at" | "after" | "until">;

/** Comparisons bracket an unknown instant. Episodes have an actual start and end. */
export function changeTime({ at, after, until }: ChangeClock) {
  if (after) return w.betweenScans + " · " + stamp(after) + " – " + stamp(at);
  return until ? stamp(at) + " – " + stamp(until) : stamp(at);
}

export function changeKey({ id, at, after, until }: ChangeClock & { id: string }) {
  return JSON.stringify([id, at, after, until]);
}
