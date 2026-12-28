#!/usr/bin/env node
/**
 * archive_ui_test.js — 存档库（合并存档与地图；地图文件夹）真实 Edge 验证（2026-12-21）
 *
 * A0 入口：存档库按钮替代旧读取存档/读取地图；导入存档文件按钮 title 精确为“将其他玩家的存档文件导入到本机。”；
 *    导入地图文件提示；原“读取地图”按钮已合并；存档库列出公共地图文件夹与空存档提示；每张地图徽标=地图；
 * A1 用公共地图开新局并保存：完全平原两张存档 + 经典山地1一张存档 → 按指纹归组，同一地图文件夹只出现一次；
 *    文件夹标题=地图徽标/地图名，存档行=存档徽标 + 读取/导出/删除（首个按钮=读取）；地图操作=用此地图开新局/导出地图；
 * A2 玩家绘制地图也进存档库：地图编辑器“保存到本机存档库”→ 本机地图文件夹；用此地图开新局并保存 → 存档归入该本机地图文件夹；
 *    删除本机地图后存档仍保留（文件夹转为“存档共用地图”）；
 * A3 导入地图文件进存档库；导入存档文件先入库再读档（round/map 名恢复）；重名不覆盖（（导入 2））；
 *    导入存档按钮与导入地图文件按钮互不串类型（地图文件给存档导入 → 报错；存档文件给地图导入 → 报错）。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const SaveCodec = require('../managers/save_codec.js');
const ROOT = path.resolve(__dirname, '..');
const ART = path.join(ROOT, '.out', 'qa', 'turn77');
fs.mkdirSync(ART, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
function findEdge() { return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', path.join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/Application/msedge.exe')].find(p => fs.existsSync(p)); }
async function waitFor(fn, timeout = 30000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(150); } throw new Error('等待超时：' + label + (last ? ' / ' + last.message : '')); }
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
function uniqueQuery(prefix) { return prefix + '_' + Date.now().toString(36) + Math.floor(Math.random() * 1e4); }

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-archive-qa-'));
    const edgePath = findEdge(); if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const username = 'arch_' + Date.now().toString(36), password = 'pass-123456';
    let server = null, edge = null, cdp = null;
    const pageErrors = [], consoleErrors = [];
    try {
        server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs'), SAVES_DIR: path.join(tmp, 'saves') }, stdio: ['ignore', 'ignore', 'ignore'] });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        const reg = await (await fetch(base + '/api/accounts/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password, displayName: '存档库测试员' }) })).json();
        assert(reg && reg.ok && reg.token && reg.account && reg.account.id, '注册测试账号失败：' + q(reg));
        const account = reg.account;
        edge = spawn(edgePath, ['--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(tmp, 'edge'), '--remote-debugging-port=' + debugPort, '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => { const l = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json(); return l.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null; }, 20000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') consoleErrors.push((p.args || []).map(a => a.value || a.description || '').join(' ')); });
        const evalJS = async (expression) => { const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; };
        const goto = async (url) => { await cdp.send('Page.navigate', { url }); await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 30000, 'load ' + url); await sleep(450); };
        const shot = async (name) => { try { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(ART, name), Buffer.from(r.data, 'base64')); } catch (_) {} };
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('warpiece.account.token', ${JSON.stringify(reg.token)}); localStorage.setItem('warpiece.account.profile', ${JSON.stringify(JSON.stringify(account))}); } catch (e) {}` });
        const waitAccount = async () => { await waitFor(async () => await evalJS(`!!(window.AccountSession && AccountSession.current() && (!window.AccountPanel || AccountPanel.isVerified()))`), 15000, '账号就绪'); await sleep(350); };
        const waitGame = async (cond = 'true', label = 'game', timeout = 30000) => { await waitFor(async () => await evalJS(`typeof game !== 'undefined' && !!game && !!game.turnManager && (${cond})`), timeout, label); await sleep(450); };
        const returnToStart = async () => { await goto(base + '/start.html'); await waitAccount(); };
        const openArchive = async () => {
            await evalJS(`document.getElementById('load-save-btn').click(); true`);
            await waitFor(async () => await evalJS(`document.getElementById('modal-overlay').classList.contains('active') && document.getElementById('modal-overlay').classList.contains('archive-mode') && getComputedStyle(document.getElementById('archive-toolbar')).display !== 'none'`), 15000, '存档库打开');
            await sleep(380);
        };
        const closeArchive = async () => { await evalJS(`document.getElementById('modal-close').click(); true`); await sleep(220); };
        const readArchive = async () => await evalJS(`(() => {
            const folders = Array.from(document.querySelectorAll('#modal-list .archive-folder')).map(card => ({
                signature: card.dataset.signature, source: card.dataset.source,
                name: ((card.querySelector('.archive-map-name') || {}).textContent || ''),
                mapBadge: ((card.querySelector('.archive-kind-badge.map') || {}).textContent || ''),
                meta: ((card.querySelector('.archive-map-meta') || {}).textContent || ''),
                mapButtons: Array.from(card.querySelectorAll('.archive-map-btn')).map(b => ({ text: (b.textContent || '').trim(), cls: b.className, title: b.title || '' })),
                saves: Array.from(card.querySelectorAll('.modal-item')).map(row => ({
                    name: ((row.querySelector('.modal-item-name') || {}).textContent || ''),
                    detail: ((row.querySelector('.modal-item-detail') || {}).textContent || ''),
                    date: ((row.querySelector('.modal-item-date') || {}).textContent || ''),
                    badge: ((row.querySelector('.archive-kind-badge.save') || {}).textContent || ''),
                    actions: Array.from(row.querySelectorAll('.modal-item-btn')).map(b => ({ action: b.dataset.action || '', text: (b.textContent || '').trim(), title: b.title || '', cls: b.className }))
                }))
            }));
            return {
                title: (document.getElementById('modal-title') || {}).textContent || '',
                summary: (document.getElementById('archive-summary') || {}).textContent || '',
                status: (document.getElementById('archive-status') || {}).textContent || '',
                empty: Array.from(document.querySelectorAll('#modal-list .modal-empty')).map(e => e.textContent || ''),
                modalItems: document.querySelectorAll('#modal-list .modal-item').length,
                folders
            };
        })()`);
        const folderByName = (a, name) => a.folders.find(f => f.name === name);
        const chooseNotice = async (label) => {
            await waitFor(async () => await evalJS(`!!Array.from(document.querySelectorAll('.wp-notice-choice')).find(b => (b.textContent || '').includes(${q(label)}))`), 8000, '模式选择通知');
            await evalJS(`(() => { const b = Array.from(document.querySelectorAll('.wp-notice-choice')).find(b => (b.textContent || '').includes(${q(label)})); b.click(); return true; })()`);
        };
        const passPublicLoadoutForArchive = async () => {
            await sleep(250);
            for (const seat of [1, 2]) {
                await evalJS(`LoadoutSelection.applyRecommend(); true`); await sleep(160);
                await evalJS(`LoadoutSelection.confirmCurrent(); true`); await sleep(160);
                if (seat === 1) await waitFor(async () => await evalJS(`!!document.querySelector('.public-army[data-seat="2"][data-active="true"]')`), 10000, 'P2 公开选卡');
            }
            await waitFor(async () => await evalJS(`(!window.LoadoutSelection) || !LoadoutSelection.isOpen()`), 15000, '公开选卡完成');
            await sleep(400);
        };
        const useMapFromArchive = async (mapName, modeLabel = '排兵布阵模式') => {
            await openArchive();
            const clicked = await evalJS(`(() => { const card = Array.from(document.querySelectorAll('#modal-list .archive-folder')).find(c => ((c.querySelector('.archive-map-name') || {}).textContent || '') === ${q(mapName)}); if (!card) return false; const b = card.querySelector('.archive-map-btn.primary'); if (!b) return false; b.click(); return true; })()`);
            assert(clicked, '存档库里找不到地图文件夹/用此地图按钮：' + mapName);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' || !!document.querySelector('.wp-notice-choice')`), 15000, '用地图开新局响应');
            if ((await evalJS(`location.pathname`)) === '/start.html' && await evalJS(`!!document.querySelector('.wp-notice-choice')`)) await chooseNotice(modeLabel);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 30000, '进入游戏页');
            // Cloud-5：无预置单位的公共/自制地图也先进入公开选卡再进入布阵。
            await waitFor(async () => await evalJS(`typeof game !== 'undefined' && ((window.LoadoutSelection && LoadoutSelection.isOpen()) || game._gameInitialized)`), 15000, '地图公开选卡或就绪');
            if (await evalJS(`!!(window.LoadoutSelection && LoadoutSelection.isOpen())`)) await passPublicLoadoutForArchive();
            await waitGame('game._gameInitialized && game.skipModeSelection', '地图对局就绪');
        };
        const saveViaUI = async (name) => {
            await evalJS(`document.getElementById('save-game-button').click(); true`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 6000, '保存弹窗');
            await evalJS(`(() => { document.getElementById('save-name-input').value = ${q(name)}; document.getElementById('confirm-save').click(); return true; })()`);
            await waitFor(async () => await evalJS(`(async () => { try { const a = AccountSession.current(); if (!a) return false; const l = await LocalSaveStore.list(a.id); return l.some(x => x.name === ${q(name)}); } catch (e) { return false; } })()`), 15000, '存档入库 ' + name);
            await waitFor(async () => await evalJS(`!document.querySelector('.save-modal-overlay')`), 6000, '保存弹窗关闭');
            await sleep(300);
        };
        const dispatchFile = async (inputId, filename, text) => await evalJS(`(() => { const input = document.getElementById(${q(inputId)}); const file = new File([${q(text)}], ${q(filename)}, { type: 'application/json' }); const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        const getLocalSaves = async () => await evalJS(`(async () => { const a = AccountSession.current(); if (!a) return []; return await LocalSaveStore.list(a.id); })()`);
        const getLocalMaps = async () => await evalJS(`(async () => { const a = AccountSession.current(); if (!a) return []; return await LocalArchiveStore.listMaps(a.id); })()`);

        await goto(base + '/start.html'); await waitAccount();

        console.log('\n存档库：合并存档与地图 / 地图文件夹（真实 Edge）\n' + '='.repeat(74));

        await check('A0 入口与提示：存档库替代读取地图；导入存档文件悬浮提示=将其他玩家的存档文件导入到本机。；空库显示公共地图文件夹', async () => {
            await evalJS(`document.getElementById('hotseat-btn').click(); true`); await sleep(350);
            const ui = await evalJS(`(() => {
                const txt = id => ((document.querySelector('#' + id + ' span') || document.getElementById(id) || {}).textContent || '').trim();
                const title = id => (document.getElementById(id) || {}).title || '';
                return {
                saveText: txt('load-save-btn'),
                saveTitle: title('load-save-btn'),
                importSaveText: txt('load-local-save-btn'),
                importSaveTitle: title('load-local-save-btn'),
                importMapText: txt('load-local-map-btn'),
                importMapTitle: title('load-local-map-btn'),
                hasOldMapBtn: !!document.getElementById('load-map-btn'),
                hasArchiveToolbar: !!document.getElementById('archive-toolbar'),
                toolbarImportTitle: (document.getElementById('archive-import-save-btn') || {}).title || ''
            };})()`);
            assert(ui.saveText === '存档库管理', '新局主页/个人库的存档库管理按钮文字不对：' + q(ui.saveText));
            assert(ui.importSaveText === '导入存档文件', '导入存档文件按钮文字不对：' + q(ui.importSaveText));
            assert(!ui.importSaveTitle || ui.importSaveTitle === '将其他玩家的存档文件导入到本机。', '导入存档文件悬浮提示若存在必须精确：' + q(ui.importSaveTitle));
            assert(ui.toolbarImportTitle === '将其他玩家的存档文件导入到本机。', '存档库工具条上的导入存档提示不对：' + q(ui.toolbarImportTitle));
            assert(/导入地图文件/.test(ui.importMapText) && (!ui.importMapTitle || /本机存档库/.test(ui.importMapTitle)), '导入地图文件按钮/提示不对：' + q(ui));
            assert(!ui.hasOldMapBtn, '旧“读取地图”按钮应已合并进存档库（不应独立存在）');
            await openArchive();
            const a = await readArchive();
            assert(/存档库/.test(a.title) && a.title.includes('@' + username), '存档库标题不对：' + q(a.title));
            assert(/个地图文件夹/.test(a.summary) && /个存档/.test(a.summary), '存档库摘要不对：' + q(a.summary));
            assert(a.folders.length >= 4, '应列出公共地图文件夹（内置 4 张起）：' + q(a.folders.map(f => f.name)));
            for (const nm of ['完全平原', '经典山地1', '经典迷宫1', '数据集0']) {
                const f = folderByName(a, nm);
                assert(f && f.mapBadge === '地图' && f.source === 'server' && /公共地图/.test(f.meta), '公共地图文件夹不对：' + nm + ' ' + q(f));
                assert(f.mapButtons.some(b => b.text === '用此地图开新局' && b.cls.includes('primary')), nm + ' 缺少“用此地图开新局”');
                assert(f.mapButtons.some(b => b.text === '导出地图'), nm + ' 缺少“导出地图”');
            }
            assert(a.modalItems === 0, '空账号不应有 .modal-item 存档行：' + a.modalItems);
            assert(a.empty.some(x => x.includes('@' + username)), '空账号应显示含用户名的空存档提示：' + q(a.empty));
            await shot('archive-01-empty-public-maps.png');
            await closeArchive();
            return `入口：存档库 / 导入存档文件（title 精确）/ 导入地图文件；旧读取地图已合并；${a.folders.length} 个公共地图文件夹；空态含 @${username}`;
        });

        await check('A1 公共地图开新局并保存：共用同一地图的 2 个存档归在同一文件夹；不同地图分开；徽标/按钮/读取顺序正确', async () => {
            await useMapFromArchive('完全平原', '排兵布阵模式');
            const g1 = await evalJS(`({ mode: game.gameMode, mapName: game.mapName, prep: game.isPreparationPhase, w: game.gridSizeX, h: game.gridSizeY })`);
            assert(g1.mode === 'deployment' && g1.mapName === '完全平原' && g1.prep === true, '用公共地图开的新局状态不对：' + q(g1));
            await saveViaUI('共用图-存档A');
            await returnToStart();
            await useMapFromArchive('完全平原', '排兵布阵模式');
            await saveViaUI('共用图-存档B');
            await returnToStart();
            await useMapFromArchive('经典山地1', '排兵布阵模式');
            const g3 = await evalJS(`({ mode: game.gameMode, mapName: game.mapName, prep: game.isPreparationPhase })`);
            assert(g3.mode === 'deployment' && g3.prep === true && g3.mapName === '经典山地1', '经典山地1 排兵布阵模式开局不对：' + q(g3));
            await saveViaUI('山地-存档C');
            await returnToStart();
            const saves = await getLocalSaves();
            const names = saves.map(x => x.name).sort();
            assert(q(names) === q(['共用图-存档A', '共用图-存档B', '山地-存档C']), '本机存档库应有 3 个存档：' + q(names));
            const compacts = await evalJS(`(async () => { const a = AccountSession.current(); const l = await LocalSaveStore.list(a.id); const out = {}; for (const x of l) { const c = await LocalSaveStore.load(a.id, x.id); out[x.name] = { mn: c.mn, type: c.type, sig: SaveCodec.mapSignature(c) }; } return out; })()`);
            assert(compacts['共用图-存档A'].mn === '完全平原' && compacts['共用图-存档B'].mn === '完全平原' && compacts['山地-存档C'].mn === '经典山地1', '存档未记录地图名 mn：' + q(compacts));
            assert(compacts['共用图-存档A'].sig === compacts['共用图-存档B'].sig, '同地图两个存档指纹应一致');
            assert(compacts['共用图-存档A'].sig !== compacts['山地-存档C'].sig, '不同地图指纹应不同');
            await openArchive();
            const a = await readArchive();
            assert(a.modalItems === 3, '应有 3 个存档行（.modal-item）：' + a.modalItems);
            assert(a.empty.length === 0, '有存档时不应出现空态 .modal-empty');
            assert(a.folders.filter(f => f.name === '完全平原').length === 1, '完全平原应只有一个地图文件夹（不能因两个存档重复）');
            const fPlain = folderByName(a, '完全平原');
            assert(fPlain && fPlain.source === 'server' && fPlain.mapBadge === '地图' && /2 个存档/.test(fPlain.meta), '完全平原文件夹元数据不对：' + q(fPlain && { source: fPlain.source, meta: fPlain.meta }));
            assert(q(fPlain.saves.map(s => s.name).sort()) === q(['共用图-存档A', '共用图-存档B']), '完全平原文件夹内的存档不对：' + q(fPlain.saves.map(s => s.name)));
            for (const s of fPlain.saves) {
                assert(s.badge === '存档' && /回合 1 · 排兵布阵模式 · 热座/.test(s.detail), '存档行徽标/详情不对：' + q(s));
                assert(q(s.actions.map(x => x.action)) === q(['load', 'export', 'delete']), '存档行动作顺序应为 load/export/delete：' + q(s.actions));
                assert(/读取/.test(s.actions[0].text) && /\.warpiece\.json/.test(s.actions[1].title), '存档按钮文字/导出提示不对：' + q(s.actions));
            }
            const fMtn = folderByName(a, '经典山地1');
            assert(fMtn && fMtn.source === 'server' && q(fMtn.saves.map(s => s.name)) === q(['山地-存档C']) && /回合 1 · 排兵布阵模式/.test(fMtn.saves[0].detail), '经典山地1 文件夹/存档不对：' + q(fMtn));
            assert(!a.folders.some(f => /^共用地图/.test(f.name)), '已有公共地图时不应另起“共用地图”重复文件夹：' + q(a.folders.map(f => f.name)));
            await shot('archive-02-folders.png');
            // 从存档库读取其中一个存档（第一条 .modal-item-btn 就是读取），确认能继续对局
            await evalJS(`(() => { const card = Array.from(document.querySelectorAll('#modal-list .archive-folder')).find(c => ((c.querySelector('.archive-map-name') || {}).textContent || '') === '完全平原'); const row = Array.from(card.querySelectorAll('.modal-item')).find(r => ((r.querySelector('.modal-item-name') || {}).textContent || '') === '共用图-存档B'); row.querySelector('.modal-item-btn').click(); return true; })()`);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 20000, '读取存档页');
            await waitGame('game.loadedFromSave && game.turnManager.roundNumber === 1', '读取共用图存档B');
            assert(await evalJS(`game.mapName === '完全平原' && game.gameMode === 'deployment'`), '读取后地图名/模式不对');
            await returnToStart();
            return `3 存档 → 2 个对应地图文件夹：完全平原（公共地图，2 存档）/ 经典山地1（公共地图，1 存档）；徽标=地图/存档；行内按钮 读取→导出→删除；读取共用图-存档B 正常`;
        });

        await check('A2 玩家绘制地图也进存档库：地图编辑器“保存到本机存档库” → 本机地图文件夹；用此图开新局并存档归入；删除本机地图后存档仍保留', async () => {
            await goto(base + '/map_editor/index.html');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; true`);
            assert(await evalJS(`typeof LocalArchiveStore === 'object' && typeof AccountSession === 'object' && !!AccountSession.current()`), '地图编辑页未加载本机存档库/账号');
            await evalJS(`Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('保存地图')).click(); true`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 5000, '地图保存弹窗');
            const modalInfo = await evalJS(`({ archiveBtn: !!document.getElementById('confirm-map-archive'), text: (document.getElementById('confirm-map-archive') || {}).textContent || '', title: (document.getElementById('confirm-map-archive') || {}).title || '', serverBtn: !!document.getElementById('confirm-map-save'), dlBtn: !!document.getElementById('confirm-map-download') })`);
            assert(modalInfo.archiveBtn && modalInfo.serverBtn && modalInfo.dlBtn && /本机存档库/.test(modalInfo.text), '地图编辑器保存弹窗缺“保存到本机存档库”或旧按钮丢失：' + q(modalInfo));
            await evalJS(`document.getElementById('map-save-name').value = '自制山谷图'; document.getElementById('confirm-map-archive').click(); true`);
            await waitFor(async () => await evalJS(`(window.__dialogs || []).some(m => /已保存到本机存档库/.test(m))`), 12000, '地图保存到存档库提示');
            await waitFor(async () => await evalJS(`!document.querySelector('.save-modal-overlay')`), 5000, '地图保存弹窗关闭');
            const maps0 = await evalJS(`(async () => { const a = AccountSession.current(); return await LocalArchiveStore.listMaps(a.id); })()`);
            assert(maps0.some(m => m.name === '自制山谷图'), '本机地图库没有自制山谷图：' + q(maps0.map(m => m.name)));
            await returnToStart();
            await openArchive();
            let a = await readArchive();
            let fDrawn = folderByName(a, '自制山谷图');
            assert(fDrawn && fDrawn.source === 'local' && fDrawn.mapBadge === '地图' && /本机地图/.test(fDrawn.meta) && /暂无存档/.test(fDrawn.meta), '自制地图文件夹不对：' + q(fDrawn));
            assert(fDrawn.mapButtons.some(b => b.text === '删除地图' && b.cls.includes('danger')), '本机地图应有“删除地图”');
            await shot('archive-03-drawn-map.png');
            await useMapFromArchive('自制山谷图', '排兵布阵模式');
            const g = await evalJS(`({ mapName: game.mapName, mode: game.gameMode, prep: game.isPreparationPhase })`);
            assert(g.mapName === '自制山谷图' && g.mode === 'deployment' && g.prep === true, '用绘制地图开新局不对：' + q(g));
            await saveViaUI('自制图-存档');
            await returnToStart();
            await openArchive();
            a = await readArchive();
            fDrawn = folderByName(a, '自制山谷图');
            assert(fDrawn && fDrawn.source === 'local' && q(fDrawn.saves.map(s => s.name)) === q(['自制图-存档']) && /1 个存档/.test(fDrawn.meta), '自制图开局的存档未归入同一本机地图文件夹：' + q(fDrawn));
            assert(a.folders.filter(f => f.name === '自制山谷图').length === 1, '自制山谷图文件夹不应重复');
            // 删除本机地图：存档保留，文件夹转为“存档共用地图”（用存档 mn 命名）
            await evalJS(`window.wpAskConfirm = async () => true; true`);
            const delClicked = await evalJS(`(() => { const card = Array.from(document.querySelectorAll('#modal-list .archive-folder')).find(c => ((c.querySelector('.archive-map-name') || {}).textContent || '') === '自制山谷图'); const b = card && card.querySelector('.archive-map-btn.danger'); if (!b) return false; b.click(); return true; })()`);
            assert(delClicked, '找不到自制山谷图的删除地图按钮');
            await waitFor(async () => await evalJS(`(async () => { const a = AccountSession.current(); const l = await LocalArchiveStore.listMaps(a.id); return !l.some(m => m.name === '自制山谷图'); })()`), 8000, '本机地图已删除');
            await sleep(600);
            a = await readArchive();
            const fAfter = folderByName(a, '自制山谷图');
            assert(fAfter && fAfter.source === 'extracted' && /存档共用地图/.test(fAfter.meta) && q(fAfter.saves.map(s => s.name)) === q(['自制图-存档']), '删除本机地图后文件夹应转为共用地图且存档保留：' + q(fAfter));
            assert(!fAfter.mapButtons.some(b => b.text === '删除地图'), '提取的共用地图不应再显示删除本机地图按钮');
            assert((await getLocalSaves()).some(s => s.name === '自制图-存档'), '删除本机地图不应删除存档');
            await closeArchive();
            return `地图绘制保存到本机存档库 → 本机地图“自制山谷图”；用此图开新局并保存 → 同文件夹 1 存档；删除地图→source=extracted、存档保留`;
        });

        await check('A3 导入地图文件 / 导入存档文件：地图入库；存档先入库再读取；重名追加（导入 2）；两种导入互不串类型', async () => {
            // 生成一张独特 50×30 地图与同图存档（Node 侧用真实 SaveCodec）
            const cells = [];
            for (let r = 0; r < 30; r++) { const row = []; for (let c = 0; c < 50; c++) { let t = 'plains', h = 0; if ((r + c) % 11 === 0) { t = 'plains'; h = 1; } else if ((r * 3 + c) % 37 === 0) { t = 'mountain'; h = 1; } else if (r === 20 && c < 6) { t = 'water'; h = -1; } row.push({ terrainType: t, height: h, states: [] }); } cells.push(row); }
            const mapCompact = SaveCodec.mapToCompact({ name: '导入地图测试', width: 50, height: 30, cells, units: [] });
            const saveCompact = { _v: '3.0', type: 'game_save', n: '导入存档测试', mn: '导入地图测试', w: 50, h: 30, g: mapCompact.g, rn: 5, cp: 1, m: 'deployment', gt: 'hotseat', pp: true };
            assert(SaveCodec.validate(mapCompact, 'map_editor_save') && SaveCodec.validate(saveCompact, 'game_save'), '测试地图/存档紧凑对象无效');
            assert(SaveCodec.mapSignature(mapCompact) === SaveCodec.mapSignature(saveCompact), '测试用地图与存档应为同一张地图');
            const mapText = JSON.stringify(mapCompact), saveText = JSON.stringify(saveCompact);
            await goto(base + '/start.html'); await waitAccount(); await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; true`);
            // 1) 导入地图文件（已登录 → 存档库入库并打开）
            await dispatchFile('load-local-map-file', 'import-map.warpiecemap.json', mapText);
            await waitFor(async () => await evalJS(`document.getElementById('modal-overlay').classList.contains('active') && document.getElementById('modal-overlay').classList.contains('archive-mode')`), 12000, '导入地图后存档库打开');
            await sleep(500);
            let a = await readArchive();
            const fSet = folderByName(a, '导入地图测试');
            assert(fSet && fSet.source === 'local' && fSet.mapBadge === '地图' && /已导入地图/.test(a.status) && fSet.saves.length === 0, '导入地图后未形成本机地图文件夹/状态：' + q({ f: fSet, status: a.status }));
            await shot('archive-04-imported-map.png');
            // 2) 导入存档文件：先入库（导入存档测试），再立即读取该文件（round 5, 排兵布阵准备阶段, 地图名 导入地图测试）
            await dispatchFile('load-local-save-file', 'import-save.warpiece.json', saveText);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 30000, '导入存档跳转');
            await waitGame('game.loadedFromSave && game.turnManager.roundNumber === 5', '导入存档读档');
            const g = await evalJS(`({ round: game.turnManager.roundNumber, mapName: game.mapName, mode: game.gameMode, prep: !!game.isPreparationPhase, loaded: !!game.loadedFromSave })`);
            assert(g.round === 5 && g.mapName === '导入地图测试' && g.mode === 'deployment' && g.loaded, '导入存档读档状态不对：' + q(g));
            await returnToStart();
            await openArchive();
            a = await readArchive();
            const fSet2 = folderByName(a, '导入地图测试');
            assert(fSet2 && fSet2.source === 'local' && q(fSet2.saves.map(s => s.name)) === q(['导入存档测试']) && /1 个存档/.test(fSet2.meta), '导入的存档未归入对应本机地图文件夹：' + q(fSet2));
            await closeArchive();
            // 3) 再导入同一存档文件 → 同名不覆盖，新增（导入 2）
            await dispatchFile('load-local-save-file', 'import-save.warpiece.json', saveText);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 30000, '重复导入跳转');
            await waitGame('game.loadedFromSave && game.turnManager.roundNumber === 5', '重复导入读档');
            await returnToStart();
            await openArchive();
            a = await readArchive();
            const fSet3 = folderByName(a, '导入地图测试');
            const saveNames = fSet3 ? fSet3.saves.map(s => s.name).sort() : [];
            assert(q(saveNames) === q(['导入存档测试', '导入存档测试（导入 2）']), '重名导入应保留原档并新增（导入 2）：' + q(saveNames));
            const localSaveNames = (await getLocalSaves()).map(s => s.name);
            assert(localSaveNames.includes('导入存档测试') && localSaveNames.includes('导入存档测试（导入 2）'), '本机库重名追加不对：' + q(localSaveNames));
            await closeArchive();
            // 4) 串类型：把存档文件交给“导入地图文件” → 报错且不进库；把地图文件交给“导入存档文件” → 报错（沿用 F1）
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; true`);
            await dispatchFile('load-local-map-file', 'wrong-save.warpiece.json', saveText);
            await sleep(450);
            let dialogs = await evalJS(`window.__dialogs.slice()`);
            assert(dialogs.some(m => /导入地图失败/.test(m) && /存档文件/.test(m)), '存档文件交给导入地图文件应报错：' + q(dialogs));
            await evalJS(`window.__dialogs = []; true`);
            await dispatchFile('load-local-save-file', 'wrong-map.warpiecemap.json', mapText);
            await sleep(450);
            dialogs = await evalJS(`window.__dialogs.slice()`);
            assert(dialogs.some(m => /导入存档失败/.test(m) && /地图文件/.test(m)), '地图文件交给导入存档文件应报错：' + q(dialogs));
            assert((await evalJS(`location.pathname`)) === '/start.html', '串类型导入失败后应留在开始页');
            return `导入地图→本机文件夹“导入地图测试”；导入存档→先入库再读取（round5/地图名正确）；重复导入→（导入 2）；串类型均报错且不跳转`;
        });

        await check('A4 底部/悬浮提示与无未捕获异常', async () => {
            // 再次确认悬浮提示在开始页三处按钮/工具条可用且文字精确
            await goto(base + '/start.html'); await waitAccount();
            // 确认开始页模式屏入口（主菜单点击热座进入二级）
            await evalJS(`document.getElementById('hotseat-btn').click(); true`); await sleep(300);
            const labels = await evalJS(`({ save: (document.getElementById('load-save-btn')||{}).textContent.trim(), importSave: (document.getElementById('load-local-save-btn')||{}).textContent.trim(), importMap: (document.getElementById('load-local-map-btn')||{}).textContent.trim(), importSaveTip: (document.getElementById('load-local-save-btn')||{}).title || '', importMapTip: (document.getElementById('load-local-map-btn')||{}).title || '' })`);
            assert(labels.save === '存档库管理' && labels.importSave === '导入存档文件' && labels.importMap === '导入地图文件', 'Cloud-5 个人库按钮文字不对：' + q(labels));
            assert(!labels.importSaveTip || labels.importSaveTip === '将其他玩家的存档文件导入到本机。', '导入存档悬浮提示若存在应精确：' + q(labels.importSaveTip));
            assert(!labels.importMapTip || /地图/.test(labels.importMapTip) && /本机存档库/.test(labels.importMapTip), '地图导入悬浮提示若存在应含地图/本机存档库：' + q(labels.importMapTip));
            assert(pageErrors.length === 0, '页面未捕获异常：' + pageErrors.slice(0, 3).join(' | '));
            assert(consoleErrors.length === 0, 'console.error：' + consoleErrors.slice(0, 3).join(' | '));
            return `个人库按钮="${labels.save} / ${labels.importSave} / ${labels.importMap}"；全流程 0 页面异常 / 0 console.error`;
        });

    } finally {
        if (cdp) cdp.close(); try { edge && edge.kill(); } catch (_) {} try { server && server.kill(); } catch (_) {} await sleep(350); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length, failed = results.length - passed;
    console.log('\n' + '─'.repeat(74));
    console.log('存档库浏览器结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
