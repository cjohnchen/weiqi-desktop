/*
 * CDP 小工具：向已开启 --remote-debugging-port 的围棋助手页面发一条表达式并打印结果。
 * node tools/cdp-eval.js <port> <file-with-js-expression>
 * 表达式应为返回 Promise 的 IIFE 或任意表达式；以 awaitPromise 方式求值。
 */
'use strict';
const fs = require('fs');
const port = process.argv[2] || '9333';
const exprFile = process.argv[3];
const expr = fs.readFileSync(exprFile, 'utf8');

async function main() {
  let list = [];
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      list = await r.json();
      if (list.some((t) => t.type === 'page' && /index\.html/.test(t.url))) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 500));
  }
  const target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url)) || list.find((t) => t.type === 'page');
  if (!target) {
    console.log('NO_PAGE_TARGET', JSON.stringify(list.map((t) => ({ type: t.type, url: t.url }))));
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
  const res = await send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    timeout: 600000
  });
  const r = res.result || {};
  if (r.exceptionDetails) {
    console.log('EXCEPTION', JSON.stringify(r.exceptionDetails).slice(0, 1500));
  } else {
    console.log(typeof r.result.value === 'string' ? r.result.value : JSON.stringify(r.result.value, null, 2));
  }
  ws.close();
  process.exit(0);
}
main().catch((e) => {
  console.log('ERR', e && e.stack ? e.stack : e);
  process.exit(1);
});
