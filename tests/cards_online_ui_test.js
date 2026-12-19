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
    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            PORT: String(port),
            ACCOUNTS_DIR: path.join(tmp, 'accounts'),
            BUGS_DIR: path.join(tmp, 'bugs'),
            ACCOUNT_MAX_PER_IP: '5',
            ONLINE_TEST_FORCE_HANDS: JSON.stringify({ 1: ['battle_medic', 'battle_armor', 'quick_action'], 2: ['battle_armor', 'sunshine', 'transcendent_awakening'] }),
            ONLINE_TEST_FORCE_TEMP: '1'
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

        async function hoverCell(c, row, col) {
            await c.eval(`(() => { const el = document.querySelector('.cell[data-row="${row}"][data-col="${col}"]'); if (!el) return false; const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, view: window, clientX: x, clientY: y })); el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, view: window, clientX: x, clientY: y })); return true; })()`);
        }
        async function clickCell(c, row, col) {
            await c.eval(`(() => { const el = document.querySelector('.cell[data-row="${row}"][data-col="${col}"]'); if (!el) return false; const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, view: window, clientX: x, clientY: y })); el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, view: window, button: 0, buttons: 1, clientX: x, clientY: y })); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, view: window, button: 0, clientX: x, clientY: y })); el.dispatchEvent(new MouseEvent('click', { bubbles: true, view: window, button: 0, clientX: x, clientY: y })); return true; })()`);
        }
        await waitFor(async () => {
            const h = await host.eval(`typeof game !== 'undefined' && game._gameInitialized && !!game.lastAuthoritySnapshot && game.isOnlineMode && game.authorityMode && !game.isPreparationPhase && game.playerManager && game.playerManager.currentPlayerId === 1 && game.unitRegistry && game.unitRegistry.getAll().length > 0`);
            const g = await guest.eval(`typeof game !== 'undefined' && game._gameInitialized && !!game.lastAuthoritySnapshot && game.isOnlineMode && game.authorityMode && !game.isPreparationPhase && game.playerManager && game.playerManager.currentPlayerId === 1`);
            return h && g;
        }, 30000, '双方标准局进入战斗');
        await sleep(800);

        await check('E1 标准局客户端手牌/临时卡就绪；P2 初始镜头在己方右半场（P1 在左半场）', async () => {
            const camera = async c => c.eval(`(() => { const mw = game.mapWindowManager; const cont = document.getElementById('game-container'); const scale = mw.mapTransform.scale || 1; const viewW = cont.clientWidth || cont.offsetWidth || 1; return { player: game.onlinePlayerId, x: mw.mapTransform.x, y: mw.mapTransform.y, scale, viewW, centerCol: ((viewW / 2 - mw.mapTransform.x) / scale) / 32, centerRow: ((cont.clientHeight / 2 - mw.mapTransform.y) / scale) / 32 }; })()`);
            let hc = await camera(host), gc = await camera(guest);
            if (!(hc.centerCol < 25 && gc.centerCol >= 25)) {
                await waitFor(async () => { const h2 = await camera(host), g2 = await camera(guest); hc = h2; gc = g2; return h2.centerCol < 25 && g2.centerCol >= 25; }, 5000, 'P2 初始镜头对准右半场');
            }
            assert(hc.player === 1 && hc.centerCol < 25, 'P1 镜头应在左半场（centerCol<25）：' + q(hc));
            assert(gc.player === 2 && gc.centerCol >= 25 && gc.x < -50, 'P2 镜头应在右半场（centerCol>=25）：' + q(gc));
            const hHand = await host.waitFor ? null : null;
            const hands = await waitFor(async () => {
                const h = await host.eval(`game.cardManager.playerCards[1].slice()`);
                const gt = await guest.eval(`game.cardManager.playerCards[2].slice()`);
                return (h.includes('battle_medic') && h.includes('battle_armor') && h.includes('quick_action') && gt.includes('sunshine')) ? { h, gt } : null;
            }, 10000, '强制测试手牌进入客户端');
            const temp = await host.eval(`({ temp: game.cardManager.temporaryCards[1].slice(), dom: document.querySelectorAll('#current-player-cards .card-temporary').length, types: !!game.cardManager.cardTypes['light_possession_temp'] })`);
            assert(temp.types && temp.temp.includes('light_possession_temp') && temp.dom >= 1, '临时卡未在真实手牌区渲染：' + q(temp));
            return `P1 centerCol=${hc.centerCol.toFixed(1)}（左）/ P2 centerCol=${gc.centerCol.toFixed(1)}、x=${gc.x}（右）；P1 手牌 ${q(hands.h)} + 临时卡 DOM×${temp.dom}`;
        });

        await check('E2 真实出牌战地医疗：选牌→hover 3×3 预览→点目标格→扣 3 AP/移牌/治疗效果同步对手；无 console 异常', async () => {
            const target = await host.eval(`(() => {
                const g = game;
                for (let r = 1; r < g.gridSizeY - 1; r++) for (let c = 1; c < g.gridSizeX - 1; c++) {
                    const p = g.grid[r] && g.grid[r][c];
                    if (!p || p.isDead || p.player !== 1) continue;
                    if (p.health < p.maxHealth) continue;
                    // 找一个空的相邻格作为点击目标（3×3 会覆盖该单位）
                    for (const [dr, dc] of [[0,1],[0,-1],[1,0],[-1,0]]) {
                        const tr = r + dr, tc = c + dc;
                        if (tr < 1 || tc < 1 || tr >= g.gridSizeY - 1 || tc >= g.gridSizeX - 1) continue;
                        if (g.grid[tr] && g.grid[tr][tc]) continue;
                        return { row: tr, col: tc, unitId: p.id, unitRow: r, unitCol: c, hpBefore: p.health, tempBefore: p.tempHealth || 0, apBefore: g.playerManager.getActionPoints(1), handBefore: g.cardManager.playerCards[1].slice() };
                    }
                }
                return null;
            })()`);
            assert(target, '找不到满血己方单位及相邻空格');
            const guestApBefore = await guest.eval('game.playerManager.getActionPoints(1)');
            await host.eval(`document.querySelector('#current-player-cards .card.card-battle_medic').click(); true`);
            await waitFor(async () => await host.eval(`game.cardManager.usingCard && game.cardManager.usingCard.id === 'battle_medic'`), 5000, '进入战地医疗选目标态');
            const hint = await host.eval(`({ active: document.getElementById('card-use-hint').classList.contains('active'), text: document.getElementById('card-use-hint').innerText })`);
            assert(hint.active && /目标格/.test(hint.text), '选卡提示应显示“选择目标格”：' + q(hint));
            await hoverCell(host, target.row, target.col);
            const preview = await host.eval(`document.querySelectorAll('.cell.card-target-preview').length`);
            assert(preview >= 3, 'hover 目标格未高亮 3×3（.card-target-preview 数量=' + preview + '）');
            await clickCell(host, target.row, target.col);
            await waitFor(async () => await host.eval(`!game.cardManager.usingCard && game.cardManager.playerCards[1].length === ${target.handBefore.length - 1}`), 12000, '战地医疗结算并移牌');
            await waitFor(async () => await host.eval(`(() => { const p = game.unitRegistry.getById(${q(target.unitId)}); return !!(p && ((p.tempHealth || 0) >= ${target.tempBefore + 6} || p.health > ${target.hpBefore})); })()`), 8000, '目标获得治疗/临时生命');
            const after = await host.eval(`(() => { const p = game.unitRegistry.getById(${q(target.unitId)}); return { hp: p && p.health, temp: p && (p.tempHealth || 0), ap: game.playerManager.getActionPoints(1), hand: game.cardManager.playerCards[1].slice(), preview: document.querySelectorAll('.cell.card-target-preview').length, hint: document.getElementById('card-use-hint').classList.contains('active') }; })()`);
            assert(after.ap === target.apBefore - 3, '战地医疗应扣 3 AP：' + q({ before: target.apBefore, after: after.ap }));
            assert(after.temp >= target.tempBefore + 6 || after.hp > target.hpBefore, '治疗/临时生命未结算：' + q({ target, after }));
            assert(after.preview === 0 && !after.hint, '出牌后预览/提示未清理：' + q(after));
            await waitFor(async () => await guest.eval(`game.playerManager.getActionPoints(1) === ${after.ap}`), 12000, '对手端 AP 同步（权威快照）');
            assert(guestApBefore !== after.ap, '对手端 AP 应随权威快照变化');
            await waitFor(async () => /战地医疗/.test(await guest.eval(`document.getElementById('message').textContent`)), 8000, '对手看到卡牌结果提示');
            const guestHandLeak = await guest.eval(`game.cardManager.playerCards[1].length`);
            assert(guestHandLeak === 0, '对手快照不应泄露 P1 手牌：' + guestHandLeak);
            assert(host.errors.length === 0 && guest.errors.length === 0, '出牌过程出现 console 错误：' + host.errors.concat(guest.errors).slice(0, 3).join(' | '));
            return `盾/兵 unit temp ${target.tempBefore}→${after.temp}、AP ${target.apBefore}→${after.ap}；P1 手牌 ${target.handBefore.length}→${after.hand.length}；对手端 AP 同步且看不到 P1 手牌；预览 3×3×${preview}`;
        });

        await check('E3 Esc / 取消按钮均能退出选卡：不抛错、不丢牌、不扣 AP；选目标时可改选另一张', async () => {
            const before = await host.eval(`({ hand: game.cardManager.playerCards[1].slice(), ap: game.playerManager.getActionPoints(1) })`);
            await host.eval(`document.querySelector('#current-player-cards .card.card-battle_armor').click(); true`);
            await waitFor(async () => await host.eval(`game.cardManager.usingCard && game.cardManager.usingCard.id === 'battle_armor'`), 5000, '护甲修复选目标');
            const hintText = await host.eval(`document.getElementById('card-use-hint').innerText`);
            assert(/目标格/.test(hintText), '护甲修复提示应要求选目标格：' + q(hintText));
            await host.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
            await host.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
            await sleep(250);
            let st = await host.eval(`({ using: !!game.cardManager.usingCard, hand: game.cardManager.playerCards[1].slice(), ap: game.playerManager.getActionPoints(1), hint: document.getElementById('card-use-hint').classList.contains('active') })`);
            if (st.using) {
                // CDP 焦点兜底：直接派发 DOM keydown（部分环境窗口未持有键盘焦点）
                await host.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); true`);
                await sleep(200);
                st = await host.eval(`({ using: !!game.cardManager.usingCard, hand: game.cardManager.playerCards[1].slice(), ap: game.playerManager.getActionPoints(1), hint: document.getElementById('card-use-hint').classList.contains('active') })`);
            }
            assert(!st.using && !st.hint, 'Esc 未退出选卡或提示残留：' + q(st));
            assert(q(st.hand) === q(before.hand) && st.ap === before.ap, 'Esc 取消后手牌/AP 不应变化：' + q({ before, st }));
            // 取消按钮
            await host.eval(`document.querySelector('#current-player-cards .card.card-battle_armor').click(); true`);
            await waitFor(async () => await host.eval(`!!game.cardManager.usingCard`), 5000, '再次进入选目标');
            await host.eval(`document.getElementById('card-use-cancel').click(); true`);
            await sleep(200);
            st = await host.eval(`({ using: !!game.cardManager.usingCard, hand: game.cardManager.playerCards[1].slice(), ap: game.playerManager.getActionPoints(1), hint: document.getElementById('card-use-hint').classList.contains('active') })`);
            assert(!st.using && !st.hint && q(st.hand) === q(before.hand) && st.ap === before.ap, '取消按钮未正确退出/保牌：' + q(st));
            assert(host.errors.length === 0, 'Esc/取消出现 console 错误：' + host.errors.slice(0, 2).join(' | '));
            return `Esc+取消按钮均清 usingCard/hint；手牌 ${q(st.hand)}、AP ${st.ap} 不变；0 异常`;
        });

        await check('E4 快速行动（0 费即时）：AP→16、baseAP+1、手牌减 1；权威快照同步对手；无居中弹窗', async () => {
            const before = await host.eval(`({ ap: game.playerManager.getActionPoints(1), hand: game.cardManager.playerCards[1].slice() })`);
            await host.eval(`document.querySelector('#current-player-cards .card.card-quick_action').click(); true`);
            await waitFor(async () => await host.eval(`game.playerManager.getActionPoints(1) === 16 && game.cardManager.playerCards[1].length === ${before.hand.length - 1}`), 12000, '快速行动结算');
            await waitFor(async () => await guest.eval(`game.playerManager.getActionPoints(1) === 16`), 10000, '对手端 AP 16 同步');
            const st = await host.eval(`({ ap: game.playerManager.getActionPoints(1), base: game.baseActionPoints[1], hand: game.cardManager.playerCards[1].slice(), snapAp: game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.meta && game.lastAuthoritySnapshot.meta.actionPoints['1'] })`);
            assert(st.base === 5 && st.hand.length === before.hand.length - 1, 'baseAP/手牌不对：' + q(st));
            assert(st.snapAp === 16, '权威快照 AP 应为 16：' + q(st));
            return `AP ${before.ap}→16（0 费）；baseAP 4→${st.base}；手牌 ${before.hand.length}→${st.hand.length}；对手端 AP=16`;
        });

        await check('E5 抽卡按钮（真实在线）：只抽 1 张、手牌/卡池/对手隐藏一致；二次点击不重复；无本地双抽', async () => {
            const before = await host.eval(`({ hand: game.cardManager.playerCards[1].length, pool: game.cardManager.cardPool.length, ap: game.playerManager.getActionPoints(1), has: !!game.hasDrawnCard })`);
            assert(before.hand < 3, '前置：手牌应未满');
            await host.eval(`document.getElementById('draw-card').click(); true`);
            await waitFor(async () => await host.eval(`game.cardManager.playerCards[1].length === ${before.hand + 1} && !!game.hasDrawnCard`), 12000, '抽卡后手牌 +1');
            await waitFor(async () => await host.eval(`game.cardManager.cardPool.length === ${before.pool - 1}`), 10000, '卡池 -1');
            const mid = await host.eval(`({ hand: game.cardManager.playerCards[1].slice(), pool: game.cardManager.cardPool.length, snapHand: game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && game.lastAuthoritySnapshot.save.cards[1] })`);
            assert(mid.hand.length === before.hand + 1 && mid.snapHand.length === mid.hand.length, '客户端手牌与权威快照不一致：' + q(mid));
            await sleep(500);
            await host.eval(`document.getElementById('draw-card').click(); true`);
            await sleep(700);
            const after = await host.eval(`({ hand: game.cardManager.playerCards[1].length, pool: game.cardManager.cardPool.length })`);
            assert(after.hand === mid.hand.length && after.pool === mid.pool, '同一回合二次点击不应再抽到牌：' + q({ mid, after }));
            const guestHand = await guest.eval(`game.cardManager.playerCards[1].length`);
            assert(guestHand === 0, '对手不应看到 P1 抽到的牌');
            return `手牌 ${before.hand}→${after.hand}、池 ${before.pool}→${after.pool}（只 -1）；二次点击无变化；对手端 P1 手牌不可见`;
        });

        await check('E6 临时卡（光武附体）真实可见可点击：temp_0 → 服务端结算，临时卡清空、AP -12、双方快照同步', async () => {
            const before = await host.eval(`({ ap: game.playerManager.getActionPoints(1), temp: game.cardManager.temporaryCards[1].slice(), hand: game.cardManager.playerCards[1].length, dom: document.querySelectorAll('#current-player-cards .card-temporary').length })`);
            assert(before.temp.includes('light_possession_temp') && before.dom === 1, '前置：临时卡未渲染：' + q(before));
            assert(before.ap >= 12, '前置：AP 不足 12（' + before.ap + '）');
            await host.eval(`document.querySelector('#current-player-cards .card-temporary').click(); true`);
            await waitFor(async () => await host.eval(`game.cardManager.temporaryCards[1].length === 0 && !game.cardManager.usingCard`), 15000, '临时卡结算并移出临时区');
            await waitFor(async () => await host.eval(`game.playerManager.getActionPoints(1) === ${before.ap - 12}`), 10000, '临时卡 AP -12');
            const after = await host.eval(`({ ap: game.playerManager.getActionPoints(1), hand: game.cardManager.playerCards[1].length, temp: game.cardManager.temporaryCards[1].slice(), dom: document.querySelectorAll('#current-player-cards .card-temporary').length, snapTemp: game.lastAuthoritySnapshot && game.lastAuthoritySnapshot.save && game.lastAuthoritySnapshot.save.cardStates && game.lastAuthoritySnapshot.save.cardStates.temporaryCards[1] })`);
            assert(after.hand === before.hand && after.temp.length === 0 && after.dom === 0, '临时卡出牌不应动普通手牌/应清空临时区：' + q({ before, after }));
            await waitFor(async () => await guest.eval(`game.playerManager.getActionPoints(1) === ${after.ap}`), 10000, '对手端 AP 同步');
            return `点击临时卡→服务端结算；AP ${before.ap}→${after.ap}；普通手牌仍 ${after.hand} 张；临时区/DOM 清空`;
        });

        await check('E7 结束回合到 P2：双方回合同步；P2 镜头仍保持己方右半场；P2 出阳光普照即时卡生效并同步', async () => {
            await host.eval(`document.getElementById('slider-ball').click(); true`);
            await waitFor(async () => await guest.eval(`game.playerManager.currentPlayerId === 2`), 20000, 'guest 轮到 P2');
            await sleep(500);
            const cam = await guest.eval(`(() => { const mw = game.mapWindowManager; const cont = document.getElementById('game-container'); const scale = mw.mapTransform.scale || 1; return { x: mw.mapTransform.x, centerCol: (((cont.clientWidth || 1) / 2 - mw.mapTransform.x) / scale) / 32, cur: game.playerManager.currentPlayerId }; })()`);
            assert(cam.cur === 2 && cam.centerCol >= 25, '轮到 P2 时镜头仍在左半场：' + q(cam));
            const before = await guest.eval(`({ ap: game.playerManager.getActionPoints(2), hand: game.cardManager.playerCards[2].slice(), day: game.turnManager.isDaytime })`);
            assert(before.hand.includes('sunshine'), '前置：P2 手牌应含阳光普照：' + q(before.hand));
            await guest.eval(`document.querySelector('#current-player-cards .card.card-sunshine').click(); true`);
            await waitFor(async () => await guest.eval(`game.playerManager.getActionPoints(2) === ${before.ap - 5} && game.cardManager.playerCards[2].length === ${before.hand.length - 1}`), 15000, 'P2 阳光普照结算');
            await waitFor(async () => await host.eval(`game.turnManager.isDaytime === true && game.turnManager.forcedDayUntilRound === 24`), 10000, '对手端收到晴天/强制白天状态');
            const guestPrivate = await host.eval(`game.cardManager.playerCards[2].length`);
            assert(guestPrivate === 0, 'P1 客户端不应看到 P2 手牌');
            assert(host.errors.length === 0 && guest.errors.length === 0, '全程出现 console 错误：' + host.errors.concat(guest.errors).slice(0, 3).join(' | '));
            return `P2 镜头 centerCol=${cam.centerCol.toFixed(1)}（右）；出牌 AP ${before.ap}→${before.ap - 5}；双方 isDaytime=true/forcedDay=24；P1 看不到 P2 手牌`;
        });

        await check('E8 两个独立窗口全程 console 无异常', async () => {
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
            console.log('在线卡牌/镜头浏览器结果: ' + (results.length - fail.length) + ' 通过 / ' + fail.length + ' 失败');
            process.exitCode = fail.length ? 1 : 0;
        }
    }
})();
