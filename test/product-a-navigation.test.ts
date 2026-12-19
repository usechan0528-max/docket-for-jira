import {expect,test} from "vitest";
import {overviewDestination} from "../ui/shell/overviewDestination";

test("Overview keeps private tools personal and project safety management restricted",()=>{
  expect(overviewDestination("/studio/skills",true,false)).toBe("Skills");
  expect(overviewDestination("/studio/memory",true,false)).toBe("Knowledge");
  expect(overviewDestination("/safety",true,false)).toBe("Safety Center");
  expect(overviewDestination("/project/42/approvals",false,false)).toBe("Approval Inbox");
  expect(overviewDestination("/project/42/safety",false,false)).toBeUndefined();
  expect(overviewDestination("/project/42/safety",false,true)).toBe("Safety Center");
  expect(overviewDestination("/studio/memory",false,true)).toBeUndefined();
  expect(overviewDestination("/project/42/safety",true,true)).toBeUndefined();
});
