/*
 * 围棋助手 Windows 版 —— Electron 主进程
 * 负责：窗口、便携数据目录、本地 KataGo analysis 引擎、野狐 HTTP 代理、OpenAI 兼容 LLM 调用。
 */
'use strict';

const { app, BrowserWindow, Menu, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const llmRequest = require('./lib/llm-request');

const ROOT = __dirname;
const RES = path.join(ROOT, 'resources');
const RENDERER = path.join(ROOT, 'renderer');
const SMOKE = process.argv.includes('--smoke');
const SHOT = process.argv.includes('--shot');
// 界面全部是 2D Canvas / DOM，不需要 GPU 合成；关闭硬件加速可避免部分 Windows 显卡驱动下 GPU 进程崩溃。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
// 2026-12-21 修复「双击主程序闪退」：即使关闭硬件加速，Chromium 仍会拉起 GPU 进程做软件合成；
// 在部分 Windows 环境（受限令牌/远程会话/虚拟机）里 GPU 进程沙箱初始化失败（exit_code=5），
// 连续崩溃后主进程触发 FATAL: GPU process isn't usable 直接退出。关闭 GPU 进程沙箱即可正常启动，
// 渲染进程沙箱保持不变。
app.commandLine.appendSwitch('disable-gpu-sandbox');

// ---------- 便携数据目录 ----------
// 打包版若可执行文件旁有 .weiqi-portable，就把配置/棋谱/引擎缓存都留在 exe 旁的 user-data；
// 开发时用 dev-user-data；否则用系统默认的 userData。
function resolveUserDataDir() {
  if (!app.isPackaged) return path.join(ROOT, 'dev-user-data');
  const exeDir = path.dirname(process.execPath);
  if (fs.existsSync(path.join(exeDir, '.weiqi-portable'))) return path.join(exeDir, 'user-data');
  return app.getPath('userData');
}
const USER_DATA = resolveUserDataDir();
fs.mkdirSync(USER_DATA, { recursive: true });
app.setPath('userData', USER_DATA);

const LOG_DIR = path.join(USER_DATA, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, 'app.log');
function log(level, message) {
  try {
    const line = `${new Date().toISOString()} ${level} [main] ${message}\n`;
    fs.appendFileSync(LOG_FILE, line);
    if (SMOKE) process.stdout.write(line);
  } catch (e) {
    /* ignore logging failures */
  }
}

// ---------- 本地 KataGo analysis 引擎 ----------
const LETTERS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';
function gtpOf(x, y, size) {
  if (x < 0 || y < 0) return 'pass';
  return LETTERS[x] + (size - y);
}
function parseGtp(s, size) {
  s = String(s || '').trim().toUpperCase();
  if (!s || s === 'PASS' || s === 'TT') return { x: -1, y: -1 };
  const x = LETTERS.indexOf(s.charAt(0));
  const row = parseInt(s.slice(1), 10);
  if (x < 0 || !isFinite(row)) return { x: -1, y: -1 };
  return { x, y: size - row };
}

/**
 * KataGo Transformer 权重的胜率头在 50% 附近偏陡（实测约 16%/目），直接拿来算掉胜率会把正常棋都标成问题手。
 * 目差是可靠的，本地适配层统一用目差按标准逻辑斯蒂曲线换算胜率；云端智子云返回的胜率不需要换算。
 */
const WINRATE_SCALE = 4.5;
function calibrateWinrate(scoreLead, fallback) {
  if (scoreLead == null || !isFinite(scoreLead)) return fallback;
  return 1 / (1 + Math.exp(-scoreLead / WINRATE_SCALE));
}

class LocalKataGo {
  constructor() {
    this.exe = path.join(RES, 'katago', 'katago.exe');
    this.config = path.join(RES, 'katago', 'analysis.cfg');
    this.model = path.join(RES, 'weights', 'b10c512h8nbt3tflrs-fson-silu-rsnh.bin.gz');
    this.homeDir = path.join(USER_DATA, 'katago-home');
    this.logDir = path.join(USER_DATA, 'katago-logs');
    this.status = 'stopped'; // stopped | starting | ready | error | missing
    this.detail = '未启动';
    this.proc = null;
    this.readyWaiters = [];
    this.stdoutBuf = '';
    this.logTail = [];
    this.lastOutputAt = 0;
    this.queries = new Map();
    this.current = null;
    this.queue = [];
    this.seq = 0;
    this.watchdog = null;
    this.statusListeners = new Set();
    this.ready = false;
  }

  setStatus(status, detail) {
    this.status = status;
    this.detail = detail || '';
    log('INFO', `engine status=${status} ${detail || ''}`);
    for (const key of ['engine:status', 'engine:stream-ended']) {
      if (key === 'engine:status') {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send('engine:status', this.getStatus());
        }
      }
    }
  }

  getStatus() {
    return {
      status: this.status,
      detail: this.detail,
      engine: 'KataGo v1.18.2 · OpenCL · Transformer 10B',
      model: path.basename(this.model),
      threads: '1 × 8',
      logTail: this.logTail.slice(-6)
    };
  }

  diagnose() {
    return Object.assign(this.getStatus(), {
      exe: this.exe,
      exeExists: fs.existsSync(this.exe),
      modelExists: fs.existsSync(this.model),
      configExists: fs.existsSync(this.config),
      homeDir: this.homeDir,
      userData: USER_DATA,
      logTail: this.logTail.slice(-60)
    });
  }

  seedTuningCache() {
    try {
      const seedDir = path.join(RES, 'katago-home-seed', 'opencltuning');
      const destDir = path.join(this.homeDir, 'opencltuning');
      if (!fs.existsSync(seedDir)) return;
      fs.mkdirSync(destDir, { recursive: true });
      for (const name of fs.readdirSync(seedDir)) {
        const dest = path.join(destDir, name);
        if (!fs.existsSync(dest)) fs.copyFileSync(path.join(seedDir, name), dest);
      }
    } catch (e) {
      log('WARN', 'seed tuning cache failed: ' + e.message);
    }
  }

  ensureStarted() {
    if (this.status === 'ready' && this.proc && !this.proc.killed) return Promise.resolve(this.getStatus());
    if (this.status === 'starting' && this.proc) {
      return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
    }
    return this.start();
  }

  start() {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch (e) {}
      this.proc = null;
    }
    this.status = 'stopped';
    // 2026-12-24 修复「热力图复盘点停止不停止」：以前 start() 直接清空队列/查询表却不 resolve，
    // 引擎尚未启动时提交的分析任务 Promise 会永远挂着（复盘卡在第一步，停止按钮也无效）。
    const droppedQueue = this.queue.splice(0);
    for (const t of droppedQueue) {
      try { if (typeof t.resolve === 'function') t.resolve({ ok: false, candidates: [], error: '本地引擎重启，任务已取消' }); } catch (e) {}
    }
    for (const entry of Array.from(this.queries.values())) {
      entry.done = true;
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.resolve({ ok: false, candidates: [], error: '本地引擎重启，任务已取消' }); } catch (e) {}
    }
    this.queries.clear();
    this.current = null;
    for (const name of ['exe', 'model', 'config']) {
      if (!fs.existsSync(this[name])) {
        const missing = name === 'exe' ? 'katago.exe' : path.basename(this[name]);
        this.setStatus('missing', `缺少 ${missing}（${path.dirname(this[name])}）`);
        return Promise.resolve(this.getStatus());
      }
    }
    this.seedTuningCache();
    fs.mkdirSync(this.homeDir, { recursive: true });
    fs.mkdirSync(this.logDir, { recursive: true });

    const override = [
      `homeDataDir=${this.homeDir}`,
      `logDir=${this.logDir}`,
      'reportAnalysisWinratesAs=SIDETOMOVE',
      'numAnalysisThreads=1',
      'numSearchThreadsPerAnalysisThread=8',
      'nnMaxBatchSize=8',
      'nnCacheSizePowerOfTwo=20'
    ].join(',');

    let proc;
    try {
      proc = spawn(
        this.exe,
        ['analysis', '-model', this.model, '-config', this.config, '-override-config', override],
        { cwd: this.homeDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      );
    } catch (e) {
      this.setStatus('error', '启动失败：' + e.message);
      this.rejectReady(new Error(e.message));
      return Promise.resolve(this.getStatus());
    }
    this.proc = proc;
    this.ready = false;
    this.stdoutBuf = '';
    this.lastOutputAt = Date.now();
    this.setStatus('starting', '正在加载模型（首次启动需要为 OpenCL 内核调优，可能数分钟）');

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => this.onStdout(chunk));
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => this.onStderr(chunk));
    proc.on('error', (err) => {
      if (this.proc !== proc) return; // 已切到新进程，旧进程的事件不再影响状态
      this.failAll('本地引擎进程错误：' + err.message);
      this.ready = false;
      this.proc = null;
      this.setStatus('error', '本地引擎进程错误：' + err.message);
    });
    proc.on('exit', (code, signal) => {
      // 2026-12-21 修复「重启引擎后状态被旧进程退出事件覆盖」：
      // stop()/restart() 会立刻换上新进程，旧进程稍后退出时 this.proc 已不是它，直接忽略。
      if (this.proc !== proc) return;
      const wasReady = this.ready;
      this.ready = false;
      this.proc = null;
      this.rejectReady(new Error('本地引擎已退出（code ' + code + '）'));
      this.failAll('本地引擎已退出（code ' + code + '）');
      if (this.status !== 'stopped' && this.status !== 'error') {
        this.setStatus(
          wasReady ? 'error' : 'error',
          '本地引擎已退出（code ' + code + (signal ? ', ' + signal : '') + '）'
        );
      }
    });

    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.status === 'starting' && Date.now() - this.lastOutputAt > 180000) {
        log('ERROR', 'engine silent for 180s while starting, killing');
        try {
          proc.kill();
        } catch (e) {}
        this.setStatus('error', '本地引擎 180 秒无输出，已停止（请查看引擎日志）');
      }
    }, 15000);
    if (this.watchdog.unref) this.watchdog.unref();

    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
  }

  rejectReady(err) {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const w of waiters) {
      try {
        w.reject(err);
      } catch (e) {}
    }
  }

  resolveReady() {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const w of waiters) {
      try {
        w.resolve(this.getStatus());
      } catch (e) {}
    }
  }

  onStderr(chunk) {
    this.lastOutputAt = Date.now();
    for (const raw of String(chunk).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      this.logTail.push(line.slice(0, 400));
      if (this.logTail.length > 200) this.logTail.splice(0, this.logTail.length - 200);
      if (!this.ready && /Started, ready to begin/i.test(line)) {
        this.ready = true;
        this.setStatus('ready', '模型已加载，可离线分析');
        this.resolveReady();
      } else if (this.status === 'starting') {
        const tune = line.match(/Tuning\s+(\d+)\s*\/\s*(\d+)/i);
        if (tune) {
          this.setStatus('starting', `首次启动：正在优化 GPU 内核 ${tune[1]}/${tune[2]}（${path.basename(this.model)}）`);
        } else if (/Found OpenCL Platform/i.test(line)) {
          this.setStatus('starting', '已找到 OpenCL 设备，正在初始化算力');
        } else if (/Loaded model|Model version|Initializing neural net/i.test(line) && this.detail !== '正在加载模型权重') {
          this.setStatus('starting', '正在加载模型权重与 GPU 内核（首次启动可能数分钟）');
        }
      }
      if (/Uncaught exception|Error:|CUDA error|OpenCL error|CL_/i.test(line) && !this.ready) {
        log('WARN', 'engine stderr: ' + line.slice(0, 300));
      }
    }
  }

  onStdout(chunk) {
    this.lastOutputAt = Date.now();
    this.stdoutBuf += chunk;
    let nl;
    while ((nl = this.stdoutBuf.indexOf('\n')) >= 0) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch (e) {
        continue;
      }
      if (!obj || obj.id == null) continue;
      const entry = this.queries.get(String(obj.id));
      if (!entry) continue;
      try {
        this.handleResponse(entry, obj);
      } catch (e) {
        log('ERROR', 'handleResponse: ' + e.message);
      }
    }
  }

  collect(entry, obj) {
    const size = entry.size;
    const infos = Array.isArray(obj.moveInfos) ? obj.moveInfos : [];
    for (const info of infos) {
      if (!info || !info.move) continue;
      const p = parseGtp(info.move, size);
      if (p.x < 0) continue;
      entry.best[info.move] = {
        x: p.x,
        y: p.y,
        move: String(info.move).toUpperCase(),
        winrate: calibrateWinrate(info.scoreLead, info.winrate),
        scoreLead: info.scoreLead,
        visits: info.visits || 0,
        order: info.order != null ? info.order : 999,
        prior: info.prior,
        pv: info.pv || []
      };
    }
    if (obj.rootInfo) {
      entry.rootInfo = {
        winrate: calibrateWinrate(obj.rootInfo.scoreLead, obj.rootInfo.winrate),
        scoreLead: obj.rootInfo.scoreLead,
        visits: obj.rootInfo.visits
      };
    }
    const arr = Object.keys(entry.best).map((k) => entry.best[k]);
    arr.sort((a, b) => (a.order - b.order) || ((b.visits || 0) - (a.visits || 0)));
    return arr;
  }

  handleResponse(entry, obj) {
    const arr = this.collect(entry, obj);
    const res = { ok: true, candidates: arr, rootInfo: entry.rootInfo || null };
    const finished = obj.isDuringSearch === false;
    if (finished) {
      this.finishEntry(entry, res);
      return;
    }
    const now = Date.now();
    if (entry.onUpdate && now - entry.lastEmit >= 120) {
      entry.lastEmit = now;
      try {
        entry.onUpdate(res);
      } catch (e) {}
    }
  }

  finishEntry(entry, res) {
    if (entry.done) return;
    entry.done = true;
    if (entry.timer) clearTimeout(entry.timer);
    this.queries.delete(entry.id);
    entry.resolve(res);
    if (this.current === entry) {
      this.current = null;
      this.pump();
    }
  }

  failAll(message) {
    for (const entry of Array.from(this.queries.values())) {
      entry.done = true;
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve({ ok: false, candidates: [], error: message });
    }
    this.queries.clear();
    this.current = null;
    this.pump();
  }

  pump() {
    if (this.current || !this.queue.length) return;
    if (!this.proc) {
      const pending = this.queue.splice(0);
      for (const task of pending) task.resolve({ ok: false, candidates: [], error: '本地引擎未运行' });
      return;
    }
    const task = this.queue.shift();
    this.runTask(task);
  }

  runTask(task) {
    const entry = {
      id: 'q' + ++this.seq,
      size: task.size,
      best: {},
      rootInfo: null,
      onUpdate: task.onUpdate || null,
      resolve: task.resolve,
      done: false,
      lastEmit: 0,
      timer: null,
      stream: !!task.stream,
      streamId: task.streamId || null
    };
    this.current = entry;
    this.queries.set(entry.id, entry);
    const payload = {
      id: entry.id,
      moves: task.moves,
      rules: task.rules === 'japanese' ? 'japanese' : 'chinese',
      komi: task.komi,
      boardXSize: task.size,
      boardYSize: task.size,
      maxVisits: task.maxVisits
    };
    if (task.initialStones && task.initialStones.length) payload.initialStones = task.initialStones;
    if (task.stream) {
      payload.maxVisits = 100000000;
      payload.reportDuringSearchEvery = 0.25;
    } else if (task.waitMs) {
      entry.timer = setTimeout(() => {
        if (entry.done) return;
        this.terminate(entry);
        const arr = Object.keys(entry.best).map((k) => entry.best[k]);
        arr.sort((a, b) => (a.order - b.order) || ((b.visits || 0) - (a.visits || 0)));
        if (arr.length) {
          this.finishEntry(entry, { ok: true, candidates: arr, rootInfo: entry.rootInfo || null });
        } else {
          this.finishEntry(entry, { ok: false, candidates: [], error: '本地引擎分析超时' });
        }
      }, Math.max(1000, task.waitMs));
    }
    try {
      this.proc.stdin.write(JSON.stringify(payload) + '\n');
    } catch (e) {
      this.finishEntry(entry, { ok: false, candidates: [], error: '无法写入本地引擎：' + e.message });
    }
  }

  terminate(entry) {
    if (!this.proc || entry.done) return;
    try {
      // KataGo analysis 协议：终止某个分析请求要带 terminateId（被终止请求的 id）；
      // 之前误写成 {id, action:'terminate'}，KataGo 报 "must have a string terminateId" 并继续把该请求跑到底，
      // 导致流式持续研究 / 超时任务取消后队列卡死。
      this.proc.stdin.write(JSON.stringify({ id: 't-' + entry.id, action: 'terminate', terminateId: entry.id }) + '\n');
    } catch (e) {}
  }

  toQuery(ctx) {
    const size = Number(ctx.size) || 19;
    const moves = [];
    for (const m of ctx.moves || []) {
      if (!m || m.x < 0 || m.y < 0) continue;
      moves.push([m.color === 2 ? 'W' : 'B', gtpOf(m.x, m.y, size)]);
    }
    // 让子棋 / 摆子：作为 initialStones 交给 KataGo analysis（不算着手，不影响轮次与手数）
    const initialStones = [];
    for (const st of ctx.initialStones || []) {
      if (!st || st.x < 0 || st.y < 0) continue;
      initialStones.push([st.color === 2 ? 'W' : 'B', gtpOf(st.x, st.y, size)]);
    }
    return {
      size,
      moves,
      initialStones,
      komi: ctx.komi != null ? Number(ctx.komi) : 7.5,
      rules: ctx.rules,
      maxVisits: Math.max(1, Math.round(Number(ctx.maxVisits) || 500)),
      waitMs: ctx.waitMs
    };
  }

  analyze(ctx) {
    const q = this.toQuery(ctx);
    return new Promise((resolve) => {
      const task = {
        size: q.size,
        moves: q.moves,
        initialStones: q.initialStones,
        komi: q.komi,
        rules: q.rules,
        maxVisits: q.maxVisits,
        waitMs: q.waitMs || 60000,
        resolve
      };
      // 先等引擎就绪再把任务入队：避免「入队后 ensureStarted→start() 清空队列」把自己这条任务丢掉
      this.ensureStarted().then((st) => {
        if (st && (st.status === 'error' || st.status === 'missing')) {
          resolve({ ok: false, candidates: [], error: (st && st.detail) || '本地引擎不可用' });
        } else {
          this.queue.push(task);
          this.pump();
        }
      }).catch((e) => resolve({ ok: false, candidates: [], error: '本地引擎启动失败：' + ((e && e.message) || e) }));
    });
  }

  // 取消当前分析（停止复盘用）：立刻终止正在算的普通分析，并清掉排队中的普通分析（保留流式任务）
  cancelAnalysis() {
    let cancelled = false;
    const keep = [];
    for (const t of this.queue.splice(0)) {
      if (t.stream) { keep.push(t); continue; }
      cancelled = true;
      try { if (typeof t.resolve === 'function') t.resolve({ ok: true, candidates: [], cancelled: true }); } catch (e) {}
    }
    for (const t of keep) this.queue.push(t);
    const entry = this.current;
    if (entry && !entry.done && !entry.stream) {
      this.terminate(entry);
      const arr = Object.keys(entry.best).map((k) => entry.best[k]);
      arr.sort((a, b) => (a.order - b.order) || ((b.visits || 0) - (a.visits || 0)));
      this.finishEntry(entry, { ok: true, candidates: arr, cancelled: true, rootInfo: entry.rootInfo || null });
      cancelled = true;
    }
    return cancelled;
  }

}

const engine = new LocalKataGo();

// ---------- LLM（OpenAI 兼容） ----------
const llmAborts = new Map();
async function llmChat(event, args) {
  const { reqId, baseUrl, apiKey, model, messages, temperature, maxTokens, stream } = args || {};
  const url = llmRequest.normalizeChatUrl(baseUrl);
  const controller = new AbortController();
  if (reqId) llmAborts.set(reqId, controller);
  const sender = event.sender;
  try {
    const body = llmRequest.buildChatBody({
      url, model, messages, temperature, maxTokens, stream: !!stream
    });
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + String(apiKey || '').trim()
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      let msg = text.slice(0, 300);
      try {
        const j = JSON.parse(text);
        msg = (j.error && (j.error.message || j.error)) || j.message || msg;
      } catch (e) {}
      return { ok: false, error: `HTTP ${resp.status}：${msg}` };
    }
    const ctype = resp.headers.get('content-type') || '';
    if (!stream || ctype.includes('application/json') && !ctype.includes('event-stream')) {
      const data = await resp.json();
      const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
      if (reqId && !sender.isDestroyed()) sender.send('llm:delta', { reqId, delta: text });
      return { ok: true, text };
    }
    let full = '';
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          const choice = j.choices && j.choices[0];
          const delta = choice && choice.delta && choice.delta.content;
          if (delta) {
            full += delta;
            if (reqId && !sender.isDestroyed()) sender.send('llm:delta', { reqId, delta });
          }
        } catch (e) {}
      }
    }
    return { ok: true, text: full };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, aborted: true, error: '已取消' };
    return { ok: false, error: '请求失败：' + (e && e.message ? e.message : e) };
  } finally {
    if (reqId) llmAborts.delete(reqId);
  }
}

// ---------- 窗口与 IPC ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1420,
    height: 960,
    minWidth: 1000,
    minHeight: 680,
    show: !SMOKE,
    backgroundColor: '#f2f3f5',
    title: '围棋助手 · Windows 版',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // 页面只加载本地 renderer 资源；放开 webSecurity 以便智子云 REST 与页面内 fetch 可用（file:// 源）。
      webSecurity: false,
      backgroundThrottling: false
    }
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(RENDERER, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  return win;
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    userData: USER_DATA,
    resources: RES,
    smoke: SMOKE
  }));

  ipcMain.handle('engine:status', () => engine.getStatus());
  ipcMain.handle('engine:start', () =>
    engine.ensureStarted().catch((e) => {
      const msg = '本地引擎启动失败：' + ((e && e.message) || e);
      engine.setStatus('error', msg);
      return engine.getStatus();
    })
  );
  ipcMain.handle('engine:restart', () => {
    engine.stop();
    return engine.start().catch((e) => {
      const msg = '本地引擎启动失败：' + ((e && e.message) || e);
      engine.setStatus('error', msg);
      return engine.getStatus();
    });
  });
  ipcMain.handle('engine:stop', () => {
    engine.stop();
    return engine.getStatus();
  });
  ipcMain.handle('engine:diagnose', () => engine.diagnose());
  ipcMain.handle('engine:analyze', (event, ctx) => engine.analyze(ctx || {}));
  ipcMain.handle('engine:cancel-analysis', () => engine.cancelAnalysis());
  ipcMain.handle('engine:stream-cancel', async (event, args) => {
    const streamId = args && args.clientId;
    let target = null;
    for (const q of engine.queries.values()) {
      if (q.stream && q.streamId === streamId) target = q;
    }
    if (!target) {
      for (const task of engine.queue) {
        if (task.stream && task.streamId === streamId) {
          const idx = engine.queue.indexOf(task);
          if (idx >= 0) engine.queue.splice(idx, 1);
          const res = { ok: true, candidates: [], cancelled: true };
          try { if (typeof task.resolve === 'function') task.resolve(res); } catch (e) {}
          return res;
        }
      }
      return { ok: true, candidates: [], cancelled: true };
    }
    engine.terminate(target);
    await new Promise((r) => setTimeout(r, 350));
    if (!target.done) {
      const arr = Object.keys(target.best).map((k) => target.best[k]);
      arr.sort((a, b) => (a.order - b.order) || ((b.visits || 0) - (a.visits || 0)));
      engine.finishEntry(target, { ok: true, candidates: arr, cancelled: true, rootInfo: target.rootInfo || null });
      return { ok: true, candidates: arr, cancelled: true };
    }
    return { ok: true, candidates: [], cancelled: true };
  });
  ipcMain.handle('engine:stream-start', (event, args) => {
    const streamId = args && args.streamId;
    const ctx = args || {};
    const sender = event.sender;
    // streamStart 立即回 streamId；最终结果通过 stream-update 与 stream-done 回传
    return new Promise((resolve) => {
      let returned = false;
      const taskResolveHook = (res) => {
        if (!sender.isDestroyed()) sender.send('engine:stream-done', { streamId, res });
      };
      const q = engine.toQuery(ctx);
      const task = {
        size: q.size,
        moves: q.moves,
        initialStones: q.initialStones,
        komi: q.komi,
        rules: q.rules,
        maxVisits: q.maxVisits,
        stream: true,
        streamId,
        sender,
        onUpdate: (res) => {
          if (!sender.isDestroyed()) sender.send('engine:stream-update', { streamId, res: Object.assign({}, res, { live: true }) });
        },
        resolve: taskResolveHook
      };
      engine.queue.push(task);
      engine
        .ensureStarted()
        .then((st) => {
          if (st && (st.status === 'error' || st.status === 'missing')) {
            const pending = engine.queue.splice(0);
            for (const t of pending) t.resolve({ ok: false, candidates: [], error: st.detail || '本地引擎不可用' });
            return;
          }
          engine.pump();
        })
        .catch((e) => {
          const idx = engine.queue.indexOf(task);
          if (idx >= 0) engine.queue.splice(idx, 1);
          task.resolve({ ok: false, candidates: [], error: '本地引擎启动失败：' + String((e && e.message) || e) });
        });
      if (!returned) {
        returned = true;
        resolve({ ok: true, streamId });
      }
    });
  });
  ipcMain.handle('http:get', async (event, url) => {
    try {
      const u = String(url || '');
      if (!/^https:\/\/([a-z0-9-]+\.)?foxwq\.com\//i.test(u)) {
        return { ok: false, error: '只允许访问野狐公开接口' };
      }
      const resp = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 WeiqiAssistant/2.0' } });
      const body = await resp.text();
      return { ok: resp.ok, status: resp.status, body };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), body: JSON.stringify({ result: -1, resultstr: '网络请求失败：' + ((e && e.message) || e) }) };
    }
  });
  // ---------- 弈客直播（签名列表接口 + 单房间 SGF）----------
  // 弈客列表签名（取自 home.yikeweiqi.com 前端 bundle）：CheckSum = SHA1(appSecret + Nonce + CurTime)，
  // 请求头大小写敏感（AppKey/CurTime/CheckSum/Nonce/version/usertoken/Platform=H5），并需带 Origin/Referer。
  const yikeCrypto = require('crypto');
  const YIKE_APP_KEY = '3396jtzhK57XhJom';
  const YIKE_APP_SECRET = 'hfdSXRKm0DQyLmNXmNCNkZpjy2o5q1Hk';
  function httpsGetRaw(url, headers) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(url); } catch (e) { reject(new Error('地址无效')); return; }
      if (u.protocol !== 'https:') { reject(new Error('只允许 https')); return; }
      const req = require('https').get({ hostname: u.hostname, path: u.pathname + u.search, headers: headers || {} }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { buf += d; });
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: buf }));
      });
      req.on('error', (e) => reject(e));
      req.setTimeout(15000, () => { try { req.destroy(); } catch (e) {} reject(new Error('请求超时')); });
    });
  }
  ipcMain.handle('yike:list', async () => {
    try {
      const nonce = Math.floor(Math.random() * 1e8);
      const curTime = Date.now();
      const checksum = yikeCrypto.createHash('sha1').update(YIKE_APP_SECRET + nonce + curTime).digest('hex');
      const headers = {
        AppKey: YIKE_APP_KEY, CurTime: curTime, CheckSum: checksum, Nonce: nonce,
        version: 96813, usertoken: '-1', Platform: 'H5',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        Origin: 'https://home.yikeweiqi.com', Referer: 'https://home.yikeweiqi.com/',
        Accept: 'application/json, text/plain, */*'
      };
      const resp = await httpsGetRaw('https://api.yikeweiqi.com/v2/golive/list?p=1&since=0&official=1&version=2&usertoken=-1', headers);
      if (!resp.ok) return { ok: false, error: '弈客列表接口 HTTP ' + resp.status };
      let d;
      try { d = JSON.parse(resp.body); } catch (e) { return { ok: false, error: '弈客列表返回非 JSON' }; }
      if (!d || d.Status !== 1200) return { ok: false, error: (d && d.Message) || ('列表状态 ' + (d && d.Status)) };
      const list = ((d.Result && d.Result.list) || []).map((x) => ({
        id: String(x.Id), name: x.GameName || '', black: x.BlackName || '', white: x.WhiteName || '',
        hands: x.HandsCount || 0, status: x.Status, version: x.Version
      }));
      return { ok: true, list };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('yike:get', async (event, url) => {
    try {
      const u = String(url || '');
      if (!/^https:\/\/api\.yikeweiqi\.com\/golive\/dtl\?/i.test(u)) return { ok: false, error: '只允许访问弈客直播接口' };
      return await httpsGetRaw(u, {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120',
        Referer: 'https://home.yikeweiqi.com/', Accept: 'application/json, text/plain, */*'
      });
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // 图片识谱上传（crazy-sensei，与智子 Kifu Snap 同一接口）：只允许该域名
  ipcMain.handle('http:post', async (event, url, body) => {
    try {
      const u = String(url || '');
      if (!/^https:\/\/www\.crazy-sensei\.com\//i.test(u)) return { ok: false, error: '只允许上传到识谱服务' };
      const resp = await fetch(u, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0 WeiqiAssistant/2.0' },
        body: String(body || '')
      });
      return { ok: resp.ok, status: resp.status, body: await resp.text() };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('fs:readResource', (event, rel) => {
    try {
      const target = path.resolve(RENDERER, String(rel || ''));
      if (!target.startsWith(path.resolve(RENDERER) + path.sep)) throw new Error('非法路径');
      return { ok: true, text: fs.readFileSync(target, 'utf8') };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('llm:chat', (event, args) => llmChat(event, args));
  ipcMain.handle('llm:abort', (event, reqId) => {
    const controller = llmAborts.get(reqId);
    if (controller) {
      try {
        controller.abort();
      } catch (e) {}
      return true;
    }
    return false;
  });
}

// LocalKataGo.stop 补充
LocalKataGo.prototype.stop = function () {
  if (this.watchdog) {
    clearInterval(this.watchdog);
    this.watchdog = null;
  }
  this.ready = false;
  this.rejectReady(new Error('已停止'));
  this.failAll('本地引擎已停止');
  if (this.proc) {
    const p = this.proc;
    this.proc = null;
    // 2026-12-21 修复引擎日志里的 `Request must have a string "id" field`：
    // KataGo analysis 引擎没有 quit 动作（只认 query/terminate/terminate_all/set_focus 等），
    // 以前写 {"action":"quit"} 会让引擎回一条错误；正确做法是关闭 stdin，引擎约 0.1 秒内自行清理退出。
    try {
      p.stdin.end();
    } catch (e) {}
    setTimeout(() => {
      try {
        if (p.exitCode == null) p.kill();
      } catch (e) {}
    }, 1500);
  }
  if (this.status !== 'stopped') {
    this.status = 'stopped';
    this.detail = '已停止';
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('engine:status', this.getStatus());
  }
};

app.whenReady().then(() => {
  registerIpc();
  const win = createWindow();
  if (SMOKE) runSmoke(win);
  if (SHOT) runShots(win);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  engine.stop();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  engine.stop();
});

// ---------- 冒烟 / 端到端测试：--smoke ----------
async function runSmoke(win) {
  const http = require('http');
  const out = { startedAt: new Date().toISOString() };
  let llmServer = null;
  const stopServer = () => {
    try {
      if (llmServer) llmServer.close();
    } catch (e) {}
  };
  const fail = (msg) => {
    out.ok = false;
    out.error = msg;
    stopServer();
    try {
      fs.writeFileSync(path.join(USER_DATA, 'smoke-result.json'), JSON.stringify(out, null, 2));
      process.stdout.write('SMOKE_RESULT ' + JSON.stringify(out) + '\n');
    } catch (e) {}
    app.exit(1);
  };
  const timer = setTimeout(() => fail('smoke timeout'), 480000);
  try {
    // 本地模拟一个 OpenAI 兼容的流式 LLM 服务，用来验证老师流式讲解链路
    llmServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (!/chat\/completions/.test(req.url || '')) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end('{"error":{"message":"not found"}}');
          return;
        }
        let stream = false;
        try {
          stream = !!JSON.parse(body).stream;
        } catch (e) {}
        const reply = '（模拟老师流式回复）结论：方向正确；对比引擎首选与实战，注意气与断点，下一手先看候选一的变化。';
        if (!stream) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: '正常' } }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const parts = [reply.slice(0, 16), reply.slice(16)];
        let i = 0;
        const t = setInterval(() => {
          if (i < parts.length) {
            res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: parts[i] } }] }) + '\n\n');
            i++;
          } else {
            res.write('data: [DONE]\n\n');
            res.end();
            clearInterval(t);
          }
        }, 30);
      });
    });
    await new Promise((r) => llmServer.listen(0, '127.0.0.1', r));
    const llmPort = llmServer.address().port;

    await new Promise((resolve, reject) => {
      win.webContents.once('did-finish-load', resolve);
      win.webContents.once('did-fail-load', (e, code, desc) => reject(new Error('load failed ' + code + ' ' + desc)));
    });
    await new Promise((r) => setTimeout(r, 1200));
    const result = await win.webContents.executeJavaScript(
      `(async () => {
        const r = {};
        const sleep = (ms) => new Promise((x) => setTimeout(x, ms));
        r.hasDesktop = !!(window.WeiqiDesktop && window.WeiqiDesktop.engine);
        r.tabs = Array.from(document.querySelectorAll('.tab')).map(t => t.textContent.trim());
        r.provider = window.Zhizi.getProvider();

        // 1) 本地引擎分析（40 访问，白方视角）
        const t0 = Date.now();
        const res = await window.Zhizi.analyze({ size: 19, komi: 7.5, rules: 'Chinese', moves: [{x: 3, y: 15, color: 1}], color: 2, maxVisits: 40, waitMs: 120000 });
        r.analyzeMs = Date.now() - t0;
        r.analyzeOk = !!(res && res.ok);
        r.analyzeCount = res && res.candidates ? res.candidates.length : 0;
        r.analyzeError = res && res.error ? res.error : null;
        r.best = res && res.candidates && res.candidates[0]
          ? { x: res.candidates[0].x, y: res.candidates[0].y, winrate: res.candidates[0].winrate, scoreLead: res.candidates[0].scoreLead, visits: res.candidates[0].visits }
          : null;

        // 2) 知识库
        await window.Knowledge.ready();
        r.kbCount = window.Knowledge.count();
        r.kbQuery = window.Knowledge.search('点三三', { limit: 3 }).map(x => x.title);

        // 3) 复盘示例棋谱（热力图 30v）：记录画像 / 问题手 / 胜率曲线
        window.__App.setAutoHint(false);
        const k = window.Ku.importSgf(window.SGF.examples[0].sgf, 'e2e-示例星小目');
        window.__App.loadKifu(k.id);
        window.__App.gotoMove(-1);
        await sleep(100);
        const tr0 = Date.now();
        window.__App.review(false);
        let review = null;
        for (let i = 0; i < 900; i++) {
          const c = window.__App.getContext();
          if (c.lastReview) { review = c.lastReview; break; }
          await sleep(300);
        }
        r.reviewMs = Date.now() - tr0;
        r.reviewDone = !!review;
        if (review) {
          r.review = { totalMoves: review.totalMoves, analyzed: review.analyzed, failed: review.failed,
            badMoves: review.badMoves.map(m => ({ moveNo: m.moveNo, coord: m.coord, loss: Number((m.loss * 100).toFixed(1)) })),
            evals: review.evals.length };
          r.badMoveCount = review.badMoves.length;
        }
        const prof = window.Profile.summary();
        r.profile = { reviews: prof.reviews, analyzedMoves: prof.analyzedMoves, avgLoss: Number((prof.avgLoss * 100).toFixed(2)),
          blunders: prof.blunders, mistakes: prof.mistakes, worstPhase: prof.worstPhase,
          phases: prof.phases.map(p => ({ name: p.name, n: p.n, avgLoss: Number((p.avgLoss * 100).toFixed(2)) })),
          recentCount: prof.recent.length, headline: prof.headline };
        r.profileDom = { stats: document.querySelectorAll('#prof-stats .stat-cell').length, recent: document.querySelectorAll('#prof-recent .recent-item').length };

        // 4) 离线训练计划
        window.Teacher.setSettings({ baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash' });
        r.planOffline = await window.Teacher.trainingPlan();
        r.planUi = (document.getElementById('plan-out') || {}).textContent || '';

        // 5) 讲当前手（本地引擎评估上一手 + 离线模板）
        const tEval = Date.now();
        r.explainOffline = await window.Teacher.explainCurrentMove();
        r.explainMs = Date.now() - tEval;
        const ev = window.Teacher.getLastEval();
        r.lastEval = ev ? { coord: ev.coord, color: ev.color, best: ev.best.coord, bestWr: ev.best.winrate,
          actual: ev.actual ? ev.actual.coord : null, lossWr: ev.lossWinrate, lossPoints: ev.lossPoints,
          grade: ev.grade ? ev.grade.text : null, candidates: ev.candidates.length, phase: ev.phase } : null;

        // 6) LLM 流式讲解（本地模拟服务）
        window.Teacher.clearChat();
        window.Teacher.setSettings({ baseUrl: 'http://127.0.0.1:${llmPort}/v1', apiKey: 'test-key', model: 'mock-model' });
        r.llmConfigured = window.Teacher.isConfigured();
        const llmText = await window.Teacher.explainPosition();
        r.llmReply = llmText;
        r.llmDomText = (document.querySelector('#chat-log .msg.teacher .msg-body') || {}).textContent || '';
        r.llmBadge = (document.getElementById('llm-badge') || {}).textContent || '';
        // 恢复默认设置，避免把测试 Key 留下来
        window.Teacher.setSettings({ baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-flash' });
        window.Teacher.clearChat();

        // 6b) 默认 LLM 配置 = DeepSeek 最新 Flash；Key 填入后自动常驻（localStorage）
        const defaults = window.Teacher.getSettings();
        r.llmDefaults = { baseUrl: defaults.baseUrl, model: defaults.model, hasKey: !!defaults.apiKey };
        const keyEl = document.getElementById('llm-key');
        keyEl.value = 'sk-test-persist-123';
        keyEl.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(800);
        r.keyAutosave = localStorage.getItem('wz_llm_key') === 'sk-test-persist-123' && window.Teacher.isConfigured();
        r.llmBadgeAfterKey = (document.getElementById('llm-badge') || {}).textContent || '';
        keyEl.value = '';
        keyEl.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(800);
        r.keyCleared = localStorage.getItem('wz_llm_key') === '' && !window.Teacher.isConfigured();

        // 7) 知识卡搜索 UI
        document.getElementById('kb-query').value = '征子';
        document.getElementById('btn-kb').click();
        await sleep(300);
        r.kbDomCount = document.querySelectorAll('#kb-results .kb-item').length;

        // 8) 设置页/导航等基本 DOM
        r.navButtons = ['btn-new','btn-undo','btn-pass','btn-ai','btn-hint','btn-review','btn-zhizi','btn-deep','btn-explain','btn-explain-pos','btn-plan','btn-chat-send','btn-prof-save','btn-local-start','btn-llm-save']
          .filter(id => !document.getElementById(id)).length === 0;
        r.settingsProvider = document.getElementById('sel-provider').value;
        return r;
      })()`,
      true
    );
    out.result = result;
    out.ok = !!(
      result &&
      result.hasDesktop &&
      result.analyzeOk &&
      result.analyzeCount > 0 &&
      result.analyzeError == null &&
      result.best && result.best.winrate > 0.4 && result.best.winrate < 0.65 &&
      result.kbCount > 100 &&
      result.kbQuery && result.kbQuery.length === 3 &&
      result.reviewDone && result.review && result.review.analyzed >= 10 &&
      result.profile && result.profile.reviews === 1 && result.profile.analyzedMoves >= 10 &&
      result.profileDom.stats === 6 &&
      result.planOffline && result.planOffline.indexOf('本周训练计划') >= 0 &&
      result.lastEval && result.lastEval.candidates >= 1 && result.lastEval.best &&
      typeof result.lastEval.lossWr === 'number' &&
      result.llmConfigured &&
      result.llmReply && result.llmReply.indexOf('模拟老师流式回复') >= 0 &&
      result.llmDomText.indexOf('模拟老师流式回复') >= 0 &&
      result.kbDomCount >= 1 &&
      result.navButtons &&
      result.settingsProvider === 'local' &&
      result.llmDefaults && result.llmDefaults.baseUrl === 'https://api.deepseek.com' &&
      result.llmDefaults.model === 'deepseek-flash' && result.llmDefaults.hasKey === false &&
      result.keyAutosave && result.llmBadgeAfterKey === 'LLM：deepseek-flash' && result.keyCleared
    );
    clearTimeout(timer);
    stopServer();
    fs.writeFileSync(path.join(USER_DATA, 'smoke-result.json'), JSON.stringify(out, null, 2));
    process.stdout.write('SMOKE_RESULT ' + JSON.stringify(out).slice(0, 2500) + '\n');
    log(out.ok ? 'INFO' : 'ERROR', 'smoke ' + (out.ok ? 'PASS' : 'FAIL'));
    setTimeout(() => app.exit(out.ok ? 0 : 1), 300);
  } catch (e) {
    clearTimeout(timer);
    fail(String((e && e.stack) || e));
  }
}


// ---------- 界面截图：--shot ----------
async function runShots(win) {
  const dir = path.join(ROOT, 'tools', 'shots');
  fs.mkdirSync(dir, { recursive: true });
  const snap = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    await new Promise((resolve) => {
      if (!win.webContents.isLoading()) return resolve();
      win.webContents.once('did-finish-load', resolve);
    });
    win.show();
    await wait(2500);
    await snap('01-play');
    await win.webContents.executeJavaScript(
      `(async () => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        window.__App.setAutoHint(false);
        const k = window.Ku.importSgf(window.SGF.examples[0].sgf, '示例·星小目布局');
        window.__App.loadKifu(k.id);
        window.__App.switchTab('kifu');
        await sleep(300);
        Promise.resolve(window.__App.analyzeCurrentForTeacher(150));
        await sleep(3500);
        window.__App.switchTab('teacher');
        await window.Teacher.explainPosition();
        return true;
      })()`,
      true
    ).catch(() => {});
    await wait(1200);
    await snap('02-teacher');
    await win.webContents.executeJavaScript(
      `(async () => { window.__App.switchTab('profile'); await window.Ku; return true; })()`,
      true
    );
    await wait(800);
    await snap('03-profile');
    await win.webContents.executeJavaScript(
      `(async () => { window.__App.switchTab('settings'); return true; })()`,
      true
    );
    await wait(800);
    await snap('04-settings');
    await win.webContents.executeJavaScript(
      `(async () => { window.__App.switchTab('kifu'); return true; })()`,
      true
    );
    await wait(800);
    await snap('05-kifu');
    process.stdout.write('SHOTS_DONE\n');
  } catch (e) {
    process.stdout.write('SHOTS_FAIL ' + ((e && e.message) || e) + '\n');
  }
  setTimeout(() => app.exit(0), 300);
}
