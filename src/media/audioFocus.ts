import { native } from "../services/native";
import { isSurfaceOpen } from "../services/surfaces";
import { useApp } from "../store/appStore";
import type { MediaKind } from "../types";

/** Extra ways a source can be playing here besides its embedded player. */
const pausers: Partial<Record<MediaKind, () => void>> = {};

export function registerFocusPause(kind: MediaKind, pause: () => void) {
  pausers[kind] = pause;
}

/** When one player starts, pause the other unless the user opted out. */
export function onSurfacePlaying(kind: MediaKind) {
  if (!useApp.getState().prefs.exclusiveAudio) return;
  const other: MediaKind = kind === "youtube" ? "spotify" : "youtube";
  if (isSurfaceOpen(other)) native.mediaCommand(other, { type: "pause" }).catch(() => {});
  pausers[other]?.();
}
