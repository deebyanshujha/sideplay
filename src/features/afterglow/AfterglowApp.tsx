import { MicVocal, Pause, Play, SkipBack, SkipForward, SlidersHorizontal, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Artwork } from "../../design/Artwork";
import { formatTime, IconButton, Segmented, Slider, Switch } from "../../design/ui";
import { extractPalette, hexToRgb, shiftHue, vivid, type Rgb } from "../../media/palette";
import type { AfterglowCommand, Focus } from "../../media/session";
import { asAppError, emitTo, listen, native } from "../../services/native";
import { livePosition } from "../../store/nowPlaying";
import type { AfterglowPrefs, AudioFrame, Lyrics, Preferences, VisualizerStyle } from "../../types";
import { LyricsView, PlainLyricsView, useLyrics, type Timing } from "./Lyrics";
import { createRenderer, createSignal, updateSignal, type Renderer, type Scene } from "./visualizers";

type Phase = "entering" | "on" | "leaving";
type Capture = { state: "off" | "starting" | "live" } | { state: "error"; message: string };

const STYLES: { value: VisualizerStyle; label: string }[] = [
  { value: "orbit", label: "Orbit" },
  { value: "pulse", label: "Pulse" },
  { value: "particle", label: "Particle" },
  { value: "flux", label: "Flux" },
];

/** Palette: from the artwork when allowed and possible, otherwise from the chosen colour. */
function usePalette(artwork: string | null | undefined, prefs: AfterglowPrefs | null): [Rgb, Rgb, Rgb] {
  const [palette, setPalette] = useState<[Rgb, Rgb, Rgb]>([[139, 108, 255], [143, 211, 255], [255, 120, 200]]);
  const color = prefs?.color;
  const syncArtwork = prefs?.syncArtwork;
  useEffect(() => {
    if (!color) return;
    const fromColour = () => {
      const base = vivid(hexToRgb(color));
      setPalette([base, shiftHue(base, 50), shiftHue(base, -60)]);
    };
    if (!syncArtwork || !artwork) return fromColour();
    let cancelled = false;
    extractPalette(artwork).then(
      (colours) => {
        if (cancelled) return;
        const [a, b = shiftHue(colours[0], 50), c = shiftHue(colours[0], -60)] = colours.map(vivid);
        setPalette([a, b, c]);
      },
      () => !cancelled && fromColour(),
    );
    return () => {
      cancelled = true;
    };
  }, [artwork, color, syncArtwork]);
  return palette;
}

export default function AfterglowApp() {
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const np = focus?.nowPlaying ?? null;
  const moduleId = focus?.moduleId;
  const send = useCallback((command: AfterglowCommand) => {
    if (moduleId) void emitTo("main", "afterglow://command", { moduleId, command });
  }, [moduleId]);
  const [phase, setPhase] = useState<Phase>("entering");
  const closing = useRef(false);
  const [capture, setCapture] = useState<Capture>({ state: "off" });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const frame = useRef<AudioFrame | null>(null);
  const frameCount = useRef(0);
  // Read-only view of the live analysis, for the end-to-end tests.
  (window as unknown as { __afterglow: unknown }).__afterglow = { frame, frameCount };
  const canvas2d = useRef<HTMLCanvasElement>(null);
  const canvasGl = useRef<HTMLCanvasElement>(null);
  const art = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const a = prefs?.afterglow ?? null;
  const reducedMotion = !!prefs?.reducedMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const palette = usePalette(np?.artwork, a);
  const lyrics = useLyrics(np, !!a?.lyrics);
  const showLyrics = lyrics.status === "ready";
  // How the lyrics are lined up with this recording, per song.
  const [timing, setTiming] = useState<Timing>({ delay: 0, by: "none" });
  const songKey = lyrics.status === "ready" ? lyrics.key : "";
  useEffect(() => setTiming({ delay: 0, by: "none" }), [songKey]);
  const [lyricsNote, setLyricsNote] = useState<string | null>(null);
  useEffect(() => {
    const text = lyrics.status === "none" ? "No synced lyrics for this song" : lyrics.status === "error" ? lyrics.message : null;
    setLyricsNote(text);
    if (!text) return;
    const timer = setTimeout(() => setLyricsNote(null), 4500);
    return () => clearTimeout(timer);
  }, [lyrics]);

  const leave = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setPhase("leaving");
    void native.audioStop();
    setTimeout(() => void native.afterglowClose(), 650);
  }, []);

  const update = useCallback((patch: Partial<AfterglowPrefs>) => {
    setPrefs((p) => (p ? { ...p, afterglow: { ...p.afterglow, ...patch } } : p));
    native.updatePrefs({ afterglow: patch }).then(setPrefs, () => {});
  }, []);

  // Start: read settings, subscribe to the media session, then fade in.
  useEffect(() => {
    document.body.style.background = "transparent";
    document.title = "SIDEPLAY AFTERGLOW";
    const unlisten = [
      listen<Focus | null>("afterglow://now-playing", (e) => setFocus(e.payload)),
      listen("afterglow://exit", () => leave()),
    ];
    void Promise.all([native.bootstrap(), ...unlisten]).then(async ([boot]) => {
      setPrefs(boot.prefs);
      await emitTo("main", "afterglow://hello", null);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (closing.current) return;
          void native.afterglowReady();
          setPhase("on");
        }),
      );
    });
    return () => unlisten.forEach((p) => void p.then((stop) => stop()));
  }, [leave]);

  const seek = useCallback((seconds: number) => {
    send({ action: "seek", seconds });
    setFocus((current) => current && current.moduleId === moduleId
      ? { ...current, nowPlaying: { ...current.nowPlaying, position: seconds, updatedAt: Date.now() } }
      : current);
  }, [moduleId, send]);
  const wake = useCallback(() => {
    setControlsVisible(true);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setControlsVisible(false), 3200);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return leave();
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLInputElement) return;
      wake();
      if (e.key === " ") {
        if (e.target instanceof HTMLButtonElement || !np?.canToggle || e.repeat) return;
        e.preventDefault();
        send({ action: "toggle" });
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const forward = e.key === "ArrowRight";
        if (e.shiftKey) {
          if (!e.repeat && (forward ? np?.canNext : np?.canPrevious)) send({ action: forward ? "next" : "previous" });
        } else if (np?.canSeek && np.duration > 0) {
          seek(Math.max(0, Math.min(np.duration, livePosition(np) + (forward ? 5 : -5))));
        }
        e.preventDefault();
      }
      const style = STYLES[Number(e.key) - 1];
      if (style) update({ style: style.value });
      if (e.key.toLowerCase() === "l") update({ lyrics: !lyricsOn.current });
      // [ shows lyrics earlier, ] later; with Shift, in big steps for long video intros.
      if (e.code === "BracketLeft" || e.code === "BracketRight") {
        const step = (e.shiftKey ? 5 : 0.5) * (e.code === "BracketRight" ? 1 : -1);
        setTiming((t) => ({ delay: Math.round((t.delay + step) * 10) / 10, by: "you" }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leave, np, seek, send, update, wake]);
  const lyricsOn = useRef(false);
  lyricsOn.current = !!a?.lyrics;

  // Audio capture follows the settings, and restarts when the analysis ones change.
  const captureKey = a ? `${a.captureEnabled}|${a.bassLowHz}|${a.bassHighHz}|${a.sensitivity}` : "";
  useEffect(() => {
    if (!a || phase === "leaving") return;
    if (!a.captureEnabled) {
      frame.current = null;
      setCapture({ state: "off" });
      void native.audioStop();
      return;
    }
    setCapture({ state: "starting" });
    native
      .audioStart({ bassLowHz: a.bassLowHz, bassHighHz: a.bassHighHz, sensitivity: a.sensitivity }, (f) => {
        frame.current = f;
        frameCount.current++;
      })
      .then(
        () => setCapture({ state: "live" }),
        (e) => setCapture({ state: "error", message: asAppError(e).message }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captureKey, phase === "leaving"]);

  // The render loop. It runs only while this window exists and is visible.
  const sceneRef = useRef<Scene | null>(null);
  useEffect(() => {
    if (!a || !canvas2d.current || !canvasGl.current) return;
    const { renderer, usesGl }: { renderer: Renderer; usesGl: boolean } = createRenderer(a.style, canvas2d.current, canvasGl.current, reducedMotion);
    canvas2d.current.style.opacity = usesGl ? "0" : "1";
    canvasGl.current.style.opacity = usesGl ? "1" : "0";
    if (!usesGl) canvas2d.current.getContext("2d")?.clearRect(0, 0, canvas2d.current.width, canvas2d.current.height);
    const signal = createSignal();
    let lyricBeat = 0;
    let last = performance.now();
    let raf = 0;
    let frames = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const scene = sceneRef.current;
      if (!scene) return;
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      // The artwork moves aside for lyrics; the visualizer keeps centring on it.
      if (++frames % 10 === 0 && art.current) {
        const box = art.current.getBoundingClientRect();
        scene.cx = box.left + box.width / 2;
        scene.cy = box.top + box.height / 2;
      }
      updateSignal(signal, frame.current, scene, dt);
      renderer.draw(signal, scene);
      // The artwork itself breathes with the bass, by a few percent at most.
      if (art.current && !scene.reducedMotion) art.current.style.setProperty("--beat", String(1 + signal.bass * 0.035 * scene.intensity));
      // A quick attack and slower release make the lyric motion follow the beat.
      const target = Math.min(1, (signal.bass * 0.56 + signal.kick * 0.68) * scene.intensity);
      const response = target > lyricBeat ? 0.026 : 0.13;
      lyricBeat += (target - lyricBeat) * (1 - Math.exp(-dt / response));
      root.current?.style.setProperty("--pulse", scene.reducedMotion ? "0" : lyricBeat.toFixed(3));
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      renderer.dispose();
    };
  }, [a?.style, reducedMotion]);

  // Scene geometry: canvas sizes and where the artwork sits.
  useEffect(() => {
    const measure = () => {
      const c2 = canvas2d.current;
      const cg = canvasGl.current;
      const box = art.current?.getBoundingClientRect();
      if (!c2 || !cg || !box || !a) return;
      const dpr = Math.min(window.devicePixelRatio, 1.5);
      const width = Math.round(innerWidth * dpr);
      const height = Math.round(innerHeight * dpr);
      if (c2.width !== width) c2.width = width;
      if (c2.height !== height) c2.height = height;
      if (cg.width !== Math.round(innerWidth / 2)) cg.width = Math.round(innerWidth / 2);
      if (cg.height !== Math.round(innerHeight / 2)) cg.height = Math.round(innerHeight / 2);
      c2.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
      sceneRef.current = {
        width: innerWidth,
        height: innerHeight,
        cx: box.left + box.width / 2,
        cy: box.top + box.height / 2,
        radius: box.width / 2,
        palette,
        intensity: a.intensity,
        brightness: a.brightness,
        reducedFlashing: a.reducedFlashing,
        reducedMotion,
      };
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [a, palette, reducedMotion, phase]);

  // Controls fade after a few seconds without movement, taking the cursor with them.
  useEffect(() => {
    wake();
    return () => clearTimeout(idleTimer.current);
  }, [wake]);
  const showControls = controlsVisible || panelOpen || !!a?.alwaysShowControls;

  // Progress ticks only while playing.
  useEffect(() => {
    if (!np?.isPlaying) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [np?.isPlaying]);

  // A slight tilt towards the pointer gives the artwork depth.
  const onMove = (e: React.MouseEvent) => {
    wake();
    if (reducedMotion) return;
    art.current?.style.setProperty("--tilt-x", `${(e.clientY / innerHeight - 0.5) * -6}deg`);
    art.current?.style.setProperty("--tilt-y", `${(e.clientX / innerWidth - 0.5) * 6}deg`);
  };

  const on = phase === "on";
  const position = np ? livePosition(np, now) : 0;
  const [r, g, b] = palette[0];

  return (
    <div
      ref={root}
      className={`afterglow-stage fixed inset-0 overflow-hidden text-fg select-none ${showControls ? "" : "cursor-none"}`}
      data-lyrics={showLyrics}
      data-reduced-motion={reducedMotion}
      onMouseMove={onMove}
      onClick={wake}
      onFocusCapture={wake}
      style={{ "--beat": 1, "--afterglow-color": `${r} ${g} ${b}` } as CSSProperties}
    >
      {/* The dimming layer: the desktop fades out behind it rather than cutting to black. */}
      <div className="absolute inset-0 bg-[#050507] transition-opacity duration-900 ease-out" style={{ opacity: on ? (a?.dim ?? 0.9) : 0 }} />
      <canvas ref={canvas2d} className="absolute inset-0 h-full w-full transition-opacity duration-700" />
      <canvas ref={canvasGl} className="absolute inset-0 h-full w-full transition-opacity duration-700" style={{ opacity: 0 }} />

      <div
        className="afterglow-player absolute inset-0 flex flex-col items-center justify-center gap-5 transition-all duration-1100"
        style={{
          opacity: on ? 1 : 0,
          transform: `translate(var(--afterglow-art-x, 0), var(--afterglow-art-y, 0)) ${on ? "scale(1)" : "scale(0.94)"}`,
          filter: on ? "none" : "blur(12px)",
          transitionTimingFunction: "cubic-bezier(.2,.8,.2,1)",
          transitionDelay: on ? "250ms" : "0ms",
        }}
      >
        <div style={{ perspective: 1200 }}>
          <div
            ref={art}
            className="transition-transform duration-300 ease-out"
            style={{ transform: reducedMotion ? "none" : "rotateX(var(--tilt-x, 0deg)) rotateY(var(--tilt-y, 0deg)) scale(var(--beat))" }}
          >
            <Artwork
              src={np?.artwork ?? null}
              alt={np?.title}
              rounded="rounded-[22px]"
              className="afterglow-art"
            />
            <div
              className="pointer-events-none absolute inset-0 -z-10 rounded-[22px]"
              style={{ boxShadow: `0 40px 120px -20px rgba(${r},${g},${b},0.45), 0 30px 60px -30px rgba(0,0,0,0.9)` }}
            />
          </div>
        </div>

        <div className="afterglow-transport flex flex-col items-center gap-3 text-center">
          <div className="w-full min-w-0" key={np?.title}>
            <p className="display enter truncate text-[clamp(22px,2.6vw,34px)] font-semibold">{np?.title ?? "Nothing is playing"}</p>
            <p className="enter mt-1 truncate text-[clamp(13px,1.2vw,16px)] text-white/60">
              {np ? np.subtitle : "Start something in Music or Video. AFTERGLOW follows whatever plays."}
            </p>
          </div>

          <div className={`flex w-full flex-col items-center gap-2.5 transition-opacity duration-500 ${showControls ? "opacity-100" : "pointer-events-none opacity-0"}`}>
            {np && np.duration > 0 && (
              <div className="flex w-full items-center gap-3 text-[11px] text-white/50 tabular-nums">
                <span className="w-10 text-right">{formatTime(position)}</span>
                <Slider label="Seek" className="flex-1" value={position} max={np.duration} disabled={!np.canSeek} onCommit={seek} />
                <span className="w-10">{formatTime(np.duration)}</span>
              </div>
            )}
            <div className="afterglow-controls flex items-center gap-4">
              <IconButton icon={SkipBack} label="Previous" size={18} className="h-10 w-10" disabled={!np?.canPrevious} onClick={() => send({ action: "previous" })} />
              <IconButton
                icon={np?.isPlaying ? Pause : Play}
                label={np?.isPlaying ? "Pause" : "Play"}
                tone="solid"
                filled
                size={20}
                className="h-14 w-14"
                disabled={!np?.canToggle}
                onClick={() => send({ action: "toggle" })}
              />
              <IconButton icon={SkipForward} label="Next" size={18} className="h-10 w-10" disabled={!np?.canNext} onClick={() => send({ action: "next" })} />
            </div>
            {np?.volume != null && (
              <div className="flex items-center gap-2 text-white/50">
                <Volume2 size={14} />
                <Slider label="Volume" className="w-32" value={np.volume} max={100} onCommit={(percent) => send({ action: "volume", percent: Math.round(percent) })} />
              </div>
            )}
          </div>
        </div>
      </div>

      <div
        className="afterglow-lyrics-panel absolute overflow-hidden transition-[opacity,transform] duration-700 ease-out-soft"
        style={{ opacity: showLyrics && on ? 1 : 0, transform: showLyrics ? "translateY(0)" : "translateY(12px)" }}
        aria-hidden={!showLyrics}
        data-reactive={!reducedMotion && !!np?.isPlaying && !np.stalled}
        data-reduced-flashing={!!a?.reducedFlashing}
      >
        {lyrics.status === "ready" &&
          np &&
          (lyrics.lyrics.synced || lyrics.lyrics.instrumental ? (
            <LyricsView
              key={songKey}
              lyrics={lyrics.lyrics}
              np={np}
              delay={timing.delay}
              colour={palette[0]}
              reducedMotion={reducedMotion}
              onPick={(delay) => setTiming({ delay: Math.round(delay * 10) / 10, by: "you" })}
              onSeek={np.canSeek ? seek : undefined}
            />
          ) : (
            <PlainLyricsView key={songKey} lyrics={lyrics.lyrics} np={np} reducedMotion={reducedMotion} />
          ))}
      </div>
      {lyrics.status === "ready" && (
        <LyricsFooter lyrics={lyrics.lyrics} timing={timing} youtube={np?.source === "youtube"} visible={showControls && on} />
      )}
      {lyricsNote && (
        <p className="enter absolute bottom-8 left-1/2 -translate-x-1/2 rounded-full bg-white/6 px-3.5 py-1.5 text-[11.5px] text-white/55">{lyricsNote}</p>
      )}

      {/* Corner chrome: what's listening, and the way out. */}
      <div className={`absolute top-6 left-7 flex items-center gap-3 transition-opacity duration-500 ${showControls && on ? "opacity-100" : "opacity-0"}`}>
        <span className="text-[11px] font-bold tracking-[0.3em] text-white/70">AFTERGLOW</span>
        <CaptureBadge capture={capture} />
      </div>

      <div className={`absolute top-5 right-6 flex items-center gap-2 transition-opacity duration-500 ${showControls && on ? "opacity-100" : "pointer-events-none opacity-0"}`}>
        <Segmented<VisualizerStyle> label="Visualizer" size="xs" value={a?.style ?? "orbit"} onChange={(style) => update({ style })} options={STYLES} />
        <IconButton icon={MicVocal} label={a?.lyrics ? "Hide lyrics (L)" : "Show lyrics (L)"} active={!!a?.lyrics} onClick={() => update({ lyrics: !a?.lyrics })} />
        <IconButton icon={SlidersHorizontal} label="Adjust" active={panelOpen} onClick={() => setPanelOpen(!panelOpen)} />
        <IconButton icon={X} label="Leave AFTERGLOW (Esc)" onClick={leave} />
      </div>

      {panelOpen && a && <TunePanel a={a} update={update} />}
    </div>
  );
}

/** Where the lyrics come from, how they're lined up, and honest help when they aren't. */
function LyricsFooter({ lyrics, timing, youtube, visible }: { lyrics: Lyrics; timing: Timing; youtube: boolean; visible: boolean }) {
  const gap = lyrics.durationDelta ?? 0;
  const mismatch = lyrics.synced && Math.abs(gap) > 3 && timing.by === "none";
  const shift = timing.delay !== 0 ? ` · ${timing.delay > 0 ? "+" : ""}${timing.delay.toFixed(1)} s` : "";
  const state = !lyrics.synced
    ? "Not time-synced: these lyrics scroll with the song"
    : timing.by === "you"
      ? `Timing set by you${shift}`
      : "Out of step? Double-click the line you're hearing";
  return (
    <div
      className={`absolute bottom-7 left-[50vw] flex max-w-[42vw] flex-col gap-1.5 text-[11px] text-white/40 transition-opacity duration-500 ${
        visible || mismatch ? "opacity-100" : "opacity-0"
      }`}
    >
      {mismatch && (
        <p className="text-white/60">
          {youtube ? "This video" : "This version"} is {Math.round(Math.abs(gap))} s {gap > 0 ? "longer" : "shorter"} than the song the lyrics are timed to.
          Double-click the line you're hearing, or use [ and ].
        </p>
      )}
      <p>{state}</p>
      <p className="text-white/30">
        {lyrics.source} · {lyrics.artist} – {lyrics.track}
      </p>
    </div>
  );
}

function CaptureBadge({ capture }: { capture: Capture }) {
  if (capture.state === "live") {
    return (
      <span className="flex items-center gap-1.5 rounded-full bg-white/6 px-2.5 py-1 text-[10.5px] text-white/60" title="Analysed live in memory, never recorded">
        <span className="h-1.5 w-1.5 rounded-full bg-[#ff5f6d] shadow-[0_0_6px_#ff5f6d]" />
        Listening to system audio
      </span>
    );
  }
  if (capture.state === "error") {
    return <span className="max-w-[40vw] truncate rounded-full bg-white/6 px-2.5 py-1 text-[10.5px] text-[#ff9aa6]">{capture.message}</span>;
  }
  if (capture.state === "off") {
    return <span className="rounded-full bg-white/6 px-2.5 py-1 text-[10.5px] text-white/45">Audio capture off · visuals at rest</span>;
  }
  return null;
}

function TunePanel({ a, update }: { a: AfterglowPrefs; update: (patch: Partial<AfterglowPrefs>) => void }) {
  const row = (label: string, value: number, min: number, max: number, key: keyof AfterglowPrefs) => (
    <label className="flex items-center gap-3 py-1 text-xs text-white/70">
      <span className="w-24 shrink-0">{label}</span>
      <Slider label={label} className="flex-1" value={value - min} max={max - min} step={0.01} onCommit={(v) => update({ [key]: v + min })} />
    </label>
  );
  const swatches = ["#8b6cff", "#8fd3ff", "#ff6fae", "#ffb86b", "#5cf2b4", "#ffffff"];
  return (
    <div className="enter absolute top-16 right-6 w-80 rounded-3xl bg-[#121219]/85 p-5 shadow-2xl ring-1 ring-white/10 backdrop-blur-xl">
      {row("Intensity", a.intensity, 0, 1, "intensity")}
      {row("Brightness", a.brightness, 0.1, 1, "brightness")}
      {row("Dimming", a.dim, 0.5, 1, "dim")}
      {row("Sensitivity", a.sensitivity, 0.25, 3, "sensitivity")}
      <div className="mt-3 flex items-center gap-2">
        {swatches.map((colour) => (
          <button
            key={colour}
            type="button"
            aria-label={`Colour ${colour}`}
            onClick={() => update({ color: colour, syncArtwork: false })}
            className={`h-6 w-6 rounded-full ring-2 transition ${!a.syncArtwork && a.color === colour ? "ring-white" : "ring-transparent hover:ring-white/40"}`}
            style={{ background: colour }}
          />
        ))}
        <input type="color" value={a.color} onChange={(e) => update({ color: e.target.value, syncArtwork: false })} aria-label="Custom colour" className="h-6 w-8 cursor-pointer border-0 bg-transparent" />
      </div>
      <div className="mt-2 text-xs">
        <Switch checked={a.syncArtwork} onChange={(syncArtwork) => update({ syncArtwork })} label="Colours from artwork" />
        <Switch checked={a.reducedFlashing} onChange={(reducedFlashing) => update({ reducedFlashing })} label="Reduce flashing" />
        <Switch checked={a.alwaysShowControls} onChange={(alwaysShowControls) => update({ alwaysShowControls })} label="Always show controls" />
        <Switch checked={a.captureEnabled} onChange={(captureEnabled) => update({ captureEnabled })} label="Listen to audio" />
        <Switch checked={a.lyrics} onChange={(lyrics) => update({ lyrics })} label="Lyrics" />
      </div>
      <p className="mt-3 text-[10.5px] leading-snug text-white/40">Esc to leave · Space to play or pause · ← → to seek · Shift + ← → to skip · 1–4 for styles · L for lyrics · [ ] for lyric timing</p>
    </div>
  );
}
