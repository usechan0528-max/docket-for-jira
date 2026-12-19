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

export async function readableDocuments(host:TrackCPersistentHost,scope:LibraryScope,reader?:ReadReference){
  const result:StoredKnowledgeSource[]=[];
  for(const doc of await host.knowledgeMemory.listSources(scope)){
    if(!doc.sourceId.startsWith("doc-") || doc.syncStatus==="revoked") continue;
    const kind=remote.safeParse(doc.sourceType);
    if(kind.success){
      const ref=/^doc-ref:[a-f0-9-]{36}:(.+)$/.exec(doc.sourceId)?.[1];
      if(!ref || (await current(kind.data,ref,reader))?.revision!==doc.revision) continue;
    }
    result.push(doc);
  }
  return result;
}
