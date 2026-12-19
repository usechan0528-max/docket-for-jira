import {getAppContext} from "@forge/api";
import {handle} from "./forge/judging";
import {revisions} from "./forge/database";

export function budget(event:unknown){
  const context=getAppContext();
  return handle(revisions,context.installationAri.installationId,context.environmentType,event);
}
