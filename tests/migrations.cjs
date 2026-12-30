// Node 24, PGlite 0.6.4 unpacked separately. This test has no URL or production connection.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const dist = path.resolve(process.argv[2], 'dist');
const { PGlite } = require(path.join(dist,'index.cjs'));
const { pgcrypto } = require(path.join(dist,'contrib/pgcrypto.cjs'));
const db = new PGlite({ extensions:{ pgcrypto } });
const dir = path.join(__dirname, '../supabase');
let step = 'local Supabase stubs';
const user = Array.from({length:5}, () => randomUUID());
const rows = async (sql,...args) => (await db.query(sql,args)).rows;
const scalar = async (sql,...args) => Object.values((await rows(sql,...args))[0])[0];
const as = async (who) => {
  await db.exec('reset role');
  if (typeof who === 'number') {
    await scalar("select set_config('request.jwt.claim.sub',$1,false)",user[who]);
    await db.exec('set role authenticated');
  }
};
async function migrate(from,to) {
  const version = name => Number(name.match(/migration_v(\d+)/)?.[1] || 2);
  const files = fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort((a,b)=>version(a)-version(b)||a.localeCompare(b));
  for (const file of files) {
    if(version(file)<from || version(file)>to) continue;
    step = file;
    await db.exec(fs.readFileSync(path.join(dir,file),'utf8'));
  }
}
async function run(){
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema extensions;
    create schema storage;
    create schema realtime;
    grant usage on schema auth,extensions,storage,realtime to anon,authenticated,service_role;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
    create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
    alter table storage.objects enable row level security;
    grant select,insert on storage.objects to authenticated;
    create table realtime.messages(extension text);
    alter table realtime.messages enable row level security;
    grant select,insert on realtime.messages to authenticated;
    create function realtime.topic() returns text language sql as $$select current_setting('realtime.topic',true)$$;
    create publication supabase_realtime;
  `);
  await migrate(2,14);
  step='legacy account and room';
  for (let i=0;i<user.length;i++) await rows('insert into auth.users values($1,$2,$3)',user[i],'tester'+i+'@example.invalid',{username:'tester'+i,nickname:'测试'+i});
  await as(0);
  const initial = await scalar('select create_room_match_code()');
  assert.equal(initial.ok,true);
  const room = initial.room.code;
  const host = 'pair_'+room+'_host', guest = 'pair_'+room+'_guest';
  await as(1);
  const joined = await scalar('select join_room_by_match_code($1)', initial.match_code);
  assert.equal(joined.ok,true);
  await as();
  await rows("insert into guess_sessions(pair_code,master_id,guesser_id,secret_word,status) values($1,$2,$3,'苹果','playing')",room,host,guest);
  await rows("insert into draw_sessions(pair_code,painter_id,guesser_id,word,status,scores,strokes_snapshot) values($1,$2,$3,'苹果','drawing',$4,$5)",room,host,guest,{host:0,guest:0,round_start_time:Date.now()},JSON.stringify([['old','#000',4,1,1,5,5]]));
  await rows("insert into badge_balances(pair_code,user_id,badge_type,count) values($1,$2,'flower',3)",room,guest);
  const parent = await scalar("insert into couple_posts(pair_code,author_id,author_nickname,content) values($1,$2,'甲','旧消息') returning id",room,host);
  await rows("insert into couple_posts(pair_code,author_id,author_nickname,content,parent_id) values($1,$2,'乙','旧回复',$3)",room,guest,parent);
  await migrate(15,19);
  console.log('PASS schema through v19 with legacy rows');
  step = 'room, quoted replies, private media, ledger';
  await as(0);
  const picture=room+'/'+randomUUID()+'/0.jpg';
  await rows("insert into storage.objects(bucket_id,name) values('chat-media',$1)",picture);
  await scalar("select set_config('realtime.topic',$1,false)",'duo_room_'+room);
  await rows("insert into realtime.messages values('broadcast')");
  const sharedKey="insert into room_ai_configs(pair_code,provider,api_key,model,owner_account_id) values($1,'openai','fake-only','demo',auth.uid()) on conflict (pair_code) do update set owner_account_id=auth.uid() returning pair_code";
  await scalar(sharedKey,room);
  await as(1);
  assert.equal(await scalar('select count(*)::int from storage.objects'),1);
  assert.equal(await scalar('select count(*)::int from realtime.messages'),1);
  assert.equal(await scalar(sharedKey,room),room);
  await as(0);
  const badge = randomUUID();
  const adjust = () => scalar("select adjust_badge($1,$2,'flower',-5,'测试',null,$3)",room,guest,badge);
  assert.equal((await adjust()).log.delta,-3);
  assert.equal((await adjust()).balance.count,0);
  assert.equal(await scalar("select count(*)::int from badge_logs"),1);
  await rows("delete from couple_posts where id=$1",parent);
  assert.deepEqual(await rows("select content,parent_id from couple_posts"),[{content:'旧回复',parent_id:null}]);
  const checkin = await scalar("select duo_check_in($1,'猫','休息', $2)",room,randomUUID());
  assert.equal(checkin.post.author_id,host);
  await as(2);
  assert.equal(await scalar("select count(*)::int from couple_posts"),0);
  assert.equal(await scalar("select count(*)::int from badge_balances"),0);
  assert.equal(await scalar("select count(*)::int from storage.objects"),0);
  assert.equal(await scalar("select count(*)::int from realtime.messages"),0);
  assert.equal(await scalar("select count(*)::int from room_ai_configs"),0);
  await as(1);
  step = 'guess and draw';
  const word = (game,action='load',id=null,args={})=>scalar('select duo_'+game+'($1,$2,$3,$4)',room,id,action,args);
  const g = (await word('guess')).session;
  assert.equal(g.secret_word,null);
  assert.equal(await scalar("select secret_word from guess_sessions"),null);
  const q = (await word('guess','ask',g.id,{text:'水果吗'})).questions[0];
  await as(0);
  assert.equal((await word('guess')).session.secret_word,'苹果');
  await word('guess','answer',g.id,{qid:q.id,answer:'yes'});
  await word('guess','hint',g.id,{text:'两字'});
  await as(1);
  await assert.rejects(word('guess','recall',g.id,{qid:q.id}),/已经回答/);
  let solved = await word('guess','guess',g.id,{text:'苹果'});
  assert.equal(solved.session.status,'settled');
  assert.equal(solved.session.questions_count,1);
  const g2=(await word('guess','next',g.id,{swap:true})).session;
  await assert.rejects(word('guess','next',g.id),/切换/);
  await word('guess','select',g2.id,{text:'菠萝',theme:'水果',aliases:['凤梨']});
  await as(0);
  assert.equal((await word('guess','guess',g2.id,{text:'凤梨'})).session.result,'guessed');
  await as(1);
  const drawing=await word('draw');
  assert.equal(drawing.session.word,'');
  assert.equal(drawing.session.word_length,2);
  assert.equal(drawing.board.length,1);
  const d=drawing.session.id;
  await as(0);
  await word('draw','snapshot',d,{seq:2,strokes:[]});
  await word('draw','snapshot',d,{seq:1,strokes:drawing.board});
  await as(1);
  assert.equal((await word('draw')).board.length,0);
  assert.equal((await word('draw','message',d,{text:'苹果'})).session.scores.guest,10);
  await assert.rejects(word('draw','message',d,{text:'苹果'}));
  const d2=(await word('draw','next',d,{swap:true})).session;
  await word('draw','select',d2.id,{text:'画笔',theme:'日常'});
  await as();
  await rows("update draw_sessions set scores=scores||jsonb_build_object('round_start_time',1) where id=$1",d2.id);
  await as(0);
  const expired=(await word('draw','message',d2.id,{text:'画笔'})).session;
  assert.equal(expired.status,'settled');
  assert.equal(expired.winner_id,null);
  console.log('PASS room isolation, replies, ledger retry, word privacy, timeout and snapshot order');
  step='food rollback';
  const dish = randomUUID();
  const addDish = code => scalar("select apply_food_change($1,'create_dish',$2)",code,
    {id:dish,author:'测试',dish:{name:'炒饭',tags:[]},links:[{id:randomUUID(),region_type:'cn_province',region_key:'cn:11'}]});
  await addDish(room);
  const foods=await scalar("select read_food_map_page($1,null,0)",room);
  assert.equal(foods.dishes[0].name,'炒饭');
  await assert.rejects(scalar("select apply_food_change($1,'overwrite',$2)",room,
    {revision:foods.revision,dishes:[{...foods.dishes[0],name:'饭'.repeat(121)}],shops:[],regions:[],links:[]}));
  assert.equal(await scalar('select name from food_dishes where id=$1',dish),'炒饭');
  console.log('PASS failed import rolls back');
  step='fold story';
  const story = await scalar("select start_fold_story($1,'free_write',false,'funny',6)",room);
  const sid=story.session.id;
  const turn=(s,op,content=null)=>scalar('select play_fold_turn($1,$2,$3,$4)',sid,s.session.updated_at,op,content);
  let folded=await turn(story,'twist','门外有敲门声');
  folded=await turn(folded,'twist','一只猫闯进来');
  await assert.rejects(turn(folded,'twist','旧卡'));
  const line='我们一起在小巷看见一只橘猫。';
  folded=await turn(folded,'submit',line);
  const recovered=await turn(folded,'undo');
  assert.equal(recovered.undone_content,line);
  assert.equal(recovered.session.pending_twist_rerolls,1);
  await assert.rejects(turn(story,'submit',line));
  folded=await turn(recovered,'submit',line);
  for(let i=1;i<6;i++){
    await as(i%2);
    const state=await scalar('select get_fold_story_state($1,$2)',sid,i%2?'guest':'host');
    assert.equal(state.lines?.length||0,0);
    folded=await turn(state,'submit',line+i);
  }
  assert.equal(folded.session.status,'revealed');
  const report=(game,id)=>scalar("select duo_publish_report($1,$2,$3,'测试战报','{}')",game,id,room);
  const post=await report('fold',sid);
  await as(0);
  assert.equal((await report('fold',sid)).id,post.id);
  await as(1);
  await rows('delete from couple_posts where id=$1',post.id);
  assert.notEqual((await report('fold',sid)).id,post.id);
  console.log('PASS fold turns, undo, reroll, report deduplication and repost');
  step='sync match';
  await as(0);
  const syncId=randomUUID();
  const sync=(cmd,data)=>scalar('select sync_game_update($1,$2,$3,$4)',room,syncId,cmd,data);
  await sync('start',{categories:['daily'],prompt_types:['binary'],source_mode:'mixed',ai_queue:[]});
  const roundInput={index:0,candidate:{prompt_source:'builtin',prompt_id:'q1',prompt_key:'builtin:q1',
    category:'daily',prompt_type:'binary',prompt_payload:{title:'米还是面',options:['米','面']}},reset_keys:[]};
  const round=(await sync('append',roundInput)).id;
  assert.equal((await sync('append',roundInput)).id,round);
  await scalar("select submit_sync_answer($1,'host',$2)",round,{value:0});
  await as(1);
  const before=await scalar("select get_sync_session_state($1,'guest')",syncId);
  assert.equal(before.rounds[0].partner_answer,null);
  await scalar("select submit_sync_answer($1,'guest',$2)",round,{value:0});
  assert.equal((await scalar("select sync_ready($1)",round)).length,1);
  await as(0);
  assert.equal((await scalar("select sync_ready($1)",round)).length,2);
  const finished=await sync('finish',{total_answered:1,matched_count:1});
  assert.equal(finished.match_rate,100);
  await report('sync',syncId);
  console.log('PASS sync round deduplication, private answer, next votes and settlement');
  step='turtle';
  const startSoup=(mode,previousSessionId=null)=>scalar("select turtle_start($1)",{roomCode:room,mode,hostSlot:'host',
    puzzleSource:'builtin',puzzleId:'ts_clear_1',soupType:'clear',previousSessionId});
  const human=await startSoup('human_host');
  assert(human.puzzle_snapshot.bottom);
  await as(1);
  const player=await scalar('select turtle_current($1,$2)',room,human.id);
  assert(!player.puzzle_snapshot.bottom);
  const mid=randomUUID();
  const soup=(id,cmd,args={})=>scalar('select turtle_action($1,$2,$3)',id,cmd,args);
  await soup(human.id,'question',{id:mid,content:'和电梯有关吗？'});
  await as(0);
  await soup(human.id,'judge',{id:mid,verdict:'YES'});
  await soup(human.id,'solved');
  const coop=await startSoup('coop_ai');
  assert(!coop.puzzle_snapshot.bottom);
  await as(1);
  assert.equal((await scalar('select turtle_current($1,$2)',room,human.id)).id,coop.id,
    'a partner on the old results screen should join the next shared round');
  await as();
  const task=randomUUID();
  const reserve=()=>scalar("select turtle_ai_context($1,$2,$3,'question','和电梯有关吗？')",user[0],coop.id,task);
  assert((await reserve()).snapshot.bottom);
  await assert.rejects(reserve());
  await scalar("select turtle_ai_finish($1,$2,$3,$4)",user[0],coop.id,task,{verdict:'YES',matched_point_ids:[1]});
  assert.equal((await reserve()).completed,true);
  await as(0);
  assert.equal((await soup(coop.id,'reveal',{enabled:true})).status,'playing');
  await as(1);
  assert.equal((await soup(coop.id,'reveal',{enabled:true})).status,'revealed');
  await report('turtle',coop.id);
  const solo=await startSoup('solo_ai');
  await as(0);
  assert.notEqual((await scalar('select turtle_current($1,null)',room))?.id,solo.id);
  console.log('PASS turtle solution isolation, judge reservation, votes and solo restore');
  step='pairing history';
  const create=async i=>{await as(i);const res=await scalar('select create_room_match_code()');assert(res.ok,res.error);return res;};
  const join=async (i,match)=>{await as(i);const res=await scalar('select join_room_by_match_code($1)',match.match_code);assert(res.ok,res.error);return res;};
  const leave=async i=>{await as(i);const res=await scalar('select leave_current_room()');assert(res.ok,res.error);return res;};
  await leave(1);
  await as();
  assert.equal(await scalar("select count(*)::int from room_ai_configs where pair_code=$1",room),0);
  assert.equal(await scalar("select public from storage.buckets where id='chat-media'"),false);
  const newMatch=await create(0);
  assert.notEqual(newMatch.room.code,room);
  const other=await join(2,newMatch);
  assert.notEqual(other.room.code,room);
  assert.equal(await scalar('select count(*)::int from couple_posts'),0);
  await leave(2);
  const invitation=await create(1);
  await assert.rejects(join(0,invitation),/先点击/);
  await leave(0);
  const rejoin=await join(0,invitation);
  assert.equal(rejoin.room.code,room);
  assert.equal(rejoin.role,'host');
  assert.equal(await scalar('select count(*)::int from couple_posts where content=$1','旧回复'),1);
  const alone=await create(3);
  const soloRoom=alone.room.code;
  await scalar("select apply_food_change($1,'create_dish',$2)",soloRoom,{id:randomUUID(),dish:{name:'豆花',tags:[]},
    author:'测试',links:[{id:randomUUID(),region_type:'cn_province',region_key:'cn:12'}]});
  assert.equal((await leave(3)).detach_result,'closed_kept_history');
  assert.equal((await create(3)).room.code,soloRoom);
  assert.equal(await scalar('select name from food_dishes'),'豆花');
  console.log('PASS switched partner, original pair reunion, and solo food history');
  await as();
  await migrate(15,19);
  console.log('PASS v15–v19 second execution');
  step='client food storage and paging';
  const ts=require('typescript');
  const modules=new Map();
  const rpc=async (name,params)=>{
    // Use the exact named inputs the browser sends, including JSON serialization.
    const body=JSON.parse(JSON.stringify(params));
    const names=Object.keys(body);
    assert([name,...names].every(k=>/^[a-z_]+$/.test(k)));
    const paramsSql=names.map((k,i)=>k+' => $'+(i+1)).join(',');
    const data=await scalar('select '+name+'('+paramsSql+')',...Object.values(body));
    return {data,error:null};
  };
  const from=name=>{
    assert.equal(name,'sync_match_custom_prompts');
    return {insert:batch=>({select:async()=>({
      data:await rows('insert into sync_match_custom_prompts select * from jsonb_populate_recordset(null::sync_match_custom_prompts,$1::jsonb) returning *',JSON.stringify(batch)),
      error:null,
    })})};
  };
  const load=name=>{
    if(name==='@/lib/supabase/client') return {isSupabaseConfigured:true,createUuid:randomUUID,supabase:{rpc,from}};
    if(name.startsWith('@/')) name=path.resolve(__dirname,'../src',name.slice(2));
    const file=path.extname(name)?name:name+'.ts';
    if(modules.has(file)) return modules.get(file);
    const exports={};
    modules.set(file,exports);
    const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
    }).outputText;
    new Function('exports','require',js)(exports,dep=>load(dep.startsWith('.')?path.resolve(path.dirname(file),dep):dep));
    return exports;
  };
  await as(0);
  step='sync AI custom prompt batch';
  const prompts=load('@/lib/syncMatch/storage');
  const batch=Array.from({length:6},(_,i)=>({category:'daily',prompt_type:'binary',payload:{
    question:'周末'+i+'?',options:['去','不去']}}));
  const stored=await prompts.addCustomSyncPrompts(room,'测试',batch);
  assert.equal(stored.length,6);
  assert.equal(new Set(stored.map(p=>p.id)).size,6);
  const promptCount=()=>scalar('select count(*)::int from sync_match_custom_prompts where room_code=$1',room);
  await assert.rejects(prompts.addCustomSyncPrompts(room,'测试',[...batch,{...batch[0],category:'invalid'}]));
  assert.equal(await promptCount(),6);
  await as(2);
  await assert.rejects(prompts.addCustomSyncPrompts(room,'测试',batch));
  await as(0);
  assert.equal(await promptCount(),6);
  console.log('PASS six AI prompts in one insert, rejects invalid batch and other room');
  step='client food storage and paging';
  const food=load(path.resolve(__dirname,'../src/lib/food/storage'));
  const backup=load(path.resolve(__dirname,'../src/lib/food/backup'));
  const initialFood=await food.fetchFoodDataset(room);
  assert(initialFood.dishes.length===1);
  // Verify the actual app's default region seed and import serializer in a fresh room.
  const emptyRoom=(await create(4)).room.code;
  const fresh=await food.fetchFoodDataset(emptyRoom);
  assert.equal(fresh.dishes.length,0);
  assert(fresh.overseasRegions.length>0);
  await food.saveDish(emptyRoom,{name:'拌面',category:'小吃',tags:['测试'],description:null,
    image_url:null,guide_url:null,regionKeys:['cn:110000'],authorName:'测试',
    firstShop:{name:'小店',status:'eaten',rating:9,avg_price:12,region_key:'cn:110000',city:'北京',review:null}});
  const changed=await food.fetchFoodDataset(emptyRoom,fresh);
  assert.equal(changed.dishes.length,1);
  assert.equal(changed.shops.length,1);
  assert.equal(changed.overseasRegions.length,fresh.overseasRegions.length);
  const payload=backup.buildFoodBackupPayload(changed,emptyRoom);
  const parsed=backup.validateFoodBackupJson(JSON.stringify(payload));
  assert(parsed.ok,parsed.error);
  const added = changed.dishes[0];
  await assert.rejects(food.deleteDish(emptyRoom,added.id,'2000-01-01T00:00:00Z'));
  await food.deleteDish(emptyRoom,added.id,added.updated_at);
  const removed = await food.fetchFoodDataset(emptyRoom,changed);
  assert.equal(removed.dishes.length,0);
  assert.equal(removed.shops.length,0);
  assert.equal(removed.dishRegions.length,0);
  assert.equal(removed.overseasRegions.length,fresh.overseasRegions.length);
  console.log('PASS dish delete, stale version guard, linked shop and region cleanup');
  await as(0);
  await food.importFoodBackup(room,parsed.payload,'merge','测试',initialFood);
  const merged=await food.fetchFoodDataset(room);
  assert.equal(merged.dishes.length,2);
  assert.equal(merged.shops.length,1);
  await assert.rejects(food.importFoodBackup(room,parsed.payload,'overwrite','测试',initialFood),/刚刚修改/);
  await food.importFoodBackup(room,parsed.payload,'overwrite','测试',merged);
  assert.equal((await food.fetchFoodDataset(room)).dishes.length,1);
  await as();
  await rows("insert into food_dishes(room_id,name) select $1, 'dish-'||n from generate_series(1,500) n",room);
  await as(1);
  const full=await food.fetchFoodDataset(room);
  assert.equal(full.dishes.length,501);
  assert.equal(new Set(full.dishes.map(d=>d.id)).size,501);
  console.log('PASS real client food write, export/import, cross-room merge, overwrite and 501-row paging');
  step='Worker judge to SQL';
  const mockWorker=load(path.resolve(__dirname,'../worker.js')).default;
  const oldFetch=global.fetch;
  const fakeService='local-service',fakeToken='local-user';
  const env={SUPABASE_UPSTREAM_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:fakeService};
  const invoke=(action,params)=>mockWorker.fetch(new Request('https://demo.invalid/turtle-ai',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+fakeToken},
    body:JSON.stringify({action,roomCode:room,params,config:{provider:'openai',apiKey:'mock-only',model:'demo'}})
  }),env);
  let result={title:'谜题',surface:'为什么？',bottom:'保密答案',key_points:[{id:1,text:'第一条'},{id:2,text:'第二条'}]};
  let invalid=false;
  const failures=[];
  global.fetch=async (url,init)=>{
    if(url==='https://db.invalid/auth/v1/user') return Response.json({id:user[0]});
    if(url==='https://api.deepseek.com/v1/chat/completions'){
      assert(!JSON.stringify(init).includes(fakeService));
      return Response.json({choices:[{message:{content:invalid?'bad':JSON.stringify(result)}}]});
    }
    const endpoint=new URL(url);
    assert.equal(endpoint.origin,'https://db.invalid');
    const f=endpoint.pathname.split('/').pop();
    await as();
    if(init.headers.Authorization==='Bearer '+fakeService) await db.exec('set role service_role');
    else await as(0);
    try { return Response.json((await rpc(f,JSON.parse(init.body))).data); }
    catch(e){failures.push(e.message);return Response.json({}, {status:400});}
  };
  try {
    const started=await invoke('start',{roomCode:room,mode:'coop_ai',soupType:'clear',difficulty:2});
    const body=await started.json();
    assert(body.id,JSON.stringify([body,failures]));
    assert(!JSON.stringify(body).includes('保密答案'));
    const question={sessionId:body.id,requestId:randomUUID(),question:'是今天吗？'};
    result={verdict:'NO',matched_point_ids:[1]};
    invalid=true;
    assert.equal((await invoke('question',question)).status,502);
    invalid=false;
    assert.deepEqual(await (await invoke('question',question)).json(),{ok:true});
    assert.deepEqual(await (await invoke('question',question)).json(),{ok:true});
    assert.deepEqual(failures,[]);
    await as(1);
    const state=await scalar("select turtle_current($1,$2)",room,body.id);
    assert.equal(state.current_turn_slot,'guest');
    assert.equal(state.ai_busy_until,null);
    assert.equal(await scalar('select count(*)::int from turtle_soup_messages where session_id=$1',body.id),1);
  } finally {global.fetch=oldFetch;}
  console.log('PASS Worker judge + SQL, malformed response unlock and retry');
}
run().catch(e=>{
  console.error(step,e.message,e.detail??'',e.where??'',e.hint??'');
  if(e.position && e.query) console.error(e.query.slice(Math.max(0,e.position-100),Number(e.position)+90));
  if(!e.code || e.code==='ERR_ASSERTION') console.error(e.stack);
  process.exitCode=1;
}).finally(()=>db.close());
