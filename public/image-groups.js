/** Arrange image figures by dragging one onto another figure's edge. */
export function installImageGroups({ editor, onChange }) {
  let gesture = null;
  let target = null;
  let edge = null;
  let suppressClick = false;

  function cancelGesture() {
    gesture?.figure.classList.remove('image-being-dragged');
    gesture = null;
    clearTarget();
    document.documentElement.classList.remove('is-arranging-images');
  }

  function clearTarget() {
    target?.removeAttribute('data-merge-edge');
    target = null;
    edge = null;
  }

  function cleanupGroup(group) {
    if (!group?.classList.contains('image-group')) return;
    const images = [...group.children].filter(child => child.matches('figure.note-image'));
    if (images.length === 1) group.replaceWith(images[0]);
    else if (!images.length) group.remove();
  }

  function nearestEdge(figure, x, y) {
    const rect = figure.getBoundingClientRect();
    return [
      ['left', Math.abs(x - rect.left) / Math.max(rect.width, 1)],
      ['right', Math.abs(rect.right - x) / Math.max(rect.width, 1)],
      ['top', Math.abs(y - rect.top) / Math.max(rect.height, 1)],
      ['bottom', Math.abs(rect.bottom - y) / Math.max(rect.height, 1)],
    ].sort((a, b) => a[1] - b[1])[0][0];
  }

  function updateTarget(x, y) {
    if (editor.contentEditable === 'false') { clearTarget(); return; }
    const figure = document.elementFromPoint(x, y)?.closest?.('figure.note-image');
    if (!figure || figure.closest('.ai-inline-draft') || figure === gesture?.figure || !editor.contains(figure)) { clearTarget(); return; }
    const next = nearestEdge(figure, x, y);
    if (target !== figure || edge !== next) {
      clearTarget();
      target = figure;
      edge = next;
      target.dataset.mergeEdge = next;
    }
  }

  function mergeImages(source, destination, side) {
    if (editor.contentEditable === 'false') return;
    const sourceGroup = source.parentElement?.classList.contains('image-group') ? source.parentElement : null;
    const targetGroup = destination.parentElement?.classList.contains('image-group') ? destination.parentElement : null;
    const direction = side === 'left' || side === 'right' ? 'row' : 'column';
    const before = side === 'left' || side === 'top';
    let group = targetGroup;
    if (!group) {
      group = document.createElement('div');
      group.className = 'image-group';
      group.contentEditable = 'false';
      group.dataset.direction = direction;
      destination.replaceWith(group);
      group.append(destination);
    } else group.dataset.direction = direction;
    group.insertBefore(source, before ? destination : destination.nextSibling);
    if (sourceGroup !== group) cleanupGroup(sourceGroup);
    onChange();
  }

  function onPointerDown(event) {
    if (editor.contentEditable === 'false' || event.button !== 0 || event.target.closest?.('.image-resize-handle')) return;
    const figure = event.target.closest?.('figure.note-image');
    if (!figure || figure.closest('.ai-inline-draft') || !editor.contains(figure)) return;
    gesture = { figure, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moving: false };
  }

  function onPointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (editor.contentEditable === 'false') { cancelGesture(); return; }
    if (!gesture.moving && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 7) return;
    if (!gesture.moving) {
      gesture.moving = true;
      gesture.figure.classList.add('image-being-dragged');
      document.documentElement.classList.add('is-arranging-images');
      window.getSelection()?.removeAllRanges();
    }
    event.preventDefault();
    updateTarget(event.clientX, event.clientY);
  }

  function finish(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (editor.contentEditable === 'false') { cancelGesture(); return; }
    const { figure, moving } = gesture;
    if (moving) {
      event.preventDefault();
      updateTarget(event.clientX, event.clientY);
      if (target && edge && figure.isConnected && target.isConnected) mergeImages(figure, target, edge);
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
    figure.classList.remove('image-being-dragged');
    document.documentElement.classList.remove('is-arranging-images');
    gesture = null;
    clearTarget();
  }

  function onClick(event) {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick = false;
  }

  // Native HTML drag events are inconsistent inside WKWebView's editable region.
  // Pointer events also allow the same edge previews for images in a group.
  editor.querySelectorAll('figure.note-image').forEach(figure => {
    if (figure.closest('.ai-inline-draft')) return;
    figure.draggable = false;
    figure.querySelector('img')?.setAttribute('draggable', 'false');
  });
  editor.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancelGesture);
  editor.addEventListener('click', onClick, true);
  const lockObserver = new MutationObserver(() => {
    if (editor.contentEditable === 'false') cancelGesture();
  });
  lockObserver.observe(editor, { attributes: true, attributeFilter: ['contenteditable'] });
  return () => {
    cancelGesture();
    lockObserver.disconnect();
    editor.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancelGesture);
    editor.removeEventListener('click', onClick, true);
  };
}
