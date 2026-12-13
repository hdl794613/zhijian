import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { request } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';

test('local Agent and editor share a versioned library with recoverable deletes', async t => {
  const dir = await fs.mkdtemp('/tmp/zj-test-');
  process.env.DATA_DIR = path.join(dir, 'data');
  process.env.ZHIJIAN_UI_SESSION = 'test-session';
  const { createAppServer, serveAgent } = await import('./server.mjs');
  const file = path.join(dir, 'Agent', 'notes.sock');
  const agent = await serveAgent(file);
  const ui = createAppServer().listen(0, '127.0.0.1');
  await once(ui, 'listening');
  t.after(async () => {
    ui.close(); agent.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
  await assert.rejects(serveAgent(file), /已有/);
  const http = (resource, method = 'GET', body, headers = {}, desktop = false) => new Promise((resolve, reject) => {
    const req = request({ ...(desktop ? { host: '127.0.0.1', port: ui.address().port } : { socketPath: file }),
      path: (desktop ? '/api' : '/v1') + resource, method, headers: { 'Content-Type': 'application/json', ...headers } }, res => {
      const data = [];
      res.on('data', c => data.push(c));
      res.on('end', () => resolve({ code: res.statusCode, ...JSON.parse(Buffer.concat(data).toString()) }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  const editor = (resource, method, body) => http(resource, method, body, { Cookie: 'zhijian=test-session' }, true);
  assert.equal((await http('/state','GET',null,{},true)).code, 403);
  assert.equal((await http('/health')).version, 1);
  assert.equal((await http('/ui-ready','POST')).code,403);
  assert.equal((await http('/health')).uiReady,false);
  await editor('/ui-ready','POST');
  assert.equal((await http('/health')).uiReady,true);

  assert.equal((await http('/health')).access, 'off');
  assert.equal((await editor('/agent-access','PATCH',{access:'off'})).access,'off');
  assert.equal((await http('/notes')).code,403);
  assert.equal((await http('/agent-access','PATCH',{access:'write'})).code,403);
  assert.equal((await editor('/agent-access','PATCH',{access:'read'})).access,'read');
  assert.equal((await http('/notes')).code,200);
  assert.equal((await http('/folders','POST',{name:'只读'})).code,403);
  assert.equal((await fs.readFile(path.join(dir,'Agent','access'),'utf8')),'read');
  assert.equal((await editor('/agent-access','PATCH',{access:'write'})).access,'write');
  assert.equal((await http('/ai/status')).code,404);
  assert.equal((await http('/ui-ready','POST')).code,404);
  assert.equal((await http('/agent-access','PATCH',{access:'off'})).code,404);
  assert.equal((await http('/notes', 'GET', null, {Origin:'https://example.com'})).code, 403);
  const folder = await http('/folders','POST',{name:'书摘'});
  const other = await http('/folders','POST',{name:'归档'});
  const original = await http('/notes','POST',{folderId:folder.id,title:'片段',markdown:'长文'.repeat(300)+'尾页关键字'});
  assert.equal(original.code,201);
  const route = '/notes/'+original.id;
  const found = await http('/notes?q='+encodeURIComponent('尾页关键字'));
  assert.equal(found.notes[0].revision,original.revision);
  assert.match(found.notes[0].excerpt,/尾页关键字/);
  assert.equal((await http(route,'PATCH',{title:'错误'})).code,428);
  const results = await Promise.all(['A','B'].map(append => http(route,'PATCH',{append, revision:original.revision})));
  assert.deepEqual(results.map(x=>x.code).sort(), [200,409]);
  const current = await editor(route);
  assert.match(current.markdown,/尾页关键字[AB]$/);
  assert.equal((await editor(route,'PATCH',{revision:original.revision,markdown:'覆盖'})).code,409);
  const copy = await editor(route+'/copy','POST',{title:'片段',markdown:'本地编辑'});
  assert.equal(copy.markdown,'本地编辑');
  assert.notEqual(copy.id,original.id);
  const pinned = await http(route,'PATCH',{pinned:true,revision:current.revision});
  assert.notEqual(pinned.revision,current.revision);
  assert.equal((await http('/notes')).notes.find(n=>n.id===original.id).revision,pinned.revision);
  const moved = await http(route,'PATCH',{folderId:other.id,revision:pinned.revision});
  assert.equal(moved.folderId,other.id);
  assert.equal((await http(route,'DELETE',null,{'If-Match':current.revision})).code,409);
  const archived = await http(route,'DELETE',null,{'If-Match':moved.revision});
  assert.equal((await http(route)).code,404);
  assert.equal((await editor('/trash')).entries[0].id,archived.entry.id);
  assert.equal((await http('/trash/'+archived.entry.id+'/restore','POST')).code,200);
  assert.equal((await editor(route)).markdown,current.markdown);
  const archivedFolder = await editor('/folders/'+other.id,'DELETE');
  assert.equal((await http(route)).code,404);
  assert.equal((await editor('/trash/'+archivedFolder.entry.id+'/restore','POST')).code,200);
  assert.equal((await http(route)).markdown,current.markdown);
  assert.ok((await editor('/changes')).agentVersion > 0);

  // Run the bundled client against this isolated service, never the desktop library.
  const cli = async (args, input) => {
    const child = spawn(process.execPath,[path.join(import.meta.dirname,'scripts/zhijian.mjs'),...args], {
      env: {...process.env, ZHIJIAN_SOCKET:file}
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data',s=>{stdout += s;});
    child.stderr.setEncoding('utf8').on('data',s=>{stderr += s;});
    child.stdin.end(input);
    const [code] = await once(child,'close');
    if (code) throw new Error(stderr);
    return JSON.parse(stdout);
  };
  assert.equal((await cli(['health'])).access,'write');
  const added = await cli(['create',folder.id,'客户端测试'],'第一段');
  const appended = await cli(['append',added.id,added.revision],'\n\n第二段');
  assert.equal(appended.markdown,'第一段\n\n第二段');
  await assert.rejects(cli(['replace',added.id,added.revision],'冲突'),/409/);
  assert.equal((await cli(['notes','第二段'])).notes[0].id,added.id);
  const removed = await cli(['delete',added.id,appended.revision]);
  await cli(['restore',removed.entry.id]);
  assert.equal((await cli(['read',added.id])).markdown,appended.markdown);
});
