import { ArrowUp, ChevronLeft, ExternalLink, KeyRound, Maximize, Minimize, Pause, Play, RotateCw, Search, SkipBack, SkipForward, Trash2, Tv, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Eq, formatTime, IconButton, LoadingLine, Notice, QueryField, Slider } from "../../design/ui";
import { useArtworkTint } from "../../hooks/useArtworkTint";
import { useSurfaceSlot } from "../../hooks/useSurfaceSlot";
import { useTicker } from "../../hooks/useTicker";
import { native } from "../../services/native";
import { useApp } from "../../store/appStore";
import type { VideoItem } from "../../types";
import { VideoCard } from "./VideoCard";
import { hasNextPlaylistItem, isVideoPlaying, useVideo, videoActions } from "./store";

const looksLikeLink = (text: string) => /youtu\.?be|^[\w-]{11}$|^https?:\/\//i.test(text.trim());

/** The one YouTube player, positioned over this element. Nothing is drawn on top of it. */
function Stage({ className }: { className: string }) {
  const ref = useSurfaceSlot<HTMLDivElement>("youtube");
  return <div ref={ref} className={`bg-black ${className}`} />;
}

function Transport({ size = "md" }: { size?: "md" | "sm" }) {
  const state = useVideo((s) => s.state);
  const playlistHasNext = useVideo(hasNextPlaylistItem);
  const queued = useApp((s) => s.prefs.videoQueue.length);
  const playing = state === "playing" || state === "buffering";
  return (
    <div className="flex items-center gap-1">
      <IconButton icon={SkipBack} label="Previous" onClick={videoActions.previous} />
      <IconButton
        icon={playing ? Pause : Play}
        label={playing ? "Pause" : "Play"}
        tone="solid"
        filled
        size={size === "md" ? 15 : 13}
        className={size === "md" ? "h-9 w-9" : "h-8 w-8"}
        onClick={videoActions.toggle}
      />
      <IconButton icon={SkipForward} label="Next" disabled={!playlistHasNext && queued === 0} onClick={() => void videoActions.next()} />
    </div>
  );
}

function Progress() {
  const position = useVideo((s) => s.position);
  const updatedAt = useVideo((s) => s.updatedAt);
  const duration = useVideo((s) => s.duration);
  const playing = useVideo((s) => s.state === "playing");
  const now = useTicker(playing);
  const live = playing ? Math.min(duration, position + (now - updatedAt) / 1000) : position;
  return (
    <div className="flex items-center gap-2.5 text-[11px] text-muted tabular-nums">
      <span className="w-9 text-right">{formatTime(live)}</span>
      <Slider label="Seek" className="flex-1" value={live} max={duration} disabled={!duration} onCommit={videoActions.seek} />
      <span className="w-9">{formatTime(duration)}</span>
    </div>
  );
}

function Volume() {
  const volume = useVideo((s) => s.volume);
  const muted = useVideo((s) => s.muted);
  const silent = muted || volume === 0;
  return (
    <div className="flex items-center gap-1">
      <IconButton icon={silent ? VolumeX : Volume2} label={silent ? "Unmute" : "Mute"} onClick={() => videoActions.setVolume(silent ? 70 : 0)} />
      <Slider label="Volume" className="w-20" value={muted ? 0 : volume} max={100} onChange={(v) => videoActions.setVolume(Math.round(v))} />
    </div>
  );
}

function ErrorNotice() {
  const error = useVideo((s) => s.error);
  if (!error) return null;
  return (
    <Notice
      onDismiss={() => useVideo.setState({ error: null })}
      action={
        <div className="-my-1 flex">
          {error.retryable && <IconButton icon={RotateCw} label="Retry" size={13} onClick={videoActions.retry} />}
          {error.externalUrl && <IconButton icon={ExternalLink} label="Open on YouTube" size={13} onClick={() => void native.openExternal(error.externalUrl!)} />}
        </div>
      }
    >
      {error.message}
    </Notice>
  );
}

function QueueList({ compact }: { compact?: boolean }) {
  const queue = useApp((s) => s.prefs.videoQueue);
  if (queue.length === 0) {
    return <p className="px-1 text-xs text-faint">Nothing queued. Use the list icon on any video to add it.</p>;
  }
  return (
    <ol className="flex flex-col gap-1">
      {queue.map((item, i) => (
        <li key={item.id} className="group enter flex items-center gap-2.5 rounded-xl p-1.5 hover:bg-white/4">
          <button type="button" onClick={() => void videoActions.play(item)} className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-raised" aria-label={`Play ${item.title}`}>
            {item.thumbnail && <img src={item.thumbnail} alt="" loading="lazy" className="h-full w-full object-cover" />}
          </button>
          <div className="min-w-0 flex-1">
            <p className={`text-xs leading-snug font-medium ${compact ? "truncate" : "line-clamp-2"}`}>{item.title}</p>
            <p className="truncate text-[11px] text-muted">{item.channel}</p>
          </div>
          <div className="flex opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
            {i > 0 && <IconButton icon={ArrowUp} label="Move up" size={13} onClick={() => videoActions.moveUp(item.id)} />}
            <IconButton icon={X} label="Remove from queue" size={13} onClick={() => videoActions.dequeue(item.id)} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function Watch() {
  const current = useVideo((s) => s.current);
  const url = useVideo((s) => s.currentUrl);
  const loading = useVideo((s) => s.loading);
  const fullscreen = useApp((s) => s.window.fullscreen);
  const queueLength = useApp((s) => s.prefs.videoQueue.length);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && void native.setFullscreen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  if (fullscreen) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-black">
        <Stage className="min-h-0 flex-1" />
        <div className="flex items-center gap-4 px-6 py-3">
          <div className="min-w-0 flex-1">
            <Progress />
          </div>
          <Transport size="sm" />
          <Volume />
          <IconButton icon={Minimize} label="Exit full screen (Esc)" onClick={() => void native.setFullscreen(false)} />
        </div>
      </div>
    );
  }

  return (
    <div className="enter flex min-h-0 flex-1 flex-col gap-3 @container">
      <div className="flex items-center gap-1">
        <Button variant="ghost" className="-ml-2 px-2" onClick={() => videoActions.setRoute("home")}>
          <ChevronLeft size={15} /> Discover
        </Button>
        <div className="flex-1" />
        {url && <IconButton icon={ExternalLink} label="Open on YouTube" onClick={() => void native.openExternal(url)} />}
        <IconButton icon={X} label="Close player" onClick={() => void videoActions.close()} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 @[760px]:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <Stage className="min-h-[200px] flex-1 rounded-2xl" />
          {loading && <LoadingLine />}
          <ErrorNotice />
          <div className="min-w-0">
            <h1 className="display line-clamp-2 text-[17px] leading-snug font-semibold">{current?.title || "Loading…"}</h1>
            <p className="mt-0.5 truncate text-xs text-muted">{current?.channel}</p>
          </div>
          <Progress />
          <div className="flex items-center justify-between">
            <Volume />
            <Transport />
            <IconButton icon={Maximize} label="Full screen" onClick={() => void native.setFullscreen(true)} />
          </div>
        </div>
        <aside className="hidden w-72 shrink-0 flex-col gap-2 overflow-y-auto @[760px]:flex">
          <p className="eyebrow px-1">Up next{queueLength ? ` · ${queueLength}` : ""}</p>
          <QueueList compact />
        </aside>
      </div>
    </div>
  );
}

/** The live player, small, on the discovery view. It's the same player as Watch. */
function NowPlayingCard() {
  const current = useVideo((s) => s.current);
  const playing = useVideo((s) => s.state === "playing");
  return (
    <div className="glass enter flex shrink-0 flex-col gap-3 rounded-[26px] p-3">
      <Stage className="h-[200px] w-full rounded-[18px]" />
      <ErrorNotice />
      <div className="flex items-center gap-2 px-1">
        <Eq playing={playing} className="text-violet" />
        <button type="button" onClick={() => videoActions.setRoute("watch")} className="min-w-0 flex-1 text-left">
          <p className="truncate text-[13px] font-medium hover:underline">{current?.title || "Loading…"}</p>
          <p className="truncate text-[11px] text-muted">{current?.channel}</p>
        </button>
        <Transport size="sm" />
      </div>
    </div>
  );
}

function Grid({ items, queued }: { items: VideoItem[]; queued?: boolean }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-x-3 gap-y-4">
      {items.map((item) => (
        <VideoCard key={item.id} item={item} queued={queued} />
      ))}
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex h-6 items-center justify-between px-0.5">
        <h2 className="eyebrow">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Home() {
  const hasKey = useApp((s) => s.youtubeApiKey);
  const history = useApp((s) => s.prefs.videoHistory);
  const queue = useApp((s) => s.prefs.videoQueue);
  const current = useVideo((s) => s.currentUrl);
  const search = useVideo((s) => s.search);
  const popular = useVideo((s) => s.popular);
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    void videoActions.loadPopular();
  }, [hasKey]);

  const submit = async (text: string) => {
    setLinkError(null);
    if (looksLikeLink(text)) setLinkError(await videoActions.playUrl(text));
    else await videoActions.search(text);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5">
      <p className="display text-[20px] font-semibold tracking-[-0.02em]">Video</p>
      <QueryField
        icon={Search}
        placeholder={hasKey ? "Search YouTube or paste a link" : "Paste a YouTube link, or search in your browser"}
        initial={search?.query ?? ""}
        busy={search?.loading}
        onSubmit={(text) => void submit(text)}
      />
      {linkError && <Notice onDismiss={() => setLinkError(null)}>{linkError}</Notice>}
      {/* The player stays put above the list: it's a native view, and doesn't scroll with the page. */}
      {current ? <NowPlayingCard /> : <ErrorNotice />}
      <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-2 pb-2">

        {search && (
          <Section title={`Results for “${search.query}”`} action={<Button variant="ghost" className="h-6 px-2" onClick={videoActions.clearSearch}>Clear</Button>}>
            {search.error && <Notice>{search.error}</Notice>}
            {!search.loading && !search.error && search.results.length === 0 && <p className="text-xs text-muted">No videos found.</p>}
            <Grid items={search.results} />
          </Section>
        )}

        {queue.length > 0 && (
          <Section title={`Up next · ${queue.length}`} action={<IconButton icon={Trash2} label="Clear queue" size={13} onClick={videoActions.clearQueue} />}>
            <QueueList />
          </Section>
        )}

        {!search && history.length > 0 && (
          <Section title="Recently played">
            <Grid items={history.slice(0, 12)} />
          </Section>
        )}

        {!search && hasKey && popular && (
          <Section title="Popular now">
            {popular.loading && <LoadingLine />}
            {popular.error && <Notice>{popular.error}</Notice>}
            <Grid items={popular.items} />
          </Section>
        )}

        {!search && !hasKey && (
          <div className="glass flex items-start gap-3 rounded-2xl p-4">
            <KeyRound size={16} className="mt-0.5 shrink-0 text-ice" />
            <div className="text-xs leading-relaxed text-muted">
              <p className="mb-1 text-[13px] font-medium text-fg">Search inside SIDEPLAY</p>
              Add a free YouTube Data API key in Settings to search and see popular videos here. Without one, searches open in your browser,
              and pasted links play here.
              <div className="mt-3">
                <Button onClick={() => useApp.getState().setSettingsOpen(true)}>Open Settings</Button>
              </div>
            </div>
          </div>
        )}

        {!search && !current && history.length === 0 && queue.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
            <Tv size={26} strokeWidth={1.4} className="text-faint" />
            <p className="display text-[15px] font-semibold">Nothing here yet</p>
            <p className="max-w-64 text-xs text-muted">Paste a link or search above. What you watch shows up here.</p>
          </div>
        )}
      </div>
    </div>
  );
}

export default function VideoView() {
  const route = useVideo((s) => s.route);
  const current = useVideo((s) => s.currentUrl);
  const thumbnail = useVideo((s) => s.current?.thumbnail);
  useArtworkTint(thumbnail);
  return route === "watch" && current ? <Watch /> : <Home />;
}

export { isVideoPlaying };
