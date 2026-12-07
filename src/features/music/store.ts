// The music session: Spotify's embedded player, and remote control of the user's
// account. Like the video session, it lives outside the views.
import { create } from "zustand";
import { onSurfacePlaying, registerFocusPause } from "../../media/audioFocus";
import { asAppError, events, native } from "../../services/native";
import { closeSurface, ensureSurface, isSurfaceOpen } from "../../services/surfaces";
import { useApp } from "../../store/appStore";
import { useNowPlaying } from "../../store/nowPlaying";
import type { AppError, DeviceEvent, MediaCommand, MediaEvent, PlayerState, SpotifyControl, SpotifyDevice, SpotifyItem, SpotifyPlayback, SpotifyRepeat, SpotifySearchKind, SpotifyStatus, SpotifyTrack } from "../../types";

export const MUSIC_MODULE = "spotify";

/** The same control as a command for SIDEPLAY's own player, where it has one. */
function deviceCommand(control: SpotifyControl): MediaCommand | null {
  switch (control.action) {
    case "play":
    case "pause":
    case "next":
    case "previous":
      return { type: control.action };
    case "seek":
      return { type: "seek", seconds: control.positionMs / 1000 };
    case "volume":
      return { type: "volume", percent: control.percent };
    default:
      return null;
  }
}

/** What playback must look like once a control has really taken effect, where that can be told. */
function expectation(control: SpotifyControl, before: SpotifyPlayback | null): ((p: SpotifyPlayback) => boolean) | null {
  switch (control.action) {
    case "next":
      return before?.uri ? (p) => p.uri !== before.uri : null;
    case "previous":
      // Previous may legitimately restart the current track instead.
      return before?.uri ? (p) => p.uri !== before.uri || p.progressMs < 4000 : null;
    case "shuffle":
      return (p) => p.shuffle === control.on;
    case "repeat":
      return (p) => p.repeat === control.mode;
    default:
      return null;
  }
}

// ---- Embedded player: plays inside SIDEPLAY, in Spotify's own player. ----

interface EmbedState {
  url: string | null;
  loading: boolean;
  error: string | null;
  retryable: boolean;
  title: string;
  subtitle: string;
  artwork: string | null;
  state: PlayerState;
  position: number;
  duration: number;
  updatedAt: number;
}

const embedInitial: EmbedState = {
  url: null,
  loading: false,
  error: null,
  retryable: false,
  title: "",
  subtitle: "",
  artwork: null,
  state: "unstarted",
  position: 0,
  duration: 0,
  updatedAt: 0,
};

export const useEmbed = create<EmbedState>(() => embedInitial);

// ---- Account: remote control of playback on the user's Spotify devices. ----

interface TrackList {
  tracks: SpotifyTrack[];
  loading: boolean;
  error: AppError | null;
}

const emptyTracks: TrackList = { tracks: [], loading: false, error: null };
const initialLibrary = {
  searchKind: "album" as SpotifySearchKind,
  results: [] as SpotifyItem[],
  query: "",
  searching: false,
  searchError: null as AppError | null,
  savedAlbums: { items: [] as SpotifyItem[], nextOffset: 0 as number | null, loading: false, error: null as AppError | null },
  album: null as (TrackList & { item: SpotifyItem }) | null,
  liked: { ...emptyTracks, nextOffset: 0 as number | null },
  likedByUri: {} as Partial<Record<string, boolean>>,
  savingLikes: {} as Partial<Record<string, boolean>>,
  likeError: null as AppError | null,
};

let libraryVersion = 0;
let likedPageVersion = 0;
let searchVersion = 0;
let albumVersion = 0;
let playVersion = 0;
let pendingPlay: number | null = null;
let playTail = Promise.resolve();
let playCommandVersion = 0;
let transportTail: Promise<unknown> = Promise.resolve();
let dispatchedPlayIntent: AccountState["playIntent"] = null;
let playbackPollSequence = 0;
let appliedPollSequence = 0;

function resetLibrary() {
  libraryVersion++;
  searchVersion++;
  albumVersion++;
  playVersion++;
  playCommandVersion++;
  pendingPlay = null;
  useAccount.setState({ ...initialLibrary, playIntent: null });
}

function canSuggest(p: SpotifyPlayback) {
  return p.repeat === "off" && !p.contextUri && !!p.uri?.startsWith("spotify:track:") && !!p.subtitle.trim();
}

interface AccountState extends Omit<typeof initialLibrary, "liked"> {
  liked: TrackList & { nextOffset: number | null };
  status: SpotifyStatus;
  clientId: string | null;
  playback: SpotifyPlayback | null;
  playIntent: { playing: boolean; deviceId: string | null; progressMs: number; at: number } | null;
  /** When `playback` was fetched, for extrapolating progress between polls. */
  fetchedAt: number;
  polled: boolean;
  error: AppError | null;
  devices: SpotifyDevice[];
  /** Which Spotify was opened and is being waited for as a device. */
  opening: "app" | "web" | null;
  /** SIDEPLAY's own Spotify device, which plays the audio right here. */
  here: HereDevice;
}

export interface HereDevice {
  status: "off" | "starting" | "ready" | "failed";
  deviceId: string | null;
  problem: AppError | null;
}

export const useAccount = create<AccountState>(() => ({
  status: { clientIdConfigured: false, connected: false, connecting: false, displayName: null, redirectUri: "", needsReconnect: false },
  clientId: null,
  playback: null,
  playIntent: null,
  fetchedAt: 0,
  polled: false,
  error: null,
  devices: [],
  ...initialLibrary,
  opening: null,
  here: { status: "off", deviceId: null, problem: null },
}));

function activePlayIntent({ playback, playIntent }: AccountState) {
  return playback && playIntent?.deviceId === (playback.device?.id ?? null) ? playIntent : null;
}

export function playbackIsPlaying(state: AccountState) {
  return activePlayIntent(state)?.playing ?? !!state.playback?.isPlaying;
}

function confirmPlayIntent(playback: SpotifyPlayback | null, intent = useAccount.getState().playIntent) {
  if (!intent || intent !== dispatchedPlayIntent || useAccount.getState().playIntent !== intent) return;
  if (playback && intent.deviceId === (playback.device?.id ?? null) && intent.playing === playback.isPlaying) {
    useAccount.setState({ playIntent: null });
  }
}

// ---- SIDEPLAY's own device: Spotify's Web Playback SDK in a hidden player webview.
// ---- Runs whenever My Spotify is connected, so music plays without any other app.

const DEVICE_PROBLEMS: Record<Extract<DeviceEvent, { type: "deviceProblem" }>["problem"], AppError> = {
  authentication: {
    code: "spotify_device_scope",
    message: "To play music inside SIDEPLAY, Spotify needs one more permission. Reconnect once to allow it.",
  },
  account: {
    code: "spotify_premium_required",
    message: "Playing inside SIDEPLAY needs Spotify Premium. You can still control Spotify on your other devices.",
  },
  initialization: {
    code: "spotify_device_unsupported",
    message: "This PC can't play Spotify's protected audio inside SIDEPLAY. Use the Spotify app or another device instead.",
  },
  playback: { code: "spotify_device_playback", message: "Spotify couldn't play that inside SIDEPLAY. Try again." },
};

const setHere = (patch: Partial<HereDevice>) => useAccount.setState((s) => ({ here: { ...s.here, ...patch } }));
const hereId = () => (useAccount.getState().here.status === "ready" ? useAccount.getState().here.deviceId : null);
const playingHere = () => {
  const { playback, here } = useAccount.getState();
  return !!playback?.isPlaying && !!here.deviceId && playback.device?.id === here.deviceId;
};

let deviceListening: Promise<unknown> | null = null;
let startTimer: ReturnType<typeof setTimeout> | undefined;
let autoAdvancedUri: string | null = null;

function onDeviceEvent(event: DeviceEvent) {
  switch (event.type) {
    case "deviceReady":
      clearTimeout(startTimer);
      setHere({ status: "ready", deviceId: event.deviceId, problem: null });
      void account.fetchPlayback().catch(() => {});
      break;
    case "deviceLost":
      // The SDK reconnects by itself; until then there's nothing here to play on.
      setHere({ status: "starting", deviceId: null });
      break;
    case "deviceProblem":
      if (event.problem === "playback") {
        useAccount.setState({ error: DEVICE_PROBLEMS.playback, playIntent: null });
        publish();
      } else {
        clearTimeout(startTimer);
        setHere({ status: "failed", deviceId: null, problem: DEVICE_PROBLEMS[event.problem] });
      }
      break;
    case "scriptFailed":
      clearTimeout(startTimer);
      setHere({ status: "failed", deviceId: null, problem: { code: "network", message: "Couldn't reach Spotify to start the player here. Check your connection." } });
      break;
    case "deviceState": {
      // The SDK is the authority on its own playback, and knows the moment it changes.
      const { here, playback: previous } = useAccount.getState();
      if (!here.deviceId) break;
      const wasPlaying = playingHere();
      const sameDevice = previous?.device?.id === here.deviceId;
      const endedStandalone = event.paused && event.durationMs > 0 && event.positionMs >= event.durationMs - 1200 && !event.contextUri && event.repeat === 0;
      sdkStateAt = Date.now();
      useAccount.setState({
        fetchedAt: Date.now(),
        polled: true,
        playback: {
          isPlaying: !event.paused,
          progressMs: event.positionMs,
          durationMs: event.durationMs,
          title: event.title,
          subtitle: event.artists,
          uri: event.uri,
          contextUri: event.contextUri,
          artwork: event.artwork,
          device: {
            id: here.deviceId,
            name: "SIDEPLAY",
            kind: "Computer",
            isActive: true,
            volumePercent: sameDevice ? (previous?.device?.volumePercent ?? 70) : 70,
            supportsVolume: true,
          },
          canSeek: true,
          canNext: event.canNext,
          canPrevious: event.canPrevious,
          canToggle: true,
          shuffle: event.shuffle,
          repeat: event.repeat === 2 ? "track" : event.repeat === 1 ? "context" : "off",
          canShuffle: true,
          canRepeat: true,
        },
      });
      confirmPlayIntent(useAccount.getState().playback);
      publish();
      if (!wasPlaying && playingHere()) onSurfacePlaying("spotify");
      if (endedStandalone && event.uri && autoAdvancedUri !== event.uri) {
        autoAdvancedUri = event.uri;
        void account.playSuggested(event.uri, event.artists);
      }
      break;
    }
    case "deviceIdle":
      // Playback moved to another device or stopped: the Web API knows where.
      sdkStateAt = 0;
      void account.fetchPlayback().catch(() => {});
      break;
  }
}

/** When SIDEPLAY's own device last reported its state. Polls don't override it. */
let sdkStateAt = 0;
const sdkIsCurrent = () => Date.now() - sdkStateAt < 20_000 && useAccount.getState().playback?.device?.id === hereId();

/** Keeps the device running exactly while My Spotify is connected. */
function syncDevice() {
  const should = mode() === "account" && useAccount.getState().status.connected;
  const { status } = useAccount.getState().here;
  if (should && status === "off") {
    setHere({ status: "starting", problem: null });
    deviceListening ??= events.spotifyDevice(onDeviceEvent);
    void deviceListening.then(() => native.spotifyDeviceStart()).catch((e) => setHere({ status: "failed", problem: asAppError(e) }));
    startTimer = setTimeout(() => {
      if (useAccount.getState().here.status === "starting") {
        setHere({ status: "failed", problem: { code: "spotify_device_timeout", message: "The player inside SIDEPLAY didn't start. Retry, or play on another device." } });
      }
    }, 25_000);
  } else if (!should && status !== "off") {
    clearTimeout(startTimer);
    setHere({ status: "off", deviceId: null, problem: null });
    void native.spotifyDeviceStop().catch(() => {});
  }
}

/**
 * Starts SIDEPLAY's device over and resolves with its new id, or null if it doesn't
 * come back. Used when Spotify has forgotten the old one ("Device not found"), which
 * otherwise only cleared by quitting SIDEPLAY.
 */
async function reviveHere(timeoutMs = 20_000): Promise<string | null> {
  await account.restartHere();
  return new Promise((resolve) => {
    let settled = false;
    const done = (id: string | null) => {
      if (settled) return;
      settled = true;
      unsubscribe();
      clearTimeout(timer);
      resolve(id);
    };
    const check = ({ here }: { here: HereDevice }) => {
      if (here.status === "ready" && here.deviceId) done(here.deviceId);
      else if (here.status === "failed" || here.status === "off") done(null);
    };
    const unsubscribe = useAccount.subscribe(check);
    const timer = setTimeout(() => done(null), timeoutMs);
    check(useAccount.getState());
  });
}

registerFocusPause("spotify", () => {
  if (playingHere()) void account.control({ action: "pause" });
});

const mode = () => useApp.getState().prefs.spotifyMode;

export function publish() {
  const set = useNowPlaying.getState().set;
  if (mode() === "embed") {
    const e = useEmbed.getState();
    set(
      MUSIC_MODULE,
      e.url
        ? {
            source: "spotify-embed",
            title: e.title || "Spotify",
            subtitle: e.subtitle,
            artwork: e.artwork,
            isPlaying: e.state === "playing" || e.state === "buffering",
            stalled: e.state === "buffering",
            position: e.position,
            duration: e.duration,
            updatedAt: e.updatedAt || Date.now(),
            volume: null,
            canToggle: !e.error,
            canNext: false,
            canPrevious: false,
            canSeek: e.duration > 0,
          }
        : null,
    );
    return;
  }
  const state = useAccount.getState();
  const { playback: p, fetchedAt } = state;
  const intent = activePlayIntent(state);
  set(
    MUSIC_MODULE,
    p
      ? {
          source: "spotify",
          trackId: p.uri,
          title: p.title || "Spotify",
          subtitle: p.subtitle,
          artwork: p.artwork,
          isPlaying: playbackIsPlaying(state),
          position: (intent?.progressMs ?? p.progressMs) / 1000,
          duration: p.durationMs / 1000,
          updatedAt: intent?.at ?? fetchedAt,
          volume: p.device?.supportsVolume ? (p.device.volumePercent ?? null) : null,
          canToggle: p.canToggle,
          canNext: p.canNext || canSuggest(p),
          canPrevious: p.canPrevious || (p.canSeek && p.durationMs > 0),
          canSeek: p.canSeek,
        }
      : null,
  );
}

let metadataFor: string | null = null;

async function refreshEmbedMetadata(url: string) {
  if (metadataFor === url) return;
  metadataFor = url;
  try {
    const meta = await native.metadata("spotify", url);
    if (metadataFor !== url) return;
    useEmbed.setState({ title: meta.title ?? "", subtitle: meta.author ?? "", artwork: meta.thumbnail });
    publish();
  } catch {
    // Only decoration; the embed shows its own title and artwork anyway.
  }
}

function onEmbedEvent(event: MediaEvent) {
  switch (event.type) {
    case "playerReady":
      useEmbed.setState({ loading: false });
      break;
    case "playback": {
      // Only the transition counts: this event repeats for as long as audio plays.
      if (event.state === "playing" && useEmbed.getState().state !== "playing") onSurfacePlaying("spotify");
      useEmbed.setState({ state: event.state, position: event.position, duration: event.duration, updatedAt: Date.now(), loading: false });
      if (event.url) {
        const id = event.url.split(":").pop();
        const kind = event.url.split(":")[1];
        if (id && kind) void refreshEmbedMetadata(`https://open.spotify.com/${kind}/${id}`);
      }
      publish();
      break;
    }
    case "scriptFailed":
      useEmbed.setState({ error: "Couldn't reach Spotify. Check your connection.", retryable: true, loading: false });
      void closeSurface("spotify");
      break;
  }
}

let listening: Promise<unknown> | null = null;

export function startListening() {
  listening ??= events.media((kind, event) => {
    if (kind === "spotify") onEmbedEvent(event);
  });
  return listening;
}

export const embedActions = {
  async load(input: string, autoplay = true): Promise<void> {
    let canonical: string;
    try {
      const parsed = await native.parseUrl("spotify", input);
      canonical = parsed.canonicalUrl;
    } catch (e) {
      useEmbed.setState({ error: asAppError(e).message, retryable: false });
      return;
    }
    await startListening();
    metadataFor = null;
    useEmbed.setState({ ...embedInitial, url: canonical, loading: true });
    publish();
    useApp.getState().updatePrefs({ spotifyLastUrl: canonical });
    void refreshEmbedMetadata(canonical);
    try {
      await ensureSurface("spotify");
      await native.mediaCommand("spotify", { type: "load", url: canonical, autoplay });
    } catch (e) {
      useEmbed.setState({ error: asAppError(e).message, retryable: true, loading: false });
    }
  },
  retry() {
    const { url } = useEmbed.getState();
    useEmbed.setState({ error: null });
    if (url) void embedActions.load(url);
  },
  command(command: Parameters<typeof native.mediaCommand>[1]) {
    if (isSurfaceOpen("spotify")) native.mediaCommand("spotify", command).catch((e) => console.warn(e));
  },
  toggle() {
    embedActions.command({ type: "toggle" });
  },
  seek(seconds: number) {
    useEmbed.setState({ position: seconds, updatedAt: Date.now() });
    embedActions.command({ type: "seek", seconds });
    publish();
  },
  async close() {
    metadataFor = null;
    await closeSurface("spotify");
    useEmbed.setState(embedInitial);
    publish();
  },
};

// ---- Account polling. Runs while Music is open and visible, or AFTERGLOW is showing
// ---- it. Never while hidden: nobody is looking, and Spotify's quota is limited.

const POLL_PLAYING_MS = 5_000;
const POLL_IDLE_MS = 12_000;
const POLL_ERROR_MS = 30_000;

let pollTimer: ReturnType<typeof setTimeout> | undefined;
let pollWanted = false;
let pollGeneration = 0;

async function pollOnce(generation: number) {
  try {
    const playback = await account.fetchPlayback();
    if (generation !== pollGeneration) return;
    if (
      playback && !playback.isPlaying && playback.durationMs > 0 &&
      playback.progressMs >= playback.durationMs - 1500 && playback.repeat === "off" &&
      !playback.contextUri && playback.uri && autoAdvancedUri !== playback.uri
    ) {
      autoAdvancedUri = playback.uri;
      void account.playSuggested(playback.uri, playback.subtitle);
    }
    schedule(playback?.isPlaying ? POLL_PLAYING_MS : POLL_IDLE_MS, generation);
  } catch (e) {
    if (generation !== pollGeneration) return;
    const error = asAppError(e);
    // These need the user to act first, so polling again can't change anything.
    const terminal = ["spotify_not_connected", "spotify_not_configured", "spotify_auth_revoked", "spotify_invalid_client", "spotify_not_allowlisted"];
    if (terminal.includes(error.code)) return;
    const delay = error.retryAfter ? error.retryAfter * 1000 : POLL_ERROR_MS;
    schedule(Math.max(delay, POLL_IDLE_MS), generation);
  }
}

function schedule(delay: number, generation: number) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(() => void pollOnce(generation), delay);
}

function syncPolling() {
  syncDevice();
  const app = useApp.getState();
  const watching = (pollWanted && app.window.visible) || app.afterglowOpen;
  const should = watching && app.prefs.spotifyMode === "account" && useAccount.getState().status.connected;
  pollGeneration++;
  clearTimeout(pollTimer);
  if (should) void pollOnce(pollGeneration);
}

export function setPollingWanted(wanted: boolean) {
  pollWanted = wanted;
  syncPolling();
}

useApp.subscribe((state, previous) => {
  if (
    state.window.visible !== previous.window.visible ||
    state.afterglowOpen !== previous.afterglowOpen ||
    state.prefs.spotifyMode !== previous.prefs.spotifyMode
  ) {
    syncPolling();
    publish();
  }
});

export const account = {
  async refreshStatus() {
    const status = await native.spotifyStatus();
    if (!status.connected && useAccount.getState().status.connected) resetLibrary();
    useAccount.setState({ status });
    return status;
  },

  async fetchPlayback() {
    const commandVersion = playCommandVersion;
    const sequence = ++playbackPollSequence;
    const { playIntent } = useAccount.getState();
    try {
      const playback = await native.spotifyPlayback();
      if (commandVersion !== playCommandVersion || sequence < appliedPollSequence) return useAccount.getState().playback;
      appliedPollSequence = sequence;
      // The Web API lags the SDK by up to a second or two. For SIDEPLAY's own device,
      // a poll must not put back the song that was just skipped.
      if (sdkIsCurrent() && (!playback || playback.device?.id === hereId())) {
        useAccount.setState({ polled: true, error: null });
        return useAccount.getState().playback;
      }
      useAccount.setState({ playback, fetchedAt: Date.now(), polled: true, error: null });
      confirmPlayIntent(playback, playIntent);
      publish();
      return playback;
    } catch (e) {
      if (commandVersion !== playCommandVersion || sequence < appliedPollSequence) return useAccount.getState().playback;
      useAccount.setState({ error: asAppError(e), polled: true });
      await account.refreshStatus();
      throw e;
    }
  },

  async saveClientId(clientId: string): Promise<AppError | null> {
    try {
      const status = await native.spotifySetClientId(clientId || null);
      if (useAccount.getState().clientId !== (clientId.trim() || null)) resetLibrary();
      useAccount.setState({ status, clientId: clientId.trim() || null, error: null });
      return null;
    } catch (e) {
      return asAppError(e);
    }
  },

  async connect() {
    useAccount.setState((s) => ({ status: { ...s.status, connecting: true }, error: null }));
    try {
      const status = await native.spotifyConnect();
      // Keep the navigation in place when granting the new library permission.
      libraryVersion++;
      useAccount.setState({
        liked: initialLibrary.liked, savedAlbums: initialLibrary.savedAlbums,
        likedByUri: {}, savingLikes: {}, likeError: null,
      });
      useAccount.setState({ status });
      // A new login may carry the permission the device was missing.
      if (useAccount.getState().here.status === "failed") await account.restartHere();
      syncPolling();
    } catch (e) {
      const error = asAppError(e);
      useAccount.setState({ error: error.code === "spotify_cancelled" ? null : error });
      await account.refreshStatus();
    }
  },

  cancelConnect: () => void native.spotifyCancelConnect(),

  async restartHere() {
    clearTimeout(startTimer);
    await native.spotifyDeviceStop().catch(() => {});
    setHere({ status: "off", deviceId: null, problem: null });
    syncDevice();
  },

  async disconnect() {
    const status = await native.spotifyDisconnect();
    resetLibrary();
    useAccount.setState({ status, playback: null, playIntent: null, devices: [], error: null, polled: false });
    syncPolling();
    publish();
  },

  /** Sends a control, shows Spotify's real answer and reads back the real state. */
  async control(control: SpotifyControl) {
    const before = useAccount.getState().playback;
    // On SIDEPLAY's own device, transport goes straight to the player: it acts at once
    // and reports the new state itself.
    const direct = deviceCommand(control);
    if (direct && hereId() && before?.device?.id === hereId()) {
      try {
        await native.spotifyDeviceCommand(direct);
        useAccount.setState({ error: null });
        return true;
      } catch (e) {
        useAccount.setState({ error: asAppError(e) });
        return false;
      }
    }
    try {
      await native.spotifyControl(control);
      useAccount.setState({ error: null });
    } catch (e) {
      useAccount.setState({ error: asAppError(e) });
      return false;
    }
    const expected = expectation(control, before);
    if (!expected) {
      // Spotify applies commands asynchronously, so an immediate read can be stale.
      setTimeout(() => void account.fetchPlayback().catch(() => {}), 450);
      return true;
    }
    // Spotify accepting a command doesn't mean the device carried it out, so keep
    // reading until it has, and say so if it never does.
    for (const wait of [350, 500, 700, 900, 1300, 1800]) {
      await new Promise((r) => setTimeout(r, wait));
      let playback: SpotifyPlayback | null;
      try {
        playback = await native.spotifyPlayback();
      } catch {
        continue;
      }
      if (playback && expected(playback)) {
        useAccount.setState({ playback, fetchedAt: Date.now() });
        publish();
        return true;
      }
    }
    const device = before?.device?.name ?? "Your Spotify device";
    const web = /web player/i.test(device);
    useAccount.setState({
      error: {
        code: "spotify_device_unresponsive",
        message: web
          ? `Spotify accepted that, but ${device} didn't respond. Browsers put background tabs to sleep: click the Spotify tab once, or install the Spotify app, which always responds.`
          : `Spotify accepted that, but ${device} didn't respond. Check that Spotify is still open on it.`,
      },
    });
    void account.fetchPlayback().catch(() => {});
    return false;
  },

  toggleShuffle() {
    const p = useAccount.getState().playback;
    if (!p) return;
    useAccount.setState({ playback: { ...p, shuffle: !p.shuffle } });
    void account.control({ action: "shuffle", on: !p.shuffle });
  },

  /** Cycles like Spotify does: in order, then loop the list, then loop the track. */
  cycleRepeat() {
    const p = useAccount.getState().playback;
    if (!p) return;
    const mode: SpotifyRepeat = p.repeat === "off" ? "context" : p.repeat === "context" ? "track" : "off";
    useAccount.setState({ playback: { ...p, repeat: mode } });
    void account.control({ action: "repeat", mode });
  },

  async togglePlay() {
    const state = useAccount.getState();
    if (!state.playback?.canToggle) return;
    const at = Date.now();
    const playing = playbackIsPlaying(state);
    const current = activePlayIntent(state);
    const elapsed = playing ? Math.max(0, at - (current?.at ?? state.fetchedAt)) : 0;
    const progressMs = Math.min(state.playback.durationMs, (current?.progressMs ?? state.playback.progressMs) + elapsed);
    const intent = { playing: !playing, deviceId: state.playback.device?.id ?? null, at, progressMs };
    playCommandVersion++;
    useAccount.setState({ playIntent: intent });
    publish();
    const timeout = setTimeout(() => {
      if (useAccount.getState().playIntent !== intent) return;
      useAccount.setState({ playIntent: null });
      publish();
      void account.fetchPlayback().catch(() => {});
    }, 4500);
    const sent = transportTail.then(() => {
      if (useAccount.getState().playIntent !== intent) return false;
      dispatchedPlayIntent = intent;
      return account.control({ action: intent.playing ? "play" : "pause" });
    });
    transportTail = sent;
    if (await sent) {
      if (intent.deviceId !== hereId()) {
        setTimeout(() => {
          if (useAccount.getState().playIntent === intent) void account.fetchPlayback().catch(() => {});
        }, 1250);
      }
      return;
    }
    clearTimeout(timeout);
    if (useAccount.getState().playIntent === intent) {
      useAccount.setState({ playIntent: null });
      publish();
    }
  },

  seek(seconds: number) {
    useAccount.setState((s) => (s.playback ? { playback: { ...s.playback, progressMs: seconds * 1000 }, fetchedAt: Date.now() } : s));
    publish();
    void account.control({ action: "seek", positionMs: Math.round(seconds * 1000) });
  },

  setVolume(percent: number) {
    useAccount.setState((s) =>
      s.playback?.device ? { playback: { ...s.playback, device: { ...s.playback.device, volumePercent: Math.round(percent) } } } : s,
    );
    publish();
    void account.control({ action: "volume", percent: Math.round(percent) });
  },

  /** Plays here when SIDEPLAY's own device is up, otherwise wherever Spotify is. */
  playUri(uri: string, offset?: number) {
    const request = ++playVersion;
    pendingPlay = request;
    playTail = playTail.then(() => account.startPlayback(uri, offset, request)).finally(() => {
      if (pendingPlay === request) pendingPlay = null;
    });
    return playTail;
  },

  async startPlayback(uri: string, offset: number | undefined, request: number) {
    if (request !== playVersion) return;
    try {
      try {
        await native.spotifyPlay(uri, hereId() ?? undefined, offset);
      } catch (e) {
        if (request !== playVersion || asAppError(e).code !== "spotify_device_gone") throw e;
        useAccount.setState({ error: asAppError(e) });
        const revived = await reviveHere();
        if (request !== playVersion) return;
        try {
          // A fresh device can take a moment before Spotify accepts commands for it.
          if (!revived) throw e;
          await native.spotifyPlay(uri, revived, offset).catch(async (again) => {
            if (asAppError(again).code !== "spotify_device_gone") throw again;
            await new Promise((r) => setTimeout(r, 1500));
            if (request === playVersion) await native.spotifyPlay(uri, revived, offset);
          });
        } catch {
          // Still nothing here: play wherever Spotify is active instead.
          if (request === playVersion) await native.spotifyPlay(uri, undefined, offset);
        }
      }
      if (request !== playVersion) return;
      useAccount.setState({ error: null });
      setTimeout(() => {
        if (request === playVersion) void account.fetchPlayback().catch(() => {});
      }, 600);
    } catch (e) {
      if (request !== playVersion) return;
      useAccount.setState({ error: asAppError(e) });
      if (asAppError(e).code === "spotify_no_device") void account.loadDevices();
    }
  },

  /** Advance a standalone track with a different track from the same artist. */
  async playSuggested(currentUri: string, artists: string) {
    const request = playVersion;
    const state = useAccount.getState();
    if (pendingPlay !== null || state.playback?.repeat !== "off" || state.playback?.contextUri) return;
    const query = artists.split(",")[0]?.trim();
    if (!query) return;
    try {
      const candidates = await native.spotifySearch(query, "track");
      if (request !== playVersion || useAccount.getState().playback?.uri !== currentUri) return;
      const tracks = candidates.filter((item) => item.kind === "track" && item.uri !== currentUri);
      if (tracks.length) await account.playUri(tracks[Math.floor(Math.random() * tracks.length)].uri);
    } catch (e) {
      if (request === playVersion) useAccount.setState({ error: asAppError(e) });
    }
  },

  next() {
    const p = useAccount.getState().playback;
    if (!p) return;
    if (p.uri && canSuggest(p)) void account.playSuggested(p.uri, p.subtitle);
    else if (p.canNext) void account.control({ action: "next" });
  },

  previous() {
    const p = useAccount.getState().playback;
    if (p?.canPrevious) void account.control({ action: "previous" });
    else if (p?.canSeek) account.seek(0);
  },

  async loadDevices() {
    try {
      useAccount.setState({ devices: await native.spotifyDevices() });
    } catch (e) {
      useAccount.setState({ error: asAppError(e) });
    }
  },

  async transfer(deviceId: string) {
    try {
      try {
        await native.spotifyTransfer(deviceId);
      } catch (e) {
        // Moving playback to a SIDEPLAY device Spotify has forgotten: start a fresh one.
        if (asAppError(e).code !== "spotify_device_gone" || deviceId !== hereId()) throw e;
        const revived = await reviveHere();
        if (!revived) throw e;
        await native.spotifyTransfer(revived);
      }
      useAccount.setState({ error: null });
      setTimeout(() => void account.fetchPlayback().catch(() => {}), 700);
    } catch (e) {
      useAccount.setState({ error: asAppError(e) });
    }
  },

  /**
   * Opens the Spotify app (or the web player when it isn't installed), waits for
   * it to appear as a device, then makes it the active one without starting audio.
   */
  async openSpotifyApp() {
    let opened: "app" | "web";
    try {
      opened = await native.spotifyOpenApp();
    } catch (e) {
      useAccount.setState({ error: asAppError(e) });
      return;
    }
    useAccount.setState({ opening: opened, error: null });
    // The web player only registers once the page has loaded and the user is signed in.
    const deadline = Date.now() + (opened === "web" ? 90_000 : 30_000);
    try {
      while (Date.now() < deadline && useAccount.getState().opening === opened) {
        await new Promise((r) => setTimeout(r, 2500));
        await account.loadDevices();
        const devices = useAccount.getState().devices.filter((d) => d.id);
        const device = devices.find((d) => d.kind === "Computer") ?? devices[0];
        if (device?.id) {
          if (!device.isActive) await native.spotifyTransfer(device.id, false);
          useAccount.setState({ error: null });
          setTimeout(() => void account.fetchPlayback().catch(() => {}), 700);
          return;
        }
      }
    } catch (e) {
      useAccount.setState({ error: asAppError(e) });
    } finally {
      useAccount.setState((s) => (s.opening === opened ? { opening: null } : s));
    }
  },

  async loadSavedAlbums() {
    const { savedAlbums } = useAccount.getState();
    if (savedAlbums.loading || savedAlbums.nextOffset === null) return;
    const version = libraryVersion;
    useAccount.setState({ savedAlbums: { ...savedAlbums, loading: true, error: null } });
    try {
      const page = await native.spotifySavedAlbums(savedAlbums.nextOffset);
      if (version === libraryVersion) {
        useAccount.setState({ savedAlbums: { items: [...savedAlbums.items, ...page.items], nextOffset: page.nextOffset, loading: false, error: null } });
      }
    } catch (e) {
      if (version === libraryVersion) useAccount.setState({ savedAlbums: { ...savedAlbums, loading: false, error: asAppError(e) } });
    }
  },

  async search(query: string, kind = useAccount.getState().searchKind) {
    const version = ++searchVersion;
    query = query.trim();
    useAccount.setState({ query, searchKind: kind, searching: !!query, searchError: null, results: [] });
    if (!query) return;
    try {
      const results = await native.spotifySearch(query, kind);
      if (version === searchVersion) {
        useAccount.setState({ results });
        void account.checkLiked(results.map((item) => item.uri));
      }
    } catch (e) {
      if (version === searchVersion) useAccount.setState({ searchError: asAppError(e) });
    } finally {
      if (version === searchVersion) useAccount.setState({ searching: false });
    }
  },

  async loadAlbum(item: SpotifyItem) {
    const version = ++albumVersion;
    useAccount.setState({ album: { ...emptyTracks, item, loading: true } });
    try {
      const tracks = await native.spotifyAlbumTracks(item.uri);
      if (version === albumVersion) {
        useAccount.setState({ album: { ...emptyTracks, item, tracks } });
        void account.checkLiked(tracks.map((track) => track.uri));
      }
    } catch (e) {
      if (version === albumVersion) useAccount.setState({ album: { ...emptyTracks, item, error: asAppError(e) } });
    }
  },

  closeAlbum() {
    albumVersion++;
    useAccount.setState({ album: null });
  },

  async checkLiked(uris: string[]) {
    const { likedByUri } = useAccount.getState();
    const unknown = [...new Set(uris)].filter((uri) => uri.startsWith("spotify:track:") && likedByUri[uri] === undefined);
    const version = libraryVersion;
    for (let i = 0; i < unknown.length && version === libraryVersion; i += 40) {
      const batch = unknown.slice(i, i + 40);
      try {
        const saved = await native.spotifyTracksLiked(batch);
        if (version !== libraryVersion) return;
        useAccount.setState((s) => {
          const likedByUri = { ...s.likedByUri };
          batch.forEach((uri, index) => { likedByUri[uri] ??= saved[index]; });
          return { likedByUri };
        });
      } catch {
        return;
      }
    }
  },

  async toggleLiked(uri: string) {
    const { likedByUri, savingLikes } = useAccount.getState();
    if (savingLikes[uri]) return;
    const version = libraryVersion;
    useAccount.setState({ savingLikes: { ...savingLikes, [uri]: true }, likeError: null });
    try {
      const liked = likedByUri[uri] ?? (await native.spotifyTracksLiked([uri]))[0];
      if (version !== libraryVersion) return;
      await native.spotifySetTrackLiked(uri, !liked);
      if (version !== libraryVersion) return;
      likedPageVersion++;
      useAccount.setState((s) => ({
        likedByUri: { ...s.likedByUri, [uri]: !liked },
        liked: { ...initialLibrary.liked, tracks: s.liked.tracks.filter((track) => track.uri !== uri) },
      }));
    } catch (e) {
      if (version === libraryVersion) useAccount.setState({ likeError: asAppError(e) });
    } finally {
      if (version === libraryVersion) {
        useAccount.setState((s) => ({ savingLikes: { ...s.savingLikes, [uri]: false } }));
      }
    }
  },

  async loadLiked() {
    const { liked } = useAccount.getState();
    if (liked.loading || liked.nextOffset === null) return;
    const version = libraryVersion;
    const pageVersion = likedPageVersion;
    useAccount.setState({ liked: { ...liked, loading: true, error: null } });
    try {
      const page = await native.spotifyLikedTracks(liked.nextOffset);
      if (version !== libraryVersion || pageVersion !== likedPageVersion) return;
      useAccount.setState((s) => ({
        liked: { tracks: [...(liked.nextOffset === 0 ? [] : liked.tracks), ...page.items], loading: false, error: null, nextOffset: page.nextOffset },
        likedByUri: { ...s.likedByUri, ...Object.fromEntries(page.items.map((track) => [track.uri, true])) },
      }));
    } catch (e) {
      if (version === libraryVersion && pageVersion === likedPageVersion) useAccount.setState({ liked: { ...liked, loading: false, error: asAppError(e) } });
    }
  },
};
