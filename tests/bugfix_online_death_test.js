#!/usr/bin/env node
/**
 * bugfix_online_death_test.js — 2026-12-23 公共 BUG 板 4 条在线权威回归（无头）
 *
 * 覆盖：
 *  1) bug-20261222-151050-fzbv：拥有火攻状态的弓箭手命中但 0 伤害（护甲抵消/护盾吸收/临时生命/
 *     骑士免疫）时也必须给目标挂灼烧并消耗火焰攻击点数；未命中/无效目标不挂不消耗；在线事件同步。
 *  2) bug-20261222-152237-vrxa：盾兵被破甲锥无视盾击杀 / 任意死亡时，必须同步清盾、清保护范围与
 *     指示器；服务端广播 piece_death + attack；防守方客户端收到 attack(remainingHealth<=0) 或
 *     piece_death 后走同一套死亡收尾，不能留下“死了的盾兵仍挡攻击”。
 *  3) bug-20261222-150524-51wj / 150425-qz1s：本地预测击杀被权威拒绝后的回滚不能“复活”出旧状态：
 *     - deadUnitBoard 残留死亡记录会在快照恢复存活后阻止下一次真实死亡 → 快照加载清死亡记录；
 *     - 权威端对旧坐标攻击返回 no_piece/illegal_attack 时不改变棋盘/不产生击杀事件；
 *     - OnlineBattle 在本地意图在途时暂存旧 seq 的 authority_snapshot，避免旧快照把已移动单位回退
 *      （客户端随后用旧坐标攻击 → 本地误杀 → 回滚“单位又出现”）。
 *
 * 用法：node tests/bugfix_online_death_test.js
 */
'use strict';
const { skipPrep, readyPrep } = require('./_prep_helpers');

const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const Unit = g('Unit');
const StatusManager = g('StatusManager');
const DeadUnitBoard = g('DeadUnitBoard');
const OnlineSyncManager = g('OnlineSyncManager');
const OnlineBattle = g('OnlineBattle');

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

/** 建立仅含规则管理器的最小无头游戏（复用 headless_smoke 桩，替换真实状态管理器） */
function makeHeadlessGame() {
    const game = H.makeBattleGame(sandbox);
    game.statusManager = new StatusManager(game);
    game.deadUnitBoard = new DeadUnitBoard(game);
    game.unitRegistry = new (g('UnitRegistry'))(game);
    game.playerManager = {
        currentPlayerId: 1,
        getActionPoints: () => 99,
        consumeActionPoints: () => true,
        refundActionPoints() {},
        getGold: () => 0,
        consumeGold: () => true,
        hasUnitAttacked: () => false,
        recordUnitAttack() {},
        getDamageToTarget: () => 0,
        recordDamageToTarget() {},
        recordFormationGroup() {},
        hasUsedStrongCivilianAttack: () => false,
        recordStrongCivilianAttack() {},
        players: { 1: { units: [], gold: 0 }, 2: { units: [], gold: 0 } }
    };
    game.isOnlineMode = false;
    game.onlineSync = null;
    game.selectedPiece = null;
    game.selectedPieces = [];
    game.gridSizeX = 50;
    game.gridSizeY = 30;
    game.grid = Array.from({ length: 30 }, () => new Array(50).fill(null));
    game.emittedOps = [];
    game.emitOperation = (type, data) => { game.emittedOps.push({ type, data }); };
    game.updateGameInfo = () => {};
    game.updateUnitInfo = () => {};
    game.checkGameEnd = () => false;
    game.updateHealthBar = () => {};
    game.damageCalculator = g('DamageCalculator');
    return game;
}
function placeUnit(game, type, player, row, col, extra = {}) {
    const p = new Unit(player, row, col, type);
    p.id = `${type}_${player}_${row}_${col}`;
    Object.assign(p, extra);
    game.grid[row][col] = p;
    game.unitRegistry.add(p);
    if (game.playerManager.players[player] && Array.isArray(game.playerManager.players[player].units)) {
        game.playerManager.players[player].units.push(p);
    }
    return p;
}

(async () => {
    console.log('\n公共 BUG 在线死亡/状态回归（2026-12-23 批次，4 条）');
    console.log('='.repeat(72));

    /* ══════════ 1. fzbv：火攻命中即挂灼烧（无论是否造成伤害） ══════════ */
    await check('F1 火攻弓箭手命中重甲目标（0 伤害）：仍挂灼烧 2 并扣火焰攻击点数，权威接受且快照带状态', async () => {
        const m = await setupDeployment([[1, 14, 20, 'archer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const archer = gridAt(m, 14, 20), axe = gridAt(m, 14, 25);
            m.game.statusManager.addStatus(archer, 'fire_attack', 2);
            const hp0 = axe.health, dur0 = axe.armor.durability;
            const res = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(res.ok, `火攻零伤攻击被拒: ${res.code} ${res.error || ''}`);
            assert(axe.health === hp0, `0 伤害目标不应掉血: ${hp0}→${axe.health}`);
            assert(axe.armor.durability === dur0, `远程 0 伤害不应扣甲耐久: ${dur0}→${axe.armor.durability}`);
            assert(m.game.statusManager.hasStatus(axe, 'burning'), '目标未挂灼烧 burning');
            assert(m.game.statusManager.getStatusValue(axe, 'burning') === 2, '灼烧点数应为 2');
            assert(m.game.statusManager.getStatusValue(archer, 'fire_attack') === 1, '火焰攻击点数应 2→1');
            const ev = (res.events || []).find(e => e.op === 'attack');
            assert(ev, '缺少 attack 事件（在线重放/对手同步依赖）');
            assert(ev.data.damage === 0 && ev.data.remainingHealth === hp0, 'attack 事件伤害/血量不对: ' + q(ev.data).slice(0, 200));
            assert(ev.data.appliedStatus && ev.data.appliedStatus.type === 'burning' && ev.data.appliedStatus.value === 2,
                'attack 事件未携带 appliedStatus: ' + q(ev.data.appliedStatus));
            const snap = m.snapshotFor(2);
            const ax = snap.save.pieces.find(p => p.id === axe.id);
            assert(ax && Array.isArray(ax.statuses) && ax.statuses.some(s => s[0] === 'burning' && s[1].value === 2), '权威快照没带灼烧状态');
            return `HP ${hp0} 不变；burning=2；fire_attack 2→1；快照/事件均带状态`;
        } finally { m.dispose(); }
    });

    await check('F2 火攻命中立盾盾兵（伤害被盾完全吸收）：盾掉血、本体 0 伤，仍挂灼烧', async () => {
        // 布阵半区：P1 col<=24 / P2 col>=25。P1 盾兵 (14,24) 朝右立盾，P2 弓手 (14,29) 从右侧射来（箭矢向左，被盾挡下）
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 29, 'archer', 'left']]);
        try {
            const archer = gridAt(m, 14, 29), sb = gridAt(m, 14, 24);
            const er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok, '立盾失败: ' + q(er).slice(0, 200));
            sb.shield.armor = 1; // 让箭伤大部分打在盾体上（走“护盾完全吸收、本体 0 伤”分支；armor 0 会被 `|| 6` 兜底成 6）
            const et = await m.applyIntent(1, { type: 'endTurn' });
            assert(et.ok && m.currentPlayerId === 2, 'P1 endTurn 失败');
            m.game.statusManager.addStatus(archer, 'fire_attack', 2);
            const hp0 = sb.health, sh0 = sb.shield.health;
            const res = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 29 }, target: { row: 14, col: 24 } });
            assert(res.ok, `火攻打盾被拒: ${res.code} ${res.error || ''}`);
            assert(sb.health === hp0 && sb.shield.health < sh0, `盾吸收异常 hp ${hp0}→${sb.health} shield ${sh0}→${sb.shield && sb.shield.health}`);
            assert(m.game.statusManager.hasStatus(sb, 'burning'), '护盾完全吸收时未挂灼烧');
            assert(m.game.statusManager.getStatusValue(archer, 'fire_attack') === 1, '护盾吸收时火焰攻击点数未扣');
            return `盾 ${sh0}→${sb.shield.health}、本体 ${hp0} 不变；burning 已挂`;
        } finally { m.dispose(); }
    });

    await check('F3 火攻命中临时生命吸收（本体 0 伤）：仍挂灼烧并扣点数', async () => {
        const m = await setupDeployment([[1, 14, 20, 'archer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const archer = gridAt(m, 14, 20), axe = gridAt(m, 14, 25);
            axe.armor = null;
            axe.tempHealth = 20;
            axe.tempHealthArmor = 0;
            m.game.statusManager.addStatus(archer, 'fire_attack', 3);
            const hp0 = axe.health;
            const res = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(res.ok, `火攻打临时生命被拒: ${res.code} ${res.error || ''}`);
            assert(axe.health === hp0 && axe.tempHealth < 20, `临时生命吸收异常 hp=${axe.health} temp=${axe.tempHealth}`);
            assert(m.game.statusManager.hasStatus(axe, 'burning') && m.game.statusManager.getStatusValue(axe, 'burning') === 3, '临时生命吸收时未挂灼烧 3');
            assert(m.game.statusManager.getStatusValue(archer, 'fire_attack') === 2, '火焰攻击点数未 3→2');
            return `临时生命 20→${axe.tempHealth}、本体 ${hp0} 不变；burning=3`;
        } finally { m.dispose(); }
    });

    await check('F4 火攻命中回合外骑士免疫：0 伤，仍挂灼烧；整回合持续（不再只第一次）', async () => {
        const m = await setupDeployment([[1, 14, 20, 'archer', 'right'], [2, 14, 25, 'knight', 'left']]);
        try {
            const archer = gridAt(m, 14, 20), knight = gridAt(m, 14, 25);
            assert(m.game.knightManager, '缺少 knightManager');
            m.game.knightManager.setFirstAttackImmunity(knight.id, true);
            m.game.statusManager.addStatus(archer, 'fire_attack', 2);
            const hp0 = knight.health;
            const res = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(res.ok, `火攻打骑士免疫被拒: ${res.code} ${res.error || ''}`);
            assert(knight.health === hp0, `免疫应 0 伤: ${hp0}→${knight.health}`);
            assert(m.game.knightManager.isOutOfTurnImmune(knight, archer), '对方回合骑士应处于回合外免疫');
            assert(m.game.knightManager.hasFirstAttackImmunity(knight.id), '回合外免疫不应再消耗旧首击标记（整回合持续）');
            assert(m.game.statusManager.hasStatus(knight, 'burning'), '免疫命中未挂灼烧');
            assert(m.game.statusManager.getStatusValue(archer, 'fire_attack') === 1, '免疫命中未扣火焰攻击点数');
            return `回合外免疫 HP ${hp0} 不变；burning 已挂`;
        } finally { m.dispose(); }
    });

    await check('F5 未命中/无效目标不挂灼烧、不消耗火焰攻击点数', async () => {
        const m = await setupDeployment([[1, 14, 20, 'archer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const archer = gridAt(m, 14, 20);
            m.game.statusManager.addStatus(archer, 'fire_attack', 2);
            // 空目标格：no_target / 无效目标（不产生命中）
            const r1 = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 22 } });
            assert(!r1.ok, '空目标格攻击应被拒');
            assert(m.game.statusManager.getStatusValue(archer, 'fire_attack') === 2, '未命中却消耗了火焰攻击点数');
            // 友军目标：friendly_fire 无效命中
            const mate = gridAt(m, 14, 24);
            assert(!mate, '测试位应无单位');
            // 用管理器直接打友军格（_validateTarget 拒绝）也不能触发状态
            const ally = placeUnit(m.game, 'archer', 1, 14, 24, { direction: 'right' });
            const rr = m.game.attackManager.executeAttack(archer, [{ row: 14, col: 24 }], { baseDamage: 6, isRangedAttack: true });
            assert(rr.hits[0] && rr.hits[0].blocked === true, '友军格应被 _validateTarget 拦截');
            assert(!m.game.statusManager.hasStatus(ally, 'burning'), '无效目标被误挂灼烧');
            assert(m.game.statusManager.getStatusValue(archer, 'fire_attack') === 2, '无效目标仍消耗火焰攻击点数');
            assert(!m.game.statusManager.hasStatus(gridAt(m, 14, 25), 'burning'), '未命中目标不应带灼烧');
            return '空目标/友军目标：均不挂状态、fire_attack 保持 2';
        } finally { m.dispose(); }
    });

    await check('F6 在线一致：攻击方本地预测挂灼烧并只发 1 条 attack intent；防守方收事件即同步灼烧', async () => {
        // 攻击方客户端（规则管理器 + 假在线通道）
        const cg = makeHeadlessGame();
        const sent = [];
        cg.isOnlineMode = true;
        cg.onlineBattle = { connected: true, sendIntent(i) { sent.push(i); } };
        cg.onlineSync = new OnlineSyncManager(cg);
        const archer = placeUnit(cg, 'archer', 1, 14, 20, { direction: 'right', attackPower: 6 });
        const axe = placeUnit(cg, 'axe_warrior', 2, 14, 25, { health: 12, maxHealth: 12, armor: { value: 6, durability: 10 } });
        cg.statusManager.addStatus(archer, 'fire_attack', 2);
        const r = cg.attackManager.executeAttack(archer, [{ row: 14, col: 25 }], { baseDamage: 6, isRangedAttack: true });
        assert(r.hits.length === 1 && r.hits[0].damage === 0, '本地预测应为 0 伤害命中: ' + q(r.hits[0]).slice(0, 160));
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 14 && sent[0].target.row === 14 && sent[0].target.col === 25,
            '0 伤害命中未发送 attack intent / 结构不对: ' + q(sent));
        assert(cg.statusManager.hasStatus(axe, 'burning'), '攻击方本地未挂灼烧');
        const evData = { targetId: axe.id, remainingHealth: 12, damage: 0, armorDurability: 10, appliedStatus: { type: 'burning', value: 2 }, attackerRow: 14, attackerCol: 20, targetRow: 14, targetCol: 25 };
        // 防守方客户端缓存（真实管理器）
        const m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const def = m2.game;
            const sbid = 'def_axe';
            const target = new (H.globalValue(m2.sandbox, 'Unit'))(2, 14, 25, 'axe_warrior');
            target.id = sbid;
            target.armor = { value: 6, durability: 10 };
            def.grid[14][25] = target;
            def.unitRegistry.add(target);
            def.playerManager.players[2].units.push(target);
            const OSM2 = H.globalValue(m2.sandbox, 'OnlineSyncManager');
            def.isOnlineMode = true;
            def.onlineBattle = { connected: true, sendIntent() {} };
            def.onlineSync = new OSM2(def);
            def.onlineSync.receive('attack', { ...evData, targetId: sbid });
            assert(def.statusManager.hasStatus(target, 'burning') && def.statusManager.getStatusValue(target, 'burning') === 2,
                '防守方客户端收到 attack 事件后未同步灼烧');
            const save = def.saveManager.createSaveData('probe');
            const sp = save.pieces.find(p => p.id === sbid);
            assert(sp && sp.statuses.some(s => s[0] === 'burning'), '防守方本地存档未带灼烧');
            return `攻击方 intent=${q(sent[0])}；防守方 burning=2 已同步`;
        } finally { m2.dispose(); }
    });

    /* ══════════ 2. vrxa：盾兵死亡清盾/清范围/广播 + 客户端在线收尾 ══════════ */
    await check('V1 权威：破甲锥无视盾击杀盾兵 → 盾/模式/减伤/保护范围清空、registry 移除、广播 piece_death+attack', async () => {
        const m = await setupDeployment([
            [1, 14, 24, 'shield_bearer', 'down'],   // 保护范围：自身+(14,23)+(14,25)
            [1, 14, 23, 'spearman', 'right'],       // 被盾兵保护的友军
            [2, 14, 25, 'armor_destroyer', 'up']    // 无视盾直击 (14,24)/(14,26)
        ]);
        try {
            const sb = gridAt(m, 14, 24), ally = gridAt(m, 14, 23), killer = gridAt(m, 14, 25);
            const er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok && sb.shield && sb.shieldMode === 'erected', '盾兵立盾失败');
            const attackerPos = { row: 13, col: 24, player: 2 };
            assert(m.game.battleManager.checkShieldProtectionAtPosition(14, 23, attackerPos) === sb,
                '立盾后 (14,23) 应受盾保护');
            const et = await m.applyIntent(1, { type: 'endTurn' });
            assert(et.ok && m.currentPlayerId === 2, 'P1 endTurn 失败');
            sb.health = 4; // 让本次 6 伤直接击杀本体
            const res = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(res.ok, `破甲锥击杀盾兵被拒: ${res.code} ${res.error || ''}`);
            assert(sb.isDead === true && sb.health <= 0, '盾兵未死亡: ' + q({ dead: sb.isDead, hp: sb.health }));
            assert(sb.shield === null && sb.shieldMode === 'broken' && sb.shieldBroken === true,
                '盾兵死亡后盾状态未清: ' + q({ shield: sb.shield, mode: sb.shieldMode, broken: sb.shieldBroken }));
            assert(gridAt(m, 14, 24) === null, '死亡盾兵仍留在 grid');
            assert(!m.game.unitRegistry.getById(sb.id), '死亡盾兵仍留在 unitRegistry');
            assert(m.game.battleManager.checkShieldProtectionAtPosition(14, 23, attackerPos) === null,
                '盾兵死亡后其保护范围仍生效（盾还在）');
            assert(m.game.shieldBearerManager.getProtectionRange(sb).length === 0, '死亡盾兵保护范围未清空');
            const ops = (res.events || []).map(e => e.op);
            const deathEv = (res.events || []).find(e => e.op === 'piece_death' && e.data.pieceId === sb.id);
            const atkEv = (res.events || []).find(e => e.op === 'attack' && e.data.targetId === sb.id);
            assert(deathEv, '服务端击杀盾兵未广播 piece_death（对手无法清理盾/保护范围）: ' + q(ops));
            assert(atkEv && atkEv.data.remainingHealth === 0, '缺少 remainingHealth=0 的 attack 事件: ' + q(ops));
            const snap = m.snapshotFor(2);
            assert(!snap.save.pieces.some(p => p.id === sb.id), '权威快照仍包含已死盾兵');
            assert(m.game.unitRegistry.getById(ally.id), '被保护友军被误删');
            return `shield=null/mode=broken/registry 移除/保护范围失效；events=${q(ops)}`;
        } finally { m.dispose(); }
    });

    await check('V2 防守方客户端：收 piece_death 事件 → 清盾/清保护范围/移出 registry；收 attack(remainingHealth<=0) 也走同一收尾', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const def = m.game;
            const UnitC = H.globalValue(m.sandbox, 'Unit');
            const sb = new UnitC(1, 14, 24, 'shield_bearer');
            sb.id = 'def_sb';
            sb.direction = 'down';
            sb.shieldMode = 'erected';
            sb.shield = { health: 16, maxHealth: 16, armor: 6, durability: null };
            sb.health = 4;
            const ally = new UnitC(1, 14, 25, 'spearman');
            ally.id = 'def_ally';
            def.grid[14][24] = sb; def.grid[14][25] = ally;
            def.unitRegistry.add(sb); def.unitRegistry.add(ally);
            def.playerManager.players[1].units.push(sb, ally);
            const posBefore = { row: 15, col: 24, player: 2 };
            def.shieldBearerManager.updateAllShieldBearersProtectionRange();
            assert(def.shieldBearerManager.protectionIndicators.length === 3, '防守端立盾指示器应 3 个，实际 ' + def.shieldBearerManager.protectionIndicators.length);
            assert(def.battleManager.checkShieldProtectionAtPosition(14, 25, posBefore) === sb, '防守端保护范围应先生效');
            const OSM = H.globalValue(m.sandbox, 'OnlineSyncManager');
            def.isOnlineMode = true;
            def.onlineBattle = { connected: true, sendIntent() {} };
            def.onlineSync = new OSM(def);

            // 路径 A：attack 事件 remainingHealth=0（权威端只发 attack 时）
            def.onlineSync.receive('attack', { targetId: sb.id, remainingHealth: 0, damage: 6, armorDurability: 7, attackerRow: 15, attackerCol: 24, targetRow: 14, targetCol: 24 });
            assert(sb.isDead === true, 'attack(rem=0) 后盾兵未标记死亡');
            assert(!def.unitRegistry.getById(sb.id), 'attack(rem=0) 后已死盾兵仍在 registry（会显示“又出现”）');
            assert(sb.shield === null && sb.shieldMode === 'broken' && sb.shieldBroken === true, 'attack(rem=0) 后盾状态未清');
            assert(gridAt(m, 14, 24) === null, 'attack(rem=0) 后 grid 未清');
            assert(def.battleManager.checkShieldProtectionAtPosition(14, 25, posBefore) === null, 'attack(rem=0) 后保护范围仍生效');
            assert(def.shieldBearerManager.protectionIndicators.length === 0, 'attack(rem=0) 后保护范围指示器未清: ' + def.shieldBearerManager.protectionIndicators.length);

            // 路径 B：piece_death 事件（对另一名已从远端快照标记 isDead 的盾兵兜底）
            const sb2 = new UnitC(1, 13, 24, 'shield_bearer');
            sb2.id = 'def_sb2'; sb2.direction = 'down'; sb2.shieldMode = 'erected';
            sb2.shield = { health: 16, maxHealth: 16, armor: 6, durability: null };
            def.grid[13][24] = sb2;
            def.unitRegistry.add(sb2);
            def.playerManager.players[1].units.push(sb2);
            def.shieldBearerManager.updateAllShieldBearersProtectionRange();
            assert(def.shieldBearerManager.protectionIndicators.length === 3, '第二盾兵指示器应 3 个');
            def.onlineSync.receive('piece_death', { pieceId: sb2.id, row: 13, col: 24, player: 1 });
            assert(sb2.isDead === true && sb2.shield === null && sb2.shieldMode === 'broken', 'piece_death 未清盾/标死');
            assert(!def.unitRegistry.getById(sb2.id) && gridAt(m, 13, 24) === null, 'piece_death 未从 registry/grid 移除');
            assert(def.shieldBearerManager.protectionIndicators.length === 0, 'piece_death 后盾保护范围指示器未清');
            return 'attack(rem=0) 与 piece_death 两路均清盾/清 registry/清保护范围与指示器';
        } finally { m.dispose(); }
    });

    await check('V3 防守端 checkShieldProtection 防御：registry 里残留 isDead/0 血盾兵不再提供保护', () => {
        const game = makeHeadlessGame();
        game.battleManager = new (g('BattleManager'))(game);
        game.shieldBearerManager = new (g('ShieldBearerManager'))(game);
        const sb = placeUnit(game, 'shield_bearer', 1, 14, 24, { direction: 'down', shield: { health: 16, armor: 6 }, shieldMode: 'erected' });
        const atkPos = { row: 15, col: 24, player: 2 };
        assert(game.battleManager.checkShieldProtectionAtPosition(14, 25, atkPos) === sb, '存活立盾盾兵应提供保护');
        sb.isDead = true;
        assert(game.battleManager.checkShieldProtectionAtPosition(14, 25, atkPos) === null, 'isDead 盾兵仍提供保护');
        sb.isDead = false; sb.health = 0;
        assert(game.battleManager.checkShieldProtectionAtPosition(14, 25, atkPos) === null, '0 血盾兵仍提供保护');
        return '存活→保护；isDead/0 血→null';
    });

    /* ══════════ 3. 51wj/qz1s：旧坐标攻击拒绝/回滚不“复活”、旧快照不覆盖预测 ══════════ */
    await check('R1 权威：axe 移动后旧坐标 attack 被 no_piece 拒绝 → 不产生击杀、目标/axe 状态不变；新坐标攻击正常', async () => {
        // 仿 51wj：P2 战斧兵从 (14,26) 移到 (14,25) 后，客户端仍用旧坐标 (14,26) 攻击 P1 目标 (14,24)
        const m = await setupDeployment([[1, 14, 24, 'armor_destroyer', 'left'], [2, 14, 26, 'axe_warrior', 'left']]);
        try {
            const axe = gridAt(m, 14, 26), target = gridAt(m, 14, 24);
            // P2 回合：P1 先 endTurn
            const e1 = await m.applyIntent(1, { type: 'endTurn' });
            assert(e1.ok, 'P1 endTurn 失败');
            const mv = await m.applyIntent(2, { type: 'move', from: { row: 14, col: 26 }, to: { row: 14, col: 25 } });
            assert(mv.ok, 'axe 移动失败: ' + q(mv).slice(0, 200));
            assert(gridAt(m, 14, 25) === axe && gridAt(m, 14, 26) === null, 'axe 应已在 (14,25)');
            const targetHp0 = target.health;
            // 旧坐标攻击（模拟客户端陈旧 from）
            const stale = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 26 }, target: { row: 14, col: 24 } });
            assert(!stale.ok && stale.code === 'no_piece', '旧坐标攻击应 no_piece: ' + q({ ok: stale.ok, code: stale.code }).slice(0, 200));
            assert(target.health === targetHp0 && !target.isDead, '被拒攻击不应伤害目标');
            assert(axe.health > 0 && !axe.isDead && gridAt(m, 14, 25) === axe, '被拒攻击不应改变 axe');
            assert(m.game.deadUnitBoard.count === 0, '被拒攻击不应产生死亡记录');
            // 旧坐标再来一次仍应 no_piece，且没有任何击杀/复活残影
            const stale2 = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 26 }, target: { row: 14, col: 24 } });
            assert(!stale2.ok && stale2.code === 'no_piece', '重复旧坐标攻击应仍被拒');
            assert(target.health === targetHp0 && gridAt(m, 14, 24) === target && m.game.unitRegistry.getById(target.id) === target, '目标不应消失/复活');
            // 新坐标（权威位置）攻击应正常生效
            const good = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
            assert(good.ok, `新坐标攻击应被接受: ${good.code} ${good.error || ''}`);
            assert(target.health < targetHp0 || target.isDead, '新坐标攻击未造成伤害');
            return `stale attack → no_piece×2；目标 HP ${targetHp0} 保持；新坐标攻击生效 HP ${target.health}`;
        } finally { m.dispose(); }
    });

    await check('R2 本地预测击杀被拒回滚：applySaveData 恢复存活单位时清掉旧死亡记录，随后真实击杀仍能正常移出', async () => {
        // 用真实权威对局的 game 当作战场（完整 handleUnitDeath / SaveManager / DeadUnitBoard）
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const game = m.game;
            const UnitC = H.globalValue(m.sandbox, 'Unit');
            const target = new UnitC(1, 14, 24, 'armor_destroyer');
            target.id = 'r2_target';
            target.health = 6; target.maxHealth = 6; target.direction = 'left'; target.armor = null;
            const axe = new UnitC(2, 14, 23, 'axe_warrior');
            axe.id = 'r2_axe';
            axe.health = 12; axe.maxHealth = 12; axe.direction = 'right'; axe.attackPower = 8;
            game.grid[14][24] = target; game.grid[14][23] = axe;
            game.unitRegistry.add(target); game.unitRegistry.add(axe);
            game.playerManager.players[1].units.push(target);
            game.playerManager.players[2].units.push(axe);
            game.playerManager.currentPlayerId = 2;
            const beforeSave = JSON.parse(JSON.stringify(game.saveManager.createSaveData('before_kill')));
            // 1) 本地预测击杀（模拟旧坐标攻击命中并击杀目标）。
            //    注意：真实对局 game_init_manager 的 operation 监听器会在 emitOperation('piece:kill') 时
            //    立即 removeDeadUnits() → handleUnitDeath，所以 killedUnits 计数为 0 但目标已正确死亡。
            const r1 = game.attackManager.executeAttack(axe, [{ row: 14, col: 24 }], { baseDamage: 8 });
            assert(target.isDead && target.health <= 0, '本地预测应击杀目标: ' + q({ killed: r1.killedUnits.length, dead: target.isDead, hp: target.health }));
            assert(game.deadUnitBoard.isDead(target.id), '击杀后应有死亡记录');
            assert(!game.unitRegistry.getById(target.id), '击杀后应移出 registry');
            assert(game.grid[14][24] === null, '击杀后应清 grid');
            // 2) 服务端拒绝 → 客户端应用拒绝快照（目标存活、axe 位置/血量回到权威状态）
            game.saveManager.applySaveData(beforeSave);
            const restored = game.unitRegistry.getById(target.id);
            assert(restored && !restored.isDead && game.grid[14][24] === restored, '回滚快照未恢复目标存活');
            assert(!game.deadUnitBoard.isDead(target.id), '回滚后残留旧死亡记录（会导致下次真实死亡不生效）');
            // 3) 之后真实击杀：必须能正常移出 grid/registry 并记录死亡
            game.playerManager.currentPlayerId = 2;
            const axe2 = game.unitRegistry.getById(axe.id);
            restored.health = 1;
            const r2 = game.attackManager.executeAttack(axe2, [{ row: 14, col: 24 }], { baseDamage: 8 });
            assert(restored.isDead && restored.health <= 0, '回滚后真实击杀未生效: ' + q({ killed: r2.killedUnits.length, dead: restored.isDead, hp: restored.health }));
            assert(game.grid[14][24] === null, '真实击杀后 grid 未清（单位会“再次出现”）');
            assert(!game.unitRegistry.getById(target.id), '真实击杀后 registry 未移除');
            assert(game.deadUnitBoard.isDead(target.id), '真实击杀后无死亡记录');
            return '本地误杀→回滚存活且清死亡记录→真实击杀正常移出';
        } finally { m.dispose(); }
    });

    await check('R3 OnlineBattle：有本地意图在途时暂存旧 seq 快照，ack 后丢弃旧快照；空闲时新快照正常应用', () => {
        const ob = new OnlineBattle();
        ob.ws = { readyState: 1, send() {} };
        ob.connected = true;
        const applied = [], rejected = [], acked = [];
        ob.callbacks.onAuthoritySnapshot = (d) => applied.push(d);
        ob.callbacks.onIntentRejected = (d) => rejected.push(d);
        ob.callbacks.onIntentAck = (d) => acked.push(d);
        const snapshot = (seq, reason) => ({ type: 'authority_snapshot', data: { seq, reason: reason || 'sync', snapshot: { save: { marker: seq }, meta: { seq } } } });
        // 空闲时：快照立即应用
        ob._handleMessage(snapshot(10));
        assert(applied.length === 1 && applied[0].seq === 10, '空闲时应立即应用快照');
        // 发送移动意图（在途）→ 收到旧 seq 快照（服务端处理移动前生成）→ 不得立即应用（否则回退 axe 坐标）
        ob.sendIntent({ type: 'move', from: { row: 14, col: 22 }, to: { row: 14, col: 23 } });
        assert(ob._pendingIntents.length === 1, 'sendIntent 应记录在途意图');
        ob._handleMessage(snapshot(11, 'turn'));
        assert(applied.length === 1, '在途意图期间收到的旧快照不应立即应用到棋盘');
        // 随后 ack 确认移动（seq 12）→ 旧快照 seq 11 < lastAckSeq 12，丢弃
        ob._handleMessage({ type: 'intent_ack', data: { seq: 12, intentType: 'move', accepted: { pieceId: 'axe', from: { row: 14, col: 22 }, to: { row: 14, col: 23 } } } });
        assert(acked.length === 1 && ob._pendingIntents.length === 0, 'ack 未清在途意图');
        assert(applied.length === 1, '旧 seq 快照在 ack 后仍被应用（会回退已确认移动）: ' + q(applied.map(a => a.seq)));
        // 空闲后新快照（seq 13）正常应用
        ob._handleMessage(snapshot(13, 'turn'));
        assert(applied.length === 2 && applied[1].seq === 13, '新快照未正常应用: ' + q(applied.map(a => a.seq)));
        // 被拒场景：在途 + 旧快照 → intent_rejected；拒绝快照随后到达并应用（回滚正确）
        ob.sendIntent({ type: 'attack', from: { row: 14, col: 23 }, target: { row: 14, col: 24 } });
        ob._handleMessage(snapshot(14, 'reject'));
        assert(applied.length === 2, '在途期间 reject 快照不应先于 intent_rejected 应用');
        ob._handleMessage({ type: 'intent_rejected', data: { seq: 14, code: 'no_piece', error: '该格没有你的单位', meta: { seq: 14 }, snapshot: { save: { marker: 'reject14' }, meta: { seq: 14 } } } });
        assert(rejected.length === 1 && rejected[0].code === 'no_piece', 'intent_rejected 回调未触发');
        assert(ob._pendingIntents.length === 0, 'rejected 未清在途意图');
        assert(applied.length === 3 && applied[2].seq === 14, '拒绝后的权威快照未应用: ' + q(applied.map(a => a.seq)));
        return `in-flight 暂存→ack 清空丢弃旧 seq11；新 seq13 应用；reject seq14 应用`;
    });

    console.log('\n' + '-'.repeat(72));
    console.log(`在线死亡/火攻/回滚回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
