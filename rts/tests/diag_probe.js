/* 诊断脚本: 1) 斜向移动路径分析 2) 对峙场景性能基准 */
'use strict';
const { Game, DIRS, dirOf } = require('../engine.js');
const { RTS_UNITS } = require('../units.js');

console.log('═══ 1. BFS 路径方向分析 ═══');
const g = new Game({ seed: 42 });
const u = g._spawn(1, 'sword_warrior', 15, 20);
console.log('起始: (15,20)');
// 正北 5 格
let p = g._buildPath(u, 10, 20);
console.log('目标正北(10,20):', JSON.stringify(p));
// 正东 5 格
p = g._buildPath(u, 15, 25);
console.log('目标正东(15,25):', JSON.stringify(p));
// 正南 4 格
p = g._buildPath(u, 19, 20);
console.log('目标正南(19,20):', JSON.stringify(p));
// 正西 4 格
p = g._buildPath(u, 15, 16);
console.log('目标正西(15,16):', JSON.stringify(p));
// 斜向 5 格
p = g._buildPath(u, 10, 25);
console.log('目标斜向(10,25):', JSON.stringify(p));
// 混合: 北3 东1
p = g._buildPath(u, 12, 21);
console.log('目标北3东1(12,21):', JSON.stringify(p));

console.log('\n═══ 2. dirOf 主方向索引 ═══');
for (const [dr, dc] of [[-1,0],[0,1],[1,0],[0,-1],[-1,1],[1,1],[1,-1],[-1,-1]]) {
    console.log(`(${dr},${dc}) → dir ${dirOf(dr,dc)}`);
}

console.log('\n═══ 3. 对峙场景性能 (80 单位, 相互堵路) ═══');
function makeStalemate(seed) {
    const gg = new Game({ seed });
    // 双方各 30 战斗单位 + 10 民夫, 在中场互相堵住
    for (let i = 0; i < 20; i++) {
        gg._spawn(1, 'sword_warrior', 13 + (i % 4), 20 + Math.floor(i / 4));
        gg._spawn(2, 'sword_warrior', 16 + (i % 4), 28 - Math.floor(i / 4));
    }
    for (let i = 0; i < 10; i++) {
        gg._spawn(1, 'civilian', 12, 6 + i);
        gg._spawn(2, 'civilian', 18, 43 - i);
    }
    // 双方下令向对方推进 → 在中场堵死
    for (const u of gg.units) {
        if (u.player === 1) u.order = { targetR: 15, targetC: 30, formation: 'line', path: null };
        else u.order = { targetR: 15, targetC: 20, formation: 'line', path: null };
    }
    return gg;
}
const g2 = makeStalemate(7);
const N = 600;   // 10 秒
const t0 = process.hrtime.bigint();
let maxMs = 0, stuck = 0;
for (let i = 0; i < N; i++) {
    const s = process.hrtime.bigint();
    g2.update(1 / 60);
    const el = Number(process.hrtime.bigint() - s) / 1e6;
    if (el > maxMs) maxMs = el;
    if (i > 60 && g2.units.some(u => u.order && u.order.path === null)) stuck++;
}
const total = Number(process.hrtime.bigint() - t0) / 1e6;
console.log(`60 单位+20 民夫, 600 tick (10s): 总 ${total.toFixed(0)}ms, 平均 ${(total / N).toFixed(2)}ms/tick, 最差 ${maxMs.toFixed(1)}ms/tick`);
console.log(`60fps 预算 = 16.6ms/tick → ${maxMs > 16.6 ? '❌ 超预算 ' + (maxMs / 16.6).toFixed(1) + 'x' : '✅ 在预算内'}`);
console.log(`堵路重试 tick 数: ${stuck}/${N}`);
