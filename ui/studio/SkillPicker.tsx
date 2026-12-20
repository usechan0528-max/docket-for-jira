import React from "react";
import { BASE_SKILLS, MAX_SKILLS_PER_AGENT } from "../../src/domain/library/catalog";

export function SkillPicker({skills,onChange}:{skills:readonly string[];onChange:(next:string[])=>void}) {
  const options = [...BASE_SKILLS].sort((a,b)=>a.categoryCode.localeCompare(b.categoryCode));
  return <details className="skill-picker">
    <summary>Agent skills · {skills.length} selected</summary>
    <p>Choose up to {MAX_SKILLS_PER_AGENT} built-in skills. Permissions stay the same.</p>
    {[...new Set(options.map(s=>s.categoryCode))].map(code=>{
      const group=options.filter(s=>s.categoryCode===code);
      return <fieldset key={code}><legend>{group[0]?.categoryName}</legend>
        {group.map(({id,name,description})=>{
          const checked=skills.includes(name);
          return <label key={id} title={description}>
            <input type="checkbox" value={name} checked={checked} disabled={!checked && skills.length>=MAX_SKILLS_PER_AGENT}
              onChange={()=>onChange(checked?skills.filter(s=>s!==name):[...skills,name])}/>
            {name}
          </label>;
        })}
      </fieldset>;
    })}
  </details>;
}
