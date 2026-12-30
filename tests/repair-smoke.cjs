// Run with node tests/repair-smoke.cjs. In-memory only, no project secrets or remote calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const seen = new Map();
function load(name) {
  let file = path.resolve(root, name);
  if (!path.extname(file)) file += '.ts';
  if (seen.has(file)) return seen.get(file);
  assert(file.startsWith(root + path.sep));
  const source = fs.readFileSync(file,'utf8');
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  const exports = {};
  seen.set(file, exports);
  new Function('exports','require',js)(exports, dep => load(path.resolve(path.dirname(file),dep)));
  return exports;
}
async function test() {
  const words = load('src/lib/data/wordBank');
  for (const theme of words.THEMES) {
    const group = words.getRandomWords(4, theme);
    assert.equal(group.length,4,theme);
    assert.equal(new Set(group.map(x=>x.name)).size,4);
  }
  const first = words.getRandomWords(4, '人物与职业').map(x=>x.name);
  const more = words.getRandomWords(4, '人物与职业',first);
  assert.equal(more.filter(x=>!first.includes(x.name)).length,2);
  assert.equal(words.findWordByName('凤梨').name,'菠萝');
  const worker = load('worker.js').default;
  const env = {SUPABASE_UPSTREAM_URL:'https://project.invalid', SUPABASE_SERVICE_ROLE_KEY:'server-only-test',
    ASSETS:{fetch:()=>new Response('static')}};
  const call = (url, init={})=>worker.fetch(new Request('https://site.invalid'+url,init),env);
  const id = '12345678-1234-1234-1234-123456789012';
  const request = {roomCode:'0001',action:'question',params:{sessionId:id,requestId:id,question:'是白天吗？'},
    config:{provider:'openai',apiKey:'mock-ai',model:'test'}};
  const ask = () => call('/turtle-ai',{method:'POST',body:JSON.stringify(request),
    headers:{Authorization:'Bearer mock-user','Content-Type':'application/json'}});
  let calls=0;
  global.fetch = async (resource,init) => {
    calls++;
    if (resource instanceof Request) {
      assert.equal(resource.url,'https://project.invalid/rest/v1/items');
      assert.equal(resource.headers.get('cookie'),null);
      if(resource.method==='POST') assert.deepEqual(await resource.json(),{test:'虚构写入'});
      return Response.json({ok:true});
    }
    if (resource==='https://project.invalid/auth/v1/user') return Response.json({id});
    if (resource==='https://project.invalid/rest/v1/rpc/turtle_ai_context')
      return Response.json({snapshot:{title:'test',surface:'night',bottom:'private-solution',
        key_points:[{id:1,text:'test'}]},history:[],soupType:'clear',matchedPointIds:[]});
    if (resource==='https://api.deepseek.com/v1/chat/completions') {
      assert(!JSON.stringify(init).includes('server-only-test'));
      assert(init.body.includes('private-solution'));
      return Response.json({choices:[{message:{content:'{"verdict":"NO","matched_point_ids":[]}'}}]});
    }
    assert.equal(resource,'https://project.invalid/rest/v1/rpc/turtle_ai_finish');
    assert.equal(JSON.parse(init.body).p_result.verdict,'NO');
    return Response.json({ok:true});
  };
  assert.equal(await (await call('/')).text(),'static');
  assert.equal((await call('/sb-proxy/unknown')).status,403);
  assert.equal((await call('/sb-proxy/rest/v1/items',{headers:{Origin:'https://other.invalid'}})).status,403);
  assert.equal((await call('/turtle-ai',{method:'POST',body:'x'.repeat(16385)})).status,413);
  request.config.baseUrl='https://unknown.invalid';
  assert.equal((await ask()).status,400);
  assert.equal(calls,0);
  delete request.config.baseUrl;
  assert.deepEqual(await (await ask()).json(),{ok:true});
  assert.equal((await call('/sb-proxy/rest/v1/items',{headers:{Cookie:'example=1'}})).status,200);
  assert.equal((await call('/sb-proxy/rest/v1/items',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({test:'虚构写入'})})).status,200);
  assert.equal(calls,6);
  console.log('PASS: word bank, Worker routing, request guards and private judge round trip');
}
test().catch(err=>{ console.error(err); process.exitCode=1; });
