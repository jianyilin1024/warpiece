#!/usr/bin/env node
/**
 * bugfix_attack_resource_sync_test.js — 0 伤命中（护甲吸收/打盾/回合外首次免疫）资源与状态同步回归
 *
 * 本轮修复：
 *  1) ArmorDestroyerManager.executeAttack：0 伤命中（回合外首次免疫骑士等）不记录 usedThisTurn、
 *     返回 false → 同回合可再次攻击；修复为命中即锁已攻击 + recordUnitAttack，并返回已执行。
 *  2) StrongmanManager：
 *     - 攻击命中后调用不存在的 game.checkShieldProtection → 权威重放直接 engine_error；
 *       统一走 battleManager.checkShieldProtection / checkShieldProtectionAtPosition。
 *     - 无头/权威环境下 mouseHandler 为空时 showDamageNumber 崩溃 → 加空值保护。
 *     - usedThisTurn 仅在 totalDamage>0 时记录 → 打盾 0 本体伤后可再次攻击；修复为命中即锁。
 *  3) SwordWarriorManager.executeAttack：0 伤命中不 recordGroupAttack/recordDamageToTarget、
 *     返回 false → 同回合可重复攻击同一目标；修复为命中即记录目标+组已攻击并返回已执行。
 *  4) SpearmanManager.executeAttack：0 伤命中不 recordAttack → 修复为命中即锁。
 *  5) OnlineSyncManager.broadcast('attack')：回合外防守方迎击（攻击者非当前行动方）本地广播
 *     不得另发 attack intent（由触发它的 move/行动意图在权威端重放，否则 server _doAttack 以当前
 *     行动方找攻击者 → no_piece 拒绝并回滚）。当前行动方自己的攻击（含 0 伤/空射）照常上传 1 条。
 *
 * 用法：node tests/bugfix_attack_resource_sync_test.js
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
const sleep = ms => new Promise(r => setTimeout(r, ms));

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
const gridAt = (m, row, col) => m.game.grid[row] && m.game.grid[row][col];
const attackEvents = res => ((res && res.events) || []).filter(e => e && e.op === 'attack');
const shieldHp = sb => sb && sb.shield ? (sb.shield.health !== undefined ? sb.shield.health : sb.shield) : 0;
async function toP2(m) {
    const et = await m.applyIntent(1, { type: 'endTurn' });
    assert(et.ok, 'P1 endTurn 失败: ' + q(et).slice(0, 160));
    assert(m.currentPlayerId === 2, '应轮到 P2');
}

(async () => {
    console.log('\n0 伤命中资源/状态与 attack intent 同步（turn96 回归）');
    console.log('='.repeat(78));

    /* ── A. armor_destroyer 打回合外首次免疫骑士（0 伤）→ 必须锁已攻击，二击被拒 ── */
    await check('A armor_destroyer 0 伤打免疫骑士：accepted + 1 条 attack 事件 + usedThisTurn，二次攻击被拒、骑士不掉血', async () => {
        const m = await setupDeployment([[1, 14, 24, 'knight', 'right'], [2, 14, 25, 'armor_destroyer', 'up']]);
        try {
            await toP2(m);
            const g = m.game, knight = gridAt(m, 14, 24), ad = gridAt(m, 14, 25);
            const hp0 = knight.health;
            assert(g.knightManager.hasFirstAttackImmunity(knight.id), '前置：骑士应处于回合外首次免疫');
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok, `首击应被权威接受: ${r1.code} ${r1.error || ''}`);
            assert(knight.health === hp0, `免疫应 0 伤: ${hp0}→${knight.health}`);
            assert(attackEvents(r1).length === 1, `首击应发 1 条 attack 事件，实际 ${attackEvents(r1).length}`);
            assert(g.armorDestroyerManager.usedThisTurn.has(ad.id), '0 伤命中后应锁 usedThisTurn');
            assert(g.playerManager.hasUnitAttacked(ad.id), '0 伤命中后应同步 attackedUnits');
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(!r2.ok && r2.code === 'illegal_attack', '同回合第二次攻击应被拒: ' + q({ ok: r2.ok, code: r2.code }));
            assert(attackEvents(r2).length === 0, '第二次被拒不应产生 attack 事件');
            assert(knight.health === hp0, `第二次被拒后骑士血量应保持: ${knight.health}`);
            return `免疫 0 伤 accepted、1 条 attack 事件、used+attacked 置位；二击被拒；骑士 HP ${hp0} 不变`;
        } finally { m.dispose(); }
    });

    /* ── B. strongman 打立盾盾兵 0 本体伤 → 不崩溃、命中即锁、二击被拒 ── */
    await check('B strongman 打盾 0 本体伤：accepted + 1 条 attack 事件 + used，二次攻击被拒、盾只掉一次、本体不掉血', async () => {
        // 壮汉1 (14,25) 朝左，壮汉2 (15,26) 与其斜向相邻；攻击格 = (14,23)
        const m = await setupDeployment([
            [1, 14, 23, 'shield_bearer', 'right'],
            [2, 14, 25, 'strongman', 'left'], [2, 15, 26, 'strongman', 'right']
        ]);
        try {
            const g = m.game, sb = gridAt(m, 14, 23), sm = gridAt(m, 14, 25);
            const tog = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 23 }, mode: 'erected' });
            assert(tog.ok, '前置立盾失败: ' + q(tog).slice(0, 160));
            await toP2(m);
            const sh0 = shieldHp(sb), body0 = sb.health;
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 23 } });
            assert(r1.ok, `壮汉打盾应被权威接受（修复前 engine_error: game.checkShieldProtection）: ${r1.code} ${r1.error || ''}`);
            const evs = attackEvents(r1);
            assert(evs.length === 1, `首击应发 1 条 attack 事件，实际 ${evs.length}`);
            assert(sb.health === body0, `盾吸收应 0 本体伤: ${body0}→${sb.health}`);
            const sh1 = shieldHp(sb);
            assert(sh1 < sh0, `盾应掉血: ${sh0}→${sh1}`);
            assert(g.strongmanManager.usedThisTurn.has(sm.id), '0 本体伤命中后应锁 usedThisTurn');
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 23 } });
            assert(!r2.ok && r2.code === 'illegal_attack', '同回合第二次攻击应被拒: ' + q({ ok: r2.ok, code: r2.code }));
            assert(attackEvents(r2).length === 0, '第二次被拒不应产生 attack 事件');
            assert(shieldHp(sb) === sh1 && sb.health === body0, `第二次被拒后盾/本体不应变化: shield=${shieldHp(sb)} body=${sb.health}`);
            return `打盾 0 本体伤 accepted、1 条 attack 事件、盾 ${sh0}→${sh1}、used 置位；二击被拒且盾不再掉`;
        } finally { m.dispose(); }
    });

    /* ── C. sword_warrior 传统阵打立盾盾兵 0 本体伤 → 记录目标已攻击+组已攻击，二击被拒 ── */
    await check('C sword_warrior 0 伤打盾：组攻击计数增加、目标已攻击记录置位，二次攻击被拒、盾只掉一次', async () => {
        // P1 先手：剑兵 (14,23) & (15,24) 斜向阵；攻击格含 (14,25)（P2 盾兵，朝左挡住来自左方的攻击）
        const m = await setupDeployment([
            [1, 14, 23, 'sword_warrior', 'right'], [1, 15, 24, 'sword_warrior', 'right'],
            [2, 14, 25, 'shield_bearer', 'left']
        ]);
        try {
            const g = m.game, sb = gridAt(m, 14, 25);
            const sw = g.swordWarriorManager;
            sb.shieldMode = 'erected';
            if (!sb.shield) sb.shield = { health: 16, armor: 6 };
            if (typeof sb.shield === 'object') { sb.shield.health = 16; sb.shield.armor = 6; }
            const groups = sw.findSwordWarriorFormationGroups(1);
            assert(groups.length === 1, '应恰好识别 1 个剑兵传统阵，实际 ' + groups.length);
            const group = groups[0];
            assert(sw.getAttackPositions(group).some(p => p.row === 14 && p.col === 25), '目标格应在剑阵攻击格内');
            // 隔离本回合初可能已发生的自动攻击记录，令本阵从 0 次开始（阵型对象 + 管理器双门禁一起重置）
            sw.groupAttacksThisTurn.clear();
            sw.groupDamageDealt.clear();
            sw.groupsAttackedInOwnTurn.delete('p1');
            for (const f of (g.formationManager.getFormations ? g.formationManager.getFormations() : [])) {
                if (f && f.kind === 'sword_traditional' && Number(f.player) === 1 && typeof f.resetAttackUsed === 'function') f.resetAttackUsed();
            }
            const sh0 = shieldHp(sb), body0 = sb.health;
            const r1 = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 23 }, target: { row: 14, col: 25 } });
            assert(r1.ok, `剑阵 0 伤打盾应被接受: ${r1.code} ${r1.error || ''}`);
            assert(attackEvents(r1).length === 1, `首击应发 1 条 attack 事件，实际 ${attackEvents(r1).length}`);
            assert(sb.health === body0, `盾吸收应 0 本体伤: ${body0}→${sb.health}`);
            const sh1 = shieldHp(sb);
            assert(sh1 < sh0, `盾应掉血: ${sh0}→${sh1}`);
            assert((sw.groupAttacksThisTurn.get(group.id) || 0) >= 1, '0 伤命中后应记录组已攻击');
            assert(sw.hasDamagedTarget(group.id, 14, 25), '0 伤命中后应记录该目标已攻击（防止同阵重复打同目标）');
            const r2 = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 23 }, target: { row: 14, col: 25 } });
            assert(!r2.ok && r2.code === 'illegal_attack', '同回合第二次攻击同目标应被拒: ' + q({ ok: r2.ok, code: r2.code }));
            assert(attackEvents(r2).length === 0, '第二次被拒不应产生 attack 事件');
            assert(shieldHp(sb) === sh1 && sb.health === body0, `第二次被拒后盾/本体不应变化: shield=${shieldHp(sb)} body=${sb.health}`);
            return `剑阵打盾 0 本体伤 accepted、1 条 attack 事件、组攻击+目标记录置位、盾 ${sh0}→${sh1}；二击被拒`;
        } finally { m.dispose(); }
    });

    /* ── D. OnlineSyncManager：回合外防守方迎击不发 attack intent；当前行动方照常发 1 条 ── */
    await check('D 在线意图守卫：P2 剑士回合外迎击广播被抑制（0 条 attack intent）；P1 自己攻击仍发 1 条', async () => {
        // P1: 剑士 (10,23)&(11,24)（攻击格含 P2 民夫 (10,25)）+ P2 剑阵攻击格内的民夫 (15,24)
        // P2: 剑士 (14,25)&(15,26)（攻击格含 (15,24)）+ 民夫 (10,25)
        const m = await setupDeployment([
            [1, 10, 23, 'sword_warrior', 'right'], [1, 11, 24, 'sword_warrior', 'right'], [1, 15, 24, 'civilian', 'right'],
            [2, 14, 25, 'sword_warrior', 'left'], [2, 15, 26, 'sword_warrior', 'left'], [2, 10, 25, 'civilian', 'left']
        ]);
        try {
            const g = m.game;
            const sent = [];
            g.isServerMode = false;
            g.isOnlineMode = true;
            g.authorityMode = true;
            g.onlineSync = new OnlineSyncManager(g);
            g.onlineBattle = { connected: true, sendIntent(intent) { sent.push(intent); } };
            const sw = g.swordWarriorManager;
            const p2group = sw.findSwordWarriorFormationGroups(2)[0];
            assert(p2group, '应识别 P2 剑阵');
            // P1 是当前行动方；P2 剑士是回合外防守方
            g.playerManager.currentPlayerId = 1;
            sw.groupAttacksThisTurn.clear(); sw.groupDamageDealt.clear();
            sw.executeAttack(p2group, true);
            await sleep(20);
            assert(sent.length === 0, `回合外防守方迎击不应发 attack intent，实际 ${sent.length}: ${q(sent).slice(0, 240)}`);

            // 当前行动方 P1 自己的剑阵攻击：命中后应恰好发 1 条 attack intent（from 为 P1 剑士）
            const p1group = sw.findSwordWarriorFormationGroups(1)[0];
            assert(p1group, '应识别 P1 剑阵');
            sw.groupAttacksThisTurn.clear(); sw.groupDamageDealt.clear(); sw.groupsAttackedInOwnTurn.clear();
            for (const f of (g.formationManager.getFormations ? g.formationManager.getFormations() : [])) {
                if (f && typeof f.resetAttackUsed === 'function') f.resetAttackUsed();
            }
            const ok = sw.executeAttack(p1group, false);
            await sleep(20);
            assert(ok === true, 'P1 剑阵攻击应执行成功');
            const atkIntents = sent.filter(i => i && i.type === 'attack');
            assert(atkIntents.length === 1, `当前行动方攻击应恰好发 1 条 attack intent，实际 ${atkIntents.length}: ${q(sent).slice(0, 300)}`);
            assert(atkIntents[0].from.row === 10 && atkIntents[0].from.col === 23, 'attack intent 的 from 应为 P1 剑士所在格: ' + q(atkIntents[0]));
            return `P2 迎击 0 条 attack intent；P1 攻击 1 条 attack intent(from 10,23)；共发送 ${sent.length} 条`;
        } finally { m.dispose(); }
    });

    /* ── E. 权威移动重放：P1 移动到 P2 剑阵攻击格 → 回合外迎击由 move intent 重放生效 ── */
    await check('E 权威移动重放：P1 民夫进入 P2 剑阵攻击格 → move 重放触发迎击，民夫掉血/死亡，无需额外 attack intent', async () => {
        // P2 剑阵 (14,25)&(15,26) 攻击格含 (15,24)；P1 民夫 (15,23) 向右一步到 (15,24)
        const m = await setupDeployment([
            [1, 15, 23, 'civilian', 'right'],
            [2, 14, 25, 'sword_warrior', 'left'], [2, 15, 26, 'sword_warrior', 'left']
        ]);
        try {
            const g = m.game, mover = gridAt(m, 15, 23);
            mover.health = 30; mover.maxHealth = 30;
            const hp0 = mover.health;
            const r = await m.applyIntent(1, { type: 'move', from: { row: 15, col: 23 }, to: { row: 15, col: 24 } });
            assert(r.ok, `移动意图应被接受: ${r.code} ${r.error || ''}`);
            assert(mover.row === 15 && mover.col === 24, `民夫应移到 (15,24)，实际 (${mover.row},${mover.col})`);
            assert(mover.health < hp0, `移动到 P2 剑阵攻击格应被回合外迎击掉血: ${hp0}→${mover.health}`);
            const evs = attackEvents(r);
            assert(evs.length >= 1, `move 重放应产生迎击 attack 事件，实际 ${evs.length}`);
            return `move 重放触发 P2 剑阵迎击：hp ${hp0}→${mover.health}，events 中 attack ${evs.length} 条`;
        } finally { m.dispose(); }
    });

    /* ── F. spearman 手动 0 伤（回合外首次免疫骑士）→ 必须锁 attacksThisTurn ── */
    await check('F spearman 手动攻击 0 伤打免疫骑士：仍记录 attacksThisTurn，第二次攻击被拒、骑士不掉血', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        try {
            const g = m.game;
            if (g.fogOfWarManager) g.fogOfWarManager.fogEnabled = false;
            for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
            const mgr = g.spearmanManager;
            let center = null;
            for (const [r, c] of [[4, 4], [4, 6], [5, 5], [6, 4], [6, 6]]) {
                const p = g.placePiece(r, c, 1, 'spearman');
                assert(p, `placePiece spearman (${r},${c}) 失败`);
                if (r === 5 && c === 5) center = p;
            }
            g.formationManager.refreshRegistry();
            const knight = g.placePiece(2, 5, 2, 'knight');
            assert(knight, 'placePiece knight 失败');
            knight.health = knight.maxHealth = 99;
            g.knightManager.setFirstAttackImmunity(knight.id, true);
            mgr.attacksThisTurn.clear();
            mgr.groupAttacksThisTurn.clear();
            const ok1 = mgr.executeAttack(center);
            assert(ok1 === true, '0 伤命中应视为已执行攻击并返回 true，实际 ' + ok1);
            assert(knight.health === 99, `免疫应 0 伤: 99→${knight.health}`);
            assert(mgr.attacksThisTurn.has(center.id), '0 伤命中后应记录 attacksThisTurn');
            const ok2 = mgr.executeAttack(center);
            assert(ok2 === false, '同回合第二次手动攻击应被拒，实际 ' + ok2);
            assert(knight.health === 99, `第二次被拒后骑士血量应保持: ${knight.health}`);
            return 'spearman 0 伤命中 accepted(返回 true)、attacksThisTurn 置位、二击返回 false；骑士 HP 99 不变';
        } finally { m.dispose(); }
    });

    await Promise.all(pending);
    console.log(`\n结果：${passed} 通过，${failed} 失败`);
    process.exitCode = failed ? 1 : 0;
})();
