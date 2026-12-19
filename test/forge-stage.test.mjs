import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync,readdirSync} from "node:fs";
import {parse} from "yaml";
import {stage} from "../scripts/forge-stage.mjs";

test("the deployable Forge tree resolves all manifest handlers and excludes credentials",()=>{
  const folder=stage();
  const yml=readFileSync(folder+"/manifest.yml","utf8");
  assert.equal(yml,readFileSync("manifest.yml","utf8"));
  for(const fn of parse(yml).modules.function){
    const [module,handler]=fn.handler.split(".");
    assert.ok(readFileSync(folder+"/src/"+module+".js","utf8").includes("exports."+handler));
  }
  assert.ok(existsSync(folder+"/src/domain/requests/index.js"));
  assert.ok(existsSync(folder+"/ui/dist/index.html"));
  const worker=readdirSync("ui/dist/assets").find(file=>/^pdf\.worker.*\.mjs$/.test(file));
  assert.ok(worker && existsSync(folder+"/ui/dist/assets/"+worker),"The PDF worker must ship with the UI");
  assert.ok(!existsSync(folder+"/.env"));
});
