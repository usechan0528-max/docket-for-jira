import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { Messenger, type Action, type RoomView } from "../../ui/messenger/Messenger";
import "../../ui/shell/styles.css";

declare global {
  interface Window {
    recordAction: (scope: string, room: string, action: Action) => Promise<void>;
  }
}

function Fixture() {
  const [scope, setScope] = useState("account-1");
  const [active, setActive] = useState("team");
  const scopeKey = scope === "revoked" ? "account-2" : scope;
  const project: RoomView = {
    id: "project", title: "Project room", scopeKey, kind: "project", canSend: true,
    commands: ["/help"], mentions: [], messages: [], references: [],
  };
  const team: RoomView = {
    id: "team", title: "Team room", scopeKey, kind: "team", canSend: true,
    commands: ["/help", "/task"], mentions: ["@QA"],
    references: [{ id: "a1", kind: "attachment", label: "Internal report" }],
    messages: [
      { id: "m1", ai: true, author: "QA", level: "Summary", text: "Review requested" },
      { id: "m2", ai: false, author: "Sam", level: "Detailed", text: "Private evidence", parentId: "m1" },
      { id: "m3", ai: true, author: "QA", level: "Progress", text: "Review in progress" }
    ],
    forwardTargets: [{ id: project.id, label: project.title, recipients: [{ id: "a", name: "Alex" }] }],
  };
  return (
    <>
      <button onClick={() => setScope("account-2")}>Reconnect</button>
      <button onClick={() => setScope("revoked")}>Revoke</button>
      <Messenger scopeKey={scope} rooms={[team, project]} room={active === "team" ? team : project}
        onRoom={setActive} onAction={window.recordAction} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
