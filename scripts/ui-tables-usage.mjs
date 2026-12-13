// Isolated browser QA: in-memory notes and fake DeepSeek usage, no user's files or API key.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chinaDay } from '../ai-usage.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(import.meta.dirname, '..');
const server = createServer(async (req, res) => {
  try { const file = path.join(root, 'public', req.url === '/' ? 'index.html' : req.url); const data = await readFile(file); res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); res.end(data); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.TEST_BROWSER || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
const folderId = '11111111-1111-1111-1111-111111111111', noteId = '22222222-2222-2222-2222-222222222222', otherId = '33333333-3333-3333-3333-333333333333';
const tableSource = '| 用途 | 占比 | 说明 |\n|---|---|---|\n| 阅读 | 60% | 重读上一章 |\n| 练习 | 30% | 做一页摘录 |\n| 复盘 | 10% | 记下三个问题 |';
const original = `## 每个计划，都值得认真记录\n\n这里是表格之前的正文。\n${tableSource}\n\n这里是表格之后的正文。\n`;
let notes = [{ id: noteId, folderId, title: '每个计划，都值得认真记录', markdown: original, updatedAt: new Date().toISOString() }, { id: otherId, folderId, title: '另一篇笔记', markdown: '另一篇正文。', updatedAt: '2025-01-01T00:00:00Z' }];
const folders = [{ id: folderId, name: '灵感与计划' }], patches = [], deleted = [], errors = [];
const today = chinaDay(new Date()), earlier = chinaDay(Date.now() - 86400_000);
const zero = { requests: 0, totalTokens: 0, promptTokens: 0, completionTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, reasoningTokens: 0, cacheRate: null, estimatedCost: 0, currency: 'CNY', unreportedRequests: 0 };
const callUsage = { ...zero, requests: 2, promptTokens: 1500, completionTokens: 500, totalTokens: 2000, cacheHitTokens: 1200, cacheMissTokens: 300, reasoningTokens: 200, cacheRate: .8, estimatedCost: .002324 };
let todayUsage = { ...zero }, operations = [];
const prices = { version: '2026-10-06', source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing', models: { 'deepseek-flash': { hit: .04, miss: 2, output: 8 }, 'deepseek-v4-pro': { hit: .3, miss: 9, output: 27 } }, holidays: [['2026-10-01', '2026-10-07']] };
function usage(date) {
  const days = [{ day: today, ...todayUsage, chat: todayUsage, summary: zero }, { day: earlier, ...callUsage, chat: zero, summary: callUsage }];
  return { today: days[0], days, totals: { ...todayUsage, totalTokens: todayUsage.totalTokens + 2000, estimatedCost: todayUsage.estimatedCost + callUsage.estimatedCost }, recent: todayUsage, pricing: prices, operations: date === earlier ? [{ ...callUsage, day: earlier, kind: 'summary', timestamp: new Date(Date.now() - 86400_000).toISOString(), models: ['deepseek-flash'] }] : operations };
}
page.on('pageerror', error => errors.push(error.message));
await page.addInitScript(() => { window.savedExports = []; window.webkit = { messageHandlers: { native: { postMessage: async message => { window.savedExports.push(message); return { success: true }; } } } }; });
await page.route('**/api/**', async route => {
  const req = route.request(), url = new URL(req.url()), pathname = url.pathname, body = req.postDataJSON(); let value = {};
  if (pathname === '/api/state') value = { folders, notes, preferences: { theme: 'cream', font: 'serif', aiDefaultModel: 'deepseek-flash', aiDefaultEffort: 'low' } };
  else if (pathname === '/api/ai/status') value = { configured: true };
  else if (pathname === '/api/ai/usage') value = usage(url.searchParams.get('date'));
  else if (pathname === '/api/ai/pricing') { Object.assign(prices, body); value = prices; }
  else if (pathname === '/api/ai/chat') { todayUsage = { ...callUsage }; operations = [{ ...callUsage, day: today, kind: 'chat', timestamp: new Date().toISOString(), models: ['deepseek-flash'] }]; value = { reply: '灵感已经记录。', usage: callUsage, conversationId: 'test-conversation' }; }
  else if (pathname === '/api/ai/summaries/refresh') value = { updatedNotes: 1, updatedFolders: 1, unchangedNotes: 0, errors: [], usage: callUsage };
  else if (pathname.startsWith('/api/notes/')) {
    const id = pathname.split('/')[3], note = notes.find(note => note.id === id); assert.ok(note);
    if (req.method() === 'DELETE') { deleted.push(id); notes = notes.filter(note => note.id !== id); value = { ok: true }; }
    else { if (req.method() === 'PATCH') { patches.push(body); Object.assign(note, body); } value = note; }
  }
  await route.fulfill({ contentType: 'application/json', body: JSON.stringify(value) });
});
async function check(name, task) { await task(); console.log('PASS', name); }
async function flush() { await page.waitForTimeout(800); }
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.locator('#editor .note-table').waitFor();
  await check('existing Markdown is a styled editable table without rewriting the note on open', async () => {
    assert.equal(await page.locator('#editor th').count(), 3); assert.equal(await page.locator('#editor td').count(), 9);
    assert.equal(await page.locator('#editor th').first().textContent(), '用途'); await flush(); assert.equal(patches.length, 0);
    assert.equal(await page.locator('[data-action=insert-table]').count(), 1); assert.equal(await page.locator('.selection-toolbar [data-table]').count(), 1);
  });
  await check('table/source toggles survive save and reload and preserve adjacent prose', async () => {
    await page.locator('#editor th').first().click(); await page.locator('[data-table-action=toggle]').click(); await flush();
    assert.equal(await page.locator('.table-source').textContent(), tableSource); assert.ok(notes[0].markdown.includes(':::table-source'));
    await page.reload(); await page.locator('.table-source').waitFor(); await page.locator('.table-source').click(); await page.locator('[data-table-action=toggle]').click(); await page.locator('#editor th').first().waitFor(); await flush();
    assert.ok(notes[0].markdown.includes('之前的正文')); assert.ok(notes[0].markdown.includes('之后的正文')); assert.ok(!notes[0].markdown.includes(':::table-source'));
  });
  await check('cell edits, escaped pipes, Tab row creation, column creation and Undo work', async () => {
    await page.locator('#editor td').first().fill('修改 | 管理'); await flush(); assert.ok(notes[0].markdown.includes('修改 \\| 管理'));
    await page.reload(); await page.locator('#editor td').first().waitFor(); assert.equal(await page.locator('#editor td').first().textContent(), '修改 | 管理');
    await page.locator('#editor td').last().click(); await page.keyboard.press('Tab'); assert.equal(await page.locator('#editor td').count(), 12);
    await page.locator('#editor td').first().click(); await page.locator('[data-table-action=column]').click(); assert.equal(await page.locator('#editor th').count(), 4);
    await page.locator('#editor').press('Meta+z'); assert.equal(await page.locator('#editor th').count(), 3);
  });
  await check('whole-table deletion is explicit and Undo restores table and surrounding prose', async () => {
    await page.locator('#editor td').first().click(); await page.getByRole('button', { name: '删除表格', exact: true }).click(); assert.equal(await page.locator('#editor table').count(), 0);
    await page.locator('#editor').press('Meta+z'); assert.equal(await page.locator('#editor table').count(), 1); assert.ok((await page.locator('#editor').textContent()).includes('之后的正文'));
  });
  await check('insert menu and Markdown paste create real table components', async () => {
    await page.locator('#editor>p').last().click(); await page.locator('[data-action=insert-table]').click(); await page.locator('[name=columns]').fill('2'); await page.locator('[name=rows]').fill('2'); await page.getByRole('button', { name: '插入表格', exact: true }).last().click(); assert.equal(await page.locator('#editor table').count(), 2);
    await page.locator('#editor>p').last().click(); await page.evaluate(source => { const event = new Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => source } }); document.querySelector('#editor').dispatchEvent(event); }, tableSource); assert.equal(await page.locator('#editor table').count(), 3);
    assert.equal(await page.locator('#editor table').last().locator('td').count(), 9); assert.equal(await page.locator('#editor table').last().locator('td').last().textContent(), '记下三个问题');
    await flush(); await mkdir(path.join(root, 'dist/qa'), { recursive: true }); await page.screenshot({ path: path.join(root, 'dist/qa/tables-and-usage.png'), fullPage: true });
  });
  await check('HTML/PDF export retains tables and strips editing state; Markdown stays readable', async () => {
    await page.locator('[data-action=export-menu]').click(); await page.locator('[data-menu-id=html]').click(); await page.waitForFunction(() => window.savedExports.some(item => item.name?.endsWith('.html')));
    const html = await page.evaluate(() => atob(window.savedExports.find(item => item.name?.endsWith('.html')).base64));
    assert.ok(html.includes('<table>')); assert.ok(!html.includes('contenteditable')); assert.ok(!html.includes('data-canonical')); assert.ok(html.includes('.note-table th')); assert.ok(notes[0].markdown.includes('| 修改 \\| 管理 |'));
  });
  await check('AI reply shows input/output/cost and live card updates', async () => {
    await page.locator('.sidebar-ai-button').click(); await page.locator('.ai-composer textarea').fill('给我一个简短想法'); await page.locator('.ai-composer [type=submit]').click(); await page.locator('.ai-message.assistant .ai-call-usage').waitFor();
    assert.match(await page.locator('.ai-call-usage').textContent(), /2,000 Token/); assert.match(await page.locator('.ai-call-usage').textContent(), /输入 1,500 · 输出 500/);
    await page.waitForFunction(() => document.querySelector('#ai-usage-card').textContent.includes('2,000')); assert.ok((await page.locator('#ai-usage-card').textContent()).includes('80.0%'));
  });
  await check('daily history exposes historical summary totals and stays correct during polling', async () => {
    await page.locator('#ai-usage-card').click(); await page.locator('.usage-dialog').waitFor(); await page.locator(`[data-usage-day="${earlier}"]`).click(); await page.waitForFunction(() => document.querySelector('.usage-operations').textContent.includes('更新摘要'));
    assert.ok((await page.locator('.usage-detail').textContent()).includes('缓存命中 1,200')); await page.waitForTimeout(2300); assert.ok((await page.locator('.usage-operations').textContent()).includes('更新摘要'));
    await mkdir(path.join(root, 'dist/qa'), { recursive: true }); await page.screenshot({ path: path.join(root, 'dist/qa/usage-history.png'), fullPage: true });
    await page.locator('[data-usage-prices]').click(); await page.locator('[name="deepseek-flash.output"]').fill('10'); await page.getByRole('button', { name: '保存单价', exact: true }).click(); await page.locator('.usage-content').waitFor(); assert.equal(prices.models['deepseek-flash'].output, 10); await page.locator('[data-usage-close]').click();
  });
  await check('manual summary shows batch usage and note-pane delete cancels or deletes only the selected note', async () => {
    await page.locator('[data-action=summary-refresh]').click(); await page.waitForFunction(() => document.querySelector('.ai-summary-feedback')?.textContent.includes('2,000 Token'));
    await page.locator('[data-ai-close]').click(); await page.locator('[data-action=delete-note]').click(); await page.getByRole('button', { name: '取消', exact: true }).click(); assert.deepEqual(deleted, []);
    await page.locator('[data-action=delete-note]').click(); await page.getByRole('button', { name: '确认删除', exact: true }).click(); await page.waitForFunction(() => document.querySelector('#note-title').value === '另一篇笔记'); assert.deepEqual(deleted, [noteId]); assert.equal(notes.length, 1);
  });
  assert.deepEqual(errors, []);
  console.log('Tables, usage, history and deletion UI checks completed; isolated data only.');
} catch (error) { await mkdir(path.join(root, 'dist/qa'), { recursive: true }); await page.screenshot({ path: path.join(root, 'dist/qa/table-usage-failure.png'), fullPage: true }); console.error(error); process.exitCode = 1; }
finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
