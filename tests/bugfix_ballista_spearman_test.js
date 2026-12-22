#!/usr/bin/env node
/**
 * bugfix_ballista_spearman_test.js — 公共 BUG 板 3 条修复回归（无头，不渲染）
 *
 * 覆盖：
 *  A. bug-20261222-021954-vgov 床弩射一次后无法上弦：
 *     - 冷却只限制“发射”，不限制“上弦”；开火后的冷却回合仍可上弦；
 *     - 冷却按己方回合开始递减（敌方回合开始不递减），冷却中满弦仍不可发射；
 *     - 冷却结束且满弦后（下一回合）可再次发射；同回合上满不可发射；
 *     - 人类空格路径（handleSpaceKey）与 AI autoAttack 路径一致。
 *  B. bug-20261220-084719-srs4 长矛兵按空格主动攻击：
 *     - 单选/多选按空格（keydown / handleSpaceKey / key:space 兜底）均不攻击；
 *     - 阵型自动攻击、回合外迎击（进入攻击范围）仍正常造成伤害。
 *  C. bug-20261220-084547-gq7p 一名长矛兵攻击全组播放动画：
 *     - executeFormationAttack / executeOutOfTurnAttack 只对实际命中目标的成员播放动画；
 *     - 并逐单位锁定：只锁定实际命中成员、不锁同组未命中成员（范围按该成员当前位置相对计算）；
 *     - 伤害、阵型攻击计数（每回合每组 1 次）、阵型对象 attackUsedThisTurn 保持不变。
 *
 * 用法：node tests/bugfix_ballista_spearman_test.js
 */
'use strict';

const H = require('./headless_smoke');

// 整个沙箱只创建一次：加载 index.html 的全部脚本（无浏览器）
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const Unit = g('Unit');
const runner = H.createChecker('BUG 修复（床弩冷却/长矛空格/阵型动画）测试结果');
const check = runner.check;

/** 带可观测钱包的 game 桩（真实 AttackManager + BattleManager + UnitRegistry + MouseHandler） */
function makeGame() {
    const game = H.makeBattleGame(sandbox);

    const wallet = { 1: { ap: 100, gold: 100 }, 2: { ap: 100, gold: 100 } };
    game.wallet = wallet;
    game.gameActive = true;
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
    game.displayManager = { showMessage() {} };
    game.selectedPieces = [];
    game.selectedPiece = null;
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
    if (game.unitRegistry) game.unitRegistry.add(piece);
    return piece;
}

/** 模拟真实 endTurn 顺序：先切到 nextPlayer（currentPlayerId 已变更），再重置全部管理器回合状态 */
function passTurn(game, from, to) {
    game.playerManager.currentPlayerId = to;
    game.turnManager.resetAllManagersTurnUsage(from, to);
}

function makeBallistaGame() {
    const game = makeGame();
    const TurnManager = g('TurnManager');
    game.turnManager = new TurnManager(game);
    game.turnManager.roundNumber = 1;

    const mgr = new (g('BallistaManager'))(game);
    game.ballistaManager = mgr;
    // 表现层动画/抛射物全部同步短路，聚焦规则与状态机
    mgr.playStateAnimation = () => {};
    mgr.playBallistaFireAnimation = (piece, element, callback) => { if (callback) callback(); };
    mgr.fireArrowProjectile = (piece, targets, callback) => { if (callback) callback(); };
    mgr._rotateHeadVisual = () => {};

    const piece = place(game, unit('ballista', 1, 4, 4, {
        direction: 'right',
        ballistaCurrentCooldown: 0,
        ballistaAttackCooldown: 3,
        ballistaState: 0,
        ballistaHasMovedThisTurn: false,
        ballistaHasAttackedThisTurn: false,
        ballistaSpacePressedThisTurn: false,
        occupiedCells: [{ row: 4, col: 4 }]
    }));
    const enemy = place(game, unit('civilian', 2, 4, 7, { health: 100, maxHealth: 100 }));
    game.selectedPiece = { row: piece.row, col: piece.col };
    return { game, mgr, piece, enemy };
}

function snapshotBallista(game, piece, enemy) {
    return {
        state: piece.ballistaState,
        cooldown: piece.ballistaCurrentCooldown,
        pressed: !!piece.ballistaSpacePressedThisTurn,
        moved: !!piece.ballistaHasMovedThisTurn,
        attacked: !!piece.ballistaHasAttackedThisTurn,
        ap: game.wallet[1].ap,
        gold: game.wallet[1].gold,
        hp: enemy.health
    };
}

/** 生成 3 名长矛兵的标准楔形（阵眼 (4,3)，方向 left）：3_3 打 (3,0)，5_3 打 (5,0)，4_4 打 (4,1)/(4,0) */
function makeSpearmanGame() {
    const game = makeGame();
    game.formationManager = new (g('FormationManager'))(game);
    const mgr = new (g('SpearmanManager'))(game);
    game.spearmanManager = mgr;
    const pieces = [
        place(game, unit('spearman', 1, 3, 3)),
        place(game, unit('spearman', 1, 5, 3)),
        place(game, unit('spearman', 1, 4, 4))
    ];
    game.formationManager.refreshRegistry();
    const group = mgr.findSpearmanWedgeGroups(1).find(grp => grp.pieces.length === 3);
    if (!group) throw new Error('测试布置失败：未识别出 3 人长矛楔形');
    return { game, mgr, pieces, group, byId: id => pieces.find(p => p.id === id) };
}

function spyAnimations(mgr) {
    const calls = [];
    mgr.playAttackAnimation = (piece, direction) => {
        calls.push({ id: piece.id, direction });
    };
    return calls;
}

/* ══════════════════════════════════════════════════════════════ */
console.log('═══ BUG 修复回归：床弩冷却 / 长矛兵空格 / 阵型动画（无头）═══\n');

console.log('── A. 床弩射一次后无法上弦（bug-20261222-021954-vgov）──');

check('BUG-1 床弩：开火后冷却中仍可继续上弦；冷却结束可再次发射（人类空格路径）', () => {
    const { game, mgr, piece, enemy } = makeBallistaGame();
    if (piece.ballistaState !== 0 || game.wallet[1].ap !== 100) throw new Error('初始状态异常');

    // 第 1~3 个己方回合：每回合上弦一段（同回合第二次拒绝）
    for (let step = 1; step <= 3; step++) {
        const beforeAp = game.wallet[1].ap;
        if (!mgr.handleSpaceKey()) throw new Error(`第 ${step} 段上弦失败（state=${piece.ballistaState}）`);
        if (piece.ballistaState !== step) throw new Error(`第 ${step} 段后 state 应为 ${step}，实际 ${piece.ballistaState}`);
        if (game.wallet[1].ap !== beforeAp - 1) throw new Error(`第 ${step} 段应扣 1 AP：${beforeAp}→${game.wallet[1].ap}`);
        if (piece.ballistaSpacePressedThisTurn !== true) throw new Error('上弦后应标记本回合已上弦');
        if (mgr.handleSpaceKey()) throw new Error('同一回合不应允许第二次上弦');
        passTurn(game, 1, 2);   // P1 结束 → P2（不应递减 P1 冷却）
        passTurn(game, 2, 1);   // P2 结束 → P1（己方回合开始，冷却 -1）
    }
    let s = snapshotBallista(game, piece, enemy);
    if (s.state !== 3 || s.pressed !== false || s.cooldown !== 0) throw new Error('第 4 个己方回合开始状态应为满弦/未行动/冷却0：' + JSON.stringify(s));

    // 发射：扣 8 金币、不扣 AP、回 state0、进入冷却 3
    const beforeFire = snapshotBallista(game, piece, enemy);
    mgr.rotation = 0;
    if (!mgr.handleSpaceKey()) throw new Error('满弦后按空格发射失败');
    s = snapshotBallista(game, piece, enemy);
    if (s.state !== 0 || s.cooldown !== 3 || s.gold !== beforeFire.gold - 8 || s.hp !== beforeFire.hp - 20) {
        throw new Error('发射结算不对：' + JSON.stringify({ beforeFire, after: s }));
    }
    if (s.ap !== beforeFire.ap) throw new Error(`发射不应扣行动点：${beforeFire.ap}→${s.ap}`);
    if (!s.attacked || !s.pressed) throw new Error('发射后应标记已攻击/已上弦锁');

    // 同回合：不能再次上弦/发射
    if (mgr.handleSpaceKey()) throw new Error('发射后的同一回合不应再上弦');
    const afterSame = snapshotBallista(game, piece, enemy);
    if (JSON.stringify(afterSame) !== JSON.stringify(s)) throw new Error('同回合被拒不应改变状态/金币/血量：' + JSON.stringify({ s, afterSame }));

    // P1→P2：敌方回合开始，不应递减 P1 的冷却；但本回合标记已重置
    passTurn(game, 1, 2);
    s = snapshotBallista(game, piece, enemy);
    if (s.cooldown !== 3) throw new Error('敌方回合开始不应递减 P1 床弩冷却，实际 ' + s.cooldown);
    if (s.pressed || s.moved || s.attacked) throw new Error('新回合应按管理器 resetTurnUsage 复位本回合标记：' + JSON.stringify(s));

    // P2→P1：己方回合开始，冷却 3→2
    passTurn(game, 2, 1);
    s = snapshotBallista(game, piece, enemy);
    if (s.cooldown !== 2) throw new Error('新己方回合开始冷却应 3→2，实际 ' + s.cooldown);
    if (s.state !== 0 || s.pressed) throw new Error('新己方回合开始应为未上弦/可行动：' + JSON.stringify(s));

    // 核心回归：冷却 2 时仍可上弦（修复前 handleSpaceKey 被 cooldown>0 直接拦截）
    const apBeforeCdWind = game.wallet[1].ap;
    if (!mgr.handleSpaceKey()) throw new Error('冷却中按空格应允许上弦（冷却只限制发射），修复前会失败');
    s = snapshotBallista(game, piece, enemy);
    if (s.state !== 1 || s.cooldown !== 2 || s.ap !== apBeforeCdWind - 1) {
        throw new Error('冷却中上弦结果不对（应为 state1/冷却保持2/AP-1）：' + JSON.stringify(s));
    }
    passTurn(game, 1, 2); passTurn(game, 2, 1);
    s = snapshotBallista(game, piece, enemy);
    if (s.cooldown !== 1 || s.state !== 1) throw new Error('下一己方回合应为冷却1/state1：' + JSON.stringify(s));
    if (!mgr.handleSpaceKey() || piece.ballistaState !== 2) throw new Error('冷却 1 时第二段上弦失败');
    passTurn(game, 1, 2); passTurn(game, 2, 1);
    s = snapshotBallista(game, piece, enemy);
    if (s.cooldown !== 0 || s.state !== 2) throw new Error('再下一己方回合应为冷却0/state2：' + JSON.stringify(s));
    if (!mgr.handleSpaceKey() || piece.ballistaState !== 3) throw new Error('冷却归零后第三段上弦失败');
    if (mgr.handleSpaceKey()) throw new Error('本回合刚上满第 3 段仍不应允许发射');
    if (piece.ballistaState !== 3) throw new Error('被拒发射不应改变已满弦状态');
    passTurn(game, 1, 2); passTurn(game, 2, 1);
    s = snapshotBallista(game, piece, enemy);
    if (s.cooldown !== 0 || s.pressed !== false || s.state !== 3) throw new Error('再次轮到 P1 时应可发射：' + JSON.stringify(s));

    // 第二次发射：验证冷却结束后确实能再次射箭
    const beforeSecond = snapshotBallista(game, piece, enemy);
    if (!mgr.handleSpaceKey()) throw new Error('冷却结束后的第二次发射失败');
    s = snapshotBallista(game, piece, enemy);
    if (s.gold !== beforeSecond.gold - 8 || s.hp !== beforeSecond.hp - 20 || s.state !== 0 || s.cooldown !== 3) {
        throw new Error('第二次发射结算不对：' + JSON.stringify({ beforeSecond, after: s }));
    }
    if (s.ap !== beforeSecond.ap) throw new Error('第二次发射不应扣行动点');
    return '上弦 3 段→发射(金币-8/敌HP-20/冷却3)→冷却2/1 中继续上弦→冷却0 再发射；冷却按己方回合递减';
});

check('BUG-1 床弩：冷却只锁发射——满弦冷却中空格/点击被拒且不改状态，冷却归零后可发射', () => {
    const { game, mgr, piece, enemy } = makeBallistaGame();
    piece.ballistaState = 3;
    piece.ballistaCurrentCooldown = 2;
    piece.ballistaSpacePressedThisTurn = false;
    mgr.rotation = 0;
    const base = snapshotBallista(game, piece, enemy);

    if (mgr.handleSpaceKey()) throw new Error('满弦但冷却中不应允许空格发射');
    let s = snapshotBallista(game, piece, enemy);
    if (JSON.stringify(s) !== JSON.stringify(base)) throw new Error('冷却中空格被拒不应改变状态/金币/血量：' + JSON.stringify({ base, s }));
    if (piece.ballistaState !== 3) throw new Error('冷却中发射被拒应保持满弦 state3');

    if (mgr.tryFireAtCell(piece, enemy.row, enemy.col)) throw new Error('满弦但冷却中不应允许点击目标发射');
    s = snapshotBallista(game, piece, enemy);
    if (JSON.stringify(s) !== JSON.stringify(base)) throw new Error('冷却中点击发射被拒不应改变状态：' + JSON.stringify({ base, s }));

    // 第一轮己方回合开始：冷却 2→1，仍不可发射
    passTurn(game, 1, 2); passTurn(game, 2, 1);
    if (piece.ballistaCurrentCooldown !== 1) throw new Error('一轮后冷却应 2→1，实际 ' + piece.ballistaCurrentCooldown);
    if (mgr.handleSpaceKey()) throw new Error('冷却 1 时不应允许发射');
    if (piece.ballistaState !== 3 || game.wallet[1].gold !== base.gold || enemy.health !== base.hp) throw new Error('冷却 1 发射被拒不应有副作用');
    // 再等一轮：冷却 1→0
    passTurn(game, 1, 2); passTurn(game, 2, 1);
    if (piece.ballistaCurrentCooldown !== 0) throw new Error('两轮后冷却应归零，实际 ' + piece.ballistaCurrentCooldown);
    const beforeOk = snapshotBallista(game, piece, enemy);
    if (!mgr.handleSpaceKey()) throw new Error('冷却归零后满弦空格应允许发射');
    s = snapshotBallista(game, piece, enemy);
    if (s.gold !== beforeOk.gold - 8 || s.hp !== beforeOk.hp - 20 || s.state !== 0 || s.cooldown !== 3) {
        throw new Error('冷却归零后发射结算不对：' + JSON.stringify({ beforeOk, after: s }));
    }
    return '冷却2/1 时满弦发射被拒（状态不变）；冷却0 后空格发射成功，金币-8/敌HP-20/新冷却3';
});

check('BUG-1 床弩 AI autoAttack：冷却中继续上弦，冷却中满弦不发射，冷却归零后自动瞄准发射', () => {
    const { game, mgr, piece, enemy } = makeBallistaGame();
    piece.ballistaCurrentCooldown = 2;
    piece.ballistaSpacePressedThisTurn = false;

    if (!mgr.autoAttack(piece)) throw new Error('AI 冷却中应继续上弦（修复前被 cooldown>0 拦截）');
    if (piece.ballistaState !== 1 || piece.ballistaCurrentCooldown !== 2 || game.wallet[1].ap !== 99) {
        throw new Error('AI 冷却中上弦结果不对：' + JSON.stringify(snapshotBallista(game, piece, enemy)));
    }
    piece.ballistaSpacePressedThisTurn = false;
    if (!mgr.autoAttack(piece) || piece.ballistaState !== 2) throw new Error('AI 第二段上弦失败');
    piece.ballistaSpacePressedThisTurn = false;
    if (!mgr.autoAttack(piece) || piece.ballistaState !== 3) throw new Error('AI 第三段上弦失败');
    piece.ballistaSpacePressedThisTurn = false;

    const beforeBlocked = snapshotBallista(game, piece, enemy);
    if (mgr.autoAttack(piece)) throw new Error('AI 满弦但冷却中不应发射');
    const blocked = snapshotBallista(game, piece, enemy);
    if (JSON.stringify(blocked) !== JSON.stringify(beforeBlocked)) throw new Error('AI 冷却中发射被拒不应有副作用：' + JSON.stringify({ beforeBlocked, blocked }));

    piece.ballistaCurrentCooldown = 0;
    if (!mgr.autoAttack(piece)) throw new Error('AI 冷却归零后满弦应自动发射');
    const fired = snapshotBallista(game, piece, enemy);
    if (fired.state !== 0 || fired.cooldown !== 3 || fired.gold !== beforeBlocked.gold - 8 || fired.hp !== beforeBlocked.hp - 20) {
        throw new Error('AI 发射结算不对：' + JSON.stringify({ beforeBlocked, fired }));
    }
    return '冷却2中三段上弦(AI)；满弦冷却2不发射；冷却0自动发射(-8金/敌HP-20/冷却3)';
});

console.log('\n── B. 长矛兵空格主动攻击移除（bug-20261220-084719-srs4）──');

check('BUG-2 长矛兵：单选/多选按空格（keydown / handleSpaceKey / key:space 兜底）均不主动攻击', () => {
    const { game, mgr, group, byId } = makeSpearmanGame();
    const enemy = place(game, unit('civilian', 2, 3, 0, { health: 100, maxHealth: 100 }));
    let manualCalls = 0;
    let execCalls = 0;
    const origHandle = mgr.handleAttackKey.bind(mgr);
    const origExec = mgr.executeAttack.bind(mgr);
    mgr.handleAttackKey = (...args) => { manualCalls++; return origHandle(...args); };
    mgr.executeAttack = (...args) => { execCalls++; return origExec(...args); };
    const anims = spyAnimations(mgr);

    const effects = new (g('FormationEffectsManager'))(game);
    game.formationEffectsManager = effects;
    const kh = new (g('KeyboardHandler'))(game);
    game.keyboardHandler = kh;
    game.selectedPieces = [];
    const selected = [];
    game.selectionManager = { getSelectedUnits: () => selected };
    const center = byId('spearman_1_4_4');
    game.selectedPiece = { row: center.row, col: center.col };

    try {
        // 1) 单选长矛兵 + 真实 keydown 空格
        selected.length = 0; selected.push(center);
        kh.handleKeyDown({ key: ' ', preventDefault() {} });
        if (manualCalls || execCalls || anims.length) throw new Error('单选按空格仍触发长矛攻击：' + JSON.stringify({ manualCalls, execCalls, anims }));
        if (enemy.health !== 100) throw new Error('单选按空格不应伤敌，敌 HP=' + enemy.health);
        if (mgr.attacksThisTurn.size !== 0) throw new Error('单选按空格不应记入 attacksThisTurn');

        // 2) 单选 + handleSpaceKey 直接调用
        kh.handleSpaceKey();
        if (manualCalls || execCalls || anims.length || enemy.health !== 100) throw new Error('handleSpaceKey 单选仍触发长矛攻击');

        // 3) key:space 事件总线兜底（formation_effects 不再转发给 spearmanManager）
        effects.handleSpaceKey({ selectedUnits: [center] });
        const eventBus = g('eventBus');
        if (eventBus && typeof eventBus.emit === 'function') eventBus.emit('key:space', { selectedUnits: [center] });
        if (manualCalls || execCalls || anims.length || enemy.health !== 100) throw new Error('key:space 兜底仍触发长矛攻击');

        // 4) 多选长矛兵 + 空格（handleBatchAttack 不再调用 handleAttackKey）
        selected.length = 0; selected.push(center, byId('spearman_1_3_3'));
        kh.handleSpaceKey();
        if (manualCalls || execCalls || anims.length || enemy.health !== 100) throw new Error('多选按空格仍触发长矛攻击：' + JSON.stringify({ manualCalls, execCalls, anims }));
        if (mgr.attacksThisTurn.size !== 0 || mgr.groupAttacksThisTurn.size !== 0) throw new Error('按空格不应留下攻击/阵型攻击计数');
        if (enemy.health !== 100) throw new Error('按空格不应伤敌，敌 HP=' + enemy.health);

        // 5) 阵型仍被识别（空格禁用不影响阵型本身）
        if (!group || group.pieces.length !== 3) throw new Error('阵型识别异常');
        return '单选/多选/keydown/key:space 均未调用 handleAttackKey/executeAttack，敌 HP 保持 100';
    } finally {
        effects.destroy();
    }
});

check('BUG-2 空格移除后自动攻击仍工作：阵型自动检测命中并只播放实际出招成员动画', () => {
    const { game, mgr, pieces } = makeSpearmanGame();
    const e1 = place(game, unit('civilian', 2, 3, 0, { health: 100, maxHealth: 100 })); // 仅 3_3 打
    const e2 = place(game, unit('civilian', 2, 4, 0, { health: 100, maxHealth: 100 })); // 仅 4_4 打
    const anims = spyAnimations(mgr);
    let manualCalls = 0;
    const origHandle = mgr.handleAttackKey.bind(mgr);
    mgr.handleAttackKey = (...args) => { manualCalls++; return origHandle(...args); };

    game.formationManager.checkAllFormations(1);

    if (manualCalls !== 0) throw new Error('自动阵型攻击不应走手动 handleAttackKey');
    if (e1.health !== 94 || e2.health !== 94) throw new Error(`自动攻击伤害不对：e1=${e1.health}, e2=${e2.health}（应 94/94）`);
    const ids = anims.map(a => a.id);
    if (JSON.stringify(ids) !== JSON.stringify(['spearman_1_3_3', 'spearman_1_4_4'])) {
        throw new Error('自动阵型攻击动画应只给 3_3/4_4，实际 ' + JSON.stringify(ids));
    }
    if (ids.includes('spearman_1_5_3')) throw new Error('未命中任何目标的 5_3 不应播放动画');
    const group = mgr.findSpearmanWedgeGroups(1).find(grp => grp.pieces.length === 3);
    if (!group || (mgr.groupAttacksThisTurn.get(group.id) || 0) !== 1) throw new Error('自动阵型攻击应记录本回合每组 1 次');
    return `自动检测命中 (3,0)/(4,0) 各 -6 HP；仅 ${ids.join('/')} 播放动画；5_3 未播放；组计数=1`;
});

console.log('\n── C. 一名长矛兵攻击时全组播放动画（bug-20261220-084547-gq7p）──');

check('BUG-3 阵型攻击单目标：只播放实际命中成员动画，其他成员不播放、状态/计数不变', () => {
    const { game, mgr, group, byId } = makeSpearmanGame();
    const eHit = place(game, unit('civilian', 2, 3, 0, { health: 100, maxHealth: 100 }));   // 3_3 的格
    const eIdle = place(game, unit('civilian', 2, 9, 9, { health: 100, maxHealth: 100 })); // 任何成员攻击格之外
    const anims = spyAnimations(mgr);

    const ok = mgr.executeFormationAttack(group);
    if (!ok) throw new Error('阵型攻击未执行');
    const ids = anims.map(a => a.id);
    if (JSON.stringify(ids) !== JSON.stringify(['spearman_1_3_3'])) {
        throw new Error('应只播放实际命中者 spearman_1_3_3，实际 ' + JSON.stringify(ids));
    }
    if (eHit.health !== 94) throw new Error('被命中敌人应 -6 HP，实际 ' + eHit.health);
    if (eIdle.health !== 100) throw new Error('范围外敌人不应受伤，实际 ' + eIdle.health);
    if ((mgr.groupAttacksThisTurn.get(group.id) || 0) !== 1) throw new Error('阵型组攻击计数应为 1，实际 ' + (mgr.groupAttacksThisTurn.get(group.id) || 0));
    if (mgr.attacksThisTurn.size !== 0) throw new Error('executeFormationAttack 不应改变单成员 attacksThisTurn 记录');
    const formation = game.formationManager.getFormations().find(f => f.kind === 'spearman_wedge');
    if (!formation || formation.attackUsedThisTurn !== true) throw new Error('阵型对象 attackUsedThisTurn 应标记为 true');
    // 逐单位锁定：只有实际命中的 3_3 锁 left；4_4/5_3 不锁
    const lockedIds = [byId('spearman_1_3_3'), byId('spearman_1_4_4'), byId('spearman_1_5_3')]
        .filter(p => p.autoAttackRangeLock).map(p => p.id);
    if (JSON.stringify(lockedIds) !== JSON.stringify(['spearman_1_3_3'])) {
        throw new Error('应只锁定实际命中的 3_3，实际锁定 ' + JSON.stringify(lockedIds));
    }

    // 同一阵型同一回合第二次：仍应被拒且不产生任何动画
    if (mgr.executeFormationAttack(group)) throw new Error('同一阵型同回合被允许第二次攻击');
    if (anims.length !== 1) throw new Error('第二次被拒不应播放动画，实际动画 ' + JSON.stringify(anims.map(a => a.id)));
    if (eHit.health !== 94 || eIdle.health !== 100) throw new Error('第二次被拒不应再次造成伤害');
    return '仅 3_3 播放动画并锁定 left；4_4/5_3 未锁；eHit 100→94、eIdle 不变；组计数=1、attackUsedThisTurn=true；第二次被拒不播放';
});

check('BUG-3 阵型攻击多目标：两名成员各自命中时只播放这两名，未贡献的第三名不播放', () => {
    const { game, mgr, group, pieces } = makeSpearmanGame();
    const eTop = place(game, unit('civilian', 2, 3, 0, { health: 100, maxHealth: 100 })); // 3_3
    const eCenter = place(game, unit('civilian', 2, 4, 0, { health: 100, maxHealth: 100 })); // 4_4
    // 5_3 的 (5,0) 保持为空 → 不应有动画、不应被要求出招
    const anims = spyAnimations(mgr);

    const ok = mgr.executeFormationAttack(group);
    if (!ok) throw new Error('阵型攻击未执行');
    const ids = anims.map(a => a.id);
    if (JSON.stringify(ids) !== JSON.stringify(['spearman_1_3_3', 'spearman_1_4_4'])) {
        throw new Error('应只播放 3_3/4_4，实际 ' + JSON.stringify(ids));
    }
    if (ids.includes('spearman_1_5_3')) throw new Error('未命中任何目标的 5_3 不应播放动画');
    if (eTop.health !== 94 || eCenter.health !== 94) throw new Error(`两个目标应各 -6 HP，实际 ${eTop.health}/${eCenter.health}`);
    if ((mgr.groupAttacksThisTurn.get(group.id) || 0) !== 1) throw new Error('阵型组攻击计数应为 1');
    const lockedIds = pieces.filter(p => p.autoAttackRangeLock).map(p => p.id).sort();
    if (JSON.stringify(lockedIds) !== JSON.stringify(['spearman_1_3_3', 'spearman_1_4_4'])) {
        throw new Error('应只锁定命中的 3_3/4_4，实际 ' + JSON.stringify(lockedIds));
    }
    return `命中两个目标时仅 ${ids.join('/')} 播放；5_3 不播放；两目标 100→94；组计数=1`;
});

check('BUG-3 盾兵挡路分支：只播放射线实际覆盖盾兵的成员动画', () => {
    const { game, mgr, group, pieces } = makeSpearmanGame();
    const shield = place(game, unit('shield_bearer', 2, 3, 0, {
        shieldMode: 'erected',
        health: 100,
        maxHealth: 100
    }));
    const anims = spyAnimations(mgr);

    const ok = mgr.executeFormationAttack(group);
    if (!ok) throw new Error('盾兵分支阵型攻击未执行');
    const ids = anims.map(a => a.id);
    if (JSON.stringify(ids) !== JSON.stringify(['spearman_1_3_3'])) {
        throw new Error('盾兵分支应只播放射线覆盖盾兵的 3_3，实际 ' + JSON.stringify(ids));
    }
    if (ids.includes('spearman_1_5_3') || ids.includes('spearman_1_4_4')) throw new Error('未覆盖盾兵的成员不应播放动画');
    if ((mgr.groupAttacksThisTurn.get(group.id) || 0) !== 1) throw new Error('盾兵分支也应只记 1 次组攻击');
    if (shield.shieldMode !== 'erected') throw new Error('盾兵状态不应被动画修复改变');
    const lockedIds = pieces.filter(p => p.autoAttackRangeLock).map(p => p.id);
    if (JSON.stringify(lockedIds) !== JSON.stringify(['spearman_1_3_3'])) {
        throw new Error('盾兵分支应只锁定射线覆盖盾兵的 3_3，实际 ' + JSON.stringify(lockedIds));
    }
    return '仅射线覆盖盾兵的 3_3 播放动画并锁定；5_3/4_4 不播放不锁；组计数=1';
});

check('BUG-3 回合外迎击（快照场景）：敌人进入某成员攻击格时只播放该成员动画并正常结算伤害', () => {
    // 场景 1：(3,0) 只进入 3_3 的攻击格
    {
        const { mgr, pieces } = makeSpearmanGame();
        const mover = place(mgr.game, unit('civilian', 2, 3, 0, { health: 100, maxHealth: 100 }));
        const anims = spyAnimations(mgr);
        mgr.checkAndExecuteOutOfTurnAttacks(mover);
        const ids = anims.map(a => a.id);
        if (JSON.stringify(ids) !== JSON.stringify(['spearman_1_3_3'])) {
            throw new Error('进入 3_3 攻击格应只播放 3_3，实际 ' + JSON.stringify(ids));
        }
        if (mover.health !== 94) throw new Error('迎击伤害应 -6 HP，实际 ' + mover.health);
        const lockedIds = pieces.filter(p => p.autoAttackRangeLock).map(p => p.id);
        if (JSON.stringify(lockedIds) !== JSON.stringify(['spearman_1_3_3'])) {
            throw new Error('进入 3_3 攻击格应只锁定 3_3，实际 ' + JSON.stringify(lockedIds));
        }
    }
    // 场景 2：(4,1) 只进入 4_4 的攻击格 → 不能总是播放第一个成员
    {
        const { mgr, pieces } = makeSpearmanGame();
        const mover = place(mgr.game, unit('civilian', 2, 4, 1, { health: 100, maxHealth: 100 }));
        const anims = spyAnimations(mgr);
        mgr.checkAndExecuteOutOfTurnAttacks(mover);
        const ids = anims.map(a => a.id);
        if (JSON.stringify(ids) !== JSON.stringify(['spearman_1_4_4'])) {
            throw new Error('进入 4_4 攻击格应只播放 4_4，实际 ' + JSON.stringify(ids));
        }
        if (mover.health !== 94) throw new Error('迎击伤害应 -6 HP，实际 ' + mover.health);
        const lockedIds = pieces.filter(p => p.autoAttackRangeLock).map(p => p.id);
        if (JSON.stringify(lockedIds) !== JSON.stringify(['spearman_1_4_4'])) {
            throw new Error('进入 4_4 攻击格应只锁定 4_4，实际 ' + JSON.stringify(lockedIds));
        }
    }
    // 场景 3：不在任何成员攻击格 → 不播放动画、不造成伤害
    {
        const { mgr, pieces } = makeSpearmanGame();
        const mover = place(mgr.game, unit('civilian', 2, 9, 9, { health: 100, maxHealth: 100 }));
        const anims = spyAnimations(mgr);
        mgr.checkAndExecuteOutOfTurnAttacks(mover);
        if (anims.length !== 0) throw new Error('范围外移动不应播放动画，实际 ' + JSON.stringify(anims.map(a => a.id)));
        if (mover.health !== 100) throw new Error('范围外移动不应受伤，实际 ' + mover.health);
        if (pieces.some(p => p.autoAttackRangeLock)) throw new Error('范围外移动不应锁定任何长矛兵');
    }
    return '(3,0) 仅 3_3 播放/锁定；(4,1) 仅 4_4 播放/锁定；均在迎击后 -6 HP；范围外 0 动画/0 伤害/0 锁定';
});

const failed = runner.summary();
process.exit(failed ? 1 : 0);
