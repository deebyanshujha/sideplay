import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, Notice, Segmented, Slider, Switch, TextField } from "../../design/ui";
import { useModuleHost } from "../../modules/host";
import { asAppError, native } from "../../services/native";
import { useApp } from "../../store/appStore";
import type { AfterglowPrefs, Appearance, Edge, MonitorInfo, StartupMode, VisualizerStyle } from "../../types";
import { SpotifySetup } from "../music/MusicView";
import { account, useAccount } from "../music/store";
import { useVideo } from "../video/store";

const SECTIONS = ["General", "Window", "Playback", "AFTERGLOW", "Music", "Video", "Privacy"] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`settings-${id}`} className="flex flex-col gap-1 border-b border-white/5 pb-5 last:border-b-0">
      <h2 className="eyebrow mb-1.5">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2">
      <span className="min-w-0">
        <span className="block">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-snug text-muted">{hint}</span>}
      </span>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function RangeRow({ label, value, min = 0, max, step, format, onCommit }: { label: string; value: number; min?: number; max: number; step: number; format: (v: number) => string; onCommit: (v: number) => void }) {
  const [shown, setShown] = useState(value);
  useEffect(() => setShown(value), [value]);
  return (
    <div className="flex items-center gap-4 py-1.5">
      <span className="w-32 shrink-0">{label}</span>
      <Slider label={label} className="flex-1" value={shown - min} max={max - min} step={step} onChange={(v) => setShown(v + min)} onCommit={(v) => onCommit(v + min)} />
      <span className="w-14 shrink-0 text-right text-xs text-muted tabular-nums">{format(shown)}</span>
    </div>
  );
}

const MODIFIER_CODES = new Set(["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"]);

function acceleratorFrom(e: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  return parts.length > 0 ? [...parts, e.code].join("+") : null;
}

const prettyAccelerator = (value: string) => value.replace(/\bKey([A-Z])\b/, "$1").replace(/\bDigit(\d)\b/, "$1").replace(/\+/g, " + ");

function ShortcutRow() {
  const shortcut = useApp((s) => s.shortcut);
  const setShortcut = useApp((s) => s.setShortcut);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onKeyDown = async (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!capturing) return;
    e.preventDefault();
    if (e.key === "Escape") return setCapturing(false);
    const accelerator = acceleratorFrom(e);
    if (!accelerator) return;
    setCapturing(false);
    try {
      setShortcut(await native.setShortcut(accelerator));
      setError(null);
    } catch (failure) {
      setError(asAppError(failure).message);
    }
  };

  return (
    <>
      <Row label="Show / hide shortcut" hint="Works from any app. It also exits AFTERGLOW.">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setCapturing(true);
          }}
          onBlur={() => setCapturing(false)}
          onKeyDown={onKeyDown}
          className={`h-8 rounded-full px-3.5 text-xs transition ${capturing ? "bg-violet text-white" : "bg-white/6 hover:bg-white/10"}`}
        >
          {capturing ? "Press keys…" : prettyAccelerator(shortcut.accelerator)}
        </button>
      </Row>
      {!shortcut.registered && <Notice>This shortcut couldn't be registered, so another app may own it. Choose another, or use the tray icon.</Notice>}
      {error && <Notice>{error}</Notice>}
    </>
  );
}

function DockSettings() {
  const window = useApp((s) => s.window);
  const hover = useApp((s) => s.prefs.dockExpandOnHover);
  const updatePrefs = useApp((s) => s.updatePrefs);
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  useEffect(() => {
    void native.monitors().then(setMonitors);
  }, []);
  const current = monitors.find((m) => m.current)?.name;
  return (
    <>
      <Row label="Dock to edge">
        <Segmented<Edge>
          label="Dock edge"
          size="xs"
          value={window.layout === "docked" ? window.dockEdge : null}
          onChange={(edge) => void native.dock(edge, current)}
          options={[
            { value: "left", label: "Left" },
            { value: "right", label: "Right" },
            { value: "top", label: "Top" },
            { value: "bottom", label: "Bottom" },
          ]}
        />
      </Row>
      {monitors.length > 1 && (
        <Row label="Monitor">
          <select
            aria-label="Monitor"
            value={current ?? ""}
            onChange={(e) => void native.dock(window.dockEdge, e.target.value)}
            className="h-8 max-w-52 rounded-full bg-white/6 px-3 text-xs outline-none"
          >
            {monitors.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name} ({m.width}×{m.height})
              </option>
            ))}
          </select>
        </Row>
      )}
      <Switch checked={hover} onChange={(dockExpandOnHover) => updatePrefs({ dockExpandOnHover })} label="Open the dock on hover" hint="When off, click the handle." />
      <Switch checked={window.dockPinned} onChange={(pinned) => void native.dockSetPinned(pinned)} label="Keep the dock open" hint="It stays expanded when the pointer leaves." />
    </>
  );
}

const STYLE_HINTS: Record<VisualizerStyle, string> = {
  orbit: "Bass-driven rings around the artwork",
  pulse: "A live waveform and spectrum",
  particle: "Particles pushed by the beat",
  flux: "Flowing colour shaped by the spectrum",
};

function AfterglowSettings() {
  const a = useApp((s) => s.prefs.afterglow);
  const updatePrefs = useApp((s) => s.updatePrefs);
  const set = (patch: Partial<AfterglowPrefs>) => updatePrefs({ afterglow: patch });
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <>
      <p className="mb-2 text-xs leading-relaxed text-muted">
        <strong className="text-fg">Let the music take over.</strong> A fullscreen view of what's playing, with visuals driven by the real audio coming out of your PC.
        Press Esc or the show/hide shortcut to leave at any time.
      </p>
      <Row label="Visualizer" hint={STYLE_HINTS[a.style]}>
        <Segmented<VisualizerStyle>
          label="Visualizer style"
          size="xs"
          value={a.style}
          onChange={(style) => set({ style })}
          options={[
            { value: "orbit", label: "Orbit" },
            { value: "pulse", label: "Pulse" },
            { value: "particle", label: "Particle" },
            { value: "flux", label: "Flux" },
          ]}
        />
      </Row>
      <RangeRow label="Intensity" value={a.intensity} max={1} step={0.05} format={pct} onCommit={(intensity) => set({ intensity })} />
      <RangeRow label="Brightness" value={a.brightness} min={0.1} max={1} step={0.05} format={pct} onCommit={(brightness) => set({ brightness })} />
      <RangeRow label="Screen dimming" value={a.dim} min={0.5} max={1} step={0.05} format={pct} onCommit={(dim) => set({ dim })} />
      <RangeRow label="Sensitivity" value={a.sensitivity} min={0.25} max={3} step={0.05} format={(v) => `${v.toFixed(2)}×`} onCommit={(sensitivity) => set({ sensitivity })} />
      <RangeRow label="Bass from" value={a.bassLowHz} min={20} max={300} step={5} format={(v) => `${Math.round(v)} Hz`} onCommit={(v) => set({ bassLowHz: Math.round(v) })} />
      <RangeRow label="Bass to" value={a.bassHighHz} min={30} max={500} step={5} format={(v) => `${Math.round(v)} Hz`} onCommit={(v) => set({ bassHighHz: Math.round(v) })} />
      <Row label="Colour" hint={a.syncArtwork ? "Used when the artwork has no usable colour" : "Used for all lighting"}>
        <input type="color" value={a.color} onChange={(e) => set({ color: e.target.value })} aria-label="AFTERGLOW colour" className="h-8 w-12 cursor-pointer rounded-full border-0 bg-transparent" />
      </Row>
      <Switch checked={a.syncArtwork} onChange={(syncArtwork) => set({ syncArtwork })} label="Take colours from the artwork" />
      <Switch
        checked={a.reducedFlashing}
        onChange={(reducedFlashing) => set({ reducedFlashing })}
        label="Reduce flashing"
        hint="Beats change size and motion, never sudden brightness. Recommended, and on by default."
      />
      <Switch checked={a.alwaysShowControls} onChange={(alwaysShowControls) => set({ alwaysShowControls })} label="Always show playback controls" hint="Otherwise they fade out after a few seconds without movement." />
      <Switch
        checked={a.lyrics}
        onChange={(lyrics) => set({ lyrics })}
        label="Show lyrics"
        hint="Time-synced lyrics beside the artwork, when the song has them. The song's title, artist and length are looked up on LRCLIB (lrclib.net). Press L in AFTERGLOW to toggle."
      />

      <h3 className="mt-4 mb-1 text-[12px] font-medium">Audio capture</h3>
      <Switch
        checked={a.captureEnabled}
        onChange={(captureEnabled) => set({ captureEnabled })}
        label="Let the visualizer hear audio"
        hint="Without it, AFTERGLOW shows the player with a slow, calm light that doesn't pretend to follow the music."
      />
      <Notice tone="info">
        Spotify and YouTube don't let apps read their audio, so the visualizer listens to what Windows plays on your default output device, through WASAPI
        loopback. <strong>That includes other apps</strong>, such as the Spotify desktop app or a call, so the visuals react to anything audible. Capture runs only
        while AFTERGLOW is open, is analysed in memory and is never recorded or saved. AFTERGLOW shows a marker while it's listening.
      </Notice>
    </>
  );
}

function SpotifySettings() {
  const status = useAccount((s) => s.status);
  useEffect(() => {
    void native.bootstrap().then((boot) => useAccount.setState({ status: boot.spotify, clientId: boot.spotifyClientId }));
  }, []);
  return (
    <>
      <SpotifySetup />
      <Row label={status.connected ? `Connected${status.displayName ? ` as ${status.displayName}` : ""}` : "Not connected"} hint="The login is kept in Windows Credential Manager.">
        {status.connected ? (
          <Button variant="danger" onClick={() => void account.disconnect()}>
            Disconnect
          </Button>
        ) : (
          <Button disabled={!status.clientIdConfigured || status.connecting} onClick={() => void account.connect()}>
            {status.connecting ? "Waiting…" : "Connect"}
          </Button>
        )}
      </Row>
    </>
  );
}

function VideoSettings() {
  const hasKey = useApp((s) => s.youtubeApiKey);
  const historyCount = useApp((s) => s.prefs.videoHistory.length);
  const updatePrefs = useApp((s) => s.updatePrefs);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (value: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const stored = await native.youtubeSetApiKey(value);
      useApp.setState({ youtubeApiKey: stored });
      useVideo.setState({ popular: null, search: null });
      setKey("");
    } catch (e) {
      setError(asAppError(e).message);
    }
    setBusy(false);
  };

  return (
    <>
      <p className="mb-1 text-xs leading-relaxed text-muted">
        Searching inside SIDEPLAY uses the official YouTube Data API with your own free key. Each search uses 1 unit of the default 100 per day. Create a key in{" "}
        <button type="button" className="text-ice hover:underline" onClick={() => void native.openExternal("https://console.cloud.google.com/apis/library/youtube.googleapis.com")}>
          Google Cloud Console
        </button>
        , with the YouTube Data API v3 enabled.
      </p>
      {hasKey ? (
        <Row label="API key saved" hint="Kept in Windows Credential Manager.">
          <Button variant="danger" disabled={busy} onClick={() => void save(null)}>
            Remove
          </Button>
        </Row>
      ) : (
        <div className="flex gap-2 py-1">
          <TextField value={key} onChange={(e) => setKey(e.target.value)} placeholder="YouTube Data API key" aria-label="YouTube Data API key" className="flex-1" type="password" />
          <Button disabled={busy || !key.trim()} onClick={() => void save(key)}>
            {busy ? "Checking…" : "Save"}
          </Button>
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      <Row label="Watch history" hint={`${historyCount} video${historyCount === 1 ? "" : "s"}, stored only on this PC.`}>
        <Button disabled={historyCount === 0} onClick={() => updatePrefs({ videoHistory: [] })}>
          Clear
        </Button>
      </Row>
    </>
  );
}

export default function SettingsView() {
  const prefs = useApp((s) => s.prefs);
  const alwaysOnTop = useApp((s) => s.window.alwaysOnTop);
  const version = useApp((s) => s.version);
  const updatePrefs = useApp((s) => s.updatePrefs);
  const showToast = useApp((s) => s.showToast);
  const [clearing, setClearing] = useState(false);

  return (
    <div className="enter flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <h1 className="display text-[20px] font-semibold">Settings</h1>
        <span className="text-[11px] text-faint">SIDEPLAY {version}</span>
      </div>
      <nav className="flex flex-wrap gap-1" aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => document.getElementById(`settings-${s}`)?.scrollIntoView({ behavior: "smooth" })}
            className="rounded-full px-2.5 py-1 text-[11px] text-muted transition hover:bg-white/5 hover:text-fg"
          >
            {s}
          </button>
        ))}
      </nav>
      <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-2 pb-4">
        <Section id="General" title="General">
          <ShortcutRow />
          <Row label="On startup">
            <select
              aria-label="On startup"
              value={prefs.startupMode}
              onChange={(e) => updatePrefs({ startupMode: e.target.value as StartupMode })}
              className="h-8 rounded-full bg-white/6 px-3 text-xs outline-none"
            >
              <option value="last">Restore last layout</option>
              <option value="floating">Floating window</option>
              <option value="mini">Mini player</option>
              <option value="docked">Edge dock</option>
              <option value="hidden">Start hidden</option>
            </select>
          </Row>
          <Row label="Look" hint="Glass shows your desktop blurred behind the window. Frosted takes a tint from your wallpaper. Solid is opaque.">
            <Segmented<Appearance>
              label="Look"
              size="xs"
              value={prefs.appearance}
              onChange={(appearance) => updatePrefs({ appearance })}
              options={[
                { value: "glass", label: "Glass" },
                { value: "frosted", label: "Frosted" },
                { value: "solid", label: "Solid" },
              ]}
            />
          </Row>
          <Switch checked={prefs.reducedMotion} onChange={(reducedMotion) => updatePrefs({ reducedMotion })} label="Reduce motion" hint="Turns off transitions and animation throughout SIDEPLAY." />
        </Section>

        <Section id="Window" title="Window">
          <Switch checked={alwaysOnTop} onChange={(value) => void native.setAlwaysOnTop(value)} label="Always on top" hint="The mini player and dock always stay on top." />
          <Switch
            checked={prefs.allowFillScreen}
            onChange={(allowFillScreen) => updatePrefs({ allowFillScreen })}
            label="Let the window fill the screen"
            hint="Off: dragging it to the top of the screen, Win+Up and similar can't stretch it over the whole desktop, and it keeps its own size. Full screen for video still works."
          />
          <DockSettings />
        </Section>

        <Section id="Playback" title="Playback">
          <Switch
            checked={prefs.pauseVideoOnHide}
            onChange={(pauseVideoOnHide) => updatePrefs({ pauseVideoOnHide })}
            label="Pause video when hidden"
            hint="Off by default: hiding, minimizing and resizing never stop anything. Music is never paused by hiding."
          />
          <Switch
            checked={prefs.exclusiveAudio}
            onChange={(exclusiveAudio) => updatePrefs({ exclusiveAudio })}
            label="One player at a time"
            hint="Starting a video pauses the embedded Spotify player, and the other way round."
          />
        </Section>

        <Section id="AFTERGLOW" title="AFTERGLOW">
          <AfterglowSettings />
        </Section>

        <Section id="Music" title="Music · Spotify account">
          <SpotifySettings />
        </Section>

        <Section id="Video" title="Video · YouTube search">
          <VideoSettings />
        </Section>

        <Section id="Privacy" title="Privacy">
          <Row label="Cookies and site data" hint="Signs you out of YouTube and the Spotify player inside SIDEPLAY.">
            <Button
              disabled={clearing}
              onClick={async () => {
                setClearing(true);
                try {
                  // Players hold the sessions being cleared, so they close first.
                  await Promise.all(Object.values(useModuleHost.getState().runtimes).map((runtime) => runtime?.dispose()));
                  await native.clearWebData();
                  showToast("Web data cleared. The players were closed.");
                } catch (e) {
                  showToast(asAppError(e).message);
                }
                setClearing(false);
              }}
            >
              Clear
            </Button>
          </Row>
          <Row label="Quit SIDEPLAY" hint="The close button only hides the window.">
            <Button variant="danger" onClick={() => void native.quit()}>
              Quit
            </Button>
          </Row>
        </Section>
      </div>
    </div>
  );
}
