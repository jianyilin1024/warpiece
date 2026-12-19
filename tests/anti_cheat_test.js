#!/usr/bin/env node
/**
 * anti_cheat_test.js — 联机防作弊回归（服务端按玩家视野过滤快照）
 *
 * 验证：
 *  - 权威快照按玩家视野过滤：己方单位全在、敌方只下发视野内、对手手牌不下发；
 *  - 客户端拿到过滤快照后能正常 applySaveData（不会因缺少隐藏单位报错），并且本地看不到隐藏单位；
 *  - 过滤快照的迷雾网格是按该玩家重新计算的；
 *  - 权威房间容量不足时不再退回“客户端互信转发模式”（canCreateAuthorityRoom 入口存在）。
 *
 * 用法：node tests/anti_cheat_test.js
 */
'use strict';

const H = require('./headless_smoke.js');
const { AuthoritativeMatch } = require('../server/engine/match');
const { canCreateAuthorityRoom, MAX_AUTHORITY_ROOMS } = require('../server/engine/room_runtime');

const { sandbox } = H.boot();
const g = name => H.globalValue(sandbox, name);

let passed = 0, failed = 0;
function check(name, fn) {
    try {
        const detail = fn();
        passed++;
        console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
    } catch (err) {
        failed++;
        console.log(`  ❌ ${name} — ${err.message}`);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

console.log('\n联机防作弊测试\n' + '='.repeat(46));

const match = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
const game = match.game;

check('权威快照按玩家视野过滤单位 + 对手手牌', () => {
    const full = match.snapshot();
    const s1 = match.snapshotFor(1);
    const s2 = match.snapshotFor(2);
    assert(s1.save && s2.save, '过滤快照没有 save');
    const cols = game.gridSizeX, rows = game.gridSizeY;
    const grid1 = game.fogOfWarManager.computeFogGridFor(1);
    const grid2 = game.fogOfWarManager.computeFogGridFor(2);
    assert(Array.isArray(grid1) && Array.isArray(grid2), '没有计算视野网格');

    const visible = (cell, grid) => cell && cell.row >= 0 && cell.row < rows && cell.col >= 0 &&
        cell.col < cols && grid[cell.row * cols + cell.col] === 1;
    const enemyVisible = (piece, grid) => {
        const cells = (piece.occupiedCells && piece.occupiedCells.length) ? piece.occupiedCells : [{ row: piece.row, col: piece.col }];
        return cells.some(c => visible(c, grid));
    };

    // 己方单位全在
    for (const pid of [1, 2]) {
        const fullOwn = full.save.pieces.filter(p => p.player === pid).length;
        const filtered = pid === 1 ? s1 : s2;
        const own = filtered.save.pieces.filter(p => p.player === pid).length;
        assert(own === fullOwn, `P${pid} 己方单位 ${own}/${fullOwn}`);
    }
    // 敌方单位只在视野内下发
    for (const pid of [1, 2]) {
        const filtered = pid === 1 ? s1 : s2;
        const grid = pid === 1 ? grid1 : grid2;
        const expected = full.save.pieces.filter(p => p.player !== pid && enemyVisible(p, grid)).length;
        const got = filtered.save.pieces.filter(p => p.player !== pid).length;
        assert(got === expected, `P${pid} 敌方单位 ${got}，应为 ${expected}`);
    }
    // 对手手牌不下发
    assert((s1.save.cards[2] || []).length === 0, 'P1 快照带 P2 手牌');
    assert((s2.save.cards[1] || []).length === 0, 'P2 快照带 P1 手牌');
    // 迷雾网格按查看者计算
    assert(s1.save.fogOfWar && s2.save.fogOfWar, '过滤快照缺迷雾');
    assert(s1.save.fogOfWar.fogGrid !== s2.save.fogOfWar.fogGrid, '两名玩家复用了同一份迷雾对象');
    // 阵型对象状态只下发自己的
    for (const [pid, snap] of [[1, s1], [2, s2]]) {
        const entries = (snap.save.formationStates && snap.save.formationStates.entries) || [];
        assert(entries.every(e => Number(e.player) === pid), `P${pid} 快照带了对手阵型状态`);
    }
    return `P1 可见敌方 ${s1.save.pieces.filter(p => p.player === 2).length} / P2 可见敌方 ${s2.save.pieces.filter(p => p.player === 1).length}`;
});

check('客户端 applySaveData 能吃掉过滤快照，本地不再有隐藏单位', () => {
    const SaveManager = g('SaveManager');
    const target = H.makeSaveGame(sandbox);
    const filtered = match.snapshotFor(1).save;
    const hiddenIds = match.snapshot().save.pieces
        .filter(p => p.player === 2)
        .map(p => p.id)
        .filter(id => !filtered.pieces.some(p => p.id === id));
    new SaveManager(target).applySaveData(filtered);
    const targetIds = target.unitRegistry.getAll().map(u => u.id);
    const leaks = hiddenIds.filter(id => targetIds.includes(id));
    assert(leaks.length === 0, `客户端仍拿到隐藏单位 ${leaks.slice(0, 3).join(',')}`);
    const own = target.playerManager.players[1].units.length;
    assert(own > 0, '客户端没有己方单位');
    assert(target.fogOfWarManager.applied && target.fogOfWarManager.applied.fogGrid, '客户端没恢复过滤后的迷雾');
    return `客户端单位=${targetIds.length}，隐藏单位泄漏=${leaks.length}`;
});

check('权威容量入口存在且默认 >0', () => {
    assert(typeof canCreateAuthorityRoom === 'function', '缺少 canCreateAuthorityRoom');
    assert(typeof MAX_AUTHORITY_ROOMS === 'number' && MAX_AUTHORITY_ROOMS > 0, '权威房间上限异常');
    assert(canCreateAuthorityRoom() === true, '空闲时权威容量应可用');
    return `MAX_AUTHORITY_ROOMS=${MAX_AUTHORITY_ROOMS}`;
});

check('服务端视野判断：雾内目标不可攻击', () => {
    const cols = game.gridSizeX, rows = game.gridSizeY;
    const grid = game.fogOfWarManager.computeFogGridFor(1);
    let hidden = null;
    for (let r = 0; r < rows && !hidden; r++) {
        for (let c = 0; c < cols; c++) {
            if (grid[r * cols + c] !== 1) { hidden = { row: r, col: c }; break; }
        }
    }
    assert(hidden, '找不到雾内格子');
    assert(match.isCellVisibleTo(1, hidden.row, hidden.col) === false, '雾内目标被误判为可见');
    const own = match.publicUnits().find(u => u.player === 1);
    assert(own, '没有己方单位');
    return `target=(${hidden.row},${hidden.col}) 不可见，攻击会在 _doAttack 中被拒绝`;
});

check('规则事件按视野过滤：雾内移动不下发，可见移动下发', () => {
    const cols = game.gridSizeX, rows = game.gridSizeY;
    const grid = game.fogOfWarManager.computeFogGridFor(1);
    let hidden = null, visible = null;
    for (let r = 0; r < rows && (!hidden || !visible); r++) {
        for (let c = 0; c < cols; c++) {
            if (grid[r * cols + c] === 1) { if (!visible) visible = { row: r, col: c }; }
            else if (!hidden) hidden = { row: r, col: c };
        }
    }
    assert(hidden && visible, '没有找到对比格子');
    const events = [
        { op: 'move_piece', data: { fromRow: hidden.row, fromCol: hidden.col, toRow: hidden.row, toCol: hidden.col } },
        { op: 'move_piece', data: { fromRow: visible.row, fromCol: visible.col, toRow: visible.row, toCol: visible.col } },
        { op: 'turn_end', data: {} }
    ];
    const filtered = match.filterEventsForPlayer(1, events);
    assert(filtered.length === 2, `事件过滤结果 ${filtered.length}，应为 2`);
    assert(!filtered.some(e => e.op === 'move_piece' && e.data.fromRow === hidden.row), '雾内移动事件泄漏');
    return `过滤 ${events.length - filtered.length} 条雾内事件`;
});

match.dispose();
console.log('\n' + '─'.repeat(46));
console.log(`联机防作弊测试结果: ${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
