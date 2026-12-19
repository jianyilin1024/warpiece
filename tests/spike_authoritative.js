/**
 * spike_authoritative.js — 可行性验证（临时脚本）
 * 目标：在 Node 里用真实客户端规则代码新建一局、放好基地/单位、执行移动/攻击/结束回合。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { ROOT, createSandbox, globalValue } = require('../server/engine/sandbox');

const { sandbox, errors } = createSandbox();
const g = expr => globalValue(sandbox, expr);

function step(label, fn) {
    try {
        const r = fn();
        console.log(`OK   ${label}${r === undefined ? '' : ' — ' + r}`);
        return r;
    } catch (e) {
        console.log(`FAIL ${label} — ${e.message}`);
        console.log(e.stack.split('\n').slice(1, 5).join('\n'));
        return undefined;
    }
}

const WarPieceGame = g('WarPieceGame');
const ManagerLoader = g('ManagerLoader');
const SaveCodec = g('SaveCodec');

const game = step('new WarPieceGame', () => new WarPieceGame());
step('ManagerLoader.loadAllManagers', () => {
    game.managerLoader = new ManagerLoader(game);
    game.managerLoader.loadAllManagers();
    return Object.keys(game).length + ' 个字段';
});

const raw = fs.readFileSync(path.join(ROOT, 'data', 'maps', '完全平原.json'), 'utf8');
const format = step('SaveCodec.detectFormat', () => SaveCodec.detectFormat(raw));
const map = step('SaveCodec.decode', () => SaveCodec.decode(raw, format));
step('地图尺寸', () => `${map.width}x${map.height} cells=${map.cells.length}`);

step('setGridData + initializeGame', () => {
    game.gridSizeX = map.width;
    game.gridSizeY = map.height;
    game.gridManager.setGridData(map.cells);
    game.pendingMapData = map;
    game.gameMode = 'standard';
    game.skipModeSelection = true;
    game.initializeGame(true);
    return `grid=${game.grid.length}x${game.grid[0].length} units=${game.unitRegistry.getAll().length}`;
});

step('玩家状态', () => JSON.stringify({
    p1: { ap: game.playerManager.getActionPoints(1), gold: game.playerManager.getGold(1), units: game.playerManager.players[1].units.length },
    p2: { ap: game.playerManager.getActionPoints(2), gold: game.playerManager.getGold(2), units: game.playerManager.players[2].units.length },
    cur: game.playerManager.currentPlayerId,
    round: game.turnManager.roundNumber
}));

step('基地', () => JSON.stringify([1, 2].map(p => {
    const b = game.structureManager.getBase(p);
    return b ? { p, hp: b.health, row: b.centerRow, col: b.centerCol } : { p, base: null };
})));

step('存活单位统计', () => {
    const units = game.unitRegistry.getAll().filter(u => !u.isDead);
    const by = {};
    for (const u of units) by[u.player] = (by[u.player] || 0) + 1;
    console.log('   sample:', JSON.stringify(units.slice(0, 3).map(u => ({ id: String(u.id).slice(-6), type: u.type, row: u.row, col: u.col, hp: u.health, dir: u.direction }))));
    return JSON.stringify(by);
});

step('执行一次移动', () => {
    const u = game.unitRegistry.getAll().find(x => !x.isDead && x.player === 1);
    if (!u) throw new Error('没有 P1 单位');
    const apBefore = game.playerManager.getActionPoints(1);
    const before = { row: u.row, col: u.col };
    game.movementManager.movePiece(u.row, u.col, u.row + 1, u.col);
    return JSON.stringify({ before, after: { row: u.row, col: u.col }, ap: `${apBefore} → ${game.playerManager.getActionPoints(1)}` });
});

step('执行一次攻击', () => {
    const units = game.unitRegistry.getAll().filter(x => !x.isDead);
    const attacker = units.find(x => x.player === 1);
    const target = units.find(x => x.player === 2);
    if (!attacker || !target) throw new Error('缺少双方单位');
    const hpBefore = target.health;
    const res = game.attackManager.executeAttack(attacker, [{ row: target.row, col: target.col }], { baseDamage: 2, skipArmor: true });
    return JSON.stringify({ targetHp: `${hpBefore} → ${target.health}`, hits: res.hits.length, dmg: res.totalDamage });
});

step('结束回合', () => {
    const before = game.playerManager.currentPlayerId;
    game.turnManager.endTurn();
    return `current ${before} → ${game.playerManager.currentPlayerId}, round=${game.turnManager.roundNumber}, ap2=${game.playerManager.getActionPoints(2)}`;
});

step('存档序列化（快照）', () => {
    const sd = game.saveManager.createSaveData('snap');
    return `${JSON.stringify(sd).length} 字节, pieces=${sd.pieces.length}, cur=${sd.currentPlayer}`;
});

console.log('\n沙箱内 error 日志条数:', errors.length);
if (errors.length) console.log(errors.slice(0, 6).join('\n'));
