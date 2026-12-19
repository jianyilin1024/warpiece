#!/usr/bin/env node
/**
 * formation_cross_engine_test.js — 主游戏与 RTS 版阵型逻辑一致性测试
 *
 * 两边现在共用 formations/formation_rules.js；本测试在同一块棋盘上分别跑：
 *  - 主游戏 FormationRegistry（无头沙箱 + 真管理器）
 *  - RTS Game.updateFormations()（真 RTS 引擎）
 * 断言两边识别出的阵型 kind / 成员位置 / 方向 / 阵眼 / 攻击格 / 攻击归属完全一致。
 *
 * 用法：node tests/formation_cross_engine_test.js
 */
'use strict';

const H = require('./headless_smoke.js');
const { Game } = require('../rts/engine.js');

const { sandbox } = H.boot();
const g = name => H.globalValue(sandbox, name);

const results = [];
function check(name, fn) {
    try {
        const detail = fn();
        results.push({ ok: true, name, detail });
        console.log('  ✅ ' + name + (detail ? ' — ' + detail : ''));
    } catch (err) {
        results.push({ ok: false, name, detail: err.message });
        console.log('  ❌ ' + name + ' — ' + err.message);
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}

function makeMainGame() {
    const game = H.makeUnitGame(sandbox);
    game.formationManager = new (g('FormationManager'))(game);
    game.spearmanManager = new (g('SpearmanManager'))(game);
    game.swordWarriorManager = new (g('SwordWarriorManager'))(game);
    game.axeWarriorManager = new (g('AxeWarriorManager'))(game);
    game.strongmanManager = new (g('StrongmanManager'))(game);
    game.knightApprenticeManager = new (g('KnightApprenticeManager'))(game);
    game.knightManager = new (g('KnightManager'))(game);
    game.throwerManager = new (g('ThrowerManager'))(game);
    return game;
}

function putMain(game, type, player, row, col, extra = {}) {
    const Unit = g('Unit');
    const piece = new Unit(player, row, col, type);
    piece.id = `${type}_${player}_${row}_${col}`;
    Object.assign(piece, extra);
    game.grid[row][col] = piece;
    return piece;
}

/** 把一块“主游戏棋盘”同步到 RTS：RTS 单位 id 由 _spawn 生成，按 type+坐标配对 */
function makeRtsGame(mainGame) {
    const rts = new Game({ seed: 7 });
    rts.units = [];
    rts.formations = new Map();
    rts._occGrid = null;
    rts._occUnit = new Map();
    rts._terrainH.fill(0);
    rts._terrainType.fill(0);
    for (let row = 0; row < mainGame.gridSizeY; row++) {
        for (let col = 0; col < mainGame.gridSizeX; col++) {
            const piece = mainGame.grid[row][col];
            if (!piece) continue;
            const u = rts._spawn(piece.player, piece.type, row, col);
            if (!u) throw new Error(`RTS 放不下 ${piece.type} (${row},${col})`);
            if (piece.direction) {
                const dirs = ['up', 'up-right', 'right', 'down-right', 'down', 'down-left', 'left', 'up-left'];
                const d = dirs.indexOf(piece.direction);
                if (d >= 0) u.dir = d;
            }
        }
    }
    rts.updateFormations();
    return rts;
}

function normalizeMain(entry) {
    return {
        kind: entry.kind,
        player: entry.player,
        members: entry.cells.map(c => `${c.row},${c.col}`).sort(),
        direction: entry.direction || '',
        eye: entry.eye ? `${entry.eye.row},${entry.eye.col}` : null,
        attackMode: entry.attackMode,
        attackCells: entry.attackCells.map(c => `${c.row},${c.col}`).sort(),
        formationAttackCells: entry.formationAttackCells.map(c => `${c.row},${c.col}`).sort(),
        unitAttackRanges: Object.fromEntries(Object.entries(entry.unitAttackRanges || {}).map(([id, cells]) =>
            [entry.memberIds[entry.cells.findIndex((c, i) => entry.memberIds[i] === id)] || id,
                cells.map(c => `${c.row},${c.col}`).sort()]
        ))
    };
}

function normalizeRts(desc) {
    return {
        kind: desc.kind,
        player: desc.player,
        members: desc.cells.map(c => `${c.row},${c.col}`).sort(),
        direction: desc.direction || '',
        eye: desc.eye ? `${desc.eye.row},${desc.eye.col}` : null,
        attackMode: desc.attackMode,
        attackCells: desc.attackCells.map(c => `${c.row},${c.col}`).sort(),
        formationAttackCells: desc.formationAttackCells.map(c => `${c.row},${c.col}`).sort(),
        unitAttackRanges: Object.fromEntries(Object.entries(desc.unitAttackRanges || {}).map(([id, cells]) =>
            [`u${id}`, cells.map(c => `${c.row},${c.col}`).sort()]
        ))
    };
}

/** 两边都按成员位置配对比较（避开各自 id 生成方式差异） */
function compare(mainEntries, rtsDescs, label) {
    const mainByKey = new Map(mainEntries.map(e => [e.kind + '|' + e.cells.map(c => `${c.row},${c.col}`).sort().join(','), e]));
    const rtsByKey = new Map(rtsDescs.map(d => [d.kind + '|' + d.cells.map(c => `${c.row},${c.col}`).sort().join(','), d]));
    const keys = [...new Set([...mainByKey.keys(), ...rtsByKey.keys()])].sort();
    const problems = [];
    for (const key of keys) {
        const a = mainByKey.get(key);
        const b = rtsByKey.get(key);
        if (!a || !b) { problems.push(`${key}: 只有${a ? '主游戏' : 'RTS'}识别到`); continue; }
        const na = normalizeMain(a);
        const nb = normalizeRts(b);
        for (const field of ['player', 'direction', 'eye', 'attackMode', 'unitRangeMode']) {
            if (JSON.stringify(na[field]) !== JSON.stringify(nb[field])) {
                problems.push(`${key}: ${field} 不一致 主=${JSON.stringify(na[field])} RTS=${JSON.stringify(nb[field])}`);
            }
        }
        for (const field of ['attackCells', 'formationAttackCells', 'formationAttackRange']) {
            if (JSON.stringify(na[field]) !== JSON.stringify(nb[field])) {
                problems.push(`${key}: ${field} 不一致`);
            }
        }
        // unitAttackRanges：按成员位置匹配，不比较 id
        const mainUnit = Object.values(na.unitAttackRanges || {}).map(v => JSON.stringify(v)).sort();
        const rtsUnit = Object.values(nb.unitAttackRanges || {}).map(v => JSON.stringify(v)).sort();
        if (JSON.stringify(mainUnit) !== JSON.stringify(rtsUnit)) problems.push(`${key}: unitAttackRanges 不一致`);
    }
    assert(problems.length === 0, label + '：' + problems.slice(0, 4).join('；'));
    return label + '：' + keys.length + ' 个阵型完全一致';
}

console.log('\n主游戏 × RTS 阵型逻辑一致性测试');
console.log('='.repeat(46));

check('长矛正交/斜向楔形：两边识别/方向/阵眼/攻击格一致', () => {
    const game = makeMainGame();
    // 正交楔形
    putMain(game, 'spearman', 1, 3, 4);
    putMain(game, 'spearman', 1, 5, 4);
    putMain(game, 'spearman', 1, 4, 5);
    // 斜向楔形（隔离在右半区）
    putMain(game, 'spearman', 1, 3, 8);
    putMain(game, 'spearman', 1, 4, 7);
    putMain(game, 'spearman', 1, 4, 8);
    game.formationManager.refreshRegistry();
    const rts = makeRtsGame(game);
    return compare(game.formationManager.getFormations(), rts._formationDescriptors || [], '长矛');
});

check('战斧楔形 / 健壮民夫楔形：共享规则（单位/阵型归属）一致', () => {
    const game = makeMainGame();
    putMain(game, 'axe_warrior', 1, 2, 3);
    putMain(game, 'axe_warrior', 1, 4, 3);
    putMain(game, 'axe_warrior', 1, 3, 2);
    putMain(game, 'strong_civilian', 2, 2, 7);
    putMain(game, 'strong_civilian', 2, 4, 7);
    putMain(game, 'strong_civilian', 2, 3, 6);
    game.formationManager.refreshRegistry();
    const rts = makeRtsGame(game);
    return compare(game.formationManager.getFormations(), rts._formationDescriptors || [], '楔形');
});

check('剑兵/民夫传统阵：8 格 / 2 格与归属一致', () => {
    const game = makeMainGame();
    putMain(game, 'sword_warrior', 1, 2, 2);
    putMain(game, 'sword_warrior', 1, 3, 3);
    putMain(game, 'civilian', 2, 2, 7);
    putMain(game, 'civilian', 2, 3, 8);
    game.formationManager.refreshRegistry();
    const rts = makeRtsGame(game);
    return compare(game.formationManager.getFormations(), rts._formationDescriptors || [], '传统');
});

check('骑士矢型 / 大力士斜向 / 投掷者 / 长蛇：两边一致', () => {
    const game = makeMainGame();
    // 骑士矢型（阵眼 (4,2) 空，骑士尖端在北，2 学徒后翼）
    putMain(game, 'knight', 1, 3, 2, { direction: 'up' });
    putMain(game, 'knight_apprentice', 1, 4, 1, { direction: 'up' });
    putMain(game, 'knight_apprentice', 1, 4, 3, { direction: 'up' });
    // 大力士斜向（隔离）
    putMain(game, 'strongman', 1, 7, 6, { direction: 'up-left' });
    putMain(game, 'strongman', 1, 8, 7, { direction: 'up-left' });
    // 投掷者 3×2 中空
    putMain(game, 'thrower_civilian', 2, 2, 10);
    putMain(game, 'thrower_civilian', 2, 2, 11);
    putMain(game, 'thrower_civilian', 2, 4, 10);
    putMain(game, 'thrower_civilian', 2, 4, 11);
    // 长蛇（隔离）
    putMain(game, 'sword_warrior', 2, 7, 0);
    putMain(game, 'shield_bearer', 2, 7, 1);
    putMain(game, 'archer', 2, 7, 2);
    game.formationManager.refreshRegistry();
    const rts = makeRtsGame(game);
    return compare(game.formationManager.getFormations(), rts._formationDescriptors || [], '混合');
});

const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '─'.repeat(46));
console.log('跨引擎阵型一致性测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
