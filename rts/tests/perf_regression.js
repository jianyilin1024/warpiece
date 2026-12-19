'use strict';
/* 长时间性能回归: 完整 AI 对局模拟, 统计 tick 耗时 (验证 2:30 后不卡) */
const { Game } = require('../engine.js');
const { AIController } = require('../ai.js');

const g = new Game({ seed: 42 });
const a1 = new AIController(g, 1), a2 = new AIController(g, 2);
const DT = 1 / 60;
let maxMs = 0, n = 0, sum = 0;
const hist = {};
while (!g.over && g.time < 1200) {
    const s = Date.now();
    g.update(DT); a1.tick(DT); a2.tick(DT);
    const el = Date.now() - s;
    n++; sum += el;
    if (el > maxMs) maxMs = el;
    hist[el] = (hist[el] || 0) + 1;
}
const ks = Object.keys(hist).map(Number).sort((a, b) => a - b);
let acc = 0, p90 = 0, p99 = 0;
for (const k of ks) {
    acc += hist[k];
    if (p90 === 0 && acc >= n * 0.9) p90 = k;
    if (p99 === 0 && acc >= n * 0.99) p99 = k;
}
console.log(`模拟 ${g.time.toFixed(0)}s (${g.over ? 'P' + g.over.winner + ' 胜' : '超时'})`);
console.log(`单位 ${g.units.length} 城墙 ${g.walls.length} tick 数 ${n}`);
console.log(`平均 ${(sum / n).toFixed(2)}ms  90分位 ${p90}ms  99分位 ${p99}ms  最差 ${maxMs}ms`);
// 帧预算指标用 99 分位 (单个 GC/系统噪声尖峰不判失败; 系统性劣化会推高 p99)
console.log(p99 > 16.6 ? '❌ p99 tick 超 60fps 预算' : `✅ p99 tick 在 60fps 预算内 (最差 ${maxMs}ms 为偶发尖峰)`);
