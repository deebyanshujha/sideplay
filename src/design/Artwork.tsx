import { Music2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/**
 * Artwork that crossfades when the image changes: the old image stays until the new
 * one has loaded, then fades out above it. There's never a blank frame between them.
 */
export function Artwork({ src, className = "", rounded = "rounded-2xl", alt = "" }: { src: string | null; className?: string; rounded?: string; alt?: string }) {
  const [layers, setLayers] = useState<{ src: string; key: number }[]>(() => (src ? [{ src, key: 0 }] : []));
  const key = useRef(1);

  useEffect(() => {
    if (!src) {
      setLayers([]);
      return;
    }
    if (layers.at(-1)?.src === src) return;
    const img = new Image();
    img.src = src;
    let cancelled = false;
    img.decode().then(
      () => !cancelled && setLayers((current) => [...current.slice(-1), { src, key: key.current++ }]),
      () => !cancelled && setLayers([{ src, key: key.current++ }]),
    );
    return () => {
      cancelled = true;
    };
    // `layers` is read only to skip a reload of the same image.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  return (
    <div className={`relative overflow-hidden bg-raised ${rounded} ${className}`}>
      {layers.length === 0 && (
        <div className="absolute inset-0 grid place-items-center text-faint">
          <Music2 size={22} strokeWidth={1.5} />
        </div>
      )}
      {layers.map((layer, i) => (
        <img
          key={layer.key}
          src={layer.src}
          alt={i === layers.length - 1 ? alt : ""}
          draggable={false}
          onAnimationEnd={() => i === layers.length - 1 && setLayers((current) => current.slice(-1))}
          className={`absolute inset-0 h-full w-full object-cover ${i === layers.length - 1 && layers.length > 1 ? "fade" : ""}`}
        />
      ))}
    </div>
  );
}
