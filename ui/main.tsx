import { invoke, view } from "@forge/bridge";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SurfaceIntent, SurfaceState } from "../src/surface-contract";
import { App } from "./shell/App";

function Root() {
  const [state, setState] = useState<SurfaceState>({ status: "loading" });
  const [canGoBack, setCanGoBack] = useState(false);
  const generation = useRef(0);

  async function load(intent: SurfaceIntent = {}) {
    const ticket = ++generation.current;
    setState({ status: "loading" });
    setCanGoBack(Object.keys(intent).length > 0);
    try {
      const result = await invoke<SurfaceState>("resolveSurface", intent);
      if (ticket === generation.current) setState("body" in result ? result.body : result);
    } catch {
      if (ticket === generation.current) setState({ status: "unavailable" });
    }
  }

  useEffect(() => {
    void view.theme.enable().catch(() => undefined);
    void load();
    return () => { generation.current++; };
  }, []);

  return <App state={state} canGoBack={canGoBack} onRetry={() => void load()}
    onLookup={issueKey => void load({ issueKey })}
    onSettings={() => void load({ settings: true })} />;
}

createRoot(document.getElementById("root")!).render(<Root />);
