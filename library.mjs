import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

export function revisionOf({ folderId, title, markdown, layout, pinned = false }) {
  return createHash('sha256').update(JSON.stringify([folderId, title, markdown, layout, pinned])).digest('hex');
}

export function createLibrary({ foldersDir, getFolder, fullNote, noteLocation, atomicWrite, readJson, checkId, fail, nonemptyString, checkedLayout, defaults, state }) {
  const trash = path.join(path.dirname(foldersDir), '.trash');
  const asJson = value => JSON.stringify(value, null, 2) + '\n';
  const exists = file => fs.stat(file).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  const validateMarkdown = markdown => {
    if (typeof markdown !== 'string' || markdown.length > 5_000_000) fail(400, '笔记内容无效或超过 500 万字符');
    return markdown;
  };
  function checkRevision(note, expected, required) {
    if (expected === undefined && !required) return;
    if (!expected) fail(428, '请先读取笔记，并在请求中提供 revision');
    if (note.revision !== expected) fail(409, '笔记已被其他窗口或 Agent 修改，请重新读取');
  }

  async function createNote(body) {
    const folderId = checkId(body.folderId);
    const title = body.title === undefined ? '无标题' : nonemptyString(body.title, '标题');
    const markdown = validateMarkdown(body.markdown === undefined ? '' : body.markdown);
    const layout = { ...defaults, ...(body.layout === undefined ? {} : checkedLayout(body.layout)) };
    await getFolder(folderId);
    const id = randomUUID();
    const dir = path.join(foldersDir, folderId, 'notes', id);
    await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
    await atomicWrite(path.join(dir, 'note.md'), markdown);
    await atomicWrite(path.join(dir, 'meta.json'), asJson({ id, title, updatedAt: new Date().toISOString(), layout }));
    return fullNote(id);
  }

  // A simultaneous edit gets an independent note and its own copies of the attachments.
  async function copyDraft(id, body) {
    const original = await noteLocation(id).catch(error => {
      if (error.status !== 404) throw error;
    });
    let source = original?.dir;
    if (!source) {
      const entry = (await listTrash()).find(item => item.kind === 'note' && item.originalId === id);
      if (entry) source = path.join(trash, entry.id, 'content');
    }
    if (!source) fail(409, '原笔记已移除，请先恢复原笔记');
    const note = await createNote({ ...body, folderId: original?.folderId || body.folderId,
      title: nonemptyString(body.title, '标题').slice(0, 185) + '（本地副本）' });
    const assets = path.join(source, 'assets');
    if (await exists(assets)) await fs.cp(assets, path.join(foldersDir, note.folderId, 'notes', note.id, 'assets'), { recursive: true });
    return note;
  }

  async function editNote(id, body, agent) {
    const current = await fullNote(id);
    checkRevision(current, body.revision, agent);
    if (!['title','markdown','folderId','layout','append','pinned'].some(key => Object.hasOwn(body, key))) fail(400, '没有可保存的修改');
    if (body.pinned !== undefined && typeof body.pinned !== 'boolean') fail(400, '置顶设置无效');
    if (body.append !== undefined) {
      if (body.markdown !== undefined || typeof body.append !== 'string') fail(400, '追加正文与替换正文只能选择一项');
      body.markdown = current.markdown + body.append;
    }
    const title = body.title === undefined ? current.title : nonemptyString(body.title, '标题');
    const markdown = body.markdown === undefined ? current.markdown : validateMarkdown(body.markdown);
    const layout = body.layout === undefined ? current.layout : { ...current.layout, ...checkedLayout(body.layout) };
    const folderId = body.folderId === undefined ? current.folderId : checkId(body.folderId);
    const location = await noteLocation(id);
    if (folderId !== current.folderId) {
      await getFolder(folderId);
      const destination = path.join(foldersDir, folderId, 'notes', id);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      if (await exists(destination)) fail(409, '目标文件夹已存在同名笔记目录');
      await fs.rename(location.dir, destination);
      location.dir = destination;
    }
    if (markdown !== current.markdown) await atomicWrite(path.join(location.dir, 'note.md'), markdown);
    await atomicWrite(path.join(location.dir, 'meta.json'), asJson({ ...location.meta, id, title, pinned: body.pinned ?? current.pinned, updatedAt: new Date().toISOString(), layout }));
    return fullNote(id);
  }

  async function archive(kind, id, expected, agent) {
    const entry = { id: randomUUID(), kind, originalId: id, deletedAt: new Date().toISOString() };
    let dir;
    if (kind === 'note') {
      const note = await fullNote(id);
      checkRevision(note, expected, agent);
      dir = (await noteLocation(id)).dir;
      entry.folderId = note.folderId;
      entry.name = note.title;
      entry.folderName = (await getFolder(note.folderId)).name;
    } else {
      entry.name = (await getFolder(id)).name;
      dir = path.join(foldersDir, id);
    }
    const target = path.join(trash, entry.id);
    await atomicWrite(path.join(target, 'entry.json'), asJson(entry));
    await fs.rename(dir, path.join(target, 'content'));
    return { ok: true, entry };
  }

  async function listTrash() {
    const items = await fs.readdir(trash, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const entries = [];
    for (const item of items) {
      if (!item.isDirectory() || !/^[a-f0-9-]{36}$/.test(item.name)) continue;
      const dir = path.join(trash, item.name);
      if (!await exists(path.join(dir, 'content'))) continue;
      const entry = await readJson(path.join(dir, 'entry.json'));
      if (entry?.id === item.name) entries.push(entry);
    }
    return entries.sort((a,b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  async function restore(id) {
    const dir = path.join(trash, checkId(id));
    const entry = await readJson(path.join(dir, 'entry.json'));
    if (!entry || entry.id !== id || !await exists(path.join(dir, 'content'))) fail(404, '这项内容已经恢复或不存在');
    const originalId = checkId(entry.originalId);
    let destination = path.join(foldersDir, originalId);
    if (entry.kind === 'note') {
      const folder = path.join(foldersDir, checkId(entry.folderId));
      if (!await exists(path.join(folder, 'meta.json'))) fail(409, '请先在最近删除中恢复原文件夹');
      destination = path.join(folder, 'notes', originalId);
    }
    if (await exists(destination)) fail(409, '原目录已存在，没有覆盖任何文件');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(path.join(dir, 'content'), destination);
    await fs.unlink(path.join(dir, 'entry.json')).catch(() => {});
    await fs.rmdir(dir).catch(() => {});
    return entry;
  }

  async function search(params) {
    const folderId = params.get('folderId');
    if (folderId) await getFolder(folderId);
    const query = (params.get('q') || '').trim().toLocaleLowerCase();
    if (query.length > 256) fail(400, '关键词过长');
    const library = await state({ query, folderId });
    return { notes: library.notes };
  }
  return { createNote, copyDraft, editNote, archive, listTrash, restore, search };
}
