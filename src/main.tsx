import { getCurrentWindow } from "@tauri-apps/api/window";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { startMediaSession } from "./media/session";
import { activateModule } from "./modules/host";
import { modules } from "./modules/registry";
import { events, native } from "./services/native";
import { useApp } from "./store/appStore";
import "./styles/index.css";

const App = lazy(() => import("./app/App"));
const AfterglowApp = lazy(() => import("./features/afterglow/AfterglowApp"));

async function startShell() {
  const boot = await native.bootstrap();
  useApp.getState().init(boot);
  await events.windowState((state) => useApp.getState().setWindow(state));
  await events.afterglowState((open) => {
    useApp.setState({ afterglowOpen: open });
    // AFTERGLOW can change its own settings; pick them up when it closes.
    if (!open) void native.bootstrap().then((b) => useApp.setState({ prefs: b.prefs }));
  });
  await startMediaSession();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Suspense>
        <App />
      </Suspense>
    </StrictMode>,
  );

  // Only the last-used section loads at startup. Its player isn't created until
  // something is played, so idle stays cheap.
  const initial = modules.some((m) => m.id === boot.prefs.lastModule) ? boot.prefs.lastModule! : modules[0].id;
  void activateModule(initial);

  requestAnimationFrame(() => {
    requestAnimationFrame(() => void native.ready());
  });
}

// The same bundle serves the shell and the AFTERGLOW overlay window.
if (getCurrentWindow().label === "afterglow") {
  createRoot(document.getElementById("root")!).render(
    <Suspense>
      <AfterglowApp />
    </Suspense>,
  );
} else {
  void startShell();
}
