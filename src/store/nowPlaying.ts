import { create } from "zustand";

export type Source = "spotify" | "spotify-embed" | "youtube";

/** What a module is playing, in one shape for the mini player, dock and AFTERGLOW. */
export interface NowPlaying {
  source: Source;
  trackId?: string | null;
  title: string;
  subtitle: string;
  artwork: string | null;
  isPlaying: boolean;
  /** Meant to be playing but waiting for data: the position isn't moving. */
  stalled?: boolean;
  /** Seconds, as of `updatedAt`. Consumers extrapolate while playing. */
  position: number;
  duration: number;
  updatedAt: number;
  /** 0 to 100, or null where the source has no volume control. */
  volume: number | null;
  canToggle: boolean;
  canNext: boolean;
  canPrevious: boolean;
  canSeek: boolean;
}

export interface Transport {
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (percent: number) => void;
}

interface NowPlayingState {
  byModule: Record<string, NowPlaying | undefined>;
  set: (moduleId: string, value: NowPlaying | null) => void;
}

export const useNowPlaying = create<NowPlayingState>((set) => ({
  byModule: {},
  set: (moduleId, value) =>
    set((state) => {
      const current = state.byModule[moduleId];
      if (!value && !current) return state;
      const unchanged =
        current && value && (Object.keys(value) as (keyof NowPlaying)[]).every((key) => key === "updatedAt" || current[key] === value[key]);
      return unchanged ? state : { byModule: { ...state.byModule, [moduleId]: value ?? undefined } };
    }),
}));

/** The playback position right now, extrapolated from the last report. */
export function livePosition(np: NowPlaying, now = Date.now()): number {
  if (!np.isPlaying || np.stalled) return np.position;
  const position = np.position + Math.max(0, now - np.updatedAt) / 1000;
  return np.duration > 0 ? Math.min(position, np.duration) : position;
}
