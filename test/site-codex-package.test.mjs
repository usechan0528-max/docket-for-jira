import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {stage} from "../scripts/forge-package.mjs";

test("only trial builds ship the OpenAI transport",async()=>{
  for(const trial of [false,true]){
    const root=join(stage(trial),"src");
    const files=readdirSync(root,{recursive:true}).filter(f=>f.endsWith(".js") &&
      readFileSync(join(root,f),"utf8").includes("api.openai.com"));
    assert.deepEqual(files,trial?[join("forge","trial-send.js")]:[]);
    if(!trial){
      const adapter=await import(pathToFileURL(join(root,"forge","trial-send.js")).href);
      await assert.rejects(adapter.transmit({}),/DISABLED/);
    }
  }
});
