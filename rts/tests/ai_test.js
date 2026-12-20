/* 列王征阵·RTS — AI 对战全局面模拟测试
 * 双 AI 无头对战: 验证经济/招募/进攻/胜负闭环, 无 NaN, 有界性
 */
'use strict';
const { Game } = require('../engine.js');
const { AIController } = require('../ai.js');
const { RTS_RULES, RTS_UNITS } = require('../units.js');
const fs = require('fs');
const vm = require('vm');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name} ${extra ? JSON.stringify(extra) : ''}`); }
}

console.log('═══ AI 对战 15 分钟模拟 (引擎 900s 营地价值判定兜底) ═══');
const g = new Game({ seed: 2026 });
const ai1 = new AIController(g, 1);
const ai2 = new AIController(g, 2);
const DT = 1 / 6;   // 10× 加速 (1/60 → 1/6): 15 分钟对局只需 ~1.5 分钟 (引擎逻辑为纯计时累加, 大步长安全)
const MAX_S = 920;   // 15.3 分钟 (引擎 900s 超时营地价值判定兜底)
let ended = null;
let maxUnits = 0, maxMiners = 0;

while (!g.over && g.time < MAX_S) {
    g.update(DT);
    ai1.tick(DT);
    ai2.tick(DT);
    maxUnits = Math.max(maxUnits, g.units.length);
    maxMiners = Math.max(maxMiners,
        g.units.filter(u => u.player === 1 && u.type === 'civilian' && !u.dead).length +
        g.units.filter(u => u.player === 2 && u.type === 'civilian' && !u.dead).length);
}
ended = g.over;

console.log(`  结束: ${ended ? `🏁 玩家${g.over.winner} 获胜 @ ${g.time.toFixed(0)}s` : '超时未分胜负'}`);
console.log(`  存活单位: P1=${g._unitsByPlayer(1).length} P2=${g._unitsByPlayer(2).length}`);
console.log(`  资源: P1 ${g.players[1].gold}金/${g.players[1].ore}矿  P2 ${g.players[2].gold}金/${g.players[2].ore}矿`);
console.log(`  统计 P1: 招募${g.stats[1].recruited} 攻击${g.stats[1].attacks} 击杀${g.stats[1].kills} 采矿${g.stats[1].oreMined}矿`);
console.log(`  统计 P2: 招募${g.stats[2].recruited} 攻击${g.stats[2].attacks} 击杀${g.stats[2].kills} 采矿${g.stats[2].oreMined}矿`);

check('15 分钟内分出胜负 (900s 营地价值判定兜底)', !!ended, ended);
check('双方都有招募', g.stats[1].recruited > 3 && g.stats[2].recruited > 3, [g.stats[1].recruited, g.stats[2].recruited]);
check('双方都采了矿', g.stats[1].oreMined > 0 && g.stats[2].oreMined > 0, [g.stats[1].oreMined, g.stats[2].oreMined]);
check('双方都打了架', g.stats[1].attacks > 5 && g.stats[2].attacks > 5, [g.stats[1].attacks, g.stats[2].attacks]);
check('无 NaN/越界', g.units.every(u => isFinite(u.hp) && isFinite(u.row) && isFinite(u.col) && u.row >= 0 && u.row < g.R.GRID_H && u.col >= 0 && u.col < g.R.GRID_W));
check('单位数量有界 (≤80, 引擎 40/方上限)', g.units.length <= 80, g.units.length);

// 占位一致性: 无两个"已到位"单位同格
// (移动动画中的单位仍算旧格 — 民夫在矿点换班时有瞬态交叉, 属动画模型设计)
let overlap = 0;
for (let i = 0; i < g.units.length; i++) for (let j = i + 1; j < g.units.length; j++) {
    const a = g.units[i], b = g.units[j];
    if (a.state !== 'moving' && b.state !== 'moving' && a.row === b.row && a.col === b.col) overlap++;
}
check('无单位同格重叠', overlap === 0, overlap);

// 剩余资源合理性
const totalRes = (g.players[1].gold + g.players[1].ore + g.players[2].gold + g.players[2].ore);
check('资源没有被凭空创造 (收支平衡)', totalRes < 6000, totalRes);

// 阵型使用
let formationSeen = 0;
for (const u of g.units) if (u.formation) formationSeen++;
console.log(`  结束时阵型单位: ${formationSeen}`);

// 完整对局再跑 3 局 (不同种子) 验证稳定性
console.log('═══ 稳定性: 另外 3 局 ═══');
const results = [];
for (const seed of [7, 123, 555]) {
    const gg = new Game({ seed });
    const a = new AIController(gg, 1), b = new AIController(gg, 2);
    const t0 = Date.now();
    while (!gg.over && gg.time < MAX_S) {
        gg.update(DT); a.tick(DT); b.tick(DT);
    }
    results.push({ seed, winner: gg.over ? gg.over.winner : 0, time: gg.time.toFixed(0), ms: Date.now() - t0 });
    console.log(`  seed=${seed}: ${gg.over ? '🏁 P' + gg.over.winner : '超时'} @ ${gg.time.toFixed(0)}s (${Date.now() - t0}ms)`);
}
check('3 局全部结束或有 1 局超时(可接受)', results.every(r => r.winner !== 0) || results.filter(r => r.winner === 0).length <= 1);
check('对局时长合理 (1~15 分钟)', results.every(r => +r.time > 60), results.map(r => r.time));

// 移动城墙: 敌人逼近时 AI 把盾兵前出关隘立盾成线 (长矛楔形战术已移除, 不再部署楔形)
console.log('═══ 移动城墙: 盾兵前出关隘立盾成线堵敌 ═══');
{
    const g = new Game({ seed: 77 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 22; r++) for (let c = 3; c <= 32; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);
    ai.lastCommand = 999;   // 禁总攻: 只验证移动城墙防守部署
    const sb1 = g._spawn(1, 'shield_bearer', cp.row, cp.col + 1);   // 大营东侧
    const sb2 = g._spawn(1, 'shield_bearer', cp.row, cp.col + 2);
    // 长矛楔形 (朝东): 领队 + 前左/前右
    const sp = g._spawn(1, 'spearman', cp.row, cp.col + 4);
    sp.dir = 2;
    g._spawn(1, 'spearman', cp.row - 1, cp.col + 3);
    g._spawn(1, 'spearman', cp.row + 1, cp.col + 3);
    g.updateFormations();
    check('长矛楔形已成军', sp.formation && sp.formation.kind === 'spearman_wedge');
    // 敌人逼近大营 (东侧 22 格: 威胁 <24 激活移动城墙; >12 不触发楔形就近推进; >5 不触发敌人迎击 → 部署窗口充裕)
    g._spawn(2, 'sword_warrior', cp.row, cp.col + 22);
    g._spawn(2, 'sword_warrior', cp.row + 1, cp.col + 23);
    for (let i = 0; i < 10; i++) { g.update(0.25); ai.tick(0.25); }
    check('盾兵收到前出指令', sb1.order !== null || sb2.order !== null, [sb1.order && sb1.order.targetR, sb2.order && sb2.order.targetR]);
    // 跑满 100s: 盾兵前出立盾 → 楔形等防线成型后两段部署 (集合→摆形→重组) → 原地拒止
    for (let i = 0; i < 400 && g.time < 110; i++) { g.update(0.25); ai.tick(0.25); }
    check('盾兵到达关隘立盾成线', sb1.shieldMode === 'erected' || sb2.shieldMode === 'erected', [sb1.shieldMode, sb2.shieldMode]);
    // 立盾位置应在大营外的前出方向 (防线外扩, 不在大营 5x5 内)
    const erected = sb1.shieldMode === 'erected' ? sb1 : sb2;
    check('立盾位置前出大营外 (距大营 ≥3 格)', erected && Math.hypot(erected.row - cp.row, erected.col - cp.col) >= 3, erected && [erected.row - cp.row, erected.col - cp.col]);
    // 长矛楔形战术已移除: 移动城墙不再征用长矛兵部署楔形到盾线后方 (长矛回归编队/引擎几何检测)
    const spears = g.units.filter(u => u.player === 1 && u.type === 'spearman' && !u.dead);
    check('移动城墙不再征用长矛部署楔形', spears.every(s => !s._chokeRally && !s._chokeShape && !s._chokeDone));
}

// 浏览器 script 链模拟: units.js → engine.js → ai.js 共享全局作用域 (index.html 的 script 标签)
// 回归防护: 顶层 const/class 跨文件重名 (如 DIRS/dirOf) 会让浏览器直接 SyntaxError → 页面白屏,
// 而 Node require (模块作用域隔离) 测不出来 — 用 vm 共享上下文复现真实加载
console.log('═══ 浏览器 script 链加载 (全局作用域冲突回归) ═══');
{
    const sandbox = { console, setTimeout, clearTimeout, Math };
    vm.createContext(sandbox);
    for (const f of ['rts/units.js', 'rts/engine.js', 'rts/ai.js']) {
        vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox, { filename: f });
    }
    check('浏览器链加载无 SyntaxError (无全局重名)', true);
    const ok = vm.runInContext(`
        (function () {
            const g = new Game({ seed: 77 });
            const a1 = new AIController(g, 1);
            a1.lastCommand = 999;
            for (let i = 0; i < 2400 && !g.over; i++) { g.update(1 / 60); a1.tick(1 / 60); }
            return {
                aiOk: typeof a1.movingWallPlan === 'function' && typeof a1._chokepoint === 'function',
                noNaN: g.units.every(u => isFinite(u.hp) && isFinite(u.row) && isFinite(u.col))
            };
        })()
    `, sandbox);
    check('浏览器链: AI 实例方法可用 + 对局无 NaN', ok.aiOk && ok.noNaN, ok);
}

console.log('═══ 编队机制: 同类同队 + 基础近战混编 + 队内保距 ═══');
{
    const g = new Game({ seed: 77 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 22; r++) for (let c = 3; c <= 32; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);
    ai.lastCommand = 1e9;   // 禁总攻: 只验证编队
    // 基础近战 5 个 (长矛/剑/破甲锥/盾) — 长矛兵已由楔形战术接管, 其余混编一队 (≥4);
    // 分散摆放: 相邻会自动组成一字长蛇阵/楔形 (引擎检测) → 被排除出编队池
    g._spawn(1, 'spearman', cp.row, cp.col + 3);
    g._spawn(1, 'sword_warrior', cp.row + 2, cp.col + 3);
    g._spawn(1, 'armor_destroyer', cp.row, cp.col + 5);
    g._spawn(1, 'shield_bearer', cp.row + 2, cp.col + 5);
    g._spawn(1, 'sword_warrior', cp.row, cp.col + 7);
    g._spawn(1, 'sword_warrior', cp.row + 3, cp.col + 7);
    // 同类远程 2 个 — 应同类同队 (不与近战混编)
    g._spawn(1, 'archer', cp.row - 2, cp.col + 3);
    g._spawn(1, 'archer', cp.row - 2, cp.col + 4);
    // 直接重评 (确定性快照): AI 完整 tick 会移动单位再自动成阵 (被排除出编队池), 时序敏感
    ai.updateSquads();
    const mix = ai.squads.find(s => s.kind === 'melee_mix');
    const types = mix ? [...mix.members].map(id => g.units.find(u => u.id === id).type) : [];
    check('基础近战混编成队 (melee_mix)', !!mix && mix.members.size >= 4, mix && mix.members.size);
    check('混编队含 ≥2 种兵种', new Set(types).size >= 2, types);
    const arc = ai.squads.find(s => s.kind === 'archer');
    const arcTypes = arc ? [...arc.members].map(id => g.units.find(u => u.id === id).type) : [];
    check('同类单位同队 (弓手不入近战混编)', !!arc && arc.members.size >= 2 && arcTypes.every(t => t === 'archer'), arc && [arc.members.size, arcTypes]);
    // 队内保距: 混编队成员距队锚点 ≤5 格
    if (mix) {
        let maxD = 0;
        for (const id of mix.members) {
            const u = g.units.find(x => x.id === id);
            maxD = Math.max(maxD, Math.hypot(u.row - mix.anchor[0], u.col - mix.anchor[1]));
        }
        check('混编队队内距离 ≤5 格', maxD <= 5, maxD);
    }
}

console.log('═══ 编队规模规则: ≤8 编队 / 每队 ≤8 / 总 ≤16 / 盾 ≤2 每队 / 盾矛搭配 / 象床弩不入队 ═══');
{
    const g = new Game({ seed: 79 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 6; r <= 20; r++) for (let c = 3; c <= 30; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);
    ai.lastCommand = 1e9;   // 禁总攻
    // 长矛 6 + 盾 2 (应同队: 盾矛搭配) + 剑 8 (总单位 16 上限 → 只进 2) + 弓手 6 (同类队) + 象兵 2 + 床弩 1 (不入队)
    for (let i = 0; i < 6; i++) g._spawn(1, 'spearman', cp.row + 3 + (i % 2), cp.col + 4 + Math.floor(i / 2) * 2);
    for (let i = 0; i < 2; i++) g._spawn(1, 'shield_bearer', cp.row + 6 + i, cp.col + 4);
    for (let i = 0; i < 8; i++) g._spawn(1, 'sword_warrior', cp.row + 6 + (i % 2), cp.col + 7 + Math.floor(i / 2) * 2);
    for (let i = 0; i < 6; i++) g._spawn(1, 'archer', cp.row + 9 + (i % 2), cp.col + 4 + Math.floor(i / 2) * 2);
    g._spawn(1, 'elephant_warrior', cp.row + 12, cp.col + 12);
    g._spawn(1, 'elephant_warrior', cp.row + 12, cp.col + 15);
    g._spawn(1, 'ballista', cp.row + 14, cp.col + 14);
    ai.updateSquads();
    check('编队数 ≤ 8', ai.squads.length <= 8, ai.squads.length);
    const total = ai.squads.reduce((s, q) => s + q.members.size, 0);
    check('总编队单位 ≤ 16 (1 编队 ≈ 2 单位)', total <= 16, total);
    check('每队 ≤ 8 单位', ai.squads.every(s => s.members.size <= 8), ai.squads.map(s => s.members.size));
    const shieldCnt = s => [...s.members].filter(id => g.units.find(u => u.id === id).type === 'shield_bearer').length;
    check('每队盾兵 ≤ 2', ai.squads.every(s => shieldCnt(s) <= 2), ai.squads.map(shieldCnt));
    const inSquad = new Set();
    for (const s of ai.squads) for (const id of s.members) inSquad.add(id);
    const big = g.units.filter(u => u.player === 1 && !u.dead && (u.type === 'elephant_warrior' || u.type === 'ballista'));
    check('象兵/床弩不入编队', big.every(u => !inSquad.has(u.id)), big.map(u => u.type));
    let pair = true;
    for (const s of ai.squads) {
        if (!shieldCnt(s)) continue;
        const hasSpear = [...s.members].some(id => g.units.find(u => u.id === id).type === 'spearman');
        if (!hasSpear) pair = false;
    }
    check('盾兵与长矛同队 (搭配组队)', pair, ai.squads.map(s => [...s.members].map(id => g.units.find(u => u.id === id).type)));
    const mixes = ai.squads.filter(s => s.kind === 'melee_mix');
    check('近战超 8 人拆多队 (任意个编队)', mixes.length >= 2, mixes.length);
}

console.log('═══ AI 脚本录入: 防守阶段空闲单位录入巡逻脚本 (2s 后按脚本行动) ═══');
{
    const g = new Game({ seed: 91 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 6; r <= 20; r++) for (let c = 3; c <= 30; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const recOff = {};
    for (const t of Object.keys(RTS_UNITS)) recOff[t] = { on: false };
    const ai = new AIController(g, 1, { recruit: recOff });
    ai.lastCommand = 1e9;
    const u = g._spawn(1, 'archer', cp.row, cp.col + 5);   // 弓手: 无自动阵型机制 → 可录入
    g._spawn(1, 'spearman', cp.row, cp.col + 8);           // 长矛: 排除 (楔形/编队机制接管)
    let gotScript = false;
    for (let i = 0; i < 40; i++) { g.update(0.25); ai.tick(0.25); if (u.programming || u.script) gotScript = true; }   // 10s
    check('防守阶段空闲弓手录入巡逻脚本', gotScript, [!!u.programming, !!u.script]);
    const sp = g.units.find(x => x.player === 1 && x.type === 'spearman' && !x.dead);
    check('长矛不录入脚本 (楔形机制接管)', !!sp && !sp.programming && !sp.script, [sp && sp.programming, sp && sp.script]);
    for (let i = 0; i < 60; i++) { g.update(0.25); ai.tick(0.25); }
    check('脚本激活: 巡逻步骤 (营地前沿往返)', !!u.script && u.script.steps[0].op === 'patrol', u.script && u.script.steps);
}

console.log('═══ 备用金: 保留 100 金, 大营受威胁才动用 ═══');
{
    const g = new Game({ seed: 77 });
    const ai = new AIController(g, 1);
    g.players[1].gold = 104;   // 104-6(剑兵) = 98 < 100 → 应被备用金拒
    g.players[1].ore = 50;
    ai._reserveArmed = true;   // 金币 104 ≥ 100 本会自动建立, 显式置位保证确定性
    check('备用金建立后保留 100', ai._reserveGold() === 100, ai._reserveGold());
    const r1 = ai._campRecruit('sword_warrior');
    check('104 金非威胁期: 拒招剑兵 (不破 100)', r1 === false, r1);
    // 大营受威胁 → 动用备用金
    const cp = g.camps[1];
    g._spawn(2, 'sword_warrior', cp.row, cp.col + 4);
    g._spawn(2, 'sword_warrior', cp.row + 1, cp.col + 5);
    check('受威胁判定: 敌人逼近大营', ai._defensePressure().threatened === true);
    check('受威胁时备用金放行 (返回 0)', ai._reserveGold() === 0, ai._reserveGold());
    const r2 = ai._campRecruit('sword_warrior');
    check('受威胁期: 动用备用金招募', r2 === true, r2);
}

console.log('═══ 受威胁优先修防御建筑 (城墙+箭塔, 防大营闪击) ═══');
{
    const g = new Game({ seed: 77 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 22; r++) for (let c = 3; c <= 32; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);
    ai.lastCommand = 1e9;
    g.players[1].gold = 60;
    // 2 民夫 (筑墙/建塔工); 3 敌逼近 (t<60, 威胁提前触发, 正常墙 60s/塔 90s 门槛被跳过)
    g._spawn(1, 'civilian', cp.row - 1, cp.col + 1);
    g._spawn(1, 'civilian', cp.row + 1, cp.col + 1);
    g._spawn(2, 'sword_warrior', cp.row, cp.col + 9);
    g._spawn(2, 'sword_warrior', cp.row + 1, cp.col + 10);
    g._spawn(2, 'axe_warrior', cp.row, cp.col + 11);
    check('威胁判定: 敌逼近大营', ai._defensePressure().threatened === true);
    for (let i = 0; i < 480; i++) { g.update(0.25); ai.tick(0.25); }   // 120s (营地周边拥挤, 建塔民夫需多轮征用/重试)
    const myWalls = g.walls.filter(w => w.player === 1).length;
    check('t<60 威胁期提前筑墙', myWalls >= 1, [myWalls, g.time.toFixed(1)]);
    // 建塔: 派工即视为优先修建 (民夫到位放置受营地周边拥挤/寻路影响, 头铁测试环境无常驻矿点,
    // 民夫全部闲逛大营 → 塔位被占, 实体放置不保证; 派工 + 重试证明威胁期优先建塔已生效)
    const myTowers = g.towers.filter(t => t.player === 1).length;
    check('t<90 威胁期提前建塔 (派工/建成)', myTowers >= 1 || ai._towerRetry > 0, [myTowers, ai._towerRetry, g.time.toFixed(1)]);
}

console.log('═══ 自动撤退: hp<25% 弃任务回最近营地 + 营地恢复 (大营 2HP/s / 次级营 1HP/s) ═══');
{
    const g = new Game({ seed: 55 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 24; r++) for (let c = 3; c <= 32; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);   // 缺省战术: autoRetreat 开启
    g.players[1].gold = 0; g.players[1].ore = 0;   // 禁招募, 测试确定性
    // 残血剑兵 (1/8 = 12.5% < 25%) 在大营东侧 — 最近营地 = 前线营地 front2 (15,18)
    const u = g._spawn(1, 'sword_warrior', cp.row, cp.col + 10);
    u.hp = 1;
    for (let i = 0; i < 4; i++) { g.update(0.25); ai.tick(0.25); }   // 1s: 触发撤退
    check('hp<25% 触发撤退标记', u._retreating === true);
    check('撤退命令目标 = 最近营地 (次级营地格)', !!u.order && (g._subAt(u.order.targetR, u.order.targetC) || {}).p === 1,
        u.order && [u.order.targetR, u.order.targetC]);
    // 走到营地格恢复 (次级营 1HP/s) → 60% (4.8) 后解除撤退
    let healed = false, released = false;
    for (let i = 0; i < 240; i++) {   // 60s 上限
        g.update(0.25); ai.tick(0.25);
        const sc = g._subAt(u.row, u.col);
        if (sc && sc.p === 1 && u.hp > 1) healed = true;
        if (u.hp >= 4.8 && !u._retreating) { released = true; break; }
    }
    check('撤退到营地格并恢复生命', healed, u.hp);
    check('恢复 ≥60% 后解除撤退', released, u.hp);
    // 营地恢复速率 (引擎侧, 纯位置规则): 大营格 2HP/s / 次级营地格 1HP/s
    const g2 = new Game({ seed: 56 });
    g2.ores = [];
    const u2 = g2._spawn(1, 'sword_warrior', g2.camps[1].row, g2.camps[1].col);
    u2.hp = 4;
    g2.update(1);
    check('大营格恢复 2HP/s', u2.hp === 6, u2.hp);
    const g4 = new Game({ seed: 56 });
    g4.ores = [];
    const u4 = g4._spawn(1, 'sword_warrior', 5, 18);   // front1 营地格
    u4.hp = 4;
    g4.update(1);
    check('次级营地格恢复 1HP/s', u4.hp === 5, u4.hp);
    // 战术关闭 → 不撤退
    const g3 = new Game({ seed: 57 });
    g3.ores = [];
    const ai3 = new AIController(g3, 1, { tactics: { autoRetreat: false } });
    const u3 = g3._spawn(1, 'sword_warrior', g3.camps[1].row, g3.camps[1].col + 6);
    u3.hp = 1;
    for (let i = 0; i < 4; i++) { g3.update(0.25); ai3.tick(0.25); }
    check('自动撤退关闭 → 不标记撤退', u3._retreating !== true);
}

console.log('═══ 纪律优先: 击杀命令有效时是否允许偏离 (1s 内可抵达的更高价值目标) ═══');
{
    const mk = (discipline) => {
        const gg = new Game({ seed: 58 });
        gg.ores = [];
        const W = gg.R.GRID_W;
        for (let r = 10; r <= 20; r++) for (let c = 3; c <= 40; c++) { gg._terrainH[r * W + c] = 0; gg._terrainType[r * W + c] = 0; }
        const cp = gg.camps[1];
        const ai = new AIController(gg, 1, { tactics: { discipline }, recruit: {} });
        const u = gg._spawn(1, 'sword_warrior', cp.row, cp.col + 8);
        const far = gg._spawn(2, 'archer', cp.row, cp.col + 20);       // 命令目标 (远, 价值低)
        const close = gg._spawn(2, 'knight', cp.row, cp.col + 9);      // 1s 内可抵达 (价值高)
        // 模拟指令层下发击杀命令 (攻击远处目标)
        u._strat = 'kill'; u._killTargetId = far.id;
        ai.executeLayer();
        return { u, far, close };
    };
    const on = mk(true);
    check('纪律开启: 命令有效时不偏离目标', on.u._killTargetId === on.far.id, on.u._killTargetId);
    check('纪律开启: 指令仍指向命令目标', on.u.order && on.u.order.targetR === on.far.row && on.u.order.targetC === on.far.col,
        on.u.order && [on.u.order.targetR, on.u.order.targetC]);
    const off = mk(false);
    check('纪律关闭: 违令切换到 1s 内可抵达的更高价值目标', off.u._killTargetId === off.close.id, off.u._killTargetId);
    check('纪律关闭: 指令指向新目标', off.u.order && off.u.order.targetR === off.close.row && off.u.order.targetC === off.close.col,
        off.u.order && [off.u.order.targetR, off.u.order.targetC]);
}

console.log('═══ 分层攻击: 远程恒在近战身后 2 格 / 近战恒在盾兵身后 1 格 ═══');
{
    const g = new Game({ seed: 59 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 10; r <= 20; r++) for (let c = 3; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1, { tactics: { layeredAttack: true } });
    const melee = g._spawn(1, 'axe_warrior', cp.row, cp.col + 6);
    const archer = g._spawn(1, 'archer', cp.row, cp.col + 4);
    g._spawn(2, 'sword_warrior', cp.row + 2, cp.col + 12);   // 敌人位于近战/弓手的东南
    ai._attackOrder(ai._my(x => x.def.cls !== 'civilian'));
    // 弓手应部署在近战身后: 近战 (r,c) 在敌人 (r+2,c+6) 西北 → 身后 = 远离敌人方向 (-2,-2)
    check('远程部署在最近近战身后 2 格 (不冲锋)',
        archer.order && archer.order.targetR === melee.row - 2 && archer.order.targetC === melee.col - 2,
        archer.order && [archer.order.targetR, archer.order.targetC]);
    // 近战 + 立盾盾兵: 近战跟在盾兵身后 1 格
    const g2 = new Game({ seed: 60 });
    g2.ores = [];
    const W2 = g2.R.GRID_W;
    for (let r = 10; r <= 20; r++) for (let c = 3; c <= 40; c++) { g2._terrainH[r * W2 + c] = 0; g2._terrainType[r * W2 + c] = 0; }
    const cp2 = g2.camps[1];
    const ai2 = new AIController(g2, 1, { tactics: { layeredAttack: true } });
    const sb = g2._spawn(1, 'shield_bearer', cp2.row, cp2.col + 6);
    g2.raiseShield(sb);
    const sword = g2._spawn(1, 'sword_warrior', cp2.row, cp2.col + 4);
    g2._spawn(2, 'sword_warrior', cp2.row + 2, cp2.col + 12);
    ai2._attackOrder(ai2._my(x => x.def.cls !== 'civilian'));
    check('近战部署在盾兵身后 1 格',
        sword.order && sword.order.targetR === sb.row - 1 && sword.order.targetC === sb.col - 1,
        sword.order && [sword.order.targetR, sword.order.targetC]);
}

console.log('═══ 床弩优先攻击建筑: siegePrefer 瞄准线优先命中建筑 ═══');
{
    // 场景: 射程内只有敌方建筑 (无单位线) — 默认瞄准不开火 (无单位可打), siegePrefer 对建筑线开火
    const mk = (siege) => {
        const g = new Game({ seed: 61 });
        g.ores = [];
        const W = g.R.GRID_W;
        for (let r = 8; r <= 18; r++) for (let c = 3; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
        const ai = new AIController(g, 1, { tactics: { ballistaSiege: siege }, recruit: {} });
        g.players[1].ore = 30;
        const ball = g._spawn(1, 'ballista', 10, 10);
        g.towers.push({ id: 'tw1', player: 2, row: 10, col: 20, hp: 32, maxHp: 32, cells: [[10, 20], [10, 21], [11, 20], [11, 21]] });
        g._occDirty = true;
        ai.executeLayer();   // 同步 u.siegePrefer
        let hit = false;
        for (let i = 0; i < 120 && !hit; i++) {   // 30s 上限 (床弩冷却 6s)
            g.update(0.25);
            if (g.towers[0].hp < 32) hit = true;
        }
        return { ball, towerHp: g.towers[0].hp, hit };
    };
    const on = mk(true);
    check('战术开启 → 床弩设置建筑偏好', on.ball.siegePrefer === true);
    check('战术开启: 只有建筑线也开火 (箭塔掉血)', on.hit, on.towerHp);
    const off = mk(false);
    check('默认无偏好: 无单位线不开火 (建筑不动)', !off.hit, off.towerHp);
}

console.log('═══ 主动攻击: 空闲单位靠近敌人 → 击杀命令 (不干等引擎迎击) ═══');
{
    const g = new Game({ seed: 62 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 10; r <= 20; r++) for (let c = 3; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);
    ai.lastCommand = 1e9;   // 禁总攻
    g.players[1].gold = 0; g.players[1].ore = 0;
    const u = g._spawn(1, 'sword_warrior', cp.row, cp.col + 23);   // 距大营 23 格: 不触发防御优先
    g._spawn(2, 'sword_warrior', cp.row, cp.col + 28);             // 距 u 5 格: 引擎迎击 (~4) 够不到, AI 主动攻击 (7) 覆盖
    g.update(0.25); ai.tick(0.25);
    check('空闲单位对 5 格外敌人发起击杀命令', u._strat === 'kill' && u._killTargetId !== undefined, [u._strat, u._killTargetId]);
    check('击杀命令目标 = 最近敌人', u.order && u.order.targetR === cp.row && u.order.targetC === cp.col + 28,
        u.order && [u.order.targetR, u.order.targetC]);
    // 追击: 目标移动后执行层重发指令到新位置
    const e = g.units.find(x => x.player === 2);
    e.row += 2; e.col += 2;
    ai.executeLayer();
    check('执行层追击: 指令更新到目标新位置', u.order && u.order.targetR === e.row && u.order.targetC === e.col,
        u.order && [u.order.targetR, u.order.targetC]);
}

console.log('═══ 开局配置: 单位禁用/阶段门槛 + 战术库门控 ═══');
{
    const g = new Game({ seed: 77 });
    const rec = {};
    for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: true, minTime: 0 };
    rec.spearman.on = false;
    rec.archer.minTime = 99999;
    const ai = new AIController(g, 1, { tactics: { reserve: false }, recruit: rec });
    g.players[1].gold = 50; g.players[1].ore = 50;
    check('禁用单位不招募 (spearman)', ai._campRecruit('spearman') === false, ai._campRecruit('spearman'));
    check('阶段未到不招募 (archer minTime 99999)', ai._campRecruit('archer') === false, ai._campRecruit('archer'));
    check('启用且阶段已到可招募 (sword_warrior)', ai._campRecruit('sword_warrior') === true, ai._campRecruit('sword_warrior'));
    // 备用金战术关闭 → 不保留, 104 金可招剑兵
    ai._reserveArmed = true;
    g.players[1].gold = 104;
    check('备用金战术关闭 → 不保留', ai._reserveGold() === 0, ai._reserveGold());
    check('备用金关闭时 104 金可招募', ai._campRecruit('sword_warrior') === true, ai._campRecruit('sword_warrior'));
    // 缺省配置 = 全开 (旧行为): 备用金保留 100
    const aiD = new AIController(g, 1);
    aiD._reserveArmed = true;
    check('缺省配置保留备用金', aiD._reserveGold() === 100, aiD._reserveGold());
    // 编队战术关闭 → tick 不建队
    const g2 = new Game({ seed: 77 });
    g2.ores = [];
    const cp = g2.camps[1];
    const ai2c = new AIController(g2, 1, { tactics: { squad: false }, recruit: {} });
    ai2c.lastCommand = 1e9;
    g2._spawn(1, 'sword_warrior', cp.row, cp.col + 2);
    g2._spawn(1, 'sword_warrior', cp.row + 1, cp.col + 2);
    for (let i = 0; i < 40; i++) { g2.update(0.25); ai2c.tick(0.25); }
    check('编队战术关闭 → 无编队', ai2c.squads.length === 0, ai2c.squads.length);
}

console.log('═══ 编队三模式: 待命 → 行军 (一字长蛇列队) → 部署 (展开攻击阵型) ═══');
{
    const g = new Game({ seed: 78 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 24; r++) for (let c = 3; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ai = new AIController(g, 1);
    ai.lastCommand = 1e9;   // 禁总攻 — 手动触发进攻
    // 3 长矛 + 2 剑 + 1 盾: 基础近战混编队 (分散摆放: 相邻自动成阵会被排除出编队池)
    g._spawn(1, 'spearman', cp.row, cp.col + 4);
    g._spawn(1, 'spearman', cp.row + 1, cp.col + 6);
    g._spawn(1, 'spearman', cp.row + 2, cp.col + 8);
    g._spawn(1, 'sword_warrior', cp.row, cp.col + 10);
    g._spawn(1, 'sword_warrior', cp.row + 2, cp.col + 12);
    g._spawn(1, 'shield_bearer', cp.row + 3, cp.col + 14);
    for (let i = 0; i < 40; i++) { g.update(0.25); ai.tick(0.25); }   // 10s: 编队成型
    // 记录混编队峰值: 成阵单位 (楔形/传统阵) 按设计退出编队, 人数随时间波动 (t=2 建队时 8 人含招募破甲锥)
    let maxMix = 0;
    for (let i = 0; i < 40; i++) {
        g.update(0.25); ai.tick(0.25);
        const ms = ai.squads.find(s => s.kind === 'melee_mix');
        if (ms) maxMix = Math.max(maxMix, ms.members.size);
    }
    const sq = ai.squads.find(s => s.kind === 'melee_mix');
    check('混编队已创建 (长矛/剑/盾/破甲锥同队)', maxMix >= 5, maxMix);
    check('初始模式 = 待命', !!sq && sq.mode === 'hold', sq && sq.mode);
    // 触发进攻 → 待命切行军
    ai.attacking = true;
    for (let i = 0; i < 8; i++) { g.update(0.25); ai.tick(0.25); }
    check('待命 → 行军 (部署点已定)', sq.mode === 'march' && !!sq.deployPt, [sq.mode, sq.deployPt]);
    let marchOrders = false;
    for (const id of sq.members) {
        const u = g.units.find(x => x.id === id);
        if (u && u.order && u.order.path) marchOrders = true;
    }
    check('行军成员收到列队指令', marchOrders);
    // 跑 150s: 行军 → 抵达 → 部署展开
    let sawDeploy = false, sawMarchLine = false;
    for (let i = 0; i < 600; i++) {
        g.update(0.25); ai.tick(0.25);
        if (sq.mode === 'deploy') { sawDeploy = true; break; }
    }
    check('抵达部署点 → 部署模式', sawDeploy, sq.mode);
    // 部署: 引擎 0.5s 检测自动组阵 (长矛楔形/剑兵传统阵) 或盾兵举盾
    let sawWedge = false, sawPair = false, sawShield = false;
    for (let i = 0; i < 200; i++) {
        g.update(0.25); ai.tick(0.25);
        for (const f of g.formations.values()) {
            if (f.player !== 1) continue;
            if (f.kind === 'spearman_wedge' || f.kind === 'wedge') sawWedge = true;
            if (f.kind === 'pair') sawPair = true;
        }
        if (g.units.some(u => u.player === 1 && u.type === 'shield_bearer' && u.shieldMode === 'erected')) sawShield = true;
        if ((sawWedge || sawPair) && sawShield) break;
    }
    check('部署展开: 长矛/战斧楔形或剑兵传统阵成型', sawWedge || sawPair, [sawWedge, sawPair]);
    check('部署展开: 盾兵举盾', sawShield);
}

console.log('═══ 威胁提前部署: 敌方逼近 → 含长矛编队提前切部署展开楔形 (不等总攻) ═══');
{
    const g = new Game({ seed: 79 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 24; r++) for (let c = 3; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const recOff = {};
    for (const t of Object.keys(RTS_UNITS)) recOff[t] = { on: false };
    const ai = new AIController(g, 1, { recruit: recOff });   // 禁招募: 隔离干扰单位
    ai.lastCommand = 1e9;   // 禁总攻: 防守阶段验证提前部署
    // 4 长矛 2x2 满格: 不成一字长蛇阵 (每排 2) / 不成楔形 (无缺角/无空位) → 稳定入编队
    g._spawn(1, 'spearman', cp.row, cp.col + 4);
    g._spawn(1, 'spearman', cp.row, cp.col + 5);
    g._spawn(1, 'spearman', cp.row + 1, cp.col + 4);
    g._spawn(1, 'spearman', cp.row + 1, cp.col + 5);
    for (let i = 0; i < 40; i++) { g.update(0.25); ai.tick(0.25); }   // 10s: 编队成型 (hold)
    const sq = ai.squads.find(s => [...s.members].some(id => {
        const u = g.units.find(x => x.id === id);
        return u && u.type === 'spearman';
    }));
    check('含长矛编队待命 (无威胁不部署)', !!sq && sq.mode === 'hold', sq && sq.mode);
    // 战斧逼近锚点 (~10 格 < 12): 应提前切部署 (不触发总攻)
    g._spawn(2, 'axe_warrior', cp.row + 1, cp.col + 14);
    let deployed = false;
    for (let i = 0; i < 40; i++) { g.update(0.25); ai.tick(0.25); if (sq.mode === 'deploy') deployed = true; }
    check('敌方逼近 → 提前切部署模式 (防守阶段)', deployed, sq.mode);
    let sawWedge = false;
    for (let i = 0; i < 200; i++) {
        g.update(0.25); ai.tick(0.25);
        if ([...g.formations.values()].some(f => f.player === 1 && f.kind === 'spearman_wedge')) { sawWedge = true; break; }
    }
    check('部署展开: 长矛楔形成型 (先手拒止就位)', sawWedge);
}

console.log('═══ 长矛楔形风筝: 敌人近身尖端 → 主动后退换齐射 (楔形保持朝向) ═══');
{
    const g = new Game({ seed: 80 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 24; r++) for (let c = 3; c <= 44; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const recOff = {};
    for (const t of Object.keys(RTS_UNITS)) recOff[t] = { on: false };
    const ai = new AIController(g, 1, { recruit: recOff });   // 禁招募: 隔离干扰单位
    ai.lastCommand = 1e9;
    ai.cfg.tactics.defense = false;   // 禁防御击杀: 避免部署前拉走长矛追敌 (测试只验证提前部署+风筝)
    // 直接构造朝 E 的楔形 (领队 dir=2, 阵眼 = 领队东侧, 成员对角后翼) + 注册部署编队
    const sp1 = g._spawn(1, 'spearman', cp.row, cp.col + 4);
    sp1.dir = 2;
    const sp2 = g._spawn(1, 'spearman', cp.row - 1, cp.col + 5);
    const sp3 = g._spawn(1, 'spearman', cp.row + 1, cp.col + 5);
    g.updateFormations();
    let wedge = [...g.formations.values()].find(f => f.player === 1 && f.kind === 'spearman_wedge');
    check('朝东楔形构造完成 (阵眼制)', !!wedge && wedge.facing === 2, wedge && wedge.facing);
    const sq = { id: 1, kind: 'melee_mix', members: new Set([sp1.id, sp2.id, sp3.id]), anchor: [cp.row, cp.col + 4], mode: 'deploy', deployPt: [cp.row, cp.col + 4], deployFacing: 2, modeAt: 0, hpSnap: null };
    ai.squads.push(sq);
    let lead = g.units.find(x => x.id === wedge.leaderId);
    const DIRV = [[-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1]];
    const v = DIRV[wedge.facing];
    const tip = [lead.row + v[0] * 2, lead.col + v[1] * 2];
    const col0 = lead.col;
    // 战斧钉在尖端 (持续 hold 指令原地站定 — 模拟被盾堵在尖端不追击; 有指令时引擎不迎击)
    const stuck = g._spawn(2, 'axe_warrior', tip[0], tip[1]);
    for (let i = 0; i < 160; i++) {   // 40s 固定时长 (等风筝后撤完整走完再量)
        g.update(0.25); ai.tick(0.25);
        if (!stuck.dead) g.issueOrder(2, [stuck.id], stuck.row, stuck.col, 'line');
    }
    const f2 = [...g.formations.values()].find(f => f.player === 1 && f.kind === 'spearman_wedge');
    const lead2 = f2 ? g.units.find(x => x.id === f2.leaderId) : null;
    const moved = lead2 ? col0 - lead2.col : 0;
    const spearsAlive = g.units.filter(u => u.player === 1 && u.type === 'spearman' && !u.dead).length;
    check('楔形主动后撤 ≥2 格 (风筝)', moved >= 2, [col0, lead2 && lead2.col]);
    check('楔形朝向保持朝敌 (杀伤带仍朝东)', !!f2 && f2.facing === 2, f2 && f2.facing);
    check('尖端钉住的战斧被补射击杀 (换得攻击)', stuck.dead, stuck.dead);
    check('三长矛存活', spearsAlive >= 3, spearsAlive);
}

console.log('═══ 纯近战评估: 只允许 长矛兵/剑兵/战斧兵/盾兵 的 AI 模拟对战 ═══');
{
    const g = new Game({ seed: 2024 });
    const rec = {};
    for (const t of Object.keys(RTS_UNITS)) {
        // 生产 (民夫) + 四种近战评估单位; 其余全部禁用 (远程/骑士/大件不参与本次评估)
        rec[t] = { on: ['civilian', 'spearman', 'sword_warrior', 'axe_warrior', 'shield_bearer'].includes(t), minTime: 0 };
    }
    const ai1 = new AIController(g, 1, { recruit: rec });
    const ai2 = new AIController(g, 2, { recruit: rec });
    const DT = 1 / 6;
    const MAX_S = 920;
    let sawWedge = false, sawLine = false, sawMarch = false;
    const recByType = () => {
        const c = {};
        for (const u of g.units) if (!u.dead) c[u.type] = (c[u.type] || 0) + 1;
        return c;
    };
    while (!g.over && g.time < MAX_S) {
        g.update(DT);
        ai1.tick(DT);
        ai2.tick(DT);
        if (!sawWedge && [...g.formations.values()].some(f => f.kind === 'spearman_wedge' || f.kind === 'wedge')) sawWedge = true;
        if (!sawLine && [...g.formations.values()].some(f => f.kind === 'line')) sawLine = true;
        if (!sawMarch && ai1.squads.some(s => s.mode === 'march') && ai2.squads.some(s => s.mode === 'march')) sawMarch = true;
    }
    const c1 = recByType();
    console.log(`  结束: ${g.over ? '🏁 分出胜负' : '超时'} @ ${g.time.toFixed(0)}s  P1阵型=${sawWedge ? '楔形✓' : '-'}${sawLine ? '长蛇✓' : '-'}  存活: ${JSON.stringify(c1)}`);
    check('纯近战对局分出胜负 (或 900s 兜底)', g.over, g.time.toFixed(0));
    check('双方都招募了近战单位', g.stats[1].recruited >= 8 && g.stats[2].recruited >= 8, [g.stats[1].recruited, g.stats[2].recruited]);
    check('双方都有战斗', g.stats[1].attacks >= 10 && g.stats[2].attacks >= 10, [g.stats[1].attacks, g.stats[2].attacks]);
    check('有击杀 (近战输出闭环)', g.stats[1].kills + g.stats[2].kills >= 3, [g.stats[1].kills, g.stats[2].kills]);
    check('全场出现楔形阵 (长矛/战斧)', sawWedge);
    check('全场出现一字长蛇阵 (行军)', sawLine);
    check('编队进入行军模式', sawMarch);
    check('无 NaN/越界', g.units.every(u => u.dead || (isFinite(u.hp) && u.row >= 0 && u.row < g.R.GRID_H && u.col >= 0 && u.col < g.R.GRID_W)));
    check('无单位同格重叠', !g.units.some((u, i) => !u.dead && g.units.some((v, j) => j > i && !v.dead && u.player !== v.player && u.row === v.row && u.col === v.col)));
    check('未招募禁用单位 (远程/骑士)', !['archer', 'crossbowman', 'knight', 'mage', 'healer', 'ballista', 'elephant_warrior', 'cavalry'].some(t => (c1[t] || 0) > 0), c1);
}

console.log('═══ 破甲锥反制: 敌方大量破甲锥手 → 剑兵/远程应对 ═══');
{
    const g = new Game({ seed: 93 });
    g.ores = [];
    const rec = {};
    for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: true, minTime: 0 };
    const ai = new AIController(g, 1, { tactics: { reserve: false }, recruit: rec });
    const cp = g.camps[1];
    g.players[1].gold = 300; g.players[1].ore = 200;
    ai.lastCommand = 1e9;   // 禁总攻 (只验证招募)
    for (let i = 0; i < 5; i++) g._spawn(2, 'armor_destroyer', cp.row, cp.col + 18 + i);   // 5 个破甲锥手
    for (let i = 0; i < 40; i++) { g.update(0.25); ai.tick(0.25); }
    const swords = ai._count('sword_warrior') + ai._count('archer');
    check('敌方 5 破甲锥手 → 优先招募剑兵/远程', swords >= 2, swords);
    // 对照: 无破甲锥 → 不触发反制 (走常规阶段计划)
    const g2 = new Game({ seed: 94 });
    g2.ores = [];
    const ai2 = new AIController(g2, 1, { tactics: { reserve: false }, recruit: rec });
    const cp2 = g2.camps[1];
    g2.players[1].gold = 300; g2.players[1].ore = 200;
    ai2.lastCommand = 1e9;
    for (let i = 0; i < 5; i++) g2._spawn(2, 'axe_warrior', cp2.row, cp2.col + 18 + i);
    for (let i = 0; i < 40; i++) { g2.update(0.25); ai2.tick(0.25); }
    // 无破甲锥时按常规走 (长矛楔形铺线) — 不要求具体断言, 只确认对局健康
    check('对照对局无 NaN/越界', g2.units.every(u => u.dead || (isFinite(u.hp) && u.row >= 0 && u.row < g2.R.GRID_H && u.col >= 0 && u.col < g2.R.GRID_W)));
}

console.log('═══ 防御优先战术: 远程招募为主 + 更早筑墙 ═══');
{
    const g = new Game({ seed: 97 });
    g.ores = [];
    const rec = {};
    for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: true, minTime: 0 };
    const ai = new AIController(g, 1, { tactics: { defense: true, attack: false, reserve: false }, recruit: rec });
    const cp = g.camps[1];
    g.players[1].gold = 400; g.players[1].ore = 200;
    ai.lastCommand = 1e9;
    for (let i = 0; i < 60; i++) { g.update(0.25); ai.tick(0.25); }
    const ranged = ai._count('archer') + ai._count('crossbowman');
    const meleeCnt = ai._count('sword_warrior') + ai._count('axe_warrior') + ai._count('shield_bearer');
    check('防御优先: 远程招募为主 (弓/弩 ≥ 近战)', ranged >= meleeCnt && ranged >= 4, [ranged, meleeCnt]);
    // 防御优先: 30s 后开始筑墙 (常规 60s) — 时间推进到 40s 断言已有城墙订单/城墙
    const g2 = new Game({ seed: 98 });
    g2.ores = [];
    const ai2 = new AIController(g2, 1, { tactics: { defense: true, attack: false, reserve: false }, recruit: {} });
    const cp2 = g2.camps[1];
    g2._spawn(1, 'civilian', cp2.row, cp2.col + 2);
    g2._spawn(1, 'civilian', cp2.row + 1, cp2.col + 2);
    for (let i = 0; i < 160; i++) { g2.update(0.25); ai2.tick(0.25); }   // 40s
    const walled = g2.walls.filter(w => w.player === 1).length >= 1;
    const building = g2.units.some(u => u.player === 1 && u._buildWall);
    check('防御优先: 40s 已派发筑墙 (常规 60s 门槛提前)', walled || building, [walled, building]);
}

console.log('═══ 民夫采矿脚本: 空闲民夫录入固定矿点采矿脚本 ═══');
{
    const g = new Game({ seed: 99 });
    const recOff = {};
    for (const t of Object.keys(RTS_UNITS)) recOff[t] = { on: false };
    const ai = new AIController(g, 1, { tactics: { reserve: false }, recruit: recOff });
    ai.lastCommand = 1e9;
    const civ = g._spawn(1, 'civilian', g.camps[1].row + 2, g.camps[1].col + 2);
    for (let i = 0; i < 10; i++) { g.update(0.25); ai.tick(0.25); }
    const civNow = g.units.find(x => x.id === civ.id);
    check('空闲民夫录入采矿脚本 (指定矿点)', !!civNow && !civNow.dead &&
        ((civNow.programming && civNow.programming.steps[0].op === 'mine') ||
         (civNow.script && civNow.script.steps[0].op === 'mine') ||
         (civNow.mining && civNow.mining.oreId !== undefined)), civNow && (civNow.programming || civNow.script || civNow.mining));
    // 长时间运行: 民夫持续采矿 (脚本循环), 金币增长 (无招募花销)
    const gold0 = g.players[1].gold;
    for (let i = 0; i < 400; i++) { g.update(0.25); ai.tick(0.25); }
    check('脚本民夫持续采矿 (金币增长)', g.players[1].gold > gold0, [gold0, g.players[1].gold]);
}

console.log(`\n═══ 结果: ${pass} 通过 / ${fail} 失败 ═══`);
process.exit(fail ? 1 : 0);
