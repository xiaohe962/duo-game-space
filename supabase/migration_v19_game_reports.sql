-- Publish at most one current post per finished game, without changing the
-- session ordering. Removing a post clears its link so the couple may repost.
begin;
do $$
declare t text;
begin
  foreach t in array array['sync_match_sessions','fold_story_sessions','turtle_soup_sessions'] loop
    execute format('update public.%I s set moment_post_id=null where moment_post_id is not null
      and not exists(select 1 from public.couple_posts p where p.id=s.moment_post_id and p.pair_code=s.room_code)',t);
    execute format('alter table public.%I drop constraint if exists duo_report_link',t);
    execute format('alter table public.%I add constraint duo_report_link foreign key(moment_post_id)
      references public.couple_posts(id) on delete set null',t);
    execute format('create index if not exists %I on public.%I(moment_post_id) where moment_post_id is not null',t||'_report',t);
  end loop;
end $$;
create or replace function public.duo_publish_report(p_game text,p_session uuid,p_room text,p_content text,p_meta jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  t text;
  state text;
  prev uuid;
  me text;
  nickname text;
  kind text;
  mood_icon text;
  post public.couple_posts%rowtype;
begin
  me:=public.duo_slot_id(p_room);
  if me is null then raise exception '请先进入房间'; end if;
  case p_game
    when 'fold' then t:='fold_story_sessions'; kind:='fold_story_report'; mood_icon:='📄';
    when 'sync' then t:='sync_match_sessions'; kind:='sync_match_report'; mood_icon:='💫';
    when 'turtle' then t:='turtle_soup_sessions'; kind:='normal'; mood_icon:='🐢';
    else raise exception '无效游戏';
  end case;
  execute format('select status,moment_post_id from public.%I where id=$1 and room_code=$2 for update',t)
    into state,prev using p_session,p_room;
  if state is null or state not in ('solved','revealed','finished') then raise exception '请先完成本局'; end if;
  if prev is not null then
    select * into post from public.couple_posts where id=prev and pair_code=p_room;
    if found then return to_jsonb(post); end if;
  end if;
  select coalesce(case when host_account_id=auth.uid() then host_nickname else guest_nickname end,'玩家')
    into nickname from public.couple_rooms where code=p_room;
  insert into public.couple_posts(pair_code,author_id,author_nickname,content,mood,post_type,meta)
    values(p_room,me,nickname,left(p_content,1500),mood_icon,kind,
      coalesce(p_meta,'{}')||jsonb_build_object('session_id',p_session,'kind',kind)) returning * into post;
  execute format('update public.%I set moment_post_id=$1 where id=$2',t) using post.id,p_session;
  return to_jsonb(post);
end $$;
revoke all on function public.duo_publish_report(text,uuid,text,text,jsonb) from public,anon;
grant execute on function public.duo_publish_report(text,uuid,text,text,jsonb) to authenticated;
commit;
