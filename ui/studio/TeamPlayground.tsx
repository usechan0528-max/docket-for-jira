import React, {useEffect, useRef, useState} from "react";
import {ALL_ROLES, MAX_AI_MEMBERS_PER_TEAM, ROLES_BY_ID} from "../../src/domain/library/catalog";
import type {AgentDefinition, RoleId, TeamDefinition, TeamPlan, TeamTemplateSpec, ReportingParent} from "../../src/domain/library/types";
import {SaveButton} from "./SaveDock";
import {SkillPicker} from "./SkillPicker";

type Slot=TeamPlan["slots"][number];
type Profile=Extract<Slot,{roleId:RoleId}>;
const suggested: RoleId[]=["PM","QA Engineer","Tech Lead","Release Manager"];
const builtins=ALL_ROLES.filter(role=>role.id!=="Custom");
function defaults(roleId:RoleId):Profile {
  const role=ROLES_BY_ID.get(roleId)!;
  return {roleId,name:role.isCustom?"Custom agent":role.displayName,instructions:role.defaultInstructions,goal:role.defaultGoal,skills:role.defaultSkills};
}

function AgentBox({slot,agents,save,cancel}:{
  slot:Slot|null;agents:AgentDefinition[];
  save:(slot:Slot)=>void;cancel:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [profile,set]=useState<Profile>(slot && "roleId" in slot?slot:defaults("Custom"));
  const [link,select]=useState(slot && "agentId" in slot?slot.agentId:"");
  useEffect(()=>{dialog.current?.showModal();},[]);
  const choose=(id:RoleId)=>save({...defaults(id),...(profile.memberId?{memberId:profile.memberId}:{})});
  return <dialog ref={dialog} className="agent-settings" aria-label="Agent settings" onCancel={cancel}>
    <form className="definition-fields" onSubmit={e=>{
      e.preventDefault();
      if(link) save({agentId:link});
      else if(profile.name.trim()) save({...profile,name:profile.name.trim()});
    }}>
      <h3>Agent settings</h3>
      {!slot && <>
        <p>Choose a template to fill this box, or start with Custom.</p>
        <div className="slot-choices">{[...suggested,"Custom" as const].map(id=><button key={id} type="button" onClick={()=>choose(id)}>{id}</button>)}</div>
        <details><summary>More roles</summary><div className="slot-choices">{builtins.filter(r=>!suggested.includes(r.id)).map(r=>
          <button type="button" key={r.id} onClick={()=>choose(r.id)}>{r.displayName}</button>)}</div></details>
      </>}
      {slot && !link && <>
        <label htmlFor="box-role">Role</label>
        <select id="box-role" value={profile.roleId} onChange={e=>set({...profile,...defaults(e.target.value as RoleId)})}>
          {ALL_ROLES.map(r=><option key={r.id} value={r.id}>{r.displayName}</option>)}
        </select>
        <span>{profile.name} · {profile.skills.length} skills · {ROLES_BY_ID.get(profile.roleId)?.defaultPermissionPreset}</span>
      </>}
      {!!agents.length && <>
        <label htmlFor="box-link">Use a published agent</label>
        <select id="box-link" value={link} onChange={e=>select(e.target.value)}>
          <option value="">Team role</option>
          {agents.map(a=><option key={a.definitionId} value={a.definitionId}>{a.name} · {a.roleId}</option>)}
        </select>
      </>}
      {!link && <details className="box-options"><summary>Optional settings</summary>
        <div className="definition-fields">
          <label htmlFor="box-name">Agent name</label>
          <input id="box-name" maxLength={80} value={profile.name} onChange={e=>set({...profile,name:e.target.value})}/>
          <label htmlFor="box-goal">Goal</label>
          <textarea id="box-goal" rows={3} maxLength={1000} value={profile.goal} onChange={e=>set({...profile,goal:e.target.value})}/>
          <label htmlFor="box-instructions">Work instructions</label>
          <textarea id="box-instructions" rows={4} maxLength={2000} value={profile.instructions ?? ""} onChange={e=>set({...profile,instructions:e.target.value})}/>
          <SkillPicker skills={profile.skills} onChange={skills=>set({...profile,skills})}/>
        </div>
      </details>}
      <div className="studio-actions box-actions">
        <button type="submit" className="docket-primary" disabled={!link && !profile.name.trim()}>Save agent</button>
        <button type="button" onClick={cancel}>Cancel</button>
      </div>
    </form>
  </dialog>;
}

function Palette({disabled,drag,choose}:{disabled:boolean;drag:React.MutableRefObject<RoleId|null>;choose:(id:RoleId)=>void}) {
  const option=(id:RoleId)=><button type="button" key={id} draggable disabled={disabled}
    onDragStart={e=>{drag.current=id;e.dataTransfer.setData("text/plain",id);}}
    onDragEnd={()=>{drag.current=null;}} onClick={()=>choose(id)}>{id}</button>;
  return <aside aria-label="Role library" className="role-library">
    <strong>Agent templates</strong><small>Click or drag a role to a box.</small>
    {suggested.map(option)}{option("Custom")}
    <details><summary>More roles</summary><div className="slot-choices">
      {builtins.filter(r=>!suggested.includes(r.id)).map(r=>option(r.id))}
    </div></details>
  </aside>;
}

export function AgentCanvas({busy,names,onSave}:{busy:boolean;names:readonly string[];onSave:(p:Profile)=>void}){
  const [agent,set]=useState<Profile>();
  const [open,edit]=useState(false);
  const drag=useRef<RoleId|null>(null);
  function choose(id:RoleId){
    const profile=defaults(id);
    let name=profile.name;
    for(let i=2;names.some(n=>n.toLowerCase()===name.toLowerCase());i++)name=profile.name+" ("+i+")";
    set({...profile,name});
  }
  return <section className="team-playground" aria-label="Agent Playground">
    <div className="team-workbench">
      <Palette disabled={false} choose={choose} drag={drag}/>
      <div className="org-viewport">
        <h3>Agent Playground</h3>
        <div className="org-scroll solo">
          <button type="button" className="agent-box" data-empty={!agent} aria-label={agent?"Edit "+agent.name:"Configure agent"}
            onClick={()=>edit(true)} onDragOver={e=>{if(drag.current)e.preventDefault();}}
            onDrop={e=>{e.preventDefault();if(drag.current)choose(drag.current);drag.current=null;}}>
            <strong>{agent?.name ?? "+ Configure agent"}</strong>
            <span>{agent?agent.roleId+" · "+agent.skills.length+" skills":"Choose a template or Custom"}</span>
            {agent && <small>{agent.goal}</small>}
          </button>
        </div>
        <small>Click the box to change the name, goal, instructions or skills.</small>
      </div>
    </div>
    <form onSubmit={e=>{e.preventDefault();if(agent && !busy)onSave(agent);}}>
      <SaveButton active={!!agent} disabled={!agent || busy} label="Save agent changes">Save agent draft</SaveButton>
    </form>
    {open && <AgentBox slot={agent ?? null} agents={[]} cancel={()=>edit(false)} save={s=>{
      if("roleId" in s){if(!agent && s.name===defaults(s.roleId).name && s.goal===defaults(s.roleId).goal && s.skills===defaults(s.roleId).skills)choose(s.roleId);else set(s);}
      edit(false);
    }}/>}
  </section>;
}

export function TeamPlayground({team,agents,suggestedName,busy,onSave,onCancel,template}:{
  team:TeamDefinition|null;agents:AgentDefinition[];suggestedName:string;busy:boolean;template:TeamTemplateSpec|undefined;
  onSave:(name:string,purpose:string,plan:TeamPlan)=>void;onCancel:()=>void;
}) {
  const [name,setName]=useState(team?.name ?? suggestedName);
  const [purpose,setPurpose]=useState(team?.purpose ?? template?.description ?? "");

  const [slots,set]=useState<(Slot|null)[]>(()=>team?.members.map(m=>m.profile || m.agentId.startsWith("tpl-")?
    {...defaults(m.roleId),...m.profile,roleId:m.roleId,memberId:m.agentId}:{agentId:m.agentId}) ?? template?.members.map(m=>defaults(m.roleId)) ?? []);
  const [leader,lead]=useState<TeamPlan["leader"]>(()=>(team ?? template)?.leaderMode==="leaderless"?"none":
    team?.leaderMode==="ai_leader"?team.members.findIndex(m=>m.agentId===team.leaderAgentId):template?.leaderMode==="ai_leader"?template.members.findIndex(m=>m.roleId===template.leaderRoleId):"me");
  const [open,edit]=useState<number|null>(null);
  const [dirty,touch]=useState(!!template);
  const [scale,zoom]=useState(100);
  const [parents,setParents]=useState<ReportingParent[]>(()=>team?.members.map(m=>{
    if(m.reportsTo===undefined || m.agentId===team.leaderAgentId)return null;
    const index=team.members.findIndex(other=>other.agentId===m.reportsTo);
    return index<0?"none":index;
  }) ?? []);
  const [notice,announce]=useState("");
  const moving=useRef<number|null>(null);
  const [over,hover]=useState<number|null>(null);
  const swapping=useRef(false);
  const drag=useRef<RoleId|null>(null);
  const full=slots.length>=MAX_AI_MEMBERS_PER_TEAM;
  const valid=!!name.trim() && slots.length>0 && slots.every(Boolean);
  const identify=(slot:Slot)=>"roleId" in slot?slot:agents.find(a=>a.definitionId===slot.agentId);
  const label=(slot:Slot)=>identify(slot)?.name ?? "Unavailable agent";
  const leadName=typeof leader==="number" && slots[leader]?label(slots[leader]!):leader==="me"?"You":"";
  function parentOf(i:number):number|"me"|null {
    if(!slots[i] || i===leader || parents[i]==="none")return null;
    const target=parents[i] ?? leader;
    return target==="none" ? null : target;
  }
  function chooseLeader(value:TeamPlan["leader"]){
    setParents(slots.map((_,i)=>i===value || parents[i]===value?null:parents[i] ?? null));
    lead(value);touch(true);announce("");
  }
  function connect(child:number,parent:ReportingParent){
    if(child===leader){announce("Choose a different team lead before linking this agent.");return;}
    let cursor=parent;
    while(typeof cursor==="number"){
      if(cursor===child){announce("This link would create a reporting loop. Choose another agent.");return;}
      cursor=parents[cursor] ?? null;
    }
    setParents(slots.map((_,i)=>i===child?(parent===leader?null:parent):parents[i] ?? null));
    touch(true);
    const target=typeof parent==="number"?label(slots[parent]!):parent==="none"?"":leadName;
    announce(target?label(slots[child]!)+" now reports to "+target+".":"Reporting link removed.");
  }
  function finishDrag(){moving.current=null;hover(null);swapping.current=false;}
  function drop(i:number){
    const j=moving.current;
    if(j!==null && j!==i && (swapping.current || !slots[i])){
      const swap=(n:number)=>n===i?j:n===j?i:n;
      set(slots.map((_,k)=>slots[swap(k)]!));
      setParents(slots.map((_,k)=>{
        const target=parents[swap(k)] ?? null;
        return typeof target==="number"?swap(target):target;
      }));
      if(typeof leader==="number")lead(swap(leader));
      touch(true);announce("Boxes reordered.");
    }else if(j!==null) connect(j,i);
    else if(!slots[i] && drag.current)place(i,defaults(drag.current));
    finishDrag();drag.current=null;
  }
  function place(i:number,slot:Slot){
    const next=[...slots];
    if("name" in slot && !slots[i]){
      const base=slot.name;
      let candidate=base;
      for(let n=2;slots.some(s=>s && label(s)===candidate);n++)candidate=base+" ("+n+")";
      slot={...slot,name:candidate};
    }
    next[i]=slot; set(next);edit(null);touch(true);
  }
  function remove(i:number){
    const detached=parents.filter(p=>p===i).length;
    setParents(slots.map((_,j)=>parents[j] ?? null).filter((_,j)=>j!==i).map(p=>
      typeof p!=="number"?p:p===i?null:p>i?p-1:p));
    announce(detached?"Direct reports now follow the team default.":"");
    set(slots.filter((_,j)=>i!==j));touch(true);
    if(typeof leader==="number" && leader>=i)lead(leader===i?"me":leader-1);
  }
  function port(i:number|"me",title:string,outgoing:boolean){
    return <span className={outgoing?"report-port send":"report-port receive"} role="img"
      aria-label={(outgoing?"Send reports from ":"Receive reports at ")+title}
      title={outgoing?"Drag to the agent who receives this report":"Drop here to receive reports"}
      draggable={i!=="me" && i!==leader}
      onDragStart={e=>{
        if(typeof i!=="number" || i===leader)return;
        moving.current=i; swapping.current=false;
        e.dataTransfer.setData("text/plain",title);

      }}
      onDragEnd={()=>{if(moving.current!==null)announce("");finishDrag();}}
      onDragOver={e=>{if(moving.current!==null){e.preventDefault();hover(i==="me"?-1:i);}}}
      onDragLeave={()=>hover(null)}
      onDrop={e=>{
        e.preventDefault();e.stopPropagation();
        if(moving.current!==null)connect(moving.current,i==="me"?null:i);
        finishDrag();
      }}/>;
  }
  function card(slot:Slot|null,i:number) {
    const agent=slot && identify(slot);
    const title=slot?label(slot):"";
    const parent=parentOf(i);
    const manager=parent==="me"?"You":parent===null?"":label(slots[parent]!);
    return <div key={i} className="org-node" data-target={over===i}>
      {manager && <span className="report-link" role="img" aria-label={title+" reports to "+manager}/>}
      <button type="button" className="agent-box" data-empty={!slot} aria-haspopup="dialog"
        aria-label={slot?"Edit "+title:"Configure agent "+(i+1)}
        draggable={!!slot} onDragStart={e=>{swapping.current=e.shiftKey;moving.current=i;e.dataTransfer.setData("text/plain",title);}}
        onDragEnd={finishDrag}
        onDragOver={e=>{if((!slot && drag.current) || moving.current!==null){e.preventDefault();hover(i);}}}
        onDragLeave={()=>hover(null)}
        onDrop={e=>{e.preventDefault();e.stopPropagation();drop(i);}}
        onClick={()=>edit(i)}>
        <strong>{slot?title:"+ Configure agent"}</strong>
        {!agent ? <span>Choose a role or drop one here</span> : <>
          {agent.roleId!==title && <span>{agent.roleId}</span>}
          {agent.roleId==="Work Coach" && <small>Consent required</small>}
        </>}
        {slot && "skills" in slot && <small>{slot.skills.length} skills</small>}
      </button>
      {slot && leader!==i && <select aria-label={"Report recipient for "+title} value={parents[i] ?? "default"}
        onChange={e=>{
          const v=e.currentTarget.value;
          connect(i,v==="default"?null:v==="none"?"none":Number(v));
        }}>
        <option value="default">{leadName?"To "+leadName:"Team default"}</option>
        {slots.map((other,j)=>other && j!==i && j!==leader && <option key={j} value={j}>To {label(other)}</option>)}
        <option value="none">No report</option>
      </select>}
      {slot && leader!==i && port(i,title,true)}
      {slot && port(i,title,false)}
      <div className="node-tools">
        {slot && leader!==i && <button type="button" aria-label={"Make "+title+" team lead"} onClick={()=>chooseLeader(i)}>Make lead</button>}
        <button type="button" aria-label={"Remove "+(title || "slot "+(i+1))} onClick={()=>remove(i)}>×</button>
      </div>
    </div>;
  }
  const reports=(index:number|"me")=>slots.flatMap((_,j)=>parentOf(j)===index?[j]:[]);
  // Every leaf occupies one equal-width column. Each manager sits at its subtree midpoint.
  function columns(index:number):number {
    return reports(index).reduce((total,id)=>total+columns(id),0) || 1;
  }
  function branch(index:number|"me"):React.ReactNode{
    const children=reports(index);
    const widths=children.map(columns);
    const total=widths.reduce((a,b)=>a+b,0);
    return <div className="org-branch" key={index}>
      {index===leader ? <div className="org-root"><strong>{index==="me"?"You · Team lead":"Team lead"}</strong>
        {typeof index==="number" ? card(slots[index]!,index) : port("me","You",false)}</div> : typeof index==="number" && card(slots[index]!,index)}
      {!!children.length && <div className="org-peers linked">
        <svg className="report-lines" viewBox={`0 0 ${total*2} 100`} preserveAspectRatio="none" aria-hidden="true">
          {widths.map((width,i)=>{
            const x=2*widths.slice(0,i).reduce((a,b)=>a+b,0)+width;
            return <path key={children[i]} data-child={i} vectorEffect="non-scaling-stroke"
              d={`M ${x} 100 C ${x} 36 ${total} 64 ${total} 0`}/>;
          })}
        </svg>
        {children.map(branch)}
      </div>}
    </div>;
  }
  function assignRole(id:RoleId){
    const empty=slots.indexOf(null);
    if(empty>=0 || !full)place(empty<0?slots.length:empty,defaults(id));
  }
  return <section className="team-playground" aria-label="Team Playground">
    <div className="studio-header"><h2>Team Playground</h2><span>{name}</span></div>
    <form className="definition-fields" onChange={()=>touch(true)} onSubmit={e=>{
      e.preventDefault();
      if(valid && !busy)onSave(name.trim(),purpose.trim(),{leader,parents:slots.map((_,i)=>parents[i] ?? null),slots:slots.filter((s):s is Slot=>!!s)});
    }}>
      <div className="studio-actions">
        <button type="button" className="docket-primary" disabled={full} onClick={()=>{set([...slots,null]);touch(true);}}>Add Agent</button>
        <span>{slots.filter(Boolean).length} of {MAX_AI_MEMBERS_PER_TEAM} agents</span>
        {slots.length>0 && <label>Team lead <select value={leader} onChange={e=>{
          const v=e.target.value;chooseLeader(v==="me"||v==="none"?v:Number(v));
        }}><option value="me">You</option><option value="none">No leader</option>
          {slots.map((s,i)=>s && <option key={i} value={i}>{label(s)}</option>)}</select></label>}
      </div>
      <div className="team-workbench">
        <Palette disabled={!slots.length || (full && !slots.includes(null))} drag={drag} choose={assignRole}/>
        <div className="org-viewport">
          <div className="studio-actions">
            <strong>Reporting structure</strong>
            <button type="button" aria-label="Zoom out" disabled={scale<=50} onClick={()=>zoom(scale-10)}>−</button>
            <button type="button" aria-label="Reset zoom" onClick={()=>zoom(100)}>{scale}%</button>
            <button type="button" aria-label="Zoom in" disabled={scale>=140} onClick={()=>zoom(scale+10)}>+</button>
          </div>
          <small>Drag the top dot of an agent to the bottom dot of its manager. Shift-drag a box to swap positions.</small>
          <div role="status" className="link-feedback">{notice}</div>
          <div className="org-scroll" tabIndex={0} role="region" aria-label="Team canvas"
            onDragOver={e=>{if(drag.current)e.preventDefault();}} onDrop={e=>{
              if(drag.current){e.preventDefault();assignRole(drag.current);drag.current=null;}
            }}>
            {!slots.length ? <div className="empty-team">Select Add Agent to place your first empty box.</div> :
            <div className="org-board" style={{zoom:scale/100}}>
              {leader!=="none" && branch(leader)}
              {slots.map((_,i)=>i!==leader && parentOf(i)===null && branch(i))}
            </div>}
          </div>
          <small>Reporting settings control when reports are sent.</small>
        </div>
      </div>
      <details className="box-options"><summary>Optional settings</summary>
        <div className="definition-fields">
          <label htmlFor="play-team">Team name</label>
          <input id="play-team" value={name} maxLength={255} onChange={e=>setName(e.target.value)}/>
          <label htmlFor="play-purpose">Team purpose</label>
          <textarea id="play-purpose" rows={2} maxLength={4000} value={purpose} onChange={e=>setPurpose(e.target.value)}/>
        </div>
      </details>
      <div className="studio-actions">
        <SaveButton active={dirty && valid} label="Save playground changes" disabled={busy || !valid || !dirty}>Save team draft</SaveButton>
        <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        {slots.includes(null) && <span>Configure or remove each empty box to save.</span>}
      </div>
    </form>
    {open!==null && <AgentBox slot={slots[open] ?? null}
      agents={agents.filter(a=>!slots.some((s,i)=>i!==open && s && "agentId" in s && s.agentId===a.definitionId))}
      save={slot=>place(open,slot)} cancel={()=>edit(null)}/>}
  </section>;
}
