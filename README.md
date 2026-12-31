# 围棋助手 · Windows 版 v2.1.0（Electron）

以 [`cjohnchen/weiqi`](https://github.com/cjohnchen/weiqi) v1.8 的 H5 前端为界面蓝本，集成 **本地 KataGo**、**智子云 / 自建算力** 与 **GoAgent 风格 AI 老师 / 知识库 / 学生画像** 的 Windows 桌面版。

## 功能

| 模块 | 说明 |
| --- | --- |
| 对弈 / AI 应手 / 提示 | 9/13/19 路，贴目可调；「AI 应手」「提示」按每手访问数分析；候选点带中文序号，点候选看 PV 变化 |
| 棋谱与复盘 | 导入 SGF / 粘贴 SGF / 导出 / 本地棋谱库 / 内置示例；翻手自动提示改为按钮开关（「自动提示：开/关」，关掉即不自动分析并清掉提示点）；「最近5手手数」按钮开关（在棋子上标出最近 5 手实际手数）；SGF 带 PB/PW 时棋盘上方与棋谱列表显示「黑 谁 · 白 谁」；热力图 60v 快速复盘（胜率曲线 + 问题手热图/列表）；全局研究 1000v；持续研究（不限时间/访问） |
| 体验（2.0.22） | 顶部标题栏压扁到约 29px（原约 48px）；「热力图 / 全局研究」的「停止复盘」立刻生效（修复引擎未启动时任务被丢弃导致永不停止）；分析输出 / 试下分析 / 死活题分析统一用内置思源宋体（Noto Serif SC） |
| 自己复盘（2.0.25） | 没有 SGF 棋谱时点顶部标题栏「自己复盘」，直接在棋盘上落子形成棋谱（黑/白交替；悔棋/停一手/滚轮翻手）；翻手分析、自动提示与候选圈/悬停变化图、热力图 60v、全局研究 1000v、持续研究、试下（与 AI 试下/看提示）、保存/导出 SGF 等全部等同棋谱库里的 SGF；退出或切换到棋谱/新局/死活题时自动存档 |
| 体验（2.0.24） | 死活题候选圈受顶部「自动提示」开关控制：关着时试下不自动出提示、开始计算只在右侧显示文字分析，棋盘不画候选圈；计算中关掉会立即停算清圈 |
| 体验（2.0.23） | 试下（打谱试下 / 死活题试下）中在棋盘上把鼠标滚轮往回滚（向上）＝悔棋一步，可连续撤；向下滚不操作 |
| 体验（2.0.27） | 滚轮不再依赖正负号：鼠标在棋盘上半区滚动＝往回（复盘上一手 / 试下悔棋），下半区＝往前（复盘下一手）；任何非零滚动立即生效（修 2.0.26 残留问题）；双击左缘＝退一手、右缘＝进一手 |
| 超级鹰眼（2.1.0） | 棋谱页「分析」区常驻「超级鹰眼 · 失误柱状图」：只画失误手（胜率掉 ≥10 点 或 目数掉 ≥3 目），每张图最多 10 根柱，黄/橙/红＝轻/中/重，蓝点＝当前手；可切「胜率损失 / 目数损失」；点柱回到该手之前并让 AI 分析正确着法；重跑保留旧图至新结果算完；棋盘「清除」只清圈、保留柱图与排行 |
| 弈客直播（2.1.0） | 棋谱页「弈客直播」：粘贴直播间链接或房间号（示例 186592）按间隔轮询同步 SGF（有新手才刷新、不入棋谱库）；「显示正在直播的对局」列出直播中房间点选即看；列表与房间请求走主进程（带签名头） |
| 图片识别（2.1.0） | 选图 → 裁剪框（拖四角/移动/缩放）上传识谱服务（crazy-sensei，经主进程 POST 代理）识别并可逐点修正；或「手动四角识别」本地透视拉正 + 自动对齐网格 + 「←→↑↓＋－」网格微调重采样；黄圈标低把握点；让子棋布局豁免、黑白差 >1 红字警告 |
| 上一手 / 下一手（2.1.0） | 最后一手＝白衬+红环（开「最近5手手数」时红环放大圈住手数）；「△ 真实下一手」与 AI 前二选重合画金色三角，其余画实战棋子+内部金色三角 |
| 试下（打谱 / 对弈） | 顶部「试下」按钮把当前显示局面复制到临时棋盘试下（不改原棋谱/对局，退出原样还原）：控制面板在右侧顶部（试下时显示）——我下可选自动/黑/白，可开关「AI 应手」与 AI 对弈，可「看提示」显示候选圈并悬停预览变化，支持悔棋（按钮或滚轮往回滚）/停一手/重来；「真实下一手」「自动提示」「试下」均在顶部标题栏；棋盘最大宽度 720（窗口默认 1420×960），棋子半径 0.482 格（黑子 2.0.21 按参考图重调） |
| 野狐抓谱 | 通过主进程 HTTP 代理抓野狐公开对局（最多 20 局/次，可导 SGF） |
| 棋盘同步 | 选图 → 裁剪/四角透视校正 → 采样识别（或上传识谱服务）→ 逐点微调 → 落子 |
| 算力来源 | 本地 KataGo（默认，离线） / 智子云 / 自建 WSS / 模拟模式 |
| 本地引擎 | KataGo v1.18.2 OpenCL + 官方 Transformer 10B（b10c512）；`analysis` JSON 协议，持久进程、串行排队、流式输出与 `terminate` 取消；胜率按目差校准 |
| AI 老师 | 「老师」页签：讲当前手（先评估上一手损失）、讲当前局面、自由提问、生成训练计划；引擎事实 + 知识卡 + 画像 + OpenAI 兼容 LLM 流式回复；默认配置 DeepSeek 最新 Flash（`deepseek-flash` @ `https://api.deepseek.com`，关闭思考模式），填 API Key 后自动常驻；未配置 Key 用离线模板 |
| 死活题 | 「死活题」页签：移植 LizGoban Tsumego frame 模板（自动在题目外围补攻防外框并配平填子，模板子半透明）；内置直三/曲三/丁四 × 黑先杀/白先活 6 题（按着手类型分组），支持导入/粘贴摆子型 SGF，并可「添加文件夹」批量导入 .sgf 建立本机题库（可搜索、按 黑先杀/白先活 分组，localStorage 持久化）；题库下拉选中即自动打开或点「打开所选题目」；模板外框棋子约 10% 不透明度（几乎不可见但真实存在）；「着手」下拉切 黑先杀/白先活（及 白先杀/黑先活）；鼠标悬停棋盘提示圈直接预览该点预计变化；任何局面都可自己下黑或白（「我下」自动/黑/白）；「算力」可选 到 500/200/1000 访停（试下 AI 应手与局面评估都算到该访问数自动停下）或 一直算（落子后自动按新局面不限访问接着算，手动停止）；「试下」随时开关不重置局面，开着时 AI 替另一方应手；计算实时显示访问数/胜率/PV/死活判定；悔棋/重来；棋谱复盘「翻手一直算」：翻手自动持续计算，不限访问，停止研究暂停、再翻手恢复 |
| 知识库 | GoAgent（MIT）158 条教学文档/卡片本地检索（定式、手筋、棋形、死活、官子、棋谚、战略等） |
| 学生画像 | 复盘后自动统计（恶手/失误/小问题、阶段弱点、近期问题手）；水平/段位/目标；驱动训练计划 |

## 开发

```bash
npm install                       # 需要 Electron 镜像（.npmrc 已配 npmmirror）；离线可用 tools/electron-cache
npm start                         # electron . （开发数据在 dev-user-data/）
node_modules/electron/dist/electron.exe . --smoke --no-sandbox   # 端到端冒烟（分析/复盘/画像/讲解/模拟 LLM）
node_modules/electron/dist/electron.exe . --shot --no-sandbox    # 各页签截图到 tools/shots/
node tools/package.js             # 打包到 dist/WeiqiAssistant-win32-x64/
```

说明：
- 开发 shell 中若设置了 `ELECTRON_RUN_AS_NODE=1`，启动 Electron 前需 `env -u ELECTRON_RUN_AS_NODE`。
- 主进程默认关闭硬件加速（界面为 2D Canvas/DOM，避免部分 Windows 显卡驱动下 GPU 进程崩溃）。

## 目录

```
main.js / preload.js        Electron 主进程（KataGo 进程管理、IPC、野狐代理、LLM 流式转发、冒烟/截图）
lib/llm-request.js          LLM 请求构造（默认 DeepSeek 最新 Flash：deepseek-flash @ https://api.deepseek.com，自动 thinking.disabled）
renderer/                   界面与逻辑（来自 weiqi v1.8，新增 local-engine/knowledge/profile/teacher）
  js/local-engine.js        本地引擎适配（与 Zhizi.analyze/stream 同形）
  js/knowledge.js           知识库加载与检索
  js/profile.js             画像与复盘统计
  js/teacher.js             AI 老师（上下文/提示词/离线模板/LLM 调用）与界面绑定
  knowledge/                GoAgent 知识卡（MIT）
resources/katago/           katago.exe + OpenCL.dll + analysis.cfg + licenses
resources/weights/          b10c512h8nbt3tflrs-fson-silu-rsnh.bin.gz（官方 Transformer 10B）
resources/katago-home-seed/ 预置 OpenCL 调优缓存（GTX 1070，同型显卡秒开；其他显卡自动忽略）
tools/                      打包脚本、图标、electron 缓存、截图与探针
```

## 许可与来源

- 界面与业务逻辑基于 `cjohnchen/weiqi` v1.8（原仓库未声明许可证，版权归原作者）。
- 知识卡取自 `wimi321/GoAgent`（MIT），见 `renderer/knowledge/GoAgent-LICENSE-MIT.txt`。
- KataGo v1.18.2 OpenCL 来自 lizzieyzy-next 发布包（GPL-3.0，见 `resources/katago/licenses/`）。
- 权重为 KataGo 官方 Transformer 10B Balanced（`b10c512h8nbt3tflrs-fson-silu-rsnh.bin.gz`）。
- 个人复盘与学习工具，与野狐、智子云、好学堂无隶属关系。
