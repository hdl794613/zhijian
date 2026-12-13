import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-ai-test-'));
process.env.DATA_DIR = dataDir;
process.env.AI_BRIDGE_TOKEN = randomUUID();
const { createAppServer } = await import(`./server.mjs?ai-test=${Date.now()}`);
const originalFetch = globalThis.fetch;
after(async () => { globalThis.fetch = originalFetch; await fs.rm(dataDir, { recursive: true, force: true }); });

const server = createAppServer();
async function request(route, method = 'GET', body, extraHeaders = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.url = route; req.method = method;
  req.headers = { host: '127.0.0.1:4173', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extraHeaders };
  const chunks = [];
  const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  res.writeHead = status => { res.statusCode = status; return res; };
  server.emit('request', req, res);
  await once(res, 'finish');
  return { status: res.statusCode, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
}
const bridgeHeaders = { 'x-zhijian-bridge': process.env.AI_BRIDGE_TOKEN };
async function reset() {
  await request('/api/ai/session', 'DELETE', undefined, bridgeHeaders);
  for (const folder of (await request('/api/state')).value.folders) await request(`/api/folders/${folder.id}`, 'DELETE');
  await request('/api/preferences', 'PATCH', { aiSummaryModel: 'deepseek-flash', aiSummaryEffort: 'low', aiSummaryPrompt: '严格概括正文。' });
}
async function provision() { return request('/api/ai/session', 'POST', { key: 'sk-' + randomUUID() }, bridgeHeaders); }
async function fixture(markdown = '# 原文\n\n这是保密正文。\n\n定位段落。\n') {
  const folder = (await request('/api/folders', 'POST', { name: '研究秘密' })).value;
  const note = (await request('/api/notes', 'POST', { folderId: folder.id, title: '第一篇秘密' })).value;
  await request(`/api/notes/${note.id}`, 'PATCH', { markdown });
  return { folder, note, markdown, noteDir: path.join(dataDir, 'folders', folder.id, 'notes', note.id) };
}
const chatBody = (noteId, message, extra = {}) => ({ message, model: 'deepseek-flash', effort: 'none', target: { kind: 'note', id: noteId }, currentNoteId: noteId, ...extra });
const toolsResponse = calls => Response.json({ choices: [{ message: { content: null, reasoning_content: 'NEVER_EXPOSE_PRIVATE_REASONING', tool_calls: calls.map((call, index) => ({ id: `tool-${index}-${Date.now()}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) } }] });
const textResponse = content => Response.json({ choices: [{ message: { content, reasoning_content: 'NEVER_EXPOSE_PRIVATE_REASONING' } }] });

test('chat and summary report full per-operation usage and the daily endpoint includes every model step', async () => {
  await reset(); await provision(); const { note } = await fixture();
  const before = (await request('/api/ai/usage')).value.totals.totalTokens;
  const raw = { prompt_tokens: 512, completion_tokens: 32, prompt_cache_hit_tokens: 128, prompt_cache_miss_tokens: 384, completion_tokens_details: { reasoning_tokens: 16 } };
  let step = 0;
  globalThis.fetch = async () => {
    const message = step++ === 0 ? { content: null, tool_calls: [{ id: 'usage-list', type: 'function', function: { name: 'list_notes', arguments: '{}' } }] } : { content: '完成' };
    return Response.json({ choices: [{ message }], usage: raw });
  };
  const chat = (await request('/api/ai/chat', 'POST', chatBody(note.id, '看看资料库'))).value;
  assert.equal(chat.usage.requests, 2); assert.equal(chat.usage.totalTokens, 1088); assert.equal(chat.usage.cacheRate, .25); assert.equal(chat.usage.reasoningTokens, 32);
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '摘要' } }], usage: raw });
  const summaries = (await request('/api/ai/summaries/refresh', 'POST', {})).value;
  assert.equal(summaries.usage.requests, 2); assert.equal(summaries.usage.totalTokens, 1088);
  const history = (await request('/api/ai/usage')).value;
  assert.equal(history.totals.totalTokens - before, 2176);
  const operation = history.operations.find(item => item.operationId === chat.usage.operationId);
  assert.equal(operation.kind, 'chat'); assert.equal(operation.estimatedCost, chat.usage.estimatedCost);
  const unchanged = (await request('/api/ai/summaries/refresh', 'POST', {})).value;
  assert.equal(unchanged.usage.requests, 0); assert.equal(unchanged.usage.estimatedCost, 0);
  assert.equal((await request('/api/ai/pricing', 'PATCH', { models: {} })).status, 400);
});


test('startup, saving, reading, preference changes and native key provisioning never trigger automatic summaries', async () => {
  await reset();
  const calls = [];
  globalThis.fetch = async (_url, options) => { calls.push(JSON.parse(options.body)); return textResponse('摘要'); };
  assert.equal((await request('/api/ai/chat', 'POST', chatBody('missing', '补充'))).status, 503);
  assert.equal((await request('/api/ai/session', 'POST', { key: 'sk-' + randomUUID() })).status, 403);
  assert.equal((await provision()).status, 200);
  const { folder, note } = await fixture();
  await request(`/api/notes/${note.id}`, 'PATCH', { title: '重命名', markdown: '变更正文' });
  await request(`/api/folders/${folder.id}`, 'PATCH', { name: '新名称' });
  await request('/api/preferences', 'PATCH', { aiSummaryEffort: 'none' });
  for (let i = 0; i < 3; i++) await request('/api/state');
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(calls.length, 0, 'all ordinary actions must perform zero DeepSeek calls');
  assert.equal((await request(`/api/notes/${note.id}`)).value.summaryStale, true);
  assert.equal((await request('/api/ai/status')).value.configured, true);
});

test('manual summary refresh processes changed body only, preserves old results and coalesces concurrent clicks', async () => {
  await reset(); await provision();
  const { folder, note, noteDir } = await fixture();
  const second = (await request('/api/notes', 'POST', { folderId: folder.id, title: '第二篇' })).value;
  await request(`/api/notes/${second.id}`, 'PATCH', { markdown: '另一篇正文' });
  const calls = [];
  globalThis.fetch = async (_url, options) => { calls.push(JSON.parse(options.body)); return textResponse(`摘要 ${calls.length}`); };
  const first = await request('/api/ai/summaries/refresh', 'POST', {});
  assert.equal(first.status, 200);
  assert.deepEqual(Object.fromEntries(Object.entries(first.value).filter(([key]) => key !== 'usage')), { updatedNotes: 2, updatedFolders: 1, unchangedNotes: 0, errors: [] });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.reasoning_effort === 'low'));
  const stored = JSON.parse(await fs.readFile(path.join(noteDir, '.summary-state.json'), 'utf8'));
  assert.ok(stored.contentHash);
  assert.equal((await request(`/api/notes/${note.id}`)).value.summaryStale, false);
  assert.equal((await request('/api/state')).value.folders[0].summaryStale, false);
  assert.deepEqual(Object.fromEntries(Object.entries((await request('/api/ai/summaries/refresh', 'POST', {})).value).filter(([key]) => key !== 'usage')), { updatedNotes: 0, updatedFolders: 0, unchangedNotes: 2, errors: [] });
  assert.equal(calls.length, 3, 'unchanged refresh must make no requests');
  await request('/api/preferences', 'PATCH', { aiSummaryModel: 'deepseek-v4-pro', aiSummaryEffort: 'none', aiSummaryPrompt: '另一种摘要格式' });
  await request('/api/ai/summaries/refresh', 'POST', {});
  assert.equal(calls.length, 3, 'model, effort and prompt changes alone must not re-summarize');
  await request(`/api/notes/${note.id}`, 'PATCH', { title: '仅标题变化', layout: { margin: 90 } });
  const renamed = (await request('/api/ai/summaries/refresh', 'POST', {})).value;
  assert.equal(renamed.updatedNotes, 0, 'note dirty hash must be body only');
  assert.equal(renamed.updatedFolders, 1, 'folder membership titles are summarized when requested');
  assert.equal(calls.length, 4);
  await fs.writeFile(path.join(noteDir, 'note.md'), '外部 Agent 改了正文');
  assert.equal((await request(`/api/notes/${note.id}`)).value.summaryStale, true);
  assert.equal(calls.length, 4, 'reading direct file edits must not automatically refresh');
  let unlock;
  const gate = new Promise(resolve => { unlock = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  globalThis.fetch = async (_url, options) => { calls.push(JSON.parse(options.body)); entered(); await gate; return textResponse('新的摘要'); };
  const one = request('/api/ai/summaries/refresh', 'POST', {});
  await started;
  const two = request('/api/ai/summaries/refresh', 'POST', {});
  unlock();
  const results = await Promise.all([one, two]);
  assert.deepEqual(results[0].value, results[1].value);
  assert.equal(results[0].value.updatedNotes, 1);
  assert.equal(results[0].value.updatedFolders, 1);
  assert.equal(calls.length, 6, 'concurrent clicks share exactly one note/folder batch');
  const oldSummary = await fs.readFile(path.join(noteDir, 'summary.md'), 'utf8');
  await request(`/api/notes/${note.id}`, 'PATCH', { markdown: '又有更新' });
  globalThis.fetch = async () => Response.json({ error: { message: 'temporary' } }, { status: 500 });
  const failed = (await request('/api/ai/summaries/refresh', 'POST', {})).value;
  assert.equal(failed.updatedNotes, 0);
  assert.equal(failed.errors.length, 2);
  assert.equal(await fs.readFile(path.join(noteDir, 'summary.md'), 'utf8'), oldSummary);
  assert.equal((await request(`/api/notes/${note.id}`)).value.summaryStale, true);
});

test('tool Agent reads on demand, keeps the stable prefix over multiple turns and individually accepts or discards drafts', async () => {
  await reset(); await provision();
  const { folder, note, markdown } = await fixture();
  const calls = [];
  let stage = 0;
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); calls.push(input);
    stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id } }, { name: 'read_summary', args: { kind: 'note', id: note.id } }]);
    if (stage === 2) return toolsResponse([
      { name: 'propose_edit', args: { action: 'insert', noteId: note.id, anchorText: '定位段落。', position: 'after', markdown: '## 新的标题\n\n建议一。' } },
      { name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: '建议二。' } },
      { name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: '建议三。' } }
    ]);
    return textResponse(stage === 3 ? '给出三项可确认的草稿。' : '继续讨论这些草稿。');
  };
  const preview = await request('/api/ai/chat', 'POST', chatBody(note.id, '在目标笔记补充一些想法'));
  assert.equal(preview.status, 200);
  assert.equal(preview.value.changes.length, 3);
  assert.ok(preview.value.changes.every(change => change.changeId));
  assert.ok(preview.value.conversationId);
  assert.equal(preview.value.toolActivity.length, 5);
  assert.equal(calls[0].messages.length, 2, 'initial context contains only system and user metadata');
  assert.doesNotMatch(JSON.stringify(calls[0].messages), /研究秘密|第一篇秘密|这是保密正文/);
  assert.ok(calls[0].tools.some(tool => tool.function.name === 'search_web'));
  assert.ok(calls[0].tools.some(tool => tool.function.name === 'fetch_page'));
  assert.equal(JSON.parse(calls[1].messages.find(item => item.role === 'tool' && item.content.includes('"stale"')).content).stale, true);
  for (let i = 1; i < 3; i++) {
    assert.deepEqual(calls[i].messages.slice(0, calls[i - 1].messages.length), calls[i - 1].messages, 'tool loop prefix must be append-only');
    assert.deepEqual(calls[i].tools, calls[0].tools);
  }
  assert.doesNotMatch(JSON.stringify(calls), /NEVER_EXPOSE_PRIVATE_REASONING/);
  assert.equal((await request(`/api/notes/${note.id}`)).value.markdown, markdown, 'Agent proposal must never write automatically');
  const next = await request('/api/ai/chat', 'POST', chatBody(note.id, '解释一下建议', { conversationId: preview.value.conversationId }));
  assert.equal(next.status, 200);
  assert.equal(next.value.conversationId, preview.value.conversationId);
  assert.deepEqual(calls[3].messages.slice(0, calls[2].messages.length), calls[2].messages, 'next user turn keeps all previous messages unchanged');
  assert.equal(calls[3].messages.at(-2).role, 'assistant');
  assert.equal(calls[3].messages.at(-1).role, 'user');
  const firstChange = preview.value.changes[0];
  const applied = await request('/api/ai/apply', 'POST', { proposalId: preview.value.proposalId, changeId: firstChange.changeId });
  assert.equal(applied.status, 200);
  assert.equal(applied.value.applied[0].changeId, firstChange.changeId);
  assert.equal(applied.value.remainingChanges.length, 2);
  assert.match((await request(`/api/notes/${note.id}`)).value.markdown, /定位段落。\n\n## 新的标题/);
  const secondApplied = await request('/api/ai/apply', 'POST', { proposalId: preview.value.proposalId, changeId: preview.value.changes[1].changeId });
  assert.equal(secondApplied.status, 200, 'accepting one item must rebase sibling draft on the same note');
  assert.match((await request(`/api/notes/${note.id}`)).value.markdown, /建议二/);
  const discarded = await request('/api/ai/discard', 'POST', { proposalId: preview.value.proposalId, changeId: preview.value.changes[2].changeId });
  assert.equal(discarded.status, 200);
  assert.equal(discarded.value.remainingChanges.length, 0);
  assert.doesNotMatch((await request(`/api/notes/${note.id}`)).value.markdown, /建议三/);
  assert.equal((await request('/api/ai/apply', 'POST', { proposalId: preview.value.proposalId })).status, 404);
  assert.equal(calls.length, 4, 'accept/discard must not invoke summaries or Agent');
  assert.equal((await fs.readdir(path.join(dataDir, 'folders', folder.id, 'notes', note.id))).includes('summary.md'), false);
});

test('Agent must read first, handles local search, scopes edits and refuses stale or incompletely read replacements', async () => {
  await reset(); await provision();
  const { folder, note } = await fixture('正文内容。\n'.repeat(3000));
  const other = await fixture('目标之外的独特线索');
  const calls = [];
  let stage = 0;
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body)); stage++;
    if (stage === 1) return toolsResponse([
      { name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: '未经读取的改动' } },
      { name: 'search_notes', args: { query: '独特线索' } },
      { name: 'list_notes', args: { folderId: folder.id, limit: 1 } },
      { name: 'read_note', args: { noteId: note.id, limit: 100 } },
      { name: 'read_note', args: { noteId: other.note.id } }
    ]);
    if (stage === 2) return toolsResponse([
      { name: 'propose_edit', args: { action: 'replace', noteId: note.id, markdown: '不完整整篇替换' } },
      { name: 'propose_edit', args: { action: 'append', noteId: other.note.id, markdown: '越界修改' } }
    ]);
    return textResponse('需要完整读取目标笔记。');
  };
  const result = await request('/api/ai/chat', 'POST', chatBody(note.id, '分析并改写'));
  assert.equal(result.status, 200);
  assert.equal(result.value.changes.length, 0);
  assert.equal(result.value.toolActivity.filter(item => item.status === 'error').length, 3);
  const toolResults = calls.flatMap(call => call.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content)));
  assert.ok(toolResults.some(item => item.notes?.some(found => found.id === other.note.id)));
  assert.ok(toolResults.some(item => item.error?.includes('先调用 read_note')));
  assert.ok(toolResults.some(item => item.error?.includes('分页读完')));
  assert.ok(toolResults.some(item => item.error?.includes('超出指定目标')));

  // A read snapshot cannot silently overwrite an intervening application edit.
  stage = 0;
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: other.note.id } }]);
    if (stage === 2) {
      await request(`/api/notes/${other.note.id}`, 'PATCH', { markdown: '用户已经改过正文' });
      return toolsResponse([{ name: 'propose_edit', args: { action: 'append', noteId: other.note.id, markdown: '旧上下文草稿' } }]);
    }
    assert.ok(input.messages.some(item => item.role === 'tool' && JSON.parse(item.content).error?.includes('正文已变化')));
    return textResponse('正文已变化，需要重读。');
  };
  const stale = await request('/api/ai/chat', 'POST', chatBody(other.note.id, '补充'));
  assert.equal(stale.value.changes.length, 0);
  assert.equal((await request(`/api/notes/${other.note.id}`)).value.markdown, '用户已经改过正文');
});

test('multi-note proposals are atomic on conflicts; target switching requires a fresh read; failed loops are not retained', async () => {
  await reset(); await provision();
  const first = await fixture('第一篇正文');
  const second = await fixture('第二篇正文');
  let stage = 0;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); calls.push(input); stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: first.note.id } }, { name: 'read_note', args: { noteId: second.note.id } }]);
    if (stage === 2) return toolsResponse([{ name: 'propose_edit', args: { action: 'append', noteId: first.note.id, markdown: '第一篇补充' } }, { name: 'propose_edit', args: { action: 'append', noteId: second.note.id, markdown: '第二篇补充' } }]);
    if (stage === 4) return toolsResponse([{ name: 'propose_edit', args: { action: 'append', noteId: second.note.id, markdown: '旧轮缓存的追加' } }]);
    return textResponse('已给出草稿。');
  };
  const preview = (await request('/api/ai/chat', 'POST', chatBody(first.note.id, '修改两篇', { target: { kind: 'auto' } }))).value;
  await request(`/api/notes/${second.note.id}`, 'PATCH', { markdown: '用户修改第二篇' });
  const conflict = await request('/api/ai/apply', 'POST', { proposalId: preview.proposalId });
  assert.equal(conflict.status, 409);
  assert.equal((await request(`/api/notes/${first.note.id}`)).value.markdown, '第一篇正文', 'a later conflict must prevent earlier writes');
  const switched = await request('/api/ai/chat', 'POST', chatBody(second.note.id, '继续补充', { conversationId: preview.conversationId }));
  assert.equal(switched.value.changes.length, 0, 'changing target requires this-turn reads');
  assert.ok(calls.at(-1).messages.some(item => item.role === 'tool' && JSON.parse(item.content).error?.includes('本轮要编辑')));
  const previousPrefix = calls.at(-1).messages;
  globalThis.fetch = async () => Response.json({ error: { message: 'temporary' } }, { status: 500 });
  assert.equal((await request('/api/ai/chat', 'POST', chatBody(second.note.id, '必然失败的消息', { conversationId: preview.conversationId }))).status, 502);
  globalThis.fetch = async (_url, options) => {
    const messages = JSON.parse(options.body).messages;
    assert.doesNotMatch(JSON.stringify(messages), /必然失败的消息/);
    assert.deepEqual(messages.slice(0, previousPrefix.length), previousPrefix);
    return textResponse('恢复正常');
  };
  assert.equal((await request('/api/ai/chat', 'POST', chatBody(second.note.id, '重试', { conversationId: preview.conversationId }))).status, 200);
  assert.equal((await request('/api/ai/discard', 'POST', { proposalId: preview.proposalId })).status, 200);
});

test('thinking Agent preserves provider-required internal reasoning across turns without exposing it, and reports cache usage', async () => {
  await reset(); await provision();
  const { note } = await fixture('少量正文');
  let stage = 0;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); calls.push(input); stage++;
    assert.deepEqual(input.thinking, { type: 'enabled' });
    assert.equal(input.reasoning_effort, 'high');
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id } }]);
    return Response.json({ choices: [{ message: { content: '简洁回答', reasoning_content: 'NEVER_EXPOSE_FINAL_REASONING' } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20 } });
  };
  const first = (await request('/api/ai/chat', 'POST', chatBody(note.id, '读取这篇', { effort: 'high' }))).value;
  assert.doesNotMatch(JSON.stringify(first), /NEVER_EXPOSE/);
  assert.equal(calls[1].messages.find(item => item.role === 'assistant').reasoning_content, 'NEVER_EXPOSE_PRIVATE_REASONING');
  assert.deepEqual(Object.fromEntries(['promptTokens', 'completionTokens', 'cacheHitTokens', 'cacheMissTokens'].map(key => [key, first.usage[key]])), { promptTokens: 100, completionTokens: 20, cacheHitTokens: 80, cacheMissTokens: 20 });
  assert.equal(first.usage.totalTokens, 120); assert.equal(first.usage.cacheRate, .8); assert.ok(first.usage.estimatedCost > 0);
  const second = (await request('/api/ai/chat', 'POST', chatBody(note.id, '继续讨论', { effort: 'high', conversationId: first.conversationId }))).value;
  assert.doesNotMatch(JSON.stringify(second), /NEVER_EXPOSE/);
  const history = calls[2].messages.filter(item => item.role === 'assistant');
  assert.equal(history[0].reasoning_content, 'NEVER_EXPOSE_PRIVATE_REASONING');
  assert.equal(history[1].reasoning_content, 'NEVER_EXPOSE_FINAL_REASONING');
  assert.deepEqual(calls[2].messages.slice(0, calls[1].messages.length), calls[1].messages, 'internal thinking must keep the provider cache prefix intact');
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body);
    assert.deepEqual(input.thinking, { type: 'disabled' });
    assert.equal('reasoning_effort' in input, false, 'none uses the explicit thinking toggle, not an unsupported OpenAI effort value');
    return textResponse('关闭思考也能对话');
  };
  assert.equal((await request('/api/ai/chat', 'POST', chatBody(note.id, '直接回答', { conversationId: first.conversationId }))).status, 200);
});

test('create and replace-selection remain reviewable; protected URLs are rejected by the Agent webpage reader', async () => {
  await reset(); await provision();
  const { note, folder } = await fixture('前段。\n\n要改写的段落。\n\n结尾。');
  let stage = 0;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body)); stage++;
    if (stage === 1) return toolsResponse([
      { name: 'read_note', args: { noteId: note.id } },
      { name: 'fetch_page', args: { url: 'http://127.0.0.1/private' } },
      { name: 'fetch_page', args: { url: 'http://localhost/private' } }
    ]);
    if (stage === 2) return toolsResponse([
      { name: 'propose_edit', args: { action: 'replace_selection', noteId: note.id, markdown: '新的 $& 正文。' } },
      { name: 'propose_edit', args: { action: 'create', folderId: folder.id, title: '新建思路', markdown: '# 新文档\n\n独立内容。' } }
    ]);
    return textResponse('两项草稿已就绪，私有地址不支持读取。');
  };
  const preview = (await request('/api/ai/chat', 'POST', chatBody(note.id, '改写圈选并新建相关文档', { target: { kind: 'folder', id: folder.id }, selectedText: '要改写的段落。' }))).value;
  assert.equal(preview.changes.length, 2);
  assert.equal((await request('/api/state')).value.notes.length, 1, 'proposing a new document must not create it');
  assert.equal(preview.toolActivity.filter(item => item.status === 'error').length, 2);
  assert.ok(calls.at(-1).messages.some(item => item.role === 'tool' && JSON.parse(item.content).error?.includes('Private URLs')));
  const applied = await request('/api/ai/apply', 'POST', { proposalId: preview.proposalId });
  assert.equal(applied.status, 200);
  assert.equal(applied.value.applied.length, 2);
  assert.equal((await request(`/api/notes/${note.id}`)).value.markdown, '前段。\n\n新的 $& 正文。\n\n结尾。', 'replacement strings must be treated literally');
  const created = applied.value.applied.find(item => item.action === 'create');
  assert.equal((await request(`/api/notes/${created.noteId}`)).value.title, '新建思路');
  assert.equal((await request(`/api/notes/${created.noteId}`)).value.summaryStale, true);
  assert.equal(calls.length, 3, 'confirming drafts must not invoke automatic summaries');
});

test('a manual summary snapshot is not committed when content changes during its request', async () => {
  await reset(); await provision();
  const { note, noteDir } = await fixture('原本正文');
  globalThis.fetch = async () => {
    await request(`/api/notes/${note.id}`, 'PATCH', { markdown: '生成期间用户又修改了' });
    return textResponse('过时摘要');
  };
  const refreshed = (await request('/api/ai/summaries/refresh', 'POST', {})).value;
  assert.equal(refreshed.updatedNotes, 0);
  assert.equal(refreshed.updatedFolders, 0);
  assert.ok(refreshed.errors.some(item => item.error.includes('生成期间正文已变化')));
  assert.equal(await fs.readFile(path.join(noteDir, 'summary.md'), 'utf8').catch(() => null), null);
  assert.equal((await request(`/api/notes/${note.id}`)).value.summaryStale, true);
});

test('verified legacy summaries migrate on manual refresh with zero model requests', async () => {
  await reset(); await provision();
  const { note, folder, markdown, noteDir } = await fixture();
  const preferences = (await request('/api/state')).value.preferences;
  const hash = value => createHash('sha256').update(value).digest('hex');
  const legacyHash = (kind, input) => hash(JSON.stringify([kind, input, preferences.aiSummaryModel, preferences.aiSummaryEffort, preferences.aiSummaryPrompt]));
  const noteText = '已有正文摘要';
  await fs.writeFile(path.join(noteDir, 'summary.md'), `${noteText}\n`);
  await fs.writeFile(path.join(noteDir, '.summary-state.json'), JSON.stringify({ sourceHash: legacyHash('note', `${folder.name}\n${note.title}\n${markdown}`), model: preferences.aiSummaryModel, effort: preferences.aiSummaryEffort }));
  const folderDir = path.join(dataDir, 'folders', folder.id);
  const items = [{ id: note.id, title: note.title, summary: noteText }];
  await fs.writeFile(path.join(folderDir, 'summary.md'), '已有文件夹摘要\n');
  await fs.writeFile(path.join(folderDir, '.summary-state.json'), JSON.stringify({ sourceHash: legacyHash('folder', `${folder.name}\n${JSON.stringify(items)}`) }));
  let calls = 0;
  globalThis.fetch = async () => { calls++; return textResponse('不应该请求'); };
  const refreshed = await request('/api/ai/summaries/refresh', 'POST', {});
  assert.deepEqual(Object.fromEntries(Object.entries(refreshed.value).filter(([key]) => key !== 'usage')), { updatedNotes: 0, updatedFolders: 0, unchangedNotes: 1, errors: [] });
  assert.equal(calls, 0);
  assert.equal((await request(`/api/notes/${note.id}`)).value.summaryStale, false);
  assert.equal((await request('/api/state')).value.folders[0].summaryStale, false);
  assert.equal(JSON.parse(await fs.readFile(path.join(noteDir, '.summary-state.json'), 'utf8')).contentHash, hash(markdown));
});

test('multi-turn draft revisions replace the explicit item only and preserve independently accepted siblings', async () => {
  await reset(); await provision();
  const { note, markdown } = await fixture();
  let stage = 0;
  globalThis.fetch = async () => {
    stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id } }]);
    if (stage === 2) return toolsResponse([
      { name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: 'OLD_DRAFT_A' } },
      { name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: 'KEEP_DRAFT_B' } }
    ]);
    return textResponse('两项草稿。');
  };
  const original = (await request('/api/ai/chat', 'POST', chatBody(note.id, '写两项草稿'))).value;
  const [oldA, oldB] = original.changes;
  stage = 0;
  globalThis.fetch = async () => {
    stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id } }]);
    if (stage === 2) return toolsResponse([{ name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: 'FAILED_REVISION', replacesChangeId: oldA.changeId } }]);
    return Response.json({ error: { message: 'failed after drafting' } }, { status: 500 });
  };
  assert.equal((await request('/api/ai/chat', 'POST', chatBody(note.id, '修改A并让模型请求失败', { conversationId: original.conversationId }))).status, 502);
  // The old A can still be explicitly referenced after a failed loop; it was never retired.
  stage = 0;
  globalThis.fetch = async () => {
    stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id } }]);
    if (stage === 2) return toolsResponse([{ name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: 'NEW_DRAFT_A', replacesChangeId: oldA.changeId } }]);
    return textResponse('A已修订为新草稿，B保留。');
  };
  const revised = await request('/api/ai/chat', 'POST', chatBody(note.id, '只修订A', { conversationId: original.conversationId }));
  assert.equal(revised.status, 200);
  assert.equal(revised.value.changes[0].replacesChangeId, oldA.changeId);
  assert.equal((await request(`/api/notes/${note.id}`)).value.markdown, markdown, 'revision is still only a preview');
  assert.equal((await request('/api/ai/apply', 'POST', { proposalId: original.proposalId, changeId: oldA.changeId })).status, 404, 'completed revision retires old A');
  assert.equal((await request('/api/ai/apply', 'POST', { proposalId: original.proposalId, changeId: oldB.changeId })).status, 200, 'unrelated old B remains independently acceptable');
  assert.equal((await request('/api/ai/apply', 'POST', { proposalId: revised.value.proposalId, changeId: revised.value.changes[0].changeId })).status, 200, 'same-conversation append drafts rebase across different proposals');
  const written = (await request(`/api/notes/${note.id}`)).value.markdown;
  assert.match(written, /KEEP_DRAFT_B/);
  assert.match(written, /NEW_DRAFT_A/);
  assert.doesNotMatch(written, /OLD_DRAFT_A|FAILED_REVISION/);
});

test('authenticated read versions reuse prior content without tokens, preserve partial-read limits and detect file edits', async () => {
  await reset(); await provision();
  const markdown = '长正文。'.repeat(3000);
  const { note } = await fixture(markdown);
  let stage = 0;
  let knownHash;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); calls.push(input); stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id, limit: 100 } }]);
    const read = JSON.parse(input.messages.at(-1).content);
    knownHash = read.contentHash;
    return textResponse('已阅读开头。');
  };
  const first = (await request('/api/ai/chat', 'POST', chatBody(note.id, '先读开头'))).value;
  stage = 0;
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); calls.push(input); stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id, knownContentHash: knownHash } }]);
    if (stage === 2) {
      const read = JSON.parse(input.messages.at(-1).content);
      assert.equal(read.unchanged, true);
      assert.equal('markdown' in read, false, 'known versions must not resend their body');
      assert.deepEqual(read.readRanges, [[0, 100]]);
      return toolsResponse([{ name: 'propose_edit', args: { action: 'replace', noteId: note.id, markdown: '不完整替换' } }, { name: 'propose_edit', args: { action: 'append', noteId: note.id, markdown: '合法补充' } }]);
    }
    return textResponse('仅追加草稿，整篇替换需要先读完。');
  };
  const cached = (await request('/api/ai/chat', 'POST', chatBody(note.id, '继续改写', { conversationId: first.conversationId }))).value;
  assert.equal(cached.changes.length, 1);
  assert.equal(cached.changes[0].action, 'append');
  assert.equal(cached.toolActivity.find(item => item.name === 'propose_edit').status, 'error');
  await request(`/api/notes/${note.id}`, 'PATCH', { markdown: '外部新正文' });
  stage = 0;
  globalThis.fetch = async (_url, options) => {
    const input = JSON.parse(options.body); calls.push(input); stage++;
    if (stage === 1) return toolsResponse([{ name: 'read_note', args: { noteId: note.id, knownContentHash: knownHash } }]);
    const read = JSON.parse(input.messages.at(-1).content);
    assert.equal(read.markdown, '外部新正文');
    assert.equal(read.unchanged, undefined);
    assert.notEqual(read.contentHash, knownHash);
    return textResponse('发现新正文，已重新读取。');
  };
  assert.equal((await request('/api/ai/chat', 'POST', chatBody(note.id, '版本核对', { conversationId: first.conversationId }))).status, 200);
});
