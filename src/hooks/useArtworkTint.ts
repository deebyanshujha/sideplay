import { useEffect } from "react";
import { extractPalette, vivid } from "../media/palette";

/** Tints the app's ambient background with the current artwork's main colour. */
export function useArtworkTint(artwork: string | null | undefined) {
  useEffect(() => {
    if (!artwork) return;
    let cancelled = false;
    extractPalette(artwork).then(
      ([first]) => {
        if (!cancelled) document.documentElement.style.setProperty("--tint", vivid(first).join(" "));
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [artwork]);
}
