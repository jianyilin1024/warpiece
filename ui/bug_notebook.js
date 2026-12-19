/**
 * bug_notebook.js — 页面内 BUG 速记（随时唤起，记录后存到服务端 /api/bugs）
 *
 * 用法：在页面里加一行 <script src="ui/bug_notebook.js"></script>（路径按页面层级调整）。
 * 唤起：右下角「🐞」按钮，或快捷键 Ctrl+Shift+B。
 *
 * 行为：
 *  - 记录时 POST {text, page, userAgent, snapshot?} → data/bugs/<id>.json
 *  - **可附带当前对局快照**（v2 新增）：对局页会自动尝试从游戏对象取
 *      · 客户端存档（saveManager.createSaveData）
 *      · 对局信息（模式/地图/当前玩家/回合/阶段/联机房间/是否权威模式）
 *      · 服务端权威快照（联机时 game.lastAuthoritySnapshot，用来和本地预测对比）
 *      · 客户端最近的 JS 报错（error / unhandledrejection 环形缓冲）
 *    勾选框默认勾上；本页没有游戏对象时自动禁用并提示。
 *  - 面板列出最近 30 条，可标记「已修复 / 重新打开 / 删除」；含快照的记录可「下载快照」
 *  - 服务端不可用（直接 file:// 打开、离线）时先存 localStorage，下次打开自动补传
 *
 * 注意：无头测试（tests/headless_smoke.js）会用极简 DOM 桩加载全站脚本，
 * 这里刻意不依赖 querySelector/innerHTML 解析，只用 createElement + 引用，
 * 外层再包一层 try/catch，保证任何页面/桩环境都不会因为它报错。
 */
(function () {
    'use strict';
    try {
        if (typeof document === 'undefined' || !document.createElement) return;
        if (window.__bugNotebookInstalled) return;
        window.__bugNotebookInstalled = true;

        const QUEUE_KEY = 'warpiece.bugQueue.v1';
        const API = '/api/bugs';
        const MAX_ERRORS = 20;

        /* ───────── 客户端报错环形缓冲（附进快照，排查时比“我什么都没动”有用） ───────── */
        const recentErrors = [];
        function pushError(entry) {
            try {
                recentErrors.push(entry);
                if (recentErrors.length > MAX_ERRORS) recentErrors.shift();
            } catch (_) { /* ignore */ }
        }
        try {
            window.addEventListener('error', (e) => {
                pushError({
                    type: 'error',
                    at: new Date().toISOString(),
                    message: String((e && e.message) || ''),
                    source: String((e && e.filename) || ''),
                    line: e && e.lineno, col: e && e.colno
                });
            });
            window.addEventListener('unhandledrejection', (e) => {
                const r = e && e.reason;
                pushError({
                    type: 'unhandledrejection',
                    at: new Date().toISOString(),
                    message: String((r && (r.message || r)) || '')
                });
            });
        } catch (_) { /* 极简桩环境忽略 */ }

        function el(tag, props) {
            const node = document.createElement(tag);
            if (props) {
                for (const key of Object.keys(props)) {
                    if (key === 'style') Object.assign(node.style, props.style);
                    else if (key === 'text') node.textContent = props.text;
                    else if (key === 'className') node.className = props.className;
                    else node[key] = props[key];
                }
            }
            for (let i = 2; i < arguments.length; i++) {
                const child = arguments[i];
                if (child) node.appendChild(child);
            }
            return node;
        }

        const css = `
    #bn-fab {
        position: fixed; right: 18px; bottom: 18px; z-index: 9998;
        width: 46px; height: 46px; border-radius: 50%;
        background: #b3342e; color: #fff; border: none; cursor: pointer;
        font-size: 21px; line-height: 46px; text-align: center;
        box-shadow: 0 6px 18px rgba(0,0,0,.35);
    }
    #bn-fab:hover { background: #d24a42; }
    #bn-panel {
        position: fixed; right: 18px; bottom: 74px; z-index: 9999;
        width: min(440px, calc(100vw - 36px)); max-height: min(72vh, 680px);
        display: flex; flex-direction: column; gap: 10px;
        background: #141d2c; color: #dbe4f0; border: 1px solid #2b3a52;
        border-radius: 10px; padding: 12px;
        box-shadow: 0 18px 50px rgba(0,0,0,.45);
        font: 13px/1.5 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
    }
    #bn-panel[hidden] { display: none; }
    #bn-panel .bn-head { display: flex; align-items: center; gap: 8px; }
    #bn-panel .bn-head b { font-size: 14px; }
    #bn-panel .bn-head .bn-spacer { flex: 1; }
    #bn-panel .bn-board-link { color: #9fc6ff; font-size: 12px; text-decoration: none; padding: 3px 6px; }
    #bn-panel .bn-board-link:hover { text-decoration: underline; }
    #bn-panel .bn-close {
        background: #1b2536; color: #dbe4f0; border: 1px solid #2b3a52;
        border-radius: 6px; cursor: pointer; padding: 3px 9px;
    }
    #bn-text {
        width: 100%; min-height: 84px; resize: vertical;
        background: #0b1220; color: #dbe4f0; border: 1px solid #2b3a52;
        border-radius: 8px; padding: 8px; font: inherit;
    }
    #bn-panel .bn-snap-row {
        display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap;
        background: #101a29; border: 1px solid #2b3a52; border-radius: 8px;
        padding: 7px 9px;
    }
    #bn-panel .bn-snap-row label { display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
    #bn-panel .bn-snap-row input[type="checkbox"] { width: auto; }
    #bn-panel .bn-snap-info { color: #8a9ab0; font-size: 12px; }
    #bn-panel .bn-snap-info.err { color: #ffb07a; }
    #bn-panel .bn-row { display: flex; gap: 8px; align-items: center; }
    #bn-panel .bn-row .bn-spacer { flex: 1; }
    #bn-submit {
        background: #2f6fd0; color: #fff; border: 1px solid #4f9dff;
        border-radius: 6px; padding: 6px 12px; cursor: pointer;
    }
    #bn-panel .bn-status { font-size: 12px; color: #8a9ab0; min-height: 16px; }
    #bn-panel .bn-status.err { color: #ff6b6b; }
    #bn-panel .bn-status.ok { color: #7ee787; }
    #bn-list { overflow: auto; display: grid; gap: 6px; border-top: 1px solid #2b3a52; padding-top: 8px; }
    #bn-list .bn-bug {
        background: #1b2536; border: 1px solid #2b3a52; border-radius: 8px;
        padding: 7px 9px; display: grid; gap: 4px;
    }
    #bn-list .bn-bug .bn-meta { font-size: 11px; color: #8a9ab0; display: flex; gap: 8px; flex-wrap: wrap; }
    #bn-list .bn-bug .bn-text { white-space: pre-wrap; word-break: break-word; }
    #bn-list .bn-bug.fixed { border-color: #2f5d3a; }
    #bn-list .bn-bug .bn-actions { display: flex; gap: 6px; flex-wrap: wrap; }
    #bn-list .bn-bug .bn-actions button {
        background: #141d2c; color: #dbe4f0; border: 1px solid #2b3a52;
        border-radius: 5px; padding: 2px 8px; cursor: pointer; font-size: 12px;
    }
    #bn-list .bn-bug .bn-badge {
        display: inline-block; padding: 0 6px; border-radius: 999px;
        background: #1d3355; border: 1px solid #4f9dff; color: #9fc6ff; font-size: 11px;
    }
    #bn-list .bn-empty { color: #8a9ab0; font-size: 12px; }
    `;

        const style = el('style');
        style.textContent = css;

        const fab = el('button', { id: 'bn-fab', title: 'BUG 速记（Ctrl+Shift+B）', text: '🐞' });

        const closeBtn = el('button', { id: 'bn-close', className: 'bn-close', text: '关闭' });
        const textArea = el('textarea', { id: 'bn-text' });
        textArea.placeholder = '描述你遇到的问题：在哪个页面、做了什么、期望什么/实际什么（Ctrl+Enter 提交）';

        const snapshotCheckbox = el('input', { id: 'bn-snapshot' });
        snapshotCheckbox.type = 'checkbox';
        snapshotCheckbox.checked = true;
        const snapshotInfo = el('span', { id: 'bn-snapshot-info', className: 'bn-snap-info', text: '正在检测当前对局…' });
        const snapshotRow = el('div', { className: 'bn-snap-row' },
            el('label', {}, snapshotCheckbox, el('span', { text: '附带当前对局快照' })),
            snapshotInfo
        );

        const statusEl = el('span', { id: 'bn-status', className: 'bn-status' });
        const submitBtn = el('button', { id: 'bn-submit', text: '记录 BUG（存服务端）' });
        const listEl = el('div', { id: 'bn-list' });
        const boardLink = el('a', { className: 'bn-board-link', href: 'bugs.html', target: '_blank', rel: 'noopener', text: '公共 BUG 板 ↗' });
        const head = el('div', { className: 'bn-head' },
            el('b', { text: 'BUG 速记' }),
            boardLink,
            el('span', { className: 'bn-spacer' }),
            closeBtn
        );
        const row = el('div', { className: 'bn-row' },
            statusEl,
            el('span', { className: 'bn-spacer' }),
            submitBtn
        );
        const panel = el('div', { id: 'bn-panel' }, head, textArea, snapshotRow, row, listEl);
        panel.hidden = true;

        function mount() {
            const host = document.body || document.documentElement;
            if (!host || !host.appendChild) return;
            (document.head || host).appendChild(style);
            host.appendChild(fab);
            host.appendChild(panel);
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', mount);
        } else {
            mount();
        }

        function setStatus(text, kind) {
            statusEl.textContent = text || '';
            statusEl.className = 'bn-status' + (kind ? ' ' + kind : '');
        }

        async function api(url, options) {
            const headers = { 'Content-Type': 'application/json' };
            try {
                const token = localStorage.getItem('warpiece.account.token');
                if (token) headers.Authorization = 'Bearer ' + token;
            } catch (_) { /* ignore */ }
            const res = await fetch(url, Object.assign({ headers }, options || {}));
            const bodyText = await res.text();
            let data = null;
            try { data = bodyText ? JSON.parse(bodyText) : null; } catch (_) { /* ignore */ }
            if (!res.ok || !data || data.ok === false) {
                throw new Error((data && data.error) || ('HTTP ' + res.status));
            }
            return data;
        }

        function readQueue() {
            try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (_) { return []; }
        }
        function writeQueue(list) {
            localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-50)));
        }

        async function flushQueue() {
            const queue = readQueue();
            if (!queue.length) return 0;
            const rest = [];
            let sent = 0;
            for (const item of queue) {
                try {
                    await api(API, { method: 'POST', body: JSON.stringify(item) });
                    sent += 1;
                } catch (_) {
                    rest.push(item);
                }
            }
            try { writeQueue(rest); } catch (_) { /* localStorage 满：保留原队列，下次再试 */ }
            return sent;
        }

        /* ───────── 当前对局快照 ───────── */

        /** 取当前页面的游戏对象（主游戏是全局 `const game`；桩/别处可能是 window.game） */
        function getGameObject() {
            try {
                // eslint-disable-next-line no-undef
                if (typeof game !== 'undefined' && game) return game;
            } catch (_) { /* TDZ / 未声明 */ }
            try {
                if (typeof window !== 'undefined' && window.game) return window.game;
            } catch (_) { /* ignore */ }
            return null;
        }

        function safeClone(value) {
            try {
                return JSON.parse(JSON.stringify(value));
            } catch (_) {
                return null;
            }
        }

        /** 当前页面路径（浏览器用 pathname；极简 DOM 桩没有 pathname 时从 href 里抠） */
        function currentPagePath() {
            try {
                if (location.pathname) return location.pathname + (location.search || '');
                const href = String(location.href || '');
                const stripped = href.replace(/^https?:\/\/[^/]+/i, '');
                return stripped || '';
            } catch (_) {
                return '';
            }
        }

        function countAlivePieces(g) {
            try {
                if (g.unitRegistry && typeof g.unitRegistry.getAll === 'function') {
                    return g.unitRegistry.getAll().filter(p => p && !p.isDead).length;
                }
                if (Array.isArray(g.pieces)) return g.pieces.filter(p => p && !p.isDead).length;
            } catch (_) { /* ignore */ }
            return null;
        }

        function readSessionInfo() {
            const out = {};
            try {
                const keys = ['game_mode', 'ai_player', 'online_player_id', 'online_room_id', 'online_map_name', 'game_start_mode'];
                for (const key of keys) {
                    const v = sessionStorage.getItem(key);
                    if (v != null) out[key] = v;
                }
            } catch (_) { /* ignore */ }
            return out;
        }

        /** 采集地图外的界面状态：面板、按钮、输入框、选中单位、滑轨、提示文字 */
        function captureDomUi(g) {
            const out = { panels: [], visibleButtons: [], inputs: [], turn: null, message: null, bodyText: '' };
            try {
                const wanted = [
                    ['preparation-phase-ui', '准备阶段'],
                    ['online-prep-ready-panel', '在线布阵准备'],
                    ['unit-info-container', '单位信息'],
                    ['building-panel', '建筑与招募'],
                    ['building-panel-content', '建筑与招募内容'],
                    ['cards-section', '卡牌区'],
                    ['card-use-hint', '卡牌使用提示'],
                    ['message', '提示消息']
                ];
                for (const [id, label] of wanted) {
                    const el = document.getElementById(id);
                    if (!el) continue;
                    const style = el.style || {};
                    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
                    const visible = style.display !== 'none' && (!rect || rect.width > 0 || rect.height > 0);
                    out.panels.push({
                        id, label, visible,
                        display: style.display || '',
                        text: String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500),
                        rect: rect ? { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) } : null
                    });
                }
                if (typeof document.querySelectorAll === 'function') {
                    const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
                    for (const btn of buttons.slice(0, 80)) {
                        const style = btn.style || {};
                        const rect = typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : null;
                        if (style.display === 'none' || (rect && rect.width === 0 && rect.height === 0)) continue;
                        out.visibleButtons.push({
                            id: btn.id || '',
                            text: String(btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
                            disabled: !!btn.disabled,
                            className: String(btn.className || '').slice(0, 120)
                        });
                    }
                    const inputs = Array.from(document.querySelectorAll('input, textarea, select'));
                    for (const input of inputs.slice(0, 40)) {
                        out.inputs.push({
                            id: input.id || '',
                            type: input.type || input.tagName,
                            value: input.type === 'password' ? '***' : String(input.value || '').slice(0, 120),
                            checked: !!input.checked,
                            disabled: !!input.disabled
                        });
                    }
                }
                const roundEl = document.getElementById('round-number');
                const slider = document.querySelector ? document.querySelector('.turn-slider') : null;
                const sliderRect = slider && typeof slider.getBoundingClientRect === 'function' ? slider.getBoundingClientRect() : null;
                out.turn = {
                    roundText: roundEl ? String(roundEl.textContent || '') : null,
                    sliderVisible: !!(slider && slider.style && slider.style.display !== 'none' &&
                        (!sliderRect || sliderRect.width > 0 || sliderRect.height > 0))
                };
                const msg = document.getElementById('message');
                out.message = msg ? String(msg.textContent || '').slice(0, 300) : null;
                const body = document.body;
                out.bodyText = body ? String(body.innerText || body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 1200) : '';
            } catch (_) { /* 快照辅助信息 */ }
            try {
                const selected = g && g.selectedPieces && g.selectedPieces.length
                    ? g.selectedPieces
                    : (g && g.selectedPiece ? [g.selectedPiece] : []);
                out.selected = selected.slice(0, 10).map(p => ({
                    id: p && p.id, type: p && p.type, row: p && p.row, col: p && p.col
                }));
            } catch (_) { out.selected = []; }
            return out;
        }

        /**
         * 采集当前对局快照。没有游戏对象（如阵型标注器页）返回 null。
         * @returns {object|null}
         */
        function collectSnapshot() {
            const g = getGameObject();
            if (!g) return null;

            const warnings = [];
            const nowIso = new Date().toISOString();
            const page = { path: currentPagePath(), title: (typeof document !== 'undefined' ? document.title : '') };

            const snapshot = {
                kind: 'warpiece-bug-snapshot',
                version: 1,
                collectedAt: nowIso,
                page,
                client: {
                    userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '',
                    online: (typeof navigator !== 'undefined') ? navigator.onLine : null,
                    viewport: (typeof window !== 'undefined')
                        ? { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio }
                        : null
                },
                game: null,
                save: null,
                authority: null,
                session: readSessionInfo(),
                ui: null,
                errors: recentErrors.slice(),
                warnings
            };
            snapshot.ui = captureDomUi(g);

            const isMainGame = !!(g.saveManager && typeof g.saveManager.createSaveData === 'function');
            try {
                const pm = g.playerManager || {};
                const tm = g.turnManager || {};
                const ob = g.onlineBattle || {};
                // 是否已经真正开局（没开局时把 phase 记成 menu，比误报 battle 有用）
                const started = !!(g.skipModeSelection || g.isPreparationPhase || (tm.roundNumber > 1));
                const gameInfo = {
                    kind: isMainGame ? 'war-piece-main' : 'other',
                    gameMode: g.gameMode || g.gameModeType || null,
                    mapName: g.mapName || (snapshot.session.online_map_name || null),
                    isOnlineMode: !!g.isOnlineMode,
                    authorityMode: !!g.authorityMode,
                    onlinePlayerId: (g.onlinePlayerId != null ? g.onlinePlayerId : null),
                    roomId: ob.roomId || snapshot.session.online_room_id || null,
                    currentPlayerId: (pm.currentPlayerId != null ? pm.currentPlayerId : null),
                    round: (tm.roundNumber != null ? tm.roundNumber : null),
                    phase: !started ? 'menu' : (g.isPreparationPhase ? 'preparation' : 'battle'),
                    aiPlayerId: (g.aiPlayerId != null ? g.aiPlayerId : null),
                    alivePieces: countAlivePieces(g),
                    authorityMeta: g.authorityMeta || null,
                    // BUG 前五次操作（移动/攻击/出牌/结束回合/布阵…），排查"我点了 X 结果 Y"
                    recentOperations: (typeof g.getRecentOperations === 'function')
                        ? g.getRecentOperations(5)
                        : (Array.isArray(g.recentOperations) ? g.recentOperations.slice(-5) : []),
                    // 联机权威模式下最近发出的意图（和上面本地操作对照看）
                    recentIntents: (ob.recentIntents ? ob.recentIntents.slice(-5) : []),
                    // 玩家尝试但失败/被服务端拒绝的操作（和成功操作分开）
                    recentFailures: (ob.recentFailures ? ob.recentFailures.slice(-5) : []),
                    recentFailedOperations: (typeof g.getRecentFailedOperations === 'function')
                        ? g.getRecentFailedOperations(5)
                        : (Array.isArray(g.failedOperations) ? g.failedOperations.slice(-5) : []),
                    // 卡牌快照摘要（完整卡牌数据在下面的 save 里：cards/cardPool/cardStates）
                    cards: (() => {
                        try {
                            const cm = g.cardManager || {};
                            const pick = (obj) => ({
                                1: Array.isArray(obj && obj[1]) ? obj[1].slice() : [],
                                2: Array.isArray(obj && obj[2]) ? obj[2].slice() : []
                            });
                            return {
                                hand: cm.playerCards ? pick(cm.playerCards) : null,
                                temporary: cm.temporaryCards ? pick(cm.temporaryCards) : null,
                                poolSize: Array.isArray(cm.cardPool) ? cm.cardPool.length : null,
                                hasDrawnCard: !!cm.hasDrawnCard
                            };
                        } catch (_) {
                            return null;
                        }
                    })()
                };
                snapshot.game = gameInfo;
            } catch (err) {
                warnings.push('game 信息读取失败：' + err.message);
                snapshot.game = { kind: 'unknown' };
            }

            if (isMainGame) {
                try {
                    const save = g.saveManager.createSaveData('bug_snapshot');
                    snapshot.save = safeClone(save);
                    if (!snapshot.save) warnings.push('存档序列化失败（可能含循环引用）');
                } catch (err) {
                    warnings.push('读取客户端存档失败：' + err.message);
                }
            } else if (Array.isArray(g.units)) {
                // RTS 版：没有 saveManager，退化成单位列表（数量上限 800）
                try {
                    snapshot.rts = {
                        time: (typeof g.time === 'number' ? g.time : null),
                        units: g.units.slice(0, 800).map(u => ({
                            id: u.id, type: u.type, player: u.player,
                            row: u.row, col: u.col, hp: u.hp, dead: !!u.dead
                        }))
                    };
                } catch (err) {
                    warnings.push('RTS 单位列表读取失败：' + err.message);
                }
            }

            try {
                const last = g.lastAuthoritySnapshot;
                if (last && last.save) {
                    snapshot.authority = {
                        at: last.at || null,
                        reason: last.reason || null,
                        meta: safeClone(last.meta),
                        save: safeClone(last.save)
                    };
                    if (!snapshot.authority.save) {
                        warnings.push('服务端权威快照序列化失败');
                        snapshot.authority = null;
                    }
                }
            } catch (err) {
                warnings.push('读取服务端权威快照失败：' + err.message);
            }

            return snapshot;
        }

        /** 快照体积（字节）；失败返回 0 */
        function snapshotBytes(snapshot) {
            try { return JSON.stringify(snapshot).length; } catch (_) { return 0; }
        }

        /** 当前是否可附带快照（用于 UI 勾选框状态） */
        function snapshotAvailability() {
            const snapshot = collectSnapshot();
            if (!snapshot) return { available: false, snapshot: null, bytes: 0 };
            return { available: true, snapshot, bytes: snapshotBytes(snapshot) };
        }

        /** 组装提交内容；includeSnapshot=false 时不带快照（离线/用户取消） */
        function buildPayload(text, includeSnapshot) {
            const path = currentPagePath();
            const payload = {
                text: String(text == null ? '' : text),
                page: path,
                userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '',
                tags: ['页面速记']
            };
            if (includeSnapshot) {
                const snapshot = collectSnapshot();
                if (snapshot) {
                    payload.snapshot = snapshot;
                    payload.tags = ['页面速记', '含快照'];
                }
            }
            return payload;
        }

        /* ───────── UI ───────── */

        let lastSnapshotInfo = null;

        function snapshotSummaryText(info) {
            if (!info || !info.available) return '';
            const kb = Math.max(1, Math.round(info.bytes / 1024));
            const game = (info.snapshot && info.snapshot.game) || {};
            const bits = [];
            if (game.phase === 'preparation') bits.push('布阵阶段');
            if (game.currentPlayerId != null) bits.push('P' + game.currentPlayerId);
            if (game.round != null) bits.push('回合 ' + game.round);
            if (game.isOnlineMode) bits.push(game.authorityMode ? '联机·权威' : '联机');
            else if (game.aiPlayerId) bits.push('人机');
            if (Array.isArray(game.recentOperations) && game.recentOperations.length) {
                bits.push('操作 ' + game.recentOperations.length + ' 步');
            }
            if (game.cards && game.cards.hand) {
                const handTotal = (game.cards.hand[1] || []).length + (game.cards.hand[2] || []).length;
                bits.push('手牌 ' + handTotal);
            }
            if (info.snapshot && info.snapshot.save) bits.push('含存档');
            if (info.snapshot && info.snapshot.authority) bits.push('含服务端快照');
            return '对局快照 ≈ ' + kb + 'KB' + (bits.length ? '（' + bits.join(' · ') + '）' : '');
        }

        function refreshSnapshotInfo() {
            let info = null;
            try {
                info = snapshotAvailability();
            } catch (err) {
                info = { available: false, snapshot: null, bytes: 0, error: err.message };
            }
            lastSnapshotInfo = info;
            if (info && info.available) {
                snapshotCheckbox.disabled = false;
                if (typeof snapshotCheckbox.checked !== 'boolean') snapshotCheckbox.checked = true;
                snapshotInfo.className = 'bn-snap-info';
                snapshotInfo.textContent = snapshotSummaryText(info);
            } else {
                snapshotCheckbox.disabled = true;
                snapshotCheckbox.checked = false;
                snapshotInfo.className = 'bn-snap-info';
                snapshotInfo.textContent = '本页没有可附带的游戏快照（只有对局页有）';
            }
            return info;
        }

        function wantSnapshot() {
            return !snapshotCheckbox.disabled && !!snapshotCheckbox.checked;
        }

        async function submit() {
            const text = (textArea.value || '').trim();
            if (!text) { setStatus('先写点内容', 'err'); return; }
            if (submitBtn.disabled) return;
            submitBtn.disabled = true;
            const includeSnapshot = wantSnapshot();
            const payload = buildPayload(text, includeSnapshot);
            try {
                const data = await api(API, { method: 'POST', body: JSON.stringify(payload) });
                textArea.value = '';
                const meta = data.bug && data.bug.snapshotMeta;
                setStatus('已记录：' + data.id + (meta ? '（含快照 ' + Math.max(1, Math.round(meta.bytes / 1024)) + 'KB）' : ''), 'ok');
                await refreshList();
            } catch (err) {
                // 离线/服务端不可用：先攒本地。带快照写入可能撑爆 localStorage 配额，失败就退化成不带快照
                const queue = readQueue();
                let droppedSnapshot = false;
                try {
                    queue.push(payload);
                    writeQueue(queue);
                } catch (_) {
                    const plain = Object.assign({}, payload);
                    delete plain.snapshot;
                    queue.push(plain);
                    try { writeQueue(queue); } catch (__) { /* ignore */ }
                    droppedSnapshot = true;
                }
                textArea.value = '';
                setStatus('服务端不可用（' + err.message + '），已暂存本地，下次打开自动补传'
                    + (droppedSnapshot ? '；本地空间不足，快照未保留' : ''), 'err');
            } finally {
                submitBtn.disabled = false;
                refreshSnapshotInfo();
            }
        }

        function downloadSnapshot(bugId) {
            api(API + '/' + encodeURIComponent(bugId)).then((data) => {
                const bug = data.bug || {};
                const snapshot = bug.snapshot;
                if (!snapshot) { setStatus('这条 BUG 没有快照', 'err'); return; }
                let text = '';
                try { text = JSON.stringify(snapshot, null, 2); } catch (err) { setStatus('快照序列化失败：' + err.message, 'err'); return; }
                const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'bug-' + bugId + '-snapshot.json';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                setStatus('快照已下载：' + a.download, 'ok');
            }).catch((err) => setStatus('下载快照失败：' + err.message, 'err'));
        }

        function bugNode(bug) {
            const wrap = el('div', { className: 'bn-bug' + (bug.status === 'fixed' ? ' fixed' : '') });

            const when = bug.createdAt ? new Date(bug.createdAt).toLocaleString() : '';
            const metaParts = [when, bug.page,
                bug.status === 'fixed' ? '已修复' : (bug.status === 'wontfix' ? '不修' : '待修'),
                bug.id].filter(Boolean);
            const meta = el('div', { className: 'bn-meta', text: metaParts.join(' · ') });

            const badges = el('div', { className: 'bn-meta' });
            if (bug.hasSnapshot && bug.snapshotMeta) {
                const kb = Math.max(1, Math.round((bug.snapshotMeta.bytes || 0) / 1024));
                badges.appendChild(el('span', { className: 'bn-badge', text: '含快照 ' + kb + 'KB' }));
                const bits = [];
                const gm = bug.snapshotMeta;
                if (gm.gameMode) bits.push(gm.gameMode);
                if (gm.phase === 'preparation') bits.push('布阵');
                if (gm.currentPlayerId != null) bits.push('P' + gm.currentPlayerId);
                if (gm.round != null) bits.push('回合 ' + gm.round);
                if (gm.authorityMode) bits.push('权威');
                if (gm.errors) bits.push(gm.errors + ' 条报错');
                if (bits.length) badges.appendChild(el('span', { text: bits.join(' · ') }));
            }

            const text = el('div', { className: 'bn-text', text: bug.text });

            const fixBtn = el('button', { text: bug.status === 'fixed' ? '重新打开' : '标记已修复' });
            fixBtn.addEventListener('click', async () => {
                try {
                    await api(API + '/' + encodeURIComponent(bug.id), {
                        method: 'PATCH',
                        body: JSON.stringify({ status: bug.status === 'fixed' ? 'open' : 'fixed' })
                    });
                    await refreshList();
                } catch (err) {
                    setStatus('更新失败：' + err.message, 'err');
                }
            });
            const unfixedBtn = el('button', { text: '该 BUG 未修复' });
            unfixedBtn.addEventListener('click', async () => {
                try {
                    await api(API + '/' + encodeURIComponent(bug.id), {
                        method: 'PATCH',
                        body: JSON.stringify({ resolution: 'unfixed' })
                    });
                    await refreshList();
                } catch (err) {
                    setStatus('更新失败：' + err.message, 'err');
                }
            });
            const delBtn = el('button', { text: '删除' });
            delBtn.addEventListener('click', async () => {
                const ok = (typeof window !== 'undefined' && typeof window.wpAskConfirm === 'function')
                    ? await window.wpAskConfirm('删除这条 BUG 记录（含快照）？')
                    : confirm('删除这条 BUG 记录（含快照）？');
                if (!ok) return;
                try {
                    await api(API + '/' + encodeURIComponent(bug.id), { method: 'DELETE' });
                    await refreshList();
                } catch (err) {
                    setStatus('删除失败：' + err.message, 'err');
                }
            });
            const actions = el('div', { className: 'bn-actions' }, fixBtn, unfixedBtn, delBtn);
            if (bug.hasSnapshot) {
                const snapBtn = el('button', { text: '下载快照' });
                snapBtn.addEventListener('click', () => downloadSnapshot(bug.id));
                actions.appendChild(snapBtn);
            }

            wrap.appendChild(meta);
            if (bug.hasSnapshot) wrap.appendChild(badges);
            wrap.appendChild(text);
            wrap.appendChild(actions);
            return wrap;
        }

        async function refreshList() {
            listEl.innerHTML = '';
            try {
                const data = await api(API + '?limit=30');
                const items = data.items || [];
                if (!items.length) {
                    listEl.appendChild(el('div', { className: 'bn-empty', text: '还没有 BUG 记录' }));
                    return;
                }
                for (const bug of items) listEl.appendChild(bugNode(bug));
            } catch (err) {
                listEl.appendChild(el('div', {
                    className: 'bn-empty',
                    text: '读取失败：' + err.message + '（file:// 打开时不可用，请先起 server.js）'
                }));
            }
        }

        async function open() {
            panel.hidden = false;
            textArea.focus();
            refreshSnapshotInfo();
            const sent = await flushQueue();
            if (sent) setStatus('已补传 ' + sent + ' 条本地暂存的 BUG', 'ok');
            await refreshList();
        }

        function close() { panel.hidden = true; }
        function toggle() { panel.hidden ? open() : close(); }

        fab.addEventListener('click', toggle);
        closeBtn.addEventListener('click', close);
        submitBtn.addEventListener('click', submit);
        textArea.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
            if (e.key === 'Escape') close();
        });
        window.addEventListener('keydown', (e) => {
            if (e && e.ctrlKey && e.shiftKey && (e.key === 'B' || e.key === 'b')) {
                e.preventDefault();
                toggle();
            }
        });

        // 测试 / 外部集成入口（无头测试会直接调用 collectSnapshot / buildPayload）
        const publicApi = {
            collectSnapshot,
            buildPayload,
            snapshotAvailability,
            snapshotBytes,
            refreshSnapshotInfo,
            getRecentErrors: () => recentErrors.slice(),
            open,
            close,
            submit
        };
        try { window.BugNotebook = publicApi; } catch (_) { /* ignore */ }
        try { if (typeof globalThis !== 'undefined') globalThis.BugNotebook = publicApi; } catch (_) { /* ignore */ }
    } catch (err) {
        // 极简 DOM / 无头桩环境：静默跳过，绝不能因为它让页面或测试脚本挂掉
        if (typeof console !== 'undefined' && console.warn) console.warn('[bug_notebook] 跳过挂载：', err && err.message);
    }
})();
