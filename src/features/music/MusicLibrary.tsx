import { ArrowLeft, ExternalLink, Heart, ListMusic, Play, Search, SkipBack, SkipForward, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { Artwork } from "../../design/Artwork";
import { Button, Eq, formatTime, IconButton, LoadingLine, Notice, QueryField, Segmented } from "../../design/ui";
import { native } from "../../services/native";
import type { SpotifyItem, SpotifySearchKind, SpotifyTrack } from "../../types";
import { account, useAccount } from "./store";

const searchKinds: { value: SpotifySearchKind; label: string }[] = [
  { value: "album", label: "Albums" },
  { value: "track", label: "Songs" },
  { value: "playlist", label: "Playlists" },
];

const ItemRow = memo(function ItemRow({ item }: { item: SpotifyItem }) {
  const album = item.kind === "album";
  const active = useAccount((s) => album ? s.playback?.contextUri === item.uri : s.playback?.uri === item.uri || s.playback?.contextUri === item.uri);
  return (
    <button
      type="button"
      aria-label={`${album ? "Play album" : "Play"} ${item.name}${item.subtitle ? ` by ${item.subtitle}` : ""}`}
      onClick={() => {
        if (album) void account.loadAlbum(item);
        if (!album || !active) void account.playUri(item.uri);
      }}
      className="group flex w-full items-center gap-3 rounded-2xl p-2 text-left transition hover:bg-white/6"
    >
      <span className="relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-raised">
        {item.artwork ? <img src={item.artwork} alt="" loading="lazy" className="h-full w-full object-contain" /> : <ListMusic size={15} className="text-faint" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[13px] font-medium ${active ? "text-ice" : ""}`}>{item.name}</span>
        <span className="mt-0.5 block truncate text-[11.5px] text-muted">{item.subtitle}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted group-hover:text-fg">
        <Play size={12} fill="currentColor" /> {album && "Play album"}
      </span>
    </button>
  );
});

const TrackRow = memo(function TrackRow({ track, albumUri }: { track: SpotifyTrack; albumUri?: string }) {
  const active = useAccount((s) => s.playback?.uri === track.uri && (!albumUri || s.playback.contextUri === albumUri));
  const playing = useAccount((s) => active && !!s.playback?.isPlaying);
  return (
    <button
      type="button"
      disabled={!track.playable}
      aria-current={active ? "true" : undefined}
      onClick={() => void (albumUri ? account.playUri(albumUri, track.position) : account.playUri(track.uri))}
      className={`group flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition hover:bg-white/6 disabled:opacity-45 ${active ? "bg-white/8 text-ice" : ""}`}
    >
      {albumUri ? (
        <span className="relative grid w-6 shrink-0 place-items-center text-xs tabular-nums">
          {active ? <Eq playing={playing} /> : <span className="text-faint group-hover:opacity-0">{track.trackNumber || track.position + 1}</span>}
          {!active && <Play size={12} fill="currentColor" className="absolute opacity-0 group-hover:opacity-100" />}
        </span>
      ) : (
        <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-raised">
          {track.artwork ? <img src={track.artwork} alt="" loading="lazy" className="h-full w-full object-contain" /> : <Heart size={13} className="text-faint" />}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{track.name}</span>
        <span className="block truncate text-[11px] text-muted">{track.playable ? track.subtitle : "Unavailable on Spotify"}</span>
      </span>
      {track.durationMs > 0 && <span className="text-[11px] text-muted tabular-nums">{formatTime(track.durationMs / 1000)}</span>}
    </button>
  );
});

function AlbumView() {
  const album = useAccount((s) => s.album);
  const previous = useAccount((s) => !!s.playback?.canPrevious && s.playback.contextUri === s.album?.item.uri);
  const next = useAccount((s) => !!s.playback?.canNext && s.playback.contextUri === s.album?.item.uri);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  if (!album) return null;
  const { item, tracks, loading, error } = album;
  const multipleDiscs = tracks.some((track) => track.discNumber > 1);
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3" aria-label={item.name}>
      <Button ref={back} variant="ghost" className="self-start px-1" onClick={account.closeAlbum}>
        <ArrowLeft size={14} /> Back to results
      </Button>
      <div className="glass flex shrink-0 items-center gap-3 rounded-2xl p-3">
        <Artwork src={item.artwork} rounded="rounded-xl" className="h-16 w-16 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="display truncate text-[17px] font-semibold" title={item.name}>{item.name}</h2>
          <p className="truncate text-xs text-muted">{item.subtitle}{!loading && !error && ` · ${tracks.length} ${tracks.length === 1 ? "song" : "songs"}`}</p>
          <div className="mt-2 flex items-center gap-1">
            <Button variant="primary" className="h-7 px-2.5" onClick={() => void account.playUri(item.uri)}>
              <Play size={11} fill="currentColor" /> Play album
            </Button>
            <IconButton icon={SkipBack} label="Previous album track" disabled={!previous} onClick={() => void account.control({ action: "previous" })} />
            <IconButton icon={SkipForward} label="Next album track" disabled={!next} onClick={account.next} />
            <IconButton icon={ExternalLink} label="Open album in Spotify" onClick={() => void native.openExternal(`https://open.spotify.com/album/${item.uri.split(":").at(-1)}`)} />
          </div>
        </div>
      </div>
      {loading && <LoadingLine />}
      {error && <Notice action={<Button onClick={() => void account.loadAlbum(item)}>Retry</Button>}>{error.message}</Notice>}
      {!loading && !error && tracks.length === 0 && <p className="px-2 text-xs text-muted">No tracks available.</p>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tracks.map((track, index) => (
          <div key={track.position}>
            {multipleDiscs && track.discNumber !== tracks[index - 1]?.discNumber &&
              <h3 className="px-2 pt-3 pb-1 text-xs font-medium text-muted">Disc {track.discNumber}</h3>}
            <TrackRow track={track} albumUri={item.uri} />
          </div>
        ))}
      </div>
    </section>
  );
}

function PlaylistView() {
  const playlists = useAccount((s) => s.playlists);
  const loading = useAccount((s) => s.playlistsLoading);
  const error = useAccount((s) => s.playlistsError);
  useEffect(() => {
    if (!playlists && !error) void account.loadLibrary();
  }, [playlists, error]);
  return (
    <>
      {loading && <LoadingLine />}
      {error && <Notice action={<Button onClick={() => void account.loadLibrary()}>Retry</Button>}>{error.message}</Notice>}
      {playlists?.map((item) => <ItemRow key={item.uri} item={item} />)}
      {playlists?.length === 0 && <p className="px-2 text-xs text-muted">No playlists yet.</p>}
    </>
  );
}

function LikedView() {
  const liked = useAccount((s) => s.liked);
  useEffect(() => {
    if (liked.nextOffset === 0 && !liked.error) void account.loadLiked();
  }, [liked.nextOffset, liked.error]);
  const reconnect = liked.error && ["spotify_missing_scope", "spotify_forbidden", "spotify_unauthorized"].includes(liked.error.code);
  return (
    <>
      {liked.tracks.map((track) => <TrackRow key={track.position} track={track} />)}
      {liked.loading && <LoadingLine />}
      {liked.error && (
        <Notice action={<Button onClick={() => void (reconnect ? account.connect() : account.loadLiked())}>{reconnect ? "Reconnect" : "Retry"}</Button>}>
          {liked.error.message}
        </Notice>
      )}
      {liked.nextOffset === null && liked.tracks.length === 0 && <p className="px-2 text-xs text-muted">Songs you like on Spotify will appear here.</p>}
      {!liked.loading && !liked.error && liked.nextOffset !== null && liked.nextOffset > 0 && (
        <Button className="my-2" onClick={() => void account.loadLiked()}>Load more</Button>
      )}
    </>
  );
}

export default function MusicLibrary() {
  const view = useAccount((s) => s.libraryView);
  const album = useAccount((s) => s.album);
  const query = useAccount((s) => s.query);
  const kind = useAccount((s) => s.searchKind);
  const results = useAccount((s) => s.results);
  const searching = useAccount((s) => s.searching);
  const error = useAccount((s) => s.searchError);
  const list = useRef<HTMLDivElement>(null);
  const savedScroll = useRef(0);

  useLayoutEffect(() => {
    if (!album && list.current) list.current.scrollTop = savedScroll.current;
  }, [album]);

  if (album) return <AlbumView />;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      <Segmented
        label="Music library"
        value={view}
        options={[
          { value: "search", label: "Search" },
          { value: "playlists", label: "Your playlists" },
          { value: "liked", label: "Liked songs" },
        ]}
        onChange={(libraryView) => {
          if (list.current) list.current.scrollTop = 0;
          useAccount.setState({ libraryView });
        }}
      />
      {view === "search" && (
        <>
          <QueryField
            icon={Search}
            placeholder={`Search ${searchKinds.find((option) => option.value === kind)?.label.toLowerCase()}`}
            initial={query}
            onSubmit={(value) => {
              if (list.current) list.current.scrollTop = 0;
              void account.search(value);
            }}
            trailing={
              <>
                {query && <IconButton icon={X} label="Clear search" onClick={() => void account.search("")} />}
                <Button type="submit">Search</Button>
              </>
            }
          />
          <Segmented label="Search type" value={kind} size="xs" options={searchKinds} onChange={(next) => {
            if (next === kind) return;
            if (list.current) list.current.scrollTop = 0;
            void account.search(query, next);
          }} />
          {searching && <LoadingLine />}
          {error && <Notice action={<Button onClick={() => void account.search(query)}>Retry</Button>}>{error.message}</Notice>}
        </>
      )}
      <div ref={list} onScroll={(event) => { savedScroll.current = event.currentTarget.scrollTop; }} className="min-h-0 flex-1 overflow-y-auto">
        {view === "playlists" && <PlaylistView />}
        {view === "liked" && <LikedView />}
        {view === "search" && results.map((item) => <ItemRow key={item.uri} item={item} />)}
        {view === "search" && query && !searching && !error && results.length === 0 && (
          <p className="px-2 text-xs text-muted">No results for “{query}”.</p>
        )}
      </div>
    </div>
  );
}
