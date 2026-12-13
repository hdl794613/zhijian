const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const TABLE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 4v16"/></svg>';

export function splitTableRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (/(?<!\\)\|\s*$/.test(text)) text = text.replace(/\|\s*$/, '');
  const cells = []; let cell = '', escaped = false, ticks = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (escaped) { cell += char; escaped = false; continue; }
    if (char === '\\') { cell += char; escaped = true; continue; }
    if (char === '`') {
      let length = 1; while (text[i + length] === '`') length++;
      ticks = ticks === length ? 0 : ticks === 0 ? length : ticks;
      cell += '`'.repeat(length); i += length - 1; continue;
    }
    if (char === '|' && !ticks) { cells.push(cell.trim()); cell = ''; }
    else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}
export function parseTableAt(lines, start = 0) {
  if (!lines[start]?.includes('|') || !lines[start + 1]?.includes('|')) return null;
  const header = splitTableRow(lines[start]), separator = splitTableRow(lines[start + 1]);
  if (header.length < 2 || header.length > 20 || separator.length !== header.length || separator.some(cell => !/^:?-{3,}:?$/.test(cell))) return null;
  const align = separator.map(cell => cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left');
  const rows = []; let end = start + 2;
  while (end < lines.length && lines[end].trim() && lines[end].includes('|')) {
    const cells = splitTableRow(lines[end]);
    if (cells.length > header.length || rows.length >= 200) return null;
    rows.push(Array.from({ length: header.length }, (_, i) => cells[i] || '')); end++;
  }
  return { header, rows, align, source: lines.slice(start, end).join('\n'), end };
}
export function parseTable(source) {
  const lines = String(source).trim().replace(/\r\n/g, '\n').split('\n');
  const table = parseTableAt(lines);
  return table && table.end === lines.length ? table : null;
}
export function containsTable(source) {
  const lines = String(source).replace(/\r\n/g, '\n').split('\n'); let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i])) { fenced = !fenced; continue; }
    if (!fenced && parseTableAt(lines, i)) return true;
  }
  return false;
}
const separator = align => align === 'center' ? ':---:' : align === 'right' ? '---:' : '---';
export function tableMarkdown(table) {
  const row = values => `| ${values.join(' | ')} |`;
  return [row(table.header), row(table.align.map(separator)), ...table.rows.map(row)].join('\n');
}
export function tableHtml(table, inlineMarkdown, mode = 'table') {
  if (mode === 'source') return `<div class="note-table" contenteditable="false" data-mode="source"><pre class="table-source" contenteditable="true" spellcheck="false">${escape(table.source)}</pre></div>`;
  const content = value => value.split(/<br\s*\/?\s*>/i).map(part => inlineMarkdown(part.replace(/\\\|/g, '|'))).join('<br>');
  const cell = (value, tag, i) => `<${tag} contenteditable="true" style="text-align:${table.align[i]}">${content(value) || '<br>'}</${tag}>`;
  return `<div class="note-table" contenteditable="false" data-mode="table" data-source="${escape(table.source)}" data-canonical="${escape(tableMarkdown(table))}" data-align="${escape(JSON.stringify(table.align))}"><div class="table-scroll"><table><thead><tr>${table.header.map((value, i) => cell(value, 'th', i)).join('')}</tr></thead><tbody>${table.rows.map(row => `<tr>${row.map((value, i) => cell(value, 'td', i)).join('')}</tr>`).join('')}</tbody></table></div></div>`;
}
export function readTable(block, inlineToMarkdown) {
  if (block.dataset.mode === 'source') return block.querySelector('.table-source')?.textContent?.replace(/\u00a0/g, ' ') || '';
  const rows = [...block.querySelectorAll('tr')].map(row => [...row.cells].map(cell => inlineToMarkdown(cell).trim().replace(/\n/g, '<br>').replace(/(?<!\\)\|/g, '\\|')));
  if (!rows.length) return '';
  let align; try { align = JSON.parse(block.dataset.align); } catch { align = []; }
  const markdown = tableMarkdown({ header: rows[0], rows: rows.slice(1), align: rows[0].map((_, i) => align[i] || 'left') });
  return markdown === block.dataset.canonical ? block.dataset.source : markdown;
}
export function serializeTable(block, inlineToMarkdown) {
  const markdown = readTable(block, inlineToMarkdown);
  return block.dataset.mode === 'source' ? `:::table-source\n${markdown}\n:::` : markdown;
}
export function blankTable(columns = 3, rows = 3) {
  const table = { header: Array.from({ length: columns }, (_, i) => `列 ${i + 1}`), align: Array(columns).fill('left'), rows: Array.from({ length: rows }, () => Array(columns).fill('')) };
  table.source = tableMarkdown(table); return table;
}

export function installTableEditing({ editor, inlineMarkdown, inlineToMarkdown, onChange, onError }) {
  const fallbackUndo = [], fallbackRedo = [];
  const snapshot = () => { const clone = editor.cloneNode(true); clone.querySelectorAll('.block-control-selected').forEach(node => node.classList.remove('block-control-selected')); return clone.innerHTML; };
  function replace(block, table, mode) {
    const before = snapshot();
    const html = tableHtml(table, inlineMarkdown, mode);
    // Native insertHTML normalises nested editable table/source fragments and
    // can discard a final row. Replace the complete component as one locally
    // undoable transaction, keeping its Markdown and surrounding prose intact.
    editor.focus({ preventScroll: true }); window.getSelection()?.removeAllRanges();
    const fragment = document.createRange().createContextualFragment(html); block.replaceWith(fragment);
    fallbackUndo.push({ before, after: snapshot() }); if (fallbackUndo.length > 20) fallbackUndo.shift();
    fallbackRedo.length = 0;
    onChange(); editor.dispatchEvent(new CustomEvent('block-control-deleted'));
  }
  function action(event) {
    const { block, action } = event.detail;
    if (editor.contentEditable === 'false' || !editor.contains(block) || block.closest('.ai-inline-draft')) return;
    const source = readTable(block, inlineToMarkdown), table = parseTable(source);
    if (!table) { onError('原文暂时不是完整的 Markdown 表格，请保留表头和分隔行后再切换'); return; }
    if (action === 'toggle') replace(block, table, block.dataset.mode === 'source' ? 'table' : 'source');
    if (action === 'row') { if (table.rows.length >= 200) return onError('单个表格最多支持 200 行'); table.rows.push(Array(table.header.length).fill('')); table.source = tableMarkdown(table); replace(block, table, 'table'); }
    if (action === 'column') { if (table.header.length >= 20) return onError('单个表格最多支持 20 列'); table.header.push(`列 ${table.header.length + 1}`); table.align.push('left'); table.rows.forEach(row => row.push('')); table.source = tableMarkdown(table); replace(block, table, 'table'); }
  }
  function keyboard(event) {
    if (editor.contentEditable === 'false' || event.isComposing || event.target.closest('.ai-inline-draft')) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      const from = event.shiftKey ? fallbackRedo : fallbackUndo, to = event.shiftKey ? fallbackUndo : fallbackRedo, entry = from.at(-1);
      if (entry && snapshot() === (event.shiftKey ? entry.before : entry.after)) { event.preventDefault(); event.stopImmediatePropagation(); editor.innerHTML = event.shiftKey ? entry.after : entry.before; from.pop(); to.push(entry); onChange(); editor.dispatchEvent(new CustomEvent('block-control-deleted')); }
      return;
    }
    const selection = window.getSelection(), node = selection?.anchorNode;
    const element = node?.nodeType === 1 ? node : node?.parentElement, cell = element?.closest('th,td');
    const block = cell?.closest('.note-table');
    if (!block || !editor.contains(block) || block.closest('.ai-inline-draft')) return;
    if (event.key === 'Tab' || event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation();
      const cells = [...block.querySelectorAll('th,td')], index = cells.indexOf(cell), columns = block.querySelector('tr').cells.length;
      let next = cells[index + (event.key === 'Enter' ? columns : event.shiftKey ? -1 : 1)];
      if (!next && !event.shiftKey) {
        const table = parseTable(readTable(block, inlineToMarkdown));
        if (!table || table.rows.length >= 200) return;
        const all = [...editor.querySelectorAll('.note-table')], blockIndex = all.indexOf(block);
        table.rows.push(Array(columns).fill('')); table.source = tableMarkdown(table); replace(block, table, 'table');
        next = editor.querySelectorAll('.note-table')[blockIndex]?.querySelectorAll('th,td')[index + (event.key === 'Enter' ? columns : 1)];
      }
      if (next) { next.focus({ preventScroll: true }); const range = document.createRange(); range.selectNodeContents(next); range.collapse(false); selection.removeAllRanges(); selection.addRange(range); }
    }
  }
  editor.addEventListener('table-control-action', action);
  editor.addEventListener('keydown', keyboard, true);
  return () => { editor.removeEventListener('table-control-action', action); editor.removeEventListener('keydown', keyboard, true); };
}
