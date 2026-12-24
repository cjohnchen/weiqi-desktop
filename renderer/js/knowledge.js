/*
 * 本地围棋知识库 —— 围棋助手 Windows 版
 * 数据来自 GoAgent（MIT）的 data/knowledge：教学文档（markdown）+ 结构化教学卡（p0 / 定式 / 棋形 / 常见棋形）。
 * 对外 window.Knowledge：
 *   ready() -> Promise，count()，search(text, {phase, limit}) -> [{id,title,category,phase,tags,snippet,body,source}]
 *   byPhase(phase, limit)，categories()
 */
(function () {
  'use strict';

  var PHASE_ZH = { opening: '布局', middle: '中盘', middlegame: '中盘', endgame: '官子', any: '' };
  var CATEGORY_ZH = {
    joseki: '定式', tesuji: '手筋', shapes: '棋形', shape: '棋形', 'shape-recognition': '棋形',
    'life-death': '死活', endgame: '官子', ko: '劫争', proverbs: '棋谚', strategy: '战略',
    concept: '概念', error_type: '常见错误', position_pattern: '局面模式', review_method: '复盘方法', training: '训练', pattern: '棋形'
  };

  var docs = [];
  var loaded = false;
  var loading = null;

  function readText(rel) {
    if (window.WeiqiDesktop && window.WeiqiDesktop.readResource) {
      return window.WeiqiDesktop.readResource(rel).then(function (r) {
        if (r && r.ok) return r.text;
        throw new Error('读取失败：' + rel + ' ' + ((r && r.error) || ''));
      });
    }
    return fetch(rel).then(function (r) {
      if (!r.ok) throw new Error('读取失败：' + rel);
      return r.text();
    });
  }
  function readJson(rel) {
    return readText(rel).then(function (t) { return JSON.parse(t); });
  }
  function normPhase(p) {
    if (!p) return ['any'];
    if (Array.isArray(p)) return p.map(function (x) { return x === 'middlegame' ? 'middle' : x; });
    return [p === 'middlegame' ? 'middle' : p];
  }
  function stripMd(md) {
    return String(md || '')
      .replace(/^---[\s\S]*?\n---\s*/m, '')
      .replace(/^#+\s*/gm, '')
      .replace(/[*_`>#]/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function snippet(text, n) {
    var t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  function addMdDocs(entries, texts) {
    entries.forEach(function (e, i) {
      var raw = texts[i];
      if (!raw) return;
      var title = (raw.match(/^#\s+(.+)$/m) || [])[1] || e.id;
      var body = stripMd(raw).replace(title, '').trim();
      docs.push({
        id: e.id || ('md-' + i),
        title: title.trim(),
        category: e.category || 'knowledge',
        phase: normPhase(e.phase || 'any'),
        tags: (e.tags || []).concat(e.levels || []),
        body: body,
        snippet: snippet(body, 200),
        source: 'knowledge/' + (e.file || '')
      });
    });
  }
  function addP0(cards) {
    cards.forEach(function (c) {
      var body = [c.summary, c.coachLong || c.coachShort, c.drill ? '练习：' + c.drill : ''].filter(Boolean).join('\n');
      docs.push({
        id: 'p0-' + c.id,
        title: c.title,
        category: 'p0-' + (c.kind || 'card'),
        phase: normPhase(c.phase || 'any'),
        tags: (c.tags || []).concat(c.errorTypes || [], c.katagoSignals || []),
        body: body,
        snippet: snippet(c.coachShort || c.summary || body, 200),
        source: 'knowledge/p0-cards.json'
      });
    });
  }
  function addJoseki(cards) {
    cards.forEach(function (c) {
      var vars = (c.variations || []).slice(0, 4).map(function (v) { return v.name + '：' + (v.mainLine || ''); }).join('\n');
      var body = [c.recognition, '正确思路：' + (c.correctThinking || ''), '常见误区：' + (c.wrongThinking || ''), vars].filter(Boolean).join('\n');
      docs.push({
        id: 'joseki-' + c.id,
        title: c.name || c.id,
        category: 'joseki',
        phase: ['opening'],
        tags: (c.family ? [c.family] : []).concat(['定式', '角部']),
        body: body,
        snippet: snippet(c.recognition || body, 200),
        source: 'knowledge/joseki-pattern-cards.json'
      });
    });
  }
  function addPatterns(cards) {
    cards.forEach(function (c) {
      var teaching = c.teaching || {};
      var body = [teaching.recognition, teaching.correctIdea, teaching.wrongThinking, teaching.memoryCue]
        .concat((c.variations || []).slice(0, 3).map(function (v) { return v.name + '：' + (v.mainLine || ''); }))
        .filter(Boolean).join('\n');
      docs.push({
        id: 'pat-' + c.id,
        title: c.title || c.id,
        category: c.category || 'pattern',
        phase: normPhase(c.phase || 'any'),
        tags: (c.tags || []).concat(c.aliases || []),
        body: body,
        snippet: snippet(teaching.recognition || body, 200),
        source: 'knowledge/pattern-cards.json'
      });
    });
  }
  function addShapes(cards) {
    cards.forEach(function (c) {
      var t = c.teaching || {};
      var body = [t.recognition, '正确思路：' + (t.correctThinking || ''), '常见误区：' + (t.wrongThinking || '')].filter(Boolean).join('\n');
      docs.push({
        id: 'shape-' + c.id,
        title: c.title || c.id,
        category: 'shape-recognition',
        phase: normPhase(c.phase || 'any'),
        tags: (c.tags || []).concat(c.shapeType ? [c.shapeType] : []),
        body: body,
        snippet: snippet(t.recognition || body, 200),
        source: 'knowledge/shape-pattern-cards-v1.json'
      });
    });
  }

  function load() {
    if (loaded) return Promise.resolve();
    if (loading) return loading;
    loading = readJson('knowledge/index.json')
      .then(function (index) {
        return Promise.all(index.map(function (e) { return readText('knowledge/' + e.file).catch(function () { return ''; }); }))
          .then(function (texts) { addMdDocs(index, texts); });
      })
      .catch(function () { /* 知识索引缺失不阻塞应用 */ })
      .then(function () { return readJson('knowledge/p0-cards.json').catch(function () { return []; }); })
      .then(addP0)
      .then(function () { return readJson('knowledge/joseki-pattern-cards.json').catch(function () { return []; }); })
      .then(addJoseki)
      .then(function () { return readJson('knowledge/pattern-cards.json').catch(function () { return []; }); })
      .then(addPatterns)
      .then(function () { return readJson('knowledge/shape-pattern-cards-v1.json').catch(function () { return []; }); })
      .then(addShapes)
      .then(function () {
        loaded = true;
        loading = null;
      });
    return loading;
  }

  // 分词：英文/数字按词，中文按二元组（并保留整词匹配加权）
  function tokenize(text) {
    var s = String(text || '').toLowerCase();
    var terms = [];
    var latin = s.match(/[a-z0-9_]{2,}/g) || [];
    latin.forEach(function (w) { terms.push(w); });
    var cjk = s.replace(/[^\u4e00-\u9fff]+/g, ' ').split(/\s+/).filter(Boolean);
    cjk.forEach(function (seg) {
      if (seg.length === 1) terms.push(seg);
      for (var i = 0; i < seg.length - 1; i++) terms.push(seg.slice(i, i + 2));
      if (seg.length <= 6) terms.push(seg);
    });
    var seen = {}, out = [];
    terms.forEach(function (t) { if (!seen[t]) { seen[t] = 1; out.push(t); } });
    return out;
  }

  function scoreDoc(doc, terms, whole) {
    var title = doc.title.toLowerCase();
    var tags = (doc.tags || []).join(' ').toLowerCase();
    var body = (doc.body || '').toLowerCase();
    var score = 0;
    terms.forEach(function (t) {
      if (!t) return;
      if (title.indexOf(t) >= 0) score += 6;
      if (tags.indexOf(t) >= 0) score += 4;
      var idx = body.indexOf(t);
      if (idx >= 0) {
        score += 1.5;
        var second = body.indexOf(t, idx + t.length);
        if (second >= 0) score += 0.8;
      }
    });
    if (whole && whole.length >= 2) {
      if (title.indexOf(whole) >= 0) score += 10;
      else if (tags.indexOf(whole) >= 0) score += 6;
      else if (body.indexOf(whole) >= 0) score += 3;
    }
    return score;
  }

  function search(text, opts) {
    opts = opts || {};
    var phase = opts.phase && opts.phase !== 'any' ? opts.phase : null;
    var limit = opts.limit || 5;
    var whole = String(text || '').trim().toLowerCase();
    var terms = tokenize(whole);
    if (!terms.length) return [];
    var scored = [];
    docs.forEach(function (doc) {
      if (phase && doc.phase.indexOf(phase) < 0 && doc.phase.indexOf('any') < 0) return;
      var sc = scoreDoc(doc, terms, whole);
      if (sc > 0) scored.push({ doc: doc, score: sc });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, limit).map(function (x) { return x.doc; });
  }

  function byPhase(phase, limit) {
    var out = docs.filter(function (d) { return d.phase.indexOf(phase) >= 0 || d.phase.indexOf('any') >= 0; });
    // 优先结构化教学卡（有可执行建议/练习）
    out.sort(function (a, b) {
      var pa = a.category.indexOf('p0-') === 0 ? 0 : (a.category === 'joseki' ? 1 : 2);
      var pb = b.category.indexOf('p0-') === 0 ? 0 : (b.category === 'joseki' ? 1 : 2);
      return pa - pb;
    });
    return out.slice(0, limit || 4);
  }

  function categories() {
    var m = {};
    docs.forEach(function (d) {
      var k = d.category.replace(/^p0-.*/, 'cards');
      k = CATEGORY_ZH[k] || CATEGORY_ZH[d.category] || k;
      m[k] = (m[k] || 0) + 1;
    });
    return m;
  }

  window.Knowledge = {
    ready: load,
    count: function () { return docs.length; },
    search: search,
    byPhase: byPhase,
    categories: categories,
    phaseZh: function (p) { return PHASE_ZH[p] || p; }
  };
})();
