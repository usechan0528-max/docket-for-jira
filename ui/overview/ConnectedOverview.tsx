import { LoadingSkeleton } from "../components/Skeleton";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_PERSONAL_WIDGET_ORDER, type OverviewViewModel } from "../../src/domain/overview/index";
import { AccessError, StatusNote } from "../components/Workspace";
import { OverviewView } from "./OverviewView";
import { boundedRead, useVisibleRead } from "../shell/access";
import type { TrackCBridgeClient } from "../studio/trackCClient";

export interface ConnectedOverviewProps {
  readonly scope: "personal" | "shared";
  readonly client: TrackCBridgeClient;
  readonly initialOverview?: OverviewViewModel;
  readonly onNavigate: (route: string) => void;
}

export function ConnectedOverview({
  scope,
  client,
  initialOverview,
  onNavigate
}: ConnectedOverviewProps) {
  const [overview, setOverview] = useState<OverviewViewModel | null>(initialOverview ?? null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(initialOverview ? "ready" : "loading");
  const [notice, setNotice] = useState("");

  const generation=useRef(0);
  const refresh=useCallback(async (quiet=false)=>{
    const current=++generation.current;
    if(!quiet) setStatus("loading");
    try {
      // Without a deadline a call that never settles leaves the skeleton up for good.
      const vm = await boundedRead(client.getOverview(scope), 25_000);
      if(current!==generation.current) return;
      setOverview(vm);
      setStatus("ready");
    } catch {
      if(current!==generation.current) return;
      setOverview(null);
      setStatus("error");
    }
  },[client,scope]);
  const verify=useCallback(()=>refresh(true),[refresh]);
  useVisibleRead(verify,status==="ready");

  useEffect(() => {
    if (!initialOverview) void refresh();
    return ()=>{generation.current++;};
  }, [refresh,initialOverview]);

  async function save(patch: Parameters<TrackCBridgeClient["saveOverviewPreferences"]>[0], message: string) {
    const current=++generation.current;
    setStatus("loading");
    try {
      await client.saveOverviewPreferences(patch);
      if(current!==generation.current) return;
      setNotice(message);
      await refresh();
    } catch {
      if(current!==generation.current) return;
      setOverview(null);
      setNotice("");
      setStatus("error");
    }
  }

  if (status === "error") return <AccessError onRetry={() => void refresh()} />;
  if (status === "loading" || !overview) return <LoadingSkeleton layout="Overview" shared={scope === "shared"}>Loading Overview…</LoadingSkeleton>;

  return (
    <div className="overview-connected">
      {notice && <StatusNote title="Overview">{notice}</StatusNote>}
      <OverviewView
        overview={overview}
        onMoveWidget={async (widgetId, direction) => {
          const currentIds = overview.widgets.map((w) => w.id);
          const idx = currentIds.indexOf(widgetId);
          const targetIdx = direction === "up" ? idx - 1 : idx + 1;
          if (idx === -1 || targetIdx < 0 || targetIdx >= currentIds.length) return;
          const nextOrder = [...currentIds];
          const [moved] = nextOrder.splice(idx, 1);
          nextOrder.splice(targetIdx, 0, moved!);
          await save({widgetOrder: nextOrder}, "Saved widget order for your account.");
        }}
        onToggleWidget={async widgetId => {
          const visible = new Set(overview.widgets.map(w => w.id).filter(id => id !== widgetId));
          const hiddenWidgetIds = DEFAULT_PERSONAL_WIDGET_ORDER.filter(id => !visible.has(id));
          await save({hiddenWidgetIds}, "Widget hidden. Use Customize to show all widgets.");
        }}
        onRestoreWidgets={() => save({hiddenWidgetIds: []}, "All widgets are visible.")}
        onChangeDensity={nextDensity => {
          const density = nextDensity === "compact" ? "Compact" : "Comfortable";
          if (scope === "shared") {
            setOverview({ ...overview, density });
            return;
          }
          return save({density}, `Density updated to ${nextDensity}.`);
        }}
        onNavigate={onNavigate}
      />
    </div>
  );
}
