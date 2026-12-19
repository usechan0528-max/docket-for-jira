export function overviewDestination(route: string, personal: boolean, canManage: boolean) {
  if (personal) {
    switch (route) {
      case "/tasks": return "My Tasks";
      case "/approvals": return "Approval Inbox";
      case "/insights": return "Coach";
      case "/studio": return "Studio";
      case "/studio/skills": return "Skills";
      case "/studio/memory": return "Knowledge";
      case "/safety": return "Safety Center";
      case "/reports": return "Reports";
      case "/workspace": return null;
    }
    return undefined;
  }
  switch (/^\/project\/[1-9]\d{0,254}\/([a-z]+)$/.exec(route)?.[1]) {
    case "approvals": return "Approval Inbox";
    case "safety": return canManage ? "Safety Center" : undefined;
  }
  if (route.endsWith("/waiting")) return "Waiting On";
  if (route.endsWith("/activity")) return "Agent Activity";
  if (route.endsWith("/risks")) return "Risks";
  if (route.endsWith("/reports")) return "Reports";
  return undefined;
}
