#!/usr/bin/env node
/**
 * save_full_ui_test.js — 存档功能浏览器全链路回归（真实 Edge + 真实服务器 + 临时 SAVES_DIR）
 *
 * 覆盖：
 *  A. 深态往返：AP=0、base 升级/进度、持续卡牌、冷却/装填/骑士模式、状态/盾、运行态门禁集合、手牌/卡池、回合/玩家/资源；
 *  B. P2 回合存档 → 读档后结束回合，回合数与先手相位不偏移；
 *  C. 大营升级（真实升级按钮）→ 存读档保持 2 级全部加成，且不能重复升级/重复扣金币；
 *  D. AI：AI 回合/布阵阶段禁止手动存档；旧式“AI 回合中”存档读档后自动续跑 AI 并交还 P1；
 *  E. 自动阵型读档不重放伤害；已保存的回合开始阵型快照不被延迟检测覆盖；
 *  F. 布阵准备面板可见/可跳过，读档回到布阵阶段 UI 可用；
 *  G. 坏档/地图档导入明确拒绝，不落到空白棋盘；服务器/缓存坏档回主菜单并显示错误；
 *  H. 服务端保存失败自动下载 .warpiece.json → 用下载的真实文件从主菜单导入成功。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');

function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 30000, label = '') {
    const end = Date.now() + timeout; let last;
    while (Date.now() < end) {
        try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
        await sleep(180);
    }
    throw new Error('等待超时：' + label + (last ? ' / ' + last.message : ''));
}
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map(); ws.on('message', raw => { const m = JSON.parse(String(raw)); if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } else if (m.method) { for (const fn of this.listeners.get(m.method) || []) fn(m.params); } }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
    on(m, f) { if (!this.listeners.has(m)) this.listeners.set(m, []); this.listeners.get(m).push(f); }
    close() { try { this.ws.close(); } catch (_) {} }
}
function findEdge() {
    return [
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/Application/msedge.exe')
    ].find(p => p && fs.existsSync(p));
}

const results = [];
async function check(name, fn) {
    try {
        const detail = await fn();
        results.push({ ok: true, name });
        console.log('  OK    ' + name + (detail ? ' — ' + detail : ''));
    } catch (e) {
        results.push({ ok: false, name, error: e.message });
        console.log('  FAIL  ' + name + ' — ' + e.message);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

(async () => {
    const edgePath = findEdge();
    if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-save-full-'));
    const savesDir = path.join(tmp, 'saves');
    const downloadDir = path.join(tmp, 'downloads');
    fs.mkdirSync(savesDir, { recursive: true });
    fs.mkdirSync(downloadDir, { recursive: true });
    const port = await freePort(), debugPort = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const profile = path.join(tmp, 'edge-profile');
    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), SAVES_DIR: savesDir, ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    const serverLog = [];
    server.stdout.on('data', d => serverLog.push(String(d)));
    server.stderr.on('data', d => serverLog.push(String(d)));
    const edge = spawn(edgePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + profile, '--remote-debugging-port=' + debugPort, '--window-size=1500,1000', 'about:blank'], { stdio: 'ignore' });
    let cdp = null;
    let pageErrors = [];
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 25000, 'server');
        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 25000, 'edge target');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable').catch(() => {});
        cdp.on('Runtime.exceptionThrown', p => pageErrors.push(String(p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text))));
        try { await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true }); } catch (_) {
            try { await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir }); } catch (_) {}
        }
        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
            return r.result.value;
        };
        const mapPlain = await (await fetch(base + '/api/maps/' + encodeURIComponent('完全平原.json'))).json();

        /* ── 账号夹具：临时库注册 A/B 两个账号，用于验证“按账号存本机” ── */
        async function registerAccount(username, displayName) {
            const res = await fetch(base + '/api/accounts/register', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password: 'pass-' + username + '-123', displayName })
            });
            const data = await res.json().catch(() => null);
            assert(res.ok && data && data.ok !== false && data.token && data.account, '临时账号注册失败：' + q(data));
            return { account: data.account, token: data.token, username, password: 'pass-' + username + '-123' };
        }
        let accountScriptId = null;
        async function useAccount(login) {
            if (accountScriptId) {
                try { await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: accountScriptId }); } catch (_) {}
                accountScriptId = null;
            }
            let source;
            if (login) {
                source = `try{localStorage.setItem('warpiece.account.token',${q(login.token)});localStorage.setItem('warpiece.account.profile',${q(JSON.stringify(login.account))});}catch(e){}`;
                await cdp.send('Network.setCookie', { name: 'wp_account_token', value: login.token, url: base, path: '/', httpOnly: true, sameSite: 'Lax' });
            } else {
                source = `try{localStorage.removeItem('warpiece.account.token');localStorage.removeItem('warpiece.account.profile');}catch(e){}`;
                try { await cdp.send('Network.deleteCookies', { name: 'wp_account_token', url: base }); } catch (_) { try { await cdp.send('Network.deleteCookies', { name: 'wp_account_token' }); } catch (_) {} }
                try { await cdp.send('Network.setCookie', { name: 'wp_account_token', value: '', url: base, path: '/', expires: 1 }); } catch (_) {}
            }
            const added = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
            accountScriptId = added.identifier || null;
        }
        async function waitAccountReady(expectedId) {
            await waitFor(async () => await evalJS(`(() => {
                if (!window.AccountPanel || typeof AccountPanel.isVerified !== 'function' || !AccountPanel.isVerified()) return false;
                const a = window.AccountSession ? AccountSession.current() : null;
                ${expectedId ? `return !!(a && String(a.id) === ${q(String(expectedId))});` : 'return !a;'}
            })()`), 10000, 'account ready');
        }
        const dataSavesBefore = (() => { try { return fs.readdirSync(path.join(ROOT, 'data', 'saves')).sort(); } catch (_) { return []; } })();
        const accountA = await registerAccount('saveui_alice', '存档测试甲');
        const accountB = await registerAccount('saveui_bob', '存档测试乙');
        await useAccount(accountA);

        async function goto(url) {
            await cdp.send('Page.navigate', { url });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'load ' + url);
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
        }
        async function waitGame(cond = 'true', timeout = 30000) {
            await waitFor(async () => await evalJS(`(() => { try { return typeof game !== 'undefined' && !!game.turnManager && !!game.playerManager && (${cond}); } catch (e) { return false; } })()`), timeout, 'game condition ' + cond);
            await sleep(700);
        }
        async function loadMapSession(mode, gameMode = 'hotseat', aiPlayer = null) {
            await goto(base + '/start.html');
            await evalJS(`sessionStorage.clear(); sessionStorage.setItem('load_map_data', ${JSON.stringify(JSON.stringify(mapPlain))}); sessionStorage.setItem('load_map_mode', ${JSON.stringify(mode)}); sessionStorage.setItem('game_mode', ${JSON.stringify(gameMode)}); ${aiPlayer ? `sessionStorage.setItem('ai_player', '${aiPlayer}');` : "sessionStorage.removeItem('ai_player');"} true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'index load');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.skipModeSelection');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
        }
        async function saveViaUi(name) {
            await waitFor(async () => await evalJS(`!!(window.AccountSession && AccountSession.current())`), 6000, 'save account logged in');
            await evalJS(`document.getElementById('save-game-button').click(); true`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 6000, 'save modal open');
            await evalJS(`(() => { document.getElementById('save-name-input').value = ${q(name)}; document.getElementById('confirm-save').click(); return true; })()`);
            await waitFor(async () => await evalJS(`(async () => {
                try {
                    const a = window.AccountSession && AccountSession.current();
                    if (!a) return false;
                    const list = await LocalSaveStore.list(a.id);
                    return list.some(x => x.name === ${q(String(name).trim().slice(0, 120))});
                } catch (e) { return false; }
            })()`), 15000, 'save appears in local store');
            await waitFor(async () => await evalJS(`!document.querySelector('.save-modal-overlay')`), 5000, 'save modal closed');
        }
        async function loadViaMenu(name) {
            await goto(base + '/start.html');
            await waitFor(async () => await evalJS(`(() => { const a = window.AccountSession && AccountSession.current(); return !!(window.AccountPanel && AccountPanel.isVerified() && a && a.username); })()`), 10000, 'start account ready');
            await evalJS(`document.getElementById('load-save-btn').click(); true`);
            const modalInfo = await waitFor(async () => await evalJS(`(() => {
                const ov = document.querySelector('.modal-overlay') || document.getElementById('modal-overlay');
                if (!ov || !ov.classList.contains('active')) return null;
                return Array.from(ov.querySelectorAll('.modal-item')).map(r => ({
                    name: (r.querySelector('.modal-item-name') || {}).textContent || '',
                    detail: (r.querySelector('.modal-item-detail') || {}).textContent || '',
                    date: (r.querySelector('.modal-item-date') || {}).textContent || ''
                }));
            })()`), 12000, 'load list modal');
            const clicked = await evalJS(`(() => {
                const ov = document.querySelector('.modal-overlay') || document.getElementById('modal-overlay');
                const row = Array.from(ov.querySelectorAll('.modal-item')).find(r => ((r.querySelector('.modal-item-name') || {}).textContent || '') === ${q(name)});
                if (!row) return false;
                row.querySelector('.modal-item-btn').click();
                return true;
            })()`);
            assert(clicked, '存档列表里找不到：' + name + ' / ' + q(modalInfo.map(x => x.name)));
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 25000, 'load navigate');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.loadedFromSave');
            await sleep(900); // 让延迟初始化(100ms)完成
            return modalInfo;
        }
        async function getLoadModal() {
            await evalJS(`document.getElementById('load-save-btn').click(); true`);
            return await waitFor(async () => await evalJS(`(() => {
                const ov = document.querySelector('.modal-overlay') || document.getElementById('modal-overlay');
                if (!ov || !ov.classList.contains('active')) return null;
                return {
                    title: (document.getElementById('modal-title') || {}).textContent || '',
                    empty: Array.from(ov.querySelectorAll('.modal-empty')).map(e => e.textContent || ''),
                    items: Array.from(ov.querySelectorAll('.modal-item')).map(r => ({
                        name: (r.querySelector('.modal-item-name') || {}).textContent || '',
                        detail: (r.querySelector('.modal-item-detail') || {}).textContent || '',
                        date: (r.querySelector('.modal-item-date') || {}).textContent || '',
                        actions: Array.from(r.querySelectorAll('.modal-item-btn')).map(b => b.dataset.action || '')
                    }))
                };
            })()`), 10000, 'load modal open');
        }
        async function closeStartModal() {
            await evalJS(`(() => {
                const ov = document.getElementById('modal-overlay'); if (ov) ov.classList.remove('active');
                const b = document.getElementById('modal-close'); if (b) b.click();
                return true;
            })()`);
            await sleep(120);
        }

        console.log('\n存档功能浏览器全链路测试（临时目录：' + tmp + '）');
        console.log('='.repeat(64));

        /* ───────── A. 深态往返 ───────── */
        await check('A1 深态往返：AP=0/基地升级进度/持续卡牌/冷却/装填/状态/运行态门禁/手牌 全部保留', async () => {
            await loadMapSession('standard', 'hotseat');
            const setup = await evalJS(`(() => {
                const g = game; window.__dialogs = [];
                if (g.fogOfWarManager) g.fogOfWarManager.fogEnabled = false;
                const placed = [];
                const spawn = (p, t) => {
                    for (let r = 2; r < g.gridSizeY - 2; r++) for (let c = (p === 1 ? 8 : 30); c <= (p === 1 ? 26 : 46); c++) {
                        if (g.grid[r][c]) continue;
                        const u = g.placePiece(r, c, p, t, null);
                        if (u) { placed.push({ t, p, id: u.id }); return u; }
                    }
                    return null;
                };
                const sword = spawn(1, 'sword_warrior'), knight = spawn(1, 'knight'), mage = spawn(1, 'mage'), healer = spawn(1, 'healer');
                const xb = spawn(1, 'crossbowman'), shield = spawn(1, 'shield_bearer'), bal = spawn(1, 'ballista'), ele = spawn(1, 'elephant_warrior');
                const cav = spawn(1, 'cavalry'), knight2 = spawn(1, 'knight_apprentice'), thrower = spawn(1, 'thrower_civilian');
                spawn(2, 'shield_bearer'); spawn(2, 'knight');
                if (sword) { g.statusManager.addStatus(sword, 'armor_break', 2); g.statusManager.addStatus(sword, 'poisoned', 1); sword.hasAttacked = true; sword.attackedShieldThisTurn = true; }
                if (shield) { shield.shieldMode = 'erected'; shield.shield = { health: 9, maxHealth: 16, armor: 6, durability: Infinity }; g.statusManager.addStatus(shield, 'impact_resistance', 2); }
                if (knight) { knight.attackMode = 'extended'; }
                if (cav) { cav.cavalryMode = 'archer'; cav.armorPenetration = 4; }
                if (mage) { mage.mageCurrentCooldown = 2; mage.lastCombatRound = 3; }
                if (healer) { healer.healerCurrentCooldown = 2; healer.lastCombatRound = 2; }
                if (xb) { xb.crossbowmanState = 1; xb.crossbowmanSpacePressedThisTurn = true; }
                if (bal) { bal.ballistaState = 2; bal.ballistaCurrentCooldown = 2; bal.crossbowRotation = 33; }
                if (ele) { ele.elephantHasAttackedThisTurn = true; }
                if (knight2) knight2.proficiency = 6;
                // 游戏/玩家/回合/卡牌持续效果/本回合运行态
                g.fullRoundCounter = 5; g.playerTurnsInCurrentFullRound = new Set();
                g.chargeForwardActive = true; g.baseActionPoints = { 1: 6, 2: 4 };
                g.playerManager.currentPlayerId = 1; g.playerManager.lastPlayer = 2; g.playerManager.currentRoundId = 7;
                g.turnManager.roundNumber = 7; g.turnManager.isDaytime = false; g.turnManager.forcedNightUntilRound = 9;
                g.turnManager.mageHexagramTurnCount = { 1: 2, 2: 1 };
                g.playerManager.getTrainingPoints(1);
                g.playerManager.setTrainingPoints(1, 11); g.playerManager.setTrainingPoints(2, 3);
                g.playerManager.players[1].actionPoints = 0; // 关键：P1 AP=0 不能读档变 8
                g.playerManager.players[1].gold = 777; g.playerManager.players[2].gold = 555;
                g.playerManager.players[1].restAndRecoverTurns = 3; g.playerManager.players[2].restAndRecoverTurns = 2;
                g.playerManager.attackedUnits = new Set(['probe_attack_key', sword ? sword.id : 'x']);
                g.playerManager.strongCivilianAttackRecords = new Map([['strong_civilian-probe', true]]);
                g.playerManager.damageRecords = new Map([['1-3-4', 7]]);
                g.playerManager.formationGroups = new Map([['probe_key', { positions: [{ row: 8, col: 4 }], player: 1, timestamp: 123 }]]);
                g.playerManager.attackRecords = new Map([['1-probe-8,4', { roundId: 7, timestamp: 456 }]]);
                if (sword) { g.movementManager.pieceMoves[sword.id] = 2; g.movementManager.movedPieces = new Set([sword.id]); }
                g.movementManager.hasMovedPiece = true;
                g.movementManager.moveDistance = sword ? { [sword.id]: 3 } : {};
                g.movementManager.lastPhaseMoveDistance = sword ? { [sword.id]: 2 } : {};
                g.movementManager.enteredWaterThisTurn = new Set(sword ? [sword.id] : []);
                g.movementManager.startedTurnInWater = new Set(sword ? [sword.id] : []);
                g.movementManager.synchronizedUnitsMovedThisTurn = new Set([2]);
                g.attackManager._attackRecords = new Set(['1-probe-8,4']);
                g.attackManager._targetDamageThisTurn = new Map([['1-8-4', 6]]);
                g.knightManager.moveDirections = new Map(knight ? [[knight.id, 'up']] : []);
                g.knightManager.firstAttackImmunity = new Map(knight ? [[knight.id, false], ['none', true]] : [['none', true]]);
                g.knightApprenticeManager.wedgeFormationBonusUsed = new Set(knight2 ? [knight2.id] : []);
                g.shieldBearerManager.usedThisTurn = new Set(shield ? [shield.id] : []);
                g.strongmanManager.usedThisTurn = new Set(['strong-used']); g.strongmanManager.throwUsedThisTurn = new Set(['throw-used']);
                g.armorDestroyerManager.usedThisTurn = new Set(['armor-used']); g.axeWarriorManager.usedThisTurn = new Set(['axe-used']);
                g.healerManager.usedThisTurn = new Set(['healer-used']); g.mageManager.usedThisTurn = new Set(['mage-used']); g.ballistaManager.usedThisTurn = new Set(['bal-used']);
                g.throwerManager.usedThisTurn = new Set(['thrower-x']); g.throwerManager.usedThrowers = new Set(thrower ? [thrower.id] : []);
                g.crossbowmanManager.attackingCrossbowmen = new Set(xb ? [xb.id] : []);
                g.spearmanManager.attacksThisTurn = new Set(['spearman_attack_probe']); g.spearmanManager.groupsAttackedInOwnTurn = new Set(['p1']);
                g.swordWarriorManager.groupAttacksThisTurn = new Map([['probe_group', true]]); g.swordWarriorManager.groupsAttackedInOwnTurn = new Set(['p1']);
                g.cavalryManager.cavalryModes = new Map(cav ? [[cav.id, 'archer']] : []);
                // 基地（升级中 + 2 级加成字段）
                const b1 = g.structureManager.getBase(1);
                b1.health = 100; b1.maxHealth = 160; b1.level = 2; b1.maxLevel = 2; b1.isUpgrading = true; b1.upgradeTurnsRemaining = 2;
                b1.unitLimit = 64; b1.actionPointBonus = 4; b1.trainingCampBonus = 2;
                // 直接在空格/空地上登记训练营（避免随机单位/地形阻挡 createTrainingCamp 造成前置失败）
                g.structureManager.trainingCamps = {};
                const mkCamp = (id, player, cr, cc) => {
                    const camp = { id, type: 'training_camp', player, centerRow: cr, centerCol: cc, startRow: cr - 1, startCol: cc - 1, endRow: cr + 1, endCol: cc + 1, health: 40, maxHealth: 40 };
                    g.structureManager.trainingCamps[id] = camp; g.structureManager.renderTrainingCamp(camp); return camp;
                };
                const camps = [mkCamp('training_camp_1', 1, 21, 20), mkCamp('training_camp_2', 2, 22, 43)];
                g.structureManager.trainingCampCounter = 2;
                const cf = { id: 'campfire_probe', player: 1, row: 6, col: 22, health: 5, maxHealth: 12, visionRange: 9 };
                g.structureManager.campfires[cf.id] = cf; g.structureManager.renderCampfire(cf); g.structureManager.updateCampfireHealthBar(cf);
                // 卡牌/抽卡/名字
                g.cardManager.playerCards[1] = ['fire_attack', 'sunshine']; g.cardManager.playerCards[2] = ['quick_action'];
                g.cardManager.temporaryCards = { 1: ['light_possession'], 2: [] };
                g.cardManager.hasDrawnCard = true; g.hasDrawnCard = true;
                g.cardManager.cardPool = ['battle_armor', 'fire_attack'];
                g.nameManager.usedNames = new Set(['测试甲', '测试乙']);
                g.updateGameInfo();
                return {
                    ids: { sword: sword && sword.id, knight: knight && knight.id, mage: mage && mage.id, healer: healer && healer.id, xb: xb && xb.id, shield: shield && shield.id, bal: bal && bal.id, ele: ele && ele.id, cav: cav && cav.id, knight2: knight2 && knight2.id, thrower: thrower && thrower.id },
                    campOk: !!(camps[0] && camps[1]), gold1: g.playerManager.getGold(1), units1: g.playerManager.players[1].units.length
                };
            })()`);
            assert(setup.ids.sword && setup.ids.knight && setup.ids.xb && setup.ids.shield && setup.ids.bal && setup.ids.cav && setup.ids.knight2 && setup.campOk, 'A1 布置失败：' + q(setup));
            await saveViaUi('深态往返');
            const modal = await loadViaMenu('深态往返');
            const after = await evalJS(`(() => {
                const g = game, byId = id => g.unitRegistry.getById(id) || null;
                const sword = byId(${q(setup.ids.sword)}), knight = byId(${q(setup.ids.knight)}), mage = byId(${q(setup.ids.mage)}), healer = byId(${q(setup.ids.healer)});
                const xb = byId(${q(setup.ids.xb)}), shield = byId(${q(setup.ids.shield)}), bal = byId(${q(setup.ids.bal)}), ele = byId(${q(setup.ids.ele)}), cav = byId(${q(setup.ids.cav)}), knight2 = byId(${q(setup.ids.knight2)}), thrower = byId(${q(setup.ids.thrower)});
                const b1 = g.structureManager.getBase(1);
                return {
                    ap1: g.playerManager.getActionPoints(1), gold1: g.playerManager.getGold(1), gold2: g.playerManager.getGold(2), tp1: g.playerManager.getTrainingPoints(1), tp2: g.playerManager.getTrainingPoints(2),
                    rest1: g.playerManager.players[1].restAndRecoverTurns, rest2: g.playerManager.players[2].restAndRecoverTurns,
                    round: g.turnManager.roundNumber, current: g.playerManager.currentPlayerId, day: g.turnManager.isDaytime, forcedNight: g.turnManager.forcedNightUntilRound, mageCnt: g.turnManager.mageHexagramTurnCount,
                    fullRound: g.fullRoundCounter, turnsSet: Array.from(g.playerTurnsInCurrentFullRound || []), charge: g.chargeForwardActive, bap: g.baseActionPoints,
                    managerDraw: g.cardManager.hasDrawnCard, gameDraw: g.hasDrawnCard,
                    cards1: g.cardManager.playerCards[1], cards2: g.cardManager.playerCards[2], temp: g.cardManager.temporaryCards, pool: g.cardManager.cardPool,
                    usedNames: Array.from(g.nameManager.usedNames || []).sort(),
                    attackedUnits: Array.from(g.playerManager.attackedUnits || []), strongRec: Array.from(g.playerManager.strongCivilianAttackRecords.keys()), dmgRec: Array.from(g.playerManager.damageRecords.entries()), fg: Array.from(g.playerManager.formationGroups.keys()), ar: Array.from(g.playerManager.attackRecords.keys()),
                    moveDist: g.movementManager.moveDistance, lastPhase: g.movementManager.lastPhaseMoveDistance, enteredWater: Array.from(g.movementManager.enteredWaterThisTurn || []), startedWater: Array.from(g.movementManager.startedTurnInWater || []), syncMoved: Array.from(g.movementManager.synchronizedUnitsMovedThisTurn || []),
                    attackRec: Array.from(g.attackManager._attackRecords || []), targetDmg: Array.from(g.attackManager._targetDamageThisTurn.entries()),
                    knightDirs: Array.from(g.knightManager.moveDirections.entries()), knightImm: Array.from(g.knightManager.firstAttackImmunity.entries()),
                    wedgeUsed: Array.from(g.knightApprenticeManager.wedgeFormationBonusUsed || []), shieldUsed: Array.from(g.shieldBearerManager.usedThisTurn || []),
                    throwUsed: Array.from(g.strongmanManager.throwUsedThisTurn || []), throwerUsed: Array.from(g.throwerManager.usedThisTurn || []), throwerUnits: Array.from(g.throwerManager.usedThrowers || []), xbAttackers: Array.from(g.crossbowmanManager.attackingCrossbowmen || []),
                    baseUsed: { strong: Array.from(g.strongmanManager.usedThisTurn || []), armor: Array.from(g.armorDestroyerManager.usedThisTurn || []), axe: Array.from(g.axeWarriorManager.usedThisTurn || []), healer: Array.from(g.healerManager.usedThisTurn || []), mage: Array.from(g.mageManager.usedThisTurn || []), ballista: Array.from(g.ballistaManager.usedThisTurn || []) },
                    spearAttacks: Array.from(g.spearmanManager.attacksThisTurn || []), spearGroups: Array.from(g.spearmanManager.groupsAttackedInOwnTurn || []), swordGroups: Array.from(g.swordWarriorManager.groupsAttackedInOwnTurn || []), cavModes: Array.from(g.cavalryManager.cavalryModes.entries()),
                    swordStatuses: sword ? Array.from(sword.statuses.keys()).sort() : null, swordStatusVals: sword ? sword.statuses.get('armor_break') : null, swordHasAttacked: sword && sword.hasAttacked, swordShield: sword && sword.attackedShieldThisTurn,
                    knightMode: knight && knight.attackMode, mageCd: mage && mage.mageCurrentCooldown, healerCd: healer && healer.healerCurrentCooldown, mageLast: mage && mage.lastCombatRound, healerLast: healer && healer.lastCombatRound,
                    xbState: xb && xb.crossbowmanState, xbPressed: xb && xb.crossbowmanSpacePressedThisTurn, balState: bal && bal.ballistaState, balCd: bal && bal.ballistaCurrentCooldown, balRot: bal && bal.crossbowRotation,
                    eleAtt: ele && ele.elephantHasAttackedThisTurn, cavMode: cav && cav.cavalryMode, cavPen: cav && cav.armorPenetration, knight2Prof: knight2 && knight2.proficiency, throwerId: thrower && thrower.id,
                    shieldMode: shield && shield.shieldMode, shieldObj: shield && shield.shield ? { h: shield.shield.health, mh: shield.shield.maxHealth, ar: shield.shield.armor } : null, shieldRes: shield && Array.from(shield.statuses.keys()).includes('impact_resistance'),
                    base: { health: b1.health, maxHealth: b1.maxHealth, level: b1.level, maxLevel: b1.maxLevel, isUpgrading: b1.isUpgrading, upgradeTurnsRemaining: b1.upgradeTurnsRemaining, unitLimit: b1.unitLimit, actionPointBonus: b1.actionPointBonus, trainingCampBonus: b1.trainingCampBonus },
                    camps: Object.keys(g.structureManager.trainingCamps).length, trains: g.structureManager.getMaxTrainingCamps(1), unitLimit: g.structureManager.getUnitLimit(1),
                    campfire: g.structureManager.campfires.campfire_probe ? { health: g.structureManager.campfires.campfire_probe.health, vision: g.structureManager.campfires.campfire_probe.visionRange } : null,
                    fogEnabled: g.fogOfWarManager ? g.fogOfWarManager.fogEnabled : null, fogHidden: document.querySelectorAll('.piece.fog-hidden').length,
                    loaded: game.loadedFromSave, active: g.gameActive
                };
            })()`);
            assert(after.loaded && after.active, 'A1 读档后游戏未激活：' + q({ loaded: after.loaded, active: after.active }));
            assert(after.ap1 === 0, 'A1 P1 AP=0 读档后变成 ' + after.ap1);
            assert(after.gold1 === 777 && after.gold2 === 555 && after.tp1 === 11 && after.tp2 === 3, 'A1 资源不对：' + q(after));
            assert(after.rest1 === 3 && after.rest2 === 2, 'A1 休养生息回合丢失：' + q({ r1: after.rest1, r2: after.rest2 }));
            assert(after.round === 7 && after.current === 1 && after.day === false && after.forcedNight === 9 && after.mageCnt['1'] === 2 && after.mageCnt['2'] === 1, 'A1 回合/昼夜/六芒星计数不对：' + q(after));
            assert(after.fullRound === 5 && after.turnsSet.length === 0 && after.charge === true && after.bap && after.bap['1'] === 6 && after.bap['2'] === 4, 'A1 整轮/一鼓作气/快速行动状态不对：' + q(after));
            assert(after.managerDraw === true && after.gameDraw === true, 'A1 抽卡标记不同步：' + q({ manager: after.managerDraw, game: after.gameDraw }));
            assert(JSON.stringify(after.cards1) === JSON.stringify(['fire_attack', 'sunshine']) && JSON.stringify(after.cards2) === JSON.stringify(['quick_action']) && JSON.stringify(after.temp['1']) === JSON.stringify(['light_possession']) && JSON.stringify(after.pool) === JSON.stringify(['battle_armor', 'fire_attack']), 'A1 手牌/卡池不对：' + q(after));
            assert(after.usedNames.join('|') === ['测试甲', '测试乙'].sort().join('|'), 'A1 usedNames 不对：' + q(after.usedNames));
            assert(after.attackedUnits.includes('probe_attack_key') && after.attackedUnits.includes(setup.ids.sword), 'A1 attackedUnits 丢失：' + q(after.attackedUnits));
            assert(after.strongRec.includes('strong_civilian-probe') && after.dmgRec.some(e => e[0] === '1-3-4' && e[1] === 7) && after.fg.includes('probe_key') && after.ar.includes('1-probe-8,4'), 'A1 攻击记录/阵型组丢失：' + q(after));
            assert(after.moveDist[setup.ids.sword] === 3 && after.lastPhase[setup.ids.sword] === 2 && after.enteredWater.includes(setup.ids.sword) && after.startedWater.includes(setup.ids.sword) && after.syncMoved.includes(2), 'A1 移动运行态丢失：' + q(after));
            assert(after.attackRec.includes('1-probe-8,4') && after.targetDmg.some(e => e[0] === '1-8-4' && e[1] === 6), 'A1 攻击管理器记录丢失：' + q(after));
            assert(after.knightDirs.some(e => e[0] === setup.ids.knight && e[1] === 'up') && after.knightImm.some(e => e[0] === 'none' && e[1] === true), 'A1 骑士锁定/免疫状态丢失：' + q(after));
            assert(after.wedgeUsed.includes(setup.ids.knight2) && after.shieldUsed.includes(setup.ids.shield) && after.throwUsed.includes('throw-used') && after.throwerUsed.includes('thrower-x') && after.throwerUnits.includes(setup.ids.thrower) && after.xbAttackers.includes(setup.ids.xb), 'A1 管理器本回合集合丢失：' + q(after));
            assert(after.baseUsed.strong.includes('strong-used') && after.baseUsed.armor.includes('armor-used') && after.baseUsed.axe.includes('axe-used') && after.baseUsed.healer.includes('healer-used') && after.baseUsed.mage.includes('mage-used') && after.baseUsed.ballista.includes('bal-used'), 'A1 通用 usedThisTurn 集合丢失：' + q(after.baseUsed));
            assert(after.spearAttacks.includes('spearman_attack_probe') && after.spearGroups.includes('p1') && after.swordGroups.includes('p1') && after.cavModes.some(e => e[0] === setup.ids.cav && e[1] === 'archer'), 'A1 长矛/剑士/骑兵状态丢失：' + q(after));
            assert(after.swordStatuses.includes('armor_break') && after.swordStatuses.includes('poisoned') && after.swordStatusVals.value === 2 && after.swordHasAttacked && after.swordShield, 'A1 单位状态/标记丢失：' + q(after));
            assert(after.knightMode === 'extended' && after.mageCd === 2 && after.healerCd === 2 && after.mageLast === 3 && after.healerLast === 2, 'A1 冷却/骑士模式丢失：' + q(after));
            assert(after.xbState === 1 && after.xbPressed === true && after.balState === 2 && after.balCd === 2 && after.balRot === 33 && after.eleAtt === true, 'A1 弩手/床弩/象兵状态丢失：' + q(after));
            assert(after.cavMode === 'archer' && after.cavPen === 4 && after.knight2Prof === 6 && after.throwerId === setup.ids.thrower, 'A1 骑兵/学徒/投掷者字段丢失：' + q(after));
            assert(after.shieldMode === 'erected' && after.shieldObj && after.shieldObj.h === 9 && after.shieldObj.mh === 16 && after.shieldObj.ar === 6 && after.shieldRes, 'A1 盾牌状态丢失：' + q(after));
            assert(after.base.health === 100 && after.base.maxHealth === 160 && after.base.level === 2 && after.base.maxLevel === 2 && after.base.isUpgrading === true && after.base.upgradeTurnsRemaining === 2 && after.base.unitLimit === 64 && after.base.actionPointBonus === 4 && after.base.trainingCampBonus === 2, 'A1 基地升级状态丢失：' + q(after.base));
            assert(after.trains === 7 && after.unitLimit === 64 && after.camps === 2 && after.campfire && after.campfire.health === 5 && after.campfire.vision === 9, 'A1 训练营上限/营火状态丢失：' + q({ trains: after.trains, unitLimit: after.unitLimit, camps: after.camps, cf: after.campfire }));
            assert(after.fogEnabled === false, 'A1 关闭迷雾的设置丢失：' + q(after.fogEnabled));
            assert(after.fogHidden === 0, 'A1 关雾读档后仍有单位被雾隐藏：' + q(after.fogHidden));
            assert(modal.some(x => x.name === '深态往返' && /回合 7/.test(x.detail) && x.date && x.date !== '时间未知'), 'A1 存档列表元数据/日期未正确显示：' + q(modal.find(x => x.name === '深态往返')));
            return 'AP0/卡牌/基地/冷却/装填/盾/运行态/手牌全部恢复；列表详情=' + (modal.find(x => x.name === '深态往返') || {}).detail;
        });

        /* ───────── B. P2 回合与回合递增 ───────── */
        await check('B1 P2 回合存档→读档→结束回合：回合数正确递增，先手相位不再偏移', async () => {
            await loadMapSession('standard', 'hotseat');
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 2`), 6000, 'P2 turn');
            const before = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, tokens: Array.from(game.playerTurnsInCurrentFullRound || []) })`);
            assert(before.current === 2 && before.round === 1, 'B1 前置不对：' + q(before));
            await saveViaUi('P2回合档');
            await loadViaMenu('P2回合档');
            const afterLoad = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, tokens: Array.from(game.playerTurnsInCurrentFullRound || []) })`);
            assert(afterLoad.current === 2 && afterLoad.round === 1 && afterLoad.tokens.includes(1), 'B1 读档后 P2 回合/整轮标记不对：' + q(afterLoad));
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 1 && game.turnManager.roundNumber >= 2`), 6000, 'P2 结束进入下一回合');
            const afterP2 = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, day: game.turnManager.isDaytime })`);
            assert(afterP2.current === 1 && afterP2.round === 2, 'B1 P2 结束回合未正确进位：' + q(afterP2));
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 2`), 6000, 'P1 结束 → P2');
            const afterP1 = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber })`);
            assert(afterP1.current === 2 && afterP1.round === 2, 'B1 下一轮 P1 结束时回合数不应提前 +1：' + q(afterP1));
            await evalJS(`(() => { document.getElementById('slider-ball').click(); return true; })()`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 1 && game.turnManager.roundNumber === 3`), 6000, 'P2 结束 → 第 3 回合');
            return 'P2 档读档后：P2 结束→round2/P1；P1→P2；P2→round3/P1';
        });

        /* ───────── C. 大营升级 ───────── */
        await check('C1 真实升级：加成本身生效；存读档保持 2 级全部字段；满级不可再升级/不再扣金币', async () => {
            await loadMapSession('standard', 'hotseat');
            const up = await evalJS(`(() => {
                const g = game; window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                g.playerManager.players[1].gold = 2000;
                // 补到 32 个单位（升级按钮要求满编）
                for (let r = 2; r < g.gridSizeY - 2 && g.playerManager.players[1].units.length < 32; r++) {
                    for (let c = 8; c < 26 && g.playerManager.players[1].units.length < 32; c++) {
                        if (g.grid[r][c]) continue;
                        g.placePiece(r, c, 1, 'civilian', null);
                    }
                }
                const b = g.structureManager.getBase(1);
                const before = { units: g.playerManager.players[1].units.length, gold: g.playerManager.getGold(1), level: b.level, health: b.health, maxHealth: b.maxHealth, unitLimit: b.unitLimit, apBonus: b.actionPointBonus, campBonus: b.trainingCampBonus };
                g.buildingManager.handleUpgradeSelect();
                const afterUp = { gold: g.playerManager.getGold(1), level: b.level, maxLevel: b.maxLevel, health: b.health, maxHealth: b.maxHealth, unitLimit: b.unitLimit, apBonus: b.actionPointBonus, campBonus: b.trainingCampBonus };
                return { before, afterUp, dialogs: window.__dialogs.slice() };
            })()`);
            assert(up.before.level === 1 && up.afterUp.level === 2 && up.afterUp.gold === up.before.gold - 128, 'C1 升级未生效/扣费不对：' + q(up));
            assert(up.afterUp.maxHealth === up.before.maxHealth + 32 && up.afterUp.health === Math.min(up.before.health + 32, up.afterUp.maxHealth) && up.afterUp.unitLimit === 64 && up.afterUp.apBonus === 4 && up.afterUp.campBonus === 2, 'C1 升级加成未生效（只涨 level）：' + q(up));
            await saveViaUi('大营升级档');
            await loadViaMenu('大营升级档');
            const restored = await evalJS(`(() => {
                const g = game; window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                const b = g.structureManager.getBase(1); const gold0 = g.playerManager.getGold(1);
                const before = { level: b.level, maxLevel: b.maxLevel, health: b.health, maxHealth: b.maxHealth, unitLimit: b.unitLimit, apBonus: b.actionPointBonus, campBonus: b.trainingCampBonus, maxCamps: g.structureManager.getMaxTrainingCamps(1), unitLimitFromMgr: g.structureManager.getUnitLimit(1) };
                g.buildingManager.handleUpgradeSelect();
                return { before, gold0, goldAfter: g.playerManager.getGold(1), dialogs: window.__dialogs.slice(), levelAfter: b.level, hpAfter: b.maxHealth };
            })()`);
            assert(restored.before.level === 2 && restored.before.maxLevel === 2 && restored.before.health === 160 && restored.before.maxHealth === 160 && restored.before.unitLimit === 64 && restored.before.apBonus === 4 && restored.before.campBonus === 2, 'C1 读档后基地加成丢失：' + q(restored.before));
            assert(restored.before.maxCamps === 7 && restored.before.unitLimitFromMgr === 64, 'C1 训练营/单位上限未生效：' + q(restored.before));
            assert(restored.goldAfter === restored.gold0 && restored.before.level === 2 && restored.hpAfter === 160, 'C1 满级仍可重复升级/扣钱：' + q(restored));
            return '升级后 maxHealth+32/unitLimit64/AP+4/训练营+2；读档保持；二次升级被拒且不扣金币（dialog=' + (restored.dialogs[0] || '') + '）';
        });

        /* ───────── D. 部署准备面板 ───────── */
        await check('D1 布阵准备面板可见、可改设置、可跳过；读档回到布阵后 UI 与面板可用', async () => {
            await loadMapSession('deployment', 'hotseat');
            const prep = await evalJS(`(() => { const ui = document.getElementById('preparation-phase-ui'); const skip = document.getElementById('preparation-skip-button'); const label = document.getElementById('preparation-phase-player'); const gb = Array.from(document.querySelectorAll('#deployment-initial-gold button[data-gold]')); return { display: getComputedStyle(ui).display, skipDisplay: getComputedStyle(skip).display, label: label.textContent, goldOptions: gb.map(b => Number(b.dataset.gold)), goldActive: gb.filter(b => b.classList.contains('is-active')).map(b => Number(b.dataset.gold)), goldDisabled: gb.map(b => b.disabled), goldOrig: game.deploymentConfig.initialGold }; })()`);
            assert(prep.display !== 'none' && prep.skipDisplay !== 'none' && prep.label === '玩家1' && q(prep.goldOptions) === '[512,1024]' && q(prep.goldActive) === '[512]' && prep.goldDisabled.every(x => x === false) && prep.goldOrig === 512, 'D1 布阵面板两档金币不可见/不可用/默认非512：' + q(prep));
            // 面板设置真实生效：点 1024 档 + AP 增量 12 → 双方金币更新，放兵按新金币扣；再保存读档
            const changed = await evalJS(`(() => {
                window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                document.querySelector('#deployment-initial-gold button[data-gold="1024"]').click();
                const ai = document.getElementById('deployment-ap-increment'); ai.value = '12'; ai.dispatchEvent(new Event('change', { bubbles: true }));
                const beforePlace = { g1: game.playerManager.getGold(1), g2: game.playerManager.getGold(2), cfg: Object.assign({}, game.deploymentConfig) };
                game.buildingManager.placeDeploymentUnit(14, 8, 'sword_warrior', 1); game.buildingManager.placeDeploymentUnit(16, 8, 'sword_warrior', 1);
                return { beforePlace, g1: game.playerManager.getGold(1), spent: game.buildingManager.placementHistory.reduce((s, h) => s + (Number(h.cost) || 0), 0) };
            })()`);
            assert(changed.beforePlace.g1 === 1024 && changed.beforePlace.g2 === 1024 && changed.beforePlace.cfg.initialGold === 1024 && changed.beforePlace.cfg.actionPointIncrement === 12, 'D1 准备面板1024档/AP12设置未生效：' + q(changed.beforePlace));
            assert(changed.g1 === 1024 - changed.spent && changed.spent > 0, 'D1 改初始金币后放兵扣费不对：' + q(changed));
            await sleep(250);
            await saveViaUi('布阵面板档');
            await loadViaMenu('布阵面板档');
            const after = await evalJS(`(() => { const ui = document.getElementById('preparation-phase-ui'); const skip = document.getElementById('preparation-skip-button'); const label = document.getElementById('preparation-phase-player'); const round = document.getElementById('round-number'); return { prep: game.isPreparationPhase, prepPlayer: game.preparationPhasePlayer, display: getComputedStyle(ui).display, skipDisplay: getComputedStyle(skip).display, label: label.textContent, round: round.textContent, deployButtons: document.querySelectorAll('#building-panel-content .deploy-unit-button').length, p1units: game.playerManager.players[1].units.length }; })()`);
            assert(after.prep === true && after.prepPlayer === 1 && after.display !== 'none' && after.skipDisplay !== 'none' && after.label === '玩家1' && after.round === 'P' && after.deployButtons > 0 && after.p1units >= 2, 'D1 读档后布阵 UI 异常：' + q(after));
            const cfgAfter = await evalJS(`(() => { const gb = Array.from(document.querySelectorAll('#deployment-initial-gold button[data-gold]')); return { g: game.deploymentConfig.initialGold, ap: game.deploymentConfig.actionPointIncrement, g1: game.playerManager.getGold(1), giActive: gb.filter(b => b.classList.contains('is-active')).map(b => Number(b.dataset.gold)), giDisabled: gb.map(b => b.disabled), ai: document.getElementById('deployment-ap-increment').value }; })()`);
            assert(cfgAfter.g === 1024 && cfgAfter.ap === 12 && cfgAfter.g1 === changed.g1 && q(cfgAfter.giActive) === '[1024]' && cfgAfter.giDisabled.every(x => x === true) && cfgAfter.ai === '12', 'D1 读档后准备面板设置/余额/只读态未保留：' + q(cfgAfter));
            // 真实点击“跳过准备阶段” → 切到玩家2（先满足军旗前置）
            const bannerSaved=await evalJS(`(() => { const g=game,fm=g.fortificationManager; for(let r=1;r<g.gridSizeY-2;r++){ for(let c=1;c<Math.floor(g.gridSizeX/2)-2;c++){ if(g.grid[r]&&g.grid[r][c])continue; const res=fm.placeDeploymentBuilding('banner',r,c,1,'horizontal'); if(res&&res.ok)return true; } } return false; })()`);
            assert(bannerSaved === true, 'D1 切P2前军旗放置失败');
            await sleep(180);
            await evalJS(`document.getElementById('preparation-skip-button').click(); true`);
            await waitFor(async () => await evalJS(`game.isPreparationPhase && game.playerManager.currentPlayerId === 2`), 5000, '切到 P2 准备');
            const p2 = await evalJS(`({ label: document.getElementById('preparation-phase-player').textContent, display: getComputedStyle(document.getElementById('preparation-phase-ui')).display, goldDisabled: Array.from(document.querySelectorAll('#deployment-initial-gold button[data-gold]')).map(b => b.disabled) })`);
            assert(p2.label === '玩家2' && p2.display !== 'none' && p2.goldDisabled.every(x => x === true), 'D1 P2 准备面板状态不对：' + q(p2));
            return '准备面板默认512两档可见；点1024/AP增量12生效并扣费正确；读档后P/面板/1024只读/余额保留；点跳过→玩家2（按钮只读）';
        });

        /* ───────── E. 自动阵型不重放 + 回合开始快照保留 ───────── */
        await check('E1 读档 100ms 延迟初始化不重放自动阵型伤害；回合开始阵型快照不被覆盖', async () => {
            await loadMapSession('standard', 'hotseat');
            const setup = await evalJS(`(() => {
                const g = game;
                // 找 2x2 空格放：P1 对角民夫、P2 对角目标
                let spot = null;
                for (let r = 3; r < 12 && !spot; r++) for (let c = 18; c < 30 && !spot; c++) {
                    const ok = !g.grid[r][c] && !g.grid[r][c+1] && !g.grid[r+1][c] && !g.grid[r+1][c+1]
                        && !g.structureManager.isPositionInBase(r, c, 1) && !g.structureManager.isPositionInBase(r+1, c+1, 1)
                        && !g.structureManager.isPositionInTrainingCamp(r, c) && !g.structureManager.isPositionInTrainingCamp(r, c+1) && !g.structureManager.isPositionInTrainingCamp(r+1, c) && !g.structureManager.isPositionInTrainingCamp(r+1, c+1);
                    if (ok) spot = { r, c };
                }
                if (!spot) return { error: 'no 2x2 spot' };
                // 先放 P2 目标，再放 P1 攻击方：placePiece 会自动检测阵型，第二个 P1 民夫落位即触发第一次阵型攻击
                const e1 = g.placePiece(spot.r, spot.c + 1, 2, 'civilian', null);
                const e2 = g.placePiece(spot.r + 1, spot.c, 2, 'civilian', null);
                e1.health = 40; e1.maxHealth = 40; e2.health = 40; e2.maxHealth = 40;
                const hp0 = { e1: e1.health, e2: e2.health };
                const a1 = g.placePiece(spot.r, spot.c, 1, 'civilian', null);
                const a2 = g.placePiece(spot.r + 1, spot.c + 1, 1, 'civilian', null);
                if (!a1 || !a2 || !e1 || !e2) return { error: 'place failed' };
                const hp1 = { e1: e1.health, e2: e2.health };
                // 长蛇阵回合开始快照：3 个 P1 民夫一排，先检测回合开始，然后移走一个（当前阵型解散、turnStart 保留）
                let snakeRow = -1, snakeCol = -1;
                for (let r = 25; r < 28 && snakeRow < 0; r++) for (let c = 10; c < 16; c++) {
                    if (g.grid[r][c] || g.grid[r][c+1] || g.grid[r][c+2]) continue;
                    if (g.structureManager.isPositionInBase(r, c, 1) || g.structureManager.isPositionInBase(r, c+1, 1) || g.structureManager.isPositionInBase(r, c+2, 1)) continue;
                    snakeRow = r; snakeCol = c; break;
                }
                if (snakeRow < 0) return { error: 'no snake row' };
                const s1 = g.placePiece(snakeRow, snakeCol, 1, 'civilian', null);
                const s2 = g.placePiece(snakeRow, snakeCol + 1, 1, 'civilian', null);
                const s3 = g.placePiece(snakeRow, snakeCol + 2, 1, 'civilian', null);
                g.detectFormationStatusForActionPoints();
                const snakeBefore = { row: s1.row, col: s1.col, ts: s3.turnStartFormationStatus, cur: s3.formationStatus };
                // 把 s3 移出长蛇（保持回合开始快照 true，但当前 formationStatus=false）
                g.grid[s3.row][s3.col] = null;
                s3.col = snakeCol + 5; s3.occupiedCells = [{ row: snakeRow, col: s3.col }];
                g.grid[s3.row][s3.col] = s3;
                g.formationTurnManager.clearFormationStatusForActionPoints();
                g.formationManager.checkAllFormations(1, false);
                g.formationManager.refreshRegistry();
                const snakeAfter = { ts: s3.turnStartFormationStatus, cur: s3.formationStatus };
                return { spot, ids: { a1: a1.id, a2: a2.id, e1: e1.id, e2: e2.id, s3: s3.id }, hp0, hp1, snakeBefore, snakeAfter, attacked: Array.from(g.playerManager.attackedUnits || []) };
            })()`);
            assert(setup && !setup.error, 'E1 布置失败：' + q(setup));
            assert(setup.hp1.e1 < setup.hp0.e1 && setup.hp1.e2 < setup.hp0.e2, 'E1 自动阵型首次攻击未命中（前置失败）：' + q(setup));
            assert(setup.snakeBefore.ts !== true || setup.snakeAfter.cur !== true, 'E1 长蛇当前/开始状态前置不满足：' + q(setup));
            const hpBeforeSave = setup.hp1;
            await saveViaUi('自动阵型档');
            await loadViaMenu('自动阵型档');
            await sleep(700); // 超过延迟初始化 100ms
            const after = await evalJS(`(() => {
                const g = game, byId = id => g.unitRegistry.getById(id) || null;
                const e1 = byId(${q(setup.ids.e1)}), e2 = byId(${q(setup.ids.e2)}), s3 = byId(${q(setup.ids.s3)});
                return {
                    hp: { e1: e1 && e1.health, e2: e2 && e2.health },
                    snake: s3 ? { ts: s3.turnStartFormationStatus, cur: s3.formationStatus } : null,
                    attacked: Array.from(g.playerManager.attackedUnits || []),
                    loaded: game.loadedFromSave
                };
            })()`);
            assert(after.loaded && after.hp.e1 === hpBeforeSave.e1 && after.hp.e2 === hpBeforeSave.e2, 'E1 读档后自动阵型伤害被重放：' + q({ before: hpBeforeSave, after: after.hp }));
            assert(after.snake && after.snake.ts === true && after.snake.cur === false, 'E1 回合开始阵型快照被覆盖/丢失：' + q(after.snake));
            assert(after.attacked.includes(setup.ids.a1) && after.attacked.includes(setup.ids.a2), 'E1 阵型攻击单位门禁未恢复：' + q(after.attacked));
            // 读档后再触发正常攻击检测（点选/操作时都会跑）：已用门禁应阻止同一阵型本回合再次结算
            const recheck = await evalJS(`(() => {
                const g = game, byId = id => g.unitRegistry.getById(id) || null;
                g.checkForAttacks();
                g.formationManager.checkAllFormations(1);
                g.formationManager.refreshRegistry();
                const e1 = byId(${q(setup.ids.e1)}), e2 = byId(${q(setup.ids.e2)}), s3 = byId(${q(setup.ids.s3)});
                return { hp: { e1: e1 && e1.health, e2: e2 && e2.health }, snake: s3 ? { ts: s3.turnStartFormationStatus, cur: s3.formationStatus } : null };
            })()`);
            assert(recheck.hp.e1 === hpBeforeSave.e1 && recheck.hp.e2 === hpBeforeSave.e2, 'E1 读档后再次 checkForAttacks 重放了阵型伤害：' + q(recheck.hp));
            assert(recheck.snake && recheck.snake.ts === true && recheck.snake.cur === false, 'E1 再次检测后回合开始快照/当前阵型状态不对：' + q(recheck.snake));
            return '自动阵型 HP 不再下降（早=' + q(setup.hp0) + ' 首击后=' + q(hpBeforeSave) + ' 读档后=' + q(after.hp) + '）；turnStart=true/current=false 保持';
        });

        /* ───────── F. 坏档/错类型导入 ───────── */
        await check('F1 导入地图/坏 JSON/缺字段紧凑档/坏 base64：明确报错且留在主菜单，不进空白棋盘', async () => {
            await goto(base + '/start.html');
            const tryImport = async (label, text, filename = 'x.warpiece.json') => evalJS(`(() => {
                window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                const input = document.getElementById('load-local-save-file');
                const file = new File([${q(text)}], ${q(filename)}, { type: 'application/json' });
                const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return new Promise(res => setTimeout(() => res({ path: location.pathname, dialogs: window.__dialogs.slice() }), 350));
            })()`);
            const mapText = JSON.stringify(mapPlain);
            for (const [label, text] of [
                ['地图 JSON', mapText],
                ['坏 JSON', '{bad'],
                ['空 v3', '{"_v":"3.0"}'],
                ['任意 JSON', '{"hello":1}'],
                ['坏 base64', 'aGVsbG8='],
                ['截断紧凑档', JSON.stringify({ _v: '3.0', type: 'game_save', w: 50, h: 30, g: 'd' })]
            ]) {
                const r = await tryImport(label, text);
                assert(r.path === '/start.html', 'F1 ' + label + ' 不应跳转：' + q(r));
                assert(r.dialogs.some(m => /导入存档失败/.test(m)), 'F1 ' + label + ' 未提示导入失败：' + q(r.dialogs));
            }
            return '地图/坏JSON/空v3/任意JSON/坏base64/截断档 6 类全部拒绝并提示';
        });

        await check('F2 服务器/缓存坏档读档：回主菜单并显示可读错误，不落入模式选择/空白棋盘', async () => {
            // 场景1：直接在 sessionStorage 塞残缺档 → index?loadFromFile=true
            await goto(base + '/start.html');
            await evalJS(`sessionStorage.setItem('load_save_data', '{"_v":"3.0","type":"game_save","w":50,"h":30,"g":"d"}'); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadFromFile=true' });
            await waitFor(async () => await evalJS(`document.readyState === 'complete' && location.pathname === '/start.html'`), 15000, '坏档回主菜单');
            const banner = await waitFor(async () => await evalJS(`(() => { const b = document.getElementById('save-load-error-banner'); return b ? b.textContent : null; })()`), 6000, '错误横幅');
            assert(/读取存档失败/.test(banner) && /缺少|无法识别|不完整|网格/.test(banner), 'F2 错误横幅内容不对：' + q(banner));
            // 场景2：地图档伪装成存档 → 同样不得进空白棋盘
            await goto(base + '/start.html');
            await evalJS(`sessionStorage.setItem('load_save_data', ${JSON.stringify(JSON.stringify(mapPlain))}); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadFromFile=true' });
            await waitFor(async () => await evalJS(`location.pathname === '/start.html' && document.readyState === 'complete'`), 15000, '地图档回主菜单');
            const banner2 = await waitFor(async () => await evalJS(`(() => { const b = document.getElementById('save-load-error-banner'); return b ? b.textContent : null; })()`), 6000, '地图档错误横幅');
            assert(/读取存档失败/.test(banner2), 'F2 地图档未显示读档失败：' + q(banner2));
            const inGame = await evalJS(`typeof game !== 'undefined'`);
            assert(inGame === false, 'F2 失败后不应留在游戏页');
            return '残缺档/地图档均回 start.html 并显示错误横幅';
        });

        /* ───────── G. 离线下载兜底 → 真实文件导入 ───────── */
        await check('G1 本机浏览器存储失败自动下载 .warpiece.json；用下载的真实文件从主菜单导入并续玩', async () => {
            await loadMapSession('standard', 'hotseat');
            await evalJS(`(() => {
                game.playerManager.players[1].gold = 4321; game.playerManager.players[2].gold = 1234;
                game.turnManager.roundNumber = 8; game.turnManager.isDaytime = false;
                game.playerManager.players[1].restAndRecoverTurns = 4;
                game.chargeForwardActive = true;
                // 模拟本机存储写满/不可写：LocalSaveStore.save 抛错 → SaveManager 自动导出下载兜底
                LocalSaveStore.save = async function () { throw new Error('模拟本机存储空间不足'); };
                return true;
            })()`);
            const saveName = '离线%兜底:测试';
            await evalJS(`(() => { document.getElementById('save-game-button').click(); return true; })()`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 5000, 'save modal (offline)');
            await evalJS(`(() => { document.getElementById('save-name-input').value = ${q(saveName)}; document.getElementById('confirm-save').click(); return true; })()`);
            const dlFile = await waitFor(async () => {
                const files = fs.readdirSync(downloadDir).filter(f => /\.warpiece\.json$/i.test(f));
                return files.length ? files[0] : null;
            }, 15000, '下载兜底文件');
            assert(!/\.crdownload$/i.test(dlFile) && /^离线%兜底_测试\.warpiece\.json$/.test(dlFile), '下载文件名清洗不对：' + dlFile);
            const dlText = fs.readFileSync(path.join(downloadDir, dlFile), 'utf8');
            const dlJson = JSON.parse(dlText);
            assert(dlJson._v === '3.0' && dlJson.type === 'game_save' && dlJson.rn === 8 && dlJson.gt === 'hotseat' && dlJson.ps && dlJson.ps['1'].rr === 4, '下载文件内容不对：' + q({ v: dlJson._v, rn: dlJson.rn, ps: dlJson.ps }));
            await waitFor(async () => await evalJS(`(() => { const m = document.getElementById('message'); return m && /本机存储不可用/.test(m.textContent); })()`), 6000, '本地下载提示');
            const offlineMsg = await evalJS(`document.getElementById('message').textContent`);
            assert(/本机存储不可用/.test(offlineMsg) && /离线%兜底_测试\.warpiece\.json/.test(offlineMsg), '本机失败兜底提示不对：' + q(offlineMsg));
            // 真实读取下载文件 → 主菜单导入
            await goto(base + '/start.html');
            await evalJS(`(() => {
                window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                const input = document.getElementById('load-local-save-file');
                const file = new File([${q(dlText)}], ${q(dlFile)}, { type: 'application/json' });
                const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            })()`);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 15000, '导入跳转 index');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.loadedFromSave');
            await sleep(900);
            const imported = await evalJS(`({ loaded: game.loadedFromSave, round: game.turnManager.roundNumber, day: game.turnManager.isDaytime, gold1: game.playerManager.getGold(1), gold2: game.playerManager.getGold(2), rest1: game.playerManager.players[1].restAndRecoverTurns, charge: game.chargeForwardActive, current: game.playerManager.currentPlayerId, gameModeType: game.gameModeType, errors: window.__dialogs })`);
            assert(imported.loaded && imported.round === 8 && imported.day === false && imported.gold1 === 4321 && imported.gold2 === 1234 && imported.rest1 === 4 && imported.charge === true && imported.current === 1, 'G1 导入后状态丢失：' + q(imported));
            return '本机存储失败→下载 ' + dlFile + '→导入成功：round8/夜/4321/1234/休养4/一鼓作气';
        });

        /* ───────── H. AI 存档限制 + 续跑 ───────── */
        await check('H1 AI 回合禁止手动存档；旧式 AI 回合档读档后自动续跑并交还 P1', async () => {
            await loadMapSession('standard', 'ai', 2);
            await evalJS(`document.getElementById('slider-ball').click(); true`);
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 2`), 6000, 'AI turn start');
            const blocked = await evalJS(`(() => {
                window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                const before = document.getElementById('message').textContent;
                document.getElementById('save-game-button').click();
                return { modal: !!document.querySelector('.save-modal-overlay'), msg: document.getElementById('message').textContent, aiTurn: game.isAIControlledTurn() };
            })()`);
            assert(blocked.aiTurn === true && blocked.modal === false && /AI 回合进行中/.test(blocked.msg), 'H1 AI 回合未禁止存档：' + q(blocked));
            // 等 AI 正常完成并把回合交还 P1
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 1`), 60000, 'AI 正常结束回合');
            await sleep(300);
            // 制作一个“旧式 AI 回合中”存档：当前 P1 回合状态改 currentPlayer=2 + runtime 记录 P1 已结束
            const legacyRes = await evalJS(`(() => {
                const g = game;
                const raw = g.saveManager.createSaveData('legacy-ai-turn');
                raw.currentPlayer = 2;
                raw.runtime = raw.runtime || {};
                raw.runtime.playerTurnsInCurrentFullRound = [1];
                raw.gameModeType = 'ai'; raw.aiPlayerId = 2; raw.aiVersusAi = false;
                const compact = SaveCodec.toCompact(raw);
                const json = JSON.stringify(compact);
                sessionStorage.setItem('load_save_data', json);
                sessionStorage.setItem('game_mode', 'ai'); sessionStorage.setItem('ai_player', '2');
                return { len: json.length, rn: raw.roundNumber };
            })()`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadFromFile=true' });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 20000, 'legacy AI index');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.loadedFromSave', 25000);
            const startState = await evalJS(`({ current: game.playerManager.currentPlayerId, mode: game.gameModeType, ai: game.aiPlayerId, loaded: game.loadedFromSave, active: game.gameActive })`);
            assert(startState.loaded && startState.mode === 'ai' && startState.ai === 2 && startState.current === 2, 'H1 旧档读入状态不对：' + q(startState));
            await waitFor(async () => await evalJS(`game.playerManager.currentPlayerId === 1`), 60000, '旧式 AI 回合档读档后 AI 自动续跑');
            const resumed = await evalJS(`({ current: game.playerManager.currentPlayerId, round: game.turnManager.roundNumber, active: game.gameActive, errors: window.__dialogs })`);
            assert(resumed.current === 1 && resumed.active === true, 'H1 AI 续跑后未交还 P1：' + q(resumed));
            return 'AI 回合保存被拒；AI 正常结束回到 P1；旧式 AI 档读档自动续跑并回到 P1（round=' + resumed.round + '）';
        });

        await check('H2 AI 布阵：准备面板可见；P1 可保存；跳过进入 AI 布阵后禁止保存；自动开战', async () => {
            await loadMapSession('deployment', 'ai', 2);
            const prep1 = await evalJS(`({ display: getComputedStyle(document.getElementById('preparation-phase-ui')).display, label: document.getElementById('preparation-phase-player').textContent, isPrep: game.isPreparationPhase, aiTurn: game.isAIControlledTurn() })`);
            assert(prep1.isPrep && prep1.display !== 'none' && prep1.label === '玩家1' && prep1.aiTurn === false, 'H2 P1 AI 布阵准备状态不对：' + q(prep1));
            // P1 布阵阶段允许保存
            await evalJS(`document.getElementById('save-game-button').click(); true`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 4000, 'P1 AI 布阵可打开保存');
            await evalJS(`document.getElementById('cancel-save').click(); true`);
            // P1 跳过 → AI 布阵窗口：立即点保存应被拒
            const blocked = await evalJS(`(() => {
                window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                game.buildingManager.placeDeploymentUnit(14, 8, 'sword_warrior', 1);
                let bannerOk = false;
                for (let r = 1; r < game.gridSizeY - 2 && !bannerOk; r++) for (let c = 1; c < Math.floor(game.gridSizeX / 2) - 2 && !bannerOk; c++) {
                    if (game.grid[r] && game.grid[r][c]) continue;
                    const res = game.fortificationManager.placeDeploymentBuilding('banner', r, c, 1, 'horizontal');
                    if (res && res.ok) bannerOk = true;
                }
                document.getElementById('preparation-skip-button').click();
                const state = { prep: game.isPreparationPhase, prepPlayer: game.preparationPhasePlayer, aiTurn: game.isAIControlledTurn(), label: document.getElementById('preparation-phase-player').textContent };
                document.getElementById('save-game-button').click();
                return { bannerOk, state, modal: !!document.querySelector('.save-modal-overlay'), msg: document.getElementById('message').textContent };
            })()`);
            assert(blocked.bannerOk === true, 'H2 切AI布阵前P1军旗放置失败: ' + q(blocked));
            assert(blocked.state.aiTurn === true && blocked.modal === false && /AI 回合进行中/.test(blocked.msg), 'H2 AI 布阵期间未禁止保存：' + q(blocked));
            await waitFor(async () => await evalJS(`!game.isPreparationPhase && game.playerManager.currentPlayerId === 1`), 30000, 'AI 布阵完成并开战');
            const battle = await evalJS(`({ prep: game.isPreparationPhase, current: game.playerManager.currentPlayerId, p1: game.playerManager.players[1].units.length, p2: game.playerManager.players[2].units.length, aiTurn: game.isAIControlledTurn(), prepDisplay: getComputedStyle(document.getElementById('preparation-phase-ui')).display })`);
            assert(battle.prep === false && battle.current === 1 && battle.p1 > 0 && battle.p2 > 0 && battle.aiTurn === false && battle.prepDisplay === 'none', 'H2 AI 布阵后战斗状态异常：' + q(battle));
            return 'P1 准备面板可见/可存；跳过→AI 布阵禁止保存；AI 布阵完成开战（P1 ' + battle.p1 + ' 单位 / P2 ' + battle.p2 + ' 单位）';
        });

        /* ───────── F3. 旧式无 fogOfWar 存档 ───────── */
        await check('F3 缺少 fogOfWar 的旧式紧凑档读档不抛错：正常进入对局并补建迷雾', async () => {
            await loadMapSession('standard', 'hotseat');
            const json = await evalJS(`(() => {
                const raw = game.saveManager.createSaveData('old-no-fog');
                raw.roundNumber = 4; raw.currentPlayer = 1;
                delete raw.fogOfWar; delete raw.runtime;
                delete raw.bases[1].maxLevel; delete raw.bases[1].unitLimit; delete raw.bases[1].trainingCampBonus; delete raw.bases[1].isUpgrading; delete raw.bases[1].upgradeTurnsRemaining;
                return JSON.stringify(SaveCodec.toCompact(raw));
            })()`);
            await goto(base + '/start.html');
            await evalJS(`sessionStorage.setItem('load_save_data', ${q(json)}); sessionStorage.setItem('game_mode', 'hotseat'); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadFromFile=true' });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 20000, 'old-no-fog index');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.loadedFromSave', 25000);
            await sleep(800);
            const info = await evalJS(`(() => { const g = game; return { loaded: g.loadedFromSave, active: g.gameActive, round: g.turnManager.roundNumber, fog: !!(g.fogOfWarManager && g.fogOfWarManager.canvas), fogEnabled: g.fogOfWarManager && g.fogOfWarManager.fogEnabled, units: g.unitRegistry.getAll().length, base1: g.structureManager.getBase(1) ? { maxLevel: g.structureManager.getBase(1).maxLevel, unitLimit: g.structureManager.getBase(1).unitLimit, trainingCampBonus: g.structureManager.getBase(1).trainingCampBonus } : null, path: location.pathname }; })()`);
            assert(info.loaded && info.active && info.round === 4 && info.path === '/index.html', 'F3 旧档未正常载入：' + q(info));
            assert(info.fog && info.units > 0 && info.base1 && info.base1.maxLevel === 2 && info.base1.unitLimit === 32, 'F3 旧档迷雾/基地回退不对：' + q(info));
            return '无 fogOfWar/无 runtime/旧基地字段档：正常载入 round4，迷雾补建，旧基地推断 maxLevel=2/unitLimit=32';
        });

        /* ───────── I. 迷雾 / 滚动地图 / 展开+base64 导入 ───────── */
        await check('I1 迷雾读档：可见格逐格指纹一致（不靠“可见格>0”的弱断言）', async () => {
            await loadMapSession('standard', 'hotseat');
            await evalJS(`(() => { if (game.fogOfWarManager) { game.fogOfWarManager.fogEnabled = true; game.fogOfWarManager.updateFog(); } return true; })()`);
            await sleep(500);
            const grab = `(() => { const g = game; const f = g.fogOfWarManager; if (!f || !Array.isArray(f.fogGrid)) return null; let s = ''; for (let i = 0; i < f.fogGrid.length; i++) s += f.fogGrid[i] ? '1' : '0'; return { enabled: f.fogEnabled, fp: s, visible: (s.match(/1/g) || []).length, hidden: document.querySelectorAll('.piece.fog-hidden').length, canvas: !!f.canvas }; })()`;
            const before = await evalJS(grab);
            assert(before && before.canvas && before.enabled === true && before.visible > 0, 'I1 前置迷雾未初始化：' + q(before));
            await saveViaUi('迷雾指纹档');
            await loadViaMenu('迷雾指纹档');
            const after = await evalJS(grab);
            assert(after && after.enabled === true && after.canvas === true, 'I1 读档后迷雾未初始化：' + q(after));
            assert(after.fp === before.fp, 'I1 迷雾可见格指纹变化：before=' + before.visible + ' after=' + after.visible);
            assert(after.hidden === before.hidden, 'I1 迷雾隐藏单位数变化：' + before.hidden + '→' + after.hidden);
            return '视野指纹 ' + before.fp.length + ' 格完全一致；可见=' + before.visible + '；雾隐藏单位=' + before.hidden;
        });

        await check('I2 滚动联通(scrollingMap)状态存读档保留，并在读档后建立滚筒投影', async () => {
            await loadMapSession('standard', 'hotseat');
            await evalJS(`(() => { game.scrollingMap = true; return true; })()`);
            await sleep(300);
            await saveViaUi('滚动联通档');
            await loadViaMenu('滚动联通档');
            const after = await evalJS(`(() => { const g = game; return { scroll: g.scrollingMap, hasProj: !!(g.projectionManager && g.projectionManager.projections && g.projectionManager.projections.has(0)), projCount: g.projectionManager ? g.projectionManager.projections.size : 0, units: g.unitRegistry.getAll().length, w: g.gridSizeX, h: g.gridSizeY, pieceDom: document.querySelectorAll('.projection .piece, #pieces-layer .piece').length, active: g.gameActive }; })()`);
            assert(after.scroll === true && after.hasProj === true && after.units > 0 && after.w === 50 && after.h === 30 && after.active === true, 'I2 滚动地图状态/投影未恢复：' + q(after));
            assert(after.pieceDom >= after.units, 'I2 读档后投影内棋子未渲染：' + q(after));
            return 'scrollingMap=true；投影 0 已建立；单位 ' + after.units + ' / DOM ' + after.pieceDom;
        });

        await check('I3 旧式展开存档 + base64 存档文件均能从主菜单真实导入并继续', async () => {
            await loadMapSession('standard', 'hotseat');
            const files = await evalJS(`(() => {
                game.playerManager.players[1].gold = 3131; game.turnManager.roundNumber = 5; game.turnManager.isDaytime = false;
                const expanded = JSON.stringify(game.saveManager.createSaveData('展开导入'));
                const compact = JSON.stringify(SaveCodec.toCompact(game.saveManager.createSaveData('base64导入')));
                return { expanded, compact };
            })()`);
            const importText = async (text, filename) => {
                await goto(base + '/start.html');
                await evalJS(`(() => {
                    window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                    const input = document.getElementById('load-local-save-file');
                    const file = new File([${q(text)}], ${q(filename)}, { type: 'application/json' });
                    const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    return true;
                })()`);
                await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 20000, 'import navigate ' + filename);
                await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
                await waitGame('game.loadedFromSave', 25000);
                await sleep(800);
                return evalJS(`({ round: game.turnManager.roundNumber, gold: game.playerManager.getGold(1), day: game.turnManager.isDaytime, loaded: game.loadedFromSave, active: game.gameActive })`);
            };
            const exp = await importText(files.expanded, 'expanded-save.json');
            assert(exp.loaded && exp.active && exp.round === 5 && exp.gold === 3131 && exp.day === false, 'I3 展开格式导入失败：' + q(exp));
            const b64 = Buffer.from(files.compact, 'utf8').toString('base64');
            const fromB64 = await importText(b64, 'old-base64-save.txt');
            assert(fromB64.loaded && fromB64.active && fromB64.round === 5 && fromB64.gold === 3131 && fromB64.day === false, 'I3 base64 导入失败：' + q(fromB64));
            return '展开 JSON（旧导出）与 base64 均成功导入：round5/夜/金币3131';
        });

        /* ───────── J. 保存弹窗健壮性 / 请求超时 ───────── */
        await check('J1 保存弹窗：Enter 连按/重复点击只写一次本机存档；保存中按钮禁用；完成后恢复', async () => {
            await loadMapSession('standard', 'hotseat');
            const res = await evalJS(`(async () => {
                window.__localSaveCount = 0;
                const origSave = LocalSaveStore.save.bind(LocalSaveStore);
                LocalSaveStore.save = async function (accountId, payload) {
                    window.__localSaveCount++;
                    await new Promise(r => setTimeout(r, 500));
                    return origSave(accountId, payload);
                };
                document.getElementById('save-game-button').click();
                await new Promise(r => setTimeout(r, 80));
                const input = document.getElementById('save-name-input');
                input.value = '弹窗并发测试';
                const ev = new KeyboardEvent('keypress', { key: 'Enter', bubbles: true, cancelable: true });
                input.dispatchEvent(ev);
                input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', bubbles: true, cancelable: true }));
                const confirmBtn = document.getElementById('confirm-save');
                confirmBtn.click(); confirmBtn.click();
                // doSave 会先异步读列表做同名覆盖检查；等真正进入 LocalSaveStore.save 后再采样“保存中”状态
                for (let i = 0; i < 80 && window.__localSaveCount === 0; i++) await new Promise(r => setTimeout(r, 25));
                const during = { count: window.__localSaveCount, confirmDisabled: confirmBtn.disabled, cancelDisabled: document.getElementById('cancel-save').disabled };
                await new Promise(r => setTimeout(r, 800));
                const after = { count: window.__localSaveCount, modal: !!document.querySelector('.save-modal-overlay'), cancelDisabled: (document.getElementById('cancel-save') || {}).disabled };
                LocalSaveStore.save = origSave;
                return { during, after };
            })()`);
            assert(res.during.count === 1, 'J1 连按/重复点击写入多次本机存档：' + q(res));
            assert(res.during.confirmDisabled === true && res.during.cancelDisabled === true, 'J1 保存中按钮未禁用：' + q(res.during));
            assert(res.after.count === 1 && res.after.modal === false, 'J1 保存结束后未只完成一次/未关闭弹窗：' + q(res.after));
            const stored = await evalJS(`(async () => { const a = AccountSession.current(); const l = await LocalSaveStore.list(a.id); return { found: l.some(x => x.name === '弹窗并发测试'), count: l.filter(x => x.name === '弹窗并发测试').length }; })()`);
            assert(stored.found && stored.count === 1, 'J1 弹窗保存的本机存档未落库或重复：' + q(stored));
            return '连按 Enter×2 + 点击×2 → 仅 1 次 LocalSaveStore.save；保存中 confirm/cancel 均禁用；完成关闭';
        });

        await check('J2 API 请求超时会明确失败（不会无限挂起按钮/避免兜底永远不触发）', async () => {
            const msg = await evalJS(`(async () => {
                const orig = window.fetch;
                window.fetch = function (url, opts) {
                    return new Promise((resolve, reject) => {
                        const sig = opts && opts.signal;
                        if (sig) sig.addEventListener('abort', () => { const e = new Error('Aborted'); e.name = 'AbortError'; reject(e); });
                    });
                };
                const t0 = Date.now(); let msg = '';
                try { await ApiClient._json('/api/never-responds', {}, 80); msg = 'resolved'; } catch (e) { msg = e.message; }
                window.fetch = orig;
                return { msg, ms: Date.now() - t0 };
            })()`);
            assert(/请求超时/.test(msg.msg) && msg.ms < 2500, 'J2 超时处理不对：' + q(msg));
            return '80ms 超时用例 → “' + msg.msg + '”（' + msg.ms + 'ms）';
        });

        /* ───────── K. 按账号本机存档 / 隔离 / 导出删除 / 游客登录 ───────── */
        await check('K1 账号隔离 + 本机 IndexedDB 持久化 + 服务器零存档：A/B 互不可见，刷新后仍在', async () => {
            await useAccount(accountA);
            await loadMapSession('standard', 'hotseat');
            const backend = await evalJS(`LocalSaveStore.backend()`);
            assert(backend === 'indexeddb', '主后端应为 IndexedDB，实际 ' + backend);
            await evalJS(`(() => { game.playerManager.players[1].gold = 1111; game.turnManager.roundNumber = 6; game.turnManager.isDaytime = false; return true; })()`);
            await saveViaUi('账号A专属档');
            const aId = String(accountA.account.id), bId = String(accountB.account.id);
            const aList0 = await evalJS(`(async () => await LocalSaveStore.list(${q(aId)}))()`);
            assert(aList0.some(x => x.name === '账号A专属档' && x.roundNumber === 6), 'A 的本机存档元数据不对：' + q(aList0));

            // 切到账号 B：看不到 A 的存档（即使同一浏览器/同一 IndexedDB）
            await useAccount(accountB);
            await goto(base + '/start.html');
            await waitAccountReady(accountB.account.id);
            const bModal0 = await getLoadModal();
            assert(/@saveui_bob/.test(bModal0.title) && bModal0.items.length === 0 && /saveui_bob/.test(bModal0.empty.join(' ')), 'B 账号不应看到 A 的存档/应有空态提示：' + q(bModal0));
            await closeStartModal();
            await loadMapSession('standard', 'hotseat');
            await evalJS(`(() => { game.playerManager.players[1].gold = 2222; game.turnManager.roundNumber = 4; return true; })()`);
            await saveViaUi('账号B专属档');
            await goto(base + '/start.html');
            await waitAccountReady(accountB.account.id);
            const bModal1 = await getLoadModal();
            assert(bModal1.items.length === 1 && bModal1.items[0].name === '账号B专属档' && !bModal1.items.some(x => x.name === '账号A专属档'), 'B 列表应只有自己的存档：' + q(bModal1));
            assert(bModal1.items[0].actions.includes('load') && bModal1.items[0].actions.includes('export') && bModal1.items[0].actions.includes('delete'), '行操作应含读取/导出/删除：' + q(bModal1.items[0].actions));
            await closeStartModal();

            // 切回账号 A：A 的存档仍在（页面已多次重载，验证 IndexedDB 持久化），B 的不可见
            await useAccount(accountA);
            await goto(base + '/start.html');
            await waitAccountReady(accountA.account.id);
            const aModal = await loadViaMenu('账号A专属档');
            assert(aModal.some(x => x.name === '账号A专属档' && /回合 6/.test(x.detail)) && !aModal.some(x => x.name === '账号B专属档'), 'A 读档列表/详情不对：' + q(aModal));
            const restored = await evalJS(`({ round: game.turnManager.roundNumber, gold: game.playerManager.getGold(1), day: game.turnManager.isDaytime, loaded: game.loadedFromSave })`);
            assert(restored.loaded && restored.round === 6 && restored.gold === 1111 && restored.day === false, 'A 的存档读回状态不对：' + q(restored));
            await goto(base + '/start.html');
            await waitAccountReady(accountA.account.id);
            const aModal2 = await getLoadModal();
            assert(aModal2.items.some(x => x.name === '账号A专属档') && !aModal2.items.some(x => x.name === '账号B专属档'), '切回 A 后本机列表不隔离：' + q(aModal2));
            await closeStartModal();

            // 服务器完全未参与：旧接口 410、SAVES_DIR 空、仓库 data/saves 未被测试写入
            const legacy = await fetch(base + '/api/saves');
            assert(legacy.status === 410, '旧 /api/saves 应 410，实际 ' + legacy.status);
            assert(fs.readdirSync(savesDir).length === 0, '测试期间不应在服务器 SAVES_DIR 写出文件：' + q(fs.readdirSync(savesDir)));
            const dataSavesAfter = (() => { try { return fs.readdirSync(path.join(ROOT, 'data', 'saves')).sort(); } catch (_) { return []; } })();
            assert(JSON.stringify(dataSavesAfter) === JSON.stringify(dataSavesBefore), 'data/saves 被写入：' + q({ before: dataSavesBefore, after: dataSavesAfter }));
            return 'backend=indexeddb；A 1 份/B 1 份互不可见；跨页重载持久；服务器 /api/saves=410 且零文件';
        });

        await check('K2 本机存档导出文件 → 删除该档 → 再用导出文件导入续玩；删除仅影响当前账号', async () => {
            await useAccount(accountA);
            await goto(base + '/start.html');
            await waitAccountReady(accountA.account.id);
            const aId = String(accountA.account.id);
            await getLoadModal();
            // 1) 导出国 A 档
            await evalJS(`(() => {
                const row = Array.from(document.querySelectorAll('#modal-list .modal-item')).find(r => ((r.querySelector('.modal-item-name') || {}).textContent || '') === '账号A专属档');
                if (!row) throw new Error('A 档行不存在');
                row.querySelector('.modal-item-btn.export').click();
                return true;
            })()`);
            const exportedFile = await waitFor(async () => {
                const files = fs.readdirSync(downloadDir).filter(f => /\.warpiece\.json$/i.test(f) && /账号A专属档/.test(f));
                return files.length ? files[0] : null;
            }, 12000, '导出文件下载');
            const exportText = fs.readFileSync(path.join(downloadDir, exportedFile), 'utf8');
            const exportJson = JSON.parse(exportText);
            assert(exportJson._v === '3.0' && exportJson.type === 'game_save' && exportJson.rn === 6 && exportJson.n === '账号A专属档', '导出文件内容不对：' + q({ v: exportJson._v, rn: exportJson.rn, n: exportJson.n }));
            assert(exportedFile === '账号A专属档.warpiece.json', '导出文件名不符：' + exportedFile);

            // 2) 删除 A 档（confirm 桩返回 true）；列表刷新后 A 档消失，B 档不应出现
            await evalJS(`(() => {
                const row = Array.from(document.querySelectorAll('#modal-list .modal-item')).find(r => ((r.querySelector('.modal-item-name') || {}).textContent || '') === '账号A专属档');
                if (!row) throw new Error('A 档行不存在(删除前)');
                row.querySelector('.modal-item-btn.delete').click();
                return true;
            })()`);
            await waitFor(async () => await evalJS(`(async () => {
                const rows = Array.from(document.querySelectorAll('#modal-list .modal-item-name')).map(e => e.textContent);
                const l = await LocalSaveStore.list(${q(aId)});
                return !rows.includes('账号A专属档') && !l.some(x => x.name === '账号A专属档');
            })()`), 10000, 'A 档删除并刷新列表');
            const afterDel = await evalJS(`(async () => ({ rows: Array.from(document.querySelectorAll('#modal-list .modal-item-name')).map(e => e.textContent), empty: Array.from(document.querySelectorAll('#modal-list .modal-empty')).map(e => e.textContent), a: await LocalSaveStore.list(${q(aId)}), b: await LocalSaveStore.list(${q(String(accountB.account.id))}) }))()`);
            assert(!afterDel.a.some(x => x.name === '账号A专属档') && afterDel.b.length === 1 && afterDel.b[0].name === '账号B专属档', '删除后 A/B 列表状态不对：' + q(afterDel));
            await closeStartModal();

            // 3) 用刚导出的真实文件从主菜单导入（已删除的原档不会再有，纯文件恢复）
            await evalJS(`(() => {
                window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); };
                const input = document.getElementById('load-local-save-file');
                const file = new File([${q(exportText)}], ${q(exportedFile)}, { type: 'application/json' });
                const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            })()`);
            await waitFor(async () => await evalJS(`location.pathname === '/index.html' && document.readyState === 'complete'`), 15000, '导入导出文件跳转');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.loadedFromSave');
            await sleep(900);
            const imp = await evalJS(`({ loaded: game.loadedFromSave, round: game.turnManager.roundNumber, gold: game.playerManager.getGold(1), day: game.turnManager.isDaytime })`);
            assert(imp.loaded && imp.round === 6 && imp.gold === 1111 && imp.day === false, '导出文件导入后状态不对：' + q(imp));
            return '导出 ' + exportedFile + '（rn6）→ 删除 A 档（B 档不受影响）→ 文件导入恢复 round6/金币1111/夜';
        });

        await check('K3 未登录游客不可保存：自动弹账号登录；登录后存档带账号、写入该账号本机库', async () => {
            await useAccount(null);
            await goto(base + '/start.html');
            await waitAccountReady(null);
            const startGuest = await evalJS(`({ profile: localStorage.getItem('warpiece.account.profile'), token: localStorage.getItem('warpiece.account.token'), bar: getComputedStyle(document.getElementById('ap-bar')).display, current: AccountSession.current() })`);
            assert(!startGuest.profile && !startGuest.token && !startGuest.current && startGuest.bar !== 'none', '游客开始页状态不对：' + q(startGuest));
            await evalJS(`sessionStorage.clear(); sessionStorage.setItem('load_map_data', ${JSON.stringify(JSON.stringify(mapPlain))}); sessionStorage.setItem('load_map_mode', 'standard'); sessionStorage.setItem('game_mode', 'hotseat'); true`);
            await cdp.send('Page.navigate', { url: base + '/index.html?loadMapFromFile=true' });
            await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 20000, 'guest index load');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitGame('game.skipModeSelection');
            await evalJS(`window.__dialogs = []; window.alert = m => { window.__dialogs.push(String(m)); }; window.confirm = () => true; true`);
            await waitAccountReady(null);
            const indexGuest = await evalJS(`({ display: getComputedStyle(document.getElementById('ap-bar')).display, account: AccountSession.current() })`);
            assert(indexGuest.display === 'none' && !indexGuest.account, '游戏页应隐藏账号条且当前为游客：' + q(indexGuest));
            // 点保存：不弹保存框，弹账号登录框 + 提示请先登录
            await evalJS(`document.getElementById('save-game-button').click(); true`);
            await waitFor(async () => await evalJS(`!(document.getElementById('ap-modal') || {}).hidden`), 4000, '游客点保存应弹出登录框');
            const guestTry = await evalJS(`({ saveModal: !!document.querySelector('.save-modal-overlay'), msg: document.getElementById('message').textContent, apHidden: document.getElementById('ap-modal').hidden })`);
            assert(guestTry.saveModal === false && /请先登录/.test(guestTry.msg) && guestTry.apHidden === false, '游客保存拦截/登录弹窗不对：' + q(guestTry));
            // 在游戏页直接登录（账号 A），无需刷新/丢失对局
            await evalJS(`(() => { document.getElementById('ap-username').value = ${q(accountA.username)}; document.getElementById('ap-password').value = ${q(accountA.password)}; document.getElementById('ap-login').click(); return true; })()`);
            await waitFor(async () => await evalJS(`(() => { const a = window.AccountSession && AccountSession.current(); return !!(a && a.username === 'saveui_alice'); })()`), 10000, '游戏页内登录完成');
            await sleep(650); // AccountPanel 登录成功 500ms 后自动关弹窗
            const logged = await evalJS(`({ current: AccountSession.current() && AccountSession.current().username, modalHidden: document.getElementById('ap-modal').hidden, bar: getComputedStyle(document.getElementById('ap-bar')).display, active: game.gameActive, loaded: game.loadedFromSave })`);
            assert(logged.current === 'saveui_alice' && logged.modalHidden === true && logged.bar === 'none' && logged.active === true, '游戏页内登录后状态不对：' + q(logged));
            // 再点保存：弹出保存框并带账号提示；写入 A 的账号库
            await evalJS(`document.getElementById('save-game-button').click(); true`);
            await waitFor(async () => await evalJS(`!!document.querySelector('.save-modal-overlay')`), 5000, '登录后保存弹窗');
            const hint = await evalJS(`(document.getElementById('save-modal-hint') || {}).textContent || ''`);
            assert(/@saveui_alice/.test(hint) && /本机浏览器/.test(hint) && /不上传服务器/.test(hint), '保存弹窗账号/本机提示不对：' + q(hint));
            await evalJS(`(() => { document.getElementById('save-name-input').value = '登录后本机档'; document.getElementById('confirm-save').click(); return true; })()`);
            await waitFor(async () => await evalJS(`(async () => { const a = AccountSession.current(); if (!a) return false; const l = await LocalSaveStore.list(a.id); return l.some(x => x.name === '登录后本机档'); })()`), 10000, '登录后保存落库');
            await waitFor(async () => await evalJS(`!document.querySelector('.save-modal-overlay')`), 5000, '登录后保存弹窗关闭');
            const savedMsg = await evalJS(`document.getElementById('message').textContent`);
            assert(/已保存到本机/.test(savedMsg) && /saveui_alice/.test(savedMsg) && /登录后本机档/.test(savedMsg), '保存成功提示不对：' + q(savedMsg));
            const aId = String(accountA.account.id);
            assert((await evalJS(`(async()=>await LocalSaveStore.list(${q(aId)}))()`)).some(x => x.name === '登录后本机档'), '账号 A 本机库无新档');
            return '游客保存被拦截并弹登录；游戏页内登录后对局保留；保存提示“已保存到本机 @saveui_alice”；A 库新增';
        });

        await check('K4 IndexedDB 被禁用时自动降级 localStorage；恢复正常后合并可见、可删除', async () => {
            await useAccount(accountB);
            // 新文档里禁用 IndexedDB，模拟隐私模式/IndexedDB 不可用
            const idbBlock = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
                source: `try{Object.defineProperty(window,'indexedDB',{value:undefined,configurable:true});}catch(e){try{window.indexedDB=undefined;}catch(_){}}`
            });
            const idbBlockId = idbBlock.identifier;
            try {
                await goto(base + '/start.html');
                await waitAccountReady(accountB.account.id);
                const disabled = await evalJS(`(async () => ({ idb: typeof indexedDB, backend: await LocalSaveStore.backend() }))()`);
                assert(disabled.idb === 'undefined' && disabled.backend === 'localstorage', 'IndexedDB 禁用未生效/未降级：' + q(disabled));
                await loadMapSession('standard', 'hotseat');
                const bBackend = await evalJS(`LocalSaveStore.backend()`);
                assert(bBackend === 'localstorage', '游戏页应走 localStorage 降级，实际 ' + bBackend);
                await evalJS(`(() => { game.playerManager.players[1].gold = 3333; game.turnManager.roundNumber = 9; return true; })()`);
                await saveViaUi('索引库降级档');
                const bId = String(accountB.account.id);
                const lsCheck = await evalJS(`(async () => ({ list: await LocalSaveStore.list(${q(bId)}), raw: localStorage.getItem(LocalSaveStore.LS_PREFIX + ${q(bId)}) }))()`);
                assert(lsCheck.list.some(x => x.name === '索引库降级档' && x.roundNumber === 9) && /索引库降级档/.test(lsCheck.raw || ''), '降级档未写入 localStorage：' + q({ names: lsCheck.list.map(x => x.name), raw: (lsCheck.raw || '').slice(0, 60) }));
                await goto(base + '/start.html');
                await waitAccountReady(accountB.account.id);
                const lsModal = await getLoadModal();
                assert(lsModal.items.some(x => x.name === '索引库降级档') && !lsModal.items.some(x => x.name === '账号B专属档'), 'IDB 被禁用时应显示 localStorage 降级档（IDB 档此时不可读）：' + q(lsModal.items.map(x => x.name)));
            } finally {
                try { await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: idbBlockId }); } catch (_) {}
            }
            // 恢复正常 IndexedDB 模式（新文档不再禁用）→ 合并列表仍能看到 LS 降级档，并且可正常删除
            await goto(base + '/start.html');
            await waitAccountReady(accountB.account.id);
            const normal = await evalJS(`(async () => ({ backend: await LocalSaveStore.backend(), idb: typeof indexedDB }))()`);
            assert(normal.backend === 'indexeddb' && normal.idb !== 'undefined', '恢复后应回到 IndexedDB：' + q(normal));
            const merged = await getLoadModal();
            assert(merged.items.some(x => x.name === '索引库降级档') && merged.items.some(x => x.name === '账号B专属档'), '恢复正常后未合并显示 localStorage 降级档：' + q(merged.items.map(x => x.name)));
            await evalJS(`(() => {
                const row = Array.from(document.querySelectorAll('#modal-list .modal-item')).find(r => ((r.querySelector('.modal-item-name') || {}).textContent || '') === '索引库降级档');
                if (!row) throw new Error('降级档行不存在');
                row.querySelector('.modal-item-btn.delete').click();
                return true;
            })()`);
            const bId = String(accountB.account.id);
            await waitFor(async () => await evalJS(`(async () => {
                const rows = Array.from(document.querySelectorAll('#modal-list .modal-item-name')).map(e => e.textContent);
                const l = await LocalSaveStore.list(${q(bId)});
                return !rows.includes('索引库降级档') && !l.some(x => x.name === '索引库降级档');
            })()`), 10000, '合并视图删除降级档');
            const bAfter = await evalJS(`(async()=>await LocalSaveStore.list(${q(bId)}))()`);
            assert(bAfter.some(x => x.name === '账号B专属档') && !bAfter.some(x => x.name === '索引库降级档'), '删除降级档后 B 列表不对：' + q(bAfter.map(x => x.name)));
            await closeStartModal();
            return 'IDB 禁用→localstorage 写入降级档；恢复→IDB 旧档+LS 降级档合并可见；删除降级档不伤 IDB 档';
        });

        await check('Z 全程无未捕获页面异常', async () => {
            assert(pageErrors.length === 0, '页面异常：' + pageErrors.slice(0, 4).join(' | '));
            assert(fs.readdirSync(savesDir).length === 0, '全程服务器 SAVES_DIR 应为空：' + q(fs.readdirSync(savesDir)));
            const dataSavesAfter = (() => { try { return fs.readdirSync(path.join(ROOT, 'data', 'saves')).sort(); } catch (_) { return []; } })();
            assert(JSON.stringify(dataSavesAfter) === JSON.stringify(dataSavesBefore), '全程 data/saves 被写入');
            return '0 异常';
        });
    } finally {
        if (cdp) cdp.close();
        try { edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
        await sleep(500);
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(64));
    console.log('存档全链路浏览器测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试执行异常:', e); process.exit(1); });
