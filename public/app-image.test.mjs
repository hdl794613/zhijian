import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as icons from './icons.js';
import * as tables from './tables.js';

const appSource = (await readFile(new URL('./app.js', import.meta.url), 'utf8'))
  .replace(/^import .*?;\s*$/gm, '')
  .replace(/\bboot\(\);\s*$/, '');

function imageHarness() {
  const elements = new Map();
  const inserted = [];
  const uploads = [];
  const toasts = [];
  let pickerOpens = 0;
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      id,
      listeners: {},
      addEventListener(name, listener) { this.listeners[name] = listener; },
      append(item) { toasts.push(item); },
      focus() {},
      childNodes: [],
      value: '',
      files: [],
      click() { pickerOpens++; }
    });
    return elements.get(id);
  };
  const document = {
    querySelector(selector) { return selector.startsWith('#') ? element(selector.slice(1)) : null; },
    addEventListener() {},
    createElement() { return { classList: { add() {} }, remove() {} }; },
    execCommand(command, _showUI, value) { if (command === 'insertHTML') inserted.push(value); return true; }
  };
  class FileReader {
    readAsDataURL(file) {
      this.result = file.dataUrl;
      queueMicrotask(() => this.onload?.());
    }
  }
  const context = {
    ...tables, ...icons,
    document,
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    window: { addEventListener() {}, getSelection() { return null; } },
    FileReader,
    URL,
    FormData,
    setTimeout() { return 1; },
    clearTimeout() {},
    installSelectionToolbar() { return () => {}; },
    installImageResize() { return () => {}; },
    installImageGroups() { return () => {}; },
    installBlockControls() { return () => {}; },
    installTableEditing() { return () => {}; },
    isDraftNode(node) { return node?.nodeType === 1 && !!node.classList?.contains('ai-inline-draft'); },
    fetch: async (route, options) => {
      uploads.push({ route, ...JSON.parse(options.body) });
      return { ok: true, json: async () => ({
        relativePath: 'assets/uploaded.png',
        url: '/api/notes/note-1/assets/uploaded.png'
      }) };
    }
  };
  vm.runInNewContext(`${appSource}\nglobalThis.__imageTest = { state, bindEditor, handleAction, markdownToHtml, blockToMarkdown, editorMarkdown, standaloneHtml };`, context,
    { filename: 'public/app.js' });
  const api = context.__imageTest;
  api.state.note = { id: 'note-1', title: 'Image test', markdown: '' };
  return { api, element, inserted, uploads, toasts, get pickerOpens() { return pickerOpens; } };
}

test('image toolbar opens picker and chosen image uploads into the active note', async () => {
  const harness = imageHarness();
  harness.api.bindEditor();

  await harness.api.handleAction('insert-image');
  assert.equal(harness.pickerOpens, 1);

  const input = harness.element('image-input');
  input.value = 'pixel.png';
  input.files = [{ name: 'pixel.png', type: 'image/png', size: 67,
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==' }];
  input.listeners.change({ target: input });
  await harness.api.state.uploadPromise;

  assert.equal(harness.uploads.length, 1);
  assert.equal(harness.uploads[0].route, '/api/notes/note-1/assets');
  assert.equal(harness.uploads[0].name, 'pixel.png');
  assert.match(harness.inserted[0], /data-src="assets\/uploaded\.png"/);
  assert.match(harness.inserted[0], /<img src="\/api\/notes\/note-1\/assets\/uploaded\.png"/);
  assert.equal(input.value, '', 'the picker resets so choosing the same image again fires change');

  await harness.api.handleAction('insert-image');
  assert.equal(harness.pickerOpens, 2);
});

test('unsupported and oversized images never reach the upload API', async () => {
  const harness = imageHarness();
  harness.api.bindEditor();
  const input = harness.element('image-input');
  input.files = [
    { name: 'vector.svg', type: 'image/svg+xml', size: 100 },
    { name: 'huge.png', type: 'image/png', size: 15 * 1024 * 1024 + 1 }
  ];
  input.listeners.change({ target: input });
  await harness.api.state.uploadPromise;

  assert.equal(harness.uploads.length, 0);
  assert.equal(harness.inserted.length, 0);
  assert.equal(harness.toasts.length, 2);
});

function imageFigure({ src = 'assets/photo.png', alt = '旅行照片', caption, width } = {}) {
  return {
    nodeType: 1,
    tagName: 'FIGURE',
    classList: { contains() { return false; } },
    dataset: { src, ...(width === undefined ? {} : { width }) },
    querySelector(selector) {
      if (selector === 'img') return { alt };
      if (selector === 'figcaption' && caption !== undefined) return { textContent: caption };
      return null;
    }
  };
}

test('resized and legacy images survive Markdown serialization and reopening', () => {
  const harness = imageHarness();
  const editor = harness.element('editor');
  editor.childNodes = [imageFigure({ width: '60' }), imageFigure({ src: 'https://example.com/pic.png', alt: '旧图' })];

  const markdown = harness.api.editorMarkdown();
  assert.equal(markdown, '![旅行照片](assets/photo.png){width=60%}\n\n![旧图](https://example.com/pic.png)\n');
  const reopened = harness.api.markdownToHtml(markdown, 'note-1');
  assert.match(reopened, /data-src="assets\/photo\.png" draggable="false" data-width="60" style="width:60%"/);
  const legacyOpeningTag = reopened.match(/<figure[^>]*data-src="https:\/\/example\.com\/pic\.png"[^>]*>/)?.[0];
  assert.ok(legacyOpeningTag);
  assert.doesNotMatch(legacyOpeningTag, /data-width=|style="width:/);
});

test('edited image captions persist with Markdown brackets and backslashes', () => {
  const harness = imageHarness();
  const caption = '新标题 [秋日] \\ 山径 & <森林>';
  const figure = imageFigure({ alt: '原文件名.png', caption, width: '75' });
  const markdown = harness.api.blockToMarkdown(figure);
  assert.equal(markdown, '![新标题 \\[秋日\\] \\\\ 山径 & <森林>](assets/photo.png){width=75%}');

  const reopened = harness.api.markdownToHtml(markdown, 'note-1');
  assert.match(reopened, /<img[^>]*alt="新标题 \[秋日\] \\ 山径 &amp; &lt;森林&gt;"/);
  assert.match(reopened, /<figcaption>新标题 \[秋日\] \\ 山径 &amp; &lt;森林&gt;<\/figcaption>/);
  assert.doesNotMatch(reopened, /原文件名/);
});

test('an empty image caption remains empty after saving and reopening', () => {
  const harness = imageHarness();
  const markdown = harness.api.blockToMarkdown(imageFigure({ alt: '原文件名.png', caption: '' }));
  assert.equal(markdown, '![](assets/photo.png)');
  const reopened = harness.api.markdownToHtml(markdown, 'note-1');
  assert.match(reopened, /alt="" draggable="false" \/><figcaption><\/figcaption>/);
});

test('side-by-side and stacked image groups survive Markdown round trips', () => {
  const harness = imageHarness();
  for (const direction of ['row', 'column']) {
    const figures = [imageFigure({ caption: '左图', width: '60' }), imageFigure({ src: 'assets/second.png', caption: '右图' })];
    const group = {
      nodeType: 1, tagName: 'DIV', dataset: { direction },
      classList: { contains(name) { return name === 'image-group'; } },
      querySelectorAll(selector) { return selector === ':scope > figure.note-image' ? figures : []; }
    };
    const markdown = harness.api.blockToMarkdown(group);
    assert.match(markdown, new RegExp(`^:::image-group ${direction}\\n`));
    assert.match(markdown, /!\[左图\]\(assets\/photo\.png\)\{width=60%\}/);
    assert.match(markdown, /!\[右图\]\(assets\/second\.png\)/);
    const reopened = harness.api.markdownToHtml(markdown, 'note-1');
    assert.match(reopened, new RegExp(`class="image-group" contenteditable="false" data-direction="${direction}"`));
    assert.equal((reopened.match(/<figure class="note-image"/g) || []).length, 2);
  }
});

test('invalid widths fall back to the original image without unsafe sizing', () => {
  const harness = imageHarness();
  for (const suffix of ['{width=24%}', '{width=101%}', '{width=-2%}', '{width=abc%}', '{width=12.5%}']) {
    const html = harness.api.markdownToHtml(`![图](assets/photo.png)${suffix}`, 'note-1');
    assert.match(html, /<figure class="note-image"[^>]*data-src="assets\/photo\.png"/, suffix);
    assert.doesNotMatch(html, /data-width=|style="width:/, suffix);
  }
  for (const width of ['24', '101', '-2', 'abc', '12.5']) {
    assert.equal(harness.api.blockToMarkdown(imageFigure({ width })), '![旅行照片](assets/photo.png)');
  }
});

test('HTML and PDF exports retain resized width but omit editor-only selection', async () => {
  const harness = imageHarness();
  let selected = true;
  const figure = { classList: { remove(name) { if (name === 'image-resize-selected') selected = false; } } };
  const clone = {
    removeAttribute() {},
    querySelectorAll(selector) {
      if (selector === '.image-resize-selected') return [figure];
      return [];
    },
    get outerHTML() {
      return `<div class="editor-body"><figure class="note-image${selected ? ' image-resize-selected' : ''}" style="width:60%" data-width="60"><img src="data:image/png;base64,AAAA"></figure></div>`;
    }
  };
  harness.element('editor').cloneNode = () => clone;
  harness.element('note-title').value = '旅行';
  for (const nativePDF of [false, true]) {
    selected = true;
    const html = await harness.api.standaloneHtml({ nativePDF });
    assert.match(html, /style="width:60%" data-width="60"/);
    assert.doesNotMatch(html, /image-resize-selected/);
    assert.match(html, /figure\{max-width:100%/);
  }
});

test('pending AI drafts never enter saved Markdown, including nested draft nodes', () => {
  const harness = imageHarness();
  const draft = { nodeType: 1, tagName: 'SECTION', textContent: '尚未采纳的秘密草稿',
    classList: { contains(name) { return name === 'ai-inline-draft'; } } };
  const paragraph = { nodeType: 1, tagName: 'P',
    classList: { contains() { return false; } }, querySelector() { return null; },
    childNodes: [{ nodeType: 3, textContent: '原有正文' }, draft] };
  harness.element('editor').childNodes = [paragraph, draft];
  assert.equal(harness.api.editorMarkdown(), '原有正文\n');
});

test('HTML and PDF exports remove pending drafts and source highlights', async () => {
  const harness = imageHarness();
  let pending = true;
  let dimmed = true;
  const draft = { remove() { pending = false; } };
  const source = { classList: { remove() { dimmed = false; } } };
  harness.element('editor').cloneNode = () => ({
    removeAttribute() {},
    querySelectorAll(selector) {
      if (selector === '.ai-inline-draft') return [draft];
      if (selector === '.ai-draft-source,.block-control-selected') return [source];
      return [];
    },
    get outerHTML() { return `<div class="editor-body"><p${dimmed ? ' class="ai-draft-source"' : ''}>已有正文</p>${pending ? '<section>待采纳草稿</section>' : ''}</div>`; }
  });
  harness.element('note-title').value = '预览隔离';
  for (const nativePDF of [false, true]) {
    pending = true; dimmed = true;
    const html = await harness.api.standaloneHtml({ nativePDF });
    assert.match(html, /已有正文/);
    assert.doesNotMatch(html, /待采纳草稿|ai-draft-source/);
  }
});

test('invalid component syntax does not consume adjacent paragraphs', () => {
  const { api } = imageHarness();
  for (const text of [
    '![不完整\n紧接的段落', ':::link-card\nurl: https://example.com\n紧接的段落',
    ':::link-card\nurl: javascript:bad\n紧接的段落\n:::',
    ':::image-group row\n![图](assets/a.png)\n紧接的段落\n![图](assets/b.png)\n:::',
    ':::table-source\n紧接的段落', '- \n紧接的段落'
  ]) {
    const html = api.markdownToHtml(text + '\n\n## 下一节\n\n末尾文字', 'id');
    assert.ok(html.includes('紧接的段落'), html);
    assert.match(html, /<h2>下一节<\/h2><p>末尾文字<\/p>$/);
    assert.ok(!html.includes('class="link-card"'));
  }
});

test('Markdown punctuation in code and URLs stays literal, groups can follow text', () => {
  const { api } = imageHarness();
  const html = api.markdownToHtml('第一段\n:::image-group column\n![一](assets/a.png)\n![二](assets/b.png)\n:::\n\n`a\\*b` 和 [文本](https://example.org/a*b*c_(name)?a=1&b=2)', 'id');
  assert.match(html, /data-direction="column"/);
  assert.ok(html.includes('<code>a\\*b</code>'));
  assert.ok(html.includes('href="https://example.org/a*b*c_(name)?a=1&amp;b=2"'));
  assert.ok(!html.includes('\u0000'));
});
