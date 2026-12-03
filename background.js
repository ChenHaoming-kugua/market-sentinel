'use strict';

/* ============================================================
   行情哨兵 · 本地版  —  后台服务
   数据只存 chrome.storage.local，不登录、不上传、不注册。
   ============================================================ */

const EAST = 'https://push2.eastmoney.com';
const HIS = 'https://push2his.eastmoney.com';
const TENCENT = 'https://qt.gtimg.cn';
const SEARCH_TOKEN = 'D43BF722C8E33BDC906FB84D85E326E8';
const QUOTE_FIELDS = 'f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13,f14,f15,f16,f17,f18,f20,f21,f22,f23,f24,f25,f26,f62,f100';

const DEFAULT_FLOAT = {
  enabled: true,
  opacity: 0.94,
  width: 344,
  rows: 6,
  fontSize: 12,
  privacy: false,
  x: null,
  y: null,
  collapsed: false
};

const DEFAULT_SETTINGS = {
  refreshSec: 5,
  theme: 'light',
  upColor: 'red',
  sound: true,
  notify: true,
  badge: true,
  webToast: true,
  alertCooldownSec: 600,
  summaryPrivacy: true,
  quietEnabled: false,
  quietStart: '23:00',
  quietEnd: '07:00',
  float: DEFAULT_FLOAT
};

function defaultState() {
  return {
    version: 1,
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    groups: [
      { id: 'g_market', name: '大盘', order: 0 },
      { id: 'g_watch', name: '自选', order: 1 }
    ],
    stocks: [
      { secid: '1.000001', code: '000001', name: '上证指数', market: 'SH', groupId: 'g_market', order: 0, pinned: true, hidden: false, position: null },
      { secid: '0.399001', code: '399001', name: '深证成指', market: 'SZ', groupId: 'g_market', order: 1, pinned: false, hidden: false, position: null },
      { secid: '0.399006', code: '399006', name: '创业板指', market: 'SZ', groupId: 'g_market', order: 2, pinned: false, hidden: false, position: null },
      { secid: '1.000300', code: '000300', name: '沪深300', market: 'SH', groupId: 'g_market', order: 3, pinned: false, hidden: false, position: null }
    ],
    alerts: [],
    logs: [],
    meta: { installTs: Date.now(), unread: 0, lastPollTs: 0 }
  };
}

let state = null;
let quotes = {};
let prevQuotes = {};
let lastPollTs = 0;
let quoteSource = 'eastmoney';
let polling = false;
let checkingAlerts = false;
let lastNotifyTs = 0;
let notifyBudget = 0;
let lastBudgetReset = 0;
const klineCache = new Map();
const trendsCache = new Map();
const closesCache = new Map();

/* ---------------- 基础工具 ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (o) => JSON.parse(JSON.stringify(o));
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (isNum(v) ? v : (typeof v === 'string' && v !== '-' && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null));
const round = (v, n = 2) => (isNum(v) ? Math.round(v * 10 ** n) / 10 ** n : null);

function uid(prefix = 'id') {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function marketOf(secid, f13) {
  const p = String(secid).split('.')[0];
  if (p === '116') return 'HK';
  if (['105', '106', '107'].includes(p)) return 'US';
  if (p === '1') return 'SH';
  if (p === '0') {
    const code = String(secid).split('.')[1] || '';
    if (/^(92|8|4)/.test(code)) return 'BJ';
    return 'SZ';
  }
  return f13 === 1 ? 'SH' : f13 === 0 ? 'SZ' : String(f13 ?? '');
}

function deepMerge(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(patch)) {
    const v = patch[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function normalizeState(raw) {
  const def = defaultState();
  if (!raw || typeof raw !== 'object') return def;
  const s = deepMerge(def, raw);
  s.settings = deepMerge(DEFAULT_SETTINGS, raw.settings || {});
  s.settings.float = deepMerge(DEFAULT_FLOAT, (raw.settings && raw.settings.float) || {});
  s.groups = Array.isArray(raw.groups) && raw.groups.length ? raw.groups : def.groups;
  s.stocks = Array.isArray(raw.stocks) ? raw.stocks : def.stocks;
  s.alerts = Array.isArray(raw.alerts) ? raw.alerts : [];
  s.logs = Array.isArray(raw.logs) ? raw.logs.slice(0, 200) : [];
  s.meta = { ...def.meta, ...(raw.meta || {}) };
  // 修正缺失字段
  for (const g of s.groups) {
    if (!g.id) g.id = uid('g');
    if (typeof g.order !== 'number') g.order = s.groups.indexOf(g);
    if (!g.name) g.name = '未命名';
  }
  for (const st of s.stocks) {
    if (!st.secid) continue;
    if (!st.market) st.market = marketOf(st.secid, null);
    if (typeof st.order !== 'number') st.order = s.stocks.indexOf(st);
    if (!st.groupId || !s.groups.some((g) => g.id === st.groupId)) st.groupId = s.groups[0].id;
    st.pinned = !!st.pinned;
    st.hidden = !!st.hidden;
  }
  return s;
}

async function loadState() {
  const got = await chrome.storage.local.get('state');
  state = normalizeState(got.state);
  await chrome.storage.local.set({ state });
}

let saveTimer = null;
function saveState() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { chrome.storage.local.set({ state }); } catch (e) { console.warn('save failed', e); }
  }, 300);
}

/* ---------------- 初始化 ---------------- */

const ready = (async () => {
  await loadState();
  await ensureOffscreen();
  try {
    chrome.alarms.create('poll', { periodInMinutes: 0.5 });
    chrome.alarms.create('housekeeping', { periodInMinutes: 30 });
  } catch (e) { /* ignore */ }
  updateBadge();
})();

async function ensureOffscreen() {
  if (!chrome.offscreen) return false;
  try {
    if (chrome.offscreen.hasDocument) {
      const has = await chrome.offscreen.hasDocument();
      if (has) {
        sendOffscreen({ type: 'config', refreshSec: state.settings.refreshSec });
        return true;
      }
    }
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['AUDIO_PLAYBACK'],
      justification: '播放行情提醒音，并为盘中轮询提供稳定的计时器'
    });
    sendOffscreen({ type: 'config', refreshSec: state.settings.refreshSec });
    return true;
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (!/single offscreen|already exists/i.test(msg)) console.warn('offscreen:', msg);
    sendOffscreen({ type: 'config', refreshSec: state.settings.refreshSec });
    return false;
  }
}

function sendOffscreen(msg) {
  try {
    chrome.runtime.sendMessage({ target: 'offscreen', ...msg }).catch(() => {});
  } catch (e) { /* ignore */ }
}

/* ---------------- 交易时段 ---------------- */

function bjParts() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return { h: d.getUTCHours(), m: d.getUTCMinutes(), day: d.getUTCDay() };
}

function inRange(hm, start, end) {
  const n = (x) => x[0] * 60 + x[1];
  const v = n(hm), s = n(start), e = n(end);
  return s <= e ? v >= s && v <= e : v >= s || v <= e;
}

function cnOpen() {
  const p = bjParts();
  if (p.day === 0 || p.day === 6) return false;
  return inRange([p.h, p.m], [9, 15], [11, 35]) || inRange([p.h, p.m], [12, 55], [15, 5]);
}

function hkOpen() {
  const p = bjParts();
  if (p.day === 0 || p.day === 6) return false;
  return inRange([p.h, p.m], [9, 25], [12, 5]) || inRange([p.h, p.m], [12, 55], [16, 10]);
}

function usOpen() {
  const p = bjParts();
  if (p.day === 0 || p.day === 6) return false;
  // 北京时间 21:30-04:00（夏令时）/ 22:30-05:00（冬令时）
  const dst = p.h >= 3 && p.h <= 10; // 粗略：美东夏令时对应北京 3-11 月
  return dst
    ? inRange([p.h, p.m], [21, 25], [4, 10])
    : inRange([p.h, p.m], [22, 25], [5, 10]);
}

function anyMarketOpen() {
  if (!state) return false;
  const markets = new Set(state.stocks.map((s) => s.market));
  return (markets.has('SH') || markets.has('SZ') || markets.has('BJ')) && cnOpen()
    || markets.has('HK') && hkOpen()
    || markets.has('US') && usOpen();
}

function useMarkets() {
  if (!state) return [];
  const used = [];
  const ms = new Set(state.stocks.map((s) => s.market));
  if (ms.has('SH') || ms.has('SZ') || ms.has('BJ')) used.push(['A股', cnOpen()]);
  if (ms.has('HK')) used.push(['港股', hkOpen()]);
  if (ms.has('US')) used.push(['美股', usOpen()]);
  return used;
}

function statusInfo() {
  const used = useMarkets();
  const openAny = used.some((x) => x[1]);
  const parts = used.map(([n, o]) => n + (o ? '·开市' : '·休市'));
  if (quoteSource === 'tencent') parts.push('腾讯备用行情');
  return {
    open: openAny,
    text: openAny ? '交易中' : '休市',
    detail: parts.join('  '),
    interval: anyMarketOpen() ? state.settings.refreshSec : Math.max(30, state.settings.refreshSec)
  };
}

function quietNow() {
  if (!state || !state.settings.quietEnabled) return false;
  const p = bjParts();
  const hm = [p.h, p.m];
  return inRange(hm, state.settings.quietStart.split(':').map(Number), state.settings.quietEnd.split(':').map(Number));
}

/* ---------------- 行情抓取 ---------------- */

async function apiGet(url, timeoutMs = 9000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      cache: 'no-store',
      credentials: 'omit',
      headers: { Accept: 'application/json,text/plain,*/*' }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    if (!text) throw new Error('空响应');
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function fetchQuotes(secids) {
  const out = {};
  for (const part of chunk(secids, 40)) {    const url = `${EAST}/api/qt/ulist.np/get?fltt=2&invt=2&fields=${QUOTE_FIELDS}&secids=${encodeURIComponent(part.join(','))}`;
    const json = await apiGet(url);
    const diff = json && json.data && json.data.diff;
    if (!Array.isArray(diff)) continue;
    for (const d of diff) {
      if (!d || d.f12 === undefined) continue;
      const secid = `${d.f13}.${d.f12}`;
      const q = {
        secid,
        code: String(d.f12),
        name: String(d.f14 ?? ''),
        market: marketOf(secid, d.f13),
        price: num(d.f2),
        pct: num(d.f3),
        change: num(d.f4),
        volume: num(d.f5),
        amount: num(d.f6),
        amplitude: num(d.f7),
        turnover: num(d.f8),
        pe: num(d.f9),
        volRatio: num(d.f10),
        speed: num(d.f11),
        high: num(d.f15),
        low: num(d.f16),
        open: num(d.f17),
        prevClose: num(d.f18),
        mcap: num(d.f20),
        floatMcap: num(d.f21),
        pb: num(d.f23),
        pct60: num(d.f24),
        pctYtd: num(d.f25),
        mainIn: num(d.f62),
        industry: d.f100 && d.f100 !== '-' ? String(d.f100) : '',
        ts: Date.now()
      };
      out[secid] = q;
    }
  }
  return out;
}

/* 腾讯备用行情：东方财富接口被网络/代理拦截（Failed to fetch）时兜底 */
function tencentId(st) {
  const code = String(st.code || String(st.secid).split('.')[1] || '');
  const market = marketOf(st.secid, null);
  if (market === 'SH') return 'sh' + code;
  if (market === 'SZ') return 'sz' + code;
  if (market === 'BJ') return 'bj' + code;
  if (market === 'HK') return 'hk' + code.padStart(5, '0');
  return '';
}

async function fetchQuotesTencent(stocks) {
  const map = new Map();
  for (const st of stocks) {
    const id = tencentId(st);
    if (id) map.set(id, st);
  }
  const out = {};
  if (!map.size) return out;
  for (const part of chunk([...map.keys()], 50)) {
    const res = await fetch(`${TENCENT}/q=${part.join(',')}`, { cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    const text = new TextDecoder('gbk').decode(buf);
    for (const line of text.split('\n')) {
      const m = line.match(/^v_([^=]+)="([^"]*)"/);
      if (!m) continue;
      const st = map.get(m[1]);
      const f = m[2].split('~');
      if (!st || f.length < 35) continue;
      const price = num(f[3]);
      const prevClose = num(f[4]);
      if (price === null) continue;
      out[st.secid] = {
        secid: st.secid,
        code: String(f[2] || st.code || ''),
        name: String(f[1] || st.name || ''),
        market: marketOf(st.secid, null),
        price,
        pct: num(f[32]),
        change: num(f[31]),
        volume: num(f[6]),
        amount: num(f[37]) !== null ? num(f[37]) * 10000 : null,
        amplitude: num(f[43]),
        turnover: num(f[38]),
        pe: num(f[39]),
        volRatio: null,
        speed: null,
        high: num(f[33]),
        low: num(f[34]),
        open: num(f[5]),
        prevClose,
        mcap: num(f[45]) !== null ? num(f[45]) * 1e8 : null,
        floatMcap: num(f[44]) !== null ? num(f[44]) * 1e8 : null,
        pb: num(f[46]),
        pct60: null,
        pctYtd: null,
        mainIn: null,
        industry: '',
        source: 'tencent',
        ts: Date.now()
      };
    }
  }
  return out;
}

async function poll(force = false) {
  await ready;
  if (polling) return { ok: false, reason: 'busy' };
  if (!force) {
    const interval = statusInfo().interval;
    if (Date.now() - lastPollTs < interval * 1000 - 200) return { ok: false, reason: 'not-due' };
  }
  polling = true;
  try {
    const list = state.stocks.filter((s) => !s.hidden).map((s) => s.secid);
    if (!list.length) { lastPollTs = Date.now(); return { ok: true, count: 0 }; }
    prevQuotes = quotes;
    const tracked = state.stocks.filter((s) => !s.hidden);
    let got = {};
    let firstErr = null;
    try {
      got = await fetchQuotes(list);
    } catch (e) {
      firstErr = e;
      console.warn('eastmoney quotes failed, trying tencent', e);
    }
    if (!Object.keys(got).length) {
      got = await fetchQuotesTencent(tracked);
      quoteSource = 'tencent';
    } else {
      quoteSource = 'eastmoney';
    }
    if (!Object.keys(got).length && firstErr) throw new Error('行情源连接失败：' + (firstErr.message || firstErr));
    if (Object.keys(got).length) quotes = { ...quotes, ...got };
    lastPollTs = Date.now();
    state.meta.lastPollTs = lastPollTs;
    saveState();
    broadcast({ type: 'quotes', quotes, status: statusInfo(), ts: lastPollTs });
    checkAlerts().catch((e) => console.warn('alerts', e));
    return { ok: true, count: Object.keys(got).length };
  } catch (e) {
    console.warn('poll failed', e);
    broadcast({ type: 'pollError', error: String((e && e.message) || e), ts: Date.now() });
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    polling = false;
  }
}

/* ---------------- 提醒引擎 ---------------- */

function limitPrices(q) {
  if (!q || !isNum(q.prevClose) || q.prevClose <= 0) return null;
  if (q.market === 'HK' || q.market === 'US') return null;
  const code = q.code || '';
  const name = q.name || '';
  let ratio = 0.1;
  if (/ST/i.test(name)) ratio = 0.05;
  else if (/^(300|301|688|689)/.test(code)) ratio = 0.2;
  else if (q.market === 'BJ' || (q.market === 'SZ' && /^(8|4|92)/.test(code))) ratio = 0.3;
  return { up: round(q.prevClose * (1 + ratio)), down: round(q.prevClose * (1 - ratio)), ratio };
}

function alertLabel(a) {
  const labels = {
    price_above: '价格达到',
    price_below: '价格跌至',
    pct_above: '日涨幅超过',
    pct_below: '日跌幅超过',
    speed_above: '1分钟涨速超过',
    speed_below: '1分钟跌速超过',
    limit_up: '涨停',
    limit_down: '跌停',
    limit_up_open: '打开涨停',
    limit_down_open: '打开跌停',
    big_buy: '大单涌入',
    big_sell: '大单出逃',
    ma_golden: '均线金叉',
    ma_death: '均线死叉'
  };
  return labels[a.type] || a.type;
}

function alertValueText(a) {
  if (['price_above', 'price_below'].includes(a.type)) return '¥' + a.value;
  if (['pct_above', 'pct_below', 'speed_above', 'speed_below'].includes(a.type)) return a.value + '%';
  if (['big_buy', 'big_sell'].includes(a.type)) return a.value + '万';
  return '';
}

function fmtPrice(v) {
  if (!isNum(v)) return '—';
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 100) return v.toFixed(2);
  return v.toFixed(v < 10 ? 3 : 2);
}

function buildAlertText(a, q, extra) {
  const p = fmtPrice(q.price);
  switch (a.type) {
    case 'price_above': return `现价 ${p}，已达到设定价 ${a.value}`;
    case 'price_below': return `现价 ${p}，已跌破设定价 ${a.value}`;
    case 'pct_above': return `现价 ${p}，涨幅 ${q.pct?.toFixed(2)}%，超过 ${a.value}%`;
    case 'pct_below': return `现价 ${p}，跌幅 ${q.pct?.toFixed(2)}%，超过 ${a.value}%`;
    case 'speed_above': return `现价 ${p}，1分钟涨速 ${q.speed?.toFixed(2)}%，超过 ${a.value}%`;
    case 'speed_below': return `现价 ${p}，1分钟跌速 ${q.speed?.toFixed(2)}%，超过 ${a.value}%`;
    case 'limit_up': return `现价 ${p}，已封涨停（${extra || ''}）`;
    case 'limit_down': return `现价 ${p}，已封跌停（${extra || ''}）`;
    case 'limit_up_open': return `现价 ${p}，涨停板已打开`;
    case 'limit_down_open': return `现价 ${p}，跌停板已打开`;
    case 'big_buy': return `现价 ${p}，短时成交 ${extra}，大单涌入`;
    case 'big_sell': return `现价 ${p}，短时成交 ${extra}，大单出逃`;
    case 'ma_golden': return `现价 ${p}，MA5 上穿 MA10，形成金叉`;
    case 'ma_death': return `现价 ${p}，MA5 下穿 MA10，形成死叉`;
    default: return `现价 ${p}`;
  }
}

function alertIcon(a) {
  return ['price_below', 'pct_below', 'speed_below', 'limit_down', 'limit_down_open', 'big_sell', 'ma_death'].includes(a.type) ? 'down' : 'up';
}

async function checkAlerts() {
  if (checkingAlerts || !state.alerts.length) return;
  checkingAlerts = true;
  try {
    for (const a of state.alerts) {
      if (!a.enabled) continue;
      const q = quotes[a.secid];
      if (!q || !isNum(q.price)) continue;
      const cooldown = (a.repeatSec && a.repeatSec > 0 ? a.repeatSec : state.settings.alertCooldownSec) * 1000;
      const cooled = !a.lastAt || Date.now() - a.lastAt >= cooldown;
      let fire = false;
      let extra = '';

      switch (a.type) {
        case 'price_above': fire = q.price >= a.value; break;
        case 'price_below': fire = q.price <= a.value; break;
        case 'pct_above': fire = isNum(q.pct) && q.pct >= a.value; break;
        case 'pct_below': fire = isNum(q.pct) && q.pct <= -Math.abs(a.value); break;
        case 'speed_above': fire = isNum(q.speed) && q.speed >= a.value; break;
        case 'speed_below': fire = isNum(q.speed) && q.speed <= -Math.abs(a.value); break;
        case 'limit_up': {
          const lp = limitPrices(q);
          const hit = lp && q.price >= lp.up - 0.005;
          fire = !!hit && a.lastState !== 'up';
          a.lastState = hit ? 'up' : null;
          extra = lp ? `涨停价 ${lp.up}` : '';
          break;
        }
        case 'limit_down': {
          const lp = limitPrices(q);
          const hit = lp && q.price <= lp.down + 0.005;
          fire = !!hit && a.lastState !== 'down';
          a.lastState = hit ? 'down' : null;
          extra = lp ? `跌停价 ${lp.down}` : '';
          break;
        }
        case 'limit_up_open': {
          const lp = limitPrices(q);
          const at = lp && q.price >= lp.up - 0.005;
          fire = !!lp && a.lastState === 'up' && !at;
          a.lastState = at ? 'up' : null;
          extra = lp ? `涨停价 ${lp.up}` : '';
          break;
        }
        case 'limit_down_open': {
          const lp = limitPrices(q);
          const at = lp && q.price <= lp.down + 0.005;
          fire = !!lp && a.lastState === 'down' && !at;
          a.lastState = at ? 'down' : null;
          extra = lp ? `跌停价 ${lp.down}` : '';
          break;
        }
        case 'big_buy':
        case 'big_sell': {
          const pq = prevQuotes[a.secid];
          if (pq && isNum(pq.amount) && isNum(q.amount)) {
            const delta = q.amount - pq.amount;
            const threshold = (a.value || 800) * 10000;
            const dirOk = a.type === 'big_buy' ? (isNum(q.pct) && q.pct >= 0) : (isNum(q.pct) && q.pct <= 0);
            fire = delta >= threshold && dirOk;
            extra = (delta / 10000).toFixed(0) + '万元';
          }
          break;
        }
        case 'ma_golden':
        case 'ma_death': {
          const cross = await maCross(a.secid, q.price);
          fire = a.type === 'ma_golden' ? cross === 'golden' : cross === 'death';
          if (!fire && cross === 'none') { /* keep */ }
          break;
        }
      }

      if (fire && cooled) {
        a.lastAt = Date.now();
        if (a.once) a.enabled = false;
        await fireAlert(a, q, extra);
      }
    }
    saveState();
  } finally {
    checkingAlerts = false;
  }
}

async function maCross(secid, livePrice) {
  let cache = closesCache.get(secid);
  if (!cache || Date.now() - cache.ts > 15 * 60 * 1000) {
    try {
      const k = await getKline(secid, 101, 1, 80);
      cache = {
        ts: Date.now(),
        dates: k.klines.map((x) => x.date),
        closes: k.klines.map((x) => x.close).filter(isNum)
      };
      closesCache.set(secid, cache);
    } catch (e) {
      return 'none';
    }
  }
  const closes = cache.closes.slice();
  const dates = cache.dates.slice();
  if (isNum(livePrice)) {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const today = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    if (dates.length && dates[dates.length - 1] === today) closes[closes.length - 1] = livePrice;
    else if (!dates.length || dates[dates.length - 1] !== today) {
      dates.push(today);
      closes.push(livePrice);
    }
  }
  if (closes.length < 12) return 'none';
  const ma = (arr, n) => arr.slice(-n).reduce((a, b) => a + b, 0) / n;
  const prev5 = ma(closes.slice(0, -1), 5), prev10 = ma(closes.slice(0, -1), 10);
  const cur5 = ma(closes, 5), cur10 = ma(closes, 10);
  if (prev5 <= prev10 && cur5 > cur10) return 'golden';
  if (prev5 >= prev10 && cur5 < cur10) return 'death';
  return 'none';
}

async function fireAlert(a, q, extra) {
  const text = buildAlertText(a, q, extra);
  const quiet = quietNow();
  const log = {
    id: uid('log'),
    ts: Date.now(),
    secid: a.secid,
    name: q.name,
    code: q.code,
    type: a.type,
    label: alertLabel(a),
    text,
    price: q.price,
    pct: q.pct,
    silent: quiet
  };
  state.logs.unshift(log);
  if (state.logs.length > 200) state.logs.length = 200;
  state.meta.unread = (state.meta.unread || 0) + 1;
  updateBadge();
  saveState();
  broadcast({ type: 'alert', log, quotes, status: statusInfo() });

  if (!quiet) {
    if (state.settings.sound) {
      sendOffscreen({ type: 'beep', kind: alertIcon(a) });
    }
    if (state.settings.notify) {
      maybeNotify(a, q, text);
    }
  }
}

function maybeNotify(a, q, text) {
  const now = Date.now();
  if (now - lastBudgetReset > 60000) { lastBudgetReset = now; notifyBudget = 0; }
  if (notifyBudget >= 6) return;
  notifyBudget++;
  const id = `mv_${a.secid}_${now}`;
  try {
    chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: 'icon/128.png',
      title: `${q.name} ${fmtPrice(q.price)}  ${isNum(q.pct) ? (q.pct >= 0 ? '+' : '') + q.pct.toFixed(2) + '%' : ''}`,
      message: text,
      contextMessage: alertLabel(a) + ' · 行情哨兵本地版',
      priority: 2,
      silent: true
    }, () => void chrome.runtime.lastError);
  } catch (e) { console.warn('notify', e); }
}

function updateBadge() {
  if (!state) return;
  try {
    const n = state.meta.unread || 0;
    chrome.action.setBadgeText({ text: n > 0 ? (n > 99 ? '99+' : String(n)) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
  } catch (e) { /* ignore */ }
}

/* ---------------- 图表数据 ---------------- */

function kltLabel(klt) {
  return { 1: '分时', 101: '日K', 102: '周K', 103: '月K', 104: '季K', 105: '半年K', 106: '年K' }[klt] || klt + '';
}

/* 备用行情源：部分网络会拦截 push2his.eastmoney.com（表现为 Failed to fetch），
   这里用腾讯公开行情兜底，避免图表整页失败。 */
function tencentSymbol(secid) {
  const market = marketOf(secid);
  const code = String(secid).split('.')[1] || '';
  if (market === 'SH') return 'sh' + code;
  if (market === 'SZ') return 'sz' + code;
  if (market === 'BJ') return 'bj' + code;
  if (market === 'HK') return 'hk' + code;
  if (market === 'US') return 'us' + code.toUpperCase();
  return null;
}

function aggregateYearKlines(klines) {
  const out = [];
  let cur = null;
  let prevClose = null;
  const flush = () => {
    if (!cur) return;
    const pct = prevClose ? (cur.close - prevClose) / prevClose * 100 : 0;
    out.push({
      date: `${cur.year}-12-31`,
      open: cur.open,
      close: cur.close,
      high: cur.high,
      low: cur.low,
      volume: cur.volume,
      amount: cur.amount,
      amplitude: prevClose ? (cur.high - cur.low) / prevClose * 100 : 0,
      pct,
      change: prevClose ? cur.close - prevClose : 0,
      turnover: 0
    });
    prevClose = cur.close;
    cur = null;
  };
  for (const k of klines) {
    const year = String(k.date || '').slice(0, 4);
    if (!year) continue;
    if (!cur || cur.year !== year) {
      flush();
      cur = {
        year,
        open: k.open,
        close: k.close,
        high: k.high,
        low: k.low,
        volume: Number(k.volume) || 0,
        amount: Number(k.amount) || 0
      };
    } else {
      cur.close = k.close;
      cur.high = Math.max(cur.high, k.high);
      cur.low = Math.min(cur.low, k.low);
      cur.volume += Number(k.volume) || 0;
      cur.amount += Number(k.amount) || 0;
    }
  }
  flush();
  return out;
}

async function tencentKline(secid, klt, fqt, limit) {
  const symbol = tencentSymbol(secid);
  if (!symbol) throw new Error('备用 K 线不支持该市场');
  const type = { 101: 'day', 102: 'week', 103: 'month', 104: 'month', 105: 'month', 106: 'month' }[klt] || 'day';
  const adj = fqt === 0 ? '' : fqt === 2 ? 'hfq' : 'qfq';
  const param = `${symbol},${type},,,${Math.min(Math.max(Number(limit) || 320, 10), 640)},${adj}`;
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(param)}`;
  const json = await apiGet(url, 12000);
  const d = json && json.data && json.data[symbol];
  if (!d) throw new Error('备用 K 线无数据');
  const rows = d[`${adj}${type}`] || d[type] || [];
  if (!Array.isArray(rows) || !rows.length) throw new Error('备用 K 线无数据');
  let prevClose = num(d.prec);
  let klines = rows.map((row) => {
    const p = row;
    const open = num(p[1]);
    const close = num(p[2]);
    const high = num(p[3]);
    const low = num(p[4]);
    const volume = num(p[5]);
    const base = prevClose || close;
    const pct = base ? (close - base) / base * 100 : 0;
    prevClose = close;
    return {
      date: String(p[0] || ''),
      open, close, high, low, volume,
      amount: 0,
      amplitude: base ? (high - low) / base * 100 : 0,
      pct,
      change: base ? close - base : 0,
      turnover: 0
    };
  }).filter((x) => isNum(x.close));
  if (!klines.length) throw new Error('备用 K 线无数据');
  if (klt === 106) klines = aggregateYearKlines(klines);
  const qt = (d.qt && d.qt[symbol]) || [];
  return {
    secid,
    code: String(secid).split('.')[1] || '',
    name: String(qt[1] || ''),
    klt,
    klines: klines.slice(-limit),
    preClose: num(d.prec),
    source: 'tencent'
  };
}

async function tencentTrends(secid, ndays = 1) {
  const symbol = tencentSymbol(secid);
  if (!symbol) throw new Error('备用分时不支持该市场');
  const url = `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${encodeURIComponent(symbol)}`;
  const json = await apiGet(url, 12000);
  const d = json && json.data && json.data[symbol];
  const rows = d && d.data && d.data.data;
  if (!Array.isArray(rows) || !rows.length) throw new Error('备用分时无数据');
  const qt = (d.qt && d.qt[symbol]) || [];
  const preClose = num(qt[4]);
  let last = preClose;
  const points = rows.map((row) => {
    const p = String(row).trim().split(/\s+/);
    const price = num(p[1]);
    const volume = num(p[2]);
    const open = last || price;
    last = price;
    return {
      time: (p[0] || '').replace(/^(\d{2})(\d{2})$/, '$1:$2'),
      open,
      price,
      high: Math.max(open, price),
      low: Math.min(open, price),
      volume,
      amount: 0,
      avg: num(p[3]) || price
    };
  }).filter((x) => isNum(x.price));
  if (!points.length) throw new Error('备用分时无数据');
  return {
    secid,
    code: String(secid).split('.')[1] || '',
    name: String(qt[1] || ''),
    preClose,
    points,
    source: 'tencent'
  };
}

async function getKline(secid, klt = 101, fqt = 1, limit = 320) {
  const key = `${secid}|${klt}|${fqt}`;
  const c = klineCache.get(key);
  if (c && Date.now() - c.ts < 45 * 1000) return c.data;
  const url = `${HIS}/api/qt/stock/kline/get?secid=${encodeURIComponent(secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=${klt}&fqt=${fqt}&beg=19900101&end=20500101&lmt=${limit}`;
  let data;
  try {
    const json = await apiGet(url, 12000);
    const d = json && json.data;
    if (!d || !Array.isArray(d.klines)) throw new Error('K线数据为空');
    const klines = d.klines.slice(-limit).map((row) => {
      const p = String(row).split(',');
      return {
        date: p[0],
        open: num(p[1]),
        close: num(p[2]),
        high: num(p[3]),
        low: num(p[4]),
        volume: num(p[5]),
        amount: num(p[6]),
        amplitude: num(p[7]),
        pct: num(p[8]),
        change: num(p[9]),
        turnover: num(p[10])
      };
    }).filter((x) => isNum(x.close));
    if (!klines.length) throw new Error('K线数据为空');
    data = { secid, code: d.code, name: d.name, klt, klines, preClose: num(d.preKPrice), source: 'eastmoney' };
  } catch (primaryError) {
    try {
      data = await tencentKline(secid, klt, fqt, limit);
    } catch (fallbackError) {
      const err = new Error(`主数据源不可用（${primaryError.message}），备用源也不可用（${fallbackError.message}）`);
      err.cause = primaryError;
      throw err;
    }
  }
  klineCache.set(key, { ts: Date.now(), data });
  return data;
}

async function getTrends(secid, ndays = 1) {
  const key = `${secid}|t${ndays}`;
  const c = trendsCache.get(key);
  if (c && Date.now() - c.ts < 30 * 1000) return c.data;
  const url = `${HIS}/api/qt/stock/trends2/get?secid=${encodeURIComponent(secid)}&fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&iscr=0&ndays=${ndays}`;
  let data;
  try {
    let json;
    try {
      json = await apiGet(url, 12000);
    } catch (primaryError) {
      // push2his 被代理/安全软件拦截时，同接口在 push2 也可用。
      json = await apiGet(url.replace(HIS, EAST), 12000);
    }
    const d = json && json.data;
    if (!d || !Array.isArray(d.trends) || !d.trends.length) throw new Error('分时数据为空');
    const points = d.trends.map((row) => {
      const p = String(row).split(',');
      return {
        time: p[0],
        open: num(p[1]),
        price: num(p[2]),
        high: num(p[3]),
        low: num(p[4]),
        volume: num(p[5]),
        amount: num(p[6]),
        avg: num(p[7])
      };
    }).filter((x) => isNum(x.price));
    if (!points.length) throw new Error('分时数据为空');
    data = { secid, code: d.code, name: d.name, preClose: num(d.preClose), points, source: 'eastmoney' };
  } catch (primaryError) {
    try {
      data = await tencentTrends(secid, ndays);
    } catch (fallbackError) {
      const err = new Error(`主数据源不可用（${primaryError.message}），备用源也不可用（${fallbackError.message}）`);
      err.cause = primaryError;
      throw err;
    }
  }
  trendsCache.set(key, { ts: Date.now(), data });
  return data;
}

async function searchStock(keyword) {
  const q = String(keyword || '').trim();
  if (!q) return [];
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&token=${SEARCH_TOKEN}&count=20`;
  const json = await apiGet(url, 8000);
  const rows = (json && json.QuotationCodeTable && json.QuotationCodeTable.Data) || [];
  return rows.filter((r) => r && r.QuoteID).map((r) => ({
    secid: r.QuoteID,
    code: String(r.Code || ''),
    name: String(r.Name || ''),
    market: marketOf(r.QuoteID, Number(r.MktNum)),
    typeName: String(r.SecurityTypeName || ''),
    type: String(r.SecurityType || '')
  }));
}

/* ---------------- 广播 ---------------- */

function broadcast(msg) {
  const m = { ...msg, _broadcast: true };
  try {
    chrome.runtime.sendMessage(m).catch(() => {});
  } catch (e) { /* no receivers */ }
  // 内容脚本要用 tabs.sendMessage 才能收到（runtime.sendMessage 不会到内容脚本）
  try {
    chrome.tabs.query({}).then((tabs) => {
      for (const t of tabs) {
        if (!t || !t.id) continue;
        if (!/^https?:/i.test(t.url || '')) continue;
        chrome.tabs.sendMessage(t.id, m).catch(() => {});
      }
    }).catch(() => {});
  } catch (e) { /* ignore */ }
}

/* ---------------- 消息路由 ---------------- */

function publicState() {
  return clone(state);
}

async function route(msg, sender) {
  await ready;
  switch (msg.type) {
    case 'getState': {
      if (!Object.keys(quotes).length || Date.now() - lastPollTs > 15000) {
        poll(true).catch(() => {});
        // 等一小会儿，尽量让首次打开就有数据
        for (let i = 0; i < 12 && !Object.keys(quotes).length; i++) await sleep(150);
      }
      return { state: publicState(), quotes, status: statusInfo(), unread: state.meta.unread || 0, now: Date.now() };
    }
    case 'forcePoll': {
      const r = await poll(true);
      return { ...r, quotes, status: statusInfo() };
    }
    case 'saveSettings': {
      state.settings = deepMerge(state.settings, msg.patch || {});
      state.settings.float = deepMerge(DEFAULT_FLOAT, state.settings.float);
      if (![3, 5, 10, 15, 30, 60].includes(state.settings.refreshSec)) state.settings.refreshSec = 5;
      saveState();
      sendOffscreen({ type: 'config', refreshSec: state.settings.refreshSec });
      broadcast({ type: 'settings', settings: state.settings });
      return { settings: state.settings };
    }
    case 'addStock': {
      const item = msg.item;
      if (!item || !item.secid) throw new Error('缺少证券代码');
      if (state.stocks.some((s) => s.secid === item.secid)) throw new Error('已经在自选里了');
      const groupId = msg.groupId && state.groups.some((g) => g.id === msg.groupId) ? msg.groupId : state.groups[0].id;
      const maxOrder = state.stocks.filter((s) => s.groupId === groupId).reduce((m, s) => Math.max(m, s.order || 0), -1) + 1;
      state.stocks.push({
        secid: item.secid,
        code: item.code || item.secid.split('.')[1],
        name: item.name || item.code || item.secid,
        market: item.market || marketOf(item.secid, null),
        groupId,
        order: maxOrder,
        pinned: false,
        hidden: false,
        position: null
      });
      saveState();
      poll(true).catch(() => {});
      broadcast({ type: 'stateChanged', reason: 'stock' });
      return { stocks: publicState().stocks };
    }
    case 'removeStock': {
      const secid = msg.secid;
      state.stocks = state.stocks.filter((s) => s.secid !== secid);
      state.alerts = state.alerts.filter((a) => a.secid !== secid);
      delete quotes[secid];
      saveState();
      broadcast({ type: 'stateChanged', reason: 'stock' });
      return { ok: true };
    }
    case 'updateStock': {
      const st = state.stocks.find((s) => s.secid === msg.secid);
      if (!st) throw new Error('未找到该股票');
      const patch = msg.patch || {};
      for (const k of ['groupId', 'order', 'pinned', 'hidden', 'position', 'name']) {
        if (k in patch) st[k] = patch[k];
      }
      if (st.position) {
        st.position.shares = Number(st.position.shares) || 0;
        st.position.cost = Number(st.position.cost) || 0;
        if (!st.position.shares) st.position = null;
      }
      saveState();
      broadcast({ type: 'stateChanged', reason: 'stock' });
      return { stock: st };
    }
    case 'reorderStocks': {
      const groupId = msg.groupId;
      const ordered = msg.secids || [];
      state.stocks.forEach((s) => {
        if (groupId && s.groupId !== groupId) return;
        const i = ordered.indexOf(s.secid);
        if (i >= 0) s.order = i;
      });
      saveState();
      broadcast({ type: 'stateChanged', reason: 'order' });
      return { ok: true };
    }
    case 'addGroup': {
      const name = String(msg.name || '').trim() || '新分组';
      const g = { id: uid('g'), name, order: state.groups.length };
      state.groups.push(g);
      saveState();
      broadcast({ type: 'stateChanged', reason: 'group' });
      return { group: g, groups: state.groups };
    }
    case 'renameGroup': {
      const g = state.groups.find((x) => x.id === msg.id);
      if (g && String(msg.name || '').trim()) g.name = String(msg.name).trim();
      saveState();
      broadcast({ type: 'stateChanged', reason: 'group' });
      return { groups: state.groups };
    }
    case 'deleteGroup': {
      if (state.groups.length <= 1) throw new Error('至少保留一个分组');
      const gid = msg.id;
      state.groups = state.groups.filter((g) => g.id !== gid);
      const fallback = state.groups[0].id;
      state.stocks.forEach((s) => { if (s.groupId === gid) s.groupId = fallback; });
      saveState();
      broadcast({ type: 'stateChanged', reason: 'group' });
      return { groups: state.groups };
    }
    case 'addAlert': {
      const a = msg.alert;
      if (!a || !a.secid) throw new Error('缺少股票');
      if (!a.type) throw new Error('缺少提醒类型');
      const stock = state.stocks.find((s) => s.secid === a.secid);
      if (!stock) throw new Error('请先把股票加入自选');
      const alert = {
        id: uid('a'),
        secid: a.secid,
        type: a.type,
        value: Number(a.value) || 0,
        enabled: true,
        once: !!a.once,
        repeatSec: Number(a.repeatSec) || 0,
        lastAt: 0,
        lastState: null,
        createdAt: Date.now()
      };
      if (['limit_up', 'limit_down', 'limit_up_open', 'limit_down_open', 'ma_golden', 'ma_death'].includes(alert.type)) alert.value = 0;
      state.alerts.push(alert);
      saveState();
      return { alert, alerts: state.alerts };
    }
    case 'updateAlert': {
      const a = state.alerts.find((x) => x.id === msg.id);
      if (!a) throw new Error('提醒不存在');
      Object.assign(a, msg.patch || {});
      if ('value' in (msg.patch || {})) a.value = Number(a.value) || 0;
      saveState();
      return { alert: a, alerts: state.alerts };
    }
    case 'deleteAlert': {
      state.alerts = state.alerts.filter((a) => a.id !== msg.id);
      saveState();
      return { alerts: state.alerts };
    }
    case 'testAlert': {
      const q = quotes[msg.secid];
      if (!q) throw new Error('行情还没准备好，稍后再试');
      const fake = { id: 'test', secid: msg.secid, type: 'price_above', value: q.price, lastAt: 0 };
      await fireAlert(fake, q, '');
      return { ok: true };
    }
    case 'clearLogs': {
      state.logs = [];
      state.meta.unread = 0;
      saveState();
      updateBadge();
      broadcast({ type: 'stateChanged', reason: 'logs' });
      return { ok: true };
    }
    case 'clearBadge': {
      state.meta.unread = 0;
      saveState();
      updateBadge();
      return { ok: true };
    }
    case 'search': {
      return { results: await searchStock(msg.keyword) };
    }
    case 'quote': {
      const got = await fetchQuotes([msg.secid]);
      return got[msg.secid] || null;
    }
    case 'kline': {
      return await getKline(msg.secid, msg.klt || 101, msg.fqt ?? 1, msg.limit || 320);
    }
    case 'trends': {
      return await getTrends(msg.secid, msg.ndays || 1);
    }
    case 'openChart': {
      const url = chrome.runtime.getURL(`chart.html?secid=${encodeURIComponent(msg.secid)}${msg.name ? '&name=' + encodeURIComponent(msg.name) : ''}`);
      const win = await chrome.windows.create({ url, type: 'popup', width: 1020, height: 700, left: 80, top: 60 });
      return { windowId: win && win.id };
    }
    case 'openOptions': {
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    }
    case 'importData': {
      const data = msg.data;
      if (!data || !Array.isArray(data.stocks) || !Array.isArray(data.groups)) throw new Error('备份文件格式不对');
      state = normalizeState(data);
      quotes = {};
      saveState();
      sendOffscreen({ type: 'config', refreshSec: state.settings.refreshSec });
      poll(true).catch(() => {});
      broadcast({ type: 'stateChanged', reason: 'import' });
      return { ok: true, state: publicState() };
    }
    case 'resetFloat': {
      state.settings.float = { ...DEFAULT_FLOAT };
      saveState();
      broadcast({ type: 'settings', settings: state.settings });
      return { float: state.settings.float };
    }
    case 'ping': {
      return { pong: true, ts: Date.now() };
    }
    default:
      throw new Error('未知操作：' + msg.type);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.target === 'offscreen') return false;
  if (msg.type === 'tick') {
    ready.then(() => {
      const interval = statusInfo().interval;
      if (Date.now() - lastPollTs >= interval * 1000 - 200) poll(false).catch(() => {});
    });
    return false;
  }
  if (!msg.type) return false;
  ready.then(async () => {
    try {
      const data = await route(msg, sender);
      sendResponse({ ok: true, data });
    } catch (e) {
      sendResponse({ ok: false, error: String((e && e.message) || e) });
    }
  });
  return true;
});

/* ---------------- 事件 ---------------- */

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'poll') poll(false).catch(() => {});
  if (alarm.name === 'housekeeping') {
    ready.then(() => {
      if (state.logs.length > 200) { state.logs.length = 200; saveState(); }
      if (Date.now() - (state.meta.installTs || 0) > 30 * 86400000) klineCache.clear();
    });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-float') return;
  await ready;
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (!tab || !tab.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'toggleFloat' });
  } catch (e) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      await sleep(120);
      await chrome.tabs.sendMessage(tab.id, { type: 'toggleFloat' });
    } catch (e2) {
      // 页面不允许注入（chrome:// 等）
    }
  }
});

chrome.notifications.onClicked.addListener((id) => {
  const m = /^mv_([^_]+)_(\d+)$/.exec(id);
  if (m) {
    const secid = m[1];
    chrome.windows.create({
      url: chrome.runtime.getURL(`chart.html?secid=${encodeURIComponent(secid)}`),
      type: 'popup', width: 1020, height: 700, left: 80, top: 60
    }).catch(() => {});
  }
  chrome.notifications.clear(id);
});

chrome.runtime.onInstalled.addListener(async (details) => {
  await ready;
  if (details.reason === 'install') {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('options.html?welcome=1') });
    } catch (e) { /* ignore */ }
  }
});

chrome.runtime.onStartup.addListener(() => {
  ready.then(() => poll(true).catch(() => {}));
});
