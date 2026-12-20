import {expect,test} from "vitest";
import {collectPeople,withNames} from "../src/forge/people";

// Judge install verification D-08: screens showed raw Jira account ids instead of people's names.
const mention=(id:string,text:string)=>({type:"doc",content:[{type:"paragraph",content:[{type:"mention",attrs:{id,text}}]}]});

test("names are collected from what the current reader was shown, except restricted comments",()=>{
  const people=new Map<string,string>();
  collectPeople({fields:{creator:{accountId:"a1",displayName:"Mina Park"},description:mention("a2","@Alex Kim")}},people);
  collectPeople({comments:[
    {author:{accountId:"a3",displayName:"Jo Lee"},body:mention("a4","@Sam Roe")},
    {author:{accountId:"a5",displayName:"Hidden Author"},visibility:{type:"role",value:"Admins"},body:mention("a6","@Hidden Mention")},
    {author:{accountId:"a7",displayName:"Internal Agent"},jsdPublic:false,body:mention("a8","@Internal Mention")}
  ]},people);
  expect(Object.fromEntries(people)).toEqual({a1:"Mina Park",a2:"Alex Kim",a3:"Jo Lee",a4:"Sam Roe"});
});

test("malformed or oversized input adds nothing and never throws",()=>{
  const people=new Map<string,string>();
  for(const raw of [null,"x",{fields:null},{comments:"no"},{fields:{creator:{accountId:7,displayName:"N"}}},
    {fields:{creator:{accountId:"a1",displayName:"x".repeat(300)}}},{fields:{creator:{accountId:"a1",displayName:"  "}}}])
    expect(()=>collectPeople(raw,people)).not.toThrow();
  expect(people.size).toBe(0);
});

test("a result gains names only for the account ids it already contains",()=>{
  const people=new Map([["a1","Mina Park"],["a2","Alex Kim"],["a9","Not In Result"]]);
  const data=[{accountId:"a2",requests:[{id:"r1",responderIds:["a2","zz"],evidence:[{quote:"q",authorId:"a1"}]}]}];
  const out=withNames(data,people) as any;
  expect(out[0].displayName).toBe("Alex Kim");
  expect(out[0].requests[0].names).toEqual({a2:"Alex Kim",a1:"Mina Park"});
  expect(JSON.stringify(out)).not.toContain("Not In Result");
  expect(data[0]).not.toHaveProperty("displayName");
  expect(withNames({ok:true},new Map())).toEqual({ok:true});
});
