import { lazy } from "react";
import type { ModuleRuntime } from "../../modules/contract";
import { useApp } from "../../store/appStore";
import { isVideoPlaying, startListening, useVideo, videoActions } from "./store";

const View = lazy(() => import("./VideoView"));

export const videoModule: ModuleRuntime = {
  async initialize() {
    await startListening();
    useVideo.setState({ volume: useApp.getState().prefs.youtubeVolume });
  },
  async activate() {},
  async suspend() {},
  async dispose() {
    await videoActions.close();
  },
  hasSession: () => useVideo.getState().currentUrl != null,
  isPlaying: isVideoPlaying,
  miniSurface: () => (useVideo.getState().currentUrl ? { variant: "video", kind: "youtube" } : { variant: "strip" }),
  transport: {
    toggle: videoActions.toggle,
    next: () => void videoActions.next(),
    previous: videoActions.previous,
    seek: videoActions.seek,
    setVolume: videoActions.setVolume,
  },
  View,
};
