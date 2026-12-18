import React, { useEffect, useState } from "react";
import type { OverviewViewModel } from "../../src/domain/overview/index";
import { AccessError, StatusNote, type Density } from "../components/Workspace";
import { OverviewView } from "./OverviewView";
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

  async function refresh() {
    setStatus("loading");
    try {
      const vm = await client.getOverview(scope);
      setOverview(vm);
      setStatus("ready");
    } catch {
      setOverview(null);
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!initialOverview) void refresh();
  }, [scope]);

  if (status === "loading" || !overview) return <p role="status">Loading Overview…</p>;
  if (status === "error") return <AccessError onRetry={() => void refresh()} />;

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
          await client.saveOverviewPreferences({ widgetOrder: nextOrder });
          setNotice("Saved widget order for your account.");
          await refresh();
        }}
        onToggleWidget={async (widgetId) => {
          const hidden = [widgetId];
          await client.saveOverviewPreferences({ hiddenWidgetIds: hidden });
          setNotice(`Hidden "${widgetId}" widget for your account.`);
          await refresh();
        }}
        onChangeDensity={async (nextDensity: Density) => {
          await client.saveOverviewPreferences({
            density: nextDensity === "compact" ? "Compact" : "Comfortable"
          });
          setNotice(`Density updated to ${nextDensity}.`);
          await refresh();
        }}
        onNavigate={onNavigate}
      />
    </div>
  );
}
