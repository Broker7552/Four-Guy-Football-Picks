-- Administrator-controlled NFL slate for a setup week.
create or replace function public.manage_nfl_selection(p_action text,p_actor uuid,p_week_id bigint,p_selected_ids bigint[] default '{}')
returns integer language plpgsql security definer set search_path=public as $$
declare w public.pool_weeks%rowtype; n integer;
begin
  if not exists(select 1 from public.pool_settings s join public.pool_members m on m.user_id=s.admin_user_id where s.id=1 and s.admin_user_id=p_actor and m.role='admin') then
    raise exception 'Administrator access required';
  end if;
  select * into w from public.pool_weeks where id=p_week_id for update;
  if not found then raise exception 'Week not found'; end if;
  if p_action='save' then
    if w.status<>'setup' or clock_timestamp()>=w.spread_lock_at then raise exception 'NFL selection is locked'; end if;
    if p_selected_ids is null or array_length(p_selected_ids,1) is null then raise exception 'Select at least one NFL game'; end if;
    if exists(select 1 from unnest(p_selected_ids) id where not exists(select 1 from public.pool_games g where g.id=id and g.week_id=w.id and g.sport='nfl')) then raise exception 'NFL selection contains a game outside this week'; end if;
    update public.pool_games g set selected_for_pool=(g.id=any(p_selected_ids)),published=false where g.week_id=w.id and g.sport='nfl';
  elsif p_action='publish' then
    if w.status<>'published' then raise exception 'Publish the week first'; end if;
    if clock_timestamp()>=w.spread_lock_at then raise exception 'NFL publication is locked'; end if;
    if not exists(select 1 from public.pool_games g where g.week_id=w.id and g.sport='nfl' and g.selected_for_pool) then raise exception 'Select NFL games before publication'; end if;
    update public.pool_games g set published=g.selected_for_pool where g.week_id=w.id and g.sport='nfl';
  else raise exception 'Unknown NFL action'; end if;
  select count(*) into n from public.pool_games g where g.week_id=w.id and g.sport='nfl' and g.selected_for_pool;
  return n;
end $$;
revoke all on function public.manage_nfl_selection(text,uuid,bigint,bigint[]) from public,anon,authenticated;
grant execute on function public.manage_nfl_selection(text,uuid,bigint,bigint[]) to service_role;
