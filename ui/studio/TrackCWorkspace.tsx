import React from "react";
import { StatusNote, type Density } from "../components/Workspace";
import type { TrackCBridgeClient } from "./trackCClient";
import { ConnectedStudio } from "./ConnectedStudio";
import { SaveDock } from "./SaveDock";
import { ReportingSettingsPanel } from "./ReportingSettings";
import { ConnectedSkills } from "../skills/ConnectedSkills";
import { ConnectedKnowledgeMemory } from "../knowledge/ConnectedKnowledgeMemory";
import { ConnectedCoach } from "../coach/ConnectedCoach";
import { ConnectedOverview } from "../overview/ConnectedOverview";

export interface TrackCWorkspaceProps {
  readonly scope: "personal" | "shared";
  readonly density: Density;
  readonly page: "Studio" | "Skills" | "Knowledge" | "Coach" | "Overview";
  readonly client: TrackCBridgeClient;
  readonly onNavigate?: (route: string) => void;
}

/**
 * Drop-in connected Track C router replacing preview-only placeholders once Track A
 * mounts the persistent Track C host in src/index.ts and ui/shell/StudioRoutes.tsx.
 */
export function TrackCWorkspace({
  scope,
  density,
  page,
  client,
  onNavigate = () => {}
}: TrackCWorkspaceProps) {
  if (page === "Studio") {
    return <SaveDock>
      <ConnectedStudio scope={scope} density={density} client={client} onStart={()=>onNavigate("/messenger")}/>
      {/* Who is told about what is a personal choice, so it is not offered in a project library. */}
      {scope === "personal" && <ReportingSettingsPanel client={client} />}
    </SaveDock>;
  }
  if (page === "Overview") {
    return <ConnectedOverview scope={scope} client={client} onNavigate={onNavigate} />;
  }
  if (page === "Knowledge") {
    return <ConnectedKnowledgeMemory scope={scope} density={density} client={client} />;
  }
  if (scope === "shared") {
    return (
      <StatusNote title="Personal workspace feature">
        {page} is available only in your personal workspace to keep private work isolated from shared project teams.
      </StatusNote>
    );
  }
  if (page === "Skills") {
    return <ConnectedSkills density={density} client={client} />;
  }
  return <ConnectedCoach density={density} client={client} />;
}
