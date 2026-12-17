import {expect,test} from 'vitest';
import {createMeeting,advanceMeeting,type MeetingRequest,type MeetingPolicy,meetingTypes} from '../src/domain/meetings';

const req: MeetingRequest={taskId:'m',rootTaskId:'root',teamId:'t',path:['lead'],deadline:2000,
  agenda:'Release readiness',type:'release-review',members:['qa','pm'],facilitator:'owner',
  sourceRefs:['issue'],reportTo:'channel',automatic:true};
const policy: MeetingPolicy={actor:'owner',teamId:'t',rootTaskId:'root',enabled:true,now:1,deadline:2000,
  permitted:(m,refs)=>m!=='outsider'&&!refs.includes('dm'), shareable:r=>r!=='dm'};
const respond=(member:string)=>({type:'opinion' as const,member,ref:member+'-opinion',stance:'open' as const});
test('nine types support isolated first rounds then cross-review and human decisions',()=>{
  expect(meetingTypes).toHaveLength(9);
  const first=createMeeting(req,policy);
  expect(first.plans.map(p=>p.sourceRefs)).toEqual([['issue'],['issue']]);
  const qa=advanceMeeting(first.state,respond('qa'),policy);
  expect(qa.plans).toEqual([]);
  const second=advanceMeeting(qa.state,respond('pm'),policy);
  expect(second.plans[0]?.sourceRefs).toEqual(['issue','pm-opinion']);
  const agree=advanceMeeting(second.state,{...respond('qa'),stance:'agree',ref:'approved'},policy);
  const done=advanceMeeting(agree.state,{...respond('pm'),stance:'dissent',ref:'contra',
    proposal:{owner:'qa',due:3000,ref:'rerun'}},policy);
  expect(done.state.status).toBe('closed');
  expect(done.plans).toEqual([]);
  expect(done.state.minutes).toMatchObject({dissent:['contra'],agreement:['approved'],
    open:['qa-opinion','pm-opinion'],pendingApproval:[{owner:'qa',due:3000,ref:'rerun'}]});
});
test('pausing, changes and participant checks protect prior opinions and private sources',()=>{
  const {state}=createMeeting(req,policy);
  const paused=advanceMeeting(state,{type:'pause'},policy);
  expect(()=>advanceMeeting(paused.state,respond('qa'),policy)).toThrow();
  expect(()=>advanceMeeting(paused.state,{type:'add-member',member:'outsider'},policy)).toThrow();
  expect(()=>advanceMeeting(paused.state,{type:'add-source',ref:'dm'},policy)).toThrow();
  const edited=advanceMeeting(paused.state,{type:'agenda',agenda:'Next release'},policy);
  expect(edited.plans).toEqual([]);
  expect(advanceMeeting(edited.state,{type:'resume'},policy).plans).toHaveLength(2);
  expect(()=>advanceMeeting(state,respond('qa'),{...policy,permitted:m=>m!=='pm'})).toThrow();
});
test('automatic participants are capped and moderated speaking follows the queue',()=>{
  expect(()=>createMeeting({...req,members:['a','b','c','d']},policy)).toThrow();
  const {state,plans}=createMeeting({...req,mode:'moderated'},policy);
  expect(plans.map(p=>p.target)).toEqual(['qa']);
  expect(()=>advanceMeeting(state,respond('pm'),policy)).toThrow();
  expect(advanceMeeting(state,respond('qa'),policy).plans[0]?.target).toBe('pm');
  const solo=createMeeting({...req,mode:'independent',members:['qa']},policy);
  expect(advanceMeeting(solo.state,respond('qa'),policy).state.status).toBe('closed');
});
