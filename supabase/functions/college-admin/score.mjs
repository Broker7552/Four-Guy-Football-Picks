const norm=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
const date=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value)).replaceAll('-','');
const names=team=>[team?.displayName,team?.shortDisplayName,team?.location,team?.abbreviation].filter(Boolean).map(norm);

export function matchFinalScores(games, events) {
  return games.map(game=>{
    const matches=events.filter(event=>{
      const competitors=event.competitions?.[0]?.competitors||[];
      const home=competitors.find(c=>c.homeAway==='home');
      const away=competitors.find(c=>c.homeAway==='away');
      return home&&away&&names(home.team).includes(norm(game.home_team))&&names(away.team).includes(norm(game.away_team))&&date(event.date)===date(game.kickoff_at);
    });
    if(matches.length!==1) throw new Error('Final score match missing or ambiguous: '+game.away_team+' at '+game.home_team);
    const event=matches[0];
    if(!event.status?.type?.completed) throw new Error('Game is not final: '+game.away_team+' at '+game.home_team);
    const competitors=event.competitions[0].competitors;
    const home=Number(competitors.find(c=>c.homeAway==='home')?.score);
    const away=Number(competitors.find(c=>c.homeAway==='away')?.score);
    if(!Number.isInteger(home)||!Number.isInteger(away)||home<0||away<0) throw new Error('Invalid final score: '+game.away_team+' at '+game.home_team);
    return {game_id:game.id,home_score:home,away_score:away};
  });
}

export async function fetchFinalScores(games,fetcher=fetch) {
  if(!games.length) throw new Error('There are no published games to settle');
  const requests=[...new Set(games.map(g=>g.sport+'|'+date(g.kickoff_at)))];
  const batches=await Promise.all(requests.map(async key=>{
    const [sport,day]=key.split('|');
    const league=sport==='nfl'?'nfl':'college-football';
    const response=await fetcher('https://site.api.espn.com/apis/site/v2/sports/football/'+league+'/scoreboard?dates='+day+'&limit=250',{signal:AbortSignal.timeout(20000)});
    if(!response.ok) throw new Error('Final score feed failed for '+day+' ('+response.status+')');
    const body=await response.json();
    if(!Array.isArray(body.events)) throw new Error('Final score feed is incomplete for '+day);
    return body.events;
  }));
  return matchFinalScores(games,batches.flat());
}
