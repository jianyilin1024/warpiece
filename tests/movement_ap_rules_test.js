#!/usr/bin/env node
/**
 * movement_ap_rules_test.js — 行动点扣除规则（2026-12-20 定稿）
 *
 * 规则：每单位每回合首次移动扣 AP；之后免费。
 *  - 不在任何阵型中：1 AP。
 *  - 在阵型中：1/x AP，x = 该单位所属的所有“回合开始候选阵型”中人数最多那个阵型的单位数。
 *  - 批量移动 = 各首次移动单位费用之和（与逐个移动一致；不再按阵型分组只收一份）。
 * 覆盖：普通/骑兵/骑士/床弩/象兵未成阵均为 1 AP；X 长矛阵中心与角 1/3；长蛇5+斜向2 取最大5；
 *      战斧楔形 1/3；实际单步移动扣 1/3；6 弓两组（2×3 蛇阵）合框/分框都扣 2 AP；快照/续玩后折扣保持。
 */
'use strict';
const { AuthoritativeMatch } = require('../server/engine/match');
let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function near(a, b, eps = 1e-8) { return Math.abs(a - b) <= eps; }
function fmt(n) { return Number(n.toFixed(4)); }

function newMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    m.applyIntent; // no-op
    return m;
}
/** 拍回合开始阵型快照（与真实回合/布阵完成时同一入口） */
function snapshotAP(g) {
    g.playerManager.currentPlayerId = 1;
    g.turnManager.roundNumber = 1;
    g.detectFormationStatusForActionPoints();
    return g.formationManager;
}
function setAP(m, n = 8) { m.game.playerManager.setActionPoints(1, n); }
function place(m, type, row, col, player = 1) {
    const g = m.game;
    assert(g.placePiece(row, col, player, type), `placePiece ${type} 失败`);
    return g.grid[row][col];
}
const X_OCC = [[4, 4], [4, 6], [5, 5], [6, 4], [6, 6]];
const step = (row, col, dx = 1) => ({ from: { row, col }, to: { row, col: col + dx } });

(async () => {
    console.log('\n行动点扣除规则测试（未成阵 1 AP / 成阵 1/x，x=最大候选阵型人数）\n' + '='.repeat(68));

    await check('AP1 未在阵型中首次移动一律 1 AP：普通/骑兵/骑士/床弩/象兵；后续移动免费', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const civ = place(m, 'civilian', 20, 10);
            const cav = place(m, 'cavalry', 22, 10);
            const kni = place(m, 'knight', 24, 10);
            const bal = place(m, 'ballista', 26, 10);
            const ele = place(m, 'elephant_warrior', 28, 10);
            snapshotAP(g);
            for (const p of [civ, cav, kni, bal, ele]) {
                assert(p.turnStartFormationStatus === false, p.type + ' 不应在阵型中');
                const c = g.movementManager.getActionPointCost(p);
                assert(near(c, 1), `${p.type} 未成阵首次移动应为 1 AP，实际 ${c}`);
            }
            // 实际移动：未成阵骑兵首次右移 → AP 8→7；第二次 → 仍 7
            setAP(m, 8);
            let r = await m.applyIntent(1, { type: 'move', from: { row: 22, col: 10 }, to: { row: 22, col: 11 } });
            assert(r.ok, '未成阵骑兵移动应成功：' + q({ code: r.code, err: r.error }));
            assert(near(m.actionPoints()[1], 7), '未成阵骑兵首次移动应扣 1 AP，实际 AP=' + m.actionPoints()[1]);
            r = await m.applyIntent(1, { type: 'move', from: { row: 22, col: 11 }, to: { row: 22, col: 12 } });
            assert(r.ok, '骑兵第二次移动应成功：' + q(r.code));
            assert(near(m.actionPoints()[1], 7), '同一单位后续移动应免费，实际 AP=' + m.actionPoints()[1]);
            return 'civilian/cavalry/knight/ballista/elephant 未成阵首次移动成本均=1；骑兵实际 8→7，第二步仍 7';
        } finally { m.dispose(); }
    });

    await check('AP2 X 形长矛阵（3×3）：中心/四角所属最大阵型人数=3，首次移动各扣 1/3 AP；阵外长矛=1', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const pieces = X_OCC.map(([r, c]) => place(m, 'spearman', r, c));
            const lone = place(m, 'spearman', 20, 15);
            snapshotAP(g);
            const fm = g.formationManager;
            const center = g.grid[5][5];
            const fs = fm.getFormationsForPiece(center.id);
            assert(fs.length === 4, '中心应属 4 个候选阵型，实际 ' + fs.length);
            const maxSize = Math.max(...fs.map(f => f.memberIds.length));
            assert(maxSize === 3, '最大阵型人数应为 3');
            assert(center.turnStartFormationStatus === true, '中心回合开始应为在阵型中');
            assert(center.turnStartFormations.size === 4, '回合开始快照应保存 4 个候选阵型，实际 ' + center.turnStartFormations.size);
            assert([...center.turnStartFormations.keys()].every(k => /^cand:.+#3$/.test(k)), '快照键应带 cand: 与 #人数：' + q([...center.turnStartFormations.keys()]));
            assert(fm.getUnityFormationUnitCountFromFormations(center.turnStartFormations) === 3, '解析快照最大人数应为 3');
            for (const p of pieces) {
                const cost = g.movementManager.getActionPointCost(p);
                assert(near(cost, 1 / 3), `${p.type} 在 3 人候选阵型中首次移动应为 1/3 AP，实际 ${cost}`);
            }
            assert(near(g.movementManager.getActionPointCost(lone), 1), '阵外长矛应为 1 AP');
            return '中心/角 5 人（均属于 3 人楔形）成本=1/3；快照含 4 条 cand:*#3；阵外长矛=1';
        } finally { m.dispose(); }
    });

    await check('AP3 多阵型取最大人数：5 强人长蛇 + 斜向2人阵 → 蛇成员 1/5，附加强人 1/2', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            // 第 12 行 cols10..14：5 个强人 → 一字长蛇(5)；另在 (11,11) 放强人 → 与 (12,10)/(12,12) 构成斜向二人阵(2)
            const snake = [];
            for (let c = 10; c <= 14; c++) snake.push(place(m, 'strongman', 12, c));
            const extra = place(m, 'strongman', 11, 11);
            snapshotAP(g);
            const fm = g.formationManager;
            const first = g.grid[12][10];
            const firstFs = fm.getFormationsForPiece(first.id);
            assert(firstFs.some(f => f.kind === 'snake' && f.memberIds.length === 5), '蛇成员应属于 5 人长蛇：' + q(firstFs.map(f => f.kind + ':' + f.memberIds.length)));
            assert(firstFs.some(f => f.kind === 'strongman_diagonal' && f.memberIds.length === 2), '蛇成员应同时属于斜向 2 人阵');
            assert(near(g.movementManager.getActionPointCost(first), 1 / 5), '蛇成员成本应按最大阵型 5 → 1/5，实际 ' + g.movementManager.getActionPointCost(first));
            const extraFs = fm.getFormationsForPiece(extra.id);
            assert(extraFs.length >= 1 && extraFs.every(f => f.kind === 'strongman_diagonal'), '附加强人应只属于斜向二人阵：' + q(extraFs.map(f => f.kind)));
            assert(near(g.movementManager.getActionPointCost(extra), 1 / 2), '附加强人成本应为 1/2，实际 ' + g.movementManager.getActionPointCost(extra));
            return `蛇成员：${firstFs.map(f => f.kind + f.memberIds.length).join('+')} → max 5 → 1/5；附加：斜向2 → 1/2`;
        } finally { m.dispose(); }
    });

    await check('AP4 战斧兵楔形（3 人）首次移动 1/3 AP；实际单个移动 8→7.6667', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            // 正交楔形：阵眼(15,10)空，上(14,10)/下(16,10)/左(15,9) 三名战斧，缺口向右
            const top = place(m, 'axe_warrior', 14, 10);
            place(m, 'axe_warrior', 16, 10);
            place(m, 'axe_warrior', 15, 9);
            snapshotAP(g);
            const fs = g.formationManager.getFormationsForPiece(top.id);
            assert(fs.some(f => f.kind === 'axe_wedge' && f.memberIds.length === 3), '应检测到 3 人战斧楔形：' + q(fs.map(f => f.kind + ':' + f.direction)));
            assert(near(g.movementManager.getActionPointCost(top), 1 / 3), '战斧在楔形中首次移动应为 1/3 AP，实际 ' + g.movementManager.getActionPointCost(top));
            setAP(m, 8);
            const r = await m.applyIntent(1, { type: 'move', from: { row: 14, col: 10 }, to: { row: 14, col: 11 } });
            assert(r.ok, '战斧楔形成员移动应成功：' + q({ code: r.code, err: r.error }));
            assert(near(m.actionPoints()[1], 8 - 1 / 3), '实际 AP 应变为 7.6667，实际 ' + m.actionPoints()[1]);
            return `3 人战斧楔形成本 1/3；实际移动 AP 8→${fmt(m.actionPoints()[1])}`;
        } finally { m.dispose(); }
    });

    await check('AP5 批量 = 逐单位费用之和：6 弓两列（2 个 3 人蛇阵）合框/分框均扣 2 AP（不再 1/3 或 2/3）', async () => {
        async function run(split) {
            const m = newMatch();
            try {
                const g = m.game;
                for (const col of [18, 21]) for (const row of [14, 15, 16]) place(m, 'archer', row, col);
                snapshotAP(g);
                setAP(m, 8);
                const a = [14, 15, 16].map(r => step(r, 18));
                const b = [14, 15, 16].map(r => step(r, 21));
                const before = m.actionPoints()[1];
                for (const group of (split ? [a, b] : [a.concat(b)])) {
                    const res = await m.applyIntent(1, { type: 'moveGroup', moves: group });
                    assert(res.ok, `moveGroup ${split ? '分框' : '合框'} 被拒：` + q({ code: res.code, err: res.error }));
                }
                // 终局位置一致：六名弓手均在原列+1
                for (const col of [19, 22]) for (const row of [14, 15, 16]) assert(g.grid[row][col] && g.grid[row][col].type === 'archer', `(${row},${col}) 应有弓手`);
                const cost = before - m.actionPoints()[1];
                return { cost, ap: m.actionPoints()[1], shown: g.playerManager.getActionPointsDisplay(1) };
            } finally { m.dispose(); }
        }
        const grouped = await run(false), separate = await run(true);
        assert(near(grouped.cost, 2), '合框应扣 6×(1/3)=2 AP，实际 ' + grouped.cost);
        assert(near(separate.cost, 2), '分框应扣 2 AP，实际 ' + separate.cost);
        assert(near(grouped.cost, separate.cost), '合框/分框费用应一致：' + q({ grouped, separate }));
        return `合框扣 ${fmt(grouped.cost)} AP、分框扣 ${fmt(separate.cost)} AP（各 6 人 × 1/3）；界面显示 ${grouped.shown}`;
    });

    await check('AP6 三矛楔形整队首移 = 1 AP（3×1/3），与逐个移动合计一致；不再只收 1/3', async () => {
        async function run(grouped) {
            const m = newMatch();
            try {
                const g = m.game;
                // 正交三矛：阵眼(15,11)空？我们用 X 的上楔形：眼(4,5)，成员(4,4)(4,6)(5,5)，均同高
                for (const [r, c] of [[4, 4], [4, 6], [5, 5]]) place(m, 'spearman', r, c);
                snapshotAP(g);
                setAP(m, 8);
                const moves = [[4, 4], [4, 6], [5, 5]].map(([r, c]) => step(r, c, 1));
                const before = m.actionPoints()[1];
                if (grouped) {
                    const r = await m.applyIntent(1, { type: 'moveGroup', moves });
                    assert(r.ok, '三矛整队移动被拒：' + q({ code: r.code, err: r.error }));
                } else {
                    for (const mv of moves) {
                        const r = await m.applyIntent(1, { type: 'move', ...mv });
                        // 逐个移动：第一个成员移走后阵型解散，其余单位仍按“回合开始快照”享受折扣（既定快照规则）
                        assert(r.ok, '单个移动被拒：' + q({ code: r.code, err: r.error }));
                    }
                }
                return before - m.actionPoints()[1];
            } finally { m.dispose(); }
        }
        const together = await run(true), separate = await run(false);
        assert(near(together, 1), '整队三矛（均 1/3）应合计 1 AP，实际 ' + together);
        assert(near(separate, 1), '逐个移动合计应为 1 AP（首回合快照折扣），实际 ' + separate);
        return `整队首移 ${fmt(together)} AP / 逐个合计 ${fmt(separate)} AP（每名 1/3，3 人共 1）`;
    });

    await check('AP7 回合开始候选阵型快照随完整快照/续玩恢复：折扣与最大阵型人数保持一致', async () => {
        const m = newMatch();
        let m2 = null;
        try {
            const g = m.game;
            for (const [r, c] of X_OCC) place(m, 'spearman', r, c);
            snapshotAP(g);
            const center = g.grid[5][5];
            assert(near(g.movementManager.getActionPointCost(center), 1 / 3), '前置：成本应 1/3');
            const snap = m.snapshot();
            const saved = snap.save.pieces.find(p => p.id === center.id);
            assert(saved && saved.turnStartFormations.some(([k, v]) => String(k).startsWith('cand:') && /#3$/.test(k)), '快照未保存候选阵型回合开始快照：' + q(saved && saved.turnStartFormations));
            m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard', resumeState: snap });
            const center2 = m2.unitById(center.id);
            assert(near(m2.game.movementManager.getActionPointCost(center2), 1 / 3), '续玩恢复后中心成本应仍为 1/3，实际 ' + m2.game.movementManager.getActionPointCost(center2));
            return '完整快照保存 cand:*#3；续玩恢复后 getActionPointCost 仍为 1/3';
        } finally { m.dispose(); if (m2) m2.dispose(); }
    });

    console.log('\n' + '─'.repeat(68));
    console.log(`行动点扣除规则测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
