// Exercise the real local service and editor against an isolated temporary library.
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import { request } from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = await fs.mkdtemp('/tmp/zhijian-studio-');
process.env.DATA_DIR = path.join(root,'data');
const { createAppServer, serveAgent } = await import('../server.mjs');
const socketPath = path.join(root,'Agent','notes.sock');
const agent = await serveAgent(socketPath);
await agent.setAccess('write');
const http = createAppServer().listen(0,'127.0.0.1');
await once(http,'listening');
const origin = 'http://127.0.0.1:'+http.address().port;
const call = (url,method='GET',body) => new Promise((resolve,reject) => {
  const req = request({socketPath,path:'/v1'+url,method,headers:{'Content-Type':'application/json'}},res=>{
    const chunks = [];
    res.on('data',c=>chunks.push(c));
    res.on('end',()=>res.statusCode>=400 ? reject(new Error('Agent request failed '+res.statusCode)) : resolve(JSON.parse(Buffer.concat(chunks).toString())));
  });
  req.on('error',reject);req.end(body && JSON.stringify(body));
});
const browser = await chromium.launch({executablePath:process.env.TEST_BROWSER || undefined,headless:true});
const page = await browser.newPage({viewport:{width:1280,height:810}});
page.setDefaultTimeout(6500);
const errors = [];
page.on('pageerror',error=>{errors.push(error.message);console.error(error.message)});
const qa = path.resolve(import.meta.dirname,'../dist/qa');
await fs.mkdir(qa,{recursive:true});
const snap = name => page.screenshot({path:path.join(qa,name+'.png'),animations:'disabled'});
try {
  const folder = await call('/folders','POST',{name:'随笔与观察'});
  for (const name of ['产品设计','读书笔记','旅行计划','工作记录','摄影']) await call('/folders','POST',{name});
  const note = (title,markdown) => call('/notes','POST',{title,markdown,folderId:folder.id});
  const other = await note('十二月的书单','散文、诗集和城市的故事。');
  await note('港口散步路线','沿老街慢慢走到海边。下次从车站开始，绕过广场，日落之前抵达。');
  await note('一间安静的书店','从木质书架间穿过，窗边留了一排座位。');
  await note('从一片叶子开始','风停了，水面重新出现一整棵树。');
  const active = await note('冬日散步，在城市里看光', '冬天的太阳总是斜斜地照进窗户。午后沿河走了一段，桥的影子已经落到了对岸。\n\n## 取景笔记\n\n想拍的是光线离开之前的几分钟。等人群散开，再重新看一次画面里的留白。\n\n> 沿着日光走，直到街道安静下来。\n\n| 时段 | 地点 | 观察 |\n|---|---|---|\n| 上午 | 旧街 | 屋檐与斜影 |\n| 午后 | 河堤 | 逆光的树枝 |\n| 傍晚 | 车站 | 雾中的灯 |\n\n## 下次出门\n\n'+('带上小相机，再去河边走走。\n\n').repeat(26)+'冬青树旁');
  await fetch(origin+'/api/preferences',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:'dark',font:'fangsong'})});
  await page.goto(origin);
  const title = page.locator('#note-title'), editor = page.locator('#editor');
  await title.waitFor();
  assert.equal(await title.inputValue(),active.title);
  await snap('workspace-night');
  await page.waitForLoadState('networkidle');
  assert.equal((await call('/health')).uiReady,true);
  for (const mode of ['read','off','write']) {
    await page.locator('button.agent-state').click();
    await page.locator('.agent-modes input[value='+mode+']').check();
    if (mode==='read') await snap('agent-access');
    await Promise.all([page.waitForResponse(res=>res.url().endsWith('/api/agent-access')),page.locator('.dialog-actions .primary-button').click()]);
    assert.equal((await call('/health')).access,mode);
  }
  console.log('PASS local Agent access controls');
  const body = page.locator('#editor p').first();
  await body.click();
  await page.keyboard.press('End'); await page.keyboard.insertText('手动编辑。');
  await page.locator('#editor').evaluate(el=>{window.originalEditor=el});
  await page.locator('#search').fill('冬青树旁');
  await page.waitForFunction(()=>document.querySelector('.note-excerpt mark')?.textContent==='冬青树旁');
  assert.equal(await page.evaluate(()=>window.originalEditor===document.querySelector('#editor')),true);
  await page.locator('#search').fill('十二月的书单');
  assert.ok(await page.locator('[data-action=delete-note]').isDisabled());
  await page.locator('#search').press('Escape');
  await page.evaluate(()=>window.flushNotes());
  assert.match((await call('/notes/'+active.id)).markdown,/手动编辑/);
  console.log('PASS Full text search, unsaved changes, no editor replacement, hidden note protection');
  await page.locator('[data-action=note-menu]').click();
  await page.locator('[data-menu-id=pin]').click();
  await page.waitForFunction(()=>document.querySelector('.note-list-top svg'));
  await page.locator('.editor-scroll').evaluate(el=>el.scrollTop=330);
  await page.locator('[data-id="'+other.id+'"]').click();
  await page.waitForFunction(title=>document.querySelector('#note-title').value===title,other.title);
  await page.locator('[data-id="'+active.id+'"]').click();
  await page.waitForFunction(title=>document.querySelector('#note-title').value===title,active.title);
  assert.ok(await page.locator('.editor-scroll').evaluate(el=>el.scrollTop>300));
  await page.locator('.editor-scroll').evaluate(el=>el.scrollTop=0);
  await page.locator('[data-action=focus-mode]').click();
  assert.equal(await page.locator('.sidebar').isVisible(),false);
  await page.locator('[data-action=focus-mode]').click();
  await page.locator('.appearance-button').click();
  await page.locator('[data-value=cream]').click();
  await page.locator('[data-value=serif]').click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert.ok(!await page.locator('.popover').count());
  await page.locator('#toast-root').evaluate(el=>el.replaceChildren());
  await snap('workspace-day');
  console.log('PASS pin, pane switching, reading position, focus mode and appearance');
  await page.setViewportSize({width:900,height:620});
  await page.locator('.header-ai-button').click();
  await snap('workspace-small');
  const fits = await page.evaluate(()=>['.editor-pane','.editor-header','.editor-toolbar','.ai-panel','.editor-scroll'].every(sel=> {
    const el = document.querySelector(sel);return el.scrollWidth <= el.clientWidth + 1;
  }));
  assert.ok(fits,'all tools fit the narrow window');
  await page.locator('[data-ai-close]').click();
  await page.locator('.new-note-button').click();
  await page.waitForFunction(()=>document.activeElement.id==='note-title');
  await title.fill('长标题换行测试'.repeat(9));await title.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
  await page.keyboard.insertText('一段新的内容。');
  await page.evaluate(()=>window.flushNotes());
  await page.locator('[data-action=delete-note]').click();await page.keyboard.press('Escape');
  await page.locator('[data-action=delete-note]').click();await page.getByRole('button',{name:'确认删除'}).click();
  await page.waitForFunction(()=>!document.querySelector('#note-title')?.value.startsWith('长标题'));
  await page.locator('[data-action=trash]').click();await page.locator('[data-restore]').click();
  await page.waitForFunction(()=>document.querySelector('#editor')?.textContent.includes('一段新的内容'));
  console.log('PASS narrow layout, title editing, deletion and restore');
  const created = (await call('/notes')).notes.find(n=>n.title.startsWith('长标题'));
  const route = '/notes/'+created.id;
  const external = await call(route,'PATCH',{revision:created.revision,append:'\n外部编辑'});
  await page.waitForFunction(()=>document.querySelector('#editor').textContent.includes('外部编辑'));
  await body.click();await page.keyboard.insertText('本地编辑');
  await call(route,'PATCH',{revision:external.revision,append:'\n另一段远程修改'});
  await page.evaluate(()=>window.flushNotes());
  await page.waitForFunction(()=>document.querySelector('#note-title').value.includes('本地副本'));
  assert.match((await call(route)).markdown,/另一段远程修改/);
  assert.doesNotMatch((await call(route)).markdown,/本地编辑/);
  const copy = (await call('/notes')).notes.find(n=>n.title.includes('本地副本'));
  assert.match((await call('/notes/'+copy.id)).markdown,/本地编辑/);
  // Reopen mixed rich content after an actual editor save.
  const mixed = await note('图文回读','临时内容');
  const asset = await call('/notes/'+mixed.id+'/assets','POST',{name:'sample.png',
    dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg=='});
  const mixedBody = [
    '开头文字',
    ':::image-group row\n![第一张]('+asset.relativePath+'){width=60%}\n![第二张]('+asset.relativePath+')\n:::',
    '| 用途 | 占比 |\n|---|---|\n| 练习 | 30% |',
    ':::link-card\nurl: https://example.com/\ntitle: 示例链接\ndescription: 说明\nsite: 示例站点\n:::',
    '```python\nprint("测试")\n```',
    '![不完整\n这段必须保留',
    '结束段落'
  ].join('\n\n');
  await call('/notes/'+mixed.id,'PATCH',{revision:mixed.revision,markdown:mixedBody});
  const open = async n=>{
    await page.locator('[data-id="'+n.id+'"]').click();
    await page.waitForFunction(v=>document.querySelector('#note-title')?.value===v,n.title);
  };
  await open(mixed);
  await page.locator('#editor p').last().click();
  await page.keyboard.insertText('新增文字');
  await page.evaluate(()=>window.flushNotes());
  const saved = (await call('/notes/'+mixed.id)).markdown;
  for (const value of [asset.relativePath,'{width=60%}','30%','说明','print("测试")','这段必须保留','新增文字']) assert.ok(saved.includes(value),value);
  await open(other);
  await open(mixed);
  assert.equal(await editor.locator('.image-group img').count(),2);
  assert.equal(await editor.locator('table').count(),1);
  assert.equal(await editor.locator('.link-card').count(),1);
  assert.equal(await editor.locator('pre code').textContent(),'print("测试")');
  assert.ok(await editor.evaluate(el=>el.innerText.includes('这段必须保留')));
  console.log('PASS mixed image group, table, card, code, and malformed Markdown survived a save and reopen');
  assert.deepEqual(errors,[]);
  console.log('PASS live Agent update and editor conflict recovery');
} catch(error) {await snap('workspace-error');throw error;}
finally {
  await browser.close(); http.close();agent.close();
  await fs.rm(root,{recursive:true,force:true});
}
