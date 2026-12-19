import { createContext, useEffect } from "react";

export const RevokeAccess = createContext<() => void>(() => {});
export const REVALIDATE_MS = 60_000;

export async function boundedRead<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("NOT_AVAILABLE")), 10_000);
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
