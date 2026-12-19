#!/usr/bin/env node
/**
 * formation_editor_ui_test.js — 阵型标注器界面验证（v3：方向属性 / 阵眼 @ / 无框选 / 服务端存档 / BUG 速记）
 *
 * 用 headless Edge + DevTools 协议（CDP）驱动真实页面，不依赖 playwright/puppeteer：
 *   1. 起一份 server.js（随机端口），从 http 打开 formation_editor/index.html
 *   2. 发真实 pointer/keyboard 事件：点/拖/框选/连线/导出/刷新恢复/服务端保存与载入/BUG 速记
 *   3. 收集页面未捕获异常与 console.error；最后截图
 *
 * 用法：node tests/formation_editor_ui_test.js [--shot <png 输出路径>]
 * 退出码：0 全通过，1 有失败，2 环境问题（找不到 Edge / 服务起不来）
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const EDITOR_PATH = '/formation_editor/index.html';

/* ───────── 小工具 ───────── */

function findEdge() {
    const candidates = [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        '/usr/bin/microsoft-edge',
        '/usr/bin/google-chrome',
    ];
    return candidates.find(p => p && fs.existsSync(p)) || null;
}

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, { timeout = 20000, interval = 200, label = '条件' } = {}) {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < timeout) {
        try {
            const v = await fn();
            if (v) return v;
        } catch (err) { lastErr = err; }
        await sleep(interval);
    }
    throw new Error('等待超时：' + label + (lastErr ? '（最后一次错误：' + lastErr.message + '）' : ''));
}

async function httpJson(url, options) {
    const res = await fetch(url, options);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { /* ignore */ }
    return { status: res.status, data };
}

/* ───────── CDP 客户端 ───────── */

class CDP {
    constructor(ws) {
        this.ws = ws;
        this.nextId = 0;
        this.pending = new Map();
        this.listeners = new Map();
        ws.on('message', (raw) => {
            let msg;
            try { msg = JSON.parse(String(raw)); } catch (_) { return; }
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject } = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message || 'CDP 错误'));
                else resolve(msg.result);
                return;
            }
            if (msg.method) for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
        });
        ws.on('close', () => {
            for (const { reject } of this.pending.values()) reject(new Error('CDP 连接已关闭'));
            this.pending.clear();
        });
    }

    static async connect(wsUrl) {
        const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
        await new Promise((resolve, reject) => {
            ws.once('open', resolve);
            ws.once('error', reject);
        });
        return new CDP(ws);
    }

    send(method, params = {}) {
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    on(method, fn) {
        if (!this.listeners.has(method)) this.listeners.set(method, []);
        this.listeners.get(method).push(fn);
    }

    close() { try { this.ws.close(); } catch (_) { /* ignore */ } }
}

/* ───────── 页面内注入的辅助函数 ───────── */

const PAGE_HELPERS = String.raw`(() => {
    const center = (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
    window.__t = {
        cell(r, c) { return document.querySelector('#grid .cell[data-row="' + r + '"][data-col="' + c + '"]'); },
        ev(type, el, extra) {
            const p = center(el);
            return new PointerEvent(type, Object.assign({
                bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
                button: 0, buttons: 1, clientX: p.x, clientY: p.y
            }, extra || {}));
        },
        down(r, c) { this.cell(r, c).dispatchEvent(this.ev('pointerdown', this.cell(r, c))); },
        over(r, c) { this.cell(r, c).dispatchEvent(this.ev('pointerover', this.cell(r, c))); },
        up() { window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true })); },
        tap(r, c) { this.down(r, c); this.up(); },
        drag(r1, c1, r2, c2) {
            this.down(r1, c1);
            const steps = Math.max(1, Math.max(Math.abs(r2 - r1), Math.abs(c2 - c1)));
            for (let i = 1; i <= steps; i++) {
                const t = i / steps;
                this.over(Math.round(r1 + (r2 - r1) * t), Math.round(c1 + (c2 - c1) * t));
            }
            this.up();
        },
        brush(name) { document.querySelector('.tool[data-brush="' + name + '"]').click(); },
        activeBrush() { const el = document.querySelector('.tool.active'); return el ? el.dataset.brush : null; },
        key(k) { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); },
        json() { return JSON.parse(document.getElementById('json-preview').textContent); },
        jsonStatus() { return document.getElementById('json-status').textContent; },
        status() { return document.getElementById('status').textContent; },
        cells() { return document.querySelectorAll('#grid .cell').length; },
        cls(r, c) { return this.cell(r, c).className; },
        text(r, c) { return this.cell(r, c).textContent; },
        svgLines() { return document.querySelectorAll('#link-layer line').length; },
        toolCount() { return document.querySelectorAll('.tool').length; },
        formCount() { return document.querySelectorAll('#form-list .form-item').length; },
        formationOptions() {
            const sel = document.getElementById('f-formation');
            return Array.from(sel.options).filter(o => o.value).map(o => ({ value: o.value, label: o.textContent }));
        },
        pickFormation(value) {
            const sel = document.getElementById('f-formation');
            sel.value = value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        },
        pickDirection(value) {
            const sel = document.getElementById('f-direction');
            if (!sel) return false;
            sel.value = value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        },
        directionValue() {
            const sel = document.getElementById('f-direction');
            return sel ? sel.value : null;
        },
        toolNames() {
            return Array.from(document.querySelectorAll('.tool')).map(el => el.dataset.brush);
        },
        pickFirstFormation() {
            const opt = this.formationOptions()[0];
            if (!opt) return null;
            this.pickFormation(opt.value);
            return opt;
        },
        setDocName(v) { const el = document.getElementById('doc-name'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); },
        setName(v) { const el = document.getElementById('f-name'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); },
        setType(v) { const el = document.getElementById('f-type'); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); },
        setDesc(v) { const el = document.getElementById('f-desc'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); },
        deleteCurrent() { document.getElementById('btn-delete').click(); },
        saveServer() { document.getElementById('btn-save-server').click(); },
        openServerList() { document.getElementById('btn-open-server').click(); },
        serverModalHidden() { return document.getElementById('server-modal').hidden; },
        docNameValue() { return document.getElementById('doc-name').value; },
        bugFabExists() { return !!document.getElementById('bn-fab'); },
        bugPanelHidden() { const p = document.getElementById('bn-panel'); return !p || p.hidden; },
        openBugPanel() { document.getElementById('bn-fab').click(); },
        closeBugPanel() { document.getElementById('bn-close').click(); },
        writeBug(text) { document.getElementById('bn-text').value = text; document.getElementById('bn-submit').click(); },
        bugListText() { return document.getElementById('bn-list').textContent; },
        snapshotState() {
            const cb = document.getElementById('bn-snapshot');
            const info = document.getElementById('bn-snapshot-info');
            return {
                exists: !!cb,
                disabled: cb ? !!cb.disabled : null,
                checked: cb ? !!cb.checked : null,
                info: info ? info.textContent : ''
            };
        },
        hookSnapshotDownload() {
            window.__snapDownload = null;
            const orig = URL.createObjectURL.bind(URL);
            URL.createObjectURL = (blob) => {
                const fr = new FileReader();
                fr.onload = () => { window.__snapDownload = String(fr.result); };
                fr.readAsText(blob);
                return orig(blob);
            };
            const proto = HTMLAnchorElement.prototype;
            const origClick = proto.click;
            proto.click = function () {
                if (this.download) { window.__snapDownloadName = this.download; return; }
                return origClick.call(this);
            };
            const btns = Array.from(document.querySelectorAll('#bn-list button')).filter(b => b.textContent === '下载快照');
            if (!btns.length) return false;
            btns[0].click();
            return true;
        },
        hasDownloadSnapshotButton() {
            return Array.from(document.querySelectorAll('#bn-list button')).some(b => b.textContent === '下载快照');
        },
        clearStorage() { localStorage.removeItem('warpiece.formationRanges.autosave.v1'); }
    };
    window.confirm = () => true;
    return true;
})()`;

/* ───────── 主流程 ───────── */

async function main() {
    const shotArgIdx = process.argv.indexOf('--shot');
    const shotPath = shotArgIdx > 0 ? path.resolve(process.argv[shotArgIdx + 1]) : path.join(os.tmpdir(), 'formation_editor_ui.png');

    const edge = findEdge();
    if (!edge) {
        console.error('找不到 Edge/Chrome 可执行文件，无法跑界面验证');
        process.exit(2);
    }

    const results = [];
    const check = (name, ok, detail) => {
        results.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) });
        console.log((ok ? '  OK    ' : '  FAIL  ') + name + (detail ? '  — ' + detail : ''));
    };

    const serverPort = await freePort();
    const debugPort = await freePort();
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'warpiece-edge-'));
    const accountsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'warpiece-dev-accounts-'));
    const pageErrors = [];
    const base = 'http://127.0.0.1:' + serverPort;
    const testDocName = 'UI测试存档-' + Date.now();
    const testBugText = 'UI测试BUG-' + Date.now();

    let serverProc = null;
    let edgeProc = null;
    let cdp = null;

    try {
        /* 1) 起服务器 */
        serverProc = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: Object.assign({}, process.env, { PORT: String(serverPort), ACCOUNTS_DIR: accountsDir }),
            stdio: ['ignore', 'pipe', 'pipe']
        });
        await waitFor(async () => {
            const { data } = await httpJson(base + '/api/health');
            return data && data.ok;
        }, { label: 'server.js 启动（端口 ' + serverPort + '）' });

        /* 2) 起 headless Edge */
        edgeProc = spawn(edge, [
            ...(process.env.HEADED ? [] : ['--headless=new']), '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            '--disable-extensions', '--disable-background-networking',
            '--user-data-dir=' + profileDir,
            '--remote-debugging-port=' + debugPort,
            '--window-size=1500,1150',
            'about:blank'
        ], { stdio: 'ignore' });

        const target = await waitFor(async () => {
            const { data } = await httpJson('http://127.0.0.1:' + debugPort + '/json/list');
            return Array.isArray(data) ? (data.find(t => t.type === 'page' && t.webSocketDebuggerUrl) || null) : null;
        }, { label: 'Edge DevTools 端点' });

        cdp = await CDP.connect(target.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        // 阵型标注器仅开发者可用：测试启动时注册一个开发者账号并写入 HttpOnly Cookie
        const devUsername = 'formation_dev_' + Date.now().toString(36);
        const devReg = await httpJson(base + '/api/accounts/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: devUsername, password: 'dev-pass-123', displayName: '阵型测试开发者' })
        });
        if (!devReg.data || !devReg.data.token || !devReg.data.account || !devReg.data.account.isDeveloper) {
            throw new Error('开发者账号注册失败：' + JSON.stringify(devReg.data));
        }
        await cdp.send('Network.enable');
        await cdp.send('Network.setCookie', {
            name: 'wp_account_token', value: devReg.data.token, url: base, path: '/', httpOnly: true, sameSite: 'Lax'
        });
        cdp.on('Runtime.exceptionThrown', (p) => {
            pageErrors.push('未捕获异常：' + (p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)));
        });
        cdp.on('Runtime.consoleAPICalled', (p) => {
            if (p.type === 'error') pageErrors.push('console.error：' + (p.args || []).map(a => a.value || a.description || '').join(' '));
        });

        const evalJS = async (expression) => {
            const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (r.exceptionDetails) {
                const desc = r.exceptionDetails.exception && (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value);
                throw new Error('页面执行异常：' + (desc || r.exceptionDetails.text));
            }
            return r.result.value;
        };

        const waitReady = () => waitFor(async () => {
            const state = await evalJS('({ ready: document.readyState, cells: document.querySelectorAll("#grid .cell").length, preview: !!document.getElementById("json-preview") })');
            return state.ready === 'complete' && state.cells > 0 && state.preview;
        }, { label: '标注器页面渲染完成' });

        await cdp.send('Page.navigate', { url: base + EDITOR_PATH });
        await waitReady();
        await evalJS(PAGE_HELPERS);

        /* ── 基础 ── */
        check('页面加载：8×8 网格 64 格', await evalJS('__t.cells()') === 64, '实际 ' + await evalJS('__t.cells()') + ' 格');
        const boot = await evalJS('({ tools: __t.toolCount(), brush: __t.activeBrush(), names: __t.toolNames(), jsonStatus: __t.jsonStatus() })');
        check('笔刷齐全（单位/范围/阵眼/连接/擦除，共 5 个）', boot.tools === 5, '工具：' + boot.names.join(','));
        check('框选笔刷已移除、阵眼笔刷已加入', boot.names.includes('eye') && !boot.names.includes('select'), boot.names.join(','));
        check('默认笔刷＝单位', boot.brush === 'unit', '实际 ' + boot.brush);
        check('方向不再画在网格上（无 direction 笔刷/无箭头格），但方向下拉存在',
            await evalJS('!document.querySelector(".tool[data-brush=\\"direction\\"]") && !!document.getElementById("f-direction")') === true,
            '无 direction 工具、有 #f-direction');

        /* ── 画单位 ── */
        await evalJS('__t.tap(3, 3); true');
        let st = await evalJS('({ n: __t.json().formations[0].unitCells.length, cls: __t.cls(3, 3) })');
        check('点一格画上单位', st.n === 1 && /unit/.test(st.cls), 'unitCells=' + st.n);
        await evalJS('__t.tap(3, 3); true');
        st = await evalJS('({ n: __t.json().formations[0].unitCells.length })');
        check('再点同一格＝擦掉（不是画两次）', st.n === 0, 'unitCells=' + st.n);
        await evalJS('__t.drag(4, 2, 4, 4); true');
        st = await evalJS('__t.json().formations[0].unitCells.map(c => c.row + "," + c.col)');
        check('拖过三格＝三格单位（每格只作用一次）', st.length === 3, st.join(' '));

        /* ── 攻击范围 + 互斥 ── */
        await evalJS('__t.brush("attack"); __t.tap(2, 3); true');
        st = await evalJS('({ a: __t.json().formations[0].attackCells.length, cls: __t.cls(2, 3) })');
        check('攻击范围笔刷画一格', st.a === 1 && /attack/.test(st.cls), 'attackCells=' + st.a);
        await evalJS('__t.brush("attack"); __t.tap(4, 2); true');
        st = await evalJS('({ units: __t.json().formations[0].unitCells.map(c => c.row + "," + c.col), attacks: __t.json().formations[0].attackCells.map(c => c.row + "," + c.col) })');
        check('同一格单位↔范围互斥（后画的替换前一种）',
            !st.units.includes('4,2') && st.attacks.includes('4,2'),
            'units=' + st.units.join(' ') + ' / attacks=' + st.attacks.join(' '));

        /* ── 阵眼 @（v3） ── */
        await evalJS('__t.brush("eye"); __t.tap(5, 5); true');
        st = await evalJS('({ eye: __t.json().formations[0].eyeCells.length, cls: __t.cls(5, 5), text: __t.text(5, 5) })');
        check('阵眼笔刷：点一格画上 @', st.eye === 1 && /eye/.test(st.cls) && st.text === '@', 'eyeCells=' + st.eye + ' text=' + st.text);
        await evalJS('__t.brush("unit"); __t.tap(5, 5); true');
        st = await evalJS('({ eye: __t.json().formations[0].eyeCells.length, units: __t.json().formations[0].unitCells.length, cls: __t.cls(5, 5) })');
        check('单位与阵眼互斥（后画的替换前一种）', st.eye === 0 && /unit/.test(st.cls), 'eye=' + st.eye + ' units=' + st.units);
        await evalJS('__t.brush("eye"); __t.tap(5, 5); true');

        /* ── 方向（整体属性，不画在网格上） ── */
        const dirPicked = await evalJS('__t.pickDirection("right")');
        await sleep(100);
        st = await evalJS('({ dir: __t.json().formations[0].direction, label: __t.json().formations[0].directionLabel, deg: __t.json().formations[0].directionDegrees, cells: __t.cells(), gridCells: document.querySelectorAll("#grid .cell.direction").length })');
        check('方向下拉写进 JSON（right / 右 / 90°），网格上没有箭头格',
            dirPicked === true && st.dir === 'right' && st.label === '右' && st.deg === 90 && st.gridCells === 0,
            JSON.stringify(st));
        st = await evalJS('__t.json().formations[0].asciiLayers');
        check('ASCII 分层含 unit/attack/eye 三层（无 direction 层）',
            st && Array.isArray(st.unit) && Array.isArray(st.attack) && Array.isArray(st.eye) && !('direction' in st),
            Object.keys(st || {}).join(','));
        check('摘要包含方向与阵眼', /方向右/.test(await evalJS('__t.json().formations[0].summary')), await evalJS('__t.json().formations[0].summary'));

        /* ── 适用阵型选择（catalog） ── */
        await evalJS('__t.brush("unit"); true');
        st = await evalJS('__t.formationOptions()');
        check('适用阵型下拉框：启动即读取 formation-catalog.json', Array.isArray(st) && st.length > 0,
            '目录项 ' + (Array.isArray(st) ? st.length : 0) + ' 个');

        await evalJS('__t.setDocName("页面标注文档"); __t.setName("长矛兵楔形阵·向右"); __t.setType("spearman"); __t.setDesc("三名长矛兵围阵眼"); true');
        st = await evalJS('({ j: __t.json().formations[0], docVersion: __t.json().version, status: __t.jsonStatus() })');
        check('名称 / 适用单位 / 说明写进 JSON',
            st.j.name === '长矛兵楔形阵·向右' && st.j.unitType === 'spearman' && /围阵眼/.test(st.j.description),
            st.j.name + ' / ' + st.j.unitType);
        check('JSON 已是 v3（有 direction，无 directionCell）',
            st.docVersion === 3 && 'direction' in st.j && !('directionCell' in st.j),
            'formation 字段：' + Object.keys(st.j).slice(0, 8).join(','));

        /* ── 连线 ── */
        await evalJS('__t.brush("link"); __t.tap(4, 4); __t.tap(4, 3); true');
        st = await evalJS('({ links: __t.json().formations[0].links.length, svg: __t.svgLines() })');
        check('连接：A→B 建线（JSON + SVG 线）', st.links === 1 && st.svg === 1, 'links=' + st.links + ' svg=' + st.svg);
        await evalJS('__t.tap(4, 4); __t.tap(4, 3); true');
        st = await evalJS('({ links: __t.json().formations[0].links.length, svg: __t.svgLines() })');
        check('同一对格子再点＝断开', st.links === 0 && st.svg === 0, 'links=' + st.links);
        await evalJS('__t.tap(4, 4); __t.tap(4, 3); true');
        await evalJS('__t.brush("erase"); __t.tap(4, 3); true');
        st = await evalJS('({ links: __t.json().formations[0].links.length, status: __t.status() })');
        check('擦掉连线端点＝连线自动清理', st.links === 0 && /清掉/.test(st.status), st.status);

        /* ── 新建 / 删除阵型 ── */
        await evalJS('document.getElementById("btn-new").click(); true');
        st = await evalJS('__t.formCount()');
        check('新建阵型按钮生效', st === 2, '阵型数 ' + st);
        await evalJS('__t.deleteCurrent(); true');
        st = await evalJS('__t.formCount()');
        check('删除阵型按钮生效', st === 1, '剩余阵型 ' + st + ' 个');

        /* ── 快捷键（v3：1 单位 / 2 范围 / 3 阵眼 / 4 连接 / 5 擦除） ── */
        const keysOk = await evalJS(`(() => {
            const out = [];
            for (const [k, brush] of [['2','attack'],['3','eye'],['4','link'],['5','erase'],['1','unit']]) {
                __t.key(k);
                out.push(__t.activeBrush() === brush);
            }
            return out.every(Boolean);
        })()`);
        check('快捷键 1–5 切换笔刷（3=阵眼，框选已移除）', keysOk === true, '逐个比对 active tool');

        /* ── 导出 JSON ── */
        await evalJS(`(() => {
            window.__exported = null;
            const orig = URL.createObjectURL.bind(URL);
            URL.createObjectURL = (blob) => {
                const fr = new FileReader();
                fr.onload = () => { window.__exported = { text: String(fr.result) }; };
                fr.readAsText(blob);
                return orig(blob);
            };
            const proto = HTMLAnchorElement.prototype;
            const origClick = proto.click;
            proto.click = function () { if (this.download) { window.__exportedName = this.download; return; } return origClick.call(this); };
            document.getElementById('btn-export').click();
            return true;
        })()`);
        const exported = await waitFor(async () => evalJS('window.__exported'), { timeout: 5000, label: '导出 JSON 内容' });
        let parsed = null;
        try { parsed = JSON.parse(exported.text); } catch (err) { /* 下面报错 */ }
        const previewJson = await evalJS('__t.json()');
        const strip = (o) => { const c = JSON.parse(JSON.stringify(o)); delete c.generatedAt; return JSON.stringify(c); };
        check('导出 JSON 可解析、v3、与预览一致（除 generatedAt）',
            parsed && parsed.version === 3 && strip(parsed) === strip(previewJson),
            parsed ? 'v' + parsed.version + ' formations=' + parsed.formations.length : '解析失败');
        check('导出内容：legend 含 direction/eye、三层 asciiLayers、summary',
            parsed && parsed.legend && parsed.legend.direction && parsed.legend.eye && parsed.formations[0].asciiLayers && parsed.formations[0].summary,
            parsed ? Object.keys(parsed.legend).length + ' 项 legend' : '—');

        /* ── 刷新恢复 ── */
        const beforeReload = await evalJS('__t.json()');
        await cdp.send('Page.reload', { ignoreCache: false });
        await waitReady();
        await evalJS(PAGE_HELPERS);
        const afterReload = await evalJS('__t.json()');
        check('刷新后 localStorage 恢复标注内容',
            afterReload.formations.length === beforeReload.formations.length &&
            afterReload.formations[0].name === beforeReload.formations[0].name,
            afterReload.formations.length + ' 个阵型 / ' + afterReload.formations[0].unitCells.length + ' 单位格');

        /* ── 服务端存档（真实 API） ── */
        await evalJS('__t.setDocName("' + testDocName + '"); true');
        await evalJS('__t.saveServer(); true');
        const saved = await waitFor(async () => {
            const { data } = await httpJson(base + '/api/formation-ranges', { headers: { Authorization: 'Bearer ' + devReg.data.token } });
            return (data && data.items || []).find(i => i.name === testDocName) || null;
        }, { timeout: 8000, label: '服务端出现存档' });
        check('保存到服务端：data/formation-ranges 出现该文档', !!saved, saved ? saved.id + ' / ' + saved.formations + ' 阵型' : '未找到');

        await evalJS('__t.openServerList(); true');
        const listed = await waitFor(async () => {
            const text = await evalJS('__t.serverModalHidden() ? "" : document.getElementById("server-list").textContent');
            return text && text.includes(testDocName) ? text : null;
        }, { timeout: 8000, label: '服务端存档列表' });
        check('服务端存档面板能看到刚保存的文档', !!listed, (listed || '').slice(0, 60));

        const one = await httpJson(base + '/api/formation-ranges/' + encodeURIComponent(saved.id), { headers: { Authorization: 'Bearer ' + devReg.data.token } });
        const loadedDoc = one.data && one.data.doc;
        check('服务端存档内容完整（v3 文档 + 阵型/单位格）',
            loadedDoc && loadedDoc.version === 3 && (loadedDoc.formations || []).length >= 1,
            loadedDoc ? 'v' + loadedDoc.version + ' / ' + loadedDoc.formations.length + ' 阵型' : '读取失败');

        // 从服务端载入：先把本地改乱，再点载入按钮，应恢复成存档内容
        await evalJS('__t.setName("本地改乱的名字"); true');
        await evalJS(`(() => {
            const items = document.querySelectorAll('#server-list .server-item');
            for (const item of items) {
                if ((item.querySelector('.name') || {}).textContent === ${JSON.stringify(testDocName)}) {
                    item.querySelector('.btn').click();
                    return true;
                }
            }
            return false;
        })()`);
        const restored = await waitFor(async () => {
            const name = await evalJS('__t.json().formations[0] && __t.json().formations[0].name');
            return name === loadedDoc.formations[0].name ? name : null;
        }, { timeout: 8000, label: '从服务端载入' });
        check('从服务端载入：阵型内容被恢复', !!restored, restored || '');

        const delRange = await httpJson(base + '/api/formation-ranges/' + encodeURIComponent(saved.id), { method: 'DELETE', headers: { Authorization: 'Bearer ' + devReg.data.token } });
        check('服务端存档可删除（清理测试数据）', delRange.status === 200 && delRange.data && delRange.data.ok === true, 'status=' + delRange.status);

        /* ── 引擎示例 ── */
        await evalJS('document.getElementById("btn-example").click(); true');
        await sleep(600);
        st = await evalJS('({ forms: __t.formCount(), gridW: __t.json().grid.width, inputW: document.getElementById("grid-w").value, options: __t.formationOptions().length })');
        check('「载入引擎示例」载入阵型（可含内置兜底）', st.forms >= 1, '阵型 ' + st.forms + ' 个');
        check('载入示例后网格尺寸输入框同步', String(st.gridW) === st.inputW, 'doc ' + st.gridW + ' / 输入框 ' + st.inputW);
        check('示例带动适用阵型目录（下拉框有选项）', st.options >= 1, '目录项 ' + st.options + ' 个');
        st = await evalJS(`(() => {
            const doc = __t.json();
            const f = doc.formations[0];
            return {
                version: doc.version,
                direction: f.direction,
                eyes: (f.eyeCells || []).length,
                layers: Object.keys(f.asciiLayers || {}),
                dirCellsOnGrid: document.querySelectorAll('#grid .cell.direction').length
            };
        })()`);
        check('引擎示例是 v3：带方向属性 / 阵眼 @ / 三层 ASCII，网格上无箭头',
            st.version === 3 && !!st.direction && st.eyes > 0 &&
            st.layers.includes('eye') && !st.layers.includes('direction') && st.dirCellsOnGrid === 0,
            JSON.stringify(st));

        if (st.options >= 1) {
            const picked = await evalJS('__t.pickFirstFormation()');
            await sleep(150);
            st = await evalJS('({ j: __t.json().formations[0] })');
            check('选择适用阵型写进 formationType / formationLabel',
                !!picked && st.j.formationType === picked.value && !!st.j.formationLabel,
                (st.j.formationType || '') + ' / ' + (st.j.formationLabel || ''));
            await evalJS('document.getElementById("btn-clear-formation").click(); true');
            st = await evalJS('__t.json().formations[0].formationType');
            check('「清除」按钮清掉适用阵型', st === '', 'formationType=' + JSON.stringify(st));
        }

        /* ── 网格尺寸 ── */
        await evalJS(`(() => {
            const w = document.getElementById('grid-w'), h = document.getElementById('grid-h');
            w.value = 6; w.dispatchEvent(new Event('change', { bubbles: true }));
            h.value = 4; h.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        st = await evalJS('({ cells: __t.cells(), w: __t.json().grid.width, h: __t.json().grid.height })');
        check('改网格 6×4＝24 格', st.cells === 24 && st.w === 6 && st.h === 4, st.w + '×' + st.h + ' / ' + st.cells + ' 格');

        /* ── BUG 速记小部件（含「附带对局快照」，标注器页没有对局） ── */
        const apiSnapBug = await httpJson(base + '/api/bugs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'UI测试-服务端含快照',
                page: '/index.html',
                snapshot: {
                    kind: 'warpiece-bug-snapshot', version: 1, collectedAt: new Date().toISOString(),
                    page: { path: '/index.html', title: 'War Piece' },
                    game: { kind: 'war-piece-main', gameMode: 'deployment', phase: 'battle', currentPlayerId: 2, round: 5, isOnlineMode: true, authorityMode: true },
                    save: { pieces: [{ id: 'p1' }] },
                    errors: []
                }
            })
        });
        const apiSnapBugId = apiSnapBug.data && apiSnapBug.data.id;

        check('BUG 速记：右下角 🐞 按钮存在', await evalJS('__t.bugFabExists()') === true, 'fabi=' + await evalJS('__t.bugFabExists()'));
        await evalJS('__t.openBugPanel(); true');
        check('BUG 速记：点击可唤起面板', await evalJS('__t.bugPanelHidden()') === false, 'panel hidden=false');

        st = await evalJS('__t.snapshotState()');
        check('BUG 速记：标注器页无对局 → 快照勾选框自动禁用并提示', st.exists === true && st.disabled === true && st.checked === false && /没有可附带的游戏快照/.test(st.info),
            JSON.stringify(st).slice(0, 110));

        await evalJS('__t.writeBug("' + testBugText + '"); true');
        const createdBug = await waitFor(async () => {
            const { data } = await httpJson(base + '/api/bugs?limit=50');
            return (data && data.items || []).find(b => b.text === testBugText) || null;
        }, { timeout: 8000, label: 'BUG 写入服务端' });
        check('BUG 速记：提交后存进服务端 /api/bugs', !!createdBug, createdBug ? createdBug.id : '未找到');
        check('BUG 速记：标注器页提交不带快照（勾选框已禁用）', createdBug && createdBug.hasSnapshot === false,
            'hasSnapshot=' + (createdBug && createdBug.hasSnapshot));
        const listedBug = await waitFor(async () => {
            const text = await evalJS('__t.bugListText()');
            return text && text.includes(testBugText) && text.includes('含快照') ? text : null;
        }, { timeout: 8000, label: 'BUG 列表刷新' });
        check('BUG 速记：面板列表刷新出新记录', !!listedBug, (listedBug || '').slice(0, 40));

        st = await evalJS(`(() => {
            const badges = Array.from(document.querySelectorAll('#bn-list .bn-badge')).map(b => b.textContent);
            return badges.join(' | ');
        })()`);
        check('BUG 速记：含快照的记录显示「含快照 KB」徽章', /含快照 \d+KB/.test(st || ''), '徽章：' + (st || '（无）'));

        check('BUG 速记：含快照的记录有「下载快照」按钮', await evalJS('__t.hasDownloadSnapshotButton()') === true, '按钮存在于列表项');
        const clickedDownload = await evalJS('__t.hookSnapshotDownload()');
        const downloadedSnap = clickedDownload ? await waitFor(async () => evalJS('window.__snapDownload'), { timeout: 8000, label: '下载快照内容' }) : null;
        let parsedSnap = null;
        try { parsedSnap = downloadedSnap ? JSON.parse(downloadedSnap) : null; } catch (err) { /* 下面报错 */ }
        check('BUG 速记：下载快照拿到完整 JSON（含 game/save）',
            parsedSnap && parsedSnap.kind === 'warpiece-bug-snapshot' && parsedSnap.game && parsedSnap.save,
            parsedSnap ? 'kind=' + parsedSnap.kind + ' / game=' + parsedSnap.game.gameMode : '没拿到内容');

        const fixedBug = await httpJson(base + '/api/bugs/' + encodeURIComponent(createdBug.id), {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'fixed' })
        });
        check('BUG 记录可标记已修复', fixedBug.status === 200 && fixedBug.data.bug.status === 'fixed', 'status=' + fixedBug.data.bug.status);
        const delBug = await httpJson(base + '/api/bugs/' + encodeURIComponent(createdBug.id), { method: 'DELETE' });
        check('BUG 记录可删除（清理测试数据）', delBug.status === 200 && delBug.data.ok === true, 'status=' + delBug.status);
        if (apiSnapBugId) await httpJson(base + '/api/bugs/' + encodeURIComponent(apiSnapBugId), { method: 'DELETE' });
        await evalJS('__t.closeBugPanel(); true');

        /* ── 布局 ── */
        st = await evalJS(`(() => {
            const main = document.querySelector('main');
            const grid = document.getElementById('grid');
            const aside = document.querySelector('aside');
            return {
                display: getComputedStyle(main).display,
                gridRight: grid.getBoundingClientRect().right,
                asideLeft: aside.getBoundingClientRect().left,
                scrollW: document.documentElement.scrollWidth,
                innerW: window.innerWidth
            };
        })()`);
        check('布局：两栏不重叠、不横向溢出',
            st.display === 'grid' && st.gridRight <= st.asideLeft && st.scrollW <= st.innerW + 1,
            st.display + ' / 网格右缘 ' + Math.round(st.gridRight) + ' ≤ 侧栏左缘 ' + Math.round(st.asideLeft));

        /* ── BUG 速记在主菜单页也挂上了 ── */
        await cdp.send('Page.navigate', { url: base + '/start.html' });
        await waitFor(async () => {
            const state = await evalJS('({ ready: document.readyState, fab: !!document.getElementById("bn-fab") })');
            return state.ready === 'complete' && state.fab;
        }, { label: 'start.html 挂载 BUG 速记' });
        const startWidget = await evalJS(`(() => {
            document.getElementById('bn-fab').click();
            const panel = document.getElementById('bn-panel');
            const opened = panel && !panel.hidden;
            document.getElementById('bn-close').click();
            return { opened: opened, closed: panel && panel.hidden };
        })()`);
        check('BUG 速记在主菜单 start.html 也能唤起/关闭', startWidget.opened === true && startWidget.closed === true,
            'open=' + startWidget.opened + ' close=' + startWidget.closed);

        /* ── 对局页 index.html：BUG 速记自动附带当前对局快照（端到端） ── */
        const errorsBeforeGamePage = pageErrors.length;
        await cdp.send('Page.navigate', { url: base + '/index.html' });
        await waitFor(async () => {
            const state = await evalJS(`({
                ready: document.readyState,
                hasGame: (() => { try { return typeof game !== 'undefined' && !!game; } catch (e) { return false; } })(),
                fab: !!document.getElementById('bn-fab')
            })`);
            return state.ready === 'complete' && state.hasGame && state.fab;
        }, { timeout: 25000, label: 'index.html 游戏对象就绪' });
        await evalJS(PAGE_HELPERS);
        await sleep(500);

        st = await evalJS(`(() => {
            document.getElementById('bn-fab').click();
            const s = window.__t.snapshotState ? window.__t.snapshotState() : null;
            return {
                hasApi: !!window.BugNotebook,
                state: s,
                panelOpened: !document.getElementById('bn-panel').hidden
            };
        })()`);
        check('对局页：BUG 速记暴露快照 API 且面板可打开', st.hasApi === true && st.panelOpened === true, 'hasApi=' + st.hasApi);
        check('对局页：快照勾选框可用并显示「对局快照」摘要',
            st.state && st.state.exists === true && st.state.disabled === false && /对局快照/.test(st.state.info || ''),
            JSON.stringify(st.state).slice(0, 130));

        const fogSt = await evalJS(`(() => {
            const hidden = [...document.querySelectorAll('#pieces-layer .piece.fog-hidden')];
            const visible = [...document.querySelectorAll('#pieces-layer .piece:not(.fog-hidden)')];
            let fogEnemy = null;
            for (const p of game.getAlivePieces(2)) {
                if (!game.fogOfWarManager.isCellVisible(p.row, p.col)) { fogEnemy = p; break; }
            }
            const before = game.selectedPiece && game.selectedPiece.id;
            if (fogEnemy) game.mouseHandler.handleCellClick(fogEnemy.row, fogEnemy.col);
            const after = game.selectedPiece && game.selectedPiece.id;
            return {
                fogEnabled: !!game.fogOfWarManager.fogEnabled,
                hidden: hidden.length,
                visible: visible.length,
                hiddenWithChildren: hidden.filter(el => el.children.length > 0).length,
                visibleWithSprites: visible.filter(el => el.querySelectorAll('*').length > 0).length,
                fogEnemy: fogEnemy ? fogEnemy.id : null,
                clickBlocked: !fogEnemy || after !== fogEnemy.id
            };
        })()`);
        check('对局页：迷雾内单位只保留位置标记、不渲染精灵',
            fogSt.visible + fogSt.hidden === 0 || !fogSt.fogEnabled || (fogSt.hidden > 0 && fogSt.hiddenWithChildren === 0 && fogSt.visibleWithSprites === fogSt.visible),
            JSON.stringify(fogSt));
        check('对局页：雾内格子点击被拦截（不会选中雾内敌人）',
            !fogSt.fogEnabled || fogSt.clickBlocked === true,
            'fogEnemy=' + fogSt.fogEnemy + ' clickBlocked=' + fogSt.clickBlocked);

        const gamePageBugText = 'UI测试-对局页带快照';
        await evalJS(`(() => {
            const ta = document.getElementById('bn-text');
            ta.value = ${JSON.stringify(gamePageBugText)};
            document.getElementById('bn-submit').click();
            return true;
        })()`);
        const gamePageBug = await waitFor(async () => {
            const { data } = await httpJson(base + '/api/bugs?limit=50');
            return (data && data.items || []).find(b => b.text === gamePageBugText) || null;
        }, { timeout: 15000, label: '对局页快照 BUG 入库' });
        check('对局页提交：服务端收到含快照的 BUG', gamePageBug && gamePageBug.hasSnapshot === true && !!gamePageBug.snapshotMeta,
            gamePageBug && gamePageBug.snapshotMeta ? JSON.stringify(gamePageBug.snapshotMeta).slice(0, 120) : '未找到');

        const gamePageOne = await httpJson(base + '/api/bugs/' + encodeURIComponent(gamePageBug.id));
        const realSnap = gamePageOne.data && gamePageOne.data.bug && gamePageOne.data.bug.snapshot;
        check('对局页快照内容：含 game.kind=war-piece-main 与对局信息',
            !!(realSnap && realSnap.game && realSnap.game.kind === 'war-piece-main' && realSnap.game.phase),
            realSnap ? 'phase=' + realSnap.game.phase + ' / save=' + (realSnap.save ? '有' : '无')
                + ' / P' + (realSnap.game.currentPlayerId || '?') + ' / 警告 ' + ((realSnap.warnings || []).length) : '无快照');
        if (gamePageBug) await httpJson(base + '/api/bugs/' + encodeURIComponent(gamePageBug.id), { method: 'DELETE' });

        /* ── 全程无未捕获异常（编辑器 + 主菜单 + 对局页） ── */
        check('全程无未捕获异常 / console.error', pageErrors.length === 0, pageErrors.slice(0, 3).join(' / '));
        if (errorsBeforeGamePage !== pageErrors.length) {
            check('对局页加载/提交期间无新增报错', false, pageErrors.slice(errorsBeforeGamePage).join(' / '));
        }

        /* ── 截图（回到标注器页面截） ── */
        await cdp.send('Page.navigate', { url: base + EDITOR_PATH });
        await waitReady();
        await evalJS(PAGE_HELPERS);
        await evalJS('document.getElementById("btn-example").click(); true');
        await sleep(600);
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(path.dirname(shotPath), { recursive: true });
        fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
        console.log('\n  截图：' + shotPath);
    } finally {
        if (cdp) cdp.close();
        if (edgeProc && !edgeProc.killed) edgeProc.kill();
        if (serverProc && !serverProc.killed) serverProc.kill();
        await sleep(300);
        try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }

    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(46));
    console.log('阵型标注器界面验证结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
}

main().catch((err) => {
    console.error('\n验证脚本出错：' + (err && err.stack || err));
    process.exit(2);
});
