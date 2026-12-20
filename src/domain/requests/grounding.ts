import type {RequestCandidate,RequestKind} from "./types.js";

/** Only the caller's sanitised source is searched. Do not guess between two possible sentences. */
export function citedSentence(text:string, anchor:string):string | undefined {
  if(!anchor.trim()) return;
  const matches=text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/u).filter(s=>s.includes(anchor));
  return matches.length===1 ? matches[0]!.trim() : undefined;
}

// A period can be sentence punctuation or part of a release number.
export function containsVersion(sentence:string,version:string):boolean {
  const tokens=sentence.match(/[\p{L}\p{N}]+(?:[._+-][\p{L}\p{N}]+)*/gu)??[];
  return tokens.some(token=>token===version || (token==="v"+version && /^\d/.test(version)));
}

export function explicitVersions(sentence:string):string[] {
  const text=sentence.replace(/https?:\/\/\S+|@\[[^\]]+\]/gi," ");
  // Keep the exact spelling for later comparisons, including a leading v.
  const pattern=/\b(?:(?:builds?|versions?|releases?)\s+(v?\d+(?:\.\d+)*)|(v\d+(?:\.\d+)*|\d+(?:\.\d+)+))((?:[-+][\w-]+(?:\.[\w-]+)*)?)\b(?!%)/gi;
  return [...new Set(Array.from(text.matchAll(pattern),m=>(m[1]??m[2]!)+m[3]!))];
}

export function explicitDeadline(sentence:string):string|undefined {
  const dates=new Set(Array.from(sentence.matchAll(/\b(?:by|due(?: on)?|before|deadline:?)\s+(\d{4}-\d{2}-\d{2})\b/gi),m=>m[1]!));
  return dates.size===1?[...dates][0]:undefined;
}

// English labels can paraphrase the request. Require at least one shared content
// word, without treating account aliases, articles or a bare cross-reference as proof.
const filler=new Set("the this that these those your their our please can could would will should must need for from into with and but not are was were how when what why which there about before after provide confirm send share post give".split(" "));
function words(s:string) {
  const tokens=s.toLowerCase().replace(/@\[[^\]]+\]/g,"").match(/[a-z0-9]+/g)??[];
  return tokens.filter(w=>w.length>=2 && !filler.has(w)).map(w=>
    w.startsWith("approv")?"approv":w.startsWith("decid")?"decision":w.replace(/s$/,""));
}

export function supportedRequest(sentence:string,label:string):boolean {
  if(!label.trim() || /^(?:see|refer to|cf\.?)\s+(?:[A-Z][\w]*-\d+|https?:\/\/\S+)[.!]?$/i.test(sentence)) return false;
  // The deliverable is in English even when the source is not.
  if(/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(sentence)) return true;
  const terms=new Set(words(sentence));
  return words(label).some(word=>terms.has(word));
}

/** Asking about an existing approval does not request a new approval. In a
 * compound instruction, classify the confirmation separately from the decision. */
export function groundedKind(quote:string,label:string,kind:RequestKind):RequestKind {
  if(/\b(?:does|is)\b[^?!]*\bapproval\s+(?:still\s+)?(?:stand|valid|in effect)\s*\?$/i.test(quote)
    && !/\b(?:approve|authorize|grant)\b/i.test(quote))return "answer";
  if((kind==="review" || kind==="action") && /\bplease confirm\b/i.test(quote)
    && !/\b(?:review|approv\w*|decid\w*|decision|sign[ -]?off)\b/i.test(label))return "answer";
  return kind;
}

/** A release gate can contain several independent asks. Count those deliverables,
 * not an additional unassigned hold, headline or traffic schedule. */
export function isPlanContext(candidate:RequestCandidate):boolean {
  const {quote,deliverable,assignment}=candidate;
  if(assignment!=="unknown" || /@\[|\?|\b(?:please|kindly)\b/i.test(quote)) return false;
  if(/^decision (?:needed|required) (?:before|by|for)\b/i.test(quote)) return true;
  if(/^(?:start|begin|roll out|launch) (?:with|at|to) \d+(?:\.\d+)?%/i.test(quote)
      && /\bafter \d+ (?:minutes?|hours?|days?)\b/i.test(quote)) return true;
  const condition=/^(?:hold|pause|keep)\b.*?\buntil\s+(.+)/i.exec(quote)?.[1];
  if(!condition)return false;
  if(/\b(?:hold|pause|delay|suspend|postpone|defer|block)\b/i.test(deliverable))return true;
  // A system reaching a state or the writer's own future sign-off is a
  // condition for lifting the hold. Preserve requests for concrete artifacts.
  return condition.split(/\s+and\s+|,\s*/i).some(clause=>
    (/^(?:both|all|each|every)\s+[\w-]+\s+(?:pass|fail|accept|reject|reach|return|become|are|is)\b/i.test(clause)
      && supportedRequest(clause,deliverable)) ||
    (/^I\s+(?:sign off|approve|authorize)\b/i.test(clause) && /\b(?:sign[ -]?off|approv\w*|authoriz\w*)\b/i.test(deliverable)));
}
