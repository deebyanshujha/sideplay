// The only module that talks to the native side. Every privileged operation is one
// of these named commands; the UI has no direct access to windows, files or tokens.
import { Channel, invoke } from "@tauri-apps/api/core";
import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppError,
  AudioFrame,
  Bootstrap,
  Bounds,
  Lyrics,
  CaptureRequest,
  Edge,
  Layout,
  MediaCommand,
  MediaEvent,
  MediaKind,
  MediaMetadata,
  MiniVariant,
  MonitorInfo,
  ParsedMedia,
  Preferences,
  PrefsPatch,
  ShortcutStatus,
  SpotifyControl,
  DeviceEvent,
  SpotifyDevice,
  SpotifyItem,
  SpotifyPage,
  SpotifyPlayback,
  SpotifySearchKind,
  SpotifyStatus,
  SpotifyTrack,
  VideoItem,
  WindowState,
} from "../types";

export function asAppError(e: unknown): AppError {
  if (e && typeof e === "object" && "code" in e && "message" in e) return e as AppError;
  return { code: "unknown", message: typeof e === "string" ? e : "Something went wrong." };
}

export const native = {
  bootstrap: () => invoke<Bootstrap>("get_bootstrap"),
  ready: () => invoke<void>("app_ready"),
  quit: () => invoke<void>("app_quit"),
  updatePrefs: (patch: PrefsPatch) => invoke<Preferences>("prefs_update", { patch }),
  setShortcut: (accelerator: string) => invoke<ShortcutStatus>("shortcut_set", { accelerator }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),

  setLayout: (layout: Layout, variant?: MiniVariant) => invoke<void>("window_set_layout", { layout, variant }),
  setAlwaysOnTop: (value: boolean) => invoke<void>("window_set_always_on_top", { value }),
  hide: () => invoke<void>("window_hide"),
  minimize: () => invoke<void>("window_minimize"),
  setFullscreen: (value: boolean) => invoke<void>("window_set_fullscreen", { value }),
  dock: (edge?: Edge, monitor?: string) => invoke<void>("window_dock", { edge, monitor }),
  undock: () => invoke<void>("window_undock"),
  dockExpand: () => invoke<void>("window_dock_expand"),
  dockCollapse: () => invoke<void>("window_dock_collapse"),
  dockSetPinned: (pinned: boolean) => invoke<void>("window_dock_set_pinned", { pinned }),
  monitors: () => invoke<MonitorInfo[]>("window_monitors"),

  surfaceShow: (kind: MediaKind, bounds: Bounds) => invoke<void>("surface_show", { kind, bounds }),
  surfaceHide: (kind: MediaKind) => invoke<void>("surface_hide", { kind }),
  surfaceClose: (kind: MediaKind) => invoke<void>("surface_close", { kind }),
  mediaCommand: (kind: MediaKind, command: MediaCommand) => invoke<void>("media_command", { kind, command }),
  parseUrl: (kind: MediaKind, input: string) => invoke<ParsedMedia>("media_parse_url", { kind, input }),
  metadata: (kind: MediaKind, url: string) => invoke<MediaMetadata>("media_metadata", { kind, url }),
  clearWebData: () => invoke<void>("clear_web_data"),

  youtubeSetApiKey: (key: string | null) => invoke<boolean>("youtube_set_api_key", { key }),
  youtubeSearch: (query: string) => invoke<VideoItem[]>("youtube_search", { query }),
  youtubePopular: () => invoke<VideoItem[]>("youtube_popular"),
  youtubeSearchExternal: (query: string) => invoke<void>("youtube_search_external", { query }),

  spotifyStatus: () => invoke<SpotifyStatus>("spotify_status"),
  spotifySetClientId: (clientId: string | null) => invoke<SpotifyStatus>("spotify_set_client_id", { clientId }),
  spotifyConnect: () => invoke<SpotifyStatus>("spotify_connect"),
  spotifyCancelConnect: () => invoke<void>("spotify_cancel_connect"),
  spotifyDisconnect: () => invoke<SpotifyStatus>("spotify_disconnect"),
  spotifyPlayback: () => invoke<SpotifyPlayback | null>("spotify_playback"),
  spotifyControl: (control: SpotifyControl) => invoke<void>("spotify_control", { control }),
  spotifyDevices: () => invoke<SpotifyDevice[]>("spotify_devices"),
  spotifyTransfer: (deviceId: string, play = true) => invoke<void>("spotify_transfer", { deviceId, play }),
  spotifyPlay: (uri: string, deviceId?: string, offset?: number) => invoke<void>("spotify_play", { uri, deviceId, offset }),
  /** SIDEPLAY's own Spotify device: music plays here, with no other app open. */
  spotifyDeviceStart: () => invoke<void>("spotify_device_start"),
  spotifyDeviceStop: () => invoke<void>("spotify_device_stop"),
  spotifyDeviceCommand: (command: MediaCommand) => invoke<void>("spotify_device_command", { command }),
  spotifySearch: (query: string, kind: SpotifySearchKind) => invoke<SpotifyItem[]>("spotify_search", { query, kind }),
  spotifyAlbumTracks: (uri: string) => invoke<SpotifyTrack[]>("spotify_album_tracks", { uri }),
  spotifyLikedTracks: (offset: number) => invoke<SpotifyPage<SpotifyTrack>>("spotify_liked_tracks", { offset }),
  spotifyTracksLiked: (uris: string[]) => invoke<boolean[]>("spotify_tracks_liked", { uris }),
  spotifySetTrackLiked: (uri: string, liked: boolean) => invoke<void>("spotify_set_track_liked", { uri, liked }),
  spotifySavedAlbums: (offset: number) => invoke<SpotifyPage<SpotifyItem>>("spotify_saved_albums", { offset }),
  /** Opens the desktop app, or the web player in the browser when it isn't installed. */
  spotifyOpenApp: () => invoke<"app" | "web">("spotify_open_app"),

  afterglowOpen: () => invoke<void>("afterglow_open"),
  afterglowReady: () => invoke<void>("afterglow_ready"),
  afterglowClose: () => invoke<void>("afterglow_close"),
  audioStart: (request: CaptureRequest, onFrame: (frame: AudioFrame) => void) => {
    const channel = new Channel<AudioFrame>();
    channel.onmessage = onFrame;
    return invoke<void>("audio_start", { request, onFrame: channel });
  },
  audioStop: () => invoke<void>("audio_stop"),
  lyricsFind: (query: { title: string; artist: string; durationSeconds: number; source: string }) => invoke<Lyrics | null>("lyrics_find", { query }),
};

export const events = {
  windowState: (handler: (state: WindowState) => void): Promise<UnlistenFn> =>
    listen<WindowState>("window://state", (e) => handler(e.payload)),
  media: (handler: (kind: MediaKind, event: MediaEvent) => void): Promise<UnlistenFn> =>
    listen<{ kind: MediaKind; event: MediaEvent }>("media://event", (e) => handler(e.payload.kind, e.payload.event)),
  afterglowState: (handler: (open: boolean) => void): Promise<UnlistenFn> =>
    listen<{ open: boolean }>("afterglow://state", (e) => handler(e.payload.open)),
  spotifyDevice: (handler: (event: DeviceEvent) => void): Promise<UnlistenFn> => listen<DeviceEvent>("spotify://device", (e) => handler(e.payload)),
};

export { emitTo, listen };
