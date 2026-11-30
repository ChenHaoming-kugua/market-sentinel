'use strict';

/* 行情哨兵 · 本地版 — 设置页 */

const $ = (s) => document.querySelector(s);
let appState = null;
let saveTimer = null;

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

function toast(text, ms = 2200) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function applyTheme() {
  if (!appState) return;
  document.body.dataset.theme = appState.settings.theme || 'dark';
  document.body.dataset.up = appState.settings.upColor || 'red';
}

function fill() {
  const s = appState.settings;
  $('#refreshSec').value = String(s.refreshSec);
  $('#alertCooldownSec').value = String(s.alertCooldownSec);
  $('#theme').value = s.theme;
  $('#upColor').value = s.upColor;
  $('#notify').checked = !!s.notify;
  $('#sound').checked = !!s.sound;
  $('#webToast').checked = s.webToast !== false;
  $('#badge').checked = !!s.badge;
  $('#quietEnabled').checked = !!s.quietEnabled;
  $('#quietStart').value = s.quietStart || '23:00';
  $('#quietEnd').value = s.quietEnd || '07:00';

  const f = s.float;
  $('#floatEnabled').checked = !!f.enabled;
  $('#floatWidth').value = f.width;
  $('#floatRows').value = f.rows;
  $('#floatOpacity').value = f.opacity;
  $('#floatFontSize').value = f.fontSize;
  $('#floatPrivacy').checked = !!f.privacy;
  updateLabels();
  renderGroups();
  applyTheme();
}

function updateLabels() {
  $('#widthVal').textContent = $('#floatWidth').value + 'px';
  $('#rowsVal').textContent = $('#floatRows').value + ' 行';
  $('#opacityVal').textContent = Math.round(Number($('#floatOpacity').value) * 100) + '%';
  $('#fontVal').textContent = $('#floatFontSize').value + 'px';
}

function queueSave(patch) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      const { settings } = await send('saveSettings', { patch });
      appState.settings = settings;
      applyTheme();
    } catch (e) { toast(e.message); }
  }, 350);
}

function settingsPatch() {
  return {
    refreshSec: Number($('#refreshSec').value),
    alertCooldownSec: Number($('#alertCooldownSec').value),
    theme: $('#theme').value,
    upColor: $('#upColor').value,
    notify: $('#notify').checked,
    sound: $('#sound').checked,
    webToast: $('#webToast').checked,
    badge: $('#badge').checked,
    quietEnabled: $('#quietEnabled').checked,
    quietStart: $('#quietStart').value,
    quietEnd: $('#quietEnd').value
  };
}

function floatPatch() {
  return {
    float: {
      enabled: $('#floatEnabled').checked,
      width: Number($('#floatWidth').value),
      rows: Number($('#floatRows').value),
      opacity: Number($('#floatOpacity').value),
      fontSize: Number($('#floatFontSize').value),
      privacy: $('#floatPrivacy').checked
    }
  };
}

function renderGroups() {
  const box = $('#groupList');
  const groups = appState.groups.slice().sort((a, b) => a.order - b.order);
  box.innerHTML = groups.map((g) => `
    <div class="group-line" data-gid="${g.id}">
      <div>${g.name}<small>${appState.stocks.filter((s) => s.groupId === g.id).length} 只</small></div>
      <div class="ops">
        <button class="ghost" data-rename="${g.id}">重命名</button>
        <button class="ghost danger" data-del="${g.id}">删除</button>
      </div>
    </div>`).join('');
}

async function refresh() {
  const data = await send('getState');
  appState = data.state;
  fill();
}

function bind() {
  ['refreshSec', 'alertCooldownSec', 'theme', 'upColor'].forEach((id) => {
    $('#' + id).addEventListener('change', () => {
      queueSave(settingsPatch());
      if (id === 'theme' || id === 'upColor') { appState.settings.theme = $('#theme').value; appState.settings.upColor = $('#upColor').value; applyTheme(); }
      toast('已保存');
    });
  });
  ['notify', 'sound', 'webToast', 'badge', 'quietEnabled'].forEach((id) => {
    $('#' + id).addEventListener('change', () => { queueSave(settingsPatch()); toast('已保存'); });
  });
  ['quietStart', 'quietEnd'].forEach((id) => {
    $('#' + id).addEventListener('change', () => { queueSave(settingsPatch()); toast('已保存'); });
  });

  ['floatEnabled', 'floatPrivacy'].forEach((id) => {
    $('#' + id).addEventListener('change', () => { queueSave(floatPatch()); toast('已保存'); });
  });
  ['floatWidth', 'floatRows', 'floatOpacity', 'floatFontSize'].forEach((id) => {
    $('#' + id).addEventListener('input', () => { updateLabels(); queueSave(floatPatch()); });
  });

  $('#resetFloat').addEventListener('click', async () => {
    if (!confirm('重置浮窗的位置、尺寸、透明度？')) return;
    await send('resetFloat');
    await refresh();
    toast('已重置');
  });

  $('#addGroup').addEventListener('click', async () => {
    const name = $('#newGroupName').value.trim();
    if (!name) return toast('请输入分组名');
    try {
      await send('addGroup', { name });
      $('#newGroupName').value = '';
      await refresh();
      toast('已创建');
    } catch (e) { toast(e.message); }
  });

  $('#groupList').addEventListener('click', async (e) => {
    const rename = e.target.closest('[data-rename]');
    const del = e.target.closest('[data-del]');
    if (rename) {
      const g = appState.groups.find((x) => x.id === rename.dataset.rename);
      if (!g) return;
      const name = prompt('重命名分组', g.name);
      if (!name || !name.trim()) return;
      await send('renameGroup', { id: g.id, name });
      await refresh();
      toast('已重命名');
    }
    if (del) {
      const g = appState.groups.find((x) => x.id === del.dataset.del);
      if (!g) return;
      if (!confirm(`删除分组「${g.name}」？其中的股票会移到第一个分组。`)) return;
      try {
        await send('deleteGroup', { id: g.id });
        await refresh();
        toast('已删除');
      } catch (err) { toast(err.message); }
    }
  });

  $('#exportBtn').addEventListener('click', async () => {
    try {
      const data = await send('getState');
      const payload = { app: 'market-sentinel-local', version: 1, exportedAt: new Date().toISOString(), state: data.state };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '行情哨兵-本地备份-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      toast('已导出备份');
    } catch (e) { toast(e.message); }
  });

  $('#importBtn').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const state = parsed.state || parsed;
      if (!state || !Array.isArray(state.stocks) || !Array.isArray(state.groups)) throw new Error('不是有效的备份文件');
      if (!confirm(`导入备份？将覆盖当前 ${appState.stocks.length} 只自选、${appState.alerts.length} 条提醒。建议先导出当前数据。`)) return;
      await send('importData', { data: state });
      await refresh();
      toast('已导入备份');
    } catch (err) {
      toast('导入失败：' + err.message, 3000);
    } finally {
      e.target.value = '';
    }
  });

  $('#clearLogsBtn').addEventListener('click', async () => {
    if (!confirm('清空所有提醒记录？自选和提醒规则不受影响。')) return;
    await send('clearLogs');
    await refresh();
    toast('已清空提醒记录');
  });
}

(async () => {
  try {
    await refresh();
    bind();
    if (new URLSearchParams(location.search).get('welcome') === '1') {
      $('#welcome').classList.remove('hidden');
    }
  } catch (e) {
    toast('读取设置失败：' + e.message, 4000);
  }
})();
