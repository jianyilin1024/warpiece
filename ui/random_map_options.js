/**
 * random_map_options.js — 随机地图设置面板（2026-12-20）
 *
 * 出现时机：未读取存档/地图、进入“开始新游戏”的模式选择页（热座/人机）。
 *  - 地图长宽（10~72 × 10~48，默认 50×30；最小值跟随 TerrainGenerator.SIZE_LIMITS）
 *  - 可拖拽的地形权重：多水体 / 多平原 / 多高原 / 多山地，四项合计恒为 100%；
 *    拖动任意一项时其余三项按比例自动重分配（避免“拖一个总数就变了”的困惑）；
 *  - 均匀型：0~100，越高地形越分散、越不扎堆（不参与四项 100% 合计）；
 *  - 预设按钮：经典山地（默认，对齐经典山地1的分布）/ 多水体 / 多平原 / 多高原 / 多山地 / 均匀型。
 *
 * 读取：game.startGame() 调 window.RandomMapOptions.get() 拿 {width,height,weights,seed}，
 * 传给 GridManager.renderGrid → TerrainGenerator.generate。
 * 服务端权威沙箱无真实 DOM，不加载本脚本文档；本脚本只在浏览器运行。
 */
(function () {
    'use strict';

    var WEIGHT_KEYS = ['water', 'plains', 'highlands', 'mountains'];
    var WEIGHT_LABELS = { water: '多水体', plains: '多平原', highlands: '多高原', mountains: '多山地' };
    var WEIGHT_DESCS = {
        water: '低洼水域更多', plains: '平坦平原更多', highlands: '高地/丘陵更多', mountains: '山地更多'
    };

    function isRealBrowser() {
        try {
            return typeof window !== 'undefined' && typeof document !== 'undefined' &&
                document.defaultView === window && !!(window.navigator && window.navigator.userAgent !== 'warpiece-authoritative');
        } catch (_) { return false; }
    }

    function clampInt(v, min, max) {
        v = Math.round(Number(v));
        if (!Number.isFinite(v)) v = min;
        return Math.max(min, Math.min(max, v));
    }

    var TG = (typeof TerrainGenerator !== 'undefined') ? TerrainGenerator : null;
    var LIMITS = (TG && TG.SIZE_LIMITS) || { minWidth: 10, maxWidth: 72, minHeight: 10, maxHeight: 48, defaultWidth: 50, defaultHeight: 30 };
    var DEFAULT_WEIGHTS = (TG && TG.DEFAULT_WEIGHTS) || { water: 8, plains: 82, highlands: 1, mountains: 9, uniform: 35 };
    var PRESETS = (TG && TG.PRESETS) || {};

    var state = null;

    function freshState() {
        var w = {};
        for (var i = 0; i < WEIGHT_KEYS.length; i++) {
            var k = WEIGHT_KEYS[i];
            w[k] = Math.round(Number(DEFAULT_WEIGHTS[k]) || 0);
        }
        // 保证 UI 初始四项合计 100
        normalizeFour(w, 'plains');
        return {
            width: LIMITS.defaultWidth,
            height: LIMITS.defaultHeight,
            weights: w,
            uniform: clampInt(DEFAULT_WEIGHTS.uniform != null ? DEFAULT_WEIGHTS.uniform : 35, 0, 100),
            seed: Math.floor(Math.random() * 1000000000),
            preset: 'classic'
        };
    }

    /** 四项合计强制为 100（以基准项吸收舍入差；极端输入用 largest remainder）。 */
    function normalizeFour(w, anchor) {
        var total = 0;
        for (var i = 0; i < WEIGHT_KEYS.length; i++) {
            var k = WEIGHT_KEYS[i];
            w[k] = clampInt(w[k], 0, 100);
            total += w[k];
        }
        if (total === 100) return w;
        if (total === 0) {
            for (var j = 0; j < WEIGHT_KEYS.length; j++) w[WEIGHT_KEYS[j]] = WEIGHT_DEFAULT(WEIGHT_KEYS[j]);
            return w;
        }
        // 按比例缩放到 100
        var floors = [], used = 0;
        for (var m = 0; m < WEIGHT_KEYS.length; m++) {
            var kk = WEIGHT_KEYS[m];
            var raw = w[kk] * 100 / total;
            var fl = Math.floor(raw);
            floors.push({ k: kk, fl: fl, frac: raw - fl });
            used += fl;
        }
        floors.sort(function (a, b) { return b.frac - a.frac; });
        for (var n = 0; n < 100 - used; n++) floors[n % floors.length].fl++;
        for (var p = 0; p < floors.length; p++) w[floors[p].k] = floors[p].fl;
        return w;
    }
    function WEIGHT_DEFAULT(k) {
        return Math.round(Number(DEFAULT_WEIGHTS[k]) || 0);
    }

    function escapeAttr(s) {
        return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }

    function buildPanel() {
        var panel = document.getElementById('random-map-panel');
        if (!panel || panel._rmpBuilt) return panel;
        panel._rmpBuilt = true;
        var presetHtml = '';
        var order = ['classic', 'water', 'plains', 'highlands', 'mountains', 'uniform'];
        for (var i = 0; i < order.length; i++) {
            var p = PRESETS[order[i]];
            if (!p) continue;
            presetHtml += '<button type="button" class="rmp-preset" data-preset="' + order[i] + '">' + escapeAttr(p.label || order[i]) + '</button>';
        }
        var weightHtml = '';
        for (var j = 0; j < WEIGHT_KEYS.length; j++) {
            var k = WEIGHT_KEYS[j];
            weightHtml += '<div class="rmp-weight-row">' +
                '<label class="rmp-weight-label" for="random-map-weight-' + k + '" title="' + escapeAttr(WEIGHT_DESCS[k]) + '">' +
                    '<span class="rmp-weight-name">' + WEIGHT_LABELS[k] + '</span>' +
                    '<output class="rmp-weight-value" data-weight-value="' + k + '">0%</output>' +
                '</label>' +
                '<input type="range" id="random-map-weight-' + k + '" class="rmp-range rmp-weight" data-weight="' + k + '" min="0" max="100" step="1" value="0" aria-label="' + WEIGHT_LABELS[k] + '权重">' +
            '</div>';
        }
        panel.innerHTML =
            '<div class="rmp-head">' +
                '<div class="rmp-head-main"><span class="rmp-title">随机地图设置</span><span class="rmp-badge">未读取存档 / 地图</span></div>' +
                '<span class="rmp-sub">拖动权重，决定这片土地的模样</span>' +
            '</div>' +
            '<div class="rmp-size-row">' +
                '<label class="rmp-size-item" for="random-map-width"><span>地图宽度</span>' +
                    '<input type="range" id="random-map-width" class="rmp-range" min="' + LIMITS.minWidth + '" max="' + LIMITS.maxWidth + '" step="1" value="' + LIMITS.defaultWidth + '">' +
                    '<output id="random-map-width-value">' + LIMITS.defaultWidth + '</output><span class="rmp-unit">格</span></label>' +
                '<label class="rmp-size-item" for="random-map-height"><span>地图高度</span>' +
                    '<input type="range" id="random-map-height" class="rmp-range" min="' + LIMITS.minHeight + '" max="' + LIMITS.maxHeight + '" step="1" value="' + LIMITS.defaultHeight + '">' +
                    '<output id="random-map-height-value">' + LIMITS.defaultHeight + '</output><span class="rmp-unit">格</span></label>' +
            '</div>' +
            '<div class="rmp-presets" id="random-map-presets" role="group" aria-label="地形风格预设">' + presetHtml + '</div>' +
            '<div class="rmp-weights">' + weightHtml +
                '<div class="rmp-weight-row rmp-uniform-row">' +
                    '<label class="rmp-weight-label" for="random-map-uniform"><span class="rmp-weight-name">均匀型</span><span class="rmp-weight-hint">越高越分散、不扎堆</span><output class="rmp-weight-value" id="random-map-uniform-value">0</output></label>' +
                    '<input type="range" id="random-map-uniform" class="rmp-range" min="0" max="100" step="1" value="35" aria-label="均匀型权重">' +
                '</div>' +
            '</div>' +
            '<div class="rmp-summary" id="random-map-summary"></div>' +
            '<div class="rmp-hint">权重四项合计恒为 100%；拖动任一项时其余三项自动重分配。未读取存档/地图的新对局按此生成；经典预设以平原为主（参照「经典山地1」），不会大量堆出高平原。</div>';

        panel.addEventListener('input', function (e) {
            var t = e.target;
            if (!t) return;
            if (t.id === 'random-map-width' || t.id === 'random-map-height') {
                if (t.id === 'random-map-width') state.width = clampInt(t.value, LIMITS.minWidth, LIMITS.maxWidth);
                else state.height = clampInt(t.value, LIMITS.minHeight, LIMITS.maxHeight);
                render();
                return;
            }
            if (t.classList && t.classList.contains('rmp-weight')) {
                var key = t.getAttribute('data-weight');
                if (WEIGHT_KEYS.indexOf(key) < 0) return;
                state.weights = rebalanceOtherWeights(state.weights, key, clampInt(t.value, 0, 100));
                state.preset = null;
                render();
                return;
            }
            if (t.id === 'random-map-uniform') {
                state.uniform = clampInt(t.value, 0, 100);
                state.preset = null;
                render();
            }
        });
        panel.addEventListener('click', function (e) {
            var b = e.target && e.target.closest ? e.target.closest('.rmp-preset') : null;
            if (!b) return;
            var name = b.getAttribute('data-preset');
            applyPreset(name);
        });
        return panel;
    }

    /** 拖动一项到 val，其余三项按当前比例重分配，使四项之和保持 100。 */
    function rebalanceOtherWeights(prev, key, val) {
        val = clampInt(val, 0, 100);
        var others = WEIGHT_KEYS.filter(function (k) { return k !== key; });
        var remain = 100 - val;
        var out = {};
        out[key] = val;
        var oldSum = 0;
        for (var i = 0; i < others.length; i++) oldSum += Math.max(0, Number(prev[others[i]]) || 0);
        if (oldSum <= 0) {
            var base = Math.floor(remain / others.length), extra = remain - base * others.length;
            for (var j = 0; j < others.length; j++) out[others[j]] = base + (j < extra ? 1 : 0);
            return out;
        }
        var rows = [], used = 0;
        for (var n = 0; n < others.length; n++) {
            var k = others[n];
            var raw = Math.max(0, Number(prev[k]) || 0) * remain / oldSum;
            var fl = Math.floor(raw);
            rows.push({ k: k, fl: fl, frac: raw - fl });
            used += fl;
        }
        var left = remain - used;
        rows.sort(function (a, b) { return b.frac - a.frac; });
        for (var m = 0; m < left; m++) rows[m % rows.length].fl++;
        for (var p = 0; p < rows.length; p++) out[rows[p].k] = rows[p].fl;
        return out;
    }

    function applyPreset(name) {
        var preset = PRESETS[name] || PRESETS.classic;
        if (!preset) return;
        var w = {};
        for (var i = 0; i < WEIGHT_KEYS.length; i++) {
            var k = WEIGHT_KEYS[i];
            w[k] = clampInt(preset.weights[k], 0, 100);
        }
        normalizeFour(w, 'plains');
        state.weights = w;
        state.uniform = clampInt(preset.weights.uniform, 0, 100);
        state.preset = PRESETS[name] ? name : 'classic';
        render();
    }

    function render() {
        var panel = document.getElementById('random-map-panel');
        if (!panel || !state) return;
        var widthEl = document.getElementById('random-map-width');
        var heightEl = document.getElementById('random-map-height');
        if (widthEl) widthEl.value = String(state.width);
        if (heightEl) heightEl.value = String(state.height);
        var wOut = document.getElementById('random-map-width-value');
        var hOut = document.getElementById('random-map-height-value');
        if (wOut) wOut.textContent = String(state.width);
        if (hOut) hOut.textContent = String(state.height);
        for (var i = 0; i < WEIGHT_KEYS.length; i++) {
            var k = WEIGHT_KEYS[i];
            var el = document.getElementById('random-map-weight-' + k);
            if (el) el.value = String(state.weights[k]);
            var out = panel.querySelector('[data-weight-value="' + k + '"]');
            if (out) out.textContent = state.weights[k] + '%';
        }
        var uni = document.getElementById('random-map-uniform');
        if (uni) uni.value = String(state.uniform);
        var uniOut = document.getElementById('random-map-uniform-value');
        if (uniOut) uniOut.textContent = String(state.uniform);
        var btns = panel.querySelectorAll('.rmp-preset');
        for (var b = 0; b < btns.length; b++) {
            var active = btns[b].getAttribute('data-preset') === state.preset;
            btns[b].classList.toggle('active', active);
            btns[b].setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        var summary = document.getElementById('random-map-summary');
        if (summary) {
            var presetLabel = state.preset && PRESETS[state.preset] ? PRESETS[state.preset].label : '自定义权重';
            summary.textContent = state.width + ' × ' + state.height + ' 格 · ' + presetLabel + ' · 水 ' + state.weights.water + ' / 平原 ' + state.weights.plains + ' / 高原 ' + state.weights.highlands + ' / 山地 ' + state.weights.mountains + ' · 均匀 ' + state.uniform;
        }
    }

    function getOptions() {
        if (!state) state = freshState();
        // 每次新开局取一个新种子；刷新由本机自动续玩恢复完整网格，不重新生成
        state.seed = Math.floor(Math.random() * 1000000000);
        return {
            width: clampInt(state.width, LIMITS.minWidth, LIMITS.maxWidth),
            height: clampInt(state.height, LIMITS.minHeight, LIMITS.maxHeight),
            weights: {
                water: state.weights.water,
                plains: state.weights.plains,
                highlands: state.weights.highlands,
                mountains: state.weights.mountains,
                uniform: state.uniform
            },
            seed: state.seed
        };
    }

    function init() {
        if (!isRealBrowser()) return;
        state = freshState();
        buildPanel();
        render();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();

    function getState() { return state ? JSON.parse(JSON.stringify(state)) : null; }

    window.RandomMapOptions = {
        get: getOptions,
        getState: getState,
        setSize: function (width, height) {
            if (!state) init();
            state.width = clampInt(width, LIMITS.minWidth, LIMITS.maxWidth);
            state.height = clampInt(height, LIMITS.minHeight, LIMITS.maxHeight);
            state.preset = null;
            render();
            return getState();
        },
        setWeights: function (weights) {
            if (!state) init();
            var w = {};
            for (var i = 0; i < WEIGHT_KEYS.length; i++) {
                var k = WEIGHT_KEYS[i];
                w[k] = clampInt(weights && weights[k] != null ? weights[k] : state.weights[k], 0, 100);
            }
            normalizeFour(w, 'plains');
            state.weights = w;
            state.uniform = weights && weights.uniform != null ? clampInt(weights.uniform, 0, 100) : state.uniform;
            state.preset = null;
            render();
            return getState();
        },
        setUniform: function (v) { if (!state) init(); state.uniform = clampInt(v, 0, 100); state.preset = null; render(); return getState(); },
        applyPreset: function (name) { if (!state) init(); applyPreset(name); return getState(); },
        reset: function () { state = freshState(); render(); return getState(); },
        presets: PRESETS,
        limits: LIMITS
    };
})();
