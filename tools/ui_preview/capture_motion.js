#!/usr/bin/env node
/**
 * A 主题动态效果录制：开始页氛围动画 → GIF + 按钮 hover 特写。
 *
 * 用法：node tools/ui_preview/capture_motion.js
 * 输出：
 *   .out/ui-preview/motion/start-*.jpg
 *   docs/images/ui-preview/parchment-motion.gif
 *   docs/images/ui-preview/parchment-hover.png
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, '.out', 'ui-preview');
const FRAMES = path.join(OUT, 'motion');
const DOCS = path.join(ROOT, 'docs', 'images', 'ui-preview');
fs.mkdirSync(FRAMES, { recursive: true });
fs.mkdirSync(DOCS, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
function findEdge() {
    return [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ].find(p => p && fs.existsSync(p));
}
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer(); s.on('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}
async function waitFor(fn, timeout = 30000, label = '') {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(200); }
    throw new Error('超时 ' + label);
}
class CDP {
    constructor(ws) {
        this.ws = ws; this.id = 0; this.pending = new Map();
        ws.on('message', raw => {
            const m = JSON.parse(String(raw));
            if (m.id && this.pending.has(m.id)) {
                const p = this.pending.get(m.id); this.pending.delete(m.id);
                m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
            } else if (m.method && this.onEvent) this.onEvent(m);
        });
    }
    static async connect(url) {
        const ws = new WebSocket(url, { perMessageDeflate: false });
        await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
        return new CDP(ws);
    }
    send(method, params = {}) {
        const id = ++this.id;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
}

(async () => {
    const edgePath = findEdge();
    if (!edgePath) { console.error('找不到 Edge'); process.exit(2); }
    const port = await freePort();
    const debugPort = await freePort();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-motion-'));
    const base = 'http://127.0.0.1:' + port;
    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            PORT: String(port),
            ACCOUNTS_DIR: path.join(tmp, 'accounts'),
            BUGS_DIR: path.join(tmp, 'bugs'),
            SAVES_DIR: path.join(tmp, 'saves')
        }),
        stdio: ['ignore', 'ignore', 'ignore']
    });
    let edge = null, cdp = null;
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 25000, 'server');
        edge = spawn(edgePath, [
            '--disable-gpu', '--no-first-run', '--disable-extensions',
            '--user-data-dir=' + path.join(tmp, 'edge-profile'),
            '--remote-debugging-port=' + debugPort,
            '--window-size=1600,1000', 'about:blank'
        ], { stdio: 'ignore' });
        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 25000, 'Edge');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        cdp.onEvent = (m) => {
            if (m.method === 'Page.javascriptDialogOpening') cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
        };
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        // 开发者账号：开始页显示完整入口（含关卡编辑器 / 阵型标注器）
        const devReg = await (await fetch(base + '/api/accounts/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'motion_dev_' + Date.now().toString(36), password: 'motion-dev-123', displayName: '动效开发者' })
        })).json();
        if (!devReg || !devReg.token || !devReg.account || !devReg.account.isDeveloper) {
            throw new Error('动效录制用开发者账号注册失败：' + JSON.stringify(devReg));
        }
        await cdp.send('Network.enable').catch(() => {});
        await cdp.send('Network.setCookie', {
            name: 'wp_account_token', value: devReg.token, url: base, path: '/', httpOnly: true, sameSite: 'Lax'
        });
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `try {
                localStorage.setItem('warpiece.account.token', ${JSON.stringify(devReg.token)});
                localStorage.setItem('warpiece.account.profile', ${JSON.stringify(JSON.stringify(devReg.account))});
            } catch (e) {}`
        });
        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || '页面异常');
            return r.result.value;
        };
        await cdp.send('Page.navigate', { url: base + '/start.html?ui=parchment' });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 30000, 'start');
        // 等入场动画全部结束（最后一枚按钮 ~0.9s + 0.7s）
        await sleep(2600);

        // 1) 悬停特写：鼠标移到「热座对战」
        const rect = await evalJS(`(() => { const b = document.getElementById('hotseat-btn'); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
        await sleep(650);
        const hoverShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(DOCS, 'parchment-hover.png'), Buffer.from(hoverShot.data, 'base64'));
        console.log('saved parchment-hover.png');
        // 鼠标移开，避免 hover 状态进入 GIF
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 20, y: 500 });
        await sleep(600);

        // 2) 氛围动画帧：每 260ms 一帧，共 12 帧
        const count = 12;
        for (let i = 0; i < count; i++) {
            const r = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
            const file = path.join(FRAMES, 'start-' + String(i).padStart(2, '0') + '.jpg');
            fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
            await sleep(260);
        }
        console.log('captured', count, 'frames');
    } finally {
        try { if (cdp) cdp.ws.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
    }
})().catch(err => { console.error(err); process.exit(1); });
