import { create } from "zustand";
import { asAppError, native } from "../services/native";
import type { Bootstrap, Preferences, PrefsPatch, ShortcutStatus, WindowState } from "../types";

interface AppState {
  version: string;
  window: WindowState;
  prefs: Preferences;
  shortcut: ShortcutStatus;
  youtubeApiKey: boolean;
  afterglowOpen: boolean;
  activeModule: string | null;
  settingsOpen: boolean;
  toast: string | null;
  init: (boot: Bootstrap) => void;
  setWindow: (window: WindowState) => void;
  updatePrefs: (patch: PrefsPatch) => void;
  setShortcut: (shortcut: ShortcutStatus) => void;
  setActiveModule: (id: string) => void;
  setSettingsOpen: (open: boolean) => void;
  showToast: (message: string) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Applies a patch the same way the native side does: `afterglow` merges by field. */
export function applyPatch(prefs: Preferences, patch: PrefsPatch): Preferences {
  const { afterglow, ...rest } = patch;
  return { ...prefs, ...rest, afterglow: afterglow ? { ...prefs.afterglow, ...afterglow } : prefs.afterglow };
}

export const useApp = create<AppState>((set, get) => ({
  version: "",
  window: {
    layout: "floating",
    visible: true,
    alwaysOnTop: true,
    miniVariant: "strip",
    dockEdge: "right",
    dockExpanded: false,
    dockPinned: false,
    fullscreen: false,
  },
  prefs: undefined as unknown as Preferences,
  shortcut: { accelerator: "", registered: false, error: null },
  youtubeApiKey: false,
  afterglowOpen: false,
  activeModule: null,
  settingsOpen: false,
  toast: null,

  init: (boot) =>
    set({
      version: boot.version,
      window: boot.window,
      prefs: boot.prefs,
      shortcut: boot.shortcut,
      youtubeApiKey: boot.youtubeApiKey,
      afterglowOpen: boot.afterglowOpen,
    }),
  setWindow: (window) => set({ window }),
  updatePrefs: (patch) => {
    const previous = get().prefs;
    set({ prefs: applyPatch(previous, patch) });
    native.updatePrefs(patch).then(
      // The native side clamps values, so its answer is the truth.
      (prefs) => set({ prefs }),
      (e) => {
        set({ prefs: previous });
        get().showToast(asAppError(e).message);
      },
    );
  },
  setShortcut: (shortcut) => set({ shortcut }),
  setActiveModule: (activeModule) => set({ activeModule, settingsOpen: false }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  showToast: (toast) => {
    clearTimeout(toastTimer);
    set({ toast });
    toastTimer = setTimeout(() => set({ toast: null }), 5000);
  },
}));
