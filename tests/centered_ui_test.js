#!/usr/bin/env node
/**
 * centered_ui_test.js — “不再居中遮挡”真实浏览器验证（2026-12-19）
 * 检查：消息/同步/HUD/控制说明/训练/存档/账号/开始页选择/胜利 均不覆盖屏幕中心、非阻塞、可关闭；
 *      原生 alert 已被角落通知接管；面板打开不改变地图布局。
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
const GEOM = `(() => {
    const cx = innerWidth / 2, cy = innerHeight / 2;
    const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom, coversCenter: r.left <= cx && r.right >= cx && r.top <= cy && r.bottom >= cy, centerHit: r.left <= cx && r.right >= cx && r.top <= cy && r.bottom >= cy }; };
    const hit = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false; return document.elementFromPoint(cx, cy) === el || el.contains(document.elementFromPoint(cx, cy)); };
    return { cx, cy, rect, hit };
})()`;

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-centered-ui-'));
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null;
    const pageErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'ignore', 'ignore'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        const suffix = Date.now().toString(36);
        const reg = await (await fetch(base + '/api/accounts/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'ui_audit_' + suffix, password: 'pass-123456', displayName: 'UI检查' }) })).json();
        assert(reg.ok && reg.token, '注册失败');
        edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1400,960', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load'); await sleep(350); };
        const waitGame = async (cond) => { await waitFor(async () => await evalJS(`typeof game !== 'undefined' && !!game.turnManager && !!(${cond})`), 30000, 'game ' + cond); await sleep(400); };

        console.log('\n居中/阻塞 UI 审计验证（真实 Edge）\n' + '='.repeat(52));

        await check('UI1 开始页：选择列表/home modal 与账号面板改为右侧抽屉（不覆盖中心、pointer-events:none、可关闭）', async () => {
            await goto(base + '/start.html');
            await evalJS(`localStorage.setItem('warpiece.account.token', ${q(reg.token)}); localStorage.setItem('warpiece.account.profile', JSON.stringify(${q(reg.account)})); true`);
            await goto(base + '/start.html');
            await evalJS(`showModal('测试选择', [], null, '空列表'); true`);
            await waitFor(async () => await evalJS(`document.getElementById('modal-overlay').classList.contains('active')`), 5000, 'modal active');
            const m1 = await evalJS(`(() => { const G = ${GEOM}; const ov = document.getElementById('modal-overlay'), box = ov.querySelector('.modal-content'); return { ovPe: getComputedStyle(ov).pointerEvents, box: G.rect(box), ovCovers: G.rect(ov).coversCenter, boxCovers: G.rect(box).coversCenter, hit: G.hit(box) }; })()`);
            assert(m1.ovPe === 'none' && !m1.boxCovers && !m1.hit, '开始页 modal 仍居中/阻塞：' + q(m1));
            await evalJS(`document.getElementById('modal-close').click(); true`);
            await waitFor(async () => await evalJS(`!document.getElementById('modal-overlay').classList.contains('active')`), 4000, 'modal 关闭');
            // 账号面板
            await evalJS(`window.AccountPanel && AccountPanel.open && AccountPanel.open(); true`);
            await waitFor(async () => await evalJS(`!document.getElementById('ap-modal').hidden`), 5000, 'ap-modal open');
            const m2 = await evalJS(`(() => { const G = ${GEOM}; const ov = document.getElementById('ap-modal'), card = ov.querySelector('.ap-card'); return { ovPe: getComputedStyle(ov).pointerEvents, cardCovers: G.rect(card).coversCenter, ovCovers: G.rect(ov).coversCenter, hit: G.hit(card) }; })()`);
            assert(m2.ovPe === 'none' && !m2.cardCovers && !m2.hit, '开始页账号面板仍居中/阻塞：' + q(m2));
            await evalJS(`document.querySelector('#ap-modal .ap-close').click(); true`);
            await waitFor(async () => await evalJS(`document.getElementById('ap-modal').hidden`), 4000, 'ap-modal close');
            return `modal pointer-events=none、不覆盖中心；账号面板同（中心命中=${m2.hit}），均可关闭`;
        });

        await check('UI2 进入热座对局：#message/#sync 指示/控制说明/训练/存档/账号/胜利 全部角落化、不覆盖中心、可关闭', async () => {
            await evalJS(`document.getElementById('online-battle-btn') ? 0 : 0; true`);
            await evalJS(`(() => { window.scrollTo(0,0); const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('热座对战')); b.click(); return true; })()`);
            await waitFor(async () => await evalJS(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('开始新游戏')); if(!b) return false; b.click(); return true; })()`), 8000, '点击开始新游戏');
            await waitFor(async () => await evalJS(`location.pathname === '/index.html'`), 25000, 'index');
            await waitGame('true');
            // Cloud-5：新局直接进入公开选卡；P1 确认自动切 P2，确认后进入布阵。
            await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, '公开选卡界面');
            await sleep(250);
            for (const seat of [1, 2]) {
                await evalJS(`LoadoutSelection.applyRecommend(); true`); await sleep(160);
                await evalJS(`LoadoutSelection.confirmCurrent(); true`); await sleep(160);
                if (seat === 1) await waitFor(async () => await evalJS(`!!document.querySelector('.public-army[data-seat="2"][data-active="true"]')`), 10000, 'P2 公开选卡');
            }
            await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, '选卡完成');
            await waitGame(`game.gameMode === 'deployment' && game.isPreparationPhase`);
            await waitFor(async () => await evalJS(`!!(!game.isPreparationPhase || game.trainingManager)`), 8000, 'game ready');
            // Cloud-5：放双方军旗→结束准备→双方密封提交（0 弃拍）→揭晓并关闭，进入可交互战斗 UI。
            if (await evalJS(`!!game.isPreparationPhase`)) {
                for (const pid of [1, 2]) {
                    const placed = await evalJS(`(() => {
                        const g = game, fm = g.fortificationManager, pid = ${pid};
                        const s = pid === 1 ? 0 : Math.floor(g.gridSizeX / 2), e = pid === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
                        let banner = false;
                        for (let r = 1; r < g.gridSizeY - 2 && !banner; r++) for (let c = s + 1; c < e - 3 && !banner; c++) {
                            if (g.grid[r] && g.grid[r][c]) continue;
                            const res = fm.placeDeploymentBuilding('banner', r, c, pid, 'horizontal');
                            if (res && res.ok) banner = true;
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
            }
            await sleep(350);
            const beforeLayout = await evalJS(`(() => { const G = ${GEOM}; const r = document.getElementById('map-container').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, msg: G.rect(document.getElementById('message')) }; })()`);

            // 1) showMessage → 角落 toaster，不挡中心，可点 × 关闭
            await evalJS(`game.displayManager.showMessage('居中审计提示'); true`);
            const msg = await evalJS(`(() => { const G = ${GEOM}; const m = document.getElementById('message'); const c = document.getElementById('message-close'); return { shown: m.classList.contains('show'), text: m.textContent, rect: G.rect(m), covers: G.rect(m).coversCenter, hit: G.hit(document.getElementById('message-wrap')), pe: getComputedStyle(m).pointerEvents, closeVisible: getComputedStyle(c).display !== 'none' }; })()`);
            assert(msg.shown && msg.text === '居中审计提示' && !msg.covers && !msg.hit && msg.closeVisible, '#message 仍居中/挡点击/无关闭：' + q(msg));
            await evalJS(`document.getElementById('message-close').click(); true`);
            await sleep(120);
            assert(!(await evalJS(`document.getElementById('message').classList.contains('show')`)), '#message 点 × 后未关闭');
            // 2) 原生 alert 已被接管为角落通知（不弹原生居中框）
            assert(await evalJS(`window.alert !== window.WpNotify._nativeAlert`), 'window.alert 未接管');
            await evalJS(`window.alert('测试警告：金币不足'); true`);
            await sleep(150);
            const alertBox = await evalJS(`(() => { const G = ${GEOM}; const m = document.getElementById('message'); return { shown: m.classList.contains('show'), text: m.textContent, covers: G.rect(m).coversCenter, history: WpNotify.getLog().slice(-1)[0] }; })()`);
            assert(alertBox.shown && /金币不足/.test(alertBox.text) && !alertBox.covers, 'alert 未转成角落提示：' + q(alertBox));
            await evalJS(`document.getElementById('message-close').click(); true`);

            // 3) 同步状态胶囊：左下小条、非阻塞、可关闭且清定时器
            await evalJS(`(() => { game._showSyncOverlay('同步测试'); return true; })()`);
            const sync = await evalJS(`(() => { const G = ${GEOM}; const o = document.getElementById('sync-waiting-overlay'); const c = o && o.querySelector('.sync-waiting-content'); return { display: o && getComputedStyle(o).display, pe: o && getComputedStyle(o).pointerEvents, covers: o && G.rect(c).coversCenter, rect: c && G.rect(c), hasClose: !!(o && o.querySelector('.sync-close')) }; })()`);
            assert(sync.display === 'flex' && sync.pe === 'none' && !sync.covers && sync.hasClose, '同步遮罩仍居中/阻塞：' + q(sync));
            await evalJS(`(() => { game._waitingForTurnAck = true; game._turnAckTimeout = setTimeout(() => { if (game._waitingForTurnAck) game._showSyncOverlay('不应回来'); }, 200); document.querySelector('.sync-close').click(); return true; })()`);
            await sleep(500);
            assert(!(await evalJS(`getComputedStyle(document.getElementById('sync-waiting-overlay')).display !== 'none' || game._waitingForTurnAck`)), 'sync-close 未清定时器/等待状态');
            // 4) 控制说明：右侧抽屉，F1/Esc/× 可关
            await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', code: 'F1', keyCode: 112, which: 112, bubbles: true })); true`);
            const ctrl = await evalJS(`(() => { const G = ${GEOM}; const o = document.getElementById('controls-overlay'); const c = o.querySelector('.controls-content'); return { active: o.classList.contains('active'), pe: getComputedStyle(o).pointerEvents, covers: G.rect(c).coversCenter, hit: G.hit(c), closeVisible: !!document.getElementById('controls-close'), hint: c.querySelector('.close-hint').textContent }; })()`);
            assert(ctrl.active && ctrl.pe === 'none' && !ctrl.covers && !ctrl.hit && ctrl.closeVisible && /F1/.test(ctrl.hint) && /Esc/.test(ctrl.hint), '控制说明仍居中/无法关闭：' + q(ctrl));
            await evalJS(`document.getElementById('controls-close').click(); true`);
            await sleep(100);
            assert(!(await evalJS(`document.getElementById('controls-overlay').classList.contains('active')`)), '#controls-close 未关闭');
            await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', code: 'F1', keyCode: 112, which: 112, bubbles: true })); true`);
            await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); true`);
            await sleep(100);
            assert(!(await evalJS(`document.getElementById('controls-overlay').classList.contains('active')`)), 'Esc 未关闭控制说明');

            // 5) 训练面板：右侧抽屉
            const train = await evalJS(`(() => { const G = ${GEOM}; const u = { type: 'sword_warrior', proficiency: 0, player: game.playerManager.currentPlayerId }; try { game.trainingManager.showDirectTrainingSelection(u); } catch (e) { return { error: e.message }; } const o = document.querySelector('.training-modal-overlay'); if (!o) return { error: 'no modal' }; const w = o.querySelector('.training-window'); return { pe: getComputedStyle(o).pointerEvents, covers: G.rect(w).coversCenter, hit: G.hit(w), close: !!document.getElementById('close-direct-training') }; })()`);
            assert(!train.error && train.pe === 'none' && !train.covers && !train.hit && train.close, '训练面板仍居中/阻塞：' + q(train));
            await evalJS(`document.getElementById('close-direct-training').click(); true`);
            await sleep(120);
            assert(!(await evalJS(`!!document.querySelector('.training-modal-overlay') || game.trainingManager.trainingWindowOpen`)), '训练面板未关闭');

            // 6) 存档面板：右下角浮层、不覆盖中心、不改变地图布局、× 可关
            const accountOk = await evalJS(`(() => { const g = game; if (g.isAIControlledTurn && g.isAIControlledTurn()) return 'ai-turn'; const a = g.displayManager && g.displayManager._currentSaveAccount && g.displayManager._currentSaveAccount(); return a ? 'ok' : 'no-account'; })()`);
            if (accountOk === 'ok') {
                await evalJS(`document.getElementById('save-game-button').click(); true`);
                await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 6000, 'save modal');
                const save = await evalJS(`(() => { const G = ${GEOM}; const o = document.querySelector('.save-modal-overlay'); const m = o.querySelector('.save-modal'); const r = document.getElementById('map-container').getBoundingClientRect(); return { ovPe: getComputedStyle(o).pointerEvents, pe: getComputedStyle(m).pointerEvents, covers: G.rect(m).coversCenter, hit: G.hit(m), close: !!document.getElementById('close-save-modal'), map: { x: r.left, y: r.top, w: r.width, h: r.height } }; })()`);
                assert(save.ovPe === 'none' && save.pe === 'auto' && !save.covers && !save.hit && save.close, '存档面板仍居中/阻塞：' + q(save));
                assert(save.map.x === beforeLayout.x && save.map.y === beforeLayout.y && save.map.w === beforeLayout.w && save.map.h === beforeLayout.h, '存档面板改变了地图布局：' + q({ before: beforeLayout, after: save.map }));
                await evalJS(`document.getElementById('close-save-modal').click(); true`);
                await sleep(120);
                assert(!(await evalJS(`!!document.querySelector('.save-modal-overlay')`)), '#close-save-modal 未关闭');
            }
            // 7) 游戏内账号面板：右侧抽屉、非阻塞、× 可关
            await evalJS(`AccountPanel.open(); true`);
            await waitFor(async () => await evalJS(`!document.getElementById('ap-modal').hidden`), 5000, 'ap-modal game');
            const ap = await evalJS(`(() => { const G = ${GEOM}; const o = document.getElementById('ap-modal'); const c = o.querySelector('.ap-card'); return { pe: getComputedStyle(o).pointerEvents, covers: G.rect(c).coversCenter, hit: G.hit(c) }; })()`);
            assert(ap.pe === 'none' && !ap.covers && !ap.hit, '游戏内账号面板仍居中/阻塞：' + q(ap));
            await evalJS(`document.querySelector('#ap-modal .ap-close').click(); true`);
            await sleep(120);
            // 8) 胜利卡片：角落非阻塞，× 存在
            await evalJS(`game.displayManager.showVictoryScreen('测试获胜！'); true`);
            const vin = await evalJS(`(() => { const G = ${GEOM}; const o = document.querySelector('.victory-overlay'); const c = o && o.querySelector('.victory-content'); return o ? { pe: getComputedStyle(o).pointerEvents, covers: G.rect(c).coversCenter, hit: G.hit(c), close: !!o.querySelector('.victory-close'), text: o.innerText } : null; })()`);
            assert(vin && vin.pe === 'none' && !vin.covers && !vin.hit && vin.close && /测试获胜/.test(vin.text), '胜利卡片仍居中/阻塞：' + q(vin));
            await evalJS(`(() => { const o = document.querySelector('.victory-overlay'); if (o) o.remove(); return true; })()`);
            assert(pageErrors.length === 0, '页面异常：' + pageErrors.slice(0, 3).join(' | '));
            return `message/sync/controls/training/save/account/victory 均不覆盖中心且不挡中心点击${accountOk === 'ok' ? '；存档面板打开时地图布局不变' : '（当前 AI 回合跳过存档面板）'}`;
        });

        await check('UI3 候选阵型 X 长矛真实界面：选中显示 4 方向 8 格；首次自动攻击后仅显示锁定方向 2 格（候选仍 4 个）', async () => {
            const out = await evalJS(`(async () => {
                const g = game;
                // UI3 专门验证“布阵阶段不自动攻击/锁定、进入战斗后才锁定”的界面语义；
                // 无论前序 UI2 是否已实际开战，这里显式切回布阵态作为受控夹具。
                g.isPreparationPhase = true; g.preparationPhasePlayer = 1;
                for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
                g.selectedPiece = null; g.selectedPieces = [];
                g.playerManager.currentPlayerId = 1;
                // 动态找一块 3×3 非水空地（当前地图高度可能不平；放好后统一设同高度，保证 X 形四楔形均成立）
                let origin = null;
                for (let r = 5; r < g.gridSizeY - 6 && !origin; r++) {
                    for (let c = 5; c < g.gridSizeX - 6 && !origin; c++) {
                        if (g.isPreparationPhase && c + 3 >= Math.floor(g.gridSizeX / 2)) continue;
                        let ok = true;
                        for (let dr = 0; dr < 3 && ok; dr++) for (let dc = 0; dc < 3; dc++) {
                            if (g.grid[r + dr] && g.grid[r + dr][c + dc]) { ok = false; break; }
                            const cell = g.gridManager && g.gridManager.getCellData(r + dr, c + dc);
                            if (cell && cell.terrainType === 'water') { ok = false; break; }
                        }
                        if (ok) origin = [r, c];
                    }
                }
                if (!origin) return { error: 'no 3x3 dry area' };
                const [or, oc] = origin;
                const X = [[or, oc], [or, oc + 2], [or + 1, oc + 1], [or + 2, oc], [or + 2, oc + 2]];
                for (const [r, c] of X) {
                    if (!g.placePiece(r, c, 1, 'spearman')) return { error: 'place spear ' + r + ',' + c };
                    g.grid[r][c].height = 0;
                }
                const center = g.grid[or + 1][oc + 1];
                g.formationManager.refreshRegistry();
                const fs = g.formationManager.getFormationsForPiece(center.id);
                const upOption = g.formationManager.getAttackOptionsForPiece(center).find(o => o.direction === 'up');
                if (!upOption || upOption.cells.length !== 2) return { error: 'no up option: ' + JSON.stringify(g.formationManager.getAttackOptionsForPiece(center).map(o => ({ d: o.direction, n: o.cells.length }))) };
                g.spearmanManager.showAttackIndicators([center]);
                const readInd = () => [...document.querySelectorAll('.spear-attack')].map(e => e.dataset.row + ',' + e.dataset.col).sort();
                const ind1 = readInd();
                // 在中心 up 范围的一个格放 P2 目标（直接放网格，绕开布阵半区入口限制）
                const targetCell = upOption.cells.find(c => c.row >= 0 && c.row < g.gridSizeY && c.col >= 0 && c.col < g.gridSizeX && !g.grid[c.row][c.col]);
                if (!targetCell) return { error: 'no target cell in up range' };
                const EnemyUnit = center.constructor;
                const enemy = new EnemyUnit(2, targetCell.row, targetCell.col, 'civilian');
                enemy.id = 'ui3_candidate_target';
                enemy.health = enemy.maxHealth = 90;
                g.grid[targetCell.row][targetCell.col] = enemy;
                g.formationManager.checkAllFormations(1);
                if (!g.isPreparationPhase || enemy.health !== 90 || center.autoAttackRangeLock) return { error: '布阵阶段不应自动攻击或锁定' };
                g.isPreparationPhase = false;
                try { g.formationManager.checkAllFormations(1); }
                finally { g.isPreparationPhase = true; }
                const lock = center.autoAttackRangeLock;
                g.spearmanManager.showAttackIndicators([center]);
                const ind2 = readInd();
                return {
                    formations: fs.length, ind1, ind2,
                    lock: lock ? { direction: lock.direction, kind: lock.kind, hasCells: Object.prototype.hasOwnProperty.call(lock, 'cells') } : null,
                    enemyHp: enemy.health,
                    candidatesAfter: g.formationManager.getFormationsForPiece(center.id).length,
                    upCells: upOption.cells.map(c => c.row + ',' + c.col).sort()
                };
            })()`);
            assert(out && !out.error, '页面执行失败：' + q(out));
            assert(out.formations === 4, '中心应属于 4 个候选阵型，实际 ' + out.formations);
            assert(out.ind1.length === 8, '首次自动攻击前选中应显示 8 个范围格，实际 ' + q(out.ind1));
            const allOptCells = out.ind1.slice().sort();
            assert(allOptCells.length === 8 && new Set(allOptCells).size === 8, '8 格范围应互不重复：' + q(allOptCells));
            assert(out.lock && out.lock.direction === 'up', '首次自动攻击后应锁定 up，实际 ' + q(out.lock));
            assert(out.lock.kind === 'spearman_wedge' && out.lock.hasCells === false, '长矛锁只保存方向元数据、不保存绝对 cells：' + q(out.lock));
            assert(out.enemyHp < 90, '首次自动攻击应命中 up 范围敌人，HP=' + out.enemyHp);
            assert(out.ind2.length === 2 && q(out.ind2) === q(out.upCells), '锁定后选中应只显示 up 2 格：' + q({ ind2: out.ind2, up: out.upCells }));
            assert(out.candidatesAfter === 4, '锁定后候选阵型仍应 4 个（仅范围锁定），实际 ' + out.candidatesAfter);
            return `界面范围 8→2（up：${out.upCells.join(' / ')}）；仅锁 up 方向（无绝对 cells）；候选仍 4 个`;
        });
    } finally {
        if (cdp) cdp.close(); try { edge && edge.kill(); } catch (_) {} try { server && server.kill(); } catch (_) {} await sleep(350); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length, failed = results.length - passed;
    console.log('\n' + '─'.repeat(52));
    console.log('居中/非阻塞 UI 验证结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
