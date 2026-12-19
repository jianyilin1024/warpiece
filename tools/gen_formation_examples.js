#!/usr/bin/env node
/**
 * gen_formation_examples.js — 从主游戏引擎生成「阵型攻击范围」示例数据
 *
 * 做法：
 *   1. 用 tests/headless_smoke.js 的无头沙箱（vm + DOM 桩）按 index.html 的 <script> 顺序
 *      加载全部主游戏脚本，拿到真正的 Unit / 各兵种 Manager / FormationManager；
 *   2. 对每个阵型变体，在 24×24 的临时网格上摆出真实单位，调用**引擎自己的**阵型检测与
 *      攻击格函数，读出 unitCells / attackCells（世界坐标 → 平移归一化到最终网格内）；
 *   3. 用 formation_editor/formation_model.js（v2）组装文档并 serialize，直接落盘。
 *
 * 真值优先级（与任务要求一致）：
 *   引擎检测/攻击函数 > data/formations.json 的摆放偏移。
 *   data/formations.json 只决定「摆成什么样子」；若按偏移摆完引擎检测不出该阵型，
 *   会自动尝试旋转/镜像后的摆法，并在该条目的 description 里写明「以引擎为准」。
 *
 * 攻击格若引擎返回了 fromPiece（成员归属）就填 links（F.addLink），拿不到归属就留空，
 * 不臆造归属。
 *
 * 只读取游戏代码（不改任何游戏逻辑）；运行时对 Manager 的 DOM 渲染函数做了临时替换，
 * 只为把「要画的格子」截获下来，不影响规则判定。
 *
 * 用法：node tools/gen_formation_examples.js
 * 输出：
 *   formation_editor/formation-catalog.json
 *   formation_editor/examples/formation-ranges-engine.json
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const H = require(path.join(ROOT, 'tests', 'headless_smoke.js'));
const F = require(path.join(ROOT, 'formation_editor', 'formation_model.js'));

const CATALOG_PATH = path.join(ROOT, 'formation_editor', 'formation-catalog.json');
const EXAMPLES_DIR = path.join(ROOT, 'formation_editor', 'examples');
const EXAMPLES_PATH = path.join(EXAMPLES_DIR, 'formation-ranges-engine.json');

/** 归一化后每条阵型的四周留白（格） */
const MARGIN = 1;
const MIN_GRID = 8;
const MAX_GRID = 24;
/** 内部计算用的临时网格（24×24 足够容纳投掷者左右各 8 格的射程，避免引擎的滚筒回绕） */
const ENGINE_GRID = 24;
/** 布阵锚点（内部网格坐标），放在中间偏左上，给攻击格留出空间 */
const ANCHOR = 9;

const FORMATIONS_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'formations.json'), 'utf8'));
const UNITS_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'units.json'), 'utf8'));

/* ───────────────────────── 常量表 ───────────────────────── */

const DIR_CN = {
    up: '上', down: '下', left: '左', right: '右',
    'up-left': '左上', 'up-right': '右上', 'down-left': '左下', 'down-right': '右下'
};
const DIR_OFFSET = {
    up: { row: -1, col: 0 }, down: { row: 1, col: 0 }, left: { row: 0, col: -1 }, right: { row: 0, col: 1 },
    'up-left': { row: -1, col: -1 }, 'up-right': { row: -1, col: 1 },
    'down-left': { row: 1, col: -1 }, 'down-right': { row: 1, col: 1 }
};
const DIRS4 = ['up', 'down', 'left', 'right'];
const DIRS4_DIAG = ['up-left', 'up-right', 'down-left', 'down-right'];
const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };
const ZH_TO_EN = { 上: 'up', 下: 'down', 左: 'left', 右: 'right' };

/** data/formations.json 里各阵型的中文名与生成方式 */
const DATA_FORMATION_META = {
    SPEARMAN_WEDGE: { label: '长矛兵楔形阵', groupKey: 'spear_wedge_orth' },
    SHIELD_WALL: { label: '盾墙阵', groupKey: 'shield_wall' },
    SPEARMAN_TRADITIONAL: { label: '长矛兵传统阵', groupKey: 'spear_traditional' },
    SWORD_TRADITIONAL: { label: '剑兵传统阵', groupKey: 'sword_traditional' },
    KNIGHT_CHARGE: { label: '骑士矢型冲锋阵', groupKey: 'knight_charge' },
    ARCHER_SNAKE: { label: '弓箭手一字长蛇阵', groupKey: 'archer_snake' },
    CROSSBOW_SNAKE: { label: '弩手一字长蛇阵', groupKey: 'crossbow_snake' }
};

/** 覆盖率表按「阵型分类」聚合（source 用短名，完整来源写在每个条目的 description 里） */
const GROUPS = {
    spear_wedge_orth: {
        label: '长矛兵楔形阵·正交（布阵 4 变体）',
        source: 'findSpearmanWedgeGroups → getAttackPositions'
    },
    spear_wedge_diag: {
        label: '长矛兵楔形阵·斜向 2×2 缺角（4 方向）',
        source: '同上（isDiagonal=true 对角分支）'
    },
    shield_wall: {
        label: '盾墙阵（布阵 2 变体）',
        source: '—（引擎无盾墙检测/攻击函数）'
    },
    spear_traditional: {
        label: '长矛兵传统阵（布阵 2 变体）',
        source: '—（canAttackAtWithTypeWithReason 拒绝）'
    },
    sword_traditional: {
        label: '剑兵传统阵（布阵 2 变体）',
        source: 'findSwordWarriorFormationGroups → getAttackPositions'
    },
    knight_charge: {
        label: '骑士矢型冲锋阵·布阵变体（2 变体）',
        source: 'isInReverseWedgeFormation → showAttackIndicators(T3)'
    },
    knight_charge_engine: {
        label: '骑士矢型冲锋阵·引擎构造（左/右向）',
        source: '同上'
    },
    archer_snake: {
        label: '弓箭手一字长蛇阵（布阵 2 变体）',
        source: 'checkSnakeFormations（仅阵型标记）'
    },
    crossbow_snake: {
        label: '弩手一字长蛇阵（布阵 2 变体）',
        source: 'checkSnakeFormations（仅阵型标记）'
    },
    snake_long: {
        label: '一字长蛇阵·4/5 人（引擎检出）',
        source: 'checkSnakeFormations（仅阵型标记）'
    },
    axe_wedge: {
        label: '战斧兵楔形阵（引擎检出 4 方向）',
        source: 'isInWedgeFormation → 楔形方向 → showAttackIndicators'
    },
    strong_civilian_wedge: {
        label: '健壮民夫楔形阵（引擎检出 4 方向）',
        source: 'isInWedgeFormation → markWedgeAttackBoxForFormation'
    },
    civilian_traditional: {
        label: '民夫传统阵（2×2 对角）',
        source: 'canAttackAtWithTypeWithReason → executeAttack'
    },
    mixed_traditional: {
        label: '民夫/迅捷民夫混合传统阵（2×2 对角）',
        source: '—（引擎 mixed 分支检不出）'
    },
    swift_traditional: {
        label: '迅捷民夫传统阵（2×2 对角）',
        source: '同上（unitType = swift_civilian）'
    },
    strong_traditional: {
        label: '健壮民夫传统阵（2×2 对角）',
        source: '同上（unitType = strong_civilian）'
    },
    thrower: {
        label: '投掷者民夫阵（横向/纵向环）',
        source: 'checkThrowerFormations → calculateThrowerAttackRange'
    },
    strongman_throw: {
        label: '大力士投掷阵（横向/纵向两人夹空格）',
        source: 'checkStrongmanThrowFormation → checkPushFormation'
    },
    strongman_diagonal: {
        label: '大力士斜向格斗阵（两人对角）',
        source: 'checkDiagonalFormation → getAttackTargets'
    }
};

/* ───────────────────────── 引擎沙箱 ───────────────────────── */

/** @type {{sandbox:Object, scripts:string[], loaded:string[]}} */
const ENGINE = H.boot();
const g = expr => H.globalValue(ENGINE.sandbox, expr);
const UnitClass = g('Unit');

/** 建一个可用的「兵种管理器 + 阵型管理器」测试局（24×24 平地、无地形障碍） */
function makeGame() {
    const game = H.makeUnitGame(ENGINE.sandbox);
    game.gridSizeX = ENGINE_GRID;
    game.gridSizeY = ENGINE_GRID;
    game.grid = Array.from({ length: ENGINE_GRID }, () => new Array(ENGINE_GRID).fill(null));
    game.cellData = Array.from({ length: ENGINE_GRID }, () =>
        Array.from({ length: ENGINE_GRID }, () => ({ terrainType: 'plains', height: 0, states: [] })));
    game.gridManager.getCellData = (r, c) => (game.cellData[r] && game.cellData[r][c]) || null;
    game.gridManager.isValidPosition = (r, c) => r >= 0 && r < ENGINE_GRID && c >= 0 && c < ENGINE_GRID;
    game.playerManager.currentPlayerId = 1;
    // formation.js 的 executeAttack 会读这两个玩家级记录方法（桩局缺省没有）
    game.playerManager.hasUsedStrongCivilianAttack = () => false;
    game.playerManager.recordFormationGroup = () => {};

    game.formationManager = new (g('FormationManager'))(game);
    game.spearmanManager = new (g('SpearmanManager'))(game);
    game.swordWarriorManager = new (g('SwordWarriorManager'))(game);
    game.axeWarriorManager = new (g('AxeWarriorManager'))(game);
    game.strongmanManager = new (g('StrongmanManager'))(game);
    game.knightManager = new (g('KnightManager'))(game);
    game.knightApprenticeManager = new (g('KnightApprenticeManager'))(game);
    return game;
}

/** 放一个真实 Unit 到网格上 */
function placeUnit(game, type, row, col, extra) {
    const piece = new UnitClass(1, row, col, type);
    piece.id = `${type}_${row}_${col}`;
    if (extra) Object.assign(piece, extra);
    game.grid[row][col] = piece;
    return piece;
}

/** 清掉某格（用于移除临时假人） */
function clearCell(game, row, col) {
    game.grid[row][col] = null;
}

function cellKey(cell) {
    return `${cell.row},${cell.col}`;
}

function dedupeCells(cells) {
    const seen = new Set();
    const out = [];
    for (const cell of cells || []) {
        if (!cell || !Number.isInteger(cell.row) || !Number.isInteger(cell.col)) continue;
        const key = cellKey(cell);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ row: cell.row, col: cell.col });
    }
    return out;
}

function samePieceSet(pieces, units) {
    const a = (pieces || []).map(cellKey).sort().join('|');
    const b = (units || []).map(cellKey).sort().join('|');
    return a === b;
}

/** 把攻击指示器要画的所有格子截获下来（只替换渲染入口 showRangeCells，不改判定） */
function captureRangeCells(manager, fn) {
    const captured = [];
    const original = manager.showRangeCells;
    manager.showRangeCells = function (cells) {
        captured.push(...(cells || []));
        return (cells || []).length;
    };
    try {
        fn();
    } finally {
        manager.showRangeCells = original;
    }
    return captured.map(c => ({ row: c.row, col: c.col }));
}

/** 截获 FormationManager.markWedgeAttackBox(row,col,w,h) 的攻击框 */
function captureWedgeBox(formationManager, wedgeFormation) {
    let box = null;
    const original = formationManager.markWedgeAttackBox;
    formationManager.markWedgeAttackBox = function (row, col, width, height) {
        box = { row, col, width, height };
    };
    try {
        formationManager.markWedgeAttackBoxForFormation(wedgeFormation);
    } finally {
        formationManager.markWedgeAttackBox = original;
    }
    if (!box) throw new Error('markWedgeAttackBox 没有被调用（引擎接口可能变了）');
    const cells = [];
    for (let r = box.row; r < box.row + box.height; r++) {
        for (let c = box.col; c < box.col + box.width; c++) cells.push({ row: r, col: c });
    }
    return { box, cells };
}

/**
 * 截获传统阵攻击格：executeAttack('traditional') 内部算出 attackPositions 后委托给
 * AttackManager.executeFormationAttack；这里只把委托目标换成收集器，读引擎算出来的格子。
 */
function captureTraditionalAttack(game, formationManager, startRow, startCol) {
    const captured = [];
    const original = game.attackManager.executeFormationAttack;
    game.attackManager.executeFormationAttack = function (attackType, data) {
        captured.push({
            attackType,
            positions: (data && data.attackPositions || []).map(p => ({ row: p.row, col: p.col }))
        });
    };
    try {
        formationManager.executeAttack('traditional', { row: startRow, col: startCol }, 1);
    } finally {
        game.attackManager.executeFormationAttack = original;
    }
    if (captured.length === 0) throw new Error("executeAttack('traditional') 没有产生攻击格（引擎接口可能变了）");
    return captured[0].positions;
}

/* ───────────────────────── 摆法工具 ───────────────────────── */

function variantOffsets(def, variantIndex) {
    return def.variants[variantIndex].map(o => ({ dr: o.dr, dc: o.dc }));
}

/** 把偏移整体旋转 times×90°（row 向下、col 向右） */
function rotateOffsets(offsets, times) {
    let list = offsets.map(o => ({ dr: o.dr, dc: o.dc }));
    for (let i = 0; i < times; i++) list = list.map(o => ({ dr: o.dc, dc: -o.dr }));
    return list;
}

/**
 * 偏移的候选摆法：原始 → 旋转 90/180/270°，再各做一次左右镜像。
 * 引擎检测不过时依次尝试（任务要求：引擎优先于 data/formations.json 偏移）。
 */
function placementCandidates(offsets) {
    const mirror = offsets.map(o => ({ dr: o.dr, dc: -o.dc }));
    const list = [];
    const seen = new Set();
    for (const [baseName, base] of [['原始偏移', offsets], ['镜像偏移', mirror]]) {
        for (let times = 0; times < 4; times++) {
            const candidate = rotateOffsets(base, times);
            const signature = candidate.map(o => `${o.dr},${o.dc}`).sort().join('|');
            if (seen.has(signature)) continue;
            seen.add(signature);
            const rotation = times * 90;
            const label = rotation === 0 ? baseName : `${baseName}旋转 ${rotation}°`;
            list.push({ label, offsets: candidate });
        }
    }
    return list;
}

function placeFromOffsets(game, unitTypes, offsets, anchorRow, anchorCol) {
    return offsets.map((o, i) => placeUnit(game, unitTypes[i] || unitTypes[0], anchorRow + o.dr, anchorCol + o.dc));
}

function positionsText(pieces) {
    return pieces.map(p => `(${p.row},${p.col})`).join(' / ');
}

/** 把「棋子」列表整理成条目 units（含单位类型与朝向） */
function unitsOf(pieces) {
    return pieces.map(p => ({ type: p.type, row: p.row, col: p.col }));
}

function rotationNote(found) {
    if (!found.cand || found.cand.label === '原始偏移') return '';
    return `；按 data/formations.json 原始偏移摆完后引擎检测不出该阵型，按「引擎优先」改用${found.cand.label}的摆法`;
}

/* ───────────────────────── 各阵型的构建器 ───────────────────────── */

/** 长矛兵楔形（布阵变体）：正交楔形，攻击距离 3/4，getAttackPositions 带 fromPiece */
function buildSpearmanWedge(defKey, def, variantIndex) {
    let found = null;
    for (const cand of placementCandidates(variantOffsets(def, variantIndex))) {
        const game = makeGame();
        const pieces = placeFromOffsets(game, def.units, cand.offsets, ANCHOR, ANCHOR);
        const groups = game.spearmanManager.findSpearmanWedgeGroups(1)
            .filter(group => !group.isDiagonal && samePieceSet(group.pieces, pieces));
        if (groups.length === 1) {
            found = { game, pieces, group: groups[0], cand };
            break;
        }
    }
    if (!found) throw new Error('引擎 findSpearmanWedgeGroups 检不出该偏移的正交楔形');

    const { group, pieces } = found;
    const direction = group.direction;
    const attack = found.game.spearmanManager.getAttackPositions(group).map(p => ({
        row: p.row, col: p.col, fromPiece: p.fromPiece, distance: p.distance
    }));
    const links = attack
        .filter(p => p.fromPiece)
        .map(p => ({ from: { row: p.fromPiece.row, col: p.fromPiece.col }, to: { row: p.row, col: p.col } }));

    return {
        key: `${def.id}@${variantIndex}`,
        groupKey: 'spear_wedge_orth',
        name: `长矛兵楔形阵·攻击向${DIR_CN[direction]}（阵眼在${DIR_CN[OPPOSITE[direction]]}）`,
        unitType: 'spearman',
        unitTypes: ['spearman'],
        units: unitsOf(pieces),
        attack,
        links,
        description:
            '来源：SpearmanManager.findSpearmanWedgeGroups → getAttackPositions（正交楔形，攻击距离 3/4，' +
            'fromPiece 指出每个攻击格由哪名长矛兵带来，已写成连线）。' +
            `摆法：阵眼 (${group.center.row},${group.center.col}) 留空，3 名长矛兵位于 ${positionsText(pieces)}` +
            `（data/formations.json ${defKey}.variants[${variantIndex}] 的偏移，锚点=阵眼）${rotationNote(found)}。` +
            `引擎判定 direction=${direction}，缺口朝${DIR_CN[direction]}，三人分别沿缺口方向攻击 3~4 格。`
    };
}

/** 长矛兵斜向楔形（引擎检出类）：2×2 方框缺一角，从阵眼沿缺角方向打 2/3 格 */
function buildSpearmanDiagonal(direction) {
    const topRow = ANCHOR;
    const topCol = ANCHOR;
    const gap = {
        'up-left': { row: 0, col: 0 }, 'up-right': { row: 0, col: 1 },
        'down-left': { row: 1, col: 0 }, 'down-right': { row: 1, col: 1 }
    }[direction];
    const game = makeGame();
    const pieces = [];
    for (const [dr, dc] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
        if (dr === gap.row && dc === gap.col) continue;
        pieces.push(placeUnit(game, 'spearman', topRow + dr, topCol + dc));
    }
    const groups = game.spearmanManager.findSpearmanWedgeGroups(1)
        .filter(group => group.isDiagonal && group.direction === direction && samePieceSet(group.pieces, pieces));
    if (groups.length !== 1) throw new Error(`引擎 findSpearmanWedgeGroups 检不出缺口朝${DIR_CN[direction]}的斜向楔形`);
    const group = groups[0];
    const attack = game.spearmanManager.getAttackPositions(group)
        .map(p => ({ row: p.row, col: p.col, fromPiece: p.fromPiece, distance: p.distance }));
    const links = attack
        .filter(p => p.fromPiece)
        .map(p => ({ from: { row: p.fromPiece.row, col: p.fromPiece.col }, to: { row: p.row, col: p.col } }));

    return {
        key: `spearman_wedge_diag@${direction}`,
        groupKey: 'spear_wedge_diag',
        name: `长矛兵楔形阵·斜向攻击向${DIR_CN[direction]}（2×2 缺角，阵眼在${DIR_CN[direction]}角）`,
        unitType: 'spearman',
        unitTypes: ['spearman'],
        units: unitsOf(pieces),
        attack,
        links,
        description:
            '来源：SpearmanManager.findSpearmanWedgeGroups → getAttackPositions（isDiagonal=true 分支）。' +
            `摆法：2×2 方框左上角 (${topRow},${topCol})，阵眼（缺角）在 ${DIR_CN[direction]}角 (${group.center.row},${group.center.col})，` +
            `3 名长矛兵占其余三角 ${positionsText(pieces)}。` +
            '每名长矛兵沿缺口方向打前方 2、3 格，3 人合计最多 6 个攻击格（fromPiece 指出每格由哪名长矛兵带来，已写成连线）；' +
            '与 RTS 版一致。'
    };
}

/** 战斧兵楔形（引擎检出类）：阵眼 4 邻缺一侧，3 名战斧兵各沿缺口方向攻击 1~2 格 */
function buildAxeWedge(direction) {
    const center = { row: ANCHOR, col: ANCHOR };
    const game = makeGame();
    const pieces = ['up', 'down', 'left', 'right']
        .filter(side => side !== direction)
        .map(side => placeUnit(game, 'axe_warrior', center.row + DIR_OFFSET[side].row, center.col + DIR_OFFSET[side].col));

    const detected = pieces.map(piece => game.axeWarriorManager.getWedgeFormationDirection(piece));
    if (!detected.every(dir => dir === direction)) {
        throw new Error(`AxeWarriorManager.getWedgeFormationDirection 判定为 ${detected.join('/')}，期望 ${direction}`);
    }
    const attack = dedupeCells(captureRangeCells(game.axeWarriorManager,
        () => game.axeWarriorManager.showAttackIndicators(pieces)));

    return {
        key: `axe_wedge@${direction}`,
        groupKey: 'axe_wedge',
        name: `战斧兵楔形阵·攻击向${DIR_CN[direction]}（阵眼在${DIR_CN[OPPOSITE[direction]]}）`,
        unitType: 'axe_warrior',
        unitTypes: ['axe_warrior'],
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            '来源：Unit.isInWedgeFormation（阵眼制楔形，阵眼必须严格为空）→ AxeWarriorManager.getWedgeFormationDirection → ' +
            'showAttackIndicators（每名战斧兵沿缺口方向前方 1~2 格，共 3×2=6 格）。' +
            `摆法：阵眼 (${center.row},${center.col}) 留空，3 名战斧兵位于 ${positionsText(pieces)}（缺口朝${DIR_CN[direction]}）。` +
            '引擎的攻击指示器只给出格子、不给出「哪一格来自哪名战斧兵」，所以本条目 links 留空（不臆造归属）。'
    };
}

/** 健壮民夫楔形（引擎检出类）：攻击框 = 阵眼 + 缺口侧格，共 1×2 两格 */
function buildStrongCivilianWedge(direction) {
    const center = { row: ANCHOR, col: ANCHOR };
    const game = makeGame();
    const pieces = ['up', 'down', 'left', 'right']
        .filter(side => side !== direction)
        .map(side => placeUnit(game, 'strong_civilian', center.row + DIR_OFFSET[side].row, center.col + DIR_OFFSET[side].col));

    const wedgeFormation = pieces
        .map(piece => piece.isInWedgeFormation(game.grid, game.gridSizeX, game.gridSizeY, game.gridManager))
        .find(Boolean);
    if (!wedgeFormation) throw new Error('Unit.isInWedgeFormation 检不出该摆法的健壮民夫楔形');
    const detectedDir = ZH_TO_EN[wedgeFormation.direction.name];
    if (detectedDir !== direction) throw new Error(`isInWedgeFormation 判定缺口朝 ${detectedDir}，期望 ${direction}`);

    const captured = captureWedgeBox(game.formationManager, wedgeFormation);
    const attack = dedupeCells(captured.cells);

    return {
        key: `strong_civilian_wedge@${direction}`,
        groupKey: 'strong_civilian_wedge',
        name: `健壮民夫楔形阵·攻击向${DIR_CN[direction]}（阵眼在${DIR_CN[OPPOSITE[direction]]}，攻击框覆盖阵眼+缺口）`,
        unitType: 'strong_civilian',
        unitTypes: ['strong_civilian'],
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            '来源：Unit.isInWedgeFormation（阵眼制楔形）→ FormationManager.markWedgeAttackBoxForFormation 截获攻击框。' +
            `摆法：阵眼 (${center.row},${center.col}) 留空，3 名健壮民夫位于 ${positionsText(pieces)}（缺口朝${DIR_CN[direction]}）。` +
            `引擎算出的攻击框是 ${captured.box.width}×${captured.box.height}（起点 ${captured.box.row},${captured.box.col}），` +
            '覆盖阵眼和缺口侧格，共 2 个攻击格（formation.js 的 executeAttack(\'wedge\') 也只打这两格）。'
    };
}

/** 传统阵（2 单位 2×2 对角）：只打 2×2 里另外两个空位 */
function buildTraditional(kind) {
    const preset = {
        civilian: { types: ['civilian', 'civilian'], unitType: 'civilian', name: '民夫传统阵', detect: 'civilian' },
        mixed: { types: ['civilian', 'swift_civilian'], unitType: 'mixed', name: '混合传统阵·民夫+迅捷民夫', detect: 'mixed' },
        swift: { types: ['swift_civilian', 'swift_civilian'], unitType: 'swift_civilian', name: '迅捷民夫传统阵', detect: 'swift_civilian' },
        strong: { types: ['strong_civilian', 'strong_civilian'], unitType: 'strong_civilian', name: '健壮民夫传统阵', detect: 'strong_civilian' }
    }[kind];
    if (!preset) throw new Error(`未知传统阵类型 ${kind}`);
    if (kind === 'mixed') {
        // 这是引擎侧的真实死分支：canAttackAtWithTypeWithReason 的第一道 hasTargetUnit 检查
        // 要求棋子 type === 'mixed'，而游戏里没有 'mixed' 这个兵种类型，永远进不到混合阵分支。
        throw new Error("引擎 canAttackAtWithTypeWithReason('mixed') 的第一道 hasTargetUnit 检查要求棋子 type==='mixed'（游戏无此兵种类型）→ 混合传统阵检测是死分支，检不出，按「不要硬编」跳过");
    }

    const startRow = ANCHOR;
    const startCol = ANCHOR;
    const game = makeGame();
    const pieces = [
        placeUnit(game, preset.types[0], startRow, startCol),
        placeUnit(game, preset.types[1], startRow + 1, startCol + 1)
    ];

    const detection = game.formationManager.canAttackAtWithTypeWithReason(startRow, startCol, 1, preset.detect);
    if (!detection.success) throw new Error(`canAttackAtWithTypeWithReason('${preset.detect}') 未通过：${detection.reason}`);

    const positions = dedupeCells(captureTraditionalAttack(game, game.formationManager, startRow, startCol));
    const ownKeys = new Set(pieces.map(cellKey));
    const attack = positions.filter(cell => !ownKeys.has(cellKey(cell)));
    if (attack.length !== 2) {
        throw new Error(`传统阵攻击格应为 2×2 里另外两个空位，实际 ${attack.length} 个`);
    }

    return {
        key: `${preset.detect === 'mixed' ? 'mixed_traditional' : preset.detect === 'civilian' ? 'civilian_traditional' : preset.detect === 'swift_civilian' ? 'swift_civilian_traditional' : 'strong_civilian_traditional'}@diag`,
        groupKey: kind === 'mixed' ? 'mixed_traditional' : kind === 'swift' ? 'swift_traditional' : kind === 'strong' ? 'strong_traditional' : 'civilian_traditional',
        name: `${preset.name}·2×2 对角（攻击另外两个空位）`,
        unitType: preset.unitType,
        unitTypes: preset.types.filter((t, i) => preset.types.indexOf(t) === i),
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            `来源：FormationManager.canAttackAtWithTypeWithReason('${preset.detect}') 检出 2×2 对角传统阵；` +
            "攻击格由 FormationManager.executeAttack('traditional') 算出的 attackPositions 给出" +
            '（引擎返回 2×2 四格，其中己方两格不是目标，按规则去掉，剩另外两个空位）。' +
            `摆法：${preset.name}两人位于 (${startRow},${startCol}) 与 (${startRow + 1},${startCol + 1}) 对角，同高度、不在水中。` +
            '引擎只返回格子不返回成员归属，links 留空。'
    };
}

/** 剑兵传统阵（布阵变体）：2 剑兵 2×2 对角，攻击框外两端各 2×2（8 格） */
function buildSwordVariant(defKey, def, variantIndex) {
    let found = null;
    for (const cand of placementCandidates(variantOffsets(def, variantIndex))) {
        const game = makeGame();
        const pieces = placeFromOffsets(game, def.units, cand.offsets, ANCHOR, ANCHOR);
        const groups = game.swordWarriorManager.findSwordWarriorFormationGroups(1)
            .filter(group => samePieceSet(group.pieces, pieces));
        if (groups.length === 1) {
            found = { game, pieces, group: groups[0], cand };
            break;
        }
    }
    if (!found) throw new Error('引擎 findSwordWarriorFormationGroups 检不出该摆法的剑兵传统阵');

    const { group, pieces } = found;
    const attack = dedupeCells(found.game.swordWarriorManager.getAttackPositions(group));
    const rowDiff = group.pieces[1].row - group.pieces[0].row;
    const colDiff = group.pieces[1].col - group.pieces[0].col;
    const diagLabel = rowDiff * colDiff > 0 ? '主对角线（左上—右下）' : '副对角线（右上—左下）';

    return {
        key: `${def.id}@${variantIndex}`,
        groupKey: 'sword_traditional',
        name: `剑兵传统阵·${diagLabel}（攻击框外两端各 2×2，共 8 格）`,
        unitType: 'sword_warrior',
        unitTypes: ['sword_warrior'],
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            '来源：SwordWarriorManager.findSwordWarriorFormationGroups → getAttackPositions' +
            '（两把剑在 2×2 内对角；各自向远离另一方的一侧算 2×2，共 8 个攻击格）。' +
            `摆法：2 名剑兵位于 ${positionsText(pieces)}（data/formations.json ${defKey}.variants[${variantIndex}] 的偏移）${rotationNote(found)}。` +
            '引擎 getAttackPositions 只返回格子、不返回「哪一格来自哪把剑」，所以 links 留空（不臆造归属）。'
    };
}

/** 剑兵传统阵 4 种斜向组合探测（只做验证，不重复出条目） */
function probeSwordDiagonalCombos() {
    const combos = [
        { name: '左上-右下', cells: [[0, 0], [1, 1]] },
        { name: '右上-左下', cells: [[0, 1], [1, 0]] },
        { name: '右下-左上', cells: [[1, 1], [0, 0]] },
        { name: '左下-右上', cells: [[1, 0], [0, 1]] }
    ];
    const results = [];
    for (const combo of combos) {
        const game = makeGame();
        const pieces = combo.cells.map(([dr, dc]) => placeUnit(game, 'sword_warrior', ANCHOR + dr, ANCHOR + dc));
        const groups = game.swordWarriorManager.findSwordWarriorFormationGroups(1);
        if (groups.length !== 1) {
            results.push({ name: combo.name, detected: false });
            continue;
        }
        const attack = dedupeCells(game.swordWarriorManager.getAttackPositions(groups[0]));
        // 平移到同一坐标系（以两把剑的最小行列归一）后比较攻击框形状
        const minRow = Math.min(...pieces.map(p => p.row));
        const minCol = Math.min(...pieces.map(p => p.col));
        const fingerprint = attack.map(c => `${c.row - minRow},${c.col - minCol}`).sort().join('|');
        results.push({ name: combo.name, detected: true, fingerprint });
    }
    const unique = new Set(results.filter(r => r.detected).map(r => r.fingerprint));
    return { results, uniqueGeometries: unique.size };
}

/** 骑士矢型冲锋阵（布阵变体）：骑士尖端 + 2 学徒后翼；引擎还要求三兵 direction 一致 */
function buildKnightCharge(defKey, def, variantIndex) {
    let found = null;
    for (const cand of placementCandidates(variantOffsets(def, variantIndex))) {
        const game = makeGame();
        // 先按角度摆，再为三兵挑一个能通过 isInReverseWedgeFormation 的朝向
        const pieces = placeFromOffsets(game, def.units, cand.offsets, ANCHOR, ANCHOR);
        const knight = pieces[0];
        const apprentices = pieces.slice(1);
        let direction = null;
        for (const dir of DIRS4) {
            pieces.forEach(piece => { piece.direction = dir; });
            const core = game.knightApprenticeManager.isInReverseWedgeFormation(knight);
            const wingsOk = apprentices.every(a => !!game.knightApprenticeManager.isInReverseWedgeFormation(a));
            if (core && wingsOk) { direction = dir; break; }
        }
        if (direction) {
            found = { game, pieces, knight, apprentices, direction, cand };
            break;
        }
    }
    if (!found) throw new Error('KnightApprenticeManager.isInReverseWedgeFormation 检不出该摆法的骑士矢型阵（未找到可用朝向）');

    const { game, pieces, knight, apprentices, direction } = found;
    const attack = [];
    attack.push(...captureRangeCells(game.knightManager, () => game.knightManager.showAttackIndicators(knight)));
    for (const apprentice of apprentices) {
        attack.push(...captureRangeCells(game.knightApprenticeManager,
            () => game.knightApprenticeManager.showAttackIndicators(apprentice)));
    }

    return {
        key: `${def.id}@${variantIndex}`,
        groupKey: 'knight_charge',
        name: `骑士矢型冲锋阵·攻击向${DIR_CN[direction]}（骑士为箭头，2 名学徒为后翼）`,
        unitType: 'knight',
        unitTypes: ['knight', 'knight_apprentice'],
        units: unitsOf(pieces),
        attack: dedupeCells(attack),
        links: [],
        description:
            '来源：KnightApprenticeManager.isInReverseWedgeFormation 检出反向楔形（阵眼 4 邻缺一侧，缺口对面为骑士核心）→ ' +
            'KnightManager / KnightApprenticeManager.showAttackIndicators（各成员 T3 锥形：前方 1~3 格 + 第 1 格左右两格，取并集）。' +
            `摆法：骑士位于 ${positionsText([knight])}，学徒位于 ${positionsText(apprentices)}` +
            `（data/formations.json ${defKey}.variants[${variantIndex}] 的偏移）${rotationNote(found)}。` +
            `引擎除站位外还要求三兵 direction 一致且等于阵型方向，所以把三兵 direction 设为 ${direction}（data 偏移之外的补充设定）。` +
            '主游戏矢型阵只支持 4 个主向（阵眼 4 邻缺一侧的反向），8 向是 RTS 版行为。' +
            '攻击指示器不返回成员归属，links 留空。'
    };
}

/** 骑士矢型冲锋阵（引擎构造）：补齐布阵偏移没有覆盖的左/右向 */
function buildKnightChargeDirection(direction) {
    const center = { row: ANCHOR, col: ANCHOR };
    const game = makeGame();
    const missing = OPPOSITE[direction];
    const knight = placeUnit(game, 'knight',
        center.row + DIR_OFFSET[direction].row,
        center.col + DIR_OFFSET[direction].col,
        { direction });
    const apprentices = ['up', 'down', 'left', 'right']
        .filter(side => side !== direction && side !== missing)
        .map(side => placeUnit(game, 'knight_apprentice',
            center.row + DIR_OFFSET[side].row,
            center.col + DIR_OFFSET[side].col,
            { direction }));

    const core = game.knightApprenticeManager.isInReverseWedgeFormation(knight);
    const wingsOk = apprentices.every(a => !!game.knightApprenticeManager.isInReverseWedgeFormation(a));
    if (!core || !wingsOk) throw new Error('引擎 isInReverseWedgeFormation 检不出该骑士矢型摆法');

    const attack = [];
    attack.push(...captureRangeCells(game.knightManager, () => game.knightManager.showAttackIndicators(knight)));
    for (const apprentice of apprentices) {
        attack.push(...captureRangeCells(game.knightApprenticeManager,
            () => game.knightApprenticeManager.showAttackIndicators(apprentice)));
    }

    return {
        key: `knight_charge_dir@${direction}`,
        groupKey: 'knight_charge_engine',
        name: `骑士矢型冲锋阵·攻击向${DIR_CN[direction]}（引擎构造：阵眼+骑士尖端+两学徒后翼）`,
        unitType: 'knight',
        unitTypes: ['knight', 'knight_apprentice'],
        units: unitsOf([knight, ...apprentices]),
        attack: dedupeCells(attack),
        links: [],
        description:
            '来源：KnightApprenticeManager.isInReverseWedgeFormation → KnightManager / KnightApprenticeManager.showAttackIndicators。' +
            `摆法：阵眼 (${center.row},${center.col}) 留空；骑士在阵眼${DIR_CN[direction]}侧（箭头尖端），两名学徒在阵眼另外两侧充当尾翼；` +
            `三兵 direction=${direction}（引擎要求三兵同向）。攻击格为三人 T3 锥形的并集（去掉重复）。` +
            'data/formations.json 的 KNIGHT_CHARGE 只给上/下两向的偏移，左/右向按同一阵型规则由引擎构造。'
    };
}

/** 盾墙阵（布阵变体）：引擎没有检测/攻击函数，只出站位 */
function buildShieldWall(defKey, def, variantIndex) {
    const offsets = variantOffsets(def, variantIndex);
    const game = makeGame();
    const pieces = placeFromOffsets(game, def.units, offsets, ANCHOR, ANCHOR);
    const orientation = new Set(pieces.map(p => p.row)).size === 1 ? '横向' : '纵向';
    return {
        key: `${def.id}@${variantIndex}`,
        groupKey: 'shield_wall',
        name: `盾墙阵·${orientation}三人（无阵型攻击范围）`,
        unitType: 'shield_bearer',
        unitTypes: ['shield_bearer'],
        units: unitsOf(pieces),
        attack: [],
        links: [],
        description:
            `来源：data/formations.json ${defKey}.variants[${variantIndex}]（AI 布阵用的站位偏移）。` +
            `摆法：3 名盾兵${orientation}相邻，位于 ${positionsText(pieces)}。` +
            '引擎侧：按 index.html 全量加载主游戏脚本后，formations/formation.js 里没有盾墙阵型的检测函数，' +
            '也没有对应的攻击格/攻击框函数（盾兵只负责护盾格，不产生阵型攻击范围），所以本条目只有站位，**无阵型攻击范围**。'
    };
}

/** 长矛兵传统阵（布阵变体）：引擎明确拒绝给长矛兵传统阵攻击格 */
function buildSpearmanTraditional(defKey, def, variantIndex) {
    const offsets = variantOffsets(def, variantIndex);
    const game = makeGame();
    const pieces = placeFromOffsets(game, def.units, offsets, ANCHOR, ANCHOR);
    const detection = game.formationManager.canAttackAtWithTypeWithReason(ANCHOR, ANCHOR, 1, 'spearman');
    const diagLabel = offsets[0].dc === offsets[1].dc ? '同列' : (offsets[0].dr === offsets[1].dr ? '同行' : '对角');
    return {
        key: `${def.id}@${variantIndex}`,
        groupKey: 'spear_traditional',
        name: `长矛兵传统阵·${diagLabel}两人（无阵型攻击范围）`,
        unitType: 'spearman',
        unitTypes: ['spearman'],
        units: unitsOf(pieces),
        attack: [],
        links: [],
        description:
            `来源：data/formations.json ${defKey}.variants[${variantIndex}]（AI 布阵用的站位偏移）。` +
            `摆法：2 名长矛兵${diagLabel}相邻，位于 ${positionsText(pieces)}。` +
            '引擎侧：FormationManager.canAttackAtWithTypeWithReason(...,\'spearman\') 返回 success=false' +
            `（reason=「${detection.reason}」）——传统阵检测会把长矛兵当成非法成员，长矛兵只能在楔形阵里获得攻击格，` +
            '所以本条目只有站位，**无阵型攻击范围**。'
    };
}

/** 一字长蛇阵（布阵变体）：引擎只标记阵型，没有攻击格 */
function buildSnakeVariant(defKey, def, variantIndex, unitLabel) {
    const offsets = variantOffsets(def, variantIndex);
    const game = makeGame();
    const pieces = placeFromOffsets(game, def.units, offsets, ANCHOR, ANCHOR);
    const orientation = new Set(pieces.map(p => p.row)).size === 1 ? '横向' : '纵向';

    game.formationManager.checkSnakeFormations(1);
    const marked = pieces.every(piece => [...(piece.formations || new Map()).keys()]
        .some(key => String(key).startsWith('snake_')));
    if (!marked) throw new Error('FormationManager.checkSnakeFormations 没有给这 3 个单位打上 snake_formation 标记');

    return {
        key: `${def.id}@${variantIndex}`,
        groupKey: def.id === 'archer_snake' ? 'archer_snake' : 'crossbow_snake',
        name: `${unitLabel}一字长蛇阵·${orientation} 3 人（无阵型攻击范围）`,
        unitType: def.units[0],
        unitTypes: [def.units[0]],
        units: unitsOf(pieces),
        attack: [],
        links: [],
        description:
            `来源：data/formations.json ${defKey}.variants[${variantIndex}] 的站位；` +
            `FormationManager.checkSnakeFormations → checkHorizontalSnake / checkVerticalSnake 检出并标记 snake_formation。` +
            `摆法：3 名${unitLabel}${orientation}相邻，位于 ${positionsText(pieces)}。` +
            '引擎对长蛇阵只做阵型标记（团结/行动点核算用），没有给出阵型专属攻击格；' +
            `${unitLabel}按自身朝向前方 1 格是单位常规攻击，不属于阵型范围，所以本条目**无阵型攻击范围**。`
    };
}

/** 一字长蛇阵 4/5 人（引擎检出规模）：同样只有站位 */
function buildSnakeLong(orientation, count) {
    const game = makeGame();
    const pieces = [];
    const unitLabel = '弓箭手';
    for (let i = 0; i < count; i++) {
        const row = orientation === '横向' ? ANCHOR : ANCHOR + i;
        const col = orientation === '横向' ? ANCHOR + i : ANCHOR;
        pieces.push(placeUnit(game, 'archer', row, col));
    }
    game.formationManager.checkSnakeFormations(1);
    const marked = pieces.every(piece => [...(piece.formations || new Map()).keys()]
        .some(key => String(key).startsWith('snake_')));
    if (!marked) throw new Error(`checkSnakeFormations 没有给 ${count} 人长蛇阵打标记`);

    return {
        key: `snake@archer-${orientation === '横向' ? `${count}x1` : `1x${count}`}`,
        groupKey: 'snake_long',
        name: `一字长蛇阵·${orientation} ${count} 人（引擎检出，无阵型攻击范围）`,
        unitType: 'archer',
        unitTypes: ['archer'],
        units: unitsOf(pieces),
        attack: [],
        links: [],
        description:
            '来源：FormationManager.checkSnakeFormations → checkHorizontalSnake / checkVerticalSnake（接受 3~5 人）。' +
            `摆法：${count} 名弓箭手${orientation}相邻，位于 ${positionsText(pieces)}（data/formations.json 只给 3 人偏移，这里演示 4/5 人规模）。` +
            '引擎只标记 snake_formation，没有阵型专属攻击格，所以本条目**无阵型攻击范围**。'
    };
}

/** 投掷者民夫阵：2×3 / 3×2 环阵，攻击格从中间两个目标格向两侧各延伸 8 格 */
function buildThrower(direction) {
    const game = makeGame();
    const topRow = 9;
    const topCol = 9;
    const pieces = direction === 'horizontal'
        ? [[0, 0], [0, 1], [2, 0], [2, 1]].map(([dr, dc]) => placeUnit(game, 'thrower_civilian', topRow + dr, topCol + dc))
        : [[0, 0], [1, 0], [0, 2], [1, 2]].map(([dr, dc]) => placeUnit(game, 'thrower_civilian', topRow + dr, topCol + dc));

    const formation = game.formationManager.checkThrowerFormations(1);
    if (!formation) throw new Error('FormationManager.checkThrowerFormations 检不出该投掷者环阵');
    if (formation.direction !== direction) throw new Error(`checkThrowerFormations 方向=${formation.direction}，期望 ${direction}`);
    if (!samePieceSet(formation.throwerPieces, pieces)) throw new Error('checkThrowerFormations 返回的投掷者与摆放不一致');

    const attack = dedupeCells(game.formationManager.calculateThrowerAttackRange(
        formation.targetPositions, formation.center, formation.direction));
    const orientation = direction === 'horizontal' ? '横向' : '纵向';
    const line = direction === 'horizontal' ? '中间行' : '中间列';

    return {
        key: `thrower@${direction}`,
        groupKey: 'thrower',
        name: `投掷者民夫阵·${orientation}环（射程沿${line}向${direction === 'horizontal' ? '左右' : '上下'}各 8 格）`,
        unitType: 'thrower_civilian',
        unitTypes: ['thrower_civilian'],
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            '来源：FormationManager.checkThrowerFormations 检出 4 人环阵（2×3 / 3×2，中间一行或一列留空）→ ' +
            'calculateThrowerAttackRange 从中间两个目标格向左右（横向）/上下（纵向）各延伸 8 格，去重后 18 个攻击格。' +
            `摆法：4 名投掷者民夫位于 ${positionsText(pieces)}（缺口格 ${formation.targetPositions.map(p => `(${p.row},${p.col})`).join(' ')} 为射程起点）。` +
            '引擎在网格边界会滚筒回绕，生成时把环阵放在内部 24×24 网格中间，保证读到的是完整 18 格。' +
            'calculateThrowerAttackRange 不返回成员归属，links 留空。'
    };
}

/** 大力士投掷阵：两名大力士同行/同列夹一个空格，缺口上/下（或左/右）的单位被投掷 */
function buildStrongmanThrow(orientation) {
    const game = makeGame();
    const anchorRow = ANCHOR;
    const anchorCol = ANCHOR;
    let pieces;
    let targetCells;
    if (orientation === 'horizontal') {
        pieces = [placeUnit(game, 'strongman', anchorRow, anchorCol), placeUnit(game, 'strongman', anchorRow, anchorCol + 2)];
        targetCells = [{ row: anchorRow - 1, col: anchorCol + 1 }, { row: anchorRow + 1, col: anchorCol + 1 }];
    } else {
        pieces = [placeUnit(game, 'strongman', anchorRow, anchorCol), placeUnit(game, 'strongman', anchorRow + 2, anchorCol)];
        targetCells = [{ row: anchorRow + 1, col: anchorCol - 1 }, { row: anchorRow + 1, col: anchorCol + 1 }];
    }

    game.formationManager.checkStrongmanThrowFormation(1);
    const marked = pieces.every(piece => [...(piece.formations || new Map()).keys()]
        .some(key => String(key).startsWith('strongman_throw')));
    if (!marked) throw new Error('checkStrongmanThrowFormation 没有给这两名大力士标记 strongman_throw');

    // checkPushFormation 只返回「目标格上有单位」的推挤目标；在候选格放玩家2假人读出几何，读完即移除
    const dummies = targetCells.map(cell => {
        const dummy = placeUnit(game, 'civilian', cell.row, cell.col);
        dummy.player = 2;
        return dummy;
    });

    let attack = [];
    try {
        const pushList = pieces.map(piece => game.strongmanManager.checkPushFormation(piece)).find(Boolean);
        if (!pushList) throw new Error('StrongmanManager.checkPushFormation 没有返回推挤目标');
        attack = pushList.map(target => ({ row: target.targetRow, col: target.targetCol }));
    } finally {
        dummies.forEach(dummy => clearCell(game, dummy.row, dummy.col));
    }

    const orientationCn = orientation === 'horizontal' ? '横向' : '纵向';
    const targetCn = orientation === 'horizontal' ? '缺口上/下' : '缺口左/右';
    return {
        key: `strongman_throw@${orientation}`,
        groupKey: 'strongman_throw',
        name: `大力士投掷阵·${orientationCn}两人夹空格（投掷${targetCn}目标）`,
        unitType: 'strongman',
        unitTypes: ['strongman'],
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            '来源：FormationManager.checkStrongmanThrowFormation 检出「同行/同列、隔 1 空格的两名大力士」→ ' +
            'StrongmanManager.checkPushFormation 给出可被投掷（推挤）的目标格。' +
            `摆法：两名大力士位于 ${positionsText(pieces)}，中间空格是投掷缺口，目标格为 ${targetCells.map(c => `(${c.row},${c.col})`).join(' ')}（${targetCn}）。` +
            'checkPushFormation 只返回「目标格上站着单位」的那几格；示例在候选格临时放玩家2假人把几何读出来' +
            '（假人不写入 unitCells，读完立即移除）。引擎不返回推挤目标的成员归属，links 留空。'
    };
}

/** 大力士斜向格斗阵：两人对角相邻，各自沿自身朝向攻击前方 2 格 */
function buildStrongmanDiagonal(direction) {
    const game = makeGame();
    const row = ANCHOR;
    const col = ANCHOR;
    const pieces = [
        placeUnit(game, 'strongman', row, col, { direction }),
        placeUnit(game, 'strongman', row + 1, col + 1, { direction })
    ];

    const detected = pieces.map(piece => game.strongmanManager.checkDiagonalFormation(piece)).find(Boolean);
    if (!detected || detected.formationType !== 'strongman_diagonal') {
        throw new Error('StrongmanManager.checkDiagonalFormation 检不出两人对角格斗阵');
    }

    // getAttackTargets 只返回目标格上有敌人的那格；放玩家2假人读出几何后移除
    const offset = DIR_OFFSET[direction];
    const dummies = pieces.map(piece => {
        const dummy = placeUnit(game, 'civilian', piece.row + offset.row * 2, piece.col + offset.col * 2);
        dummy.player = 2;
        return dummy;
    });
    let attack = [];
    try {
        attack = dedupeCells(pieces.flatMap(piece =>
            game.strongmanManager.getAttackTargets(piece).map(t => ({ row: t.row, col: t.col }))));
    } finally {
        dummies.forEach(dummy => clearCell(game, dummy.row, dummy.col));
    }
    if (attack.length === 0) throw new Error('StrongmanManager.getAttackTargets 没有返回攻击目标');

    return {
        key: `strongman_diagonal@${direction}`,
        groupKey: 'strongman_diagonal',
        name: `大力士斜向格斗阵·两人对角（各自朝${DIR_CN[direction]}前方 2 格）`,
        unitType: 'strongman',
        unitTypes: ['strongman'],
        units: unitsOf(pieces),
        attack,
        links: [],
        description:
            '来源：StrongmanManager.checkDiagonalFormation（两人斜向相邻即成阵）→ getAttackTargets' +
            '（每名大力士沿自身 direction 前方 2 格攻击，共 2 个攻击格）。' +
            `摆法：两名大力士位于 ${positionsText(pieces)}，direction=${direction}。` +
            '注意：斜向格斗阵没有「阵型统一朝向」，攻击方向取每名大力士自身的 direction（引擎 getAttackTargets 用的就是 piece.direction）；' +
            '这里演示两人同向的摆法。getAttackTargets 只返回有敌人的格子，示例用临时假人读出几何（假人不计入 unitCells）。'
    };
}

/* ───────────────────────── 候选清单 ───────────────────────── */

/** 所有条目由这里按顺序生成；build 返回原始（未归一化）条目 */
function buildCandidateList() {
    const candidates = [];
    const push = (candidate) => candidates.push(candidate);

    // A. data/formations.json 的 7 类阵型 × 布阵变体
    for (const key of Object.keys(FORMATIONS_JSON)) {
        if (key === '_comment') continue;
        const def = FORMATIONS_JSON[key];
        const meta = DATA_FORMATION_META[key];
        if (!meta) {
            push({
                key,
                groupKey: 'unknown',
                build: () => { throw new Error(`data/formations.json 出现未支持的阵型 ${key}`); }
            });
            continue;
        }
        def.variants.forEach((_, variantIndex) => {
            let build;
            switch (key) {
                case 'SPEARMAN_WEDGE':
                    build = () => buildSpearmanWedge(key, def, variantIndex);
                    break;
                case 'SHIELD_WALL':
                    build = () => buildShieldWall(key, def, variantIndex);
                    break;
                case 'SPEARMAN_TRADITIONAL':
                    build = () => buildSpearmanTraditional(key, def, variantIndex);
                    break;
                case 'SWORD_TRADITIONAL':
                    build = () => buildSwordVariant(key, def, variantIndex);
                    break;
                case 'KNIGHT_CHARGE':
                    build = () => buildKnightCharge(key, def, variantIndex);
                    break;
                case 'ARCHER_SNAKE':
                    build = () => buildSnakeVariant(key, def, variantIndex, '弓箭手');
                    break;
                case 'CROSSBOW_SNAKE':
                    build = () => buildSnakeVariant(key, def, variantIndex, '弩手');
                    break;
                default:
                    build = () => { throw new Error(`data/formations.json 出现未支持的阵型 ${key}`); };
            }
            push({ key: `${def.id}@${variantIndex}`, groupKey: meta.groupKey, build });
        });
    }

    // B. 引擎检出类：长矛斜向楔形 4 方向
    for (const dir of DIRS4_DIAG) {
        push({ key: `spearman_wedge_diag@${dir}`, groupKey: 'spear_wedge_diag', build: () => buildSpearmanDiagonal(dir) });
    }
    // C. 战斧兵楔形 4 方向
    for (const dir of DIRS4) {
        push({ key: `axe_wedge@${dir}`, groupKey: 'axe_wedge', build: () => buildAxeWedge(dir) });
    }
    // D. 健壮民夫楔形 4 方向
    for (const dir of DIRS4) {
        push({ key: `strong_civilian_wedge@${dir}`, groupKey: 'strong_civilian_wedge', build: () => buildStrongCivilianWedge(dir) });
    }
    // E. 传统阵：民夫 / 混合 / 迅捷 / 健壮
    //    「混合传统阵」在引擎里是死分支：canAttackAtWithTypeWithReason('mixed') 的第一道
    //    hasTargetUnit 检查要求棋子 type === 'mixed'，游戏里没有这个兵种类型 → 永远不成立，
    //    checkMixedFormations 也永远不会触发。按任务要求「不要硬编」，这里只记录跳过原因。
    for (const kind of ['civilian', 'mixed', 'swift', 'strong']) {
        push({
            key: kind === 'mixed' ? 'mixed_traditional@diag' : `${kind === 'strong' ? 'strong_civilian' : kind === 'swift' ? 'swift_civilian' : 'civilian'}_traditional@diag`,
            groupKey: kind === 'mixed' ? 'mixed_traditional' : kind === 'swift' ? 'swift_traditional' : kind === 'strong' ? 'strong_traditional' : 'civilian_traditional',
            expectedSkip: kind === 'mixed',
            build: () => buildTraditional(kind)
        });
    }
    // F. 骑士矢型：布阵偏移只覆盖上/下，左/右由引擎构造补齐
    for (const dir of ['left', 'right']) {
        push({ key: `knight_charge_dir@${dir}`, groupKey: 'knight_charge_engine', build: () => buildKnightChargeDirection(dir) });
    }
    // G. 投掷者民夫阵 横/纵
    for (const direction of ['horizontal', 'vertical']) {
        push({ key: `thrower@${direction}`, groupKey: 'thrower', build: () => buildThrower(direction) });
    }
    // H. 大力士投掷阵 横/纵
    for (const orientation of ['horizontal', 'vertical']) {
        push({ key: `strongman_throw@${orientation}`, groupKey: 'strongman_throw', build: () => buildStrongmanThrow(orientation) });
    }
    // I. 大力士斜向格斗阵（左上 / 右下两种朝向示例）
    for (const direction of ['up-left', 'down-right']) {
        push({ key: `strongman_diagonal@${direction}`, groupKey: 'strongman_diagonal', build: () => buildStrongmanDiagonal(direction) });
    }
    // J. 一字长蛇阵 4/5 人（引擎接受 3~5 人，补两个规模）
    push({ key: 'snake@archer-4x1', groupKey: 'snake_long', build: () => buildSnakeLong('横向', 4) });
    push({ key: 'snake@archer-1x5', groupKey: 'snake_long', build: () => buildSnakeLong('纵向', 5) });

    return candidates;
}

/* ───────────────────────── 归一化 / 组文档 ───────────────────────── */

function boundingBox(entry) {
    const cells = (entry.units || []).concat(entry.attack || []);
    let minRow = Infinity, maxRow = -Infinity, minCol = Infinity, maxCol = -Infinity;
    for (const cell of cells) {
        minRow = Math.min(minRow, cell.row);
        maxRow = Math.max(maxRow, cell.row);
        minCol = Math.min(minCol, cell.col);
        maxCol = Math.max(maxCol, cell.col);
    }
    if (!cells.length) return { minRow: 0, maxRow: 0, minCol: 0, maxCol: 0, height: 1, width: 1 };
    return { minRow, maxRow, minCol, maxCol, height: maxRow - minRow + 1, width: maxCol - minCol + 1 };
}

/** 世界坐标 → 网格内归一化（每条阵型左上角贴 MARGIN 留白），并处理单位/攻击格重叠 */
function normalizeEntries(rawEntries) {
    let maxWidth = 0;
    let maxHeight = 0;
    for (const entry of rawEntries) {
        const box = boundingBox(entry);
        entry._box = box;
        maxWidth = Math.max(maxWidth, box.width);
        maxHeight = Math.max(maxHeight, box.height);
    }
    const gridWidth = Math.min(MAX_GRID, Math.max(MIN_GRID, maxWidth + MARGIN * 2));
    const gridHeight = Math.min(MAX_GRID, Math.max(MIN_GRID, maxHeight + MARGIN * 2));

    const warnings = [];
    for (const entry of rawEntries) {
        const dRow = MARGIN - entry._box.minRow;
        const dCol = MARGIN - entry._box.minCol;
        const toCell = cell => ({ row: cell.row + dRow, col: cell.col + dCol });

        const unitCells = dedupeCells((entry.units || []).map(toCell));
        let attackCells = dedupeCells((entry.attack || []).map(toCell));

        // 同一格不能既算单位又算攻击范围：保留单位格
        const unitKeys = new Set(unitCells.map(cellKey));
        const overlap = attackCells.filter(cell => unitKeys.has(cellKey(cell)));
        attackCells = attackCells.filter(cell => !unitKeys.has(cellKey(cell)));
        if (overlap.length) {
            entry.description += `。另：引擎算出的范围里有 ${overlap.length} 格与己方单位格重叠，按标注规则保留单位格、丢弃这 ${overlap.length} 个范围标记`;
        }

        // 越界（网格被 MAX_GRID 截断时才可能发生）
        const outOfGrid = unitCells.concat(attackCells)
            .filter(cell => cell.row < 0 || cell.row >= gridHeight || cell.col < 0 || cell.col >= gridWidth);
        if (outOfGrid.length) {
            warnings.push(`${entry.key}: ${outOfGrid.length} 个格子越出 ${gridWidth}×${gridHeight} 网格，已丢弃`);
        }
        entry.unitCells = unitCells.filter(cell => !outOfGrid.some(o => cellKey(o) === cellKey(cell)));
        entry.attackCells = attackCells.filter(cell => !outOfGrid.some(o => cellKey(o) === cellKey(cell)));

        // 连线同步平移；端点必须仍是「单位格 → 攻击格」
        const unitSet = new Set(entry.unitCells.map(cellKey));
        const attackSet = new Set(entry.attackCells.map(cellKey));
        entry.links = (entry.links || [])
            .map(link => ({ from: toCell(link.from), to: toCell(link.to) }))
            .filter(link => unitSet.has(cellKey(link.from)) && attackSet.has(cellKey(link.to)));

        // 条目内的单位列表只保留落在网格内的（图上只用 unitCells，这里保留类型信息）
        entry.units = entry.unitCells.map(cell => ({
            type: (entry.units.find(u => u.row + dRow === cell.row && u.col + dCol === cell.col) || {}).type || entry.unitType,
            row: cell.row,
            col: cell.col
        }));
        delete entry._box;
    }
    return { gridWidth, gridHeight, warnings };
}

/* ───────────────────────── 方向 / 阵眼补充（v3） ─────────────────────────
 * 方向是阵型的整体属性（不画在网格上）：从条目 key 后缀 / 名称里的「攻击向X」推断。
 * 阵眼是几何格：2×2 缺角 = 缺的那角；十字阵眼制楔形/骑士矢型 = 与全部成员 4 邻相邻的格；
 * 大力士投掷 = 两人中间隔的那一格。
 */
const DIR_NAME_TO_KEY = {
    '上': 'up', '下': 'down', '左': 'left', '右': 'right',
    '左上': 'up_left', '右上': 'up_right', '左下': 'down_left', '右下': 'down_right'
};
const KEY_SUFFIX_TO_DIR = {
    up: 'up', down: 'down', left: 'left', right: 'right',
    'up-left': 'up_left', 'up-right': 'up_right',
    'down-left': 'down_left', 'down-right': 'down_right'
};

function inferDirection(entry) {
    const key = String(entry.key || '');
    const name = String(entry.name || '');
    const suffix = key.includes('@') ? key.split('@')[1] : '';
    if (suffix && KEY_SUFFIX_TO_DIR[suffix]) return KEY_SUFFIX_TO_DIR[suffix];
    const m = name.match(/攻击向(左上|右上|左下|右下|上|下|左|右)/) || name.match(/朝(左上|右上|左下|右下|上|下|左|右)/);
    if (m && DIR_NAME_TO_KEY[m[1]]) return DIR_NAME_TO_KEY[m[1]];
    if (/横向/.test(name)) return 'right';
    if (/纵向/.test(name)) return 'down';
    if (/左上—右下/.test(name)) return 'down_right';
    if (/右上—左下/.test(name)) return 'down_left';
    return '';
}

function inferEyeCells(entry) {
    const units = entry.unitCells || [];
    const keyOf = c => c.row + ',' + c.col;
    const inUnits = (r, c) => units.some(u => u.row === r && u.col === c);

    if (units.length === 3) {
        // 1) 2×2 缺角（斜向楔形）：缺的那角就是阵眼
        const rows = units.map(c => c.row), cols = units.map(c => c.col);
        const minR = Math.min(...rows), maxR = Math.max(...rows);
        const minC = Math.min(...cols), maxC = Math.max(...cols);
        if (maxR - minR === 1 && maxC - minC === 1) {
            const missing = [];
            for (let r = minR; r <= maxR; r++) {
                for (let c = minC; c <= maxC; c++) if (!inUnits(r, c)) missing.push({ row: r, col: c });
            }
            if (missing.length === 1) return missing;
        }
        // 2) 阵眼制：与全部 3 个单位 4 邻相邻的格（正交楔形 / 骑士矢型）
        const candidates = [];
        const seen = new Set();
        for (const u of units) {
            for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
                const r = u.row + dr, c = u.col + dc;
                if (inUnits(r, c)) continue;
                const k = r + ',' + c;
                if (seen.has(k)) continue;
                seen.add(k);
                candidates.push({ row: r, col: c });
            }
        }
        const eyes = candidates.filter(cell => units.every(u => Math.abs(u.row - cell.row) + Math.abs(u.col - cell.col) === 1));
        if (eyes.length === 1) return eyes;
    }

    if (units.length === 2) {
        // 大力士投掷：两人同行/同列、中间隔 1 格 → 中间那格是阵眼
        const [a, b] = units;
        if (a.row === b.row && Math.abs(a.col - b.col) === 2) return [{ row: a.row, col: (a.col + b.col) / 2 }];
        if (a.col === b.col && Math.abs(a.row - b.row) === 2) return [{ row: (a.row + b.row) / 2, col: a.col }];
    }
    return [];
}

/** 生成 catalog（阵型目录 + 单位目录） */
function buildCatalog(entries) {
    const formations = entries.map(entry => ({
        id: entry.key,
        label: entry.name,
        unitTypes: entry.unitTypes,
        direction: inferDirection(entry) || undefined
    }));
    const units = Object.keys(UNITS_JSON)
        .filter(id => id !== '_comment')
        .map(id => ({ id, label: (UNITS_JSON[id] && UNITS_JSON[id].name) || id }));
    return {
        version: 1,
        generatedAt: new Date().toISOString(),
        source:
            'tools/gen_formation_examples.js 生成：用 tests/headless_smoke.js 的无头沙箱按 index.html 顺序加载主游戏脚本，' +
            '逐个阵型摆真实单位并调用引擎自己的阵型检测/攻击格函数读取；布阵偏移来自 data/formations.json，' +
            '攻击格来源写在每个条目的 description 里。',
        units,
        formations
    };
}

/** 组 v3 文档：createDoc + addFormation（含方向/阵眼）+ setCells + setFormationType + addLink */
function buildDoc(gridWidth, gridHeight, catalog, entries) {
    const doc = F.createDoc(gridWidth, gridHeight, catalog);
    for (const entry of entries) {
        const direction = inferDirection(entry);
        // 阵眼与攻击格互斥：若引擎的攻击框本身就覆盖阵眼（战斧/健壮民夫楔形的 1×2 框），
        // 保留攻击格（引擎真值优先），不把这一格改标成阵眼
        const eyeCells = inferEyeCells(entry).filter(eye =>
            !(entry.attackCells || []).some(a => a.row === eye.row && a.col === eye.col)
        );
        const formation = F.addFormation(doc, {
            id: entry.key,
            name: entry.name,
            description: entry.description,
            unitType: entry.unitType,
            direction
        });
        F.setCells(formation, F.CELL_UNIT, entry.unitCells);
        F.setCells(formation, F.CELL_ATTACK, entry.attackCells);
        if (eyeCells.length) F.setCells(formation, F.CELL_EYE, eyeCells);
        F.setFormationType(formation, entry.key, entry.name);
        for (const link of entry.links || []) {
            F.addLink(formation, link.from, link.to);
        }
    }
    return doc;
}

/* ───────────────────────── 覆盖率输出 ───────────────────────── */

/** 终端显示宽度（中文按 2 列算） */
function displayWidth(text) {
    let width = 0;
    for (const char of String(text)) {
        width += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(char) ? 2 : 1;
    }
    return width;
}

function padColumn(text, width) {
    const value = String(text);
    return value + ' '.repeat(Math.max(0, width - displayWidth(value)));
}

/** 超宽单元格按显示宽度截断（表格不破相），完整内容仍在其它输出段落里 */
function clipColumn(text, width) {
    const value = String(text);
    if (displayWidth(value) <= width) return value;
    let out = '';
    let used = 0;
    for (const char of value) {
        const charWidth = displayWidth(char);
        if (used + charWidth > width - 1) break;
        out += char;
        used += charWidth;
    }
    return out + '…';
}

function printCoverage(entries, failures, skips, meta) {
    console.log('\n── 覆盖率表 ──');
    const columns = [
        { title: '阵型', width: 40 },
        { title: '变体数', width: 8 },
        { title: '攻击格来源函数', width: 56 },
        { title: '攻击格数量', width: 14 },
        { title: '结果 / 失败或跳过原因', width: 40 }
    ];
    console.log(columns.map(c => padColumn(c.title, c.width)).join('│ '));
    console.log(columns.map(c => '─'.repeat(c.width)).join('┼─'));

    for (const groupKey of Object.keys(GROUPS)) {
        const group = GROUPS[groupKey];
        const groupEntries = entries.filter(entry => entry.groupKey === groupKey);
        const groupFailures = failures.filter(failure => failure.groupKey === groupKey);
        const groupSkips = skips.filter(skip => skip.groupKey === groupKey);
        if (!groupEntries.length && !groupFailures.length && !groupSkips.length) continue;
        const counts = groupEntries.map(entry => entry.attackCells.length);
        let countText = '';
        if (counts.length) {
            const unique = [...new Set(counts)];
            countText = unique.length === 1 ? `${unique[0]} × ${counts.length}` : unique.join(' / ');
        }
        let status = '';
        if (groupFailures.length) status = `失败：${groupFailures[0].error}`;
        else if (groupSkips.length) status = `跳过：${groupSkips[0].reason}`;
        else if (counts.every(count => count === 0)) status = '仅站位（无阵型攻击格）';
        else status = '成功';
        const rowCells = [
            group.label,
            String(groupEntries.length + groupFailures.length + groupSkips.length),
            group.source,
            countText || '—',
            status
        ];
        console.log(rowCells.map((text, index) => padColumn(clipColumn(text, columns[index].width), columns[index].width)).join('│ '));
    }

    console.log('\n── 未覆盖 / 跳过（附原因） ──');
    for (const line of meta.skipped) console.log(`  · ${line}`);
    if (skips.length) {
        for (const skip of skips) console.log(`  · ${skip.key}：${skip.reason}`);
    }
    if (meta.probes.length) {
        console.log('\n── 额外验证 ──');
        for (const line of meta.probes) console.log(`  · ${line}`);
    }
    if (failures.length) {
        console.log('\n── 失败明细 ──');
        for (const failure of failures) console.log(`  ❌ ${failure.key}：${failure.error}`);
    } else {
        console.log('\n失败：无（计划内的条目都按预期生成；跳过项只包含引擎确实做不到的阵型）');
    }
}

/**
 * 让生成结果可重复运行（幂等）：若与已有文件相比除 generatedAt 外完全一致，
 * 就沿用旧时间戳，避免每次重跑都制造“文件已改”的噪声。
 */
function stableGeneratedAt(targetPath, value) {
    const fallback = value.generatedAt;
    try {
        if (!fs.existsSync(targetPath)) return fallback;
        const oldValue = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
        const strip = obj => {
            const copy = JSON.parse(JSON.stringify(obj));
            delete copy.generatedAt;
            return JSON.stringify(copy);
        };
        return strip(oldValue) === strip(value) ? oldValue.generatedAt : fallback;
    } catch (error) {
        return fallback;
    }
}

/* ───────────────────────── 主流程 ───────────────────────── */

function main() {
    console.log('═══ 从主游戏引擎生成阵型攻击范围示例 ═══');
    console.log(`引擎脚本：index.html 的 ${ENGINE.scripts.length} 个 <script>（tests/headless_smoke.boot 无头加载）`);
    const dataVariantCount = Object.keys(FORMATIONS_JSON)
        .filter(key => key !== '_comment')
        .reduce((sum, key) => sum + (FORMATIONS_JSON[key].variants || []).length, 0);
    console.log(`data/formations.json：${Object.keys(FORMATIONS_JSON).filter(key => key !== '_comment').length} 类阵型 / ${dataVariantCount} 个布阵变体`);
    console.log(`内部计算网格：${ENGINE_GRID}×${ENGINE_GRID}（平地、无地形障碍；无头测试局）\n`);

    const candidates = buildCandidateList();
    const rawEntries = [];
    const failures = [];
    const skips = [];
    for (const candidate of candidates) {
        try {
            const entry = candidate.build();
            if (!entry) throw new Error('构建器返回空');
            if (!entry.unitType) throw new Error('缺少 unitType');
            entry.key = entry.key || candidate.key;
            entry.groupKey = entry.groupKey || candidate.groupKey;
            rawEntries.push(entry);
        } catch (error) {
            if (candidate.expectedSkip) {
                skips.push({ key: candidate.key, groupKey: candidate.groupKey, reason: error.message });
            } else {
                failures.push({ key: candidate.key, groupKey: candidate.groupKey, error: error.message });
            }
        }
    }

    const { gridWidth, gridHeight, warnings } = normalizeEntries(rawEntries);
    for (const warning of warnings) console.log(`⚠ ${warning}`);

    // 额外验证：剑兵 4 种斜向组合
    const swordProbe = probeSwordDiagonalCombos();
    const probes = [
        `剑兵传统阵斜向组合：4 种摆法中被 findSwordWarriorFormationGroups 检出 ` +
        `${swordProbe.results.filter(r => r.detected).length} 种，归一化后只有 ${swordProbe.uniqueGeometries} 种不同攻击框` +
        '（主/副对角线，已由布阵变体 @0/@1 覆盖；另外 2 种是同一对角线的平移等价摆法，不重复出条目）。',
        '骑士矢型阵：主游戏 isInReverseWedgeFormation 只接受 4 个主向（阵眼 4 邻缺一侧的反向），' +
        'data/formations.json 只给上/下两向，左/右向已按同一规则用引擎构造补齐；8 向是 RTS 版行为，未收录。'
    ];
    const skipped = [
        '大力士传统阵（FormationManager.checkStrongmanFormations）：在 checkAllFormations 中被注释禁用' +
        '（注释：已禁用，使用斜向格斗阵型替代），故未生成。',
        '六芒星魔法阵（FormationManager.checkHexagramFormation）：属于魔法阵（需要特定单位环列/地形），' +
        '不产生“阵型攻击格”，不在本次范围内。',
        '象兵 / 床弩等多格单位：不参与上述阵型，未纳入。',
        '地形相关限制：示例统一用平地（height=0、无水域），引擎的“同高度/不在水中”校验只做通过性验证，' +
        '不生成依赖地形的变体。'
    ];

    // 写文件
    const catalog = buildCatalog(rawEntries);
    const doc = buildDoc(gridWidth, gridHeight, catalog, rawEntries);
    const docErrors = F.validate(doc);
    if (docErrors.length) {
        console.error('\n生成的文档没通过 F.validate：');
        for (const error of docErrors) console.error(`  ❌ ${error}`);
        process.exitCode = 1;
        return;
    }
    const serialized = F.serialize(doc);

    // 幂等：除 generatedAt 外内容不变时沿用旧时间戳（连续重跑文件字节一致）
    catalog.generatedAt = stableGeneratedAt(CATALOG_PATH, catalog);
    serialized.generatedAt = stableGeneratedAt(EXAMPLES_PATH, serialized);

    fs.mkdirSync(EXAMPLES_DIR, { recursive: true });
    fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2) + '\n', 'utf8');
    fs.writeFileSync(EXAMPLES_PATH, JSON.stringify(serialized, null, 2) + '\n', 'utf8');

    // 再读回来校验一遍（反序列化 + 校验），保证落盘文件可用
    const reloaded = F.deserialize(fs.readFileSync(EXAMPLES_PATH, 'utf8'));
    const reloadErrors = F.validate(reloaded);
    if (reloadErrors.length) {
        console.error('\n落盘文件回读校验失败：');
        for (const error of reloadErrors) console.error(`  ❌ ${error}`);
        process.exitCode = 1;
        return;
    }

    printCoverage(rawEntries, failures, skips, { probes, skipped });

    const totalUnits = serialized.formations.reduce((sum, item) => sum + item.unitCount, 0);
    const totalAttacks = serialized.formations.reduce((sum, item) => sum + item.attackCount, 0);
    const totalLinks = serialized.formations.reduce((sum, item) => sum + item.links.length, 0);
    const withAttack = serialized.formations.filter(item => item.attackCount > 0).length;

    console.log('\n── 输出 ──');
    console.log(`  ${path.relative(ROOT, CATALOG_PATH)}  （${catalog.formations.length} 个阵型变体、${catalog.units.length} 个单位）`);
    console.log(`  ${path.relative(ROOT, EXAMPLES_PATH)}  （v${serialized.version}，${serialized.formations.length} 个条目）`);
    console.log(`  网格 ${serialized.grid.width}×${serialized.grid.height}，单位格 ${totalUnits} 个，攻击格 ${totalAttacks} 个，连线 ${totalLinks} 条`);
    console.log(`  有攻击格 ${withAttack} 条 / 仅站位 ${serialized.formations.length - withAttack} 条 / 跳过 ${skips.length} 条`);
    console.log('  catalog 与文档条目的 formationType 一一对应，F.deserialize + F.validate = 0 错误');

    if (failures.length) process.exitCode = 1;
}

main();
