/**
 * server/engine/sandbox.js — 服务端权威引擎的运行时沙箱
 *
 * 做法：把客户端那套规则代码（index.html 里按顺序加载的 67 个脚本）原样加载进
 * Node 的 vm 沙箱，配一套「够用即止」的 DOM/Canvas 桩。这样服务端执行的就是
 * 与浏览器完全相同的规则实现，不存在两份规则漂移的问题。
 *
 * 只做规则，不画东西：所有渲染调用都在桩里空转或提前 return。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');

/** Canvas 桩：渲染相关调用一律空转，toDataURL 给个占位值（噪声贴图只需非空） */
function makeCanvasStub(width = 1, height = 1) {
    const ctx = new Proxy({
        canvas: { width, height },
        measureText: () => ({ width: 0 }),
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createPattern: () => ({}),
        getContext: () => ctx
    }, {
        get(target, prop) {
            if (prop in target) return target[prop];
            return () => {};
        },
        set(target, prop, value) { target[prop] = value; return true; }
    });
    return {
        width,
        height,
        style: {},
        dataset: {},
        getContext: () => ctx,
        toDataURL: () => 'data:image/png;base64,',
        addEventListener() {},
        removeEventListener() {},
        appendChild(child) { return child; },
        setAttribute() {},
        getAttribute() { return null; }
    };
}

function makeElement(tag = 'div') {
    const isCanvas = String(tag).toLowerCase() === 'canvas';
    const el = {
        tagName: String(tag).toUpperCase(),
        id: '',
        className: '',
        style: {
            setProperty(k, v) { this[k] = v; },
            removeProperty(k) { delete this[k]; }
        },
        dataset: {},
        children: [],
        parentNode: null,
        textContent: '',
        innerHTML: '',
        // 图片桩：赋值 src 后在 onload 挂上时补发「加载完成」，否则 flyProjectile 的攻击链永远等不到回调
        _src: '',
        _onload: null,
        get src() { return this._src; },
        set src(v) { this._src = v; },
        get onload() { return this._onload; },
        set onload(fn) {
            this._onload = fn;
            if (this._src && typeof fn === 'function') Promise.resolve().then(() => fn());
        },
        width: isCanvas ? 1 : undefined,
        height: isCanvas ? 1 : undefined,
        classList: {
            _set: new Set(),
            add(...c) { c.forEach(x => this._set.add(x)); },
            remove(...c) { c.forEach(x => this._set.delete(x)); },
            contains(c) { return this._set.has(c); },
            toggle(c) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); }
        },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        insertBefore(child) { this.children.unshift(child); child.parentNode = this; return child; },
        removeChild(child) { this.children = this.children.filter(c => c !== child); child.parentNode = null; return child; },
        remove() { if (this.parentNode) this.parentNode.removeChild(this); },
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k] === undefined ? null : this[k]; },
        removeAttribute(k) { delete this[k]; },
        addEventListener() {},
        removeEventListener() {},
        // 沙箱不解析 innerHTML：元素的子查询一律给稳定桩，避免 overlay.querySelector(...).textContent 之类炸掉
        querySelector(sel) {
            if (!this._qs) this._qs = new Map();
            if (!this._qs.has(sel)) this._qs.set(sel, makeElement());
            return this._qs.get(sel);
        },
        querySelectorAll() { return []; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 30, height: 30, right: 30, bottom: 30 }; },
        getContext() { return makeCanvasStub().getContext(); },
        toDataURL() { return 'data:image/png;base64,'; },
        focus() {},
        blur() {},
        scrollIntoView() {},
        cloneNode() { return makeElement(tag); },
        matches() { return false; },
        closest() { return null; },
        insertAdjacentHTML() {},
        getElementsByClassName() { return []; },
        getElementsByTagName() { return []; },
        normalize() {},
        animate() { return { finished: Promise.resolve(), cancel() {}, onfinish: null }; },
        offsetWidth: 0,
        offsetHeight: 0,
        offsetLeft: 0,
        offsetTop: 0,
        click() {},
        contains() { return false; }
    };
    return el;
}

function makeStorage() {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k),
        clear: () => m.clear(),
        get length() { return m.size; },
        key: i => Array.from(m.keys())[i] ?? null
    };
}

function createDomStub(logSink) {
    const documentStub = {
        _byId: new Map(),
        body: makeElement('body'),
        head: makeElement('head'),
        documentElement: makeElement('html'),
        getElementById(id) {
            if (!this._byId.has(id)) {
                const el = makeElement();
                el.id = id;
                this._byId.set(id, el);
            }
            return this._byId.get(id);
        },
        // 布局容器：给个稳定桩，避免规则代码里 container.addEventListener 之类直接炸
        querySelector(sel) {
            if (!this._bySelector) this._bySelector = new Map();
            if (!this._bySelector.has(sel)) this._bySelector.set(sel, makeElement());
            return this._bySelector.get(sel);
        },
        querySelectorAll() { return []; },
        createElement: tag => makeElement(tag),
        createTextNode: text => ({ textContent: text }),
        contains: () => true,
        addEventListener() {},
        removeEventListener() {},
        createDocumentFragment: () => makeElement('fragment')
    };

    const windowStub = {
        location: { protocol: 'http:', host: '127.0.0.1', search: '', href: 'http://127.0.0.1/index.html' },
        addEventListener() {},
        removeEventListener() {},
        requestAnimationFrame: cb => setTimeout(cb, 0),
        cancelAnimationFrame: id => clearTimeout(id),
        getComputedStyle: () => ({ getPropertyValue: () => '0', transform: 'none' }),
        devicePixelRatio: 1,
        innerWidth: 1920,
        innerHeight: 1080,
        localStorage: makeStorage(),
        sessionStorage: makeStorage(),
        alert() {},
        confirm: () => true,
        prompt: () => '',
        fetch: () => Promise.reject(new Error('server sandbox: fetch disabled'))
    };
    windowStub.window = windowStub;

    const sandbox = {
        console: {
            log() {},
            warn() {},
            error: (...a) => { if (logSink) logSink.push(a.map(String).join(' ')); },
            info() {},
            debug() {}
        },
        __errors: logSink || [],
        window: windowStub,
        document: documentStub,
        location: windowStub.location,
        navigator: { userAgent: 'warpiece-authoritative' },
        localStorage: windowStub.localStorage,
        sessionStorage: windowStub.sessionStorage,
        requestAnimationFrame: windowStub.requestAnimationFrame,
        cancelAnimationFrame: windowStub.cancelAnimationFrame,
        getComputedStyle: windowStub.getComputedStyle,
        // 规则代码里的动画计时压到 1ms：服务端不在乎观感，只等结算
        setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.min(Number(ms) || 0, 1), ...args),
        clearTimeout,
        // 轮询类定时器服务端不需要：置空，避免沙箱里挂着一堆 interval
        setInterval: () => 0,
        clearInterval: () => {},
        alert() {},
        confirm: () => true,
        prompt: () => '',
        fetch: windowStub.fetch,
        Image: class {
            constructor() { this.width = 0; this.height = 0; this.complete = true; }
            set src(_v) { if (this.onload) Promise.resolve().then(() => this.onload()); }
            get src() { return ''; }
        },
        WebSocket: class {
            constructor() { this.readyState = 1; }
            send() {}
            close() {}
        },
        URLSearchParams,
        TextDecoder,
        TextEncoder,
        atob: s => Buffer.from(s, 'base64').toString('binary'),
        btoa: s => Buffer.from(s, 'binary').toString('base64'),
        performance: { now: () => Date.now() },
        XMLHttpRequest: class {
            open() {}
            send() { this.status = 404; }
            overrideMimeType() {}
            setRequestHeader() {}
        },
        JSON, Math, Date, Object, Array, Map, Set, Promise, Error, TypeError, ReferenceError,
        String, Number, Boolean, RegExp, isNaN, parseInt, parseFloat, Infinity, NaN, undefined
    };
    sandbox.globalThis = sandbox;
    return sandbox;
}

/** 从 index.html 读出脚本顺序（客户端真正的加载顺序） */
function scriptList() {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    return [...html.matchAll(/<script src="([^"?]+)(?:\?[^"]*)?"/g)].map(m => m[1]);
}

/**
 * 建立一个装好全部规则代码的沙箱。
 * @returns {{sandbox: Object, scripts: string[], errors: string[]}}
 */
function createSandbox() {
    const errors = [];
    const sandbox = createDomStub(errors);
    const context = vm.createContext(sandbox);
    const scripts = scriptList();
    for (const src of scripts) {
        const file = path.join(ROOT, src);
        if (!fs.existsSync(file)) throw new Error(`缺少规则脚本 ${src}`);
        vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: src, displayErrors: true });
    }
    return { sandbox: context, scripts, errors };
}

/** 顶层 class 在 vm 里是词法绑定，取回要用求值 */
function globalValue(sandbox, expr) {
    try {
        return vm.runInContext(`(typeof ${expr} !== 'undefined' ? ${expr} : undefined)`, sandbox);
    } catch {
        return undefined;
    }
}

module.exports = { ROOT, createSandbox, makeElement, makeCanvasStub, scriptList, globalValue };
