/**
 * ui/notice_center.js — 非阻塞通知 + 角落确认 + 日志留痕（2026-12-19）
 *
 * 目标：所有会居中挡住游戏的提示全部改为「角落小卡片，可单条关闭，不铺满、不位移布局」；
 * 纯信息/失败提示进入角落并保留在通知历史/控制台；服务器拒绝仍走 game.js 的静默留痕。
 *
 * - 覆写 window.alert：默认走游戏内 #message 角落提示（或 start 页独立角落栈），不再弹原生居中对话框。
 * - WpConfirm.ask(msg): 角落确认卡（确定/取消/×）。若测试/宿主把 window.confirm 覆写成自定义函数，
 *   则直接沿用该函数（保持测试对 confirm 的桩可控）。
 * - 服务器/无头沙箱（warpiece-authoritative）不安装任何 UI。
 */
(function () {
    'use strict';
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__wpNoticeCenterInstalled) return;
    window.__wpNoticeCenterInstalled = true;
    try {
        if (typeof navigator !== 'undefined' && navigator.userAgent === 'warpiece-authoritative') return;
    } catch (_) { /* ignore */ }
    if (!document.body) return;

    const nativeConfirm = window.confirm;
    const nativeAlert = window.alert;
    const history = [];
    let stackEl = null;

    /** 顶层 const game 不会挂到 window 上（index.html），统一兼容两种取法 */
    function getGame() {
        try {
            if (typeof game !== 'undefined' && game) return game;
        } catch (_) { /* ignore */ }
        try { return window.game || null; } catch (_) { return null; }
    }

    function ensureStack() {
        if (stackEl && stackEl.isConnected) return stackEl;
        stackEl = document.getElementById('wp-notice-stack');
        if (!stackEl) {
            stackEl = document.createElement('div');
            stackEl.id = 'wp-notice-stack';
            stackEl.setAttribute('aria-live', 'polite');
            document.body.appendChild(stackEl);
        }
        return stackEl;
    }

    function pushHistory(type, text, extra) {
        try {
            history.push(Object.assign({ at: new Date().toISOString(), type, text: String(text) }, extra || {}));
            if (history.length > 100) history.shift();
        } catch (_) { /* ignore */ }
    }

    function removeNotice(el) {
        try { if (el && el.parentNode) el.parentNode.removeChild(el); } catch (_) { /* ignore */ }
    }

    /** 在角落栈显示一条可关闭通知 */
    function toast(text, opts) {
        opts = opts || {};
        const message = String(text == null ? '' : text);
        const stack = ensureStack();
        const item = document.createElement('div');
        item.className = 'wp-notice' + (opts.kind ? ' ' + opts.kind : '');
        item.setAttribute('role', 'status');
        const body = document.createElement('div');
        body.className = 'wp-notice-text';
        body.textContent = message;
        item.appendChild(body);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'wp-notice-close';
        close.setAttribute('aria-label', '关闭通知');
        close.textContent = '×';
        item.appendChild(close);
        stack.appendChild(item);
        while (stack.children.length > 6) stack.removeChild(stack.firstElementChild);
        let timer = null;
        const dismiss = () => { if (timer) clearTimeout(timer); removeNotice(item); };
        close.addEventListener('click', dismiss);
        const ms = Number(opts.duration) || 5500;
        if (ms > 0) timer = setTimeout(dismiss, ms);
        pushHistory('toast', message, { kind: opts.kind || 'info' });
        return { dismiss, el: item };
    }

    /**
     * 角落确认：返回 Promise<boolean>。
     * 不阻塞键盘/地图；可按 Esc、×、取消关闭；点确定才执行。
     */
    function ask(text, opts) {
        opts = opts || {};
        const message = String(text == null ? '' : text);
        // 测试或外部宿主覆写 window.confirm 时，沿用它的同步返回值（避免破坏已有自动化）
        if (typeof window.confirm === 'function' && window.confirm !== nativeConfirm) {
            try { return Promise.resolve(!!window.confirm(message)); }
            catch (_) { return Promise.resolve(false); }
        }
        return new Promise((resolve) => {
            const stack = ensureStack();
            const item = document.createElement('div');
            item.className = 'wp-notice confirm';
            item.setAttribute('role', 'alertdialog');
            const body = document.createElement('div');
            body.className = 'wp-notice-text';
            body.textContent = message;
            item.appendChild(body);
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'wp-notice-close';
            close.setAttribute('aria-label', '取消');
            close.textContent = '×';
            item.appendChild(close);
            const actions = document.createElement('div');
            actions.className = 'wp-notice-actions';
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'wp-notice-cancel';
            cancelBtn.textContent = opts.cancelText || '取消';
            const okBtn = document.createElement('button');
            okBtn.type = 'button';
            okBtn.className = 'primary wp-notice-ok';
            okBtn.textContent = opts.okText || '确定';
            actions.appendChild(cancelBtn);
            actions.appendChild(okBtn);
            item.appendChild(actions);
            stack.appendChild(item);
            let settled = false;
            const onKey = (e) => {
                if (e && e.key === 'Escape') finish(false);
            };
            const finish = (value) => {
                if (settled) return;
                settled = true;
                try { document.removeEventListener('keydown', onKey); } catch (_) { /* ignore */ }
                removeNotice(item);
                pushHistory('confirm', message, { result: !!value });
                resolve(!!value);
            };
            close.addEventListener('click', () => finish(false));
            cancelBtn.addEventListener('click', () => finish(false));
            okBtn.addEventListener('click', () => finish(true));
            try { document.addEventListener('keydown', onKey); } catch (_) { /* ignore */ }
            // 被其他逻辑移除时也视为取消，避免 Promise 悬挂
            const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => {
                if (!item.isConnected && !settled) finish(false);
            }) : null;
            if (observer) observer.observe(stack, { childList: true });
        });
    }

    function routeAlert(text) {
        const message = String(text == null ? '' : text);
        pushHistory('alert', message);
        try { console.info('[通知] ' + message); } catch (_) { /* ignore */ }
        const g = getGame();
        if (g && g.displayManager && typeof g.displayManager.showMessage === 'function') {
            try {
                g.displayManager.showMessage(message);
                return;
            } catch (_) { /* fallthrough */ }
        }
        const kind = /失败|不足|无法|不能|错误|非法|拒绝|请先/.test(message) ? 'warn' : 'info';
        toast(message, { kind });
    }

    /** 非模态选择卡：用于开始页“导入无单位地图后选模式”等，不再用原生 prompt */
    function choose(message, options) {
        const opts = Array.isArray(options) ? options : [];
        return new Promise((resolve) => {
            const stack = ensureStack();
            const item = document.createElement('div');
            item.className = 'wp-notice confirm';
            item.setAttribute('role', 'dialog');
            const body = document.createElement('div');
            body.className = 'wp-notice-text';
            body.textContent = String(message || '');
            item.appendChild(body);
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'wp-notice-close';
            close.setAttribute('aria-label', '取消');
            close.textContent = '×';
            item.appendChild(close);
            const actions = document.createElement('div');
            actions.className = 'wp-notice-actions';
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                removeNotice(item);
                pushHistory('choose', String(message || ''), { result: value });
                resolve(value);
            };
            opts.forEach(opt => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = (opt && opt.primary) ? 'primary wp-notice-choice' : 'wp-notice-choice';
                btn.textContent = (opt && opt.label) || String(opt);
                btn.addEventListener('click', () => finish(opt && opt.value !== undefined ? opt.value : (opt && opt.label)));
                actions.appendChild(btn);
            });
            item.appendChild(actions);
            stack.appendChild(item);
            close.addEventListener('click', () => finish(null));
        });
    }

    window.alert = function (message) { routeAlert(message); };
    window.WpNotify = {
        toast: function (text, opts) {
            // 游戏内优先使用 #message 角落卡（与 showMessage 同一样式/可关闭），否则独立栈
            const g = getGame();
            if (!opts || opts.useMessage !== false) {
                if (g && g.displayManager && typeof g.displayManager.showMessage === 'function') {
                    try { g.displayManager.showMessage(String(text == null ? '' : text)); return; } catch (_) { /* ignore */ }
                }
            }
            return toast(text, opts);
        },
        alert: routeAlert,
        ask: ask,
        history: history,
        getLog: function () { return history.slice(); },
        _nativeAlert: nativeAlert
    };
    window.WpConfirm = { ask: ask };
    window.wpAskConfirm = function (message) { return ask(message); };
    window.WpNotify.choose = choose;

    // 关闭按钮（由 display_manager / sync overlay 动态生成对应元素）
    document.addEventListener('click', (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== 'function') return;
        if (t.closest('#message-close')) {
            const wrap = document.getElementById('message-wrap');
            const msg = document.getElementById('message');
            const btn = document.getElementById('message-close');
            if (wrap) wrap.classList.remove('show');
            if (msg) msg.classList.remove('show');
            if (btn) btn.style.display = 'none';
        }
        if (t.closest('#controls-close')) {
            const ov = document.getElementById('controls-overlay');
            if (ov) ov.classList.remove('active');
        }
        if (t.closest('.sync-close')) {
            const ov = document.getElementById('sync-waiting-overlay');
            const g = getGame();
            try {
                if (g && typeof g._hideSyncOverlay === 'function') g._hideSyncOverlay();
                else if (g && g.displayManager && typeof g.displayManager.hideSyncOverlay === 'function') g.displayManager.hideSyncOverlay();
                else if (ov) ov.style.display = 'none';
            } catch (_) { if (ov) ov.style.display = 'none'; }
        }
    });
})();
