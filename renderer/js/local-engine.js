/*
 * 本地 KataGo 引擎适配 —— 围棋助手 Windows 版
 * 通过 preload 暴露的 window.WeiqiDesktop.engine 与主进程里的 KataGo analysis 进程通信，
 * 对外提供与 window.Zhizi.analyze / stream 同形的接口，让现有页面无需改动即可切换算力来源。
 * 对外 window.LocalEngine：
 *   available(), getStatus(), refreshStatus(), ensureStarted(), restart(), diagnose()
 *   analyze(ctx) -> Promise<{ok, candidates, error?}>
 *   stream(ctx, onUpdate) -> { promise, cancel }
 *   onStatus(cb), onLog(cb)
 */
(function () {
  'use strict';

  var api = window.WeiqiDesktop && window.WeiqiDesktop.engine;
  var seq = 0;
  var state = { status: 'stopped', detail: '未启动', engine: 'KataGo v1.18.2 · OpenCL', model: '', logTail: [] };
  var statusListeners = [];
  var streamSubs = {};

  function emitStatus() {
    statusListeners.forEach(function (cb) {
      try { cb(state); } catch (e) {}
    });
  }
  if (api && api.onStatus) {
    api.onStatus(function (st) {
      if (!st) return;
      state = st;
      emitStatus();
    });
    api.onStreamUpdate(function (ev) {
      if (!ev) return;
      var sub = streamSubs[ev.streamId];
      if (sub && !sub.cancelled && typeof sub.onUpdate === 'function') {
        try { sub.onUpdate(ev.res); } catch (e) {}
      }
    });
    api.onStreamDone(function (ev) {
      if (!ev) return;
      var sub = streamSubs[ev.streamId];
      if (!sub) return;
      delete streamSubs[ev.streamId];
      if (!sub.cancelled) {
        var res = ev.res || { ok: false, candidates: [], error: '本地引擎会话结束' };
        sub.resolve(res);
      }
    });
  }

  function available() { return !!api; }

  function getStatus() { return state; }

  function refreshStatus() {
    if (!api) return Promise.resolve(state);
    return api.status().then(function (st) {
      if (st) { state = st; emitStatus(); }
      return state;
    }).catch(function () { return state; });
  }

  function ensureStarted() {
    if (!api) return Promise.resolve(state);
    return api.start().then(function (st) {
      if (st) { state = st; emitStatus(); }
      return state;
    });
  }

  function restart() {
    if (!api) return Promise.resolve(state);
    return api.restart().then(function (st) {
      if (st) { state = st; emitStatus(); }
      return state;
    });
  }

  function diagnose() {
    if (!api) return Promise.resolve({ status: 'missing', detail: '非桌面环境' });
    return api.diagnose();
  }

  function normalizeCtx(ctx) {
    return {
      size: ctx.size || 19,
      komi: ctx.komi != null ? ctx.komi : 7.5,
      rules: ctx.rules || 'Chinese',
      moves: (ctx.moves || []).map(function (m) { return { x: m.x, y: m.y, color: m.color }; }),
      initialStones: (ctx.initialStones || []).filter(function (st) { return st && st.x >= 0 && st.y >= 0; })
        .map(function (st) { return { x: st.x, y: st.y, color: st.color }; }),
      color: ctx.color === 2 ? 2 : 1,
      maxVisits: ctx.maxVisits || 500,
      waitMs: ctx.waitMs || 60000
    };
  }

  function analyze(ctx) {
    if (!api) return Promise.resolve({ ok: false, candidates: [], error: '本地引擎不可用（请使用桌面版）' });
    var payload = normalizeCtx(ctx);
    return api.analyze(payload).then(function (res) {
      return res || { ok: false, candidates: [], error: '本地引擎无响应' };
    }).catch(function (e) {
      return { ok: false, candidates: [], error: '本地引擎失败：' + ((e && e.message) || e) };
    });
  }

  function cancelAnalyze() {
    if (!api || !api.cancelAnalyze) return Promise.resolve(false);
    return api.cancelAnalyze().catch(function () { return false; });
  }

  function stream(ctx, onUpdate) {
    var streamId = 'ls' + (++seq);
    var sub = {
      cancelled: false,
      onUpdate: onUpdate,
      resolve: null
    };
    var ctl = { cancelled: false };
    ctl.promise = new Promise(function (resolve) { sub.resolve = resolve; ctl._resolve = resolve; });
    if (!api) {
      sub.resolve({ ok: false, candidates: [], error: '本地引擎不可用（请使用桌面版）' });
      return ctl;
    }
    streamSubs[streamId] = sub;
    var payload = normalizeCtx(ctx);
    payload.streamId = streamId;
    api.streamStart(payload).then(function (r) {
      if (!r || !r.ok) {
        delete streamSubs[streamId];
        ctl._resolve({ ok: false, candidates: [], error: (r && r.error) || '本地引擎启动失败' });
      }
    }).catch(function (e) {
      delete streamSubs[streamId];
      ctl._resolve({ ok: false, candidates: [], error: '本地引擎失败：' + ((e && e.message) || e) });
    });
    ctl.cancel = function () {
      if (ctl.cancelled) return;
      ctl.cancelled = true;
      sub.cancelled = true;
      api.streamCancel({ clientId: streamId }).then(function (res) {
        delete streamSubs[streamId];
        var out = res || { ok: true, candidates: [], cancelled: true };
        out.cancelled = true;
        ctl._resolve(out);
      }).catch(function () {
        delete streamSubs[streamId];
        ctl._resolve({ ok: true, candidates: [], cancelled: true });
      });
    };
    return ctl;
  }

  window.LocalEngine = {
    available: available,
    getStatus: getStatus,
    refreshStatus: refreshStatus,
    ensureStarted: ensureStarted,
    restart: restart,
    diagnose: diagnose,
    analyze: analyze,
    cancelAnalyze: cancelAnalyze,
    stream: stream,
    onStatus: function (cb) { statusListeners.push(cb); }
  };
})();
