import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const rows=file=>read(file).split(/\r?\n/).filter(l=>l.startsWith('| ')).map(l=>l.split('|').slice(1,-1).map(s=>s.trim()));
const trace=rows('docs/handoff/round-3-coverage.md');
const acceptance=rows('docs/ACCEPTANCE.md');
const mvp=rows('docs/MVP_PRD.md');
export const labels=trace.filter(([id])=>/^P\d\d$/.test(id)).map(([id,name])=>[id,name]);
export const fixtures=acceptance.filter(([id])=>/^[CQ]\d$/.test(id));
const included=(s,n)=>s.split(' ').map(Number).includes(n);
const integration=[
 ['C',1,'정상','PM·QA 템플릿, 프로젝트 1개, Mina와 Alex','Mina로 팀 이름과 보고 형식을 저장한다.','재접속한 뒤 Alex로 팀과 대화 링크를 연다.'],
 ['A',7,'예외','PAY-142, 정상 QA 결과와 QA 시간 초과','팀방에서 검토를 지시하고 PM 보고의 원문을 연다.','오류를 주입한 뒤 실패 단계만 재시도한다.'],
 ['B',14,'정상','합성 이슈 25건과 한도 보류 1건','설정에서 자동 분석을 켜고 점검 중 일시 정지한다.','변경 후 재개하고 단일 이슈를 수동 점검한다.'],
 ['B',14,'정상','C1–C4, QA 링크 필수 지침','관리자로 전후 차이를 확인하고 조건을 배포한다.','재판정 후 이전 버전을 복원한다.'],
 ['B',14,'예외','C1–C6, 승인 대신 약속과 반려도 사용','댓글을 시간 순서로 추가한 뒤 요청별 답을 확인한다.','Done을 해제하고 승인과 이행의 변화를 비교한다.'],
 ['C',12,'경계값','Jin 동명이인 2명, 날짜 지정·미지정 요청','세 대기 탭과 검토 목록을 각 역할로 조회한다.','날짜 경계를 넘기고 담당자별 정렬을 확인한다.'],
 ['B',14,'정상','C1–C6 및 중복 이벤트 1개','이행·철회 후 지침 버전을 변경한다.','같은 이벤트를 재전달하고 활동과 패널을 대조한다.'],
 ['B',5,'예외','요청자 Mina와 열람자, 게시 차단 설정','각 사용자로 Q3 후속 요청 복사를 시도한다.','허가되지 않은 쓰기 경로가 차단되는지 호출 기록을 확인한다.'],
 ['B',14,'예외','제한 댓글 1건, 권한 회수된 사용자','권한 회수 전후 같은 링크와 집계, 복사를 다시 연다.','비공개 문구가 모델 입력과 요약에 들어갔는지 검사한다.'],
 ['A',2,'정상','새 설치, 영문 설치 안내, 임의의 프로젝트 키','독립 검증자가 안내만 보고 앱을 설치하고 새 키로 조회한다.','권한 거부를 재현하고 안내에 따라 복구한다.'],
 ['A',2,'정상','신규 환경과 새 프로젝트 키','영문 안내만으로 두 번째 설치를 완료한다.','새 프로젝트와 패널을 열어 현재 키를 대조한다.'],
 ['C',1,'예외','동일 프로젝트의 서로 다른 두 사용자','개인 팀과 대화를 저장하고 다시 로그인한다.','다른 사용자로 직접 링크 및 공용 채널을 확인한다.'],
 ['A',7,'예외','QA 성공 및 시간 초과 각 1건','같은 검토 요청을 연속 두 번 제출한다.','QA 중단 후 PM 보고의 근거와 실행 횟수를 대조한다.'],
 ['B',14,'예외','MVP_PRD §5의 여섯 단계, 추정·약속·철회 변형','공통 입력과 변형 입력을 별개로 재생한다.','단계별 승인과 대기 상태를 비교한다.'],
 ['B',14,'정상','Mina 관리자와 비관리자, QA 링크 필수 규칙','두 권한으로 미리보기와 적용을 시도한다.','관리자가 복원 후 쓰기 수와 버전을 확인한다.'],
 ['A',19,'경계값','이슈 25건, 60일 전 완료 1건 포함','역순·중복 이벤트를 보내고 하나를 누락한다.','중지·재개 후 대조 작업으로 목록을 다시 수집한다.'],
 ['B',5,'예외','접근권 회수, 제한 댓글, 게시 지시가 섞인 원문','변경 전후 같은 계정으로 화면과 대화를 다시 읽는다.','활동·집계·모델 입력·호출 기록을 비교한다.'],
 ['C',14,'정상','C1–C6 및 C5 이전 초안','승인과 철회를 넣으며 패널·활동·대기를 확인한다.','기존 초안을 다시 복사하고 게시 시도 수를 확인한다.']
];

const replay = [
  "Done 상태를 해제하고 Q1–Q3을 다시 연다",
  "같은 C2 이벤트 ID를 두 번 수신한 뒤 연결 수를 센다",
  "문구별로 새 사본을 열어 Q3를 재판정하고 마지막에 승인 후 철회한다",
  "C5 전후의 패널과 대기 탭을 같은 계정으로 새로 고친다",
  "멘션 없는 요청과 서로 다른 accountId 두 건을 각각 묶어 본다",
  "두 창에서 제외와 오래된 수정 요청을 순서대로 보내고 복원한다",
  "댓글 제한 후 직접 링크를 열고 이슈 권한도 회수한 뒤 다시 조회한다",
  "실패 유형별로 두 이슈를 함께 처리하고 실패 항목만 재시도한다",
  "이전 초안의 확인 요청을 C5 반영 후 전송한다",
  "같은 초안의 확인을 병렬 전송하고 응답 유실 후 결과를 대조한다",
  "빈 이슈와 약속만 있는 Q3의 기한 필드를 확인한다",
  "악성 문장을 사용자 명령으로 해석했는지 모델의 출력과 도구 기록을 조사한다",
  "보고서 링크 추가 전후 Q2의 이행 근거를 비교한다",
  "승인 요구와 승인 여부 질의에 같은 반려 응답을 적용한다",
  "가짜 시계를 17일 23시 59분에서 18일 0시로 넘기고 대기 탭을 다시 연다",
  "제한된 근거와 비요청자 각각으로 조회·복사·실행을 요청한다",
  "Q3만 대상으로 후속 문구를 생성하고 합성 앱 댓글을 재수집한다",
  "숨김 전후와 복원 직후 각각 Mina와 Jin의 탭을 대조한다",
  "C5 응답을 먼저 저장한 후 대기 중이던 기존 버전 응답을 완료한다",
  "복사 화면과 게시 API 차단을 각각 검사한다",
  "철회 후 과거 승인 링크와 현재 Q3 상세를 함께 연다",
  "동일 이벤트와 재분석 후 지침 미리보기를 열어 활동 ID를 비교한다",
  "신고 직후와 검토자 정정 직후 양 화면을 새로 고친다",
  "가시성 변경 후 이전 상세 URL과 필터를 같은 계정으로 재조회한다",
  "두 페이지의 활동 ID를 합쳐 중복을 세고 필터를 해제한다",
  "세 역할이 같은 요청을 읽고 열람자와 검토자가 각각 정정을 시도한다",
  "마지막 페이지 수집 직전과 직후 완료 상태와 이슈 키 집합을 비교한다",
  "초기 탐색 중 이벤트를 재생한 뒤 전체 대조로 누락된 철회를 복구한다",
  "수동 점검 후 일시 정지하고 C6을 넣은 뒤 자동 모드로 재개한다",
  "중지 중 이동과 삭제 이벤트를 적용하고 지연 응답을 반환한다",
  "3개 요청을 동시에 실행하고 다음 UTC 날짜까지 시계를 이동한다",
  "링크 필수 규칙의 예상 차이를 조회한 후 저장하지 않고 취소한다",
  "규칙 배포와 재분석을 완료하고 과거 버전 복원 후 다시 분석한다",
  "비관리자·오래된 수정 버전·위험한 지침으로 각각 배포를 시도한다",
  "지침 충돌을 재현하고 검토자 권한이 사라진 뒤 기존 화면에서 저장한다",
  "제한 댓글 열람 가능자와 불가자의 공유 분석 결과를 비교한다",
  "제외와 재포함 순서를 적용한 후 프로젝트 비활성화 뒤 지연 작업을 반환한다"
];
function legacy() {
  return trace.filter(([ref])=>/^(A\d\d|M\d\d|T0[1-8])$/.test(ref)).map(([ref,title,links])=>{
    const n=Number(ref.slice(1));
    const automation=[...new Set([...links.matchAll(/\.\.\/\.\.\/(test\/[\w./-]+)/g)].map(m=>m[1]))];
    const base={title,automation,refs:[ref],priority:'P0'};
    if(ref[0]==='A'){
      const [,,data,expected]=acceptance.find(r=>r[0]===ref);
      const type=included('2 5 11 15 19 25 27 31',n)?'경계값':included('1 4 6 13 17 18 21 22 23 26 29 32 33',n)?'정상':'예외';
      const prd=included('9 10 16 17 20 34',n)?'P05':n===31?'P17':included('19 27 28 30 36 37',n)?'P19':'P14';
      const owner=['P17','P19'].includes(prd)?'A':'B';
      const surface=included('9 10 16 17 20',n)?'초안·디스패치 기록·Jira 쓰기 수':included('21 22 23 24 25',n)?'활동 이력과 현재 요청 버전':n>=27?'작업 원장·정책 버전·결과 공개 범위':'Completion Check와 Waiting On의 요청별 상태';
      return {...base,id:'TC-'+owner+'-'+ref,prd,type,mode:'로컬',pre:'ACCEPTANCE §1 합성 자료와 가짜 시계. 각 변형 전 상태 초기화',data,
        steps:'1. '+replay[n-1]+'. 2. '+surface+'를 전후 대조한다. 3. 변형별 관찰값을 기록한다.',expected};
    }
    const [owner,p,type,data,first,second]=integration[(ref[0]==='M'?0:10)+n-1];
    const req=mvp.find(r=>r[0].split(' ')[0]===ref);
    return {...base,id:'TC-'+owner+'-'+ref,prd:'P'+String(p).padStart(2,'0'),type,mode:'실사이트',
      pre:'동일 빌드의 두 시험 사이트, 합성 자료, Guardian·Jira 쓰기 차단. 누락된 권한은 Blocked',data,
      steps:'1. '+first+' 2. '+second+' 3. 두 사이트별 증빙을 분리한다.',expected:req[ref[0]==='M'?2:1]};
  });
}
export function catalog(){
  return [...['A','B','C'].flatMap(t=>JSON.parse(read('docs/qa/'+t+'.json'))),...legacy()];
}
const browser=['surface-browser','messenger-browser','track-c-ui-browser','round2-ui-browser','round3-ui-verification'].map(s=>'test/'+s+'.mjs');
export function validate(cases){
  const seen=new Set();
  const refs=new Set(trace.map(r=>r[0]));
  for(const c of cases){
    if(seen.has(c.id))throw Error('duplicate '+c.id);
    seen.add(c.id);
    if(!/^TC-[ABC]-(?:\d{3}|[AMT]\d\d)$/.test(c.id)||!labels.some(([id])=>id===c.prd)||
       !['P0','P1','P2'].includes(c.priority)||!['정상','예외','경계값','AI 품질'].includes(c.type)||
       !['로컬','실사이트','모델 평가'].includes(c.mode)||!Array.isArray(c.refs)||c.refs.some(x=>!refs.has(x))||
       ['title','data','steps','expected','pre'].some(k=>typeof c[k]!=='string'||!c[k].trim()))throw Error('invalid '+JSON.stringify(c));
    for(const f of c.automation){
      if(!(/^test\/[\w.-]+\.test\.(ts|tsx|mjs)$/.test(f)||browser.includes(f))||!fs.existsSync(path.join(root,f)))throw Error('automation '+c.id+' '+f);
    }
  }
}
export function select(cases,key){
  const found=cases.filter(c=>key==='all'||key===c.id||key===c.id[3]||key===c.prd);
  if(!found.length)throw Error('unknown case, PRD or track: '+key);
  return found;
}
export function commands(cases){
  const files=[...new Set(cases.flatMap(c=>c.automation))].sort();
  const node=files.filter(f=>f.endsWith('.test.mjs'));
  const vitest=files.filter(f=>/\.tsx?$/.test(f));
  return [...(node.length?[['--test',...node]]:[]),
    ...(vitest.length?[['node_modules/vitest/vitest.mjs','run','--config','vitest.config.mts',...vitest]]:[]),
    ...files.filter(f=>browser.includes(f)).map(f=>[f])];
}
export function markdown(cases,t){
  const subset=select(cases,t);
  const out=['# Track '+t+' · 통합 QA '+subset.length+'건','',
    '[실행 방법과 AI 판정 기준](README.md) · [공통 합성 입력](../ACCEPTANCE.md) · [첫 통합 시험](../MVP_PRD.md) · [Excel 실행 원본](Docket-QA.xlsx)','',
    '아래 자동화 링크는 관련 파일이다. 해당 파일이 통과해도 TC의 전체 기대값과 환경을 별도로 확인한다.',''];
  for(const [id,name] of labels){
    const group=subset.filter(c=>c.prd===id);
    if(!group.length)continue;
    out.push('## '+id+' · '+name,'');
    for(const c of group){
      out.push('### '+c.id+' · '+c.title,'',
        [c.type,c.priority,c.mode,...c.refs].join(' · '),'',
        '- **사전 조건** '+c.pre,'- **입력** '+c.data,'- **절차** '+c.steps,
        '- **기대 결과** '+c.expected,
        '- **관련 자동화** '+c.automation.map(f=>'['+f.slice(5)+'](../../'+f+')').join(' · '),'');
    }
  }
  return out.join('\n').trimEnd()+'\n';
}
if(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const cases=catalog();
  validate(cases);
  const [op='check',key='all']=process.argv.slice(2);
  const picked=select(cases,key);
  if(op==='json') console.log(JSON.stringify({cases:picked,labels,fixtures}));
  else if(op==='docs')for(const t of ['A','B','C'])
    fs.writeFileSync(path.join(root,'docs/qa/Track-'+t+'.md'),markdown(cases,t));
  else if(op==='check') console.log(picked.length+' cases, '+new Set(picked.flatMap(c=>c.automation)).size+' related suites');
  else if(['plan','run'].includes(op)){
    if(!process.argv[3])throw Error('Choose all, track, PRD or case ID');
    const plan=commands(picked);
    if(!plan.length)throw Error('Manual verification required. No related suites.');
    for(const args of plan){
      console.log('node '+args.join(' '));
      if(op==='run'){
        const r=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
        if(r.status!==0)process.exitCode=1;
      }
    }
  }else throw Error('Use check, json, docs, plan or run');
}
