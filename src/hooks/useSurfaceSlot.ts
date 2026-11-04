import { useLayoutEffect, useRef } from "react";
import { hideSurface, showSurface } from "../services/surfaces";
import type { MediaKind } from "../types";

function boundsOf(element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/** Keeps a native player webview lined up with this element. */
export function useSurfaceSlot<T extends HTMLElement>(kind: MediaKind, active = true) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void showSurface(kind, boundsOf(element)));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    observer.observe(document.documentElement);
    void showSurface(kind, boundsOf(element));
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      void hideSurface(kind);
    };
  }, [kind, active]);
  return ref;
}
