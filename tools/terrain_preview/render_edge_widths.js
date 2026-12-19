#!/usr/bin/env node
/**
 * 生成固定 3px 等高边缘截图（旧 3/4/5/6 档位已按用户要求移除）。
 * 用法：node tools/terrain_preview/render_edge_widths.js
 * 输出：.out/edge-widths/raw-3.png
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, '.out', 'edge-widths');
fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
function findEdge() {
    return [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ].find(p => p && fs.existsSync(p));
}
function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.on('error', reject);
        s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    });
}
async function waitFor(fn, timeout = 25000, label = '条件') {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        try { const v = await fn(); if (v) return v; } catch (_) {}
        await sleep(180);
    }
    throw new Error('超时：' + label);
}
class CDP {
    constructor(ws) {
        this.ws = ws; this.id = 0; this.pending = new Map();
        ws.on('message', raw => {
            const m = JSON.parse(String(raw));
            if (m.id && this.pending.has(m.id)) {
                const p = this.pending.get(m.id); this.pending.delete(m.id);
                m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
            }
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
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-edge-preview-'));
    const base = 'http://127.0.0.1:' + port;
    const server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: Object.assign({}, process.env, {
            PORT: String(port),
            ACCOUNTS_DIR: path.join(tmp, 'accounts'),
            BUGS_DIR: path.join(tmp, 'bugs')
        }),
        stdio: ['ignore', 'ignore', 'ignore']
    });
    let edge = null, cdp = null;
    try {
        await waitFor(async () => (await fetch(base + '/api/health')).ok, 20000, 'server');
        edge = spawn(edgePath, [
            '--disable-gpu', '--no-first-run', '--disable-extensions',
            '--user-data-dir=' + path.join(tmp, 'edge-profile'),
            '--remote-debugging-port=' + debugPort,
            '--window-size=1500,1000', 'about:blank'
        ], { stdio: 'ignore' });
        const target = await waitFor(async () => {
            const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
            return list.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null;
        }, 20000, 'Edge');
        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || '页面异常');
            return r.result.value;
        };
        const clickText = async (text) => {
            const ok = await evalJS(`(() => {
                const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes(${JSON.stringify(text)}));
                if (!b) return false; b.click(); return true;
            })()`);
            if (!ok) throw new Error('找不到按钮：' + text);
            await sleep(500);
        };

        await cdp.send('Page.navigate', { url: base + '/start.html' });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 25000, 'start');
        await sleep(500);
        await clickText('热座对战');
        await clickText('开始新游戏');
        await waitFor(async () => (await evalJS('location.pathname')) === '/index.html', 25000, 'index');
        await waitFor(async () => await evalJS(`typeof game !== 'undefined'`), 25000, 'game');
        await sleep(500);
        await clickText('排兵布阵');
        await waitFor(async () => await evalJS(`game.gameMode === 'deployment' && game.isPreparationPhase`), 25000, 'deployment');
        await sleep(700);

        // 关掉提示和面板；确保高度数字关闭
        await evalJS(`(() => {
            game.gridManager.showHeightEdges = true;
            game.gridManager.showGridLines = true;
            game.gridManager.closeStylePanel();
            game.gridManager.heightDisplayActive = false;
            game.gridManager._setHeightLabelsVisible(false);
            const m = document.getElementById('message'); if (m) m.style.display = 'none';
            return true;
        })()`);
        await sleep(300);
        const meta = await evalJS(`(() => {
            const r = document.querySelector('.grid').getBoundingClientRect();
            return { innerWidth: window.innerWidth, innerHeight: window.innerHeight, rect: { x: r.left, y: r.top, width: r.width, height: r.height } };
        })()`);
        fs.writeFileSync(path.join(OUT, 'meta.json'), JSON.stringify(meta));

        for (const w of [3]) {
            await evalJS(`game.gridManager.setHeightEdgeWidth(${w}); true`);
            await sleep(300);
            const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(OUT, `raw-${w}.png`), Buffer.from(r.data, 'base64'));
            console.log('saved raw-' + w + '.png');
        }
        // 额外抓一张“边缘+格线全关”的图，用于检查格子接缝
        await evalJS(`(() => {
            game.gridManager.showHeightEdges = false;
            game.gridManager.showGridLines = false;
            game.gridManager._applyDisplayOptions();
            return true;
        })()`);
        await sleep(300);
        const off = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(OUT, 'raw-off.png'), Buffer.from(off.data, 'base64'));
        console.log('saved raw-off.png');
        const gaps = await evalJS(`(() => {
            const rect = id => document.getElementById(id).getBoundingClientRect();
            const out = [];
            for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
                const a = rect('cell-' + r + '-' + c);
                const b = rect('cell-' + r + '-' + (c + 1));
                const d = rect('cell-' + (r + 1) + '-' + c);
                out.push({ r, c, gx: +(b.left - a.right).toFixed(3), gy: +(d.top - a.bottom).toFixed(3), w: +a.width.toFixed(3), h: +a.height.toFixed(3) });
            }
            return out;
        })()`);
        console.log('gaps:', JSON.stringify(gaps));
    } finally {
        try { if (cdp) cdp.ws.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
    }
})().catch(err => { console.error(err); process.exit(1); });
