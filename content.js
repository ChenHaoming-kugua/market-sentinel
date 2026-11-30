'use strict';

/* 行情哨兵 · 本地版 — 网页浮窗（内容脚本） */

(() => {
  if (window.__sentinelFloatLoaded) return;
  window.__sentinelFloatLoaded = true;

  let host = null;
  let shadow = null;
  let panel = null;
  let appState = null;
  let quotes = {};
  let status = { open: false, text: '休市', detail: '' };
  let shown = false;
  let collapsed = false;
  let privacy = false;
  let drag = null;
  let resize = null;
  let saveTimer = null;
  let toastHost = null;
  let toastTimer = null;

  const $s = (sel) => (shadow ? shadow.querySelector(sel) : null);

  function send(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, ...payload }, (res) => {
          if (chrome.runtime.lastError || !res || !res.ok) return resolve(null);
          resolve(res.data);
        });
      } catch (e) { resolve(null); }
    });
  }

  function fmt(v, d = 2) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
    return Number(v).toFixed(d);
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

  function stockRows() {
    if (!appState) return [];
    return appState.stocks
      .filter((s) => !s.hidden)
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (a.order - b.order))
      .slice(0, (appState.settings.float.rows || 6));
  }

  function rowHtml(st, idx) {
    const q = quotes[st.secid] || {};
    const name = privacy ? '自选' + (idx + 1) : (q.name || st.name);
    const price = privacy ? '····' : fmt(q.price, q.price >= 1000 ? 2 : q.price < 10 ? 3 : 2);
    const pct = privacy ? '' : fmtPct(q.pct);
    return `
      <div class="frow" data-secid="${st.secid}">
        <span class="fname">${name}</span>
        <span class="fprice ${privacy ? '' : cclass(q.pct)}">${price}</span>
        <span class="fpct ${privacy ? '' : cclass(q.pct)}">${pct}</span>
      </div>`;
  }

  function css() {
    const theme = (appState && appState.settings.theme) || 'dark';
    const upColor = (appState && appState.settings.upColor) || 'red';
    const fs = (appState && appState.settings.float.fontSize) || 12;
    const bg = theme === 'light' ? '255,255,255' : '15,23,42';
    const fg = theme === 'light' ? '#0f172a' : '#e8edf7';
    const muted = theme === 'light' ? '#64748b' : '#8b98ad';
    const line = theme === 'light' ? 'rgba(15,23,42,.10)' : 'rgba(148,163,184,.16)';
    const up = upColor === 'green' ? '#22c55e' : '#ef4444';
    const down = upColor === 'green' ? '#ef4444' : '#22c55e';
    return `
      .panel {
        position: fixed; z-index: 2147483000;
        width: ${(appState && appState.settings.float.width) || 344}px;
        font: ${fs}px/1.35 -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
        color: ${fg};
        background: rgba(${bg}, ${(appState && appState.settings.float.opacity) || 0.94});
        border: 1px solid ${line};
        border-radius: 12px;
        box-shadow: 0 10px 32px rgba(0,0,0,.32);
        overflow: hidden;
        backdrop-filter: blur(8px);
        user-select: none;
      }
      .head {
        display: flex; align-items: center; gap: 6px;
        padding: 7px 8px 6px 10px; cursor: move;
        border-bottom: 1px solid ${line};
        background: rgba(${theme === 'light' ? '241,245,249' : '2,6,15'}, .28);
      }
      .dot { width: 6px; height: 6px; border-radius: 50%; background: #64748b; flex: none; }
      .dot.open { background: #22c55e; box-shadow: 0 0 0 2px rgba(34,197,94,.16); }
      .title { font-weight: 600; font-size: ${fs + 1}px; letter-spacing: .2px; }
      .sub { color: ${muted}; font-size: 10px; flex: 1; }
      .hbtn {
        appearance: none; border: 0; background: transparent; color: ${muted};
        width: 20px; height: 20px; border-radius: 5px; cursor: pointer; font-size: 12px;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .hbtn:hover { background: rgba(148,163,184,.16); color: ${fg}; }
      .rows { display: flex; flex-direction: column; }
      .frow {
        display: grid; grid-template-columns: 1fr 74px 58px;
        gap: 6px; align-items: center;
        padding: 3px 10px; cursor: pointer;
        border-bottom: 1px solid ${line};
      }
      .frow:last-child { border-bottom: 0; }
      .frow:hover { background: rgba(56,189,248,.08); }
      .fname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: ${fs}px; }
      .fprice { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; font-size: ${fs + 1}px; }
      .fpct { text-align: right; font-variant-numeric: tabular-nums; font-size: ${fs}px; }
      .up { color: ${up}; }
      .down { color: ${down}; }
      .flat { color: ${muted}; }
      .foot {
        display: flex; justify-content: space-between; align-items: center;
        padding: 3px 10px 5px; color: ${muted}; font-size: 9px;
        border-top: 1px solid ${line};
      }
      .foot span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .foot span:last-child { flex: none; margin-left: 8px; }
      .resize {
        position: absolute; right: 1px; bottom: 1px; width: 12px; height: 12px;
        cursor: nwse-resize; opacity: .55;
        background: linear-gradient(135deg, transparent 45%, ${muted} 45%, ${muted} 55%, transparent 55%);
      }
      .pill {
        position: fixed; z-index: 2147483000;
        display: flex; align-items: center; gap: 5px;
        padding: 4px 9px; border-radius: 999px;
        background: rgba(${bg}, .94); color: ${fg}; border: 1px solid ${line};
        font: 11px/1.2 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
        box-shadow: 0 6px 20px rgba(0,0,0,.28); cursor: pointer;
      }
      .pill b { color: ${up}; }
    `;
  }

  function makePanel() {
    if (host) host.remove();
    host = document.createElement('div');
    host.id = 'sentinel-float-host';
    host.style.cssText = 'all:initial; position:fixed; z-index:2147483000;';
    shadow = host.attachShadow({ mode: 'open' });
    document.documentElement.appendChild(host);
    render();

    // 阻止页面快捷键/点击被浮窗误触
    host.addEventListener('mousedown', (e) => e.stopPropagation());
    host.addEventListener('click', (e) => e.stopPropagation());
  }

  function render() {
    if (!host || !shadow) return;
    if (!shown) { host.style.display = 'none'; return; }
    host.style.display = 'block';
    if (collapsed) {
      shadow.innerHTML = `<style>${css()}</style><div class="pill" id="pill"><span class="dot ${status.open ? 'open' : ''}"></span>盯 <b>${stockRows().length}</b></div>`;
      const pill = $s('#pill');
      if (pill) pill.addEventListener('click', () => { collapsed = false; persist(); render(); });
      return;
    }
    const rows = stockRows();
    const nil = '<div class="frow"><span class="fname" style="grid-column:1/-1">还没有自选，点插件图标添加</span></div>';
    shadow.innerHTML = `
      <style>${css()}</style>
      <div class="panel" id="panel">
        <div class="head" id="head">
          <span class="dot ${status.open ? 'open' : ''}" id="dot"></span>
          <span class="title">行情哨兵</span>
          <span class="sub" id="sub">${status.text || ''}</span>
          <button class="hbtn" id="eye" title="隐私模式">👁</button>
          <button class="hbtn" id="min" title="收起">—</button>
          <button class="hbtn" id="close" title="关闭">✕</button>
        </div>
        <div class="rows" id="rows">${rows.length ? rows.map(rowHtml).join('') : nil}</div>
        <div class="foot"><span id="ft">等待行情</span><span>Ctrl+Shift+M</span></div>
        <div class="resize" id="resize"></div>
      </div>`;
    const p = $s('#panel');
    if (p) {
      const f = appState.settings.float;
      p.style.left = (f.x === null || f.x === undefined ? Math.max(12, window.innerWidth - (f.width || 344) - 16) : f.x) + 'px';
      p.style.top = (f.y === null || f.y === undefined ? 76 : f.y) + 'px';
    }
    const ts = appState.meta && appState.meta.lastPollTs;
    const ft = $s('#ft');
    if (ft) ft.textContent = ts ? '更新 ' + new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }) + ' · 本地' : '等待行情';
    bindPanel();
  }

  function bindPanel() {
    const p = $s('#panel');
    if (!p) return;
    $s('#close')?.addEventListener('click', () => { shown = false; render(); });
    $s('#min')?.addEventListener('click', () => { collapsed = true; persist(); render(); });
    $s('#eye')?.addEventListener('click', () => {
      privacy = !privacy;
      if (appState) appState.settings.float.privacy = privacy;
      persist();
      render();
    });
    $s('#rows')?.addEventListener('click', (e) => {
      const row = e.target.closest('.frow');
      if (!row || !row.dataset.secid) return;
      send('openChart', { secid: row.dataset.secid });
    });
    const head = $s('#head');
    if (head) head.addEventListener('mousedown', startDrag);
    const handle = $s('#resize');
    if (handle) handle.addEventListener('mousedown', startResize);
  }

  function panelPos() {
    const p = $s('#panel');
    if (!p) return { x: 0, y: 0 };
    return { x: parseFloat(p.style.left) || 0, y: parseFloat(p.style.top) || 0 };
  }

  function startDrag(e) {
    if (e.target.closest('.hbtn')) return;
    const p = $s('#panel');
    if (!p) return;
    const pos = panelPos();
    drag = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, w: p.offsetWidth, h: p.offsetHeight };
    e.preventDefault();
    window.addEventListener('mousemove', onDrag, true);
    window.addEventListener('mouseup', endDrag, true);
  }

  function onDrag(e) {
    if (!drag) return;
    const p = $s('#panel');
    if (!p) return;
    let x = e.clientX - drag.dx;
    let y = e.clientY - drag.dy;
    x = Math.min(Math.max(-drag.w + 60, x), window.innerWidth - 60);
    y = Math.min(Math.max(0, y), window.innerHeight - 40);
    p.style.left = x + 'px';
    p.style.top = y + 'px';
  }

  function endDrag() {
    if (!drag) return;
    drag = null;
    window.removeEventListener('mousemove', onDrag, true);
    window.removeEventListener('mouseup', endDrag, true);
    persistPos();
  }

  function startResize(e) {
    e.preventDefault();
    e.stopPropagation();
    const p = $s('#panel');
    if (!p) return;
    resize = { x: e.clientX, y: e.clientY, w: p.offsetWidth, rowH: 24 };
    window.addEventListener('mousemove', onResize, true);
    window.addEventListener('mouseup', endResize, true);
  }

  function onResize(e) {
    if (!resize) return;
    const p = $s('#panel');
    if (!p) return;
    const w = Math.min(560, Math.max(260, resize.w + (e.clientX - resize.x)));
    p.style.width = w + 'px';
    const rows = Math.min(12, Math.max(2, Math.round((p.offsetHeight) / 27)));
    appState.settings.float.width = w;
    appState.settings.float.rows = rows;
  }

  function endResize() {
    if (!resize) return;
    resize = null;
    window.removeEventListener('mousemove', onResize, true);
    window.removeEventListener('mouseup', endResize, true);
    persistPos();
    render();
  }

  function persistPos() {
    const p = $s('#panel');
    if (!p || !appState) return;
    appState.settings.float.x = parseFloat(p.style.left) || 0;
    appState.settings.float.y = parseFloat(p.style.top) || 0;
    persist();
  }

  function persist() {
    if (saveTimer) clearTimeout(saveTimer);
    const f = appState && appState.settings.float;
    if (!f) return;
    saveTimer = setTimeout(() => {
      send('saveSettings', { patch: { float: { x: f.x, y: f.y, width: f.width, rows: f.rows, fontSize: f.fontSize, privacy: f.privacy } } });
    }, 500);
  }

  function showWebToast(log) {
    if (!appState || appState.settings.webToast === false || !log) return;
    try {
      if (!toastHost || !toastHost.isConnected) {
        toastHost = document.createElement('div');
        toastHost.id = 'sentinel-toast-host';
        toastHost.style.cssText = 'all:initial;position:fixed;right:18px;bottom:20px;z-index:2147483001;';
        (document.body || document.documentElement).appendChild(toastHost);
        toastHost.attachShadow({ mode: 'open' });
      }
      const up = Number(log.pct) >= 0;
      const color = up ? '#ef4444' : '#22c55e';
      const sh = toastHost.shadowRoot;
      sh.innerHTML = `
        <style>
          .wrap{width:320px;max-width:calc(100vw - 40px);background:rgba(15,23,42,.96);color:#e8edf7;
            border:1px solid rgba(148,163,184,.2);border-left:3px solid ${color};border-radius:12px;
            padding:10px 12px;box-shadow:0 10px 30px rgba(0,0,0,.38);cursor:pointer;
            font:12px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;backdrop-filter:blur(8px);}
          .top{display:flex;justify-content:space-between;gap:8px;align-items:baseline;}
          .name{font-weight:700;font-size:13px;}
          .pct{font-weight:700;color:${color};}
          .txt{color:#aab7c9;margin-top:3px;}
          .tip{color:#64748b;font-size:10px;margin-top:5px;}
        </style>
        <div class="wrap">
          <div class="top"><span class="name">🔔 ${log.name || ''}</span><span class="pct">${Number(log.pct) >= 0 ? '+' : ''}${Number(log.pct).toFixed(2)}%</span></div>
          <div class="txt">${log.text || ''}</div>
          <div class="tip">行情哨兵 · 点击查看图表</div>
        </div>`;
      const wrap = sh.querySelector('.wrap');
      if (wrap) {
        wrap.addEventListener('click', (e) => { e.stopPropagation(); send('openChart', { secid: log.secid }); });
        wrap.addEventListener('mousedown', (e) => e.stopPropagation());
      }
      toastHost.style.display = 'block';
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (toastHost) { toastHost.remove(); toastHost = null; }
      }, 6000);
    } catch (e) { /* ignore */ }
  }

  async function load() {
    const data = await send('getState');
    if (!data) return;
    appState = data.state;
    quotes = data.quotes || {};
    status = data.status || status;
    if (appState.settings.float.enabled) {
      shown = true;
      collapsed = !!appState.settings.float.collapsed;
      privacy = !!appState.settings.float.privacy;
      if (!host) makePanel(); else render();
    } else {
      shown = false;
      if (host) host.remove();
      host = null;
    }
  }

  function toggle() {
    if (!appState) { load(); return; }
    if (!host) { shown = true; collapsed = false; makePanel(); return; }
    if (!shown) { shown = true; render(); return; }
    if (collapsed) { collapsed = false; render(); return; }
    shown = false; render();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'toggleFloat') { toggle(); return; }
    if (msg.type === 'quotes' && appState) {
      quotes = msg.quotes || quotes;
      status = msg.status || status;
      if (shown && !collapsed && !drag && !resize) render();
      return;
    }
    if (msg.type === 'settings' && appState) {
      appState.settings = msg.settings;
      if (appState.settings.float.enabled && !host) { shown = true; makePanel(); }
      else if (!appState.settings.float.enabled && host) { host.remove(); host = null; }
      else render();
      return;
    }
    if (msg.type === 'stateChanged') {
      load();
      return;
    }
    if (msg.type === 'alert' && msg.log) {
      if (!msg.log.silent) showWebToast(msg.log);
      // 浮窗里也闪一下提示
      const ft = $s('#ft');
      if (ft) ft.textContent = '🔔 ' + msg.log.name + ' ' + msg.log.text;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
      e.preventDefault();
      toggle();
    }
  }, true);

  window.addEventListener('resize', () => {
    if (!host || !appState) return;
    const p = $s('#panel');
    if (!p) return;
    const x = parseFloat(p.style.left) || 0;
    if (x + p.offsetWidth > window.innerWidth) p.style.left = Math.max(8, window.innerWidth - p.offsetWidth - 8) + 'px';
  });

  // 启动：稍等页面稳定
  setTimeout(load, 800);
})();
