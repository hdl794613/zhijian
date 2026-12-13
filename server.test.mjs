import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { once } from 'node:events';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'notes-server-test-'));
process.env.DATA_DIR = dataDir;
const { createAppServer } = await import('./server.mjs');

test('folders, notes, assets and preferences persist in readable files', async () => {
  const server = createAppServer();
  const request = async (route, method = 'GET', body, raw = false) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.url = route;
    req.method = method;
    req.headers = { host: '127.0.0.1:4173', ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
    const chunks = [];
    const res = new Writable({ write(chunk, _encoding, callback) { chunks.push(chunk); callback(); } });
    res.writeHead = (status, headers) => { res.statusCode = status; res.headers = headers; return res; };
    server.emit('request', req, res);
    await once(res, 'finish');
    const buffer = Buffer.concat(chunks);
    return { status: res.statusCode, headers: res.headers, value: raw ? buffer : JSON.parse(buffer.toString('utf8')) };
  };

  try {
    const folder = (await request('/api/folders', 'POST', { name: 'Ideas' })).value;
    assert.equal(folder.name, 'Ideas');
    const note = (await request('/api/notes', 'POST', { folderId: folder.id, title: 'First note' })).value;
    assert.equal(note.markdown, '');
    const defaultLayout = { margin: 76, lineHeight: 1.9, fontSize: 15, paragraphSpacing: 1.1 };
    assert.deepEqual(note.layout, defaultLayout);

    const markdown = '# Hello\n\nA [link](https://example.com).';
    const updated = (await request(`/api/notes/${note.id}`, 'PATCH', { markdown })).value;
    assert.equal(updated.markdown, markdown);
    const diskPath = path.join(dataDir, 'folders', folder.id, 'notes', note.id, 'note.md');
    assert.equal(await fs.readFile(diskPath, 'utf8'), markdown);

    const customLayout = { margin: 104, lineHeight: 2.2, fontSize: 18, paragraphSpacing: 1.5 };
    const layoutChange = (await request(`/api/notes/${note.id}`, 'PATCH', { layout: customLayout })).value;
    assert.deepEqual(layoutChange.layout, customLayout);
    assert.equal(layoutChange.markdown, markdown);
    assert.equal(await fs.readFile(diskPath, 'utf8'), markdown);
    assert.deepEqual((await request(`/api/notes/${note.id}`)).value.layout, customLayout);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(path.dirname(diskPath), 'meta.json'), 'utf8')).layout, customLayout);

    const partialLayout = (await request(`/api/notes/${note.id}`, 'PATCH', { layout: { margin: 40 } })).value;
    assert.deepEqual(partialLayout.layout, { ...customLayout, margin: 40 });
    for (const invalid of [null, [], { margin: 39 }, { margin: 120.5 }, { lineHeight: 2.61 },
      { fontSize: 12 }, { fontSize: 16.5 }, { paragraphSpacing: 0.49 },
      { margin: '76' }, { lineHeight: null }, { surprise: 1 }]) {
      assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', { layout: invalid })).status, 400);
    }
    assert.deepEqual((await request(`/api/notes/${note.id}`)).value.layout, { ...customLayout, margin: 40 });
    assert.equal((await request('/api/notes', 'POST', { folderId: folder.id, layout: { margin: 121 } })).status, 400);
    const createdWithLayout = (await request('/api/notes', 'POST',
      { folderId: folder.id, title: 'Custom page', layout: { fontSize: 20 } })).value;
    assert.deepEqual(createdWithLayout.layout, { ...defaultLayout, fontSize: 20 });
    assert.equal((await request(`/api/notes/${createdWithLayout.id}`, 'DELETE')).status, 200);

    const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==';
    const asset = (await request(`/api/notes/${note.id}/assets`, 'POST', { name: 'pixel.png', dataUrl: pixel })).value;
    assert.match(asset.relativePath, /^assets\/[a-f0-9-]+\.png$/);
    assert.equal((await request(asset.url, 'GET', undefined, true)).headers['Content-Type'], 'image/png');

    const sizedImageMarkdown = `![pixel](${asset.relativePath}){width=60%}\n`;
    assert.equal((await request(`/api/notes/${note.id}`, 'PATCH', { markdown: sizedImageMarkdown })).value.markdown, sizedImageMarkdown);
    assert.equal(await fs.readFile(diskPath, 'utf8'), sizedImageMarkdown);
    assert.equal((await request(`/api/notes/${note.id}`)).value.markdown, sizedImageMarkdown);
    assert.equal((await request('/api/state')).value.notes.find(item => item.id === note.id).excerpt, '');
    await request(`/api/notes/${note.id}`, 'PATCH', { markdown });

    const second = (await request('/api/folders', 'POST', { name: 'Archive' })).value;
    const moved = (await request(`/api/notes/${note.id}`, 'PATCH', { folderId: second.id })).value;
    assert.equal(moved.folderId, second.id);
    assert.deepEqual(moved.layout, { ...customLayout, margin: 40 });
    assert.equal(await fs.readFile(path.join(dataDir, 'folders', second.id, 'notes', note.id, 'note.md'), 'utf8'), markdown);
    assert.equal((await request(asset.url, 'GET', undefined, true)).status, 200);
    assert.deepEqual((await request(`/api/notes/${note.id}`)).value.layout, { ...customLayout, margin: 40 });

    // Existing notes without layout metadata should receive sensible defaults.
    const movedMetaPath = path.join(dataDir, 'folders', second.id, 'notes', note.id, 'meta.json');
    const legacyMeta = JSON.parse(await fs.readFile(movedMetaPath, 'utf8'));
    delete legacyMeta.layout;
    await fs.writeFile(movedMetaPath, JSON.stringify(legacyMeta));
    assert.deepEqual((await request(`/api/notes/${note.id}`)).value.layout, defaultLayout);
    assert.deepEqual((await request(`/api/notes/${note.id}`, 'PATCH',
      { layout: { lineHeight: 1.5 } })).value.layout, { ...defaultLayout, lineHeight: 1.5 });

    const preferences = (await request('/api/preferences', 'PATCH', { theme: 'dark', font: 'serif' })).value;
    assert.equal(preferences.theme, 'dark');
    assert.equal(preferences.font, 'serif');
    assert.equal(preferences.aiSummaryEffort, 'low');
    assert.equal('paper' in preferences, false);
    const state = (await request('/api/state')).value;
    assert.deepEqual(state.preferences, preferences);
    assert.equal(state.notes[0].id, note.id);
    assert.equal(state.notes[0].excerpt, 'Hello A link.');

    const agentMarkdown = '# Agent edit\n\nWritten directly to note.md.';
    await fs.writeFile(path.join(dataDir, 'folders', second.id, 'notes', note.id, 'note.md'), agentMarkdown);
    assert.equal((await request(`/api/notes/${note.id}`)).value.markdown, agentMarkdown);
    assert.equal((await request('/api/state')).value.notes[0].excerpt, 'Agent edit Written directly to note.md.');

    assert.equal((await request('/api/link-preview?url=http%3A%2F%2F127.0.0.1%2F')).status, 400);
    assert.equal((await request('/api/notes/not-an-id')).status, 404);

    const hostile = Readable.from([]);
    hostile.url = '/api/state'; hostile.method = 'GET'; hostile.headers = { host: 'notes.attacker.example' };
    const hostileChunks = [];
    const hostileResponse = new Writable({ write(chunk, _encoding, callback) { hostileChunks.push(chunk); callback(); } });
    hostileResponse.writeHead = status => { hostileResponse.statusCode = status; return hostileResponse; };
    server.emit('request', hostile, hostileResponse);
    await once(hostileResponse, 'finish');
    assert.equal(hostileResponse.statusCode, 403);

    assert.equal((await request(`/api/notes/${note.id}`, 'DELETE')).status, 200);
    assert.equal((await request(`/api/notes/${note.id}`)).status, 404);
    assert.equal((await request(`/api/folders/${folder.id}`, 'DELETE')).status, 200);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
