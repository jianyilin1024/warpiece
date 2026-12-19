/* 投掷者方阵测试: 4 民夫围 3x2 中空环 → 回营民夫穿中直接入库 (营地 12 格内) + 投掷动画
 * 规则: 投掷者民夫不能采矿/攻击; 民夫价格 2 / 迅捷民夫 5金移速6; 无营地免费收入 (产量翻倍)
 */
'use strict';
const { Game } = require('../engine.js');
const { AIController } = require('../ai.js');
const { RTS_UNITS, RTS_RULES } = require('../units.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name} ${extra ? JSON.stringify(extra) : ''}`); }
}

console.log('═══ 0. 单位数值 (价格/移速/禁用采矿攻击) ═══');
{
    check('民夫价格 2', RTS_UNITS.civilian.price[0] === 2, RTS_UNITS.civilian.price);
    check('迅捷民夫价格 5 / 移速 6 (民夫 2 倍)', RTS_UNITS.swift_civilian.price[0] === 5 && RTS_UNITS.swift_civilian.speed === 6, [RTS_UNITS.swift_civilian.price, RTS_UNITS.swift_civilian.speed]);
    check('投掷者民夫价格 3 / noMine / noAttack', RTS_UNITS.thrower_civilian.price[0] === 3 && RTS_UNITS.thrower_civilian.noMine && RTS_UNITS.thrower_civilian.noAttack, [RTS_UNITS.thrower_civilian.price, RTS_UNITS.thrower_civilian.noMine, RTS_UNITS.thrower_civilian.noAttack]);
    check('无营地免费收入 (CAMP_INCOME 移除)', !('CAMP_INCOME' in RTS_RULES), RTS_RULES);
    check('产量翻倍: 金 +4 / 矿 +6', RTS_RULES.MINE_YIELD.gold === 4 && RTS_RULES.MINE_YIELD.ore === 6, RTS_RULES.MINE_YIELD);
}

console.log('═══ 1. 投掷者不采矿/不攻击 ═══');
{
    const g = new Game({ seed: 8 });
    g.ores = [{ id: 1, row: 10, col: 10, owner: 1, kind: 'gold' }];
    const t = g._spawn(1, 'thrower_civilian', 12, 12);
    const e = g._spawn(2, 'healer', 13, 13);   // 相邻
    for (let i = 0; i < 120; i++) g.update(0.1);
    check('投掷者不采矿', !t.mining, t.mining);
    check('投掷者不攻击 (相邻敌也无攻击)', g.stats[1].attacks === 0, g.stats[1].attacks);
    check('敌方未受伤', e.hp === e.maxHp, e.hp);
}

console.log('═══ 2. 方阵识别 + 营地 12 格内回营民夫穿中直接入库 + 投掷动画 ═══');
{
    const g = new Game({ seed: 8 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 6; r <= 24; r++) for (let c = 6; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];   // P1 大营在西侧 (col≈5), 敌在东 → 矿/方阵放在营东侧
    // 金矿在大营东 10 格, 方阵在矿与大营之间 (离民夫更近 → 回营改道方阵)
    const ore = { id: 99, row: cp.row, col: cp.col + 10, owner: 1, kind: 'gold' };
    g.ores = [ore];
    const ar = cp.row, ac = cp.col + 6;   // 方阵锚点 (中间格), 距大营 6 格 → 营地 12 格内
    g._spawn(1, 'thrower_civilian', ar - 1, ac);
    g._spawn(1, 'thrower_civilian', ar - 1, ac + 1);
    g._spawn(1, 'thrower_civilian', ar + 1, ac);
    g._spawn(1, 'thrower_civilian', ar + 1, ac + 1);
    g._scanThrowerRings();
    check('4 投掷者方阵被识别', g.throwerRings.length === 1, g.throwerRings);
    check('方阵激活 (营地 12 格内)', g.throwerRings[0] && g.throwerRings[0].active === true, g.throwerRings[0] && g.throwerRings[0].active);
    const civ = g._spawn(1, 'civilian', ore.row, ore.col);   // 直接在矿上 → 停顿后回营
    for (let i = 0; i < 900 && g.stats[1].goldEarned === 0; i++) g.update(0.1);
    check('民夫经方阵入库 +4金', g.stats[1].goldEarned === 4, g.stats[1].goldEarned);
    check('民夫到达方阵中间格', (civ.row === ar && (civ.col === ac || civ.col === ac + 1)), [civ.row, civ.col]);
    const thrown = g.fx.filter(f => f.kind === 'throw');
    check('投掷动画已触发 (4 角石块)', thrown.length === 4, thrown.length);
    const logOk = g.events.some(ev => ev.msg.includes('投掷者方阵'));
    check('战报含投掷者方阵入库', logOk);
    // 民夫停在方阵后继续下一趟: 矿上停顿后再次回营入库
    for (let i = 0; i < 900 && g.stats[1].goldEarned < 8; i++) g.update(0.1);
    check('持续经方阵入库 (第二趟 +4)', g.stats[1].goldEarned >= 8, g.stats[1].goldEarned);
}

console.log('═══ 3. 方阵未激活 (营地 12 格外) → 民夫正常回大营 (敌近也无效) ═══');
{
    const g = new Game({ seed: 8 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 6; r <= 24; r++) for (let c = 6; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const cp = g.camps[1];
    const ar = cp.row, ac = cp.col + 26;   // 方阵距大营 26 格, 距最近次级营地 13 格 → 均 >12 → 不激活
    g._spawn(1, 'thrower_civilian', ar - 1, ac);
    g._spawn(1, 'thrower_civilian', ar - 1, ac + 1);
    g._spawn(1, 'thrower_civilian', ar + 1, ac);
    g._spawn(1, 'thrower_civilian', ar + 1, ac + 1);
    g._spawn(2, 'sword_warrior', ar - 2, ac + 2);   // 敌在方阵旁 (12 格内) → 新规则下仍不激活
    g._scanThrowerRings();
    check('方阵未激活 (营地 12 格外, 敌近也无效)', g.throwerRings[0] && g.throwerRings[0].active === false, g.throwerRings[0] && g.throwerRings[0].active);
    const ore = { id: 98, row: cp.row, col: cp.col + 28, owner: 1, kind: 'gold' };
    g.ores = [ore];
    const civ = g._spawn(1, 'civilian', ore.row, ore.col);
    for (let i = 0; i < 900 && g.stats[1].goldEarned === 0; i++) g.update(0.1);
    check('民夫正常送达 +4金', g.stats[1].goldEarned === 4, g.stats[1].goldEarned);
    check('无投掷动画', !g.fx.some(f => f.kind === 'throw'));
}

console.log('═══ 4. AI 召唤迅捷/投掷者民夫 (配置启用) ═══');
{
    const g = new Game({ seed: 77 });
    const ai = new AIController(g, 1);
    g.players[1].gold = 60;   // 无收入测试环境: 手动给足
    let sawSwift = false, sawThrower = false;
    for (let i = 0; i < 3000 && !(sawSwift && sawThrower); i++) {
        g.update(0.25);
        ai.tick(0.25);
        if (!sawSwift && ai._count('swift_civilian') > 0) sawSwift = true;
        if (!sawThrower && ai._count('thrower_civilian') > 0) sawThrower = true;
        g.time = Math.max(g.time, 120);   // 跳过时间门槛 (投掷者 90s / 迅捷 30s)
    }
    check('AI 召唤迅捷民夫', sawSwift);
    check('AI 召唤投掷者民夫', sawThrower);
}

console.log('═══ 5. 只允许少数单位时 AI 仍能部署 (兜底招募) ═══');
{
    const g = new Game({ seed: 77 });
    const rec = {};
    for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: false, minTime: 0 };
    rec.archer.on = true;      // 只允许弓箭手 (硬编码策略分支全部失效的场景)
    const ai = new AIController(g, 1, { tactics: { shield: false, reserve: false }, recruit: rec });   // 关备用金: 金 100 恰好触发备用金建立
    g.players[1].gold = 100; g.players[1].ore = 50;
    ai.tick(0.25); ai.tick(0.25); ai.tick(0.25);
    check('只允许弓手时 AI 仍招募 (兜底)', ai._count('archer') >= 1, ai._count('archer'));
    // 只允许近战 (禁用盾兵) → 弓手推进逻辑: 无盾时按射程出阵而非留守
    const g2 = new Game({ seed: 77 });
    const rec2 = {};
    for (const t of Object.keys(RTS_UNITS)) rec2[t] = { on: false, minTime: 0 };
    rec2.archer.on = true; rec2.axe_warrior.on = true;
    const ai2 = new AIController(g2, 1, { tactics: { shield: false }, recruit: rec2 });
    g2.players[1].gold = 200; g2.players[1].ore = 100;
    for (let i = 0; i < 400; i++) { g2.update(0.25); ai2.tick(0.25); }
    const arcs = ai2._my(u => u.type === 'archer');
    check('无盾可用时远程按射程部署 (不留守大营)', arcs.every(u => !u.order || u.order.targetR !== g2.camps[1].row || u.order.targetC !== g2.camps[1].col) || arcs.length === 0, arcs.length);
}

console.log(`\n═══ 结果: ${pass} 通过 / ${fail} 失败 ═══`);
process.exit(fail ? 1 : 0);
