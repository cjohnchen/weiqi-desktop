/*
 * 死活题模块 —— 围棋助手 Windows 版
 * 1) TsumegoFrame：移植自 kaorahi/lizgoban 的 src/tsumego_frame.js（GPL-3.0 原始算法，逐函数对照移植）：
 *    给定题目棋子，自动在题目外围生成"攻防外框"（边框中摆攻方子、其余空白按攻防面积配平填子、
 *    可选 ko 劫材模板），使引擎把局部死活当作全局局面来正确评估；同时给出分析区域。
 *    在 LizGoban 基础上增加一个可选的攻方覆盖（原版用启发式猜攻方，对"只有守方棋子"的眼形题会猜反）。
 * 2) TsumegoProblems：内置 6 道基础死活常型（直三/曲三/丁四 × 黑先杀白/白先活）。
 * 3) TsumegoLib.parseProblemSgf()：解析摆子型 SGF 死活题（AB/AW/PL/GN/SZ/KM）。
 *
 * 对外：window.Tsumego = { Frame:{build, guessAttacker}, Problems, parseProblemSgf }
 */
(function () {
  'use strict';

  // ===================== 通用小工具（对应 lizgoban 的 aa_* / random_flip 工具） =====================
  function aaSet(aa, i, j, v) {
    while (aa.length <= i) aa.push([]);
    var row = aa[i];
    while (row.length <= j) row.push(undefined);
    row[j] = v;
  }
  function aaEach(aa, f) {
    for (var i = 0; i < aa.length; i++) {
      var row = aa[i]; if (!row) continue;
      for (var j = 0; j < row.length; j++) if (row[j] !== undefined) f(row[j], i, j);
    }
  }
  function aaDup(aa) {
    var out = [];
    aaEach(aa, function (v, i, j) { aaSet(out, i, j, v ? Object.assign({}, v) : v); });
    return out;
  }
  function minBy(arr, f) {
    var best = arr[0], bv = f(best);
    for (var k = 1; k < arr.length; k++) { var v = f(arr[k]); if (v < bv) { bv = v; best = arr[k]; } }
    return best;
  }
  function xor(a, b) { return (!a) !== (!b); }
  function clip(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
  function seqFromTo(a, b) { var r = []; for (var k = a; k <= b; k++) r.push(k); return r; }
  // ij_flipper：与 lizgoban random_flip.js 一致（flip_i, flip_j, swap_ij）
  function makeFlipper(flipI, flipJ, swapIJ, size) {
    return function (ij) {
      var i = flipI ? size - 1 - ij[0] : ij[0];
      var j = flipJ ? size - 1 - ij[1] : ij[1];
      return swapIJ ? [j, i] : [i, j];
    };
  }

  // ===================== lizgoban tsumego_frame 移植 =====================
  // 约定：i = 行（自上而下 y），j = 列（自左而右 x）；stones 为二维 aa：stones[i][j] = {stone, black} 或补子 {tsumego_frame, black, tsumego_frame_region_mark}

  function putStone(stones, size, i, j, black, empty, regionMark) {
    if (i < 0 || size <= i || j < 0 || size <= j) return;
    aaSet(stones, i, j, empty ? {} : { tsumego_frame: true, black: !!black, tsumego_frame_region_mark: regionMark });
  }
  function insideP(i, j, fr) {
    return clip(i, fr[0], fr[1]) === i && clip(j, fr[2], fr[3]) === j;
  }
  function flipStones(stones, spec, size) {
    var out = [];
    var f = makeFlipper(spec[0], spec[1], spec[2], size);
    aaEach(stones, function (z, i, j) { var ij = f([i, j]); aaSet(out, ij[0], ij[1], z); });
    return out;
  }
  function guessBlackToAttack(extrema, size) {
    var height = function (k) { return size - Math.abs(k - (size - 1) / 2); };
    var height2 = function (z) { return height(z.i) + height(z.j); };
    var s = 0;
    extrema.forEach(function (z) { s += (z.black ? 1 : -1) * height2(z); });
    return s > 0;
  }
  function putBorder(stones, size, fr, isBlack) {
    var i0 = fr[0], i1 = fr[1], j0 = fr[2], j1 = fr[3];
    var ijFor = function (k, at, rev) { return rev ? [at, k] : [k, at]; };
    var put = function (k, at, rev) { var ij = ijFor(k, at, rev); putStone(stones, size, ij[0], ij[1], isBlack, false, true); };
    var putLine = function (from, to, at, rev) { seqFromTo(from, to).forEach(function (k) { put(k, at, rev); }); };
    var putTwin = function (from, to, at0, at1, rev) { [at0, at1].forEach(function (at) { putLine(from, to, at, rev); }); };
    putTwin(i0, i1, j0, j1, false); putTwin(j0, j1, i0, i1, true);
  }
  function putOutside(stones, size, fr, blackToAttack, blackToPlay, komi) {
    var count = 0;
    var offenceToWin = 5, offenseKomi = (blackToAttack ? 1 : -1) * komi;
    var defenseArea = (size * size - offenseKomi - offenceToWin) / 2;
    var blackP = function () { return xor(blackToAttack, count <= defenseArea); };
    var emptyP = function (i, j) { return ((i + j) % 2 === 0) && Math.abs(count - defenseArea) > size; };
    var put = function (i, j) {
      if (insideP(i, j, fr)) return;
      count++;
      putStone(stones, size, i, j, blackP(), emptyP(i, j));
    };
    for (var i = 0; i < size; i++) for (var j = 0; j < size; j++) put(i, j);
  }
  // ko 劫材模板（与 lizgoban 相同的两套 pattern；[pattern, topP, leftP]）
  var OFFENSE_KO_THREAT = ['....OOOX.', '.....XXXX'];
  var DEFENSE_KO_THREAT = ['..', '..', 'X.', 'XO', 'OO', '.O'];
  function putKoThreat(stones, size, fr, blackToAttack, blackToPlay, koMode) {
    if (koMode === 'no_ko_threat') return;
    var forOffense = xor(koMode, xor(blackToAttack, blackToPlay));
    var spec = forOffense ? [OFFENSE_KO_THREAT, true, false] : [DEFENSE_KO_THREAT, false, true];
    var aa = spec[0].map(function (s) { return s.split(''); });
    var width = aa[0].length, height = aa.length;
    var put = function (ch, i, j) {
      var conv = function (t) { var k = t[0], normal = t[1], len = t[2]; return (normal ? 0 : size - len) + k; };
      var ij = [conv([i, spec[1], height]), conv([j, spec[2], width])];
      if (insideP(ij[0], ij[1], fr)) return;
      var black = xor(blackToAttack, ch === 'O');
      putStone(stones, size, ij[0], ij[1], black, ch === '.');
    };
    for (var i = 0; i < height; i++) for (var j = 0; j < width; j++) put(aa[i][j], i, j);
  }

  // 核心递归：与 lizgoban tsumego_frame_stones 一一对应
  function frameStones(orig, size, komi, blackToPlay, koMode, forcedAttacker) {
    var stones = aaDup(orig);
    var ijs = [];
    aaEach(stones, function (h, i, j) { if (h && h.stone) ijs.push({ i: i, j: j, black: !!h.black }); });
    if (!ijs.length) return [];
    // 识别角/边/中腹：离边 <=2 路的范围吸附到边（不在 1 线外摆边框子）
    var near = 2;
    var snap = function (to) { return function (k) { return Math.abs(k - to) <= near ? to : k; }; };
    var snap0 = snap(0), snapS = snap(size - 1);
    var top = minBy(ijs, function (z) { return z.i; });
    var bottom = minBy(ijs, function (z) { return -z.i; });
    var left = minBy(ijs, function (z) { return z.j; });
    var right = minBy(ijs, function (z) { return -z.j; });
    var imin = snap0(top.i), imax = snapS(bottom.i), jmin = snap0(left.j), jmax = snapS(right.j);
    // 翻转/转置，把题目摆到左上角标准化（原版注释：不要混用 flip 与 swap）
    var needFlip = function (kmin, kmax) { return kmin < size - kmax - 1; };
    var spec = (imin < jmin) ? [false, false, true]
      : [needFlip(imin, imax), needFlip(jmin, jmax), false];
    if (spec[0] || spec[1] || spec[2]) {
      var flip = function (ss) { return flipStones(ss, spec, size); };
      return flip(frameStones(flip(stones), size, komi, blackToPlay, koMode, forcedAttacker));
    }
    // 外框：题目范围外扩 2 路
    var margin = 2;
    var fr = [imin - margin, imax + margin, jmin - margin, jmax + margin];
    var blackToAttack = (forcedAttacker === 1 || forcedAttacker === 2)
      ? (forcedAttacker === 1)
      : guessBlackToAttack([top, bottom, left, right], size);
    putBorder(stones, size, fr, blackToAttack);
    putOutside(stones, size, fr, blackToAttack, blackToPlay, komi);
    putKoThreat(stones, size, fr, blackToAttack, blackToPlay, koMode);
    return stones;
  }

  // 对外入口：stones = [{x,y,color}]（color 1 黑 2 白）
  // opts: { attacker: 0 自动 | 1 黑攻 | 2 白攻, blackToPlay: bool, koMode: undefined|true|'no_ko_threat' }
  // 返回 { fill:[{x,y,color}], region:[[i0,i1],[j0,j1]]|null }
  function build(size, stones, komi, opts) {
    opts = opts || {};
    var aa = [];
    (stones || []).forEach(function (s) {
      if (s.x < 0 || s.y < 0 || s.x >= size || s.y >= size || !s.color) return;
      aaSet(aa, s.y, s.x, { stone: true, black: s.color === 1 });
    });
    var bturn = opts.blackToPlay != null ? !!opts.blackToPlay : true;
    var koMode = opts.koMode;
    var filled = frameStones(aa, size, komi != null ? komi : 7.5, bturn, koMode, opts.attacker || 0);
    var fill = [], regionPos = [];
    aaEach(filled, function (s, i, j) {
      if (!s || !s.tsumego_frame) return;
      fill.push({ x: j, y: i, color: s.black ? 1 : 2 });
      if (s.tsumego_frame_region_mark) regionPos.push([i, j]);
    });
    var region = null;
    if (regionPos.length) {
      var is = regionPos.map(function (p) { return p[0]; }), js = regionPos.map(function (p) { return p[1]; });
      var r = [[Math.min.apply(null, is), Math.max.apply(null, is)], [Math.min.apply(null, js), Math.max.apply(null, js)]];
      region = (r[0][0] < r[0][1] && r[1][0] < r[1][1]) ? r : null;
    }
    return { fill: fill, region: region };
  }

  // 攻方启发式（给导入的题目显示"自动"结果用）：返回 1 黑攻 / 2 白攻
  function guessAttacker(size, stones) {
    var aa = [];
    var ijs = [];
    (stones || []).forEach(function (s) {
      if (!s.color) return;
      aaSet(aa, s.y, s.x, { stone: true, black: s.color === 1 });
      ijs.push({ i: s.y, j: s.x, black: s.color === 1 });
    });
    if (!ijs.length) return 1;
    // 只有一色棋子：题目通常只画了被攻的守方（眼形/被围的一块），此时把另一色当攻方
    var hasB = ijs.some(function (z) { return z.black; }), hasW = ijs.some(function (z) { return !z.black; });
    if (hasB && !hasW) return 2;
    if (hasW && !hasB) return 1;
    var top = minBy(ijs, function (z) { return z.i; }), bottom = minBy(ijs, function (z) { return -z.i; });
    var left = minBy(ijs, function (z) { return z.j; }), right = minBy(ijs, function (z) { return -z.j; });
    return guessBlackToAttack([top, bottom, left, right], size) ? 1 : 2;
  }

  // ===================== 着手类型：黑先杀 / 白先活（另附 白先杀 / 黑先活） =====================
  // 一条死活题 = (先行方 toPlay, 攻方 attacker)；守方 = 另一色（被攻杀/做活的目标）
  var TYPE_META = {
    'black-kill': { toPlay: 1, attacker: 1, label: '黑先杀', desc: '黑先，杀白棋' },
    'white-live': { toPlay: 2, attacker: 1, label: '白先活', desc: '白先，白棋做活' },
    'white-kill': { toPlay: 2, attacker: 2, label: '白先杀', desc: '白先，杀黑棋' },
    'black-live': { toPlay: 1, attacker: 2, label: '黑先活', desc: '黑先，黑棋做活' }
  };
  function typeFrom(toPlay, attacker) {
    if (attacker === 1) return toPlay === 1 ? 'black-kill' : 'white-live';
    return toPlay === 2 ? 'white-kill' : 'black-live';
  }
  // 推断一道题的着手类型：显式 type 优先，其次 攻方显式指定，最后按棋子猜攻方
  function inferType(problem) {
    if (problem && problem.type && TYPE_META[problem.type]) return problem.type;
    var toPlay = problem && problem.toPlay === 2 ? 2 : 1;
    var attacker = (problem && (problem.attacker === 1 || problem.attacker === 2))
      ? problem.attacker
      : guessAttacker((problem && problem.size) || 19, (problem && problem.setup) || []);
    return typeFrom(toPlay, attacker);
  }

  // ===================== 题目 SGF 解析（摆子型） =====================
  function parseProblemSgf(text, fallbackName) {
    if (!text || typeof text !== 'string') return null;
    var size = 19, komi = 7.5, toPlay = 1, name = fallbackName || '导入的死活题';
    var setup = [], seen = {};
    var m = text.match(/SZ\s*\[\s*(\d+)\s*\]/i);
    if (m) { var s = parseInt(m[1], 10); if (s >= 5 && s <= 19) size = s; }
    m = text.match(/KM\s*\[\s*(-?\d+(?:\.\d+)?)\s*\]/i);
    if (m) { var k = parseFloat(m[1]); if (isFinite(k)) komi = k; }
    m = text.match(/PL\s*\[\s*([BW])\s*\]/i);
    if (m) toPlay = m[1].toUpperCase() === 'W' ? 2 : 1;
    m = text.match(/GN\s*\[\s*([^\]]*?)\s*\]/i);
    if (m && m[1]) name = m[1];
    function add(prop, color) {
      var re = new RegExp(prop + '\\s*((?:\\s*\\[[^\\]]*\\])+)', 'gi'), mm;
      while ((mm = re.exec(text))) {
        var vals = mm[1].match(/\[([^\]]*)\]/g) || [];
        vals.forEach(function (v) {
          var c = v.slice(1, -1).trim().toLowerCase();
          if (c.length < 2) return;
          var x = c.charCodeAt(0) - 97, y = c.charCodeAt(1) - 97;
          if (x < 0 || y < 0 || x >= size || y >= size) return;
          var key = x + ',' + y;
          if (seen[key]) return;
          seen[key] = 1;
          setup.push({ x: x, y: y, color: color });
        });
      }
    }
    add('AB', 1); add('AW', 2);
    if (!setup.length) return null;
    var att = guessAttacker(size, setup);
    return { name: name, size: size, komi: komi, setup: setup, toPlay: toPlay, attacker: att, type: typeFrom(toPlay, att) };
  }

  // ===================== 内置题目（基础死活常型，左上角，19 路） =====================
  // 坐标说明：SGF 字母 a=0 列/行 → aa=A19, ab=A18 ...；以下 shapes 用 {x,y} 列出，x 列(0=A)，y 行(0=第19行)
  function P(x, y, color) { return { x: x, y: y, color: color }; }
  // 角上直三：空 A18,B18,C18；白 A17-A19 / C17-C19 / D17-D19
  var STRAIGHT3_W = [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [2, 2], [1, 2], [0, 2]];
  // 角上曲三：空 A18,B18,B17；白 A19,B19,C19,C18,C17,C16,B16,A16,A17
  var BENT3_W = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [2, 3], [1, 3], [0, 3], [0, 2]];
  // 角上丁四：空 A18,B18,C18,B17；白 A19-D19 / D18,D17 / C17,C16,B16,A16,A17
  var T4_W = [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [2, 2], [2, 3], [1, 3], [0, 3], [0, 2]];

  function makeProblem(id, name, whiteCells, toPlay, hintText) {
    var setup = whiteCells.map(function (c) { return P(c[0], c[1], 2); });
    var type = toPlay === 1 ? 'black-kill' : 'white-live';
    return {
      id: id, name: name, size: 19, komi: 7.5, setup: setup, toPlay: toPlay,
      attacker: 1,          // 白棋被攻（黑杀白）
      defender: 2, type: type,
      task: TYPE_META[type].label,
      desc: hintText || ''
    };
  }

  var PROBLEMS = [
    makeProblem('straight3-kill', '角上直三 · 黑先杀', STRAIGHT3_W, 1, '三子直线排列的眼形，黑棋点在正中要点即杀；白先占要点则两眼成活。'),
    makeProblem('bent3-kill', '角上曲三 · 黑先杀', BENT3_W, 1, '弯成曲尺的三点眼形，黑棋点在拐角要点即杀。'),
    makeProblem('t4-kill', '角上丁四 · 黑先杀', T4_W, 1, '“丁”字形四点眼形，黑棋点在丁字中心要点即杀。'),
    makeProblem('straight3-live', '角上直三 · 白先活', STRAIGHT3_W, 2, '白先：在直三正中要点自查一手，做出两眼成活。'),
    makeProblem('bent3-live', '角上曲三 · 白先活', BENT3_W, 2, '白先：在曲三拐角要点自查一手，做成两眼。'),
    makeProblem('t4-live', '角上丁四 · 白先活', T4_W, 2, '白先：在丁四中心要点自查一手，做出两眼。')
  ];

  window.Tsumego = {
    Frame: { build: build, guessAttacker: guessAttacker },
    Problems: PROBLEMS,
    parseProblemSgf: parseProblemSgf,
    TYPE_META: TYPE_META,
    typeFrom: typeFrom,
    inferType: inferType
  };
})();
