#!/usr/bin/env node
/**
 * regression_bugs_test.js — bug汇报.txt 里几个问题的回归测试（无头，无需浏览器）
 *
 * 覆盖：
 *  - Bug 2 布阵阶段不画迷雾 / 布阵结束后立即恢复迷雾
 *  - Bug 3 布阵结束不再吞掉第一次「结束回合」（justEndedPreparationPhase 已移除），endPreparationPhase 可重入
 *  - Bug 4 单格单位移动后 occupiedCells 不再停在原地（存档/快照出口 + 读入归一化 + reloadAllPieces 能渲染）
 *  - Bug 5 AI 回合期间玩家点滑轨不会翻回合；AI 执行前/循环中校验「还是不是这个 AI 的回合」；桥接状态按指定 pid 收集
 *
 * 用法：node tests/regression_bugs_test.js
 * 退出码：0 全通过，1 有失败
 */
'use strict';

const { boot, globalValue, makeUnitGame } = require('./headless_smoke.js');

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
async function checkAsync(name, fn) {
    try {
        const detail = await fn();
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
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const { sandbox } = boot();
const g = (name) => globalValue(sandbox, name);

function smallGame(width, height) {
    const game = makeUnitGame(sandbox);
    game.gridSizeX = width;
    game.gridSizeY = height;
    game.grid = Array.from({ length: height }, () => new Array(width).fill(null));
    game.gridManager = {
        getCellData: (r, c) => ({ terrainType: 'plains', height: 0, states: [] }),
        isValidPosition: (r, c) => r >= 0 && r < height && c >= 0 && c < width
    };
    return game;
}

async function main() {
    console.log('\nBUG 回归测试（bug汇报.txt 2/3/4/5）');
    console.log('='.repeat(46));

    /* ───────── Bug 2：布阵阶段不画迷雾 / 结束后恢复 ───────── */
    check('Bug2 布阵阶段：只显示我方半区，敌方半区为迷雾', () => {
        const game = smallGame(8, 8);
        game.isPreparationPhase = true;
        game.playerManager = { currentPlayerId: 1 };
        const fog = new (g('FogOfWarManager'))(game);
        fog.canvas = {};
        fog.ctx = {};
        fog._gridRows = 8;
        fog._gridCols = 8;
        let cleared = 0, rendered = 0;
        fog.clearFog = () => { cleared++; };
        fog.renderFog = () => { rendered++; };
        fog.updateFog();
        assert(cleared === 0, '布阵阶段不应清空迷雾');
        assert(rendered === 1, '布阵阶段应渲染半区迷雾，实际 ' + rendered);
        assert(fog.isCellVisible(3, 1) === true, '我方半区应可见');
        assert(fog.isCellVisible(3, 6) === false, '敌方半区应为迷雾');
        return '左半可见 / 右半迷雾 / 中线分界';
    });

    check('Bug2 布阵结束：endPreparationPhase 立即恢复一次迷雾', () => {
        const game = smallGame(8, 8);
        game.isPreparationPhase = true;
        game.playerManager = {
            currentPlayerId: 2,
            players: { 1: { actionPoints: 0 }, 2: { actionPoints: 0 } },
            updatePlayerUI() {}
        };
        game.buildingManager = null;
        game.displayManager = null;
        game.turnManager = { resetAllManagersTurnUsage() {} };
        let fogCalls = 0;
        game.fogOfWarManager = { updateFog() { fogCalls++; } };

        const initMgr = new (g('GameInitManager'))(game);
        initMgr.hidePreparationPhaseUI = () => {};
        initMgr.clearAllDeploymentZoneHighlights = () => {};
        initMgr.endPreparationPhase();
        assert(game.isPreparationPhase === false, '布阵阶段应结束');
        assert(fogCalls === 1, '应恢复一次迷雾，实际 ' + fogCalls);
        return 'updateFog=1';
    });

    /* ───────── Bug 3：布阵结束不再吞第一次结束回合 ───────── */
    check('Bug3 justEndedPreparationPhase 机制已移除（不再吞掉首次 endTurn）', () => {
        const game = smallGame(8, 8);
        const tm = new (g('TurnManager'))(game);
        assert(tm.justEndedPreparationPhase === undefined,
            'TurnManager 不应再有 justEndedPreparationPhase，实际 ' + tm.justEndedPreparationPhase);
        return 'flag=undefined';
    });

    check('Bug3 endPreparationPhase 可重入：第二次调用直接返回', () => {
        const game = smallGame(8, 8);
        game.isPreparationPhase = false;
        game.playerManager = {
            currentPlayerId: 1,
            players: { 1: { actionPoints: 0 }, 2: { actionPoints: 0 } },
            updatePlayerUI() { throw new Error('重入不应推进 UI'); }
        };
        game.turnManager = { resetAllManagersTurnUsage() { throw new Error('重入不应重置回合'); } };
        game.fogOfWarManager = null;
        const initMgr = new (g('GameInitManager'))(game);
        initMgr.hidePreparationPhaseUI = () => {};
        initMgr.clearAllDeploymentZoneHighlights = () => {};
        initMgr.endPreparationPhase();   // 已经不在布阵阶段 → 应直接返回
        return '第二次调用无副作用';
    });

    /* ───────── Bug 4：移动过的单格单位 ───────── */
    check('Bug4 存档出口：单格单位 occupiedCells 跟随 row/col（即使内存里的 oc 过期）', () => {
        const game = smallGame(10, 10);
        const Unit = g('Unit');
        const saveMgr = new (g('SaveManager'))(game);
        const piece = new Unit(1, 2, 3, 'civilian');
        piece.id = 'p1';
        piece.occupiedCells = [{ row: 2, col: 2 }];   // 模拟旧 bug：移动到 (2,3) 但 oc 没更新
        const data = saveMgr.serializePiece(piece);
        assert(eq(data.occupiedCells, [{ row: 2, col: 3 }]),
            'occupiedCells 应写成当前格，实际 ' + JSON.stringify(data.occupiedCells));
        return JSON.stringify(data.occupiedCells);
    });

    check('Bug4 读入：旧快照里过期的单格 oc 会被归一化到 row/col', () => {
        const game = smallGame(10, 10);
        const saveMgr = new (g('SaveManager'))(game);
        const piece = saveMgr.deserializePiece({
            player: 1, row: 5, col: 6, type: 'civilian',
            occupiedCells: [{ row: 4, col: 4 }],
            statuses: [], formations: []
        });
        assert(eq(piece.occupiedCells, [{ row: 5, col: 6 }]),
            '读入后 oc 应归一化，实际 ' + JSON.stringify(piece.occupiedCells));
        return JSON.stringify(piece.occupiedCells);
    });

    check('Bug4 渲染：reloadAllPieces 能渲染 oc 过期的单格单位', () => {
        const game = smallGame(6, 6);
        const Unit = g('Unit');
        const piece = new Unit(1, 2, 3, 'civilian');
        piece.id = 'p2';
        piece.occupiedCells = [{ row: 2, col: 2 }];   // 过期 oc，真实位置 (2,3)
        game.grid[2][3] = piece;

        const dm = new (g('DisplayManager'))(game);
        const rendered = [];
        dm.renderPiece = (row, col) => rendered.push(row + ',' + col);
        dm.reloadAllPieces();
        assert(rendered.includes('2,3'), '移动过的单位应被渲染，实际渲染 ' + JSON.stringify(rendered));
        return '渲染 ' + JSON.stringify(rendered);
    });

    /* ───────── Bug 5：AI 回合归属 ───────── */
    check('Bug5 单机 AI 回合：玩家点滑轨（game.endTurn）不翻回合', () => {
        const WarPieceGame = g('WarPieceGame');
        const game = smallGame(8, 8);
        game.isOnlineMode = false;
        game.playerManager = { currentPlayerId: 2 };
        let tmCalls = 0;
        game.turnManager = { _isAITurn: () => true, endTurn() { tmCalls++; } };
        WarPieceGame.prototype.endTurn.call(game);
        assert(tmCalls === 0, 'AI 回合期间不应触发 endTurn，实际 ' + tmCalls);

        game.turnManager = { _isAITurn: () => false, endTurn() { tmCalls++; } };
        game.playerManager = { currentPlayerId: 1 };
        WarPieceGame.prototype.endTurn.call(game);
        assert(tmCalls === 1, '玩家回合应正常结束，实际 ' + tmCalls);
        return 'AI 回合忽略=0 / 玩家回合=1';
    });

    await checkAsync('Bug5 AI 执行入口：排队玩家与当前玩家不一致时直接放弃', async () => {
        const game = smallGame(8, 8);
        game.playerManager = { currentPlayerId: 1 };   // 当前是玩家回合
        let bridgeCalls = 0;
        game._collectAIBridgeState = () => { bridgeCalls++; return {}; };
        game._requestAIAction = () => { bridgeCalls++; return null; };
        const tm = new (g('TurnManager'))(game);
        await tm._executeAITurn(2);
        assert(bridgeCalls === 0, '牌不对号时不应调用 AI 桥，实际 ' + bridgeCalls);
        return '桥调用=0';
    });

    await checkAsync('Bug5 AI 循环：每轮校验当前玩家，被翻回玩家后立即停手', async () => {
        const game = smallGame(8, 8);
        game.playerManager = { currentPlayerId: 2 };
        let calls = 0;
        game._collectAIBridgeState = () => { calls++; return {}; };
        game._requestAIAction = () => { calls++; return { action_type: 'END_TURN' }; };
        const tm = new (g('TurnManager'))(game);
        game.playerManager.currentPlayerId = 1;   // 进入前就不匹配
        await tm._executePythonAITurn(2);
        assert(calls === 0, '当前玩家不是 AI 时不应循环，实际调用 ' + calls);
        return '循环调用=0';
    });

    await checkAsync('Bug5 桥接状态：_collectAIBridgeState(pid) 按指定玩家取状态', async () => {
        const WarPieceGame = g('WarPieceGame');
        const game = smallGame(3, 3);
        game.playerManager = { currentPlayerId: 1, getActionPoints: () => 0 };
        game.turnManager = { roundNumber: 2 };
        game.grid[1][1] = { id: 'u1', type: 'civilian', player: 2, health: 5, maxHealth: 8, isDead: false };
        const state = await WarPieceGame.prototype._collectAIBridgeState.call(game, 2);
        assert(state.player_id === 2, 'player_id 应为 2，实际 ' + state.player_id);
        return 'player_id=' + state.player_id;
    });

    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(46));
    console.log('BUG 回归测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
}

main().catch((err) => {
    console.error('回归测试脚本出错：', err && err.stack || err);
    process.exit(2);
});
