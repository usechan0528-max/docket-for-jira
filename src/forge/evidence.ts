import { createHash } from "node:crypto";
import { z } from "zod";

const jiraId = z.string().regex(/^[1-9]\d*$/);
const date = z.string().refine(s => Number.isFinite(Date.parse(s)));
const author = z.object({ accountId: z.string().min(1) });
const issueSchema = z.object({
  id: jiraId, key: z.string().min(1),
  fields: z.object({
    project: z.object({ id: jiraId }), created: date, updated: date, creator: author,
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
  revision: string;
}

const unavailable = { ok: false, code: "NOT_AVAILABLE" } as const;
const incomplete = { ok: false, code: "SOURCE_INCOMPLETE" } as const;

function hash(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

// Render only document content. Metadata, embedded markup and media are never executed.
function plainText(value: unknown, depth = 0): string {
  if (depth > 40 || !value || typeof value !== "object") throw new Error("Invalid document");
  const node = value as Record<string, unknown>;
  if (node.type === "text" && typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return "\n";
  const attrs = node.attrs as Record<string, unknown> | undefined;
  if (node.type === "mention" && typeof attrs?.id === "string") return "@[" + attrs.id + "]";
  if (node.type === "inlineCard" && typeof attrs?.url === "string") return attrs.url;
  if (!Array.isArray(node.content)) throw new Error("Missing content");
  const separator = node.type === "paragraph" ? "" : "\n";
  return node.content.map(child => plainText(child, depth + 1)).join(separator);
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

export async function collectEvidence(scope: { projectId: string; issueId: string }, port: EvidencePort) {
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
    const sources: Source[] = [];
    const { description, creator, created } = issue.fields;
    // Issue updated may change for a restricted comment. Bind descriptions to content instead.
    if (description) sources.push(source({
      sourceId: "description:" + issueId, kind: "description", authorId: creator.accountId,
      created, text: plainText(description)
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
          created: comment.created, updated: comment.updated, text: plainText(comment.body)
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
