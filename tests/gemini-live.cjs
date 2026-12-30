// Explicit opt-in only. node tests/gemini-live.cjs --live [case ...]
// Real Gemini requests consume quota. Synthetic prompts only. No live Supabase or room writes.
const load = require('./load-project.cjs');
const {setTimeout: wait} = require('node:timers/promises');
if (process.argv[2] !== '--live' || !process.stdin.isTTY) {
  console.log('SKIP: use --live in a terminal to run with a temporary Gemini key.');
  process.exit(0);
}

function readKey() {
  const input = process.stdin;
  input.setRawMode(true);
  input.setEncoding('utf8');
  console.log('Temporary Google key (hidden):');
  return new Promise(resolve => {
    let value = '';
    const timer = setTimeout(() => process.exit(1), 90000);
    input.on('data', piece => {
      if (piece.includes('\x03')) process.exit(1);
      value += piece;
      if (/[\r\n]/.test(value)) {
        clearTimeout(timer);
        input.pause();
        input.removeAllListeners('data');
        input.setRawMode(false);
        resolve(value.trim());
      }
    });
  });
}

async function run() {
  const apiKey = await readKey();
  if (!apiKey || /\s/.test(apiKey)) throw Error('input');
  const chosen = new Set(process.argv.slice(3));
  const cfg = { provider:'gemini', model:'auto', apiKey };
  const memory = new Map();
  global.window = new EventTarget();
  global.localStorage = {
    getItem: k => memory.get(k) ?? null,
    setItem: (k,v) => memory.set(k,v),
    removeItem: k => memory.delete(k),
  };
  const ai = load('src/lib/ai/guessAI');
  const soup = load('src/lib/ai/turtleSoupAI');
  const sync = load('src/lib/ai/syncMatchAI');
  const worker = load('worker.js').default;
  ai.saveAIConfig(cfg);
  const theme = '动物', roomCode = '0001', soupType = 'clear';
  const questions = [{text:'是哺乳动物吗？',answer:'yes'},{text:'能在水里生活吗？',answer:'no'},
    {text:'是食肉动物吗？',answer:'no'}];
  const snapshot = {title:'迟到的钟声',surface:'小明每天起床都听到钟声，今天没听到，他却没有迟到。',
    bottom:'今天是周日，学校放假，学校没有打上课铃，小明不用上学。',
    key_points:[{id:1,text:'周日学校放假'},{id:2,text:'钟声是学校的上课铃'}]};
  const state = {snapshot, soupType, history:[], matchedPointIds:[]};
  const question = '今天是周日吗？', guess = snapshot.bottom;
  const backend = 'https://project.invalid';
  const env = {SUPABASE_UPSTREAM_URL: backend, SUPABASE_SERVICE_ROLE_KEY:'fake'};
  const fetchGoogle = global.fetch;
  let result, calls = 0, failed = 0, passed = 0, stop = false, last = 0, generated = 0;
  global.fetch = async (resource,init) => {
    if (resource === backend + '/auth/v1/user') return Response.json({id:crypto.randomUUID()});
    if (resource === backend + '/rest/v1/rpc/duo_is_member') return Response.json(true);
    if (resource === backend + '/rest/v1/rpc/turtle_ai_context') return Response.json(state);
    if (resource === backend + '/rest/v1/rpc/turtle_ai_start') {
      result = JSON.parse(init.body).p_snapshot;
      return Response.json({id:crypto.randomUUID()});
    }
    if (resource === backend + '/rest/v1/rpc/turtle_ai_finish') {
      result = JSON.parse(init.body).p_result;
      return Response.json({ok:true});
    }
    const url = new URL(resource);
    if (url.origin !== 'https://generativelanguage.googleapis.com' || url.href.includes(apiKey) ||
        new Headers(init.headers).get('x-goog-api-key') !== apiKey || stop || calls >= 28) throw Error('guard');
    calls++;
    const response = await fetchGoogle(url,{...init,redirect:'error'}).catch(err=>{
      console.log('  Network',err.name,err.cause?.code || '');
      throw err;
    });
    const data = await response.clone().json().catch(()=>({}));
    if ([401,403].includes(response.status) || data.error?.details?.some(d=>d.reason==='API_KEY_INVALID')) stop = true;
    if (response.ok && data.candidates?.[0]?.content?.parts?.some(p=>!p.thought && p.text?.trim())) generated++;
    const model = url.pathname.split('/').pop().split(':')[0];
    console.log('  Google',model,response.status,data.candidates?.[0]?.finishReason || data.error?.status || '',
      data.usageMetadata?.totalTokenCount || '');
    return response;
  };
  async function check(name, test) {
    if (stop || (chosen.size && !chosen.has(name))) return;
    await wait(Math.max(0,6700 - (Date.now()-last)));
    last = Date.now();
    const before = calls, prior = generated;
    try {
      const ok = await test();
      if (!ok || before === calls || (name!=='models' && generated===prior)) throw Error('bad output or local fallback');
      console.log('PASS',name,Date.now()-last,'ms');
      passed++;
    } catch (err) {
      failed++;
      console.log('FAIL',name,Date.now()-last,'ms',err.name,
        String(err.message).replaceAll(apiKey,'[hidden]').replace(/https?:\/\/\S+/g,'[url]').slice(0,140));
    }
  }
  await check('models',async()=> (await ai.listGeminiModels(cfg)).length>0);
  await check('connection',async()=>{const r=await ai.testAIConnection(cfg);if(!r.ok) throw Error(r.error);return true;});
  await check('words',async()=> (await ai.generateWordCandidates({theme,count:4,excludeWords:['大象']})).length===4);
  await check('draw',async()=> (await ai.generateDrawWordCandidates({theme,count:4,excludeWords:['大象']})).length===4);
  await check('questions',async()=> (await ai.generateQuestionRecommendations({theme,questions})).questions.length>0);
  await check('stage',async()=> (await ai.generateStageHint({theme,questions})).hint);
  await check('direction',async()=> {
    const r=await ai.evaluateOffTrackWarning({theme,questions});
    if(r.source!=='ai') throw Error(r.fallbackReason);
    return true;
  });
  await check('fact',async()=> (await ai.verifyQuestionFact({theme,secretWord:'大象',questionText:'是哺乳动物吗？'})).suggestedAnswer==='yes');
  await check('sync',async()=> (await sync.generateSyncPromptsByTopic({topic:'周末郊游',categories:[],promptTypes:[],count:6})).length===6);
  await check('extract',async()=> (await soup.extractTurtleSoupKeyPoints({...snapshot,soupType})).length>=2);
  await check('hostHint',async()=> !!(await soup.generateTurtleSoupHint(state)));
  await check('recap',async()=> {
    const text=await soup.generateTurtleSoupRecap(state);
    return !!text && !text.includes('推理节奏非常清晰');
  });
  await check('localPuzzle',async()=> (await soup.generateTurtleSoupPuzzle({soupType,difficulty:1})).key_points.length>=2);
  await check('localQuestion',async()=> (await soup.judgeTurtleSoupQuestion({...state,question})).verdict==='YES');
  await check('localGuess',async()=> (await soup.judgeTurtleSoupGuessBottom({...state,guess})).passed);
  for (const action of ['start','question','hint','guess']) {
    await check('worker-'+action,async()=>{
      result = null;
      const params = {roomCode,soupType,mode:'solo_ai',difficulty:1,sessionId:crypto.randomUUID(),requestId:crypto.randomUUID(),question,guess};
      const response = await worker.fetch(new Request('https://site.invalid/turtle-ai',{
        method:'POST',headers:{Authorization:'Bearer mock','Content-Type':'application/json'},
        body:JSON.stringify({roomCode,action,params,config:cfg})
      }),env);
      if (!response.ok) throw Error((await response.json()).error);
      if (action==='start') return result?.key_points?.length>=2 && result.bottom;
      if (action==='question') return result?.verdict==='YES';
      if (action==='hint') return !!result?.hint;
      return result?.passed && result.recap;
    });
  }
  console.log({passed,failed,calls,stop});
  if (!passed || failed || stop) process.exitCode=1;
}
run().catch(()=>{console.log('Runner error');process.exitCode=1;});
