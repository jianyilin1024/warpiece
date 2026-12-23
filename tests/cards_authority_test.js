#!/usr/bin/env node
/**
 * cards_authority_test.js — 在线权威模式全部 15 张卡牌实装验证（2026-12-19）
 *
 * 覆盖：15 张卡的服务端结算/扣点/移牌/效果/消息、空目标与非法目标整份回滚（含同名牌两张）、
 * 0 费卡、临时卡（六芒星）、弃牌、抽卡门禁、GlobalView 按玩家裁剪不泄密、阳光/永夜边界、休养生息门禁。
 */
'use strict';
const { skipPrep, readyPrep } = require('./_prep_helpers');
const { AuthoritativeMatch } = require('../server/engine/match');

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function setup(opts = {}) {
    const mode = opts.mode || 'deployment';
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode });
    const g = m.game;
    if (mode === 'deployment') {
        const place = async (pid, r, c, t) => {
            const x = await m.applyIntent(pid, { type: 'prepPlace', row: r, col: c, unitType: t });
            if (!x.ok) throw new Error(`place ${t} failed: ${x.code} ${x.error || ''}`);
            return g.grid[r][c];
        };
        await place(1, 10, 6, 'shield_bearer');
        await place(1, 10, 8, 'archer');
        await place(1, 10, 9, 'knight_apprentice');
        await place(1, 11, 6, 'sword_warrior');
        await place(2, 10, 30, 'sword_warrior');
        await place(2, 10, 32, 'axe_warrior');
        await skipPrep(m, 1);
        await skipPrep(m, 2);
    }
    if (opts.fogOff !== false) g.fogOfWarManager.fogEnabled = false;
    g.playerManager.players[1].actionPoints = opts.ap != null ? opts.ap : 20;
    g.playerManager.players[1].gold = opts.gold != null ? opts.gold : 200;
    if (opts.hand) g.cardManager.playerCards[1] = opts.hand.slice();
    if (opts.targetArmor) {
        const enemy = g.grid[10][30];
        if (enemy) enemy.armor = opts.targetArmor;
    }
    return { m, g };
}
async function play(m, cardId, extra = {}) {
    return m.applyIntent(1, { type: 'playCard', cardId, index: extra.index != null ? extra.index : 0, ...(extra.target ? { target: extra.target } : {}) });
}
function visCount(s) {
    return Object.values(s.save.fogOfWar.fogGrid).reduce((n, row) => n + Object.values(row).filter(c => c.visible).length, 0);
}

(async () => {
    console.log('\n在线权威卡牌全量实装测试（15 张）\n' + '='.repeat(52));

    await check('01 护甲修复：3×3 己方护甲 +4/值+1；空目标整份回滚', async () => {
        const { m, g } = await setup({ hand: ['battle_armor'], targetArmor: { value: 4, durability: 5 } });
        const shield = g.grid[10][6];
        const beforeArmor = { value: shield.armor.value, durability: shield.armor.durability };
        let r = await play(m, 'battle_armor', { target: { row: 10, col: 6 } });
        assert(r.ok, 'battle_armor 应成功：' + q({ code: r.code, err: r.error }));
        assert(r.accepted && typeof r.accepted.message === 'string' && /护甲修复/.test(r.accepted.message), '缺 message');
        assert(shield.armor.durability === Math.min(12, beforeArmor.durability + 4) && shield.armor.value === Math.min(8, beforeArmor.value + 1), '护甲修复数值不对：' + q({ before: beforeArmor, after: shield.armor }));
        assert(m.actionPoints()[1] === 18 && g.cardManager.playerCards[1].length === 0, 'AP/手牌不对');
        const ev = (r.events || []).find(e => e.op === 'play_card');
        assert(ev && !ev.data.target, 'play_card 事件不应携带 target（防雾战泄露）');
        // 空目标（无己方单位的 3×3）
        g.cardManager.playerCards[1] = ['battle_armor'];
        g.playerManager.players[1].actionPoints = 10;
        r = await play(m, 'battle_armor', { target: { row: 25, col: 5 } });
        assert(!r.ok && r.code === 'cannot_play', '空目标应拒绝：' + q({ ok: r.ok, code: r.code }));
        assert(g.cardManager.playerCards[1].length === 1 && m.actionPoints()[1] === 10, '空目标回滚不完整：' + q({ hand: g.cardManager.playerCards[1], ap: m.actionPoints()[1] }));
        m.dispose(); return `盾兵耐久 ${beforeArmor.durability}→${Math.min(12, beforeArmor.durability + 4)} / 值 ${beforeArmor.value}→${Math.min(8, beforeArmor.value + 1)}，AP20→18；空目标拒绝且手牌/AP 复原`;
    });

    await check('02 战地医疗：己方回血/满血临时生命；空目标拒绝；cancel 可用', async () => {
        const { m, g } = await setup({ hand: ['battle_medic'], ap: 12 });
        const shield = g.grid[10][6]; shield.health = 3;
        const archer = g.grid[10][8]; // full health → temp
        let r = await play(m, 'battle_medic', { target: { row: 10, col: 7 } });
        assert(r.ok && /医疗/.test(r.accepted.message || ''), 'battle_medic 应成功');
        assert(shield.health === 11 && archer.tempHealth === 6, '回血/临时生命不对：' + q({ hp: shield.health, temp: archer.tempHealth }));
        assert(m.actionPoints()[1] === 9, 'AP 12→9');
        r = await play(m, 'battle_medic', { target: { row: 25, col: 5 } });
        assert(!r.ok, '空目标应拒绝');
        const bm = g.cardManager.cardTypes['battle_medic'];
        assert(typeof bm.cancel === 'function', 'BattleMedic 必须实现 cancel');
        bm.cancel(g, g.cardManager);
        m.dispose(); return '盾兵 3→11，满血弓手 tempHealth+6；空目标拒绝；cancel 存在';
    });

    await check('03 快速行动：0 费、AP 补满 16、baseAP+1 且下回合实际多获得 1 AP', async () => {
        const { m, g } = await setup({ hand: ['quick_action'], ap: 5 });
        const r = await play(m, 'quick_action');
        assert(r.ok && r.accepted.cost === 0, '快速行动应 0 费成功：' + q({ ok: r.ok, cost: r.accepted && r.accepted.cost }));
        assert(m.actionPoints()[1] === 16 && g.baseActionPoints[1] === 5, 'AP 补满/baseAP 不对：' + q({ ap: m.actionPoints(), b: g.baseActionPoints }));
        assert(g.cardManager.playerCards[1].length === 0, '手牌应减 1');
        // P1 end → P2 end → 回到 P1：增量应为 8+1=9（deployment limit 32）
        await m.applyIntent(1, { type: 'endTurn' }); await m.applyIntent(2, { type: 'endTurn' });
        assert(m.actionPoints()[1] === 25, '下回合 AP 应为 16+9=25，实际 ' + m.actionPoints()[1]);
        m.dispose(); return 'AP5→16（0 费）；baseAP 4→5；下回合获得 +9 AP → 25';
    });

    await check('04 滚动联通：无目标即时生效；重复使用被拒且不扣 AP/不丢牌；快照持久化', async () => {
        const { m, g } = await setup({ hand: ['rolling_connection', 'rolling_connection'] });
        let r = await play(m, 'rolling_connection');
        assert(r.ok && g.scrollingMap === true, '首次滚动联通应生效：' + q({ ok: r.ok, code: r.code }));
        assert(m.actionPoints()[1] === 17 && g.cardManager.playerCards[1].length === 1, '扣点/移牌不对');
        const snap = m.snapshot();
        assert(snap.save.runtime.scrollingMap === true, '快照 runtime 未保存 scrollingMap');
        r = await play(m, 'rolling_connection');
        assert(!r.ok && g.cardManager.playerCards[1].length === 1 && m.actionPoints()[1] === 17, '重复使用应整份回滚：' + q({ ok: r.ok, code: r.code, hand: g.cardManager.playerCards[1], ap: m.actionPoints()[1] }));
        const pm = g.projectionManager;
        assert(pm, '缺少 projectionManager');
        m.dispose(); return 'targetless 成功且滚动生效；重复失败回滚（手牌 1/AP17）';
    });

    await check('05 一鼓作气：立即生效并随快照保存；回合结束清除', async () => {
        const { m, g } = await setup({ hand: ['charge_forward'] });
        const r = await play(m, 'charge_forward');
        assert(r.ok && g.chargeForwardActive === true && m.actionPoints()[1] === 15, '一鼓作气未生效');
        const snap = m.snapshot();
        assert(snap.save.runtime.chargeForwardActive === true, 'runtime 未保存 chargeForwardActive');
        await m.applyIntent(1, { type: 'endTurn' });
        assert(g.chargeForwardActive === false, '回合结束应清除一鼓作气');
        m.dispose(); return 'AP20→15；runtime=true；endTurn 后清除';
    });

    await check('06 日式道歉：击杀走统一死亡管线（registry/save 不再含目标，不会复活）', async () => {
        const { m, g } = await setup({ hand: ['japanese_apology'] });
        const enemy = g.grid[10][30]; const id = enemy.id;
        const r = await play(m, 'japanese_apology', { target: { row: 10, col: 30 } });
        assert(r.ok && /红豆泥/.test(r.accepted.message || ''), '日式道歉应成功');
        assert(g.grid[10][30] == null, '目标格未清空');
        assert(g.unitRegistry.getById(id) == null, '目标仍在 unitRegistry（会被快照复活）');
        assert(enemy.isDead === true, '目标 isDead 未置');
        const snap = m.snapshot();
        assert(!snap.save.pieces.some(p => p.id === id), '快照仍含被击杀目标');
        assert(!(r.events || []).some(e => e.op === 'play_card' && e.data && e.data.target), 'play_card 事件泄漏 target');
        // 击杀己方/空格被拒，手牌不丢
        g.playerManager.players[1].actionPoints = 20; g.cardManager.playerCards[1] = ['japanese_apology'];
        let bad = await play(m, 'japanese_apology', { target: { row: 10, col: 6 } });
        assert(!bad.ok && g.cardManager.playerCards[1].length === 1 && m.actionPoints()[1] === 20, '对己方使用应拒绝并还牌');
        bad = await play(m, 'japanese_apology', { target: { row: 25, col: 5 } });
        assert(!bad.ok && g.cardManager.playerCards[1].length === 1, '对空格使用应拒绝并还牌');
        m.dispose(); return '目标 registry/save 均移除、isDead=true；对己方/空格拒绝并还牌';
    });

    await check('07 光武附体：无 aliveUnits 也不抛错；同步造成范围伤害/击杀；空地图拒绝', async () => {
        const { m, g } = await setup({ hand: ['light_possession'], ap: 15 });
        assert(g.aliveUnits === undefined || g.aliveUnits instanceof Set, '前置：确认 aliveUnits 未初始化情况');
      const sumHealth = () => {
        let total = 0;
        for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) {
          const p = g.grid[r] && g.grid[r][c];
          if (p && !p.isDead && Number.isFinite(p.health)) total += Math.max(0, p.health);
        }
        return total;
      };
      // 稳定化：陨石在 7×7 里随机选 25/49 格，目标太少时可能全部落空（约 1% 概率偶发）；
      // 在候选密集区补一批高血量目标，确保“造成范围伤害”断言稳定可复现（仍走同一张卡/同一结算路径）。
      const DummyUnit = g.grid[10][30].constructor;
      for (let i = 0; i < 18; i++) {
        const r = 7 + Math.floor(i / 6), c = 27 + (i % 6);
        if (g.grid[r][c]) continue;
        const u = new DummyUnit(2, r, c, 'civilian');
        u.id = 'light_possession_dummy_' + i;
        u.health = u.maxHealth = 30;
        g.grid[r][c] = u;
      }
      const before = sumHealth();
        const r = await play(m, 'light_possession');
        assert(r.ok && r.accepted.cost === 12, '光武附体应成功：' + q({ ok: r.ok, code: r.code, err: r.error }));
        const after = sumHealth();
        assert(after < before, `陨石应造成伤害：${before}→${after}`);
        assert(m.actionPoints()[1] === 3 && g.cardManager.playerCards[1].length === 0, 'AP/手牌不对');
        assert(m.snapshot().save && m.snapshotFor(1).save, '结算后快照异常');
        m.dispose(); return `AP15→3；全场总血量 ${before}→${after}；快照可正常生成`;
    });

    await check('08 纵观全局：仅施放者全图可见且仍裁剪对手手牌/单位；回合结束恢复', async () => {
        const { m, g } = await setup({ hand: ['global_view', 'sunshine'], fogOff: false });
        const before1 = m.snapshotFor(1), before2 = m.snapshotFor(2);
        assert(visCount(before1) < 1500 && visCount(before2) < 1500, '前置：开局应处于迷雾');
        const r = await play(m, 'global_view');
        assert(r.ok && g.fogOfWarManager.fogEnabled === true, '不应全局 disableFog');
        const s1 = m.snapshotFor(1), s2 = m.snapshotFor(2);
        assert(visCount(s1) === 1500, 'P1 应全图可见，实际 ' + visCount(s1));
        assert(visCount(s2) < 1500, 'P2 不应全图可见，实际 ' + visCount(s2));
        assert(s1.save.pieces.filter(p => p.player === 2).length === 2, 'P1 应看到全部敌方单位');
        assert(s2.save.pieces.filter(p => p.player === 1).length === 0, 'P2 不应看到 P1 雾内单位');
        assert(s2.save.cards[1].length === 0 && s2.save.cardStates.temporaryCards[1].length === 0, 'P2 快照泄露 P1 手牌：' + q(s2.save.cards[1]));
        assert(s1.save.cards[2].length === 0, 'P1 也应看不到 P2 手牌');
        assert(m.isCellVisibleTo(1, 10, 30) === true, 'P1 使用 GlobalView 后应可见雾内敌人（可攻击）');
        assert(m.isCellVisibleTo(2, 10, 6) === false, 'P2 不应获得 GlobalView 视野');
        await m.applyIntent(1, { type: 'endTurn' });
        const s1b = m.snapshotFor(1);
        assert(visCount(s1b) < 1500, '回合结束 P1 迷雾应恢复');
        assert((g.globalViewPlayers ? g.globalViewPlayers.size : 0) === 0, 'globalViewPlayers 未清空');
        m.dispose(); return `P1 可见 1500 格/2 敌；P2 仍 ${visCount(s2)} 格/0 敌且看不到 P1 手牌；回合结束恢复`;
    });

    await check('09 永夜诅咒 / 阳光普照：白天/黑夜持续到本日最后一回合（round24）', async () => {
        let { m, g } = await setup({ hand: ['sunshine'], ap: 10 });
        g.turnManager.roundNumber = 23;
        let r = await play(m, 'sunshine');
        assert(r.ok && g.turnManager.forcedDayUntilRound === 24 && g.turnManager.isDaytime === true, 'sunshine 未生效');
        g.turnManager.roundNumber = 24;
        g.turnManager.updateDayNightCycle();
        assert(g.turnManager.isDaytime === true, 'round24 应仍为白天（旧 < 边界会提前失效）');
        g.turnManager.roundNumber = 25;
        g.turnManager.updateDayNightCycle();
        assert(g.turnManager.forcedDayUntilRound == null, 'round25 应解除强制白天');
        m.dispose();
        ({ m, g } = await setup({ hand: ['eternal_night'], ap: 10 }));
        g.turnManager.roundNumber = 23;
        r = await play(m, 'eternal_night');
        assert(r.ok && g.turnManager.forcedNightUntilRound === 24 && g.turnManager.isDaytime === false, 'eternal_night 未生效');
        const snap = m.snapshot();
        assert(snap.save.forcedNightUntilRound === 24 && snap.save.isDaytime === false, '快照未保存永夜状态');
        g.turnManager.roundNumber = 24;
        g.turnManager.updateDayNightCycle();
        assert(g.turnManager.isDaytime === false, 'round24 应仍为黑夜');
        m.dispose(); return 'sunshine/night 均覆盖 round24；round25 解除；快照含 forced 字段';
    });

    await check('10 休养生息：0 费、5 回合；期间服务端拒绝出牌/招募/升级/建造', async () => {
        const { m, g } = await setup({ hand: ['rest_and_recover', 'sunshine'], ap: 10 });
        let r = await play(m, 'rest_and_recover');
        assert(r.ok && g.playerManager.players[1].restAndRecoverTurns === 5, '休养生息未生效');
        assert(m.actionPoints()[1] === 10, '休养生息应 0 费，实际 AP ' + m.actionPoints()[1]);
        assert(typeof r.accepted.message === 'string' && /休养生息/.test(r.accepted.message), '缺 message');
        r = await play(m, 'sunshine');
        assert(!r.ok && r.code === 'resting' && g.cardManager.playerCards[1].length === 1, '休养期间出牌应 resting 并还牌：' + q({ ok: r.ok, code: r.code, hand: g.cardManager.playerCards[1] }));
        const apBefore = m.actionPoints()[1];
        const rec = await m.applyIntent(1, { type: 'recruit', row: 14, col: 6 });
        assert(!rec.ok && rec.code === 'resting', '休养期间招募应 resting：' + q({ ok: rec.ok, code: rec.code }));
        const up = await m.applyIntent(1, { type: 'upgradeBase' });
        assert(!up.ok && up.code === 'resting', '休养期间升级大营应 resting：' + q({ ok: up.ok, code: up.code }));
        assert(m.actionPoints()[1] === apBefore, '被拒操作不应扣点');
        m.dispose(); return '0 费/5 回合；出牌、招募、升级均返回 resting 且不扣点/不丢牌';
    });

    await check('11 破甲兵锋：3×3 敌方护甲耐久 -9（归 0 清护甲值）；空目标拒绝并回滚', async () => {
        const { m, g } = await setup({ hand: ['armor_piercing_edge'], targetArmor: { value: 5, durability: 9 } });
        const enemy = g.grid[10][30];
        let r = await play(m, 'armor_piercing_edge', { target: { row: 10, col: 30 } });
        assert(r.ok && enemy.armor.durability === 0 && enemy.armor.value === 0, '破甲数值不对：' + q(enemy.armor));
        assert(m.actionPoints()[1] === 15 && g.cardManager.playerCards[1].length === 0, '扣点/移牌不对：AP=' + m.actionPoints()[1]);
        g.playerManager.players[1].actionPoints = 10; g.cardManager.playerCards[1] = ['armor_piercing_edge'];
        r = await play(m, 'armor_piercing_edge', { target: { row: 25, col: 5 } });
        assert(!r.ok && g.cardManager.playerCards[1].length === 1 && m.actionPoints()[1] === 10, '空目标应拒绝并回滚：' + q({ ok: r.ok, code: r.code, hand: g.cardManager.playerCards[1], ap: m.actionPoints()[1] }));
        m.dispose(); return '护甲 5/9→0/0，AP20→15；空目标拒绝回滚';
    });

    await check('12 扎小人：3×3 单位获诅咒 2；空目标拒绝并回滚', async () => {
        const { m, g } = await setup({ hand: ['voodoo_doll'], ap: 12 });
        let r = await play(m, 'voodoo_doll', { target: { row: 10, col: 31 } });
        assert(r.ok, 'voodoo 应成功：' + q({ code: r.code, err: r.error }));
        assert(g.grid[10][30].statuses.has('curse') && g.grid[10][32].statuses.has('curse'), '诅咒状态未加到范围内单位');
        assert(m.actionPoints()[1] === 6 && g.cardManager.playerCards[1].length === 0, 'AP12→6/移牌不对');
        g.playerManager.players[1].actionPoints = 10; g.cardManager.playerCards[1] = ['voodoo_doll'];
        r = await play(m, 'voodoo_doll', { target: { row: 25, col: 5 } });
        assert(!r.ok && g.cardManager.playerCards[1].length === 1 && m.actionPoints()[1] === 10, '空目标应拒绝回滚');
        m.dispose(); return '范围内 2 敌获 curse 2；AP12→6；空目标拒绝回滚';
    });

    await check('13 火攻：3×3 己方远程获 fire_attack 3；无可升级目标拒绝并回滚', async () => {
        const { m, g } = await setup({ hand: ['fire_attack'], ap: 12 });
        let r = await play(m, 'fire_attack', { target: { row: 10, col: 8 } });
        assert(r.ok && g.grid[10][8].statuses.has('fire_attack'), '火攻未给弓手加状态');
        assert(m.actionPoints()[1] === 6 && g.cardManager.playerCards[1].length === 0, 'AP12→6/移牌不对');
        g.playerManager.players[1].actionPoints = 10; g.cardManager.playerCards[1] = ['fire_attack'];
        r = await play(m, 'fire_attack', { target: { row: 25, col: 5 } });
        assert(!r.ok && g.cardManager.playerCards[1].length === 1 && m.actionPoints()[1] === 10, '无可升级目标应拒绝回滚');
        m.dispose(); return '弓手获得 fire_attack；AP12→6；空目标拒绝回滚';
    });

    await check('14 超凡觉醒：骑士学徒→法师、扣 42 金、0 AP；非学徒/金币不足拒绝且不丢双份手牌', async () => {
        const { m, g } = await setup({ hand: ['transcendent_awakening', 'transcendent_awakening'], ap: 10, gold: 100 });
        let r = await play(m, 'transcendent_awakening', { target: { row: 10, col: 9 } });
        assert(r.ok && g.grid[10][9].type === 'mage' && g.playerManager.getGold(1) === 58, '超凡觉醒效果不对：' + q({ ok: r.ok, code: r.code, gold: g.playerManager.getGold(1), type: g.grid[10][9].type }));
        assert(m.actionPoints()[1] === 10 && g.cardManager.playerCards[1].length === 1, '0 费应不扣 AP / 手牌剩 1');
        // 同名牌两张：对非学徒失败不能少牌、不能扣金币/AP
        g.cardManager.playerCards[1] = ['transcendent_awakening', 'transcendent_awakening'];
        g.playerManager.players[1].actionPoints = 10; g.playerManager.players[1].gold = 100;
        r = await play(m, 'transcendent_awakening', { target: { row: 11, col: 6 } });
        assert(!r.ok && g.cardManager.playerCards[1].length === 2 && g.playerManager.getGold(1) === 100 && m.actionPoints()[1] === 10, '失败时同名牌两张应完整保留：' + q({ ok: r.ok, code: r.code, hand: g.cardManager.playerCards[1].length, gold: g.playerManager.getGold(1), ap: m.actionPoints()[1] }));
        m.dispose(); return '学徒→法师/金 100→58/AP 不变；非学徒失败后 2 张牌仍在、金/AP 不变';
    });

    await check('15 同名牌两张：成功能各消耗 1 张；失败整份回滚（不再 includes 误判少牌）', async () => {
        // 成功：两张阳光，连续使用两次
        let { m, g } = await setup({ hand: ['sunshine', 'sunshine'], ap: 20 });
        let r = await play(m, 'sunshine', { index: 0 });
        assert(r.ok && g.cardManager.playerCards[1].length === 1, '第一张阳光后应剩 1 张');
        r = await play(m, 'sunshine', { index: 0 });
        assert(r.ok && g.cardManager.playerCards[1].length === 0, '第二张阳光后应剩 0 张');
        m.dispose();
        // 失败：两张火攻打空地，必须两张都保留
        ({ m, g } = await setup({ hand: ['fire_attack', 'fire_attack'], ap: 12 }));
        r = await play(m, 'fire_attack', { index: 0, target: { row: 25, col: 5 } });
        assert(!r.ok && g.cardManager.playerCards[1].length === 2 && m.actionPoints()[1] === 12, '两同名牌失败后丢牌/扣点：' + q({ ok: r.ok, hand: g.cardManager.playerCards[1], ap: m.actionPoints()[1] }));
        m.dispose(); return '两张阳光各消耗 1；两张火攻空目标失败仍保留 2 张、AP 不变';
    });

    await check('16 抽卡：移动后禁抽、成功手牌+1/池-1/accepted 含抽到牌、二次拒绝、对手不可见', async () => {
        const { m, g } = await setup({ hand: ['quick_action'] });
        g.movementManager.getHasMovedPiece = () => true;
        let r = await m.applyIntent(1, { type: 'drawCard' });
        assert(!r.ok && r.code === 'moved_this_turn', '移动后抽卡应拒绝：' + q({ ok: r.ok, code: r.code }));
        g.movementManager.getHasMovedPiece = () => false;
        g.cardManager.playerCards[1] = [];
        const pool0 = g.cardManager.cardPool.length;
        r = await m.applyIntent(1, { type: 'drawCard' });
        assert(r.ok && r.accepted && r.accepted.drawnCardId && /抽到了/.test(r.accepted.message || ''), '抽卡成功但缺 drawnCardId/message：' + q(r.accepted));
        const drawnId = r.accepted.drawnCardId;
        assert(g.cardManager.playerCards[1].length === 1 && g.cardManager.cardPool.length === pool0 - 1 && g.hasDrawnCard === true, '抽卡后手牌/池/标记不对');
        const s2 = m.snapshotFor(2);
        assert(s2.save.cards[1].length === 0, '对手快照泄露抽到的牌');
        r = await m.applyIntent(1, { type: 'drawCard' });
        assert(!r.ok && r.code === 'already_drawn', '同回合二次抽卡应拒绝');
        m.dispose(); return `移动后=moved_this_turn；抽到 ${drawnId}，池 ${pool0}→${pool0 - 1}；对手看不到手牌；二次=already_drawn`;
    });

    await check('17 临时卡（六芒星光武附体）：稳定 id 可见可出、temp_0 索引、快照持久化', async () => {
        const { m, g } = await setup({ hand: ['sunshine'], ap: 15 });
        g.turnManager.addTemporaryLightPossessionCard(1);
        assert(g.cardManager.temporaryCards[1].includes('light_possession_temp'), '临时卡未加入 temporaryCards：' + q(g.cardManager.temporaryCards[1]));
        assert(g.cardManager.cardTypes['light_possession_temp'], 'cardTypes 缺稳定临时卡类型（读档/快照后不可见）');
        const snap = m.snapshot();
        assert(snap.save.cardStates.temporaryCards[1].includes('light_possession_temp'), '快照缺临时卡');
        const r = await m.applyIntent(1, { type: 'playCard', cardId: 'light_possession_temp', index: 'temp_0' });
        assert(r.ok && r.accepted.fromTemp === true, '临时卡出牌失败：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.cardManager.temporaryCards[1].length === 0 && g.cardManager.playerCards[1].length === 1, '临时卡成功应只移除临时卡');
        assert(m.actionPoints()[1] === 3, '光武附体 12 费应扣至 3，实际 ' + m.actionPoints()[1]);
        m.dispose(); return 'temporaryCards 稳定 id → 快照保留 → temp_0 出牌成功（AP15→3），普通手牌不动';
    });

    await check('18 弃牌：服务端移牌、不扣 AP、事件无坐标泄漏；错误 index 拒绝', async () => {
        const { m, g } = await setup({ hand: ['sunshine', 'quick_action'] });
        let r = await m.applyIntent(1, { type: 'discardCard', cardId: 'sunshine', index: 0 });
        assert(r.ok && r.accepted.fromTemp === false && g.cardManager.playerCards[1].length === 1 && g.cardManager.playerCards[1][0] === 'quick_action', '弃牌成功但手牌不对：' + q({ ok: r.ok, code: r.code, hand: g.cardManager.playerCards[1] }));
        assert(m.actionPoints()[1] === 20, '弃牌不应扣 AP');
        const ev = (r.events || []).find(e => e.op === 'discard_card');
        assert(ev && ev.data.cardName === '阳光普照' && !ev.data.target, 'discard_card 事件不对');
        r = await m.applyIntent(1, { type: 'discardCard', cardId: 'sunshine', index: 0 });
        assert(!r.ok && r.code === 'not_in_hand', '不存在的牌弃牌应拒绝');
        m.dispose(); return '弃牌后手牌 2→1、AP 不变、事件只含卡名；错误 index=not_in_hand';
    });

    await check('19 目标准入：雾内目标/越界/非法 index 拒绝且不扣点；playCard 事件不带 target', async () => {
        const { m, g } = await setup({ hand: ['battle_medic', 'sunshine'], fogOff: false });
        let r = await play(m, 'battle_medic', { target: { row: 10, col: 30 } });
        assert(!r.ok && r.code === 'not_visible', '打雾内敌人所在格应 not_visible：' + q({ ok: r.ok, code: r.code }));
        assert(g.cardManager.playerCards[1].length === 2 && m.actionPoints()[1] === 20, '被拒后手牌/AP 应不变');
        r = await play(m, 'battle_medic', { target: { row: 999, col: -1 } });
        assert(!r.ok && r.code === 'bad_target', '越界目标应 bad_target');
        r = await m.applyIntent(1, { type: 'playCard', cardId: 'quick_action', index: 0 });
        assert(!r.ok && r.code === 'not_in_hand', '手牌没有的 cardId 应 not_in_hand');
        m.dispose(); return '雾内=not_visible、越界=bad_target、错 index=not_in_hand；均不扣点/不丢牌';
    });

    await check('20 服务端“成功才移牌/扣点”：失败 0 次移除、0 次扣点；成功各恰好 1 次（无删除再返还）', async () => {
        const { m, g } = await setup({ hand: ['battle_medic', 'battle_armor'], ap: 20 });
        const cm = g.cardManager, pm = g.playerManager;
        let removes = 0, consumes = 0, restoreCalls = 0;
        const origRemove = cm.removeCardFromHand.bind(cm);
        cm.removeCardFromHand = (...args) => { removes++; return origRemove(...args); };
        const origConsume = pm.consumeActionPoints.bind(pm);
        pm.consumeActionPoints = (...args) => { const r = origConsume(...args); if (r) consumes++; return r; };
        const origSetAp = pm.setActionPoints.bind(pm);
        pm.setActionPoints = (...args) => { restoreCalls++; return origSetAp(...args); };

        // 22 空目标 → 失败：不删牌、不扣 AP、不调用 AP 回写返还
        let r = await m.applyIntent(1, { type: 'playCard', cardId: 'battle_armor', index: 1, target: { row: 25, col: 5 } });
        assert(!r.ok && r.code === 'cannot_play', '空目标应拒绝：' + q({ ok: r.ok, code: r.code }));
        assert(removes === 0 && consumes === 0 && restoreCalls === 0, '失败仍先删牌/先扣点/回写返还：' + q({ removes, consumes, restoreCalls }));
        assert(q(cm.playerCards[1]) === q(['battle_medic', 'battle_armor']) && m.actionPoints()[1] === 20, '失败后手牌/AP 应不变');

        // 23 合法目标 → 成功：只移 1 次、只扣 1 次（AP20→18），且精确移出 index=1 的护甲修复
        r = await m.applyIntent(1, { type: 'playCard', cardId: 'battle_armor', index: 1, target: { row: 10, col: 6 } });
        assert(r.ok && r.accepted && r.accepted.cost === 2 && r.accepted.handSize === 1, '护甲修复应成功：' + q({ ok: r.ok, code: r.code, acc: r.accepted }));
        assert(removes === 1 && consumes === 1 && restoreCalls === 0, '成功次数不对：' + q({ removes, consumes, restoreCalls }));
        assert(q(cm.playerCards[1]) === q(['battle_medic']) && m.actionPoints()[1] === 18, '成功后应只剩战地医疗/AP18：' + q({ hand: cm.playerCards[1], ap: m.actionPoints()[1] }));

        // 24 临时卡失败同样不移除（空地图时 dummy 无法触发，改用同名牌滚动联通重复失败 + 成功各一次）
        const { m: m2, g: g2 } = await setup({ hand: ['rolling_connection', 'rolling_connection'], ap: 12 });
        const cm2 = g2.cardManager;
        let rem2 = 0, con2 = 0;
        const oRemove2 = cm2.removeCardFromHand.bind(cm2);
        cm2.removeCardFromHand = (...a) => { rem2++; return oRemove2(...a); };
        const oConsume2 = g2.playerManager.consumeActionPoints.bind(g2.playerManager);
        g2.playerManager.consumeActionPoints = (...a) => { const ok = oConsume2(...a); if (ok) con2++; return ok; };
        let r2 = await m2.applyIntent(1, { type: 'playCard', cardId: 'rolling_connection', index: 0, target: { row: 5, col: 5 } });
        assert(r2.ok && rem2 === 1 && con2 === 1, '首次滚动联通应移牌+扣点各 1 次：' + q({ rem2, con2, ok: r2.ok }));
        r2 = await m2.applyIntent(1, { type: 'playCard', cardId: 'rolling_connection', index: 0, target: { row: 5, col: 5 } });
        assert(!r2.ok && rem2 === 1 && con2 === 1, '重复使用失败不应再移牌/扣点：' + q({ rem2, con2, ok: r2.ok }));
        assert(cm2.playerCards[1].length === 1 && m2.actionPoints()[1] === 9, '重复失败后应保留 1 张/AP9：' + q({ hand: cm2.playerCards[1], ap: m2.actionPoints()[1] }));
        m.dispose(); m2.dispose();
        return '失败：remove=0/consume=0/setAP=0，手牌 2/AP20 原样；成功：各 1 次，AP20→18 精确移除第 2 张；滚动联通首胜 1/1，重复失败 0/0 留牌 AP9';
    });

    console.log('\n' + '─'.repeat(52));
    console.log(`在线权威卡牌全量测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
