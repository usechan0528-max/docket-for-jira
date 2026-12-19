import {getAppContext} from "@forge/api";
import {z} from "zod";
import {FIRST_INTEGRATION_LAYER,type PolicyLayer} from "../domain/policy";

const grants=z.array(z.strictObject({
  installationId:z.string().min(1),projectId:z.string().regex(/^[1-9]\d*$/),key:z.enum(["DVD","DVQ"]),
  expires:z.number().int().positive(),writes:z.number().int().min(0).max(20),guardian:z.boolean()
})).max(2);

export function activation(installationId:string,projectId?:string,environment?:string,now=Date.now(),
  source=process.env.DOCKET_ACTIVATION){
  if(!source) return null;
  try{
    if((environment ?? getAppContext().environmentType).toUpperCase()!=="DEVELOPMENT") return null;
    const matches=grants.parse(JSON.parse(source)).filter(g=>g.installationId===installationId);
    const g=matches[0];
    return matches.length===1 && g && g.expires>now && (!projectId || projectId===g.projectId) ? g : null;
  }catch{return null;}
}
export type Activation=NonNullable<ReturnType<typeof activation>>;

export function writeLayer(grant:Activation|null):PolicyLayer{
  if(!grant?.writes) return FIRST_INTEGRATION_LAYER;
  return {...FIRST_INTEGRATION_LAYER,id:"confirmed-jira",modes:{...FIRST_INTEGRATION_LAYER.modes,
    post_comment:"require_approval",create_issue:"require_approval",convert_private_task:"require_approval",
    change_assignee:"require_approval",change_priority:"require_approval",change_due:"require_approval",
    transition:"require_approval"}};
}
