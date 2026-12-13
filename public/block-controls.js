const COMPONENTS = '.note-table,figure.note-image,.image-group,hr,.link-card,pre,blockquote,ul,ol,[contenteditable="false"]';
const ATOMIC_COMPONENTS = 'figure.note-image,.image-group,hr,.link-card,[contenteditable="false"]';
const OTHER_CONTROLS = '.image-resize-toolbar,.image-resize-handle,.image-caption-editor,.selection-toolbar';
const ICONS = {
  trash: '<path d="M3 6h18m-2 0-1 15H6L5 6m3 0V4h8v2M10 10v7m4-7v7"/>',
  external: '<path d="M14 3h7v7M10 14 21 3M21 13v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h7"/>',
};
const svg = name => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
const elementFor = node => node?.nodeType === 1 ? node : node?.parentElement;
const protectedDraft = node => !!elementFor(node)?.closest('.ai-inline-draft');
const isFormField = node => !!elementFor(node)?.closest('input,textarea,select,[role="textbox"]');

/**
 * Component controls live outside the document, so they cannot enter Markdown.
 * Atomic components need one Backspace/Delete to select, a second to remove.
 * Text inside code blocks, quotations and lists retains normal editing behavior.
 */
export function installBlockControls({ editor, onChange }) {
  if (!(editor instanceof HTMLElement)) throw new TypeError('editor must be an HTMLElement');
  if (typeof onChange !== 'function') throw new TypeError('onChange callback is required');
  const doc = editor.ownerDocument;
  const view = doc.defaultView;
  const toolbar = doc.createElement('div');
  toolbar.className = 'block-controls-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '组件工具');
  toolbar.hidden = true;
  toolbar.innerHTML = `<button type="button" class="block-controls-label" data-block-select title="选中整个组件"><span></span></button><button type="button" data-block-open title="打开链接" aria-label="打开链接" hidden>${svg('external')}</button><button type="button" data-table-action="toggle" hidden>显示原文</button><button type="button" data-table-action="row" hidden>＋ 行</button><button type="button" data-table-action="column" hidden>＋ 列</button><span class="block-controls-divider" aria-hidden="true"></span><button type="button" class="block-controls-delete" data-block-delete aria-label="删除组件" title="删除组件 · Backspace / Delete">${svg('trash')}<span>删除</span></button>`;
  doc.body.append(toolbar);

  let selected = null;
  let armed = false;
  let frame = 0;
  let disposed = false;
  let resizeObserver = null;
  // Native delete is preferred. This is used only if WKWebView refuses it.
  const fallbackUndo = [];
  const fallbackRedo = [];

  function componentFor(node) {
    const element = elementFor(node);
    if (!element || protectedDraft(element)) return null;
    const block = element.closest('.note-table') || element.closest(COMPONENTS);
    return block && block !== editor && editor.contains(block) ? block : null;
  }

  function nameFor(block) {
    if (block.matches('.note-table')) return '表格';
    if (block.matches('figure.note-image')) return '图片';
    if (block.matches('.image-group')) return '图片组合';
    return ({ HR: '分隔线', PRE: '代码块', BLOCKQUOTE: '引用', UL: '列表', OL: '列表' })[block.tagName] || (block.matches('.link-card') ? '链接卡片' : '组件');
  }

  function notifySelection(block) {
    editor.dispatchEvent(new CustomEvent('block-control-selection', { detail: { block } }));
  }

  function clearSelection({ notify = true } = {}) {
    selected?.classList.remove('block-control-selected');
    selected = null;
    armed = false;
    toolbar.hidden = true;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (notify) notifySelection(null);
  }

  function select(block, { explicit = false, keyboard = false } = {}) {
    if (!block || !editor.contains(block) || protectedDraft(block)) return;
    if (selected !== block) {
      clearSelection({ notify: false });
      selected = block;
      selected.classList.add('block-control-selected');
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(schedulePosition);
        resizeObserver.observe(block);
        resizeObserver.observe(editor);
      }
    }
    armed = explicit || !block.matches('.note-table') && block.matches(ATOMIC_COMPONENTS);
    toolbar.dataset.keyboard = String(keyboard);
    toolbar.querySelector('[data-block-select] span').textContent = nameFor(block);
    toolbar.querySelector('[data-block-delete]').setAttribute('aria-label', `删除${nameFor(block)}`);
    toolbar.querySelector('[data-block-open]').hidden = !block.matches('.link-card');
    toolbar.querySelectorAll('[data-table-action]').forEach(button => { button.hidden = !block.matches('.note-table') || button.dataset.tableAction !== 'toggle' && block.dataset.mode === 'source'; });
    toolbar.querySelector('[data-table-action="toggle"]').textContent = block.dataset.mode === 'source' ? '显示表格' : '显示原文';
    if (armed) {
      // The image module opens its caption input during the same click event.
      // Keep that input's focus when selecting the surrounding image controls.
      if (!doc.activeElement?.closest?.('.image-caption-editor')) editor.focus({ preventScroll: true });
      // A visual component selection must not leave an unrelated text selection.
      view.getSelection()?.removeAllRanges();
    }
    notifySelection(block);
    position();
  }

  function position() {
    frame = 0;
    if (!selected?.isConnected || !editor.contains(selected)) {
      if (selected) clearSelection();
      return;
    }
    const rect = selected.getBoundingClientRect();
    const scroller = editor.closest('.editor-scroll')?.getBoundingClientRect();
    const viewport = view.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const right = left + (viewport?.width || view.innerWidth);
    const bottom = top + (viewport?.height || view.innerHeight);
    const visibleTop = Math.max(top, scroller?.top ?? top);
    const visibleBottom = Math.min(bottom, scroller?.bottom ?? bottom);
    const visibleLeft = Math.max(left, scroller?.left ?? left);
    const visibleRight = Math.min(right, scroller?.right ?? right);
    const visible = rect.width > 0 && rect.bottom >= visibleTop && rect.top <= visibleBottom && rect.right >= visibleLeft && rect.left <= visibleRight;
    toolbar.hidden = !visible;
    if (!visible) return;
    const inset = 8;
    const width = toolbar.offsetWidth;
    const height = toolbar.offsetHeight;
    // Image sizing controls sit above the image; deletion sits inside its corner.
    const image = selected.matches('figure.note-image,.image-group');
    const desiredTop = image ? rect.top + inset : rect.top - height - inset;
    const toolbarTop = desiredTop < visibleTop + inset ? Math.max(rect.top + inset, visibleTop + inset) : desiredTop;
    toolbar.style.left = `${Math.round(Math.max(visibleLeft + inset, Math.min(rect.right - width - (image ? inset : 0), visibleRight - width - inset)))}px`;
    toolbar.style.top = `${Math.round(Math.max(top + inset, Math.min(toolbarTop, visibleBottom - height - inset)))}px`;
  }

  function schedulePosition() {
    if (disposed || frame) return;
    frame = view.requestAnimationFrame(position);
  }

  function cleanSnapshot() {
    const clone = editor.cloneNode(true);
    clone.querySelectorAll('.block-control-selected,.image-resize-selected,.image-being-dragged').forEach(node => {
      node.classList.remove('block-control-selected', 'image-resize-selected', 'image-being-dragged');
      if (!node.className) node.removeAttribute('class');
    });
    clone.querySelectorAll('[data-merge-edge]').forEach(node => node.removeAttribute('data-merge-edge'));
    return clone.innerHTML;
  }

  function pathFor(node) {
    const path = [];
    while (node && node !== editor) {
      const parent = node.parentNode;
      if (!parent) return null;
      path.unshift(Array.prototype.indexOf.call(parent.childNodes, node));
      node = parent;
    }
    return node === editor ? path : null;
  }

  function nodeAt(path) {
    return path?.reduce((node, index) => node?.childNodes[index], editor) || null;
  }

  function safeCaret(parent, index) {
    const range = doc.createRange();
    if (parent?.isConnected && editor.contains(parent)) range.setStart(parent, Math.min(index, parent.childNodes.length));
    else range.selectNodeContents(editor);
    range.collapse(true);
    const selection = view.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    editor.focus({ preventScroll: true });
  }

  function removeSelected() {
    if (editor.contentEditable === 'false' || !selected || !editor.contains(selected) || protectedDraft(selected)) return;
    let block = selected;
    const before = cleanSnapshot();
    const group = block.matches('figure.note-image') && block.parentElement?.matches('.image-group') ? block.parentElement : null;
    const remaining = group ? [...group.children].filter(node => node.matches('figure.note-image') && node !== block) : [];
    let target = group || block;
    let replacement = doc.createElement('p');
    replacement.innerHTML = '<br>';
    if (group && remaining.length === 1) replacement = remaining[0].cloneNode(true);
    else if (group && remaining.length > 1) {
      replacement = group.cloneNode(true);
      const childIndex = Array.prototype.indexOf.call(group.childNodes, block);
      replacement.childNodes[childIndex].remove();
    }
    replacement?.classList.remove('block-control-selected', 'image-resize-selected');
    replacement.querySelectorAll('.block-control-selected,.image-resize-selected').forEach(node => node.classList.remove('block-control-selected', 'image-resize-selected'));
    const path = pathFor(target);
    const parentPath = pathFor(target.parentNode);
    const index = Array.prototype.indexOf.call(target.parentNode.childNodes, target);
    const range = doc.createRange();
    range.selectNode(target);
    editor.focus({ preventScroll: true });
    const selection = view.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    clearSelection();
    try {
      if (typeof doc.execCommand === 'function') {
        // WebKit/Chromium's native delete can merge paragraphs on either side
        // of an image. A blank paragraph preserves both prose blocks and their
        // styles while retaining one native undo transaction.
        doc.execCommand('insertHTML', false, replacement.outerHTML);
      }
    } catch { /* The local undo fallback below also supports restricted WebViews. */ }

    const nativeRemoved = !editor.contains(target);
    if (!nativeRemoved) {
      // A failed native command can alter surrounding markup. Restore its input
      // before applying the fallback, so removal never consumes nearby prose.
      if (cleanSnapshot() !== before) {
        editor.innerHTML = before;
        target = nodeAt(path);
      }
      if (!target?.isConnected) return;
      target.replaceWith(replacement);
      if (!editor.childNodes.length) editor.innerHTML = '<p><br></p>';
      const after = cleanSnapshot();
      fallbackUndo.push({ before, after, parentPath, index });
      if (fallbackUndo.length > 30) fallbackUndo.shift();
    }
    fallbackRedo.length = 0;
    if (!editor.childNodes.length) editor.innerHTML = '<p><br></p>';
    safeCaret(nodeAt(parentPath), index);
    onChange();
    editor.dispatchEvent(new CustomEvent('block-control-deleted'));
  }

  function restoreFallback(redo = false) {
    const from = redo ? fallbackRedo : fallbackUndo;
    const to = redo ? fallbackUndo : fallbackRedo;
    const entry = from.at(-1);
    if (!entry || cleanSnapshot() !== (redo ? entry.before : entry.after)) return false;
    clearSelection();
    editor.innerHTML = redo ? entry.after : entry.before;
    from.pop();
    to.push(entry);
    safeCaret(nodeAt(entry.parentPath), entry.index);
    onChange();
    // Fallback history replaces DOM nodes. Let the host reattach listeners to
    // pending AI previews just as it does after removing a component.
    editor.dispatchEvent(new CustomEvent('block-control-deleted'));
    return true;
  }

  function edgeComponent(node, backward) {
    while (node) {
      if (protectedDraft(node)) return elementFor(node).closest('.ai-inline-draft');
      if (node.nodeType === 3) {
        if (node.textContent.trim()) return null;
      } else if (node.nodeType === 1) {
        if (node.matches(ATOMIC_COMPONENTS)) return editor.contains(node) ? node : null;
        if (node.matches('br')) { node = backward ? node.previousSibling : node.nextSibling; continue; }
        // Do not tunnel through another editable paragraph, code block or list.
        return null;
      }
      node = backward ? node.previousSibling : node.nextSibling;
    }
    return null;
  }

  function adjacentComponent(range, backward) {
    if (!range?.collapsed || !editor.contains(range.startContainer) || protectedDraft(range.startContainer)) return null;
    if (elementFor(range.startContainer)?.closest('.note-table')) return null;
    let node = range.startContainer;
    const offset = range.startOffset;
    if (node.nodeType === 3) {
      const text = backward ? node.textContent.slice(0, offset) : node.textContent.slice(offset);
      if (text.replace(/[\u200b\ufeff]/g, '').length) return null;
    } else {
      const neighbor = node.childNodes[backward ? offset - 1 : offset];
      if (neighbor) return edgeComponent(neighbor, backward);
    }
    while (node !== editor) {
      const sibling = backward ? node.previousSibling : node.nextSibling;
      if (sibling) return edgeComponent(sibling, backward);
      node = node.parentNode;
      if (!node || protectedDraft(node)) return null;
    }
    return null;
  }

  function onEditorClick(event) {
    if (event.defaultPrevented || protectedDraft(event.target)) return;
    const block = componentFor(event.target);
    if (!block) { clearSelection(); return; }
    select(block);
    // Links are selected on one click and opened explicitly or by double click.
    if (block.matches('.link-card')) event.preventDefault();
  }

  function onPointerDown(event) {
    if (!selected || toolbar.contains(event.target) || elementFor(event.target)?.closest(OTHER_CONTROLS)) return;
    if (componentFor(event.target) === selected) return;
    clearSelection();
  }

  function onToolbarPointerDown(event) {
    // Keep the insertion caret and editor focus while clicking a block action.
    if (event.button === 0) event.preventDefault();
  }

  function onToolbarClick(event) {
    const tableAction = event.target.closest('[data-table-action]');
    if (tableAction && selected) { const block = selected; clearSelection(); editor.dispatchEvent(new CustomEvent('table-control-action', { detail: { block, action: tableAction.dataset.tableAction } })); }
    else if (event.target.closest('[data-block-delete]')) removeSelected();
    else if (event.target.closest('[data-block-select]')) select(selected, { explicit: true });
    else if (event.target.closest('[data-block-open]')) {
      const url = selected?.dataset.url || selected?.getAttribute('href');
      if (url && /^(?:https?:|mailto:|tel:)/i.test(url)) view.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  function onKeydown(event) {
    if (editor.contentEditable === 'false') return;
    if (event.isComposing || event.keyCode === 229 || isFormField(event.target) || protectedDraft(event.target)) return;
    const withinControls = toolbar.contains(event.target) || !!elementFor(event.target)?.closest('.image-resize-toolbar,.image-resize-handle');
    const withinEditor = editor.contains(event.target) || event.target === editor;
    if (!withinControls && !withinEditor) return;
    const selection = view.getSelection();
    const deletion = event.key === 'Backspace' || event.key === 'Delete';
    if (selection?.anchorNode && protectedDraft(selection.anchorNode)) {
      if (deletion) event.preventDefault();
      return;
    }
    if (deletion && selection?.rangeCount && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      const crossesDraft = [...editor.querySelectorAll('.ai-inline-draft')].some(draft => range.intersectsNode(draft));
      if (crossesDraft) { event.preventDefault(); return; }
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
      const redo = event.shiftKey || event.key.toLowerCase() === 'y';
      if (restoreFallback(redo)) { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === 'Escape' && selected) {
      event.preventDefault();
      const parent = selected.parentNode;
      const index = Array.prototype.indexOf.call(parent.childNodes, selected) + 1;
      clearSelection();
      safeCaret(parent, index);
      return;
    }
    if (event.key !== 'Backspace' && event.key !== 'Delete') {
      if (armed && !mod && /^(?:ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|Enter|Tab)$/.test(event.key)) {
        const parent = selected.parentNode;
        const before = /^(?:ArrowLeft|ArrowUp|Home)$/.test(event.key);
        const index = Array.prototype.indexOf.call(parent.childNodes, selected) + (before ? 0 : 1);
        clearSelection();
        safeCaret(parent, index);
        if (event.key.startsWith('Arrow') && !event.shiftKey) event.preventDefault();
        return;
      }
      if (armed && !mod && !event.altKey && event.key.length === 1) {
        const parent = selected?.parentNode;
        const index = selected ? Array.prototype.indexOf.call(parent.childNodes, selected) + 1 : 0;
        clearSelection();
        safeCaret(parent, index);
      }
      return;
    }
    if (mod || event.altKey) return;
    if (selected && (armed || withinControls)) {
      event.preventDefault();
      event.stopPropagation();
      removeSelected();
      return;
    }
    if (selection?.rangeCount) {
      const block = adjacentComponent(selection.getRangeAt(0), event.key === 'Backspace');
      if (block) {
        event.preventDefault();
        event.stopPropagation();
        if (protectedDraft(block)) {
          const parent = block.parentNode;
          const index = Array.prototype.indexOf.call(parent.childNodes, block) + (event.key === 'Delete' ? 1 : 0);
          safeCaret(parent, index);
          return;
        }
        select(block, { explicit: true, keyboard: true });
      }
    }
  }

  function onSelectionChange() {
    if (!selected || armed || toolbar.contains(doc.activeElement)) return;
    const selection = view.getSelection();
    if (selection && !selection.isCollapsed) clearSelection();
  }

  function prepareTextInsertion(event) {
    if (editor.contentEditable === 'false') return;
    if (!armed || !selected || protectedDraft(event.target) || isFormField(event.target)) return;
    if (event.type === 'beforeinput' && !event.inputType?.startsWith('insert')) return;
    const parent = selected.parentNode;
    const index = Array.prototype.indexOf.call(parent.childNodes, selected) + 1;
    clearSelection();
    safeCaret(parent, index);
  }

  const contentObserver = new MutationObserver(schedulePosition);
  contentObserver.observe(editor, { childList: true, subtree: true, characterData: true });
  editor.addEventListener('click', onEditorClick);
  editor.addEventListener('compositionstart', prepareTextInsertion);
  editor.addEventListener('beforeinput', prepareTextInsertion);
  editor.addEventListener('paste', prepareTextInsertion, true);
  doc.addEventListener('pointerdown', onPointerDown);
  doc.addEventListener('keydown', onKeydown, true);
  doc.addEventListener('selectionchange', onSelectionChange);
  toolbar.addEventListener('pointerdown', onToolbarPointerDown);
  toolbar.addEventListener('click', onToolbarClick);
  view.addEventListener('scroll', schedulePosition, true);
  view.addEventListener('resize', schedulePosition);
  view.visualViewport?.addEventListener('scroll', schedulePosition);
  view.visualViewport?.addEventListener('resize', schedulePosition);

  return () => {
    if (disposed) return;
    disposed = true;
    // Another note may already be current. Teardown must not cause the image
    // caption module to commit edits against that new note through onChange.
    clearSelection({ notify: false });
    if (frame) view.cancelAnimationFrame(frame);
    contentObserver.disconnect();
    doc.removeEventListener('pointerdown', onPointerDown);
    doc.removeEventListener('keydown', onKeydown, true);
    doc.removeEventListener('selectionchange', onSelectionChange);
    editor.removeEventListener('click', onEditorClick);
    editor.removeEventListener('compositionstart', prepareTextInsertion);
    editor.removeEventListener('beforeinput', prepareTextInsertion);
    editor.removeEventListener('paste', prepareTextInsertion, true);
    toolbar.removeEventListener('pointerdown', onToolbarPointerDown);
    toolbar.removeEventListener('click', onToolbarClick);
    view.removeEventListener('scroll', schedulePosition, true);
    view.removeEventListener('resize', schedulePosition);
    view.visualViewport?.removeEventListener('scroll', schedulePosition);
    view.visualViewport?.removeEventListener('resize', schedulePosition);
    toolbar.remove();
  };
}
