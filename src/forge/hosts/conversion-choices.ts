import api,{route} from "@forge/api";
import {z} from "zod";
import type {writeAccess} from "../activation";
import {fail,ok} from "./common";

type Grant=NonNullable<ReturnType<typeof writeAccess>>;
const id=z.string().regex(/^[1-9]\d{0,17}$/).refine(value=>Number.isSafeInteger(Number(value)));
const name=z.string().trim().min(1).max(255);
const project=z.object({id,name,key:name});
const issueType=z.object({id,name,subtask:z.boolean().optional(),hierarchyLevel:z.number().optional()});
const command=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("creationProjects"),startAt:z.number().int().nonnegative().max(1000000)}),
  z.strictObject({action:z.literal("creationTypes"),projectId:id})
]);

async function read(path:ReturnType<typeof route>){
  const response=await api.asUser().requestJira(path,{headers:{Accept:"application/json"}});
  if(!response.ok) throw Error("NOT_AVAILABLE");
  return response.json();
}

// A single permission report per page. Omitting accountId binds the check to the invoking user.
async function permitted(ids:string[],reviewer:boolean){
  const permissions=["BROWSE_PROJECTS","CREATE_ISSUES"];
  if(reviewer) permissions.push("ADMINISTER_PROJECTS");
  const result=await api.asUser().requestJira(route`/rest/api/3/permissions/check`,{
    method:"POST",headers:{Accept:"application/json","Content-Type":"application/json"},
    body:JSON.stringify({projectPermissions:[{projects:ids.map(Number),permissions}]})
  });
  if(!result.ok) throw Error("NOT_AVAILABLE");
  const {projectPermissions}=z.object({projectPermissions:z.array(z.object({
    permission:z.string(),projects:z.array(z.number().int()).optional()
  }))}).parse(await result.json());
  return ids.filter(value=>permissions.every(key=>projectPermissions.some(
    row=>row.permission===key && row.projects?.includes(Number(value)))));
}

export async function conversionChoices(access:Grant,input:unknown){
  const cmd=command.safeParse(input);
  if(!cmd.success) return fail("INVALID_INPUT");
  const query=cmd.data;
  let scoped:z.infer<typeof project>|undefined;
  if(!access.reviewer){
    if(query.action==="creationTypes" && query.projectId!==access.projectId) return fail();
    scoped=project.parse(await read(route`/rest/api/3/project/${access.projectId}`));
    if(scoped.id!==access.projectId || scoped.key!==access.key) return fail();
  }
  if(query.action==="creationProjects"){
    const page=scoped?{values:[scoped],isLast:true}:z.object({
      values:z.array(project).max(50),isLast:z.boolean()
    }).parse(await read(route`/rest/api/3/project/search?action=create&maxResults=50&startAt=${query.startAt}`));
    if(!page.values.length) return ok({items:[]});
    const allowed=await permitted(page.values.map(p=>p.id),access.reviewer);
    return ok({items:page.values.filter(p=>allowed.includes(p.id)).map(p=>({id:p.id,name:p.key+" · "+p.name})),
      ...(!page.isLast?{next:query.startAt+page.values.length}:{})});
  }
  if(!(await permitted([query.projectId],access.reviewer)).length) return fail();
  const meta=await read(route`/rest/api/3/issue/createmeta/${query.projectId}/issuetypes?maxResults=200`);
  // Conversion cannot supply the mandatory parent for a subtask.
  const items=z.array(z.unknown()).max(200).parse(meta?.issueTypes ?? meta?.values).flatMap(value=>{
    const parsed=issueType.safeParse(value);
    if(!parsed.success || parsed.data.subtask || parsed.data.hierarchyLevel===-1) return [];
    return [{id:parsed.data.id,name:parsed.data.name}];
  });
  return ok({items});
}
