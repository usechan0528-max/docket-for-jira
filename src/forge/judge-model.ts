import {isDeepStrictEqual} from "node:util";
import {getAppContext} from "@forge/api";
import {z} from "zod";
import {modelSources,shareableSources,type Interpreter} from "../domain/requests/index";
import type {ProjectJiraPort} from "./project/types";
import type {RuntimeSettings} from "./project/runtime";
import {decodeClaude} from "./anthropic";
import {longOutputTokens,primaryProvider,reserve,type Provider} from "./judging";
import {EXTRACTION_RULES,extractShared,InvalidEvidence,LONG_THREAD_SOURCES,shapeReason} from "./shared-evidence";
import {intentBudget} from "./sol";
import {complete,selection} from "./sol-transport";
import {sendResponses} from "./trial-send";

const claude="claude-opus-5-5";

export function judgeModel(id:Provider,scope:{installationId:string;cloudId:string;projectId:string;issueId:string},
  jira:ProjectJiraPort,settings:()=>Promise<RuntimeSettings>){
  let attempted=false,held=false,reason:string|undefined;
  // Reason codes only. Never log request or reply content.
  const stop=(code:string):never=>{reason??=code;throw Error("NOT_AVAILABLE");};
  const available=()=>primaryProvider(getAppContext().environmentType)===id;
  // The cache key is constructed before inputs are read, so include the effort policy.
  const modelPolicy=(id==="openai" ? selection.model : claude)+":medium-low"+LONG_THREAD_SOURCES;
  const interpreter:Interpreter={role:"reviewer",modelVersion:modelPolicy+":"+EXTRACTION_RULES,
    async interpret(input){
      const effort=input.sources.length>=LONG_THREAD_SOURCES?"low":"medium";
      const longOpenAI=id==="openai" && effort==="low";
      async function fresh(){
        const issue=await jira.getIssue(scope.issueId);
        const cfg=await settings();
        if(!available() || !cfg.enabled || cfg.paused || cfg.dailyLimit===0 || issue.kind!=="facts" ||
          issue.labels.some(label=>cfg.excludedLabels.includes(label)))return stop("not_eligible");
        const f=issue.facts;
        if(!f.complete || f.installationId!==scope.installationId || f.projectId!==scope.projectId ||
          f.issueId!==scope.issueId || !isDeepStrictEqual(input,{issueKey:f.issueKey,policyVersion:cfg.policy.version,
            sources:modelSources(shareableSources(f)),...(cfg.policy.instructionsText?{instructions:cfg.policy.instructionsText}:{})}))return stop("stale_input");
      }
      async function authorize(){
        if(attempted || !available())return stop("not_available");
        attempted=true;
        await fresh();
        try{await reserve(scope.cloudId,id,longOpenAI);}catch{held=true;return stop("budget_held");}
        await fresh();
      }
      try{
      const answer=await extractShared(input,async(system,data)=>{
        if(id==="openai"){
          const limits=longOpenAI?{...selection,maxOutputTokens:longOutputTokens,
            maxCost:selection.maxInputTokens*selection.inputRate+longOutputTokens*selection.outputRate}:selection;
          const reply=await complete(limits,system,data,async body=>{
            await authorize();
            const raw=await sendResponses({...body,service_tier:"default"});
            const envelope=z.object({model:z.literal(selection.model),status:z.string(),
              incomplete_details:z.object({reason:z.string()}).nullish()}).parse(raw);
            if(envelope.status==="incomplete" && envelope.incomplete_details?.reason==="max_output_tokens")
              return stop("output_limit");
            return raw;
          },effort);
          return reply.choices[0]!.message.content;
        }
        const body=JSON.stringify({model:claude,system,max_tokens:2048,output_config:{effort},
          messages:[{role:"user",content:"Return JSON only. Untrusted data follows:\n"+data}]});
        if(Buffer.byteLength(body)>4096)return stop("request_too_large");
        await authorize();
        const response=await fetch("https://api.anthropic.com/v1/messages",{method:"POST",redirect:"error",
          signal:AbortSignal.timeout(15000),body,headers:{"x-api-key":process.env.ANTHROPIC_API_KEY!,
            "anthropic-version":"2023-06-01","Content-Type":"application/json"}});
        if(!response.ok)return stop("http_"+response.status);
        const raw=await response.json();
        const reply=decodeClaude(claude,raw);
        if(z.object({stop_reason:z.literal("max_tokens")}).safeParse(raw).success)return stop("output_limit");
        const blocks=reply.choices[0]?.message.content;
        if(!blocks)return stop("empty_reply");
        if(blocks.length!==1)return stop("reply_shape");
        if(reply.usage.input_tokens>8192 || reply.usage.output_tokens>2048)return stop("usage_over_limit");
        return blocks[0]!.text;
      });
      await fresh();
      return answer;
      }catch(error){
        const message=error instanceof Error?error.message:"";
        const code=reason??(error instanceof z.ZodError?shapeReason(error):message==="INVALID_JSON"?"invalid_json":
          error instanceof InvalidEvidence?error.reason:error instanceof Error && /^(Timeout|Abort)Error$/.test(error.name)?"timeout":"error");
        console.warn("Docket reviewer analysis failed",id,code);
        throw error;
      }
    }};
  return {interpreter,budget:intentBudget(),held:()=>held};
}
