/*
 * 野狐抓谱链路检查：electron tools/fox-check.js [昵称]
 * 用与正式程序相同的 preload / http:get 代理 / renderer Fox 模块跑一遍抓谱，把结果写入 tools/fox-check.log。
 */
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const NICK = process.argv[2] || '柯洁';
const LOG = path.join(__dirname, 'fox-check.log');
fs.writeFileSync(LOG, '');
function L(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(LOG, line);
  process.stdout.write(line);
}
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-sandbox');

function registerHttpProxy() {
  ipcMain.handle('http:get', async (event, url) => {
    const t0 = Date.now();
    try {
      const u = String(url || '');
      L('proxy <- ' + u.slice(0, 110));
      if (!/^https:\/\/([a-z0-9-]+\.)?foxwq\.com\//i.test(u)) {
        L('proxy blocked by allowlist');
        return { ok: false, error: '只允许访问野狐公开接口' };
      }
      const resp = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 WeiqiAssistant/2.0' } });
      const body = await resp.text();
      L(`proxy -> ${resp.status} ${Date.now() - t0}ms ${body.length}B`);
      return { ok: resp.ok, status: resp.status, body };
    } catch (e) {
      L(`proxy ERR ${Date.now() - t0}ms ${String(e && e.message)} cause=${e && e.cause && (e.cause.code || e.cause.message)}`);
      return { ok: false, error: String((e && e.message) || e), body: JSON.stringify({ result: -1, resultstr: '网络请求失败：' + ((e && e.message) || e) }) };
    }
  });
}

setTimeout(() => {
  L('WATCHDOG timeout, exiting');
  app.exit(2);
}, 40000);

app.whenReady().then(async () => {
  L('app ready');
  registerHttpProxy();
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: false,
      backgroundThrottling: false
    }
  });
  win.webContents.on('console-message', (...args) => {
    const msg = args.length > 1 && typeof args[1] === 'object' ? args[1].message : args[2];
    L('renderer console: ' + String(msg).slice(0, 300));
  });
  L('loading index.html');
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  L('index.html loaded');
  const out = await win.webContents.executeJavaScript(`(async () => {
    const t0 = Date.now();
    const W = { hasDesktop: !!window.WeiqiDesktop, hasWzHttp: !!(window.WzHttp && window.WzHttp.get), hasFox: !!window.Fox };
    if (!window.Fox) return { ok: false, err: 'no Fox', W };
    try {
      const d = await Fox.fetchGames(${JSON.stringify(NICK)}, 20);
      let sgfOk = null, sgfErr = null, sgfLen = 0;
      let sgfImport = null;
      if (d.games.length) {
        try {
          const s = await Fox.fetchSgf(d.games[0].chessid); sgfLen = s.length; sgfOk = s.slice(0, 60);
          try {
            const g = SGF.parse(s);
            sgfImport = { size: g.size, komi: g.komi, moves: (g.moves || []).length, setup: (g.setup || []).length };
          } catch (pe) { sgfImport = { parseErr: pe.message }; }
        }
        catch (e) { sgfErr = e.message; }
      }
      return { ok: true, ms: Date.now() - t0, uid: d.uid, name: d.username, count: d.games.length, first: d.games[0] || null, sgfLen, sgfOk, sgfErr, sgfImport, W };
    } catch (e) { return { ok: false, ms: Date.now() - t0, err: e && e.message ? e.message : String(e), W }; }
  })()`);
  L('FOX_CHECK ' + JSON.stringify(out));
  setTimeout(() => app.exit(0), 300);
}).catch((e) => {
  L('FATAL ' + String((e && e.stack) || e));
  app.exit(1);
});
