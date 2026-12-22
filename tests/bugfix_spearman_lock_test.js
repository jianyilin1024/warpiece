#!/usr/bin/env node
/**
 * bugfix_spearman_lock_test.js — 长矛兵自动攻击范围锁定（逐单位 · 只锁方向 · 相对范围）
 * 与 gq7p「一名长矛兵攻击，全组播放动画 / 全组被锁定」回归。
 *
 * 用户澄清后的口径（2026-12-22）：
 *   1. 锁定逐单位：只有实际出招/命中的长矛兵（hitPieces）才锁定；同组成员不被同步锁定；
 *   2. 锁定只固定方向（kind/formationId/signature/有效期等元数据），不保存绝对 cells；
 *      攻击范围永远按该成员当前位置计算：正交楔形 = 自身前方第 3、4 格；斜向楔形 = 前方第 2、3 格；
 *      和阵型一起移动后，原方向不变、范围随当前位置重算（不是旧绝对格，也不是前方 2/3）；
 *   3. 持续时间沿用原规则：当前行动阶段 + 下一阶段，第 3 阶段失效；阵型解散/重组签名变化清锁；
 *   4. 手动攻击不产生自动锁定（自动检测/回合外迎击才锁）；
 *   5. 旧存档里带绝对 cells 的旧锁：读取时丢弃 cells、仅保留/反推方向按当前位置重算，不能崩；
 *   6. 动画只给实际命中目标的成员；gq7p 快照几何下仅斜向楔形下方成员命中 (16,24)，只锁/只播她。
 *
 * 用法：node tests/bugfix_spearman_lock_test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { AuthoritativeMatch } = require('../server/engine/match');
const H = require('./headless_smoke');
const { sandbox } = H.boot();
const gv = name => H.globalValue(sandbox, name);

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
const sortKeys = cells => (cells || []).map(c => `${c.row},${c.col}`).sort();
const sameCells = (cells, expected) => q(sortKeys(cells)) === q(sortKeys(expected));

const ROOT = path.join(__dirname, '..');
const GQ7P_SNAPSHOT = path.join(ROOT, '.out', 'qa', 'bugs-turn83', 'bug-20261220-084547-gq7p.json');
// gq7p 快照里的关键单位 id（后缀亦可唯一定位）
const GQ7P = {
    center: 'unit_1797756023431_i9xdw28ad',   // Cheryl (12,21) 中心
    bottom: 'unit_1797756023844_qlw3pjwv5',   // Lisa   (13,21) 下角
    right: 'unit_1797756024249_oab4etjmn',    // Joe    (12,22) 右角
    axe: 'unit_1797756056874_zeqotc96u'       // Jose   P2 战斧兵
};

function newMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    return m;
}
function placeType(m, type, player, row, col) {
    const g = m.game;
    assert(g.placePiece(row, col, player, type), `placePiece 失败 ${type}@${row},${col}`);
    return g.grid[row][col];
}
function placeEnemy(m, row, col, health = 90, type = 'civilian') {
    const e = placeType(m, type, 2, row, col);
    e.health = e.maxHealth = health;
    return e;
}
function spyAnimations(mgr) {
    const calls = [];
    mgr.playAttackAnimation = (piece, direction) => { calls.push({ id: piece && piece.id, direction }); };
    return calls;
}

// 3×3 X 形长矛阵：中心 (5,5) 属于 4 个候选楔形；TL/TR/BL/BR 各属于 2 个
const X_OCC = [[4, 4], [4, 6], [5, 5], [6, 4], [6, 6]];
function placeX(m) {
    const g = m.game;
    for (const [r, c] of X_OCC) placeType(m, 'spearman', 1, r, c);
    g.formationManager.refreshRegistry();
    return { center: g.grid[5][5], tl: g.grid[4][4], tr: g.grid[4][6], bl: g.grid[6][4], br: g.grid[6][6] };
}

/** 把若干单位整体平移 (dr,dc)，并刷新注册表（模拟阵型整体移动）。 */
function shiftPieces(m, pieces, dr, dc) {
    const g = m.game;
    for (const p of pieces) g.grid[p.row][p.col] = null;
    for (const p of pieces) {
        p.row += dr;
        p.col += dc;
        if (!p.occupiedCells || p.occupiedCells.length <= 1) p.occupiedCells = [{ row: p.row, col: p.col }];
        g.grid[p.row][p.col] = p;
    }
    g.formationManager.refreshRegistry();
}

/** 重置 P1 长矛锁定与攻击计数，便于从「尚未自动攻击」状态重放 gq7p 移动路径。 */
function resetSpearmanLocks(g, mgr) {
    for (const p of g.unitRegistry.getAll()) {
        if (p && p.type === 'spearman') p.autoAttackRangeLock = null;
    }
    mgr.groupAttacksThisTurn.clear();
    mgr.attacksThisTurn.clear();
    mgr.groupsAttackedInOwnTurn.clear();
    g.formationManager.refreshRegistry();
}

/* ══════════════════════════════════════════════════════════════ */
(async () => {
    console.log('\n长矛兵锁定语义（逐单位 / 只锁方向 / 相对范围）+ gq7p 回归\n' + '='.repeat(64));

    await check('L1 X 中心首次自动攻击后只锁中心；其他成员未锁，仍可各自攻击并锁定其它方向', async () => {
        const m = newMatch();
        try {
            const { center, tl, tr, bl, br } = placeX(m);
            const fm = m.game.formationManager;
            const mgr = m.game.spearmanManager;
            // (2,5) 只落在 center 的 up 范围（TL→(0,4)/(1,4)，TR→(0,6)/(1,6)）
            const upEnemy = placeEnemy(m, 2, 5, 90);
            fm.checkAllFormations(1);
            assert(upEnemy.health < 90, 'up 方向应自动命中 (2,5)');
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '仅中心应锁 up：' + q(center.autoAttackRangeLock));
            const locked = [tl, tr, bl, br].filter(p => p.autoAttackRangeLock);
            assert(locked.length === 0, '其他同阵成员不应被同步锁定：' + q(locked.map(p => p.autoAttackRangeLock && p.autoAttackRangeLock.direction)));
            assert(sameCells(fm.getMemberAttackRanges(center), [{ row: 2, col: 5 }, { row: 1, col: 5 }]), '中心锁定范围应为 up 2 格：' + q(fm.getMemberAttackRanges(center)));
            assert(fm.getMemberAttackRanges(tl).length === 4 && fm.getMemberAttackRanges(tr).length === 4, '未锁的 TL/TR 仍应保留各自 2 方向 4 格范围');
            assert(fm.getMemberAttackRanges(bl).length === 4 && fm.getMemberAttackRanges(br).length === 4, '未锁的 BL/BR 仍应保留各自 4 格范围');

            // TL 的 left 范围 (4,1) 只有 TL 够得到；center 已锁 up 不贡献 left 方向
            const leftEnemy = placeEnemy(m, 4, 1, 90);
            fm.checkAllFormations(1);
            assert(leftEnemy.health < 90, '未锁的 TL 应能独立在 left 方向自动攻击 (4,1)');
            assert(tl.autoAttackRangeLock && tl.autoAttackRangeLock.direction === 'left', 'TL 首次命中后只锁自己的 left：' + q(tl.autoAttackRangeLock));
            assert(center.autoAttackRangeLock.direction === 'up', 'center 的 up 锁不受 TL 影响');
            assert(!tr.autoAttackRangeLock && !bl.autoAttackRangeLock && !br.autoAttackRangeLock, 'TR/BL/BR 仍未出手，不应被锁定');
            return 'center 锁 up；TL/TR/BL/BR 未锁；TL 独立命中 (4,1) 后只锁 left；center 保持 up';
        } finally { m.dispose(); }
    });

    await check('L2 正交楔形锁定后整体前移 1 格：范围按新位置前方第 3/4 格（旧绝对格 / 前方 2/3 都不对）', async () => {
        const m = newMatch();
        try {
            const { center, tl, tr, bl, br } = placeX(m);
            const fm = m.game.formationManager;
            const mgr = m.game.spearmanManager;
            const upEnemy = placeEnemy(m, 2, 5, 90);
            fm.checkAllFormations(1);
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '前置：center 应锁 up');
            assert(!('cells' in center.autoAttackRangeLock), '长矛锁不能保存绝对 cells：' + q(center.autoAttackRangeLock));
            m.game.grid[2][5] = null; // 移走已被打过的目标，避免移动后再次自动攻击干扰范围断言

            // 5 人 X 形整体向上（锁定方向）移动一格：center (5,5)→(4,5)
            shiftPieces(m, [center, tl, tr, bl, br], -1, 0);
            assert(m.game.grid[4][5] === center, '整体移动后 center 应在 (4,5)');
            const lock = fm.getAutoAttackLock(center);
            assert(lock && lock.direction === 'up', '整体移动（签名不变）后锁仍有效且方向仍为 up：' + q(lock));
            assert(!('cells' in lock), '移动后锁仍不应带绝对 cells');
            const ranges = fm.getMemberAttackRanges(center);
            // 新位置 (4,5) 前方第 3/4 格 = (1,5)/(0,5)
            assert(sameCells(ranges, [{ row: 1, col: 5 }, { row: 0, col: 5 }]), '移动后范围应为新位置前方 3/4 格 (1,5)/(0,5)，实际 ' + q(ranges));
            assert(!sameCells(ranges, [{ row: 2, col: 5 }, { row: 1, col: 5 }]), '不能停留在旧绝对格 (2,5)/(1,5)');
            assert(!sameCells(ranges, [{ row: 2, col: 5 }, { row: 3, col: 5 }]), '不能变成新位置前方 2/3 格 (2,5)/(3,5)');
            const group = mgr.findSpearmanWedgeGroups(1).find(grp => !grp.isDiagonal && grp.direction === 'up');
            assert(group, '移动后 up 正交楔形应仍存在');
            assert(sameCells(mgr.getEffectiveGroupMemberCells(center, group), [{ row: 1, col: 5 }, { row: 0, col: 5 }]), '组攻击路径对 center 也应取相对新范围');
            assert(!mgr.getAttackPositions(group).some(p => p.row === 2 && p.col === 5), '组攻击格不应再包含旧绝对格 (2,5)');
            return 'center 锁 up 保持；整体上移 1 格后范围=(1,5)/(0,5)（新位置前 3/4），非旧绝对格、非前 2/3';
        } finally { m.dispose(); }
    });

    await check('L2b 斜向楔形锁定后整体前移 1 格：仍为自身前方第 2/3 格（相对范围不偏移）', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const fm = g.formationManager;
            const mgr = g.spearmanManager;
            // 2×2 缺右下角：A(4,4)、B(4,5)、C(5,4) → 斜向楔形 down-right，成员范围各 2/3 格
            const A = placeType(m, 'spearman', 1, 4, 4);
            const B = placeType(m, 'spearman', 1, 4, 5);
            const C = placeType(m, 'spearman', 1, 5, 4);
            fm.refreshRegistry();
            const enemy = placeEnemy(m, 6, 6, 90); // 只落在 A 的 down-right 第 2 格
            fm.checkAllFormations(1);
            assert(enemy.health < 90, '斜向楔形应自动命中 (6,6)');
            assert(A.autoAttackRangeLock && A.autoAttackRangeLock.direction === 'down-right', 'A 应锁 down-right：' + q(A.autoAttackRangeLock));
            assert(!B.autoAttackRangeLock && !C.autoAttackRangeLock, 'B/C 未命中不应锁定');
            assert(sameCells(fm.getMemberAttackRanges(A), [{ row: 6, col: 6 }, { row: 7, col: 7 }]), 'A 锁定范围应为 down-right 2/3 格：' + q(fm.getMemberAttackRanges(A)));
            g.grid[6][6] = null;

            // 三名成员整体向 down-right 移动 1 格：A(5,5)、B(5,6)、C(6,5)，仍是同成员同方向斜向楔形
            shiftPieces(m, [A, B, C], 1, 1);
            const lock = fm.getAutoAttackLock(A);
            assert(lock && lock.direction === 'down-right', '整体移动后斜向锁应保持：' + q(lock));
            assert(lock.kind === 'spearman_wedge_diagonal', '斜向锁 kind 应保持 spearman_wedge_diagonal：' + q(lock.kind));
            assert(!('cells' in lock), '斜向锁也不应保存绝对 cells');
            const ranges = fm.getMemberAttackRanges(A);
            assert(sameCells(ranges, [{ row: 7, col: 7 }, { row: 8, col: 8 }]), '斜向新位置 (5,5) 范围应为前方 2/3 格 (7,7)/(8,8)，实际 ' + q(ranges));
            assert(!sameCells(ranges, [{ row: 6, col: 6 }, { row: 7, col: 7 }]), '不能停留在旧绝对格 (6,6)/(7,7)');
            return '斜向锁 down-right 保持；整体右下移 1 格后范围=(7,7)/(8,8)（新位置前 2/3 格）';
        } finally { m.dispose(); }
    });

    await check('L2c 真实 moveGroup 路径：X 阵整组上移 1 格后锁保持 up，范围随新位置重算为前方 3/4 格', async () => {
        const m = newMatch();
        try {
            const { center } = placeX(m);
            const fm = m.game.formationManager;
            const upEnemy = placeEnemy(m, 2, 5, 90);
            fm.checkAllFormations(1);
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '前置：center 应锁 up');
            m.game.grid[2][5] = null;
            const moves = X_OCC.map(([row, col]) => ({ from: { row, col }, to: { row: row - 1, col } }));
            const res = await m.applyIntent(1, { type: 'moveGroup', moves });
            assert(res && res.ok, 'moveGroup 应成功：' + q(res && { code: res.code, error: res.error }));
            const moved = m.game.grid[4][5];
            assert(moved === center && center.row === 4 && center.col === 5, 'center 应移动到 (4,5)');
            const lock = fm.getAutoAttackLock(center);
            assert(lock && lock.direction === 'up' && !('cells' in lock), '真实移动后锁应保持 up 且无绝对 cells：' + q(lock));
            const ranges = fm.getMemberAttackRanges(center);
            assert(sameCells(ranges, [{ row: 1, col: 5 }, { row: 0, col: 5 }]), '真实移动后范围应为 (1,5)/(0,5)（新位置前 3/4 格），实际 ' + q(ranges));
            return 'moveGroup 整组上移成功；锁保持 up；范围 (2,5)/(1,5)→(1,5)/(0,5)';
        } finally { m.dispose(); }
    });

    await check('L3 只有实际命中成员锁定并播放动画；未命中成员不锁不播（自动/盾兵/回合外一致）', async () => {
        // 3 名标准楔形（方向 left）：3_3→(3,0)，5_3→(5,0)，4_4→(4,1)/(4,0)
        const makeWedge = () => {
            const m = newMatch();
            const g = m.game;
            const pieces = [
                placeType(m, 'spearman', 1, 3, 3),
                placeType(m, 'spearman', 1, 5, 3),
                placeType(m, 'spearman', 1, 4, 4)
            ];
            g.formationManager.refreshRegistry();
            const group = g.spearmanManager.findSpearmanWedgeGroups(1).find(grp => grp.pieces.length === 3);
            assert(group, '测试布置失败：未识别出 3 人长矛楔形');
            const anims = spyAnimations(g.spearmanManager);
            return { m, g, fm: g.formationManager, mgr: g.spearmanManager, pieces, group, anims };
        };
        const lockDirs = pieces => pieces.map(p => p.autoAttackRangeLock ? p.autoAttackRangeLock.direction : null);

        // A) 自动检测：只 3_3 命中 (3,1)? 用 (3,0) 更直接
        {
            const { m, g, fm, mgr, pieces, group, anims } = makeWedge();
            try {
                const e = placeEnemy(m, 3, 0, 100);
                fm.checkAllFormations(1);
                assert(e.health < 100, '自动阵型攻击应命中 (3,0)');
                const animIds = anims.map(a => a.id);
                assert(q(animIds) === q([pieces[0].id]), '应只播放实际命中的 3_3 动画，实际 ' + q(animIds));
                assert(q(lockDirs(pieces)) === q(['left', null, null]), '只应锁定命中的 3_3，实际 ' + q(lockDirs(pieces)));
                assert((mgr.groupAttacksThisTurn.get(group.id) || 0) === 1, '组攻击计数应为 1');
            } finally { m.dispose(); }
        }
        // B) 盾兵挡路分支：盾兵 (3,0) 只在 3_3 射线上
        {
            const { m, fm, pieces, anims } = makeWedge();
            try {
                const shield = placeEnemy(m, 3, 0, 100, 'shield_bearer');
                shield.shieldMode = 'erected';
                shield.shield = { health: 20, armor: 6 };
                fm.checkAllFormations(1);
                const animIds = anims.map(a => a.id);
                assert(q(animIds) === q([pieces[0].id]), '盾兵分支应只播放射线覆盖盾兵的 3_3，实际 ' + q(animIds));
                assert(q(lockDirs(pieces)) === q(['left', null, null]), '盾兵分支也只锁实际覆盖的 3_3，实际 ' + q(lockDirs(pieces)));
            } finally { m.dispose(); }
        }
        // C) 回合外迎击：移动目标只落在 4_4 的 (4,1)
        {
            const { m, mgr, pieces, anims } = makeWedge();
            try {
                const mover = placeEnemy(m, 4, 1, 100);
                mgr.checkAndExecuteOutOfTurnAttacks(mover);
                assert(mover.health < 100, '回合外迎击应命中 (4,1)');
                const animIds = anims.map(a => a.id);
                assert(q(animIds) === q([pieces[2].id]), '回合外应只播放实际覆盖的 4_4 动画，实际 ' + q(animIds));
                assert(q(lockDirs(pieces)) === q([null, null, 'left']), '回合外应只锁 4_4，实际 ' + q(lockDirs(pieces)));
            } finally { m.dispose(); }
        }
        return '自动检测只 3_3 锁/播；盾兵分支只 3_3 锁/播；回合外 (4,1) 只 4_4 锁/播；未命中成员不锁不播';
    });

    await check('L4 方向变化 / 阵型解散重组会清锁；重组后重新首次自动攻击按新方向锁定', async () => {
        // A) 同成员同阵型 id，仅方向改变 → 签名变化清锁，随后按新方向重新锁定
        {
            const m = newMatch();
            try {
                const g = m.game;
                const fm = g.formationManager;
                const mgr = g.spearmanManager;
                const A = placeType(m, 'spearman', 1, 4, 4);
                const B = placeType(m, 'spearman', 1, 4, 5);
                const C = placeType(m, 'spearman', 1, 5, 4);
                fm.refreshRegistry();
                const enemy1 = placeEnemy(m, 6, 6, 90);
                fm.checkAllFormations(1);
                assert(enemy1.health < 90 && A.autoAttackRangeLock && A.autoAttackRangeLock.direction === 'down-right', '前置：A 应锁 down-right');
                g.grid[6][6] = null;

                // C 从 (5,4) 移到 (5,5)：成员集合不变、阵型 id 不变，方向 down-right → down-left
                g.grid[5][4] = null;
                C.row = 5; C.col = 5; C.occupiedCells = [{ row: 5, col: 5 }];
                g.grid[5][5] = C;
                fm.refreshRegistry();
                const newGroup = mgr.findSpearmanWedgeGroups(1).find(grp => grp.isDiagonal && grp.pieces.length === 3);
                assert(newGroup && newGroup.direction === 'down-left', '移动后应为同成员的 down-left 斜向楔形：' + q(newGroup && newGroup.direction));
                assert(!A.autoAttackRangeLock && !fm.getAutoAttackLock(A), '方向改变（签名变化）后 A 的旧锁应清除');
                const ranges = fm.getMemberAttackRanges(A);
                // 新几何里 A 只属于 down-left 一个候选阵型；清锁后应恢复未锁定时的 full 范围（2/3 格）
                assert(sameCells(ranges, [{ row: 6, col: 2 }, { row: 7, col: 1 }]), '清锁后 A 应恢复未锁定时的 down-left 2/3 格范围，实际 ' + q(ranges));

                // 新方向放目标：A 在 down-left 第 2 格 (6,2)
                const enemy2 = placeEnemy(m, 6, 2, 90);
                fm.checkAllFormations(1);
                assert(enemy2.health < 90, '方向变化后应按新方向 down-left 自动命中 (6,2)');
                assert(A.autoAttackRangeLock && A.autoAttackRangeLock.direction === 'down-left', '重新自动攻击后应锁新方向 down-left，实际 ' + q(A.autoAttackRangeLock && A.autoAttackRangeLock.direction));
                assert(sameCells(fm.getMemberAttackRanges(A), [{ row: 6, col: 2 }, { row: 7, col: 1 }]), '新锁相对范围应为 down-left 2/3 格：' + q(fm.getMemberAttackRanges(A)));
            } finally { m.dispose(); }
        }
        // B) 阵型解散 → 清锁；恢复同一成员重组 → 不沿用旧锁
        {
            const m = newMatch();
            try {
                const g = m.game;
                const fm = g.formationManager;
                const pieces = [
                    placeType(m, 'spearman', 1, 3, 3),
                    placeType(m, 'spearman', 1, 5, 3),
                    placeType(m, 'spearman', 1, 4, 4)
                ];
                fm.refreshRegistry();
                const enemy = placeEnemy(m, 3, 0, 90);
                fm.checkAllFormations(1);
                assert(enemy.health < 90 && pieces[0].autoAttackRangeLock && pieces[0].autoAttackRangeLock.direction === 'left', '前置：3_3 应锁 left');
                // 移走 5_3：楔形解散
                const removed = pieces[1];
                g.grid[5][3] = null;
                fm.refreshRegistry();
                assert(!pieces[0].autoAttackRangeLock && !fm.getAutoAttackLock(pieces[0]), '阵型解散后 3_3 的锁应清除');
                // 恢复 5_3：同成员重组，不恢复旧锁
                g.grid[5][3] = removed;
                fm.refreshRegistry();
                assert(!pieces[0].autoAttackRangeLock && !fm.getAutoAttackLock(pieces[0]), '恢复同一成员重组后不应沿用旧锁');
                return '方向 down-right→down-left 清锁并按新方向重锁；解散清锁；重组不复活旧锁';
            } finally { m.dispose(); }
        }
    });

    await check('L5 旧锁对象 / 旧存档兼容：带绝对 cells 的旧锁可读档，丢弃 cells 后按当前位置重算', async () => {
        const m = newMatch();
        let m2 = null;
        try {
            const g = m.game;
            const fm = g.formationManager;
            const { center, tl, tr, bl, br } = placeX(m);
            const upEnemy = placeEnemy(m, 2, 5, 90);
            fm.checkAllFormations(1);
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '前置：center 应锁 up');
            const signature = center.autoAttackRangeLock.signature;

            // 旧版锁结构：带绝对 cells（且缺少 isDiagonal）；此时 formation 仍在原位
            const legacyCells = [{ row: 2, col: 5 }, { row: 1, col: 5 }];
            center.autoAttackRangeLock = {
                formationId: center.autoAttackRangeLock.formationId,
                kind: 'spearman_wedge',
                direction: 'up',
                cells: legacyCells,
                formationOwned: false,
                signature,
                createdAtPhase: 0,
                expiresAtPhase: 1
            };
            g.grid[2][5] = null;
            // 整组上移 1 格：旧绝对 cells 现在相对新位置是前方第 2/3 格；旧锁读取时必须丢弃 cells 重新按方向算
            shiftPieces(m, [center, tl, tr, bl, br], -1, 0);
            const normalized = fm.getAutoAttackLock(center);
            assert(normalized && normalized.direction === 'up' && normalized.kind === 'spearman_wedge', '旧锁应被标准化为 up 方向：' + q(normalized));
            assert(!('cells' in normalized), '旧锁的绝对 cells 应被丢弃：' + q(normalized));
            const ranges = fm.getMemberAttackRanges(center);
            assert(sameCells(ranges, [{ row: 1, col: 5 }, { row: 0, col: 5 }]), '旧锁应按移动后当前位置算出前方 3/4 格 (1,5)/(0,5)，实际 ' + q(ranges));

            // 旧存档（legacy cells 已在上一步被标准化为无 cells 的新锁；再手工构造一份带 cells 的旧存档验证读档）
            const snap = m.snapshot();
            const savedPiece = snap.save.pieces.find(p => p.id === center.id);
            assert(savedPiece && savedPiece.autoAttackRangeLock, '快照应保存锁定');
            assert(!('cells' in savedPiece.autoAttackRangeLock), '新快照不应保存绝对 cells：' + q(savedPiece.autoAttackRangeLock));
            // 模拟旧版客户端/旧存档：给保存数据塞回旧结构（绝对 cells）
            savedPiece.autoAttackRangeLock = {
                formationId: savedPiece.autoAttackRangeLock.formationId,
                kind: 'spearman_wedge',
                direction: 'up',
                cells: [{ row: 2, col: 5 }, { row: 1, col: 5 }],
                formationOwned: false,
                signature: savedPiece.autoAttackRangeLock.signature,
                createdAtPhase: 0,
                expiresAtPhase: 1
            };
            m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard', resumeState: snap });
            const restored = m2.unitById(center.id);
            const rlock = m2.game.formationManager.getAutoAttackLock(restored);
            assert(rlock && rlock.direction === 'up', '旧存档读档后旧锁应恢复方向：' + q(rlock));
            assert(!('cells' in rlock), '旧存档读档后绝对 cells 应被丢弃：' + q(rlock));
            const rranges = m2.game.formationManager.getMemberAttackRanges(restored);
            assert(sameCells(rranges, [{ row: 1, col: 5 }, { row: 0, col: 5 }]), '旧存档恢复后应按当前位置算 range=(1,5)/(0,5)，实际 ' + q(rranges));

            // 旧锁缺 direction：用 cells 相对当前单位位置反推方向；缺 kind 时从 formationId 推断
            const p2 = m2.unitById(center.id);
            const currentLock = p2.autoAttackRangeLock;
            const sig2 = currentLock.signature;
            p2.autoAttackRangeLock = {
                formationId: currentLock.formationId,
                // kind 缺失
                cells: [{ row: 1, col: 5 }, { row: 0, col: 5 }],
                formationOwned: false,
                signature: sig2,
                createdAtPhase: 0,
                expiresAtPhase: 1
            };
            const inferred = m2.game.formationManager.getAutoAttackLock(p2);
            assert(inferred && inferred.kind === 'spearman_wedge' && inferred.direction === 'up', '缺 kind/direction 的旧锁应从 formationId 与 cells 推断：' + q(inferred));
            assert(sameCells(m2.game.formationManager.getMemberAttackRanges(p2), [{ row: 1, col: 5 }, { row: 0, col: 5 }]), '反推后范围仍按当前位置重算');

            // 紧凑存档往返：保留锁定元数据，不保留绝对 cells
            const SaveCodec = gv('SaveCodec');
            const compact = SaveCodec.serializePieceCompact(p2);
            const decoded = SaveCodec.deserializePieceCompact(compact);
            assert(decoded.autoAttackRangeLock && decoded.autoAttackRangeLock.direction === 'up', 'SaveCodec 应保留锁定方向');
            assert(!('cells' in decoded.autoAttackRangeLock), 'SaveCodec 紧凑存档不应包含绝对 cells');
            return '旧锁内存标准化（丢弃 cells、移动后重算 3/4 格）；旧存档续玩恢复；缺 kind/direction 由 cells 反推；SaveCodec 往返均兼容';
        } finally { m.dispose(); if (m2) m2.dispose(); }
    });

    /**
     * gq7p 快照几何回归：
     *   中心 (12,21) + 四角 (11,21)/(12,20)/(12,22)/(13,21) 构成 X 形斜向长矛阵；
     *   P2 战斧兵移动到 (16,24) 时，只有 down-right 楔形的下方成员 Lisa (13,21) 的
     *   “前方第 3 格”覆盖 (16,24)。旧实现会把该楔形 3 人全部锁定/播放动画。
     */
    function runGq7pGeometry(m, ids, source) {
        const g = m.game;
        const fm = g.formationManager;
        const mgr = g.spearmanManager;
        const center = g.unitRegistry.getById(ids.center);
        const bottom = g.unitRegistry.getById(ids.bottom);
        const right = g.unitRegistry.getById(ids.right);
        const axe = g.unitRegistry.getById(ids.axe);
        assert(center && bottom && right && axe, `gq7p(${source}) 缺少关键单位：` + q({ center: !!center, bottom: !!bottom, right: !!right, axe: !!axe }));

        // 旧快照自带上一阶段的绝对 cells 旧锁：读取后应立即标准化为只含方向（不崩）
        const legacyLock = center.autoAttackRangeLock;
        assert(legacyLock && legacyLock.direction === 'down-right', `gq7p(${source}) 前置：应存在 down-right 锁定`);
        const normalized = fm.getAutoAttackLock(center);
        assert(normalized && normalized.direction === 'down-right', `gq7p(${source}) 旧锁应保留 down-right 方向：` + q(normalized && normalized.direction));
        assert(!('cells' in normalized), `gq7p(${source}) 旧锁读取后应丢弃绝对 cells`);
        assert(sameCells(fm.getMemberAttackRanges(center), [{ row: 14, col: 23 }, { row: 15, col: 24 }]), `gq7p(${source}) 旧锁范围应按 center(12,21) 当前位置重算：` + q(fm.getMemberAttackRanges(center)));

        // 从“尚未自动攻击”的状态重放 P2 战斧兵移动路径
        resetSpearmanLocks(g, mgr);
        const allSpearmen = g.unitRegistry.getAll().filter(p => p && !p.isDead && p.type === 'spearman' && p.player === 1);
        const anims = spyAnimations(mgr);
        // 用足够高的生命/无护甲，避免中途死亡掩盖多步移动回归
        axe.health = 100; axe.maxHealth = 100;
        axe.armor = null; axe.maxArmorDurability = 0;
        if (g.grid[axe.row] && g.grid[axe.row][axe.col] === axe) g.grid[axe.row][axe.col] = null;
        axe.row = 14; axe.col = 22; axe.occupiedCells = [{ row: 14, col: 22 }]; g.grid[14][22] = axe;

        const path = [[16, 24], [15, 23], [14, 22]];
        const steps = [];
        for (const [row, col] of path) {
            if (g.grid[axe.row] && g.grid[axe.row][axe.col] === axe) g.grid[axe.row][axe.col] = null;
            axe.row = row; axe.col = col; axe.occupiedCells = [{ row, col }]; g.grid[row][col] = axe;
            anims.length = 0;
            g.checkForAttacks();
            mgr.checkAndExecuteOutOfTurnAttacks(axe);
            const lockedNow = allSpearmen.filter(p => p.autoAttackRangeLock).map(p => p.id);
            steps.push({ row, col, anims: anims.map(a => a.id), locked: lockedNow, axeHp: axe.health });
        }

        // 第一步 (16,24)：只应播放/只应锁定 bottom（Lisa），其余 13 名长矛兵不锁不播
        const first = steps[0];
        assert(q(first.anims) === q([bottom.id]), `gq7p(${source}) 移动至 (16,24) 应只播放 Lisa，实际 ` + q(first.anims.map(id => allSpearmen.find(p => p.id === id)?.name || id)));
        assert(q(first.locked) === q([bottom.id]), `gq7p(${source}) 移动至 (16,24) 应只锁定 Lisa，实际锁定 ` + q(first.locked.map(id => allSpearmen.find(p => p.id === id)?.name || id)));
        assert(first.axeHp < 100, `gq7p(${source}) 移动至 (16,24) 应实际命中战斧兵`);
        assert(!center.autoAttackRangeLock && !right.autoAttackRangeLock, `gq7p(${source}) 同楔形的 center/right 不应被同步锁定`);
        // 后续移动：同一楔形本回合已出招，不应再让其他长矛兵播动画/被锁
        for (const step of steps.slice(1)) {
            for (const id of step.anims) assert(id === bottom.id, `gq7p(${source}) (${step.row},${step.col}) 不应有 Lisa 之外的成员播放动画：` + q(step.anims));
            assert(step.locked.length === 1 && step.locked[0] === bottom.id, `gq7p(${source}) (${step.row},${step.col}) 锁定集合应始终只有 Lisa：` + q(step.locked));
        }
        // Lisa 锁方向 down-right、无绝对 cells；范围 = 自身当前位置 (13,21) 前方 2/3 格
        const lisaLock = fm.getAutoAttackLock(bottom);
        assert(lisaLock && lisaLock.direction === 'down-right' && lisaLock.kind === 'spearman_wedge_diagonal', `gq7p(${source}) Lisa 应锁 down-right 斜向楔形：` + q(lisaLock));
        assert(!('cells' in lisaLock), `gq7p(${source}) Lisa 锁不应带绝对 cells`);
        assert(sameCells(fm.getMemberAttackRanges(bottom), [{ row: 15, col: 23 }, { row: 16, col: 24 }]), `gq7p(${source}) Lisa 锁定范围应为自身 down-right 2/3 格：` + q(fm.getMemberAttackRanges(bottom)));
        return `${source}: (16,24) 仅 Lisa 播/锁（${first.anims.length} 次动画，1 人锁定）；center/right 等 13 人不锁不播；后续移动无其他成员触发`;
    }

    await check('L6 gq7p 快照几何回归：P2 战斧兵移动路径只有 Lisa 覆盖时，只锁/只播 Lisa（不是全组）', async () => {
        // 1) 真实快照（存在时优先；.out 不入公共仓库，缺失时用等价构造局面）
        if (fs.existsSync(GQ7P_SNAPSHOT)) {
            let raw = null;
            try {
                let text = fs.readFileSync(GQ7P_SNAPSHOT, 'utf8');
                if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // 快照文件带 BOM
                raw = JSON.parse(text);
            } catch (_) { raw = null; }
            const save = raw && raw.bug && raw.bug.snapshot && raw.bug.snapshot.save;
            if (save) {
                const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
                try {
                    m.game.saveManager.applySaveData(JSON.parse(JSON.stringify(save)));
                    assert(m.game.unitRegistry.getAll().filter(p => p.type === 'spearman' && p.player === 1 && !p.isDead).length === 14, '快照 P1 应有 14 名存活长矛兵');
                    return runGq7pGeometry(m, GQ7P, 'gq7p 真实快照');
                } finally { m.dispose(); }
            }
        }
        // 2) 等价构造局面（与快照相同几何：X 形斜向长矛阵 + 战斧兵在 (16,24)）
        const m = newMatch();
        try {
            const g = m.game;
            const cells = [[11, 21], [12, 20], [12, 21], [12, 22], [13, 21]];
            const pieces = cells.map(([r, c]) => placeType(m, 'spearman', 1, r, c));
            const axe = placeEnemy(m, 16, 24, 100, 'axe_warrior');
            axe.armor = null; axe.maxArmorDurability = 0;
            g.formationManager.refreshRegistry();
            // 构造一个旧版带 cells 的锁，走与真实快照相同的兼容路径
            const center = g.grid[12][21];
            const bottom = g.grid[13][21];
            const right = g.grid[12][22];
            const oldLock = {
                formationId: 'spearman_wedge_diagonal|1|' + [center.id, bottom.id, right.id].sort().join(','),
                kind: 'spearman_wedge_diagonal',
                direction: 'down-right',
                cells: [{ row: 14, col: 23 }, { row: 15, col: 24 }],
                formationOwned: false,
                signature: g.formationManager._autoLockSignatureFor(g.formationManager.getFormationsForPiece(center.id)),
                createdAtPhase: g.formationManager._phaseSerial(),
                expiresAtPhase: g.formationManager._phaseSerial() + 1
            };
            center.autoAttackRangeLock = oldLock;
            // 不立即 refreshRegistry：让 runGq7pGeometry 按真实读档路径把带 cells 的旧锁标准化
            return runGq7pGeometry(m, { center: center.id, bottom: bottom.id, right: right.id, axe: axe.id }, '构造等价局面');
        } finally { m.dispose(); }
    });

    console.log('\n' + '─'.repeat(64));
    console.log(`长矛兵逐单位相对锁定 / gq7p 回归测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
