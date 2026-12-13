// Isolated UI checks: fake API data, no keychain access or user notes.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(import.meta.dirname, '..');
const server = createServer(async (req,res) => {
  try { const file = path.join(root,'public',req.url === '/' ? 'index.html' : req.url); const data=await readFile(file); res.setHeader('Content-Type',file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); res.end(data); }
  catch { res.writeHead(404);res.end(); }
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser = await chromium.launch({headless:true,executablePath:process.env.TEST_BROWSER || undefined,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1440,height:1050}});
const fid='11111111-1111-1111-1111-111111111111', nid='22222222-2222-2222-2222-222222222222';
let notes=[{id:nid,folderId:fid,title:'交互测试',markdown:'## 已有标题\n\n已有正文。\n\n---\n\n![测试图片](https://example.test/image.png)\n\n:::link-card\nurl: https://example.com/\ntitle: 链接卡片\n:::\n\n```javascript\nconst x = 1;\n```\n',updatedAt:new Date().toISOString(),layout:{margin:76,lineHeight:1.9,fontSize:15,paragraphSpacing:1.1}}];
const folders=[{id:fid,name:'测试资料库'}];
let proposals=new Map(), chats=[], summaryCalls=0, patches=[];
let applyDelay=null, announceApply=null;
const failures=[];
page.on('pageerror',e=>failures.push(e.message));
await page.route('https://example.test/**',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==','base64')}));
await page.route('**/api/**',async route=>{
  const req=route.request(), pathname=new URL(req.url()).pathname, body=req.postDataJSON();
  let value={};
  if(pathname==='/api/state')value={folders,notes,preferences:{theme:'cream',font:'serif',aiDefaultModel:'deepseek-flash',aiDefaultEffort:'low'}};
  else if(pathname==='/api/ai/summaries/refresh'){summaryCalls++;value={updatedNotes:1,updatedFolders:1,unchangedNotes:0,errors:[]};notes[0].summary='手动生成的测试摘要';}
  else if(pathname==='/api/ai/status')value={configured:true};
  else if(pathname==='/api/ai/usage')value={today:{day:'2026-10-06',totalTokens:0},totals:{totalTokens:0},recent:{cacheRate:null},days:[],operations:[]};
  else if(pathname==='/api/ai/chat'){
    chats.push(body);
    const action=body.message.includes('新建')?'create':body.message.includes('替换')?'replace_selection':body.message.includes('插入')?'insert':'append';
    const change={changeId:`change-${chats.length}`,action,noteId:nid,folderId:fid,title:action==='create'?'新文档草稿':'交互测试',markdown:'## 灵感标题\n\n**这是待采纳的灵感。**\n\n- 第一个观点\n- 第二个观点\n\n| 标题一 | 标题二 |\n|---|---|\n| 内容一 | 内容二 |\n',selectedText:'已有正文。',anchorText:'已有正文。',position:'after'};
    const id=`proposal-${chats.length}`;proposals.set(id,[change]);value={reply:'已生成文内草稿。',conversationId:'conversation-test',proposalId:id,changes:[change],toolActivity:[{name:'read_note',status:'ok'},{name:'propose_edit',status:'ok'}]};
  }else if(pathname==='/api/ai/apply'){
    if(applyDelay){const pending=applyDelay;applyDelay=null;announceApply?.();await pending;}
    const changes=proposals.get(body.proposalId)||[],change=changes.find(c=>c.changeId===body.changeId);assert.ok(change);
    let note=notes.find(n=>n.id===change.noteId);
    if(change.action==='create'){note={...notes[0],id:'33333333-3333-3333-3333-333333333333',title:change.title,markdown:change.markdown};notes.push(note);}
    else if(change.action==='replace_selection')note.markdown=note.markdown.replace(change.selectedText,change.markdown);
    else if(change.action==='insert')note.markdown=note.markdown.replace(change.anchorText,change.anchorText+'\n\n'+change.markdown);
    else note.markdown+='\n\n'+change.markdown;
    const remaining=changes.filter(c=>c!==change);proposals.set(body.proposalId,remaining);
    value={applied:[{noteId:note.id,folderId:fid,action:change.action}],remainingChanges:remaining};
  }else if(pathname==='/api/ai/discard'){
    const changes=proposals.get(body.proposalId)||[],remaining=body.changeId?changes.filter(c=>c.changeId!==body.changeId):[];proposals.set(body.proposalId,remaining);value={discarded:[],remainingChanges:remaining};
  }else if(pathname.startsWith('/api/notes/')){
    const note=notes.find(n=>n.id===pathname.split('/')[3]);assert.ok(note);
    if(req.method()==='PATCH'){patches.push(body);Object.assign(note,body);}
    value=note;
  }
  await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
});
async function check(name,fn){await fn();console.log('PASS',name);}
async function ask(message){const next=chats.length+1;const input=page.locator('.ai-composer textarea');await input.fill(message);await page.locator('.ai-composer [type=submit]').click();await page.locator(`.ai-inline-draft[data-change-id="change-${next}"]`).waitFor();}
try{
  await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.locator('#editor').waitFor();
  await check('explicit component selection/delete/undo',async()=>{
    await page.locator('#editor hr').click();await page.getByRole('button',{name:/^删除(?:分隔线|代码块)$/,exact:true}).click();assert.equal(await page.locator('#editor hr').count(),0);
    await page.locator('#editor').press('Meta+z');assert.equal(await page.locator('#editor hr').count(),1);
    await page.locator('#editor figure img').click();await page.keyboard.press('Backspace');assert.equal(await page.locator('#editor figure').count(),0);
    await page.locator('#editor .link-card').click();await page.keyboard.press('Delete');assert.equal(await page.locator('#editor .link-card').count(),0);
    await page.locator('#editor pre code').click();await page.getByRole('button',{name:/^删除(?:分隔线|代码块)$/,exact:true}).click();assert.equal(await page.locator('#editor pre').count(),0);
  });
  await page.locator('#editor p').first().click();await page.keyboard.press('End');await page.keyboard.type('增加一点正文');await page.waitForTimeout(900);
  await check('ordinary edits never call summaries; explicit button calls once',async()=>{assert.equal(summaryCalls,0);await page.locator('[data-action=summary-refresh]').click();assert.equal(summaryCalls,1);});
  await page.locator('.sidebar-ai-button').click();
  await check('inline draft is styled and isolated from auto-save',async()=>{await ask('续写一段');assert.equal(await page.locator('.ai-draft-content h2').textContent(),'灵感标题');assert.equal(await page.locator('.ai-draft-content strong').textContent(),'这是待采纳的灵感。');assert.equal(await page.locator('.ai-draft-content li').count(),2);assert.equal(await page.locator('.ai-draft-content .note-table [contenteditable=true]').count(),0);const count=patches.length;await page.locator('#editor>p').first().click();await page.keyboard.press('End');await page.keyboard.type('编辑现有正文');await page.waitForTimeout(900);assert.ok(patches.length>count);assert.ok(!patches.at(-1).markdown.includes('待采纳'));const rect=await page.locator('[data-draft-accept]').boundingBox();const panel=await page.locator('.ai-panel').boundingBox();assert.ok(rect.x+rect.width<panel.x,'inline controls must be visible beside panel');});
  await check('discard removes ghost without writes',async()=>{const before=notes[0].markdown;await page.locator('[data-draft-discard]').click();await page.locator('.ai-inline-draft').waitFor({state:'detached'});assert.equal(notes[0].markdown,before);});
  await check('accept produces normal formatted document and uses server conversation',async()=>{await ask('再续写');assert.equal(chats[1].conversationId,'conversation-test');assert.ok(!('history'in chats[1]));await page.locator('[data-draft-accept]').click();await page.locator('.ai-inline-draft').waitFor({state:'detached'});await page.locator('#editor>h2').filter({hasText:'灵感标题'}).waitFor();assert.ok(notes[0].markdown.includes('待采纳'));assert.equal(summaryCalls,1);});
  await check('new document preview creates nothing until accepted',async()=>{await ask('新建一篇文档');assert.equal(notes.length,1);assert.equal(await page.locator('#note-title').isDisabled(),true);await page.locator('[data-draft-discard]').click();await page.locator('.ai-inline-draft').waitFor({state:'detached'});assert.equal(notes.length,1);await ask('新建文档');await page.locator('[data-draft-accept]').click();await page.locator('.ai-inline-draft').waitFor({state:'detached'});assert.equal(notes.length,2);assert.equal(await page.locator('#note-title').isDisabled(),false);});
  await check('conversation and composer survive close/reopen',async()=>{await page.locator('.ai-composer textarea').fill('未发送的想法');await page.locator('[data-ai-close]').click();await page.locator('.sidebar-ai-button').click();assert.equal(await page.locator('.ai-composer textarea').inputValue(),'未发送的想法');assert.ok(await page.locator('.ai-message').count()>=8);});
  await check('multiple rounds preserve old drafts and accept with owner proposal',async()=>{
    await ask('第一轮继续写A');const oldId=`change-${chats.length}`;
    await ask('第二轮继续写B');const newId=`change-${chats.length}`;
    assert.equal(await page.locator('.ai-inline-draft').count(),2);
    let release;applyDelay=new Promise(resolve=>release=resolve);const reached=new Promise(resolve=>announceApply=resolve);
    await page.locator(`.ai-inline-draft[data-change-id="${newId}"] [data-draft-accept]`).click();await reached;
    assert.equal(await page.locator('#note-title').isDisabled(),true);assert.equal(await page.locator('#editor').getAttribute('contenteditable'),'false');assert.equal(await page.locator('#editor .note-table [contenteditable=true]').count(),0);
    const before=await page.locator('#editor').textContent();await page.keyboard.type('这句话不能覆盖采纳期间的正文');assert.equal(await page.locator('#editor').textContent(),before);
    release();await page.locator(`.ai-inline-draft[data-change-id="${newId}"]`).waitFor({state:'detached'});
    assert.equal(await page.locator('.ai-inline-draft').count(),1);assert.equal(await page.locator('#note-title').isDisabled(),false);
    await page.locator(`.ai-inline-draft[data-change-id="${oldId}"] [data-draft-discard]`).click();await page.locator('.ai-inline-draft').waitFor({state:'detached'});
  });
  await check('new conversation clears pending ghost and virtual document',async()=>{await ask('新建一篇待放弃的文档');assert.equal(await page.locator('#note-title').isDisabled(),true);await page.locator('[data-ai-new]').click();await page.locator('.ai-inline-draft').waitFor({state:'detached'});assert.equal(await page.locator('#note-title').isDisabled(),false);assert.equal(await page.locator('.ai-message').count(),0);});
  await ask('插入一段用于界面预览');assert.deepEqual(failures,[]);await mkdir(path.join(root,'dist','qa'),{recursive:true});await page.screenshot({path:path.join(root,'dist','qa','agent-writing.png'),fullPage:true,animations:'disabled'});console.log('UI checks completed; fake API only.');
}catch(error){await mkdir(path.join(root,'dist','qa'),{recursive:true});await page.screenshot({path:path.join(root,'dist','qa','failure.png'),fullPage:true});console.error(error);process.exitCode=1;}
finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
