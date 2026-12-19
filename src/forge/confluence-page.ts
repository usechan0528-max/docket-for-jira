import {createHash} from "node:crypto";
import api,{getAppContext,route} from "@forge/api";
import {z} from "zod";
import {parseConfluenceStorage} from "../domain/knowledge";
import type {Caller} from "./hosts/common";
import type {ReadReference} from "./studio-references";

// Included only when the package declares the optional Confluence scope.
export async function readConfluencePage(caller:Caller,ref:string):ReturnType<ReadReference>{
  if(!/^[1-9][0-9]{0,18}$/.test(ref)) return null;
  const context=getAppContext();
  if(context?.installationAri.installationId!==caller.installationId ||
    !context.installation?.contexts.some(site=>site.cloudId===caller.cloudId &&
      site.toString().startsWith("ari:cloud:confluence:"))) return null;
  const response=await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${ref}?body-format=storage`);
  if(!response.ok) return null;
  const parsed=z.object({
    id:z.literal(ref),status:z.literal("current"),title:z.string().trim().min(1).max(255),
    version:z.object({number:z.number().int().positive()}),
    body:z.object({storage:z.object({representation:z.literal("storage"),value:z.string().min(1).max(200000)})})
  }).safeParse(await response.json());
  if(!parsed.success) return null;
  const page=parsed.data;
  const parts=parseConfluenceStorage(page.body.storage.value);
  if(!parts.length || parts.length>500 || JSON.stringify(parts).length>40000) return null;
  const revision=createHash("sha256").update(JSON.stringify([ref,page.version.number,page.title,parts])).digest("hex");
  return {title:page.title,revision,sections:parts};
}
