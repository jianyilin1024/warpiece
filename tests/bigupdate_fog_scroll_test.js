#!/usr/bin/env node
/**
 * bigupdate_fog_scroll_test.js — 大更新：双层战争迷雾 + 滚动联通拖拽/投影回归（无头）
 *
 * 覆盖：
 *  A. 第一层地形遮罩 / 第二层单位遮罩语义：isCellVisible（当前可见） vs isCellExplored（永久探索）
 *  B. 布阵阶段：己方半区 explored 且无第一层；敌方半区未探索；P1/P2 各自独立
 *  C. 移动后：离开视野的格 explored 仍为 1、visible 为 0；第二层只覆盖“已探索但不可见”
 *  D. 双层 Canvas 绘制：第一层不透明只画未探索、第二层半透明只画已探索不可见、可见格两层皆空
 *  E. revealTemporarily 只影响当前可见（第二层），不改变 explored（第一层）
 *  F. 不同玩家探索独立；AI 回合保持玩家视角（模拟）
 *  G. 存档：exploredByPlayer 双方往返；旧存档无 explored 时用旧 fogGrid + 己方半区兼容
 *  H. 雾开关：disableFog 后两层都不遮、isCellExplored=true；enableFog/updateFog 后保留探索
 *  I. 滚动联通：第二层 canvas 几何（left/width/height）与第一层同步；addPieceToAllProjections 不重复克隆投影 0
 *
 * 用法：node tests/bigupdate_fog_scroll_test.js
 */
'use strict';

const { boot, globalValue, makeFakeGame } = require('./headless_smoke.js');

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
const q = (v) => { try { return JSON.stringify(v); } catch (_) { return String(v); } };

const { sandbox } = boot();
const g = (name) => globalValue(sandbox, name);

function makeFogGame(width, height, opts = {}) {
    const game = makeFakeGame(sandbox);
    game.gridSizeX = width;
    game.gridSizeY = height;
    game.grid = Array.from({ length: height }, () => new Array(width).fill(null));
    game.scrollingMap = !!opts.scrollingMap;
    game.isPreparationPhase = !!opts.prep;
    game.isOnlineMode = false;
    game.aiAccelerated = false;
    game.turnManager = { isDaytime: !!opts.day, _isAITurn: () => false };
    game.playerManager = { currentPlayerId: opts.currentPlayer || 1 };
    game.structureManager = {
        getBase: () => null,
        getTrainingCampsByPlayer: () => [],
        getCampfiresByPlayer: () => []
    };
    game.getAlivePieces = (player) => (opts.units || []).filter(u => u.player === player && !u.isDead);
    return game;
}

/** 绕过真实 Canvas：注入记录 fillRect 的假 ctx，直接验证两层分别画了什么 */
function attachRecordingLayers(fog) {
    const rows = fog._gridRows, cols = fog._gridCols;
    const total = rows * cols;
    // 真实流程由 initializeFog 设置 _gridRows/_gridCols；测试里直接注入 canvas 时手动补齐
    fog._gridRows = fog._gridRows || fog.game.gridSizeY;
    fog._gridCols = fog._gridCols || fog.game.gridSizeX;
    const R = fog._gridRows, C = fog._gridCols;
    const T = R * C;
    fog._canvasWidth = C * (fog.cellSize + fog.gap);
    fog._canvasHeight = R * (fog.cellSize + fog.gap);
    const makeCtx = () => ({
        fillStyle: '',
        rects: [],
        clearRect() { this.rects = []; },
        fillRect(x, y, w, h) { this.rects.push({ x, y, w, h, fillStyle: this.fillStyle }); }
    });
    fog.canvas = { width: fog._canvasWidth, height: fog._canvasHeight, style: {} };
    fog.ctx = makeCtx();
    fog.unitCanvas = { width: fog._canvasWidth, height: fog._canvasHeight, style: {} };
    fog.unitCtx = makeCtx();
    if (!Array.isArray(fog.fogGrid) || fog.fogGrid.length !== T) fog.fogGrid = new Array(T).fill(0);
    fog.exploredByPlayer = { 1: new Array(T).fill(0), 2: new Array(T).fill(0) };
    fog.exploredGrid = fog.exploredByPlayer[1];
    fog._viewPlayer = 1;
    return fog;
}

function covers(rects, x0, x1, y0, y1) {
    return rects.some(r => r.x <= x0 && r.x + r.w >= x1 && r.y <= y0 && r.y + r.h >= y1);
}

function alphaOf(color) {
    const m = /rgba?\(([^)]+)\)/.exec(String(color));
    if (!m) return 1;
    const p = m[1].split(',').map(s => parseFloat(s));
    return p.length >= 4 ? p[3] : 1;
}

const FogOfWarManager = g('FogOfWarManager');

/* ───────────── A/B 布阵阶段 ───────────── */
check('F1 布阵（P1）：己方半区 explored+visible 且无第一层；敌方半区未探索、不可见', () => {
    const game = makeFogGame(10, 8, { prep: true, currentPlayer: 1 });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.renderPreparationFog(1);
    assert(fog.isCellExplored(3, 1) === true && fog.isCellVisible(3, 1) === true, 'P1 己方半区应已探索且可见');
    assert(fog.isCellExplored(3, 8) === false && fog.isCellVisible(3, 8) === false, 'P1 敌方半区应未探索且不可见');
    assert(fog.isCellExplored(0, 0) === true && fog.isCellExplored(7, 4) === true, 'P1 半区边界格应已探索');
    assert(fog.isCellExplored(0, 5) === false && fog.isCellExplored(7, 9) === false, 'P2 半区不应被 P1 初始探索');
    // 第一层只覆盖敌方半区；第二层（己方全可见）不应画任何格
    const half = 5 * 32;
    assert(covers(fog.ctx.rects, half, half + 32, 0, 32), '第一层应覆盖敌方半区未探索格');
    assert(!covers(fog.ctx.rects, 0, 32, 0, 32), '己方半区不应有第一层');
    assert(fog.unitCtx.rects.length === 0, '布阵己方半区不应有第二层迷雾，实际 ' + fog.unitCtx.rects.length);
    return '左半 explored/visible=1，右半=0；第一层仅右半';
});

check('F2 布阵（P2）：己方（右）半区 explored；不影响 P1 的探索', () => {
    const game = makeFogGame(10, 8, { prep: true, currentPlayer: 2, preparationPhasePlayer: 2 });
    game.isOnlineMode = false;
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.renderPreparationFog(1);
    fog.renderPreparationFog(2);
    assert(fog.isCellExplored(3, 8) === true && fog.isCellVisible(3, 8) === true, 'P2 应按右半区已探索且可见');
    assert(fog.isCellVisible(3, 1) === false, 'P2 看左半区应为当前不可见');
    assert(fog.exploredByPlayer[1][3 * 10 + 1] === 1, 'P1 的探索应保留（左半）');
    assert(fog.exploredByPlayer[1][3 * 10 + 8] === 0, 'P2 的探索不应写进 P1');
    assert(fog.exploredByPlayer[2][3 * 10 + 8] === 1 && fog.exploredByPlayer[2][3 * 10 + 1] === 0, 'P2 探索应只含右半');
    return 'P1 左半 / P2 右半，各自独立';
});

/* ───────────── C 移动后探索保留 ───────────── */
check('F3 移动后：离开视野的格 explored=1/visible=0；新视野内可见；未到过区域仍未探索', () => {
    const unit = { id: 'u1', player: 1, row: 5, col: 2, moveSpeed: 1, isDead: false, occupiedCells: [{ row: 5, col: 2 }] };
    const game = makeFogGame(12, 10, { prep: false, currentPlayer: 1, units: [unit] });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.updateFog();
    const before = { explored: fog.isCellExplored(5, 2), visible: fog.isCellVisible(5, 2) };
    assert(before.explored && before.visible, '起点应已探索且可见');
    assert(fog.isCellVisible(0, 0) === false && fog.isCellExplored(0, 0) === false, '远处应完全未探索');

    // 移动到右侧
    unit.row = 5; unit.col = 8; unit.occupiedCells = [{ row: 5, col: 8 }];
    fog.updateFog();
    assert(fog.isCellVisible(5, 2) === false, '离开后旧格当前应不可见');
    assert(fog.isCellExplored(5, 2) === true, '离开后旧格 explored 应永久保留');
    assert(fog.isCellVisible(5, 8) === true && fog.isCellExplored(5, 8) === true, '新位置应可见且已探索');
    assert(fog.isCellExplored(0, 0) === false, '没去过的远处仍应未探索');
    // 旧格（5,2）已探索不可见 → 第二层覆盖；新格（5,8）可见 → 两层皆不覆盖
    const t = 32;
    assert(covers(fog.unitCtx.rects, 2 * t, 3 * t, 5 * t, 6 * t), '已探索不可见格应由第二层覆盖');
    assert(!covers(fog.ctx.rects, 2 * t, 3 * t, 5 * t, 6 * t), '已探索格第一层不应覆盖（地形可见）');
    assert(!covers(fog.ctx.rects, 8 * t, 9 * t, 5 * t, 6 * t) && !covers(fog.unitCtx.rects, 8 * t, 9 * t, 5 * t, 6 * t), '当前可见格两层都不应覆盖');
    return '旧格 5,2：explored=1/visible=0；新格 5,8：1/1';
});

/* ───────────── D 双层绘制语义 ───────────── */
check('F4 双层 Canvas：未探索→第一层不透明；已探索不可见→第二层半透明；可见→无遮罩', () => {
    const game = makeFogGame(10, 10, { prep: false, currentPlayer: 1 });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    const idx = (r, c) => r * 10 + c;
    fog.exploredGrid[idx(2, 2)] = 1; // 可见
    fog.fogGrid[idx(2, 2)] = 1;
    fog.exploredGrid[idx(2, 3)] = 1; // 已探索不可见
    // (2,4) 未探索
    fog.renderFog();
    const t = 32;
    assert(!covers(fog.ctx.rects, 2 * t, 3 * t, 2 * t, 3 * t), '可见格第一层不应覆盖');
    assert(!covers(fog.unitCtx.rects, 2 * t, 3 * t, 2 * t, 3 * t), '可见格第二层不应覆盖');
    assert(!covers(fog.ctx.rects, 3 * t, 4 * t, 2 * t, 3 * t), '已探索不可见格第一层不应覆盖（地形可见）');
    assert(covers(fog.unitCtx.rects, 3 * t, 4 * t, 2 * t, 3 * t), '已探索不可见格应由第二层覆盖');
    assert(covers(fog.ctx.rects, 4 * t, 5 * t, 2 * t, 3 * t), '未探索格应由第一层覆盖');
    assert(!covers(fog.unitCtx.rects, 4 * t, 5 * t, 2 * t, 3 * t), '未探索格第二层无需重复覆盖');
    const terrainAlpha = alphaOf(fog.ctx.rects[0].fillStyle);
    const shroudAlpha = alphaOf(fog.unitCtx.rects[0].fillStyle);
    assert(terrainAlpha === 1, '第一层应为不透明，实际 alpha=' + terrainAlpha);
    assert(shroudAlpha > 0 && shroudAlpha < 1, '第二层应为半透明，实际 alpha=' + shroudAlpha);
    assert(fog.ctx.rects.length > 0 && fog.unitCtx.rects.length > 0, '两层都应有绘制');
    return '第一层 alpha=' + terrainAlpha + '，第二层 alpha=' + shroudAlpha;
});

/* ───────────── E 临时揭示 ───────────── */
check('F5 revealTemporarily：仅当前可见（第二层）点亮，不改 explored/第一层；失效后恢复', () => {
    const game = makeFogGame(8, 8, { prep: false, currentPlayer: 1 });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.updateFog(); // 无单位：无可见、无探索
    assert(fog.isCellVisible(4, 4) === false && fog.isCellExplored(4, 4) === false, '前置：未探索不可见');
    fog.revealTemporarily(4, 4, 5000);
    assert(fog.isCellVisible(4, 4) === true, '临时揭示应使当前可见=1');
    assert(fog.isCellExplored(4, 4) === false, '临时揭示不应写入 explored');
    const t = 32;
    assert(covers(fog.ctx.rects, 4 * t, 5 * t, 4 * t, 5 * t), '未探索格第一层应仍然覆盖（地形未知）');
    // 清理定时器并重算
    fog._temporaryReveals.clear();
    fog.updateFog();
    assert(fog.isCellVisible(4, 4) === false, '临时揭示结束后当前可见应恢复 0');
    assert(fog.isCellExplored(4, 4) === false, 'explored 始终为 0');
    return 'visible 0→1→0；explored 恒为 0';
});

/* ───────────── F 玩家独立 / AI 视角 ───────────── */
check('F6 不同玩家探索独立；AI 回合 updateFog 保持玩家视角', () => {
    const p1 = { id: 'u1', player: 1, row: 2, col: 2, moveSpeed: 1, isDead: false, occupiedCells: [{ row: 2, col: 2 }] };
    const p2 = { id: 'u2', player: 2, row: 7, col: 8, moveSpeed: 1, isDead: false, occupiedCells: [{ row: 7, col: 8 }] };
    const game = makeFogGame(12, 10, { prep: false, currentPlayer: 1, units: [p1, p2] });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.updateFog();
    assert(fog.isCellExplored(2, 2) === true && fog.isCellExplored(7, 8) === false, 'P1 视角：己方可见已探索，P2 区域未探索');
    assert(fog.exploredByPlayer[1][2 * 12 + 2] === 1 && fog.exploredByPlayer[2][2 * 12 + 2] === 0, 'P1 探索不应写入 P2');

    game.playerManager.currentPlayerId = 2;
    fog.updateFog();
    assert(fog.isCellExplored(7, 8) === true && fog.isCellVisible(7, 8) === true, 'P2 视角应看见/探索 P2 单位周围');
    assert(fog.exploredByPlayer[2][2 * 12 + 2] === 0, 'P2 不应凭空拥有 P1 的探索');
    assert(fog.exploredByPlayer[1][7 * 12 + 8] === 0, 'P2 的探索不应写进 P1');

    // 模拟 AI 回合（P2 由 AI 控制）：updateFog 提前返回，视角/探索保持
    const beforeView = fog._viewPlayer;
    const beforeP1 = fog.exploredByPlayer[1].slice();
    game.turnManager._isAITurn = (pid) => pid === 2;
    const beforeFog = fog.fogGrid.slice();
    fog.updateFog();
    assert(fog._viewPlayer === beforeView, 'AI 回合不应切换显示视角');
    assert(q(fog.exploredByPlayer[1]) === q(beforeP1), 'AI 回合不应改动玩家探索');
    assert(q(fog.fogGrid) === q(beforeFog), 'AI 回合不应改动玩家当前可见');
    return 'P1/P2 探索各自独立；AI 回合保持视角';
});

/* ───────────── G 存档往返 / 旧档兼容 ───────────── */
check('F7 存档往返：fogGrid 当前可见 + 双方 exploredByPlayer 全保留；读档后仍区分两层', () => {
    const unit = { id: 'u1', player: 1, row: 5, col: 2, moveSpeed: 1, isDead: false, occupiedCells: [{ row: 5, col: 2 }] };
    const game = makeFogGame(10, 6, { prep: false, currentPlayer: 1, units: [unit], day: true });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.updateFog();
    unit.col = 7; unit.occupiedCells = [{ row: 5, col: 7 }];
    fog.updateFog(); // (5,2) 变为已探索不可见
    // 给 P2 写入一点独立探索数据
    fog.exploredByPlayer[2][0] = 1;

    const saved = JSON.parse(JSON.stringify(fog.getSaveData()));
    assert(saved.exploredByPlayer && saved.exploredByPlayer[1] && saved.exploredByPlayer[2], '存档应包含 exploredByPlayer 双方');
    assert(Array.isArray(saved.exploredGrid) && saved.exploredGrid.length === 6, '存档应包含当前视角 exploredGrid 行字符串');
    assert(saved.fogGrid && saved.fogEnabled === true, '旧字段 fogGrid/fogEnabled 应保持');

    const game2 = makeFogGame(10, 6, { prep: false, currentPlayer: 1, day: true });
    const fog2 = new FogOfWarManager(game2);
    // 目标雾层未初始化（canvas 为空）：applySaveData 应先建层再恢复
    assert(!fog2.canvas, '前置：目标雾层尚未初始化');
    fog2.applySaveData(saved);
    assert(fog2.canvas, '读档后应建好雾层');
    assert(fog2.isCellVisible(5, 7) === true, '读档后当前可见格应恢复');
    assert(fog2.isCellVisible(5, 2) === false, '读档后旧格当前不可见');
    assert(fog2.isCellExplored(5, 2) === true, '读档后旧格 explored 应恢复（半透明遮罩）');
    assert(fog2.isCellExplored(5, 7) === true, '读档后可见格应已探索');
    assert(fog2.exploredByPlayer[2][0] === 1, 'P2 的探索数据应往返保留');
    const visLen1 = fog2.fogGrid.filter(v => v === 1).length;
    const visLen0 = fog.fogGrid.filter(v => v === 1).length;
    assert(visLen1 === visLen0, '恢复的当前可见格数应一致：' + visLen0 + '→' + visLen1);
    return 'explored 双方往返；当前可见 ' + visLen1 + ' 格；旧格仍为半透明遮罩';
});

check('F8 旧存档兼容：无 explored 字段 → 旧 fogGrid 可见格 + 双方己方半区推导 explored', () => {
    const legacyGrid = {};
    for (let r = 0; r < 6; r++) {
        legacyGrid[r] = {};
        for (let c = 0; c < 10; c++) legacyGrid[r][c] = { visible: false };
    }
    legacyGrid[2][2].visible = true;
    legacyGrid[2][7].visible = true;
    const saved = { fogGrid: legacyGrid, fogEnabled: true };

    const game = makeFogGame(10, 6, { prep: false, currentPlayer: 1 });
    const fog = new FogOfWarManager(game);
    fog.applySaveData(saved);
    assert(fog.canvas, '旧档读入应建雾层');
    assert(fog.isCellVisible(2, 2) === true && fog.isCellVisible(2, 7) === true, '旧档可见格应恢复');
    assert(fog.isCellExplored(2, 2) === true && fog.isCellExplored(2, 7) === true, '旧档可见格应推导为已探索');
    assert(fog.isCellExplored(0, 0) === true, 'P1 己方半区应兼容推导为已探索');
    assert(fog.exploredByPlayer[2][0 * 10 + 9] === 1, 'P2 己方半区应兼容推导为已探索（存 P2 探索）');
    assert(fog.isCellExplored(0, 9) === false, 'P1 视角下 P2 半区仍应是未探索（第一层）');
    assert(fog.exploredByPlayer[1][0] === 1 && fog.exploredByPlayer[2][0] === 0, '半区探索归属 P1');
    assert(fog.exploredByPlayer[2][9] === 1 && fog.exploredByPlayer[1][9] === 0, '半区探索归属 P2');
    assert(fog.exploredByPlayer[2][5] === 1 && fog.exploredByPlayer[1][5] === 0, 'P2 半区起始列属于 P2');
    return '旧 fogGrid 可见格 + 半区推导 explored；旧字段仍可读';
});

check('F9 旧 fogGrid 但无 explored 的在线快照：不缩小已累积的 explored（只增不减）', () => {
    const game = makeFogGame(10, 6, { prep: false, currentPlayer: 1 });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.exploredByPlayer[1][2 * 10 + 8] = 1; // 之前已探索的远处格
    fog.exploredByPlayer[2][1 * 10 + 1] = 1;
    const legacyGrid = {};
    for (let r = 0; r < 6; r++) {
        legacyGrid[r] = {};
        for (let c = 0; c < 10; c++) legacyGrid[r][c] = { visible: false };
    }
    legacyGrid[2][2].visible = true;
    fog.applySaveData({ fogGrid: legacyGrid, fogEnabled: true });
    assert(fog.exploredByPlayer[1][2 * 10 + 8] === 1, '在线快照缺 explored 时不应清除已累积探索');
    assert(fog.exploredByPlayer[2][1 * 10 + 1] === 1, '其他玩家的探索也应保留');
    assert(fog.isCellExplored(2, 2) === true, '快照中的当前可见格应并入 explored');
    return '旧格式快照合并而非覆盖 explored';
});

/* ───────────── H 雾开关 ───────────── */
check('F10 disableFog/enableFog：两层都不遮、isCellExplored=true；恢复后保留探索', () => {
    const unit = { id: 'u1', player: 1, row: 1, col: 1, moveSpeed: 1, isDead: false, occupiedCells: [{ row: 1, col: 1 }] };
    const game = makeFogGame(8, 8, { prep: false, currentPlayer: 1, units: [unit] });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    fog.updateFog();
    // 移动后：旧视野 (1,1) 变成已探索不可见 → 第二层有内容；远处 (7,7) 仍未探索
    unit.row = 3; unit.col = 3; unit.occupiedCells = [{ row: 3, col: 3 }];
    fog.updateFog();
    assert(fog.isCellExplored(1, 1) === true && fog.isCellVisible(1, 1) === false, '旧视野应已探索但不可见');
    assert(fog.isCellExplored(7, 7) === false, '未到过区域应未探索');
    fog.disableFog();
    assert(fog.fogEnabled === false, 'fogEnabled 应 false');
    assert(fog.isCellVisible(7, 7) === true && fog.isCellExplored(7, 7) === true, '关雾后 isCellVisible/isCellExplored 都应为 true');
    assert(fog.ctx.rects.length === 0 && fog.unitCtx.rects.length === 0, '关雾后两层画布都应清空');
    fog.enableFog();
    assert(fog.fogEnabled === true, 'fogEnabled 应 true');
    fog.updateFog();
    assert(fog.isCellExplored(3, 3) === true && fog.isCellExplored(1, 1) === true, '重新开雾后原有探索应保留');
    assert(fog.isCellExplored(7, 7) === false, '重新开雾后未探索区域仍为未探索');
    assert(fog.ctx.rects.length > 0 && fog.unitCtx.rects.length > 0, '重新开雾后两层应重新绘制');
    fog.toggleFog();
    assert(fog.fogEnabled === false, 'toggleFog 应关闭');
    fog.toggleFog();
    assert(fog.fogEnabled === true, 'toggleFog 应再次打开');
    return '两层一致清空/重绘，探索保留';
});

/* ───────────── I 滚动联通：第二层几何 + 投影 0 不重复克隆 ───────────── */
check('F11 滚动联通：syncLayerGeometry 同步两层 canvas；renderFog 按画布宽度复制遮罩列', () => {
    const game = makeFogGame(8, 4, { prep: false, currentPlayer: 1, scrollingMap: true });
    const fog = new FogOfWarManager(game);
    attachRecordingLayers(fog);
    // 模拟投影管理器把两层移动到 left=-256、覆盖 4 个副本
    const width = 4 * 8 * 32;
    fog.syncLayerGeometry(-256, width, 4 * 32);
    assert(fog._canvasWidth === width && fog._canvasHeight === 128, '雾层尺寸应同步');
    for (const cv of [fog.canvas, fog.unitCanvas]) {
        assert(cv.style.left === '-256px' && cv.style.width === width + 'px' && cv.style.height === '128px', '两层 canvas 几何应一致：' + q(cv.style));
    }
    // 已探索不可见第 0 列：应在 4 个副本列都画第二层
    fog.exploredGrid[0] = 1; // (row0,col0) 已探索不可见
    fog.fogGrid[0] = 0;
    fog.renderFog();
    for (let k = 0; k < 4; k++) {
        assert(covers(fog.unitCtx.rects, k * 8 * 32, k * 8 * 32 + 32, 0, 32), '第 ' + k + ' 个副本列应画第二层遮罩');
    }
    return '两层 left/width/height 同步；4 副本列都绘制第二层';
});

check('F12 滚动联通：新棋子不再在主投影里额外克隆出 _p0（投影 0 只保留原件）', () => {
    const game = makeFogGame(4, 4, { scrollingMap: true });
    const MapProjectionManager = g('MapProjectionManager');
    // 用轻量桩验证 addPieceToAllProjections 的投影枚举：0 跳过，其余副本各一次
    const pm = Object.create(MapProjectionManager.prototype);
    const calls = [];
    pm.projections = new Map([
        [0, { root: { dataset: { copy: '0' } }, piecesEl: {} }],
        [1, { root: { dataset: { copy: '1' } }, piecesEl: {} }],
        [-1, { root: { dataset: { copy: '-1' } }, piecesEl: {} }]
    ]);
    pm.addPieceToAllProjections(1, 1, 1, 'u1', (piecesEl, copyIndex) => calls.push(copyIndex));
    assert(q(calls.sort((a, b) => a - b)) === q([-1, 1].sort((a, b) => a - b)), '应只为非 0 投影克隆，实际 ' + q(calls));
    return 'addPieceToAllProjections 跳过投影 0：' + q(calls);
});

/* ───────────── 汇总 ───────────── */
const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '─'.repeat(50));
console.log('双层迷雾 / 滚动联通回归结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
