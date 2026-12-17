import { createHash } from "node:crypto";
import type { SourceBlock } from "../contracts.js";
import { z } from "zod";

const jiraId = z.string().regex(/^[1-9]\d*$/);
const date = z.string().refine(s => Number.isFinite(Date.parse(s)));
const author = z.object({ accountId: z.string().min(1) });
const issueSchema = z.object({
  id: jiraId, key: z.string().min(1),
  fields: z.object({
    project: z.object({ id: jiraId }), created: date, updated: date, creator: author,
    status: z.object({
      name: z.string().min(1), statusCategory: z.object({ key: z.enum(["new", "indeterminate", "done"]) })
    }).optional(),
    description: z.object({ type: z.literal("doc") }).passthrough().nullable()
  })
});
const pageSchema = z.object({
  startAt: z.number().int().nonnegative(), total: z.number().int().nonnegative(),
  comments: z.array(z.record(z.string(), z.unknown()))
});
const commentSchema = z.object({
  id: jiraId, author, created: date, updated: date, body: z.object({ type: z.literal("doc") }).passthrough()
});
const citationSchema = z.strictObject({
  sourceId: z.string(), revision: z.string(), authorId: z.string(),
  start: z.number().int().nonnegative(), end: z.number().int().positive(), quote: z.string().min(1)
});

export interface EvidencePort {
  issue(issueId: string): Promise<unknown>;
  comments(issueId: string, startAt: number): Promise<unknown>;
}

export interface Source {
  sourceId: string;
  kind: "description" | "comment";
  authorId: string;
  created: string;
  updated?: string;
  text: string;
  blocks: SourceBlock[];
  mentions: string[];
  references: string[];
  revision: string;
}

const unavailable = { ok: false, code: "NOT_AVAILABLE" } as const;
const incomplete = { ok: false, code: "SOURCE_INCOMPLETE" } as const;

function hash(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

// Preserve the quote/code boundary across nested ADF nodes and inline marks.
function documentFacts(value: unknown) {
  const blocks: SourceBlock[] = [];
  const mentions = new Set<string>();
  const references = new Set<string>();
  function link(url: unknown) {
    if (typeof url !== "string" || !URL.canParse(url)) return;
    const parsed = new URL(url);
    if (["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password)
      references.add(url);
  }
  function visit(raw: unknown, inherited: SourceBlock["kind"], depth: number) {
    if (depth > 40 || !raw || typeof raw !== "object") throw Error("Invalid ADF");
    const node = raw as Record<string, unknown>;
    const attrs = node.attrs as Record<string, unknown> | undefined;
    const marks = Array.isArray(node.marks) ? node.marks : [];
    const kind = inherited !== "text" ? inherited :
      node.type === "blockquote" ? "quote" :
      node.type === "codeBlock" || marks.some(m => m.type === "code") ? "code" : "text";
    function append(text: string) {
      const previous = blocks.at(-1);
      if (previous?.kind === kind) previous.text += text;
      else blocks.push({ kind, text });
    }
    if (node.type === "text" && typeof node.text === "string") {
      append(node.text);
      if (kind === "text") {
        for (const mark of marks) if (mark.type === "link") link(mark.attrs?.href);
        for (const match of node.text.matchAll(/https?:\/\/[^\s<>"']+/gi)) link(match[0]);
      }
    } else if (node.type === "hardBreak") append("\n");
    else if (node.type === "mention" && typeof attrs?.id === "string" && attrs.id) {
      if (kind === "text") mentions.add(attrs.id);
      append("@[" + attrs.id + "]");
    } else if (node.type === "inlineCard" && typeof attrs?.url === "string") {
      if (kind === "text") link(attrs.url);
      append(attrs.url);
    } else if ((node.type === "media" || node.type === "mediaInline") &&
        attrs?.type === "file" && typeof attrs.id === "string" && attrs.id) {
      if (kind === "text") references.add(attrs.id);
      append("[attachment:" + attrs.id + "]");
    } else {
      if (!Array.isArray(node.content)) throw Error("Missing ADF content");
      for (const child of node.content) visit(child, kind, depth + 1);
      if (node.type === "paragraph") append("\n");
    }
  }
  visit(value, "text", 0);
  return {
    text: blocks.map(b => b.text).join("").trimEnd(), blocks,
    mentions: [...mentions], references: [...references]
  };
}

function source(data: Omit<Source, "revision">): Source {
  return { ...data, revision: hash(data) };
}

export function verifyCitation(sources: readonly Source[], input: unknown): boolean {
  const parsed = citationSchema.safeParse(input);
  if (!parsed.success) return false;
  const { sourceId, authorId, revision, start, end, quote } = parsed.data;
  return sources.some(s => s.sourceId === sourceId && s.authorId === authorId &&
    s.revision === revision && end <= s.text.length && s.text.slice(start, end) === quote);
}

export async function collectEvidence(scope: { projectId: string; issueId: string }, port: EvidencePort,
  onIssue?: (issue: Pick<z.infer<typeof issueSchema>, "key"> & {
    status: z.infer<typeof issueSchema>["fields"]["status"]
  }) => void) {
  const { issueId, projectId } = scope;
  if (!jiraId.safeParse(projectId).success || !jiraId.safeParse(issueId).success) return unavailable;
  const readIssue = async () => {
    const raw = await port.issue(issueId);
    if (raw === null) return null;
    const issue = issueSchema.parse(raw);
    return issue.id === issueId && issue.fields.project.id === projectId ? issue : null;
  };
  try {
    const issue = await readIssue();
    if (!issue) return unavailable;
    onIssue?.({ key: issue.key, status: issue.fields.status });
    const sources: Source[] = [];
    const { description, creator, created } = issue.fields;
    // Issue updated may change for a restricted comment. Bind descriptions to content instead.
    if (description) sources.push(source({
      sourceId: "description:" + issueId, kind: "description", authorId: creator.accountId,
      created, ...documentFacts(description)
    }));

    let total: number | undefined;
    let startAt = 0;
    const seen = new Set<string>();
    do {
      const raw = await port.comments(issueId, startAt);
      if (raw === null) return unavailable;
      const page = pageSchema.parse(raw);
      total ??= page.total;
      if (page.startAt !== startAt || page.total !== total ||
          (page.comments.length === 0 && startAt < total) || startAt + page.comments.length > total) return incomplete;
      for (const row of page.comments) {
        const id = jiraId.parse(row.id);
        if (seen.has(id)) return incomplete;
        seen.add(id);
        if (row.visibility !== undefined) {
          if (!row.visibility || typeof row.visibility !== "object") return incomplete;
          continue;
        }
        if (row.jsdPublic !== undefined && row.jsdPublic !== true) continue;
        const comment = commentSchema.parse(row);
        sources.push(source({
          sourceId: "comment:" + id, kind: "comment", authorId: comment.author.accountId,
          created: comment.created, updated: comment.updated, ...documentFacts(comment.body)
        }));
      }
      startAt += page.comments.length;
    } while (startAt < total);

    const last = await readIssue();
    if (!last) return unavailable;
    if (hash(last) !== hash(issue)) return incomplete;
    return { ok: true as const, issueId, projectId, revision: hash([projectId, issueId, sources]), sources };
  } catch {
    return incomplete;
  }
}
