import "./knowledge/pdfLoader";
import { invoke, view } from "@forge/bridge";
import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SurfaceIntent, SurfaceState } from "../src/surface-contract";
import { createQueryScope } from "./components/queries";
import { App } from "./shell/App";

function Root() {
  const [state, setState] = useState<SurfaceState>({ status: "loading" });
  const [canGoBack, setCanGoBack] = useState(false);
  const [scope] = useState(createQueryScope);
  const generation = useRef(0);

  const load = useCallback(async (intent: SurfaceIntent = {}) => {
    const ticket = ++generation.current;
    const client = scope.reset();
    setState({ status: "loading" });
    setCanGoBack(Object.keys(intent).length > 0);
    try {
      const result = await client.fetchQuery({
        queryKey: ["surface"],
        queryFn: () => invoke<SurfaceState>("resolveSurface", intent),
      });
      if (ticket === generation.current) setState("body" in result ? result.body : result);
    } catch {
      if (ticket === generation.current) setState({ status: "unavailable" });
    }
  }, [scope]);

  useEffect(() => {
    void view.theme.enable().catch(() => undefined);
    // Recheck the server identity after a tab switch or a restored browser page.
    const hide = () => {
      generation.current++;
      scope.reset();
      setState({ status: "loading" });
    };
    const refresh = () => document.hidden ? hide() : void load();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    refresh();
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      generation.current++;
      scope.current.clear();
    };
  }, [load, scope]);

  return (
    <QueryClientProvider client={scope.current}>
      <App key={generation.current} state={state} canGoBack={canGoBack} onRetry={() => void load()}
        onLookup={issueKey => void load({ issueKey })}
        onSettings={() => void load({ settings: true })} />
    </QueryClientProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
