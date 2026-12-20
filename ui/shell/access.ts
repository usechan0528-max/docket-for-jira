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
export function useVisibleRead(read: () => Promise<void>, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    let pending = false;
    const check = () => {
      if (document.hidden || pending) return;
      pending = true;
      void read().finally(() => { pending = false; });
    };
    const timer = setInterval(check, REVALIDATE_MS);
    window.addEventListener("focus", check);
    window.addEventListener("docket:recheck", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("docket:recheck", check);
    };
  }, [read, enabled]);
}
