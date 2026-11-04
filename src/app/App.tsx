import { lazy, Suspense, useEffect } from "react";
import { Button, Notice } from "../design/ui";
import DockHandle from "../features/dock/DockHandle";
import { activateModule, useModuleHost } from "../modules/host";
import { useApp } from "../store/appStore";
import TitleBar from "./TitleBar";

const MiniPlayer = lazy(() => import("../features/mini-player/MiniPlayer"));
const SettingsView = lazy(() => import("../features/settings/SettingsView"));

const Waiting = () => <div className="m-auto h-px w-16 bg-gradient-to-r from-transparent via-violet to-transparent opacity-60" role="status" aria-label="Loading" />;

function ModuleArea() {
  const active = useApp((s) => s.activeModule);
  const status = useModuleHost((s) => (active ? s.status[active] : undefined));
  const runtime = useModuleHost((s) => (active ? s.runtimes[active] : undefined));

  if (status === "failed" && active) {
    return (
      <Notice
        action={
          <Button
            onClick={() => {
              useApp.setState({ activeModule: null });
              void activateModule(active);
            }}
          >
            Retry
          </Button>
        }
      >
        This section couldn't be loaded. The rest of SIDEPLAY is unaffected.
      </Notice>
    );
  }
  if (!runtime) return <Waiting />;
  // Keyed so a section switch gets its entrance; the media sessions live outside.
  return (
    <div key={active} className="enter flex min-h-0 flex-1 flex-col">
      <runtime.View />
    </div>
  );
}

function Shell() {
  const settingsOpen = useApp((s) => s.settingsOpen);
  const fullscreen = useApp((s) => s.window.fullscreen);
  return (
    <div className="ambient flex h-full flex-col">
      {!fullscreen && <TitleBar />}
      <main className={`flex min-h-0 flex-1 flex-col ${fullscreen ? "" : "px-4 pb-4"}`}>
        <Suspense fallback={<Waiting />}>
          {/* Views unmount under settings, which hides their native players without
              stopping them: webviews can't be drawn over from here. */}
          {settingsOpen && !fullscreen ? <SettingsView /> : <ModuleArea />}
        </Suspense>
      </main>
    </div>
  );
}

function Toast() {
  const toast = useApp((s) => s.toast);
  if (!toast) return null;
  return (
    <div role="status" className="glass enter fixed inset-x-4 bottom-4 rounded-2xl bg-[#15151d]/90 px-4 py-2.5 text-xs">
      {toast}
    </div>
  );
}

export default function App() {
  const layout = useApp((s) => s.window.layout);
  const dockExpanded = useApp((s) => s.window.dockExpanded);
  const reducedMotion = useApp((s) => s.prefs.reducedMotion);
  const appearance = useApp((s) => s.prefs.appearance);

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = String(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    document.documentElement.dataset.appearance = appearance;
  }, [appearance]);

  if (layout === "docked" && !dockExpanded) return <DockHandle />;
  return (
    <>
      {layout === "mini" ? (
        <Suspense fallback={<Waiting />}>
          <MiniPlayer />
        </Suspense>
      ) : (
        <Shell />
      )}
      <Toast />
    </>
  );
}
