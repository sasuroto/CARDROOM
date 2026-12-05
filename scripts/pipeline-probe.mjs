// CARDROOM pipeline probe: an outside-in check of what a visitor actually receives.
// It only issues the same fixed GET requests a visitor's browser makes. It never sends
// credentials, never calls the refresh endpoints (/api/referees?league=, forced /api/data)
// and never retries a 403/429. `evaluate` is pure so the rules are testable offline.
export const SITE='https://cardroom-europe.lush-flute-9375.chatgpt.site';
export const TZ='Asia/Tbilisi'; // Batumi and Tbilisi share UTC+4, no DST.
const H=3600000;
export const localDay=(v,tz=TZ)=>new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(v));
export const shiftDay=(day,n)=>new Date(Date.parse(day+'T12:00:00Z')+n*24*H).toISOString().slice(0,10);
const age=(iso,now)=>Number.isFinite(Date.parse(iso))?now-Date.parse(iso):Infinity;
const hours=ms=>Number.isFinite(ms)?Math.round(ms/H*10)/10:null;

/**
 * @param snap {paths:{[path]:{status:number,body:any}}, today:string}
 * @param now  epoch ms
 * @param prev previous run's `baseline` (or null) — used only for coverage-drop detection
 * @returns {findings:[{id,category,severity,message}], baseline, categories}
 */
export function evaluate(snap,now,prev=null){
 const findings=[],add=(id,category,severity,message)=>findings.push({id,category,severity,message});
 const get=p=>snap.paths[p]||{status:0,body:null};
 // 1. Access. A refusal is reported, not worked around.
 for(const [path,r] of Object.entries(snap.paths)){
  if(r.status===200)continue;
  const kind=r.status===403?'доступ запрещён (403) — не повторять и не обходить':r.status===429?'ограничение частоты (429)':r.status===0?'нет ответа':'HTTP '+r.status;
  add('access:'+path.split('?')[0]+':'+r.status,'access',path.startsWith('/api/matches')||path==='/api/health'?'critical':'warning',`${path}: ${kind}`);
 }
 // 2. Calendar and results, per requested Tbilisi day. One fresh category proves nothing about the others.
 const baseline={days:{}};
 for(const [label,offset] of [['yesterday',-1],['today',0],['tomorrow',1]]){
  const day=shiftDay(snap.today,offset),r=get(`/api/matches?date=${day}&league=all`);
  if(r.status!==200||!r.body)continue;
  const b=r.body,events=Array.isArray(b.events)?b.events:null;
  if(!events){add(`schedule:${label}:malformed`,'schedule','critical',`${day}: ответ без списка матчей`);continue}
  if(Array.isArray(b.errors)&&b.errors.length)add(`schedule:${label}:league-errors`,'schedule','warning',`${day}: источник не ответил по турнирам: ${b.errors.join(', ')}`);
  const stale=events.filter(e=>e.stale||e.statusStale);
  if(stale.length)add(`schedule:${label}:stale`,'schedule','warning',`${day}: ${stale.length} из ${events.length} матчей показаны из сохранённого среза`);
  // The freshness mark must describe a real attempt: never in the future, never older than the longest TTL (30 min) plus grace.
  const checked=age(b.checkedAt,now);
  if(checked<-60000)add(`schedule:${label}:future-stamp`,'schedule','critical',`${day}: отметка проверки в будущем (${b.checkedAt})`);
  else if(checked>H&&!(b.retryAfter>now))add(`schedule:${label}:not-refreshed`,'schedule','warning',`${day}: календарь не обновлялся ${hours(checked)} ч`);
  const ids=new Set(),pairs=new Set(),dupes=[];
  for(const e of events){
   const pair=[e.league,e.home,e.away,String(e.date).slice(0,10)].join('|');
   if(ids.has(e.id)||pairs.has(pair))dupes.push(e.id);ids.add(e.id);pairs.add(pair);
  }
  if(dupes.length)add(`schedule:${label}:duplicates`,'schedule','critical',`${day}: дубли матчей: ${dupes.join(', ')}`);
  // Midnight rule: a 23:30 Tbilisi kickoff belongs to that day, 00:15 to the next one.
  const wrongDay=events.filter(e=>localDay(e.date)!==day);
  if(wrongDay.length)add(`schedule:${label}:wrong-day`,'schedule','critical',`${day}: ${wrongDay.length} матч(ей) с другой датой по Батуми: ${wrongDay.map(e=>e.id).join(', ')}`);
  if(b.timezone&&b.timezone!==TZ)add(`schedule:${label}:timezone`,'schedule','critical',`${day}: часовой пояс ответа ${b.timezone}`);
  const leagues=new Set(events.map(e=>e.league));
  baseline.days[day]={events:events.length,leagues:leagues.size};
  const before=prev?.days?.[day];
  // A sudden drop for the SAME calendar day is suspicious; a naturally small day is not.
  if(before&&before.events>=6&&events.length<before.events*0.5)add(`schedule:${label}:coverage-drop`,'schedule','critical',`${day}: было ${before.events} матчей, стало ${events.length}`);
  if(before&&before.events>0&&events.length===0)add(`schedule:${label}:emptied`,'schedule','critical',`${day}: календарь опустел (было ${before.events})`);
  // Results: a match that kicked off long ago must have reached full time.
  const unfinished=events.filter(e=>e.state!=='post'&&!/POSTPONED|CANCELED|ABANDONED|SUSPENDED/.test(String(e.statusName))&&age(e.date,now)>3.5*H);
  if(unfinished.length)add(`results:${label}:unfinished`,'results','critical',`${day}: ${unfinished.length} матч(ей) без итога спустя 3,5 ч после начала: ${unfinished.map(e=>e.id).join(', ')}`);
  const noScore=events.filter(e=>e.state==='post'&&(e.homeScore==null||e.awayScore==null||e.homeScore===''||e.awayScore===''));
  if(noScore.length)add(`results:${label}:no-score`,'results','critical',`${day}: завершённые матчи без счёта: ${noScore.map(e=>e.id).join(', ')}`);
  if(label==='today'){
   const soon=events.filter(e=>e.state==='pre'&&Date.parse(e.date)-now<24*H&&Date.parse(e.date)>now);
   const noRef=soon.filter(e=>!e.referee);
   if(soon.length&&noRef.length===soon.length)add('referees:today:none','referees','warning',`${day}: ни у одного из ${soon.length} ближайших матчей нет арбитра`);
  }
 }
 // 3. Stored reports: referee appointments, referee statistics, league summaries.
 const health=get('/api/health');
 if(health.status===200&&health.body){
  const h=health.body,refs=Array.isArray(h.referees)?h.referees:[];
  const overdue=refs.filter(r=>!['current','due'].includes(r.state));
  if(overdue.length)add('referees:overdue','referees','warning',`Назначения арбитров не проверялись: ${overdue.length} из ${refs.length} турниров, последняя попытка ${refs.map(r=>r.lastAttempt).filter(Boolean).sort().pop()||'нет'}`);
  const denied=refs.filter(r=>r.statistics?.httpStatus===403).map(r=>r.league);
  if(denied.length)add('refstats:forbidden','refstats','warning',`Источник статистики арбитров отказал в доступе (403): ${denied.join(', ')}`);
  if(h.summary?.state!=='current')add('summary:'+(h.summary?.state||'unknown'),'summary','warning',`Сводки турниров: ${h.summary?.state||'нет данных'}, последняя попытка ${h.summary?.lastAttempt||'нет'}`);
  const c=h.summary?.coverage?.counts;
  if(c&&c.fresh===0)add('summary:no-fresh-blocks','summary','warning',`Сводки: свежих блоков 0 из ${h.summary.coverage.total}`);
  if(h.storage?.state!=='readable')add('storage:'+h.storage?.state,'storage','critical','Хранилище недоступно для чтения');
  // 4. Dead-man check: is the refresh process itself running? "Enabled" is not "executed".
  const last=refs.map(r=>Date.parse(r.lastAttempt)).filter(Number.isFinite).sort((a,b)=>b-a)[0];
  if(!last||now-last>2.5*H)add('scheduler:not-running','scheduler','critical',`Процесс обновления не запускался ${last?hours(now-last)+' ч':'ни разу'} (порог 2,5 ч при часовом расписании)`);
 }
 const rec=get('/api/recovery');
 if(rec.status===200&&rec.body?.backup&&(rec.body.backup.status!=='verified'||rec.body.backup.day!==localDay(now)))add('backup:not-verified-today','backup','warning',`Резервная копия: ${rec.body.backup.status}, день ${rec.body.backup.day}`);
 const categories={};for(const c of ['access','schedule','results','referees','refstats','summary','scheduler','storage','backup'])categories[c]=findings.some(f=>f.category===c&&f.severity==='critical')?'critical':findings.some(f=>f.category===c)?'warning':'ok';
 // Not probed on purpose: each lineup read costs provider requests. Reported as unknown, never as healthy.
 categories.lineups='not-probed';categories.odds='no-source';
 return {findings,baseline,categories};
}

/** One notification per incident: compare the open set with the previous run. */
export function diffIncidents(previousIds,findings){
 const now=findings.filter(f=>f.severity==='critical').map(f=>f.id).sort(),before=[...(previousIds||[])].sort();
 return {opened:now.filter(id=>!before.includes(id)),recovered:before.filter(id=>!now.includes(id)),persisting:now.filter(id=>before.includes(id)),current:now};
}

export async function collect(base=SITE,now=Date.now(),fetcher=fetch){
 const today=localDay(now),paths=['/api/health','/api/recovery',...[-1,0,1].map(n=>`/api/matches?date=${shiftDay(today,n)}&league=all`)],out={};
 for(const path of paths){ // sequential, one attempt each: a refusal must not be hammered
  try{const r=await fetcher(base+path,{headers:{'User-Agent':'CARDROOM-watchdog/1.0 (+https://github.com/sasuroto/CARDROOM)',Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(60000)});
   let body=null;try{body=await r.json()}catch{}
   out[path]={status:r.status,body};
  }catch{out[path]={status:0,body:null}}
 }
 return {today,paths:out};
}

if(import.meta.url===`file://${process.argv[1]}`){
 const fs=await import('node:fs'),stateFile=process.env.PROBE_STATE||'',prev=stateFile&&fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):null;
 const now=Date.now(),snap=await collect(process.env.CARDROOM_URL||SITE,now),result=evaluate(snap,now,prev?.baseline);
 // Second-source calendar check. Its own failure is reported as "not cross-checked", never as agreement.
 const {crosscheck}=await import('./calendar-crosscheck.mjs');let cross=null;
 try{cross=await crosscheck(snap,now);result.findings.push(...cross.findings);result.categories.crosscheck=cross.findings.some(f=>f.severity==='critical')?'critical':cross.findings.length?'warning':cross.covered.length?'ok':'not-checked'}catch{result.categories.crosscheck='not-checked'}
 const incidents=diffIncidents(prev?.open,result.findings);
 const report={checkedAt:new Date(now).toISOString(),today:snap.today,http:Object.fromEntries(Object.entries(snap.paths).map(([p,r])=>[p,r.status])),categories:result.categories,crosscheck:cross&&{matched:cross.matched,covered:cross.covered,notCovered:cross.notCovered,failed:cross.failed,footballData:cross.footballData},incidents,findings:result.findings};
 if(stateFile)fs.writeFileSync(stateFile,JSON.stringify({open:incidents.current,baseline:{days:Object.fromEntries(Object.entries({...(prev?.baseline?.days||{}),...result.baseline.days}).filter(([d])=>d>=shiftDay(snap.today,-2)))},checkedAt:report.checkedAt}));
 console.log(JSON.stringify(report,null,1));
 process.exitCode=incidents.current.length?1:0;
}
