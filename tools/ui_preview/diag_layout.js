#!/usr/bin/env node
/** 临时诊断：打印左侧面板的 DOM/计算样式 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function findEdge() {
    return [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ].find(p => p && fs.existsSync(p));
}
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.on('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}
async function waitFor(fn, timeout = 30000, label = '') {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (_) {} await sleep(200); }
    throw new Error('超时 ' + label);
}
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map();
        ws.on('message', raw => { const m = JSON.parse(String(raw));
            if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id);
                m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } }); }
    static async connect(url) { const ws = new WebSocket(url, { perMessageDeflate: false });
        await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new CDP(ws); }
    send(method, params = {}) { const id = ++this.id;
        return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params })); }); }
}
(async () => {
    const edgePath = findEdge();
    const port = await freePort(), debugPort = await freePort();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-diag-'));
    const base = 'http://127.0.0.1:' + port;
    const server = spawn(process.execPath, ['server.js'], { cwd: ROOT,
        env: Object.assign({}, process.env, { PORT: String(port), ACCOUNTS_DIR: path.join(tmp, 'a'), BUGS_DIR: path.join(tmp, 'b') }),
        stdio: ['ignore', 'ignore', 'ignore'] });
    let edge = null, cdp = null;
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 25000, 'server');
        edge = spawn(edgePath, ['--disable-gpu', '--no-first-run', '--disable-extensions',
            '--user-data-dir=' + path.join(tmp, 'p'), '--remote-debugging-port=' + debugPort,
            '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore' });
        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 25000, 'edge');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
        const evalJS = async (e) => { const r = await cdp.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
        const clickText = async (t) => { const ok = await evalJS(`(() => { const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes(${JSON.stringify(t)})); if(!b) return false; b.click(); return true; })()`);
            if (!ok) throw new Error('no button ' + t); await sleep(500); };
        await cdp.send('Page.navigate', { url: base + '/start.html' });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'start');
        await sleep(500);
        await clickText('热座对战'); await clickText('开始新游戏');
        await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'index');
        await waitFor(async () => await evalJS(`typeof game !== 'undefined'`), 25000, 'game');
        await sleep(500);
        await clickText('排兵布阵');
        await waitFor(async () => await evalJS(`game.gameMode === 'deployment' && game.isPreparationPhase`), 25000, 'dep');
        await sleep(800);
        const info = await evalJS(`(() => {
            const q = s => document.querySelector(s);
            const rect = el => el ? (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() : null;
            const cs = el => el ? (() => { const c = getComputedStyle(el); return { display: c.display, opacity: c.opacity, visibility: c.visibility, bg: c.backgroundColor, border: c.borderTopWidth + ' ' + c.borderTopColor }; })() : null;
            return {
                innerWidth: window.innerWidth, innerHeight: window.innerHeight,
                gameArea: rect(q('.game-area')), mainContent: rect(q('.main-content')),
                leftPanel: rect(q('.left-panel')), leftCs: cs(q('.left-panel')),
                unitInfo: rect(q('#unit-info-container')), unitInfoCs: cs(q('#unit-info-container')),
                unitInfoInline: q('#unit-info-container') && q('#unit-info-container').getAttribute('style'),
                prepUi: rect(q('#preparation-phase-ui')), prepCs: cs(q('#preparation-phase-ui')),
                centerPanel: rect(q('.center-panel')), rightPanel: rect(q('.right-panel')),
                bodyClass: document.body.className
            };
        })()`);
        console.log(JSON.stringify(info, null, 2));
    } finally {
        try { if (cdp) cdp.ws.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
