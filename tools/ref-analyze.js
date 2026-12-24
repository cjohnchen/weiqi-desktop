/*
 * 参考图定量分析（Electron 运行）：石头中心/直径/径向颜色、棋盘颜色、网格线。
 * electron --no-sandbox tools/ref-analyze.js <img>
 */
'use strict';
const { app, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const LOG = path.join(__dirname, 'shots', '_ref.log');
const say = (s) => fs.appendFileSync(LOG, s + '\n');

function load(p) {
  const img = nativeImage.createFromPath(p);
  const size = img.getSize();
  const bmp = img.toBitmap();
  return { w: size.width, h: size.height, bmp };
}
const P = (im, x, y) => { const i = (y * im.w + x) * 4; return [im.bmp[i + 2], im.bmp[i + 1], im.bmp[i]]; };
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

app.whenReady().then(() => {
  try {
    const raw = process.argv.slice(1).filter(a => !a.startsWith('--') && !/ref-analyze\.js$/.test(a));
    const im = load(raw[0]);
    say('size ' + im.w + 'x' + im.h);

    // 颜色分类 + 连通域
    const cls = new Uint8Array(im.w * im.h); // 0 木 1 黑 2 白 3 其他
    for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) {
      const c = P(im, x, y), L = lum(c);
      let k = 3;
      if (c[0] > 120 && c[0] - c[2] > 80) k = 0;               // 木/网格线
      else if (L > 130 && c[0] - c[2] < 50) k = 2;              // 白子
      else if (L < 110 && c[0] - c[2] < 45) k = 1;              // 黑子（含蓝灰反光）
      cls[y * im.w + x] = k;
    }
    const blobs = { 1: [], 2: [] };
    const seen = new Uint8Array(im.w * im.h);
    for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) {
      const k = cls[y * im.w + x];
      if (k !== 1 && k !== 2) continue;
      const id = y * im.w + x;
      if (seen[id]) continue;
      const st = [[x, y]]; seen[id] = 1;
      let n = 0, sx = 0, sy = 0, minx = 1e9, maxx = -1, miny = 1e9, maxy = -1;
      while (st.length) {
        const [cx, cy] = st.pop(); n++; sx += cx; sy += cy;
        if (cx < minx) minx = cx; if (cx > maxx) maxx = cx;
        if (cy < miny) miny = cy; if (cy > maxy) maxy = cy;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= im.w || ny >= im.h) continue;
          const ni = ny * im.w + nx;
          if (seen[ni] || cls[ni] !== k) continue;
          seen[ni] = 1; st.push([nx, ny]);
        }
      }
      if (n > 2500) blobs[k].push({ n, cx: sx / n, cy: sy / n, w: maxx - minx + 1, h: maxy - miny + 1, minx, maxx, miny, maxy });
    }
    for (const k of [1, 2]) {
      say('--- blobs ' + (k === 1 ? 'black' : 'white') + ' ---');
      for (const b of blobs[k]) say(`c=(${b.cx.toFixed(1)},${b.cy.toFixed(1)}) w=${b.w} h=${b.h} area=${b.n} eqD=${(2 * Math.sqrt(b.n / Math.PI)).toFixed(1)}`);
    }

    // 每个 blob 的径向/方向颜色剖面
    function radial(b, tag) {
      const R = Math.sqrt(b.n / Math.PI);
      const dirs = { N: [0, -1], NE: [0.707, -0.707], E: [1, 0], SE: [0.707, 0.707], S: [0, 1], SW: [-0.707, 0.707], W: [-1, 0], NW: [-0.707, -0.707] };
      say(`-- radial ${tag} c=(${b.cx.toFixed(0)},${b.cy.toFixed(0)}) R=${R.toFixed(1)} --`);
      for (const frac of [0, 0.25, 0.5, 0.7, 0.82, 0.9, 0.96, 1.02]) {
        let line = 'r=' + frac.toFixed(2) + ': ';
        for (const dn of Object.keys(dirs)) {
          const [ux, uy] = dirs[dn];
          // 取该方向附近 3x3 平均
          let sr = 0, sg = 0, sb = 0, cnt = 0;
          for (let ox = -3; ox <= 3; ox++) for (let oy = -3; oy <= 3; oy++) {
            const x = Math.round(b.cx + ux * frac * R) + ox, y = Math.round(b.cy + uy * frac * R) + oy;
            if (x < 0 || y < 0 || x >= im.w || y >= im.h) continue;
            const c = P(im, x, y); sr += c[0]; sg += c[1]; sb += c[2]; cnt++;
          }
          line += `${dn}=(${(sr / cnt).toFixed(0)},${(sg / cnt).toFixed(0)},${(sb / cnt).toFixed(0)}) `;
        }
        say(line);
      }
    }
    if (blobs[1][0]) radial(blobs[1][0], 'B0');
    if (blobs[1][1]) radial(blobs[1][1], 'B1');
    if (blobs[2][0]) radial(blobs[2][0], 'W0');
    if (blobs[2][1]) radial(blobs[2][1], 'W1');

    // 棋盘木色：在未覆盖区域抽样（避开石子和网格线：只取 lum>95 且 r-b>60 的像素）
    const grid = {};
    let woodR = 0, woodG = 0, woodB = 0, woodN = 0;
    const cell = 60;
    for (let gy = 0; gy < im.h; gy += cell) for (let gx = 0; gx < im.w; gx += cell) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = gy; y < Math.min(im.h, gy + cell); y += 2) for (let x = gx; x < Math.min(im.w, gx + cell); x += 2) {
        if (cls[y * im.w + x] !== 0) continue;
        const c = P(im, x, y);
        if (lum(c) < 110) continue; // 排除网格线
        r += c[0]; g += c[1]; b += c[2]; n++;
      }
      if (n > 200) { grid[gx + ',' + gy] = [Math.round(r / n), Math.round(g / n), Math.round(b / n)]; woodR += r; woodG += g; woodB += b; woodN += n; }
    }
    say('wood all mean rgb(' + (woodR / woodN).toFixed(1) + ',' + (woodG / woodN).toFixed(1) + ',' + (woodB / woodN).toFixed(1) + ')');
    say('wood cells: ' + JSON.stringify(grid));

    // 网格线：在整幅图里找细长暗线（沿列平均亮度低谷）
    function colMean(x0, x1, y0, y1) {
      const out = [];
      for (let x = x0; x < x1; x++) {
        let s = 0, n = 0;
        for (let y = y0; y < y1; y++) { const c = P(im, x, y); if (cls[y * im.w + x] === 0) { s += lum(c); n++; } }
        out.push([x, n ? s / n : 0, n]);
      }
      return out;
    }
    const prof = colMean(380, im.w, 0, 200);
    const mins = [];
    for (let i = 2; i < prof.length - 2; i++) {
      const v = prof[i][1];
      if (v < prof[i - 1][1] && v <= prof[i + 1][1] && prof[i][2] > 30 && v < 100) mins.push(prof[i][0] + ':' + v.toFixed(0));
    }
    say('col dark mins (x 380-692, y 0-200): ' + mins.join(' '));
    app.exit(0);
  } catch (e) { say('ERR ' + (e && e.stack || e)); app.exit(1); }
});
