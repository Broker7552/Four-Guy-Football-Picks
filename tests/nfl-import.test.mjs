import assert from 'node:assert/strict';
import {buildNflGames} from '../supabase/functions/college-admin/nfl.mjs';

const event=(id,date,away,home,homePoint)=>({id,date,competitions:[{competitors:[{homeAway:'away',team:{displayName:away}},{homeAway:'home',team:{displayName:home}}],odds:[{provider:{name:'DraftKings'},pointSpread:{home:{close:{line:String(homePoint)}},away:{close:{line:String(-homePoint)}}}}]}]});
const week={id:12,picks_due_at:'2026-11-25T22:00:00Z'};
const events=[
  event('wed','2026-11-26T01:00:00Z','Green Bay Packers','Los Angeles Rams',-2.5),
  event('thu','2026-11-26T18:00:00Z','Chicago Bears','Detroit Lions',2.5),
  event('sun','2026-11-30T01:20:00Z','Las Vegas Raiders','Cleveland Browns',-4.5),
  event('mon','2026-12-01T01:15:00Z','Carolina Panthers','Tampa Bay Buccaneers',-3),
  event('old','2026-11-25T18:00:00Z','Other Away','Other Home')
];
const games=buildNflGames(events,week);
assert.equal(games.length,4);
assert.deepEqual(games.map(g=>g.point_value),[1,1,2,2]);
assert.equal(games[0].favorite_team,'Los Angeles Rams');
assert.equal(games[1].favorite_team,'Chicago Bears');
assert.throws(()=>buildNflGames(events.map(e=>e.id==='wed'?{...e,competitions:[{...e.competitions[0],odds:[]}]}:e),week),/spread unavailable/);
console.log('NFL schedule import checks passed');
