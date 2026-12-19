#!/usr/bin/env node
/**
 * bug_api_test.js — BUG 速记服务端 API 测试（真实 server.js + fetch，无浏览器）
 *
 * 覆盖「附带对局快照」的服务端契约：
 *  - POST 带 snapshot：落盘、响应只回 snapshotMeta（不回完整快照）
 *  - GET 列表不带完整快照，只带 snapshotMeta / hasSnapshot
 *  - GET /api/bugs/:id 才回完整快照（下载/排查用）
 *  - PATCH 状态不影响快照
 *  - 快照体积超限 413、结构非法 400、且不落盘
 *  - data/bugs/ 不在静态服务里暴露（403）
 *
 * 用法：node tests/bug_api_test.js
 * 退出码：0 全通过，1 有失败，2 环境问题
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');

const ROOT = path.resolve(__dirname, '..');
const BUGS_DIR = path.join(ROOT, 'data', 'bugs');

const results = [];
function check(name, fn) {
    return Promise.resolve().then(fn).then(
        (detail) => {
            results.push({ ok: true, name, detail });
            console.log('  ✅ ' + name + (detail ? ' — ' + detail : ''));
        },
        (err) => {
            results.push({ ok: false, name, detail: err.message });
            console.log('  ❌ ' + name + ' — ' + err.message);
        }
    );
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, timeout = 15000, label = '条件') {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeout) {
        try {
            const v = await fn();
            if (v) return v;
        } catch (err) { lastErr = err; }
        await sleep(150);
    }
    throw new Error('等待超时：' + label + (lastErr ? '（' + lastErr.message + '）' : ''));
}

function countBugFiles() {
    try {
        return fs.readdirSync(BUGS_DIR).filter(f => f.endsWith('.json')).length;
    } catch (_) {
        return 0;
    }
}

async function main() {
    const port = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const created = [];
    let serverProc = null;

    async function api(p, options) {
        const res = await fetch(base + p, options);
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { /* ignore */ }
        return { status: res.status, data };
    }
    const postBug = (body) => api('/api/bugs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });

    try {
        serverProc = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: Object.assign({}, process.env, { PORT: String(port) }),
            stdio: ['ignore', 'pipe', 'pipe']
        });
        await waitFor(async () => {
            const { data } = await api('/api/health');
            return data && data.ok;
        }, 20000, 'server.js 启动');

        const snapshot = {
            kind: 'warpiece-bug-snapshot',
            version: 1,
            collectedAt: new Date().toISOString(),
            page: { path: '/index.html', title: 'War Piece' },
            client: { userAgent: 'node-bug-api-test' },
            game: {
                kind: 'war-piece-main', gameMode: 'deployment', phase: 'battle',
                currentPlayerId: 2, round: 5, isOnlineMode: true, authorityMode: true
            },
            save: { pieces: [{ id: 'p1', row: 1, col: 2 }], grid: [[0]] },
            authority: { at: new Date().toISOString(), meta: { phase: 'battle' }, save: { pieces: [] } },
            errors: [{ type: 'error', message: 'boom' }],
            warnings: []
        };

        await check('健康检查可用', async () => {
            const { status, data } = await api('/api/health');
            assert(status === 200 && data.ok === true, 'health 不对');
            return 'ok';
        });

        let plainId = null;
        await check('POST 不带快照：正常保存，hasSnapshot=false', async () => {
            const { status, data } = await postBug({ text: 'API 测试-无快照', page: '/start.html' });
            assert(status === 200 && data.ok && data.id, '保存失败：' + JSON.stringify(data));
            plainId = data.id;
            created.push(plainId);
            assert(data.bug.hasSnapshot === false, 'hasSnapshot 应为 false');
            assert(!data.bug.snapshot, '响应里不应带完整快照');
            return plainId;
        });

        let snapId = null;
        await check('POST 带快照：落盘 + 响应只回 snapshotMeta', async () => {
            const before = countBugFiles();
            const { status, data } = await postBug({ text: 'API 测试-含快照', page: '/index.html', snapshot });
            assert(status === 200 && data.ok && data.id, '保存失败：' + JSON.stringify(data).slice(0, 200));
            snapId = data.id;
            created.push(snapId);
            assert(countBugFiles() === before + 1, '应新增 1 个 BUG 文件');
            assert(data.bug.hasSnapshot === true, 'hasSnapshot 应为 true');
            assert(!data.bug.snapshot, '响应里不应带完整快照');
            const meta = data.bug.snapshotMeta;
            assert(meta && meta.bytes > 100, 'snapshotMeta.bytes 不对：' + JSON.stringify(meta));
            assert(meta.gameMode === 'deployment' && meta.currentPlayerId === 2 && meta.round === 5,
                'snapshotMeta 关键信息不对：' + JSON.stringify(meta));
            assert(meta.hasSave === true && meta.hasAuthoritySnapshot === true, 'snapshotMeta 的 hasSave/hasAuthoritySnapshot 不对');
            assert(meta.errors === 1, 'snapshotMeta.errors 应为 1');
            return snapId + ' / ' + Math.round(meta.bytes / 1024) + 'KB';
        });

        await check('GET 列表：只带 snapshotMeta，不带完整快照', async () => {
            const { status, data } = await api('/api/bugs?limit=50');
            assert(status === 200 && data.ok, '列表读取失败');
            const withSnap = (data.items || []).find(b => b.id === snapId);
            const noSnap = (data.items || []).find(b => b.id === plainId);
            assert(withSnap, '列表里找不到刚存的 BUG');
            assert(withSnap.hasSnapshot === true && withSnap.snapshotMeta, '列表项应带 snapshotMeta');
            assert(!('snapshot' in withSnap), '列表项不应带完整快照');
            assert(noSnap && noSnap.hasSnapshot === false, '无快照项的 hasSnapshot 应为 false');
            return '列表 ' + data.items.length + ' 条';
        });

        await check('GET /api/bugs/:id：回完整快照，内容一致', async () => {
            const { status, data } = await api('/api/bugs/' + encodeURIComponent(snapId));
            assert(status === 200 && data.ok && data.bug, '读取失败');
            assert(data.bug.snapshot, '应带完整快照');
            assert(JSON.stringify(data.bug.snapshot) === JSON.stringify(snapshot), '快照内容与提交的不一致');
            return '快照 ' + Math.round(JSON.stringify(data.bug.snapshot).length / 1024) + 'KB';
        });

        await check('PATCH 状态：不影响快照，响应仍只回摘要', async () => {
            const { status, data } = await api('/api/bugs/' + encodeURIComponent(snapId), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'fixed' })
            });
            assert(status === 200 && data.ok, 'PATCH 失败');
            assert(data.bug.status === 'fixed', '状态没改');
            assert(!data.bug.snapshot, 'PATCH 响应不应带完整快照');
            const one = await api('/api/bugs/' + encodeURIComponent(snapId));
            assert(one.data.bug.snapshot, 'PATCH 后快照丢了');
            return 'open → fixed，快照保留';
        });

        await check('快照超限（>5MB）：413 且不落盘', async () => {
            const before = countBugFiles();
            const huge = {
                kind: 'warpiece-bug-snapshot', version: 1,
                save: { blob: 'x'.repeat(6 * 1024 * 1024) }
            };
            const { status, data } = await postBug({ text: 'API 测试-超大快照', snapshot: huge });
            assert(status === 413, '应返回 413，实际 ' + status + ' ' + JSON.stringify(data).slice(0, 120));
            assert(countBugFiles() === before, '超限请求不应落盘');
            return 'status=' + status;
        });

        await check('请求体超过 8MB：返回 JSON 413（不是 HTML 错误页）', async () => {
            const before = countBugFiles();
            const huge = {
                kind: 'warpiece-bug-snapshot', version: 1,
                save: { blob: 'x'.repeat(9 * 1024 * 1024) }
            };
            const { status, data } = await postBug({ text: 'API 测试-超 8MB', snapshot: huge });
            assert(status === 413, '应返回 413，实际 ' + status);
            assert(data && data.ok === false && /太大/.test(String(data.error || '')), '错误体应是 JSON：' + JSON.stringify(data).slice(0, 120));
            assert(countBugFiles() === before, '超限请求不应落盘');
            return 'status=' + status + ' / ' + data.error;
        });

        await check('快照结构非法（数组）：400', async () => {
            const { status } = await postBug({ text: 'API 测试-非法快照', snapshot: [1, 2, 3] });
            assert(status === 400, '应返回 400，实际 ' + status);
            return 'status=' + status;
        });

        await check('data/bugs/ 文件不被静态服务暴露（403）', async () => {
            const { status } = await api('/data/bugs/' + encodeURIComponent(snapId + '.json'));
            assert(status === 403, '应 403，实际 ' + status);
            return 'status=' + status;
        });

        await check('删除 BUG（含快照）后 404', async () => {
            for (const id of [snapId, plainId]) {
                const del = await api('/api/bugs/' + encodeURIComponent(id), { method: 'DELETE' });
                assert(del.status === 200 && del.data.ok, '删除失败：' + id);
            }
            const one = await api('/api/bugs/' + encodeURIComponent(snapId));
            assert(one.status === 404, '删除后应 404，实际 ' + one.status);
            return '已清理测试数据';
        });
    } finally {
        // 兜底清理（失败的用例也可能留下记录）
        for (const id of created) {
            try { await fetch(base + '/api/bugs/' + encodeURIComponent(id), { method: 'DELETE' }); } catch (_) { /* ignore */ }
        }
        if (serverProc && !serverProc.killed) serverProc.kill();
        await sleep(300);
    }

    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(46));
    console.log('BUG API 测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
}

main().catch((err) => {
    console.error('BUG API 测试脚本出错：', err && err.stack || err);
    process.exit(2);
});
