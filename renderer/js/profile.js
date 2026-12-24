/*
 * 学生画像 —— 围棋助手 Windows 版（本地持久化 localStorage）
 * 每次「热力图 / 全局研究」复盘完成后自动记录：逐手掉胜率、阶段弱点、问题手。
 * 对外 window.Profile：
 *   get(), save(), setField(k,v), summary(), recordReview(review), resetStats()
 */
(function () {
  'use strict';

  var KEY = 'wz_profile_v1';
  var LEVELS = {
    beginner: '入门',
    intermediate: '级位 / 中级',
    advanced: '高级 / 高段',
    dan: '段位'
  };
  var PHASES = [
    { key: 'opening', name: '布局' },
    { key: 'middle', name: '中盘' },
    { key: 'endgame', name: '官子' }
  ];

  function emptyStats() {
    return {
      reviews: 0,
      analyzedMoves: 0,
      lossSum: 0,
      blunders: 0,
      mistakes: 0,
      inaccuracies: 0,
      phases: {
        opening: { n: 0, lossSum: 0, blunders: 0, mistakes: 0 },
        middle: { n: 0, lossSum: 0, blunders: 0, mistakes: 0 },
        endgame: { n: 0, lossSum: 0, blunders: 0, mistakes: 0 }
      },
      recent: [],
      lastReview: null
    };
  }
  function emptyProfile() {
    return { level: 'intermediate', rank: '', goal: '', stats: emptyStats(), updatedAt: 0 };
  }
  function read() {
    try {
      var p = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!p || typeof p !== 'object') return emptyProfile();
      if (!p.stats) p.stats = emptyStats();
      if (!p.stats.phases) p.stats.phases = emptyStats().phases;
      if (!Array.isArray(p.stats.recent)) p.stats.recent = [];
      if (!p.level) p.level = 'intermediate';
      return p;
    } catch (e) {
      return emptyProfile();
    }
  }
  function write(p) {
    p.updatedAt = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e) {}
    return p;
  }
  function get() { return read(); }
  function setField(k, v) {
    var p = read();
    p[k] = v;
    return write(p);
  }
  function phaseOf(moveNo, totalMoves) {
    if (!totalMoves || totalMoves < 8) return 'opening';
    var f = moveNo / totalMoves;
    if (f < 0.25) return 'opening';
    if (f < 0.75) return 'middle';
    return 'endgame';
  }

  function recordReview(review) {
    if (!review || !review.evals || !review.evals.length) return read();
    var p = read();
    var st = p.stats;
    var total = review.totalMoves || review.analyzed || 1;
    st.reviews += 1;
    st.lastReview = {
      at: Date.now(),
      mode: review.mode || 'quick',
      totalMoves: review.totalMoves || 0,
      analyzed: review.analyzed || 0,
      blunders: 0,
      mistakes: 0,
      inaccuracies: 0,
      avgLoss: 0,
      worstPhase: null
    };
    var sumLoss = 0;
    review.evals.forEach(function (ev) {
      var loss = Math.max(0, ev.loss || 0);
      sumLoss += loss;
      st.analyzedMoves += 1;
      st.lossSum += loss;
      var ph = phaseOf(ev.moveNo, total);
      var ps = st.phases[ph] || (st.phases[ph] = { n: 0, lossSum: 0, blunders: 0, mistakes: 0 });
      ps.n += 1;
      ps.lossSum += loss;
      var pts = ev.lossPts != null && isFinite(ev.lossPts) ? ev.lossPts : 0;
      if (loss >= 0.10 || pts >= 5.0) {
        st.blunders += 1;
        ps.blunders += 1;
        st.lastReview.blunders += 1;
      } else if (loss >= 0.05 || pts >= 2.5) {
        st.mistakes += 1;
        ps.mistakes += 1;
        st.lastReview.mistakes += 1;
      } else if (loss >= 0.02 || pts >= 0.8) {
        st.inaccuracies += 1;
        st.lastReview.inaccuracies += 1;
      }
    });
    st.lastReview.avgLoss = review.evals.length ? sumLoss / review.evals.length : 0;
    // 近期问题手（按损失从大到小取前 5）
    var top = (review.badMoves || []).slice().sort(function (a, b) { return b.loss - a.loss; }).slice(0, 5);
    var at = Date.now();
    top.forEach(function (m) {
      st.recent.unshift({
        at: at,
        moveNo: m.moveNo,
        color: m.color,
        coord: m.coord,
        loss: m.loss,
        lossPts: m.lossPts != null ? m.lossPts : null,
        phase: phaseOf(m.moveNo, total)
      });
    });
    if (st.recent.length > 30) st.recent.length = 30;
    write(p);
    return p;
  }

  function summary() {
    var p = read();
    var st = p.stats;
    var phases = PHASES.map(function (ph) {
      var s = st.phases[ph.key] || { n: 0, lossSum: 0, blunders: 0, mistakes: 0 };
      return {
        key: ph.key,
        name: ph.name,
        n: s.n,
        blunders: s.blunders,
        mistakes: s.mistakes,
        avgLoss: s.n ? s.lossSum / s.n : 0
      };
    });
    var played = phases.filter(function (x) { return x.n > 0; });
    var worst = played.slice().sort(function (a, b) { return b.avgLoss - a.avgLoss; })[0] || null;
    var avgLoss = st.analyzedMoves ? st.lossSum / st.analyzedMoves : 0;
    var headline;
    if (!st.reviews) {
      headline = '还没有复盘统计；在「棋谱 → 热力图 60v / 全局研究 1000v」复盘一盘后会记录到这里。';
    } else {
      headline = '已复盘 ' + st.reviews + ' 盘 · 分析 ' + st.analyzedMoves + ' 手 · 平均每手掉胜率 ' + (avgLoss * 100).toFixed(1) + '%' +
        (worst ? ' · 薄弱阶段：' + worst.name : '');
    }
    var weakness = null;
    if (worst) {
      var parts = [];
      if (worst.avgLoss >= 0.02) parts.push('每手平均掉胜率 ' + (worst.avgLoss * 100).toFixed(1) + '%');
      if (worst.blunders) parts.push('恶手 ' + worst.blunders + ' 手');
      if (worst.mistakes) parts.push('失误 ' + worst.mistakes + ' 手');
      weakness = { phase: worst.key, phaseName: worst.name, text: worst.name + '阶段' + (parts.length ? '：' + parts.join('，') : '需要继续观察') };
    }
    return {
      level: p.level,
      levelName: LEVELS[p.level] || p.level,
      rank: p.rank || '',
      goal: p.goal || '',
      headline: headline,
      reviews: st.reviews,
      analyzedMoves: st.analyzedMoves,
      avgLoss: avgLoss,
      blunders: st.blunders,
      mistakes: st.mistakes,
      inaccuracies: st.inaccuracies,
      phases: phases,
      worstPhase: worst ? worst.key : null,
      worstPhaseName: worst ? worst.name : null,
      weakness: weakness,
      recent: st.recent.slice(0, 10),
      lastReview: st.lastReview
    };
  }

  function resetStats() {
    var p = read();
    p.stats = emptyStats();
    return write(p);
  }

  window.Profile = {
    LEVELS: LEVELS,
    PHASE_NAMES: { opening: '布局', middle: '中盘', endgame: '官子' },
    get: get,
    setField: setField,
    recordReview: recordReview,
    summary: summary,
    resetStats: resetStats,
    save: function () { return write(read()); }
  };
})();
