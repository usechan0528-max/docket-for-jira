import { QueryClient } from "@tanstack/react-query";

function newClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

// A scope never reuses a previous client's observers or cached aggregates.
export function createQueryScope() {
  let current = newClient();
  return {
    get current() { return current; },
    reset() {
      current.clear();
      current = newClient();
      return current;
    },
  };
}
