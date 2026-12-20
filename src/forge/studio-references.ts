import {randomUUID} from "node:crypto";
import {z} from "zod";
import type {KnowledgeSectionInput,StoredKnowledgeSource} from "../domain/knowledge";
import type {LibraryScope} from "../domain/library";
import type {TrackCPersistentHost} from "./track-c-host";

const remote=z.enum(["jira_issue","jira_comment","jira_changelog","confluence","approved_decision"]);
type Remote=z.infer<typeof remote>;
export type ReadReference=(type:Remote,reference:string)=>Promise<{
  title:string;revision:string;approved?:boolean;sections:readonly KnowledgeSectionInput[]
}|null>;

const title=z.string().trim().min(1).max(255);
const referenceMode=z.enum(["Live","Pinned"]);
const local=z.strictObject({sourceType:z.enum(["markdown","csv","txt","user_authored","pdf","docx","excel"]),
  content:z.string().trim().min(1).max(40000),title,referenceMode});
const linked=z.strictObject({sourceType:remote,reference:z.string().regex(/^[a-zA-Z0-9_:-]{1,100}$/),referenceMode});
const positive=z.number().int().positive();
const normalized=z.array(z.strictObject({text:z.string().trim().min(1),locator:z.strictObject({
  sheet:title.optional(),row:positive.optional(),page:positive.optional(),section:title.optional()
})})).min(1).max(500);

async function current(type:Remote,reference:string,reader?:ReadReference){
  const value=await reader?.(type,reference).catch(()=>null);
  if(!value || !value.revision || !value.sections.length ||
     (type==="approved_decision" && value.approved!==true)) return null;
  return value;
}

export async function connectSource(host:TrackCPersistentHost,scope:LibraryScope,
  fields:Record<string,unknown>,reader?:ReadReference){
  const input=z.union([local,linked]).parse(fields);
  if("reference" in input){
    const item=await current(input.sourceType,input.reference,reader);
    if(!item || JSON.stringify(item.sections).length>40000) throw Error("NOT_AVAILABLE");
    return host.knowledgeMemory.connectDocument(scope,{
      sourceId:`doc-ref:${randomUUID()}:${input.reference}`,sourceType:input.sourceType,
      title:item.title,referenceMode:input.referenceMode,revision:item.revision,sections:item.sections
    });
  }
  if(["pdf","docx","excel"].includes(input.sourceType)){
    const sections=normalized.parse(JSON.parse(input.content));
    for(const {locator} of sections){
      if(input.sourceType==="pdf"?!locator.page:input.sourceType==="excel"?!(locator.row&&locator.sheet):!locator.section)
        throw Error("INVALID_INPUT");
    }
    return host.knowledgeMemory.connectDocument(scope,{...input,sourceId:"doc-"+randomUUID(),revision:"rev-1",sections});
  }
  return host.connectKnowledgeText(scope,input);
}

/**
 * Sources the caller can read right now. `listed` is what the owner sees and can remove.
 * `citable` is what may be searched, opened or cited. A linked source the caller can no
 * longer read is in neither. A live reference follows the current revision. A pinned
 * reference that changed is listed as stale and not quoted until the owner decides.
 */
export async function readableDocuments(host:TrackCPersistentHost,scope:LibraryScope,reader?:ReadReference){
  const listed:StoredKnowledgeSource[]=[],citable:StoredKnowledgeSource[]=[];
  for(const doc of await host.knowledgeMemory.listSources(scope)){
    if(!doc.sourceId.startsWith("doc-") || doc.syncStatus==="revoked") continue;
    const kind=remote.safeParse(doc.sourceType);
    if(!kind.success){
      listed.push(doc); citable.push(doc);
      continue;
    }
    const ref=/^doc-ref:[a-f0-9-]{36}:(.+)$/.exec(doc.sourceId)?.[1];
    const item=ref ? await current(kind.data,ref,reader):null;
    if(!item) continue;
    if(item.revision===doc.revision){
      listed.push(doc); citable.push(doc);
    }else if(doc.referenceMode==="Live" && JSON.stringify(item.sections).length<=40000){
      // Replace the stored copy so the earlier revision is no longer kept or quoted.
      const synced=await host.knowledgeMemory.refreshDocument(scope,{sourceId:doc.sourceId,sourceType:kind.data,
        title:item.title,referenceMode:"Live",revision:item.revision,sections:item.sections},doc.revision);
      // Null means the source was removed or changed while it was being read.
      if(synced){ listed.push(synced); citable.push(synced); }
    }else listed.push({...doc,syncStatus:"stale"});
  }
  return {listed,citable};
}
