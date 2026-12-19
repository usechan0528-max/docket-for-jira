import type { ActionDeps, ActionError, CallerContext } from "../actions/index.js";

/**
 * Convert to Jira (WORKSPACE §Convert to Jira, P05, P12, P13, P16). The private-task lane owns
 * src/domain/workspace; this lane only needs the minimal ports below.
 */
export interface PrivateTask {
  taskId: string;
  installationId: string;
  ownerAccountId: string;
  version: number;
  title: string;
  description: string;
  dueDate: string | null;
  priority: string | null;
  /** Never auto-included in a conversion. Only counts are shown to the owner. */
  notes: readonly string[];
  attachments: readonly { id: string; name: string }[];
  chats: readonly string[];
  memoryRefs: readonly string[];
  jiraLink: JiraLink | null;
}

export interface JiraLink {
  issueId: string;
  issueKey: string;
  /** Dispatch ID stored as the created issue's property; the Jira side holds nothing else. */
  conversionId: string;
}

export interface PrivateTaskReader {
  read(installationId: string, ownerAccountId: string, taskId: string): Promise<PrivateTask | null>;
}

/** Adds the Jira link to the private task without changing its content. False on version conflict. */
export interface PrivateTaskLinker {
  link(installationId: string, ownerAccountId: string, taskId: string, expectedVersion: number, link: JiraLink): Promise<boolean>;
}

export type FieldType = "string" | "text" | "date" | "priority";

export interface CreateField {
  id: string;
  name: string;
  required: boolean;
  type: FieldType;
  encoding?: "user" | "labels" | "option" | "adf";
}

/** Jira create metadata read as the user. Null when the project or type is unavailable to them. */
export interface CreateMetaReader {
  fields(caller: CallerContext, projectId: string, issueTypeId: string): Promise<readonly CreateField[] | null>;
}

/** Private task fields that may be mapped. Notes, attachments, chats and memory are not among them. */
export type FieldSource = "title" | "description" | "dueDate" | "priority";

export type FieldMapping = { from: FieldSource } | { value: string };

export interface ConversionRequest {
  caller: CallerContext;
  taskId: string;
  projectId: string;
  issueTypeId: string;
  mapping: Readonly<Record<string, FieldMapping>>;
}

export interface FieldDiff {
  fieldId: string;
  name: string;
  from: FieldSource | "typed";
  privateValue: string | null;
  publicValue: string;
}

export interface ConversionPreview {
  taskId: string;
  taskVersion: number;
  projectId: string;
  issueTypeId: string;
  /** Exactly the fields that would be sent to Jira. */
  fields: Record<string, string>;
  missingRequired: string[];
  ready: boolean;
  diff: FieldDiff[];
  /** Private task fields with content that stay private. */
  privateOnly: FieldSource[];
  notIncluded: { notes: number; attachments: number; chats: number; memory: number };
  visibility: { scope: "project"; projectId: string; message: string };
  previewHash: string;
}

export type ConversionDeps = ActionDeps & {
  tasks: PrivateTaskReader;
  linker: PrivateTaskLinker;
  createMeta: CreateMetaReader;
};

export type PreviewResult = { ok: true; data: ConversionPreview } | ActionError;

export interface ConversionSuccess {
  ok: true;
  data: {
    taskId: string;
    issueId: string;
    issueKey: string;
    /** False when the issue exists but the private task could not be linked yet; confirm again to link. */
    linked: boolean;
    replayed: boolean;
    /** The create response was lost and the issue was found by its dispatch marker. */
    reconciled: boolean;
  };
}

export type ConversionResult = ConversionSuccess | ActionError;
