#!/usr/bin/env node
/**
 * bugfix_banner_requirement_test.js — 2026-12-23 新机制：必须放置军旗才能结束准备状态
 * 覆盖：
 *  - 权威端 prepSkip / prepReady 无军旗一律 banner_required，阶段与完成标记零变化；
 *  - 放下己方军旗后 prepSkip / prepReady 正常接受并进入战斗；
 *  - 只有自己军旗不够（P1 已放、P2 未放时 P2 仍被拒）；
 *  - 军旗机制不误伤非布阵模式（标准模式无军旗也可正常开始/结束准备流程由既有测试覆盖）；
 *  - 在线权威 prepPlace 的单位名字来自 data/names.txt（不再全部是 Unit-<时间戳>）。
 * 用法：node tests/bugfix_banner_requirement_test.js
 */
'use strict';
const { AuthoritativeMatch } = require('../server/engine/match');

const results = [];
let failed = 0;
async function check(name, fn) {
    try { const d = await fn(); results.push({ name, ok: true }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; results.push({ name, ok: false, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

async function placeBanner(m, pid) {
    const g = m.game, fm = g.fortificationManager;
    const start = pid === 1 ? 0 : Math.floor(g.gridSizeX / 2);
    const end = pid === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
    for (let r = 0; r < g.gridSizeY; r++) {
        for (let c = start; c < end; c++) {
            const res = await m.applyIntent(pid, { type: 'prepPlaceBuilding', buildingId: 'banner', row: r, col: c, direction: 'horizontal' });
            if (res.ok) return { r, c };
        }
    }
    throw new Error('找不到放置军旗的位置');
}

(async () => {
    console.log('\n军旗结束准备前置 + 权威单位命名回归（2026-12-23）');
    console.log('='.repeat(60));

    await check('B1 权威 prepSkip（同时布阵）：无军旗被拒，补军旗后 P1/P2 各自准备，双方准备后开战', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        const g = m.game;
        assert(g.isPreparationPhase === true && g.preparationPhasePlayer === 1, '初始应在 P1 准备阶段');
        const rej1 = await m.applyIntent(1, { type: 'prepSkip' });
        assert(rej1.ok === false && rej1.code === 'banner_required', 'P1 无军旗 prepSkip 应 banner_required：' + q(rej1));
        assert(/军旗/.test(rej1.error || ''), '错误文案应提示军旗：' + q(rej1));
        assert(g.isPreparationPhase === true && g.preparationPhasePlayer === 1 && !g.player1PreparationComplete, '被拒后不得改变准备阶段状态');
        const p1Spot = await placeBanner(m, 1);
        const ok1 = await m.applyIntent(1, { type: 'prepSkip' });
        assert(ok1.ok === true && g.player1PreparationComplete === true && g.player2PreparationComplete === false, 'P1 放军旗后 prepSkip（=准备）应单方接受：' + q(ok1));
        assert(g.isPreparationPhase === true, '单方准备不应立即开战');
        const rej2 = await m.applyIntent(2, { type: 'prepSkip' });
        assert(rej2.ok === false && rej2.code === 'banner_required', 'P2 无军旗 prepSkip 应被拒：' + q(rej2));
        assert(g.isPreparationPhase === true && g.player1PreparationComplete === true && !g.player2PreparationComplete, 'P2 被拒后阶段/已准备状态不变');
        const p2Spot = await placeBanner(m, 2);
        const ok2 = await m.applyIntent(2, { type: 'prepSkip' });
        assert(ok2.ok === true && g.isPreparationPhase === false, 'P2 放军旗后 prepSkip 应开始战斗：' + q(ok2));
        assert(ok2.accepted && ok2.accepted.bothReady === true, '双方均准备应 bothReady=true：' + q(ok2.accepted));
        assert(g.playerManager.currentPlayerId === 1, '开战后应由 P1 先手');
        return `P1 军旗@(${p1Spot.r},${p1Spot.c}) P2 军旗@(${p2Spot.r},${p2Spot.c})；无旗拒→P1 准备→P2 拒→P2 准备→开战`;
    });

    await check('B2 权威 prepReady：无军旗被拒（bothReady/phase 不变），双方各放军旗后准备完成并开战', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        const g = m.game;
        // 同时准备模式（在线“准备完成”按钮走 prepReady）
        g.simultaneousPreparation = true;
        const rej1 = await m.applyIntent(1, { type: 'prepReady' });
        assert(rej1.ok === false && rej1.code === 'banner_required', 'P1 无军旗 prepReady 应 banner_required：' + q(rej1));
        assert(!g.player1PreparationComplete && g.isPreparationPhase, '被拒后 p1 不得标记已准备');
        const rej1b = await m.applyIntent(1, { type: 'prepSkip' });
        assert(rej1b.ok === false && rej1b.code === 'banner_required', '同时模式下 prepSkip 也走军旗校验：' + q(rej1b));
        await placeBanner(m, 1);
        const a1 = await m.applyIntent(1, { type: 'prepReady' });
        assert(a1.ok === true && g.player1PreparationComplete === true && !g.player2PreparationComplete, 'P1 有军旗单方准备应接受且不开战：' + q(a1));
        const rej2 = await m.applyIntent(2, { type: 'prepReady' });
        assert(rej2.ok === false && rej2.code === 'banner_required', 'P2 无军旗 prepReady 应被拒：' + q(rej2));
        assert(g.isPreparationPhase === true && g.player1PreparationComplete === true, 'P2 被拒后不得改变已准备/阶段');
        await placeBanner(m, 2);
        const a2 = await m.applyIntent(2, { type: 'prepReady' });
        assert(a2.ok === true && a2.accepted && a2.accepted.bothReady === true, 'P2 放军旗后双方准备应完成并开战：' + q(a2));
        assert(g.isPreparationPhase === false && g.playerManager.currentPlayerId === 1, '双方准备后应进入 P1 战斗回合');
        return 'prepReady 无旗拒→P1 准备→P2 拒→P2 准备→开战';
    });

    await check('B3 权威 prepPlace：单位姓名来自名字表（不是 Unit-<时间戳> 编号）', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        const g = m.game;
        const r = await m.applyIntent(2, { type: 'prepPlace', unitType: 'sword_warrior', row: 14, col: 40, direction: 'right' });
        assert(r.ok === true, 'prepPlace 失败：' + q(r));
        const units = g.unitRegistry.getByPlayer(2);
        assert(units.length === 1, '应放置 1 个单位：' + units.length);
        const name = units[0].name;
        assert(typeof name === 'string' && name.length > 1 && !/^Unit-\d+$/.test(name), '姓名仍为编号：' + q(name));
        assert(/\s/.test(name), '姓名应包含名+姓：' + q(name));
        return q(name);
    });

    console.log('\n' + '-'.repeat(60));
    console.log(`军旗/命名回归结果: ${results.length - failed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
