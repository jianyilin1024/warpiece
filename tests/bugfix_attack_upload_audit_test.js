#!/usr/bin/env node
/**
 * bugfix_attack_upload_audit_test.js — 2026-12-23 在线权威攻击上传审计（turn96）
 *
 * 审计目标：本地有效果（生命/护甲耐久/盾/状态/基地/训练营/已攻击/资源）但没上传服务端的攻击路径。
 * 本文件锁定本轮修复的 3 类真实缺口 + 既有 0 伤逻辑：
 *   A. 基地/训练营：`AttackManager._processBaseHit` / `_processTrainingCampHit` 旧实现直接扣血，
 *      完全没有 broadcast('attack') → 客户端不产 attack intent、服务端从未重放；
 *      `_judge` 对无 targetUnit 的基地/训练营攻击只能靠 produced/AP/gold（无 AP 单位必被误拒）。
 *      修复：命中即广播带 targetRow/targetCol/targetKind/remainingHealth/damage 的 attack 事件；
 *      权威重放对基地/训练营造成同样伤害；`OnlineSyncManager._applyAttack` 按事件更新对手端
 *      基地/训练营/军旗城墙箭塔血量（旧实现 targetId=null 直接 return）。
 *   B. 投掷者民夫：`ThrowerManager` 三条分支（基地/训练营/单位）都不发 attack；单位分支还调用
 *      不存在的 `this.applyDamage`（直接 TypeError）；服务端 `_dispatchAttack` 无 thrower 分支。
 *      修复：统一走 `AttackManager.executeAttack`（真实护甲/盾/状态/死亡管线 + 广播）；
 *      权威端新增 thrower 分支：按阵型组/攻击范围/已用门禁重放、不扣 AP（与客户端规则一致）。
 *   C. 0 伤命中仍消耗护甲耐久：近战 6 伤打护甲 6 → 0 血伤但耐久 -1，必须发 intent 且被权威接受。
 *   D. 阵型自动攻击：验证随 move intent 在权威端重放（本地与权威一致；不额外发第二条 attack intent，
 *      避免“move 已重放 + attack 再重放”双倍伤害/拒绝抖动）。
 *
 * 用法：node tests/bugfix_attack_upload_audit_test.js
 */
'use strict';
const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');
const { sandbox } = H.boot();
const gv = expr => H.globalValue(sandbox, expr);
const OnlineSyncManager = gv('OnlineSyncManager');

let passed = 0, failed = 0;
const results = [];
async function check(name, fn) {
    try { const d = await fn(); passed++; results.push({ name, ok: true }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; results.push({ name, ok: false, error: e && e.message }); console.log('  FAIL  ' + name + ' — ' + (e && e.message ? e.message : e)); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

/* ───────── 通用夹具 ───────── */
function newStandard() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json' });
    const g = m.game;
    try { g.fogOfWarManager.fogEnabled = false; } catch (_) { /* ignore */ }
    g.playerManager.currentPlayerId = 1;
    g.playerManager.players[1].actionPoints = 8;
    return m;
}
function attachSync(g, sent) {
    g.isOnlineMode = true;
    g.authorityMode = true;
    g.onlineSync = new OnlineSyncManager(g);
    g.onlineBattle = { connected: true, sendIntent(i) { sent.push(i); } };
}
/** 用攻击前权威快照构造同 id 的“防守方客户端视图” */
function makeDefenderFrom(serverMatch) {
    const d = new AuthoritativeMatch({ mapName: '完全平原.json' });
    d.restoreState(serverMatch.snapshot());
    const dg = d.game;
    dg.isServerMode = false;
    dg.isOnlineMode = true;
    dg.authorityMode = true;
    dg.onlinePlayerId = 2;
    dg.onlineSync = new OnlineSyncManager(dg);
    dg.onlineBattle = { connected: true, sendIntent() {} };
    return d;
}
function plantNoAuto(g) {
    // 直接摆盘时暂挂 checkAllFormations，避免摆子顺序触发阵型自动攻击污染基线
    const fm = g.formationManager;
    const saved = fm.checkAllFormations;
    fm.checkAllFormations = () => {};
    return () => { fm.checkAllFormations = saved; };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
    console.log('\n在线权威攻击上传审计（base/camp · thrower · 0伤护甲 · 阵型重放）');
    console.log('='.repeat(78));

    /* ══════════ A1. 弓箭手打基地：意图/权威/事件/防守方显示全链路 ══════════ */
    await check('A1 弓箭手打基地：本地 128→125 并发 1 条 attack intent；权威接受同伤害、产出 attack 事件；防守方收事件即更新', async () => {
        // 客户端本地预测
        const c = newStandard();
        const cg = c.game;
        const archer = cg.placePiece(13, 41, 1, 'archer');
        archer.direction = 'right';
        const sent = [];
        attachSync(cg, sent);
        const base0 = cg.structureManager.getBase(2);
        const res = cg.attackManager.executeAttack(archer, [{ row: 13, col: 43 }], { baseDamage: 6, isRangedAttack: true, showVisualEffect: false });
        assert(res.hits[0] && res.hits[0].entityType === 'base', '本地未命中基地: ' + q(res.hits[0] && res.hits[0].entityType));
        assert(base0.health === 125 && base0.armor.durability === 2, `本地基地应 128→125/护甲3→2: ${q({ hp: base0.health, armor: base0.armor })}`);
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 13 && sent[0].from.col === 41 && sent[0].target.row === 13 && sent[0].target.col === 43,
            '基地命中未发 attack intent（旧实现 0 条）: ' + q(sent));

        // 权威端（同坐标摆位）
        const s = newStandard();
        const sg = s.game;
        const sa = sg.placePiece(13, 41, 1, 'archer');
        sa.direction = 'right';
        const base1 = sg.structureManager.getBase(2);
        const defender = makeDefenderFrom(s);
        const r = await s.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了基地攻击: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(base1.health === 125 && base1.armor.durability === 2, `权威基地应 128→125/护甲3→2: ${q({ hp: base1.health, armor: base1.armor })}`);
        assert(sg.playerManager.getActionPoints(1) === 7, '弓箭手基地攻击应扣 1 AP，实际 ' + sg.playerManager.getActionPoints(1));
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev, '权威重放未产出 attack 事件: ' + q((r.events || []).map(e => e.op)));
        assert(ev.data.targetId === null && ev.data.targetKind === 'base' && ev.data.targetRow === 13 && ev.data.targetCol === 43,
            'attack 事件缺基地定位字段: ' + q(ev.data));
        assert(ev.data.remainingHealth === 125 && ev.data.damage === 3 && ev.data.armorDurability === 2,
            'attack 事件基地血量/伤害/护甲不对: ' + q(ev.data));

        // 防守方视图：攻击前快照 → 收 attack 事件
        const db = defender.game.structureManager.getBase(2);
        assert(db.health === 128 && db.armor.durability === 3, '防守方基线应为 128/3');
        defender.game.onlineSync.receiveBatch(r.events);
        assert(db.health === 125 && db.armor.durability === 2, `防守方收事件后基地应即时 125/护甲2: ${q({ hp: db.health, armor: db.armor })}`);
        c.dispose(); s.dispose(); defender.dispose();
        return '本地 125/2 → intent → 权威 125/2 accepted(AP8→7) → attack 事件 → 防守方 125/2';
    });

    /* ══════════ A2. 弓箭手打训练营 ══════════ */
    await check('A2 弓箭手打训练营：本地 40→34 并发 intent；权威接受、产出 trainingCamp 事件；防守方即时 34', async () => {
        const c = newStandard();
        const cg = c.game;
        const archer = cg.placePiece(11, 35, 1, 'archer');
        archer.direction = 'right';
        const range = cg.archerManager.getAttackRange(archer);
        assert(range.length && range[0].kind === 'trainingCamp', '摆位应使弓箭手射程命中训练营: ' + q(range));
        const sent = [];
        attachSync(cg, sent);
        const camp0 = cg.structureManager.getTrainingCampAt(11, 37);
        assert(camp0 && camp0.health === 40, '训练营基线应为 40');
        cg.attackManager.executeAttack(archer, [{ row: 11, col: 37 }], { baseDamage: 6, isRangedAttack: true, showVisualEffect: false });
        assert(camp0.health === 34, '本地训练营应 40→34，实际 ' + camp0.health);
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].target.row === 11 && sent[0].target.col === 37,
            '训练营命中未发 attack intent: ' + q(sent));

        const s = newStandard();
        const sg = s.game;
        const sa = sg.placePiece(11, 35, 1, 'archer');
        sa.direction = 'right';
        const camp1 = sg.structureManager.getTrainingCampAt(11, 37);
        const defender = makeDefenderFrom(s);
        const r = await s.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了训练营攻击: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(camp1.health === 34, '权威训练营应 40→34，实际 ' + camp1.health);
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.targetKind === 'trainingCamp' && ev.data.targetId === null && ev.data.targetRow === 11 && ev.data.targetCol === 37,
            'attack 事件缺训练营定位字段: ' + q(ev && ev.data));
        assert(ev.data.remainingHealth === 34 && ev.data.damage === 6, '训练营事件伤害/剩余血量不对: ' + q(ev.data));
        const dc = defender.game.structureManager.getTrainingCampAt(11, 37);
        assert(dc && dc.health === 40, '防守方训练营基线应为 40');
        defender.game.onlineSync.receiveBatch(r.events);
        const dcAfter = defender.game.structureManager.getTrainingCampAt(11, 37);
        assert(dcAfter && dcAfter.health === 34, '防守方收事件后训练营应即时 34，实际 ' + (dcAfter && dcAfter.health));
        c.dispose(); s.dispose(); defender.dispose();
        return '本地 40→34 → intent → 权威 34 accepted → attack 事件(targetKind=trainingCamp) → 防守方 34';
    });

    /* ══════════ B1. 投掷者打单位：旧实现 TypeError + 不上传 ══════════ */
    await check('B1 投掷者打单位：performAttack 不再抛错、本地 40→34 并发 1 条 intent；权威接受(不扣 AP)、事件/防守方一致；同一组重复攻击被拒', async () => {
        function setupThrower() {
            const m = newStandard();
            const g = m.game;
            const restore = plantNoAuto(g);
            try {
                for (const [r, c] of [[4, 24], [4, 25], [6, 24], [6, 25]]) g.placePiece(r, c, 1, 'thrower_civilian');
                const t = g.placePiece(5, 28, 2, 'civilian');
                t.health = 40; t.maxHealth = 40;
            } finally { restore(); }
            g.throwerManager.checkThrowerFormations();
            return { m, g, target: g.unitRegistry.getAll().find(u => u.player === 2 && u.row === 5 && u.col === 28) };
        }
        // 客户端本地
        const c = setupThrower();
        const cg = c.g;
        const gid = [...cg.throwerManager.throwerGroups.keys()][0];
        assert(gid, '客户端未识别投掷者阵型');
        const group = cg.throwerManager.throwerGroups.get(gid);
        const sent = [];
        attachSync(cg, sent);
        let threw = null;
        try { cg.throwerManager.performAttack(5, 28, c.target, group, gid); } catch (e) { threw = e; }
        assert(!threw, '投掷者打单位仍抛错（旧实现 this.applyDamage is not a function）: ' + (threw && threw.message));
        assert(c.target.health === 34, '本地投掷者打单位应 40→34，实际 ' + c.target.health);
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 4 && sent[0].from.col === 24 && sent[0].target.row === 5 && sent[0].target.col === 28,
            '投掷者单位命中未发 attack intent / 起点不对: ' + q(sent));
        assert(cg.throwerManager.usedThisTurn.has(gid), '本地未标记投掷组已用');

        // 权威端
        const s = setupThrower();
        const sg = s.g;
        const defender = makeDefenderFrom(s.m);
        const apBefore = sg.playerManager.getActionPoints(1);
        const r = await s.m.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了投掷者攻击: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(s.target.health === 34, '权威目标应 40→34，实际 ' + s.target.health);
        assert(sg.playerManager.getActionPoints(1) === apBefore, `投掷者不扣 AP，实际 ${apBefore}→${sg.playerManager.getActionPoints(1)}`);
        assert(sg.throwerManager.usedThisTurn.has(gid), '权威端未标记投掷组已用: ' + q([...sg.throwerManager.usedThisTurn]));
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.targetId === s.target.id && ev.data.damage === 6 && ev.data.remainingHealth === 34,
            '投掷者 attack 事件不对: ' + q(ev && ev.data));
        const dtarget = defender.game.unitRegistry.getById(s.target.id);
        defender.game.onlineSync.receiveBatch(r.events);
        assert(dtarget.health === 34, '防守方收事件后目标应 34，实际 ' + dtarget.health);

        // 同组二次攻击：权威拒绝 illegal_attack，且不重复伤害/不扣 AP
        const r2 = await s.m.applyIntent(1, sent[0]);
        assert(r2.ok === false && r2.code === 'illegal_attack', '同组二次投掷应被拒 illegal_attack，实际 ' + q({ ok: r2.ok, code: r2.code }));
        assert(s.target.health === 34 && sg.playerManager.getActionPoints(1) === apBefore, '被拒后目标/AP 不应变化');
        c.m.dispose(); s.m.dispose(); defender.dispose();
        return `旧实现抛错→现 40→34；intent from(4,24)→(5,28)；权威 34/AP8→8/组已用；防守方 34；二次攻击 illegal_attack`;
    });

    /* ══════════ B2. 投掷者打训练营（旧：直接 damageTrainingCamp 无广播） ══════════ */
    await check('B2 投掷者打训练营：本地 40→34 并发 intent；权威重放 34 并产出 trainingCamp 事件；防守方即时 34', async () => {
        function setupCampThrower() {
            const m = newStandard();
            const g = m.game;
            const restore = plantNoAuto(g);
            try {
                // 上排 (11,35)(11,36)，下排 (13,35)(13,36)，中排留空 → 攻击范围 row12 cols27..44（含训练营 3 的 row12 cols37..39）
                for (const [r, c] of [[11, 35], [11, 36], [13, 35], [13, 36]]) g.placePiece(r, c, 1, 'thrower_civilian');
            } finally { restore(); }
            g.throwerManager.checkThrowerFormations();
            const gid = [...g.throwerManager.throwerGroups.keys()][0];
            const camp = g.structureManager.getTrainingCampAt(12, 38);
            return { m, g, gid, camp };
        }
        const c = setupCampThrower();
        assert(c.camp && c.camp.player === 2 && c.camp.health === 40, '训练营目标基线不对');
        const sent = [];
        attachSync(c.g, sent);
        c.g.throwerManager._resolveThrowerHit(12, 38, c.g.throwerManager.throwerGroups.get(c.gid), c.gid);
        assert(c.camp.health === 34, '本地训练营应 40→34，实际 ' + c.camp.health);
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 11 && sent[0].from.col === 35 && sent[0].target.row === 12 && sent[0].target.col === 38,
            '投掷者打训练营未发 intent / 坐标不对: ' + q(sent));

        const s = setupCampThrower();
        const defender = makeDefenderFrom(s.m);
        const r = await s.m.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了投掷者打训练营: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        const campAfter = s.g.structureManager.getTrainingCampAt(12, 38);
        assert(campAfter && campAfter.health === 34, '权威训练营应 34，实际 ' + (campAfter && campAfter.health));
        assert(s.g.playerManager.getActionPoints(1) === 8, '投掷者打训练营不应扣 AP');
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.targetKind === 'trainingCamp' && ev.data.remainingHealth === 34 && ev.data.damage === 6,
            '投掷者打训练营事件不对: ' + q(ev && ev.data));
        const dc = defender.game.structureManager.getTrainingCampAt(12, 38);
        defender.game.onlineSync.receiveBatch(r.events);
        assert(dc.health === 34, '防守方训练营应即时 34，实际 ' + dc.health);
        c.m.dispose(); s.m.dispose(); defender.dispose();
        return '本地 40→34；intent from(11,35)→(12,38)；权威 34/AP8→8；事件 targetKind=trainingCamp；防守方 34';
    });

    /* ══════════ B3. 投掷者打基地 ══════════ */
    await check('B3 投掷者打基地：本地 128→125（基地护甲 3）并发 intent；权威接受 125/护甲2；防守方即时 125', async () => {
        function setupBaseThrower() {
            const m = newStandard();
            const g = m.game;
            const restore = plantNoAuto(g);
            try {
                // 上排 (12,40)(12,41)，下排 (14,40)(14,41)，中排 row13 cols40,41 留空 → 攻击范围 row13 cols32..49（含 P2 基地 13,43..47）
                for (const [r, c] of [[12, 40], [12, 41], [14, 40], [14, 41]]) g.placePiece(r, c, 1, 'thrower_civilian');
            } finally { restore(); }
            g.throwerManager.checkThrowerFormations();
            const gid = [...g.throwerManager.throwerGroups.keys()][0];
            return { m, g, gid, base: g.structureManager.getBase(2) };
        }
        const c = setupBaseThrower();
        assert(c.base.health === 128 && c.base.armor.durability === 3, '基地基线 128/护甲3');
        const sent = [];
        attachSync(c.g, sent);
        c.g.throwerManager._resolveThrowerHit(13, 45, c.g.throwerManager.throwerGroups.get(c.gid), c.gid);
        assert(c.base.health === 125 && c.base.armor.durability === 2, `本地基地应 125/护甲2: ${q({ hp: c.base.health, armor: c.base.armor })}`);
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 12 && sent[0].from.col === 40 && sent[0].target.row === 13 && sent[0].target.col === 45,
            '投掷者打基地未发 intent / 坐标不对: ' + q(sent));

        const s = setupBaseThrower();
        const defender = makeDefenderFrom(s.m);
        const r = await s.m.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了投掷者打基地: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(s.base.health === 125 && s.base.armor.durability === 2, `权威基地应 125/护甲2: ${q({ hp: s.base.health, armor: s.base.armor })}`);
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.targetKind === 'base' && ev.data.remainingHealth === 125 && ev.data.damage === 3 && ev.data.armorDurability === 2,
            '投掷者打基地事件不对: ' + q(ev && ev.data));
        const db = defender.game.structureManager.getBase(2);
        defender.game.onlineSync.receiveBatch(r.events);
        assert(db.health === 125 && db.armor.durability === 2, `防守方基地应即时 125/护甲2: ${q({ hp: db.health, armor: db.armor })}`);
        c.m.dispose(); s.m.dispose(); defender.dispose();
        return '本地 125/甲2；intent from(12,40)→(13,45)；权威 125/甲2；防守方 125/甲2';
    });

    /* ══════════ C. 0 伤害近战仍扣护甲耐久：必须上传并被权威接受 ══════════ */
    await check('C1 近战 6 伤打护甲 6：0 血伤但护甲耐久 10→9；发 intent；权威接受且护甲/-快照一致；防守方收事件护甲 9', async () => {
        const c = newStandard();
        const cg = c.game;
        const civ = cg.placePiece(10, 10, 1, 'civilian');
        civ.attackPower = 6;
        const axe = cg.placePiece(10, 11, 2, 'axe_warrior');
        axe.health = 12; axe.maxHealth = 12; axe.armor = { value: 6, durability: 10 };
        const sent = [];
        attachSync(cg, sent);
        const res = cg.attackManager.executeAttack(civ, [{ row: 10, col: 11 }], { baseDamage: 6 });
        assert(axe.health === 12 && axe.armor.durability === 9, `本地应 0 血伤/护甲 10→9: ${q({ hp: axe.health, armor: axe.armor })}`);
        assert(res.hits[0] && res.hits[0].damage === 0, '本地伤害应为 0');
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 10 && sent[0].from.col === 10 && sent[0].target.row === 10 && sent[0].target.col === 11,
            '0 伤扣甲命中未发 attack intent（旧门控缺陷）: ' + q(sent));

        const s = newStandard();
        const sg = s.game;
        const sciv = sg.placePiece(10, 10, 1, 'civilian');
        sciv.attackPower = 6;
        const saxe = sg.placePiece(10, 11, 2, 'axe_warrior');
        saxe.health = 12; saxe.maxHealth = 12; saxe.armor = { value: 6, durability: 10 };
        const defender = makeDefenderFrom(s);
        const r = await s.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了 0 伤扣甲近战: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(saxe.health === 12 && saxe.armor.durability === 9, `权威应 0 血伤/护甲 9: ${q({ hp: saxe.health, armor: saxe.armor })}`);
        assert(sg.playerManager.getActionPoints(1) === 7, '平民近战应扣 1 AP');
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.damage === 0 && ev.data.remainingHealth === 12 && ev.data.armorDurability === 9,
            '0 伤扣甲 attack 事件不对: ' + q(ev && ev.data));
        const snap = s.snapshotFor(2);
        const sp = snap.save.pieces.find(p => p.id === saxe.id);
        assert(sp && sp.armor && sp.armor.durability === 9 && sp.health === 12, '权威快照未带护甲耐久 9/血 12: ' + q(sp && sp.armor));
        const daxe = defender.game.unitRegistry.getById(saxe.id);
        assert(daxe.health === 12 && daxe.armor.durability === 10, '防守方基线应为 12/10');
        defender.game.onlineSync.receiveBatch(r.events);
        assert(daxe.health === 12 && daxe.armor.durability === 9, `防守方收事件后应 12/护甲9: ${q({ hp: daxe.health, armor: daxe.armor })}`);
        c.dispose(); s.dispose(); defender.dispose();
        return '本地 0 伤/甲 10→9 → 1 intent → 权威 accepted(0伤/甲9/AP8→7) → 事件 damage0 armor9 → 防守方甲9；快照甲9';
    });

    /* ══════════ D. 非法攻击仍被拒（防 judge 放宽过头） ══════════ */
    await check('D1 射程外近战/空目标仍被拒：illegal_attack 保留；空射 no_target 且不扣 AP', async () => {
        const s = newStandard();
        const sg = s.game;
        // 单个剑兵（未成对）没有阵型攻击权：_dispatchAttack 返回 false → 无事件/不扣 AP → illegal_attack
        const sword = sg.placePiece(20, 20, 1, 'sword_warrior');
        sword.direction = 'right';
        const far = sg.placePiece(20, 24, 2, 'civilian');
        far.health = 20; far.maxHealth = 20;
        const ap0 = sg.playerManager.getActionPoints(1);
        const r = await s.applyIntent(1, { type: 'attack', from: { row: 20, col: 20 }, target: { row: 20, col: 24 } });
        assert(r.ok === false && r.code === 'illegal_attack', '无阵型的单剑兵攻击应被拒 illegal_attack，实际 ' + q({ ok: r.ok, code: r.code }));
        assert(far.health === 20 && sg.playerManager.getActionPoints(1) === ap0, '被拒攻击不应改变血量/AP');

        // 空目标（非瞄准）：no_target，且 AP 不变
        const archer = sg.placePiece(5, 10, 1, 'archer');
        archer.direction = 'right';
        const r2 = await s.applyIntent(1, { type: 'attack', from: { row: 5, col: 10 }, target: { row: 5, col: 12 } });
        assert(r2.ok === false && r2.code === 'no_target', '空目标应被拒 no_target，实际 ' + q({ ok: r2.ok, code: r2.code }));
        assert(sg.playerManager.getActionPoints(1) === ap0, '空射被拒不应扣 AP: ' + sg.playerManager.getActionPoints(1));
        s.dispose();
        return '无阵型单剑兵 → illegal_attack，血量/AP 不变；空射 archer → no_target，AP 不变';
    });

    /* ══════════ D2. 骑士/学徒没有主动 attack intent 入口（防 _simpleAttack 兜底错结算） ══════════ */
    await check('D2 骑士主动 attack intent：权威拒绝 illegal_attack，不扣 AP/不造成伤害（旧实现落到 _simpleAttack 可隔 4 格打 16）', async () => {
        const s = newStandard();
        const sg = s.game;
        const knight = sg.placePiece(20, 20, 1, 'knight');
        knight.direction = 'right';
        const target = sg.placePiece(20, 21, 2, 'civilian');
        target.health = 20; target.maxHealth = 20;
        const ap0 = sg.playerManager.getActionPoints(1);
        const r = await s.applyIntent(1, { type: 'attack', from: { row: 20, col: 20 }, target: { row: 20, col: 21 } });
        assert(r.ok === false && r.code === 'illegal_attack', '骑士主动 attack 应被拒 illegal_attack，实际 ' + q({ ok: r.ok, code: r.code }));
        assert(target.health === 20, '被拒后目标不应受伤: ' + target.health);
        assert(sg.playerManager.getActionPoints(1) === ap0, '被拒后 AP 不应变化: ' + ap0 + '→' + sg.playerManager.getActionPoints(1));

        // 学徒同理（requiresFormation，无独立主动攻击）
        const ka = sg.placePiece(22, 20, 1, 'knight_apprentice');
        ka.direction = 'right';
        const t2 = sg.placePiece(22, 21, 2, 'civilian');
        t2.health = 20; t2.maxHealth = 20;
        const r2 = await s.applyIntent(1, { type: 'attack', from: { row: 22, col: 20 }, target: { row: 22, col: 21 } });
        assert(r2.ok === false && r2.code === 'illegal_attack', '骑士学徒主动 attack 应被拒 illegal_attack，实际 ' + q({ ok: r2.ok, code: r2.code }));
        assert(t2.health === 20 && sg.playerManager.getActionPoints(1) === ap0, '学徒被拒后不应改血量/AP');
        s.dispose();
        return 'knight / knight_apprentice 主动 attack → illegal_attack；血量/AP 不变';
    });

    /* ══════════ F. 象兵攻击形态重放（旧实现落到 _simpleAttack 扣 1AP 打 6） ══════════ */
    await check('F1 象兵近战践踏（3×3 优先于远程）：权威按真实 16 伤/破甲4 回放并命中 3×3 内全部敌人、不误伤远程直线目标、不扣 AP；同回合二次被拒', async () => {
        function setupElephant() {
            const m = newStandard();
            const g = m.game;
            const restore = plantNoAuto(g);
            let ele, a, b;
            try {
                // 象兵 (20,20) 朝右：占 (20,20)(20,21)，近战中心 (20,22)，3×3 = rows19..21 × cols21..23；
                // 远程直线 = row20 从 (20,22) 向右。
                ele = g.placePiece(20, 20, 1, 'elephant_warrior');
                ele.direction = 'right';
                if (!ele.occupiedCells || ele.occupiedCells.length !== 2) ele.occupiedCells = [{ row: 20, col: 20 }, { row: 20, col: 21 }];
                g.grid[20][21] = ele; // 占位第二格
                a = g.placePiece(19, 22, 2, 'civilian'); a.health = 30; a.maxHealth = 30; // 仅近战 3×3 覆盖
                b = g.placePiece(20, 25, 2, 'civilian'); b.health = 30; b.maxHealth = 30; // 仅远程直线覆盖
            } finally { restore(); }
            return { m, g, ele, a, b, targetA: g.unitRegistry.getAll().find(u => u.player === 2 && u.row === 19 && u.col === 22), targetB: g.unitRegistry.getAll().find(u => u.player === 2 && u.row === 20 && u.col === 25) };
        }
        // 客户端本地：真实近战管线（executeMeleeAttack 是 handleSpaceKey 选近战形态后调用的同一方法）
        const c = setupElephant();
        const sent = [];
        attachSync(c.g, sent);
        const meleeTargets = c.g.elephantWarriorManager.getAttackRange(c.ele).filter(t => t.attackType === 'melee');
        assert(meleeTargets.some(t => t.row === 19 && t.col === 22), '近战 3×3 应覆盖 (19,22): ' + q(meleeTargets));
        const okLocal = c.g.elephantWarriorManager.executeMeleeAttack(c.ele, 20, 22);
        assert(okLocal === true, '本地 executeMeleeAttack 应成功');
        assert(c.targetA.health === 14, '本地近战应 16 伤：30→14，实际 ' + c.targetA.health);
        assert(c.targetB.health === 30, '近战不应误伤 3×3 外的远程直线目标: ' + c.targetB.health);
        assert(sent.length >= 1 && sent.every(i => i.type === 'attack'), '近战未发 attack intent: ' + q(sent));
        const intent = sent[0];
        assert(intent.from.row === 20 && intent.from.col === 20 && intent.target.row === 19 && intent.target.col === 22,
            '近战 intent 起点/目标不对: ' + q(intent));
        assert(c.ele.elephantHasAttackedThisTurn === true, '本地未设置已攻击标记');

        // 权威端
        const s = setupElephant();
        const ap0 = s.g.playerManager.getActionPoints(1);
        const r = await s.m.applyIntent(1, intent);
        assert(r.ok === true, '权威拒绝了象兵近战: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(s.targetA.health === 14, '权威近战应 30→14，实际 ' + s.targetA.health);
        assert(s.targetB.health === 30, '权威近战不应误伤 3×3 外目标: ' + s.targetB.health);
        assert(s.g.playerManager.getActionPoints(1) === ap0, '象兵攻击不应扣 AP: ' + ap0 + '→' + s.g.playerManager.getActionPoints(1));
        assert(s.ele.elephantHasAttackedThisTurn === true, '权威未设置已攻击标记');
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.targetId === s.targetA.id && ev.data.damage === 16 && ev.data.remainingHealth === 14,
            '象兵近战 attack 事件不对: ' + q(ev && ev.data));

        // 同回合二次：拒绝且不造成伤害/不扣 AP
        const r2 = await s.m.applyIntent(1, { type: 'attack', from: { row: 20, col: 20 }, target: { row: 19, col: 22 } });
        assert(r2.ok === false && r2.code === 'illegal_attack', '象兵同回合二次攻击应被拒 illegal_attack，实际 ' + q({ ok: r2.ok, code: r2.code }));
        assert(s.targetA.health === 14 && s.g.playerManager.getActionPoints(1) === ap0, '二次被拒后不应改血量/AP');
        c.m.dispose(); s.m.dispose();
        return `本地 30→14/直线目标 30 不变/intent target(19,22)；权威 30→14 accepted/AP 不变/事件 16 伤；二次 illegal_attack`;
    });

    await check('F2 象兵远程形态（近战 3×3 无目标）：权威按真实 8 伤/破甲2 回放、不扣 AP；非法远端目标被拒', async () => {
        function setupElephantRanged() {
            const m = newStandard();
            const g = m.game;
            const ele = g.placePiece(20, 20, 1, 'elephant_warrior');
            ele.direction = 'right';
            if (!ele.occupiedCells || ele.occupiedCells.length !== 2) ele.occupiedCells = [{ row: 20, col: 20 }, { row: 20, col: 21 }];
            g.grid[20][21] = ele;
            const b = g.placePiece(20, 25, 2, 'civilian'); b.health = 30; b.maxHealth = 30;
            // 不在远程直线也不在近战 3×3 内的敌方单位：用于验证“目标存在但形态/射程不符”被拒
            const decoy = g.placePiece(21, 25, 2, 'civilian'); decoy.health = 30; decoy.maxHealth = 30;
            return {
                m, g, ele,
                target: g.unitRegistry.getAll().find(u => u.player === 2 && u.row === 20 && u.col === 25),
                decoy: g.unitRegistry.getAll().find(u => u.player === 2 && u.row === 21 && u.col === 25)
            };
        }
        const c = setupElephantRanged();
        const sent = [];
        attachSync(c.g, sent);
        const targets = c.g.elephantWarriorManager.getAttackRange(c.ele);
        assert(targets.filter(t => t.attackType === 'melee').length === 0, '此摆位近战 3×3 应无目标');
        const ranged = targets.find(t => t.attackType === 'ranged');
        assert(ranged && ranged.row === 20 && ranged.col === 25, '远程直线目标应为 (20,25): ' + q(targets));
        const okLocal = c.g.elephantWarriorManager.executeRangedAttack(c.ele, ranged);
        assert(okLocal === true, '本地 executeRangedAttack 应成功');
        assert(c.target.health === 22, '本地远程应 8 伤：30→22，实际 ' + c.target.health);
        assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 20 && sent[0].from.col === 20 && sent[0].target.row === 20 && sent[0].target.col === 25,
            '远程形态 intent 不对: ' + q(sent));

        const s = setupElephantRanged();
        const ap0 = s.g.playerManager.getActionPoints(1);
        // 非法目标：远程直线外的敌方单位（目标存在但形态/射程不符）应被拒 illegal_attack，不扣 AP/不掉血
        const bad = await s.m.applyIntent(1, { type: 'attack', from: { row: 20, col: 20 }, target: { row: 21, col: 25 } });
        assert(bad.ok === false && bad.code === 'illegal_attack', '象兵打远程范围外目标应被拒 illegal_attack，实际 ' + q({ ok: bad.ok, code: bad.code }));
        assert(s.target.health === 30 && s.decoy.health === 30 && s.g.playerManager.getActionPoints(1) === ap0, '非法目标不应改血量/AP');

        const r = await s.m.applyIntent(1, sent[0]);
        assert(r.ok === true, '权威拒绝了象兵远程: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(s.target.health === 22, '权威远程应 30→22，实际 ' + s.target.health);
        assert(s.g.playerManager.getActionPoints(1) === ap0, '象兵远程不应扣 AP: ' + ap0 + '→' + s.g.playerManager.getActionPoints(1));
        const ev = (r.events || []).find(e => e.op === 'attack');
        assert(ev && ev.data.damage === 8 && ev.data.remainingHealth === 22, '象兵远程 attack 事件不对: ' + q(ev && ev.data));
        c.m.dispose(); s.m.dispose();
        return `本地 30→22 intent target(20,25)；权威非法目标(21,25) illegal_attack；合法 30→22 accepted/AP 不变/事件 8 伤`;
    });

    /* ══════════ E. 阵型自动攻击随 move intent 在权威端重放（不重复发 attack） ══════════ */
    await check('E1 楔形阵自动攻击随 move intent 在权威端重放：目标 40→30 与本地一致；本地只发 move、不发第二条 attack intent', async () => {
        function setupWedge(attach) {
            const m = newStandard();
            const g = m.game;
            const restore = plantNoAuto(g);
            try {
                // 楔形：阵眼 (5,25) 留空，健壮民夫 (6,25)/(5,24)/(5,26)
                g.placePiece(6, 25, 1, 'strong_civilian');
                g.placePiece(5, 24, 1, 'strong_civilian');
                g.placePiece(5, 26, 1, 'strong_civilian');
                const t = g.placePiece(5, 25, 2, 'civilian');
                t.health = 40; t.maxHealth = 40;
                g.placePiece(12, 1, 1, 'civilian');
            } finally { restore(); }
            const target = g.unitRegistry.getAll().find(u => u.player === 2 && u.row === 5 && u.col === 25 && u.type === 'civilian');
            const sent = [];
            if (attach) attachSync(g, sent);
            return { m, g, target, sent };
        }
        // 权威：move 意图（12,1 → 11,1）重放后 checkForAttacks → 楔形自动攻击
        const s = setupWedge(false);
        assert(s.target.health === 40, '摆盘后楔形不应提前攻击（基线 40）');
        const r = await s.m.applyIntent(1, { type: 'move', from: { row: 12, col: 1 }, to: { row: 11, col: 1 } });
        assert(r.ok === true, 'move 意图失败: ' + q({ ok: r.ok, code: r.code, error: r.error }));
        assert(s.target.health === 30, '权威 move 重放后楔形应自动命中 40→30，实际 ' + s.target.health);
        assert((r.events || []).some(e => e.op === 'move_piece'), 'move 事件缺失');
        assert(!(r.events || []).some(e => e.op === 'attack'), '阵型自动攻击不应在 move 之外再产出 attack 事件（当前设计由 move replay 携带）');

        // 本地：同样的移动 → checkForAttacks 自动攻击；只发 1 条 move intent（无 attack intent）
        const c = setupWedge(true);
        c.g.movementManager.movePiece(12, 1, 11, 1);
        await sleep(850);
        c.g.checkForAttacks();
        assert(c.target.health === 30, '本地 move 后楔形应自动命中 40→30，实际 ' + c.target.health);
        assert(c.sent.length === 1 && c.sent[0].type === 'move', '本地不应额外发 attack intent（会与 move 重放双倍结算）: ' + q(c.sent));
        assert(c.target.health === s.target.health, '本地与权威伤害应一致: local=' + c.target.health + ' server=' + s.target.health);
        s.m.dispose(); c.m.dispose();
        return 'move(12,1→11,1) 重放：权威 40→30 = 本地 40→30；本地 intents 仅 [move]，无 attack 事件/意图';
    });

    console.log('\n' + '-'.repeat(78));
    console.log(`攻击上传审计回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
