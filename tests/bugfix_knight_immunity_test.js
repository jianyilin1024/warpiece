#!/usr/bin/env node
/**
 * bugfix_knight_immunity_test.js — 2026-12-23 晚 BUG kc0d（用户澄清版）
 * 规则：骑士在回合外（对方回合）**只免疫第一次受击**；第二次及之后正常受伤。
 * 实测 BUG：两个不同单位在回合外攻击同一个骑士，两次都被免疫。
 * 根因：首次免疫命中是 0 伤害，旧 `_broadcastUnitHit` 的 `actualDamage>0||fireVal` 门控不发 attack intent；
 *      服务端从未消耗 firstAttackImmunity；随后周期快照把客户端已消耗的标记重置回 true → 第二个单位又免疫。
 * 修复：首次免疫命中必须发 1 条 attack intent 并被权威接受（消耗服务端标记）；`_broadcastUnitHit` 命中即广播；
 *      `_judge` 以事件/命中效果接受 0 伤免疫命中；turn 切换时当前方骑士标记 false、对方 true。
 * 用法：node tests/bugfix_knight_immunity_test.js
 */
'use strict';
const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');

const results = [];
let failed = 0;
async function check(name, fn) {
    try { const d = await fn(); results.push({ name, ok: true }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; results.push({ name, ok: false, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

function setup() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
    const g = m.game;
    g.isPreparationPhase = false; g.simultaneousPreparation = false;
    g.playerManager.currentPlayerId = 2; g.playerManager.players[2].actionPoints = 8;
    const knight = g.placePiece(9, 23, 1, 'knight');
    const a1 = g.placePiece(10, 23, 2, 'axe_warrior');
    const a2 = g.placePiece(10, 24, 2, 'axe_warrior');
    a1.direction = 'up'; a2.direction = 'up-left';
    a1.attackPower = 12; a2.attackPower = 12;
    g.knightManager.setFirstAttackImmunity(knight.id, true);
    return { m, g, knight, a1, a2 };
}
async function attack(m, from, target) {
    return m.applyIntent(2, { type: 'attack', from, target });
}

(async () => {
    console.log('\n骑士回合外首次免疫 / 两个不同单位攻击同一骑士（kc0d 澄清）');
    console.log('='.repeat(64));

    await check('K1 权威 kc0d 现场：两个不同单位先后攻击同一骑士 → 第 1 次免疫被接受并消耗，第 2 次正常受伤', async () => {
        const { m, g, knight, a1, a2 } = setup();
        const r1 = await attack(m, { row: 10, col: 23 }, { row: 9, col: 23 });
        assert(r1.ok === true, '第 1 次（免疫）攻击应被权威接受：' + q({ ok: r1.ok, code: r1.code, error: r1.error }));
        assert(knight.health === 16 && knight.armor.durability === 18, '第 1 次应 0 伤/不扣甲：' + q({ hp: knight.health, armor: knight.armor }));
        assert(g.knightManager.hasFirstAttackImmunity(knight.id) === false, '第 1 次后服务端免疫标记应已消耗为 false');
        const ev1 = (r1.events || []).filter(e => e.op === 'attack');
        assert(ev1.length === 1 && ev1[0].data.targetId === knight.id && ev1[0].data.damage === 0, '第 1 次应产出 1 条 0 伤 attack 事件：' + q(ev1));
        // 周期/回合快照必须带已消耗的 false（否则客户端会被重置回 true → 第二次又免疫）
        const snap = m.snapshotFor(2, { reason: 'sync' });
        const imm = ((snap.save.runtime || {}).managers || {}).knight || {};
        const entry = (imm.firstAttackImmunity || []).find(e => e[0] === knight.id);
        assert(entry && entry[1] === false, '首次免疫后的权威快照应带 firstAttackImmunity=false：' + q(entry));
        // 第二个不同单位攻击同一骑士 → 应正常受伤
        const r2 = await attack(m, { row: 10, col: 24 }, { row: 9, col: 23 });
        assert(r2.ok === true, '第 2 次攻击应被接受：' + q({ ok: r2.ok, code: r2.code, error: r2.error }));
        assert(knight.health < 16, '第 2 次不应再免疫，骑士应掉血：hp=' + knight.health);
        assert(knight.armor.durability < 18, '第 2 次应扣护甲耐久：' + q(knight.armor));
        const ev2 = (r2.events || []).filter(e => e.op === 'attack');
        assert(ev2.length === 1 && ev2[0].data.damage > 0, '第 2 次应产出伤害事件：' + q(ev2));
        return `第1击 accepted/0伤/免疫标记 false/快照 false；第2击 accepted HP16→${knight.health}、甲18→${knight.armor.durability}`;
    });

    await check('K2 零伤命中广播门控：_broadcastUnitHit(actualDamage=0, fireVal=0) 也必须发 1 条 attack intent', async () => {
        const { sandbox } = H.boot();
        const AttackManager = H.globalValue(sandbox, 'AttackManager');
        const sent = [];
        const am = Object.create(AttackManager.prototype);
        am.game = { isOnlineMode: true, onlineSync: { _receiving: false, broadcast(op, data) { sent.push({ op, data }); } }, aimedAttackManager: null, knightManager: null };
        const knight = { id: 'k1', type: 'knight', player: 1, row: 9, col: 23, health: 16, armor: { value: 6, durability: 18 } };
        const attacker = { id: 'a1', type: 'axe_warrior', player: 2, row: 10, col: 23, health: 12, attackPower: 12 };
        const ok1 = am._broadcastUnitHit(knight, attacker, 0, 0);
        assert(ok1 === true, '0 伤免疫命中应广播（旧门控 actualDamage>0||fireVal 会返回 false）');
        assert(sent.length === 1 && sent[0].op === 'attack' && sent[0].data.targetId === 'k1' && sent[0].data.damage === 0, '应发 1 条 0 伤 attack：' + q(sent));
        am._broadcastUnitHit(knight, attacker, 8, 0);
        assert(sent.length === 2 && sent[1].data.damage === 8, '普通伤害命中应照常广播：' + q(sent));
        return '0伤：广播 1 条 attack(damage=0)；8伤：广播 1 条 attack(damage=8)';
    });

    await check('K3 回合切换：当前行动方骑士免疫标记=false（自己回合不免疫），对方骑士=true（回合外首次免疫）', async () => {
        const { g, knight } = setup();
        // 放一个 P2 骑士
        const k2 = g.placePiece(15, 40, 2, 'knight');
        g.playerManager.currentPlayerId = 1;
        g.turnManager.resetAllManagersTurnUsage(2, 1);
        assert(g.knightManager.hasFirstAttackImmunity(knight.id) === false, 'P1 当前回合，P1 骑士标记应为 false（自己回合不免疫）');
        assert(g.knightManager.hasFirstAttackImmunity(k2.id) === true, 'P1 当前回合，P2 骑士标记应为 true（回合外首次免疫）');
        g.playerManager.currentPlayerId = 2;
        g.turnManager.resetAllManagersTurnUsage(1, 2);
        assert(g.knightManager.hasFirstAttackImmunity(knight.id) === true, 'P2 当前回合，P1 骑士标记应为 true');
        assert(g.knightManager.hasFirstAttackImmunity(k2.id) === false, 'P2 当前回合，P2 骑士标记应为 false');
        return 'P1 回合：P1骑 false/P2骑 true；P2 回合：P1骑 true/P2骑 false';
    });

    await check('K4 火攻首次免疫：仍挂灼烧并扣火焰点数；第二次攻击正常受伤', async () => {
        const { m, g, knight, a1, a2 } = setup();
        // 给 a1 火攻状态；a2 普通
        g.statusManager.addStatus(a1, 'fire_attack', 2);
        const r1 = await attack(m, { row: 10, col: 23 }, { row: 9, col: 23 });
        assert(r1.ok === true, '火攻首次免疫应被接受：' + q({ ok: r1.ok, code: r1.code }));
        assert(knight.health === 16, '首次免疫 0 伤');
        assert(g.statusManager.hasStatus(knight, 'burning'), '免疫命中仍应挂灼烧');
        assert(g.statusManager.getStatusValue(a1, 'fire_attack') === 1, '火攻点数应 2→1');
        const r2 = await attack(m, { row: 10, col: 24 }, { row: 9, col: 23 });
        assert(r2.ok === true && knight.health < 16, '第二次应正常受伤：' + q({ ok: r2.ok, hp: knight.health }));
        return `首次免疫仍挂 burning、火攻点 2→1；第二击 HP16→${knight.health}`;
    });

    await check('K5 跨回合重置：上一回合首次免疫被消耗后，下一对方回合重新获得一次免疫', async () => {
        const { m, g, knight, a1, a2 } = setup();
        const r1 = await attack(m, { row: 10, col: 23 }, { row: 9, col: 23 });
        assert(r1.ok && knight.health === 16 && g.knightManager.hasFirstAttackImmunity(knight.id) === false, '首击免疫并消耗');
        // P2 结束 → P1 回合 → P1 结束 → 回到 P2（对方回合重新给 P1 骑士 true）
        let e = await m.applyIntent(2, { type: 'endTurn' }); assert(e.ok, 'P2 endTurn: ' + q(e));
        e = await m.applyIntent(1, { type: 'endTurn' }); assert(e.ok, 'P1 endTurn: ' + q(e));
        assert(g.playerManager.currentPlayerId === 2, '应回到 P2');
        assert(g.knightManager.hasFirstAttackImmunity(knight.id) === true, '新对方回合应重新获得首次免疫 true');
        const r2 = await attack(m, { row: 10, col: 23 }, { row: 9, col: 23 });
        assert(r2.ok && knight.health === 16, '新回合首次攻击应再次免疫 0 伤：' + q({ ok: r2.ok, hp: knight.health }));
        const r3 = await attack(m, { row: 10, col: 24 }, { row: 9, col: 23 });
        assert(r3.ok && knight.health < 16, '同回合第二击应受伤：' + q({ ok: r3.ok, hp: knight.health }));
        return `跨回合重置后首击免疫 0 伤、第二击 HP16→${knight.health}`;
    });

    await check('K6 快照/续玩：首次免疫消耗后的快照恢复仍为 false，第二击正常受伤；旧字段可序列化', async () => {
        const { m, g, knight } = setup();
        const r1 = await attack(m, { row: 10, col: 23 }, { row: 9, col: 23 });
        assert(r1.ok && knight.health === 16, '首击免疫');
        const snap = m.snapshotFor(2, { reason: 'sync' });
        const m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        // 用完整 save 恢复（snapshotFor 的 save 是裁剪版；这里直接构造完整 save 测试 runtime 恢复）
        const full = m.snapshot();
        m2.restoreState(full);
        const g2 = m2.game;
        const k2 = g2.unitRegistry.getById(knight.id);
        assert(k2 && g2.knightManager.hasFirstAttackImmunity(k2.id) === false, '续玩恢复后免疫标记应保持 false');
        assert(g2.playerManager.currentPlayerId === 2, '续玩后仍 P2 回合');
        const r2 = await m2.applyIntent(2, { type: 'attack', from: { row: 10, col: 24 }, target: { row: 9, col: 23 } });
        assert(r2.ok && k2.health < 16, '续玩后第二击应正常受伤：' + q({ ok: r2.ok, hp: k2.health }));
        return `续玩后 firstAttackImmunity=false，第二击 HP16→${k2.health}`;
    });

    console.log('\n' + '-'.repeat(64));
    console.log(`骑士回合外首次免疫回归结果: ${results.length - failed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
