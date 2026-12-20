import {expect,test} from "vitest";
import {extractShared} from "../src/forge/shared-evidence";

// Judge install verification (KAN-3, Production major 4): the request "Please share the QA results."
// followed by "No QA results are provided." was shown as fulfilled by both judging models.
// The reviewer path uses the shared extraction instruction, which must carry the same
// non-delivery rule as the standard path (see non-delivery-reply.test.ts).
test("the shared extraction instruction keeps a reply that reports the item as absent out of fulfillment",async()=>{
  let system="";
  await extractShared({sources:[]} as unknown as Parameters<typeof extractShared>[0],async instruction=>{
    system=instruction;
    return JSON.stringify({candidates:[],claims:[]});
  }).catch(()=>undefined);
  expect(system).toMatch(/not provided, missing or unavailable is acknowledgement, never fulfillment or rejection/);
});
