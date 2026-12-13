import { icon, esc } from './icons.js';
import { TABLE_ICON } from './tables.js';

const mark = `<svg class="wordmark" width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
  <rect width="32" height="32" rx="10" fill="currentColor"/>
  <path d="M7 8.8c3-.2 5.5.6 8 2.3v13c-2.5-1.9-5-2.6-8-2.4z" fill="var(--on-accent)" opacity=".68"/>
  <path d="M17 11c2.1-1.9 5.3-3.4 8-3.6v13.2c-2.8.1-5.7 1.4-8 3.5z" fill="var(--on-accent)"/>
  <path d="M16 9V6" stroke="var(--on-accent)" stroke-width="1.5" stroke-linecap="round"/>
</svg>`;

export function folderMarkup(state) {
  const counts = new Map();
  for (const note of state.notes) counts.set(note.folderId, (counts.get(note.folderId) || 0) + 1);
  return state.folders.map((folder, i) => `
    <div class="folder-row ${state.folderId === folder.id ? 'active' : ''}" data-hue="${i % 6}">
      <button class="folder-target" data-action="select-folder" data-id="${esc(folder.id)}" title="${esc(folder.name)}" aria-pressed="${state.folderId === folder.id}">
        ${icon('folder', 17)}<span>${esc(folder.name)}</span><small>${counts.get(folder.id) || 0}</small>
      </button>
      <button class="folder-more icon-button" data-action="folder-menu" data-id="${esc(folder.id)}" aria-label="${esc(folder.name)}的菜单">${icon('more', 16)}</button>
    </div>`).join('');
}

export function visibleNotes(state) {
  const query = state.search.trim().toLocaleLowerCase();
  const matches = query && state.matches || state.notes;
  return matches.filter(note => (state.folderId === 'all' || note.folderId === state.folderId) &&
    (!query || state.matches || (note.title + ' ' + (note.excerpt || '')).toLocaleLowerCase().includes(query)))
    .sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned) || new Date(b.updatedAt) - new Date(a.updatedAt));
}

function highlight(text, query) {
  const index = query ? text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1;
  return index < 0 ? esc(text) : esc(text.slice(0,index)) + '<mark>' + esc(text.slice(index,index + query.length)) + '</mark>' + esc(text.slice(index + query.length));
}

export function listMarkup(state, notes, timeLabel) {
  const q = state.search.trim();
  if (!notes.length) return `<div class="list-empty">
    ${icon(q ? 'search' : 'file', 25)}<strong>${q ? '没有找到笔记' : '还没有笔记'}</strong>
    <button data-action="${q ? 'clear-search' : 'new-note'}">${q ? '清除搜索' : '新建笔记'}</button></div>`;
  const folders = new Map(state.folders.map(folder => [folder.id, folder.name]));
  return notes.map(item => {
    const selected = item.id === state.note?.id;
    return `<button class="note-list-item ${selected ? 'selected' : ''}" data-action="select-note" data-id="${esc(item.id)}" aria-current="${selected}" title="${esc(item.title)}">
      <span class="note-list-top">${item.pinned ? icon('pin',14) : ''}<strong>${highlight(item.title || '无标题',q)}</strong></span>
      <span class="note-excerpt">${highlight(item.excerpt || '空白笔记',q)}</span>
      <span class="note-list-meta"><time>${esc(timeLabel(item.updatedAt))}</time>${state.folderId === 'all' ? `<span>${icon('folder',12)} ${esc(folders.get(item.folderId))}</span>` : ''}</span>
    </button>`;
  }).join('');
}

export function shellMarkup() {
  return `<div class="shell">
    <aside class="sidebar" aria-label="资料库">
      <div class="brand">${mark}<strong>纸间</strong></div>
      <button class="sidebar-overview" data-action="all">${icon('stack',18)}<span>所有笔记</span><small class="sidebar-count"></small></button>
      <button class="sidebar-overview sidebar-ai-button" data-action="ai-open" data-ai-target="auto">${icon('sparkle',18)}<span>灵感 AI</span></button>
      <div class="sidebar-heading">文件夹<button class="icon-button" data-action="new-folder" title="新建文件夹 ⇧⌘N" aria-label="新建文件夹">${icon('plus',17)}</button></div>
      <div class="folder-list"></div>
      <div class="sidebar-bottom">
        <button class="nav-link sidebar-summary-button" data-action="summary-refresh" title="只更新有变更的笔记与文件夹">${icon('file',16)}<span>更新全部摘要</span></button>
        <button class="nav-link" data-action="trash">${icon('restore',16)}<span>最近删除</span></button>
        <button id="ai-usage-card" class="usage-card" type="button" data-action="usage" aria-label="查看 AI Token 用量与费用"></button>
        <button class="nav-link appearance-button" data-action="appearance" title="外观与偏好 ⌘,">${icon('settings',17)}<span>外观与偏好</span>${icon('chevron',14)}</button>
      </div>
    </aside>
    <section class="notes-pane" aria-label="笔记列表">
      <header class="notes-header">
        <div class="notes-title-row">
          <button class="icon-button mobile-header" data-action="mobile-folders" aria-label="文件夹">${icon('menu',18)}</button>
          <h1></h1><div class="notes-title-actions">
            <button class="note-delete-button icon-button" data-action="delete-note" title="删除当前笔记" aria-label="删除当前笔记">${icon('trash',17)}</button>
            <button class="new-note-button icon-button" data-action="new-note" aria-label="新建笔记" title="新建笔记 ⌘N">${icon('pen',17)}</button>
          </div>
        </div>
        <label class="search-box">${icon('search',16)}<input id="search" aria-label="搜索标题和正文" type="search" maxlength="256" placeholder="搜索标题和正文" autocomplete="off"><kbd>⇧⌘F</kbd></label>
      </header>
      <div class="notes-list"></div>
      <div class="notes-footer" role="status"></div>
    </section>
    <main class="editor-pane"></main>
    <input id="image-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden multiple>
  </div>`;
}

function tools() {
  return `<div class="editor-toolbar" role="toolbar" aria-label="编辑工具">
    <button class="block-style-button" data-action="block-style-menu" title="段落样式"><span id="block-style-label">正文</span>${icon('down',13)}</button>
    <span class="toolbar-divider"></span>
    <button data-command="bold" title="加粗 (⌘B)" aria-label="加粗"><strong>B</strong></button>
    <button data-command="italic" title="斜体 (⌘I)" aria-label="斜体"><em>I</em></button>
    <span class="toolbar-divider"></span>
    <button data-command="ul" title="无序列表" aria-label="无序列表">${icon('list',17)}</button>
    <button data-command="ol" title="有序列表" aria-label="有序列表">${icon('ordered',17)}</button>
    <button data-command="quote" title="引用" aria-label="引用">${icon('quote',16)}</button>
    <span class="toolbar-divider"></span>
    <button data-action="insert-link" title="插入链接 ⌘K" aria-label="插入链接">${icon('link',17)}</button>
    <button data-action="insert-image" title="插入图片" aria-label="插入图片">${icon('image',17)}</button>
    <button data-action="insert-code" title="插入代码" aria-label="插入代码">${icon('code',18)}</button>
    <button data-action="insert-table" title="插入表格" aria-label="插入表格">${TABLE_ICON}</button>
    <button data-command="hr" title="分隔线" aria-label="分隔线">${icon('line',17)}</button>
  </div>`;
}

export function agentLabel(access) {
  return access === 'off' ? '本地 Agent 已关闭' : access === 'read' ? '本地 Agent 只读' : '本地 Agent 可读写';
}

export function editorMarkup(state, { layoutStyle, markdownToHtml, countWords }) {
  const note = state.note;
  const folder = state.folders.find(item => item.id === note?.folderId);
  const focus = `<button class="icon-button focus-mode" data-action="focus-mode" title="专注写作 ⌘0" aria-label="专注写作">${icon('panels',18)}</button>`;
  if (!note) return `<header class="editor-header">${focus}</header>
    <div class="editor-welcome">${icon('pen',32)}<h2>新建一篇笔记</h2>
      <button data-action="new-note">${icon('plus',16)} 新建笔记 <kbd>⌘N</kbd></button></div>`;
  const date = new Date(note.updatedAt || Date.now()).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
  return `<header class="editor-header">
      <div class="breadcrumbs"><button class="mobile-back icon-button" data-action="mobile-notes" aria-label="笔记列表">${icon('chevron',19)}</button>${focus}
        <span>${esc(folder?.name || '笔记')}</span>${icon('chevron',13)}<strong>${esc(note.title || '无标题')}</strong>
      </div>
      <div class="header-actions">
        <button class="header-ai-button" data-action="ai-open" data-ai-target="note:${esc(note.id)}" title="用 AI 补充或修改">${icon('sparkle',17)}<span>AI 写作</span></button>
        <button class="layout-button" data-action="layout" title="调整页边距和行间距">${icon('sliders',16)}<span>版式</span></button>
        <button class="export-button" data-action="export-menu" title="导出笔记">${icon('download',16)}<span>导出</span>${icon('down',12)}</button>
        <button class="icon-button" data-action="note-menu" aria-label="笔记菜单" title="更多操作">${icon('more',19)}</button>
      </div>
    </header>
    ${tools()}
    <div class="editor-scroll">
      <article class="paper" style="${layoutStyle()}">
        <textarea id="note-title" class="note-title" rows="1" maxlength="200" placeholder="无标题" aria-label="笔记标题" spellcheck="false" ${note.virtual || state.editorLockCount ? 'disabled' : ''}>${esc(note.title || '')}</textarea>
        <div class="document-meta"><span class="paper-date">${esc(date)}</span><span id="word-count">${countWords(note.markdown)} 字</span></div>
        <div id="editor" class="editor-body" aria-label="笔记正文" contenteditable="${note.virtual || state.editorLockCount ? 'false' : 'true'}" spellcheck="true" data-placeholder="开始书写…">${markdownToHtml(note.markdown, note.id)}</div>
      </article>
    </div>
    <footer class="editor-footer"><span class="save-state" id="save-state" role="status">${icon('check',14)} ${note.virtual ? '草稿预览' : '已保存'}</span>
      ${state.agentAvailable ? `<button class="agent-state" data-action="agent-access" title="管理本地 Agent 权限与连接方式">
        ${icon('machine',14)}<span>${agentLabel(state.agentAccess)}</span></button>` : `<span class="agent-state">${icon('machine',14)}本地存储</span>`}
    </footer>`;
}
