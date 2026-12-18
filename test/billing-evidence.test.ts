import {DatabaseSync} from "node:sqlite";
import {generateKeyPairSync,sign} from "node:crypto";
import {expect,test} from "vitest";
import {RevisionStore,schema} from "../src/forge/storage";
import {initialLedger,type Ledger} from "../src/domain/runs";
import {reconcileEvidence} from "../src/forge/billing-evidence";
const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const key=publicKey.export({type:"spki",format:"der"}).toString("base64");
const scope={area:"execution" as const,installationId:"site"};
function receipt(patch={}){
  const body=JSON.stringify({installationId:"site",receiptId:"receipt-1",callId:"call-1",
    currency:"USD",amount:12,model:"review",...patch});
  return {body,signature:sign(null,Buffer.from(body),privateKey).toString("base64")};
}
async function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec(schema);
  const store=new RevisionStore({read:async(sql,args)=>db.prepare(sql).get(...args) as any,
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)});
  await store.transition(scope,"ledger",initialLedger(),state=>({
    state:{...state,budget:{calls:["call-1","call-2"].map(id=>({id,status:"unknown" as const,at:10,
      maxCost:100,scopes:["installation","root:r"],meter:{model:"review",inputTokens:2,outputTokens:3}}))}},result:true}));
  return {read:()=>store.read<Ledger>(scope,"ledger"),
    apply:(input:unknown)=>reconcileEvidence(store,"site",key,"USD",input)};
}
test("verified evidence settles unknown bills exactly once, including concurrent redelivery",async()=>{
  const {apply,read}=await fixture();
  expect((await Promise.all([apply(receipt()),apply(receipt())])).sort()).toEqual(["applied","duplicate"]);
  const row=await read();
  expect(row?.value.budget.calls[0]).toMatchObject({status:"settled",confirmedCost:12});
  for(const patch of [{amount:13},{receiptId:"other"},{callId:"call-2"}])
    expect(await apply(receipt(patch))).toBe("rejected");
  expect((await read())?.version).toBe(row?.version);
});
test("foreign installations, currencies, meters and unsigned changes cannot resolve unknown charges",async()=>{
  const {apply,read}=await fixture();
  for(const patch of [{installationId:"other"},{currency:"EUR"},{amount:-1},{model:"other"}])
    expect(await apply(receipt(patch))).toBe("rejected");
  expect(await apply({...receipt(),body:receipt({amount:0}).body})).toBe("rejected");
  expect((await read())?.value.budget.calls[0]?.status).toBe("unknown");
});
