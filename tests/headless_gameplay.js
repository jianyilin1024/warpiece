/**
 * headless_gameplay.js — 无头玩法测试（不渲染、不开浏览器）
 *
 * 与 headless_smoke.js 的分工：
 *   smoke    ：脚本能否加载、管理器能否构造、存档/数值/指示器/伤害数字
 *   gameplay ：真实管理器驱动的"可玩"行为 —— 攻击消耗、治疗上限、装填、
 *              阵型攻击限次、回合重置、移动扣点顺序
 *
 * 渲染相关的部分（抛射物飞行、帧动画、菜单面板）在这里用同步桩替代：
 * 它们是表现层，规则判定不依赖它们。
 *
 * 用法： node tests/headless_gameplay.js
 */
'use strict';

const H = require('./headless_smoke');

// 整个沙箱只创建一次：加载 index.html 的 67 个脚本（无浏览器）
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const runner = H.createChecker('无头玩法测试结果');
const check = runner.check;

const Unit = g('Unit');

/** 带可观测钱包的 game 桩（在 makeBattleGame 之上补玩法依赖） */
function makeGame() {
    const game = H.makeBattleGame(sandbox);

    const wallet = { 1: { ap: 10, gold: 100 }, 2: { ap: 10, gold: 100 } };
    game.wallet = wallet;
    game.playerManager = {
        currentPlayerId: 1,
        players: { 1: { gold: 100, units: [] }, 2: { gold: 100, units: [] } },
        getActionPoints: pid => wallet[pid].ap,
        consumeActionPoints(pid, n) {
            if (wallet[pid].ap < n) return false;
            wallet[pid].ap -= n;
            return true;
        },
        refundActionPoints(pid, n) { wallet[pid].ap += n; },
        consumeGold(pid, n) {
            if (wallet[pid].gold < n) return false;
            wallet[pid].gold -= n;
            return true;
        },
        addGold(pid, n) { wallet[pid].gold += n; },
        getGold: pid => wallet[pid].gold,
        hasUnitAttacked: () => false,
        recordUnitAttack() {},
        getDamageToTarget: () => 0,
        recordDamageToTarget() {}
    };

    game.movementManager = {
        pieceMoves: {},
        movedPieces: new Set(),
        getMoveDistance: () => 0,
        getPieceMoves: () => 0
    };
    game.shieldBearerManager = {
        getShieldBlockInfo: () => [],
        getProtectionRange: () => []
    };
    game.statusManager.hasMagicAttack = () => false;
    game.statusManager.getArmorBreakValue = () => 0;
    game.statusManager.getArmorPenetrationValue = () => 0;
    game.gridManager.isTerrainPassable = () => true;
    game.gridManager.normalizeCell = () => null;
    game.checkForAttacks = () => {};
    game.updateAttackBoxVisibility = () => {};
    game.updatePersistentDisplay = () => {};
    game.turnManager = { roundNumber: 3, isDaytime: true };
    game.checkAndHandleDeath = () => {};
    game.checkGameEnd = () => false;
    game.updateGameInfo = () => {};
    game.updateUnitInfo = () => {};
    game.emitOperation = () => {};
    game.handleUnitDeath = piece => { piece.isDead = true; };
    return game;
}

function unit(type, player, row, col, extra = {}) {
    const piece = new Unit(player, row, col, type);
    piece.id = `${type}_${player}_${row}_${col}`;
    Object.assign(piece, extra);
    return piece;
}

function place(game, piece) {
    game.grid[piece.row][piece.col] = piece;
    game.getPieceElement(piece.row, piece.col);
    return piece;
}

/* ══════════════════════════════════════════════════════════════ */

console.log('═══ 主游戏无头玩法测试（不渲染）═══\n');
console.log(`已按 index.html 顺序加载 ${H.scriptList().length} 个脚本（无浏览器 / 无 Canvas）\n`);

console.log('── A. 远程攻击：消耗与命中 ──');
check('弩手发射：扣 1 行动点 + 6 金币，命中后回到待装填', () => {
    const game = makeGame();
    const mgr = new (g('CrossbowmanManager'))(game);
    mgr.fireArrow = (attacker, target, callback) => { if (callback) callback(); }; // 抛射物是纯渲染

    const piece = place(game, unit('crossbowman', 1, 2, 2, { direction: 'right' }));
    const enemy = place(game, unit('civilian', 2, 2, 5, { health: 6 }));
    mgr.setCrossbowmanState(piece, 1);

    const before = { ap: game.wallet[1].ap, gold: game.wallet[1].gold };
    mgr.executeAttack(piece, { row: 2, col: 5, piece: enemy, distance: 3 });

    if (game.wallet[1].ap !== before.ap - 1) throw new Error(`行动点 ${before.ap}→${game.wallet[1].ap}（应 −1）`);
    if (game.wallet[1].gold !== before.gold - 6) throw new Error(`金币 ${before.gold}→${game.wallet[1].gold}（应 −6）`);
    if (enemy.health > 0) throw new Error(`目标未被击杀（血量 ${enemy.health}）`);
    if (mgr.getCrossbowmanState(piece) !== 0) throw new Error(`射击后状态=${mgr.getCrossbowmanState(piece)}（应 0）`);
    return `AP ${before.ap}→${game.wallet[1].ap}, 金币 ${before.gold}→${game.wallet[1].gold}`;
});

check('法师：扣 3 行动点，3x3 范围内敌人受伤', () => {
    const game = makeGame();
    const mgr = new (g('MageManager'))(game);
    mgr.playMageAttackAnimation = (attacker, r, c, callback) => { if (callback) callback(); };
    mgr.createExplosionEffect = () => {};

    const piece = place(game, unit('mage', 1, 2, 2));
    const primary = place(game, unit('civilian', 2, 2, 4, { health: 20 }));
    const splash = place(game, unit('civilian', 2, 3, 4, { health: 20 }));

    const before = game.wallet[1].ap;
    mgr.executeAttack(piece, [{ row: 2, col: 4, piece: primary, distance: 2 }]);

    if (game.wallet[1].ap !== before - 3) throw new Error(`行动点 ${before}→${game.wallet[1].ap}（应 −3）`);
    if (primary.health >= 20) throw new Error('主目标未被法术命中');
    if (splash.health >= 20) throw new Error('3x3 范围内第二个目标未被波及');
    if (piece.mageCurrentCooldown <= 0) throw new Error('未进入冷却');
    return `AP ${before}→${game.wallet[1].ap}，主目标 ${20 - primary.health} 伤`;
});

check('治疗师：治疗不超过上限，扣 1 行动点并进入冷却', () => {
    const game = makeGame();
    const mgr = new (g('HealerManager'))(game);
    mgr.playHealerAttackAnimation = (attacker, r, c, callback) => { if (callback) callback(); };

    const piece = place(game, unit('healer', 1, 3, 3));
    const ally = place(game, unit('civilian', 1, 3, 4, { health: 2, maxHealth: 8 }));

    const before = game.wallet[1].ap;
    mgr.executeAttack(piece, [{ row: 3, col: 4, piece: ally, distance: 1 }]);

    if (ally.health !== 8) throw new Error(`治疗上限失效：血量 ${ally.health}（应 8）`);
    if (game.wallet[1].ap !== before - 1) throw new Error(`行动点 ${before}→${game.wallet[1].ap}（应 −1）`);
    if (piece.healerCurrentCooldown <= 0) throw new Error('未进入冷却');
    if (!mgr.isUsed(piece)) throw new Error('未标记本回合已行动');
    return `血量 2→${ally.health}（上限 8），AP −1`;
});

check('象兵：八向占位计算正确（斜向不再退回水平占两格）', () => {
    const game = makeGame();
    const mgr = new (g('ElephantWarriorManager'))(game);
    const elephant = unit('elephant_warrior', 1, 5, 5);
    if (!elephant.armor || elephant.maxArmorDurability !== 12) {
        throw new Error('象兵护甲耐久上限未初始化：' + JSON.stringify({ armor: elephant.armor, max: elephant.maxArmorDurability }));
    }
    const cases = {
        right: [5, 6], left: [5, 4], up: [4, 5], down: [6, 5],
        'up-left': [4, 4], 'up-right': [4, 6], 'down-left': [6, 4], 'down-right': [6, 6]
    };
    for (const [dir, [r, c]] of Object.entries(cases)) {
        const cells = mgr.calculateOccupiedCells(5, 5, dir);
        if (!cells.some(x => x.row === r && x.col === c)) {
            throw new Error(`方向 ${dir} 的第二格应为 (${r},${c})，实际 ${JSON.stringify(cells)}`);
        }
    }
    return '8 向占位一致';
});

check('地形生成：噪声地形同 seed 可复现、基地连通', () => {
    const T = g('TerrainGenerator');
    if (!T) throw new Error('TerrainGenerator 未加载');
    const bases = [{ row: 15, col: 5, radius: 5 }, { row: 15, col: 44, radius: 5 }];
    const a = T.generate(20261213, 50, 30, { basePositions: bases });
    const b = T.generate(20261213, 50, 30, { basePositions: bases });
    if (JSON.stringify(a.terrainMap) !== JSON.stringify(b.terrainMap)) throw new Error('同 seed 地形不一致');
    if (!T.canReach(a.terrainMap, 50, 30, bases[0], bases[1])) throw new Error('双方基地不连通');
    for (const base of bases) {
        const cell = a.terrainMap[base.row][base.col];
        if (cell.terrain !== 'plains' || cell.height !== 0) throw new Error('基地安全区不是平原：' + JSON.stringify(cell));
    }
    let water = 0, mountain = 0;
    for (const row of a.terrainMap) for (const c of row) {
        if (c.terrain === 'water') water++;
        else if (c.terrain === 'mountain') mountain++;
    }
    if (water < 30 || water > 900) throw new Error('水量异常：' + water);
    if (mountain < 20 || mountain > 700) throw new Error('山地量异常：' + mountain);
    return `水 ${water} / 山 ${mountain} / 基地连通`;
});

check('在线权威模式：客户端不能用迷雾快照判胜负', () => {
    const game = makeGame();
    let called = false;
    game.battleManager = { checkGameEnd() { called = true; return true; } };
    game.isOnlineMode = true;
    game.authorityMode = true;
    const result = game.checkGameEnd();
    if (result !== false) throw new Error('在线权威客户端 checkGameEnd 应返回 false');
    if (called) throw new Error('在线权威客户端不应调用本地 battleManager.checkGameEnd');
    return '本地不判胜负，等待服务端 game_over';
});

check('床弩：一回合只能上弦一次，下一回合重置后可继续（设计规则）', () => {
    const game = makeGame();
    const mgr = new (g('BallistaManager'))(game);
    mgr.playStateAnimation = () => {};
    const piece = place(game, unit('ballista', 1, 2, 2, {
        direction: 'right', ballistaCurrentCooldown: 0,
        occupiedCells: [{ row: 2, col: 2 }, { row: 2, col: 3 }]
    }));
    game.selectedPiece = { row: piece.row, col: piece.col };
    game.playerManager.currentPlayerId = 1;
    if (!mgr.handleSpaceKey()) throw new Error('第一次上弦失败');
    if (mgr.getBallistaState(piece) !== 1) throw new Error('第一次上弦后 state 应为 1，实际 ' + mgr.getBallistaState(piece));
    if (game.wallet[1].ap !== 9) throw new Error('第一次上弦应扣 1 AP，实际 ' + game.wallet[1].ap);
    if (mgr.handleSpaceKey()) throw new Error('同一回合不应允许第二次上弦');
    if (mgr.getBallistaState(piece) !== 1) throw new Error('同一回合第二次上弦不应改变 state');
    if (game.wallet[1].ap !== 9) throw new Error('同回合被拒不应再扣 AP');
    piece.ballistaSpacePressedThisTurn = false;   // 模拟下一回合 resetTurnUsage
    if (!mgr.handleSpaceKey()) throw new Error('下一回合第二次上弦失败');
    if (mgr.getBallistaState(piece) !== 2) throw new Error('下一回合上弦后 state 应为 2，实际 ' + mgr.getBallistaState(piece));
    if (game.wallet[1].ap !== 8) throw new Error('第二次上弦应再扣 1 AP，实际 ' + game.wallet[1].ap);
    return 'state 0→1（AP−1/回合锁）→2（AP−1）';
});

check('床弩：装填后发射扣 8 金币，不再扣行动点', () => {
    const game = makeGame();
    const mgr = new (g('BallistaManager'))(game);
    mgr.playBallistaFireAnimation = (piece, element, callback) => { if (callback) callback(); };
    mgr.fireArrowProjectile = (piece, targets, callback) => { if (callback) callback(); };

    const piece = place(game, unit('ballista', 1, 2, 2, {
        direction: 'right', ballistaCurrentCooldown: 0, occupiedCells: [{ row: 2, col: 2 }]
    }));
    mgr.rotation = 0;   // 朝右
    const enemy = place(game, unit('civilian', 2, 2, 5, { health: 20 }));

    // 弩弓覆盖层（真实 DOM 才有；这里给个最小桩）
    game.getPieceElement(2, 2).querySelector = () => ({ style: {} });

    const beforeGold = game.wallet[1].gold;
    const beforeAp = game.wallet[1].ap;
    const fired = mgr.executeBallistaAttack(piece);

    if (!fired) throw new Error('发射没有返回成功');
    if (game.wallet[1].gold !== beforeGold - 8) {
        throw new Error(`金币 ${beforeGold}→${game.wallet[1].gold}（应 −8）`);
    }
    if (game.wallet[1].ap !== beforeAp) throw new Error(`发射不应扣 AP：${beforeAp}→${game.wallet[1].ap}`);
    if (enemy.health >= 20) throw new Error('目标未受伤');
    return `金币 ${beforeGold}→${game.wallet[1].gold}，AP 不变，目标 20→${enemy.health}`;
});

check('床弩：满弦后按当前弩头方向发射（手动瞄准）', () => {
    const game = makeGame();
    const mgr = new (g('BallistaManager'))(game);
    mgr.playBallistaFireAnimation = (piece, element, callback) => { if (callback) callback(); };
    mgr.fireArrowProjectile = (piece, targets, callback) => { if (callback) callback(); };
    mgr._rotateHeadVisual = () => {};

    const piece = place(game, unit('ballista', 1, 2, 2, {
        direction: 'right', ballistaCurrentCooldown: 0,
        ballistaState: 3, ballistaSpacePressedThisTurn: false, // 上回合已上好弦，本回合尚未行动
        occupiedCells: [{ row: 2, col: 2 }]
    }));
    mgr.rotation = 0; // 弩头已由玩家手动瞄准右边
    // 模拟“床弩脚下地块比 piece.height 高”：射线不能在自己的起点格就被挡住
    const ownCell = game.gridManager.getCellData(2, 2);
    if (ownCell) ownCell.height = 2;
    piece.height = 0;
    game.selectedPiece = { row: 2, col: 2, id: piece.id };
    const enemy = place(game, unit('civilian', 2, 2, 5, { health: 20 }));
    game.getPieceElement(2, 2).querySelector = () => ({ style: {} });
    const beforeGold = game.wallet[1].gold;
    const acted = mgr.handleSpaceKey();
    if (!acted) throw new Error('满弦后按空格没有发射');
    if (game.wallet[1].gold !== beforeGold - 8) throw new Error(`发射金币 ${beforeGold}→${game.wallet[1].gold}（应 −8）`);
    if (enemy.health >= 20) throw new Error('目标未受伤');
    if (mgr.getBallistaState(piece) !== 0) throw new Error('发射后 state 应回到 0');

    // 手动瞄准错误方向时允许空放：不自动转向、不伤目标，但仍消耗 8 金币并进入冷却
    const piece2 = place(game, unit('ballista', 1, 6, 2, {
        direction: 'right', ballistaCurrentCooldown: 0,
        ballistaState: 3, occupiedCells: [{ row: 6, col: 2 }]
    }));
    mgr.rotation = 180;
    game.selectedPiece = { row: 6, col: 2, id: piece2.id };
    const goldBeforeMiss = game.wallet[1].gold;
    const hpBeforeMiss = enemy.health;
    const missed = mgr.handleSpaceKey();
    if (!missed) throw new Error('弩头背对目标时应允许空放');
    if (game.wallet[1].gold !== goldBeforeMiss - 8) throw new Error('空放应扣 8 金币，实际 ' + game.wallet[1].gold);
    if (enemy.health !== hpBeforeMiss) throw new Error('空放不应伤到背向目标');
    if (mgr.getBallistaState(piece2) !== 0) throw new Error('空放后 state 应回到 0');
    return `弩头朝右命中，金币 ${beforeGold}→${game.wallet[1].gold}；背向空放扣 8 金币不伤目标`;
});

check('床弩：本回合刚上满弦也不能同回合发射，下回合才可空放', () => {
    const game = makeGame();
    const mgr = new (g('BallistaManager'))(game);
    mgr.playStateAnimation = () => {};
    mgr.playBallistaFireAnimation = (piece, element, callback) => { if (callback) callback(); };
    mgr.fireArrowProjectile = (piece, targets, callback) => { if (callback) callback(); };
    mgr._rotateHeadVisual = () => {};
    const piece = place(game, unit('ballista', 1, 2, 2, {
        direction: 'right', ballistaCurrentCooldown: 0,
        ballistaState: 2, ballistaSpacePressedThisTurn: false,
        occupiedCells: [{ row: 2, col: 2 }]
    }));
    mgr.rotation = 0;
    game.selectedPiece = { row: 2, col: 2, id: piece.id };
    if (!mgr.handleSpaceKey()) throw new Error('本回合上弦失败');
    if (mgr.getBallistaState(piece) !== 3) throw new Error('应上到满弦 state 3');
    const goldAfterWind = game.wallet[1].gold;
    if (mgr.handleSpaceKey()) throw new Error('本回合刚上满弦不应立刻发射');
    if (mgr.getBallistaState(piece) !== 3 || game.wallet[1].gold !== goldAfterWind) throw new Error('被拒发射不应改变状态/金币');
    piece.ballistaSpacePressedThisTurn = false; // 模拟下回合 resetTurnUsage
    if (!mgr.handleSpaceKey()) throw new Error('下回合应允许空放');
    if (mgr.getBallistaState(piece) !== 0 || game.wallet[1].gold !== goldAfterWind - 8) throw new Error('下回合空放结算不对');
    return '满弦当回合锁发射；下回合空放扣 8 金币并回到 state 0';
});

console.log('\n── B. 阵型与回合重置 ──');
check('长矛斜向楔形：每名成员各打 2 格（合计 6 格），不是阵眼单点 2 格', () => {
    const game = makeGame();
    const mgr = new (g('SpearmanManager'))(game);
    // 2×2 缺左上角：阵眼 (3,3)，三名长矛兵在其余三角
    const pieces = [
        place(game, unit('spearman', 1, 3, 4)),
        place(game, unit('spearman', 1, 4, 3)),
        place(game, unit('spearman', 1, 4, 4))
    ];
    const group = {
        id: 'diag_1', pieces, direction: 'up-left', isDiagonal: true,
        center: { row: 3, col: 3 }
    };
    const positions = mgr.getAttackPositions(group);
    const keys = positions.map(p => p.row + ',' + p.col).sort();
    const expected = ['0,1', '1,0', '1,1', '1,2', '2,1', '2,2'].sort();
    if (keys.length !== 6) throw new Error('我应得 6 个攻击格，实际 ' + keys.length + '：' + keys.join(' '));
    if (keys.join('|') !== expected.join('|')) throw new Error('攻击格不对：' + keys.join(' ') + '，期望 ' + expected.join(' '));
    if (!positions.every(p => p.fromPiece && pieces.includes(p.fromPiece))) throw new Error('每个攻击格应带 fromPiece');
    const perPiece = new Map(pieces.map(p => [p.id, 0]));
    for (const p of positions) perPiece.set(p.fromPiece.id, perPiece.get(p.fromPiece.id) + 1);
    if ([...perPiece.values()].some(n => n !== 2)) throw new Error('每名成员应正好 2 格：' + JSON.stringify([...perPiece.values()]));
    return positions.map(p => p.row + ',' + p.col).join(' ');
});

check('长矛斜向楔形：单体攻击按 2/3 格距离判定，且只消耗该成员', () => {
    const game = makeGame();
    const mgr = new (g('SpearmanManager'))(game);
    mgr.hasShieldBearerInPath = () => false;
    mgr.playAttackAnimation = () => {};
    const pieces = [
        place(game, unit('spearman', 1, 3, 4)),
        place(game, unit('spearman', 1, 4, 3)),
        place(game, unit('spearman', 1, 4, 4))
    ];
    // 目标：从 (4,4) 往 up-left 距离 2 → (2,2)；从 (4,3) 往 up-left 距离 2 → (2,1)
    const enemy1 = place(game, unit('civilian', 2, 2, 2, { health: 20 }));
    const enemy2 = place(game, unit('civilian', 2, 2, 1, { health: 20 }));
    mgr._getPieceById = id => pieces.find(p => p.id === id) || null;

    const first = mgr.executeAttack(pieces[2]);          // (4,4) → (2,2)
    if (!first) throw new Error('斜向单体攻击未生效');
    if (enemy1.health >= 20) throw new Error('目标 (2,2) 未受伤');
    if (!mgr.attacksThisTurn.has(pieces[2].id)) throw new Error('攻击后未标记该成员已攻击');
    if (mgr.executeAttack(pieces[2])) throw new Error('同一成员本回合被允许攻击第二次');

    const second = mgr.executeAttack(pieces[1]);         // (4,3) → (2,1)
    if (!second) throw new Error('另一名成员应能攻击自己的射线');
    if (enemy2.health >= 20) throw new Error('目标 (2,1) 未受伤');
    if (mgr.attacksThisTurn.has(pieces[0].id)) throw new Error('未攻击的第三名成员不应被标记');
    return '单体攻击命中距离 2 的目标；只标记出手成员';
});

check('长矛楔形：同一阵型每回合只能攻击一次', () => {
    const game = makeGame();
    game.formationManager = new (g('FormationManager'))(game);
    game.formationManager.refreshRegistry();
    const mgr = new (g('SpearmanManager'))(game);
    mgr.hasShieldBearerInPath = () => false;
    mgr.playAttackAnimation = () => {};

    const pieces = [
        place(game, unit('spearman', 1, 3, 3)),
        place(game, unit('spearman', 1, 5, 3)),
        place(game, unit('spearman', 1, 4, 4))
    ];
    const enemy = place(game, unit('civilian', 2, 4, 0, { health: 20 }));
    game.formationManager.refreshRegistry();
    const group = (mgr.findSpearmanWedgeGroups(1) || []).find(g => g.pieces.length === 3);
    if (!group) throw new Error('真实楔形阵容未被引擎识别');

    const first = mgr.executeFormationAttack(group);
    const hpAfterFirst = enemy.health;
    const second = mgr.executeFormationAttack(group);

    if (!first) throw new Error('首次阵型攻击未生效');
    if (hpAfterFirst >= 20) throw new Error('首次攻击未造成伤害');
    const formationObj = game.formationManager.getFormations().find(f => f.kind === 'spearman_wedge');
    if (!formationObj || formationObj.attackUsedThisTurn !== true) {
        throw new Error('阵型对象没有记录本回合攻击消耗');
    }
    if (second) throw new Error('同一阵型在同一回合被允许第二次攻击');
    if (enemy.health !== hpAfterFirst) throw new Error('第二次攻击仍造成了伤害');
    return `首次 ${20 - hpAfterFirst} 伤，第二次被拒绝`;
});

check('阵型对象切换长矛攻击范围：管理器按对象给的格子攻击，而不是旧几何', () => {
    const game = makeGame();
    game.formationManager = new (g('FormationManager'))(game);
    const mgr = new (g('SpearmanManager'))(game);
    mgr.hasShieldBearerInPath = () => false;
    mgr.playAttackAnimation = () => {};

    const pieces = [
        place(game, unit('spearman', 1, 3, 3)),
        place(game, unit('spearman', 1, 5, 3)),
        place(game, unit('spearman', 1, 4, 4))
    ];
    const enemyAtObjectCell = place(game, unit('civilian', 2, 4, 0, { health: 20 }));
    const enemyAtLegacyCell = place(game, unit('civilian', 2, 3, 0, { health: 20 }));
    game.formationManager.refreshRegistry();
    const group = (mgr.findSpearmanWedgeGroups(1) || []).find(gp => gp.pieces.length === 3);
    if (!group) throw new Error('真实楔形阵容未被引擎识别');
    const formation = game.formationManager.getFormations().find(f => f.kind === 'spearman_wedge');
    if (!formation) throw new Error('注册表里没有 Formation 对象');

    // 把阵型对象切换后的成员范围改成只允许 (4,0)；旧几何还会打 (3,0)
    for (const key of Object.keys(formation.unitAttackRanges)) formation.unitAttackRanges[key] = [];
    formation.unitAttackRanges[pieces[2].id] = [{ row: 4, col: 0 }];
    formation.attackCells = [{ row: 4, col: 0 }];
    formation.rangeSwitch.ranges = formation.unitAttackRanges;

    const hpObject = enemyAtObjectCell.health;
    const hpLegacy = enemyAtLegacyCell.health;
    const ok = mgr.executeFormationAttack(group);
    if (!ok) throw new Error('攻击没有执行');
    if (enemyAtObjectCell.health >= hpObject) throw new Error('对象范围内的目标没有受伤');
    if (enemyAtLegacyCell.health !== hpLegacy) throw new Error('管理器仍在按旧几何攻击对象范围外的目标');
    return '只打对象给的范围 (4,0)，未打旧几何的 (3,0)';
});

check('阵型对象提供剑兵攻击范围：管理器按 formationAttackCells 攻击', () => {
    const game = makeGame();
    game.formationManager = new (g('FormationManager'))(game);
    const mgr = new (g('SwordWarriorManager'))(game);
    mgr.playAttackAnimation = () => {};

    const swords = [
        place(game, unit('sword_warrior', 1, 2, 2)),
        place(game, unit('sword_warrior', 1, 3, 3))
    ];
    const inFormationCell = place(game, unit('civilian', 2, 2, 3, { health: 20 }));
    const outsideFormationCell = place(game, unit('civilian', 2, 1, 2, { health: 20 }));
    game.formationManager.refreshRegistry();
    const group = (mgr.findSwordWarriorFormationGroups(1) || []).find(gp => gp.pieces.length === 2);
    if (!group) throw new Error('剑兵传统阵未被引擎识别');
    const formation = game.formationManager.getFormations().find(f => f.kind === 'sword_traditional');
    if (!formation) throw new Error('注册表里没有剑兵 Formation 对象');

    // 阵型对象只提供 (2,3) 这一格；旧几何是 8 格，不会再打 (1,2)
    formation.formationAttackCells = [{ row: 2, col: 3 }];
    formation.formationAttackRange = [{ row: 2, col: 3 }];
    formation.attackCells = [{ row: 2, col: 3 }];

    const hpInside = inFormationCell.health;
    const hpOutside = outsideFormationCell.health;
    const ok = mgr.executeAttack(group);
    if (!ok) throw new Error('攻击没有执行');
    if (inFormationCell.health >= hpInside) throw new Error('阵型攻击范围目标没有受伤');
    if (outsideFormationCell.health !== hpOutside) throw new Error('管理器仍在打阵型对象范围外的格子');
    return '只打阵型对象给的 (2,3)';
});

check('回合切换：反击标记复位、攻击记录清空、阵型限次解除', () => {
    const game = makeGame();
    const TurnManager = g('TurnManager');
    const tm = new TurnManager(game);

    const piece = place(game, unit('civilian', 1, 1, 1, { hasAttacked: true }));
    game.attackManager.recordAttack(1, 'test-key', 2, 3);

    tm.resetAllManagersTurnUsage(1, 2);

    if (piece.hasAttacked) throw new Error('hasAttacked 未复位');
    if (game.attackManager.hasAttacked(1, 'test-key', 2, 3)) throw new Error('攻击记录未清空');

    // 长矛阵型限次也应随回合重置
    const mgr = new (g('SpearmanManager'))(game);
    mgr.hasShieldBearerInPath = () => false;
    mgr.playAttackAnimation = () => {};
    const pieces = [
        place(game, unit('spearman', 1, 6, 2)),
        place(game, unit('spearman', 1, 7, 2)),
        place(game, unit('spearman', 1, 8, 2))
    ];
    const enemy = place(game, unit('civilian', 2, 6, 5, { health: 40 }));
    const group = { id: 'wedge_2', pieces, direction: 'right', isDiagonal: false };
    mgr.executeFormationAttack(group);
    const afterFirst = enemy.health;
    mgr.resetTurnUsage(2);
    mgr.executeFormationAttack(group);
    if (enemy.health >= afterFirst) throw new Error('回合重置后阵型仍无法再次攻击');
    return `hasAttacked=false，攻击记录清空，阵型次回合可再攻击`;
});

console.log('\n── C. 回合外攻击：仅剑兵/长矛合法迎击，主动单位不再被动反击 ──');
check('通用贴邻反击已停用：弓手不因敌人移动进射线而被动射击（8bxg 根因）', () => {
    const game = makeGame();
    const mgr = new (g('MovementManager'))(game);
    game.archerManager = new (g('ArcherManager'))(game);

    // 敌方弓手朝左，射程覆盖 (2,3)
    const enemy = place(game, unit('archer', 2, 2, 6, { direction: 'left' }));
    game.unitRegistry.add(enemy);

    const moved = place(game, unit('civilian', 1, 2, 3, { moveSpeed: 3 }));
    const hpBefore = moved.health;

    const ret = mgr._executeAdjacentCounterattacks(moved);
    if (moved.health !== hpBefore) throw new Error(`弓手仍被移动触发被动射击：${hpBefore}→${moved.health}`);
    if (enemy.hasAttacked) throw new Error('弓手被标记 hasAttacked（不应触发通用反击）');
    if (ret !== false) throw new Error('通用反击应恒返回 false（未触发）');

    // 连续调用/回合重置后仍是 no-op（旧回合外标记不再由该入口维护）
    const TurnManager = g('TurnManager');
    new TurnManager(game).resetAllManagersTurnUsage(2, 1);
    mgr._executeAdjacentCounterattacks(moved);
    if (moved.health !== hpBefore || enemy.hasAttacked) throw new Error('回合重置后通用反击不应恢复');
    return `移动进弓手射线：HP ${hpBefore} 不变、hasAttacked=false；_executeAdjacentCounterattacks 恒 false`;
});

check('合法回合外迎击保留：剑兵传统阵（2 人斜向）在敌人移动进阵型攻击格时反击；单剑兵不攻击', () => {
    const game = makeGame();
    const FormationManager = g('FormationManager');
    const SwordWarriorManager = g('SwordWarriorManager');
    game.formationManager = new FormationManager(game);
    const mgr = new SwordWarriorManager(game);
    mgr.playAttackAnimation = () => {};

    // 单剑兵 P2：(5,5)；P1 平民移动到相邻 (5,6) → 单剑兵不能攻击
    const lone = place(game, unit('sword_warrior', 2, 5, 5));
    const nearLone = place(game, unit('civilian', 1, 5, 6, { health: 20 }));
    game.formationManager.refreshRegistry();
    mgr.checkAndExecuteOutOfTurnAttacks(nearLone);
    if (nearLone.health !== 20) throw new Error('单剑兵不应迎击（HP ' + nearLone.health + '）');

    // 补上对角同伴 (6,6) 成合法 2×2 传统阵；P1 平民 (5,6) 位于该阵攻击格
    const mate = place(game, unit('sword_warrior', 2, 6, 6));
    game.formationManager.refreshRegistry();
    if (mgr.findSwordWarriorFormationGroups(2).length !== 1) throw new Error('合法对角双剑兵应识别为 1 个传统阵');
    const enemy = place(game, unit('civilian', 1, 5, 6, { health: 20 }));
    game.unitRegistry.add(enemy);
    mgr.checkAndExecuteOutOfTurnAttacks(enemy);
    if (enemy.health >= 20) throw new Error('合法剑兵传统阵迎击未命中（HP ' + enemy.health + '）');
    if (lone.health < 8 || mate.health < 8) throw new Error('迎击不应误伤剑兵自身');
    return `单剑兵不触发（HP20）；成对后迎击命中，P1 平民 HP 20→${enemy.health}`;
});

console.log('\n── D. 移动与行动点 ──');
check('移动：确认框取消不扣行动点', () => {
    const game = makeGame();
    const mgr = new (g('MovementManager'))(game);
    const piece = place(game, unit('civilian', 1, 2, 2, { moveSpeed: 3 }));
    game.willBeAttacked = () => true;
    sandbox.confirm = () => false;   // 玩家点“取消”

    const before = game.wallet[1].ap;
    mgr.movePiece(2, 2, 2, 3);

    if (game.wallet[1].ap !== before) throw new Error(`行动点被白扣：${before}→${game.wallet[1].ap}`);
    if (game.grid[2][2] !== piece) throw new Error('取消后单位仍被移动');
    return 'AP 不变、单位原地';
});

check('移动：不可通行地形不扣行动点；可通行时扣 1 点并落位', () => {
    const game = makeGame();
    const mgr = new (g('MovementManager'))(game);
    const piece = place(game, unit('civilian', 1, 4, 2, { moveSpeed: 3 }));
    game.willBeAttacked = () => false;
    sandbox.confirm = () => true;

    game.gridManager.isTerrainPassable = () => false;
    const before = game.wallet[1].ap;
    mgr.movePiece(4, 2, 4, 3);
    if (game.wallet[1].ap !== before) throw new Error(`不可通行仍扣点：${before}→${game.wallet[1].ap}`);
    if (game.grid[4][2] !== piece) throw new Error('不可通行仍移动了单位');

    game.gridManager.isTerrainPassable = () => true;
    mgr.movePiece(4, 2, 4, 3);
    if (game.wallet[1].ap !== before - 1) throw new Error(`可通行移动扣点异常：${before}→${game.wallet[1].ap}`);
    if (game.grid[4][3] !== piece) throw new Error('单位未落位');
    return `两次无效移动不扣点；有效移动 AP −1（${before}→${game.wallet[1].ap}）`;
});

const failed = runner.summary();
process.exit(failed ? 1 : 0);
