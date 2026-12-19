# 测试说明（tests/）

主游戏（`index.html` 体系）没有构建步骤，所有脚本都是全局类。这里的测试用 **Node 的 `vm` + 最小 DOM 桩** 把同一批脚本加载起来，
**不需要浏览器、不需要 Canvas、不需要渲染**，也不依赖网络或服务器。

```bash
npm test              # 冒烟 + 玩法 + BUG回归 + 权威引擎 + 联机协议 + 联机防作弊 + 阵型模型/示例 + BUG速记 + 存档 + 阵型注册表（约 60 秒，含起服）
npm run test:smoke    # 加载/构造/存档/数值/交互显示
npm run test:gameplay # 攻击消耗、治疗上限、阵型限次与对象攻击范围、回合重置、反击、移动扣点、噪声地形、床弩自动瞄准（18 项）
npm run test:regression        # bug汇报.txt 2/3/4/5 的回归（迷雾/AI回合归属/移动单位渲染/滑轨补丁）
npm run test:rts      # RTS 版引擎 352 项 + AI 96 项（独立沙箱，另有 tests/ 目录）
npm run test:formation     # 阵型标注器数据模型 12 项（纯 Node）
npm run test:formation:registry # 阵型注册表 17 项（纯 Node；Formation 两种攻击职能 + 攻击消耗持久化）
npm run test:formation:cross    # 主游戏 × RTS 阵型一致性 4 项（纯 Node，起 RTS 引擎）
npm run test:speed              # 后端速度回归 3 项（对局创建 / AI 常驻 worker；本机无 Python 时 AI 项跳过）
npm run test:formation:examples  # 引擎生成的示例文件校验 9 项（纯 Node）
npm run test:formation:ui  # 阵型标注器界面 + BUG 速记 57 项（默认 headless；HEADED=1 用可见 Edge）
npm run test:bug-notebook  # BUG 速记「附带对局快照」采集 10 项（无头 DOM 桩，含前五次操作/卡牌摘要）
npm run test:bugs          # BUG 速记服务端 API 11 项（起真实 server.js）
npm run test:save          # 存档/读档 7 项（模式/迷雾/阵型状态/布阵 UI/解码兼容）
npm run test:save:ui       # 存档/读档浏览器验证 13 项（默认 headless；HEADED=1 用可见 Edge）
npm run test:ui:visible    # 可见 Edge 全栈冒烟 13 项（主菜单/账号/布阵/护甲条/床弩/手机视口/AI/平原高度配色/H 开关/BUG 板）
npm run test:online:visible # 两个可见 Edge 在线对战 5 项（建房/布阵/准备/回合同步）
npm run test:engine   # 服务端权威引擎 36 项
npm run test:online   # 联机协议 21 项（真实 server.js + ws 客户端）
npm run test:anti-cheat # 联机防作弊 5 项（按视野过滤快照/事件、攻击校验、客户端 apply）
npm run test:account    # 账号系统 + 公共 BUG 板 API 12 项（注册/登录/无限账号/归档）
```

## 各文件的职责

| 文件 | 内容 | 依赖 |
| --- | --- | --- |
| `headless_smoke.js` | 按 `index.html` 的 `<script src>` 顺序加载全部 68 个脚本；断言 15 个核心类、`MANAGER_CONFIG` 的 48 个管理器可构造；`SaveCodec`/`SaveManager` 往返；单位数值表与 `data/units.json` 一致；指示器、空格攻击、伤害数字 | 只读源码 + 内存 |
| `headless_gameplay.js` | 用**真实管理器**驱动玩法：弩手/法师/治疗/床弩的攻击消耗与效果、长矛楔形每回合限一次、回合重置、反击、移动的 AP 扣点顺序 | `headless_smoke.js` 导出的沙箱与 game 桩 |
| `regression_bugs_test.js` | `bug汇报.txt` 的回归断言：布阵阶段不画迷雾 / 布阵结束恢复迷雾；`justEndedPreparationPhase` 已移除、`endPreparationPhase` 防重入；单格单位移动后 `occupiedCells` 同步（存档出口 / 读入 / 渲染三处）；AI 回合忽略滑轨点击、AI 执行前校验归属、桥接状态按指定 pid 收集 | `headless_smoke.js` 导出的沙箱 |
| `bug_notebook_test.js` | BUG 速记「附带对局快照」采集：无游戏→null、主游戏存档+对局信息、前五次操作/卡牌摘要/最近意图、操作流水 ring 与事件过滤、联机权威快照、存档失败容错、RTS 退化、`buildPayload` 带/不带快照 | `headless_smoke.js` 导出的沙箱 |
| `bug_api_test.js` | BUG 速记服务端契约（真 server.js）：POST 带/不带快照、列表只回 snapshotMeta、单条 GET 完整快照、超 5MB→413 不落盘、请求体超 8MB→JSON 413、非法结构→400、`data/bugs/` 静态 403 | 起真实 server.js |
| `save_load_test.js` | 存档/读档：对局模式类型与 AI 玩家往返、sessionStorage 写回、解码兼容（紧凑/展开/对象/坏数据）、读档迷雾恢复、布阵阶段 UI 恢复 | `headless_smoke.js` 导出的沙箱 |
| `formation_examples_test.js` | 校验 `tools/gen_formation_examples.js` 生成的示例：v2 文档合法、catalog 与条目对得上、单位格/攻击格/连线都在网格内 | 读示例 JSON + `formation_model.js` |
| `formation_model_test.js` | 阵型标注器数据模型 v3：网格 / 方向属性 / 阵眼 @ / 互斥 / v1·v2 迁移 / ASCII 三层 / 序列化 / 校验 / 连线 | 纯 Node（`formation_editor/formation_model.js`） |
| `formation_registry_test.js` | 阵型注册表（只读）：各阵型成员/方向/阵眼/攻击格/归属、成阵/解散/重组、刷新只读性、标准/布阵/人机/联机模式一致性 | `headless_smoke.js` 导出的沙箱 + 真管理器 |
| `formation_cross_engine_test.js` | 主游戏 × RTS 阵型逻辑一致性：同一棋盘两边识别 kind/成员/方向/阵眼/攻击格/归属逐字段相同 | 主游戏无头沙箱 + `rts/engine.js` |
| `speed_test.js` | 后端速度回归：规则沙箱创建 <1s、权威对局创建 <1.5s、AI 常驻 worker 预热后每步 <200ms | Node + 本机 Python（可选） |

`headless_smoke.js` 同时是这两个文件的公共库：导出 `boot()`（建沙箱并加载脚本）、`makeFakeGame/makeUnitGame/makeBattleGame`、`createChecker()`。
以脚本方式运行时才执行测试（`require.main === module`），被 `require` 时只导出工具。

## DOM 桩是怎么工作的

`createSandbox()` 提供一个极简的 `document`/`window`：

- `createElement` 返回带 `style`（含 `setProperty`）、`classList`、`dataset`、`children`、`appendChild/removeChild` 的对象
- `getElementById` 按 id 惰性创建并复用；`querySelector(All)` 默认返回 `null`/`[]`
- `requestAnimationFrame`、`setTimeout` 不实际排队（测试是同步的）
- `Image`、`WebSocket`、`fetch`、`XMLHttpRequest` 都是最小桩

因此 `renderPiece`、指示器、伤害数字这类"会碰 DOM"的代码仍能跑通并被断言（例如"一次命中只创建 1 个 `.damage-number`"），
但**不会有任何绘制**——Canvas 的 `getContext` 返回一个全 noop 的 Proxy。

## 哪些东西被桩掉了（以及为什么可以桩）

| 被桩掉 | 位置 | 理由 |
| --- | --- | --- |
| 抛射物飞行 | `fireArrow` / `fireArrowProjectile` | 纯表现；测试里直接同步回调 |
| 帧动画 / 爆炸 | `playAttackAnimation` / `playMageAttackAnimation` | 同上 |
| 确认框 | `sandbox.confirm` | 测试里按场景返回 `true/false` |
| 治疗/攻击弹道 | `playHealerAttackAnimation` 等 | 同上 |

**规则判定（伤害公式、行动点、金币、冷却、阵型限次、回合重置）不依赖这些桩**，这正是无头测试能覆盖的部分。

## 添加新用例

```js
// tests/headless_gameplay.js 末尾
check('新规则：xxx', () => {
    const game = makeGame();                        // 已带真实 AttackManager/BattleManager/MouseHandler
    const mgr = new (g('SomeManager'))(game);       // g() = 从沙箱取类
    const piece = place(game, unit('civilian', 1, 2, 2));
    // ... 驱动 mgr 的方法 ...
    if (不符合预期) throw new Error('说明差异');
    return '一行结果摘要';
});
```

写断言时优先用**可观测状态**（`game.wallet[1].ap`、`piece.health`、`mgr.getXxxState(piece)`、网格上的单位、伤害数字 DOM 子节点数量），
不要断言动画帧或颜色以外的样式细节。

## 需要浏览器的例外：`formation_editor_ui_test.js`

阵型标注器是纯前端页面，规则很薄（点格/拖框/连线都是 DOM 事件），所以它**不进 vm 沙箱，而是真开一个浏览器**：

- 起一份 `server.js`（随机端口）→ 打开 `http://127.0.0.1:<port>/formation_editor/index.html`，顺带验证服务端静态托管没被 `BLOCKED` 规则拦掉
- 用 **headless Edge + DevTools 协议（CDP）**，直接 `Runtime.evaluate` 往页面里发 `PointerEvent`/`KeyboardEvent`，读回 DOM 与「JSON 预览」面板
- **不依赖 playwright/puppeteer**（仓库里没有这两个包），只用 `ws`（本来就有的依赖）；找不到 Edge/Chrome 时脚本以退出码 2 明确报错
- 导出走「拦截 `URL.createObjectURL` 拿 Blob 文本」，不产生下载文件；默认把一张截图写到系统临时目录（`--shot <path>` 可指定）

同目录下 `formation_model_test.js` 是同一工具的数据模型测试（纯 Node，可进 `npm test`）。

## 需要浏览器的例外：`save_load_ui_test.js`

存档/读档的很多坑只在真浏览器里出现（主菜单页没有 `Unit` 类、sessionStorage 跳转、迷雾 canvas、布阵面板恢复），所以也真开浏览器验证：

- 起 `server.js`（随机端口）+ headless Edge（CDP），走真实 UI：游戏内「存档」按钮保存 → 主菜单「读取存档」选存档 → 进入对局断言状态；
- 覆盖：标准局回合/当前玩家/昼夜/迷雾/手牌/卡池恢复、布阵阶段读档后面板可用、AI 模式读档后仍是人机、主菜单「导入存档文件」（用 `DataTransfer` 构造 `File` 触发 `change`）；
- 测试结束自动删除自己创建的 `e2e-*` 存档。
