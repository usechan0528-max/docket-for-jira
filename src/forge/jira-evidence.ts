import api, { getAppContext, route } from "@forge/api";
import { collectEvidence, type EvidencePort } from "./evidence.js";

async function read(response: { status: number; ok: boolean; json(): Promise<unknown> }) {
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error("Jira read failed");
  return response.json();
}

export function reader(user: () => ReturnType<typeof api.asUser>, background = false): EvidencePort {
  const checked = (response: Parameters<typeof read>[0]) => {
    if (background && response.status === 401) throw Error("SOURCE_INCOMPLETE");
    return read(response);
  };
  return {
    async issue(issueId) {
      return checked(await user().requestJira(
        route`/rest/api/3/issue/${issueId}?fields=project,description,creator,created,updated,status`
      ));
    },
    async comments(issueId, startAt) {
      return checked(await user().requestJira(
        route`/rest/api/3/issue/${issueId}/comment?startAt=${startAt}&maxResults=100&orderBy=created`
      ));
    }
  };
}

export const jiraEvidence = reader(() => api.asUser());

type BackgroundSubject = {installationId:string; accountId:string; projectId:string};

// The subject must come from a persisted grant, never a queue or Bridge payload.
function offlineAccount({installationId,accountId}:Pick<BackgroundSubject,"installationId"|"accountId">) {
  if (!installationId || getAppContext().installationAri.installationId !== installationId ||
    typeof accountId !== "string" || !accountId.trim() || accountId !== accountId.trim() ||
    accountId.length > 255)
    throw Error("NOT_AVAILABLE");
  return api.asUser(accountId);
}

function offlineUser(subject:BackgroundSubject) {
  if (typeof subject.projectId!=="string" || !/^[1-9]\d{0,254}$/.test(subject.projectId)) throw Error("NOT_AVAILABLE");
  return offlineAccount(subject);
}

export async function backgroundAccountAccess(subject:Pick<BackgroundSubject,"installationId"|"accountId">) {
  try {
    const result=await read(await offlineAccount(subject).requestJira(
      route`/rest/api/3/mypermissions?permissions=BROWSE_PROJECTS`
    ));
    return !!result && typeof result==="object" && "permissions" in result &&
      !!result.permissions && typeof result.permissions==="object";
  } catch { return false; }
}

export async function backgroundProjectAccess(subject:BackgroundSubject):Promise<boolean> {
  try {
    const project = await read(await offlineUser(subject).requestJira(
      route`/rest/api/3/project/${subject.projectId}`
    ));
    return !!project && typeof project === "object" && "id" in project && project.id === subject.projectId;
  } catch {
    return false;
  }
}

export async function backgroundEvidence(subject:BackgroundSubject & {issueId:string}) {
  try {
    const user = offlineUser(subject);
    return await collectEvidence(subject, reader(() => user));
  } catch {
    return {ok:false, code:"NOT_AVAILABLE"} as const;
  }
}
