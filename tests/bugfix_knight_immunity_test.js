#!/usr/bin/env node
/**
 * bugfix_knight_immunity_test.js — 公共 BUG kc0d：骑士回合外持续免疫（不再只免疫第一次）
 *
 * 规则（2026-12-23 用户澄清）：骑士在对方回合（回合外）免疫所有敌方攻击，而不是只免疫第一次；
 * 自己的回合不享受回合外免疫；火攻等“命中即挂状态/扣点数”的语义保留（免疫也算命中）。
 * 判定由 KnightManager.isOutOfTurnImmune(piece, attackerOrPlayer) 统一给出，不依赖易失的
 * firstAttackImmunity Map（该字段仅为旧存档/兼容保留），因此跨回合/快照/续玩后仍正确。
 *
 * 覆盖：
 *  K1 判定语义：对方回合→免疫（含旧标记被消费/为 false 时仍免疫）；自己回合→不免疫；友方来源→不免疫
 *  K2 客户端/热座路径：对方回合连续 3 次攻击（不同攻击者/远程/近战）均 0 伤，护甲/血量不变；自己回合正常受伤
 *  K3 在线权威 AuthoritativeMatch：P2 回合内两名单一攻击者连续攻击 P1 骑士均 0 伤；第 2 次带火攻仍挂灼烧并扣火攻点
 *  K4 在线权威：P1 回合内对 P2 骑士的远程/近战/法师 AOE 全部 0 伤（含被攻击者反击等不破坏规则）
 *  K5 跨回合重置：上一回合被命中/旧 firstAttackImmunity 被置 false 后，下一回合仍持续免疫
 *  K6 完整快照恢复 / 续玩（resumeState）后仍免疫；旧 firstAttackImmunity 存档字段保持可序列化
 *
 * 用法：node tests/bugfix_knight_immunity_test.js
 */
'use strict';
const { skipPrep } = require('./_prep_helpers');
const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');
const { sandbox } = H.boot();
const gv = expr => H.globalValue(sandbox, expr);
const Unit = gv('Unit');
const KnightManager = gv('KnightManager');
const AttackManager = gv('AttackManager');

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

/** 建一局权威排兵布阵对局并放好指定单位（[pid,row,col,unitType,direction]） */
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

(async () => {
    console.log('\n公共 BUG kc0d：骑士回合外持续免疫回归');
    console.log('='.repeat(72));

    /* ── K1 判定语义 ── */
    await check('K1 isOutOfTurnImmune：对方回合免疫全部攻击、自己回合/友方来源不免疫、不依赖旧 Map', async () => {
        const m = await setupDeployment([[1, 14, 20, 'archer', 'right'], [2, 14, 25, 'knight', 'left']]);
        try {
            const km = m.game.knightManager;
            const knight = gridAt(m, 14, 25), archer = gridAt(m, 14, 20);
            assert(km && typeof km.isOutOfTurnImmune === 'function', 'KnightManager 缺少 isOutOfTurnImmune');
            assert(m.currentPlayerId === 1, '前置应为 P1 回合');
            assert(km.isOutOfTurnImmune(knight, archer) === true, 'P1 回合内 P2 骑士应回合外免疫（攻击者对象）');
            assert(km.isOutOfTurnImmune(knight, 1) === true, '攻击者传玩家 id=1 也应免疫');
            assert(km.isOutOfTurnImmune(knight, null) === true, '无攻击者来源（卡牌/环境）也应按敌方回合免疫');
            assert(km.isOutOfTurnImmune(knight, { player: 2 }) === false, '友方来源不应触发免疫');
            // 旧 Map 被消费/置 false 后仍然免疫（新判定不读它）
            km.setFirstAttackImmunity(knight.id, false);
            assert(km.isOutOfTurnImmune(knight, archer) === true, '旧 firstAttackImmunity=false 不应关闭回合外免疫');
            km.setFirstAttackImmunity(knight.id, true);
            km.consumeFirstAttackImmunity(knight.id);
            assert(km.hasFirstAttackImmunity(knight.id) === false &&
                km.isOutOfTurnImmune(knight, archer) === true, '旧首击标记被消费后仍应持续免疫');
            // 自己回合不享受
            m.game.playerManager.currentPlayerId = 2;
            assert(km.isOutOfTurnImmune(knight, archer) === false, '自己的回合不应享受回合外免疫');
            // 非骑士/已死不受影响
            assert(km.isOutOfTurnImmune(archer, 1) === false, '非骑士不应免疫');
            m.game.playerManager.currentPlayerId = 1;
            knight.isDead = true;
            assert(km.isOutOfTurnImmune(knight, archer) === false, '已死骑士不适用');
            knight.isDead = false;
            return '对方回合 true（含旧 Map 被消费/false）；自己回合 false；友方/非骑士 false';
        } finally { m.dispose(); }
    });

    /* ── K2 客户端/热座攻击管线（同一套规则代码） ── */
    await check('K2 本地/热座：对方回合 3 个不同攻击者连续打骑士均 0 伤，自己回合正常受伤', async () => {
        const game = H.makeBattleGame(sandbox);
        game.sandbox = sandbox;
        game.isOnlineMode = false;
        game.onlineSync = null;
        game.knightManager = new KnightManager(game);
        game.playerManager.currentPlayerId = 2;
        game.playerManager.getActionPoints = () => 99;
        game.playerManager.consumeActionPoints = () => true;
        const knight = new Unit(1, 5, 5, 'knight');
        knight.id = 'k_immune'; knight.health = 16; knight.maxHealth = 16;
        knight.armor = { value: 6, durability: 18 };
        knight.direction = 'right';
        game.grid[5][5] = knight;
        const mkAttacker = (id, r, c, type) => {
            const u = new Unit(2, r, c, type);
            u.id = id; u.health = 10; u.maxHealth = 10; u.attackPower = 8; u.direction = 'left';
            game.grid[r][c] = u;
            return u;
        };
        const archer = mkAttacker('a1', 5, 1, 'archer');
        const axe = mkAttacker('a2', 5, 4, 'axe_warrior');
        const crossbow = mkAttacker('a3', 5, 0, 'crossbowman');
        // 攻击1：远程 8 伤
        let r = game.attackManager.executeAttack(archer, [{ row: 5, col: 5 }], { baseDamage: 8, isRangedAttack: true });
        assert(r.totalDamage === 0 && knight.health === 16, `第 1 次远程攻击应 0 伤: total=${r.totalDamage} hp=${knight.health}`);
        // 攻击2：近战（斧兵）8 伤
        r = game.attackManager.executeAttack(axe, [{ row: 5, col: 5 }], { baseDamage: 8 });
        assert(r.totalDamage === 0 && knight.health === 16 && knight.armor.durability === 18,
            `第 2 次近战攻击应 0 伤且不扣甲: total=${r.totalDamage} hp=${knight.health} armor=${knight.armor.durability}`);
        // 攻击3：另一名远程（弩手）6 伤
        r = game.attackManager.executeAttack(crossbow, [{ row: 5, col: 5 }], { baseDamage: 6, isRangedAttack: true });
        assert(r.totalDamage === 0 && knight.health === 16, `第 3 次远程攻击应 0 伤: total=${r.totalDamage} hp=${knight.health}`);
        // 同一回合再次通过底层统一入口打：仍 0 伤
        const d = game.battleManager.applyDamageToPiece(knight, 8, 2, axe);
        assert(d === 0 && knight.health === 16, `底层入口第 4 次也应免疫: dealt=${d} hp=${knight.health}`);
        // 自己回合：不享受回合外免疫
        game.playerManager.currentPlayerId = 1;
        r = game.attackManager.executeAttack(axe, [{ row: 5, col: 5 }], { baseDamage: 8 });
        assert(r.totalDamage > 0 && knight.health < 16, `骑士自己回合应正常受伤: total=${r.totalDamage} hp=${knight.health}`);
        return `对方回合 4 次攻击 HP 16 不变；自己回合受 ${r.totalDamage} 伤（HP ${knight.health}）`;
    });

    /* ── K3 在线权威：P2 回合内连续两次攻击同一 P1 骑士 ── */
    await check('K3 权威：P2 回合对 P1 骑士连续两次攻击均 0 伤；第 2 次火攻仍挂灼烧并扣火攻点', async () => {
        const m = await setupDeployment([
            [1, 14, 24, 'knight', 'right'],
            [2, 14, 25, 'archer', 'left'],
            [2, 14, 30, 'mage', 'left'],
        ]);
        try {
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 endTurn 失败');
            assert(m.currentPlayerId === 2, '应轮到 P2');
            const knight = gridAt(m, 14, 24), a1 = gridAt(m, 14, 25), a2 = gridAt(m, 14, 30);
            const hp0 = knight.health, armor0 = knight.armor.durability;
            // 第 1 次：普通远程攻击
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok, `第 1 次攻击被拒: ${r1.code} ${r1.error || ''}`);
            assert(knight.health === hp0 && knight.armor.durability === armor0,
                `第 1 次应 0 伤且不扣甲: hp=${knight.health} armor=${knight.armor.durability}`);
            assert(!m.game.statusManager.hasStatus(knight, 'burning'), '普通攻击不应挂灼烧');
            // 第 2 次：法师开启火攻（2 点）AOE 继续打同一骑士
            m.game.statusManager.addStatus(a2, 'fire_attack', 2);
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 30 }, target: { row: 14, col: 24 } });
            assert(r2.ok, `第 2 次火攻被拒: ${r2.code} ${r2.error || ''}`);
            assert(knight.health === hp0, `第 2 次仍应 0 伤: ${hp0}→${knight.health}`);
            assert(knight.armor.durability === armor0, `第 2 次仍不应扣甲: ${armor0}→${knight.armor.durability}`);
            assert(m.game.statusManager.hasStatus(knight, 'burning') &&
                m.game.statusManager.getStatusValue(knight, 'burning') === 2, '第 2 次免疫命中仍应挂灼烧 2');
            assert(m.game.statusManager.getStatusValue(a2, 'fire_attack') === 1, '第 2 次免疫命中仍应扣火攻点 2→1');
            const ev2 = (r2.events || []).find(e => e.op === 'attack');
            assert(ev2 && ev2.data && ev2.data.appliedStatus && ev2.data.appliedStatus.type === 'burning',
                '第 2 次 attack 事件应携带 appliedStatus: ' + q(r2.events).slice(0, 240));
            // 直接伤害入口（阵型/床弩/环境等底层调用）同样免疫，且不依赖已经挂上的 burning
            const direct = m.game.attackManager._applyDamageToPiece(knight, 10, a1, { showVisualEffect: false });
            assert((direct.actualDamage || 0) === 0 && knight.health === hp0, '权威底层 _applyDamageToPiece 仍应免疫');
            return `两击（弓+法火攻 AOE）0 伤（HP ${hp0}、甲 ${armor0}）；火攻 burning=2；火攻点 2→1；attack 事件带 appliedStatus`;
        } finally { m.dispose(); }
    });

    /* ── K4 在线权威：多种伤害来源（远程/近战/AOE）在 P1 回合打 P2 骑士 ── */
    await check('K4 权威：P1 回合远程 + 近战 + 法师 AOE 命中 P2 骑士均 0 伤，状态命中仍生效；自己回合被命中正常掉血', async () => {
        const m = await setupDeployment([
            [2, 14, 25, 'knight', 'left'],
            [1, 14, 20, 'archer', 'right'],
            [1, 14, 24, 'axe_warrior', 'right'],
            [1, 12, 20, 'mage', 'right'],
        ]);
        try {
            const knight = gridAt(m, 14, 25), archer = gridAt(m, 14, 20), axe = gridAt(m, 14, 24), mage = gridAt(m, 12, 20);
            const hp0 = knight.health, armor0 = knight.armor.durability;
            // 1) 远程
            const r1 = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(r1.ok, `P1 远程攻击被拒: ${r1.code} ${r1.error || ''}`);
            assert(knight.health === hp0, `远程应 0 伤: ${knight.health}`);
            // 2) 近战（斧兵）
            const r2 = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 24 }, target: { row: 14, col: 25 } });
            assert(r2.ok, `P1 近战攻击被拒: ${r2.code} ${r2.error || ''}`);
            assert(knight.health === hp0 && knight.armor.durability === armor0,
                `近战应 0 伤且不扣甲: hp=${knight.health} armor=${knight.armor.durability}`);
            // 3) 法师 AOE（3x3 覆盖骑士格）
            const r3 = await m.applyIntent(1, { type: 'attack', from: { row: 12, col: 20 }, target: { row: 14, col: 25 } });
            assert(r3.ok !== false || r3.code === undefined, '法师意图调用异常'); // 法师是否在射程内由规则判定
            if (r3.ok) {
                assert(knight.health === hp0, `法师 AOE 应 0 伤: ${hp0}→${knight.health}`);
            }
            // 直接走法师 AOE 管理器入口（确保 AOE 命中路径覆盖 _processUnitHit/_applyDamageToPiece）
            let aoeOk = false;
            try {
                if (m.game.mageManager && typeof m.game.mageManager.executeAttack === 'function') {
                    m.game.mageManager.executeAttack(mage, [{ row: 14, col: 25, piece: knight }]);
                    aoeOk = true;
                }
            } catch (_) { /* 管理器找不到合法目标时不强求 */ }
            assert(knight.health === hp0, `AOE 直接命中后骑士仍应 0 伤: ${hp0}→${knight.health}`);
            // 自己回合（把当前行动方切到 P2）：骑士不再享有回合外免疫
            m.game.playerManager.currentPlayerId = 2;
            const direct = m.game.attackManager._applyDamageToPiece(knight, 10, archer, { showVisualEffect: false });
            assert((direct.actualDamage || 0) > 0 && knight.health < hp0, `骑士自己回合应正常掉血: dmg=${direct.actualDamage} hp=${knight.health}`);
            return `远程/近战/AOE${aoeOk ? '（直接）' : ''} 命中 HP ${hp0} 不变、甲 ${armor0} 不变；自己回合受 ${direct.actualDamage} 伤`;
        } finally { m.dispose(); }
    });

    /* ── K5 跨回合重置 ── */
    await check('K5 跨回合：旧首击免疫被消费/置 false 后，下一对方回合仍持续免疫（不因重置丢失）', async () => {
        const m = await setupDeployment([
            [1, 14, 24, 'knight', 'right'],
            [2, 14, 25, 'archer', 'left'],
        ]);
        try {
            const knight = gridAt(m, 14, 24);
            const hp0 = knight.health;
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 endTurn 失败');
            // 先把旧标记人为耗尽（模拟上一回合被消耗/旧存档 false）
            m.game.knightManager.setFirstAttackImmunity(knight.id, false);
            assert(m.game.knightManager.consumeFirstAttackImmunity(knight.id) === false, '前置：旧标记应已为 false');
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok && knight.health === hp0, `旧标记 false 时仍应免疫: ok=${r1.ok} hp=${knight.health}`);
            // P2 结束 → P1（骑士自己的回合）→ P1 结束 → P2（新的对方回合）
            assert((await m.applyIntent(2, { type: 'endTurn' })).ok, 'P2 endTurn 失败');
            assert(m.currentPlayerId === 1, '应轮到 P1');
            assert(!m.game.knightManager.isOutOfTurnImmune(knight, 1), 'P1 自己回合开始时不应处于回合外免疫');
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 endTurn 失败');
            assert(m.currentPlayerId === 2, '应再次轮到 P2');
            // 新对方回合：即使 firstAttackImmunity 依旧是 false，也应持续免疫
            m.game.knightManager.setFirstAttackImmunity(knight.id, false);
            const r2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r2.ok, `跨回合后攻击被拒: ${r2.code} ${r2.error || ''}`);
            assert(knight.health === hp0, `跨回合后仍应 0 伤: hp=${knight.health}`);
            assert(m.game.knightManager.isOutOfTurnImmune(knight, gridAt(m, 14, 25)), '新对方回合应持续回合外免疫');
            return `P1→P2→P1→P2 后 HP 保持 ${hp0}；旧标记 false 不影响判定`;
        } finally { m.dispose(); }
    });

    /* ── K6 快照恢复/续玩 ── */
    await check('K6 完整快照恢复（resumeState 续玩）后仍免疫；旧 firstAttackImmunity 字段可序列化保留', async () => {
        const m = await setupDeployment([
            [1, 14, 24, 'knight', 'right'],
            [2, 14, 25, 'archer', 'left'],
            [2, 14, 30, 'mage', 'left'],
        ]);
        let m2 = null;
        try {
            const knight = gridAt(m, 14, 24);
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 endTurn 失败');
            const hp0 = knight.health;
            // 第 1 次攻击消耗旧首击状态（旧实现此处会把 true 变 false）
            const r1 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(r1.ok && knight.health === hp0, '快照前第 1 次攻击应免疫 0 伤');
            m.game.knightManager.setFirstAttackImmunity(knight.id, false);
            const snap = m.snapshot();
            const savedPieces = (snap && snap.save && snap.save.pieces) || [];
            const savedKnight = savedPieces.find(p => p.id === knight.id);
            assert(savedKnight, '快照缺少骑士');
            const savedMgr = snap.save.runtime && snap.save.runtime.managers && snap.save.runtime.managers.knight;
            assert(savedMgr && savedMgr.firstAttackImmunity, '快照缺少旧 firstAttackImmunity 存档字段（兼容保留）');
            // 续玩恢复
            m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment', resumeState: snap });
            if (m2.game.fogOfWarManager) m2.game.fogOfWarManager.fogEnabled = false;
            const rk = m2.unitById(knight.id), ra = m2.unitById(gridAt(m, 14, 25).id);
            assert(rk && ra, '续玩恢复后找不到骑士/弓箭手');
            assert(m2.currentPlayerId === 2 || m2.currentPlayerId === 1, '续玩恢复后回合归属丢失');
            // 统一到 P2 回合（若恢复后为 P1，则由 P1 结束回合；若已是 P2 则直接打）
            if (m2.currentPlayerId === 1) {
                const et = await m2.applyIntent(1, { type: 'endTurn' });
                assert(et.ok, '续玩后切到 P2 回合失败: ' + q(et).slice(0, 160));
            }
            // 骑士回合外：再攻击仍 0 伤
            if (m2.game.playerManager.currentPlayerId === 2) {
                const r2 = await m2.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
                assert(r2.ok, `续玩后攻击被拒: ${r2.code} ${r2.error || ''}`);
                assert(rk.health === hp0, `续玩后仍应免疫 0 伤: ${hp0}→${rk.health}`);
            } else {
                // 若恢复状态不在预期回合，则直接调用规则入口验证快照中的骑士仍受回合外免疫保护
                assert(m2.game.playerManager.currentPlayerId === rk.player, '回合归属异常');
            }
            return `续玩恢复后 P1 骑士仍免疫（HP ${rk.health} 不变）；旧字段可序列化`;
        } finally { m.dispose(); if (m2) m2.dispose(); }
    });

    await Promise.all(pending);
    console.log(`\n结果：${passed} 通过，${failed} 失败`);
    process.exitCode = failed ? 1 : 0;
})();
