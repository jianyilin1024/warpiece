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
    let server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            PORT: String(port),
            ACCOUNTS_DIR: path.join(tmp, 'accounts'),
            BUGS_DIR: path.join(tmp, 'bugs'),
            ACCOUNT_MAX_PER_IP: '5',
            RESUME_CLAIM_WAIT_MS: '6000'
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
                const r = [...document.querySelectorAll('input[name="room-mode"]')].find(x => x.value === 'standard');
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

        const accountId = i => String(users[i].account.id);
        const readResume = async (c, i) => c.eval(`(() => { try { return window.OnlineResumeStore ? OnlineResumeStore.list(${q(accountId(i))}) : []; } catch (e) { return [{ error: e.message }]; } })()`);
        const rawResume = async (c, i) => c.eval(`(() => { try { return localStorage.getItem('warpiece.onlineResume.v1:' + ${q(accountId(i))}); } catch (e) { return null; } })()`);

        await check('U1 在线对局中双方本机自动保存密封续玩检查点（不泄露明文）', async () => {
            await waitFor(async () => {
                const h = await host.eval(`typeof game !== 'undefined' && game.isOnlineMode && game.authorityMode && !game.isPreparationPhase && game.playerManager && game.playerManager.currentPlayerId === 1`);
                const g = await guest.eval(`typeof game !== 'undefined' && game.isOnlineMode && game.authorityMode && !game.isPreparationPhase && game.playerManager && game.playerManager.currentPlayerId === 1`);
                return h && g;
            }, 30000, '双方进入在线标准局');
            await host.waitGame('game.onlineBattle && game.onlineBattle.roomId && !!game.lastAuthoritySnapshot', 'host 权威快照');
            await sleep(600);
            const hr = await readResume(host, 0), gr = await readResume(guest, 1);
            assert(hr.length === 1 && gr.length === 1, '开局后本机应有 1 条续玩记录：' + q({ h: hr.length, g: gr.length }));
            assert(hr[0].resumeId === gr[0].resumeId && hr[0].sealedCheckpoint && hr[0].sealedCheckpoint.startsWith('v1.'), '检查点格式/同一局不对');
            assert(hr[0].resumeToken !== gr[0].resumeToken && hr[0].playerId === 1 && gr[0].playerId === 2, '每座位票据不对');
            const raw = await rawResume(host, 0);
            assert(raw && raw.includes('warpiece') === false || raw.length > 500, '本机记录异常');
            assert(!raw.includes('"pieces"') && !raw.includes('"battle_armor"') && !raw.includes('"cards"'), '本机记录泄露明文 save');
            assert(hr[0].mapName === '完全平原.json' && hr[0].round === 1 && hr[0].state === 'active', '本机记录元信息不对：' + q({ m: hr[0].mapName, r: hr[0].round, s: hr[0].state }));
            return `双方各存 1 条：resumeId=${hr[0].resumeId}，seq=${hr[0].seq}，本机记录 ${raw.length} 字节（无明文 pieces/cards）`;
        });

        let beforeState = null;
        await check('U2 结束回合并产生更新的检查点后，模拟双方掉线（页面离开）→ 本机标记 disconnected 且保留', async () => {
            await host.eval(`document.getElementById('slider-ball').click(); true`);
            await sleep(1500);
            const dbgEnd = {
                host: await host.eval(`({ cur: game.playerManager.currentPlayerId, online: game.onlinePlayerId, connected: game.onlineBattle && game.onlineBattle.connected, waiting: game._waitingForTurnAck, failures: game.getRecentFailedOperations(5).map(x => ({ type: x.type, code: x.code, intent: x.intentType })), rf: (game.onlineBattle.recentFailures || []).slice(-3), intents: (game.onlineBattle.recentIntents || []).slice(-3).map(x => x.type) })`),
                guest: await guest.eval(`({ cur: game.playerManager.currentPlayerId, online: game.onlinePlayerId, connected: game.onlineBattle && game.onlineBattle.connected })`)
            };
            assert(dbgEnd.guest.cur === 2, 'host 结束回合失败：' + q(dbgEnd));
            await host.waitFor ? null : null;
            await waitFor(async () => {
                const h = await readResume(host, 0), g = await readResume(guest, 1);
                return h.length && g.length && h[0].seq >= 1 && g[0].seq >= 1 && h[0].seq === g[0].seq;
            }, 12000, '双方检查点 seq 递增且一致');
            beforeState = {
                host: await host.eval(`({ cur: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, gold1: game.playerManager.getGold(1), gold2: game.playerManager.getGold(2), units1: game.playerManager.players[1].units.length, units2: game.playerManager.players[2].units.length, hand1: game.cardManager.playerCards[1].slice(), hand2: game.cardManager.playerCards[2].slice() })`),
                guest: await guest.eval(`({ cur: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, gold1: game.playerManager.getGold(1), gold2: game.playerManager.getGold(2), units1: game.playerManager.players[1].units.length, units2: game.playerManager.players[2].units.length })`)
            };
            const h0 = await readResume(host, 0), g0 = await readResume(guest, 1);
            assert(h0[0].currentPlayerId === 2 && h0[0].round === 1 && h0[0].seq >= 1 && h0[0].sealedCheckpoint === g0[0].sealedCheckpoint, '检查点未反映 P2 回合：' + q({ h: { cur: h0[0].currentPlayerId, seq: h0[0].seq }, g: { cur: g0[0].currentPlayerId, seq: g0[0].seq } }));
            // 双方页面离开（真实 pagehide/WS close）：服务器暂停旧房；本机保留并标记断线
            await host.cdp.send('Page.navigate', { url: 'about:blank' });
            await guest.cdp.send('Page.navigate', { url: 'about:blank' });
            await sleep(500);
            // 回到同源 start 页读取 localStorage（账号仍登录）
            await host.goto(base + '/start.html');
            await guest.goto(base + '/start.html');
            const hd = await readResume(host, 0), gd = await readResume(guest, 1);
            assert(hd.length === 1 && gd.length === 1 && hd[0].resumeId === h0[0].resumeId && gd[0].resumeId === g0[0].resumeId, '页面离开后本机记录丢失或被替换：' + q({ h: hd.length, g: gd.length }));
            assert(hd[0].sealedCheckpoint === h0[0].sealedCheckpoint && hd[0].state === 'disconnected' && gd[0].state === 'disconnected', '页面离开后状态未标 disconnected/密文不一致：' + q({ hs: hd[0].state, gs: gd[0].state }));
            return `seq=${h0[0].seq}（currentPlayer=2）；离开后本机记录仍在且 state=disconnected（${hd[0].sealedCheckpoint.length} 字节密文）`;
        });

        await check('U3 服务器重启 + 双方重新进入在线大厅：本机续玩卡片出现，各自点「继续上局」→ 自动恢复对局并保持状态', async () => {
            // 杀进程重启（内存房间全丢；账号目录/续玩密钥同一 ACCOUNTS_DIR 持久化）
            try { server.kill(); } catch (_) {}
            await sleep(500);
            server = spawn(process.execPath, ['server.js'], {
                cwd: ROOT,
                env: Object.assign({}, process.env, {
                    PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs'),
                    ACCOUNT_MAX_PER_IP: '5', RESUME_CLAIM_WAIT_MS: '6000'
                }),
                stdio: ['ignore', 'pipe', 'pipe']
            });
            server.stdout.on('data', d => logs.push(String(d)));
            server.stderr.on('data', d => logs.push(String(d)));
            await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, '重启后的 server');
            for (let i = 0; i < 2; i++) {
                const c = clients[i];
                await c.goto(base + '/start.html');
                // 账号登录态本身在 localStorage（Edge profile 保留）；如会话尚未恢复则重新注入同一账号
                await c.eval(`(() => { localStorage.setItem('warpiece.account.token', ${q(users[i].token)}); localStorage.setItem('warpiece.account.profile', JSON.stringify(${q(users[i].account)})); return true; })()`);
                await c.goto(base + '/start.html');
                await c.clickText('在线对战');
                await waitFor(async () => (await c.eval('document.getElementById("lobby-screen") && getComputedStyle(document.getElementById("lobby-screen")).display !== "none"')), 10000, c.name + ' 重启后大厅');
            }
            await waitFor(async () => {
                const hn = await host.eval(`document.querySelectorAll('#lobby-resume-panel .resume-card').length`);
                const gn = await guest.eval(`document.querySelectorAll('#lobby-resume-panel .resume-card').length`);
                return hn === 1 && gn === 1;
            }, 12000, '双方大厅显示续玩卡片');
            const cardInfo = await host.eval(`(() => { const c = document.querySelector('#lobby-resume-panel .resume-card'); return { text: c ? c.innerText : '', visible: getComputedStyle(document.getElementById('lobby-resume-panel')).display !== 'none', resumeId: c && c.dataset.resumeId }; })()`);
            assert(cardInfo.visible && /完全平原/.test(cardInfo.text) && /第 1 回合/.test(cardInfo.text) && /断线保存|本机/.test(cardInfo.text), '续玩卡片文案不对：' + q(cardInfo));
            // 第一位点击 → 进入等待；第二位点击 → 双方自动回到对局页
            await host.eval(`document.querySelector('#lobby-resume-panel .resume-continue-btn').click(); true`);
            await waitFor(async () => await host.eval(`getComputedStyle(document.getElementById('lobby-waiting')).display !== 'none' && /等待/.test(document.getElementById('waiting-text').textContent)`), 6000, '首位进入续玩等待');
            await guest.eval(`document.querySelector('#lobby-resume-panel .resume-continue-btn').click(); true`);
            await waitFor(async () => {
                const h = await host.eval('location.pathname'), g = await guest.eval('location.pathname');
                return h === '/index.html' && g === '/index.html';
            }, 30000, '双方进入续玩对局页');
            await waitFor(async () => {
                const h = await host.eval(`typeof game !== 'undefined' && game.isOnlineMode && game.authorityMode && !game.isPreparationPhase && !!game.lastAuthoritySnapshot && game.playerManager.currentPlayerId === 2`);
                const g = await guest.eval(`typeof game !== 'undefined' && game.isOnlineMode && game.authorityMode && !game.isPreparationPhase && !!game.lastAuthoritySnapshot && game.playerManager.currentPlayerId === 2`);
                return h && g;
            }, 30000, '双方恢复对局并等待权威快照');
            await sleep(700);
            const after = {
                host: await host.eval(`({ cur: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, gold1: game.playerManager.getGold(1), gold2: game.playerManager.getGold(2), units1: game.playerManager.players[1].units.length, units2: game.playerManager.players[2].units.length, hand1: game.cardManager.playerCards[1].slice(), roomId: game.onlineBattle.roomId })`),
                guest: await guest.eval(`({ cur: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, gold1: game.playerManager.getGold(1), gold2: game.playerManager.getGold(2), units1: game.playerManager.players[1].units.length, units2: game.playerManager.players[2].units.length, roomId: game.onlineBattle.roomId })`)
            };
            assert(after.host.cur === 2 && after.guest.cur === 2 && after.host.round === 1 && after.guest.round === 1, '续玩恢复后回合/玩家不对：' + q(after));
            assert(after.host.gold1 === beforeState.host.gold1 && after.host.gold2 === beforeState.host.gold2 && after.host.units1 === beforeState.host.units1 && after.host.units2 === beforeState.host.units2, '续玩恢复后经济/单位数不一致：' + q({ before: beforeState.host, after: after.host }));
            assert(q(after.host.hand1) === q(beforeState.host.hand1), '续玩恢复后 P1 手牌不一致：' + q({ before: beforeState.host.hand1, after: after.host.hand1 }));
            assert(after.host.roomId && after.host.roomId === after.guest.roomId && after.host.roomId !== roomId, '续玩应进入新房间：' + q({ old: roomId, h: after.host.roomId, g: after.guest.roomId }));
            // 恢复后 P2 可继续操作：结束回合 → P1
            await guest.eval(`document.getElementById('slider-ball').click(); true`);
            await waitFor(async () => await host.eval(`game.playerManager.currentPlayerId === 1`), 20000, '续玩后 P2 结束回合 → P1');
            const hrec = await readResume(host, 0);
            assert(hrec.length === 1 && hrec[0].state === 'active' && hrec[0].roomId === after.host.roomId, '续玩后本机记录未更新为新房间 active：' + q(hrec.map(r => ({ s: r.state, room: r.roomId }))));
            return `重启后大厅卡片可见（${cardInfo.resumeId}）；双方点击→新房间 ${after.host.roomId}；current=2/round=1/金币/单位/手牌一致；再结束回合→P1 正常`;
        });

        await check('U4 对局正常结束（投降）：本机续玩记录自动删除，不再出现在大厅；全程 0 console 错误', async () => {
            // 当前轮到 P1；让 P1 投降（覆盖 confirm 桩自动确认；_askConfirm 兼容）
            await host.eval(`window.confirm = () => true; document.getElementById('surrender-button').click(); true`);
            await waitFor(async () => await host.eval(`document.querySelector('.victory-overlay') !== null`), 12000, '投降后出现胜利卡片');
            await sleep(600);
            const hr = await readResume(host, 0), gr = await readResume(guest, 1);
            assert(hr.length === 0 && gr.length === 0, '对局结束后本机续玩记录未删除：' + q({ h: hr.length, g: gr.length }));
            const banner = await host.eval(`(() => { const el = document.querySelector('.victory-overlay'); if (!el) return null; const r = el.getBoundingClientRect(); const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return { text: el.innerText, cx: r.left + r.width / 2, cy: r.top + r.height / 2, viewCx: innerWidth / 2, viewCy: innerHeight / 2, coversCenter: (r.left <= innerWidth / 2 && r.right >= innerWidth / 2 && r.top <= innerHeight / 2 && r.bottom >= innerHeight / 2) }; })()`);
            assert(banner && /获胜|赢了|输了/.test(banner.text) && !banner.coversCenter, '胜利提示仍居中遮挡：' + q(banner));
            const all = host.errors.concat(guest.errors);
            assert(all.length === 0, '续玩流程出现 console 错误：' + all.slice(0, 3).join(' | '));
            return `投降胜利卡片不覆盖屏幕中心（x=${Math.round(banner.cx)} vs ${Math.round(banner.viewCx)}）；双方本机续玩记录已清空；0 异常`;
        });
    } catch (err) {
        console.error('\n环境/脚本错误：' + err.stack);
        process.exitCode = 2;
    } finally {
        for (const c of clients) { try { c.cdp.close(); } catch (_) {} }
        for (const e of edges) { try { e.kill(); } catch (_) {} }
        try { server && server.kill(); } catch (_) {}
        await sleep(500);
        if (!process.exitCode) {
            const fail = results.filter(r => !r.ok);
            console.log('\n' + '='.repeat(50));
            console.log('断线续玩可见浏览器结果: ' + (results.length - fail.length) + ' 通过 / ' + fail.length + ' 失败');
            process.exitCode = fail.length ? 1 : 0;
        }
    }
})();
