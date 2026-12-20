import { reportsDue } from "./workflow";
import { channelSources } from "./forge/channel-sources";
import { getAppContext } from "@forge/api";
import { revisions } from "./forge/database";
import { dispatchDue } from "./forge/scheduled";
import { backgroundAccountAccess, backgroundProjectAccess } from "./forge/jira-evidence";

export async function tick() {
  await dispatchDue(revisions,getAppContext().installationAri.installationId,backgroundProjectAccess,backgroundAccountAccess,
    (actor,room,scope)=>channelSources(revisions,scope)(actor,room), reportsDue);
}
