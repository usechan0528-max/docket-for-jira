import {expect,test} from "vitest";
import {pushFailure} from "../src/forge/project-queue";

test("a rejected push logs the platform code and the body shape without its values",()=>{
  const error=Object.assign(new Error("400 Bad Request: invalid concurrency"),{name:"InternalServerError",code:"BAD_REQUEST",
    details:{field:"concurrency"}});
  const logged=JSON.parse(pushFailure(error,{type:"reconcile",projectId:"10001",hop:3}));
  expect(logged).toEqual({name:"InternalServerError",message:"400 Bad Request: invalid concurrency",code:"BAD_REQUEST",
    details:'{"field":"concurrency"}',shape:"hop,projectId,type",bytes:48});
  expect(JSON.stringify(logged)).not.toContain("10001");
});

test("an unknown rejection still produces a bounded record",()=>{
  const logged=JSON.parse(pushFailure("x".repeat(500),null));
  expect(logged).toEqual({name:null,message:null,code:null,details:null,shape:"object",bytes:4});
  expect(JSON.parse(pushFailure({message:"m".repeat(500)},[1])).message).toHaveLength(200);
});
