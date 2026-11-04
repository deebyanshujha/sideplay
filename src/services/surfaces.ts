// Native player webviews sit above the shell, positioned to match a slot in the DOM.
// Commands go through a per-surface queue because they're async on the native side:
// without it, a hide followed by a show during a layout change could arrive reversed.
import type { Bounds, MediaKind } from "../types";
import { native } from "./native";

const OFFSCREEN: Bounds = { x: 0, y: 0, width: 1, height: 1 };

interface SurfaceState {
  open: boolean;
  tail: Promise<unknown>;
}

const surfaces: Record<MediaKind, SurfaceState> = {
  youtube: { open: false, tail: Promise.resolve() },
  spotify: { open: false, tail: Promise.resolve() },
};

function enqueue(kind: MediaKind, step: () => Promise<unknown>): Promise<void> {
  const surface = surfaces[kind];
  const next = surface.tail.then(step, step);
  surface.tail = next.catch((e) => console.warn("surface command failed", e));
  return next.then(() => undefined);
}

export const isSurfaceOpen = (kind: MediaKind) => surfaces[kind].open;

export function showSurface(kind: MediaKind, bounds: Bounds): Promise<void> {
  surfaces[kind].open = true;
  return enqueue(kind, () => native.surfaceShow(kind, bounds));
}

export function hideSurface(kind: MediaKind): Promise<void> {
  if (!surfaces[kind].open) return Promise.resolve();
  return enqueue(kind, () => native.surfaceHide(kind));
}

/** Creates the webview if needed, so a command can be queued before any slot is laid out. */
export function ensureSurface(kind: MediaKind): Promise<void> {
  if (surfaces[kind].open) return surfaces[kind].tail.then(() => undefined);
  return showSurface(kind, OFFSCREEN);
}

export function closeSurface(kind: MediaKind): Promise<void> {
  if (!surfaces[kind].open) return Promise.resolve();
  surfaces[kind].open = false;
  return enqueue(kind, () => native.surfaceClose(kind));
}
