/**
 * server/ai_worker.js — AI 桥接常驻进程
 *
 * 旧实现：每个 /api/ai_action 都 execSync 起一次 python ai_bridge.py（进程启动 + numpy/模型导入约 0.5s/次，
 * 且 execSync 阻塞 Node 事件循环，会卡住同服其他房间）。
 *
 * 新实现：启动一个 `python -u ai_bridge.py --serve` 常驻进程，按行收发 JSON；
 *  - 首次导入一次，之后每步只做状态构建 + 贪心决策（毫秒级）；
 *  - 请求串行队列（Python 单进程），不会互相踩 stdout；
 *  - worker 崩溃/超时自动回退到一次性 execFile（异步，不阻塞事件循环），保证 AI 不会卡死对局。
 */
'use strict';

const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');

class AiWorker {
    constructor(opts = {}) {
        this.script = opts.script || path.join(__dirname, '..', 'ai_bridge.py');
        this.python = opts.python || process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
        this.defaultTimeout = opts.timeoutMs || 15000;
        this.log = opts.log || ((...args) => console.log(...args));

        this.child = null;
        this.rl = null;
        this.ready = false;
        this.busy = false;
        this.queue = [];
        this.pending = null;      // {resolve,reject,timer,id}
        this.seq = 0;
        this.starting = null;
        this.stats = { requests: 0, workerOk: 0, fallbacks: 0, failures: 0, lastLatencyMs: 0 };
    }

    /** 预热：启动常驻 Python 并加载 sim/ai 模块（失败不抛，后续按需重试） */
    async warmup() {
        try {
            await this._ensure();
            return true;
        } catch (err) {
            this.log('[AI] 常驻 worker 预热失败，将使用一次性回退:', err.message);
            return false;
        }
    }

    request(stateData, timeoutMs) {
        this.stats.requests += 1;
        const timeout = timeoutMs || this.defaultTimeout;
        return new Promise((resolve, reject) => {
            this.queue.push({ stateData, timeout, resolve, reject });
            this._pump();
        });
    }

    getStats() {
        return { ...this.stats, workerAlive: !!this.child && this.ready, queued: this.queue.length };
    }

    async _ensure() {
        if (this.child && this.ready) return this.child;
        if (this.starting) return this.starting;
        this.starting = new Promise((resolve, reject) => {
            let settled = false;
            const child = spawn(this.python, ['-u', this.script, '--serve'], {
                cwd: path.dirname(this.script),
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true
            });
            this.child = child;
            this.ready = false;
            const rl = readline.createInterface({ input: child.stdout });
            this.rl = rl;
            rl.on('line', line => this._onLine(line));

            child.stderr.on('data', data => {
                const text = String(data || '').trim();
                if (text) this.log('[AI worker]', text.slice(0, 400));
            });
            child.on('error', err => {
                if (!settled) { settled = true; this.starting = null; reject(err); }
                this._onExit(err);
            });
            child.on('exit', (code, signal) => {
                if (!settled) {
                    settled = true;
                    this.starting = null;
                    reject(new Error(`AI worker 退出 code=${code} signal=${signal}`));
                }
                this._onExit(new Error(`AI worker 退出 code=${code} signal=${signal}`));
            });

            // --serve 在导入完成后会输出一行 {"ready":true}
            const readyTimer = setTimeout(() => {
                if (settled) return;
                // 导入慢时继续等；这里只解除“启动等待”，请求仍会按超时处理
                settled = true;
                this.starting = null;
                this.ready = true;
                resolve(child);
            }, 2500);
            this._readyResolve = () => {
                clearTimeout(readyTimer);
                if (settled) return;
                settled = true;
                this.starting = null;
                this.ready = true;
                resolve(child);
            };
        });
        return this.starting;
    }

    _onLine(line) {
        const text = String(line || '').trim();
        if (!text) return;
        let msg;
        try { msg = JSON.parse(text); } catch (_) {
            this.log('[AI worker] 非 JSON 输出:', text.slice(0, 200));
            return;
        }
        if (msg.ready) {
            if (this._readyResolve) this._readyResolve();
            this.log('[AI] 常驻 worker 就绪（已加载一次规则/AI 模块）');
            return;
        }
        const pending = this.pending;
        if (!pending) return;
        this.pending = null;
        if (pending.timer) clearTimeout(pending.timer);
        this.busy = false;
        this.stats.lastLatencyMs = Date.now() - pending.startedAt;
        if (msg.error) {
            this.stats.failures += 1;
            pending.reject(new Error(String(msg.error).slice(0, 300)));
        } else {
            this.stats.workerOk += 1;
            pending.resolve(msg);
        }
        this._pump();
    }

    _onExit(err) {
        this.child = null;
        this.ready = false;
        this.starting = null;
        if (this.rl) { try { this.rl.close(); } catch (_) {} this.rl = null; }
        if (this.pending) {
            const pending = this.pending;
            this.pending = null;
            if (pending.timer) clearTimeout(pending.timer);
            this.stats.failures += 1;
            pending.reject(err || new Error('AI worker 退出'));
        }
        this.busy = false;
        if (this.queue.length) this._pump();
    }

    _pump() {
        if (this.busy || !this.queue.length) return;
        const job = this.queue.shift();
        this.busy = true;
        this._ensure().then(child => {
            const id = ++this.seq;
            this._id = id;
            this.pending = {
                resolve: job.resolve,
                reject: job.reject,
                startedAt: Date.now(),
                timer: null
            };
            this.pending.timer = setTimeout(() => {
                if (!this.pending) return;
                this.pending = null;
                this.busy = false;
                this.stats.failures += 1;
                // 超时回退：一次性异步进程
                this._fallback(job.stateData, job.timeout).then(job.resolve, job.reject);
                try { if (this.child) this.child.kill(); } catch (_) {}
            }, job.timeout);
            try {
                child.stdin.write(JSON.stringify({ _id: id, state: job.stateData }) + '\n');
            } catch (err) {
                if (this.pending && this.pending.timer) clearTimeout(this.pending.timer);
                this.pending = null;
                this.busy = false;
                this._fallback(job.stateData, job.timeout).then(job.resolve, job.reject);
            }
        }).catch(err => {
            this.busy = false;
            this.stats.fallbacks += 1;
            this._fallback(job.stateData, job.timeout).then(job.resolve, job.reject);
        });
    }

    _fallback(stateData, timeout) {
        this.stats.fallbacks += 1;
        return new Promise((resolve, reject) => {
            let child;
            try {
                child = spawn(this.python, [this.script], {
                    cwd: path.dirname(this.script),
                    stdio: ['pipe', 'pipe', 'pipe'],
                    windowsHide: true
                });
            } catch (err) {
                return reject(err);
            }
            let stdout = '';
            let stderr = '';
            const timer = setTimeout(() => {
                try { child.kill(); } catch (_) {}
                reject(new Error('AI 一次性回退超时'));
            }, timeout || this.defaultTimeout);
            child.stdout.on('data', d => { stdout += String(d); });
            child.stderr.on('data', d => { stderr += String(d); });
            child.on('error', err => { clearTimeout(timer); reject(err); });
            child.on('exit', code => {
                clearTimeout(timer);
                if (code !== 0) return reject(new Error(`AI 一次性回退失败 code=${code} ${stderr.slice(0, 200)}`));
                try {
                    resolve(JSON.parse(String(stdout || '').trim()));
                } catch (e) {
                    reject(e);
                }
            });
            try {
                child.stdin.end(JSON.stringify(stateData));
            } catch (e) {
                clearTimeout(timer);
                reject(e);
            }
        });
    }

    close() {
        if (this.child) {
            try { this.child.kill(); } catch (_) {}
            this.child = null;
        }
        this.ready = false;
    }
}

module.exports = { AiWorker };
