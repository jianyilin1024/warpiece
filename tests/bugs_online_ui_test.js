#!/usr/bin/env node
/**
 * fullstack_online_visible_test.js — 两个可见 Edge 窗口的在线对战 E2E
 *
 * 覆盖：
 *  - 两个独立账号（loopback 注册，不占真实公网 IP 配额）
 *  - 在线大厅：建房 / 列表 / 加入房间
 *  - 双方同时布阵 + 双方准备 → P1 先手
 *  - 双方各自结束回合 → 当前玩家同步
 *  - 全程无未捕获异常 / console.error
 *
 * 用法：node tests/fullstack_online_visible_test.js
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const { placeOnlineBanner } = require('./_e2e_prep_helpers');

const ROOT = path.resolve(__dirname, '..');
const ART = path.join(ROOT, '.out', 'qa', 'visible-2026-12-10');
fs.mkdirSync(ART, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer(); s.on('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}
async function waitFor(fn, timeout = 25000, label = '条件') {
    const end = Date.now() + timeout; let last = null;
    while (Date.now() < end) {
        try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
        await sleep(180);
    }
    throw new Error('超时：' + label + (last ? ' / ' + last.message : ''));
}
function findEdge() {
    const cs = [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ];
    return cs.find(p => p && fs.existsSync(p)) || null;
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
    on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
    close() { try { this.ws.close(); } catch (_) {} }
}

const results = [];
async function check(name, fn) {
    try {
        const d = await fn();
        results.push({ name, ok: true, detail: d || '' });
        console.log('  OK    ' + name + (d ? '  — ' + d : ''));
    } catch (err) {
        results.push({ name, ok: false, detail: err.message });
        console.log('  FAIL  ' + name + '  — ' + err.message);
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { return JSON.stringify(v); }

class Client {
    constructor(cdp, name) {
        this.cdp = cdp; this.name = name; this.errors = [];
        this.eval = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) {
                throw new Error(this.name + ' 页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
            }
            return r.result.value;
        };
        cdp.on('Runtime.consoleAPICalled', p => {
            if (p.type === 'error') this.errors.push((p.args || []).map(a => a.value || a.description || '').join(' '));
        });
        cdp.on('Runtime.exceptionThrown', p => {
            this.errors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)));
        });
    }
    async goto(url) {
        await this.cdp.send('Page.navigate', { url });
        await waitFor(async () => (await this.eval('document.readyState')) === 'complete', 25000, this.name + ' 页面');
        await sleep(450);
    }
    async clickText(text) {
        const ok = await this.eval(`(() => {
            const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes(${q(text)}));
            if (!b) return false; b.click(); return true;
        })()`);
        assert(ok, this.name + ' 找不到按钮：' + text);
        await sleep(350);
    }
    async waitGame(cond, label) {
        await waitFor(async () => await this.eval(`(() => { try { return typeof game !== 'undefined' && !!(${cond}); } catch (e) { return false; } })()`), 25000, this.name + ' / ' + label);
        await sleep(400);
    }
    async shot(name) {
        const r = await this.cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(ART, this.name + '-' + name), Buffer.from(r.data, 'base64'));
    }
}

(async () => {
    const edgePath = findEdge();
    if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-online-qa-'));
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
    const logs = [];
    server.stdout.on('data', d => logs.push(String(d)));
    server.stderr.on('data', d => logs.push(String(d)));

    const edges = [], clients = [];
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        const suffix = Date.now().toString(36);
        const users = [
            { username: 'vis_host_' + suffix, password: 'pass-123456', displayName: '可见房主' },
            { username: 'vis_guest_' + suffix, password: 'pass-123456', displayName: '可见客人' }
        ];
        for (const u of users) {
            const r = await fetch(base + '/api/accounts/register', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(u)
            });
            const data = await r.json();
            assert(data.ok && data.token, '注册失败：' + q(data));
            u.token = data.token; u.account = data.account;
        }

        for (let i = 0; i < 2; i++) {
            const debugPort = await freePort();
            const profile = path.join(tmp, 'edge-' + i);
            const edge = spawn(edgePath, [
                '--disable-gpu', '--no-first-run', '--disable-extensions',
                '--user-data-dir=' + profile, '--remote-debugging-port=' + debugPort,
                '--window-size=1200,900', 'about:blank'
            ], { stdio: 'ignore' });
            edges.push(edge);
            const target = await waitFor(async () => {
                const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
                return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
            }, 20000, 'Edge' + i);
            const cdp = await CDP.connect(target.webSocketDebuggerUrl);
            await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
            clients.push(new Client(cdp, i === 0 ? 'host' : 'guest'));
        }
        const [host, guest] = clients;
        async function installUiClick(c) {
            await c.eval(`window.__uiClickCell = function(row, col, opts) {
                opts = opts || {};
                const cell = document.querySelector('.cell[data-row="' + row + '"][data-col="' + col + '"]');
                if (!cell) return { error: 'missing cell' };
                const r = cell.getBoundingClientRect();
                const sx = r.left + r.width / 2, sy = r.top + r.height / 2;
                const ex = sx + (opts.dx || 0), ey = sy + (opts.dy || 0);
                const ctrl = !!opts.ctrl;
                const mk = (type, x, y, extra) => new MouseEvent(type, Object.assign({ bubbles: true, cancelable: true, view: window, button: 0, buttons: type === 'mousedown' || type === 'mousemove' ? 1 : 0, clientX: x, clientY: y, ctrlKey: ctrl }, extra || {}));
                cell.dispatchEvent(mk('mousedown', sx, sy));
                if (opts.drag) {
                    document.dispatchEvent(mk('mousemove', sx + 10, sy + 5));
                    document.dispatchEvent(mk('mousemove', ex, ey));
                }
                document.dispatchEvent(mk('mouseup', ex, ey));
                if (opts.click !== false) cell.dispatchEvent(mk('click', ex, ey, { ctrlKey: !!opts.clickCtrl }));
                return true;
            }; true`);
        }
        const uiClick = (c, row, col, opts = {}) => c.eval(`window.__uiClickCell(${row}, ${col}, ${q(opts)})`);

        console.log('\n可见浏览器在线对战 E2E（两个独立 Edge 窗口）');
        console.log('='.repeat(50));
        console.log('临时数据: ' + tmp + '\n');

        await check('O1 两个独立账号登录态注入 + 在线大厅可进入', async () => {
            for (let i = 0; i < 2; i++) {
                const c = clients[i];
                await c.goto(base + '/start.html');
                await c.eval(`(() => { localStorage.setItem('warpiece.account.token', ${q(users[i].token)}); localStorage.setItem('warpiece.account.profile', JSON.stringify(${q(users[i].account)})); return true; })()`);
                await c.goto(base + '/start.html');
                await c.clickText('在线对战');
                await waitFor(async () => (await c.eval('document.getElementById("lobby-screen") && getComputedStyle(document.getElementById("lobby-screen")).display !== "none"')), 10000, c.name + ' 大厅');
            }
            return 'host/guest 均已进入大厅';
        });

        let roomId = null;
        await check('O2 建房 + 房间列表 + 加入房间', async () => {
            await host.eval(`(() => {
                const s = document.getElementById('room-map-select');
                if (s) s.value = '完全平原.json';
                const r = [...document.querySelectorAll('input[name="room-mode"]')].find(x => x.value === 'deployment');
                if (r) r.checked = true;
                return true;
            })()`);
            await host.clickText('创建房间');
            roomId = await waitFor(async () => {
                const txt = await host.eval('document.getElementById("waiting-room-info").innerText');
                const m = txt && txt.match(/房间号:\s*([A-Z0-9]+)/i);
                return m ? m[1] : null;
            }, 15000, '房间号');
            await guest.eval(`(() => { if (document.getElementById('lobby-room-list-panel')) document.getElementById('lobby-room-list-panel').style.display = 'flex'; return true; })()`);
            const joined = await waitFor(async () => {
                return await guest.eval(`(() => {
                    const btn = [...document.querySelectorAll('.room-join-btn')].find(b => b.dataset.roomId === ${q(roomId)});
                    if (!btn) return false; btn.click(); return true;
                })()`);
            }, 15000, '客人看到房间并点击加入');
            assert(joined, '客人加入失败');
            await waitFor(async () => {
                const h = await host.eval('location.pathname');
                const g = await guest.eval('location.pathname');
                return h === '/index.html' && g === '/index.html';
            }, 30000, '双方进入对局页');
            return '房间 ' + roomId;
        });

        await check('O3 双方同时布阵 + 准备 → P1 先手', async () => {
            await host.waitGame('game.isOnlineMode && game.isPreparationPhase', 'host 布阵');
            await guest.waitGame('game.isOnlineMode && game.isPreparationPhase', 'guest 布阵');
            const hostId = await host.eval('game.onlinePlayerId');
            const guestId = await guest.eval('game.onlinePlayerId');
            assert(hostId === 1 && guestId === 2, '玩家号不对：' + hostId + '/' + guestId);
            // 先在 P2 右半区找到可放的“目标平民”，再把 P1 骑兵放到同一行、目标左侧 3~10 格的己方半区。
            const gt = await guest.eval(`(() => {
                const g = game;
                for (let r = 5; r < g.gridSizeY - 3; r++) for (let c = Math.floor(g.gridSizeX / 2); c < g.gridSizeX - 4; c++) {
                    if (g.grid[r][c]) continue;
                    const p = g.buildingManager.placeDeploymentUnit(r, c, 'sword_warrior', 2);
                    if (p) return { id: p.id, type: p.type, row: p.row, col: p.col, sim: g.simultaneousPreparation, me: g.onlinePlayerId };
                }
                return null;
            })()`);
            assert(gt && gt.id, 'P2 目标平民布阵失败：' + q(gt));
            const gSecond = await guest.eval(`(() => {
                const g = game;
                for (let r = 5; r < g.gridSizeY - 3; r++) for (let c = Math.floor(g.gridSizeX / 2); c < g.gridSizeX - 2; c++) {
                    if (g.grid[r][c]) continue;
                    const p = g.buildingManager.placeDeploymentUnit(r, c, 'axe_warrior', 2);
                    if (p) return { id: p.id, type: p.type, row: p.row, col: p.col };
                }
                return null;
            })()`);
            assert(gSecond && gSecond.id, 'P2 第二单位布阵失败：' + q(gSecond));
            const hp = await host.eval(`(() => {
                const g = game, tr = ${gt.row}, tc = ${gt.col}, mid = Math.floor(g.gridSizeX / 2);
                const out = [];
                let cav = null;
                for (let c = Math.min(mid - 1, tc - 1); c >= Math.max(0, tc - 10); c--) {
                    if (g.grid[tr][c]) continue;
                    const p = g.buildingManager.placeDeploymentUnit(tr, c, 'cavalry', 1);
                    if (p) { cav = p; break; }
                }
                if (!cav) return { error: 'no cav cell', tr, tc };
                out.push({ id: cav.id, type: cav.type, row: cav.row, col: cav.col });
                for (const type of ['shield_bearer', 'sword_warrior']) {
                    let done = false;
                    for (let r = 5; r < g.gridSizeY - 3 && !done; r++) for (let c = 1; c < mid - 1 && !done; c++) {
                        if (g.grid[r][c]) continue;
                        if (Math.abs(r - tr) <= 1 && Math.abs(c - cav.col) <= 1) continue;
                        const p = g.buildingManager.placeDeploymentUnit(r, c, type, 1);
                        if (p) { out.push({ id: p.id, type: p.type, row: p.row, col: p.col }); done = true; }
                    }
                    if (!done) return { error: 'cannot place ' + type };
                }
                return out;
            })()`);
            assert(Array.isArray(hp) && hp.every(x => x && x.id), 'P1 布阵失败：' + q(hp));
            const gp = [gt, gSecond];
            const hostCav = hp.find(x => x.type === 'cavalry');
            const hostShield = hp.find(x => x.type === 'shield_bearer');
            const hostSword = hp.find(x => x.type === 'sword_warrior');
            globalThis.__layout = { targetId: gt.id, targetRow: gt.row, targetCol: gt.col, cavRow: hostCav.row, cavCol: hostCav.col, shieldRow: hostShield.row, shieldCol: hostShield.col, swordRow: hostSword.row, swordCol: hostSword.col };
            globalThis.__placed = { host: hp, guest: gp };
            await sleep(500);
            // 2026-12-23 军旗机制：结束准备前必须先放置己方军旗
            await placeOnlineBanner(host, 1);
            await placeOnlineBanner(guest, 2);
            await waitFor(async () => (await host.eval('!!game.fortificationManager.getBanner(1) && !!game.fortificationManager.getBanner(2)')), 12000, 'host 看到双方军旗');
            await waitFor(async () => (await guest.eval('!!game.fortificationManager.getBanner(1) && !!game.fortificationManager.getBanner(2)')), 12000, 'guest 看到双方军旗');
            await host.eval('document.getElementById("online-prep-ready-btn").click(); true');
            await guest.eval('document.getElementById("online-prep-ready-btn").click(); true');
            await waitFor(async () => (await host.eval('!game.isPreparationPhase && game.playerManager.currentPlayerId === 1')), 20000, 'host 进入战斗');
            await waitFor(async () => (await guest.eval('!game.isPreparationPhase && game.playerManager.currentPlayerId === 1')), 20000, 'guest 进入战斗');
            const guestState = await guest.eval(`(() => ({
                p1: game.playerManager.players[1].units.filter(u => !u.isDead).length,
                p2: game.playerManager.players[2].units.filter(u => !u.isDead).length,
                active: game.gameActive,
                authPieces: game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && game.lastAuthoritySnapshot.save.pieces
                    ? game.lastAuthoritySnapshot.save.pieces.map(p => ({ id: p.id, player: p.player, row: p.row, col: p.col })) : null
            }))()`);
            assert(guestState.active, 'guest 进入战斗后 gameActive 应为 true：' + q(guestState));
            assert(guestState.p2 >= 1, 'guest 自己单位不见了：' + q(guestState));
            const hostState = await host.eval(`(() => ({
                p1: game.playerManager.players[1].units.filter(u => !u.isDead).length,
                p2: game.playerManager.players[2].units.filter(u => !u.isDead).length,
                active: game.gameActive,
                authPieces: game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && game.lastAuthoritySnapshot.save.pieces
                    ? game.lastAuthoritySnapshot.save.pieces.map(p => ({ id: p.id, player: p.player, row: p.row, col: p.col })) : null
            }))()`);
            assert(hostState.active, '进入战斗后 gameActive 应为 true：' + q(hostState));
            assert(hostState.p1 >= 1, 'host 自己单位不见了：' + q(hostState));
            await host.shot('online-battle-host.png');
            await guest.shot('online-battle-guest.png');
            return 'P1 先手 / host单位 ' + q(hostState) + ' / guest单位 ' + q(guestState);
        });

        await check('O3B 在线开战后：布阵 UI/模式/按钮清理、滑轨 title 清空；点击与 Ctrl 拖图均不能再放子', async () => {
            await installUiClick(host); await installUiClick(guest);
            const readUi = async c => c.eval(`(() => { const g = game, b = g.buildingManager; const btns = Array.from(document.querySelectorAll('#building-panel-content .deploy-unit-button')); return { prep: g.isPreparationPhase, buildingMode: b.buildingMode, deleteMode: b.deleteMode, btnCount: btns.length, disabled: btns.filter(x => x.disabled).length, title: document.getElementById('slider-ball').title, prepDisplay: getComputedStyle(document.getElementById('preparation-phase-ui')).display, prepHelper: document.getElementById('preparation-skip-button') ? getComputedStyle(document.getElementById('preparation-skip-button')).display : 'none' }; })()`);
            const hu = await readUi(host), gu = await readUi(guest);
            for (const [name, u] of [['host', hu], ['guest', gu]]) {
                assert(u.prep === false && u.buildingMode === false && u.deleteMode === false && u.btnCount > 0 && u.disabled === u.btnCount, name + ' 开战后布阵模式/按钮未清理：' + q(u));
                assert(u.title === '' && u.prepDisplay === 'none', name + ' 开战后滑轨 title/准备面板残留：' + q(u));
            }
            const before = await host.eval(`({ u: game.playerManager.players[1].units.length, g: game.playerManager.getGold(1), ug: game.playerManager.players[2].units.length, gg: game.playerManager.getGold(2) })`);
            await uiClick(host, 12, 12, {});
            await sleep(150);
            await uiClick(host, 12, 14, { ctrl: true, drag: true, dx: 28, dy: 12, clickCtrl: false });
            await sleep(300);
            const after = await host.eval(`({ u: game.playerManager.players[1].units.length, g: game.playerManager.getGold(1), ug: game.playerManager.players[2].units.length, gg: game.playerManager.getGold(2), mode: game.buildingManager.buildingMode })`);
            assert(after.u === before.u && after.g === before.g && after.ug === before.ug && after.gg === before.gg && after.mode === false, 'O3B 开战后点击/拖图仍放子：' + q({ before, after }));
            return 'host/guest 按钮 ' + hu.disabled + '/' + hu.btnCount + ' 禁用，mode=false，title 空；点击+拖图 0 新增';
        });

        await check('O3C 在线权威：多选含盾兵无报错；盾兵立盾 + 轻骑兵切骑射 + 远程攻击经服务器确认', async () => {
            // 在线布阵：客户端先乐观生成 id，服务端 prepPlace 会独立生成权威 id；进入战斗后必须按坐标取最新 id
            const L = globalThis.__layout;
            const liveIds = await host.eval(`(() => { const g = game; const at = (r, c) => g.grid[r] && g.grid[r][c]; return { shieldId: at(${L.shieldRow}, ${L.shieldCol}) && at(${L.shieldRow}, ${L.shieldCol}).id, swordId: at(${L.swordRow}, ${L.swordCol}) && at(${L.swordRow}, ${L.swordCol}).id, cavId: at(${L.cavRow}, ${L.cavCol}) && at(${L.cavRow}, ${L.cavCol}).id, targetId: at(${L.targetRow}, ${L.targetCol}) && at(${L.targetRow}, ${L.targetCol}).id }; })()`);
            assert(liveIds.shieldId && liveIds.swordId && liveIds.cavId && liveIds.targetId, 'O3C 战斗后按坐标找不到权威单位 id：' + q(liveIds));
            const shieldId = liveIds.shieldId, cavId = liveIds.cavId, targetId = liveIds.targetId;
            globalThis.__combatIds = liveIds;
            const errsBefore = host.errors.length;
            // 多选含盾兵：之前会抛 manager.showAttackIndicators is not a function
            const batch = await host.eval(`(() => { const g = game; const s = g.grid[${globalThis.__layout.shieldRow}] && g.grid[${globalThis.__layout.shieldRow}][${globalThis.__layout.shieldCol}], sw = g.grid[${globalThis.__layout.swordRow}] && g.grid[${globalThis.__layout.swordRow}][${globalThis.__layout.swordCol}]; if (!s || !sw) return { error: 'missing units' }; try { g.selectionManager.batchSelect([s, sw]); } catch (e) { return { error: e.message }; } const n = g.selectedPieces.length; g.selectionManager.clearSelection(); return { ok: true, n }; })()`);
            await sleep(180);
            assert(batch.ok && batch.n === 2 && host.errors.length === errsBefore, 'O3C 多选含盾兵抛异常：' + q({ batch, errs: host.errors.slice(-3) }));

            // 盾兵立盾（真实键盘空格处理路径）
            await host.eval(`(() => { const g = game, s = g.unitRegistry.getById(${q(shieldId)}); g.selectionManager.selectPiece(s.row, s.col, s.id); return true; })()`);
            await host.eval(`game.keyboardHandler.handleSpaceKey(); true`);
            await waitFor(async () => await host.eval(`(() => { const s = game.unitRegistry.getById(${q(shieldId)}); const ss = game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && game.lastAuthoritySnapshot.save.pieces; const a = ss && ss.find(p => p.id === ${q(shieldId)}); return !!(s && s.shieldMode === 'erected' && a && a.shieldMode === 'erected' && a.shield && a.shield.health === 16); })()`), 9000, '盾兵立盾经权威快照确认');
            const shieldSnap = await host.eval(`(() => { const g = game, s = g.unitRegistry.getById(${q(shieldId)}); const a = g.lastAuthoritySnapshot.save.pieces.find(p => p.id === ${q(shieldId)}); return { localMode: s.shieldMode, localHp: s.shield && s.shield.health, authMode: a.shieldMode, authHp: a.shield && a.shield.health, statuses: Array.from(s.statuses.keys()) }; })()`);

            // 轻骑兵按 S 切骑射：本地乐观 → 服务端 toggleCavalry 接受并快照
            await host.eval(`(() => { const g = game, c = g.unitRegistry.getById(${q(cavId)}); g.selectionManager.selectPiece(c.row, c.col, c.id); return true; })()`);
            await host.eval(`game.keyboardHandler.handleSKey(); true`);
            await waitFor(async () => await host.eval(`(() => { const c = game.unitRegistry.getById(${q(cavId)}); const a = game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && game.lastAuthoritySnapshot.save.pieces.find(p => p.id === ${q(cavId)}); return !!(c && c.cavalryMode === 'archer' && c.attackPower === 6 && a && a.cavalryMode === 'archer' && a.attackPower === 6); })()`), 9000, '轻骑兵骑射模式经权威快照确认');

            // 空格发射：本地按 archer 模式命中，发出 attack 意图，服务端接受不出现“被拒绝”
            const invoke = await host.eval(`(() => { const g = game, c = g.unitRegistry.getById(${q(cavId)}); g.selectionManager.selectPiece(c.row, c.col, c.id); const sel = g.selectionManager.getSelectedUnits().map(p => p.type + ':' + p.id); const apBefore = g.playerManager.getActionPoints(1); const ok = g.keyboardHandler.handleSpaceKey(); return { ok, sel, mode: c.cavalryMode, used: Array.from(g.cavalryManager.usedThisTurn), dir: c.direction, power: c.attackPower, apBefore, ap: g.playerManager.getActionPoints(1) }; })()`);
            const beforeAtk = await host.eval(`(() => { const g = game; const t = g.grid[${globalThis.__layout.targetRow}] && g.grid[${globalThis.__layout.targetRow}][${globalThis.__layout.targetCol}]; const c = g.unitRegistry.getById(${q(cavId)}); return { targetVisible: !!t, hp: t && t.health, targetCellId: t && t.id, ap: g.playerManager.getActionPoints(1), gold: g.playerManager.getGold(1), mode: c.cavalryMode, power: c.attackPower }; })()`);
            await sleep(700);
            const dbgAtk = await host.eval(`(() => { const g = game; const t = g.grid[${globalThis.__layout.targetRow}] && g.grid[${globalThis.__layout.targetRow}][${globalThis.__layout.targetCol}]; const c = g.unitRegistry.getById(${q(cavId)}); return { hp: t && t.health, used: Array.from(g.cavalryManager.usedThisTurn), dir: c.direction, mode: c.cavalryMode, ap: g.playerManager.getActionPoints(1), anim: g.cavalryManager.isAnimating, sel: g.selectedPiece, msg: document.getElementById('message').textContent, alive: g.gameActive, op: typeof g.getRecentOperations === 'function' ? g.getRecentOperations(3) : null }; })()`);
            assert(beforeAtk.targetVisible && beforeAtk.hp > 0 && beforeAtk.targetCellId === targetId && beforeAtk.mode === 'archer' && beforeAtk.power === 6, 'O3C P1 视野内找不到 P2 目标/骑射状态不对：' + q({ beforeAtk, targetId }));
            try {
                await waitFor(async () => await host.eval(`(() => { const t = game.grid[${globalThis.__layout.targetRow}] && game.grid[${globalThis.__layout.targetRow}][${globalThis.__layout.targetCol}]; return !!(t && t.health < ${beforeAtk.hp}); })()`), 5000, '骑兵骑射本地命中');
            } catch (e) {
                throw new Error(e.message + '；调试=' + q({ invoke, beforeAtk, dbgAtk }));
            }
            await sleep(1100);
            const afterAtk = await host.eval(`(() => { const g = game; const t = g.grid[${globalThis.__layout.targetRow}] && g.grid[${globalThis.__layout.targetRow}][${globalThis.__layout.targetCol}]; const c = g.unitRegistry.getById(${q(cavId)}); return { hp: t && t.health, isDead: t && t.isDead, ap: g.playerManager.getActionPoints(1), gold: g.playerManager.getGold(1), msg: document.getElementById('message').textContent, failed: typeof g.getRecentFailedOperations === 'function' ? g.getRecentFailedOperations(5).map(x => x.type + ':' + (x.error || '')) : [], intents: g.onlineBattle && g.onlineBattle.recentIntents ? g.onlineBattle.recentIntents.slice(-4).map(x => x.type) : [] }; })()`);
            assert(afterAtk.hp !== null && afterAtk.hp < beforeAtk.hp && !/拒绝/.test(afterAtk.msg), 'O3C 骑射后本地状态/拒绝提示异常：' + q({ beforeAtk, afterAtk }));
            assert(afterAtk.gold === beforeAtk.gold && invoke.apBefore > afterAtk.ap && afterAtk.intents.includes('attack'), 'O3C 骑射 AP/意图记录不对：' + q({ invoke, beforeAtk, afterAtk }));
            globalThis.__combat = { shieldId, cavId, targetId, beforeAtk, afterAtk, shieldSnap };
            return '多选[盾兵+剑士]无异常；盾兵 auth=' + shieldSnap.authMode + '/hp' + shieldSnap.authHp + '；骑兵 archer/power6；目标 HP ' + beforeAtk.hp + '→' + afterAtk.hp + '，intents=' + q(afterAtk.intents);
        });

        await check('O4 双方结束回合，当前玩家同步', async () => {
            const pageInfo = async (c) => {
                try { return await c.eval(`(() => ({
                    path: location.pathname, hasGame: typeof game !== 'undefined',
                    active: typeof game !== 'undefined' ? game.gameActive : null,
                    current: typeof game !== 'undefined' ? game.playerManager.currentPlayerId : null,
                    meta: typeof game !== 'undefined' && game.lastAuthoritySnapshot ? game.lastAuthoritySnapshot.meta : null,
                    body: document.body.innerText.slice(-500)
                }))()`); }
                catch (err) { return { error: err.message }; }
            };
            await host.eval('document.getElementById("slider-ball").click(); true');
            await waitFor(async () => (await guest.eval('typeof game !== "undefined" && game.playerManager.currentPlayerId === 2')), 20000, 'guest 看到轮到 P2');
            // P2 回合：双方（含 P2 自己与等待中的 P1）点击/拖图都不能再放置任何单位/扣金币
            await installUiClick(host); await installUiClick(guest);
            const beforeP2 = {
                host: await host.eval(`({ u1: game.playerManager.players[1].units.length, g1: game.playerManager.getGold(1), u2: game.playerManager.players[2].units.length, g2: game.playerManager.getGold(2), title: document.getElementById('slider-ball').title, mode: game.buildingManager.buildingMode })`),
                guest: await guest.eval(`({ u2: game.playerManager.players[2].units.length, g2: game.playerManager.getGold(2), u1: game.playerManager.players[1].units.length, g1: game.playerManager.getGold(1), title: document.getElementById('slider-ball').title, mode: game.buildingManager.buildingMode })`)
            };
            await uiClick(guest, 12, 36, {});
            await uiClick(guest, 12, 38, { ctrl: true, drag: true, dx: 24, dy: 10, clickCtrl: false });
            await uiClick(host, 12, 12, {});
            await uiClick(host, 12, 14, { ctrl: true, drag: true, dx: 22, dy: 10, clickCtrl: false });
            await sleep(500);
            const afterP2 = {
                host: await host.eval(`({ u1: game.playerManager.players[1].units.length, g1: game.playerManager.getGold(1), u2: game.playerManager.players[2].units.length, g2: game.playerManager.getGold(2), title: document.getElementById('slider-ball').title, mode: game.buildingManager.buildingMode })`),
                guest: await guest.eval(`({ u2: game.playerManager.players[2].units.length, g2: game.playerManager.getGold(2), u1: game.playerManager.players[1].units.length, g1: game.playerManager.getGold(1), title: document.getElementById('slider-ball').title, mode: game.buildingManager.buildingMode })`)
            };
            assert(q(afterP2.host) === q(beforeP2.host) && q(afterP2.guest) === q(beforeP2.guest), 'O4 P2 回合内点击/拖图改变了单位/金币/模式/title：' + q({ beforeP2, afterP2 }));
            await guest.eval('document.getElementById("slider-ball").click(); true');
            await waitFor(async () => (await host.eval('typeof game !== "undefined" && game.playerManager.currentPlayerId === 1')), 20000, 'host 看到轮到 P1 / ' + q(await pageInfo(host)));
            return 'P1→P2（双方点击+Ctrl 拖图 0 放子）→P1';
        });

        await check('O4B 跨回合/权威快照后：盾兵仍立盾、轻骑兵仍骑射、P2 目标血量保持；双方无异常', async () => {
            const { shieldId, cavId, targetId } = globalThis.__combatIds || {};
            const { beforeAtk, afterAtk } = globalThis.__combat || {};
            await sleep(300);
            const persisted = await host.eval(`(() => { const g = game; const s = g.unitRegistry.getById(${q(shieldId)}); const c = g.unitRegistry.getById(${q(cavId)}); const t = g.grid[${globalThis.__layout.targetRow}] && g.grid[${globalThis.__layout.targetRow}][${globalThis.__layout.targetCol}]; return { shieldMode: s && s.shieldMode, shieldHp: s && s.shield && s.shield.health, shieldStatuses: s ? Array.from(s.statuses.keys()) : [], cavMode: c && c.cavalryMode, cavPower: c && c.attackPower, targetHp: t && t.health, targetDead: t && t.isDead, current: g.playerManager.currentPlayerId, msg: document.getElementById('message').textContent }; })()`);
            assert(persisted.shieldMode === 'erected' && persisted.shieldHp === 16 && persisted.shieldStatuses.includes('impact_resistance'), 'O4B 跨回合后盾兵被自动收盾：' + q(persisted));
            assert(persisted.cavMode === 'archer' && persisted.cavPower === 6, 'O4B 跨回合后骑兵模式/攻击力回退：' + q(persisted));
            const guestView = await guest.eval(`(() => { const g = game; const t = g.unitRegistry.getById(${q(targetId)}); return { hp: t && t.health, dead: t && t.isDead, current: g.playerManager.currentPlayerId }; })()`);
            assert(persisted.targetHp === afterAtk.hp && guestView.hp === afterAtk.hp && persisted.targetHp < beforeAtk.hp, 'O4B 远程攻击结果未在权威状态/对手端保持：' + q({ persisted, guestView, afterAtk, beforeAtk }));
            assert(host.errors.length === 0 && guest.errors.length === 0, 'O4B 出现页面异常：' + host.errors.concat(guest.errors).slice(0, 3).join(' | '));
            return '回合后 shieldMode=erected/hp16/status；cavalryMode=archer/power6；目标 HP ' + beforeAtk.hp + '→' + persisted.targetHp + '（guest=' + guestView.hp + '）；0 异常';
        });

        await check('O4C 服务器拒绝操作：静默回滚，不弹可见提示；日志/快照记录 SERVER_REJECTED 与 recentFailures', async () => {
            const before = await host.eval(`(() => { const g = game; const msg = document.getElementById('message'); return { text: msg.textContent || '', shown: msg.classList.contains('show'), rf: (g.onlineBattle.recentFailures || []).length, failed: g.getRecentFailedOperations(50).length, units1: g.playerManager.players[1].units.length, units2: g.playerManager.players[2].units.length, gold1: g.playerManager.getGold(1), current: g.playerManager.currentPlayerId, active: g.gameActive }; })()`);
            // 发一个战斗期必然被权威端拒绝的 prepPlace（服务端 code=bad_phase），走与真实误操作相同的 intent_rejected 通道
            await host.eval(`(() => { game.onlineBattle.sendIntent({ type: 'prepPlace', row: 10, col: 10, unitType: 'sword_warrior' }); return true; })()`);
            await waitFor(async () => await host.eval(`(() => { const g = game; const rf = g.onlineBattle.recentFailures || []; const fo = g.getRecentFailedOperations(50) || []; return rf.length > ${before.rf} && fo.some(x => x.type === 'SERVER_REJECTED' && x.code === 'bad_phase'); })()`), 8000, '服务端拒绝日志/快照字段');
            await sleep(500);
            const after = await host.eval(`(() => { const g = game; const msg = document.getElementById('message'); const rf = g.onlineBattle.recentFailures || []; const fos = g.getRecentFailedOperations(50) || []; const lastRf = rf[rf.length - 1] || null; const lastFo = fos.filter(x => x.type === 'SERVER_REJECTED').slice(-1)[0] || null; return { text: msg.textContent || '', shown: msg.classList.contains('show'), rf: rf.length, failed: fos.length, lastRf, lastFo, failedThis: fos.filter(x => x.type === 'SERVER_REJECTED' && x.code === 'bad_phase').length, localMsg: fos.filter(x => x.type === 'LOCAL_MESSAGE' && /服务器拒绝|battle|战斗/.test(x.message || '')).length, units1: g.playerManager.players[1].units.length, units2: g.playerManager.players[2].units.length, gold1: g.playerManager.getGold(1), current: g.playerManager.currentPlayerId, active: g.gameActive }; })()`);
            assert(after.rf === before.rf + 1 && after.lastRf && after.lastRf.code === 'bad_phase' && /进入战斗/.test(after.lastRf.error || ''), 'O4C 服务端拒绝未记录 recentFailures：' + q({ before, after }));
            assert(after.lastFo && after.lastFo.type === 'SERVER_REJECTED' && after.lastFo.intentType === 'prepPlace' && /进入战斗/.test(after.lastFo.error || ''), 'O4C 服务端拒绝未写入失败操作日志（BUG 快照字段）：' + q(after.lastFo));
            assert(after.failedThis === 1 && after.localMsg === 0, 'O4C 一次拒绝应仅记 1 条 SERVER_REJECTED，不应再因弹窗记 LOCAL_MESSAGE：' + q({ failedThis: after.failedThis, localMsg: after.localMsg }));
            assert(after.shown === false && !/拒绝|不允许|进入战斗/.test(after.text) && after.text === before.text, 'O4C 服务端拒绝仍弹出了可见提示：' + q({ before: before.text, after: after.text, shown: after.shown }));
            assert(after.units1 === before.units1 && after.units2 === before.units2 && after.gold1 === before.gold1 && after.current === before.current && after.active === before.active, 'O4C 被拒后本地棋盘/资源被破坏（应仅静默回滚）：' + q({ before, after }));
            // 真实 BUG 速记采集器：拒绝必须出现在快照 game.recentFailures / game.recentFailedOperations
            const snap = await host.eval(`(() => { try { const s = window.BugNotebook && BugNotebook.collectSnapshot ? BugNotebook.collectSnapshot() : null; if (!s) return { error: 'no BugNotebook' }; return { rf: s.game.recentFailures || [], fo: s.game.recentFailedOperations || [], intents: s.game.recentIntents || [] }; } catch (e) { return { error: e.message }; } })()`);
            assert(!snap.error && snap.rf.some(x => x.code === 'bad_phase') && snap.fo.some(x => x.type === 'SERVER_REJECTED' && x.code === 'bad_phase' && x.intentType === 'prepPlace'), 'O4C BUG 快照未记录被拒操作：' + q(snap));
            assert(host.errors.length === 0 && guest.errors.length === 0, 'O4C 静默拒绝引入页面异常：' + host.errors.concat(guest.errors).slice(0, 3).join(' | '));
            return 'bad_phase 被拒：message 无 show/文案不变；recentFailures[' + after.rf + '] / SERVER_REJECTED×' + after.failedThis + '（intent=prepPlace）已进真实 BugNotebook.collectSnapshot()；无 LOCAL_MESSAGE 重复；棋盘/资源/当前玩家不变';
        });

        await check('O5 两个独立窗口全程 console 无异常', async () => {
            const all = host.errors.concat(guest.errors);
            assert(all.length === 0, '发现 ' + all.length + ' 条：' + all.slice(0, 3).join(' | '));
            return '0 条';
        });
    } catch (err) {
        console.error('\n环境/脚本错误：' + err.stack);
        process.exitCode = 2;
    } finally {
        for (const c of clients) { try { c.cdp.close(); } catch (_) {} }
        for (const e of edges) { try { e.kill(); } catch (_) {} }
        try { server.kill(); } catch (_) {}
        await sleep(500);
        if (!process.exitCode) {
            const fail = results.filter(r => !r.ok);
            console.log('\n' + '='.repeat(50));
            console.log('在线可见浏览器结果: ' + (results.length - fail.length) + ' 通过 / ' + fail.length + ' 失败');
            process.exitCode = fail.length ? 1 : 0;
        }
    }
})();
