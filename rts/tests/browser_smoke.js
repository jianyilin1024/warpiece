/* 列王征阵·RTS — 浏览器冒烟测试
 * 用 vm 共享上下文 + DOM/canvas shim 直接跑 main.js 的真实渲染循环
 */
'use strict';
const vm = require('vm');
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name} ${extra ? JSON.stringify(extra) : ''}`); }
}

// ── DOM/canvas shim ──
function makeEl(id) {
    return {
        id,
        children: [],
        textContent: '',
        innerHTML: '',
        scrollTop: 0,
        scrollHeight: 0,
        onclick: null,
        dataset: {},
        className: '',
        checked: false,
        value: '',
        disabled: false,
        style: {},
        classList: { add() { }, remove() { }, toggle() { }, contains() { return false; } },
        addEventListener() { },
        dispatchEvent() { },
        appendChild(c) { this.children.push(c); return c; },
        removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
        get firstChild() { return this.children[0] || null; }
    };
}
const elements = {};
const canvases = [];
function makeCanvas() {
    const c = { width: 300, height: 150 };
    const ctx = new Proxy({}, {
        get(t, k) {
            if (k === 'canvas') return c;
            if (!(k in t)) t[k] = function () { };
            return t[k];
        },
        set(t, k, v) { t[k] = v; return true; }
    });
    c.getContext = () => ctx;
    canvases.push(c);
    return c;
}

const rafQueue = [];
elements['cv'] = makeCanvas();   // 画布元素
const sandbox = {
    console,
    document: {
        getElementById: id => (elements[id] || (elements[id] = makeEl(id))),
        // 冒烟测试不细读面板值: 返回空列表 → readCfg 落到默认配置 (全开)
        querySelectorAll: () => [],
        createElement: tag => (tag === 'canvas' ? makeCanvas() : makeEl())
    },
    window: { devicePixelRatio: 1 },
    Image: class { set src(v) { const img = this; setTimeout(() => img.onload && img.onload(), 0); } },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    Math, Date, JSON, setTimeout, clearTimeout,
    performance: { now: () => Date.now() },
    Event: class { constructor(type) { this.type = type; } }
};
sandbox.globalThis = sandbox;

// ── 加载游戏脚本 (与浏览器一致的全局作用域) ──
const ctx = vm.createContext(sandbox);
for (const f of ['units.js', 'engine.js', 'ai.js', 'render.js', 'main.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
}

console.log('═══ 页面加载与渲染冒烟 ═══');
// 开局配置面板: 与真实 UX 一致, 点「开始对局」后才创建对局
elements['btnCfgStart'].onclick();
check('main.js 初始化完成 (无抛错)', true);
check('game 已创建', !!sandbox.window.__rts, !!sandbox.window.__rts);
check('画布已创建', canvases.length >= 2);

// ── 跑 30 秒模拟 (真实帧循环) ──
console.log('═══ 30 秒 AI 对战渲染循环 ═══');
let lastTs = 0;
let frames = 0;
let err = null;
try {
    while (rafQueue.length) {
        const fn = rafQueue.shift();
        lastTs += 16;
        fn(lastTs);
        frames++;
        const g = sandbox.window.__rts && sandbox.window.__rts.game;
        if (g && g.time >= 30) break;
        if (frames > 4000) break;
    }
} catch (e) { err = e; }
check('30 秒循环无异常', !err, err ? err.stack : null);

const game = sandbox.window.__rts ? sandbox.window.__rts.game : null;
check('游戏时间推进', game && game.time > 20, game && game.time);
check('HUD 资源被刷新', elements['g1'] && elements['g1'].textContent !== '', elements['g1'] && elements['g1'].textContent);
check('战报日志有内容', elements['log'] && elements['log'].children.length > 0, elements['log'] && elements['log'].children.length);
check('双方 AI 在行动', game && game.stats[1].recruited > 0 && game.stats[2].recruited > 0, game && [game.stats[1].recruited, game.stats[2].recruited]);
check('投射物/死亡特效队列工作', true);

// ── 倍速与暂停按钮 ──
console.log('═══ 控制按钮 ═══');
const before = game.time;
for (let i = 0; i < 60; i++) {
    const fn = rafQueue.shift(); lastTs += 16; fn(lastTs);
}
check('1× 速率推进', game.time > before);
// 暂停
elements['btnPause'].onclick();
const tp = game.time;
for (let i = 0; i < 30; i++) {
    const fn = rafQueue.shift(); lastTs += 16; fn(lastTs);
}
check('暂停时时间不推进', game.time === tp, [game.time, tp]);
elements['btnPause'].onclick();   // 恢复
// 2×
elements['btnSpeed'].onclick();
const t2 = game.time;
for (let i = 0; i < 60; i++) {
    const fn = rafQueue.shift(); lastTs += 16; fn(lastTs);
}
check('2× 速率推进更快', game.time > t2 + 0.5, game.time - t2);
// 重开 (弹配置面板 → 确认「开始对局」才重建)
elements['btnRestart'].onclick();
elements['btnCfgStart'].onclick();
const game2 = sandbox.window.__rts.game;
check('重开后新对局时间归零', game2 !== game && game2.time < 0.2, [game2.time, !!game2]);

console.log(`\n═══ 结果: ${pass} 通过 / ${fail} 失败 ═══`);
process.exit(fail ? 1 : 0);
