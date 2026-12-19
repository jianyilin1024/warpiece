/**
 * account_session.js — 读取当前登录账号（给本机存档/导出等客户端功能用）
 *
 * 账号凭证由 ui/account_panel.js 写入 localStorage（token/profile）与 HttpOnly Cookie。
 * 本模块只做只读访问，不发起请求；AccountPanel 尚未加载/校验时回退到本地 profile。
 * 本机存档按 account.id 隔离，displayName/username 仅用于展示。
 */
(function (root) {
    'use strict';
    const TOKEN_KEY = 'warpiece.account.token';
    const PROFILE_KEY = 'warpiece.account.profile';

    function readToken() {
        try { return root.localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; }
    }
    function readProfile() {
        try {
            const raw = root.localStorage.getItem(PROFILE_KEY);
            if (!raw) return null;
            const p = JSON.parse(raw);
            return (p && typeof p === 'object' && p.id && p.username) ? p : null;
        } catch (_) { return null; }
    }
    function current() {
        try {
            const panel = root.AccountPanel;
            if (panel && typeof panel.getAccount === 'function') {
                const live = panel.getAccount();
                if (live && live.id && live.username) return live;
                // AccountPanel 已校验且判定未登录：以它为准（避免退出后残留 profile）
                if (typeof panel.isVerified === 'function' && panel.isVerified()) return null;
            }
        } catch (_) { /* ignore */ }
        return readProfile();
    }
    function id() {
        const a = current();
        return a ? String(a.id) : '';
    }
    function username() {
        const a = current();
        return a ? String(a.username || a.displayName || '') : '';
    }
    function label() {
        const a = current();
        if (!a) return '';
        return a.displayName ? `${a.displayName} (@${a.username})` : `@${a.username}`;
    }
    function onChange(fn) {
        if (typeof fn !== 'function') return;
        root.addEventListener('account:change', (e) => fn((e && e.detail) || current()));
        root.addEventListener('storage', (e) => {
            if (!e || e.key === TOKEN_KEY || e.key === PROFILE_KEY) fn(current());
        });
    }
    root.AccountSession = { current, id, username, label, token: readToken, onChange };
})(typeof window !== 'undefined' ? window : globalThis);
