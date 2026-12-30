// Offline protocol regression checks. No credentials, sockets or production accounts.
const assert = require('node:assert/strict');
const load = require('./load-project.cjs');
const ai = load('src/lib/ai/guessAI');
const sync = load('src/lib/ai/syncMatchAI');
const worker = load('worker.js').default;
const key = 'test-only-secret';
const cfg = {provider:'gemini', apiKey:key};
const models = ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest',
  'gemini-3.1-flash-lite', 'gemini-3-pro-image-preview', 'gemini-embedding-001'];
const response = obj => Response.json({candidates:[{content:{parts:[{text:JSON.stringify(obj)}]}}]});
let lists = 0, generates = 0, finish, simulate;
const snapshot = {title:'钟声',surface:'早晨没有钟声',bottom:'周日不上学',key_points:[{id:1,text:'周日放假'}]};
const state = {snapshot,history:[],soupType:'clear',matchedPointIds:[]};
const fakeDb = 'https://project.invalid';
const env = {SUPABASE_UPSTREAM_URL:fakeDb,SUPABASE_SERVICE_ROLE_KEY:'private-fake'};
const ask = async (config=cfg,action='question') => {
  finish = undefined;
  return worker.fetch(new Request('https://site.invalid/turtle-ai',{
    method:'POST', headers:{Authorization:'Bearer mock','Content-Type':'application/json'},
    body:JSON.stringify({config,action,roomCode:'0001',params:{roomCode:'0001',mode:'solo_ai',
      difficulty:1,soupType:'clear',sessionId:crypto.randomUUID(),requestId:crypto.randomUUID(),question:'是周日吗？'}})
  }),env);
};
global.fetch = async (url,init) => {
  if(url===fakeDb+'/auth/v1/user') return Response.json({id:crypto.randomUUID()});
  if(url===fakeDb+'/rest/v1/rpc/duo_is_member') return Response.json(true);
  if(url===fakeDb+'/rest/v1/rpc/turtle_ai_context') return Response.json(state);
  if(url===fakeDb+'/rest/v1/rpc/turtle_ai_finish'){
    finish=JSON.parse(init.body).p_result;
    return Response.json({ok:true});
  }
  const target=new URL(url);
  assert.equal(target.origin,'https://generativelanguage.googleapis.com');
  assert(!url.includes(key));
  assert(!JSON.stringify(init).includes(env.SUPABASE_SERVICE_ROLE_KEY));
  assert(init.headers['x-goog-api-key']);
  assert.equal(init.redirect,'error');
  if(target.pathname.endsWith('/models')){
    lists++;
    return Response.json({models:models.map(id=>({name:'models/'+id,supportedGenerationMethods:['generateContent']}))});
  }
  generates++;
  return simulate(target.pathname,JSON.parse(init.body));
};
const quota = () => Response.json({error:{status:'RESOURCE_EXHAUSTED',message:'quota '+key}},{status:429});
const success = () => response({ok:true,verdict:'YES',matched_point_ids:[1]});
async function run() {
  global.window = new EventTarget();
  const map=new Map();
  global.localStorage={getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  ai.saveAIConfig(cfg);
  const ids=(await ai.listGeminiModels(cfg)).map(m=>m.id);
  assert.deepEqual(ids,[models[1],models[3],models[2],models[0]]);
  simulate=()=>response({not_ok:true});
  assert.equal((await ai.testAIConnection(cfg)).ok,false);
  assert.equal(lists,1);
  const offline = () => {throw new TypeError('fetch failed')};
  simulate=()=>generates===2 ? offline() : success();
  assert.equal((await ai.testAIConnection(cfg)).ok,true);
  assert.equal(generates,3);
  simulate=offline;
  const network=await ai.testAIConnection(cfg);
  assert(!network.ok && network.error.includes('网络'));
  assert.equal(generates,5);
  simulate=quota;
  const limited=await ai.testAIConnection(cfg);
  assert(!limited.ok && limited.error.includes('额度') && !limited.error.includes(key));
  assert.equal(generates,6);
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(sync.generateSyncPromptsByTopic({topic:'测试',categories:[],promptTypes:[],signal:controller.signal}),ai.isUserAbortError);
  assert.equal(generates,6);
  const prompt=(question,opts=['甲','乙'])=>({category:'daily',prompt_type:'binary',payload:{question,options:opts}});
  simulate=()=>response({prompts:[prompt('重复选项',['是','是']),prompt('郊游？'),prompt('郊游?'),prompt('散步')]});
  const valid=await sync.generateSyncPromptsByTopic({topic:'测试',categories:[],promptTypes:[]});
  assert.deepEqual(valid.map(p=>p.payload.question),['郊游？','散步']);
  console.log('PASS browser discovery cache, response validation, one network retry, quota, abort and deduplication');
  generates=lists=0;
  simulate=()=>{throw new DOMException('timed out','TimeoutError')};
  const timeouts=await ask();
  assert.equal(timeouts.status,504);
  assert.equal(finish,null);
  assert.equal(generates,3);
  simulate=path=>path.includes(models[1]) ? new Response('',{status:503}) : success();
  assert.equal((await ask()).status,200);
  assert.equal(finish.verdict,'YES');
  assert.equal(generates,5);
  assert.equal((await ask()).status,200);
  assert.equal(generates,6);
  assert.equal(lists,1);
  simulate=quota;
  const busy=await ask();
  assert.equal(busy.status,429);
  assert.equal(finish,null);
  assert(!(await busy.text()).includes(key));
  assert.equal(generates,7);
  const other={...cfg,apiKey:'other-fake'};
  simulate=()=>Response.json({error:{message:'API key not valid '+key}},{status:400});
  const invalid=await ask(other,'start');
  assert.equal(invalid.status,400);
  assert(!(await invalid.text()).includes(key));
  assert.equal(lists,2);
  assert.equal(generates,8);
  simulate=()=>Response.json({promptFeedback:{blockReason:'SAFETY'}});
  assert.equal((await ask()).status,422);
  assert.equal(finish,null);
  assert.equal(generates,9);
  simulate=()=>generates===10 ? offline() : success();
  assert.equal((await ask()).status,200);
  assert.equal(generates,11);
  simulate=()=>Response.json({error:{message:'unsupported thinkingConfig'}},{status:400});
  const configError=await ask();
  assert.equal(configError.status,400);
  assert(generates<=15);
  assert.equal(finish,null);
  console.log('PASS Worker timeout, fallback, per-key cache, 429/invalid key/content limits, retry bounds and judge unlock');
}
run().catch(err=>{console.error(err);process.exitCode=1;});
