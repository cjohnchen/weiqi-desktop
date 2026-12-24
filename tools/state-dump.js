/*
 * 读取本地存储里的棋谱/画像/设置摘要（只读），输出到 tools/state-dump.log。
 * electron tools/state-dump.js
 */
'use strict';
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const LOG = path.join(__dirname, 'state-dump.log');
fs.writeFileSync(LOG, '');
function L(msg) { fs.appendFileSync(LOG, msg + '\n'); }
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-sandbox');

setTimeout(() => { L('WATCHDOG'); app.exit(2); }, 30000);

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1000, height: 700, show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false, webSecurity: false
    }
  });
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  const out = await win.webContents.executeJavaScript(`(() => {
    const keys = Object.keys(localStorage);
    const safe = {};
    for (const k of keys) {
      const v = localStorage.getItem(k) || '';
      if (/key|pwd|token/i.test(k)) { safe[k] = v ? ('<set len=' + v.length + ' mask=' + v.slice(0,3) + '...' + v.slice(-2) + '>') : '<empty>'; }
      else safe[k] = v.length > 400 ? v.slice(0, 400) + '…(' + v.length + ')' : v;
    }
    let kifuInfo = null;
    try {
      const arr = JSON.parse(localStorage.getItem('wz_kifu_v1') || '[]');
      kifuInfo = arr.map(k => ({ name: k.name, size: k.size, komi: k.komi, moves: (k.moves || []).length, setup: (k.setup || []).length,
        firstMoves: (k.moves || []).slice(0, 6).map(m => ({ x: m.x, y: m.y, c: m.color, pass: !!m.pass })),
        lastMove: (k.moves || []).length ? (k.moves || [])[(k.moves || []).length - 1] : null, result: k.result, black: k.black, white: k.white,
        sgfHead: (k.sgf || '').slice(0, 120) }));
    } catch (e) { kifuInfo = 'ERR ' + e.message; }
    return { keys, safe, kifuInfo };
  })()`);
  L(JSON.stringify(out, null, 2));
  setTimeout(() => app.exit(0), 200);
}).catch((e) => { L('FATAL ' + ((e && e.stack) || e)); app.exit(1); });
