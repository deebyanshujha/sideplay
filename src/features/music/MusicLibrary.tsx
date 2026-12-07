import { ArrowLeft, Disc3, ExternalLink, Heart, Music2, Play, Search, SkipBack, SkipForward, X } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { Artwork } from "../../design/Artwork";
import { Button, Eq, formatTime, IconButton, LoadingLine, Notice, QueryField, Segmented } from "../../design/ui";
import { native } from "../../services/native";
import type { SpotifyItem, SpotifySearchKind, SpotifyTrack } from "../../types";
import { account, playbackIsPlaying, useAccount } from "./store";
import LikeButton from "./LikeButton";

const searchKinds: { value: SpotifySearchKind; label: string }[] = [
  { value: "album", label: "Albums" },
  { value: "track", label: "Songs" },
];

const ItemRow = memo(function ItemRow({ item }: { item: SpotifyItem }) {
  const album = item.kind === "album";
  const active = useAccount((s) => album ? s.playback?.contextUri === item.uri : s.playback?.uri === item.uri || s.playback?.contextUri === item.uri);
  const row = (
    <button
      type="button"
      aria-label={`${album ? "Play album" : "Play"} ${item.name}${item.subtitle ? ` by ${item.subtitle}` : ""}`}
      onClick={() => {
        if (album) void account.loadAlbum(item);
        if (!album || !active) void account.playUri(item.uri);
      }}
      className={album ? "music-album group" : "music-song group"}
    >
      <span className={album ? "music-album-cover" : "music-song-cover"}>
        {item.artwork ? <img src={item.artwork} alt="" loading="lazy" className="h-full w-full object-contain" /> : album ? <Disc3 size={28} className="text-muted" /> : <Music2 size={15} className="text-muted" />}
        {album && <span className="music-album-play"><Play size={14} fill="currentColor" /></span>}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[13px] font-medium ${active ? "text-ice" : ""}`}>{item.name}</span>
        <span className="mt-0.5 block truncate text-[11.5px] text-muted">{item.subtitle}</span>
      </span>
      {!album && <Play size={13} className="shrink-0 text-muted group-hover:text-fg" fill="currentColor" />}
    </button>
  );
  return album ? row : (
    <div className="music-song-row">
      {row}
      <LikeButton uri={item.uri} title={item.name} />
    </div>
  );
});

const TrackRow = memo(function TrackRow({ track, albumUri }: { track: SpotifyTrack; albumUri?: string }) {
  const active = useAccount((s) => s.playback?.uri === track.uri && (!albumUri || s.playback.contextUri === albumUri));
  const playing = useAccount((s) => active && playbackIsPlaying(s));
  return (
    <div className="music-song-row">
      <button
        type="button"
        disabled={!track.playable}
        aria-current={active ? "true" : undefined}
        onClick={() => void (albumUri ? account.playUri(albumUri, track.position) : account.playUri(track.uri))}
        className={`music-song group disabled:opacity-45 ${active ? "bg-white/8 text-ice" : ""}`}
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
      <LikeButton uri={track.uri} title={track.name} />
    </div>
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
    <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-1" aria-label={item.name}>
      <Button ref={back} variant="ghost" className="self-start px-1" onClick={account.closeAlbum}>
        <ArrowLeft size={14} /> Back to albums
      </Button>
      <div className="music-panel flex shrink-0 items-center gap-3 p-3">
        <Artwork src={item.artwork} rounded="rounded-xl" className="h-16 w-16 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="display truncate text-[17px] font-semibold" title={item.name}>{item.name}</h2>
          <p className="truncate text-xs text-muted">{item.subtitle}{!loading && !error && ` · ${tracks.length} ${tracks.length === 1 ? "song" : "songs"}`}</p>
          <div className="mt-2 flex items-center gap-1">
            <Button variant="primary" className="h-7 px-2.5" onClick={() => void account.playUri(item.uri)}>
              <Play size={11} fill="currentColor" /> Play album
            </Button>
            <IconButton icon={SkipBack} label="Previous album track" disabled={!previous} onClick={account.previous} />
            <IconButton icon={SkipForward} label="Next album track" disabled={!next} onClick={account.next} />
            <IconButton icon={ExternalLink} label="Open album in Spotify" onClick={() => void native.openExternal(`https://open.spotify.com/album/${item.uri.split(":").at(-1)}`)} />
          </div>
        </div>
      </div>
      {loading && <LoadingLine />}
      {error && <Notice action={<Button onClick={() => void account.loadAlbum(item)}>Retry</Button>}>{error.message}</Notice>}
      {!loading && !error && tracks.length === 0 && <p className="px-2 text-xs text-muted">No tracks available.</p>}
      <div>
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

function LibraryError({ error, onRetry }: { error: { code: string; message: string }; onRetry: () => void }) {
  const reconnect = ["spotify_missing_scope", "spotify_forbidden", "spotify_unauthorized"].includes(error.code);
  return (
    <Notice action={<Button onClick={reconnect ? () => void account.connect() : onRetry}>{reconnect ? "Reconnect" : "Retry"}</Button>}>
      {error.message}
    </Notice>
  );
}

function SavedAlbumsView() {
  const { items, loading, error, nextOffset } = useAccount((s) => s.savedAlbums);
  useEffect(() => {
    if (nextOffset === 0 && !error) void account.loadSavedAlbums();
  }, [nextOffset, error]);
  return (
    <>
      <div className="music-album-grid">{items.map((item) => <ItemRow key={item.uri} item={item} />)}</div>
      {loading && <LoadingLine />}
      {error && <LibraryError error={error} onRetry={() => void account.loadSavedAlbums()} />}
      {nextOffset === null && items.length === 0 && <p className="music-empty">Albums you save on Spotify appear here.</p>}
      {!loading && !error && nextOffset !== null && nextOffset > 0 && (
        <Button className="my-2" onClick={() => void account.loadSavedAlbums()}>Load more</Button>
      )}
    </>
  );
}

function LikedView() {
  const liked = useAccount((s) => s.liked);
  useEffect(() => {
    if (liked.nextOffset === 0 && !liked.error && !liked.loading) void account.loadLiked();
  }, [liked]);
  return (
    <>
      {liked.tracks.map((track) => <TrackRow key={track.uri} track={track} />)}
      {liked.loading && <LoadingLine />}
      {liked.error && <LibraryError error={liked.error} onRetry={() => void account.loadLiked()} />}
      {liked.nextOffset === null && liked.tracks.length === 0 && <p className="music-empty">Tap the heart on a song to save it here.</p>}
      {!liked.loading && !liked.error && liked.nextOffset !== null && liked.nextOffset > 0 && (
        <Button className="my-2" onClick={() => void account.loadLiked()}>Load more</Button>
      )}
    </>
  );
}

export default function MusicLibrary() {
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
    <section aria-label="Music library" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <QueryField
        icon={Search}
        placeholder="Search albums and songs"
        initial={query}
        busy={searching}
        onSubmit={(value) => {
          if (list.current) list.current.scrollTop = 0;
          void account.search(value);
        }}
        trailing={
          <>
            {query && <IconButton icon={X} label="Clear search" onClick={() => void account.search("")} />}
            <Button type="submit" variant="primary">Search</Button>
          </>
        }
      />
      <Segmented
        label={query ? "Search results" : "Library category"}
        value={kind}
        options={query ? searchKinds : [{ value: "album", label: "Saved albums" }, { value: "track", label: "LIKED" }]}
        onChange={(next) => {
          if (next === kind) return;
          if (list.current) list.current.scrollTop = 0;
          void account.search(query, next);
        }}
      />
      <div ref={list} onScroll={(event) => { savedScroll.current = event.currentTarget.scrollTop; }} className="min-h-0 flex-1 overflow-y-auto p-1">
        {!query && (kind === "album" ? <SavedAlbumsView /> : <section aria-label="LIKED"><LikedView /></section>)}
        {error && <Notice action={<Button onClick={() => void account.search(query)}>Retry</Button>}>{error.message}</Notice>}
        {query && results.length > 0 && (
          <div className={kind === "album" ? "music-album-grid" : ""}>
            {results.map((item) => <ItemRow key={item.uri} item={item} />)}
          </div>
        )}
        {query && !searching && !error && results.length === 0 && (
          <p className="music-empty">No {kind === "album" ? "albums" : "songs"} found for “{query}”.</p>
        )}
      </div>
    </section>
  );
}
