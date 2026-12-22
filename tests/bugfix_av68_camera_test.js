#!/usr/bin/env node
/**
 * bugfix_av68_camera_test.js — 无大营的小地图（32×32）镜头不应把顶部行滚出视口
 *
 * 公共 BUG av68：AI 只剩 archer@(2,29)，但 centerMapOnPlayerBase 在无 base 的自定义地图上
 * 用 gridH*0.5 强制垂直居中，32×32=1024 高、约 512~648 高视口下 y=-188，把顶部 ~6 行滚出容器；
 * 玩家看不到最后一个 AI 单位，误以为“AI 全灭了却还没获胜”。修复：无 base 时地图比视口高则顶对齐。
 */
'use strict';
const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const MapWindowManager = H.globalValue(sandbox, 'MapWindowManager');
if (!MapWindowManager) { console.error('MapWindowManager 未加载'); process.exit(1); }

function makeEl(w, h) {
    return {
        clientWidth: w, clientHeight: h, offsetWidth: w, offsetHeight: h,
        style: {}, classList: { add() {}, remove() {} },
        addEventListener() {}, getBoundingClientRect() { return { left: 0, top: 0, width: w, height: h }; }
    };
}
const mapEl = makeEl(1024, 1024);
const gameEl = makeEl(1058, 648);
const oldGet = sandbox.document.getElementById;
sandbox.document.getElementById = (id) => {
    if (id === 'map-container') return mapEl;
    if (id === 'game-container') return gameEl;
    return oldGet ? oldGet.call(sandbox.document, id) : null;
};

function makeGame(gridX, gridY, base) {
    return {
        gridSizeX: gridX, gridSizeY: gridY, scrollingMap: false, projectionManager: null,
        structureManager: { getBase: () => base || null }
    };
}
let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log('  OK    ' + name + (detail ? ' — ' + detail : '')); }
    else { fail++; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}

const g = makeGame(32, 32, null);
const mw = new MapWindowManager(g);
for (const pid of [1, 2]) {
    const ok = mw.centerOnPlayerBase(pid);
    const t = mw.getMapTransform();
    check(`32x32 无大营 P${pid} 镜头顶对齐（row2 的 archer 可见）`, ok && t.y === 0, `y=${t.y}, scale=${t.scale}`);
    // archer row2 像素 y = 2*32*scale + y；应落在 [0, viewH] 内
    const cellTotal = 32;
    const archerTop = 2 * cellTotal * t.scale + t.y;
    check(`P${pid} row2 单位在视口内`, archerTop >= 0 && archerTop + 26 <= 648, `top=${archerTop}`);
}

// 有大营的自定义地图保持原有“对准大营”行为（不因修复被强行拉到顶部）
const baseGame = makeGame(32, 32, { centerRow: 10, centerCol: 6 });
const mw2 = new MapWindowManager(baseGame);
mw2.centerOnPlayerBase(1);
const t2 = mw2.getMapTransform();
check('有大营地图仍以基地为中心（既有行为不变）', t2.y !== 0, `y=${t2.y}`);

// 近方形小地图 32×20（1024×640）且视口 648 高：地图≈视口，仍应顶对齐/不裁掉顶部
const small = makeGame(32, 20, null);
gameEl.clientWidth = 1058; gameEl.clientHeight = 500;
const mw3 = new MapWindowManager(small);
mw3.centerOnPlayerBase(1);
const t3 = mw3.getMapTransform();
check('32x20 无大营小地图顶对齐', t3.y === 0, `y=${t3.y}`);

sandbox.document.getElementById = oldGet;
console.log(`\n镜头回归: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
