/*
 * 打包 Windows 便携版：node tools/package.js
 * 需要先 npm install（electron 与 @electron/packager 在 devDependencies），Electron 压缩包放在 tools/electron-cache。
 */
'use strict';

const path = require('path');
const fs = require('fs');
const packager = require('@electron/packager');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ZIP_DIR = path.join(ROOT, 'tools', 'electron-cache');

async function main() {
  fs.mkdirSync(DIST, { recursive: true });
  const appPaths = await packager({
    dir: ROOT,
    name: 'WeiqiAssistant',
    platform: 'win32',
    arch: 'x64',
    out: DIST,
    overwrite: true,
    icon: path.join(ROOT, 'tools', 'icon.ico'),
    electronZipDir: ZIP_DIR,
    appVersion: '2.1.0',
    appCopyright: 'Weiqi Assistant Windows 2.0 - based on cjohnchen/weiqi (v1.31)',
    executableName: 'WeiqiAssistant',
    win32metadata: {
      ProductName: '围棋助手 Windows 版',
      FileDescription: '围棋助手 Windows 版（本地 KataGo + 智子云 + AI 老师）',
      CompanyName: 'cjohnchen',
      OriginalFilename: 'WeiqiAssistant.exe'
    },
    ignore: [
      /^\/dev-user-data($|\/)/,
      /^\/tools($|\/)/,
      /^\/dist($|\/)/,
      /^\/release($|\/)/,
      /^\/release($|\/)/,
      /^\/\.npmrc$/,
      /^\/README\.md$/,
      /^\/package-lock\.json$/,
      /^\/node_modules($|\/)/
    ]
  });
  for (const dir of appPaths) {
    // 便携标记：主进程看到它就把 user-data 放在 exe 旁边
    fs.writeFileSync(
      path.join(dir, '.weiqi-portable'),
      'Weiqi Assistant portable package. Keep this file so settings, kifu, logs and engine cache stay in .\\user-data next to the exe.\n'
    );
    const readme = path.join(ROOT, 'README-WINDOWS.txt');
    if (fs.existsSync(readme)) fs.copyFileSync(readme, path.join(dir, 'README-WINDOWS.txt'));
    console.log('packaged:', dir);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
