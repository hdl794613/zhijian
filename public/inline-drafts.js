const glyph = name => `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${name === 'check' ? '<path d="m5 12 4 4L19 6"/>' : '<path d="m6 6 12 12M18 6 6 18"/>'}</svg>`;

export function isDraftNode(node) {
  return node?.nodeType === 1 && !!node.classList?.contains('ai-inline-draft');
}

export function draftVisibleForNote(change, note) {
  return change.action === 'create' ? note?.draftChangeId === change.changeId : change.noteId === note?.id;
}

// Preview nodes live in the document, but never enter its saved Markdown or exports.
export function mountInlineDrafts({ editor, note, changes, markdownToHtml, blockToMarkdown, onAccept, onDiscard }) {
  if (!editor) return () => {};
  const previews = [];
  const highlights = new Set();
  const sourceBlocks = () => [...editor.childNodes].filter(node => !isDraftNode(node));
  const findAnchor = text => {
    if (!text) return [];
    const nodes = sourceBlocks();
    const parts = nodes.map(blockToMarkdown);
    const documentText = parts.join('\n\n');
    const start = documentText.indexOf(text);
    if (start >= 0) {
      const end = start + text.length;
      let offset = 0;
      return nodes.filter((node, index) => {
        const overlaps = offset < end && offset + parts[index].length > start;
        offset += parts[index].length + 2;
        return overlaps;
      });
    }
    // A plain-text selection may omit Markdown marks. Locate its containing block.
    const container = document.createElement('div');
    container.innerHTML = markdownToHtml(text, note.id);
    const plain = (container.textContent || text).trim();
    return nodes.filter(node => plain && node.textContent?.includes(plain));
  };

  for (const change of changes.filter(item => draftVisibleForNote(item, note))) {
    const preview = document.createElement('section');
    preview.className = 'ai-inline-draft';
    preview.dataset.changeId = change.changeId;
    preview.setAttribute('contenteditable', 'false');
    preview.setAttribute('role', 'region');
    preview.setAttribute('aria-label', '待采纳的 AI 灵感草稿');
    preview.tabIndex = -1;
    const label = { append: '追加灵感', insert: '插入灵感', replace: '替换全文', replace_selection: '替换圈选', create: '新笔记草稿' }[change.action] || '灵感草稿';
    preview.innerHTML = `<div class="ai-draft-meta"><span>✦ ${label} · 待采纳</span><div class="ai-draft-actions" role="group" aria-label="草稿操作"><button type="button" data-draft-discard title="放弃这段草稿" aria-label="放弃这段草稿">${glyph('close')}</button><button type="button" data-draft-accept title="采纳并写入正文" aria-label="采纳并写入正文">${glyph('check')}</button></div></div><div class="ai-draft-content">${markdownToHtml(change.markdown, note.id)}</div><p class="ai-draft-error" role="alert" hidden></p>`;
    // Nested editable table cells must never override the draft's read-only parent.
    preview.querySelectorAll('[contenteditable]').forEach(node => node.setAttribute('contenteditable', 'false'));
    const blocks = sourceBlocks();
    const anchor = findAnchor(change.action === 'replace_selection' ? change.selectedText : change.anchorText);
    if (change.action === 'replace') {
      editor.insertBefore(preview, blocks[0] || null);
      blocks.filter(node => node.nodeType === 1).forEach(node => { node.classList.add('ai-draft-source'); highlights.add(node); });
    } else if (anchor.length) {
      const before = change.action === 'insert' && change.position === 'before';
      editor.insertBefore(preview, before ? anchor[0] : anchor.at(-1).nextSibling);
      if (change.action === 'replace_selection') anchor.filter(node => node.nodeType === 1).forEach(node => { node.classList.add('ai-draft-source'); highlights.add(node); });
    } else editor.append(preview);
    const act = async (callback, button) => {
      if (preview.dataset.pending) return;
      preview.dataset.pending = 'true';
      const buttons = [...preview.querySelectorAll('button')];
      buttons.forEach(item => { item.disabled = true; });
      const error = preview.querySelector('.ai-draft-error');
      error.hidden = true;
      preview.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-label', '正在处理草稿');
      try { await callback(change.changeId); }
      catch (failure) { error.textContent = failure.message || '草稿暂时无法处理，请重试。'; error.hidden = false; }
      finally {
        delete preview.dataset.pending;
        preview.removeAttribute('aria-busy');
        buttons.forEach(item => { item.disabled = false; });
        button.setAttribute('aria-label', button.hasAttribute('data-draft-accept') ? '采纳并写入正文' : '放弃这段草稿');
      }
    };
    const accept = preview.querySelector('[data-draft-accept]');
    const discard = preview.querySelector('[data-draft-discard]');
    accept.addEventListener('click', () => act(onAccept, accept));
    discard.addEventListener('click', () => act(onDiscard, discard));
    previews.push(preview);
  }
  return () => {
    previews.forEach(node => node.remove());
    highlights.forEach(node => node.classList.remove('ai-draft-source'));
  };
}
