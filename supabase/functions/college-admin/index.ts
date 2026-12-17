import { fetchCandidates } from './providers.mjs';
import { revisionAction } from './revision.mjs';
import { fetchMetadata } from './metadata.mjs';
import { fetchNflGames } from './nfl.mjs';
import { fetchFinalScores } from './score.mjs';

const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});

// JWT verification is also enabled at the gateway. Revalidate the user and
// database-backed administrator role on EVERY request, before reading secrets.
export async function handle(req, env=Deno.env.get, fetcher=fetch) {
  if(req.method==='OPTIONS') return new Response('ok',{headers:cors});
  if(req.method!=='POST') return reply({error:'POST required'},405);
  const url=env('SUPABASE_URL'), key=env('SUPABASE_SERVICE_ROLE_KEY');
  if(!url || !key) return reply({error:'Server configuration is incomplete'},503);
  const authorization=req.headers.get('Authorization');
  if(!authorization?.startsWith('Bearer ')) return reply({error:'Sign in required'},401);
  try {
    const userResponse=await fetcher(url+'/auth/v1/user',{headers:{apikey:key,Authorization:authorization},signal:AbortSignal.timeout(10000)});
    if(!userResponse.ok) return reply({error:'Sign in required'},401);
    const user=await userResponse.json();
    if(!user.id) return reply({error:'Sign in required'},401);
    async function db(path,body) {
      const res=await fetcher(url+'/rest/v1/'+path,{method:body===undefined?'GET':'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000)});
      const data=await res.json();
      if(!res.ok) throw new Error(data.message || 'Database request failed');
      return data;
    }
    const settings=await db('pool_settings?id=eq.1&select=admin_user_id');
    if(settings[0]?.admin_user_id!==user.id) return reply({error:'Administrator access required'},403);
    const members=await db('pool_members?user_id=eq.'+encodeURIComponent(user.id)+'&select=role');
    if(members[0]?.role!=='admin') return reply({error:'Administrator access required'},403);
    const input=await req.json();
    if(input.action==='manual_options') return reply({players:await db('pool_members?select=user_id,display_name&order=display_name'),weeks:(await db('pool_weeks?select=*&order=season.desc,week_number.desc')).filter(w=>w.week_number>1 && ['published','open','picks_open'].includes(w.status))});
    if(input.action==='test_options') return reply({participants:['Scott','Ross','Ken','Jim'],weeks:(await db('pool_weeks?select=*&order=season.desc,week_number.desc')).filter(w=>w.week_number>1 && ['published','open','picks_open'].includes(w.status))});
    if(input.action==='list') return reply({weeks:await db('pool_weeks?select=*&order=season.desc,week_number.desc')});
    const rpc=(action,payload={})=>db('rpc/manage_college_draft',{p_action:action,p_actor:user.id,p_week_id:input.week_id ?? null,p_version:input.version ?? null,p_payload:payload});
    async function importNfl(week) {
      const existing=await db('pool_games?week_id=eq.'+week.id+'&sport=eq.nfl&select=id');
      if(existing.length) return existing.length;
      const games=await fetchNflGames(week,fetcher);
      const response=await fetcher(url+'/rest/v1/pool_games',{
        method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:'return=representation'},
        body:JSON.stringify(games),signal:AbortSignal.timeout(20000)
      });
      if(!response.ok){const problem=await response.json().catch(()=>({}));throw new Error(problem.message||'Unable to import NFL games');}
      const inserted=await response.json();
      if(inserted.length!==games.length) throw new Error('NFL import was incomplete');
      return inserted.length;
    }
    if(input.action==='prepare_next') {
      const latest=(await db('pool_weeks?select=*&order=season.desc,week_number.desc&limit=1'))[0];
      if(latest && latest.status!=='setup') {
        const settled=await db('pool_week_result_snapshots?week_id=eq.'+latest.id+'&select=participant_name');
        if(settled.length!==4) {
          if(settled.length) throw new Error('Partial settlement needs review');
          const games=await db('pool_games?week_id=eq.'+latest.id+'&published=eq.true&selected_for_pool=eq.true&select=id,sport,home_team,away_team,kickoff_at,final_home_score,final_away_score');
          if(!games.length) throw new Error('No published games to settle for this week');
          const scores=await fetchFinalScores(games,fetcher);
          await db('rpc/settle_pool_week',{p_actor:user.id,p_week_id:latest.id,p_scores:scores});
        }
      }
      const week=await rpc('prepare_next');
      try {return reply({week,nfl_count:await importNfl(week)});}
      catch(error){return reply({week,nfl_warning:error instanceof Error?error.message:'NFL import unavailable'});}
    }
    if(!Number.isSafeInteger(input.week_id)) return reply({error:'Choose a week'},400);
    const weeks=await db('pool_weeks?id=eq.'+input.week_id+'&select=*');
    const week=weeks[0];
    if(!week) return reply({error:'Week not found'},404);
    if(input.action==='nfl_import') {
      if(week.status!=='setup' || !week.picks_due_at || Date.now()>=Date.parse(week.picks_due_at)) return reply({error:'Choose an upcoming setup week'},409);
      return reply({nfl_count:await importNfl(week)});
    }
    if(input.action==='nfl_save') {
      if(week.status!=='setup' || !week.spread_lock_at || Date.now()>=Date.parse(week.spread_lock_at)) return reply({error:'NFL selection is locked'},409);
      if(!Array.isArray(input.selected_ids) || !input.selected_ids.length || input.selected_ids.some(id=>!Number.isSafeInteger(id))) return reply({error:'Select at least one NFL game'},400);
      const count=await db('rpc/manage_nfl_selection',{p_action:'save',p_actor:user.id,p_week_id:week.id,p_selected_ids:input.selected_ids});
      return reply({nfl_count:count});
    }
    if(input.action==='manual_get') {
      const games=await db('pool_games?week_id=eq.'+week.id+'&published=eq.true&selected_for_pool=eq.true&select=id,home_team,away_team,favorite_team,spread&order=kickoff_at');
      // The administrator was checked above; keep private selections behind this endpoint.
      const picks=games.length ? await db('pool_picks?game_id=in.('+games.map(g=>g.id).join(',')+')&select=game_id,user_id,picked_team') : [];
      return reply({games,picks});
    }
    if(input.action==='manual_review' || input.action==='manual_save') {
      const result=await db('rpc/manage_manual_picks',{p_action:input.action==='manual_review'?'review':'save',p_actor:user.id,p_player:input.player_id,p_week_id:week.id,p_picks:input.picks,p_token:input.token ?? null,p_acknowledge:input.acknowledge===true});
      return reply(input.action==='manual_review'?{review:result}:result);
    }
    if(input.action==='test_get') {
      const games=await db('pool_games?week_id=eq.'+week.id+'&published=eq.true&selected_for_pool=eq.true&select=id,sport,home_team,away_team,favorite_team,spread,kickoff_at&order=kickoff_at');
      const state=await db('rpc/manage_test_picks',{p_action:'get',p_actor:user.id,p_week_id:week.id,p_participant:null,p_picks:[]});
      return reply({week,games,state});
    }
    if(['test_save','test_publish','test_hide','test_reset'].includes(input.action)) {
      const action=input.action.slice('test_'.length);
      const result=await db('rpc/manage_test_picks',{p_action:action,p_actor:user.id,p_week_id:week.id,p_participant:input.participant ?? null,p_picks:input.picks ?? []});
      return reply(result);
    }
    if(input.action?.startsWith('revision_')) return reply(await revisionAction(input,week,db,user,env,fetcher));
    const drafts=await db('pool_college_drafts?week_id=eq.'+week.id+'&select=*');
    const draft=drafts[0] || {week_id:week.id,version:0,candidates:[],selected_ids:[],refreshed_at:null,published_at:null};
    if(input.action==='get') {
      const nfl=await db('pool_games?week_id=eq.'+week.id+'&sport=eq.nfl&select=id,home_team,away_team,kickoff_at,favorite_team,spread,point_value,selected_for_pool,published&order=kickoff_at');
      const revisions=await db('pool_college_revisions?week_id=eq.'+week.id+'&published_at=is.null&select=*');
      return reply({week,draft:revisions[0] || draft,revision:!!revisions[0],nfl_count:nfl.filter(g=>g.selected_for_pool).length,nfl_games:nfl,metadata:await fetchMetadata(week,env,fetcher)});
    }
    if(week.week_number<=2 || week.status!=='setup' || !week.spread_lock_at || Date.now()>=Date.parse(week.spread_lock_at) || draft.published_at) return reply({error:'This week is read-only or its spread-lock deadline has passed'},409);
    if(input.version!==draft.version) return reply({error:'The draft changed. Reload before continuing.'},409);
    if(input.action==='refresh') {
      if(draft.refreshed_at && Date.now()-Date.parse(draft.refreshed_at)<15*60000) return reply({draft,message:'Using the recent import. Provider refreshes are available every 15 minutes.'});
      const candidates=await fetchCandidates(week,draft.candidates,env,fetcher);
      return reply({draft:await rpc('refresh',{candidates})});
    }
    if(input.action==='save') return reply({draft:await rpc('save',{selected_ids:input.selected_ids})});
    if(input.action==='publish') {
      await importNfl(week);
      const selected=await db('pool_games?week_id=eq.'+week.id+'&sport=eq.nfl&selected_for_pool=eq.true&select=id');
      if(!selected.length) return reply({error:'Select and save at least one NFL game before publishing'},409);
      const publishedDraft=await rpc('publish');
      const nfl_count=await db('rpc/manage_nfl_selection',{p_action:'publish',p_actor:user.id,p_week_id:week.id,p_selected_ids:[]});
      return reply({draft:publishedDraft,nfl_count});
    }
    return reply({error:'Unknown action'},400);
  } catch(error) {
    // Never log request URLs, Authorization headers, keys, or provider bodies.
    return reply({error:error instanceof Error ? error.message : 'Unable to complete the request'},400);
  }
}

Deno.serve(req=>handle(req));
