import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageLedger, peakPeriod, measuredUsage } from './ai-usage.mjs';

test('pricing distinguishes weekday peak, weekends, holidays and exact boundaries', () => {
  assert.equal(peakPeriod('2026-10-12T01:00:00Z'), true);
  assert.equal(peakPeriod('2026-10-12T04:00:00Z'), false);
  assert.equal(peakPeriod('2026-10-12T06:00:00Z'), true);
  assert.equal(peakPeriod('2026-10-12T10:00:00Z'), false);
  assert.equal(peakPeriod('2026-10-10T02:00:00Z'), false);
  assert.equal(peakPeriod('2026-10-06T02:00:00Z'), false);
});
test('input includes cache tokens once and output includes reasoning once; missing usage stays unreported', () => {
  const result = measuredUsage({ prompt_tokens: 100, completion_tokens: 60, prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20, completion_tokens_details: { reasoning_tokens: 40 } });
  assert.equal(result.totalTokens, 160); assert.equal(result.cacheMissTokens, 20); assert.equal(result.reasoningTokens, 40);
  assert.equal(measuredUsage({}).reported, false);
  assert.equal(measuredUsage({ prompt_tokens: 100, completion_tokens: 0 }).cacheKnown, false);
});
test('every tool-loop request is persisted, daily totals and batches agree, and restart retains costs', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-ledger-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ledger = createUsageLedger(dir);
  const raw = { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 600 };
  const batch = await ledger.tracked('summary', async () => {
    await ledger.record({ model: 'deepseek-flash', effort: 'low', timestamp: '2026-10-12T02:00:00Z', raw });
    await ledger.record({ model: 'deepseek-flash', effort: 'low', timestamp: '2026-10-12T04:00:00Z', raw });
    return { updatedNotes: 1 };
  });
  assert.equal(batch.usage.totalTokens, 2200); assert.equal(batch.usage.requests, 2); assert.equal(batch.usage.cacheRate, .6);
  assert.ok(Math.abs(batch.usage.estimatedCost - .002436) < 1e-12);
  await ledger.tracked('chat', async () => { await ledger.record({ model: 'deepseek-v4-pro', effort: 'none', timestamp: '2026-10-13T01:00:00Z', raw }); return {}; });
  const restarted = await createUsageLedger(dir).snapshot('2026-10-12');
  assert.equal(restarted.totals.totalTokens, 3300); assert.equal(restarted.days.length, 2); assert.equal(restarted.days[1].summary.totalTokens, 2200);
  assert.equal(restarted.operations.length, 1); assert.equal(restarted.operations[0].estimatedCost, batch.usage.estimatedCost);
  assert.equal(restarted.recent.cacheRate, .6);
  assert.ok(!/messages|content|sk-|reasoning_content/.test(await fs.readFile(path.join(dir, 'ai-usage.jsonl'), 'utf8')));
});
test('failed turns retain already charged usage and unreported provider replies are identified', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-errors-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ledger = createUsageLedger(dir);
  await assert.rejects(ledger.tracked('chat', async () => {
    await ledger.record({ model: 'deepseek-flash', effort: 'none', raw: { prompt_tokens: 50, completion_tokens: 10, prompt_cache_hit_tokens: 0 } });
    await ledger.record({ model: 'deepseek-flash', effort: 'none', status: 'provider_error' });
    throw new Error('loop failed');
  }), error => error.usage.totalTokens === 60 && error.usage.unreportedRequests === 1);
  const history = await ledger.snapshot(); assert.equal(history.totals.totalTokens, 60); assert.equal(history.totals.unreportedRequests, 1);
});
test('custom prices apply only to new requests and concurrent appends preserve all events', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-prices-')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ledger = createUsageLedger(dir), timestamp = '2026-10-12T02:00:00Z';
  const options = { model: 'deepseek-flash', effort: 'none', timestamp, raw: { prompt_tokens: 0, completion_tokens: 1000, prompt_cache_hit_tokens: 0 } };
  await ledger.record(options);
  const prices = await ledger.pricing(); prices.models['deepseek-flash'].output = 10; await ledger.savePricing(prices);
  await Promise.all(Array.from({ length: 8 }, () => ledger.record(options)));
  const history = await ledger.snapshot(); assert.equal(history.totals.requests, 9); assert.ok(Math.abs(history.totals.estimatedCost - .088) < 1e-12);
  await assert.rejects(ledger.savePricing({ models: {} }));
});
