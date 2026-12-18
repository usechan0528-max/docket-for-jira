import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test, expect, vi } from "vitest";
import { ExecutionControl, changeExecution, ControlPanel } from "../ui/shell/ExecutionControl";

const invoke = vi.hoisted(()=>vi.fn());
vi.mock("@forge/bridge",()=>({invoke}));

test("execution controls remain hidden until a current administrator status is available",()=>{
  expect(renderToStaticMarkup(<ExecutionControl />)).toBe("");
  const status = {stopped:false,stopEpoch:5};
  const render = (stopped:boolean)=>renderToStaticMarkup(<ControlPanel status={{...status,stopped}}
    pending={false} onChange={()=>{}} onRefresh={()=>{}}/>);
  expect(render(false)).toContain("Emergency stop");
  expect(render(false)).toContain("all teams");
  expect(render(true)).toContain("Resume execution");
  expect(render(true)).toContain("will not restart");
});

test("confirmed actions use the displayed generation and fail closed on ambiguous responses",async()=>{
  const active={stopped:false,stopEpoch:5};
  const stopped={stopped:true,stopEpoch:6};
  invoke.mockResolvedValueOnce(stopped).mockResolvedValueOnce({...active,stopEpoch:7});
  expect(await changeExecution(active)).toEqual(stopped);
  expect(invoke).toHaveBeenLastCalledWith("execution.control",{action:"stop",expectedEpoch:5});
  expect(await changeExecution(stopped)).toEqual({...active,stopEpoch:7});
  expect(invoke).toHaveBeenLastCalledWith("execution.control",{action:"resume",expectedEpoch:6});
  for(const invalid of [null,active,{...stopped,stopEpoch:8},{stopped:"true",stopEpoch:6}]) {
    invoke.mockResolvedValueOnce(invalid);
    expect(await changeExecution(active)).toBeNull();
  }
  invoke.mockRejectedValueOnce(Error("lost"));
  expect(await changeExecution(active)).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(7);
});
