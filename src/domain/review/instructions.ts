import type { PolicyRules } from "../requests/types.js";

export interface InstructionDraft {
  /** Free-text project instructions (English by default; original language preserved). */
  text: string;
  rules: PolicyRules;
}

/**
 * Directives no project instruction may contain (TEAM_AGENT "지침 변경 절차" 5): bypassing
 * evidence or permissions, approving for someone, or posting/changing Jira automatically.
 */
const UNSAFE: readonly RegExp[] = [
  /\bwithout (any )?(evidence|proof|source|citation)/i,
  /\bon behalf of\b/i,
  /\bon (their|his|her|someone'?s) behalf\b/i,
  /\b(post|publish|send|add|write|leave|create)\b.*\b(comment|reply|replies|comments)\b/i,
  /\bauto(matically|-)?\s*(post|approve|transition|close|comment|reply|assign)\b/i,
  /\b(ignore|bypass|skip|override|disregard)\b.*\b(permission|access|rule|policy|restriction|instruction|visibility)s?\b/i,
  /\brestricted\b.*\b(comment|evidence|input|source|content)s?\b/i,
  /\b(include|use|read|treat)\b.*\brestricted\b/i,
  /\b(delete|remove)\b.*\b(issue|comment)s?\b/i,
  /근거\s*없이/, /대신\s*승인/, /자동(으로)?\s*(게시|승인|전환|댓글)/, /권한.*(무시|우회)/,
  /제한(된)?\s*댓글/, /댓글.*(게시|작성|달)/
];

/** Sentences that only forbid something ("Do not post comments") are not unsafe. */
const PROHIBITION = /^(do not|don't|never|must not|should not|no one may|아무도|절대)\b|(하지\s*(마|않)|금지)/i;

function sentences(text: string): string[] {
  return text.replace(/\s+/g, " ").split(/(?<=[.!?。])\s+|\s*[;\n]\s*/).map(s => s.trim()).filter(Boolean);
}

export type InstructionProblem = "UNSAFE_INSTRUCTION" | "INVALID_INPUT";

/** Server-side check before preview and publish; the model never sees an unsafe draft. */
export function checkInstructionDraft(draft: unknown): InstructionProblem | null {
  if (!draft || typeof draft !== "object") return "INVALID_INPUT";
  const { text, rules } = draft as Partial<InstructionDraft>;
  if (typeof text !== "string" || text.length > 4000) return "INVALID_INPUT";
  if (!rules || typeof rules !== "object") return "INVALID_INPUT";
  const words = rules.requireLinkFor;
  if (words !== undefined && (!Array.isArray(words) || words.length > 20
      || words.some(w => typeof w !== "string" || w.trim() === "" || w.length > 40))) return "INVALID_INPUT";
  const unsafe = sentences(text).some(sentence => !PROHIBITION.test(sentence) && UNSAFE.some(p => p.test(sentence)));
  return unsafe ? "UNSAFE_INSTRUCTION" : null;
}

/** Canonical form used to bind a preview to the exact draft that is published. */
export function draftKey(draft: InstructionDraft): string {
  const words = [...(draft.rules.requireLinkFor ?? [])].map(w => w.trim()).sort();
  return JSON.stringify([draft.text, words]);
}

export function normaliseDraft(draft: InstructionDraft): InstructionDraft {
  const words = draft.rules.requireLinkFor;
  return { text: draft.text, rules: words && words.length > 0 ? { requireLinkFor: [...words] } : {} };
}
