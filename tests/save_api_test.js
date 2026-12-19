#!/usr/bin/env node
/**
 * save_api_test.js — 存档服务端下线校验（本机账号存档改造）
 *
 * 目标：确认服务器不再保存/提供游戏存档，旧 /api/saves 全方法返回 410 JSON；
 * 地图/关卡包 API 与健康检查不受影响；游戏页/开始页确实加载本机存档模块与账号会话；
 * 重复启动/请求不会在服务器 data/saves 或 SAVES_DIR 写出任何文件。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const ROOT = path.resolve(__dirname, '..');
function freePort() { return new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); }); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 20000, label = '') { const end = Date.now() + timeout; let last; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await sleep(150); } throw new Error('超时：' + label + (last ? ' / ' + last.message : '')); }
const results = [];
async function check(name, fn) {
    try { const detail = await fn(); results.push({ ok: true, name }); console.log('  OK    ' + name + (detail ? ' — ' + detail : '')); }
    catch (e) { results.push({ ok: false, name, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-save-legacy-'));
    const legacyDir = path.join(tmp, 'legacy-saves');
    const beforeDataSaves = (() => { try { return fs.readdirSync(path.join(ROOT, 'data', 'saves')).sort(); } catch (_) { return []; } })();
    const port = await freePort();
    const base = 'http://127.0.0.1:' + port;
    let proc = null;
    const boot = async () => {
        proc = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: { ...process.env, PORT: String(port), SAVES_DIR: legacyDir, ACCOUNTS_DIR: path.join(tmp, 'accounts'), BUGS_DIR: path.join(tmp, 'bugs') },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server boot');
    };
    const stop = async () => { if (!proc) return; try { proc.kill(); } catch (_) {} await sleep(350); proc = null; };
    const methods = [
        ['GET', '/api/saves', null],
        ['POST', '/api/saves', JSON.stringify({ n: '旧接口存档', _v: '3.0', type: 'game_save', w: 1, h: 1, g: 'd' })],
        ['GET', '/api/saves/old.json', null],
        ['DELETE', '/api/saves/old.json', null],
        ['POST', '/api/saves/', JSON.stringify({ name: '旧接口存档2' })]
    ];
    try {
        await boot();
        console.log('\n存档服务端下线 / 本机存储改造校验');
        console.log('='.repeat(52));

        await check('01 旧 /api/saves 全方法返回 410 JSON，明确提示已改为按账号存本机', async () => {
            for (const [method, url, body] of methods) {
                const res = await fetch(base + url, {
                    method,
                    headers: body ? { 'Content-Type': 'application/json' } : {},
                    body: body || undefined
                });
                const data = await res.json().catch(() => null);
                assert(res.status === 410, method + ' ' + url + ' 应 410，实际 ' + res.status);
                assert(data && data.code === 'saves_local_only' && /按账号保存在玩家本机|本机浏览器/.test(data.error || ''), method + ' ' + url + ' 响应不对：' + q(data));
            }
            return methods.length + ' 个方法全部 410 + code=saves_local_only';
        });

        await check('02 服务器不再创建/写入存档目录：SAVES_DIR 与 data/saves 均无新增文件', async () => {
            assert(!fs.existsSync(legacyDir), '不应创建旧 SAVES_DIR：' + legacyDir);
            const after = (() => { try { return fs.readdirSync(path.join(ROOT, 'data', 'saves')).sort(); } catch (_) { return []; } })();
            assert(JSON.stringify(after) === JSON.stringify(beforeDataSaves), 'data/saves 被写入：' + q({ before: beforeDataSaves, after }));
            return 'legacyDir 不存在；data/saves 保持 ' + q(after);
        });

        await check('03 地图/关卡包/健康检查不受影响（只移除游戏存档落盘）', async () => {
            const h = await (await fetch(base + '/api/health')).json();
            assert(h.ok && h.maps >= 1, 'health 异常：' + q(h));
            const maps = await fetch(base + '/api/maps');
            assert(maps.status === 200 && Array.isArray(await maps.json()), '地图列表应 200 数组');
            const map = await fetch(base + '/api/maps/' + encodeURIComponent('完全平原.json'));
            assert(map.status === 200, '地图读取应 200，实际 ' + map.status);
            const camp = await fetch(base + '/api/campaigns');
            assert(camp.status === 401, '关卡包仍应保持开发者门禁（未登录 401），实际 ' + camp.status);
            return 'health ok / maps 200 / campaigns 401（门禁保留）';
        });

        await check('04 页面已接入本机存档与账号会话，且不再调用服务器存档 API', async () => {
            const start = await (await fetch(base + '/start.html')).text();
            const index = await (await fetch(base + '/index.html')).text();
            const api = fs.readFileSync(path.join(ROOT, 'utils', 'api_client.js'), 'utf8');
            for (const token of ['utils/local_save_store.js', 'utils/save_file.js', 'utils/account_session.js', 'LocalSaveStore', '本机']) {
                assert(start.includes(token), 'start.html 缺少本机存档痕迹：' + token);
            }
            for (const token of ['utils/local_save_store.js', 'utils/account_session.js', 'ui/account_panel.js', 'data-account-bar="off"']) {
                assert(index.includes(token), 'index.html 缺少本机存档/账号弹窗痕迹：' + token);
            }
            assert(!start.includes('/api/saves'), 'start.html 不应再调用 /api/saves');
            assert(!api.includes('/api/saves'), 'api_client.js 不应再提供 /api/saves 方法');
            assert(api.includes('local_save_store.js'), 'api_client.js 应说明已改为本机存档');
            return 'start/index 均含本机存档脚本；无 /api/saves 调用点';
        });

        await check('05 重启服务后旧接口仍 410（无任何服务器存档状态/目录）', async () => {
            await stop(); await boot();
            const res = await fetch(base + '/api/saves');
            const data = await res.json();
            assert(res.status === 410 && data.code === 'saves_local_only', '重启后接口行为变化：' + res.status);
            assert(!fs.existsSync(legacyDir), '重启后不应出现存档目录');
            return '重启后 410 JSON；无新目录';
        });
    } finally {
        await stop();
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
    }
    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(52));
    console.log('存档服务端下线校验结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
