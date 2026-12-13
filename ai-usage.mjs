import { promises as fs, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing';
const DEFAULT_PRICING = {
  version: '2026-10-06', currency: 'CNY', source: SOURCE,
  models: {
    'deepseek-flash': { hit: 0.04, miss: 2, output: 8 },
    'deepseek-v4-pro': { hit: 0.30, miss: 9, output: 27 },
  },
  // Public holiday dates are always off-peak, including weekday holidays.
  holidays: [['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'], ['2026-04-04', '2026-04-06'],
    ['2026-05-01', '2026-05-05'], ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'], ['2026-10-01', '2026-10-07']],
};
const number = value => Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
export const chinaDay = timestamp => new Date(new Date(timestamp).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
export function peakPeriod(timestamp, holidays = DEFAULT_PRICING.holidays) {
  const china = new Date(new Date(timestamp).getTime() + 8 * 3600_000);
  const day = china.toISOString().slice(0, 10), hour = china.getUTCHours(), weekday = china.getUTCDay();
  return weekday > 0 && weekday < 6 && !holidays.some(([from, to]) => day >= from && day <= to)
    && (hour >= 9 && hour < 12 || hour >= 14 && hour < 18);
}
export function measuredUsage(raw = {}) {
  raw ||= {};
  const reported = Number.isFinite(raw.prompt_tokens) && Number.isFinite(raw.completion_tokens);
  const promptTokens = number(raw.prompt_tokens), completionTokens = number(raw.completion_tokens);
  const cached = raw.prompt_cache_hit_tokens ?? raw.prompt_tokens_details?.cached_tokens;
  const cacheKnown = Number.isFinite(cached);
  const cacheHitTokens = Math.min(promptTokens, number(cached));
  // Cache misses are part of the input, never extra input tokens.
  const cacheMissTokens = promptTokens - cacheHitTokens;
  return { reported, cacheKnown, promptTokens, completionTokens, totalTokens: promptTokens + completionTokens,
    cacheHitTokens, cacheMissTokens, reasoningTokens: Math.min(completionTokens, number(raw.completion_tokens_details?.reasoning_tokens)) };
}
export function emptyUsage() {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0,
    reasoningTokens: 0, cacheEligibleTokens: 0, unreportedRequests: 0, estimatedCost: 0, currency: 'CNY', cacheRate: null };
}
function accumulate(total, event) {
  total.requests++;
  for (const field of ['promptTokens', 'completionTokens', 'totalTokens', 'cacheHitTokens', 'cacheMissTokens', 'reasoningTokens']) total[field] += event[field] || 0;
  total.estimatedCost += event.estimatedCost || 0;
  if (!event.reported) total.unreportedRequests++;
  if (event.cacheKnown) total.cacheEligibleTokens += event.promptTokens;
  total.cacheRate = total.cacheEligibleTokens ? total.cacheHitTokens / total.cacheEligibleTokens : null;
  return total;
}

export function createUsageLedger(dataDir) {
  const file = path.join(dataDir, 'ai-usage.jsonl'), pricingFile = path.join(dataDir, 'ai-pricing.json');
  const context = new AsyncLocalStorage();
  let queue = Promise.resolve(), cached = null;
  async function pricing() {
    try { return { ...DEFAULT_PRICING, ...JSON.parse(await fs.readFile(pricingFile, 'utf8')) }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; return structuredClone(DEFAULT_PRICING); }
  }
  async function savePricing(value) {
    const models = {};
    for (const model of Object.keys(DEFAULT_PRICING.models)) {
      const rates = value.models?.[model];
      if (!rates || ['hit', 'miss', 'output'].some(key => typeof rates[key] !== 'number' || !Number.isFinite(rates[key]) || rates[key] < 0 || rates[key] > 10000)) throw new Error('请输入有效的每百万 Token 单价');
      models[model] = { hit: rates.hit, miss: rates.miss, output: rates.output };
    }
    const holidays = value.holidays ?? DEFAULT_PRICING.holidays;
    if (!Array.isArray(holidays) || holidays.length > 100 || holidays.some(range => !Array.isArray(range) || range.length !== 2 || range.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) || range[0] > range[1])) throw new Error('节假日日期格式无效');
    const result = { ...DEFAULT_PRICING, models, holidays, version: new Date().toISOString() };
    await fs.mkdir(dataDir, { recursive: true });
    const temp = `${pricingFile}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    await fs.rename(temp, pricingFile);
    return result;
  }
  async function record({ model, effort, raw, timestamp = new Date().toISOString(), status = 'ok' }) {
    const config = await pricing(), operation = context.getStore();
    const rates = config.models[model];
    const peak = peakPeriod(timestamp, config.holidays), factor = peak ? 1 : 0.5;
    const usage = measuredUsage(raw);
    const estimatedCost = usage.reported && rates ? (usage.cacheHitTokens * rates.hit + usage.cacheMissTokens * rates.miss + usage.completionTokens * rates.output) * factor / 1_000_000 : null;
    const event = { id: randomUUID(), operationId: operation?.id || randomUUID(), kind: operation?.kind || 'chat', timestamp,
      day: chinaDay(timestamp), model, effort, status, ...usage, estimatedCost, currency: 'CNY',
      period: peak ? 'peak' : 'off-peak', priceVersion: config.version, rates: rates ? { hit: rates.hit * factor, miss: rates.miss * factor, output: rates.output * factor } : null };
    if (operation) accumulate(operation.usage, event);
    const pending = queue.then(async () => {
      await fs.mkdir(dataDir, { recursive: true });
      const handle = await fs.open(file, 'a', 0o600);
      try { await handle.write(JSON.stringify(event) + '\n'); await handle.sync(); }
      finally { await handle.close(); }
      cached = null;
    });
    queue = pending.catch(() => {});
    try { await pending; }
    catch { if (operation) operation.usage.persistenceError = true; }
    return event;
  }
  async function tracked(kind, task) {
    const operation = { id: randomUUID(), kind, usage: emptyUsage() };
    return context.run(operation, async () => {
      try { const result = await task(); return { ...result, usage: { ...operation.usage, operationId: operation.id } }; }
      catch (error) { error.usage = { ...operation.usage, operationId: operation.id }; throw error; }
    });
  }
  async function snapshot(date) {
    await queue;
    const stat = await fs.stat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    const stamp = stat ? `${stat.size}:${stat.mtimeMs}` : 'empty';
    if (!cached || cached.stamp !== stamp) {
      const totals = emptyUsage(), days = new Map(), events = [], recent = [];
      if (stat) {
        const reader = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
        for await (const line of reader) {
          let event; try { event = JSON.parse(line); } catch { continue; } // Interrupted last write must not hide earlier history.
          if (!event.day || !event.timestamp || !event.id) continue;
          accumulate(totals, event);
          if (!days.has(event.day)) days.set(event.day, { day: event.day, ...emptyUsage(), summary: emptyUsage(), chat: emptyUsage() });
          const day = days.get(event.day); accumulate(day, event); accumulate(event.kind === 'summary' ? day.summary : day.chat, event);
          events.push(event);
          if (event.reported && event.cacheKnown) { recent.push(event); if (recent.length > 20) recent.shift(); }
        }
      }
      const recentUsage = emptyUsage(); recent.forEach(event => accumulate(recentUsage, event));
      cached = { stamp, totals, days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)), events, recent: recentUsage };
    }
    const today = chinaDay(new Date());
    const operations = new Map();
    for (const event of cached.events) {
      if (date && event.day !== date) continue;
      if (!operations.has(event.operationId)) operations.set(event.operationId, { operationId: event.operationId, kind: event.kind,
        timestamp: event.timestamp, day: event.day, models: [], ...emptyUsage() });
      const item = operations.get(event.operationId); accumulate(item, event);
      if (!item.models.includes(event.model)) item.models.push(event.model);
    }
    return { totals: cached.totals, today: cached.days.find(item => item.day === today) || { day: today, ...emptyUsage() },
      days: cached.days, recent: cached.recent, operations: [...operations.values()].reverse().slice(0, 100),
      pricing: await pricing(), timezone: 'Asia/Shanghai', recordedSince: cached.events[0]?.timestamp || null };
  }
  return { record, tracked, snapshot, pricing, savePricing };
}
