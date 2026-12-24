/*
 * AI 老师 + 画像/设置 界面绑定 —— 围棋助手 Windows 版
 * 老师 = 引擎事实 + 本地知识卡 + 学生画像 + LLM（OpenAI 兼容）；未配置 LLM 时自动使用离线模板讲解。
 * 对外 window.Teacher
 */
(function () {
  'use strict';

  var LS = { base: 'wz_llm_base', key: 'wz_llm_key', model: 'wz_llm_model' };
  var seq = 0;
  var chatEl = null;
  var chatBusy = false;
  var lastEval = null;
  var history = [];

  function $(id) { return document.getElementById(id); }
  function api() { return window.WeiqiDesktop || null; }
  function app() { return window.__App || null; }
  var LETTERS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ';
  function coordOf(x, y, size) { return x < 0 ? '停一手' : LETTERS[x] + (size - y); }
  function pct(v) { return v == null || !isFinite(v) ? '—' : (v * 100).toFixed(1) + '%'; }
  function num(v, d) { return v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '') + Number(v).toFixed(d == null ? 1 : d); }

  // ---------- LLM 设置 ----------
  // 默认配置：DeepSeek 最新 Flash（模型名 deepseek-flash，当前对应 DeepSeek-V4.1-Flash-1214），
  // OpenAI 兼容地址 https://api.deepseek.com 。填一次 API Key 后自动常驻本机 user-data（localStorage）。
  var LLM_DEFAULT_BASE = 'https://api.deepseek.com';
  var LLM_DEFAULT_MODEL = 'deepseek-flash';
  var LEGACY_MODELS = { 'deepseek-chat': 1, 'deepseek-reasoner': 1, 'deepseek-v4-flash': 1, 'deepseek-v4-flash-vision-exp': 1 };
  function migrateLlmSettings() {
    try {
      var base = localStorage.getItem(LS.base);
      var model = localStorage.getItem(LS.model);
      if (!model || LEGACY_MODELS[model]) {
        localStorage.setItem(LS.model, LLM_DEFAULT_MODEL);
      }
      if (!base || /^https?:\/\/api\.deepseek\.com\/v1\/?$/i.test(base)) {
        localStorage.setItem(LS.base, LLM_DEFAULT_BASE);
      }
    } catch (e) {}
  }
  migrateLlmSettings();
  function getSettings() {
    return {
      baseUrl: localStorage.getItem(LS.base) || LLM_DEFAULT_BASE,
      apiKey: localStorage.getItem(LS.key) || '',
      model: localStorage.getItem(LS.model) || LLM_DEFAULT_MODEL
    };
  }
  function saveSettingsRaw(s) {
    localStorage.setItem(LS.base, String((s && s.baseUrl) || '').trim() || LLM_DEFAULT_BASE);
    localStorage.setItem(LS.key, String((s && s.apiKey) || '').trim());
    localStorage.setItem(LS.model, String((s && s.model) || '').trim() || LLM_DEFAULT_MODEL);
  }
  function setSettings(s) {
    saveSettingsRaw(s);
    refreshLlmUi();
  }
  function settingsFromInputs() {
    return {
      baseUrl: $('llm-base') ? $('llm-base').value.trim() : '',
      apiKey: $('llm-key') ? $('llm-key').value.trim() : '',
      model: $('llm-model') ? $('llm-model').value.trim() : ''
    };
  }
  function isConfigured() {
    var s = getSettings();
    return !!(api() && s.apiKey);
  }
  function refreshLlmUi() {
    var badge = $('llm-badge');
    if (badge) {
      var s = getSettings();
      badge.textContent = isConfigured() ? ('LLM：' + s.model) : '离线模板';
      badge.className = 'badge' + (isConfigured() ? ' on' : '');
    }
    if ($('llm-base')) $('llm-base').value = getSettings().baseUrl;
    if ($('llm-key')) $('llm-key').value = getSettings().apiKey;
    if ($('llm-model')) $('llm-model').value = getSettings().model;
    if ($('llm-status')) {
      var ls = getSettings();
      $('llm-status').textContent = isConfigured()
        ? ('已配置：' + ls.baseUrl + ' · ' + ls.model + '（已常驻本机 user-data）')
        : '未填 API Key：老师使用离线模板讲解；填入后自动保存并常驻（默认 DeepSeek 最新 Flash：deepseek-flash）。';
    }
  }

  // ---------- 聊天界面 ----------
  function ensureChatEl() {
    if (!chatEl) chatEl = $('chat-log');
    return chatEl;
  }
  // ---------- 讲棋输出排版：轻量 Markdown（标题 / 无序列表 / 有序列表 / 粗体 / 行内代码） ----------
  // 只处理这三种常见结构，其余按段落 + 换行原样显示；先转义 HTML，LLM 文本里出现标签也不会被解释。
  function mdEscape(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function mdInline(s) {
    var t = mdEscape(s);
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    return t;
  }
  function mdToHtml(text) {
    var src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';
    var lines = src.split('\n');
    var out = [], para = [], list = null;
    function flushPara() {
      if (para.length) { out.push('<p>' + para.map(mdInline).join('<br>') + '</p>'); para = []; }
    }
    function flushList() {
      if (list) {
        out.push('<' + list.tag + '>' + list.items.map(function (it) { return '<li>' + mdInline(it) + '</li>'; }).join('') + '</' + list.tag + '>');
        list = null;
      }
    }
    lines.forEach(function (raw) {
      var line = raw.replace(/\s+$/, '');
      var m;
      if (!line.trim()) { flushPara(); flushList(); return; }
      if ((m = line.match(/^\s*#{1,4}\s+(.+)$/))) { flushPara(); flushList(); out.push('<h4>' + mdInline(m[1]) + '</h4>'); return; }
      if ((m = line.match(/^\s*(?:[-*•·]\s+)(.+)$/))) {
        flushPara();
        if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; }
        list.items.push(m[1]); return;
      }
      if ((m = line.match(/^\s*\d+[.、)）]\s*(.+)$/))) {
        flushPara();
        if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; }
        list.items.push(m[1]); return;
      }
      flushList(); para.push(line);
    });
    flushPara(); flushList();
    return out.join('');
  }
  function renderMd(bodyEl, text) {
    if (!bodyEl) return;
    if (bodyEl.classList) bodyEl.classList.add('md');
    bodyEl.innerHTML = mdToHtml(text);
  }

  function addMsg(role, text) {
    var box = ensureChatEl();
    if (!box) return null;
    var el = document.createElement('div');
    el.className = 'msg ' + role;
    var tag = document.createElement('div');
    tag.className = 'msg-tag';
    tag.textContent = role === 'user' ? '我' : (role === 'teacher' ? 'AI 老师' : '系统');
    var body = document.createElement('div');
    body.className = 'msg-body' + (role === 'teacher' ? ' md' : '');
    if (role === 'teacher') renderMd(body, text || '');
    else body.textContent = text || '';
    el.appendChild(tag);
    el.appendChild(body);
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
    return body;
  }
  function scrollChat() {
    var box = ensureChatEl();
    if (box) box.scrollTop = box.scrollHeight;
  }
  function setChatButtonsBusy(v) {
    chatBusy = v;
    ['btn-explain', 'btn-explain-pos', 'btn-plan', 'btn-chat-send'].forEach(function (id) {
      var b = $(id);
      if (b) b.disabled = v;
    });
  }

  // ---------- 引擎事实整理 ----------
  function phaseKeyOf(moveNo, totalMoves) {
    if (!totalMoves || totalMoves < 8) return 'opening';
    var f = moveNo / totalMoves;
    if (f < 0.25) return 'opening';
    if (f < 0.75) return 'middle';
    return 'endgame';
  }
  var GRADE_RANK = { GOOD: 0, OK: 1, INACCURACY: 2, MISTAKE: 3, BLUNDER: 4 };
  var GRADE_TEXT = { GOOD: '好手', OK: '正常', INACCURACY: '小问题', MISTAKE: '失误', BLUNDER: '恶手' };
  function gradeMove(loss, lossPoints) {
    if ((loss == null || !isFinite(loss)) && (lossPoints == null || !isFinite(lossPoints))) return null;
    var code = 'OK';
    if (loss != null && isFinite(loss)) {
      if (loss >= 0.10) code = 'BLUNDER';
      else if (loss >= 0.05) code = 'MISTAKE';
      else if (loss >= 0.02) code = 'INACCURACY';
      else if (loss <= 0.005) code = 'GOOD';
    }
    if (lossPoints != null && isFinite(lossPoints)) {
      var ptCode = lossPoints >= 5 ? 'BLUNDER' : (lossPoints >= 2.5 ? 'MISTAKE' : (lossPoints >= 0.8 ? 'INACCURACY' : null));
      if (ptCode && GRADE_RANK[ptCode] > GRADE_RANK[code]) code = ptCode;
    }
    return { code: code, text: GRADE_TEXT[code] };
  }
  function candLine(c, i, size) {
    var coord = coordOf(c.x, c.y, size);
    var bits = [(i + 1) + '. ' + coord, '胜率 ' + pct(c.winrate)];
    if (c.scoreLead != null) bits.push('领先 ' + num(c.scoreLead, 1) + ' 目');
    if (c.visits != null) bits.push('访问 ' + c.visits);
    if (c.pv && c.pv.length) bits.push('PV ' + c.pv.slice(0, 6).join(' '));
    return bits.join(' · ');
  }

  // 评估上一手：先分析“上一手之前”的候选，再分析当前局面得到落子后的胜率
  async function evaluateLastMove(ctx) {
    var A = app();
    if (!A || !ctx || !ctx.lastMove || !ctx.moves || !ctx.moves.length) return null;
    var prevMoves = ctx.moves.slice(0, ctx.moves.length - 1);
    var mover = ctx.lastMove.color;
    var prev = await A.analyzeMoves(prevMoves, mover, 250, 60000);
    if (!prev || !prev.ok || !prev.candidates || !prev.candidates.length) return null;
    var best = prev.candidates[0];
    var cur = await A.analyzeCurrentForTeacher(320);
    if (!cur || !cur.ok || !cur.candidates || !cur.candidates.length) return null;
    var opp = cur.candidates[0];
    var afterWr = opp.winrate != null ? 1 - opp.winrate : null;
    var afterLead = opp.scoreLead != null ? -opp.scoreLead : null;
    var actual = null;
    for (var i = 0; i < prev.candidates.length; i++) {
      var pc = prev.candidates[i];
      if (pc.x === ctx.lastMove.x && pc.y === ctx.lastMove.y) { actual = pc; break; }
    }
    var actualWr = actual && actual.winrate != null ? actual.winrate : afterWr;
    var actualLead = actual && actual.scoreLead != null ? actual.scoreLead : afterLead;
    var lossWr = best.winrate != null && actualWr != null ? Math.max(0, best.winrate - actualWr) : null;
    var lossPoints = best.scoreLead != null && actualLead != null ? Math.max(0, best.scoreLead - actualLead) : null;
    var grade = gradeMove(lossWr, lossPoints);
    return {
      coord: ctx.lastMove.coord,
      color: mover,
      colorName: mover === 1 ? '黑' : '白',
      best: {
        coord: coordOf(best.x, best.y, ctx.size),
        winrate: best.winrate,
        scoreLead: best.scoreLead,
        visits: best.visits,
        pv: (best.pv || []).slice(0, 8)
      },
      actual: actual ? { coord: actual.coord || coordOf(actual.x, actual.y, ctx.size), winrate: actual.winrate, scoreLead: actual.scoreLead, visits: actual.visits, order: actual.order } : null,
      afterWinrate: actualWr,
      afterScoreLead: actualLead,
      lossWinrate: lossWr,
      lossPoints: lossPoints,
      grade: grade,
      candidates: prev.candidates.slice(0, 5).map(function (c) { return { coord: coordOf(c.x, c.y, ctx.size), winrate: c.winrate, scoreLead: c.scoreLead, visits: c.visits, pv: (c.pv || []).slice(0, 6) }; }),
      phase: phaseKeyOf(ctx.moveNumber, ctx.totalMoves || ctx.moveNumber)
    };
  }

  function pickKnowledge(ctx, evalInfo, extraText) {
    if (!window.Knowledge) return [];
    var phase = (evalInfo && evalInfo.phase) || phaseKeyOf(ctx.moveNumber, ctx.totalMoves || ctx.moveNumber);
    var out = [];
    var seen = {};
    function add(list) {
      (list || []).forEach(function (d) {
        if (!d || seen[d.id] || out.length >= 3) return;
        seen[d.id] = 1;
        out.push({ id: d.id, title: d.title, category: d.category, snippet: d.snippet, body: d.body, phase: d.phase });
      });
    }
    var phaseWord = { opening: '布局 定式 方向 大场', middle: '中盘 攻击 战斗 棋形 手筋 计算', endgame: '官子 先后手 目数' }[phase] || '';
    var code = evalInfo && evalInfo.grade ? evalInfo.grade.code : '';
    var lossWord = '';
    if (code === 'BLUNDER' || code === 'MISTAKE') lossWord = '问题手 恶手 转换 弃子 死活 对杀 误判';
    if (extraText) add(window.Knowledge.search(extraText, { phase: phase, limit: 3 }));
    if (lossWord) add(window.Knowledge.search(lossWord + ' ' + phaseWord, { phase: phase, limit: 3 }));
    add(window.Knowledge.search(phaseWord, { phase: phase, limit: 3 }));
    if (out.length < 2) add(window.Knowledge.byPhase(phase, 3));
    return out;
  }

  function buildContextText(ctx, curRes, evalInfo, cards, opts) {
    opts = opts || {};
    var lines = [];
    lines.push('【局面】' + ctx.size + ' 路，贴目 ' + ctx.komi + '，第 ' + ctx.moveNumber + ' 手' +
      (ctx.live ? '（实时对局）' : '（复盘第 ' + ctx.viewIdx + ' 手后的局面）') +
      '，轮到' + (ctx.sideToMove === 1 ? '黑' : '白') + '方行棋。');
    if (ctx.lastMove) {
      lines.push('【上一手】' + (ctx.lastMove.color === 1 ? '黑' : '白') + ' ' + ctx.lastMove.coord + '。');
    } else {
      lines.push('【上一手】无（空盘开局或未落子）。');
    }
    if (evalInfo) {
      lines.push('【上一手评估】实战 ' + evalInfo.coord + '：' + (evalInfo.grade ? evalInfo.grade.text : '—') +
        (evalInfo.lossWinrate != null ? '，掉胜率 ' + pct(evalInfo.lossWinrate) : '') +
        (evalInfo.lossPoints != null ? '，损失约 ' + evalInfo.lossPoints.toFixed(1) + ' 目' : '') +
        '；引擎首选 ' + evalInfo.best.coord + '（胜率 ' + pct(evalInfo.best.winrate) +
        (evalInfo.best.scoreLead != null ? '，领先 ' + num(evalInfo.best.scoreLead, 1) + ' 目' : '') + '）' +
        (evalInfo.afterWinrate != null ? '；实战后行棋方胜率 ' + pct(evalInfo.afterWinrate) : '') + '。');
      lines.push('【上一手之前局面引擎候选】');
      evalInfo.candidates.forEach(function (c, i) {
        lines.push('  ' + (i + 1) + '. ' + c.coord + ' 胜率 ' + pct(c.winrate) +
          (c.scoreLead != null ? ' 领先 ' + num(c.scoreLead, 1) + ' 目' : '') +
          (c.visits != null ? ' 访问 ' + c.visits : '') +
          (c.pv && c.pv.length ? ' PV ' + c.pv.join(' ') : ''));
      });
    }
    if (curRes && curRes.ok && curRes.candidates && curRes.candidates.length) {
      lines.push('【当前局面引擎候选（' + (ctx.sideToMove === 1 ? '黑' : '白') + '方行棋）】');
      curRes.candidates.slice(0, 5).forEach(function (c, i) { lines.push('  ' + candLine(c, i, ctx.size)); });
    } else if (ctx.lastAnalysis && ctx.lastAnalysis.candidates && ctx.lastAnalysis.candidates.length) {
      lines.push('【当前局面引擎候选（' + (ctx.sideToMove === 1 ? '黑' : '白') + '方行棋）】');
      ctx.lastAnalysis.candidates.slice(0, 5).forEach(function (c, i) { lines.push('  ' + candLine(c, i, ctx.size)); });
    }
    if (ctx.lastReview) {
      lines.push('【最近一次复盘】共 ' + ctx.lastReview.totalMoves + ' 手，成功分析 ' + ctx.lastReview.analyzed +
        ' 手，标记问题手 ' + ctx.lastReview.badMoves.length + ' 处。');
    }
    if (cards && cards.length) {
      lines.push('【知识卡摘要（仅作参考框架，事实以引擎为准）】');
      cards.forEach(function (c, i) {
        lines.push('  ' + (i + 1) + '. [' + c.category + '] ' + c.title + '：' + (c.body || c.snippet || '').replace(/\s+/g, ' ').slice(0, 260));
      });
    }
    var prof = window.Profile ? window.Profile.summary() : null;
    if (prof) {
      var pl = '【学生画像】水平：' + prof.levelName + (prof.rank ? '；段位/平台：' + prof.rank : '') + (prof.goal ? '；目标：' + prof.goal : '') + '。';
      if (prof.reviews) {
        pl += '历史：复盘 ' + prof.reviews + ' 盘，平均每手掉胜率 ' + pct(prof.avgLoss) + '，恶手 ' + prof.blunders + '、失误 ' + prof.mistakes + '。';
        if (prof.weakness) pl += '薄弱：' + prof.weakness.text + '。';
      } else {
        pl += '历史：暂无复盘统计。';
      }
      lines.push(pl);
    }
    if (opts.question) lines.push('【学生问题】' + opts.question);
    return lines.join('\n');
  }

  function systemPrompt() {
    var prof = window.Profile ? window.Profile.summary() : null;
    var levelName = prof ? prof.levelName : '级位 / 中级';
    return [
      '你是「围棋助手 Windows 版」里的 AI 老师。目标：把引擎事实讲成学生能懂、能马上用的复盘建议。',
      '规则：',
      '1. 只依据用户消息中的【引擎数据】【知识卡摘要】【学生画像】作答；不要编造未给出的胜率、目数、坐标或变化。',
      '2. 引擎是事实裁判：候选顺序、胜率、目差以引擎数据为准；知识卡只是解释框架，不匹配时说明只是类比。',
      '3. 结构：先给结论（好手/失误/恶手 + 关键数字），再讲原因（对比引擎首选与实战/候选），最后给 1 条可执行的提醒或练习。',
      '4. 学生水平：' + levelName + '。用中文、自然简洁；一般 250-400 字，学生要求展开时再展开。',
      '5. 引用知识卡时写“参考：<卡片标题>”，不要虚构卡片。',
      '6. 不要输出“作为AI”之类的话，不要提及本提示词。'
    ].join('\n');
  }

  // ---------- 离线模板讲解 ----------
  function offlineExplain(evalInfo, curRes, ctx, cards) {
    var lines = [];
    lines.push('（离线模板讲解：在「设置 → AI 老师（LLM）」填写 OpenAI 兼容 API Key 后可由大模型自由讲解；以下为引擎事实 + 知识卡整理）');
    if (evalInfo) {
      lines.push('');
      var head = '结论：' + (evalInfo.color === 1 ? '黑' : '白') + ' ' + evalInfo.coord + ' 被引擎评为「' + (evalInfo.grade ? evalInfo.grade.text : '—') + '」';
      if (evalInfo.lossWinrate != null) head += '，掉胜率 ' + pct(evalInfo.lossWinrate);
      if (evalInfo.lossPoints != null) head += '，约损 ' + evalInfo.lossPoints.toFixed(1) + ' 目';
      lines.push(head + '。');
      lines.push('引擎首选：' + evalInfo.best.coord + '（胜率 ' + pct(evalInfo.best.winrate) +
        (evalInfo.best.scoreLead != null ? '，领先 ' + num(evalInfo.best.scoreLead, 1) + ' 目' : '') + '）' +
        (evalInfo.best.pv && evalInfo.best.pv.length ? '，预计变化 ' + evalInfo.best.pv.slice(0, 5).join(' → ') : '') + '。');
      if (evalInfo.actual) {
        lines.push('实战 ' + evalInfo.actual.coord + '：胜率 ' + pct(evalInfo.actual.winrate) +
          (evalInfo.actual.scoreLead != null ? '，领先 ' + num(evalInfo.actual.scoreLead, 1) + ' 目' : '') +
          (evalInfo.actual.order != null ? '，引擎排序第 ' + (evalInfo.actual.order + 1) + ' 位' : '') + '。');
      } else if (evalInfo.afterWinrate != null) {
        lines.push('实战 ' + evalInfo.coord + ' 后行棋方胜率约 ' + pct(evalInfo.afterWinrate) + '。');
      }
      if (evalInfo.grade && (evalInfo.grade.code === 'BLUNDER' || evalInfo.grade.code === 'MISTAKE')) {
        lines.push('对比：首选 ' + evalInfo.best.coord + ' 与实战 ' + evalInfo.coord + ' 的差距是主要损失来源' +
          (evalInfo.lossPoints != null ? '（约 ' + evalInfo.lossPoints.toFixed(1) + ' 目）' : '') +
          '；复盘时先看首选之后的预计变化，再想自己当时漏看了什么（气、断点、先后手或大场）。');
      } else if (evalInfo.grade && evalInfo.grade.code === 'GOOD') {
        lines.push('这手与引擎首选接近，方向判断正确，可以继续保持。');
      } else {
        lines.push('这手损失不大；如有更优选择也只是细微差别，不必过度纠结。');
      }
      lines.push('');
      lines.push('上一手之前局面的候选对比：');
      evalInfo.candidates.forEach(function (c, i) {
        lines.push('  ' + (i + 1) + '. ' + c.coord + '：胜率 ' + pct(c.winrate) + (c.scoreLead != null ? '，' + num(c.scoreLead, 1) + ' 目' : ''));
      });
    } else if (curRes && curRes.ok && curRes.candidates && curRes.candidates.length) {
      lines.push('结论：当前轮到' + (ctx.sideToMove === 1 ? '黑' : '白') + '方，引擎首选 ' +
        coordOf(curRes.candidates[0].x, curRes.candidates[0].y, ctx.size) + '（胜率 ' + pct(curRes.candidates[0].winrate) +
        (curRes.candidates[0].scoreLead != null ? '，领先 ' + num(curRes.candidates[0].scoreLead, 1) + ' 目' : '') + '）。');
    } else {
      lines.push('当前局面还没有引擎分析数据，可先点「AI 应手」或「局面提示」。');
    }
    if (curRes && curRes.ok && curRes.candidates && curRes.candidates.length) {
      lines.push('');
      lines.push('当前局面候选：');
      curRes.candidates.slice(0, 5).forEach(function (c, i) {
        lines.push('  ' + (i + 1) + '. ' + coordOf(c.x, c.y, ctx.size) + '：胜率 ' + pct(c.winrate) +
          (c.scoreLead != null ? '，领先 ' + num(c.scoreLead, 1) + ' 目' : '') +
          (c.visits != null ? '，访问 ' + c.visits : ''));
      });
    }
    if (cards && cards.length) {
      lines.push('');
      lines.push('参考知识卡：');
      cards.forEach(function (c) {
        lines.push('  · ' + c.title + '（' + c.category + '）：' + (c.snippet || '').slice(0, 140));
      });
      lines.push('可执行提醒：对照上面的知识卡，把首选变化在棋盘上摆一遍（点候选点看后续变化），再回到实战手比较差别。');
    }
    return lines.join('\n');
  }

  // ---------- 调用 LLM ----------
  function callLlm(userText, onDelta, extraMessages) {
    var s = getSettings();
    var D = api();
    if (!D || !s.apiKey) return Promise.resolve({ ok: false, error: '未配置 LLM' });
    var reqId = 'llm' + (++seq);
    var unsub = D.llm.onDelta(function (ev) {
      if (ev && ev.reqId === reqId && onDelta) {
        try { onDelta(ev.delta); } catch (e) {}
      }
    });
    var messages = [{ role: 'system', content: systemPrompt() }];
    (extraMessages || []).forEach(function (m) { messages.push(m); });
    messages.push({ role: 'user', content: userText });
    return D.llm.chat({
      reqId: reqId, baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model,
      messages: messages, stream: true, temperature: 0.4, maxTokens: 900
    }).then(function (res) {
      if (unsub) unsub();
      return res || { ok: false, error: 'LLM 无响应' };
    }).catch(function (e) {
      if (unsub) unsub();
      return { ok: false, error: String((e && e.message) || e) };
    });
  }

  // 老师统一回复入口：LLM 流式输出到气泡（Markdown 排版渲染，节流重绘）；失败或未配置则离线模板
  async function produceAnswer(userText, offlineText, extraMessages) {
    var body = addMsg('teacher', '');
    if (!body) return offlineText;
    if (!isConfigured()) {
      renderMd(body, offlineText);
      scrollChat();
      history.push({ role: 'assistant', content: offlineText });
      return offlineText;
    }
    body.textContent = '思考中…';
    var started = false, buf = '', lastPaint = 0, paintTimer = null;
    function paint(force) {
      var now = Date.now();
      if (!force && now - lastPaint < 110) {
        if (!paintTimer) paintTimer = setTimeout(function () { paintTimer = null; paint(true); }, 120);
        return;
      }
      if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
      lastPaint = now;
      renderMd(body, buf || '思考中…');
      scrollChat();
    }
    var res = await callLlm(userText, function (delta) {
      if (!started) { started = true; buf = ''; }
      buf += delta;
      paint(false);
    }, extraMessages);
    if (res && res.ok) {
      if (!started || !buf.trim()) buf = res.text || '(空回复)';
      paint(true);
      history.push({ role: 'assistant', content: buf });
      return buf;
    }
    var errNote = '\n\n（LLM 调用失败：' + ((res && res.error) || '未知错误') + '，已回退到离线模板）';
    var finalText = (started ? buf + '\n\n' : '') + offlineText + errNote;
    paint(true);
    renderMd(body, finalText);
    scrollChat();
    return finalText;
  }

  // ---------- 对外动作 ----------
  async function explainCurrentMove() {
    var A = app();
    if (!A) return null;
    if (chatBusy) return null;
    setChatButtonsBusy(true);
    try {
      await (window.Knowledge ? window.Knowledge.ready() : Promise.resolve());
      var ctx = A.getContext();
      addMsg('system', '正在分析当前局面与上一手（本地约数秒）…');
      var evalInfo = await evaluateLastMove(ctx);
      lastEval = evalInfo;
      var ctx2 = A.getContext();
      var curRes = ctx2.lastAnalysis;
      var cards = pickKnowledge(ctx2, evalInfo, '');
      var payload = buildContextText(ctx2, curRes, evalInfo, cards, { question: evalInfo ? '请讲解上一手（' + evalInfo.coord + '）下得怎么样、为什么，以及接下来怎么下。' : '请讲解当前局面：要点、候选选择与下一步计划。' });
      var off = offlineExplain(evalInfo, curRes, ctx2, cards);
      var extra = history.slice(-4);
      var answer = await produceAnswer(payload, off, extra);
      return answer;
    } catch (e) {
      addMsg('system', '讲解失败：' + ((e && e.message) || e));
      return null;
    } finally {
      setChatButtonsBusy(false);
    }
  }

  async function explainPosition() {
    var A = app();
    if (!A) return null;
    if (chatBusy) return null;
    setChatButtonsBusy(true);
    try {
      await (window.Knowledge ? window.Knowledge.ready() : Promise.resolve());
      addMsg('system', '正在分析当前局面…');
      var cur = await A.analyzeCurrentForTeacher(Math.max(300, A.getVisits ? A.getVisits() : 300));
      var ctx = A.getContext();
      var cards = pickKnowledge(ctx, null, '');
      var payload = buildContextText(ctx, cur, null, cards, { question: '请讲解当前局面：要点、候选点的差别，以及下一步的打算。' });
      var off = offlineExplain(null, cur, ctx, cards);
      return await produceAnswer(payload, off, history.slice(-4));
    } catch (e) {
      addMsg('system', '讲解失败：' + ((e && e.message) || e));
      return null;
    } finally {
      setChatButtonsBusy(false);
    }
  }

  async function sendChat() {
    var input = $('chat-input');
    if (!input) return null;
    var text = input.value.trim();
    if (!text || chatBusy) return null;
    input.value = '';
    addMsg('user', text);
    history.push({ role: 'user', content: text });
    if (chatBusy) return null;
    setChatButtonsBusy(true);
    try {
      await (window.Knowledge ? window.Knowledge.ready() : Promise.resolve());
      var A = app();
      var ctx = A ? A.getContext() : null;
      var cards = ctx ? pickKnowledge(ctx, lastEval, text) : [];
      var payload = ctx ? buildContextText(ctx, ctx.lastAnalysis, lastEval, cards, { question: text }) : ('【学生问题】' + text);
      var offLines = [];
      if (!isConfigured()) {
        offLines.push('（离线模板：在「设置 → AI 老师（LLM）」填 API Key 后，老师可以自由回答任意问题。下面是与问题相关的知识卡与当前局面摘要）');
        var hits = window.Knowledge ? window.Knowledge.search(text, { limit: 3 }) : [];
        if (hits.length) {
          hits.forEach(function (d, i) {
            offLines.push('');
            offLines.push((i + 1) + '. ' + d.title + '（' + d.category + '）');
            offLines.push((d.body || d.snippet || '').replace(/\s+/g, ' ').slice(0, 320));
          });
        } else if (cards.length) {
          offLines.push('');
          offLines.push('未直接命中关键词；以下知识卡与当前局面阶段相关：');
          cards.forEach(function (c) { offLines.push('· ' + c.title + '：' + (c.snippet || '').slice(0, 140)); });
        } else {
          offLines.push('');
          offLines.push('知识库里没有匹配的条目。可以直接点上方「讲当前手」或「讲当前局面」，让老师基于引擎分析讲解。');
        }
      } else if (cards.length) {
        offLines.push('（知识卡：' + cards.map(function (c) { return c.title; }).join('；') + '）');
      }
      return await produceAnswer(payload, offLines.join('\n'), history.slice(-8));
    } catch (e) {
      addMsg('system', '发送失败：' + ((e && e.message) || e));
      return null;
    } finally {
      setChatButtonsBusy(false);
    }
  }

  async function trainingPlan() {
    if (chatBusy) return null;
    setChatButtonsBusy(true);
    try {
      await (window.Knowledge ? window.Knowledge.ready() : Promise.resolve());
      var prof = window.Profile ? window.Profile.summary() : null;
      if (!prof) return null;
      var phase = prof.worstPhase || 'middle';
      var phaseName = prof.worstPhaseName || '中盘';
      var cards = window.Knowledge ? window.Knowledge.byPhase(phase, 4) : [];
      var lines = [];
      lines.push('【学生画像】水平：' + prof.levelName + (prof.rank ? '；段位/平台：' + prof.rank : '') + (prof.goal ? '；目标：' + prof.goal : ''));
      lines.push('【复盘统计】' + prof.headline);
      lines.push('【各阶段】' + prof.phases.map(function (p) {
        return p.name + '：分析 ' + p.n + ' 手，平均掉胜率 ' + pct(p.avgLoss) + '，恶手 ' + p.blunders + '，失误 ' + p.mistakes;
      }).join('；'));
      if (prof.recent.length) {
        lines.push('【近期问题手】' + prof.recent.slice(0, 8).map(function (m) {
          return '第' + m.moveNo + '手 ' + (m.color === 1 ? '黑' : '白') + ' ' + m.coord + '（掉胜率 ' + pct(m.loss) + '，' + (window.Profile.PHASE_NAMES[m.phase] || m.phase) + '）';
        }).join('；'));
      }
      lines.push('【可用训练素材（知识卡，含 drill 练习）】');
      cards.forEach(function (c, i) {
        lines.push('  ' + (i + 1) + '. ' + c.title + '：' + (c.body || '').replace(/\s+/g, ' ').slice(0, 240));
      });
      var off = [];
      off.push('（离线模板训练计划：配置 LLM 后可让老师根据你的画像动态生成）');
      off.push('');
      off.push('依据：' + (prof.reviews ? ('已复盘 ' + prof.reviews + ' 盘；' + (prof.weakness ? prof.weakness.text : '暂无明确薄弱阶段')) : '暂无复盘统计，以下为通用起步计划'));
      off.push('');
      off.push('本周训练计划（3 项 + 1 次复盘）：');
      off.push('1. 主攻薄弱环节「' + phaseName + '」：每天做 15 分钟专项练习（见下方素材），做错的题记下“当时第一感”和“正确第一感”的差别。');
      off.push('2. 每天 1 盘快棋（' + phaseName + '阶段刻意放慢 10 秒再落子），重点检查气、断点和先后手，再对照引擎候选。');
      off.push('3. 复盘 2 盘自己的棋：用「热力图 30v」复盘后，把' + phaseName + '阶段的恶手/失误逐手点开候选变化，抄下引擎首选的意图。');
      off.push('4. 周末用「全局研究 1000v」对 1 盘棋深研，再回到「画像」看薄弱阶段有没有下降。');
      if (cards.length) {
        off.push('');
        off.push('训练素材（来自本地知识卡）：');
        cards.forEach(function (c, i) {
          off.push('  ' + (i + 1) + '. ' + c.title + '：' + (c.body || '').replace(/\s+/g, ' ').slice(0, 180));
        });
      }
      var payload = lines.join('\n') + '\n\n请根据以上画像与统计，制定本周（7 天）围棋训练计划：3-4 个训练块，每块写清练什么、怎么练、用上面的哪张知识卡/什么题，最后给一条检核标准。不要编造数据。';
      var answer = await produceAnswer(payload, off.join('\n'), []);
      if ($('plan-out')) {
        renderMd($('plan-out'), answer);
        $('plan-out').style.display = '';
      }
      return answer;
    } catch (e) {
      addMsg('system', '生成训练计划失败：' + ((e && e.message) || e));
      return null;
    } finally {
      setChatButtonsBusy(false);
    }
  }

  // 供冒烟测试 / 无头调用：当前局面的离线讲解（必要时先分析）
  async function offlineExplainForCurrent() {
    var A = app();
    if (!A) return null;
    await (window.Knowledge ? window.Knowledge.ready() : Promise.resolve());
    var ctx = A.getContext();
    var cur = ctx.lastAnalysis;
    if (!cur || !cur.candidates || !cur.candidates.length) {
      cur = await A.analyzeCurrentForTeacher(120);
    }
    var cards = pickKnowledge(ctx, null, '');
    return offlineExplain(null, cur, ctx, cards);
  }

  // ---------- 知识卡检索 ----------
  async function searchKnowledge(query, renderBox) {
    if (!window.Knowledge) return [];
    await window.Knowledge.ready();
    var hits = window.Knowledge.search(query, { limit: 8 });
    var box = renderBox || $('kb-results');
    if (!box) return hits;
    box.innerHTML = '';
    if (!hits.length) {
      box.innerHTML = '<div class="tip">没有匹配的知识卡，换个说法试试（如：点三三、征子、官子先后手、断点）。</div>';
      return hits;
    }
    hits.forEach(function (d) {
      var item = document.createElement('div');
      item.className = 'kb-item';
      var h = document.createElement('div');
      h.className = 'kb-title';
      h.textContent = d.title + ' · ' + d.category;
      var s = document.createElement('div');
      s.className = 'kb-snippet';
      s.textContent = (d.body || d.snippet || '').replace(/\s+/g, ' ').slice(0, 260);
      item.appendChild(h);
      item.appendChild(s);
      box.appendChild(item);
    });
    return hits;
  }

  function clearChat() {
    history = [];
    lastEval = null;
    var box = ensureChatEl();
    if (box) box.innerHTML = '';
  }

  // ---------- 画像界面 ----------
  function renderProfile() {
    var P = window.Profile;
    if (!P) return;
    var prof = P.get();
    var sum = P.summary();
    if ($('prof-level')) $('prof-level').value = prof.level;
    if ($('prof-rank')) $('prof-rank').value = prof.rank || '';
    if ($('prof-goal')) $('prof-goal').value = prof.goal || '';
    var stats = $('prof-stats');
    if (stats) {
      stats.innerHTML = '';
      var items = [
        ['复盘盘数', String(sum.reviews)],
        ['分析手数', String(sum.analyzedMoves)],
        ['平均每手掉胜率', pct(sum.avgLoss)],
        ['恶手', String(sum.blunders)],
        ['失误', String(sum.mistakes)],
        ['小问题', String(sum.inaccuracies)]
      ];
      items.forEach(function (it) {
        var d = document.createElement('div');
        d.className = 'stat-cell';
        d.innerHTML = '<div class="stat-v"></div><div class="stat-k"></div>';
        d.querySelector('.stat-v').textContent = it[1];
        d.querySelector('.stat-k').textContent = it[0];
        stats.appendChild(d);
      });
    }
    var phases = $('prof-phases');
    if (phases) {
      phases.innerHTML = '';
      var maxAvg = 0.0001;
      sum.phases.forEach(function (p) { if (p.avgLoss > maxAvg) maxAvg = p.avgLoss; });
      sum.phases.forEach(function (p) {
        var row = document.createElement('div');
        row.className = 'phase-row' + (p.key === sum.worstPhase ? ' worst' : '');
        var label = document.createElement('span'); label.className = 'phase-name'; label.textContent = p.name;
        var barWrap = document.createElement('span'); barWrap.className = 'phase-bar-wrap';
        var bar = document.createElement('span'); bar.className = 'phase-bar';
        bar.style.width = p.n ? Math.max(4, Math.round((p.avgLoss / maxAvg) * 100)) + '%' : '0%';
        barWrap.appendChild(bar);
        var val = document.createElement('span'); val.className = 'phase-val';
        val.textContent = p.n ? (pct(p.avgLoss) + ' · 恶手 ' + p.blunders + ' / 失误 ' + p.mistakes + ' / ' + p.n + ' 手') : '暂无数据';
        row.appendChild(label); row.appendChild(barWrap); row.appendChild(val);
        phases.appendChild(row);
      });
    }
    var recent = $('prof-recent');
    if (recent) {
      recent.innerHTML = '';
      if (!sum.recent.length) {
        recent.innerHTML = '<div class="tip">完成一次复盘后，这里会列出近期损失最大的问题手。</div>';
      } else {
        sum.recent.forEach(function (m) {
          var row = document.createElement('div');
          row.className = 'recent-item';
          row.textContent = '第 ' + m.moveNo + ' 手 · ' + (m.color === 1 ? '黑' : '白') + ' ' + m.coord +
            ' · 掉胜率 ' + pct(m.loss) + ' · ' + (P.PHASE_NAMES[m.phase] || m.phase);
          recent.appendChild(row);
        });
      }
    }
    if ($('prof-headline')) $('prof-headline').textContent = sum.headline;
  }
  window.renderProfile = renderProfile;

  // 复盘结束时提示（老师与画像模块）
  window.onReviewFinished = function (review) {
    try {
      renderProfile();
      if (review) {
        var msg = '复盘完成：共 ' + review.totalMoves + ' 手，分析 ' + review.analyzed + ' 手，问题手 ' + (review.badMoves ? review.badMoves.length : 0) +
          ' 处。已记入「画像」；可以点「生成训练计划」或「讲当前手」让老师点评。';
        if (ensureChatEl()) addMsg('system', msg);
      }
    } catch (e) {}
  };

  // ---------- 绑定 ----------
  function bind(id, fn) {
    var el = $(id);
    if (!el) return;
    el.addEventListener('click', function (e) {
      e.preventDefault();
      fn(e);
    });
  }

  function bindUi() {
    bind('btn-explain', function () { explainCurrentMove(); });
    bind('btn-explain-pos', function () { explainPosition(); });
    bind('btn-plan', function () { trainingPlan(); });
    bind('btn-chat-clear', function () { clearChat(); });
    bind('btn-chat-send', function () { sendChat(); });
    var input = $('chat-input');
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.isComposing) {
          e.preventDefault();
          sendChat();
        }
      });
    }
    bind('btn-kb', function () {
      var q = $('kb-query') ? $('kb-query').value.trim() : '';
      if (!q) { if ($('kb-results')) $('kb-results').innerHTML = '<div class="tip">输入关键词，如：点三三、征子、官子先后手、断点。</div>'; return; }
      searchKnowledge(q);
    });
    if ($('kb-query')) {
      $('kb-query').addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); var b = $('btn-kb'); if (b) b.click(); }
      });
    }
    // 画像
    bind('btn-prof-save', function () {
      if (!window.Profile) return;
      window.Profile.setField('level', $('prof-level') ? $('prof-level').value : 'intermediate');
      window.Profile.setField('rank', $('prof-rank') ? $('prof-rank').value.trim() : '');
      window.Profile.setField('goal', $('prof-goal') ? $('prof-goal').value.trim() : '');
      renderProfile();
      var t = $('toast'); if (t) { t.textContent = '画像已保存到本机'; t.classList.add('show'); clearTimeout(t._timer); t._timer = setTimeout(function () { t.classList.remove('show'); }, 1600); }
    });
    bind('btn-prof-reset', function () {
      if (!window.Profile) return;
      if (!window.confirm('清空复盘统计与近期问题手？画像里的水平/段位/目标会保留。')) return;
      window.Profile.resetStats();
      renderProfile();
    });
    // LLM 设置：填入即自动保存（防抖 500ms），失焦/回车立即保存，填一次后常驻
    var llmSaveTimer = null;
    function autoSaveLlm() {
      saveSettingsRaw(settingsFromInputs());
      refreshLlmUi();
      if ($('llm-test-result')) $('llm-test-result').textContent = isConfigured() ? '已自动保存到本机 user-data（无需点保存）。' : '';
    }
    ['llm-base', 'llm-key', 'llm-model'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('input', function () {
        clearTimeout(llmSaveTimer);
        llmSaveTimer = setTimeout(autoSaveLlm, 500);
      });
      el.addEventListener('change', function () {
        clearTimeout(llmSaveTimer);
        autoSaveLlm();
      });
      el.addEventListener('blur', function () {
        clearTimeout(llmSaveTimer);
        autoSaveLlm();
      });
    });
    bind('btn-llm-save', function () {
      setSettings(settingsFromInputs());
      if ($('llm-test-result')) $('llm-test-result').textContent = isConfigured() ? '已保存到本机 user-data（会自动常驻，重开无需重填）；可点「测试连接」验证。' : '已保存（未填 Key，继续用离线模板）。';
    });
    bind('btn-llm-test', function () {
      var out = $('llm-test-result');
      // 先保存当前输入，再测试
      saveSettingsRaw(settingsFromInputs());
      refreshLlmUi();
      var s = getSettings();
      if (!api() || !s.apiKey) {
        if (out) out.textContent = '请先填写 API Key（会自动保存）后再测试。';
        return;
      }
      if (out) out.textContent = '正在测试连接：' + s.baseUrl + ' · ' + s.model + ' …';
      var D = api();
      D.llm.chat({
        reqId: 'test' + (++seq), baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model,
        messages: [{ role: 'user', content: '只回复两个字：正常' }], stream: false, temperature: 0, maxTokens: 16
      }).then(function (res) {
        if (out) out.textContent = res && res.ok ? ('连接成功，模型回复：' + String(res.text || '').trim().slice(0, 40)) : ('连接失败：' + ((res && res.error) || '未知错误'));
      }).catch(function (e) {
        if (out) out.textContent = '连接失败：' + ((e && e.message) || e);
      });
    });
  }

  // 初始化（脚本在 body 末尾加载，DOM 已就绪）
  refreshLlmUi();
  bindUi();
  renderProfile();

  window.Teacher = {
    DEFAULT_BASE: LLM_DEFAULT_BASE,
    DEFAULT_MODEL: LLM_DEFAULT_MODEL,
    getSettings: getSettings,
    setSettings: setSettings,
    isConfigured: isConfigured,
    refreshLlmUi: refreshLlmUi,
    explainCurrentMove: explainCurrentMove,
    explainPosition: explainPosition,
    sendChat: sendChat,
    trainingPlan: trainingPlan,
    offlineExplainForCurrent: offlineExplainForCurrent,
    searchKnowledge: searchKnowledge,
    clearChat: clearChat,
    renderProfile: renderProfile,
    getLastEval: function () { return lastEval; }
  };
})();
