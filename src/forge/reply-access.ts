import {createHash} from "node:crypto";
import type {RoomGrant} from "./chat";

import {primaryProvider} from "./judging";

export type ProductionChat={cloudId:string;current:()=>boolean;
  relay?:{installationId:string; current:()=>Promise<boolean>};
  /** Supplied only by the owner-confirmed Skills preview, never by room messages. */
  previewCurrent?:()=>Promise<boolean>};

export type RelayAccess={installationId:string;cloudId:string;current:()=>boolean};

type RelayContext={
  environmentType:string;
  installationAri:{installationId:string};
  installation?:{contexts:readonly {cloudId?:string|null;toString():string}[]}|undefined;
};

// Derive the billing site from Forge on every resolver and queue invocation.
// A relay grant alone never authorizes a room reply or a Skills preview.
export function productionRelayAccess(context:RelayContext,installationId:string):RelayAccess|undefined {
  if(!installationId || context.installationAri.installationId!==installationId ||
      context.environmentType!=="PRODUCTION") return;
  const sites=new Set(context.installation?.contexts
    .filter(entry=>entry.toString().startsWith("ari:cloud:jira:"))
    .map(entry=>entry.cloudId));
  const [cloudId]=sites;
  if(sites.size!==1 || !cloudId) return;
  const current=()=>primaryProvider(context.environmentType)==="claude";
  return current() ? {installationId,cloudId,current} : undefined;
}

export function productionChat(environment:string,cloudId:string):ProductionChat|undefined {
  const current=()=>environment==="PRODUCTION" && !!cloudId && primaryProvider(environment)==="claude" &&
    createHash("sha256").update(cloudId).digest("hex")===process.env.DOCKET_JUDGE_DEMO_SITE_HASH;
  return current() ? {cloudId,current} : undefined;
}

// Public identifier only. Authorization comes exclusively from the server environment.
export function replyAccess(grant:RoomGrant) {
  const code=createHash("sha256").update(JSON.stringify([grant.scopeKey,grant.room.id])).digest("hex");
  if(grant.production) return {code,consentRequired:true,enabled:grant.scope.area==="personal" &&
    grant.canSend && grant.current() && grant.production.current()};
  const [expires,...rooms]=(process.env.DOCKET_CHAT_ROOMS??"").split(",");
  const enabled=grant.scope.area==="personal" && grant.canSend && grant.current() &&
    process.env.DOCKET_ANTHROPIC_ENABLED==="true" && !!process.env.ANTHROPIC_API_KEY &&
    Number.isSafeInteger(Number(expires)) && Number(expires)>Date.now() && rooms.includes(code);
  return {code,enabled};
}
