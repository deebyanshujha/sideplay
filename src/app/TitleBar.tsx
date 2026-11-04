import { Ellipsis, Minimize2, Minus, PanelRightClose, Pin, Settings, Sparkles, Unplug, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconButton } from "../design/ui";
import { enterAfterglow } from "../media/session";
import { activateModule, activeRuntime } from "../modules/host";
import { modules } from "../modules/registry";
import { native } from "../services/native";
import { useApp } from "../store/appStore";

function goMini() {
  void native.setLayout("mini", activeRuntime()?.miniSurface().variant ?? "strip");
}

export function Wordmark() {
  return (
    <span className="flex items-center gap-2" data-tauri-drag-region>
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[15px] w-[15px] shrink-0">
        <defs>
          <linearGradient id="mark" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--violet)" />
            <stop offset="1" stopColor="var(--ice)" />
          </linearGradient>
        </defs>
        <path fill="url(#mark)" d="M4 3.5v17L16 12zM18 5.2a1.8 1.8 0 0 1 3.6 0v13.6a1.8 1.8 0 0 1-3.6 0z" />
      </svg>
      <span data-tauri-drag-region className="hidden text-[11px] font-bold tracking-[0.22em] min-[640px]:inline">
        SIDEPLAY
      </span>
    </span>
  );
}

/** Music and Video as one glass pill, the current one lifted. */
function Sections() {
  const active = useApp((s) => s.activeModule);
  const settingsOpen = useApp((s) => s.settingsOpen);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  return (
    <nav aria-label="Sections" className="glass flex rounded-full p-[3px]">
      {modules.map((module) => {
        const selected = active === module.id && !settingsOpen;
        return (
          <button
            key={module.id}
            type="button"
            aria-current={selected ? "page" : undefined}
            title={module.description}
            onClick={() => {
              setSettingsOpen(false);
              void activateModule(module.id);
            }}
            className={`h-[26px] rounded-full px-3 text-[12px] font-medium transition-all duration-200 ease-out-soft ${
              selected ? "bg-white/14 text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.2),0_2px_8px_-2px_rgb(0_0_0/0.5)]" : "text-muted hover:text-fg"
            }`}
          >
            {module.name}
          </button>
        );
      })}
    </nav>
  );
}

/**
 * Only what's used constantly stays in view; the rest waits behind More. It opens
 * inline rather than as a dropdown, because players are native views drawn above
 * the page and would cover a menu.
 */
export default function TitleBar() {
  const settingsOpen = useApp((s) => s.settingsOpen);
  const setSettingsOpen = useApp((s) => s.setSettingsOpen);
  const layout = useApp((s) => s.window.layout);
  const alwaysOnTop = useApp((s) => s.window.alwaysOnTop);
  const dockPinned = useApp((s) => s.window.dockPinned);
  const docked = layout === "docked";
  const [more, setMore] = useState(false);
  const idle = useRef<ReturnType<typeof setTimeout>>(undefined);

  // More tucks itself away once the pointer has left it for a moment.
  useEffect(() => () => clearTimeout(idle.current), []);
  const linger = () => clearTimeout(idle.current);
  const leave = () => {
    clearTimeout(idle.current);
    idle.current = setTimeout(() => setMore(false), 2500);
  };
  const then = (action: () => void) => () => {
    action();
    setMore(false);
  };

  return (
    <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-3 pr-2.5 pl-4">
      <Wordmark />
      <Sections />
      <div data-tauri-drag-region className="h-full flex-1" />
      <div className="flex items-center gap-0.5" onMouseEnter={linger} onMouseLeave={leave}>
        {more && (
          <div className="glass enter mr-1 flex items-center rounded-full px-0.5">
            {docked ? (
              <>
                <IconButton icon={Pin} label={dockPinned ? "Let the dock collapse" : "Keep the dock open"} active={dockPinned} onClick={() => void native.dockSetPinned(!dockPinned)} />
                <IconButton icon={Unplug} label="Undock" onClick={then(() => void native.undock())} />
              </>
            ) : (
              <>
                <IconButton icon={Pin} label={alwaysOnTop ? "Stop staying on top" : "Stay on top"} active={alwaysOnTop} onClick={() => void native.setAlwaysOnTop(!alwaysOnTop)} />
                <IconButton icon={PanelRightClose} label="Dock to nearest edge" onClick={then(() => void native.dock())} />
              </>
            )}
            <IconButton icon={Settings} label="Settings" active={settingsOpen} onClick={then(() => setSettingsOpen(!settingsOpen))} />
          </div>
        )}
        {/* While More is open it takes these two places, so nothing is pushed off a narrow window. */}
        {!more && (
          <>
            <button
              type="button"
              aria-label="AFTERGLOW"
              title="AFTERGLOW: let the music take over"
              onClick={() => void enterAfterglow()}
              className="group grid h-7 w-7 place-items-center rounded-full transition hover:bg-white/8"
            >
              <Sparkles size={15} strokeWidth={1.9} className="text-violet drop-shadow-[0_0_6px_rgba(139,108,255,0.6)] transition group-hover:text-ice" />
            </button>
            {docked ? (
              <IconButton icon={PanelRightClose} label="Collapse to handle" onClick={() => void native.dockCollapse()} />
            ) : (
              <IconButton icon={Minimize2} label="Mini player" onClick={goMini} />
            )}
          </>
        )}
        <IconButton icon={Ellipsis} label="More" active={more || settingsOpen} onClick={() => setMore(!more)} />
        <span className="mx-1.5 h-4 w-px bg-white/10" />
        {!docked && <IconButton icon={Minus} label="Minimize" onClick={() => void native.minimize()} />}
        <IconButton icon={X} label="Hide (keeps playing)" onClick={() => void native.hide()} />
      </div>
    </header>
  );
}
