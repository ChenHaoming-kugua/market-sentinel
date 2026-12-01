'use strict';

/* 行情哨兵 · 本地版 — 图表页 */

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const secid = params.get('secid') || '1.000001';
const presetName = params.get('name') || '';

let appState = null;
let quote = null;
let chart = null;
let mode = 'trend';           // trend | klt
let currentKlt = 101;
let currentData = null;
let mainInd = 'MA';
let subInd = 'MACD';
let loading = false;

function send(type, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...payload }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res) return reject(new Error('后台无响应'));
      if (!res.ok) return reject(new Error(res.error || '请求失败'));
      resolve(res.data);
    });
  });
}

function fmt(v, d = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(d);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtPct(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
}
function cclass(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return 'flat';
  return Number(v) > 0 ? 'up' : Number(v) < 0 ? 'down' : 'flat';
}
function fmtVol(v, sid = secid) {
  if (!Number.isFinite(Number(v)) || v === null) return '—';
  const n = Number(v);
  const unit = ['116', '105', '106', '107'].includes(String(sid).split('.')[0]) ? '股' : '手';
  if (n >= 1e8) return (n / 1e8).toFixed(2) + '亿' + unit;
  if (n >= 1e4) return (n / 1e4).toFixed(1) + '万' + unit;
  return n + unit;
}
function fmtAmt(v) {
  if (!Number.isFinite(Number(v)) || v === null) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(0) + '万';
  return String(n);
}

/* ---------------- 指标 ---------------- */

function ma(arr, n, idx) {
  if (idx < n - 1) return null;
  let sum = 0;
  for (let i = idx - n + 1; i <= idx; i++) sum += arr[i];
  return sum / n;
}

function ema(arr, n) {
  const out = [];
  const k = 2 / (n + 1);
  let prev = null;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    prev = prev === null ? v : v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function calcMA(closes, n) {
  return closes.map((_, i) => ma(closes, n, i));
}

function calcBOLL(closes, n = 20, k = 2) {
  const mid = [], upper = [], lower = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < n - 1) { mid.push(null); upper.push(null); lower.push(null); continue; }
    let sum = 0;
    for (let j = i - n + 1; j <= i; j++) sum += closes[j];
    const m = sum / n;
    let dev = 0;
    for (let j = i - n + 1; j <= i; j++) dev += (closes[j] - m) ** 2;
    const sd = Math.sqrt(dev / n);
    mid.push(m); upper.push(m + k * sd); lower.push(m - k * sd);
  }
  return { mid, upper, lower };
}

function calcMACD(closes) {
  const e12 = ema(closes, 12), e26 = ema(closes, 26);
  const dif = closes.map((_, i) => e12[i] - e26[i]);
  const dea = ema(dif, 9);
  const hist = dif.map((v, i) => (v - dea[i]) * 2);
  return { dif, dea, hist };
}

function calcKDJ(klines, n = 9) {
  const K = [], D = [], J = [];
  let k = 50, d = 50;
  for (let i = 0; i < klines.length; i++) {
    const from = Math.max(0, i - n + 1);
    let hi = -Infinity, lo = Infinity;
    for (let j = from; j <= i; j++) {
      hi = Math.max(hi, klines[j].high ?? klines[j].close);
      lo = Math.min(lo, klines[j].low ?? klines[j].close);
    }
    const c = klines[i].close;
    const rsv = hi === lo ? 50 : (c - lo) / (hi - lo) * 100;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    K.push(k); D.push(d); J.push(3 * k - 2 * d);
  }
  return { K, D, J };
}

function calcRSI(closes, n) {
  const out = [null];
  let gain = 0, loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = Math.max(diff, 0), l = Math.max(-diff, 0);
    if (i <= n) {
      gain += g; loss += l;
      out.push(i === n ? (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)) : null);
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
    }
  }
  return out;
}

/* ---------------- 主题 ---------------- */

function theme() {
  const light = document.body.dataset.theme === 'light';
  return {
    light,
    text: light ? '#334155' : '#cbd5e1',
    muted: light ? '#64748b' : '#8b98ad',
    line: light ? 'rgba(15,23,42,.08)' : 'rgba(148,163,184,.12)',
    up: getComputedStyle(document.body).getPropertyValue('--up').trim() || '#ef4444',
    down: getComputedStyle(document.body).getPropertyValue('--down').trim() || '#22c55e',
    bg: light ? '#ffffff' : '#0b1220',
    accent: '#38bdf8',
    ma: ['#f59e0b', '#38bdf8', '#a78bfa', '#22d3ee'],
    boll: ['#f59e0b', '#38bdf8', '#a78bfa']
  };
}

/* ---------------- 绘图 ---------------- */

function baseGrid() {
  return [
    { left: 62, right: 18, top: 16, height: '58%' },
    { left: 62, right: 18, top: '69%', height: '17%' }
  ];
}

function baseAxis(t) {
  return {
    axisLine: { lineStyle: { color: t.line } },
    axisTick: { show: false },
    axisLabel: { color: t.muted, fontSize: 10 },
    splitLine: { lineStyle: { color: t.line } }
  };
}

function tooltipBox(t) {
  return {
    trigger: 'axis',
    axisPointer: { type: 'cross', lineStyle: { color: t.accent, opacity: .45 }, crossStyle: { color: t.accent, opacity: .45 } },
    backgroundColor: t.light ? 'rgba(255,255,255,.96)' : 'rgba(15,23,42,.96)',
    borderColor: t.line,
    textStyle: { color: t.text, fontSize: 11 },
    extraCssText: 'box-shadow:0 8px 24px rgba(0,0,0,.25);border-radius:8px;padding:8px 10px;'
  };
}

function makeTrendOption(data) {
  const t = theme();
  const pts = data.points || [];
  const times = pts.map((p) => (p.time || '').slice(11, 16));
  const prices = pts.map((p) => p.price);
  const avgs = pts.map((p) => p.avg);
  const vols = pts.map((p) => p.volume || 0);
  const pre = Number(data.preClose) || (prices.length ? prices[0] : 0);
  let maxDev = 0;
  for (const p of prices) maxDev = Math.max(maxDev, Math.abs(p - pre));
  maxDev = maxDev || pre * 0.01;
  const up = t.up, down = t.down;
  const volColors = pts.map((p, i) => {
    const prev = i > 0 ? prices[i - 1] : pre;
    return p.price >= prev ? up : down;
  });
  return {
    animation: false,
    backgroundColor: 'transparent',
    grid: baseGrid(),
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: {
      ...tooltipBox(t),
      formatter: (ps) => {
        const i = ps && ps[0] ? ps[0].dataIndex : 0;
        const p = pts[i];
        if (!p) return '';
        const pct = pre ? (p.price - pre) / pre * 100 : 0;
        return `<b>${p.time}</b><br>价格 <b>${fmt(p.price)}</b>　均价 ${fmt(p.avg)}<br>涨跌 ${fmtPct(pct)}<br>成交 ${fmtVol(p.volume, secid)}　额 ${fmtAmt(p.amount)}`;
      }
    },
    xAxis: [
      { type: 'category', data: times, boundaryGap: false, axisLabel: { color: t.muted, fontSize: 10, interval: Math.max(0, Math.floor(times.length / 8) - 1) }, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false } },
      { type: 'category', data: times, gridIndex: 1, axisLabel: { show: false }, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false } }
    ],
    yAxis: [
      {
        scale: true, min: pre - maxDev * 1.06, max: pre + maxDev * 1.06,
        axisLabel: { color: t.muted, fontSize: 10, formatter: (v) => fmt(v) },
        splitLine: { lineStyle: { color: t.line } }, axisLine: { show: false }, axisTick: { show: false }
      },
      {
        gridIndex: 1, scale: true, splitNumber: 2,
        axisLabel: { color: t.muted, fontSize: 9, formatter: (v) => fmtVol(v, secid) },
        splitLine: { lineStyle: { color: t.line } }, axisLine: { show: false }, axisTick: { show: false }
      }
    ],
    dataZoom: [
      { type: 'inside', xAxisIndex: [0, 1], start: 0, end: 100 },
      { type: 'slider', xAxisIndex: [0, 1], bottom: 2, height: 14, borderColor: 'transparent', backgroundColor: 'transparent', fillerColor: 'rgba(56,189,248,.12)', handleStyle: { color: t.accent }, textStyle: { color: t.muted, fontSize: 9 } }
    ],
    series: [
      {
        name: '价格', type: 'line', data: prices, xAxisIndex: 0, yAxisIndex: 0,
        symbol: 'none', smooth: false,
        lineStyle: { width: 1.4, color: t.accent },
        areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(56,189,248,.22)' }, { offset: 1, color: 'rgba(56,189,248,0)' }] } },
        markLine: {
          symbol: 'none', silent: true, label: { show: false },
          data: [{ yAxis: pre }],
          lineStyle: { color: t.muted, type: 'dashed', width: 1, opacity: .6 }
        }
      },
      {
        name: '均价', type: 'line', data: avgs, xAxisIndex: 0, yAxisIndex: 0,
        symbol: 'none', lineStyle: { width: 1, color: '#f59e0b' }
      },
      {
        name: '成交量', type: 'bar', data: vols, xAxisIndex: 1, yAxisIndex: 1,
        barWidth: '70%', itemStyle: { color: (p) => volColors[p.dataIndex] + '99' }
      }
    ]
  };
}

function aggregateYear(klines) {
  const out = [];
  for (const k of klines) {
    const y = String(k.date).slice(0, 4);
    const last = out[out.length - 1];
    if (last && last.date === y) {
      last.close = k.close;
      last.high = Math.max(last.high, k.high);
      last.low = Math.min(last.low, k.low);
      last.volume += k.volume || 0;
      last.amount += k.amount || 0;
    } else {
      out.push({ date: y, open: k.open, close: k.close, high: k.high, low: k.low, volume: k.volume || 0, amount: k.amount || 0, pct: k.pct });
    }
  }
  return out;
}

function makeKlineOption(data) {
  const t = theme();
  const ks = data.klines || [];
  const dates = ks.map((k) => k.date);
  const closes = ks.map((k) => k.close);
  const candle = ks.map((k) => [k.open, k.close, k.low, k.high]);
  const showN = Math.min(ks.length, 140);
  const start = ks.length > showN ? Math.max(0, 100 - showN / ks.length * 100) : 0;
  const volColors = ks.map((k) => (k.close >= k.open ? t.up : t.down));

  const maSeries = [];
  if (mainInd === 'MA') {
    [5, 10, 20, 60].forEach((n, i) => {
      maSeries.push({
        name: 'MA' + n, type: 'line', data: calcMA(closes, n), xAxisIndex: 0, yAxisIndex: 0,
        symbol: 'none', smooth: true, lineStyle: { width: 1, color: t.ma[i], opacity: .9 }, emphasis: { disabled: true }
      });
    });
  }
  if (mainInd === 'BOLL') {
    const b = calcBOLL(closes, 20, 2);
    [['BOLL上', b.upper, 0], ['BOLL中', b.mid, 1], ['BOLL下', b.lower, 2]].forEach(([name, arr, i]) => {
      maSeries.push({
        name, type: 'line', data: arr, xAxisIndex: 0, yAxisIndex: 0,
        symbol: 'none', smooth: true, lineStyle: { width: 1, color: t.boll[i], opacity: .85 }, emphasis: { disabled: true }
      });
    });
  }

  let subSeries = [], subName = '';
  if (subInd === 'MACD') {
    const m = calcMACD(closes);
    subName = 'MACD';
    subSeries = [
      { name: 'MACD', type: 'bar', data: m.hist, xAxisIndex: 1, yAxisIndex: 1, barWidth: '55%', itemStyle: { color: (p) => (p.value >= 0 ? t.up : t.down) + 'aa' } },
      { name: 'DIF', type: 'line', data: m.dif, xAxisIndex: 1, yAxisIndex: 1, symbol: 'none', lineStyle: { width: 1, color: '#f59e0b' } },
      { name: 'DEA', type: 'line', data: m.dea, xAxisIndex: 1, yAxisIndex: 1, symbol: 'none', lineStyle: { width: 1, color: '#38bdf8' } }
    ];
  } else if (subInd === 'KDJ') {
    const kdj = calcKDJ(ks, 9);
    subName = 'KDJ';
    subSeries = [
      { name: 'K', type: 'line', data: kdj.K, xAxisIndex: 1, yAxisIndex: 1, symbol: 'none', lineStyle: { width: 1, color: '#f59e0b' } },
      { name: 'D', type: 'line', data: kdj.D, xAxisIndex: 1, yAxisIndex: 1, symbol: 'none', lineStyle: { width: 1, color: '#38bdf8' } },
      { name: 'J', type: 'line', data: kdj.J, xAxisIndex: 1, yAxisIndex: 1, symbol: 'none', lineStyle: { width: 1, color: '#a78bfa' } }
    ];
  } else if (subInd === 'RSI') {
    subName = 'RSI';
    [6, 12, 24].forEach((n, i) => {
      subSeries.push({ name: 'RSI' + n, type: 'line', data: calcRSI(closes, n), xAxisIndex: 1, yAxisIndex: 1, symbol: 'none', lineStyle: { width: 1, color: t.ma[i] } });
    });
  } else {
    subName = '成交量';
    subSeries = [{ name: '成交量', type: 'bar', data: ks.map((k) => k.volume), xAxisIndex: 1, yAxisIndex: 1, barWidth: '60%', itemStyle: { color: (p) => volColors[p.dataIndex] + '99' } }];
  }

  return {
    animation: false,
    backgroundColor: 'transparent',
    grid: baseGrid(),
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: {
      ...tooltipBox(t),
      formatter: (ps) => {
        const i = ps && ps[0] ? ps[0].dataIndex : 0;
        const k = ks[i];
        if (!k) return '';
        return `<b>${k.date}</b><br>开 ${fmt(k.open)}　收 <b>${fmt(k.close)}</b>　高 ${fmt(k.high)}　低 ${fmt(k.low)}<br>涨跌 ${fmtPct(k.pct)}　成交 ${fmtVol(k.volume, secid)}<br>成交额 ${fmtAmt(k.amount)}${k.turnover ? '　换手 ' + fmt(k.turnover) + '%' : ''}`;
      }
    },
    xAxis: [
      { type: 'category', data: dates, boundaryGap: true, axisLabel: { color: t.muted, fontSize: 10, hideOverlap: true }, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false }, splitLine: { show: false } },
      { type: 'category', data: dates, gridIndex: 1, boundaryGap: true, axisLabel: { show: false }, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false } }
    ],
    yAxis: [
      { scale: true, axisLabel: { color: t.muted, fontSize: 10, formatter: (v) => fmt(v) }, splitLine: { lineStyle: { color: t.line } }, axisLine: { show: false }, axisTick: { show: false } },
      { gridIndex: 1, scale: true, splitNumber: 2, axisLabel: { color: t.muted, fontSize: 9, formatter: (v) => subInd === 'VOL' ? fmtVol(v, secid) : fmt(v, 1) }, splitLine: { lineStyle: { color: t.line } }, axisLine: { show: false }, axisTick: { show: false } }
    ],
    dataZoom: [
      { type: 'inside', xAxisIndex: [0, 1], start, end: 100 },
      { type: 'slider', xAxisIndex: [0, 1], bottom: 2, height: 14, start, end: 100, borderColor: 'transparent', backgroundColor: 'transparent', fillerColor: 'rgba(56,189,248,.12)', handleStyle: { color: t.accent }, textStyle: { color: t.muted, fontSize: 9 } }
    ],
    series: [
      {
        name: 'K线', type: 'candlestick', data: candle, xAxisIndex: 0, yAxisIndex: 0,
        barWidth: '62%',
        itemStyle: { color: t.up, color0: t.down, borderColor: t.up, borderColor0: t.down, borderWidth: 1 }
      },
      ...maSeries,
      ...subSeries
    ]
  };
}

/* ---------------- 页面逻辑 ---------------- */

function setHeader() {
  const name = (currentData && currentData.name) || (quote && quote.name) || presetName || secid;
  const code = (currentData && currentData.code) || (quote && quote.code) || secid.split('.')[1] || '';
  $('#stockName').textContent = name;
  $('#stockCode').textContent = code;
  const mkt = (quote && quote.market) || ({ '1': 'SH', '0': 'SZ', '116': 'HK', '105': 'US', '106': 'US', '107': 'US' }[secid.split('.')[0]] || '');
  $('#stockMarket').textContent = { SH: '沪', SZ: '深', BJ: '京', HK: '港', US: '美' }[mkt] || mkt;
  $('#stockIndustry').textContent = quote && quote.industry ? quote.industry : '';

  if (quote) {
    $('#price').textContent = fmt(quote.price, quote.price >= 1000 ? 2 : quote.price < 10 ? 3 : 2);
    $('#price').className = cclass(quote.pct);
    $('#change').textContent = fmtPct(quote.pct);
    $('#change').className = cclass(quote.pct);
    $('#changeAbs').textContent = quote.change > 0 ? '+' + fmt(quote.change) : fmt(quote.change);
    $('#changeAbs').className = 'muted';
  }
  if (mkt === 'HK') {
    $('#linkEast').href = `https://quote.eastmoney.com/hk/${code}.html`;
    $('#linkXueqiu').href = `https://xueqiu.com/S/HK${code}`;
  } else if (mkt === 'US') {
    $('#linkEast').href = `https://quote.eastmoney.com/us/${code}.html`;
    $('#linkXueqiu').href = `https://xueqiu.com/S/${code}`;
  } else {
    const p = mkt === 'SH' ? 'sh' : mkt === 'BJ' ? 'bj' : 'sz';
    $('#linkEast').href = `https://quote.eastmoney.com/${p}${code}.html`;
    $('#linkXueqiu').href = `https://xueqiu.com/S/${(mkt === 'SH' ? 'SH' : 'SZ')}${code}`;
  }
}

async function loadChart() {
  if (loading) return;
  loading = true;
  $('#loading').classList.remove('hidden');
  $('#error').classList.add('hidden');
  try {
    let data;
    if (mode === 'trend') {
      data = await send('trends', { secid, ndays: 1 });
    } else {
      data = await send('kline', { secid, klt: currentKlt, limit: 420 });
      if (currentKlt === 106) {
        if (!data.klines || data.klines.length < 3) {
          const monthly = await send('kline', { secid, klt: 103, limit: 420 });
          data = { ...monthly, name: data.name || monthly.name, code: data.code || monthly.code, klines: aggregateYear(monthly.klines) };
        }
      }
    }
    currentData = data;
    const src = $('#dataSource');
    if (src) src.textContent = data.source === 'tencent'
      ? '数据：腾讯备用行情 · K线前复权'
      : '数据：东方财富公开行情接口 · K线前复权';
    setHeader();
    const opt = mode === 'trend' ? makeTrendOption(data) : makeKlineOption(data);
    if (!chart) {
      chart = echarts.init($('#chart'), null, { renderer: 'canvas' });
      window.addEventListener('resize', () => chart && chart.resize());
    }
    chart.clear();
    chart.setOption(opt, true);
  } catch (e) {
    const raw = String((e && e.message) || e || '未知错误');
    const detail = /failed to fetch|networkerror|load failed/i.test(raw)
      ? '网络请求失败（Failed to fetch）'
      : raw;
    $('#error').classList.remove('hidden');
    $('#error').innerHTML = `<span class="error-tag">行情数据读取失败</span>
      <div class="error-title">图表加载失败</div>
      <div class="error-detail">${escapeHtml(detail)}</div>
      <div class="error-hint">已自动尝试备用数据源。若仍失败，请检查代理 / VPN / 安全软件，或稍后重试。</div>
      <div class="error-actions"><button class="ghost" id="retry">重新加载</button></div>`;
    const retry = document.querySelector('#retry');
    if (retry) retry.addEventListener('click', () => loadChart());
  } finally {
    loading = false;
    $('#loading').classList.add('hidden');
  }
}

async function init() {
  const presetKlt = params.get('klt');
  if (presetKlt) {
    mode = 'klt';
    currentKlt = Number(presetKlt) || 101;
    Array.from($('#periods').children).forEach((x) => x.classList.toggle('active', Number(x.dataset.klt) === currentKlt));
  }
  try {
    const data = await send('getState');
    appState = data.state;
    document.body.dataset.theme = appState.settings.theme || 'dark';
    document.body.dataset.up = appState.settings.upColor || 'red';
    quote = data.quotes[secid] || null;
  } catch (e) { /* ignore */ }
  if (!quote) {
    try { quote = await send('quote', { secid }); } catch (e) { /* ignore */ }
  }
  setHeader();
  loadChart();

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg._broadcast) return;
    if (msg.type === 'quotes') {
      if (msg.quotes && msg.quotes[secid]) {
        quote = msg.quotes[secid];
        setHeader();
      }
    }
  });
}

$('#periods').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  Array.from($('#periods').children).forEach((x) => x.classList.toggle('active', x === b));
  if (b.dataset.mode === 'trend') { mode = 'trend'; }
  else { mode = 'klt'; currentKlt = Number(b.dataset.klt); }
  loadChart();
});

$('#mainInd').addEventListener('change', () => {
  mainInd = $('#mainInd').value;
  if (mode === 'klt') loadChart();
});
$('#subInd').addEventListener('change', () => {
  subInd = $('#subInd').value;
  if (mode === 'klt') loadChart();
});
$('#btnReload').addEventListener('click', () => loadChart());
$('#btnAlert').addEventListener('click', () => {
  const url = chrome.runtime.getURL(`popup.html?secid=${encodeURIComponent(secid)}&action=alert`);
  chrome.windows.create({ url, type: 'popup', width: 420, height: 640, left: 120, top: 80 }).catch(() => {});
});
$('#btnPos').addEventListener('click', () => {
  const url = chrome.runtime.getURL(`popup.html?secid=${encodeURIComponent(secid)}&action=position`);
  chrome.windows.create({ url, type: 'popup', width: 420, height: 640, left: 120, top: 80 }).catch(() => {});
});

init();
