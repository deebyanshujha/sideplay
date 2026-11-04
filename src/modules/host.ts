import { create } from "zustand";
import { useApp } from "../store/appStore";
import type { ModuleRuntime } from "./contract";
import { moduleById } from "./registry";

/** How long a suspended module with no session keeps its code warm. */
const DISPOSE_AFTER_MS = 60_000;

export type ModuleStatus = "idle" | "loading" | "ready" | "failed";

interface HostState {
  status: Record<string, ModuleStatus | undefined>;
  runtimes: Record<string, ModuleRuntime | undefined>;
}

export const useModuleHost = create<HostState>(() => ({ status: {}, runtimes: {} }));

const disposeTimers = new Map<string, ReturnType<typeof setTimeout>>();
const initialized = new Set<string>();

function setStatus(id: string, status: ModuleStatus) {
  useModuleHost.setState((s) => ({ status: { ...s.status, [id]: status } }));
}

export async function loadModule(id: string): Promise<ModuleRuntime> {
  const existing = useModuleHost.getState().runtimes[id];
  if (existing) return existing;
  const definition = moduleById(id);
  if (!definition) throw new Error(`Unknown module: ${id}`);
  setStatus(id, "loading");
  const runtime = await definition.load();
  if (!initialized.has(id)) {
    await runtime.initialize();
    initialized.add(id);
  }
  useModuleHost.setState((s) => ({ runtimes: { ...s.runtimes, [id]: runtime } }));
  setStatus(id, "ready");
  return runtime;
}

/**
 * V1 disposed a module after a minute of silence, which destroyed a paused video.
 * Now only a module with no media at all is disposed.
 */
function scheduleDispose(id: string, runtime: ModuleRuntime) {
  clearTimeout(disposeTimers.get(id));
  disposeTimers.set(
    id,
    setTimeout(() => {
      if (useApp.getState().activeModule === id) return;
      if (runtime.hasSession()) return;
      void runtime.dispose();
    }, DISPOSE_AFTER_MS),
  );
}

export async function activateModule(id: string) {
  const app = useApp.getState();
  const previousId = app.activeModule;
  if (previousId === id) {
    app.setSettingsOpen(false);
    return;
  }
  app.setActiveModule(id);
  app.updatePrefs({ lastModule: id });
  clearTimeout(disposeTimers.get(id));

  if (previousId) {
    const previous = useModuleHost.getState().runtimes[previousId];
    if (previous) {
      await previous.suspend();
      scheduleDispose(previousId, previous);
    }
  }
  try {
    const runtime = await loadModule(id);
    // The user may have moved on while this loaded.
    if (useApp.getState().activeModule === id) await runtime.activate();
  } catch (e) {
    console.error(`module ${id} failed to load`, e);
    setStatus(id, "failed");
  }
}

export const runtimeFor = (id: string | null): ModuleRuntime | undefined =>
  id ? useModuleHost.getState().runtimes[id] : undefined;

export const activeRuntime = (): ModuleRuntime | undefined => runtimeFor(useApp.getState().activeModule);
