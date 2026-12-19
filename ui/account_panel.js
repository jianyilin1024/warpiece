/**
 * ui/account_panel.js — 账号系统前端（注册/登录/当前账号/退出）
 *
 * 轻量、无依赖；挂在 start.html / bugs.html 顶部右侧。账号令牌存 localStorage，
 * 与BUG 板/上报共用 Authorization。提供「创建测试账号」一键注册，方便本机无限造账号。
 */
(function () {
    'use strict';
    try {
        if (typeof document === 'undefined' || !document.createElement) return;
        if (window.AccountPanel) return;

        const TOKEN_KEY = 'warpiece.account.token';
        const ACCOUNT_KEY = 'warpiece.account.profile';
        const API = '/api/accounts';

        function readToken() {
            try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; }
        }
        function readAccount() {
            try { return JSON.parse(localStorage.getItem(ACCOUNT_KEY) || 'null'); } catch (_) { return null; }
        }
        function store(token, account) {
            try {
                localStorage.setItem(TOKEN_KEY, token || '');
                localStorage.setItem(ACCOUNT_KEY, account ? JSON.stringify(account) : '');
            } catch (_) { /* 隐私模式忽略 */ }
        }
        function clearSession() {
            try {
                localStorage.removeItem(TOKEN_KEY);
                localStorage.removeItem(ACCOUNT_KEY);
            } catch (_) { /* ignore */ }
        }

        const css = `
        #ap-bar {
            position: fixed; right: 18px; top: 14px; z-index: 10001;
            display: flex; align-items: center; gap: 8px;
            background: rgba(15,23,36,.92); border: 1px solid #2b3a52;
            border-radius: 999px; padding: 5px 8px 5px 12px; color: #dbe4f0;
            font: 13px/1.4 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
            box-shadow: 0 6px 18px rgba(0,0,0,.28); backdrop-filter: blur(6px);
            max-width: calc(100vw - 36px);
        }
        #ap-bar .ap-name { color: #9fc6ff; max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #ap-bar button {
            background: #1b2a40; color: #dbe4f0; border: 1px solid #33486a;
            border-radius: 999px; padding: 4px 10px; cursor: pointer; font: inherit;
        }
        #ap-bar button:hover { border-color: #4f9dff; }
        #ap-modal {
            position: fixed; inset: 0; z-index: 10002; display: flex;
            align-items: flex-start; justify-content: flex-end; padding: 76px 16px 16px;
            background: transparent; backdrop-filter: none;
            pointer-events: none;
        }
        #ap-modal[hidden] { display: none; }
        #ap-modal .ap-card {
            position: relative; pointer-events: auto;
            width: min(400px, 100%); max-height: calc(100vh - 96px); overflow-y: auto;
            background: #141d2c; color: #dbe4f0;
            border: 1px solid #2b3a52; border-radius: 12px; padding: 18px;
            box-shadow: 0 22px 60px rgba(0,0,0,.5);
            font: 13px/1.55 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
        }
        #ap-modal h3 { margin: 0 0 4px; font-size: 18px; }
        #ap-modal .ap-sub { color: #8a9ab0; font-size: 12px; margin-bottom: 12px; }
        #ap-modal label { display: block; color: #a9b9cf; font-size: 12px; margin: 9px 0 4px; }
        #ap-modal input {
            width: 100%; background: #0b1220; color: #dbe4f0; border: 1px solid #2b3a52;
            border-radius: 7px; padding: 8px 9px; font: inherit;
        }
        #ap-modal .ap-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
        #ap-modal .ap-actions button {
            flex: 1; min-width: 100px; background: #1b2a40; color: #dbe4f0;
            border: 1px solid #33486a; border-radius: 7px; padding: 8px 10px; cursor: pointer; font: inherit;
        }
        #ap-modal .ap-actions button.primary { background: #245aa8; border-color: #4f9dff; }
        #ap-modal .ap-actions button.ghost { background: transparent; }
        #ap-modal .ap-actions button:hover { border-color: #4f9dff; }
        #ap-modal .ap-status { min-height: 18px; color: #8a9ab0; font-size: 12px; margin-top: 8px; }
        #ap-modal .ap-status.err { color: #ff8f8f; }
        #ap-modal .ap-status.ok { color: #7ee787; }
        #ap-modal .ap-close {
            float: right; background: transparent; color: #8a9ab0; border: none;
            cursor: pointer; font-size: 18px; line-height: 1;
        }
        #ap-bar .ap-badge {
            background: #3a2a12; color: #ffd58a; border: 1px solid #8a6a2e;
            border-radius: 999px; padding: 1px 7px; font-size: 11px; white-space: nowrap;
        }
        #ap-modal .ap-dev {
            margin-top: 16px; padding-top: 12px; border-top: 1px dashed #2b3a52;
        }
        #ap-modal .ap-dev-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
        #ap-modal .ap-dev-head b { font-size: 13px; color: #ffd58a; letter-spacing: .5px; }
        #ap-modal .ap-dev-head .ap-dev-count { color: #8a9ab0; font-size: 11px; }
        #ap-modal .ap-dev-head .ap-dev-spacer { flex: 1; }
        #ap-modal .ap-dev-head button {
            background: #1b2a40; color: #dbe4f0; border: 1px solid #33486a;
            border-radius: 6px; padding: 2px 8px; cursor: pointer; font: inherit; font-size: 11px;
        }
        #ap-modal .ap-dev-sub { color: #8a9ab0; font-size: 11.5px; line-height: 1.45; margin-bottom: 8px; }
        #ap-modal .ap-dev-search { width: 100%; margin-bottom: 8px; }
        #ap-modal .ap-dev-list { display: grid; gap: 6px; max-height: 230px; overflow-y: auto; padding-right: 2px; }
        #ap-modal .ap-dev-row {
            display: flex; align-items: center; gap: 8px;
            background: #101a29; border: 1px solid #2b3a52; border-radius: 8px; padding: 6px 8px;
        }
        #ap-modal .ap-dev-who { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
        #ap-modal .ap-dev-name { color: #e8f0fb; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #ap-modal .ap-dev-username { color: #8a9ab0; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        #ap-modal .ap-dev-tag {
            display: inline-block; margin-left: 5px; padding: 0 5px; border-radius: 999px;
            font-size: 10px; background: #3a2a12; color: #ffd58a; border: 1px solid #8a6a2e; vertical-align: 1px;
        }
        #ap-modal .ap-dev-tag.self { background: #1d3355; color: #9fc6ff; border-color: #31527c; }
        #ap-modal .ap-dev-toggle {
            flex: 0 0 auto; background: #1b2a40; color: #dbe4f0; border: 1px solid #33486a;
            border-radius: 7px; padding: 4px 9px; cursor: pointer; font: inherit; font-size: 11.5px;
        }
        #ap-modal .ap-dev-toggle:hover { border-color: #4f9dff; }
        #ap-modal .ap-dev-toggle.on { background: #3d2c12; color: #ffd58a; border-color: #8a6a2e; }
        #ap-modal .ap-dev-toggle:disabled { opacity: .55; cursor: default; }
        #ap-modal .ap-dev-status { min-height: 16px; color: #8a9ab0; font-size: 11.5px; margin-top: 6px; }
        #ap-modal .ap-dev-status.err { color: #ff8f8f; }
        #ap-modal .ap-dev-status.ok { color: #7ee787; }
        @media (max-width: 640px) {
            #ap-bar { top: 8px; right: 8px; }
        }
        `;
        const style = document.createElement('style');
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);

        const bar = document.createElement('div');
        bar.id = 'ap-bar';
        // 游戏页（index.html）只需要账号登录弹窗，不需要右上角账号条（会压住玩家2信息）
        if (document.body && document.body.getAttribute('data-account-bar') === 'off') {
            bar.style.display = 'none';
        }
        document.body ? document.body.appendChild(bar) : document.addEventListener('DOMContentLoaded', () => document.body.appendChild(bar));

        const modal = document.createElement('div');
        modal.id = 'ap-modal';
        modal.hidden = true;
        modal.innerHTML = `
            <div class="ap-card">
                <button class="ap-close" type="button" aria-label="关闭">✕</button>
                <h3>账号</h3>
                <div class="ap-sub">账号用于记录上报人/修复确认人；不登录也可以查看/上报 BUG。本机可无限创建测试账号。</div>
                <label>用户名</label>
                <input id="ap-username" autocomplete="username" maxlength="24" placeholder="2–24 位中文/字母/数字/下划线">
                <label>密码</label>
                <input id="ap-password" type="password" autocomplete="current-password" maxlength="128" placeholder="至少 4 位">
                <label>显示名（注册可选）</label>
                <input id="ap-display" maxlength="24" placeholder="显示在 BUG 板上的名字">
                <div class="ap-actions">
                    <button class="primary" id="ap-login" type="button">登录</button>
                    <button id="ap-register" type="button">注册并登录</button>
                    <button class="ghost" id="ap-test" type="button" title="生成本地测试账号并登录">创建测试账号</button>
                </div>
                <div class="ap-status" id="ap-status"></div>
                <div class="ap-dev" id="ap-dev-section" hidden>
                    <div class="ap-dev-head">
                        <b>开发者管理</b>
                        <span class="ap-dev-count" id="ap-dev-count"></span>
                        <span class="ap-dev-spacer"></span>
                        <button type="button" id="ap-dev-refresh" title="刷新账号列表">刷新</button>
                    </div>
                    <div class="ap-dev-sub">开发者账号可进入「关卡编辑器」与「阵型标注器」。勾选/取消可设置其他账号的开发者权限；至少保留一名开发者。</div>
                    <input type="search" id="ap-dev-search" class="ap-dev-search" placeholder="搜索用户名 / 显示名…" autocomplete="off">
                    <div class="ap-dev-list" id="ap-dev-list"></div>
                    <div class="ap-dev-status" id="ap-dev-status"></div>
                </div>
            </div>`;
        document.body ? document.body.appendChild(modal) : document.addEventListener('DOMContentLoaded', () => document.body.appendChild(modal));

        const usernameEl = modal.querySelector('#ap-username');
        const passwordEl = modal.querySelector('#ap-password');
        const displayEl = modal.querySelector('#ap-display');
        const statusEl = modal.querySelector('#ap-status');
        const closeBtn = modal.querySelector('.ap-close');
        const devSection = modal.querySelector('#ap-dev-section');
        const devListEl = modal.querySelector('#ap-dev-list');
        const devStatusEl = modal.querySelector('#ap-dev-status');
        const devCountEl = modal.querySelector('#ap-dev-count');
        const devSearchEl = modal.querySelector('#ap-dev-search');
        const devRefreshBtn = modal.querySelector('#ap-dev-refresh');

        let account = readAccount();
        let token = readToken();
        let devAccounts = [];
        let verified = false;

        function setStatus(text, kind) {
            statusEl.textContent = text || '';
            statusEl.className = 'ap-status' + (kind ? ' ' + kind : '');
        }
        function renderBar() {
            bar.innerHTML = '';
            if (account) {
                const name = document.createElement('span');
                name.className = 'ap-name';
                name.textContent = '👤 ' + (account.displayName || account.username);
                name.title = '@' + account.username + ' · 已登录';
                bar.appendChild(name);
                if (account.isDeveloper) {
                    const badge = document.createElement('span');
                    badge.className = 'ap-badge';
                    badge.textContent = '开发者';
                    badge.title = '开发者账号：可进入关卡编辑器 / 阵型标注器，并可管理其他开发者';
                    bar.appendChild(badge);
                }
                const logout = document.createElement('button');
                logout.textContent = '退出';
                logout.addEventListener('click', async () => {
                    const oldToken = token;
                    token = ''; account = null; clearSession();
                    devAccounts = [];
                    renderBar(); refreshDevUI(); setStatus('已退出登录', 'ok');
                    try { window.dispatchEvent(new CustomEvent('account:change', { detail: null })); } catch (_) {}
                    try {
                        await fetch(API + '/logout', {
                            method: 'POST',
                            headers: oldToken ? { Authorization: 'Bearer ' + oldToken } : {}
                        });
                    } catch (_) { /* 网络失败也清本地会话 */ }
                });
                bar.appendChild(logout);
            } else {
                const login = document.createElement('button');
                login.textContent = '登录 / 注册';
                login.addEventListener('click', openModal);
                bar.appendChild(login);
            }
        }
        function openModal() {
            modal.hidden = false;
            setStatus('');
            refreshDevUI();
            usernameEl.focus();
        }
        function closeModal() { modal.hidden = true; }

        async function request(path, options) {
            const res = await fetch(API + path, options);
            let data = null;
            try { data = await res.json(); } catch (_) { /* ignore */ }
            if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || ('HTTP ' + res.status));
            return data;
        }
        function applySession(data) {
            token = data.token || '';
            account = data.account || null;
            store(token, account);
            renderBar();
            refreshDevUI();
            try { window.dispatchEvent(new CustomEvent('account:change', { detail: account })); } catch (_) {}
        }
        function authHeaders(extra) {
            const h = Object.assign({}, extra || {});
            if (token) h.Authorization = 'Bearer ' + token;
            return h;
        }
        function nextTarget() {
            try {
                const next = new URLSearchParams(window.location.search).get('next');
                if (!next || !next.startsWith('/') || next.startsWith('//')) return '';
                return next;
            } catch (_) { return ''; }
        }
        function redirectIfRequested() {
            const next = nextTarget();
            if (!next) return false;
            if (!account || !account.isDeveloper) {
                setStatus('该账号还不是开发者，无法进入开发者功能。请让开发者账号在「开发者管理」中授权。', 'err');
                return false;
            }
            setStatus('开发者登录成功，正在进入…', 'ok');
            setTimeout(() => { window.location.href = next; }, 350);
            return true;
        }
        async function doLogin() {
            const username = usernameEl.value.trim();
            const password = passwordEl.value;
            if (!username || !password) return setStatus('请输入用户名和密码', 'err');
            setStatus('登录中…');
            try {
                const data = await request('/login', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password })
                });
                applySession(data);
                if (!redirectIfRequested()) {
                    setStatus('登录成功：' + (account.displayName || account.username), 'ok');
                    setTimeout(closeModal, 500);
                }
            } catch (err) {
                setStatus(err.message, 'err');
            }
        }
        async function doRegister() {
            const username = usernameEl.value.trim();
            const password = passwordEl.value;
            const displayName = displayEl.value.trim();
            if (!username || !password) return setStatus('请输入用户名和密码', 'err');
            setStatus('注册中…');
            try {
                const data = await request('/register', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password, displayName })
                });
                applySession(data);
                if (!redirectIfRequested()) {
                    setStatus('注册成功：' + (account.displayName || account.username), 'ok');
                    setTimeout(closeModal, 500);
                }
            } catch (err) {
                setStatus(err.message, 'err');
            }
        }
        async function doTestAccount() {
            const rand = Math.random().toString(36).slice(2, 7);
            const username = 'test_' + Date.now().toString(36) + '_' + rand;
            const password = 'test-' + Math.random().toString(36).slice(2, 10);
            usernameEl.value = username;
            passwordEl.value = password;
            displayEl.value = '测试账号_' + rand;
            setStatus('创建测试账号中…');
            try {
                const data = await request('/register', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password, displayName: displayEl.value })
                });
                applySession(data);
                if (!redirectIfRequested()) {
                    setStatus('测试账号已创建并登录：' + username, 'ok');
                    setTimeout(closeModal, 600);
                }
            } catch (err) {
                setStatus(err.message, 'err');
            }
        }

        /* ── 开发者管理（仅开发者可见/可用；服务端二次校验） ── */
        function devStatus(text, kind) {
            if (!devStatusEl) return;
            devStatusEl.textContent = text || '';
            devStatusEl.className = 'ap-dev-status' + (kind ? ' ' + kind : '');
        }
        function refreshDevUI() {
            const isDev = !!(account && account.isDeveloper);
            if (devSection) devSection.hidden = !isDev;
            if (!isDev) {
                devAccounts = [];
                if (devListEl) devListEl.innerHTML = '';
                devStatus('');
                if (devCountEl) devCountEl.textContent = '';
                return;
            }
            if (!modal.hidden || devAccounts.length === 0) loadDevAccounts();
        }
        async function loadDevAccounts() {
            if (!account || !account.isDeveloper) return;
            devStatus('加载账号列表…');
            try {
                const data = await request('/list', { headers: authHeaders() });
                devAccounts = Array.isArray(data.accounts) ? data.accounts : [];
                renderDevAccounts();
                devStatus('');
            } catch (err) {
                devStatus(err.message || '加载账号列表失败', 'err');
            }
        }
        function renderDevAccounts() {
            if (!devListEl) return;
            const keyword = (devSearchEl && devSearchEl.value || '').trim().toLowerCase();
            const rows = devAccounts.filter(a => !keyword ||
                String(a.username || '').toLowerCase().includes(keyword) ||
                String(a.displayName || '').toLowerCase().includes(keyword));
            if (devCountEl) devCountEl.textContent = '共 ' + devAccounts.length + ' 个账号' + (keyword ? ' · 匹配 ' + rows.length : '');
            devListEl.innerHTML = '';
            if (!rows.length) {
                const empty = document.createElement('div');
                empty.className = 'ap-dev-sub';
                empty.textContent = keyword ? '没有匹配的账号' : '暂无账号';
                devListEl.appendChild(empty);
                return;
            }
            for (const acc of rows) {
                const row = document.createElement('div');
                row.className = 'ap-dev-row';
                row.dataset.username = acc.username;
                const who = document.createElement('div');
                who.className = 'ap-dev-who';
                const name = document.createElement('div');
                name.className = 'ap-dev-name';
                const nameText = document.createElement('span');
                nameText.textContent = acc.displayName || acc.username;
                name.appendChild(nameText);
                if (account && account.id === acc.id) {
                    const selfTag = document.createElement('span');
                    selfTag.className = 'ap-dev-tag self';
                    selfTag.textContent = '我';
                    name.appendChild(selfTag);
                }
                if (acc.isDeveloper) {
                    const devTag = document.createElement('span');
                    devTag.className = 'ap-dev-tag';
                    devTag.textContent = '开发者';
                    name.appendChild(devTag);
                }
                const uname = document.createElement('div');
                uname.className = 'ap-dev-username';
                uname.textContent = '@' + acc.username + (acc.isTest ? ' · 测试账号' : '');
                who.appendChild(name);
                who.appendChild(uname);
                row.appendChild(who);

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ap-dev-toggle' + (acc.isDeveloper ? ' on' : '');
                const isSelf = !!(account && account.id === acc.id);
                btn.dataset.id = acc.id;
                btn.dataset.next = acc.isDeveloper ? '0' : '1';
                btn.textContent = isSelf ? '当前账号' : (acc.isDeveloper ? '取消开发者' : '设为开发者');
                btn.disabled = isSelf;
                btn.title = isSelf ? '不能修改自己的开发者身份' : (acc.isDeveloper ? '取消该账号的开发者权限' : '允许该账号进入关卡编辑器与阵型标注器');
                row.appendChild(btn);
                devListEl.appendChild(row);
            }
        }
        async function toggleDeveloper(btn) {
            const id = btn.dataset.id;
            const target = devAccounts.find(a => a.id === id);
            if (!target) return;
            const next = btn.dataset.next === '1';
            btn.disabled = true;
            devStatus((next ? '正在设为开发者：' : '正在取消开发者：') + '@' + target.username + ' …');
            try {
                const data = await request('/set-developer', {
                    method: 'POST',
                    headers: authHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ id, isDeveloper: next })
                });
                const updated = data.account || { id, isDeveloper: next };
                devAccounts = devAccounts.map(a => a.id === id ? Object.assign({}, a, updated) : a);
                renderDevAccounts();
                devStatus((next ? '已设为开发者：' : '已取消开发者：') + '@' + target.username, 'ok');
            } catch (err) {
                devStatus(err.message || '操作失败', 'err');
                renderDevAccounts();
            }
        }

        async function verify() {
            try {
                // 没有 localStorage token 时也尝试 /me：登录 Cookie 可以让页面刷新后自动恢复账号
                const headers = token ? { Authorization: 'Bearer ' + token } : {};
                const data = await request('/me', { headers });
                account = data.account;
                verified = true;
                if (data.token) token = data.token;
                store(token, account);
                renderBar();
                refreshDevUI();
                try { window.dispatchEvent(new CustomEvent('account:change', { detail: account })); } catch (_) {}
                if (nextTarget() && account.isDeveloper) {
                    setTimeout(() => { window.location.href = nextTarget(); }, 200);
                }
            } catch (_) {
                verified = true;
                if (token) {
                    token = ''; account = null; clearSession();
                }
                renderBar();
                refreshDevUI();
                try { window.dispatchEvent(new CustomEvent('account:change', { detail: null })); } catch (_) {}
            }
        }

        modal.querySelector('#ap-login').addEventListener('click', doLogin);
        modal.querySelector('#ap-register').addEventListener('click', doRegister);
        modal.querySelector('#ap-test').addEventListener('click', doTestAccount);
        closeBtn.addEventListener('click', closeModal);
        modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
        usernameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
        passwordEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
        if (devRefreshBtn) devRefreshBtn.addEventListener('click', () => loadDevAccounts());
        if (devSearchEl) devSearchEl.addEventListener('input', () => renderDevAccounts());
        if (devListEl) devListEl.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('.ap-dev-toggle') : null;
            if (btn && !btn.disabled) toggleDeveloper(btn);
        });

        window.AccountPanel = {
            getToken() { return token; },
            getAccount() { return account; },
            isVerified() { return verified; },
            isDeveloper() { return !!(account && account.isDeveloper); },
            refresh: verify,
            open: openModal
        };
        renderBar();
        verify();
        try {
            if (new URLSearchParams(window.location.search).get('login') === '1') openModal();
        } catch (_) { /* ignore */ }
    } catch (err) {
        try { console.warn('[AccountPanel] 初始化失败:', err && err.message); } catch (_) {}
    }
})();
