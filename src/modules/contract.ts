import type { ComponentType } from "react";
import type { Transport } from "../store/nowPlaying";
import type { MediaKind, MiniVariant } from "../types";

/** A module's code and views, loaded only when the module is first opened. */
export interface ModuleRuntime {
  /** Runs once, before the first activation. */
  initialize(): Promise<void>;
  /** The module's view has become the current one. */
  activate(): Promise<void>;
  /** Another module was opened. Stop polling and timers, but leave playback alone. */
  suspend(): Promise<void>;
  /** Free everything. Only called when the module holds no media session. */
  dispose(): Promise<void>;
  /**
   * True while the module holds media the user loaded, playing or paused. Such a
   * module is never disposed, so its session survives any amount of switching.
   */
  hasSession(): boolean;
  isPlaying(): boolean;
  /** The surface the mini player must keep on screen, if any. */
  miniSurface(): { variant: MiniVariant; kind?: MediaKind };
  transport: Transport;
  View: ComponentType;
}

/**
 * What the shell knows about a service before loading it. To add a service, write
 * one of these with a `load` function and register it; the shell needs no changes.
 */
export interface ModuleDefinition {
  id: string;
  /** Shown in the navigation, in capitals. */
  name: string;
  description: string;
  load: () => Promise<ModuleRuntime>;
}
