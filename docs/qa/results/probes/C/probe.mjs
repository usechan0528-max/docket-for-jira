// Run from the built Track C checkout using node path/to/probe.mjs.
import {pathToFileURL} from 'node:url';
const get=f=>import(pathToFileURL(process.cwd()+'/'+f));
const domain=f=>get('dist/domain/'+f+'/index.js');
const {routeTask,resolveReportRoute}=await domain('routing');
const {DefinitionLibrary,compareDefinitionVersions}=await domain('library');
const {DeploymentManager}=await domain('deployments');
const {MemoryManager}=await domain('memory');
const {SUPPORTED_KNOWLEDGE_SOURCE_TYPES,KnowledgeIndex,retrieveChunks}=await domain('knowledge');
const {computeInsights}=await domain('insights');
const {planCoaching}=await domain('coach');
const {validateSkill}=await domain('skills');
const {setup,mutation,minaCtx,ok}=await get('test/fixtures/workspace-scenario.mjs');
const scope={installationId:'test',scopeType:'personal',ownerAccountId:'mina'};
const lib=new DefinitionLibrary(),dm=new DeploymentManager();
for(const name of ['Red','Blue','Solo']){
 const d=lib.createTeamFromTemplate(scope,{templateId:'TEAM-01',name});
 const dep=dm.deployTeam(lib.publishDefinition(scope,d.definitionId,1),scope,{projectIds:name==='Solo'?[]:['PAY']});
 console.log('001/003',name,dm.getDeployment(scope,dep.deploymentId).connectedProjectIds);
}
for(const [name,instructions] of [['Report A','Three lines'],['Report B','Table']]){
 const d=lib.createAgentBlank(scope,{roleId:'PM',name,goal:'Review',instructions});
 lib.publishDefinition(scope,d.definitionId,1);
 if(name==='Report A'){
  lib.saveAgentDraft(scope,d.definitionId,1,{instructions:'summary'});
  lib.publishDefinition(scope,d.definitionId,2);
  console.log('011/013',compareDefinitionVersions(lib.getVersion(scope,d.definitionId,1),lib.getVersion(scope,d.definitionId,2)).changedFields);
  lib.restoreVersion(scope,d.definitionId,1,2);
 }
 console.log('011',name,lib.getVersion(scope,d.definitionId,name==='Report A'?3:1).instructions);
}
const base={leaderMode:'leaderless',ownerAccountId:'Mina',leaderAgentId:null,severity:'Normal',configuredTarget:'team_leader'};
for(const leaderMode of ['user_leader','ai_leader','leaderless']){
 const leaderAgentId=leaderMode==='ai_leader'?'PM':null;
 const m={agentId:'QA',deploymentId:'d',teamScopeKey:'k',roleId:'QA Engineer',teamRole:'member',groups:[],lifecycleStatus:'Active',runtimeStatus:'Idle',autonomyLevel:'B',authorizedBackupAgentId:null};
 console.log('015',leaderMode,routeTask({taskId:'t',teamDeploymentId:'d',teamScopeKey:'k',leaderMode,leaderAgentId,explicitNomineeId:'QA',triggerType:'direct_request'},[m]).assigneeId,resolveReportRoute({...base,leaderMode,leaderAgentId,fallbackTarget:'activity_log_only'}));
}
console.log('017',resolveReportRoute(base),resolveReportRoute({...base,fallbackTarget:'owner_dm'}));
for(const [n,depth] of [[20,3],[21,3],[20,4]]){
 let nested={id:'leaf',type:'Analyze',label:'leaf'};
 for(let i=0;i<depth;i++)nested={id:'d'+i,type:'Condition',children:[nested],label:'D'};
 const result=validateSkill({skillId:'x',name:'QA',kind:'Workflow',inputs:[],outputs:[],steps:[nested,...Array.from({length:n-depth-1},(_,i)=>({id:'a'+i,type:'Analyze',label:'A'}))]});
 console.log('022',n,depth,result.ok,result.code);
}
const index=new KnowledgeIndex();
for(const s of SUPPORTED_KNOWLEDGE_SOURCE_TYPES){
 index.connectSource(scope,{sourceId:s,sourceType:s,title:s,revision:'v1',referenceMode:'Live',sections:[{locator:{section:s},text:'MARKER'+s+'END',claimType:'fact'}]});
}
let hits=0;
for(const s of SUPPORTED_KNOWLEDGE_SOURCE_TYPES){
 const res=await retrieveChunks(index,scope,{keywords:['MARKER'+s+'END'],hasSourceAccess:()=>true});
 if(res.chunks.length===1&&res.chunks[0].locator.section===s)hits++;
}
console.log('024',hits);
const mgr=new MemoryManager();
for(let i=1;i<=4;i++){
 mgr.recordPatternObservation(scope,{agentId:'pm',patternKey:'k',suggestedText:'Preference'});
 console.log('030',i,mgr.listPendingProposals(scope).length,mgr.queryLongTermMemory(scope,{agentId:'pm',projectId:'PAY'}).length);
}
const {ws,clock}=setup({now:'2026-12-17T14:59:00Z'});
for(const [day,time] of [['17','23:59'],['18','00:00']]) ok(await ws.createTask(minaCtx,mutation({title:'t'+day,dueDate:'2026-12-'+day,dueTime:time})));
for(const time of ['14:59','15:00']){
 clock.set('2026-12-17T'+time+':00Z');
 const view=ok(await ws.listMyTasks(minaCtx,{requestId:'q'+time}));
 console.log('034',view.today,view.summary.dueToday,view.summary.overdue);
}
const day=86400000,endMs=Date.parse('2026-12-18T00:00:00Z');
const sample=Array.from({length:9},(_,i)=>({taskId:'t'+i,ownerAccountId:'mina',createdAtMs:endMs-(i+1+(i>=5?30:0))*day,completedAtMs:null,planned:false,initialDueMs:null,currentDueMs:null,aiAssisted:false,loggedIntervals:[]}));
const consent={ownerAccountId:'mina',viewerAccountId:'mina',active:true,consentVersion:1};
const result=computeInsights(consent,{startMs:endMs-30*day,endMs},sample);
console.log('036',result.metrics.currentPeriod.createdCount,result.metrics.previousPeriod.createdCount,Object.keys(result));
for(let i=0;i<4;i++)console.log('038',i+1,planCoaching(consent,{medianResponseMinutes:260,sampleIds:['a','b']},[{goalId:'g'+i,title:'Reduce wait',baselineValue:240,targetValue:120,checkInDate:'2026-12-25'}],{mode:'Balanced',currentHourUtc:10,suggestionsThisWeek:i}).suggestions.length);const {liveOperation}=await get('dist/forge/studio-live.js');
const fake={connectKnowledgeText:async(_,v)=>v.sourceType,workspaceData:{recordCoachFeedback:async()=>console.log('048 feedback')}};
async function invoke(name,fields) {
 try {return await liveOperation(fake,scope,{accountId:'mina'},name,fields,async()=>true)}
 catch(e){if(e.name==='ZodError')return 'schema rejected'; if(e.message==='NOT_AVAILABLE')return e.message;throw e}
}
// Exercise the real server-backed operations in the SQLite tests below.
// A mock accepting arbitrary Jira text cannot establish permission to cite it.
for(const sourceType of ['jira_issue','jira_comment','jira_changelog','confluence','approved_decision']){
 const response=await invoke('knowledge.connect',{title:'test',content:'marker',referenceMode:'Live',sourceType});
 if(response!=='schema rejected') throw Error('Unsigned reference accepted');
 console.log('024/047 unsigned reference rejected',sourceType);
}
for(const name of ['coach.feedback','coach.rank','coach.sendToManager'])console.log('048',name,await invoke(name,{suggestionId:'s',decision:'accept'}));

const {spawnSync}=await import('node:child_process');
const retest=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','--config','vitest.config.mts',
 'test/round4-qa-studio.test.ts','test/studio-host.test.ts','test/studio-feed.test.ts',
 'test/round4-report-insights.test.ts','test/ui-verification.test.tsx'],{stdio:'inherit'});
process.exitCode=retest.status??1;
