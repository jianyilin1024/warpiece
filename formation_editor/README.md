# 阵型攻击范围标注器

给「每种阵型 × 每种单位」标注攻击范围的小工具：在网格上点几下，导出成 AI 友好（人也能读）的 JSON。

打开方式（三选一）：

- 双击 `formation_editor/index.html`（纯静态；但「载入引擎示例 / 服务端存档」需要 http，所以推荐下一种）
- 起了游戏服后访问 <http://localhost:3000/formation_editor/index.html>（主菜单也有「阵型标注」入口）

## 怎么用

| 操作 | 说明 |
| --- | --- |
| **⚪ 单位** | 点/拖格子，标记「这里站着一个单位」 |
| **\* 攻击范围** | 点/拖格子，标记「这格在攻击范围内」 |
| **@ 阵眼** | 点/拖格子，标记阵型几何中心/缺口（楔形阵的阵眼，不放单位） |
| **🔗 连接** | 先点 A 再点 B 连一条线（常见是「单位 → 它带来的攻击范围」）；**同一对格子再点一次＝断开** |
| **⌫ 擦除** | 清掉某格的标记（擦掉连线端点时，这条线会自动消失） |

- 右侧「当前阵型」里填 **名称 / 方向 / 适用阵型 / 适用单位 / 说明**。
- **方向是阵型的整体属性**：从「方向」下拉框选八向之一（或留空），**不画在网格上、不占格子**；JSON 里是 `direction` / `directionLabel` / `directionDegrees`。
- **适用阵型下拉框**在页面启动时读同目录的 `formation-catalog.json`（由 `tools/gen_formation_examples.js` 从游戏引擎生成，41 个阵型变体 × 19 种单位）；没有这个文件时为空列表，可以手动导入带 `catalog` 的 JSON。
- **框选功能已移除**（v3）；新建阵型用「新建阵型」按钮后直接点格子。
- 每改一次都会自动存到浏览器 localStorage，刷新不丢。
- **导出 / 复制 / 导入 JSON**；**载入引擎示例** 会载入从游戏规则算出来的 41 条示例（含方向属性与阵眼格；file:// 直接打开时 fetch 被拦，会退化成一条内置兜底示例）。
- **保存到服务端 / 服务端存档**：文档存到服务器 `data/formation-ranges/`（`/api/formation-ranges`），面板里可载入、删除。
- 右下角 🐞 是全局 BUG 速记（`ui/bug_notebook.js`，`Ctrl+Shift+B` 也能唤起）；在对局页记录时可附带当前对局快照（前五次操作、完整存档含卡牌、联机权威状态、客户端报错），本页没有对局所以勾选框会自动禁用。
- 快捷键：`1` 单位、`2` 范围、`3` 阵眼、`4` 连接、`5` 擦除、`Esc` 取消连接起点。

## JSON 结构（v3）

```jsonc
{
  "version": 3,
  "kind": "warpiece-formation-attack-ranges",
  "generatedAt": "2026-12-08T05:16:27.171Z",
  "grid": { "width": 20, "height": 20, "origin": "左上角为 (0,0)，row 向下递增，col 向右递增" },
  "legend": { /* 每个字段的含义 */ },
  "catalog": {                      // 可选：阵型 / 单位目录（引擎生成），界面下拉框据此填充
    "units": [{ "id": "spearman", "label": "长矛兵" }],
    "formations": [{ "id": "spearman_wedge@0", "label": "长矛兵楔形阵·攻击向左（阵眼在右）", "unitTypes": ["spearman"], "direction": "left" }]
  },
  "formations": [
    {
      "id": "spearman_wedge@0",
      "name": "长矛兵楔形阵·攻击向左（阵眼在右）",
      "description": "来源：SpearmanManager.findSpearmanWedgeGroups → getAttackPositions……",
      "unitType": "spearman",
      "formationType": "spearman_wedge@0",              // 适用阵型（catalog id）
      "formationLabel": "长矛兵楔形阵·攻击向左（阵眼在右）",
      "direction": "left",                               // 方向：整体属性，不画在网格上
      "directionLabel": "左",
      "directionDegrees": 270,
      "unitCells": [{ "row": 1, "col": 5 }, { "row": 2, "col": 6 }, { "row": 3, "col": 5 }],
      "attackCells": [{ "row": 1, "col": 1 }, { "row": 1, "col": 2 }],
      "eyeCells": [{ "row": 2, "col": 5 }],              // 阵眼格（@）
      "unitCount": 3,
      "attackCount": 6,
      "eyeCount": 1,
      // 连接线：from 连到 to，表示「这一格范围是由该单位/阵型带来的」
      "links": [
        { "from": { "row": 1, "col": 5 }, "to": { "row": 1, "col": 2 }, "fromKind": "unit", "toKind": "attack", "note": "" }
      ],
      "linksText": ["单位(1,5) → 范围(1,2)"],
      "ascii": ["* * . . ⚪ .", ". * * . . ⚪", "* * . . ⚪ ."],   // 合并视图（裁到包围盒，@ 为阵眼）
      "asciiLayers": {                                           // 分层视图，给机器读不歧义
        "unit":   ["⚪ . . . . .", ...],
        "attack": ["* * . . . .", ...],
        "eye":    [". . @ . . .", ...]
      },
      "summary": "长矛兵楔形阵·攻击向左（阵眼在右）： spearman 3 格，适用「…」，方向左（270°），攻击范围 6 格，阵眼 1 格"
    }
  ]
}
```

### 读法（给 AI 的提示）

- 坐标是**相对网格**的：`row` 往下、`col` 往右，`(0,0)` 在左上角；网格尺寸在 `grid`。
- 一个阵型 = `formationType`（对应游戏里的哪个阵型）+ `direction`（整体方向）+ 一组 `unitCells`（站位）+ 一组 `attackCells`（能打到的格子）+ `eyeCells`（阵眼）+ 若干 `links`（哪一格范围由谁带来）。
- `direction` 为空字符串 = 没指定方向；它**不是**画在网格上的箭头，网格上不会出现方向标记。
- `eyeCells` 是阵眼格（合并 ASCII 里显示 `@`），与单位/攻击范围互斥。
- `links` 的 `fromKind`/`toKind` 是 `unit` / `attack` / `eye` / `empty`；引擎没给出归属时 `links` 为空（**不臆造**）。
- `ascii` 是裁到包围盒的合并图（`⚪` 单位、`*` 攻击范围、`@` 阵眼、`.` 空）；`asciiLayers` 是分开的三层。
- `summary` 一句话摘要；`description` 写清**几何来源**（哪个引擎函数算出来的、阵眼位置、摆法）以及前提条件。
- `catalog` 可选：没有它文档照样能读，只是界面下拉框没有选项。

## 引擎示例怎么来的

`tools/gen_formation_examples.js`：

1. 用 `tests/headless_smoke.js` 的无头沙箱（vm + DOM 桩）按 `index.html` 顺序加载 68 个游戏脚本；
2. 按 `data/formations.json`（布阵变体）在临时 24×24 网格上摆**真实单位**，调用引擎自己的阵型检测与攻击格函数（长矛 `findSpearmanWedgeGroups→getAttackPositions`、剑兵 `findSwordWarriorFormationGroups→getAttackPositions`、战斧/健壮民夫 `isInWedgeFormation→getWedgeFormationDirection→showAttackIndicators`、投掷者 `checkThrowerFormations→calculateThrowerAttackRange`、大力士 `checkStrongmanThrowFormation→checkPushFormation`、骑士矢型 `isInReverseWedgeFormation→showAttackIndicators` 等）；
3. 世界坐标平移归一化；方向从阵型/引擎判定推断成整体属性；阵眼按几何补出（2×2 缺角 / 十字阵眼 / 两人中间隔格）；
4. 用 `formation_model.js`（v3）组装并落盘。

运行：`node tools/gen_formation_examples.js`（幂等；输出覆盖下面两个文件）

| 输出 | 内容 |
| --- | --- |
| `formation-catalog.json` | 41 个阵型变体 + 19 种单位（界面下拉框数据源，带 direction） |
| `examples/formation-ranges-engine.json` | v3 文档：41 条示例（31 条带引擎真值攻击格、10 条仅站位、1 条引擎死分支跳过），20×20；36 条带方向属性、14 条带阵眼格 |

> 覆盖范围：长矛楔形（正交 4 向 + 斜向 2×2 缺角 4 向）、战斧楔形 4 向、健壮民夫楔形 4 向、剑兵传统 2 变体、骑士矢型 4 向、民夫/迅捷/健壮传统、投掷者横纵、大力士投掷横纵 + 斜向格斗、盾墙/长矛传统/弓弩长蛇（仅站位）。跳过：大力士传统阵（引擎里被注释禁用）、混合传统阵（引擎死分支）、六芒星/象兵/床弩（不产生阵型攻击格）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.html` | 界面（纯静态，无依赖） |
| `formation_model.js` | 数据模型 v3：网格操作、方向属性、阵眼格、ASCII、JSON 序列化/反序列化（含 v1/v2 迁移）、校验 |
| `formation-catalog.json` | 由引擎生成的阵型/单位目录（界面下拉框数据源） |
| `examples/formation-ranges-engine.json` | 由引擎生成的示例文档（「载入引擎示例」载入的就是它） |
| `../tools/gen_formation_examples.js` | 生成上面两个文件的脚本（读游戏规则，不改游戏逻辑） |

测试：

```bash
npm run test:formation           # 数据模型 12 项（纯 Node）
npm run test:formation:examples  # 生成示例文件校验 9 项（纯 Node）
npm run test:formation:ui        # 界面验证 57 项（headless Edge + CDP：点/拖/阵眼/方向/连线/导出/刷新恢复/服务端存档/BUG 速记）
```

## 服务端接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/formation-ranges` | 存档列表 |
| GET | `/api/formation-ranges/:id` | 取一份文档 |
| POST | `/api/formation-ranges` | 保存 `{id?,name,doc}`（同名覆盖） |
| DELETE | `/api/formation-ranges/:id` | 删除 |

落盘 `data/formation-ranges/<id>.json`（部署时该目录可写即可）。
