import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {expect,test} from "vitest";
import {WaitingOn} from "../ui/shell/ProjectPages";

test("Waiting On exposes a named landmark even while loading",()=>{
  const html=renderToStaticMarkup(<WaitingOn/>);
  expect(html).toContain('<main aria-labelledby="waiting-on-heading">');
  expect(html).toContain('<h2 id="waiting-on-heading">Waiting On</h2>');
});
