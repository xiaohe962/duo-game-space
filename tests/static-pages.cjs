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
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin) return route.abort();
      const rel=url.pathname==='/'?'index.html':url.pathname.slice(1);
      const target=path.resolve(out,rel+(path.extname(rel)?'':'.html'));
      if(!target.startsWith(out+path.sep) || !fs.existsSync(target)) return route.fulfill({status:404,body:'missing'});
      return route.fulfill({path:target});
    });
    await context.addInitScript(()=>{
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
    assert.deepEqual(errors.slice(0,5),[]);
  } finally {await app.close();}
}
run().catch(e=>{console.error(e.message.slice(-1350));process.exitCode=1;});
