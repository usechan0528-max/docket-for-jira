export async function transmit(body:object) {
  const {getAppContext}=await import("@forge/api");
  if(getAppContext().environmentType!=="DEVELOPMENT")throw Error("DISABLED");
  return sendResponses(body);
}

export async function sendResponses(body:object) {
  if(!process.env.OPENAI_API_KEY)throw Error("DISABLED");
  const {fetch}=await import("@forge/api");
  const res=await fetch("https://api.openai.com/v1/responses",{method:"POST",redirect:"error",
    signal:AbortSignal.timeout(15000),headers:{"Content-Type":"application/json",
      Authorization:"Bearer "+process.env.OPENAI_API_KEY},body:JSON.stringify(body)});
  if(!res.ok){
    console.warn("Sol HTTP status",res.status);
    throw Error("NOT_AVAILABLE");
  }
  return res.json();
}
