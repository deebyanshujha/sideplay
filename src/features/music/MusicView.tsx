import { ExternalLink, Laptop, ListMusic, Music2, Pause, Play, RefreshCw, Repeat, Repeat1, RotateCw, Search, Shuffle, SkipBack, SkipForward, Smartphone, Speaker, Volume1, Volume2, X } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { Artwork } from "../../design/Artwork";
import { Button, Eq, formatTime, IconButton, LoadingLine, Notice, QueryField, Segmented, Slider } from "../../design/ui";
import { useArtworkTint } from "../../hooks/useArtworkTint";
import { useSurfaceSlot } from "../../hooks/useSurfaceSlot";
import { useTicker } from "../../hooks/useTicker";
import { native } from "../../services/native";
import { useApp } from "../../store/appStore";
import type { SpotifyDevice, SpotifyItem, SpotifyMode } from "../../types";
import { account, embedActions, useAccount, useEmbed } from "./store";

function DeviceIcon({ kind, size = 13 }: { kind: string; size?: number }) {
  const lowered = kind.toLowerCase();
  const Icon = lowered === "smartphone" ? Smartphone : lowered === "computer" ? Laptop : Speaker;
  return <Icon size={size} className="shrink-0" />;
}

// ---------------------------------------------------------------- setup

export function SpotifySetup() {
  const status = useAccount((s) => s.status);
  const clientId = useAccount((s) => s.clientId);
  const [value, setValue] = useState(clientId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  return (
    <div className="flex flex-col gap-3 text-xs">
      <ol className="flex list-decimal flex-col gap-1.5 pl-4 leading-relaxed text-muted marker:text-faint">
        <li>
          Create an app in the{" "}
          <button type="button" className="text-ice hover:underline" onClick={() => void native.openExternal("https://developer.spotify.com/dashboard")}>
            Spotify developer dashboard
          </button>
          . Its owner needs Premium.
        </li>
        <li>
          Add the Redirect URI <code className="rounded bg-white/5 px-1 py-px text-fg select-text">{status.redirectUri || "http://127.0.0.1:47823/callback"}</code>
        </li>
        <li>Choose Web API, then copy the Client ID here. No secret is needed.</li>
      </ol>
      <div className="flex gap-2">
        <input
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setSaved(false);
          }}
          spellCheck={false}
          aria-label="Spotify Client ID"
          placeholder="Client ID"
          className="h-9 min-w-0 flex-1 rounded-full bg-white/5 px-3.5 text-[13px] outline-none placeholder:text-faint focus:ring-1 focus:ring-white/15"
        />
        <Button
          onClick={async () => {
            const failure = await account.saveClientId(value);
            setError(failure?.message ?? null);
            setSaved(!failure);
          }}
        >
          {saved ? "Saved" : "Save"}
        </Button>
      </div>
      {error && <p className="text-danger">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- account

function Devices({ onPicked }: { onPicked?: () => void }) {
  const devices = useAccount((s) => s.devices);
  useEffect(() => {
    void account.loadDevices();
  }, []);
  return (
    <div className="glass enter flex flex-col gap-0.5 rounded-2xl p-1.5">
      {devices.length === 0 && <p className="px-2 py-1.5 text-xs text-muted">No devices online right now.</p>}
      {devices.map((device: SpotifyDevice) => (
        <button
          key={device.id ?? device.name}
          type="button"
          disabled={!device.id}
          onClick={() => {
            if (device.id) void account.transfer(device.id);
            onPicked?.();
          }}
          className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition hover:bg-white/5 disabled:opacity-40 ${device.isActive ? "text-ice" : ""}`}
        >
          <DeviceIcon kind={device.kind} />
          <span className="flex-1 truncate">{device.name}</span>
          {device.isActive && <Eq playing className="text-ice" />}
        </button>
      ))}
      <div className="flex gap-1 px-1 pt-1">
        <Button variant="ghost" className="h-7 px-2" onClick={() => void account.openSpotifyApp()}>
          <ExternalLink size={12} /> Open Spotify app
        </Button>
        <Button variant="ghost" className="h-7 px-2" onClick={() => void account.loadDevices()}>
          <RefreshCw size={12} /> Refresh
        </Button>
      </div>
    </div>
  );
}

function AccountHero() {
  const playback = useAccount((s) => s.playback);
  const fetchedAt = useAccount((s) => s.fetchedAt);
  const polled = useAccount((s) => s.polled);
  const opening = useAccount((s) => s.opening);
  const here = useAccount((s) => s.here);
  const [showDevices, setShowDevices] = useState(false);
  const now = useTicker(!!playback?.isPlaying);
  useArtworkTint(playback?.artwork);

  if (!playback) {
    const [heading, detail] = opening
      ? [
          "Waiting for Spotify…",
          opening === "web"
            ? "The Spotify app isn't installed, so the web player opened in your browser. Sign in there, then pick a playlist here."
            : "Opening the Spotify app. Pick a playlist here once it's ready.",
        ]
      : here.status === "ready"
        ? ["Ready to play", "Pick a playlist or search below. It plays right here in SIDEPLAY, with no other app needed."]
        : here.status === "starting"
          ? ["Getting the player ready…", "SIDEPLAY is connecting to Spotify so it can play music itself."]
          : [polled ? "Nothing playing on your account" : "Checking Spotify…", "Start Spotify on a device, or open the app from here."];
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <div className="glass grid h-16 w-16 place-items-center rounded-2xl text-faint">
          <Speaker size={24} strokeWidth={1.4} />
        </div>
        <div>
          <p className="display text-[15px] font-semibold">{heading}</p>
          <p className="mt-1 max-w-72 text-xs text-muted">{detail}</p>
        </div>
        {(opening || here.status === "starting") && <LoadingLine />}
        <div className="flex gap-2">
          {here.status !== "ready" && (
            <Button variant="primary" disabled={!!opening} onClick={() => void account.openSpotifyApp()}>
              Open Spotify
            </Button>
          )}
          <Button onClick={() => setShowDevices(!showDevices)}>Choose device</Button>
        </div>
        {showDevices && (
          <div className="w-full max-w-80 text-left">
            <Devices onPicked={() => setShowDevices(false)} />
          </div>
        )}
      </div>
    );
  }

  const elapsed = playback.isPlaying ? Math.max(0, now - fetchedAt) : 0;
  const positionMs = Math.min(playback.progressMs + elapsed, playback.durationMs);
  const volume = playback.device?.volumePercent ?? null;

  return (
    <div className="glass relative isolate flex flex-col gap-3.5 overflow-hidden rounded-[26px] p-4">
      {/* The artwork's colours, blurred into the card. */}
      {playback.artwork && (
        <img src={playback.artwork} alt="" aria-hidden className="pointer-events-none absolute inset-0 -z-10 h-full w-full scale-150 object-cover opacity-30 blur-3xl saturate-150" />
      )}
      <div className="flex items-center gap-4 @[720px]:flex-col @[720px]:items-stretch">
        <Artwork
          src={playback.artwork}
          alt={playback.title}
          rounded="rounded-[16px]"
          className="aspect-square w-19 shrink-0 shadow-[0_18px_40px_-14px_rgba(0,0,0,0.85)] @[720px]:w-full"
        />
        <div className="min-w-0 flex-1">
          <p className="display truncate text-[17px] leading-tight font-semibold tracking-[-0.01em]" key={playback.title}>
            <span className="enter inline-block">{playback.title || "Unknown item"}</span>
          </p>
          <p className="mt-1 truncate text-[12.5px] text-muted">{playback.subtitle}</p>
          <button
            type="button"
            onClick={() => setShowDevices(!showDevices)}
            className="mt-2 -ml-1.5 flex max-w-full items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[11px] text-ice transition hover:bg-white/6"
            title="Choose where Spotify plays"
          >
            {playback.device ? <DeviceIcon kind={playback.device.kind} size={11} /> : <Speaker size={11} />}
            <span className="truncate">{playback.device?.name ?? "Choose device"}</span>
          </button>
        </div>
      </div>
      <div className="flex w-full items-center gap-2.5 text-[10.5px] text-muted tabular-nums">
        <span className="w-8 text-right">{formatTime(positionMs / 1000)}</span>
        <Slider label="Seek" className="flex-1" value={positionMs / 1000} max={playback.durationMs / 1000} disabled={!playback.canSeek} onCommit={account.seek} />
        <span className="w-8">{formatTime(playback.durationMs / 1000)}</span>
      </div>
      <div className="-mt-1 flex items-center justify-center gap-2.5">
        <IconButton
          icon={Shuffle}
          label={playback.shuffle ? "Shuffle on" : "Shuffle off (plays in order)"}
          aria-pressed={playback.shuffle}
          active={playback.shuffle}
          size={15}
          className="h-9 w-9"
          disabled={!playback.canShuffle}
          onClick={account.toggleShuffle}
        />
        <IconButton icon={SkipBack} label="Previous" size={17} className="h-9 w-9" disabled={!playback.canPrevious} onClick={() => void account.control({ action: "previous" })} />
        <IconButton
          icon={playback.isPlaying ? Pause : Play}
          label={playback.isPlaying ? "Pause" : "Play"}
          tone="solid"
          filled
          size={17}
          className="mx-1 h-11 w-11 shadow-[0_8px_24px_-6px_rgba(255,255,255,0.35)]"
          disabled={!playback.canToggle}
          onClick={account.togglePlay}
        />
        <IconButton icon={SkipForward} label="Next" size={17} className="h-9 w-9" disabled={!playback.canNext} onClick={() => void account.control({ action: "next" })} />
        <IconButton
          icon={playback.repeat === "track" ? Repeat1 : Repeat}
          label={{ off: "Repeat off", context: "Repeating the playlist", track: "Repeating this song" }[playback.repeat]}
          aria-pressed={playback.repeat !== "off"}
          active={playback.repeat !== "off"}
          size={15}
          className="h-9 w-9"
          disabled={!playback.canRepeat}
          onClick={account.cycleRepeat}
        />
      </div>
      {volume != null ? (
        <div className="flex items-center gap-2 px-1">
          <Volume1 size={13} className="shrink-0 text-faint" />
          <Slider label="Volume" className="flex-1" value={volume} max={100} onCommit={account.setVolume} />
          <Volume2 size={13} className="shrink-0 text-faint" />
        </div>
      ) : (
        <p className="text-center text-[11px] text-faint">Volume isn't controllable on this device</p>
      )}
      {showDevices && (
        <div className="w-full">
          <Devices onPicked={() => setShowDevices(false)} />
        </div>
      )}
    </div>
  );
}

const ItemRow = memo(function ItemRow({ item }: { item: SpotifyItem }) {
  const playingUri = useAccount((s) => s.playback?.uri);
  return (
    <button
      type="button"
      onClick={() => void account.playUri(item.uri)}
      className="group flex w-full items-center gap-3 rounded-2xl p-2 text-left transition hover:bg-white/6"
    >
      <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-[11px] bg-raised shadow-[0_6px_16px_-8px_rgba(0,0,0,0.8)]">
        {item.artwork ? <img src={item.artwork} alt="" loading="lazy" className="h-full w-full object-cover" /> : <ListMusic size={14} className="absolute inset-0 m-auto text-faint" />}
        <span className="absolute inset-0 grid place-items-center bg-black/50 opacity-0 transition group-hover:opacity-100">
          <Play size={13} fill="currentColor" />
        </span>
      </div>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[13px] font-medium ${playingUri === item.uri ? "text-ice" : ""}`}>{item.name}</span>
        <span className="mt-0.5 block truncate text-[11.5px] text-muted">
          {item.kind !== "track" && <span className="capitalize">{item.kind} · </span>}
          {item.subtitle}
        </span>
      </span>
    </button>
  );
});

function Library() {
  const playlists = useAccount((s) => s.playlists);
  const results = useAccount((s) => s.results);
  const query = useAccount((s) => s.query);
  const searching = useAccount((s) => s.searching);
  const list = query ? results : playlists;

  useEffect(() => {
    if (playlists.length === 0) void account.loadLibrary();
  }, [playlists.length]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      <QueryField
        icon={Search}
        placeholder="Search Spotify"
        initial={query}
        onSubmit={(q) => void account.search(q)}
        trailing={query ? <IconButton icon={X} label="Clear search" onClick={account.clearSearch} /> : undefined}
      />
      <p className="eyebrow mt-1 px-1">{query ? `Results · up to 10 per type` : "Your playlists"}</p>
      {searching && <LoadingLine />}
      <div className="-mr-2 min-h-0 flex-1 overflow-y-auto pr-2">
        {list.map((item) => (
          <ItemRow key={item.uri} item={item} />
        ))}
        {!searching && list.length === 0 && <p className="px-1 text-xs text-faint">{query ? "Nothing found." : "No playlists yet."}</p>}
      </div>
    </div>
  );
}

function AccountMode() {
  const status = useAccount((s) => s.status);
  const error = useAccount((s) => s.error);
  const here = useAccount((s) => s.here);

  const errorNotice = error && (
    <Notice
      onDismiss={() => useAccount.setState({ error: null })}
      action={
        ["spotify_auth_revoked", "spotify_unauthorized"].includes(error.code) ? (
          <IconButton icon={RefreshCw} label="Reconnect" size={13} className="-my-1" onClick={() => void account.connect()} />
        ) : error.code === "spotify_no_device" ? (
          <Button variant="ghost" className="-my-1 h-6 px-2" onClick={() => void account.openSpotifyApp()}>
            Open Spotify
          </Button>
        ) : undefined
      }
    >
      {error.message}
    </Notice>
  );

  if (!status.clientIdConfigured) {
    return (
      <div className="enter flex flex-col gap-4 overflow-y-auto">
        <Notice tone="info">
          <strong>My Spotify</strong> plays your full Spotify library right here in SIDEPLAY, and can also control Spotify on your other devices. Spotify
          requires Premium for this. The embedded player needs none of this.
        </Notice>
        <SpotifySetup />
      </div>
    );
  }

  if (status.connecting) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <LoadingLine />
        <p className="display text-[15px] font-semibold">Waiting for Spotify</p>
        <p className="text-xs text-muted">Finish signing in on the page that opened in your browser.</p>
        <Button onClick={account.cancelConnect}>Cancel</Button>
      </div>
    );
  }

  if (!status.connected) {
    return (
      <div className="flex flex-1 flex-col gap-3">
        {errorNotice}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <Music2 size={26} strokeWidth={1.4} className="text-faint" />
          <p className="display text-[15px] font-semibold">{status.needsReconnect ? "Your Spotify login expired" : "Connect your Spotify account"}</p>
          <p className="max-w-72 text-xs text-muted">You sign in on Spotify's own page. Your password never reaches SIDEPLAY.</p>
          <Button variant="primary" onClick={() => void account.connect()}>
            {status.needsReconnect ? "Reconnect" : "Connect Spotify"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {errorNotice}
      {here.problem && (
        <Notice
          action={
            here.problem.code === "spotify_device_scope" ? (
              <Button variant="ghost" className="-my-1 h-6 px-2" onClick={() => void account.connect()}>
                Reconnect
              </Button>
            ) : here.problem.code !== "spotify_premium_required" && here.problem.code !== "spotify_device_unsupported" ? (
              <Button variant="ghost" className="-my-1 h-6 px-2" onClick={() => void account.restartHere()}>
                Retry
              </Button>
            ) : undefined
          }
        >
          {here.problem.message}
        </Notice>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto @[720px]:flex-row @[720px]:overflow-hidden">
        <div className="shrink-0 @[720px]:w-[320px] @[720px]:overflow-y-auto">
          <AccountHero />
        </div>
        <div className="flex min-h-[260px] min-w-0 flex-1 flex-col">
          <Library />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- embed

function EmbedStage() {
  // Spotify's official player, shown as it is. Its compact height is 152 px.
  const ref = useSurfaceSlot<HTMLDivElement>("spotify");
  return <div ref={ref} className="h-[152px] w-full shrink-0 overflow-hidden rounded-xl bg-surface" />;
}

function EmbedMode() {
  const url = useEmbed((s) => s.url);
  const title = useEmbed((s) => s.title);
  const subtitle = useEmbed((s) => s.subtitle);
  const artwork = useEmbed((s) => s.artwork);
  const loading = useEmbed((s) => s.loading);
  const error = useEmbed((s) => s.error);
  const retryable = useEmbed((s) => s.retryable);
  const lastUrl = useApp((s) => s.prefs.spotifyLastUrl);
  useArtworkTint(artwork);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <QueryField icon={Music2} placeholder="Paste a Spotify track, album, playlist or podcast link" initial={url ?? ""} onSubmit={(v) => void embedActions.load(v)} />
      {loading && <LoadingLine />}
      {error && (
        <Notice
          onDismiss={() => useEmbed.setState({ error: null })}
          action={retryable ? <IconButton icon={RotateCw} label="Retry" size={13} className="-my-1" onClick={embedActions.retry} /> : undefined}
        >
          {error}
        </Notice>
      )}
      {url ? (
        <div className="enter flex flex-col items-center gap-4 pt-2">
          <Artwork src={artwork} alt={title} className="aspect-square w-[min(200px,50vw)] shadow-[0_30px_60px_-20px_rgba(0,0,0,0.8)]" />
          <div className="w-full min-w-0 text-center">
            <p className="display truncate text-[18px] font-semibold">{title || "Spotify"}</p>
            <p className="mt-1 truncate text-[12.5px] text-muted">{subtitle}</p>
          </div>
          <EmbedStage />
          <div className="flex w-full items-center gap-2">
            <p className="flex-1 text-[11px] leading-snug text-faint">Spotify's own player. Signed out, it plays previews; sign in inside it for full tracks.</p>
            <IconButton icon={ExternalLink} label="Open in Spotify" onClick={() => void native.openExternal(url)} />
            <IconButton icon={X} label="Close player" onClick={() => void embedActions.close()} />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
          <Music2 size={26} strokeWidth={1.4} className="text-faint" />
          <p className="display text-[15px] font-semibold">Play any Spotify link</p>
          <p className="max-w-72 text-xs text-muted">Tracks, albums, playlists and podcasts play right here, with no account setup.</p>
          {lastUrl && <Button onClick={() => void embedActions.load(lastUrl)}>Resume last item</Button>}
        </div>
      )}
    </div>
  );
}

export default function MusicView() {
  const mode = useApp((s) => s.prefs.spotifyMode);
  const updatePrefs = useApp((s) => s.updatePrefs);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 @container">
      <div className="flex items-center justify-between gap-3">
        <p className="display text-[20px] font-semibold tracking-[-0.02em]">Music</p>
        <Segmented<SpotifyMode>
          label="Spotify mode"
          size="xs"
          value={mode}
          onChange={(spotifyMode) => updatePrefs({ spotifyMode })}
          options={[
            { value: "account", label: "My Spotify" },
            { value: "embed", label: "Embedded player" },
          ]}
        />
      </div>
      {mode === "account" ? <AccountMode /> : <EmbedMode />}
    </div>
  );
}
