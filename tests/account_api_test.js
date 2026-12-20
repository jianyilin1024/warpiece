#!/usr/bin/env node
/**
 * account_api_test.js — 账号系统 + 公共 BUG 板服务端回归
 *
 * 覆盖：
 *  - 注册 / 登录 / me / 重复用户名 / 错密码 / 非法输入
 *  - 本机可连续创建大量测试账号（无限创建）
 *  - 测试账号批量接口只允许 loopback
 *  - /bugs.html 可访问
 *  - BUG 确认修复后默认列表归档隐藏、includeArchived 可查；确认未修复仍公开
 *
 * 用法：node tests/account_api_test.js
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const ROOT = path.resolve(__dirname, '..');
const ipTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-accounts-ip-'));
process.env.ACCOUNTS_DIR = ipTestDir;
const accountsModule = require('../server/accounts');
let passed = 0, failed = 0;
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
async function check(name, fn) {
    try { const detail = await fn(); passed++; console.log('  ✅ ' + name + (detail ? ' — ' + detail : '')); }
    catch (err) { failed++; console.log('  ❌ ' + name + ' — ' + err.message); }
}
function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
    console.log('\n账号系统 / 公共 BUG 板 API 测试\n' + '='.repeat(46));
    const port = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const accountsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-accounts-'));
    const bugsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-bugs-'));
    let server = null;

    async function api(p, options) {
        const res = await fetch(base + p, options);
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { /* ignore */ }
        return { status: res.status, data, text };
    }
    const json = (method, body, token) => ({
        method,
        headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    try {
        server = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: Object.assign({}, process.env, { PORT: String(port), ACCOUNTS_DIR: accountsDir, BUGS_DIR: bugsDir }),
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try { const h = await api('/api/health'); if (h.data && h.data.ok) break; } catch (_) { /* wait */ }
            await sleep(150);
        }

        const username = 'tester_' + Date.now().toString(36);
        const password = 'pass-' + Math.random().toString(36).slice(2, 8);
        let token = '';

        await check('注册：返回 token 和公开账号信息', async () => {
            const { status, data } = await api('/api/accounts/register', json('POST', { username, password, displayName: '测试员' }));
            assert(status === 201 && data.ok && data.token, '注册失败：' + status + ' ' + JSON.stringify(data));
            assert(data.account && data.account.username === username && !data.account.passwordHash, '账号信息泄露/不完整');
            token = data.token;
            return username + ' / token ' + token.slice(0, 12) + '…';
        });

        await check('me：Bearer token 能取回当前账号', async () => {
            const { status, data } = await api('/api/accounts/me', { headers: { Authorization: 'Bearer ' + token } });
            assert(status === 200 && data.account && data.account.username === username, 'me 失败：' + status);
            return data.account.displayName;
        });

        await check('重复用户名：409', async () => {
            const { status, data } = await api('/api/accounts/register', json('POST', { username, password }));
            assert(status === 409 && data.code === 'username_taken', '应 409，实际 ' + status);
            return 'username_taken';
        });

        await check('登录：正确密码成功 / 错误密码 401', async () => {
            const good = await api('/api/accounts/login', json('POST', { username, password }));
            assert(good.status === 200 && good.data.token, '正确密码登录失败');
            const bad = await api('/api/accounts/login', json('POST', { username, password: password + 'x' }));
            assert(bad.status === 401 && bad.data.ok === false, '错误密码应 401，实际 ' + bad.status);
            return '登录/拒绝均正确';
        });

        await check('同一公网 IP 最多 5 个账号（loopback 不限）', async () => {
            const suffix = Date.now().toString(36);
            const ip = '203.0.113.7';
            const created = [];
            for (let i = 0; i < 5; i++) {
                created.push(accountsModule.register({
                    username: 'ip_' + i + '_' + suffix,
                    password: '1234',
                    registrationIp: ip,
                    isLoopback: false
                }));
            }
            assert(created.every(r => r.ok), '同一 WiFi 前 5 个账号应全部成功');
            const sixth = accountsModule.register({ username: 'ip_6_' + suffix, password: '1234', registrationIp: ip, isLoopback: false });
            assert(!sixth.ok && sixth.code === 'ip_limit_reached', '第 6 个账号应被拒：' + JSON.stringify(sixth));
            const loopback = accountsModule.register({ username: 'ip_loop_' + suffix, password: '1234', registrationIp: ip, isLoopback: true });
            assert(loopback.ok, 'loopback 不应受 IP 限制');
            return '公网限 5 / 本机不限';
        });

        await check('本机连续创建 25 个测试账号', async () => {
            const names = [];
            for (let i = 0; i < 25; i++) {
                const u = 'loop_' + Date.now().toString(36) + '_' + i;
                const { status, data } = await api('/api/accounts/register', json('POST', { username: u, password: '123456', displayName: '循环测试' }));
                assert(status === 201 && data.ok, '第 ' + i + ' 个账号创建失败：' + status);
                names.push(u);
            }
            return names.length + ' 个账号全部创建成功（无频率限制）';
        });

        await check('批量测试账号接口：本机可用，返回可登录账号', async () => {
            const { status, data } = await api('/api/accounts/test-batch', json('POST', { count: 5, prefix: 'batch' }));
            assert(status === 200 && data.ok && data.count === 5 && data.created.length === 5, '批量创建失败：' + status);
            const one = data.created[0];
            const login = await api('/api/accounts/login', json('POST', { username: one.username, password: one.password }));
            assert(login.status === 200 && login.data.token, '批量账号不能登录');
            return '5/5 可登录';
        });

        /* ── 开发者权限：阵型标注器 / 关卡编辑器仅开发者可用 ── */
        const devCookie = t => ({ Cookie: 'wp_account_token=' + t });
        let otherUsername = '';
        let otherToken = '';
        let devId = '';

        await check('开发者引导：最早注册的账号自动成为开发者，第二个账号不是', async () => {
            const me = await api('/api/accounts/me', { headers: { Authorization: 'Bearer ' + token } });
            assert(me.status === 200 && me.data.account && me.data.account.isDeveloper === true,
                '首个账号未自动成为开发者：' + JSON.stringify(me.data));
            devId = me.data.account.id;
            otherUsername = 'other_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
            const reg = await api('/api/accounts/register', json('POST', { username: otherUsername, password: 'other-pass-123', displayName: '普通玩家' }));
            assert(reg.status === 201 && reg.data.account && reg.data.account.isDeveloper === false,
                '第二个账号不应自动成为开发者：' + JSON.stringify(reg.data));
            otherToken = reg.data.token;
            return '首账号 dev / 次账号普通';
        });

        await check('Cookie 会话：登录/me 设置 HttpOnly Cookie，退出清除', async () => {
            const reg = await fetch(base + '/api/accounts/login', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password })
            });
            const sc = reg.headers.get('set-cookie') || '';
            assert(/wp_account_token=/.test(sc) && /HttpOnly/i.test(sc), '登录未设置 HttpOnly Cookie：' + sc);
            const me = await fetch(base + '/api/accounts/me', { headers: devCookie(token) });
            const sc2 = me.headers.get('set-cookie') || '';
            assert(me.status === 200 && /wp_account_token=/.test(sc2), '/me Cookie 会话失败');
            const out = await fetch(base + '/api/accounts/logout', { method: 'POST', headers: devCookie(token) });
            const sc3 = out.headers.get('set-cookie') || '';
            assert(/Max-Age=0/i.test(sc3), '退出未清除 Cookie：' + sc3);
            return '登录/续期/退出 Cookie 正常';
        });

        await check('开发者管理 API：列表 / 授权仅开发者可用', async () => {
            const guest = await api('/api/accounts/list');
            assert(guest.status === 401, '游客应 401，实际 ' + guest.status);
            const nonDev = await api('/api/accounts/list', { headers: { Authorization: 'Bearer ' + otherToken } });
            assert(nonDev.status === 403 && nonDev.data.code === 'developer_required', '非开发者应 403，实际 ' + nonDev.status);
            const list = await api('/api/accounts/list', { headers: { Authorization: 'Bearer ' + token } });
            assert(list.status === 200 && list.data.ok, '开发者列表失败：' + list.status);
            const first = list.data.accounts.find(a => a.username === username);
            const second = list.data.accounts.find(a => a.username === otherUsername);
            assert(first && first.isDeveloper === true && second && second.isDeveloper === false, '列表角色不正确');
            assert(!JSON.stringify(list.data.accounts).includes('passwordHash'), '列表泄露密码哈希');
            const deny = await api('/api/accounts/set-developer', json('POST', { username: otherUsername, isDeveloper: true }, otherToken));
            assert(deny.status === 403, '非开发者不该能授权：' + deny.status);
            return '游客 401 / 非开发者 403 / 列表安全';
        });

        await check('开发者管理：可设置/取消其他账号开发者；至少保留一名开发者', async () => {
            const promote = await api('/api/accounts/set-developer', json('POST', { username: otherUsername, isDeveloper: true }, token));
            assert(promote.status === 200 && promote.data.account && promote.data.account.isDeveloper === true, '设置开发者失败：' + JSON.stringify(promote.data));
            const me2 = await api('/api/accounts/me', { headers: { Authorization: 'Bearer ' + otherToken } });
            assert(me2.data.account.isDeveloper === true, '被授权账号 /me 未更新');
            const list2 = await api('/api/accounts/list', { headers: { Authorization: 'Bearer ' + otherToken } });
            assert(list2.status === 200, '新开发者不能访问列表');
            const demoteOther = await api('/api/accounts/set-developer', json('POST', { username: otherUsername, isDeveloper: false }, token));
            assert(demoteOther.status === 200 && demoteOther.data.account.isDeveloper === false, '取消开发者失败');
            const denyAfter = await api('/api/accounts/list', { headers: { Authorization: 'Bearer ' + otherToken } });
            assert(denyAfter.status === 403, '取消后仍能访问开发者列表');
            const last = await api('/api/accounts/set-developer', json('POST', { id: devId, isDeveloper: false }, token));
            assert(last.status === 400 && last.data.code === 'last_developer', '应拒绝移除最后一名开发者：' + JSON.stringify(last.data));
            return '授权/取消/保底均正确';
        });

        await check('页面与 API 门禁：阵型标注器 / 关卡编辑器仅开发者可访问', async () => {
            for (const p of ['/formation_editor/index.html', '/campaign_editor/index.html']) {
                const guest = await api(p);
                assert(guest.status === 403 && guest.text.includes('需要开发者权限'), p + ' 游客应 403');
                const nonDev = await api(p, { headers: devCookie(otherToken) });
                assert(nonDev.status === 403, p + ' 非开发者应 403，实际 ' + nonDev.status);
                const dev = await api(p, { headers: devCookie(token) });
                assert(dev.status === 200, p + ' 开发者应 200，实际 ' + dev.status);
            }
            const upper = await api('/Formation_Editor/index.html');
            assert(upper.status === 403, '大小写变体不应绕过门禁：' + upper.status);
            for (const p of ['/api/formation-ranges', '/api/campaigns']) {
                const guest = await api(p);
                assert(guest.status === 401, p + ' 游客应 401，实际 ' + guest.status);
                const nonDev = await api(p, { headers: { Authorization: 'Bearer ' + otherToken } });
                assert(nonDev.status === 403, p + ' 非开发者应 403，实际 ' + nonDev.status);
                const dev = await api(p, { headers: { Authorization: 'Bearer ' + token } });
                assert(dev.status === 200, p + ' 开发者应 200，实际 ' + dev.status);
            }
            return '编辑器页面/API 均只对开发者开放';
        });

        await check('/bugs.html 公共 BUG 板可访问', async () => {
            const { status, text } = await api('/bugs.html');
            assert(status === 200 && /公共 BUG 板/.test(text) && /api\/bugs/.test(text), '页面内容不对');
            return 'HTTP 200';
        });

        await check('账号/服务端源码不被静态服务暴露（403）', async () => {
            const a = await api('/server/accounts.js');
            const b = await api('/server/engine/match.js');
            assert(a.status === 403 && b.status === 403, `应 403，实际 ${a.status}/${b.status}`);
            // 生产安全事故回归：账号库（含 passwordSalt/passwordHash）、续玩密钥、部署/审阅文档不得被静态托管
            for (const p of ['/data/accounts.json', '/data/accounts-secret', '/data/accounts.json.bak', '/data/online-resume-secret',
                '/docs/%E9%83%A8%E7%BD%B2%E8%AF%B4%E6%98%8E.md', '/AGENTS.md', '/.deploy/warpiece.service']) {
                const r = await api(p);
                assert(r.status === 403, `${p} 应 403，实际 ${r.status}`);
            }
            return 'server/、data/accounts*、online-resume-secret、docs/、AGENTS.md、.deploy/ 均已拦截（403）';
        });

        let bugId = null;
        await check('BUG：确认未修复仍保留在公共列表', async () => {
            const created = await api('/api/bugs', json('POST', { text: '账号测试-确认未修复', page: '/bugs.html' }));
            assert(created.status === 200 && created.data.id, '创建 BUG 失败');
            bugId = created.data.id;
            const patched = await api('/api/bugs/' + encodeURIComponent(bugId), json('PATCH', { resolution: 'unfixed' }, token));
            assert(patched.status === 200 && patched.data.bug.confirmedUnfixed === true, 'unfixed 没生效');
            const list = await api('/api/bugs?limit=100');
            assert((list.data.items || []).some(b => b.id === bugId), '确认未修复的 BUG 不应从列表消失');
            return 'confirmedUnfixed=true / 仍在列表';
        });

        await check('BUG：确认修复后归档并从默认列表隐藏', async () => {
            const patched = await api('/api/bugs/' + encodeURIComponent(bugId), json('PATCH', { resolution: 'fixed' }, token));
            assert(patched.status === 200 && patched.data.bug.status === 'fixed', 'fixed 没生效');
            const list = await api('/api/bugs?limit=100');
            assert(!(list.data.items || []).some(b => b.id === bugId), '已归档 BUG 仍在默认列表');
            const archived = await api('/api/bugs?limit=100&includeArchived=1');
            assert((archived.data.items || []).some(b => b.id === bugId), 'includeArchived 查不到归档 BUG');
            const detail = await api('/api/bugs/' + encodeURIComponent(bugId));
            assert(detail.status === 200 && detail.data.bug.archivedAt, '归档后详情应可审计');
            return '默认隐藏 / 归档可查';
        });

        await check('BUG 详情可下载（含完整快照）', async () => {
            const snap = { kind: 'warpiece-bug-snapshot', version: 1, collectedAt: new Date().toISOString(), save: { ok: 1 } };
            const created = await api('/api/bugs', json('POST', { text: '账号测试-快照', page: '/bugs.html', snapshot: snap }));
            const id = created.data.id;
            const one = await api('/api/bugs/' + encodeURIComponent(id));
            assert(one.status === 200 && one.data.bug.snapshot && one.data.bug.snapshot.save.ok === 1, '详情快照缺失');
            await api('/api/bugs/' + encodeURIComponent(id), { method: 'DELETE' });
            return '完整快照可读取';
        });
    } finally {
        try { if (bugId) await fetch(base + '/api/bugs/' + encodeURIComponent(bugId), { method: 'DELETE' }); } catch (_) {}
        if (server && !server.killed) server.kill();
        await sleep(300);
        try { fs.rmSync(accountsDir, { recursive: true, force: true }); } catch (_) {}
        try { fs.rmSync(bugsDir, { recursive: true, force: true }); } catch (_) {}
        try { fs.rmSync(ipTestDir, { recursive: true, force: true }); } catch (_) {}
    }

    console.log('\n' + '─'.repeat(46));
    console.log(`账号系统 / 公共 BUG 板 API 测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error('测试异常:', err); process.exit(2); });
