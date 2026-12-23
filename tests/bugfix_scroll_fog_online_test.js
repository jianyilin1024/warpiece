#!/usr/bin/env node
/**
 * bugfix_scroll_fog_online_test.js — 2026-12-23 玩家在线测试 3 条 BUG 的回归
 *
 * 覆盖：
 *  A. 滚动联通（b6b0 / 6u14 共同根因）：权威端置 scrollingMap + 快照持久化/恢复；跨边界移动 49→0 / 0→49；
 *     投影 0 锚点必须始终保留（含相机拖远）——旧逻辑 minCopy>0 会销毁投影 0，导致 #pieces-layer 消失、
 *     reloadAllPieces 抛错；“滚动联通使用后没法联通/掉线”一条链。
 *  B. 副本攻击范围同步（6u14，也是 b6b0 掉线根因）：syncAttackIndicators 旧实现把上一轮投影副本当源再克隆、
 *     每轮 ×(投影数) 指数膨胀（实测 10→50→250→1250→6250→31250，主线程卡死 → WS 心跳超时/断线）；
 *     且移动后旧位置的指示器永远不消失。修复后必须幂等：重复同步数量不变、移动后旧格全清/新格各投影都有。
 *  C. 纵观全局（hd9e）：服务端 snapshotFor(施放者) 给全亮网格 + 全部敌方单位；客户端 applySaveData 后
 *     applyAuthoritySnapshot 还会调 updateFog()，旧实现按单位视野重算把全亮覆盖回常规视野（explored 仍全 1
 *     → 只剩地形无雾、敌方单位被 applyFogVisibility 隐藏）。修复后 updateFog 对 globalViewPlayers 保持全亮、
 *     主投影+副本敌方单位可见；回合结束 globalViewPlayers 清空后恢复常规视野/隐藏敌人，地形探索保留。
 *
 * 无头：DOM stub + 真实 MapProjectionManager / FogOfWarManager / DisplayManager 方法 + 权威引擎 AuthoritativeMatch。
 * 用法：node tests/bugfix_scroll_fog_online_test.js
 */
'use strict';
const { skipPrep, readyPrep } = require('./_prep_helpers');

const { boot, globalValue } = require('./headless_smoke.js');
const { AuthoritativeMatch } = require('../server/engine/match');

/* ───────────────────────── 断言的输出 ───────────────────────── */
const results = [];
async function check(name, fn) {
    try {
        const detail = await fn();
        results.push({ ok: true, name, detail });
        console.log('  OK    ' + name + (detail ? ' — ' + detail : ''));
    } catch (e) {
        results.push({ ok: false, name, detail: e.message });
        console.log('  FAIL  ' + name + ' — ' + e.message);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
const q = (v) => { try { return JSON.stringify(v); } catch (_) { return String(v); } };

/* ───────────────────────── 迷你 DOM（支持本测试用到的选择器） ───────────────────────── */
function camelAttr(name) {
    return String(name).replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}
function matchSingle(el, part) {
    part = part.trim();
    if (!part) return false;
    const re = /(^[a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
    let m, any = false;
    while ((m = re.exec(part))) {
        any = true;
        if (m[1]) { if (el.tagName !== m[1].toUpperCase()) return false; }
        else if (m[2]) { if (el.id !== m[2]) return false; }
        else if (m[3]) { if (!el.classList.contains(m[3])) return false; }
        else if (m[4]) {
            const key = camelAttr(m[4]);
            let v = el.dataset[key];
            if (v === undefined) v = el._attrs[m[4]];
            if (m[5] !== undefined) { if (String(v) !== m[5]) return false; }
            else if (v === undefined || v === null) return false;
        }
    }
    return any;
}
function matches(el, selector) {
    return String(selector).split(',').some(p => matchSingle(el, p));
}

function createMiniDom() {
    class El {
        constructor(tag) {
            this.tagName = String(tag || 'div').toUpperCase();
            this.id = '';
            this._classes = new Set();
            this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
            this.dataset = {};
            this._attrs = {};
            this.children = [];
            this.parentNode = null;
            this.textContent = '';
            this._listeners = {};
            const self = this;
            this.classList = {
                add(...cs) { cs.forEach(c => String(c).split(/\s+/).filter(Boolean).forEach(x => self._classes.add(x))); },
                remove(...cs) { cs.forEach(c => self._classes.delete(c)); },
                contains(c) { return self._classes.has(c); },
                toggle(c, force) {
                    if (force === true) { self._classes.add(c); return true; }
                    if (force === false) { self._classes.delete(c); return false; }
                    if (self._classes.has(c)) { self._classes.delete(c); return false; }
                    self._classes.add(c); return true;
                }
            };
        }
        get className() { return Array.from(this._classes).join(' '); }
        set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
        get firstChild() { return this.children[0] || null; }
        get innerHTML() { return ''; }
        set innerHTML(v) {
            if (v === '' || v == null) { this.children.forEach(c => { c.parentNode = null; }); this.children = []; }
        }
        get isConnected() { let n = this; while (n) { if (n === doc.documentElement) return true; n = n.parentNode; } return false; }
        appendChild(c) {
            if (c && c.tagName === 'FRAGMENT') {
                const kids = c.children.slice();
                for (const k of kids) { c.removeChild(k); this.appendChild(k); }
                return c;
            }
            if (c.parentNode && c.parentNode !== this) c.parentNode.removeChild(c);
            this.children.push(c); c.parentNode = this; return c;
        }
        insertBefore(c, ref) {
            if (c && c.tagName === 'FRAGMENT') {
                const kids = c.children.slice();
                for (const k of kids) { c.removeChild(k); this.insertBefore(k, ref); }
                return c;
            }
            if (c.parentNode && c.parentNode !== this) c.parentNode.removeChild(c);
            const i = this.children.indexOf(ref);
            if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
            c.parentNode = this; return c;
        }
        removeChild(c) {
            const i = this.children.indexOf(c);
            if (i >= 0) this.children.splice(i, 1);
            c.parentNode = null; return c;
        }
        remove() { if (this.parentNode) this.parentNode.removeChild(this); }
        setAttribute(k, v) { this._attrs[k] = String(v); if (k === 'id') this.id = String(v); }
        getAttribute(k) { if (k === 'id') return this.id; if (k.startsWith('data-')) { const v = this.dataset[camelAttr(k)]; return v === undefined ? null : String(v); } return this._attrs[k] !== undefined ? this._attrs[k] : null; }
        removeAttribute(k) { if (k === 'id') this.id = ''; delete this._attrs[k]; if (k.startsWith('data-')) delete this.dataset[camelAttr(k)]; }
        addEventListener() {}
        removeEventListener() {}
        getBoundingClientRect() { return { left: 0, top: 0, width: 30, height: 30, right: 30, bottom: 30 }; }
        getContext() { return makeCtx2D(); }
        focus() {}
        click() {}
        contains(node) { let n = node; while (n) { if (n === this) return true; n = n.parentNode; } return false; }
        cloneNode(deep) {
            const copy = new El(this.tagName);
            copy.id = this.id;
            copy._classes = new Set(this._classes);
            copy.style = Object.assign({}, this.style, {
                setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }
            });
            copy.dataset = Object.assign({}, this.dataset);
            copy._attrs = Object.assign({}, this._attrs);
            copy.textContent = this.textContent;
            if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
            return copy;
        }
        closest(selector) { let n = this; while (n) { if (n.tagName && matches(n, selector)) return n; n = n.parentNode; } return null; }
        querySelectorAll(selector) {
            const out = [];
            const walk = (node) => {
                for (const c of node.children) {
                    if (c.tagName && matches(c, selector)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
        dispatchEvent() { return true; }
    }
    const doc = {
        documentElement: new El('html'),
        body: new El('body'),
        title: 'test',
        createElement: (tag) => new El(tag),
        createTextNode: (t) => ({ textContent: t }),
        createDocumentFragment: () => new El('fragment'),
        getElementById(id) {
            let found = null;
            const walk = (node) => {
                if (found) return;
                for (const c of node.children) {
                    if (found) return;
                    if (c.id === id) { found = c; return; }
                    walk(c);
                }
            };
            walk(doc.documentElement);
            return found;
        },
        querySelectorAll(selector) {
            const out = [];
            const walk = (node) => {
                for (const c of node.children) {
                    if (c.tagName && matches(c, selector)) out.push(c);
                    walk(c);
                }
            };
            walk(doc.documentElement);
            return out;
        },
        querySelector(selector) { return doc.querySelectorAll(selector)[0] || null; },
        contains(node) { return !!(node && doc.documentElement.contains(node)); },
        addEventListener() {},
        removeEventListener() {}
    };
    doc.documentElement.appendChild(doc.body);
    return doc;
}
function makeCtx2D() {
    return {
        fillStyle: '',
        rects: [],
        clearRect() { this.rects = []; },
        fillRect(x, y, w, h) { this.rects.push({ x, y, w, h, fillStyle: this.fillStyle }); }
    };
}
/** 建一个含 map-container / game-container / fog-layer 的 DOM，并把它装进沙箱 */
function installDom(sandbox) {
    const doc = createMiniDom();
    const gameContainer = doc.createElement('div');
    gameContainer.id = 'game-container'; gameContainer.className = 'game-container'; gameContainer.clientWidth = 800;
    const map = doc.createElement('div');
    map.id = 'map-container'; map.className = 'map-container';
    const fog = doc.createElement('canvas');
    fog.id = 'fog-layer'; fog.className = 'fog-layer';
    map.appendChild(fog);
    gameContainer.appendChild(map);
    doc.body.appendChild(gameContainer);
    doc._el = { gameContainer, map, fog };
    sandbox.document = doc;
    try { sandbox.window.document = doc; } catch (_) { /* ignore */ }
    if (sandbox.window) sandbox.window.getComputedStyle = sandbox.getComputedStyle;
    sandbox.getComputedStyle = (el) => ({
        backgroundColor: (el && el._bg) || 'rgba(255,0,0,0.3)',
        borderTopColor: (el && el._bc) || 'rgba(255,0,0,0.8)',
        getPropertyValue: () => ''
    });
    const domCache = globalValue(sandbox, 'domCache');
    domCache.invalidateAll();
    return doc;
}

/* ───────────────────────── 沙箱与真实类 ───────────────────────── */
const { sandbox } = boot();
const G = (name) => globalValue(sandbox, name);
const MapProjectionManager = G('MapProjectionManager');
const FogOfWarManager = G('FogOfWarManager');
const DisplayManager = G('DisplayManager');
const RollCard = (() => { try { return new (G('RollingConnectionCard'))(); } catch (_) { return null; } })();

/* ───────────────────────── 引擎辅助 ───────────────────────── */
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function visCount(s) {
    return Object.values(s.save.fogOfWar.fogGrid).reduce((n, row) => n + Object.values(row).filter(c => c.visible).length, 0);
}
async function setupMatch(opts = {}) {
    const mode = opts.mode || 'deployment';
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode });
    const g = m.game;
    if (mode === 'deployment') {
        const place = async (pid, r, c, t) => {
            const x = await m.applyIntent(pid, { type: 'prepPlace', row: r, col: c, unitType: t });
            if (!x.ok) throw new Error(`place ${t} failed: ${x.code} ${x.error || ''}`);
            return g.grid[r][c];
        };
        await place(1, 10, 6, 'shield_bearer');
        await place(1, 10, 8, 'archer');
        await place(1, 10, 9, 'knight_apprentice');
        await place(1, 11, 6, 'sword_warrior');
        await place(2, 10, 30, 'sword_warrior');
        await place(2, 10, 32, 'axe_warrior');
        await skipPrep(m, 1);
        await skipPrep(m, 2);
    }
    if (opts.fogOff !== false) g.fogOfWarManager.fogEnabled = false;
    g.playerManager.players[1].actionPoints = opts.ap != null ? opts.ap : 20;
    g.playerManager.players[2].actionPoints = 20;
    g.playerManager.players[1].gold = opts.gold != null ? opts.gold : 200;
    g.playerManager.players[2].gold = 200;
    if (opts.hand) g.cardManager.playerCards[1] = opts.hand.slice();
    return { m, g };
}

/* ───────────────────────── 测试 ───────────────────────── */
(async () => {
    console.log('\n滚动联通 / 纵观全局 / 投影攻击范围 回归（无头 DOM stub + 权威引擎）');
    console.log('='.repeat(66));

    await check('01 滚动联通：无目标生效、重复使用被拒、snapshotFor 两份快照 runtime.scrollingMap 均为 true', async () => {
        const { m, g } = await setupMatch({ hand: ['rolling_connection', 'rolling_connection'] });
        const r1 = await m.applyIntent(1, { type: 'playCard', cardId: 'rolling_connection', index: 0 });
        assert(r1.ok && g.scrollingMap === true, '首次滚动联通应生效：' + q({ ok: r1.ok, code: r1.code, err: r1.error }));
        const s1 = m.snapshotFor(1), s2 = m.snapshotFor(2);
        assert(s1.save.runtime.scrollingMap === true && s2.save.runtime.scrollingMap === true,
            '滚动状态未写入两份玩家快照 runtime：' + q({ p1: s1.save.runtime.scrollingMap, p2: s2.save.runtime.scrollingMap }));
        const r2 = await m.applyIntent(1, { type: 'playCard', cardId: 'rolling_connection', index: 0 });
        assert(!r2.ok, '重复使用滚动联通应被拒');
        assert(g.scrollingMap === true && (g.cardManager.playerCards[1] || []).length === 1, '重复使用失败不应回滚已生效的滚动状态/丢牌');
        // 续玩恢复：同一份完整检查点恢复出的新权威对局仍应为滚动地图
        const full = m.snapshot();
        const m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment', resumeState: { save: full.save, meta: full.meta } });
        assert(m2.game.scrollingMap === true, '从检查点恢复后 scrollingMap 丢失');
        assert(m2.snapshot().save.runtime.scrollingMap === true, '恢复后的快照未保留 scrollingMap');
        m2.dispose(); m.dispose();
        return '生效 → runtime.scrollingMap=true（双方快照）；重复被拒不改状态；续玩恢复仍为 true';
    });

    await check('02 滚动联通：P2 跨左右边界移动 49→0、0→49 均由权威接受；越界 raw to=50 被拒', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        const g = m.game;
        const place = async (pid, r, c, t) => {
            const x = await m.applyIntent(pid, { type: 'prepPlace', row: r, col: c, unitType: t });
            if (!x.ok) throw new Error(`place ${t} failed: ${x.code} ${x.error}`);
        };
        await place(1, 10, 6, 'spearman');
        await place(2, 10, 49, 'cavalry');
        await skipPrep(m, 1);
        await skipPrep(m, 2);
        g.fogOfWarManager.fogEnabled = false;
        await m.applyIntent(1, { type: 'endTurn' });
        g.playerManager.players[2].actionPoints = 20;
        g.cardManager.playerCards[2] = ['rolling_connection'];
        let r = await m.applyIntent(2, { type: 'playCard', cardId: 'rolling_connection', index: 0 });
        assert(r.ok && g.scrollingMap === true, 'P2 滚动联通未生效：' + q({ ok: r.ok, code: r.code, err: r.error }));
        const cav = g.grid[10][49];
        assert(cav && cav.player === 2 && cav.type === 'cavalry', '前置：P2 cavalry 应在 (10,49)');
        // 客户端会把跨边界目标换算成真实列 0（slidePiece 广播 adjustedToCol）
        r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 0 } });
        assert(r.ok, '49→0 跨边界移动应被权威接受：' + q({ code: r.code, err: r.error }));
        assert(g.grid[10][0] === cav && g.grid[10][49] === null && cav.col === 0, '49→0 后网格/坐标不对：' + q({ col: cav.col }));
        r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 0 }, to: { row: 10, col: 49 } });
        assert(r.ok, '0→49 跨边界移动应被权威接受：' + q({ code: r.code, err: r.error }));
        assert(g.grid[10][49] === cav && g.grid[10][0] === null && cav.col === 49, '0→49 后网格/坐标不对：' + q({ col: cav.col }));
        // 未换算的 raw 越界坐标应明确拒绝（客户端不能把 50/-1 直接发上来）
        r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 50 } });
        assert(!r.ok, 'raw to.col=50 应被拒');
        m.dispose();
        return 'P2 滚动生效后 49→0、0→49 权威接受且单位对象/坐标一致；raw 50 被拒';
    });

    await check('03 投影 0 锚点：createPrimaryProjection 后 domCache(game-grid/pieces-layer) 指向投影0，新主网格不被自己隐藏', async () => {
        const doc = installDom(sandbox);
        const domCache = G('domCache');
        const map = doc.getElementById('map-container');
        const oldGrid = doc.createElement('div');
        oldGrid.id = 'game-grid'; oldGrid.className = 'grid';
        const oldPieces = doc.createElement('div');
        oldPieces.id = 'pieces-layer'; oldPieces.className = 'pieces-layer';
        map.insertBefore(oldGrid, map.firstChild);
        map.insertBefore(oldPieces, map.children[1] || null);
        const oldPiece = doc.createElement('div');
        oldPiece.className = 'piece'; oldPiece.dataset.pieceId = 'u_keep';
        oldPieces.appendChild(oldPiece);

        const game = {
            gridSizeX: 4, gridSizeY: 2,
            cellData: [[{ terrainType: 'plains', height: 0 }, { terrainType: 'plains', height: 0 }, { terrainType: 'plains', height: 0 }, { terrainType: 'plains', height: 0 }],
                       [{ terrainType: 'plains', height: 0 }, { terrainType: 'plains', height: 0 }, { terrainType: 'plains', height: 0 }, { terrainType: 'plains', height: 0 }]],
            gridManager: {
                CELL_TYPES: [],
                _buildColorCache: () => ({}),
                _createCellElement(row, col) {
                    const el = doc.createElement('div'); el.className = 'cell'; el.dataset.row = row; el.dataset.col = col; return el;
                }
            }
        };
        const pm = new MapProjectionManager(game);
        game.projectionManager = pm;
        pm.createPrimaryProjection();
        const p0 = pm.getProjection(0);
        assert(p0, '未创建投影 0');
        assert(pm.projections.size === 1, '只应创建投影 0，实际 ' + pm.projections.size);
        assert(domCache.get('pieces-layer') === p0.piecesEl, 'domCache pieces-layer 未重定向到投影0');
        assert(domCache.get('game-grid') === p0.gridEl, 'domCache game-grid 仍指向旧锚点（应重定向到投影0 gridEl）');
        assert(p0.gridEl.style.display !== 'none', '新建的投影0网格被错误隐藏：' + q(p0.gridEl.style.display));
        assert(p0.gridEl.id === 'game-grid', '投影0 gridEl 应保留 id=game-grid，实际 ' + q(p0.gridEl.id));
        assert(oldGrid.id === '' && oldGrid.style.display === 'none', '旧网格锚点应被移除 ID 并隐藏');
        assert(oldPieces.id === '' && oldPieces.style.display === 'none', '旧棋子锚点应被移除 ID 并隐藏');
        assert(p0.piecesEl.children.some(c => c === oldPiece || c.dataset.pieceId === 'u_keep'), '旧锚点里的棋子未搬到投影0');
        assert(p0.gridEl.children.length === 8, '投影0 应克隆 4×2=8 个格子，实际 ' + p0.gridEl.children.length);
        assert(oldPieces.children.length === 0, '旧锚点应已清空棋子');
        return 'domCache pieces-layer/game-grid → 投影0；旧锚点隐藏；新 grid 保留 id 且 display≠none；8 格+旧棋子迁移';
    });

    await check('04 相机拖远（minCopy>0）：投影 0 与 #pieces-layer 不被销毁；拖回后锚点仍有效', async () => {
        const doc = installDom(sandbox);
        const domCache = G('domCache');
        const map = doc.getElementById('map-container');
        const gameContainer = doc.getElementById('game-container');
        const oldGrid = doc.createElement('div'); oldGrid.id = 'game-grid'; oldGrid.className = 'grid';
        map.insertBefore(oldGrid, map.firstChild);
        const oldPieces = doc.createElement('div'); oldPieces.id = 'pieces-layer'; oldPieces.className = 'pieces-layer';
        map.insertBefore(oldPieces, map.children[1] || null);
        const W = 10, H = 2;
        const game = {
            gridSizeX: W, gridSizeY: H, scrollingMap: true,
            cellData: Array.from({ length: H }, () => Array.from({ length: W }, () => ({ terrainType: 'plains', height: 0 }))),
            gridManager: {
                CELL_TYPES: [],
                _buildColorCache: () => ({}),
                _createCellElement(row, col) {
                    const el = doc.createElement('div'); el.className = 'cell'; el.dataset.row = row; el.dataset.col = col; return el;
                }
            },
            mapWindowManager: { mapTransform: { x: 0, y: 0, scale: 1 } }
        };
        const pm = new MapProjectionManager(game);
        game.projectionManager = pm;
        pm.createPrimaryProjection();
        const p0 = pm.getProjection(0);
        // 拖到很远右侧：visibleLeft=5000，gridW=320 → minCopy=13；旧逻辑会销毁 0
        game.mapWindowManager.mapTransform.x = -5000;
        pm._syncProjections();
        assert(pm.getProjection(0) === p0, '相机拖远后投影 0 被销毁/替换');
        assert(domCache.get('pieces-layer') === p0.piecesEl, '拖远后 domCache pieces-layer 丢失');
        assert(doc.getElementById('pieces-layer') === p0.piecesEl, '拖远后文档里找不到 #pieces-layer');
        assert(pm._lastMin > 0, '前置：本次范围应满足 minCopy>0，实际 ' + pm._lastMin);
        assert(pm.projections.size >= 2, '拖远后应创建远处副本，实际 ' + pm.projections.size);
        // 拖回原点：0 仍在，副本按范围重建，锚点不丢
        game.mapWindowManager.mapTransform.x = -300;
        pm._syncProjections();
        assert(pm.getProjection(0) === p0, '拖回后投影 0 不再是原主投影');
        assert(domCache.get('pieces-layer') === p0.piecesEl, '拖回后 pieces-layer 锚点丢失');
        assert(doc.getElementById('pieces-layer') === p0.piecesEl, '拖回后文档里 #pieces-layer 不是投影0');
        return '拖远 minCopy=' + (pm._lastMin != null ? 'ok' : '?') + ' 后投影0/' + '#pieces-layer 保留，新副本正常创建';
    });

    /* ── 构建“投影 + 攻击指示器”测试台（真实 MapProjectionManager 方法） ── */
    function makeProjectionRig(rows, cols) {
        const doc = installDom(sandbox);
        const domCache = G('domCache');
        const map = doc.getElementById('map-container');
        const game = { gridSizeX: cols, gridSizeY: rows, scrollingMap: true };
        const pm = new MapProjectionManager(game);
        game.projectionManager = pm;
        pm.projections = new Map();
        const copies = [0, 1, -1, 2, -2];
        for (const copy of copies) {
            const root = doc.createElement('div');
            root.className = 'map-projection' + (copy === 0 ? ' primary-projection' : '');
            root.dataset.copy = String(copy);
            const gridEl = doc.createElement('div');
            gridEl.className = 'grid projection-grid';
            const piecesEl = doc.createElement('div');
            piecesEl.className = 'pieces-layer';
            piecesEl.dataset.copy = String(copy);
            for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
                const cell = doc.createElement('div');
                cell.className = 'cell'; cell.dataset.row = r; cell.dataset.col = c;
                gridEl.appendChild(cell);
            }
            root.appendChild(gridEl); root.appendChild(piecesEl);
            map.appendChild(root);
            pm.projections.set(copy, { root, gridEl, piecesEl });
        }
        if (copies.includes(0)) domCache.set('pieces-layer', pm.getProjection(0).piecesEl);
        return { doc, domCache, map, game, pm };
    }
    function indicatorsIn(proj) {
        return proj.gridEl.querySelectorAll('.attack-indicator,.attack-box,.archer-attack-indicator,.spear-attack,.sword-attack,.cavalry-attack-indicator,.crossbowman-attack-indicator,.mage-attack-indicator,.healer-attack-indicator,.knight-attack-indicator,.elephant-ranged-attack-indicator,.elephant-melee-attack-indicator,.strongman-attack-indicator,.thrower-attack-indicator');
    }
    function allIndicatorCount(pm) {
        let n = 0;
        for (const [, p] of pm.projections) n += indicatorsIn(p).length;
        return n;
    }
    function armorOriginal(rig, row, col) {
        const el = rig.doc.createElement('div');
        el.className = 'attack-box armor-destroyer-attack can-attack player1';
        el.dataset.row = row; el.dataset.col = col;
        rig.map.appendChild(el);
        return el;
    }
    function archerOriginal(rig, row, col) {
        const cell = rig.pm.getProjection(0).gridEl.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
        const el = rig.doc.createElement('div');
        el.className = 'attack-indicator archer-attack-indicator';
        el.dataset.row = row; el.dataset.col = col;
        cell.appendChild(el);
        return el;
    }

    await check('05 syncAttackIndicators 幂等：重复 5 次同步数量恒定（修复前 10→50→250→1250→6250 指数膨胀）', async () => {
        const rig = makeProjectionRig(4, 5);
        const { pm } = rig;
        archerOriginal(rig, 1, 1);   // 普通 cell 指示器（源留在主投影 cell 内）
        armorOriginal(rig, 2, 2);    // 绝对层 attack-box 红框（源在 map-container）
        pm.syncAttackIndicators();
        const first = allIndicatorCount(pm);
        const perProj = [];
        for (const [, p] of pm.projections) perProj.push(indicatorsIn(p).length);
        assert(first === 10, '首轮同步应为 5 投影 × 2 个指示器 = 10，实际 ' + first + ' / ' + q(perProj));
        assert(perProj.every(n => n === 2), '每个投影应恰有 2 个指示器：' + q(perProj));
        const counts = [first];
        for (let i = 0; i < 5; i++) {
            pm.syncAttackIndicators();
            const n = allIndicatorCount(pm);
            counts.push(n);
            assert(n === first, `第 ${i + 2} 次同步后数量应为 ${first}（幂等），实际 ${n}：${q(counts)}`);
        }
        // 主投影里也不应出现地图层原始红框残留
        assert(pm.getProjection(0).gridEl.querySelectorAll('.attack-box').length === 0, '主投影 cell 内不应残留 attack-box 原始红框');
        assert(pm.getProjection(0).gridEl.querySelectorAll('.attack-indicator').length === 2, '主投影应有 2 个标准 attack-indicator');
        return `5 个投影首轮 ${first} 个；连续同步 6 次计数 ${q(counts)}（无增长）`;
    });

    await check('06 移动后攻击范围更新：源移到新格 → 所有投影旧格清空、新格各 1 个；旧位置不残留', async () => {
        const rig = makeProjectionRig(4, 5);
        const { pm, doc } = rig;
        const oldArcher = archerOriginal(rig, 1, 1);
        const oldArmor = armorOriginal(rig, 2, 2);
        pm.syncAttackIndicators();
        assert(allIndicatorCount(pm) === 10, '前置：10 个指示器');
        // 模拟移动后管理器重新在新位置画源（旧源被 manager.clearOwnIndicators 移除）
        oldArcher.remove();
        oldArmor.remove();
        archerOriginal(rig, 1, 3);
        armorOriginal(rig, 3, 4);
        pm.syncAttackIndicators();
        assert(allIndicatorCount(pm) === 10, '移动后同步总数应仍为 10，实际 ' + allIndicatorCount(pm));
        for (const [copy, p] of pm.projections) {
            const oldCells = p.gridEl.querySelectorAll('.cell[data-row="1"][data-col="1"] .attack-indicator, .cell[data-row="2"][data-col="2"] .attack-indicator');
            assert(oldCells.length === 0, `投影 ${copy} 旧位置仍残留 ${oldCells.length} 个攻击指示器`);
            const a = p.gridEl.querySelector('.cell[data-row="1"][data-col="3"]').querySelectorAll('.attack-indicator').length;
            const b = p.gridEl.querySelector('.cell[data-row="3"][data-col="4"]').querySelectorAll('.attack-indicator').length;
            assert(a === 1 && b === 1, `投影 ${copy} 新位置指示器数量不对：archer=${a}, armor=${b}`);
        }
        // 移动后旧位置没有攻击范围，再连续同步两次仍不能“复活”
        pm.syncAttackIndicators(); pm.syncAttackIndicators();
        for (const [, p] of pm.projections) {
            assert(p.gridEl.querySelectorAll('.cell[data-row="1"][data-col="1"] .attack-indicator, .cell[data-row="2"][data-col="2"] .attack-indicator').length === 0, '重复同步后旧位置指示器复活');
        }
        assert(allIndicatorCount(pm) === 10, '重复同步后数量不应增加：' + allIndicatorCount(pm));
        return '旧 (1,1)/(2,2) 全投影清空；新 (1,3)/(3,4) 每投影各 1 个；再同步 2 次仍 10 个';
    });

    await check('07 兼容清理：历史残留（未标记副本）与 removeProjectionIndicators 全部清空', async () => {
        const rig = makeProjectionRig(4, 5);
        const { pm, doc } = rig;
        // 模拟修复前遗留：投影 1 的旧格里有多个未标记副本
        const staleCell = pm.getProjection(1).gridEl.querySelector('.cell[data-row="0"][data-col="0"]');
        for (let i = 0; i < 3; i++) {
            const stale = doc.createElement('div'); stale.className = 'attack-indicator';
            stale.dataset.row = 0; stale.dataset.col = 0; staleCell.appendChild(stale);
        }
        archerOriginal(rig, 1, 1);
        pm.syncAttackIndicators();
        // 只有新范围每投影 1 个；旧格 3 个历史副本已被清掉
        for (const [copy, p] of pm.projections) {
            assert(indicatorsIn(p).length === 1, `投影 ${copy} 应只剩 1 个指示器，实际 ${indicatorsIn(p).length}`);
            assert(p.gridEl.querySelectorAll('.cell[data-row="0"][data-col="0"] .attack-indicator').length === 0, `投影 ${copy} 历史残留未清`);
        }
        pm.removeProjectionIndicators();
        assert(allIndicatorCount(pm) === 0, 'removeProjectionIndicators 后仍有残留：' + allIndicatorCount(pm));
        // 绝对层原始红框不归 removeProjectionIndicators 管（由 manager clearOwnIndicators 清）；这里验证 sync 空源也会清副本
        armorOriginal(rig, 2, 2);
        pm.syncAttackIndicators();
        assert(allIndicatorCount(pm) === 5, '红框应同步到 5 个投影：' + allIndicatorCount(pm));
        pm.syncAttackIndicators(); // 源仍存在（模拟 manager 未清源）→ 仍应 5 个，不能翻倍
        assert(allIndicatorCount(pm) === 5, '重复同步红框不应翻倍：' + allIndicatorCount(pm));
        // 民夫（thrower）指示器：本身已是标准 attack-indicator，保留 thrower-attack-indicator 类
        // （clearThrowerAttackRange 靠该 class 做全局清理）；重复同步不翻倍，清理后 sync 不残留
        pm.removeProjectionIndicators();
        const tCell = pm.getProjection(0).gridEl.querySelector('.cell[data-row="1"][data-col="2"]');
        const throwerEl = doc.createElement('div');
        throwerEl.className = 'attack-indicator thrower-attack-indicator';
        throwerEl.dataset.row = 1; throwerEl.dataset.col = 2; tCell.appendChild(throwerEl);
        pm.syncAttackIndicators();
        assert(doc.querySelectorAll('.thrower-attack-indicator').length === 5, 'thrower 应同步到 5 投影且保留 class，实际 ' + doc.querySelectorAll('.thrower-attack-indicator').length);
        assert(throwerEl.className === 'attack-indicator thrower-attack-indicator', '主投影 thrower 源 class 被改名：' + throwerEl.className);
        pm.syncAttackIndicators();
        assert(doc.querySelectorAll('.thrower-attack-indicator').length === 5, 'thrower 重复同步不应翻倍');
        // 模拟 clearThrowerAttackRange：全局按 class 移除，再 sync 应无残留
        doc.querySelectorAll('.thrower-attack-indicator').forEach(e => e.remove());
        pm.syncAttackIndicators();
        assert(allIndicatorCount(pm) === 0, 'thrower 清理后仍残留：' + allIndicatorCount(pm));
        return '历史未标记副本被清；removeProjectionIndicators 归零；红框重复同步 5 个；thrower class 保留且 5→5→0';
    });

    await check('08 纵观全局（hd9e）：权威快照给全亮网格+全部敌人；客户端 applySaveData→updateFog 仍保持全亮（旧实现重算成常规视野）', async () => {
        const { m, g } = await setupMatch({ hand: ['global_view'], fogOff: false });
        const before = m.snapshotFor(1);
        assert(visCount(before) < 1500, '前置：开局应有迷雾，实际 ' + visCount(before));
        const r = await m.applyIntent(1, { type: 'playCard', cardId: 'global_view', index: 0 });
        assert(r.ok, 'global_view 应成功：' + q({ code: r.code, err: r.error }));
        const s1 = m.snapshotFor(1), s2 = m.snapshotFor(2);
        assert(visCount(s1) === 1500, 'P1 权威快照应全图可见，实际 ' + visCount(s1));
        assert(s1.save.pieces.filter(p => p.player === 2).length === 2, 'P1 快照应含全部 2 个敌方单位');
        assert((s1.save.runtime.globalViewPlayers || []).includes(1), 'P1 快照 runtime.globalViewPlayers 应含 1：' + q(s1.save.runtime.globalViewPlayers));
        // 不泄密给对手
        assert(visCount(s2) < 1500, 'P2 不应获得全图视野：' + visCount(s2));
        assert(s2.save.pieces.filter(p => p.player === 1).length === 0, 'P2 快照不应含雾内 P1 单位');
        assert((s2.save.cards[1] || []).length === 0, 'P2 快照泄露 P1 手牌');
        assert((s2.save.runtime.globalViewPlayers || []).indexOf(2) === -1, 'P2 不应被登记为全图可见');

        // ── 客户端复现：按 applyAuthoritySnapshot 的顺序：applySaveData → runtime 恢复 globalViewPlayers → updateFog ──
        const doc = installDom(sandbox);
        const domCache = G('domCache');
        const map = doc.getElementById('map-container');
        const game = {
            gridSizeX: 50, gridSizeY: 30, isOnlineMode: true, onlinePlayerId: 1,
            isPreparationPhase: false, aiAccelerated: false, scrollingMap: true,
            globalViewPlayers: new Set(),
            playerManager: { currentPlayerId: 1 },
            turnManager: { isDaytime: true, _isAITurn: () => false },
            structureManager: { getBase: () => null, getTrainingCampsByPlayer: () => [], getCampfiresByPlayer: () => [] },
            getAlivePieces: (pid) => (s1.save.pieces || []).filter(p => p.player === pid && !p.isDead)
        };
        // 主投影 + 1 个副本的棋子层（验证滚动副本一视同仁）
        const p0layer = doc.createElement('div'); p0layer.className = 'pieces-layer'; p0layer.id = 'pieces-layer'; p0layer.dataset.copy = '0';
        const p1layer = doc.createElement('div'); p1layer.className = 'pieces-layer projection-pieces'; p1layer.dataset.copy = '1';
        map.appendChild(p0layer); map.appendChild(p1layer);
        const enemy = s1.save.pieces.find(p => p.player === 2);
        const ally = s1.save.pieces.find(p => p.player === 1);
        const mkPieceEl = (layer, id) => {
            const el = doc.createElement('div'); el.className = 'piece'; el.dataset.pieceId = id; layer.appendChild(el); return el;
        };
        const enemyEl0 = mkPieceEl(p0layer, enemy.id), enemyEl1 = mkPieceEl(p1layer, enemy.id + '_p1');
        mkPieceEl(p0layer, ally.id);
        domCache.set('pieces-layer', p0layer);
        game.projectionManager = {
            projections: new Map([[0, { piecesEl: p0layer }], [1, { piecesEl: p1layer }]]),
            forEachProjection(fn) { fn(null, 0); fn(null, 1); },
            getProjection(i) { return this.projections.get(i); }
        };
        game.unitRegistry = { getAll: () => (s1.save.pieces || []).filter(p => !p.isDead) };
        const dm = Object.create(DisplayManager.prototype);
        dm.game = game;
        game.displayManager = dm;
        const fog = new FogOfWarManager(game);
        game.fogOfWarManager = fog;
        fog.initializeFog(); // 先按常规视野（旧局/初始）建层
        assert(fog.isCellVisible(10, 30) === false, '前置：常规视野下 P2 单位 (10,30) 应不可见');
        assert(fog.computeFogGridFor(1)[10 * 50 + 30] !== 1, '前置：computeFogGridFor(1) 不应包含 (10,30)（旧 updateFog 会据此重算）');
        // applyRuntimeState：globalViewPlayers 来自快照 runtime
        game.globalViewPlayers = new Set(s1.save.runtime.globalViewPlayers);
        fog.applySaveData(s1.save.fogOfWar);
        assert(fog.isCellVisible(10, 30) === true, 'applySaveData 后应全亮（前置）');
        // applyAuthoritySnapshot 在 applySaveData 之后还会调用 updateFog() —— 旧实现这里把它覆盖回常规视野
        fog.updateFog();
        const allVisible = fog.fogGrid.every(v => v === 1);
        assert(allVisible, 'updateFog 后 globalView 被覆盖：可见 ' + fog.fogGrid.filter(v => v === 1).length + '/1500');
        assert(fog.isCellVisible(10, 30) === true, 'updateFog 后 P2 单位格 (10,30) 应仍可见');
        assert(fog.isCellExplored(10, 30) === true, '全图地形应已探索');
        assert(dm.isPieceFogVisible(enemy) === true, 'isPieceFogVisible 应返回 true');
        assert(!enemyEl0.classList.contains('fog-hidden'), '主投影敌方单位被 applyFogVisibility 隐藏');
        assert(!enemyEl1.classList.contains('fog-hidden'), '滚动副本敌方单位被 applyFogVisibility 隐藏');
        m.dispose();
        return '权威 P1 1500/1500 格+2 敌；客户端 updateFog 后仍全亮，主投影/副本敌人均未 fog-hidden；P2 仍被遮且无 P1 手牌';
    });

    await check('09 纵观全局结束恢复：endTurn 清 globalViewPlayers → 权威快照恢复常规视野；客户端 updateFog 后远端敌人重新隐藏、地形探索保留', async () => {
        const { m, g } = await setupMatch({ hand: ['global_view'], fogOff: false });
        await m.applyIntent(1, { type: 'playCard', cardId: 'global_view', index: 0 });
        const s1 = m.snapshotFor(1);
        assert(visCount(s1) === 1500 && (s1.save.runtime.globalViewPlayers || []).includes(1), '前置：P1 应处于纵观全局');
        const endRes = await m.applyIntent(1, { type: 'endTurn' });
        assert(endRes.ok, 'endTurn 应成功');
        assert((g.globalViewPlayers ? g.globalViewPlayers.size : 0) === 0, '回合结束 globalViewPlayers 未清空：' + q(g.globalViewPlayers && Array.from(g.globalViewPlayers)));
        const s2 = m.snapshotFor(1);
        assert(visCount(s2) < 1500, '回合结束后 P1 迷雾应恢复，实际 ' + visCount(s2));
        assert((s2.save.runtime.globalViewPlayers || []).length === 0, '结束快照仍带 globalViewPlayers：' + q(s2.save.runtime.globalViewPlayers));
        assert(m.isCellVisibleTo(1, 10, 30) === false, '回合结束后 P1 不应再全图可见');
        assert(!(s2.save.pieces || []).some(p => p.player === 2 && p.row === 10 && p.col === 30), '回合结束后雾内 P2 单位不应下发');

        // 客户端：从全亮状态 → 应用结束快照（runtime globalViewPlayers=[]）→ updateFog
        const doc = installDom(sandbox);
        const map = doc.getElementById('map-container');
        const game = {
            gridSizeX: 50, gridSizeY: 30, isOnlineMode: true, onlinePlayerId: 1,
            isPreparationPhase: false, aiAccelerated: false, scrollingMap: false,
            globalViewPlayers: new Set(s1.save.runtime.globalViewPlayers),
            playerManager: { currentPlayerId: 1 },
            turnManager: { isDaytime: true, _isAITurn: () => false },
            structureManager: { getBase: () => null, getTrainingCampsByPlayer: () => [], getCampfiresByPlayer: () => [] },
            // 结束回合后当前是 P2 的回合；客户端视角仍应按 onlinePlayerId=1 计算
            getAlivePieces: (pid) => (s2.save.pieces || []).filter(p => p.player === pid && !p.isDead)
        };
        const layer = doc.createElement('div'); layer.className = 'pieces-layer'; layer.id = 'pieces-layer';
        map.appendChild(layer);
        const enemy = s1.save.pieces.find(p => p.player === 2 && p.row === 10 && p.col === 30);
        const el = doc.createElement('div'); el.className = 'piece'; el.dataset.pieceId = enemy.id; layer.appendChild(el);
        G('domCache').set('pieces-layer', layer);
        game.unitRegistry = { getAll: () => (s2.save.pieces || []).filter(p => !p.isDead).concat([enemy]) };
        const dm = Object.create(DisplayManager.prototype); dm.game = game; game.displayManager = dm;
        const fog = new FogOfWarManager(game); game.fogOfWarManager = fog;
        fog.initializeFog();
        // 先模拟全亮 + 敌方可见（globalView 存续时）
        fog.applySaveData(s1.save.fogOfWar);
        fog.updateFog();
        assert(fog.isCellVisible(10, 30) === true, '前置：结束前 (10,30) 应可见');
        dm.applyFogVisibility();
        assert(!el.classList.contains('fog-hidden'), '前置：结束前敌方单位应可见');
        // 回合结束：快照/运行态清空 globalViewPlayers，再 updateFog
        game.globalViewPlayers = new Set(s2.save.runtime.globalViewPlayers);
        fog.applySaveData(s2.save.fogOfWar);
        fog.updateFog();
        assert(fog.isCellVisible(10, 30) === false, '回合结束 updateFog 后 (10,30) 应恢复不可见');
        assert(fog.isCellExplored(10, 30) === true, '已探索地形记忆应保留（结束只恢复单位/当前视野，不抹掉已探索）');
        dm.applyFogVisibility();
        assert(el.classList.contains('fog-hidden'), '回合结束后敌方单位应重新被 fog-hidden');
        m.dispose();
        return `结束时 globalViewPlayers 清空、可见 ${visCount(s2)}/1500；客户端 (10,30) visible=false / explored=true；敌人重新 fog-hidden`;
    });

    await check('10 本地模式（非权威）回归：RollingConnectionCard.apply 置 scrollingMap 且不破坏本地全局视野关闭/开启链路', async () => {
        // 非权威本地：GlobalViewCard 走 disableFog → 雾关闭时 updateFog 清画布并 showAll；turn:end enableFog+updateFog 恢复
        // 这里只验证 rolling 卡本地 apply 的开关与投影创建调用（无 DOM 全量投影，仅不抛错）
        let created = 0, updated = 0;
        const localGame = {
            scrollingMap: false, isServerMode: false, isOnlineMode: false,
            updateGameInfo() {},
            projectionManager: {
                projections: new Map(),
                createPrimaryProjection() { created++; this.projections.set(0, {}); },
                updateProjections() { updated++; }
            }
        };
        const prevAlert = sandbox.alert;
        sandbox.alert = () => {};
        let ok;
        try { ok = RollCard ? RollCard.apply(localGame, null) : false; } finally { sandbox.alert = prevAlert; }
        assert(RollCard, 'RollingConnectionCard 未加载');
        assert(ok === true && localGame.scrollingMap === true, '本地 apply 应开启 scrollingMap');
        assert(created === 1 && updated === 1, `本地中途开启应创建主投影并刷新：created=${created}, updated=${updated}`);
        const ok2 = RollCard.apply(localGame, null);
        assert(ok2 === false && localGame.scrollingMap === true, '已开启时再次 apply 应返回 false');
        return '本地 apply：scrollingMap=true；createPrimaryProjection×1 + updateProjections×1；重复返回 false';
    });

    /* ── 汇总 ── */
    const passed = results.filter(r => r.ok).length, failed = results.length - passed;
    console.log('\n' + '─'.repeat(66));
    console.log('滚动联通 / 纵观全局 / 投影攻击范围回归结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})();
