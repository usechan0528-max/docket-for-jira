import { Queue, type AsyncEvent } from "@forge/events";
import { getAppContext } from "@forge/api";
import { z } from "zod";
import { revisions } from "./forge/database";
import { RunService, type Authority } from "./forge/worker";

const ticket=z.strictObject({callId:z.string().min(1).max(255)});
export function executionService(authority?:Authority) {
  const installationId=getAppContext().installationAri.installationId;
  const queue=new Queue({key:"docket-runs"});
  return new RunService(revisions,installationId,async callId=>{
    await queue.push({body:ticket.parse({callId}),concurrency:{key:"docket-execution",limit:2}});
  },authority);
}

export async function consume(event:AsyncEvent) {
  const parsed=ticket.safeParse(event.body);
  if (!parsed.success || event.queueName!=="docket-runs") return;
  // Interactive asUser access cannot be inherited by background invocations.
  // Until a current offline grant is provisioned, park jobs for explicit continuation.
  await executionService().consume(parsed.data.callId);
}
