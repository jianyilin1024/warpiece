#!/usr/bin/env node
/**
 * bugfix_online_shield_visual_test.js — 2026-12-23 公共 BUG 板 turn93 在线回归（无头 + 真实规则管理器）
 *
 * 覆盖：
 *  1. b93d 盾血 NaN：
 *     - 真实浏览器 GAME_CONFIG.BATTLE 只有小写 {shieldDamage,axeExtraDamage}（data_loader 覆盖）时，
 *       斧兵破盾加成不得变成 undefined→NaN；battle_manager.attackShieldAtPosition 盾血有限且正确（16→10）；
 *       缺 config / damage 非数时同样不产生 NaN。
 *     - 旧版 NaN/null 盾血存档反序列化归一（满盾兜底、clamp），血条宽度永不为 NaN%。
 *     - 无 DOM/无头调用 battle_manager.updateShieldHealthBar / updateShieldDestroyedVisuals 不抛错。
 *  2. xmr8 盾条即时/破盾与保护范围立即失效（防守方客户端收 attack 事件）：
 *     - 事件带 shieldBearerId/shieldHealth/shieldMode/shieldDestroyed/shieldDamage：
 *       扣盾 → 本级立即更新盾血、保持立盾与保护范围；
 *       盾血 0/destroyed → 立即 shield=null/mode=broken/移 impact_resistance/保护范围与指示器清零，
 *       无需等下一回合快照；纯打盾（targetId=null）与打被保护友军（本体 0 伤）两条路径均生效。
 *     - 非有限 shieldHealth（旧服务端/坏事件）不得写成 NaN；旧服务端无盾字段事件保持兼容。
 *  3. 攻击端 shield 广播/服务端重放闭环（依赖 attack_manager 的盾事件扩展）：
 *     - 本地斧兵打盾产生 attack intent；权威端重放发出带盾字段的 attack 事件；
 *       防守方收到即看到盾 16→10；盾 4 时再击 → 破盾（shield=null/broken/保护范围失效/溢出伤害命中本体）。
 *  4. 467n 轻骑兵双武器：UnitRenderer 只画当前 cavalryMode 对应武器：
 *     - melee → 弯刀 overlay、无弓；archer → 弓 overlay（按朝向旋转）、弯刀不渲染、bow-flash 静态隐藏；
 *     - 权威快照反序列化后的 archer 骑兵重绘仍只画弓（真实 467n 快照存在时一并校验）。
 *  5. xmr8 建筑本端即时渲染：在线布阵放置箭塔/军旗先本地预测落位并渲染（DOM .fortification 即出现）、
 *     再发 prepPlaceBuilding intent；重复快照/事件幂等（同一结构不重复建）。
 *
 * 用法：node tests/bugfix_online_shield_visual_test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');

const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const doc = g('document');
const UnitRenderer = g('UnitRenderer');
const OnlineSyncManager = g('OnlineSyncManager');
const HealthBarController = g('HealthBarController');
const BattleManager = g('BattleManager');
const Unit = g('Unit');

let passed = 0, failed = 0;
const pending = [];
function check(name, fn) {
    const task = (async () => {
        try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
        catch (e) { failed++; console.log(`  FAIL  ${name} — ${(e && e.message) ? e.message : e}`); }
    })();
    pending.push(task);
    return task;
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 建一局权威排兵布阵并放到战斗阶段；placements: [[pid,row,col,type,direction]] */
async function setupDeployment(placements, mapName = '完全平原.json') {
    const m = new AuthoritativeMatch({ mapName, mode: 'deployment' });
    for (const [pid, row, col, unitType, direction] of placements) {
        const r = await m.applyIntent(pid, { type: 'prepPlace', row, col, unitType, direction: direction || null });
        if (!r.ok) throw new Error(`prepPlace ${unitType} P${pid} (${row},${col}) 失败: ${r.code} ${r.error || ''}`);
    }
    // 3.0 军旗门禁：结束准备前双方各需一面军旗（直接落到营地旁合法格，避免占用测试坐标）
    const fm = m.game.fortificationManager;
    const mid = Math.floor(m.game.gridSizeX / 2);
    for (const pid of [1, 2]) {
        let placed = null;
        for (let r = 1; r < m.game.gridSizeY - 1 && !placed; r++) {
            const cols = pid === 1
                ? Array.from({ length: Math.max(0, mid - 5) }, (_, i) => i + 1)
                : Array.from({ length: Math.max(0, m.game.gridSizeX - mid - 5) }, (_, i) => mid + 4 + i);
            for (const c of cols) {
                if (fm._validatePlacement('banner', pid, r, c, 'horizontal').ok) {
                    placed = fm.placeDeploymentBuilding('banner', r, c, pid, 'horizontal');
                    break;
                }
            }
        }
        if (!placed || !placed.ok) throw new Error('布阵前置：放置军旗失败 P' + pid);
    }
    const s1 = await m.applyIntent(1, { type: 'prepSkip' });
    const s2 = await m.applyIntent(2, { type: 'prepSkip' });
    assert(s1.ok && s2.ok, `prepSkip 失败: ${q({ s1, s2 }).slice(0, 300)}`);
    assert(!m.isPreparationPhase, '未进入战斗阶段');
    if (m.game.fogOfWarManager) m.game.fogOfWarManager.fogEnabled = false;
    return m;
}
function gridAt(m, row, col) { return m.game.grid[row] && m.game.grid[row][col]; }

/** 构造“防守方客户端”视图：真实规则管理器 + 可收 attack 事件 */
function makeDefenderView(m) {
    const def = m.game;
    def.isOnlineMode = true;
    def.authorityMode = true;
    def.onlinePlayerId = 1;
    def.onlineBattle = { connected: true, sendIntent() {} };
    def.onlineSync = new OnlineSyncManager(def);
    return def;
}

(async () => {
    console.log('\n在线盾兵 NaN / 盾状态即时同步 / 骑兵视觉 / 建筑本地渲染回归（turn93）');
    console.log('='.repeat(78));

    /* ══════════ 1. b93d：盾血 NaN 根因与防御 ══════════ */
    await check('N1 浏览器 GAME_CONFIG 只有小写 shieldDamage 时：斧兵破盾加成不产生 NaN（盾 16→10）', async () => {
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        const G = g('GAME_CONFIG');
        const savedBattle = G.BATTLE;
        try {
            const sb = gridAt(m, 14, 24);
            const er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok && sb.shield && sb.shield.health === 16, '立盾失败: ' + q(er).slice(0, 200));
            // 真实浏览器形态：data_loader 覆盖后只有小写键（旧实现 GAME_CONFIG.BATTLE.SHIELD_DAMAGE === undefined → 16+undefined-6=NaN）
            G.BATTLE = { shieldDamage: 4, axeExtraDamage: 4 };
            const attacker = { type: 'axe_warrior', player: 2, row: 14, col: 25 };
            const r1 = m.game.battleManager.attackShieldAtPosition(14, 24, 8, attacker);
            assert(Number.isFinite(sb.shield.health), '盾血变成非有限值: ' + q(sb.shield));
            assert(sb.shield.health === 10 && r1.shieldDamage === 6 && sb.health === 16,
                `斧击盾应 16→10（8+4-6=6）、本体 16 不变: ${q({ sh: sb.shield.health, dmg: r1.shieldDamage, hp: sb.health })}`);
            // 缺 BATTLE 配置 → 兜底 4，仍非 NaN
            G.BATTLE = {};
            const r2 = m.game.battleManager.attackShieldAtPosition(14, 24, 8, attacker);
            assert(sb.shield.health === 4 && r2.shieldDamage === 6, '缺配置应兜底 +4：' + q({ sh: sb.shield.health, r2 }));
            // damage 非数（旧调用方传 undefined）→ 不得 NaN；护盾甲 6 完全吸收
            G.BATTLE = { shieldDamage: 4, axeExtraDamage: 4 };
            sb.shield.health = 16;
            const r3 = m.game.battleManager.attackShieldAtPosition(14, 24, undefined, { type: 'archer', player: 2, row: 14, col: 25 });
            assert(Number.isFinite(sb.shield.health) && sb.shield.health === 16 && r3.shieldDamage === 0,
                'undefined 伤害不得写 NaN: ' + q({ sh: sb.shield.health, r3 }));
            // 无 DOM/无头下两个视觉收尾不抛错
            m.game.battleManager.updateShieldHealthBar(sb);
            return '小写配置: 16→10→4（-6/击）；{} 兜底 +4；undefined 伤害 0 伤且盾仍 16；无 DOM 不抛错';
        } finally { G.BATTLE = savedBattle; m.dispose(); }
    });

    await check('N2 旧版 NaN/null 盾血读档/快照归一：null/NaN→满盾 16、超界 clamp、正常值保留', async () => {
        const m = new AuthoritativeMatch({ mapName: '经典迷宫1.json', mode: 'deployment' });
        try {
            const base = { id: 'legacy_sb', name: '盾兵', player: 1, row: 20, col: 24, type: 'shield_bearer', health: 16, maxHealth: 16, shieldMode: 'erected', shieldBroken: false };
            const cases = [
                [{ health: null, maxHealth: 16, armor: 6, durability: null }, 16],
                [{ health: NaN, maxHealth: 16, armor: 6 }, 16],
                [{ health: 7, maxHealth: 16, armor: 6 }, 7],
                [{ health: 99, maxHealth: 16, armor: 6 }, 16],
                [{ health: -3, maxHealth: 16, armor: 6 }, 0]
            ];
            for (const [sh, want] of cases) {
                const p = m.game.saveManager.deserializePiece({ ...base, shield: sh });
                assert(p.shield && Number.isFinite(p.shield.health) && p.shield.health === want,
                    `盾血 ${q(sh.health)} 归一应为 ${want}，实际 ${q(p.shield && p.shield.health)}`);
            }
            const noShield = m.game.saveManager.deserializePiece({ ...base, shield: null });
            assert(noShield.shield === null, 'shield=null 应保持 null');
            return 'null/NaN→16；7→7；99→16；-3→0；真实 467n/b93d 旧快照 null 不再传播 NaN';
        } finally { m.dispose(); }
    });

    await check('N3 HealthBarController：盾血 NaN/null 时盾条宽度为有限值（100%），正常值按比例', () => {
        const hb = new HealthBarController({});
        const mkPiece = (shield) => ({
            type: 'shield_bearer', player: 1, health: 16, maxHealth: 16, shield, armor: null,
            getMaxHealth() { return 16; }
        });
        const run = (shield) => {
            // 无头 DOM 桩 querySelector 返回 null：手工搭最小血条结构（含 shield-bar/shield-bar-fill）
            const makeBox = (cls) => ({
                className: cls, style: {}, children: [],
                appendChild(c) { this.children.push(c); return c; }
            });
            const shieldFill = makeBox('shield-bar-fill');
            const shieldBar = makeBox('shield-bar');
            const healthFill = makeBox('health-bar-fill');
            const tempFill = makeBox('temp-health-bar-fill');
            const healthBar = makeBox('health-bar');
            healthBar.querySelector = (sel) => ({
                '.health-bar-fill': healthFill, '.temp-health-bar-fill': tempFill,
                '.shield-bar': shieldBar, '.shield-bar-fill': shieldFill
            }[sel] || null);
            const el = makeBox('piece');
            el.classList = { contains: () => false };
            el.querySelector = (sel) => ({
                '.health-bar': healthBar, '.armor-bar': null
            }[sel] || null);
            hb.updateUnitHealthBar(el, mkPiece(shield));
            return { width: shieldFill.style.width, display: shieldBar.style.display };
        };
        const bad = run({ health: NaN, maxHealth: 16, armor: 6 });
        assert(bad.width === '100%' && !/NaN/.test(bad.width), 'NaN 盾血血条宽度应为 100% 而非 NaN: ' + q(bad));
        const nul = run({ health: null, maxHealth: 16, armor: 6 });
        assert(nul.width === '100%' && !/NaN/.test(nul.width), 'null 盾血血条应为 100%: ' + q(nul));
        const mid = run({ health: 10, maxHealth: 16, armor: 6 });
        assert(mid.width === '62.5%' && mid.display === 'block', '10/16 应 62.5%: ' + q(mid));
        return 'NaN→100%；null→100%；10/16→62.5%';
    });

    /* ══════════ 2. xmr8：防守方收到 attack 事件即时同步盾状态 ══════════ */
    await check('S1 防守客户端收 attack(打盾)：盾 16→10 即时生效、保持立盾与 3 格保护范围（不等快照）', async () => {
        // P1 盾兵 (14,24) 朝右（保护 14,24 / 13,24 / 15,24），P1 友军站 (13,24) 受保护；P2 斧兵 (14,25)
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [1, 13, 24, 'sword_warrior', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const def = makeDefenderView(m);
            const sb = gridAt(m, 14, 24);
            const er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok, '立盾失败');
            def.shieldBearerManager.updateAllShieldBearersProtectionRange();
            const atkPos = { row: 14, col: 25, player: 2 };
            assert(def.battleManager.checkShieldProtectionAtPosition(13, 24, atkPos) === sb, '前置：友军应受盾保护');
            const ind0 = def.shieldBearerManager.protectionIndicators.length;
            assert(ind0 === 3, '前置：保护范围指示器应 3 个，实际 ' + ind0);
            // 权威 attack 事件：目标格为空保护格 / 纯打盾（targetId=null），盾 16→10
            def.onlineSync.receive('attack', {
                targetId: null, damage: 0, remainingHealth: 16,
                attackerId: 'axe_p2', attackerRow: 14, attackerCol: 25, targetRow: 14, targetCol: 24,
                shieldBearerId: sb.id, shieldDamage: 6, shieldHealth: 10, shieldMode: 'erected', shieldDestroyed: false
            });
            assert(sb.shield && sb.shield.health === 10, '收到事件后盾血应即时 10（旧实现无处理→仍 16）: ' + q(sb.shield));
            assert(sb.shieldMode === 'erected' && !sb.shieldBroken && sb.health === 16, '未破盾时本体 16/模式 erected 应保持: ' + q({ m: sb.shieldMode, b: sb.shieldBroken, hp: sb.health }));
            assert(def.battleManager.checkShieldProtectionAtPosition(13, 24, atkPos) === sb, '未破盾时保护范围应仍生效');
            assert(def.shieldBearerManager.protectionIndicators.length === 3, '未破盾时 3 个指示器应保留: ' + def.shieldBearerManager.protectionIndicators.length);
            return '即时 16→10，保护范围/指示器保持 3 格；未等任何快照';
        } finally { m.dispose(); }
    });

    await check('S2 盾血 0/destroyed 事件：立即破盾（shield=null/broken/移减伤/保护范围与指示器清零），不等下一回合', async () => {
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [1, 13, 24, 'sword_warrior', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const def = makeDefenderView(m);
            const sb = gridAt(m, 14, 24);
            const er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok, '立盾失败');
            def.shieldBearerManager.updateAllShieldBearersProtectionRange();
            const atkPos = { row: 14, col: 25, player: 2 };
            assert(def.battleManager.checkShieldProtectionAtPosition(13, 24, atkPos) === sb, '前置：友军应受盾保护');
            assert(def.shieldBearerManager.protectionIndicators.length === 3, '前置：指示器 3 个');
            // 破盾事件（盾血归零，本体未死）
            def.onlineSync.receive('attack', {
                targetId: null, damage: 0, remainingHealth: 16,
                attackerId: 'axe_p2', attackerRow: 14, attackerCol: 25, targetRow: 14, targetCol: 24,
                shieldBearerId: sb.id, shieldDamage: 10, shieldHealth: 0, shieldMode: 'broken', shieldDestroyed: true
            });
            assert(sb.shield === null && sb.shieldMode === 'broken' && sb.shieldBroken === true,
                '破盾应立即清盾: ' + q({ sh: sb.shield, mode: sb.shieldMode, broken: sb.shieldBroken }));
            assert(sb.health === 16 && !sb.isDead && def.unitRegistry.getById(sb.id) === sb, '盾兵本体应仍存活 16 血');
            assert(!sb.statuses || !sb.statuses.has('impact_resistance'), '破盾后应移除冲击减伤状态: ' + q(sb.statuses && Array.from(sb.statuses.keys())));
            assert(def.shieldBearerManager.getProtectionRange(sb).length === 0, '破盾后保护范围应立刻为空');
            assert(def.battleManager.checkShieldProtectionAtPosition(13, 24, atkPos) === null, '破盾后友军格不再受盾保护');
            assert(def.shieldBearerManager.protectionIndicators.length === 0, '破盾后保护范围指示器应立即清 0，实际 ' + def.shieldBearerManager.protectionIndicators.length);
            return '事件到达即 shield=null/mode=broken/无 impact_resistance/保护范围 0 格/指示器 0；本体 16 存活';
        } finally { m.dispose(); }
    });

    await check('S3 打被保护友军（本体 0 伤）与打盾兵本体（带溢出伤）两路：盾先落、本体血同时正确', async () => {
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [1, 13, 24, 'sword_warrior', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const def = makeDefenderView(m);
            const sb = gridAt(m, 14, 24);
            const ally = gridAt(m, 13, 24);
            const er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok, '立盾失败');
            const allyHp0 = ally.health;
            // 路径 A：打被保护友军（targetId=友军，0 伤，盾吸收）
            def.onlineSync.receive('attack', {
                targetId: ally.id, damage: 0, remainingHealth: allyHp0, armorDurability: 10,
                attackerId: 'atk', attackerRow: 14, attackerCol: 25, targetRow: 13, targetCol: 24,
                shieldBearerId: sb.id, shieldDamage: 12, shieldHealth: 4, shieldMode: 'erected', shieldDestroyed: false
            });
            assert(ally.health === allyHp0, '友军本体应 0 伤保持 ' + allyHp0 + '，实际 ' + ally.health);
            assert(sb.shield && sb.shield.health === 4 && sb.shieldMode === 'erected', '友军被保护命中应即时扣盾 16→4: ' + q(sb.shield));
            // 路径 B：斧击盾兵本体、盾 4 血被打空并溢出 2 伤到本体
            const hpBefore = sb.health;
            def.onlineSync.receive('attack', {
                targetId: sb.id, damage: 2, remainingHealth: hpBefore - 2, armorDurability: 10,
                attackerId: 'atk', attackerRow: 14, attackerCol: 25, targetRow: 14, targetCol: 24,
                shieldBearerId: sb.id, shieldDamage: 4, shieldHealth: 0, shieldMode: 'broken', shieldDestroyed: true
            });
            assert(sb.health === hpBefore - 2, '溢出 2 伤应命中本体: ' + hpBefore + '→' + sb.health);
            assert(sb.shield === null && sb.shieldMode === 'broken' && sb.shieldBroken === true, '应立即破盾');
            assert(def.shieldBearerManager.getProtectionRange(sb).length === 0, '保护范围立即为空');
            return `友军 0 伤/盾→4；本体 ${hpBefore}→${sb.health} 且破盾/范围清零`;
        } finally { m.dispose(); }
    });

    await check('S4 健壮性：shieldHealth=null/NaN 不写 NaN（按 0 破盾）；旧服务端无盾字段事件仍可同步本体伤害', async () => {
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const def = makeDefenderView(m);
            const sb = gridAt(m, 14, 24);
            await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            def.onlineSync.receive('attack', {
                targetId: null, damage: 0, remainingHealth: 16,
                attackerId: 'atk', attackerRow: 14, attackerCol: 25, targetRow: 14, targetCol: 24,
                shieldBearerId: sb.id, shieldDamage: 6, shieldHealth: null, shieldMode: 'erected', shieldDestroyed: false
            });
            assert(sb.shield === null && sb.shieldMode === 'broken' && sb.shieldBroken === true, '非有限盾血应按 0 立即破盾，不得留下 NaN: ' + q(sb.shield));
            // 旧服务端事件（无盾字段）仍按原逻辑同步本体血
            const target = gridAt(m, 14, 25);
            const tx = new Unit(2, 14, 25, 'axe_warrior');
            tx.id = 'legacy_target'; tx.health = 12; tx.maxHealth = 12; tx.armor = null;
            def.grid[14][25] = tx; def.unitRegistry.add(tx); def.playerManager.players[2].units.push(tx);
            def.onlineSync.receive('attack', { targetId: tx.id, remainingHealth: 7, damage: 5, attackerRow: 14, attackerCol: 24, targetRow: 14, targetCol: 25 });
            assert(tx.health === 7, '旧格式 attack 事件应更新本体血 12→7，实际 ' + tx.health);
            return 'null 盾血→立即破盾（无 NaN）；无盾字段旧事件伤害 12→7 正常';
        } finally { m.dispose(); }
    });

    /* ══════════ 3. 攻击端 → 权威端 → 防守端 闭环（依赖 attack_manager 盾事件扩展） ══════════ */
    await check('A1 斧兵打盾：本地产生 attack intent；权威重放广播带盾字段事件；防守方收事件即 16→10；再击破盾', async () => {
        // P1 盾兵 (14,24) 朝右；P2 斧兵 (14,25) 朝左（正对盾兵本体）；P1 先手 → 立盾 → 结束回合给 P2
        const m = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
        try {
            const sb = gridAt(m, 14, 24);
            const axe = gridAt(m, 14, 25);
            let er = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
            assert(er.ok, '立盾失败');
            let et = await m.applyIntent(1, { type: 'endTurn' });
            assert(et.ok && m.currentPlayerId === 2, 'P1 endTurn 失败');
            // —— 攻击方（本地客户端）预测：复用同一局 game 作为“本地规则”，只收集 intent ——
            m.game.isOnlineMode = true;
            m.game.authorityMode = true;
            m.game.onlinePlayerId = 2;
            m.game.onlineBattle = { connected: true, sendIntent(i) { sent.push(i); } };
            m.game.onlineSync = new OnlineSyncManager(m.game);
            const sent = [];
            m.game.playerManager.currentPlayerId = 2;
            const atkRes = m.game.attackManager.executeAttack(axe, [{ row: 14, col: 24 }], { baseDamage: 8, axeWarriorAttack: true });
            await sleep(30);
            const hit0 = atkRes.hits && atkRes.hits[0];
            assert(hit0 && hit0.entityType === 'unit' || hit0 && hit0.shieldInfo, '本地预测应命中盾: ' + q(hit0).slice(0, 200));
            assert(Number.isFinite(sb.shield.health) && sb.shield.health === 10, '本地预测盾应 16→10 且有限: ' + q(sb.shield));
            const atkIntent = sent.find(i => i && i.type === 'attack');
            assert(atkIntent && atkIntent.from.row === 14 && atkIntent.from.col === 25 && atkIntent.target.row === 14 && atkIntent.target.col === 24,
                '盾被完全吸收/命中盾时未上报 attack intent（旧实现根本不发）: ' + q(sent));
            // —— 权威端重放：用同一规则重放该 intent（还原到攻击前状态：新建一局） ——
            const m2 = await setupDeployment([[1, 14, 24, 'shield_bearer', 'right'], [2, 14, 25, 'axe_warrior', 'left']]);
            try {
                const sb2 = gridAt(m2, 14, 24);
                await m2.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 24 }, mode: 'erected' });
                await m2.applyIntent(1, { type: 'endTurn' });
                const res1 = await m2.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
                assert(res1.ok, '权威端重放打盾被拒: ' + q({ code: res1.code, err: res1.error }));
                assert(sb2.shield && sb2.shield.health === 10, '权威端盾应 16→10: ' + q(sb2.shield));
                const ev1 = (res1.events || []).find(e => e.op === 'attack' && e.data && e.data.shieldBearerId === sb2.id);
                assert(ev1, '权威端未广播带 shieldBearerId 的 attack 事件（对手无法即时同步）: ' + q((res1.events || []).map(e => e.op)));
                assert(ev1.data.shieldHealth === 10 && ev1.data.shieldMode === 'erected' && ev1.data.shieldDestroyed === false,
                    '攻击事件盾字段不对: ' + q(ev1.data).slice(0, 300));
                // —— 防守方客户端（独立权威局作真实规则载体）收事件 ——
                const mDef = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
                try {
                    const def = makeDefenderView(mDef);
                    const sbD = new Unit(1, 14, 24, 'shield_bearer');
                    // 与权威端/事件同一单位 id（真实对局两端单位 id 一致）
                    sbD.id = sb2.id; sbD.direction = 'right'; sbD.shieldMode = 'erected';
                    sbD.shield = { health: 16, maxHealth: 16, armor: 6, durability: null };
                    def.grid[14][24] = sbD; def.unitRegistry.add(sbD); def.playerManager.players[1].units.push(sbD);
                    def.shieldBearerManager.updateAllShieldBearersProtectionRange();
                    assert(def.shieldBearerManager.protectionIndicators.length === 3, '防守端前置指示器应 3');
                    def.onlineSync.receive(ev1.op, ev1.data);
                    assert(sbD.shield && sbD.shield.health === 10 && sbD.shieldMode === 'erected', '防守端未即时同步盾 10: ' + q(sbD.shield));
                    // 第二次重击：盾 4 血 → 破盾 + 溢出 2 伤命中本体
                    sb2.shield.health = 4;
                    m2.game.axeWarriorManager.usedThisTurn.clear();
                    m2.game.playerManager.attackedUnits = new Set();
                    const res2 = await m2.applyIntent(2, { type: 'attack', from: { row: 14, col: 25 }, target: { row: 14, col: 24 } });
                    assert(res2.ok, '权威端第二次打盾被拒: ' + q({ code: res2.code, err: res2.error }));
                    assert(sb2.shield === null && sb2.shieldMode === 'broken' && sb2.shieldBroken === true, '权威端应已破盾: ' + q({ sh: sb2.shield, m: sb2.shieldMode }));
                    const ev2 = (res2.events || []).find(e => e.op === 'attack' && e.data && e.data.shieldBearerId === sb2.id);
                    assert(ev2 && ev2.data.shieldDestroyed === true && ev2.data.shieldHealth === 0, '破盾事件字段不对: ' + q(ev2 && ev2.data).slice(0, 300));
                    def.onlineSync.receive(ev2.op, ev2.data);
                    assert(sbD.shield === null && sbD.shieldMode === 'broken' && sbD.shieldBroken === true, '防守端收破盾事件未立即清盾: ' + q({ sh: sbD.shield, m: sbD.shieldMode }));
                    assert(def.shieldBearerManager.getProtectionRange(sbD).length === 0 && def.shieldBearerManager.protectionIndicators.length === 0,
                        '防守端破盾后保护范围/指示器未立即清: ' + q({ rg: def.shieldBearerManager.getProtectionRange(sbD).length, ind: def.shieldBearerManager.protectionIndicators.length }));
                    assert(sbD.health === 14, '防守端溢出 2 伤应命中本体 16→14，实际 ' + sbD.health);
                    return `intent=${atkIntent.type}@(14,25)→(14,24)；权威盾 16→10→破盾；防守端即时 16→10→broken/范围 0/本体 14`;
                } finally { mDef.dispose(); }
            } finally { m2.dispose(); }
        } finally { m.dispose(); }
    });

    /* ══════════ 4. 467n：轻骑兵按模式只渲染一件武器 ══════════ */
    const renderUnit = (unitData, player = 2) => {
        const el = doc.createElement('div');
        UnitRenderer.render(el, unitData, player);
        return el;
    };
    const childByClass = (el, cls) => (el.children || []).find(c => c && c.className === cls) || null;

    await check('C1 UnitRenderer：melee 只画弯刀；archer 只画弓（按朝向旋转），弯刀不出现、bow-flash 静态隐藏', () => {
        const melee = renderUnit({ type: 'cavalry', player: 2, direction: 'right', cavalryMode: 'melee' });
        const mOverlay = childByClass(melee, 'weapon-overlay');
        const mBow = childByClass(melee, 'bow-flash');
        assert(mOverlay && /machete\.png/.test(mOverlay.style.backgroundImage), 'melee 应画 machete overlay: ' + (mOverlay && mOverlay.style.backgroundImage));
        assert(!/bow_flash/.test(mOverlay.style.backgroundImage), 'melee overlay 不应是弓图');
        assert(mBow && mBow.style.display === 'none', 'melee 的 bow-flash 应隐藏: ' + (mBow && mBow.style.display));
        assert(melee.dataset.cavalryMode === 'melee', 'melee 应标 data-cavalry-mode=melee');

        for (const [dir, deg] of [['up', 270], ['left', 180], ['down', 90], ['right', 0]]) {
            const archer = renderUnit({ type: 'cavalry', player: 2, direction: dir, cavalryMode: 'archer' });
            const overlay = childByClass(archer, 'weapon-overlay');
            assert(overlay && /bow_flash_0\.png/.test(overlay.style.backgroundImage), `archer(${dir}) overlay 应为弓图: ` + (overlay && overlay.style.backgroundImage));
            assert(!/machete\.png/.test(overlay.style.backgroundImage), `archer(${dir}) 不应再画弯刀（旧实现永远 machete）`);
            assert(overlay.style.transform === `rotate(${deg}deg)`, `archer(${dir}) 弓朝向应为 rotate(${deg}deg)，实际 ${q(overlay.style.transform)}`);
            const bow = childByClass(archer, 'bow-flash');
            assert(bow && bow.style.display === 'none', `archer(${dir}) 的 bow-flash 静态必须隐藏（避免刀+弓/双弓同时渲染）`);
            assert(archer.dataset.cavalryMode === 'archer', 'archer 应标 data-cavalry-mode=archer');
        }
        return 'melee=machete only；archer=bow overlay（right0/down90/left180/up270），无 machete、bow-flash 隐藏';
    });

    await check('C2 权威快照反序列化后重绘：archer 骑兵仍只画弓、melee 只画弯刀（跨回合不双武器）', async () => {
        const m = new AuthoritativeMatch({ mapName: '经典迷宫1.json', mode: 'deployment' });
        try {
            const mk = (id, row, col, mode) => ({
                id, name: '测试骑兵', player: 2, row, col, type: 'cavalry', health: 12, maxHealth: 12,
                attackPower: mode === 'archer' ? 6 : 8, direction: 'left', cavalryMode: mode, occupiedCells: [{ row, col }]
            });
            const a = m.game.saveManager.deserializePiece(mk('c_archer', 21, 25, 'archer'));
            const b = m.game.saveManager.deserializePiece(mk('c_melee', 13, 26, 'melee'));
            assert(a.cavalryMode === 'archer' && b.cavalryMode === 'melee', '反序列化模式丢失: ' + q({ a: a.cavalryMode, b: b.cavalryMode }));
            const aEl = renderUnit(a, 2);
            const aOv = childByClass(aEl, 'weapon-overlay');
            assert(aOv && /bow_flash_0\.png/.test(aOv.style.backgroundImage) && !/machete/.test(aOv.style.backgroundImage), '快照重绘 archer 骑兵应是弓 overlay: ' + q(aOv && aOv.style.backgroundImage));
            const bEl = renderUnit(b, 2);
            const bOv = childByClass(bEl, 'weapon-overlay');
            assert(bOv && /machete\.png/.test(bOv.style.backgroundImage) && !/bow_flash/.test(bOv.style.backgroundImage), '快照重绘 melee 骑兵应是弯刀 overlay: ' + q(bOv && bOv.style.backgroundImage));
            // 若仓库存在真实 467n 快照：用其 archer 骑兵与 melee 骑兵校验
            const snapFile = path.join(__dirname, '..', '.out', 'qa', 'bugs-turn93', 'bug-20261223-071011-467n.json');
            let realNote = '（无真实 467n 快照文件，跳过实盘样本）';
            if (fs.existsSync(snapFile)) {
                const j = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
                const pieces = (j.bug.snapshot.save && j.bug.snapshot.save.pieces) || [];
                const archerPd = pieces.find(p => p.type === 'cavalry' && p.cavalryMode === 'archer');
                const meleePd = pieces.find(p => p.type === 'cavalry' && p.cavalryMode === 'melee');
                assert(archerPd && meleePd, '467n 快照缺少 archer/melee 骑兵样本');
                const ca = m.game.saveManager.deserializePiece(archerPd);
                const cm = m.game.saveManager.deserializePiece(meleePd);
                const caEl = renderUnit(ca, ca.player), cmEl = renderUnit(cm, cm.player);
                const caOv = childByClass(caEl, 'weapon-overlay'), cmOv = childByClass(cmEl, 'weapon-overlay');
                assert(caOv && /bow_flash_0\.png/.test(caOv.style.backgroundImage) && !/machete/.test(caOv.style.backgroundImage), '467n 实盘 archer 骑兵重绘仍画弯刀: ' + q(caOv && caOv.style.backgroundImage));
                assert(cmOv && /machete\.png/.test(cmOv.style.backgroundImage), '467n 实盘 melee 骑兵重绘应为弯刀: ' + q(cmOv && cmOv.style.backgroundImage));
                realNote = `；467n 实盘：archer@${ca.row},${ca.col}(${ca.direction}) 仅弓 / melee@${cm.row},${cm.col} 仅刀`;
            }
            return '快照反序列化→重绘：archer=bow only / melee=machete only' + realNote;
        } finally { m.dispose(); }
    });

    /* ══════════ 5. xmr8：在线布阵建筑本端即时渲染 ══════════ */
    await check('B1 在线布阵放箭塔/军旗：先本地预测落位+渲染（.fortification 立即出现）再上报 intent；同 id 事件幂等', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const game = m.game;
            // 注意：AuthoritativeMatch 有独立沙箱（server/engine/sandbox.js 的 DOM 桩），DOM 断言要用它的 document
            const mdoc = H.globalValue(m.sandbox, 'document');
            game.isOnlineMode = true;
            game.authorityMode = true;
            game.onlinePlayerId = 2;
            game.isServerMode = false; // 模拟客户端页面：本地预测要渲染结构 DOM（服务端沙箱不渲染）
            game.playerManager.setPlayerStats(2, { actionPoints: 8, gold: 200, trainingPoints: 0 });
            const intents = [];
            game.onlineBattle = { connected: true, sendIntent(i) { intents.push(i); } };
            const fm = game.fortificationManager;
            const bm = game.buildingManager;
            // 找 P2 右半区可放箭塔的合法点（2x2 占格）
            const pick = (kind, dir) => {
                for (let r = 2; r < game.gridSizeY - 3; r++) for (let c = Math.floor(game.gridSizeX / 2) + 1; c < game.gridSizeX - 3; c++) {
                    if (fm._validatePlacement(kind, 2, r, c, dir).ok) return { r, c };
                }
                return null;
            };
            const gold0 = game.playerManager.getGold(2);
            const towerSpot = pick('arrow_tower', 'right');
            assert(towerSpot, '找不到合法箭塔落点');
            bm.deploymentBuildingDirection = 'right';
            const rTower = bm.placeDeploymentBuilding('arrow_tower', towerSpot.r, towerSpot.c, 2);
            assert(rTower && rTower.ok, '在线放箭塔本地预测失败: ' + q(rTower));
            const tower = game.grid[towerSpot.r][towerSpot.c];
            assert(tower && tower.isStructure && tower.type === 'arrow_tower', '本地预测未把箭塔落位到 grid: ' + q(tower && { t: tower.type, s: tower.isStructure }));
            const towerDom = mdoc.getElementById('fort-' + tower.id);
            // 无头 getElementById 桩会预建空对象，以 renderStructure 写入的 innerHTML（箭塔图/血条）为准
            assert(towerDom && /arrow_tower\.png/.test(towerDom.innerHTML || '') && /fort-hp/.test(towerDom.innerHTML || ''),
                '本地预测后未渲染箭塔 DOM: ' + q(towerDom && towerDom.innerHTML));
            const towerIntent = intents.find(i => i && i.type === 'prepPlaceBuilding' && i.buildingId === 'arrow_tower');
            assert(towerIntent && towerIntent.row === towerSpot.r && towerIntent.col === towerSpot.c, '未上报 prepPlaceBuilding intent: ' + q(intents));
            assert(game.playerManager.getGold(2) === gold0 - 12, '本地预测应扣箭塔 12 金: ' + gold0 + '→' + game.playerManager.getGold(2));
            // 军旗（免费）同样本端即时出现
            const bannerSpot = pick('banner', 'horizontal');
            assert(bannerSpot, '找不到合法军旗落点');
            bm.deploymentBuildingDirection = 'horizontal';
            const rBanner = bm.placeDeploymentBuilding('banner', bannerSpot.r, bannerSpot.c, 2);
            assert(rBanner && rBanner.ok, '在线放军旗本地预测失败: ' + q(rBanner));
            const banner = game.grid[bannerSpot.r][bannerSpot.c];
            assert(banner && banner.isStructure && banner.type === 'banner', '军旗未落位');
            const bannerDom = mdoc.getElementById('fort-' + banner.id);
            assert(bannerDom && /banner_horizontal_p2\.png/.test(bannerDom.innerHTML || ''), '军旗本地预测后未渲染 DOM: ' + q(bannerDom && bannerDom.innerHTML));
            assert(intents.some(i => i.type === 'prepPlaceBuilding' && i.buildingId === 'banner'), '军旗未上报 intent: ' + q(intents));
            // 服务端 prep_place_building 事件（若回给本端/重放）按 id 幂等：同一 id 不重复建/不改本地结构
            const beforeCount = fm.structures.size;
            fm.applyRemotePlacement({ id: tower.id, type: 'arrow_tower', player: 2, row: towerSpot.r, col: towerSpot.c, direction: 'right', cells: tower.cells });
            assert(fm.structures.size === beforeCount && game.grid[towerSpot.r][towerSpot.c] === tower, '重复 prep_place_building 事件不应重复建结构: ' + q({ beforeCount, after: fm.structures.size }));
            return `箭塔(${towerSpot.r},${towerSpot.c})/军旗(${bannerSpot.r},${bannerSpot.c}) 立即落位+DOM；扣金 ${gold0}→${game.playerManager.getGold(2)}；intents=${q(intents.map(i => i.buildingId))}`;
        } finally { m.dispose(); }
    });

    await Promise.all(pending);
    console.log('\n' + '-'.repeat(78));
    console.log(`在线盾兵/视觉/建筑回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
