import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTable, splitTableRow, containsTable, tableHtml, blankTable } from './tables.js';
test('Markdown table recognises alignment, Chinese text, escaped and inline-code pipes', () => {
  const table = parseTable('| 用途 | 占比 | 说明 |\n|:---|---:|:---:|\n| **阅读** | 60% | `a|b` 与 a\\|b |');
  assert.deepEqual(table.align, ['left', 'right', 'center']); assert.equal(table.rows[0][2], '`a|b` 与 a\\|b');
  assert.deepEqual(splitTableRow('| a\\|b | ``a|b`` |'), ['a\\|b', '``a|b``']);
  assert.equal(parseTable('文字\n| a | b |\n|---|---|'), null);
  assert.equal(parseTable('| a | b |\n|---|---|\n| 1 | 2 | 3 |'), null, 'extra content is never silently dropped');
});
test('code examples remain code, empty tables render, source view escapes untrusted HTML', () => {
  assert.equal(containsTable('```markdown\n| a | b |\n|---|---|\n```'), false);
  assert.equal(containsTable('正文\n\n| a | b |\n|---|---|'), true);
  const table = blankTable(3, 2); assert.equal(parseTable(table.source).rows.length, 2);
  const html = tableHtml({ source: '<img src=x onerror=alert(1)>' }, value => value, 'source');
  assert.ok(!html.includes('<img')); assert.match(html, /&lt;img/);
});
