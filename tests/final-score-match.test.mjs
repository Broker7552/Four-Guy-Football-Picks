import assert from 'node:assert/strict';
import {matchFinalScores} from '../supabase/functions/college-admin/score.mjs';

const games=[{id:7,home_team:'Los Angeles Rams',away_team:'Seattle Seahawks',kickoff_at:'2026-11-29T21:05:00Z'}];
const event={date:'2026-11-29T21:05:00Z',status:{type:{completed:true}},competitions:[{competitors:[
  {homeAway:'home',team:{displayName:'Los Angeles Rams'},score:'24'},
  {homeAway:'away',team:{displayName:'Seattle Seahawks'},score:'21'}
]}]};
assert.deepEqual(matchFinalScores(games,[event]),[{game_id:7,home_score:24,away_score:21}]);
assert.throws(()=>matchFinalScores(games,[{...event,status:{type:{completed:false}}}]),/not final/);
assert.throws(()=>matchFinalScores(games,[]),/missing or ambiguous/);
assert.throws(()=>matchFinalScores(games,[event,event]),/missing or ambiguous/);
console.log('Final-score matching checks passed');
