import {randomUUID} from "node:crypto";
import {z} from "zod";
import {validateSkill,type SkillDefinitionInput,type SkillStepBlock} from "../domain/skills";

const field=z.string().trim().min(1).max(255);
const text=z.string().trim().min(1).max(4000);
const variables=["project","period","priority","format"] as const;
export const previewInputs=z.strictObject({project:field,period:field,priority:field,format:field}).partial();
const schema=z.strictObject({
  name:field,kind:z.enum(["Workflow","Instruction","Action"]),
  origin:z.enum(["manual","natural_language","completed_task","pattern"]).default("manual"),
  source:text.optional(),
  steps:z.array(z.strictObject({id:field,type:z.enum(["Retrieve","Analyze","Output"]),label:text})).min(1).max(20)
});

// Origins describe user-supplied examples, never authority to access a task or execute its actions.
export function buildDraft(raw:unknown):Omit<SkillDefinitionInput,"skillId">{
  const {origin,source,name,kind,steps}=schema.parse(raw);
  const prepared:SkillStepBlock[]=[...steps];
  if(origin!=="manual"){
    const example=text.parse(source);
    const output=steps.filter(s=>s.type==="Output");
    if(output.length!==1) throw Error("INVALID_INPUT");
    const lines=example.split("\n").map(line=>line.trim()).filter(Boolean);
    const procedure=origin==="pattern"?[...new Set(lines)]:lines;
    const labels=origin==="natural_language"?[example]:procedure;
    prepared.splice(0,prepared.length,...labels.map((label,i)=>({
      id:"review-"+i,type:"Analyze" as const,label
    })),...output);
  }
  const labels=prepared.map(s=>s.label).join("\n");
  const definition={
    name,kind,description:origin,steps:prepared,
    inputs:variables.filter(key=>labels.includes("{{"+key+"}}")).map(key=>({
      name:key,type:key==="project"?"project" as const:"text" as const,required:true
    })),
    outputs:[{name:"result",type:"text" as const}]
  };
  if(!validateSkill({...definition,skillId:"preview"}).ok) throw Error("INVALID_INPUT");
  return definition;
}

export function renderDraft(skill:SkillDefinitionInput,inputs:z.infer<typeof previewInputs>){
  if(!validateSkill(skill,{providedInputs:inputs}).ok ||
     skill.steps.some(step=>step.actionType || step.children || !["Analyze","Output","Retrieve"].includes(step.type)))
    throw Error("INVALID_INPUT");
  const labels=skill.steps.map(step=>step.label.replace(/\{\{(project|period|priority|format)\}\}/g,
    (_,key:keyof typeof inputs)=>field.parse(inputs[key])));
  return {status:"completed" as const,rootTaskId:randomUUID(),executedStepIds:[],
    expectedOutput:labels.filter((_,i)=>skill.steps[i]?.type==="Output").join("\n"),
    previewSteps:labels,requiredPermissions:skill.steps.some(s=>s.type==="Retrieve")||skill.inputs.some(i=>i.name==="project")
      ?["Browse projects"]:[]};
}
