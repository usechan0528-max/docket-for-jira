import {createHash,createPublicKey,verify} from "node:crypto";
import {z} from "zod";
import {confirmBilling} from "./execution";
import type {RevisionStore} from "./storage";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const id=z.string().min(1).max(255);
const statement=z.strictObject({installationId:id,callId:id,receiptId:id,model:id,
  amount:z.number().int().nonnegative(),currency:z.string().regex(/^[A-Z]{3}$/)});
const envelope=z.strictObject({body:z.string().min(1).max(4096),signature:z.base64().length(88)});

// The billing operator signs exact UTF-8 statement bytes outside the app. No Bridge handler.
export async function reconcileEvidence(store:RevisionStore,installationId:string,publicKey:string,
  currency:string,input:unknown):Promise<"applied"|"duplicate"|"rejected"> {
  const parsed=envelope.safeParse(input);
  if(!parsed.success) return "rejected";
  const {body,signature}=parsed.data;
  let receipt:z.infer<typeof statement>;
  try {
    const key=createPublicKey({key:Buffer.from(publicKey,"base64"),type:"spki",format:"der"});
    if(key.asymmetricKeyType!=="ed25519" ||
        !verify(null,Buffer.from(body),key,Buffer.from(signature,"base64"))) return "rejected";
    receipt=statement.parse(JSON.parse(body));
  }catch{return "rejected";}
  if(receipt.installationId!==installationId || receipt.currency!==currency) return "rejected";
  try {
    await confirmBilling(store,installationId,receipt.callId,async()=>receipt.amount,{
      receiptHash:hash(receipt.receiptId),statementHash:hash(body),currency,model:receipt.model
    });
    return "applied";
  }catch(error){
    if(error instanceof Error){
      if(error.message==="DUPLICATE_RECEIPT") return "duplicate";
      if(["ALREADY_CONFIRMED","INVALID_RECEIPT","NOT_AVAILABLE"].includes(error.message)) return "rejected";
    }
    throw error;
  }
}

export async function reconcileConfiguredBilling(store:RevisionStore,installationId:string){
  const {DOCKET_BILLING_PUBLIC_KEY:key,DOCKET_CURRENCY:currency,DOCKET_SIGNED_BILLS:batch}=process.env;
  if(!key || !currency || !batch) return;
  let bills:unknown[];
  try { bills=z.array(z.unknown()).max(25).parse(JSON.parse(batch)); }
  catch { throw Error("INVALID_BILLING_BATCH"); }
  let rejected=0;
  for(const bill of bills){
    if(await reconcileEvidence(store,installationId,key,currency,bill)==="rejected") rejected++;
  }
  if(rejected) throw Error("BILLING_EVIDENCE_REJECTED");
}
