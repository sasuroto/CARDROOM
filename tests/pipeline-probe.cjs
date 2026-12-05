// Offline rules test for scripts/pipeline-probe.mjs. No network: fixtures follow the live response schema.
const assert=require('node:assert');
(async()=>{
 const {evaluate,diffIncidents,localDay,shiftDay,collect}=await import('../scripts/pipeline-probe.mjs');
 const now=Date.parse('2026-12-05T12:00:00Z'),today='2026-12-05',H=3600000;
 const ev=(id,date,o={})=>({id,league:'epl',home:'A'+id,away:'B'+id,date,state:'pre',statusName:'STATUS_SCHEDULED',stale:false,statusStale:false,...o});
 const matches=(events,o={})=>({status:200,body:{events,errors:[],checkedAt:new Date(now-60000).toISOString(),timezone:'Asia/Tbilisi',...o}});
 const ref=(league,o={})=>({league,state:'current',lastAttempt:new Date(now-20*60000).toISOString(),statistics:{state:'fresh',httpStatus:null},...o});
 const health=(o={})=>({status:200,body:{status:'healthy',storage:{state:'readable'},summary:{state:'current',lastAttempt:new Date(now-H).toISOString(),coverage:{counts:{fresh:40},total:80}},referees:[ref('epl'),ref('laliga')],...o}});
 const snap=(o={})=>({today,paths:{'/api/health':health(),'/api/recovery':{status:200,body:{backup:{status:'verified',day:'2026-12-05'}}},
  '/api/matches?date=2026-12-04&league=all':matches([ev('1','2026-12-04T17:00Z',{state:'post',homeScore:'1',awayScore:'0'})]),
  '/api/matches?date=2026-12-05&league=all':matches([ev('2','2026-12-05T15:00Z',{referee:'X'})]),
  '/api/matches?date=2026-12-06&league=all':matches([ev('3','2026-12-06T15:00Z')]),...o}});
 const ids=r=>r.findings.map(f=>f.id);

 // Healthy pipeline: nothing to report; lineups/odds are never reported as healthy.
 let r=evaluate(snap(),now);assert.deepStrictEqual(ids(r),[]);
 assert.strictEqual(r.categories.lineups,'not-probed');assert.strictEqual(r.categories.odds,'no-source');

 // The incident in the brief: health 200/degraded while matches is refused.
 r=evaluate(snap({'/api/matches?date=2026-12-05&league=all':{status:403,body:null}}),now);
 assert.ok(ids(r).includes('access:/api/matches:403'));assert.strictEqual(r.categories.access,'critical');
 assert.match(r.findings[0].message,/не повторять и не обходить/);

 // Midnight by Batumi: 19:59Z is 23:59 on the 5th, 20:00Z is 00:00 on the 6th.
 assert.strictEqual(localDay('2026-12-05T19:59:00Z'),'2026-12-05');assert.strictEqual(localDay('2026-12-05T20:00:00Z'),'2026-12-06');
 assert.strictEqual(shiftDay('2026-12-31',1),'2027-01-01');
 r=evaluate(snap({'/api/matches?date=2026-12-05&league=all':matches([ev('2','2026-12-05T19:30Z'),ev('9','2026-12-05T20:15Z')])}),now);
 assert.deepStrictEqual(ids(r).filter(i=>i.includes('wrong-day')),['schedule:today:wrong-day']);
 assert.match(r.findings.find(f=>f.id.includes('wrong-day')).message,/: 9$/);

 // Duplicates by id and by the same pairing under a different id.
 r=evaluate(snap({'/api/matches?date=2026-12-05&league=all':matches([ev('2','2026-12-05T15:00Z'),ev('7','2026-12-05T15:00Z',{home:'A2',away:'B2'})])}),now);
 assert.ok(ids(r).includes('schedule:today:duplicates'));

 // Coverage drop is measured against the same calendar day only; a small day alone is not an alarm.
 const prev={days:{'2026-12-05':{events:20,leagues:8}}};
 assert.ok(ids(evaluate(snap(),now,prev)).includes('schedule:today:coverage-drop'));
 assert.ok(!ids(evaluate(snap(),now,{days:{'2026-12-05':{events:2,leagues:1}}})).some(i=>i.includes('coverage')));
 assert.ok(ids(evaluate(snap({'/api/matches?date=2026-12-05&league=all':matches([])}),now,{days:{'2026-12-05':{events:3,leagues:1}}})).includes('schedule:today:emptied'));

 // Saved slice is flagged as stale; an old or future freshness mark is not accepted as fresh.
 r=evaluate(snap({'/api/matches?date=2026-12-05&league=all':matches([ev('2','2026-12-05T15:00Z',{stale:true})],{errors:['epl'],checkedAt:new Date(now-3*H).toISOString()})}),now);
 for(const id of ['schedule:today:league-errors','schedule:today:stale','schedule:today:not-refreshed'])assert.ok(ids(r).includes(id),id);
 assert.ok(ids(evaluate(snap({'/api/matches?date=2026-12-05&league=all':matches([],{checkedAt:new Date(now+H).toISOString()})}),now)).includes('schedule:today:future-stamp'));
 // A declared provider cooldown explains an old stamp: no duplicate alarm.
 assert.ok(!ids(evaluate(snap({'/api/matches?date=2026-12-05&league=all':matches([],{checkedAt:new Date(now-3*H).toISOString(),retryAfter:now+H})}),now)).includes('schedule:today:not-refreshed'));

 // Results: kicked off 19 h ago and still not final; postponed fixtures are not a result failure.
 r=evaluate(snap({'/api/matches?date=2026-12-04&league=all':matches([ev('1','2026-12-04T17:00Z',{state:'in'}),ev('4','2026-12-04T16:00Z',{statusName:'STATUS_POSTPONED'}),ev('5','2026-12-04T15:00Z',{state:'post'})])}),now);
 assert.match(r.findings.find(f=>f.id==='results:yesterday:unfinished').message,/: 1$/);
 assert.match(r.findings.find(f=>f.id==='results:yesterday:no-score').message,/: 5$/);

 // Fresh calendar does not make referees fresh: the live 5 December state.
 const dead=new Date('2026-11-10T00:12:48Z').toISOString();
 r=evaluate(snap({'/api/health':health({referees:[ref('epl',{state:'overdue',lastAttempt:dead}),ref('laliga',{state:'overdue',lastAttempt:dead,statistics:{state:'unavailable',httpStatus:403}})],summary:{state:'overdue',lastAttempt:'2026-12-04T17:18:00Z',coverage:{counts:{fresh:0},total:80}}})}),now);
 for(const id of ['referees:overdue','refstats:forbidden','summary:overdue','summary:no-fresh-blocks','scheduler:not-running'])assert.ok(ids(r).includes(id),id);
 assert.strictEqual(r.categories.schedule,'ok');assert.strictEqual(r.categories.scheduler,'critical');

 // One incident, one notification; recovery is reported once.
 const a=diffIncidents([],r.findings);assert.deepStrictEqual(a.opened,['referees:overdue','scheduler:not-running']);
 const b=diffIncidents(a.current,r.findings);assert.deepStrictEqual([b.opened,b.recovered],[[],[]]);assert.strictEqual(b.persisting.length,2);
 const c=diffIncidents(b.current,evaluate(snap(),now).findings);assert.deepStrictEqual(c.recovered,['referees:overdue','scheduler:not-running']);

 // Collector: fixed read paths only, one attempt each, no refresh endpoints, no credentials.
 const seen=[];const s=await collect('https://x.test',now,async(url,init)=>{seen.push([url,init]);return {status:url.includes('matches')?403:200,json:async()=>({})}});
 assert.strictEqual(seen.length,5);assert.ok(seen.every(([u,i])=>!/referees|\/api\/data|league=(?!all)/.test(u)&&!('Authorization' in i.headers)&&i.redirect==='error'));
 assert.strictEqual(s.paths['/api/matches?date=2026-12-05&league=all'].status,403);
 console.log('pipeline-probe: ok');
})().catch(e=>{console.error(e);process.exit(1)});
// Backup day follows the Tbilisi calendar: 21:00Z on the 5th is already the 6th.
(async()=>{const {evaluate}=await import('../scripts/pipeline-probe.mjs');const now=Date.parse('2026-12-05T21:00:00Z');
 const run=day=>evaluate({today:'2026-12-06',paths:{'/api/recovery':{status:200,body:{backup:{status:'verified',day}}}}},now).findings.map(f=>f.id);
 require('node:assert').deepStrictEqual([run('2026-12-06'),run('2026-12-05')],[[],['backup:not-verified-today']]);})().catch(e=>{console.error(e);process.exit(1)});
