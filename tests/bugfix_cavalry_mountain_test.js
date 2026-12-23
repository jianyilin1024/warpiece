#!/usr/bin/env node
/**
 * bugfix_cavalry_mountain_test.js — 「轻骑兵无法进入山脉格」全路径专项回归（2026-12-22）
 *
 * 规则（既有设计 + 用户 2026-12-22 明确要求）：
 *   - 轻骑兵 `cavalry` 不能进入 terrainType === 'mountain' 的格子（低山/中山/高山同属 mountain）；
 *   - 只限制“进入”：从山脉格离开、原地转向、骑射/近战形态切换（MODE 不移动）均不受限；
 *   - 只针对 `cavalry`：骑士 `knight` / 骑士学徒 `knight_apprentice` / 其它兵种不受误伤；
 *   - 所有移动入口与在线权威、AI 模拟器必须同一判定，拒绝时零副作用（AP/位置/朝向/计步/动画/意图/事件）。
 *
 * 覆盖：
 *   C1 客户端单步 movePiece：拒绝进山且零副作用；合法平原仍可走；helper 判定只对 cavalry 生效
 *   C2 滚动地图列包装：左右边界 ncol 包装后的目标格仍按真实格判山
 *   C3 从山脉离开 / 在山上或山边转向不受限（只限制“进入”）
 *   C4 框选 batchMovePieces 全有或全无：任一 cavalry 目标为山 → 整组拒绝；合法整组照常；其它兵种可进山
 *   C5 其它兵种单步进山不误伤；轻骑兵骑射形态（cavalryMode=archer）仍不能进山
 *   C6 键盘入口 handleKeyPress / handleBatchKeyPress / handleDirectionChange 走同一规则
 *   C7 联机权威客户端发送前拦截：被拒的山脉移动不广播 move_piece、不发送 move/moveGroup 意图、不播动画
 *   S1 权威引擎 move：拒绝 illegal_move，重复提交幂等零副作用；合法平原仍可走
 *   S2 权威引擎 moveGroup：整组全有或全无；合法整组/非骑兵进山正常
 *   S3 权威引擎 rotate/骑射形态/从山脉离开：转向与 MODE 不移动，进山仍被拒
 *   P1 AI 模拟器（Python）：get_reachable_cells/can_move_to/move_unit 对 cavalry 排除 mountain；
 *      ROTATE/MODE 仍允许且不移动；knight 可进山；bridge 模式与纯 Python 一致；TacticalAI/ai_bridge 不会发出该类 MOVE
 */
'use strict';

const H = require('./headless_smoke');
const { sandbox } = H.boot();
const gv = expr => H.globalValue(sandbox, expr);
const { AuthoritativeMatch } = require('../server/engine/match');
const { spawnSync } = require('child_process');
const path = require('path');

const Unit = gv('Unit');
const MovementManager = gv('MovementManager');
const KnightManager = gv('KnightManager');
const KeyboardHandler = gv('KeyboardHandler');

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const d = await fn();
        passed++;
        console.log(`  OK    ${name}${d ? ' — ' + d : ''}`);
    } catch (e) {
        failed++;
        console.log(`  FAIL  ${name} — ${e.message}`);
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

/* ───────────────────────── 客户端无头夹具 ───────────────────────── */

let idSeq = 0;
function makeClientGame(apStart = 8) {
    const game = H.makeUnitGame(sandbox);
    let ap = apStart;
    game.isServerMode = false;
    game.isOnlineMode = false;
    game.authorityMode = false;
    game.chargeForwardActive = false;
    game.scrollingMap = false;
    game.ncol = c => ((c % game.gridSizeX) + game.gridSizeX) % game.gridSizeX;
    game.playerManager = {
        currentPlayerId: 1,
        players: { 1: { units: [] }, 2: { units: [] } },
        getActionPoints: () => ap,
        setActionPoints: (pid, v) => { ap = v; },
        consumeActionPoints: (pid, cost) => { if (ap < cost) return false; ap -= cost; return true; },
        getGold: () => 0
    };
    game.getAP = () => ap;
    game.gridManager = {
        getCellData: (r, c) => (game.cellData[r] && game.cellData[r][c]) || null,
        isValidPosition: (r, c) => r >= 0 && r < game.gridSizeY && c >= 0 && c < game.gridSizeX,
        // 与真实 GridManager 同一通过性规则：只看高度差 |Δh| ≤ 1，地形类型不封锁。
        // 这样“骑兵进山被拒”只能来自骑兵山脉规则，而不是高度差/其它地形规则。
        isTerrainPassable: (cellData, fromCellData) => {
            if (!cellData) return true;
            if (fromCellData) {
                const diff = (cellData.height || 0) - (fromCellData.height || 0);
                if (diff > 1 || diff < -1) return false;
            }
            return true;
        }
    };
    game.structureManager = { isPositionInTrainingCamp: () => false, getBase: () => null };
    game.knightManager = new KnightManager(game);
    game.movementManager = new MovementManager(game);
    game.keyboardHandler = new KeyboardHandler(game);
    game.fogOfWarManager = { updateFog() {} };
    game.directionArrowManager = { createDirectionArrow() {} };
    game.unitRegistry = { getAll: () => game.pieces };
    game.battleManager = null;
    game.spearmanManager = null;
    game.swordWarriorManager = null;
    game.formationManager = null;
    game.checkForAttacks = () => {};
    game.checkGameEnd = () => false;
    game.willBeAttacked = () => false;
    game.updateGameInfo = () => {};
    game.selectedPiece = null;
    game.selectedPieces = [];
    game.pieces = [];
    game.mouseHandler = { updateSelectedUnitsAttackIndicators() {} };
    game.selectionManager = {
        getSelectedUnits: () => (game.selectedPieces.length ? game.selectedPieces.slice() : [])
    };

    // 计数 slidePiece：被拒的移动必须一次动画都不播
    game.slideCalls = 0;
    const origSlide = game.movementManager.slidePiece.bind(game.movementManager);
    game.movementManager.slidePiece = (...args) => { game.slideCalls++; return origSlide(...args); };
    return game;
}

function setMountain(game, row, col, height = 1) {
    game.cellData[row][col] = { terrainType: 'mountain', height, states: [] };
}
function setPlains(game, row, col, height = 0) {
    game.cellData[row][col] = { terrainType: 'plains', height, states: [] };
}

function put(game, type, row, col, direction = 'right', player = 1, extra = {}) {
    const p = new Unit(player, row, col, type);
    p.id = `t_${type}_${row}_${col}_${++idSeq}`;
    p.direction = direction;
    p.cavalryMode = 'melee';
    Object.assign(p, extra);
    game.grid[row][col] = p;
    game.pieces.push(p);
    return p;
}

function snap(game, p) {
    return {
        row: p.row, col: p.col, dir: p.direction,
        moves: game.movementManager.getPieceMoves(p.id),
        moved: game.movementManager.movedPieces.has(p.id),
        ap: game.getAP(),
        slide: game.slideCalls,
        hasMoved: game.movementManager.hasMovedPiece
    };
}
function at(s, row, col, dir, moves, ap, label) {
    const tag = label ? `[${label}] ` : '';
    assert(s.row === row && s.col === col, `${tag}位置应为 (${row},${col})，实际 (${s.row},${s.col})`);
    assert(s.dir === dir, `${tag}朝向应为 ${dir}，实际 ${s.dir}`);
    if (moves !== undefined) assert(s.moves === moves, `${tag}计步应为 ${moves}，实际 ${s.moves}`);
    if (ap !== undefined) assert(s.ap === ap, `${tag}AP 应为 ${ap}，实际 ${s.ap}`);
}

/* ───────────────────────── 权威引擎夹具 ───────────────────────── */

function newMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    g.playerManager.currentPlayerId = 1;
    g.playerManager.setActionPoints(1, 8);
    return m;
}
function placeMatch(m, type, row, col, player = 1, direction = 'right') {
    const g = m.game;
    assert(g.placePiece(row, col, player, type), `placePiece ${type} @(${row},${col}) 失败`);
    const p = g.grid[row][col];
    p.direction = direction;
    return p;
}
function matchMountain(m, row, col, height = 1) {
    const cell = m.game.cellData[row][col];
    cell.terrainType = 'mountain';
    cell.height = height;
}
function mSnap(g, p) {
    return {
        row: p.row, col: p.col, dir: p.direction,
        moves: g.movementManager.getPieceMoves(p.id),
        moved: g.movementManager.movedPieces.has(p.id),
        ap: g.playerManager.getActionPoints(1),
        hasMoved: g.movementManager.hasMovedPiece
    };
}
function atM(s, row, col, dir, moves, ap, label) {
    at(s, row, col, dir, moves, ap, label || '权威');
}

(async () => {
    console.log('\n「轻骑兵不能进入山脉格」全路径专项回归（2026-12-22）');
    console.log('='.repeat(84));

    await check('C1 单步 movePiece：cavalry→mountain 被拒且 AP/位置/朝向/计步/动画零副作用；合法平原仍可走', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        const cav = put(g, 'cavalry', 3, 3, 'right');
        setMountain(g, 3, 4, 1);
        const knight = put(g, 'knight', 6, 6, 'right');
        g.slideCalls = 0;

        // helper 判定：只对 cavalry 生效，只看 mountain
        assert(mm.isCavalryMountainBlocked(cav, g.cellData[3][4]) === true, 'helper 应判定 cavalry→mountain 被阻');
        assert(mm.isCavalryMountainBlocked(knight, g.cellData[3][4]) === false, 'helper 不应限制 knight');
        assert(mm.isCavalryMountainBlocked(cav, g.cellData[3][3]) === false, 'helper 不应把 plains 判为阻挡');
        assert(mm.isCavalryMountainBlocked(cav, null) === false, 'helper 对 null 格数据应不阻挡');

        mm.movePiece(3, 3, 3, 4);
        at(snap(g, cav), 3, 3, 'right', 0, 8, '被拒');
        assert(g.grid[3][3] === cav && g.grid[3][4] === null, '被拒后 grid 引用被改动');
        assert(!mm.movedPieces.has(cav.id) && mm.hasMovedPiece === false, '被拒后不应记 movedPieces/hasMovedPiece');
        assert(g.slideCalls === 0, '被拒不应播放滑动动画，实际 ' + g.slideCalls);
        at(snap(g, knight), 6, 6, 'right', 0, 8, '旁观 knight');

        // 合法平原：照常可走并扣首次移动 1 AP
        setPlains(g, 3, 4, 0);
        mm.movePiece(3, 3, 3, 4);
        at(snap(g, cav), 3, 4, 'right', 1, 7, '合法平原');
        assert(g.grid[3][4] === cav && g.grid[3][3] === null, '合法移动后 grid 不对');
        assert(mm.movedPieces.has(cav.id) && mm.hasMovedPiece === true, '合法移动后应记 movedPieces/hasMovedPiece');
        assert(g.slideCalls === 1, '合法移动应播 1 次动画，实际 ' + g.slideCalls);
        return 'cavalry→山 0 动画/0 扣点/0 位移/0 计步；helper 仅 cavalry；改平原后正常移动 AP8→7';
    });

    await check('C2 滚动地图列包装：左右边界 ncol 后的真实目标格是山 → 仍被拒；改平原后可跨边界移动', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        g.scrollingMap = true;
        const left = put(g, 'cavalry', 3, 0, 'left');
        setMountain(g, 3, 9, 1); // 左边界向左 → 包装到第 9 列（山）
        mm.movePiece(3, 0, 3, -1);
        at(snap(g, left), 3, 0, 'left', 0, 8, '左边界');
        assert(g.grid[3][9] === null, '被拒后包装目标格不应出现单位');
        assert(g.slideCalls === 0, '左边界被拒不应播动画');

        const right = put(g, 'cavalry', 5, 9, 'right');
        setMountain(g, 5, 0, 1); // 右边界向右 → 包装到第 0 列（山）
        mm.movePiece(5, 9, 5, 10);
        at(snap(g, right), 5, 9, 'right', 0, 8, '右边界');
        assert(g.grid[5][0] === null, '右边界被拒后包装目标格不应出现单位');

        // 包装目标是平原：正常跨边界
        setPlains(g, 3, 9, 0);
        mm.movePiece(3, 0, 3, -1);
        // 2026-12-23 scroll-wrap：跨左边界向左走，朝向应为 left（旧实现用 adjustedToCol-fromCol=9 → 误判 right）
        at(snap(g, left), 3, 9, 'left', 1, 7, '左边界合法');
        assert(g.grid[3][9] === left && g.grid[3][0] === null, '跨边界合法移动后 grid 不对');
        assert(g.slideCalls === 1, '跨边界合法移动应播 1 次动画');
        return '左(-1→9)/右(10→0) 包装目标为山均拒；改平原后跨边界移动成功 AP8→7';
    });

    await check('C3 只限制“进入”：从山脉离开、在山上/山边原地转向均允许；转向后进山仍被拒', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        // 已在山上的 cavalry（旧存档/特殊效果）：可转向、可离开
        const onMtn = put(g, 'cavalry', 4, 4, 'right');
        setMountain(g, 4, 4, 1);
        setPlains(g, 4, 5, 0);
        g.selectedPiece = { row: 4, col: 4, id: onMtn.id };
        g.keyboardHandler.handleDirectionChange('up');
        assert(onMtn.direction === 'up', '山上原地转向应允许，实际 ' + onMtn.direction);
        at(snap(g, onMtn), 4, 4, 'up', 1, 7, '山上转向');
        assert(g.grid[4][4] === onMtn, '转向不应移动位置');

        mm.movePiece(4, 4, 4, 5); // 山→平原：允许离开
        at(snap(g, onMtn), 4, 5, 'right', 2, 7, '离开山脉');
        assert(g.grid[4][5] === onMtn && g.grid[4][4] === null, '离开山脉后 grid 不对');

        // 山边的 cavalry 可以原地转向面向山（不移动）；但真正移动进山仍被拒
        const beside = put(g, 'cavalry', 6, 4, 'up');
        setMountain(g, 6, 5, 1);
        g.selectedPiece = { row: 6, col: 4, id: beside.id };
        g.keyboardHandler.handleDirectionChange('right');
        assert(beside.direction === 'right', '山边转向面向山应允许，实际 ' + beside.direction);
        at(snap(g, beside), 6, 4, 'right', 1, 6, '山边转向');
        g.slideCalls = 0;
        mm.movePiece(6, 4, 6, 5);
        at(snap(g, beside), 6, 4, 'right', 1, 6, '转向后进山');
        assert(g.slideCalls === 0 && g.grid[6][5] === null, '转向后进山仍应被拒且无动画');
        return '山上转向/离开成功；山边转向面向山成功（AP/计步正常）；随后进山仍被拒零副作用';
    });

    await check('C4 框选 batchMovePieces 全有或全无：任一 cavalry 目标为山 → 整组拒绝；合法整组照常', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        const cavA = put(g, 'cavalry', 2, 2, 'right');
        const cavB = put(g, 'cavalry', 4, 2, 'right');
        const civ = put(g, 'civilian', 6, 2, 'right');
        setMountain(g, 4, 3, 1); // 只有 cavB 的目标格是山
        g.slideCalls = 0;

        // 顺序 1：cavalry 在前、平民夹中间
        g.selectedPieces = [cavA, civ, cavB];
        mm.batchMovePieces(0, 1);
        at(snap(g, cavA), 2, 2, 'right', 0, 8, '顺序1 cavA');
        at(snap(g, civ), 6, 2, 'right', 0, 8, '顺序1 civ');
        at(snap(g, cavB), 4, 2, 'right', 0, 8, '顺序1 cavB');
        assert(g.slideCalls === 0, '整组被拒不应播动画，实际 ' + g.slideCalls);
        assert(!mm.hasMovedPiece && mm.movedPieces.size === 0, '整组被拒不应记 movedPieces/hasMovedPiece');
        assert(g.grid[2][3] === null && g.grid[4][3] === null && g.grid[6][3] === null, '整组被拒后目标格不应出现单位');
        assert(g.grid[2][2] === cavA && g.grid[4][2] === cavB && g.grid[6][2] === civ, '整组被拒后原位置被改动');

        // 顺序 2：cavalry 在最后（避免“只有领头被检查”的假通过）
        g.selectedPieces = [civ, cavA, cavB];
        mm.batchMovePieces(0, 1);
        at(snap(g, cavA), 2, 2, 'right', 0, 8, '顺序2 cavA');
        at(snap(g, civ), 6, 2, 'right', 0, 8, '顺序2 civ');
        at(snap(g, cavB), 4, 2, 'right', 0, 8, '顺序2 cavB');
        assert(g.slideCalls === 0, '顺序2 被拒仍不应有动画');

        // 合法整组：清掉山 → 三人各自首移 1 AP，共 3 AP
        setPlains(g, 4, 3, 0);
        g.selectedPieces = [cavA, civ, cavB];
        mm.batchMovePieces(0, 1);
        at(snap(g, cavA), 2, 3, 'right', 1, 5, '合法 cavA');
        at(snap(g, civ), 6, 3, 'right', 1, 5, '合法 civ');
        at(snap(g, cavB), 4, 3, 'right', 1, 5, '合法 cavB');
        assert(g.slideCalls === 3, '合法整组应播 3 次动画，实际 ' + g.slideCalls);
        return '含任一 cavalry 目标为山的混合组（两种顺序）全拒：0 动画/0 扣点/0 位移；改平原后整组成功 AP8→5';
    });

    await check('C5 其它兵种进山不受误伤；轻骑兵骑射形态（archer）仍不能进山', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        // 单步：knight / civilian / archer / knight_apprentice 进山（高度 0→1 合法）均应成功
        const knight = put(g, 'knight', 2, 2, 'right');
        const civ = put(g, 'civilian', 4, 2, 'right');
        const archer = put(g, 'archer', 6, 2, 'right');
        const apprentice = put(g, 'knight_apprentice', 8, 2, 'right');
        for (const r of [2, 4, 6, 8]) setMountain(g, r, 3, 1);
        mm.movePiece(2, 2, 2, 3);
        mm.movePiece(4, 2, 4, 3);
        mm.movePiece(6, 2, 6, 3);
        mm.movePiece(8, 2, 8, 3);
        at(snap(g, knight), 2, 3, 'right', 1, 4, 'knight 进山');
        at(snap(g, civ), 4, 3, 'right', 1, 4, 'civilian 进山');
        at(snap(g, archer), 6, 3, 'right', 1, 4, 'archer 进山');
        at(snap(g, apprentice), 8, 3, 'right', 1, 4, 'knight_apprentice 进山');
        assert(g.slideCalls === 4, '四个非骑兵合法进山应各播 1 次动画，实际 ' + g.slideCalls);

        // 轻骑兵骑射形态：进山仍被拒；平原照常可走
        const cavArcher = put(g, 'cavalry', 1, 4, 'right', 1, { cavalryMode: 'archer' });
        setMountain(g, 1, 5, 1);
        g.slideCalls = 0;
        mm.movePiece(1, 4, 1, 5);
        at(snap(g, cavArcher), 1, 4, 'right', 0, 4, 'cavalry(archer) 进山');
        assert(g.slideCalls === 0, '骑射形态进山被拒不应有动画');
        setPlains(g, 1, 5, 0);
        mm.movePiece(1, 4, 1, 5);
        at(snap(g, cavArcher), 1, 5, 'right', 1, 3, 'cavalry(archer) 平原');
        assert(cavArcher.cavalryMode === 'archer', '移动不应改变骑兵形态');
        return 'knight/civilian/archer/knight_apprentice 进山均成功（AP8→4）；cavalry archer 进山仍拒、平原可走';
    });

    await check('C6 键盘入口：handleKeyPress 单步 / handleBatchKeyPress 批量 / handleDirectionChange 均走同一规则', () => {
        const g = makeClientGame(8);
        const cav = put(g, 'cavalry', 3, 3, 'right');
        setMountain(g, 3, 4, 1);
        g.selectedPiece = { row: 3, col: 3, id: cav.id };
        g.slideCalls = 0;
        g.keyboardHandler.handleKeyPress('d');
        at(snap(g, cav), 3, 3, 'right', 0, 8, '键盘单步');
        assert(g.slideCalls === 0, '键盘单步被拒不应有动画');
        setPlains(g, 3, 4, 0);
        g.keyboardHandler.handleKeyPress('d');
        at(snap(g, cav), 3, 4, 'right', 1, 7, '键盘单步合法');
        assert(g.slideCalls === 1, '键盘单步合法应播 1 次动画');

        // 键盘批量：任一 cavalry 目标为山 → 整组拒绝
        const g2 = makeClientGame(8);
        const cav2 = put(g2, 'cavalry', 2, 2, 'right');
        const civ2 = put(g2, 'civilian', 4, 2, 'right');
        setMountain(g2, 2, 3, 1);
        g2.selectedPieces = [cav2, civ2];
        g2.slideCalls = 0;
        g2.keyboardHandler.handleBatchKeyPress('d');
        at(snap(g2, cav2), 2, 2, 'right', 0, 8, '键盘批量 cav');
        at(snap(g2, civ2), 4, 2, 'right', 0, 8, '键盘批量 civ');
        assert(g2.slideCalls === 0, '键盘批量被拒不应有动画');

        // 键盘转向（Ctrl+方向）：山上的 cavalry 可原地转向
        const g3 = makeClientGame(8);
        const cav3 = put(g3, 'cavalry', 5, 5, 'right');
        setMountain(g3, 5, 5, 1);
        g3.selectedPiece = { row: 5, col: 5, id: cav3.id };
        g3.keyboardHandler.handleDirectionChange('down');
        assert(cav3.direction === 'down' && cav3.row === 5 && cav3.col === 5, '山上键盘转向应成功且不移动');
        at(snap(g3, cav3), 5, 5, 'down', 1, 7, '键盘转向');
        return 'WASD 单步/批量被拒零副作用；平原单步成功；山上键盘转向成功不移动';
    });

    await check('C7 联机权威客户端发送前拦截：被拒山脉移动不广播/不发意图/不播动画；合法批量才发 moveGroup', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        g.isOnlineMode = true;
        g.authorityMode = true;
        g.broadcasts = [];
        g.intents = [];
        g.onlineSync = {
            _receiving: false,
            _suppressMoveIntents: false,
            // 与真实 OnlineSyncManager.broadcast 相同的抑制规则：批量移动已合并成 moveGroup，
            // 逐单位 slidePiece 触发的 move_piece 不再重复上报。
            broadcast(op, data) {
                if (op === 'move_piece' && this._suppressMoveIntents) return;
                g.broadcasts.push({ op, data });
            }
        };
        g.onlineBattle = {
            connected: true,
            sendIntent(intent) { g.intents.push(intent); }
        };
        const cav = put(g, 'cavalry', 3, 3, 'right');
        const civ = put(g, 'civilian', 5, 3, 'right');
        setMountain(g, 3, 4, 1);
        g.slideCalls = 0;

        // 单步进山：本地 movePiece 直接拦截，不 slide、不 broadcast move_piece、不发 move 意图
        mm.movePiece(3, 3, 3, 4);
        at(snap(g, cav), 3, 3, 'right', 0, 8, '在线单步');
        assert(g.slideCalls === 0 && g.broadcasts.length === 0 && g.intents.length === 0,
            `在线单步被拒不应有任何广播/意图/动画：slide=${g.slideCalls} bc=${q(g.broadcasts)} intents=${q(g.intents)}`);

        // 批量含 cavalry→山：整组拒绝，不发 moveGroup
        g.selectedPieces = [cav, civ];
        mm.batchMovePieces(0, 1);
        at(snap(g, cav), 3, 3, 'right', 0, 8, '在线批量 cav');
        at(snap(g, civ), 5, 3, 'right', 0, 8, '在线批量 civ');
        assert(g.slideCalls === 0 && g.broadcasts.length === 0 && g.intents.length === 0,
            '在线批量被拒不应发 moveGroup/broadcast：' + q(g.intents));

        // 合法批量（改平原）：只发一条 moveGroup（2 步），逐单位 move_piece 被抑制
        setPlains(g, 3, 4, 0);
        g.selectedPieces = [cav, civ];
        mm.batchMovePieces(0, 1);
        assert(g.intents.length === 1 && g.intents[0].type === 'moveGroup' && g.intents[0].moves.length === 2,
            '合法批量应只发 1 条 moveGroup(2 步)：' + q(g.intents));
        assert(g.broadcasts.length === 0, '批量移动期间逐单位 move_piece 广播应被抑制：' + q(g.broadcasts));
        at(snap(g, cav), 3, 4, 'right', 1, 6, '在线合法 cav');
        at(snap(g, civ), 5, 4, 'right', 1, 6, '在线合法 civ');
        return '单步/批量进山：0 动画/0 广播/0 意图；改平原后仅 1 条 moveGroup(2 步)、AP8→6';
    });

    /* ───────────────────────── 权威引擎 ───────────────────────── */

    await check('S1 权威 move：轻骑兵进山被拒 illegal_move 且重复提交幂等零副作用；合法平原仍可走', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const cav = placeMatch(m, 'cavalry', 20, 10, 1, 'right');
            matchMountain(m, 20, 11, 1);
            const before = mSnap(g, cav);

            for (let i = 0; i < 3; i++) {
                const r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 10 }, to: { row: 20, col: 11 } });
                assert(!r.ok && r.code === 'illegal_move', `第 ${i + 1} 次进山应被拒 illegal_move：` + q({ ok: r.ok, code: r.code, err: r.error }));
                assert(/轻骑兵|山脉/.test(r.error || ''), '拒绝原因应明确提到轻骑兵/山脉：' + r.error);
                assert(Array.isArray(r.events) && r.events.length === 0, '被拒 move 不应产生事件：' + q(r.events));
                assert(r.snapshot && r.snapshot.save, '被拒 move 应回滚快照');
                const after = mSnap(g, cav);
                assert(q(after) === q(before), `第 ${i + 1} 次被拒后状态被改动：${q(before)} → ${q(after)}`);
                assert(g.grid[20][10] === cav && g.grid[20][11] === null, '被拒后 grid 被改动');
                assert(g.unitRegistry.getById(cav.id) === cav && g.movementManager.pieceMoves[cav.id] === undefined,
                    '被拒后不应写 pieceMoves');
            }

            // 合法平原：正常移动并扣 1 AP（相邻格；上方 (19,10) 是平原）
            const ok = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 10 }, to: { row: 19, col: 10 } });
            assert(ok.ok, '合法平原 move 应成功：' + q({ code: ok.code, err: ok.error }));
            atM(mSnap(g, cav), 19, 10, 'up', 1, 7, '合法平原');
            assert(g.grid[19][10] === cav && g.grid[20][10] === null, '合法移动后 grid 不对');
            assert(ok.events.some(e => e.op === 'move_piece'), '合法移动应产生 move_piece 事件');
            return '3 次重复进山意图全 illegal_move：AP8/位置(20,10)/朝向 right/计步0/事件0 不变；改走平原 (19,10) 成功 AP→7';
        } finally { m.dispose(); }
    });

    await check('S2 权威 moveGroup 全有或全无：任一 cavalry 目标为山 → 整组拒绝；合法整组与 knight 进山正常', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const cav = placeMatch(m, 'cavalry', 10, 10, 1, 'right');
            const civ = placeMatch(m, 'civilian', 12, 10, 1, 'right');
            matchMountain(m, 10, 11, 1);
            const beforeCav = mSnap(g, cav), beforeCiv = mSnap(g, civ);

            // 顺序 1：cavalry 领头
            let r = await m.applyIntent(1, { type: 'moveGroup', moves: [
                { from: { row: 10, col: 10 }, to: { row: 10, col: 11 } },
                { from: { row: 12, col: 10 }, to: { row: 12, col: 11 } }
            ] });
            assert(!r.ok && r.code === 'illegal_move', 'cavalry 领头的含山 moveGroup 应整组拒绝：' + q({ ok: r.ok, code: r.code }));
            assert(r.events.length === 0, '被拒 moveGroup 不应产生事件：' + q(r.events));
            assert(r.snapshot && r.snapshot.save, '被拒 moveGroup 应回滚快照');
            assert(q(mSnap(g, cav)) === q(beforeCav) && q(mSnap(g, civ)) === q(beforeCiv), '被拒 moveGroup 后状态被改动');
            assert(g.grid[10][10] === cav && g.grid[12][10] === civ && g.grid[10][11] === null && g.grid[12][11] === null,
                '被拒 moveGroup 后 grid 被改动');

            // 顺序 2：平民领头、cavalry 在后（防止只检查首项）
            r = await m.applyIntent(1, { type: 'moveGroup', moves: [
                { from: { row: 12, col: 10 }, to: { row: 12, col: 11 } },
                { from: { row: 10, col: 10 }, to: { row: 10, col: 11 } }
            ] });
            assert(!r.ok && r.code === 'illegal_move', '平民领头的含山 moveGroup 应整组拒绝：' + q({ ok: r.ok, code: r.code }));
            assert(r.events.length === 0, '顺序2 被拒 moveGroup 不应产生事件');
            assert(q(mSnap(g, cav)) === q(beforeCav) && q(mSnap(g, civ)) === q(beforeCiv), '顺序2 被拒后状态被改动');
            assert(g.grid[12][11] === null, '顺序2 被拒后平民不应被部分移动');

            // 合法整组：清掉山 → 两人各扣 1 AP
            g.cellData[10][11].terrainType = 'plains';
            g.cellData[10][11].height = 0;
            r = await m.applyIntent(1, { type: 'moveGroup', moves: [
                { from: { row: 10, col: 10 }, to: { row: 10, col: 11 } },
                { from: { row: 12, col: 10 }, to: { row: 12, col: 11 } }
            ] });
            assert(r.ok && r.accepted && r.accepted.moves.length === 2, '合法整组应成功：' + q({ ok: r.ok, code: r.code, acc: r.accepted }));
            atM(mSnap(g, cav), 10, 11, 'right', 1, 6, '合法 cav');
            atM(mSnap(g, civ), 12, 11, 'right', 1, 6, '合法 civ');

            // knight + civilian 整组进山：不应被骑兵规则误伤
            const knight = placeMatch(m, 'knight', 14, 10, 1, 'right');
            const civ2 = placeMatch(m, 'civilian', 16, 10, 1, 'right');
            matchMountain(m, 14, 11, 1);
            matchMountain(m, 16, 11, 1);
            r = await m.applyIntent(1, { type: 'moveGroup', moves: [
                { from: { row: 14, col: 10 }, to: { row: 14, col: 11 } },
                { from: { row: 16, col: 10 }, to: { row: 16, col: 11 } }
            ] });
            assert(r.ok && r.accepted.moves.length === 2, 'knight+civilian 整组进山应成功：' + q({ ok: r.ok, code: r.code, err: r.error }));
            atM(mSnap(g, knight), 14, 11, 'right', 1, 4, 'knight 进山');
            atM(mSnap(g, civ2), 16, 11, 'right', 1, 4, 'civilian 进山');
            return '含 cavalry→山整组（两种顺序）全拒且 0 事件/0 副作用；改平原整组成功 AP8→6；knight+civilian 进山成功 AP→4';
        } finally { m.dispose(); }
    });

    await check('S3 权威 rotate/骑射形态/从山脉离开：转向与 MODE 不移动，进山仍被拒', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const cav = placeMatch(m, 'cavalry', 22, 10, 1, 'right');
            matchMountain(m, 22, 11, 1);

            // 转向（朝上）→ 再转向面向山（right）：均不移动、不进入山
            let r = await m.applyIntent(1, { type: 'rotate', from: { row: 22, col: 10 }, direction: 'up' });
            assert(r.ok, '转向 up 应成功：' + q({ code: r.code, err: r.error }));
            atM(mSnap(g, cav), 22, 10, 'up', 1, 7, 'rotate up');
            r = await m.applyIntent(1, { type: 'rotate', from: { row: 22, col: 10 }, direction: 'right' });
            assert(r.ok, '转向 right（面向山）应成功：' + q({ code: r.code, err: r.error }));
            atM(mSnap(g, cav), 22, 10, 'right', 2, 7, 'rotate right');
            assert(g.grid[22][11] === null, '转向不应把单位放进山格');

            // 面向山后 move 进山：仍被拒，朝向/计步/AP 不变
            const before = mSnap(g, cav);
            r = await m.applyIntent(1, { type: 'move', from: { row: 22, col: 10 }, to: { row: 22, col: 11 } });
            assert(!r.ok && r.code === 'illegal_move', '转向面向山后 move 进山仍应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(mSnap(g, cav)) === q(before) && r.events.length === 0, '被拒后状态/事件不应变化');
            assert(g.grid[22][11] === null && g.grid[22][10] === cav, '被拒后 grid 被改动');

            // 切骑射形态（MODE 不移动）：成功后位置不变；再进山仍被拒；平原可走
            r = await m.applyIntent(1, { type: 'toggleCavalry', from: { row: 22, col: 10 }, mode: 'archer' });
            assert(r.ok, 'toggleCavalry→archer 应成功：' + q({ ok: r.ok, code: r.code, err: r.error }));
            assert(cav.cavalryMode === 'archer', 'cavalryMode 应为 archer，实际 ' + cav.cavalryMode);
            atM(mSnap(g, cav), 22, 10, 'right', 3, 7, 'MODE archer');
            r = await m.applyIntent(1, { type: 'move', from: { row: 22, col: 10 }, to: { row: 22, col: 11 } });
            assert(!r.ok && r.code === 'illegal_move', '骑射形态进山仍应被拒：' + q({ ok: r.ok, code: r.code }));
            atM(mSnap(g, cav), 22, 10, 'right', 3, 7, '骑射进山被拒');
            r = await m.applyIntent(1, { type: 'move', from: { row: 22, col: 10 }, to: { row: 21, col: 10 } });
            assert(r.ok, '骑射形态走平原应成功：' + q({ code: r.code, err: r.error }));
            atM(mSnap(g, cav), 21, 10, 'up', 4, 7, '骑射平原');

            // 从山脉离开：cavalry 站在山上，走向平原应允许（只限制进入）
            const onMtn = placeMatch(m, 'cavalry', 26, 10, 1, 'right');
            matchMountain(m, 26, 10, 1);
            r = await m.applyIntent(1, { type: 'move', from: { row: 26, col: 10 }, to: { row: 26, col: 11 } });
            assert(r.ok, 'cavalry 从山脉离开应允许：' + q({ code: r.code, err: r.error }));
            atM(mSnap(g, onMtn), 26, 11, 'right', 1, 6, '离开山脉');
            return 'rotate up/right 均成功不移动；move 进山 illegal_move 零副作用；MODE→archer 不移动且进山仍拒、平原可走；从山离开成功';
        } finally { m.dispose(); }
    });

    /* ───────────────────────── 布阵放置 / 训练变形 / 传送 / 强制位移 ───────────────────────── */

    await check('C8 布阵放置：本地 placeDeploymentUnit / game.placePiece / 在线 prepPlace 均拒 cavalry→mountain（金币/棋盘/事件零变化）', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const g = m.game;
            assert(g.isPreparationPhase === true, '布阵模式应处于准备阶段');
            const setCell = (r, c, t, h) => { g.cellData[r][c].terrainType = t; g.cellData[r][c].height = h; };
            setCell(14, 10, 'mountain', 1);
            setCell(14, 12, 'mountain', 1);
            setCell(16, 10, 'mountain', 1);
            const gold0 = g.playerManager.getGold(1);

            // 本地布阵入口：building_manager.placeDeploymentUnit → game.placePiece
            const local = g.buildingManager.placeDeploymentUnit(14, 10, 'cavalry', 1);
            assert(local === null, '本地 placeDeploymentUnit 应拒绝 cavalry→mountain');
            assert(g.playerManager.getGold(1) === gold0, `本地被拒后金币应不变：${gold0} → ${g.playerManager.getGold(1)}`);
            assert(g.grid[14][10] === null, '本地被拒后不应落子');

            // 直接 placePiece 兜底（任何其它放置入口）
            const direct = g.placePiece(14, 10, 1, 'cavalry');
            assert(direct === null && g.grid[14][10] === null && g.playerManager.getGold(1) === gold0,
                'game.placePiece 应兜底拒绝 cavalry→mountain 且不扣金币');

            // 在线权威 prepPlace：明确错误 illegal_place、不扣金币/不发事件/不落子；重复提交幂等
            for (let i = 0; i < 2; i++) {
                const r = await m.applyIntent(1, { type: 'prepPlace', row: 14, col: 10, unitType: 'cavalry' });
                assert(!r.ok && r.code === 'illegal_place', `第 ${i + 1} 次在线 prepPlace 应拒绝 illegal_place：` + q({ ok: r.ok, code: r.code }));
                assert(/轻骑兵|山脉/.test(r.error || ''), '在线 prepPlace 错误应明确提到轻骑兵/山脉：' + r.error);
                assert(Array.isArray(r.events) && r.events.length === 0, '被拒 prepPlace 不应发事件：' + q(r.events));
                assert(r.snapshot && r.snapshot.save, '被拒 prepPlace 应返回快照');
                assert(g.playerManager.getGold(1) === gold0, `被拒 prepPlace 后金币应不变：${gold0} → ${g.playerManager.getGold(1)}`);
                assert(g.grid[14][10] === null, '被拒 prepPlace 后不应落子');
            }

            // 平原放轻骑兵：正常成功并扣金币
            const plain = await m.applyIntent(1, { type: 'prepPlace', row: 14, col: 11, unitType: 'cavalry' });
            assert(plain.ok && g.grid[14][11] && g.grid[14][11].type === 'cavalry', '平原 prepPlace 轻骑兵应成功：' + q({ ok: plain.ok, code: plain.code, err: plain.error }));
            assert(g.playerManager.getGold(1) < gold0, '平原放轻骑兵应扣金币');

            // 其它兵种放山不误伤：knight（在线 prepPlace）与 sword_warrior（本地 placeDeploymentUnit）
            const knight = await m.applyIntent(1, { type: 'prepPlace', row: 14, col: 12, unitType: 'knight' });
            assert(knight.ok && g.grid[14][12] && g.grid[14][12].type === 'knight', 'knight 应可放在山脉：' + q({ ok: knight.ok, code: knight.code, err: knight.error }));
            const sword = g.buildingManager.placeDeploymentUnit(16, 10, 'sword_warrior', 1);
            assert(sword && sword.type === 'sword_warrior' && g.grid[16][10] === sword, 'sword_warrior 本地应可放在山脉');
            return '本地/直接/在线 prepPlace 三入口均拒 cavalry→mountain（金币/棋盘/事件零变化、重复幂等）；平原 cavalry 成功扣金币；knight/sword_warrior 放山正常';
        } finally { m.dispose(); }
    });

    await check('C9 训练变形：山上的迅捷民夫不能训练为轻骑兵（扣费前拒绝，保持原兵种/金币/训练点）；平原/其它目标正常', () => {
        const m = newMatch();
        try {
            const g = m.game;
            g.playerManager.players[1].gold = 200;
            g.playerManager.players[1].trainingPoints = 20;
            g.cellData[8][10].terrainType = 'mountain';
            g.cellData[8][10].height = 1;
            const civ = g.placePiece(8, 10, 1, 'swift_civilian');
            assert(civ && civ.type === 'swift_civilian', '前置：swift_civilian 应可放在山上');

            // 单兵训练入口 completeTraining：扣费前拒绝
            g.trainingManager.completeTraining(civ, 'cavalry', 10, 'gold');
            assert(civ.type === 'swift_civilian', '山上单位不应被训练为 cavalry，实际 ' + civ.type);
            assert(g.playerManager.getGold(1) === 200, '被拒后金币应保持 200，实际 ' + g.playerManager.getGold(1));
            assert(g.playerManager.getTrainingPoints(1) === 20, '被拒后训练点应保持 20');
            assert(g.grid[8][10] === civ, '被拒后 grid 引用不应变化');

            // 批量入口（UI 实际走 executeBatchTrainingWithType；旧入口 executeBatchTraining 同样拦截）
            g.selectedPieces = [civ];
            g.trainingManager.executeBatchTrainingWithType('cavalry', 10, 'gold');
            assert(civ.type === 'swift_civilian' && g.playerManager.getGold(1) === 200, '批量 WithType 应整批拒绝且不扣金币');
            g.trainingManager.executeBatchTraining('cavalry', 10, 'gold');
            assert(civ.type === 'swift_civilian' && g.playerManager.getGold(1) === 200, '批量 executeBatchTraining 应整批拒绝且不扣金币');

            // 混合批量：一个在山上、一个在平原 → 整批拒绝（谁都不变形、不扣费）
            const civPlain = g.placePiece(8, 12, 1, 'swift_civilian');
            g.selectedPieces = [civPlain, civ];
            g.trainingManager.executeBatchTrainingWithType('cavalry', 10, 'gold');
            assert(civ.type === 'swift_civilian' && civPlain.type === 'swift_civilian', '混合批量含山上单位应整批拒绝，实际 ' + civ.type + '/' + civPlain.type);
            assert(g.playerManager.getGold(1) === 200, '混合批量被拒后金币应保持 200，实际 ' + g.playerManager.getGold(1));

            // 平原单兵训练为轻骑兵：正常成功并扣 10 金币
            g.selectedPieces = [];
            g.trainingManager.completeTraining(civPlain, 'cavalry', 10, 'gold');
            assert(civPlain.type === 'cavalry', '平原 swift_civilian 应可训练为 cavalry，实际 ' + civPlain.type);
            assert(g.playerManager.getGold(1) === 190, '平原训练应扣 10 金币，实际 ' + g.playerManager.getGold(1));

            // 山上单位训练为其它兵种（非轻骑兵）：不受此规则误伤
            g.trainingManager.completeTraining(civ, 'armor_destroyer', 2, 'gold');
            assert(civ.type === 'armor_destroyer', '山上单位训练为其它兵种不应被误伤，实际 ' + civ.type);
            return '单兵/两种批量/混合批量：山上→cavalry 全拒且金币200/训练点20/兵种不变；平原→cavalry 成功扣10；山上→armor_destroyer 正常';
        } finally { m.dispose(); }
    });

    await check('C10 六芒星传送：任一 cavalry 落点为 mountain → 整次传送拒绝（0 扣点/0 位移/0 改 grid）；平原与其它兵种照常', () => {
        const m = newMatch();
        try {
            const g = m.game;
            const fe = g.formationEffectsManager;
            assert(fe && typeof fe.executeTeleport === 'function', 'formationEffectsManager.executeTeleport 不存在');
            const cav = g.placePiece(2, 2, 1, 'cavalry');
            const civ = g.placePiece(2, 3, 1, 'civilian');
            assert(cav && civ, '前置：放置 cavalry/civilian 失败');
            const sourceHexagram = [{ row: 1, col: 1 }, { row: 1, col: 4 }, { row: 4, col: 1 }, { row: 4, col: 4 }, { row: 1, col: 2 }, { row: 4, col: 3 }];
            const targetHexagram = [{ row: 5, col: 5 }, { row: 5, col: 8 }, { row: 8, col: 5 }, { row: 8, col: 8 }, { row: 5, col: 6 }, { row: 8, col: 7 }];
            g.cellData[6][6].terrainType = 'mountain'; // cavalry(2,2) → (6,6)
            g.cellData[6][6].height = 1;

            const setupTeleport = () => {
                fe.sourceHexagram = sourceHexagram;
                fe.sourceUnits = [cav, civ];
                fe.teleportMode = true;
            };
            const ap0 = g.playerManager.getActionPoints(1);
            setupTeleport();
            const blocked = fe.executeTeleport(targetHexagram);
            assert(blocked === false, 'cavalry 落点为 mountain 时 executeTeleport 应返回 false');
            assert(g.playerManager.getActionPoints(1) === ap0, '被拒传送不应扣 AP：' + ap0 + ' → ' + g.playerManager.getActionPoints(1));
            assert(cav.row === 2 && cav.col === 2 && civ.row === 2 && civ.col === 3, '被拒传送不应移动任何单位');
            assert(g.grid[2][2] === cav && g.grid[2][3] === civ && g.grid[6][6] === null && g.grid[6][7] === null, '被拒传送后 grid 被改动');
            assert(fe.teleportMode === false, '被拒传送应退出传送模式');

            // 落点改平原：整次传送成功，扣 3 AP，两个单位都到位
            g.cellData[6][6].terrainType = 'plains';
            g.cellData[6][6].height = 0;
            setupTeleport();
            const ok = fe.executeTeleport(targetHexagram);
            assert(ok === true, '落点全为平原时 executeTeleport 应成功');
            assert(g.playerManager.getActionPoints(1) === ap0 - 3, '成功传送应扣 3 AP：' + ap0 + ' → ' + g.playerManager.getActionPoints(1));
            assert(cav.row === 6 && cav.col === 6 && civ.row === 6 && civ.col === 7, '传送后单位位置不对：' + q({ cav: [cav.row, cav.col], civ: [civ.row, civ.col] }));
            assert(g.grid[6][6] === cav && g.grid[6][7] === civ && g.grid[2][2] === null && g.grid[2][3] === null, '传送成功后 grid 不对');

            // 其它兵种（civilian）传送到山脉：不误伤
            const civ2 = g.placePiece(2, 2, 1, 'civilian');
            g.cellData[6][6].terrainType = 'mountain';
            g.cellData[6][6].height = 1;
            fe.sourceHexagram = sourceHexagram;
            fe.sourceUnits = [civ2];
            fe.teleportMode = true;
            const apBefore = g.playerManager.getActionPoints(1);
            const okCiv = fe.executeTeleport(targetHexagram);
            assert(okCiv === true && civ2.row === 6 && civ2.col === 6, 'civilian 传送到 mountain 不应被误伤');
            assert(g.playerManager.getActionPoints(1) === apBefore - 3, 'civilian 传送成功应扣 3 AP');
            return 'cavalry 落点含山：false / AP 不变 / 两单位原地 / grid 不变 / 退出模式；改平原成功扣 3 AP 并到位；civilian 落山正常';
        } finally { m.dispose(); }
    });

    await check('C11 强制位移：formation 推挤 / 大力士冲击与投掷均不把 cavalry 推入山脉，且无半完成位移；其它兵种/平原正常', () => {
        const m = newMatch();
        try {
            const g = m.game;
            g.checkShieldProtection = () => null; // 服务端精简环境未挂该客户端辅助函数；冲击被挡分支会调用
            const fm = g.formationManager;
            const sm = g.strongmanManager;

            // ① formation.applyImpactEffect 推挤：cavalry 目标落点为山 → 只取消推挤，不移动
            const atk1 = g.placePiece(10, 10, 1, 'strongman'); atk1.direction = 'right';
            const tgt1 = g.placePiece(10, 11, 2, 'cavalry'); tgt1.direction = 'left';
            g.cellData[10][12].terrainType = 'mountain'; g.cellData[10][12].height = 1;
            fm.applyImpactEffect(atk1, tgt1, 10, 11, 5);
            assert(tgt1.row === 10 && tgt1.col === 11, 'formation 推挤不应把 cavalry 推到 mountain：' + q([tgt1.row, tgt1.col]));
            assert(g.grid[10][11] === tgt1 && g.grid[10][12] === null, 'formation 推挤被挡后 grid 不应改动');
            g.cellData[10][12].terrainType = 'plains'; g.cellData[10][12].height = 0;
            fm.applyImpactEffect(atk1, tgt1, 10, 11, 5);
            assert(tgt1.row === 10 && tgt1.col === 12 && g.grid[10][12] === tgt1, 'formation 推挤落点为平原时应正常推动');

            // ② 大力士 applyImpactEffect：cavalry 目标落点为山 → 按“推不动”眩晕兜底，不移动
            const atk2 = g.placePiece(12, 10, 1, 'strongman'); atk2.direction = 'right';
            const tgt2 = g.placePiece(12, 11, 2, 'cavalry'); tgt2.direction = 'left';
            g.cellData[12][12].terrainType = 'mountain'; g.cellData[12][12].height = 1;
            sm.applyImpactEffect(atk2, tgt2, 12, 11, 5);
            assert(tgt2.row === 12 && tgt2.col === 11 && g.grid[12][12] === null, '大力士冲击不应把 cavalry 推到 mountain');
            assert(g.statusManager.getStatusValue(tgt2, 'stunned') >= 1, '推不动时应走原有眩晕兜底');
            g.cellData[12][12].terrainType = 'plains'; g.cellData[12][12].height = 0;
            sm.applyImpactEffect(atk2, tgt2, 12, 11, 5);
            assert(tgt2.row === 12 && tgt2.col === 12 && g.grid[12][12] === tgt2, '大力士冲击落点为平原时应正常推动');

            // ③ 大力士投掷 executeThrowAction：cavalry 目标最终落点为山 → 整次拒绝（0 位移/0 扣点/0 动画副作用）
            g.playerManager.setActionPoints(1, 8);
            const tgt3 = g.placePiece(20, 20, 2, 'cavalry'); tgt3.direction = 'left';
            g.cellData[27][20].terrainType = 'mountain'; g.cellData[27][20].height = 1;
            const push3 = { target: tgt3, targetRow: 20, targetCol: 20, pushDirection: 'down', pushDistance: 7, pusher: atk2 };
            const apT = g.playerManager.getActionPoints(1);
            let tr = sm.executeThrowAction(push3);
            assert(tr === false, 'cavalry 投掷落点为山时 executeThrowAction 应返回 false');
            assert(tgt3.row === 20 && tgt3.col === 20 && g.grid[27][20] === null, '被拒投掷不应移动 cavalry');
            assert(g.playerManager.getActionPoints(1) === apT, '被拒投掷不应扣 AP：' + apT + ' → ' + g.playerManager.getActionPoints(1));
            g.cellData[27][20].terrainType = 'plains'; g.cellData[27][20].height = 0;
            tr = sm.executeThrowAction(push3);
            assert(tr === true && tgt3.row === 27 && tgt3.col === 20 && g.grid[27][20] === tgt3, '投掷落点为平原时应正常完成');
            assert(g.playerManager.getActionPoints(1) === apT - 2, '成功投掷应扣 2 AP，实际 ' + g.playerManager.getActionPoints(1));

            // ④ 投掷路径上被顺带推开的 cavalry 会落到 mountain → 整次投掷拒绝，目标与阻挡者都不动（全有或全无）
            g.playerManager.setActionPoints(1, 8);
            const target4 = g.placePiece(10, 20, 2, 'civilian');
            const blockerCav = g.placePiece(11, 20, 2, 'cavalry');
            g.cellData[12][20].terrainType = 'mountain'; g.cellData[12][20].height = 1;
            const push4 = { target: target4, targetRow: 10, targetCol: 20, pushDirection: 'down', pushDistance: 7 };
            tr = sm.executeThrowAction(push4);
            assert(tr === false, '阻挡者 cavalry 会被推入 mountain 时应整次拒绝投掷');
            assert(target4.row === 10 && target4.col === 20 && blockerCav.row === 11 && blockerCav.col === 20,
                '被拒投掷不应部分移动目标或阻挡者：' + q({ target: [target4.row, target4.col], blocker: [blockerCav.row, blockerCav.col] }));
            assert(g.grid[10][20] === target4 && g.grid[11][20] === blockerCav && g.grid[12][20] === null, '被拒投掷后 grid 被改动');
            assert(g.playerManager.getActionPoints(1) === 8, '被拒投掷不应扣 AP');

            // ⑤ 对照：阻挡者为非骑兵时照常推挤（不误伤）
            const target5 = g.placePiece(10, 25, 2, 'civilian');
            const blockerCiv = g.placePiece(12, 25, 2, 'civilian');
            const push5 = { target: target5, targetRow: 10, targetCol: 25, pushDirection: 'down', pushDistance: 7 };
            tr = sm.executeThrowAction(push5);
            assert(tr === true, '阻挡者为 civilian 时投掷应正常完成');
            assert(target5.row === 12 && target5.col === 25 && blockerCiv.row === 13 && blockerCiv.col === 25,
                '投掷应把 civilian 阻挡者推开、目标落到其原位：' + q({ target: [target5.row, target5.col], blocker: [blockerCiv.row, blockerCiv.col] }));
            return 'formation 推挤/大力士冲击：cavalry 落山取消（冲击走眩晕兜底）；投掷：目标或阻挡者 cavalry 落山整次拒绝 0 位移/0 扣点；平原与 civilian 对照正常';
        } finally { m.dispose(); }
    });

    /* ───────────────────────── AI 模拟器（Python） ───────────────────────── */

    await check('P1 AI 模拟器：cavalry 的 reachable/can_move_to/move_unit 排除 mountain；ROTATE/MODE 允许；knight 可进山；桥接一致；AI 不发该类 MOVE', () => {
        const py = process.platform === 'win32' ? 'python' : 'python3';
        const script = [
            'import json, sys',
            'sys.path.insert(0, ".")',
            'from sim.config import GameConfig, UnitDef, FormationDef',
            'from sim.game_state import GameState',
            'from sim.grid import Grid',
            'from sim.unit import Unit',
            'from sim.rules import get_reachable_cells, can_move_to, move_unit',
            'from sim.actions import enumerate_actions, apply_action, Action, ActionType as AT',
            'from sim.bridge_adapter import build_state_from_bridge',
            'from ai import TacticalAI',
            'UD = UnitDef.load_all(); FD = FormationDef.load_all()',
            'def mk(w=9, h=9, bridge=False):',
            '    st = GameState(GameConfig.load(), UD, FD, deployment_mode=False)',
            '    st.players[1].units = []; st.players[2].units = []',
            '    st.grid = Grid(w, h); st.config.grid_width = w; st.config.grid_height = h',
            '    st.phase = "battle"; st.current_player = 1; st.round = 1',
            '    st.players[1].action_points = 8; st.players[2].action_points = 8',
            '    st.log_to_global = False; st.bridge_mode = bridge',
            '    return st',
            'def add(st, uid, typ, pid, r, c, **kw):',
            '    u = Unit.create(uid, typ, pid, r, c, UD[typ])',
            '    for k, v in kw.items(): setattr(u, k, v)',
            '    st.players[pid].add_unit(u); return u',
            'out = {}',
            '# 纯 Python 基准模式（bridge_mode=False）',
            'st = mk()',
            'st.grid.set_terrain(4, 5, "mountain", 1)',
            'cav = add(st, "cav", "cavalry", 1, 4, 4, direction="up")',
            'enemy = add(st, "en", "archer", 2, 4, 8, direction="left")',
            'reach = get_reachable_cells(st, cav)',
            'out["reach_excludes_mountain"] = (4, 5) not in reach',
            'out["reach_has_plains"] = (4, 3) in reach and (3, 4) in reach and (3, 5) in reach',
            'out["can_move_to_false"] = (can_move_to(st, cav, 4, 5) is False)',
            'out["move_unit_false"] = (move_unit(st, cav, 4, 5) is False)',
            'out["reject_no_side_effect"] = (cav.row, cav.col) == (4, 4) and cav.moves_this_turn == 0 and st.players[1].action_points == 8 and not cav.has_moved',
            'acts = enumerate_actions(st)',
            'moves = [(a.target_row, a.target_col) for a in acts if a.type == AT.MOVE and a.unit_id == "cav"]',
            'out["no_mountain_move_enumerated"] = (4, 5) not in moves and len(moves) > 0',
            'out["rotate_toward_mountain_enumerated"] = any(a.type == AT.ROTATE and a.unit_id == "cav" and (a.target_row, a.target_col) == (4, 5) for a in acts)',
            '# ROTATE 允许（原地转向，不移动、不进山）',
            'rot = next(a for a in acts if a.type == AT.ROTATE and a.unit_id == "cav" and (a.target_row, a.target_col) == (4, 5))',
            'st_rot = mk(); st_rot.grid.set_terrain(4, 5, "mountain", 1)',
            'cav_rot = add(st_rot, "cav", "cavalry", 1, 4, 4, direction="up")',
            'ok_rot = apply_action(st_rot, Action(AT.ROTATE, "cav", 4, 5))',
            'out["rotate_ok"] = bool(ok_rot) and cav_rot.direction == "right" and (cav_rot.row, cav_rot.col) == (4, 4)',
            'out["rotate_then_mountain_still_blocked"] = (4, 5) not in get_reachable_cells(st_rot, cav_rot)',
            '# MODE 允许（切换形态，不移动）；切完仍不能进山',
            'st_mode = mk(); st_mode.grid.set_terrain(4, 5, "mountain", 1)',
            'cav_mode = add(st_mode, "cav", "cavalry", 1, 4, 4, direction="up")',
            'mode_act = next(a for a in enumerate_actions(st_mode) if a.type == AT.MODE and a.unit_id == "cav")',
            'ok_mode = apply_action(st_mode, mode_act)',
            'out["mode_ok_no_move"] = bool(ok_mode) and cav_mode.cavalry_mode == "archer" and (cav_mode.row, cav_mode.col) == (4, 4)',
            'out["mode_then_mountain_still_blocked"] = (4, 5) not in get_reachable_cells(st_mode, cav_mode)',
            '# 非法 MOVE 直接 apply 也失败且零副作用',
            'st_bad = mk(); st_bad.grid.set_terrain(4, 5, "mountain", 1)',
            'cav_bad = add(st_bad, "cav", "cavalry", 1, 4, 4, direction="up")',
            'ok_bad = apply_action(st_bad, Action(AT.MOVE, "cav", 4, 5))',
            'out["apply_mountain_move_false"] = (ok_bad is False and (cav_bad.row, cav_bad.col) == (4, 4) and cav_bad.moves_this_turn == 0 and st_bad.players[1].action_points == 8)',
            '# knight 不受限（可进山）',
            'st_k = mk(); st_k.grid.set_terrain(6, 5, "mountain", 1)',
            'knight = add(st_k, "kn", "knight", 1, 6, 4, direction="right")',
            'out["knight_reach_mountain"] = (6, 5) in get_reachable_cells(st_k, knight)',
            'out["knight_move_mountain"] = move_unit(st_k, knight, 6, 5) and (knight.row, knight.col) == (6, 5)',
            '# 已在山上的 cavalry 可以离开（只限制进入）',
            'st_lv = mk(); st_lv.grid.set_terrain(2, 4, "mountain", 1)',
            'cav_lv = add(st_lv, "cav", "cavalry", 1, 2, 4, direction="right")',
            'out["leave_mountain_reachable"] = (2, 5) in get_reachable_cells(st_lv, cav_lv)',
            'out["leave_mountain_move"] = move_unit(st_lv, cav_lv, 2, 5) and (cav_lv.row, cav_lv.col) == (2, 5)',
            '# 桥接模式（真实对局）：地形 mountain 还原 + cavalry 不可进山 + 不枚举该类 MOVE',
            'grid = [[{"terrainType": ("mountain" if (r == 4 and c == 5) else "plains"), "height": (1 if (r == 4 and c == 5) else 0)} for c in range(9)] for r in range(9)]',
            'payload = {"player_id": 1, "round": 1, "grid_width": 9, "grid_height": 9, "grid_data": grid, "action_points_p1": 8, "action_points_p2": 8, "units": [',
            '    {"uid": "cav", "type": "cavalry", "player": 1, "row": 4, "col": 4, "hp": 10, "max_hp": 10, "damage": 8, "speed": 6, "direction": "up", "cavalry_mode": "melee"},',
            '    {"uid": "en", "type": "archer", "player": 2, "row": 4, "col": 8, "hp": 6, "max_hp": 6, "damage": 6, "speed": 2, "attack_range": 12, "direction": "left"}',
            ']}',
            'bst, meta = build_state_from_bridge(payload, unit_defs=UD)',
            'bcav = bst.players[1].get_unit_by_id("cav")',
            'out["bridge_mode"] = (bst.bridge_mode is True)',
            'out["bridge_mountain_terrain"] = (bst.grid.get(4, 5).terrain == "mountain" and bst.grid.get(4, 5).height == 1)',
            'out["bridge_reach_excludes_mountain"] = (4, 5) not in get_reachable_cells(bst, bcav)',
            'bacts = enumerate_actions(bst)',
            'out["bridge_no_mountain_move_enumerated"] = not any(a.type == AT.MOVE and a.unit_id == "cav" and (a.target_row, a.target_col) == (4, 5) for a in bacts)',
            'out["bridge_move_unit_false"] = (move_unit(bst, bcav, 4, 5) is False and (bcav.row, bcav.col) == (4, 4) and bst.players[1].action_points == 8)',
            '# TacticalAI 不会选择进山 MOVE',
            'tac = TacticalAI(bst, time_budget_ms=300, node_budget=30)',
            'pick = tac.pick_action(bacts, 1)',
            'out["tactical_not_mountain_move"] = not (pick is not None and pick.type == AT.MOVE and (pick.target_row, pick.target_col) == (4, 5))',
            'out["tactical_pick_ok"] = pick is not None',
            'print("__RESULT__" + json.dumps(out))',
        ].join('\n');
        const res = spawnSync(py, ['-c', script], {
            cwd: path.join(__dirname, '..'),
            encoding: 'utf8',
            timeout: 60000,
            env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' })
        });
        assert(res.status === 0, `python sim 检查退出码 ${res.status}: ${(res.stderr || '').slice(-1200)}`);
        const line = (res.stdout || '').split(/\r?\n/).find(l => l.startsWith('__RESULT__'));
        assert(line, '未找到 Python 结果行：' + (res.stdout || '').slice(-600) + ' / ' + (res.stderr || '').slice(-600));
        const r = JSON.parse(line.slice('__RESULT__'.length));
        const expectTrue = [
            'reach_excludes_mountain', 'reach_has_plains', 'can_move_to_false', 'move_unit_false',
            'reject_no_side_effect', 'no_mountain_move_enumerated', 'rotate_toward_mountain_enumerated',
            'rotate_ok', 'rotate_then_mountain_still_blocked', 'mode_ok_no_move',
            'mode_then_mountain_still_blocked', 'apply_mountain_move_false', 'knight_reach_mountain',
            'knight_move_mountain', 'leave_mountain_reachable', 'leave_mountain_move', 'bridge_mode',
            'bridge_mountain_terrain', 'bridge_reach_excludes_mountain', 'bridge_no_mountain_move_enumerated',
            'bridge_move_unit_false', 'tactical_not_mountain_move', 'tactical_pick_ok'
        ];
        const bad = expectTrue.filter(k => r[k] !== true);
        assert(bad.length === 0, '以下 AI 模拟器断言失败：' + q(bad.map(k => [k, r[k]])));
        return '纯 Python+桥接：reachable 排除山 / can_move_to+move_unit 拒绝且零副作用 / 不枚举山 MOVE；ROTATE/MODE 成功不移动；knight 可进山；cavalry 可离开；TacticalAI 不选山 MOVE';
    });

    console.log('\n' + '─'.repeat(84));
    console.log(`「轻骑兵不能进入山脉格」专项回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
