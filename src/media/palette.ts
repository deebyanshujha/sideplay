// Picks the main colours of an artwork image. The artwork hosts send CORS headers,
// so the image can be read on a canvas without help from the native side.

export type Rgb = [number, number, number];

const cache = new Map<string, Promise<Rgb[]>>();

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h * 60, s, l];
}

/** Lifts a colour to a usable glow: dark or grey artwork would give muddy light. */
export function vivid(rgb: Rgb): Rgb {
  const [h, s, l] = toHsl(rgb);
  const sat = Math.max(s, 0.55);
  const light = Math.min(Math.max(l, 0.52), 0.68);
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = light - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Rotates hue, for a complementary second colour from one picked colour. */
export function shiftHue(rgb: Rgb, degrees: number): Rgb {
  const [h, s, l] = toHsl(rgb);
  const nh = (h + degrees + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((nh / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = nh < 60 ? [c, x, 0] : nh < 120 ? [x, c, 0] : nh < 180 ? [0, c, x] : nh < 240 ? [0, x, c] : nh < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * Up to three colours, most prominent first, weighted towards saturated pixels so
 * an album's accent wins over its large dark areas. Rejects on any load failure.
 */
export function extractPalette(url: string): Promise<Rgb[]> {
  const cached = cache.get(url);
  if (cached) return cached;
  const promise = new Promise<Rgb[]>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onerror = () => reject(new Error("artwork failed to load"));
    img.onload = () => {
      const size = 32;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return reject(new Error("no canvas"));
      ctx.drawImage(img, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);
      // 12 hue buckets, plus one for near-greys.
      const buckets = Array.from({ length: 13 }, () => ({ weight: 0, r: 0, g: 0, b: 0 }));
      for (let i = 0; i < data.length; i += 4) {
        const rgb: Rgb = [data[i], data[i + 1], data[i + 2]];
        const [h, s, l] = toHsl(rgb);
        if (l < 0.08 || l > 0.95) continue;
        const index = s < 0.15 ? 12 : Math.floor(h / 30) % 12;
        const weight = s < 0.15 ? 0.2 : 0.4 + s;
        const bucket = buckets[index];
        bucket.weight += weight;
        bucket.r += rgb[0] * weight;
        bucket.g += rgb[1] * weight;
        bucket.b += rgb[2] * weight;
      }
      const colours = buckets
        .filter((b) => b.weight > 0)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 3)
        .map((b) => [Math.round(b.r / b.weight), Math.round(b.g / b.weight), Math.round(b.b / b.weight)] as Rgb);
      colours.length ? resolve(colours) : reject(new Error("no colour"));
    };
    img.src = url;
  });
  cache.set(url, promise);
  promise.catch(() => cache.delete(url));
  return promise;
}
