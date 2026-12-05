// CARDROOM hourly refresh pass — the deterministic replacement for the paused chat automation.
// It calls only the site's own fixed GET handlers (the same ones docs/operations.md lists), in
// sequence, with no credentials. The site is public; if it ever answers 401/403 the pass stops
// and reports, it does not look for another way in. Server handlers do not enforce nextCheckAt
// themselves, so this caller does: a league is refreshed only when its saved deadline has passed.
import {SITE,localDay,shiftDay} from './pipeline-probe.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const STOP=[401,403,429];

/** Which leagues may be refreshed now. Missing report: allowed. Unreadable deadline: blocker, never bypassed. */
export function plan(index,now){
 const due=[],waiting=[],blocked=[];
 for(const id of index.leagues||[]){
  const u=(index.updates||[]).find(x=>x.league===id);
  if(!u||u.persisted===false||!u.nextCheckAt){(u&&u.persisted!==false&&u.runId?blocked:due).push(id);continue}
  const next=Date.parse(u.nextCheckAt);
  if(!Number.isFinite(next))blocked.push(id);else(next<=now?due:waiting).push(id);
 }
 const at=id=>Date.parse((index.updates||[]).find(x=>x.league===id)?.nextCheckAt)||0;
 return {due:due.sort((a,b)=>at(a)-at(b)),waiting,blocked};
}
/** A refresh counts only if the saved report carries the same runId and persisted=true. */
export const confirmed=(fresh,saved)=>!!fresh?.runId&&saved?.updates?.[0]?.runId===fresh.runId&&saved.updates[0].persisted===true;

export async function run(base=SITE,now=Date.now(),{fetcher=fetch,gap=4000}={}){
 const log=[],get=async path=>{try{const r=await fetcher(base+path,{headers:{'User-Agent':'CARDROOM-refresh/1.0 (+https://github.com/sasuroto/CARDROOM)',Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(60000)});let body=null;try{body=await r.json()}catch{}return {status:r.status,body}}catch{return {status:0,body:null}}};
 const out={startedAt:new Date(now).toISOString(),stopped:null,referees:{updated:[],unconfirmed:[],failed:[],waiting:[],blocked:[]},summary:null,calendar:{},log};
 const stop=(path,status)=>{out.stopped=`${path}: HTTP ${status} — проход остановлен, без повторов`;return out};
 const health=await get('/api/health');
 if(STOP.includes(health.status))return stop('/api/health',health.status);
 if(health.status===503||health.body?.status==='unavailable')return stop('/api/health',health.status||503);
 const index=await get('/api/referees');
 if(index.status!==200||!index.body)return stop('/api/referees',index.status);
 const p=plan(index.body,now);out.referees.waiting=p.waiting;out.referees.blocked=p.blocked;
 for(const id of p.due){
  const fresh=await get(`/api/referees?league=${id}`); // exactly one refreshing call per league per pass
  if(STOP.includes(fresh.status))return stop(`/api/referees?league=${id}`,fresh.status);
  if(fresh.status!==200){out.referees.failed.push(id);log.push(`${id}: HTTP ${fresh.status}`);await sleep(gap);continue}
  const saved=await get(`/api/referees?league=${id}&read=1`);
  (confirmed(fresh.body,saved.body)?out.referees.updated:out.referees.unconfirmed).push(id);
  log.push(`${id}: runId ${String(fresh.body?.runId).slice(0,8)} · статистика ${fresh.body?.statsStatus||'нет'} · ошибок ${fresh.body?.errors?.length||0}`);
  // The handler reports a provider limit in its own result: respect it for the rest of the pass.
  if((fresh.body?.errors||[]).some(e=>/HTTP 429/.test(String(e)))){out.stopped=`${id}: источник ограничил частоту — остальные турниры отложены до следующего часа`;break}
  await sleep(gap);
 }
 // Summaries keep their own six-hour interval inside the handler; two reads show whether a pass happened.
 const a=await get('/api/data');if(STOP.includes(a.status))return stop('/api/data',a.status);
 await sleep(gap);const b=await get('/api/data');
 out.summary={status:b.status,lastAttempt:b.body?.lastAttempt||null,refreshStatus:b.body?.refreshStatus||null,updatedFields:b.body?.updatedFields??null,errors:(b.body?.refreshErrors||[]).length,advanced:!!a.body&&!!b.body&&a.body.lastAttempt!==b.body.lastAttempt};
 const today=localDay(now);
 for(const [label,day] of [['today',today],['yesterday',shiftDay(today,-1)]]){
  const r=await get(`/api/matches?date=${day}&league=all`);if(STOP.includes(r.status))return stop('/api/matches',r.status);
  out.calendar[label]={day,status:r.status,events:r.body?.events?.length??null,errors:r.body?.errors||null,checkedAt:r.body?.checkedAt||null,journal:r.body?.journal?.status||null};
 }
 out.completedAt=new Date().toISOString();return out;
}
if(import.meta.url===`file://${process.argv[1]}`){
 const out=await run(process.env.CARDROOM_URL||SITE);console.log(JSON.stringify(out,null,1));
 // A stopped or unconfirmed pass must be visible as a failed run in the scheduler's history.
 process.exitCode=out.stopped||out.referees.unconfirmed.length||out.referees.failed.length||out.referees.blocked.length?1:0;
}
