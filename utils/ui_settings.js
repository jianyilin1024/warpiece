/**
 * ui_settings.js — 设置面板（2026-12-20）
 *
 * 取代旧左下角“主题药丸”：左下角改为一个“设置”按钮，面板内统一提供：
 *  - 战争迷雾开关（热座/人机本地对局实时生效；默认开启；联机对局由服务器权威控制，不可本地改）
 *  - 界面主题（当前 / 羊皮纸 / 暗金 / 像素 / 玻璃）
 *  - 显示：高度数字、等高边缘、格线、紧凑模式
 *  - 恢复默认设置
 *
 * 偏好持久化：localStorage['wp.settings.v1']（主题仍走 wp.uiTheme；紧凑模式仍走 wp.compactMode）
 * 游戏页启动完成后由 game.initializeGame → UISettings.onGameReady(game) 应用显示偏好与新局迷雾偏好；
 * 读档/刷新恢复时迷雾使用存档里的 fogEnabled，不覆盖已恢复状态。
 * 服务端权威/无真实 DOM 环境安全跳过。
 */
(function () {
    'use strict';

    var PREFS_KEY = 'wp.settings.v1';
    var DEFAULTS = { fogEnabled: true, heightNumbers: false, heightEdges: true, gridLines: true, compact: false };
    var THEME_FALLBACK = [
        { id: 'current', label: '当前' },
        { id: 'parchment', label: 'A 羊皮纸' },
        { id: 'obsidian', label: 'B 暗金' },
        { id: 'retro', label: 'C 像素' },
        { id: 'glass', label: 'D 玻璃' }
    ];
    var mounted = false;
    var panelOpen = false;

    function isRealBrowser() {
        try {
            return typeof window !== 'undefined' && typeof document !== 'undefined' &&
                document.defaultView === window && !!(window.navigator && window.navigator.userAgent !== 'warpiece-authoritative');
        } catch (_) { return false; }
    }

    function readPrefs() {
        var out = Object.assign({}, DEFAULTS);
        try {
            var raw = window.localStorage.getItem(PREFS_KEY);
            if (raw) {
                var p = JSON.parse(raw);
                if (p && typeof p === 'object') {
                    if (typeof p.fogEnabled === 'boolean') out.fogEnabled = p.fogEnabled;
                    if (typeof p.heightNumbers === 'boolean') out.heightNumbers = p.heightNumbers;
                    if (typeof p.heightEdges === 'boolean') out.heightEdges = p.heightEdges;
                    if (typeof p.gridLines === 'boolean') out.gridLines = p.gridLines;
                    if (typeof p.compact === 'boolean') out.compact = p.compact;
                }
            }
        } catch (_) { /* 隐私模式/坏数据回退默认 */ }
        return out;
    }

    function writePrefs(patch) {
        var next = Object.assign(readPrefs(), patch || {});
        try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch (_) { /* ignore */ }
        return next;
    }

    function getGame() {
        // index.html 底部用 `const game = new WarPieceGame()`（全局词法绑定，不在 window 上）；
        // 必须用 typeof game 取这个绑定，否则设置里的迷雾/高度数字等无法实时作用到对局。
        try {
            if (typeof game !== 'undefined' && game && typeof game === 'object') return game;
        } catch (_) { /* 无 game 绑定 */ }
        try {
            if (typeof window !== 'undefined' && window.game && typeof window.game === 'object') return window.game;
        } catch (_) { /* ignore */ }
        return null;
    }

    function isOnlineGame(g) {
        return !!(g && (g.isOnlineMode || g.authorityMode));
    }

    function isGameOver(g) {
        return !!(g && (g.gameActive === false || g.isGameOver === true));
    }

    /** 实际应用到本地对局迷雾（不会在在线/服务端/已结束对局上误操作）。 */
    function applyFogToGame(g, enabled) {
        if (!g || !g.fogOfWarManager || isOnlineGame(g) || g.isServerMode || isGameOver(g)) return false;
        var fog = g.fogOfWarManager;
        if (enabled) {
            if (typeof fog.enableFog === 'function') fog.enableFog();
            else fog.fogEnabled = true;
            if (typeof fog.updateFog === 'function') fog.updateFog();
        } else {
            if (typeof fog.disableFog === 'function') fog.disableFog();
            else {
                fog.fogEnabled = false;
                if (typeof fog.clearFog === 'function') fog.clearFog();
            }
            // 关雾后立即刷新棋子/建筑可见性，避免残留 fog-hidden
            try {
                if (g.displayManager && typeof g.displayManager.applyFogVisibility === 'function') g.displayManager.applyFogVisibility();
            } catch (_) { /* ignore */ }
        }
        return true;
    }

    function applyDisplayToGame(g, prefs) {
        if (!g || !g.gridManager) return;
        var gm = g.gridManager;
        try {
            if (typeof gm.setHeightEdgesVisible === 'function') gm.setHeightEdgesVisible(prefs.heightEdges !== false);
            if (typeof gm.setGridLinesVisible === 'function') gm.setGridLinesVisible(prefs.gridLines !== false);
            if (typeof gm.setHeightNumbersVisible === 'function') gm.setHeightNumbersVisible(prefs.heightNumbers === true);
        } catch (e) { console.warn('[Settings] 应用显示设置失败:', e && e.message); }
    }

    /** 游戏初始化完成（新局/读档/刷新恢复）后调用：应用显示偏好；新局应用迷雾偏好；读档保留存档迷雾。 */
    function onGameReady(g) {
        if (!isRealBrowser() || !g) return;
        var prefs = readPrefs();
        applyDisplayToGame(g, prefs);
        if (!g.loadedFromSave && !isOnlineGame(g) && !g.isServerMode) {
            applyFogToGame(g, prefs.fogEnabled);
        }
        try { if (window.LocalAutoResume && typeof window.LocalAutoResume.requestSave === 'function') window.LocalAutoResume.requestSave(g, 'settings-ready', 120); } catch (_) { /* ignore */ }
        sync();
    }

    function buildThemeButtons() {
        var wrap = document.getElementById('settings-theme-grid');
        if (!wrap) return;
        var themes = (window.UITheme && typeof window.UITheme.list === 'function') ? window.UITheme.list() : THEME_FALLBACK;
        if (!themes || !themes.length) themes = THEME_FALLBACK;
        var html = '';
        for (var i = 0; i < themes.length; i++) {
            html += '<button type="button" class="settings-theme-btn" data-theme="' + String(themes[i].id).replace(/"/g, '&quot;') + '" aria-pressed="false">' + String(themes[i].label) + '</button>';
        }
        wrap.innerHTML = html;
    }

    function mount() {
        if (!isRealBrowser() || mounted) return;
        if (document.getElementById('ui-settings-toggle')) { mounted = true; return; }
        mounted = true;

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'ui-settings-toggle';
        btn.className = 'ui-settings-toggle';
        btn.title = '设置（主题 / 战争迷雾 / 显示样式）';
        btn.setAttribute('aria-label', '打开设置');
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-controls', 'ui-settings-panel');
        btn.innerHTML = '<span class="ui-settings-gear" aria-hidden="true">⚙</span><span class="ui-settings-label">设置</span>';

        var panel = document.createElement('aside');
        panel.id = 'ui-settings-panel';
        panel.className = 'ui-settings-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', '设置');
        panel.setAttribute('aria-hidden', 'true');
        panel.innerHTML =
            '<div class="settings-head">' +
                '<div><div class="settings-title">设置</div><div class="settings-subtitle">主题 · 战争迷雾 · 显示</div></div>' +
                '<button type="button" class="settings-close" id="ui-settings-close" aria-label="关闭设置" title="关闭设置">×</button>' +
            '</div>' +
            '<div class="settings-body">' +
                '<section class="settings-section" aria-labelledby="settings-sec-fog">' +
                    '<h4 class="settings-section-title" id="settings-sec-fog">对局</h4>' +
                    '<label class="settings-check-row" for="setting-fog-enabled">' +
                        '<span class="settings-check-text"><span class="settings-name">战争迷雾</span><span class="settings-desc">关闭后全图可见；默认开启，可在对局中随时切换</span></span>' +
                        '<input type="checkbox" id="setting-fog-enabled" class="settings-checkbox">' +
                    '</label>' +
                    '<div class="settings-hint" id="setting-fog-hint"></div>' +
                '</section>' +
                '<section class="settings-section" aria-labelledby="settings-sec-theme">' +
                    '<h4 class="settings-section-title" id="settings-sec-theme">界面主题</h4>' +
                    '<div class="settings-theme-grid" id="settings-theme-grid" role="group" aria-label="界面主题"></div>' +
                    '<div class="settings-hint">Alt+T 可循环切换主题</div>' +
                '</section>' +
                '<section class="settings-section" aria-labelledby="settings-sec-display">' +
                    '<h4 class="settings-section-title" id="settings-sec-display">显示</h4>' +
                    '<label class="settings-check-row" for="setting-height-numbers">' +
                        '<span class="settings-check-text"><span class="settings-name">高度数字</span><span class="settings-desc">在每格右下角用小号数字标出高度</span></span>' +
                        '<input type="checkbox" id="setting-height-numbers" class="settings-checkbox">' +
                    '</label>' +
                    '<label class="settings-check-row" for="setting-height-edges">' +
                        '<span class="settings-check-text"><span class="settings-name">等高边缘</span><span class="settings-desc">高差边界亮/暗边（固定 3px）</span></span>' +
                        '<input type="checkbox" id="setting-height-edges" class="settings-checkbox">' +
                    '</label>' +
                    '<label class="settings-check-row" for="setting-grid-lines">' +
                        '<span class="settings-check-text"><span class="settings-name">格线</span><span class="settings-desc">相邻格子的细深色分隔线</span></span>' +
                        '<input type="checkbox" id="setting-grid-lines" class="settings-checkbox">' +
                    '</label>' +
                    '<label class="settings-check-row" for="setting-compact">' +
                        '<span class="settings-check-text"><span class="settings-name">紧凑模式</span><span class="settings-desc">收紧面板间距，让地图更大（H 键切换）</span></span>' +
                        '<input type="checkbox" id="setting-compact" class="settings-checkbox">' +
                    '</label>' +
                    '<div class="settings-hint">显示设置会跨对局保留；Shift+H 仍可快速打开顶部的显示样式小面板。</div>' +
                '</section>' +
            '</div>' +
            '<div class="settings-foot">' +
                '<button type="button" class="settings-reset" id="ui-settings-reset">恢复默认设置</button>' +
                '<span class="settings-foot-hint">Esc / 点击面板外关闭</span>' +
            '</div>';
        document.body.appendChild(btn);
        document.body.appendChild(panel);
        buildThemeButtons();

        // 主题
        panel.addEventListener('click', function (e) {
            var tb = e.target && e.target.closest ? e.target.closest('.settings-theme-btn') : null;
            if (tb) {
                var id = tb.getAttribute('data-theme');
                if (id && window.UITheme && typeof window.UITheme.set === 'function') {
                    window.UITheme.set(id);
                    sync();
                }
                return;
            }
            if (e.target && e.target.closest && e.target.closest('#ui-settings-close')) { close(); return; }
            if (e.target && e.target.closest && e.target.closest('#ui-settings-reset')) {
                resetDefaults();
            }
        });
        panel.addEventListener('change', function (e) {
            var el = e.target;
            if (!el || !el.id) return;
            if (el.id === 'setting-fog-enabled') {
                var enabled = !!el.checked;
                writePrefs({ fogEnabled: enabled });
                var g = getGame();
                if (g && !isOnlineGame(g) && !g.isServerMode) {
                    applyFogToGame(g, enabled);
                    if (window.LocalAutoResume && typeof window.LocalAutoResume.requestSave === 'function') {
                        try { window.LocalAutoResume.requestSave(g, 'fog-setting', 60); } catch (_) { /* ignore */ }
                    }
                }
                sync();
                return;
            }
            if (el.id === 'setting-height-numbers' || el.id === 'setting-height-edges' || el.id === 'setting-grid-lines') {
                var patch = {};
                if (el.id === 'setting-height-numbers') patch.heightNumbers = !!el.checked;
                if (el.id === 'setting-height-edges') patch.heightEdges = !!el.checked;
                if (el.id === 'setting-grid-lines') patch.gridLines = !!el.checked;
                var prefs = writePrefs(patch);
                var gm = getGame() && getGame().gridManager;
                if (gm) {
                    try {
                        if (patch.heightNumbers !== undefined && typeof gm.setHeightNumbersVisible === 'function') gm.setHeightNumbersVisible(patch.heightNumbers);
                        if (patch.heightEdges !== undefined && typeof gm.setHeightEdgesVisible === 'function') gm.setHeightEdgesVisible(patch.heightEdges);
                        if (patch.gridLines !== undefined && typeof gm.setGridLinesVisible === 'function') gm.setGridLinesVisible(patch.gridLines);
                    } catch (_) { /* ignore */ }
                }
                sync();
                return;
            }
            if (el.id === 'setting-compact') {
                if (window.CompactMode && typeof window.CompactMode.set === 'function') window.CompactMode.set(!!el.checked, { silent: true });
                writePrefs({ compact: !!el.checked });
                sync();
            }
        });
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            toggle();
        });
        document.addEventListener('click', function (e) {
            if (!panelOpen) return;
            if (panel.contains(e.target) || btn.contains(e.target)) return;
            close();
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && panelOpen) {
                close();
                // 避免 Esc 同时触发游戏内取消选择/关闭其它面板（设置优先级最高）
                e.stopPropagation();
            }
        }, true);
        // 与 Shift+H 显示样式小面板、H 紧凑模式同步
        ['toggle-height-edges', 'toggle-grid-lines', 'toggle-height-numbers'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.addEventListener('change', function () { setTimeout(sync, 0); });
        });
        window.addEventListener('compact:change', function () { sync(); });
        window.addEventListener('storage', function (e) {
            if (!e || e.key === PREFS_KEY || e.key === 'wp.uiTheme' || e.key === 'wp.compactMode') sync();
        });
        sync();
    }

    function open() {
        if (!isRealBrowser()) return;
        if (!mounted) mount();
        var panel = document.getElementById('ui-settings-panel');
        var btn = document.getElementById('ui-settings-toggle');
        if (!panel) return;
        panelOpen = true;
        panel.classList.add('open');
        panel.setAttribute('aria-hidden', 'false');
        if (btn) { btn.classList.add('active'); btn.setAttribute('aria-expanded', 'true'); }
        sync();
    }

    function close() {
        if (!isRealBrowser()) return;
        var panel = document.getElementById('ui-settings-panel');
        var btn = document.getElementById('ui-settings-toggle');
        panelOpen = false;
        if (panel) { panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true'); }
        if (btn) { btn.classList.remove('active'); btn.setAttribute('aria-expanded', 'false'); }
    }

    function toggle() { if (panelOpen) close(); else open(); }

    function resetDefaults() {
        var prefs = writePrefs(Object.assign({}, DEFAULTS));
        try { if (window.UITheme && typeof window.UITheme.set === 'function') window.UITheme.set('parchment'); } catch (_) { /* ignore */ }
        try { if (window.CompactMode && typeof window.CompactMode.set === 'function') window.CompactMode.set(false, { silent: true }); } catch (_) { /* ignore */ }
        var g = getGame();
        if (g) {
            applyDisplayToGame(g, prefs);
            if (!isOnlineGame(g) && !g.isServerMode && !isGameOver(g)) {
                applyFogToGame(g, prefs.fogEnabled);
                if (window.LocalAutoResume && typeof window.LocalAutoResume.requestSave === 'function') {
                    try { window.LocalAutoResume.requestSave(g, 'settings-reset', 60); } catch (_) { /* ignore */ }
                }
            }
        }
        sync();
    }

    /** 把偏好/当前对局状态同步到设置面板控件。 */
    function sync() {
        if (!isRealBrowser()) return;
        var panel = document.getElementById('ui-settings-panel');
        if (!panel) return;
        var prefs = readPrefs();
        var g = getGame();

        // 主题
        var activeTheme = (window.UITheme && typeof window.UITheme.get === 'function') ? window.UITheme.get() : 'parchment';
        var tbtns = panel.querySelectorAll('.settings-theme-btn');
        for (var t = 0; t < tbtns.length; t++) {
            var on = tbtns[t].getAttribute('data-theme') === activeTheme;
            tbtns[t].classList.toggle('active', on);
            tbtns[t].setAttribute('aria-pressed', on ? 'true' : 'false');
        }

        // 迷雾
        var fogEl = document.getElementById('setting-fog-enabled');
        var fogHint = document.getElementById('setting-fog-hint');
        if (fogEl) {
            if (g && isOnlineGame(g)) {
                fogEl.disabled = true;
                fogEl.checked = !!(g.fogOfWarManager && g.fogOfWarManager.fogEnabled);
                if (fogHint) fogHint.textContent = '联机对局由服务器权威控制，本地不可切换；当前：' + (fogEl.checked ? '开启' : '关闭') + '。';
            } else if (g && g.fogOfWarManager && g.gameActive !== false) {
                fogEl.disabled = false;
                // 读档/刷新后以对局实际状态为准，避免偏好与存档不一致
                fogEl.checked = !!g.fogOfWarManager.fogEnabled;
                if (fogHint) fogHint.textContent = '当前对局即时生效；关闭后全图可见，仍可用设置重新开启。热座/人机默认开启。';
            } else {
                fogEl.disabled = false;
                fogEl.checked = prefs.fogEnabled;
                if (fogHint) fogHint.textContent = '默认开启；进入热座/人机对局时生效，可在对局中随时切换（联机对局由服务器控制）。';
            }
        }

        // 显示开关：对局中以实际管理器为准（可能被 Shift+H 小面板改过），否则用偏好
        var gm = g && g.gridManager;
        var nums = document.getElementById('setting-height-numbers');
        var edges = document.getElementById('setting-height-edges');
        var grids = document.getElementById('setting-grid-lines');
        if (nums) nums.checked = gm && typeof gm.heightDisplayActive === 'boolean' ? !!gm.heightDisplayActive : !!prefs.heightNumbers;
        if (edges) edges.checked = gm && gm.showHeightEdges !== undefined ? gm.showHeightEdges !== false : prefs.heightEdges !== false;
        if (grids) grids.checked = gm && gm.showGridLines !== undefined ? gm.showGridLines !== false : prefs.gridLines !== false;

        // 紧凑
        var compact = document.getElementById('setting-compact');
        if (compact) compact.checked = (window.CompactMode && typeof window.CompactMode.isOn === 'function') ? !!window.CompactMode.isOn() : !!prefs.compact;
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
    else mount();

    window.UISettings = {
        open: open,
        close: close,
        toggle: toggle,
        sync: sync,
        onGameReady: onGameReady,
        getPrefs: readPrefs,
        applyFogToGame: applyFogToGame,
        applyDisplayToGame: applyDisplayToGame,
        isOpen: function () { return panelOpen; },
        mount: mount
    };
})();
