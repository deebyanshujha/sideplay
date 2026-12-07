// The media session: which source is "the" now playing, and the bridge that keeps
// AFTERGLOW in step with it. This lives outside React, so no view mounting or
// unmounting can affect it.
import { emitTo, listen, native } from "../services/native";
import { useApp } from "../store/appStore";
import { useNowPlaying, type NowPlaying } from "../store/nowPlaying";
import { loadModule, runtimeFor } from "../modules/host";
import { modules } from "../modules/registry";

export interface Focus {
  moduleId: string;
  nowPlaying: NowPlaying;
}

/** Prefers whatever is playing, then the open module, then anything loaded. */
export function focusSource(): Focus | null {
  const { byModule } = useNowPlaying.getState();
  const active = useApp.getState().activeModule;
  const entries = Object.entries(byModule).filter((e): e is [string, NowPlaying] => !!e[1]);
  const current = entries.find(([id]) => id === active);
  const pick = (current?.[1].isPlaying ? current : entries.find(([, np]) => np.isPlaying)) ?? current ?? entries[0];
  return pick ? { moduleId: pick[0], nowPlaying: pick[1] } : null;
}

export type AfterglowCommand =
  | { action: "toggle" | "next" | "previous" }
  | { action: "seek"; seconds: number }
  | { action: "volume"; percent: number };

export type AfterglowRequest = { moduleId: string; command: AfterglowCommand };

function runCommand({ moduleId, command }: AfterglowRequest) {
  const transport = runtimeFor(moduleId)?.transport;
  if (!transport) return;
  switch (command.action) {
    case "toggle":
      return transport.toggle();
    case "next":
      return transport.next();
    case "previous":
      return transport.previous();
    case "seek":
      return transport.seek(command.seconds);
    case "volume":
      return transport.setVolume(command.percent);
  }
}

let lastSent = "";

function publishToAfterglow(force = false) {
  if (!force && !useApp.getState().afterglowOpen) return;
  const focus = focusSource();
  const payload = JSON.stringify(focus);
  if (!force && payload === lastSent) return;
  lastSent = payload;
  void emitTo("afterglow", "afterglow://now-playing", focus);
}

/** Starts the bridge. Costs nothing while AFTERGLOW is closed. */
export async function startMediaSession() {
  useNowPlaying.subscribe(() => publishToAfterglow());
  useApp.subscribe((state, previous) => {
    if (state.activeModule !== previous.activeModule || state.afterglowOpen !== previous.afterglowOpen) {
      publishToAfterglow(state.afterglowOpen && !previous.afterglowOpen);
    }
  });
  await listen<AfterglowRequest>("afterglow://command", (e) => runCommand(e.payload));
  // The overlay asks for the current state as soon as it loads.
  await listen("afterglow://hello", () => publishToAfterglow(true));
}

/** Opens AFTERGLOW. Music is loaded first so that account playback can be shown. */
export async function enterAfterglow() {
  if (!focusSource()) await loadModule(modules[0].id).catch(() => {});
  await native.afterglowOpen();
}
