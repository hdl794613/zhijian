import { usageMarkup } from './usage-ui.js';
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const modelChoices = [['deepseek-flash', 'DeepSeek Flash'], ['deepseek-v4-pro', 'DeepSeek V4 Pro']];
const effortChoices = [['none', '关闭思考'], ['low', '低思考'], ['high', '高思考'], ['max', '最高思考']];
const request = async (url, options = {}) => {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options,
    body: options.body ? JSON.stringify(options.body) : undefined });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(result.error || `请求失败（${response.status}）`); error.status = response.status; error.usage = result.usage; throw error; }
  return result;
};

let panel = null;
let panelContext = null;
let messages = [];
let proposal = null;
let pending = false;
let conversationId = null;
let composerDraft = '';
let busyChangeId = null;
let actionError = '';
let summaryPending = false;
let summaryRefreshPromise = null;
let summaryFeedback = '';
let summaryHasError = false;
let summaryUsage = null;
let targetValue = 'auto';
let selectedText = '';
let modelValue = 'deepseek-flash';
let effortValue = 'low';
let modelPreferencesLoaded = false;
let summaryRefreshTimer = null;

const actionLabels = { append: '追加内容', insert: '插入内容', replace: '替换全文', replace_selection: '修改圈选', create: '新建笔记' };
const proposalHandlers = { accept: acceptChange, discard: discardChange };
const isBusy = () => pending || summaryPending || Boolean(busyChangeId);

async function notifyProposal(context = panelContext) {
  await context?.onProposal?.(proposal, proposalHandlers);
}

export function getAIProposal() { return proposal; }

function targetOptions() {
  const state = panelContext.getState();
  return `<option value="auto">自动判断 · 整个资料库</option><optgroup label="文件夹">${state.folders.map(folder => `<option value="folder:${folder.id}">${escapeHtml(folder.name)}</option>`).join('')}</optgroup><optgroup label="笔记">${state.notes.map(note => `<option value="note:${note.id}">${escapeHtml(note.title)}</option>`).join('')}</optgroup>`;
}

function summaryItem() {
  const state = panelContext.getState();
  const [kind, id] = targetValue.split(':');
  return kind === 'folder' ? state.folders.find(folder => folder.id === id) : kind === 'note' ? state.notes.find(note => note.id === id) : state.notes.find(note => note.id === state.note?.id) || state.note;
}

function summaryMarkup() {
  const item = summaryItem();
  const stale = item?.summaryStale || item?.summaryDirty;
  const text = item?.summary || (item?.summaryError ? `摘要尚未生成：${item.summaryError}` : '尚未生成摘要。点击“更新全部摘要”，整理有变更的文档与文件夹。');
  return `<div class="ai-summary-heading"><b>${targetValue === 'auto' ? '当前笔记摘要' : '目标摘要'}</b>${stale && item?.summary ? '<span class="ai-summary-stale">内容已变更</span>' : ''}</div><p>${escapeHtml(text)}</p>${stale && item?.summary ? '<small class="ai-summary-hint">这里是上次的摘要，更新后会与正文一致。</small>' : ''}<div class="ai-summary-footer"><button type="button" data-ai-refresh ${isBusy() ? 'disabled' : ''}>${summaryPending ? '正在更新摘要…' : '更新全部摘要'}</button><small>仅在点击时更新</small></div>${summaryFeedback ? `<div class="ai-summary-feedback ${summaryHasError ? 'error' : ''}" role="${summaryHasError ? 'alert' : 'status'}">${escapeHtml(summaryFeedback)}${usageMarkup(summaryUsage, '摘要批次')}</div>` : ''}`;
}

function toolActivityMarkup(activity) {
  if (!Array.isArray(activity) || !activity.length) return '';
  const toolLabels = { read_note: '阅读笔记', read_summary: '阅读摘要', search_notes: '搜索笔记', list_folders: '查看文件夹', list_notes: '查找笔记', read_folder_summary: '阅读文件夹摘要', search_web: '搜索资料', propose_change: '拟写草稿', propose_edit: '编辑草稿', append_note: '补充笔记', create_note: '新建草稿', insert_text: '插入草稿', edit_note: '修改草稿' };
  const entries = activity.map(item => {
    const name = typeof item === 'string' ? item : item.label || item.name || item.tool || item.toolName;
    return `${toolLabels[name] || '查阅或整理资料'}${item.status === 'error' ? ' · 未完成' : ''}`;
  });
  return `<details class="ai-tool-activity"><summary>已调用 ${entries.length} 次工具</summary><div>${entries.map(entry => `<span>${escapeHtml(entry)}</span>`).join('')}</div></details>`;
}

function renderPanel({ scrollToLatest = false } = {}) {
  if (!panel) return;
  const state = panelContext.getState();
  const [targetKind, targetId] = targetValue.split(':');
  if (targetKind === 'note' && !state.notes.some(note => note.id === targetId) || targetKind === 'folder' && !state.folders.some(folder => folder.id === targetId)) targetValue = 'auto';
  const oldHistory = panel.querySelector('.ai-history');
  const scrollTop = oldHistory?.scrollTop || 0;
  const nearBottom = !oldHistory || oldHistory.scrollHeight - scrollTop - oldHistory.clientHeight < 40;
  const focusedInput = document.activeElement === panel.querySelector('.ai-composer textarea');
  const caretStart = focusedInput ? document.activeElement.selectionStart : null;
  const caretEnd = focusedInput ? document.activeElement.selectionEnd : null;
  const previousSummary = panel.querySelector('.ai-summary');
  const summaryOpen = summaryPending || (previousSummary ? previousSummary.open : Boolean(summaryFeedback));
  const history = messages.map(item => `<div class="ai-message ${item.role}"><small>${item.role === 'user' ? '你' : '纸间 AI'}</small><div>${escapeHtml(item.content)}</div>${toolActivityMarkup(item.toolActivity)}${usageMarkup(item.usage, '本轮')}</div>`).join('');
  const changeCards = proposal?.changes?.map(change => `<div class="ai-change"><div class="ai-change-label"><b>${escapeHtml(actionLabels[change.action] || '修改笔记')}</b><span title="${escapeHtml(change.title || change.noteTitle || '')}">${escapeHtml(change.title || change.noteTitle || '当前笔记')}</span></div><button type="button" data-ai-preview="${escapeHtml(change.changeId)}" ${busyChangeId ? 'disabled' : ''}>查看文内草稿 <span aria-hidden="true">↗</span></button><div class="ai-change-controls"><button type="button" data-ai-discard="${escapeHtml(change.changeId)}" aria-label="放弃这段草稿" ${isBusy() ? 'disabled' : ''}>放弃</button><button type="button" data-ai-accept="${escapeHtml(change.changeId)}" ${isBusy() ? 'disabled' : ''}>${busyChangeId === change.changeId ? '处理中…' : '采纳'}</button></div></div>`).join('') || '';
  panel.innerHTML = `<div class="ai-panel-head"><div><span class="ai-sparkle">✦</span><strong>灵感 AI</strong><small>与你一起写作</small></div><div class="ai-panel-head-actions"><button type="button" data-ai-new title="开启新对话" aria-label="开启新对话" ${isBusy() ? 'disabled' : ''}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6"/><path d="m15 4 5 5M11 13l3-6 4-4a2.1 2.1 0 0 1 3 3l-4 4-6 3Z"/></svg></button><button type="button" data-ai-close aria-label="关闭 AI 面板">×</button></div></div>
    <div class="ai-panel-controls"><label>写作范围<select data-ai-target ${pending ? 'disabled' : ''}>${targetOptions()}</select></label><div class="ai-model-row"><label>模型<select data-ai-model ${pending ? 'disabled' : ''}>${modelChoices.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label><label>思考档位<select data-ai-effort ${pending ? 'disabled' : ''}>${effortChoices.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label></div></div>
    <details class="ai-summary" ${summaryOpen ? 'open' : ''}><summary>摘要 <span>手动更新</span></summary><div class="ai-summary-content">${summaryMarkup()}</div></details>
    ${selectedText ? `<div class="ai-selection"><b>已圈选文字</b><p>${escapeHtml(selectedText.slice(0, 300))}${selectedText.length > 300 ? '…' : ''}</p><button type="button" data-ai-clear-selection>移除圈选</button></div>` : ''}
    <div class="ai-history" role="log" aria-label="AI 对话记录">${history || '<div class="ai-empty"><span>✦</span><strong>从一个想法开始</strong><p>查找笔记、整理资料、续写或修改。<br>AI 会按需读取内容，草稿在正文中逐段采纳。</p></div>'}${pending ? '<div class="ai-wait" role="status">正在查阅资料与撰写…</div>' : ''}</div>
    ${proposal?.changes?.length ? `<div class="ai-proposal"><div class="ai-proposal-title"><strong>${proposal.changes.length} 段待采纳的草稿</strong><span>在正文中预览</span></div>${changeCards}</div>` : ''}
    ${actionError ? `<div class="ai-action-error" role="alert">${escapeHtml(actionError)}</div>` : ''}
    <form class="ai-composer"><textarea name="message" rows="3" maxlength="12000" aria-label="给 AI 的消息" placeholder="查找相关笔记，继续写一段；或告诉我想怎样修改…" required></textarea><div><span>${conversationId ? '继续对话 · ' : ''}⌘ ↵ 发送</span><button type="submit" ${isBusy() ? 'disabled' : ''}>${pending ? '生成中…' : '发送 ↗'}</button></div></form>`;
  panel.querySelector('[data-ai-target]').value = targetValue;
  panel.querySelector('[data-ai-model]').value = modelValue;
  panel.querySelector('[data-ai-effort]').value = effortValue;
  panel.querySelector('[data-ai-close]').addEventListener('click', closeAIPanel);
  panel.querySelector('[data-ai-new]').addEventListener('click', () => newConversation().catch(() => {}));
  panel.querySelector('[data-ai-target]').addEventListener('change', event => { targetValue = event.target.value; renderPanel(); });
  panel.querySelector('[data-ai-model]').addEventListener('change', event => { modelValue = event.target.value; });
  panel.querySelector('[data-ai-effort]').addEventListener('change', event => { effortValue = event.target.value; });
  panel.querySelector('[data-ai-refresh]').addEventListener('click', () => refreshAllSummaries().catch(() => {}));
  panel.querySelector('[data-ai-clear-selection]')?.addEventListener('click', () => { selectedText = ''; renderPanel(); });
  panel.querySelectorAll('[data-ai-preview]').forEach(button => button.addEventListener('click', async () => {
    try { await panelContext.previewChange?.(button.dataset.aiPreview); }
    catch (error) { actionError = `无法查看草稿：${error.message}`; renderPanel(); }
  }));
  panel.querySelectorAll('[data-ai-discard]').forEach(button => button.addEventListener('click', () => discardChange(button.dataset.aiDiscard).catch(() => {})));
  panel.querySelectorAll('[data-ai-accept]').forEach(button => button.addEventListener('click', () => acceptChange(button.dataset.aiAccept).catch(() => {})));
  const form = panel.querySelector('.ai-composer');
  const input = form.querySelector('textarea');
  input.value = composerDraft;
  input.addEventListener('input', () => { composerDraft = input.value; });
  form.addEventListener('submit', sendMessage);
  input.addEventListener('keydown', event => { if (!event.isComposing && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!isBusy()) form.requestSubmit(); } });
  const currentHistory = panel.querySelector('.ai-history');
  currentHistory.scrollTop = scrollToLatest || nearBottom ? currentHistory.scrollHeight : scrollTop;
  if (focusedInput) { input.focus({ preventScroll: true }); input.setSelectionRange(Math.min(caretStart, input.value.length), Math.min(caretEnd, input.value.length)); }
}

async function sendMessage(event) {
  event.preventDefault();
  if (isBusy()) return;
  const input = event.currentTarget.querySelector('textarea');
  const message = input.value.trim();
  if (!message) return;
  const [kind, id] = targetValue.split(':');
  const context = panelContext;
  const note = context.getState().note;
  const payload = { message, conversationId, model: modelValue, effort: effortValue,
    target: kind === 'auto' ? { kind: 'auto' } : { kind, id }, currentNoteId: note?.virtual ? undefined : note?.id, selectedText };
  messages.push({ role: 'user', content: message });
  composerDraft = ''; actionError = ''; pending = true; renderPanel({ scrollToLatest: true });
  try {
    await context.saveCurrent();
    const result = await request('/api/ai/chat', { method: 'POST', body: payload });
    conversationId = result.conversationId || conversationId;
    messages.push({ role: 'assistant', content: result.reply || '已完成。', toolActivity: result.toolActivity, usage: result.usage });
    if (result.proposalId && result.changes?.length) {
      const incoming = result.changes.map(change => ({ ...change, proposalId: result.proposalId }));
      const replacedIds = new Set(incoming.map(change => change.replacesChangeId).filter(Boolean));
      const incomingIds = new Set(incoming.map(change => change.changeId));
      const previous = proposal?.changes || [];
      const retained = previous.filter(change => !replacedIds.has(change.changeId) && !incomingIds.has(change.changeId));
      const removedIds = previous.filter(change => replacedIds.has(change.changeId)).map(change => change.changeId);
      proposal = { id: result.proposalId, changes: [...incoming, ...retained] };
      await notifyProposal(context);
      for (const changeId of removedIds) await context.onDiscarded?.(changeId);
    }
  } catch (error) {
    messages.push({ role: 'assistant', content: `请求未完成：${error.message}`, usage: error.usage });
    if (!composerDraft) composerDraft = message;
  }
  finally { pending = false; renderPanel(); document.dispatchEvent(new CustomEvent('ai-usage-updated')); }
}

async function acceptChange(changeId) {
  if (isBusy()) throw new Error('请先等待当前 AI 操作完成');
  if (!proposal) throw new Error('这段草稿已经处理');
  const currentProposal = proposal;
  const change = currentProposal.changes.find(change => change.changeId === changeId);
  if (!change) throw new Error('这段草稿已经处理');
  const proposalId = change.proposalId || currentProposal.id;
  const context = panelContext;
  busyChangeId = changeId; actionError = ''; renderPanel();
  try {
    await context.setEditorLocked?.(true);
    await context.saveCurrent();
    const result = await request('/api/ai/apply', { method: 'POST', body: { proposalId, changeId } });
    removeChange(changeId, result.remainingChanges, proposalId);
    // Keep the inline preview visible until the saved note is ready to replace it.
    try { await context.onApplied(result.applied || [], proposal); }
    finally { await notifyProposal(context); }
    selectedText = '';
  } catch (error) { actionError = `采纳失败：${error.message}`; throw error; }
  finally { await context.setEditorLocked?.(false); busyChangeId = null; renderPanel(); }
}

function removeChange(changeId, remainingChanges, proposalId) {
  if (!proposal) return;
  let changes;
  if (Array.isArray(remainingChanges)) {
    const remaining = new Map(remainingChanges.map(change => [change.changeId, { ...change, proposalId }]));
    const existingIds = new Set(proposal.changes.map(change => change.changeId));
    changes = proposal.changes.flatMap(change => (change.proposalId || proposal.id) === proposalId ? remaining.get(change.changeId) || [] : change);
    changes.push(...[...remaining.values()].filter(change => !existingIds.has(change.changeId)));
  } else changes = proposal.changes.filter(change => change.changeId !== changeId);
  proposal = changes.length ? { ...proposal, changes } : null;
}

async function discardChange(changeId) {
  if (isBusy()) throw new Error('请先等待当前 AI 操作完成');
  const change = proposal?.changes.find(change => change.changeId === changeId);
  if (!change) throw new Error('这段草稿已经处理');
  const proposalId = change.proposalId || proposal.id;
  const context = panelContext;
  busyChangeId = changeId; actionError = ''; renderPanel();
  try {
    let result;
    try { result = await request('/api/ai/discard', { method: 'POST', body: { proposalId, changeId } }); }
    catch (error) {
      if (error.status !== 404) throw error;
      result = {};
      messages.push({ role: 'assistant', content: '这段草稿已失效，已从待采纳列表中移除。需要时可以重新生成。' });
    }
    removeChange(changeId, result.remainingChanges, proposalId);
    await notifyProposal(context);
    await context.onDiscarded?.(changeId);
  } catch (error) { actionError = `放弃失败：${error.message}`; throw error; }
  finally { busyChangeId = null; renderPanel(); }
}

async function newConversation() {
  if (isBusy()) return;
  const context = panelContext;
  const discardedIds = [];
  busyChangeId = '*'; actionError = ''; renderPanel();
  try {
    const proposalIds = new Set(proposal?.changes?.map(change => change.proposalId || proposal.id) || []);
    for (const proposalId of proposalIds) {
      try { await request('/api/ai/discard', { method: 'POST', body: { proposalId } }); }
      catch (error) { if (error.status !== 404) throw error; }
      const remaining = proposal.changes.filter(change => {
        if ((change.proposalId || proposal.id) !== proposalId) return true;
        discardedIds.push(change.changeId);
        return false;
      });
      proposal = remaining.length ? { ...proposal, changes: remaining } : null;
    }
    proposal = null; messages = []; conversationId = null; selectedText = '';
    await notifyProposal(context);
    for (const changeId of discardedIds) await context.onDiscarded?.(changeId);
  } catch (error) {
    await notifyProposal(context);
    for (const changeId of discardedIds) await context.onDiscarded?.(changeId);
    actionError = `无法开启新对话：${error.message}`; throw error;
  }
  finally { busyChangeId = null; renderPanel(); panel?.querySelector('textarea')?.focus(); }
}

export async function refreshAllSummaries(context = panelContext) {
  if (summaryRefreshPromise) return summaryRefreshPromise;
  if (isBusy()) throw new Error('请先等待当前 AI 操作完成，再更新摘要');
  if (!context?.saveCurrent || !context?.refreshState) throw new Error('笔记状态尚未就绪');
  summaryPending = true; summaryFeedback = '正在整理所有有变更的文档，完成后更新文件夹摘要…'; summaryHasError = false; summaryUsage = null;
  renderPanel();
  summaryRefreshPromise = Promise.resolve().then(async () => {
  try {
    await context.saveCurrent();
    const result = await request('/api/ai/summaries/refresh', { method: 'POST' });
    summaryUsage = result.usage;
    await context.refreshState();
    const count = value => Array.isArray(value) ? value.length : Number(value || 0);
    const notes = count(result.updatedNotes), folders = count(result.updatedFolders), unchanged = count(result.unchangedNotes);
    const errors = Array.isArray(result.errors) ? result.errors : [];
    summaryHasError = errors.length > 0;
    summaryFeedback = notes || folders ? `已更新 ${notes} 篇笔记、${folders} 个文件夹的摘要。` : errors.length ? '部分摘要尚未完成，已保留上次结果。' : '摘要已与正文一致，无需重复生成。';
    if (unchanged) summaryFeedback += ` ${unchanged} 篇内容未变更。`;
    if (errors.length) summaryFeedback += ` ${errors.length} 项未完成：${errors.slice(0, 3).map(item => typeof item === 'string' ? item : item.error || item.message || '请求失败').join('；')}${errors.length > 3 ? '；其余错误见对应文档的摘要状态。' : ''}`;
    return result;
  } catch (error) { summaryHasError = true; summaryUsage = error.usage; summaryFeedback = `更新未完成：${error.message}`; throw error; }
  }).finally(() => { summaryPending = false; summaryRefreshPromise = null; renderPanel(); document.dispatchEvent(new CustomEvent('ai-usage-updated')); });
  return summaryRefreshPromise;
}

async function refreshVisibleSummary() {
  const currentPanel = panel;
  if (!currentPanel) return;
  try {
    await panelContext.refreshState();
    if (panel === currentPanel) {
      const container = panel.querySelector('.ai-summary-content');
      if (container && !summaryPending && container.innerHTML !== summaryMarkup() && !container.contains(document.activeElement)) { const previousScroll = container.scrollTop; container.innerHTML = summaryMarkup(); container.scrollTop = previousScroll; container.querySelector('[data-ai-refresh]')?.addEventListener('click', () => refreshAllSummaries().catch(() => {})); }
    }
  } catch { /* Keep the last available summary while offline. */ }
}

export function closeAIPanel() {
  clearInterval(summaryRefreshTimer);
  summaryRefreshTimer = null;
  panel?.remove();
  panel = null;
  document.body.classList.remove('ai-panel-open');
}

export function openAIPanel(context, { target = 'auto', selection = '' } = {}) {
  panelContext = context;
  document.body.classList.add('ai-panel-open');
  if (!panel) {
    panel = document.createElement('aside');
    panel.className = 'ai-panel';
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', '灵感 AI 写作助手');
    document.body.append(panel);
  }
  targetValue = target;
  selectedText = selection;
  const prefs = context.getState().preferences;
  if (!modelPreferencesLoaded) {
    modelValue = prefs.aiDefaultModel || modelValue;
    effortValue = prefs.aiDefaultEffort || effortValue;
    modelPreferencesLoaded = true;
  }
  renderPanel();
  panel.querySelector('textarea')?.focus();
  refreshVisibleSummary();
  if (!summaryRefreshTimer) summaryRefreshTimer = setInterval(refreshVisibleSummary, 15_000);
}

export async function openAISettings({ preferences, onSaved }) {
  document.querySelector('.ai-settings-overlay')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'ai-settings-overlay';
  overlay.innerHTML = `<form class="ai-settings" role="dialog" aria-modal="true" aria-label="AI 设置"><div class="ai-settings-head"><div><small>纸间 · DEEPSEEK</small><h2>AI 与摘要设置</h2></div><button type="button" data-settings-close aria-label="关闭">×</button></div>
    <div class="ai-key-state">正在检查 API 密钥…</div><label>DeepSeek API 密钥<input name="key" type="password" autocomplete="off" placeholder="输入后保存到 macOS 钥匙串"></label>
    <div class="ai-settings-row"><label>摘要模型<select name="aiSummaryModel">${modelChoices.map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label><label>摘要思考<select name="aiSummaryEffort">${effortChoices.map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label></div>
    <label>摘要提示词<textarea name="aiSummaryPrompt" rows="4" maxlength="6000"></textarea></label>
    <label>智能体系统提示词<textarea name="aiChatPrompt" rows="4" maxlength="6000"></textarea></label>
    <div class="ai-settings-row"><label>默认对话模型<select name="aiDefaultModel">${modelChoices.map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label><label>默认思考<select name="aiDefaultEffort">${effortChoices.map(([value,label]) => `<option value="${value}">${label}</option>`).join('')}</select></label></div>
    <p class="ai-settings-note">点击 AI 面板中的“更新全部摘要”时，统一更新有变更的笔记与文件夹，结果保存为 summary.md。智能体按需调用工具查阅笔记、摘要与搜索结果，多轮对话沿用同一会话。<span data-key-note>你填写的密钥保存在 macOS 钥匙串；请求中读取的内容会发送给 DeepSeek。</span></p>
    <div class="ai-settings-actions"><button type="button" data-remove-key>移除密钥</button><span class="ai-settings-error" role="alert"></span><button type="submit">保存设置</button></div></form>`;
  document.body.append(overlay);
  const form = overlay.querySelector('form');
  for (const key of ['aiSummaryModel','aiSummaryEffort','aiSummaryPrompt','aiChatPrompt','aiDefaultModel','aiDefaultEffort']) form.elements[key].value = preferences[key] || '';
  const status = overlay.querySelector('.ai-key-state');
  const showStatus = async () => {
    try {
      const result = await request('/api/ai/status');
      status.textContent = result.configured ? '● 已配置个人密钥 · 摘要由你手动更新' : '○ 尚未配置密钥';
      overlay.querySelector('[data-remove-key]').disabled = !result.configured;
    }
    catch { status.textContent = '无法读取 AI 连接状态'; }
  };
  showStatus();
  const previous = document.activeElement;
  const close = () => { overlay.remove(); if (previous?.isConnected) previous.focus({preventScroll:true}); };
  overlay.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    if (event.key !== 'Tab') return;
    const fields = [...form.querySelectorAll('button:not(:disabled),input,select,textarea')];
    if (event.shiftKey && document.activeElement === fields[0]) { event.preventDefault(); fields.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === fields.at(-1)) { event.preventDefault(); fields[0].focus(); }
  });
  form.querySelector('[data-settings-close]').focus({preventScroll:true});
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  overlay.querySelector('[data-settings-close]').addEventListener('click', close);
  overlay.querySelector('[data-remove-key]').addEventListener('click', async () => {
    const bridge = window.webkit?.messageHandlers?.native;
    if (!bridge) { status.textContent = '请在 Mac 应用中管理钥匙串密钥'; return; }
    try { await bridge.postMessage({ action: 'removeAIKey' }); await showStatus(); }
    catch (error) { overlay.querySelector('.ai-settings-error').textContent = error.message; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const errorLabel = overlay.querySelector('.ai-settings-error'); errorLabel.textContent = '';
    const saveButton = form.querySelector('[type="submit"]'); saveButton.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(form));
      const key = String(values.key || '').trim(); delete values.key;
      if (key) {
        const bridge = window.webkit?.messageHandlers?.native;
        if (!bridge) throw new Error('API 密钥只能在 Mac 应用中安全保存');
        await bridge.postMessage({ action: 'setAIKey', key });
        form.elements.key.value = '';
      }
      const saved = await request('/api/preferences', { method: 'PATCH', body: values });
      modelPreferencesLoaded = false;
      onSaved(saved);
      close();
    } catch (error) { errorLabel.textContent = error.message; saveButton.disabled = false; }
  });
}
