'use strict';

/* 行情哨兵 · 本地版 — popup */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let appState = null;
let quotes = {};
let status = { open: false, text: '读取中', detail: '', interval: 5 };
let activeTab = 'watch';
let activeGroup = 'all';
let editingAlertId = null;
let menuSecid = null;
let indexDragActive = false;

const ALERT_TYPES = {
  price_above: { label: '价格达到', unit: '元', value: true, def: (q) => q && q.price },
  price_below: { label: '价格跌至', unit: '元', value: true, def: (q) => q && q.price },
  pct_above: { label: '日涨幅超过', unit: '%', value: true, def: () => 3 },
  pct_below: { label: '日跌幅超过', unit: '%', value: true, def: () => 3 },
  speed_above: { label: '1分钟涨速超过', unit: '%', value: true, def: () => 1.5 },
  speed_below: { label: '1分钟跌速超过', unit: '%', value: true, def: () => 1.5 },
  limit_up: { label: '封涨停', unit: '', value: false },
  limit_down: { label: '封跌停', unit: '', value: false },
  limit_up_open: { label: '打开涨停', unit: '', value: false },
  limit_down_open: { label: '打开跌停', unit: '', value: false },
  big_buy: { label: '大单涌入', unit: '万', value: true, def: () => 800 },
  big_sell: { label: '大单出逃', unit: '万', value: true, def: () => 800 },
  ma_golden: { label: '均线金叉', unit: '', value: false },
  ma_death: { label: '均线死叉', unit: '', value: false }
};

function send(type, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...payload }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res) return reject(new Error('后台无响应'));
      if (!res.ok) return reject(new Error(res.error || '操作失败'));
      resolve(res.data);
    });
  });
}

function fmt(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(d);
}

function fmtAmount(v) {
  if (!Number.isFinite(Number(v)) || v === null) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(0) + '万';
  return String(n);
}

function fmtPct(v) {
  if (!Number.isFinite(Number(v)) || v === null) return '—';
  const n = Number(v);
  return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
}

function cclass(v) {
  if (!Number.isFinite(Number(v)) || v === null) return 'flat';
  return Number(v) > 0 ? 'up' : Number(v) < 0 ? 'down' : 'flat';
}

function marketLabel(m) {
  return { SH: '沪', SZ: '深', BJ: '京', HK: '港', US: '美' }[m] || m || '';
}

function currency(m) {
  return m === 'HK' ? 'HK$' : m === 'US' ? '$' : '¥';
}

function timeStr(ts) {
  try { return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }); } catch (e) { return ''; }
}

function toast(text, ms = 2200) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function getStock(secid) {
  return appState && appState.stocks.find((s) => s.secid === secid);
}

function groupOf(secid) {
  const st = getStock(secid);
  return st ? appState.groups.find((g) => g.id === st.groupId) : null;
}

function stockName(secid) {
  const st = getStock(secid);
  const q = quotes[secid];
  return (q && q.name) || (st && st.name) || secid;
}

function visibleStocks() {
  if (!appState) return [];
  return appState.stocks
    .filter((s) => !s.hidden)
    .filter((s) => activeGroup === 'all' || s.groupId === activeGroup)
    .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (a.order - b.order));
}

/* ---------------- 渲染 ---------------- */

function applyTheme() {
  if (!appState) return;
  const theme = appState.settings.theme || 'light';
  document.body.dataset.theme = theme;
  document.body.dataset.up = appState.settings.upColor || 'red';
  const btn = $('#btnTheme');
  if (btn) {
    btn.textContent = theme === 'light' ? '☾' : '☀';
    btn.title = theme === 'light' ? '切换到深色' : '切换到浅色';
  }
}

function updateIndexScrollHints() {
  const box = $('#indexCards');
  if (!box) return;
  if (box.scrollTop) box.scrollTop = 0;
  const max = box.scrollWidth - box.clientWidth;
  box.classList.toggle('can-left', box.scrollLeft > 2);
  box.classList.toggle('can-right', max > 2 && box.scrollLeft < max - 2);
}

function renderIndexCards() {
  if (!appState) return;
  if (indexDragActive) return;
  const box = $('#indexCards');
  if (!box) return;
  const panel = box.closest('.index-panel');
  const cards = appState.stocks
    .filter((s) => !s.hidden && s.groupId === 'g_market')
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  if (panel) panel.hidden = cards.length === 0;
  const keepLeft = box.scrollLeft;
  box.innerHTML = cards.map((st) => {
    const q = quotes[st.secid] || {};
    const name = q.name || st.name;
    const cls = cclass(q.pct);
    return `<button class="index-card" data-secid="${st.secid}" data-name="${name}" title="打开 ${name} 图表">
      <span class="index-name">${name}</span>
      <strong>${fmt(q.price, 2)}</strong>
      <div class="index-changes"><span class="${cls}">${fmt(q.change, 2)}</span><span class="${cls}">${fmtPct(q.pct)}</span></div>
    </button>`;
  }).join('');
  box.scrollLeft = keepLeft;
  updateIndexScrollHints();
}

function positionTotals() {
  const rows = (appState ? appState.stocks : []).filter((s) => s.position && s.position.shares > 0);
  let totalMv = 0;
  let totalPnl = 0;
  let totalDay = 0;
  let totalCost = 0;
  for (const st of rows) {
    const q = quotes[st.secid] || {};
    const price = Number(q.price) || Number(st.position.cost) || 0;
    const shares = Number(st.position.shares) || 0;
    const cost = Number(st.position.cost) || 0;
    totalMv += price * shares;
    totalPnl += (price - cost) * shares;
    totalCost += cost * shares;
    totalDay += q.prevClose ? (price - q.prevClose) * shares : 0;
  }
  return { rows, totalMv, totalPnl, totalDay, totalCost };
}

function fmtMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}

function profitValueHtml(amount, pct) {
  return `<span class="summary-profit-value"><span class="summary-profit-value__amount">${amount}</span><small class="summary-profit-value__percent">(${fmtPct(pct)})</small></span>`;
}

function updatePrivacyButton(hidden) {
  const btn = $('#btnSummaryPrivacy');
  if (!btn) return;
  btn.dataset.private = hidden ? 'true' : 'false';
  btn.title = hidden ? '显示汇总数据' : '隐藏汇总数据';
  btn.setAttribute('aria-label', btn.title);
  btn.setAttribute('aria-pressed', hidden ? 'true' : 'false');
}

function renderSummary() {
  if (!appState) return;
  const { rows, totalMv, totalPnl, totalDay, totalCost } = positionTotals();
  const total = $('#sumTotal');
  const day = $('#sumDay');
  const pnl = $('#sumPnl');
  if (!total || !day || !pnl) return;
  const hidden = appState.settings.summaryPrivacy !== false;
  updatePrivacyButton(hidden);
  if (hidden) {
    total.textContent = '****';
    day.textContent = '****';
    pnl.textContent = '****';
    total.className = 'summary-value masked';
    day.className = 'summary-value masked';
    pnl.className = 'summary-value masked';
    return;
  }
  if (!rows.length) {
    total.textContent = '¥—';
    day.textContent = '—';
    pnl.textContent = '—';
    total.className = 'summary-value';
    day.className = 'summary-value flat';
    pnl.className = 'summary-value flat';
    return;
  }
  total.textContent = '¥' + fmtMoney(totalMv);
  total.className = 'summary-value';
  if (totalCost <= 0) {
    day.textContent = '—';
    pnl.textContent = '—';
    day.className = 'summary-value flat';
    pnl.className = 'summary-value flat';
    return;
  }
  const dayAmount = (totalDay >= 0 ? '+' : '') + fmtMoney(totalDay);
  const pnlAmount = (totalPnl >= 0 ? '+' : '') + fmtMoney(totalPnl);
  const dayBase = totalMv - totalDay;
  day.innerHTML = profitValueHtml(dayAmount, dayBase > 0 ? totalDay / dayBase * 100 : 0);
  pnl.innerHTML = profitValueHtml(pnlAmount, totalCost > 0 ? totalPnl / totalCost * 100 : 0);
  day.className = 'summary-value ' + cclass(totalDay);
  pnl.className = 'summary-value ' + cclass(totalPnl);
}


function renderChips() {
  if (!appState) return;
  const box = $('#groupChips');
  const groups = appState.groups.slice().sort((a, b) => a.order - b.order);
  box.innerHTML = '';
  const all = document.createElement('button');
  all.className = 'chip' + (activeGroup === 'all' ? ' active' : '');
  all.textContent = '全部';
  all.dataset.gid = 'all';
  box.appendChild(all);
  for (const g of groups) {
    const b = document.createElement('button');
    b.className = 'chip' + (activeGroup === g.id ? ' active' : '');
    b.textContent = g.name;
    b.dataset.gid = g.id;
    b.title = '双击重命名 / 右键删除';
    box.appendChild(b);
  }
  const add = document.createElement('button');
  add.className = 'chip add';
  add.textContent = '＋分组';
  add.dataset.gid = '__add';
  box.appendChild(add);
}

function rowHtml(st) {
  const q = quotes[st.secid] || {};
  const price = q.price;
  const pct = q.pct;
  const cls = cclass(pct);
  const name = q.name || st.name;
  const pos = st.position;
  const shares = pos ? Number(pos.shares) || 0 : 0;
  const cost = pos ? Number(pos.cost) || 0 : 0;
  const cur = Number(price) || cost;
  const posPnl = shares && cost ? (cur - cost) * shares : 0;
  const posPnlPct = shares && cost ? (cur - cost) / cost * 100 : 0;
  const priceSub = shares && cost ? `成本 ${fmt(cost, 3)}` : (q.turnover ? `换手 ${fmt(q.turnover)}%` : '');
  return `
    <div class="row" data-secid="${st.secid}" draggable="${activeGroup === 'all' ? 'false' : 'true'}">
      <div class="row-name">
        <b>${st.pinned ? '<span class="pin">★</span>' : ''}${name}</b>
        <div class="row-sub">
          <span>${st.code || st.secid.split('.')[1]}</span>
          <span class="tag">${marketLabel(st.market)}</span>
          ${q.amount && !shares ? `<span>额 ${fmtAmount(q.amount)}</span>` : ''}
        </div>
      </div>
      <div class="row-price">
        <b>${fmt(price, price >= 1000 ? 2 : price < 10 ? 3 : 2)}</b>
        <small>${priceSub}</small>
      </div>
      <div class="row-change ${cls}">
        <b>${fmtPct(pct)}</b>
        <small>${fmt(q.change, 2)}</small>
      </div>
      <div class="row-pnl ${shares ? '' : 'empty'}">${shares ? `<b class="${cclass(posPnl)}">${posPnl >= 0 ? '+' : ''}${fmt(posPnl, 0)}</b><small>${fmtPct(posPnlPct)}</small>` : '<b class="flat">—</b>'}</div>
      <button class="row-more" data-more="${st.secid}" title="更多">⋯</button>
    </div>`;
}

function renderList() {
  if (!appState) return;
  const list = $('#list');
  const scroll = list.scrollTop;
  const rows = visibleStocks();
  if (!rows.length) {
    list.innerHTML = `<div class="empty">这个分组还没有股票。<br>点右上角「＋」搜索代码或名称添加。</div>`;
  } else {
    list.innerHTML = rows.map(rowHtml).join('');
  }
  list.scrollTop = scroll;
  const th = $('#tableHead');
  if (th) th.classList.toggle('hidden', activeTab !== 'watch');
  if (activeTab === 'watch') {
    list.classList.remove('hidden');
    $('#alertsPane').classList.add('hidden');
    $('#positionPane').classList.add('hidden');
  }
}

function renderStatus() {
  const dot = $('#statusDot');
  dot.className = 'dot ' + (status.open ? 'open' : 'closed');
  $('#statusText').textContent = status.text || (status.open ? '交易中' : '休市');
  $('#statusDetail').textContent = status.detail || '';
  const ts = appState && appState.meta && appState.meta.lastPollTs;
  $('#lastTs').textContent = ts ? '更新 ' + timeStr(ts) : '等待行情';
}

function renderAlertBadge() {
  if (!appState) return;
  const n = appState.meta.unread || 0;
  const badge = $('#alertBadge');
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.classList.toggle('hidden', n <= 0);
}

function alertDesc(a) {
  const t = ALERT_TYPES[a.type] || { label: a.type, unit: '' };
  let v = '';
  if (t.value) v = ` ${a.value}${t.unit}`;
  if (a.type === 'pct_below' || a.type === 'speed_below') v = ` ${Math.abs(a.value)}${t.unit}`;
  return `${t.label}${v}`;
}

function renderAlerts() {
  if (!appState) return;
  const box = $('#alertList');
  const alerts = appState.alerts.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  $('#alertsCount').textContent = alerts.length ? `${alerts.filter((a) => a.enabled).length}/${alerts.length} 开启` : '';
  if (!alerts.length) {
    box.innerHTML = '';
    $('#alertEmpty').classList.remove('hidden');
    return;
  }
  $('#alertEmpty').classList.add('hidden');
  box.innerHTML = alerts.map((a) => `
    <div class="alert-item ${a.enabled ? '' : 'disabled'}" data-id="${a.id}">
      <div class="alert-top">
        <div>
          <div class="alert-name">${stockName(a.secid)} <span class="tag">${marketLabel(getStock(a.secid)?.market)}</span></div>
          <div class="alert-desc">${alertDesc(a)}${a.once ? ' · 仅一次' : ''}</div>
        </div>
        <label class="switch"><input type="checkbox" data-toggle="${a.id}" ${a.enabled ? 'checked' : ''}><span></span></label>
      </div>
      <div class="alert-actions">
        <button class="ghost" data-edit="${a.id}">编辑</button>
        <button class="ghost danger-text" data-del="${a.id}">删除</button>
      </div>
    </div>`).join('');
}

function renderPositions() {
  if (!appState) return;
  const box = $('#positionList');
  const rows = appState.stocks.filter((s) => s.position && s.position.shares > 0);
  $('#positionSummary').textContent = rows.length ? `${rows.length} 只` : '';
  if (!rows.length) {
    box.innerHTML = '';
    $('#positionEmpty').classList.remove('hidden');
    return;
  }
  $('#positionEmpty').classList.add('hidden');
  let totalMv = 0, totalPnl = 0, totalDay = 0;
  const cards = rows.map((st) => {
    const q = quotes[st.secid] || {};
    const price = Number(q.price) || Number(st.position.cost) || 0;
    const shares = Number(st.position.shares) || 0;
    const cost = Number(st.position.cost) || 0;
    const mv = price * shares;
    const pnl = (price - cost) * shares;
    const pnlPct = cost > 0 ? (price - cost) / cost * 100 : 0;
    const day = q.prevClose ? (price - q.prevClose) * shares : 0;
    totalMv += mv; totalPnl += pnl; totalDay += day;
    return `
      <div class="pos-card" data-pos="${st.secid}">
        <div class="pos-top"><b>${q.name || st.name}</b><span class="${cclass(day)}">${fmt(day, 0)} 元</span></div>
        <div class="pos-grid">
          <div><span>份额</span><b>${shares}</b></div>
          <div><span>成本</span><b>${fmt(cost, 3)}</b></div>
          <div><span>现价</span><b>${fmt(price, 2)}</b></div>
          <div><span>市值</span><b>${currency(st.market)}${fmt(mv, 0)}</b></div>
          <div><span>浮动盈亏</span><b class="${cclass(pnl)}">${pnl >= 0 ? '+' : ''}${fmt(pnl, 0)}</b></div>
          <div><span>收益率</span><b class="${cclass(pnl)}">${fmtPct(pnlPct)}</b></div>
        </div>
      </div>`;
  }).join('');
  const total = `
    <div class="pos-card" style="border-color:rgba(56,189,248,.35)">
      <div class="pos-top"><b>合计</b><span class="${cclass(totalDay)}">今日 ${totalDay >= 0 ? '+' : ''}${fmt(totalDay, 0)}</span></div>
      <div class="pos-grid" style="grid-template-columns:1fr 1fr">
        <div><span>总市值</span><b>¥${fmt(totalMv, 0)}</b></div>
        <div><span>总浮动盈亏</span><b class="${cclass(totalPnl)}">${totalPnl >= 0 ? '+' : ''}${fmt(totalPnl, 0)}（${fmtPct(totalMv - totalPnl > 0 ? totalPnl / (totalMv - totalPnl) * 100 : 0)}）</b></div>
      </div>
    </div>`;
  box.innerHTML = total + cards;
}

function renderAll() {
  applyTheme();
  renderIndexCards();
  renderChips();
  renderList();
  renderStatus();
  renderAlertBadge();
  renderAlerts();
  renderPositions();
  renderSummary();
}

/* ---------------- 数据加载 ---------------- */

async function refreshState(showError = false) {
  try {
    const data = await send('getState');
    appState = data.state;
    quotes = data.quotes || {};
    status = data.status || status;
    renderAll();
  } catch (e) {
    if (showError) toast('读取失败：' + e.message, 3000);
    $('#statusText').textContent = '后台未响应';
  }
}

/* ---------------- 弹层 ---------------- */

function openModal(id) {
  $('#' + id).classList.remove('hidden');
}
function closeModal(id) {
  $('#' + id).classList.add('hidden');
}

function openAddModal() {
  if (!appState) return;
  const sel = $('#addGroupSelect');
  sel.innerHTML = appState.groups.map((g) => `<option value="${g.id}">${g.name}</option>`).join('');
  if (activeGroup !== 'all') sel.value = activeGroup;
  $('#searchInput').value = '';
  $('#searchResults').innerHTML = '';
  $('#searchHint').classList.remove('hidden');
  openModal('addModal');
  setTimeout(() => $('#searchInput').focus(), 50);
}

async function doSearch() {
  const kw = $('#searchInput').value.trim();
  if (!kw) return;
  $('#searchHint').textContent = '搜索中…';
  $('#searchHint').classList.remove('hidden');
  try {
    const { results } = await send('search', { keyword: kw });
    const box = $('#searchResults');
    if (!results.length) {
      box.innerHTML = '';
      $('#searchHint').textContent = '没找到，换个代码或名称试试。';
      return;
    }
    $('#searchHint').classList.add('hidden');
    const existing = new Set(appState.stocks.map((s) => s.secid));
    box.innerHTML = results.map((r) => `
      <div class="search-item" data-secid="${r.secid}" data-code="${r.code}" data-name="${r.name}" data-market="${r.market}">
        <div><b>${r.name}</b><br><small>${r.code} · ${r.typeName || r.market}</small></div>
        <button class="ghost sm" data-add="${r.secid}">${existing.has(r.secid) ? '已添加' : '添加'}</button>
      </div>`).join('');
  } catch (e) {
    $('#searchHint').textContent = '搜索失败：' + e.message;
  }
}

async function addStockFrom(item, secid) {
  const row = document.querySelector(`.search-item[data-secid="${secid}"]`);
  if (!row) return;
  const data = {
    secid,
    code: row.dataset.code,
    name: row.dataset.name,
    market: row.dataset.market
  };
  try {
    await send('addStock', { item: data, groupId: $('#addGroupSelect').value });
    toast('已添加 ' + data.name);
    await refreshState();
    closeModal('addModal');
  } catch (e) {
    toast(e.message);
  }
}

function openAlertModal(secid, alert) {
  if (!secid) return;
  editingAlertId = alert ? alert.id : null;
  $('#alertStockName').textContent = stockName(secid) + ' · ' + (getStock(secid)?.code || '');
  const typeSel = $('#alertType');
  typeSel.value = alert ? alert.type : 'price_above';
  $('#alertRepeat').value = alert ? String(alert.repeatSec || 0) : '0';
  $('#alertOnce').checked = alert ? !!alert.once : false;
  $('#alertModal').dataset.secid = secid;
  updateAlertFields(alert ? alert.value : null);
  openModal('alertModal');
}

function updateAlertFields(value) {
  const type = $('#alertType').value;
  const meta = ALERT_TYPES[type] || { label: type, unit: '', value: true };
  const q = quotes[$('#alertModal').dataset.secid];
  $('#alertValueLabel').textContent = type.startsWith('price') ? '触发价' : meta.label;
  $('#alertValueField').classList.toggle('hidden', !meta.value);
  $('#alertUnit').textContent = meta.unit || '';
  if (meta.value) {
    const dv = value !== null && value !== undefined ? value : (meta.def ? meta.def(q) : 0);
    $('#alertValue').value = dv ? Number(dv).toString() : '';
  }
  $('#alertHint').textContent = {
    big_buy: '按两次刷新之间的成交额增量计算，默认 800 万；波动大的股票可调高。',
    big_sell: '按两次刷新之间的成交额增量计算，默认 800 万；波动大的股票可调高。',
    limit_up: '只在首次封板时提醒；打开涨停后可再次触发。',
    limit_down: '只在首次封跌停时提醒。',
    limit_up_open: '封住涨停后又打开时提醒；需要盘中先处于涨停状态。',
    limit_down_open: '封住跌停后又打开时提醒。',
    ma_golden: '用日线 MA5 与 MA10 判断，盘中按最新价估算，每 15 分钟更新一次日线。',
    ma_death: '用日线 MA5 与 MA10 判断，盘中按最新价估算，每 15 分钟更新一次日线。'
  }[type] || '提醒会同时触发系统通知与提示音；可在设置里关闭声音。';
}

async function saveAlert() {
  const secid = $('#alertModal').dataset.secid;
  const type = $('#alertType').value;
  const meta = ALERT_TYPES[type];
  const value = meta.value ? Number($('#alertValue').value) : 0;
  if (meta.value && !(Number.isFinite(value) && value > 0)) return toast('请填写有效的触发值');
  if (['pct_above', 'pct_below', 'speed_above', 'speed_below'].includes(type) && value > 50) return toast('百分比太大，请检查');
  try {
    if (editingAlertId) {
      await send('updateAlert', {
        id: editingAlertId,
        patch: { type, value, repeatSec: Number($('#alertRepeat').value) || 0, once: $('#alertOnce').checked, enabled: true }
      });
      toast('提醒已更新');
    } else {
      await send('addAlert', {
        alert: { secid, type, value, repeatSec: Number($('#alertRepeat').value) || 0, once: $('#alertOnce').checked }
      });
      toast('提醒已保存');
    }
    await refreshState();
    closeModal('alertModal');
  } catch (e) {
    toast(e.message);
  }
}

function openPositionModal(secid) {
  const st = getStock(secid);
  if (!st) return;
  $('#positionModal').dataset.secid = secid;
  $('#positionStockName').textContent = stockName(secid) + ' · ' + (st.code || '');
  $('#posShares').value = st.position ? st.position.shares : '';
  $('#posCost').value = st.position ? st.position.cost : '';
  openModal('positionModal');
}

async function savePosition(clear = false) {
  const secid = $('#positionModal').dataset.secid;
  const shares = clear ? 0 : Number($('#posShares').value);
  const cost = clear ? 0 : Number($('#posCost').value);
  if (!clear) {
    if (!(Number.isFinite(shares) && shares > 0)) return toast('请填写持有份额');
    if (!(Number.isFinite(cost) && cost > 0)) return toast('请填写成本价');
  }
  try {
    await send('updateStock', { secid, patch: { position: clear ? null : { shares, cost } } });
    toast(clear ? '已清空持仓' : '持仓已保存');
    await refreshState();
    closeModal('positionModal');
  } catch (e) {
    toast(e.message);
  }
}

function openRowMenu(secid, anchor) {
  menuSecid = secid;
  const menu = $('#rowMenu');
  menu.innerHTML = `
    <button data-act="alert">🔔 新建提醒</button>
    <button data-act="position">💼 设置持仓</button>
    <button data-act="pin">📌 ${getStock(secid)?.pinned ? '取消置顶' : '置顶'}</button>
    <button data-act="group">↗ 移到分组</button>
    <button data-act="remove" class="danger-text">🗑 移出自选</button>`;
  menu.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const w = 140, h = 200;
  let left = Math.min(r.right - w, window.innerWidth - w - 6);
  let top = r.bottom + 4;
  if (top + h > window.innerHeight) top = Math.max(6, r.top - h - 4);
  menu.style.left = Math.max(6, left) + 'px';
  menu.style.top = top + 'px';
}

function showGroupChooser() {
  const menu = $('#rowMenu');
  const st = getStock(menuSecid);
  menu.innerHTML = appState.groups.map((g) => `<button data-setgroup="${g.id}">${g.name}${st && st.groupId === g.id ? ' ✓' : ''}</button>`).join('');
}

async function handleRowMenu(act) {
  const secid = menuSecid;
  const st = getStock(secid);
  if (!st) return;
  if (act === 'alert') { $('#rowMenu').classList.add('hidden'); openAlertModal(secid); }
  if (act === 'position') { $('#rowMenu').classList.add('hidden'); openPositionModal(secid); }
  if (act === 'pin') {
    $('#rowMenu').classList.add('hidden');
    await send('updateStock', { secid, patch: { pinned: !st.pinned } });
    await refreshState();
  }
  if (act === 'group') { showGroupChooser(); }
  if (act === 'remove') {
    $('#rowMenu').classList.add('hidden');
    if (!confirm(`把 ${stockName(secid)} 移出自选？相关提醒也会删除。`)) return;
    await send('removeStock', { secid });
    await refreshState();
    toast('已移出');
  }
}

/* ---------------- 浮窗 ---------------- */

async function toggleFloat() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || !tab.id) return toast('找不到当前标签页');
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'toggleFloat' });
      window.close();
    } catch (e) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      await new Promise((r) => setTimeout(r, 150));
      await chrome.tabs.sendMessage(tab.id, { type: 'toggleFloat' });
      window.close();
    }
  } catch (e) {
    toast('这个页面不能显示浮窗（浏览器内置页除外）');
  }
}

/* ---------------- 事件绑定 ---------------- */

function bind() {
  $('#btnSettings').addEventListener('click', () => send('openOptions'));
  $('#btnTheme').addEventListener('click', async () => {
    if (!appState) return;
    const next = appState.settings.theme === 'light' ? 'dark' : 'light';
    try {
      await send('saveSettings', { patch: { theme: next } });
      await refreshState();
      toast(next === 'light' ? '已切换浅色' : '已切换深色');
    } catch (e) { toast(e.message); }
  });
  $('#btnRefresh').addEventListener('click', async () => {
    $('#lastTs').textContent = '刷新中…';
    try {
      const data = await send('forcePoll');
      quotes = data.quotes || quotes;
      status = data.status || status;
      renderIndexCards(); renderList(); renderStatus(); renderSummary();
      if (activeTab === 'position') renderPositions();
    } catch (e) { toast(e.message); }
  });
  $('#btnFloat').addEventListener('click', toggleFloat);
  $('#btnAdd').addEventListener('click', openAddModal);
  $('#btnSummaryPrivacy').addEventListener('click', async () => {
    if (!appState) return;
    const hidden = appState.settings.summaryPrivacy !== false;
    const next = !hidden;
    appState.settings.summaryPrivacy = next;
    renderSummary();
    try {
      const data = await send('saveSettings', { patch: { summaryPrivacy: next } });
      if (data && data.settings) appState.settings = data.settings;
      renderSummary();
      toast(next ? '已隐藏汇总数据' : '已显示汇总数据');
    } catch (e) {
      toast(e.message);
      await refreshState();
    }
  });

  const indexStrip = $('#indexCards');
  let dragging = null;
  let dragMoved = false;
  let momentum = 0;
  const stopDragListeners = () => {
    window.removeEventListener('pointermove', onIndexMove);
    window.removeEventListener('pointerup', endIndexDrag);
    window.removeEventListener('pointercancel', endIndexDrag);
  };
  function glide() {
    if (dragging || Math.abs(momentum) < 0.4) { momentum = 0; indexDragActive = false; updateIndexScrollHints(); return; }
    indexStrip.scrollLeft += momentum;
    momentum *= 0.92;
    requestAnimationFrame(glide);
  }
  function endIndexDrag(e) {
    if (!dragging || e.pointerId !== dragging.id) return;
    momentum = -dragging.v * 14;
    dragging = null;
    indexStrip.classList.remove('dragging');
    stopDragListeners();
    if (Math.abs(momentum) > 1) requestAnimationFrame(glide);
    else indexDragActive = false;
    updateIndexScrollHints();
    setTimeout(() => { dragMoved = false; }, 0);
  }
  function onIndexMove(e) {
    if (!dragging || e.pointerId !== dragging.id) return;
    const dx = e.clientX - dragging.x;
    if (Math.abs(dx) > 4) dragMoved = true;
    indexStrip.scrollLeft = dragging.left - dx;
    const now = performance.now();
    const dt = now - dragging.lastT;
    if (dt > 0) dragging.v = (e.clientX - dragging.lastX) / dt;
    dragging.lastX = e.clientX;
    dragging.lastT = now;
  }
  indexStrip.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    momentum = 0;
    dragMoved = false;
    indexDragActive = true;
    dragging = { id: e.pointerId, x: e.clientX, left: indexStrip.scrollLeft, lastX: e.clientX, lastT: performance.now(), v: 0 };
    indexStrip.classList.add('dragging');
    window.addEventListener('pointermove', onIndexMove);
    window.addEventListener('pointerup', endIndexDrag);
    window.addEventListener('pointercancel', endIndexDrag);
  });
  indexStrip.addEventListener('scroll', updateIndexScrollHints, { passive: true });
  indexStrip.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    if (indexStrip.scrollWidth <= indexStrip.clientWidth) return;
    indexStrip.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  indexStrip.addEventListener('click', (e) => {
    if (dragMoved) { dragMoved = false; return; }
    const card = e.target.closest('.index-card');
    if (card) send('openChart', { secid: card.dataset.secid, name: card.dataset.name || stockName(card.dataset.secid) });
  });

  $('#groupChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    if (chip.dataset.gid === '__add') return openGroupModal();
    if (chip.dataset.gid === 'all') activeGroup = 'all';
    else activeGroup = chip.dataset.gid;
    renderChips(); renderList();
  });
  $('#groupChips').addEventListener('dblclick', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip || !chip.dataset.gid || chip.dataset.gid === 'all' || chip.dataset.gid === '__add') return;
    const g = appState.groups.find((x) => x.id === chip.dataset.gid);
    if (!g) return;
    const name = prompt('重命名分组', g.name);
    if (name && name.trim()) send('renameGroup', { id: g.id, name }).then(refreshState);
  });
  $('#groupChips').addEventListener('contextmenu', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip || !chip.dataset.gid || chip.dataset.gid === 'all' || chip.dataset.gid === '__add') return;
    e.preventDefault();
    const g = appState.groups.find((x) => x.id === chip.dataset.gid);
    if (!g) return;
    if (confirm(`删除分组「${g.name}」？里面的股票会移到第一个分组。`)) {
      send('deleteGroup', { id: g.id }).then(async () => { activeGroup = 'all'; await refreshState(); });
    }
  });

  $('#list').addEventListener('click', (e) => {
    const more = e.target.closest('[data-more]');
    if (more) { e.stopPropagation(); openRowMenu(more.dataset.more, more); return; }
    const row = e.target.closest('.row');
    if (row) send('openChart', { secid: row.dataset.secid, name: stockName(row.dataset.secid) });
  });

  // 拖动排序
  let dragSecid = null;
  $('#list').addEventListener('dragstart', (e) => {
    const row = e.target.closest('.row');
    if (!row || activeGroup === 'all') return;
    dragSecid = row.dataset.secid;
    row.classList.add('dragging');
  });
  $('#list').addEventListener('dragend', (e) => {
    $$('.row').forEach((r) => r.classList.remove('dragging', 'drop-target'));
  });
  $('#list').addEventListener('dragover', (e) => {
    const row = e.target.closest('.row');
    if (!row || !dragSecid || row.dataset.secid === dragSecid) return;
    e.preventDefault();
    $$('.row').forEach((r) => r.classList.remove('drop-target'));
    row.classList.add('drop-target');
  });
  $('#list').addEventListener('drop', async (e) => {
    const row = e.target.closest('.row');
    if (!row || !dragSecid) return;
    e.preventDefault();
    const secids = visibleStocks().map((s) => s.secid);
    const from = secids.indexOf(dragSecid);
    const to = secids.indexOf(row.dataset.secid);
    if (from < 0 || to < 0) return;
    secids.splice(from, 1);
    secids.splice(to, 0, dragSecid);
    await send('reorderStocks', { groupId: activeGroup, secids });
    await refreshState();
    dragSecid = null;
  });

  // 行菜单
  $('#rowMenu').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.setgroup) {
      send('updateStock', { secid: menuSecid, patch: { groupId: b.dataset.setgroup } })
        .then(async () => { $('#rowMenu').classList.add('hidden'); await refreshState(); });
      return;
    }
    if (b.dataset.act) handleRowMenu(b.dataset.act);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#rowMenu') && !e.target.closest('[data-more]')) $('#rowMenu').classList.add('hidden');
  });

  // 弹层关闭
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));
  $$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); }));

  // 搜索
  $('#searchBtn').addEventListener('click', doSearch);
  $('#searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
  $('#searchResults').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add]');
    const row = e.target.closest('.search-item');
    if (btn && row) addStockFrom(null, row.dataset.secid);
  });

  // 分组
  $('#groupSave').addEventListener('click', async () => {
    const name = $('#groupNameInput').value.trim();
    if (!name) return toast('起个名字');
    await send('addGroup', { name });
    $('#groupNameInput').value = '';
    closeModal('groupModal');
    await refreshState();
    toast('分组已创建');
  });

  // 提醒
  $('#alertType').addEventListener('change', () => updateAlertFields(null));
  $('#alertSave').addEventListener('click', saveAlert);
  $('#alertTest').addEventListener('click', async () => {
    try {
      await send('testAlert', { secid: $('#alertModal').dataset.secid });
      toast('已发送测试提醒');
    } catch (e) { toast(e.message); }
  });
  $('#alertList').addEventListener('click', async (e) => {
    const toggle = e.target.closest('[data-toggle]');
    const edit = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    if (toggle) {
      const a = appState.alerts.find((x) => x.id === toggle.dataset.toggle);
      await send('updateAlert', { id: a.id, patch: { enabled: toggle.checked } });
      await refreshState();
    }
    if (edit) {
      const a = appState.alerts.find((x) => x.id === edit.dataset.edit);
      if (a) openAlertModal(a.secid, a);
    }
    if (del) {
      const a = appState.alerts.find((x) => x.id === del.dataset.del);
      if (!a || !confirm('删除这条提醒？')) return;
      await send('deleteAlert', { id: a.id });
      await refreshState();
      toast('已删除');
    }
  });

  // 持仓
  $('#posSave').addEventListener('click', () => savePosition(false));
  $('#posClear').addEventListener('click', () => savePosition(true));
  $('#positionList').addEventListener('click', (e) => {
    const card = e.target.closest('[data-pos]');
    if (card) openPositionModal(card.dataset.pos);
  });

  // Tab
  $$('.tabbar button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  // 后台消息
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg._broadcast) {
      if (msg.type === 'quotes') {
        quotes = msg.quotes || quotes;
        status = msg.status || status;
        renderIndexCards(); renderList(); renderStatus();
        if (activeTab === 'position') renderPositions();
        renderSummary();
      }
      if (msg.type === 'alert') {
        if (!msg.log.silent) toast('🔔 ' + msg.log.name + '：' + msg.log.text, 4200);
        refreshState();
      }
      if (msg.type === 'stateChanged' || msg.type === 'settings') refreshState();
      if (msg.type === 'pollError') {
        $('#statusText').textContent = '刷新失败';
        $('#statusDetail').textContent = msg.error || '';
      }
    }
  });
}

function switchTab(tab) {
  activeTab = tab;
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#list').classList.toggle('hidden', tab !== 'watch');
  $('#tableHead').classList.toggle('hidden', tab !== 'watch');
  $('#alertsPane').classList.toggle('hidden', tab !== 'alerts');
  $('#positionPane').classList.toggle('hidden', tab !== 'position');
  if (tab === 'alerts') { renderAlerts(); send('clearBadge').then(() => { if (appState) appState.meta.unread = 0; renderAlertBadge(); }); }
  if (tab === 'position') renderPositions();
}

function openGroupModal() {
  $('#groupNameInput').value = '';
  openModal('groupModal');
  setTimeout(() => $('#groupNameInput').focus(), 50);
}

/* ---------------- 启动 ---------------- */

bind();
refreshState(true).then(() => {
  renderList();
  // 打开弹窗即清零角标（提醒记录仍在「提醒」页）
  send('clearBadge').then(() => { if (appState) appState.meta.unread = 0; renderAlertBadge(); }).catch(() => {});
  // 从图表页带参数打开时，直接弹出对应操作
  const qs = new URLSearchParams(location.search);
  const target = qs.get('secid');
  const action = qs.get('action');
  if (target && action && appState) {
    if (getStock(target)) {
      setTimeout(() => {
        if (action === 'alert') openAlertModal(target);
        if (action === 'position') openPositionModal(target);
      }, 120);
    } else {
      toast('先把这个股票加入自选，再设置' + (action === 'alert' ? '提醒' : '持仓'));
    }
  }
  setInterval(async () => {
    if (!appState) return;
    // 兜底：广播丢失时也保持更新
    if (Date.now() - (appState.meta.lastPollTs || 0) > 12000) {
      try {
        const data = await send('forcePoll');
        quotes = data.quotes || quotes;
        status = data.status || status;
        renderList(); renderStatus();
      } catch (e) { /* ignore */ }
    }
  }, 8000);
});
