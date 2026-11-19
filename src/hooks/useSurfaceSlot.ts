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
    // Scrolling moves the slot without resizing anything; the native view must follow.
    // Capture catches scrolls of any container, since scroll events don't bubble.
    window.addEventListener("scroll", sync, { capture: true, passive: true });
    void showSurface(kind, boundsOf(element));
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", sync, { capture: true });
      void hideSurface(kind);
    };
  }, [kind, active]);
  return ref;
}
