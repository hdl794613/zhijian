import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Run with PLAYWRIGHT_MODULE and BROWSER_EXECUTABLE when using the bundled
// desktop runtime; no browser package is required for the server-only tests.
const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright').catch(() => null);
const browser = playwright ? await playwright.chromium.launch({ headless: true,
  ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) }) : null;
const sources = await Promise.all(['block-controls', 'image-resize', 'image-groups'].map(async name =>
  (await readFile(new URL(`./${name}.js`, import.meta.url), 'utf8')).replace(/^export /gm, '')));
const styles = await Promise.all(['block-controls', 'image-resize', 'image-groups'].map(name =>
  readFile(new URL(`./${name}.css`, import.meta.url), 'utf8')));
test.after(async () => browser?.close());

const figure = (id, title = id) => `<figure id="${id}" class="note-image" contenteditable="false"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==" alt="${title}"><figcaption>${title}</figcaption></figure>`;

async function pageFor(body, { fallback = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.setContent(`<style>body{padding:70px}.editor-body{width:600px;min-height:400px;line-height:1.7}.editor-body img{width:130px;height:85px}.editor-body hr{margin:35px 0}.editor-body pre{padding:20px;background:#ddd}.editor-body blockquote{padding:20px;border-left:3px solid #999}.editor-body .link-card{padding:20px;border:1px solid #aaa}${styles.join('\n')}</style><div class="editor-scroll"><div id="editor" class="editor-body" contenteditable="true">${body}</div></div>`);
  await page.addScriptTag({ content: `${sources.join('\n')}\nwindow.changes=0;const editor=document.querySelector('#editor');window.cleanup=[installImageResize({editor,onChange:()=>changes++}),installImageGroups({editor,onChange:()=>changes++}),installBlockControls({editor,onChange:()=>changes++})];` });
  if (fallback) await page.evaluate(() => { document.execCommand = () => false; });
  return page;
}

async function caret(page, selector, end = false) {
  await page.evaluate(({ selector, end }) => {
    const element = document.querySelector(selector);
    document.querySelector('#editor').focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(!end);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, { selector, end });
}

function browserTest(name, run) {
  test(name, { skip: !browser && 'Set PLAYWRIGHT_MODULE to run browser interaction checks.' }, run);
}

browserTest('selected image is deleted by Backspace and restored by native Undo', async () => {
  const page = await pageFor(`<p id="before">之前正文</p>${figure('photo')}<p id="after">之后正文</p>`);
  try {
    await page.locator('#photo img').click();
    assert.equal(await page.locator('.block-controls-toolbar:not([hidden])').count(), 1);
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#photo').count(), 0);
    assert.equal(await page.locator('#before').textContent(), '之前正文');
    assert.equal(await page.locator('#after').textContent(), '之后正文');
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('#photo').count(), 1);
  } finally { await page.close(); }
});

browserTest('Backspace at an adjacent paragraph selects first, deletes second, and is reversible', async () => {
  const page = await pageFor('<p>之前正文</p><hr id="divider"><p id="after">之后正文</p>');
  try {
    await caret(page, '#after');
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#divider.block-control-selected').count(), 1);
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#divider').count(), 0);
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('#divider').count(), 1);
    assert.equal(await page.locator('#after').textContent(), '之后正文');
  } finally { await page.close(); }
});

browserTest('forward Delete and Escape use the same safe component boundary behavior', async () => {
  const page = await pageFor('<p id="before">之前正文</p><hr id="divider"><p>之后正文</p>');
  try {
    await caret(page, '#before', true);
    await page.keyboard.press('Delete');
    assert.equal(await page.locator('#divider.block-control-selected').count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.block-control-selected').count(), 0);
    assert.equal(await page.locator('#divider').count(), 1);
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#divider.block-control-selected').count(), 1);
    assert.equal(await page.locator('#divider').count(), 1);
  } finally { await page.close(); }
});

browserTest('image title editing retains ordinary Backspace and deletion controls remain usable', async () => {
  const page = await pageFor(`${figure('photo', '原始标题')}<p>正文</p>`);
  try {
    await page.locator('#photo figcaption').click();
    const input = page.locator('#image-caption-input');
    assert.equal(await input.evaluate(element => element === document.activeElement), true);
    await input.fill('新标题');
    await input.press('Backspace');
    assert.equal(await page.locator('#photo').count(), 1);
    assert.equal(await input.inputValue(), '新标');
    await input.press('Enter');
    assert.equal(await page.locator('#photo figcaption').textContent(), '新标');
    await page.locator('[data-block-delete]').click();
    assert.equal(await page.locator('#photo').count(), 0);
  } finally { await page.close(); }
});

browserTest('code, quotes and lists allow text deletion and an explicit whole-block delete', async () => {
  for (const [tag, body] of [['pre', '<code>ABC</code>'], ['blockquote', 'ABC'], ['ul', '<li>ABC</li>']]) {
    const page = await pageFor(`<${tag} id="block">${body}</${tag}><p>正文</p>`);
    try {
      await page.locator('#block').click();
      await caret(page, '#block', true);
      await page.keyboard.press('Backspace');
      assert.equal(await page.locator('#block').count(), 1, tag);
      assert.equal(await page.locator('#block').textContent(), 'AB', tag);
      await page.locator('#block').click();
      await page.locator('[data-block-delete]').click();
      assert.equal(await page.locator('#block').count(), 0, tag);
    } finally { await page.close(); }
  }
});

browserTest('removing one of two grouped images unwraps the survivor and native Undo restores the group', async () => {
  const page = await pageFor(`<div class="image-group" contenteditable="false" data-direction="row">${figure('one')}${figure('two')}</div><p>正文</p>`);
  try {
    await page.locator('#one img').click();
    await page.locator('[data-block-delete]').click();
    assert.equal(await page.locator('#one').count(), 0);
    assert.equal(await page.locator('.image-group').count(), 0);
    assert.equal(await page.locator('#two').count(), 1);
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('.image-group > figure').count(), 2);
  } finally { await page.close(); }
});

browserTest('a group of three can be reduced to one image and then removed without empty wrappers', async () => {
  const page = await pageFor(`<div class="image-group" contenteditable="false" data-direction="row">${figure('one')}${figure('two')}${figure('three')}</div><p id="prose">正文</p>`);
  try {
    for (const id of ['one', 'two', 'three']) {
      await page.locator(`#${id} img`).click();
      await page.locator('[data-block-delete]').click();
      assert.equal(await page.locator(`#${id}`).count(), 0);
    }
    assert.equal(await page.locator('.image-group,figure.note-image').count(), 0);
    assert.equal(await page.locator('#prose').textContent(), '正文');
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('#three').count(), 1);
  } finally { await page.close(); }
});

browserTest('a link card offers opening and deletion separately from selecting the card', async () => {
  const page = await pageFor('<div id="card" class="link-card" contenteditable="false" data-url="https://example.com"><strong>链接标题</strong></div><p>正文</p>');
  try {
    await page.evaluate(() => { window.opened=[]; window.open=(...args)=>opened.push(args); });
    await page.locator('#card').click();
    assert.equal(await page.evaluate(() => opened.length), 0);
    await page.locator('[data-block-open]').click();
    assert.equal(await page.evaluate(() => opened[0][0]), 'https://example.com');
    await page.locator('[data-block-delete]').click();
    assert.equal(await page.locator('#card').count(), 0);
  } finally { await page.close(); }
});

browserTest('fallback deletion, Undo and Redo preserve surrounding prose and clean empty groups', async () => {
  const page = await pageFor(`<p id="before">之前正文</p><div class="image-group" contenteditable="false" data-direction="row">${figure('one')}${figure('two')}</div><p id="after">之后正文</p>`, { fallback: true });
  try {
    await page.locator('#one img').click();
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('.image-group').count(), 0);
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('.image-group > figure').count(), 2);
    await page.keyboard.press('Meta+Shift+z');
    assert.equal(await page.locator('#one').count(), 0);
    assert.equal(await page.locator('#two').count(), 1);
    assert.equal(await page.locator('#before').textContent(), '之前正文');
    assert.equal(await page.locator('#after').textContent(), '之后正文');
  } finally { await page.close(); }
});

browserTest('pending AI draft images are not selectable, resizable or merged with real images', async () => {
  const page = await pageFor(`<div class="ai-inline-draft" contenteditable="false">${figure('draft')}</div>${figure('real')}<p>正文</p>`);
  try {
    await page.locator('#draft img').click();
    assert.equal(await page.locator('.block-control-selected,.image-resize-selected').count(), 0);
    assert.equal(await page.locator('.image-resize-toolbar:not([hidden])').count(), 0);
    await page.evaluate(() => {
      const source = document.querySelector('#draft img');
      const destination = document.querySelector('#real img').getBoundingClientRect();
      source.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 100, clientY: 100 }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: destination.x + 3, clientY: destination.y + 20 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: destination.x + 3, clientY: destination.y + 20 }));
    });
    assert.equal(await page.locator('.image-group').count(), 0);
    assert.equal(await page.locator('#draft').count(), 1);
  } finally { await page.close(); }
});

browserTest('keyboard deletion adjacent to or across a pending AI draft preserves the proposal', async () => {
  const page = await pageFor('<p id="before">之前正文</p><div id="draft" class="ai-inline-draft" contenteditable="false"><p>AI 草稿</p></div><p id="after">之后正文</p>');
  try {
    await caret(page, '#after');
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#draft').count(), 1);
    assert.equal(await page.locator('.block-control-selected').count(), 0);
    await page.evaluate(() => {
      const editor = document.querySelector('#editor');
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#draft').count(), 1);
    assert.equal(await page.locator('#before').textContent(), '之前正文');
    assert.equal(await page.locator('#after').textContent(), '之后正文');
  } finally { await page.close(); }
});

browserTest('arrow navigation clears atomic selection and teardown removes every external control', async () => {
  const page = await pageFor(`<p>之前正文</p>${figure('photo')}<p>之后正文</p>`);
  try {
    await page.locator('#photo img').click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.block-control-selected,.image-resize-selected').count(), 0);
    assert.equal(await page.locator('#photo').count(), 1);
    await page.evaluate(() => window.cleanup.forEach(cleanup => cleanup()));
    assert.equal(await page.locator('.block-controls-toolbar,.image-resize-toolbar,.image-resize-handle,.image-caption-editor').count(), 0);
  } finally { await page.close(); }
});

browserTest('Chinese text insertion after an image clears component selection and preserves the image', async () => {
  const page = await pageFor(`${figure('photo')}<p>正文</p>`);
  try {
    await page.locator('#photo img').click();
    await page.keyboard.insertText('中文输入');
    assert.equal(await page.locator('#photo').count(), 1);
    assert.equal(await page.locator('.block-control-selected').count(), 0);
    assert.match(await page.locator('#editor').textContent(), /中文输入/);
  } finally { await page.close(); }
});

browserTest('component teardown does not commit a caption against a newly selected note', async () => {
  const page = await pageFor(`${figure('photo')}<p>正文</p>`);
  try {
    await page.locator('#photo figcaption').click();
    await page.locator('#image-caption-input').fill(' 尚未去掉空格的标题 ');
    const changes = await page.evaluate(() => window.changes);
    await page.evaluate(() => window.cleanup[2]());
    assert.equal(await page.evaluate(() => window.changes), changes);
    await page.evaluate(() => window.cleanup[0]());
    assert.equal(await page.evaluate(() => window.changes), changes);
  } finally { await page.close(); }
});

browserTest('locked editors reject component deletion and history changes until unlocked', async () => {
  const page = await pageFor(`${figure('photo')}<p>正文</p>`, { fallback: true });
  try {
    await page.locator('#photo img').click();
    await page.evaluate(() => { document.querySelector('#editor').contentEditable = 'false'; });
    const changes = await page.evaluate(() => window.changes);
    await page.locator('[data-block-delete]').click();
    await page.locator('[data-block-delete]').focus();
    await page.keyboard.press('Backspace');
    assert.equal(await page.locator('#photo').count(), 1);
    assert.equal(await page.evaluate(() => window.changes), changes);
    await page.evaluate(() => { document.querySelector('#editor').contentEditable = 'true'; });
    await page.locator('[data-block-delete]').click();
    assert.equal(await page.locator('#photo').count(), 0);
    await page.evaluate(() => { const editor=document.querySelector('#editor'); editor.contentEditable='false'; editor.tabIndex=0; editor.focus(); });
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('#photo').count(), 0);
    await page.evaluate(() => { const editor=document.querySelector('#editor'); editor.contentEditable='true'; editor.focus(); });
    await page.keyboard.press('Meta+z');
    assert.equal(await page.locator('#photo').count(), 1);
  } finally { await page.close(); }
});

browserTest('fallback Undo and Redo emit restoration events so pending draft controls can be rebound', async () => {
  const page = await pageFor(`${figure('photo')}<div class="ai-inline-draft" contenteditable="false"><p>待采纳正文</p><button id="accept" type="button">采纳</button></div><p>正文</p>`, { fallback: true });
  try {
    await page.evaluate(() => {
      window.rebinds=0;
      window.accepts=0;
      document.querySelector('#editor').addEventListener('block-control-deleted', () => {
        window.rebinds++;
        document.querySelector('#accept').onclick=()=>{window.accepts++;};
      });
    });
    await page.locator('#photo img').click();
    await page.keyboard.press('Backspace');
    assert.equal(await page.evaluate(() => window.rebinds), 1);
    await page.keyboard.press('Meta+z');
    assert.equal(await page.evaluate(() => window.rebinds), 2);
    await page.locator('#accept').click();
    assert.equal(await page.evaluate(() => window.accepts), 1);
    await page.locator('#editor').focus();
    await page.keyboard.press('Meta+Shift+z');
    assert.equal(await page.evaluate(() => window.rebinds), 3);
    await page.locator('#accept').click();
    assert.equal(await page.evaluate(() => window.accepts), 2);
    assert.equal(await page.locator('.ai-inline-draft p').textContent(), '待采纳正文');
  } finally { await page.close(); }
});

browserTest('an editor lock hides image controls and blocks caption, resize and image-group writes', async () => {
  const page = await pageFor(`<div class="image-group" contenteditable="false" data-direction="row">${figure('one')}${figure('two')}</div>${figure('solo')}<p>正文</p>`);
  try {
    await page.locator('#solo figcaption').click();
    await page.locator('#image-caption-input').fill(' 保留空格标题 ');
    const changes = await page.evaluate(() => window.changes);
    await page.evaluate(() => {
      const editor = document.querySelector('#editor');
      editor.contentEditable = 'false';
      const input = document.querySelector('#image-caption-input');
      input.value = '不应写入';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-caption-save]').click();
      document.querySelector('[data-image-width="50"]').click();
      document.querySelector('.image-resize-handle').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      const image = document.querySelector('#solo img');
      const target = document.querySelector('#one').getBoundingClientRect();
      image.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, button: 0, clientX: 100, clientY: 100 }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 11, clientX: target.left + 3, clientY: target.top + 50 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 11, clientX: target.left + 3, clientY: target.top + 50 }));
    });
    await page.waitForTimeout(50);
    assert.equal(await page.locator('#solo figcaption').textContent(), ' 保留空格标题 ');
    assert.equal(await page.locator('#solo').getAttribute('data-width'), null);
    assert.equal(await page.locator('.image-group > figure').count(), 2);
    assert.equal(await page.locator('.image-resize-toolbar:not([hidden]),.image-caption-editor:not([hidden]),.image-resize-handle:not([hidden])').count(), 0);
    assert.equal(await page.evaluate(() => window.changes), changes);
    await page.evaluate(() => { document.querySelector('#editor').contentEditable = 'true'; });
    await page.locator('#solo img').click();
    await page.evaluate(() => {
      const image = document.querySelector('#solo img');
      const target = document.querySelector('#one').getBoundingClientRect();
      image.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 12, button: 0, clientX: 100, clientY: 100 }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 12, clientX: target.left + 3, clientY: target.top + 50 }));
    });
    assert.equal(await page.locator('.image-being-dragged').count(), 1);
    await page.evaluate(() => { document.querySelector('#editor').contentEditable = 'false'; });
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.image-being-dragged,[data-merge-edge]').count(), 0);
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 12, clientX: 100, clientY: 100 })));
    assert.equal(await page.locator('.image-group > figure').count(), 2);
    assert.equal(await page.locator('#editor > #solo').count(), 1);
  } finally { await page.close(); }
});
