# 列王征阵 · War Piece

一款运行在浏览器里的回合制策略战棋游戏：排兵布阵、地形与战争迷雾、阵型协同、15 张指令卡、AI 对手，以及基于 Node.js + WebSocket 的**服务端权威在线对战**与**断线续玩**。

![开始菜单与界面主题](docs/images/ui-preview/ui-01-start.png)

![战斗界面与排兵布阵](docs/images/ui-preview/ui-02-game.png)

> 截图来自仓库内 `docs/images/ui-preview/`，展示多套界面主题与紧凑模式的真实页面。

---

## 特性

### 玩法
- **经典战棋**：32×16 网格、多种地形（平原/森林/山地/河流/高地）、战争迷雾、行动点与金币经济、基地/营地/训练点。
- **丰富单位**：剑士、矛兵、战斧兵、盾兵、弓手、弩手、轻骑兵、骑士、骑士学徒、法师、床弩、投石手、象兵等，拥有护甲、朝向、技能与状态（灼烧/中毒/诅咒/眩晕…）。
- **阵型系统**：楔形阵、斜向阵、矢型阵、一字长蛇阵、六芒星阵及阵型注册/可视化标注器。
- **15 张指令卡**：护甲修复、战地医疗、快速行动、滚动联通、一鼓作气、日式道歉、光武附体、纵观全局、永夜诅咒、阳光普照、休养生息、破甲兵锋、扎小人、火攻、超凡觉醒。支持手牌、共享卡池、临时卡（`light_possession_temp`）、抽卡、弃牌与在线权威结算。
- **卡牌生命周期（正常逻辑）**：点击卡牌 → 需要目标时留在手牌中预览/选目标；**取消、右键、改选、失败都不删牌不扣 AP**；**成功使用后才从手牌消失并扣 AP**；同名牌按精确索引只移除一张；在线模式等权威快照确认后消失，不本地预删/返还。
- **多种对局模式**：热座对战、人机对战、在线对战、标准模式/排兵布阵模式、战役编辑器。

### 在线对战（服务端权威）
- `server/engine/` 在服务端运行规则与卡牌效果，客户端只发 `intent` 并应用按玩家视野裁剪的权威快照；对手手牌、雾内单位、临时卡不会泄露。
- **断线续玩**：每次成功意图后生成完整权威状态的 AES-256-GCM + gzip 密封检查点，按账号保存于本机 `localStorage`；双方回到在线大厅点「上局续玩 → 继续上局」即可配对恢复；支持服务器重启后仅凭本机密封包恢复；正常对局结束自动清档。
- **P2 初始镜头**：在线玩家 2 开局/回合镜头自动对准己方右半场大营，P1 保持左半场。

### UI / 体验
- 多套主题（羊皮纸、鎏金、像素、经典、极简玻璃等）、紧凑模式、移动端/小屏适配。
- **非阻塞 UI**：消息、同步状态、胜利提示、控制说明（F1/Esc/×）、训练、存档、账号、开始页选择均改为角落/右侧可关闭浮层；不遮挡棋盘中心、不阻塞地图操作。
- 原生 `alert/confirm` 由角落通知卡/确认卡接管；开始页导入地图后的模式选择使用角落选择卡。
- 本机账号存档（IndexedDB，降级 localStorage），按账号隔离、导出/导入与删除。

---

## 快速开始

环境要求：**Node.js 18+**（建议 20/22 LTS），Windows / macOS / Linux 均可。

```bash
npm install
npm start
# 打开 http://localhost:3000/
```

- 默认端口 `3000`，可用 `PORT=8080 npm start` 修改。
- 主菜单选择「热座对战 / 人机对战」可离线试玩；「在线对战」需要先注册/登录本机账号，然后一个账号建房、另一个账号加入（或开两个浏览器窗口）。
- Windows 也可以双击 `start_server.bat` 本地启动。
- 修改前端后刷新页面即可（静态资源由 `server.js` 直接提供，无需构建步骤）。

### 在线对战快速试玩

1. 打开 `/start.html` → 「在线对战」。
2. 账号 A 注册/登录 → 创建房间（可选地图与模式）→ 记下房间号。
3. 另一个浏览器窗口/隐身窗口注册账号 B → 加入该房间。
4. 双方准备/布阵完成后自动开局；掉线后双方回到在线大厅，左侧「上局续玩（断线存档）」会列出本机保存的对局，各自点「继续上局」。

---

## 测试

仓库包含 284 项 Node 自动化测试及多组真实 Edge 浏览器 E2E。Node 测试无需浏览器/无需外部服务（会自行启动临时服务器与临时数据目录）：

```bash
npm test                     # 全部 Node 测试：284 项
npm run test:cards           # 卡牌本机生命周期(10) + 权威(20) + 在线客户端(6)
npm run test:cards:ui        # 真实 Edge：本机卡牌(5) + 在线卡牌/镜头(10)
npm run test:resume          # 断线续玩本机库(5) + WS 协议含杀进程重启(5)
npm run test:resume:ui       # 真实双 Edge + 服务器重启续玩(6)
npm run test:centered:ui     # 非阻塞/不居中 UI 验证(2)
npm run test:ui:visible      # 可见浏览器全栈冒烟(21，需本机 Edge)
npm run test:online:visible  # 双 Edge 在线对战(5)
npm run test:experience:all  # 汇总运行体验相关套件
```

- 浏览器 E2E 默认查找 Windows 上的 Microsoft Edge；非 Windows 环境可修改各测试顶部的 `findEdge()` 路径或使用 Chromium 对应可执行文件。
- 测试使用独立临时 `ACCOUNTS_DIR` / `BUGS_DIR`，不会读写真实对局账号或服务器数据。
- 测试文件位于 `tests/`，覆盖：权威引擎、在线协议、防作弊、账号、BUG 板、存档/读档、卡牌、续玩、阵型与可见 UI 回归等。

---

## 目录结构

```
.
├── index.html / start.html / game.js   # 游戏页、开始页与主游戏逻辑
├── server.js                           # Express + WebSocket 服务端入口
├── server/                             # 账号、权威引擎、房间运行时、续玩密封包、规则沙箱
│   ├── engine/match.js                 # 服务端权威规则（移动、攻击、卡牌、快照裁剪）
│   ├── engine/resume_ticket.js         # AES-256-GCM+gzip 续玩检查点
│   └── accounts.js                     # 账号注册/登录/scrypt/令牌
├── cards/                              # 卡牌管理器与 15 张卡的效果类
├── managers/                           # 游戏/回合/战斗/移动/存档/联机/训练等管理器
├── units/                              # 各兵种与特殊武器管理器
├── ai/                                 # 本地 AI（部署/移动/阵型）
├── formations/                         # 阵型模型、规则与效果
├── ui/                                 # 渲染、鼠标/键盘、面板、通知、账号、地图窗口等
├── styles/                             # 主题、卡牌、控制说明、通知等样式
├── utils/                              # 卡牌/存档本地存储、事件总线等工具
├── images/                             # 棋子与界面图片资源
├── data/                               # 地图、单位、建筑、阵型与游戏配置（运行时数据被 git 忽略）
├── map_editor/ / campaign_editor/ / formation_editor/  # 地图、战役、阵型可视化编辑器
├── rts/ / minimal/ / sim/ / paraboloid_sim/             # RTS 实验版、最小规则版与模拟/可视化实验
├── tools/                              # 资源生成、UI 预览截图等开发工具
├── tests/                              # Node 与真实浏览器测试（284 项 + E2E）
└── docs/                               # 规则文档与界面截图
```

### 运行时数据（不提交）

服务端运行时会在 `data/` 下自动生成或维护：

| 路径 | 用途 | 是否提交 |
|---|---|---|
| `data/accounts.json` / `data/accounts-secret` | 账号库与令牌签名密钥 | ❌ 永远忽略 |
| `data/online-resume-secret` | 断线续玩密封包密钥（或使用 `ONLINE_RESUME_SECRET`） | ❌ 永远忽略 |
| `data/saves/`、`data/bugs/`、`data/formation-ranges/` | 运行期数据 | ❌ 内容忽略，仅保留 `.gitkeep` |
| `.out/`、`*.log`、`replays/` 生成文件、`node_modules/` | 本地产物 | ❌ 忽略 |

> 首次启动会自动创建所需目录/密钥。**不要把真实服务器的 `data/`、密钥、账号库、日志或私钥提交到仓库**；本仓库不包含任何生产服务器 SSH 密钥、密码、Cookie、部署脚本或真实账号数据。

---

## 配置项（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3000` | HTTP/WS 端口 |
| `ACCOUNTS_DIR` | `data/`（相对仓库） | 账号库与续玩密钥目录；测试会指向临时目录 |
| `ACCOUNT_SECRET` | 自动生成 `accounts-secret` | 账号令牌签名密钥；生产建议用环境变量或持久化文件 |
| `ONLINE_RESUME_SECRET` | 自动生成 `online-resume-secret` | 续玩检查点 AES-256-GCM 密钥；跨重启/迁移需保持一致 |
| `ONLINE_RESUME_TTL_MS` | `86400000`（24h） | 本机续玩记录有效期 |
| `RESUME_CLAIM_WAIT_MS` | `60000` | 双方点「继续上局」的配对等待时间 |
| `MAX_AUTHORITY_ROOMS` | `10` | 同时存活的权威在线房间上限 |
| `ACCOUNT_MAX_PER_IP` | `5`（loopback 不限） | 每 IP 最大账号数 |

生产部署时请自行通过 systemd/云平台环境变量或密钥管理注入上述密钥；**不要**把生产 `.env`、私钥或 `data/` 上传到 GitHub。

---

## 规则与设计文档

- [游戏规则集](docs/游戏规则集.md)
- [列王征阵概念版规则](docs/列王征阵概念版规则.md)
- [最简规则 10×10](docs/最简规则_10x10.md)
- [RTS 攻击范围与阵型](docs/RTS攻击范围与阵型.md)

> 本仓库为游戏公开源码快照：自动化部署脚本、服务器地址/SSH 权限、内部运维与测试报告、真实账号/存档/BUG 数据、生成式回放与本地实验产物均**未纳入版本库**。

---

## 技术栈

- 前端：原生 HTML5 / CSS3 / JavaScript（无构建步骤，ES Classes + 模块化管理器），WebSocket；
- 后端：Node.js、Express、`ws`；
- 存储：浏览器 IndexedDB/localStorage（本机账号存档、续玩密文）；服务端 JSON 账号库；
- 测试：Node 内置断言 + 无头 VM 测试沙箱（`tests/headless_smoke.js`）+ Chrome DevTools Protocol 驱动的真实 Edge E2E。

---

## 许可证

[MIT](LICENSE)
