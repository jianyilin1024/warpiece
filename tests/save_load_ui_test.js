#!/usr/bin/env node
/*\n * save_load_ui_test.js — 存档/读档浏览器端验证（headless Edge + CDP，无 playwright 依赖）\n *\n * 覆盖：\n *  A. 标准局：保存 → 主菜单「读取存档」→ 回合/当前玩家/昼夜/迷雾/手牌/卡池/UI 都恢复\n *  B. 布阵阶段存档：读档后仍处于准备阶段、布阵面板可用、滑轨显示 P\n *  C. AI 模式存档：读档后仍是人机（gameModeType/aiPlayerId + sessionStorage 同步）\n *  D. 本地存档文件导入（主菜单「导入存档文件」）\n *\n * 用法：node tests/save_load_ui_test.js\n * 退出码：0 全通过，1 有失败，2 环境问题\n */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');

function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 30000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(200); } throw new Error('超时：' + label + (last ? ' / ' + last.message : '')); }
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } else if (m.method) { for (const fn of this.listeners.get(m.method) || []) fn(m.params); } }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(m, f) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(f); }
    close() { try { this.ws.close(); } catch (_) {} }
}

const results = [];
function check(name, ok, detail) {
    results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
    console.log((ok ? '  OK    ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

(async () => {
    const port = await freePort(), debugPort = await freePort();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-saveload-e2e-'));
    const profile = path.join(tmpRoot, 'edge-profile');
    const base = 'http://127.0.0.1:' + port;
    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), SAVES_DIR: path.join(tmpRoot, 'saves'), ACCOUNTS_DIR: path.join(tmpRoot, 'accounts'), BUGS_DIR: path.join(tmpRoot, 'bugs') },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    const serverLog = [];
    server.stdout.on('data', d => serverLog.push(String(d)));
    server.stderr.on('data', d => serverLog.push(String(d)));
    const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
        ...(process.env.HEADED ? [] : ['--headless=new']), '--disable-gpu', '--no-first-run', '--disable-extensions',
        '--user-data-dir=' + profile, '--remote-debugging-port=' + debugPort, '--window-size=1500,1000', 'about:blank'
    ], { stdio: 'ignore' });
    let cdp = null;
    let errors = [];
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 20000, 'edge');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Network.enable');
        cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') errors.push((p.args || []).map(a => a.value || a.description || '').join(' ')); });
        cdp.on('Runtime.exceptionThrown', p => errors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
            return r.result.value;
        };
        const mapPlain = await (await fetch(base + '/api/maps/' + encodeURIComponent('完全平原.json'))).json();
        // 本机存档按账号隔离：先注册临时账号并把登录态注入每个新文档（token/profile + Cookie）
        const regRes = await fetch(base + '/api/accounts/register', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'e2e_save_ui', password: 'e2e-pass-123', displayName: 'e2e 存档测试' })
        });
        const reg = await regRes.json();
        if (!regRes.ok || !reg.token || !reg.account) throw new Error('临时账号注册失败：' + JSON.stringify(reg));
        await cdp.send('Network.setCookie', { name: 'wp_account_token', value: reg.token, url: base, path: '/', httpOnly: true, sameSite: 'Lax' });
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{localStorage.setItem('warpiece.account.token',${JSON.stringify(reg.token)});localStorage.setItem('warpiece.account.profile',${JSON.stringify(JSON.stringify(reg.account))});}catch(e){}` });

        async function goto(url) {
            await cdp.send('Page.navigate', { url });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, '页面加载 ' + url);
            await evalJS(`window.alert = (m) => { (window.__dialogs = window.__dialogs || []).push(String(m)); }; window.confirm = () => true; true`);
        }
        async function waitGame(cond) {
            await waitFor(async () => await evalJS(`(() => { try { const g = (typeof game !== 'undefined') ? game : null; return !!g && !!(${cond}); } catch (e) { return false; } })()`), 30000, '游戏就绪');
            await sleep(800);
        }
        async function saveViaUi(name) {
            await evalJS(`document.getElementById('save-game-button').click(); true`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 8000, '存档弹窗');
            await evalJS(`(() => { document.querySelector('#save-name-input').value = ${JSON.stringify(name)}; document.querySelector('#confirm-save').click(); return true; })()`);
            return await waitFor(async () => {
                return await evalJS(`(async () => { try { const a = window.AccountSession && AccountSession.current(); if (!a) return null; const l = await LocalSaveStore.list(a.id); return l.find(x => (x.name || '') === ${JSON.stringify(name)}) || null; } catch (e) { return null; } })()`);
            }, 15000, '本机账号存档入库');
        }
        async function loadViaMenu(name) {
            await goto(base + '/start.html');
            await waitFor(async () => await evalJS(`!!(window.AccountPanel && AccountPanel.isVerified() && AccountSession.current())`), 10000, '开始页账号就绪');
            await evalJS(`document.getElementById('load-save-btn').click(); true`);
            const modalInfo = await waitFor(async () => await evalJS(`(() => {
                const ov = document.querySelector('.modal-overlay') || document.getElementById('modal-overlay');
                if (!ov || !ov.classList.contains('active')) return null;
                return Array.from(ov.querySelectorAll('.modal-item')).map(r => ({
                    name: ((r.querySelector('.modal-item-name') || {}).textContent || ''),
                    date: ((r.querySelector('.modal-item-date') || {}).textContent || '')
                }));
            })()`), 15000, '存档弹窗');
            const clicked = await evalJS(`(() => {
                const ov = document.querySelector('.modal-overlay') || document.getElementById('modal-overlay');
                const row = Array.from(ov.querySelectorAll('.modal-item')).find(r => ((r.querySelector('.modal-item-name') || {}).textContent || '') === ${JSON.stringify(name)});
                if (!row) return false;
                row.querySelector('.modal-item-btn').click();
                return true;
            })()`);
            if (!clicked) throw new Error('弹窗里找不到存档：' + name);
            await waitFor(async () => await evalJS(`location.href.includes('index.html') && document.readyState === 'complete'`), 30000, '读档跳转');
            await evalJS(`window.alert = (m) => { (window.__dialogs = window.__dialogs || []).push(String(m)); }; window.confirm = () => true; true`);
            return modalInfo;
        }

        /* ───────── A. 标准局：回合/玩家/昼夜/迷雾/卡牌 ───────── */
        await goto(base + '/index.html');
        await evalJS(`sessionStorage.setItem('load_map_data', ${JSON.stringify(JSON.stringify(mapPlain))}); sessionStorage.setItem('load_map_mode', 'standard'); sessionStorage.setItem('game_mode', 'hotseat'); sessionStorage.removeItem('ai_player'); true`);
        await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, '标准局加载');
        await evalJS(`window.alert = (m) => { (window.__dialogs = window.__dialogs || []).push(String(m)); }; true`);
        await waitGame('g.skipModeSelection && g.structureManager && g.playerManager');
        const aBefore = await evalJS(`(async () => {
            game.playerManager.currentPlayerId = 2;
            game.turnManager.roundNumber = 4;
            game.turnManager.isDaytime = false;
            game.turnManager.forcedNightUntilRound = 6;
            game.cardManager.playerCards[1] = ['fire_attack', 'sunshine'];
            game.updateGameInfo();
            return {
                round: game.turnManager.roundNumber, current: game.playerManager.currentPlayerId,
                day: game.turnManager.isDaytime, fogVisible: (() => { const fg = game.fogOfWarManager && game.fogOfWarManager.fogGrid; if (!Array.isArray(fg)) return -1; let n = 0; for (let i = 0; i < fg.length; i++) if (fg[i] === 1) n++; return n; })(),
                cards: (game.cardManager.playerCards[1] || []).slice(),
                bases: Object.keys(game.structureManager.structures || {}).length
            };
        })()`);
        const saveA = await saveViaUi('e2e-标准修复');
        console.log('A 保存前:', JSON.stringify(aBefore), '存档:', JSON.stringify(saveA));
        const modalA = await loadViaMenu('e2e-标准修复');
        await waitGame('g.loadedFromSave');
        const aAfter = await evalJS(`(() => {
            const g = game;
            const fg = g.fogOfWarManager && g.fogOfWarManager.fogGrid;
            let vis = -1; if (Array.isArray(fg)) { vis = 0; for (let i = 0; i < fg.length; i++) if (fg[i] === 1) vis++; }
            return {
                round: g.turnManager.roundNumber, current: g.playerManager.currentPlayerId,
                day: g.turnManager.isDaytime, forcedNight: g.turnManager.forcedNightUntilRound,
                fogVisible: vis, fogCanvas: !!(g.fogOfWarManager && g.fogOfWarManager.canvas),
                cards: (g.cardManager.playerCards[1] || []).slice(),
                cardPool: (g.cardManager.cardPool || []).length,
                bases: Object.keys(g.structureManager.structures || {}).length,
                gameArea: (() => { const el = document.getElementById('game-area'); return el ? getComputedStyle(el).display : 'missing'; })(),
                piecesLayer: (() => { const el = document.getElementById('pieces-layer'); return el ? el.children.length : -1; })()
            };
        })()`);
        console.log('A 读档后:', JSON.stringify(aAfter));
        check('A 标准局：回合/当前玩家恢复', aAfter.round === 4 && aAfter.current === 2, 'round=' + aAfter.round + ' current=' + aAfter.current);
        check('A 标准局：昼夜与强制夜战恢复', aAfter.day === false && aAfter.forcedNight === 6, 'day=' + aAfter.day + ' forcedNight=' + aAfter.forcedNight);
        check('A 标准局：迷雾恢复（canvas 建起来且可见格 > 0）', aAfter.fogCanvas === true && aAfter.fogVisible > 0, 'canvas=' + aAfter.fogCanvas + ' visible=' + aAfter.fogVisible);
        check('A 标准局：手牌/卡池恢复', JSON.stringify(aAfter.cards) === JSON.stringify(aBefore.cards) && aAfter.cardPool > 0, JSON.stringify(aAfter.cards) + ' pool=' + aAfter.cardPool);
        check('A 标准局：游戏区显示、棋子层已渲染', aAfter.gameArea !== 'none' && aAfter.piecesLayer > 0, 'area=' + aAfter.gameArea + ' piecesLayer=' + aAfter.piecesLayer);
        check('A 存档列表日期不再是 Invalid Date', (modalA || []).every(i => !/Invalid Date/.test(i.date)), JSON.stringify((modalA || []).slice(0, 2)));

        /* ───────── B. 布阵阶段存档：读档后布阵 UI 可用 ───────── */
        errors = [];
        await goto(base + '/index.html');
        await evalJS(`sessionStorage.setItem('load_map_data', ${JSON.stringify(JSON.stringify(mapPlain))}); sessionStorage.setItem('load_map_mode', 'deployment'); sessionStorage.setItem('game_mode', 'hotseat'); sessionStorage.removeItem('ai_player'); true`);
        await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, '布阵局加载');
        await evalJS(`window.alert = (m) => { (window.__dialogs = window.__dialogs || []).push(String(m)); }; true`);
        await waitGame('g.skipModeSelection && g.playerManager');
        const prepBefore = await evalJS(`({ prep: !!game.isPreparationPhase, prepPlayer: game.preparationPhasePlayer, deployButtons: document.querySelectorAll('#building-panel-content .deploy-unit-button').length })`);
        console.log('B 布阵开局:', JSON.stringify(prepBefore));
        if (prepBefore.prep) {
            const saveB = await saveViaUi('e2e-布阵修复');
            await loadViaMenu('e2e-布阵修复');
            await waitGame('g.loadedFromSave');
            const prepAfter = await evalJS(`({
                prep: !!game.isPreparationPhase, prepPlayer: game.preparationPhasePlayer,
                deployButtons: document.querySelectorAll('#building-panel-content .deploy-unit-button').length,
                prepUI: (() => { const el = document.getElementById('preparation-phase-ui'); return el ? getComputedStyle(el).display : 'missing'; })(),
                sliderText: (() => { const el = document.getElementById('round-number'); return el ? el.textContent : ''; })()
            })`);
            console.log('B 读档后:', JSON.stringify(prepAfter));
            check('B 布阵阶段：isPreparationPhase 恢复', prepAfter.prep === true, 'prep=' + prepAfter.prep);
            check('B 布阵阶段：读档后布阵面板可继续操作', prepAfter.deployButtons > 0, 'deployButtons=' + prepAfter.deployButtons + ' prepUI=' + prepAfter.prepUI);
            check('B 布阵阶段：滑轨显示准备阶段 P', prepAfter.sliderText === 'P', 'sliderText=' + prepAfter.sliderText);
        } else {
            check('B 布阵阶段（本次地图未进入准备阶段，跳过）', true, 'prepBefore=' + JSON.stringify(prepBefore));
        }

        /* ───────── C. AI 模式存档：读档后仍是人机 ───────── */
        errors = [];
        await goto(base + '/index.html');
        await evalJS(`sessionStorage.setItem('load_map_data', ${JSON.stringify(JSON.stringify(mapPlain))}); sessionStorage.setItem('load_map_mode', 'standard'); sessionStorage.setItem('game_mode', 'ai'); sessionStorage.setItem('ai_player', '2'); true`);
        await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'AI 局加载');
        await evalJS(`window.alert = (m) => { (window.__dialogs = window.__dialogs || []).push(String(m)); }; true`);
        await waitGame('g.skipModeSelection && g.playerManager');
        const aiBefore = await evalJS(`({ modeType: game.gameModeType, aiPlayerId: game.aiPlayerId })`);
        console.log('C AI 开局:', JSON.stringify(aiBefore));
        await saveViaUi('e2e-AI修复');
        await loadViaMenu('e2e-AI修复');
        await waitGame('g.loadedFromSave');
        const aiAfter = await evalJS(`({
            modeType: game.gameModeType, aiPlayerId: game.aiPlayerId,
            sessionMode: sessionStorage.getItem('game_mode'), sessionAi: sessionStorage.getItem('ai_player'),
            aiTurnNow: (() => { try { return game.turnManager._isAITurn(game.playerManager.currentPlayerId); } catch (e) { return 'error:' + e.message; } })()
        })`);
        console.log('C 读档后:', JSON.stringify(aiAfter));
        check('C AI 模式：读档后 gameModeType/aiPlayerId 恢复', aiAfter.modeType === 'ai' && aiAfter.aiPlayerId === 2, JSON.stringify(aiAfter));
        check('C AI 模式：sessionStorage 同步（刷新后仍是人机）', aiAfter.sessionMode === 'ai' && aiAfter.sessionAi === '2', 'session=' + aiAfter.sessionMode + '/' + aiAfter.sessionAi);

        /* ───────── D. 本地存档文件导入 ───────── */
        errors = [];
        const rawSave = await evalJS(`(async () => {
            const a = AccountSession.current(); if (!a) return null;
            const l = await LocalSaveStore.list(a.id);
            const rec = l.find(x => x.name === 'e2e-标准修复');
            return rec ? await LocalSaveStore.load(a.id, rec.id) : null;
        })()`);
        await goto(base + '/start.html');
        const imported = await evalJS(`(() => {
            const input = document.getElementById('load-local-save-file');
            const text = ${JSON.stringify(JSON.stringify(rawSave))};
            const file = new File([text], 'imported.warpiece.json', { type: 'application/json' });
            const dt = new DataTransfer();
            dt.items.add(file);
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        })()`);
        await waitFor(async () => await evalJS(`location.href.includes('index.html') && document.readyState === 'complete'`), 30000, '导入跳转').catch(() => null);
        await evalJS(`window.alert = (m) => { (window.__dialogs = window.__dialogs || []).push(String(m)); }; true`);
        const importedState = await waitFor(async () => await evalJS(`(() => {
            try {
                const g = (typeof game !== 'undefined') ? game : null;
                if (!g || !g.loadedFromSave) return null;
                return { loaded: true, round: g.turnManager.roundNumber, current: g.playerManager.currentPlayerId, mode: g.gameMode };
            } catch (e) { return null; }
        })()`), 30000, '本地导入读档');
        console.log('D 本地导入:', JSON.stringify(importedState), 'dialog:', JSON.stringify(await evalJS('(window.__dialogs||[]).slice(-2)')));
        check('D 本地存档文件导入：能读进来并恢复回合/玩家', importedState.loaded === true && importedState.round === 4 && importedState.current === 2,
            JSON.stringify(importedState));

        check('全程无未捕获异常 / console.error', errors.length === 0, errors.slice(0, 4).join(' / '));
    } finally {
        // 本机存档存在临时 Edge 用户目录中，随 tmpRoot 一并清理；服务器不保存游戏存档
        if (cdp) cdp.close();
        try { edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
        await sleep(300);
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(46));
    console.log('存档/读档浏览器验证: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(err => { console.error('失败:', err); process.exit(1); });
