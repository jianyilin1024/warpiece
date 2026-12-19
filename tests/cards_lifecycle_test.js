#!/usr/bin/env node
/**
 * cards_lifecycle_test.js — 卡牌“选中留在手里，成功才消失；取消/失败不消失”本地生命周期测试（2026-12-19 优化）
 *
 * 覆盖：点击卡牌/进入选目标手牌不动、取消不删牌不返 AP（无删除-返还）、失败保留、成功精确移牌一次并扣 AP、
 *      同名牌按索引、即时卡 0 费、单位卡非法目标留选目标态、旧删除/返还 API 已移除。
 */
'use strict';
const H = require('./headless_smoke');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const Unit = g('Unit');
let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const alerts = [];
sandbox.alert = (m) => { alerts.push(String(m)); };

function makeLocalGame() {
    const game = H.makeUnitGame(sandbox);
    game.isOnlineMode = false;
    game.authorityMode = false;
    game.isServerMode = false;
    game.baseActionPoints = { 1: 4, 2: 4 };
    const wallet = { 1: { ap: 8, gold: 100 }, 2: { ap: 8, gold: 100 } };
    game.playerManager = {
        currentPlayerId: 1,
        players: {
            1: { gold: 100, actionPoints: 8, restAndRecoverTurns: 0, units: [] },
            2: { gold: 100, actionPoints: 8, restAndRecoverTurns: 0, units: [] }
        },
        getActionPoints: pid => wallet[pid].ap,
        setActionPoints: (pid, n) => { wallet[pid].ap = n; if (game.playerManager.players[pid]) game.playerManager.players[pid].actionPoints = n; },
        consumeActionPoints: (pid, n) => {
            if (wallet[pid].ap < n) return false;
            wallet[pid].ap -= n;
            if (game.playerManager.players[pid]) game.playerManager.players[pid].actionPoints = wallet[pid].ap;
            return true;
        },
        getGold: pid => wallet[pid].gold,
        setGold: (pid, n) => { wallet[pid].gold = n; if (game.playerManager.players[pid]) game.playerManager.players[pid].gold = n; },
        consumeGold: (pid, n) => {
            if (wallet[pid].gold < n) return false;
            wallet[pid].gold -= n;
            if (game.playerManager.players[pid]) game.playerManager.players[pid].gold = wallet[pid].gold;
            return true;
        },
        addGold: (pid, n) => { wallet[pid].gold += n; }
    };
    game.wallet = wallet;
    game.selectionManager = { clearSelection() { this.cleared = (this.cleared || 0) + 1; }, selectPiece() {} };
    game.formationManager = { clearFormationStatus() {}, checkWedgeFormations() {} };
    game.displayManager = { showMessage() {} };
    game.statusManager = Object.assign(game.statusManager, { addStatus() {}, hasStatus: () => false, getStatusValue: () => 0 });
    game.formations = {};
    game.updateGameInfo = () => {};
    game.updateUnitInfo = () => {};
    game.updateHealthBar = () => {};
    game.handleUnitDeath = (piece) => {
        if (!piece) return;
        if (game.grid[piece.row] && game.grid[piece.row][piece.col] === piece) game.grid[piece.row][piece.col] = null;
        piece.isDead = true;
    };
    return game;
}
function place(game, type, player, row, col) {
    const p = new Unit(player, row, col, type);
    p.id = `${type}_${player}_${row}_${col}`;
    game.grid[row][col] = p;
    return p;
}
let game, cm;
function reset(hand, opts = {}) {
    game = makeLocalGame();
    if (opts.pieces) for (const [type, player, r, c] of opts.pieces) place(game, type, player, r, c);
    cm = new (g('CardManager'))(game);
    game.cardManager = cm;
    game.playerManager.currentPlayerId = 1;
    game.playerManager.setActionPoints(1, opts.ap != null ? opts.ap : 8);
    game.playerManager.setGold(1, opts.gold != null ? opts.gold : 100);
    cm.playerCards[1] = hand.slice();
    cm.playerCards[2] = [];
    cm.temporaryCards[1] = [];
    cm.temporaryCards[2] = [];
    if (opts.scrollingMap != null) game.scrollingMap = opts.scrollingMap;
    alerts.length = 0;
    return cm;
}
const ap = () => game.playerManager.getActionPoints(1);
const hand = () => cm.playerCards[1].slice();
const round = ms => new Promise(r => setTimeout(r, ms));

(async () => {
    console.log('\n卡牌本地生命周期：选中保留 → 成功消失 / 取消保留（无删除再返还）\n' + '='.repeat(62));

    await check('L1 旧“删除后返还”API/事件已移除；选目标期间卡牌仍在手牌、AP 未预扣', async () => {
        reset(['battle_medic', 'battle_armor'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5]] });
        assert(typeof cm.returnCardToHand === 'undefined', '仍存在 returnCardToHand');
        assert(typeof cm.refundActionPoints === 'undefined', '仍存在 refundActionPoints');
        assert(typeof cm.handleCardApplySuccess === 'undefined' && typeof cm.handleCardApplyFail === 'undefined', '仍存在旧 apply 成功/失败删返处理器');
        assert(typeof cm.handleCardCancel === 'undefined' && typeof cm.cancelCardUse === 'undefined', '仍存在旧取消删返入口');
        cm.handleCardUse('battle_medic', 0);
        assert(cm.usingCard && cm.usingCard.id === 'battle_medic', '未进入选目标态');
        assert(q(hand()) === q(['battle_medic', 'battle_armor']), '进入选目标阶段就删牌了：' + q(hand()));
        assert(ap() === 8, '进入选目标阶段就预扣 AP 了：' + ap());
        assert(cm._cardInFlight === undefined || cm._cardInFlight === null, '本地不应有在线 inFlight 锁');
        return '选择战地医疗后手牌 2 张、AP 8 均未变；旧删返还 API 不存在';
    });

    await check('L2 取消（Esc/取消按钮/右键）保留卡牌与 AP；无返还提示、无重复牌', async () => {
        reset(['battle_medic', 'battle_armor'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5]] });
        cm.handleCardUse('battle_medic', 0);
        assert(cm.usingCard && hand().length === 2 && ap() === 8, '前置进入选目标失败');
        const handRef = cm.playerCards[1]; // 同一数组引用：不存在先 splice 再 push
        cm.cancelSelection();
        assert(cm.usingCard === null && cm.handCardUseHint === undefined, '取消后选卡状态未清');
        assert(cm._pendingEntry === null && cm._usingCardEntry === null && cm.currentCardIndex === null, '取消后 pending/index 残留');
        assert(q(hand()) === q(['battle_medic', 'battle_armor']), '取消后手牌变化：' + q(hand()));
        assert(cm.playerCards[1] === handRef, '取消不应替换/重建手牌数组（旧 returnCardToHand 残留）');
        assert(ap() === 8, '取消后 AP 变化（不应返还/扣减）：' + ap());
        assert(!alerts.some(m => /手牌已满|返还/.test(m)), '取消出现返还/满手牌提示：' + q(alerts));
        // 再次选择→取消多次，仍只有 2 张（不复制）
        cm.handleCardUse('battle_medic', 0); cm.cancelSelection();
        cm.handleCardUse('battle_armor', 1); cm.cancelSelection();
        assert(q(hand()) === q(['battle_medic', 'battle_armor']) && ap() === 8, '多次取消后手牌/AP 漂移：' + q({ h: hand(), ap: ap() }));
        return '多次取消后手牌仍 ["battle_medic","battle_armor"]（同一数组）、AP 8，无返还/复制';
    });

    await check('L3 选目标期间改选另一张：旧卡不消失/不返还；取消后两张都在', async () => {
        reset(['battle_medic', 'battle_armor'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5]] });
        const el1 = { classList: { add() {}, remove() {} } }, el2 = { classList: { add() {}, remove() {} } };
        cm.handleCardSelect(cm.cardTypes['battle_medic'], 0, 1, el1); // handleCardSelect→card:use→进入选目标
        assert(cm.usingCard && cm.usingCard.id === 'battle_medic' && hand().length === 2 && ap() === 8, '第一张选目标状态错误');
        cm.handleCardSelect(cm.cardTypes['battle_armor'], 1, 1, el2);
        assert(cm.usingCard && cm.usingCard.id === 'battle_armor' && cm.currentCardIndex === 1, '改选失败：' + q({ id: cm.usingCard && cm.usingCard.id, i: cm.currentCardIndex }));
        assert(q(hand()) === q(['battle_medic', 'battle_armor']) && ap() === 8, '改选时手牌/AP 变化：' + q({ h: hand(), ap: ap() }));
        cm.cancelSelection();
        assert(cm.usingCard === null && q(hand()) === q(['battle_medic', 'battle_armor']) && ap() === 8, '改选后取消丢牌/返点');
        return '战地医疗→护甲修复改选：手牌/AP 全程不变，取消后 2 张都在';
    });

    await check('L4 目标不合法（空区域）失败：卡牌保留、AP 不变、退出选目标；不触发删牌再追加', async () => {
        reset(['battle_medic', 'battle_armor'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5]] });
        cm.handleCardUse('battle_medic', 0);
        const res = cm.handleMapClick(9, 9);
        assert(res === false, '空区域应失败');
        assert(cm.usingCard === null && cm._pendingEntry === null, '失败后未退出选目标态');
        assert(q(hand()) === q(['battle_medic', 'battle_armor']) && ap() === 8, '失败后手牌/AP 变化：' + q({ h: hand(), ap: ap() }));
        assert(alerts.some(m => /没有我方单位|没有我方单位或基地/.test(m)), '失败未给出提示：' + q(alerts));
        return '空区域失败后手牌仍 2 张、AP 8；提示“该区域内没有我方单位或基地”';
    });

    await check('L5 成功使用战地医疗：只扣 3 AP、精确移除该张、治疗生效；随后不再残留 usingCard', async () => {
        reset(['battle_medic', 'battle_armor'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5]] });
        const shield = game.grid[5][5];
        cm.handleCardUse('battle_medic', 0);
        const ok = cm.handleMapClick(5, 5);
        assert(ok === true, '战地医疗未成功');
        assert(cm.usingCard === null && cm.currentCardIndex === null && cm._pendingEntry === null, '成功后选卡状态未清');
        assert(q(hand()) === q(['battle_armor']), '成功后应只剩 battle_armor：' + q(hand()));
        assert(ap() === 5, '成功后 AP 应 8→5（只扣一次），实际 ' + ap());
        assert(shield.tempHealth === 6, '满血盾兵应 +6 临时生命，实际 ' + shield.tempHealth);
        // 再对同一张已不存在的牌结算：不应再扣 AP/不应误删另一张
        const again = cm.handleCardUse('battle_medic', 0);
        assert(again === undefined && q(hand()) === q(['battle_armor']) && ap() === 5, '重复结算改变了手牌/AP：' + q({ h: hand(), ap: ap() }));
        return `成功才移牌：手牌 ["battle_medic","battle_armor"]→["battle_armor"]、AP 8→5、盾兵 tempHealth 0→6；重复点击无副作用`;
    });

    await check('L6 日式道歉（map）：取消留牌；点己方失败留牌；点敌方成功才移除并扣 8 AP/击杀', async () => {
        reset(['japanese_apology'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5], ['sword_warrior', 2, 6, 6]] });
        const own = game.grid[5][5], enemy = game.grid[6][6];
        cm.handleCardUse('japanese_apology', 0);
        assert(cm.usingCard && hand().length === 1 && ap() === 8, '选目标期间不应删牌/扣点');
        cm.cancelSelection();
        assert(hand().length === 1 && ap() === 8 && !enemy.isDead, '取消不应删牌/扣点/杀敌');
        cm.handleCardUse('japanese_apology', 0);
        const bad = cm.handlePieceClick(own, 5, 5);
        assert(bad === false, '点己方应失败');
        assert(cm.usingCard === null && hand().length === 1 && ap() === 8 && !own.isDead, '对己方失败后应保留卡牌/AP/己方单位：' + q({ h: hand(), ap: ap(), dead: own.isDead }));
        cm.handleCardUse('japanese_apology', 0);
        const ok = cm.handlePieceClick(enemy, 6, 6);
        assert(ok === true, '点敌方应成功');
        assert(cm.usingCard === null && hand().length === 0 && ap() === 0, '成功后才删牌/扣 8 AP：' + q({ h: hand(), ap: ap() }));
        assert(enemy.isDead === true && game.grid[6][6] === null, '目标未按统一死亡管线移除');
        return '取消/选己方失败均保留 1 张牌与 AP8；选敌方成功才移牌、AP8→0、敌人 isDead/grid 清空';
    });

    await check('L7 超凡觉醒（unit）：取消/点非法单位不扣金币不删牌；成功才扣 42 金/变法师/移牌', async () => {
        reset(['transcendent_awakening', 'sunshine'], { ap: 10, gold: 100, pieces: [['knight_apprentice', 1, 7, 7], ['sword_warrior', 1, 7, 8]] });
        const apprentice = game.grid[7][7], sword = game.grid[7][8];
        cm.handleCardUse('transcendent_awakening', 0);
        assert(cm.usingCard && hand().length === 2 && ap() === 10 && game.playerManager.getGold(1) === 100, '选目标阶段已删牌/扣金币/AP');
        cm.cancelSelection();
        assert(cm.usingCard === null && hand().length === 2 && game.playerManager.getGold(1) === 100 && apprentice.type === 'knight_apprentice', '取消不应扣金币/移牌/变单位');
        cm.handleCardUse('transcendent_awakening', 0);
        assert(cm.handlePieceClick(sword, 7, 8) === true, '点非学徒应被拦截并返回已处理');
        assert(cm.usingCard && cm.usingCard.id === 'transcendent_awakening', '非法单位后应仍留在选目标态');
        assert(hand().length === 2 && game.playerManager.getGold(1) === 100 && sword.type === 'sword_warrior', '非法目标不应扣金币/移牌/变形：' + q({ h: hand(), gold: game.playerManager.getGold(1), type: sword.type }));
        assert(alerts.some(m => /骑士学徒/.test(m)), '未提示需要骑士学徒：' + q(alerts));
        const ok = cm.handlePieceClick(apprentice, 7, 7);
        assert(ok === true, '点骑士学徒应成功');
        assert(cm.usingCard === null && q(hand()) === q(['sunshine']), '成功后应移除超凡觉醒只剩阳光：' + q(hand()));
        assert(ap() === 10, '0 费超凡觉醒不应扣 AP：' + ap());
        assert(game.playerManager.getGold(1) === 58 && apprentice.type === 'mage', '成功效果不对：' + q({ gold: game.playerManager.getGold(1), type: apprentice.type }));
        return '取消/非法目标：手牌 2 张、金 100、AP10 全不变；成功才变法师、金 100→58、手牌 2→1、AP 仍 10';
    });

    await check('L8 即时卡快速行动：点击即生效且只扣 0 费；手牌减少；旧事件不参与返还', async () => {
        reset(['quick_action'], { ap: 5 });
        const r = cm.handleCardUse('quick_action', 0);
        assert(r === undefined && cm.usingCard === null, '即时卡不应进入选目标');
        assert(ap() === 16 && game.baseActionPoints[1] === 5, '快速行动效果不对：' + q({ ap: ap(), base: game.baseActionPoints[1] }));
        assert(hand().length === 0 && cm._cardInFlight == null, '即时卡成功后才移出：' + q({ h: hand(), flight: cm._cardInFlight }));
        await round(130); // 等快速行动 100ms 本地提示
        assert(alerts.some(m => /快速行动/.test(m)), '缺快速行动提示：' + q(alerts));
        return `AP 5→16、baseAP 4→5、手牌 1→0；AP 未被 0 费卡多扣`;
    });

    await check('L9 同名牌两张 / 即时失败：失败保留 2 张且不扣 AP；成功按索引只移 1 张', async () => {
        reset(['rolling_connection', 'rolling_connection'], { ap: 10, scrollingMap: true });
        cm.handleCardUse('rolling_connection', 0);
        assert(hand().length === 2 && ap() === 10 && cm.usingCard === null, '已激活时重复使用应保留手牌/AP：' + q({ h: hand(), ap: ap() }));
        assert(alerts.some(m => /已处于激活/.test(m)), '缺重复激活提示：' + q(alerts));
        game.scrollingMap = false;
        cm.handleCardUse('rolling_connection', 1);
        assert(game.scrollingMap === true, '滚动联通未激活');
        assert(hand().length === 1 && hand()[0] === 'rolling_connection', '应只按索引移出 1 张：' + q(hand()));
        assert(ap() === 7, '成功应只扣 3 AP（10→7），实际 ' + ap());
        return '已激活失败：手牌 2/AP10 均保留；关闭后按 index=1 成功：手牌 2→1、AP 10→7';
    });

    await check('L10 护甲修复本地路径：取消不动；成功才移牌/扣 2 AP/护甲耐久与值提升', async () => {
        reset(['battle_armor'], { ap: 8, pieces: [['shield_bearer', 1, 5, 5]] });
        const shield = game.grid[5][5];
        const before = { d: shield.armor.durability, v: shield.armor.value };
        cm.handleCardUse('battle_armor', 0);
        assert(cm.usingCard && hand().length === 1 && ap() === 8, '选目标期间不应删牌/扣点');
        cm.cancelSelection();
        assert(hand().length === 1 && ap() === 8 && shield.armor.durability === before.d, '取消不应改手牌/AP/护甲');
        cm.handleCardUse('battle_armor', 0);
        const ok = cm.handleMapClick(5, 5);
        assert(ok === true && hand().length === 0 && ap() === 6 && cm.usingCard === null, '护甲修复成功后移牌/AP 不对：' + q({ ok, h: hand(), ap: ap() }));
        assert(shield.armor.durability === Math.min(12, before.d + 4) && shield.armor.value === Math.min(8, before.v + 1), '护甲修复效果不对：' + q({ before, after: shield.armor }));
        return `取消保留 1 张/AP8/护甲 ${before.d}/${before.v}；成功手牌 1→0、AP8→6、护甲 ${shield.armor.durability}/${shield.armor.value}`;
    });

    console.log('\n' + '─'.repeat(62));
    console.log(`卡牌本机生命周期测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
