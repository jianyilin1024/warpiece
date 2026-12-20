#!/usr/bin/env node
/**
 * 界面主题对比截图（可见 Edge，非 headless）。
 *
 * 用法：
 *   node tools/ui_preview/capture_ui.js                 # 全部主题 × 全部界面
 *   node tools/ui_preview/capture_ui.js parchment retro # 只截指定主题
 *   node tools/ui_preview/capture_ui.js --screens start-main,game-battle
 * 输出：.out/ui-preview/<screen>__<theme>.png
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, '.out', 'ui-preview');
fs.mkdirSync(OUT, { recursive: true });

const THEMES = ['current', 'parchment', 'obsidian', 'retro', 'glass'];

const SCREENS = [
    { id: 'start-main', label: '开始菜单', group: 'start' },
    { id: 'start-mode', label: '游戏方式', group: 'start' },
    { id: 'start-lobby', label: '在线大厅', group: 'start' },
    { id: 'start-modal', label: '存档选择', group: 'start' },
    { id: 'start-account', label: '账号面板', group: 'start' },
    { id: 'game-loading', label: '加载界面', group: 'game' },
    { id: 'game-mode', label: '模式选择', group: 'game' },
    { id: 'game-deploy', label: '排兵布阵', group: 'game' },
    { id: 'game-deploy-compact', label: '排兵布阵 · 紧凑', group: 'game' },
    { id: 'game-battle', label: '战斗界面', group: 'game' },
    { id: 'game-battle-compact', label: '战斗界面 · 紧凑', group: 'game' },
    { id: 'game-controls', label: '操作说明', group: 'game' },
    { id: 'bugs', label: '公共 BUG 板', group: 'bugs' },
    { id: 'editor-map', label: '地图绘制', group: 'editor', path: '/map_editor/index.html' },
    { id: 'editor-campaign', label: '关卡编辑器', group: 'editor', path: '/campaign_editor/index.html' },
    { id: 'editor-formation', label: '阵型标注', group: 'editor', path: '/formation_editor/index.html' },
    { id: 'editor-map-standalone', label: '地图独立编辑器', group: 'editor', path: '/map_editor/standalone_editor.html' },
    { id: 'editor-standalone', label: '独立编辑器', group: 'editor', path: '/standalone_editor.html' }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
function findEdge() {
    return [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ].find(p => p && fs.existsSync(p));
}
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.on('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}
async function waitFor(fn, timeout = 30000, label = '条件') {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        try { const v = await fn(); if (v) return v; } catch (_) {}
        await sleep(200);
    }
    throw new Error('超时：' + label);
}
class CDP {
    constructor(ws) {
        this.ws = ws; this.id = 0; this.pending = new Map();
        ws.on('message', raw => {
            const m = JSON.parse(String(raw));
            if (m.id && this.pending.has(m.id)) {
                const p = this.pending.get(m.id); this.pending.delete(m.id);
                m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
            } else if (m.method && this.onEvent) {
                this.onEvent(m);
            }
        });
    }
    static async connect(url) {
        const ws = new WebSocket(url, { perMessageDeflate: false });
        await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
        return new CDP(ws);
    }
    send(method, params = {}) {
        const id = ++this.id;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
}

(async () => {
    const args = process.argv.slice(2);
    let onlyScreens = null, onlyThemes = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--screens') onlyScreens = args[++i].split(',');
        else if (args[i] === '--themes') onlyThemes = args[++i].split(',');
    }
    const themes = onlyThemes || THEMES;
    const screens = onlyScreens ? SCREENS.filter(s => onlyScreens.includes(s.id)) : SCREENS;
    const need = new Set(screens.map(s => s.group));

    const edgePath = findEdge();
    if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort();
    const debugPort = await freePort();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-ui-preview-'));
    const base = 'http://127.0.0.1:' + port;
    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            PORT: String(port),
            ACCOUNTS_DIR: path.join(tmp, 'accounts'),
            BUGS_DIR: path.join(tmp, 'bugs'),
            SAVES_DIR: path.join(tmp, 'saves'),
            MAPS_DIR: path.join(tmp, 'maps')
        }),
        stdio: ['ignore', 'ignore', 'ignore']
    });
    let edge = null, cdp = null;
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 25000, 'server');
        edge = spawn(edgePath, [
            '--disable-gpu', '--no-first-run', '--disable-extensions',
            '--user-data-dir=' + path.join(tmp, 'edge-profile'),
            '--remote-debugging-port=' + debugPort,
            '--window-size=1600,1000', 'about:blank'
        ], { stdio: 'ignore' });
        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 25000, 'Edge');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        cdp.onEvent = (m) => {
            // 自动关闭 alert/confirm，避免页面脚本阻塞（例如未登录点击在线对战）
            if (m.method === 'Page.javascriptDialogOpening') {
                cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
            }
        };
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        // 每个新文档都禁用过渡/动画：窗口被遮挡时浏览器不推进 transition/animation，
        // 会截到“面板还在淡入”的中间态（AI 背景透出来、UI 半透明）。
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
                const add = () => {
                    if (document.getElementById('ui-capture-freeze')) return;
                    const s = document.createElement('style');
                    s.id = 'ui-capture-freeze';
                    s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
                    (document.head || document.documentElement).appendChild(s);
                };
                if (document.head) add();
                document.addEventListener('DOMContentLoaded', add);
                window.addEventListener('load', add);
            })();`
        });
        // 截图使用开发者账号：开始菜单显示完整入口（含关卡编辑器/阵型标注器），并能进入开发者页面
        const devReg = await (await fetch(base + '/api/accounts/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'shot_dev_' + Date.now().toString(36), password: 'shot-dev-123', displayName: '截图开发者' })
        })).json();
        if (!devReg || !devReg.token || !devReg.account || !devReg.account.isDeveloper) {
            throw new Error('截图用开发者账号注册失败：' + JSON.stringify(devReg));
        }
        await cdp.send('Network.enable').catch(() => {});
        await cdp.send('Network.setCookie', {
            name: 'wp_account_token', value: devReg.token, url: base, path: '/', httpOnly: true, sameSite: 'Lax'
        });
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `try {
                localStorage.setItem('warpiece.account.token', ${JSON.stringify(devReg.token)});
                localStorage.setItem('warpiece.account.profile', ${JSON.stringify(JSON.stringify(devReg.account))});
            } catch (e) {}`
        });
        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || '页面异常');
            return r.result.value;
        };
        const goto = async (url) => {
            await cdp.send('Page.navigate', { url });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 30000, url);
            await sleep(700);
            // 截图期间关掉过渡/动画：窗口被遮挡时 transition 会卡在起始值
            await evalJS(`(() => {
                if (document.getElementById('ui-capture-freeze')) return true;
                const s = document.createElement('style');
                s.id = 'ui-capture-freeze';
                s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
                document.head.appendChild(s);
                return true;
            })()`);
        };
        const clickText = async (text) => {
            const ok = await evalJS(`(() => {
                const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes(${JSON.stringify(text)}));
                if (!b) return false; b.click(); return true;
            })()`);
            if (!ok) throw new Error('找不到按钮：' + text);
            await sleep(500);
        };
        const shot = async (screenId, themeId) => {
            await evalJS(`(() => { for (const id of ['ui-theme-switcher','ui-settings-toggle','ui-settings-panel']) { const s = document.getElementById(id); if (s) s.style.display = 'none'; } return true; })()`);
            await sleep(700);
            const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
            const file = path.join(OUT, screenId + '__' + themeId + '.png');
            fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
            console.log('saved ' + path.basename(file));
        };
        const setTheme = async (id) => {
            await evalJS(`window.UITheme.set(${JSON.stringify(id)}); true`);
            await sleep(900);
            // 等主题背景图解码完成，避免截到“有样式但图还没画出来”的画面
            await evalJS(`new Promise(res => {
                const bg = getComputedStyle(document.body).backgroundImage;
                const m = bg.match(/url\\(["']?([^"')]+)["']?\\)/);
                if (!m) return res(true);
                const im = new Image();
                im.onload = () => res(true);
                im.onerror = () => res(false);
                im.src = m[1];
            })`);
            await sleep(400);
        };

        // ── start.html 界面 ──────────────────────────────
        const runStart = async (theme) => {
            await goto(base + '/start.html');
            await setTheme(theme);
            for (const s of screens.filter(x => x.group === 'start')) {
                if (s.id === 'start-main') {
                    await evalJS(`(() => { showScreen('main'); document.getElementById('modal-overlay').classList.remove('active'); const m = document.getElementById('ap-modal'); if (m) m.hidden = true; return true; })()`);
                } else if (s.id === 'start-mode') {
                    await clickText('热座对战');
                } else if (s.id === 'start-lobby') {
                    // 未登录时点击「在线对战」会弹登录提示并阻塞；这里直接切到大厅界面截图
                    await evalJS(`(() => { showScreen('lobby'); return true; })()`);
                } else if (s.id === 'start-modal') {
                    await evalJS(`(() => {
                        showScreen('gameMode');
                        showModal('选择存档（@截图开发者 · 本机）', [
                            { name: '经典山地1', roundNumber: 7, gameMode: 'deployment', gameModeType: 'hotseat', lastModified: Date.now() - 3600000 },
                            { name: '标准对局', roundNumber: 3, gameMode: 'standard', gameModeType: 'ai', lastModified: Date.now() - 86400000 },
                            { name: '完全平原', roundNumber: 12, gameMode: 'standard', gameModeType: 'hotseat', lastModified: Date.now() - 3 * 86400000 }
                        ], () => {}, '本机还没有该账号的存档', {
                            selectText: '读取',
                            onExport: () => {},
                            onDelete: () => {}
                        });
                        return true;
                    })()`);
                } else if (s.id === 'start-account') {
                    await evalJS(`(() => { document.getElementById('modal-overlay').classList.remove('active'); window.AccountPanel.open(); return true; })()`);
                    await waitFor(async () => await evalJS(`!!document.querySelector('#ap-dev-list .ap-dev-row')`), 6000, '开发者账号列表').catch(() => {});
                }
                await sleep(500);
                await shot(s.id, theme);
                // 复位
                await evalJS(`(() => {
                    const m = document.getElementById('ap-modal'); if (m) m.hidden = true;
                    document.getElementById('modal-overlay').classList.remove('active');
                    return true;
                })()`);
            }
        };

        // ── index.html 界面 ──────────────────────────────
        const runGame = async (theme) => {
            await goto(base + '/start.html');
            await setTheme(theme);
            await evalJS(`(() => { document.getElementById('hotseat-btn').click(); return true; })()`);
            await sleep(600);
            await evalJS(`(() => { const b = document.getElementById('new-game-btn'); if (b) b.click(); return true; })()`);
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 30000, 'index');
            await waitFor(async () => await evalJS(`typeof game !== 'undefined'`), 30000, 'game');
            await sleep(900);
            // 模式选择有时在首帧渲染后才绑定事件；点不到就重试一次
            await evalJS(`(() => { const b = document.getElementById('deployment-mode-btn'); if (b) b.click(); return true; })()`);
            try {
                await waitFor(async () => await evalJS(`game.gameMode === 'deployment' && game.isPreparationPhase`), 12000, 'deployment');
            } catch (_) {
                await evalJS(`(() => { const b = document.getElementById('deployment-mode-btn'); if (b) b.click(); return true; })()`);
                await waitFor(async () => await evalJS(`game.gameMode === 'deployment' && game.isPreparationPhase`), 30000, 'deployment');
            }
            await sleep(700);
            await evalJS(`(() => {
                const g = game, bm = g.buildingManager;
                const put = (r, c, type, p) => bm.placeDeploymentUnit(r, c, type, p);
                put(10, 8, 'ballista', 1);
                put(14, 10, 'elephant_warrior', 1);
                put(12, 14, 'sword_warrior', 1);
                put(16, 14, 'spearman', 1);
                put(8, 14, 'archer', 1);
                put(18, 10, 'axe_warrior', 1);
                put(12, 36, 'knight', 2);
                put(16, 34, 'elephant_warrior', 2);
                put(10, 32, 'crossbowman', 2);
                put(20, 36, 'shield_bearer', 2);
                put(14, 30, 'sword_warrior', 2);
                if (g.fogOfWarManager) { g.fogOfWarManager.fogEnabled = false; g.fogOfWarManager.updateFog(); }
                const m = document.getElementById('message'); if (m) m.style.display = 'none';
                return true;
            })()`);
            await sleep(900);

            const list = screens.filter(x => x.group === 'game');
            for (const s of list) {
                if (s.id === 'game-deploy') {
                    await evalJS(`(() => {
                        if (window.CompactMode) window.CompactMode.set(false, { silent: true });
                        document.getElementById('loading-screen').style.display = 'none';
                        document.getElementById('mode-selection-screen').style.display = 'none';
                        document.getElementById('game-area').style.display = '';
                        document.getElementById('controls-overlay').classList.remove('active');
                        const b = game.playerManager.players[1].units.find(u => u.type === 'ballista');
                        if (b) { game.selectionManager.selectPiece(b.row, b.col, b.id); if (game.displayManager && game.displayManager.showUnitInfo) game.displayManager.showUnitInfo(b); }
                        return true;
                    })()`);
                } else if (s.id === 'game-deploy-compact') {
                    await evalJS(`(() => { if (window.CompactMode) window.CompactMode.set(true, { silent: true }); return true; })()`);
                    await sleep(350);
                } else if (s.id === 'game-battle') {
                    await evalJS(`(() => {
                        if (window.CompactMode) window.CompactMode.set(false, { silent: true });
                        document.getElementById('slider-ball').click();
                        document.getElementById('slider-ball').click();
                        return true;
                    })()`);
                    await waitFor(async () => await evalJS(`!game.isPreparationPhase && game.playerManager.currentPlayerId === 1`), 30000, 'battle');
                    await sleep(700);
                    await evalJS(`(() => {
                        const g = game;
                        const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                        if (b) { g.selectionManager.selectPiece(b.row, b.col, b.id); if (g.displayManager && g.displayManager.showUnitInfo) g.displayManager.showUnitInfo(b); }
                        // 造两个状态，让右侧状态面板有内容
                        const sp = g.playerManager.players[1].units.find(u => u.type === 'sword_warrior' && !u.isDead);
                        if (sp && g.statusManager && g.statusManager.addStatus) {
                            try { g.statusManager.addStatus(sp, 'stunned', 2); } catch (_) {}
                        }
                        if (g.displayManager && g.displayManager.updateStatusDisplay) g.displayManager.updateStatusDisplay();
                        const m = document.getElementById('message'); if (m) m.style.display = 'none';
                        return true;
                    })()`);
                } else if (s.id === 'game-battle-compact') {
                    await evalJS(`(() => { if (window.CompactMode) window.CompactMode.set(true, { silent: true }); return true; })()`);
                    await sleep(350);
                } else if (s.id === 'game-controls') {
                    await evalJS(`(() => { if (window.CompactMode) window.CompactMode.set(false, { silent: true }); document.getElementById('controls-overlay').classList.add('active'); return true; })()`);
                } else if (s.id === 'game-mode') {
                    await evalJS(`(() => {
                        document.getElementById('controls-overlay').classList.remove('active');
                        document.getElementById('loading-screen').style.display = 'none';
                        document.getElementById('game-area').style.display = 'none';
                        document.getElementById('mode-selection-screen').style.display = 'flex';
                        return true;
                    })()`);
                } else if (s.id === 'game-loading') {
                    await evalJS(`(() => {
                        document.getElementById('mode-selection-screen').style.display = 'none';
                        document.getElementById('game-area').style.display = 'none';
                        const ls = document.getElementById('loading-screen');
                        ls.classList.remove('fade-out');
                        ls.style.display = 'flex';
                        ls.style.opacity = '1';
                        document.getElementById('loading-text').textContent = '正在生成地形与单位资源…';
                        document.getElementById('loading-progress-bar').style.width = '62%';
                        return true;
                    })()`);
                }
                await sleep(600);
                await shot(s.id, theme);
            }
        };

        const runBugs = async (theme) => {
            await goto(base + '/bugs.html');
            await setTheme(theme);
            await sleep(1500);
            await evalJS(`(() => {
                const first = document.querySelector('.bug .summary');
                if (first) first.click();
                return true;
            })()`);
            await sleep(500);
            await shot('bugs', theme);
        };

        const runEditors = async (theme) => {
            for (const s of screens.filter(x => x.group === 'editor')) {
                await goto(base + s.path);
                await setTheme(theme);
                if (s.id === 'editor-map') {
                    await evalJS(`(() => { try { if (typeof generateRandomMap === 'function') generateRandomMap(); } catch (_) {} return true; })()`);
                }
                await sleep(900);
                await shot(s.id, theme);
            }
        };

        for (const theme of themes) {
            if (need.has('start')) await runStart(theme);
            if (need.has('game')) await runGame(theme);
            if (need.has('bugs')) await runBugs(theme);
            if (need.has('editor')) await runEditors(theme);
        }
    } finally {
        try { if (cdp) cdp.ws.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
    }
})().catch(err => { console.error(err); process.exit(1); });
