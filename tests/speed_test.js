#!/usr/bin/env node
/**
 * speed_test.js — 后端提速回归（房间创建 / AI 桥接）
 *
 * 验证这次优化的两个点：
 *  1. 权威对局创建不再逐单位渲染/刷迷雾/扫阵型，单局创建时间有上界；
 *  2. AI 桥接常驻 worker：首次导入后，每步决策应在毫秒级（而不是每次重启 Python 的数百毫秒/数秒）。
 *
 * 用法：node tests/speed_test.js
 * 注意：AI 部分依赖本机 Python（PYTHON 环境变量可指定）；没有 Python 时该项会标记跳过而不是失败。
 */
'use strict';

const { AuthoritativeMatch } = require('../server/engine/match');
const { createSandbox } = require('../server/engine/sandbox');
const { AiWorker } = require('../server/ai_worker');

let passed = 0, failed = 0;
function check(name, fn) {
    try {
        const detail = fn();
        passed++;
        console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
    } catch (err) {
        failed++;
        console.log(`  ❌ ${name} — ${err.message}`);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function fmt(ms) { return Number(ms).toFixed(1) + 'ms'; }

async function main() {
    console.log('\n后端速度回归\n' + '='.repeat(46));

    let sandboxMs = 0;
    check('规则沙箱创建 < 1000ms', () => {
        // 预热一次，排除首次 JIT/磁盘缓存抖动
        createSandbox();
        const t = process.hrtime.bigint();
        createSandbox();
        sandboxMs = Number(process.hrtime.bigint() - t) / 1e6;
        assert(sandboxMs < 1000, '沙箱创建 ' + fmt(sandboxMs) + '（上限 1000ms）');
        return fmt(sandboxMs);
    });

    check('权威对局创建 < 1500ms（原实现约 1.9–2.0s/局）', () => {
        const t = process.hrtime.bigint();
        const match = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const ms = Number(process.hrtime.bigint() - t) / 1e6;
        assert(match.game && match.game.isServerMode, '服务端快速模式未启用');
        assert(ms < 1500, '对局创建 ' + fmt(ms) + '（上限 1500ms）');
        return fmt(ms);
    });

    // AI 常驻 worker：没有 Python 就跳过
    const worker = new AiWorker({ timeoutMs: 8000 });
    try {
        let ok = false;
        try { ok = await worker.warmup(); } catch (_) { ok = false; }
        if (!ok) {
            console.log('  ⏭️  AI 常驻 worker：本机没有可用 Python，跳过');
        } else {
            const state = {
                player_id: 1, round: 1, grid_width: 20, grid_height: 20,
                action_points_p1: 8, action_points_p2: 8,
                units: [{
                    uid: 'u1', type: 'sword_warrior', player: 1, row: 5, col: 3,
                    hp: 8, max_hp: 8, direction: 'right', speed: 3, attack_range: 1,
                    damage: 8, armor_value: 3, armor_durability: 6,
                    moves_this_turn: 0, has_attacked: false
                }]
            };
            await worker.request(state);   // 预热后的第一次
            let total = 0;
            const n = 5;
            let lastAction = null;
            for (let i = 0; i < n; i++) {
                const t = process.hrtime.bigint();
                lastAction = await worker.request(state);
                total += Number(process.hrtime.bigint() - t) / 1e6;
            }
            const avg = total / n;
            check('AI 常驻 worker：预热后每步决策 < 200ms（原实现每步重启 Python）', () => {
                assert(lastAction && lastAction.action_type, 'worker 没返回 action_type：' + JSON.stringify(lastAction));
                assert(avg < 200, '平均 ' + fmt(avg) + '/步（上限 200ms）');
                return '平均 ' + fmt(avg) + ' / ' + n + ' 步';
            });
        }
    } finally {
        worker.close();
    }

    console.log('\n' + '─'.repeat(46));
    console.log(`后端速度回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error('测试异常:', err); process.exit(1); });
