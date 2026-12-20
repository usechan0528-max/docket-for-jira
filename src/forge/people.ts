// Display names for the account ids a result already shows. Names come only from Jira responses read
// for the current user in this invocation, and never from a restricted or internal comment.
type Rec=Record<string,unknown>;
const rec=(v:unknown):Rec|null=>v && typeof v==="object" && !Array.isArray(v)?v as Rec:null;

function add(people:Map<string,string>,id:unknown,name:unknown){
  if(typeof id!=="string" || !id || typeof name!=="string")return;
  const clean=name.replace(/^@/,"").trim();
  if(clean && clean.length<=200 && people.size<500)people.set(id,clean);
}
function mentions(node:unknown,people:Map<string,string>,depth=0){
  const n=rec(node);
  if(!n || depth>40)return;
  const attrs=rec(n.attrs);
  if(n.type==="mention" && attrs)add(people,attrs.id,attrs.text);
  if(Array.isArray(n.content))for(const child of n.content)mentions(child,people,depth+1);
}
function person(value:unknown,people:Map<string,string>){
  const p=rec(value);
  if(p)add(people,p.accountId,p.displayName);
}

/** Accepts a raw Jira issue or comment page. Anything unexpected is ignored. */
export function collectPeople(raw:unknown,people:Map<string,string>):void{
  const root=rec(raw);
  if(!root)return;
  const fields=rec(root.fields);
  if(fields){
    person(fields.creator,people);
    mentions(fields.description,people);
  }
  if(Array.isArray(root.comments))for(const row of root.comments){
    const comment=rec(row);
    if(!comment || comment.visibility!==undefined || (comment.jsdPublic!==undefined && comment.jsdPublic!==true))continue;
    person(comment.author,people);
    mentions(comment.body,people);
  }
}

/** Copies the result, adding `names` beside `responderIds` and `displayName` beside `accountId`. */
export function withNames(data:unknown,people:ReadonlyMap<string,string>,depth=0):unknown{
  if(!people.size || depth>12)return data;
  if(Array.isArray(data))return data.map(item=>withNames(item,people,depth+1));
  const source=rec(data);
  if(!source)return data;
  const out:Rec={};
  for(const [key,value] of Object.entries(source))out[key]=withNames(value,people,depth+1);
  if(typeof source.accountId==="string" && people.has(source.accountId))out.displayName=people.get(source.accountId);
  if(Array.isArray(source.responderIds)){
    const ids=[...source.responderIds,source.requesterId,source.fulfilledBy,
      ...(Array.isArray(source.evidence)?source.evidence.map(e=>rec(e)?.authorId):[])];
    const names:Record<string,string>={};
    for(const id of ids)if(typeof id==="string" && people.has(id))names[id]=people.get(id)!;
    if(Object.keys(names).length)out.names=names;
  }
  return out;
}
