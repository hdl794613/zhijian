const BLOCKS = [
  { style: 'p', label: '正文', short: '正文' },
  { style: 'h1', label: '一级标题', short: 'H1' },
  { style: 'h2', label: '二级标题', short: 'H2' },
  { style: 'h3', label: '三级标题', short: 'H3' },
  { style: 'blockquote', label: '引用', short: '❝' }
];

const LINK_ICON = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.1 11.9a4.1 4.1 0 0 0 6.15.4l2-2a4.1 4.1 0 0 0-5.8-5.8l-1.15 1.15"/><path d="M11.9 8.1a4.1 4.1 0 0 0-6.15-.4l-2 2a4.1 4.1 0 0 0 5.8 5.8l1.15-1.15"/></svg>';

/**
 * Adds a contextual formatting bar to a contenteditable editor.
 * The callbacks receive a restored, live DOM selection. Call the returned
 * function before replacing the editor node (for example, during render()).
 */
export function installSelectionToolbar({ editor, onFormat, onLink, onAI, onTable }) {
  if (!(editor instanceof HTMLElement)) throw new TypeError('editor must be an HTMLElement');
  if (typeof onFormat !== 'function' || typeof onLink !== 'function' || typeof onAI !== 'function') {
    throw new TypeError('onFormat, onLink and onAI callbacks are required');
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'selection-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '所选文字格式');
  toolbar.hidden = true;
  toolbar.innerHTML = `
    <span class="selection-toolbar-label" aria-hidden="true">格式</span>
    <span class="selection-toolbar-group" role="group" aria-label="段落样式">
      ${BLOCKS.map(({ style, label, short }) => `<button type="button" class="selection-toolbar-button selection-toolbar-block" data-format="${style}" aria-label="${label}" title="${label}" aria-pressed="false">${short}</button>`).join('')}
    </span>
    <span class="selection-toolbar-divider" aria-hidden="true"></span>
    <span class="selection-toolbar-group" role="group" aria-label="文字样式">
      <button type="button" class="selection-toolbar-button selection-toolbar-icon" data-format="bold" aria-label="加粗" title="加粗" aria-pressed="false"><strong>B</strong></button>
      <button type="button" class="selection-toolbar-button selection-toolbar-icon" data-format="italic" aria-label="斜体" title="斜体" aria-pressed="false"><em>I</em></button>
      <button type="button" class="selection-toolbar-button selection-toolbar-icon" data-link aria-label="插入链接或预览卡片" title="插入链接或预览卡片">${LINK_ICON}</button>
      <button type="button" class="selection-toolbar-button selection-toolbar-icon" data-table aria-label="插入或转换表格" title="插入或转换表格"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 4v16"/></svg></button>
      <button type="button" class="selection-toolbar-button selection-toolbar-icon" data-ai aria-label="用 AI 处理所选文字" title="用 AI 处理所选文字">✦</button>
    </span>`;
  document.body.append(toolbar);

  let savedRange = null;
  let selectingWithPointer = false;
  let frame = 0;
  let disposed = false;

  const nodeInEditor = node => node && (node === editor || editor.contains(node));
  const selectionRange = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !selection.toString().trim()) return null;
    const range = selection.getRangeAt(0);
    if (!nodeInEditor(range.startContainer) || !nodeInEditor(range.endContainer)) return null;
    if ([...editor.querySelectorAll('.ai-inline-draft')].some(node => range.intersectsNode(node))) return null;
    if (!range.getClientRects().length) return null;
    return range;
  };

  function hide() {
    toolbar.hidden = true;
    savedRange = null;
  }

  function updatePressed(range) {
    const start = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer : range.startContainer.parentElement;
    const block = start?.closest?.('p,h1,h2,h3,blockquote');
    const blockStyle = block && editor.contains(block) ? block.localName : 'p';
    const bold = !!start?.closest?.('strong,b');
    const italic = !!start?.closest?.('em,i');
    for (const button of toolbar.querySelectorAll('[data-format]')) {
      const style = button.dataset.format;
      button.setAttribute('aria-pressed', String(style === blockStyle || (style === 'bold' && bold) || (style === 'italic' && italic)));
    }
  }

  function position(range) {
    const viewport = window.visualViewport;
    const bounds = editor.closest('.editor-scroll')?.getBoundingClientRect();
    const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0;
    const viewLeft = Math.max(x, bounds?.left ?? x);
    const viewTop = Math.max(y, bounds?.top ?? y);
    const right = Math.min(x + (viewport?.width || window.innerWidth), bounds?.right ?? Infinity);
    const bottom = Math.min(y + (viewport?.height || window.innerHeight), bounds?.bottom ?? Infinity);
    const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height &&
      rect.bottom > viewTop && rect.top < bottom && rect.right > viewLeft && rect.left < right);
    if (!rects.length) return hide();
    const first = rects[0], last = rects.at(-1);
    const inset = 10;
    toolbar.style.maxWidth = Math.max(0,right - viewLeft - 2 * inset) + 'px';
    toolbar.hidden = false;
    const width = toolbar.offsetWidth;
    const height = toolbar.offsetHeight;
    const centered = first.left + first.width / 2 - width / 2;
    const left = Math.min(Math.max(centered, viewLeft + inset), Math.max(viewLeft + inset, right - width - inset));
    const above = first.top - height - 11;
    const showBelow = above < viewTop + inset;
    const rawTop = showBelow ? last.bottom + 11 : above;
    const top = Math.min(Math.max(rawTop, viewTop + inset), Math.max(viewTop + inset, bottom - height - inset));
    toolbar.dataset.placement = showBelow ? 'below' : 'above';
    toolbar.style.left = `${Math.round(left)}px`;
    toolbar.style.top = `${Math.round(top)}px`;
  }

  function update() {
    frame = 0;
    if (disposed || selectingWithPointer) return;
    const range = selectionRange();
    if (!range) {
      // Toolbar focus may temporarily clear WebKit's visible selection.
      if (!toolbar.contains(document.activeElement)) hide();
      return;
    }
    savedRange = range.cloneRange();
    updatePressed(range);
    position(range);
  }

  function scheduleUpdate() {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(update);
  }

  function restoreSelection() {
    if (!savedRange || !nodeInEditor(savedRange.startContainer) || !nodeInEditor(savedRange.endContainer)) return false;
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(savedRange);
    return true;
  }

  function onPointerDown(event) {
    if (event.target.closest('button')) event.preventDefault();
  }

  function onToolbarClick(event) {
    const button = event.target.closest('button');
    if (!button || !toolbar.contains(button) || !restoreSelection()) return;
    const style = button.dataset.format;
    hide();
    if (style) onFormat(style);
    else if (button.hasAttribute('data-link')) onLink();
    else if (button.hasAttribute('data-table')) onTable?.();
    else if (button.hasAttribute('data-ai')) onAI(window.getSelection()?.toString() || '');
  }

  function onToolbarKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      restoreSelection();
      hide();
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const buttons = [...toolbar.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus();
  }

  function onEditorPointerDown() { selectingWithPointer = true; hide(); }
  function onDocumentPointerDown(event) {
    if (!editor.contains(event.target) && !toolbar.contains(event.target)) hide();
  }
  function onDocumentPointerUp() { if (!selectingWithPointer) return; selectingWithPointer = false; scheduleUpdate(); }
  function onPointerCancel() { selectingWithPointer = false; scheduleUpdate(); }
  function onDocumentKeydown(event) { if (event.key === 'Escape' && !toolbar.hidden) hide(); }
  function onFocusOut() { requestAnimationFrame(() => { if (!disposed && !toolbar.contains(document.activeElement)) scheduleUpdate(); }); }

  toolbar.addEventListener('pointerdown', onPointerDown);
  toolbar.addEventListener('click', onToolbarClick);
  toolbar.addEventListener('keydown', onToolbarKeydown);
  toolbar.addEventListener('focusout', onFocusOut);
  editor.addEventListener('pointerdown', onEditorPointerDown);
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('pointerup', onDocumentPointerUp);
  document.addEventListener('pointercancel', onPointerCancel);
  document.addEventListener('selectionchange', scheduleUpdate);
  document.addEventListener('keydown', onDocumentKeydown);
  window.addEventListener('scroll', scheduleUpdate, true);
  window.addEventListener('resize', scheduleUpdate);
  window.visualViewport?.addEventListener('resize', scheduleUpdate);
  window.visualViewport?.addEventListener('scroll', scheduleUpdate);

  return () => {
    if (disposed) return;
    disposed = true;
    if (frame) cancelAnimationFrame(frame);
    toolbar.removeEventListener('pointerdown', onPointerDown);
    toolbar.removeEventListener('click', onToolbarClick);
    toolbar.removeEventListener('keydown', onToolbarKeydown);
    toolbar.removeEventListener('focusout', onFocusOut);
    editor.removeEventListener('pointerdown', onEditorPointerDown);
    document.removeEventListener('pointerdown', onDocumentPointerDown);
    document.removeEventListener('pointerup', onDocumentPointerUp);
    document.removeEventListener('pointercancel', onPointerCancel);
    document.removeEventListener('selectionchange', scheduleUpdate);
    document.removeEventListener('keydown', onDocumentKeydown);
    window.removeEventListener('scroll', scheduleUpdate, true);
    window.removeEventListener('resize', scheduleUpdate);
    window.visualViewport?.removeEventListener('resize', scheduleUpdate);
    window.visualViewport?.removeEventListener('scroll', scheduleUpdate);
    toolbar.remove();
  };
}
