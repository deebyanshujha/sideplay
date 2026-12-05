export type Layout = "floating" | "mini" | "docked";
export type MiniVariant = "strip" | "embed" | "video";
export type Edge = "left" | "right" | "top" | "bottom";
export type StartupMode = "last" | "floating" | "mini" | "docked" | "hidden";
export type SpotifyMode = "embed" | "account";
export type MediaKind = "youtube" | "spotify";
export type VisualizerStyle = "orbit" | "pulse" | "particle" | "flux";
/** Glass shows the desktop blurred behind; frosted is tinted by the wallpaper. */
export type Appearance = "glass" | "frosted" | "solid";

export interface WindowState {
  layout: Layout;
  visible: boolean;
  alwaysOnTop: boolean;
  miniVariant: MiniVariant;
  dockEdge: Edge;
  dockExpanded: boolean;
  dockPinned: boolean;
  fullscreen: boolean;
}

export interface VideoItem {
  id: string;
  title: string;
  channel: string;
  thumbnail: string | null;
  durationSeconds: number | null;
}

export interface AfterglowPrefs {
  style: VisualizerStyle;
  intensity: number;
  brightness: number;
  dim: number;
  color: string;
  syncArtwork: boolean;
  sensitivity: number;
  bassLowHz: number;
  bassHighHz: number;
  captureEnabled: boolean;
  reducedFlashing: boolean;
  alwaysShowControls: boolean;
  lyrics: boolean;
}

export interface LyricLine {
  /** Seconds from the start of the song. */
  time: number;
  /** Empty for an instrumental break. */
  text: string;
}

export interface Lyrics {
  /** Timed lines. Empty when only plain lyrics were found. */
  lines: LyricLine[];
  /** Untimed lines, only when no timed ones exist. */
  plain: string[];
  synced: boolean;
  instrumental: boolean;
  track: string;
  artist: string;
  /** Which service they came from. */
  source: string;
  /** The playing item's length minus the song's, when both are known. */
  durationDelta: number | null;
}

export interface Preferences {
  startupMode: StartupMode;
  lastModule: string | null;
  pauseVideoOnHide: boolean;
  exclusiveAudio: boolean;
  reducedMotion: boolean;
  appearance: Appearance;
  /** Lets Windows maximize the window or snap it over the whole screen. */
  allowFillScreen: boolean;
  dockExpandOnHover: boolean;
  spotifyMode: SpotifyMode;
  spotifyLastUrl: string | null;
  youtubeLastUrl: string | null;
  youtubeVolume: number;
  videoHistory: VideoItem[];
  videoQueue: VideoItem[];
  afterglow: AfterglowPrefs;
}

/** A patch: top-level fields, with `afterglow` merged field by field. */
export type PrefsPatch = Partial<Omit<Preferences, "afterglow">> & { afterglow?: Partial<AfterglowPrefs> };

export interface ShortcutStatus {
  accelerator: string;
  registered: boolean;
  error: string | null;
}

export interface SpotifyStatus {
  clientIdConfigured: boolean;
  connected: boolean;
  connecting: boolean;
  displayName: string | null;
  redirectUri: string;
  needsReconnect: boolean;
}

export interface Bootstrap {
  version: string;
  window: WindowState;
  prefs: Preferences;
  shortcut: ShortcutStatus;
  spotify: SpotifyStatus;
  spotifyClientId: string | null;
  youtubeApiKey: boolean;
  afterglowOpen: boolean;
}

export interface AppError {
  code: string;
  message: string;
  retryAfter?: number;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorInfo {
  name: string;
  width: number;
  height: number;
  scale: number;
  current: boolean;
}

export type ParsedMedia =
  | { kind: "youtube"; videoId: string | null; playlistId: string | null; startSeconds: number | null; canonicalUrl: string }
  | { kind: "spotify"; entity: string; id: string; uri: string; canonicalUrl: string };

export interface MediaMetadata {
  title: string | null;
  author: string | null;
  thumbnail: string | null;
}

export type PlayerState = "unstarted" | "ended" | "playing" | "paused" | "buffering" | "cued";

export type MediaEvent =
  | { type: "pageReady" | "apiReady" | "playerReady" | "autoplayBlocked" | "scriptFailed" }
  | { type: "error"; code: number }
  | {
      type: "playback";
      state: PlayerState;
      position: number;
      duration: number;
      url: string | null;
      playlistIndex: number | null;
      playlistLength: number | null;
      volume: number | null;
      muted: boolean | null;
    };

export type MediaCommand =
  | { type: "load"; url: string; autoplay: boolean }
  | { type: "play" | "pause" | "toggle" | "next" | "previous" | "suspend" | "resume" }
  | { type: "seek"; seconds: number }
  | { type: "volume"; percent: number };

export interface SpotifyDevice {
  id: string | null;
  name: string;
  kind: string;
  isActive: boolean;
  volumePercent: number | null;
  supportsVolume: boolean;
}

export interface SpotifyPlayback {
  isPlaying: boolean;
  progressMs: number;
  durationMs: number;
  title: string;
  subtitle: string;
  uri: string | null;
  contextUri: string | null;
  artwork: string | null;
  device: SpotifyDevice | null;
  canSeek: boolean;
  canNext: boolean;
  canPrevious: boolean;
  canToggle: boolean;
  shuffle: boolean;
  repeat: SpotifyRepeat;
  canShuffle: boolean;
  canRepeat: boolean;
}

/** What SIDEPLAY's own Spotify device (the Web Playback SDK) reports. */
export type DeviceEvent =
  | { type: "pageReady" | "scriptFailed" | "deviceLost" | "deviceIdle" }
  | {
      type: "deviceState";
      paused: boolean;
      positionMs: number;
      durationMs: number;
      uri: string | null;
      contextUri: string | null;
      title: string;
      artists: string;
      artwork: string | null;
      canNext: boolean;
      canPrevious: boolean;
      shuffle: boolean;
      /** 0 off, 1 the playlist or album, 2 the track. */
      repeat: number;
    }
  | { type: "deviceReady"; deviceId: string }
  | { type: "deviceProblem"; problem: "initialization" | "authentication" | "account" | "playback" };

/** Play the list once in order, loop the playlist or album, or loop the track. */
export type SpotifyRepeat = "off" | "context" | "track";

export interface SpotifyItem {
  uri: string;
  kind: string;
  name: string;
  subtitle: string;
  artwork: string | null;
}

export type SpotifySearchKind = "album" | "track" | "playlist";

export interface SpotifyTrack extends SpotifyItem {
  durationMs: number;
  discNumber: number;
  trackNumber: number;
  playable: boolean;
  position: number;
}

export interface SpotifyTrackPage {
  items: SpotifyTrack[];
  nextOffset: number | null;
}

export type SpotifyControl =
  | { action: "play" | "pause" | "next" | "previous" }
  | { action: "seek"; positionMs: number }
  | { action: "volume"; percent: number }
  | { action: "shuffle"; on: boolean }
  | { action: "repeat"; mode: SpotifyRepeat };

export interface CaptureRequest {
  bassLowHz: number;
  bassHighHz: number;
  sensitivity: number;
}

/** One analysis frame from the native audio pipeline. Every value is 0 to 1. */
export interface AudioFrame {
  bass: number;
  kick: number;
  level: number;
  bands: number[];
  active: boolean;
}
