#!/usr/bin/env node
/** 临时诊断：主题变量是否生效 */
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
    const theme = process.argv[2] || 'parchment';
    const page = process.argv[3] || '/start.html';
    const edgePath = findEdge();
    const port = await freePort(), debugPort = await freePort();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-theme-diag-'));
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
        await cdp.send('Page.navigate', { url: base + page + (process.argv[4] === 'set' ? '' : '?ui=' + theme) });
        await waitFor(async () => (await evalJS('document.readyState')) === 'complete', 30000, 'page');
        await sleep(1200);
        if (process.argv[4] === 'set') {
            await evalJS(`window.UITheme.set(${JSON.stringify(theme)}); true`);
            await sleep(1200);
        }
        const bgLoaded = await evalJS(`new Promise(res => {
            const im = new Image();
            im.onload = () => res({ ok: true, w: im.naturalWidth, h: im.naturalHeight, src: im.src });
            im.onerror = () => res({ ok: false, src: im.src });
            im.src = 'images/ui/start-bg.jpg';
        })`);
        console.log('bgLoaded', JSON.stringify(bgLoaded));
        if (process.argv[4] === 'shot') {
            const r1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(ROOT, '.out', 'ui-preview', 'diag-before.png'), Buffer.from(r1.data, 'base64'));
            await evalJS(`(() => {
                const m = document.getElementById('main-screen');
                m.style.backgroundImage = "url('images/ui/start-bg.jpg')";
                m.style.backgroundSize = 'cover';
                m.style.backgroundPosition = 'center';
                return true;
            })()`);
            await sleep(800);
            const r2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(ROOT, '.out', 'ui-preview', 'diag-after.png'), Buffer.from(r2.data, 'base64'));
            console.log('shots saved');
        }
        const info = await evalJS(`(() => {
            const html = document.documentElement;
            const cs = getComputedStyle(html);
            const links = [...document.querySelectorAll('link[data-ui-theme]')].map(l => ({ href: l.getAttribute('href'), ok: !!l.sheet }));
            const primary = document.querySelector('.menu-button.primary');
            const pc = primary ? getComputedStyle(primary) : null;
            let matched = [];
            if (primary) {
                for (const s of document.styleSheets) {
                    let rules; try { rules = [...s.cssRules]; } catch (_) { continue; }
                    for (const r of rules) {
                        if (!r.selectorText) continue;
                        let hit = false;
                        try { hit = primary.matches(r.selectorText); } catch (_) { hit = false; }
                        if (hit && (r.style.background || r.style.backgroundColor)) {
                            matched.push((s.href ? s.href.split('/').pop() : 'inline') + ' | ' + r.selectorText + ' | ' + (r.style.background || r.style.backgroundColor));
                        }
                    }
                }
            }
            return {
                htmlClass: html.className,
                links,
                matched,
                sheets: [...document.styleSheets].map(s => (s.href ? s.href.split('/').slice(-2).join('/') : 'inline') + ':' + (s.cssRules ? s.cssRules.length : 'x')),
                headChildren: [...document.head.children].map(n => n.tagName + (n.getAttribute && (n.getAttribute('href') || n.getAttribute('src')) ? '[' + (n.getAttribute('href') || n.getAttribute('src')).split('/').pop() + ']' : '')),
                tAccent: cs.getPropertyValue('--t-accent').trim(),
                btnAccent: pc && pc.getPropertyValue('--t-accent').trim(),
                bodyAccent: getComputedStyle(document.body).getPropertyValue('--t-accent').trim(),
                inlineProbe: (() => {
                    if (!primary) return null;
                    const before = getComputedStyle(primary).backgroundColor;
                    primary.style.setProperty('background', 'var(--t-accent)');
                    const after = getComputedStyle(primary).backgroundColor;
                    primary.style.removeProperty('background');
                    return before + ' -> ' + after;
                })(),
                animations: document.getAnimations().map(a => (a.constructor && a.constructor.name) + ':' + (a.transitionProperty || '') + ':' + a.playState + ':' + (a.effect && a.effect.target && a.effect.target.className)),
                primaryBgFull: pc && pc.background,
                tTitle: cs.getPropertyValue('--t-title').trim(),
                tPanel: cs.getPropertyValue('--t-panel').trim(),
                primaryBg: pc && (pc.backgroundColor + ' / ' + pc.backgroundImage.slice(0, 80)),
                primaryBorder: pc && pc.borderTopColor,
                menuLayout: (() => {
                    const m = document.querySelector('.menu-buttons');
                    const g = document.querySelector('.menu-primary');
                    const bs = [...document.querySelectorAll('.menu-primary .menu-button')];
                    if (!m || !g) return null;
                    const r = el => { const b = el.getBoundingClientRect(); const c = getComputedStyle(el); return { w: Math.round(b.width), left: Math.round(b.left), flex: c.flex, minW: c.minWidth, maxW: c.maxWidth, pad: c.padding }; };
                    return { container: r(m), group: r(g), btn: bs.map(r), startContent: r(document.querySelector('.start-content')) };
                })(),
                bodyBg: getComputedStyle(document.body).backgroundImage.slice(0, 300),
                mainBg: (() => { const m = document.getElementById('main-screen'); if (!m) return null; const c = getComputedStyle(m); return c.backgroundImage.slice(0, 300) + ' | color=' + c.backgroundColor + ' | size=' + c.backgroundSize + ' | repeat=' + c.backgroundRepeat + ' | pos=' + c.backgroundPosition; })()
            };
        })()`);
        console.log(JSON.stringify(info, null, 2));
    } finally {
        try { if (cdp) cdp.ws.close(); } catch (_) {}
        try { if (edge) edge.kill(); } catch (_) {}
        try { server.kill(); } catch (_) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
