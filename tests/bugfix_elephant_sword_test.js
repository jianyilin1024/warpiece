#!/usr/bin/env node
/**
 * bugfix_elephant_sword_test.js — 公共 BUG 板 2026-12-22 三条 open bug 回归（无头）
 *
 *  ① bug-20261222-034929-h9k1：象兵占两格 → 锚点+朝向格必须互斥占用；斜向放置/移动/转向/批量/
 *     读档/训练合成都不能让别的单位占进象兵任一格；象兵移动不再推挤/踩死占格单位；斜向朝向的
 *     视觉摆放与逻辑两格一致（旧实现按 min(row),min(col) 横着盖住不属于象兵的那一格）。
 *  ② bug-20261222-035224-cs9t：剑兵只有合法 2 人斜向传统阵（2×2 对角 2 剑兵）才能攻击/迎击；
 *     单剑兵 / 死者残留 / piece.formations 残留一律不能攻击；服务端权威同门禁。
 *  ③ bug-20261222-035347-8bxg：通用“贴邻反击”让弓手/象兵等主动单位变成被动攻击 → 已停用；
 *     移动进弓手射线/象兵近战范围不再掉血；象兵主动近战/远程与 AI 路径保留。
 *
 * 用法：node tests/bugfix_elephant_sword_test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { AuthoritativeMatch } = require('../server/engine/match');

const ROOT = path.resolve(__dirname, '..');
const SNAP = name => path.join(ROOT, '.out', 'qa', 'bugs-turn83', name + '.json');
const hasSnapshot = name => fs.existsSync(SNAP(name));
function loadBug(name) {
    return JSON.parse(fs.readFileSync(SNAP(name), 'utf8').replace(/^\uFEFF/, '')).bug;
}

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

/* ─── 真实管理器组合（AuthoritativeMatch 的 game，无渲染） ─── */
function fresh(mode = 'standard') {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode });
    const g = m.game;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    if (g.unitRegistry) g.unitRegistry.clear();
    if (Array.isArray(g.pieces)) g.pieces.length = 0;
    g.playerManager.players[1].units.length = 0;
    g.playerManager.players[2].units.length = 0;
    g.fogOfWarManager.fogEnabled = false;
    g.playerManager.currentPlayerId = 1;
    g.playerManager.players[1].actionPoints = 100;
    g.playerManager.players[2].actionPoints = 100;
    g.playerManager.players[1].gold = 100000;
    g.playerManager.players[2].gold = 100000;
    g._deferWorldEffects = false;
    return { m, g };
}
function put(g, type, player, row, col, direction = null) {
    const prev = g._deferWorldEffects;
    g._deferWorldEffects = true; // 不在放置瞬间自动触发阵型攻击/迷雾，测试自己显式触发
    let piece = null;
    try { piece = g.placePiece(row, col, player, type, direction); } finally { g._deferWorldEffects = prev; }
    assert(piece, `放置失败 ${type} p${player} @${row},${col}`);
    return piece;
}
function occOf(piece) { return (piece.occupiedCells || []).map(c => `${c.row},${c.col}`).sort().join(' '); }
function gridOwners(g, cellRow, cellCol) {
    return g.unitRegistry.getAll().filter(p => !p.isDead &&
        (p.occupiedCells || []).some(c => c.row === cellRow && c.col === cellCol)).map(p => p.type);
}
function clearAttackLog(g) {
    g.attackManager._attackRecords.clear();
    g.attackManager._targetDamageThisTurn.clear();
}
function makeFakeElement() {
    const style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
        getPropertyValue(k) { return this[k] || ''; }
    };
    const classes = new Set();
    const img = { src: '', style: {} };
    return {
        style, dataset: {}, classList: {
            add(n) { classes.add(n); },
            remove(n) { classes.delete(n); },
            contains(n) { return classes.has(n); },
            toggle(n, force) {
                const on = force === undefined ? !classes.has(n) : !!force;
                if (on) classes.add(n); else classes.delete(n);
                return on;
            }
        },
        querySelector(sel) { return sel === 'img' ? img : null; },
        appendChild() {}, remove() {}, _img: img, _classes: classes
    };
}

async function main() {
    console.log('\n象兵占格 / 剑兵双人门禁 / 去除通用被动反击 回归（无头）');
    console.log('='.repeat(72));

    /* ══════════════ A. h9k1 象兵两格互斥 ══════════════ */
    await check('A1 继有 getUnitOccupiedCells 8 向与 calculateOccupiedCells 完全一致', () => {
        const { m, g } = fresh();
        try {
            const dirs = ['up', 'down', 'left', 'right', 'up-left', 'up-right', 'down-left', 'down-right'];
            for (const dir of dirs) {
                const a = g.gridManager.getUnitOccupiedCells('elephant_warrior', 10, 10, dir)
                    .map(c => `${c.row},${c.col}`).sort().join(' ');
                const b = g.elephantWarriorManager.calculateOccupiedCells(10, 10, dir)
                    .map(c => `${c.row},${c.col}`).sort().join(' ');
                assert(a === b, `${dir}: grid_manager=${a} ≠ elephant_manager=${b}`);
            }
            const dl = g.gridManager.getUnitOccupiedCells('elephant_warrior', 10, 10, 'down-left')
                .map(c => `${c.row},${c.col}`).sort().join(' ');
            assert(dl === '10,10 11,9', 'down-left 应占 (10,10)+(11,9)，实际 ' + dl);
            return '8 向全部一致；down-left → (10,10)+(11,9)';
        } finally { m.dispose(); }
    });

    await check('A2 斜向部署：两格都入 grid，别的单位不能放置/移动到任一占据格', () => {
        const { m, g } = fresh();
        try {
            // down-left 象兵：锚点 (20,20) + 头部格 (21,19)
            const el = put(g, 'elephant_warrior', 2, 20, 20, 'down-left');
            assert(occOf(el) === '20,20 21,19', '斜向放置占格错误：' + occOf(el));
            assert(g.grid[20][20] === el && g.grid[21][19] === el, 'grid 两格未都指向象兵');
            assert(g.grid[20][19] == null, '错误占格 (20,19) 不应被象兵占用');

            // 不能把新单位部署到锚点格 / 头部格
            assert(g.placePiece(20, 20, 1, 'civilian') === null, '锚点格仍可放置新单位');
            assert(g.placePiece(21, 19, 1, 'civilian') === null, '头部格仍可放置新单位（旧 getUnitOccupiedCells 缺对角）');

            // 不能移动到头部格
            const p1 = put(g, 'civilian', 1, 21, 20);
            g.playerManager.currentPlayerId = 1;
            g.movementManager.pieceMoves = {}; g.movementManager.movedPieces = new Set();
            g.movementManager.movePiece(21, 20, 21, 19, { skipThreatConfirm: true });
            assert(p1.row === 21 && p1.col === 20, '普通单位移动进了象兵头部格 (21,19)：' + p1.row + ',' + p1.col);
            assert(g.grid[21][19] === el, '头部格 grid 被覆盖');
            // 移动/转向后仍保持 2 格（象兵属于 P2，切到 P2 行动方）
            g.playerManager.currentPlayerId = 2;
            g.movementManager.changeDirection(el, 'left');
            assert(occOf(el) === '20,19 20,20', '转向 left 后占格错误：' + occOf(el));
            assert(g.grid[20][19] === el && g.grid[21][19] == null, '转向后旧格/新格 grid 未正确清理/写入');
            return 'down-left occ=(20,20)(21,19)；放置/移动均被拒；转向后旧格清空';
        } finally { m.dispose(); }
    });

    await check('A3 象兵移动：目标格被普通单位占用 → 阻止（不推挤/不践踏/不扣 AP）；空格才可前进', () => {
        const { m, g } = fresh();
        try {
            const el = put(g, 'elephant_warrior', 1, 10, 10); // 默认朝右，占 (10,10)+(10,11)
            const next = put(g, 'civilian', 2, 10, 12, 'right');
            next.health = 8; next.maxHealth = 8;
            const hp0 = next.health;
            g.playerManager.currentPlayerId = 1;
            g.movementManager.pieceMoves = {}; g.movementManager.movedPieces = new Set();
            const ap0 = g.playerManager.getActionPoints(1);
            const ok = g.movementManager.moveElephantWarrior(10, 10, 10, 11, el);
            assert(ok === false, '目标格有单位时象兵移动应被阻止');
            assert(el.row === 10 && el.col === 10 && occOf(el) === '10,10 10,11', '被阻后象兵位置/占格改变：' + occOf(el));
            assert(next.row === 10 && next.col === 12 && next.health === hp0 && !next.isDead, '被阻时普通单位不应被推走/受伤');
            assert(g.playerManager.getActionPoints(1) === ap0, '被阻移动不应扣行动点：' + ap0 + '→' + g.playerManager.getActionPoints(1));
            assert(g.attackManager._attackRecords.size === 0, '移动撞人不应产生攻击记录');

            // 移开阻挡 → 可以前进；旧格清空、新两格正确
            g.grid[10][12] = null;
            const ok2 = g.movementManager.moveElephantWarrior(10, 10, 10, 11, el);
            assert(ok2 === true, '空格时象兵应可前进');
            assert(el.row === 10 && el.col === 11 && occOf(el) === '10,11 10,12', '移动后占格错误：' + occOf(el));
            assert(g.grid[10][10] == null && g.grid[10][11] === el && g.grid[10][12] === el, '移动后 grid 旧格/新格不一致');
            return '占位时 blocked：不扣点/不推/不伤；移开后前进，旧格清空，仍占 2 格';
        } finally { m.dispose(); }
    });

    await check('A4 象兵转向：头部格被占 → 拒绝；空则按 8 向重算两格并清旧格', () => {
        const { m, g } = fresh();
        try {
            const el = put(g, 'elephant_warrior', 1, 10, 10, 'right'); // occ (10,10)+(10,11)
            const blocker = put(g, 'civilian', 2, 9, 10); // up 的头部格 (9,10)
            g.playerManager.currentPlayerId = 1;
            const okBlocked = g.elephantWarriorManager.rotateToDirection(el, 'up');
            assert(okBlocked === false, '头部格被占时转向应被拒绝');
            assert(el.direction === 'right' && occOf(el) === '10,10 10,11', '被拒转向改变了朝向/占格');
            assert(blocker.row === 9 && blocker.col === 10, '被拒转向不应推挤占格单位');
            g.grid[9][10] = null;
            const ok = g.elephantWarriorManager.rotateToDirection(el, 'up');
            assert(ok === true && el.direction === 'up', '空闲头部格应可转向 up');
            assert(occOf(el) === '10,10 9,10', '转向 up 后占格应为 (10,10)+(9,10)，实际 ' + occOf(el));
            assert(g.grid[10][11] == null && g.grid[9][10] === el && g.grid[10][10] === el, '转向后 grid 旧头格未清/新头格未写');
            // 斜向转向
            g.grid[8][9] = null;
            const okDiag = g.elephantWarriorManager.rotateToDirection(el, 'up-left');
            assert(okDiag === true && occOf(el) === '10,10 9,9', '斜向转向 up-left 占格错误：' + occOf(el));
            assert(g.grid[9][9] === el && g.grid[9][10] == null, '斜向转向后 grid 不一致');
            return 'up 被占拒绝（无副作用）；空则转向 up-left → (10,10)+(9,9)，旧格清空';
        } finally { m.dispose(); }
    });

    await check('A5 框选/批量移动含象兵：整组拒绝，象兵保持 2 格（旧实现会变 3×3 九格）', () => {
        const { m, g } = fresh();
        try {
            const el = put(g, 'elephant_warrior', 2, 20, 20, 'left'); // occ (20,20)+(20,19)
            const civ = put(g, 'civilian', 2, 10, 10);
            g.playerManager.currentPlayerId = 2;
            g.movementManager.pieceMoves = {}; g.movementManager.movedPieces = new Set();
            g.selectedPieces = [el, civ];
            const ap0 = g.playerManager.getActionPoints(2);
            g.movementManager.batchMovePieces(0, -1);
            assert(occOf(el) === '20,19 20,20', '批量移动把象兵占格改坏了：' + occOf(el));
            assert(el.row === 20 && el.col === 20, '含象兵的批量移动应整组拒绝（象兵移动了）');
            assert(civ.row === 10 && civ.col === 10, '整组全有或全无：同组平民不应单独移动');
            assert(g.playerManager.getActionPoints(2) === ap0, '整组拒绝不应扣 AP');
            let jackCells = 0;
            for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) if (g.grid[r][c] === el) jackCells++;
            assert(jackCells === 2, 'grid 中象兵格数应为 2，实际 ' + jackCells);
            return '含象兵 batchMovePieces 整组拒绝：AP 不变、象兵仍 2 格、同组平民未动';
        } finally { m.dispose(); }
    });

    await check('A6 旧存储缺 occupiedCells：读档按朝向补全两格并写入 grid', () => {
        const { m, g } = fresh();
        try {
            // 旧存档形态：象兵只带锚点（无 occupiedCells / 或只有 1 格）
            const save = {
                type: 'game_save', gridSizeX: 12, gridSizeY: 12,
                grid: Array.from({ length: 12 }, () => Array.from({ length: 12 }, () => ({ terrainType: 'plains', height: 0, states: [] }))),
                pieces: [{
                    id: 'old_ele', name: '旧象兵', player: 2, row: 6, col: 6, type: 'elephant_warrior',
                    health: 32, maxHealth: 32, direction: 'down-left', isDead: false
                }],
                playerStats: { 1: { actionPoints: 8, gold: 0, trainingPoints: 0 }, 2: { actionPoints: 8, gold: 0, trainingPoints: 0 } },
                bases: {}, trainingCamps: {}, campfires: {}
            };
            g.saveManager.applySaveData(save);
            const el = g.grid[6][6];
            assert(el && el.type === 'elephant_warrior', '读档后锚点格没有象兵');
            assert(occOf(el) === '6,6 7,5', '旧存档象兵未按 down-left 补全两格：' + occOf(el));
            assert(g.grid[6][6] === el && g.grid[7][5] === el, '读档后 grid 两格未都指向象兵（头部格空着可被占）');
            // 头部格不能被别的单位占
            assert(g.placePiece(7, 5, 1, 'civilian') === null, '读档后头部格 (7,5) 仍可放置单位');
            return '旧存档无 oc → 朝向 down-left 补全 (6,6)+(7,5)，grid 两格均占用，头部格不可放置';
        } finally { m.dispose(); }
    });

    await check('A7 训练合成象兵：第二格被其它单位占用 → 拒绝且不扣金币/不改棋盘；材料占着头部格 → 可合成', () => {
        const { m, g } = fresh();
        try {
            g.playerManager.currentPlayerId = 1;
            g.renderPiece = () => {}; g.removePieceFromLayer = () => {};
            const knight = put(g, 'knight', 1, 10, 10, 'right');
            const cav = put(g, 'cavalry', 1, 8, 8, 'right');
            const blocker = put(g, 'civilian', 1, 10, 11); // 朝右象兵的头部格
            g.selectedPieces = [knight, cav];
            const gold0 = g.playerManager.getGold(1);
            g.trainingManager.batchTrainToElephantWarrior();
            assert(g.playerManager.getGold(1) === gold0, '合成失败仍扣了金币：' + gold0 + '→' + g.playerManager.getGold(1));
            assert(g.grid[10][10] === knight && g.grid[8][8] === cav, '合成失败却移除了材料');
            assert(g.grid[10][11] === blocker && !blocker.isDead, '合成失败覆盖了第二格上的单位');
            assert(!g.unitRegistry.getByType('elephant_warrior').length, '合成失败仍产生了象兵');

            // 成功路径：轻骑兵材料正站在第二格（材料自身格不算阻挡）
            const { m: m2, g: g2 } = fresh();
            try {
                g2.playerManager.currentPlayerId = 1;
                g2.renderPiece = () => {}; g2.removePieceFromLayer = () => {};
                const k2 = put(g2, 'knight', 1, 10, 10, 'right');
                const c2 = put(g2, 'cavalry', 1, 10, 11, 'right');
                g2.selectedPieces = [k2, c2];
                const goldA = g2.playerManager.getGold(1);
                g2.trainingManager.batchTrainToElephantWarrior();
                const el = g2.grid[10][10];
                assert(el && el.type === 'elephant_warrior', '材料占着头部格时合成应成功');
                assert(occOf(el) === '10,10 10,11' && g2.grid[10][11] === el, '合成后象兵两格 grid 不正确：' + occOf(el));
                assert(g2.playerManager.getGold(1) === goldA - 48, '合成应扣 48 金币');
                const units1 = g2.playerManager.players[1].units;
                assert(units1.includes(el) && !units1.includes(k2) && !units1.includes(c2), '合成后玩家 units 列表未移除材料');
                return '第二格被平民占用 → 不扣费/不覆盖/不合成；材料占头部格 → 合成成功、两格 grid、扣 48 金、材料移出';
            } finally { m2.dispose(); }
        } finally { m.dispose(); }
    });

    await check('A8 斜向象兵视觉定位：图片沿“锚点↔朝向格”对角线摆放，与逻辑两格一致（h9k1 现场）', () => {
        const { m, g } = fresh();
        try {
            const el = put(g, 'elephant_warrior', 2, 20, 20, 'down-left'); // occ (20,20)+(21,19)
            const fake = makeFakeElement();
            // 服务端 sandbox 的 document.querySelector 返回通用桩；这里让代码走 getPieceElement 的假元素
            m.sandbox.document.querySelector = () => null;
            g.getPieceElement = () => fake;
            g.elephantWarriorManager.updateDirectionVisual(el);
            assert(fake.classList.contains('orientation-diagonal'), '斜向象兵未加 orientation-diagonal 类');
            assert(fake.style['--ele-diag-rot'] === '-45deg', 'down-left 旋转角应为 -45deg，实际 ' + fake.style['--ele-diag-rot']);
            // 图片中心应位于两逻辑格中心连线中点（服务端沙箱 GAME_CONFIG fallback：CELL_SIZE 30 + GAP 1 → pitch 31，
            // 2026-12-23 视觉几何统一后格中心 = pitch/2 = 15.5，不再有 .grid 2px 边框偏移）
            // down-left: anchor (20,20) + head (21,19) → cx=((20+19)/2)*31+15.5=620, cy=((20+21)/2)*31+15.5=651
            const left = parseFloat(fake.style.left), top = parseFloat(fake.style.top);
            assert(Math.abs((left + 30.5) - 620) < 0.01 && Math.abs((top + 15) - 651) < 0.01,
                '斜向象兵图片中心不在两格中点：left=' + left + ' top=' + top);
            // 顺时针转 left 则回正向
            g.elephantWarriorManager.rotateToDirection(el, 'left');
            const fake2 = makeFakeElement(); g.getPieceElement = () => fake2;
            g.elephantWarriorManager.updateDirectionVisual(el);
            assert(!fake2.classList.contains('orientation-diagonal'), '正向（left）不应带 orientation-diagonal');

            // h9k1 快照现场：Katherine @ (14,26) dir down-left occ (14,26)+(15,25)；P1 斧兵在 (14,25)
            if (hasSnapshot('bug-20261222-034929-h9k1')) {
                const m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
                try {
                    const g2 = m2.game;
                    g2.saveManager.applySaveData(JSON.parse(JSON.stringify(loadBug('bug-20261222-034929-h9k1').snapshot.save)));
                    const kat = g2.grid[14][26];
                    assert(kat && kat.direction === 'down-left' && occOf(kat) === '14,26 15,25', 'h9k1 象兵占格异常：' + (kat && occOf(kat)));
                    const p1axe = g2.grid[14][25];
                    assert(p1axe && p1axe.player === 1, 'h9k1 (14,25) 应为 P1 斧兵（不属象兵占格）');
                    assert(!(kat.occupiedCells || []).some(c => c.row === 14 && c.col === 25), '象兵不应逻辑占用 (14,25)');
                    m2.sandbox.document.querySelector = () => null;
                    const f3 = makeFakeElement(); g2.getPieceElement = () => f3;
                    g2.elephantWarriorManager.updateDirectionVisual(kat);
                    m2.sandbox.document.querySelector = () => makeFakeElement();
                    const l3 = parseFloat(f3.style.left), t3 = parseFloat(f3.style.top);
                    // 两格中点（pitch 31，格中心偏移 15.5）：cx=((26+25)/2)*31+15.5=806, cy=((14+15)/2)*31+15.5=465
                    assert(Math.abs((l3 + 30.5) - 806) < 0.01 && Math.abs((t3 + 15) - 465) < 0.01,
                        'h9k1 斜向象兵图片仍按包围盒左上角定位（会压住 (14,25)）：left=' + l3 + ' top=' + t3);
                    assert(f3.style['--ele-diag-rot'] === '-45deg', 'h9k1 down-left 旋转角异常');
                } finally { m2.dispose(); }
            }
            return 'down-left 中心=(620,651)/旋转 -45°；h9k1 Katherine 中心=(806,465)，旧实现会画在 (14,25)+(14,26) 压住 P1 斧兵';
        } finally { m.dispose(); }
    });

    /* ══════════════ B. 8bxg / 被动攻击 ══════════════ */
    await check('B1 通用贴邻反击停用：弓手不再因敌人移动进射线而射击（8bxg 快照复现）', () => {
        const { m, g } = fresh();
        try {
            const archer = put(g, 'archer', 2, 10, 20, 'left');
            const moved = put(g, 'civilian', 1, 10, 16);
            g.unitRegistry.add(moved);
            const hp0 = moved.health;
            const ret = g.movementManager._executeAdjacentCounterattacks(moved);
            assert(ret === false, '通用反击应恒返回 false');
            assert(moved.health === hp0, '弓手仍被动射击：HP ' + hp0 + '→' + moved.health);
            assert(archer.hasAttacked === false, '弓手被标记 hasAttacked');
            return '弓手射程内移动：HP ' + hp0 + ' 不变、hasAttacked=false';
        } finally { m.dispose(); }
    });

    await check('B2 8bxg 快照：清掉旧反击标记后把 P1 单位移到 (25,28) → 不再掉血/死亡（真正杀手是弓手 Mark Fowler）', () => {
        if (!hasSnapshot('bug-20261222-035347-8bxg')) return '跳过（无 8bxg 快照）';
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const g = m.game;
            g.saveManager.applySaveData(JSON.parse(JSON.stringify(loadBug('bug-20261222-035347-8bxg').snapshot.save)));
            g.fogOfWarManager.fogEnabled = false;
            const archer = g.unitRegistry.getAll().find(p => p.id === 'unit_1797911314354_xwptzempd');
            const el = g.grid[28][26];
            const mover = g.grid[26][28];
            // 还原到“首次移动前”的回合外标记状态（快照里弓手 hasAttacked 为旧回合遗留 true）
            archer.hasAttacked = false; el.hasAttacked = false;
            clearAttackLog(g);
            g.playerManager.currentPlayerId = 1;
            g.playerManager.players[1].actionPoints = 100;
            g.movementManager.pieceMoves = {}; g.movementManager.movedPieces = new Set();
            const hp0 = mover.health;
            g.movementManager.movePiece(26, 28, 25, 28, { skipThreatConfirm: true });
            assert(mover.row === 25 && mover.col === 28, '移动未落位：' + mover.row + ',' + mover.col);
            assert(mover.health === hp0 && !mover.isDead, `移动后仍掉血/死亡：HP ${hp0}→${mover.health}, dead=${mover.isDead}`);
            assert(archer.hasAttacked === false && el.hasAttacked === false, '弓手/象兵被标记 hasAttacked');
            assert(g.attackManager._attackRecords.size === 0, '移动后产生了新的攻击记录：' + q([...g.attackManager._attackRecords]));
            return `P1 armor_destroyer 走到 (25,28)：HP ${hp0} 不变；无攻击记录；弓手/象兵均未反击（旧代码弓手 -6 致死）`;
        } finally { m.dispose(); }
    });

    await check('B3 8bxg/round3 快照：象兵不再对走进前方 3×3 的单位造成被动 8 点伤害；hasAttacked 不复位', () => {
        if (!hasSnapshot('bug-20261222-035224-cs9t')) return '跳过（无 round3 快照）';
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const g = m.game;
            g.saveManager.applySaveData(JSON.parse(JSON.stringify(loadBug('bug-20261222-035224-cs9t').snapshot.save)));
            g.fogOfWarManager.fogEnabled = false;
            const el = g.grid[28][26];
            const mover = g.grid[25][24];
            el.hasAttacked = false;
            clearAttackLog(g);
            g.playerManager.currentPlayerId = 1;
            g.playerManager.players[1].actionPoints = 100;
            g.movementManager.pieceMoves = {}; g.movementManager.movedPieces = new Set();
            const hp0 = mover.health;
            g.movementManager.movePiece(25, 24, 24, 24, { skipThreatConfirm: true });
            g.movementManager.movePiece(24, 24, 25, 24, { skipThreatConfirm: true });
            assert(mover.row === 25 && mover.col === 24, '移动未落位');
            assert(mover.health === hp0 && !mover.isDead, `走进象兵 3×3 仍被被动攻击：HP ${hp0}→${mover.health}`);
            assert(el.hasAttacked === false, '象兵被标记 hasAttacked');
            assert(g.attackManager._attackRecords.size === 0, '产生了被动攻击记录：' + q([...g.attackManager._attackRecords]));
            return `走到象兵近战 3×3 内 (25,24)：HP ${hp0} 不变、无攻击记录、象兵 hasAttacked=false`;
        } finally { m.dispose(); }
    });

    await check('B4 象兵主动近战/远程仍保留（玩家/AI 主动走管理器）', () => {
        const { m, g } = fresh();
        try {
            // 近战：朝右象兵 (10,10)+(10,11)，践踏中心 (10,12)，目标 (10,12)
            const el = put(g, 'elephant_warrior', 1, 10, 10, 'right');
            const target = put(g, 'civilian', 2, 10, 12);
            target.health = 40; target.maxHealth = 40;
            g.playerManager.currentPlayerId = 1;
            const targeted = g.keyboardHandler.executeUnitAttack(el);
            assert(targeted === true, '象兵主动近战应成功');
            assert(target.health < 40, '象兵近战应造成伤害（16 破甲 4），目标 HP=' + target.health);
            assert(el.elephantHasAttackedThisTurn === true, '近战应标记 elephantHasAttackedThisTurn');

            // 远程：新局，朝右象兵方向格 (10,11)，目标 (10,16) 在 16 格射线上
            let rangedHp = null;
            const { m: m2, g: g2 } = fresh();
            try {
                const e2 = put(g2, 'elephant_warrior', 1, 10, 10, 'right');
                const t2 = put(g2, 'civilian', 2, 10, 16);
                t2.health = 40; t2.maxHealth = 40;
                const ok = g2.elephantWarriorManager.executeRangedAttack(e2, { row: 10, col: 16 });
                assert(ok === true, '象兵主动远程应成功');
                assert(t2.health < 40, '象兵远程应造成伤害，目标 HP=' + t2.health);
                assert(e2.elephantHasAttackedThisTurn === true && e2.lastElephantAttackType === 'ranged', '远程应标记本回合已攻击');
                // 同回合第二次主动攻击仍被“每回合一次”限制
                assert(g2.elephantWarriorManager.executeRangedAttack(e2, { row: 10, col: 16 }) === false, '同回合不应能远程攻击第二次');
                rangedHp = t2.health;
            } finally { m2.dispose(); }
            return `主动近战 40→${target.health}（破甲 4）；主动远程 40→${rangedHp}；每回合一次限制保持`;
        } finally { m.dispose(); }
    });

    /* ══════════════ C. cs9t 剑兵双人门禁 ══════════════ */
    await check('C1 单剑兵：全部入口（自动/检查/空格/迎击/直接 executeAttack）均不攻击', () => {
        const { m, g } = fresh();
        try {
            const sword = put(g, 'sword_warrior', 2, 10, 10);
            const enemy = put(g, 'civilian', 1, 10, 11, {});
            enemy.health = 30; enemy.maxHealth = 30;
            g.playerManager.currentPlayerId = 2; // 剑兵方行动中
            g.formationManager.checkAllFormations(2);
            g.checkForAttacks();
            g.swordWarriorManager.checkAndExecuteAttacks(2);
            g.swordWarriorManager.checkAndExecuteOutOfTurnAttacks(enemy);
            assert(g.swordWarriorManager.handleAttackKey([sword]) === false, '单剑兵 handleAttackKey 不应攻击');
            assert(g.keyboardHandler.executeUnitAttack(sword) === false, '单剑兵 executeUnitAttack 不应攻击');
            assert(g.swordWarriorManager.executeAttack({ id: 'fake', pieces: [sword] }) === false, '单剑兵 executeAttack 不应攻击');
            assert(g.swordWarriorManager.getAttackPositions({ pieces: [sword] }).length === 0, '单剑兵不应有攻击格');
            assert(g.swordWarriorManager.getFormationGroupForPiece(sword) === null, '单剑兵不应有阵型组');
            assert(g.swordWarriorManager.findSwordWarriorFormationGroups(2).length === 0, '单剑兵不应识别为阵型');
            assert(enemy.health === 30 && !enemy.isDead, '单剑兵造成了伤害：HP=' + enemy.health);
            return '单剑兵：checkAllFormations/checkForAttacks/checkAndExecuteAttacks/迎击/handleAttackKey/executeUnitAttack/executeAttack 全不攻击';
        } finally { m.dispose(); }
    });

    await check('C2 合法 2 人斜向传统阵：自动攻击 / 手动空格 / 回合外迎击均生效（各用新局）', () => {
        // 自动攻击
        {
            const { m, g } = fresh();
            try {
                put(g, 'sword_warrior', 2, 10, 10);
                put(g, 'sword_warrior', 2, 11, 11);
                const enemy = put(g, 'civilian', 1, 9, 11); // 位于 (10,10)-(11,11) 对的攻击格
                enemy.health = 30; enemy.maxHealth = 30;
                g.formationManager.checkAllFormations(2);
                assert(enemy.health < 30, '合法双剑自动攻击未命中：HP=' + enemy.health);
                assert(g.swordWarriorManager.findSwordWarriorFormationGroups(2).length === 1, '合法对角双剑应识别为 1 组');
            } finally { m.dispose(); }
        }
        // 手动空格
        {
            const { m, g } = fresh();
            try {
                const a = put(g, 'sword_warrior', 2, 10, 10);
                put(g, 'sword_warrior', 2, 11, 11);
                const enemy = put(g, 'civilian', 1, 9, 11);
                enemy.health = 30; enemy.maxHealth = 30;
                g.playerManager.currentPlayerId = 2;
                const ok = g.swordWarriorManager.handleAttackKey([a]);
                assert(ok === true && enemy.health < 30, '合法双剑手动攻击未命中');
            } finally { m.dispose(); }
        }
        // 回合外迎击（敌方移动进阵型攻击格）
        {
            const { m, g } = fresh();
            try {
                put(g, 'sword_warrior', 2, 10, 10);
                put(g, 'sword_warrior', 2, 11, 11);
                const enemy = put(g, 'civilian', 1, 9, 11);
                enemy.health = 30; enemy.maxHealth = 30;
                g.playerManager.currentPlayerId = 2;
                g.swordWarriorManager.checkAndExecuteOutOfTurnAttacks(enemy);
                assert(enemy.health < 30, '合法双剑回合外迎击未命中');
            } finally { m.dispose(); }
        }
        return '自动：27左右；手动空格命中；回合外迎击命中';
    });

    await check('C3 阵型残留/死者残留：一把剑兵 + 旧 piece.formations / 仍在 grid 的尸体 → 不识别、不自动攻击', () => {
        const { m, g } = fresh();
        try {
            const a = put(g, 'sword_warrior', 2, 10, 10);
            const b = put(g, 'sword_warrior', 2, 11, 11);
            const enemy1 = put(g, 'civilian', 1, 9, 11);
            enemy1.health = 30; enemy1.maxHealth = 30;
            g.formationManager.checkAllFormations(2);
            assert(enemy1.health < 30, '前置：合法双剑应先命中');

            // 模拟“伙伴已死但残留 formations”——通过正常死亡清掉 b 的 grid 后，手工把旧阵型 id 塞回两把剑
            g.handleUnitDeath(b);
            assert(g.grid[11][11] == null && b.isDead, '死亡清理异常');
            const staleId = 'sword_traditional-10,10-11,11';
            a.formations = new Map([[staleId, 'sword_traditional']]);
            b.formations = new Map([[staleId, 'sword_traditional']]);
            const enemy2 = put(g, 'civilian', 1, 12, 9); // 旧阵型另一侧攻击格
            enemy2.health = 30; enemy2.maxHealth = 30;
            g.swordWarriorManager.checkAndExecuteAttacks(2);
            g.formationManager.checkAllFormations(2);
            assert(enemy2.health === 30, '单把存活剑兵凭残留 formations 仍自动攻击：HP=' + enemy2.health);
            assert(g.swordWarriorManager.getFormationGroupsFromPieces(2).length === 0, '残留 formations 仍被当成组');

            // 更极端：死亡剑兵仍留在 grid（异常死亡路径）且双方都有残留 formations
            g.grid[11][11] = b; b.isDead = true;
            b.formations = new Map([[staleId, 'sword_traditional']]);
            a.formations = new Map([[staleId, 'sword_traditional']]);
            const enemy3 = put(g, 'civilian', 1, 12, 10);
            enemy3.health = 30; enemy3.maxHealth = 30;
            g.swordWarriorManager.checkAndExecuteAttacks(2);
            g.formationManager.checkAllFormations(2);
            assert(enemy3.health === 30, '含死亡成员的残留组仍触发攻击：HP=' + enemy3.health);
            assert(g.swordWarriorManager.getFormationGroupsFromPieces(2).length === 0, '死亡成员仍被计入组');
            g.grid[11][11] = null;
            return '伙伴死亡+残留 formations（含尸体仍在 grid 的极端情况）：getFormationGroupsFromPieces=[]、新目标 HP 不变';
        } finally { m.dispose(); }
    });

    await check('C4 非对角/三把挤同一 2×2：不构成合法传统阵、不攻击', () => {
        const { m, g } = fresh();
        try {
            // 水平相邻两剑兵：不合法
            put(g, 'sword_warrior', 2, 10, 10);
            put(g, 'sword_warrior', 2, 10, 11);
            const enemy = put(g, 'civilian', 1, 9, 11);
            enemy.health = 30; enemy.maxHealth = 30;
            g.formationManager.checkAllFormations(2);
            g.swordWarriorManager.checkAndExecuteAttacks(2);
            assert(enemy.health === 30, '水平相邻双剑兵不应攻击：HP=' + enemy.health);
            assert(g.swordWarriorManager.findSwordWarriorFormationGroups(2).length === 0, '水平相邻不应识别为传统阵');

            // 同一 2×2 放 3 把剑兵：按现行规则“恰好 2 把”不构成传统阵
            const { m: m2, g: g2 } = fresh();
            try {
                put(g2, 'sword_warrior', 2, 10, 10);
                put(g2, 'sword_warrior', 2, 11, 11);
                put(g2, 'sword_warrior', 2, 10, 11);
                const e2 = put(g2, 'civilian', 1, 9, 11);
                e2.health = 30; e2.maxHealth = 30;
                g2.formationManager.checkAllFormations(2);
                g2.swordWarriorManager.checkAndExecuteAttacks(2);
                assert(e2.health === 30, '3 剑兵挤同一 2×2 不应构成传统阵攻击：HP=' + e2.health);
                assert(g2.swordWarriorManager.findSwordWarriorFormationGroups(2).length === 0, '3 剑兵同 2×2 不应识别为 2 人传统阵');
            } finally { m2.dispose(); }
            return '水平相邻 / 3 剑兵挤 2×2：均不识别、不攻击';
        } finally { m.dispose(); }
    });

    await check('C5 X 形 5 剑兵：4 个候选传统阵全部识别（成员 id 去重，不再因重名/无名只返回 1 组）', () => {
        const { m, g } = fresh();
        try {
            // 3×3 X：中心 (11,11) + 四角
            for (const [r, c] of [[10, 10], [10, 12], [11, 11], [12, 10], [12, 12]]) put(g, 'sword_warrior', 1, r, c);
            const groups = g.swordWarriorManager.findSwordWarriorFormationGroups(1);
            assert(groups.length === 4, 'X 形 5 剑兵应识别 4 个传统阵，实际 ' + groups.length);
            assert(g.swordWarriorManager.getFormationGroupsFromPieces(1).length === 4, 'getFormationGroupsFromPieces 应返回 4 组');
            const ids = new Set(groups.map(x => x.id));
            assert(ids.size === 4, '4 个组 id 应互不相同：' + q([...ids]));
            return 'X 形 5 剑兵 → 4 组候选传统阵（id 唯一）；getFormationGroupsFromPieces=4';
        } finally { m.dispose(); }
    });

    await check('C6 服务端权威：单剑兵攻击被拒；合法双剑攻击被接受并扣血', async () => {
        // 单剑兵
        {
            const { m, g } = fresh();
            try {
                put(g, 'sword_warrior', 2, 14, 30);
                const enemy = put(g, 'civilian', 1, 14, 29);
                enemy.health = 30; enemy.maxHealth = 30;
                g.playerManager.currentPlayerId = 2;
                const r = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 30 }, target: { row: 14, col: 29 } });
                assert(r.ok === false, '单剑兵权威攻击应被拒：' + q({ ok: r.ok, code: r.code, err: r.error }));
                assert(enemy.health === 30, '被拒后目标仍应满血：' + enemy.health);
            } finally { m.dispose(); }
        }
        // 合法双剑
        {
            const { m, g } = fresh();
            try {
                put(g, 'sword_warrior', 2, 14, 30);
                put(g, 'sword_warrior', 2, 15, 31);
                const enemy = put(g, 'civilian', 1, 13, 31); // (14,30)-(15,31) 对的攻击格
                enemy.health = 30; enemy.maxHealth = 30;
                g.playerManager.currentPlayerId = 2;
                const r = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 30 }, target: { row: 13, col: 31 } });
                assert(r.ok === true, '合法双剑权威攻击应被接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
                assert(enemy.health < 30, '合法双剑权威攻击未扣血：HP=' + enemy.health);
            } finally { m.dispose(); }
        }
        return '单剑兵权威攻击被拒（目标 HP 不变）；合法 2 人斜向阵权威攻击 accepted 且目标掉血';
    });

    await check('C7 round1 快照：两把孤立剑兵 (3,32)/(6,30) 不构成阵型、不为邻近单位触发攻击', () => {
        if (!hasSnapshot('bug-20261222-034929-h9k1')) return '跳过（无 round1 快照）';
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const g = m.game;
            g.saveManager.applySaveData(JSON.parse(JSON.stringify(loadBug('bug-20261222-034929-h9k1').snapshot.save)));
            g.fogOfWarManager.fogEnabled = false;
            assert(g.swordWarriorManager.findSwordWarriorFormationGroups(2).length === 0, '孤立双剑兵不应构成传统阵');
            // 把一个 P1 单位挪到剑兵旁边（邻接/2×2 攻击格），触发所有检测
            const a = g.grid[3][32], b = g.grid[6][30];
            const p1 = g.unitRegistry.getAll().find(p => p.player === 1 && p.type === 'armor_destroyer');
            assert(p1 && a && b, '快照缺少 P1 破甲锥/剑兵');
            g.grid[p1.row][p1.col] = null;
            p1.row = 6; p1.col = 31;
            g.grid[6][31] = p1;
            p1.health = 6; p1.maxHealth = 6;
            g._deferWorldEffects = false;
            g.checkForAttacks();
            g.swordWarriorManager.checkAndExecuteAttacks(2);
            g.swordWarriorManager.checkAndExecuteOutOfTurnAttacks(p1);
            assert(p1.health === 6 && !p1.isDead, '孤立剑兵对邻近 P1 单位造成了伤害：HP=' + p1.health);
            return 'round1 两把孤立剑兵（3,32)/(6,30) → groups=0；邻近 P1 破甲锥 HP6 不变';
        } finally { m.dispose(); }
    });

    await Promise.all(pending);
    console.log('\n' + '─'.repeat(72));
    console.log(`象兵/剑兵 BUG 回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
