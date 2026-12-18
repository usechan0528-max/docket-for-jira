import {isDeepStrictEqual} from "node:util";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {parse} from "yaml";

export function inspectBuild(manifest,loggedIn) {
  const failures=[];
  if(!loggedIn) failures.push("NOT_LOGGED_IN");
  const id=manifest.app?.id;
  if(!/^ari:cloud:ecosystem::app\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      id.endsWith("/00000000-0000-4000-8000-000000000000")) failures.push("APP_ID_REQUIRED");
  const scopes=manifest.permissions?.scopes ?? {};
  if(Object.keys(scopes).sort().join(",")!=="read:jira-work,storage:app" ||
    scopes["read:jira-work"]?.allowImpersonation!==true) failures.push("READ_ONLY_SCOPE_REQUIRED");
  const modules=manifest.modules;
  const external={fetch:{backend:[{address:"https://api.anthropic.com"}]}};
  if(modules.llm || !isDeepStrictEqual(manifest.permissions?.external,external))
    failures.push("MODEL_BOUNDARY_REQUIRED");
  const routes={globalPage:"global",projectPage:"project",projectSettingsPage:"settings",issuePanel:"issue"};
  if(!Object.entries(routes).every(([kind,name])=>{
    const entries=modules["jira:"+kind];
    return entries?.length===1 && entries[0].key==="docket-"+name && entries[0].resource==="shell" &&
      entries[0].resolver?.function==="resolve-"+name &&
      modules.function.some(fn=>fn.key==="resolve-"+name && fn.handler==="index."+name);
  })) failures.push("INVALID_ENTRY_POINTS");
  return failures;
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const manifest=parse(readFileSync("manifest.yml","utf8"));
  const cli=spawnSync(process.execPath,["node_modules/@forge/cli/out/bin/cli.js","whoami"],{
    env:{...process.env,FORGE_DISABLE_ANALYTICS:"1"},encoding:"utf8",timeout:30000,windowsHide:true
  });
  const failures=inspectBuild(manifest,cli.status===0);
  if(cli.status!==0 && !(cli.stderr+cli.stdout).includes("NOT_LOGGED_IN")) failures[0]="IDENTITY_CHECK_FAILED";
  const {validate}=await import("@forge/manifest");
  if(!(await validate()).success) failures.push("MANIFEST_OR_BUILD_INVALID");
  console.log(failures.length ? failures.join("\n") : "Local manifest and identity verified. Site acceptance remains separate.");
  process.exitCode=failures.length ? 1 : 0;
}
