import { initialControlState, emergencyActive } from "../domain/safety-center/controls";
import type { ControlStore, ControlState } from "../domain/safety-center/types";
import { setStopped } from "../domain/safety";
import { z } from "zod";
import { initialLedger, type Ledger } from "../domain/runs";
import { settleCall } from "../domain/budget";
import type { RevisionStore } from "./storage";
import { RunService } from "./worker";
import { stopImpact } from "./stop-impact";

const command=z.union([
  z.strictObject({action:z.literal("status")}),
  z.strictObject({action:z.literal("impact"),expectedEpoch:z.number().int().nonnegative()}),
  z.strictObject({action:z.enum(["stop","resume"]),expectedEpoch:z.number().int().nonnegative()})
]);

/** Installation administration only. Resolve identity and Jira permission on the server. */
export async function executionControl(store:RevisionStore,installationId:string,
  canManage:()=>Promise<boolean>,payload:unknown,projects:()=>Promise<unknown>=async()=>null) {
  const input=command.safeParse(payload);
  if (!input.success) return null;
  const runs=new RunService(store,installationId,async()=>{throw Error("NOT_AVAILABLE");},
    undefined,Date.now,async()=>await canManage()===true ? {current:()=>true} : null);
  try {
    const request=input.data;
    if(request.action==="impact") {
      if(await canManage()!==true) return null;
      const impact=await stopImpact(store,installationId,request.expectedEpoch,projects);
      return await canManage()===true ? impact : null;
    }
    if (request.action==="status") return await runs.safetyStatus();
    if (request.action==="stop") return await runs.emergencyStop(request.expectedEpoch);
    return await runs.resume(request.expectedEpoch);
  } catch { return null; }
}

/** Server-only reconciliation from verified billing records in ledger micro-units.
 * Never pass a browser-supplied amount or a model response as a receipt. */
export async function confirmBilling(store:RevisionStore,installationId:string,callId:string,
  receipt:(installationId:string,callId:string)=>Promise<number|null>,
  proof?:{receiptHash:string;statementHash:string;currency:string;model:string}) {
  const amount=await receipt(installationId,callId);
  if (amount===null || !Number.isSafeInteger(amount) || amount<0) throw Error("INVALID_RECEIPT");
  const now=Date.now();
  const replay=Symbol("already confirmed");
  await store.transition({installationId,area:"execution"},"ledger",initialLedger(),state=>{
    const call=state.budget.calls.find(c=>c.id===callId);
    if (!call || call.status==="reserved") throw Error("NOT_AVAILABLE");
    if (call.confirmedCost!==undefined && call.confirmedCost!==amount) throw Error("ALREADY_CONFIRMED");
    if (!proof && call.confirmedCost===amount) throw replay;
    if (proof) {
      if ((call.quotedModel && call.quotedModel!==proof.model) ||
          (call.meter && call.meter.model!==proof.model)) throw Error("INVALID_RECEIPT");
      if (call.evidence?.statementHash===proof.statementHash) throw Error("DUPLICATE_RECEIPT");
      if (call.evidence || state.budget.calls.some(c=>c.evidence && (
          c.evidence.receiptHash===proof.receiptHash || c.evidence.currency!==proof.currency)))
        throw Error("INVALID_RECEIPT");
    }
    const settled=settleCall(state.budget,callId,call.actualCost??amount,now);
    if (!settled.ok) throw Error("INVALID_RECEIPT");
    const evidence=proof ? {receiptHash:proof.receiptHash,statementHash:proof.statementHash,currency:proof.currency}
      : call.evidence;
    const calls=settled.state.calls.map(c=>c.id===callId ? {...c,confirmedCost:amount,evidence} : c);
    return {state:{...state,budget:{calls}},result:undefined};
  }).catch(error=>{if(error!==replay) throw error;});
}

type Replay={signature:string;data:unknown};

/** Server-only store for the authorized Safety Center resolver. The same CAS
 * governs scope changes, reservations, installation epochs and result delivery. */
export class ExecutionControlStore implements ControlStore {
  private readonly scope;
  constructor(private readonly store:RevisionStore,installationId:string) {
    this.scope={installationId,area:"execution" as const};
  }

  async get(installationId:string) {
    if (installationId!==this.scope.installationId) throw Error("NOT_AVAILABLE");
    const row=await this.store.read<Ledger>(this.scope,"ledger");
    return row?.value.controls ?? initialControlState(installationId);
  }

  async put(controls:ControlState,expectedRevision:number) {
    if (controls.installationId!==this.scope.installationId || controls.revision!==expectedRevision+1)
      return false;
    try {
      await this.store.transition(this.scope,"ledger",initialLedger(),state=>{
        if ((state.controls?.revision??0)!==expectedRevision ||
            controls.stopEpoch!==(state.controls?.stopEpoch??0)+1) throw Error("VERSION_CONFLICT");
        const safety=emergencyActive(controls)!==(state.controls?emergencyActive(state.controls):false)
          ? setStopped(state.safety,emergencyActive(controls)) : state.safety;
        return {state:{...state,controls,safety},result:undefined};
      });
      return true;
    } catch (error) {
      if (error instanceof Error && error.message==="VERSION_CONFLICT") return false;
      throw error;
    }
  }

  async getReplay(key:string) {
    return (await this.store.read<Replay>(this.scope,"control:"+key))?.value;
  }

  async putReplay(key:string,value:Replay) {
    await this.store.commit(this.scope,"control:"+key,0,
      {actor:"safety-center",commandId:"control",action:"record",value});
  }
}
