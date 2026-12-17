import { areaKey } from "../guardian/types.js";
import type { Area, CallerContext, IncidentAccessPort, IncidentRecord } from "./types.js";

export interface IncidentItem {
  incidentId: string;
  version: number;
  area: Area;
  rootTaskId: string;
  taskId: string;
  agentId: string;
  teamId: string;
  causePath: string[];
  rule: string;
  source: IncidentRecord["source"];
  action: IncidentRecord["action"];
  recoveryActor: IncidentRecord["recoveryActor"];
  status: IncidentRecord["status"];
  occurredAt: number;
  /** Shared evidence only. Restricted evidence is omitted, including its existence. */
  evidenceIds: string[];
}

export interface IncidentCounts {
  ruleBlocks: number;
  guardianReviews: number;
  guardianCost: number;
  open: number;
}

/**
 * Incident list for one viewer. AI-blocked tasks, incidents outside the visible areas and
 * incidents the viewer can no longer access are excluded from both items and counts.
 * Rule blocks and Guardian reviews are counted separately (P18).
 */
export function incidentView(ctx: CallerContext, records: readonly IncidentRecord[], visible: (area: Area) => boolean,
                             access: IncidentAccessPort): { items: IncidentItem[]; counts: IncidentCounts } {
  const items: IncidentItem[] = [];
  const counts: IncidentCounts = { ruleBlocks: 0, guardianReviews: 0, guardianCost: 0, open: 0 };
  for (const r of records) {
    if (r.taskAiAccess !== "allowed" || r.area.installationId !== ctx.installationId || !visible(r.area)) continue;
    let allowed = false;
    try {
      allowed = access.canView(ctx, r) === true;
    } catch {
      allowed = false;
    }
    if (!allowed) continue;
    items.push({
      incidentId: r.incidentId, version: r.version, area: structuredClone(r.area), rootTaskId: r.rootTaskId,
      taskId: r.taskId, agentId: r.agentId, teamId: r.teamId, causePath: [...r.causePath], rule: r.ruleId,
      source: r.source, action: r.action, recoveryActor: r.recoveryActor, status: r.status, occurredAt: r.occurredAt,
      evidenceIds: r.evidence.filter(e => e.visibility === "shared").map(e => e.sourceId)
    });
    if (r.source === "rule") counts.ruleBlocks += 1;
    else {
      counts.guardianReviews += 1;
      counts.guardianCost += r.guardianCost ?? 0;
    }
    if (r.status === "open") counts.open += 1;
  }
  items.sort((a, b) => b.occurredAt - a.occurredAt || (a.incidentId < b.incidentId ? -1 : 1));
  return { items, counts };
}

export function sameArea(a: Area, b: Area): boolean {
  return areaKey(a) === areaKey(b);
}
