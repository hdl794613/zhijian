const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const count = value => Number(value || 0).toLocaleString('zh-CN');
export const money = value => `¥${Number(value || 0).toFixed(Number(value || 0) >= 1 ? 2 : 6).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')}`;
const percent = value => value == null ? '—' : `${(value * 100).toFixed(1)}%`;
const dayOperations = new Map();
let snapshot = null, timer = null, pending = null, overlay = null, selectedDay = null, editingPrices = false;

export function usageMarkup(usage, label = '本次') {
  if (!usage) return '';
  return `<button class="ai-call-usage" type="button" data-usage-open title="查看每日用量与费用"><span>${esc(label)} · ${count(usage.totalTokens ?? (usage.promptTokens || 0) + (usage.completionTokens || 0))} Token</span><span>输入 ${count(usage.promptTokens)} · 输出 ${count(usage.completionTokens)}</span><span>${money(usage.estimatedCost)} 预估 · Cache ${percent(usage.cacheRate)}</span>${usage.unreportedRequests ? '<span>部分请求未返回用量</span>' : ''}${usage.persistenceError ? '<span>用量历史保存失败</span>' : ''}</button>`;
}
export function usageText(usage) {
  return usage ? `${count(usage.totalTokens)} Token · ${money(usage.estimatedCost)} 预估${usage.unreportedRequests ? '（部分用量未返回）' : ''}` : '';
}
async function get(url, options) {
  const response = await fetch(url, options); const result = await response.json();
  if (!response.ok) throw new Error(result.error || '用量暂时无法读取');
  return result;
}
function updateCard() {
  const card = document.querySelector('#ai-usage-card');
  if (!card) return;
  if (!snapshot) { card.innerHTML = '<span class="usage-card-heading">AI 用量</span><span class="usage-card-muted">正在读取…</span>'; return; }
  const signature = JSON.stringify([snapshot.today.totalTokens, snapshot.today.estimatedCost, snapshot.recent.cacheRate]);
  if (card.dataset.usageSignature === signature) return;
  card.dataset.usageSignature = signature;
  card.innerHTML = `<span class="usage-card-heading">今日用量 <span>↗</span></span><strong>${count(snapshot.today.totalTokens)} <small>Token</small></strong><span class="usage-card-bottom"><span>${money(snapshot.today.estimatedCost)} 预估</span><span>Cache ${percent(snapshot.recent.cacheRate)}</span></span>`;
  card.title = '查看按日记录的输入、输出、缓存与预估费用；Cache 为最近 20 次有缓存统计的请求';
}
export async function refreshUsage() {
  if (pending) return pending;
  const queryDay = overlay && selectedDay;
  pending = get('/api/ai/usage' + (queryDay ? `?date=${queryDay}` : '')).then(result => {
    if (!result.today || !result.totals || !result.recent || !Array.isArray(result.days) || !Array.isArray(result.operations)) throw new Error('用量暂时无法读取');
    snapshot = result; dayOperations.set(queryDay || result.today.day, result.operations.filter(item => item.day === (queryDay || result.today.day))); updateCard(); if (overlay && !editingPrices) renderHistory(); return result;
  })
    .catch(error => { const card = document.querySelector('#ai-usage-card'); if (card && !snapshot) card.innerHTML = '<span class="usage-card-heading">AI 用量</span><span class="usage-card-muted">暂时无法读取 · 点击重试</span>'; throw error; })
    .finally(() => { pending = null; });
  return pending;
}
export function mountUsageCard() {
  updateCard();
  if (!timer) {
    refreshUsage().catch(() => {});
    timer = setInterval(() => { if (!document.hidden) refreshUsage().catch(() => {}); }, 2000);
    document.addEventListener('ai-usage-updated', () => refreshUsage().catch(() => {}));
    document.addEventListener('click', event => { if (event.target.closest('[data-usage-open]')) openUsageHistory(); });
  }
}
function metric(label, value, hint = '') { return `<div class="usage-metric"><small>${label}</small><strong>${value}</strong>${hint ? `<span>${hint}</span>` : ''}</div>`; }
function details() {
  const day = snapshot?.days?.find(item => item.day === selectedDay) || { totalTokens: 0, promptTokens: 0, completionTokens: 0 };
  return `<div class="usage-day-heading"><h3>${esc(selectedDay)}<span>按北京时间</span></h3><span>${count(day.requests)} 次模型请求</span></div><div class="usage-metrics">${metric('总 Token', count(day.totalTokens), '输入 + 输出')}${metric('预估费用', money(day.estimatedCost), '人民币')}${metric('输入 Token', count(day.promptTokens), `缓存命中 ${count(day.cacheHitTokens)} · 未命中 ${count(day.cacheMissTokens)}`)}${metric('输出 Token', count(day.completionTokens), `包含模型思考${day.reasoningTokens ? ` ${count(day.reasoningTokens)} Token` : '和工具调用输出'}`)}</div>
    <div class="usage-kind-row"><span>灵感 AI <b>${count(day.chat?.totalTokens)} Token · ${money(day.chat?.estimatedCost)}</b></span><span>摘要 <b>${count(day.summary?.totalTokens)} Token · ${money(day.summary?.estimatedCost)}</b></span></div>
    ${day.unreportedRequests ? `<p class="usage-notice">${day.unreportedRequests} 次请求未返回 Token 统计，未计入费用；以平台账单为准。</p>` : ''}
    <div class="usage-operations">${(dayOperations.get(selectedDay) || []).map(item => `<div class="usage-operation"><div><b>${item.kind === 'summary' ? '更新摘要' : '灵感 AI'}</b><small>${new Date(item.timestamp).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit' })} · ${esc(item.models.join(' / '))} · ${item.requests} 次请求</small></div><div><b>${count(item.totalTokens)} Token</b><small>输入 ${count(item.promptTokens)} · 输出 ${count(item.completionTokens)}</small></div><div><b>${money(item.estimatedCost)}</b><small>Cache ${percent(item.cacheRate)}</small></div></div>`).join('') || '<p class="usage-empty">这一天还没有 AI 用量记录。</p>'}</div>`;
}
function renderHistory() {
  if (!overlay || !snapshot) return;
  selectedDay ||= snapshot.today.day;
  const signature = JSON.stringify([snapshot, selectedDay, dayOperations.get(selectedDay)]);
  if (overlay.dataset.view === 'history' && overlay.dataset.usageSignature === signature) return;
  overlay.dataset.view = 'history'; overlay.dataset.usageSignature = signature;
  // Replacing the panel must not steal focus or reset the user's scrolling while polling.
  const oldScroll = overlay.querySelector('.usage-detail')?.scrollTop || 0;
  const focusDay = document.activeElement?.dataset?.usageDay;
  const focusAction = document.activeElement?.hasAttribute('data-usage-close') ? '[data-usage-close]' : document.activeElement?.hasAttribute('data-usage-prices') ? '[data-usage-prices]' : null;
  const navScroll = overlay.querySelector('nav')?.scrollTop || 0;
  overlay.innerHTML = `<section class="usage-dialog" role="dialog" aria-modal="true" aria-label="AI 用量与费用"><header><div><small>DEEPSEEK · 使用记录</small><h2>用量与费用</h2></div><button type="button" data-usage-close aria-label="关闭用量记录">×</button></header><div class="usage-overview"><span>累计 <b>${count(snapshot.totals.totalTokens)} Token</b> · ${money(snapshot.totals.estimatedCost)} 预估</span><span>最近 Cache <b>${percent(snapshot.recent.cacheRate)}</b></span></div><div class="usage-content"><nav aria-label="按日期查看用量">${[snapshot.today.day, ...snapshot.days.map(day => day.day).filter(day => day !== snapshot.today.day)].map(date => { const day = snapshot.days.find(item => item.day === date); return `<button type="button" data-usage-day="${date}" class="${selectedDay === date ? 'active' : ''}" aria-pressed="${selectedDay === date}"><b>${date === snapshot.today.day ? '今天' : date}</b><span>${count(day?.totalTokens)} Token</span><small>${money(day?.estimatedCost)}</small></button>`; }).join('')}</nav><div class="usage-detail">${details()}</div></div><footer><p>记录从本版本开始，包含摘要与 Agent 每一步调用。Cache 为最近 20 次有统计的请求的输入命中比例。按官方人民币价格、缓存折扣与高峰/空闲时段估算，以 DeepSeek 账单为准。</p><button type="button" data-usage-prices>计费单价</button></footer></section>`;
  overlay.querySelector('.usage-detail').scrollTop = oldScroll;
  overlay.querySelector('nav').scrollTop = navScroll;
  if (focusDay) overlay.querySelector(`[data-usage-day="${focusDay}"]`)?.focus({ preventScroll: true });
  else if (focusAction) overlay.querySelector(focusAction)?.focus({ preventScroll: true });
}
function renderPrices() {
  editingPrices = true;
  overlay.dataset.view = 'prices';
  const pricing = snapshot.pricing;
  overlay.innerHTML = `<form class="usage-dialog usage-prices" role="dialog" aria-modal="true" aria-label="计费单价"><header><div><small>PRICING · 人民币 / 百万 Token</small><h2>费用估算单价</h2></div><button type="button" data-usage-close aria-label="关闭用量记录">×</button></header><div class="usage-price-fields"><p>以下为高峰时段单价，空闲时段自动减半。修改只影响之后的请求，历史金额保留当时的单价。</p>${Object.entries(pricing.models).map(([model, rates]) => `<fieldset><legend>${esc(model)}</legend>${[['hit', '输入 · 缓存命中'], ['miss', '输入 · 缓存未命中'], ['output', '输出']].map(([key, label]) => `<label>${label}<input type="number" name="${model}.${key}" min="0" max="10000" step="any" required value="${rates[key]}"></label>`).join('')}</fieldset>`).join('')}<label>中国法定节假日 · 全天空闲价<textarea name="holidays" rows="7">${pricing.holidays.map(range => range.join(' / ')).join('\n')}</textarea><small>每行一段日期，例如 2026-10-01 / 2026-10-07；可补充之后年份。</small></label><p class="usage-price-source">价格依据 <a href="${esc(pricing.source)}" target="_blank" rel="noopener noreferrer">DeepSeek 官方价格</a> · 更新于 ${esc(pricing.version.slice(0, 10))}</p><p data-price-error role="alert"></p></div><footer><button type="button" data-usage-back>返回使用记录</button><button type="submit">保存单价</button></footer></form>`;
  overlay.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault(); const form = event.currentTarget, fields = Object.fromEntries(new FormData(form));
    const models = Object.fromEntries(Object.keys(pricing.models).map(model => [model, Object.fromEntries(['hit', 'miss', 'output'].map(key => [key, Number(fields[`${model}.${key}`])]))]));
    const holidays = fields.holidays.split('\n').map(line => line.trim()).filter(Boolean).map(line => line.split('/').map(value => value.trim()));
    form.querySelector('[type=submit]').disabled = true;
    try { snapshot.pricing = await get('/api/ai/pricing', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ models, holidays }) }); editingPrices = false; renderHistory(); }
    catch (error) { form.querySelector('[data-price-error]').textContent = error.message; form.querySelector('[type=submit]').disabled = false; }
  });
}
export async function openUsageHistory() {
  if (overlay) return;
  const previousFocus = document.activeElement;
  overlay = document.createElement('div'); overlay.className = 'usage-overlay';
  overlay.innerHTML = '<section class="usage-dialog" role="dialog" aria-label="AI 用量与费用"><p class="usage-empty">正在读取使用记录…</p><button type="button" data-usage-close>关闭</button></section>';
  document.body.append(overlay);
  selectedDay = null; editingPrices = false;
  const close = () => { overlay?.remove(); overlay = null; document.removeEventListener('keydown', keyboard); previousFocus?.isConnected && previousFocus.focus({ preventScroll: true }); };
  function keyboard(event) {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Tab' && overlay) {
      const fields = [...overlay.querySelectorAll('button,input,textarea,a')].filter(item => !item.disabled);
      if (event.shiftKey && document.activeElement === fields[0]) { event.preventDefault(); fields.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === fields.at(-1)) { event.preventDefault(); fields[0]?.focus(); }
    }
  }
  document.addEventListener('keydown', keyboard);
  overlay.addEventListener('click', async event => {
    if (event.target === overlay || event.target.closest('[data-usage-close]')) return close();
    const date = event.target.closest('[data-usage-day]')?.dataset.usageDay;
    if (date) {
      selectedDay = date;
      try { const dayData = await get(`/api/ai/usage?date=${date}`); if (!overlay) return; dayOperations.set(date, dayData.operations); renderHistory(); }
      catch (error) { if (overlay) overlay.querySelector('.usage-detail').textContent = error.message; }
    }
    if (event.target.closest('[data-usage-prices]')) renderPrices();
    if (event.target.closest('[data-usage-back]')) { editingPrices = false; renderHistory(); }
  });
  try { await refreshUsage(); overlay?.querySelector('[data-usage-close]')?.focus(); }
  catch (error) { if (overlay) overlay.querySelector('p').textContent = error.message; }
}
