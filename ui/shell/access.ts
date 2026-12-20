import { createContext, useEffect } from "react";

export const RevokeAccess = createContext<() => void>(() => {});
export const REVALIDATE_MS = 60_000;

/** A read that got no answer in time rejects with TIMED_OUT, so callers can tell it from a refusal. */
export async function boundedRead<T>(read: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("TIMED_OUT")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// Only replay reads. Coalesce overlapping focus and timer events.
export function useVisibleRead(read: () => Promise<void>, enabled = true, maxInterval = REVALIDATE_MS) {
  useEffect(() => {
    if (!enabled) return;
    let pending = false;
    let queued = false;
    let active = true;
    const check = () => {
      if (!active || document.hidden) return;
      // An access change can arrive after the in-flight snapshot was taken.
      if (pending) { queued = true; return; }
      pending = true;
      void read().finally(() => {
        pending = false;
        if (queued) {
          queued = false;
          check();
        }
      });
    };
    // Stagger page and identity checks across tabs. Never exceed the declared interval.
    const interval = Math.floor(maxInterval * (0.8 + Math.random() * 0.2));
    const timer = setInterval(check, interval);
    window.addEventListener("focus", check);
    window.addEventListener("docket:recheck", check);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("docket:recheck", check);
    };
  }, [read, enabled, maxInterval]);
}
