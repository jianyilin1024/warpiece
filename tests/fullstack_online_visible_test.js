#!/usr/bin/env node
/**
 * fullstack_online_visible_test.js — 两个可见 Edge 窗口的在线对战 E2E
 *
 * 覆盖：
 *  - 两个独立账号（loopback 注册，不占真实公网 IP 配额）
 *  - 在线大厅：建房 / 列表 / 加入房间
 *  - 双方同时布阵 + 双方准备 → P1 先手
 *  - P1 弩手真实空格上弦（crossbowWind 权威持久化），跨回合快照重绘仍为满弦 crossbow_6.png（4xvi 视觉补修）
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
                if (s) s.value = '经典山地1.json';
                const r = [...document.querySelectorAll('input[name="room-mode"]')].find(x => x.value === 'deployment');
                if (r) r.checked = true;
                return true;
            })()`);
            const picked1024 = await host.eval(`(() => { const b=document.querySelector('#room-gold-choice button[data-initial-gold="1024"]'); if(!b)return false; b.click(); return b.classList.contains('is-active') && b.getAttribute('aria-pressed')==='true'; })()`);
            assert(picked1024, '房主大厅未能选择1024金币档');
            await host.clickText('创建房间');
            roomId = await waitFor(async () => {
                const txt = await host.eval('document.getElementById("waiting-room-info").innerText');
                const m = txt && txt.match(/房间号:\s*([A-Z0-9]+)/i);
                return m ? m[1] : null;
            }, 15000, '房间号');
            const waitInfo=await host.eval(`document.getElementById('waiting-room-info').innerText`);
            assert(/初始金币\s*[:：]\s*1024/.test(waitInfo), '房主等待页未回显初始金币1024: '+waitInfo);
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
            await host.waitGame('game.isOnlineMode && game.isPreparationPhase', 'host金币布阵');
            await guest.waitGame('game.isOnlineMode && game.isPreparationPhase', 'guest金币布阵');
            const goldStates=await Promise.all([host.eval(`(() => {const bs=[...document.querySelectorAll('#online-prep-config')];return {cfg:game.deploymentConfig.initialGold,g1:game.playerManager.getGold(1),g2:game.playerManager.getGold(2),text:bs.map(x=>x.textContent).join(''),offlineHidden:getComputedStyle(document.getElementById('preparation-phase-ui')).display==='none'};})()`),guest.eval(`(() => {const bs=[...document.querySelectorAll('#online-prep-config')];return {cfg:game.deploymentConfig.initialGold,g1:game.playerManager.getGold(1),g2:game.playerManager.getGold(2),text:bs.map(x=>x.textContent).join(''),offlineHidden:getComputedStyle(document.getElementById('preparation-phase-ui')).display==='none'};})()`)]);
            for(const [i,gs] of goldStates.entries()){ assert(gs.cfg===1024 && gs.g1===1024 && gs.g2===1024, (i===0?'房主':'客人')+'金币/配置应同档1024: '+q(gs)); assert(/初始金币\s*1024/.test(gs.text) && /只读/.test(gs.text), (i===0?'房主':'客人')+'在线只读金币提示缺失: '+q(gs.text)); assert(gs.offlineHidden,'在线不应出现本地可改准备面板'); }
            return '房间 ' + roomId+'；房主选1024→等待页回显→双方配置/金币1024→在线只读提示';
        });

        await check('O3 双方同时布阵 + 准备 → P1 先手', async () => {
            await host.waitGame('game.isOnlineMode && game.isPreparationPhase', 'host 布阵');
            await guest.waitGame('game.isOnlineMode && game.isPreparationPhase', 'guest 布阵');
            const hostId = await host.eval('game.onlinePlayerId');
            const guestId = await guest.eval('game.onlinePlayerId');
            assert(hostId === 1 && guestId === 2, '玩家号不对：' + hostId + '/' + guestId);
            const hp = await host.eval(`(() => { const p = game.buildingManager.placeDeploymentUnit(14, 6, 'crossbowman', 1); return p && p.id; })()`);
            const gp = await guest.eval(`(() => {
                const g = game;
                // 不写死格子：找右侧半场一个可放、空格的位置
                for (let r = 5; r < g.gridSizeY - 3; r++) {
                    for (let c = Math.floor(g.gridSizeX / 2); c < g.gridSizeX - 2; c++) {
                        if (g.grid[r][c]) continue;
                        if (g.isValidPosition && !g.isValidPosition(r, c)) continue;
                        const p = g.buildingManager.placeDeploymentUnit(r, c, 'crossbowman', 2);
                        if (p) return { id: p.id, row: r, col: c };
                    }
                }
                return {
                    failed: true,
                    onlinePlayerId: g.onlinePlayerId,
                    prepPlayer: g.preparationPhasePlayer,
                    gold: g.playerManager.getGold(2),
                    units: g.playerManager.players[2].units.length,
                    gridAt: g.grid[14] ? !!g.grid[14][40] : null,
                    prep: g.isPreparationPhase
                };
            })()`);
            assert(hp && gp && gp.id, '双方布阵失败：' + hp + '/' + q(gp));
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

        const readHostCrossbow = async (id) => host.eval(`(() => {
            const p = game.grid.flat().find(u => u && u.id === ${q(id)});
            if (!p) return { missing: true };
            const el = document.querySelector('.piece[data-piece-id="' + p.id + '"]');
            const flash = el && el.querySelector('.crossbow-flash');
            const auth = game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && (game.lastAuthoritySnapshot.save.pieces || []).find(u => u.id === p.id);
            return {
                id: p.id, state: game.crossbowmanManager.getCrossbowmanState(p), pressed: !!p.crossbowmanSpacePressedThisTurn,
                src: flash && flash.getAttribute('src'), current: game.playerManager.currentPlayerId,
                pending: (game.onlineBattle._pendingIntents || []).map(x => x.type),
                recent: (game.onlineBattle.recentIntents || []).map(x => x.type),
                failures: (game.onlineBattle.recentFailures || []).map(x => ({ code: x.code, intent: x.intent && x.intent.type })),
                authState: auth ? auth.crossbowmanState : null, authPressed: auth ? !!auth.crossbowmanSpacePressedThisTurn : null
            };
        })()`);

        await check('O4a P1 弩手真实空格上弦：crossbowWind 被接收，本回合动画到满弦 crossbow_6.png', async () => {
            const aimed = await host.eval(`(() => {
                const p = game.playerManager.players[1].units.find(u => u && u.type === 'crossbowman' && !u.isDead);
                if (!p) return { error: 'P1 没有弩手' };
                game.selectionManager.selectPiece(p.row, p.col, p.id);
                const sel = game.selectionManager.getSelectedUnits().map(u => u.id);
                const beforeState = game.crossbowmanManager.getCrossbowmanState(p);
                document.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
                return { id: p.id, selected: sel, beforeState };
            })()`);
            assert(aimed && aimed.id && aimed.beforeState === 0, '上弦前状态不对：' + q(aimed));
            assert(aimed.selected.includes(aimed.id), '弩手未被选中：' + q(aimed));
            await waitFor(async () => {
                const st = await readHostCrossbow(aimed.id);
                return st && st.state === 1 && st.pressed === true && /crossbow_6\.png$/.test(String(st.src || '')) && st.pending.length === 0;
            }, 8000, 'P1 上弦动画结束且权威 ack 清空在途');
            const st = await readHostCrossbow(aimed.id);
            assert(st.recent.includes('crossbowWind'), '没有发出 crossbowWind：' + q(st.recent));
            assert(!st.failures.some(f => f.intent === 'crossbowWind'), 'crossbowWind 被拒：' + q(st.failures));
            return 'state=' + st.state + ' pressed=' + st.pressed + ' src=' + st.src + ' recent=' + q(st.recent);
        });

        await check('O4b 双方结束回合，当前玩家同步', async () => {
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
            await guest.eval('document.getElementById("slider-ball").click(); true');
            await waitFor(async () => (await host.eval('typeof game !== "undefined" && game.playerManager.currentPlayerId === 1')), 20000, 'host 看到轮到 P1 / ' + q(await pageInfo(host)));
            return 'P1→P2→P1';
        });

        await check('O5 下一回合权威快照重绘：P1 弩手逻辑 state=1 且画面仍是满弦 crossbow_6.png（4xvi）', async () => {
            const id = await host.eval(`(() => { const p = game.playerManager.players[1].units.find(u => u && u.type === 'crossbowman' && !u.isDead); return p && p.id; })()`);
            assert(id, '找不到 P1 弩手');
            const st = await readHostCrossbow(id);
            assert(st.current === 1, '当前不是 P1：' + q(st));
            assert(st.state === 1 && st.pressed === false, '跨回合后逻辑应为已上弦且本回合锁已清：' + q(st));
            assert(st.authState === 1 && st.authPressed === false, '权威快照未保留满弦状态：' + q(st));
            assert(/crossbow_6\.png$/.test(String(st.src || '')), '下一回合重绘把上弦弩手画回了松弦帧：' + q(st.src));
            return 'P1 回合 state=1 / pressed=false / 权威快照 state=1 / src=' + st.src;
        });

        await check('O6 两个独立窗口全程 console 无异常', async () => {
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
