/*
 * 围棋助手 —— 主逻辑
 * 依赖：SGF, GoBoard, Zhizi, Ku, socket.io
 */
(function () {
  'use strict';

  var engine = new GoBoard.Engine(19);
  var currentKifuId = null;
  var komi = 7.5;
  var size = 19;
  var showHints = [];       // 当前局面的候选点（完整数据）；棋盘只画前 6 个
  var selectedCand = -1;    // 当前选中看后续的候选下标
  var pvMoves = [];         // 选中候选的后续变化（半透明棋子）
  var pickSeq = 0;          // 用户点选候选的代号：在途分析返回时据此判断是否清掉用户刚选的变化
  var lastAnalysis = null;
  var busy = false;
  var CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']; // 棋盘候选点中文序号
  var reviewTimer = null;   // 复盘翻手自动提示的防抖定时器
  var reviewSeq = 0;        // 翻手代号：每次导航+1，作废更早排队的自动分析
  var analysisSeq = 0;      // 分析请求序号，丢弃过期结果，避免快速翻手时旧结果覆盖新局面
  var deepOn = false;       // 智子持续研究进行中（不限时间/访问，直到翻页或停止）
  var deepCtl = null;       // 当前持续研究的控制器 { cancel, promise }
  var deepSeq = 0;          // 研究会话代号：停止或翻页后作废旧回调
  var pendingDeep = false;  // 忙时点了启动：等当前分析结束后自动启动
  var deepPaintAt = 0;      // UI 刷新节流时间戳
  var deepSig = '';         // 候选顺序签名：没变就原地更新数字，不重建列表（避免打断点击）
  // 棋谱浏览：allMoves 保存完整手序，viewIdx = 当前显示到第几手（0..allMoves.length）
  // viewIdx === -1 表示"实时对弈模式"（跟随 engine.moves）
  var allMoves = [];
  var viewIdx = -1;
  var gameSetup = [];
  var badMoves = [];   // 复盘问题手 [{x,y,loss,moveNo,color}]
  var showTrueNext = false; // 是否显示「真正的下一手」金色三角（与 AI 候选对比）
  var lossData = [];        // 超级鹰眼逐手损失 [{moveNo,winLoss,scoreLoss,sev,coord,color,x,y}]
  var heatHidden = false;   // 用户点了棋盘下方「清除」：只隐藏棋盘上的问题手标记，鹰眼数据/柱状图继续保留
  var lossMode = 'win';     // 柱状图模式：win=胜率损失 / score=目数损失
  var liveSyncedOnce = false; // 弈客直播首次同步后才切到棋谱页，后续新手不打断当前页
  var lastCurveVals = null; // 最近一次胜率曲线数据（画布被丢弃后重画用）
  var chartPaintTimer = 0;  // 回到可见时重画柱状图/曲线的节流定时器
  // 自研（自己复盘）：没有 SGF 棋谱，自己在棋盘上落子形成棋谱；
  // 落子写入 engine 与 allMoves、viewIdx=最后一手，之后翻手/自动提示/热力图/试下/存盘全部复用棋谱浏览的同一套实现
  var selfStudy = false;
  var autoHint = true;      // 「自动提示」按钮开关（本机记忆）：开启时复盘翻手自动分析并显示候选；关闭后不自动分析、不显示提示
  var showLast5 = false;    // 「最近5手手数」按钮开关（本机记忆）：在棋盘上标出当前局面最近 5 手的实际手数
  var AUTO_HINT_KEY = 'wz_auto_hint';
  var LAST5_KEY = 'wz_show_last5';
  var kifuPlayers = { black: '', white: '' }; // 当前棋谱黑白双方名字（SGF PB/PW），有则显示在棋盘上方「黑 / 白」旁
  var analyzingAuto = false; // 当前在途分析是否由「自动提示」触发（关闭自动提示时可立即作废并清掉提示）
  var activeAnalysisSeq = -1; // 在途单次分析的序号（只有它自己结束时才清 busy，避免被作废的旧任务误清新任务）
  var gameEnded = false;    // 对弈是否已结束（结束后不能再落子，直到新局/悔棋）
  var gameResult = '';      // 本局结果：'' | 'B+R' | 'W+R' | 'Draw'（SGF RE 值）
  var AI_PLAY_VISITS = 30;  // 对弈时 AI 应手（含自动应手）固定每手 30 访：落子快，强度够用；「提示」仍按页面设置的每手访问
  var lastReview = null; // 最近一次复盘热力/研究结果，供 AI 老师与学习画像使用
  var tsumego = null;       // 当前死活题状态（null = 普通对弈 / 复盘模式）
  var TSUMEGO_FRAME_ALPHA = 0.10; // 死活模板外框棋子的显示不透明度（几乎看不见，但真实存在、参与计算）
  var TSUMEGO_MODE_KEY = 'wz_tsu_mode'; // 死活题算力强度（到 N 访停 / 一直算）本机记忆
  var reviewAlways = false;      // 复盘「翻手一直算」：翻手后自动用持续流分析，不限访问，直到点「停止研究」/ 取消勾选
  var tsumegoCalcOn = false;     // 死活题「引擎持续计算」是否开启（用户意图：开了就一直算，直到手动停止）
  var tsumegoCtl = null;         // 当前持续计算的流控制器 { cancel, promise }
  var tsumegoCalcSeq = 0;        // 计算代号：停止 / 换局面后作废旧流回调
  var tsumegoPaintAt = 0;        // 持续计算界面刷新节流时间戳
  var hoverXY = null;            // 鼠标悬停在棋盘提示点上的坐标 {x,y}（悬停时直接预览该候选的预计变化）
  var tsumegoLib = [];           // 我的死活题库 [{name, file, sgf, type, size, toPlay}]
  var TSUMEGO_LIB_KEY = 'wz_tsumego_lib_v1';
  var TSUMEGO_LIB_MAX = 4000;           // 题库最多收录题数
  var TSUMEGO_LIB_MAX_CHARS = 2500000;  // 题库 SGF 文本总字符上限（约 5MB，避免撑爆 localStorage）
  var trial = null;              // 打谱试下模式：{ saved, base, baseMoveCount, aiOn, hintText, note }
  var trialSeq = 0;              // 试下 AI 应手 / 看提示代号：退出或新请求后作废旧回调
  var canvas = document.getElementById('board');
  var ctx = canvas.getContext('2d');

  function $(id) { return document.getElementById(id); }
  var LETTERS = 'ABCDEFGHJKLMNOPQRSTUVWXYZ'; // 跳过 I，与 SGF/GTP 一致
  // GTP 坐标（如 D4 / Q16 / pass）→ 内部 {x,y}；pv 用得上
  function gtpToXY(s, n) {
    s = String(s || '').trim().toUpperCase();
    if (!s || s === 'PASS' || s === 'TT') return { x: -1, y: -1 };
    var x = LETTERS.indexOf(s.charAt(0));
    var y = n - (parseInt(s.slice(1), 10) || 0);
    if (x < 0 || y < 0 || y >= n) return { x: -1, y: -1 };
    return { x: x, y: y };
  }
  function toast(msg, ms) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._timer); t._timer = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
  }
  // 算力来源名称：本地引擎 / 智子云 / 自建算力 / 模拟
  function providerLabel() {
    if (Zhizi.isMock()) return '模拟';
    var p = Zhizi.getProvider();
    if (p === 'local') return '本地引擎';
    if (p === 'custom') return '自建算力';
    return '智子云';
  }

  // ---------- 棋盘渲染 ----------
  function resizeCanvas() {
    var wrap = canvas.parentElement;
    // 按窗口可用高度收一收棋盘（给上方棋手条、下方图例条与状态栏留位置），避免高窗口下「问题手 · 清除」图例被挤出窗口底边看不见
    var vh = window.innerHeight || 0;
    var maxByHeight = vh > 0 ? Math.max(280, vh - 160) : 720;
    var w = Math.max(280, Math.min(wrap.clientWidth, 720, maxByHeight));
    var dpr = window.devicePixelRatio || 1;
    // 固定至少 2x 超采样：棋盘木纹、格线、坐标、棋子（含贝壳纹与反光点）在高分屏/普通屏都更清晰锐利
    var ss = Math.max(dpr, 2);
    canvas.style.width = w + 'px';
    canvas.style.height = w + 'px';
    canvas.width = Math.round(w * ss);
    canvas.height = Math.round(w * ss);
    // 热力层与主棋盘必须同尺寸且绝对定位叠放，否则问题手圈错位 / 木色空白顶歪棋盘
    var heat = document.getElementById('heat-layer');
    if (heat) {
      heat.style.width = w + 'px'; heat.style.height = w + 'px';
      heat.width = Math.round(w * ss); heat.height = Math.round(w * ss);
      if (window.Viz && badMoves && badMoves.length && !heatHidden) Viz.heat(heat, engine, badMoves);
    }
    var hint = document.getElementById('hint-layer');
    if (hint) { hint.style.width = w + 'px'; hint.style.height = w + 'px'; }
    draw();
  }

  // 按浏览游标生成"显示用棋盘"：实时模式直接用 engine，浏览模式重放前 viewIdx 手
  function viewBoard() {
    // 自研（自己复盘）时棋盘上真实落子就是当前显示局面：直接用 engine（翻手=重放前 viewIdx 手）
    if (selfStudy) return engine;
    if (viewIdx < 0) return engine;
    var b = new GoBoard.Engine(size);
    (gameSetup || []).forEach(function (s) { if (s.x >= 0) b.setStone(s.x, s.y, s.color); });
    var seq = allMoves.slice(0, viewIdx);
    seq.forEach(function (m) {
      if (m.x < 0 || m.y < 0) { b.pass(); return; }
      var r = b.play(m.x, m.y, m.color);
      if (!r.ok) b.play(m.x, m.y, m.color === 1 ? 2 : 1);
    });
    return b;
  }

  // ---------- 棋盘 / 棋子绘制（逐像素写实渲染，离屏缓存） ----------
  // 值噪声：给木纹与棋子表面加自然起伏（确定性，无需外部贴图）
  function _hash2(ix, iy, seed) {
    var h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967295;
  }
  function _vnoise(x, y, seed) {
    var x0 = Math.floor(x), y0 = Math.floor(y);
    var fx = x - x0, fy = y - y0;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    var a = _hash2(x0, y0, seed), b = _hash2(x0 + 1, y0, seed);
    var c = _hash2(x0, y0 + 1, seed), d = _hash2(x0 + 1, y0 + 1, seed);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
  function _clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  // 三色渐变：>0 偏亮（浅榧木），<0 偏暗（深纹）
  function _woodColor(t, out) {
    // t: 0 深 → 0.5 中 → 1 亮
    var r, g, b;
    if (t < 0.5) { var k = t * 2; r = 148 + (168 - 148) * k; g = 92 + (107 - 92) * k; b = 25 + (36 - 25) * k; }
    else { var k2 = (t - 0.5) * 2; r = 168 + (188 - 168) * k2; g = 107 + (123 - 107) * k2; b = 36 + (46 - 36) * k2; }
    out[0] = r; out[1] = g; out[2] = b;
  }

  // 真实榧木贴图（图像生成，1280×1280 JPEG）：加载完成后清缓存并重绘；加载失败则自动回退到程序生成木纹
  var _woodTex = new Image();
  var _woodTexReady = false;
  _woodTex.onload = function () {
    _woodTexReady = true;
    _bgCache = null;
    try { if (canvas && canvas.width) draw(); } catch (e) {}
  };
  _woodTex.onerror = function () { _woodTexReady = false; };
  _woodTex.src = 'img/goban-kaya-v3.png';

  var _bgCache = null;
  function boardBackground(W, n, pad, step) {
    if (_bgCache && _bgCache.w === W && _bgCache.n === n) return _bgCache.c;
    var c = document.createElement('canvas'); c.width = W; c.height = W;
    var g = c.getContext('2d');

    if (_woodTexReady && _woodTex.naturalWidth) {
      // 1) 真实榧木贴图：等比铺满棋盘，叠一点受光渐变让左上略亮、右下略沉
      var iw = _woodTex.naturalWidth, ih = _woodTex.naturalHeight;
      var tsc = Math.max(W / iw, W / ih);
      var tdw = iw * tsc, tdh = ih * tsc;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(_woodTex, (W - tdw) / 2, (W - tdh) / 2, tdw, tdh);
      var tlg = g.createLinearGradient(0, 0, W * .82, W);
      tlg.addColorStop(0, 'rgba(255,246,214,.022)');
      tlg.addColorStop(.42, 'rgba(255,246,214,.0)');
      tlg.addColorStop(1, 'rgba(120,70,8,.028)');
      g.fillStyle = tlg; g.fillRect(0, 0, W, W);
    } else {
    // 1b) 回退：程序生成竖向细木纹（宽幅色差 + 年轮细纹 + 极细丝 + 木孔）
    var img = g.createImageData(W, W), data = img.data;
    var col = [0, 0, 0];
    var invW = 1 / W;
    for (var py = 0; py < W; py++) {
      var v = py * invW;
      for (var px = 0; px < W; px++) {
        var u = px * invW;
        // 竖向木纹，沿 v 方向轻微弯曲（低频波浪 + 缓慢相位偏移）
        var warp = (_vnoise(v * 2.2, u * 2.4 + 1.3, 11) - 0.5) * 0.030
                 + Math.sin(v * 3.6 + 0.5) * 0.006
                 + Math.sin(v * 8.7 + 2.1) * 0.0025;
        var uu = u + warp;
        // 宽幅色差（整块木料深浅）
        var broad = _vnoise(uu * 4.2, v * 1.1, 3);
        var mid = _vnoise(uu * 13, v * 1.2, 5);
        // 竖向年轮细纹，略带摆动
        var ringPhase = uu * 30 + (_vnoise(uu * 5, v * 1.6, 13) - 0.5) * 2.2;
        var ring = 0.5 + 0.5 * Math.sin(ringPhase * 6.2831853);
        // 细木纹与极细丝
        var fine = _vnoise(uu * 85, v * 0.9, 7);
        var hair = _vnoise(uu * 190, v * 1.1, 9);
        // 受光：左上略亮、右下略暗，保持平涂质感
        var light = 0.5 + (1 - (u * 0.55 + v * 0.45)) * 0.05 - 0.025;
        var b = light
          + (broad - 0.5) * 0.095
          + (mid - 0.5) * 0.050
          + (ring - 0.5) * 0.042
          + (fine - 0.5) * 0.125
          + (hair - 0.5) * 0.090;
        // 木孔：稀疏小暗点
        var pore = _hash2(px, py, 77);
        if (pore < 0.010) b -= (0.010 - pore) * 15;
        b = _clamp(b, 0.0, 1.0);
        _woodColor(b, col);
        var idx = (py * W + px) * 4;
        data[idx] = col[0]; data[idx + 1] = col[1]; data[idx + 2] = col[2]; data[idx + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);

    // 2) 左上斜向柔光（漆面反光，仅回退木纹需要）
    var sheen = g.createLinearGradient(0, 0, W * .72, W * .78);
    sheen.addColorStop(0, 'rgba(255,240,206,.11)');
    sheen.addColorStop(.30, 'rgba(255,236,198,.035)');
    sheen.addColorStop(.58, 'rgba(255,255,255,0)');
    g.fillStyle = sheen; g.fillRect(0, 0, W, W);
    }

    // 3) 棋盘外沿倒角 + 木板厚度：上左受光、下右压暗，四周一圈深色收边 + 内侧细高光
    var bevel = Math.max(3, W * 0.012);
    var topG = g.createLinearGradient(0, 0, 0, bevel);
    topG.addColorStop(0, 'rgba(255,226,170,.16)'); topG.addColorStop(1, 'rgba(255,226,170,0)');
    g.fillStyle = topG; g.fillRect(0, 0, W, bevel);
    var leftG = g.createLinearGradient(0, 0, bevel, 0);
    leftG.addColorStop(0, 'rgba(255,226,170,.10)'); leftG.addColorStop(1, 'rgba(255,226,170,0)');
    g.fillStyle = leftG; g.fillRect(0, 0, bevel, W);
    var botG = g.createLinearGradient(0, W, 0, W - bevel * 2.1);
    botG.addColorStop(0, 'rgba(42,20,1,.42)'); botG.addColorStop(1, 'rgba(42,20,1,0)');
    g.fillStyle = botG; g.fillRect(0, W - bevel * 2.1, W, bevel * 2.1);
    var rightG = g.createLinearGradient(W, 0, W - bevel * 1.7, 0);
    rightG.addColorStop(0, 'rgba(42,20,1,.34)'); rightG.addColorStop(1, 'rgba(42,20,1,0)');
    g.fillStyle = rightG; g.fillRect(W - bevel * 1.7, 0, bevel * 1.7, W);
    // 外缘深色收边
    g.strokeStyle = 'rgba(40,18,1,.52)'; g.lineWidth = Math.max(1.4, W / 340);
    g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, W - g.lineWidth, W - g.lineWidth);

    // 4) 网格：参考图是干净的深棕细线（实测线芯 ≈ rgb(72,31,1)，与木色按 0.86 叠加）
    var x0 = pad, x1 = pad + (n - 1) * step;
    g.lineCap = 'butt';
    g.strokeStyle = 'rgba(58,25,1,.88)'; g.lineWidth = Math.max(1.3, W / 560);
    for (var i2 = 0; i2 < n; i2++) {
      var q = pad + i2 * step;
      g.beginPath(); g.moveTo(x0, q); g.lineTo(x1, q); g.stroke();
      g.beginPath(); g.moveTo(q, x0); g.lineTo(q, x1); g.stroke();
    }
    g.strokeStyle = 'rgba(48,20,1,.90)';
    g.lineWidth = Math.max(1.6, W / 430);
    g.strokeRect(x0, x0, (n - 1) * step, (n - 1) * step);

    // 5) 星位：小圆点 + 左上微高光
    var stars = n === 19 ? [[3,3],[9,3],[15,3],[3,9],[9,9],[15,9],[3,15],[9,15],[15,15]]
      : n === 13 ? [[3,3],[6,3],[9,3],[3,6],[6,6],[9,6],[3,9],[6,9],[9,9]]
      : [[2,2],[4,2],[6,2],[2,4],[4,4],[6,4],[2,6],[4,6],[6,6]];
    var starR = Math.max(2, step * 0.082);
    stars.forEach(function (st) {
      var sx = pad + st[0] * step, sy = pad + st[1] * step;
      g.fillStyle = 'rgba(48,20,1,.88)';
      g.beginPath(); g.arc(sx, sy, starR, 0, 7); g.fill();
    });

    // 6) 棋盘坐标：列字母（A~T 跳过 I）标在上下留白，行数字（自下而上 1~n）标在左右留白
    g.fillStyle = 'rgba(66,32,6,.80)';
    g.font = '600 ' + Math.max(9, Math.round(pad * 0.40)) + 'px "Helvetica Neue", Arial, "Microsoft YaHei", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    var topY = pad * 0.47, botY = W - pad * 0.47, leftX = pad * 0.48, rightX = W - pad * 0.48;
    for (var ci = 0; ci < n && ci < LETTERS.length; ci++) {
      var lx = pad + ci * step;
      g.fillText(LETTERS.charAt(ci), lx, topY);
      g.fillText(LETTERS.charAt(ci), lx, botY);
    }
    for (var ri = 0; ri < n; ri++) {
      var num = String(n - ri);
      var ly = pad + ri * step;
      g.fillText(num, leftX, ly);
      g.fillText(num, rightX, ly);
    }

    // 7) 四周暗角，木板厚重感
    var vig = g.createRadialGradient(W * .5, W * .46, W * .34, W * .5, W * .5, W * .80);
    vig.addColorStop(0, 'rgba(0,0,0,0)'); vig.addColorStop(.78, 'rgba(52,24,2,.035)'); vig.addColorStop(1, 'rgba(40,18,1,.13)');
    g.fillStyle = vig; g.fillRect(0, 0, W, W);
    _bgCache = { w: W, n: n, c: c };
    return c;
  }

  // 棋子精灵 v3：对照参考特写（image.png）的实测颜色逐像素绘制 + 2x 超采样缓存。
  //   白子：暖粉灰贝壳 (164,138,128)；顶部/左上由内向边逐渐压暗并偏暖（边缘 ≈ 153,112,93）；
  //         底部/右下有一道冷白亮弧（约 162,161,165，越靠底越亮）；斜向贝壳细纹；上部两枚暖色小反光点。
  //   黑子：哑光深褐黑底 (11,10,8)；中心偏左上一团暖褐柔光，峰值约 (45,22,9)、横向宽纵向窄；
  //         右下/底部紧贴边缘内侧一条窄的蓝灰反光弧（参考图峰值约 42,61,74，实际渲染收弱到约 32,43,51 以免晕开）；
  //         最外缘收暗；顶部无轮廓光；没有明显高光点。
  //   投影：向右下偏移一点、柔和扩散；剪影边缘略柔。
  var _stoneSprites = {};
  function stoneSprite(color, R) {
    var key = color + ':' + R.toFixed(1);
    if (_stoneSprites[key]) return _stoneSprites[key];
    var SS = 2;
    var margin = R * 0.38;
    var sizeCss = (R + margin) * 2;
    var S = Math.ceil(sizeCss * SS);
    var sc = document.createElement('canvas'); sc.width = S; sc.height = S;
    var g = sc.getContext('2d');
    var img = g.createImageData(S, S), data = img.data;
    var cx = S / 2, cy = S / 2, r = R * SS;
    var isBlack = color === 1;
    var shOX = r * 0.030, shOY = r * 0.080;
    // 两枚小反光点：黑子几乎看不见
    var s1x = -0.29 * r, s1y = -0.125 * r, s2x = 0.29 * r, s2y = -0.125 * r;
    var inv2s1 = 1 / (2 * (0.048 * r) * (0.048 * r));
    var inv2s2 = 1 / (2 * (0.044 * r) * (0.044 * r));
    var sparkGain = isBlack ? 0.008 : 1.05;
    for (var py = 0; py < S; py++) {
      var dy = py + 0.5 - cy;
      for (var px = 0; px < S; px++) {
        var dx = px + 0.5 - cx;
        var d = Math.sqrt(dx * dx + dy * dy);
        var idx = (py * S + px) * 4;
        // ---- 投影：向右下偏移，靠底边最实，柔和扩散 ----
        var sdx = dx - shOX, sdy = dy - shOY;
        var sd = Math.sqrt(sdx * sdx + sdy * sdy) / r;
        var shA = 0;
        if (sd < 1.18) {
          var tt = _clamp(1 - (sd - 0.70) / 0.48, 0, 1);
          shA = 0.56 * tt * tt * (3 - 2 * tt);
        }
        // 剪影边缘：约 1.2 物理像素的柔边（参考照片边缘略软）
        var cov = _clamp((r - d) / 1.6 + 0.5, 0, 1);
        if (cov <= 0) {
          if (shA > 0.001) {
            data[idx] = 40; data[idx + 1] = 21; data[idx + 2] = 5; data[idx + 3] = Math.round(shA * 255);
          }
          continue;
        }
        var u = dx / r, v = dy / r;
        var rr = Math.min(1, d / r);
        var cr, cg, cb;
        if (!isBlack) {
          // ===== 白子 =====
          var baseR = 0.643, baseG = 0.541, baseB = 0.502;
          // 顶部/左上压暗偏暖：越靠边越明显（N 边缘 ≈ 153,112,93）
          var topness = Math.max(0, -v * 0.92 - u * 0.28) * Math.pow(rr, 1.35);
          cr = baseR * (1 - 0.100 * topness);
          cg = baseG * (1 - 0.300 * topness);
          cb = baseB * (1 - 0.450 * topness);
          // 底部/右下冷白亮弧：约 r=0.88 最强，最外缘回落
          var dSE = _clamp(v * 0.93 + u * 0.35, 0, 1) * _clamp(v * 3.0, 0, 1);
          var rimF = Math.pow(_clamp((rr - 0.45) / 0.42, 0, 1), 1.4) * (1 - 0.45 * Math.pow(_clamp((rr - 0.91) / 0.09, 0, 1), 2));
          cr += -0.006 * rimF * dSE;
          cg += 0.105 * rimF * dSE;
          cb += 0.150 * rimF * dSE;
          // 斜向贝壳生长纹（左下→右上）：细、淡、不规则
          var warpN = (_vnoise(px * 0.012, py * 0.012, 55) - 0.5) * 2.4;
          var phase = (u * 0.955 + v * 0.295) * 35 + warpN;
          var streakS = 0.60 * Math.sin(phase) + 0.30 * Math.sin(phase * 2.17 + 0.9) + 0.16 * Math.sin(phase * 3.6 + 2.0);
          var maskS = 0.62 + 0.38 * _clamp(0.62 - v * 0.85, 0, 1); // 下半部略明显
          var bandN = 0.75 + 0.5 * _vnoise(u * 1.6 + 3.1, v * 1.6 + 1.7, 67);
          var ss1 = 0.028 * maskS * bandN * (0.78 + 0.30 * rr) * streakS;
          cr *= 1 - ss1 * 0.82; cg *= 1 - ss1 * 0.95; cb *= 1 - ss1;
          // 两枚暖色小反光点（实测峰值 ≈ 206,159,135）
          var e1 = (dx - s1x) * (dx - s1x) + (dy - s1y) * (dy - s1y);
          var e2 = (dx - s2x) * (dx - s2x) + (dy - s2y) * (dy - s2y);
          var sp = (Math.exp(-e1 * inv2s1) + 0.86 * Math.exp(-e2 * inv2s2)) * sparkGain;
          cr += sp * 0.190; cg += sp * 0.095; cb += sp * 0.036;
          // 细微表面起伏
          var mott = (_vnoise(px * 0.07 + 31, py * 0.07 + 3.7, 41) - 0.5) * 0.014;
          cr *= 1 + mott; cg *= 1 + mott; cb *= 1 + mott;
        } else {
          // ===== 黑子（按参考图实测重调） =====
          // 底：哑光深褐黑 (11,10,8)；中心偏左上一团暖褐柔光，峰值约 (42,21,8)，sigma≈0.45R；
          // 右下/底部一道明显蓝灰亮弧，峰值约 (42,61,74)（方向右下、紧贴边缘内侧），最外缘再收暗；
          // 顶部不设轮廓光（参考图顶部为很暗的近黑）。
          cr = 0.043; cg = 0.040; cb = 0.032;
          // 中心暖褐柔光（椭圆：横向较宽、纵向较窄，中心略偏左上；下半部更快让位给蓝灰弧）
          var gx = (u + 0.05) / 0.45, gy = (v + 0.03) / 0.30;
          var glow = Math.exp(-(gx * gx + gy * gy) * 0.5);
          if (v > 0) glow *= Math.exp(-(v * v) / (0.32 * 0.32));
          cr += 0.132 * glow; cg += 0.047 * glow; cb += 0.002 * glow;
          // 左缘一点暖色漫反射
          var warmL = Math.pow(Math.max(0, -u * 0.92 - v * 0.12), 1.6) * _clamp((rr - 0.30) / 0.55, 0, 1);
          cr += 0.026 * warmL; cg += 0.009 * warmL; cb += 0.004 * warmL;
          // 右下/底部蓝灰反光带：方向朝右下（单位向量 0.46, 0.89），紧贴边缘内侧一条窄弧（强度收弱，避免晕开）
          var coolDot = u * 0.46 + v * 0.89;
          var coolDir = Math.pow(_clamp((coolDot - 0.55) / 0.41, 0, 1), 1.55);
          var coolRise = Math.pow(_clamp((rr - 0.40) / 0.52, 0, 1), 1.35);
          var cool = coolDir * coolRise;
          cr += 0.098 * cool; cg += 0.150 * cool; cb += 0.196 * cool;
          // 反光点几乎不可见（哑光）
          var e1b = (dx - s1x) * (dx - s1x) + (dy - s1y) * (dy - s1y);
          var e2b = (dx - s2x) * (dx - s2x) + (dy - s2y) * (dy - s2y);
          var spb = (Math.exp(-e1b * inv2s1) + 0.86 * Math.exp(-e2b * inv2s2)) * sparkGain * 0.5;
          cr += spb * 0.9; cg += spb * 0.95; cb += spb * 1.0;
          var mottB = (_vnoise(px * 0.07 + 71, py * 0.07 + 5.3, 43) - 0.5) * 0.018;
          cr *= 1 + mottB; cg *= 1 + mottB; cb *= 1 + mottB;
        }
        // 最外缘细暗环（很轻，让剪影收口）
        if (rr > 0.972) {
          var edge = _clamp((rr - 0.972) / 0.028, 0, 1);
          var dk = 1 - edge * edge * (isBlack ? 0.32 : 0.14);
          cr *= dk; cg *= dk; cb *= dk;
        }
        cr = _clamp(cr, 0, 1); cg = _clamp(cg, 0, 1); cb = _clamp(cb, 0, 1);
        var fa = cov + shA * (1 - cov);
        if (fa < 0.002) continue;
        var sr = 40, sg = 21, sb = 5;
        data[idx] = Math.round((cr * 255 * cov + sr * shA * (1 - cov)) / fa);
        data[idx + 1] = Math.round((cg * 255 * cov + sg * shA * (1 - cov)) / fa);
        data[idx + 2] = Math.round((cb * 255 * cov + sb * shA * (1 - cov)) / fa);
        data[idx + 3] = Math.round(fa * 255);
      }
    }
    g.putImageData(img, 0, 0);
    var sp2 = { c: sc, size: sizeCss };
    _stoneSprites[key] = sp2;
    return sp2;
  }

  function draw() {
    var W = canvas.width, n = size;
    var pad = W * 0.055;
    var step = (W - pad * 2) / (n - 1);
    var R = Math.max(4, step * 0.482);
    var vb = viewBoard();
    ctx.clearRect(0, 0, W, W);
    // 木纹棋盘底（含网格、星位、坐标、暗角）离屏缓存：尺寸不变时复用，持续研究高频重绘不掉帧
    ctx.drawImage(boardBackground(W, n, pad, step), 0, 0);

    // 棋子：云子精灵（柔和投影 + 釉面高光 + 环境反光 + 边缘暗环），按颜色/半径缓存后 drawImage
    var tsuFrameKeys = (tsumego && tsumego.frameKeys) ? tsumego.frameKeys : null;
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      var v = vb.get(x, y);
      if (!v) continue;
      var cx = pad + x * step, cy = pad + y * step;
      var sp = stoneSprite(v, R);
      var half = sp.size / 2;
      // 死活模板自动补的外框子半透明显示（仍是盘面真实棋子），题目原摆子全不透明
      ctx.globalAlpha = (tsuFrameKeys && tsuFrameKeys[x + ',' + y]) ? TSUMEGO_FRAME_ALPHA : 1;
      ctx.drawImage(sp.c, cx - half, cy - half, sp.size, sp.size);
    }
    ctx.globalAlpha = 1;
    // 最后一手标记：画在棋子之上，白衬 + 红环，黑白子上都清晰；开启「最近5手手数」时红环放大一圈，把数字圈在里面
    var last = vb.moves[vb.moves.length - 1];
    var ringR = showLast5 ? R * 0.84 : R * 0.58;
    if (last && !last.pass) {
      var lx = pad + last.x * step, ly = pad + last.y * step;
      ctx.strokeStyle = 'rgba(255,255,255,.80)'; ctx.lineWidth = Math.max(2.5, W / 210);
      ctx.beginPath(); ctx.arc(lx, ly, ringR, 0, 7); ctx.stroke();
      ctx.strokeStyle = '#d8302e'; ctx.lineWidth = Math.max(1.6, W / 300);
      ctx.beginPath(); ctx.arc(lx, ly, ringR, 0, 7); ctx.stroke();
    }
    // 最近 5 手手数（按钮开关）：在当前显示局面里倒序取最近 5 个仍在盘上的棋子，标出各自的实际手数（第几手）
    if (showLast5) {
      var mvList = vb.moves || [];
      var nums = [];
      for (var ni = mvList.length - 1; ni >= 0 && nums.length < 5; ni--) {
        var nmv = mvList[ni];
        if (!nmv || nmv.x < 0 || nmv.y < 0 || nmv.x >= n || nmv.y >= n) continue;
        if (vb.get(nmv.x, nmv.y) !== nmv.color) continue; // 已被提掉（或该点已不是这手棋）的不标
        nums.push({ x: nmv.x, y: nmv.y, color: nmv.color, num: ni + 1 });
      }
      nums.reverse();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (var qi = 0; qi < nums.length; qi++) {
        var qn = nums[qi];
        var qx = pad + qn.x * step, qy = pad + qn.y * step;
        var qtxt = String(qn.num);
        var qsz = qtxt.length >= 3 ? R * 0.60 : (qtxt.length === 2 ? R * 0.78 : R * 0.92);
        ctx.font = '700 ' + Math.round(qsz) + 'px "DIN Alternate","Arial Narrow","PingFang SC","Microsoft YaHei",sans-serif';
        if (qn.color === 1) {
          ctx.lineWidth = Math.max(1.2, R * 0.09); ctx.strokeStyle = 'rgba(0,0,0,.70)';
          ctx.strokeText(qtxt, qx, qy + 0.5);
          ctx.fillStyle = '#ffffff';
        } else {
          ctx.lineWidth = Math.max(1.0, R * 0.07); ctx.strokeStyle = 'rgba(255,255,255,.65)';
          ctx.strokeText(qtxt, qx, qy + 0.5);
          ctx.fillStyle = '#1c2733';
        }
        ctx.fillText(qtxt, qx, qy + 0.5);
      }
    }
    // 候选点标记：与好学堂一致，棋盘上带中文序号的可选候选点（只要前五位）
    // 死活题里「自动提示：关」时一律不画候选圈（试下 / 开始计算都只更新右侧文字分析）
    var hideHintMarks = !!(tsumego && !autoHint);
    var drawN = hideHintMarks ? 0 : Math.min(showHints.length, 5);
    for (var hi = 0; hi < drawN; hi++) {
      var h = showHints[hi];
      if (!h || h.x < 0) continue;
      var hx = pad + h.x * step, hy = pad + h.y * step;
      var selected = hi === selectedCand;
      var best = hi === 0;
      ctx.lineWidth = Math.max(2, W / 250);
      if (best) ctx.strokeStyle = '#e83030';
      else if (selected) ctx.strokeStyle = '#0b9e78';
      else ctx.strokeStyle = '#2b6cff';
      ctx.beginPath(); ctx.arc(hx, hy, R * 0.92, 0, 7); ctx.stroke();
      // 序号标签：最佳红实底，其余白底描边，选中绿底
      var labR = Math.max(8, R * 0.62);
      ctx.beginPath(); ctx.arc(hx, hy, labR, 0, 7);
      ctx.fillStyle = best ? '#e83030' : (selected ? '#0b9e78' : '#ffffff');
      ctx.fill();
      if (!best && !selected) { ctx.lineWidth = 1.5; ctx.strokeStyle = '#2b6cff'; ctx.stroke(); }
      ctx.fillStyle = (best || selected) ? '#fff' : '#2b6cff';
      // 好学堂风格：棋盘上用中文「一二三四五」；候选分析列表里仍用阿拉伯数字
      ctx.font = 'bold ' + Math.round(labR * 1.1) + 'px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(CN_NUM[hi] || String(hi + 1), hx, hy + 0.5);
    }
    // 选中候选的后续变化：半透明棋子 + 手数，直观"看怎么下"
    if (pvMoves.length && !hideHintMarks) {
      pvMoves.forEach(function (m, pi) {
        if (m.x < 0 || m.x >= n || m.y < 0 || m.y >= n) return;
        var vx = pad + m.x * step, vy = pad + m.y * step;
        ctx.save(); ctx.globalAlpha = 0.5;
        var gr = ctx.createRadialGradient(vx - R * .3, vy - R * .3, R * .1, vx, vy, R * .9);
        if (m.color === 1) { gr.addColorStop(0, '#5a5a5a'); gr.addColorStop(1, '#0d0d0d'); }
        else { gr.addColorStop(0, '#fff'); gr.addColorStop(1, '#d8d8d8'); }
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(vx, vy, R * .9, 0, 7); ctx.fill();
        ctx.restore();
        ctx.fillStyle = m.color === 1 ? '#fff' : '#111';
        ctx.font = 'bold ' + Math.round(R * 0.95) + 'px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(String(pi + 1), vx, vy + 0.5);
      });
    }
    // 真正的下一手：金色三角，尖端指向棋谱里实际要下的交叉点，与 AI 候选（中文序号圈）现场对比。
    // 仅在复盘中间手（0 <= viewIdx < total）显示；实时模式与终局没有「下一手」，不画。
    if (showTrueNext && viewIdx >= 0 && viewIdx < allMoves.length) {
      var nm = allMoves[viewIdx];
      if (nm && nm.x >= 0 && nm.y >= 0 && nm.x < n && nm.y < n) {
        var gx = pad + nm.x * step, gy = pad + nm.y * step;
        // 是否与 AI 前二选（候选一、候选二）重合；与三~五选重合不算
        var inCand = false;
        var cn = Math.min(showHints.length, 2);
        for (var ci = 0; ci < cn; ci++) {
          var h0 = showHints[ci];
          if (h0 && h0.x === nm.x && h0.y === nm.y) { inCand = true; break; }
        }
        if (inCand) {
          // 与前二选重合：保持金色三角（落点上方，尖端朝下指向落点；底边高于候选序号圆，避免遮挡中文数字）
          var tw = R * 0.62, top = gy - R * 1.65, tip = gy - R * 0.78;
          ctx.save();
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(gx - tw, top); ctx.lineTo(gx + tw, top); ctx.lineTo(gx, tip);
          ctx.closePath();
          ctx.fillStyle = '#f5a623'; ctx.fill();
          ctx.lineWidth = Math.max(1.6, W / 280); ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.stroke();
          ctx.restore();
        } else {
          // 不在前二选内（含三~五选或完全不在候选）：在该处画实战下一手棋子（黑/白按该手颜色），内部加一个金色三角
          var nsp = stoneSprite(nm.color, R);
          var nhalf = nsp.size / 2;
          ctx.save();
          ctx.drawImage(nsp.c, gx - nhalf, gy - nhalf, nsp.size, nsp.size);
          // 内部三角（尖端朝上）
          var tt = R * 0.40;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(gx, gy - tt);
          ctx.lineTo(gx + tt * 0.95, gy + tt * 0.72);
          ctx.lineTo(gx - tt * 0.95, gy + tt * 0.72);
          ctx.closePath();
          ctx.fillStyle = '#f5a623'; ctx.fill();
          ctx.lineWidth = Math.max(1.2, W / 320); ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.stroke();
          ctx.restore();
        }
      }
    }
  }

  function eventPos(e) {
    var rect = canvas.getBoundingClientRect();
    var t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]) || e;
    var px = (t.clientX - rect.left) / rect.width;
    var py = (t.clientY - rect.top) / rect.height;
    var pad = 0.055;
    var x = Math.round((px - pad) / (1 - 2 * pad) * (size - 1));
    var y = Math.round((py - pad) / (1 - 2 * pad) * (size - 1));
    return { x: x, y: y };
  }

  // ===================== 自研（自己复盘）：没有 SGF 棋谱，自己在棋盘上落子形成棋谱 =====================
  function selfStudyEnter() {
    if (selfStudy) {
      toast('已在「自己复盘」模式：把要复盘的着法直接点在棋盘上，即可翻手 / 看图提示 / 与 SGF 棋谱一样做任何分析', 3200);
      return;
    }
    if (tsumego) { toast('当前是死活题模式：请先点「对弈」页「新局」退出死活题，再点顶部「自己复盘」', 3000); return; }
    if (trial) exitKifuTrial(true);
    if (deepOn) stopDeep(false);
    if (busy) { toast(providerLabel() + '正在计算，请稍候再进入自己复盘', 2400); return; }
    clearTimeout(reviewTimer); reviewSeq++; analysisSeq++; pendingDeep = false;
    var sz = parseInt($('sel-size').value, 10) || 19;
    var km = parseFloat($('inp-komi').value); if (!isFinite(km)) km = 7.5;
    selfStudy = true;
    size = sz; komi = km;
    engine = new GoBoard.Engine(size);
    allMoves = []; viewIdx = 0; gameSetup = []; badMoves = [];
    lossData = []; lastCurveVals = null; heatHidden = false;
    gameEnded = false; gameResult = ''; currentKifuId = null;
    kifuPlayers = { black: '', white: '' };
    showHints = []; lastAnalysis = null; clearVariation();
    $('chart').innerHTML = ''; $('cand-list').innerHTML = ''; $('badmove-list').innerHTML = '';
    renderLossChart();
    $('curve-wrap').style.display = 'none'; $('heat-legend').style.display = 'none';
    if (window.Viz) Viz.clearHeat($('heat-layer'));
    refreshUI(); updateSelfUI();
    if (typeof updateTsumegoUI === 'function') updateTsumegoUI();
    $('analysis-text').textContent = '「自己复盘」已开始（空盘）：把要复盘的着法直接点在棋盘上，就像把棋谱加入棋谱库一样——可以悔棋、滚轮上滚/下滚翻手、' +
      '「局面提示」/ 自动提示看候选与变化图、「热力图 60v」「全局研究 1000v」「持续研究」、「实时/最新」「试下」、「保存棋谱」「导出 SGF」。\n' +
      '点左侧栏的棋谱、对弈页「新局」或顶部「退出自己复盘」结束本模式。';
    toast('已进入自己复盘：直接在棋盘上落子，和棋谱库里的 SGF 一样翻手 / 分析 / 试下 / 存盘', 3400);
  }

  function selfStudyExit() {
    if (!selfStudy) return;
    if (busy) { toast(providerLabel() + '思考中，请稍候再退出自己复盘', 2400); return; }
    if (deepOn) stopDeep(false);
    clearTimeout(reviewTimer); reviewSeq++; analysisSeq++;
    selfStudy = false;
    updateSelfUI();
    if (allMoves.length) { saveCurrent(); renderKifuList(); toast('已退出自己复盘：这盘棋已存进「棋谱」列表（可继续编辑 / 导出）', 3200); }
    else toast('已退出自己复盘（还没有落子，未生成棋谱）', 2200);
  }

  function updateSelfUI() {
    var btn = $('btn-selfstudy'), bar = $('selfstudy-bar');
    if (btn) {
      btn.textContent = selfStudy ? '退出自己复盘' : '自己复盘';
      btn.classList.toggle('on', selfStudy);
      btn.setAttribute('aria-pressed', selfStudy ? 'true' : 'false');
      btn.title = selfStudy
        ? '退出自己复盘（已落的着法会存进「棋谱」列表）'
        : '自己复盘：没有 SGF 棋谱也能在棋盘上自己落子，像棋谱库里的棋谱一样翻手 / 自动提示 / 热力图 / 全局研究 / 持续研究 / 试下 / 保存导出';
    }
    if (bar) bar.style.display = selfStudy ? '' : 'none';
  }

  // 自研（自己复盘）落子：像摆棋谱一样把着手记入 allMoves，viewIdx 设为最后一手
  // （不经过实时对弈的「玩家落子→自动应手」流程；想和 AI 下请点顶部「试下」或「对弈」页「AI 应手」）
  function selfTap(p) {
    if (!selfStudy) return;
    if (busy) { toast('引擎思考中，请稍候再落子'); return; }
    var color = engine.currentColor;
    var res = engine.play(p.x, p.y, color);
    if (!res.ok) { toast(res.error); return; }
    var last = engine.moves[engine.moves.length - 1];
    allMoves.push({ x: p.x, y: p.y, color: last ? last.color : color, pass: false });
    viewIdx = allMoves.length;
    gameResult = '';
    showHints = []; clearVariation(); analysisSeq++;
    refreshUI();
    scheduleAutoReview(); // 自动提示开时分析新局面（关时不出提示）
  }

  function onBoardTap(e) {
    var p = eventPos(e);
    if (p.x < 0 || p.y < 0 || p.x >= size || p.y >= size) return;
    // 自研（自己复盘）模式：棋盘落子=自己往棋谱里加一手
    if (selfStudy) { selfTap(p); return; }
    // 打谱试下模式：棋盘点击交给试下逻辑（自己下 / 试下 AI 应手）
    if (trial) { trialTap(p); return; }
    // 死活题模式：棋盘点击交给试下逻辑（你落一手 → AI 应手）
    if (tsumego) { tsumegoTap(p); return; }
    // 复盘浏览时，点候选点＝选中看后续变化：纯查看动作，后台分析进行中也允许
    if (viewIdx >= 0) {
      var tapN = Math.min(showHints.length, 5);
      for (var ci = 0; ci < tapN; ci++) {
        var ch = showHints[ci];
        if (ch && ch.x >= 0 && ch.x === p.x && ch.y === p.y) {
          selectCandidate(ch, ci);
          toast('第 ' + (ci + 1) + ' 选点：' + (LETTERS[ch.x] + (size - ch.y)) + '，已显示后续变化', 1600);
          return;
        }
      }
    }
    if (gameEnded) { toast('本局已结束，点「新局」开始下一局，或点「悔棋」继续对弈'); return; }
    if (busy) { toast(deepOn ? '引擎研究中，翻页或点「停止研究」结束' : 'AI 正在思考…'); return; }
    // 问题手热力点可直接点击：跳到该手之前，看看当时更好的下法
    // 热力层 pointer-events:none，点击穿透到棋盘，因此在这里按坐标命中
    // 仅在热力图可见时命中，避免影响正常对弈落子
    var heatVisible = $('heat-legend') && $('heat-legend').style.display !== 'none';
    if (badMoves.length && heatVisible) {
      for (var bi = 0; bi < badMoves.length; bi++) {
        var bm = badMoves[bi];
        if (bm.x === p.x && bm.y === p.y) {
          var target = Math.max(0, bm.moveNo - 1);
          gotoMove(target);
          if (!autoHint) {
            clearTimeout(reviewTimer); analyzeHere();
          }
          toast('第 ' + bm.moveNo + ' 手问题手，已回到该手前，正在分析更好下法', 2400);
          return;
        }
      }
    }
    // 当前行棋方以引擎为准：正常局黑白交替；让子棋摆子后白先；「我执白」时同理由引擎轮转
    var color = engine.currentColor;
    if (viewIdx >= 0) gotoMove(-1); // 从浏览模式落子，先回到实时最新局面
    var res = engine.play(p.x, p.y, color);
    if (!res.ok) { toast(res.error); return; }
    gameResult = ''; // 继续落子后旧结果失效（载入的已结束棋谱被接着下时也一样）
    showHints = [];
    refreshUI();
    saveCurrent();
    if ($('chk-auto').checked && !engine.moves[engine.moves.length - 1].pass && engine.currentColor !== humanColor()) {
      // 轮到 AI（当前行棋方不是人类）。此前这里误写成 ===，导致自动应手从不触发
      aiMove();
    }
  }
  function humanColor() { return $('chk-playwhite').checked ? 2 : 1; }
  canvas.addEventListener('click', onBoardTap);
  // 鼠标滚轮前后打谱（复盘/浏览棋谱时）：在棋盘上向上滚 = 上一手，向下滚 = 下一手；
  // 试下（打谱试下 / 死活题试下）时：向上滚（往回滚）= 悔棋一步，向下滚不操作；
  // 触控板小步滚动累积到阈值再动一手，避免一次轻扫连翻十几手。实时对弈（allMoves 为空）不响应。
  // 2026-12-26 修复：原先阈值 28 + 450ms 窗口，小 deltaY（部分鼠标/高分屏/驱动一次只给 3~16）或稍慢的滚动会被吞掉，
  // 看起来「只能点悔棋、滚轮没反应」。改为：任何非零滚动立即生效，每个滚轮事件最多动一手；同向连续事件节流 120ms（飞轮/触控板连发不连翻十几手），
  // 换向立即响应；滚到首/尾时给出轻提示，让「滚了但到顶了」看得出来。
  // 2026-12-26 再修（2.0.27）：曾改为不依赖滚轮符号、按「鼠标在棋盘上半 / 下半」判方向；但鼠标停在棋盘下半区时
  // 上滚、下滚都会被判成「向前（下一手）」，导致用户反馈「不管往前滚还是往后滚，棋谱都只往前（下一手）走」。
  // 2026-12-31 修复（2.1.1）：方向改回按滚轮符号判定（与 2.0.24 原始行为一致）：
  //   deltaY < 0（上滚 / 往回滚）= 上一手（试下 / 死活题 = 悔棋一步）；deltaY > 0（下滚 / 往前滚）= 下一手（试下 = 不动）。
  // 保留：任何非零滚动立即生效、同向 120ms 节流、换向立即响应、首尾轻提示；双击棋盘左缘 = 退一手、右缘 = 进一手兜底。
  var wheelAcc = 0, wheelLastAt = 0;
  var wheelLastDir = 0, wheelLastFireAt = 0;
  function wheelFire(dir) {
    var now = Date.now();
    if (dir === wheelLastDir && now - wheelLastFireAt < 120) return;
    wheelLastDir = dir; wheelLastFireAt = now;
    wheelAcc = 0; wheelLastAt = now;
    if (trial || tsumego) {
      if (dir < 0) { // 上滚（往回滚）= 悔棋一步
        if (busy) return;
        if (trial) trialUndo(); else tsumegoUndo();
      }
      return;
    }
    var cur = viewIdx < 0 ? allMoves.length : viewIdx;
    var next = Math.max(0, Math.min(allMoves.length, cur + dir)); // dir -1 = 上一手 / +1 = 下一手
    if (next === cur) {
      toast(dir < 0 ? (selfStudy ? '已在第一手' : '已到最前') : (selfStudy ? '已是最新一手' : '已到最后'), 1200);
      return;
    }
    gotoMove(next);
  }
  canvas.addEventListener('wheel', function (e) {
    var dy = e.deltaY * (e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 400 : 1));
    if (Math.abs(dy) < 1) return; // 纯横向滚动等忽略
    // 按滚轮符号判方向：上滚（往回滚）= 上一手，下滚（往前滚）= 下一手
    var dir = dy < 0 ? -1 : 1;
    // 试下中：下滚（往前滚）不做事（不误触），并复位累积
    if ((trial || tsumego) && dir > 0) { e.preventDefault(); wheelAcc = 0; return; }
    if (!allMoves.length && !trial && !tsumego) return; // 实时对弈（无棋谱）不响应
    e.preventDefault();
    wheelFire(dir);
  }, { passive: false });
  // 双击棋盘左右边缘：左缘 = 退一手（试下/死活题试下 = 悔棋一步），右缘 = 进一手（仅复盘/SGF 浏览）。
  // 给鼠标滚轮不好使的场景一个不用找按钮的鼠标手势。
  canvas.addEventListener('dblclick', function (e) {
    var rect = canvas.getBoundingClientRect();
    var px = (e.clientX - rect.left) / rect.width;
    var atLeft = px < 0.22, atRight = px > 0.78;
    if (!atLeft && !atRight) return;
    if (trial) { if (atLeft) trialUndo(); return; }
    if (tsumego) { if (atLeft) tsumegoUndo(); return; }
    if (!allMoves.length) return;
    if (atLeft) wheelFire(-1);
    else if (atRight) wheelFire(1);
  });

  // ---------- UI ----------
  function refreshUI() {
    var vb = viewBoard();
    draw();
    var turn = vb.currentColor;
    var shown = viewIdx < 0 ? engine.moves.length : viewIdx;
    if (trial) {
      var tplies = Math.max(0, engine.moves.length - trial.baseMoveCount);
      $('turn-info').textContent = '试下中 · ' + (turn === 1 ? '黑方' : '白方') + '行棋';
      $('move-info').textContent = '试下 · 已下 ' + tplies + ' 手';
    } else if (selfStudy) {
      $('turn-info').textContent = '自己复盘 · ' + (turn === 1 ? '黑方' : '白方') + '行棋';
      $('move-info').textContent = '共 ' + allMoves.length + ' 手' + (viewIdx >= 0 && viewIdx < allMoves.length ? ' · 浏览第 ' + viewIdx + ' 手' : ' · 最新');
    } else {
      if (gameEnded && viewIdx < 0) {
        $('turn-info').textContent = '对局已结束' + (gameResult ? ' · ' + resultLong(gameResult) : '');
      } else {
        $('turn-info').textContent = (turn === 1 ? '黑方' : '白方') + '行棋';
      }
      $('move-info').textContent = '第 ' + shown + ' 手' + (viewIdx >= 0 ? ' / ' + allMoves.length : '');
    }
    $('cap-black').textContent = '提 ' + vb.captures[1];
    $('cap-white').textContent = '提 ' + vb.captures[2];
    $('p-black').classList.toggle('active', turn === 1);
    $('p-white').classList.toggle('active', turn === 2);
    if ($('name-black')) { $('name-black').textContent = kifuPlayers.black || ''; $('name-black').title = kifuPlayers.black || ''; }
    if ($('name-white')) { $('name-white').textContent = kifuPlayers.white || ''; $('name-white').title = kifuPlayers.white || ''; }
    if ($('p-black')) $('p-black').title = '黑：' + (kifuPlayers.black || '未命名');
    if ($('p-white')) $('p-white').title = '白：' + (kifuPlayers.white || '未命名');
    $('chk-playwhite').disabled = !!trial || engine.moves.length > 0;
    if ($('btn-endgame')) $('btn-endgame').textContent = gameEnded ? '对局已结束 · 去棋谱页' : '结束对弈并存盘';
    updateNav();
  }

  // 同步棋谱导航条的进度与按钮
  function updateNav() {
    var total = allMoves.length;
    var cur = viewIdx < 0 ? total : viewIdx;
    var range = $('nav-range');
    if (!range) return;
    if (trial) {
      range.max = '0'; range.value = '0';
      $('nav-pos').textContent = '试下中';
      $('nav-first').disabled = $('nav-prev').disabled = $('nav-next').disabled = $('nav-last').disabled = true;
      return;
    }
    if ($('nav-live')) $('nav-live').textContent = selfStudy ? '最新' : '实时';
    if ($('nav-live')) $('nav-live').title = selfStudy ? '回到自己复盘的最新一手' : '回到实时对弈';
    if (selfStudy && range) { range.style.pointerEvents = 'none'; range.style.opacity = '0.55'; }
    else if (range) { range.style.pointerEvents = ''; range.style.opacity = ''; }
    range.max = String(total);
    range.value = String(cur);
    $('nav-pos').textContent = cur + ' / ' + total;
    $('nav-first').disabled = $('nav-prev').disabled = (cur <= 0);
    $('nav-next').disabled = $('nav-last').disabled = (cur >= total);
  }

  // 跳到指定手；-1 回到实时对弈
  function gotoMove(idx) {
    if (trial) { toast('试下模式中：请点「退出试下」回到原棋谱局面', 2200); updateNav(); return; }
    var total = allMoves.length;
    if (deepOn) stopDeep(false); // 翻页即停止智子持续研究
    if (idx < 0) { viewIdx = -1; }
    else { viewIdx = Math.max(0, Math.min(total, idx)); }
    showHints = []; clearVariation();
    analysisSeq++; // 作废任何在途分析，避免旧结果落到新局面
    // 旧局面的候选列表立即作废，避免新分析还没返回时误点旧候选（变化随后被新结果清掉）
    if ($('cand-list')) {
      if (viewIdx >= 0 && autoHint) $('cand-list').innerHTML = '<div class="tip" style="padding:4px 0">正在分析当前局面…</div>';
      else Viz.candidates($('cand-list'), null, size);
    }
    refreshUI();
    renderLossChart(); // 更新鹰眼柱状图的「当前定位手」蓝点（不销毁画布）
    scheduleAutoReview(); // 复盘浏览且开关开启时，自动分析当前局面（防抖）
  }

  // 复盘翻手自动提示：由「自动提示」按钮开关控制（autoHint）；开启后每停在一手就分析当前局面，
  // 拖动进度条时用防抖只分析最后一次；关闭后一律不自动分析（手动点「局面提示」仍可用）
  function scheduleAutoReview() {
    clearTimeout(reviewTimer);
    if (trial) return;
    var gen = ++reviewSeq;
    if (!autoHint) return;
    if (viewIdx < 0 || deepOn) return;
    reviewTimer = setTimeout(function () {
      if (gen !== reviewSeq || !autoHint || viewIdx < 0 || deepOn) return;
      if (busy) { scheduleAutoReview(); return; } // 上一手还在分析，稍后重试（不在分析中打断）
      analyzingAuto = true;
      analyzeHere();
    }, 320);
  }

  // 「自动提示」按钮开关：关闭时作废排队/在途的自动分析并立即清掉棋盘与列表上的候选提示
  function updateAutoHintBtn() {
    var b = $('btn-autohint'); if (!b) return;
    b.textContent = '自动提示：' + (autoHint ? '开' : '关');
    b.classList.toggle('on', autoHint);
    b.setAttribute('aria-pressed', autoHint ? 'true' : 'false');
  }
  function setAutoHint(on, opts) {
    autoHint = !!on;
    try { localStorage.setItem(AUTO_HINT_KEY, autoHint ? '1' : '0'); } catch (e) {}
    updateAutoHintBtn();
    if (!autoHint) {
      clearTimeout(reviewTimer); reviewSeq++;
      if (reviewAlways && deepOn) stopDeep(false); // 翻手一直算属于自动分析，一起停
      if (analyzingAuto) {
        analysisSeq++; activeAnalysisSeq = -1; analyzingAuto = false;
        pendingDeep = false;
        if (busy) setBusy(false);
      }
      pendingDeep = false;
      showHints = []; clearVariation();
      // 死活题：关闭自动提示即停掉正在跑的持续计算并清掉棋盘提示圈（试下也不再自动出提示）
      if (tsumego) {
        if (tsumegoCalcOn) { tsumegoCalcOn = false; tsumegoStopStream(); tsumegoSetCalcBtn(); }
        pvMoves = [];
        draw(); updateTsumegoUI();
      }
      if ($('cand-list')) Viz.candidates($('cand-list'), null, size);
      if ($('analysis-text')) $('analysis-text').textContent = '自动提示已关闭：翻手不再自动分析，棋盘上不显示候选提示；需要时点「局面提示」手动分析，或再点「自动提示」开启。';
      draw();
      if (!(opts && opts.silent)) toast(tsumego
        ? '已关闭自动提示：死活题不再在棋盘显示提示圈（试下/计算只在右侧显示文字分析）'
        : '已关闭自动提示：翻手不再自动分析，提示点已清除', 2600);
    } else {
      if (!(opts && opts.silent)) toast('已开启自动提示：复盘翻手会自动分析当前局面并显示候选', 2400);
      if (viewIdx >= 0) scheduleAutoReview();
    }
  }

  // 「最近5手手数」按钮开关
  function updateLast5Btn() {
    var b = $('btn-last5'); if (!b) return;
    b.textContent = '最近5手手数：' + (showLast5 ? '开' : '关');
    b.classList.toggle('on', showLast5);
    b.setAttribute('aria-pressed', showLast5 ? 'true' : 'false');
  }
  function setShowLast5(on, opts) {
    showLast5 = !!on;
    try { localStorage.setItem(LAST5_KEY, showLast5 ? '1' : '0'); } catch (e) {}
    updateLast5Btn();
    draw();
    if (!(opts && opts.silent)) toast(showLast5 ? '已开启：棋盘上标出当前局面最近 5 手的实际手数' : '已关闭：不再显示最近 5 手手数', 2200);
  }

  // 让子棋标准位置（19/13/9 路通用）：2 子对角星；3 子加右下；4 子四角星；5 子+天元；
  // 6 子四角+左右边星；7 子+天元；8 子四角+四边星；9 子再+天元。
  function handicapPoints(sz, count) {
    var lo = sz === 19 ? 3 : (sz === 13 ? 3 : 2);
    var hi = sz - 1 - lo, mid = (sz - 1) / 2;
    function P(x, y) { return { x: x, y: y }; }
    var corners = [P(lo, hi), P(hi, lo), P(hi, hi), P(lo, lo)]; // 左下、右上、右下、左上（2 子先占对角）
    var sidesLR = [P(lo, mid), P(hi, mid)];                     // 左边星、右边星
    var sidesTB = [P(mid, lo), P(mid, hi)];                     // 上边星、下边星
    var center = P(mid, mid);
    var list;
    if (count <= 2) list = [corners[0], corners[1]];
    else if (count === 3) list = [corners[0], corners[1], corners[2]];
    else if (count === 4) list = corners.slice();
    else if (count === 5) list = corners.concat([center]);
    else if (count === 6) list = corners.concat(sidesLR);
    else if (count === 7) list = corners.concat(sidesLR, [center]);
    else if (count === 8) list = corners.concat(sidesLR, sidesTB);
    else list = corners.concat(sidesLR, sidesTB, [center]);
    return list.slice(0, count).map(function (q) { return { x: q.x, y: q.y, color: 1 }; });
  }
  // 当前局的摆子（让子/让子棋谱），供分析引擎作 initialStones，不算手数
  function setupStones() {
    return (gameSetup || []).filter(function (s) { return s.x >= 0; })
      .map(function (s) { return { x: s.x, y: s.y, color: s.color }; });
  }

  function newGame(sz, km) {
    if (trial) exitKifuTrial(true);
    if (selfStudy) selfStudyExit();
    if (deepOn) stopDeep(false);
    tsumegoStopStream(); tsumegoCalcOn = false;
    tsumego = null;
    updateSelfUI();
    size = sz || parseInt($('sel-size').value, 10) || 19;
    komi = km != null ? km : parseFloat($('inp-komi').value) || 7.5;
    var hcap = parseInt($('sel-handicap') ? $('sel-handicap').value : '0', 10) || 0;
    if (hcap > 9) hcap = 9;
    engine = new GoBoard.Engine(size);
    allMoves = []; viewIdx = -1; gameSetup = []; badMoves = [];
    lossData = []; lastCurveVals = null; heatHidden = false;
    gameEnded = false; gameResult = ''; // 新局重置结束状态与结果
    kifuPlayers = { black: '', white: '' }; // 新局没有对局者名字
    currentKifuId = null; // 新局单独存为新棋谱，避免覆盖刚载入的旧棋谱
    var firstMover = 1;
    if (hcap >= 2) {
      // 让子棋：黑方先摆让子（不记入手数），白方先行
      gameSetup = handicapPoints(size, hcap);
      gameSetup.forEach(function (st) { engine.setStone(st.x, st.y, 1); });
      engine.currentColor = 2;
      firstMover = 2;
    }
    if (humanColor() !== firstMover) {
      // 轮到 AI 先行：不让子且我执白 → AI 执黑先下；让子且我执黑 → AI 执白先下
      aiMove(true);
    }
    showHints = []; lastAnalysis = null; clearVariation();
    refreshUI();
    $('analysis-text').textContent = hcap >= 2
      ? ('新局已开始：' + size + ' 路让 ' + hcap + ' 子（黑方摆子、白方先行，贴目 ' + komi + '）。点「AI 应手」或「提示」开始分析。')
      : '新局已开始。点「AI 应手」或「提示」开始分析。';
    $('chart').innerHTML = ''; $('cand-list').innerHTML = '';
    renderLossChart();
    $('curve-wrap').style.display = 'none'; $('heat-legend').style.display = 'none';
    if (window.Viz) Viz.clearHeat($('heat-layer'));
    if (typeof updateTsumegoUI === 'function') updateTsumegoUI();
    toast(hcap >= 2 ? ('新局已开始（' + size + ' 路 · 让 ' + hcap + ' 子 · 白先）') : ('新局已开始（' + size + ' 路）'));
  }

  // 结果显示：短标签（棋谱名）/ 长标签（状态栏、提示）
  function resultShort(code) {
    if (!code) return '';
    if (code === 'Draw' || code === '0') return '和棋';
    return code.charAt(0) === 'B' ? '黑中盘胜' : '白中盘胜';
  }
  function resultLong(code) {
    if (!code) return '';
    if (code === 'Draw' || code === '0') return '和棋';
    var c = code.charAt(0) === 'B' ? 1 : 2;
    return (c === 1 ? '黑' : '白') + '中盘胜（' + (c === humanColor() ? '我胜' : 'AI胜') + '）';
  }

  function saveCurrent() {
    if (!currentKifuId) currentKifuId = Ku.nextId();
    var setup = setupStones();
    var hcap = setup.filter(function (st) { return st.color === 1; }).length;
    var human = humanColor();
    var res = gameResult || '';
    var game = {
      size: size, komi: komi, rules: 'Chinese', result: res,
      black: human === 1 ? '我' : 'AI', white: human === 2 ? '我' : 'AI', handicap: hcap >= 2 ? hcap : 0,
      moves: engine.moves.map(function (m) { return { x: m.x, y: m.y, color: m.color }; }),
      setup: setup, comments: {}
    };
    var existing = Ku.get(currentKifuId);
    var baseName = existing ? existing.name : ((hcap >= 2 ? ('让 ' + hcap + ' 子局 ') : (selfStudy ? '自己复盘 ' : '对局 ')) + new Date().toLocaleString('zh-CN', { hour12: false }));
    // 名称末尾的结果后缀随 gameResult 更新（悔棋/改结果时不会叠两遍）
    baseName = baseName.replace(/ · (黑中盘胜|白中盘胜|和棋)$/, '');
    var kifu = {
      id: currentKifuId,
      name: res ? (baseName + ' · ' + resultShort(res)) : baseName,
      size: size, komi: komi, rules: 'Chinese', result: res, black: game.black, white: game.white,
      moves: game.moves, setup: setup, handicap: game.handicap, comments: {}, sgf: SGF.stringify(game)
    };
    Ku.save(kifu);
    kifuPlayers = { black: game.black || '', white: game.white || '' };
    renderKifuList();
  }

  function loadKifu(id) {
    var k = Ku.get(id);
    if (!k) return;
    if (trial) exitKifuTrial(true);
    if (selfStudy) { selfStudy = false; updateSelfUI(); }
    if (deepOn) stopDeep(false);
    tsumegoStopStream(); tsumegoCalcOn = false;
    tsumego = null;
    updateSelfUI();
    currentKifuId = k.id;
    // 黑白双方名字：优先用棋谱记录里的 black/white（来自 SGF PB/PW），旧棋谱缺字段时从 sgf 现场解析
    var kb = k.black || '', kw = k.white || '';
    if ((!kb || !kw) && k.sgf) {
      try { var pg = SGF.parse(k.sgf); kb = kb || pg.black || ''; kw = kw || pg.white || ''; } catch (e) {}
    }
    kifuPlayers = { black: kb, white: kw };
    size = k.size || 19; komi = k.komi != null ? k.komi : 7.5;
    $('sel-size').value = String(size); $('inp-komi').value = String(komi);
    if ($('sel-handicap')) {
      var hc = (k.setup || []).filter(function (st) { return st.color === 1; }).length;
      $('sel-handicap').value = (hc >= 2 && hc <= 9) ? String(hc) : '0';
    }
    engine = new GoBoard.Engine(size);
    engine.loadMoves(k.moves, k.setup);
    allMoves = (k.moves || []).map(function (m) { return { x: m.x, y: m.y, color: m.color, pass: m.x < 0 || m.y < 0 }; });
    gameSetup = (k.setup || []).slice();
    viewIdx = allMoves.length; // 浏览模式，先看终局，可往前拖
    gameEnded = false; gameResult = k.result || '';
    badMoves = [];
    lossData = []; lastCurveVals = null; heatHidden = false;
    showHints = []; lastAnalysis = null; clearVariation();
    $('chart').innerHTML = ''; $('cand-list').innerHTML = ''; $('badmove-list').innerHTML = '';
    renderLossChart();
    $('curve-wrap').style.display = 'none'; $('heat-legend').style.display = 'none';
    if (window.Viz) Viz.clearHeat($('heat-layer'));
    refreshUI();
    if (typeof updateTsumegoUI === 'function') updateTsumegoUI();
    switchTab('play');
    toast('已载入：' + k.name + '（拖动进度条复盘，共 ' + allMoves.length + ' 手）');
    scheduleAutoReview();
  }

  function renderKifuList() {
    var list = Ku.list(), box = $('kifu-list');
    if (!list.length) { box.innerHTML = '<div class="kifu-sub" style="padding:12px">暂无棋谱，点「载入示例」或「保存棋谱」。</div>'; return; }
    box.innerHTML = '';
    list.forEach(function (k) {
      var item = document.createElement('div'); item.className = 'kifu-item';
      var meta = document.createElement('div'); meta.className = 'kifu-meta';
      meta.innerHTML = '<div class="kifu-name"></div><div class="kifu-sub"></div>';
      meta.querySelector('.kifu-name').textContent = k.name;
      var subParts = [k.size + '路', k.moves + '手', resultShort(k.result) || '对局'];
      if (k.black || k.white) subParts.push('黑 ' + (k.black || '—') + ' · 白 ' + (k.white || '—'));
      meta.querySelector('.kifu-sub').textContent = subParts.join(' · ');
      meta.onclick = function () { loadKifu(k.id); };
      var del = document.createElement('button'); del.className = 'kifu-del'; del.textContent = '×';
      del.onclick = function () { if (confirm('删除棋谱「' + k.name + '」？')) { Ku.remove(k.id); renderKifuList(); } };
      item.appendChild(meta); item.appendChild(del);
      box.appendChild(item);
    });
  }

  function switchTab(name) {
    var tabs = document.querySelectorAll('.tab'), pages = document.querySelectorAll('.tab-page');
    tabs.forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-tab') === name); });
    pages.forEach(function (p) { p.classList.toggle('active', p.id === 'tab-' + name); });
    if (name === 'kifu') repaintEagleCharts(); // 切回棋谱页时重画鹰眼柱状图/曲线（防止隐藏期间画布像素丢失）
  }

  function setBusy(v, label) {
    busy = v;
    ['btn-ai', 'btn-hint', 'btn-review', 'btn-deep'].forEach(function (id) { if ($(id)) $(id).disabled = v; });
    if (v) toast(label || '分析中…', 60000);
    else if (pendingDeep) {
      pendingDeep = false;
      setTimeout(function () { if (!busy && !deepOn) startDeepNow(); }, 0);
    }
  }

  // ---------- 智子云 ----------
  function getVisits() {
    var v = parseInt($('inp-visits') ? $('inp-visits').value : 0, 10);
    if (!isFinite(v) || v < 50) v = 500;
    if (v > 5000) v = 5000;
    return v;
  }
  function ctxForAnalysis(color) {
    // 自己复盘 / 复盘浏览：分析的是「当前显示局面」（翻到第 N 手时只含前 N 手），不能直接用完整 engine.moves
    var vb = (selfStudy || viewIdx >= 0) ? viewBoard() : engine;
    return {
      size: size, komi: komi, rules: 'Chinese',
      moves: (vb.moves || []).filter(function (m) { return !m.pass && m.x >= 0 && m.y >= 0; }).map(function (m) { return { x: m.x, y: m.y, color: m.color }; }),
      initialStones: setupStones(),
      color: color || vb.currentColor,
      level: parseInt($('rng-level').value, 10),
      maxVisits: getVisits(),
      waitMs: 45000   // 兜底；正常算力下达到 maxVisits 即落子，不会等满
    };
  }
  // 当前"显示局面"的分析上下文：复盘浏览时用 viewBoard 的手序，实时时等同 engine
  function ctxForPosition(color) {
    var vb = viewBoard();
    var moves = [];
    (vb.moves || []).forEach(function (m) {
      if (m.pass || m.x < 0 || m.y < 0) return;
      moves.push({ x: m.x, y: m.y, color: m.color });
    });
    return {
      size: size, komi: komi, rules: 'Chinese', moves: moves,
      initialStones: setupStones(),
      color: color || vb.currentColor,
      level: parseInt($('rng-level').value, 10),
      maxVisits: getVisits(), waitMs: 45000
    };
  }

  function describeCandidates(res) {
    if (!res || !res.candidates || !res.candidates.length) return '未返回候选着法。';
    var c = res.candidates[0];
    var coord = c.x >= 0 ? (SGF.LETTERS[c.x] + (size - c.y)) : '停一手';
    var wr = c.winrate != null ? (c.winrate * 100).toFixed(1) + '%' : '—';
    var txt = '最佳着法：' + coord + '\n行棋方胜率：' + wr +
      (c.scoreLead != null ? '\n领先：' + c.scoreLead.toFixed(1) + ' 目' : '') +
      (res.mock ? '\n（模拟数据）' : '');
    return txt;
  }

  function aiMove(isFirst) {
    if (trial) { toast('当前在试下模式：请用右侧「试下」面板的「AI 应手」或「看提示」，或先点「退出试下」', 2600); return; }
    if (tsumego) { toast('当前是死活题模式：请到「死活题」页签点「试下」与 AI 对弈；要正常对弈请先点「新局」', 2600); return; }
    if (gameEnded) { toast('本局已结束，点「新局」开始下一局'); return; }
    if (busy) return;
    var color = engine.currentColor;
    setBusy(true, providerLabel() + '思考中（' + AI_PLAY_VISITS + 'v）…');
    var actx = ctxForAnalysis(color);
    actx.maxVisits = AI_PLAY_VISITS; // 对弈时 AI 每手固定 30 访，不等页面「每手访问」
    Zhizi.analyze(actx)
      .then(function (res) {
        if (gameEnded) return; // 思考期间对局已结束：丢弃这次 AI 着法，不再落子
        lastAnalysis = res;
        var c = res.candidates && res.candidates[0];
        if (!res.ok || !c) {
          // 不再静默停一手——明确告诉用户为什么没落子
          var msg = (res && res.error) || (providerLabel() + '未返回候选着法（请检查算力来源设置；本地引擎可看设置页「引擎日志」）');
          $('analysis-text').textContent = 'AI 应手失败：' + msg;
          toast('AI 未落子：' + msg, 5000);
          Viz.candidates($('cand-list'), null, size);
          return;
        }
        if (c.x < 0) { engine.pass(); }
        else {
          var r = engine.play(c.x, c.y, color);
          if (!r.ok) { toast('AI 着法不合法：' + r.error); return; }
        }
        gameResult = '';
        showHints = []; clearVariation(); refreshUI(); saveCurrent();
        $('analysis-text').textContent = describeCandidates(res);
        Viz.candidates($('cand-list'), res, size);
      })
      .catch(function (e) { toast('AI 应手失败：' + e.message, 4000); $('analysis-text').textContent = '失败：' + e.message; })
      .then(function () { setBusy(false); });
  }

  // 分析当前显示局面：复盘浏览时看的是当前手，实时时看的是实时局面
  function analyzePosition(label) {
    var isAuto = analyzingAuto; // 本次是否由「自动提示」触发
    if (busy) { if (isAuto) analyzingAuto = false; return; }
    if (reviewAlways && autoHint && viewIdx >= 0 && !deepOn) { analyzingAuto = false; startDeepNow(true); return; }
    var seq = ++analysisSeq;
    activeAnalysisSeq = seq;
    var pickAtStart = pickSeq;
    setBusy(true, label || (providerLabel() + '分析中…'));
    Zhizi.analyze(ctxForPosition())
      .then(function (res) {
        if (seq !== analysisSeq) return; // 过期结果（用户已翻到别的手），丢弃，避免覆盖新局面
        lastAnalysis = res;
        // 分析在途期间用户已点选候选看变化时，保留其变化；否则清掉旧变化
        if (pickSeq === pickAtStart) clearVariation();
        if (!res.ok || !res.candidates || !res.candidates.length) {
          showHints = []; draw();
          Viz.candidates($('cand-list'), null, size);
          $('analysis-text').textContent = '分析失败：' + ((res && res.error) || (providerLabel() + '未返回候选（检查算力来源设置）'));
          toast('未返回候选着法', 4000);
          return;
        }
        showHints = res.candidates;
        refreshHoverPv();
        draw();
        var vb = viewBoard();
        var who = vb.currentColor === 1 ? '黑' : '白';
        var where = selfStudy
          ? ('自己复盘' + (viewIdx >= allMoves.length || viewIdx < 0 ? '最新（共 ' + allMoves.length + ' 手）' : '第 ' + viewIdx + ' 手后'))
          : (viewIdx >= 0 ? ('复盘第 ' + viewIdx + ' 手后的局面') : '实时局面');
        $('analysis-text').textContent = where + ' · ' + who + '方行棋 · ' + describeCandidates(res) +
          '\n棋盘上带序号的圆点是可选候选点（1 最强）；点圆点或下方候选行，看该点的后续下法。';
        Viz.candidates($('cand-list'), res, size, pickCandidate, selectedCand);
      })
      .catch(function (e) { toast('分析失败：' + e.message, 4000); })
      .then(function () {
        if (isAuto) analyzingAuto = false;
        if (activeAnalysisSeq === seq) { activeAnalysisSeq = -1; setBusy(false); }
      });
  }
  function hint() { if (trial) { trialHint(); return; } analyzePosition(providerLabel() + '分析中…'); }
  function analyzeHere() { if (trial) { trialHint(); return; } analyzePosition(providerLabel() + '分析当前局面…'); }

  // ---------- 智子持续研究（棋谱某一手）：不限时间、不限访问，直到翻页或点停止 ----------
  function setZhiziBtn() {
    var b = $('btn-zhizi'); if (!b) return;
    b.textContent = deepOn ? '停止研究' : '持续研究';
    b.classList.toggle('on', deepOn);
  }
  function stopDeep(manual) {
    if (!deepOn && !deepCtl) return;
    deepOn = false;
    deepSeq++; // 作废旧流回调
    var ctl = deepCtl; deepCtl = null;
    if (ctl) { try { ctl.cancel(); } catch (e) {} }
    setZhiziBtn();
    if (busy) setBusy(false);
    if (manual) {
      var t = $('analysis-text').textContent || '';
      t = t.replace(/\n不限时间\/访问，持续研究中；翻页或点「停止研究」结束。\s*$/, '');
      $('analysis-text').textContent = t + '\n已停止，以上为最后结果（可再点「持续研究」继续）。';
      toast(reviewAlways ? '已停止（翻手后会自动继续；取消勾选「翻手一直算」可关闭）' : '已停止持续研究');
    }
  }
  function startDeepNow(silent) {
    if (deepOn) return;
    if (trial) { toast('当前在试下模式：请先点「退出试下」再做持续研究', 2600); return; }
    if (busy) { pendingDeep = true; return; }
    if (viewIdx < 0) {
      toast('请先在「棋谱」里翻到要研究的一手，再点「持续研究」', 3200);
      return;
    }
    clearTimeout(reviewTimer); reviewSeq++; // 取消排队中的自动提示
    analysisSeq++; // 作废在途普通分析
    deepOn = true; deepSeq++;
    var mySeq = deepSeq;
    deepSig = ''; deepPaintAt = 0;
    setZhiziBtn();
    setBusy(true, providerLabel() + (reviewAlways ? '一直算中…' : '持续研究中…'));
    if (!silent) toast('持续研究已启动（翻页或点「停止研究」结束）', 2200); // 覆盖 setBusy 的长提示，避免浮层常驻
    $('analysis-text').textContent = providerLabel() + '研究启动中…（不限时间、不限访问数；翻页或点「停止研究」结束）';
    var ctl = Zhizi.stream(ctxForPosition(), function (res) {
      if (!deepOn || mySeq !== deepSeq) return;
      if (!res || !res.ok) return;
      if (Date.now() - deepPaintAt < 350) return; // 节流刷新
      deepPaintAt = Date.now();
      paintDeep(res);
    });
    deepCtl = ctl;
    ctl.promise.then(function (res) {
      if (mySeq !== deepSeq) return; // 已停止/翻页，忽略
      deepOn = false; deepCtl = null;
      setZhiziBtn();
      setBusy(false);
      if (res && !res.ok && !res.cancelled) {
        $('analysis-text').textContent = '研究中断：' + (res.error || '连接已断开');
        toast('研究中断：' + (res.error || '连接已断开'), 4500);
      } else if (!res || !res.cancelled) {
        toast('持续研究已结束');
      }
    });
  }
  function toggleDeep() {
    if (deepOn) { stopDeep(true); return; }
    if (busy) {
      pendingDeep = true;
      toast('当前分析结束后自动开始持续研究…', 2200);
      return;
    }
    startDeepNow();
  }
  // 复盘「翻手一直算」开关
  function setReviewAlways(on) {
    reviewAlways = !!on;
    try { localStorage.setItem('wz_review_always', reviewAlways ? '1' : '0'); } catch (e) {}
    var cb = $('chk-review-always'); if (cb && cb.checked !== reviewAlways) cb.checked = reviewAlways;
    if (reviewAlways) {
      if (!autoHint) {
        toast('已勾选「翻手一直算」，但「自动提示」开关是关的：开启「自动提示」后翻手才会自动一直算', 3200);
      } else {
        toast('已开启「翻手一直算」：不限访问、翻手自动接着算；点「停止研究」或关闭此开关才停', 3000);
        if (viewIdx >= 0 && !deepOn) {
          if (busy) { pendingDeep = true; toast('当前分析结束后自动开始一直算…', 2200); }
          else startDeepNow(true);
        }
      }
    } else {
      if (deepOn || deepCtl) stopDeep(false);
      toast('已关闭「翻手一直算」：每手算到「每手访问」' + getVisits() + 'v 停', 2800);
      if (viewIdx >= 0) scheduleAutoReview();
    }
  }
  function paintDeep(res) {
    var top = (res.candidates || []).slice(0, 5);
    if (!top.length) return;
    lastAnalysis = res;
    showHints = res.candidates;
    draw();
    var vb = viewBoard();
    var who = vb.currentColor === 1 ? '黑' : '白';
    var c = top[0];
    var coord = c.x >= 0 ? (LETTERS[c.x] + (size - c.y)) : '停一手';
    var wr = c.winrate != null ? (c.winrate * 100).toFixed(1) + '%' : '—';
    var lead = c.scoreLead != null ? ('，领先 ' + (c.scoreLead >= 0 ? '+' : '') + c.scoreLead.toFixed(1) + ' 目') : '';
    $('analysis-text').textContent = providerLabel() + '研究中（' + (selfStudy ? '自己复盘·' + (viewIdx >= allMoves.length || viewIdx < 0 ? '最新' : '第 ' + viewIdx + ' 手后') : (viewIdx >= 0 ? '第 ' + viewIdx + ' 手后' : '实时')) +
      ' · ' + who + '方行棋）· 已计算 ' + (c.visits || 0) + ' 次访问 · 最佳 ' + coord + '，胜率 ' + wr + lead +
      '\n不限时间/访问，持续研究中；翻页或点「停止研究」结束。';
    // 候选列表：顺序未变时原地更新数字（不重建 DOM，避免流更新打断点击）
    var sig = top.map(function (x) { return x.x + ',' + x.y + ',' + (x.order != null ? x.order : 999); }).join('|') + '#' + selectedCand;
    if (sig === deepSig) {
      var rows = $('cand-list').querySelectorAll('.cand-row');
      for (var i = 0; i < rows.length && i < top.length; i++) {
        var cc = top[i];
        var wrEl = rows[i].querySelector('.cand-wr');
        var leadEl = rows[i].querySelector('.cand-lead');
        var visEl = rows[i].querySelector('.cand-vis');
        if (wrEl) wrEl.textContent = '胜 ' + (cc.winrate != null ? (cc.winrate * 100).toFixed(1) + '%' : '—');
        if (leadEl) leadEl.textContent = cc.scoreLead != null ? ((cc.scoreLead >= 0 ? '+' : '') + cc.scoreLead.toFixed(1)) : '—';
        if (visEl) visEl.textContent = (cc.visits || 0) + ' vis';
      }
      return;
    }
    deepSig = sig;
    Viz.candidates($('cand-list'), res, size, pickCandidate, selectedCand);
  }

  // 选中某个候选点 → 用它的 PV 在棋盘上摆出后续变化
  // 由候选点构造"预计变化"半透明棋子序列（首手保证从该点开始）
  function buildPvMoves(c, color) {
    var out = [];
    if (!c) return out;
    var pv = (c.pv || []).slice(0, 12);
    var p0 = pv.length ? gtpToXY(pv[0], size) : { x: -1, y: -1 };
    if (p0.x !== c.x || p0.y !== c.y) pv.unshift(c.move || (LETTERS[c.x] + (size - c.y)));
    pv.forEach(function (g, k) {
      var p = gtpToXY(g, size);
      out.push({ x: p.x, y: p.y, color: (k % 2 === 0) ? color : (color === 1 ? 2 : 1) });
    });
    return out;
  }
  function selectCandidate(c, i) {
    if (!c) return;
    pickSeq++;
    selectedCand = i;
    pvMoves = buildPvMoves(c, viewBoard().currentColor); // 当前候选由行棋方落
    draw();
    renderVariation(c, i);
    Viz.candidates($('cand-list'), lastAnalysis, size, pickCandidate, selectedCand);
  }

  // ---------- 鼠标悬停在提示点（前五个候选圈）上：直接预览该点的预计变化 ----------
  function hoverIndex() {
    if (!hoverXY) return -1;
    var hn = Math.min(showHints.length, 5);
    for (var i = 0; i < hn; i++) {
      var h = showHints[i];
      if (h && h.x === hoverXY.x && h.y === hoverXY.y) return i;
    }
    return -1;
  }
  // 按当前 showHints / hoverXY / selectedCand 重新决定要显示的 pvMoves（不重绘）
  function refreshHoverPv() {
    if (tsumego && !autoHint) { pvMoves = []; return; } // 自动提示关：死活题不显示候选变化图
    var hi = hoverIndex();
    if (hi >= 0) { pvMoves = buildPvMoves(showHints[hi], viewBoard().currentColor); return; }
    if (selectedCand >= 0 && showHints[selectedCand] && viewIdx >= 0) {
      pvMoves = buildPvMoves(showHints[selectedCand], viewBoard().currentColor); return;
    }
    if (selectedCand < 0) pvMoves = [];
  }
  function applyHoverPv() { refreshHoverPv(); draw(); }
  canvas.addEventListener('mousemove', function (e) {
    var p = eventPos(e);
    var hit = -1;
    if (p.x >= 0 && p.y >= 0 && p.x < size && p.y < size && !(tsumego && !autoHint)) {
      var hn = Math.min(showHints.length, 5);
      for (var i = 0; i < hn; i++) {
        var h = showHints[i];
        if (h && h.x === p.x && h.y === p.y) { hit = i; break; }
      }
    }
    if (hit < 0) {
      if (!hoverXY) return;
      hoverXY = null; canvas.style.cursor = '';
      applyHoverPv();
      return;
    }
    var h2 = showHints[hit];
    if (hoverXY && hoverXY.x === h2.x && hoverXY.y === h2.y) return;
    hoverXY = { x: h2.x, y: h2.y };
    canvas.style.cursor = 'pointer';
    applyHoverPv();
  });
  canvas.addEventListener('mouseleave', function () {
    if (!hoverXY) return;
    hoverXY = null; canvas.style.cursor = '';
    applyHoverPv();
  });
  // 从候选列表点选：候选列表在「棋谱」页、棋盘在页面顶部，棋盘若滚出视野就滚回去，
  // 保证点完候选能直接看到棋盘上的变化图
  function pickCandidate(c, i) {
    // 持续研究流会不断更新候选：尽量用当前最新结果，后续变化线不会停留在旧 PV
    if (lastAnalysis && lastAnalysis.candidates && lastAnalysis.candidates[i]) c = lastAnalysis.candidates[i];
    selectCandidate(c, i);
    var r = canvas.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight;
    if (r.top < 0 || r.bottom > vh) {
      try { canvas.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
      catch (e) { canvas.scrollIntoView(false); }
    }
  }
  function renderVariation(c, i) {
    var box = $('var-box'); if (!box) return;
    if (!pvMoves.length) { box.style.display = 'none'; return; }
    box.style.display = '';
    var coord = c.x >= 0 ? (LETTERS[c.x] + (size - c.y)) : '停一手';
    $('var-title').textContent = '第 ' + (i + 1) + ' 选点 ' + coord + ' 的后续变化';
    var html = '';
    pvMoves.forEach(function (m, k) {
      if (k) html += '<span class="pv-sep">→</span>';
      if (m.x < 0) { html += '<span class="' + (m.color === 1 ? 'pv-b' : 'pv-w') + '">停</span>'; return; }
      html += '<span class="' + (m.color === 1 ? 'pv-b' : 'pv-w') + '">' +
        (m.color === 1 ? '黑' : '白') + LETTERS[m.x] + (size - m.y) + '</span>';
    });
    $('var-line').innerHTML = html;
  }
  function clearVariation() {
    pvMoves = []; selectedCand = -1;
    hoverXY = null;
    if (canvas) canvas.style.cursor = '';
    if ($('var-box')) $('var-box').style.display = 'none';
  }

  // 复盘 / 研究（整局覆盖，可中途停止）：
  //   deep=false「热力图复盘」：整局逐手 60v，固定用本地引擎（快、免费），边算边画；
  //   deep=true「全局研究」：整局 60v 本地扫描 + 对损失最大的问题手（最多 REVIEW_DEEP_MAX 手）用云算力
  //   （智子云 / 自建 WSS）做 1000v 复核（落子前后两个局面各一次），更新曲线、热力与问题手列表。
  //   本地引擎不承担 1000v 深挖：算力来源为「本地引擎」时点全局研究只提示切换/登录智子云或自建算力。
  var reviewAbort = false;   // 停止请求（等当前这一手算完即结束，保留已完成结果）
  var reviewRunning = false;
  var REVIEW_QUICK_VISITS = 60;
  var REVIEW_DEEP_VISITS = 1000;
  var REVIEW_DEEP_MAX = 8;

  function fmtDur(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + ' 秒';
    return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
  }

  function review(deep) {
    if (trial) { toast('当前在试下模式：请先点「退出试下」再整局复盘', 2400); return; }
    if (tsumego) { toast('当前是死活题模式：整局复盘请先点「新局」回到对弈', 2400); return; }
    if (deepOn || deepCtl) stopDeep(false); // 整局复盘前先停掉单点持续研究/一直算
    if (busy) return;
    if (!engine.moves.length) { toast('还没有可复盘的棋谱'); return; }
    var seq = engine.moves.filter(function (m) { return !m.pass; });
    if (!seq.length) { toast('还没有可复盘的着法'); return; }
    var deepStudy = !!deep;
    var modeLabel = deepStudy ? '全局研究' : '鹰眼复盘';
    var deepSource = ''; // 1000v 深挖的云算力来源：zhizi | custom（本地引擎不做 1000v 深挖）
    if (deepStudy) {
      var pv = Zhizi.getProvider();
      if (pv === 'local') {
        $('analysis-text').textContent = '全局研究 1000v 需要云算力：本地引擎只做整局 60v 快速扫描（点「热力图 60v」）。\n请到「设置 → 算力来源」切换到「智子云」并登录（或填自建算力 WSS）后，再点「全局研究 1000v」。';
        toast('1000v 深挖不用本地引擎：请先切到智子云/自建算力并登录', 4200);
        return;
      }
      if (pv === 'custom') {
        if (!Zhizi.isCustomWsValid()) {
          $('analysis-text').textContent = '自建算力 WSS 地址未填或格式不对：请到「设置 → 算力来源」填写后再点「全局研究 1000v」。';
          toast('请先填写自建算力 WSS 地址', 3600);
          return;
        }
        deepSource = 'custom';
      } else {
        deepSource = 'zhizi';
        if (!Zhizi.isLoggedIn()) {
          setBusy(true, '正在登录智子云…');
          Zhizi.autoLogin().catch(function () { return false; }).then(function (ok) {
            setBusy(false);
            if (ok || Zhizi.isLoggedIn()) runReview();
            else {
              $('analysis-text').textContent = '全局研究 1000v 的深挖需要登录智子云：请到「设置 → 算力来源」登录智子云（或改用自建算力）后再点。\n本地引擎只做整局 60v 快速扫描（点「热力图 60v」）。';
              toast('请先登录智子云（设置 → 算力来源），1000v 深挖不用本地引擎', 4200);
            }
          });
          return;
        }
      }
    }
    runReview();

    function runReview() {
    // 复盘必须在实时模式（完整 engine）上逐手推进，先归位
    // （自己复盘时 engine 就是完整棋谱，viewIdx=总手数 留在最新一手即可，不要置 -1 破坏「最新」语义）
    if (viewIdx >= 0 && !selfStudy) gotoMove(-1);
    switchTab('kifu'); // 分析结果 / 问题手列表都在棋谱页顶部，切过去才看得到
    var n = seq.length; // 整局所有着法，不再截断
    var startedAt = Date.now();
    reviewAbort = false;
    reviewRunning = true;
    var stopBtn = $('btn-review-stop');
    function showStop(v) {
      if (!stopBtn) return;
      stopBtn.style.display = v ? '' : 'none';
      stopBtn.disabled = false;
      stopBtn.textContent = '停止复盘';
    }
    showStop(true);
    var phaseLabel = deepStudy ? '全盘扫描 60v' : '逐手 60v';
    var quickWait = 6000;
    setBusy(true, modeLabel + '进行中（整局共 ' + n + ' 手），可点「停止复盘」保留已完成结果…');
    var wrs = [], lossList = [], evals = [], newLoss = [], chain = Promise.resolve(), prevBlack = 0.5, prevLead = null, failed = 0, done = 0;
    // 关键：不要一开始就清空旧的鹰眼结果。若已有上次的结果（重跑），先把旧图留在界面上，
    // 等新一轮全部算完再整体替换，避免“一分析柱状图就没了”。
    var keepOld = lossData.length > 0;
    var deepTotal = 0, deepDone = 0, deepOk = 0, deepStartedAt = 0;

    function progressText() {
      var now = Date.now();
      var s;
      if (deepTotal && deepStartedAt) {
        // 深挖阶段：进度按复核手数算，ETA 只按深挖阶段耗时估
        s = '深挖复核 ' + REVIEW_DEEP_VISITS + 'v（' + (deepSource === 'custom' ? '自建算力' : '智子云') + '）进行中 ' + deepDone + '/' + deepTotal + ' 手（整局 ' + n + ' 手已扫描完）· 已用 ' + fmtDur(now - startedAt);
        if (deepDone > 0 && deepDone < deepTotal && !reviewAbort) s += ' · 预计剩余 ' + fmtDur((now - deepStartedAt) / deepDone * (deepTotal - deepDone));
        s += '\n每手复核 = 落子前后两个局面各 1000v，走' + (deepSource === 'custom' ? '自建算力' : '智子云') + '（按档位计费，不占用本地引擎）；可随时点「停止复盘」保留已完成结果。';
      } else {
        var elapsed = now - startedAt;
        var pct = n ? Math.round((done / n) * 100) : 0;
        s = phaseLabel + ' 进行中 ' + done + '/' + n + ' 手（' + pct + '%）· 已用 ' + fmtDur(elapsed);
        if (done > 0 && done < n && !reviewAbort) s += ' · 预计剩余 ' + fmtDur((elapsed / done) * (n - done));
      }
      if (reviewAbort) s += '\n正在停止：等当前这一手算完后结束，已完成的结果会保留。';
      return s;
    }

    // 边算边画：每分析完一手就把当前热力/曲线/列表刷出来，不用等整局跑完
    function paintLive(finished) {
      var vals = wrs.map(function (o) { return o.v; });
      lastCurveVals = vals.slice();
      renderChart(vals, seq.length);
      if (vals.length) { $('curve-wrap').style.display = ''; Viz.curve($('curve'), vals); }
      // 首次分析：边算边出；重跑且有旧结果：整局算完（finished）才替换旧鹰眼图，避免一分析柱状图就没了
      var showNow = finished || !keepOld;
      if (showNow) {
        if (finished) heatHidden = false; // 新一轮鹰眼结果：棋盘问题手标记重新显示
        lossData = newLoss.slice();
        badMoves = lossList.slice().sort(function (a, b) { return b.loss - a.loss; });
        renderLossChart();
        renderBadMoves();
        if (!heatHidden) Viz.heat($('heat-layer'), engine, badMoves); // 独立层已同步尺寸，不遮棋子
        $('heat-legend').style.display = (badMoves.length && !heatHidden) ? '' : 'none';
      }
      var head;
      if (finished) {
        if (reviewAbort) {
          head = modeLabel + '已停止：完成 ' + done + '/' + n + ' 手，成功分析 ' + vals.length + ' 手' + (failed ? '，' + failed + ' 手无数据' : '') + '。';
        } else if (deepStudy) {
          head = '全局研究完成：整局 ' + n + ' 手本地 60v 扫描' +
            (deepTotal ? ' + 问题手 ' + REVIEW_DEEP_VISITS + 'v 复核（' + (deepSource === 'custom' ? '自建算力' : '智子云') + '）' + deepOk + '/' + deepTotal + ' 手' : '，未发现需要复核的问题手') + '。';
        } else {
          head = modeLabel + '完成（每手 ' + REVIEW_QUICK_VISITS + ' 次访问，整局 ' + n + ' 手）：成功分析 ' + vals.length + ' 手' + (failed ? '，' + failed + ' 手无数据' : '') + '。';
        }
      } else {
        head = progressText();
        if (keepOld) head += '\n上次鹰眼结果暂时保留，本轮算完自动替换。';
      }
      $('analysis-text').textContent = head + '\n' +
        '超级鹰眼：失误手＝胜率掉 ≥10 点 或 目数掉 ≥3 目；点任一柱回到该手之前，用 AI 分析正确着法对比研究（可切「胜率损失 / 目数损失」）；棋盘圈与下方排行同理。\n' +
        '共标记 ' + badMoves.length + ' 处待改进。';
    }
    // 先分析空盘（或第一手之前）做基准：黑方胜率与行棋方目差，避免把第一手误判成问题手
    chain = chain.then(function () {
      if (reviewAbort) return;
      return Zhizi.analyze({
        size: size, komi: komi, rules: 'Chinese', moves: [], initialStones: setupStones(), color: seq[0].color, forceProvider: 'local',
        level: 3, maxVisits: REVIEW_QUICK_VISITS, waitMs: quickWait
      }).then(function (res) {
        if (res && res.ok && res.candidates && res.candidates.length) {
          var c0 = res.candidates[0];
          var w0 = c0.winrate != null ? c0.winrate : 0.5;
          prevBlack = seq[0].color === 2 ? 1 - w0 : w0;
          prevLead = res.rootInfo && res.rootInfo.scoreLead != null ? res.rootInfo.scoreLead
            : (c0.scoreLead != null ? c0.scoreLead : null);
        }
      }).catch(function () { /* 基准失败则沿用 0.5 */ });
    });
    for (var t = 1; t <= n; t++) {
      (function (turn) {
        chain = chain.then(function () {
          if (reviewAbort) return;
          var sub = seq.slice(0, turn);
          var mover = sub[sub.length - 1];           // 刚下完的这一手
          var color = mover.color === 1 ? 2 : 1;      // 下一手行棋方
          return Zhizi.analyze({
            size: size, komi: komi, rules: 'Chinese', moves: sub, initialStones: setupStones(), color: color, forceProvider: 'local',
            level: 3, maxVisits: REVIEW_QUICK_VISITS, waitMs: quickWait
          }).then(function (res) {
            done++;
            if (reviewAbort || (res && res.cancelled)) { paintLive(false); return; }
            if (!res.ok || !res.candidates || !res.candidates.length) { failed++; paintLive(false); return; }
            var c = res.candidates[0];
            var w = c.winrate != null ? c.winrate : 0.5;
            var black = color === 2 ? 1 - w : w; // 黑方视角
            wrs.push({ v: black, moveNo: turn });
            // 问题手：下棋方视角胜率相对上一手的下降（>0 为不利）
            var delta = black - prevBlack;
            var loss = mover.color === 1 ? -delta : delta; // 黑下降/白上升 = 下棋方变差
            // 目差损失：上一手前该行棋方的目差 prevLead + 落子后对手视角目差 leadNext（取反后相加）
            var leadNext = res.rootInfo && res.rootInfo.scoreLead != null ? res.rootInfo.scoreLead : null;
            var lossPts = (prevLead != null && leadNext != null) ? Math.max(0, prevLead + leadNext) : null;
            var wl = Math.max(0, loss);
            var scoreLoss = lossPts;
            // 失误标准（同 weiqi v1.31 超级鹰眼）：胜率损失 ≥10 个百分点，或 目数损失 ≥3 目（任一满足）
            var sev = Math.max(wl / 0.10, scoreLoss != null ? scoreLoss / 3 : 0);
            var isBlunder = (wl >= 0.10) || (scoreLoss != null && scoreLoss >= 3);
            var coord = mover.x >= 0 ? (SGF.LETTERS[mover.x] + (size - mover.y)) : '';
            if (mover.x >= 0) evals.push({ moveNo: turn, color: mover.color, x: mover.x, y: mover.y, coord: coord,
              loss: wl, lossPts: scoreLoss, winLoss: wl, scoreLoss: scoreLoss, sev: sev, winrateBlack: black });
            if (isBlunder && mover.x >= 0) lossList.push({ x: mover.x, y: mover.y, loss: wl, lossPts: scoreLoss, scoreLoss: scoreLoss, sev: sev,
              moveNo: turn, color: mover.color, coord: coord });
            if (mover.x >= 0) newLoss.push({ moveNo: turn, winLoss: wl, scoreLoss: scoreLoss, sev: sev,
              coord: coord, color: mover.color, x: mover.x, y: mover.y });
            prevBlack = black;
            if (leadNext != null) prevLead = leadNext;
            paintLive(false); // 立刻把新出现的圈与柱子画出来
          });
        });
      })(t);
    }
    // 全局研究第二阶段：扫描全部结束后，挑出损失最大的问题手做 1000v 复核（重算该手前后两个局面，结论不依赖相邻手）
    chain = chain.then(function () {
      if (!deepStudy || reviewAbort) return;
      var suspects = lossList.slice().sort(function (a, b) { return (b.sev || b.loss) - (a.sev || a.loss); }).slice(0, REVIEW_DEEP_MAX);
      deepTotal = suspects.length;
      if (!deepTotal) return;
      phaseLabel = "深挖复核 " + REVIEW_DEEP_VISITS + "v";
      deepStartedAt = Date.now();
      paintLive(false);
      var p = Promise.resolve();
      suspects.forEach(function (s) {
        p = p.then(function () {
          if (reviewAbort) return;
          paintLive(false);
          var turn = s.moveNo;
          var mover = seq[turn - 1];
          var before = seq.slice(0, turn - 1);
          var after = seq.slice(0, turn);
          var afterColor = mover.color === 1 ? 2 : 1;
          return Zhizi.analyze({ size: size, komi: komi, rules: "Chinese", moves: before, initialStones: setupStones(), color: mover.color,
            forceProvider: deepSource, level: 7, maxVisits: REVIEW_DEEP_VISITS, waitMs: 30000 })
            .then(function (rb) {
              if (reviewAbort || (rb && rb.cancelled)) { deepDone++; paintLive(false); return; }
              return Zhizi.analyze({ size: size, komi: komi, rules: "Chinese", moves: after, initialStones: setupStones(), color: afterColor,
                forceProvider: deepSource, level: 7, maxVisits: REVIEW_DEEP_VISITS, waitMs: 30000 })
                .then(function (ra) {
                  deepDone++;
                  if (reviewAbort || (ra && ra.cancelled)) { paintLive(false); return; }
                  if (!rb || !rb.ok || !ra || !ra.ok || !rb.candidates || !rb.candidates.length || !ra.candidates || !ra.candidates.length) { paintLive(false); return; }
                  var cb = rb.candidates[0], ca = ra.candidates[0];
                  var wb = cb.winrate != null ? cb.winrate : 0.5;
                  var wa = ca.winrate != null ? ca.winrate : 0.5;
                  var blackBefore = mover.color === 2 ? 1 - wb : wb;     // 落子前：行棋方=落子方
                  var blackAfter = afterColor === 2 ? 1 - wa : wa;        // 落子后：行棋方=对手
                  var delta = blackAfter - blackBefore;
                  var loss = mover.color === 1 ? -delta : delta;
                  var lb = rb.rootInfo && rb.rootInfo.scoreLead != null ? rb.rootInfo.scoreLead : (cb.scoreLead != null ? cb.scoreLead : null);
                  var la = ra.rootInfo && ra.rootInfo.scoreLead != null ? ra.rootInfo.scoreLead : (ca.scoreLead != null ? ca.scoreLead : null);
                  var lossPts = (lb != null && la != null) ? Math.max(0, lb + la) : null;
                  var wlD = Math.max(0, loss);
                  var scoreLossD = lossPts;
                  var sevD = Math.max(wlD / 0.10, scoreLossD != null ? scoreLossD / 3 : 0);
                  var bad = mover.x >= 0 && ((wlD >= 0.10) || (scoreLossD != null && scoreLossD >= 3));
                  var coordD = mover.x >= 0 ? (SGF.LETTERS[mover.x] + (size - mover.y)) : '';
                  // 更新曲线、逐手评估、问题手列表
                  for (var i = 0; i < wrs.length; i++) if (wrs[i].moveNo === turn) { wrs[i].v = blackAfter; break; }
                  for (var j = 0; j < evals.length; j++) if (evals[j].moveNo === turn) {
                    evals[j].loss = wlD; evals[j].lossPts = scoreLossD; evals[j].winLoss = wlD; evals[j].scoreLoss = scoreLossD;
                    evals[j].sev = sevD; evals[j].winrateBlack = blackAfter; break;
                  }
                  for (var k2 = 0; k2 < newLoss.length; k2++) if (newLoss[k2].moveNo === turn) {
                    newLoss[k2].winLoss = wlD; newLoss[k2].scoreLoss = scoreLossD; newLoss[k2].sev = sevD; break;
                  }
                  lossList = lossList.filter(function (x) { return x.moveNo !== turn; });
                  if (bad) lossList.push({ x: mover.x, y: mover.y, loss: wlD, lossPts: scoreLossD, scoreLoss: scoreLossD, sev: sevD,
                    moveNo: turn, color: mover.color, coord: coordD, deep: true });
                  deepOk++;
                  paintLive(false);
                });
            });
        });
      });
      return p;
    });
    chain.then(function () {
      reviewRunning = false;
      paintLive(true);
      Viz.candidates($('cand-list'), null, size);
      lastReview = { mode: deepStudy ? 'deep' : 'quick', size: size, komi: komi, totalMoves: seq.length,
        analyzed: wrs.length, failed: failed, badMoves: badMoves.slice(), evals: evals, finishedAt: Date.now(),
        aborted: reviewAbort, deepChecked: deepOk, lossData: lossData.slice(), curve: wrs.map(function (o) { return o.v; }) };
      if (window.Profile) { try { window.Profile.recordReview(lastReview); } catch (e) {} }
      if (window.onReviewFinished) { try { window.onReviewFinished(lastReview); } catch (e) {} }
      toast(reviewAbort ? (modeLabel + '已停止（完成 ' + done + '/' + n + ' 手）') : (modeLabel + '完成：标记 ' + badMoves.length + ' 处问题手'), 3200);
    }).catch(function (e) {
      reviewRunning = false;
      $('analysis-text').textContent = '复盘失败：' + e.message;
      toast('复盘失败：' + e.message, 4000);
    }).then(function () {
      reviewRunning = false;
      reviewAbort = false;
      showStop(false);
      setBusy(false);
    });
    }
  }

  function renderChart(wrs, total) {
    var box = $('chart'); box.innerHTML = '';
    var show = wrs.slice(-40);
    show.forEach(function (w) {
      var bar = document.createElement('div'); bar.className = 'bar';
      bar.style.height = Math.max(4, Math.round(w * 56)) + 'px';
      bar.style.background = w >= 0.5 ? '#c0392b' : '#2b6cff';
      box.appendChild(bar);
    });
  }

  // 超级鹰眼损失柱状图：只显示失误手；每 10 根柱一张图（柱子更宽好点按），点柱回到该手之前
  function renderLossChart() {
    var wrap = $('loss-charts'), empty = $('eagle-empty'), body = $('eagle-body');
    if (!$('badmove-wrap') || !wrap || !window.Viz) return;
    var has = lossData.length > 0;
    if (empty) empty.style.display = has ? 'none' : '';
    if (body) body.style.display = has ? '' : 'none';
    if (!has) { wrap.innerHTML = ''; return; }
    // 棋谱页被隐藏（画布宽度为 0）时先不画：等切回棋谱页/滚回可见由 repaintEagleCharts 重画，
    // 避免在隐藏状态下建出尺寸不对或画不出来的空画布
    var tab = $('tab-kifu');
    if (tab && !tab.classList.contains('active')) return;
    // 当前定位手：viewIdx 是“已显示的手数”，下一手（viewIdx+1）才是正要研究的目标
    var cur = viewIdx >= 0 ? viewIdx + 1 : 0;
    var onPick = function (moveNo, item, val) {
      gotoMove(Math.max(0, moveNo - 1)); // 回到失误手之前，让 AI 给出正确着法
      if (!autoHint) { clearTimeout(reviewTimer); analyzeHere(); }
      var txt = lossMode === 'score'
        ? (item.scoreLoss != null ? item.scoreLoss.toFixed(1) + ' 目' : '—')
        : (item.winLoss != null ? (item.winLoss * 100).toFixed(1) + ' 点' : '—');
      toast('已回到第 ' + moveNo + ' 手之前（该手' + (item.coord ? ' ' + item.coord + ' ' : '') + '损失 ' + txt + '），AI 正分析正确着法', 2800);
    };
    // 只取失误手（按手数排序），每 10 根柱一张图（柱宽 ≈ 30px 好点按）
    var blunders = lossData.filter(function (d) {
      return (d.winLoss != null && d.winLoss >= 0.10) || (d.scoreLoss != null && d.scoreLoss >= 3);
    }).sort(function (a, b) { return a.moveNo - b.moveNo; });
    // 分组：每 10 根柱一张图（标题标「失误 X–Y（第 a–b 手）」）
    var groups = [];
    if (!blunders.length) {
      groups.push({ title: '', data: [] });
    } else {
      var PER = 10, totalB = blunders.length, multi = totalB > PER;
      for (var i0 = 0; i0 < totalB; i0 += PER) {
        var chunk = blunders.slice(i0, i0 + PER);
        groups.push({
          title: multi ? ('失误 ' + (i0 + 1) + '–' + (i0 + chunk.length) +
            '（第 ' + chunk[0].moveNo + '–' + chunk[chunk.length - 1].moveNo + ' 手）') : '',
          data: chunk
        });
      }
    }
    // 每张图一个标题 div + 一个 canvas。张数/结构变了才重建；否则原地重画：
    // 不销毁 canvas（画布始终挂在 DOM 上，宽度按实际量，画图与点击命中一致；点击也不会因 DOM 被换掉而丢失）
    var needRebuild = wrap.children.length !== groups.length * 2;
    if (!needRebuild) {
      for (var gi = 0; gi < groups.length; gi++) {
        var tEl = wrap.children[gi * 2], cEl = wrap.children[gi * 2 + 1];
        if (!tEl || tEl.className !== 'loss-seg-title' || !cEl || cEl.tagName !== 'CANVAS') { needRebuild = true; break; }
      }
    }
    if (needRebuild) {
      wrap.innerHTML = '';
      for (gi = 0; gi < groups.length; gi++) {
        var td = document.createElement('div'); td.className = 'loss-seg-title';
        wrap.appendChild(td);
        var cd = document.createElement('canvas'); cd.className = 'loss-chart';
        cd.title = '点柱回到该手之前（看 AI 正确着法）';
        wrap.appendChild(cd);
      }
    }
    // 画布已在 DOM 中，Viz.lossChart 里的 canvas.clientWidth 就是实际显示宽度
    for (gi = 0; gi < groups.length; gi++) {
      var g = groups[gi], tNode = wrap.children[gi * 2], cv = wrap.children[gi * 2 + 1];
      tNode.textContent = g.title || '';
      tNode.style.display = g.title ? '' : 'none';
      try { Viz.lossChart(cv, g.data, lossMode, cur, onPick); } catch (e) { /* 画失败保留旧像素，不清空 */ }
    }
  }
  // 柱状图 / 胜率曲线画在 canvas 上；滚出视野或隐藏页面的画布可能丢失像素，回到可见时强制重画一次，保证图一直在。
  function repaintEagleCharts() {
    if (chartPaintTimer) return;
    chartPaintTimer = setTimeout(function () {
      chartPaintTimer = 0;
      var tab = $('tab-kifu');
      if (!tab || !tab.classList.contains('active')) return;
      if (lossData.length) renderLossChart();
      if (lastCurveVals && $('curve-wrap') && $('curve-wrap').style.display !== 'none' && window.Viz) {
        try { Viz.curve($('curve'), lastCurveVals); } catch (e) {}
      }
      if (badMoves.length && !heatHidden && window.Viz) { try { Viz.heat($('heat-layer'), viewBoard(), badMoves); } catch (e) {} }
    }, 150);
  }
  function setLossMode(m) {
    lossMode = m;
    var wb = $('btn-loss-win'), sb = $('btn-loss-score');
    if (wb) wb.classList.toggle('on', m === 'win');
    if (sb) sb.classList.toggle('on', m === 'score');
    renderLossChart();
  }

  // 弈客直播：把实时 SGF 铺到棋盘（不入本地棋谱库，避免轮询污染列表）
  function applyLiveGame(game, title) {
    if (trial) exitKifuTrial(true);
    if (tsumego) { tsumegoStopStream(); tsumegoCalcOn = false; tsumego = null; if (typeof updateTsumegoUI === 'function') updateTsumegoUI(); }
    if (selfStudy) { selfStudy = false; updateSelfUI(); }
    if (deepOn || deepCtl) stopDeep(false);
    clearTimeout(reviewTimer); reviewSeq++; analysisSeq++;
    currentKifuId = null;
    size = game.size || 19; komi = game.komi != null ? game.komi : 7.5;
    $('sel-size').value = String(size); $('inp-komi').value = String(komi);
    engine = new GoBoard.Engine(size);
    engine.loadMoves(game.moves, game.setup);
    allMoves = (game.moves || []).map(function (m) { return { x: m.x, y: m.y, color: m.color, pass: m.x < 0 || m.y < 0 }; });
    gameSetup = (game.setup || []).slice();
    viewIdx = allMoves.length;
    gameEnded = false; gameResult = game.result || '';
    kifuPlayers = { black: game.black || '', white: game.white || '' };
    badMoves = []; lossData = []; lastCurveVals = null; heatHidden = false; showHints = []; lastAnalysis = null; clearVariation();
    $('chart').innerHTML = ''; $('cand-list').innerHTML = ''; $('badmove-list').innerHTML = '';
    renderLossChart(); $('curve-wrap').style.display = 'none';
    $('heat-legend').style.display = 'none';
    if (window.Viz) Viz.clearHeat($('heat-layer'));
    refreshUI();
    if (!liveSyncedOnce) { liveSyncedOnce = true; switchTab('kifu'); }
    toast('弈客直播：' + title + '（已同步 ' + allMoves.length + ' 手）');
    scheduleAutoReview();
  }
  function yikeStatus(msg) {
    var box = $('yike-status');
    if (!box) return;
    box.style.display = msg ? '' : 'none';
    box.textContent = msg || '';
  }

  // 问题手列表：按损失从大到小，点任一项回到该手之前
  function renderBadMoves() {
    var box = $('badmove-list'); if (!box) return;
    box.innerHTML = '';
    badMoves.slice(0, 20).forEach(function (b) {
      var row = document.createElement('div'); row.className = 'badmove-item';
      var bs = b.sev != null ? b.sev : Math.max((b.loss || 0) / 0.10, (b.lossPts != null ? b.lossPts : 0) / 3);
      var sev = bs >= 2.5 ? '重' : (bs >= 1.5 ? '中' : '轻');
      var cls = bs >= 2.5 ? 'sev3' : (bs >= 1.5 ? 'sev2' : 'sev1');
      var extra = (b.lossPts != null && b.lossPts >= 3) ? ' <small>/' + b.lossPts.toFixed(1) + '目</small>' : '';
      row.innerHTML = '<span class="bm-no">第' + b.moveNo + '手</span>' +
        '<span class="bm-coord">' + b.coord + '</span>' +
        '<span class="bm-color">' + (b.color === 1 ? '黑' : '白') + '</span>' +
        '<span class="bm-sev ' + cls + '">' + sev + '</span>' +
        '<span class="bm-loss">-' + (b.loss * 100).toFixed(1) + '%' + extra + '</span>';
      row.title = '点击回到第 ' + b.moveNo + ' 手之前，看 AI 正确着法';
      row.onclick = function () {
        gotoMove(Math.max(0, b.moveNo - 1));
        if (!autoHint) { clearTimeout(reviewTimer); analyzeHere(); }
      };
      box.appendChild(row);
    });
  }

  // ---------- 事件绑定 ----------
  function bind(id, fn) {
    var el = $(id);
    if (!el) return;
    var last = 0;
    function go(e) {
      var now = Date.now();
      if (el.type === 'button' && now - (el._last || 0) < 250) return;
      el._last = now;
      fn(e);
    }
    el.addEventListener('click', go);
  }

  bind('btn-new', function () { newGame(); });
  // 结束对弈：弹窗选结果 → 写入棋盘状态与棋谱（RE + 名称后缀）→ 自动存盘
  function openEndModal() {
    if (trial) { toast('试下模式不会写入棋谱：请先点「退出试下」再结束对弈', 2600); return; }
    if (tsumego) { toast('死活题模式不存盘；要正常对弈并存盘请先点「新局」', 2400); return; }
    if (gameEnded) {
      switchTab('kifu'); renderKifuList();
      toast('本局已结束并存盘，可在「棋谱」页查看 / 导出；点「新局」开始下一局', 3200);
      return;
    }
    if (!engine.moves.length) { toast('还没有落子，先下一手再结束'); return; }
    var human = humanColor();
    var setup = setupStones().length;
    $('end-summary').textContent = '共 ' + engine.moves.length + ' 手' + (setup >= 2 ? (' · 让 ' + setup + ' 子') : '') +
      ' · 贴目 ' + komi + ' · 你执' + (human === 1 ? '黑' : '白');
    var first = document.querySelector('input[name="end-result"][value="resign"]');
    if (first) first.checked = true;
    $('end-modal').style.display = 'flex';
  }
  function endGame(code) {
    gameResult = code || '';
    gameEnded = true;
    saveCurrent();
    var k = Ku.get(currentKifuId);
    var label = resultLong(gameResult);
    refreshUI();
    var base = k ? k.name.replace(/ · (黑中盘胜|白中盘胜|和棋)$/, '') : '';
    $('analysis-text').textContent = '对局已结束并保存：' + base + (label ? ' · ' + label : '') +
      '。可在「棋谱」页查看或导出 SGF；点「新局」开始下一局，点「悔棋」可继续对弈。';
    toast('已结束并存盘：' + (k ? k.name : ''), 3600);
  }
  bind('btn-endgame', openEndModal);
  bind('end-close', function () { $('end-modal').style.display = 'none'; });
  bind('end-cancel', function () { $('end-modal').style.display = 'none'; });
  $('end-modal').addEventListener('click', function (e) { if (e.target === this) this.style.display = 'none'; });
  bind('end-confirm', function () {
    var sel = document.querySelector('input[name="end-result"]:checked');
    var v = sel ? sel.value : 'none';
    var human = humanColor();
    var code = '';
    if (v === 'resign') code = (human === 1 ? 'W' : 'B') + '+R';
    else if (v === 'ai_resign') code = (human === 1 ? 'B' : 'W') + '+R';
    else if (v === 'draw') code = 'Draw';
    $('end-modal').style.display = 'none';
    endGame(code);
  });
  if ($('sel-handicap')) $('sel-handicap').addEventListener('change', function () {
    var h = parseInt(this.value, 10) || 0;
    var k = $('inp-komi');
    if (h >= 2) {
      if (k) k.value = '0.5'; // 让子棋默认贴 0.5 目（可手改）
      var hs = h === 2 ? '对角两星' : (h === 4 ? '四角星' : (h === 5 ? '四角 + 天元' : (h === 6 ? '四角 + 两边星' : (h === 8 ? '四角 + 四边星' : (h === 9 ? '四角 + 四边星 + 天元' : '')))));
      toast('让子棋：黑方摆 ' + h + ' 子' + (hs ? '（' + hs + '）' : '') + '、白方先行，贴目已设为 0.5；点「新局」开始', 3200);
    } else if (k && parseFloat(k.value) === 0.5) {
      k.value = size === 19 ? '7.5' : '6.5';
    }
  });
  bind('btn-undo', function () {
    if (trial) { trialUndo(); return; }
    if (tsumego) { tsumegoUndo(); return; }
    if (selfStudy) {
      // 自研：悔棋 = 删掉自己复盘着法的最后一手（与棋谱「悔棋」一致）
      if (busy) { toast('引擎思考中，请稍候'); return; }
      if (!allMoves.length) { toast('还没有落子，无可悔棋'); return; }
      engine.undo(); allMoves.pop(); viewIdx = allMoves.length;
      showHints = []; clearVariation(); analysisSeq++;
      refreshUI();
      scheduleAutoReview();
      return;
    }
    if (viewIdx >= 0) gotoMove(-1);
    if (gameEnded) { gameEnded = false; gameResult = ''; }
    engine.undo(); showHints = []; refreshUI(); saveCurrent();
  });
  bind('btn-pass', function () {
    if (trial) { trialPass(); return; }
    if (tsumego) { toast('死活题模式不支持停一手；可用「死活题」页签的「悔棋 / 重来 / 退出试下」', 2400); return; }
    if (selfStudy) {
      if (busy) { toast('引擎思考中，请稍候'); return; }
      engine.pass();
      allMoves.push({ x: -1, y: -1, color: engine.moves[engine.moves.length - 1].color, pass: true });
      viewIdx = allMoves.length; gameResult = '';
      showHints = []; clearVariation(); analysisSeq++;
      refreshUI(); scheduleAutoReview();
      toast('已停一手（记入棋谱，可悔棋撤销）', 1800);
      return;
    }
    if (gameEnded) { toast('本局已结束，点「新局」开始下一局'); return; }
    if (viewIdx >= 0) gotoMove(-1);
    engine.pass(); showHints = []; refreshUI(); saveCurrent();
    var ms = engine.moves;
    if (ms.length >= 2 && ms[ms.length - 1].pass && ms[ms.length - 2].pass) {
      toast('双方连续停一手，对局可以结束了', 2600);
      openEndModal();
    }
  });
  bind('btn-ai', function () { aiMove(); });
  bind('btn-hint', function () { hint(); });
  bind('btn-review', function () { review(false); });
  bind('btn-deep', function () { review(true); });
  bind('btn-review-stop', function () {
    if (!reviewRunning) return;
    reviewAbort = true;
    // 立刻掐断在途的这一手（本地引擎 / 智子云 / 自建），不用等它算完或等超时
    try { if (window.LocalEngine && LocalEngine.cancelAnalyze) LocalEngine.cancelAnalyze(); } catch (e) {}
    try { if (window.Zhizi && Zhizi.cancelAnalyze) Zhizi.cancelAnalyze(); } catch (e) {}
    var b = $('btn-review-stop');
    if (b) { b.disabled = true; b.textContent = '正在停止…'; }
    toast('已停止复盘：保留已完成的结果', 2200);
  });
  bind('btn-zhizi', function () { toggleDeep(); });
  // 棋谱导航
  // 自己复盘：自己就是棋谱，翻手走 gotoMove（与点 SGF 棋盘完全同一套）；空盘时第一手/上一手/下一手给出提示
  bind('nav-first', function () {
    if (selfStudy && !allMoves.length) { toast('自己复盘：先在棋盘上点第一手', 2000); return; }
    gotoMove(0);
  });
  bind('nav-prev', function () {
    if (selfStudy && !allMoves.length) { toast('还没有落子', 1800); return; }
    gotoMove((viewIdx < 0 ? allMoves.length : viewIdx) - 1);
  });
  bind('nav-next', function () {
    if (selfStudy && !allMoves.length) { toast('还没有落子', 1800); return; }
    gotoMove((viewIdx < 0 ? allMoves.length : viewIdx) + 1);
  });
  bind('nav-last', function () { gotoMove(allMoves.length); });
  bind('nav-live', function () {
    if (trial) { exitKifuTrial(); return; }
    gotoMove(selfStudy ? allMoves.length : -1); // 自己复盘：回到最新一手（不是实时对弈）
  });
  bind('nav-here', function () { analyzeHere(); });
  bind('btn-autohint', function () { setAutoHint(!autoHint); });
  if ($('btn-selfstudy')) bind('btn-selfstudy', function () { if (selfStudy) selfStudyExit(); else selfStudyEnter(); });
  if ($('btn-selfstudy-exit')) bind('btn-selfstudy-exit', function () { selfStudyExit(); });
  bind('btn-last5', function () { setShowLast5(!showLast5); });
  bind('btn-truenext', function () {
    showTrueNext = !showTrueNext;
    var b = $('btn-truenext');
    b.classList.toggle('on', showTrueNext);
    b.setAttribute('aria-pressed', showTrueNext ? 'true' : 'false');
    draw();
    if (showTrueNext) {
      toast(viewIdx < 0 || viewIdx >= allMoves.length
        ? '已开启：翻到棋谱中间手即显示实战下一手标记（与前二选重合画金色三角，否则画棋子+内部三角）'
        : '实战下一手：与 AI 前二选重合为金色三角；其余（含三~五选）画棋子+内部三角', 2600);
    }
  });
  bind('var-clear', function () { clearVariation(); draw(); Viz.candidates($('cand-list'), lastAnalysis, size, pickCandidate, selectedCand); });
  $('nav-range').addEventListener('input', function () { gotoMove(parseInt(this.value, 10)); });
  $('rng-level').addEventListener('input', function () { $('lbl-level').textContent = this.value; });
  $('sel-size').addEventListener('change', function () { newGame(parseInt(this.value, 10)); });

  // ===================== 打谱 / 对弈「试下」：把当前显示局面复制到棋盘上试下（自己下 / 与 AI 下 / 看提示） =====================
  // 试下不修改原对局 / 棋谱：进入时保存全部原状态并换上一副从当前显示局面复制出的临时棋盘，
  // 退出时原样恢复（含原局面、候选提示、PV、热力图等）。试下的着法只在临时棋盘上。
  function trialPickColor() {
    var sel = $('sel-trial-color');
    var v = sel ? sel.value : 'auto';
    if (v === '1') return 1;
    if (v === '2') return 2;
    return null;
  }
  function trialVisits() { return getVisits(); } // 沿用「对弈」页的「每手访问」（默认 500 访）

  function trialBuildEngine() {
    var b = trial.base;
    var e = new GoBoard.Engine(b.size);
    e.loadMoves(b.moves, b.setup);
    e.currentColor = b.currentColor;
    e.captures = { 1: b.captures[1], 2: b.captures[2] };
    return e;
  }

  function startKifuTrial() {
    if (trial) { exitKifuTrial(); return; }
    if (tsumego) { toast('当前是死活题模式：请先点「对弈」页「新局」退出死活题，再在顶部点「试下」', 3200); return; }
    if (deepOn || deepCtl) stopDeep(false);
    if (busy) { toast(providerLabel() + '正在计算，请稍候再试下', 2400); return; }
    clearTimeout(reviewTimer); reviewSeq++; analysisSeq++; pendingDeep = false;
    var vb = viewBoard();
    var bSize = size, bKomi = komi;
    var baseMoves = (vb.moves || []).map(function (m) {
      return { x: m.x, y: m.y, color: m.color, pass: (m.x < 0 || m.y < 0 || !!m.pass) };
    });
    var baseSetup = (gameSetup || []).filter(function (s) { return s.x >= 0; })
      .map(function (s) { return { x: s.x, y: s.y, color: s.color }; });
    trial = {
      aiOn: true, hintText: '', note: '', baseMoveCount: baseMoves.length,
      base: {
        size: bSize, komi: bKomi, moves: baseMoves, setup: baseSetup,
        currentColor: vb.currentColor, captures: { 1: vb.captures[1], 2: vb.captures[2] }
      },
      saved: {
        engine: engine, size: size, komi: komi, allMoves: allMoves, viewIdx: viewIdx,
        gameSetup: gameSetup, kifuPlayers: { black: kifuPlayers.black, white: kifuPlayers.white },
        gameEnded: gameEnded, gameResult: gameResult, currentKifuId: currentKifuId,
        badMoves: badMoves.slice(), showHints: showHints.slice(), lastAnalysis: lastAnalysis,
        selectedCand: selectedCand, pvMoves: pvMoves.slice(),
        varBoxHtml: $('var-box') ? $('var-box').innerHTML : '',
        varBoxDisplay: $('var-box') ? $('var-box').style.display : '',
        candListHtml: $('cand-list') ? $('cand-list').innerHTML : '',
        analysisText: $('analysis-text') ? $('analysis-text').textContent : '',
        heatLegendDisplay: $('heat-legend') ? $('heat-legend').style.display : 'none',
        lossData: lossData.slice(), lastCurveVals: lastCurveVals ? lastCurveVals.slice() : null, lossMode: lossMode
      }
    };
    size = bSize; komi = bKomi;
    engine = trialBuildEngine();
    allMoves = []; viewIdx = -1; gameSetup = baseSetup;
    gameEnded = false; gameResult = '';
    badMoves = [];
    lossData = []; lastCurveVals = null; heatHidden = false;
    renderLossChart();
    if (window.Viz) Viz.clearHeat($('heat-layer'));
    if ($('heat-legend')) $('heat-legend').style.display = 'none';
    showHints = []; lastAnalysis = null;
    selectedCand = -1; pvMoves = []; hoverXY = null;
    if (canvas) canvas.style.cursor = '';
    if ($('var-box')) $('var-box').style.display = 'none';
    refreshUI(); updateTrialUI();
    toast('已进入试下：当前局面已复制到棋盘，试下着法不会写入原棋谱/对局；点「退出试下」回到原局面', 3400);
  }

  function exitKifuTrial(silent) {
    if (!trial) return;
    var s = trial.saved;
    trialSeq++;
    trial = null;
    engine = s.engine; size = s.size; komi = s.komi; allMoves = s.allMoves; viewIdx = s.viewIdx;
    gameSetup = s.gameSetup; kifuPlayers = s.kifuPlayers;
    gameEnded = s.gameEnded; gameResult = s.gameResult; currentKifuId = s.currentKifuId;
    badMoves = s.badMoves; showHints = s.showHints; lastAnalysis = s.lastAnalysis;
    lossData = s.lossData || []; lastCurveVals = s.lastCurveVals || null;
    renderLossChart();
    if ($('curve-wrap') && lastCurveVals && lastCurveVals.length) {
      $('curve-wrap').style.display = ''; try { Viz.curve($('curve'), lastCurveVals); } catch (e) {}
    }
    selectedCand = s.selectedCand; pvMoves = s.pvMoves; hoverXY = null;
    if (canvas) canvas.style.cursor = '';
    if ($('var-box')) { $('var-box').innerHTML = s.varBoxHtml; $('var-box').style.display = s.varBoxDisplay; }
    if ($('cand-list')) $('cand-list').innerHTML = s.candListHtml;
    if ($('analysis-text')) $('analysis-text').textContent = s.analysisText;
    if ($('heat-legend')) $('heat-legend').style.display = s.heatLegendDisplay;
    if (window.Viz) {
      Viz.clearHeat($('heat-layer'));
      if (badMoves && badMoves.length) Viz.heat($('heat-layer'), engine, badMoves);
    }
    if (busy) setBusy(false);
    pendingDeep = false;
    refreshUI(); updateTrialUI();
    if (!silent) toast('已退出试下：回到原局面（试下着法未保存）', 2600);
  }

  function updateTrialUI() {
    var row = $('trial-panel'), btn = $('btn-kifu-trial');
    if (!trial) {
      if (row) row.style.display = 'none';
      if (btn) { btn.textContent = '试下'; btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); }
      if ($('trial-analysis')) $('trial-analysis').textContent = '';
      return;
    }
    if (row) row.style.display = '';
    if (btn) { btn.textContent = '退出试下'; btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true'); }
    var aiBtn = $('btn-trial-ai');
    if (aiBtn) {
      aiBtn.textContent = 'AI 应手：' + (trial.aiOn ? '开' : '关');
      aiBtn.classList.toggle('on', trial.aiOn);
      aiBtn.setAttribute('aria-pressed', trial.aiOn ? 'true' : 'false');
    }
    var pc = trialPickColor();
    var meWord = pc ? (pc === 1 ? '黑' : '白') : '当前行棋方';
    var plies = Math.max(0, engine.moves.length - trial.baseMoveCount);
    var st;
    if (busy) st = providerLabel() + ' 计算中…（已试下 ' + plies + ' 手）';
    else if (trial.aiOn) st = 'AI 应手已开：你点棋盘落子（' + meWord + '，黑/白随「我下」选），AI 自动替另一方应手 · 已试下 ' + plies + ' 手 · 当前' + (engine.currentColor === 1 ? '黑' : '白') + '方行棋';
    else st = 'AI 应手已关：只有你自己下（' + meWord + '，黑/白随「我下」选）· 已试下 ' + plies + ' 手 · 当前' + (engine.currentColor === 1 ? '黑' : '白') + '方行棋';
    st += ' · 应手/提示按「对弈」页每手访问 ' + trialVisits() + ' 访';
    if ($('trial-status')) $('trial-status').textContent = st;
    if ($('trial-analysis')) $('trial-analysis').textContent = [trial.note, trial.hintText].filter(Boolean).join('\n');
  }

  function toggleTrialAi() {
    if (!trial) return;
    if (busy) { toast('引擎思考中，等这一手应完再切换', 2200); return; }
    trial.aiOn = !trial.aiOn;
    updateTrialUI();
    toast(trial.aiOn
      ? '试下（AI 应手）已开：你落子后 AI 自动替另一方应手；应手访问数按「每手访问」'
      : '试下（AI 应手）已关：现在只有你自己下棋（黑/白随「我下」选），局面保持不变', 2800);
  }

  function trialAiMove() {
    if (!trial || busy) return;
    var seq = trialSeq;
    var color = engine.currentColor;
    var need = trialVisits();
    var ctx = ctxForAnalysis(color);
    ctx.maxVisits = need;
    ctx.waitMs = Math.max(45000, need * 400);
    setBusy(true, providerLabel() + '思考中（' + need + 'v）…');
    updateTrialUI();
    Zhizi.analyze(ctx).then(function (res) {
      if (!trial || seq !== trialSeq) return;
      var c = res && res.ok && res.candidates && res.candidates[0];
      if (!c) {
        var msg = (res && res.error) || (providerLabel() + '未返回候选着法');
        trial.note = 'AI 应手失败：' + msg;
        toast('AI 未落子：' + msg, 5000);
        return;
      }
      lastAnalysis = res;
      if (c.x < 0) {
        engine.pass();
        trial.note = 'AI 停一手（' + need + ' 访）。';
      } else {
        var r = engine.play(c.x, c.y, color);
        if (!r.ok) trial.note = 'AI 着法不合法：' + r.error;
        else {
          var wr = c.winrate != null ? (c.winrate * 100).toFixed(1) + '%' : '—';
          trial.note = 'AI（' + (color === 1 ? '黑' : '白') + '）下 ' + coordLabel(c.x, c.y) +
            '（' + need + ' 访，行棋方胜率 ' + wr + (c.scoreLead != null ? '，领先 ' + c.scoreLead.toFixed(1) + ' 目' : '') + '）';
        }
      }
      showHints = []; refreshUI();
      if (trial.note) toast(trial.note, 2400); // 覆盖思考中的长 toast
    }).catch(function (e) {
      if (trial && seq === trialSeq) trial.note = 'AI 应手失败：' + e.message;
      toast('AI 应手失败：' + e.message, 4000);
    }).then(function () {
      if (!trial || seq !== trialSeq) return;
      setBusy(false); updateTrialUI();
    });
  }

  function trialTap(p) {
    if (!trial) return;
    if (busy) { toast(providerLabel() + '思考中…'); return; }
    var pref = trialPickColor();
    var color = pref || engine.currentColor;
    var res = engine.play(p.x, p.y, color);
    if (!res.ok) { toast(res.error); return; }
    showHints = []; clearVariation(); trial.hintText = ''; trial.note = '';
    refreshUI(); updateTrialUI();
    if (trial.aiOn) trialAiMove();
  }

  function trialHint() {
    if (!trial) return;
    if (busy) { toast(providerLabel() + '思考中…'); return; }
    var seq = trialSeq;
    var color = engine.currentColor;
    var need = trialVisits();
    var ctx = ctxForAnalysis(color);
    ctx.maxVisits = need;
    ctx.waitMs = Math.max(45000, need * 400);
    setBusy(true, providerLabel() + '看提示（' + need + 'v）…');
    updateTrialUI();
    Zhizi.analyze(ctx).then(function (res) {
      if (!trial || seq !== trialSeq) return;
      if (!res || !res.ok || !res.candidates || !res.candidates.length) {
        trial.hintText = '看提示失败：' + ((res && res.error) || (providerLabel() + '未返回候选着法'));
        toast('未返回候选着法', 4000);
        refreshUI(); return;
      }
      lastAnalysis = res;
      showHints = res.candidates;
      refreshHoverPv();
      var c = res.candidates[0];
      var coord = c.x >= 0 ? coordLabel(c.x, c.y) : '停一手';
      var lines = [];
      lines.push('看提示（' + providerLabel() + '，' + need + ' 访）：' + (color === 1 ? '黑' : '白') + '方行棋 · 最佳 ' + coord +
        (c.winrate != null ? ' · 胜率 ' + (c.winrate * 100).toFixed(1) + '%' : '') +
        (c.scoreLead != null ? ' · 领先 ' + c.scoreLead.toFixed(1) + ' 目' : ''));
      lines.push('候选：' + res.candidates.slice(0, 5).map(function (cc, i) {
        return (i + 1) + '. ' + (cc.x >= 0 ? coordLabel(cc.x, cc.y) : '停') + (cc.winrate != null ? ' ' + (cc.winrate * 100).toFixed(1) + '%' : '');
      }).join('  '));
      lines.push('鼠标移到棋盘上的提示圈（一~五）可预览该点后续变化；点该点可直接落子。');
      trial.hintText = lines.join('\n');
      draw(); updateTrialUI();
      toast('看提示完成（' + need + ' 访）：最佳 ' + coord, 2200); // 覆盖看提示中的长 toast
    }).catch(function (e) {
      if (trial && seq === trialSeq) {
        trial.hintText = '看提示失败：' + e.message;
        toast('看提示失败：' + e.message, 4000);
        updateTrialUI();
      }
    }).then(function () {
      if (!trial || seq !== trialSeq) return;
      setBusy(false); updateTrialUI();
    });
  }

  function trialUndo() {
    if (!trial) return;
    if (busy) { toast('引擎思考中，请稍候'); return; }
    if (engine.moves.length <= trial.baseMoveCount) { toast('试下还没有落子（已在起始局面）'); return; }
    engine.undo();
    showHints = []; clearVariation(); trial.hintText = ''; trial.note = '';
    refreshUI(); updateTrialUI();
  }

  function trialRestart() {
    if (!trial) return;
    if (busy) { toast('引擎思考中，请稍候'); return; }
    engine = trialBuildEngine();
    showHints = []; clearVariation(); trial.hintText = ''; trial.note = '';
    refreshUI(); updateTrialUI();
    toast('已重来：回到刚进入试下时的局面', 2200);
  }

  function trialPass() {
    if (!trial) return;
    if (busy) { toast('引擎思考中，请稍候'); return; }
    engine.pass();
    showHints = []; clearVariation(); trial.hintText = ''; trial.note = '你停一手。';
    refreshUI(); updateTrialUI();
    if (trial.aiOn) trialAiMove();
  }

  if ($('btn-kifu-trial')) bind('btn-kifu-trial', function () { startKifuTrial(); });
  if ($('btn-trial-ai')) bind('btn-trial-ai', function () { toggleTrialAi(); });
  if ($('btn-trial-hint')) bind('btn-trial-hint', function () { trialHint(); });
  if ($('btn-trial-undo')) bind('btn-trial-undo', function () { trialUndo(); });
  if ($('btn-trial-restart')) bind('btn-trial-restart', function () { trialRestart(); });
  if ($('btn-trial-exit')) bind('btn-trial-exit', function () { exitKifuTrial(); });
  if ($('sel-trial-color')) $('sel-trial-color').addEventListener('change', function () {
    if (!trial) return;
    updateTrialUI();
    toast(this.value === 'auto' ? '我下：按当前轮次自动交替' : ('我下：固定执' + (this.value === '1' ? '黑' : '白')), 2200);
  });

  // ===================== 死活题：LizGoban Tsumego frame 模板 + 试下与 AI 对弈 =====================
  function tsumegoFillSelect() {
    var sel = $('sel-tsu-prob'); if (!sel || !window.Tsumego) return;
    sel.innerHTML = '';
    var meta = window.Tsumego.TYPE_META;
    var groups = {};
    window.Tsumego.Problems.forEach(function (p, i) {
      var tp = p.type && meta[p.type] ? p.type : window.Tsumego.inferType(p);
      if (!groups[tp]) groups[tp] = [];
      groups[tp].push({ p: p, i: i });
    });
    ['black-kill', 'white-live', 'white-kill', 'black-live'].forEach(function (tp) {
      if (!groups[tp] || !groups[tp].length) return;
      var og = document.createElement('optgroup');
      og.label = meta[tp].label + '（' + meta[tp].desc + '）';
      groups[tp].forEach(function (g) {
        var opt = document.createElement('option');
        opt.value = String(g.i);
        opt.textContent = g.p.name;
        og.appendChild(opt);
      });
      sel.appendChild(og);
    });
  }
  // 彩字：把 (x,y) 转成棋盘坐标（列 A–T 跳过 I，行自下而上 1–size）
  function coordLabel(x, y) { return LETTERS.charAt(x) + (size - y); }

  // 着手类型：下拉值（black-kill / white-live / white-kill / black-live）即当前题目的类型
  function tsumegoResolveType(problem, opt) {
    if (window.Tsumego && window.Tsumego.TYPE_META[opt]) return opt;
    return window.Tsumego.inferType(problem);
  }


  // 载入一道死活题（按当前「攻方 / 自动套用模板」设置重算外框并重置棋盘；不自动开始试下）
  function loadTsumego(problem) {
    if (!problem || !window.Tsumego) return;
    if (trial) exitKifuTrial(true);
    if (selfStudy) selfStudyExit();
    if (deepOn) stopDeep(false);
    if (busy) { toast('引擎思考中，请稍候再载入'); return; }
    tsumegoStopStream(); tsumegoCalcOn = false;
    clearTimeout(reviewTimer); reviewSeq++; analysisSeq++;
    var sz = problem.size || 19, km = problem.komi != null ? problem.komi : 7.5;
    var typeEl = $('sel-tsu-type');
    var type = tsumegoResolveType(problem, typeEl ? typeEl.value : '');
    var meta = window.Tsumego.TYPE_META[type];
    var toPlay = meta.toPlay, attacker = meta.attacker;
    var frameOn = $('chk-tsu-frame') ? $('chk-tsu-frame').checked : true;
    var frame = null;
    if (frameOn) {
      try {
        frame = window.Tsumego.Frame.build(sz, problem.setup, km, {
          attacker: attacker,
          blackToPlay: (toPlay === 1)
        });
      } catch (e) { frame = null; }
    }
    tsumego = {
      name: problem.name || '死活题', task: problem.task || '', desc: problem.desc || '',
      problem: problem, size: sz, komi: km,
      type: type, typeLabel: meta.label, typeDesc: meta.desc,
      toPlay: toPlay,
      attacker: attacker, defender: 3 - attacker,
      frameOn: frameOn, frame: frame,
      trial: false, evalText: '', moveNote: ''
    };
    size = sz; komi = km;
    kifuPlayers = { black: '', white: '' }; // 死活题不显示对局者名字
    if ($('sel-size')) { $('sel-size').value = String(size); if ($('sel-size').value !== String(size)) $('sel-size').value = '19'; }
    if ($('inp-komi')) $('inp-komi').value = String(komi);
    engine = new GoBoard.Engine(size);
    gameSetup = problem.setup.filter(function (st) { return st.x >= 0; }).map(function (st) { return { x: st.x, y: st.y, color: st.color }; });
    gameSetup.forEach(function (st) { engine.setStone(st.x, st.y, st.color); });
    tsumego.frameKeys = {};
    if (tsumego.frameOn && frame && frame.fill) {
      frame.fill.forEach(function (f) {
        if (f.x < 0 || f.y < 0 || f.x >= size || f.y >= size) return;
        if (engine.get(f.x, f.y) !== 0) return; // 不覆盖题目原有棋子
        engine.setStone(f.x, f.y, f.color);
        gameSetup.push({ x: f.x, y: f.y, color: f.color });
        tsumego.frameKeys[f.x + ',' + f.y] = 1;
      });
    }
    allMoves = []; viewIdx = -1; badMoves = []; lossData = []; lastCurveVals = null; heatHidden = false; gameEnded = false; gameResult = ''; currentKifuId = null;
    showHints = []; lastAnalysis = null; clearVariation(); pvMoves = [];
    engine.currentColor = tsumego.toPlay;
    renderLossChart();
    if (window.Viz) Viz.clearHeat($('heat-layer'));
    if ($('cand-list')) Viz.candidates($('cand-list'), null, size);
    if ($('curve-wrap')) $('curve-wrap').style.display = 'none';
    if ($('heat-legend')) $('heat-legend').style.display = 'none';
    refreshUI();
    updateTsumegoUI();
    toast('已载入死活题：' + tsumego.name + (tsumego.frameOn && frame ? '（死活模板外框 ' + frame.fill.length + ' 子）' : '（未套用模板）'), 2600);
  }

  function tsumegoLoadFromSelect() {
    var sel = $('sel-tsu-prob'); if (!sel || !window.Tsumego) return;
    var p = window.Tsumego.Problems[parseInt(sel.value, 10) || 0];
    if (!p) return;
    // 内置题自带明确着手类型（黑先杀 / 白先活）：同步下拉
    if ($('sel-tsu-type')) $('sel-tsu-type').value = p.type || window.Tsumego.inferType(p);
    loadTsumego(p);
  }

  // 当前题目（内置/导入）重新载入，保留试下开关；切换攻方或模板开关时调用
  function tsumegoReloadKeepTrial() {
    if (!tsumego || busy) return;
    var wasTrial = tsumego.trial;
    loadTsumego(tsumego.problem);
    if (wasTrial) { tsumego.trial = true; refreshUI(); updateTsumegoUI(); }
  }

  function tsumegoDefWord() { return tsumego.defender === 1 ? '黑' : '白'; }
  function tsumegoAtkWord() { return tsumego.attacker === 1 ? '黑' : '白'; }

  // 「我下」颜色：'auto' → 按当前轮次（engine.currentColor）交替；'1'/'2' → 固定执黑/白
  function tsumegoPickColor() {
    var sel = $('sel-tsu-color');
    var v = sel ? sel.value : 'auto';
    if (v === '1') return 1;
    if (v === '2') return 2;
    return null;
  }

  // 死活题计算强度（「算力」下拉）：到 N 访停（试下 AI 应手与局面评估都算到 N 访自动停）/ 一直算（评估不限访问）
  function tsumegoStrength() {
    var el = $('sel-tsu-mode');
    var v = el ? el.value : '500';
    if (v === 'always') return { mode: 'always', aiVisits: 500, streamMax: 0, label: '一直算' };
    var n = parseInt(v, 10);
    if (!isFinite(n) || n < 50) n = 500;
    return { mode: 'auto', aiVisits: n, streamMax: n, label: '到 ' + n + ' 访停' };
  }

  // 胜率 → 死活判定文字（实测：模板配平后守方净死时攻方胜率≈70%+，守方做活时≈<5%；65% / 35% 为分界）
  function tsumegoVerdict(bw) {
    if (!tsumego || bw == null) return '';
    var defAlive;
    if (tsumego.defender === 2) defAlive = bw >= 0.65 ? false : (bw <= 0.35 ? true : null);
    else defAlive = bw <= 0.35 ? false : (bw >= 0.65 ? true : null);
    var v = defAlive === null ? (tsumegoDefWord() + '棋死活未定') : (tsumegoDefWord() + '棋' + (defAlive ? '已活' : '已死'));
    if (defAlive !== null) {
      // 题目目标：先行方（toPlay）是守方 → 做活；是攻方 → 杀棋
      var goalAlive = tsumego.toPlay === tsumego.defender;
      v += (defAlive === goalAlive) ? '（符合题目目标）' : '（未达成题目目标）';
    }
    return v;
  }

  // ---------- 死活题：引擎持续计算（不限时间/访问，直到用户点「停止计算」） ----------
  function tsumegoSetCalcBtn() {
    var b = $('btn-tsu-calc'); if (!b) return;
    b.textContent = tsumegoCalcOn ? '停止计算' : '开始计算';
    b.classList.toggle('primary', tsumegoCalcOn);
  }
  // 取消当前流并作废旧回调（不改 tsumegoCalcOn 意图）
  function tsumegoPauseStream() {
    var ctl = tsumegoCtl; tsumegoCtl = null;
    tsumegoCalcSeq++;
    if (ctl) { try { ctl.cancel(); } catch (e) {} }
  }
  // 停止计算（用户点「停止计算」/ 换题 / 离开死活题）
  function tsumegoStopStream() {
    tsumegoPauseStream();
  }
  function tsumegoBeginStream() {
    if (!tsumego || !tsumegoCalcOn || busy || tsumegoCtl) return;
    var seq = ++tsumegoCalcSeq;
    var color = engine.currentColor;
    var ctx = ctxForAnalysis(color);
    ctx.maxVisits = 100000000; // 流式：不限访问数，直到停止
    ctx.waitMs = 0;
    tsumegoPaintAt = 0;
    var ctl = Zhizi.stream(ctx, function (res) {
      if (seq !== tsumegoCalcSeq || !tsumego || !tsumegoCalcOn) return;
      if (!res || !res.ok) return;
      var now = Date.now();
      if (now - tsumegoPaintAt < 250) return; // 节流刷新
      tsumegoPaintAt = now;
      tsumegoPaintCalc(res, color);
    });
    tsumegoCtl = ctl;
    ctl.promise.then(function (res) {
      if (tsumegoCtl === ctl) tsumegoCtl = null;
      if (seq !== tsumegoCalcSeq) return; // 已被停止 / 换局面
      if (res && !res.ok && !res.cancelled) {
        tsumegoCalcOn = false;
        if (tsumego) { tsumego.evalText = '计算中断：' + (res.error || '连接已断开'); }
        tsumegoSetCalcBtn(); updateTsumegoUI();
        toast('计算中断：' + ((res && res.error) || '连接已断开'), 4200);
      }
    });
    tsumegoSetCalcBtn();
    updateTsumegoUI();
  }
  // 计算跟随局面：取消旧流并按当前局面重新开始（保持"想继续算"）
  function tsumegoRestartStream() {
    if (!tsumego || !tsumegoCalcOn) return;
    tsumegoPauseStream();
    if (!busy) tsumegoBeginStream();
  }
  function tsumegoPaintCalc(res, color) {
    var cands = res.candidates || [];
    if (!cands.length) return;
    lastAnalysis = res;
    showHints = autoHint ? cands : []; // 自动提示关：不给棋盘候选（只在右侧更新文字分析）
    refreshHoverPv();
    draw();
    var c = cands[0];
    var bw = c.winrate != null ? (color === 1 ? c.winrate : 1 - c.winrate) : null;
    var coord = c.x >= 0 ? coordLabel(c.x, c.y) : '停一手';
    var n = (res.rootInfo && res.rootInfo.visits) || c.visits || 0;
    var st = tsumegoStrength();
    var maxV = st.streamMax; // 0 = 一直算
    var cw = c.winrate != null ? (c.winrate * 100).toFixed(1) + '%' : '—';
    var calcLine = '引擎计算中（' + providerLabel() + '）：已算 ' + n + ' 访' + (maxV ? ' / ' + maxV + ' 访' : '') +
      ' · 最佳 ' + coord + ' · ' + (color === 1 ? '黑' : '白') + '方行棋，行棋方胜率 ' + cw +
      (c.scoreLead != null ? ' · 领先 ' + c.scoreLead.toFixed(1) + ' 目' : '') +
      (bw != null ? ' · 黑胜率 ' + (bw * 100).toFixed(1) + '% · 判定：' + tsumegoVerdict(bw) : '');
    var pv = (c.pv || []).slice(0, 8).join(' ');
    var reached = maxV && n >= maxV;
    var lines = [];
    if (tsumego.moveNote) lines.push(tsumego.moveNote);
    lines.push(reached ? calcLine.replace(/^引擎计算中/, '计算完成（' + n + ' 访）') : calcLine);
    if (pv) lines.push('预计变化：' + pv);
    var hintOffNote = autoHint ? '' : '（「自动提示」已关：不在棋盘画候选圈，只看这里的文字；点顶部「自动提示：开」可在棋盘显示候选圈）';
    lines.push(reached ? ('已达到 ' + maxV + ' 访，自动停止；想要更准可把「算力」改成「到 1000 访停」或「一直算」。' + hintOffNote)
      : (maxV ? ('算到 ' + maxV + ' 访自动停下；棋盘上带序号圆点为候选（1 最强）。' + hintOffNote)
        : ('一直算（不限访问）：每次落子后自动按新局面接着算；再点「停止计算」才停。' + hintOffNote)));
    tsumego.evalText = lines.join('\n');
    // 候选列表（棋谱页的列表不可见，但保持一致）
    if ($('cand-list')) Viz.candidates($('cand-list'), res, size);
    if (reached) {
      // 到 N 访自动停：取消流、按钮恢复「开始计算」、保留最终结果
      tsumegoCalcOn = false;
      tsumegoPauseStream();
      tsumegoSetCalcBtn();
    }
    updateTsumegoUI();
  }
  function toggleTsumegoCalc() {
    if (!tsumego) { toast('请先载入一道死活题'); return; }
    var st = tsumegoStrength();
    if (tsumegoCalcOn) {
      tsumegoCalcOn = false;
      tsumegoStopStream();
      if (tsumego.evalText) tsumego.evalText = tsumego.evalText.replace(/^引擎计算中/m, '已停止计算（最后一次结果）');
      tsumegoSetCalcBtn(); updateTsumegoUI();
      toast('已停止计算', 1800);
      return;
    }
    tsumegoCalcOn = true;
    tsumego.evalText = tsumego.moveNote || '';
    tsumegoSetCalcBtn();
    if (busy) {
      toast('当前应手算完后自动开始计算…', 2400);
    } else {
      tsumegoBeginStream();
      var offNote = autoHint ? '' : '；「自动提示」已关：只在右侧显示文字分析，不在棋盘画候选圈';
      toast(st.streamMax
        ? ('开始计算当前局面（' + providerLabel() + '）：算到 ' + st.streamMax + ' 访自动停' + offNote)
        : ('开始计算当前局面（' + providerLabel() + '）：一直算（不限访问），再点「停止计算」才停' + offNote), 3000);
    }
    updateTsumegoUI();
  }

  function updateTsumegoUI() {
    if (!$('tsu-status')) return;
    if (!tsumego) {
      $('tsu-problem-info').textContent = '尚未载入题目：从上方选一道内置题或导入/粘贴 SGF 死活题。';
      $('tsu-status').textContent = '点「载入所选题目」或直接选一道题开始。';
      $('tsu-analysis').textContent = '';
      var tb = $('btn-tsu-trial'); if (tb) tb.textContent = '试下';
      tsumegoSetCalcBtn();
      return;
    }
    var dispName = tsumego.name.replace(/ · (黑先杀|白先活|白先杀|黑先活)$/, ' · ' + tsumego.typeLabel);
    var info = dispName + '（' + size + ' 路 · ' + tsumego.typeLabel + '：' + tsumego.typeDesc +
      (tsumego.frameOn && tsumego.frame ? ' · 死活模板外框 ' + tsumego.frame.fill.length + ' 子' : ' · 未套用模板') + '）';
    if (tsumego.desc) info += ' ' + tsumego.desc;
    $('tsu-problem-info').textContent = info;
    var pc = tsumegoPickColor();
    var meWord = pc ? (pc === 1 ? '黑' : '白') : '当前行棋方';
    var stg = tsumegoStrength();
    var calcTag = tsumegoCalcOn ? (' · 引擎计算中（' + (stg.streamMax ? '到 ' + stg.streamMax + ' 访自动停' : '一直算，点「停止计算」结束') + '）') : '';
    var st;
    if (busy) {
      st = providerLabel() + ' 应手中…（已下 ' + engine.moves.length + ' 手）' + calcTag;
    } else if (tsumego.trial) {
      st = '试下已开：你点棋盘落子（' + meWord + '，黑/白随你选），AI 自动替另一方应手；再点「取消试下」只自己下（局面不变）· 已下 ' + engine.moves.length + ' 手' + calcTag;
    } else {
      st = '试下已关：只有你自己下棋（' + meWord + '，随时可换黑白）· 已下 ' + engine.moves.length + ' 手，当前' + (engine.currentColor === 1 ? '黑' : '白') + '方行棋' + calcTag;
    }
    $('tsu-status').textContent = st;
    $('tsu-analysis').textContent = tsumego.evalText || '';
    var b = $('btn-tsu-trial');
    if (b) b.textContent = tsumego.trial ? '取消试下' : '试下';
    tsumegoSetCalcBtn();
  }

  // 试下开关：只切换"AI 是否自动应手"，不重置局面、不限制你下黑或白
  function toggleTsumegoTrial() {
    if (!tsumego) { toast('请先载入一道死活题'); return; }
    if (busy) { toast('引擎思考中，等这一手应完再切换'); return; }
    tsumego.trial = !tsumego.trial;
    if (tsumego.trial) {
      toast('试下已开启：你点棋盘落子后，AI 自动替另一方应手；随时可再点「取消试下」，局面保留', 3200);
    } else {
      toast('试下已关闭：现在只有你自己下棋（黑/白均可），局面保持不变', 2800);
    }
    updateTsumegoUI();
  }

  // 棋盘点击（死活题模式）：任何时候都允许玩家自己落子（黑/白随「我下」选择）；
  // 试下开启时落子后由 AI 替另一方应手
  function tsumegoTap(p) {
    if (!tsumego) return;
    if (busy) { toast(providerLabel() + '思考中…'); return; }
    var pref = tsumegoPickColor();
    var color = pref || engine.currentColor;
    var res = engine.play(p.x, p.y, color);
    if (!res.ok) { toast(res.error); return; }
    showHints = []; clearVariation(); tsumego.evalText = ''; tsumego.moveNote = '';
    refreshUI(); updateTsumegoUI();
    if (tsumegoCalcOn) tsumegoRestartStream(); // 计算跟随新局面
    if (tsumego.trial) tsumegoAiMove();          // 试下：AI 替另一方应手
  }

  // 试下：AI 应手（下当前行棋方 = 你刚落子方的对面，跟随当前算力来源）；访问数取「算力」设置（默认 500 访）
  // 应手完成后自动开始当前新局面的计算（按「算力」：到 N 访停 / 一直算），不再用几十访草率评估
  function tsumegoAiMove() {
    if (!tsumego || busy) return;
    tsumegoPauseStream(); // AI 应手期间暂停持续计算，结束后自动恢复
    var stg = tsumegoStrength();
    var need = stg.aiVisits;
    var color = engine.currentColor;
    var ctx = ctxForAnalysis(color);
    ctx.maxVisits = need;
    ctx.waitMs = Math.max(45000, need * 400);
    setBusy(true, providerLabel() + '思考中（' + need + 'v，' + (need >= 500 ? '本地引擎约需几十秒' : '请稍候') + '）…');
    updateTsumegoUI();
    Zhizi.analyze(ctx).then(function (res) {
      if (!tsumego) return;
      var c = res && res.ok && res.candidates && res.candidates[0];
      if (!c) {
        var msg = (res && res.error) || (providerLabel() + '未返回候选着法');
        tsumego.evalText = 'AI 应手失败：' + msg;
        toast('AI 未落子：' + msg, 5000);
        return;
      }
      lastAnalysis = res;
      if (c.x < 0) {
        engine.pass();
        tsumego.moveNote = 'AI 停一手（' + need + ' 访）。';
      } else {
        var r = engine.play(c.x, c.y, color);
        if (!r.ok) { tsumego.moveNote = 'AI 着法不合法：' + r.error; }
        else {
          var wr = c.winrate != null ? (c.winrate * 100).toFixed(1) + '%' : '—';
          tsumego.moveNote = 'AI（' + (color === 1 ? '黑' : '白') + '）下 ' + coordLabel(c.x, c.y) +
            '（' + need + ' 访，行棋方胜率 ' + wr + (c.scoreLead != null ? '，领先 ' + c.scoreLead.toFixed(1) + ' 目' : '') + '）';
        }
      }
      tsumego.evalText = tsumego.moveNote;
      showHints = []; refreshUI(); updateTsumegoUI();
    }).catch(function (e) {
      toast('AI 应手失败：' + e.message, 4000);
      if (tsumego) { tsumego.evalText = 'AI 应手失败：' + e.message; }
    }).then(function () {
      setBusy(false);
      if (tsumego) {
        // 试下中：每次局面变化后自动开始计算（按「算力」到 N 访停或一直算）；
        // 但「自动提示」关着时不自动开算（否则会出候选提示），只在用户自己点了「开始计算」时算
        if (tsumego.trial && autoHint) { tsumegoCalcOn = true; tsumegoSetCalcBtn(); tsumegoRestartStream(); }
        else if (tsumegoCalcOn) tsumegoRestartStream();
      }
      updateTsumegoUI();
    });
  }

  // 试下：用引擎胜率评估当前局面（黑方胜率 + 死活判定）
  function tsumegoJudge() {
    if (!tsumego) return Promise.resolve();
    var color = engine.currentColor;
    var ctx = ctxForAnalysis(color);
    var need = tsumegoStrength().aiVisits;
    ctx.maxVisits = need;
    ctx.waitMs = Math.max(20000, need * 400);
    return Zhizi.analyze(ctx).then(function (res) {
      if (!tsumego) return;
      var c = res && res.ok && res.candidates && res.candidates[0];
      if (!c || c.winrate == null) return;
      var bw = color === 1 ? c.winrate : 1 - c.winrate; // 黑方胜率
      var prev = tsumego.evalText ? (tsumego.evalText + '\n') : '';
      tsumego.evalText = prev + '局面评估：黑胜率 ' + (bw * 100).toFixed(1) + '% · 判定：' + tsumegoVerdict(bw);
      updateTsumegoUI();
    }).catch(function () {});
  }

  // 悔棋：撤销上一手（可连续撤）；计算开启时跟随局面重算
  function tsumegoUndo() {
    if (!tsumego) return;
    if (busy) { toast('引擎思考中，请稍候'); return; }
    if (!engine.moves.length) { toast('还没有落子'); return; }
    engine.undo();
    showHints = []; tsumego.evalText = ''; tsumego.moveNote = '';
    refreshUI(); updateTsumegoUI();
    if (tsumegoCalcOn) tsumegoRestartStream();
  }

  function tsumegoRestart() {
    if (!tsumego) { toast('请先载入一道死活题'); return; }
    if (busy) { toast('引擎思考中，请稍候'); return; }
    var wasTrial = tsumego.trial, wasCalc = tsumegoCalcOn;
    loadTsumego(tsumego.problem); // loadTsumego 会清掉 trial / calc 状态
    if (wasTrial) tsumego.trial = true;
    updateTsumegoUI(); tsumegoSetCalcBtn();
    if (wasCalc) { tsumegoCalcOn = true; tsumegoSetCalcBtn(); tsumegoBeginStream(); }
    toast('已重来：回到题目初始局面' + (wasTrial ? '（试下保持开启）' : ''));
  }

  // 解析并载入外部 SGF 死活题（摆子型）
  function tsumegoLoadSgfText(text, fallbackName) {
    var prob = window.Tsumego && window.Tsumego.parseProblemSgf(text, fallbackName);
    if (!prob) { toast('SGF 解析失败：需要包含 AB/AW 摆子（如 (;SZ[19]AW[aa][ba]AB[cc]PL[B])）', 3600); return false; }
    // 按 PL 先行方 + 棋子自动判断着手类型（黑先杀 / 白先活 …），可在「着手」下拉里手动改
    if ($('sel-tsu-type')) $('sel-tsu-type').value = prob.type || window.Tsumego.inferType(prob);
    loadTsumego(prob);
    return true;
  }

  if ($('btn-tsu-load')) bind('btn-tsu-load', function () { tsumegoLoadFromSelect(); });
  if ($('sel-tsu-prob')) $('sel-tsu-prob').addEventListener('change', function () { tsumegoLoadFromSelect(); });
  if ($('btn-tsu-import')) bind('btn-tsu-import', function () { $('file-tsu').click(); });
  if ($('file-tsu')) $('file-tsu').addEventListener('change', function () {
    var f = this.files && this.files[0]; if (!f) return;
    var reader = new FileReader();
    var inp = this;
    reader.onload = function () { tsumegoLoadSgfText(String(reader.result || ''), f.name.replace(/\.(sgf|txt)$/i, '')); inp.value = ''; };
    reader.readAsText(f, 'utf-8');
  });
  if ($('btn-tsu-paste')) bind('btn-tsu-paste', function () {
    var t = ($('tsu-sgf-text') || {}).value || '';
    if (!t.trim()) { toast('请先粘贴 SGF 文本'); return; }
    if (tsumegoLoadSgfText(t, '粘贴的死活题')) switchTab('tsumego');
  });
  if ($('sel-tsu-type')) $('sel-tsu-type').addEventListener('change', function () { if (tsumego) tsumegoReloadKeepTrial(); });
  if ($('sel-tsu-mode')) $('sel-tsu-mode').addEventListener('change', function () {
    try { localStorage.setItem(TSUMEGO_MODE_KEY, this.value); } catch (e) {}
    var stg = tsumegoStrength();
    toast(stg.streamMax
      ? ('死活题算力：AI 应手与局面评估都算到 ' + stg.streamMax + ' 访自动停')
      : '死活题算力：一直算（评估不限访问；AI 应手仍按 500 访，落子后自动接着算，直到点「停止计算」）', 3200);
    if (tsumego) { tsumegoSetCalcBtn(); updateTsumegoUI(); }
  });
  if ($('chk-tsu-frame')) $('chk-tsu-frame').addEventListener('change', function () { if (tsumego) tsumegoReloadKeepTrial(); else toast(this.checked ? '已开启：载入题目时自动套用死活模板' : '已关闭：载入题目时不套用模板'); });
  if ($('btn-tsu-trial')) bind('btn-tsu-trial', function () { toggleTsumegoTrial(); });
  if ($('btn-tsu-calc')) bind('btn-tsu-calc', function () { toggleTsumegoCalc(); });
  if ($('btn-tsu-undo')) bind('btn-tsu-undo', function () { tsumegoUndo(); });
  if ($('btn-tsu-restart')) bind('btn-tsu-restart', function () { tsumegoRestart(); });

  // ===================== 我的死活题库（批量导入 SGF 文件夹，localStorage 持久化） =====================
  function tsumegoLibLoad() {
    try {
      var raw = localStorage.getItem(TSUMEGO_LIB_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      tsumegoLib = Array.isArray(arr) ? arr.filter(function (x) { return x && typeof x.sgf === 'string'; }) : [];
    } catch (e) { tsumegoLib = []; }
  }
  function tsumegoLibSave() {
    try { localStorage.setItem(TSUMEGO_LIB_KEY, JSON.stringify(tsumegoLib)); return true; }
    catch (e) { toast('题库保存失败：本机存储空间不足（可清空题库或减少导入数量）', 4200); return false; }
  }
  function tsumegoLibChars() {
    var n = 0;
    for (var i = 0; i < tsumegoLib.length; i++) n += (tsumegoLib[i].sgf || '').length + 40;
    return n;
  }
  // entries: [{ name: '相对路径/文件名', text: 'SGF 文本' }] → { added, skipped, total }
  function tsumegoLibImportEntries(entries) {
    if (!window.Tsumego || !Array.isArray(entries)) return { added: 0, skipped: 0, total: tsumegoLib.length };
    var added = 0, skipped = 0;
    var chars = tsumegoLibChars();
    var seen = {};
    tsumegoLib.forEach(function (it) { seen[it.sgf] = 1; });
    for (var i = 0; i < entries.length; i++) {
      var en = entries[i] || {};
      var text = String(en.text || '').trim();
      if (!text) { skipped++; continue; }
      var prob = null;
      try { prob = window.Tsumego.parseProblemSgf(text, '死话题'); } catch (e) { prob = null; }
      if (!prob || !prob.setup || !prob.setup.length) { skipped++; continue; }
      if (tsumegoLib.length >= TSUMEGO_LIB_MAX || chars > TSUMEGO_LIB_MAX_CHARS) { skipped++; continue; }
      if (seen[text]) { skipped++; continue; }
      seen[text] = 1;
      var fname = String(en.name || '').replace(/\\/g, '/').split('/').pop().replace(/\.(sgf|txt)$/i, '').trim();
      var gn = (text.match(/\bGN\s*\[\s*([^\]]*?)\s*\]/i) || [])[1] || '';
      var title = (gn || fname || '未命名').trim() || '未命名';
      tsumegoLib.push({
        name: title, file: fname, sgf: text,
        type: prob.type || window.Tsumego.inferType(prob),
        size: prob.size, toPlay: prob.toPlay
      });
      chars += text.length + 40;
      added++;
    }
    if (added) tsumegoLibSave();
    tsumegoFillLibSelect();
    return { added: added, skipped: skipped, total: tsumegoLib.length };
  }
  function tsumegoFillLibSelect() {
    var sel = $('sel-tsu-lib'); if (!sel) return;
    var cnt = $('tsu-lib-count'); if (cnt) cnt.textContent = '题库 ' + tsumegoLib.length + ' 题';
    var q = (($('inp-tsu-lib-q') || {}).value || '').trim().toLowerCase();
    var prev = sel.value;
    sel.innerHTML = '';
    if (!tsumegoLib.length) {
      var o0 = document.createElement('option'); o0.value = ''; o0.textContent = '（题库为空：点「添加文件夹」批量导入 SGF 死活题）';
      sel.appendChild(o0);
      return;
    }
    var ph = document.createElement('option');
    ph.value = '';
    ph.textContent = '请选择题库题目…（选好即自动打开，或点「打开所选题目」）';
    sel.appendChild(ph);
    var meta = window.Tsumego.TYPE_META;
    var groups = { 'black-kill': [], 'white-live': [], 'white-kill': [], 'black-live': [] };
    var totalMatch = 0;
    for (var i = 0; i < tsumegoLib.length; i++) {
      var it = tsumegoLib[i];
      var hay = ((it.name || '') + ' ' + (it.file || '')).toLowerCase();
      if (q && hay.indexOf(q) < 0) continue;
      totalMatch++;
      var tp = groups[it.type] ? it.type : 'black-kill';
      groups[tp].push(i);
    }
    var shown = 0, LIMIT = 1200;
    ['black-kill', 'white-live', 'white-kill', 'black-live'].forEach(function (tp) {
      var idxs = groups[tp]; if (!idxs.length) return;
      var og = document.createElement('optgroup');
      og.label = meta[tp].label + '（' + idxs.length + ' 题）';
      for (var k = 0; k < idxs.length && shown < LIMIT; k++) {
        var it2 = tsumegoLib[idxs[k]];
        var o = document.createElement('option');
        o.value = String(idxs[k]);
        o.textContent = it2.name + (it2.file && it2.file !== it2.name ? '  [' + it2.file + ']' : '');
        og.appendChild(o); shown++;
      }
      sel.appendChild(og);
    });
    if (totalMatch > shown) {
      var more = document.createElement('option'); more.value = ''; more.disabled = true;
      more.textContent = '… 还有 ' + (totalMatch - shown) + ' 题未列出，请输入关键词缩小范围';
      sel.appendChild(more);
    }
    if (totalMatch === 0) {
      var none = document.createElement('option'); none.value = ''; none.disabled = true;
      none.textContent = '没有匹配「' + q + '」的题目';
      sel.appendChild(none);
      return;
    }
    if (prev) { sel.value = prev; if (sel.value !== prev) sel.selectedIndex = 0; }
  }
  // 选一道题库题目载入（按规定的手着类型同步下拉）
  function tsumegoLoadFromLib() {
    var sel = $('sel-tsu-lib'); if (!sel) return;
    if (sel.value === '') {
      if (tsumegoLib.length) toast('请先在题库下拉里选一道题，再点「打开所选题目」', 2400);
      return;
    }
    var it = tsumegoLib[parseInt(sel.value, 10)]; if (!it) return;
    var prob = null;
    try { prob = window.Tsumego.parseProblemSgf(it.sgf, it.name); } catch (e) { prob = null; }
    if (!prob) { toast('题目解析失败：' + (it.name || '')); return; }
    prob.name = it.name || prob.name;
    if (!prob.type) prob.type = it.type || window.Tsumego.inferType(prob);
    if ($('sel-tsu-type')) $('sel-tsu-type').value = prob.type;
    loadTsumego(prob);
  }
  // 从文件夹选择里读取所有 .sgf（串行读，完成后解析入库）
  function tsumegoLibImportFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) { return /\.(sgf|txt)$/i.test(f.name || ''); });
    if (!files.length) { toast('所选文件夹里没有 .sgf 文件', 2600); return; }
    var entries = [], idx = 0, failed = 0;
    toast('正在读取 ' + files.length + ' 个 SGF 文件…', 4000);
    (function next() {
      if (idx >= files.length) {
        var r = tsumegoLibImportEntries(entries);
        toast('题库导入完成：新增 ' + r.added + ' 题，跳过 ' + (r.skipped + failed) + ' 个，共 ' + r.total + ' 题', 4200);
        return;
      }
      var f = files[idx++];
      var rd = new FileReader();
      rd.onload = function () {
        entries.push({ name: f.webkitRelativePath || f.name || '', text: String(rd.result || '') });
        if (idx % 40 === 0) toast('正在读取 ' + idx + ' / ' + files.length + ' …', 1800);
        next();
      };
      rd.onerror = function () { failed++; next(); };
      rd.readAsText(f, 'utf-8');
    })();
  }
  if ($('btn-tsu-adddir')) bind('btn-tsu-adddir', function () { $('file-tsu-dir').click(); });
  if ($('file-tsu-dir')) $('file-tsu-dir').addEventListener('change', function () {
    var fl = this.files; var inp = this;
    tsumegoLibImportFiles(fl);
    setTimeout(function () { try { inp.value = ''; } catch (e) {} }, 500);
  });
  if ($('btn-tsu-clear-lib')) bind('btn-tsu-clear-lib', function () {
    if (!tsumegoLib.length) { toast('题库已是空的'); return; }
    if (!confirm('清空题库里的 ' + tsumegoLib.length + ' 道题？（不影响内置 6 题）')) return;
    tsumegoLib = [];
    try { localStorage.removeItem(TSUMEGO_LIB_KEY); } catch (e) {}
    tsumegoFillLibSelect();
    toast('题库已清空');
  });
  if ($('inp-tsu-lib-q')) $('inp-tsu-lib-q').addEventListener('input', function () { tsumegoFillLibSelect(); });
  if ($('btn-tsu-lib-open')) bind('btn-tsu-lib-open', function () {
    if (!tsumegoLib.length) { toast('题库为空：先点「添加文件夹（批量 SGF）」导入死活题'); return; }
    tsumegoLoadFromLib();
  });
  if ($('btn-tsu-lib-clear-q')) bind('btn-tsu-lib-clear-q', function () {
    var q = $('inp-tsu-lib-q'); if (q) q.value = '';
    tsumegoFillLibSelect();
  });
  if ($('sel-tsu-lib')) $('sel-tsu-lib').addEventListener('change', function () { tsumegoLoadFromLib(); });

  // tabs
  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      var name = t.getAttribute('data-tab');
      switchTab(name);
      if (name === 'tsumego' && !tsumego && window.Tsumego) tsumegoLoadFromSelect();
    });
  });

  // kifu
  bind('btn-save', function () { saveCurrent(); toast('棋谱已保存'); });
  bind('btn-import', function () { $('file-sgf').click(); });
  $('file-sgf').addEventListener('change', function () {
    var f = this.files && this.files[0]; if (!f) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var k = Ku.importSgf(String(reader.result), f.name.replace(/\.(sgf|txt)$/i, ''));
        renderKifuList(); loadKifu(k.id); toast('导入成功');
      } catch (e) { toast('导入失败：' + e.message); }
    };
    reader.readAsText(f);
  });
  bind('btn-export', function () {
    if (!currentKifuId) { toast('先保存或载入一份棋谱'); return; }
    var sgf = Ku.exportSgf(currentKifuId);
    var blob = new Blob([sgf], { type: 'application/x-go-sgf' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = (Ku.get(currentKifuId) || {}).name + '.sgf'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('SGF 已导出');
  });
  bind('btn-import-text', function () { $('modal').style.display = 'flex'; });
  bind('modal-close', function () { $('modal').style.display = 'none'; });
  bind('modal-import', function () {
    var text = $('sgf-text').value;
    if (!text.trim()) { toast('请先粘贴 SGF'); return; }
    try {
      var k = Ku.importSgf(text, '导入棋谱 ' + new Date().toLocaleDateString('zh-CN'));
      renderKifuList(); loadKifu(k.id); $('modal').style.display = 'none'; $('sgf-text').value = '';
      toast('导入成功');
    } catch (e) { toast('导入失败：' + e.message); }
  });
  bind('btn-seed', function () {
    var n = Ku.seedExamples(); renderKifuList();
    toast(n ? ('已载入 ' + n + ' 个示例棋谱') : '示例棋谱已在列表中');
  });
  bind('btn-loss-win', function () { setLossMode('win'); });
  bind('btn-loss-score', function () {
    var hasScore = lossData.some(function (d) { return d.scoreLoss != null; });
    if (!hasScore) toast('当前引擎未返回目数（scoreLead），暂按胜率损失显示', 2600);
    setLossMode('score');
  });
  bind('btn-eagle-run', function () { review(false); });

  // ---------- 弈客直播 ----------
  function startYike(input) {
    var sec = parseInt($('yike-sec').value, 10) || 5;
    liveSyncedOnce = false;
    Yike.start(input, sec, function (r) {
      var game = SGF.parse(r.sgf);
      if (!game.moves || !game.moves.length) { yikeStatus('房间 ' + r.id + ' 尚无着法'); return; }
      var names = [game.black, game.white].filter(Boolean).join(' vs ');
      applyLiveGame(game, '房间 ' + r.id + (names ? ' · ' + names : ''));
      yikeStatus('已同步房间 ' + r.id + ' · ' + game.moves.length + ' 手 · ' + new Date().toLocaleTimeString('zh-CN'));
    }, function (msg, isErr) {
      yikeStatus(msg);
      if (isErr) toast(msg, 2500);
    }).then(function (info) {
      $('btn-yike').disabled = true;
      $('btn-yike-stop').style.display = '';
      toast('已开始同步弈客房间 ' + info.id);
    }).catch(function (e) {
      yikeStatus('启动失败：' + e.message);
      toast('启动失败：' + e.message, 4500);
    });
  }
  function renderYikeItems(items, autoHintToast) {
    var box = $('yike-list');
    if (!box) return;
    box.style.display = '';
    if (!items || !items.length) {
      box.innerHTML = '<div class="tip" style="padding:8px">暂无直播对局，可直接输入房间号用上方「开始同步」</div>';
      return;
    }
    items.sort(function (a, b) { return (b.status === 2 ? 1 : 0) - (a.status === 2 ? 1 : 0); });
    box.innerHTML = '';
    items.slice(0, 20).forEach(function (it) {
      var row = document.createElement('div');
      row.className = 'yike-item';
      var main = document.createElement('div'); main.className = 'yk-main';
      var nm = document.createElement('div'); nm.className = 'yk-name'; nm.textContent = it.name || ('房间 ' + it.id);
      var sub = document.createElement('div'); sub.className = 'yk-sub';
      sub.textContent = (it.black || '?') + ' vs ' + (it.white || '?') + ' · ' + (it.hands || 0) + ' 手 · 房间 ' + it.id;
      main.appendChild(nm); main.appendChild(sub);
      var tag = document.createElement('span');
      tag.className = 'yk-tag' + (it.status === 2 ? ' on' : '');
      tag.textContent = it.status === 2 ? '直播中' : '已结束';
      row.appendChild(main); row.appendChild(tag);
      row.onclick = function () { $('yike-url').value = it.id; startYike(it.id); };
      box.appendChild(row);
    });
    if (autoHintToast) toast('点下面「直播中」的一项即可开始同步', 2800);
  }
  function loadYikeList(autoHintToast) {
    var box = $('yike-list');
    if (!box) return;
    box.style.display = '';
    box.innerHTML = '<div class="tip" style="padding:8px">正在获取弈客直播列表…</div>';
    if (!window.Yike || !Yike.fetchList) { box.innerHTML = '<div class="tip" style="padding:8px">当前版本不支持直播列表</div>'; return; }
    Yike.fetchList().then(function (items) {
      renderYikeItems(items, autoHintToast);
    }).catch(function (e) {
      box.innerHTML = '<div class="tip" style="padding:8px">获取直播列表失败：' + escapeHtml((e && e.message) || e) + '。可改用房间号（示例 186592）直接同步。</div>';
    });
  }
  bind('btn-yike-list', function () { loadYikeList(false); });
  bind('btn-yike', function () {
    var input = $('yike-url').value.trim();
    if (!input) {
      toast('没填房间号：已帮你列出正在直播的对局，点一项即可', 3200);
      loadYikeList(true);
      var box = $('yike-list');
      if (box && box.scrollIntoView) { try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }
      return;
    }
    startYike(input);
  });
  bind('yike-demo', function () {
    $('yike-url').value = '186592';
    startYike('186592');
  });
  bind('btn-yike-stop', function () {
    Yike.stop();
    $('btn-yike').disabled = false;
    $('btn-yike-stop').style.display = 'none';
    yikeStatus('已停止弈客直播同步');
    toast('已停止弈客直播同步');
  });

  function clearHeatMarks(from_panel) {
    // 只清除棋盘上的问题手标记（热力圈）：鹰眼逐手数据、柱状图、胜率曲线、失误排行全部保留，方便继续点柱研究。
    // 之后再跑一遍鹰眼（或载入新棋谱）会重新把标记显示出来。
    if (!badMoves.length || heatHidden) {
      if (from_panel) toast(badMoves.length ? '棋盘上的问题手圈已清除' : '棋盘上当前没有问题手圈（跑完鹰眼 / 热力图后才会出现）', 1800);
      return;
    }
    heatHidden = true;
    Viz.clearHeat($('heat-layer')); $('heat-legend').style.display = 'none';
    toast('已清除棋盘上的问题手标记（鹰眼柱状图保留）', 2000);
  }
  bind('btn-clearheat', function () { clearHeatMarks(false); });
  bind('btn-clearheat2', function () { clearHeatMarks(true); });

  // ---------- 野狐抓谱 ----------
  bind('btn-fox', function () {
    var nick = $('fox-nick').value.trim();
    if (!nick) { toast('请填写野狐昵称'); return; }
    var box = $('fox-result');
    box.innerHTML = '<div class="kifu-sub">正在查询「' + nick + '」…</div>';
    Fox.fetchGames(nick, 20).then(function (data) {
      if (!data.games.length) { box.innerHTML = '<div class="kifu-sub">「' + data.username + '」最近没有公开对局</div>'; return; }
      box.innerHTML = '<div class="kifu-sub">找到 ' + data.games.length + ' 局（' + data.username + '），点导入：</div>';
      data.games.forEach(function (g) {
        var row = document.createElement('div'); row.className = 'fox-item';
        row.innerHTML = '<span class="fox-meta">' + escapeHtml(String(g.date).slice(5, 16)) + ' · ' + escapeHtml(g.black) +
          ' vs ' + escapeHtml(g.white) + ' · ' + escapeHtml(g.result) + ' · ' + g.moves + '手</span>';
        var btn = document.createElement('button'); btn.className = 'btn'; btn.textContent = '导入';
        btn.onclick = function () {
          btn.disabled = true; btn.textContent = '…';
          Fox.fetchSgf(g.chessid).then(function (sgf) {
            var name = '野狐·' + g.black + 'vs' + g.white + '·' + String(g.date).slice(5, 16);
            var k = Ku.importSgf(sgf, name);
            renderKifuList(); loadKifu(k.id);
            toast('已导入：' + name); switchTab('play');
          }).catch(function (e) { btn.disabled = false; btn.textContent = '导入'; toast('取棋谱失败：' + e.message, 4000); });
        };
        row.appendChild(btn); box.appendChild(row);
      });
    }).catch(function (e) {
      box.innerHTML = ''; toast('抓谱失败：' + e.message, 5000);
    });
  });

  // ---------- 棋盘同步（拍照识别）----------
  function applyScanResult(res) {
    if (!res || !res.points || !res.points.length) { toast('未识别到棋子，请重拍或手动落子'); return; }
    var nb = 0, nw = 0;
    res.points.forEach(function (p) { if (p.color === 1) nb++; else if (p.color === 2) nw++; });
    var diff = Math.abs(nb - nw);
    var handicap = diff > 1 && nb > nw && isHandicapLayout(res.points, res.size || size);
    var msg = '识别到 ' + res.points.length + ' 枚棋子（黑 ' + nb + ' / 白 ' + nw + '）。';
    if (diff > 1 && handicap) msg += '\n\n让子棋布局：黑比白多 ' + diff + ' 枚（在星位上），正常。';
    else if (diff > 1) msg += '\n\n⚠ 黑白数量差 ' + diff + ' 枚——正常对局最多差 1 枚，这个结果一定有误！建议取消、核对修正或重拍。';
    msg += '\n\n确认将按此结果开新局并落子。';
    if (!confirm(msg)) return;
    var sz = res.size || size;
    newGame(sz, sz === 19 ? 7.5 : 6.5);
    var failed = 0;
    res.points.forEach(function (p) {
      if (p.x < 0 || p.y < 0 || p.x >= sz || p.y >= sz) { failed++; return; }
      var r = engine.play(p.x, p.y, p.color);
      if (!r.ok) failed++;
    });
    refreshUI(); saveCurrent();
    toast('已落子 ' + (res.points.length - failed) + ' 枚' + (failed ? '，跳过 ' + failed + ' 处冲突' : '') +
      (res.mock ? '（示例数据）' : '，请逐子核对'));
    switchTab('play');
  }
  // ---------- 棋盘同步（斜拍透视校正）----------
  var scanCorners = [], scanResult = null, scanBaseImg = null;
  var CORNER_LABELS = ['左上角', '右上角', '右下角', '左下角'];
  function updateScanGuide() {
    var s1 = $('scan-step1'); if (s1) s1.style.display = '';
    var n = scanCorners.length;
    $('scan-title').textContent = n < 4
      ? '棋盘四角标定 · 第 ' + (n + 1) + '/4 步：点' + CORNER_LABELS[n]
      : '四角已就绪 · 点「校正并识别」';
    $('scan-rectify').disabled = n < 4;
    var box = $('scan-marks'); box.innerHTML = '';
    scanCorners.forEach(function (p, i) {
      var dot = document.createElement('div');
      dot.className = 'scan-dot';
      dot.style.left = p.dx + 'px'; dot.style.top = p.dy + 'px';
      dot.textContent = String(i + 1);
      box.appendChild(dot);
    });
  }

  // ---------- 裁剪棋盘 + 上传识谱服务（同智子 Kifu Snap 做法） ----------
  var crop = { x0: 0.06, y0: 0.06, x1: 0.94, y1: 0.94 };
  var cropPtrs = {}, cropMode = null, cropPinch = null, cropPending = null, cropTimer = null;
  var CROP_API = 'https://www.crazy-sensei.com/?location=upload_image_ajax';
  function cropLayout() {
    var r = $('crop-rect'); if (!r) return;
    r.style.left = (crop.x0 * 100) + '%';
    r.style.top = (crop.y0 * 100) + '%';
    r.style.width = ((crop.x1 - crop.x0) * 100) + '%';
    r.style.height = ((crop.y1 - crop.y0) * 100) + '%';
  }
  function cropFrac(e) {
    var rb = $('crop-canvas').getBoundingClientRect();
    if (!rb.width || !rb.height) return { x: 0.5, y: 0.5 };
    return { x: (e.clientX - rb.left) / rb.width, y: (e.clientY - rb.top) / rb.height };
  }
  function cropOnDown(e) {
    cropPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(cropPtrs);
    if (ids.length === 2) {
      var a = cropPtrs[ids[0]], b = cropPtrs[ids[1]];
      cropPinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        rect: { x0: crop.x0, y0: crop.y0, x1: crop.x1, y1: crop.y1 } };
      cropMode = 'pinch';
      return;
    }
    var tg = e.target;
    if (tg && tg.classList && tg.classList.contains('crop-handle')) cropMode = tg.getAttribute('data-h');
    else if (tg && tg.id === 'crop-rect') cropMode = 'move';
    else { cropMode = null; return; }
    cropPinch = { start: cropFrac(e),
      rect: { x0: crop.x0, y0: crop.y0, x1: crop.x1, y1: crop.y1 } };
    try { tg.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  }
  function cropOnMove(e) {
    if (!cropPtrs[e.pointerId] || !cropMode || !cropPinch) return;
    cropPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (cropMode === 'pinch') {
      var ids = Object.keys(cropPtrs); if (ids.length < 2) return;
      var a = cropPtrs[ids[0]], b = cropPtrs[ids[1]];
      var d = Math.hypot(a.x - b.x, a.y - b.y); if (!d || !cropPinch.d) return;
      var s = d / cropPinch.d, r0 = cropPinch.rect;
      var cx = (r0.x0 + r0.x1) / 2, cy = (r0.y0 + r0.y1) / 2;
      var hw = Math.min(0.5, (r0.x1 - r0.x0) / 2 * s), hh = Math.min(0.5, (r0.y1 - r0.y0) / 2 * s);
      var nx0 = Math.max(0, cx - hw), nx1 = Math.min(1, cx + hw);
      var ny0 = Math.max(0, cy - hh), ny1 = Math.min(1, cy + hh);
      if (nx1 - nx0 >= 0.12 && ny1 - ny0 >= 0.12) {
        crop = { x0: nx0, y0: ny0, x1: nx1, y1: ny1 };
        cropLayout();
      }
      return;
    }
    var f = cropFrac(e), st = cropPinch.start, r = cropPinch.rect, MS = 0.12;
    var fx = Math.min(1, Math.max(0, f.x)), fy = Math.min(1, Math.max(0, f.y));
    if (cropMode === 'move') {
      var dx = fx - st.x, dy = fy - st.y, w = r.x1 - r.x0, h = r.y1 - r.y0;
      var mx0 = Math.min(1 - w, Math.max(0, r.x0 + dx)), my0 = Math.min(1 - h, Math.max(0, r.y0 + dy));
      crop = { x0: mx0, y0: my0, x1: mx0 + w, y1: my0 + h };
    } else if (cropMode === 'tl') {
      crop = { x0: Math.min(fx, r.x1 - MS), y0: Math.min(fy, r.y1 - MS), x1: r.x1, y1: r.y1 };
    } else if (cropMode === 'tr') {
      crop = { x0: r.x0, y0: Math.min(fy, r.y1 - MS), x1: Math.max(fx, r.x0 + MS), y1: r.y1 };
    } else if (cropMode === 'bl') {
      crop = { x0: Math.min(fx, r.x1 - MS), y0: r.y0, x1: r.x1, y1: Math.max(fy, r.y0 + MS) };
    } else if (cropMode === 'br') {
      crop = { x0: r.x0, y0: r.y0, x1: Math.max(fx, r.x0 + MS), y1: Math.max(fy, r.y0 + MS) };
    }
    cropLayout();
  }
  function cropOnUp(e) {
    delete cropPtrs[e.pointerId];
    if (!Object.keys(cropPtrs).length) { cropMode = null; cropPinch = null; }
  }
  (function bindCropStage() {
    var st = $('crop-stage'); if (!st) return;
    st.addEventListener('pointerdown', cropOnDown);
    st.addEventListener('pointermove', cropOnMove);
    st.addEventListener('pointerup', cropOnUp);
    st.addEventListener('pointercancel', cropOnUp);
  })();

  function cropData() {
    var cv = $('crop-canvas');
    var sx = Math.round(crop.x0 * cv.width), sy = Math.round(crop.y0 * cv.height);
    var sw = Math.max(1, Math.round((crop.x1 - crop.x0) * cv.width));
    var sh = Math.max(1, Math.round((crop.y1 - crop.y0) * cv.height));
    var MAX = 512, sc = Math.min(1, MAX / Math.max(sw, sh));
    var w = Math.max(1, Math.round(sw * sc)), h = Math.max(1, Math.round(sh * sc));
    var out = document.createElement('canvas'); out.width = w; out.height = h;
    out.getContext('2d').drawImage(cv, sx, sy, sw, sh, 0, 0, w, h);
    return { canvas: out, b64: out.toDataURL('image/jpeg', 0.8).split(',')[1] || '' };
  }
  // 服务端棋盘串：'#'=黑，'O'=白，'.'=空（共 size*size 个字符）
  function parseCsPosition(pos, n) {
    var str = String(pos || '').replace(/\s+/g, '');
    if (str.length !== n * n) return null;
    var pts = [];
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i), color = 0;
      if (ch === '#' || ch === 'X' || ch === 'B') color = 1;
      else if (ch === 'O' || ch === 'W' || ch === 'o') color = 2;
      if (!color) continue;
      pts.push({ x: i % n, y: Math.floor(i / n), color: color, conf: 1 });
    }
    return pts;
  }
  function cropFail(msg) {
    var btn = $('crop-upload'); if (btn) btn.disabled = false;
    $('crop-status').textContent = '识别失败：' + msg + '。可重试，或点「手动四角识别」用本地算法。';
  }
  function finishCropRecognize(d) {
    var n = parseInt(d.size, 10) || 19;
    var pts = parseCsPosition(d.position, n);
    if (!pts) { cropFail('服务端返回的棋盘数据无法解析'); return; }
    var out = cropPending;
    // 把裁剪图同步到 scan-canvas，便于「重选四角」走本地四角流程
    var scv = $('scan-canvas'); scv.width = out.width; scv.height = out.height;
    scv.getContext('2d').drawImage(out, 0, 0);
    var pad = Math.min(out.width, out.height) * 0.04;
    var grid = { mx: pad, my: pad, cx: (out.width - pad * 2) / (n - 1), cy: (out.height - pad * 2) / (n - 1) };
    var rc = $('rect-canvas');
    rc.width = out.width; rc.height = out.height;
    scanResult = { size: n, points: pts, bg: '-', source: 'server', grid: grid,
      rect: { w: out.width, h: out.height } };
    scanBaseImg = null;
    drawRectOverlay(); updateScanCount();
    // 优先用服务端返回的重建棋盘图做底图（网格精确、便于逐点核对）
    var src = d.image ? ('data:image/png;base64,' + d.image) : out.toDataURL('image/jpeg', 0.85);
    var base = new Image();
    base.onload = function () {
      try {
        var w = base.naturalWidth, h = base.naturalHeight;
        if (w && h) {
          rc.width = w; rc.height = h;
          var tc = document.createElement('canvas'); tc.width = w; tc.height = h;
          tc.getContext('2d').drawImage(base, 0, 0);
          var r = BoardScan.sample(tc, n);
          if (r && r.grid && r.grid.cx > 0) {
            // 服务端图是规整棋盘，自动对齐的网格可直接用来叠圈
            grid = { mx: r.grid.mx, my: r.grid.my, cx: r.grid.cx, cy: r.grid.cy };
            scanResult.grid = grid; scanResult.rect = { w: w, h: h };
          }
        }
      } catch (e) {}
      scanBaseImg = base; drawRectOverlay(); updateScanCount();
    };
    base.src = src;
    var gn = document.querySelector('.grid-nudge'); if (gn) gn.style.display = 'none';
    var s1 = $('scan-step1'); if (s1) s1.style.display = 'none';
    $('scan-title').textContent = '识谱结果 · 核对后落子';
    $('scan-result').style.display = '';
    $('crop-modal').style.display = 'none';
    $('scan-modal').style.display = 'flex';
    updateScanCount();
    toast('识谱服务：识别到 ' + pts.length + ' 枚棋子，请核对', 2200);
  }
  function onCropUploaded(txt) {
    if (cropTimer) { clearTimeout(cropTimer); cropTimer = null; }
    var btn = $('crop-upload'); if (btn) btn.disabled = false;
    var d = null;
    try { d = JSON.parse(txt); } catch (e) {
      cropFail('返回内容无法解析（' + String(txt || '').slice(0, 80) + '）'); return;
    }
    if (d && d.__error) { cropFail('上传失败（' + d.__error + '）'); return; }
    if (d && d.ERROR) { cropFail(String(d.ERROR)); return; }
    if (!d || !d.position) { cropFail('服务端未返回棋盘'); return; }
    try { finishCropRecognize(d); } catch (e) { cropFail('处理结果出错：' + e.message); }
  }

  bind('btn-scan', function () { $('file-scan').click(); });        // 选择图片（文件/相机）
  bind('btn-scan-album', function () { $('file-album').click(); }); // 从相册/文件选图
  function onScanFileChange() {
    var f = this.files && this.files[0]; if (!f) return;
    var input = this, url = URL.createObjectURL(f), img = new Image();
    img.onload = function () {
      try {
        var p = BoardScan.prepare(img);
        var cv = $('crop-canvas');
        cv.width = p.w; cv.height = p.h;
        cv.getContext('2d').drawImage(img, 0, 0, p.w, p.h);
        crop = { x0: 0.06, y0: 0.06, x1: 0.94, y1: 0.94 };
        cropLayout();
        $('crop-status').textContent = '';
        $('crop-upload').disabled = false;
        $('crop-modal').style.display = 'flex';
      } catch (e) { toast('图片处理失败：' + e.message, 4000); }
      finally { URL.revokeObjectURL(url); input.value = ''; }
    };
    img.onerror = function () { toast('图片读取失败'); URL.revokeObjectURL(url); input.value = ''; };
    img.src = url;
  }
  $('file-scan').addEventListener('change', onScanFileChange);
  $('file-album').addEventListener('change', onScanFileChange);

  $('scan-canvas').addEventListener('click', function (e) {
    if (scanCorners.length >= 4 || $('scan-result').style.display !== 'none') return;
    var rb = this.getBoundingClientRect(); if (!rb.width || !rb.height) return;
    var dx = e.clientX - rb.left, dy = e.clientY - rb.top;
    scanCorners.push({
      x: Math.round(dx * this.width / rb.width),
      y: Math.round(dy * this.height / rb.height),
      dx: dx, dy: dy
    });
    updateScanGuide();
  });

  bind('scan-reset', function () {
    scanCorners = []; $('scan-result').style.display = 'none';
    var gn0 = document.querySelector('.grid-nudge'); if (gn0) gn0.style.display = '';
    updateScanGuide();
  });
  bind('crop-close', function () { $('crop-modal').style.display = 'none'; });
  bind('crop-cancel', function () { $('crop-modal').style.display = 'none'; });
  bind('crop-reselect', function () { $('crop-modal').style.display = 'none'; $('file-album').click(); });
  bind('crop-manual', function () {
    var cv = $('scan-canvas'), src = $('crop-canvas');
    cv.width = src.width; cv.height = src.height;
    cv.getContext('2d').drawImage(src, 0, 0);
    scanCorners = []; scanResult = null; scanBaseImg = null;
    $('scan-result').style.display = 'none';
    var gn = document.querySelector('.grid-nudge'); if (gn) gn.style.display = '';
    updateScanGuide();
    $('crop-modal').style.display = 'none';
    $('scan-modal').style.display = 'flex';
  });
  bind('crop-upload', function () {
    $('crop-upload').disabled = true;
    $('crop-status').textContent = '正在上传识别…（请保持网络畅通）';
    var cd = cropData();
    cropPending = cd.canvas;
    var body = 'resized_image=' + encodeURIComponent(cd.b64);
    window.__wzCropCb = onCropUploaded;
    if (cropTimer) clearTimeout(cropTimer);
    cropTimer = setTimeout(function () {
      cropTimer = null;
      var btn = $('crop-upload'); if (btn) btn.disabled = false;
      $('crop-status').textContent = '识别超时（45 秒），请重试或点「手动四角识别」。';
    }, 45000);
    try {
      if (window.WzHttp && typeof window.WzHttp.post === 'function') {
        window.WzHttp.post(CROP_API, body, '__wzCropCb');
      } else {
        fetch(CROP_API, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
          .then(function (r) { return r.text(); })
          .then(function (t) { window.__wzCropCb(t); })
          .catch(function (e) { if (cropTimer) { clearTimeout(cropTimer); cropTimer = null; } cropFail((e && e.message) || String(e)); });
      }
    } catch (e) {
      if (cropTimer) { clearTimeout(cropTimer); cropTimer = null; }
      cropFail((e && e.message) || String(e));
    }
  });
  bind('scan-close', function () { $('scan-modal').style.display = 'none'; });
  bind('scan-back', function () {
    $('scan-result').style.display = 'none';
    var gn = document.querySelector('.grid-nudge'); if (gn) gn.style.display = '';
    updateScanGuide();
  });

  bind('scan-rectify', function () {
    try {
      scanResult = BoardScan.rectify(scanCorners, size);
      var rc = $('rect-canvas');
      rc.width = scanResult.rect.w; rc.height = scanResult.rect.h;
      var base = new Image();
      base.onload = function () { scanBaseImg = base; drawRectOverlay(); };
      base.src = scanResult.rect.dataUrl;
      updateScanCount();
      var gn2 = document.querySelector('.grid-nudge'); if (gn2) gn2.style.display = '';
      var s1 = $('scan-step1'); if (s1) s1.style.display = 'none';
      $('scan-title').textContent = '识别结果 · 核对后落子';
      $('scan-result').style.display = '';
    } catch (e) { toast('校正失败：' + e.message, 4000); }
  });

  function handicapStars(n) {
    if (n === 19) return [[3,3],[15,3],[3,15],[15,15],[3,9],[15,9],[9,3],[9,15],[9,9]];
    if (n === 13) return [[3,3],[9,3],[3,9],[9,9],[6,6],[3,6],[6,3],[9,6],[6,9]];
    return [[2,2],[6,2],[2,6],[6,6],[4,4],[2,4],[4,2],[6,4],[4,6]];
  }
  // 让子棋：黑比白多 2~9 枚，且黑子落在常见让子点（星位）上的数量足以覆盖多出的枚数
  function isHandicapLayout(pts, nSize) {
    var nb = 0, nw = 0;
    (pts || []).forEach(function (p) { if (p.color === 1) nb++; else if (p.color === 2) nw++; });
    var diff = nb - nw;
    if (diff < 2 || diff > 9) return false;
    var stars = handicapStars(nSize || 19), inStar = 0;
    (pts || []).forEach(function (p) {
      if (p.color !== 1) return;
      for (var i = 0; i < stars.length; i++) if (stars[i][0] === p.x && stars[i][1] === p.y) { inStar++; break; }
    });
    return inStar >= diff;
  }
  function scanCounts() {
    var nb = 0, nw = 0;
    (scanResult.points || []).forEach(function (p) { if (p.color === 1) nb++; else if (p.color === 2) nw++; });
    return { nb: nb, nw: nw };
  }
  function updateScanCount() {
    if (!scanResult) return;
    var c = scanCounts(), diff = Math.abs(c.nb - c.nw);
    var handicap = diff > 1 && c.nb > c.nw && isHandicapLayout(scanResult.points, scanResult.size);
    var el = $('scan-count');
    var txt;
    if (scanResult.source === 'server') {
      txt = '识谱服务识别到 ' + scanResult.points.length + ' 枚棋子：黑 ' + c.nb + ' / 白 ' + c.nw +
        '。点预览图交叉点可修正（空→黑→白→空）。';
    } else {
      var lowN = scanResult.points.filter(function (p) { return p.conf != null && p.conf < 0.45; }).length;
      txt = '识别到 ' + scanResult.points.length + ' 枚棋子：黑 ' + c.nb + ' / 白 ' + c.nw +
        '（背景亮度 ' + scanResult.bg + '）。红/蓝圈＝黑/白子，黄圈＝把握不大请重点核对' +
        (lowN ? '（黄圈 ' + lowN + ' 处）' : '') + '；点预览图交叉点可修正，网格没对齐可用下面按钮微调。';
    }
    if (diff > 1) {
      if (handicap) txt += ' （黑比白多 ' + diff + ' 枚，位于星位，按让子棋布局，正常）';
      else txt += ' ⚠ 黑白数量差 ' + diff + ' 枚（正常对局最多差 1 枚），识别一定有误，请逐子核对或重拍！';
    }
    el.textContent = txt;
    el.className = 'tip' + (diff > 1 && !handicap ? ' scan-bad' : '');
  }
  // 用当前网格重新采样（网格微调后调用）
  function resampleScan() {
    if (!scanResult || !scanBaseImg || !scanResult.grid) return;
    var cv = document.createElement('canvas');
    cv.width = scanResult.rect.w; cv.height = scanResult.rect.h;
    cv.getContext('2d').drawImage(scanBaseImg, 0, 0);
    var g = scanResult.grid;
    var r = BoardScan.sample(cv, size, { mx: g.mx, my: g.my, cx: g.cx, cy: g.cy });
    scanResult.points = r.points; scanResult.grid = r.grid; scanResult.bg = r.bg;
    drawRectOverlay();
    updateScanCount();
  }
  function nudgeGrid(dx, dy, scale) {
    if (!scanResult || !scanResult.grid) return;
    var g = scanResult.grid;
    if (scale && scale !== 1) {
      var cx0 = g.mx + 9 * g.cx, cy0 = g.my + 9 * g.cy;
      g.cx *= scale; g.cy *= scale;
      g.mx = cx0 - 9 * g.cx; g.my = cy0 - 9 * g.cy;
    }
    g.mx += (dx || 0) * g.cx * 0.25;
    g.my += (dy || 0) * g.cy * 0.25;
    resampleScan();
  }
  bind('grid-left', function () { nudgeGrid(-1, 0, 1); });
  bind('grid-right', function () { nudgeGrid(1, 0, 1); });
  bind('grid-up', function () { nudgeGrid(0, -1, 1); });
  bind('grid-down', function () { nudgeGrid(0, 1, 1); });
  bind('grid-bigger', function () { nudgeGrid(0, 0, 1.02); });
  bind('grid-smaller', function () { nudgeGrid(0, 0, 1 / 1.02); });

  function drawRectOverlay() {
    if (!scanResult || !scanBaseImg) return;
    var rc = $('rect-canvas'), ctx = rc.getContext('2d');
    ctx.clearRect(0, 0, rc.width, rc.height);
    ctx.drawImage(scanBaseImg, 0, 0, rc.width, rc.height);
    var g = scanResult.grid;
    var gx0 = g.mx != null ? g.mx : g.margin, gy0 = g.my != null ? g.my : g.margin;
    var gcx = g.cx != null ? g.cx : g.cell, gcy = g.cy != null ? g.cy : g.cell;
    var rr = Math.min(gcx, gcy) * 0.42;
    scanResult.points.forEach(function (p) {
      ctx.beginPath();
      ctx.arc(gx0 + p.x * gcx, gy0 + p.y * gcy, rr, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      var lowConf = p.conf != null && p.conf < 0.45;
      ctx.strokeStyle = lowConf ? '#f5a623' : (p.color === 1 ? '#e53935' : '#00acc1');
      ctx.stroke();
    });
  }

  $('rect-canvas').addEventListener('click', function (e) {
    if (!scanResult || !scanResult.grid) return;
    var rb = this.getBoundingClientRect(); if (!rb.width || !rb.height) return;
    var u = (e.clientX - rb.left) * this.width / rb.width;
    var v = (e.clientY - rb.top) * this.height / rb.height;
    var g = scanResult.grid;
    var gx0 = g.mx != null ? g.mx : g.margin, gy0 = g.my != null ? g.my : g.margin;
    var gcx = g.cx != null ? g.cx : g.cell, gcy = g.cy != null ? g.cy : g.cell;
    var i = Math.round((u - gx0) / gcx), j = Math.round((v - gy0) / gcy);
    var nSize = scanResult.size || size;
    if (i < 0 || j < 0 || i >= nSize || j >= nSize) return;
    var idx = -1;
    for (var k = 0; k < scanResult.points.length; k++) {
      if (scanResult.points[k].x === i && scanResult.points[k].y === j) { idx = k; break; }
    }
    if (idx < 0) scanResult.points.push({ x: i, y: j, color: 1, conf: 1 });
    else if (scanResult.points[idx].color === 1) scanResult.points[idx].color = 2;
    else scanResult.points.splice(idx, 1);
    drawRectOverlay();
    updateScanCount();
  });

  bind('scan-apply', function () {
    $('scan-modal').style.display = 'none';
    applyScanResult(scanResult);
  });

  bind('btn-scan-demo', function () {
    applyScanResult(BoardScan.demo(Math.min(size, 9)));
  });

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  // 云设置
  function updateLocalStatusBox(ls) {
    var el = $('local-status'); if (!el) return;
    var map = { stopped: '未启动', starting: '正在加载…', ready: '已就绪', error: '异常', missing: '缺少引擎文件' };
    el.textContent = (map[ls.status] || ls.status) + (ls.detail ? ' · ' + ls.detail : '');
    el.className = 'cloud-status ' + (ls.status === 'ready' ? 'ok' : (ls.status === 'error' || ls.status === 'missing' ? 'bad' : ''));
  }
  function refreshCloud() {
    var btn = $('btn-cloud'), st = $('cloud-status');
    if (Zhizi.isMock()) { btn.textContent = '模拟模式'; btn.className = 'cloud-btn mock'; st.textContent = '模拟模式（无需账号）'; }
    else if (Zhizi.getProvider() === 'local') {
      var ls = (window.LocalEngine && window.LocalEngine.getStatus()) || { status: 'stopped', detail: '' };
      var texts = { stopped: '本地引擎', starting: '本地加载中…', ready: '本地引擎就绪', error: '本地引擎异常', missing: '本地引擎缺失' };
      btn.textContent = texts[ls.status] || '本地引擎';
      btn.className = 'cloud-btn' + (ls.status === 'ready' ? ' on' : (ls.status === 'error' || ls.status === 'missing' ? ' err' : ''));
      if (st) st.textContent = '本地引擎：' + (ls.detail || '未启动');
      updateLocalStatusBox(ls);
    }
    else if (Zhizi.getProvider() === 'custom') {
      var ok = Zhizi.isCustomWsValid();
      btn.textContent = ok ? '自建算力' : 'WSS 未设'; btn.className = ok ? 'cloud-btn on' : 'cloud-btn';
      st.textContent = ok ? ('自建算力：' + Zhizi.getCustomWs()) : '请填写有效的 wss:// 地址';
    }
    else if (Zhizi.isLoggedIn()) { btn.textContent = '已连接智子'; btn.className = 'cloud-btn on'; st.textContent = '智子云已登录' + (Zhizi.getRemember() ? '（记住）' : '（本次会话）'); }
    else { btn.textContent = '未连接'; btn.className = 'cloud-btn'; st.textContent = '未登录（点下方登录；或开模拟模式）'; }
  }
  bind('btn-cloud', function () { switchTab('settings'); });
  bind('btn-login', function () {
    var id = $('cloud-id').value.trim(), pwd = $('cloud-pwd').value;
    if (!id || !pwd) { toast('请填写账号和密码'); return; }
    toast('登录中…');
    Zhizi.loginPassword(id, pwd).then(function () { refreshCloud(); toast('登录成功'); })
      .catch(function (e) { toast('登录失败：' + e.message, 4000); });
  });
  bind('btn-sendcode', function () {
    var id = $('cloud-id').value.trim(); if (!id) { toast('请填写手机号/邮箱'); return; }
    Zhizi.sendCode(id).then(function () { toast('验证码已发送'); }).catch(function (e) { toast('发送失败：' + e.message); });
  });
  bind('btn-fastlogin', function () {
    var id = $('cloud-id').value.trim(), code = $('cloud-code').value.trim();
    if (!id || !code) { toast('请填写账号和验证码'); return; }
    Zhizi.loginCode(id, code).then(function () { refreshCloud(); toast('登录成功'); })
      .catch(function (e) { toast('登录失败：' + e.message, 4000); });
  });
  bind('btn-mock', function () {
    Zhizi.setMock(!Zhizi.isMock());
    $('btn-mock').textContent = Zhizi.isMock() ? '关闭模拟' : '模拟模式';
    refreshCloud(); toast(Zhizi.isMock() ? '模拟模式已开启' : '模拟模式已关闭');
  });
  bind('btn-logout', function () {
    Zhizi.logout();
    // 退出登录保留账号密码（下次可一键重登），仅清 token；想彻底清除需关掉自动登录并清字段
    refreshCloud(); toast('已退出（账号密码仍保留）');
  });
  if ($('chk-autologin')) {
    $('chk-autologin').addEventListener('change', function () {
      Zhizi.setAutoLogin(this.checked);
      toast(this.checked ? '账号密码将常驻并启动自动登录' : '已关闭自动登录');
    });
  }
  // 账号/密码输入框改动即保存到本机（即便不点登录，下次打开也在）
  ['cloud-id', 'cloud-pwd'].forEach(function (id) {
    var el = $(id); if (!el) return;
    el.addEventListener('change', function () {
      Zhizi.saveAccount($('cloud-id').value.trim(), $('cloud-pwd').value);
    });
  });
  bind('btn-saveargs', function () { Zhizi.setArgs($('inp-args').value.trim()); toast('参数已保存（手动覆盖组合）'); });
  bind('btn-diag', function () {
    if (Zhizi.getProvider() === 'local' && window.LocalEngine) {
      var b = $('btn-local-diag'); if (b) { b.click(); return; }
    }
    var d = Zhizi.diagnose();
    var lines = [
      '连接就绪：' + (d.ready ? '是' : '否'),
      '已登录：' + (d.token ? '是' : '否'),
      '算力来源：' + (d.provider === 'custom' ? '自建 WSS' : '智子云'),
      '当前参数：' + d.args,
      '最近错误：' + (d.lastError || '无')
    ];
    if (d.stderr) lines.push('引擎 stderr：' + d.stderr.slice(-300));
    if (d.lines && d.lines.length) lines.push('GTP 输出（末 ' + d.lines.length + ' 行）：\n' + d.lines.join('\n'));
    else lines.push('GTP 输出：空（若如此仍超时，多为引擎未启动/余额不足）');
    $('diag-out').textContent = lines.join('\n');
    $('diag-box').style.display = 'block';
  });
  bind('diag-close', function () { $('diag-box').style.display = 'none'; });
  function syncArgs() { $('inp-args').value = Zhizi.getArgs(); }
  $('sel-gpu').addEventListener('change', function () {
    Zhizi.setGpu(this.value); syncArgs();
    toast('算力档位已切换为 ' + this.value + '，下次分析生效');
  });
  $('sel-model').addEventListener('change', function () {
    Zhizi.setModel(this.value); syncArgs();
    toast('模型已切换为 ' + this.value + '，下次分析生效');
  });
  $('sel-backend').addEventListener('change', function () {
    Zhizi.setBackend(this.value); syncArgs();
    toast('引擎后端已切换为 ' + this.value + '，下次分析生效');
  });
  $('chk-remember').addEventListener('change', function () {
    Zhizi.setRemember(this.checked);
    toast(this.checked ? '已开启记住登录' : '已关闭记住登录（下次需重新登录）');
  });
  function applyProviderBoxes(v) {
    var custom = v === 'custom', local = v === 'local';
    $('custom-ws-box').style.display = custom ? '' : 'none';
    $('zhizi-login-box').style.display = (custom || local) ? 'none' : '';
    $('zhizi-plan-box').style.display = (custom || local) ? 'none' : '';
    if ($('local-engine-box')) $('local-engine-box').style.display = local ? '' : 'none';
    if ($('llm-box')) $('llm-box').style.display = '';
  }
  // 算力来源切换：设置页下拉与棋谱页的「算力」下拉共用同一入口，两边保持同步
  function switchProvider(v) {
    if (['local', 'zhizi', 'custom'].indexOf(v) < 0) return;
    Zhizi.setProvider(v);
    if ($('sel-provider')) $('sel-provider').value = v;
    if ($('sel-kifu-provider')) $('sel-kifu-provider').value = v;
    applyProviderBoxes(v);
    if (v === 'local' && window.LocalEngine) {
      toast('正在启动本地引擎…', 3000);
      window.LocalEngine.ensureStarted().then(refreshCloud);
    }
    refreshCloud();
    toast(v === 'local' ? '已切到本地 KataGo 引擎（离线可用）' : (v === 'custom' ? '已切到自建算力（KataGo WSS）' : '已切到智子云'));
  }
  $('sel-provider').addEventListener('change', function () { switchProvider(this.value); });
  if ($('sel-kifu-provider')) $('sel-kifu-provider').addEventListener('change', function () { switchProvider(this.value); });
  if ($('btn-local-start')) bind('btn-local-start', function () {
    if (!window.LocalEngine) { toast('仅桌面版支持本地引擎'); return; }
    toast('正在启动本地引擎（首次启动需要优化 GPU 内核，可能数分钟）…', 5000);
    window.LocalEngine.restart().then(function (st) {
      refreshCloud();
      toast(st.status === 'ready' ? '本地引擎已就绪' : ('本地引擎：' + (st.detail || st.status)), 4000);
    });
  });
  if ($('btn-local-diag')) bind('btn-local-diag', function () {
    if (!window.LocalEngine) return;
    window.LocalEngine.diagnose().then(function (d) {
      var lines = [
        '状态：' + d.status + '（' + (d.detail || '') + '）',
        '引擎：' + d.engine,
        '权重：' + d.model + (d.modelExists === false ? '（文件缺失）' : ''),
        '可执行文件：' + d.exe + (d.exeExists === false ? '（缺失）' : ''),
        '数据目录：' + d.userData,
        '引擎缓存：' + d.homeDir
      ];
      if (d.logTail && d.logTail.length) lines.push('引擎日志（末尾 ' + d.logTail.length + ' 行）：\n' + d.logTail.join('\n'));
      else lines.push('引擎日志：暂无输出');
      $('diag-out').textContent = lines.join('\n');
      $('diag-box').style.display = 'block';
    });
  });
  $('inp-customws').addEventListener('change', function () {
    Zhizi.setCustomWs(this.value);
    toast(Zhizi.isCustomWsValid() ? 'WSS 地址已保存' : 'WSS 地址格式可能不对');
  });

  // ---------- 启动 ----------
  function init() {
    autoHint = true;
    try { autoHint = localStorage.getItem(AUTO_HINT_KEY) !== '0'; } catch (e) {}
    updateAutoHintBtn();
    updateSelfUI();
    showLast5 = false;
    try { showLast5 = localStorage.getItem(LAST5_KEY) === '1'; } catch (e) {}
    updateLast5Btn();
    reviewAlways = false;
    try { reviewAlways = localStorage.getItem('wz_review_always') === '1'; } catch (e) {}
    if ($('chk-review-always')) {
      $('chk-review-always').checked = reviewAlways;
      $('chk-review-always').addEventListener('change', function () { setReviewAlways(this.checked); });
    }
    if ($('sel-tsu-mode')) {
      var tm = null; try { tm = localStorage.getItem(TSUMEGO_MODE_KEY); } catch (e) {}
      $('sel-tsu-mode').value = (tm === 'always' || tm === '500' || tm === '1000' || tm === '200') ? tm : '500';
    }
    tsumegoFillSelect();
    tsumegoLibLoad();
    tsumegoFillLibSelect();
    $('inp-args').value = Zhizi.getArgs();
    $('sel-gpu').value = Zhizi.getGpu();
    $('sel-model').value = Zhizi.getModel();
    $('sel-backend').value = Zhizi.getBackend();
    $('chk-remember').checked = Zhizi.getRemember();
    if ($('chk-autologin')) $('chk-autologin').checked = Zhizi.getAutoLogin();
    if ($('cloud-id')) $('cloud-id').value = Zhizi.getAccountId();
    if ($('cloud-pwd')) $('cloud-pwd').value = Zhizi.getAccountPwd();
    $('sel-provider').value = Zhizi.getProvider();
    if ($('sel-kifu-provider')) $('sel-kifu-provider').value = Zhizi.getProvider();
    $('inp-customws').value = Zhizi.getCustomWs();
    applyProviderBoxes(Zhizi.getProvider());
    $('btn-mock').textContent = Zhizi.isMock() ? '关闭模拟' : '模拟模式';
    if (window.LocalEngine) {
      window.LocalEngine.onStatus(refreshCloud);
      window.LocalEngine.refreshStatus().then(function () {
        refreshCloud();
        if (Zhizi.getProvider() === 'local' && !Zhizi.isMock()) {
          window.LocalEngine.ensureStarted().then(refreshCloud);
        }
      });
    }
    refreshCloud();
    // 启动自动登录：账号密码常驻且未登录时，静默重新登录
    if (Zhizi.getAutoLogin() && !Zhizi.isLoggedIn() && Zhizi.getAccountId() && Zhizi.getAccountPwd()) {
      toast('正在自动登录…', 4000);
      Zhizi.autoLogin().then(function (ok) {
        refreshCloud();
        toast(ok ? '已自动登录智子云' : '自动登录失败，请到设置页检查账号密码');
      });
    }
    renderKifuList();
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    newGame(19, 7.5);
    updateNav();
    updateTrialUI();
  }
  init();

  // 供自动化测试与 AI 老师 / 画像模块使用
  window.__App = {
    engine: function () { return engine; },
    tsumegoState: function () { return tsumego; },
    loadTsumego: loadTsumego, toggleTsumegoTrial: toggleTsumegoTrial, tsumegoRestart: tsumegoRestart,
    tsumegoLoadSgfText: tsumegoLoadSgfText, tsumegoJudge: tsumegoJudge,
    toggleTsumegoCalc: toggleTsumegoCalc, tsumegoStrength: tsumegoStrength,
    setReviewAlways: setReviewAlways, reviewState: function () { return { reviewAlways: reviewAlways, deepOn: deepOn, busy: busy }; },
    setAutoHint: setAutoHint, setShowLast5: setShowLast5,
    uiState: function () { return { autoHint: autoHint, showLast5: showLast5, players: { black: kifuPlayers.black, white: kifuPlayers.white }, hints: showHints.length }; },
    tsumegoLibImportEntries: tsumegoLibImportEntries, tsumegoLibState: function () { return tsumegoLib.slice(); },
    // 打谱 / 对弈试下（当前显示局面复制到临时棋盘，不改原局）
    trialState: function () {
      if (!trial) return null;
      return {
        aiOn: trial.aiOn, baseMoveCount: trial.baseMoveCount, totalMoves: engine.moves.length,
        plies: Math.max(0, engine.moves.length - trial.baseMoveCount), currentColor: engine.currentColor,
        viewIdx: viewIdx, savedViewIdx: trial.saved.viewIdx, hintText: trial.hintText, note: trial.note
      };
    },
    startKifuTrial: startKifuTrial, exitKifuTrial: exitKifuTrial, toggleTrialAi: toggleTrialAi,
    trialHint: trialHint, trialUndo: trialUndo, trialRestart: trialRestart, trialPass: trialPass,
    trialPlay: function (x, y) { trialTap({ x: x, y: y }); },
    // 自己复盘（没有 SGF 棋谱时自己在棋盘落子形成棋谱）
    selfEnter: selfStudyEnter, selfExit: selfStudyExit,
    selfPlay: function (x, y) { selfTap({ x: x, y: y }); },
    selfUndo: function () { $('btn-undo').click(); },
    selfPass: function () { $('btn-pass').click(); },
    selfState: function () { return { active: selfStudy, moves: allMoves.length, viewIdx: viewIdx, toMove: engine.currentColor, size: size, busy: busy }; },
    hoverState: function () {
      return { hover: hoverXY, pv: pvMoves.slice(), selectedCand: selectedCand, hints: showHints.slice(0, 5).map(function (h) { return { x: h.x, y: h.y, pv: (h.pv || []).slice(0, 4) }; }) };
    },
    newGame: newGame, aiMove: aiMove, hint: hint, review: review,
    loadKifu: loadKifu, saveCurrent: saveCurrent,
    switchTab: switchTab,
    gotoMove: gotoMove,
    getVisits: getVisits,
    providerLabel: providerLabel,
    // 当前显示局面（实时或复盘某一手）的完整上下文
    getContext: function () {
      var vb = viewBoard();
      var realMoves = (vb.moves || []).filter(function (m) { return !m.pass && m.x >= 0 && m.y >= 0; })
        .map(function (m) { return { x: m.x, y: m.y, color: m.color }; });
      var setupMoves = (gameSetup || []).filter(function (s) { return s.x >= 0; })
        .map(function (s) { return { x: s.x, y: s.y, color: s.color }; });
      var moves = setupMoves.concat(realMoves);
      var lastMove = viewIdx < 0
        ? (engine.moves.length ? engine.moves[engine.moves.length - 1] : null)
        : (viewIdx > 0 ? allMoves[viewIdx - 1] : null);
      var last = lastMove && lastMove.x >= 0
        ? { x: lastMove.x, y: lastMove.y, color: lastMove.color, coord: LETTERS[lastMove.x] + (size - lastMove.y) }
        : null;
      return {
        size: size, komi: komi, rules: 'Chinese',
        selfStudy: selfStudy,
        live: viewIdx < 0, viewIdx: viewIdx, totalMoves: allMoves.length,
        moveNumber: viewIdx < 0 ? engine.moves.length : viewIdx,
        moves: moves,
        sideToMove: vb.currentColor,
        lastMove: last,
        lastAnalysis: lastAnalysis,
        badMoves: badMoves.slice(),
        lastReview: lastReview,
        provider: Zhizi.getProvider(),
        mock: Zhizi.isMock()
      };
    },
    // 分析任意手序（老师讲解时用来评估上一手）
    analyzeMoves: function (moves, color, maxVisits, waitMs) {
      return Zhizi.analyze({ size: size, komi: komi, rules: 'Chinese', moves: moves, color: color,
        level: 6, maxVisits: maxVisits || 300, waitMs: waitMs || 60000 });
    },
    // 分析当前显示局面并刷新候选（讲当前手 / 讲局面用）
    analyzeCurrentForTeacher: function (maxVisits) {
      var c = ctxForPosition();
      c.maxVisits = maxVisits || 300;
      c.waitMs = 60000;
      return Zhizi.analyze(c).then(function (res) {
        if (res && res.ok && res.candidates && res.candidates.length) {
          lastAnalysis = res;
          showHints = res.candidates;
          draw();
          Viz.candidates($('cand-list'), res, size, pickCandidate, selectedCand);
        }
        return res;
      });
    }
  };
})();
