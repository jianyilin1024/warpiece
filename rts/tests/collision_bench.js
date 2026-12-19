/* 列王征阵·RTS — 碰撞模式基准测试 (V1 穿越 vs V2 优先级)
 * 相同种子 × 两种 COLLISION_MODE 各跑整局, 对比:
 *   - 性能: 平均/最大/99 分位 tick 耗时 (ms)
 *   - 对局质量: 分出胜负? 耗时? 静止重叠数? 卡死单位 (有指令却 idle)? 阵型成型率?
 * 用法: node rts/tests/collision_bench.js
 */
'use strict';
const { Game } = require('../engine.js');
const { AIController } = require('../ai.js');
const { RTS_RULES } = require('../units.js');

const SEEDS = [2026, 7, 123, 555, 42];
const DT = 1 / 60;
const MAX_S = 720;   // 最长模拟 12 分钟 (900s 引擎超时前通常已分胜负)

function runMatch(mode, seed) {
    const saved = RTS_RULES.COLLISION_MODE;
    RTS_RULES.COLLISION_MODE = mode;
    const g = new Game({ seed });
    const ai1 = new AIController(g, 1);
    const ai2 = new AIController(g, 2);
    const ticks = [];
    let t0 = Date.now();
    let nextSample = 0, sampleN = 0, sampleSum = 0, sampleMax = 0;
    const p99s = [];
    let overlapEvents = 0, stuckPeak = 0, formedSum = 0, formedN = 0;
    let lastOverlapCheck = 0;
    let guard = 0;
    while (!g.over && g.time < MAX_S && guard++ < 200000) {
        g.update(DT);
        ai1.tick(DT);
        ai2.tick(DT);
        // 每 5 秒采一个 tick 性能样本 (50 tick 窗口的均值)
        if (g.time >= nextSample) {
            const el = Date.now() - t0;
            t0 = Date.now();
            const perTick = el / 50;
            ticks.push(perTick);
            nextSample = g.time + 5;
        }
        // 质量采样: 每 10 秒
        if (g.time - lastOverlapCheck >= 10) {
            lastOverlapCheck = g.time;
            // 静止重叠 (双方均非 moving 且同格)
            let ov = 0;
            for (let i = 0; i < g.units.length; i++) for (let j = i + 1; j < g.units.length; j++) {
                const a = g.units[i], b = g.units[j];
                if (a.dead || b.dead || a.state === 'moving' || b.state === 'moving') continue;
                if (a.row === b.row && a.col === b.col) ov++;
            }
            if (ov > 0) overlapEvents++;
            // 卡死: 有指令 (order) 却 idle 且无重试计划 (引擎 _pathRetry 通常 0.25~0.5s) — 停滞无进展
            let stuck = 0;
            for (const u of g.units) {
                if (u.dead || !u.order || u.state !== 'idle') continue;
                if (u._pathRetry && g.time < u._pathRetry) continue;   // 等待中 (让行/重试) 不算卡死
                stuck++;
            }
            stuckPeak = Math.max(stuckPeak, stuck);
            // 阵型成型率
            let formed = 0;
            for (const u of g.units) if (!u.dead && u.formation) formed++;
            formedSum += formed; formedN++;
        }
    }
    RTS_RULES.COLLISION_MODE = saved;
    const sorted = ticks.slice().sort((a, b) => a - b);
    const avg = ticks.length ? ticks.reduce((a, b) => a + b, 0) / ticks.length : 0;
    const max = sorted.length ? sorted[sorted.length - 1] : 0;
    const p99 = sorted.length ? sorted[Math.floor(sorted.length * 0.99)] : 0;
    return {
        mode, seed,
        ended: !!g.over, winner: g.over ? g.over.winner : 0, time: g.time,
        ticks: ticks.length, avg, max, p99,
        overlapEvents, stuckPeak,
        formedAvg: formedN ? formedSum / formedN : 0,
        units: g.units.length
    };
}

function fmt(x) { return (Math.round(x * 10) / 10).toString(); }

console.log('═══ 碰撞模式基准: V1 穿越 vs V2 优先级 (5 种子 × 整局) ═══');
const agg = { 1: null, 2: null };
for (const mode of [1, 2]) {
    console.log(`\n── 模式 ${mode} (${mode === 1 ? 'V1 友方穿越' : 'V2 优先级预订'}) ──`);
    const rows = [];
    for (const seed of SEEDS) rows.push(runMatch(mode, seed));
    const sum = rows.reduce((a, r) => ({
        wins: a.wins + (r.ended ? 1 : 0),
        time: a.time + r.time,
        avg: a.avg + r.avg, max: a.max + r.max, p99: a.p99 + r.p99,
        overlap: a.overlap + r.overlapEvents,
        stuck: a.stuck + r.stuckPeak,
        formed: a.formed + r.formedAvg
    }), { wins: 0, time: 0, avg: 0, max: 0, p99: 0, overlap: 0, stuck: 0, formed: 0 });
    const n = rows.length;
    agg[mode] = { ...sum, n };
    for (const r of rows) {
        console.log(`  seed=${r.seed}: ${r.ended ? 'P' + r.winner : '超时'} @ ${r.time.toFixed(0)}s · tick ${fmt(r.avg)}ms/avg ${fmt(r.max)}ms/max ${fmt(r.p99)}ms/p99 · 重叠采样 ${r.overlapEvents} · 卡死峰值 ${r.stuckPeak} · 阵型均值 ${fmt(r.formedAvg)}`);
    }
    console.log(`  Σ: ${sum.wins}/${n} 局分胜负 · 平均时长 ${(sum.time / n / 60).toFixed(1)}min · tick ${fmt(sum.avg / n)}ms/avg ${fmt(sum.max / n)}ms/max ${fmt(sum.p99 / n)}ms/p99 · 重叠 ${sum.overlap} · 卡死 ${sum.stuck} · 阵型 ${fmt(sum.formed / n)}`);
}

const a = agg[1], b = agg[2];
console.log('\n═══ 对比 ═══');
console.log(`  分出胜负:   V1 ${a.wins}/${a.n}  vs  V2 ${b.wins}/${b.n}`);
console.log(`  平均时长:   V1 ${(a.time / a.n / 60).toFixed(1)}min  vs  V2 ${(b.time / b.n / 60).toFixed(1)}min`);
console.log(`  tick 平均:  V1 ${fmt(a.avg / a.n)}ms  vs  V2 ${fmt(b.avg / b.n)}ms`);
console.log(`  tick 最大:  V1 ${fmt(a.max / a.n)}ms  vs  V2 ${fmt(b.max / b.n)}ms`);
console.log(`  静止重叠:   V1 ${a.overlap}  vs  V2 ${b.overlap}`);
console.log(`  卡死峰值:   V1 ${a.stuck}  vs  V2 ${b.stuck}`);
console.log(`  阵型均值:   V1 ${fmt(a.formed / a.n)}  vs  V2 ${fmt(b.formed / b.n)}`);

// 综合评分: 性能 (tick avg/max) 60% + 质量 (重叠/卡死/胜负) 40%
// 注: "卡死" 指标含采样伪影 (指令刚发出/重试刚过期的瞬时态, 下一 tick 即恢复) → 仅作参考;
// 静止重叠是硬约束 (用户规格: 同一格不能停留 2+ 单位), 权重最高
function score(x) {
    const perf = (x.avg / x.n) * 0.6 + (x.max / x.n) * 0.4;
    const quality = x.overlap * 20 + (x.wins < x.n ? 5 : 0);
    return { perf, quality, total: perf + quality };
}
const sa = score(a), sb = score(b);
console.log(`  综合分 (越低越好): V1 ${sa.total.toFixed(1)} (性能${sa.perf.toFixed(1)}+质量${sa.quality.toFixed(1)})  vs  V2 ${sb.total.toFixed(1)} (性能${sb.perf.toFixed(1)}+质量${sb.quality.toFixed(1)})`);
const winner = sa.total <= sb.total ? 1 : 2;
console.log(`\n👉 推荐 COLLISION_MODE = ${winner} (${winner === 1 ? 'V1 友方穿越' : 'V2 优先级预订'})`);
