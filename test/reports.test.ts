import {expect,test} from 'vitest';
import {initialReports,routeReport,type ReportEvent,type ReportPolicy} from '../src/domain/reports';

const event:ReportEvent={taskId:'sub',rootTaskId:'root',teamId:'blue',deadline:4*86400000,path:['qa'],
  incidentId:'blocker',version:2,sourceRefs:['issue'],severity:'High'};
const policy:ReportPolicy={actor:'me',owner:'me',leader:'lead',channel:'room',now:10,enabled:true,
  permitted:t=>!['intruder','absent'].includes(t),rootTaskId:'root',teamId:'blue',deadline:4*86400000,
  allowDraft:true,budgetAvailable:true,quiet:{startMinute:1320,endMinute:420},offsetMinutes:0};

test('night, urgent exception and unavailable leader with preauthorized fallback',()=>{
  const queued=routeReport(initialReports(),event,policy);
  expect(queued.plans).toEqual([]);
  expect(queued.state.pending[0]?.due).toBe(7*3600000);
  const dispatched=routeReport(queued.state,null,{...policy,leader:'absent',fallback:'backup',now:7*3600000});
  expect(dispatched.plans[0]?.target).toBe('backup');
  const urgent=routeReport(initialReports(),{...event,severity:'Critical'},{...policy,urgentOverride:true});
  expect(urgent.plans[0]?.target).toBe('me');
  expect(routeReport(urgent.state,{...event,severity:'Critical'},policy).plans).toEqual([]);
});

test('batch, daily, log and snooze never bypass recipient or budget checks',()=>{
  const now=8*3600000;
  const day={...policy,now};
  const normal={...event,severity:'Normal' as const};
  const a=routeReport(initialReports(),normal,day);
  const b=routeReport(a.state,{...normal,incidentId:'another'},day);
  expect(b.plans).toHaveLength(0);
  const batch=routeReport(b.state,null,{...day,now:now+3600000});
  expect(batch.plans).toHaveLength(1);
  expect(batch.plans[0]?.rootTaskId).toBe('root');
  expect(routeReport(b.state,null,{...day,now:now+3600000,budgetAvailable:false}).plans).toEqual([]);
  expect(routeReport(b.state,null,{...day,now:now+3600000,permitted:()=>false}).plans).toEqual([]);
  expect(routeReport(initialReports(),{...event,severity:'Low'},day).state.pending[0]?.due).toBe(86400000 + 7*3600000);
  expect(routeReport(initialReports(),{...event,severity:'Info'},day).status).toBe('logged');
  expect(routeReport(initialReports(),event,{...day,snoozeUntil:now+5000}).plans).toEqual([]);
});

test('escalation, reminders, blocked routes, watched issues and revoked origin',()=>{
  const day={...policy,now:10*3600000,reminderMs:1000,escalateAfterMs:500};
  const sent=routeReport(initialReports(),event,day);
  expect(sent.plans[0]?.target).toBe('lead');
  expect(routeReport(sent.state,null,{...day,now:day.now+1000}).plans[0]?.target).toBe('me');
  expect(routeReport(initialReports(),event,{...day,leader:'intruder'}).status).toBe('unroutable');
  expect(routeReport(initialReports(),event,{...day,watched:['other']}).plans).toEqual([]);
  expect(()=>routeReport(sent.state,null,{...day,teamId:'red'})).toThrow();
});
