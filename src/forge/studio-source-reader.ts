import {createHash} from "node:crypto";
import api,{route} from "@forge/api";
import {z} from "zod";
import {readConfluencePage} from "./confluence-page";
import type {KnowledgeSectionInput} from "../domain/knowledge";
import {liveApprovals} from "./action-policy";
import {approvalsHost} from "./hosts/approvals";
import type {Caller} from "./hosts/common";
import type {RevisionStore} from "./storage";
import type {ReadReference} from "./studio-references";

function plain(body:unknown,depth=0):string{
  if(depth>20 || !body) return "";
  if(typeof body==="string") return body;
  const node=z.object({text:z.string().optional(),content:z.array(z.unknown()).optional()}).parse(body);
  return node.text ?? node.content?.map(child=>plain(child,depth+1)).join(" ") ?? "";
}

// Read only the requested resource under the viewing user's grants. No application fallback.
// In shared/project contexts, restricted comments (visibility != null) are excluded.
export function sourceReader(
  revisions:RevisionStore,
  caller:Caller,
  options:{readonly excludeRestricted?:boolean}={}
):ReadReference{
  const excludeRestricted=options.excludeRestricted ?? (caller.moduleKey==="docket-project" || !!caller.projectId);
  return async(type,ref)=>{
    let sections:readonly KnowledgeSectionInput[];
    let version="";
    if(type==="approved_decision"){
      const scope=caller.projectId
        ? {kind:"project" as const,projectId:caller.projectId}
        : {kind:"personal" as const};
      const access=await approvalsHost(liveApprovals(revisions,caller),caller,
        {action:"get",scope,requestId:ref});
      if(!access.ok) return null;
      const approval=z.object({status:z.literal("approved"),version:z.number(),reason:z.string().min(1),
        expiresAt:z.number()}).parse(access.data);
      if(approval.expiresAt<=Date.now()) return null;
      sections=[{text:approval.reason,locator:{section:ref}}];
      version=String(approval.version);
    }else if(type==="confluence"){
      return readConfluencePage(caller,ref);
    }else{
      const match=/^([A-Z][A-Z0-9_]*-\d+)(?::(\d+))?$/.exec(ref);
      if(!match?.[1]) return null;
      const [,issue,id]=match;
      if(type==="jira_issue"){
        if(id) return null;
        const response=await api.asUser().requestJira(route`/rest/api/3/issue/${issue}?fields=summary,description,updated`);
        if(!response.ok) return null;
        const {fields}=z.object({fields:z.object({summary:z.string(),description:z.unknown(),updated:z.string()})})
          .parse(await response.json());
        version=fields.updated;
        sections=[{locator:{section:"Summary"},text:fields.summary},{locator:{section:"Description"},text:plain(fields.description)}];
      }else if(type==="jira_comment"){
        if(!id) return null;
        const response=await api.asUser().requestJira(route`/rest/api/3/issue/${issue}/comment/${id}`);
        if(!response.ok) return null;
        const comment=z.object({
          id:z.literal(id),
          body:z.unknown(),
          updated:z.string().optional(),
          visibility:z.unknown().optional()
        }).parse(await response.json());
        if(excludeRestricted && comment.visibility!==undefined && comment.visibility!==null) return null;
        version=comment.updated ?? "";
        sections=[{locator:{commentId:id},text:plain(comment.body)}];
      }else{
        if(!id) return null;
        const response=await api.asUser().requestJira(route`/rest/api/3/issue/${issue}/changelog/list`,
          {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({changelogIds:[Number(id)]})});
        if(!response.ok) return null;
        const page=z.object({values:z.array(z.object({id:z.literal(id),items:z.array(z.object({
          field:z.string(),fromString:z.string().nullish(),toString:z.string().nullish()
        }))})).length(1)}).parse(await response.json());
        sections=page.values[0]!.items.map(item=>({locator:{section:id},
          text:`${item.field} • ${item.fromString ?? ""} → ${item.toString ?? ""}`}));
      }
    }
    sections=sections.filter(section=>section.text.trim().length>0);
    const revision=createHash("sha256").update(JSON.stringify([version,sections])).digest("hex");
    return {title:ref,revision,sections,approved:type==="approved_decision"};
  };
}
