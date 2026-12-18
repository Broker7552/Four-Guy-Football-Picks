// The pool's week is anchored to its pick deadline, not the NFL's week number.
// Import games after the Friday 5 PM ET deadline through Monday night. Thursday games are never pool games.
export function buildNflGames(events, week) {
  if (!Array.isArray(events)) throw new Error('NFL provider returned an unexpected response');
  const start=Date.parse(week.picks_due_at), end=start+6*86400000;
  const games=[];
  for (const event of events) {
    const kickoff=Date.parse(event.date);
    if (!Number.isFinite(kickoff) || kickoff<=start || kickoff>=end) continue;
    const day=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short'}).format(kickoff);
    if (day==='Thu') continue;
    const teams=event.competitions?.[0]?.competitors || [];
    const home=teams.find(t=>t.homeAway==='home')?.team?.displayName;
    const away=teams.find(t=>t.homeAway==='away')?.team?.displayName;
    if (!home || !away) throw new Error('NFL schedule is missing teams');
    const market=event.competitions?.[0]?.odds?.find(o=>o.provider?.name==='DraftKings');
    const h=Number(market?.pointSpread?.home?.close?.line);
    const a=Number(market?.pointSpread?.away?.close?.line);
    if (!Number.isFinite(h) || !Number.isFinite(a) || h!==-a || h===0) throw new Error('DraftKings spread unavailable for '+away+' at '+home);
    const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',hourCycle:'h23'}).format(kickoff));
    games.push({week_id:week.id,sport:'nfl',game_date:new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(kickoff),kickoff_at:new Date(kickoff).toISOString(),venue:event.competitions?.[0]?.venue?.fullName || null,home_team:home,away_team:away,favorite_team:h<0?home:away,spread:Math.min(h,a),point_value:day==='Mon'||(day==='Sun'&&hour>=20)?2:1,selected_for_pool:false,published:false});
  }
  if (!games.length || new Set(games.map(g=>g.away_team+'|'+g.home_team)).size!==games.length) throw new Error('NFL schedule is empty or duplicated');
  return games.sort((a,b)=>a.kickoff_at.localeCompare(b.kickoff_at));
}

export async function fetchNflGames(week, fetcher=fetch) {
  const start=Date.parse(week.picks_due_at), events=[];
  // ESPN's date-filtered schedule includes DraftKings spreads on each event.
  // Never silently omit a scheduled game when its spread is unavailable.
  const dates=new Set();
  for (let i=0;i<7;i++) dates.add(new Date(start+i*86400000).toISOString().slice(0,10).replaceAll('-',''));
  const daily=await Promise.all([...dates].map(async date=>{
    const response=await fetcher('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates='+date+'&limit=250',{signal:AbortSignal.timeout(20000)});
    if (!response.ok) throw new Error('NFL schedule request failed ('+response.status+')');
    const body=await response.json();
    if (!Array.isArray(body.events)) throw new Error('NFL schedule response is incomplete');
    return body.events;
  }));
  daily.forEach(rows=>events.push(...rows));
  const unique=[...new Map(events.map(e=>[e.id,e])).values()];
  return buildNflGames(unique,week);
}
