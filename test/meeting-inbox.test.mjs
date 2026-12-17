import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {RevisionStore} from '../dist/forge/storage.js';
import {CollaborationService} from '../dist/forge/collaboration.js';
import {approvalHandlers} from '../dist/domain/approvals/index.js';
import {harness,minaUser} from './fixtures/approval-scenario.mjs';
import {PAY} from './fixtures/policy-scenario.mjs';

test('a closed meeting submits one review card per proposal and cannot approve or post it', async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE docket_state(record_key TEXT PRIMARY KEY,version INTEGER,body TEXT)');
  const store=new RevisionStore({
    read:async(sql,args)=>db.prepare(sql).get(...args),
    write:async(sql,args)=>Number(db.prepare(sql).run(...args).changes)
  });
  const {ports}=harness();
  const api=approvalHandlers(ports);
  const user=minaUser.accountId, now=ports.clock.now();
  const common={taskId:'meeting',teamId:'team',rootTaskId:'meeting',deadline:now+90000};
  const grant={...common,scope:{area:'project',installationId:minaUser.installationId,projectId:PAY},
    actor:user,owner:user,now,enabled:true,stopEpoch:0,accessVersion:1,approvalVersion:1,
    approvalValid:true,budgetAvailable:true,permitted:()=>true,shareable:()=>true};
  const service=new CollaborationService(store,()=>grant);
  const first=await service.transition({type:'meeting',expectedVersion:0,idempotencyKey:'start',
    meeting:{...common,agenda:'Plan',type:'decision',mode:'independent',facilitator:user,reportTo:'room',
      path:[],sourceRefs:['evidence'],members:['qa'],automatic:true}});
  const card=()=>service.requestProposalReview(api,2,0);
  await assert.rejects(card);
  const intentId=first.pending[0];
  await service.claim(intentId);
  await service.transition({type:'meeting-event',intentId,expectedVersion:1,idempotencyKey:'opinion',
    event:{type:'opinion',member:'qa',ref:'opinion',stance:'open',
      proposal:{ref:'proposal',due:now+50000,owner:'qa'}}});
  ports.targets.currentVersion=async()=> 'source-v1';
  const result=await card();
  assert.equal(result.status,'pending');
  assert.deepEqual(await card(),result);
  const list=await api.list(minaUser,{taskId:'meeting'});
  assert.equal(list.value.items.length,1);
  assert.equal(list.value.items[0].links.conversationId,'room');
  assert.equal(list.value.items[0].action,'share');
  grant.permitted=()=>false;
  await assert.rejects(card);
  db.close();
});
