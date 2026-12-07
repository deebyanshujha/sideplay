// A playback-timed colour sweep follows the sung line, with room for its beat motion
// inside each row. The other lines fade with distance from the current lyric.
//
// Timing: lines come with timestamps, chosen to match this recording's length.
// Clicking a line plays the song from that line. Double-clicking says "this one, now",
// for videos whose timing differs.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { asAppError, native } from "../../services/native";
import { livePosition, type NowPlaying } from "../../store/nowPlaying";
import type { LyricLine, Lyrics } from "../../types";
import type { Rgb } from "../../media/palette";

export type LyricsState =
  | { status: "off" | "loading" | "none" }
  | { status: "error"; message: string }
  | { status: "ready"; lyrics: Lyrics; key: string };

/** How the lyrics are lined up: as timed, or moved by the listener. */
export interface Timing {
  delay: number;
  by: "none" | "you";
}

/** A best guess at how long a line takes to sing, for the sweep only. LRC times lines, not words. */
function singingTime(line: LyricLine, next: LyricLine | undefined): number {
  const gap = next ? next.time - line.time : 4;
  return Math.max(0.4, Math.min(gap, 0.6 + line.text.length * 0.075));
}

/** Show lines a moment early: reading lags hearing, and the position is reported, not measured. */
const LEAD_SECONDS = 0.25;

/** One lookup per song. The key changes when the song does, not as it plays. */
export function useLyrics(np: NowPlaying | null, enabled: boolean): LyricsState {
  const [state, setState] = useState<LyricsState>({ status: "off" });
  const key = np && np.title ? JSON.stringify([np.source, np.trackId, np.title, np.subtitle, Math.round(np.duration)]) : "";
  useEffect(() => {
    if (!enabled || !np || !key) {
      setState({ status: "off" });
      return;
    }
    setState({ status: "loading" });
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    // The lyrics services are volunteer-run or unofficial and sometimes briefly down.
    const retries = [6_000, 15_000, 30_000];
    const look = (attempt: number) => {
      native
        .lyricsFind({ title: np.title, artist: np.subtitle, durationSeconds: np.duration, source: np.source })
        .then(
          (lyrics) =>
            !cancelled &&
            setState(lyrics && (lyrics.lines.length > 0 || lyrics.plain.length > 0 || lyrics.instrumental) ? { status: "ready", lyrics, key } : { status: "none" }),
          (e) => {
            if (cancelled) return;
            setState({ status: "error", message: asAppError(e).message });
            if (attempt < retries.length) timer = setTimeout(() => look(attempt + 1), retries[attempt]);
          },
        );
    };
    // A new video reports its length a moment after its title; wait for both.
    timer = setTimeout(() => look(0), 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // The key captures everything that identifies the song.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  if (!enabled || !key) return { status: "off" };
  if (state.status === "ready" && state.key !== key) return { status: "loading" };
  return state;
}

/** The last line that has started, or -1 before the first. */
function lineAt(lines: LyricLine[], time: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

const lyricOpacity = [0.14, 0.25, 0.44, 1, 0.62, 0.38, 0.22];

export function LyricsView({
  lyrics,
  np,
  delay,
  colour,
  reducedMotion,
  onPick,
  onSeek,
}: {
  lyrics: Lyrics;
  np: NowPlaying;
  /** Seconds the lyrics are shown later (negative: earlier). */
  delay: number;
  colour: Rgb;
  reducedMotion: boolean;
  /** The listener clicked a line: it's the one being sung now. */
  onPick: (delay: number) => void;
  /** The listener clicked a line to hear it: play from there. Absent when the source can't seek. */
  onSeek?: (seconds: number) => void;
}) {
  const lines = lyrics.lines;
  const [index, setIndex] = useState(() => lineAt(lines, livePosition(np) + LEAD_SECONDS - delay));
  const column = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const npRef = useRef(np);
  npRef.current = np;
  // A click waits a moment so that a double-click (re-timing) doesn't also seek.
  const clickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(clickTimer.current), []);
  const seekTo = (line: LyricLine) => {
    clearTimeout(clickTimer.current);
    if (!onSeek || !line.text) return;
    // Where this line is sung in this recording, given the current timing.
    const target = Math.max(0, line.time + delay);
    clickTimer.current = setTimeout(() => onSeek(target), 230);
  };
  const pick = (line: LyricLine) => {
    clearTimeout(clickTimer.current);
    if (line.text) onPick(livePosition(npRef.current) + LEAD_SECONDS - line.time);
  };

  // Where the song is, every frame. React re-renders only when the line changes;
  // the sweep and the break countdown are written straight to CSS variables.
  useEffect(() => {
    let raf = 0;
    let shown = -2;
    let lastProgress = -1;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const time = livePosition(npRef.current) + LEAD_SECONDS - delay;
      const i = lineAt(lines, time);
      if (i !== shown) {
        shown = i;
        lastProgress = -1;
        setIndex(i);
      }
      const line = lines[i];
      const next = lines[i + 1];
      const el = column.current;
      if (!el || reducedMotion) return;
      if (line && line.text) {
        const progress = Math.round(Math.min(1, (time - line.time) / singingTime(line, next)) * 1000) / 10;
        if (progress !== lastProgress) el.style.setProperty("--sweep", `${progress}%`);
        lastProgress = progress;
      } else {
        // A break (or the intro): count down to the next line.
        const start = line ? line.time : 0;
        const end = next ? next.time : start + 1;
        const progress = Math.min(1, Math.max(0, (time - start) / Math.max(0.1, end - start)));
        if (progress !== lastProgress) el.style.setProperty("--wait", String(progress));
        lastProgress = progress;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [lines, delay, reducedMotion]);

  // Keep the current line at the optical centre of the column.
  useLayoutEffect(() => {
    const el = column.current;
    const box = viewport.current;
    if (!el || !box) return;
    const centreLine = () => {
      const target = el.querySelector<HTMLElement>('[aria-current="true"]') ?? el.querySelector<HTMLElement>(".afterglow-lyric");
      const centre = box.clientHeight * 0.44;
      const y = target ? centre - (target.offsetTop + target.offsetHeight / 2) : centre;
      el.style.transform = `translateY(${y}px)`;
    };
    centreLine();
    const observer = new ResizeObserver(centreLine);
    observer.observe(box);
    observer.observe(el);
    return () => observer.disconnect();
  }, [index, lines]);

  const [r, g, b] = colour;
  const inBreak = index < 0 ? (lines[0]?.time ?? 0) > 3 : !lines[index]?.text;
  const style = useMemo(
    () =>
      ({
        "--lit": `color-mix(in srgb, rgb(${r} ${g} ${b}) 29%, white)`,
        "--lyric-halo": `color-mix(in srgb, rgb(${r} ${g} ${b}) 70%, #f1edff)`,
      }) as CSSProperties,
    [r, g, b],
  );

  if (lyrics.instrumental && lines.length === 0) {
    return <p className="display text-[clamp(22px,2.4vw,36px)] font-semibold text-white/35">Instrumental</p>;
  }

  return (
    <div
      ref={viewport}
      className="afterglow-lyrics-viewport relative h-full w-full overflow-hidden"
    >
      <div ref={column} className="lyrics-column absolute inset-x-0 top-0 flex flex-col" style={style}>
        {index < 0 && inBreak && (
          <div aria-current="true" className="afterglow-lyric">
            <BreakDots />
          </div>
        )}
        {lines.map((line, i) => {
          const distance = i - index;
          const isNow = distance === 0;
          if (isNow && !line.text) {
            return (
              <div key={i} aria-current="true" className="afterglow-lyric">
                <BreakDots />
              </div>
            );
          }
          return (
            <p
              key={i}
              aria-current={isNow ? "true" : undefined}
              title={
                line.text
                  ? onSeek
                    ? "Click to play from this line. Double-click when you hear it to line the lyrics up"
                    : "Double-click when you hear this line to line the lyrics up"
                  : undefined
              }
              onClick={() => seekTo(line)}
              // Re-timing takes a double-click, so a stray click can't re-time anything.
              onDoubleClick={() => pick(line)}
              className={`afterglow-lyric display ${line.text ? "cursor-pointer" : "pointer-events-none"}`}
              style={{ "--line-opacity": lyricOpacity[distance + 3] ?? 0 } as CSSProperties}
            >
              <span className="afterglow-lyric-text">
                <span className="afterglow-lyric-ink">{line.text || " "}</span>
              </span>
            </p>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Lyrics without timestamps. Nothing here pretends to follow the singing: the text
 * drifts at the song's pace, and says plainly that it isn't time-synced.
 */
export function PlainLyricsView({ lyrics, np, reducedMotion }: { lyrics: Lyrics; np: NowPlaying; reducedMotion: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const npRef = useRef(np);
  npRef.current = np;
  useEffect(() => {
    if (reducedMotion) return;
    let raf = 0;
    let lastOffset = NaN;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const current = npRef.current;
      const el = column.current;
      const box = viewport.current;
      if (!el || !box || !current.duration) return;
      const fraction = Math.min(1, livePosition(current) / current.duration);
      const travel = Math.max(0, el.scrollHeight - box.clientHeight * 0.6);
      const offset = box.clientHeight * 0.3 - fraction * travel;
      if (offset !== lastOffset) el.style.transform = `translateY(${offset}px)`;
      lastOffset = offset;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reducedMotion]);
  return (
    <div
      ref={viewport}
      className={`afterglow-lyrics-viewport relative h-full w-full ${reducedMotion ? "lyrics-static overflow-y-auto" : "overflow-hidden"}`}
      tabIndex={reducedMotion ? 0 : undefined}
      aria-label={reducedMotion ? "Unsynced lyrics" : undefined}
    >
      <div ref={column} className={`flex flex-col gap-1 ${reducedMotion ? "py-5" : "absolute inset-x-0 top-0 will-change-transform"}`}>
        {lyrics.plain.map((line, i) =>
          line ? (
            <p key={i} className="afterglow-lyric afterglow-lyric-plain display">
              <span className="afterglow-lyric-text">{line}</span>
            </p>
          ) : (
            <span key={i} className="h-4" />
          ),
        )}
      </div>
    </div>
  );
}

/** Three dots that fill as the next line approaches, during intros and breaks. */
function BreakDots() {
  return (
    <div aria-label="Instrumental" className="flex h-[1.18em] items-center gap-3 text-[clamp(26px,2.7vw,46px)]">
      {[0, 1, 2].map((i) => (
        <span key={i} className="break-dot h-[0.3em] w-[0.3em] rounded-full bg-white" style={{ "--i": i } as CSSProperties} />
      ))}
    </div>
  );
}
