// Offline test for scripts/refresh-pass.mjs: deadlines are respected, a refusal stops the pass,
// and an unconfirmed write is never reported as an update.
const assert=require('node:assert');
(async()=>{
 const {plan,confirmed,run}=await import('../scripts/refresh-pass.mjs');
 const now=Date.parse('2026-12-05T12:00:00Z'),iso=m=>new Date(now+m*60000).toISOString();
 const index={leagues:['epl','laliga','ucl','new','bad'],updates:[
  {league:'epl',runId:'a',persisted:true,nextCheckAt:iso(-5)},{league:'laliga',runId:'b',persisted:true,nextCheckAt:iso(20)},
  {league:'ucl',runId:'c',persisted:true,nextCheckAt:iso(-600)},{league:'new',status:'not-checked',persisted:false},{league:'bad',runId:'d',persisted:true,nextCheckAt:'soon'}]};
 assert.deepStrictEqual(plan(index,now),{due:['new','ucl','epl'],waiting:['laliga'],blocked:['bad']});
 assert.ok(confirmed({runId:'x'},{updates:[{runId:'x',persisted:true}]}));
 assert.ok(!confirmed({runId:'x'},{updates:[{runId:'y',persisted:true}]}));assert.ok(!confirmed({runId:'x'},{updates:[{runId:'x',persisted:false}]}));

 const site=(over={})=>{const calls=[];const f=async url=>{const p=url.replace('https://x.test','');calls.push(p);
   const hit=Object.keys(over).find(k=>p.startsWith(k));if(hit)return over[hit](p);
   const j=b=>({status:200,json:async()=>b});
   if(p==='/api/health')return j({status:'degraded'});if(p==='/api/referees')return j(index);
   const m=p.match(/league=(\w+)(&read=1)?/);
   if(p.startsWith('/api/referees')&&m)return m[2]?j({updates:[{runId:'run-'+m[1],persisted:true}]}):j({runId:'run-'+m[1],statsStatus:'updated',errors:[]});
   if(p==='/api/data')return j({lastAttempt:'t'+calls.filter(c=>c==='/api/data').length,refreshErrors:[]});
   return j({events:[1,2],errors:[],checkedAt:iso(0),journal:{status:'verified'}})};return {f,calls}};

 let s=site(),out=await run('https://x.test',now,{fetcher:s.f,gap:0});
 assert.deepStrictEqual(out.referees.updated,['new','ucl','epl']);assert.deepStrictEqual(out.referees.waiting,['laliga']);
 assert.ok(!s.calls.includes('/api/referees?league=laliga'),'a league before its deadline is never refreshed');
 assert.strictEqual(s.calls.filter(c=>c==='/api/referees?league=epl').length,1);
 assert.strictEqual(out.summary.advanced,true);assert.strictEqual(out.calendar.today.day,'2026-12-05');assert.strictEqual(out.calendar.yesterday.day,'2026-12-04');
 assert.strictEqual(out.stopped,null);

 // 403 on a refresh call: stop at once, no further leagues, no other endpoints.
 s=site({'/api/referees?league=ucl':()=>({status:403,json:async()=>null})});out=await run('https://x.test',now,{fetcher:s.f,gap:0});
 assert.match(out.stopped,/HTTP 403/);assert.deepStrictEqual(out.referees.updated,['new']);
 assert.ok(!s.calls.some(c=>c.includes('league=epl')||c==='/api/data'||c.startsWith('/api/matches')));
 // Storage unavailable: no writes are attempted.
 s=site({'/api/health':()=>({status:503,json:async()=>({status:'unavailable'})})});out=await run('https://x.test',now,{fetcher:s.f,gap:0});
 assert.ok(out.stopped);assert.strictEqual(s.calls.length,1);
 // Saved report shows another runId: unconfirmed, not updated.
 s=site({'/api/referees?league=epl&read=1':()=>({status:200,json:async()=>({updates:[{runId:'other',persisted:true}]})})});out=await run('https://x.test',now,{fetcher:s.f,gap:0});
 assert.deepStrictEqual(out.referees.unconfirmed,['epl']);
 // Provider rate limit reported by the handler defers the remaining leagues.
 s=site({'/api/referees?league=new':p=>p.endsWith('read=1')?{status:200,json:async()=>({updates:[{runId:'r',persisted:true}]})}:{status:200,json:async()=>({runId:'r',errors:['ESPN: HTTP 429']})}});out=await run('https://x.test',now,{fetcher:s.f,gap:0});
 assert.match(out.stopped,/ограничил/);assert.ok(!s.calls.some(c=>c.includes('league=ucl')));
 console.log('refresh-pass: ok');
})().catch(e=>{console.error(e);process.exit(1)});
