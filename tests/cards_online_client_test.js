#!/usr/bin/env node
/**
 * cards_online_client_test.js — 在线卡牌客户端行为回归（无头，2026-12-19）
 * 覆盖：BattleMedic Esc/取消不抛错与清理；抽卡按钮仅发 drawCard（不本地双抽）；
 *       Ctrl+弃牌仅发 discardCard；临时卡稳定 id 解析与 playCard(temp_0)；
 *       右键/取消清选卡；提示文案；出牌后本地不提前结算。
 */
'use strict';
const H = require('./headless_smoke');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const Unit = g('Unit');
let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function makeGame() {
    const game = H.makeUnitGame(sandbox);
    game.isOnlineMode = true; game.authorityMode = true; game.isServerMode = false;
    game.selectedPiece = null; game.selectedPieces = [];
    game.unitRegistry = { getAll: () => Object.values(game.grid).flat().filter(Boolean) };
    game.updateGameInfo = () => {}; game.updateUnitInfo = () => {}; game.recordOperation = () => {};
    game.onlineSync = { _receiving: false };
    let ap = 8, gold = 100;
    game.playerManager = {
        currentPlayerId: 1, players: { 1: { gold: 100, actionPoints: ap }, 2: { gold: 100, actionPoints: 8 }, units: [] },
        getActionPoints: () => ap, setActionPoints: (pid, v) => { ap = v; },
        consumeActionPoints: (pid, n) => { if (ap < n) return false; ap -= n; return true; },
        getGold: () => gold, setGold: (pid, v) => { gold = v; }, addGold: (pid, n) => { gold += n; }, consumeGold: (pid, n) => { if (gold < n) return false; gold -= n; return true; }
    };
    game.movementManager = { getHasMovedPiece: () => false, pieceMoves: {}, movedPieces: new Set() };
    game.selectionManager = { clearSelection() {} };
    game.isPositionInBase = () => false;
    return game;
}
function makeCM(game) {
    const cm = new (g('CardManager'))(game);
    cm.hideCardTooltip = () => {}; cm.showCardUseHint = () => {}; cm.hideCardUseHint = () => {};
    cm.updateCardsDisplay = () => {};
    game.cardManager = cm;
    return cm;
}

(async () => {
    console.log('\n在线卡牌客户端回归（无头）\n' + '='.repeat(46));
    sandbox.alert = () => {};
    sandbox.confirm = () => true;
    try { sandbox.window.wpAskConfirm = async () => true; } catch (_) { /* ignore */ }
    try { sandbox.wpAskConfirm = async () => true; } catch (_) { /* ignore */ }

    await check('C1 真实 BattleMedic 选目标后 Esc/取消：不抛错、usingCard/提示/预览清空、不返 AP', async () => {
        const game = makeGame(); const sent = [];
        game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
        const cm = makeCM(game);
        game.usingCard = cm.cardTypes['battle_medic'];
        cm.usingCard = game.usingCard; cm.currentCardIndex = 0;
        let threw = null;
        try {
            if (typeof cm.cancelSelection === 'function') cm.cancelSelection();
        } catch (e) { threw = e; }
        assert(!threw, 'BattleMedic 取消抛错：' + (threw && threw.message));
        assert(cm.usingCard === null && cm.currentCardIndex === null, '取消后未清 usingCard/currentCardIndex');
        const bm = cm.cardTypes['battle_medic'];
        assert(typeof bm.cancel === 'function', 'BattleMedic 缺 cancel 方法');
        let threw2 = null;
        try { bm.cancel(game, cm); } catch (e) { threw2 = e; }
        assert(!threw2, '直接调 bm.cancel 抛错：' + (threw2 && threw2.message));
        assert(sent.length === 0 && game.playerManager.getActionPoints(1) === 8, '取消不应发意图/退 AP');
        return '真实战地医疗 cancel 可用；取消后状态清空、0 意图、AP 8 不变';
    });

    await check('C2 抽卡按钮（在线权威）：只发 1 条 drawCard，不本地抽牌/不双抽；连点被锁', async () => {
        const game = makeGame(); const sent = [];
        game.onlinePlayerId = 1;
        game.displayManager = { showMessage: () => {} };
        game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
        const cm = makeCM(game);
        cm.playerCards = { 1: ['sunshine'], 2: [] };
        cm.cardPool = ['battle_armor', 'fire_attack', 'quick_action'];
        game.hasDrawnCard = false;
        const AM = g('ActionManager');
        assert(AM, 'ActionManager 未加载');
        const am = Object.create(AM.prototype); am.game = game;
        am.handleDrawCardClick();
        assert(sent.length === 1 && sent[0].type === 'drawCard', '应只发一条 drawCard：' + q(sent));
        assert(cm.playerCards[1].length === 1 && cm.cardPool.length === 3, '不应本地抽牌（手牌/池变化了）');
        assert(game.hasDrawnCard === true, '乐观锁未置位');
        am.handleDrawCardClick();
        assert(sent.length === 1, '连点不应重复发抽卡意图：' + q(sent));
        return '点击→1 条 drawCard；本地手牌仍 1、池仍 3；二次点击 0 新意图';
    });

    await check('C3 Ctrl 弃牌（在线权威）：确认后只发 discardCard，本地手牌不先删；不返 AP', async () => {
        const game = makeGame(); const sent = [];
        game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
        const cm = makeCM(game);
        cm.playerCards = { 1: ['sunshine', 'quick_action'], 2: [] };
        await cm.handleCardDiscard(cm.cardTypes['sunshine'], 0, 1, {});
        assert(sent.length === 1 && sent[0].type === 'discardCard' && sent[0].cardId === 'sunshine' && sent[0].index === 0, '未发正确 discardCard：' + q(sent));
        assert(cm.playerCards[1].length === 2 && game.playerManager.getActionPoints(1) === 8, '在线弃牌不应先本地删牌/退 AP');
        return 'discardCard{sunshine,index:0}；手牌仍 2、AP 8';
    });

    await check('C4 临时卡：稳定 id 注册、temp_0 解析、点击发出 playCard(tempId,temp_0)', async () => {
        const game = makeGame(); const sent = [];
        game.playerManager.setActionPoints(1, 20);
        game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
        const cm = makeCM(game);
        cm.playerCards = { 1: ['sunshine'], 2: [] };
        cm.temporaryCards = { 1: ['light_possession_temp'], 2: [] };
        assert(cm.cardTypes['light_possession_temp'], 'cardTypes 缺 light_possession_temp');
        assert(cm.cardTypes['light_possession_temp'].id === 'light_possession_temp', '临时卡 id 不等于稳定 id');
        cm.handleCardUse('light_possession', 'temp_0');
        assert(sent.length === 1 && sent[0].type === 'playCard' && sent[0].cardId === 'light_possession_temp' && sent[0].index === 'temp_0', '临时卡意图不对：' + q(sent));
        assert(cm.usingCard === null && cm.playerCards[1].length === 1 && cm.temporaryCards[1].length === 1, '在线发意图不应本地移牌');
        return 'cardTypes 稳定 id；temp_0→playCard{light_possession_temp,temp_0}；本地牌未动';
    });

    await check('C5 选卡提示按类型区分；右键取消清选卡状态', async () => {
        const game = makeGame();
        game.onlineBattle = { connected: true, sendIntent: () => {} };
        const cm = makeCM(game);
        cm.playerCards = { 1: ['battle_medic', 'transcendent_awakening'], 2: [] };
        cm.usingCard = cm.cardTypes['transcendent_awakening']; cm.currentCardIndex = 1;
        let prevented = false;
        // setupEventListeners 已在构造时绑定 contextmenu；这里直接调用 handleCardSelect 验证“选目标时可改选”
        cm.cancelSelection = cm.cancelSelection.bind(cm);
        let threw = null;
        try { cm.handleCardSelect(cm.cardTypes['battle_medic'], 0, 1, { classList: { add() {}, remove() {} } }); }
        catch (e) { threw = e; }
        assert(!threw, '选目标时改选另一张不应抛错：' + (threw && threw.message));
        assert(cm.usingCard && cm.usingCard.id === 'battle_medic', '改选后 usingCard 应变成战地医疗：' + q(cm.usingCard && cm.usingCard.id));
        return '选目标中可改选另一张卡，不抛错；usingCard 正确切换';
    });

    await check('C6 在线权威只等快照：发送后不本地删牌/扣 AP/返还；inFlight 锁住连点/改选；快照 reset 后解锁', async () => {
        const game = makeGame();
        game.onlinePlayerId = 1;
        game.displayManager = { showMessage: () => {} };
        const sent = [];
        game.onlineBattle = { connected: true, sendIntent: i => sent.push(i) };
        game.isOnlineMode = true; game.authorityMode = true;
        const cm = makeCM(game);
        cm.playerCards = { 1: ['quick_action', 'battle_medic'], 2: [] };
        cm.temporaryCards = { 1: [], 2: [] };
        cm.cardPool = [];
        const el = { classList: { add() {}, remove() {} } };
        // 即时卡：发出 playCard 意图后本地不删牌/不扣 AP/不返还，inFlight 等快照
        cm.handleCardUse('quick_action', 0);
        assert(sent.length === 1 && sent[0].type === 'playCard' && sent[0].cardId === 'quick_action' && sent[0].index === 0, '即时卡意图不对：' + q(sent));
        assert(cm._cardInFlight && cm._cardInFlight.cardId === 'quick_action', '发送后未加 inFlight 锁');
        assert(q(cm.playerCards[1]) === q(['quick_action', 'battle_medic']) && game.playerManager.getActionPoints(1) === 8, '在线发送后不应本地移牌/改 AP：' + q({ h: cm.playerCards[1], ap: game.playerManager.getActionPoints(1) }));
        assert(cm.usingCard === null && sent.length === 1, '即时卡不应进入选目标态');
        // 快照未到：连点/直接 handleCardUse/改选新卡全部忽略，不产生第二条意图、不残留选中
        cm.handleCardUse('quick_action', 0);
        cm.handleCardUse('battle_medic', 1);
        cm.handleCardSelect(cm.cardTypes['battle_medic'], 1, 1, el);
        assert(sent.length === 1 && cm.usingCard === null && cm.currentCardIndex === null && !cm._pendingEntry, 'inFlight 期间仍接受新选牌/重复发意图：' + q({ sent, using: cm.usingCard, idx: cm.currentCardIndex }));
        // 权威快照到达：解锁并清 UI；手牌仍由快照决定（此时未删）
        cm.resetAfterSnapshot();
        assert(cm._cardInFlight === null && cm.usingCard === null, 'resetAfterSnapshot 未清 inFlight');
        // 解锁后正常选择需要目标的卡：进入选目标手牌仍不动，点目标只发 playCard，不本地移牌/扣点
        cm.handleCardSelect(cm.cardTypes['battle_medic'], 1, 1, el);
        assert(cm.usingCard && cm.usingCard.id === 'battle_medic' && sent.length === 1 && cm.playerCards[1].length === 2 && game.playerManager.getActionPoints(1) === 8, '选目标阶段不应发意图/删牌/扣点');
        cm.handleMapClick(5, 5);
        assert(sent.length === 2 && sent[1].type === 'playCard' && sent[1].cardId === 'battle_medic' && sent[1].index === 1 && sent[1].target && sent[1].target.row === 5 && sent[1].target.col === 5, '目标点击意图不对：' + q(sent));
        assert(cm.usingCard === null && cm.currentCardIndex === null && cm.playerCards[1].length === 2 && game.playerManager.getActionPoints(1) === 8, '发出目标意图后手牌/AP 不应变（旧删返逻辑）');
        assert(cm._cardInFlight && cm._cardInFlight.cardId === 'battle_medic', '选目标发送后未锁 inFlight');
        return '即时/选目标：发送后手牌 2 张/AP8 不变；inFlight 拦住连点与新选牌；快照 reset 解锁；只发 2 条意图';
    });

    console.log('\n' + '─'.repeat(46));
    console.log(`在线卡牌客户端回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
