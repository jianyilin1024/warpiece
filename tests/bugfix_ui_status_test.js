#!/usr/bin/env node
/**
 * bugfix_ui_status_test.js — 公共 BUG 板 UI/状态回归（真实 Edge，非纯 stub）
 *
 * 覆盖：
 *  A. kic0「地图比 50×30 小会多出绿色幕布」：
 *     - 32×32（含紧凑模式）：#map-container / .grid 尺寸跟随真实地图 1024×1024，
 *       右侧不再有超出的 .grid 绿色背景；地图外区域命中 game-container 而非 #game-grid；
 *     - 50×30 保持 1600×960 / 1500 格不变；64×32 大地图按 2048×1024 正确扩展；
 *     - 随机地图路径（renderGrid）改变列×行后容器同步。
 *  B. 0vj1「扎小人命中长矛兵后查询单位状态失败」：
 *     - 选中长矛兵 → 用扎小人命中它 → 不移动鼠标，单位状态面板立即显示「诅咒 / 点数: 2 / 描述」；
 *     - F3 详情（含悬停未选中）输出可读的诅咒名称/点数/描述，不再出现 curse:[object Object]；
 *     - 状态管理器的 add/remove 对当前显示单位即时刷新；其它兵种既有状态显示不回归；
 *     - 诅咒转化：transformCurse 返回转化后的状态类型，点数保持 2；整轮结束转化后的
 *       七宗罪不会在当轮被再减 1（需 turn_manager 的 curseTransformedType 补丁）。
 *
 * 用法：node tests/bugfix_ui_status_test.js
 * 退出码：0 全通过，1 有失败，2 环境问题
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const ART = path.join(ROOT, '.out', 'qa', 'bugs-turn80', 'verify-ui-status');
fs.mkdirSync(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
function findEdge() { return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p)); }
async function waitFor(fn, timeout = 30000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(160); } throw new Error('等待超时：' + label + (last ? ' / ' + last.message : '')); }
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } else if (m.method) for (const fn of this.listeners.get(m.method) || []) fn(m.params); }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(m, f) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(f); }
    close() { try { this.ws.close(); } catch (_) {} }
}
const results = [];
async function check(name, fn) {
    try {
        const d = await fn();
        results.push({ name, ok: true, detail: d || '' });
        console.log('  OK    ' + name + (d ? '  — ' + d : ''));
    } catch (e) {
        results.push({ name, ok: false, detail: e.message });
        console.log('  FAIL  ' + name + '  — ' + e.message);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function loadJson(p) { let t = fs.readFileSync(p, 'utf8'); if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1); return JSON.parse(t); }

/* ───────────── 自包含合成存档（32×32 等尺寸 + 长矛兵/状态样本） ───────────── */
function makePiece(over) {
    const o = Object.assign({
        id: 'unit_test_' + Math.random().toString(36).slice(2, 10), name: '测试单位', player: 1, row: 5, col: 5,
        type: 'spearman', health: 8, maxHealth: 8, moveSpeed: 2, attackPower: 8, attackRange: 1, direction: 'right',
        height: 0, movesThisTurn: 0, attacksThisTurn: 0, lastTurnMoves: 0, lastTurnAttacks: 0, totalMoves: 0, totalAttacks: 0,
        damageDealt: 0, damageTaken: 0, formationStatus: false, turnStartFormationStatus: false, turnStartFormations: [],
        autoAttackRangeLock: null, proficiency: 0, armor: null, maxArmorDurability: 0, tempHealth: 0, tempHealthArmor: 0,
        extraMoves: 0, shieldMode: 'raised', shieldBroken: false, shield: null, attackMode: 'normal', hasAttacked: false,
        attackedShieldThisTurn: false, statuses: [], occupiedCells: [], isDead: false, formations: []
    }, over || {});
    if (!o.occupiedCells || o.occupiedCells.length === 0) o.occupiedCells = [{ row: o.row, col: o.col }];
    return o;
}
function makeSave(opts) {
    const o = opts || {};
    const w = o.w || 32, h = o.h || 32;
    const grid = o.grid || Array.from({ length: h }, () => Array.from({ length: w }, () => ({ terrainType: 'plains', height: 0, states: [] })));
    return {
        name: 'bug_snapshot', timestamp: Date.now(), version: '1.0', type: 'game_save',
        gameMode: 'deployment', gameModeType: 'hotseat', aiPlayerId: null, aiVersusAi: false,
        gridSizeX: w, gridSizeY: h, mapName: 'bugfix-fixture-' + w + 'x' + h,
        currentPlayer: 1, roundNumber: o.round || 1, isDaytime: true, forcedNightUntilRound: 0, forcedDayUntilRound: 0,
        pieces: o.pieces || [], grid,
        bases: {}, trainingCamps: {}, campfires: {},
        playerStats: {
            1: { actionPoints: o.ap1 != null ? o.ap1 : 12, gold: 1024, trainingPoints: 0, restAndRecoverTurns: 0 },
            2: { actionPoints: 12, gold: 1024, trainingPoints: 0, restAndRecoverTurns: 0 }
        },
        runtime: {
            fullRoundCounter: o.fullRoundCounter || 0, playerTurnsInCurrentFullRound: [], hasDrawnCard: false, chargeForwardActive: false,
            globalViewPlayers: [], scrollingMap: false, baseActionPoints: null, lastPlayer: 2,
            attackedUnits: [], strongCivilianAttackRecords: [], damageRecords: [], formationGroups: [], attackRecords: [],
            mageHexagramTurnCount: { 1: 0, 2: 0 },
            movement: { moveDistance: {}, lastPhaseMoveDistance: {}, enteredWaterThisTurn: [], startedTurnInWater: [], synchronizedUnitsMovedThisTurn: [] },
            attack: { attackRecords: [], targetDamageThisTurn: [] }, managers: {}
        },
        cards: { 1: o.handP1 || [], 2: [] }, cardPool: o.cardPool || [], cardStates: { hasDrawnCard: false, temporaryCards: { 1: [], 2: [] } },
        usedNames: [], fogOfWar: { fogGrid: {}, fogEnabled: false }, formationStates: { version: 1, entries: [] },
        isPreparationPhase: false, preparationPhasePlayer: 1, player1PreparationComplete: true, player2PreparationComplete: true,
        actionPointIncrement: 8, deploymentConfig: { initialGold: 1024, actionPointIncrement: 8 }, pieceMoves: {}, movedPieces: [], hasMovedPiece: false
    };
}

/* 若提供真实快照则作为首选（更贴近原 BUG 现场）；缺失时回退合成存档，保证测试自包含 */
const KIC0_SNAPSHOT = path.join(ROOT, '.out', 'qa', 'bugs-turn80', 'bug-20261222-021448-kic0.json');
const V0J1_SNAPSHOT = path.join(ROOT, '.out', 'qa', 'bugs-turn80', 'bug-20261220-084814-0vj1.json');

(async () => {
    const edgePath = findEdge();
    if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-bugfix-ui-'));
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null;
    const pageErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'pipe', 'pipe'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 25000, 'server');
        edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1528,900', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1528, height: 732, deviceScaleFactor: 1.25, mobile: false });
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load ' + url); await sleep(250); };
        const shot = async (name) => { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(ART, name), Buffer.from(r.data, 'base64')); };
        const waitGame = async (cond = 'true') => { await waitFor(async () => await evalJS(`(() => { try { return typeof game !== 'undefined' && !!game.turnManager && !!game.playerManager && !!game.skipModeSelection && !!(${cond}); } catch (e) { return false; } })()`), 30000, 'game ready'); await sleep(650); };

        async function loadSave(save, opts) {
            opts = opts || {};
            await goto(base + '/start.html');
            if (opts.compact) await evalJS(`localStorage.setItem('wp.compactMode', '1'); true`);
            else await evalJS(`localStorage.removeItem('wp.compactMode'); true`);
            await evalJS(`sessionStorage.clear(); sessionStorage.setItem('load_save_data', ${q(JSON.stringify(save))}); sessionStorage.setItem('game_mode', 'hotseat'); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadFromFile=true' });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'index load');
            await waitGame('game.loadedFromSave');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
        }
        const layoutSnapshot = async () => evalJS(`(() => {
            const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: +r.left.toFixed(1), y: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) }; };
            const mc = document.getElementById('map-container'), gc = document.getElementById('game-container');
            const grid = document.querySelector('#map-container #game-grid') || document.querySelector('#map-container .projection-grid');
            const cells = [...document.querySelectorAll('#map-container .cell')];
            const first = cells[0], last = cells[cells.length - 1];
            const gr = gc.getBoundingClientRect();
            const lr = last ? last.getBoundingClientRect() : null;
            // 采样实际格子右侧 8px 的点：应落在地图容器/grid 之外（修正前该处是 .grid 的绿色渐变背景/格子）
            const probeX = lr ? lr.right + 8 : gr.right - 4;
            const probeY = first ? first.getBoundingClientRect().top + 60 : gr.top + 60;
            const probeEl = (probeX < gr.right - 1) ? document.elementFromPoint(probeX, probeY) : null;
            return {
                map: { w: game.gridSizeX, h: game.gridSizeY, fog: !!(game.fogOfWarManager && game.fogOfWarManager.fogEnabled), compact: document.documentElement.classList.contains('compact-mode') },
                gameContainer: rect(gc), mapContainer: rect(mc), grid: rect(grid), first: rect(first), last: rect(last),
                cells: cells.length, gridCols: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
                gridBg: grid ? getComputedStyle(grid).backgroundImage.slice(0, 100) : null,
                probe: { x: Math.round(probeX), y: Math.round(probeY), insideGame: probeX < gr.right - 1, tag: probeEl ? (probeEl.id ? '#' + probeEl.id : String(probeEl.className || probeEl.tagName)) : null, inMap: !!(probeEl && probeEl.closest && probeEl.closest('#map-container')), inGrid: !!(probeEl && probeEl.closest && probeEl.closest('#map-container .grid')) }
            };
        })()`);

        console.log('\n公共 BUG 回归：小地图绿色幕布 + 扎小人长矛兵状态查询（真实 Edge）');
        console.log('='.repeat(72));

        /* ───────── A. kic0 小地图布局 ───────── */
        await check('K1 32×32 读档：map-container 跟随 1024×1024；.grid 背景不再超出格子（右侧无绿色幕布）', async () => {
            let save = null, src = '合成';
            if (fs.existsSync(KIC0_SNAPSHOT)) { try { save = loadJson(KIC0_SNAPSHOT).bug.snapshot.save; src = 'kic0 快照'; } catch (_) { save = null; } }
            if (!save) save = makeSave({ w: 32, h: 32 });
            await loadSave(save);
            const m = await layoutSnapshot();
            assert(m.map.w === 32 && m.map.h === 32, '地图尺寸不是 32×32：' + q(m.map));
            assert(Math.abs(m.mapContainer.w - 1024) <= 1.5 && Math.abs(m.mapContainer.h - 1024) <= 1.5, 'map-container 未跟随 32×32（期望 1024×1024）：' + q({ mc: m.mapContainer, src }));
            assert(m.cells === 1024 && m.gridCols === 32, '格子数/列数不对：' + q({ cells: m.cells, cols: m.gridCols }));
            assert(m.grid.w <= m.mapContainer.w + 1.5, '.grid 仍比地图容器宽（幕布来源）：' + q({ grid: m.grid, map: m.mapContainer }));
            assert(m.grid.right <= m.last.right + 4, '.grid 背景盒超出最后一列格子：' + q({ grid: m.grid, last: m.last }));
            assert(m.grid.bottom <= m.last.bottom + 6, '.grid 背景盒超出最后一行格子：' + q({ grid: m.grid, last: m.last }));
            await shot('kic0-32x32-after.png');
            return `来源=${src}；map-container=${m.mapContainer.w}×${m.mapContainer.h}，grid=${m.grid.w}×${m.grid.h}，cells=${m.cells}，最后格 right=${m.last.right}/bottom=${m.last.bottom}`;
        });

        await check('K2 32×32 紧凑模式：容器宽约 1058 > 地图 1024，地图右侧命中 game-container（绿色幕布消失）', async () => {
            let save = null, src = '合成';
            if (fs.existsSync(KIC0_SNAPSHOT)) { try { save = loadJson(KIC0_SNAPSHOT).bug.snapshot.save; src = 'kic0 快照'; } catch (_) { save = null; } }
            if (!save) save = makeSave({ w: 32, h: 32 });
            await loadSave(save, { compact: true });
            const m = await layoutSnapshot();
            assert(m.map.compact, '紧凑模式未生效（localStorage wp.compactMode=1）');
            assert(m.gameContainer.w > 1024 + 4, '紧凑模式 game-container 未宽于 32×32 地图，无法暴露右侧区域：' + q(m.gameContainer));
            assert(Math.abs(m.mapContainer.w - 1024) <= 1.5, '紧凑模式 map-container 仍非 1024：' + q(m.mapContainer));
            assert(m.last.right < m.gameContainer.right - 4, '32×32 地图应完整落在紧凑模式容器内：' + q({ last: m.last, gc: m.gameContainer }));
            assert(m.probe.insideGame, '右侧采样点不在 game-container 内：' + q(m.probe));
            assert(!m.probe.inMap && !m.probe.inGrid, '地图右侧仍被 #map-container/.grid 绿色背景覆盖：' + q(m.probe));
            await shot('kic0-32x32-compact-after.png');
            return `紧凑容器宽=${m.gameContainer.w}；map-container=${m.mapContainer.w}×${m.mapContainer.h}；地图右侧 8px 命中 ${m.probe.tag}`;
        });

        await check('K3 50×30 保持一致：map-container 1600×960、1500 格、50 列（无回归）', async () => {
            await loadSave(makeSave({ w: 50, h: 30 }), { compact: false });
            const m = await layoutSnapshot();
            assert(m.map.w === 50 && m.map.h === 30, '地图尺寸不是 50×30：' + q(m.map));
            assert(Math.abs(m.mapContainer.w - 1600) <= 1.5 && Math.abs(m.mapContainer.h - 960) <= 1.5, '50×30 map-container 不是 1600×960：' + q(m.mapContainer));
            assert(m.cells === 1500 && m.gridCols === 50, '50×30 格子数/列数不对：' + q({ cells: m.cells, cols: m.gridCols }));
            assert(Math.abs(m.grid.w - 1600) <= 1.5, '50×30 .grid 宽度不是 1600：' + q(m.grid));
            return `map-container=${m.mapContainer.w}×${m.mapContainer.h}，grid=${m.grid.w}，cells=${m.cells}`;
        });

        await check('K4 大地图 64×32：容器/网格随列×行扩展为 2048×1024（不被旧 50×30 截断）', async () => {
            await loadSave(makeSave({ w: 64, h: 32 }), { compact: false });
            const m = await layoutSnapshot();
            assert(Math.abs(m.mapContainer.w - 2048) <= 1.5 && Math.abs(m.mapContainer.h - 1024) <= 1.5, '64×32 map-container 不是 2048×1024：' + q(m.mapContainer));
            assert(m.cells === 2048 && m.gridCols === 64, '64×32 格子数/列数不对：' + q({ cells: m.cells, cols: m.gridCols }));
            assert(Math.abs(m.grid.w - 2048) <= 1.5, '64×32 .grid 宽度不是 2048：' + q(m.grid));
            return `map-container=${m.mapContainer.w}×${m.mapContainer.h}，grid=${m.grid.w}，cells=${m.cells}`;
        });

        await check('K5 随机地图路径（renderGrid）：50×30 改为 32×20 后容器立即同步 1024×640', async () => {
            await loadSave(makeSave({ w: 50, h: 30 }), { compact: false });
            await evalJS(`(() => { game.gridSizeX = 32; game.gridSizeY = 20; game.gameMode = 'deployment'; game.randomMapOptions = { width: 32, height: 20, seed: 20261222, preset: 'classic' }; game.renderGrid(); return true; })()`);
            await sleep(450);
            const m = await layoutSnapshot();
            assert(m.cells === 640 && m.gridCols === 32, 'renderGrid 后格子数不对：' + q({ cells: m.cells, cols: m.gridCols }));
            assert(Math.abs(m.mapContainer.w - 1024) <= 1.5 && Math.abs(m.mapContainer.h - 640) <= 1.5, 'renderGrid 后 map-container 不是 1024×640：' + q(m.mapContainer));
            assert(m.grid.w <= m.mapContainer.w + 1.5 && m.grid.right <= m.last.right + 4, 'renderGrid 后 .grid 仍超出实际格子：' + q({ grid: m.grid, last: m.last }));
            return `32×20：map-container=${m.mapContainer.w}×${m.mapContainer.h}，grid=${m.grid.w}×${m.grid.h}，cells=${m.cells}`;
        });

        /* ───────── B. 0vj1 扎小人 / 长矛兵状态查询 ───────── */
        const statusSave = makeSave({
            w: 32, h: 32, round: 7, ap1: 12, handP1: ['voodoo_doll'], cardPool: ['voodoo_doll', 'fire_attack'],
            pieces: [
                makePiece({ id: 'unit_spear_a', name: '长矛兵·甲', type: 'spearman', row: 20, col: 22, formationStatus: true, turnStartFormationStatus: true, armor: { value: 3, durability: 8 }, maxArmorDurability: 8 }),
                makePiece({ id: 'unit_spear_b', name: '长矛兵·乙', type: 'spearman', row: 21, col: 21, formationStatus: true, turnStartFormationStatus: true, armor: { value: 3, durability: 8 }, maxArmorDurability: 8 }),
                makePiece({ id: 'unit_axe', name: '战斧兵·样本', type: 'axe_warrior', row: 17, col: 23, attackPower: 12, health: 12, maxHealth: 12, armor: { value: 6, durability: 10 }, maxArmorDurability: 10, statuses: [['armor_break', { type: 'armor_break', value: 1 }], ['flexible_attack', { type: 'flexible_attack', value: true }], ['poisoned', { type: 'poisoned', value: 2 }]] }),
                makePiece({ id: 'unit_shield', name: '盾兵·样本', type: 'shield_bearer', row: 15, col: 24, attackPower: 0, health: 15, maxHealth: 16, armor: { value: 8, durability: 10 }, maxArmorDurability: 10, statuses: [['poisoned', { type: 'poisoned', value: 2 }]] })
            ]
        });

        await check('S1 选中长矛兵初始查询：单位信息显示长矛兵，状态面板为「无状态」', async () => {
            await loadSave(statusSave, { compact: false });
            await evalJS(`(() => { const p = game.grid[20][22]; game.selectionManager.selectPiece(20, 22, p.id); return true; })()`);
            await sleep(200);
            const st = await evalJS(`(() => ({ name: document.getElementById('unit-name').textContent, type: document.getElementById('unit-type').textContent, panel: document.getElementById('status-container').innerText, persistent: !!(game.displayManager.persistentDisplayPiece && game.displayManager.persistentDisplayPiece.piece === game.grid[20][22]) }))()`);
            assert(st.name === '长矛兵·甲' && st.type === '长矛兵', '长矛兵单位信息未显示：' + q(st));
            assert(/无状态/.test(st.panel) && st.persistent, '初始状态面板/常驻显示不对：' + q(st));
            return `单位信息=${st.name}/${st.type}；状态面板=无状态`;
        });

        await check('S2 扎小人命中已选中的长矛兵：不移动鼠标，状态面板即时显示「诅咒 / 点数: 2 / 描述」', async () => {
            const r = await evalJS(`(() => {
                const cm = game.cardManager;
                const idx = cm.playerCards[1].indexOf('voodoo_doll');
                const ap0 = game.playerManager.getActionPoints(1);
                cm.handleCardUse('voodoo_doll', idx);
                const using = cm.usingCard && cm.usingCard.id;
                const ok = cm.handleMapClick(20, 22);
                const a = game.grid[20][22], b = game.grid[21][21];
                const panel = document.getElementById('status-container');
                const item = panel.querySelector('.status-item.curse');
                return {
                    using, ok, ap0, ap: game.playerManager.getActionPoints(1), hand: cm.playerCards[1].slice(), usingAfter: cm.usingCard && cm.usingCard.id,
                    aStatuses: [...a.statuses.entries()].map(([k, v]) => [k, v.value]), bStatuses: [...b.statuses.entries()].map(([k, v]) => [k, v.value]),
                    panelText: panel.innerText, hasCurseItem: !!item,
                    curseName: item ? item.querySelector('.status-name').textContent : null,
                    curseEffect: item ? item.querySelector('.status-effect').textContent : null,
                    curseDuration: item ? item.querySelector('.status-duration').textContent : null,
                    shownName: document.getElementById('unit-name').textContent, shownType: document.getElementById('unit-type').textContent,
                    selected: (game.selectedPieces || []).length, persistent: !!(game.displayManager.persistentDisplayPiece && game.displayManager.persistentDisplayPiece.piece === a)
                };
            })()`);
            assert(r.using === 'voodoo_doll' && r.ok === true, '扎小人未进入目标态/未结算成功：' + q(r));
            assert(r.ap === r.ap0 - 6 && r.hand.indexOf('voodoo_doll') === -1, '扎小人未扣 6 AP 或未移出手牌：' + q({ ap0: r.ap0, ap: r.ap, hand: r.hand }));
            assert(q(r.aStatuses) === q([['curse', 2]]) && q(r.bStatuses) === q([['curse', 2]]), '3×3 内长矛兵未获得诅咒 2：' + q({ a: r.aStatuses, b: r.bStatuses }));
            assert(r.hasCurseItem && r.curseName === '诅咒', '面板未渲染诅咒状态项：' + q(r));
            assert(r.curseDuration === '点数: 2', '诅咒点数显示不对（应 点数: 2）：' + q(r.curseDuration));
            assert(/过渡状态/.test(r.curseEffect) && /随机变为某种负面状态/.test(r.curseEffect), '诅咒效果描述不完整：' + q(r.curseEffect));
            assert(r.shownName === '长矛兵·甲' && r.shownType === '长矛兵' && r.persistent, '显示单位被切换/清空：' + q({ name: r.shownName, type: r.shownType, persistent: r.persistent }));
            await shot('0vj1-voodoo-spearman-status.png');
            return `AP ${r.ap0}→${r.ap}；甲/乙均 curse=2；面板：「${r.curseName} / ${r.curseDuration} / ${r.curseEffect.slice(0, 12)}…」；全程未重新触发 mouseenter`;
        });

        await check('S3 F3 详情：可读输出诅咒名称/点数/描述（不再是 curse:[object Object]），且悬停未选中也可查询', async () => {
            const r = await evalJS(`(() => {
                const logs = [];
                const old = console.log;
                console.log = function(...a) { logs.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); };
                let direct = [], hover = [];
                try {
                    game.keyboardHandler.logUnitInfo(game.grid[20][22]);
                    direct = logs.slice();
                } finally { console.log = old; }
                // 清空选中后仅悬停长矛兵，再按 F3（showDetailedUnitInfo）
                game.selectionManager.clearSelection();
                const el = document.querySelector('.piece[data-pid], .piece');
                const target = [...document.querySelectorAll('.pieces-layer .piece')].find(e => e.dataset.pieceId === 'unit_spear_a');
                if (target) target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
                const logs2 = [];
                console.log = function(...a) { logs2.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')); };
                try { game.keyboardHandler.showDetailedUnitInfo(); hover = logs2.slice(); } finally { console.log = old; }
                return { direct, hover, hasEl: !!target, selected: (game.selectedPieces || []).length, displayed: game.displayManager._displayedPiece ? game.displayManager._displayedPiece.id : null };
            })()`);
            const directText = r.direct.join('\n'), hoverText = r.hover.join('\n');
            assert(/状态效果:/.test(directText) && /诅咒/.test(directText) && /点数: 2/.test(directText) && /过渡状态/.test(directText), 'logUnitInfo 未可读输出诅咒：' + directText.slice(-400));
            assert(!/\[object Object\]/.test(directText), 'F3 仍输出 [object Object]：' + directText.slice(-300));
            assert(r.hasEl && r.selected === 0 && r.displayed === 'unit_spear_a', '清除选中后悬停单位未被记录：' + q({ hasEl: r.hasEl, selected: r.selected, displayed: r.displayed }));
            assert(/长矛兵·甲/.test(hoverText) && /状态效果:/.test(hoverText) && /诅咒/.test(hoverText) && /点数: 2/.test(hoverText), '悬停未选中时 F3 未查询到长矛兵状态：' + hoverText.slice(-400));
            return 'F3 直接查询/悬停查询均输出「诅咒（点数: 2）：过渡状态…」，无 [object Object]';
        });

        await check('S4 其它兵种/状态显示不回归；状态增删对当前显示单位即时刷新', async () => {
            const r = await evalJS(`(() => {
                const elA = [...document.querySelectorAll('.pieces-layer .piece')].find(e => e.dataset.pieceId === 'unit_axe');
                elA.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
                const axe = document.getElementById('status-container').innerText;
                const elS = [...document.querySelectorAll('.pieces-layer .piece')].find(e => e.dataset.pieceId === 'unit_shield');
                elS.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
                const shield = document.getElementById('status-container').innerText;
                // 选中另一名长矛兵，直接增/删状态也要即时刷新（不依赖鼠标再次进入）
                const p = game.grid[21][21];
                game.selectionManager.selectPiece(21, 21, p.id);
                const before = document.getElementById('status-container').innerText;
                game.statusManager.removeStatus(p, 'curse');
                const afterRemove = document.getElementById('status-container').innerText;
                game.statusManager.addStatus(p, 'stunned', 2);
                const afterAdd = document.getElementById('status-container').innerText;
                return { axe, shield, before, afterRemove, afterAdd, name: document.getElementById('unit-name').textContent };
            })()`);
            assert(/碎甲/.test(r.axe) && /灵活攻击/.test(r.axe) && /中毒/.test(r.axe) && /点数: 1/.test(r.axe) && /点数: 2/.test(r.axe), '战斧兵既有状态显示回归：' + q(r.axe));
            assert(/中毒/.test(r.shield) && /点数: 2/.test(r.shield) && !/诅咒/.test(r.shield), '盾兵中毒显示回归或串状态：' + q(r.shield));
            assert(r.name === '长矛兵·乙' && /诅咒/.test(r.before), '选中长矛兵乙未显示其诅咒：' + q({ name: r.name, before: r.before }));
            assert(!/诅咒/.test(r.afterRemove) && /无状态/.test(r.afterRemove), 'removeStatus 后状态面板未即时刷新：' + q(r.afterRemove));
            assert(/眩晕/.test(r.afterAdd) && /点数: 2/.test(r.afterAdd), 'addStatus 后状态面板未即时刷新：' + q(r.afterAdd));
            return '战斧兵[碎甲+灵活攻击+中毒]、盾兵[中毒]显示正常；长矛兵乙删诅咒→无状态、加眩晕2→即时显示';
        });

        await check('S5 诅咒转化：transformCurse 返回转化类型并保持点数 2；整轮结束后七宗罪不当轮多减 1', async () => {
            const r = await evalJS(`(() => {
                const p = game.grid[21][21];
                const sm = game.statusManager, tm = game.turnManager, ST = StatusManager.STATUS_TYPES;
                sm.clearAllStatuses(p);
                sm.addStatus(p, ST.CURSE, 2);
                const origRandom = Math.random;
                let returned, st1, after1, after2, after3;
                try {
                    Math.random = () => 0.01; // 固定选到 ARROGANT（七宗罪之一）
                    returned = sm.transformCurse(p);
                    st1 = [...p.statuses.entries()].map(([k, v]) => [k, v.value]);
                    // 重新放回诅咒，走正式的整轮结算（processStunnedStatus）
                    sm.clearAllStatuses(p); sm.addStatus(p, ST.CURSE, 2);
                    tm.processStunnedStatus();
                    after1 = [...p.statuses.entries()].map(([k, v]) => [k, v.value]);
                    tm.processStunnedStatus();
                    after2 = [...p.statuses.entries()].map(([k, v]) => [k, v.value]);
                    tm.processStunnedStatus();
                    after3 = [...p.statuses.entries()].map(([k, v]) => [k, v.value]);
                } finally { Math.random = origRandom; sm.clearAllStatuses(p); }
                return { returned, st1, after1, after2, after3 };
            })()`);
            assert(r.returned === 'arrogant' && q(r.st1) === q([['arrogant', 2]]), 'transformCurse 应返回转化类型并保持点数 2：' + q(r));
            assert(q(r.after1) === q([['arrogant', 2]]), '诅咒转七宗罪后第一次整轮结束点数应保持 2（不得当轮再减）：' + q(r.after1));
            assert(q(r.after2) === q([['arrogant', 1]]), '第二次整轮结束应变为 1：' + q(r.after2));
            assert(q(r.after3) === q([]), '第三次整轮结束才应移除（实际 ' + q(r.after3) + '）');
            return `transformCurse→${r.returned}:2；整轮结算：${q(r.after1)} → ${q(r.after2)} → ${q(r.after3)}`;
        });

        await check('S6 快照兼容：若存在 0vj1 原始快照，加载后对长矛兵命中扎小人同样即时显示诅咒，且既有 poisoned 状态可读', async () => {
            if (!fs.existsSync(V0J1_SNAPSHOT)) return '未提供 0vj1 快照文件，跳过（S1–S5 已用合成存档覆盖）';
            const raw = loadJson(V0J1_SNAPSHOT).bug.snapshot.save;
            await loadSave(raw, { compact: false });
            const r = await evalJS(`(() => {
                const spans = game.unitRegistry.getAll().filter(p => p.type === 'spearman');
                const p = spans.find(x => x.row === 20 && x.col === 22) || spans[0];
                // 给P1手牌临时加入扎小人并命中该长矛兵（原快照第7回合P1手牌无扎小人）
                game.cardManager.playerCards[1].push('voodoo_doll');
                game.selectionManager.selectPiece(p.row, p.col, p.id);
                const idx = game.cardManager.playerCards[1].length - 1;
                game.cardManager.handleCardUse('voodoo_doll', idx);
                const ok = game.cardManager.handleMapClick(p.row, p.col);
                const panel = document.getElementById('status-container').innerText;
                const axe = game.unitRegistry.getAll().find(x => x.type === 'axe_warrior' && x.player === 1);
                let axePanel = '';
                if (axe) { const el = [...document.querySelectorAll('.pieces-layer .piece')].find(e => e.dataset.pieceId === axe.id); if (el) el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false })); axePanel = document.getElementById('status-container').innerText; }
                return { spans: spans.length, ok, st: [...p.statuses.entries()].map(([k, v]) => [k, v.value]), panel, axePanel };
            })()`);
            assert(r.spans >= 1 && r.ok === true, '快照中长矛兵/扎小人结算异常：' + q({ spans: r.spans, ok: r.ok }));
            assert(/诅咒/.test(r.panel) && /点数: 2/.test(r.panel), '快照长矛兵被扎后状态面板未即时显示诅咒：' + q(r.panel));
            assert(/碎甲/.test(r.axePanel) && /中毒/.test(r.axePanel) && !/\[object/.test(r.axePanel), '快照战斧兵既有状态显示异常：' + q(r.axePanel));
            await shot('0vj1-snapshot-voodoo-spearman-status.png');
            return `快照含 ${r.spans} 名长矛兵；命中后状态=${q(r.st)}，面板含「诅咒/点数: 2」；战斧兵状态仍正常`;
        });

        await check('E1 全程无未捕获页面异常', async () => {
            assert(pageErrors.length === 0, '页面异常：' + q(pageErrors.slice(0, 5)));
            return '0 page errors';
        });
    } catch (e) {
        console.error('测试运行失败：', e && e.stack || e);
        process.exitCode = 1;
    } finally {
        try { cdp && cdp.close(); } catch (_) {}
        try { edge && edge.kill(); } catch (_) {}
        try { server && server.kill(); } catch (_) {}
    }
    const failed = results.filter(x => !x.ok);
    console.log('\n' + '='.repeat(72));
    console.log(`结果：${results.length - failed.length}/${results.length} 通过` + (failed.length ? '，失败：' + failed.map(x => x.name).join('；') : ''));
    process.exit(failed.length || process.exitCode ? 1 : 0);
})();
