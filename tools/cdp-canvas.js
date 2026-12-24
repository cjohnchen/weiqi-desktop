/*
 * CDP 导出主棋盘 canvas：node tools/cdp-canvas.js <port> <out.png> [exprFile]
 * exprFile 可选：先在页面里执行它（返回 Promise 的表达式），再导出 #board 的像素。
 */
'use strict';
const fs = require('fs');
const port = process.argv[2] || '9333';
const outFile = process.argv[3] || 'canvas.png';
const exprFile = process.argv[4];
const expr = exprFile ? fs.readFileSync(exprFile, 'utf8') : null;

async function main() {
  let list = [];
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      list = await r.json();
      if (list.some((t) => t.type === 'page' && /index\.html/.test(t.url))) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  const target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url)) || list.find((t) => t.type === 'page');
  if (!target) { console.log('NO_PAGE_TARGET'); process.exit(1); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params) => new Promise((resolve) => {
    const myId = ++id; pending.set(myId, resolve);
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 120000 });
    const r = res.result || {};
    if (r.exceptionDetails) throw new Error('EXCEPTION ' + JSON.stringify(r.exceptionDetails).slice(0, 800));
    return r.result ? r.result.value : undefined;
  };
  if (process.env.CDP_RELOAD === '1') {
    await send('Page.enable', {});
    await send('Page.reload', { ignoreCache: true });
    await new Promise((r) => setTimeout(r, 3500));
  }
  if (expr) {
    const v = await evalJs(expr);
    console.log('expr ->', typeof v === 'string' ? v.slice(0, 200) : JSON.stringify(v));
  }
  const dataUrl = await evalJs(`document.getElementById('board').toDataURL('image/png')`);
  const b64 = String(dataUrl).split(',')[1];
  fs.writeFileSync(outFile, Buffer.from(b64, 'base64'));
  console.log('saved', outFile);
  ws.close();
  process.exit(0);
}
main().catch((e) => { console.log('ERR', e && e.stack ? e.stack : e); process.exit(1); });
