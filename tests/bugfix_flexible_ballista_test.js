#!/usr/bin/env node
/**
 * bugfix_flexible_ballista_test.js — 床弩瞄准射线共享给箭塔灵活射击单位 + mthz / 467n 回归（无头）
 *
 * mthz（弩手攻击范围与实际格子错位）：
 *   旧实现：塔上弩手 status=12 覆盖自身射程 16；`getFlexibleShotTargets` 按欧氏“最近”选目标，
 *   `showFlexibleShotIndicators` 却把射程内所有敌人格全高亮 → 高亮 (20,24) 却实际打 (9,23)。
 *   现实现：射程取自身 attackRange（弓12/弩16/骑射12/床弩20），鼠标/点击瞄准 + 射线高亮=实际命中路径。
 * 467n（盾无法拦截弓箭）：
 *   旧实现：骑射 `getArcherAttackRange` 只找首个敌人，箭矢穿过盾牌保护格 (21,24) 命中盾后骑士；
 *   灵活射击按欧氏最近选目标同样绕过盾。现实现：共享射线把「被盾阻挡的保护格」当首个阻挡物，箭停盾上。
 *
 * 同时覆盖：
 *   · AimedAttackManager 纯几何/目标收集（高地、盾、基地、训练营、友军、穿透仅床弩）
 *   · 真实箭塔（FortificationManager）给塔上单位 flexible_shot/height；弩手射程 16 不被塔 status 12 砍掉
 *   · 弓/弩/骑射 瞄准点击/空格/空射；弩两段装填；非灵活单位原行为不变；床弩旧行为（多目标穿透/8 金/空放）
 *   · 在线权威：客户端只发 1 条 aimed attack intent（命中/空射/盾格），本地命中级广播被抑制；
 *     服务端按 aimAngle 重算同一射线、空射/只打盾/破盾可判生效；盾事件带 shieldBearerId/shieldHealth/... 字段
 *
 * 用法：node tests/bugfix_flexible_ballista_test.js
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
            console.log(`  FAIL  ${name} — ${e.message}`);
        }
    })();
    pending.push(task);
    return task;
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

function fresh(mode = 'standard', mapName = '完全平原.json') {
    const m = new AuthoritativeMatch({ mapName, mode });
    const g = m.game;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    if (g.unitRegistry && g.unitRegistry.clear) g.unitRegistry.clear();
    if (Array.isArray(g.pieces)) g.pieces.length = 0;
    if (g.playerManager && g.playerManager.players) {
        for (const pid of [1, 2]) {
            const pl = g.playerManager.players[pid];
            if (pl) {
                if (Array.isArray(pl.units)) pl.units.length = 0;
                pl.actionPoints = 100;
                pl.gold = 100000;
                pl.trainingPoints = 0;
            }
        }
    }
    g.fogOfWarManager.fogEnabled = false;
    g.playerManager.currentPlayerId = 1;
    g._deferWorldEffects = false;
    g._onlinePrepReceiving = true;
    return { m, g };
}
function put(g, type, player, row, col, direction = null) {
    const prev = g._deferWorldEffects;
    g._deferWorldEffects = true;
    let piece = null;
    try { piece = g.placePiece(row, col, player, type, direction); } finally { g._deferWorldEffects = prev; }
    assert(piece, `放置失败 ${type} p${player} @${row},${col}`);
    return piece;
}
function flex(g, piece, value = 12) {
    g.statusManager.addStatus(piece, 'flexible_shot', value);
    return piece;
}
/** 轻骑兵切骑射形态（只改规则需要的字段，等价于 toggleCavalryMode 后的状态） */
function archerCav(g, row, col, direction, player = 1, power = 6) {
    const c = put(g, 'cavalry', player, row, col, direction);
    c.cavalryMode = 'archer';
    c.attackPower = power;
    c.armorPenetration = 0;
    return c;
}
function erect(g, sb) {
    const prev = g.playerManager.currentPlayerId;
    g.playerManager.currentPlayerId = sb.player;
    sb.movesThisTurn = 0; sb.shieldBroken = false;
    g.shieldBearerManager.usedThisTurn.clear();
    const ok = g.shieldBearerManager.toggleShieldMode(sb, { skipDom: true });
    g.playerManager.currentPlayerId = prev;
    g.shieldBearerManager.updateAllShieldBearersProtectionRange();
    assert(ok === true, '盾兵立盾失败');
    return sb;
}
function shieldOf(sb) { return sb && sb.shield ? (sb.shield.health !== undefined ? sb.shield.health : sb.shield) : 0; }
function keys(list) { return (list || []).map(x => `${x.row},${x.col}`).sort().join(' '); }
function sel(g, piece) { g.selectedPiece = { row: piece.row, col: piece.col, id: piece.id }; return piece; }

async function main() {
    console.log('\n床弩瞄准射线共享给灵活射击单位 / mthz / 467n 回归（无头）');
    console.log('='.repeat(78));

    /* ═══════════ A. 共享模块纯函数/目标收集 ═══════════ */
    await check('A1 共享纯几何 cellsOnLine：水平/垂直/对角/穿角/陡峭线均连续不漏格且含终点', () => {
        const { m, g } = fresh();
        try {
            const AM = g.aimedAttackManager;
            const A = AM.constructor;
            assert(A && typeof A.cellsOnLine === 'function' && typeof A.angleBetween === 'function' && typeof A.endCellFor === 'function',
                'AimedAttackManager 静态纯函数缺失');
            const eq = (a, b) => q(a) === q(b);
            assert(eq(A.cellsOnLine(2, 2, 2, 5), [[2, 2], [2, 3], [2, 4], [2, 5]]), '水平线错：' + q(A.cellsOnLine(2, 2, 2, 5)));
            assert(eq(A.cellsOnLine(2, 2, 5, 2), [[2, 2], [3, 2], [4, 2], [5, 2]]), '垂直线错');
            // 恰好穿格角：超覆盖会包含角旁格（与床弩旧实现一致，避免透视/漏格），终点与对角格必须在
            const diag = A.cellsOnLine(0, 0, 3, 3);
            assert(eq(diag[0], [0, 0]) && eq(diag[diag.length - 1], [3, 3]) && eq(diag[1], [1, 0]) && eq(diag[2], [1, 1]),
                '45° 对角线/穿角错：' + q(diag));
            // 斜率 2:1 的超覆盖线：连续、含终点、覆盖中间列（不会从 (0,0) 直接跳到 (1,2) 漏掉相邻格）
            const slope = A.cellsOnLine(0, 0, 2, 4);
            assert(eq(slope[0], [0, 0]) && eq(slope[slope.length - 1], [2, 4]) && slope.some(c => c[0] === 1 && c[1] === 2),
                '斜率 2:1 线错：' + q(slope));
            // 超覆盖：陡峭线 (0,0)->(7,3) 必须每行连续推进且不漏格
            const steep = A.cellsOnLine(0, 0, 7, 3);
            assert(steep.length >= 8 && eq(steep[steep.length - 1], [7, 3]), '陡峭线未到终点：' + q(steep));
            for (let i = 1; i < steep.length; i++) {
                assert(Math.abs(steep[i][0] - steep[i - 1][0]) <= 1 && Math.abs(steep[i][1] - steep[i - 1][1]) <= 1,
                    '陡峭线出现跳格：' + q(steep[i - 1]) + ' -> ' + q(steep[i]));
            }
            // 穿格角（1,1）：包含角旁格，再继续到对角格
            const corner = A.cellsOnLine(0, 0, 2, 2);
            assert(corner.some(c => c[0] === 1 && c[1] === 1) && eq(corner[corner.length - 1], [2, 2]), '穿角线错');
            // 角度 ↔ 方向一致：0°=右、90°=下、180°=左
            assert(Math.abs(A.angleBetween(5, 5, 5, 9)) < 1e-9 && Math.abs(A.angleBetween(5, 5, 9, 5) - 90) < 1e-9 &&
                Math.abs(Math.abs(A.angleBetween(5, 5, 5, 1)) - 180) < 1e-9, 'angleBetween 方向错');
            const end = A.endCellFor(10, 10, 0, 20);
            assert(end.row === 10 && end.col === 30, 'endCellFor(0°,20) 错：' + q(end));
            return '水平/垂直/对角/穿角/陡峭 7,3 连续；0°→右 20 格';
        } finally { m.dispose(); }
    });

    await check('A2 共享目标收集：床弩穿透多目标；弓/弩/骑射命中首个阻挡物即停；高地/友军/盾保护格语义', () => {
        const { m, g } = fresh();
        try {
            const AM = g.aimedAttackManager;
            // 床弩：路径上两个敌方单位都命中
            const bal = put(g, 'ballista', 1, 8, 6, 'right');
            const e1 = put(g, 'civilian', 2, 8, 10, 'right'); e1.health = 60;
            const e2 = put(g, 'civilian', 2, 8, 14, 'right'); e2.health = 60;
            const bt = AM.collectAimTargets(bal, 0).targets;
            assert(bt.length === 2 && bt[0].piece === e1 && bt[1].piece === e2, '床弩应穿透命中 2 个目标：' + q(bt.map(t => [t.row, t.col])));
            // 弩手：只命中首个目标
            const cb = flex(g, put(g, 'crossbowman', 1, 10, 6, 'right'));
            const c1 = put(g, 'civilian', 2, 10, 10, 'right'); c1.health = 60;
            const c2 = put(g, 'civilian', 2, 10, 14, 'right'); c2.health = 60;
            const ct = AM.collectAimTargets(cb, 0).targets;
            assert(ct.length === 1 && ct[0].piece === c1, '弩手应只命中首个目标（root 定死：不穿透）：' + q(ct.map(t => [t.row, t.col])));
            // 友军不阻挡：友军在 (12,10)，敌人在 (12,14)
            const ar = flex(g, put(g, 'archer', 1, 12, 6, 'right'));
            const ally = put(g, 'civilian', 1, 12, 10, 'right');
            const foe = put(g, 'civilian', 2, 12, 14, 'right'); foe.health = 60;
            const at = AM.collectAimTargets(ar, 0).targets;
            assert(at.length === 1 && at[0].piece === foe && at[0].row === 12 && at[0].col === 14,
                '友军应被穿过且不阻挡：' + q(at.map(t => [t.row, t.col])));
            // 高地阻挡：敌人前方 (14,12) 地形高度 2 > 攻击者 0 → 不再命中 (14,18)
            // （避开基地/训练营：P1 基地 13-17×3-7，P2 训练营 11-13×37-39）
            const ar2 = flex(g, put(g, 'archer', 1, 14, 8, 'right'));
            const hidden = put(g, 'civilian', 2, 14, 18, 'right'); hidden.health = 60;
            g.gridManager.getCellData(14, 12).height = 2;
            const ht = AM.collectAimTargets(ar2, 0);
            assert(ht.targets.length === 0 && ht.cells.some(c => c.kind === 'height' && c.row === 14 && c.col === 12),
                '高地应阻挡射线：' + q(ht.targets.map(t => [t.row, t.col])));
            g.gridManager.getCellData(14, 12).height = 0;
            // 盾保护格是首个命中：盾兵 (22,24) 右向立盾保护 (21,24)；敌人 (21,23) 在保护格外
            const sb = put(g, 'shield_bearer', 2, 22, 24, 'right');
            erect(g, sb);
            const ar3 = flex(g, put(g, 'archer', 1, 12, 32, 'right'));
            const behind = put(g, 'civilian', 2, 21, 23, 'left'); behind.health = 60;
            // 从 (12,32) 瞄准 (20,24)：射线经过 (20,24)? 不保证；直接朝 (21,24) 瞄准 -> 该格是盾保护格
            const ray = AM.collectAimTargets(ar3, A_angle(12, 32, 21, 24));
            assert(ray.targets.length > 0 && ray.targets[0].type === 'shield' && ray.targets[0].shieldBearer === sb,
                '射线应先命中盾保护格：' + q(ray.targets.map(t => ({ r: t.row, c: t.col, type: t.type }))));
            assert(!ray.targets.some(t => t.piece === behind), '盾后单位不应被同时命中');
            return '床弩 2 目标穿透；弩 1 目标；友军穿过；高地阻挡；盾保护格 first & 停在盾';
        } finally { m.dispose(); }
    });

    /* ═══════════ B. 真实箭塔 + 射程 ═══════════ */
    await check('B1 真实箭塔：塔上单位获 flexible_shot/height+2；射程取自身 attackRange（弩16/弓12，不再被塔 status 12 砍掉）', () => {
        const { m, g } = fresh('deployment');
        try {
            assert(g.isPreparationPhase === true, 'deployment 应处于准备阶段');
            // P2 右半场箭塔（2×2 覆盖 12..13 × 32..33）
            const tower = g.fortificationManager.placeArrowTower(2, 12, 32);
            assert(tower && tower.cells.length === 4, '箭塔放置失败');
            // 先放在相邻格（塔格被结构占位），再按真实登塔后的占位状态移入塔格
            const ar = put(g, 'archer', 2, 12, 34, 'left');
            const cb = put(g, 'crossbowman', 2, 11, 32, 'right');
            function climb(piece, row, col) {
                g.grid[piece.row][piece.col] = null;
                g.grid[row][col] = piece;
                const fr = piece.row, fc = piece.col;
                piece.row = row; piece.col = col;
                g.fortificationManager.onUnitMoved(piece, fr, fc, row, col);
                return piece;
            }
            climb(ar, 12, 33);
            climb(cb, 12, 32);
            for (const p of [ar, cb]) {
                assert(g.statusManager.hasFlexibleShot(p), `${p.type} 在塔上应获 flexible_shot`);
                assert(p.height === 2, `${p.type} 塔上高度应为 2，实际 ${p.height}`);
                assert(g.aimedAttackManager.isFlexibleAimed(p) === true, `${p.type} 应被识别为灵活射击瞄准单位`);
            }
            assert(g.aimedAttackManager.getRule(cb).maxRange === 16, '弩手灵活射击射程应为自身 16（不是塔 status 12）');
            assert(g.aimedAttackManager.getRule(ar).maxRange === 12, '弓箭手灵活射击射程应为 12');
            // 非塔上同兵种不具备灵活射击，仍走原方向扫描
            const groundAr = put(g, 'archer', 2, 10, 34, 'left');
            assert(!g.aimedAttackManager.isFlexibleAimed(groundAr), '地面弓箭手不应被识别为灵活射击');
            return '真塔 2×2 登塔 → flexible_shot + height=2；弩16 弓12；地面弓不接入';
        } finally { m.dispose(); }
    });

    /* ═══════════ C. mthz：指示器=实际命中格 + 射程16 + 点击瞄准 ═══════════ */
    await check('C1 mthz：塔上弩手高亮射线=实际命中（远目标 16 格可打，不再自动打最近；不命中另一目标）', async () => {
        const { m, g } = fresh();
        try {
            // 复刻 mthz 控制关系：P1 弩手在 (10,32)（flexible_shot + height 3 ≈ 塔上，row10 避开 P2 训练营 11-13×37-39），
            // P2 近处平民 (8,27) d≈5.4、远处平民 (10,48) 距离正好 16（旧实现被塔 status 12 判超程 + 只会打最近）
            const cb = flex(g, put(g, 'crossbowman', 1, 10, 32, 'down'));
            cb.height = 3;
            cb.crossbowmanState = 1;
            cb.crossbowmanSpacePressedThisTurn = false;
            const near = put(g, 'civilian', 2, 8, 27, 'right'); near.health = 20; near.maxHealth = 20;
            const far = put(g, 'civilian', 2, 10, 48, 'right'); far.health = 20; far.maxHealth = 20;
            const AM = g.aimedAttackManager;
            // 默认瞄准 = 沿自身朝向的射线；不能再退化为全图最近敌人（远/近目标都不在 down 射线）
            let aim = AM.getCurrentAim(cb);
            assert(aim.targets.length === 0 && aim.cell.row > cb.row && aim.cell.col === cb.col,
                '无指针时默认瞄准应沿朝向下射线且不选全图最近敌人：' + q({ cell: aim.cell, t: aim.targets.map(t => [t.row, t.col]) }));
            // 点击/瞄准远处 (10,48)：射线高亮 = 实际命中路径（自身射程 16），且目标就是 (10,48)
            sel(g, cb);
            AM.aimAtCell(cb, 10, 48);
            const count = g.crossbowmanManager.showAttackIndicators(cb);
            const ind = g.crossbowmanManager.attackIndicators || [];
            const indKeys = ind.map(el => `${el.dataset.row},${el.dataset.col}`);
            assert(count === 16 && indKeys.length === 16, `指示器应画 16 格（10,33→10,48），实际 ${count}/${indKeys.length}`);
            assert(indKeys.every(k => k.startsWith('10,')), '指示器应全在 row 10：' + q(indKeys.slice(0, 3)));
            assert(indKeys.includes('10,48') && !indKeys.includes('8,27'), '指示器应高亮真实命中路径而非最近敌人');
            const rayTargets = AM.getCurrentAimTargets(cb);
            assert(rayTargets.length === 1 && rayTargets[0].piece === far, '当前瞄准目标应为 (10,48)：' + q(rayTargets.map(t => [t.row, t.col])));
            // 点击发射（AM.fireAtCell / 真实 handleClick 共用）：实际结算也是 (10,48)
            const ap0 = g.playerManager.getActionPoints(1), gold0 = g.playerManager.getGold(1);
            const ok = AM.fireAtCell(cb, 10, 48);
            assert(ok === true, '点击瞄准发射应成功');
            await sleep(320);
            assert(far.health === 14, `远目标应受 6 伤 20→14，实际 ${far.health}（旧实现：最近目标 (8,27) 被打、远目标超程）`);
            assert(near.health === 20, `未被瞄准的最近目标不应受伤，实际 ${near.health}`);
            assert(g.playerManager.getActionPoints(1) === ap0 - 1 && g.playerManager.getGold(1) === gold0 - 6,
                `弩手应扣 1AP+6金：AP ${ap0}→${g.playerManager.getActionPoints(1)} 金 ${gold0}→${g.playerManager.getGold(1)}`);
            assert(g.crossbowmanManager.getCrossbowmanState(cb) === 0, '发射后应回到待装填 state 0');
            return '默认最近(8,27)；点击(10,48) → 高亮 16 格全在 row10 终点(10,48)，远目标 20→14、近目标 20 不变；AP-1/金-6/state0';
        } finally { m.dispose(); }
    });

    /* ═══════════ D. 弓 / 弩 / 骑射 瞄准规则 ═══════════ */
    await check('C2 弓箭手灵活瞄准：点击空目标格命中射线首个敌人；空射只扣 1AP；已行动不能再射', async () => {
        const { m, g } = fresh();
        try {
            const ar = flex(g, put(g, 'archer', 1, 10, 6, 'right'));
            const foe = put(g, 'civilian', 2, 10, 10, 'right'); foe.health = 20; foe.maxHealth = 20;
            const AM = g.aimedAttackManager;
            // 瞄准 (10,20)（空目标格）：射线 row10 穿过 (10,10) 的敌人 → 命中首个阻挡物
            const ap0 = g.playerManager.getActionPoints(1);
            assert(AM.fireAtCell(ar, 10, 20) === true, '瞄准空目标格发射应允许（射线命中路径上的敌人）');
            await sleep(320);
            assert(foe.health === 14, `射线上的敌人应受 6 伤，实际 ${foe.health}`);
            assert(g.playerManager.getActionPoints(1) === ap0 - 1, '弓应扣 1 AP');
            // 已行动：同一回合再射（即使空射）应被拒且不再扣 AP
            assert(AM.fireAtCell(ar, 10, 4) === false, '本回合已行动不应再射');
            assert(g.playerManager.getActionPoints(1) === ap0 - 1, '被拒不扣 AP');
            // 第二把弓：纯空射（朝无人的方向）允许，扣 1AP，不伤任何目标
            const ar2 = flex(g, put(g, 'archer', 1, 14, 6, 'right'));
            const ap1 = g.playerManager.getActionPoints(1);
            assert(AM.fireAtCell(ar2, 14, 4) === true, '弓箭手空射应允许（床弩式）');
            await sleep(320);
            assert(foe.health === 14, '空射不应伤到别的目标');
            assert(g.playerManager.getActionPoints(1) === ap1 - 1, '空射应只扣 1 AP');
            return '空目标格瞄准(10,20)命中(10,10) 20→14；纯空射扣1AP零伤害；已行动被拒';
        } finally { m.dispose(); }
    });

    await check('C3 弩手灵活射击两段装填 + 空射：上弦(不扣AP/金) → 同回合不能射 → 下回合空格/点击发射扣1AP+6金', async () => {
        const { m, g } = fresh();
        try {
            const cb = flex(g, put(g, 'crossbowman', 1, 10, 6, 'right'));
            const foe = put(g, 'civilian', 2, 10, 12, 'right'); foe.health = 20; foe.maxHealth = 20;
            const api = g.playerManager.getActionPoints(1), gold0 = g.playerManager.getGold(1);
            g.selectedPiece = { row: cb.row, col: cb.col, id: cb.id };
            assert(g.crossbowmanManager.handleSpaceKey() === true, '第一段：空格上弦应成功');
            assert(cb.crossbowmanState === 1 && cb.crossbowmanSpacePressedThisTurn === true, '上弦后 state=1 / pressed=true');
            assert(g.playerManager.getActionPoints(1) === api && g.playerManager.getGold(1) === gold0, '上弦不应扣 AP/金币');
            assert(g.crossbowmanManager.handleSpaceKey() === false, '同回合刚上弦不能立刻发射');
            // 模拟下回合：resetTurnUsage 清 pressed；仍保持已上弦 state=1
            g.crossbowmanManager.resetTurnUsage();
            assert(cb.crossbowmanSpacePressedThisTurn === false && cb.crossbowmanState === 1, 'resetTurnUsage 后应仍满弦可射');
            // 空射：瞄准左边空地
            const AM = g.aimedAttackManager;
            AM.aimAtCell(cb, 10, 2);
            assert(g.crossbowmanManager.handleSpaceKey() === true, '下回合空格应发射（空射也允许）');
            await sleep(320);
            assert(foe.health === 20, '空射不应命中右侧目标');
            assert(g.playerManager.getActionPoints(1) === api - 1 && g.playerManager.getGold(1) === gold0 - 6,
                `弩手发射应扣 1AP+6金：AP ${api}→${g.playerManager.getActionPoints(1)} 金 ${gold0}→${g.playerManager.getGold(1)}`);
            assert(cb.crossbowmanState === 0, '发射后 state 0');
            // 下下回合装填后射击真实目标（点击路径）
            g.crossbowmanManager.resetTurnUsage();
            cb.crossbowmanState = 1;
            assert(AM.fireAtCell(cb, 10, 12) === true, '点击目标应发射');
            await sleep(320);
            assert(foe.health === 14, `真实目标应 20→14，实际 ${foe.health}`);
            assert(g.playerManager.getActionPoints(1) === api - 2 && g.playerManager.getGold(1) === gold0 - 12, '第二次发射应再扣 1AP+6金');
            return '上弦不扣费/同回合锁；下回合空射扣1AP+6金零伤害；再装填点击命中 20→14';
        } finally { m.dispose(); }
    });

    await check('C4 骑射（cavalry archer）灵活瞄准：瞄准射线命中/空射扣1AP；melee 形态仍走近战不受影响', async () => {
        const { m, g } = fresh();
        try {
            const cav = archerCav(g, 10, 6, 'right');
            flex(g, cav);
            const foe = put(g, 'civilian', 2, 10, 10, 'right'); foe.health = 20; foe.maxHealth = 20;
            const AM = g.aimedAttackManager;
            assert(AM.isFlexibleAimed(cav) === true, '塔上骑射应识别为灵活瞄准');
            const ap0 = g.playerManager.getActionPoints(1);
            // 瞄准 (10,20)（空目标格）→ 射线命中 (10,10)
            assert(AM.fireAtCell(cav, 10, 20) === true, '骑射瞄准空目标格发射应允许');
            await sleep(320);
            assert(foe.health === 14, `骑射应命中射线首个敌人 20→14，实际 ${foe.health}`);
            assert(g.playerManager.getActionPoints(1) === ap0 - 1, '骑射应扣 1 AP');
            assert(g.cavalryManager.usedThisTurn.has(cav.id), '骑射应标记本回合已行动');
            assert(AM.fireAtCell(cav, 10, 2) === false, '已行动骑射不能再射');
            // 第二骑射：纯空射扣 1AP
            const cav2 = archerCav(g, 12, 6, 'right');
            flex(g, cav2);
            const ap1 = g.playerManager.getActionPoints(1);
            assert(AM.fireAtCell(cav2, 12, 2) === true, '骑射空射应允许');
            await sleep(320);
            assert(g.playerManager.getActionPoints(1) === ap1 - 1, '骑射空射扣 1 AP');
            // melee 形态即使带 flexible_shot 也不接入瞄准射线，按近战打相邻敌人
            const melee = put(g, 'cavalry', 1, 20, 6, 'right');
            melee.cavalryMode = 'melee'; melee.attackPower = 8; melee.armorPenetration = 4;
            flex(g, melee);
            const adj = put(g, 'civilian', 2, 20, 7, 'left'); adj.health = 20; adj.maxHealth = 20;
            assert(AM.isFlexibleAimed(melee) === false, 'melee 骑兵不应识别为灵活瞄准');
            assert(g.cavalryManager.attack(melee) === true, 'melee 骑兵应走近战攻击');
            await sleep(120);
            assert(adj.health < 20, `melee 相邻敌人应受伤，实际 ${adj.health}`);
            return '骑射 瞄准空目标格 → 射线命中 20→14、AP-1、used；空射扣1AP；melee 仍近战命中';
        } finally { m.dispose(); }
    });

    /* ═══════════ E. 467n 盾拦截 ═══════════ */
    await check('D1 467n 现场：普通骑射箭矢不再穿过盾保护格打盾后目标（旧：getArcherAttackRange 跳过盾/高地/基地）', async () => {
        // 复刻快照：盾兵 @(10,10) dir=right 立盾（保护 (9,10)(10,10)(11,10)）；骑士/平民 @(9,9)；
        // 骑射 @(9,11) 朝左 → 箭先经过盾保护格 (9,10) 应打盾，不再命中 (9,9)
        {
            const { m, g } = fresh();
            try {
                const sb = put(g, 'shield_bearer', 1, 10, 10, 'right');
                erect(g, sb);
                const behind = put(g, 'civilian', 1, 9, 9, 'left'); behind.health = 20; behind.maxHealth = 20;
                behind.attackPower = 0;
                const cav = archerCav(g, 9, 11, 'left', 2);
                const range = g.cavalryManager.getArcherAttackRange(cav);
                assert(range.length === 1 && range[0].type === 'shield' && range[0].row === 9 && range[0].col === 10,
                    '骑射射线首个阻挡物应为盾保护格 (9,10)：' + q(range.map(t => ({ r: t.row, c: t.col, type: t.type }))));
                g.playerManager.currentPlayerId = 2;
                const ap0 = g.playerManager.getActionPoints(2);
                assert(g.cavalryManager.attack(cav) === true, '骑射攻击应启动');
                await sleep(350);
                assert(behind.health === 20, `盾后目标不应受伤（旧实现 20→14），实际 ${behind.health}`);
                assert(shieldOf(sb) === 16 && sb.health === 16, '盾/盾兵本体不应被 6 伤箭矢破防（盾甲 6 完全格挡）');
                assert(g.playerManager.getActionPoints(2) === ap0 - 1, '骑射仍应扣 1 AP');
                return '盾@(10,10) 保护 (9,10)：骑射射程返回 shield(9,10)，盾后(9,9) HP 20 不变';
            } finally { m.dispose(); }
        }
        // 对照组：同位置去掉盾 → 箭矢正常命中 (9,9)
        {
            const { m, g } = fresh();
            try {
                const behind = put(g, 'civilian', 1, 9, 9, 'left'); behind.health = 20; behind.maxHealth = 20;
                const cav = archerCav(g, 9, 11, 'left', 2);
                const range = g.cavalryManager.getArcherAttackRange(cav);
                assert(range.length === 1 && range[0].row === 9 && range[0].col === 9, '无盾时骑射应命中原目标 (9,9)：' + q(range.map(t => [t.row, t.col])));
            } finally { m.dispose(); }
        }
    });

    await check('D2 盾方向 / 破盾：阻挡方向由盾吸收、非阻挡方向正常受伤、破盾后箭矢穿过；盾血/护甲不发生 NaN', async () => {
        // (a) 阻挡方向：盾兵@(10,10) dir=right，攻击者在其右侧 (10,12) 向左射 → 'left' 在阻挡表内
        //     盾后目标@(9,9) 与 盾兵本体 都不应掉血；盾应完全格挡（0 伤）且不产生 NaN
        {
            const { m, g } = fresh();
            try {
                const sb = put(g, 'shield_bearer', 1, 10, 10, 'right');
                erect(g, sb);
                const target = put(g, 'civilian', 1, 9, 9, 'left'); target.health = 20; target.maxHealth = 20;
                const cav = archerCav(g, 9, 11, 'left', 2);
                g.playerManager.currentPlayerId = 2;
                assert(g.cavalryManager.attack(cav) === true, '阻挡方向攻击应启动');
                await sleep(350);
                assert(target.health === 20, '盾后目标不应受伤');
                assert(sb.health === 16 && shieldOf(sb) === 16, '盾/盾兵本体不应掉血，盾血不应变 NaN：' + q({ hp: sb.health, sh: shieldOf(sb) }));
                assert(Number.isFinite(shieldOf(sb)) && sb.shieldMode === 'erected', '盾状态应保持 erected 且盾血有限');
            } finally { m.dispose(); }
        }
        // (b) 非阻挡方向：攻击者在盾兵左侧 (10,8) 向右射 → 'right' 不在 right 盾的阻挡表内 → 命中盾兵本体
        {
            const { m, g } = fresh();
            try {
                const sb = put(g, 'shield_bearer', 1, 10, 10, 'right');
                erect(g, sb);
                const cav = archerCav(g, 10, 8, 'right', 2, 10); // 10 伤便于观察（6 会被本体护甲 6 完全吸收）
                g.playerManager.currentPlayerId = 2;
                const range = g.cavalryManager.getArcherAttackRange(cav);
                assert(range[0] && range[0].row === 10 && range[0].col === 10 && range[0].piece === sb, '非阻挡方向应直接瞄准盾兵本体：' + q(range.map(t => [t.row, t.col])));
                assert(g.cavalryManager.attack(cav) === true, '非阻挡方向攻击应启动');
                await sleep(350);
                assert(sb.health === 12, `非阻挡方向盾兵本体应 16→12（10 伤-护甲6），实际 ${sb.health}`);
                assert(shieldOf(sb) === 16, '非阻挡方向不应扣盾');
            } finally { m.dispose(); }
        }
        // (c) 破盾后：盾消失 → 原先被挡的箭矢穿过 (9,10) 命中 (9,9)
        {
            const { m, g } = fresh();
            try {
                const sb = put(g, 'shield_bearer', 1, 10, 10, 'right');
                erect(g, sb);
                const target = put(g, 'civilian', 1, 9, 9, 'left'); target.health = 20; target.maxHealth = 20;
                // 真实破盾（战斧 30+4-6=28 > 盾血 16）：走 AttackManager._processShieldHit 同一收尾
                const res = g.attackManager._processShieldHit(sb, { type: 'axe_warrior', player: 2 }, 30, true, false);
                assert(res.killed === true && sb.shield === null && sb.shieldMode === 'broken', '破盾收尾异常：' + q({ killed: res.killed, mode: sb.shieldMode, shield: sb.shield }));
                g.shieldBearerManager.updateAllShieldBearersProtectionRange();
                assert(g.shieldBearerManager.getProtectionRange(sb).length === 0, '破盾后保护范围应为空');
                const cav = archerCav(g, 9, 11, 'left', 2);
                g.playerManager.currentPlayerId = 2;
                const range = g.cavalryManager.getArcherAttackRange(cav);
                assert(range.length === 1 && range[0].row === 9 && range[0].col === 9, '破盾后应瞄准盾后目标 (9,9)：' + q(range.map(t => [t.row, t.col])));
                assert(g.cavalryManager.attack(cav) === true, '破盾后攻击应启动');
                await sleep(350);
                assert(target.health === 14, `破盾后箭矢应命中盾后目标 20→14，实际 ${target.health}`);
            } finally { m.dispose(); }
        }
    });

    /* ═══════════ F. 在线权威：意图/重放/判定 ═══════════ */
    await check('E1 在线权威空射：弓/弩/骑射/床弩空射只扣各自成本，_judge 以 AP/金币已消耗判生效；重复同一意图被拒', async () => {
        // 弓箭手（带 flexible_shot）：aimed intent 目标为空格；AP-1；同回合再发被拒
        {
            const { m, g } = fresh();
            try {
                const ar = flex(g, put(g, 'archer', 1, 10, 6, 'right'));
                const ap0 = g.playerManager.getActionPoints(1);
                const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 18 }, aimed: true, aimAngle: 0 });
                assert(r.ok === true && r.accepted && r.accepted.ap[1] === ap0 - 1, '弓空射应被接受且扣 1 AP：' + q({ ok: r.ok, code: r.code, acc: r.accepted }));
                const r2 = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 18 }, aimed: true, aimAngle: 0 });
                assert(r2.ok === false, '已行动弓同回合重复空射应被拒：' + q({ ok: r2.ok, code: r2.code }));
                assert(g.playerManager.getActionPoints(1) === ap0 - 1, '被拒不应再扣 AP');
            } finally { m.dispose(); }
        }
        // 弩手：state=1 空射 → AP-1、金-6、state0、pressed
        {
            const { m, g } = fresh();
            try {
                const cb = flex(g, put(g, 'crossbowman', 1, 10, 6, 'right'));
                cb.crossbowmanState = 1; cb.crossbowmanSpacePressedThisTurn = false;
                const ap0 = g.playerManager.getActionPoints(1), gold0 = g.playerManager.getGold(1);
                const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 20 }, aimed: true, aimAngle: 0 });
                assert(r.ok === true, '弩手空射应被接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
                assert(g.playerManager.getActionPoints(1) === ap0 - 1 && g.playerManager.getGold(1) === gold0 - 6, '弩手空射应扣 1AP+6金');
                assert(cb.crossbowmanState === 0 && cb.crossbowmanSpacePressedThisTurn === true, '弩手空射后应回到未装填并锁定本回合');
                const r2 = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 20 }, aimed: true, aimAngle: 0 });
                assert(r2.ok === false, '弩手同一回合再次空射应被拒：' + q({ ok: r2.ok, code: r2.code }));
                assert(g.playerManager.getActionPoints(1) === ap0 - 1 && g.playerManager.getGold(1) === gold0 - 6, '被拒不应再扣费');
            } finally { m.dispose(); }
        }
        // 骑射：空射扣 1AP + usedThisTurn
        {
            const { m, g } = fresh();
            try {
                const cav = archerCav(g, 10, 6, 'right');
                flex(g, cav);
                const ap0 = g.playerManager.getActionPoints(1);
                const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 4 }, aimed: true, aimAngle: 180 });
                assert(r.ok === true && g.playerManager.getActionPoints(1) === ap0 - 1 && g.cavalryManager.usedThisTurn.has(cav.id),
                    '骑射空射应被接受并扣 1AP/标记已行动：' + q({ ok: r.ok, code: r.code, ap: g.playerManager.getActionPoints(1) }));
                const r2 = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 4 }, aimed: true, aimAngle: 180 });
                assert(r2.ok === false, '骑射同回合重复空射应被拒');
            } finally { m.dispose(); }
        }
        // 床弩：满弦空放 → 金-8（不扣 AP）被接受；重复被拒
        {
            const { m, g } = fresh();
            try {
                const bal = put(g, 'ballista', 1, 20, 10, 'right');
                bal.ballistaState = 3; bal.ballistaSpacePressedThisTurn = false; bal.ballistaHasMovedThisTurn = false;
                bal.ballistaHasAttackedThisTurn = false; bal.ballistaCurrentCooldown = 0;
                const ap0 = g.playerManager.getActionPoints(1), gold0 = g.playerManager.getGold(1);
                const r = await m.applyIntent(1, { type: 'attack', from: { row: bal.row, col: bal.col }, target: { row: 20, col: 40 }, aimed: true, aimAngle: 0 });
                assert(r.ok === true, '床弩空放应被接受（goldSpent 判生效）：' + q({ ok: r.ok, code: r.code, err: r.error }));
                // 床弩发射动画回调在沙箱里是异步的：等结算落盘后再看 state/冷却（否则读到发射前一瞬）
                await sleep(250);
                assert(g.playerManager.getGold(1) === gold0 - 8 && g.playerManager.getActionPoints(1) === ap0, '床弩空放应只扣 8 金不扣 AP');
                assert(bal.ballistaState === 0, '床弩空放后 state 应回 0');
            } finally { m.dispose(); }
        }
        return '弓/弩/骑射/床弩空射均 accepted 且只扣各自成本；重复/已行动被拒且不重复扣';
    });

    await check('E2 服务端按 aimAngle 重算同一射线：intent 目标为空格仍命中路径上的首个敌人（mthz：射程16、不自动打最近）', async () => {
        const { m, g } = fresh();
        try {
            // 弓：目标格 (10,20) 为空，敌人 (10,14) 在射线上
            const ar = flex(g, put(g, 'archer', 1, 10, 6, 'right'));
            const foe = put(g, 'civilian', 2, 10, 14, 'right'); foe.health = 20; foe.maxHealth = 20;
            const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 20 }, aimed: true, aimAngle: 0 });
            assert(r.ok === true && foe.health === 14, `服务端应按射线命中 (10,14) 20→14：` + q({ ok: r.ok, hp: foe.health, code: r.code }));
        } finally { m.dispose(); }
        // mthz：弩手在塔位 (12,32)（flexible/height3），近敌 (8,27)、远敌 (12,46) 距离 16；aimAngle 0 → 打远敌
        {
            const { m, g } = fresh();
            try {
                const cb = flex(g, put(g, 'crossbowman', 1, 10, 32, 'down'));
                cb.height = 3; cb.crossbowmanState = 1; cb.crossbowmanSpacePressedThisTurn = false;
                const near = put(g, 'civilian', 2, 8, 27, 'right'); near.health = 20; near.maxHealth = 20;
                const far = put(g, 'civilian', 2, 10, 48, 'right'); far.health = 20; far.maxHealth = 20;
                const ap0 = g.playerManager.getActionPoints(1), gold0 = g.playerManager.getGold(1);
                // intent 目标格是空格的 (10,49)；服务端按 aimAngle=0 重算射线，命中 16 格处的 (10,48)
                const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 32 }, target: { row: 10, col: 49 }, aimed: true, aimAngle: 0 });
                assert(r.ok === true, '权威端弩手瞄准 (10,49) 应被接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
                assert(far.health === 14, `远处 16 格目标应 20→14（旧：被 status 12 判超程/自动打最近），实际 ${far.health}`);
                assert(near.health === 20, `最近目标 (8,27) 不应被打，实际 ${near.health}`);
                assert(g.playerManager.getActionPoints(1) === ap0 - 1 && g.playerManager.getGold(1) === gold0 - 6, '应扣 1AP+6金');
            } finally { m.dispose(); }
        }
        // 骑射：目标格为空、敌人 (10,10) 在射线上
        {
            const { m, g } = fresh();
            try {
                const cav = archerCav(g, 10, 6, 'right');
                flex(g, cav);
                const foe = put(g, 'civilian', 2, 10, 10, 'right'); foe.health = 20; foe.maxHealth = 20;
                const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 20 }, aimed: true, aimAngle: 0 });
                assert(r.ok === true && foe.health === 14, `骑射 aims 空目标格应命中射线上的 (10,10)：` + q({ ok: r.ok, hp: foe.health }));
            } finally { m.dispose(); }
        }
        return '弓/弩（塔上16格远敌）/骑射：空目标格 intent 按 aimAngle 重算射线，命中路径首个敌人';
    });

    await check('E3 在线 467n：客户端预测盾拦截 → 只发 1 条 attack intent → 服务端接受同结果（盾后目标不受伤）', async () => {
        function setup() {
            const { m, g } = fresh();
            const sb = put(g, 'shield_bearer', 1, 10, 10, 'right');
            erect(g, sb);
            const target = put(g, 'civilian', 1, 9, 9, 'left'); target.health = 20; target.maxHealth = 20;
            const cav = archerCav(g, 9, 11, 'left', 2);
            return { m, g, sb, target, cav };
        }
        // 客户端：模拟在线权威本地预测（onlineSync.broadcast 捕获；真实 onlineSync._toIntent 会把 attack 转成
        // 一条 attack intent：from=attackerRow/Col → target=targetRow/Col）。普通骑射不穿透，走命中级广播。
        const C = setup();
        let capturedIntent = null, broadcasts = [];
        try {
            const g = C.g;
            g.isServerMode = false; g.isOnlineMode = true; g.authorityMode = true;
            g.onlineBattle = { connected: true, sendIntent(i) { capturedIntent = i; } };
            g.onlineSync = { _receiving: false, broadcast(op, data) { if (op === 'attack') broadcasts.push(data); } };
            g.playerManager.currentPlayerId = 2;
            assert(g.cavalryManager.attack(C.cav) === true, '客户端骑射攻击应启动');
            await sleep(350);
            assert(C.target.health === 20, '客户端预测：盾后目标 20 不变（旧实现 20→14）');
            assert(shieldOf(C.sb) === 16 && C.sb.health === 16, '客户端预测：盾/盾兵不掉血');
            assert(broadcasts.length === 1, '打盾必须发且只发 1 条 attack 事件/intent（shieldBlocked 不能挡住广播）：' + q(broadcasts.length));
            const b = broadcasts[0];
            assert(b.targetRow === 9 && b.targetCol === 10 && b.attackerRow === 9 && b.attackerCol === 11,
                '命中事件应指向实际被命中的盾保护格 (9,10)：' + q({ r: b.targetRow, c: b.targetCol, ar: b.attackerRow, ac: b.attackerCol }));
            assert(b.shieldBearerId === C.sb.id && b.targetType === 'shield' && b.shieldHealth === 16 && b.shieldMode === 'erected',
                '命中事件应带盾状态同步字段：' + q({ id: b.shieldBearerId, t: b.targetType, h: b.shieldHealth, m: b.shieldMode }));
            // 等价于 onlineSync._toIntent('attack', b)
            capturedIntent = { type: 'attack', from: { row: b.attackerRow, col: b.attackerCol }, target: { row: b.targetRow, col: b.targetCol } };
        } finally { C.m.dispose(); }
        // 服务端：套用客户端发出的 intent → accepted；同结果
        const S = setup();
        try {
            S.g.playerManager.currentPlayerId = 2;
            const r = await S.m.applyIntent(2, capturedIntent);
            assert(r.ok === true, '服务端应接受 467n 骑射打盾意图：' + q({ ok: r.ok, code: r.code, err: r.error, intent: capturedIntent }));
            assert(r.accepted && r.accepted.ap && r.accepted.ap[2] === 99, '服务端应扣 P2 1 AP：' + q(r.accepted && r.accepted.ap));
            assert(S.target.health === 20, '服务端重放：盾后目标仍 20（不被穿过）');
            assert(shieldOf(S.sb) === 16 && S.sb.health === 16, '服务端重放：盾/盾兵不掉血');
            return '客户端预测 + 1 条 intent(→盾格 9,10) + 服务端 accepted(AP-1)；盾后目标 20 不变';
        } finally { S.m.dispose(); }
    });

    await check('E4 在线床弩破盾：客户端预测盾 16→2→破盾（不重复广播）→ 服务端接受并产出带 shield 字段的权威事件；破盾后保护范围清空', async () => {
        function setup() {
            const { m, g } = fresh();
            const sb = put(g, 'shield_bearer', 2, 10, 10, 'right');
            erect(g, sb);
            const b1 = put(g, 'ballista', 1, 10, 16, 'left');
            b1.ballistaState = 3; b1.ballistaSpacePressedThisTurn = false; b1.ballistaHasMovedThisTurn = false;
            b1.ballistaHasAttackedThisTurn = false; b1.ballistaCurrentCooldown = 0;
            const b2 = put(g, 'ballista', 1, 10, 19, 'left');
            b2.ballistaState = 3; b2.ballistaSpacePressedThisTurn = false; b2.ballistaHasMovedThisTurn = false;
            b2.ballistaHasAttackedThisTurn = false; b2.ballistaCurrentCooldown = 0;
            return { m, g, sb, b1, b2 };
        }
        // ── 客户端第一发：盾 16→2（20 伤 - 盾甲 6 = 14 吸收）
        const C = setup();
        let sent = [], broadcasts = [];
        let intent1 = null;
        try {
            const g = C.g;
            g.isServerMode = false; g.isOnlineMode = true; g.authorityMode = true;
            g.onlineBattle = { connected: true, sendIntent(i) { sent.push(i); } };
            g.onlineSync = { _receiving: false, broadcast(op, data) { if (op === 'attack') broadcasts.push(data); } };
            g.playerManager.currentPlayerId = 1;
            const ok = g.ballistaManager.tryFireAtCell(C.b1, 10, 10);
            assert(ok === true, '客户端床弩瞄准盾兵应发射');
            await sleep(700);
            assert(shieldOf(C.sb) === 2, `客户端预测：盾应 16→2（20-6），实际 ${shieldOf(C.sb)}`);
            assert(C.sb.health === 16 && C.sb.shieldMode === 'erected', '盾未破时本体 16/erected');
            assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].aimed === true,
                '整次床弩射击应只发 1 条 aimed attack intent：' + q(sent));
            assert(broadcasts.length === 0, '本地命中级 attack 广播应被抑制，不得重复：' + q(broadcasts.length));
            intent1 = sent[0];
        } finally { C.m.dispose(); }
        // ── 服务端重放第一发：accepted；事件带 shield 字段
        const S = setup();
        try {
            S.g.playerManager.currentPlayerId = 1;
            const r1 = await S.m.applyIntent(1, intent1);
            assert(r1.ok === true, '服务端第一发应 accepted：' + q({ ok: r1.ok, code: r1.code, err: r1.error }));
            await sleep(350);
            assert(shieldOf(S.sb) === 2 && S.sb.health === 16 && S.sb.shieldMode === 'erected', `服务端重放第一发后盾应 2/本体16：` + q({ sh: shieldOf(S.sb), hp: S.sb.health, mode: S.sb.shieldMode }));
            const events1 = (r1.events && r1.events.length) ? r1.events : (S.m.events || []);
            const ev1 = events1.map(e => e.data || {}).find(d => d.shieldBearerId === S.sb.id);
            assert(ev1 && ev1.shieldHealth === 2 && ev1.shieldMode === 'erected' && ev1.shieldDestroyed === false,
                '权威事件应带 shield 同步字段(shieldHealth=2/erected)：' + q(ev1 && { id: ev1.shieldBearerId, h: ev1.shieldHealth, m: ev1.shieldMode, d: ev1.shieldDestroyed }));
            // 第二发（另一台床弩，同一回合不同 attacker）：盾 2 吸收 2，余 14-2=12 伤害给本体 → 本体 16→10（护甲6），盾破
            S.g.playerManager.currentPlayerId = 1;
            const intent2 = { type: 'attack', from: { row: S.b2.row, col: S.b2.col }, target: { row: 10, col: 10 }, aimed: true, aimAngle: 180 };
            const r2 = await S.m.applyIntent(1, intent2);
            assert(r2.ok === true, '服务端第二发（破盾）应 accepted：' + q({ ok: r2.ok, code: r2.code, err: r2.error }));
            // 床弩发射动画/事件在沙箱中是异步落盘的：等待破盾结算与权威事件补齐
            await sleep(400);
            assert(S.sb.shieldMode === 'broken' && !S.sb.shield, '第二发后盾应破：' + q({ mode: S.sb.shieldMode, sh: S.sb.shield }));
            assert(S.sb.health === 10, `破盾穿透余伤：本体应 16→10，实际 ${S.sb.health}`);
            assert(S.g.shieldBearerManager.getProtectionRange(S.sb).length === 0, '破盾后保护范围应立即清空');
            const events2 = (r2.events && r2.events.length) ? r2.events : (S.m.events || []);
            const ev2 = events2.map(e => e.data || {}).find(d => d.shieldBearerId === S.sb.id);
            assert(ev2 && ev2.shieldHealth === 0 && ev2.shieldMode === 'broken' && ev2.shieldDestroyed === true,
                '破盾权威事件应带 shieldDestroyed=true/shieldHealth=0：' + q(ev2 && { h: ev2.shieldHealth, m: ev2.shieldMode, d: ev2.shieldDestroyed }));
            return '客户端 1 条 intent / 0 广播；盾 16→2；第2发破盾+本体16→10；权威事件 shieldHealth 2→0 / shieldDestroyed=true / 保护范围清空';
        } finally { S.m.dispose(); }
    });

    console.log(`\n═══ 灵活射击床弩化 / mthz / 467n 测试结果: ${passed} 通过 / ${failed} 失败 ═══`);
    await Promise.all(pending);
}

// 角度小工具（避免依赖实例方法）
function A_angle(r0, c0, r1, c1) { return Math.atan2(r1 - r0, c1 - c0) * 180 / Math.PI; }

main().catch(e => { console.error(e); process.exit(1); });
