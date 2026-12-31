'use strict';

const { contextBridge, ipcRenderer, webFrame } = require('electron');

const statusListeners = new Set();
const streamListeners = new Set();
const streamDoneListeners = new Set();
const llmDeltaListeners = new Set();

ipcRenderer.on('engine:status', (event, status) => {
  for (const cb of statusListeners) {
    try {
      cb(status);
    } catch (e) {}
  }
});
ipcRenderer.on('engine:stream-update', (event, payload) => {
  for (const cb of streamListeners) {
    try {
      cb(payload);
    } catch (e) {}
  }
});
ipcRenderer.on('engine:stream-done', (event, payload) => {
  for (const cb of streamDoneListeners) {
    try {
      cb(payload);
    } catch (e) {}
  }
});
ipcRenderer.on('llm:delta', (event, payload) => {
  for (const cb of llmDeltaListeners) {
    try {
      cb(payload);
    } catch (e) {}
  }
});

const subscribe = (set) => (cb) => {
  set.add(cb);
  return () => set.delete(cb);
};

contextBridge.exposeInMainWorld('WeiqiDesktop', {
  isDesktop: true,
  info: () => ipcRenderer.invoke('app:info'),
  engine: {
    status: () => ipcRenderer.invoke('engine:status'),
    start: () => ipcRenderer.invoke('engine:start'),
    restart: () => ipcRenderer.invoke('engine:restart'),
    stop: () => ipcRenderer.invoke('engine:stop'),
    diagnose: () => ipcRenderer.invoke('engine:diagnose'),
    analyze: (ctx) => ipcRenderer.invoke('engine:analyze', ctx),
    cancelAnalyze: () => ipcRenderer.invoke('engine:cancel-analysis'),
    streamStart: (args) => ipcRenderer.invoke('engine:stream-start', args),
    streamCancel: (args) => ipcRenderer.invoke('engine:stream-cancel', args),
    onStatus: subscribe(statusListeners),
    onStreamUpdate: subscribe(streamListeners),
    onStreamDone: subscribe(streamDoneListeners)
  },
  // 弈客直播（主进程带签名头请求，绕开浏览器 CORS/自定义头限制）
  yikeList: () => ipcRenderer.invoke('yike:list'),
  yikeGet: (url) => ipcRenderer.invoke('yike:get', url),
  httpGet: (url) => ipcRenderer.invoke('http:get', url),
  readResource: (rel) => ipcRenderer.invoke('fs:readResource', rel),
  llm: {
    chat: (args) => ipcRenderer.invoke('llm:chat', args),
    abort: (reqId) => ipcRenderer.invoke('llm:abort', reqId),
    onDelta: subscribe(llmDeltaListeners)
  }
});

// 野狐抓谱的原生桥（与原 Android 壳同形：WzHttp.get(url, cb) 回调文本）
// 2026-12-21 修复「野狐抓谱抓不到」：页面按原 Android 壳的约定传的是回调函数名的字符串
// （window['__wzcb...'] = fn; WzHttp.get(url, '__wzcb...')），旧实现直接 cb(text) 调用字符串，
// 抛 TypeError 又被 catch 吞掉，Promise 永远不 resolve，界面一直停在「正在查询…」。
// 现在同时支持两种形式：函数值直接调；字符串名用 webFrame.executeJavaScript 回主页面的 window[name]。
function deliverFoxCallback(cb, text) {
  if (typeof cb === 'function') {
    try {
      cb(text);
    } catch (e) {}
    return;
  }
  if (typeof cb === 'string' && /^[A-Za-z_$][\w$]*$/.test(cb)) {
    const js = `(function(){try{var f=window[${JSON.stringify(cb)}];if(typeof f==='function'){f(${JSON.stringify(text)});}}catch(e){}})()`;
    try {
      const p = webFrame.executeJavaScript(js);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }
}

contextBridge.exposeInMainWorld('WzHttp', {
  get: (url, cb) => {
    ipcRenderer
      .invoke('http:get', url)
      .then((res) => {
        const text =
          res && res.ok
            ? res.body
            : (res && res.body && res.body.indexOf('result') >= 0
                ? res.body
                : JSON.stringify({ result: -1, resultstr: (res && res.error) || '网络请求失败' }));
        deliverFoxCallback(cb, text);
      })
      .catch((e) => {
        deliverFoxCallback(cb, JSON.stringify({ result: -1, resultstr: '网络请求失败：' + ((e && e.message) || e) }));
      });
  },
  // 表单 POST（图片识谱上传用）：(url, body, cb) → cb(响应文本)
  post: (url, body, cb) => {
    ipcRenderer
      .invoke('http:post', url, body)
      .then((res) => {
        const text = res && res.ok
          ? res.body
          : JSON.stringify({ __error: (res && res.error) || ('HTTP ' + ((res && res.status) || '?')) });
        deliverFoxCallback(cb, text);
      })
      .catch((e) => {
        deliverFoxCallback(cb, JSON.stringify({ __error: '网络请求失败：' + ((e && e.message) || e) }));
      });
  }
});
