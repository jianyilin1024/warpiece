#!/usr/bin/env node
/**
 * settings_refresh_ui_test.js — 2026-12-20 体验升级真实 Edge 验证
 *
 * 覆盖：
 *  S1 旧左下角主题药丸移除 → “设置”按钮；设置面板含：战争迷雾、5 主题、高度数字、等高边缘、格线、紧凑模式、恢复默认；
 *  S2 随机地图设置（长宽 + 可拖拽权重 + 预设 + 均匀型）：面板默认 50×30 / 权重合计 100；
 *     修改长宽 + 多水体预设 → 进入标准局后尺寸/分布/权重确实生效；
 *  S3 高度数字：设置开关 → 显示在格右下角、无深色衬底、小号低对比；与 Shift+H 小面板同步；
 *  S4 热座默认迷雾开启 → 设置关闭/开启实时生效；结束 P1 回合后刷新页面（Page.reload）不重开：
 *     自动续玩恢复当前玩家/回合/单位/迷雾状态，模式选择不重现；
 *  S5 刷新离开后重新开始新游戏：明确新局不会误恢复旧局（默认迷雾开启偏好重置后）。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const ART = path.join(ROOT, '.out', 'qa', 'turn73');
fs.mkdirSync(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
function findEdge() { return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', path.join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/Application/msedge.exe')].find(p => fs.existsSync(p)); }
async function waitFor(fn, timeout = 30000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(160); } throw new Error('等待超时：' + label + (last ? ' / ' + last.message : '')); }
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
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-settings-refresh-'));
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let server = null, edge = null, cdp = null;
    const pageErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') }, stdio: ['ignore', 'ignore', 'ignore'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        edge = spawn(edgePath, ['--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 30000, 'load'); await sleep(400); };
        const waitGame = async (cond = 'true', label = 'game', timeout = 30000) => { await waitFor(async () => await evalJS(`typeof game !== 'undefined' && !!game && !!game.turnManager && (${cond})`), timeout, label); await sleep(350); };
        const shot = async (name) => { try { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(ART, name), Buffer.from(r.data, 'base64')); } catch (_) { /* ignore */ } };
        const click = async (sel) => { await evalJS(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('找不到元素 ${sel.replace(/'/g, '')}'); el.click(); return true; })()`); await sleep(220); };
        const clickText = async (text) => { await evalJS(`(() => { const el = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes(${JSON.stringify(text)})); if (!el) throw new Error('找不到按钮 ${text}'); el.click(); return true; })()`); await sleep(260); };
        const passPublicLoadout = async () => {
            await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, '公开选卡打开');
            await sleep(250);
            for (const seat of [1, 2]) {
                await evalJS(`LoadoutSelection.applyRecommend(); true`); await sleep(180);
                await evalJS(`LoadoutSelection.confirmCurrent(); true`); await sleep(180);
                if (seat === 1) await waitFor(async () => await evalJS(`!!document.querySelector('.public-army[data-seat="2"][data-active="true"]')`), 10000, 'P2 公开选卡');
            }
            await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, '公开选卡完成');
            await sleep(450);
        };
        const placeBanner = async (pid) => {
            const placed = await evalJS(`(() => {
                const g = game, fm = g.fortificationManager, pid = ${pid};
                const s = pid === 1 ? 0 : Math.floor(g.gridSizeX / 2), e = pid === 1 ? Math.floor(g.gridSizeX / 2) : g.gridSizeX;
                for (let r = 1; r < g.gridSizeY - 2; r++) for (let c = s + 1; c < e - 3; c++) {
                    if (g.grid[r] && g.grid[r][c]) continue;
                    const res = fm.placeDeploymentBuilding('banner', r, c, pid, 'horizontal');
                    if (res && res.ok) return { ok: true, row: r, col: c };
                }
                return { ok: false };
            })()`);
            assert(placed.ok, 'P' + pid + ' 军旗布置失败：' + q(placed));
            const unit=await evalJS(`(() => {
                const g=game,pid=${pid};
                const lo=(g.deploymentConfig&&g.deploymentConfig.loadouts&&g.deploymentConfig.loadouts[pid])||{};
                const types=(lo.units||[]).filter(Boolean);
                const s=pid===1?0:Math.floor(g.gridSizeX/2),e=pid===1?Math.floor(g.gridSizeX/2):g.gridSizeX;
                for(let r=1;r<g.gridSizeY-1;r++)for(let c=s+1;c<e-1;c++){
                    if(g.grid[r]&&g.grid[r][c])continue;
                    for(const type of types){
                        const check=g.buildingManager.checkDeploymentPlacement(r,c,type,pid);
                        if(!check||!check.ok)continue;
                        const p=g.buildingManager.placeDeploymentUnit(r,c,type,pid);
                        if(p)return {ok:true,type,row:r,col:c};
                    }
                }
                return {ok:false};
            })()`);
            assert(unit.ok, 'P' + pid + ' 布阵放置已选单位失败：' + q(unit));
            await sleep(140);
        };
        const enterBattleWithAuction = async () => {
            for (const pid of [1, 2]) {
                await placeBanner(pid);
                await click('#preparation-skip-button');
                if (pid === 1) await waitFor(async () => await evalJS(`game.preparationPhasePlayer === 2`), 10000, '切到P2布阵');
            }
            await waitFor(async () => await evalJS(`game.mercenaryManager && game.mercenaryManager.pending`), 10000, '佣兵密封报价');
            await evalJS(`(() => { const m = game.mercenaryManager; for (const pid of [1, 2]) if (!m.state.submitted.includes(pid)) m.submit(pid, m.state.lots.map(() => 0)); return true; })()`);
            await waitFor(async () => await evalJS(`(() => { const d = document.getElementById('mercenary-dialog'); return !!d && d.open && !game.mercenaryManager.pending; })()`), 8000, '佣兵揭晓');
            await evalJS(`document.querySelector('#mercenary-dialog button').click(); true`);
            await waitFor(async () => await evalJS(`!document.getElementById('mercenary-dialog').open`), 4000, '关闭佣兵结果');
            await sleep(250);
        };

        await goto(base + '/start.html');
        // 从干净偏好开始
        await evalJS(`localStorage.removeItem('wp.settings.v1'); localStorage.removeItem('wp.uiTheme'); localStorage.removeItem('wp.compactMode'); sessionStorage.clear(); true`);
        await goto(base + '/start.html');

        console.log('\n设置面板 / 随机地图 / 高度数字 / 刷新自动续玩（真实 Edge）\n' + '='.repeat(76));

        await check('S0 Cloud-5 新局主页：随机地图/两档金币/个人库直接可见；在线房间仍只显示排兵布阵', async () => {
            const onlineDefault = await evalJS(`(() => { const r = document.querySelector('input[name="room-mode"]:checked'); const labels = [...document.querySelectorAll('.mode-radio-label')].filter(x => { const lab = x.closest('.mode-radio'); return getComputedStyle(x).display !== 'none' && (!lab || getComputedStyle(lab).display !== 'none'); }).map(x => x.textContent.trim()); return { value: r && r.value, labels }; })()`);
            assert(onlineDefault.value === 'deployment', '在线创建房间默认模式应为排兵布阵（deployment）：' + q(onlineDefault));
            assert(onlineDefault.labels.some(x => x.includes('排兵布阵模式')) && !onlineDefault.labels.some(x => x === '经营模式'), '在线房间只应显示排兵布阵模式（经营模式入口应隐藏）：' + q(onlineDefault.labels));
            await clickText('热座对战');
            await waitFor(async () => await evalJS(`!!document.getElementById('random-map-panel') && document.querySelectorAll('#random-map-panel .rmp-weight').length === 4 && document.getElementById('game-mode-screen').classList.contains('active')`), 8000, '新局主页可见');
            const page = await evalJS(`(() => { const p = document.getElementById('random-map-panel'); const r = p.getBoundingClientRect(); return { w: (document.getElementById('random-map-width') || {}).value, h: (document.getElementById('random-map-height') || {}).value, title: (document.getElementById('mode-screen-title') || {}).textContent || '', newLabel: (document.getElementById('new-game-btn') || {}).textContent || '', gold: [...document.querySelectorAll('#opening-gold option')].map(o => o.textContent.trim()), library: !!document.getElementById('library-list'), folder: !!document.getElementById('pick-folder'), oldStart: !!document.querySelector('#game-mode-screen #load-save-btn'), panelVisible: r.width > 100 && r.height > 80, modeScreen: !!document.getElementById('game-mode-screen').classList.contains('active') }; })()`);
            assert(page.w === '50' && page.h === '30' && page.panelVisible && page.modeScreen, '新局主页随机地图面板/默认尺寸不对：' + q(page));
            assert(/开始新游戏/.test(page.newLabel) && q(page.gold) === q(['512', '1024']) && page.library && page.folder, '新局主页缺新按钮/两档金币/个人库：' + q(page));
            assert(page.title === '热座对战' && page.oldStart === true, '新局主页个人库的存档库管理入口缺失或标题不对：' + q(page));
            await shot('00-cloud5-new-game-home.png');
            await goto(base + '/start.html');
            return `主页 ${page.w}×${page.h} 随机设置、金币 ${page.gold.join('/')}、个人库+文件夹入口；在线默认=${onlineDefault.value}；可见标签=${onlineDefault.labels.join(' / ')}`;
        });

        await check('S1 设置按钮取代旧主题药丸：面板含迷雾/主题/高度数字/附加显示项；主题可切；Esc 可关', async () => {
            const before = await evalJS(`({ oldSwitcher: !!document.getElementById('ui-theme-switcher'), oldToggle: !!document.getElementById('ui-theme-toggle'), settingsBtn: !!document.getElementById('ui-settings-toggle'), text: (document.getElementById('ui-settings-toggle') || {}).textContent || '', panelOpen: !!document.querySelector('#ui-settings-panel.open') })`);
            assert(!before.oldSwitcher && !before.oldToggle, '旧左下角主题药丸仍在：' + q(before));
            assert(before.settingsBtn && /设置/.test(before.text) && !before.panelOpen, '缺少设置按钮或面板默认打开：' + q(before));
            await click('#ui-settings-toggle');
            await waitFor(async () => await evalJS(`!!document.querySelector('#ui-settings-panel.open')`), 4000, 'settings open');
            const s = await evalJS(`(() => {
                const p = document.getElementById('ui-settings-panel');
                return {
                    open: p.classList.contains('open'), ariaHidden: p.getAttribute('aria-hidden'),
                    fog: !!document.getElementById('setting-fog-enabled') && !document.getElementById('setting-fog-enabled').disabled && document.getElementById('setting-fog-enabled').checked,
                    themeCount: p.querySelectorAll('.settings-theme-btn').length,
                    themes: [...p.querySelectorAll('.settings-theme-btn')].map(b => b.getAttribute('data-theme')),
                    heightNumbers: !!document.getElementById('setting-height-numbers'),
                    heightEdges: !!document.getElementById('setting-height-edges'),
                    gridLines: !!document.getElementById('setting-grid-lines'),
                    compact: !!document.getElementById('setting-compact'),
                    reset: !!document.getElementById('ui-settings-reset'),
                    rect: (() => { const r = p.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()
                };
            })()`);
            assert(s.open && s.ariaHidden === 'false' && s.fog, '设置面板状态/迷雾控件不对：' + q(s));
            assert(s.themeCount >= 4 && s.themes.includes('parchment') && s.themes.includes('obsidian') && s.themes.includes('retro') && s.themes.includes('glass'), '主题选项不全：' + q(s.themes));
            assert(s.heightNumbers && s.heightEdges && s.gridLines && s.compact && s.reset, '显示项目/附加功能不全：' + q(s));
            await shot('01-settings-start.png');
            // 切主题（通过设置面板）
            await click('.settings-theme-btn[data-theme="obsidian"]');
            await waitFor(async () => await evalJS(`document.documentElement.classList.contains('theme-obsidian')`), 4000, 'theme obsidian');
            const active = await evalJS(`({ active: (document.querySelector('.settings-theme-btn.active') || {}).getAttribute('data-theme'), get: UITheme.get() })`);
            assert(active.active === 'obsidian' && active.get === 'obsidian', '主题按钮选中状态不对：' + q(active));
            await click('.settings-theme-btn[data-theme="parchment"]');
            await waitFor(async () => await evalJS(`document.documentElement.classList.contains('theme-parchment') && UITheme.get() === 'parchment'`), 4000, 'theme parchment');
            // Esc 关闭
            await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); true`);
            await sleep(220);
            assert(!(await evalJS(`!!document.querySelector('#ui-settings-panel.open')`)), 'Esc 未关闭设置面板');
            return `设置按钮 ${before.text.trim()}；${s.themeCount} 个主题；迷雾/高度数字/等高边缘/格线/紧凑/恢复默认齐备；obsidian↔parchment 实时切换；Esc 可关`;
        });

        await check('S2 Cloud-5 新局主页随机地图：默认 50×30 / 权重合计 100；拖动自动重分配；多水体 44×24 生效到真实布阵局', async () => {
            await goto(base + '/start.html');
            await clickText('热座对战');
            await waitFor(async () => await evalJS(`!!document.getElementById('random-map-panel') && document.querySelectorAll('#random-map-panel .rmp-weight').length === 4 && document.getElementById('game-mode-screen').classList.contains('active')`), 15000, '主页随机地图面板可见');
            await sleep(350);
            const init = await evalJS(`(() => {
                const val = id => Number(document.getElementById(id).value);
                const w = (id) => Number(document.querySelector('#random-map-panel input[data-weight="' + id + '"]').value);
                const sums = ['water','plains','highlands','mountains'].reduce((s,k)=>s+w(k),0);
                const p = document.getElementById('random-map-panel');
                return { w: val('random-map-width'), h: val('random-map-height'), water: w('water'), plains: w('plains'), highlands:w('highlands'), mountains:w('mountains'), uniform: val('random-map-uniform'), sums, presets: [...p.querySelectorAll('.rmp-preset')].map(b=>b.getAttribute('data-preset')), panelVisible: p.getBoundingClientRect().width > 100 && p.getBoundingClientRect().height > 100 };
            })()`);
            assert(init.w === 50 && init.h === 30, '默认尺寸应 50×30：' + q(init));
            assert(init.sums === 100 && init.water === 8 && init.plains === 82 && init.highlands === 1 && init.mountains === 9, '默认权重应 8/82/1/9 合计100：' + q(init));
            assert(init.panelVisible, '随机地图面板不可见：' + q(init));
            assert(['classic','water','plains','highlands','mountains','uniform'].every(x => init.presets.includes(x)), '缺少预设：' + q(init.presets));
            await shot('02-random-map-panel.png');
            const drag = await evalJS(`(() => {
                const el = document.querySelector('#random-map-panel input[data-weight="water"]');
                el.value = '40'; el.dispatchEvent(new Event('input', { bubbles: true }));
                const w = k => Number(document.querySelector('#random-map-panel input[data-weight="' + k + '"]').value);
                return { water: w('water'), plains: w('plains'), highlands: w('highlands'), mountains: w('mountains'), sum: w('water')+w('plains')+w('highlands')+w('mountains'), summary: document.getElementById('random-map-summary').textContent };
            })()`);
            assert(drag.water === 40 && drag.sum === 100 && drag.plains > 0, '拖动多水体后权重未正确重分配：' + q(drag));
            await click('.rmp-preset[data-preset="water"]');
            const sized = await evalJS(`(() => {
                const ws = document.getElementById('random-map-width'), hs = document.getElementById('random-map-height');
                ws.value = '44'; ws.dispatchEvent(new Event('input', { bubbles: true }));
                hs.value = '24'; hs.dispatchEvent(new Event('input', { bubbles: true }));
                const st = RandomMapOptions.getState();
                return { state: st, widthOut: document.getElementById('random-map-width-value').textContent, heightOut: document.getElementById('random-map-height-value').textContent, summary: document.getElementById('random-map-summary').textContent };
            })()`);
            assert(sized.state.width === 44 && sized.state.height === 24 && sized.state.preset === 'water', '长宽/预设状态未写入：' + q(sized));
            assert(sized.state.weights.water === 32 && sized.widthOut === '44' && sized.heightOut === '24', '多水体预设/尺寸输出不对：' + q(sized));
            await shot('03-random-map-custom.png');
            await click('#new-game-btn');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 30000, 'index 入口');
            await passPublicLoadout();
            await waitFor(async () => await evalJS(`game.gameMode === 'deployment' && game.isPreparationPhase`), 20000, '随机布阵局就绪');
            const real = await evalJS(`(() => {
                const g = game;
                if (!g || !g.cellData) return { error: 'no game' };
                let water = 0, high = 0, mountain = 0, plain0 = 0, total = 0;
                for (const row of g.cellData) for (const c of row) { total++; if (c.terrainType === 'water') water++; else if (c.terrainType === 'mountain') mountain++; else if (c.height === 0) plain0++; if (c.terrainType === 'plains' && c.height > 0) high++; }
                return { w: g.gridSizeX, h: g.gridSizeY, waterPct: water*100/total, highPct: high*100/total, mountainPct: mountain*100/total, plain0Pct: plain0*100/total, opts: g.randomMapOptions, weights: g._lastTerrainWeights, seed: g._lastTerrainSeed, cells: total, mode: g.gameMode };
            })()`);
            assert(!real.error && real.w === 44 && real.h === 24 && real.cells === 44 * 24 && real.mode === 'deployment', '真实布阵局尺寸/模式未按设置生效：' + q(real));
            assert(real.weights && real.weights.water === 32 && real.weights.highlands === 4 && real.weights.mountains === 20, '真实对局权重未传入生成器：' + q(real.weights));
            assert(real.waterPct > 16, '多水体预设下实际水体应明显偏多（>16%），实际 ' + real.waterPct.toFixed(1) + '%');
            assert(real.highPct < 12, '多水体预设不应大量高原，实际 ' + real.highPct.toFixed(1) + '%');
            await enterBattleWithAuction();
            return `默认 50×30 / 8·82·1·9；拖至水40 → ${drag.plains}/${drag.highlands}/${drag.mountains}（合计${drag.sum}）；多水体 44×24 实际 水${real.waterPct.toFixed(1)}% / 平原0 ${real.plain0Pct.toFixed(1)}% / 高原${real.highPct.toFixed(1)}% / 山${real.mountainPct.toFixed(1)}%`;
        });

        await check('S3 高度数字：设置开关即时显示；位于当前格右下角、无深色衬底、小号低对比；与 Shift+H 显示小面板同步', async () => {
            // 打开设置 → 勾选高度数字
            await click('#ui-settings-toggle');
            await waitFor(async () => await evalJS(`!!document.querySelector('#ui-settings-panel.open')`), 4000, 'settings open');
            const before = await evalJS(`({ checked: document.getElementById('setting-height-numbers').checked, visible: [...document.querySelectorAll('.height-label')].filter(l => getComputedStyle(l).display !== 'none').length })`);
            assert(before.checked === false && before.visible === 0, '默认应关闭高度数字：' + q(before));
            await click('#setting-height-numbers');
            await sleep(350);
            const info = await evalJS(`(() => {
                const labels = [...document.querySelectorAll('.height-label')].filter(l => getComputedStyle(l).display !== 'none');
                if (!labels.length) return { error: 'no visible height labels' };
                // 找一个非贴边的格子来测相对位置
                let best = null, bestCell = null;
                for (const l of labels) {
                    const cell = l.parentElement; if (!cell) continue;
                    const cr = cell.getBoundingClientRect(), lr = l.getBoundingClientRect();
                    if (cr.width > 6 && cr.height > 6 && lr.width > 1 && lr.height > 1) { best = l; bestCell = cell; break; }
                }
                if (!best) return { error: 'no measurable label' };
                const cr = bestCell.getBoundingClientRect(), lr = best.getBoundingClientRect();
                const cs = getComputedStyle(best);
                const cellCs = getComputedStyle(bestCell);
                return {
                    visible: labels.length, text: best.textContent,
                    cell: { l: cr.left, t: cr.top, r: cr.right, b: cr.bottom, w: cr.width, h: cr.height },
                    label: { l: lr.left, t: lr.top, r: lr.right, b: lr.bottom, w: lr.width, h: lr.height },
                    centerX: (lr.left + lr.right) / 2, centerY: (lr.top + lr.bottom) / 2,
                    bg: cs.backgroundColor, bgImage: cs.backgroundImage, boxShadow: cs.boxShadow, fontSize: parseFloat(cs.fontSize), color: cs.color, opacity: cs.opacity,
                    pos: cs.position, zIndex: cs.zIndex, textShadow: cs.textShadow,
                    cellCenterX: (cr.left + cr.right) / 2, cellCenterY: (cr.top + cr.bottom) / 2,
                    cellBg: cellCs.backgroundColor
                };
            })()`);
            assert(!info.error, '高度数字未显示/不可测量：' + q(info));
            assert(info.visible > 0 && Number.isFinite(Number(info.text)), '高度数字不可见或文本异常：' + q(info));
            // 右下角：标签中心应在格中心右下；右/下边贴格右/下边（允许 1~4px 内边距 + 缩放）
            assert(info.centerX > info.cellCenterX + info.cell.w * 0.12 && info.centerY > info.cellCenterY + info.cell.h * 0.15,
                '高度数字不在格子右下角：' + q({ cell: info.cell, label: info.label, centerX: info.centerX, centerY: info.centerY, cellCenterX: info.cellCenterX, cellCenterY: info.cellCenterY }));
            assert(info.label.r <= info.cell.r + 1 && info.label.r >= info.cell.r - info.cell.w * 0.35, '高度数字未贴右边界：' + q({ l: info.label, c: info.cell }));
            assert(info.label.b <= info.cell.b + 1 && info.label.b >= info.cell.b - info.cell.h * 0.4, '高度数字未贴近下边界：' + q({ l: info.label, c: info.cell }));
            // 无深色衬底：背景透明、无背景图、无阴影
            assert(/rgba?\(0,\s*0,\s*0,\s*0\)|transparent/.test(info.bg), '高度数字仍有背景色：' + info.bg);
            assert(info.bgImage === 'none', '高度数字仍有背景图：' + info.bgImage);
            assert(info.boxShadow === 'none', '高度数字仍有盒阴影：' + info.boxShadow);
            // 不显眼：字号小、半透明浅色、无重描边
            assert(info.fontSize <= 10.5, '高度数字字号应试 9px 左右（≤10.5px），实际 ' + info.fontSize + 'px');
            assert(/rgba\(/.test(info.color) && /0\.[0-9]+\)/.test(info.color), '高度数字应使用低对比半透明颜色：' + info.color);
            assert(/rgba\([^)]*0\.[0-9]+\)/.test(info.textShadow || ''), '高度数字阴影应轻量半透明，不应是旧版黑色四向重描边：' + info.textShadow);
            await shot('04-height-numbers.png');
            // 与 Shift+H 小面板同步：小面板勾选为 true；从小面板关闭后，设置也变 false
            await evalJS(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', shiftKey: true, bubbles: true })); true`);
            await sleep(300);
            const sync1 = await evalJS(`({ styleOpen: document.getElementById('style-panel').classList.contains('open'), styleChecked: document.getElementById('toggle-height-numbers').checked, settingsChecked: document.getElementById('setting-height-numbers').checked })`);
            assert(sync1.styleOpen && sync1.styleChecked === true && sync1.settingsChecked === true, '设置与 Shift+H 小面板高度数字未同步：' + q(sync1));
            await click('#toggle-height-numbers');
            await sleep(200);
            const sync2 = await evalJS(`({ styleChecked: document.getElementById('toggle-height-numbers').checked, settingsChecked: document.getElementById('setting-height-numbers').checked, visible: [...document.querySelectorAll('.height-label')].filter(l => getComputedStyle(l).display !== 'none').length })`);
            assert(sync2.styleChecked === false && sync2.settingsChecked === false && sync2.visible === 0, '从小面板关闭高度数字后设置/显示未同步：' + q(sync2));
            // 关掉小面板与设置面板
            await click('#style-panel-close');
            await click('#ui-settings-close');
            return `可见 ${info.visible} 个；字号 ${info.fontSize}px；背景 ${info.bg}；label 中心 (${info.centerX.toFixed(0)},${info.centerY.toFixed(0)}) 在格中心 (${info.cellCenterX.toFixed(0)},${info.cellCenterY.toFixed(0)}) 右下；与小面板双向同步`;
        });

        await check('S4 热座默认迷雾开启；设置可实时关/开；关雾并结束 P1 回合后刷新页面自动恢复（不重开、不弹模式选择）', async () => {
            // 确保设置面板关闭，读取初始迷雾
            if (await evalJS(`!!document.querySelector('#ui-settings-panel.open')`)) { await click('#ui-settings-close'); }
            const fog0 = await evalJS(`(() => { const g = game; const f = g.fogOfWarManager; let hidden = 0; if (f && Array.isArray(f.fogGrid)) for (const v of f.fogGrid) if (v === 0) hidden++; return { enabled: !!(f && f.fogEnabled), canvas: !!(f && f.canvas), hidden, total: f && Array.isArray(f.fogGrid) ? f.fogGrid.length : 0 }; })()`);
            assert(fog0.enabled && fog0.canvas, '热座新局默认应开启战争迷雾：' + q(fog0));
            assert(fog0.hidden > 0, '默认迷雾下应有不可见区域：' + q(fog0));
            // 设置里关闭
            await click('#ui-settings-toggle');
            await waitFor(async () => await evalJS(`!!document.querySelector('#ui-settings-panel.open')`), 4000, 'settings open');
            const fogChecked = await evalJS(`({ checked: document.getElementById('setting-fog-enabled').checked, disabled: document.getElementById('setting-fog-enabled').disabled })`);
            assert(fogChecked.checked === true && fogChecked.disabled === false, '设置里的迷雾默认状态应开启且可切换：' + q(fogChecked));
            await click('#setting-fog-enabled');
            await sleep(420);
            const fogOff = await evalJS(`(() => { const f = game.fogOfWarManager; let zero = 0; let alphaSum = 0; const cv = f.canvas; if (cv) { const ctx = cv.getContext('2d'); try { const d = ctx.getImageData(0, 0, Math.min(cv.width, 60), Math.min(cv.height, 60)).data; for (let i=3;i<d.length;i+=4) alphaSum += d[i]; } catch (_) {} } return { enabled: !!f.fogEnabled, visibleEnemy: f.isCellVisible(0, 0), alphaSum }; })()`);
            assert(fogOff.enabled === false, '设置关闭迷雾后 fogEnabled 应为 false：' + q(fogOff));
            assert(fogOff.visibleEnemy === true, '关雾后任意格应可见');
            // 设置里再开启
            await click('#setting-fog-enabled');
            await sleep(420);
            const fogOn = await evalJS(`(() => { const f = game.fogOfWarManager; let hidden = 0; for (const v of f.fogGrid) if (v === 0) hidden++; return { enabled: !!f.fogEnabled, hidden }; })()`);
            assert(fogOn.enabled === true && fogOn.hidden > 0, '重新开启迷雾应恢复视野遮挡：' + q(fogOn));
            // 再次关闭（作为刷新前后状态：off 也要随存档恢复）
            await click('#setting-fog-enabled');
            await sleep(420);
            assert(await evalJS(`game.fogOfWarManager.fogEnabled === false`), '第二次关闭迷雾失败');
            await shot('05-settings-fog-off.png');
            await click('#ui-settings-close');
            await sleep(150);

            // 记录刷新前状态，然后结束 P1 回合（切到 P2）
            const before = await evalJS(`(() => { const g = game; return { round: g.turnManager.roundNumber, current: g.playerManager.currentPlayerId, mode: g.gameMode, grid: [g.gridSizeX, g.gridSizeY], fog: g.fogOfWarManager.fogEnabled, ap: [g.playerManager.getActionPoints(1), g.playerManager.getActionPoints(2)], units: g.playerManager.players[1].units.concat(g.playerManager.players[2].units).filter(u => !u.isDead).map(u => ({ id: u.id, t: u.type, p: u.player, r: u.row, c: u.col, hp: u.health })).sort((a,b)=>a.id.localeCompare(b.id)), seed: g._lastTerrainSeed }; })()`);
            await evalJS(`document.getElementById('slider-ball').click(); true`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 2`), 15000, 'P2 turn');
            await sleep(650); // 让自动续玩保存（操作防抖 260ms + 余量）
            const expected = await evalJS(`(() => { const g = game; return { round: g.turnManager.roundNumber, current: g.playerManager.currentPlayerId, mode: g.gameMode, grid: [g.gridSizeX, g.gridSizeY], fog: g.fogOfWarManager.fogEnabled, ap: [g.playerManager.getActionPoints(1), g.playerManager.getActionPoints(2)], units: g.playerManager.players[1].units.concat(g.playerManager.players[2].units).filter(u => !u.isDead).map(u => ({ id: u.id, t: u.type, p: u.player, r: u.row, c: u.col, hp: u.health })).sort((a,b)=>a.id.localeCompare(b.id)), saved: !!(window.LocalAutoResume && LocalAutoResume.readRecord()), savedAt: window.LocalAutoResume && LocalAutoResume.lastSaveAt() }; })()`);
            assert(expected.current === 2 && expected.saved, '刷新前自动快照未生成：' + q(expected));

            // 真实浏览器刷新（Page.reload → navigation type = reload）
            await cdp.send('Page.reload', { ignoreCache: true });
            await waitFor(async () => { try { return (await evalJS('document.readyState')) === 'complete' && await evalJS(`typeof game !== 'undefined' && !!game && game._gameInitialized === true`); } catch (_) { return false; } }, 40000, 'reload 后 game 就绪');
            await sleep(900);
            const after = await evalJS(`(() => {
                const g = game;
                if (!g) return { error: 'no game after reload' };
                const ms = document.getElementById('mode-selection-screen');
                return {
                    resumed: !!g.resumedFromAutoResume, loadedFromSave: !!g.loadedFromSave, skipModeSelection: !!g.skipModeSelection,
                    modeVisible: !!(ms && getComputedStyle(ms).display !== 'none'),
                    round: g.turnManager.roundNumber, current: g.playerManager.currentPlayerId, mode: g.gameMode, grid: [g.gridSizeX, g.gridSizeY], fog: g.fogOfWarManager.fogEnabled,
                    ap: [g.playerManager.getActionPoints(1), g.playerManager.getActionPoints(2)],
                    units: g.playerManager.players[1].units.concat(g.playerManager.players[2].units).filter(u => !u.isDead).map(u => ({ id: u.id, t: u.type, p: u.player, r: u.row, c: u.col, hp: u.health })).sort((a,b)=>a.id.localeCompare(b.id)),
                    seed: g._lastTerrainSeed
                };
            })()`);
            assert(!after.error, '刷新后未恢复 game：' + q(after));
            assert(after.resumed && after.loadedFromSave && after.skipModeSelection, '刷新后没有走自动续玩恢复：' + q(after));
            assert(!after.modeVisible, '刷新后不应重新出现模式选择页');
            assert(after.current === 2 && after.round === expected.round, `刷新后当前玩家/回合不对：expected ${expected.current}/${expected.round} → after ${after.current}/${after.round}`);
            assert(after.mode === expected.mode && q(after.grid) === q(expected.grid), `刷新后模式/地图尺寸不对：${q({ expected: { mode: expected.mode, grid: expected.grid }, after: { mode: after.mode, grid: after.grid } })}`);
            assert(after.fog === false, '刷新后应恢复“迷雾已关闭”的状态：' + after.fog);
            assert(q(after.ap) === q(expected.ap), '刷新后 AP 不一致：' + q({ expected: expected.ap, after: after.ap }));
            assert(q(after.units) === q(expected.units), '刷新后单位位置/血量/归属不一致：' + q({ expectedCount: expected.units.length, afterCount: after.units.length }));
            await shot('06-after-reload.png');
            return `默认开启（${fog0.hidden}/${fog0.total} 隐藏）；设置关→开→关；P1 结束回合${before.current}→${after.current}；Page.reload 后 resumed=${after.resumed}、当前 P${after.current}、第${after.round}回合、迷雾=${after.fog}、${after.units.length} 单位与 AP 完全一致，模式选择未重现`;
        });

        await check('S5 明确开始新局不会误恢复旧局：从 Cloud-5 主页选卡进布阵重置状态、默认迷雾开启；随后刷新仍可恢复', async () => {
            await goto(base + '/start.html');
            const oldAuto = await evalJS(`!!(window.LocalAutoResume && LocalAutoResume.readRecord()) || !!sessionStorage.getItem('wp.autoResume.v1')`);
            await evalJS(`localStorage.removeItem('wp.settings.v1'); true`);
            await clickText('热座对战');
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 30000, '新局 index');
            await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, '新局公开选卡');
            const clearedOnNew = await evalJS(`!sessionStorage.getItem('wp.autoResume.v1')`);
            assert(clearedOnNew, '点击“开始新游戏”后旧自动快照未清掉（旧局=' + oldAuto + '）');
            await passPublicLoadout();
            await waitGame(`game._gameInitialized && game.gameMode === 'deployment' && game.isPreparationPhase`, '新布阵局就绪');
            const fresh = await evalJS(`(() => { const g = game; return { current: g.playerManager.currentPlayerId, round: g.turnManager.roundNumber, prep: g.isPreparationPhase, fog: g.fogOfWarManager && g.fogOfWarManager.fogEnabled, resumed: !!g.resumedFromAutoResume, mode: g.gameMode }; })()`);
            assert(fresh.prep && fresh.current === 1 && fresh.round === 1, '新局不是初始布阵状态（可能误恢复旧局）：' + q(fresh));
            assert(fresh.fog === true, '清除偏好后新局默认应开启迷雾：' + q(fresh));
            assert(fresh.resumed === false, '新局不应标记为刷新恢复：' + q(fresh));
            const dist = await evalJS(`(() => { const g = game; let n=0, p0=0, high=0, water=0, mountain=0; for (const row of g.cellData) for (const c of row) { n++; if (c.terrainType === 'plains' && c.height === 0) p0++; if (c.terrainType === 'plains' && c.height > 0) high++; if (c.terrainType === 'water') water++; if (c.terrainType === 'mountain') mountain++; } return { n, p0: p0*100/n, high: high*100/n, water: water*100/n, mountain: mountain*100/n, weights: g._lastTerrainWeights, seed: g._lastTerrainSeed }; })()`);
            assert(dist.high <= 6 && dist.p0 >= 65, '默认随机地图仍高平原过多（应参照经典山地1）：' + q(dist));
            assert(dist.weights && dist.weights.water === 8 && dist.weights.plains === 82 && dist.weights.highlands === 1 && dist.weights.mountains === 9, '默认随机地图权重应为经典预设 8/82/1/9：' + q(dist.weights));
            return `旧自动快照存在=${oldAuto} → 点开始新游戏后已清空；新局 prep=true / P1 / 第1回合 / 迷雾开启 / resumed=false；默认地形 平原0 ${dist.p0.toFixed(0)}% / 高原 ${dist.high.toFixed(1)}% / 水 ${dist.water.toFixed(0)}% / 山 ${dist.mountain.toFixed(0)}%`;
        });

        await check('S6 布阵阶段刷新也续玩：新布阵局放置单位后 Page.reload → 仍在布阵、单位保留、P1/第1回合不变', async () => {
            const placed = await evalJS(`(() => { try { const p = game.buildingManager.placeDeploymentUnit(10, 5, 'sword_warrior', 1); return p ? { id: p.id, row: p.row, col: p.col, type: p.type } : null; } catch (e) { return { error: e.message }; } })()`);
            assert(placed && !placed.error, '布阵放置单位失败：' + q(placed));
            await sleep(350);
            await cdp.send('Page.reload', { ignoreCache: true });
            await waitFor(async () => { try { return (await evalJS('document.readyState')) === 'complete' && await evalJS(`typeof game !== 'undefined' && !!game && game._gameInitialized === true`); } catch (_) { return false; } }, 40000, '布阵刷新后 game 就绪');
            await sleep(900);
            const after = await evalJS(`(() => { const g = game; const ms = document.getElementById('mode-selection-screen'); const p = g.grid[10] && g.grid[10][5]; return { resumed: !!g.resumedFromAutoResume, loaded: !!g.loadedFromSave, prep: !!g.isPreparationPhase, prepPlayer: g.preparationPhasePlayer, mode: g.gameMode, current: g.playerManager.currentPlayerId, round: g.turnManager.roundNumber, hasPlaced: !!(p && p.type === 'sword_warrior' && p.player === 1), modeVisible: !!(ms && getComputedStyle(ms).display !== 'none'), unitButtonCount: document.querySelectorAll('#building-panel-content .deploy-unit-button').length }; })()`);
            assert(after.resumed && after.loaded && after.prep, '布阵刷新后应自动恢复并仍在布阵：' + q(after));
            assert(after.prepPlayer === 1 && after.current === 1 && after.round === 1 && after.mode === 'deployment', '布阵刷新后玩家/回合/模式不对：' + q(after));
            assert(after.hasPlaced, '布阵刷新后已放置的剑兵丢失：' + q(after));
            assert(!after.modeVisible, '布阵刷新后不应弹模式选择');
            await shot('07-prep-after-reload.png');
            return `布阵中放置 ${placed.type}@(${placed.row},${placed.col}) → Page.reload 后 resumed=${after.resumed}、prep=${after.prep}、P${after.prepPlayer}、单位保留、无模式选择`;
        });

        await check('S7 人机新局：主页随机地图→公开选卡（AI先公开成军）→布阵；刷新后仍是人机/布阵/当前玩家与回合不变', async () => {
            await goto(base + '/start.html');
            await clickText('人机对战');
            await waitFor(async () => await evalJS(`!!document.getElementById('random-map-panel') && document.querySelectorAll('#random-map-panel .rmp-weight').length === 4 && document.getElementById('game-mode-screen').classList.contains('active')`), 10000, 'AI 主页随机地图');
            const aiHome = await evalJS(`({ w: (document.getElementById('random-map-width') || {}).value, h: (document.getElementById('random-map-height') || {}).value, title: (document.getElementById('mode-screen-title') || {}).textContent || '' })`);
            assert(aiHome.w === '50' && aiHome.h === '30' && aiHome.title === '人机对战', 'AI 主页随机地图/标题不对：' + q(aiHome));
            await clickText('开始新游戏');
            await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 30000, 'AI index');
            await waitFor(async () => await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`), 25000, 'AI 公开选卡');
            await sleep(250);
            const aiPick = await evalJS(`(() => { const s2=document.querySelector('.public-army[data-seat="2"]'); return { active1:document.querySelector('.public-army[data-seat="1"]').dataset.active, filled2:s2?s2.querySelectorAll('.is-filled:disabled').length:-1, header:s2?s2.querySelector('header').textContent:'' }; })()`);
            assert(aiPick.active1 === 'true' && aiPick.filled2 === 10 && /电脑/.test(aiPick.header) && /已确认/.test(aiPick.header), 'AI 未先在公开选卡中成军：' + q(aiPick));
            await evalJS(`LoadoutSelection.applyRecommend(); LoadoutSelection.confirmCurrent(); true`);
            await waitFor(async () => await evalJS(`game.isPreparationPhase && !LoadoutSelection.isOpen()`), 15000, 'AI 布阵就绪');
            const before = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, prep: game.isPreparationPhase, modeType: game.gameModeType, ai: game.aiPlayerId, mode: game.gameMode, fog: game.fogOfWarManager.fogEnabled })`);
            assert(before.current === 1 && before.round === 1 && before.prep && before.modeType === 'ai' && before.ai === 2 && before.mode === 'deployment' && before.fog === true, 'AI 新局状态不对：' + q(before));
            await sleep(500);
            await cdp.send('Page.reload', { ignoreCache: true });
            await waitFor(async () => { try { return (await evalJS('document.readyState')) === 'complete' && await evalJS(`typeof game !== 'undefined' && !!game && game._gameInitialized === true`); } catch (_) { return false; } }, 40000, 'AI 刷新后 game 就绪');
            await sleep(850);
            const after = await evalJS(`(() => { const g = game; const ms = document.getElementById('mode-selection-screen'); return { resumed: !!g.resumedFromAutoResume, modeType: g.gameModeType, ai: g.aiPlayerId, mode: g.gameMode, prep: g.isPreparationPhase, current: g.playerManager.currentPlayerId, round: g.turnManager.roundNumber, loadoutOpen: !!(window.LoadoutSelection && LoadoutSelection.isOpen()), modeVisible: !!(ms && getComputedStyle(ms).display !== 'none') }; })()`);
            assert(after.resumed && after.modeType === 'ai' && after.ai === 2 && after.mode === 'deployment' && after.prep, 'AI 刷新后未恢复人机布阵局：' + q(after));
            assert(after.current === before.current && after.round === before.round && !after.loadoutOpen && !after.modeVisible, 'AI 刷新后玩家/回合/选卡或模式页异常：' + q({ before, after }));
            return `AI 主页随机地图→公开可见 10 槽→布阵（P1/第${before.round}回合）；Page.reload 后 resumed=${after.resumed}、仍为 ai/aiPlayerId=2/布阵，当前 P${after.current}`;
        });

        await check('S8 读取地图进入的对局刷新也续玩：带 ?loadMapFromFile=true 的页面 reload → 恢复同图/当前玩家，URL 清理，不弹模式选择', async () => {
            const mapData = await (await fetch(base + '/api/maps/' + encodeURIComponent('完全平原.json'))).json();
            const mapText = JSON.stringify(mapData);
            await evalJS(`sessionStorage.setItem('load_map_data', ${JSON.stringify(mapText)}); sessionStorage.setItem('load_map_mode', 'standard'); sessionStorage.setItem('game_mode', 'hotseat'); sessionStorage.removeItem('ai_player'); sessionStorage.removeItem('game_start_mode'); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
            // Cloud-5：无预置单位的地图也先经过公开选卡；完成双席后再进入原标准/布阵规则。
            await waitFor(async () => { try { return (await evalJS('document.readyState')) === 'complete' && await evalJS(`typeof game !== 'undefined' && !!window.LoadoutSelection && LoadoutSelection.isOpen()`); } catch (_) { return false; } }, 40000, '读取地图后公开选卡');
            await passPublicLoadout();
            await waitFor(async () => { try { return (await evalJS('document.readyState')) === 'complete' && await evalJS(`typeof game !== 'undefined' && !!game && game._gameInitialized === true && !!game.gridSizeX`); } catch (_) { return false; } }, 40000, '读取地图局就绪');
            await sleep(650);
            const loaded = await evalJS(`({ w: game.gridSizeX, h: game.gridSizeY, mode: game.gameMode, current: game.playerManager.currentPlayerId, loaded: !!game.loadedFromSave, resumed: !!game.resumedFromAutoResume, firstTerrain: (game.cellData[0] && game.cellData[0][0]) ? game.cellData[0][0].terrainType + ':' + game.cellData[0][0].height : null, search: location.search })`);
            assert(loaded.w === 50 && loaded.h === 30 && loaded.mode === 'standard' && loaded.current === 1 && !loaded.resumed && loaded.firstTerrain === 'plains:0', '地图读取局初始状态不对：' + q(loaded));
            await evalJS(`document.getElementById('slider-ball').click(); true`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 2`), 15000, '地图局 P2');
            await sleep(650);
            const before = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, w: game.gridSizeX, h: game.gridSizeY, firstTerrain: game.cellData[0][0].terrainType + ':' + game.cellData[0][0].height, search: location.search, saved: !!(window.LocalAutoResume && LocalAutoResume.readRecord()) })`);
            assert(before.saved && before.current === 2, '读取地图局刷新前快照未生成：' + q(before));
            await cdp.send('Page.reload', { ignoreCache: true });
            await waitFor(async () => { try { return (await evalJS('document.readyState')) === 'complete' && await evalJS(`typeof game !== 'undefined' && !!game && game._gameInitialized === true`); } catch (_) { return false; } }, 40000, '读取地图局刷新后就绪');
            await sleep(850);
            const after = await evalJS(`(() => { const g = game; const ms = document.getElementById('mode-selection-screen'); return { resumed: !!g.resumedFromAutoResume, loaded: !!g.loadedFromSave, current: g.playerManager.currentPlayerId, round: g.turnManager.roundNumber, w: g.gridSizeX, h: g.gridSizeY, firstTerrain: g.cellData[0][0].terrainType + ':' + g.cellData[0][0].height, search: location.search, modeVisible: !!(ms && getComputedStyle(ms).display !== 'none') }; })()`);
            assert(after.resumed && after.loaded, '读取地图局刷新后未自动恢复：' + q(after));
            assert(after.current === 2 && after.round === before.round && after.w === 50 && after.h === 30 && after.firstTerrain === before.firstTerrain, '读取地图局刷新后状态/地图不一致：' + q({ before, after }));
            assert(after.search === '', '读取地图局刷新恢复后 URL 查询串应被清理：' + after.search);
            assert(!after.modeVisible, '读取地图局刷新后不应弹模式选择');
            return `读取完全平原（50×30，${loaded.firstTerrain}）→ 结束 P1 回合 → Page.reload → resumed=${after.resumed}、当前 P2、同图（${after.firstTerrain}）、?loadMapFromFile 已清理`;
        });

        assert(pageErrors.length === 0, '页面异常：' + pageErrors.slice(0, 3).join(' | '));
    } finally {
        if (cdp) cdp.close(); try { edge && edge.kill(); } catch (_) {} try { server && server.kill(); } catch (_) {} await sleep(350); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length, failed = results.length - passed;
    console.log('\n' + '─'.repeat(76));
    console.log('设置/随机地图/高度数字/刷新续玩浏览器结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
