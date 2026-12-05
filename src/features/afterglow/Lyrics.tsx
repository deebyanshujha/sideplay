// AFTERGLOW's lyrics: a "focus pull". The line being sung is sharp and lit; lines
// further from now sit smaller, dimmer and out of focus, the way a lens renders depth.
// A light sweep crosses the current line as it plays, and it swells with the real
// bass from the audio analysis.
//
// Timing: lines come with timestamps, chosen to match this recording's length.
// Clicking a line plays the song from that line. Double-clicking says "this one, now",
// for videos whose timing differs.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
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
  const key = np && np.title ? `${np.source}|${np.title}|${np.subtitle}|${Math.round(np.duration)}` : "";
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

/** How a line looks at a distance from now: sharp at 0, receding either way. */
function depth(distance: number, reducedMotion: boolean): CSSProperties {
  const ahead = [
    { opacity: 1, scale: 1, blur: 0 },
    { opacity: 0.46, scale: 0.86, blur: 1.2 },
    { opacity: 0.22, scale: 0.78, blur: 2.6 },
    { opacity: 0.08, scale: 0.72, blur: 4 },
  ];
  const behind = [ahead[0], { opacity: 0.28, scale: 0.82, blur: 1.8 }, { opacity: 0.08, scale: 0.74, blur: 3.4 }];
  const step = distance >= 0 ? ahead[distance] : behind[-distance];
  if (!step) return { opacity: 0, visibility: "hidden" };
  return {
    opacity: step.opacity,
    transform: `scale(${reducedMotion ? 1 : step.scale})`,
    // The current line's own filter is its glow, set by class.
    filter: distance === 0 ? undefined : reducedMotion ? "none" : `blur(${step.blur}px)`,
  };
}

export function LyricsView({
  lyrics,
  np,
  delay,
  colour,
  reducedMotion,
  reducedFlashing,
  onPick,
  onSeek,
}: {
  lyrics: Lyrics;
  np: NowPlaying;
  /** Seconds the lyrics are shown later (negative: earlier). */
  delay: number;
  colour: Rgb;
  reducedMotion: boolean;
  reducedFlashing: boolean;
  /** The listener clicked a line: it's the one being sung now. */
  onPick: (delay: number) => void;
  /** The listener clicked a line to hear it: play from there. Absent when the source can't seek. */
  onSeek?: (seconds: number) => void;
}) {
  const lines = lyrics.lines;
  const [index, setIndex] = useState(-1);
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
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const time = livePosition(npRef.current) + LEAD_SECONDS - delay;
      const i = lineAt(lines, time);
      if (i !== shown) {
        shown = i;
        setIndex(i);
      }
      const line = lines[i];
      const next = lines[i + 1];
      const el = column.current;
      if (!el) return;
      if (line && line.text) {
        el.style.setProperty("--sweep", `${Math.min(1, (time - line.time) / singingTime(line, next)) * 100}%`);
      } else {
        // A break (or the intro): count down to the next line.
        const start = line ? line.time : 0;
        const end = next ? next.time : start + 1;
        el.style.setProperty("--wait", String(Math.min(1, Math.max(0, (time - start) / Math.max(0.1, end - start)))));
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [lines, delay]);

  // Keep the current line at the optical centre of the column.
  useEffect(() => {
    const el = column.current;
    const box = viewport.current;
    if (!el || !box) return;
    const target = el.querySelector<HTMLElement>('[aria-current="true"]');
    const centre = box.clientHeight * 0.42;
    const y = target ? centre - (target.offsetTop + target.offsetHeight / 2) : centre;
    el.style.transform = `translateY(${y}px)`;
  }, [index]);

  const [r, g, b] = colour;
  const inBreak = index < 0 ? (lines[0]?.time ?? 0) > 3 : !lines[index]?.text;
  const style = useMemo(
    () =>
      ({
        "--lit": `rgb(${Math.min(255, r + 90)} ${Math.min(255, g + 90)} ${Math.min(255, b + 90)})`,
        "--glow": `rgba(${r},${g},${b},0.65)`,
        transitionDuration: reducedMotion ? "0ms" : "700ms",
      }) as CSSProperties,
    [r, g, b, reducedMotion],
  );

  if (lyrics.instrumental && lines.length === 0) {
    return <p className="display text-[clamp(22px,2.4vw,36px)] font-semibold text-white/35">Instrumental</p>;
  }

  return (
    <div
      ref={viewport}
      className="relative h-full w-full overflow-hidden"
      style={{ maskImage: "linear-gradient(to bottom, transparent 0%, #000 22%, #000 70%, transparent 100%)" }}
    >
      <div ref={column} className="lyrics-column absolute inset-x-0 top-0 flex flex-col gap-[0.5em] transition-transform ease-out-soft" style={style}>
        {index < 0 && inBreak && (
          <div aria-current="true">
            <BreakDots />
          </div>
        )}
        {lines.map((line, i) => {
          const distance = i - index;
          const isNow = distance === 0;
          if (isNow && !line.text) {
            return (
              <div key={i} aria-current="true">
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
              className={`lyric display origin-left cursor-pointer text-[clamp(26px,2.7vw,46px)] leading-[1.18] font-bold tracking-[-0.015em] transition-[opacity,transform,filter] ease-out-soft hover:opacity-90 ${
                isNow ? (reducedFlashing ? "lyric-now lyric-breathe" : "lyric-now lyric-glow lyric-breathe") : "text-white"
              }`}
              style={{ ...depth(distance, reducedMotion), transitionDuration: reducedMotion ? "0ms" : "700ms" }}
            >
              {line.text || " "}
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
export function PlainLyricsView({ lyrics, np }: { lyrics: Lyrics; np: NowPlaying }) {
  const viewport = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const npRef = useRef(np);
  npRef.current = np;
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const current = npRef.current;
      const el = column.current;
      const box = viewport.current;
      if (!el || !box || !current.duration) return;
      const fraction = Math.min(1, livePosition(current) / current.duration);
      const travel = Math.max(0, el.scrollHeight - box.clientHeight * 0.6);
      el.style.transform = `translateY(${box.clientHeight * 0.3 - fraction * travel}px)`;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div
      ref={viewport}
      className="relative h-full w-full overflow-hidden"
      style={{ maskImage: "linear-gradient(to bottom, transparent 0%, #000 25%, #000 75%, transparent 100%)" }}
    >
      <div ref={column} className="absolute inset-x-0 top-0 flex flex-col gap-2.5 will-change-transform">
        {lyrics.plain.map((line, i) =>
          line ? (
            <p key={i} className="display text-[clamp(18px,1.7vw,28px)] leading-snug font-semibold text-white/72">
              {line}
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
