-- Settle only a complete, validated week; never mark an unscored week graded.
create or replace function public.settle_pool_week(p_actor uuid,p_week_id bigint,p_scores jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
 w public.pool_weeks%rowtype;
 n integer;
begin
 perform 1 from public.pool_settings s join public.pool_members m on m.user_id=s.admin_user_id
   where s.id=1 and s.admin_user_id=p_actor and m.role='admin' for share of s,m;
 if not found then raise exception 'Administrator access required'; end if;
 select * into w from public.pool_weeks where id=p_week_id for update;
 if w.id is null then raise exception 'Week not found'; end if;
 if exists(select 1 from public.pool_week_result_snapshots where week_id=w.id) then
   if (select count(*) from public.pool_week_result_snapshots where week_id=w.id)<>4 then raise exception 'Partial settlement requires review'; end if;
   return pg_catalog.jsonb_build_object('week_id',w.id,'already_settled',true);
 end if;
 if w.status not in ('published','graded') or w.picks_due_at is null or pg_catalog.now()<w.picks_due_at then
   raise exception 'Week is not ready for settlement';
 end if;
 if exists(select 1 from public.pool_week_results where week_id=w.id) then raise exception 'Existing result rows require review'; end if;
 if (select count(*) from public.pool_members where display_name in ('Scott','Ross','Ken','Jim'))<>4 then raise exception 'Four pool members required'; end if;
 select count(*) into n from public.pool_games where week_id=w.id and selected_for_pool and published;
 if n=0 or pg_catalog.jsonb_typeof(p_scores)<>'array' or pg_catalog.jsonb_array_length(p_scores)<>n then
   raise exception 'All published games need final scores';
 end if;
 if exists(select 1 from pg_catalog.jsonb_to_recordset(p_scores) as s(game_id bigint,home_score integer,away_score integer)
      where s.home_score is null or s.away_score is null or s.home_score<0 or s.away_score<0
         or not exists(select 1 from public.pool_games g where g.id=s.game_id and g.week_id=w.id and g.selected_for_pool and g.published))
   or exists(select 1 from pg_catalog.jsonb_to_recordset(p_scores) as s(game_id bigint,home_score integer,away_score integer)
      group by s.game_id having count(*)<>1)
 then raise exception 'Invalid or duplicate final scores'; end if;
 if exists(select 1 from public.pool_games g join pg_catalog.jsonb_to_recordset(p_scores) as s(game_id bigint,home_score integer,away_score integer) on s.game_id=g.id
     where g.week_id=w.id and (g.final_home_score is not null and g.final_home_score<>s.home_score or g.final_away_score is not null and g.final_away_score<>s.away_score))
 then raise exception 'A final score differs from the saved record'; end if;
 lock table public.pool_picks in share row exclusive mode;
 insert into public.pool_picks(game_id,user_id,picked_team,is_late,was_auto_favorite)
   select g.id,m.user_id,g.favorite_team,true,true from public.pool_games g
   cross join public.pool_members m
   where g.week_id=w.id and g.selected_for_pool and g.published and m.display_name in ('Scott','Ross','Ken','Jim')
     and not exists(select 1 from public.pool_picks p where p.game_id=g.id and p.user_id=m.user_id);
 if (select count(*) from public.pool_picks p join public.pool_games g on g.id=p.game_id
     where g.week_id=w.id and g.selected_for_pool and g.published)<>4*n then
   raise exception 'Picks are incomplete'; end if;
 perform public.apply_pool_anti_clone_flips(w.id);
 update public.pool_games g set final_home_score=s.home_score,final_away_score=s.away_score
   from pg_catalog.jsonb_to_recordset(p_scores) as s(game_id bigint,home_score integer,away_score integer)
   where g.id=s.game_id and g.week_id=w.id;
 with scored as (
   select p.user_id,m.display_name,g.point_value,p.picked_team,g.favorite_team,p.is_late,
     case when g.favorite_team=g.home_team then g.final_home_score+g.spread-g.final_away_score
          else g.final_away_score+g.spread-g.final_home_score end margin
   from public.pool_games g join public.pool_picks p on p.game_id=g.id
   join public.pool_members m on m.user_id=p.user_id
   where g.week_id=w.id and g.selected_for_pool and g.published
 ), totals as (
   select user_id,display_name,
     count(*) filter(where margin<>0 and ((margin>0 and picked_team=favorite_team) or (margin<0 and picked_team<>favorite_team)))::integer wins,
     count(*) filter(where margin<>0 and ((margin>0 and picked_team<>favorite_team) or (margin<0 and picked_team=favorite_team)))::integer losses,
     count(*) filter(where margin=0)::integer pushes,
     case when bool_or(is_late) then 5 else 0 end penalty,
     (sum(case when margin=0 then 1 when (margin>0 and picked_team=favorite_team) or (margin<0 and picked_team<>favorite_team) then point_value else 0 end)
       - case when bool_or(is_late) then 5 else 0 end)::integer points
   from scored group by user_id,display_name
 ), ranked as (
   select *,rank() over(order by points desc) place from totals
 ), settled as (
   select *,
     (select avg(prize)::numeric from (values(1,18),(2,2),(3,-6),(4,-14)) payouts(pos,prize)
      where payouts.pos>=ranked.place and payouts.pos<ranked.place+(select count(*) from ranked r where r.points=ranked.points)) payout
   from ranked
 ), results as (
   insert into public.pool_week_results(week_id,user_id,wins,losses,points,penalty_points,payout)
     select w.id,user_id,wins,losses,points,penalty,payout from settled returning user_id
 )
 insert into public.pool_week_result_snapshots(week_id,participant_name,wins,losses,pushes,points,payout)
   select w.id,s.display_name,s.wins,s.losses,s.pushes,s.points,s.payout from settled s join results r using(user_id);
 if (select count(*) from public.pool_week_result_snapshots where week_id=w.id)<>4
    or (select sum(payout) from public.pool_week_result_snapshots where week_id=w.id)<>0 then
   raise exception 'Settlement did not balance'; end if;
 update public.pool_weeks set status='graded' where id=w.id;
 return pg_catalog.jsonb_build_object('week_id',w.id,'already_settled',false);
end;
$$;
revoke all on function public.settle_pool_week(uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.settle_pool_week(uuid,bigint,jsonb) to service_role;

-- Only the settlement service may supply a locked, missing pick as the favorite.
create or replace function public.prevent_pick_after_deadline()
returns trigger language plpgsql security definer set search_path = '' as $$
declare due timestamptz; pub boolean; favorite text;
begin
  if tg_op='UPDATE' and auth.role()='service_role'
     and new.game_id=old.game_id and new.user_id=old.user_id
     and new.was_anti_clone_flip=true and old.was_anti_clone_flip=false
     and new.picked_team is distinct from old.picked_team
     and new.is_late is not distinct from old.is_late
     and new.was_auto_favorite is not distinct from old.was_auto_favorite
  then return new; end if;
  select w.picks_due_at,g.published,g.favorite_team into due,pub,favorite
    from public.pool_games g join public.pool_weeks w on w.id=g.week_id where g.id=new.game_id;
  if tg_op='INSERT' and auth.role()='service_role' and new.is_late and new.was_auto_favorite
     and new.picked_team=favorite and pub and due is not null and pg_catalog.now()>=due
  then return new; end if;
  if not public.is_pool_member() then raise exception 'Not a pool member'; end if;
  if not pub then raise exception 'Game is not published'; end if;
  if due is not null and pg_catalog.now()>=due then raise exception 'Picks are locked'; end if;
  return new;
end;
$$;
