import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const paths=[];
function probe(name,body){
 const f='test/'+name+'.test.ts';
 const prefix=readFileSync(f,'utf8').split('\ntest("')[0];
 const tmp='test/qa-extra-'+name+'.test.ts';
 writeFileSync(tmp,prefix+'\n'+body,{flag:'wx'});
 paths.push(tmp);
}
try {
probe('host-jira-actions',`
test("008 one remaining slot",async()=>{
 const env=setup();
 env.policy.limits.maxJiraWritesPerWindow=1;
 env.jira.addIssue("20003",{key:"PAY-20003",projectId:PROJECT,version:1});
 const ds=[await draft(env,comment("first")),await draft(env,{kind:"comment",issueId:"20003",body:"other"})];
 const rs=await Promise.all(ds.map(d=>confirm(env,d)));
 expect(env.jira.writes).toHaveLength(1);
 expect(rs.filter(x=>x.ok)).toHaveLength(1);
 expect(rs.find(x=>!x.ok)).toMatchObject({code:"BUDGET_HELD"});
 expect(await new RevisionWriteVolume(env.revisions).count(INSTALL,PROJECT,T0,3600000)).toBe(1);
});`);
probe('workspace-delegation',`
test("013 no persistence on shared team handoff",async()=>{
 const {team,task,entry,db}=setup();
 task.notes="PRIVATE-17";
 team.scope="shared";
 await expect(entry.start("attempt")).rejects.toThrow();
 expect(db.prepare("SELECT * FROM docket_state").all()).toHaveLength(0);
});`);
const result=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run','--config','vitest.config.mts',...paths],{stdio:'inherit'});
process.exitCode=result.status??1;
}finally{for(const f of paths)unlinkSync(f)}
