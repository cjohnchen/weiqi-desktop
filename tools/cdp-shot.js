/*
 * CDP 截图：node tools/cdp-shot.js <port> <out.png>
 * 连接已开启 --remote-debugging-port 的页面并保存当前视口截图。
 */
'use strict';
const fs = require('fs');
const port = process.argv[2] || '9333';
const outFile = process.argv[3] || 'shot.png';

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
  if (!target) {
    console.log('NO_PAGE_TARGET');
    process.exit(1);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  const send = (method, params) =>
    new Promise((resolve) => {
      const myId = ++id;
      pending.set(myId, resolve);
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
  const res = await send('Page.captureScreenshot', { format: 'png' });
  if (res.result && res.result.data) {
    fs.writeFileSync(outFile, Buffer.from(res.result.data, 'base64'));
    console.log('saved', outFile);
  } else {
    console.log('ERR', JSON.stringify(res).slice(0, 300));
  }
  ws.close();
  process.exit(0);
}
main().catch((e) => {
  console.log('ERR', e && e.stack ? e.stack : e);
  process.exit(1);
});
