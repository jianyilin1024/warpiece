'use strict';
/**
 * 在线 E2E 辅助（2026-12-23）：军旗机制上线后，结束准备前必须先放置己方军旗。
 * 页面对象需提供 eval(expression)；本函数通过正式的建筑放置入口（在线会发 prepPlaceBuilding intent）摆旗。
 */
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function placeOnlineBanner(page, pid, timeout = 12000) {
    const pos = await page.eval(`(() => {
        const g = game, fm = g.fortificationManager;
        if (!fm || typeof fm._validatePlacement !== 'function') return { error: 'no fortificationManager' };
        const dir = g.buildingManager && g.buildingManager.deploymentBuildingDirection === 'vertical' ? 'vertical' : 'horizontal';
        const s = ${pid} === 1 ? 0 : Math.floor(g.gridSizeX / 2);
        const e = ${pid} === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
        for (let r = 1; r < g.gridSizeY - 2; r++) {
            for (let c = s + 1; c < e - 3; c++) {
                if (g.grid[r] && g.grid[r][c]) continue;
                const v = fm._validatePlacement('banner', ${pid}, r, c, dir);
                if (v && v.ok) return { r, c, dir };
            }
        }
        return { error: 'no free banner spot' };
    })()`);
    if (!pos || pos.error) throw new Error('找军旗位置失败：' + JSON.stringify(pos));
    await page.eval(`(() => { const res = game.buildingManager.placeDeploymentBuilding('banner', ${pos.r}, ${pos.c}, ${pid}); return res || null; })()`);
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        const ok = await page.eval(`(() => { try { return !!(game.fortificationManager && game.fortificationManager.getBanner && game.fortificationManager.getBanner(${pid})); } catch (_) { return false; } })()`);
        if (ok) return pos;
        await sleep(150);
    }
    throw new Error(`等待 P${pid} 军旗放置广播超时：` + JSON.stringify(pos));
}

module.exports = { placeOnlineBanner };
