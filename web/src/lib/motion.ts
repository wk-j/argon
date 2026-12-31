import { useLayoutEffect, useRef, useState } from "react";

export const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** The time each second. It stands still when the page does. */
export function useClock(running: boolean, pausedAt?: number) {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return pausedAt ?? now;
}

/**
 * Moves an element as if it had begun to at since, and evenly after that: the browser does it, without drawing again.
 * It stands where it was at a time when one is given.
 */
export function useRun<E extends Element>(keyframes: () => Keyframe[], length: number, since: number, stood: number | undefined, deps: unknown[]) {
  const ref = useRef<E>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const run = ref.current.animate(keyframes(), { duration: length, fill: "both" });
    if (stood === undefined) run.startTime = since - (Date.now() - performance.now());
    else {
      run.pause();
      run.currentTime = Math.min(length, Math.max(0, stood - since));
    }
    return () => run.cancel();
  }, [length, since, stood, ...deps]);
  return ref;
}

/** Lets an element slide to its new height. */
export function useSlide<E extends HTMLElement>(y: number) {
  const ref = useRef<E>(null);
  const was = useRef(y);
  useLayoutEffect(() => {
    const from = was.current - y;
    was.current = y;
    // Added to one that is under way, so that it goes on from where it is.
    if (from && !calm.matches) ref.current?.animate({ transform: [`translateY(${from}px)`, "translateY(0)"] }, { duration: 420, easing: "cubic-bezier(0.3, 0, 0.2, 1)", composite: "add" });
  }, [y]);
  return ref;
}
