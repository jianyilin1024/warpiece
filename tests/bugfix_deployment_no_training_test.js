#!/usr/bin/env node
/**
 * bugfix_deployment_no_training_test.js — 排兵布阵模式按 S 不得唤起训练菜单（2026-12-22 用户报告）
 *
 * 规则：排兵布阵（deployment）没有训练营/训练系统；S 只应：
 *   - 选中轻骑兵时切换骑射/近战形态（既有功能保留）；
 *   - 准备阶段由 building_manager 的 S 处理切换布阵单位（KeyboardHandler 在准备阶段直接 return）；
 *   - 战斗阶段其它情况不做任何训练菜单动作。
 * 经营（standard）模式的 S 训练入口保持不变。
 */
'use strict';
const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const KeyboardHandler = H.globalValue(sandbox, 'KeyboardHandler');
const TrainingManager = H.globalValue(sandbox, 'TrainingManager');

let passed = 0, failed = 0;
function check(name, fn) {
    try {
        const d = fn();
        passed++; console.log('  OK    ' + name + (d ? ' — ' + d : ''));
    } catch (e) {
        failed++; console.log('  FAIL  ' + name + ' — ' + e.message);
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }

function makeGame(mode, selected) {
    const game = {
        gameActive: true,
        isPreparationPhase: false,
        isOnlineMode: false,
        gameMode: mode,
        selectedPieces: selected || [],
        playerManager: { currentPlayerId: 1 },
        selectionManager: { getSelectedUnits: () => game.selectedPieces.slice() },
        cavalryToggles: [],
        cavalryManager: { toggleCavalryMode(p) { game.cavalryToggles.push(p); } },
        training: { calls: 0, handleTrainingKey() { this.calls++; } }
    };
    game.trainingManager = game.training;
    return game;
}
function pressS(kh, game, extra) {
    const ev = Object.assign({ key: 's', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
        target: {}, preventDefault() {}, stopPropagation() {} }, extra || {});
    kh.handleKeyDown(ev);
}

check('D1 排兵布阵·战斗阶段：无选中 + S 不唤起训练菜单', () => {
    const game = makeGame('deployment');
    const kh = new KeyboardHandler(game);
    pressS(kh, game);
    assert(game.training.calls === 0, 'deployment 下 S 不应调用 trainingManager.handleTrainingKey，实际 ' + game.training.calls);
    return 'training calls=0';
});

check('D2 排兵布阵·战斗阶段：选中普通单位 + S 不唤起训练菜单', () => {
    const game = makeGame('deployment', [{ type: 'axe_warrior' }]);
    const kh = new KeyboardHandler(game);
    pressS(kh, game);
    assert(game.training.calls === 0, 'deployment 普通单位按 S 不应唤起训练');
    return 'training calls=0';
});

check('D3 排兵布阵·战斗阶段：选中轻骑兵 + S 仍切换形态，但不唤起训练菜单', () => {
    const game = makeGame('deployment', [{ type: 'cavalry' }]);
    const kh = new KeyboardHandler(game);
    pressS(kh, game);
    assert(game.cavalryToggles.length === 1 && game.training.calls === 0, `轻骑兵切换应保留且不训练：toggles=${game.cavalryToggles.length}, training=${game.training.calls}`);
    return 'cavalry toggle=1, training=0';
});

check('D4 排兵布阵·准备阶段按 S 不唤起训练菜单（由布阵面板处理切单位）', () => {
    const game = makeGame('deployment', []);
    game.isPreparationPhase = true;
    const kh = new KeyboardHandler(game);
    pressS(kh, game);
    assert(game.training.calls === 0, '准备阶段 KeyboardHandler 也不应训练');
    return 'training calls=0';
});

check('D5 经营模式（standard）选中普通单位 + S 仍进入训练入口', () => {
    const game = makeGame('standard', [{ type: 'axe_warrior' }]);
    const kh = new KeyboardHandler(game);
    pressS(kh, game);
    assert(game.training.calls === 1, 'standard 模式 S 应照常调用 trainingManager，实际 ' + game.training.calls);
    return 'training calls=1';
});

check('D6 TrainingManager.handleTrainingKey 自身在 deployment 模式直接返回（防其它入口）', () => {
    const alerts = [];
    const oldAlert = sandbox.alert;
    sandbox.alert = (...a) => alerts.push(a.join(' '));
    try {
        const tm = new TrainingManager({ gameActive: true, gameMode: 'deployment', trainingWindowOpen: false });
        tm.handleTrainingKey();
        assert(alerts.length === 0, 'deployment 不应弹出任何训练/提示：' + JSON.stringify(alerts));
        assert(tm.trainingWindowOpen === false, 'deployment 不应设置 trainingWindowOpen');
        // 对照：standard 模式仍照常进入（无选中 → 原有“请先选中一个单位”提示）
        const tm2 = new TrainingManager({ gameActive: true, gameMode: 'standard', trainingWindowOpen: false,
            selectedPieces: [], selectedPiece: null,
            playerManager: { currentPlayerId: 1, players: { 1: { restAndRecoverTurns: 0 } } } });
        tm2.handleTrainingKey();
        assert(alerts.length === 1 && /请先选中一个单位/.test(alerts[0]), 'standard 模式 handleTrainingKey 应照常提示，实际 alerts=' + JSON.stringify(alerts));
    } finally {
        sandbox.alert = oldAlert;
    }
    return 'deployment 直接返回；standard 仍照常';
});

console.log(`\n排兵布阵禁训练菜单回归: ${passed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
