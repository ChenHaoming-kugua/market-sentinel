'use strict';

/* 离屏文档：1 秒心跳让后台在盘中保持轮询；负责播放提醒音。 */

let refreshSec = 5;
let audioCtx = null;

function beep(kind) {
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const isDown = kind === 'down';
    const freqs = isDown ? [880, 660, 440] : [660, 880, 1100];
    freqs.forEach((f, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, now + i * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.22, now + i * 0.13 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.13 + 0.12);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now + i * 0.13);
      osc.stop(now + i * 0.13 + 0.14);
    });
  } catch (e) {
    console.warn('beep failed', e);
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (msg.type === 'config') {
    refreshSec = Number(msg.refreshSec) || 5;
  }
  if (msg.type === 'beep') beep(msg.kind);
});

setInterval(() => {
  chrome.runtime.sendMessage({ type: 'tick' }).catch(() => {});
}, 1000);
