import {expect,test} from "vitest";
import {pushFailure} from "../src/forge/project-queue";

test("a rejected push logs only known platform codes and structural counts",()=>{
  const error=Object.assign(new Error("400 Bad Request: synthetic issue text"),{
    name:"InternalServerError",code:"BAD_REQUEST",details:{field:"synthetic issue text"}});
  const logged=JSON.parse(pushFailure(error,{type:"reconcile",projectId:"10001",hop:3}));
  expect(logged).toEqual({code:"BAD_REQUEST",fields:3,bytes:48});
});

test("unknown errors, nested details and caller-defined field names stay out of logs",()=>{
  const error={name:"SyntheticUser",message:"Synthetic body",code:"SYNTHETIC_SECRET",details:{id:"10001"}};
  expect(JSON.parse(pushFailure(error,{"synthetic field":0}))).toEqual({code:null,fields:1,bytes:21});
  expect(JSON.parse(pushFailure(null,null))).toEqual({code:null,fields:0,bytes:4});
});
