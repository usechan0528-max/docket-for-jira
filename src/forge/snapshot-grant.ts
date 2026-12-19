import {createHash} from "node:crypto";
import {activation,type Activation} from "./activation";
import {modelSources,shareableSources} from "../domain/requests/sources";
import type {IssueFacts} from "../domain/requests/types";
import type {RevisionStore} from "./storage";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function snapshotGrant(active:Activation,actor:string,facts:IssueFacts,labels:readonly string[]){
  if(!active.reviews || !facts.complete || !labels.includes(active.judging?"docket-review":"r5b") || facts.installationId!==active.installationId ||
      facts.projectId!==active.projectId || !facts.issueKey.startsWith(active.key+"-") ||
      !(active.judging?/^[A-Z][A-Z0-9_]*-[1-9]\d*$/:/^(DVD|DVQ)-(59|6[0-6])$/).test(facts.issueKey)) return null;
  const sources=modelSources(shareableSources(facts));
  const corpus=sources.map(s=>s.text).join(" ").replace(/\s+/g," ").trim();
  if(!corpus || sources.length>100 || Buffer.byteLength(corpus)>8000) return null;
  return {installationId:active.installationId,projectKey:active.key,issueKey:facts.issueKey,
    accountHash:hash(actor),externalTransfer:"anthropic",currency:"USD",expiresAt:active.expires,
    model:"claude-haiku-4-5-20251001",inputRate:1,outputRate:5,maxInputTokens:16000,maxOutputTokens:3000,
    calls:active.judging?80000:60,cost:active.judging?80000000:4000000,sourceHashes:[hash(corpus)]};
}
type Snapshot=NonNullable<ReturnType<typeof snapshotGrant>>;
export const consentResource="project:review-consent";
export type Snapshots=Record<string,{snapshot:Snapshot;generation:number;revision:string}>;
export const revision=(facts:IssueFacts)=>hash(JSON.stringify(modelSources(shareableSources(facts))));
export async function snapshots(store:RevisionStore,installationId:string,projectId:string,generation:number){
  const active=activation(installationId,projectId);
  if(!active?.reviews) return;
  const list=(await store.read<Snapshots>({installationId,projectId,area:"project"},consentResource))?.value;
  if(!list) return;
  return (facts:IssueFacts,actor:string)=>{
    const item=list[facts.issueKey];
    const live=activation(installationId,projectId);
    if(!item || item.generation!==generation || item.revision!==revision(facts) ||
        item.snapshot.accountHash!==hash(actor) || item.snapshot.expiresAt!==active.expires ||
        !live?.reviews || live.expires!==active.expires || live.key!==active.key ||
        live.judging!==active.judging || item.snapshot.projectKey!==live.key) return;
    return JSON.stringify([item.snapshot]);
  };
}
