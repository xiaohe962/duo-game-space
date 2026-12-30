// Offline smoke of a local static export built WITHOUT real Supabase credentials.
// Playwright fulfills all requests locally. No port or production account required.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const out = path.resolve(__dirname, '../out');
const origin = 'https://site.invalid';
async function run() {
  const app = await chromium.launch({channel: process.argv[2] || 'msedge', headless:true,
    args:['--disable-background-networking','--no-first-run','--disable-sync']});
  try {
    const context = await app.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,hasTouch:true,
      serviceWorkers:'block'});
    const errors = [];
    let delayed;
    const aiCalls = [];
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin==='https://generativelanguage.googleapis.com'){
        const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'x-goog-api-key,content-type'};
        if (route.request().method()==='OPTIONS') return route.fulfill({status:204,headers});
        if (!url.pathname.endsWith(':generateContent')) return route.fulfill({headers,
          json:{models:[{name:'models/gemini-3.1-flash-lite',supportedGenerationMethods:['generateContent']}]}});
        const body=route.request().postData() || '';
        assert(!url.href.includes('mock-only'));
        const data = body.includes('默契同频') ? {prompts:Array.from({length:6},(_,i)=>({
          category:'daily',prompt_type:'binary',payload:{question:'喜欢周末'+i+'吗？',options:['是','否']}}))}
          : body.includes('连通性测试') ? {ok:true}
          : {key_points:[{id:1,text:'旧内容'},{id:2,text:'旧答案'}]};
        aiCalls.push(data);
        if (delayed) await delayed;
        return route.fulfill({headers,json:{candidates:[{finishReason:'STOP',
          content:{parts:[{text:JSON.stringify(data)}]}}]}}).catch(()=>{});
      }
      if(url.origin!==origin) return route.abort();
      const rel=url.pathname==='/'?'index.html':url.pathname.slice(1);
      const target=path.resolve(out,rel+(path.extname(rel)?'':'.html'));
      if(!target.startsWith(out+path.sep) || !fs.existsSync(target)) return route.fulfill({status:404,body:'missing'});
      return route.fulfill({path:target});
    });
    await context.addInitScript(()=>{
      localStorage.setItem('duo_guess_ai_config',JSON.stringify({provider:'gemini',apiKey:'mock-only',model:''}));
      localStorage.setItem('duo_mock_account',JSON.stringify({id:'mock-host',nickname:'甲'}));
      localStorage.setItem('duo_mock_room',JSON.stringify({code:'1234',host_account_id:'mock-host',
        guest_account_id:'mock-guest',host_user_id:'pair_1234_host',guest_user_id:'pair_1234_guest',
        host_nickname:'甲',guest_nickname:'乙',status:'paired'}));
    });
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror',err=>errors.push(err.message));
    page.on('console',msg=>{if(msg.type()==='error') errors.push(msg.text().slice(0,180))});
    for (const route of ['lobby','draw','guess','moments','food','fold-story','sync-match','turtle-soup']) {
      await page.goto(origin+'/'+route);
      await page.waitForTimeout(500);
      const body=await page.locator('body').innerText();
      assert(page.url()===origin+'/'+route && body.length>10 && !body.includes('Application error'),route+' '+body.slice(0,80));
      if (route==='draw' || route==='guess') {
        await page.getByText('人物与职业',{exact:true}).click();
        const words=page.getByText(/^(医生|厨师|消防员|宇航员|老师|摄影师)$/);
        await words.first().waitFor();
        assert.equal(await words.count(),4);
        await words.first().click();
        if (route==='draw'){
          const canvas=page.locator('canvas').first();
          await canvas.waitFor();
          const box=await canvas.boundingBox();
          assert(box.width>100 && box.height>100);
          await page.mouse.move(box.x+40,box.y+50);
          await page.mouse.down();
          await page.mouse.move(box.x+130,box.y+120,{steps:8});
          await page.mouse.up();
          await page.setViewportSize({width:844,height:390});
          await page.waitForTimeout(350);
          await page.setViewportSize({width:390,height:844});
        }
      }
      console.log('OPEN',route,body.replace(/\s+/g,' ').slice(0,55));
    }
    const button = name=>page.getByRole('button',{name,exact:true});
    const generate = async (label, cancel) => {
      let release;
      delayed = new Promise(resolve=>{release=resolve;});
      try {
        const sent = page.waitForRequest(req=>req.method()==='POST' && req.url().endsWith(':generateContent'));
        await Promise.all([sent,button(label).click()]);
        await cancel();
      } finally {release();delayed=null;}
      await page.waitForTimeout(300);
    };

    await page.getByText(/管理自定义题库/).click();
    await button('新建自定义题目').click();
    await page.getByPlaceholder('写下引人好奇的谜面...').fill('测试汤面');
    await page.getByPlaceholder('写下无漏洞的完整真相...').fill('测试汤底');
    const point=page.getByPlaceholder('核心真相点 1');
    await generate('AI 帮我拆解',()=>point.fill('手动编辑优先'));
    assert.equal(await point.inputValue(),'手动编辑优先');
    await button('AI 帮我拆解').click();
    await page.waitForFunction(()=>document.querySelector('[placeholder="核心真相点 1"]').value==='旧内容');
    console.log('PASS turtle AI extraction and manual edit during generation');

    await page.goto(origin+'/sync-match');
    await button('AI 主题出题').click();
    await page.getByPlaceholder(/周末旅行/).fill('郊游');
    await generate('生成并加入本局',()=>button('取消生成并关闭').click());
    await button('AI 主题出题').click();
    await page.getByLabel('同时保存到房间自定义题库').check();
    await button('生成并加入本局').click();
    await button('AI 主题出题(6)').waitFor();
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('duo_sync_custom_v1_1234')).length),6);
    console.log('PASS sync AI cancel, reopen and enqueue exactly once');

    await page.goto(origin+'/lobby');
    await page.getByText('本地演示模式',{exact:false}).first().waitFor();
    await button('设置').click();
    await page.getByText('仅存本机',{exact:true}).click();
    await page.getByText('获取可用模型',{exact:true}).click();
    await page.locator('option[value="gemini-3.1-flash-lite"]').first().waitFor({state:'attached'});
    await button('测试连接').click();
    await page.getByText(/连接正常/).waitFor();
    assert(aiCalls.some(item=>item.ok));
    console.log('PASS settings model discovery and connection test');

    await page.goto(origin+'/food');
    await page.getByPlaceholder(/搜索菜名/).waitFor();
    await button('添加').click();
    await page.getByTestId('dish-name-input').fill('测试面条');
    await page.locator('#food-dish-form').getByText(/^北京(市)?$/).first().click();
    await button('保存菜品').click();
    const dish = page.getByText('测试面条',{exact:true}).first();
    await dish.click();
    await page.getByTitle('删除菜品').click();
    await button('确认删除').click();
    await dish.waitFor({state:'hidden'});
    console.log('PASS add and remove dish on mobile');
    assert.deepEqual(errors.slice(0,5),[]);
  } finally {await app.close();}
}
run().catch(e=>{console.error(e.message.slice(-1350));process.exitCode=1;});
