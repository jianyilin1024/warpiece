#!/usr/bin/env node
/**
 * fullstack_visible_test.js — 可见浏览器全栈冒烟（不使用 headless）
 *
 * 覆盖：
 *  A. 主菜单 / 热座入口 / 排兵布阵启动
 *  B. 护甲耐久条：床弩/剑士/象兵/无甲民夫；打空后保留灰条
 *  C. 床弩箭矢从 3×3 中心出发（DOM 坐标断言）
 *  D. 床弩一回合一次上弦 + 下回合继续 + 三回合后发射
 *  E. 公共 BUG 板卡片展开 + 「该 BUG 未修复」按钮
 *  F. 全程无未捕获异常 / console.error
 *
 * 用法：node tests/fullstack_visible_test.js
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
const ART = path.join(ROOT, '.out', 'qa', 'visible-2026-12-10');
fs.mkdirSync(ART, { recursive: true });

function findEdge() {
    const candidates = [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ];
    return candidates.find(p => p && fs.existsSync(p)) || null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.on('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}
async function waitFor(fn, timeout = 25000, label = '条件') {
    const end = Date.now() + timeout;
    let lastErr = null;
    while (Date.now() < end) {
        try { const v = await fn(); if (v) return v; } catch (err) { lastErr = err; }
        await sleep(180);
    }
    throw new Error('超时：' + label + (lastErr ? ' / ' + lastErr.message : ''));
}

class CDP {
    constructor(ws) {
        this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map();
        ws.on('message', raw => {
            const m = JSON.parse(String(raw));
            if (m.id && this.pending.has(m.id)) {
                const p = this.pending.get(m.id); this.pending.delete(m.id);
                m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
            } else if (m.method) {
                for (const fn of this.listeners.get(m.method) || []) fn(m.params);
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
    on(method, fn) {
        if (!this.listeners.has(method)) this.listeners.set(method, []);
        this.listeners.get(method).push(fn);
    }
    close() { try { this.ws.close(); } catch (_) {} }
}

const results = [];
function check(name, fn) {
    return Promise.resolve().then(fn).then(detail => {
        results.push({ name, ok: true, detail: detail || '' });
        console.log('  OK    ' + name + (detail ? '  — ' + detail : ''));
    }).catch(err => {
        results.push({ name, ok: false, detail: err.message });
        console.log('  FAIL  ' + name + '  — ' + err.message);
    });
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { return JSON.stringify(v); }

(async () => {
    const edgePath = findEdge();
    if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort();
    const debugPort = await freePort();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-visible-qa-'));
    const profile = path.join(tmp, 'edge-profile');
    const base = 'http://127.0.0.1:' + port;

    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            PORT: String(port),
            ACCOUNTS_DIR: path.join(tmp, 'accounts'),
            BUGS_DIR: path.join(tmp, 'bugs'),
            ACCOUNT_MAX_PER_IP: '5'
        }),
        stdio: ['ignore', 'pipe', 'pipe']
    });
    const serverLog = [];
    server.stdout.on('data', d => serverLog.push(String(d)));
    server.stderr.on('data', d => serverLog.push(String(d)));

    let edge = null, cdp = null;
    const consoleErrors = [];
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        edge = spawn(edgePath, [
            '--disable-gpu', '--no-first-run', '--disable-extensions',
            '--user-data-dir=' + profile,
            '--remote-debugging-port=' + debugPort,
            '--window-size=1500,1000',
            'about:blank'
        ], { stdio: 'ignore' });

        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 20000, 'Edge 可见窗口');

        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        cdp.on('Runtime.consoleAPICalled', p => {
            if (p.type === 'error') consoleErrors.push((p.args || []).map(a => a.value || a.description || '').join(' '));
        });
        cdp.on('Runtime.exceptionThrown', p => {
            consoleErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)));
        });

        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) {
                throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
            }
            return r.result.value;
        };
        async function goto(url) {
            await cdp.send('Page.navigate', { url });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, url);
            await sleep(500);
        }
        async function clickText(text) {
            const ok = await evalJS(`(() => {
                const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes(${q(text)}));
                if (!b) return false;
                b.click(); return true;
            })()`);
            assert(ok, '找不到按钮：' + text);
            await sleep(400);
        }
        // Cloud-5：新局直接进入公开选卡（热座 P1→P2 自动切座，应用推荐配置直接开始）
        async function passLoadoutHotseat(isHotseat = true) {
            const isLoadoutOpen = async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`);
            if (!(await isLoadoutOpen())) {
                try { await waitFor(isLoadoutOpen, 3000, '选卡界面打开'); }
                catch (_) {
                    // 兼容仍停留在旧内部模式页的读档/测试夹具
                    await evalJS(`(() => { const b = document.getElementById('deployment-mode-btn'); if (b) b.click(); return true; })()`);
                    await waitFor(isLoadoutOpen, 15000, '选卡界面打开');
                }
            }
            await sleep(250);
            await evalJS(`(() => { LoadoutSelection.applyRecommend(); LoadoutSelection.confirmCurrent(); return true; })()`);
            await sleep(550);
            if (!isHotseat) {
                // 人机：只有玩家选卡；AI 自动秘密选卡，无交接遮罩
                await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, '选卡完成');
                await sleep(450);
                return;
            }
            await waitFor(async () => await evalJS(`!!document.querySelector('.public-army[data-seat="2"][data-active="true"]')`), 10000, 'P2 公开选卡界面');
            await sleep(200);
            await evalJS(`(() => { LoadoutSelection.applyRecommend(); LoadoutSelection.confirmCurrent(); return true; })()`);
            await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, '选卡完成');
            await sleep(450);
        }
        async function pressSpace() {
            // 3.0：选卡/模式按钮点击后焦点可能停在隐藏按钮上；先 blur，避免 Space 激活按钮而非触发行军/上弦
            await evalJS(`(() => { const a = document.activeElement; if (a && a !== document.body && typeof a.blur === 'function') a.blur(); return true; })()`);
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
        }

        // 2026-12-23 军旗机制：结束准备前必须先给当前布阵玩家放一面军旗（本地热座/AI 布阵用）
        async function placeLocalBanner(pid) {
            const ok = await evalJS(`(() => {
                const g = game, fm = g.fortificationManager;
                if (!fm || !g.buildingManager) return false;
                if (fm.getBanner(${pid})) return true;
                const s = ${pid} === 1 ? 0 : Math.floor(g.gridSizeX / 2);
                const e = ${pid} === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
                for (let r = 1; r < g.gridSizeY - 2; r++) {
                    for (let c = s + 1; c < e - 3; c++) {
                        if (g.grid[r] && g.grid[r][c]) continue;
                        const res = fm.placeDeploymentBuilding('banner', r, c, ${pid}, 'horizontal');
                        if (res && res.ok) return true;
                    }
                }
                return false;
            })()`);
            if (!ok) throw new Error('P' + pid + ' 军旗放置失败');
            await sleep(150);
            return ok;
        }

        // Cloud-5：战斗开始后必须先密封提交本地双方报价，揭晓并关闭结果框才能行动/结束回合。
        async function finishLocalAuction() {
            await waitFor(async () => await evalJS(`!!game.mercenaryManager && (game.mercenaryManager.pending || game.mercenaryManager.state?.phase === 'resolved')`), 8000, '佣兵竞拍开始');
            const result = await evalJS(`(() => {
                const m = game.mercenaryManager;
                if (m.pending) {
                    for (const pid of [1, 2]) {
                        if (m.state.submitted.includes(pid) || Number(game.aiPlayerId) === pid) continue;
                        const r = m.submit(pid, m.state.lots.map(() => 0));
                        if (r && r.error) return { error: r.error, pid };
                    }
                }
                return { pending: m.pending, phase: m.state?.phase, lots: m.state?.lots?.length || 0 };
            })()`);
            assert(result && !result.error && result.pending === false, '本地佣兵竞拍提交失败：' + q(result));
            await waitFor(async () => await evalJS(`(() => { const d = document.getElementById('mercenary-dialog'); return !!d && d.open && !game.mercenaryManager.pending; })()`), 5000, '佣兵揭晓结果');
            await evalJS(`(() => { const d = document.getElementById('mercenary-dialog'); const b = d && d.querySelector('button'); if (b) b.click(); return true; })()`);
            await waitFor(async () => await evalJS(`(() => { const d = document.getElementById('mercenary-dialog'); return !d || !d.open; })()`), 3000, '关闭佣兵结果');
            return '竞拍 ' + result.lots + ' 项已揭晓并关闭';
        }

        async function shot(name) {
            const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(ART, name), Buffer.from(r.data, 'base64'));
        }
        async function waitGame(cond, label) {
            await waitFor(async () => await evalJS(`(() => { try { return typeof game !== 'undefined' && !!(${cond}); } catch (e) { return false; } })()`), 25000, label);
            await sleep(500);
        }

        console.log('\n可见浏览器全栈冒烟（非 headless）');
        console.log('='.repeat(50));
        console.log('Edge: ' + edgePath);
        console.log('临时数据: ' + tmp + '\n');
        let firstUiAccount = '';

        await check('A1 主菜单可见 + 热座/人机/在线/BUG 板入口', async () => {
            await goto(base + '/start.html');
            const data = await evalJS(`(() => ({ title: document.title, buttons: [...document.querySelectorAll('button')].map(b => (b.textContent || '').trim()) }))()`);
            assert(data.title.includes('列王征阵'), '标题不对：' + data.title);
            for (const t of ['热座对战', '人机对战', '在线对战', '公共 BUG 板']) {
                assert(data.buttons.some(x => x.includes(t)), '缺少入口：' + t);
            }
            await shot('01-start.png');
            return '4 个入口都在';
        });

        await check('A2 账号面板：注册并登录 → 退出', async () => {
            const name = 'vis_ui_' + Date.now().toString(36);
            await evalJS(`window.AccountPanel.open(); true`);
            await evalJS(`(() => {
                document.getElementById('ap-username').value = ${q(name)};
                document.getElementById('ap-password').value = 'pass-123456';
                document.getElementById('ap-display').value = '可见测试';
                document.getElementById('ap-register').click();
                return true;
            })()`);
            const token = await waitFor(async () => (await evalJS(`localStorage.getItem('warpiece.account.token')`)), 15000, '注册 token');
            assert(token, '注册后没有 token');
            const panel = await evalJS(`(() => ({ account: window.AccountPanel.getAccount(), bodyHasName: document.body.innerText.includes(${q(name)}) }))()`);
            assert(panel.account && panel.account.username === name, '账号面板没有登录账号：' + q(panel));
            firstUiAccount = name;
            const bar = panel.bodyHasName;
            await evalJS(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').trim()==='退出'); if(b)b.click(); return true; })()`);
            const cleared = await waitFor(async () => (await evalJS(`!localStorage.getItem('warpiece.account.token')`)), 8000, '退出清除 token');
            assert(cleared, '退出后 token 未清空');
            return name;
        });

        await check('A3 热座 → 开始新游戏 → 排兵布阵可进入', async () => {
            await goto(base + '/start.html');
            await clickText('热座对战');
            await sleep(300);
            const gameModeStyle = await evalJS(`(() => {
                const content = document.querySelector('#game-mode-screen .mode-screen-content');
                const btn = document.querySelector('#game-mode-screen .mode-option-btn.primary');
                const cs = content ? getComputedStyle(content) : null;
                const bs = btn ? getComputedStyle(btn) : null;
                return { contentBorder: cs && cs.borderTopWidth, contentShadow: cs && cs.boxShadow, btnRadius: bs && bs.borderRadius };
            })()`);
            // 主题化后边框/圆角由主题决定，这里只要求卡片有边框+阴影、按钮样式已生效
            assert(parseFloat(gameModeStyle.contentBorder) >= 1, '热座游戏方式页缺少边框：' + q(gameModeStyle));
            assert(gameModeStyle.contentShadow && gameModeStyle.contentShadow !== 'none', '热座游戏方式页缺少阴影');
            assert(gameModeStyle.btnRadius !== undefined && gameModeStyle.btnRadius !== null, '热座游戏方式页按钮样式未生效：' + q(gameModeStyle));
            await shot('02-game-mode.png');
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'index.html');
            await waitGame('typeof game !== "undefined"', 'game 初始化');
            const modeSelectStyle = await evalJS(`(() => {
                const btn = document.querySelector('.mode-button');
                if (!btn) return null;
                const bs = getComputedStyle(btn);
                return { radius: bs.borderRadius, border: bs.borderTopWidth, shadow: bs.boxShadow };
            })()`);
            assert(modeSelectStyle && modeSelectStyle.radius, '模式选择页按钮样式未生效：' + q(modeSelectStyle));
            await shot('02-mode-selection.png');
            await clickText('进入选卡');
            await passLoadoutHotseat(true);
            try {
                await waitGame('game.gameMode === "deployment" && game.isPreparationPhase', '布阵局');
            } catch (err) {
                const diag = await evalJS(`(() => ({
                    path: location.pathname,
                    hasGame: typeof game !== 'undefined',
                    gameMode: typeof game !== 'undefined' ? game.gameMode : null,
                    prep: typeof game !== 'undefined' ? game.isPreparationPhase : null,
                    active: typeof game !== 'undefined' ? game.gameActive : null,
                    grid: typeof game !== 'undefined' && game.grid ? game.grid.length : null,
                    body: document.body.innerText.slice(0, 400)
                }))()`);
                throw new Error(err.message + ' / ' + q(diag));
            }
            await shot('02-deployment.png');
            return 'gameMode=deployment / prep=true';
        });

        await check('A6 方案 A 配色 + H 样式选项卡（等高边缘/格线/高度数字）', async () => {
            const palette = await evalJS(`(() => {
                const colors = {};
                for (const c of game.gridManager.CELL_TYPES) {
                    if (c.terrain === 'plains') colors[c.height] = c.color;
                }
                return colors;
            })()`);
            const expected = { '-1': '#1F5A2E', '0': '#3F8F3F', '1': '#8FB43A', '2': '#C89B45' };
            for (const [h, color] of Object.entries(expected)) {
                assert((palette[h] || '').toUpperCase() === color, '平原高度 ' + h + ' 颜色不对：' + palette[h]);
            }
            const edgeCells = await evalJS(`document.querySelectorAll('.cell.has-height-edge').length`);
            assert(edgeCells > 0, '没有生成等高边缘');
            const edgeInfo = await evalJS(`(() => {
                const cell = document.querySelector('.cell.has-height-edge');
                const s = cell ? getComputedStyle(cell, '::after') : null;
                const waterWithEdge = [...document.querySelectorAll('.cell')].filter(el => {
                    const m = /^cell-(\\d+)-(\\d+)$/.exec(el.id); if (!m) return false;
                    const cd = game.cellData[+m[1]] && game.cellData[+m[1]][+m[2]];
                    return cd && cd.terrainType === 'water' && el.classList.contains('has-height-edge');
                }).length;
                const waterWithGrid = [...document.querySelectorAll('.cell.terrain-water')].filter(el => {
                    const s = getComputedStyle(el, '::before');
                    return s.display !== 'none' && parseFloat(s.borderTopWidth) > 0;
                }).length;
                const sides = [['top', -1, 0], ['bottom', 1, 0], ['left', 0, -1], ['right', 0, 1]];
                let coastBoundaries = 0, coastEdges = 0;
                for (const el of document.querySelectorAll('.cell:not(.terrain-water)')) {
                    const m = /^cell-(\\d+)-(\\d+)$/.exec(el.id); if (!m) continue;
                    const r = +m[1], c = +m[2], cd = game.cellData[r] && game.cellData[r][c];
                    if (!cd) continue;
                    const s = getComputedStyle(el, '::after');
                    for (const [side, dr, dc] of sides) {
                        const n = game.cellData[r + dr] && game.cellData[r + dr][c + dc];
                        if (!n || n.terrainType !== 'water') continue;
                        coastBoundaries++;
                        const w = parseFloat(s['border' + side[0].toUpperCase() + side.slice(1) + 'Width']);
                        if (w > 0) coastEdges++;
                    }
                }
                const widths = s ? [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth] : [];
                return { widths, waterWithEdge, waterWithGrid, coastBoundaries, coastEdges };
            })()`);
            // 边缘固定 3px（可见浏览器可能有 80% 页面缩放，getComputedStyle 可能读到 2.4px）
            assert(edgeInfo.widths.some(w => parseFloat(w) >= 2.2 && parseFloat(w) <= 3.2),
                '等高边缘应为 3px：' + q(edgeInfo));
            assert(edgeInfo.waterWithEdge === 0, '水域不应有等高边缘：' + q(edgeInfo));
            assert(edgeInfo.waterWithGrid === 0, '水域不应有格线：' + q(edgeInfo));
            if (edgeInfo.coastBoundaries > 0) {
                assert(edgeInfo.coastEdges > 0, '水域/非水域交界应保留等高边：' + q(edgeInfo));
            }
            const gridLineInfo = await evalJS(`(() => {
                const cell = [...document.querySelectorAll('.cell:not(.terrain-water)')].find(el => {
                    const s = getComputedStyle(el, '::before');
                    return s.display !== 'none' && parseFloat(s.borderTopWidth) > 0;
                });
                const s = cell ? getComputedStyle(cell, '::before') : null;
                return s ? { width: s.borderTopWidth, color: s.borderTopColor, display: s.display } : null;
            })()`);
            assert(gridLineInfo && gridLineInfo.display !== 'none' && parseFloat(gridLineInfo.width) > 0, '默认应显示格线：' + q(gridLineInfo));
            assert(!/^rgba?\(0, 0, 0/.test(gridLineInfo.color), '格线不应是纯黑，应是格子色的深色版：' + gridLineInfo.color);

            // 左上角光照：高侧上/左亮，高侧下/右暗，低侧一律暗
            const lightCheck = await evalJS(`(() => {
                const sides = [
                    ['top', -1, 0], ['bottom', 1, 0], ['left', 0, -1], ['right', 0, 1]
                ];
                let violations = 0, checked = 0;
                const lum = (c) => { const m = /rgba?\\((\\d+), (\\d+), (\\d+)/.exec(c || ''); return m ? (+m[1] + +m[2] + +m[3]) / 3 : -1; };
                for (const el of document.querySelectorAll('.cell.has-height-edge')) {
                    const m = /^cell-(\\d+)-(\\d+)$/.exec(el.id); if (!m) continue;
                    const r = +m[1], c = +m[2], cd = game.cellData[r] && game.cellData[r][c];
                    if (!cd) continue;
                    const s = getComputedStyle(el, '::after');
                    for (const [side, dr, dc] of sides) {
                        const w = parseFloat(s['border' + side[0].toUpperCase() + side.slice(1) + 'Width']);
                        if (!(w > 0)) continue;
                        const n = game.cellData[r + dr] && game.cellData[r + dr][c + dc];
                        if (!n || n.height === cd.height) continue;
                        const color = s['border' + side[0].toUpperCase() + side.slice(1) + 'Color'];
                        const isLight = lum(color) > 170;
                        const expectLight = cd.height > n.height && (side === 'top' || side === 'left');
                        checked++;
                        if (isLight !== expectLight) violations++;
                    }
                }
                return { checked, violations };
            })()`);
            assert(lightCheck.checked > 0 && lightCheck.violations === 0, '左上角光照方向不对：' + q(lightCheck));

            const visible = async () => await evalJS(`[...document.querySelectorAll('.height-label')].filter(l => getComputedStyle(l).display !== 'none').length`);
            assert((await visible()) === 0, '默认不应显示高度数字');
            // H 改为紧凑模式开关；原显示样式选项卡改为 Shift+H
            const pressStyleH = async () => {
                await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', shiftKey: true, bubbles: true })); true`);
                await sleep(250);
            };
            const click = async (sel) => {
                await evalJS(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) el.click(); return true; })()`);
                await sleep(150);
            };

            await pressStyleH();
            const panelOpen = await evalJS(`document.getElementById('style-panel').classList.contains('open')`);
            assert(panelOpen, '按 Shift+H 没有打开样式选项卡');
            const checks = await evalJS(`({
                edges: document.getElementById('toggle-height-edges').checked,
                grid: document.getElementById('toggle-grid-lines').checked,
                numbers: document.getElementById('toggle-height-numbers').checked
            })`);
            assert(checks.edges === true && checks.grid === true && checks.numbers === false, '样式选项卡默认状态不对：' + q(checks));

            await click('#toggle-height-numbers');
            assert((await visible()) > 0, '打开高度数字后没有显示数字');
            await shot('06-style-panel.png');

            // 等高边缘固定 3px：不再提供 3/4/5/6px 档位按钮
            const edgeFixed = await evalJS(`(() => {
                const cell = document.querySelector('.cell.has-height-edge');
                const s = cell ? getComputedStyle(cell, '::after') : null;
                return {
                    w: s ? [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth] : [],
                    hasButtons: !!document.querySelector('#edge-width-buttons, .edge-width-btn'),
                    managerWidth: game.gridManager.heightEdgeWidth
                };
            })()`);
            assert(edgeFixed.hasButtons === false, '边缘宽度选项按钮应已移除：' + q(edgeFixed));
            assert(edgeFixed.managerWidth === 3 && edgeFixed.w.length === 4 &&
                edgeFixed.w.every(w => { const n = parseFloat(w); return n === 0 || (n >= 2.2 && n <= 3.2); }) &&
                edgeFixed.w.some(w => parseFloat(w) >= 2.2),
                '等高边缘应固定为 3px：' + q(edgeFixed));
            assert((await evalJS(`game.gridManager.setHeightEdgeWidth(6); game.gridManager.heightEdgeWidth`)) === 3,
                '旧 setHeightEdgeWidth(6) 应被强制为 3px');
            await evalJS(`game.gridManager.setHeightEdgeWidth(3); true`);

            await click('#toggle-height-edges');
            let offState = await evalJS(`(() => {
                const grid = document.getElementById('game-grid');
                const cell = document.querySelector('.cell');
                const s = cell ? getComputedStyle(cell, '::after') : null;
                return { cls: grid.classList.contains('no-height-edges'), display: s && s.display };
            })()`);
            assert(offState.cls && offState.display === 'none', '关闭等高边缘无效：' + q(offState));
            await click('#toggle-height-edges');

            await click('#toggle-grid-lines');
            let gridState = await evalJS(`(() => {
                const grid = document.getElementById('game-grid');
                const cell = document.querySelector('.cell');
                const s = cell ? getComputedStyle(cell, '::before') : null;
                return { cls: grid.classList.contains('no-grid-lines'), display: s && s.display };
            })()`);
            assert(gridState.cls && gridState.display === 'none', '关闭格线无效：' + q(gridState));

            // 格线 + 边缘都关闭时不应出现极细接缝
            await click('#toggle-height-edges');
            const gapInfo = await evalJS(`(() => {
                const r = id => document.getElementById(id).getBoundingClientRect();
                let maxGap = 0;
                for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
                    const a = r('cell-' + row + '-' + col);
                    const b = r('cell-' + row + '-' + (col + 1));
                    const d = r('cell-' + (row + 1) + '-' + col);
                    maxGap = Math.max(maxGap, Math.abs(b.left - a.right), Math.abs(d.top - a.bottom));
                }
                return { maxGap: +maxGap.toFixed(4) };
            })()`);
            assert(gapInfo.maxGap <= 0.05, '格子之间存在接缝：' + q(gapInfo));
            await shot('06-no-lines.png');
            await click('#toggle-height-edges');
            await click('#toggle-grid-lines');

            await pressStyleH();
            const closed = await evalJS(`!document.getElementById('style-panel').classList.contains('open')`);
            assert(closed, '再按 Shift+H 没有关闭样式选项卡');
            await shot('06-height-labels.png');

            await pressStyleH();
            await click('#toggle-height-numbers');
            await pressStyleH();
            assert((await visible()) === 0, '关闭高度数字后仍有数字');

            // 固定 3px 边界实拍（面板已关、高度数字关闭）
            await shot('edge-3.png');
            return '配色 4 档 + 样式选项卡 3 开关正常 + 边缘固定 3px';
        });

        await check('B1 护甲条：床弩/剑士/象兵显示，无甲民夫不显示', async () => {
            const data = await evalJS(`(() => {
                const g = game;
                // 3.0：本组为老护甲条夹具，需要床弩/象兵等兵种；将双方选卡覆盖为测试用 12 单位（含 ballista/elephant/sword）
                if (window.DeploymentLoadout && g.deploymentConfig) {
                    const testUnits = ['ballista', 'sword_warrior', 'elephant_warrior', 'axe_warrior', 'armor_destroyer', 'spearman', 'strongman', 'shield_bearer', 'archer', 'crossbowman', 'cavalry', 'knight'];
                    g.deploymentConfig.loadouts = {
                        1: { units: testUnits.slice(), cards: [], buildings: [] },
                        2: { units: testUnits.slice(), cards: [], buildings: [] }
                    };
                    if (g.cardManager && typeof g.cardManager.applyAllPlayerLoadouts === 'function') g.cardManager.applyAllPlayerLoadouts();
                }
                const b = g.buildingManager.placeDeploymentUnit(12, 10, 'ballista', 1);
                const s = g.buildingManager.placeDeploymentUnit(12, 18, 'sword_warrior', 1);
                const e = g.buildingManager.placeDeploymentUnit(16, 20, 'elephant_warrior', 1);
                let c = g.buildingManager.placeDeploymentUnit(12, 12, 'civilian', 1);
                if (!c) c = g.buildingManager.placeDeploymentUnit(12, 14, 'civilian', 1);
                // 排兵布阵胜负条件：一方单位全灭即败；必须给 P2 也放单位，否则进入战斗会立刻结束
                const p2 = g.buildingManager.placeDeploymentUnit(16, 40, 'sword_warrior', 2);
                const p2e = g.buildingManager.placeDeploymentUnit(20, 40, 'elephant_warrior', 2);
                g.displayManager.updateGameInfo && g.displayManager.updateGameInfo();
                const read = (p) => {
                    if (!p) return { placed: false };
                    const el = document.querySelector('[data-piece-id="' + p.id + '"]');
                    const bar = el && el.querySelector('.armor-bar');
                    const fill = bar && bar.querySelector('.armor-bar-fill');
                    return {
                        placed: true, type: p.type, armor: p.armor, maxArmor: p.maxArmorDurability,
                        direction: p.direction,
                        cells: (p.occupiedCells || []).map(c => ({ row: c.row, col: c.col })),
                        hasBar: !!bar,
                        hasArrow: !!(el && el.querySelector('.direction-arrow')),
                        barBottom: bar ? getComputedStyle(bar).bottom : null,
                        barWidth: bar ? getComputedStyle(bar).width : null,
                        fill: fill ? fill.style.width : null,
                        datasetRow: el && el.dataset.row,
                        datasetCol: el && el.dataset.col,
                        pieceRow: p.row,
                        pieceCol: p.col
                    };
                };
                return { b: read(b), s: read(s), e: read(e), c: read(c), p2: read(p2), p2e: read(p2e) };
            })()`);
            assert(data.b.placed && data.s.placed && data.e.placed, '有甲单位放置失败：' + q(data));
            assert(data.p2.placed, 'P2 单位放置失败（布阵模式必须双方都有单位）：' + q(data.p2));
            assert(data.p2e.placed && data.p2e.direction === 'left'
                && data.p2e.cells.some(c => c.row === 20 && c.col === 39) && data.p2e.cells.some(c => c.row === 20 && c.col === 40),
                'P2 放置的象兵默认应朝左，占 (20,40)(20,39)：' + q(data.p2e));
            const p2Top = await evalJS(`(() => {
                const e = game.playerManager.players[2].units.find(u => u.type === 'elephant_warrior' && !u.isDead);
                if (!e) return { error: 'missing p2 elephant' };
                // 布阵时 P2 单位可能处于迷雾隐藏状态；先关雾刷新 DOM，才能检查俯视图
                if (game.fogOfWarManager) {
                    game.fogOfWarManager.fogEnabled = false;
                    if (game.fogOfWarManager.updateFog) game.fogOfWarManager.updateFog();
                    if (game.displayManager && game.displayManager.applyFogVisibility) game.displayManager.applyFogVisibility();
                }
                game.movementManager.updatePieceDirection(e, 0, -1, e.row, e.col);
                const img = document.querySelector('[data-piece-id="' + e.id + '"] img');
                const src = img && img.getAttribute('src');
                game.movementManager.updatePieceDirection(e, 0, 1, e.row, e.col);
                game.movementManager.updatePieceDirection(e, -1, 0, e.row, e.col);
                return { src };
            })()`);
            assert(p2Top && p2Top.src && p2Top.src.includes('elephant_warrior_top_p2.png'),
                'P2 上下俯视图应使用橙色宝石版本：' + q(p2Top));
            assert(data.b.hasBar && data.b.barBottom === '-27px' && data.b.barWidth === '92px', '床弩护甲条不对：' + q(data.b));
            assert(data.b.hasArrow === false, '床弩不应再绘制额外方向箭头：' + q(data.b));
            assert(Number(data.b.datasetRow) === data.b.pieceRow && Number(data.b.datasetCol) === data.b.pieceCol,
                '床弩 DOM 锚点不是中心格：' + q({ datasetRow: data.b.datasetRow, datasetCol: data.b.datasetCol, pieceRow: data.b.pieceRow, pieceCol: data.b.pieceCol }));
            assert(data.s.hasBar && data.s.barWidth === '30px', '剑士护甲条不对：' + q(data.s));
            assert(data.e.hasBar && data.e.barWidth === '61px', '象兵护甲条不对：' + q(data.e));
            assert(data.e.direction === 'right', '玩家1放置的象兵默认应朝右：' + q(data.e));
            assert(!data.c.hasBar, '无甲民夫不应显示护甲条：' + q(data.c));

            const eleDir = await evalJS(`(() => {
                const e = game.playerManager.players[1].units.find(u => u.type === 'elephant_warrior' && !u.isDead);
                const el = e && document.querySelector('[data-piece-id="' + e.id + '"]');
                const img = e && el && el.querySelector('img');
                if (!e || !img) return { error: 'missing elephant' };
                const anchor = { row: e.row, col: e.col };
                const read = () => ({
                    dir: e.direction,
                    src: img.getAttribute('src'),
                    t: getComputedStyle(img).transform,
                    vertical: el.classList.contains('orientation-vertical'),
                    w: getComputedStyle(el).width,
                    h: getComputedStyle(el).height,
                    cells: e.occupiedCells.map(c => ({ row: c.row, col: c.col })),
                    anchor
                });
                game.movementManager.updatePieceDirection(e, -1, 0, e.row, e.col);
                const left = read();
                game.movementManager.updatePieceDirection(e, 1, 0, e.row, e.col);
                const right = read();
                game.movementManager.updatePieceDirection(e, 0, -1, e.row, e.col);
                const up = read();
                game.movementManager.updatePieceDirection(e, 0, 1, e.row, e.col);
                const down = read();
                game.movementManager.updatePieceDirection(e, 1, 0, e.row, e.col);
                return { left, right, up, down };
            })()`);
            const hasCell = (list, row, col) => (list || []).some(c => c.row === row && c.col === col);
            assert(eleDir.left && eleDir.left.dir === 'left' && !eleDir.left.t.includes('-1'),
                '象兵朝左时图片未朝左：' + q(eleDir));
            assert(eleDir.left && hasCell(eleDir.left.cells, eleDir.left.anchor.row, eleDir.left.anchor.col - 1),
                '象兵朝左时头部格不在左侧：' + q(eleDir.left));
            assert(eleDir.right && eleDir.right.dir === 'right' && eleDir.right.t.includes('-1'),
                '象兵朝右时图片未翻转：' + q(eleDir));
            assert(eleDir.right && hasCell(eleDir.right.cells, eleDir.right.anchor.row, eleDir.right.anchor.col + 1),
                '象兵朝右时头部格不在右侧：' + q(eleDir.right));
            assert(eleDir.up && eleDir.up.dir === 'up' && eleDir.up.src.includes('elephant_warrior_top.png') && eleDir.up.vertical,
                '象兵朝上未使用俯视图：' + q(eleDir));
            assert(eleDir.up && hasCell(eleDir.up.cells, eleDir.up.anchor.row - 1, eleDir.up.anchor.col),
                '象兵朝上时头部格不在上方：' + q(eleDir.up));
            assert(eleDir.down && eleDir.down.dir === 'down' && eleDir.down.src.includes('elephant_warrior_top.png') && eleDir.down.vertical,
                '象兵朝下未使用俯视图：' + q(eleDir));
            assert(eleDir.down && eleDir.down.t.includes('-1'),
                '象兵朝下时俯视图未垂直镜像：' + q(eleDir.down));
            assert(eleDir.down && hasCell(eleDir.down.cells, eleDir.down.anchor.row + 1, eleDir.down.anchor.col),
                '象兵朝下时头部格不在下方：' + q(eleDir.down));
            assert(eleDir.up.w === '30px' && eleDir.up.h === '61px', '象兵俯视图未使用竖直占位：' + q(eleDir.up));

            // 方向改变不移动：锚点不动，只有头部格转到新方向
            const eleTurn = await evalJS(`(() => {
                const e = game.playerManager.players[1].units.find(u => u.type === 'elephant_warrior' && !u.isDead);
                const anchor = { row: e.row, col: e.col };
                const acted = game.movementManager.moveElephantWarrior(e.row, e.col, e.row, e.col - 1, e);
                const left = { acted, dir: e.direction, row: e.row, col: e.col, anchor, cells: e.occupiedCells.map(c => ({ row: c.row, col: c.col })) };
                game.movementManager.updatePieceDirection(e, 1, 0, e.row, e.col);
                return { left };
            })()`);
            assert(eleTurn.left && eleTurn.left.acted && eleTurn.left.dir === 'left'
                && eleTurn.left.row === eleTurn.left.anchor.row && eleTurn.left.col === eleTurn.left.anchor.col
                && hasCell(eleTurn.left.cells, eleTurn.left.anchor.row, eleTurn.left.anchor.col - 1),
                '象兵转向时不应移动锚点，只应改变头部格：' + q(eleTurn));
            for (const [dir, file] of [['up', 'elephant-up.png'], ['down', 'elephant-down.png']]) {
                await evalJS(`(() => {
                    const e = game.playerManager.players[1].units.find(u => u.type === 'elephant_warrior' && !u.isDead);
                    const dy = ${dir === 'up' ? -1 : 1};
                    game.movementManager.updatePieceDirection(e, 0, dy, e.row, e.col);
                    return true;
                })()`);
                await sleep(200);
                await shot(file);
            }
            await evalJS(`(() => {
                const e = game.playerManager.players[1].units.find(u => u.type === 'elephant_warrior' && !u.isDead);
                game.movementManager.updatePieceDirection(e, 1, 0, e.row, e.col);
                return true;
            })()`);
            await shot('03-armor-bars.png');
            return '床弩92/剑士30/象兵61，民夫无条；象兵左右翻转、上下俯视图';
        });

        await check('B2 有甲单位打空后保留灰色空条', async () => {
            const data = await evalJS(`(() => {
                const b = game.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const el = document.querySelector('[data-piece-id="' + b.id + '"]');
                b.armor.durability = 0; b.armor.value = 0;
                game.healthBarController.updateUnitHealthBar(el, b);
                const bar = el.querySelector('.armor-bar');
                const fill = bar && bar.querySelector('.armor-bar-fill');
                return { hasBar: !!bar, broken: !!(bar && bar.classList.contains('broken')), fill: fill && fill.style.width };
            })()`);
            assert(data.hasBar, '打空后护甲条不应被移除');
            assert(data.broken, '打空后应加 broken 类变灰');
            assert(data.fill === '0%', '打空后填充应为 0%，实际 ' + data.fill);
            return '空条保留 + broken + 0%';
        });

        await check('C1 箭矢起点 = 床弩 3×3 中心（DOM 坐标）', async () => {
            const data = await evalJS(`(() => {
                const b = game.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                game.ballistaManager.rotation = 0;
                game.ballistaManager.fireArrowProjectile(b, [], () => {});
                const arrow = document.querySelector('.ballista-arrow');
                if (!arrow) return { hasArrow: false };
                const left = parseFloat(arrow.style.left);
                const top = parseFloat(arrow.style.top);
                arrow.remove();
                // 2026-12-23 视觉几何统一：32px 格心 = col*32 + 16（旧实现按 30px 格宽算成 +15，偏 1px）
                return { hasArrow: true, left, top, expectedLeft: b.col * 32 + 16, expectedTop: b.row * 32 + 16 - 2 };
            })()`);
            assert(data.hasArrow, '没有生成箭矢 DOM');
            assert(Math.abs(data.left - data.expectedLeft) < 0.01, '箭矢 left 不在 3×3 中心：' + q(data));
            assert(Math.abs(data.top - data.expectedTop) < 0.01, '箭矢 top 不在 3×3 中心：' + q(data));
            return 'left=' + data.left + ' / top=' + data.top;
        });

        await check('D1 床弩一回合一次上弦 + 跨回合继续', async () => {
            // 结束双方布阵
            await placeLocalBanner(1);
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitFor(async () => (await evalJS('game.preparationPhasePlayer === 2 && game.isPreparationPhase')), 8000, '轮到 P2 布阵');
            await placeLocalBanner(2);
            await sleep(200);
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitGame('!game.isPreparationPhase && game.playerManager.currentPlayerId === 1', '进入战斗');
            await finishLocalAuction();
            await evalJS(`(() => { const g=game; const b=g.playerManager.players[1].units.find(u=>u.type==='ballista'&&!u.isDead); g.selectionManager.selectPiece(b.row,b.col,b.id); return true; })()`);
            await pressSpace();
            // 上弦首帧不能闪“本段末帧 f7”；AP 必须即时结算（不等回合结束）
            const firstFrame = await evalJS(`(() => {
                const b = game.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const el = document.querySelector('[data-piece-id="' + b.id + '"] .ballista-crossbow-overlay');
                return { bg: el ? el.style.backgroundImage : null, ap: game.playerManager.getActionPoints(1) };
            })()`);
            assert(firstFrame.bg && !/_f7\.png|_final\.png/.test(firstFrame.bg), '上弦首帧闪了末帧：' + q(firstFrame));
            assert(firstFrame.ap === 7, '上弦 AP 未即时结算：' + q(firstFrame));
            await sleep(800);
            await waitFor(async () => await evalJS(`!game.ballistaManager.isAnimating`), 5000, '上弦动画完成');
            let st = await evalJS(`(() => { const b=game.playerManager.players[1].units.find(u=>u.type==='ballista'&&!u.isDead); return {state:game.ballistaManager.getBallistaState(b), pressed:b.ballistaSpacePressedThisTurn}; })()`);
            assert(st.state === 1 && st.pressed === true, '第一回合上弦失败：' + q(st));
            const apAfterWind = await evalJS('game.playerManager.getActionPoints(1)');
            assert(apAfterWind === 7, '上弦一次应扣 1 AP，实际 ' + apAfterWind);
            await pressSpace();
            await sleep(500);
            st = await evalJS(`(() => { const b=game.playerManager.players[1].units.find(u=>u.type==='ballista'&&!u.isDead); return {state:game.ballistaManager.getBallistaState(b), pressed:b.ballistaSpacePressedThisTurn}; })()`);
            assert(st.state === 1, '同回合第二次上弦不应推进：' + q(st));
            const apAfterRejected = await evalJS('game.playerManager.getActionPoints(1)');
            assert(apAfterRejected === 7, '同回合被拒不应再扣 AP，实际 ' + apAfterRejected);
            // 结束两回合：P1→P2→P1
            await evalJS(`(() => { game.endTurn(); game.endTurn(); return true; })()`);
            await waitGame('game.playerManager.currentPlayerId === 1', '回到 P1');
            await waitFor(async () => await evalJS(`!game.ballistaManager.isAnimating`), 5000, '跨回合动画完成');
            await evalJS(`(() => { const g=game; const b=g.playerManager.players[1].units.find(u=>u.type==='ballista'&&!u.isDead); g.selectionManager.selectPiece(b.row,b.col,b.id); return true; })()`);
            await pressSpace();
            await sleep(800);
            st = await evalJS(`(() => { const b=game.playerManager.players[1].units.find(u=>u.type==='ballista'&&!u.isDead); return {state:game.ballistaManager.getBallistaState(b), pressed:b.ballistaSpacePressedThisTurn}; })()`);
            const diag = await evalJS(`(() => {
                const g=game; const b=g.playerManager.players[1].units.find(u=>u.type==='ballista'&&!u.isDead);
                return {current:g.playerManager.currentPlayerId, selected:g.selectedPiece, selectedUnits:g.selectionManager.getSelectedUnits().map(p=>p.id), state:g.ballistaManager.getBallistaState(b), pressed:b.ballistaSpacePressedThisTurn, moved:b.ballistaHasMovedThisTurn, cooldown:b.ballistaCurrentCooldown, prep:g.isPreparationPhase, active:g.gameActive, ap:g.playerManager.getActionPoints(1), activeEl:document.activeElement && (document.activeElement.id || document.activeElement.tagName), selectedCount:g.selectionManager.getSelectedUnits().length, anim:g.ballistaManager.isAnimating, gridAt:g.grid[12] && g.grid[12][10] && g.grid[12][10].id, stunned:g.statusManager.isStunned(b)};
            })()`);
            assert(st.state === 2, '下回合应到 state 2：' + q(st) + ' / ' + q(diag));

            // 满弦后手动瞄准目标格点击发射（验证第四回合可发射 + 点击单位也能触发）
            const manualSetup = await evalJS(`(() => {
                const g = game;
                const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const enemy = g.playerManager.players[2].units.find(u => !u.isDead);
                if (!b || !enemy) return { error: 'missing unit' };
                if (g.grid[enemy.row][enemy.col] === enemy) g.grid[enemy.row][enemy.col] = null;
                enemy.row = b.row; enemy.col = b.col + 2;
                g.grid[enemy.row][enemy.col] = enemy;
                // 固定这段射线地形，避免随机高地挡住测试目标
                b.height = 0;
                const ownCd = g.cellData && g.cellData[b.row] && g.cellData[b.row][b.col];
                if (ownCd) { ownCd.terrainType = 'plains'; ownCd.height = 0; }
                for (let c = b.col + 1; c <= b.col + 20 && c < g.gridSizeX; c++) {
                    const cd = g.cellData && g.cellData[b.row] && g.cellData[b.row][c];
                    if (cd) { cd.terrainType = 'plains'; cd.height = 0; }
                }
                b.ballistaState = 3;
                b.ballistaSpacePressedThisTurn = false;
                b.ballistaCurrentCooldown = 0;
                g.ballistaManager.isAnimating = false;
                // 动画时序与命中结算解耦（后台窗口 setTimeout 会被节流，测试聚焦点击发射/扣费/伤害）
                g.ballistaManager.playBallistaFireAnimation = (p, el, cb) => { if (cb) cb(); };
                g.ballistaManager.fireArrowProjectile = (p, t, cb) => { if (cb) cb(); };
                g.selectionManager.selectPiece(b.row, b.col, b.id);
                return { row: b.row, col: b.col, targetRow: enemy.row, targetCol: enemy.col, targetId: enemy.id, gold: g.playerManager.getGold(1), hp: enemy.health };
            })()`);
            assert(manualSetup && !manualSetup.error, '手动瞄准测试布置失败：' + q(manualSetup));
            await evalJS(`(() => {
                const grid = document.getElementById('game-grid');
                const r = grid.getBoundingClientRect();
                const x = r.left + (${manualSetup.targetCol} + 0.5) / game.gridSizeX * r.width;
                const y = r.top + (${manualSetup.targetRow} + 0.5) / game.gridSizeY * r.height;
                window.__manualClick = { clientX: x, clientY: y };
                game.ballistaManager.handleCellClick(window.__manualClick);
                return true;
            })()`);
            const manualDiag = await evalJS(`(() => {
                const g = game, bm = g.ballistaManager;
                const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const enemy = g.playerManager.players[2].units.find(u => u.id === '${manualSetup.targetId}');
                // 3.0 修复后死亡单位会立即移出 playerManager.players[].units；若这一炮已击杀目标，
                // 不再用已移除的 enemy 做瞄准诊断（manualAfter 会按 dead 判定）。
                if (!enemy) {
                    return { enemyGone: true, selected: g.selectedPiece, state: bm.getBallistaState(b), targets: [], beforeAim: 0, afterAim: 0 };
                }
                const beforeAim = bm.getBallistaAttackTargets(b).length;
                bm._aimAtCell(b, enemy.row, enemy.col);
                const afterAim = bm.getBallistaAttackTargets(b).length;
                return {
                    selected: g.selectedPiece,
                    cell: bm._eventToCell(window.__manualClick),
                    state: bm.getBallistaState(b),
                    rotation: bm.rotation,
                    targets: afterAim, beforeAim,
                    cooldown: b.ballistaCurrentCooldown,
                    anim: bm.isAnimating,
                    occupied: b.occupiedCells,
                    enemyAt: { row: enemy.row, col: enemy.col, inGrid: g.grid[enemy.row][enemy.col] === enemy },
                    pieceHeight: b.height,
                    player: { b: b.player, enemy: enemy.player },
                    gridRow: g.grid[12].slice(9, 15).map(x => x ? { type: x.type, player: x.player, id: x.id, hp: x.health } : null),
                    ray: bm._cellsOnLine(12, 10, 12, 30).slice(0, 6),
                    direct: bm._collectLineTargets(b, 0).map(t => ({ r: t.row, c: t.col, type: t.type, piece: t.piece && t.piece.id })),
                    trace: bm._cellsOnLine(12, 10, 12, 30).slice(0, 6).map(([r, c]) => {
                        const cd = g.cellData[r] && g.cellData[r][c];
                        const p = g.grid[r] && g.grid[r][c];
                        const camp = g.structureManager && g.structureManager.isPositionInTrainingCamp(r, c);
                        return { r, c, h: cd && cd.height, base: g.isPositionInBase(r, c, 2), camp: camp && camp.id, piece: p && { id: p.id, player: p.player, hp: p.health } };
                    }),
                    path: [11,12,13].map(c => g.cellData[12] && g.cellData[12][c] && { h: g.cellData[12][c].height, t: g.cellData[12][c].terrainType })
                };
            })()`);
            await sleep(1300);
            const manualAfter = await evalJS(`(() => {
                const g = game;
                const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const enemy = g.playerManager.players[2].units.find(u => u.id === '${manualSetup.targetId}');
                return { gold: g.playerManager.getGold(1), hp: enemy && enemy.health, dead: !enemy || enemy.isDead || (enemy.health || 0) <= 0, state: g.ballistaManager.getBallistaState(b) };
            })()`);
            assert(manualAfter.gold === manualSetup.gold - 8, '手动点击发射未扣 8 金币：' + q({ manualSetup, manualAfter, manualDiag }));
            assert(manualAfter.dead || manualAfter.hp < manualSetup.hp, '手动瞄准目标后未受伤：' + q({ manualSetup, manualAfter, manualDiag }));
            assert(manualAfter.state === 0, '发射后床弩应回到 state 0：' + q(manualAfter));
            return '0→1（同回合锁）→2（下回合）→满弦手动点击发射';
        });

        await check('D2 床弩：本回合上弦后不可发射 + 允许空放', async () => {
            const prep = await evalJS(`(() => {
                const g = game, bm = g.ballistaManager;
                const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const enemy = g.playerManager.players[2].units.find(u => !u.isDead && u.type !== 'ballista');
                if (!b || !enemy) return { error: 'missing ballista/enemy' };
                // 把敌人放到床弩右侧 2 格并压平这段地形；动画瞬结，聚焦规则本身
                if (g.grid[enemy.row][enemy.col] === enemy) g.grid[enemy.row][enemy.col] = null;
                enemy.row = b.row; enemy.col = b.col + 2; g.grid[enemy.row][enemy.col] = enemy;
                b.height = 0;
                for (let r = Math.max(0, b.row - 3); r <= Math.min(g.gridSizeY - 1, b.row + 3); r++) {
                    for (let c = Math.max(0, b.col - 3); c <= Math.min(g.gridSizeX - 1, b.col + 8); c++) {
                        const cd = g.cellData[r] && g.cellData[r][c];
                        if (cd) { cd.terrainType = 'plains'; cd.height = 0; }
                    }
                }
                bm.playStateAnimation = () => {};
                bm.playBallistaFireAnimation = (p, el, cb) => { if (cb) cb(); };
                bm.fireArrowProjectile = (p, t, cb) => { if (cb) cb(); };
                bm.isAnimating = false;
                b.ballistaCurrentCooldown = 0;
                b.ballistaSpacePressedThisTurn = false;
                b.ballistaHasMovedThisTurn = false;
                b.ballistaHasAttackedThisTurn = false;
                bm.setBallistaState(b, 2);
                g.selectionManager.selectPiece(b.row, b.col, b.id);
                return { row: b.row, col: b.col, enemyRow: enemy.row, enemyCol: enemy.col, enemyId: enemy.id, gold: g.playerManager.getGold(1), hp: enemy.health, ap: g.playerManager.getActionPoints(1) };
            })()`);
            assert(prep && !prep.error, 'D2 布置失败：' + q(prep));

            // 本回合从 state2 上弦到 state3：消耗 1 AP；本回合不能再发射（空格/点击目标都不行）
            const wind = await evalJS(`(() => {
                const g = game, b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const ok = g.ballistaManager.handleSpaceKey();
                return { ok, state: g.ballistaManager.getBallistaState(b), pressed: b.ballistaSpacePressedThisTurn, gold: g.playerManager.getGold(1), ap: g.playerManager.getActionPoints(1) };
            })()`);
            assert(wind.ok && wind.state === 3 && wind.pressed === true && wind.ap === prep.ap - 1,
                '本回合第三段上弦失败：' + q(wind));

            const spaceBlocked = await evalJS(`(() => {
                const g = game, b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const ok = g.ballistaManager.handleSpaceKey();
                return { ok, state: g.ballistaManager.getBallistaState(b), gold: g.playerManager.getGold(1), pressed: b.ballistaSpacePressedThisTurn };
            })()`);
            assert(spaceBlocked.ok === false && spaceBlocked.state === 3 && spaceBlocked.gold === wind.gold,
                '本回合上弦后空格仍能发射：' + q(spaceBlocked));

            const clickBlocked = await evalJS(`(() => {
                const g = game, b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const enemy = g.playerManager.players[2].units.find(u => u.id === '${prep.enemyId}');
                const grid = document.getElementById('game-grid');
                const r = grid.getBoundingClientRect();
                const ev = { clientX: r.left + (${prep.enemyCol} + 0.5) / g.gridSizeX * r.width, clientY: r.top + (${prep.enemyRow} + 0.5) / g.gridSizeY * r.height };
                g.ballistaManager.handleCellClick(ev);
                return { state: g.ballistaManager.getBallistaState(b), gold: g.playerManager.getGold(1), hp: enemy.health, pressed: b.ballistaSpacePressedThisTurn };
            })()`);
            assert(clickBlocked.state === 3 && clickBlocked.gold === wind.gold && clickBlocked.hp === prep.hp,
                '本回合上弦后点击目标仍能发射：' + q(clickBlocked));

            // 下一回合（state3 保留、本回合未行动）允许空放：没有目标也扣 8 金币、进入冷却并回到 state0
            await evalJS(`(() => { game.endTurn(); game.endTurn(); return true; })()`);
            await waitGame('game.playerManager.currentPlayerId === 1', '回到 P1');
            const emptySpace = await evalJS(`(() => {
                const g = game, bm = g.ballistaManager;
                const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                const enemy = g.playerManager.players[2].units.find(u => u.id === '${prep.enemyId}');
                g.selectionManager.selectPiece(b.row, b.col, b.id);
                bm.isAnimating = false;
                bm.playBallistaFireAnimation = (p, el, cb) => { if (cb) cb(); };
                bm.fireArrowProjectile = (p, t, cb) => { if (cb) cb(); };
                b.ballistaCurrentCooldown = 0;
                b.ballistaSpacePressedThisTurn = false;
                b.ballistaHasAttackedThisTurn = false;
                b.ballistaHasMovedThisTurn = false;
                let picked = null;
                for (const deg of [-90, 90, 180, 45, 135, 225, 270, 315]) {
                    bm.rotation = deg;
                    if (bm.getBallistaAttackTargets(b).length === 0) { picked = deg; break; }
                }
                if (picked === null) return { error: '找不到无目标方向' };
                bm.setBallistaState(b, 3);
                const goldBefore = g.playerManager.getGold(1);
                const hpBefore = enemy.health;
                const ok = bm.handleSpaceKey();
                return { picked, ok, goldBefore, goldAfter: g.playerManager.getGold(1), hpBefore, hpAfter: enemy.health, state: bm.getBallistaState(b), cooldown: b.ballistaCurrentCooldown, pressed: b.ballistaSpacePressedThisTurn };
            })()`);
            assert(emptySpace && !emptySpace.error, '空放布置失败：' + q(emptySpace));
            assert(emptySpace.ok === true && emptySpace.state === 0 && emptySpace.goldAfter === emptySpace.goldBefore - 8,
                '空格空放未正确结算（应扣 8 金币并回 state0）：' + q(emptySpace));
            assert(emptySpace.cooldown > 0 && emptySpace.pressed === true, '空放后未进入冷却/锁定：' + q(emptySpace));
            assert(emptySpace.hpAfter === emptySpace.hpBefore, '空放不应伤到目标：' + q(emptySpace));

            // 点击空白格空放：再等一回合，满弦后点击无目标方向也应发射
            await evalJS(`(() => { game.endTurn(); game.endTurn(); return true; })()`);
            await waitGame('game.playerManager.currentPlayerId === 1', '再回到 P1');
            const emptyClick = await evalJS(`(() => {
                const g = game, bm = g.ballistaManager;
                const b = g.playerManager.players[1].units.find(u => u.type === 'ballista' && !u.isDead);
                g.selectionManager.selectPiece(b.row, b.col, b.id);
                bm.isAnimating = false;
                bm.playBallistaFireAnimation = (p, el, cb) => { if (cb) cb(); };
                bm.fireArrowProjectile = (p, t, cb) => { if (cb) cb(); };
                b.ballistaCurrentCooldown = 0;
                b.ballistaSpacePressedThisTurn = false;
                b.ballistaHasAttackedThisTurn = false;
                b.ballistaHasMovedThisTurn = false;
                bm.setBallistaState(b, 3);
                // 左上方 2 格处空格，避开目标
                const tr = Math.max(0, b.row - 2), tc = Math.max(0, b.col - 2);
                const grid = document.getElementById('game-grid');
                const rect = grid.getBoundingClientRect();
                const ev = { clientX: rect.left + (tc + 0.5) / g.gridSizeX * rect.width, clientY: rect.top + (tr + 0.5) / g.gridSizeY * rect.height };
                bm.handleCellClick(ev);
                return { targetEmpty: !g.grid[tr][tc], gold: g.playerManager.getGold(1), state: bm.getBallistaState(b), cooldown: b.ballistaCurrentCooldown };
            })()`);
            const goldNow = await evalJS(`game.playerManager.getGold(1)`);
            assert(emptyClick.targetEmpty && emptyClick.state === 0 && emptyClick.cooldown > 0,
                '点击空白格未能空放：' + q(emptyClick));
            return '同回合上弦后发射被拒 / 下一回合空格空放与点击空放均扣 8 金币并冷却';
        });

        await check('B3 象兵：转向立即更新方向箭头 + 移动后保留选中框', async () => {
            const data = await evalJS(`(async () => {
                const g = game;
                const e = g.playerManager.players[1].units.find(u => u.type === 'elephant_warrior' && !u.isDead);
                if (!e) return { error: 'missing elephant' };
                const wait = ms => new Promise(r => setTimeout(r, ms));
                const read = () => {
                    const el = document.querySelector('.pieces-layer .piece[data-piece-id="' + e.id + '"]');
                    const arrow = el && el.querySelector('.direction-arrow');
                    return {
                        dir: e.direction,
                        row: e.row, col: e.col,
                        box: !!(el && el.querySelector('.piece-selection')),
                        arrowDisplay: arrow ? getComputedStyle(arrow).display : null,
                        arrowTransform: arrow ? arrow.style.transform : null,
                        selected: !!(g.selectedPiece && g.selectedPiece.id === e.id)
                    };
                };
                // 先确保朝右，并点击“头部格”选中（验证多格单位头部格点击也能显示箭头）
                g.movementManager.updatePieceDirection(e, 1, 0, e.row, e.col);
                await wait(120);
                const anchor = { row: e.row, col: e.col };
                g.selectionManager.selectPiece(e.row, e.col + 1, e.id);
                await wait(80);
                const initial = read();
                // 朝左转：锚点不动，方向箭头应立即更新（无需重新选中）
                g.movementManager.updatePieceDirection(e, -1, 0, e.row, e.col);
                await wait(80);
                const turnedLeft = read();
                // 转回朝右并连续向右移动 2 次，每次后选中框/箭头都应保留
                g.movementManager.updatePieceDirection(e, 1, 0, e.row, e.col);
                await wait(80);
                const moves = [];
                for (let i = 0; i < 2; i++) {
                    const from = { row: e.row, col: e.col };
                    const ok = g.movementManager.moveElephantWarrior(e.row, e.col, e.row, e.col + 1, e);
                    await wait(360);
                    moves.push(Object.assign({ ok, from, to: { row: e.row, col: e.col } }, read()));
                }
                return { anchor, initial, turnedLeft, moves };
            })()`);
            assert(data && !data.error, 'B3 布置失败：' + q(data));
            assert(data.initial.dir === 'right' && data.initial.box && data.initial.arrowDisplay === 'block',
                '点击象兵头部格选中后未显示选中框/方向箭头：' + q(data.initial));
            assert(data.initial.arrowTransform === 'rotate(90deg)', '朝右时方向箭头角度不对：' + q(data.initial));
            assert(data.turnedLeft.dir === 'left' && data.turnedLeft.row === data.anchor.row && data.turnedLeft.col === data.anchor.col,
                '象兵转向时锚点被移动：' + q(data.turnedLeft));
            assert(data.turnedLeft.arrowTransform === 'rotate(270deg)' && data.turnedLeft.arrowDisplay === 'block',
                '象兵转向后方向箭头没有立即更新：' + q(data.turnedLeft));
            assert(data.turnedLeft.box && data.turnedLeft.selected, '转向后选中框/选中状态丢失：' + q(data.turnedLeft));
            for (let i = 0; i < data.moves.length; i++) {
                const m = data.moves[i];
                assert(m.ok && m.dir === 'right' && m.col === m.from.col + 1, '象兵第 ' + (i + 1) + ' 次移动失败：' + q(m));
                assert(m.selected && m.box && m.arrowDisplay === 'block', '象兵移动后选中框/箭头消失（第 ' + (i + 1) + ' 次）：' + q(m));
                assert(m.arrowTransform === 'rotate(90deg)', '象兵移动后方向箭头角度不对（第 ' + (i + 1) + ' 次）：' + q(m));
            }
            return '头部格选中可见箭头 / 转向箭头即时更新 / 连续移动 2 次选中框与箭头保留';
        });

        await check('A4 手机视口（390×844）：入口可见且无横向溢出', async () => {
            await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
            await goto(base + '/start.html');
            await sleep(1800); // 等开始页错峰入场动画结束，再检查入口可见性
            const data = await evalJS(`(() => ({
                innerWidth: window.innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
                buttons: [...document.querySelectorAll('button')].filter(b => b.offsetParent).map(b => (b.textContent || '').trim())
            }))()`);
            assert(data.innerWidth === 390, '视口宽度未生效：' + data.innerWidth);
            for (const t of ['热座对战', '人机对战', '在线对战', '公共 BUG 板']) {
                assert(data.buttons.some(x => x.includes(t)), '手机视口缺少入口：' + t);
            }
            assert(data.scrollWidth <= 392, '手机入口横向溢出：scrollWidth=' + data.scrollWidth);
            await shot('04-mobile-start.png');
            await cdp.send('Emulation.clearDeviceMetricsOverride');
            return '390px / scrollWidth=' + data.scrollWidth;
        });

        await check('A5 AI 局：AI 回合能完成，且每个 AI 单位最多攻击一次', async () => {
            await goto(base + '/start.html');
            await clickText('人机对战');
            await sleep(250);
            const startUI = await evalJS(`(() => ({
                panel: !!document.getElementById('random-map-panel'),
                width: (document.getElementById('random-map-width') || {}).value,
                height: (document.getElementById('random-map-height') || {}).value,
                weights: document.querySelectorAll('#random-map-panel .rmp-weight').length,
                gold: [...document.querySelectorAll('#opening-gold option')].map(o => o.textContent.trim()),
                newGame: !!(document.getElementById('new-game-btn') && document.getElementById('new-game-btn').offsetParent),
                library: !!document.getElementById('library-list'),
                folder: !!document.getElementById('pick-folder')
            }))()`);
            assert(startUI.panel && startUI.width === '50' && startUI.height === '30' && startUI.weights === 4,
                '新局主页随机地图设置/默认尺寸不对：' + q(startUI));
            assert(q(startUI.gold) === q(['512', '1024']) && startUI.newGame && startUI.library && startUI.folder,
                '新局主页缺少金币档/个人库入口：' + q(startUI));
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'AI index');
            // Cloud-5：随机地图在开始页配置；进入游戏后直接公开选卡，AI 先公开成军，玩家可见其 6+4。
            await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, 'AI 公开选卡');
            await sleep(300);
            const aiPick = await evalJS(`(() => {
                const seat1 = document.querySelector('.public-army[data-seat="1"]');
                const seat2 = document.querySelector('.public-army[data-seat="2"]');
                const s = LoadoutSelection.getState ? LoadoutSelection.getState() : null;
                return {
                    seats: document.querySelectorAll('.public-army').length,
                    active1: seat1 && seat1.dataset.active === 'true',
                    active2: seat2 && seat2.dataset.active === 'true',
                    filled2: seat2 ? seat2.querySelectorAll('.is-filled').length : -1,
                    disabled2: seat2 ? seat2.querySelectorAll('.is-filled:disabled').length : -1,
                    header2: seat2 ? seat2.querySelector('header').textContent : '',
                    handoff: !document.getElementById('loadout-handoff').hidden,
                    modeShown: !!document.getElementById('mode-selection-screen') && getComputedStyle(document.getElementById('mode-selection-screen')).display !== 'none',
                    stage: s && s.stageIndex, playerId: s && s.playerId
                };
            })()`);
            assert(aiPick.seats === 2 && aiPick.active1 && !aiPick.active2 && aiPick.filled2 === 10 &&
                aiPick.disabled2 === 10 && /电脑/.test(aiPick.header2) && /已确认/.test(aiPick.header2) &&
                !aiPick.handoff && !aiPick.modeShown && aiPick.stage === 0 && aiPick.playerId === 1,
                'AI 公开选卡/人工操作席状态不对：' + q(aiPick));
            await passLoadoutHotseat(false);
            await waitGame('typeof game !== "undefined" && !!game.aiPlayerId && game._gameInitialized && game.gameMode === "deployment" && !!game.buildingManager', 'AI 对局初始化');
            const aiMode = await evalJS('game.gameMode');
            if (aiMode === 'deployment') {
                // AI 排兵布阵：P1 先放一个单位，再跳过准备；P2 由 AI 自动布阵
                await evalJS(`(() => {
                    // v3.1：本夹具验证 AI 象兵近战，给 AI 固定合法 v2 6+4（仍只从已选单位布阵）
                    if (window.DeploymentLoadout && game.deploymentConfig) {
                        game.deploymentConfig.loadouts[2] = {
                            version: 2,
                            units: ['elephant_warrior', 'sword_warrior', 'spearman', 'shield_bearer'],
                            buildings: ['campfire', 'wall'],
                            tactics: ['battle_medic', 'quick_action', 'battle_armor', 'fire_attack']
                        };
                    }
                    const p = game.buildingManager.placeDeploymentUnit(14, 6, 'sword_warrior', 1);
                    if (!p) throw new Error('AI 布阵局 P1 放置失败');
                    // 远离 AI 的第二个单位：避免 bait 被 AI 击杀后触发“全灭结束”自动回主菜单
                    const p2 = game.buildingManager.placeDeploymentUnit(20, 6, 'sword_warrior', 1);
                    if (!p2) throw new Error('AI 布阵局 P1 第二单位放置失败');
                    const fm = game.fortificationManager;
                    let bannerPlaced = false;
                    for (let r = 1; r < game.gridSizeY - 2 && !bannerPlaced; r++) for (let c = 1; c < Math.floor(game.gridSizeX / 2) - 3; c++) {
                        if (game.grid[r][c]) continue;
                        const br = fm.placeDeploymentBuilding('banner', r, c, 1, 'horizontal');
                        if (br && br.ok) { bannerPlaced = true; break; }
                    }
                    if (!bannerPlaced) throw new Error('AI 布阵局 P1 军旗放置失败');
                    document.getElementById('slider-ball').click();
                    return true;
                })()`);
                await waitFor(async () => (await evalJS('!game.isPreparationPhase && game.playerManager.currentPlayerId === 1')), 30000, 'AI 布阵结束');
            }
            await finishLocalAuction();
            await evalJS(`(() => { game.aiAccelerated = true; return true; })()`);
            // P1 结束回合 → AI 执行 → 回到 P1
            const pre = await evalJS(`(() => ({
                current: game.playerManager.currentPlayerId,
                round: game.turnManager.roundNumber,
                p1: game.playerManager.players[1].units.filter(u => !u.isDead).length,
                p2: game.playerManager.players[2].units.filter(u => !u.isDead).length,
                ai: game.aiPlayerId, active: game.gameActive, prep: game.isPreparationPhase
            }))()`);
            // 把一个 P1 单位挪到 AI 单位旁边，确保 AI 回合真的触发攻击（否则只验证了空回合）
            const bait = await evalJS(`(() => {
                const me = game.playerManager.players[1].units.find(u => !u.isDead);
                const ai = game.playerManager.players[2].units.find(u => !u.isDead);
                if (!me || !ai) return { moved: false };
                const old = { row: me.row, col: me.col };
                // Cloud-5 的 AI 会用低价竞得一批中央佣兵；逐一在象兵/其他 AI 单位附近找真正空闲的格，避免固定 ±2 全被占满。
                const aiUnits = game.playerManager.players[2].units.filter(u => !u.isDead);
                const targets = [...aiUnits.filter(u => u.type === 'elephant_warrior'), ...aiUnits];
                const candidates = [];
                for (const u of targets) {
                    for (let d = 2; d <= 7 && candidates.length < 160; d++) {
                        candidates.push([u.row, u.col - d], [u.row, u.col + d], [u.row - d, u.col], [u.row + d, u.col]);
                    }
                }
                for (const [r, c] of candidates) {
                    if (r < 0 || c < 0 || r >= game.gridSizeY || c >= game.gridSizeX) continue;
                    if (game.grid[r][c]) continue;
                    game.grid[old.row][old.col] = null;
                    me.row = r; me.col = c; game.grid[r][c] = me;
                    if (game.reloadAllPieces) game.reloadAllPieces();
                    return { moved: true, me: { row: r, col: c }, ai: { row: ai.row, col: ai.col, type: ai.type }, aiCount: aiUnits.length };
                }
                return { moved: false, ai: { row: ai.row, col: ai.col, type: ai.type }, aiCount: aiUnits.length };
            })()`);
            await sleep(400);
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            try {
                await waitFor(async () => (await evalJS(`(() => {
                    if (typeof game === 'undefined') return false;
                    return game.playerManager.currentPlayerId === 1 && game.turnManager.roundNumber >= 2;
                })()`)), 90000, 'AI 回合完成');
            } catch (err) {
                const diag = await evalJS(`(() => ({
                    current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber,
                    active: game.gameActive, ai: game.aiPlayerId, aiTimer: !!game.turnManager._aiTurnTimer,
                    p1: game.playerManager.players[1].units.filter(u => !u.isDead).length,
                    p2: game.playerManager.players[2].units.filter(u => !u.isDead).length,
                    msg: (document.getElementById('message') || {}).textContent,
                    body: document.body.innerText.slice(-300)
                }))()`);
                throw new Error(err.message + ' / pre=' + q(pre) + ' / now=' + q(diag));
            }
            const data = await evalJS(`(() => {
                // aiAttackLog 记录“攻击动作”而不是 AoE 命中的每个目标格；
                // 象兵践踏一次命中 3x3 内多个单位时 recentOperations 会有多条 ATTACK，不能拿来判“多次攻击”。
                const attacks = Array.isArray(game.aiAttackLog) ? game.aiAttackLog : [];
                const byUnit = {};
                for (const a of attacks) byUnit[a.unitId || '(unknown)'] = (byUnit[a.unitId || '(unknown)'] || 0) + 1;
                return { aiPlayerId: game.aiPlayerId, round: game.turnManager.roundNumber, attacks, byUnit };
            })()`);
            assert(data.aiPlayerId === 2, 'AI 玩家不是 2：' + data.aiPlayerId);
            assert(data.attacks.length >= 1, 'AI 回合没有触发攻击（测试没有真正验证限次）：' + q({ pre, bait, data }));
            assert(data.attacks.some(a => a.type === 'elephant_warrior' && a.mode === 'melee'),
                'AI 象兵没有使用近战践踏：' + q(data.attacks));
            for (const [unit, count] of Object.entries(data.byUnit)) {
                assert(count <= 1, 'AI 单位一回合攻击多次：' + unit + ' x' + count + ' / ' + q(data.attacks));
            }
            await shot('05-ai-turn.png');
            return 'AI 玩家 ' + data.aiPlayerId + ' / 攻击动作 ' + data.attacks.length + ' / 象兵践踏 / 无重复 / bait=' + q(bait);
        });

        await check('A8 公开选卡：P1 确认即切 P2 且 P1 只读可见；孤立学徒取消留在界面、确认才出征（真实 Edge）', async () => {
            await goto(base + '/start.html');
            await clickText('热座对战');
            await sleep(250);
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'A8 index');
            await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, 'A8 loadout open');
            await sleep(300);
            const initial = await evalJS(`(() => {
                const s1 = document.querySelector('.public-army[data-seat="1"]');
                const s2 = document.querySelector('.public-army[data-seat="2"]');
                return {
                    h1: (document.getElementById('loadout-title') || {}).textContent || '',
                    seats: document.querySelectorAll('.public-army').length,
                    active1: s1 && s1.dataset.active === 'true', active2: s2 && s2.dataset.active === 'true',
                    filled1: s1 ? s1.querySelectorAll('.is-filled').length : -1,
                    filled2: s2 ? s2.querySelectorAll('.is-filled').length : -1,
                    groups1: s1 ? [...s1.querySelectorAll('[data-slot-group]')].map(x => x.dataset.slotGroup) : [],
                    modeShown: !!document.getElementById('mode-selection-screen') && getComputedStyle(document.getElementById('mode-selection-screen')).display !== 'none',
                    handoffShown: !!document.getElementById('loadout-handoff') && !document.getElementById('loadout-handoff').hidden,
                    stage: LoadoutSelection.getState().stageIndex,
                    text: document.body.innerText.slice(0, 250)
                };
            })()`);
            assert(initial.h1 === '战前选卡' && initial.seats === 2 && initial.active1 && !initial.active2 &&
                initial.filled1 === 0 && initial.filled2 === 0 && q(initial.groups1) === q(['deployment', 'card']) &&
                !initial.modeShown && !initial.handoffShown && initial.stage === 0,
                '公开选卡初始双席/无旧模式页或交接遮罩不对: ' + q(initial));
            await evalJS(`(() => { window.__origConfirm = window.confirm; window.__confirmMsgs = []; window.confirm = m => { window.__confirmMsgs.push(String(m)); return false; }; LoadoutSelection.applyRecommend(); return true; })()`);
            const good = await evalJS(`(() => {
                const ok = LoadoutSelection.confirmCurrent();
                const s1 = document.querySelector('.public-army[data-seat="1"]');
                const s2 = document.querySelector('.public-army[data-seat="2"]');
                return {
                    ok, calls: window.__confirmMsgs.slice(), open: LoadoutSelection.isOpen(),
                    stage: LoadoutSelection.getState().stageIndex,
                    handoffState: LoadoutSelection.getState().handoff,
                    handoffShown: !document.getElementById('loadout-handoff').hidden,
                    filled1: s1.querySelectorAll('.is-filled').length,
                    disabled1: s1.querySelectorAll('.is-filled:disabled').length,
                    active1: s1.dataset.active === 'true', active2: s2.dataset.active === 'true',
                    filled2: s2.querySelectorAll('.is-filled').length
                };
            })()`);
            assert(good.ok === true && good.calls.length === 0 && good.open === true && good.stage === 1 &&
                good.handoffState === false && good.handoffShown === false && good.filled1 === 10 &&
                good.disabled1 === 10 && good.active1 === false && good.active2 === true && good.filled2 === 0,
                'P1 确认后应直接切 P2、P1 十槽公开只读且不弹交接遮罩: ' + q(good));
            const setup = await evalJS(`(() => {
                LoadoutSelection.applyRecommend();
                LoadoutSelection.removeItem('unit', 'knight');
                LoadoutSelection.toggle('unit', 'crossbowman');
                LoadoutSelection.removeItem('card', 'transcendent_awakening');
                LoadoutSelection.toggle('card', 'voodoo_doll');
                const sel = LoadoutSelection.getSelection();
                return { sel, counter: document.getElementById('loadout-counter').textContent, btn: document.getElementById('loadout-confirm').disabled };
            })()`);
            assert(setup.btn === false, '孤立学徒配置应已合法可点确认（警告不是阻断）: ' + q(setup));
            const denied = await evalJS(`(() => { window.__confirmMsgs = []; window.confirm = m => { window.__confirmMsgs.push(String(m)); return false; }; const ok = LoadoutSelection.confirmCurrent(); return { ok, calls: window.__confirmMsgs.slice(), handoffShown: !document.getElementById('loadout-handoff').hidden, open: LoadoutSelection.isOpen(), stage: LoadoutSelection.getState().stageIndex }; })()`);
            assert(denied.ok === false && denied.open === true && denied.stage === 1 && denied.handoffShown === false, '取消确认应留在当前公开选卡界面: ' + q(denied));
            assert(denied.calls.length === 1 && denied.calls[0] === '骑士学徒搭配骑士/超凡觉醒才有用，你确定要这样选卡吗？', '确认文案不对: ' + q(denied.calls));
            const accepted = await evalJS(`(() => { window.__confirmMsgs = []; window.confirm = m => { window.__confirmMsgs.push(String(m)); return true; }; const ok = LoadoutSelection.confirmCurrent(); window.confirm = window.__origConfirm; return { ok, calls: window.__confirmMsgs.slice(), open: LoadoutSelection.isOpen() }; })()`);
            assert(accepted.ok === true && accepted.calls.length === 1 && accepted.open === false, '确认后应完成公开选卡并进入布阵: ' + q(accepted));
            await waitGame('game.gameMode === "deployment" && game.isPreparationPhase', 'A8 公开双席选卡完成进入布阵');
            return '两席公开；P1确认直切P2/己方10槽只读、无交接遮罩；孤立学徒取消留在P2且文案精确，确认后进入布阵';
        });

        await check('E1 公共 BUG 板：卡片展开 + 「该 BUG 未修复」按钮', async () => {            const created = await fetch(base + '/api/bugs', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: '可见浏览器 QA 临时 BUG', page: '/index.html' })
            }).then(r => r.json());
            assert(created.ok && created.id, '创建临时 BUG 失败：' + q(created));
            await goto(base + '/bugs.html');
            await waitFor(async () => (await evalJS(`document.querySelectorAll('.bug').length`)) > 0, 15000, 'BUG 卡片');
            await evalJS(`(() => { const c=document.querySelector('.bug .summary'); if(c) c.click(); return true; })()`);
            await sleep(400);
            const data = await evalJS(`(() => ({
                cards: document.querySelectorAll('.bug').length,
                hasUnfixedBtn: [...document.querySelectorAll('button')].some(b => (b.textContent || '').includes('该 BUG 未修复')),
                text: document.body.innerText.slice(0, 300)
            }))()`);
            assert(data.cards >= 1, 'BUG 卡片数量不对');
            assert(data.hasUnfixedBtn, '缺少「该 BUG 未修复」按钮');
            await shot('04-bugs.png');
            return '临时 BUG #' + created.id;
        });

        await check('A7 热座切到 P2 布阵时不误高亮战斧兵', async () => {
            await goto(base + '/start.html');
            await clickText('热座对战');
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'index.html');
            await waitGame('typeof game !== "undefined"', 'game 初始化');
            await clickText('进入选卡');
            await passLoadoutHotseat();
            try {
                await waitFor(async () => await evalJS(`typeof game !== 'undefined' && game.gameMode === 'deployment' && game.isPreparationPhase`), 10000, '布阵局');
            } catch (_) {
                // 偶发：模式按钮首次点击落在事件绑定前；直接点 id 再等一次
                await evalJS(`(() => { const b = document.getElementById('deployment-mode-btn'); if (b) b.click(); return true; })()`);
                await waitGame('game.gameMode === "deployment" && game.isPreparationPhase', '布阵局');
            }
            await placeLocalBanner(1);
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitFor(async () => (await evalJS('game.preparationPhasePlayer === 2')), 15000, '切到 P2');
            await sleep(300);
            const data = await evalJS(`(() => ({
                player: game.preparationPhasePlayer,
                highlighted: [...document.querySelectorAll('.selected-deployment-unit')].map(b => b.id),
                buildingMode: !!(game.buildingManager && game.buildingManager.buildingMode)
            }))()`);
            assert(data.player === 2, '没有切到 P2：' + q(data));
            assert(data.highlighted.length === 0, '未选择单位时仍有高亮：' + q(data));
            return 'P2 布阵 / 无默认高亮';
        });

        await check('G1 界面主题：默认 A 羊皮纸，4 套主题可实时切换', async () => {
            await goto(base + '/start.html');
            const data = await evalJS(`(async () => {
                const wait = ms => new Promise(r => setTimeout(r, ms));
                const btn = () => document.querySelector('.menu-button.primary');
                const bg = () => btn() ? getComputedStyle(btn()).backgroundColor : null;
                const out = {
                    list: window.UITheme.list().map(t => t.id),
                    hasThemeSwitcher: !!document.getElementById('ui-theme-switcher'),
                    hasSettingsButton: !!document.getElementById('ui-settings-toggle'),
                    defaultClass: document.documentElement.classList.contains('theme-parchment'),
                    get: window.UITheme.get(),
                    icons: document.querySelectorAll('.menu-icon svg').length
                };
                out.parchment = bg();
                out.titleFamily = getComputedStyle(document.querySelector('.game-title')).fontFamily;
                out.fxParchment = window.UITheme.fx();
                out.fxDisplayParchment = (() => { const l = document.getElementById('ui-fx-layer'); return l ? getComputedStyle(l).display : null; })();
                window.UITheme.set('obsidian'); await wait(700);
                out.obsidianClass = document.documentElement.classList.contains('theme-obsidian');
                out.obsidian = bg();
                out.obsidianBackground = getComputedStyle(document.body).backgroundImage.includes('start-bg');
                out.fxDisplayObsidian = (() => { const l = document.getElementById('ui-fx-layer'); return l ? getComputedStyle(l).display : null; })();
                window.UITheme.set('parchment'); await wait(700);
                out.parchmentAgain = bg();
                window.UITheme.set('retro'); await wait(700);
                out.retro = bg();
                window.UITheme.set('glass'); await wait(700);
                out.glass = bg();
                window.UITheme.set('parchment'); await wait(500);
                return out;
            })()`);
            assert(!data.hasThemeSwitcher && data.hasSettingsButton, '旧主题药丸应已由设置按钮取代：' + q({ old: data.hasThemeSwitcher, settings: data.hasSettingsButton }));
            assert(data.defaultClass && data.get === 'parchment', '默认主题不是 A 羊皮纸：' + q({ c: data.defaultClass, g: data.get }));
            for (const id of ['parchment', 'obsidian', 'retro', 'glass']) {
                assert(data.list.includes(id), '缺少主题 ' + id + '：' + q(data.list));
            }
            assert(data.icons >= 8, '开始菜单图标未渲染：' + q(data.icons));
            assert(/serif/i.test(data.titleFamily || ''), 'A 主题标题字体未生效：' + q(data.titleFamily));
            assert(data.fxParchment && data.fxParchment.built && data.fxParchment.particles > 0, 'A 主题动态氛围层未启动：' + q(data.fxParchment));
            assert(data.fxDisplayParchment === 'block', 'A 主题氛围层未显示：' + q(data.fxDisplayParchment));
            assert(data.fxDisplayObsidian === 'none', '切到暗金后氛围层仍在显示：' + q(data.fxDisplayObsidian));
            assert(data.obsidianClass, '暗金主题 class 未挂到 html：' + q(data));
            assert(data.obsidian && data.obsidian !== data.parchment, '暗金主题未改变按钮颜色：' + q(data));
            assert(data.parchmentAgain === data.parchment, '切回羊皮纸后按钮颜色未恢复：' + q(data));
            assert(data.obsidianBackground, '暗金主题背景未加载 start-bg 图片');
            assert(data.retro && data.glass && data.glass !== data.obsidian, '像素/玻璃主题配色未区分：' + q(data));
            await shot('06-theme-parchment.png');
            return '默认羊皮纸 / 按钮配色 ' + [data.parchment, data.obsidian, data.retro, data.glass].join(' → ');
        });

        await check('G2 A 主题动态氛围：余烬粒子 / 流光标题 / 菜单错峰入场 / 视差就绪', async () => {
            await goto(base + '/start.html');
            const data = await evalJS(`(async () => {
                const wait = ms => new Promise(r => setTimeout(r, ms));
                await wait(500);
                const title = document.querySelector('.game-title');
                const emblem = document.querySelector('.game-emblem');
                const main = document.getElementById('main-screen');
                const canvas = document.getElementById('ui-fx-canvas');
                const before = { px: getComputedStyle(document.documentElement).getPropertyValue('--fx-px').trim() };
                document.dispatchEvent(new MouseEvent('mousemove', { clientX: Math.round(innerWidth * 0.85), clientY: Math.round(innerHeight * 0.2), bubbles: true }));
                await wait(300);
                return {
                    fx: window.UITheme.fx(),
                    canvasW: canvas ? canvas.width : 0,
                    canvasH: canvas ? canvas.height : 0,
                    titleAnim: title ? getComputedStyle(title).animationName : '',
                    titleClip: title ? getComputedStyle(title).webkitBackgroundClip || getComputedStyle(title).backgroundClip : '',
                    emblemAnim: emblem ? getComputedStyle(emblem).animationName : '',
                    iconCount: document.querySelectorAll('.menu-icon svg').length,
                    tagline: (document.querySelector('.game-tagline') || {}).textContent || '',
                    ornament: !!document.querySelector('.title-ornament'),
                    frameBorder: main ? getComputedStyle(main, '::before').borderTopWidth : '',
                    parallaxBefore: before.px,
                    parallaxAfter: getComputedStyle(document.documentElement).getPropertyValue('--fx-px').trim(),
                    runningAnimations: document.getAnimations().filter(a => a.playState === 'running').length
                };
            })()`);
            assert(data.fx && data.fx.built && data.fx.running, '余烬粒子未运行：' + q(data.fx));
            assert(data.canvasW > 0 && data.canvasH > 0, '氛围画布尺寸异常：' + q({ w: data.canvasW, h: data.canvasH }));
            assert((data.titleAnim || '').includes('parchmentFoil'), '标题流光动画未启用：' + q(data.titleAnim));
            assert((data.titleClip || '').includes('text'), '标题烫金裁切未生效：' + q(data.titleClip));
            assert((data.emblemAnim || '').includes('parchmentEmblemFloat') || (data.emblemAnim || '').includes('parchmentEmblemGlow'), '徽记悬浮/光晕动画未启用：' + q(data.emblemAnim));
            assert(data.iconCount >= 8, '菜单图标数量不足：' + q(data.iconCount));
            assert(data.tagline.includes('执子落阵'), '开始页标语缺失：' + q(data.tagline));
            assert(data.ornament, '标题装饰线缺失');
            assert(parseFloat(data.frameBorder) > 0, '开始页画框角饰未渲染：' + q(data.frameBorder));
            assert(data.parallaxAfter && data.parallaxAfter !== '0px', '鼠标视差变量未更新：' + q({ b: data.parallaxBefore, a: data.parallaxAfter }));
            assert(data.runningAnimations > 0, '没有运行中的动态效果');
            return '余烬 ' + data.fx.particles + ' 粒 / 动画 ' + data.runningAnimations + ' 个 / 图标 ' + data.iconCount + ' 个';
        });

        await check('G3 A 主题战局动态：面板入场 / 数值跳动 / 回合脉冲 / 画框角饰', async () => {
            await goto(base + '/start.html');
            await clickText('热座对战');
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'index.html');
            await waitGame('typeof game !== "undefined"', 'game 初始化');
            await clickText('进入选卡');
            await passLoadoutHotseat();
            try {
                await waitFor(async () => await evalJS(`typeof game !== 'undefined' && game.gameMode === 'deployment' && game.isPreparationPhase`), 10000, '布阵局');
            } catch (_) {
                await evalJS(`(() => { const b = document.getElementById('deployment-mode-btn'); if (b) b.click(); return true; })()`);
                await waitGame('game.gameMode === "deployment" && game.isPreparationPhase', '布阵局');
            }
            await sleep(600);
            const data = await evalJS(`(async () => {
                const wait = ms => new Promise(r => setTimeout(r, ms));
                const gold = document.getElementById('player1-gold');
                const ball = document.getElementById('slider-ball');
                const slider = document.querySelector('.turn-slider');
                const container = document.querySelector('.game-container');
                const before = gold ? gold.textContent : null;
                if (gold) gold.textContent = String((parseInt(before, 10) || 0) + 1);
                if (ball) { ball.classList.remove('player1-turn'); ball.classList.add('player2-turn'); }
                await wait(120);
                const out = {
                    before,
                    goldBump: !!(gold && gold.classList.contains('stat-bump')),
                    goldAnim: gold ? getComputedStyle(gold).animationName : '',
                    turnPulse: !!(slider && slider.classList.contains('turn-pulse')),
                    p2Active: (() => { const el = document.querySelector('.player-info.player2'); return !!(el && el.classList.contains('active-turn')); })(),
                    topAnim: (() => { const el = document.querySelector('.top-bar'); return el ? getComputedStyle(el).animationName : ''; })(),
                    leftAnim: (() => { const el = document.querySelector('.left-panel'); return el ? getComputedStyle(el).animationName : ''; })(),
                    containerAfter: container ? getComputedStyle(container, '::after').content : null,
                    ballRing: ball ? getComputedStyle(ball, '::before').borderTopWidth : null,
                    fx: window.UITheme.fx()
                };
                if (gold && before !== null) gold.textContent = before;
                if (ball) { ball.classList.remove('player2-turn'); ball.classList.add('player1-turn'); }
                return out;
            })()`);
            assert(data.goldBump && (data.goldAnim || '').includes('parchmentStatBump'), '资源数值未触发跳动动画：' + q(data));
            assert(data.turnPulse, '回合切换未触发脉冲：' + q(data));
            assert(data.p2Active, '当前回合玩家条未高亮：' + q(data.p2Active));
            assert((data.topAnim || '').includes('parchmentPanelIn'), '顶部栏入场动画未启用：' + q(data.topAnim));
            assert((data.leftAnim || '').includes('parchmentSlideLeft'), '左侧面板入场动画未启用：' + q(data.leftAnim));
            assert(data.containerAfter && data.containerAfter !== 'none', '地图画框角饰伪元素缺失：' + q(data.containerAfter));
            assert(parseFloat(data.ballRing) > 0, '回合滑轨金环未渲染：' + q(data.ballRing));
            assert(data.fx && data.fx.game, '战局页未识别为游戏场景（粒子数应更低）：' + q(data.fx));
            await shot('07-parchment-game.png');
            return '数值跳动 / 回合脉冲 / 面板入场 / 角饰均生效';
        });

        await check('H1 紧凑模式：H 开关 / 各功能区收紧 / 地图扩大 / 持久化', async () => {
            if (await evalJS(`game.isPreparationPhase`)) {
                // 放两个单位再进战斗，避免空场开局导致地图/结算状态异常
                await evalJS(`(() => {
                    const bm = game.buildingManager;
                    if (bm && bm.placeDeploymentUnit) {
                        bm.placeDeploymentUnit(10, 8, 'ballista', 1);
                        bm.placeDeploymentUnit(10, 36, 'sword_warrior', 2);
                    }
                    return true;
                })()`);
                await sleep(300);
                await placeLocalBanner(1);
                await evalJS(`(() => { const b = document.getElementById('slider-ball'); b.click(); return true; })()`);
                await waitFor(async () => (await evalJS('game.preparationPhasePlayer === 2 && game.isPreparationPhase')), 8000, 'H1 轮到 P2 布阵');
                await placeLocalBanner(2);
                await sleep(200);
                await evalJS(`(() => { const b = document.getElementById('slider-ball'); b.click(); return true; })()`);
                await waitFor(async () => await evalJS(`!game.isPreparationPhase && game.playerManager.currentPlayerId === 1`), 15000, '进入战斗');
                await sleep(700);
            }
            const measure = () => evalJS(`(() => {
                const r = s => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1) }; };
                const top = r('.top-bar'), map = r('.game-container'), left = r('.left-panel'), right = r('.right-panel');
                const unit = r('.unit-info-container'), cards = r('.cards-section'), status = r('.status-section'), building = r('.building-panel');
                return {
                    compact: document.documentElement.classList.contains('compact-mode'),
                    top, map, left, right, unit, cards, status, building,
                    vw: window.innerWidth, vh: window.innerHeight,
                    btnActive: (() => { const b = document.getElementById('compact-toggle-button'); return !!(b && b.classList.contains('active')); })(),
                    stored: localStorage.getItem('wp.compactMode'),
                    styleOpen: document.getElementById('style-panel').classList.contains('open')
                };
            })()`);
            const pressKey = async (key, shift) => {
                await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: 'KeyH', shiftKey: ${!!shift}, bubbles: true })); true`);
                await sleep(420);
            };
            if (await evalJS(`!!(window.CompactMode && window.CompactMode.isOn())`)) {
                await evalJS(`window.CompactMode.set(false, { silent: true }); true`);
                await sleep(300);
            }
            const before = await measure();
            assert(before.compact === false, '紧凑模式初始应为关闭');
            assert(before.top && before.map && before.right, '找不到布局元素：' + q(before));

            await pressKey('h', false);
            const after = await measure();
            await shot('08-compact.png');

            assert(after.compact === true && after.btnActive === true, '按 H 未开启紧凑模式：' + q({ c: after.compact, b: after.btnActive }));
            assert(after.stored === '1', '紧凑模式未写入 localStorage：' + q(after.stored));
            assert(!after.styleOpen, '按 H 不应打开显示样式选项卡');
            assert(after.top.h < before.top.h - 4, '顶栏未变矮：' + before.top.h + '→' + after.top.h);
            assert(after.map.h > before.map.h + 20, '地图高度未明显增加：' + before.map.h + '→' + after.map.h);
            assert(after.map.w > before.map.w + 4, '地图宽度未增加：' + before.map.w + '→' + after.map.w);
            assert(after.map.bottom > before.map.bottom + 15, '底部空白未被地图利用：' + before.map.bottom + '→' + after.map.bottom);
            const gapBeforeTop = before.map.y - before.top.bottom;
            const gapAfterTop = after.map.y - after.top.bottom;
            const gapBeforeLeft = before.map.x - before.left.right;
            const gapAfterLeft = after.map.x - after.left.right;
            const gapBeforeRight = before.right.x - before.map.right;
            const gapAfterRight = after.right.x - after.map.right;
            assert(gapAfterTop < gapBeforeTop - 2, '顶栏与地图间距未收紧：' + gapBeforeTop + '→' + gapAfterTop);
            assert(gapAfterLeft <= 4 && gapAfterLeft < gapBeforeLeft, '左栏与地图间距未收紧：' + gapBeforeLeft + '→' + gapAfterLeft);
            assert(gapAfterRight <= 4 && gapAfterRight < gapBeforeRight, '右侧面板与地图间距未收紧：' + gapBeforeRight + '→' + gapAfterRight);
            assert(after.right.w < before.right.w, '右侧面板未收窄：' + before.right.w + '→' + after.right.w);
            assert(after.unit && after.unit.x >= after.left.x - 1 && after.unit.right <= after.left.right + 1, '单位信息区超出左栏');
            assert(after.cards && after.building && after.cards.x >= after.building.right, '建筑/卡牌区重叠');
            assert(after.unit.h < before.unit.h, '单位信息区未压紧：' + before.unit.h + '→' + after.unit.h);

            // 再次按 H 关闭（并验证按钮/持久化）
            await pressKey('h', false);
            const off = await measure();
            assert(off.compact === false && off.btnActive === false && off.stored === '0', '再按 H 未关闭紧凑模式：' + q(off));
            assert(Math.abs(off.map.h - before.map.h) < 2, '关闭后地图高度未恢复：' + before.map.h + '→' + off.map.h);

            // 顶栏按钮也能切换
            await evalJS(`document.getElementById('compact-toggle-button').click(); true`);
            await sleep(350);
            assert(await evalJS(`window.CompactMode.isOn()`), '顶栏「紧凑」按钮未能开启');
            await evalJS(`document.getElementById('compact-toggle-button').click(); true`);
            await sleep(350);
            assert(!(await evalJS(`window.CompactMode.isOn()`)), '顶栏「紧凑」按钮未能关闭');

            // Shift+H 仍打开显示样式面板，且不改变紧凑状态
            await pressKey('H', true);
            const styleCheck = await evalJS(`({ open: document.getElementById('style-panel').classList.contains('open'), compact: window.CompactMode.isOn() })`);
            assert(styleCheck.open && !styleCheck.compact, 'Shift+H 应只打开显示样式面板：' + q(styleCheck));
            await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); true`);
            await sleep(200);
            assert(!(await evalJS(`document.getElementById('style-panel').classList.contains('open')`)), 'Esc 未关闭显示样式面板');
            return '顶栏 ' + before.top.h + '→' + after.top.h + ' / 地图高 ' + before.map.h + '→' + after.map.h + ' / 左/右间距收紧 / 持久化与按钮正常';
        });

        await check('J1 开发者权限：入口仅开发者可见 / 门禁 403 / 可设置其他账号为开发者', async () => {
            const secondUsername = 'vis_member_' + Date.now().toString(36);
            const regRes = await fetch(base + '/api/accounts/register', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: secondUsername, password: 'member-pass-123', displayName: '普通成员' })
            });
            const regData = await regRes.json();
            assert(regRes.status === 201 && regData.ok && regData.account && regData.account.isDeveloper === false,
                '注册普通成员失败：' + q(regData));
            const secondToken = regData.token;

            // 1) 游客：开始菜单不显示开发者入口
            await goto(base + '/start.html');
            const guest = await evalJS(`(() => ({
                devClass: document.documentElement.classList.contains('developer-account'),
                buttons: [...document.querySelectorAll('[data-developer-only]')].map(b => ({ id: b.id, display: getComputedStyle(b).display, w: b.offsetWidth }))
            }))()`);
            assert(!guest.devClass, '游客不应带 developer-account 类');
            assert(['campaign-editor-btn','formation-editor-btn','developer-test-preset'].every(id => guest.buttons.some(b => b.id === id)) && guest.buttons.every(b => b.display === 'none' && b.w === 0),
                '游客仍能看到开发者入口：' + q(guest.buttons));

            // 2) 游客直接访问开发者页面 → 403 引导页
            await goto(base + '/formation_editor/index.html');
            const gate = await evalJS(`({ text: document.body.innerText.slice(0, 400), hasLogin: !!document.querySelector('a[href*="login=1"]') })`);
            assert(/需要开发者权限/.test(gate.text), '游客未看到开发者门禁页：' + q(gate.text));
            assert(gate.hasLogin, '门禁页缺少开发者登录入口');
            await shot('09-dev-gate.png');

            // 3) 登录开发者账号：入口出现
            await goto(base + '/start.html');
            await evalJS(`window.AccountPanel.open(); true`);
            await evalJS(`(() => {
                document.getElementById('ap-username').value = ${q(firstUiAccount)};
                document.getElementById('ap-password').value = 'pass-123456';
                document.getElementById('ap-login').click();
                return true;
            })()`);
            await waitFor(async () => await evalJS(`(() => {
                const a = window.AccountPanel.getAccount();
                return !!(a && a.isDeveloper && document.documentElement.classList.contains('developer-account'));
            })()`), 15000, '开发者登录并显示入口');
            const devView = await evalJS(`(() => ({
                account: window.AccountPanel.getAccount(),
                buttons: [...document.querySelectorAll('[data-developer-only]')].map(b => ({ id: b.id, display: getComputedStyle(b).display, w: b.offsetWidth }))
            }))()`);
            assert(devView.account && devView.account.username === firstUiAccount && devView.account.isDeveloper === true, '开发者账号状态不对');
            assert(['campaign-editor-btn','formation-editor-btn','developer-test-preset'].every(id => devView.buttons.some(b => b.id === id)) && devView.buttons.every(b => b.display !== 'none' && (b.id === 'developer-test-preset' || b.w > 0)), '开发者看不到入口：' + q(devView.buttons));

            // 4) 账号面板 → 开发者管理：列出账号并授权/取消普通成员
            await evalJS(`window.AccountPanel.open(); true`);
            await waitFor(async () => await evalJS(`document.querySelectorAll('#ap-dev-list .ap-dev-row').length >= 2`), 12000, '开发者账号列表');
            const devPanel = await evalJS(`(() => ({
                visible: !document.getElementById('ap-dev-section').hidden,
                selfDisabled: [...document.querySelectorAll('#ap-dev-list .ap-dev-row')].some(r => r.dataset.username === ${q(firstUiAccount)} && r.querySelector('.ap-dev-toggle').disabled)
            }))()`);
            assert(devPanel.visible && devPanel.selfDisabled, '开发者管理区/当前账号保护异常：' + q(devPanel));
            await shot('09-developer-panel.png');

            const clickMemberToggle = async (label) => {
                let last = null;
                // 列表可能被 openModal/refreshDevUI 的并发刷新替换，短暂重试到按钮可点
                for (let attempt = 0; attempt < 12; attempt++) {
                    last = await evalJS(`(() => {
                        const rows = [...document.querySelectorAll('#ap-dev-list .ap-dev-row')];
                        const debug = rows.map(r => {
                            const b = r.querySelector('.ap-dev-toggle');
                            return { u: r.dataset.username, btn: !!b, disabled: b ? b.disabled : null, next: b ? b.dataset.next : null };
                        });
                        const row = rows.find(r => r.dataset.username === ${q(secondUsername)});
                        if (!row) return { ok: false, why: 'no row', debug };
                        const b = row.querySelector('.ap-dev-toggle');
                        if (!b) return { ok: false, why: 'no btn', debug };
                        if (b.disabled) return { ok: false, why: 'disabled', debug };
                        b.click(); return { ok: true, debug };
                    })()`);
                    if (last && last.ok) return true;
                    await sleep(250);
                }
                assert(false, (label || '授权') + '按钮不可点击：' + q(last));
                return false;
            };
            const memberIsDev = async () => {
                const login = await fetch(base + '/api/accounts/login', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username: secondUsername, password: 'member-pass-123' })
                }).then(r => r.json());
                const me = await fetch(base + '/api/accounts/me', { headers: { Authorization: 'Bearer ' + (login.token || secondToken) } }).then(r => r.json());
                return me.account && me.account.isDeveloper === true;
            };
            await clickMemberToggle('设开发者');
            await waitFor(async () => await evalJS(`(() => {
                const row = [...document.querySelectorAll('#ap-dev-list .ap-dev-row')].find(r => r.dataset.username === ${q(secondUsername)});
                return !!(row && row.querySelector('.ap-dev-toggle').dataset.next === '0');
            })()`), 10000, '授权按钮状态更新');
            assert(await memberIsDev(), '开发者管理 UI 授权后服务端未生效');
            await clickMemberToggle('取消开发者');
            await waitFor(async () => await evalJS(`(() => {
                const row = [...document.querySelectorAll('#ap-dev-list .ap-dev-row')].find(r => r.dataset.username === ${q(secondUsername)});
                return !!(row && row.querySelector('.ap-dev-toggle').dataset.next === '1');
            })()`), 10000, '取消按钮状态更新');
            assert(!(await memberIsDev()), '开发者管理 UI 取消后服务端未生效');

            // 5) 开发者可进入受保护页面（普通成员 403 由 account_api_test.js 覆盖）
            const devPage = await evalJS(`fetch('/formation_editor/index.html').then(r => r.status)`);
            assert(devPage === 200, '开发者 fetch 阵型标注器应 200，实际 ' + devPage);
            await evalJS(`window.AccountPanel.open(); true`);
            await sleep(300);
            await goto(base + '/start.html');
            await waitFor(async () => await evalJS(`!!document.querySelector('#ap-bar .ap-name')`), 10000, '刷新后 Cookie 会话恢复');
            assert(await evalJS(`document.documentElement.classList.contains('developer-account')`), '刷新后开发者入口未恢复');

            // 6) 门禁页「使用开发者账号登录」→ 登录后自动回到原页面（next 重定向）
            await evalJS(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === '退出'); if (b) b.click(); return true; })()`);
            await waitFor(async () => await evalJS(`!window.AccountPanel.getAccount()`), 8000, '退出开发者账号');
            await goto(base + '/start.html?login=1&next=' + encodeURIComponent('/formation_editor/index.html'));
            await waitFor(async () => await evalJS(`!document.getElementById('ap-modal').hidden`), 8000, '门禁链接自动打开登录面板');
            await evalJS(`(() => {
                document.getElementById('ap-username').value = ${q(firstUiAccount)};
                document.getElementById('ap-password').value = 'pass-123456';
                document.getElementById('ap-login').click();
                return true;
            })()`);
            await waitFor(async () => (await evalJS(`location.pathname`)) === '/formation_editor/index.html', 15000, '登录后回到阵型标注器');
            const editorTitle = await evalJS(`document.body.innerText.slice(0, 200)`);
            assert(/阵型/.test(editorTitle), '登录后没有进入阵型标注器：' + q(editorTitle));
            return '普通成员入口隐藏 / 门禁 403 / 开发者面板授权与取消生效 / Cookie 会话恢复';
        });

        await check('K1 热座投降：胜利遮罩显示并自动返回主菜单', async () => {
            await goto(base + '/start.html');
            await clickText('热座对战');
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'index.html');
            await waitGame('typeof game !== "undefined"', 'game 初始化');
            await clickText('进入选卡');
            await passLoadoutHotseat();
            try {
                await waitFor(async () => await evalJS(`typeof game !== 'undefined' && game.gameMode === 'deployment' && game.isPreparationPhase`), 10000, '布阵局');
            } catch (_) {
                await evalJS(`(() => { const b = document.getElementById('deployment-mode-btn'); if (b) b.click(); return true; })()`);
                await waitGame('game.gameMode === "deployment" && game.isPreparationPhase', '布阵局');
            }
            const before = await evalJS(`(() => { window.__confirmBefore = window.confirm; window.confirm = () => true; return { path: location.pathname, active: game.gameActive }; })()`);
            assert(before.path === '/index.html' && before.active === true, '投降前对局状态异常：' + q(before));
            await evalJS(`document.getElementById('surrender-button').click(); true`);
            const overlay = await waitFor(async () => {
                const info = await evalJS(`(() => {
                    const el = document.querySelector('.victory-overlay');
                    return el ? { text: el.innerText, title: (el.querySelector('.victory-title') || {}).textContent || '', timer: (el.querySelector('.victory-timer') || {}).textContent || '' } : null;
                })()`);
                return info;
            }, 5000, '胜利遮罩出现');
            assert(/获胜/.test(overlay.title), '投降后胜利遮罩标题不对：' + q(overlay));
            assert(/自动返回主菜单/.test(overlay.timer), '胜利遮罩缺少自动返回提示：' + q(overlay));
            await waitFor(async () => (await evalJS(`location.pathname`)) === '/start.html', 9000, '投降后自动返回主菜单');
            await evalJS(`(() => { if (window.__confirmBefore) window.confirm = window.__confirmBefore; return true; })()`);
            return '投降 → 玩家' + (overlay.title.includes('1') ? '1' : '2') + '获胜遮罩 → 5 秒后自动回主菜单';
        });

        await check('F1 全程无未捕获异常 / console.error', async () => {
            assert(consoleErrors.length === 0, '发现 ' + consoleErrors.length + ' 条：' + consoleErrors.slice(0, 3).join(' | '));
            return '0 条';
        });

        await shot('05-final.png');
        console.log('\n截图目录：' + ART);
    } catch (err) {
        console.error('\n环境/脚本错误：' + err.stack);
        process.exitCode = 2;
    } finally {
        try { cdp && cdp.close(); } catch (_) {}
        try { edge && edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
        await sleep(500);
        if (!process.exitCode) {
            const fail = results.filter(r => !r.ok);
            console.log('\n' + '='.repeat(50));
            console.log('可见浏览器结果: ' + results.filter(r => r.ok).length + ' 通过 / ' + fail.length + ' 失败');
            process.exitCode = fail.length ? 1 : 0;
        }
    }
})();
