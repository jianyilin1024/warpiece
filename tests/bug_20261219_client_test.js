#!/usr/bin/env node
/**
 * bug_20261219_client_test.js — 2026-12-19 公共 BUG 修复的客户端无头回归
 *
 * 覆盖：
 *  - 在线权威：战地医疗（map 卡）走 playCard 意图，不在本地结算/移牌/扣 AP；
 *    单位卡同样走 playCard 意图；Esc 取消不凭空返还 AP/复制卡牌；
 *  - 盾兵：在线切换本地乐观 + 上报 toggleShield(mode)；服务端沙箱不递归发意图；重复/已破盾被拒；
 *  - 轻骑兵：在线切换上报 toggleCavalry(mode)，AP/移动次数/攻击力变化正确；服务端沙箱不发意图；AP 不足被拒；
 *  - 多选包含盾兵（无 showAttackIndicators 的 ShieldBearerManager）不抛 TypeError，其他兵种指示器照常刷新。
 */
'use strict';
const H = require('./headless_smoke');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const Unit = g('Unit');
const results = [];
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function check(name, fn) { try { const d = fn(); results.push({ ok: true, name }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); } catch (e) { results.push({ ok: false, name, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); } }

function makeClientGame() {
    const game = H.makeUnitGame(sandbox);
    game.isOnlineMode = true; game.authorityMode = true; game.isServerMode = false;
    game.selectedPiece = null; game.selectedPieces = [];
    game.unitRegistry = { getAll: () => Object.values(game.grid).flat().filter(Boolean) };
    game.updateGameInfo = () => {}; game.updateUnitInfo = () => {};
    game.recordOperation = () => {};
    game.checkForAttacks = () => {};
    return game;
}

console.log('\n2026-12-19 客户端 BUG 修复回归（无头）');
console.log('='.repeat(56));

check('01 在线权威：选择战地医疗 → 点击目标格只发 playCard 意图，不本地加血/不移牌/不扣 AP', () => {
    const game = makeClientGame();
    const sent = [];
    game.onlineBattle = { connected: true, sendIntent: i => sent.push(i), recentIntents: [] };
    game.onlineSync = { _receiving: false };
    game.playerManager = { currentPlayerId: 1, getActionPoints: () => 8, players: { 1: { gold: 100 }, 2: { gold: 100 } }, getGold: () => 100 };
    game.selectionManager = { clearSelection() {} };
    game.recordOperation = () => {};
    const cm = new (g('CardManager'))(game);
    cm.hideCardTooltip = () => {}; cm.showCardUseHint = () => {}; cm.hideCardUseHint = () => {}; cm.updateCardsDisplay = () => {};
    game.cardManager = cm;
    cm.playerCards = { 1: ['battle_medic'], 2: [] };
    const ally = new Unit(1, 5, 5, 'sword_warrior'); ally.id = 'ally1'; ally.health = 8; ally.maxHealth = 8; ally.tempHealth = 0; ally.tempHealthArmor = 0;
    game.grid[5][5] = ally;
    // 点击手牌（非即时卡只进入选择态）
    cm.handleCardUse('battle_medic', 0);
    assert(cm.usingCard && cm.usingCard.id === 'battle_medic' && sent.length === 0, '选择阶段不应发意图/尚未发：' + q(sent));
    assert(q(cm.playerCards[1]) === q(['battle_medic']) && ally.tempHealth === 0, '选择阶段不应移牌/本地加血：' + q({ hand: cm.playerCards[1], th: ally.tempHealth }));
    // 点击地图目标格 → 在线权威只发 playCard
    const ret = cm.handleMapClick(5, 5);
    assert(ret === true, 'handleMapClick 应返回已处理');
    assert(sent.length === 1 && sent[0].type === 'playCard' && sent[0].cardId === 'battle_medic' && sent[0].index === 0 && sent[0].target.row === 5 && sent[0].target.col === 5, '未发送正确的 playCard 意图：' + q(sent));
    assert(cm.usingCard === null && cm.currentCardIndex === null, '发意图后应退出选择态');
    assert(q(cm.playerCards[1]) === q(['battle_medic']) && ally.tempHealth === 0 && ally.tempHealthArmor === 0, '在线出牌不应本地结算/移牌（以服务端快照为准）：' + q({ hand: cm.playerCards[1], th: ally.tempHealth, arm: ally.tempHealthArmor }));
    return 'handleCardUse→选择态；handleMapClick→playCard{target 5,5}；本地手牌/临时生命/AP 均未提前变化';
});

check('02 在线权威：单位卡点击己方棋子走 playCard；Esc 取消不凭空返 AP/不复制手牌', () => {
    const game = makeClientGame();
    const sent = [];
    game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
    game.onlineSync = { _receiving: false };
    let ap = 6;
    game.playerManager = { currentPlayerId: 1, getActionPoints: () => ap, setActionPoints(pid, v) { ap = v; }, players: { 1: { gold: 100 }, 2: { gold: 100 } }, getGold: () => 100 };
    game.selectionManager = { clearSelection() {} };
    const cm = new (g('CardManager'))(game);
    cm.hideCardTooltip = () => {}; cm.showCardUseHint = () => {}; cm.hideCardUseHint = () => {}; cm.updateCardsDisplay = () => {};
    game.cardManager = cm;
    const ally = new Unit(1, 5, 5, 'knight_apprentice'); ally.id = 'app1'; game.grid[5][5] = ally;
    cm.playerCards = { 1: ['transcendent_awakening'], 2: [] };
    cm.usingCard = { id: 'transcendent_awakening', type: 'unit', cost: 2, name: '超凡觉醒' };
    cm.currentCardIndex = 0;
    const ret = cm.handlePieceClick(ally, 5, 5);
    assert(ret === true && sent.length === 1 && sent[0].type === 'playCard' && sent[0].cardId === 'transcendent_awakening' && sent[0].target.row === 5 && sent[0].target.col === 5, '单位卡未按目标发出 playCard：' + q({ ret, sent }));
    assert(ally.type === 'knight_apprentice' && q(cm.playerCards[1]) === q(['transcendent_awakening']) && cm.usingCard === null, '单位卡在线不应本地变形/移牌');
    // Esc 取消：权威模式本地未扣 AP/未移牌，不得返还或复制
    ap = 5; cm.playerCards[1] = ['battle_medic'];
    let cancelled = 0;
    cm.usingCard = { id: 'battle_medic', type: 'map', cost: 3, name: '战地医疗', cancel() { cancelled++; } };
    cm.currentCardIndex = 0;
    cm.cancelSelection();
    assert(cancelled === 1 && ap === 5 && q(cm.playerCards[1]) === q(['battle_medic']) && cm.usingCard === null, '权威模式取消不应返还 AP/复制卡牌：' + q({ cancelled, ap, hand: cm.playerCards[1] }));
    return 'handlePieceClick→playCard target(5,5)，未本地变形/移牌；取消→AP 5 不变、手牌仍 1 张';
});

check('03 盾兵：在线切换乐观生效并上报 toggleShield(mode)；服务端沙箱不递归发意图；已破盾/重复被拒', () => {
    const game = makeClientGame();
    const sent = [];
    game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
    game.onlineSync = { _receiving: false };
    game.playerManager = { currentPlayerId: 1, players: { 1: {}, 2: {} } };
    game.statusManager = { addStatus() {}, removeStatus() {}, isStunned: () => false };
    const sb = new (g('ShieldBearerManager'))(game);
    const piece = new Unit(1, 4, 4, 'shield_bearer'); piece.id = 'shield1'; game.grid[4][4] = piece;
    assert(sb.toggleShieldMode(piece, { skipDom: true }) === true, '盾兵立盾本地失败');
    assert(piece.shieldMode === 'erected' && piece.shield && piece.shield.health === 16, '立盾状态/盾血不对：' + q({ m: piece.shieldMode, s: piece.shield }));
    assert(sent.length === 1 && sent[0].type === 'toggleShield' && sent[0].from.row === 4 && sent[0].from.col === 4 && sent[0].mode === 'erected', '盾兵未上报 toggleShield：' + q(sent));
    assert(sb.toggleShieldMode(piece, { skipDom: true }) === false && sent.length === 1, '同回合重复切换应被拒且不发意图');
    piece.movesThisTurn = 1; sb.usedThisTurn.clear();
    assert(sb.toggleShieldMode(piece, { skipDom: true }) === false && sent.length === 1, '移动过的盾兵不应切换');
    piece.movesThisTurn = 0; piece.shieldBroken = true; sb.usedThisTurn.clear();
    assert(sb.toggleShieldMode(piece, { skipDom: true }) === false && sent.length === 1, '破盾后不应切换');
    // 服务端沙箱模式：同规则状态生效，但不发网络意图
    piece.shieldBroken = false; sb.usedThisTurn.clear(); game.isServerMode = true;
    assert(sb.toggleShieldMode(piece, { skipDom: true }) === true && sent.length === 1, '服务端沙箱切换不应发送网络意图');
    return '本地 erected→toggleShield(erected)；重复/已移动/破盾均拒；isServerMode 时本地生效但 sent 不增';
});

check('04 轻骑兵：在线 S 切骑射上报 toggleCavalry(archer)，AP8→6/攻击力 6；AP 不足/已用完移动被拒；服务端不发意图', () => {
    const game = makeClientGame();
    const sent = [];
    game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
    game.onlineSync = { _receiving: false };
    let ap = 8; const wallet = { 1: { ap: 8, cost: 2 }, 2: { ap: 8 } };
    game.playerManager = {
        currentPlayerId: 1, players: { 1: {}, 2: {} },
        getActionPoints: pid => ap,
        consumeActionPoints(pid, n) { if (ap < n) return false; ap -= n; return true; }
    };
    game.movementManager = {
        pieceMoves: {}, movedPieces: new Set(), hasMovedPiece: false,
        getPieceMoves(id) { return this.pieceMoves[id] || 0; },
        getActionPointCost(piece) { return this.movedPieces.has(piece.id) ? 0 : 2; },
        consumeActionPointsForPiece(piece) {
            if (this.movedPieces.has(piece.id)) return true;
            if (ap < 2) return false; ap -= 2; return true;
        }
    };
    game.statusManager = { addStatus() {}, removeStatus() {}, isStunned: () => false };
    const cav = new (g('CavalryManager'))(game);
    const piece = new Unit(1, 4, 6, 'cavalry'); piece.id = 'cav1'; piece.direction = 'right'; game.grid[4][6] = piece;
    assert(cav.toggleCavalryMode(piece, { skipVisual: true }) === true, '切骑射失败');
    assert(piece.cavalryMode === 'archer' && piece.attackPower === 6 && piece.armorPenetration === 0, '骑射属性不对：' + q({ m: piece.cavalryMode, p: piece.attackPower, pen: piece.armorPenetration }));
    assert(ap === 6 && game.movementManager.pieceMoves.cav1 === 1 && game.movementManager.movedPieces.has('cav1'), '切骑射 AP/移动次数不对：' + q({ ap, pm: game.movementManager.pieceMoves, moved: [...game.movementManager.movedPieces] }));
    assert(sent.length === 1 && sent[0].type === 'toggleCavalry' && sent[0].mode === 'archer' && sent[0].from.row === 4 && sent[0].from.col === 6, '未上报 toggleCavalry：' + q(sent));
    // 同回合再切回近战：已计过首次移动，不再耗 AP
    assert(cav.toggleCavalryMode(piece, { skipVisual: true }) === true && piece.cavalryMode === 'melee' && piece.attackPower === 8 && ap === 6, '切回近战 AP/属性不对：' + q({ ap, m: piece.cavalryMode, p: piece.attackPower }));
    assert(sent.length === 2 && sent[1].mode === 'melee', '切回近战未上报 mode=melee：' + q(sent));
    // 移动次数用尽后拒绝
    game.movementManager.pieceMoves.cav1 = piece.moveSpeed + (piece.extraMoves || 0);
    assert(cav.toggleCavalryMode(piece, { skipVisual: true }) === false && sent.length === 2, '移动次数用尽后仍能切换');
    // AP 不足（新单位第一次移动）：本地规则拒绝且不发意图
    const piece2 = new Unit(1, 5, 6, 'cavalry'); piece2.id = 'cav2'; game.grid[5][6] = piece2;
    ap = 1;
    assert(cav.toggleCavalryMode(piece2, { skipVisual: true }) === false && piece2.cavalryMode === 'melee' && sent.length === 2, 'AP 不足仍能切骑射或误发意图：' + q({ ap, mode: piece2.cavalryMode, sent: sent.length }));
    // 服务端沙箱：AP 足够时本地切换成功但不发网络意图
    ap = 8; piece2.id = 'cav3'; piece2.cavalryMode = 'melee'; game.movementManager.pieceMoves = {}; game.movementManager.movedPieces = new Set(); game.isServerMode = true;
    assert(cav.toggleCavalryMode(piece2) === true && piece2.cavalryMode === 'archer' && sent.length === 2, '服务端沙箱不应发意图：' + q({ mode: piece2.cavalryMode, sent }));
    return 'archer/power6/AP6/moves1→toggleCavalry; melee 回切 AP 不变; 耗尽/AP不足拒；server 模式直接生效且不发意图';
});

check('05 多选包含盾兵：showAttackIndicatorsForMultiple 不抛 TypeError，其他单位指示器照常调用', () => {
    const game = makeClientGame();
    let swordCalls = 0;
    game.swordWarriorManager = { showAttackIndicators() { swordCalls++; }, clearAttackIndicators() {} };
    game.shieldBearerManager = { clearAttackIndicators() {} }; // 真实 ShieldBearerManager 没有 showAttackIndicators
    game.scrollingMap = false;
    game.throwerManager = null;
    const sm = new (g('SelectionManager'))(game);
    const errs = [];
    for (const list of [[{ type: 'shield_bearer' }], [{ type: 'shield_bearer' }, { type: 'sword_warrior' }], [{ type: 'shield_bearer' }, { type: 'cavalry' }]]) {
        try {
            if (list.some(p => p.type === 'cavalry')) game.cavalryManager = { clearAttackIndicators() {}, showAttackIndicators() {} };
            sm.showAttackIndicatorsForMultiple(list);
        } catch (e) { errs.push(e.message); }
    }
    try { sm.showAttackIndicatorsForMultiple(undefined); sm.showAttackIndicatorsForMultiple([]); } catch (e) { errs.push(e.message); }
    assert(errs.length === 0, '多选含盾兵抛异常：' + q(errs));
    assert(swordCalls === 1, '剑士指示器未正常刷新：' + swordCalls);
    return '盾兵单/混合多选均不抛错；剑士 showAttackIndicators 调用 1 次';
});

const passed = results.filter(r => r.ok).length, failed = results.length - passed;
console.log('\n' + '─'.repeat(56));
console.log('客户端 BUG 修复回归结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
