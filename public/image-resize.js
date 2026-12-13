const PRESETS = [25, 50, 75, 100];
const MIN_WIDTH = 25;
const MAX_WIDTH = 100;

const clamp = value => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(value)));

/**
 * Adds a contextual size control for images in a contenteditable editor.
 * UI lives outside the editor so it never becomes part of saved Markdown.
 * Call the returned function before replacing the editor element.
 */
export function installImageResize({ editor, onChange }) {
  if (!(editor instanceof HTMLElement)) throw new TypeError('editor must be an HTMLElement');
  if (typeof onChange !== 'function') throw new TypeError('onChange callback is required');

  const toolbar = document.createElement('div');
  toolbar.className = 'image-resize-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '图片工具');
  toolbar.hidden = true;
  toolbar.innerHTML = `<span class="image-resize-label">图片宽度</span><span class="image-resize-presets" role="group" aria-label="图片宽度预设"><button type="button" data-image-width="original" aria-label="恢复图片原始宽度" aria-pressed="false">原始</button>${PRESETS.map(width => `<button type="button" data-image-width="${width}" aria-label="宽度 ${width}%" aria-pressed="false">${width}%</button>`).join('')}</span><button type="button" class="image-ungroup-button" data-ungroup hidden>从组合中移出</button><span class="image-resize-divider" aria-hidden="true"></span><button type="button" class="image-caption-trigger" data-edit-caption aria-label="编辑图片标题" title="编辑图片标题"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span>标题</span></button>`;

  const captionEditor = document.createElement('div');
  captionEditor.className = 'image-caption-editor';
  captionEditor.setAttribute('role', 'group');
  captionEditor.setAttribute('aria-label', '编辑图片标题');
  captionEditor.hidden = true;
  captionEditor.innerHTML = '<label for="image-caption-input">图片标题</label><div class="image-caption-editor-row"><input id="image-caption-input" type="text" maxlength="200" placeholder="为图片添加标题" autocomplete="off"><button type="button" data-caption-save>保存</button><button type="button" data-caption-cancel aria-label="取消编辑图片标题" title="取消">×</button></div><span class="image-caption-hint">回车保存 · Esc 取消</span>';
  const captionInput = captionEditor.querySelector('input');

  const handle = document.createElement('div');
  handle.className = 'image-resize-handle';
  handle.setAttribute('role', 'slider');
  handle.setAttribute('tabindex', '0');
  handle.setAttribute('aria-label', '拖动调整图片宽度');
  handle.setAttribute('aria-valuemin', String(MIN_WIDTH));
  handle.setAttribute('aria-valuemax', String(MAX_WIDTH));
  handle.setAttribute('aria-orientation', 'horizontal');
  handle.title = '拖动调整宽度 · 方向键微调';
  handle.hidden = true;
  handle.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M9 19h10V9M19 13v6h-6"/></svg>';

  document.body.append(toolbar, handle, captionEditor);

  let selected = null;
  let frame = 0;
  let drag = null;
  let disposed = false;
  let observer = null;
  let editingCaptionFor = null;
  let captionBeforeEdit = null;
  const contentObserver = new MutationObserver(schedulePosition);
  contentObserver.observe(editor, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] });

  function percentFor(figure) {
    const stored = Number(figure.dataset.width);
    if (Number.isInteger(stored) && stored >= MIN_WIDTH && stored <= MAX_WIDTH) return stored;
    const width = editor.getBoundingClientRect().width;
    return width > 0 ? clamp(figure.getBoundingClientRect().width / width * 100) : MAX_WIDTH;
  }

  function syncControls() {
    if (!selected) return;
    const grouped = !!selected.closest('.image-group');
    toolbar.querySelector('.image-resize-label').hidden = grouped;
    toolbar.querySelector('.image-resize-presets').hidden = grouped;
    toolbar.querySelector('[data-ungroup]').hidden = !grouped;
    const width = percentFor(selected);
    handle.setAttribute('aria-valuenow', String(width));
    handle.setAttribute('aria-valuetext', `${width}%`);
    for (const button of toolbar.querySelectorAll('[data-image-width]')) {
      button.setAttribute('aria-pressed', String(button.dataset.imageWidth === 'original'
        ? !selected.hasAttribute('data-width')
        : selected.hasAttribute('data-width') && Number(button.dataset.imageWidth) === width));
    }
  }

  function resetWidth() {
    if (editor.contentEditable === 'false' || !selected?.isConnected) return;
    const changed = selected.hasAttribute('data-width') || !!selected.style.width;
    selected.removeAttribute('data-width');
    selected.style.removeProperty('width');
    syncControls();
    schedulePosition();
    if (changed) onChange();
  }

  function setWidth(width) {
    if (editor.contentEditable === 'false' || !selected?.isConnected) return;
    const next = clamp(width);
    if (Number(selected.dataset.width) === next && selected.style.width === `${next}%`) return;
    selected.dataset.width = String(next);
    selected.style.width = `${next}%`;
    syncControls();
    schedulePosition();
    onChange();
  }

  function closeCaptionEditor({ save = false, restoreFocus = false } = {}) {
    if (!editingCaptionFor) return;
    const figure = editingCaptionFor;
    editingCaptionFor = null;
    captionEditor.hidden = true;
    if (editor.contentEditable !== 'false' && editor.contains(figure)) {
      const caption = figure.querySelector('figcaption');
      const image = figure.querySelector('img');
      const nextCaption = save ? captionInput.value.trim() : captionBeforeEdit?.caption || '';
      const nextAlt = save ? nextCaption : captionBeforeEdit?.alt || '';
      const changed = (caption?.textContent || '') !== nextCaption || (image?.alt || '') !== nextAlt;
      if (caption) caption.textContent = nextCaption;
      if (image) image.alt = nextAlt;
      if (changed) onChange();
    }
    captionBeforeEdit = null;
    if (restoreFocus && selected === figure) toolbar.querySelector('[data-edit-caption]')?.focus({ preventScroll: true });
  }

  function openCaptionEditor() {
    if (editor.contentEditable === 'false' || !selected?.isConnected || !editor.contains(selected)) return;
    if (editingCaptionFor === selected) { captionInput.focus({ preventScroll: true }); return; }
    closeCaptionEditor({ save: true });
    editingCaptionFor = selected;
    captionBeforeEdit = { caption: selected.querySelector('figcaption')?.textContent || '', alt: selected.querySelector('img')?.alt || '' };
    captionInput.value = captionBeforeEdit.caption || captionBeforeEdit.alt;
    captionEditor.hidden = false;
    schedulePosition();
    captionInput.focus({ preventScroll: true });
    captionInput.select();
  }

  function position() {
    frame = 0;
    if (editor.contentEditable === 'false') {
      toolbar.hidden = true;
      handle.hidden = true;
      // Caption input is already mirrored into the figure while typing. Closing
      // during a lock must neither trim it nor restore a previous value.
      if (editingCaptionFor) closeCaptionEditor();
      if (drag) finishDrag({ pointerId: drag.pointerId });
      return;
    }
    if (disposed || !selected?.isConnected || !editor.contains(selected)) return clearSelection();
    const rect = selected.getBoundingClientRect();
    const editorRect = editor.getBoundingClientRect();
    const scrollRect = editor.closest('.editor-scroll')?.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const right = left + (viewport?.width || window.innerWidth);
    const bottom = top + (viewport?.height || window.innerHeight);
    const visibleTop = Math.max(top, scrollRect?.top ?? top);
    const visibleBottom = Math.min(bottom, scrollRect?.bottom ?? bottom);
    const visibleLeft = Math.max(left, scrollRect?.left ?? left);
    const visibleRight = Math.min(right, scrollRect?.right ?? right);
    const visible = rect.width > 0 && rect.height > 0 && rect.bottom > visibleTop && rect.top < visibleBottom && rect.right > visibleLeft && rect.left < visibleRight && editorRect.width > 0;
    toolbar.hidden = !visible;
    handle.hidden = !visible || !!selected.closest('.image-group');
    if (!visible) {
      if (editingCaptionFor) closeCaptionEditor({ save: true });
      return;
    }

    const toolbarWidth = toolbar.offsetWidth;
    const toolbarHeight = toolbar.offsetHeight;
    const inset = 10;
    const centered = rect.left + rect.width / 2 - toolbarWidth / 2;
    const toolbarLeft = Math.max(visibleLeft + inset, Math.min(centered, visibleRight - toolbarWidth - inset));
    const above = rect.top - toolbarHeight - 11;
    const below = rect.bottom + 11;
    const toolbarTop = above >= visibleTop + inset ? above : Math.min(below, visibleBottom - toolbarHeight - inset);
    toolbar.dataset.placement = above >= visibleTop + inset ? 'above' : 'below';
    toolbar.style.left = `${Math.round(toolbarLeft)}px`;
    toolbar.style.top = `${Math.round(Math.max(visibleTop + inset, toolbarTop))}px`;

    // The grip stays on the image's corner, including while the page scrolls.
    handle.style.left = `${Math.round(Math.min(rect.right, visibleRight) - handle.offsetWidth / 2)}px`;
    handle.style.top = `${Math.round(Math.min(rect.bottom, visibleBottom) - handle.offsetHeight / 2)}px`;

    if (editingCaptionFor) {
      const captionRect = selected.querySelector('figcaption')?.getBoundingClientRect() || rect;
      const popoverWidth = captionEditor.offsetWidth;
      const popoverHeight = captionEditor.offsetHeight;
      const popoverLeft = Math.max(visibleLeft + inset, Math.min(captionRect.left + captionRect.width / 2 - popoverWidth / 2, visibleRight - popoverWidth - inset));
      const belowCaption = captionRect.bottom + 9;
      const popoverTop = belowCaption + popoverHeight + inset <= visibleBottom ? belowCaption : Math.max(visibleTop + inset, Math.min(visibleBottom - popoverHeight - inset, captionRect.top - popoverHeight - 9));
      captionEditor.style.left = `${Math.round(popoverLeft)}px`;
      captionEditor.style.top = `${Math.round(popoverTop)}px`;
    }
  }

  function schedulePosition() {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(position);
  }

  function clearSelection() {
    if (drag) return;
    closeCaptionEditor({ save: true });
    selected?.classList.remove('image-resize-selected');
    selected = null;
    toolbar.hidden = true;
    handle.hidden = true;
    observer?.disconnect();
    observer = null;
  }

  function select(figure) {
    if (editor.contentEditable === 'false' || !editor.contains(figure) || figure.closest('.ai-inline-draft')) return;
    const textSelection = window.getSelection?.();
    if (textSelection && !textSelection.isCollapsed) textSelection.removeAllRanges();
    if (selected !== figure) {
      clearSelection();
      selected = figure;
      selected.classList.add('image-resize-selected');
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(schedulePosition);
        observer.observe(figure);
        observer.observe(editor);
      }
    }
    syncControls();
    schedulePosition();
  }

  function onEditorClick(event) {
    if (editor.contentEditable === 'false') return;
    if (event.target.closest?.('.ai-inline-draft')) return;
    const figure = event.target.closest?.('figure.note-image');
    if (figure && editor.contains(figure)) {
      select(figure);
      if (event.target.closest?.('figcaption')) openCaptionEditor();
    }
    else if (!drag) clearSelection();
  }

  function onDocumentPointerDown(event) {
    if (!selected || drag) return;
    if (captionEditor.contains(event.target) || toolbar.contains(event.target) || handle.contains(event.target)) return;
    if (event.target.closest?.('.block-controls-toolbar')) return;
    if (editingCaptionFor) closeCaptionEditor({ save: true });
    if (editor.contains(event.target) && event.target.closest?.('figure.note-image') === selected) return;
    clearSelection();
  }

  function onToolbarClick(event) {
    if (editor.contentEditable === 'false') return;
    if (event.target.closest?.('[data-ungroup]')) {
      const group = selected?.closest('.image-group');
      if (group && selected) {
        closeCaptionEditor({ save: true });
        group.after(selected);
        const remaining = [...group.children].filter(child => child.matches('figure.note-image'));
        if (remaining.length === 1) group.replaceWith(remaining[0]);
        else if (!remaining.length) group.remove();
        syncControls(); schedulePosition(); onChange();
      }
      return;
    }
    if (event.target.closest?.('[data-edit-caption]')) { openCaptionEditor(); return; }
    const button = event.target.closest?.('[data-image-width]');
    if (button && toolbar.contains(button)) {
      if (button.dataset.imageWidth === 'original') resetWidth();
      else setWidth(Number(button.dataset.imageWidth));
    }
  }

  function onCaptionEditorClick(event) {
    if (event.target.closest?.('[data-caption-save]')) closeCaptionEditor({ save: true, restoreFocus: true });
    else if (event.target.closest?.('[data-caption-cancel]')) closeCaptionEditor({ restoreFocus: true });
  }

  function onCaptionInputKeydown(event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); closeCaptionEditor({ save: true, restoreFocus: true }); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCaptionEditor({ restoreFocus: true }); }
  }

  function onCaptionInput() {
    if (editor.contentEditable === 'false' || !editingCaptionFor || !editor.contains(editingCaptionFor)) return;
    const caption = editingCaptionFor.querySelector('figcaption');
    const image = editingCaptionFor.querySelector('img');
    const next = captionInput.value;
    if ((caption?.textContent || '') === next && (image?.alt || '') === next) return;
    if (caption) caption.textContent = next;
    if (image) image.alt = next;
    onChange();
    schedulePosition();
  }

  function onHandlePointerDown(event) {
    if (editor.contentEditable === 'false' || !selected || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: percentFor(selected), editorWidth: editor.getBoundingClientRect().width };
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('is-dragging');
    document.documentElement.classList.add('is-resizing-image');
  }

  function onHandlePointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (editor.contentEditable === 'false') { finishDrag(event); return; }
    event.preventDefault();
    if (drag.editorWidth > 0) setWidth(drag.startWidth + (event.clientX - drag.startX) / drag.editorWidth * 100);
  }

  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    handle.classList.remove('is-dragging');
    document.documentElement.classList.remove('is-resizing-image');
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    schedulePosition();
  }

  function onHandleKeydown(event) {
    if (editor.contentEditable === 'false' || !selected) return;
    if (event.key === 'Escape') { event.preventDefault(); clearSelection(); editor.focus({ preventScroll: true }); return; }
    const changes = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: MIN_WIDTH, End: MAX_WIDTH };
    if (!(event.key in changes)) return;
    event.preventDefault();
    const change = changes[event.key];
    setWidth(event.key === 'Home' || event.key === 'End' ? change : percentFor(selected) + change * (event.shiftKey ? 1 : 5));
  }

  function onDocumentKeydown(event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (editingCaptionFor && event.key === 'Escape') {
      event.preventDefault();
      closeCaptionEditor({ restoreFocus: true });
      return;
    }
    if (selected && event.key === 'Escape') {
      const focusWasInControl = toolbar.contains(document.activeElement) || handle.contains(document.activeElement);
      clearSelection();
      if (focusWasInControl) editor.focus({ preventScroll: true });
    }
  }

  function onBlockSelection(event) {
    const figure = event.detail?.block;
    if (figure?.matches?.('figure.note-image') && !figure.closest('.ai-inline-draft')) select(figure);
    else clearSelection();
  }

  editor.addEventListener('click', onEditorClick);
  editor.addEventListener('block-control-selection', onBlockSelection);
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeydown);
  toolbar.addEventListener('click', onToolbarClick);
  captionEditor.addEventListener('click', onCaptionEditorClick);
  captionInput.addEventListener('keydown', onCaptionInputKeydown);
  captionInput.addEventListener('input', onCaptionInput);
  handle.addEventListener('pointerdown', onHandlePointerDown);
  handle.addEventListener('pointermove', onHandlePointerMove);
  handle.addEventListener('pointerup', finishDrag);
  handle.addEventListener('pointercancel', finishDrag);
  handle.addEventListener('keydown', onHandleKeydown);
  window.addEventListener('scroll', schedulePosition, true);
  window.addEventListener('resize', schedulePosition);
  window.visualViewport?.addEventListener('resize', schedulePosition);
  window.visualViewport?.addEventListener('scroll', schedulePosition);

  return () => {
    if (disposed) return;
    disposed = true;
    if (drag && handle.hasPointerCapture(drag.pointerId)) handle.releasePointerCapture(drag.pointerId);
    drag = null;
    document.documentElement.classList.remove('is-resizing-image');
    if (frame) cancelAnimationFrame(frame);
    // The latest input already lives in the figure and has been queued for save.
    // A render may follow a note switch, so teardown must not change that old note.
    editingCaptionFor = null;
    captionBeforeEdit = null;
    clearSelection();
    contentObserver.disconnect();
    editor.removeEventListener('click', onEditorClick);
    editor.removeEventListener('block-control-selection', onBlockSelection);
    document.removeEventListener('pointerdown', onDocumentPointerDown);
    document.removeEventListener('keydown', onDocumentKeydown);
    toolbar.removeEventListener('click', onToolbarClick);
    captionEditor.removeEventListener('click', onCaptionEditorClick);
    captionInput.removeEventListener('keydown', onCaptionInputKeydown);
    captionInput.removeEventListener('input', onCaptionInput);
    handle.removeEventListener('pointerdown', onHandlePointerDown);
    handle.removeEventListener('pointermove', onHandlePointerMove);
    handle.removeEventListener('pointerup', finishDrag);
    handle.removeEventListener('pointercancel', finishDrag);
    handle.removeEventListener('keydown', onHandleKeydown);
    window.removeEventListener('scroll', schedulePosition, true);
    window.removeEventListener('resize', schedulePosition);
    window.visualViewport?.removeEventListener('resize', schedulePosition);
    window.visualViewport?.removeEventListener('scroll', schedulePosition);
    toolbar.remove();
    handle.remove();
    captionEditor.remove();
  };
}
