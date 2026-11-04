import { native } from "../../services/native";
import { useApp } from "../../store/appStore";
import { useNowPlaying } from "../../store/nowPlaying";

/**
 * The collapsed dock: a slim glass capsule that says what's playing at a glance.
 * The artwork, a live equalizer while something plays, and a grip to drag it to any
 * edge of any monitor.
 */
export default function DockHandle() {
  const edge = useApp((s) => s.window.dockEdge);
  const hover = useApp((s) => s.prefs.dockExpandOnHover);
  const playing = useNowPlaying((s) => Object.values(s.byModule).find((np) => np?.isPlaying) ?? Object.values(s.byModule).find(Boolean));
  const vertical = edge === "left" || edge === "right";
  const live = !!playing?.isPlaying;

  return (
    <div className={`glass flex h-full w-full items-center rounded-full p-[3px] ${vertical ? "flex-col" : "flex-row"}`}>
      <button
        type="button"
        aria-label="Open SIDEPLAY"
        title={playing ? `${playing.title} · open SIDEPLAY` : "Open SIDEPLAY"}
        onClick={() => void native.dockExpand()}
        onMouseEnter={hover ? () => void native.dockExpand() : undefined}
        className={`group flex flex-1 items-center gap-2 ${vertical ? "w-full flex-col pt-[1px]" : "h-full pl-[1px]"}`}
      >
        <span className="relative h-4 w-4 shrink-0 overflow-hidden rounded-full bg-white/10 ring-1 ring-white/15">
          {playing?.artwork && <img src={playing.artwork} alt="" className="h-full w-full object-cover" />}
        </span>
        <span aria-hidden className={`flex items-end gap-[2px] ${vertical ? "h-3" : "h-3"}`}>
          {[0, 1, 2].map((i) => (
            <i
              key={i}
              className={`w-[2px] rounded-full bg-gradient-to-t from-violet to-ice ${live ? "dock-eq" : "h-[3px] opacity-50 group-hover:opacity-90"}`}
              style={{ animationDelay: `${i * -240}ms` }}
            />
          ))}
        </span>
      </button>
      <div data-tauri-drag-region title="Drag to move" className={`grid shrink-0 place-items-center ${vertical ? "h-6 w-full" : "h-full w-6"}`}>
        <span className={`pointer-events-none grid gap-[3px] ${vertical ? "grid-cols-2" : "grid-cols-3"}`}>
          {Array.from({ length: 6 }, (_, i) => (
            <i key={i} className="h-[2px] w-[2px] rounded-full bg-white/30" />
          ))}
        </span>
      </div>
    </div>
  );
}
