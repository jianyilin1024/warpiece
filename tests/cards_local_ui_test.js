#!/usr/bin/env node
/**
 * cards_local_ui_test.js — 本机热座卡牌生命周期真实浏览器验证（2026-12-19 优化）
 * 点卡进入选目标：卡仍在手牌 DOM、不扣 AP；Esc / 取消按钮 / 右键取消均保留；成功后卡才从 DOM 消失并扣 AP；
 * 失败（无合法目标）保留卡与 AP。真实 Edge + 真实页面事件。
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
function findEdge() { return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p)); }
async function waitFor(fn, timeout = 25000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(150); } throw new Error('等待超时：' + label + (last ? ' / ' + last.message : '')); }
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } else if (m.method) for (const fn of this.listeners.get(m.method) || []) fn(m.params); }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(m, f) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(f); }
    close() { try { this.ws.close(); } catch (_) {} }
}
const results = [];
async function check(name, fn) { try { const d = await fn(); results.push({ name, ok: true }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); } catch (e) { results.push({ name, ok: false, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); } }
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-cards-local-ui-'));
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null;
    const pageErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'ignore', 'ignore'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1400,960', 'about:blank'], { stdio: 'ignore' });
        const tab = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(tab.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load'); await sleep(350); };
        async function clickCell(row, col) {
            await evalJS(`(() => { const el = document.querySelector('.cell[data-row="${row}"][data-col="${col}"]'); if (!el) return false; const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, view: window, clientX: x, clientY: y })); el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, view: window, button: 0, buttons: 1, clientX: x, clientY: y })); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, view: window, button: 0, clientX: x, clientY: y })); el.dispatchEvent(new MouseEvent('click', { bubbles: true, view: window, button: 0, clientX: x, clientY: y })); return true; })()`);
        }
        async function hoverCell(row, col) {
            await evalJS(`(() => { const el = document.querySelector('.cell[data-row="${row}"][data-col="${col}"]'); const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, view: window, clientX: x, clientY: y })); el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, view: window, clientX: x, clientY: y })); return true; })()`);
        }
        const state = () => evalJS(`(() => { const cm = game.cardManager; const cards = [...document.querySelectorAll('#current-player-cards .card')]; return { using: cm.usingCard ? cm.usingCard.id : null, hand: cm.playerCards[1].slice(), dom: cards.map(el => el.className), selected: document.querySelectorAll('#current-player-cards .card.selected').length, ap: game.playerManager.getActionPoints(1), hint: document.getElementById('card-use-hint').classList.contains('active'), preview: document.querySelectorAll('.cell.card-target-preview').length, flight: !!cm._cardInFlight, selectedDom: document.querySelectorAll('.card.selected').length }; })()`);
        async function setHand(ids, ap = 8) {
            await evalJS(`(() => { const cm = game.cardManager; cm.cancelSelection(); game.playerManager.setActionPoints(1, ${ap}); cm.playerCards[1] = ${q(ids)}; cm.temporaryCards[1] = []; cm.updateCardsDisplay(); game.updateGameInfo(); return true; })()`);
            await sleep(120);
        }
        async function pressEscape() {
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
            await sleep(180);
            if (await evalJS('!!game.cardManager.usingCard')) {
                await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); true`);
                await sleep(180);
            }
        }

        console.log('\n本机热座卡牌生命周期真实浏览器验证（点击保留 / 取消保留 / 成功才消失）\n' + '='.repeat(68));
        await goto(base + '/start.html');
        await evalJS(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('热座对战')); b.click(); return true; })()`);
        await waitFor(async () => await evalJS(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('开始新游戏')); if (!b) return false; b.click(); return true; })()`), 8000, '点击开始新游戏');
        await waitFor(async () => await evalJS(`location.pathname === '/index.html'`), 25000, '进入 index');
        // Cloud-5：新局直接公开选卡；完成双席后进入布阵，再放军旗/结束准备/密封报价进入战斗。
        await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, '公开选卡');
        await sleep(250);
        for (const seat of [1, 2]) {
            await evalJS(`LoadoutSelection.applyRecommend(); true`); await sleep(160);
            await evalJS(`LoadoutSelection.confirmCurrent(); true`); await sleep(160);
            if (seat === 1) await waitFor(async () => await evalJS(`!!document.querySelector('.public-army[data-seat="2"][data-active="true"]')`), 10000, 'P2 公开选卡');
        }
        await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, '选卡完成');
        await waitFor(async () => await evalJS(`typeof game !== 'undefined' && game._gameInitialized && game.isPreparationPhase`), 25000, '布阵就绪');
        for (const pid of [1, 2]) {
            const placed = await evalJS(`(() => {
                const g = game, fm = g.fortificationManager, pid = ${pid};
                const s = pid === 1 ? 0 : Math.floor(g.gridSizeX / 2), e = pid === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
                let banner = false;
                for (let r = 1; r < g.gridSizeY - 2 && !banner; r++) for (let c = s + 1; c < e - 3 && !banner; c++) {
                    if (g.grid[r] && g.grid[r][c]) continue;
                    const res = fm.placeDeploymentBuilding('banner', r, c, pid, 'horizontal');
                    if (res && res.ok) { banner = true; break; }
                }
                if (!banner) return { ok: false };
                const lo = (g.deploymentConfig && g.deploymentConfig.loadouts && g.deploymentConfig.loadouts[pid]) || {};
                for (let r = 1; r < g.gridSizeY - 1; r++) for (let c = s + 1; c < e - 1; c++) {
                    if (g.grid[r] && g.grid[r][c]) continue;
                    for (const type of lo.units || []) {
                        const check = g.buildingManager.checkDeploymentPlacement(r, c, type, pid);
                        if (!check || !check.ok) continue;
                        const unit = g.buildingManager.placeDeploymentUnit(r, c, type, pid);
                        if (unit) return { ok: true, unit: type, row: r, col: c };
                    }
                }
                return { ok: false, banner };
            })()`);
            assert(placed.ok, 'P' + pid + ' 军旗/单位放置失败：' + q(placed));
            await evalJS(`document.getElementById('preparation-skip-button').click(); true`);
            await sleep(300);
            if (pid === 1) await waitFor(async () => await evalJS(`game.preparationPhasePlayer === 2`), 10000, '切到P2布阵');
        }
        await waitFor(async () => await evalJS(`game.mercenaryManager && game.mercenaryManager.pending`), 8000, '佣兵密封报价');
        await evalJS(`(() => { const m = game.mercenaryManager; for (const pid of [1, 2]) if (!m.state.submitted.includes(pid)) m.submit(pid, m.state.lots.map(() => 0)); return true; })()`);
        await waitFor(async () => await evalJS(`(() => { const d = document.getElementById('mercenary-dialog'); return !!d && d.open && !game.mercenaryManager.pending; })()`), 8000, '佣兵揭晓');
        await evalJS(`document.querySelector('#mercenary-dialog button').click(); true`);
        await waitFor(async () => await evalJS(`!document.getElementById('mercenary-dialog').open`), 4000, '关闭佣兵结果');
        await waitFor(async () => await evalJS(`typeof game !== 'undefined' && game._gameInitialized && !game.isPreparationPhase && !!game.cardManager && !!game.unitRegistry && game.unitRegistry.getAll().length > 0`), 30000, '热座标准局就绪');
        await sleep(700);

        const target = await evalJS(`(() => {
            const g = game;
            for (let r = 1; r < g.gridSizeY - 1; r++) for (let c = 1; c < g.gridSizeX - 1; c++) {
                const p = g.grid[r] && g.grid[r][c];
                if (!p || p.isDead || p.isStructure || p.player !== 1 || p.health < p.maxHealth || !g.unitRegistry.getById(p.id)) continue;
                for (const [dr, dc] of [[0,1],[0,-1],[1,0],[-1,0]]) {
                    const tr = r + dr, tc = c + dc;
                    if (tr < 1 || tc < 1 || tr >= g.gridSizeY - 1 || tc >= g.gridSizeX - 1) continue;
                    if (g.grid[tr] && g.grid[tr][tc]) continue;
                    return { row: tr, col: tc, unitId: p.id, hp: p.health, temp: p.tempHealth || 0 };
                }
            }
            return null;
        })()`);
        assert(target, '找不到满血己方单位与相邻空格');
        const emptyArea = await evalJS(`(() => { const g = game; for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) { let ok = true; for (let rr = r - 1; rr <= r + 1 && ok; rr++) for (let cc = c - 1; cc <= c + 1; cc++) { const p = (rr >= 0 && rr < g.gridSizeY && cc >= 0 && cc < g.gridSizeX) ? g.grid[rr][cc] : null; if (p && p.player === 1) { ok = false; break; } } if (ok) return { row: r, col: c }; } return null; })()`);
        assert(emptyArea, '找不到无己方单位的区域');
        // 本地生命周期用例不测雾；关闭迷雾点击门槛，确保空区域点击能进入卡牌结算（否则鼠标处理会直接忽略雾内格）
        await evalJS(`(() => { if (game.fogOfWarManager) game.fogOfWarManager.fogEnabled = false; return true; })()`);

        await check('CL1 点卡进入选目标：手牌 DOM/数组/AP 均不变，卡牌仍在手牌中并高亮选中；hover 显示 3×3 预览', async () => {
            await setHand(['battle_medic', 'battle_armor'], 8);
            const before = await state();
            assert(before.hand.length === 2 && before.dom.length === 2 && before.ap === 8, '前置手牌/AP不对：' + q(before));
            await evalJS(`document.querySelector('#current-player-cards .card.card-battle_medic').click(); true`);
            await waitFor(async () => await evalJS(`!!game.cardManager.usingCard`), 5000, '进入选目标');
            const st = await state();
            assert(st.using === 'battle_medic' && st.hand.length === 2 && st.dom.length === 2, '点卡后卡牌从手牌消失（旧预删行为）：' + q(st));
            assert(st.dom.some(c => /card-battle_medic/.test(c)) && st.selected === 1, '手牌 DOM 中卡牌消失/未选中：' + q(st));
            assert(st.ap === 8 && st.hint === true, '点卡阶段 AP/提示不对：' + q(st));
            await hoverCell(target.row, target.col);
            const pv = await state();
            assert(pv.preview >= 3, '选目标 hover 未显示 3×3 预览：' + q({ preview: pv.preview, target }));
            return `点击后：手牌数组/ DOM 仍 2 张（含 .card-battle_medic.selected），AP 8 未扣；预览 ${pv.preview} 格`;
        });

        await check('CL2 Esc / 取消按钮 / 右键 均取消：卡牌始终留在手牌 DOM 与数组、AP 不变、无返还/复制', async () => {
            await pressEscape();
            let st = await state();
            assert(st.using === null && st.hint === false && st.preview === 0, 'Esc 未退出选目标/清预览：' + q(st));
            assert(st.hand.length === 2 && st.dom.length === 2 && st.dom.some(c => /card-battle_medic/.test(c)) && st.ap === 8 && st.selectedDom === 0, 'Esc 取消后手牌/AP 变化：' + q(st));
            // 再点 → 取消按钮
            await evalJS(`document.querySelector('#current-player-cards .card.card-battle_medic').click(); true`);
            await waitFor(async () => await evalJS(`!!game.cardManager.usingCard`), 5000, '再次进入选目标');
            await evalJS(`document.getElementById('card-use-cancel').click(); true`);
            await sleep(200);
            st = await state();
            assert(st.using === null && st.hint === false && st.hand.length === 2 && st.dom.length === 2 && st.ap === 8, '取消按钮后状态不对：' + q(st));
            // 再点 → 右键取消
            await evalJS(`document.querySelector('#current-player-cards .card.card-battle_medic').click(); true`);
            await waitFor(async () => await evalJS(`!!game.cardManager.usingCard`), 5000, '第三次进入选目标');
            await evalJS(`document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window })); true`);
            await sleep(200);
            st = await state();
            assert(st.using === null && st.hand.length === 2 && st.dom.length === 2 && st.dom.some(c => /card-battle_medic/.test(c)) && st.ap === 8 && st.selectedDom === 0, '右键取消后状态不对：' + q(st));
            return 'Esc / × / 右键三次取消后：手牌始终 ["battle_medic","battle_armor"]、DOM 2 张、AP 8、无重复牌';
        });

        await check('CL3 成功使用战地医疗：此刻卡才消失、AP 8→5、治疗生效；普通手牌剩护甲修复', async () => {
            await evalJS(`document.querySelector('#current-player-cards .card.card-battle_medic').click(); true`);
            await waitFor(async () => await evalJS(`!!game.cardManager.usingCard`), 5000, '进入选目标');
            await clickCell(target.row, target.col);
            await waitFor(async () => await evalJS(`!game.cardManager.usingCard && game.cardManager.playerCards[1].length === 1`), 8000, '成功结算并移牌');
            const st = await state();
            assert(q(st.hand) === q(['battle_armor']) && st.dom.length === 1 && st.dom[0].includes('card-battle_armor'), '成功后手牌应只剩护甲修复：' + q(st));
            assert(st.ap === 5 && st.selectedDom === 0 && st.preview === 0 && st.hint === false, '成功后 AP/选中/预览状态不对：' + q(st));
            const unit = await evalJS(`(() => { const p = game.unitRegistry.getById(${q(target.unitId)}); return p ? { temp: p.tempHealth || 0, hp: p.health } : null; })()`);
            assert(unit && (unit.temp >= target.temp + 6 || unit.hp > target.hp), '战地医疗未生效：' + q({ target, unit }));
            return `成功后才移出 .card-battle_medic：手牌 2→1（["battle_armor"]）、AP 8→5、目标 temp ${target.temp}→${unit.temp}`;
        });

        await check('CL4 失败（无合法目标）同样保留卡牌与 AP：护甲修复点空区域后手牌/DOM 仍在、AP 不变', async () => {
            await setHand(['battle_armor'], 8);
            await evalJS(`document.querySelector('#current-player-cards .card.card-battle_armor').click(); true`);
            await waitFor(async () => await evalJS(`!!game.cardManager.usingCard`), 5000, '护甲修复选目标');
            await clickCell(emptyArea.row, emptyArea.col);
            await waitFor(async () => await evalJS(`!game.cardManager.usingCard`), 5000, '失败后退出选目标');
            await sleep(200);
            const st = await state();
            assert(st.using === null && st.hint === false && st.preview === 0, '失败后选目标 UI 未清：' + q(st));
            assert(q(st.hand) === q(['battle_armor']) && st.dom.length === 1 && st.dom[0].includes('card-battle_armor'), '失败后手牌/DOM 丢失：' + q(st));
            assert(st.ap === 8 && st.selectedDom === 0, '失败后 AP 变化（应不扣不退）：' + q(st));
            // 失败后还能再次点击并取消，证明卡牌仍可正常使用
            await evalJS(`document.querySelector('#current-player-cards .card.card-battle_armor').click(); true`);
            await waitFor(async () => await evalJS(`!!game.cardManager.usingCard`), 5000, '失败后再次选择');
            await pressEscape();
            const st2 = await state();
            assert(st2.using === null && q(st2.hand) === q(['battle_armor']) && st2.dom.length === 1 && st2.ap === 8, '失败后再取消异常：' + q(st2));
            return `空区域 (${emptyArea.row},${emptyArea.col}) 失败：手牌/DOM 仍 ["battle_armor"]、AP 8 不变；可再次选卡并 Esc 取消`;
        });

        await check('CL5 同名牌按索引精确使用：两张相同卡只消失被点的那张，剩 1 张；全程 0 页面异常', async () => {
            await setHand(['rolling_connection', 'rolling_connection'], 10);
            await evalJS(`game.scrollingMap = true; true`);
            // 第一张在已激活状态下失败：保留 2 张
            await evalJS(`document.querySelectorAll('#current-player-cards .card.card-rolling_connection')[0].click(); true`);
            await sleep(300);
            let st = await state();
            assert(st.using === null && st.hand.length === 2 && st.dom.length === 2 && st.ap === 10, '已激活失败应保留 2 张/AP10：' + q(st));
            // 关闭滚动后再次点第 1 张（index 0）：成功 → 只剩 1 张且 AP 10→7
            await evalJS(`game.scrollingMap = false; true`);
            await evalJS(`document.querySelectorAll('#current-player-cards .card.card-rolling_connection')[0].click(); true`);
            await waitFor(async () => await evalJS(`game.cardManager.playerCards[1].length === 1 && !game.cardManager.usingCard`), 5000, '滚动联通成功移牌');
            st = await state();
            const scrollOn = await evalJS('game.scrollingMap');
            assert(q(st.hand) === q(['rolling_connection']) && st.dom.length === 1 && st.ap === 7 && scrollOn === true, '同名牌使用/AP不对：' + q({ ...st, scrollOn }));
            assert(pageErrors.length === 0, '页面异常：' + pageErrors.slice(0, 3).join(' | '));
            return '已激活失败留 2 张/AP10；成功后只移 1 张（剩 1 张）、AP 10→7；0 异常';
        });
    } catch (err) {
        console.error('\n环境/脚本错误：' + err.stack);
        process.exitCode = 2;
    } finally {
        if (cdp) cdp.close(); try { edge && edge.kill(); } catch (_) {} try { server && server.kill(); } catch (_) {} await sleep(300); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length, failed = results.length - passed;
    console.log('\n' + '─'.repeat(62));
    console.log('本机卡牌生命周期浏览器结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed || process.exitCode ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
