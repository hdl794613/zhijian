import { shellMarkup, editorMarkup, folderMarkup, listMarkup, visibleNotes, agentLabel } from './workspace.js';
import { icon, esc } from './icons.js';
import { installSelectionToolbar } from './selection-toolbar.js';
import { installImageResize } from './image-resize.js';
import { installImageGroups } from './image-groups.js';
import { openAIPanel, openAISettings, refreshAllSummaries } from './ai-ui.js';
import { installBlockControls } from './block-controls.js';
import { mountInlineDrafts, isDraftNode } from './inline-drafts.js';
import { parseTableAt, parseTable, containsTable, tableHtml, serializeTable, blankTable, installTableEditing, TABLE_ICON } from './tables.js';
import { mountUsageCard, openUsageHistory, usageText } from './usage-ui.js';

const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const dialogRoot = $('#dialog-root');
const toastRoot = $('#toast-root');
const layoutDefaults = Object.freeze({ margin: 76, lineHeight: 1.9, fontSize: 15, paragraphSpacing: 1.1 });
const layoutRanges = { margin: [40, 120], lineHeight: [1.3, 2.6], fontSize: [13, 22], paragraphSpacing: [0.5, 2] };
const state = { folders: [], notes: [], preferences: { theme: 'cream', font: 'serif' }, folderId: 'all', note: null, search: '', saveTimer: null, saveQueue: Promise.resolve(), uploadPromise: Promise.resolve(), mobilePane: 'editor', layoutDraft: null, layoutNoteId: null, selectionToolbarCleanup: null, imageResizeCleanup: null, imageGroupsCleanup: null, editorBaselineNoteId: null, editorBaselineMarkdown: null, imageInsertionRange: null, imageInsertionNoteId: null, blockControlsCleanup: null, inlineDraftsCleanup: null, aiProposal: null, aiDraftHandlers: null, previousDraftNoteId: null, editorLockCount: 0, tableEditingCleanup: null };

function safeUrl(value) { try { let input = String(value || '').trim(); if (!/^[a-z][a-z0-9+.-]*:/i.test(input) && /^[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(input)) input = `https://${input}`; const url = new URL(input); return ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol) ? url.href : ''; } catch { return ''; } }
function assetUrl(path, noteId = state.note?.id) { const file = String(path).replace(/^assets\//, ''); return /^[-\w.]+$/.test(file) && noteId ? `/api/notes/${encodeURIComponent(noteId)}/assets/${encodeURIComponent(file)}` : ''; }
async function api(path, options = {}) { const response = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options, body: options.body ? JSON.stringify(options.body) : undefined }); const data = await response.json().catch(() => ({})); if (!response.ok) throw Object.assign(new Error(data.error || `请求失败 (${response.status})`), { status: response.status }); return data; }
function toast(message, type = 'success') {
  const item = document.createElement('div');
  item.className = `toast ${type}`;
  item.innerHTML = `${icon(type === 'error' ? 'close' : 'check', 16)}<span>${esc(message)}</span>`;
  const previous = [...(toastRoot.children || [])].filter(node => {
    if (node.textContent !== item.textContent && !node.classList.contains('leaving')) return true;
    node.remove();
    return false;
  });
  previous.slice(0,-1).forEach(node => node.remove());
  toastRoot.append(item);
  setTimeout(() => { item.classList.add('leaving'); setTimeout(() => item.remove(), 220); }, type === 'error' ? 6000 : 3300);
}
function timeLabel(value) { if (!value) return '刚刚'; const date = new Date(value); if (Number.isNaN(date.getTime())) return '刚刚'; const now = new Date(); if (date.toDateString() === now.toDateString()) return `今天 ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`; return date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }); }
function applyPreferences() { const { theme, font } = state.preferences; document.documentElement.dataset.theme = theme; document.documentElement.dataset.font = font; delete document.documentElement.dataset.paper; }
function currentLayout() {
  if (state.layoutNoteId !== state.note?.id) {
    state.layoutNoteId = state.note?.id || null;
    state.layoutDraft = { ...layoutDefaults };
    for (const [key, [min, max]] of Object.entries(layoutRanges)) {
      const value = state.note?.layout?.[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!['margin', 'fontSize'].includes(key) || Number.isInteger(value))) state.layoutDraft[key] = value;
    }
  }
  return state.layoutDraft || { ...layoutDefaults };
}
function layoutStyle() { const { margin, lineHeight, fontSize, paragraphSpacing } = currentLayout(); return `--page-margin:${margin}px;--line-height:${lineHeight};--font-size:${fontSize}px;--paragraph-spacing:${paragraphSpacing}em`; }
function applyLayout() { const paper = $('.paper'); if (!paper) return; const layout = currentLayout(); paper.style.setProperty('--page-margin', `${layout.margin}px`); paper.style.setProperty('--line-height', String(layout.lineHeight)); paper.style.setProperty('--font-size', `${layout.fontSize}px`); paper.style.setProperty('--paragraph-spacing', `${layout.paragraphSpacing}em`); }
function sameLayout(a, b) { return Object.keys(layoutDefaults).every(key => a?.[key] === b?.[key]); }
function escapeImageCaption(value) { return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/([\\\[\]])/g, '\\$1'); }
function unescapeImageCaption(value) { return String(value ?? '').replace(/\\([\\\[\]])/g, '$1'); }

function imageHtml(line, noteId) {
  const image = line.match(/^!\[((?:\\.|[^\\\]])*)\]\((assets\/[-\w.]+|https?:\/\/[^\s)]+)\)(?:\{([^}]*)\})?$/);
  if (!image) return '';
  const caption = unescapeImageCaption(image[1]);
  const url = image[2].startsWith('assets/') ? assetUrl(image[2], noteId) : safeUrl(image[2]);
  const width = Number(image[3]?.match(/^width=(\d+)%$/)?.[1]);
  const widthAttrs = Number.isInteger(width) && width >= 25 && width <= 100 ? ` data-width="${width}" style="width:${width}%"` : '';
  return `<figure class="note-image" contenteditable="false" data-src="${esc(image[2])}" draggable="false"${widthAttrs}><img src="${esc(url)}" alt="${esc(caption)}" draggable="false" /><figcaption>${esc(caption)}</figcaption></figure>`;
}

function inlineMarkdown(raw) {
  // Tokenize before applying emphasis. Literal code and URLs must stay intact.
  const tokens = [];
  const source = String(raw).replaceAll('\u0000','\uFFFD').replace(
    /\\([\\*_`\[\]])|`([^`]+)`|\[((?:\\.|[^\]\\])+)\]\(((?:https?:\/\/|mailto:|tel:)(?:[^\s()]|\([^\s()]*\))+)\)/g,
    (match, escaped, code, label, href) => {
      const url = href && safeUrl(href);
      if (href && !url) return match;
      const text = label?.replace(/\\([\\*_`\[\]])/g, '$1');
      const html = escaped ? esc(escaped) : code ? `<code>${esc(code)}</code>`
        : `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
      return `\u0000${tokens.push(html) - 1}\u0000`;
    });
  return esc(source).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/\u0000(\d+)\u0000/g, (_, index) => tokens[Number(index)]);
}
function markdownToHtml(markdown, noteId) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const parts = []; let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = line.match(/^```([^`]*)$/);
    if (fence) { const language = fence[1].trim() || 'text'; const code = []; index++; while (index < lines.length && !lines[index].startsWith('```')) code.push(lines[index++]); index++; parts.push(`<pre data-language="${esc(language)}"><code>${esc(code.join('\n'))}</code></pre>`); continue; }
    const table = parseTableAt(lines, index);
    if (table) { parts.push(tableHtml(table, inlineMarkdown)); index = table.end; continue; }
    const group = line.match(/^:::image-group (row|column)$/);
    if (group || line === ':::table-source' || line === ':::link-card') {
      // Consume a custom block only when the entire payload is understood.
      const end = lines.indexOf(':::', index + 1);
      if (end > index) {
        const body = lines.slice(index + 1, end);
        let html = '';
        if (group) {
          const images = body.filter(value => value.trim()).map(value => imageHtml(value, noteId));
          if (images.length > 1 && images.every(Boolean)) {
            html = `<div class="image-group" contenteditable="false" data-direction="${group[1]}">${images.join('')}</div>`;
          }
        } else if (line === ':::link-card') {
          const card = {};
          const valid = body.every(value => {
            const match = value.match(/^(url|title|description|site|image):\s*(.*)$/);
            if (!match || Object.hasOwn(card, match[1])) return false;
            card[match[1]] = match[2];
            return true;
          });
          if (valid && safeUrl(card.url)) html = cardHtml(card);
        } else html = tableHtml({ source: body.join('\n') }, inlineMarkdown, 'source');
        if (html) { parts.push(html); index = end + 1; continue; }
      }
    }
    const image = imageHtml(line, noteId);
    if (image) { parts.push(image); index++; continue; }
    const heading = line.match(/^(#{1,3})\s+(.+)$/); if (heading) { const level = heading[1].length; parts.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`); index++; continue; }
    if (/^---+$/.test(line.trim())) { parts.push('<hr>'); index++; continue; }
    if (/^>\s?/.test(line)) { const quote = []; while (index < lines.length && /^>\s?/.test(lines[index])) quote.push(lines[index++].replace(/^>\s?/, '')); parts.push(`<blockquote>${quote.map(inlineMarkdown).join('<br>')}</blockquote>`); continue; }
    const listMatch = line.match(/^\s*([-*]|\d+\.)\s+(.+)$/); if (listMatch) { const numbered = /\d/.test(listMatch[1]); const items = []; while (index < lines.length) { const match = lines[index].match(/^\s*([-*]|\d+\.)\s+(.+)$/); if (!match || /\d/.test(match[1]) !== numbered) break; items.push(`<li>${inlineMarkdown(match[2])}</li>`); index++; } parts.push(`<${numbered ? 'ol' : 'ul'}>${items.join('')}</${numbered ? 'ol' : 'ul'}>`); continue; }
    const paragraph = [lines[index++]]; while (index < lines.length && lines[index].trim() && !parseTableAt(lines, index) && !/^(#{1,3}\s|```|:::link-card|:::image-group|:::table-source|>\s?|!\[|---+$|\s*[-*]\s+|\s*\d+\.\s+)/.test(lines[index])) paragraph.push(lines[index++]); parts.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
  }
  return parts.join('') || '<p><br></p>';
}
function inlineToMarkdown(node) {
  if (isDraftNode(node)) return '';
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent || '').replace(/([\\*_`\[\]])/g, '\\$1');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase(); const inner = [...node.childNodes].map(inlineToMarkdown).join('');
  if (tag === 'strong' || tag === 'b') return `**${inner}**`;
  if (tag === 'em' || tag === 'i') return `*${inner}*`;
  if (tag === 'code') return `\`${node.textContent || ''}\``;
  if (tag === 'a') { const url = safeUrl(node.getAttribute('href')); return url ? `[${inner || url}](${url})` : inner; }
  if (tag === 'br') return '\n';
  return inner;
}
function cardHtml(card) { const url = safeUrl(card.url); const host = (() => { try { return new URL(url).hostname.replace(/^www\./, '') || new URL(url).protocol.replace(':', ''); } catch { return ''; } })(); return `<div class="link-card" contenteditable="false" data-url="${esc(url)}" data-title="${esc(card.title || host)}" data-description="${esc(card.description || '')}" data-image="${esc(card.image || '')}" data-site="${esc(card.siteName || card.site || host)}"><div class="link-card-mark">${icon('link', 22)}</div><div class="link-card-content"><span class="link-card-site">${esc(card.siteName || card.site || host)}</span><strong>${esc(card.title || url)}</strong><span class="link-card-description">${esc(card.description || url)}</span></div>${icon('external', 17)}</div>`; }
function blockToMarkdown(node) {
  if (isDraftNode(node)) return '';
  if (node.nodeType === Node.TEXT_NODE) return node.textContent?.trim() || '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (node.classList.contains('note-table')) return serializeTable(node, inlineToMarkdown);
  if (node.classList.contains('link-card')) return `:::link-card\nurl: ${node.dataset.url || ''}\ntitle: ${node.dataset.title || ''}\ndescription: ${node.dataset.description || ''}\nsite: ${node.dataset.site || ''}${node.dataset.image ? '\nimage: ' + node.dataset.image : ''}\n:::`;
  if (node.classList.contains('image-group')) return `:::image-group ${node.dataset.direction === 'column' ? 'column' : 'row'}\n${[...node.querySelectorAll(':scope > figure.note-image')].map(blockToMarkdown).join('\n')}\n:::`;
  if (tag === 'figure') { const width = Number(node.dataset.width); const widthSuffix = Number.isInteger(width) && width >= 25 && width <= 100 ? `{width=${width}%}` : ''; const caption = node.querySelector('figcaption')?.textContent ?? node.querySelector('img')?.alt ?? ''; return `![${escapeImageCaption(caption)}](${node.dataset.src || ''})${widthSuffix}`; }
  if (tag === 'pre') return `\`\`\`${node.dataset.language || 'text'}\n${node.textContent || ''}\n\`\`\``;
  if (/^h[1-3]$/.test(tag)) return `${'#'.repeat(Number(tag[1]))} ${inlineToMarkdown(node).trim()}`;
  if (tag === 'blockquote') {
    const blocks = [...node.childNodes];
    const lines = blocks.some(child => child.nodeType === Node.ELEMENT_NODE && /^(P|DIV)$/.test(child.tagName))
      ? blocks.map(child => inlineToMarkdown(child).trim()).filter(Boolean)
      : inlineToMarkdown(node).split('\n');
    return lines.map(line => `> ${line}`).join('\n');
  }
  if (tag === 'ul' || tag === 'ol') return [...node.children].map((child, i) => `${tag === 'ol' ? `${i + 1}.` : '-'} ${inlineToMarkdown(child).trim()}`).join('\n');
  if (tag === 'hr') return '---';
  if ((tag === 'div' || tag === 'p') && node.querySelector('figure,.note-table,.link-card,pre,blockquote,ul,ol,h1,h2,h3,hr')) return [...node.childNodes].map(blockToMarkdown).filter(Boolean).join('\n\n');
  if (tag === 'div' || tag === 'p') return inlineToMarkdown(node).trim();
  return inlineToMarkdown(node).trim();
}
function editorMarkdown() { const editor = $('#editor'); if (!editor) return state.note?.markdown || ''; const markdown = [...editor.childNodes].map(blockToMarkdown).filter(Boolean).join('\n\n').trim(); return markdown ? `${markdown}\n` : ''; }

let searchTimer, searchGeneration = 0, wordTimer, resizeTitle, isComposing = false;
const scrollByNote = new Map();
function renderList({ reveal = false } = {}) {
  const notes = visibleNotes(state);
  const list = $('.notes-list');
  const scroll = list.scrollTop;
  const active = document.activeElement?.closest?.('.note-list-item')?.dataset.id;
  list.innerHTML = listMarkup(state, notes, timeLabel);
  list.scrollTop = scroll;
  if (active) list.querySelector('[data-id="' + active + '"]')?.focus({ preventScroll: true });
  if (reveal) $('.note-list-item.selected')?.scrollIntoView({ block: 'nearest' });
  $('.notes-footer').textContent = state.search.trim() ? `找到 ${notes.length} 篇笔记` : `${notes.length} 篇笔记`;
  $('.note-delete-button').disabled = !!state.editorLockCount || !notes.some(note => note.id === state.note?.id);
}
function updateNavigation(reveal = false) {
  const heading = $('.notes-title-row h1');
  heading.title = heading.textContent = state.folders.find(item => item.id === state.folderId)?.name || '所有笔记';
  $('.sidebar-count').textContent = state.notes.length;
  $('[data-action=all]').classList.toggle('active',state.folderId === 'all');
  $('[data-action=all]').setAttribute('aria-pressed', String(state.folderId === 'all'));
  const folders = $('.folder-list');
  const scroll = folders.scrollTop;
  folders.innerHTML = folderMarkup(state);
  folders.scrollTop = scroll;
  if (reveal) $('.folder-row.active')?.scrollIntoView({block:'nearest'});
  if ($('#search').value !== state.search) $('#search').value = state.search;
  renderList({ reveal });
  if (state.search) findNotes(state.search);
}
function findNotes(value) {
  const sequence = ++searchGeneration;
  clearTimeout(searchTimer);
  state.search = value;
  state.matches = null;
  renderList();
  if (!value.trim()) return;
  searchTimer = setTimeout(async () => {
    try {
      const result = await api('/api/notes?q=' + encodeURIComponent(value.trim()));
      if (sequence !== searchGeneration || value !== state.search) return;
      if (result.notes) state.matches = result.notes;
      renderList();
    } catch {
      if (sequence === searchGeneration) $('.notes-footer').textContent = '全文搜索暂不可用，正在显示标题和摘要匹配';
    }
  }, 135);
}
function clearSearch() {
  state.search = '';
  state.matches = null;
  ++searchGeneration;
  clearTimeout(searchTimer);
}
function fitTitle() {
  const title = $('#note-title');
  if (!title) return;
  title.style.height = 'auto';
  title.style.height = title.scrollHeight + 'px';
}
function updateFocusMode() {
  const active = !!state.focusMode;
  $('.shell').classList.toggle('focus-writing',active);
  const button = $('.focus-mode');
  if (button) {
    button.innerHTML = icon(active ? 'shrink' : 'panels',18);
    button.title = (active ? '退出专注写作' : '专注写作') + ' ⌘0';
    button.setAttribute('aria-label', active ? '退出专注写作' : '专注写作');
    button.setAttribute('aria-pressed', String(active));
  }
}
function render() {
  const previous = state.editorBaselineNoteId;
  if (previous && $('.editor-scroll')) scrollByNote.set(previous,$('.editor-scroll').scrollTop);
  for (const name of ['tableEditing','inlineDrafts','blockControls','selectionToolbar','imageResize','imageGroups']) {
    state[name+'Cleanup']?.();
    state[name+'Cleanup'] = null;
  }
  clearTimeout(wordTimer);
  resizeTitle?.disconnect();
  closeMenus();
  isComposing = false;
  state.editorBaselineNoteId = state.note?.id || null;
  state.editorBaselineMarkdown = null;
  state.layoutNoteId = null;
  state.imageInsertionRange = null;
  state.imageInsertionNoteId = null;
  applyPreferences();
  if (!$('.shell')) {
    app.innerHTML = shellMarkup();
    mountUsageCard();
  }
  $('.shell').dataset.mobilePane = state.mobilePane;
  $('.editor-pane').innerHTML = editorMarkup(state,{layoutStyle,markdownToHtml,countWords});
  updateFocusMode();
  updateNavigation(true);
  bindEditor();
  syncEditorLock();
  refreshInlineDrafts();
  if ($('#note-title')) {
    fitTitle();
    resizeTitle = new ResizeObserver(fitTitle);
    resizeTitle.observe($('.paper'));
    $('.editor-scroll').scrollTop = scrollByNote.get(state.note.id) || 0;
  }
}

function countWords(markdown) { return (String(markdown || '').replace(/```[\s\S]*?```/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#>*_`\[\]()!:]/g, '').match(/[\p{Script=Han}]|[a-zA-Z0-9]+/gu) || []).length; }
function excerptFromMarkdown(markdown) { return String(markdown || '').replace(/^!\[(?:\\.|[^\]])*\]\([^)]*\)(?:\{[^}]*\})?\s*$/gm, '').replace(/^:::image-group (?:row|column)\s*$|^:::\s*$/gm, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[`*_>#~|-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 170); }
function updateSaveState(label, working = false) { const element = $('#save-state'); if (element) element.innerHTML = `${icon(working ? 'clock' : 'check', 15)} ${esc(label)}`; }
function bindEditor() {
  const editor = $('#editor');
  if (!editor || state.note?.virtual) return;
  const updatePlaceholder = () => editor.classList?.toggle('is-empty', !editor.textContent &&
    !editor.querySelector('figure,hr,pre,table,.link-card,.ai-inline-draft') && editor.childElementCount <= 1);
  updatePlaceholder();
  editor.addEventListener('input', () => {
    updatePlaceholder();
    if (!isComposing) scheduleSave();
    if (state.aiProposal && !isComposing) queueMicrotask(refreshInlineDrafts);
  });
  for (const field of [editor, $('#note-title')]) {
    field.addEventListener('compositionstart', () => { isComposing = true; clearTimeout(state.saveTimer); });
    field.addEventListener('compositionend', () => { isComposing = false; scheduleSave(); });
  }
  $('#note-title').addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
    event.preventDefault();
    editor.focus({preventScroll:true});
    const range = document.createRange();
    range.selectNodeContents(editor); range.collapse(true);
    restoreSelection(range);
  });
  $('#note-title').addEventListener('paste', event => {
    event.preventDefault();
    document.execCommand('insertText',false,(event.clipboardData?.getData('text/plain') || '').replace(/[\r\n]+/g,' '));
  });
  editor.addEventListener('block-control-deleted', refreshInlineDrafts);
  editor.addEventListener('beforeinput', event => {
    const range = window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0) : null;
    if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo' && range && !range.collapsed && selectionTouchesDraft(range)) { event.preventDefault(); toast('请用草稿旁的对号或叉号处理这段灵感'); }
  });
  editor.addEventListener('paste', onPaste);
  editor.addEventListener('drop', onDrop);
  editor.addEventListener('dragover', event => event.preventDefault());
  editor.addEventListener('dblclick', event => { const card = event.target.closest('.link-card'); if (card && !card.closest('.ai-inline-draft')) window.open(card.dataset.url, '_blank', 'noopener,noreferrer'); });
  $('#note-title').addEventListener('input', () => { fitTitle(); if (!isComposing) scheduleSave(); });
  if (!state.imageBound) $('#image-input').addEventListener('change', event => {
    const range = state.imageInsertionNoteId === state.note?.id ? state.imageInsertionRange : null;
    state.imageInsertionRange = null;
    state.imageInsertionNoteId = null;
    uploadImages([...event.target.files], range);
  });
  state.imageBound = true;
  state.selectionToolbarCleanup = installSelectionToolbar({
    editor,
    onFormat: style => command(style),
    onLink: () => insertLink().catch(error => toast(error.message, 'error')),
    onTable: () => insertTable().catch(error => toast(error.message, 'error')),
    onAI: selection => launchAI({ target: state.note ? `note:${state.note.id}` : 'auto', selection })
  });
  state.imageResizeCleanup = installImageResize({ editor, onChange: scheduleSave });
  state.imageGroupsCleanup = installImageGroups({ editor, onChange: scheduleSave });
  state.tableEditingCleanup = installTableEditing({ editor, inlineMarkdown, inlineToMarkdown, onChange: scheduleSave, onError: message => toast(message, 'error') });
  state.blockControlsCleanup = installBlockControls({ editor, onChange: () => { $('#word-count').textContent = `${countWords(editorMarkdown())} 字`; scheduleSave(); } });
  if (state.editorBaselineMarkdown === null) state.editorBaselineMarkdown = editorMarkdown();
  editor.addEventListener('keyup', syncBlockStyleLabel);
  editor.addEventListener('mouseup', syncBlockStyleLabel);
}
function scheduleSave() {
  clearTimeout(wordTimer);
  wordTimer = setTimeout(() => {
    const count = $('#word-count');
    if (count) count.textContent = countWords(editorMarkdown()) + ' 字';
  }, 140);
  updateSaveState('正在编辑…', true); clearTimeout(state.saveTimer); state.saveTimer = setTimeout(() => saveCurrent().catch(() => {}), 650); }
function saveCurrent() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  const task = async () => {
    await state.uploadPromise;
    if (!state.note || state.note.virtual) return;
    const id = state.note.id;
    const title = $('#note-title')?.value.trim() || '无标题';
    const markdown = editorMarkdown();
    const storedTitle = state.note.title;
    const storedMarkdown = state.note.markdown;
    const layout = { ...currentLayout() };
    const changes = {};
    if (title !== state.note.title) changes.title = title;
    if (markdown !== (state.editorBaselineMarkdown ?? state.note.markdown)) changes.markdown = markdown;
    if (!sameLayout(layout, state.note.layout || layoutDefaults)) changes.layout = layout;
    if (!Object.keys(changes).length) { updateSaveState('已保存'); return; }
    updateSaveState('正在保存…', true);
    try {
      const updated = await api('/api/notes/' + id, { method: 'PATCH', body: { ...changes, revision: state.note.revision } });
      if (state.note?.id === id) {
        state.note = updated;
        if ('markdown' in changes) state.editorBaselineMarkdown = markdown;
        let reloadedFromDisk = false;
        if (!('title' in changes) && ($('#note-title')?.value.trim() || '无标题') === title && updated.title !== storedTitle) {
          $('#note-title').value = updated.title;
          reloadedFromDisk = true;
        }
        if (!('markdown' in changes) && editorMarkdown() === markdown && updated.markdown !== storedMarkdown) {
          $('#editor').innerHTML = markdownToHtml(updated.markdown, id);
          $('#word-count').textContent = `${countWords(updated.markdown)} 字`;
          state.editorBaselineMarkdown = editorMarkdown();
          reloadedFromDisk = true;
        }
        if (reloadedFromDisk) toast('已同步本地文件中的更新');
        if (($('#note-title')?.value.trim() || '无标题') === updated.title && editorMarkdown() === state.editorBaselineMarkdown && sameLayout(currentLayout(), updated.layout)) updateSaveState('已保存');
        else scheduleSave();
        const breadcrumb = $('.breadcrumbs strong'); if (breadcrumb) breadcrumb.textContent = updated.title;
        const date = $('.paper-date');
        if (date && updated.updatedAt) date.textContent = new Date(updated.updatedAt).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
      }
      const index = state.notes.findIndex(note => note.id === id);
      if (index !== -1) state.notes[index] = { ...state.notes[index], ...updated, excerpt: excerptFromMarkdown(updated.markdown) };
      if (state.search) findNotes(state.search);
      else renderList();
    } catch (error) {
      if ([409,404].includes(error.status) && state.note?.id === id) {
        await preserveLocalCopy();
        return;
      }
      updateSaveState('保存失败', true);
      toast('保存失败 · ' + error.message, 'error');
      throw error;
    }
  };
  const result = state.saveQueue.then(task);
  state.saveQueue = result.catch(() => {});
  return result;
}
async function preserveLocalCopy() {
  const original = state.note;
  setEditorLocked(true);
  try {
    const body = { title: $('#note-title').value.trim() || '无标题', markdown: editorMarkdown(), layout: currentLayout(), folderId: original.folderId };
    const copy = await api('/api/notes/' + original.id + '/copy', {method:'POST', body});
    await refreshState();
    state.note = copy;
    state.folderId = copy.folderId;
    clearSearch();
    render();
    toast('原笔记已有其他修改。你的编辑和附件已存为本地副本。');
  } catch (error) {
    updateSaveState('副本保存失败',true);
    toast('无法保存副本，请保留窗口并重试。' + error.message, 'error');
    throw error;
  } finally { setEditorLocked(false); }
}
async function refreshState() { const data = await api('/api/state'); state.agentAvailable = data.agentAvailable; state.agentAccess = data.agentAccess; if (state.agentVersion == null) state.agentVersion = data.agentVersion; state.folders = data.folders || []; state.notes = data.notes || []; state.preferences = { ...state.preferences, ...data.preferences }; }
function refreshInlineDrafts() {
  state.inlineDraftsCleanup?.();
  state.inlineDraftsCleanup = null;
  $('#editor')?.querySelectorAll('.ai-inline-draft').forEach(node => node.remove());
  $('#editor')?.querySelectorAll('.ai-draft-source').forEach(node => node.classList.remove('ai-draft-source'));
  if (!state.aiProposal || !state.note || !state.aiDraftHandlers) return;
  state.inlineDraftsCleanup = mountInlineDrafts({ editor: $('#editor'), note: state.note,
    changes: state.aiProposal.changes, markdownToHtml, blockToMarkdown,
    onAccept: state.aiDraftHandlers.accept, onDiscard: state.aiDraftHandlers.discard });
}
function syncEditorLock() {
  const locked = state.editorLockCount > 0;
  const editor = $('#editor'), title = $('#note-title');
  if (editor) editor.contentEditable = locked || state.note?.virtual ? 'false' : 'true';
  editor?.querySelectorAll('.note-table th,.note-table td,.table-source').forEach(cell => { cell.contentEditable = locked || state.note?.virtual || cell.closest('.ai-inline-draft') ? 'false' : 'true'; });
  if (title) title.disabled = locked || Boolean(state.note?.virtual);
  const deleteButton = $('.note-delete-button'); if (deleteButton) deleteButton.disabled = locked || !state.note || Boolean(state.note?.virtual) || !$('.note-list-item.selected');
  const toolbar = $('.editor-toolbar');
  if (toolbar) toolbar.inert = locked || Boolean(state.note?.virtual);
  $('.editor-pane')?.classList.toggle('is-editor-busy', locked);
  $('.editor-pane')?.setAttribute('aria-busy', String(locked));
}
function setEditorLocked(locked) {
  state.editorLockCount = Math.max(0, state.editorLockCount + (locked ? 1 : -1));
  syncEditorLock();
}
async function previewAIChange(changeId) {
  const change = state.aiProposal?.changes.find(item => item.changeId === changeId);
  if (!change) return;
  setEditorLocked(true);
  try {
    await saveCurrent();
    if (change.action === 'create') {
      if (!state.note?.virtual) state.previousDraftNoteId = state.note?.id || null;
      state.note = { id: `draft-${change.changeId}`, draftChangeId: change.changeId, virtual: true,
        folderId: change.folderId, title: change.title, markdown: '', updatedAt: new Date().toISOString() };
      state.folderId = change.folderId;
    } else {
      if (state.note?.id !== change.noteId) state.note = await api(`/api/notes/${change.noteId}`);
      state.folderId = state.note.folderId;
    }
    state.mobilePane = 'editor';
    render();
    const draft = [...document.querySelectorAll('.ai-inline-draft')].find(node => node.dataset.changeId === changeId);
    draft?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    draft?.focus({ preventScroll: true });
  } finally { setEditorLocked(false); }
}
function launchAI({ target = 'auto', selection = '' } = {}) {
  openAIPanel({ getState: () => state, saveCurrent, refreshState, setEditorLocked, previewChange: previewAIChange,
    onProposal: async (proposal, handlers) => {
      const newProposal = proposal?.id && proposal.id !== state.aiProposal?.id;
      state.aiProposal = proposal;
      state.aiDraftHandlers = handlers;
      refreshInlineDrafts();
      if (newProposal && proposal.changes.length) await previewAIChange(proposal.changes[0].changeId);
    },
    onDiscarded: async changeId => {
      if (state.note?.draftChangeId === changeId) {
        state.note = state.previousDraftNoteId ? await api(`/api/notes/${state.previousDraftNoteId}`).catch(() => null) : null;
        if (state.note) state.folderId = state.note.folderId;
        render();
      } else refreshInlineDrafts();
      toast('已放弃这段灵感草稿');
    },
    onApplied: async (applied, remaining) => {
      const first = applied[0];
      const [, saved] = await Promise.all([refreshState(), first && api('/api/notes/' + first.noteId)]);
      state.aiProposal = remaining;
      if (saved) { state.note = saved; state.folderId = saved.folderId; state.mobilePane = 'editor'; render(); }
      toast(`已采纳 ${applied.length} 段灵感`);
    } }, { target, selection });
}
let navigation = Promise.resolve(), navigationTicket = 0, pendingNavigations = 0;
function navigate(task, latest = false) {
  const ticket = ++navigationTicket;
  pendingNavigations++;
  const result = navigation.then(async () => {
    if (latest && ticket !== navigationTicket) return;
    await saveCurrent();
    if (state.editorLockCount || (latest && ticket !== navigationTicket)) return;
    // Flush again before replacing the document if a keystroke arrived during saving.
    if (state.saveTimer) await saveCurrent();
    if (state.saveTimer || isComposing) throw new Error('请完成当前输入后重试');
    setEditorLocked(true);
    try { await task(() => !latest || ticket === navigationTicket); }
    finally { setEditorLocked(false); }
  }).finally(() => { pendingNavigations--; });
  navigation = result.catch(() => {});
  return result;
}
function loadNote(id, folderId = state.folderId, fromFolder = false) {
  if (!fromFolder && id === state.note?.id) {
    ++navigationTicket;
    state.mobilePane = 'editor'; $('.shell').dataset.mobilePane = 'editor';
    return;
  }
  return navigate(async current => {
    if (fromFolder) {
      const candidates = state.notes.filter(n => folderId === 'all' || n.folderId === folderId);
      id = candidates.find(n => n.id === state.note?.id)?.id || candidates.sort((a,b) => Number(!!b.pinned) - Number(!!a.pinned) || new Date(b.updatedAt)-new Date(a.updatedAt))[0]?.id;
    }
    const note = id ? await api('/api/notes/'+id) : null;
    if (!current()) return;
    if (fromFolder) clearSearch();
    state.folderId = folderId;
    state.mobilePane = fromFolder ? 'notes' : 'editor';
    if (note && note.id === state.note?.id && note.revision === state.note.revision) {
      $('.shell').dataset.mobilePane = state.mobilePane;
      updateNavigation(true);
    } else {
      state.note = note;
      render();
    }
  }, true);
}
function createNote() {
  if (state.editorLockCount || modalOpen()) return;
  return navigate(async () => {
    let folderId = state.folderId !== 'all' ? state.folderId : state.note?.folderId || state.folders[0]?.id;
    if (!folderId) {
      const folder = await api('/api/folders',{method:'POST',body:{name:'我的笔记'}});
      folderId = folder.id;
    }
    const note = await api('/api/notes',{method:'POST',body:{folderId,title:'无标题'}});
    await refreshState();
    clearSearch();
    state.folderId = folderId;
    state.note = note;
    state.mobilePane = 'editor';
    render();
  }).then(() => {
    const title = $('#note-title');
    title?.focus(); title?.select();
  });
}
async function createFolder() {
  if (state.editorLockCount || modalOpen()) return;
  const values = await showDialog('新建文件夹','<label>文件夹名称<input name="name" maxlength="48" placeholder="例如，读书笔记" required autofocus></label>','创建文件夹');
  if (!values) return;
  await navigate(async () => {
    const folder = await api('/api/folders',{method:'POST',body:{name:values.name.trim()}});
    await refreshState();
    clearSearch();
    state.folderId = folder.id; state.note = null; state.mobilePane = 'notes'; state.focusMode = false;
    render();
  });
}
function modalOpen() { return !!document.querySelector('.dialog-backdrop,.usage-overlay,.ai-settings-overlay'); }
function showDialog(title, body, confirmLabel = '确定', destructive = false) {
  if (modalOpen()) return Promise.resolve(null);
  closeMenus();
  const previous = document.activeElement;
  return new Promise(resolve => {
    dialogRoot.innerHTML = `<div class="dialog-backdrop"><form class="dialog" aria-modal="true" role="dialog" aria-label="${esc(title)}">
      <div class="dialog-heading"><h2>${esc(title)}</h2><button type="button" class="icon-button" data-dialog-cancel aria-label="关闭">${icon('close',18)}</button></div>
      <div class="dialog-body">${body}</div>
      <div class="dialog-actions"><button type="button" class="secondary-button" data-dialog-cancel>${confirmLabel ? '取消' : '关闭窗口'}</button>
        ${confirmLabel ? `<button class="primary-button ${destructive ? 'danger' : ''}" type="submit">${esc(confirmLabel)}</button>` : ''}</div>
    </form></div>`;
    const form = $('.dialog',dialogRoot);
    const close = result => {
      dialogRoot.innerHTML = '';
      if (previous?.isConnected) previous.focus({preventScroll:true});
      resolve(result);
    };
    dialogRoot.onclick = event => {
      if (event.target.closest('[data-dialog-cancel]') || event.target.matches('.dialog-backdrop')) close(null);
      const restore = event.target.closest('[data-restore]');
      if (restore) close({restore:restore.dataset.restore});
    };
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(form));
      const invalid = [...form.querySelectorAll('input[required],textarea[required]')].find(input => !input.value.trim());
      if (invalid) { invalid.focus(); return; }
      if (fields.url && !safeUrl(fields.url)) {
        form.elements.url.setCustomValidity('请输入有效的链接地址');
        form.elements.url.reportValidity();
        form.elements.url.oninput = () => form.elements.url.setCustomValidity('');
        return;
      }
      if (fields.source?.trim() && !parseTable(fields.source)) {
        form.elements.source.setCustomValidity('请检查表头、分隔行和列数');
        form.elements.source.reportValidity();
        form.elements.source.oninput = () => form.elements.source.setCustomValidity('');
        return;
      }
      close(fields);
    });
    form.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); close(null); return; }
      if (event.key !== 'Tab') return;
      const items = [...form.querySelectorAll('button:not(:disabled),input,select,textarea')];
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1).focus(); }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus(); }
    });
    const first = form.querySelector('[autofocus]') || form.querySelector('input,textarea,select,[data-restore]') || form.querySelector('.secondary-button');
    first.focus({preventScroll:true});
    if (first.name === 'name') first.select();
  });
}

async function manageAgentAccess() {
  const command = 'curl --unix-socket \\\n  "$HOME/Library/Application Support/Zhijian/Agent/notes.sock" \\\n  http://localhost/v1/health';
  const choices = [['off','关闭','禁止通过接口访问笔记'],['read','只读','查看、搜索和读取附件'],['write','读写','还可编辑、移动、删除和恢复']];
  const answer = showDialog('本地 Agent', `<p class="agent-explainer">纸间打开时，同一 Mac 用户下有权访问本地接口的程序可以按以下权限操作笔记。接口不提供 AI 密钥。</p>
    <div class="agent-modes">${choices.map(([value,title,description])=>`<label>
      <input type="radio" name="access" value="${value}" ${state.agentAccess === value ? 'checked' : ''}>
      <span>${title}<small>${description}</small></span></label>`).join('')}</div>
    <div class="agent-command"><div>测试连接<button type="button" data-copy-connect>复制命令</button></div>
    <textarea rows="4" spellcheck="false" aria-label="测试连接命令" readonly>${esc(command)}</textarea></div>`, '保存权限');
  const field = $('.agent-command textarea');
  field?.addEventListener('click', () => field.select());
  $('[data-copy-connect]')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    field.select();
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(command);
      else if (!document.execCommand('copy')) throw new Error();
      button.textContent = '已复制';
    } catch { button.textContent = '按 ⌘C 复制'; }
  });
  $('.agent-modes input:checked')?.focus({preventScroll:true});
  const result = await answer;
  if (!result || result.access === state.agentAccess) return;
  const updated = await api('/api/agent-access', {method:'PATCH',body:{access:result.access}});
  state.agentAccess = updated.access;
  const label = $('.agent-state span');
  if (label) label.textContent = agentLabel(updated.access);
  toast(agentLabel(updated.access));
}

async function openTrash() {
  const {entries} = await api('/api/trash');
  const rows = entries.map(entry => `<div class="trash-row">${icon(entry.kind === 'folder' ? 'folder' : 'file',18)}
    <div><strong>${esc(entry.name)}</strong><small>${esc(entry.folderName || '文件夹')} · ${esc(timeLabel(entry.deletedAt))}</small></div>
    <button type="button" data-restore="${esc(entry.id)}">恢复</button></div>`).join('');
  const choice = await showDialog('最近删除', rows || '<p class="dialog-warning">这里还没有删除的笔记或文件夹。</p>',null);
  if (!choice) return;
  await navigate(async () => {
    const item = await api('/api/trash/'+choice.restore+'/restore',{method:'POST'});
    await refreshState();
    state.folderId = item.kind === 'folder' ? item.originalId : item.folderId;
    const id = item.kind === 'note' ? item.originalId : state.notes.find(n=>n.folderId === state.folderId)?.id;
    state.note = id ? await api('/api/notes/'+id) : null;
    clearSearch(); render();
    toast('已恢复到原文件夹');
  });
}
async function moveNote() {
  const id = state.note?.id;
  if (!id) return;
  const choices = state.folders.filter(item => item.id !== state.note.folderId);
  if (!choices.length) { toast('先创建另一个文件夹'); return; }
  const values = await showDialog('移动笔记',`<label>目标文件夹<select name="folderId">${choices.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('')}</select></label>`,'移动笔记');
  if (!values) return;
  await navigate(async () => {
    if (state.note?.id !== id) return;
    state.note = await api('/api/notes/'+id, {method:'PATCH',body:{folderId:values.folderId,revision:state.note.revision}});
    await refreshState(); state.folderId = values.folderId; clearSearch(); render(); toast('笔记已移动');
  });
}
async function pinNote() {
  const id = state.note.id;
  await navigate(async () => {
    if (state.note?.id !== id) return;
    state.note = await api('/api/notes/'+id,{method:'PATCH',body:{pinned:!state.note.pinned,revision:state.note.revision}});
    await refreshState(); updateNavigation(true);
    toast(state.note.pinned ? '已置顶' : '已取消置顶');
  });
}
async function deleteNote() {
  if (!state.note || state.note.virtual || state.editorLockCount) return;
  const id = state.note.id, title = $('#note-title').value.trim() || '无标题';
  const confirmed = await showDialog('删除这篇笔记？',`<p class="dialog-warning">“${esc(title)}”和附件将移到「最近删除」，可随时恢复。</p>`, '确认删除', true);
  if (!confirmed) return;
  await navigate(async () => {
    if (state.note?.id !== id) return;
    const visible = visibleNotes(state), index = visible.findIndex(n => n.id === id);
    const next = visible[index+1] || visible[index-1];
    await api('/api/notes/'+id,{method:'DELETE',headers:state.note.revision ? {'If-Match':state.note.revision} : {}});
    state.note = null;
    await refreshState();
    state.matches = state.matches?.filter(n => n.id !== id);
    if (next) state.note = await api('/api/notes/'+next.id);
    state.mobilePane = 'notes';
    render(); toast('已移到最近删除');
  });
}
function folderMenu(button) {
  const folder = state.folders.find(item => item.id === button.dataset.id);
  showMenu(button, [
    {id:'rename',label:'重命名',icon:'edit',run:async () => {
      const values = await showDialog('重命名文件夹',`<label>文件夹名称<input name="name" maxlength="48" value="${esc(folder.name)}" required autofocus></label>`,'保存');
      if (!values) return;
      await api('/api/folders/'+folder.id,{method:'PATCH',body:{name:values.name.trim()}});
      await refreshState(); updateNavigation();
      if (state.note?.folderId === folder.id) $('.breadcrumbs span').textContent = values.name.trim();
    }},
    {separator:true},
    {id:'delete',label:'删除文件夹',icon:'trash',danger:true,run:async () => {
      const confirmed = await showDialog('删除文件夹？',`<p class="dialog-warning">“${esc(folder.name)}”和其中的 ${state.notes.filter(n => n.folderId === folder.id).length} 篇笔记会一起移到「最近删除」。</p>`,'确认删除',true);
      if (!confirmed) return;
      await navigate(async () => {
        await api('/api/folders/'+folder.id,{method:'DELETE'});
        if (state.note?.folderId === folder.id) state.note = null;
        if (state.folderId === folder.id) state.folderId = 'all';
        await refreshState();
        clearSearch();
        if (!state.note && state.notes.length) state.note = await api('/api/notes/'+state.notes[0].id);
        render(); toast('文件夹已移到最近删除');
      });
    }}
  ]);
}

function showMenu(anchor, items) { closeMenus(); anchor.setAttribute('aria-expanded','true'); const menu = document.createElement('div'); menu.className = 'popover menu-popover'; menu.innerHTML = items.map(item => item.separator ? '<div class="menu-separator"></div>' : `<button data-menu-id="${esc(item.id)}" class="${item.danger ? 'danger' : ''}">${icon(item.icon, 17)}<span>${esc(item.label)}</span>${item.hint ? `<small>${esc(item.hint)}</small>` : ''}</button>`).join(''); document.body.append(menu); const rect = anchor.getBoundingClientRect(); const left = Math.max(12, Math.min(rect.left, window.innerWidth - 230)); menu.style.left = `${left}px`; menu.style.top = `${Math.min(rect.bottom + 8, window.innerHeight - menu.offsetHeight - 12)}px`; menu.addEventListener('click', event => { const button = event.target.closest('[data-menu-id]'); if (!button) return; const item = items.find(item => item.id === button.dataset.menuId); closeMenus(); try { Promise.resolve(item?.run?.()).catch(error => toast(error.message, 'error')); } catch (error) { toast(error.message, 'error'); } }); setTimeout(armOutsideMenu, 0); }
function outsideMenu(event) { if (!event.target.closest('.popover')) closeMenus(); }
function armOutsideMenu() { document.addEventListener('click', outsideMenu); }
function closeMenus() { document.removeEventListener('click', outsideMenu); document.querySelectorAll('.popover').forEach(element => element.remove()); app.querySelectorAll('[aria-expanded=true]').forEach(button => button.setAttribute('aria-expanded', 'false')); }
async function handleAction(action, button) { try {
  if (button?.getAttribute?.('aria-expanded') === 'true' && $('.popover')) { closeMenus(); return; }
  if (state.editorLockCount && !(pendingNavigations && ['all','select-folder','select-note'].includes(action)) && !['appearance', 'usage', 'mobile-folders', 'mobile-notes'].includes(action)) { toast('正在处理笔记，请稍候'); return; }
  if (state.note?.virtual && ['note-menu', 'export-menu', 'layout', 'block-style-menu', 'insert-link', 'insert-image', 'insert-code', 'insert-table', 'delete-note'].includes(action)) { toast('请先采纳这篇新笔记草稿'); return; }
  if (action === 'summary-refresh') { button.disabled = true; try { const result = await refreshAllSummaries({ saveCurrent, refreshState, getState: () => state }); const failed = result.errors?.length || 0; toast(result.updatedNotes || result.updatedFolders ? `已更新 ${result.updatedNotes} 篇笔记、${result.updatedFolders} 个文件夹的摘要${failed ? `；${failed} 项失败，可再次点击重试` : ''}` : failed ? `${failed} 项摘要更新失败，请在 AI 面板查看详情` : '所有摘要均已是最新，无需调用 AI', failed ? 'error' : 'success'); if (result.usage) toast(`摘要用量：${usageText(result.usage)}`); } finally { button.disabled = false; } }
  if (action === 'usage') await openUsageHistory();
  if (action === 'delete-note') await deleteNote();
  if (action === 'agent-access') await manageAgentAccess();
  if (action === 'trash') await openTrash();
  if (action === 'clear-search') { $('#search').value=''; findNotes(''); $('#search').focus(); }
  if (action === 'focus-mode') focusMode();
  if (action === 'all') await loadNote(null,'all',true);
  if (action === 'select-folder') await loadNote(null,button.dataset.id,true);
  if (action === 'select-note') await loadNote(button.dataset.id);
  if (action === 'new-note') await createNote();
  if (action === 'new-folder') await createFolder();
  if (action === 'mobile-folders') { state.mobilePane = 'folders'; $('.shell').dataset.mobilePane = 'folders'; }
  if (action === 'mobile-notes') { state.mobilePane = 'notes'; $('.shell').dataset.mobilePane = 'notes'; }
  if (action === 'folder-menu') folderMenu(button);
  if (action === 'note-menu') showMenu(button, [{id:'pin', label:state.note?.pinned ? '取消置顶' : '置顶笔记', icon:'pin', run:pinNote}, { id: 'move', label: '移动到文件夹', icon: 'folder', run: moveNote }, { separator: true }, { id: 'delete', label: '删除笔记', icon: 'trash', danger: true, run: deleteNote }]);
  if (action === 'export-menu') showMenu(button, [{ id: 'markdown', label: 'Markdown 与附件', icon: 'file', hint: '.md / .zip', run: () => exportNote('markdown') }, { id: 'html', label: '独立 HTML 页面', icon: 'code', hint: '.html', run: () => exportNote('html') }, { id: 'pdf', label: 'PDF 文档', icon: 'download', hint: '打印', run: () => exportNote('pdf') }]);
  if (action === 'layout') showLayout(button);
  if (action === 'block-style-menu') showBlockStyleMenu(button);
  if (action === 'appearance') showAppearance(button);
  if (action === 'ai-open') launchAI({ target: button.dataset.aiTarget || 'auto', selection: selectedEditorRange() ? window.getSelection()?.toString() || '' : '' });
  if (action === 'insert-link') await insertLink();
  if (action === 'insert-image') {
    state.imageInsertionRange = selectedEditorRange();
    state.imageInsertionNoteId = state.note?.id || null;
    $('#image-input')?.click();
  }
  if (action === 'insert-code') await insertCode();
  if (action === 'insert-table') await insertTable();
} catch (error) { toast(error.message, 'error'); } }
const layoutControls = [
  { key: 'margin', label: '页边距', min: 40, max: 120, step: 1, choices: [[40, '紧凑'], [76, '舒适'], [110, '宽松']] },
  { key: 'lineHeight', label: '行间距', min: 1.3, max: 2.6, step: 0.1, choices: [[1.5, '紧凑'], [1.9, '舒适'], [2.3, '舒展']] },
  { key: 'fontSize', label: '正文字号', min: 13, max: 22, step: 1, choices: [[14, '小'], [15, '标准'], [18, '大']] },
  { key: 'paragraphSpacing', label: '段落间距', min: 0.5, max: 2, step: 0.1, choices: [[0.7, '紧凑'], [1.1, '标准'], [1.6, '宽松']] }
];
function layoutValue(key, value) { return key === 'margin' ? `${value} px` : key === 'fontSize' ? `${value} px` : `${Number(value).toFixed(1)}${key === 'paragraphSpacing' ? ' em' : ' 倍'}`; }
function updateLayoutControls(menu) {
  const layout = currentLayout();
  for (const control of layoutControls) {
    const range = menu.querySelector(`[data-layout="${control.key}"]`);
    if (range) range.value = layout[control.key];
    const output = menu.querySelector(`[data-layout-value="${control.key}"]`);
    if (output) output.textContent = layoutValue(control.key, layout[control.key]);
    for (const preset of menu.querySelectorAll(`[data-layout-preset="${control.key}"]`)) {
      const active = Number(preset.dataset.value) === layout[control.key];
      preset.classList.toggle('active', active);
      preset.setAttribute('aria-pressed', String(active));
    }
  }
}
function changeLayout(key, value, menu) {
  const control = layoutControls.find(item => item.key === key);
  if (!control) return;
  const number = Number(value);
  if (!Number.isFinite(number) || number < control.min || number > control.max) return;
  currentLayout()[key] = number;
  applyLayout();
  updateLayoutControls(menu);
  scheduleSave();
}
function showLayout(anchor) {
  closeMenus();
  anchor.setAttribute('aria-expanded', 'true');
  const menu = document.createElement('div');
  menu.className = 'popover layout-popover';
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', '当前笔记版式');
  menu.innerHTML = `<div class="layout-head"><div><strong>${icon('sliders', 17)} 页面版式</strong><small>只应用于这篇笔记 · 拖动即时预览</small></div><button class="layout-reset" type="button" data-layout-reset title="恢复默认版式">重置</button></div>${layoutControls.map(control => `<div class="layout-control"><div class="layout-control-head"><label for="layout-${control.key}">${control.label}</label><output data-layout-value="${control.key}"></output></div><input class="layout-range" id="layout-${control.key}" data-layout="${control.key}" type="range" min="${control.min}" max="${control.max}" step="${control.step}"><div class="layout-presets">${control.choices.map(([value, label]) => `<button type="button" data-layout-preset="${control.key}" data-value="${value}" aria-pressed="false">${label}</button>`).join('')}</div></div>`).join('')}`;
  document.body.append(menu);
  updateLayoutControls(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(12, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - menu.offsetHeight - 12))}px`;
  menu.addEventListener('input', event => { const range = event.target.closest('[data-layout]'); if (range) changeLayout(range.dataset.layout, range.value, menu); });
  menu.addEventListener('click', event => {
    const preset = event.target.closest('[data-layout-preset]');
    if (preset) changeLayout(preset.dataset.layoutPreset, preset.dataset.value, menu);
    if (event.target.closest('[data-layout-reset]')) { Object.assign(currentLayout(), layoutDefaults); applyLayout(); updateLayoutControls(menu); scheduleSave(); }
  });
  setTimeout(armOutsideMenu, 0);
}
function selectionTouchesDraft(range) {
  return !!range && [...($('#editor')?.querySelectorAll?.('.ai-inline-draft') || [])].some(node => range.intersectsNode(node));
}
function selectedEditorRange() {
  const selection = window.getSelection();
  const editor = $('#editor');
  if (!editor || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (selectionTouchesDraft(range)) return null;
  return editor.contains(range.startContainer) && editor.contains(range.endContainer) ? range.cloneRange() : null;
}
function currentBlockStyle() {
  const range = selectedEditorRange();
  const node = range?.startContainer;
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const block = element?.closest?.('p,h1,h2,h3,blockquote');
  return block && $('#editor')?.contains(block) ? block.localName : 'p';
}
function syncBlockStyleLabel() {
  const label = $('#block-style-label');
  for (const [name, cmd] of Object.entries({bold:'bold', italic:'italic', ul:'insertUnorderedList', ol:'insertOrderedList'})) {
    const button = document.querySelector('[data-command=' + name + ']');
    button?.setAttribute('aria-pressed',String(!!selectedEditorRange() && document.queryCommandState(cmd)));
  }
  if (label) label.textContent = { p: '正文', h1: '标题 1', h2: '标题 2', h3: '标题 3', blockquote: '引用' }[currentBlockStyle()];
}
function showBlockStyleMenu(anchor) {
  const range = selectedEditorRange();
  const active = currentBlockStyle();
  showMenu(anchor, [['p', '正文'], ['h1', '一级标题'], ['h2', '二级标题'], ['h3', '三级标题'], ['blockquote', '引用']].map(([style, label]) => ({ id: style, label: `${style === active ? '✓ ' : ''}${label}`, icon: style === 'blockquote' ? 'quote' : 'file', run: () => { if (range) restoreSelection(range); command(style); } })));
  anchor.setAttribute('aria-expanded', 'true');
}
function showAppearance(anchor) {
  closeMenus();
  anchor.setAttribute('aria-expanded','true');
  const themes = [['cream','奶油白','#f6f5f1'],['white','雪白','#ffffff'],['forest','森林','#dfe9df'],['ocean','海雾','#dceef1'],['rose','玫瑰','#f5dfe9'],['lavender','薰衣草','#e9e1f7'],['sepia','羊皮','#efe2cb'],['dark','夜墨','#263435'],['midnight','深海','#1b2d39'],['charcoal','炭金','#33332f']];
  const fonts = [['serif','宋体','永'],['sans','黑体','永'],['kaiti','楷体','永'],['fangsong','仿宋','永'],['rounded','圆润','永'],['mono','等宽','永']];
  const menu = document.createElement('div');
  menu.className = 'popover appearance-popover';
  menu.innerHTML = `<div class="appearance-head"><span>${icon('sun', 18)} 外观与偏好</span><small>为每一次书写挑选合适的氛围</small></div>
    <div class="appearance-section"><span class="option-label">主题 · 纯净背景</span><div class="theme-options">${themes.map(([value,label,color]) => `<button data-pref="theme" data-value="${value}" class="${state.preferences.theme === value ? 'active' : ''}"><i style="background:${color}"></i><span>${label}</span></button>`).join('')}</div></div>
    <div class="appearance-section"><span class="option-label">字体 · 使用 macOS 本机字库</span><div class="font-options">${fonts.map(([value,label,sample]) => `<button data-pref="font" data-value="${value}" class="${state.preferences.font === value ? 'active' : ''}"><b class="font-${value}">${sample}</b><span>${label}</span>${state.preferences.font === value ? icon('check', 15) : ''}</button>`).join('')}</div></div>
    <button type="button" class="appearance-ai-link" data-ai-settings>${icon('sparkle', 16)} AI 模型与摘要设置 ${icon('chevron', 15)}</button>
    ${state.agentAvailable ? `<button type="button" class="appearance-ai-link" data-agent-access>${icon('machine',16)} 本地 Agent 访问权限 ${icon('chevron',15)}</button>` : ''}`;
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - menu.offsetHeight - 12))}px`;
  menu.addEventListener('click', async event => {
    if (event.target.closest('[data-agent-access]')) { closeMenus(); manageAgentAccess().catch(error => toast(error.message,'error')); return; }
    if (event.target.closest('[data-ai-settings]')) { closeMenus(); openAISettings({ preferences: state.preferences, onSaved: value => { state.preferences = value; } }); return; }
    const button = event.target.closest('[data-pref]');
    if (!button) return;
    const pref = button.dataset.pref; const value = button.dataset.value;
    state.preferences[pref] = value;
    document.documentElement.dataset.themeSwitching = 'true';
    applyPreferences();
    setTimeout(() => delete document.documentElement.dataset.themeSwitching, 50);
    for (const option of menu.querySelectorAll('[data-pref="'+pref+'"]')) {
      option.classList.toggle('active',option === button);
      option.setAttribute('aria-pressed',String(option === button));
      if (pref === 'font') option.querySelector('svg')?.remove();
    }
    if (pref === 'font') button.insertAdjacentHTML('beforeend',icon('check',15));
    fitTitle();
    try { await api('/api/preferences', { method: 'PATCH', body: { [pref]: value } }); }
    catch (error) { toast(error.message, 'error'); }
  });
  setTimeout(armOutsideMenu, 0);
}
function restoreSelection(range) { $('#editor')?.focus(); if (range) { const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); } }
function insertHtml(html) { if (state.note?.virtual || state.editorLockCount) return; const selection = window.getSelection(); if (selection?.rangeCount && selectionTouchesDraft(selection.getRangeAt(0))) { toast('请先采纳或放弃圈选中的草稿'); return; } $('#editor')?.focus(); document.execCommand('insertHTML', false, html); scheduleSave(); }
async function insertLink() { if (!state.note) return; const editor = $('#editor');
  const range = selectedEditorRange(), selected = range?.toString() || '';
  const validTarget = () => editor === $('#editor') && !state.editorLockCount &&
    (!range || (editor.contains(range.startContainer) && editor.contains(range.endContainer) && range.toString() === selected));
  const values = await showDialog('插入链接', `<label>链接地址<input name="url" type="text" placeholder="https://example.com" required autofocus></label><label>显示文字 <span class="label-hint">插入文字链接时使用</span><input name="text" value="${esc(selected)}" placeholder="链接标题"></label><fieldset class="choice-field"><legend>插入方式</legend><label class="radio-card"><input type="radio" name="kind" value="link" checked><span>${icon('link', 18)} 文字链接<small>融入正文，轻盈简洁</small></span></label><label class="radio-card"><input type="radio" name="kind" value="card"><span>${icon('file', 18)} 预览卡片<small>展示标题和网页摘要</small></span></label></fieldset>`, '插入链接'); if (!values) return; const url = safeUrl(values.url); if (!url) { toast('请输入有效的链接地址', 'error'); return; } if (values.kind === 'card') { let preview = { url, title: values.text || new URL(url).hostname || url }; if (/^https?:/.test(url)) { try { preview = await api(`/api/link-preview?url=${encodeURIComponent(url)}`); } catch {} } if (values.text) preview.title = values.text;
    if (!validTarget()) return toast('插入位置已变化，已取消插入链接卡片');
    restoreSelection(range); insertHtml(`${cardHtml(preview)}<p><br></p>`); } else {
    if (!validTarget()) return toast('插入位置已变化，已取消插入链接');
    const text = values.text || selected || url; restoreSelection(range); insertHtml(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`); } }
async function insertCode() { if (!state.note) return; const range = selectedEditorRange(); const values = await showDialog('插入代码块', '<label>语言<select name="language"><option value="javascript">JavaScript</option><option value="typescript">TypeScript</option><option value="python">Python</option><option value="html">HTML</option><option value="css">CSS</option><option value="json">JSON</option><option value="text">纯文本</option></select></label><label>代码<textarea name="code" rows="7" placeholder="在这里粘贴或输入代码..." autofocus></textarea></label>', '插入代码'); if (!values) return; restoreSelection(range); insertHtml(`<pre data-language="${esc(values.language)}"><code>${esc(values.code || '// 在这里写代码')}</code></pre><p><br></p>`); }
async function insertTable() {
  if (!state.note || state.note.virtual || state.editorLockCount) return;
  let range = selectedEditorRange();
  const selected = range?.toString().trim() || '';
  const element = range?.startContainer.nodeType === 1 ? range.startContainer : range?.startContainer.parentElement;
  const parentTable = element?.closest('.note-table');
  const parsed = selected ? parseTable(selected) : null;
  if (parsed && parentTable?.dataset.mode === 'source') { $('#editor').dispatchEvent(new CustomEvent('table-control-action', { detail: { block: parentTable, action: 'toggle' } })); return; }
  if (parentTable) { range = document.createRange(); range.setStartAfter(parentTable); range.collapse(true); }
  if (parsed) { restoreSelection(range); insertHtml(`${tableHtml(parsed, inlineMarkdown)}<p><br></p>`); return; }
  const sourceSelection = selected.includes('|') && selected.includes('\n') ? selected : '';
  const values = await showDialog('插入表格', `<div class="table-insert-fields"><label>列数<input name="columns" type="number" min="2" max="20" value="3" required autofocus></label><label>正文行数<input name="rows" type="number" min="1" max="200" value="3" required></label></div><label>Markdown 表格 <span class="label-hint">可选，直接粘贴现有表格</span><textarea name="source" rows="6" placeholder="| 用途 | 占比 | 说明 |&#10;|---|---|---|&#10;| 阅读 | 60% | 重读上一章 |">${esc(sourceSelection)}</textarea></label><p class="table-insert-hint">${selected && !sourceSelection ? '选中文字将保留在第一格。' : ''}单元格可直接编辑。Tab 移到下一格，Enter 移到下一行；点击表格可切换原文、增加行列或删除。</p>`, selected ? '转换为表格' : '插入表格');
  if (!values) return;
  const columns = Number(values.columns), rows = Number(values.rows);
  if (!Number.isInteger(columns) || columns < 2 || columns > 20 || !Number.isInteger(rows) || rows < 1 || rows > 200) return toast('请输入有效的行列数量', 'error');
  const table = values.source.trim() ? parseTable(values.source) : blankTable(columns, rows);
  if (!table) return toast('请使用带表头和分隔行的 Markdown 表格，原文已保留', 'error');
  if (selected && !values.source.trim() && !sourceSelection) { table.rows[0][0] = selected.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, '<br>'); table.source = table.rows[0][0] ? [ `| ${table.header.join(' | ')} |`, `| ${table.align.map(() => '---').join(' | ')} |`, ...table.rows.map(row => `| ${row.join(' | ')} |`) ].join('\n') : table.source; }
  restoreSelection(range); insertHtml(`${tableHtml(table, inlineMarkdown)}<p><br></p>`);
}
function uploadImages(files, insertionRange = selectedEditorRange()) {
  if (!state.note) return Promise.resolve();
  const noteId = state.note.id;
  const task = async () => {
    const supported = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
    let firstInsert = true;
    for (const file of files) {
      if (!supported.includes(file.type)) { toast('支持 PNG、JPEG、GIF、WebP 和 AVIF 图片', 'error'); continue; }
      if (file.size > 15 * 1024 * 1024) { toast('图片不能超过 15 MB', 'error'); continue; }
      try {
        const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file); });
        const result = await api(`/api/notes/${noteId}/assets`, { method: 'POST', body: { name: file.name, dataUrl } });
        if (state.note?.id === noteId) {
          const editor = $('#editor');
          if (firstInsert && insertionRange && editor?.contains(insertionRange.startContainer) && editor.contains(insertionRange.endContainer)) restoreSelection(insertionRange);
          insertHtml(`<figure class="note-image" contenteditable="false" draggable="false" data-src="${esc(result.relativePath)}"><img src="${esc(result.url)}" alt="${esc(file.name)}" draggable="false"><figcaption>${esc(file.name)}</figcaption></figure><p><br></p>`);
          firstInsert = false;
        }
        toast('图片已插入');
      } catch (error) { toast(error.message, 'error'); }
    }
    if ($('#image-input')) $('#image-input').value = '';
  };
  state.uploadCount = (state.uploadCount || 0) + 1;
  state.uploadPromise = state.uploadPromise.then(task).finally(() => { state.uploadCount--; });
  return state.uploadPromise;
}
function onPaste(event) { if (state.note?.virtual || state.editorLockCount) { event.preventDefault(); return; } const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/')); if (files.length) { event.preventDefault(); uploadImages(files); return; } event.preventDefault(); const text = event.clipboardData?.getData('text/plain') || ''; const range = selectedEditorRange(); const element = range?.startContainer.nodeType === 1 ? range.startContainer : range?.startContainer.parentElement; if (!element?.closest('.note-table,pre') && containsTable(text)) insertHtml(markdownToHtml(text, state.note?.id)); else document.execCommand('insertText', false, text); }
function onDrop(event) { event.preventDefault(); const files = [...(event.dataTransfer?.files || [])].filter(file => file.type.startsWith('image/')); if (files.length) uploadImages(files); }
function command(name) {
  if (state.note?.virtual || state.editorLockCount) return;
  const selection = window.getSelection();
  if (selection?.rangeCount && selectionTouchesDraft(selection.getRangeAt(0))) { toast('请先采纳这段草稿，再修改它的格式'); return; }
  $('#editor')?.focus({ preventScroll: true });
  if (name === 'bold' || name === 'italic') document.execCommand(name);
  if (['p', 'h1', 'h2', 'h3', 'blockquote', 'quote'].includes(name)) document.execCommand('formatBlock', false, name === 'quote' ? 'blockquote' : name);
  if (name === 'ul') document.execCommand('insertUnorderedList');
  if (name === 'ol') document.execCommand('insertOrderedList');
  if (name === 'hr') document.execCommand('insertHorizontalRule');
  syncBlockStyleLabel();
  scheduleSave();
}
function nativeBridge() { return window.webkit?.messageHandlers?.native; }
async function saveOutput(name, content, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  if (nativeBridge()) {
    const base64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(blob); });
    return nativeBridge().postMessage({ action: 'saveFile', name, mimeType: type, base64 });
  }
  const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
  return { success: true };
}
function zipFiles(files) {
  const encoder = new TextEncoder(); const chunks = []; const central = []; let offset = 0;
  const crcTable = Array.from({ length: 256 }, (_, index) => { let value = index; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
  const crc32 = bytes => { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; };
  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name); const bytes = typeof content === 'string' ? encoder.encode(content) : content; const crc = crc32(bytes);
    const local = new Uint8Array(30 + nameBytes.length); const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(6, 0x0800, true); view.setUint32(14, crc, true); view.setUint32(18, bytes.length, true); view.setUint32(22, bytes.length, true); view.setUint16(26, nameBytes.length, true); local.set(nameBytes, 30);
    chunks.push(local, bytes);
    const record = new Uint8Array(46 + nameBytes.length); const dir = new DataView(record.buffer);
    dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true); dir.setUint16(8, 0x0800, true); dir.setUint32(16, crc, true); dir.setUint32(20, bytes.length, true); dir.setUint32(24, bytes.length, true); dir.setUint16(28, nameBytes.length, true); dir.setUint32(42, offset, true); record.set(nameBytes, 46);
    central.push(record); offset += local.length + bytes.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  const end = new Uint8Array(22); const footer = new DataView(end.buffer);
  footer.setUint32(0, 0x06054b50, true); footer.setUint16(8, files.length, true); footer.setUint16(10, files.length, true); footer.setUint32(12, centralSize, true); footer.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, end], { type: 'application/zip' });
}
async function exportMarkdown(name) {
  const markdown = editorMarkdown();
  const assets = [...new Set([...markdown.matchAll(/\]\((assets\/[-\w.]+)\)/g)].map(match => match[1]))];
  if (!assets.length) { const result = await saveOutput(`${name}.md`, markdown, 'text/markdown;charset=utf-8'); if (!result?.cancelled) toast('Markdown 已导出'); return; }
  const files = [['note.md', markdown]];
  for (const path of assets) { const response = await fetch(assetUrl(path)); if (!response.ok) throw new Error(`无法读取图片：${path}`); files.push([path, new Uint8Array(await response.arrayBuffer())]); }
  const result = await saveOutput(`${name}.zip`, zipFiles(files), 'application/zip');
  if (!result?.cancelled) toast('Markdown 和图片已打包导出');
}
async function standaloneHtml({ nativePDF = false } = {}) {
  const clampLayout = (value, fallback, min, max) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };
  const layout = currentLayout();
  const margin = clampLayout(layout.margin, layoutDefaults.margin, 40, 120);
  const lineHeight = clampLayout(layout.lineHeight, layoutDefaults.lineHeight, 1.3, 2.6);
  const fontSize = clampLayout(layout.fontSize, layoutDefaults.fontSize, 13, 22);
  const paragraphSpacing = clampLayout(layout.paragraphSpacing, layoutDefaults.paragraphSpacing, 0.5, 2);
  const fontFamily = {
    serif: '"Noto Serif SC","Songti SC","STSong",Georgia,serif',
    sans: '"Noto Sans SC","PingFang SC",-apple-system,sans-serif',
    mono: '"SFMono-Regular",Menlo,Consolas,monospace',
    kaiti: '"Kaiti SC","STKaiti","Songti SC",serif',
    fangsong: '"STFangsong","FangSong","Songti SC",serif',
    rounded: '"Hiragino Sans GB","PingFang SC",-apple-system,sans-serif',
  }[state.preferences.font] || '"Noto Serif SC","Songti SC","STSong",Georgia,serif';
  const clone = $('#editor').cloneNode(true);
  clone.querySelectorAll('.ai-inline-draft').forEach(node => node.remove());
  clone.querySelectorAll('.ai-draft-source,.block-control-selected').forEach(node => { node.classList.remove('ai-draft-source', 'block-control-selected'); });
  clone.querySelectorAll('[contenteditable]').forEach(node => node.removeAttribute('contenteditable'));
  clone.querySelectorAll('.note-table').forEach(node => { node.removeAttribute('data-source'); node.removeAttribute('data-canonical'); node.removeAttribute('data-align'); });
  clone.removeAttribute('contenteditable');
  clone.removeAttribute('spellcheck');
  clone.removeAttribute('data-placeholder');
  clone.removeAttribute('id');
  clone.querySelectorAll('.image-resize-selected').forEach(figure => figure.classList.remove('image-resize-selected'));
  clone.querySelectorAll('[data-merge-edge]').forEach(figure => figure.removeAttribute('data-merge-edge'));
  clone.querySelectorAll('.image-being-dragged').forEach(figure => figure.classList.remove('image-being-dragged'));
  for (const image of clone.querySelectorAll('img')) {
    if (!image.src) continue;
    try {
      const response = await fetch(image.src);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      image.src = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } catch {
      throw new Error('无法内嵌图片，请检查图片链接后重试导出。');
    }
  }
  clone.querySelectorAll('.link-card').forEach(card => {
    const url = safeUrl(card.dataset.url);
    if (!url) return;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.innerHTML = card.innerHTML;
    anchor.className = 'link-card';
    card.replaceWith(anchor);
  });
  const title = esc($('#note-title').value || '无标题');
  return `<!doctype html><html lang="zh-CN" class="${nativePDF ? 'native-pdf' : ''}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>
    *{box-sizing:border-box}html{background:#f5f3ed}body{max-width:850px;margin:64px auto;padding:55px ${margin}px 78px;color:#33433c;background:#fffefa;font-family:${fontFamily};font-size:${fontSize}px;line-height:${lineHeight};letter-spacing:.013em;overflow-wrap:anywhere;box-shadow:0 12px 38px #263a3610}
    .export-title{font-size:clamp(30px,2.8em,43px);line-height:1.4;margin:0 0 30px;color:#243932;letter-spacing:.025em}.editor-body h1,.editor-body h2,.editor-body h3{line-height:1.5;margin:1.5em 0 .65em;color:#243932}.editor-body h1{font-size:1.8em}.editor-body h2{font-size:1.4em}.editor-body h3{font-size:1.13em}
    p{margin:0 0 ${paragraphSpacing}em}ul,ol{padding-left:1.6em;margin:0 0 ${paragraphSpacing}em}li{padding-left:.2em}a{color:#327667;text-underline-offset:3px}img{max-width:100%;height:auto;border-radius:9px}figure{max-width:100%;margin:27px auto;text-align:center}figure[data-width] img{width:100%}figcaption{font:11px/1.6 -apple-system,sans-serif;color:#8c938e;margin-top:8px}.image-group{display:flex;gap:13px;max-width:100%;margin:27px 0;align-items:stretch}.image-group[data-direction=column]{flex-direction:column;align-items:center}.image-group[data-direction=row]>figure{flex:1 1 0;width:0!important;min-width:0;margin:0}.image-group[data-direction=column]>figure{margin:0}.image-group img{max-height:520px;object-fit:contain}.image-group[data-direction=row] img{width:100%}
    pre{padding:24px;border-radius:11px;background:#263a36;color:#e9f0e7;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.8 Menlo,Consolas,monospace}code{font-family:Menlo,Consolas,monospace}pre code{font-size:inherit}blockquote{border-left:3px solid #9db9a8;padding:2px 0 2px 18px;margin:1.5em 0;color:#64746a;font-style:italic}hr{border:0;border-top:1px solid #d8ddd6;margin:35px 0}
    .link-card{display:flex;align-items:center;gap:15px;padding:15px;margin:21px 0;border:1px solid #dce4da;border-radius:12px;text-decoration:none;color:inherit;font:13px/1.4 -apple-system,sans-serif}.link-card-mark{width:39px;height:39px;display:grid;place-items:center;color:#327667;background:#e5efe8;border-radius:10px;flex:none}.link-card-content{display:flex;flex-direction:column;gap:4px;min-width:0}.link-card-site{color:#579274;font-size:10px}.link-card-description{font-size:10px;color:#777}.link-card-content strong,.link-card-description{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .note-table{border:1px solid #d8e2db;border-radius:10px;overflow:hidden;margin:1.6em 0}.note-table table{width:100%;border-collapse:collapse;font-size:.94em;line-height:1.6}.note-table th,.note-table td{padding:11px 14px;border-bottom:1px solid #e2e8e1;border-right:1px solid #e2e8e1;vertical-align:top;overflow-wrap:anywhere}.note-table th{background:#e8f0e9;color:#416d5e;font-weight:600}.note-table tbody tr:nth-child(even){background:#f7f9f6}.note-table th:last-child,.note-table td:last-child{border-right:0}.note-table tr{break-inside:avoid}.note-table .table-source{background:#f5f6f3;color:#33433c;white-space:pre-wrap;margin:0;border-radius:0}.note-table .table-scroll{overflow:visible}
    @media(max-width:600px){body{margin:0;padding:32px min(${margin}px,8vw);box-shadow:none}}
    html.native-pdf,html.native-pdf body{background:#fff}html.native-pdf body{margin:0;max-width:none;padding:0;box-shadow:none}
    ${nativePDF ? '' : `@page{size:A4;margin:${margin}px}`}
    @media print{html,body{background:#fff}body{margin:0;max-width:none;padding:0;box-shadow:none}a{color:inherit}pre,.link-card,figure{break-inside:avoid}}
    </style></head><body><h1 class="export-title">${title}</h1>${clone.outerHTML}</body></html>`;
}
async function exportNote(kind) { if (!state.note || state.note.virtual) return; const popup = kind === 'pdf' && !nativeBridge() ? window.open('', '_blank') : null; try { await saveCurrent(); const name = ($('#note-title')?.value || '无标题').replace(/[\\/:*?"<>|]/g, '_'); if (kind === 'markdown') { await exportMarkdown(name); return; } const html = await standaloneHtml({ nativePDF: kind === 'pdf' && !!nativeBridge() }); if (kind === 'html') { const result = await saveOutput(`${name}.html`, html, 'text/html;charset=utf-8'); if (!result?.cancelled) toast('HTML 已导出'); return; } if (nativeBridge()) { const result = await nativeBridge().postMessage({ action: 'exportPDF', title: name, html, margin: currentLayout().margin }); if (!result?.cancelled) toast('PDF 已导出'); return; } if (popup) { let printed = false; const printOnce = () => { if (printed) return; printed = true; popup.focus(); popup.print(); }; popup.document.open(); popup.document.write(html); popup.document.close(); popup.onload = printOnce; setTimeout(() => { if (popup.document.readyState === 'complete') printOnce(); }, 500); toast('在打印窗口中选择“存储为 PDF”'); } else toast('请允许浏览器弹出打印窗口', 'error'); } catch (error) { popup?.close(); toast(error.message, 'error'); } }

app.addEventListener('click', event => { const commandButton = event.target.closest('[data-command]'); if (commandButton) { event.preventDefault(); command(commandButton.dataset.command); return; } const button = event.target.closest('[data-action]'); if (button) { event.preventDefault(); handleAction(button.dataset.action, button); } });
app.addEventListener('mousedown', event => { if (event.target.closest('.editor-toolbar button')) event.preventDefault(); });
function focusSearch() {
  if (modalOpen()) return;
  state.focusMode = false;
  updateFocusMode();
  if ($('.ai-panel') && getComputedStyle($('.notes-pane')).display === 'none') $('[data-ai-close]')?.click();
  state.mobilePane = 'notes'; $('.shell').dataset.mobilePane = 'notes';
  $('#search').focus(); $('#search').select();
}
function focusMode() {
  if (modalOpen()) return;
  state.focusMode = !state.focusMode;
  updateFocusMode();
  closeMenus();
  window.dispatchEvent(new Event('resize'));
}
function trigger(action) {
  const button = $('[data-action="'+action+'"]');
  if (!modalOpen() && button && !button.disabled) button.click();
}
app.addEventListener('input', event => {
  if (event.target.id === 'search' && !event.isComposing) findNotes(event.target.value);
});
app.addEventListener('compositionend',event => {
  if (event.target.id === 'search') findNotes(event.target.value);
});
document.addEventListener('selectionchange', () => {
  if (document.activeElement?.closest('#editor')) syncBlockStyleLabel();
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || modalOpen()) return;
  const key = event.key.toLowerCase(), mod = event.metaKey || event.ctrlKey;
  if (key === 'escape') {
    if ($('.popover')) { closeMenus(); return; }
    if (event.target.id === 'search') {
      event.preventDefault(); $('#search').value = ''; findNotes(''); $('#editor')?.focus(); return;
    }
    if ($('.ai-panel') && !event.target.closest('#editor')) { $('[data-ai-close]')?.click(); return; }
    if (state.focusMode && !$('.block-control-selected,.image-resize-selected,.selection-toolbar:not([hidden])')) focusMode();
    return;
  }
  const row = event.target.closest('.note-list-item');
  if ((event.target.id === 'search' || row) && ['arrowdown','arrowup','enter'].includes(key)) {
    const target = row ? (key === 'arrowdown' ? row.nextElementSibling : key === 'arrowup' ? row.previousElementSibling : row) : $('.note-list-item');
    event.preventDefault();
    if (!target && key === 'arrowup') $('#search').focus();
    else if (key === 'enter') target?.click();
    else target?.focus();
    return;
  }
  if (!mod) return;
  if (key === 's') { event.preventDefault(); saveCurrent().catch(()=>{}); }
  if (event.target.closest('.ai-panel,.image-caption-editor')) return;
  if ((event.shiftKey && key === 'f') || key === 'k') {
    event.preventDefault();
    if (key === 'k' && document.activeElement?.closest('#editor')) trigger('insert-link'); else focusSearch();
  }
  if (key === '0') { event.preventDefault(); focusMode(); }
  if (key === ',') { event.preventDefault(); trigger('appearance'); }
  if (key === 'n') { event.preventDefault(); trigger(event.shiftKey ? 'new-folder' : 'new-note'); }
});
let refreshing = false;
async function pullAgentChanges() {
  if (!state.agentAvailable || state.uploadCount || refreshing || document.hidden || state.editorLockCount || pendingNavigations || modalOpen() || isComposing) return;
  refreshing = true;
  try {
    const {agentVersion} = await api('/api/changes');
    if (agentVersion === state.agentVersion) return;
    if (state.saveTimer || pendingNavigations || state.editorLockCount || modalOpen() || isComposing) return;
    await state.saveQueue;
    const note = state.note;
    const data = await api('/api/state');
    const listed = data.notes.find(n => n.id === note?.id);
    const changed = note && !note.virtual && listed?.revision !== note.revision;
    const fresh = changed && listed ? await api('/api/notes/'+note.id) : null;
    if (state.note !== note || state.uploadCount || pendingNavigations || state.editorLockCount || modalOpen() || isComposing || state.saveTimer || $('.image-caption-editor:not([hidden])')) return;
    if (changed && (editorMarkdown() !== state.editorBaselineMarkdown || ($('#note-title').value.trim() || '无标题') !== note.title || !sameLayout(currentLayout(), note.layout))) return;
    state.folders = data.folders; state.notes = data.notes;
    state.agentVersion = agentVersion;
    if (changed) {
      state.note = fresh;
      if (fresh && state.folderId !== 'all') state.folderId = fresh.folderId;
      render();
      toast(fresh ? '已同步 Agent 的修改' : '这篇笔记已移到最近删除');
    } else {
      updateNavigation();
      if (note) $('.breadcrumbs span').textContent = state.folders.find(f=>f.id === note.folderId)?.name || '笔记';
    }
  } catch { /* Retry after the next active polling interval. */ }
  finally { refreshing = false; }
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && state.saveTimer) saveCurrent().catch(() => {}); });
window.addEventListener('pagehide', () => { if (!state.note || state.note.virtual) return; const title = $('#note-title')?.value.trim() || '无标题'; const markdown = editorMarkdown(); const changes = {}; if (title !== state.note.title) changes.title = title; if (markdown !== (state.editorBaselineMarkdown ?? state.note.markdown)) changes.markdown = markdown; const layout = { ...currentLayout() }; if (!sameLayout(layout, state.note.layout || layoutDefaults)) changes.layout = layout; if (!Object.keys(changes).length) return; const body = JSON.stringify({...changes,revision:state.note.revision}); if (body.length < 60000) fetch(`/api/notes/${state.note.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {}); });
window.flushNotes = async () => { await navigation; await saveCurrent(); if (state.saveTimer) await saveCurrent(); };
window.notesCommands = {
  focusMode, search:focusSearch, appearance:()=>trigger('appearance'),
  newNote: () => trigger('new-note'),
  newFolder: () => createFolder().catch(error => toast(error.message, 'error')),
  save: () => saveCurrent().catch(() => {})
};

const welcomeText = `## 欢迎来到纸间

在左侧创建文件夹，按 ⌘N 新建笔记。在标题后按回车，就能开始写正文。

### 编辑与整理

- 选中文字，可以设置标题、引用，或让 AI 补充一段
- 把图片拖进正文，点击调整大小和图注
- 按 ⇧⌘F 搜索标题和正文，按 ⌘0 进入专注模式
- 删除的内容可以从左下角的「最近删除」恢复

### 本地笔记库

每篇笔记单独保存在「文稿 / Zhijian」中。你可以导出 Markdown、HTML 和 PDF，也可以在「外观与偏好」管理本地 Agent 的访问权限。
`;

async function boot() {
  try {
    await refreshState();
    if (!state.folders.length && !state.notes.length && !(await api('/api/trash')).entries?.length) {
      const folder = await api('/api/folders', { method:'POST', body:{name:'我的笔记'} });
      state.note = await api('/api/notes', {
        method:'POST', body:{folderId:folder.id, title:'欢迎来到纸间', markdown:welcomeText}
      });
      state.folderId = folder.id;
      await refreshState();
    } else if (state.notes.length) {
      state.note = await api('/api/notes/' + state.notes[0].id);
      state.folderId = state.note.folderId;
    }
    render();
    if (state.agentAvailable) {
      api('/api/ui-ready',{method:'POST'}).catch(()=>{});
      setInterval(pullAgentChanges, 1800);
      window.addEventListener('focus',pullAgentChanges);
    }
  } catch (error) {
    app.innerHTML = `<div class="fatal"><div class="brand-mark">${icon('book',24)}</div>
      <h1>纸间暂时无法打开</h1><p>${esc(error.message)}</p><button>重新尝试</button></div>`;
    $('.fatal button').addEventListener('click',()=>location.reload());
  }
}
boot();
