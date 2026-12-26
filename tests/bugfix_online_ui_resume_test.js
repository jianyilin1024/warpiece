#!/usr/bin/env node
/**
 * bugfix_online_ui_resume_test.js — 2026-12-23 公共 BUG 回归（真实 Edge）
 *  - mljx：军旗/箭塔在在线权威快照/重连/任意 reloadAllPieces 重绘后仍显示为结构美术，
 *          不会因 pieces-layer 被清空/回退扫网格而被 UnitRenderer 渲染成默认单位；
 *  - yxxw：在线续玩快照已带本人 loadout 时，不因首帧竞态弹出选卡；若误开会在快照应用后关闭，
 *          且不会发送 setLoadout（战斗阶段会被服务端 bad_phase 拒绝）。
 * 用法：node tests/bugfix_online_ui_resume_test.js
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
const results = [];
let failed = 0;
async function check(name, fn) { try { const d = await fn(); results.push({ name, ok: true, detail: d || '' }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); } catch (e) { failed++; results.push({ name, ok: false, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); } }
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-online-ui-'));
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null;
    const pageErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'ignore', 'ignore'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1440,900', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load'); await sleep(500); };

        console.log('\nBUG 回归：军旗/箭塔重绘 + 在线续玩误弹选卡（真实 Edge）\n' + '='.repeat(56));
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
        await sleep(500);

        await check('mljx-1 放置军旗+箭塔：结构 DOM/自绘美术加载正常（不显示默认单位）', async () => {
            const placed = await evalJS(`(() => {
                const g = game, fm = g.fortificationManager, bm = g.buildingManager;
                const pick = (kind, dir) => { for (let r = 1; r < g.gridSizeY - 4; r++) for (let c = 1; c < Math.floor(g.gridSizeX / 2) - 4; c++) { const ch = fm._validatePlacement(kind, 1, r, c, dir); if (ch.ok) return { r, c }; } return null; };
                const out = {};
                for (const [kind, dir] of [['banner', 'horizontal'], ['arrow_tower', 'right']]) { const p = pick(kind, dir); if (!p) { out[kind] = 'no_candidate'; continue; } if (kind === 'arrow_tower') bm.deploymentBuildingDirection = 'right'; const res = bm.placeDeploymentBuilding(kind, p.r, p.c, 1); out[kind] = { ok: res.ok, row: p.r, col: p.c }; }
                return out;
            })()`);
            await sleep(450);
            const dom = await evalJS(`({ forts: [...document.querySelectorAll('.fortification')].map(e => ({ cls: e.className, loaded: !!(e.querySelector('img') && e.querySelector('img').naturalWidth > 0) })), pieces: document.querySelectorAll('.piece').length })`);
            assert(placed.banner && placed.banner.ok && placed.arrow_tower && placed.arrow_tower.ok, '放置失败：' + q(placed));
            assert(dom.forts.length === 2 && dom.forts.every(f => f.loaded), '结构美术未加载：' + q(dom));
            assert(dom.pieces === 0, '不应有默认单位 DOM：' + q(dom));
            return q(dom.forts.map(f => f.cls));
        });

        await check('mljx-2 reloadAllPieces（在线快照/重连重绘）后军旗/箭塔仍为结构图，不变成默认单位', async () => {
            const after = await evalJS(`(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); game.reloadAllPieces(); await wait(400); const forts = [...document.querySelectorAll('.fortification')]; return { forts: forts.map(e => ({ cls: e.className, loaded: !!(e.querySelector('img') && e.querySelector('img').naturalWidth > 0) })), structPieces: [...document.querySelectorAll('.piece')].filter(e => /banner|arrow_tower/.test(e.dataset.pieceId || '')).length, pieces: document.querySelectorAll('.piece').length }; })()`);
            assert(after.forts.length === 2 && after.forts.every(f => f.loaded), 'reloadAllPieces 后结构缺失/未加载：' + q(after));
            assert(after.structPieces === 0, '结构占位被渲染成单位：' + q(after));
            return q({ forts: after.forts.length, structPieces: after.structPieces, pieces: after.pieces });
        });

        await check('banner-1 军旗机制：无军旗的玩家不能结束准备，放好后才能进入下一阶段', async () => {
            const res = await evalJS(`(async () => {
                const g = game, fm = g.fortificationManager, im = g.gameInitManager;
                const wait = ms => new Promise(r => setTimeout(r, ms));
                const before = { prep: g.isPreparationPhase, player: g.preparationPhasePlayer, has1: im.hasPreparedBanner(1), has2: im.hasPreparedBanner(2) };
                if (!before.has1 || before.has2) return { before, error: 'fixture: expected P1 banner only' };
                // P1 已有军旗 → 可结束自己的准备，轮到 P2（尚无军旗）
                const p1Skip = im.skipPreparationPhase();
                await wait(120);
                const mid = { prep: g.isPreparationPhase, player: g.preparationPhasePlayer, ret: p1Skip };
                if (!mid.prep || mid.player !== 2) return { before, mid, error: 'P1 with banner should advance to P2 prep' };
                // P2 未放军旗：结束准备必须被拒，仍停在准备阶段
                const p2Rejected = im.skipPreparationPhase();
                await wait(120);
                const blocked = { prep: g.isPreparationPhase, player: g.preparationPhasePlayer, ret: p2Rejected, msg: (document.getElementById('message') || {}).textContent || '' };
                // P2 放下军旗后可正常结束准备并开战
                let spot = null;
                for (let r = 2; r < g.gridSizeY - 3 && !spot; r++) for (let c = 26; c < g.gridSizeX - 3 && !spot; c++) {
                    if (!g.grid[r][c] && fm._validatePlacement('banner', 2, r, c, 'horizontal').ok) spot = { r, c };
                }
                if (!spot) return { before, mid, blocked, error: 'no P2 banner spot' };
                const placed = fm.placeDeploymentBuilding('banner', spot.r, spot.c, 2, 'horizontal');
                await wait(150);
                const p2Accepted = im.skipPreparationPhase();
                await wait(350);
                const after = { prep: g.isPreparationPhase, player: g.preparationPhasePlayer, ret: p2Accepted, placed: !!(placed && placed.ok), has2: im.hasPreparedBanner(2) };
                return { before, mid, blocked, after };
            })()`);
            assert(res && !res.error, q(res));
            assert(res.before.has1 === true && res.before.has2 === false, '前置军旗状态异常：' + q(res));
            assert(res.mid.ret === true && res.mid.prep === true && res.mid.player === 2, 'P1 有军旗应可把准备权交给 P2：' + q(res));
            assert(res.blocked.ret === false && res.blocked.prep === true && res.blocked.player === 2, 'P2 无军旗应被拒绝结束准备：' + q(res));
            assert(/军旗/.test(res.blocked.msg || ''), '应提示先放置军旗：' + q(res.blocked));
            assert(res.after.ret === true && res.after.prep === false && res.after.has2 === true, 'P2 放军旗后应可开战：' + q(res.after));
            return q({ blockedMsg: res.blocked.msg, after: res.after });
        });

        await check('yxxw-1 续玩快照带 loadout & 战斗阶段：maybeShowOnlineLoadoutSelection 不弹选卡', async () => {
            const skip = await evalJS(`(async () => { LoadoutSelection.close(); game._onlineLoadoutFlowShown = false; game._onlineLoadoutSent = false; game.isOnlineMode = true; game.onlinePlayerId = 1; game.gameMode = 'deployment'; game._authoritySnapshotApplied = true; game.isPreparationPhase = false; const r = await game.maybeShowOnlineLoadoutSelection(); return { ret: r, open: LoadoutSelection.isOpen(), shown: !!game._onlineLoadoutFlowShown }; })()`);
            assert(skip.ret === false && skip.open === false && skip.shown === true, '应跳过选卡：' + q(skip));
            return q(skip);
        });

        await check('yxxw-2 误弹选卡后带 loadout 快照到达：自动关闭且不提交 setLoadout', async () => {
            const beforeA = await evalJS(`(() => { game.isOnlineMode = true; game.onlinePlayerId = 1; game.gameMode = 'deployment'; game._onlineLoadoutSent = false; game._authoritySnapshotApplied = true; game.deploymentConfig = { loadouts: { 1: DeploymentLoadout.generateDefaultLoadout() } }; LoadoutSelection.open({ game, mode: 'online', playerId: 1 }); return { open: LoadoutSelection.isOpen(), sent: !!game._onlineLoadoutSent }; })()`);
            await sleep(200);
            const afterA = await evalJS(`(() => { game._dismissStaleOnlineLoadoutAfterSnapshot(); return { open: LoadoutSelection.isOpen(), sent: !!game._onlineLoadoutSent, shown: !!game._onlineLoadoutFlowShown, msg: (document.getElementById('message') || {}).textContent || '' }; })()`);
            assert(beforeA.open === true, '前置：选卡界面应已打开');
            assert(afterA.open === false && afterA.sent === false && afterA.shown === true, '快照后应关闭且不提交：' + q(afterA));
            return q(afterA);
        });

        await check('yxxw-3 首帧竞态：maybeShow 等待快照；快照后关闭误弹选卡，最终不发送 setLoadout', async () => {
            const race = await evalJS(`(async () => { const wait = ms => new Promise(r => setTimeout(r, ms)); LoadoutSelection.close(); game._onlineLoadoutFlowShown = false; game._onlineLoadoutSent = false; game._authoritySnapshotApplied = false; game.isPreparationPhase = true; game.isOnlineMode = true; game.onlinePlayerId = 1; game.gameMode = 'deployment'; game.deploymentConfig = { loadouts: { 1: DeploymentLoadout.generateDefaultLoadout() } }; const p = game.maybeShowOnlineLoadoutSelection(); await wait(150); game._authoritySnapshotApplied = true; game.isPreparationPhase = false; game._dismissStaleOnlineLoadoutAfterSnapshot(); await p; await wait(250); return { open: LoadoutSelection.isOpen(), sent: !!game._onlineLoadoutSent, shown: !!game._onlineLoadoutFlowShown }; })()`);
            assert(race.open === false && race.sent === false, '竞态最终应关闭且不提交：' + q(race));
            return q(race);
        });

        await check('UI 全程无未捕获页面异常', () => { assert(pageErrors.length === 0, pageErrors.slice(0, 4).join(' | ')); return '0 errors'; });

        fs.mkdirSync(path.join(ROOT, '.out', 'qa', 'bugs-turn91'), { recursive: true });
        fs.writeFileSync(path.join(ROOT, '.out', 'qa', 'bugs-turn91', 'bugfix-online-ui-resume-results.json'), JSON.stringify({ at: new Date().toISOString(), failed, results, pageErrors }, null, 2));
        console.log('\n结果：' + (results.length - failed) + ' 通过 / ' + failed + ' 失败；页面异常 ' + pageErrors.length);
    } catch (e) {
        failed++;
        console.error('\n测试脚本异常：' + (e && e.stack || e));
        try { fs.writeFileSync(path.join(ROOT, '.out', 'qa', 'bugs-turn91', 'bugfix-online-ui-resume-results.json'), JSON.stringify({ at: new Date().toISOString(), failed, results, pageErrors, error: String(e && e.stack || e) }, null, 2)); } catch (_) {}
    } finally {
        try { if (cdp) cdp.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { if (server) server.kill(); } catch (_) {}
        await sleep(400);
        process.exit(failed ? 1 : 0);
    }
})();
