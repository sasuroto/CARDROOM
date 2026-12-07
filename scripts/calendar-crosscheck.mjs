// Second-source check of the calendar the site shows. It only FLAGS differences in pairings,
// kickoff time, postponements and cancellations; it never writes to the site and never
// substitutes the second source's data.
//   OpenLigaDB        — Bundesliga, 2. Bundesliga. No key. ODbL 1.0, attribution: openligadb.de.
//   football-data.org — eight more competitions, only when FOOTBALL_DATA_TOKEN is set (free tier,
//                       10 requests/minute). Attribution: "Football data provided by the Football-Data.org API".
// Leagues with no permitted second source are listed as not cross-checked, never as confirmed.
// Kept local on purpose: the probe loads this module while it is still starting, so importing back from it would deadlock.
const localDay=v=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tbilisi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(v));
const shiftDay=(day,n)=>new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
export const OPENLIGA={bundesliga:'bl1',bundesliga2:'bl2'};
export const FOOTBALL_DATA={epl:'PL',ucl:'CL',championship:'ELC',laliga:'PD',seriea:'SA',ligue1:'FL1',eredivisie:'DED',primeira:'PPL'};
const ALIAS={utd:'united',shaktar:'shakhtar',barca:'barcelona',munchen:'munich',koln:'cologne',nurnberg:'nuremberg',monchengladbach:'gladbach',"m'gladbach":'gladbach',internazionale:'inter',sporting:'sporting',hertha:'hertha',athletic:'athletic',atletico:'atletico'};
const NOISE=new Set(['fc','cf','sc','sl','sv','ssc','ac','as','afc','rb','vfb','vfl','tsg','tsv','fsv','spvgg','sg','bsc','rc','ud','cd','sd','rcd','ca','club','de','del','la','le','los','und','the','calcio','football','futbol']);
/** Accent-free team words without legal-form noise and numbers: "1. FC Köln" and "FC Cologne" both become ["cologne"]. */
export function tokens(name){
 const all=String(name||'').replace(/ß/g,'ss').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9' ]+/g,' ').split(/\s+/).filter(Boolean).map(t=>ALIAS[t]||t);
 const kept=all.filter(t=>!NOISE.has(t)&&!/^\d+$/.test(t));return kept.length?kept:all;
}
/** Same club when every word of the shorter name appears in the longer one (prefixes allowed: "Man" ~ "Manchester").
 *  Shared generic words alone are not enough: Real Madrid is not Real Sociedad, Manchester City is not Manchester United. */
export function sameTeam(a,b){
 let x=tokens(a),y=tokens(b);if(!x.length||!y.length)return false;if(x.length>y.length)[x,y]=[y,x];
 const like=(t,u)=>t===u||(t.length>=3&&u.length>=3&&(t.startsWith(u)||u.startsWith(t)));
 return x.every(t=>y.some(u=>like(t,u)));
}
const samePair=(s,o)=>sameTeam(s.home,o.home)&&sameTeam(s.away,o.away);
const swapped=(s,o)=>sameTeam(s.home,o.away)&&sameTeam(s.away,o.home);
const hhmm=iso=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Tbilisi',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(iso));
const OFF=/POSTPONED|CANCEL|ABANDON|SUSPEND/i;

/**
 * @param site  events from the site for the checked days: {id,league,home,away,date,statusName}
 * @param other second-source fixtures for a WIDER window: {league,home,away,date,status,source}
 * @param days  Tbilisi days being checked
 * @param covered league ids the second source actually answered for
 */
export function compare(site,other,days,covered,now=Date.now()){
 const findings=[],add=(id,severity,message)=>findings.push({id,category:'crosscheck',severity,message});
 let matched=0;
 for(const league of covered){
  const mine=site.filter(e=>e.league===league&&days.includes(localDay(e.date))),theirs=other.filter(o=>o.league===league),used=new Set();
  for(const e of mine){
   // Exact pairing first. Otherwise the same league, the same kickoff and one club in the same slot is the same
   // fixture under a short name the matcher does not know ("QPR", "Estrela" for Estrela da Amadora).
   const o=theirs.find(o=>samePair(e,o)&&!used.has(o))||theirs.find(o=>!used.has(o)&&Math.abs(Date.parse(e.date)-Date.parse(o.date))<=5*60000&&(sameTeam(e.home,o.home)||sameTeam(e.away,o.away)));
   if(o){
    used.add(o);matched++;
    const diff=Math.abs(Date.parse(e.date)-Date.parse(o.date))/60000,label=`${league}: ${e.home} — ${e.away}`;
    // A confidently matched pair with a different kickoff is the reliable signal: a reschedule one side has not picked up.
    // A postponed or cancelled fixture carries a placeholder date on some sources: the status finding below says it all.
    if(diff>=10&&!OFF.test(String(e.statusName))&&!OFF.test(String(o.status)))add(`crosscheck:time:${e.id}`,'critical',`${label}: на сайте ${hhmm(e.date)}, у ${o.source} ${hhmm(o.date)} (по Батуми)`);
    const offSite=OFF.test(String(e.statusName)),offOther=OFF.test(String(o.status));
    if(offSite!==offOther){
     // Before kickoff a one-sided postponement or cancellation is a calendar error on one side: alarm.
     // After kickoff it is a match interrupted in play (crowd trouble, weather, floodlights): the sources simply
     // label the pause differently. That is information about the match, not a calendar failure: a warning only.
     const started=Date.parse(e.date)<=now||e.state==='in'||e.state==='post'||/IN_PLAY|PAUSED|LIVE|FINISHED/i.test(String(o.status));
     if(started)add(`crosscheck:interrupted:${e.id}`,'warning',`${label}: матч прерван или приостановлен по ходу игры (сайт: ${e.statusName||'нет'}, ${o.source}: ${o.status||'нет'})`);
     else add(`crosscheck:status:${e.id}`,'critical',`${label}: ${offOther?`${o.source} отмечает перенос или отмену (${o.status}), сайт — нет`:`сайт отмечает перенос или отмену, ${o.source} — нет`}`);
    }
    continue;
   }
   const flip=theirs.find(o=>swapped(e,o)&&Math.abs(Date.parse(e.date)-Date.parse(o.date))<36*3600000);
   if(flip)add(`crosscheck:home-away:${e.id}`,'critical',`${league}: ${e.home} — ${e.away}: у ${flip.source} хозяева и гости наоборот`);
   // No counterpart may also be a spelling the matcher does not know: a warning to look at, not an alarm.
   else add(`crosscheck:unmatched-site:${e.id}`,'warning',`${league}: ${e.home} — ${e.away} (${hhmm(e.date)}) нет во втором источнике`);
  }
  for(const o of theirs)if(!used.has(o)&&days.includes(localDay(o.date))&&!OFF.test(String(o.status))&&!mine.some(e=>swapped(e,o)))
   add(`crosscheck:unmatched-source:${league}:${tokens(o.home).join('-')}:${String(o.date).slice(0,10)}`,'warning',`${league}: ${o.home} — ${o.away} (${hhmm(o.date)}) есть у ${o.source}, на сайте нет`);
 }
 return {findings,matched};
}

const season=now=>{const d=new Date(now);return d.getUTCMonth()>=6?d.getUTCFullYear():d.getUTCFullYear()-1};
const getJson=async(url,headers,fetcher)=>{try{const r=await fetcher(url,{headers:{Accept:'application/json','User-Agent':'CARDROOM-watchdog/1.0 (+https://github.com/sasuroto/CARDROOM)',...headers},redirect:'error',signal:AbortSignal.timeout(30000)});return {status:r.status,body:r.status===200?await r.json():null}}catch{return {status:0,body:null}}};

/** One request per league per run; a refusal or error leaves the league "not cross-checked". */
export async function fetchSecondSource(now,days,{fetcher=fetch,token=(process.env.FOOTBALL_DATA_TOKEN||'').trim()}={}){
 const other=[],covered=[],failed=[];
 for(const [league,code] of Object.entries(OPENLIGA)){
  const r=await getJson(`https://api.openligadb.de/getmatchdata/${code}/${season(now)}`,{},fetcher);
  if(!Array.isArray(r.body)||!r.body.length){failed.push(`${league}: OpenLigaDB HTTP ${r.status}`);continue}
  covered.push(league);
  for(const m of r.body)if(m?.matchDateTimeUTC&&m.team1?.teamName&&m.team2?.teamName)other.push({league,home:m.team1.teamName,away:m.team2.teamName,date:m.matchDateTimeUTC,status:m.matchIsFinished?'FINISHED':'SCHEDULED',source:'OpenLigaDB'});
 }
 if(token){
  const from=shiftDay(days[0],-3),to=shiftDay(days[days.length-1],3),back=Object.fromEntries(Object.entries(FOOTBALL_DATA).map(([k,v])=>[v,k]));
  const r=await getJson(`https://api.football-data.org/v4/matches?dateFrom=${from}&dateTo=${to}&competitions=${Object.values(FOOTBALL_DATA).join(',')}`,{'X-Auth-Token':token},fetcher);
  if(!Array.isArray(r.body?.matches))failed.push(`football-data.org HTTP ${r.status}`);
  else{covered.push(...Object.keys(FOOTBALL_DATA));for(const m of r.body.matches){const league=back[m?.competition?.code];if(league&&m.utcDate&&m.homeTeam?.name&&m.awayTeam?.name)other.push({league,home:m.homeTeam.shortName||m.homeTeam.name,away:m.awayTeam.shortName||m.awayTeam.name,date:m.utcDate,status:m.status,source:'football-data.org'})}}
 }
 return {other,covered,failed,tokenPresent:!!token};
}

export async function crosscheck(snap,now,options){
 const days=[snap.today,shiftDay(snap.today,1)],site=days.flatMap(d=>snap.paths[`/api/matches?date=${d}&league=all`]?.body?.events||[]);
 const src=await fetchSecondSource(now,days,options),result=compare(site,src.other,days,src.covered,now);
 const leagues=[...new Set(site.map(e=>e.league))];
 return {...result,covered:src.covered,failed:src.failed,notCovered:leagues.filter(l=>!src.covered.includes(l)),footballData:src.tokenPresent?'on':'off (нет FOOTBALL_DATA_TOKEN)'};
}
