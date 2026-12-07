import { lazy } from "react";
import type { ModuleRuntime } from "../../modules/contract";
import { native } from "../../services/native";
import { useApp } from "../../store/appStore";
import { account, embedActions, setPollingWanted, startListening, useAccount, useEmbed } from "./store";

const View = lazy(() => import("./MusicView"));
const mode = () => useApp.getState().prefs.spotifyMode;
const embedPlaying = () => ["playing", "buffering"].includes(useEmbed.getState().state);

export const musicModule: ModuleRuntime = {
  async initialize() {
    await startListening();
    const boot = await native.bootstrap();
    useAccount.setState({ status: boot.spotify, clientId: boot.spotifyClientId });
  },
  async activate() {
    setPollingWanted(true);
  },
  async suspend() {
    setPollingWanted(false);
  },
  async dispose() {
    setPollingWanted(false);
    await embedActions.close();
  },
  // Account playback runs on another device and isn't a session held here.
  hasSession: () => useEmbed.getState().url != null,
  isPlaying: () => (mode() === "embed" ? embedPlaying() : !!useAccount.getState().playback?.isPlaying),
  miniSurface: () => (mode() === "embed" && useEmbed.getState().url ? { variant: "embed", kind: "spotify" } : { variant: "strip" }),
  transport: {
    toggle: () => (mode() === "embed" ? embedActions.toggle() : account.togglePlay()),
    next: () => { if (mode() === "account") account.next(); },
    previous: () => { if (mode() === "account") account.previous(); },
    seek: (seconds) => (mode() === "embed" ? embedActions.seek(seconds) : account.seek(seconds)),
    setVolume: (percent) => {
      if (mode() === "account") account.setVolume(percent);
    },
  },
  View,
};
