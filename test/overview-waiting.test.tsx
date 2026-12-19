import {expect,test} from "vitest";
import {overviewDetail} from "../ui/overview/OverviewView";

test("waiting links preserve scoped request IDs and reject mismatched targets",()=>{
  const requestId="45/C1#0", route="/project/22/waiting/45%2FC1%230";
  expect(overviewDetail("waiting_on",{requestId,route})).toEqual({route,label:"Open waiting request"});
  expect(overviewDetail("waiting_on",{requestId:"45/C2#0",route})).toBeNull();
  expect(overviewDetail("waiting_on",{requestId,route:"/tasks/"+requestId})).toBeNull();
});
