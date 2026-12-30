-- Apply after v15. Only the two RPCs below see active words. No answer
-- or snapshot is carried by a public table's change notification.
begin;
create schema if not exists duospace_private;
revoke all on schema duospace_private from public, anon, authenticated;
create table if not exists duospace_private.guess_keys (
  session_id uuid primary key references public.guess_sessions on delete cascade,
  word text not null, note text, aliases jsonb not null default '[]'
);
create table if not exists duospace_private.draw_keys (
  session_id uuid primary key references public.draw_sessions on delete cascade,
  word text not null, hint text, aliases jsonb not null default '[]',
  strokes jsonb, seq bigint not null default 0
);
revoke all on duospace_private.draw_keys, duospace_private.guess_keys from public, anon, authenticated;
alter table public.guess_sessions add column if not exists revision bigint not null default 0;
alter table public.draw_sessions add column if not exists revision bigint not null default 0;
alter table public.draw_sessions add column if not exists word_length int not null default 0;
alter table public.guess_questions add column if not exists is_hint boolean not null default false;
-- An old FULL row image can contain a secret even during backfill. Use the PK only.
alter table public.guess_sessions replica identity default;
alter table public.draw_sessions replica identity default;
insert into duospace_private.guess_keys(session_id,word,note)
 select id,secret_word,secret_word_note from public.guess_sessions where secret_word is not null
 on conflict(session_id) do nothing;
insert into duospace_private.draw_keys(session_id,word,hint,strokes)
 select id,word,hint,strokes_snapshot from public.draw_sessions where word <> '' or strokes_snapshot is not null
 on conflict(session_id) do nothing;
update public.guess_sessions set secret_word=null, secret_word_note=null
 where secret_word is not null or secret_word_note is not null;
update public.draw_sessions set word_length=length(word),word='',hint='',strokes_snapshot=null
 where word<>'' or strokes_snapshot is not null or coalesce(hint,'')<>'';
update public.guess_questions set is_hint=true where not is_hint and text like '💡 线索提示：%' and answer='yes' and answered_at=created_at;
revoke insert,update,delete,truncate on public.guess_sessions, public.draw_sessions, public.guess_records,
 public.guess_questions,public.draw_messages from public,anon,authenticated;
-- Block inherited/public grants too. Keep SELECT subject to v15 room policies.
do $$
declare t text;
begin
  foreach t in array array['guess_sessions','draw_sessions','guess_records','guess_questions','draw_messages'] loop
    execute format('drop policy if exists duo_rpc_only_insert on public.%I',t);
    execute format('drop policy if exists duo_rpc_only_update on public.%I',t);
    execute format('drop policy if exists duo_rpc_only_delete on public.%I',t);
    execute format('create policy duo_rpc_only_insert on public.%I as restrictive for insert to anon,authenticated with check (false)',t);
    execute format('create policy duo_rpc_only_update on public.%I as restrictive for update to anon,authenticated using (false)',t);
    execute format('create policy duo_rpc_only_delete on public.%I as restrictive for delete to anon,authenticated using (false)',t);
  end loop;
end $$;

create or replace function public.duo_guess(p_room text, p_id uuid, p_action text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  g public.guess_sessions%rowtype;
  k duospace_private.guess_keys%rowtype;
  h text := 'pair_'||p_room||'_host';
  b text := 'pair_'||p_room||'_guest';
  me text;
  master text;
  n int;
  txt text := btrim(p_args->>'text');
  right_answer boolean;
  visible boolean;
  qid uuid;
begin
  perform 1 from public.couple_rooms where code=p_room for update;
  me := public.duo_slot_id(p_room);
  if me is null then raise exception '请先加入房间'; end if;
  select * into g from public.guess_sessions where pair_code=p_room
    order by created_at desc nulls last, id desc limit 1 for update;
  if p_action <> 'load' and (g.id is null or p_id is distinct from g.id) then
    raise exception '对局已经切换，请刷新';
  end if;
  if g.id is null or p_action in ('next','restart') then
    if p_action='next' and g.status <> 'settled' then raise exception '请先结束当前回合'; end if;
    master := case when p_action='next' then
      case when p_args->>'swap'='true' then g.guesser_id else g.master_id end else h end;
    if master not in (h,b) then master:=h; end if;
    n:=case when p_action='next' then g.round_number+1 else 1 end;
    insert into public.guess_sessions(pair_code,round_number,master_id,guesser_id,theme,created_at)
      values(p_room,n,master,case when master=h then b else h end,left(p_args->>'theme',64),
      greatest(clock_timestamp(),g.created_at+interval '1 microsecond')) returning * into g;
  elsif p_action='take' and g.status='word_selection' then
    update public.guess_sessions set master_id=me,guesser_id=case when me=h then b else h end,
      revision=revision+1 where id=g.id returning * into g;
  elsif p_action='select' and g.status='word_selection' and me=g.master_id then
    if coalesce(length(txt),0) not between 1 and 100 then raise exception '请输入 1–100 字的词语'; end if;
    insert into duospace_private.guess_keys(session_id,word,note,aliases)
      values(g.id,txt,left(p_args->>'note',500),coalesce(p_args->'aliases','[]'));
    update public.guess_sessions set status='playing',theme=left(p_args->>'theme',64),
      secret_word_category=left(p_args->>'theme',64),revision=revision+1 where id=g.id returning * into g;
  elsif p_action <> 'load' then
    if g.status<>'playing' then raise exception '对局状态已改变，请刷新'; end if;
    if p_action in ('ask','hint','guess') and coalesce(length(txt),0) not between 1 and 1000 then
      raise exception '请填写 1–1000 字的内容';
    end if;
    if (p_action='ask' and me=g.guesser_id) or (p_action='hint' and me=g.master_id) then
      select coalesce(max(question_number),0)+1 into n from public.guess_questions where session_id=g.id;
      insert into public.guess_questions(session_id,pair_code,question_number,text,is_hint,answer,answered_at)
        values(g.id,p_room,n,case when p_action='hint' then '💡 线索提示：'||txt else txt end,
        p_action='hint',case when p_action='hint' then 'yes' end,case when p_action='hint' then now() end);
    elsif p_action='recall' and me=g.guesser_id then
      delete from public.guess_questions where id=(p_args->>'qid')::uuid and session_id=g.id
        and not is_hint and answer is null returning id into qid;
      if qid is null then raise exception '对方已经回答或问题已撤回'; end if;
    elsif p_action='answer' and me=g.master_id and p_args->>'answer' in ('yes','no','uncertain') then
      update public.guess_questions set answer=p_args->>'answer',answered_at=now()
        where id=(p_args->>'qid')::uuid and session_id=g.id and not is_hint returning id into qid;
      if qid is null then raise exception '这条问题已被撤回'; end if;
    elsif p_action='guess' and me=g.guesser_id then
      select * into strict k from duospace_private.guess_keys where session_id=g.id;
      right_answer := txt=k.word or k.aliases ? txt;
      insert into public.guess_records(session_id,pair_code,guess_text,is_correct) values(g.id,p_room,txt,right_answer);
      if right_answer then
        g.status:='settled'; g.result:='guessed'; g.ended_at:=clock_timestamp();
      else g.wrong_guesses_count:=coalesce(g.wrong_guesses_count,0)+1; end if;
    elsif p_action='surrender' then
      g.status:='settled'; g.result:='surrendered'; g.ended_at:=clock_timestamp();
    else raise exception '操作不适用于当前身份或回合'; end if;
    update public.guess_sessions set revision=revision+1, status=g.status, result=g.result,
      ended_at=g.ended_at,wrong_guesses_count=g.wrong_guesses_count,
      questions_count=(select count(*) from public.guess_questions where session_id=g.id and not is_hint)
      where id=g.id returning * into g;
  end if;
  visible:=me=g.master_id or g.status='settled';
  if visible then
    select * into k from duospace_private.guess_keys where session_id=g.id;
    g.secret_word:=k.word; g.secret_word_note:=k.note;
  end if;
  return jsonb_build_object('session',to_jsonb(g),
    'questions',coalesce((select jsonb_agg(q order by question_number) from public.guess_questions q where q.session_id=g.id),'[]'),
    'records',coalesce((select jsonb_agg(r order by created_at,id) from public.guess_records r where r.session_id=g.id),'[]'));
end $$;
revoke all on function public.duo_guess(text,uuid,text,jsonb) from public,anon;
grant execute on function public.duo_guess(text,uuid,text,jsonb) to authenticated;

create or replace function public.duo_draw(p_room text, p_id uuid, p_action text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  d public.draw_sessions%rowtype;
  h text := 'pair_'||p_room||'_host';
  b text := 'pair_'||p_room||'_guest';
  me text;
  painter text;
  n int;
  txt text := btrim(p_args->>'text');
  nickname text;
  right_answer boolean;
  slot text;
  now_ms bigint;
  started bigint;
  next_scores jsonb;
  board jsonb;
  board_seq bigint;
  msg public.draw_messages%rowtype;
  msgs jsonb;
begin
  perform 1 from public.couple_rooms where code=p_room for update;
  me := public.duo_slot_id(p_room);
  if me is null then raise exception '请先加入房间'; end if;
  slot:=case when me=h then 'host' else 'guest' end;
  select * into d from public.draw_sessions where pair_code=p_room
    order by created_at desc nulls last, id desc limit 1 for update;
  if p_action <> 'load' and (d.id is null or p_id is distinct from d.id) then
    raise exception '对局已经切换，请刷新';
  end if;
  now_ms:=floor(extract(epoch from clock_timestamp())*1000);
  if d.id is null or p_action in ('next','restart') then
    if p_action='next' and d.status<>'settled' then raise exception '请先结束当前回合'; end if;
    painter:=case when p_action='next' then
      case when p_args->>'swap'='true' then d.guesser_id else d.painter_id end
      when p_action='restart' then h else me end;
    if painter not in (h,b) then painter:=h; end if;
    n:=case when p_action='next' then d.round_number+1 else 1 end;
    next_scores:=case when p_action='next' then d.scores-'round_start_time' else '{"host":0,"guest":0}'::jsonb end;
    if d.id is not null then update duospace_private.draw_keys set strokes=null where session_id=d.id; end if;
    insert into public.draw_sessions(pair_code,round_number,painter_id,guesser_id,scores,created_at)
      values(p_room,n,painter,case when painter=h then b else h end,next_scores,
      greatest(clock_timestamp(),d.created_at+interval '1 microsecond')) returning * into d;
  elsif p_action='take' and d.status='word_selection' then
    update public.draw_sessions set painter_id=me,guesser_id=case when me=h then b else h end,
      revision=revision+1 where id=d.id returning * into d;
  elsif p_action='select' and d.status='word_selection' and me=d.painter_id then
    if coalesce(length(txt),0) not between 1 and 100 then raise exception '词语长度应为 1–100 字'; end if;
    insert into duospace_private.draw_keys(session_id,word,hint,aliases)
      values(d.id,txt,left(p_args->>'hint',500),coalesce(p_args->'aliases','[]'));
    update public.draw_sessions set status='drawing',word_length=length(txt),category=coalesce(left(p_args->>'theme',64),''),
      scores=coalesce(scores,'{}')||jsonb_build_object('round_start_time', now_ms),revision=revision+1
      where id=d.id returning * into d;
    insert into public.draw_messages(pair_code,session_id,sender_id,sender_nickname,message,is_system)
      values(p_room,d.id,'system','系统','竞猜开始（120s）',true);
  elsif d.status='drawing' then
    started:=coalesce((d.scores->>'round_start_time')::bigint,(extract(epoch from d.created_at)*1000)::bigint,0);
    if now_ms >= started+120000 then
      update public.draw_sessions set status='settled',ended_at=clock_timestamp(),revision=revision+1
        where id=d.id returning * into d;
      update duospace_private.draw_keys set strokes=null where session_id=d.id;
    elsif p_action='snapshot' and me=d.painter_id then
      if jsonb_typeof(p_args->'strokes') is distinct from 'array' or
        (p_args->>'seq')::bigint is null then raise exception '画布格式错误'; end if;
      update duospace_private.draw_keys set strokes=p_args->'strokes',seq=(p_args->>'seq')::bigint
        where session_id=d.id and seq < (p_args->>'seq')::bigint;
      return jsonb_build_object('saved',found);
    elsif p_action='message' then
      if coalesce(length(txt),0) not between 1 and 1000 then raise exception '请输入 1–1000 字的消息'; end if;
      select (txt=word or aliases ? txt) and me=d.guesser_id into strict right_answer
        from duospace_private.draw_keys where session_id=d.id;
      select coalesce(case when me=h then host_nickname else guest_nickname end,'玩家')
        into nickname from public.couple_rooms where code=p_room;
      insert into public.draw_messages(pair_code,session_id,sender_id,sender_nickname,message,is_correct)
        values(p_room,d.id,me,nickname,txt,right_answer) returning * into msg;
      if right_answer then
        update public.draw_sessions set winner_id=me, status='settled',ended_at=clock_timestamp(),
          scores=jsonb_set(scores,array[slot],to_jsonb(coalesce((scores->>slot)::int,0)+10)),
          revision=revision+1 where id=d.id returning * into d;
        update duospace_private.draw_keys set strokes=null where session_id=d.id;
        insert into public.draw_messages(pair_code,session_id,sender_id,sender_nickname,message,is_system,is_correct,created_at)
          values(p_room,d.id,'system','系统',nickname||' 猜中「'||txt||'」+10',true,true,clock_timestamp());
      end if;
    elsif p_action not in ('load','timeout') then raise exception '当前回合不能执行此操作'; end if;
  elsif p_action not in ('load','timeout') then raise exception '本局已结束或尚未开始'; end if;

  if me=d.painter_id or d.status='settled' then
    select word,hint into d.word,d.hint from duospace_private.draw_keys where session_id=d.id;
    d.word:=coalesce(d.word,'');
  end if;
  if d.status='drawing' and p_action='load' and coalesce((p_args->>'board')::boolean,true) then
    select strokes,seq into board,board_seq from duospace_private.draw_keys where session_id=d.id;
  end if;
  if p_action='message' and d.status='drawing' then msgs:=jsonb_build_array(to_jsonb(msg));
  else
    select coalesce(jsonb_agg(m order by created_at,id),'[]') into msgs
      from public.draw_messages m where session_id=d.id;
  end if;
  return jsonb_build_object('session',to_jsonb(d),'messages',msgs,'board',board,'seq',board_seq,'now',now_ms);
end $$;
revoke all on function public.duo_draw(text,uuid,text,jsonb) from public,anon;
grant execute on function public.duo_draw(text,uuid,text,jsonb) to authenticated;
commit;
