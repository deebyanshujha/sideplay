import { useEffect, useState } from "react";
import { useApp } from "../store/appStore";

/** Re-renders once a second, only while `running` and the window is on screen. */
export function useTicker(running: boolean): number {
  const visible = useApp((s) => s.window.visible);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || !visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, visible]);
  return now;
}
