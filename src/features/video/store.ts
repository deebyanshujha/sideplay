// The video session. It holds the one persistent YouTube player and its queue and
// history. Views read from here and can mount and unmount freely: nothing in this
// file depends on any view being on screen.
import { create } from "zustand";
import { onSurfacePlaying } from "../../media/audioFocus";
import { asAppError, events, native } from "../../services/native";
import { closeSurface, ensureSurface, isSurfaceOpen } from "../../services/surfaces";
import { useApp } from "../../store/appStore";
import { useNowPlaying } from "../../store/nowPlaying";
import type { MediaEvent, PlayerState, VideoItem } from "../../types";

export const VIDEO_MODULE = "youtube";

export interface VideoError {
  message: string;
  externalUrl?: string;
  retryable?: boolean;
}

export type VideoRoute = "home" | "watch";

interface VideoState {
  route: VideoRoute;
  /** The loaded video. Kept while paused, cleared only by closing the player. */
  current: VideoItem | null;
  currentUrl: string | null;
  loading: boolean;
  error: VideoError | null;
  state: PlayerState;
  position: number;
  duration: number;
  updatedAt: number;
  volume: number;
  muted: boolean;
  playlistIndex: number | null;
  playlistLength: number | null;
  search: { query: string; results: VideoItem[]; loading: boolean; error: string | null } | null;
  popular: { items: VideoItem[]; loading: boolean; error: string | null } | null;
}

const playback = {
  loading: false,
  error: null,
  state: "unstarted" as PlayerState,
  position: 0,
  duration: 0,
  updatedAt: 0,
  muted: false,
  playlistIndex: null,
  playlistLength: null,
};

export const useVideo = create<VideoState>(() => ({
  route: "home",
  current: null,
  currentUrl: null,
  volume: 70,
  search: null,
  popular: null,
  ...playback,
}));

const isPlayingState = (s: PlayerState) => s === "playing" || s === "buffering";
export const hasNextPlaylistItem = (s: VideoState) =>
  s.playlistLength != null && s.playlistIndex != null && s.playlistIndex + 1 < s.playlistLength;

function explain(code: number, url: string | null): VideoError {
  switch (code) {
    case 2:
      return { message: "YouTube rejected this video ID." };
    case 5:
      return { message: "This video can't play in the embedded player.", externalUrl: url ?? undefined };
    case 100:
    case 101:
    case 150:
    case 152:
      // YouTube also uses 101 and 150 for videos that don't exist, so the cause is unknown.
      // 152 is undocumented; in practice it's a video whose owner blocks this kind of embed.
      return {
        message: "This video can't play here. It may be private or removed, or its owner may not allow embedding.",
        externalUrl: url ?? undefined,
      };
    case 153:
      return { message: "YouTube couldn't identify this player (error 153).", externalUrl: url ?? undefined };
    default:
      return { message: `YouTube reported a player error (${code}).`, externalUrl: url ?? undefined };
  }
}

function publish() {
  const s = useVideo.getState();
  useNowPlaying.getState().set(
    VIDEO_MODULE,
    s.currentUrl
      ? {
          source: "youtube",
          trackId: s.current?.id,
          title: s.current?.title || "YouTube",
          subtitle: s.current?.channel ?? "",
          artwork: s.current?.thumbnail ?? null,
          isPlaying: isPlayingState(s.state),
          stalled: s.state === "buffering",
          position: s.position,
          duration: s.duration,
          updatedAt: s.updatedAt || Date.now(),
          volume: s.muted ? 0 : s.volume,
          canToggle: !s.error,
          canNext: queue().length > 0 || hasNextPlaylistItem(s),
          canPrevious: (s.playlistIndex ?? 0) > 0 || s.duration > 0,
          canSeek: s.duration > 0,
        }
      : null,
  );
}

const queue = () => useApp.getState().prefs.videoQueue;
const history = () => useApp.getState().prefs.videoHistory;

function remember(item: VideoItem) {
  if (!item.id) return;
  const next = [item, ...history().filter((v) => v.id !== item.id)].slice(0, 40);
  useApp.getState().updatePrefs({ videoHistory: next });
}

/** Fills in title, channel and thumbnail from oEmbed when a link gave only an ID. */
async function describe(item: VideoItem, url: string, loadedUrl = url) {
  if (item.title) return;
  try {
    const meta = await native.metadata("youtube", url);
    const filled: VideoItem = {
      ...item,
      title: meta.title ?? "YouTube video",
      channel: meta.author ?? "",
      thumbnail: item.thumbnail ?? (meta.thumbnail?.startsWith("https://i.ytimg.com/") ? meta.thumbnail : null),
    };
    const current = useVideo.getState();
    if (current.currentUrl !== loadedUrl || current.current?.id !== item.id) return;
    useVideo.setState({ current: filled });
    remember(filled);
    publish();
  } catch {
    // Playback doesn't depend on this.
  }
}

function onEvent(event: MediaEvent) {
  switch (event.type) {
    case "playerReady":
      useVideo.setState({ loading: false });
      break;
    case "playback": {
      const { state: before, current, currentUrl } = useVideo.getState();
      const id = currentUrl && event.playlistLength && event.url ? new URL(event.url).searchParams.get("v") : null;
      const item: VideoItem | null = id && id !== current?.id ? {
        id, title: "", channel: "", thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, durationSeconds: null,
      } : null;
      if (event.state === "playing" && before !== "playing") onSurfacePlaying("youtube");
      useVideo.setState({
        state: event.state,
        position: event.position,
        duration: event.duration,
        updatedAt: Date.now(),
        playlistIndex: event.playlistIndex,
        playlistLength: event.playlistLength,
        ...(item ? { current: item } : {}),
        ...(event.volume != null ? { volume: event.volume } : {}),
        ...(event.muted != null ? { muted: event.muted } : {}),
        ...(isPlayingState(event.state) ? { error: null, loading: false } : {}),
      });
      if (item && currentUrl) void describe(item, urlFor(item.id), currentUrl);
      // A finished video hands over to the queue once its playlist is exhausted.
      if (event.state === "ended" && before !== "ended" && !hasNextPlaylistItem(useVideo.getState())) {
        void videoActions.next();
      }
      publish();
      break;
    }
    case "error":
      useVideo.setState({ error: explain(event.code, useVideo.getState().currentUrl), loading: false });
      publish();
      break;
    case "autoplayBlocked":
      useVideo.setState({ loading: false });
      break;
    case "scriptFailed":
      useVideo.setState({ error: { message: "Couldn't reach YouTube. Check your connection.", retryable: true }, loading: false });
      void closeSurface("youtube");
      break;
  }
}

let listening: Promise<unknown> | null = null;

export function startListening() {
  listening ??= events.media((kind, event) => {
    if (kind === "youtube") onEvent(event);
  });
  return listening;
}

const urlFor = (id: string) => `https://www.youtube.com/watch?v=${id}`;

export const videoActions = {
  /** Plays a video now, opening the watch view. */
  async play(item: VideoItem, url = urlFor(item.id), route: VideoRoute = "watch") {
    await startListening();
    useVideo.setState({ ...playback, current: item, currentUrl: url, loading: true, route, updatedAt: Date.now() });
    publish();
    remember(item);
    useApp.getState().updatePrefs({ youtubeLastUrl: url });
    void describe(item, url);
    try {
      await ensureSurface("youtube");
      await native.mediaCommand("youtube", { type: "volume", percent: useVideo.getState().volume });
      await native.mediaCommand("youtube", { type: "load", url, autoplay: true });
    } catch (e) {
      useVideo.setState({ error: { message: asAppError(e).message, retryable: true }, loading: false });
    }
  },

  /** Plays a pasted link. Returns an error message for anything that isn't YouTube. */
  async playUrl(input: string): Promise<string | null> {
    try {
      const parsed = await native.parseUrl("youtube", input);
      if (parsed.kind !== "youtube") return "That isn't a YouTube link.";
      const item: VideoItem = { id: parsed.videoId ?? "", title: "", channel: "", thumbnail: parsed.videoId ? `https://i.ytimg.com/vi/${parsed.videoId}/mqdefault.jpg` : null, durationSeconds: null };
      await videoActions.play(item, parsed.canonicalUrl);
      return null;
    } catch (e) {
      return asAppError(e).message;
    }
  },

  enqueue(item: VideoItem) {
    if (queue().some((v) => v.id === item.id)) return;
    useApp.getState().updatePrefs({ videoQueue: [...queue(), item] });
    publish();
  },

  dequeue(id: string) {
    useApp.getState().updatePrefs({ videoQueue: queue().filter((v) => v.id !== id) });
    publish();
  },

  moveUp(id: string) {
    const list = [...queue()];
    const i = list.findIndex((v) => v.id === id);
    if (i > 0) {
      [list[i - 1], list[i]] = [list[i], list[i - 1]];
      useApp.getState().updatePrefs({ videoQueue: list });
    }
  },

  clearQueue() {
    useApp.getState().updatePrefs({ videoQueue: [] });
    publish();
  },

  async next() {
    const s = useVideo.getState();
    if (hasNextPlaylistItem(s)) return videoActions.command({ type: "next" });
    const [upcoming, ...rest] = queue();
    if (!upcoming) return;
    useApp.getState().updatePrefs({ videoQueue: rest });
    await videoActions.play(upcoming, urlFor(upcoming.id), s.route);
  },

  previous() {
    const s = useVideo.getState();
    if ((s.playlistIndex ?? 0) > 0) return videoActions.command({ type: "previous" });
    videoActions.seek(0);
  },

  retry() {
    const { current, currentUrl } = useVideo.getState();
    useVideo.setState({ error: null });
    if (current && currentUrl) void videoActions.play(current, currentUrl, useVideo.getState().route);
  },

  command(command: Parameters<typeof native.mediaCommand>[1]) {
    if (isSurfaceOpen("youtube")) native.mediaCommand("youtube", command).catch((e) => console.warn(e));
  },

  toggle() {
    videoActions.command({ type: isPlayingState(useVideo.getState().state) ? "pause" : "play" });
  },

  seek(seconds: number) {
    useVideo.setState({ position: seconds, updatedAt: Date.now() });
    videoActions.command({ type: "seek", seconds });
    publish();
  },

  setVolume(percent: number) {
    useVideo.setState({ volume: percent, muted: false });
    videoActions.command({ type: "volume", percent });
    useApp.getState().updatePrefs({ youtubeVolume: Math.round(percent) });
    publish();
  },

  setRoute(route: VideoRoute) {
    useVideo.setState({ route });
  },

  /** Ends the session: the only thing that closes the player webview. */
  async close() {
    if (useApp.getState().window.fullscreen) await native.setFullscreen(false);
    await closeSurface("youtube");
    useVideo.setState({ ...playback, current: null, currentUrl: null, route: "home" });
    publish();
  },

  async search(query: string) {
    if (!useApp.getState().youtubeApiKey) {
      await native.youtubeSearchExternal(query);
      return;
    }
    useVideo.setState({ search: { query, results: [], loading: true, error: null } });
    try {
      const results = await native.youtubeSearch(query);
      useVideo.setState({ search: { query, results, loading: false, error: null } });
    } catch (e) {
      useVideo.setState({ search: { query, results: [], loading: false, error: asAppError(e).message } });
    }
  },

  clearSearch() {
    useVideo.setState({ search: null });
  },

  /** Loaded once per session; it costs one unit of YouTube quota. */
  async loadPopular() {
    if (!useApp.getState().youtubeApiKey || useVideo.getState().popular) return;
    useVideo.setState({ popular: { items: [], loading: true, error: null } });
    try {
      useVideo.setState({ popular: { items: await native.youtubePopular(), loading: false, error: null } });
    } catch (e) {
      useVideo.setState({ popular: { items: [], loading: false, error: asAppError(e).message } });
    }
  },
};

export const isVideoPlaying = () => isPlayingState(useVideo.getState().state);
