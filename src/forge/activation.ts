import {writeEnvironment} from "./write-build";
import {getAppContext} from "@forge/api";
import {z} from "zod";
import {FIRST_INTEGRATION_LAYER,type PolicyLayer} from "../domain/policy";

const grants=z.array(z.strictObject({
  installationId:z.string().min(1),projectId:z.string().regex(/^[1-9]\d*$/),key:z.enum(["DVD","DVQ","PAY"]),
  persistentReviews:z.literal(true).optional(),expires:z.number().int().positive().optional(),
  writes:z.number().int().min(0).max(20),guardian:z.boolean()
}).refine(g=>g.key!=="PAY" || (!g.guardian && g.expires!==undefined))).max(2);

const judging=z.strictObject({
  installationId:z.string().min(1),projectId:z.string().regex(/^[1-9]\d*$/),key:z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  writes:z.number().int().min(0).max(20).default(0),
  submittedAt:z.number().int().positive(),expires:z.number().int().positive()
});
export function submission(raw:string,site:string,project:string|undefined,now:number){
  try{
    const entry=judging.parse(JSON.parse(raw));
    if(entry.installationId!==site || entry.projectId!==project || now<entry.submittedAt || now>=entry.expires) return null;
    const readOnly=process.env.DOCKET_READ_ONLY_REVIEW==="true";
    const writes=writeEnvironment==="PRODUCTION" && !readOnly ? entry.writes : 0;
    return {...entry,judging:true as const,writes,guardian:!readOnly,reviews:true};
  }catch{return null;}
}

export function activation(installationId:string,projectId?:string,environment?:string,now=Date.now(),
  source=process.env.DOCKET_ACTIVATION){
  const judge=process.env.DOCKET_JUDGING;
  if(!source && !judge) return null;
  try{
    const env=(environment ?? getAppContext().environmentType).toUpperCase();
    if(env==="PRODUCTION" && judge) return submission(judge,installationId,projectId,now);
    if(env!=="DEVELOPMENT" || !source) return null;
    const matches=grants.parse(JSON.parse(source)).filter(g=>g.installationId===installationId);
    const g=matches[0];
    if(matches.length!==1 || !g || (projectId && projectId!==g.projectId)) return null;
    // Legacy development entries may still carry expires and persistentReviews.
    const readOnly=process.env.DOCKET_READ_ONLY_REVIEW==="true";
    const demo=g.key==="PAY";
    if(demo && (!g.expires || g.expires<=now)) return null;
    const writes=readOnly || writeEnvironment!=="DEVELOPMENT" || !g.writes ? 0 :
      demo ? g.writes : Number.MAX_SAFE_INTEGER;
    return {...g,expires:demo ? g.expires! : null,judging:false as const,reviews:g.guardian,
      guardian:!readOnly && g.guardian,writes};
  }catch{return null;}
}
export type Activation=NonNullable<ReturnType<typeof activation>>;

// Development uses monetary budgets. Production retains its call ceilings.
export function modelBudget(judging:boolean,guardian=false) {
  const cost=guardian?500000:judging?80000000:4000000;
  return judging?{cost,calls:guardian?20:80000}:{cost};
}

// Global Jira actions have no project context. Resolve only the server-configured
// project and leave other routes subject to the original project check.
export function globalWriteGrant(installationId:string,environment?:string,now=Date.now()){
  try {
    const env=(environment ?? getAppContext().environmentType).toUpperCase();
    const project=env==="PRODUCTION" ? judging.parse(JSON.parse(process.env.DOCKET_JUDGING ?? "null")).projectId : undefined;
    const grant=activation(installationId,project,env,now);
    return grant?.writes ? grant : null;
  } catch { return null; }
}

export function judgingLimit(grant:Activation|null){
  return grant?.judging?[{scope:"installation",period:"lifetime" as const,cost:80000000}]:[];
}

// This gate exposes user-confirmed actions only. It never grants model or Guardian access.
export function writeAccess(installationId:string,projectId?:string){
  if(!installationId) return null;
  if(writeEnvironment==="PRODUCTION" && process.env.DOCKET_JUDGING===undefined){
    try{
      const start=Number(process.env.DOCKET_JUDGE_START);
      const expires=start+60*86400000;
      const now=Date.now();
      const limit=process.env.DOCKET_JUDGE_WRITES;
      if(getAppContext().environmentType.toUpperCase()!=="PRODUCTION" ||
        process.env.DOCKET_READ_ONLY_REVIEW==="true" || !Number.isSafeInteger(start) || start<=0 ||
        now<start || now>=expires || !limit || !/^(?:[1-9]|1[0-9]|20)$/.test(limit)) return null;
      return {reviewer:true as const,installationId,projectId,key:undefined,writes:Number(limit),expires};
    }catch{return null;}
  }
  const scoped=projectId ? activation(installationId,projectId) : globalWriteGrant(installationId);
  return scoped?.writes ? {...scoped,reviewer:false as const} : null;
}

export function writeLayer(grant:{writes:number}|null):PolicyLayer{
  if(!grant?.writes) return FIRST_INTEGRATION_LAYER;
  return {...FIRST_INTEGRATION_LAYER,id:"confirmed-jira",modes:{...FIRST_INTEGRATION_LAYER.modes,
    post_comment:"require_approval",create_issue:"require_approval",convert_private_task:"require_approval",
    change_assignee:"require_approval",change_priority:"require_approval",change_due:"require_approval",
    transition:"require_approval"}};
}
