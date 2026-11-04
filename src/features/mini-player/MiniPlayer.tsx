import { Maximize2, Pause, Play, SkipBack, SkipForward, Sparkles, X } from "lucide-react";
import { Artwork } from "../../design/Artwork";
import { IconButton } from "../../design/ui";
import { useSurfaceSlot } from "../../hooks/useSurfaceSlot";
import { useTicker } from "../../hooks/useTicker";
import { enterAfterglow } from "../../media/session";
import { activeRuntime, useModuleHost } from "../../modules/host";
import { moduleById } from "../../modules/registry";
import { native } from "../../services/native";
import { useApp } from "../../store/appStore";
import { livePosition, useNowPlaying } from "../../store/nowPlaying";
import type { MediaKind } from "../../types";

function SurfaceFrame({ kind, className }: { kind: MediaKind; className: string }) {
  const ref = useSurfaceSlot<HTMLDivElement>(kind);
  return <div ref={ref} className={className} />;
}

function useActiveNowPlaying() {
  const active = useApp((s) => s.activeModule);
  return useNowPlaying((s) => (active ? s.byModule[active] : undefined));
}

function Controls() {
  const playing = useActiveNowPlaying();
  const active = useApp((s) => s.activeModule);
  useModuleHost((s) => (active ? s.runtimes[active] : undefined));
  const transport = activeRuntime()?.transport;
  return (
    <div className="flex items-center gap-0.5">
      <IconButton icon={SkipBack} label="Previous" size={14} disabled={!playing?.canPrevious} onClick={() => transport?.previous()} />
      <IconButton
        icon={playing?.isPlaying ? Pause : Play}
        label={playing?.isPlaying ? "Pause" : "Play"}
        tone="solid"
        filled
        size={12}
        className="h-8 w-8"
        disabled={!playing?.canToggle}
        onClick={() => transport?.toggle()}
      />
      <IconButton icon={SkipForward} label="Next" size={14} disabled={!playing?.canNext} onClick={() => transport?.next()} />
    </div>
  );
}

function WindowButtons() {
  return (
    <div className="flex items-center">
      <IconButton icon={Sparkles} label="AFTERGLOW" size={13} className="text-violet" onClick={() => void enterAfterglow()} />
      <IconButton icon={Maximize2} label="Expand" size={13} onClick={() => void native.setLayout("floating")} />
      <IconButton icon={X} label="Hide" size={14} onClick={() => void native.hide()} />
    </div>
  );
}

function Details() {
  const active = useApp((s) => s.activeModule);
  const playing = useActiveNowPlaying();
  return (
    <div data-tauri-drag-region className="min-w-0 flex-1">
      <p data-tauri-drag-region className="truncate text-[13px] font-medium">
        {playing?.title ?? "Nothing playing"}
      </p>
      <p data-tauri-drag-region className="truncate text-[11px] text-muted">
        {playing?.subtitle || (active ? moduleById(active)?.name : "SIDEPLAY")}
      </p>
    </div>
  );
}

/** A hairline of progress along the bottom edge. */
function ProgressLine() {
  const playing = useActiveNowPlaying();
  const now = useTicker(!!playing?.isPlaying);
  if (!playing || !playing.duration) return null;
  const fraction = Math.min(1, livePosition(playing, now) / playing.duration);
  return (
    <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/6">
      <div className="h-full bg-gradient-to-r from-violet to-ice transition-[width] duration-1000 ease-linear" style={{ width: `${fraction * 100}%` }} />
    </div>
  );
}

export default function MiniPlayer() {
  const variant = useApp((s) => s.window.miniVariant);
  const playing = useActiveNowPlaying();

  if (variant === "video") {
    // The video gets the whole width. YouTube's own player has play, pause and seek,
    // so the strip below only names what's playing and holds the window buttons.
    // YouTube requires the player to stay at 200x200 or larger.
    return (
      <div className="ambient relative flex h-full flex-col px-1.5 pt-1.5">
        <SurfaceFrame kind="youtube" className="aspect-video w-full shrink-0 overflow-hidden rounded-xl bg-black" />
        <div data-tauri-drag-region className="flex min-h-0 flex-1 items-center gap-2 pr-0 pl-2">
          <Details />
          <WindowButtons />
        </div>
        <ProgressLine />
      </div>
    );
  }

  if (variant === "embed") {
    return (
      <div className="ambient relative flex h-full flex-col">
        <div data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-2 pr-1.5 pl-3.5">
          <Details />
          <Controls />
          <WindowButtons />
        </div>
        <div className="min-h-0 flex-1 px-2 pb-2">
          <SurfaceFrame kind="spotify" className="h-full w-full overflow-hidden rounded-xl bg-surface" />
        </div>
      </div>
    );
  }

  return (
    <div data-tauri-drag-region className="ambient relative flex h-full items-center gap-3 p-2.5 pr-1.5">
      <Artwork src={playing?.artwork ?? null} rounded="rounded-xl" className="h-[72px] w-[72px] shrink-0" />
      <div data-tauri-drag-region className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Details />
        <Controls />
      </div>
      <div className="flex shrink-0 flex-col self-start">
        <WindowButtons />
      </div>
      <ProgressLine />
    </div>
  );
}
