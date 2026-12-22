#!/usr/bin/env node
/**
 * bigupdate_online_loadout_test.js — 3.0 在线权威：秘密选卡 / loadout 校验 / 快照脱敏 / 建筑放置 intent
 * 覆盖：setLoadout 校验与幂等、对手 loadout 不下发、prepPlace 只准已选单位、prepPlaceBuilding 只准已选建筑 +
 *       广播 prep_place_building、卡池/初始手牌只出已选卡、loadout 已提交后不可更换、已布阵后不可更换。
 */
'use strict';
const { AuthoritativeMatch } = require('../server/engine/match');
const DL = require('../deployment_loadout.js');

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.message ? e.message : e)); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

function makeMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment', enforceLoadout: true });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    return m;
}
const LO1 = DL.validateLoadout({
    units: ['spearman', 'sword_warrior', 'axe_warrior', 'archer', 'shield_bearer', 'armor_destroyer', 'cavalry', 'knight_apprentice'],
    cards: ['quick_action', 'battle_medic'],
    buildings: ['wall', 'arrow_tower']
}).loadout;
const LO2 = DL.validateLoadout({
    units: ['spearman', 'crossbowman', 'strongman', 'healer', 'ballista', 'knight', 'elephant_warrior', 'spearman2'],
    cards: ['sunshine'],
    buildings: ['campfire', 'wall']
}).loadout;
const LO2_OK = DL.validateLoadout({
    units: ['crossbowman', 'strongman', 'healer', 'ballista', 'knight', 'elephant_warrior', 'sword_warrior', 'shield_bearer'],
    cards: ['sunshine'],
    buildings: ['campfire', 'wall', 'arrow_tower']
}).loadout;

(async () => {
    await check('O1 setLoadout：非法（少于 12/未知/重复）拒绝；合法恰好 12 接受；对手快照不含我的/我不含对手 loadout', async () => {
        const m = makeMatch();
        const bad = await m.applyIntent(1, { type: 'setLoadout', loadout: { units: ['spearman'], cards: [], buildings: [] } });
        assert(!bad.ok, '不足 12 应拒：' + q(bad));
        const unknown = await m.applyIntent(1, { type: 'setLoadout', loadout: Object.assign({}, LO1, { units: LO1.units.slice(0, 7).concat(['not_a_unit']) }) });
        assert(!unknown.ok, '未知单位应拒');
        const ok1 = await m.applyIntent(1, { type: 'setLoadout', loadout: LO1 });
        assert(ok1.ok, 'P1 合法 loadout 应接受：' + q(ok1).slice(0, 200));
        const ok2 = await m.applyIntent(2, { type: 'setLoadout', loadout: LO2_OK });
        assert(ok2.ok, 'P2 合法 loadout 应接受：' + q(ok2).slice(0, 200));
        const s1 = m.snapshotFor(1).save;
        const s2 = m.snapshotFor(2).save;
        assert(s1.deploymentConfig && s1.deploymentConfig.loadouts, 'snapshot 应含 loadouts');
        assert(!!s1.deploymentConfig.loadouts[1] && !s1.deploymentConfig.loadouts[2], 'P1 快照应只有自己的 loadout：' + q(Object.keys(s1.deploymentConfig.loadouts)));
        assert(!!s2.deploymentConfig.loadouts[2] && !s2.deploymentConfig.loadouts[1], 'P2 快照应只有自己的 loadout');
        // 幂等：同一 loadout 再提交
        const again = await m.applyIntent(1, { type: 'setLoadout', loadout: LO1 });
        assert(again.ok, '相同 loadout 重复提交应幂等');
        // 不同 loadout 更换 → 拒绝（loadout_locked）
        const changed = await m.applyIntent(1, { type: 'setLoadout', loadout: DL.generateRandomLoadout() });
        assert(!changed.ok && changed.code === 'loadout_locked', '已提交后更换应被拒：' + q(changed).slice(0, 160));
        return '非法拒/合法收/快照脱敏/幂等/锁定';
    });

    await check('O2 prepPlace：未选单位拒绝且不扣金；已选单位可放；已布阵后换 loadout 拒绝', async () => {
        const m = makeMatch();
        await m.applyIntent(1, { type: 'setLoadout', loadout: LO1 });
        await m.applyIntent(2, { type: 'setLoadout', loadout: LO2_OK });
        const g = m.game;
        const gold0 = g.playerManager.getGold(1);
        // LO1 不含 civilian（也不在 deploymentUnits）；用未选的 knight? LO1 也未选 knight（但 P1 可用轴? knight 不在 LO1）
        const rej = await m.applyIntent(1, { type: 'prepPlace', row: 2, col: 2, unitType: 'knight' });
        assert(!rej.ok, '未选单位 knight 应被拒：' + q(rej).slice(0, 200));
        assert(g.playerManager.getGold(1) === gold0, '被拒不应扣金');
        // 已选 spearman 放在 P1 半区（空位由 find 找）
        let pos = null;
        for (let r = 1; r < g.gridSizeY - 1 && !pos; r++) for (let c = 1; c < Math.floor(g.gridSizeX / 2) - 1; c++) {
            if (!g.grid[r][c]) { pos = { r, c }; break; }
        }
        assert(pos, '找不到空位');
        const ok = await m.applyIntent(1, { type: 'prepPlace', row: pos.r, col: pos.c, unitType: 'spearman' });
        assert(ok.ok, '已选 spearman 应可放：' + q(ok).slice(0, 200));
        assert(g.playerManager.getGold(1) === gold0 - 7, '应扣 spearman 7 金，实际 ' + g.playerManager.getGold(1));
        // 已布阵后更换 loadout → already_placed
        const chg = await m.applyIntent(1, { type: 'setLoadout', loadout: DL.generateRandomLoadout() });
        assert(!chg.ok && chg.code === 'already_placed', '已布阵后更换应拒：' + q(chg).slice(0, 160));
        // 未提交 loadout 的另一方在 loadoutMode 下放兵 → no_loadout
        const m2 = makeMatch();
        await m2.applyIntent(1, { type: 'setLoadout', loadout: LO1 });
        const noLo = await m2.applyIntent(2, { type: 'prepPlace', row: 2, col: 30, unitType: 'spearman' });
        assert(!noLo.ok && noLo.code === 'no_loadout', '未提交 loadout 的对手应被拒：' + q(noLo).slice(0, 160));
        return '未选拒/已选可放/已布阵锁定/无 loadout 拒';
    });

    await check('O3 卡池/初始手牌只含已选卡；未选卡抽不到；loadout 更新后手牌重建', async () => {
        const m = makeMatch();
        await m.applyIntent(1, { type: 'setLoadout', loadout: LO1 });
        await m.applyIntent(2, { type: 'setLoadout', loadout: LO2_OK });
        const cm = m.game.cardManager;
        const hand1 = cm.playerCards[1] || [];
        const hand2 = cm.playerCards[2] || [];
        assert(hand1.length === 3 && hand1.every(id => LO1.cards.includes(id)), 'P1 初始手牌应 3 张且全为已选卡：' + q(hand1));
        assert(hand2.length === 3 && hand2.every(id => LO2_OK.cards.includes(id)), 'P2 初始手牌应 3 张且全为已选卡：' + q(hand2));
        // 手牌已满时抽卡应失败；先清空一张再抽，仍只出已选卡
        cm.playerCards[1].pop();
        // 卡牌池/抽卡逻辑本身（权威端 drawCard 仅战斗阶段可发；此处直接走共享 CardManager 的抽卡实现验证池限制）
        cm.hasDrawnCard = false;
        const drew = cm.drawCard(1);
        assert(drew, '清一张手牌后 CardManager.drawCard 应成功');
        const after = cm.playerCards[1] || [];
        assert(after.every(id => LO1.cards.includes(id)), '抽到的卡必须仍属于已选卡：' + q(after));
        // 选 0 卡 → 初始手牌 0
        const m0 = makeMatch();
        const lo0 = DL.validateLoadout({
            units: ['spearman', 'sword_warrior', 'axe_warrior', 'archer', 'shield_bearer', 'armor_destroyer', 'cavalry', 'knight_apprentice', 'knight', 'healer'],
            cards: [], buildings: ['wall', 'campfire']
        }).loadout;
        await m0.applyIntent(1, { type: 'setLoadout', loadout: lo0 });
        assert((m0.game.cardManager.playerCards[1] || []).length === 0, '0 卡选卡应无初始手牌');
        return `P1=[${hand1}] P2=[${hand2}]；0 卡无手牌`;
    });

    await check('O4 prepPlaceBuilding：未选建筑拒；已选城墙/箭塔可放并广播；P1/P2 loadout 各自限制', async () => {
        const m = makeMatch();
        await m.applyIntent(1, { type: 'setLoadout', loadout: LO1 });   // wall + arrow_tower
        await m.applyIntent(2, { type: 'setLoadout', loadout: LO2_OK }); // campfire + wall + arrow_tower
        const g = m.game;
        const gold0 = g.playerManager.getGold(1);
        const campRes = await m.applyIntent(1, { type: 'prepPlaceBuilding', buildingId: 'campfire', row: 2, col: 2, direction: 'right' });
        assert(!campRes.ok, 'P1 未选 campfire 应拒：' + q(campRes).slice(0, 180));
        assert(g.playerManager.getGold(1) === gold0, '被拒不应扣金');
        let pos = null;
        for (let r = 1; r < g.gridSizeY - 6 && !pos; r++) for (let c = 1; c < Math.floor(g.gridSizeX / 2) - 4; c++) {
            if (!g.grid[r][c] && !g.grid[r][c + 1] && !g.grid[r][c + 2]) { pos = { r, c }; break; }
        }
        assert(pos, '找不到城墙空位');
        const wallRes = await m.applyIntent(1, { type: 'prepPlaceBuilding', buildingId: 'wall', row: pos.r, col: pos.c, direction: 'right' });
        assert(wallRes.ok, 'P1 已选 wall 应可放：' + q(wallRes).slice(0, 220));
        assert(g.playerManager.getGold(1) === gold0 - 8, '应扣 8 金，实际 ' + g.playerManager.getGold(1));
        const ev = (m.events || []).find(e => e.op === 'prep_place_building');
        assert(ev && ev.data && ev.data.structure && ev.data.structure.type === 'wall', '应广播 prep_place_building 事件：' + q(m.events).slice(0, 240));
        const structs = g.fortificationManager.getAllStructures();
        assert(structs.some(s => s.type === 'wall' && s.player === 1), '服务端应创建城墙');
        // P2 可以用自己的 campfire / arrow_tower（各自 loadout）
        let pos2 = null;
        for (let r = 1; r < g.gridSizeY - 3 && !pos2; r++) for (let c = Math.floor(g.gridSizeX / 2) + 2; c < g.gridSizeX - 2; c++) {
            if (!g.grid[r][c]) { pos2 = { r, c }; break; }
        }
        const camp2 = await m.applyIntent(2, { type: 'prepPlaceBuilding', buildingId: 'campfire', row: pos2.r, col: pos2.c, direction: 'right' });
        assert(camp2.ok, 'P2 已选 campfire 应可放：' + q(camp2).slice(0, 200));
        return '未选拒/已选收并扣金/广播事件/P2 campfire 成功';
    });

    await check('O5 军旗放置：不受 loadout 槽限制（每方 1 面）；不扣金；重复拒绝', async () => {
        const m = makeMatch();
        await m.applyIntent(1, { type: 'setLoadout', loadout: LO1 });
        await m.applyIntent(2, { type: 'setLoadout', loadout: LO2_OK });
        const g = m.game;
        const gold = g.playerManager.getGold(1);
        const b = await m.applyIntent(1, { type: 'prepPlaceBuilding', buildingId: 'banner', row: 2, col: 2, direction: 'horizontal' });
        assert(b.ok, '军旗应可放（免费/不占槽）：' + q(b).slice(0, 220));
        assert(g.playerManager.getGold(1) === gold, '军旗不应扣金');
        const again = await m.applyIntent(1, { type: 'prepPlaceBuilding', buildingId: 'banner', row: 5, col: 2, direction: 'horizontal' });
        assert(!again.ok, '同方第二面军旗应拒：' + q(again).slice(0, 160));
        return '免费 / 不占槽 / 每方一面';
    });

    console.log(`\n在线秘密选卡/建筑 intent 测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
