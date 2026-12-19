/**
 * compact_mode.js — 紧凑模式（H 键 / 顶栏「紧凑」按钮切换）
 *
 * - 开启后 html.compact-mode；样式在 styles/compact.css，收紧顶栏、左右面板、
 *   单位信息、建筑/卡牌/状态区与面板间距，让地图获得更多空间。
 * - 轻量：仅切 class + localStorage + toast，不依赖游戏对象，布阵/战斗都可用。
 * - 服务端权威沙箱没有真实 DOM，init 直接跳过，不挂任何定时器。
 */
(function () {
    'use strict';

    var KEY = 'wp.compactMode';
    var root = document.documentElement;
    var toastTimer = null;

    function isRealDom() {
        try {
            return typeof window !== 'undefined' && typeof document !== 'undefined' &&
                document.defaultView === window && !!document.body &&
                !(window.navigator && window.navigator.userAgent === 'warpiece-authoritative');
        } catch (_) { return false; }
    }

    function isOn() {
        return root.classList.contains('compact-mode');
    }

    function readPreference() {
        try { return window.localStorage.getItem(KEY) === '1'; } catch (_) { return false; }
    }

    function savePreference(on) {
        try { window.localStorage.setItem(KEY, on ? '1' : '0'); } catch (_) { /* 隐私模式忽略 */ }
    }

    function updateButton() {
        var btn = document.getElementById('compact-toggle-button');
        if (!btn) return;
        var on = isOn();
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.title = on ? '紧凑模式：开（按 H 关闭）' : '紧凑模式：关（按 H 开启）';
        var icon = btn.querySelector('.compact-toggle-icon');
        if (icon) icon.textContent = on ? '⤡' : '⤢';
        var label = btn.querySelector('.compact-toggle-label');
        if (label) label.textContent = on ? '紧凑 · 开' : '紧凑';
    }

    function showToast(text) {
        if (!document.body) return;
        var el = document.getElementById('compact-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'compact-toast';
            el.setAttribute('role', 'status');
            el.setAttribute('aria-live', 'polite');
            document.body.appendChild(el);
        }
        el.textContent = text;
        el.classList.add('show');
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.classList.remove('show'); }, 1700);
    }

    function apply(on, opts) {
        var next = !!on;
        root.classList.toggle('compact-mode', next);
        savePreference(next);
        updateButton();
        if (!opts || !opts.silent) {
            showToast(next ? '紧凑模式：已开启 · 再按 H 关闭' : '紧凑模式：已关闭 · 按 H 开启');
        }
        // 让依赖 viewport 的逻辑（攻击范围浮层 / 地图命中区等）重新读取尺寸
        try {
            if (typeof window.requestAnimationFrame === 'function') {
                window.requestAnimationFrame(function () {
                    window.dispatchEvent(new Event('resize'));
                });
            }
        } catch (_) { /* ignore */ }
        try { window.dispatchEvent(new CustomEvent('compact:change', { detail: { on: next } })); } catch (_) {}
        return next;
    }

    function set(on, opts) {
        if (!isRealDom()) return false;
        return apply(on, opts);
    }

    function toggle() {
        if (!isRealDom()) return false;
        return apply(!isOn());
    }

    function init() {
        if (!isRealDom()) return;
        // 以 DOM 上已有 class（head 里的提前脚本）为准，没有则读偏好
        if (!isOn() && readPreference()) root.classList.add('compact-mode');
        updateButton();
        var btn = document.getElementById('compact-toggle-button');
        if (btn && !btn._compactBound) {
            btn._compactBound = true;
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                toggle();
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.CompactMode = {
        isOn: isOn,
        set: set,
        toggle: toggle,
        apply: function (on) { return set(on); }
    };
})();
