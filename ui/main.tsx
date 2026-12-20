import ArrowLeftIcon from "@atlaskit/icon/core/arrow-left";
import { boundedRead, RevokeAccess, useVisibleRead } from "./shell/access";
import "./knowledge/pdfLoader";
import { events, invoke, view } from "@forge/bridge";
import { QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SurfaceIntent, SurfaceState } from "../src/surface-contract";
import { createQueryScope } from "./components/queries";
import { App } from "./shell/App";

async function readSurface(intent: SurfaceIntent) {
  const [raw, context] = await boundedRead(Promise.all([
    invoke<SurfaceState>("resolveSurface", intent), view.getContext()
  ]));
  const state = "body" in raw ? raw.body : raw;
  const identity = JSON.stringify([context?.accountId, context?.cloudId, context?.moduleKey,
    context?.extension?.project?.id, context?.extension?.issue?.id]);
  return { state, identity };
}

function Root() {
  const [state, setState] = useState<SurfaceState>({ status: "loading" });
  const [canGoBack, setCanGoBack] = useState(false);
  const [returnToWorkspace, setReturnToWorkspace] = useState(false);
  const [scope] = useState(createQueryScope);
  const generation = useRef(0);

  const current = useRef<{ intent: SurfaceIntent; identity: string; personal: boolean } | null>(null);
  const revoke = useCallback(() => {
    generation.current++;
    setReturnToWorkspace(current.current?.personal === true);
    current.current = null;
    scope.reset();
    setCanGoBack(false);
    setState({ status: "unavailable" });
  }, [scope]);

  const verify = useCallback(async () => {
    const previous = current.current;
    if (!previous || state.status !== "ready") return;
    const ticket = generation.current;
    try {
      const next = await readSurface(previous.intent);
      if (ticket !== generation.current) return;
      const value = next.state;
      if (next.identity !== previous.identity || value.status !== "ready" ||
          value.surface !== state.surface || value.projectKey !== state.projectKey ||
          value.issueKey !== state.issueKey || value.canManage !== state.canManage) revoke();
    } catch {
      if (ticket === generation.current) revoke();
    }
  }, [state, revoke]);
  useVisibleRead(verify, state.status === "ready", 30_000);

  const load = useCallback(async (intent: SurfaceIntent = {}) => {
    const ticket = ++generation.current;
    setReturnToWorkspace(false);
    current.current = null;
    const client = scope.reset();
    setState({ status: "loading" });
    setCanGoBack(Object.keys(intent).length > 0);
    try {
      const result = await client.fetchQuery({
        queryKey: ["surface"],
        queryFn: () => readSurface(intent),
      });
      if (ticket !== generation.current) return;
      if (result.state.status !== "ready") return revoke();
      current.current = { intent, identity: result.identity, personal: result.state.surface === "global" };
      setState(result.state);
    } catch {
      if (ticket === generation.current) revoke();
    }
  }, [scope, revoke]);

  useEffect(() => {
    void view.theme.enable().catch(() => undefined);
    // Recheck the server identity after a tab switch or a restored browser page.
    const hide = () => {
      generation.current++;
      current.current = null;
      scope.reset();
      setState({ status: "loading" });
    };
    const refresh = () => document.hidden ? hide() : void load();
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    let active = true;
    const changed = () => {
      if (active && !document.hidden) window.dispatchEvent(new Event("docket:recheck"));
    };
    const subscription = Promise.resolve(events.on("JIRA_ISSUE_CHANGED", changed)).catch(() => undefined);
    window.addEventListener("popstate", changed);
    window.addEventListener("hashchange", changed);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    refresh();
    return () => {
      active = false;
      void subscription.then(handle => handle?.unsubscribe());
      window.removeEventListener("popstate", changed);
      window.removeEventListener("hashchange", changed);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      generation.current++;
      scope.current.clear();
    };
  }, [load, scope]);

  return (
    <QueryClientProvider client={scope.current}>
      <RevokeAccess.Provider value={revoke}>
        {returnToWorkspace && state.status === "unavailable" &&
          <button type="button" className="workspace-back" onClick={() => void load()}><ArrowLeftIcon label=""/>Back to workspace</button>}
        <App key={generation.current} state={state} canGoBack={canGoBack} onRetry={() => void load()}
          onLookup={issueKey => void load({ issueKey })}
          onSettings={() => void load({ settings: true })} />
      </RevokeAccess.Provider>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
