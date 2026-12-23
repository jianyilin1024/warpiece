#!/usr/bin/env node
/**
 * bugfix_grid_alignment_test.js — 2026-12-23 视觉几何统一回归（真实 Edge）
 *
 * 用户报告：迷雾 / 大部分单位的攻击范围与格子轻微错位；篝火图片与实际格不对应。
 * 根因：.grid 的 2px 布局边框把 cell 起点推到 (map+2,+2)，而迷雾 canvas 从 map(0,0)
 *       按 32px 格距绘制；大量覆盖层硬编码 -1px/30px/+2；篝火用 col*30 忽略 32px 格距。
 * 修复：去 .grid 布局边框（::after 保留视觉外框）；cell 从 map 原点起、32×32；
 *       所有范围指示器/覆盖层铺满所属 cell；fog/pieces/campfire 共用同一 32px 格距；
 *       滚动投影副本同样用 32px 轨道 + 0 gap。
 *
 * 断言（真实 Edge，hotseat 布阵 50×30）：
 *   A. 容器/格子几何：grid=map=1600×960；cell(0,0) 在 map 左上；cell 32×32；无布局边框
 *   B. 范围覆盖层：archer/crossbow/cavalry/axe/armor_destroyer/elephant/knight/healer/
 *      mage(baseStyle)/strongman(default)/spearman(default)/thrower/shield/ballista/
 *      flexible aimed 射线/control-range 的 rect 与所属 cell 四边误差 ≤0.5px
 *   C. 迷雾：两层 canvas 像素边界与 cell 边界完全一致（不透明段、半透明单位罩）
 *   D. 篝火 (7,26)/(4,28)：rect 与真实 cell 完全一致（32×32，居中图片）
 *   E. 棋子：26×26 在 32×32 cell 内居中（四边 3px）
 *   F. 滚动投影：副本 cell 32×32；副本内攻击指示器与 cell 对齐；棋子副本居中；
 *      迷雾 canvas 在副本上的像素边界与副本 cell 对齐
 * 用法：node tests/bugfix_grid_alignment_test.js
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
function findEdge() { return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', path.join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/Application/msedge.exe')].find(p => fs.existsSync(p)); }
async function waitFor(fn, timeout = 25000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(150); } throw new Error('等待超时：' + label + (last ? ' / ' + last.message : '')); }
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } else if (m.method) for (const fn of this.listeners.get(m.method) || []) fn(m.params); }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(m, f) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(f); }
    close() { try { this.ws.close(); } catch (_) {} }
}
let failed = 0; const results = [];
async function check(name, fn) { try { const d = await fn(); results.push({ name, ok: true, detail: d || '' }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); } catch (e) { failed++; results.push({ name, ok: false, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); } }
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }

const PROBE = async () => {
    const g = game;
    const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const delta = (a, b) => ({ dl: a.l - b.l, dt: a.t - b.t, dr: a.r - b.r, db: a.b - b.b, dw: a.w - b.w, dh: a.h - b.h });
    const cellEl = (row, col, root = null) => (root || document).querySelector('.cell[data-row="' + row + '"][data-col="' + col + '"]');
    const mapEl = document.getElementById('map-container');
    const out = { cells: {}, inds: {}, campfires: [], scroll: {} };
    out.rects = { map: rect(mapEl), grid: rect(document.getElementById('game-grid')), fog: rect(document.getElementById('fog-layer')), ufog: rect(document.getElementById('unit-fog-layer')) };
    out.gridCss = (() => { const gs = getComputedStyle(document.getElementById('game-grid')); const ps = getComputedStyle(document.getElementById('game-grid'), '::after'); return { border: gs.borderLeftWidth, gap: gs.gap, afterBorder: ps.borderLeftWidth }; })();
    for (const [r, c] of [[0, 0], [10, 10], [29, 49], [7, 26], [4, 28]]) out.cells[r + ',' + c] = rect(cellEl(r, c));

    const IND_SEL = '.attack-indicator,.attack-box,.archer-attack-indicator,.crossbowman-attack-indicator,.cavalry-attack-indicator,.knight-attack-indicator,.mage-attack-indicator,.healer-attack-indicator,.strongman-attack-indicator,.sword-attack,.spear-attack,.ballista-range-cell,.thrower-attack-indicator,.shield-protection-indicator';
    const clearInd = () => { document.querySelectorAll(IND_SEL + ',#control-range-overlay').forEach(e => e.remove()); };
    const collect = () => Array.from(document.querySelectorAll(IND_SEL)).map(e => {
        const pc = e.closest ? e.closest('.cell') : null;
        const cEl = pc || (e.dataset && e.dataset.row !== undefined ? cellEl(e.dataset.row, e.dataset.col) : null);
        const er = rect(e), cr = rect(cEl);
        return { cls: String(e.className), row: e.dataset ? e.dataset.row : null, col: e.dataset ? e.dataset.col : null, rect: er, cell: cr, delta: cr ? delta(er, cr) : null };
    });
    const probe = async (name, fn) => {
        clearInd(); let err = null, n = 0;
        try { const r = await fn(); n = (r && typeof r === 'object') ? (r.n || 0) : (r || 0); } catch (e) { err = String(e && e.stack || e); }
        const items = collect();
        const worst = items.reduce((m, x) => x.delta ? Math.max(m, Math.abs(x.delta.dl), Math.abs(x.delta.dt), Math.abs(x.delta.dr), Math.abs(x.delta.db)) : m, 0);
        out.inds[name] = { n, count: items.length, err, worst: Math.round(worst * 1000) / 1000, items: items.length, sample: items[0] || null };
    };
    await probe('archer', () => { const p = g.placePiece(9, 8, 1, 'archer', 'right'); return p && g.archerManager.showAttackIndicators(p); });
    await probe('crossbowman', () => { const p = g.placePiece(11, 8, 1, 'crossbowman', 'right'); g.selectedPiece = { row: p.row, col: p.col, id: p.id }; const m = g.crossbowmanManager; if (m.setCrossbowmanState) m.setCrossbowmanState(p, 1); return m.showAttackIndicators(p); });
    await probe('cavalry', () => { const p = g.placePiece(13, 8, 1, 'cavalry', 'right'); return p && g.cavalryManager.showAttackIndicators(p); });
    await probe('axe_warrior(absolute)', () => { const p = g.placePiece(15, 8, 1, 'axe_warrior', 'right'); return p && g.axeWarriorManager.showAttackIndicators(p); });
    await probe('armor_destroyer(absolute)', () => { const p = g.placePiece(17, 8, 1, 'armor_destroyer', 'right'); return p && g.armorDestroyerManager.showAttackIndicators(p); });
    await probe('knight(cone)', () => { const p = g.placePiece(2, 16, 1, 'knight', 'right'); return p && g.knightManager.showAttackIndicators(p); });
    await probe('healer(baseStyle path)', () => { const p = g.placePiece(19, 8, 1, 'healer', 'right'); return p && g.healerManager.showAttackIndicators(p); });
    await probe('mage(baseStyle path)', () => g.mageManager.showRangeCells([{ row: 23, col: 9 }, { row: 23, col: 10 }], { className: 'mage-attack-indicator', baseStyle: { backgroundColor: 'rgba(147, 112, 219, 0.3)', border: '2px solid purple' } }));
    await probe('strongman(default)', () => g.strongmanManager.showRangeCells([{ row: 3, col: 13, style: { backgroundColor: 'rgba(0, 255, 0, 0.3)', border: '2px solid green' } }], { className: 'strongman-attack-indicator' }));
    await probe('spearman(default)', () => g.spearmanManager.showRangeCells([{ row: 20, col: 10 }, { row: 21, col: 10 }], { className: 'attack-indicator spear-attack' }));
    await probe('thrower', () => { g.throwerManager.markThrowerAttackBox([{ row: 14, col: 14 }, { row: 15, col: 14 }], 1, 'horizontal'); return 2; });
    await probe('shield_bearer', () => { const p = g.placePiece(16, 14, 1, 'shield_bearer', 'right'); p.shieldMode = 'erected'; p.shield = { health: 5 }; g.shieldBearerManager.showProtectionRange(p); return 3; });
    await probe('ballista(range)', () => { const p = g.placePiece(19, 13, 1, 'ballista', 'right'); const cr = rect(cellEl(p.row, p.col)); g.ballistaManager.showBallistaAttackRange(p, { clientX: cr.l + 16 + 600, clientY: cr.t + 16 }); return 1; });
    await probe('flexible-aimed(ray)', () => { const p = g.grid[11][8]; const AM = g.aimedAttackManager; const a = AM.isFlexibleAimed, b = AM.canShowAim, c = AM.isOwnTurn; AM.isFlexibleAimed = () => true; AM.canShowAim = () => true; AM.isOwnTurn = () => true; try { p.aimAngle = 0; p.aimTarget = { row: p.row, col: p.col + 4 }; return AM.showAimIndicators(p, { readyOnly: false }); } finally { AM.isFlexibleAimed = a; AM.canShowAim = b; AM.isOwnTurn = c; } });
    await probe('elephant_warrior', () => { const p = g.placePiece(12, 12, 1, 'elephant_warrior', 'right'); return p && g.elephantWarriorManager.showAttackIndicators(p); });
    // control range overlay
    clearInd();
    try {
        const c = { row: 6, col: 16 }; const p = g.placePiece(c.row, c.col, 1, 'sword_warrior', 'right'); const gm = g.gridManager; const orig = gm.calculateControlRange;
        gm.calculateControlRange = () => new Map([[c.row + ',' + c.col, 0], [c.row + ',' + (c.col + 1), 1]]);
        try { gm.showControlRange(p); } finally { gm.calculateControlRange = orig; }
        const ov = document.getElementById('control-range-overlay');
        out.control = { n: ov ? ov.children.length : 0, items: ov ? Array.from(ov.children).map((e, i) => { const r = rect(e), cr = rect(cellEl(c.row, c.col + i)); return { rect: r, cell: cr, delta: delta(r, cr) }; }) : [] };
    } catch (e) { out.control = { err: String(e && e.stack || e) }; }
    clearInd();

    // 棋子居中
    try { const p = g.grid[9][8]; const pe = g.getPieceElement(p.row, p.col); const pr = rect(pe), cr = rect(cellEl(p.row, p.col)); out.piece = { rect: pr, cell: cr, delta: delta(pr, cr) }; } catch (e) { out.piece = { err: String(e) }; }

    // 篝火 li5q
    for (const [r, c] of [[7, 26], [4, 28]]) {
        try {
            const cf = g.structureManager.createCampfire(1, r, c);
            const el = cf && document.getElementById(cf.id);
            const er = rect(el), cr = rect(cellEl(r, c));
            out.campfires.push({ row: r, col: c, rect: er, cell: cr, delta: delta(er, cr), parent: el && el.parentElement && el.parentElement.id });
        } catch (e) { out.campfires.push({ err: String(e) }); }
    }

    // 迷雾像素边界（第 10 行 col 5..10 已探索，其中 5..7 当前可见）
    try {
        const fow = g.fogOfWarManager; const rows = g.gridSizeY, cols = g.gridSizeX;
        fow._gridRows = rows; fow._gridCols = cols;
        const explored = new Array(rows * cols).fill(0), visible = new Array(rows * cols).fill(0);
        for (let c = 5; c <= 10; c++) explored[10 * cols + c] = 1;
        for (let c = 5; c <= 7; c++) visible[10 * cols + c] = 1;
        fow.exploredGrid = explored; fow.fogGrid = visible; fow._viewPlayer = fow._currentViewPlayer ? fow._currentViewPlayer() : 1; fow.exploredByPlayer[fow._viewPlayer] = explored;
        fow.renderFog();
        const px = (ctx, x, y) => ctx.getImageData(x, y, 1, 1).data[3];
        const c1 = fow.ctx, c2 = fow.unitCtx, fog = rect(document.getElementById('fog-layer'));
        out.fog = { alpha: {}, boundary: {} };
        const xs = { c5: 5 * 32, c8: 8 * 32, c11: 11 * 32 };
        out.fog.alpha = {
            first_leftOfC5: px(c1, xs.c5 - 1, 10 * 32 + 16), first_atC5: px(c1, xs.c5, 10 * 32 + 16),
            first_atC11: px(c1, xs.c11, 10 * 32 + 16), unit_atC8: px(c2, xs.c8, 10 * 32 + 16), unit_atC10: px(c2, 10 * 32, 10 * 32 + 16), unit_atC11: px(c2, xs.c11, 10 * 32 + 16),
            unit_leftOfC8: px(c2, xs.c8 - 1, 10 * 32 + 16)
        };
        for (const k of ['c5', 'c8', 'c11']) {
            const col = { c5: 5, c8: 8, c11: 11 }[k]; const cr = rect(cellEl(10, col));
            out.fog.boundary[k] = { cellLeft: cr.l, canvasEdge: fog.l + xs[k], diff: (fog.l + xs[k]) - cr.l };
        }
    } catch (e) { out.fog = { err: String(e && e.stack || e) }; }

    // 滚动模式前置：全部可见
    try { const fow = g.fogOfWarManager; const all = new Array(g.gridSizeY * g.gridSizeX).fill(1); fow.exploredGrid = all; fow.fogGrid = all.slice(); fow.exploredByPlayer[fow._viewPlayer || 1] = all; fow.renderFog(); } catch (_) {}
    out.beforeScrollFog = rect(document.getElementById('fog-layer'));
    out.scrollPlan = { target: null };
    let target = null;
    for (let r = 16; r < g.gridSizeY - 1 && !target; r++) for (let c = 3; c < 20 && !target; c++) if (!g.grid[r][c]) target = { row: r, col: c };
    out.scrollPlan.target = target;
    return out;
};

const PROBE_SCROLL = async (target) => {
    const g = game;
    const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const delta = (a, b) => ({ dl: a.l - b.l, dt: a.t - b.t, dr: a.r - b.r, db: a.b - b.b, dw: a.w - b.w, dh: a.h - b.h });
    const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out = { copies: [] };
    const ar = g.placePiece(target.row, target.col, 1, 'archer', 'right');
    g.scrollingMap = true;
    if (g.projectionManager && !g.projectionManager.projections.has(0)) g.projectionManager.createPrimaryProjection();
    if (g.mapWindowManager) g.mapWindowManager.setMapTransform({ x: 0, y: 0, scale: 1 });
    await frame(); await frame(); await new Promise(r => setTimeout(r, 200));
    if (ar) { g.selectedPiece = { row: ar.row, col: ar.col, id: ar.id }; g.archerManager.showAttackIndicators(ar); g.projectionManager.syncAttackIndicators(); }
    await frame(); await frame();
    out.copies = Array.from(g.projectionManager.projections.keys()).map(Number).sort((a, b) => a - b);
    const getCopy = copy => {
        const root = document.querySelector('.map-projection[data-copy="' + copy + '"]'); if (!root) return null;
        const grid = root.querySelector('.grid'); const cell = (r, c) => grid.querySelector('.cell[data-row="' + r + '"][data-col="' + c + '"]');
        const inds = ar ? Array.from(root.querySelectorAll('.attack-indicator')) : [];
        return {
            copy, root: rect(root), grid: rect(grid), cell00: rect(cell(0, 0)), cell1010: rect(cell(10, 10)),
            piece: ar ? (() => { const pe = root.querySelector('.piece[data-piece-id="' + ar.id + (copy === 0 ? '' : '_p' + copy) + '"]'); const r = rect(pe); const cr = rect(cell(ar.row, ar.col)); return { rect: r, cell: cr, delta: delta(r, cr) }; })() : null,
            inds: inds.map(e => { const row = parseInt(e.dataset.row), col = parseInt(e.dataset.col); const r = rect(e), cr = rect(cell(row, col)); return { row, col, rect: r, cell: cr, delta: delta(r, cr) }; })
        };
    };
    out.samples = out.copies.map(getCopy).filter(Boolean);
    // 副本 1 的迷雾像素边界
    try {
        const fow = g.fogOfWarManager; const rows = g.gridSizeY, cols = g.gridSizeX;
        const explored = new Array(rows * cols).fill(0), visible = new Array(rows * cols).fill(0);
        for (let c = 5; c <= 10; c++) explored[10 * cols + c] = 1;
        for (let c = 5; c <= 7; c++) visible[10 * cols + c] = 1;
        fow.exploredGrid = explored; fow.fogGrid = visible; fow.exploredByPlayer[fow._viewPlayer || 1] = explored; fow.renderFog();
        const root1 = document.querySelector('.map-projection[data-copy="1"]'); const grid1 = root1.querySelector('.grid'); const fogle = rect(document.getElementById('fog-layer'));
        const c5 = rect(grid1.querySelector('.cell[data-row="10"][data-col="5"]')), c8 = rect(grid1.querySelector('.cell[data-row="10"][data-col="8"]')), c11 = rect(grid1.querySelector('.cell[data-row="10"][data-col="11"]'));
        const alphaAt = (ctx, edgeX) => { const x = Math.max(0, Math.floor(edgeX - fogle.l)); return ctx.getImageData(x, 10 * 32 + 16, 1, 1).data[3]; };
        out.fogCopy1 = {
            canvasLeft: fogle.l,
            firstBeforeC5: alphaAt(fow.ctx, c5.l - 0.5), firstAtC5: alphaAt(fow.ctx, c5.l + 0.5),
            unitBeforeC8: alphaAt(fow.unitCtx, c8.l - 0.5), unitAtC8: alphaAt(fow.unitCtx, c8.l + 0.5), unitAtC10: alphaAt(fow.unitCtx, c11.l - 0.5), unitAtC11: alphaAt(fow.unitCtx, c11.l + 0.5),
            c5Left: c5.l, c8Left: c8.l, c11Left: c11.l
        };
    } catch (e) { out.fogCopy1 = { err: String(e && e.stack || e) }; }
    return out;
};

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-grid-align-'));
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort(), debugPort = await freePort(); const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null; const pageErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'ignore', 'ignore'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1700,1050', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load'); await sleep(500); };

        console.log('\n视觉几何统一回归：格子/迷雾/攻击范围/篝火/滚动副本（真实 Edge）\n' + '='.repeat(64));
        await goto(base + '/start.html');
        await evalJS(`sessionStorage.clear(); sessionStorage.setItem('game_mode', 'hotseat'); true`);
        await goto(base + '/index.html');
        await waitFor(async () => await evalJS(`typeof game !== 'undefined' && !!document.getElementById('mode-selection-screen') && getComputedStyle(document.getElementById('mode-selection-screen')).display !== 'none'`), 20000, 'mode screen');
        await evalJS(`document.getElementById('deployment-mode-btn').click(); true`);
        await waitFor(async () => await evalJS(`window.LoadoutSelection && LoadoutSelection.isOpen()`), 10000, 'loadout');
        await sleep(300);
        await evalJS(`(() => { LoadoutSelection.applyRecommend(); LoadoutSelection.removeItem('building', 'campfire'); LoadoutSelection.toggle('building', 'arrow_tower'); LoadoutSelection.confirmCurrent(); return true; })()`);
        await sleep(550);
        await evalJS(`(() => { const b = document.getElementById('loadout-handoff-next'); if (b) b.click(); return true; })()`);
        await sleep(450);
        await waitFor(async () => await evalJS(`window.LoadoutSelection && LoadoutSelection.isOpen()`), 10000, 'P2 loadout');
        await evalJS(`LoadoutSelection.applyRecommend(); LoadoutSelection.confirmCurrent(); true`);
        await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, 'loadout done');
        await waitFor(async () => await evalJS(`typeof game !== 'undefined' && game.gameMode === 'deployment' && game.isPreparationPhase && game._gameInitialized`), 20000, 'prep');
        await sleep(600);

        const res = await evalJS(`(${PROBE.toString()})()`);
        await check('A1 容器/网格：grid 与 map/fog 同为 1600×960，无布局边框（::after 保留 2px 外框）', async () => {
            const r = res.rects, c = res.gridCss;
            assert(Math.abs(r.map.w - 1600) < 0.6 && Math.abs(r.map.h - 960) < 0.6, 'map 尺寸：' + JSON.stringify(r.map));
            assert(Math.abs(r.grid.w - 1600) < 0.6 && Math.abs(r.grid.h - 960) < 0.6, 'grid 尺寸（旧 1600×964 回归）：' + JSON.stringify(r.grid));
            assert(c.border === '0px' && c.afterBorder === '2px', 'grid 边框：' + JSON.stringify(c));
            assert(Math.abs(r.grid.l - r.map.l) < 0.5 && Math.abs(r.grid.t - r.map.t) < 0.5, 'grid 与 map 原点不一致');
            assert(Math.abs(r.fog.l - r.map.l) < 0.5 && Math.abs(r.fog.t - r.map.t) < 0.5, 'fog 与 map 原点不一致');
            return `map=grid=fog=1600×960 @(${r.map.l},${r.map.t})，border=${c.border}，::after=${c.afterBorder}`;
        });
        await check('A2 cell 几何：cell(0,0) 在 map 左上，cell 32×32，最后格贴 map 右下', async () => {
            const c = res.cells, m = res.rects.map, c00 = c['0,0'], c1010 = c['10,10'], last = c['29,49'];
            assert(Math.abs(c00.l - m.l) < 0.5 && Math.abs(c00.t - m.t) < 0.5, 'cell(0,0) 不在 map 原点：' + JSON.stringify({ c00, m }));
            assert(Math.abs(c1010.w - 32) < 0.5 && Math.abs(c1010.h - 32) < 0.5 && Math.abs(c1010.l - (m.l + 10 * 32)) < 0.5 && Math.abs(c1010.t - (m.t + 10 * 32)) < 0.5, 'cell(10,10)：' + JSON.stringify(c1010));
            assert(Math.abs(last.r - m.r) < 0.5 && Math.abs(last.b - m.b) < 0.5, '末格未贴齐 map 右下：' + JSON.stringify({ last, m }));
            return `cell(0,0)=(${c00.l},${c00.t})=map 原点；cell(10,10)=32×32；末格 right/bottom=map right/bottom`;
        });
        await check('B 范围覆盖层：16 类指示器（含 absolute/baseStyle/default/aim/control-range）四边与 cell 误差≤0.5px', async () => {
            const bad = [];
            for (const [name, v] of Object.entries(res.inds)) {
                if (v.err) { bad.push(name + ' 异常: ' + v.err.split('\n')[0]); continue; }
                if (!v.count) { bad.push(name + ' 未创建指示器'); continue; }
                if (v.worst > 0.5) bad.push(name + ' worst=' + v.worst + ' sample=' + JSON.stringify(v.sample && v.sample.delta));
            }
            assert(bad.length === 0, bad.join('；'));
            return Object.entries(res.inds).map(([k, v]) => k + '×' + v.count).join('，');
        });
        await check('B2 control-range-overlay：叠加层每个格 32×32，与对应 cell 对齐', async () => {
            const c = res.control;
            assert(c && !c.err && c.n === 2, 'overlay：' + JSON.stringify(c));
            for (const it of c.items) assert(Math.abs(it.delta.dl) <= 0.5 && Math.abs(it.delta.dt) <= 0.5 && Math.abs(it.delta.dr) <= 0.5 && Math.abs(it.delta.db) <= 0.5, 'control-range 偏移：' + JSON.stringify(it));
            return 'overlay 2 格均与 cell 四边对齐（旧 30×30 → 32×32）';
        });
        await check('C 迷雾 canvas 像素边界 = cell 边界（不透明地形罩 + 半透明单位罩）', async () => {
            const f = res.fog; assert(f && !f.err, 'fog 探针异常：' + (f && f.err));
            const a = f.alpha;
            assert(a.first_leftOfC5 > 8 && a.first_atC5 <= 8, '第一层边界不在 cell(10,5) 左边：' + JSON.stringify(a));
            assert(a.first_atC11 > 8, '第一层在 cell(10,11) 仍有雾：' + JSON.stringify(a));
            // 单位罩只覆盖 explored-not-visible = col8..10：col8 左边界起、col10 内仍 >0、col11 起归零（col11 未探索由第一层遮）
            assert(a.unit_leftOfC8 <= 8 && a.unit_atC8 > 8 && a.unit_atC10 > 8 && a.unit_atC11 <= 8, '单位罩边界不在 cell(10,8)..cell(10,11)：' + JSON.stringify(a));
            for (const k of ['c5', 'c8', 'c11']) assert(Math.abs(f.boundary[k].diff) <= 0.5, 'canvas 边界 vs cell：' + JSON.stringify(f.boundary[k]));
            return `透明度：col5 左 ${a.first_leftOfC5}→${a.first_atC5}；单位罩 col8 左 ${a.unit_leftOfC8}→${a.unit_atC8}；canvas 与 cell 边界差≤0.5px`;
        });
        await check('D 篝火 li5q：(7,26)/(4,28) 的 rect 与真实 cell 完全一致（32×32）', async () => {
            const bad = [];
            for (const cf of res.campfires) {
                if (cf.err) { bad.push('异常 ' + cf.err); continue; }
                for (const k of ['dl', 'dt', 'dr', 'db']) if (Math.abs(cf.delta[k]) > 0.5) bad.push(`(${cf.row},${cf.col}) ${k}=${cf.delta[k]}`);
                if (cf.parent !== 'map-container') bad.push('parent=' + cf.parent);
            }
            assert(res.campfires.length === 2 && bad.length === 0, bad.join('；'));
            const a = res.campfires[0], b = res.campfires[1];
            return `(7,26)→(${a.rect.l},${a.rect.t}) 32×32；(4,28)→(${b.rect.l},${b.rect.t})；旧实现分别偏 (-54,-16)/(-58,-10)`;
        });
        await check('E 棋子：26×26 在 32×32 cell 内居中（四边各 3px）', async () => {
            const p = res.piece; assert(p && !p.err, 'piece 探针异常');
            assert(Math.abs(p.delta.dl - 3) <= 0.5 && Math.abs(p.delta.dt - 3) <= 0.5 && Math.abs(p.delta.dr + 3) <= 0.5 && Math.abs(p.delta.db + 3) <= 0.5, '棋子未居中：' + JSON.stringify(p.delta));
            return `piece.rect=(${p.rect.l},${p.rect.t}) 26×26；cell=(${p.cell.l},${p.cell.t}) 32×32；四边偏移 +3/-3`;
        });

        const scroll = await evalJS(`(${PROBE_SCROLL.toString()})(${JSON.stringify(res.scrollPlan.target)})`);
        await check('F1 滚动投影：副本 cell 为 32×32、从各副本 root 原点起；主投影/副本网格宽度均 1600', async () => {
            assert(scroll && scroll.copies.length >= 3, '未创建滚动投影副本：' + JSON.stringify(scroll && scroll.copies));
            for (const s of scroll.samples) {
                for (const k of ['cell00', 'cell1010']) assert(Math.abs(s[k].w - 32) < 0.5 && Math.abs(s[k].h - 32) < 0.5, `copy ${s.copy} ${k} 非 32×32：` + JSON.stringify(s[k]));
                assert(Math.abs(s.cell00.l - s.root.l) < 0.5 && Math.abs(s.cell00.t - s.root.t) < 0.5, `copy ${s.copy} cell00 不在 root 原点`);
                assert(Math.abs(s.cell1010.l - (s.root.l + 320)) < 0.5 && Math.abs(s.cell1010.t - (s.root.t + 320)) < 0.5, `copy ${s.copy} cell(10,10) 位置错误`);
            }
            return `副本 [${scroll.copies.join(',')}]：各 cell 32×32，cell(10,10) 偏移 320px（旧：30px + 2px gap）`;
        });
        await check('F2 滚动投影：副本内攻击指示器与 cell 完全对齐（同步克隆不累积、不偏 -1px）', async () => {
            let total = 0;
            for (const s of scroll.samples) {
                assert(s.inds.length > 0, `copy ${s.copy} 无攻击指示器副本`);
                for (const ind of s.inds) { total++; for (const k of ['dl', 'dt', 'dr', 'db']) assert(Math.abs(ind.delta[k]) <= 0.5, `copy ${s.copy} (${ind.row},${ind.col}) ${k}=${ind.delta[k]}`); }
            }
            return `${scroll.samples.length} 个副本共 ${total} 个指示器副本，四边 delta=0`;
        });
        await check('F3 滚动投影：棋子副本 26×26 在各副本 cell 中居中（+3/-3）', async () => {
            for (const s of scroll.samples) {
                assert(s.piece, `copy ${s.copy} 无棋子副本`);
                assert(Math.abs(s.piece.delta.dl - 3) <= 0.5 && Math.abs(s.piece.delta.dt - 3) <= 0.5 && Math.abs(s.piece.delta.dr + 3) <= 0.5 && Math.abs(s.piece.delta.db + 3) <= 0.5, `copy ${s.copy} 棋子未居中：` + JSON.stringify(s.piece.delta));
            }
            return `副本 [${scroll.samples.map(s => s.copy).join(',')}] 棋子均为 26×26 居中`;
        });
        await check('F4 滚动投影：迷雾像素在副本 1 内仍与 cell 边界对齐（两副本间无缝循环）', async () => {
            const f = scroll.fogCopy1; assert(f && !f.err, '副本迷雾探针异常：' + (f && f.err));
            assert(f.firstBeforeC5 > 8 && f.firstAtC5 <= 8, `副本1 第一层未在 cell(10,5) 左边界切换：` + JSON.stringify(f));
            assert(f.unitBeforeC8 <= 8 && f.unitAtC8 > 8 && f.unitAtC10 > 8 && f.unitAtC11 <= 8, `副本1 单位罩未在 cell(10,8)/cell(10,11) 切换：` + JSON.stringify(f));
            return `副本1 cell(10,5).left=${f.c5Left}；第一层 ${f.firstBeforeC5}→${f.firstAtC5}，单位罩 ${f.unitBeforeC8}→${f.unitAtC8}→(col10 右)${f.unitAtC10}→${f.unitAtC11}，边界一致`;
        });
        assert(pageErrors.length === 0, '页面异常：' + pageErrors.slice(0, 3).join(' | '));
        console.log('\n' + '='.repeat(64) + `\n结果：${results.filter(r => r.ok).length}/${results.length} 通过` + (failed ? `，${failed} 失败` : '，全部通过'));
    } catch (e) {
        failed++; console.error('\n测试脚本异常：' + (e && e.stack || e));
    } finally {
        try { if (cdp) cdp.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { if (server) server.kill(); } catch (_) {}
        await sleep(400);
        process.exit(failed ? 1 : 0);
    }
})();
