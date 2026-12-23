#!/usr/bin/env node
/**
 * bugfix_cavalry_attack_once_test.js — 公共 BUG 9g74：轻骑兵每回合最多攻击一次
 *
 * 根因：CavalryManager.meleeAttack 只在 attackResults.totalDamage > 0 时 usedThisTurn.add + 扣 AP；
 * 近战打盾兵本体时伤害被盾吸收（actualDamage=0、totalDamage=0），打回合外免疫骑士也是 0 伤，
 * 于是 usedThisTurn 不置位、AP 不扣，canToggleCavalryMode 又不检查已攻击 → 可切 archer 再攻击一次；
 * 0 伤命中还因旧 _broadcastUnitHit 门控不发 attack intent，服务端不重放第一击。
 *
 * 修复：
 *  - 只要近战/骑射/灵活瞄准/空射确实执行（含盾吸收 0 本体伤、回合外免疫 0 伤、命中挂状态），
 *    就锁 usedThisTurn + attackedUnits，并按规则扣 1 AP；返回 true（本次攻击已执行）。
 *  - 已攻击后 canToggleCavalryMode / attack / executeAimedAttackWithCallback 全部拒绝。
 *  - 命中（含 0 伤）必发 1 条 attack intent，服务端 _judge 接受并重放；第二次攻击/切换被拒且不回滚首击。
 *  - 跨回合 resetTurnUsage 清 usedThisTurn、switchPlayer 清 attackedUnits → 新回合恢复。
 *
 * 覆盖：
 *  C1 权威：melee 命中普通目标 → 已攻击/扣 AP；切换/再攻击被拒；首击伤害不被回退
 *  C2 权威（9g74 现场）：melee 打立盾盾兵本体 0 伤 → 盾掉血、1 条 attack 事件带盾字段、used+AP 置位；
 *     切 archer / 再攻击均被拒；盾血/AP/used 保持首击结果
 *  C3 权威：melee 打回合外免疫骑士 0 伤 → 仍锁已攻击、发 attack 事件、扣 AP；不能切/再攻击；HP 不变
 *  C4 权威：先切 archer 再攻击 → 已攻击；不能切回 melee、不能再攻击
 *  C5 权威：塔上灵活骑射命中/空射 → 锁已攻击/扣 AP；不能再射、不能切；melee 切 archer 后空射同理
 *  C6 权威：跨回合重置 → usedThisTurn/attackedUnits 清空，新回合可再次攻击/切换
 *  C7 客户端在线预测：melee 打盾 0 本体伤仍恰好发 1 条 attack intent（from/target 正确）、
 *     usedThisTurn + attackedUnits + AP 同步；切模式/二次攻击不再发 intent；首击盾血保留
 *
 * 用法：node tests/bugfix_cavalry_attack_once_test.js
 */
'use strict';
const { skipPrep } = require('./_prep_helpers');
const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');
const { sandbox } = H.boot();
const gv = expr => H.globalValue(sandbox, expr);
const OnlineSyncManager = gv('OnlineSyncManager');

let passed = 0, failed = 0;
const pending = [];
function check(name, fn) {
    const task = (async () => {
        try {
            const detail = await fn();
            passed++;
            console.log(`  OK    ${name}${detail ? ' — ' + detail : ''}`);
        } catch (e) {
            failed++;
            console.log(`  FAIL  ${name} — ${(e && e.message) ? e.message : e}`);
        }
    })();
    pending.push(task);
    return task;
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function setupDeployment(placements) {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
    for (const [pid, row, col, unitType, direction] of placements) {
        const r = await m.applyIntent(pid, { type: 'prepPlace', row, col, unitType, direction: direction || null });
        if (!r.ok) throw new Error(`prepPlace ${unitType} P${pid} (${row},${col}) 失败: ${r.code} ${r.error || ''}`);
    }
    const s1 = await skipPrep(m, 1);
    const s2 = await skipPrep(m, 2);
    assert(s1.ok && s2.ok, `prepSkip 失败: ${q({ s1, s2 }).slice(0, 300)}`);
    assert(!m.isPreparationPhase, '未进入战斗阶段');
    if (m.game.fogOfWarManager) m.game.fogOfWarManager.fogEnabled = false;
    return m;
}
function gridAt(m, row, col) { return m.game.grid[row] && m.game.grid[row][col]; }
function attackEvents(res) { return ((res && res.events) || []).filter(e => e && e.op === 'attack'); }
function shieldHp(sb) { return sb && sb.shield ? (sb.shield.health !== undefined ? sb.shield.health : sb.shield) : 0; }
async function toP2(m) {
    const et = await m.applyIntent(1, { type: 'endTurn' });
    assert(et.ok, 'P1 endTurn 失败: ' + q(et).slice(0, 160));
    assert(m.currentPlayerId === 2, '应轮到 P2');
}

(async () => {
    console.log('\n公共 BUG 9g74：轻骑兵每回合最多攻击一次（近战/骑射/灵活/空射）回归');
    console.log('='.repeat(78));

    /* ── C1 近战命中普通目标 ── */
    await check('C1 权威：melee 命中普通目标 → used+AP；切模式/第二次攻击被拒且首击不回退', async () => {
        const m = await setupDeployment([[1, 14, 24, 'civilian', 'right'], [2, 14, 25, 'cavalry', 'left']]);
        try {
            await toP2(m);
            const g = m.game, cav = gridAt(m, 14, 25), target = gridAt(m, 14, 24);
            target.health = 100; target.maxHealth = 100; target.armor = null;
            const hp0 = target.health, ap0 = g.playerManager.getActionPoints(2);
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok, `melee 攻击被拒: ${r1.code} ${r1.error || ''}`);
            const hp1 = target.health;
            assert(hp1 < hp0, `首击应造成伤害: ${hp0}→${hp1}`);
            assert(g.cavalryManager.hasAttackedThisTurn(cav) && g.cavalryManager.usedThisTurn.has(cav.id),
                '近战命中后应置 usedThisTurn/已攻击');
            assert(g.playerManager.hasUnitAttacked(cav.id), '近战命中后 attackedUnits 应同步');
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, `首击应扣 1 AP: ${ap0}→${g.playerManager.getActionPoints(2)}`);
            assert(attackEvents(r1).length === 1, '首击应发 1 条 attack 事件: ' + attackEvents(r1).length);
            // 切模式被拒
            const tg = await m.applyIntent(2, { type: 'toggleCavalry', from: { row: 14, col: 25 }, mode: 'archer' });
            assert(!tg.ok && tg.code === 'cannot_toggle_cavalry', '已攻击后切骑射应被拒: ' + q({ ok: tg.ok, code: tg.code }));
            assert(cav.cavalryMode === 'melee', '被拒后形态不应改变: ' + cav.cavalryMode);
            // 第二次攻击被拒
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(!r2.ok, '同回合第二次攻击应被拒: ' + q({ ok: r2.ok, code: r2.code }));
            assert(r2.code === 'illegal_attack', '第二次攻击应为 illegal_attack: ' + r2.code);
            // 首击结果不回退
            assert(target.health === hp1, `第二次被拒后首击伤害不应回退: ${hp1}→${target.health}`);
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, `第二次被拒不应再扣 AP: ${g.playerManager.getActionPoints(2)}`);
            assert(g.cavalryManager.usedThisTurn.has(cav.id), 'usedThisTurn 应保持首击状态');
            assert(m.snapshot().save.runtime.managers.cavalry.usedThisTurn.includes(cav.id), '权威快照应持久化 usedThisTurn');
            return `首击 hp ${hp0}→${hp1}、AP ${ap0}→${ap0 - 1}；切骑射/二击均被拒；首击结果保持`;
        } finally { m.dispose(); }
    });

    /* ── C2 9g74 现场：近战打盾兵本体（盾吸收，0 本体伤） ── */
    await check('C2 权威（9g74 现场）：melee 打立盾盾兵本体 0 伤 → 盾掉血、锁已攻击/扣 AP、1 条带盾字段 attack 事件；不能切/再射', async () => {
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 25, 'cavalry', 'left']]);
        try {
            const g = m.game;
            const sb = gridAt(m, 14, 24), cav = gridAt(m, 14, 25);
            // P1 先立盾（朝右，挡来自右侧 (14,25) 的攻击），再结束回合
            const sh = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(sh.ok, '前置立盾失败: ' + q(sh).slice(0, 160));
            await toP2(m);
            const sh0 = shieldHp(sb), body0 = sb.health, ap0 = g.playerManager.getActionPoints(2);
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok, `melee 打盾被拒: ${r1.code} ${r1.error || ''}`);
            const sh1 = shieldHp(sb);
            assert(sh1 < sh0, `盾应掉血: ${sh0}→${sh1}`);
            assert(sb.health === body0, `本体应 0 伤: ${body0}→${sb.health}`);
            const evs = attackEvents(r1);
            assert(evs.length === 1, `打盾首击应发 1 条 attack 事件，实际 ${evs.length}`);
            const d = evs[0].data || {};
            assert(d.attackerId === cav.id && d.targetRow === 14 && d.targetCol === 24, 'attack 事件缺攻击者/目标坐标: ' + q(d).slice(0, 240));
            assert(d.targetType === 'shield' && d.shieldBearerId === sb.id && d.shieldHealth === sh1,
                'attack 事件应带盾字段且盾血与实际一致: ' + q(d).slice(0, 300));
            assert(g.cavalryManager.usedThisTurn.has(cav.id) && g.cavalryManager.hasAttackedThisTurn(cav),
                '0 本体伤打盾也必须置已攻击');
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, `打盾首击应扣 1 AP: ${ap0}→${g.playerManager.getActionPoints(2)}`);
            // 切 archer 被拒（旧 bug 此处会成功）
            const tg = await m.applyIntent(2, { type: 'toggleCavalry', from: { row: 14, col: 25 }, mode: 'archer' });
            assert(!tg.ok && tg.code === 'cannot_toggle_cavalry', '已攻击后切 archer 应被拒: ' + q({ ok: tg.ok, code: tg.code }));
            assert(cav.cavalryMode === 'melee' && cav.cavalryPower !== 6, '被拒后仍应保持 melee 形态/攻击力');
            // 直接以 archer 形态攻击意图（模拟旧客户端/绕过切换）也不能成功
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(!r2.ok && r2.code === 'illegal_attack', '第二次攻击应 illegal_attack: ' + q({ ok: r2.ok, code: r2.code }));
            assert(attackEvents(r2).length === 0, '第二次被拒不应产生 attack 事件');
            assert(shieldHp(sb) === sh1 && sb.health === body0, `第二次被拒后盾/本体不应变化: shield=${shieldHp(sb)} body=${sb.health}`);
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, `第二次被拒不应再扣 AP: ${g.playerManager.getActionPoints(2)}`);
            assert(g.cavalryManager.usedThisTurn.has(cav.id), 'usedThisTurn 应保持首击状态');
            return `盾 ${sh0}→${sh1}、本体 ${body0} 不变；AP ${ap0}→${ap0 - 1}；切 archer/二击均被拒；首击盾血保持`;
        } finally { m.dispose(); }
    });

    /* ── C3 近战打回合外免疫骑士（0 伤） ── */
    await check('C3 权威：melee 打回合外免疫骑士 0 伤 → 仍锁已攻击、发 attack 事件、扣 AP；不能切/再攻击；骑士 HP 不变', async () => {
        const m = await setupDeployment([[1, 14, 24, 'knight', 'right'], [2, 14, 25, 'cavalry', 'left']]);
        try {
            await toP2(m);
            const g = m.game, knight = gridAt(m, 14, 24), cav = gridAt(m, 14, 25);
            const hp0 = knight.health, ap0 = g.playerManager.getActionPoints(2);
            assert(g.knightManager.hasFirstAttackImmunity(knight.id), '前置：P2 回合内 P1 骑士应回合外首次免疫=true');
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok, `melee 打免疫骑士被拒（旧实现无 intent → illegal_attack）: ${r1.code} ${r1.error || ''}`);
            assert(knight.health === hp0, `骑士应 0 伤: ${hp0}→${knight.health}`);
            const evs = attackEvents(r1);
            assert(evs.length === 1, `0 伤免疫命中应发 1 条 attack 事件，实际 ${evs.length}`);
            assert(evs[0].data && evs[0].data.attackerId === cav.id && evs[0].data.targetId === knight.id && evs[0].data.damage === 0,
                '免疫 attack 事件字段不对: ' + q(evs[0] && evs[0].data).slice(0, 240));
            assert(g.cavalryManager.usedThisTurn.has(cav.id) && g.playerManager.hasUnitAttacked(cav.id),
                '0 伤免疫命中仍应锁已攻击（usedThisTurn + attackedUnits）');
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, `0 伤免疫命中仍应扣 1 AP: ${ap0}→${g.playerManager.getActionPoints(2)}`);
            const tg = await m.applyIntent(2, { type: 'toggleCavalry', from: { row: 14, col: 25 }, mode: 'archer' });
            assert(!tg.ok && tg.code === 'cannot_toggle_cavalry', '打免疫骑士后切 archer 应被拒: ' + q({ ok: tg.ok, code: tg.code }));
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(!r2.ok && r2.code === 'illegal_attack', '第二次攻击应被拒: ' + q({ ok: r2.ok, code: r2.code }));
            assert(knight.health === hp0 && g.playerManager.getActionPoints(2) === ap0 - 1,
                `第二次被拒不应改变首击结果: hp=${knight.health} ap=${g.playerManager.getActionPoints(2)}`);
            return `免疫 0 伤仍 accepted、1 条 attack 事件、AP ${ap0}→${ap0 - 1}；切/二击被拒；HP ${hp0} 不变`;
        } finally { m.dispose(); }
    });

    /* ── C4 先切 archer 再攻击 ── */
    await check('C4 权威：切 archer → 骑射命中 → 不能切回 melee、不能再次攻击', async () => {
        const m = await setupDeployment([[1, 14, 24, 'civilian', 'right'], [2, 14, 25, 'cavalry', 'left']]);
        try {
            await toP2(m);
            const g = m.game, cav = gridAt(m, 14, 25), target = gridAt(m, 14, 24);
            const hp0 = target.health, ap0 = g.playerManager.getActionPoints(2);
            const tg = await m.applyIntent(2, { type: 'toggleCavalry', from: { row: 14, col: 25 }, mode: 'archer' });
            assert(tg.ok && cav.cavalryMode === 'archer' && cav.attackPower === 6, '切 archer 失败: ' + q(tg).slice(0, 200));
            const apAfterToggle = g.playerManager.getActionPoints(2);
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok, `骑射攻击被拒: ${r1.code} ${r1.error || ''}`);
            const hp1 = target.health;
            assert(hp1 < hp0, `骑射应命中: ${hp0}→${hp1}`);
            assert(g.cavalryManager.usedThisTurn.has(cav.id), '骑射命中后应锁 usedThisTurn');
            assert(g.playerManager.getActionPoints(2) === apAfterToggle - 1, '骑射应扣 1 AP');
            const back = await m.applyIntent(2, { type: 'toggleCavalry', from: { row: 14, col: 25 }, mode: 'melee' });
            assert(!back.ok && back.code === 'cannot_toggle_cavalry', '已骑射后切回 melee 应被拒: ' + q({ ok: back.ok, code: back.code }));
            assert(cav.cavalryMode === 'archer', '被拒后应保持 archer');
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(!r2.ok && r2.code === 'illegal_attack', '骑射后再次攻击应被拒: ' + q({ ok: r2.ok, code: r2.code }));
            assert(target.health === hp1 && g.playerManager.getActionPoints(2) === apAfterToggle - 1, '第二次被拒不应回退首击结果');
            assert(!g.playerManager.hasUnitAttacked(cav.id) || g.cavalryManager.usedThisTurn.has(cav.id), 'attacked 标记应同步');
            return `切骑射后 hp ${hp0}→${hp1}、AP ${apAfterToggle}→${apAfterToggle - 1}；切回/二击均被拒`;
        } finally { m.dispose(); }
    });

    /* ── C5 灵活射击：塔上瞄准命中 / 空射 ── */
    await check('C5 权威：塔上灵活骑射命中/空射均锁已攻击并扣 1 AP；不能再射、不能切模式', async () => {
        const m = await setupDeployment([[1, 14, 24, 'civilian', 'right'], [2, 14, 25, 'cavalry', 'left'], [2, 15, 25, 'cavalry', 'left']]);
        try {
            await toP2(m);
            const g = m.game, AM = g.aimedAttackManager;
            const hitCav = gridAt(m, 14, 25), emptyCav = gridAt(m, 15, 25), target = gridAt(m, 14, 24);
            target.health = 20; target.maxHealth = 20;
            for (const c of [hitCav, emptyCav]) {
                c.cavalryMode = 'archer'; c.attackPower = 6; c.armorPenetration = 0;
                g.statusManager.addStatus(c, 'flexible_shot', 12);
                assert(AM.isFlexibleAimed(c) === true, '塔上骑射应识别为灵活瞄准');
            }
            // ① 瞄准空目标格 → 射线命中 (14,24) 的敌人
            const ap0 = g.playerManager.getActionPoints(2);
            assert(AM.fireAtCell(hitCav, 14, 20) === true, '灵活骑射瞄准空目标格应允许发射');
            await sleep(160);
            assert(target.health === 14, `灵活骑射应命中 20→14，实际 ${target.health}`);
            assert(g.cavalryManager.usedThisTurn.has(hitCav.id), '灵活骑射命中应锁已攻击');
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, '灵活骑射应扣 1 AP');
            assert(AM.fireAtCell(hitCav, 14, 20) === false, '已行动灵活骑射不能再次发射');
            assert(g.cavalryManager.attack(hitCav) === false, '已行动灵活骑射 attack() 应返回 false');
            assert(g.cavalryManager.canToggleCavalryMode(hitCav) === false, '已行动灵活骑射不能切回 melee');
            assert(g.cavalryManager.toggleCavalryMode(hitCav, { skipVisual: true }) === false, 'toggleCavalryMode 应被拒');
            assert(g.cavalryManager.usedThisTurn.has(hitCav.id) && hitCav.cavalryMode === 'archer', '被拒后状态应保持');
            // ② 纯空射（朝无人的右侧）
            const ap1 = g.playerManager.getActionPoints(2);
            assert(AM.fireAtCell(emptyCav, 15, 40) === true, '灵活骑射空射应允许');
            await sleep(160);
            assert(g.cavalryManager.usedThisTurn.has(emptyCav.id), '空射也应锁已攻击');
            assert(g.playerManager.getActionPoints(2) === ap1 - 1, '空射应扣 1 AP');
            assert(AM.fireAtCell(emptyCav, 15, 40) === false, '空射后不能再次发射');
            assert(g.cavalryManager.canToggleCavalryMode(emptyCav) === false, '空射后不能切模式');
            assert(target.health === 14, '空射不应伤到右侧以外目标');
            return `瞄准命中 20→14、空射 AP-1；两者 used+扣 AP、二次射击/切模式均被拒`;
        } finally { m.dispose(); }
    });

    /* ── C6 跨回合重置 ── */
    await check('C6 权威：跨回合重置 → usedThisTurn/attackedUnits 清空，新回合可再次攻击与切换', async () => {
        const m = await setupDeployment([[1, 14, 24, 'civilian', 'right'], [2, 14, 25, 'cavalry', 'left']]);
        try {
            await toP2(m);
            const g = m.game, cav = gridAt(m, 14, 25), target = gridAt(m, 14, 24);
            target.health = 100; target.maxHealth = 100;
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok && target.health < 100, '首回合 melee 应命中');
            const hp1 = target.health;
            assert(g.cavalryManager.usedThisTurn.has(cav.id) && g.playerManager.hasUnitAttacked(cav.id), '首回合应已标记');
            // P2 → P1 → P2
            assert((await m.applyIntent(2, { type: 'endTurn' })).ok, 'P2 endTurn 失败');
            assert(m.currentPlayerId === 1, '应轮到 P1');
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 endTurn 失败');
            assert(m.currentPlayerId === 2, '应再次轮到 P2');
            assert(!g.cavalryManager.usedThisTurn.has(cav.id), '跨回合后 usedThisTurn 应清空');
            assert(!g.cavalryManager.hasAttackedThisTurn(cav), '跨回合后 hasAttackedThisTurn 应为 false');
            assert(!g.playerManager.hasUnitAttacked(cav.id), '跨回合后 attackedUnits 应清空');
            assert(g.cavalryManager.canToggleCavalryMode(cav) === true, '新回合应允许切换');
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r2.ok, `新回合 melee 应被接受: ${r2.code} ${r2.error || ''}`);
            assert(target.health < hp1, `新回合应再次造成伤害: ${hp1}→${target.health}`);
            assert(g.cavalryManager.usedThisTurn.has(cav.id), '新回合攻击后应重新锁已攻击');
            return `回合切换后 used/attacked 清空；hp 100→${hp1}→${target.health}；新回合可再次攻击`;
        } finally { m.dispose(); }
    });

    /* ── C7 客户端在线预测：打盾 0 本体伤仍发 1 条 attack intent ── */
    await check('C7 客户端在线预测：melee 打盾 0 本体伤恰好 1 条 attack intent（含 from/target）、used+attacked+AP 同步；被拒入口不再发 intent', async () => {
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 25, 'cavalry', 'left']]);
        try {
            const g = m.game;
            const sb = gridAt(m, 14, 24), cav = gridAt(m, 14, 25);
            assert((await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' })).ok, '前置立盾失败');
            await toP2(m);
            // 把权威对局实例临时当作“在线权威客户端”（保留同一套真实管理器/棋盘），挂上意图通道
            const sent = [];
            g.isServerMode = false;
            g.isOnlineMode = true;
            g.authorityMode = true;
            g.onlinePlayerId = 2;
            g.onlineSync = new OnlineSyncManager(g);
            g.onlineBattle = { connected: true, sendIntent(intent) { sent.push(intent); } };
            const sh0 = shieldHp(sb), ap0 = g.playerManager.getActionPoints(2);
            const ok = g.cavalryManager.attack(cav);
            assert(ok === true, '打盾的 melee 攻击应视为已执行（返回 true），旧实现因 totalDamage=0 返回 false');
            const sh1 = shieldHp(sb);
            assert(sh1 < sh0 && sb.health === 16, `客户端预测：盾 ${sh0}→${sh1}、本体 16 不变`);
            assert(sent.length === 1, `打盾 0 本体伤应恰好发 1 条 attack intent，实际 ${sent.length}: ${q(sent).slice(0, 240)}`);
            const it = sent[0];
            assert(it.type === 'attack' && it.from.row === 14 && it.from.col === 25 && it.target.row === 14 && it.target.col === 24,
                'attack intent from/target 不对: ' + q(it));
            assert(g.cavalryManager.usedThisTurn.has(cav.id) && g.playerManager.hasUnitAttacked(cav.id),
                '客户端预测后 usedThisTurn/attackedUnits 应置位');
            assert(g.playerManager.getActionPoints(2) === ap0 - 1, `客户端预测后应扣 1 AP: ${ap0}→${g.playerManager.getActionPoints(2)}`);
            // 已攻击：切模式被拒且不发 toggleCavalry；再次攻击被拒且不再发 intent
            assert(g.cavalryManager.toggleCavalryMode(cav, { skipVisual: true, skipSync: true }) === false, '客户端已攻击后切模式应被拒');
            const ok2 = g.cavalryManager.attack(cav);
            assert(ok2 === false, '客户端已攻击后再次 attack 应返回 false');
            assert(sent.length === 1, `被拒的切换/二击不应再发 intent，实际 ${sent.length}: ${q(sent).slice(0, 300)}`);
            assert(shieldHp(sb) === sh1 && g.playerManager.getActionPoints(2) === ap0 - 1 && cav.cavalryMode === 'melee',
                '被拒后预测状态应保持首击结果');
            return `客户端打盾 0 本体伤：1 条 attack intent(from 14,25→14,24)、盾 ${sh0}→${sh1}、AP-1、used+attacked；切换/二击拒绝且不发 intent`;
        } finally { m.dispose(); }
    });

    await Promise.all(pending);
    console.log(`\n结果：${passed} 通过，${failed} 失败`);
    process.exitCode = failed ? 1 : 0;
})();
