import React, {createContext, useContext, useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";

const Dock = createContext<HTMLDivElement | null>(null);

export function SaveDock({children}:{children:React.ReactNode}) {
  const [target,setTarget]=useState<HTMLDivElement|null>(null);
  return <Dock.Provider value={target}>
    <div className="studio-content">{children}</div>
    <div ref={setTarget} className="studio-save-dock" aria-label="Unsaved changes"/>
  </Dock.Provider>;
}

/** Submit the original form so validation, busy guards and version checks stay in one place. */
export function SaveButton({children,active,disabled,label,afterSave}:{
  children:React.ReactNode; active:boolean; disabled?:boolean|undefined; label:string; afterSave?:string;
}) {
  const dock=useContext(Dock);
  const ref=useRef<HTMLButtonElement>(null);
  const [away,setAway]=useState(false);
  useEffect(()=>{
    const button=ref.current;
    if (!button || !dock || !active) {setAway(false);return;}
    const observer=new IntersectionObserver(([entry])=>setAway(!entry?.isIntersecting),{rootMargin:"0px 0px -16px 0px"});
    observer.observe(button);
    return ()=>observer.disconnect();
  },[active,dock]);
  return <>
    <button type="submit" ref={ref} disabled={disabled} className="docket-primary">{children}</button>
    {dock && active && away && createPortal(
      <button type="button" disabled={disabled} className="docket-primary" onClick={()=>{
        const button=ref.current;
        if(!button || button.disabled) return;
        button.form?.requestSubmit(button);
        if(afterSave) document.getElementById(afterSave)?.scrollIntoView({block:"center"});
      }}>{label}</button>,dock)}
  </>;
}
