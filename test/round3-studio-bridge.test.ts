import { expect, test, vi } from "vitest";
import { studioClient } from "../ui/shell/StudioRoutes";
const invoke=vi.hoisted(()=>vi.fn());
vi.mock("@forge/bridge",()=>({invoke}));

test("Studio and Knowledge dispatch narrow requests without taking authority from the browser",async()=>{
  invoke.mockImplementation(async(_route,{name,payload})=>({ok:true,requestId:payload.requestId,data:name}));
  expect(await studioClient.getChannelRecoveryStatus!("personal")).toBe("studio.channels.status");
  expect(await studioClient.reconcileChannelDirectory!("shared")).toBe("studio.channels.reconcile");
  expect(await studioClient.listParticipants!("shared","dep",1)).toBe("studio.participants.list");
  expect(await studioClient.updateParticipants!("shared","dep",1,[])).toBe("studio.participants");
  expect(await studioClient.verifyCitations!("personal",[])).toBe("knowledge.verifyCitations");
  for(const [route,{payload}] of invoke.mock.calls){
    expect(route).toBe("studio.call");
    expect(payload).not.toHaveProperty("scope");
    expect(payload).not.toHaveProperty("accountId");
  }
});
