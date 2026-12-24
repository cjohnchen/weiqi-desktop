/*
 * 图像探针（Electron 运行，不依赖第三方库）
 * 用法：electron tools/img-probe.js info <img>
 *       electron tools/img-probe.js crop <img> <x> <y> <w> <h> <scale> <out.png>
 *       electron tools/img-probe.js stats <img> <x0,y0,x1,y1[;...]>
 */
'use strict';
const { app, nativeImage } = require('electron');
const fs = require('fs');

function load(p) {
  const img = nativeImage.createFromPath(p);
  if (img.isEmpty()) throw new Error('cannot load ' + p);
  const size = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  return { w: size.width, h: size.height, bmp };
}

function px(im, x, y) {
  const i = (y * im.w + x) * 4;
  return [im.bmp[i + 2], im.bmp[i + 1], im.bmp[i]];
}

function savePng(im, out) {
  const buf = Buffer.alloc(im.w * im.h * 4);
  // nativeImage.createFromBitmap expects BGRA
  for (let i = 0; i < im.w * im.h * 4; i += 4) {
    buf[i] = im.bmp[i]; buf[i + 1] = im.bmp[i + 1]; buf[i + 2] = im.bmp[i + 2]; buf[i + 3] = 255;
  }
  const ni = nativeImage.createFromBitmap(buf, { width: im.w, height: im.h });
  fs.writeFileSync(out, ni.toPNG());
}

const LOG = require('path').join(__dirname, 'shots', '_probe.log');
require('fs').appendFileSync(LOG, 'BOOT argv=' + JSON.stringify(process.argv) + '\n');
function say(s) { fs.appendFileSync(LOG, s + '\n'); }

app.whenReady().then(() => {
  const args = process.argv.slice(1).filter(a => !a.startsWith('--') && !/img-probe\.js$/.test(a));
  // 注意：electron 启动脚本时 argv[1] 是脚本路径；切片后按命令解析
  let cmd = args[0], file = args[1];
  if (cmd === 'info') {
    const im = load(file);
    say(JSON.stringify({ w: im.w, h: im.h }));
  } else if (cmd === 'crop') {
    const x = +args[2], y = +args[3], w = +args[4], h = +args[5], s = +args[6] || 1, out = args[7];
    const im = load(file);
    const cw = Math.round(w * s), ch = Math.round(h * s);
    const buf = Buffer.alloc(cw * ch * 4);
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
      const sx = Math.min(im.w - 1, Math.max(0, x + Math.floor(i / s)));
      const sy = Math.min(im.h - 1, Math.max(0, y + Math.floor(j / s)));
      const c = px(im, sx, sy);
      const k = (j * cw + i) * 4;
      buf[k] = c[2]; buf[k + 1] = c[1]; buf[k + 2] = c[0]; buf[k + 3] = 255;
    }
    savePng({ w: cw, h: ch, bmp: buf }, out);
    say('saved', out, cw, ch);
  } else if (cmd === 'stats') {
    const im = load(file);
    const boxes = args[2].split(';').map(s => s.split(',').map(Number));
    for (const [x0, y0, x1, y1] of boxes) {
      const n = (x1 - x0) * (y1 - y0);
      let sr = 0, sg = 0, sb = 0, s2 = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const c = px(im, x, y); sr += c[0]; sg += c[1]; sb += c[2];
      }
      const mr = sr / n, mg = sg / n, mb = sb / n;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const c = px(im, x, y); s2 += (c[0] - mr) ** 2 + (c[1] - mg) ** 2 + (c[2] - mb) ** 2;
      }
      const sd = Math.sqrt(s2 / n / 3);
      say(`[${x0},${y0},${x1},${y1}] mean=rgb(${mr.toFixed(1)},${mg.toFixed(1)},${mb.toFixed(1)}) sd=${sd.toFixed(1)}`);
    }
  } else if (cmd === 'lines') {
    // lines <img> <h:y|x:x> ...  按颜色类别打印一行/一列的连续段
    const im = load(file);
    const classify = (c) => {
      const L = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
      if (c[0] > 120 && c[0] - c[2] > 80) return L < 85 ? 'L' : 'W'; // 木/深线
      if (L > 130 && c[0] - c[2] < 50) return 'w';
      if (L < 110 && c[0] - c[2] < 45) return 'b';
      return '?';
    };
    for (const spec of args.slice(2)) {
      const [mode, pos] = spec.split(':');
      const p = +pos;
      let runs = [], cur = null;
      const len = mode === 'h' ? im.w : im.h;
      for (let i = 0; i < len; i++) {
        const c = mode === 'h' ? px(im, i, p) : px(im, p, i);
        const k = classify(c);
        if (!cur || cur.k !== k) { if (cur) runs.push(cur); cur = { k, a: i, b: i, c }; }
        else { cur.b = i; }
      }
      if (cur) runs.push(cur);
      say(mode + ':' + p + '  ' + runs.filter(r => r.b - r.a >= 1).map(r => `${r.k}[${r.a}-${r.b}]`).join(' '));
    }
  } else if (cmd === 'radial') {
    const im = load(file);
    const dirs = { N: [0, -1], NE: [0.707, -0.707], E: [1, 0], SE: [0.707, 0.707], S: [0, 1], SW: [-0.707, 0.707], W: [-1, 0], NW: [-0.707, -0.707] };
    for (const spec of args.slice(2)) {
      const [cx, cy, R] = spec.split(',').map(Number);
      say(`== radial c=(${cx},${cy}) R=${R} ==`);
      for (const frac of [0, 0.3, 0.5, 0.65, 0.75, 0.82, 0.88, 0.93, 0.97]) {
        let line = 'r=' + frac.toFixed(2) + ' ';
        for (const dn of Object.keys(dirs)) {
          const [ux, uy] = dirs[dn];
          let sr = 0, sg = 0, sb = 0, cnt = 0;
          for (let ox = -2; ox <= 2; ox++) for (let oy = -2; oy <= 2; oy++) {
            const x = Math.round(cx + ux * frac * R) + ox, y = Math.round(cy + uy * frac * R) + oy;
            if (x < 0 || y < 0 || x >= im.w || y >= im.h) continue;
            const c = px(im, x, y); sr += c[0]; sg += c[1]; sb += c[2]; cnt++;
          }
          line += `${dn}=(${(sr / cnt).toFixed(0)},${(sg / cnt).toFixed(0)},${(sb / cnt).toFixed(0)}) `;
        }
        say(line);
      }
    }
  } else if (cmd === 'profile') {
    // profile <img> h:y:x0:x1:n | v:x:y0:y1:n  每 n 像素采样打印 rgb
    const im = load(file);
    for (const spec of args.slice(2)) {
      const [mode, p0, a0, a1, st] = spec.split(':');
      const a = +a0, b = +a1, step = +st || 2;
      let out = mode + ' ' + p0 + ' [' + a + '..' + b + '] ';
      for (let i = a; i <= b; i += step) {
        const c = mode === 'h' ? px(im, i, +p0) : px(im, +p0, i);
        out += c[0] + ',' + c[1] + ',' + c[2] + ' | ';
      }
      say(out);
    }
  } else if (cmd === 'maxp') {
    // maxp <img> x0,y0,x1,y1  → 区域内最亮的若干像素（3x3 平滑）
    const im = load(file);
    const [x0, y0, x1, y1] = args[2].split(',').map(Number);
    const arr = [];
    for (let y = y0 + 1; y < y1 - 1; y++) for (let x = x0 + 1; x < x1 - 1; x++) {
      let L = 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const c = px(im, x + ox, y + oy); L += c[0] + c[1] + c[2]; }
      arr.push([L, x, y]);
    }
    arr.sort((a, b) => b[0] - a[0]);
    const out = [];
    for (const [L, x, y] of arr) {
      if (out.some(o => Math.abs(o[1] - x) < 8 && Math.abs(o[2] - y) < 8)) continue;
      const c = px(im, x, y);
      out.push([L, x, y]);
      say(`peak (${x},${y}) rgb(${c.join(',')}) L=${(L / 9 / 3).toFixed(0)}`);
      if (out.length >= 8) break;
    }
  } else if (cmd === 'col') {
    const im = load(file);
    const pts = args[2].split(';').map(s => s.split(',').map(Number));
    for (const [x, y] of pts) say(`(${x},${y}) rgb(${px(im, x, y).join(',')})`);
  }
  app.exit(0);
}).catch(e => { say('ERR ' + (e && e.stack || e)); app.exit(1); });
