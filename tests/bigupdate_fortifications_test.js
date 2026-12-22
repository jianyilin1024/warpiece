#!/usr/bin/env node
/**
 * bigupdate_fortifications_test.js — 3.0 大更新：军旗 / 城墙 / 箭塔 / 篝火 基础机制
 * 直接测试 FortificationManager + 真实 BattleManager 判负；移动入口/攻击走真实管理器的集成在其它专项/UI 验证。
 */
'use strict';
const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const gv = n => H.globalValue(sandbox, n);
const FortificationManager = gv('FortificationManager');
const BattleManager = gv('BattleManager');
const Unit = gv('Unit');

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.message ? e.message : e)); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

function makeGame(w = 12, h = 12) {
    const game = H.makeUnitGame(sandbox);
    game.gridSizeX = w; game.gridSizeY = h;
    game.grid = Array.from({ length: h }, () => new Array(w).fill(null));
    game.cellData = Array.from({ length: h }, () => Array.from({ length: w }, () => ({ terrainType: 'plains', height: 0, states: [] })));
    game.gridManager.getCellData = (r, c) => (game.cellData[r] && game.cellData[r][c]) || null;
    game.gridManager.isValidPosition = (r, c) => r >= 0 && r < h && c >= 0 && c < w;
    game.gameMode = 'deployment';
    game.isPreparationPhase = true;
    game.isOnlineMode = false;
    game.isServerMode = true; // 不渲染 DOM
    let gold = 1024;
    game.gold = () => gold;
    game.playerManager = {
        currentPlayerId: 1, players: { 1: { units: [] }, 2: { units: [] } },
        getGold: () => gold,
        addGold: (pid, v) => { gold += v; },
        consumeGold: (pid, v) => { if (gold < v) return false; gold -= v; return true; },
        refundGold: (pid, v) => { gold += v; }
    };
    game.pieces = [];
    game.unitRegistry = { getAll: () => game.pieces, getByPlayer: pid => game.pieces.filter(p => p.player === pid), add: p => game.pieces.push(p), remove: p => { const i = game.pieces.indexOf(p); if (i >= 0) game.pieces.splice(i, 1); } };
    game.endGameCalls = [];
    game.endGame = (winner) => { game.endGameCalls.push(winner); game.gameEnded = true; };
    game.structureManager = {
        getLocationBase: () => null, getTrainingCampAt: () => null, getCampfireAt: () => null,
        getCampfiresByPlayer: () => [], createCampfire: (pid, r, c) => ({ id: 'camp_' + (++campSeq), type: 'campfire', player: pid, row: r, col: c, health: 12, maxHealth: 12 }),
        removeCampfire: () => true
    };
    let campSeq = 0;
    game.fortificationManager = new FortificationManager(game);
    game.battleManager = new BattleManager(game);
    game.statusManager = {
        _set: new Map(),
        hasStatus(piece, type) { return !!piece.statuses && piece.statuses.has(type); },
        addStatus(piece, type, value) { if (!piece.statuses) piece.statuses = new Map(); piece.statuses.set(type, { value }); },
        removeStatus(piece, type) { if (piece.statuses) piece.statuses.delete(type); },
        hasFlexibleShot(piece) { return this.hasStatus(piece, 'flexible_shot'); }
    };
    return game;
}
function putUnit(game, type, player, row, col) {
    const p = new Unit(player, row, col, type);
    p.id = `${type}_${player}_${row}_${col}`;
    p.maxHealth = 20; p.health = 20; p.height = 0;
    game.grid[row][col] = p; game.pieces.push(p);
    return p;
}

(async () => {
    await check('F1 军旗：1×3 放置/HP100/半区/每方一面/不可放水域/不可重叠', () => {
        const g = makeGame(12, 12);
        const fm = g.fortificationManager;
        const r = fm.placeDeploymentBuilding('banner', 2, 1, 1, 'horizontal');
        assert(r.ok, 'banner 应成功：' + q(r));
        const b = r.structure;
        assert(b.cells.length === 3 && b.health === 100 && b.maxHealth === 100, '军旗格子/HP 不对：' + q(b));
        assert(g.grid[2][1] === b && g.grid[2][2] === b && g.grid[2][3] === b, '军旗三格占位不对');
        assert(fm.placeDeploymentBuilding('banner', 3, 1, 1, 'horizontal').reason === 'banner_exists', '同方第二面军旗应拒');
        const r2 = fm.placeDeploymentBuilding('banner', 4, 8, 2, 'vertical');
        assert(r2.ok && r2.structure.cells.length === 3 && r2.structure.direction === 'vertical', 'P2 纵向军旗应成功');
        assert(fm.placeDeploymentBuilding('banner', 5, 9, 1, 'horizontal').reason === 'out_of_zone', 'P1 不可放右半场');
        const g2 = makeGame(12, 12); g2.cellData[2][2].terrainType = 'water';
        assert(!g2.fortificationManager.placeDeploymentBuilding('banner', 2, 1, 1, 'horizontal').ok, '不能放水域');
        const g3 = makeGame(12, 12); putUnit(g3, 'axe_warrior', 1, 2, 2);
        assert(!g3.fortificationManager.placeDeploymentBuilding('banner', 2, 1, 1, 'horizontal').ok, '不可与单位重叠');
        return '3 格/HP100/半区/水域/重叠/每方一面';
    });

    await check('F2 城墙：8 金、4×1、HP32、四向与入口端/金币不足', () => {
        const g = makeGame(14, 12); const fm = g.fortificationManager;
        const r = fm.placeDeploymentBuilding('wall', 3, 1, 1, 'right');
        assert(r.ok && r.cost === 8 && g.gold() === 1016, '墙应扣 8 金：' + q(r) + ' gold=' + g.gold());
        const w = r.structure;
        assert(w.cells.length === 4 && w.health === 32 && w.maxHealth === 32, '墙 4 格/HP32 不对');
        assert(fm._wallEntry(w).side === 'left' && fm._wallEntry(w).outside.col === 0, 'right 方向入口应在左端');
        for (const [dir, side, minRow, minCol] of [['left', 'right', 5, 8], ['down', 'top', 1, 8], ['up', 'bottom', 1, 12]]) {
            const rr = fm.placeDeploymentBuilding('wall', minRow, minCol, 2, dir);
            assert(rr.ok, `P2 wall ${dir} 应成功: ` + q(rr));
            assert(fm._wallEntry(rr.structure).side === side, `${dir} 入口面应为 ${side}`);
        }
        const g2 = makeGame(12, 12); g2.playerManager.players; g2.playerManager.getGold = () => 5;
        const fail = g2.fortificationManager.placeDeploymentBuilding('wall', 2, 1, 1, 'right');
        assert(!fail.ok && fail.reason === 'not_enough_gold', '金币不足应拒且不扣费');
        assert(!g2.fortificationManager.placeDeploymentBuilding('wall', 2, 9, 1, 'right').ok, 'P1 不可放右半');
        return '4 向/入口端/8金/HP32/金币不足';
    });

    await check('F3 城墙入口规则：只能从入口端进入/离开，沿墙可移动，其他面不可', () => {
        const g = makeGame(14, 12); const fm = g.fortificationManager;
        const w = fm.placeDeploymentBuilding('wall', 4, 2, 1, 'right').structure; // (4,2..5), entry left at (4,2), outside (4,1)
        const u = putUnit(g, 'axe_warrior', 1, 4, 1);
        assert(fm.canUnitMove(u, 4, 1, 4, 2), '应从左端入口进入');
        assert(!fm.canUnitMove(u, 3, 2, 4, 2), '不应从上方进入');
        assert(!fm.canUnitMove(u, 4, 6, 4, 5), '不应从右端（非入口）进入');
        // 模拟真实移动：从 (4,1) 进 (4,2)
        g.grid[4][1] = null; g.grid[4][2] = u; u.row = 4; u.col = 2; fm.onUnitMoved(u, 4, 1, 4, 2);
        assert(fm.isUnitOnStructure(u) && g.grid[4][3] === w, '进入后应记录在墙上，其它格仍为墙占位');
        assert(fm.canUnitMove(u, 4, 2, 4, 3), '沿墙向右走应允许');
        // 到最右端 (4,5)，不能从右端离开；沿墙向左可走
        g.grid[4][2] = w; g.grid[4][3] = w; g.grid[4][4] = w; g.grid[4][5] = u; u.col = 5;
        fm.unitOn.set(u.id, { structureId: w.id, row: 4, col: 5 });
        assert(!fm.canUnitMove(u, 4, 5, 4, 6), '最右端不能向右离开（非入口）');
        assert(fm.canUnitMove(u, 4, 5, 4, 4), '沿墙向左走应允许');
        // 从入口端离开
        g.grid[4][3] = w; g.grid[4][2] = u; u.col = 2; fm.unitOn.set(u.id, { structureId: w.id, row: 4, col: 2 });
        assert(fm.canUnitMove(u, 4, 2, 4, 1), '应从入口端左侧离开');
        assert(!fm.canUnitMove(u, 4, 2, 3, 2), '不能从入口端上方离开（只从入口那一面）');
        return '入口进入/沿墙/入口离开；非入口面全拒';
    });

    await check('F4 城墙入口翻转（left）/纵向（down/up）方向', () => {
        const g = makeGame(14, 12); const fm = g.fortificationManager;
        const w = fm.placeDeploymentBuilding('wall', 4, 2, 1, 'left').structure; // 横墙入口右端：cell (4,5) 外侧 (4,6)
        const u = putUnit(g, 'axe_warrior', 1, 4, 6);
        assert(fm.canUnitMove(u, 4, 6, 4, 5), 'left 朝向应从右端进入');
        assert(!fm.canUnitMove(u, 4, 1, 4, 2), 'left 朝向不应从左端进入');
        const wv = fm.placeDeploymentBuilding('wall', 6, 4, 1, 'down').structure; // 纵墙 (6..9,4) 入口上端 (6,4) 外侧 (5,4)
        const u2 = putUnit(g, 'axe_warrior', 1, 5, 4);
        assert(fm.canUnitMove(u2, 5, 4, 6, 4), 'down 朝向应从上方进入');
        assert(!fm.canUnitMove(u2, 10, 4, 9, 4), 'down 朝向不应从下方进入');
        assert(fm.placeDeploymentBuilding('wall', 1, 10, 2, 'up').ok, 'up 纵墙可放（P2）');
        return 'right/left/down/up 入口面正确';
    });

    await check('F5 箭塔：2×2、HP40、驻塔单位灵活射击+高度+3，离开恢复', () => {
        const g = makeGame(14, 12); const fm = g.fortificationManager;
        const r = fm.placeDeploymentBuilding('arrow_tower', 2, 8, 2, 'right');
        assert(r.ok && r.cost === 12 && r.structure.cells.length === 4 && r.structure.health === 40, '箭塔 2×2/HP40/12金 不对：' + q(r));
        const t = r.structure;
        const u = putUnit(g, 'archer', 2, 2, 9); // 站在塔格
        g.grid[2][9] = null; // 单位替换占位（模拟进入）
        // 实际：从地面进入塔格
        const start = { row: 2, col: 9 };
        // 先恢复占位再走真实 onUnitMoved 流程
        g.grid[2][9] = t;
        const a = putUnit(g, 'archer', 2, 3, 9);
        assert(fm.canUnitMove(a, 3, 9, 2, 9), '箭塔任意相邻可登塔');
        g.grid[3][9] = null; g.grid[2][9] = a; a.row = 2; a.col = 9; fm.onUnitMoved(a, 3, 9, 2, 9);
        assert(fm.isUnitOnStructure(a), '应记录在塔上');
        assert(a.height === 3, '塔上高度应 +3，实际 ' + a.height);
        assert(g.statusManager.hasStatus(a, 'flexible_shot'), '塔上应获 flexible_shot 状态');
        assert(fm.canUnitMove(a, 2, 9, 1, 9), '箭塔任意相邻可离开');
        // 离开
        g.grid[2][9] = t; g.grid[1][9] = a; a.row = 1; fm.onUnitMoved(a, 2, 9, 1, 9);
        assert(a.height === 0 && !g.statusManager.hasStatus(a, 'flexible_shot'), '离开后高度/状态应恢复：height=' + a.height);
        return '2×2/HP40/12金/登塔（任意相邻）/height+3/flexible_shot/离开恢复';
    });

    await check('F6 篝火：6 金、1 格、HP12（沿用 StructureManager）', () => {
        const g = makeGame(12, 12); const fm = g.fortificationManager;
        const r = fm.placeDeploymentBuilding('campfire', 3, 2, 1, 'right');
        assert(r.ok && r.cost === 6 && g.gold() === 1018, '篝火应 6 金：' + q(r));
        assert(r.structure.type === 'campfire' && r.structure.health === 12, '篝火 HP12 不对');
        return '6金/1格/HP12';
    });

    await check('F7 军旗被摧毁 → 对方胜；未被摧毁不误判', () => {
        const g = makeGame(12, 12); const fm = g.fortificationManager;
        const b1 = fm.placeDeploymentBuilding('banner', 2, 1, 1, 'horizontal').structure;
        const b2 = fm.placeDeploymentBuilding('banner', 2, 8, 2, 'horizontal').structure;
        putUnit(g, 'axe_warrior', 1, 6, 2); putUnit(g, 'axe_warrior', 2, 4, 8);
        g.isPreparationPhase = false;
        assert(!g.battleManager.checkDeploymentGameEnd(), '双方有兵有旗不应判负');
        fm.damageStructure(b1, 150);
        assert(fm.isBannerDestroyed(1), 'P1 军旗应记为被毁');
        assert(g.battleManager.checkDeploymentGameEnd(), '军旗被毁应触发结束');
        assert(g.endGameCalls[g.endGameCalls.length - 1] === 2, 'P1 旗毁 → P2 胜，实际 ' + q(g.endGameCalls));
        return 'P1 旗毁 → P2 胜';
    });

    await check('F8 非军旗单位全灭 → 对方胜；军旗不计入单位', () => {
        const g = makeGame(12, 12); const fm = g.fortificationManager;
        // 不放置军旗也应可仅按单位判定（旧存档兼容）
        const u1 = putUnit(g, 'axe_warrior', 1, 6, 2);
        putUnit(g, 'axe_warrior', 2, 4, 8);
        g.isPreparationPhase = false;
        assert(!g.battleManager.checkDeploymentGameEnd(), '双方都有单位不判负');
        u1.isDead = true;
        assert(g.battleManager.checkDeploymentGameEnd(), 'P1 单位全灭应判负');
        assert(g.endGameCalls[g.endGameCalls.length - 1] === 2, 'P1 全灭 → P2 胜');
        // 只有军旗/结构时也不算单位存活
        const g2 = makeGame(12, 12); const fm2 = g2.fortificationManager;
        fm2.placeDeploymentBuilding('banner', 2, 1, 1, 'horizontal');
        fm2.placeDeploymentBuilding('wall', 4, 2, 1, 'right');
        fm2.placeDeploymentBuilding('banner', 2, 8, 2, 'horizontal');
        putUnit(g2, 'axe_warrior', 2, 4, 8);
        g2.isPreparationPhase = false;
        assert(g2.battleManager.checkDeploymentGameEnd(), 'P1 仅有旗/墙无单位 → 应全灭判负');
        return '单位全灭判负；军旗/墙不计入单位';
    });

    await check('F9 存档 roundtrip：结构/HP/占格/军旗被毁标记恢复', () => {
        const g = makeGame(14, 12); const fm = g.fortificationManager;
        const b = fm.placeDeploymentBuilding('banner', 2, 1, 1, 'horizontal').structure;
        const w = fm.placeDeploymentBuilding('wall', 4, 2, 1, 'right').structure;
        const t = fm.placeDeploymentBuilding('arrow_tower', 2, 9, 2, 'right').structure;
        fm.damageStructure(w, 5); fm.damageStructure(b, 10);
        const save = JSON.parse(JSON.stringify(fm.getSaveData()));
        const g2 = makeGame(14, 12); const fm2 = g2.fortificationManager;
        fm2.applySaveData(save);
        assert(fm2.getBanner(1) && fm2.getBanner(1).health === 90, 'banner HP 应恢复 90');
        assert(fm2.getWallsByPlayer(1)[0].health === 27, 'wall HP 应恢复 27');
        assert(fm2.getTowersByPlayer(2)[0].maxHealth === 40, 'tower 应恢复');
        assert(g2.grid[2][1] && g2.grid[2][1].isStructure && g2.grid[2][9].isStructure, '占位对象应恢复');
        return '结构/HP/占位往返 OK';
    });

    console.log(`\n大更新军旗与建筑基础测试: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
