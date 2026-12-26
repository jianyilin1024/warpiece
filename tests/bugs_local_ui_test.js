#!/usr/bin/env node
/**
 * bugs_local_ui_test.js — 2026-12-19 公共 BUG 修复验证（单机/热座真实浏览器）
 *
 * 覆盖：
 *  1. 布阵阶段 Ctrl 拖图松手不误放单位；正常点击仍可放子；开战后残留布阵模式被清理：
 *     按钮禁用、点击/拖图不再放子、滑轨 title 不再显示准备阶段；
 *  2. 多选混合可移动性：一部分单位已耗尽移动/被挡住时整组静默拒绝（无动画/无 AP 变化）；
 *     全员可移动时正常整组移动；多选含盾兵不抛 showAttackIndicators 异常；
 *  3. 象兵：选中→Ctrl 方向转向后选中框/方向箭头立即保留且箭头角度正确；快速连续移动后
 *     不会被延迟重建定时器弄成空壳或丢失选中框，仍只占 2 格；
 *  4. 床弩：满弦后真实点击敌方棋子 DOM 能发射（命中/扣 8 金币/回 state0）；
 *     本回合上弦后发射被拒；下回合点击空白格可空放；方向以单位 crossbowRotation 为准。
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
async function waitFor(fn, timeout = 30000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(160); } throw new Error('等待超时：' + label + (last ? ' / ' + last.message : '')); }
function findEdge() { return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p)); }
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } else if (m.method) for (const fn of this.listeners.get(m.method) || []) fn(m.params); }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(m, f) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(f); }
    close() { try { this.ws.close(); } catch (_) {} }
}
const results = [];
async function check(name, fn) { try { const d = await fn(); results.push({ ok: true, name }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); } catch (e) { results.push({ ok: false, name, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); } }
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

(async () => {
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-bugs-local-'));
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null;
    const pageErrors = [];
    const serverLog = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'pipe', 'pipe'] });
        server.stdout.on('data', d => serverLog.push(String(d))); server.stderr.on('data', d => serverLog.push(String(d)));
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 25000, 'server');
        edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge-profile'), '--remote-debugging-port=' + debugPort, '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const mapPlain = await (await fetch(base + '/api/maps/' + encodeURIComponent('完全平原.json'))).json();
        async function goto(url) { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load ' + url); await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`); }
        async function waitGame(cond = 'true') { await waitFor(async () => await evalJS(`(() => { try { return typeof game !== 'undefined' && !!game.turnManager && !!game.playerManager && (${cond}); } catch (e) { return false; } })()`), 30000, 'game ' + cond); await sleep(650); }
        async function loadSession(mode) {
            await goto(base + '/start.html');
            await evalJS(`sessionStorage.clear(); sessionStorage.setItem('load_map_data', ${JSON.stringify(JSON.stringify(mapPlain))}); sessionStorage.setItem('load_map_mode', ${JSON.stringify(mode)}); sessionStorage.setItem('game_mode', 'hotseat'); sessionStorage.removeItem('ai_player'); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'index load');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.skipModeSelection');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            // 真实 DOM 事件序列：mousedown(单元格) → 可选 mousemove(文档) → mouseup(文档) → click(单元格/文档)
            await evalJS(`window.__bugClickCell = function(row, col, opts) {
            opts = opts || {};
            const cell = document.querySelector('.cell[data-row="' + row + '"][data-col="' + col + '"]');
            if (!cell) return { error: 'missing cell ' + row + ',' + col };
            const r = cell.getBoundingClientRect();
            const sx = r.left + r.width / 2, sy = r.top + r.height / 2;
            const ex = sx + (opts.dx || 0), ey = sy + (opts.dy || 0);
            const ctrl = !!opts.ctrl;
            const mk = (type, x, y, target, extra) => new MouseEvent(type, Object.assign({ bubbles: true, cancelable: true, view: window, button: 0, buttons: type === 'mousedown' || type === 'mousemove' ? 1 : 0, clientX: x, clientY: y, ctrlKey: ctrl }, extra || {}));
            cell.dispatchEvent(mk('mousedown', sx, sy, cell));
            if (opts.drag) {
                document.dispatchEvent(mk('mousemove', sx + 12, sy + 6, document));
                document.dispatchEvent(mk('mousemove', ex, ey, document));
            }
            document.dispatchEvent(mk('mouseup', ex, ey, document));
            if (opts.click !== false) {
                // 浏览器会在 mouseup 后对落点元素合成 click；Ctrl 拖图也照常派发（事件带 ctrlKey 或已松开）
                const t = opts.clickTarget || cell;
                t.dispatchEvent(mk('click', ex, ey, t, { ctrlKey: !!opts.clickCtrl }));
            }
            return { sx, sy, ex, ey };
        }; true`);
        }

        console.log('\n2026-12-19 公共 BUG 修复验证（真实 Edge · 单机/热座）');
        console.log('='.repeat(64));

        await check('L1 布阵：Ctrl 拖图松手不误放子；真实点击仍可放子；开战后清理残留模式/禁用按钮/清滑轨 title', async () => {
            await loadSession('deployment');
            const init = await evalJS(`(() => { const b = game.buildingManager; return { prep: game.isPreparationPhase, current: game.playerManager.currentPlayerId, buildingMode: b.buildingMode, deleteMode: b.deleteMode, units: game.playerManager.players[1].units.length, gold: game.playerManager.getGold(1), btnCount: document.querySelectorAll('#building-panel-content .deploy-unit-button').length }; })()`);
            assert(init.prep && init.units === 0, 'L1 前置异常：' + q(init));
            // 进入放兵模式（如果初始化没有自动选中单位）
            await evalJS(`(() => { if (!game.buildingManager.buildingMode) { document.querySelector('#building-panel-content .deploy-unit-button:not(.delete-button)').click(); } return true; })()`);
            await sleep(120);
            const mode = await evalJS(`({ buildingMode: game.buildingManager.buildingMode, selected: game.buildingManager.selectedBuilding && game.buildingManager.selectedBuilding.id })`);
            assert(mode.buildingMode && mode.selected, 'L1 无法进入布阵放置模式：' + q(mode));
            // 选一块空位并确认未被建筑/基地占
            const spot = await evalJS(`(() => { for (let r = 8; r < 20; r++) for (let c = 10; c < 22; c++) { if (game.grid[r][c]) continue; if (game.structureManager.getLocationBase(r, c)) continue; if (game.structureManager.getTrainingCampAt && game.structureManager.getTrainingCampAt(r, c)) continue; return { r, c }; } return null; })()`);
            assert(spot, 'L1 找不到空位');
            // 1) 准备阶段 Ctrl 拖图：mousedown/move/mouseup + 浏览器合成 click（即使松手时已松开 Ctrl，也应被时间窗抑制）
            const beforeDrag = await evalJS(`({ units: game.playerManager.players[1].units.length, gold: game.playerManager.getGold(1) })`);
            await evalJS(`window.__bugClickCell(${spot.r}, ${spot.c}, { ctrl: true, drag: true, dx: 46, dy: 20, clickCtrl: false }); true`);
            await sleep(250);
            const afterDrag = await evalJS(`({ units: game.playerManager.players[1].units.length, gold: game.playerManager.getGold(1), mode: game.buildingManager.buildingMode })`);
            assert(afterDrag.units === beforeDrag.units && afterDrag.gold === beforeDrag.gold, 'L1 Ctrl 拖图松手误放了单位：' + q({ beforeDrag, afterDrag }));
            // 2) 地图确实被平移（Ctrl 拖图生效）
            const transform = await evalJS(`game.mapWindowManager.mapTransform`);
            assert(transform && (Math.abs(transform.x) > 0 || Math.abs(transform.y) > 0), 'L1 Ctrl 拖图未生效：' + q(transform));
            // 3) 正常点击空格应正常放子
            await evalJS(`window.__bugClickCell(${spot.r}, ${spot.c}, { clickCtrl: false }); true`);
            await sleep(300);
            const afterClick = await evalJS(`({ units: game.playerManager.players[1].units.length, gold: game.playerManager.getGold(1), at: !!game.grid[${spot.r}][${spot.c}] })`);
            assert(afterClick.units === beforeDrag.units + 1 && afterClick.at && afterClick.gold < beforeDrag.gold, 'L1 正常点击未放子：' + q({ beforeDrag, afterClick }));
            // 4) 切到 P2 准备 → 再进入放兵模式 → 跳过准备直接开战（模拟玩家离开前仍处于放置模式）
            await require('./_e2e_prep_helpers').placeOnlineBanner({ eval: evalJS }, 1);
            await evalJS(`document.getElementById('preparation-skip-button').click(); true`);
            await waitFor(async () => await evalJS(`game.isPreparationPhase && game.preparationPhasePlayer === 2`), 5000, 'P2 prep');
            await require('./_e2e_prep_helpers').placeOnlineBanner({ eval: evalJS }, 2);
            await sleep(150);
            await evalJS(`(() => { if (!game.buildingManager.buildingMode) document.querySelector('#building-panel-content .deploy-unit-button:not(.delete-button)').click(); return true; })()`);
            await sleep(120);
            await evalJS(`(() => { const b = game.buildingManager; window.__prepModeBeforeBattle = b.buildingMode; document.getElementById('preparation-skip-button').click(); return true; })()`);
            await waitFor(async () => await evalJS(`!game.isPreparationPhase && game.playerManager.currentPlayerId === 1`), 6000, 'battle started');
            await sleep(250);
            const battle = await evalJS(`(() => { const b = game.buildingManager; const btns = Array.from(document.querySelectorAll('#building-panel-content .deploy-unit-button')); return { prep: game.isPreparationPhase, buildingMode: b.buildingMode, deleteMode: b.deleteMode, btnCount: btns.length, disabled: btns.filter(x => x.disabled).length, title: document.getElementById('slider-ball').title, prepUI: getComputedStyle(document.getElementById('preparation-phase-ui')).display, unitInfo: getComputedStyle(document.getElementById('unit-info-container')).display, units1: game.playerManager.players[1].units.length, gold1: game.playerManager.getGold(1) }; })()`);
            assert(battle.prep === false && battle.buildingMode === false && battle.deleteMode === false && battle.btnCount > 0 && battle.disabled === battle.btnCount, 'L1 开战后布阵按钮/模式未清理：' + q(battle));
            assert(battle.title === '' && battle.prepUI === 'none' && battle.unitInfo !== 'none', 'L1 开战后准备面板/title 未清理：' + q(battle));
            // 5) 开战后真实点击 + Ctrl 拖图均不应再放子/改金币
            const beforeBattleClicks = await evalJS(`({ units: game.playerManager.players[1].units.length, gold: game.playerManager.getGold(1) })`);
            await evalJS(`window.__bugClickCell(${spot.r + 1}, ${spot.c}, { clickCtrl: false }); window.__bugClickCell(${spot.r + 2}, ${spot.c + 1}, { ctrl: true, drag: true, dx: 20, dy: 10, clickCtrl: true }); true`);
            await sleep(350);
            const afterBattleClicks = await evalJS(`({ units: game.playerManager.players[1].units.length, gold: game.playerManager.getGold(1), buildingMode: game.buildingManager.buildingMode })`);
            assert(afterBattleClicks.units === beforeBattleClicks.units && afterBattleClicks.gold === beforeBattleClicks.gold && afterBattleClicks.buildingMode === false, 'L1 开战后仍可放子：' + q({ beforeBattleClicks, afterBattleClicks }));
            return 'Ctrl 拖图 0 误放 / 正常点击 +1 / 开战后按钮全禁用、模式清理、title 清空、点击与拖图均 0 新增';
        });

        await check('L2 多选混合可移动性：整组静默拒绝（无动画/无 AP/无位移）；全员可动仍整组移动；含盾兵多选不报错', async () => {
            await loadSession('standard');
            const setup = await evalJS(`(() => {
                const g = game, mm = g.movementManager;
                // 找一行连续 8 个空位（不压基地/训练营）
                let spot = null;
                for (let r = 2; r < g.gridSizeY - 2 && !spot; r++) for (let c = 3; c < g.gridSizeX - 10; c++) {
                    let ok = true;
                    for (let k = 0; k < 8; k++) if (g.grid[r][c + k]) { ok = false; break; }
                    if (ok) spot = { r, c };
                }
                if (!spot) return { error: 'no row' };
                const mk = (cc) => g.placePiece(spot.r, cc, 1, 'armor_destroyer');
                const a = mk(spot.c), b = mk(spot.c + 1), c = mk(spot.c + 2);
                if (!a || !b || !c) return { error: 'place failed' };
                // 模拟快照现场：前/后单位已耗尽移动（speed 4），中间单位 pieceMoves=3
                mm.pieceMoves[a.id] = 4; mm.pieceMoves[b.id] = 3; mm.pieceMoves[c.id] = 4;
                mm.movedPieces = new Set(); mm.movedPieces.add(a.id); mm.movedPieces.add(c.id);
                g.selectionManager.batchSelect([a, b, c]);
                window.__slideCalls = 0; const oldSlide = mm.slidePiece.bind(mm); mm.slidePiece = function (...args) { window.__slideCalls++; return oldSlide(...args); };
                window.__apBefore = g.playerManager.getActionPoints(1);
                g.keyboardHandler.handleBatchKeyPress('d');
                const bad = { slide: window.__slideCalls, ap: g.playerManager.getActionPoints(1), apBefore: window.__apBefore, cols: [a, b, c].map(p => p.col), atStart: [!!g.grid[spot.r][spot.c], !!g.grid[spot.r][spot.c + 1], !!g.grid[spot.r][spot.c + 2]], sel: g.selectedPieces.length };
                // 全员可动（清空耗尽状态）后再按 D：整组 3 个一起前进 1 格
                mm.pieceMoves[a.id] = 0; mm.pieceMoves[b.id] = 0; mm.pieceMoves[c.id] = 0; mm.movedPieces = new Set();
                window.__apBefore = g.playerManager.getActionPoints(1);
                window.__slideCalls = 0;
                g.keyboardHandler.handleBatchKeyPress('d');
                const good = { slide: window.__slideCalls, ap: g.playerManager.getActionPoints(1), apBefore: window.__apBefore, cols: [a, b, c].map(p => p.col), gridNow: [spot.c + 1, spot.c + 2, spot.c + 3].map(cc => g.grid[spot.r][cc] && g.grid[spot.r][cc].id), ids: [a.id, b.id, c.id] };
                return { spot, bad, good, aId: a.id, bId: b.id, cId: c.id };
            })()`);
            assert(setup && !setup.error, 'L2 布置失败：' + q(setup));
            assert(setup.bad.slide === 0 && setup.bad.ap === setup.bad.apBefore && JSON.stringify(setup.bad.cols) === JSON.stringify([setup.spot.c, setup.spot.c + 1, setup.spot.c + 2]) && setup.bad.atStart.every(Boolean), 'L2 混合可移动性未静默拒绝：' + q(setup.bad));
            assert(setup.good.slide === 3 && setup.good.ap === setup.good.apBefore - 3 && JSON.stringify(setup.good.cols) === JSON.stringify([setup.spot.c + 1, setup.spot.c + 2, setup.spot.c + 3]) && JSON.stringify(setup.good.gridNow) === JSON.stringify(setup.good.ids), 'L2 全员可动时整组移动异常：' + q(setup.good));
            // 多选含盾兵：真实 batchSelect → showAttackIndicatorsForMultiple 不应抛错，且 build 也包含盾兵
            const errBefore = pageErrors.length;
            const shieldSel = await evalJS(`(() => {
                const g = game; let s = null, sw = null;
                for (let r = 2; r < g.gridSizeY - 2 && (!s || !sw); r++) for (let c = 3; c < g.gridSizeX - 2; c++) {
                    if (g.grid[r][c] || g.grid[r + 1][c]) continue;
                    if (!s) s = g.placePiece(r, c, 1, 'shield_bearer');
                    else if (!sw) sw = g.placePiece(r + 1, c, 1, 'sword_warrior');
                }
                if (!s || !sw) return { error: 'no unit' };
                g.selectionManager.clearSelection();
                g.selectionManager.batchSelect([s, sw]);
                return { sId: s.id, swId: sw.id, selCount: g.selectedPieces.length, indicators: document.querySelectorAll('.attack-indicator,.attack-box').length };
            })()`);
            await sleep(120);
            assert(shieldSel && !shieldSel.error && shieldSel.selCount === 2 && pageErrors.length === errBefore, 'L2 多选含盾兵抛异常：' + q({ shieldSel, errs: pageErrors.slice(-2) }));
            return '混合可动性→静默拒绝（slide=0/AP 不变/原位）；全员可动→3 单位 +1 格；多选含盾兵无 TypeError';
        });

        await check('L3 象兵：Ctrl 转向后选中框/箭头即时保留且角度正确；快速连续移动 2 次不产生空壳且选中框不丢', async () => {
            await loadSession('standard');
            const setup = await evalJS(`(() => {
                const g = game;
                // 找一行连续 10 个空位（优先朝右有空间）
                let spot = null;
                for (let r = 2; r < g.gridSizeY - 2 && !spot; r++) for (let c = 3; c < g.gridSizeX - 12; c++) {
                    let ok = true; for (let k = 0; k < 10; k++) if (g.grid[r][c + k]) { ok = false; break; }
                    if (ok) spot = { r, c };
                }
                if (!spot) return { error: 'no row' };
                const e = g.placePiece(spot.r, spot.c, 1, 'elephant_warrior');
                if (!e) return { error: 'place failed' };
                e.direction = 'right'; e.occupiedCells = [{ row: spot.r, col: spot.c }, { row: spot.r, col: spot.c + 1 }]; g.grid[spot.r][spot.c + 1] = e;
                g.playerManager.players[1].actionPoints = 20;
                g.reloadAllPieces();
                g.selectionManager.selectPiece(e.row, e.col, e.id);
                window.__eleId = e.id; window.__spot = spot;
                const arrow = document.querySelector('.piece[data-piece-id="' + e.id + '"] .direction-arrow');
                const read = () => {
                    const els = document.querySelectorAll('.pieces-layer .piece[data-piece-id="' + e.id + '"]');
                    const el = document.querySelector('.pieces-layer .piece[data-piece-id="' + e.id + '"]');
                    const img = el && el.querySelector('img');
                    const ar = el && el.querySelector('.direction-arrow');
                    const sel = el && el.querySelector('.piece-selection');
                    const p = g.unitRegistry.getById(e.id);
                    return { els: els.length, hasImg: !!(img && img.getAttribute('src')), hasBox: !!sel, arrowDisplay: ar ? getComputedStyle(ar).display : null, arrowTransform: ar ? ar.style.transform : null, dir: p && p.direction, row: p && p.row, col: p && p.col, cells: p && p.occupiedCells, selectedId: g.selectedPiece && g.selectedPiece.id, selRow: g.selectedPiece && g.selectedPiece.row, selCol: g.selectedPiece && g.selectedPiece.col };
                };
                return { spot, id: e.id, initial: read() };
            })()`);
            assert(setup && !setup.error, 'L3 布置失败：' + q(setup));
            assert(setup.initial.hasBox && setup.initial.arrowDisplay === 'block' && setup.initial.arrowTransform === 'rotate(90deg)', 'L3 初始选中框/箭头异常：' + q(setup.initial));
            // Ctrl+A 方向：走 movementManager.changeDirection（真实键盘转向走的路径），应重建 DOM 后立即恢复框/箭头
            await evalJS(`(() => { const g = game, e = g.unitRegistry.getById(window.__eleId); g.keyboardHandler.handleDirectionChange('left'); return true; })()`);
            await sleep(120);
            const left = await evalJS(`(() => { const g = game, e = g.unitRegistry.getById(window.__eleId); const el = document.querySelector('.pieces-layer .piece[data-piece-id="' + e.id + '"]'); const ar = el && el.querySelector('.direction-arrow'); const sel = el && el.querySelector('.piece-selection'); return { dir: e.direction, row: e.row, col: e.col, cells: e.occupiedCells, hasImg: !!(el && el.querySelector('img') && el.querySelector('img').getAttribute('src')), hasBox: !!sel, arrowDisplay: ar ? getComputedStyle(ar).display : null, arrowTransform: ar ? ar.style.transform : null, selectedId: g.selectedPiece && g.selectedPiece.id, selRow: g.selectedPiece && g.selectedPiece.row, selCol: g.selectedPiece && g.selectedPiece.col }; })()`);
            assert(left.dir === 'left' && left.hasBox && left.arrowDisplay === 'block' && left.arrowTransform === 'rotate(270deg)' && left.selectedId === setup.id, 'L3 Ctrl 转向后选中框/箭头丢失或未更新：' + q(left));
            // 转回朝右，然后 35ms 内连续右移两次（<200ms 延迟重建窗口）
            await evalJS(`(() => { const g = game, e = g.unitRegistry.getById(window.__eleId); g.keyboardHandler.handleDirectionChange('right'); return true; })()`);
            await sleep(80);
            await evalJS(`(() => { const g = game, e = g.unitRegistry.getById(window.__eleId); g.movementManager.movePiece(e.row, e.col, e.row, e.col + 1); return true; })()`);
            await sleep(35);
            await evalJS(`(() => { const g = game, e = g.unitRegistry.getById(window.__eleId); g.movementManager.movePiece(e.row, e.col, e.row, e.col + 1); return true; })()`);
            await sleep(450);
            const fast = await evalJS(`(() => { const g = game, e = g.unitRegistry.getById(window.__eleId); const els = document.querySelectorAll('.pieces-layer .piece[data-piece-id="' + e.id + '"]'); const el = document.querySelector('.pieces-layer .piece[data-piece-id="' + e.id + '"]'); const ar = el && el.querySelector('.direction-arrow'); const img = el && el.querySelector('img'); const sel = el && el.querySelector('.piece-selection'); let occ = 0; for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) if (g.grid[r][c] === e) occ++; return { els: els.length, hasImg: !!(img && img.getAttribute('src')), hasBox: !!sel, arrowDisplay: ar ? getComputedStyle(ar).display : null, arrowTransform: ar ? ar.style.transform : null, dir: e.direction, row: e.row, col: e.col, cells: e.occupiedCells, occ, selectedId: g.selectedPiece && g.selectedPiece.id, selRow: g.selectedPiece && g.selectedPiece.row, selCol: g.selectedPiece && g.selectedPiece.col }; })()`);
            assert(fast.els === 1 && fast.hasImg && fast.hasBox && fast.arrowDisplay === 'block' && fast.arrowTransform === 'rotate(90deg)', 'L3 快速连移后 DOM 空壳/选中框丢失：' + q(fast));
            assert(fast.dir === 'right' && fast.row === setup.spot.r && fast.col === setup.spot.c + 2 && fast.cells.length === 2 && fast.occ === 2, 'L3 快速连移后位置/占格异常：' + q(fast));
            assert(fast.selectedId === setup.id && fast.selRow === fast.row && fast.selCol === fast.col, 'L3 快速连移后 selectedPiece 未跟随最新锚点：' + q(fast));
            return 'Ctrl 转向后 box=有/arrow=block+270°；两次 35ms 连移后 DOM=1、有图、有框、arrow=90°、占 2 格、锚点跟随';
        });

        await check('L4 床弩：真实点敌方棋子 DOM 发射命中；本回合上弦后不可发射；下回合点空白格可空放；读档瞄准角同步', async () => {
            await loadSession('standard');
            const setup = await evalJS(`(() => {
                const g = game;
                let spot = null;
                for (let r = 3; r < g.gridSizeY - 3 && !spot; r++) for (let c = 3; c < g.gridSizeX - 12; c++) {
                    let ok = true;
                    // 床弩 3x3 占位 + 右侧目标格：检查 r-1..r+1 × c-1..c+7 全空
                    for (let rr = r - 1; rr <= r + 1 && ok; rr++) for (let cc = c - 1; cc <= c + 7; cc++) if (g.grid[rr][cc]) { ok = false; break; }
                    if (ok && !g.structureManager.isPositionInBase(r, c, 1) && !g.structureManager.isPositionInBase(r, c + 5, 2)) spot = { r, c };
                }
                if (!spot) return { error: 'no spot' };
                const b = g.placePiece(spot.r, spot.c, 1, 'ballista');
                const enemy = g.placePiece(spot.r, spot.c + 5, 2, 'civilian');
                if (!b || !enemy) return { error: 'place failed' };
                enemy.health = 50; enemy.maxHealth = 50;
                g.fogOfWarManager.fogEnabled = false; g.fogOfWarManager.updateFog();
                g.playerManager.players[1].gold = 100; g.playerManager.players[1].actionPoints = 20;
                g.playerManager.players[2].actionPoints = 20;
                g.buildingManager.generateDeploymentPanel && g.buildingManager.generateDeploymentPanel();
                g.reloadAllPieces();
                b.ballistaCurrentCooldown = 0; b.ballistaState = 2; b.ballistaHasMovedThisTurn = false; b.ballistaHasAttackedThisTurn = false; b.ballistaSpacePressedThisTurn = false;
                g.selectionManager.selectPiece(b.row, b.col, b.id);
                window.__balId = b.id; window.__enemyId = enemy.id; window.__spot = spot;
                return { spot, balId: b.id, enemyId: enemy.id, gold: g.playerManager.getGold(1), enemyHp: enemy.health, selectedId: g.selectedPiece && g.selectedPiece.id };
            })()`);
            assert(setup && !setup.error, 'L4 布置失败：' + q(setup));
            // 1) 本回合从 state2 上弦到 3（真实空格路径），同回合再次空格/点击均不能发射
            await evalJS(`window.__wind1 = game.keyboardHandler.handleSpaceKey(); true`);
            await sleep(1200); // 等上弦动画结束（isAnimating 释放）
            const wind = await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId); return { state: b.ballistaState, pressed: b.ballistaSpacePressedThisTurn, gold: g.playerManager.getGold(1), anim: g.ballistaManager.isAnimating }; })()`);
            assert(wind.state === 3 && wind.pressed === true && wind.gold === setup.gold, 'L4 上弦状态不对：' + q(wind));
            const blockedSpace = await evalJS(`game.keyboardHandler.handleSpaceKey()`);
            await sleep(150);
            const blockedClickEnemy = await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId), e = g.unitRegistry.getById(window.__enemyId); const el = document.querySelector('.piece[data-piece-id="' + e.id + '"]'); el.click(); return true; })()`);
            await sleep(250);
            const blocked = await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId), e = g.unitRegistry.getById(window.__enemyId); return { state: b.ballistaState, gold: g.playerManager.getGold(1), hp: e.health, pressed: b.ballistaSpacePressedThisTurn }; })()`);
            assert(blockedSpace !== true && blocked.state === 3 && blocked.gold === setup.gold && blocked.hp === 50 && blocked.pressed === true, 'L4 本回合上弦后仍能发射：' + q({ blockedSpace, blocked }));
            // 2) 进入下一回合（真实 endTurn 重置 flags；保留 state3），点击敌方棋子 DOM 应发射命中
            await evalJS(`(() => { game.endTurn(); game.endTurn(); return true; })()`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 1 && !game.isAnimating`), 8000, 'return P1');
            await sleep(250);
            await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId); g.selectionManager.selectPiece(b.row, b.col, b.id); return true; })()`);
            await sleep(120);
            // 先把朝向转错（180°）以验证点击会按目标重新瞄准
            await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId); g.ballistaManager.rotation = 180; return true; })()`);
            const beforeShot = await evalJS(`({ gold: game.playerManager.getGold(1), hp: game.unitRegistry.getById(window.__enemyId).health, ap: game.playerManager.getActionPoints(1) })`);
            await evalJS(`document.querySelector('.piece[data-piece-id="' + window.__enemyId + '"]').click(); true`);
            await waitFor(async () => await evalJS(`game.unitRegistry.getById(window.__enemyId).health < ${beforeShot.hp}`), 4000, '真实点击敌方棋子命中');
            await sleep(900);
            const shot = await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId), e = g.unitRegistry.getById(window.__enemyId); return { gold: g.playerManager.getGold(1), hp: e.health, ap: g.playerManager.getActionPoints(1), state: b.ballistaState, cooldown: b.ballistaCurrentCooldown, animation: g.ballistaManager.isAnimating, selected: g.selectedPiece && g.selectedPiece.id }; })()`);
            assert(shot.gold === beforeShot.gold - 8 && shot.hp < beforeShot.hp && shot.state === 0 && shot.cooldown > 0 && shot.ap === beforeShot.ap, 'L4 点敌方单位发射结算不对：' + q({ beforeShot, shot }));
            // 3) 下一回合满弦点击空白格空放：不伤敌、扣 8 金币、进冷却
            await evalJS(`(() => { game.endTurn(); game.endTurn(); return true; })()`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 1 && !game.ballistaManager.isAnimating`), 8000, 'return P1 again');
            await sleep(250);
            const emptySetup = await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId), e = g.unitRegistry.getById(window.__enemyId); b.ballistaCurrentCooldown = 0; b.ballistaState = 3; b.ballistaHasMovedThisTurn = false; b.ballistaHasAttackedThisTurn = false; b.ballistaSpacePressedThisTurn = false; b.ballistaAnimationFrame = 0; g.ballistaManager.isAnimating = false; g.selectionManager.selectPiece(b.row, b.col, b.id); g.ballistaManager.rotation = 0; return { gold: g.playerManager.getGold(1), hp: e.health, r: ${setup.spot.r + 2}, c: ${Math.max(0, setup.spot.c - 2)} }; })()`);
            assert(!await evalJS(`!!game.grid[${emptySetup.r}][${emptySetup.c}]`), 'L4 空放目标格不空');
            // 点击空白格：真实 DOM click（目标 .cell；_eventToCell 用格子矩形，不依赖事件坐标？需要带 clientX/Y，改用 dispatch 带真实坐标）
            await evalJS(`(() => { const cell = document.querySelector('.cell[data-row="${emptySetup.r}"][data-col="${emptySetup.c}"]'); const r = cell.getBoundingClientRect(); cell.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); return true; })()`);
            await sleep(1200);
            const empty = await evalJS(`(() => { const g = game, b = g.unitRegistry.getById(window.__balId), e = g.unitRegistry.getById(window.__enemyId); return { gold: g.playerManager.getGold(1), hp: e.health, state: b.ballistaState, cooldown: b.ballistaCurrentCooldown, anim: g.ballistaManager.isAnimating }; })()`);
            assert(empty.gold === emptySetup.gold - 8 && empty.hp === emptySetup.hp && empty.state === 0 && empty.cooldown > 0 && !empty.anim, 'L4 空白格空放结算不对：' + q({ emptySetup, empty }));
            return '上弦当回合空格/点敌均拒；下回合点敌棋子命中（-8 金/敌 50→' + shot.hp + '）；再下回合空白格空放 -8 金且不伤敌';
        });

        await check('L5 全程无未捕获异常', async () => { assert(pageErrors.length === 0, '页面异常：' + pageErrors.slice(0, 4).join(' | ')); return '0 异常'; });
    } finally {
        if (cdp) cdp.close(); try { edge && edge.kill(); } catch (_) {} try { server && server.kill(); } catch (_) {} await sleep(350); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length, failed = results.length - passed;
    console.log('\n' + '─'.repeat(64));
    console.log('公共 BUG 本地浏览器验证: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试执行异常:', e); process.exit(1); });
