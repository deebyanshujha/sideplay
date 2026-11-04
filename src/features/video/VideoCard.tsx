import { ListPlus, Play } from "lucide-react";
import { memo } from "react";
import { formatTime } from "../../design/ui";
import type { VideoItem } from "../../types";
import { videoActions } from "./store";

export const VideoCard = memo(function VideoCard({ item, queued }: { item: VideoItem; queued?: boolean }) {
  return (
    <div className="group enter min-w-0">
      <button
        type="button"
        onClick={() => void videoActions.play(item)}
        aria-label={`Play ${item.title}`}
        className="relative block aspect-video w-full overflow-hidden rounded-xl bg-raised ring-1 ring-white/4"
      >
        {item.thumbnail && (
          <img src={item.thumbnail} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover transition duration-500 ease-out group-hover:scale-[1.03]" />
        )}
        <span className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
        <span className="absolute top-1/2 left-1/2 grid h-9 w-9 -translate-x-1/2 -translate-y-1/2 scale-90 place-items-center rounded-full bg-white/90 text-bg opacity-0 transition duration-300 group-hover:scale-100 group-hover:opacity-100">
          <Play size={14} fill="currentColor" />
        </span>
        {item.durationSeconds != null && (
          <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/70 px-1.5 py-px text-[10.5px] font-medium tabular-nums">{formatTime(item.durationSeconds)}</span>
        )}
      </button>
      <div className="mt-2 flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[12.5px] leading-snug font-medium">{item.title || "YouTube video"}</p>
          <p className="mt-0.5 truncate text-[11.5px] text-muted">{item.channel}</p>
        </div>
        {!queued && (
          <button
            type="button"
            aria-label={`Add ${item.title} to queue`}
            title="Add to queue"
            onClick={() => videoActions.enqueue(item)}
            className="-mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full text-faint opacity-0 transition group-hover:opacity-100 hover:bg-white/5 hover:text-fg focus-visible:opacity-100"
          >
            <ListPlus size={14} />
          </button>
        )}
      </div>
    </div>
  );
});
