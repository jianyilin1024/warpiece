'use strict';
/**
 * 测试辅助（2026-12-23 军旗机制）：排兵布阵必须先放军旗才能结束准备。
 * 只用于测试铺垫，不改变生产逻辑；由测试在 prepSkip/prepReady 前给对应玩家补一面合法军旗。
 */
function ensureBanner(match, pid) {
    const g = match && match.game;
    if (!g || match.mode !== 'deployment' || !g.isPreparationPhase) return false;
    const fm = g.fortificationManager;
    if (!fm || typeof fm.placeDeploymentBuilding !== 'function') return false;
    if (typeof fm.getBanner === 'function' && fm.getBanner(pid)) return true;
    const startCol = Number(pid) === 1 ? 0 : Math.floor(g.gridSizeX / 2);
    const endCol = Number(pid) === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
    for (let r = 0; r < g.gridSizeY; r++) {
        for (let c = startCol; c < endCol; c++) {
            if (g.grid[r] && g.grid[r][c]) continue;
            const res = fm.placeDeploymentBuilding('banner', r, c, Number(pid), 'horizontal');
            if (res && res.ok) return true;
        }
    }
    return false;
}

async function skipPrep(match, pid) {
    ensureBanner(match, pid);
    return match.applyIntent(pid, { type: 'prepSkip' });
}

async function readyPrep(match, pid) {
    ensureBanner(match, pid);
    return match.applyIntent(pid, { type: 'prepReady' });
}

module.exports = { ensureBanner, skipPrep, readyPrep };
