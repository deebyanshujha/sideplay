import { Heart } from "lucide-react";
import { IconButton } from "../../design/ui";
import { account, useAccount } from "./store";

export default function LikeButton({ uri, title }: { uri: string | null; title: string }) {
  const liked = useAccount((s) => uri != null && !!s.likedByUri[uri]);
  const saving = useAccount((s) => uri != null && !!s.savingLikes[uri]);
  if (!uri?.startsWith("spotify:track:")) return null;

  return (
    <IconButton
      icon={Heart}
      label={liked ? `Remove ${title} from LIKED` : `Like ${title}`}
      aria-pressed={liked}
      aria-busy={saving}
      disabled={saving}
      filled={liked}
      className="music-like"
      onClick={() => void account.toggleLiked(uri)}
    />
  );
}
