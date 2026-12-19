/**
 * server/accounts.js — 账号系统基础模块（无第三方依赖）
 *
 * 设计目标：
 *  - 轻量：账号存 data/accounts.json，单机/小规模联机足够；
 *  - 可测试：ACCOUNTS_DIR / ACCOUNT_SECRET 环境变量可指向临时目录；
 *  - 密码只存 scrypt 哈希；登录后返回 HMAC 签名的无状态令牌；
 *  - 本机测试可无限创建账号：注册不做邮箱/手机号/频率限制，另提供 loopback-only 批量测试账号接口。
 *
 * 注意：这是账号系统第一版，尚未做邮箱验证、找回密码、封禁/风控和 OAuth。
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.ACCOUNTS_DIR
    ? path.resolve(process.env.ACCOUNTS_DIR)
    : path.join(__dirname, '..', 'data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const SECRET_FILE = path.join(DATA_DIR, 'accounts-secret');
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_TTL_SECONDS = Math.floor(TOKEN_TTL_MS / 1000);
const AUTH_COOKIE = 'wp_account_token';

let cachedSecret = null;

/** 额外的开发者用户名（逗号分隔；用于部署/测试时指定，无需改数据文件） */
function envDeveloperUsernames() {
    return String(process.env.DEVELOPER_USERNAMES || '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
}

function isEnvDeveloperAccount(account) {
    if (!account) return false;
    const names = envDeveloperUsernames();
    return names.length > 0 && names.includes(String(account.username || '').toLowerCase());
}

/** 账号是否拥有开发者权限（持久化标记或环境变量名单） */
function isDeveloperAccount(account) {
    return !!account && (account.isDeveloper === true || isEnvDeveloperAccount(account));
}

/**
 * 引导开发者：当数据里一个开发者都没有时，把最早注册的非测试账号设为开发者。
 * 这样部署后 existing 的站长账号（最早账号）会自动成为开发者，之后可在账号面板里
 * 把其他账号设为开发者；重置数据后第一个注册的账号同样自动成为开发者。
 */
function ensureDeveloperBootstrap(store) {
    if (!store || !store.accounts) return false;
    const all = Object.values(store.accounts).filter(Boolean);
    if (!all.length) return false;
    if (all.some(a => isDeveloperAccount(a))) return false;
    const nonTest = all.filter(a => !a.isTest);
    const pool = nonTest.length ? nonTest : all;
    pool.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    pool[0].isDeveloper = true;
    return true;
}

/** 每个公网 IP 的账号上限（loopback 不受限）。默认 5，可用 ACCOUNT_MAX_PER_IP 调整。 */
function maxAccountsPerIp() {
    const n = Number(process.env.ACCOUNT_MAX_PER_IP || 5);
    return Number.isFinite(n) ? Math.max(1, Math.min(50, Math.floor(n))) : 5;
}

function ensureDir() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getSecret() {
    if (process.env.ACCOUNT_SECRET) return process.env.ACCOUNT_SECRET;
    if (cachedSecret) return cachedSecret;
    ensureDir();
    try {
        if (fs.existsSync(SECRET_FILE)) {
            cachedSecret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
            if (cachedSecret) return cachedSecret;
        }
    } catch (_) { /* ignore */ }
    cachedSecret = crypto.randomBytes(32).toString('hex');
    try {
        fs.writeFileSync(SECRET_FILE, cachedSecret, { encoding: 'utf8', mode: 0o600 });
    } catch (_) { /* 只读文件系统也能在进程内工作 */ }
    return cachedSecret;
}

function loadStore() {
    ensureDir();
    if (!fs.existsSync(ACCOUNTS_FILE)) return { version: 1, accounts: {} };
    try {
        const data = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
        if (!data || typeof data !== 'object' || !data.accounts) return { version: 1, accounts: {} };
        // 只有一个开发者都没有时才引导，避免覆盖已有人工设置
        if (ensureDeveloperBootstrap(data)) {
            try { saveStore(data); } catch (_) { /* 只读文件系统保持内存行为 */ }
        }
        return data;
    } catch (_) {
        return { version: 1, accounts: {} };
    }
}

function saveStore(store) {
    ensureDir();
    const text = JSON.stringify(store, null, 2);
    const tmp = ACCOUNTS_FILE + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, ACCOUNTS_FILE);
}

function scryptHash(password, saltHex) {
    return crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64).toString('hex');
}

function safeEqualHex(a, b) {
    try {
        const ba = Buffer.from(String(a), 'hex');
        const bb = Buffer.from(String(b), 'hex');
        return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
    } catch (_) {
        return false;
    }
}

function publicAccount(account) {
    if (!account) return null;
    return {
        id: account.id,
        username: account.username,
        displayName: account.displayName || account.username,
        createdAt: account.createdAt,
        lastLoginAt: account.lastLoginAt || null,
        isTest: !!account.isTest,
        isDeveloper: isDeveloperAccount(account)
    };
}

function normalizeUsername(raw) {
    return String(raw == null ? '' : raw).trim();
}

function validate(username, password) {
    if (!/^[\w\u4e00-\u9fa5-]{2,24}$/.test(username)) {
        return '用户名需为 2–24 位中文/字母/数字/下划线/短横线';
    }
    if (String(password || '').length < 4 || String(password || '').length > 128) {
        return '密码需为 4–128 位';
    }
    return null;
}

function signToken(accountId) {
    const payload = Buffer.from(JSON.stringify({
        sub: accountId,
        exp: Date.now() + TOKEN_TTL_MS
    })).toString('base64url');
    const sig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
    return payload + '.' + sig;
}

function verifyToken(token) {
    if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    let data = null;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch (_) { return null; }
    if (!data || !data.sub || !data.exp || data.exp < Date.now()) return null;
    return data;
}

function findAccount(store, id) {
    return store.accounts[id] || null;
}

function findByUsername(store, username) {
    const lower = username.toLowerCase();
    for (const account of Object.values(store.accounts || {})) {
        if (account && String(account.usernameLower || account.username || '').toLowerCase() === lower) return account;
    }
    return null;
}

function register(input) {
    const username = normalizeUsername(input && input.username);
    const password = String((input && input.password) || '');
    const displayName = String((input && input.displayName) || '').trim().slice(0, 24) || username;
    const err = validate(username, password);
    if (err) return { ok: false, code: 'bad_input', error: err };

    const registrationIp = String((input && input.registrationIp) || '').trim().slice(0, 64);
    const isLoopback = !!(input && input.isLoopback);

    const store = loadStore();
    if (findByUsername(store, username)) {
        return { ok: false, code: 'username_taken', error: '用户名已存在' };
    }
    // 同一公网 IP 默认最多 5 个账号；loopback 不限，方便本地反复造号。
    // 注意：同一个 WiFi 的多台设备通常共享公网 IP，所以这里允许多个而不是只允许 1 个。
    if (!isLoopback && registrationIp) {
        const max = maxAccountsPerIp();
        const used = Object.values(store.accounts || {}).filter(a =>
            a && a.registrationIp === registrationIp && !a.registrationIpLoopback
        ).length;
        if (used >= max) {
            return {
                ok: false,
                code: 'ip_limit_reached',
                error: `同一 IP 最多注册 ${max} 个账号（本机测试除外）`
            };
        }
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const now = new Date().toISOString();
    const account = {
        id: 'acc_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex'),
        username,
        usernameLower: username.toLowerCase(),
        displayName,
        passwordSalt: salt,
        passwordHash: scryptHash(password, salt),
        createdAt: now,
        lastLoginAt: null,
        isTest: !!(input && input.isTest),
        registrationIp: registrationIp || null,
        registrationIpLoopback: isLoopback
    };
    store.accounts[account.id] = account;
    // 第一个注册的账号（或最早的非测试账号）自动成为开发者
    ensureDeveloperBootstrap(store);
    saveStore(store);
    return { ok: true, account: publicAccount(account), token: signToken(account.id) };
}

function login(input) {
    const username = normalizeUsername(input && input.username);
    const password = String((input && input.password) || '');
    if (!username || !password) return { ok: false, code: 'bad_input', error: '请输入用户名和密码' };
    const store = loadStore();
    const account = findByUsername(store, username);
    if (!account) return { ok: false, code: 'bad_credentials', error: '用户名或密码错误' };
    const hash = scryptHash(password, account.passwordSalt);
    if (!safeEqualHex(hash, account.passwordHash)) {
        return { ok: false, code: 'bad_credentials', error: '用户名或密码错误' };
    }
    account.lastLoginAt = new Date().toISOString();
    saveStore(store);
    return { ok: true, account: publicAccount(account), token: signToken(account.id) };
}

function accountFromToken(token) {
    try {
        const data = verifyToken(token);
        if (!data) return null;
        const store = loadStore();
        return publicAccount(findAccount(store, data.sub));
    } catch (_) {
        return null;
    }
}

/** 从请求里取令牌：Authorization: Bearer / X-Account-Token / HttpOnly Cookie */
function tokenFromRequest(req) {
    try {
        const headers = (req && req.headers) || {};
        const raw = String(headers.authorization || headers['x-account-token'] || '');
        let token = raw.replace(/^Bearer\s+/i, '').trim();
        if (!token) {
            const cookieHeader = String(headers.cookie || '');
            const m = cookieHeader.match(/(?:^|;\s*)wp_account_token=([^;]+)/);
            if (m) {
                try { token = decodeURIComponent(m[1]); } catch (_) { token = m[1]; }
            }
        }
        return token || '';
    } catch (_) {
        return '';
    }
}

function authCookieHeader(token) {
    return `${AUTH_COOKIE}=${encodeURIComponent(String(token || ''))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TOKEN_TTL_SECONDS}`;
}

function clearAuthCookieHeader() {
    return `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function accountFromRequest(req) {
    try {
        const token = tokenFromRequest(req);
        if (!token) return null;
        return accountFromToken(token);
    } catch (_) {
        return null;
    }
}

/** 启动时执行一次开发者引导（服务重启后最早账号可立即获得开发者权限） */
function bootstrapDevelopers() {
    const store = loadStore();
    return Object.values(store.accounts || {})
        .filter(a => a && isDeveloperAccount(a))
        .map(a => a.username);
}

/** 开发者后台：列出全部账号（仅公开字段，不含密码哈希/盐/注册 IP） */
function listAccounts() {
    const store = loadStore();
    return Object.values(store.accounts || {})
        .filter(Boolean)
        .map(publicAccount)
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

/**
 * 设置/取消开发者权限。
 * @param {{actorId?:string, actorUsername?:string, id?:string, username?:string, isDeveloper?:boolean}} input
 */
function setDeveloper(input) {
    const store = loadStore();
    const actor = findAccount(store, input && input.actorId) ||
        findByUsername(store, (input && input.actorUsername) || '');
    if (!actor || !isDeveloperAccount(actor)) {
        return { ok: false, code: 'forbidden', error: '仅开发者账号可修改开发者权限' };
    }
    const target = findAccount(store, input && input.id) ||
        findByUsername(store, (input && input.username) || '');
    if (!target) return { ok: false, code: 'not_found', error: '账号不存在' };

    const value = !!(input && input.isDeveloper);
    if (!value && isEnvDeveloperAccount(target)) {
        return { ok: false, code: 'env_managed', error: '该账号由开发者环境变量指定，不能在此取消' };
    }
    if (!value && isDeveloperAccount(target)) {
        const others = Object.values(store.accounts || {}).filter(a =>
            a && a.id !== target.id && isDeveloperAccount(a));
        if (!others.length) {
            return { ok: false, code: 'last_developer', error: '至少需要保留一名开发者账号' };
        }
    }
    target.isDeveloper = value;
    saveStore(store);
    return { ok: true, account: publicAccount(target) };
}

function createTestAccounts(count, prefix) {
    const n = Math.max(1, Math.min(200, Number(count) || 1));
    const base = String(prefix || 'test').replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 12) || 'test';
    const created = [];
    for (let i = 0; i < n; i++) {
        const username = `${base}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const password = crypto.randomBytes(6).toString('base64url');
        const res = register({ username, password, displayName: '测试账号', isTest: true, registrationIp: '127.0.0.1', isLoopback: true });
        if (res.ok) created.push({ username, password, id: res.account.id });
    }
    return created;
}

module.exports = {
    register,
    login,
    signToken,
    verifyToken,
    accountFromToken,
    accountFromRequest,
    tokenFromRequest,
    authCookieHeader,
    clearAuthCookieHeader,
    AUTH_COOKIE,
    isDeveloperAccount,
    bootstrapDevelopers,
    listAccounts,
    setDeveloper,
    createTestAccounts,
    publicAccount,
    maxAccountsPerIp,
    ACCOUNTS_FILE
};
