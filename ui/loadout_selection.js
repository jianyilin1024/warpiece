/**
 * ui/loadout_selection.js — PvZ 风格「6+4 选卡」全屏界面（v3.1 v2 数据层；完整UI改版在M2）
 *
 * 入口：window.LoadoutSelection.open({ game, mode, playerId? })
 *   mode = 'hotseat' | 'ai' | 'ai_vs_ai' | 'online'
 *   - hotseat：玩家 1 选满 6单位/建筑+4锦囊 → 保留 P1 公开卡组 → 玩家 2 选满 → 返回双方 loadouts；
 *   - ai：AI 先公开选择 → 人类选满→ 返回双方 loadouts；
 *   - ai_vs_ai：双方自动公开选卡（不打开界面，直接返回）；
 *   - online：本地玩家选满6+4 → game.submitOnlineLoadout(loadout, myId)（写 deploymentConfig + 发 setLoadout intent）→ 返回。
 *
 * 本地模式确认后写入 sessionStorage（wp_deployment_loadouts，键 1/2），
 * game.startGame → initializeGame 时由 DeploymentLoadout 读取并写入 game.deploymentConfig.loadouts。
 * 在线模式不写双方暂存，也不为在线生成 AI loadout。
 *
 * 可访问性：role=dialog / aria-modal、键盘 Tab 可操作、Esc 取消、选中按钮 aria-pressed。
 * 纯前端，不依赖任何 Manager；无 DOM 环境（headless）加载本脚本不会报错。
 */
(function () {
    'use strict';

    var UB_SLOT_COUNT = 6;
    var TACTIC_SLOT_COUNT = 4;
    var SLOT_COUNT = UB_SLOT_COUNT + TACTIC_SLOT_COUNT;
    var TAB_ORDER = ['unit', 'card', 'building'];
    var KIND_META = {
        unit: {
            label: '单位', icon: '⚔️', title: '单位卡库',
            hint: '布阵时只能放置你选中的单位 —— 挑出你的主力阵容',
            empty: '没有选中任何单位'
        },
        card: {
            label: '锦囊', icon: '✨', title: '锦囊卡库',
            hint: '选择4张锦囊：只有你能抽到；公共牌无需选择、双方都可抽到',
            empty: '没有选中任何锦囊'
        },
        building: {
            label: '建筑', icon: '🏰', title: '建筑卡库',
            hint: '开局布设、占 1 个卡槽 —— 军旗免费固定携带，不占卡槽',
            empty: '没有选中任何建筑'
        }
    };
    var SEAT_NAMES = { 1: '玩家 1', 2: '玩家 2' };
    var DIRECTION_LABELS = {
        right: '→ 横向 · 入口在下', left: '← 横向 · 入口在上',
        down: '↓ 纵向 · 入口在右', up: '↑ 纵向 · 入口在左'
    };

    var state = {
        open: false,
        game: null,
        mode: 'hotseat',
        online: false,
        aiId: null,
        humanId: null,
        playerId: 1,
        stageIndex: 0,
        stages: [1, 2],
        order: [],            // [{kind,id}] 按点击顺序（卡槽从左到右）
        tab: 'unit',
        picked: {},           // 各方已确认选择
        handoff: false,
        promise: null,
        prevModeDisplay: null,
        escHandler: null,
        toastTimer: null,
        focusKey: null,
        lastDir: null
    };

    var els = {}; // 缓存 DOM 引用
    var flight = null; // V07 当前唯一飞行代理：{ clone, anim, targetSlot }
    var flightSeq = 0;

    function dl() {
        try { if (typeof window !== 'undefined' && window.DeploymentLoadout) return window.DeploymentLoadout; } catch (_) { /* ignore */ }
        try { if (typeof DeploymentLoadout !== 'undefined' && DeploymentLoadout) return DeploymentLoadout; } catch (_) { /* ignore */ }
        return null;
    }

    function isBrowser() {
        try {
            return typeof document !== 'undefined' && typeof window !== 'undefined' &&
                document && typeof document.createElement === 'function' && document.body &&
                typeof window.navigator !== 'undefined' && window.navigator.userAgent !== 'warpiece-authoritative';
        } catch (_) { return false; }
    }

    function catalogFor(kind) {
        var D = dl();
        if (!D) return [];
        if (kind === 'unit') return D.units || [];
        if (kind === 'card') return (D.cards || []).filter(function (c) { return c && c.pool === 'tactic' && c.implemented !== false; });
        return D.buildings || [];
    }

    function entryFor(kind, id) {
        var D = dl();
        return D ? D.getEntry(kind, id) : null;
    }

    function total() { return state.order.length; }
    function isSelected(kind, id) {
        return state.order.some(function (it) { return it.kind === kind && it.id === id; });
    }
    function countOf(kind) {
        return state.order.filter(function (it) { return it.kind === kind; }).length;
    }

    /** 当前卡槽 → v2 {version:2, units, buildings, tactics}（6+4严格校验交给 DeploymentLoadout） */
    function buildLoadout() {
        var out = { version: 2, units: [], buildings: [], tactics: [] };
        state.order.forEach(function (it) {
            if (it.kind === 'unit') out.units.push(it.id);
            else if (it.kind === 'card') out.tactics.push(it.id);
            else if (it.kind === 'building') out.buildings.push(it.id);
        });
        return out;
    }

    function loadoutItems(loadout) {
        var D = dl();
        var n = loadout && typeof loadout === 'object' ? loadout : {};
        var order = [];
        var push = function (kind, ids) {
            (Array.isArray(ids) ? ids : []).forEach(function (id) {
                if (order.length >= SLOT_COUNT) return;
                if (!entryFor(kind, id)) return;
                if (order.some(function (x) { return x.id === id; })) return;
                order.push({ kind: kind, id: id });
            });
        };
        push('unit', n.units);
        push('building', n.buildings);
        push('card', Array.isArray(n.tactics) ? n.tactics : n.cards);
        // 若不足 12（外部传入不完整 loadout），保持原样，不自动补齐
        return order;
    }

    function setOrderFromLoadout(loadout) {
        state.order = loadoutItems(loadout);
    }

    /* ───────────────────────── DOM 构建 ───────────────────────── */

    function ensureDom() {
        if (els.root && document.body.contains(els.root)) return;
        var root = document.getElementById('loadout-screen');
        if (!root) {
            root = document.createElement('div');
            root.id = 'loadout-screen';
            root.className = 'loadout-screen';
            root.setAttribute('role', 'dialog');
            root.setAttribute('aria-modal', 'true');
            root.setAttribute('aria-labelledby', 'loadout-title');
            root.setAttribute('aria-hidden', 'true');
            root.innerHTML = [
                '<div class="loadout-atmosphere" aria-hidden="true">',
                '  <span class="loadout-glow loadout-glow--a"></span>',
                '  <span class="loadout-glow loadout-glow--b"></span>',
                '  <span class="loadout-glow loadout-glow--c"></span>',
                '  <span class="loadout-runes">⚔ ✦ ♜ ✦ ⚔</span>',
                '</div>',
                '<div class="loadout-shell" id="loadout-shell">',
                '  <header class="loadout-header">',
                '    <div class="loadout-brand">',
                '      <div class="loadout-emblem" aria-hidden="true"><span>♞</span></div>',
                '      <div class="loadout-brand-text">',
                '        <h1 class="loadout-title" id="loadout-title">战前选卡</h1>',
                '      </div>',
                '    </div>',
                '    <div class="loadout-head-right">',
                '      <div class="loadout-seat" id="loadout-seat-badge"><span class="loadout-seat-dot"></span><span id="loadout-seat-text">玩家 1 选卡</span></div>',
                '      <button type="button" class="loadout-close" id="loadout-close" title="返回" aria-label="关闭选卡界面">✕</button>',
                '    </div>',
                '  </header>',
                '  <section class="loadout-tray" aria-label="出征卡槽">',
                '    <div class="loadout-tray-top">',
                '      <div class="loadout-tray-heading">',
                '        <span class="loadout-tray-icon" aria-hidden="true">🎴</span>',
                '        <h2 class="loadout-tray-title">出征卡槽</h2>',
                '        <span class="loadout-counter" id="loadout-counter">已选 <b>0</b> / 6 单位·建筑 + <b>0</b> / 4 锦囊</span>',
                                '      </div>',
                '      <div class="loadout-tray-actions">',
                '        <button type="button" class="loadout-mini loadout-mini--gold" id="loadout-recommend" title="填入一套攻守均衡的推荐配置">✨ 推荐配置</button>',
                '        <button type="button" class="loadout-mini" id="loadout-random" title="随机搭配 6+4 项">🎲 随机搭配</button>',
                '        <button type="button" class="loadout-mini" id="loadout-clear" title="清空卡槽">🧹 清空</button>',
                '      </div>',
                '    </div>',
                '    <div class="loadout-slots" id="loadout-slots"></div>',
                                '  </section>',
                '  <section class="loadout-main">',
                '    <aside class="loadout-side">',
                '      <nav class="loadout-tabs" id="loadout-tabs" role="tablist" aria-label="卡库分类"></nav>',
                                '    </aside>',
                '    <div class="loadout-library">',
                '      <div class="loadout-library-head">',
                '        <div class="loadout-library-titles">',
                '          <h2 class="loadout-library-title" id="loadout-library-title">单位卡库</h2>',
                '        </div>',
                '        <span class="loadout-library-count" id="loadout-library-count">已选 0 / 14</span>',
                '      </div>',
                '      <div class="loadout-grid" id="loadout-grid" role="list" aria-label="可选卡牌"></div>',
                '    </div>',
                '  </section>',
                '  <footer class="loadout-footer">',
                '    <div class="loadout-footer-info" aria-hidden="true"></div>',
                '    <div class="loadout-footer-actions">',
                '      <button type="button" class="loadout-btn-ghost" id="loadout-cancel">返回</button>',
                '      <button type="button" class="loadout-cta" id="loadout-confirm" disabled><span class="loadout-cta-icon" aria-hidden="true">⚔</span><span class="loadout-cta-text" id="loadout-cta-text">开始战斗</span><span class="loadout-cta-glow" aria-hidden="true"></span></button>',
                '    </div>',
                '  </footer>',
                '</div>',
                '<div class="loadout-handoff" id="loadout-handoff" hidden>',
                '  <div class="loadout-handoff-card" role="document">',
                '    <div class="loadout-handoff-emblem" aria-hidden="true">🤫</div>',
                '    <div class="loadout-handoff-kicker">公开选卡已完成</div>',
                '    <h2 class="loadout-handoff-title" id="loadout-handoff-title">玩家 1 已公开选卡</h2>',
                '    <p class="loadout-handoff-text" id="loadout-handoff-text">请把设备交给 <b>玩家 2</b>。双方选卡公开。</p>',
                '    <div class="loadout-handoff-actions">',
                '      <button type="button" class="loadout-cta" id="loadout-handoff-next"><span class="loadout-cta-icon" aria-hidden="true">👉</span><span class="loadout-cta-text" id="loadout-handoff-next-text">玩家 2 开始选卡</span></button>',
                '      <button type="button" class="loadout-btn-ghost" id="loadout-handoff-back">返回重选</button>',
                '    </div>',
                '    <div class="loadout-handoff-hint">玩家 2 确认后，双方将同时进入布阵阶段。</div>',
                '  </div>',
                '</div>',
                '<div class="loadout-toast" id="loadout-toast" role="status" aria-live="polite"></div>'
            ].join('\n');
            document.body.appendChild(root);
        }
        root = document.getElementById('loadout-screen');
        els.root = root;
        els.shell = document.getElementById('loadout-shell');
        els.seatBadge = document.getElementById('loadout-seat-badge');
        els.seatText = document.getElementById('loadout-seat-text');
        els.close = document.getElementById('loadout-close');
        els.cancel = document.getElementById('loadout-cancel');
        els.counter = document.getElementById('loadout-counter');
        els.remain = document.getElementById('loadout-remain');
        els.slots = document.getElementById('loadout-slots');
        els.tabs = document.getElementById('loadout-tabs');
        els.grid = document.getElementById('loadout-grid');
        els.libTitle = document.getElementById('loadout-library-title');
        els.libSub = document.getElementById('loadout-library-sub');
        els.libCount = document.getElementById('loadout-library-count');
        els.footerText = document.getElementById('loadout-footer-text');
        els.confirm = document.getElementById('loadout-confirm');
        els.ctaText = document.getElementById('loadout-cta-text');
        els.recommend = document.getElementById('loadout-recommend');
        els.random = document.getElementById('loadout-random');
        els.clear = document.getElementById('loadout-clear');
        els.handoff = document.getElementById('loadout-handoff');
        els.handoffTitle = document.getElementById('loadout-handoff-title');
        els.handoffText = document.getElementById('loadout-handoff-text');
        els.handoffNext = document.getElementById('loadout-handoff-next');
        els.handoffNextText = document.getElementById('loadout-handoff-next-text');
        els.handoffBack = document.getElementById('loadout-handoff-back');
        els.toast = document.getElementById('loadout-toast');
        bindEvents();
    }

    function bindEvents() {
        if (els._bound) return;
        els._bound = true;
        if (els.close) els.close.addEventListener('click', function () { cancelFlow(); });
        if (els.cancel) els.cancel.addEventListener('click', function () { cancelFlow(); });
        if (els.confirm) els.confirm.addEventListener('click', function () { confirmCurrent(); });
        if (els.recommend) els.recommend.addEventListener('click', function () { applyRecommend(); });
        if (els.random) els.random.addEventListener('click', function () { applyRandom(); });
        if (els.clear) els.clear.addEventListener('click', function () { clearSelection(); });
        if (els.tabs) els.tabs.addEventListener('click', function (e) {
            var btn = e.target && e.target.closest ? e.target.closest('.loadout-tab') : null;
            if (!btn) return;
            setTab(btn.getAttribute('data-tab'));
        });
        if (els.grid) els.grid.addEventListener('click', function (e) {
            var card = e.target && e.target.closest ? e.target.closest('.loadout-card') : null;
            if (!card) return;
            toggle(card.getAttribute('data-kind'), card.getAttribute('data-id'), card);
        });
        if (els.slots) els.slots.addEventListener('click', function (e) {
            var slot = e.target && e.target.closest ? e.target.closest('.loadout-slot.is-filled') : null;
            if (!slot || slot.disabled) return;
            removeItem(slot.getAttribute('data-kind'), slot.getAttribute('data-id'));
        });
        if (els.handoffNext) els.handoffNext.addEventListener('click', function () { handoffNext(); });
        if (els.handoffBack) els.handoffBack.addEventListener('click', function () { handoffBack(); });
    }

    /* ───────────────────────── 渲染 ───────────────────────── */

    function pad2(n) { return n < 10 ? '0' + n : String(n); }

    /** 渲染真实单位像素素材（失败时保留 emoji 兜底） */
    function decorateUnitSprites(scope, playerId) {
        if (!scope || typeof UnitRenderer === 'undefined' || !UnitRenderer || typeof UnitRenderer.render !== 'function') return;
        var nodes = scope.querySelectorAll('[data-unit-sprite]');
        for (var i = 0; i < nodes.length; i++) {
            var node = nodes[i];
            var id = node.getAttribute('data-unit-sprite');
            try {
                node.classList.add('wp-unit-sprite');
                UnitRenderer.render(node, { type: id, direction: 'right', occupiedCells: null }, playerId === 2 ? 2 : 1, {});
            } catch (e) { /* 素材渲染失败保留 emoji */ }
        }
    }

    function slotArtHtml(item, forTray) {
        var e = entryFor(item.kind, item.id);
        if (!e) return '';
        if (item.kind === 'unit') {
            return '<span class="' + (forTray ? 'loadout-slot-art' : 'loadout-card-sprite') + ' loadout-unit-sprite" data-unit-sprite="' + e.id + '" aria-hidden="true"></span>';
        }
        return '<span class="' + (forTray ? 'loadout-slot-emoji' : 'loadout-card-emoji') + '" aria-hidden="true">' + e.icon + '</span>';
    }

    /** V07：结束当前飞行，立即释放代理节点并解除目标槽隐藏（连点/取消/切窗不留泄漏）。 */
    function finishFlight() {
        var f = flight; if (!f) return;
        flight = null; state.flightActive = false; state.flightCount = 0;
        try { if (f.timer) clearTimeout(f.timer); } catch (_) {}
        try { if (f.anim && typeof f.anim.cancel === 'function') f.anim.cancel(); } catch (_) {}
        try { if (f.clone && f.clone.parentNode) f.clone.parentNode.removeChild(f.clone); } catch (_) {}
        try { if (f.targetSlot && f.targetSlot.isConnected) f.targetSlot.classList.remove('loadout-flight-target-hidden'); } catch (_) {}
        try { if (f.sourceCard && f.sourceCard.isConnected) f.sourceCard.classList.remove('loadout-flight-source-hidden'); } catch (_) {}
    }

    /**
     * V07：FLIP/WAAPI 单代理飞入。克隆的是点击时真实卡牌节点，起点为其屏幕矩形；
     * 状态更新重绘后目标上方槽被暂时隐藏，飞行中只有一个可见卡牌代理；结束/取消后显示目标槽。
     */
    function startFlight(proxy, sourceRect, targetIndex) {
        finishFlight();
        if (!proxy || !sourceRect || !(sourceRect.width > 0) || !(sourceRect.height > 0)) return false;
        if (typeof document === 'undefined' || !els.slots) return false;
        var reduced = false;
        try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) {}
        if (typeof proxy.animate !== 'function') return false;
        var target = els.slots.querySelector('.loadout-slot[data-slot="' + targetIndex + '"]');
        if (!target) return false;
        target.classList.add('loadout-flight-target-hidden');
        var tr = target.getBoundingClientRect();
        if (!(tr.width > 0) || !(tr.height > 0)) { target.classList.remove('loadout-flight-target-hidden'); return false; }
        proxy.classList.add('loadout-flying-card');
        proxy.setAttribute('aria-hidden', 'true'); proxy.tabIndex = -1; proxy.removeAttribute('id');
        proxy.style.position = 'fixed'; proxy.style.left = sourceRect.left + 'px'; proxy.style.top = sourceRect.top + 'px';
        proxy.style.width = sourceRect.width + 'px'; proxy.style.height = sourceRect.height + 'px';
        proxy.style.margin = '0'; proxy.style.zIndex = '2147480000'; proxy.style.pointerEvents = 'none'; proxy.style.animation = 'none';
        proxy.style.transformOrigin = 'top left'; proxy.style.opacity = '1';
        var layer = document.getElementById('loadout-flight-layer');
        if (!layer) { layer = document.createElement('div'); layer.id = 'loadout-flight-layer'; layer.setAttribute('aria-hidden', 'true'); document.body.appendChild(layer); }
        layer.appendChild(proxy);
        try { decorateUnitSprites(proxy, state.playerId); } catch (_) {}
        var dx = tr.left - sourceRect.left, dy = tr.top - sourceRect.top;
        var sx = tr.width / sourceRect.width, sy = tr.height / sourceRect.height;
        var anim;
        var flyMs = reduced ? 220 : 480;
        try {
            var frames = reduced ? [
                { transform: 'translate3d(0px, 0px, 0) scale(1, 1)', opacity: 1 },
                { transform: 'translate3d(' + dx + 'px, ' + dy + 'px, 0) scale(' + sx + ', ' + sy + ')', opacity: 1 }
            ] : [
                { transform: 'translate3d(0px, 0px, 0) scale(1, 1) rotate(0deg)', opacity: 1, boxShadow: '0 6px 16px rgba(0,0,0,.35)' },
                { transform: 'translate3d(' + (dx * 0.55) + 'px, ' + (dy * 0.8 - 24) + 'px, 0) scale(' + (1 + (sx - 1) * 0.62 + 0.06) + ',' + (1 + (sy - 1) * 0.62 + 0.06) + ') rotate(-2deg)', opacity: 1, boxShadow: '0 18px 32px rgba(255,190,80,.5)', offset: 0.56 },
                { transform: 'translate3d(' + dx + 'px, ' + dy + 'px, 0) scale(' + sx + ', ' + sy + ') rotate(0deg)', opacity: 1 }
            ];
            anim = proxy.animate(frames, { duration: flyMs, easing: 'cubic-bezier(0.22, 0.82, 0.24, 1)', fill: 'both' });
        } catch (_) { try { layer.removeChild(proxy); } catch (_) {} target.classList.remove('loadout-flight-target-hidden'); return false; }
        var sourceCard = null;
        try { if (els.grid && proxy.getAttribute('data-kind')) sourceCard = els.grid.querySelector('.loadout-card[data-kind="' + proxy.getAttribute('data-kind') + '"][data-id="' + proxy.getAttribute('data-id') + '"]'); } catch (_) {}
        if (sourceCard) sourceCard.classList.add('loadout-flight-source-hidden');
        flight = { clone: proxy, anim: anim, targetSlot: target, sourceCard: sourceCard, timer: null };
        // 兜底：隐藏标签/窗口失焦或 WAAPI 不派发 finish 时也按时收尾，绝不能留代理/隐藏槽。
        flight.timer = setTimeout(function () { if (flight && flight.anim === anim) finishFlight(); }, flyMs + 40);
        flightSeq += 1; state.flightActive = true; state.flightCount = 1; state.flightSeq = flightSeq;
        anim.onfinish = function () { if (flight && flight.anim === anim) finishFlight(); };
        anim.oncancel = function () { if (flight && flight.anim === anim) finishFlight(); };
        return true;
    }

    function cloneSourceForFlight(node, sourceRect) {
        if (!node || !sourceRect || !(sourceRect.width > 0) || !(sourceRect.height > 0)) return null;
        if (typeof node.animate !== 'function') return null;
        var clone = node.cloneNode(true); try { decorateUnitSprites(clone, state.playerId); } catch (_) {} return clone;
    }

    // V07 安全清理：关窗/切换标签/取消流程也终止动画
    try {
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('blur', finishFlight);
            window.addEventListener('resize', finishFlight);
            document.addEventListener('visibilitychange', function () { if (document.hidden) finishFlight(); });
        }
    } catch (_) {}

    function renderTray() {
        if (!els.slots) return;
        var keepScroll = els.slots.scrollLeft;
        function filledSlot(item, i) { var e = entryFor(item.kind, item.id); if (!e) return '';
            var art = item.kind === 'unit' ? '<span class="loadout-slot-art loadout-unit-sprite" data-unit-sprite="' + e.id + '" aria-hidden="true"></span>' : '<span class="loadout-slot-art loadout-slot-art--emoji"><span class="loadout-slot-emoji" aria-hidden="true">' + e.icon + '</span></span>';
            return '<button type="button" class="loadout-slot is-filled loadout-slot--' + item.kind + '" data-kind="' + item.kind + '" data-id="' + e.id + '" data-slot="' + i + '" title="点击移出卡槽：' + e.name + '" aria-label="移出 ' + e.name + '（' + KIND_META[item.kind].label + '）"><span class="loadout-slot-band" aria-hidden="true"></span><span class="loadout-slot-index">' + pad2(i + 1) + '</span>' + art + '<span class="loadout-slot-name">' + e.name + '</span><span class="loadout-slot-cost"><b>' + e.cost + '</b><i>' + (item.kind === 'card' ? '费' : '金') + '</i></span><span class="loadout-slot-remove" aria-hidden="true">×</span></button>';
        }
        function emptySlots(n) { var out = ''; for (var z = 0; z < n; z++) out += '<div class="loadout-slot is-empty" aria-hidden="true"><span class="loadout-slot-plus">＋</span></div>'; return out; }
        function panel(pid) {
            const active = pid === state.playerId;
            const locked = state.online ? state.game?.deploymentConfig?.loadouts?.[pid] : state.picked[pid];
            const items = active ? state.order : loadoutItems(locked || state.game?.onlineBattle?.opponentPreview);
            const groups = [[], []];
            const costs = [0, 0];
            items.forEach((item, i) => {
                const index = item.kind === 'card' ? 1 : 0;
                costs[index] += Number(entryFor(item.kind, item.id).cost);
                let html = filledSlot(item, i);
                if (!active) html = html.replace('data-slot=', 'disabled data-readonly-slot=')
                    .replace('点击移出卡槽：', '已选 ').replace('移出 ', '已选 ');
                groups[index].push(html);
            });
            function group(index, label, capacity, kind) {
                const cards = groups[index];
                return '<section class="loadout-slot-group" data-slot-group="'+kind+'">' +
                    '<div class="loadout-slot-group-head"><b>'+label+'</b><span>'+cards.length+'/'+capacity+'</span></div>' +
                    '<div class="loadout-group-slots">'+cards.join('')+emptySlots(capacity-cards.length)+'</div></section>';
            }
            return '<section class="public-army" data-seat="'+pid+'" data-active="'+active+'">' +
                '<header><b>玩家 '+pid+(state.aiId===pid?' · 电脑':'')+'</b><span>'+
                (active?'正在选卡':locked?'已确认':items.length?'正在选卡':'等待选卡')+
                '</span><strong title="各选一份的费用合计，选卡不扣费">'+costs[0]+' 金 · '+costs[1]+' 费</strong></header>'+
                group(0,'单位与建筑',UB_SLOT_COUNT,'deployment')+group(1,'锦囊',TACTIC_SLOT_COUNT,'card')+'</section>';
        }
        els.slots.innerHTML = panel(1) + panel(2);
        for (const army of els.slots.querySelectorAll('.public-army')) decorateUnitSprites(army, Number(army.dataset.seat));
        els.slots.scrollLeft = keepScroll;
    }

    // 确认较早的一方在布阵期间仍可查看另一方的实时选择。
    function syncOnline(battle, game) {
        if (!battle) return;
        if (game) battle.loadoutGame = game;
        const g = battle.loadoutGame || state.game;
        if (!g || g.onlineBattle !== battle) return;
        if (state.open && state.online) {
            if (state.game === g) renderTray();
            return;
        }
        let info = document.getElementById('opponent-loadout');
        const pid = Number(g.onlinePlayerId) === 2 ? 1 : 2;
        if (!g.isPreparationPhase || !g.deploymentConfig?.loadouts?.[3-pid]) {
            info?.remove();
            return;
        }
        if (!info) {
            info = document.createElement('details');
            info.id = 'opponent-loadout';
            document.body.appendChild(info);
        }
        const locked = g.deploymentConfig.loadouts[pid];
        const items = loadoutItems(locked || battle.opponentPreview);
        info.innerHTML = '<summary>玩家 '+pid+' · '+(locked?'已确认':'选卡中')+' '+items.length+'/10</summary>' +
            items.map(it => {
                const e = entryFor(it.kind,it.id);
                return '<div>'+e.name+' <b>'+e.cost+(it.kind==='card'?' 费':' 金')+'</b></div>';
            }).join('');
    }

    function renderTabs() {
        if (!els.tabs) return;
        els.tabs.innerHTML = TAB_ORDER.map(function (kind) {
            var meta = KIND_META[kind];
            var all = catalogFor(kind).length;
            var sel = countOf(kind);
            var active = state.tab === kind;
            return '<button type="button" role="tab" class="loadout-tab loadout-tab--' + kind + (active ? ' is-active' : '') + '"' +
                ' data-tab="' + kind + '" id="loadout-tab-' + kind + '" aria-selected="' + (active ? 'true' : 'false') + '" aria-controls="loadout-grid" tabindex="' + (active ? '0' : '-1') + '">' +
                '<span class="loadout-tab-icon" aria-hidden="true">' + meta.icon + '</span>' +
                '<span class="loadout-tab-text"><span class="loadout-tab-label">' + meta.label + '</span>' +
                '<span class="loadout-tab-count">已选 <b>' + sel + '</b> / ' + all + '</span></span>' +
                '<span class="loadout-tab-badge">' + sel + '</span>' +
                '</button>';
        }).join('');
    }

    function cardHtml(kind, e, idx, selected) {
        var meta = KIND_META[kind];
        var costLabel = kind === 'card' ? '费' : '金';
        var typeLine = kind === 'unit' ? (e.role + ' · 单位')
            : kind === 'card' ? ((e.cardType === 'instant' ? '即时' : (e.cardType === 'unit' ? '指定单位' : '范围')) + ' · 卡牌')
            : (e.width + '×' + e.height + ' 格 · 建筑');
        var art = kind === 'unit'
            ? '<span class="loadout-card-art loadout-card-art--unit"><span class="loadout-card-sprite loadout-unit-sprite" data-unit-sprite="' + e.id + '" aria-hidden="true"></span></span>'
            : '<span class="loadout-card-art loadout-card-art--' + kind + '"><span class="loadout-card-emoji" aria-hidden="true">' + e.icon + '</span></span>';
        return '<button type="button" role="listitem" class="loadout-card loadout-card--' + kind + (selected ? ' is-selected' : '') + '"' +
            ' data-kind="' + kind + '" data-id="' + e.id + '" aria-pressed="' + (selected ? 'true' : 'false') + '"' +
            ' aria-label="' + e.name + '，' + e.cost + ' ' + costLabel + '，' + typeLine + (selected ? '，已选' : '，未选') + '"' +
            ' title="' + e.name + ' · ' + e.desc + '" style="--i:' + Math.min(idx, 14) + '">' +
            '<span class="loadout-card-top">' +
            '<span class="loadout-card-left"><span class="loadout-card-check" aria-hidden="true">✓</span>' +
            '<span class="loadout-card-kind">' + meta.label + '</span></span>' +
            '<span class="loadout-card-cost"><b>' + e.cost + '</b><i>' + costLabel + '</i></span>' +
            '</span>' +
            art +
            '<span class="loadout-card-body">' +
            '<span class="loadout-card-name">' + e.name + '</span>' +
            '<span class="loadout-card-meta">' + typeLine + '</span>' +
            '<span class="loadout-card-desc">' + e.desc + '</span>' +
            '</span>' +
            '</button>';
    }

    function renderLibrary() {
        if (!els.grid) return;
        var kind = state.tab;
        var meta = KIND_META[kind];
        // 已选卡已飞入上方卡槽，候选区不再保留同一实例/对号；移除槽位后才会回到候选区。
        var allList = catalogFor(kind);
        var list = allList.filter(function (e) { return !isSelected(kind, e.id); });
        var keepScroll = els.grid.scrollTop;
        if (els.libTitle) els.libTitle.textContent = meta.title;
        if (els.libSub) els.libSub.textContent = meta.hint;
        if (els.libCount) els.libCount.textContent = '已选 ' + countOf(kind) + ' / ' + allList.length + (list.length ? ' · 候选 ' + list.length : ' · 已选完');
        var html = list.map(function (e, idx) { return cardHtml(kind, e, idx, false); });
        els.grid.innerHTML = html.join('') || '<div class="loadout-grid-empty">本类已全部飞入卡槽；点击上方已选槽可移回候选区</div>';
        els.grid.classList.toggle('is-empty-filtered', list.length === 0);
        decorateUnitSprites(els.grid, state.playerId);
        els.grid.scrollTop = keepScroll;
        // 焦点恢复（键盘/点击切换后保持在同一张卡上）
        if (state.focusKey) {
            try {
                var node = els.grid.querySelector('.loadout-card[data-kind="' + state.focusKey.kind + '"][data-id="' + state.focusKey.id + '"]');
                if (node && document.activeElement && document.activeElement !== document.body) node.focus({ preventScroll: true });
            } catch (_) { /* ignore */ }
        }
    }

    function renderStatus() {
        var n = total();
        var ub = countOf('unit') + countOf('building');
        var tac = countOf('card');
        var complete = n === SLOT_COUNT && ub === UB_SLOT_COUNT && tac === TACTIC_SLOT_COUNT;
        if (els.counter) els.counter.innerHTML = '已选 <b>' + ub + '</b> / ' + UB_SLOT_COUNT + ' 单位·建筑 + <b>' + tac + '</b> / ' + TACTIC_SLOT_COUNT + ' 锦囊';
        if (els.remain) {
            els.remain.textContent = complete ? '6+4 已满 · 可以出征' : ('单位/建筑 ' + ub + '/' + UB_SLOT_COUNT + ' · 锦囊 ' + tac + '/' + TACTIC_SLOT_COUNT);
            els.remain.classList.toggle('is-full', complete);
        }
        if (els.confirm) els.confirm.disabled = !complete;
        if (els.root) els.root.classList.toggle('loadout-is-full', complete);
        if (els.footerText) {
            if (complete) {
                els.footerText.textContent = state.mode === 'online'
                    ? '已选满6+4 —— 确认后即可开始布阵'
                    : (state.mode === 'hotseat' && state.playerId === 1
                        ? '已选满6+4 —— 确认后请把设备交给玩家 2 公开选卡'
                        : '已选满6+4 —— 确认出征，进入布阵阶段');
            } else {
                els.footerText.textContent = '单位/建筑 ' + ub + '/' + UB_SLOT_COUNT + ' · 锦囊 ' + tac + '/' + TACTIC_SLOT_COUNT + ' —— 两类都选满才能出征';
            }
        }
        if (els.ctaText) {
            els.ctaText.textContent = state.mode === 'online' ? '确认出征'
                : (state.mode === 'hotseat' && state.playerId === 1 ? '确认选卡 · 交给玩家 2' : '开始战斗');
        }
        if (els.seatText) {
            if (state.mode === 'online') els.seatText.textContent = (SEAT_NAMES[state.playerId] || ('玩家 ' + state.playerId)) + '（你）· 在线选卡';
            else if (state.mode === 'ai') els.seatText.textContent = (SEAT_NAMES[state.playerId] || ('玩家 ' + state.playerId)) + ' 选卡 · 人机对战';
            else els.seatText.textContent = (SEAT_NAMES[state.playerId] || ('玩家 ' + state.playerId)) + ' 公开选卡';
        }
        if (els.seatBadge) els.seatBadge.setAttribute('data-seat', String(state.playerId));
    }

    function renderAll() {
        renderTray();
        renderTabs();
        renderLibrary();
        renderStatus();
        if (state.online && state.open) state.game?.onlineBattle?.previewLoadout?.(buildLoadout());
    }

    function toast(msg) {
        if (!els.toast || !msg) return;
        els.toast.textContent = msg;
        els.toast.classList.add('is-show');
        if (state.toastTimer) clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(function () {
            if (els.toast) els.toast.classList.remove('is-show');
            state.toastTimer = null;
        }, 1700);
    }

    /* ───────────────────────── 选择操作 ───────────────────────── */

    function toggle(kind, id, sourceNode) {
        if (!state.open || state.handoff) return false;
        var entry = entryFor(kind, id);
        if (!entry) return false;
        if (kind === 'card' && (entry.pool !== 'tactic' || entry.implemented === false)) return false;
        state.focusKey = { kind: kind, id: id };
        finishFlight(); // 快速连点：先收尾上一段，不累计旧槽隐藏/代理节点
        if (isSelected(kind, id)) { removeItem(kind, id); return true; }
        var isTactic = kind === 'card';
        var cap = isTactic ? TACTIC_SLOT_COUNT : UB_SLOT_COUNT;
        var used = isTactic ? countOf('card') : (countOf('unit') + countOf('building'));
        if (used >= cap) {
            toast(isTactic ? '锦囊槽已满（4 / 4）—— 先移出一张锦囊' : '单位/建筑槽已满（6 / 6）—— 先移出一个单位或建筑');
            shakeTray();
            return false;
        }
        // 固定分组顺序：单位 → 建筑 → 锦囊；新卡插入所属分组末尾，飞行目标即该分组新槽。
        var targetIndex = kind === 'unit' ? countOf('unit') : (kind === 'building' ? countOf('unit') + countOf('building') : state.order.length);
        var src = sourceNode || (els.grid && els.grid.querySelector('.loadout-card[data-kind="' + kind + '"][data-id="' + id + '"]'));
        var srcRect = null; try { srcRect = src && src.getBoundingClientRect ? src.getBoundingClientRect() : null; } catch (_) {}
        var proxy = cloneSourceForFlight(src, srcRect);
        state.order.splice(targetIndex, 0, { kind: kind, id: id });
        renderAll();
        if (proxy) startFlight(proxy, srcRect, targetIndex);
        return true;
    }

    function removeItem(kind, id) {
        finishFlight();
        var before = state.order.length;
        state.order = state.order.filter(function (it) { return !(it.kind === kind && it.id === id); });
        if (state.order.length === before) return false;
        state.focusKey = { kind: kind, id: id };
        renderAll();
        return true;
    }

    function clearSelection() {
        if (!state.open || state.handoff) return;
        finishFlight();
        state.order = [];
        state.focusKey = null;
        renderAll();
    }

    function applyRecommend() {
        if (!state.open || state.handoff) return;
        finishFlight();
        var D = dl();
        if (!D || typeof D.generateDefaultLoadout !== 'function') return;
        setOrderFromLoadout(D.generateDefaultLoadout());
        state.focusKey = null;
        renderAll();
        toast('已填入推荐配置：5 单位 · 1 建筑 · 4 锦囊（骑士+学徒协同）');
    }

    function applyRandom() {
        if (!state.open || state.handoff) return;
        finishFlight();
        var D = dl();
        if (!D || typeof D.generateRandomLoadout !== 'function') return;
        setOrderFromLoadout(D.generateRandomLoadout());
        state.focusKey = null;
        renderAll();
        toast('已随机搭配 6+4 项 —— 不喜欢可以再摇一次');
    }

    function shakeTray() {
        if (!els.slots) return;
        els.slots.classList.remove('is-shake');
        // 触发重排以重播动画
        void els.slots.offsetWidth;
        els.slots.classList.add('is-shake');
        setTimeout(function () { if (els.slots) els.slots.classList.remove('is-shake'); }, 420);
    }

    function setTab(kind) {
        if (TAB_ORDER.indexOf(kind) === -1 || state.tab === kind) return;
        state.tab = kind;
        state.focusKey = null;
        renderTabs();
        var grid = els.grid;
        if (grid) grid.scrollTop = 0;
        renderLibrary();
    }

    /* ───────────────────────── 流程控制 ───────────────────────── */

    function seatFromGame(game, mode, options) {
        game = game || {};
        if (mode === 'online') {
            var pid = Number(options && options.playerId != null ? options.playerId : game.onlinePlayerId);
            return { online: true, playerId: pid === 2 ? 2 : 1 };
        }
        if (mode === 'ai') {
            var ai = Number(options && options.aiPlayerId != null ? options.aiPlayerId : game.aiPlayerId);
            if (ai !== 1 && ai !== 2) ai = 2;
            return { aiId: ai, humanId: ai === 1 ? 2 : 1 };
        }
        return {};
    }

    function showOverlay() {
        ensureDom();
        // 在线对局：房间已开局，必须完成 12 槽选卡（服务端在任一方提交后要求双方都提交），
        // 因此隐藏关闭/返回按钮并拦截 Esc，避免误关导致双方软锁；测试/root 可调 close() 强制关闭。
        const online = state.mode === 'online';
        if (els.close) els.close.style.display = online ? 'none' : '';
        if (els.cancel) els.cancel.style.display = online ? 'none' : '';
        if (els.root) {
            els.root.classList.add('is-open');
            els.root.setAttribute('aria-hidden', 'false');
        }
        try { document.body.classList.add('loadout-open'); } catch (_) { /* ignore */ }
        if (!state.escHandler) {
            state.escHandler = function (e) {
                if (!state.open) return;
                if (e.key === 'Escape') {
                    try { e.preventDefault(); } catch (_) { /* ignore */ }
                    cancelFlow();
                }
            };
            document.addEventListener('keydown', state.escHandler);
        }
    }

    function hideOverlay() {
        if (els.root) {
            els.root.classList.remove('is-open');
            els.root.setAttribute('aria-hidden', 'true');
        }
        try { document.body.classList.remove('loadout-open'); } catch (_) { /* ignore */ }
        if (state.escHandler) {
            try { document.removeEventListener('keydown', state.escHandler); } catch (_) { /* ignore */ }
            state.escHandler = null;
        }
    }

    function showHandoffFor(playerWhoFinished, nextPlayer) {
        finishFlight();
        state.handoff = true;
        state.picked[playerWhoFinished] = buildLoadout();
        if (els.toast) els.toast.classList.remove('is-show');
        if (els.shell) els.shell.style.display = 'none';
        if (els.handoff) els.handoff.hidden = false;
        if (els.handoffTitle) els.handoffTitle.textContent = (SEAT_NAMES[playerWhoFinished] || ('玩家 ' + playerWhoFinished)) + ' 已公开选卡';
        if (els.handoffText) {
            els.handoffText.innerHTML = '请把设备交给 <b>' + (SEAT_NAMES[nextPlayer] || ('玩家 ' + nextPlayer)) + '</b>。双方选卡公开，可查看' +
                (SEAT_NAMES[playerWhoFinished] || ('玩家 ' + playerWhoFinished)) + '选择了什么。';
        }
        if (els.handoffNextText) els.handoffNextText.textContent = (SEAT_NAMES[nextPlayer] || ('玩家 ' + nextPlayer)) + ' 开始选卡';
        // 交接时清理旧的交互节点
        if (els.slots) els.slots.innerHTML = '';
        if (els.grid) els.grid.innerHTML = '';
        if (els.tabs) els.tabs.innerHTML = '';
        try { if (els.handoffNext) els.handoffNext.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }

    function hideHandoff() {
        state.handoff = false;
        if (els.handoff) els.handoff.hidden = true;
        if (els.shell) els.shell.style.display = '';
    }

    function handoffNext() {
        if (!state.open || !state.handoff) return;
        hideHandoff();
        state.stageIndex = 1;
        state.playerId = state.stages[1] || 2;
        state.order = [];       // 玩家 2 从空卡槽开始；另一侧保留 P1 的选择
        state.tab = 'unit';
        state.focusKey = null;
        renderAll();
        try { if (els.close) els.close.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    }

    function handoffBack() {
        if (!state.open || !state.handoff) return;
        hideHandoff();
        state.stageIndex = 0;
        state.playerId = state.stages[0] || 1;
        setOrderFromLoadout(state.picked[state.playerId] || null);
        state.tab = 'unit';
        state.focusKey = null;
        renderAll();
    }

    function confirmCurrent() {
        if (!state.open || state.handoff) return false;
        var D = dl();
        if (!D) return false;
        var sel = buildLoadout();
        var v = D.validateLoadout(sel);
        if (!v.valid) {
            toast(v.errors && v.errors[0] ? v.errors[0] : '请选满6个单位/建筑和4个锦囊');
            shakeTray();
            return false;
        }
        // v3.1：孤立骑士学徒只是效率警告，不阻断；取消留在当前选卡，确认后才继续出征。
        var warnings = typeof D.getLoadoutWarnings === 'function' ? D.getLoadoutWarnings(sel) : [];
        if (warnings.length) {
            var confirmed = true;
            for (var wi = 0; wi < warnings.length; wi++) {
                if (warnings[wi].confirm === false) continue;
                var ask = (typeof window !== 'undefined' && typeof window.confirm === 'function') ? window.confirm(warnings[wi].message) : false;
                if (!ask) { confirmed = false; break; }
            }
            if (!confirmed) {
                toast('已取消出征，请调整选卡');
                return false;
            }
        }
        if (state.mode === 'online') {
            var myId = state.playerId === 2 ? 2 : 1;
            finishOnline(sel, myId);
            return true;
        }
        if (state.mode === 'ai') {
            var aiId = state.aiId === 1 ? 1 : 2;
            var humanId = aiId === 1 ? 2 : 1;
            var loadouts = {};
            loadouts[humanId] = sel;
            loadouts[aiId] = state.picked[aiId];
            var ok = D.writeStoredLoadouts(loadouts);
            finish({ cancelled: false, loadouts: loadouts, persisted: !!ok, mode: 'ai' });
            return true;
        }
        // 热座：P1 → 交接 → P2
        if (state.stageIndex === 0) {
            state.picked[1] = sel;
            state.handoff = true;
            handoffNext();
            return true;
        }
        state.picked[2] = sel;
        var both = { 1: state.picked[1] || null, 2: state.picked[2] };
        if (!both[1]) {
            // 理论上不会发生（P1 必须先确认）；兜底重新开始 P1
            state.stageIndex = 0; state.playerId = 1; showOverlay(); renderAll();
            toast('请先由玩家 1 完成选卡');
            return false;
        }
        var ok2 = D.writeStoredLoadouts(both);
        finish({ cancelled: false, loadouts: both, persisted: !!ok2, mode: 'hotseat' });
        return true;
    }

    function finishOnline(sel, myId) {
        var g = state.game;
        var sent = false;
        try {
            if (g && typeof g.submitOnlineLoadout === 'function') {
                sent = g.submitOnlineLoadout(sel, myId);
            }
        } catch (e) { console.warn('[Loadout] 在线提交选卡失败:', e && e.message); }
        if (!sent) {
            // 兜底：不经过 game 的直接 hook（root 可接 window.OnlineLoadoutHook）
            try {
                if (g && g.deploymentConfig) {
                    g.deploymentConfig.loadouts = g.deploymentConfig.loadouts || {};
                    g.deploymentConfig.loadouts[myId] = sel;
                }
                if (g && g.onlineBattle && g.onlineBattle.connected && typeof g.onlineBattle.sendIntent === 'function') {
                    g.onlineBattle.sendIntent({ type: 'setLoadout', loadout: sel });
                    sent = true;
                }
                if (typeof window !== 'undefined' && window.OnlineLoadoutHook && typeof window.OnlineLoadoutHook.onLocalLoadout === 'function') {
                    window.OnlineLoadoutHook.onLocalLoadout(g, sel, myId);
                    sent = true;
                }
            } catch (e) { console.warn('[Loadout] 在线选卡 hook 调用失败:', e && e.message); }
        }
        finish({ cancelled: false, loadouts: (function () { var o = {}; o[myId] = sel; return o; })(), online: true, playerId: myId, sent: !!sent, mode: 'online' });
    }

    function finish(result) {
        finishFlight();
        var resolve = state.promise;
        state.promise = null;
        state.open = false;
        state.handoff = false;
        hideHandoff();
        hideOverlay();
        state.picked = {};
        state.order = [];
        state.focusKey = null;
        state.forceClose = false;
        try { if (state.game && state.game._onlineLoadoutFlowShown !== undefined) { /* keep */ } } catch (_) { /* ignore */ }
        if (resolve) resolve(result || { cancelled: true });
    }

    function cancelFlow() {
        if (!state.open) return;
        if (state.mode === 'online' && !state.forceClose) {
            toast('在线对局需要先选好6个单位/建筑和4个锦囊');
            return;
        }
        var prev = state.prevModeDisplay;
        state.previousModeShow = prev;
        finish({ cancelled: true });
        // 取消选卡：回到模式选择页（在线模式下模式页原本就隐藏 → 不恢复）
        try {
            if (prev && prev !== 'none') {
                var ms = document.getElementById('mode-selection-screen');
                if (ms) ms.style.display = 'flex';
            }
        } catch (_) { /* ignore */ }
    }

    /**
     * 打开选卡界面。
     * @param {object} options { game, mode, playerId?, aiPlayerId?, onConfirm? }
     * @returns {Promise<{cancelled?:boolean, loadouts?:object, online?:boolean}>}
     */
    function open(options) {
        options = options || {};
        var D = dl();
        if (!D) {
            if (typeof console !== 'undefined') console.warn('[Loadout] DeploymentLoadout 未加载，无法选卡');
            return Promise.resolve({ cancelled: true, unavailable: true });
        }
        var mode = options.mode || 'hotseat';
        if (mode === 'ai_vs_ai') {
            // 双方 AI：自动公开选卡，不打开界面
            var auto = { 1: D.chooseAILoadout(1), 2: D.chooseAILoadout(2) };
            try { D.writeStoredLoadouts(auto); } catch (_) { /* ignore */ }
            return Promise.resolve({ cancelled: false, loadouts: auto, mode: 'ai_vs_ai', persisted: true });
        }
        if (!isBrowser()) return Promise.resolve({ cancelled: true, unavailable: true, headless: true });
        if (state.open) {
            // 已有选卡流程在跑：取消旧的，再开新的
            try { finish({ cancelled: true }); } catch (_) { /* ignore */ }
        }
        ensureDom();
        state.game = options.game || null;
        state.mode = (mode === 'online' || mode === 'ai') ? mode : 'hotseat';
        var seat = seatFromGame(state.game, state.mode, options);
        state.online = !!seat.online;
        state.aiId = seat.aiId || null;
        state.humanId = seat.humanId || null;
        state.picked = {};
        if (state.mode === 'ai') state.picked[state.aiId] = D.chooseAILoadout(state.aiId);
        state.order = [];
        state.tab = 'unit';
        state.focusKey = null;
        state.handoff = false;
        state.forceClose = false;
        state.stageIndex = 0;
        if (state.mode === 'hotseat') { state.stages = [1, 2]; state.playerId = 1; }
        else { state.stages = [seat.playerId || seat.humanId || 1]; state.playerId = state.stages[0]; }

        var ms = document.getElementById('mode-selection-screen');
        state.prevModeDisplay = ms ? ms.style.display : null;
        if (ms) ms.style.display = 'none';

        return new Promise(function (resolve) {
            state.promise = resolve;
            state.open = true;
            hideHandoff();
            showOverlay();
            renderAll();
        });
    }

    function close() {
        if (!state.open) return;
        state.forceClose = true;
        try { cancelFlow(); } finally { state.forceClose = false; }
    }

    window.LoadoutSelection = {
        open: open,
        syncOnline: syncOnline,
        close: close,
        isOpen: function () { return state.open; },
        confirmCurrent: confirmCurrent,
        toggle: toggle,
        removeItem: removeItem,
        setTab: setTab,
        applyRecommend: applyRecommend,
        applyRandom: applyRandom,
        clearSelection: clearSelection,
        getSelection: buildLoadout,
        getTotal: total,
        getState: function () {
            return {
                open: state.open, mode: state.mode, playerId: state.playerId,
                stageIndex: state.stageIndex, handoff: state.handoff,
                tab: state.tab, order: state.order.map(function (x) { return { kind: x.kind, id: x.id }; }),
                loadout: buildLoadout(),
                flightActive: !!state.flightActive, flightCount: flight ? 1 : 0, flightSeq: state.flightSeq || 0
            };
        }
    };
})();
