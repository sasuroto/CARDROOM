// Offline test for scripts/calendar-crosscheck.mjs. Fixtures follow the OpenLigaDB and football-data.org v4 schemas.
const assert=require('node:assert');
(async()=>{
 const {tokens,sameTeam,compare,fetchSecondSource,crosscheck}=await import('../scripts/calendar-crosscheck.mjs');
 // Names differ between ESPN (English) and German sources.
 for(const [a,b] of [['1. FC Köln','FC Cologne'],['FC Bayern München','Bayern Munich'],['Borussia Mönchengladbach','Borussia Monchengladbach'],['1. FSV Mainz 05','Mainz'],['Bayer 04 Leverkusen','Bayer Leverkusen'],['SpVgg Greuther Fürth','Greuther Furth'],['1. FC Nürnberg','1. FC Nürnberg'],['Hamburger SV','Hamburg SV'],['TSG Hoffenheim','TSG Hoffenheim'],['Man City','Manchester City']])assert.ok(sameTeam(a,b),a+' ~ '+b);
 for(const [a,b] of [['Borussia Dortmund','Borussia Mönchengladbach'],['Eintracht Frankfurt','Eintracht Braunschweig'],['Real Madrid','Real Sociedad'],['Manchester United','Newcastle United'],['FC Schalke 04','FC Augsburg']])assert.ok(!sameTeam(a,b),a+' !~ '+b);
 assert.deepStrictEqual(tokens('1. FC Köln'),['cologne']);

 const days=['2026-12-05','2026-12-06'],PRE=Date.parse('2026-12-05T08:00:00Z');
 const S=(id,home,away,date,o={})=>({id,league:'bundesliga',home,away,date,statusName:'STATUS_SCHEDULED',...o});
 const O=(home,away,date,status='SCHEDULED')=>({league:'bundesliga',home,away,date,status,source:'OpenLigaDB'});
 const ids=r=>r.findings.map(f=>f.id);
 // Agreement: nothing reported.
 let r=compare([S('1','Bayern Munich','Mainz','2026-12-05T14:30Z')],[O('FC Bayern München','1. FSV Mainz 05','2026-12-05T14:30:00Z')],days,['bundesliga']);
 assert.deepStrictEqual([ids(r),r.matched],[[],1]);
 // Reschedule: same pairing, different kickoff — even when the source moved it outside the checked days.
 r=compare([S('1','Bayern Munich','Mainz','2026-12-05T14:30Z')],[O('FC Bayern München','1. FSV Mainz 05','2026-12-08T19:30:00Z')],days,['bundesliga']);
 assert.deepStrictEqual(ids(r),['crosscheck:time:1']);assert.strictEqual(r.findings[0].severity,'critical');assert.match(r.findings[0].message,/05\.12, 18:30.*08\.12, 23:30/);
 // Cancellation known to one side only (football-data.org status vocabulary).
 r=compare([S('1','Arsenal','Chelsea','2026-12-05T15:00Z',{league:'epl'})],[{league:'epl',home:'Arsenal',away:'Chelsea',date:'2026-12-05T15:00:00Z',status:'POSTPONED',source:'football-data.org'}],days,['epl'],PRE);
 assert.deepStrictEqual(ids(r),['crosscheck:status:1']);assert.strictEqual(r.findings[0].severity,'critical');
 r=compare([S('1','Arsenal','Chelsea','2026-12-05T15:00Z',{league:'epl',statusName:'STATUS_POSTPONED'})],[{league:'epl',home:'Arsenal',away:'Chelsea',date:'2026-12-05T15:00:00Z',status:'POSTPONED',source:'football-data.org'}],days,['epl']);
 assert.deepStrictEqual(ids(r),[]);
 // Live case, 06.12.2026: Heerenveen — Cambuur was stopped in play (flares on the pitch). The site showed a suspension,
 // football-data.org still showed play. That is a warning about the match, never a calendar alarm and never an issue.
 {const live=Date.parse('2026-12-06T13:05:00Z'),e=S('7','Heerenveen','SC Cambuur','2026-12-06T11:15Z',{league:'eredivisie',state:'in',statusName:'STATUS_SUSPENDED'}),o={league:'eredivisie',home:'Heerenveen',away:'Cambuur',date:'2026-12-06T11:15:00Z',status:'IN_PLAY',source:'football-data.org'};
  const x=compare([e],[o],days,['eredivisie'],live);assert.deepStrictEqual(x.findings.map(f=>[f.id,f.severity]),[['crosscheck:interrupted:7','warning']]);assert.match(x.findings[0].message,/прерван/);
  // Same labels before kickoff would be a real calendar discrepancy.
  assert.deepStrictEqual(compare([{...e,state:'pre'}],[{...o,status:'TIMED'}],days,['eredivisie'],Date.parse('2026-12-06T08:00:00Z')).findings.map(f=>f.severity),['critical']);
  // Abandoned after kickoff on the source side only is also an in-play interruption.
  assert.deepStrictEqual(compare([{...e,statusName:'STATUS_SECOND_HALF'}],[{...o,status:'SUSPENDED'}],days,['eredivisie'],live).findings.map(f=>f.severity),['warning']);}
 // Live case, 06.12.2026: ADO Den Haag — Excelsior was called off; football-data.org showed POSTPONED with a placeholder
 // date while the site still showed the original kickoff. One finding (the status), not a second one about the time.
 {const x=compare([S('8','ADO Den Haag','Excelsior','2026-12-06T15:45Z',{league:'eredivisie',state:'pre'})],[{league:'eredivisie',home:'ADO Den Haag',away:'Excelsior',date:'2026-12-06T00:00:00Z',status:'POSTPONED',source:'football-data.org'}],days,['eredivisie'],Date.parse('2026-12-06T14:10:00Z'));
  assert.deepStrictEqual(x.findings.map(f=>[f.id,f.severity]),[['crosscheck:status:8','critical']]);}
 // Home and away swapped.
 r=compare([S('1','Mainz','Bayern Munich','2026-12-05T14:30Z')],[O('FC Bayern München','1. FSV Mainz 05','2026-12-05T14:30:00Z')],days,['bundesliga']);
 assert.deepStrictEqual(ids(r),['crosscheck:home-away:1']);
 // Missing on either side is a warning; a league the source did not answer for is not compared at all.
 r=compare([S('1','Bayern Munich','Mainz','2026-12-05T14:30Z')],[O('VfB Stuttgart','SC Freiburg','2026-12-06T14:30:00Z'),O('RB Leipzig','FC Augsburg','2026-12-09T14:30:00Z')],days,['bundesliga']);
 assert.deepStrictEqual(r.findings.map(f=>f.severity),['warning','warning']);assert.ok(ids(r)[0].startsWith('crosscheck:unmatched-site'));assert.ok(ids(r)[1].startsWith('crosscheck:unmatched-source'));
 assert.deepStrictEqual(compare([S('1','A','B','2026-12-05T14:30Z')],[],days,[]).findings,[]);
 // Midnight by Batumi: 20:30Z on the 4th is 00:30 on the 5th and belongs to the checked day.
 r=compare([S('1','Bayern Munich','Mainz','2026-12-04T20:30Z')],[],days,['bundesliga']);assert.strictEqual(r.findings.length,1);

 // Live spellings seen on 05.12.2026: short names must not produce "missing on both sides" pairs.
 {const L=(id,league,home,away,date)=>({id,league,home,away,date,statusName:'STATUS_SCHEDULED'}),F=(league,home,away,date)=>({league,home,away,date,status:'TIMED',source:'football-data.org'});
  const site=[L('1','championship','Burnley','Preston North End','2026-12-06T12:00Z'),L('2','championship','Sheffield United','West Ham United','2026-12-05T20:00Z'),L('3','championship','Stoke City','Queens Park Rangers','2026-12-05T15:00Z'),L('4','laliga','Barcelona','Celta Vigo','2026-12-05T20:00Z'),L('5','primeira','Estrela','Gil Vicente','2026-12-06T15:30Z')];
  const src=[F('championship','Burnley','Preston NE','2026-12-06T12:00:00Z'),F('championship','Sheffield Utd','West Ham','2026-12-05T20:00:00Z'),F('championship','Stoke','QPR','2026-12-05T15:00:00Z'),F('laliga','Barça','Celta','2026-12-05T20:00:00Z'),F('primeira','Amadora','Gil Vicente','2026-12-06T15:30:00Z')];
  const x=compare(site,src,['2026-12-05','2026-12-06'],['championship','laliga','primeira']);assert.deepStrictEqual([x.findings,x.matched],[[],5]);
  // The fallback needs the same kickoff: an unknown name at another time stays a warning, and two different fixtures at one time are not merged.
  assert.deepStrictEqual(compare([site[2]],[F('championship','Stoke','QPR','2026-12-05T17:30:00Z')],['2026-12-05'],['championship']).findings.map(f=>f.severity),['warning','warning']);
  assert.strictEqual(compare([L('9','epl','Arsenal','Chelsea','2026-12-05T15:00Z')],[F('epl','Everton','Fulham','2026-12-05T15:00:00Z')],['2026-12-05'],['epl']).findings.length,2);
  // Live spellings seen on 07.12.2026 (football-data.org short names in the Champions League).
  assert.deepStrictEqual(compare([L('10','ucl','Slovan Bratislava','Shakhtar Donetsk','2026-12-09T17:45Z'),L('11','ucl','Benfica','Slovan Bratislava','2026-12-09T20:00Z')],[F('ucl','Sl. Bratislava','Shaktar','2026-12-09T17:45:00Z'),F('ucl','SL Benfica','Sl. Bratislava','2026-12-09T20:00:00Z')],['2026-12-09'],['ucl']).findings,[]);}
 // Fetching: season year from the date, no token → football-data.org is not called, errors leave leagues uncovered.
 const now=Date.parse('2026-12-05T12:00:00Z'),calls=[];
 const f=async(url,init)=>{calls.push([url,init.headers]);if(url.includes('/bl2/'))return {status:500,json:async()=>null};
  if(url.includes('openligadb'))return {status:200,json:async()=>[{matchDateTimeUTC:'2026-12-05T14:30:00Z',team1:{teamName:'FC Bayern München'},team2:{teamName:'1. FSV Mainz 05'},matchIsFinished:false}]};
  return {status:200,json:async()=>({matches:[{utcDate:'2026-12-05T15:00:00Z',status:'TIMED',competition:{code:'PL'},homeTeam:{name:'Arsenal FC',shortName:'Arsenal'},awayTeam:{name:'Chelsea FC',shortName:'Chelsea'}}]})}};
 let src=await fetchSecondSource(now,days,{fetcher:f,token:''});
 assert.deepStrictEqual([src.covered,src.failed.length,src.tokenPresent],[['bundesliga'],1,false]);
 assert.ok(calls[0][0].endsWith('/getmatchdata/bl1/2026'));assert.ok(!calls.some(c=>c[0].includes('football-data')));
 assert.ok((await fetchSecondSource(Date.parse('2027-03-01T00:00:00Z'),days,{fetcher:async u=>{calls.push([u,{}]);return {status:404,json:async()=>null}},token:''})).covered.length===0&&calls.at(-1)[0].endsWith('/2026'));
 calls.length=0;src=await fetchSecondSource(now,days,{fetcher:f,token:'t'});
 const fd=calls.find(c=>c[0].includes('football-data'));assert.ok(fd[0].includes('dateFrom=2026-12-02&dateTo=2026-12-09'));assert.strictEqual(fd[1]['X-Auth-Token'],'t');
 assert.ok(!calls.some(c=>c[0].includes('openligadb')&&c[1]['X-Auth-Token']),'the key is sent to football-data.org only');
 assert.ok(src.covered.includes('epl')&&src.other.some(o=>o.league==='epl'&&o.home==='Arsenal'));
 // End to end over a probe snapshot.
 const snap={today:'2026-12-05',paths:{'/api/matches?date=2026-12-05&league=all':{status:200,body:{events:[S('1','Bayern Munich','Mainz','2026-12-05T14:30Z'),S('2','Ajax','PSV','2026-12-05T15:00Z',{league:'eredivisie'}),S('3','Parma','Bari','2026-12-05T15:00Z',{league:'serieb'})]}},'/api/matches?date=2026-12-06&league=all':{status:200,body:{events:[]}}}};
 const c=await crosscheck(snap,now,{fetcher:f,token:''});
 assert.deepStrictEqual([c.matched,c.findings.length,c.notCovered],[1,0,['eredivisie','serieb']]);
 console.log('calendar-crosscheck: ok');
})().catch(e=>{console.error(e);process.exit(1)});
// The probe's command-line entry must start and finish with the cross-check wired in (no network needed: every request fails fast).
{const {spawnSync}=require('node:child_process');const r=spawnSync(process.execPath,['scripts/pipeline-probe.mjs'],{env:{...process.env,CARDROOM_URL:'http://127.0.0.1:9',HTTPS_PROXY:'',https_proxy:''},encoding:'utf8',timeout:120000});
 require('node:assert').ok([0,1].includes(r.status),'probe CLI exit '+r.status+' '+r.stderr.slice(0,300));const out=JSON.parse(r.stdout);require('node:assert').ok('crosscheck' in out.categories);}
