#!/usr/bin/env node
/**
 * bugfix_cavalry_direction_test.js — 公共 BUG 板「骑兵/骑士方向」专项回归
 *
 * 修复两条 bug：
 *  - bug-20261222-021915-hvz3：骑兵（本作规则中的骑士 knight）回合内第一次移动决定本回合方向，
 *    中途不能以任何形式改变方向；此前 changeDirection（Ctrl+方向键 / AI ROTATE）、
 *    updatePieceDirection 旁路（AI 攻击瞄准 / 反击朝向）以及先转向后首移都能绕过锁定。
 *  - bug-20261222-022102-s62c：单独移动走 movePiece 会校验方向，但框选整组走 batchMovePieces
 *    没有逐单位校验骑士方向，导致整组可以朝锁定方向以外移动并改向。
 *
 * 规则/实现依据：GAME_RULES.md §1.3、units/knight_manager.js canMoveInDirection。
 * 轻骑兵（type=cavalry）在现行规则里没有方向锁，不在本测试范围；本测试只针对 knight。
 *
 * 覆盖：
 *  客户端无头（headless_smoke boot）：
 *   C1 单骑士首移锁向：转向/侧向/反向 movePiece 全部被拒，锁定方向可继续走且后续免费
 *   C2 先原地转向不绕过：首移仍按移动方向锁定，之后转向/旁路均被拒
 *   C3 updatePieceDirection 旁路：当前行动方锁定骑士被忽略；敌方骑士反击朝向不受影响
 *   C4 框选 3 骑士首次整组移动：逐人锁定+按人扣 AP；之后反向/侧向整组静默拒绝（无 AP/位置/朝向/计步/动画）
 *   C5 混合框选：任一骑士方向不符即整组拒绝（无论次序），未移动单位不被带移/扣点/上锁；合法混合整组按人计费
 *   C6 knight_charge 矢型三人组：整组右移 4 步后尝试整组左移（快照 1 的成因）被拒，方向/位置/计步/AP 不变
 *   C7 两种锁定方向的骑士同框：任一方不符即整组拒绝
 *  权威引擎（AuthoritativeMatch，服务端同一套 movementManager）：
 *   S1 move 后 rotate/反向 move 被拒；锁定方向 move 成功且不重复扣 AP
 *   S2 moveGroup 整组全有或全无：合法右移→AP 8→5；上移/左移/含未移动平民的混合上移均整组拒绝；同向再移免费
 *   S3 跨回合重置：P1→P2→P1 后方向锁清空，新回合可按新首移方向（up）重新锁定
 */
'use strict';

const H = require('./headless_smoke');
const { sandbox } = H.boot();
const gv = expr => H.globalValue(sandbox, expr);
const { AuthoritativeMatch } = require('../server/engine/match');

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
        isTerrainPassable: () => true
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

    // 计数 slidePiece：被拒的批量移动必须一次动画都不播
    game.slideCalls = 0;
    const origSlide = game.movementManager.slidePiece.bind(game.movementManager);
    game.movementManager.slidePiece = (...args) => { game.slideCalls++; return origSlide(...args); };
    return game;
}

function put(game, type, row, col, direction = 'right', player = 1) {
    const p = new Unit(player, row, col, type);
    p.id = `t_${type}_${row}_${col}_${++idSeq}`;
    p.direction = direction;
    game.grid[row][col] = p;
    game.pieces.push(p);
    return p;
}

function state(game, p) {
    return {
        row: p.row, col: p.col, dir: p.direction,
        lock: game.knightManager.getMoveDirection(p.id),
        moves: game.movementManager.getPieceMoves(p.id),
        moved: game.movementManager.movedPieces.has(p.id),
        ap: game.getAP()
    };
}
function at(s, row, col, dir, lock, moves, ap) {
    assert(s.row === row && s.col === col, `位置应为 (${row},${col})，实际 (${s.row},${s.col})`);
    assert(s.dir === dir, `朝向应为 ${dir}，实际 ${s.dir}`);
    if (lock !== undefined) assert(s.lock === lock, `方向锁应为 ${lock}，实际 ${s.lock}`);
    if (moves !== undefined) assert(s.moves === moves, `计步应为 ${moves}，实际 ${s.moves}`);
    if (ap !== undefined) assert(s.ap === ap, `AP 应为 ${ap}，实际 ${s.ap}`);
}

/* ───────────────────────── 权威引擎夹具 ───────────────────────── */

function newMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    g.playerManager.currentPlayerId = 1;
    return m;
}
function placeMatch(m, type, row, col, player = 1, direction = 'right') {
    const g = m.game;
    assert(g.placePiece(row, col, player, type), `placePiece ${type} @(${row},${col}) 失败`);
    const p = g.grid[row][col];
    p.direction = direction;
    return p;
}
function mstate(g, p) {
    return {
        row: p.row, col: p.col, dir: p.direction,
        lock: g.knightManager.getMoveDirection(p.id),
        moves: g.movementManager.getPieceMoves(p.id),
        ap: g.playerManager.getActionPoints(1)
    };
}

(async () => {
    console.log('\n「骑兵/骑士方向」BUG 修复专项回归（bug-20261222-021915-hvz3 / bug-20261222-022102-s62c）');
    console.log('='.repeat(78));

    await check('C1 单骑士首移锁向：Ctrl+方向 / 反向或侧向 movePiece 被拒，锁定方向可继续走且免费', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager, km = g.knightManager;
        const k = put(g, 'knight', 3, 3, 'right');
        mm.movePiece(3, 3, 3, 4);
        at(state(g, k), 3, 4, 'right', 'right', 1, 7);
        assert(km.canMoveInDirection(k, 'right') === true && km.canMoveInDirection(k, 'left') === false &&
            km.canMoveInDirection(k, 'up') === false, 'canMoveInDirection 结果不对');

        // 界面 Ctrl+方向键路径：handleDirectionChange → changeDirection
        g.selectedPiece = { row: 3, col: 4, id: k.id };
        for (const dir of ['left', 'up', 'down', 'down-left']) {
            g.keyboardHandler.handleDirectionChange(dir);
            at(state(g, k), 3, 4, 'right', 'right', 1, 7);
        }
        assert(km.canChangeDirection(k, 'left') === false && km.canChangeDirection(k, 'right') === true, 'canChangeDirection 结果不对');
        assert(mm.changeDirection(k, 'left') === false, 'changeDirection 应拒绝改向');
        at(state(g, k), 3, 4, 'right', 'right', 1, 7);
        assert(g.slideCalls === 1, '转向/被拒不应触发移动动画，slideCalls=' + g.slideCalls);

        // 单独移动：反向/侧向被拒；锁定方向继续成功且不再扣 AP
        for (const [r, c] of [[3, 3], [2, 4], [4, 4], [2, 5]]) {
            mm.movePiece(3, 4, r, c);
            at(state(g, k), 3, 4, 'right', 'right', 1, 7);
        }
        mm.movePiece(3, 4, 3, 5);
        at(state(g, k), 3, 5, 'right', 'right', 2, 7);
        mm.movePiece(3, 5, 3, 6);
        at(state(g, k), 3, 6, 'right', 'right', 3, 7);
        return '首移右→锁 right/AP8→7/步1；4 向转向+3 向移动全被拒且零副作用；继续右移 2 步免费';
    });

    await check('C2 先原地转向不能绕过：首移仍按移动方向锁定；之后转向/updatePieceDirection 均被拒', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager, km = g.knightManager;
        const k = put(g, 'knight', 3, 3, 'right');
        g.selectedPiece = { row: 3, col: 3, id: k.id };

        // 未移动前允许原地转向（现有单兵规则：消耗 1 次移动/首移 AP）
        g.keyboardHandler.handleDirectionChange('up');
        at(state(g, k), 3, 3, 'up', null, 1, 7);
        assert(k.direction === 'up' && km.getMoveDirection(k.id) === null, '未移动前转向应允许且尚未锁定方向');

        // 第一次实际移动向右 → 按移动方向锁定 right（旧代码因 pieceMoves=1 永不锁定 → 可任意转/走）
        mm.movePiece(3, 3, 3, 4);
        at(state(g, k), 3, 4, 'right', 'right', 2, 7);
        assert(mm.changeDirection(k, 'down') === false, '锁定后 changeDirection 应拒绝');
        g.keyboardHandler.handleDirectionChange('down');
        at(state(g, k), 3, 4, 'right', 'right', 2, 7);
        mm.updatePieceDirection(k, 0, -1, k.row, k.col);
        assert(k.direction === 'right', '锁定后 updatePieceDirection 不应改写朝向');
        mm.movePiece(3, 4, 2, 4);
        at(state(g, k), 3, 4, 'right', 'right', 2, 7);
        // 仍可沿锁定方向前进
        mm.movePiece(3, 4, 3, 5);
        at(state(g, k), 3, 5, 'right', 'right', 3, 7);
        return '预转 up 后首移右→锁 right；再转 down/旁路改 up/上移均拒；继续右移成功';
    });

    await check('C3 updatePieceDirection 旁路：当前行动方锁定骑士朝向被忽略；敌方骑士反击朝向仍可更新且不覆盖旧锁', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager, km = g.knightManager;
        const k = put(g, 'knight', 3, 3, 'right');
        mm.movePiece(3, 3, 3, 4);
        at(state(g, k), 3, 4, 'right', 'right', 1, 7);

        for (const [dc, dr] of [[0, -1], [-1, 0], [1, 1], [1, 0], [-1, -1]]) {
            mm.updatePieceDirection(k, dc, dr, k.row, k.col);
            assert(k.direction === 'right', `当前行动方锁定骑士不应被 (dc=${dc},dr=${dr}) 改向，实际 ${k.direction}`);
        }
        at(state(g, k), 3, 4, 'right', 'right', 1, 7);

        // 敌方（玩家2）骑士并非当前行动方：受到移动触发反击时仍需转向面对来袭者；旧锁不被覆盖
        const enemy = put(g, 'knight', 6, 6, 'right', 2);
        km.setMoveDirection(enemy.id, 'up');
        mm.updatePieceDirection(enemy, 0, -1, enemy.row, enemy.col);
        assert(enemy.direction === 'up', '敌方骑士应能转向面对来袭者，实际 ' + enemy.direction);
        assert(km.getMoveDirection(enemy.id) === 'up', '敌方骑士旧锁不应被 updatePieceDirection 覆盖');
        km.setMoveDirection(enemy.id, 'left');
        mm.updatePieceDirection(enemy, 0, 1, enemy.row, enemy.col);
        assert(enemy.direction === 'down', '敌方骑士应能转 down 反击，实际 ' + enemy.direction);
        assert(km.getMoveDirection(enemy.id) === 'left', '敌方骑士旧锁仍应为 left，实际 ' + km.getMoveDirection(enemy.id));
        return '当前行动方 5 个方向旁路全忽略；敌方骑士转向 down 正常、锁仍 left';
    });

    await check('C4 框选 3 骑士首移：逐人锁 right 并按人扣 AP；再整组上移/左移静默拒绝（AP/位置/朝向/计步/动画全不变）', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        const ks = [put(g, 'knight', 2, 2), put(g, 'knight', 4, 2), put(g, 'knight', 6, 2)];
        g.selectedPieces = ks.slice();
        g.slideCalls = 0;
        mm.batchMovePieces(0, 1);
        g.slideCalls = 3;
        ks.forEach((k, i) => at(state(g, k), [2, 4, 6][i], 3, 'right', 'right', 1, 5));
        assert(ks.every(k => g.movementManager.movedPieces.has(k.id)), '首移后 movedPieces 应含 3 骑士');

        // 整组上移（锁定 right 的骑士不能改 up）→ 整组拒绝
        g.slideCalls = 0;
        mm.batchMovePieces(-1, 0);
        assert(g.slideCalls === 0, '被拒批量移动不应播放滑动动画，实际 slideCalls=' + g.slideCalls);
        ks.forEach((k, i) => at(state(g, k), [2, 4, 6][i], 3, 'right', 'right', 1, 5));
        assert(g.grid[2][3] === ks[0] && g.grid[4][3] === ks[1] && g.grid[6][3] === ks[2], '被拒后 grid 引用/位置被改动');
        assert(g.grid[1][3] === null && g.grid[3][3] === null && g.grid[5][3] === null, '被拒后目标格不应出现单位');

        // 整组左移（反向）→ 同样整组拒绝
        g.selectedPieces = ks.slice();
        mm.batchMovePieces(0, -1);
        ks.forEach((k, i) => at(state(g, k), [2, 4, 6][i], 3, 'right', 'right', 1, 5));
        assert(g.slideCalls === 0, '反向整组移动被拒时不应有动画，实际 slideCalls=' + g.slideCalls);

        // 合法：沿锁定方向整组再右移一格 → 免费、计步各 +1
        g.selectedPieces = ks.slice();
        mm.batchMovePieces(0, 1);
        assert(g.slideCalls === 3, '合法整组移动应逐人 slide 3 次，实际 ' + g.slideCalls);
        ks.forEach((k, i) => at(state(g, k), [2, 4, 6][i], 4, 'right', 'right', 2, 5));
        return '整组右移：3 人各锁 right / AP 8→5 / 步1；整组上移+左移：0 动画/0 扣点/0 位移/0 计步；再右移免费';
    });

    await check('C5 混合框选逐单位校验：任一骑士不符即整组拒绝（无论前后顺序）；合法混合整组按人计费', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        const kLocked = put(g, 'knight', 2, 2, 'right');
        const kFresh = put(g, 'knight', 4, 2, 'right');
        const civFirst = put(g, 'civilian', 8, 2, 'right');
        const civMid = put(g, 'civilian', 6, 2, 'right');
        mm.movePiece(2, 2, 2, 3);
        at(state(g, kLocked), 2, 3, 'right', 'right', 1, 7);
        const civSnap = p => ({ row: p.row, col: p.col, dir: p.direction, moves: mm.getPieceMoves(p.id), moved: mm.movedPieces.has(p.id) });

        // A. 领头的是可自由移动的平民，后面才是锁定骑士 → 仍整组拒绝
        g.selectedPieces = [civFirst, kLocked];
        g.slideCalls = 0;
        mm.batchMovePieces(-1, 0);
        assert(g.slideCalls === 0, 'A 被拒不应有动画');
        let cs = civSnap(civFirst);
        assert(cs.row === 8 && cs.col === 2 && cs.dir === 'right' && cs.moves === 0 && !cs.moved, 'A 平民不应被带移/扣点/改朝向：' + q(cs));
        at(state(g, kLocked), 2, 3, 'right', 'right', 1, 7);
        assert(g.grid[8][2] === civFirst && g.grid[7][2] === null, 'A 位置被改动');

        // B. 领头的是未移动的新骑士（可动），中间平民，最后锁定骑士 → 整组拒绝，新骑士不得被部分移动/扣点/上锁
        g.selectedPieces = [kFresh, civMid, kLocked];
        g.slideCalls = 0;
        mm.batchMovePieces(-1, 0);
        assert(g.slideCalls === 0, 'B 被拒不应有动画');
        at(state(g, kFresh), 4, 2, 'right', null, 0, 7);
        assert(!mm.movedPieces.has(kFresh.id), 'B 新骑士不应被记入 movedPieces');
        cs = civSnap(civMid);
        assert(cs.row === 6 && cs.col === 2 && cs.dir === 'right' && cs.moves === 0 && !cs.moved, 'B 平民不应被带移：' + q(cs));
        at(state(g, kLocked), 2, 3, 'right', 'right', 1, 7);
        assert(g.grid[4][2] === kFresh && g.grid[6][2] === civMid && g.grid[5][2] === null, 'B 位置被改动');

        // C. 合法混合整组右移：已付过费的锁定骑士免费，新骑士与平民各付 1 AP（7→5）
        g.selectedPieces = [kFresh, kLocked, civMid];
        g.slideCalls = 0;
        mm.batchMovePieces(0, 1);
        assert(g.slideCalls === 3, 'C 合法整组移动应 3 次动画，实际 ' + g.slideCalls);
        at(state(g, kFresh), 4, 3, 'right', 'right', 1, 5);
        at(state(g, kLocked), 2, 4, 'right', 'right', 2, 5);
        cs = civSnap(civMid);
        assert(cs.row === 6 && cs.col === 3 && cs.dir === 'right' && cs.moves === 1 && cs.moved, 'C 平民应首移右移并扣 1 AP：' + q(cs));
        return 'A/B 混合非法整组：0 动画/0 扣点/0 位移/0 上锁；C 合法整组右移：3 人到位、AP 7→5、新骑士锁 right';
    });

    await check('C6 knight_charge 矢型三人组（快照 1 成因）：整组右移 4 步后尝试整组左移/转向被拒，不再出现 direction=left & lock=right', () => {
        const g = makeClientGame(20);
        const mm = g.movementManager, km = g.knightManager;
        // 空位 eye=(5,2)；wing (4,2)/(6,2) + core (5,3)，朝向 right 的矢型
        // （makeUnitGame 棋盘为 10×10，起点放左侧留出 4 步右移空间）
        const wingUp = put(g, 'knight', 4, 2, 'right');
        const core = put(g, 'knight', 5, 3, 'right');
        const wingDown = put(g, 'knight', 6, 2, 'right');
        const ks = [wingUp, core, wingDown];
        g.selectedPieces = ks.slice();
        for (let i = 0; i < 4; i++) {
            g.selectedPieces = ks.slice();
            mm.batchMovePieces(0, 1);
        }
        ks.forEach(k => at(state(g, k), k.row, k.col, 'right', 'right', 4, 17));
        assert(wingUp.row === 4 && wingUp.col === 6 && core.row === 5 && core.col === 7 && wingDown.row === 6 && wingDown.col === 6,
            '4 次整组右移后阵型位置不对：' + q(ks.map(k => [k.row, k.col])));

        // 快照 1 的实际成因：第 5 次框选左移（旧代码会成功 → direction=left, lock=right, moves=5）
        g.selectedPieces = ks.slice();
        g.slideCalls = 0;
        mm.batchMovePieces(0, -1);
        assert(g.slideCalls === 0, '整组左移被拒不应有动画，实际 ' + g.slideCalls);
        ks.forEach(k => at(state(g, k), k.row, k.col, 'right', 'right', 4, 17));
        // 整组上移同样被拒
        g.selectedPieces = ks.slice();
        mm.batchMovePieces(-1, 0);
        ks.forEach(k => at(state(g, k), k.row, k.col, 'right', 'right', 4, 17));

        // 单人选中的转向路径同样拒绝：阵型朝向无法被翻动
        g.selectedPiece = { row: core.row, col: core.col, id: core.id };
        g.selectedPieces = [];
        g.keyboardHandler.handleDirectionChange('left');
        g.keyboardHandler.handleDirectionChange('up');
        at(state(g, core), 5, 7, 'right', 'right', 4, 17);
        // 框选整组转向（Ctrl+方向键）同样不能翻动任一已锁定骑士
        g.selectedPiece = null;
        g.selectedPieces = ks.slice();
        g.keyboardHandler.handleDirectionChange('left');
        g.keyboardHandler.handleDirectionChange('up');
        ks.forEach(k => at(state(g, k), k.row, k.col, 'right', 'right', 4, 17));
        g.selectedPieces = [];
        assert(mm.changeDirection(wingUp, 'left') === false, '阵型翼骑士 changeDirection 应拒绝');
        at(state(g, wingUp), 4, 6, 'right', 'right', 4, 17);
        assert(km.getMoveDirection(core.id) === 'right' && km.getMoveDirection(wingUp.id) === 'right' && km.getMoveDirection(wingDown.id) === 'right',
            '三人方向锁应均为 right');
        return '3 骑士矢型：整组右移 4 步锁 right/步4/AP20→17；第 5 步左移+上移+转向全拒；direction/lock 均保持 right';
    });

    await check('C7 两种锁定方向的骑士同框：任一不符即整组拒绝，另一人也不得单独被移动/计步', () => {
        const g = makeClientGame(8);
        const mm = g.movementManager;
        const kRight = put(g, 'knight', 2, 2, 'right');
        const kLeft = put(g, 'knight', 6, 6, 'left');
        mm.movePiece(2, 2, 2, 3);
        mm.movePiece(6, 6, 6, 5);
        at(state(g, kRight), 2, 3, 'right', 'right', 1, 6);
        at(state(g, kLeft), 6, 5, 'left', 'left', 1, 6);
        for (const [dr, dc] of [[-1, 0], [1, 0], [0, 1], [0, -1]]) {
            g.selectedPieces = [kRight, kLeft];
            g.slideCalls = 0;
            mm.batchMovePieces(dr, dc);
            assert(g.slideCalls === 0, `组合 (dr=${dr},dc=${dc}) 不合任一方锁定方向，应整组拒绝且无动画`);
            at(state(g, kRight), 2, 3, 'right', 'right', 1, 6);
            at(state(g, kLeft), 6, 5, 'left', 'left', 1, 6);
        }
        return 'right 锁 + left 锁同框：上/下/右/左四个方向均无法整组满足 → 全拒、0 动画、位置/计步/AP 不变';
    });

    await check('S1 权威引擎：move 后 rotate 被拒 illegal_rotate；反向 move 被拒 illegal_move；锁定方向可继续走且不重复扣 AP', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            g.playerManager.setActionPoints(1, 8);
            const k = placeMatch(m, 'knight', 20, 10);
            let r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 10 }, to: { row: 20, col: 11 } });
            assert(r.ok, '首移右应成功：' + q({ code: r.code, err: r.error }));
            at(mstate(g, k), 20, 11, 'right', 'right', 1, 7);

            for (const dir of ['left', 'up', 'down-left']) {
                r = await m.applyIntent(1, { type: 'rotate', from: { row: 20, col: 11 }, direction: dir });
                assert(!r.ok && r.code === 'illegal_rotate', `rotate ${dir} 应被拒 illegal_rotate：` + q({ ok: r.ok, code: r.code }));
                at(mstate(g, k), 20, 11, 'right', 'right', 1, 7);
            }
            r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 11 }, to: { row: 19, col: 11 } });
            assert(!r.ok && r.code === 'illegal_move', '反向 move 应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            at(mstate(g, k), 20, 11, 'right', 'right', 1, 7);
            r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 11 }, to: { row: 21, col: 11 } });
            assert(!r.ok && r.code === 'illegal_move', '侧向 move 应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            at(mstate(g, k), 20, 11, 'right', 'right', 1, 7);

            r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 11 }, to: { row: 20, col: 12 } });
            assert(r.ok, '锁定方向继续右移应成功：' + q({ code: r.code, err: r.error }));
            at(mstate(g, k), 20, 12, 'right', 'right', 2, 7);
            r = await m.applyIntent(1, { type: 'rotate', from: { row: 20, col: 12 }, direction: 'up' });
            assert(!r.ok && r.code === 'illegal_rotate', '走 2 步后 rotate 仍应被拒：' + q({ ok: r.ok, code: r.code }));
            at(mstate(g, k), 20, 12, 'right', 'right', 2, 7);
            return '首移右 AP8→7/步1；3 向 rotate 全 illegal_rotate；上/下 move 全 illegal_move；再右移成功 AP 仍 7/步2';
        } finally { m.dispose(); }
    });

    await check('S2 权威 moveGroup 全有或全无：3 骑士整组右移 AP8→5，之后上移/左移/混合上移均整组拒绝；同向再移免费', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            g.playerManager.setActionPoints(1, 8);
            const k1 = placeMatch(m, 'knight', 10, 10);
            const k2 = placeMatch(m, 'knight', 12, 10);
            const k3 = placeMatch(m, 'knight', 14, 10);
            const civ = placeMatch(m, 'civilian', 16, 10);
            const ks = [k1, k2, k3];
            const movesRight = ks.map(k => ({ from: { row: k.row, col: k.col }, to: { row: k.row, col: k.col + 1 } }));

            let r = await m.applyIntent(1, { type: 'moveGroup', moves: movesRight });
            assert(r.ok && r.accepted && r.accepted.moves.length === 3, '3 骑士整组右移应成功：' + q({ ok: r.ok, code: r.code, acc: r.accepted }).slice(0, 300));
            ks.forEach((k, i) => at(mstate(g, k), [10, 12, 14][i], 11, 'right', 'right', 1, 5));

            // 整组上移：三人均不符锁定方向 → 整组拒绝，0 位移/0 扣点/0 计步/朝向不变
            r = await m.applyIntent(1, { type: 'moveGroup', moves: ks.map(k => ({ from: { row: k.row, col: k.col }, to: { row: k.row - 1, col: k.col } })) });
            assert(!r.ok && r.code === 'illegal_move', '锁定 right 的整组上移应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            ks.forEach((k, i) => at(mstate(g, k), [10, 12, 14][i], 11, 'right', 'right', 1, 5));
            assert(g.grid[9][11] === null && g.grid[11][11] === null && g.grid[13][11] === null, '被拒上移不应改动 grid');

            // 整组左移（反向）→ 拒绝
            r = await m.applyIntent(1, { type: 'moveGroup', moves: ks.map(k => ({ from: { row: k.row, col: k.col }, to: { row: k.row, col: k.col - 1 } })) });
            assert(!r.ok && r.code === 'illegal_move', '锁定 right 的整组左移应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            ks.forEach((k, i) => at(mstate(g, k), [10, 12, 14][i], 11, 'right', 'right', 1, 5));

            // 合法：同向整组再右移 → 免费，步数+1，位置到 col12
            r = await m.applyIntent(1, { type: 'moveGroup', moves: ks.map(k => ({ from: { row: k.row, col: k.col }, to: { row: k.row, col: k.col + 1 } })) });
            assert(r.ok && r.accepted.moves.length === 3, '同向整组再右移应成功：' + q({ ok: r.ok, code: r.code }));
            ks.forEach((k, i) => at(mstate(g, k), [10, 12, 14][i], 12, 'right', 'right', 2, 5));

            // 混合整组上移（已锁骑士 + 未移动平民）：改成 [civ, k1] 让可动平民领头，仍整组拒绝
            g.selectedPieces = [];
            r = await m.applyIntent(1, { type: 'moveGroup', moves: [
                { from: { row: 16, col: 10 }, to: { row: 15, col: 10 } },
                { from: { row: 10, col: 12 }, to: { row: 9, col: 12 } },
                { from: { row: 12, col: 12 }, to: { row: 11, col: 12 } }
            ] });
            assert(!r.ok && r.code === 'illegal_move', '混合骑士+平民上移应整组拒绝：' + q({ ok: r.ok, code: r.code }));
            at(mstate(g, civ), 16, 10, 'right', undefined, 0, 5);
            assert(g.grid[16][10] === civ && g.grid[15][10] === null, '混合被拒后平民不应被带移');
            ks.forEach((k, i) => at(mstate(g, k), [10, 12, 14][i], 12, 'right', 'right', 2, 5));

            // 合法混合整组右移：k1/k2 已付费免费，k3 已付费免费，civ 首移 1 AP → 5→4
            r = await m.applyIntent(1, { type: 'moveGroup', moves: [
                { from: { row: 16, col: 10 }, to: { row: 16, col: 11 } },
                { from: { row: 10, col: 12 }, to: { row: 10, col: 13 } },
                { from: { row: 12, col: 12 }, to: { row: 12, col: 13 } },
                { from: { row: 14, col: 12 }, to: { row: 14, col: 13 } }
            ] });
            assert(r.ok && r.accepted.moves.length === 4, '合法混合整组右移应成功：' + q({ ok: r.ok, code: r.code, acc: r.accepted }).slice(0, 300));
            at(mstate(g, civ), 16, 11, 'right', undefined, 1, 4);
            ks.forEach((k, i) => at(mstate(g, k), [10, 12, 14][i], 13, 'right', 'right', 3, 4));
            return '整组右移 AP8→5/锁 right/步1；上移+左移+混合上移全 illegal_move 且零副作用；同向右移免费；合法混合右移 civ 首移扣 1 → AP4';
        } finally { m.dispose(); }
    });

    await check('S3 跨回合重置：本回合锁 right 后经 P1→P2→P1 回到己方回合，锁清空且可按新首移方向（up）锁定', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            g.playerManager.setActionPoints(1, 8);
            const k = placeMatch(m, 'knight', 20, 10);
            let r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 10 }, to: { row: 20, col: 11 } });
            assert(r.ok, '首回合右移应成功：' + q({ code: r.code, err: r.error }));
            at(mstate(g, k), 20, 11, 'right', 'right', 1, 7);

            r = await m.applyIntent(1, { type: 'endTurn' });
            assert(r.ok, 'P1 结束回合应成功：' + q({ ok: r.ok, code: r.code }));
            r = await m.applyIntent(2, { type: 'endTurn' });
            assert(r.ok, 'P2 结束回合应成功：' + q({ ok: r.ok, code: r.code }));
            assert(m.currentPlayerId === 1, '应回到 P1 回合，实际 ' + m.currentPlayerId);
            assert(g.knightManager.getMoveDirection(k.id) === null, '新回合开始应清空骑士方向锁，实际 ' + g.knightManager.getMoveDirection(k.id));
            assert(g.movementManager.getPieceMoves(k.id) === 0, '新回合计步应重置，实际 ' + g.movementManager.getPieceMoves(k.id));

            const apBefore = g.playerManager.getActionPoints(1);
            r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 11 }, to: { row: 19, col: 11 } });
            assert(r.ok, '新回合应允许按新的首次移动方向（up）移动：' + q({ code: r.code, err: r.error }));
            at(mstate(g, k), 19, 11, 'up', 'up', 1, apBefore - 1);
            r = await m.applyIntent(1, { type: 'move', from: { row: 19, col: 11 }, to: { row: 19, col: 12 } });
            assert(!r.ok && r.code === 'illegal_move', '新回合锁定 up 后右移应被拒：' + q({ ok: r.ok, code: r.code }));
            at(mstate(g, k), 19, 11, 'up', 'up', 1, apBefore - 1);
            r = await m.applyIntent(1, { type: 'rotate', from: { row: 19, col: 11 }, direction: 'right' });
            assert(!r.ok && r.code === 'illegal_rotate', '新回合锁定 up 后转向 right 应被拒：' + q({ ok: r.ok, code: r.code }));
            at(mstate(g, k), 19, 11, 'up', 'up', 1, apBefore - 1);
            return '首回合锁 right；经 P2 回到 P1 后锁清空/计步归零 → 首移 up 锁 up/扣 1 AP；再右移+转向 right 均拒';
        } finally { m.dispose(); }
    });

    console.log('\n' + '─'.repeat(78));
    console.log(`「骑兵/骑士方向」专项回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
