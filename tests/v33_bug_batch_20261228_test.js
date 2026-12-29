#!/usr/bin/env node
/**
 * v33_bug_batch_20261228_test.js — 2026-12-28 公共 BUG 批次回归（无头）
 *
 * 覆盖 6 条公开 BUG 的真实规则路径（不读取外部 BUG 快照/存档）：
 *  - ruwj 箭塔高度 +2、旧档不重复叠加、灵动/基础高度恢复；
 *  - npio 多选弓箭手批量登塔/离塔（占位、高度、flexible_shot、AP、occupiedCells）；
 *  - ed8d 骑士斗将时第三方不再遮挡/误伤，绑定对手首击免疫后下一击正常结算；
 *  - kh7k 骑士斜向冲刺指示范围与自动攻击结算一致；
 *  - jpw3 塔上灵活射击默认沿瞄准/朝向射线选目标（不再全图最近），风偏后箭矢视觉=实际命中；
 *  - 7sw6 AI 桥接含军旗/工事且近侧锚点、AI 斧兵可攻击、骑士非法手动攻击不再抛异常。
 *
 * 用法：node tests/v33_bug_batch_20261228_test.js
 */
'use strict';

const { AuthoritativeMatch } = require('../server/engine/match');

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
            console.log(`  FAIL  ${name} — ${e && e.message ? e.message : e}`);
        }
    })();
    pending.push(task);
    return task;
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

function make() {
    const m = new AuthoritativeMatch({ mode: 'deployment', mapName: '完全平原.json', enforceLoadout: false });
    m.game.fogOfWarManager.fogEnabled = false;
    return m;
}
function put(g, pid, row, col, type, dir = 'right') {
    const prevPrep = g.isPreparationPhase, prevOnline = g._onlinePrepReceiving;
    g.isPreparationPhase = false;
    g._onlinePrepReceiving = true;
    try {
        const p = g.placePiece(row, col, pid, type, dir);
        assert(p, `放置失败 ${type} P${pid} @${row},${col}`);
        return p;
    } finally {
        g.isPreparationPhase = prevPrep;
        g._onlinePrepReceiving = prevOnline;
    }
}
function tower(g, row, col, pid = 1) {
    const res = g.fortificationManager.placeDeploymentBuilding('arrow_tower', row, col, pid, 'right');
    assert(res && res.ok && res.structure, `箭塔放置失败 @${row},${col}: ${q(res && res.reason)}`);
    return res.structure;
}
function battle(g, pid = 1, ap = 30) {
    g.isPreparationPhase = false;
    g._onlinePrepReceiving = true;
    g.playerManager.currentPlayerId = pid;
    g.playerManager.setActionPoints(pid, ap);
}
function setMoves(g, piece, n) { g.movementManager.pieceMoves[piece.id] = n; }
function flex(g, piece) { return g.statusManager.hasStatus(piece, 'flexible_shot'); }
function captureArrows(g) {
    const shots = [];
    const mgr = g.archerManager;
    const origFire = mgr.fireArrow, origPlay = mgr.playAttackAnimation;
    mgr.fireArrow = function (attacker, target, cb) {
        shots.push({ id: attacker.id, row: target.row, col: target.col });
        if (cb) cb();
        return true;
    };
    mgr.playAttackAnimation = function (attacker, cb) { if (cb) cb(); };
    return {
        shots,
        restore() { mgr.fireArrow = origFire; mgr.playAttackAnimation = origPlay; }
    };
}
function putArcherOnTower(g, row, col) {
    // 箭塔 2×2：从右侧相邻格进入右列塔格
    const a = put(g, 1, row, col + 1, 'archer', 'left');
    battle(g, 1, 30);
    g.movementManager.movePiece(row, col + 1, row, col, { skipThreatConfirm: true });
    assert(a.row === row && a.col === col, `弓手未登上箭塔 @${row},${col}: ${a.row},${a.col}`);
    assert(a.height === 2 && flex(g, a), `登塔后应高度2+灵活射击，实际 h=${a.height} flex=${flex(g, a)}`);
    return a;
}

async function main() {
    console.log('\nv3.3 2026-12-28 公共 BUG 批次回归（无头）');
    console.log('='.repeat(78));

    /* ═══════════ 箭塔：+2 / 旧档不叠加 / 单步上塔离塔 ═══════════ */
    await check('T1 箭塔高度 +2：单步登塔/塔内换格/离塔恢复，旧档保存高度3重算为2而非叠加', () => {
        const m = make();
        try {
            const g = m.game;
            tower(g, 5, 5);
            const a = put(g, 1, 5, 7, 'archer', 'left');
            battle(g, 1, 30);
            g.movementManager.movePiece(5, 7, 5, 6, { skipThreatConfirm: true });
            assert(a.row === 5 && a.col === 6, '未进入塔格');
            assert(a.height === 2 && flex(g, a), `登塔高度/状态错 h=${a.height} flex=${flex(g, a)}`);
            assert(g.fortificationManager.unitOn.has(a.id), 'unitOn 未记录');
            assert(a.occupiedCells.length === 1 && a.occupiedCells[0].row === 5 && a.occupiedCells[0].col === 6,
                '单格 occupiedCells 未更新: ' + q(a.occupiedCells));
            // 模拟旧档：保存了塔上高度3且没有本次会话的基底标记，重算必须按塔格地形高度 + 2，不能 3+2。
            a.height = 3;
            delete a._fortTowerBuff;
            g.fortificationManager.syncUnitAuras();
            assert(a.height === 2, '旧档/重载塔上高度应为 2，实际 ' + a.height);
            // 单步移动消耗步数：本例还要连续走两步（塔内换格 + 离塔），重置本回合步数避免被测成“移速耗尽”。
            setMoves(g, a, 0);
            g.movementManager.movePiece(5, 6, 6, 6, { skipThreatConfirm: true });
            assert(a.height === 2 && flex(g, a), '塔内换格后仍应高度2+灵活射击');
            g.movementManager.movePiece(6, 6, 6, 7, { skipThreatConfirm: true });
            assert(a.height === 0 && !flex(g, a), `离塔应恢复高度0/无flex，实际 h=${a.height} flex=${flex(g, a)}`);
            assert(!g.fortificationManager.unitOn.has(a.id), '离塔 unitOn 未清除');
            return '登塔+2、塔内+2、旧档3→2、离塔0；occupiedCells 随单步更新';
        } finally { m.dispose(); }
    });

    /* ═══════════ 批量登塔/离塔 ═══════════ */
    await check('B1 多选2弓手批量登塔/离塔：整组进入、占位同步、高度+2/flexible_shot、AP 2点', () => {
        const m = make();
        try {
            const g = m.game;
            tower(g, 5, 5);
            const a = put(g, 1, 5, 7, 'archer', 'left');
            const b = put(g, 1, 6, 7, 'archer', 'left');
            battle(g, 1, 30);
            g.selectedPiece = null;
            g.selectedPieces = [a, b];
            const ap0 = g.playerManager.getActionPoints(1);
            g.movementManager.batchMovePieces(0, -1);
            assert(a.row === 5 && a.col === 6 && b.row === 6 && b.col === 6, `批量登塔落点错: a=${a.row},${a.col} b=${b.row},${b.col}`);
            for (const p of [a, b]) {
                assert(p.height === 2 && flex(g, p), `${p.type}@${p.row},${p.col} 登塔后应高度2+flex，实际 h=${p.height} flex=${flex(g, p)}`);
                assert(g.fortificationManager.unitOn.has(p.id), `unitOn 缺失 ${p.id}`);
                assert(p.occupiedCells.length === 1 && p.occupiedCells[0].row === p.row && p.occupiedCells[0].col === p.col,
                    'occupiedCells 未随批量移动更新: ' + q(p.occupiedCells));
            }
            assert(g.playerManager.getActionPoints(1) === ap0 - 2, '批量登塔应扣2AP');
            assert(g.grid[5][5] && g.grid[5][5].isStructure && g.grid[5][6] === a, '塔格占位/单位覆盖错');
            g.movementManager.batchMovePieces(0, 1);
            assert(a.row === 5 && a.col === 7 && b.row === 6 && b.col === 7, `批量离塔落点错: a=${a.row},${a.col} b=${b.row},${b.col}`);
            for (const p of [a, b]) {
                assert(p.height === 0 && !flex(g, p), '离塔后高度/状态未恢复');
                assert(!g.fortificationManager.unitOn.has(p.id), '离塔后 unitOn 未清除');
            }
            for (const c of [[5, 5], [5, 6], [6, 5], [6, 6]]) {
                assert(g.grid[c[0]][c[1]] && g.grid[c[0]][c[1]].isStructure, `离塔后塔格 ${c} 未恢复占位`);
            }
            // 同一单位本回合首次移动已付费，后续移动免费（收尾不重复扣 AP）。
            assert(g.playerManager.getActionPoints(1) === ap0 - 2, '批量离塔不应重复扣首次移动AP');
            return '2弓手上/下塔均高度2+flex；AP 30→28（后续移动免费）；4塔格最终恢复占位';
        } finally { m.dispose(); }
    });

    /* ═══════════ 斗将：第三方不挡直线、首击免疫后正常结算 ═══════════ */
    await check('D1 斗将绑定骑士：中间第三方盾兵不再挡住对手；首击消耗免疫、第二击伤害并击杀对手，盾兵无损', () => {
        const m = make();
        try {
            const g = m.game;
            const k1 = put(g, 1, 12, 25, 'knight', 'down');
            const shield = put(g, 2, 13, 25, 'shield_bearer', 'left');
            const k2 = put(g, 2, 14, 25, 'knight', 'left');
            k1.health = 16; k2.health = 2; k2.maxHealth = 16; shield.health = 6;
            battle(g, 1, 30);
            setMoves(g, k1, 3);
            const pm = g.persistentEffectManager;
            assert(pm.startDuel([k1.id, k2.id], 1), '斗将开局失败');
            const range = g.knightManager.getAttackRange(k1);
            assert(range.length === 1 && range[0].piece === k2,
                '斗将第三方盾兵应被跳过且不遮挡对手: ' + q(range.map(t => [t.row, t.col, t.piece && t.piece.type])));
            g.knightManager.setFirstAttackImmunity(k2.id, true);
            const shieldHp = shield.health;
            const first = g.knightManager.autoAttack(k1);
            assert(first === false && k2.health === 2 && !g.knightManager.hasFirstAttackImmunity(k2.id),
                `首击应只消耗回合外免疫且0伤: r=${first} hp=${k2.health} immune=${g.knightManager.hasFirstAttackImmunity(k2.id)}`);
            assert(shield.health === shieldHp, '第三方盾兵不应被斗将骑士误伤');
            const second = g.knightManager.autoAttack(k1);
            assert(second === true && (k2.health <= 0 || k2.isDead),
                `第二击应命中斗将对手并击杀: r=${second} hp=${k2.health} dead=${k2.isDead}`);
            assert(shield.health === shieldHp, '第二击也不应误伤第三方盾兵');
            return '直线目标只剩斗将对手；首击免疫0伤，次击15伤击杀(2HP)；盾兵6HP不变';
        } finally { m.dispose(); }
    });

    /* ═══════════ 骑士斜向冲刺 ═══════════ */
    await check('K1 骑士 down-right 斜向冲刺：斜向范围返回目标且 autoAttack 实际结算伤害', () => {
        const m = make();
        try {
            const g = m.game;
            const k = put(g, 1, 11, 30, 'knight', 'down-right');
            const target = put(g, 2, 12, 31, 'strongman', 'right');
            const side = put(g, 2, 13, 29, 'civilian', 'left'); // 不在 down-right 直线上
            target.health = 5; target.maxHealth = 12;
            target.armor.durability = 0;
            battle(g, 1, 30);
            setMoves(g, k, 3);
            const range = g.knightManager.getAttackRange(k);
            assert(range.some(t => t.piece === target), '斜向冲刺范围未包含 (12,31) 的壮汉: ' + q(range.map(t => [t.row, t.col, t.piece && t.piece.type])));
            assert(!range.some(t => t.piece === side), '斜向冲刺范围不应包含不在射线上的 (13,29)');
            const ok = g.knightManager.autoAttack(k);
            assert(ok === true, 'autoAttack 未返回命中');
            assert(target.health <= 0 || target.isDead, '斜向冲刺未造成致命伤害: hp=' + target.health);
            return `range=${range.map(t => t.row + ',' + t.col).join('|')}；3步15伤击杀(5HP)`;
        } finally { m.dispose(); }
    });

    /* ═══════════ 灵活射击：方向默认 / 多选批量 / 风偏视觉 ═══════════ */
    await check('F1 灵活射击默认沿朝向射线：离向更近敌人不被选中；箭矢视觉=实际命中目标', () => {
        const m = make();
        try {
            const g = m.game;
            tower(g, 10, 10);
            const a = putArcherOnTower(g, 10, 11);
            a.direction = 'down';
            delete a.aimAngle; delete a.aimTarget;
            const off = put(g, 2, 10, 14, 'civilian', 'left'); // 距离3，在右侧，非射线
            const on = put(g, 2, 16, 11, 'civilian', 'left'); // 距离6，正下方射线
            const AM = g.aimedAttackManager;
            const aim = AM.getCurrentAim(a);
            assert(aim && aim.targets.length === 1 && aim.cell.row === 16 && aim.cell.col === 11,
                '默认瞄准应为 down 射线最近目标 (16,11)，实际 ' + q({ cell: aim && aim.cell, t: aim && aim.targets.map(t => [t.row, t.col]) }));
            const range = g.archerManager.getAttackRange(a);
            assert(range.length === 1 && range[0].piece === on, 'getAttackRange 应返回射线上的 on 而非全图最近');
            // 显式鼠标/点击瞄准仍优先：指向右侧最近目标时应打 off
            a.aimAngle = AM.constructor.angleBetween(a.row, a.col, off.row, off.col);
            a.aimTarget = { row: off.row, col: off.col };
            const explicit = AM.getCurrentAimTargets(a);
            assert(explicit.length === 1 && explicit[0].piece === off, '显式指针瞄准未优先于默认朝向');
            delete a.aimAngle; delete a.aimTarget;
            const cap = captureArrows(g);
            const offHp = off.health, onHp = on.health;
            try {
                const used = g.archerManager.executeAimedAttackWithCallback(a, { cell: { row: on.row, col: on.col } });
                assert(used === true, 'executeAimedAttackWithCallback 未执行');
            } finally { cap.restore(); }
            assert(cap.shots.length === 1 && cap.shots[0].row === on.row && cap.shots[0].col === on.col,
                '箭矢视觉目标应为实际命中 (16,11): ' + q(cap.shots));
            assert(on.health < onHp, '射线目标未受伤');
            assert(off.health === offHp, '离向更近目标被错误命中');
            return 'down射线(16,11)优先于更近(10,14)；显式指针可覆盖；箭矢目标=命中目标';
        } finally { m.dispose(); }
    });

    await check('F2 多选2弓手批量灵活射击：各自按自身朝向命中射线目标，离向最近敌人不被误伤、箭矢不跑偏', async () => {
        const m = make();
        try {
            const g = m.game;
            tower(g, 10, 10);
            const a = put(g, 1, 10, 12, 'archer', 'left');
            const b = put(g, 1, 11, 12, 'archer', 'left');
            battle(g, 1, 30);
            g.movementManager.movePiece(10, 12, 10, 11, { skipThreatConfirm: true });
            g.movementManager.movePiece(11, 12, 11, 11, { skipThreatConfirm: true });
            a.direction = 'down'; b.direction = 'down-right';
            delete a.aimAngle; delete a.aimTarget; delete b.aimAngle; delete b.aimTarget;
            const off = put(g, 2, 10, 14, 'civilian', 'left'); // 对两者都是离向最近
            const ta = put(g, 2, 15, 11, 'civilian', 'left'); // a 正下方
            const tb = put(g, 2, 14, 14, 'civilian', 'left'); // b down-right 射线（精确对角）
            const gA = g.archerManager.getAttackRange(a), gB = g.archerManager.getAttackRange(b);
            assert(gA.length === 1 && gA[0].piece === ta, 'a 的目标应为 (15,11): ' + q(gA.map(t => [t.row, t.col])));
            assert(gB.length === 1 && gB[0].piece === tb, 'b 的目标应为 (14,14): ' + q(gB.map(t => [t.row, t.col])));
            const cap = captureArrows(g);
            const hp = { off: off.health, ta: ta.health, tb: tb.health };
            try {
                g.keyboardHandler.handleBatchAttack([a, b]);
                await sleep(180);
            } finally { cap.restore(); }
            assert(cap.shots.length === 2, '应有2支箭，实际 ' + q(cap.shots));
            const byId = new Map(cap.shots.map(s => [s.id, s]));
            assert(byId.get(a.id).row === ta.row && byId.get(a.id).col === ta.col, 'a 的箭矢目标错: ' + q(byId.get(a.id)));
            assert(byId.get(b.id).row === tb.row && byId.get(b.id).col === tb.col, 'b 的箭矢目标错: ' + q(byId.get(b.id)));
            assert(ta.health < hp.ta && tb.health < hp.tb, '各自的射线目标未受伤');
            assert(off.health === hp.off, '离向最近目标被多选批量攻击误伤');
            return `a→(15,11)、b→(14,14)；2箭均命中各自目标；离向(10,14) HP ${hp.off} 不变`;
        } finally { m.dispose(); }
    });

    await check('F3 烈风风偏：默认仍沿朝向选原始目标；风偏后箭矢视觉跟实际命中(14,10)而非落点(15,10)或离向人', () => {
        const m = make();
        try {
            const g = m.game;
            tower(g, 10, 10);
            const a = putArcherOnTower(g, 10, 11);
            a.direction = 'down';
            delete a.aimAngle; delete a.aimTarget;
            const off = put(g, 2, 10, 14, 'civilian', 'left'); // 离向最近
            const raw = put(g, 2, 14, 11, 'civilian', 'left'); // 原始 down 射线目标
            const hit = put(g, 2, 14, 10, 'civilian', 'left'); // 风偏后 effectAngle 射线首个目标
            const wind = put(g, 2, 15, 10, 'civilian', 'left'); // 风偏落点(不会被打到)
            assert(g.persistentEffectManager.applyWind('down-left', 3) === true, '烈风生效失败');
            const AM = g.aimedAttackManager;
            const range = g.archerManager.getAttackRange(a);
            assert(range.length === 1 && range[0].piece === raw, '风偏下默认仍应选原始 down 射线目标(14,11)，实际 ' + q(range.map(t => [t.row, t.col])));
            const shot = AM.prepareShot(a, { cell: { row: raw.row, col: raw.col } });
            assert(shot.cell.row === 15 && shot.cell.col === 10, '风偏落点应为(15,10)，实际 ' + q(shot.cell));
            assert(shot.targets.length >= 1 && shot.targets[0].piece === hit,
                '风偏后首个命中应为(14,10)，实际 ' + q(shot.targets.map(t => [t.row, t.col, t.piece && t.piece.type])));
            const cap = captureArrows(g);
            const hp = { off: off.health, raw: raw.health, hit: hit.health, wind: wind.health };
            try {
                const used = g.archerManager.executeAimedAttackWithCallback(a, { cell: { row: raw.row, col: raw.col } });
                assert(used === true, '风偏瞄准射击未执行');
            } finally { cap.restore(); }
            assert(cap.shots.length === 1 && cap.shots[0].row === hit.row && cap.shots[0].col === hit.col,
                '风偏箭矢视觉应飞向实际命中(14,10): ' + q(cap.shots));
            assert(hit.health < hp.hit, '风偏实际命中目标未受伤');
            assert(raw.health === hp.raw && off.health === hp.off && wind.health === hp.wind,
                `风偏不应打到原始/离向/落点目标: ${q({ raw: [hp.raw, raw.health], off: [hp.off, off.health], wind: [hp.wind, wind.health] })}`);
            return `原始目标(14,11)→落点(15,10)→实际命中(14,10)；箭矢指向(14,10)；离向/落点无损`;
        } finally { m.dispose(); }
    });

    /* ═══════════ AI：桥接工事 / 斧兵执行 / 骑士不崩 ═══════════ */
    await check('A1 AI桥接状态含军旗/箭塔工事与近侧空锚点；units 不含伪工事', async () => {
        const m = make();
        try {
            const g = m.game;
            const ban = g.fortificationManager.placeDeploymentBuilding('banner', 15, 15, 1, 'right');
            const tw = g.fortificationManager.placeDeploymentBuilding('arrow_tower', 10, 10, 1, 'right');
            assert(ban && ban.ok && tw && tw.ok, '军旗/箭塔放置失败');
            put(g, 2, 15, 18, 'axe_warrior', 'left'); // 从军旗右侧贴近
            const st = await g._collectAIBridgeState(2);
            assert(Array.isArray(st.fortifications) && st.fortifications.length === 2,
                '桥接应包含2个工事: ' + q(st.fortifications));
            const fb = st.fortifications.find(f => f.type === 'banner');
            assert(fb && fb.player === 1 && fb.hp === 100 && fb.max_hp === 100 && fb.cells.length === 3,
                '军旗工事字段错: ' + q(fb));
            assert(fb.row === 15 && fb.col === 17, '军旗锚点应选离P2最近且空的 (15,17)，实际 ' + q([fb.row, fb.col]));
            const ft = st.fortifications.find(f => f.type === 'arrow_tower');
            assert(ft && ft.cells.length === 4 && ft.hp === 40 && ft.max_hp === 40, '箭塔工事字段错: ' + q(ft));
            assert(ft.row === 11 && ft.col === 11, '箭塔锚点应选离P2单位最近的空塔格 (11,11)，实际 ' + q([ft.row, ft.col]));
            assert(!st.units.some(u => ['banner', 'arrow_tower', 'wall'].includes(u.type)),
                'units 不应混入工事伪单位');
            return '2工事；军旗锚点(15,17)、箭塔锚点(11,11)；units 不含工事伪单位';
        } finally { m.dispose(); }
    });

    await check('A2 AI执行器：未选中时 axeWarrior.handleAttackKey([axe]) 仍攻击并记入已攻击；骑士非法空格不抛 TypeError', () => {
        const m = make();
        try {
            const g = m.game;
            // 斧兵：模拟 _executePythonAITurn -> executeUnitAttack(piece)，当前没有 UI 选中
            const axe = put(g, 2, 10, 10, 'axe_warrior', 'right');
            const victim = put(g, 1, 10, 11, 'civilian', 'left');
            victim.health = 14; victim.maxHealth = 14;
            battle(g, 2, 10);
            g.selectedPiece = null; g.selectedPieces = [];
            const hp0 = victim.health;
            let axeOk = false, axeErr = null;
            try { axeOk = g.keyboardHandler.executeUnitAttack(axe); } catch (e) { axeErr = e; }
            assert(!axeErr, '斧兵攻击抛异常: ' + (axeErr && axeErr.stack || axeErr));
            assert(axeOk === true, '未选中时 AI 斧兵攻击返回 false（旧 handleAttackKey 忽略传入单位）');
            assert(victim.health < hp0, `AI 斧兵未造成伤害: ${hp0}→${victim.health}`);
            assert(g.playerManager.hasUnitAttacked(axe.id), 'AI 斧兵攻击未记入统一已攻击记录');
            // 骑士：Python 桥接不再发独立 ATTACK；即使误调 executeUnitAttack，也不能因 executeAttack 不存在而崩。
            const k = put(g, 1, 5, 5, 'knight', 'right');
            const target = put(g, 2, 5, 8, 'civilian', 'left');
            battle(g, 1, 30);
            g.selectedPiece = null; g.selectedPieces = [];
            const thp = target.health;
            let knightOk = null, knightErr = null;
            try { knightOk = g.keyboardHandler.executeUnitAttack(k); } catch (e) { knightErr = e; }
            assert(!knightErr, '骑士非法手动攻击抛 TypeError: ' + (knightErr && knightErr.stack || knightErr));
            assert(knightOk === false, '骑士不应有手动空格攻击入口');
            assert(target.health === thp, '骑士非法手动攻击不应造成伤害');
            return `AI斧兵 14→${victim.health} HP、记入已攻击；骑士 executeSpace=false 且无异常`;
        } finally { m.dispose(); }
    });

    await Promise.all(pending);
    console.log('\nv3.3 2026-12-28 BUG 批次回归结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
