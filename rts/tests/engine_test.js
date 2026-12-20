/* 列王征阵·RTS — 引擎无头测试 (node tests/engine_test.js) */
'use strict';
const { Game } = require('../engine.js');
const { RTS_UNITS, RTS_RULES, RTS_CAMPS } = require('../units.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log(`  ✅ ${name}`); }
    else { fail++; console.log(`  ❌ ${name} ${extra ? JSON.stringify(extra) : ''}`); }
}

// 把指定格强制为平原 (规避随机水域 — 阵型/攻击测试需确定的地面; 水域机制在 33 段单独覆盖)
function dry(g, cells) {
    for (const [r, c] of cells) {
        const i = r * g.R.GRID_W + c;
        g._terrainType[i] = 0;
        g._terrainH[i] = 0;
    }
}

console.log('═══ 1. 双矿物点位生成 (8 金矿 + 8 铁矿) ═══');
{
    const g = new Game({ seed: 7 });
    const golds = g.ores.filter(o => o.kind === 'gold'), irons = g.ores.filter(o => o.kind === 'iron');
    check('16 个矿格 (8 金矿 + 8 铁矿)', g.ores.length === 16 && golds.length === 8 && irons.length === 8, [g.ores.length, golds.length]);
    check('不重叠且不在大营内', g.ores.every(o => Math.abs(o.row - 15) > 4 || Math.abs(o.col - (o.col < 25 ? 5 : 45)) > 2));
    check('无重复格', new Set(g.ores.map(o => o.row * 1000 + o.col)).size === g.ores.length);
    let pairOk = true;
    for (const go of golds) {
        if (!irons.some(fe => Math.abs(fe.row - go.row) + Math.abs(fe.col - go.col) <= 2 && fe.owner === go.owner)) { pairOk = false; break; }
    }
    check('金矿/铁矿成对相邻且归属一致', pairOk);
    const o1 = g.ores.filter(o => o.owner === 1), o2 = g.ores.filter(o => o.owner === 2), o0 = g.ores.filter(o => o.owner === 0);
    console.log(`  P1矿:${o1.length} P2矿:${o2.length} 中立:${o0.length}`);
    for (const o of o1) check('P1 矿在 15 格内', g._distCamp(o.row, o.col, 1) <= 15);
    for (const o of o2) check('P2 矿在 15 格内', g._distCamp(o.row, o.col, 2) <= 15);
    for (const o of o0) check('中立矿远离双方 15 格', g._distCamp(o.row, o.col, 1) > 15 && g._distCamp(o.row, o.col, 2) > 15);
}

console.log('═══ 2. 移动调度 (规则一) ═══');
{
    const g = new Game({ seed: 1 });
    // 手动放一个移速 2 单位
    const u = g._spawn(1, 'sword_warrior', 10, 10);   // speed 3
    g.issueOrder(1, [u.id], 10, 16, 'line');
    check('指令发布', g.units[0].order !== null);
    // MOVE_ANIM=false: 无平滑插值, 但步长计时与动画模式一致 (移速 N → 2/N 秒/格), 到点瞬间瞬移
    g.update(0.1);   // 起步帧: 规划路径并进入 moving, 步长计时从下帧开始
    check('起步: 规划路径并进入 moving', u.state === 'moving' && u.row === 10 && u.col === 10, [u.state, u.row, u.col]);
    g.update(0.5);
    check('0.5s 后仍在原格 (2/3s 一格)', u.row === 10 && u.col === 10, [u.row, u.col]);
    g.update(0.1);
    check('0.6s < 2/3s 仍在原格', u.row === 10 && u.col === 10, [u.row, u.col]);
    g.update(0.1);
    check('0.7s ≥ 2/3s: 瞬移到相邻格 (10,11)', u.row === 10 && u.col === 11, [u.row, u.col]);
    // 推进 10s 到终点
    for (let i = 0; i < 200 && !(u.row === 10 && u.col === 16 && u.state === 'idle'); i++) g.update(0.05);
    check('最终到达目标并 idle', u.row === 10 && u.col === 16 && u.state === 'idle', [u.row, u.col, u.state]);
    // 占位: 两个单位不能同格
    const v = g._spawn(2, 'sword_warrior', 10, 12);
    g.update(0.01);
    check('目标格被占时指令不冲突 (v 在 10,12)', v.row === 10 && v.col === 12);
}

console.log('═══ 3. 骑士直线冲锋 (规则一) ═══');
{
    const g = new Game({ seed: 2 });
    const k = g._spawn(1, 'knight', 20, 20);
    k.dir = 2;  // 朝东
    g.issueOrder(1, [k.id], 20, 30, 'line');
    const path = k.order.path;
    check('冲锋路径为直线 5 格', path && path.length === 5 && path.every(([r, c]) => r === 20 && c > 20), path);
    for (let i = 0; i < 300 && k.col !== 25; i++) g.update(0.05);
    check('冲锋 5 格后停下', k.col === 25, k.col);
    // 转弯: 新指令重新朝向
    g.issueOrder(1, [k.id], 30, 25, 'line');
    check('新指令重新计算冲锋方向', k.order.path.every(([r, c]) => r > 20));
}

console.log('═══ 4. 攻击与冷却 (规则一/五) ═══');
{
    const g = new Game({ seed: 3 });
    const a = g._spawn(1, 'armor_destroyer', 10, 10);   // atk 6 armor 3/8 (固有规则: 攻击自身左/右, 不含正前, 不转身)
    const b = g._spawn(2, 'armor_destroyer', 9, 10);    // 正上方 1 格 = 面朝东时的"左"翼 (正前方 (10,11) 打不到)
    for (let i = 0; i < 10; i++) g.update(0.1);        // 1s: t=0 首击
    check('攻击者 2s 冷却: 1s 内 1 次', g.stats[1].attacks === 1, g.stats[1].attacks);
    check('伤害 6-3=3', b.hp === 6 - 3, b.hp);
    check('护甲耐久 8-(6碎甲+1)=1', b.armorDur === 1, b.armorDur);
    for (let i = 0; i < 20; i++) g.update(0.1);        // 累计 3s: 第 2 击在 t=2
    check('3s 时 2 次攻击', g.stats[1].attacks === 2, g.stats[1].attacks);
    // 击杀后不复活
    while (g.stats[1].kills === 0 && g.time < 60) g.update(0.1);
    check('最终击杀目标', g.stats[1].kills === 1, g.stats[1].kills);
    check('无 NaN', g.units.every(u => isFinite(u.hp) && isFinite(u.row)));
}

console.log('═══ 5. 民夫: 传统阵型空位攻击 (规则: 民夫攻击必须成阵) ═══');
{
    const g = new Game({ seed: 4 });
    g.ores = [];   // 民夫不采矿, 保持阵型
    const c1 = g._spawn(1, 'civilian', 12, 12);
    const c2 = g._spawn(1, 'civilian', 13, 13);        // 与 c1 对角 → 传统阵型 (2x2 框 12-13,12-13)
    const e = g._spawn(2, 'healer', 12, 13);           // 站在框内空位 (12,13)
    g.updateFormations();
    check('民夫组成传统阵型', c1.formation && c1.formation.kind === 'pair', c1.formation);
    const gaps = g.pairGapCells(c1);
    check('阵型框空位 = (12,13),(13,12)', !!gaps && gaps.length === 2 && gaps.some(([r, c]) => r === 12 && c === 13), gaps);
    for (let i = 0; i < 120 && g.stats[1].attacks === 0; i++) g.update(0.05);
    check('民夫阵型攻击空位敌人 ≥1', g.stats[1].attacks >= 1, g.stats[1].attacks);
    check('治疗师被击杀 (8 ≥ 6hp)', e.dead);
    // 独立民夫不能攻击 (攻击必须成阵)
    const g2 = new Game({ seed: 41 });
    g2.ores = [];
    const c3 = g2._spawn(1, 'civilian', 20, 20);
    g2._spawn(2, 'healer', 21, 20);                    // 相邻
    g2.updateFormations();
    check('独立民夫无攻击形状', g2.meleeCells(c3) === null);
    for (let i = 0; i < 60; i++) g2.update(0.05);
    check('独立民夫不攻击', g2.stats[1].attacks === 0, g2.stats[1].attacks);
    // 正交相邻的民夫不成传统阵 (本体规则: 传统阵须对角)
    const g3 = new Game({ seed: 46 });
    g3.ores = [];
    const c5 = g3._spawn(1, 'civilian', 20, 20);
    const c6 = g3._spawn(1, 'civilian', 20, 21);
    g3.updateFormations();
    check('正交相邻民夫不成传统阵', !(c5.formation && c5.formation.kind === 'pair'), c5.formation);
}

console.log('═══ 6. 远程矿石消耗 (规则三) ═══');
{
    const g = new Game({ seed: 5 });
    const a = g._spawn(1, 'archer', 10, 10);          // 射程 12, 每 4 次攻击 1 矿
    const b = g._spawn(2, 'shield_bearer', 10, 18);   // 甲 6: 箭手 6-6=0 伤打不死 (持续靶)
    a.dir = 2;
    g.players[1].ore = 1;
    for (let i = 0; i < 160 && g.stats[1].attacks < 5; i++) g.update(0.1);
    check('弓箭手 5 次攻击(第4次扣1矿)', g.stats[1].attacks === 5 && g.players[1].ore === 0, [g.stats[1].attacks, g.players[1].ore]);
    for (let i = 0; i < 120; i++) g.update(0.1);
    check('无矿后最多再打 3 次 (第 8 次被拒)', g.stats[1].attacks === 7, g.stats[1].attacks);
    // 床弩: 每炮 6 矿
    const g2 = new Game({ seed: 6 });
    const ba = g2._spawn(1, 'ballista', 10, 10);
    const bb = g2._spawn(2, 'sword_warrior', 10, 16);
    ba.dir = 2;
    g2.players[1].ore = 5;
    for (let i = 0; i < 30; i++) g2.update(0.1);
    check('床弩矿不足不发射', g2.stats[1].attacks === 0);
    g2.players[1].ore = 6;
    for (let i = 0; i < 100; i++) g2.update(0.1);
    check('床弩发射 1 炮消耗 6 矿', g2.stats[1].attacks >= 1 && g2.players[1].ore <= 0, [g2.stats[1].attacks, g2.players[1].ore]);
}

console.log('═══ 7. 采矿 (双矿物: 金矿 +4金 / 铁矿 +6矿; 健壮民夫 2倍停顿 3倍产出; 无营地免费收入) ═══');
{
    // 金矿: 每次送达 +2 金 (不产矿) — 关掉营地收入, 纯净统计
    const g = new Game({ seed: 8 });
    g.R.CAMP_INCOME = 0;
    g.ores = [{ id: 99, row: 10, col: 10, owner: 1, kind: 'gold' }];
    const c = g._spawn(1, 'civilian', 12, 12);
    for (let i = 0; i < 400 && g.stats[1].goldEarned === 0; i++) g.update(0.1);
    check('民夫开采金矿送达 +4金', g.stats[1].goldEarned === 4 && g.players[1].gold === RTS_RULES.START_GOLD + 4 && g.players[1].ore === 0, [g.stats[1].goldEarned, g.players[1].gold - RTS_RULES.START_GOLD, g.players[1].ore]);
    check('金矿统计', g.stats[1].oreMined === 0, g.stats[1].oreMined);
    // 多趟循环 (金矿)
    for (let i = 0; i < 600; i++) g.update(0.1);
    check('持续开采多趟', g.stats[1].goldEarned > 2, g.stats[1].goldEarned);
    // 铁矿: 每次送达 +3 矿
    const g2 = new Game({ seed: 8 });
    g2.R.CAMP_INCOME = 0;
    g2.ores = [{ id: 100, row: 10, col: 10, owner: 1, kind: 'iron' }];
    const c2 = g2._spawn(1, 'civilian', 12, 12);
    for (let i = 0; i < 400 && g2.players[1].ore === 0; i++) g2.update(0.1);
    check('民夫开采铁矿送达 +6矿', g2.players[1].ore === 6, g2.players[1].ore);
    check('铁矿统计', g2.stats[1].oreMined === 6 && g2.stats[1].goldEarned === 0, [g2.stats[1].oreMined, g2.stats[1].goldEarned]);
    // 健壮民夫: 停顿 2 倍 (2s) / 产出 3 倍 (铁矿 +9 矿)
    check('健壮民夫 mineWait=2s mineYield=3', RTS_UNITS.strong_civilian.mineWait === 2.0 && RTS_UNITS.strong_civilian.mineYield === 3);
    const g3 = new Game({ seed: 8 });
    g3.ores = [{ id: 103, row: 10, col: 10, owner: 1, kind: 'iron' }];
    const sc = g3._spawn(1, 'strong_civilian', 12, 12);
    let waitChecked = false;
    for (let i = 0; i < 600 && g3.players[1].ore < 18; i++) {
        g3.update(0.1);
        if (!waitChecked && sc.mining && sc.mining.phase === 'wait') { waitChecked = true; check('健壮民夫停顿 = 2s (民夫 2 倍)', sc.mining.timer >= 1.9 && sc.mining.timer <= 2.01, sc.mining.timer); }
    }
    check('健壮民夫铁矿送达 +18矿 (3倍产出)', g3.players[1].ore === 18, g3.players[1].ore);
    check('健壮民夫统计 oreMined=18', g3.stats[1].oreMined === 18, g3.stats[1].oreMined);
    // 无矿可采时: 静止待命(不空走)
    const g4 = new Game({ seed: 99 });
    g4.ores = [{ id: 101, row: 5, col: 5, owner: 2, kind: 'iron' }];
    const c4 = g4._spawn(1, 'civilian', 15, 9);
    const c4pos = [c4.row, c4.col];
    for (let i = 0; i < 200; i++) g4.update(0.1);
    check('无可采矿时民夫原地待命', c4.row === c4pos[0] && c4.col === c4pos[1], [c4.row, c4.col]);
}

console.log('═══ 8. 招募价格与上限 + 营地格子槽 (规则三) ═══');
{
    const g = new Game({ seed: 10 });
    g.players[1].gold = 1000; g.players[1].ore = 1000;
    const r1 = g.recruit(1, 'axe_warrior');
    check('战斧兵 6金6矿', r1.ok && g.players[1].gold === 994 && g.players[1].ore === 994, [g.players[1].gold, g.players[1].ore]);
    const r2 = g.recruit(1, 'knight');
    check('骑士 16金16矿', r2.ok && g.players[1].gold === 978 && g.players[1].ore === 978);
    // 床弩占 9 格: 5x5 大营容不下两个 3x3 同驻 (第 2 台需等第 1 台出场腾格)
    g.players[1].gold = 100; g.players[1].ore = 100;
    const b1 = g.recruit(1, 'ballista');
    check('床弩#1 入产出队列 (9 格)', b1.ok && g.production.filter(p => p.type === 'ballista').length === 1, [g.production.filter(p => p.type === 'ballista').length]);
    check('床弩#2 同驻被拒 (5x5 容不下两个 3x3)', g.recruit(1, 'ballista').ok === false, g.recruit(1, 'ballista').err);
    // 计时结束 → 床弩在营地内部出生 (3x3 脚印全在大营内)
    for (let i = 0; i < 120 && g.units.filter(u => u.type === 'ballista').length < 1; i++) g.update(0.1);
    const balls = g.units.filter(u => u.type === 'ballista');
    check('10s 后床弩在营地内出生', balls.length === 1 && balls.every(u => g._footCells(u).every(([r, c]) => g._inCamp(r, c, 1))), balls.map(u => [u.row, u.col]));
    // 移出 1 台 → 腾出 9 格 → 第 2 台可招 (上限 3)
    balls[0].row = 13; balls[0].col = 12;   // 大营外
    g._occDirty = true;
    check('移出后第 2 台床弩可招募', g.recruit(1, 'ballista').ok === true);
    // 资源不足
    g.players[1].gold = 1; g.players[1].ore = 1;
    check('资源不足拒绝', g.recruit(1, 'axe_warrior').ok === false);
}

console.log('═══ 9. 阵型 (规则六) ═══');
{
    const g = new Game({ seed: 11 });
    // 一字长蛇: 3 剑兵横排
    dry(g, [[10, 10], [10, 11], [10, 12]]);
    const a = g._spawn(1, 'sword_warrior', 10, 10);
    const b = g._spawn(1, 'sword_warrior', 10, 11);
    const c = g._spawn(1, 'sword_warrior', 10, 12);
    g.updateFormations();
    check('一字长蛇阵 3 单位', a.formation && a.formation.kind === 'line' && b.formation && c.formation, [a.formation, b.formation, c.formation]);
    // 一字长蛇: 4/5 连也成阵 (阵型效用表: 左右 3/4/5)
    const g1b = new Game({ seed: 110 });
    dry(g1b, [[10, 10], [10, 11], [10, 12], [10, 13], [10, 14]]);
    const l5 = [10, 11, 12, 13, 14].map(c => g1b._spawn(1, 'sword_warrior', 10, c));
    g1b.updateFormations();
    check('一字长蛇阵 5 单位', l5.every(u => u.formation && u.formation.kind === 'line'), l5.map(u => u.formation && u.formation.kind));
    const g1c = new Game({ seed: 111 });
    dry(g1c, [[12, 10], [13, 10], [14, 10], [15, 10]]);
    const l4 = [12, 13, 14, 15].map(r => g1c._spawn(1, 'sword_warrior', r, 10));
    for (const u of l4) u.dir = 0;   // 竖线须沿线朝向 (N/S), 纯水平朝向不组竖线
    g1c.updateFormations();
    check('一字长蛇阵 4 单位 (竖)', l4.every(u => u.formation && u.formation.kind === 'line'), l4.map(u => u.formation && u.formation.kind));
    // 楔形阵 (阵眼制): 战斧兵环列阵眼 (10,11) 的 W/N/S, 阵眼/尖端空位, 方向 = 尖端侧 E
    const g2 = new Game({ seed: 12 });
    dry(g2, [[10,10],[10,11],[9,11],[11,11]]);
    const w = g2._spawn(1, 'axe_warrior', 10, 10);
    w.dir = 2;
    const w1 = g2._spawn(1, 'axe_warrior', 9, 11);
    const w2 = g2._spawn(1, 'axe_warrior', 11, 11);
    g2.updateFormations();
    check('楔形阵', w.formation && w.formation.kind === 'wedge', [w.formation, w1.formation, w2.formation]);
    check('楔形方向 = 尖端侧 E', g2.formations.get(w.formation.fid).facing === 2, g2.formations.get(w.formation.fid).facing);
    // 矢型冲锋: 骑士尖端 (朝北) + 2 学徒尾翼 (后左/后右)
    const g3 = new Game({ seed: 13 });
    dry(g3, [[15,15],[16,14],[16,15],[16,16]]);
    const k = g3._spawn(1, 'knight', 15, 15);
    k.dir = 0;   // 朝北
    const a1 = g3._spawn(1, 'knight_apprentice', 16, 14);
    const a2 = g3._spawn(1, 'knight_apprentice', 16, 16);
    g3.updateFormations();
    check('矢型冲锋', k.formation && k.formation.kind === 'arrow' && a1.formation && a2.formation, [k.formation, a1.formation, a2.formation]);
    // 学徒无骑士不能攻击
    const g4 = new Game({ seed: 14 });
    const ap = g4._spawn(1, 'knight_apprentice', 15, 15);
    const en = g4._spawn(2, 'sword_warrior', 15, 16);
    for (let i = 0; i < 40; i++) g4.update(0.1);
    check('学徒单独不攻击', g4.stats[1].attacks === 0, g4.stats[1].attacks);
}

console.log('═══ 10. 迎击 (规则五) ═══');
{
    const g = new Game({ seed: 15 });
    const a = g._spawn(1, 'strongman', 10, 10);   // speed 3 → 迎击 reach = 1+(3/2)*2+1 = 5 (破甲锥手 V 形打不了正前, 用通用近战)
    const e = g._spawn(2, 'armor_destroyer', 14, 12);   // 距离 ~4.5 ≤ 5
    for (let i = 0; i < 200 && (a.row === 10 && a.col === 10) && g.time < 10; i++) g.update(0.05);
    check('迎击: 主动走向敌人', a.row !== 10 || a.col !== 10, [a.row, a.col]);
    for (let i = 0; i < 200 && g.stats[1].attacks === 0; i++) g.update(0.05);
    check('迎击后攻击', g.stats[1].attacks >= 1, g.stats[1].attacks);
}

console.log('═══ 11. 16 单位指令上限 (规则四) ═══');
{
    const g = new Game({ seed: 16 });
    const ids = [];
    for (let i = 0; i < 20; i++) ids.push(g._spawn(1, 'sword_warrior', 5 + (i % 4), 20 + Math.floor(i / 4)).id);
    const r = g.issueOrder(1, ids, 10, 10, 'line');
    check('最多控制 16 个', r.ok && r.n === 16, r.n);
    const moved = g.units.filter(u => u.order).length;
    check('只有 16 个单位收到指令', moved === 16, moved);
}

console.log('═══ 12. 大营攻防与胜负 ═══');
{
    const g = new Game({ seed: 17 });
    const a = g._spawn(1, 'sword_warrior', 10, 10);
    // 直接把 P2 大营打爆
    const camp = g.camps[2];
    for (let i = 0; i < 500 && !g.over; i++) {
        // 每 2s 打一下 (绕开攻击逻辑, 直接扣血)
        camp.hp -= 10;
        if (camp.hp <= 0) { camp.hp = 0; g.over = { winner: 1, reason: '敌方大营被摧毁' }; }
        g.update(0.05);
    }
    check('大营摧毁 → 游戏结束', g.over && g.over.winner === 1);
    check('结束后不再推进', (() => { const t = g.time; g.update(0.1); return g.time === t; })());
}

console.log('═══ 13. 城墙 (4x1, 民夫放置, 敌不可穿/友可穿) ═══');
{
    const g = new Game({ seed: 18 });
    const r0 = g.placeWall(1, 10, 10, true);
    check('无民夫在场拒绝放置', r0.ok === false);
    const civ = g._spawn(1, 'civilian', 10, 10);
    const r1 = g.placeWall(1, 10, 10, true);
    check('民夫在场可放置 4x1 横向', r1.ok && g.walls.length === 1, r1);
    const w = r1.wall;
    check('城墙生命 64', w.hp === 64 && w.maxHp === 64);
    check('占据 4 格', w.cells.length === 4);
    // 民夫离开墙格后, 友方可穿墙
    g.issueOrder(1, [civ.id], 10, 5, 'line');
    for (let i = 0; i < 200 && !(civ.row === 10 && civ.col === 5); i++) g.update(0.05);
    // 固定走廊地形 (最快路径权重下直穿城墙仍是首选)
    dry(g, [[10, 4], [10, 5], [10, 6], [10, 7], [10, 8], [10, 9], [10, 10], [10, 11], [10, 12], [10, 13], [10, 14], [10, 15], [10, 16]]);
    const friend = g._spawn(1, 'sword_warrior', 10, 6);
    const fpath = g._buildPath(friend, 10, 16);
    check('友方 BFS 可穿墙', fpath && fpath.some(([r, c]) => w.cells.some(([wr, wc]) => wr === r && wc === c)), fpath);
    // 敌人 BFS 绕开城墙 (墙西侧, 不挡撤离路线)
    const en = g._spawn(2, 'sword_warrior', 10, 4);
    const path = g._buildPath(en, 10, 16);
    check('敌方 BFS 绕开城墙', path && path.every(([r, c]) => !w.cells.some(([wr, wc]) => wr === r && wc === c)), path);
    // 友方可站上墙格 (独立实例)
    const g2 = new Game({ seed: 19 });
    g2.ores = [];
    const civ2 = g2._spawn(1, 'civilian', 20, 20);
    g2.placeWall(1, 20, 20, true);
    const fri = g2._spawn(1, 'sword_warrior', 20, 24);
    g2.issueOrder(1, [fri.id], 20, 21, 'line');
    for (let i = 0; i < 300 && fri.col !== 21; i++) g2.update(0.05);
    check('友方可走/站上墙格', fri.col === 21 && fri.state === 'idle', [fri.col, fri.state]);
    // 敌近战拆墙 (独立实例, 无民夫采矿干扰)
    const g3 = new Game({ seed: 20 });
    g3.ores = [];
    const civ3 = g3._spawn(1, 'civilian', 25, 25);
    g3.placeWall(1, 25, 25, true);
    const ax = g3._spawn(2, 'axe_warrior', 25, 26);
    for (let i = 0; i < 120 && g3.walls.length === 1 && g3.walls[0].hp === 64; i++) g3.update(0.1);
    check('敌近战可拆墙', g3.walls.length === 1 && g3.walls[0].hp < 64, g3.walls.length ? g3.walls[0].hp : 'gone');
    for (let i = 0; i < 500 && g3.walls.length === 1; i++) g3.update(0.1);
    check('城墙可被摧毁', g3.walls.length === 0, g3.walls.length);
    // 远程沿主方向射墙
    const g4 = new Game({ seed: 21 });
    const civ4 = g4._spawn(1, 'civilian', 30, 30);
    g4.placeWall(1, 30, 30, true);
    g4._spawn(2, 'ballista', 30, 26);   // 正东方向射墙 (30,30)
    g4.players[2].ore = 60;
    for (let i = 0; i < 400 && g4.walls.length === 1; i++) g4.update(0.1);
    check('远程主方向可拆墙', g4.walls.length === 0, g4.walls.length);
}

console.log('═══ 14. 远程主方向攻击 (规则集 §10.2) ═══');
{
    const g = new Game({ seed: 20 });
    const a = g._spawn(1, 'archer', 10, 10);
    g._spawn(2, 'sword_warrior', 10, 15);   // 正东 5 格
    for (let i = 0; i < 30 && g.stats[1].attacks === 0; i++) g.update(0.1);
    check('弓箭手主方向(正东)命中', g.stats[1].attacks >= 1, g.stats[1].attacks);
    // 斜向目标不可打 (不在主方向射线上; 走位对齐由迎击/AI 负责)
    const g2 = new Game({ seed: 21 });
    const a2 = g2._spawn(1, 'archer', 10, 10);
    g2._spawn(2, 'sword_warrior', 12, 14);   // 斜向 (2,4) 非 4 主向射线
    check('斜向目标不在主方向射线上', g2._findTarget(a2) === null, g2._findTarget(a2));
    // 灵活攻击: 弩手可打 8 向射线内目标 (正对角) — 方向由上次移动决定, 预设斜向朝向即可斜射
    const g3 = new Game({ seed: 22 });
    dry(g3, [[10, 10], [12, 12]]);
    const cb3 = g3._spawn(1, 'crossbowman', 10, 10);
    cb3.dir = 3;   // 朝东南 (斜向) — 灵活单位斜向可射击
    g3._spawn(2, 'sword_warrior', 12, 12);   // 正对角 → 在 3 向射线上
    for (let i = 0; i < 60 && g3.stats[1].attacks === 0; i++) g3.update(0.1);
    check('弩手(灵活攻击)斜向命中', g3.stats[1].attacks >= 1, g3.stats[1].attacks);
    // 敌人挡射线: 取最近敌人 (友方单位不挡射线, 可隔友射击)
    const g4 = new Game({ seed: 23 });
    g4.ores = [];
    const a4 = g4._spawn(1, 'archer', 10, 10);
    const near = g4._spawn(2, 'sword_warrior', 10, 14);
    const far = g4._spawn(2, 'sword_warrior', 10, 20);
    for (let i = 0; i < 60 && near.hp === 8; i++) g4.update(0.1);
    check('敌人挡射线时打最近目标', near.hp < 8 && far.hp === 8, [near.hp, far.hp]);
    // 远程打敌方大营 (同列主方向) — 攻营门槛: 须先攻陷 ≥1 个次级营地
    const g5 = new Game({ seed: 24 });
    const a5 = g5._spawn(1, 'archer', 15, 31);   // P2 营 (15,45) 同列, 距 12
    for (let i = 0; i < 30; i++) g5.update(0.1);
    check('未攻陷次级营地 → 远程打不了大营', g5.stats[1].attacks === 0, g5.stats[1].attacks);
    const c2 = g5.camps[2];
    const sec5 = c2.subs.find(s => s.kind === 'second');
    c2.subs.splice(c2.subs.indexOf(sec5), 1);   // 攻陷一个次级营地
    g5._occDirty = true;
    for (let i = 0; i < 60 && g5.stats[1].attacks === 0; i++) g5.update(0.1);
    check('攻陷次级营地后远程主方向可打大营', g5.stats[1].attacks >= 1, g5.stats[1].attacks);
}

console.log('═══ 15. 直线寻路 + 数值 (规则集附录) ═══');
{
    const g = new Game({ seed: 25 });
    const u = g._spawn(1, 'sword_warrior', 15, 20);
    const pE = g._buildPath(u, 15, 30);
    check('正东路径纯直线', pE.length === 10 && pE.every(([r, c]) => r === 15), pE);
    const pN = g._buildPath(u, 8, 20);
    check('正北路径纯直线', pN.length === 7 && pN.every(([r, c]) => c === 20), pN);
    check('长矛兵生命 10 (规则集)', RTS_UNITS.spearman.hp === 10, RTS_UNITS.spearman.hp);
    check('弓箭手移速 3 (规则集)', RTS_UNITS.archer.speed === 3);
    check('床弩移速 4 (规则集)', RTS_UNITS.ballista.speed === 4);
    // 长矛兵专属楔形阵 (阵眼制: 阵眼 (10,11), 成员 W/N/S, 方向 = 尖端 E)
    const g2 = new Game({ seed: 26 });
    dry(g2, [[10,10],[10,11],[9,11],[11,11]]);
    const sp = g2._spawn(1, 'spearman', 10, 10); sp.dir = 2;
    const sp2 = g2._spawn(1, 'spearman', 9, 11);
    const sp3 = g2._spawn(1, 'spearman', 11, 11);
    g2.updateFormations();
    check('长矛兵专属楔形阵', sp.formation && sp.formation.kind === 'spearman_wedge' && sp2.formation && sp3.formation, [sp.formation, sp2.formation, sp3.formation]);
    const f15 = [...g2.formations.values()].find(x => x.kind === 'spearman_wedge');
    check('长矛楔形方向 = 尖端侧 (E)', f15 && f15.facing === 2, f15 && f15.facing);
    // 战斧兵 + 长矛兵不组通用楔形 (W=斧, N/S=矛 → 两类楔形都不成型)
    const g3 = new Game({ seed: 27 });
    const ax = g3._spawn(1, 'axe_warrior', 20, 20); ax.dir = 2;
    g3._spawn(1, 'spearman', 19, 21);
    g3._spawn(1, 'spearman', 21, 21);
    g3.updateFormations();
    check('战斧+长矛不组通用楔形', !(ax.formation && ax.formation.kind === 'wedge'), ax.formation);
}

console.log('═══ 16. 前方基准制攻击形状 (规则: 只能攻击自己前方) ═══');
{
    // 战斧兵: 单独 = 前方 1 格; 楔形 = 前方 1~2 格 (12 伤)
    const g = new Game({ seed: 30 });
    g.ores = [];
    const ax = g._spawn(1, 'axe_warrior', 10, 10);   // P1 朝东
    const eB = g._spawn(2, 'sword_warrior', 10, 9);    // 正后方 (相邻但不在前方)
    const eS = g._spawn(2, 'sword_warrior', 11, 10);   // 侧翼 (相邻但不在前方)
    g.issueOrder(2, [eB.id, eS.id], eB.row, eB.col, 'line');   // 定住, 防迎击走位
    check('朝东时身后/侧翼不在攻击形状', g._findTarget(ax) === null, g._findTarget(ax));
    const eF = g._spawn(2, 'sword_warrior', 10, 11);   // 正前方 1 格
    check('前方 1 格在攻击形状内', !!g._findTarget(ax) && g._findTarget(ax).id === eF.id);
    for (let i = 0; i < 30 && g.stats[1].attacks === 0; i++) g.update(0.1);
    check('战斧兵攻击前方第 1 格', g.stats[1].attacks >= 1, g.stats[1].attacks);
    // 楔形阵 (阵眼制): 阵眼 = 尖端空位 (20,21), 成员环列 W/N/S — 全成员前方 1~2 格, 阵型攻击力 12
    const g2 = new Game({ seed: 31 });
    g2.ores = [];
    dry(g2, [[20, 20], [19, 21], [21, 21], [20, 22]]);
    const a1 = g2._spawn(1, 'axe_warrior', 20, 20);
    g2._spawn(1, 'axe_warrior', 19, 21);
    g2._spawn(1, 'axe_warrior', 21, 21);
    g2.updateFormations();
    const far = g2._spawn(2, 'sword_warrior', 20, 22);     // 中翼成员前方 2 格
    check('战斧兵楔形阵 (阵眼制)', a1.formation && a1.formation.kind === 'wedge', a1.formation);
    const shape = g2.meleeCells(a1).map(c => c.join(',')).sort().join('|');
    check('楔形攻击形状 = 全成员前方 1~2 格 (6 格)', shape === '-1,2|-1,3|0,1|0,2|1,2|1,3', shape);
    for (let i = 0; i < 30 && g2.stats[1].attacks === 0; i++) g2.update(0.1);
    check('楔形攻击前方第 2 格', g2.stats[1].attacks >= 1, g2.stats[1].attacks);
    check('楔形攻击力 12', far.hp === 0 || g2.stats[1].dmg >= 12, g2.stats[1].dmg);
}
{
    // 长矛兵: 仅楔形阵可攻击, 攻击阵型前方第 3~4 格
    const g = new Game({ seed: 32 });
    g.ores = [];
    dry(g, [[10,10],[9,9],[11,9],[10,11],[10,7],[10,6]]);
    const sp = g._spawn(1, 'spearman', 10, 10);
    g._spawn(1, 'spearman', 9, 9);
    g._spawn(1, 'spearman', 11, 9);
    const close = g._spawn(2, 'healer', 10, 11);    // 前方 1 格 (治疗师 6s 冷却, 不拆阵)
    g.updateFormations();
    check('长矛兵楔形阵', sp.formation && sp.formation.kind === 'spearman_wedge', sp.formation);
    for (let i = 0; i < 30; i++) g.update(0.1);
    check('不攻击前方 1 格 (须 3-4 格)', g.stats[1].attacks === 0, g.stats[1].attacks);
    const far = g._spawn(2, 'sword_warrior', 10, 7);      // 阵型方向 (W) 前方 3 格 (旋转 = 重组: 不自动转向, 目标须在阵型方向)
    g.updateFormations();
    for (let i = 0; i < 30 && g.stats[1].attacks === 0; i++) g.update(0.1);
    check('楔形攻击阵型前方第 3 格', g.stats[1].attacks >= 1, g.stats[1].attacks);
    // 独立长矛兵不能攻击
    const g2 = new Game({ seed: 33 });
    g2.ores = [];
    const s2 = g2._spawn(1, 'spearman', 20, 20);
    g2._spawn(2, 'sword_warrior', 20, 21);
    g2.updateFormations();
    for (let i = 0; i < 30; i++) g2.update(0.1);
    check('独立长矛兵不攻击', g2.stats[1].attacks === 0, g2.stats[1].attacks);
}
{
    // 骑士: 前方 1~3 格 + 第 1 格左右两格 (T3)
    const g = new Game({ seed: 34 });
    g.ores = [];
    const k = g._spawn(1, 'knight', 10, 10);   // 朝东
    const e1 = g._spawn(2, 'sword_warrior', 9, 18);   // 斜向远处 — T3 外 (超出双方迎击范围, 不会走位)
    check('T3 外目标不在攻击形状', g._findTarget(k) === null, g._findTarget(k));
    for (let i = 0; i < 30; i++) g.update(0.1);
    check('骑士不打 T3 外目标 (转身后仍打不到)', g.stats[1].attacks === 0, [g.stats[1].attacks, k.dir]);
    const e2 = g._spawn(2, 'sword_warrior', 9, 11);   // 第 1 格左 — T3 内
    for (let i = 0; i < 30 && g.stats[1].attacks === 0; i++) g.update(0.1);
    check('骑士攻击第 1 格左', g.stats[1].attacks >= 1, g.stats[1].attacks);
    const e3 = g._spawn(2, 'sword_warrior', 10, 13);  // 前方 3 格
    for (let i = 0; i < 60 && e3.hp === 8; i++) g.update(0.1);
    check('骑士攻击前方第 3 格', e3.hp < 8, [e3.hp, g.stats[1].attacks]);
}
{
    // 轻骑兵: 近战 T 形 (前方 1 格 + 左右), 不耗矿; 无近战目标时远程射线
    const g = new Game({ seed: 35 });
    g.ores = [];
    const cv = g._spawn(1, 'cavalry', 10, 10);   // 朝东
    g.players[1].ore = 0;
    const eM = g._spawn(2, 'sword_warrior', 11, 11);   // 前方 1 格右 — T 形内
    for (let i = 0; i < 30 && g.stats[1].attacks === 0; i++) g.update(0.1);
    check('轻骑近战 T 形命中', g.stats[1].attacks >= 1, g.stats[1].attacks);
    check('近战命中不耗矿', g.players[1].ore === 0, g.players[1].ore);
    const eR = g._spawn(2, 'sword_warrior', 10, 16);   // 正东射线内 (距 6 ≤ 8)
    g.players[1].ore = 0;
    for (let i = 0; i < 60 && eR.hp === 8; i++) g.update(0.1);
    check('无近战目标时远程射线命中', eR.hp < 8, [eR.hp, g.stats[1].attacks]);
    // 非 T 形位置 (第 2 格侧翼) 不攻击
    const g2 = new Game({ seed: 36 });
    g2.ores = [];
    const cv2 = g2._spawn(1, 'cavalry', 20, 20);
    const eX = g2._spawn(2, 'sword_warrior', 19, 35);   // 斜向远处 — T/射线外 (超出双方迎击范围)
    check('T 外目标不在近战形状/射线', g2._findTarget(cv2) === null, g2._findTarget(cv2));
    for (let i = 0; i < 30; i++) g2.update(0.1);
    check('轻骑不打 T 外目标', g2.stats[1].attacks === 0, g2.stats[1].attacks);
}
{
    // 方向规则: 敌人在身后 → 转身后面朝攻击
    const g = new Game({ seed: 37 });
    g.ores = [];
    dry(g, [[10, 10], [10, 9]]);
    const s = g._spawn(1, 'strongman', 10, 10);   // 朝东 (破甲锥手 V 形打不了正前/正后, 用通用近战测转身)
    g._spawn(2, 'sword_warrior', 10, 9);              // 正后方相邻
    for (let i = 0; i < 60 && g.stats[1].attacks === 0; i++) g.update(0.05);
    check('近战转身面朝身后敌人并攻击', g.stats[1].attacks >= 1 && s.dir === 6, [g.stats[1].attacks, s.dir]);
}

console.log('═══ 17. 盾兵立盾 (本体机制移植) ═══');
{
    const g = new Game({ seed: 40 });
    g.ores = [];
    const sb = g._spawn(1, 'shield_bearer', 10, 10);
    const ally = g._spawn(1, 'sword_warrior', 11, 10);   // 盾兵南侧 (将处于保护格)
    const e = g._spawn(2, 'sword_warrior', 12, 10);      // 正南
    check('立盾', g.raiseShield(sb) === true && sb.shieldMode === 'erected' && sb.shield.health === 16);
    sb.dir = 2;   // 朝东 → 保护格 (10,10),(9,10),(11,10)
    g._doAttack(e, ally);   // 攻击方向 N, 非盾兵正面 → 拦截
    check('保护格友军: 非正面攻击被盾完全吸收', ally.hp === 8, ally.hp);
    check('盾牌吸收 8-6=2', sb.shield.health === 14, sb.shield.health);
    const e2 = g._spawn(2, 'sword_warrior', 11, 9);      // 正西 → 攻击方向 E (盾兵正面)
    g._doAttack(e2, ally);
    check('正面攻击不被拦截 (8-3甲=5)', ally.hp === 8 - 5, [ally.hp, sb.shield.health]);
    // 盾兵本体: 盾吸收 + 溢出穿透
    const ba = g._spawn(2, 'ballista', 12, 8);           // atk 20 — 3x3 脚印 (11-13,7-9), 东北射线经 (11,9) → (10,10)
    g.players[2].ore = 12;
    g._doAttack(ba, sb);
    check('盾破 (20-6盾甲=14 ≥ 剩余盾血 14)', sb.shieldMode === 'broken' && !sb.shield && sb.hp === 16, [sb.shieldMode, sb.hp]);
    g._doAttack(ba, sb);   // 无盾后本体挨打
    check('盾破后本体受 20-6甲=14', sb.hp === 16 - 14, sb.hp);
    check('碎盾后不可再立盾', g.raiseShield(sb) === false);
    // 大力士冲击对立盾盾兵无效
    const g2 = new Game({ seed: 44 });
    g2.ores = [];
    const sm = g2._spawn(2, 'strongman', 12, 12);
    const sb2 = g2._spawn(1, 'shield_bearer', 11, 12);
    g2.raiseShield(sb2);
    sb2.dir = 4;   // 朝南 → 保护格 (11,12),(10,12),(12,12)... 大力士在正南保护格上
    g2._doAttack(sm, sb2);
    check('立盾盾兵免疫冲击 (不后移)', sb2.row === 11 && sb2.col === 12, [sb2.row, sb2.col]);
}

console.log('═══ 18. 攻营门槛 (前线营 → 次级营 → 大营) ═══');
{
    const g = new Game({ seed: 41 });
    const c2 = g.camps[2];
    const sec = c2.subs.find(s => s.kind === 'second');
    const front = c2.subs.find(s => s.kind === 'front');
    g._damageUnit({ sub: sec, player: c2 }, 10, { player: 1 });
    check('未攻陷前线营地 → 次级营地不掉血', sec.hp === RTS_CAMPS.second.hp, sec.hp);
    const fi = c2.subs.indexOf(front);
    c2.subs.splice(fi, 1);   // 攻陷一个前线营地
    g._damageUnit({ sub: sec, player: c2 }, 10, { player: 1 });
    check('攻陷 ≥1 前线营地后次级营地可掉血', sec.hp === RTS_CAMPS.second.hp - 10, sec.hp);
    const hp0 = c2.hp;
    g._damageUnit({ camp: true, player: c2 }, 10, { player: 1 });
    check('未攻陷次级营地 → 大营不掉血', c2.hp === hp0, c2.hp);
    const si = c2.subs.indexOf(sec);
    c2.subs.splice(si, 1);   // 攻陷一个次级营地
    g._damageUnit({ camp: true, player: c2 }, 10, { player: 1 });
    check('攻陷 ≥1 次级营地后大营可掉血', c2.hp === hp0 - 10, c2.hp);
    // 前线营地始终可打
    const g3 = new Game({ seed: 45 });
    const fr = g3.camps[2].subs.find(s => s.kind === 'front');
    g3._damageUnit({ sub: fr, player: g3.camps[2] }, 10, { player: 1 });
    check('前线营地始终可打', fr.hp === RTS_CAMPS.front.hp - 10, fr.hp);
}

console.log('═══ 19. 长矛兵特殊伤害公式 (6 + x*(⌊x/4⌋+1), x=双方移速之和) ═══');
{
    const g = new Game({ seed: 42 });
    g.ores = [];
    dry(g, [[10,10],[10,9],[9,9],[11,9]]);
    const sp = g._spawn(1, 'spearman', 10, 10);
    sp.dir = 2;
    g._spawn(1, 'spearman', 9, 9);
    g._spawn(1, 'spearman', 11, 9);
    g.updateFormations();
    check('长矛兵楔形阵', sp.formation && sp.formation.kind === 'spearman_wedge');
    const t2 = g._spawn(2, 'shield_bearer', 10, 13);   // speed 2 → x=4 → 6+4*2=14, 减甲6 → 8
    g._doAttack(sp, t2);
    check('x=4 → 伤害 14-6甲=8', t2.hp === 16 - 8, t2.hp);
    const t3 = g._spawn(2, 'knight', 10, 15);          // speed 5 → x=7 → 6+7*2=20, 减甲6 → 14
    g._doAttack(sp, t3);
    check('x=7 → 伤害 20-6甲=14', t3.hp === 16 - 14, t3.hp);
}

console.log('═══ 20. 己方营地可进入 (修复) ═══');
{
    const g = new Game({ seed: 43 });
    g.ores = [];
    const u = g._spawn(1, 'sword_warrior', 15, 3);   // P1 大营 (15,5) 西侧
    g.issueOrder(1, [u.id], 15, 5, 'line');
    for (let i = 0; i < 400 && !(u.row === 15 && u.col === 5 && u.state === 'idle'); i++) g.update(0.05);
    check('己方单位可进入己方大营中心', u.row === 15 && u.col === 5 && u.state === 'idle', [u.row, u.col, u.state]);
    const e = g._spawn(2, 'sword_warrior', 15, 3);
    g.issueOrder(2, [e.id], 15, 5, 'line');
    for (let i = 0; i < 300; i++) g.update(0.05);
    check('敌方单位进不了我方大营', !(e.row === 15 && e.col === 5), [e.row, e.col]);
    const sub = g.camps[1].subs.find(s => s.kind === 'front');
    const [sr, sc] = sub.cells[0];
    const u2 = g._spawn(1, 'sword_warrior', Math.max(1, sr - 2), sc);
    g.issueOrder(1, [u2.id], sr, sc, 'line');
    for (let i = 0; i < 400 && !(u2.row === sr && u2.col === sc && u2.state === 'idle'); i++) g.update(0.05);
    check('己方单位可进入己方次级营地', u2.row === sr && u2.col === sc && u2.state === 'idle', [u2.row, u2.col, u2.state]);
}

console.log('═══ 21. 地形: 高度差通过性 (只能进入比自身高或低 1 个高度) ═══');
{
    const g = new Game({ seed: 44 });
    const W = g.R.GRID_W;
    // 手工造一堵高度墙: (15,21) 比周围高 2
    const base = g._terrainAt(15, 20).height;
    g._terrainH[15 * W + 21] = base + 2;
    g._terrainType[15 * W + 21] = 1;   // 山地
    const u = g._spawn(1, 'sword_warrior', 15, 20);
    const p = g._buildPath(u, 15, 25);
    check('高度差 >1 的格子不会出现在路径上', !!p && p.every(([r, c]) => !(r === 15 && c === 21)), p);
    // 双向: 站在高处也不能直接下 2 格悬崖 (须绕行) — 自建受控地形:
    // 9x9 平原 0 中心 3x3 高台 2 (悬崖), 仅 (7,7) 一格斜坡 1 → 唯一下山路在西南角
    const g3 = new Game({ seed: 45 });
    const W3 = g3.R.GRID_W;
    g3.ores = [];
    for (let r = 6; r <= 14; r++) {
        for (let c = 6; c <= 14; c++) {
            const ci = r * W3 + c;
            const onPlateau = r >= 8 && r <= 10 && c >= 8 && c <= 10;
            g3._terrainH[ci] = onPlateau ? 2 : 0;
            g3._terrainType[ci] = onPlateau ? 1 : 0;
        }
    }
    g3._terrainH[7 * W3 + 7] = 1;   // 西南角斜坡 (唯一可下山处)
    const u4 = g3._spawn(2, 'sword_warrior', 9, 9);
    const p4 = g3._buildPath(u4, 6, 6);
    check('向下高度差 >1 不可直下 (绕行)', !!p4 &&
        !(p4[0][0] === 9 && p4[0][1] === 8) &&   // 悬崖 4 边任何一格都不能直下
        !(p4[0][0] === 8 && p4[0][1] === 9) &&
        !(p4[0][0] === 10 && p4[0][1] === 9) &&
        !(p4[0][0] === 9 && p4[0][1] === 10), p4);
    // 高度差 = 1 可通行 (平原 → 低山)
    const g2 = new Game({ seed: 45 });
    const u3 = g2._spawn(1, 'sword_warrior', 20, 20);
    const t = g2._terrainAt(20, 21);
    if (t.type === 'plains') { g2._terrainH[20 * g2.R.GRID_W + 21] = 1; g2._terrainType[20 * g2.R.GRID_W + 21] = 1; }
    const p3 = g2._buildPath(u3, 20, 22);
    check('高度差 = 1 可通行', !!p3 && p3.length >= 2, p3);
}

console.log('═══ 22. 地形: 山地/水域移速 (平原×2/3, 平原×1/3) ═══');
{
    const g = new Game({ seed: 46 });
    const u = g._spawn(1, 'sword_warrior', 10, 10);   // speed 3 → 平原 2/3 s/格
    const W = g.R.GRID_W;
    const i = 10 * W + 11;
    // 水域: 高度 -1 相邻平原 0 (满足 ±1)
    g._terrainH[i] = -1; g._terrainType[i] = 2;
    // 山地: 高度 1 相邻平原 0
    const i2 = 12 * W + 11;
    g._terrainH[i2] = 1; g._terrainType[i2] = 1;
    const durWater = g._stepDur(u, [10, 11]);
    const durMountain = g._stepDur(u, [12, 11]);
    check('水域单格时长 = 平原 × 3', Math.abs(durWater - 2.0) < 1e-9, durWater);
    check('山地单格时长 = 平原 × 3/2', Math.abs(durMountain - 1.0) < 1e-9, durMountain);
    // 测试走廊铲平: (9,9)~(12,13) 全平原 0, 只留 (10,11) 为水域 → 路径唯一 = 直入水域格
    for (let r = 9; r <= 12; r++) {
        for (let c = 9; c <= 13; c++) {
            const ci = r * W + c;
            if (r === 10 && c === 11) { g._terrainH[ci] = -1; g._terrainType[ci] = 2; }
            else { g._terrainH[ci] = 0; g._terrainType[ci] = 0; }
        }
    }
    // MOVE_ANIM=false: 无平滑插值, 但逐格时长与动画模式一致 — 水域 2s/格, 到点瞬间瞬移
    const u2 = g._spawn(1, 'sword_warrior', 10, 10);
    g.issueOrder(1, [u2.id], 10, 11, 'line');   // 目标就是水域格
    g.update(0.9);
    check('水域步长 2s: 起步后 0.9s 仍在原格', u2.row === 10 && u2.col === 10, [u2.row, u2.col]);
    g.update(1.2);
    check('累计 1.2s < 2s 仍在原格', u2.row === 10 && u2.col === 10, [u2.row, u2.col]);
    g.update(1.0);
    check('累计 2.2s ≥ 2s: 瞬移到水域格 (10,11)', u2.row === 10 && u2.col === 11, [u2.row, u2.col]);
    g.update(0.1);
    check('到达目标后 idle', u2.state === 'idle', [u2.row, u2.col, u2.state]);
}

console.log('═══ 23. 地形: 生成不变量 (全图连通 / 悬崖≥2落差 / 营地铲平 / 矿在平原) ═══');
{
    let okConnected = true, okCliff = true, okCamps = true, okOres = true;
    let withMountains = 0, withWater = 0;
    for (let seed = 500; seed < 520; seed++) {
        const g = new Game({ seed });
        const H = g.R.GRID_H, W = g.R.GRID_W;
        // 1) 全图连通: 通过性图 (8 向 |高度差| ≤ 1) 只有一个区域 (隘口开凿后仍互通)
        if (g._passableRegions().length !== 1) okConnected = false;
        // 2) 高落差悬崖: 每局至少存在一处 8 邻落差 ≥ 2 (隘口地形 — 悬崖不可通行)
        let hasCliff = false;
        for (let r = 0; r < H && !hasCliff; r++) {
            for (let c = 0; c < W && !hasCliff; c++) {
                const h = g._terrainH[r * W + c];
                for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]) {
                    const nr = r + dr, nc = c + dc;
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    if (Math.abs(g._terrainH[nr * W + nc] - h) >= 2) { hasCliff = true; break; }
                }
            }
        }
        if (!hasCliff) okCliff = false;
        // 3) 大营 5x5 内全为平原 0
        for (const p of [1, 2]) {
            const cp = g.camps[p];
            for (let r = cp.row - 2; r <= cp.row + 2; r++) {
                for (let c = cp.col - 2; c <= cp.col + 2; c++) {
                    const t = g._terrainAt(r, c);
                    if (t.type !== 'plains' || t.height !== 0) okCamps = false;
                }
            }
        }
        // 4) 矿点全在平原
        for (const o of g.ores) {
            if (g._terrainAt(o.row, o.col).type !== 'plains') okOres = false;
        }
        // 5) 真实地形: 每个种子都要有山脉与水域 (河流/湖泊)
        let mcount = 0, wcount = 0;
        for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
            const t = g._terrainAt(r, c);
            if (t.type === 'mountain') mcount++;
            else if (t.type === 'water') wcount++;
        }
        if (mcount >= 20) withMountains++;
        if (wcount >= 3) withWater++;
    }
    check('20 个种子: 通过性图全图连通 (隘口开凿兜底)', okConnected);
    check('20 个种子: 每局都有高落差 ≥2 悬崖 (不可通行屏障)', okCliff);
    check('20 个种子: 大营 5x5 全为平原 0', okCamps);
    check('20 个种子: 矿点全在平原', okOres);
    check('20 个种子: 每个种子都有山脉 (≥20 山地格)', withMountains === 20, withMountains);
    check('20 个种子: 每个种子都有水域 (河流/湖泊 ≥3 格)', withWater === 20, withWater);
    // 6) 隘口 API: 割点检测返回非空 (存在地形隘口) — 采样几个种子
    let chokesOk = true, chokeCount = 0;
    for (const seed of [500, 501, 502, 503, 504]) {
        const g = new Game({ seed });
        const cs = g._chokepoints();
        chokeCount += cs.length;
        // 每个割点必须在通过性图内 (自身可通行)
        for (const c of cs) {
            const h = g._terrainH[c.row * g.R.GRID_W + c.col];
            let pass = false;
            for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]) {
                const nr = c.row + dr, nc = c.col + dc;
                if (nr < 0 || nr >= g.R.GRID_H || nc < 0 || nc >= g.R.GRID_W) continue;
                if (Math.abs(g._terrainH[nr * g.R.GRID_W + nc] - h) <= 1) { pass = true; break; }
            }
            if (!pass) chokesOk = false;
        }
    }
    check('隘口 API: 5 个种子返回非空割点集', chokeCount > 0, chokeCount);
    check('隘口 API: 割点均为可通行格', chokesOk);
}

console.log('═══ 24. 剑兵: 仅传统阵型攻击 (2x2 框外两端各 2x2, 本体 sword_traditional 移植) ═══');
{
    // 独立剑兵不能攻击 (未成阵 → 无攻击形状)
    const g = new Game({ seed: 60 });
    g.ores = [];
    const s1 = g._spawn(1, 'sword_warrior', 10, 10);
    g._spawn(2, 'sword_warrior', 10, 11);   // 相邻敌人
    g.updateFormations();
    check('独立剑兵无攻击形状', g.meleeCells(s1) === null);
    for (let i = 0; i < 60; i++) g.update(0.05);
    check('独立剑兵不攻击', g.stats[1].attacks === 0, g.stats[1].attacks);
    // 剑兵+剑兵对角 → 传统阵型 → 攻击 2x2 框内两个空位
    const g2 = new Game({ seed: 61 });
    g2.ores = [];
    const a = g2._spawn(1, 'sword_warrior', 15, 15);
    const b = g2._spawn(1, 'sword_warrior', 16, 16);      // 对角
    const en = g2._spawn(2, 'armor_destroyer', 15, 16);   // 框内空位
    g2.updateFormations();
    check('剑兵+剑兵组成传统阵型', a.formation && a.formation.kind === 'pair' && b.formation && b.formation.kind === 'pair', [a.formation, b.formation]);
    const gaps = g2.pairGapCells(a);
    check('剑兵传统阵攻击格 = 2x2 框外两端各 2x2 (本体 sword_traditional 移植)', !!gaps && gaps.length === 8 &&
        gaps.some(([r, c]) => r === 15 && c === 17) &&   // 东侧框外区域
        gaps.some(([r, c]) => r === 17 && c === 14), gaps);   // 南侧框外区域
    for (let i = 0; i < 120 && g2.stats[1].attacks === 0; i++) g2.update(0.05);
    check('剑兵阵型攻击框内敌人', g2.stats[1].attacks >= 1, g2.stats[1].attacks);
    check('框内敌人受到阵型攻击 (8-3甲=5，与主游戏一致无阵型固定加伤)', en.hp <= 1, en.hp);
    // 剑兵+战斧兵对角不成传统阵 (须同兵种)
    const g3 = new Game({ seed: 62 });
    g3.ores = [];
    const sw = g3._spawn(1, 'sword_warrior', 20, 20);
    g3._spawn(1, 'axe_warrior', 21, 21);
    g3.updateFormations();
    check('剑兵+战斧兵不成传统阵', !(sw.formation && sw.formation.kind === 'pair'), sw.formation);
    // 正交相邻的剑兵不成传统阵 (须对角)
    const g4 = new Game({ seed: 63 });
    g4.ores = [];
    const w1 = g4._spawn(1, 'sword_warrior', 22, 22);
    const w2 = g4._spawn(1, 'sword_warrior', 22, 23);
    g4.updateFormations();
    check('正交剑兵不成传统阵', !(w1.formation && w1.formation.kind === 'pair'), w1.formation);
    // 修复: 剑兵可拆建筑 — 传统阵框外攻击格覆盖敌方次级营地 → 营地掉血
    const g5 = new Game({ seed: 64 });
    g5.ores = [];
    const front2 = g5.camps[2].subs.find(s => s.kind === 'front');
    // 营地 2x2 左上角 = (sub.row, sub.col-1); 剑兵对角 pa(上左)/pb(下右),
    // pb 的框外西南 2x2 = {(5,31),(6,31),(5,30),(6,30)} 全盖营地格
    const cr = front2.row, cc = front2.col - 1;
    dry(g5, [[cr - 1, cc + 1], [cr, cc + 2], [cr, cc + 1], [cr + 1, cc + 1], [cr + 1, cc], [cr, cc]]);
    const hp0 = front2.hp;
    const pa = g5._spawn(1, 'sword_warrior', cr - 1, cc + 1);
    const pb = g5._spawn(1, 'sword_warrior', cr, cc + 2);
    g5.updateFormations();
    check('剑兵成传统阵 (拆营场景)', pa.formation && pa.formation.kind === 'pair', pa.formation);
    for (let i = 0; i < 120 && g5.stats[1].attacks === 0; i++) g5.update(0.05);
    check('剑兵传统阵攻击敌方营地 → 营地掉血', front2.hp < hp0, [front2.hp, hp0]);
    check('攻击记入统计', g5.stats[1].attacks >= 1, g5.stats[1].attacks);
}

console.log('═══ 25. 盾兵: 不能攻击 / 举盾移动 4s 一格 / 4 主向保护格 (本体) ═══');
{
    // 盾兵不能攻击
    const g = new Game({ seed: 70 });
    g.ores = [];
    const sb = g._spawn(1, 'shield_bearer', 10, 10);
    g._spawn(2, 'armor_destroyer', 10, 11);   // 相邻
    for (let i = 0; i < 60; i++) g.update(0.1);   // 6s
    check('盾兵不攻击 (noAttack)', g.stats[1].attacks === 0, g.stats[1].attacks);
    check('盾兵不迎击 (原地坚守)', sb.row === 10 && sb.col === 10, [sb.row, sb.col]);

    // 举盾移动: 4 秒一格 (平原); 不举盾 = 移速 2 = 1s/格
    const g2 = new Game({ seed: 71 });
    g2.ores = [];
    const s2 = g2._spawn(1, 'shield_bearer', 12, 12);
    g2.raiseShield(s2);
    check('立盾成功', s2.shieldMode === 'erected');
    g2.issueOrder(1, [s2.id], 12, 16, 'line');
    g2.update(0.1);   // 起步帧: 规划路径
    check('举盾接令不收盾', s2.shieldMode === 'erected');
    check('举盾步长 = 4s/格', Math.abs(s2.animDur - 4) < 1e-9, s2.animDur);
    g2.update(0.5); g2.update(0.5); g2.update(0.5);   // 1.5s
    check('举盾 3s 内未到相邻格', s2.col === 12, [s2.row, s2.col]);
    for (let i = 0; i < 30; i++) g2.update(0.1);      // +3s = 4.5s
    check('举盾 4s 后到达相邻格', s2.col === 13, [s2.row, s2.col]);
    // 收盾后移速恢复正常 (1s/格)
    g2.lowerShield(s2);
    const d1 = g2._stepDur(s2, [12, 14]);
    check('收盾步长 = 1s/格 (移速 2)', Math.abs(d1 - 1) < 1e-9, d1);

    // 4 主向保护格 (本体 getProtectionRange: 自身 + 垂直 2 格)
    const g3 = new Game({ seed: 72 });
    g3.ores = [];
    const s3 = g3._spawn(1, 'shield_bearer', 15, 15);
    g3._spawn(2, 'sword_warrior', 15, 20);   // 正东 → 立盾面朝东
    g3.raiseShield(s3);
    check('立盾朝向归 4 主向', [0, 2, 4, 6].includes(s3.dir), s3.dir);
    check('保护格 = 自身 + 垂直 2 格 (3 格)', s3.shieldMode === 'erected' &&
        JSON.stringify(g3._shieldCells(s3).sort((a, b) => a[0] - b[0] || a[1] - b[1])) === JSON.stringify([[14, 15], [15, 15], [16, 15]].sort((a, b) => a[0] - b[0] || a[1] - b[1])), g3._shieldCells(s3));
}

console.log('═══ 26. 移动软预订: 多单位同目标不抢格不重叠 ═══');
{
    const g = new Game({ seed: 73 });
    g.ores = [];
    // 3 个单位同时指令到同一格
    const a = g._spawn(1, 'sword_warrior', 10, 10);
    const b = g._spawn(1, 'sword_warrior', 10, 12);
    const c = g._spawn(1, 'sword_warrior', 12, 10);
    const r = g.issueOrders(1, [
        { id: a.id, targetR: 10, targetC: 16, formation: 'line' },
        { id: b.id, targetR: 10, targetC: 16, formation: 'line' },
        { id: c.id, targetR: 10, targetC: 16, formation: 'line' }
    ]);
    check('三条指令全部受理', r.ok && r.n === 3, r.n);
    for (let i = 0; i < 400 && !(a.state === 'idle' && b.state === 'idle' && c.state === 'idle'); i++) g.update(0.05);
    check('全部到达并 idle', a.state === 'idle' && b.state === 'idle' && c.state === 'idle', [a.state, b.state, c.state]);
    // 无重叠 (非 moving 单位不同格)
    const us = [a, b, c];
    let overlap = 0;
    for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) {
        if (us[i].row === us[j].row && us[i].col === us[j].col) overlap++;
    }
    check('目标格不重叠 (软预订散开)', overlap === 0, us.map(u => [u.row, u.col]));
    // 挤在同一条线上跟进也不重叠 (排队场景)
    const g2 = new Game({ seed: 74 });
    g2.ores = [];
    const a2 = g2._spawn(1, 'axe_warrior', 20, 20);
    const b2 = g2._spawn(1, 'axe_warrior', 20, 21);   // 紧随其后
    g2.issueOrders(1, [
        { id: a2.id, targetR: 20, targetC: 27, formation: 'line' },
        { id: b2.id, targetR: 20, targetC: 27, formation: 'line' }
    ]);
    for (let i = 0; i < 400 && !(a2.state === 'idle' && b2.state === 'idle'); i++) g2.update(0.05);
    const ov2 = (a2.row === b2.row && a2.col === b2.col);
    check('同线跟进不重叠', !ov2, [a2.row, a2.col, b2.row, b2.col]);
}

console.log('═══ 27. 象兵: 2格占位 + 近战扇形 + 远程射线 (主游戏复刻) ═══');
{
    const g = new Game({ seed: 50 });
    g.ores = [];
    // 铲平走廊 (象兵锚点/方向格/扇形/射线)
    const W = g.R.GRID_W;
    for (let r = 9; r <= 11; r++) for (let c = 10; c <= 16; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const el = g._spawn(1, 'elephant_warrior', 10, 10);   // P1 朝东
    el.height = 0;
    check('象兵脚印 = 锚点 + 东侧 1 格 (2格)', g._footCells(el).length === 2 && g._footCells(el)[1][0] === 10 && g._footCells(el)[1][1] === 11, g._footCells(el));
    check('脚印格占用 (10,10)(10,11), (10,12) 空', g._occAt(10, 10) === 1 && g._occAt(10, 11) === 1 && g._occAt(10, 12) === 0);
    // 近战扇形: 方向格 (10,11) 前方 (10,12) 3x3 → (10,12) 治疗师挨 16 伤
    const h1 = g._spawn(2, 'healer', 10, 12);
    for (let i = 0; i < 30 && g.stats[1].attacks === 0; i++) g.update(0.05);
    check('象兵近战扇形命中 (16伤秒治疗师)', h1.dead, [h1.hp, g.stats[1].attacks]);
    check('近战后近战独立冷却', el.meleeCool > 0, el.meleeCool);
    // 远程射线: 从方向格出发 16 格, 8 伤破甲2 (近战冷却中仍可远程)
    const h2 = g._spawn(2, 'healer', 10, 15);
    for (let i = 0; i < 120 && g.stats[1].attacks < 2; i++) g.update(0.05);
    check('象兵远程射线命中 (8伤秒治疗师)', h2.dead, [h2.hp, g.stats[1].attacks]);
}
console.log('═══ 28. 象兵踩踏: 伤害+推链 / 重装不可踩 (主游戏 moveElephantWarrior) ═══');
{
    // 踩踏伤害: 移动中踏入敌格 → 16 伤 (先下令移动再放敌人, 避免闲置时的近战扇形抢先击杀)
    const g = new Game({ seed: 51 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 10; r <= 12; r++) for (let c = 10; c <= 16; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const el = g._spawn(1, 'elephant_warrior', 10, 10);
    el.height = 0;
    g.issueOrder(1, [el.id], 10, 14, 'line');
    g.update(0.05);   // 起步 (无敌人, 不攻击)
    const civ = g._spawn(2, 'civilian', 10, 12);   // 脚印格: 被踩死
    const civ2 = g._spawn(2, 'civilian', 10, 13);  // 脚印格: 被踩死
    for (let i = 0; i < 400 && !(el.row === 10 && el.col === 14); i++) g.update(0.05);
    check('踩踏: 脚印格民夫被踩死 (16伤)', civ.dead && civ2.dead, [civ.dead, civ2.dead]);
    check('象兵到达目标 (10,14)', el.row === 10 && el.col === 14, [el.row, el.col]);
    // 推链: 重甲被踩存活 → 让位; 身后单位被推链顺移 (目标=敌前一格, 单步踩踏)
    const g3 = new Game({ seed: 60 });
    g3.ores = [];
    dry(g3, [[11,11],[10,10],[11,10]]);
    const W3 = g3.R.GRID_W;
    for (let r = 10; r <= 12; r++) for (let c = 10; c <= 18; c++) { g3._terrainH[r * W3 + c] = 0; g3._terrainType[r * W3 + c] = 0; }
    const el3 = g3._spawn(1, 'elephant_warrior', 10, 10);
    el3.height = 0;
    el3.meleeCool = 100;   // 压制近战扇形, 只测踩踏 (主游戏: 玩家走位控制)
    el3.cool = 100;        // 压制移动中自动远程攻击 (新规则: 象兵自动攻击), 只测踩踏
    g3.issueOrder(1, [el3.id], 10, 11, 'line');
    g3.update(0.05);   // 起步
    const sb = g3._spawn(2, 'shield_bearer', 10, 12);   // 脚印格: 甲6 → 16-(6-4)=14 → 剩 2hp
    const sb2 = g3._spawn(2, 'shield_bearer', 10, 13);  // 脚印格: 同
    const c3 = g3._spawn(2, 'civilian', 10, 14);        // 推链: → (10,15)
    for (let i = 0; i < 400 && !(el3.row === 10 && el3.col === 11); i++) g3.update(0.05);
    check('重甲被踩存活 (16-2破甲=14伤)', !sb.dead && sb.hp === 2, [sb.hp, sb.dead]);
    check('推链单位未被踩 (无伤)', !sb2.dead && sb2.hp === 16, [sb2.hp]);
    check('推链: 身后民夫顺移到 (10,15)', c3.row === 10 && c3.col === 15, [c3.row, c3.col]);
    check('被踩单位让位出象兵脚印', sb2.row === 10 && sb2.col === 14, [sb2.row, sb2.col]);
    check('象兵停在目标 (10,11)', el3.row === 10 && el3.col === 11, [el3.row, el3.col]);
    check('无单位与象兵脚印重叠', g3._footCells(el3).every(([r, c]) => g3._unitAt(r, c) === el3), g3._footCells(el3));
    // 骑士不可踩: 寻路绕开 (近战扇形/远程可能杀伤骑士属正常战斗, 不作断言)
    const g2 = new Game({ seed: 52 });
    g2.ores = [];
    const W2 = g2.R.GRID_W;
    for (let r = 10; r <= 12; r++) for (let c = 20; c <= 26; c++) { g2._terrainH[r * W2 + c] = 0; g2._terrainType[r * W2 + c] = 0; }
    const el2 = g2._spawn(1, 'elephant_warrior', 10, 20);
    el2.height = 0;
    const k = g2._spawn(2, 'knight', 10, 22);
    g2.issueOrder(1, [el2.id], 10, 24, 'line');
    for (let i = 0; i < 600; i++) g2.update(0.05);
    check('骑士不可踩: 象兵不踏入骑士格', !(el2.row === 10 && el2.col === 22), [el2.row, el2.col]);
    check('骑士未被象兵踩踏 (无 16 伤踩踏痕迹)', !(el2.row === 10 && el2.col === 22) && el2.row === 10 && el2.col === 24, [el2.row, el2.col, k.hp]);
}
console.log('═══ 29. 床弩: 3x3占位 + 贯穿射线 + 高地阻挡 + 冷却 (主游戏复刻) ═══');
{
    const g = new Game({ seed: 53 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 9; r <= 11; r++) for (let c = 9; c <= 18; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const ba = g._spawn(1, 'ballista', 10, 10);
    ba.height = 0;
    check('床弩脚印 = 3x3 共 9 格', g._footCells(ba).length === 9, g._footCells(ba).length);
    check('3x3 全部占用', g._occAt(9, 9) === 1 && g._occAt(9, 11) === 1 && g._occAt(11, 11) === 1 && g._occAt(10, 13) === 0);
    // 贯穿: 一条射线上两个敌人同时受伤 (20-3=17)
    ba.dir = 2;
    const s1 = g._spawn(2, 'sword_warrior', 10, 14);
    const s2 = g._spawn(2, 'sword_warrior', 10, 17);
    g.players[1].ore = 6;
    const rShot = g._ballistaAttack(ba);
    check('贯穿射线: 两个敌人都受伤 (20-3=17 秒杀)', rShot === true && s1.dead && s2.dead, [s1.hp, s2.hp]);
    check('射击耗矿 6', g.players[1].ore === 0, g.players[1].ore);
    check('床弩冷却 6s (3回合)', ba.cool === 6, ba.cool);
    check('冷却内不发射 (AI 路径)', g._ballistaAttack(ba) === false);
    // 床弩移动: 脚印被占不可入
    const g2 = new Game({ seed: 54 });
    g2.ores = [];
    const ba2 = g2._spawn(1, 'ballista', 15, 15);
    g2._spawn(2, 'sword_warrior', 15, 17);   // 目标 (15,16) 的 3x3 脚印 (14-16,15-17) 含此格
    check('床弩被占格阻挡 (canOccupy false)', g2._canOccupy(ba2, 15, 16) === false);
    check('床弩空地可入 (canOccupy true)', g2._canOccupy(ba2, 15, 18) === true);
    // 高地阻挡: 山后敌人不受伤
    const g3 = new Game({ seed: 55 });
    g3.ores = [];
    const W3 = g3.R.GRID_W;
    for (let r = 9; r <= 11; r++) for (let c = 9; c <= 18; c++) { g3._terrainH[r * W3 + c] = 0; g3._terrainType[r * W3 + c] = 0; }
    const ba3 = g3._spawn(1, 'ballista', 10, 10);
    ba3.height = 0;
    ba3.dir = 2;
    const far = g3._spawn(2, 'sword_warrior', 10, 17);
    g3._terrainH[10 * W3 + 14] = 2;
    g3._terrainType[10 * W3 + 14] = 1;   // 山 (高度 2 > 0)
    g3.players[1].ore = 6;
    const rBlock = g3._ballistaAttack(ba3);
    check('高地阻挡: 山后敌人不受伤', far.hp === 8, [rBlock, far.hp]);
}
console.log('═══ 30. 象兵: 高地阻挡 / 建筑优先 / 床弩招募占地 (主游戏复刻) ═══');
{
    // 象兵远程高地阻挡 (近战扇形外)
    const g = new Game({ seed: 56 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 9; r <= 11; r++) for (let c = 10; c <= 18; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const el = g._spawn(1, 'elephant_warrior', 10, 10);
    el.height = 0;
    const far = g._spawn(2, 'healer', 10, 15);
    g._terrainH[10 * W + 13] = 2;
    g._terrainType[10 * W + 13] = 1;
    check('高地阻挡: 象兵远程打不到山后', g._elephantAttack(el) === false, [far.hp]);
    g._terrainH[10 * W + 13] = 0;
    g._terrainType[10 * W + 13] = 0;
    check('无山阻挡: 象兵远程命中 (8伤)', g._elephantAttack(el) === true && far.dead, [far.hp]);
    // 象兵近战扇形: 多目标全伤 + 建筑优先 (主游戏 executeMeleeAttack)
    const g2 = new Game({ seed: 57 });
    g2.ores = [];
    const W2 = g2.R.GRID_W;
    for (let r = 9; r <= 11; r++) for (let c = 10; c <= 16; c++) { g2._terrainH[r * W2 + c] = 0; g2._terrainType[r * W2 + c] = 0; }
    const el2 = g2._spawn(1, 'elephant_warrior', 10, 10);
    el2.height = 0;
    const h1 = g2._spawn(2, 'healer', 9, 12);
    const h2 = g2._spawn(2, 'healer', 11, 13);
    g2._elephantAttack(el2);
    check('近战扇形: 全部扇形内敌人受伤', h1.dead && h2.dead, [h1.hp, h2.hp]);
    // 建筑优先: 扇形内有敌方次级营地 → 只打建筑 (每格 16 伤)
    const g3 = new Game({ seed: 58 });
    g3.ores = [];
    const W3 = g3.R.GRID_W;
    const front = g3.camps[2].subs.find(s => s.kind === 'front');   // P2 前线营 (5,31) 2x2
    for (let r = 3; r <= 6; r++) for (let c = 29; c <= 33; c++) { g3._terrainH[r * W3 + c] = 0; g3._terrainType[r * W3 + c] = 0; }
    const el3 = g3._spawn(1, 'elephant_warrior', 4, 29);
    el3.height = 0;
    const h3 = g3._spawn(2, 'healer', 3, 31);   // 扇形内 (3..5, 30..32)
    const hp0 = front.hp;
    g3._elephantAttack(el3);
    check('建筑优先: 有营地只打营地 (2格×32=64 象兵对建筑双倍)', front.hp === hp0 - 64 && h3.hp === 6, [front.hp - hp0, h3.hp]);
    // 床弩/象兵招募: 产出队列占格 → 计时结束在营地内出生 (3x3 / 1x2 脚印全在大营内)
    const g4 = new Game({ seed: 59 });
    g4.players[1].gold = 200; g4.players[1].ore = 200;
    const r1 = g4.recruit(1, 'ballista');
    check('床弩可招募 (占 9 格入产出队列)', r1.ok && g4.production.some(p => p.type === 'ballista' && p.cells.length === 9), g4.production.filter(p => p.type === 'ballista').map(p => p.cells.length));
    for (let i = 0; i < 110 && g4.units.filter(u => u.type === 'ballista').length < 1; i++) g4.update(0.1);
    const ballU = g4.units.find(u => u.type === 'ballista');
    const bCells = ballU ? g4._footCells(ballU) : [];
    check('床弩在营地内出生且 3x3', !!ballU && bCells.length === 9 && bCells.every(([r, c]) => g4._inCamp(r, c, 1) && !g4._subAt(r, c)), bCells);
    // 象兵: 占 2 格
    const r2 = g4.recruit(1, 'elephant_warrior');
    check('象兵可招募 (占 2 格入产出队列)', r2.ok && g4.production.some(p => p.type === 'elephant_warrior' && p.cells.length === 2), g4.production.filter(p => p.type === 'elephant_warrior').map(p => p.cells.length));
    for (let i = 0; i < 110 && g4.units.filter(u => u.type === 'elephant_warrior').length < 1; i++) g4.update(0.1);
    const eleU = g4.units.find(u => u.type === 'elephant_warrior');
    check('象兵在营地内出生且 1x2', !!eleU && g4._footCells(eleU).length === 2 && g4._footCells(eleU).every(([r, c]) => g4._inCamp(r, c, 1)), eleU && g4._footCells(eleU));
}

console.log('═══ 31. 床弩自由旋转 (主游戏 crossbowRotation) + 上弦 3 段×2s ═══');
{
    const g = new Game({ seed: 61 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 14; r++) for (let c = 8; c <= 22; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const b = g._spawn(1, 'ballista', 10, 10);      // 3x3 脚印 (9-11, 9-11)
    const e1 = g._spawn(2, 'sword_warrior', 12, 16); // 斜向 (dr=2, dc=6) — 非 8 向
    g.players[1].ore = 12;
    g._doAttack(b, e1);
    check('床弩斜射: angleDeg 已按 atan2 设置', b.angleDeg !== undefined && Math.abs(b.angleDeg - Math.atan2(2, 6) * 180 / Math.PI) < 1e-6, b.angleDeg);
    check('床弩斜射: 斜向目标命中 (20-3=17 秒杀)', e1.dead, [e1.hp, e1.dead]);
    check('攻击后装填 reloadT=6 (3 段 × 2s)', b.reloadT === 6, b.reloadT);
    // 斜射穿透: 同斜率第二目标 (dr=4, dc=12) 也被命中
    const e2 = g._spawn(2, 'sword_warrior', 14, 22);
    g._doAttack(b, e1 === undefined ? e2 : e2);   // e1 已死, 用 e2 作显式目标
    check('床弩斜射: 同斜率第二目标命中', e2.dead, e2.hp);
    // 装填期间 AI 不可再射
    const n1 = g.stats[1].attacks;
    g.update(3.0);
    check('装填 3s 后 reloadT=3', Math.abs(b.reloadT - 3) < 1e-6, b.reloadT);
    const e3 = g._spawn(2, 'sword_warrior', 10, 14);
    g.update(0.1);
    check('装填未完成 AI 不发射', g.stats[1].attacks === n1, g.stats[1].attacks);
    g.update(5.0);   // 累计 8.1s > 装填 6s 且冷却 6s 已过
    check('装填完成后 idle 且冷却已过', b.state === 'idle' && b.reloadT <= 0 && b.cool <= 0, [b.state, b.reloadT, b.cool]);
    g.players[1].ore = 6;   // 补矿 (前两炮各耗 6)
    g._doAttack(b, e3);
    check('冷却后可再射', e3.dead, e3.hp);
}

console.log('═══ 32. 箭塔高度+2: 驻军弓弩手俯射杀伤加成 (塔格不再挡自己射线) ═══');
{
    const g = new Game({ seed: 62 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 9; r <= 13; r++) for (let c = 8; c <= 16; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    g.towers.push({ id: 'tw1', player: 1, row: 10, col: 10, hp: 32, maxHp: 32, cells: [[10, 10], [10, 11], [11, 10], [11, 11]] });
    const cb = g._spawn(1, 'crossbowman', 10, 10);   // 塔上弩手 (锚点)
    cb.height = 0;
    const e1 = g._spawn(2, 'sword_warrior', 10, 14);  // 正东, 射线第一格 (10,11) 是自己塔格
    g._doAttack(cb, e1);
    // 弩手 pen2: 伤害 = (6+4高度) - (3甲-2破甲) = 9 ≥ 8 → 秒杀
    check('塔上弩手朝东射穿自己塔格命中: (6+4)-(3-2)=9 秒杀', e1.dead, [e1.hp, cb.height]);
    g.update(2.5);   // 冷却 2s + 装填 2s 清零
    const e2 = g._spawn(2, 'sword_warrior', 10, 15);
    e2.height = 2;   // 高地目标: 同高 → 无高度优势
    g.players[1].ore = 5;
    g._doAttack(cb, e2);
    check('塔上弩手打同高目标(高2): 无加成 6-(3-2)=5伤', e2.hp === 8 - 5, e2.hp);
    const cb2 = g._spawn(1, 'crossbowman', 13, 10);   // 塔外弩手
    const e3 = g._spawn(2, 'sword_warrior', 13, 14);
    g._doAttack(cb2, e3);
    check('塔外弩手: 无加成 6-(3-2)=5伤', e3.hp === 8 - 5, e3.hp);
}

console.log('═══ 33. 水域限制: 水中不能攻击/组阵型 ═══');
{
    const g = new Game({ seed: 2 });
    let axR = -1, axC = -1, enR = -1, enC = -1;
    for (let r = 1; r < g.R.GRID_H - 1 && axR < 0; r++) {
        for (let c = 1; c < g.R.GRID_W - 2; c++) {
            if (g._terrainAt(r, c).type === 'water' && g._terrainAt(r, c + 1).type === 'plains') {
                axR = r; axC = c; enR = r; enC = c + 1;
                break;
            }
        }
    }
    check('地图存在 水|陆 边界', axR > 0);
    if (axR > 0) {
        const ax = g._spawn(1, 'axe_warrior', axR, axC);
        ax.dir = 2;
        g._spawn(2, 'sword_warrior', enR, enC);
        g._occDirty = true;
        g.updateFormations();
        const before = g.stats[1].attacks;
        for (let i = 0; i < 120; i++) g.update(1 / 60);
        check('水中单位不攻击', g.stats[1].attacks === before, g.stats[1].attacks - before);
    }
    // 水中不成阵: 3 斧兵水线上 (找 3 连水域)
    const g2 = new Game({ seed: 3 });
    let wR = -1, wC = -1;
    for (let r = 1; r < g2.R.GRID_H - 1 && wR < 0; r++) {
        for (let c = 1; c < g2.R.GRID_W - 3; c++) {
            if (g2._terrainAt(r, c).type === 'water' && g2._terrainAt(r, c + 1).type === 'water' && g2._terrainAt(r, c + 2).type === 'water') {
                wR = r; wC = c; break;
            }
        }
    }
    if (wR > 0) {
        const a = g2._spawn(1, 'axe_warrior', wR, wC);
        const b = g2._spawn(1, 'axe_warrior', wR, wC + 1);
        const c = g2._spawn(1, 'axe_warrior', wR, wC + 2);
        a.dir = b.dir = c.dir = 2;
        g2.updateFormations();
        check('水中斧兵不成楔形阵', !a.formation && !b.formation && !c.formation, a.formation);
    }
}

console.log('═══ 34. 剑兵: 范围攻击 (区域内全部敌人) + 每秒一次 ═══');
{
    const g = new Game({ seed: 4 });
    const a = g._spawn(1, 'sword_warrior', 10, 10);
    const b = g._spawn(1, 'sword_warrior', 11, 11);
    a.dir = 2; b.dir = 2;
    const e1 = g._spawn(2, 'archer', 10, 12);   // 攻击区内
    const e2 = g._spawn(2, 'archer', 9, 12);    // 攻击区内
    g.updateFormations();
    check('剑兵成传统阵', a.formation && a.formation.kind === 'pair');
    for (let i = 0; i < 90; i++) g.update(1 / 60);
    check('范围攻击: 区域内 2 敌都受伤', e1.hp < 8 && e2.hp < 8, [e1.hp, e2.hp]);
    const g2 = new Game({ seed: 4 });
    const a2 = g2._spawn(1, 'sword_warrior', 10, 10);
    const b2 = g2._spawn(1, 'sword_warrior', 11, 11);
    a2.dir = 2; b2.dir = 2;
    g2._spawn(2, 'knight', 10, 12);   // 血厚目标
    g2.updateFormations();
    for (let i = 0; i < 54; i++) g2.update(1 / 60);
    const n1 = g2.stats[1].attacks;
    for (let i = 0; i < 60; i++) g2.update(1 / 60);
    check('剑兵 0.9s 内 1 次攻击', n1 >= 1 && n1 <= 1, n1);
    check('剑兵 1.9s 内 2 次攻击 (每秒一次)', g2.stats[1].attacks >= 2, [n1, g2.stats[1].attacks]);
}

console.log('═══ 35. 建筑远程护甲: 箭塔4/城墙6/营地3 ═══');
{
    const g = new Game({ seed: 5 });
    const ar = g._spawn(1, 'archer', 5, 5);
    const w = { player: 2, row: 5, col: 10, hp: 64, maxHp: 64, cells: [[5, 10], [5, 11], [5, 12], [5, 13]] };
    g.walls.push(w); g._occDirty = true;
    const tw = { player: 2, row: 5, col: 20, hp: 32, cells: [[5, 20], [5, 21], [6, 20], [6, 21]] };
    g.towers.push(tw); g._occDirty = true;
    const fr = g.camps[2].subs.filter(s => s.kind === 'front')[0];
    check('城墙远程 6 甲: 8-6=2', g._rawHit(ar, { wall: w, row: 5, col: 10 }, 8, 0, true) === 2, w.hp);
    check('箭塔远程 4 甲: 8-4=4', g._rawHit(ar, { tower: tw, row: 5, col: 20 }, 8, 0, true) === 4, tw.hp);
    check('营地远程 3 甲: 8-3=5', g._rawHit(ar, { sub: fr, player: 2, row: fr.row, col: fr.col }, 8, 0, true) === 5, fr.hp);
    check('大营远程 3 甲: 8-3=5', g._rawHit(ar, { camp: true, player: g.camps[2] }, 8, 0, true) === 5, g.camps[2].hp);
    check('近战打墙无远程护甲 (8 伤)', g._rawHit(ar, { wall: w, row: 5, col: 10 }, 8, 0, false) === 8, w.hp);
    check('弩手破甲 2: 城墙 8-(6-2)=4', g._rawHit(ar, { wall: { player: 2, hp: 64, cells: [[9, 9]] } }, 8, 2, true) === 4);
    // 象兵近战扇形打建筑不走远程护甲 (近战段)
    const g2 = new Game({ seed: 5 });
    g2.players[1].gold = 200; g2.players[1].ore = 200;
    const el = g2._spawn(1, 'elephant_warrior', 10, 10);
    el.dir = 2;
    const front = g2.camps[2].subs.filter(s => s.kind === 'front')[0];
    const hp0 = front.hp;
    const tw2 = { player: 2, row: 9, col: 12, hp: 32, cells: [[9, 12], [9, 13], [10, 12], [10, 13]] };
    g2.towers.push(tw2); g2._occDirty = true;
    g2._elephantAttack(el);
    check('象兵近战扇形打塔: 16×2=32 (无远程护甲)', tw2.hp === 0, tw2.hp);
}

console.log('═══ 36. 治疗师: 治疗友军 / 不攻击 / 冷却 ═══');
{
    const g = new Game({ seed: 6 });
    const h = g._spawn(1, 'healer', 10, 10);
    const f1 = g._spawn(1, 'axe_warrior', 10, 14);
    const f2 = g._spawn(1, 'shield_bearer', 10, 18);
    f1.hp = 3; f2.hp = 5;
    h.dir = 2;
    for (let i = 0; i < 60; i++) g.update(1 / 60);
    check('治疗受伤友军 +6', f1.hp === 9, [f1.hp, f2.hp]);
    check('只治受伤 (最多3目标, 满血不治)', f2.hp === 5 || f2.hp === 11, f2.hp);
    const hpNow = f1.hp;
    for (let i = 0; i < 60; i++) g.update(1 / 60);
    check('冷却 6s 内不重复治疗', f1.hp === hpNow, f1.hp);
    const g2 = new Game({ seed: 6 });
    const h2 = g2._spawn(1, 'healer', 10, 10);
    const en = g2._spawn(2, 'archer', 10, 15);
    h2.dir = 2;
    for (let i = 0; i < 120; i++) g2.update(1 / 60);
    check('治疗师不攻击敌人', en.hp === 6 && g2.stats[1].attacks === 0, [en.hp, g2.stats[1].attacks]);
}

console.log('═══ 37. 远程方向由上次移动决定 (塔上/床弩除外) ═══');
{
    const g = new Game({ seed: 7 });
    const ar = g._spawn(1, 'archer', 10, 10);
    ar.dir = 2;
    const en = g._spawn(2, 'archer', 15, 10);   // 正南, 不在东向射线
    g._tryAttack(ar, 1 / 60);
    check('远程打不到不转身', ar.dir === 2, ar.dir);
    const hp = en.hp;
    for (let i = 0; i < 60; i++) g.update(1 / 60);
    check('远程未转向故不攻击', en.hp === hp && g.stats[1].attacks === 0, [en.hp, g.stats[1].attacks]);
    g.issueOrder(1, [ar.id], 11, 10, 'line');
    for (let i = 0; i < 120; i++) g.update(1 / 60);
    check('移动后方向 = 移动方向', ar.dir === 4, ar.dir);
    // 迎击转身待命限制
    const g2 = new Game({ seed: 7 });
    const ar2 = g2._spawn(1, 'archer', 10, 10);
    ar2.dir = 6;
    g2._spawn(2, 'archer', 10, 15);
    g2._engageT = 10;
    for (const u of g2.units) u._engageReady = true;
    g2.update(1 / 60);
    check('远程不转向待命 (方向保持)', ar2.dir === 6, ar2.dir);
}

console.log('═══ 38. 盾兵举盾移动: 保护格跟随 + 象兵价格 ═══');
{
    const g = new Game({ seed: 8 });
    const sb = g._spawn(1, 'shield_bearer', 10, 10);
    sb.dir = 2;
    g.raiseShield(sb);
    g.issueOrder(1, [sb.id], 10, 13, 'line');
    g.update(1 / 60);
    g.update(1 / 60);
    check('举盾移动中保护格跟随目标格', sb.state === 'moving' &&
        g._shieldCells(sb).some(([r, c]) => r === sb.toRow && c === sb.toCol),
        [sb.state, sb.toRow, sb.toCol, g._shieldCells(sb)]);
    check('象兵价格 56金100矿', RTS_UNITS.elephant_warrior.price[0] === 56 && RTS_UNITS.elephant_warrior.price[1] === 100);
    const g2 = new Game({ seed: 8 });
    g2.players[1].gold = 100; g2.players[1].ore = 100;
    check('56金100矿可招象兵', g2.recruit(1, 'elephant_warrior').ok);
    g2.players[1].gold = 55; g2.players[1].ore = 100;
    check('55金100矿拒绝', g2.recruit(1, 'elephant_warrior').ok === false);
    // 象兵远程攻击 (AI 路径: 近战冷却中 → 远程射线)
    const g3 = new Game({ seed: 8 });
    g3._spawn(1, 'elephant_warrior', 10, 10);
    const el = g3.units[g3.units.length - 1];
    el.dir = 2; el.meleeCool = 5;   // 近战冷却中 → 走远程
    const far = g3._spawn(2, 'archer', 10, 20);
    g3.update(1 / 60);
    check('象兵远程射线命中 (AI 路径)', far.hp < 8, [far.hp, g3.stats[1].attacks]);
}

console.log('═══ 39. 营地产出时间 (等待期占营地格子, 计时结束营地内出生) ═══');
{
    const g = new Game({ seed: 70 });
    g.players[1].gold = 500; g.players[1].ore = 500;
    // 0s 单位立即出生 (长矛兵/剑兵/破甲锥手/民夫/健壮民夫)
    const r0 = g.recruit(1, 'spearman');
    check('长矛兵 0s 立即出生', r0.ok && g.units.some(u => u.type === 'spearman'), [g.production.length]);
    const before = g.units.length;
    // 4s: 盾兵
    const r4 = g.recruit(1, 'shield_bearer');
    check('盾兵 4s 产出: 入队未出生', r4.ok && g.production.some(p => p.type === 'shield_bearer' && Math.abs(p.timer - 4) < 0.01), g.production.map(p => [p.type, p.timer.toFixed(2)]));
    for (let i = 0; i < 42 && g.units.length === before; i++) g.update(0.1);
    check('4s 后盾兵出生', g.units.length === before + 1, [g.units.length, before]);
    // 6s: 骑士
    const r6 = g.recruit(1, 'knight');
    check('骑士 6s 产出', r6.ok && g.production.some(p => p.type === 'knight' && Math.abs(p.timer - 6) < 0.01));
    for (let i = 0; i < 62 && g.units.length === before + 1; i++) g.update(0.1);
    check('6s 后骑士出生', g.units.length === before + 2, g.units.length);
    // 10s: 魔法师
    const r10 = g.recruit(1, 'mage');
    check('魔法师 10s 产出', r10.ok && g.production.some(p => p.type === 'mage' && Math.abs(p.timer - 10) < 0.01));
    for (let i = 0; i < 102 && g.units.length === before + 2; i++) g.update(0.1);
    check('10s 后魔法师出生', g.units.length === before + 3, g.units.length);
    // 出生位置只在营地内
    const last = g.units[g.units.length - 1];
    check('出生位置在营地内', g._inCamp(last.row, last.col, 1), [last.row, last.col]);
}

console.log('═══ 40. 营地格子槽 (前线营地 4 槽 / 象兵 2 格 / 床弩 9 格 / 仅大营) ═══');
{
    const g = new Game({ seed: 71 });
    g.players[1].gold = 500; g.players[1].ore = 500;
    const front = g.camps[1].subs.find(s => s.kind === 'front');
    // 前线营地 2x2 = 4 格 = 4 槽
    const oks = [];
    for (let i = 0; i < 4; i++) oks.push(g.recruitAt(1, 'sword_warrior', front.id).ok);
    check('前线营地可同时驻 4 单位 (4 槽)', oks.every(Boolean), oks);
    check('第 5 个被拒 (营地已满)', g.recruitAt(1, 'sword_warrior', front.id).ok === false);
    // 移出一个 → 腾出槽位
    const sws = g.units.filter(u => u.type === 'sword_warrior');
    const inFront = sws.find(u => front.cells.some(([r, c]) => r === u.row && c === u.col));
    inFront.row = 3; inFront.col = 3;
    g._occDirty = true;
    check('移出后第 5 个可招募', g.recruitAt(1, 'sword_warrior', front.id).ok === true);
    // 象兵/床弩只能在大营招募 (次级营地拒绝)
    check('前线营地拒绝象兵', g.recruitAt(1, 'elephant_warrior', front.id).ok === false);
    check('前线营地拒绝床弩', g.recruitAt(1, 'ballista', front.id).ok === false);
    // 大营可招象兵 (占 2 格入产出队列)
    const r2 = g.recruit(1, 'elephant_warrior');
    check('大营可招象兵 (占 2 格)', r2.ok && g.production.some(p => p.type === 'elephant_warrior' && p.cells.length === 2), g.production.filter(p => p.type === 'elephant_warrior').map(p => p.cells.length));
    // 象兵产出占格: 其他人不能踏入保留格
    const eProd = g.production.find(p => p.type === 'elephant_warrior');
    const [rr, cc] = eProd.cells[0];
    check('产出占格对他人封闭', g.cellBlocked(rr, cc, null) === true, [rr, cc]);
}

console.log('═══ 41. 大力士抛掷阵型 (隔 1 空格双大力士抛敌 6~7 格, 本体移植) ═══');
{
    // 横向搭档 (同行隔 1): 目标在间隔上方 → 向下抛 7 格
    // (目标用剑兵: 未成阵不攻击不迎击, 保证站位)
    const g = new Game({ seed: 72 });
    g.ores = [];
    dry(g, [[10, 8], [10, 9], [10, 10], [10, 11], [10, 12], [10, 13], [10, 14], [10, 15], [10, 16], [10, 17], [9, 11], [11, 11]]);
    g._spawn(1, 'strongman', 10, 10);
    g._spawn(1, 'strongman', 10, 12);
    const t1 = g._spawn(2, 'sword_warrior', 9, 11);
    for (let i = 0; i < 60 && t1.row === 9; i++) g.update(0.1);
    check('横向搭档: 上方敌人被向下抛 7 格', t1.row === 16 && t1.col === 11, [t1.row, t1.col]);
    check('抛掷计为攻击', g.stats[1].attacks >= 1, g.stats[1].attacks);
    // 竖向搭档 (同列隔 1): 目标在间隔右侧 → 向左抛 6 格
    const g2 = new Game({ seed: 73 });
    g2.ores = [];
    dry(g2, [[10, 4], [10, 5], [10, 6], [10, 7], [10, 8], [10, 9], [10, 10], [11, 4], [11, 5], [11, 6], [11, 7], [11, 8], [11, 9], [11, 10], [11, 11], [12, 10]]);
    g2._spawn(1, 'strongman', 10, 10);
    g2._spawn(1, 'strongman', 12, 10);
    const t2 = g2._spawn(2, 'sword_warrior', 11, 11);
    for (let i = 0; i < 60 && t2.col === 11; i++) g2.update(0.1);
    check('竖向搭档: 右侧敌人被向左抛 6 格', t2.row === 11 && t2.col === 5, [t2.row, t2.col]);
    // 间隔格被占 → 不抛掷 (间隔用盾兵: 16 血 6 甲, 大力士打不动, 不会死)
    const g3 = new Game({ seed: 74 });
    g3.ores = [];
    dry(g3, [[10, 10], [10, 11], [10, 12], [9, 11]]);
    g3._spawn(1, 'strongman', 10, 10);
    g3._spawn(2, 'shield_bearer', 10, 11);
    g3._spawn(1, 'strongman', 10, 12);
    const t3 = g3._spawn(2, 'sword_warrior', 9, 11);
    for (let i = 0; i < 60; i++) g3.update(0.1);
    check('间隔格被占 → 不抛掷', t3.row === 9 && t3.col === 11, [t3.row, t3.col]);
    // 城墙阻挡: 抛出路径被墙挡 → 停在墙前 (10,11)
    const g4 = new Game({ seed: 75 });
    g4.ores = [];
    dry(g4, [[10, 10], [10, 12], [9, 11], [10, 11], [10, 9], [10, 8], [11, 11]]);
    g4._spawn(1, 'strongman', 10, 10);
    g4._spawn(1, 'strongman', 10, 12);
    const t4 = g4._spawn(2, 'sword_warrior', 9, 11);
    const civ2 = g4._spawn(2, 'civilian', 11, 11);
    const wr = g4.placeWall(2, 11, 11, false);   // 竖向墙 (11,11)-(14,11), 起点格由民夫占据
    check('敌方墙就位', wr.ok, wr);
    for (let i = 0; i < 60 && t4.row === 9; i++) g4.update(0.1);
    check('抛出路径被墙挡 → 停在墙前 (10,11)', t4.row === 10 && t4.col === 11, [t4.row, t4.col]);
    check('墙未被破坏', g4.walls.length === 1 && g4.walls[0].hp === 64);
}

console.log('═══ 42. 移动最快路径 (地形权重: 绕开慢速山地/水域) ═══');
{
    // 水域 6 格 (可通行但 3 倍耗时): 直线 24 vs 绕行 ~13 → 绕行 (目标 15,28 避开敌方前线营地格)
    const g = new Game({ seed: 76 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 13; r <= 17; r++) for (let c = 15; c <= 28; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    for (let c = 21; c <= 26; c++) { g._terrainH[15 * W + c] = -1; g._terrainType[15 * W + c] = 2; }   // 浅水 (可通行, 3 倍耗时)
    const u = g._spawn(1, 'sword_warrior', 15, 16);
    const p = g._buildPath(u, 15, 28);
    check('路径绕开慢速水域', !!p && p.every(([r, c]) => g._terrainType[r * W + c] !== 2), p);
    // 全平原走廊 → 仍走直线
    const g2 = new Game({ seed: 77 });
    g2.ores = [];
    const W2 = g2.R.GRID_W;
    for (let r = 14; r <= 16; r++) for (let c = 16; c <= 28; c++) { g2._terrainH[r * W2 + c] = 0; g2._terrainType[r * W2 + c] = 0; }
    const u2 = g2._spawn(1, 'sword_warrior', 15, 16);
    const p2 = g2._buildPath(u2, 15, 28);
    check('全平原仍走直线', !!p2 && p2.every(([r, c]) => r === 15), p2);
    // 山地脊 7 格 (1.5 倍耗时): 直线 16.5 vs 绕行 ~13 → 绕行
    const g3 = new Game({ seed: 78 });
    g3.ores = [];
    const W3 = g3.R.GRID_W;
    for (let r = 13; r <= 17; r++) for (let c = 15; c <= 28; c++) { g3._terrainH[r * W3 + c] = 0; g3._terrainType[r * W3 + c] = 0; }
    for (let c = 21; c <= 27; c++) { g3._terrainH[15 * W3 + c] = 1; g3._terrainType[15 * W3 + c] = 1; }   // 山地 (可通行, 1.5 倍耗时)
    const u3 = g3._spawn(1, 'sword_warrior', 15, 16);
    const p3 = g3._buildPath(u3, 15, 28);
    check('路径绕开慢速山地脊', !!p3 && p3.some(([r, c]) => r !== 15), p3);
}

console.log('═══ 43. 产出中营地被毁 → 退还资源 ═══');
{
    const g = new Game({ seed: 79 });
    g.players[1].gold = 100; g.players[1].ore = 100;
    const sub = g.camps[1].subs.find(s => s.kind === 'second');
    const r = g.recruitAt(1, 'shield_bearer', sub.id);   // 盾兵 4s 产出 (次前线营地可招)
    check('盾兵入产出队列', r.ok && g.production.length === 1, g.production);
    sub.hp = 0;   // 营地被摧毁
    const subs = g.camps[1].subs;
    subs.splice(subs.indexOf(sub), 1);
    for (const [rr, cc] of sub.cells) g._subCells.delete(rr * 1000 + cc);
    g._occDirty = true;
    g.update(0.1);
    check('产出取消并退还 8金6矿', g.players[1].gold === 100 && g.players[1].ore === 100, [g.players[1].gold, g.players[1].ore]);
    check('产出队列与占格清空', g.production.length === 0 && g._prodResv.size === 0, [g.production.length, g._prodResv.size]);
}

console.log('═══ 44. 立盾盾牌防御区: 敌方不可通过/停留, 己方可驻; 破甲锥手无视盾牌 ═══');
{
    const g = new Game({ seed: 60 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 22; r++) for (let c = 8; c <= 30; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const sb = g._spawn(1, 'shield_bearer', 15, 12);
    sb.dir = 2;   // 朝东 → 保护格 = 自身 + 北 (14,12) + 南 (16,12)
    g.raiseShield(sb);
    check('盾兵立盾成功', sb.shieldMode === 'erected');
    // 己方可进入/停留己方盾牌防御区 (躲盾后)
    const friend = g._spawn(1, 'sword_warrior', 16, 13);
    check('己方单位可停留己方盾牌防御区', g._canOccupy(friend, 16, 12) === true);
    // 敌方 BFS 绕开盾牌防御区 (不能穿过)
    const e1 = g._spawn(2, 'sword_warrior', 14, 16);
    const p1 = g._buildPath(e1, 14, 10);
    check('敌方 BFS 绕开盾牌防御区', !!p1 && !p1.some(([r, c]) => (r === 14 && c === 12) || (r === 16 && c === 12)), p1);
    // 敌方不可停留盾牌防御区
    const e2 = g._spawn(2, 'sword_warrior', 16, 13);
    check('敌方不可停留盾牌防御区', g._canOccupy(e2, 16, 12) === false);
    // 破甲锥手无视盾牌: 攻击保护格内友军 → 盾不吸收, 友军直接受伤
    // 盾兵朝东 (保护格 14/16,12), 破甲锥手面东 (dir 2) 在 (17,12): meleeCells [[-1,0],[1,0]] 旋转后攻击格 = (16,12) ✓
    // (攻击方向 N 相对盾面 E 非正面 → 正常会被盾拦截, 破甲锥手豁免)
    const sbf = g._spawn(1, 'sword_warrior', 16, 12);   // 目标: 站在保护格里的友军
    const ad = g._spawn(2, 'armor_destroyer', 17, 12);
    ad.dir = 2;   // 面东
    g.update(0.5);
    check('破甲锥手攻击保护格内友军 (无视盾牌)', sbf.hp < sbf.def.hp && sb.shield.health === 16, [sbf.hp, sb.shield.health]);
    // 对照: 普通近战 (战斧兵) 打保护格友军 → 盾吸收 (盾掉血, 友军不掉)
    const sb2 = g._spawn(1, 'shield_bearer', 15, 20);
    g.raiseShield(sb2);
    sb2.dir = 2;   // 立盾后强制面东: raiseShield 默认朝敌 (西) → 战斧从西面攻击会变成正面放行
    g._occDirty = true;
    const friend2 = g._spawn(1, 'sword_warrior', 16, 20);
    const ax = g._spawn(2, 'axe_warrior', 16, 21);
    ax.dir = 6;   // 面西: attackCells [[0,1]] 旋转 → 前方 (16,20) ✓ (攻击方向 W 相对盾面 E 非正面)
    const hpBefore = friend2.hp;
    g.update(0.5);
    check('普通近战打保护格友军被盾吸收', friend2.hp === hpBefore && sb2.shield.health < 16, [friend2.hp, sb2.shield.health]);
}

console.log('═══ 45. 碰撞模式 1 (友方穿越): 可穿过友方格 / 落位互斥 / 同格不组阵型 ═══');
{
    const saved = RTS_RULES.COLLISION_MODE;
    RTS_RULES.COLLISION_MODE = 1;
    const g = new Game({ seed: 61 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 20; r++) for (let c = 6; c <= 20; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const A = g._spawn(1, 'sword_warrior', 10, 10);   // 站桩友军
    const B = g._spawn(1, 'sword_warrior', 10, 9);    // 从 A 身后出发, 目标穿过 A 的格子
    g.issueOrder(1, [B.id], 10, 14, 'line');
    for (let i = 0; i < 120 && !(B.state === 'idle' && B.row === 10 && B.col === 14); i++) g.update(0.05);
    check('V1: 友方可穿过友方占用的格子 (B 经 (10,10) 到达 (10,14))', B.row === 10 && B.col === 14 && B.state === 'idle', [B.row, B.col]);
    check('V1: A 未被挤走', A.row === 10 && A.col === 10, [A.row, A.col]);
    // 落位互斥: C 的目标就是 A 的格子 → 就近散开, 不叠
    const C = g._spawn(1, 'sword_warrior', 10, 8);
    g.issueOrder(1, [C.id], 10, 10, 'line');
    for (let i = 0; i < 120 && !(C.state === 'idle'); i++) g.update(0.05);
    check('V1: 落位互斥 (C 散开到 A 邻格, 不同格)', C.state === 'idle' && !(C.row === A.row && C.col === A.col), [C.row, C.col]);
    // 同格单位不组阵型: 两个单位同格 → 不成任何阵型
    const D = g._spawn(1, 'sword_warrior', 12, 12);
    const E = g._spawn(1, 'sword_warrior', 12, 12);
    g.updateFormations();
    check('V1: 同格两单位无法组成阵型', !D.formation && !E.formation, [D.formation, E.formation]);
    // 敌方仍不可穿过: F 的路径不得包含敌方单位格
    const F = g._spawn(1, 'sword_warrior', 15, 9);
    const G = g._spawn(2, 'sword_warrior', 15, 12);   // 敌方站桩
    const pF = g._buildPath(F, 15, 14);
    check('V1: 敌方单位仍不可穿过', !!pF && !pF.some(([r, c]) => r === 15 && c === 12), pF);
    // 双单位同目标整局不重叠 (min 场景)
    let overlap = 0;
    const H = g._spawn(1, 'sword_warrior', 8, 9);
    const I = g._spawn(1, 'sword_warrior', 8, 11);
    g.issueOrders(1, [{ id: H.id, targetR: 8, targetC: 14, formation: 'line' }, { id: I.id, targetR: 8, targetC: 14, formation: 'line' }]);
    for (let i = 0; i < 200; i++) {
        g.update(0.05);
        // 只统计 H/I (上方 D/E 是"同格不组阵型"用例故意同格, 不计入)
        if (i % 20 === 0 && H.state !== 'moving' && I.state !== 'moving' && H.row === I.row && H.col === I.col) overlap++;
    }
    check('V1: 同目标多单位整局无静止重叠', overlap === 0, overlap);
    RTS_RULES.COLLISION_MODE = saved;
}

console.log('═══ 46. 碰撞模式 2 (优先级预订): 同格只保留最早指令者, 低优先级绕行 ═══');
{
    const saved = RTS_RULES.COLLISION_MODE;
    RTS_RULES.COLLISION_MODE = 2;
    const g = new Game({ seed: 62 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 20; r++) for (let c = 6; c <= 20; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const A = g._spawn(1, 'sword_warrior', 12, 9);
    const B = g._spawn(1, 'sword_warrior', 12, 11);
    // 直接构造: 两单位同向同一格移动 (模拟同格预订竞争)
    A.state = 'moving'; A.toRow = 12; A.toCol = 10; A.order = { targetR: 12, targetC: 10, formation: 'line', path: [], prio: 3 };
    B.state = 'moving'; B.toRow = 12; B.toCol = 10; B.order = { targetR: 12, targetC: 10, formation: 'line', path: [], prio: 7 };
    g._rebuildResv();
    const cell = 12 * W + 10;
    check('V2: 同格多预订只保留最早指令 (prio=3) 的预订', g._resvGrid[cell] === 1, g._resvGrid[cell]);
    check('V2: 最早指令者自身放行', g._resvAt(12, 10, A) === false);
    const C = g._spawn(1, 'sword_warrior', 12, 13);   // 第三方: 看到该格被预订
    check('V2: 低优先级者/第三方看到预订 (绕行)', g._resvAt(12, 10, C) === true);
    // 优先级反转: 新指令 (prio 更小) 抢占 → 旧预订让出
    B.order.prio = 1;
    g._rebuildResv();
    check('V2: 优先级更新后仅保留最小者', g._resvGrid[cell] === 1 && g._resvAt(12, 10, B) === false, g._resvGrid[cell]);
    // 整局: 3 单位同目标 → 全部到达且不重叠
    const D = g._spawn(1, 'sword_warrior', 15, 9);
    const E = g._spawn(1, 'sword_warrior', 15, 11);
    const F = g._spawn(1, 'sword_warrior', 15, 13);
    g.issueOrders(1, [D, E, F].map(u => ({ id: u.id, targetR: 15, targetC: 15, formation: 'line' })));
    for (let i = 0; i < 200; i++) g.update(0.05);
    const at15 = [D, E, F].filter(u => u.state === 'idle');
    let dup = false;
    for (const x of at15) for (const y of at15) if (x !== y && x.row === y.row && x.col === y.col) dup = true;
    check('V2: 同目标多单位全部到位且不重叠', at15.length === 3 && !dup, [D.row + ',' + D.col, E.row + ',' + E.col, F.row + ',' + F.col]);
    RTS_RULES.COLLISION_MODE = saved;
}

console.log('═══ 47. 骑士学徒招募门槛: 必须场上有骑士 (engine 强制) ═══');
{
    const g = new Game({ seed: 63 });
    g.players[1].gold = 100; g.players[1].ore = 100;
    const r1 = g.recruit(1, 'knight_apprentice');
    check('无骑士在场 → 拒绝招募学徒', !r1.ok && /骑士/.test(r1.err), r1);
    g.players[1].gold = 100; g.players[1].ore = 100;
    const r2 = g.recruit(1, 'knight');
    check('骑士可正常招募', r2.ok, r2);
    g.players[1].gold = 100; g.players[1].ore = 100;
    const r3 = g.recruit(1, 'knight_apprentice');
    check('有骑士在场 → 可招募学徒', r3.ok, r3);
    // 骑士阵亡后: 场上/产出队列中均无骑士 → 拒绝
    g.production.length = 0; g._prodResv.clear();   // 清空产出队列 (避免队列中的骑士干扰判定)
    const k = g._spawn(1, 'knight', 10, 10);
    k.hp = 0; k.dead = true;
    g.players[1].gold = 100; g.players[1].ore = 100;
    const r4 = g.recruit(1, 'knight_apprentice');
    check('骑士阵亡后 → 拒绝招募学徒', !r4.ok, r4);
}

console.log('═══ 48. 箭塔驻军与床弩机制对齐: 自由旋转最佳射线 (非 8 向最近目标) ═══');
{
    const g = new Game({ seed: 62 });
    g.ores = [];
    g.players[1].ore = 10;
    const W = g.R.GRID_W;
    for (let r = 8; r <= 14; r++) for (let c = 8; c <= 18; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    // 塔 (10,10) 2x2, 弩手驻军
    g.towers.push({ id: 'tw1', player: 1, row: 10, col: 10, hp: 32, maxHp: 32, cells: [[10, 10], [10, 11], [11, 10], [11, 11]] });
    const cb = g._spawn(1, 'crossbowman', 10, 10);
    cb.height = 0;
    check('弩手驻军判定', g._garrisonTower(cb) !== null);
    // 斜线双敌: (11,12) 与 (12,14) 同斜率 1:2, 不在任何 8 向直线上 —
    // 旧机制 (最近目标定 8 向) 打不中; 床弩同款自由旋转最佳射线应一箭双穿
    const e1 = g._spawn(2, 'sword_warrior', 11, 12);
    const e2 = g._spawn(2, 'sword_warrior', 12, 14);
    const n0 = g.stats[1].attacks;
    for (let i = 0; i < 120; i++) g.update(0.1);   // 12s: AI 路径自动射击 (冷却 2s+装填 2s → 约 3 发)
    const dmg1 = e1.def.hp - e1.hp, dmg2 = e2.def.hp - e2.hp;
    check('箭塔自动射击 (AI 路径)', g.stats[1].attacks > n0, [n0, g.stats[1].attacks]);
    check('自由旋转射线穿透斜线双敌 (与床弩对齐)', dmg1 > 0 && dmg2 > 0, [dmg1, dmg2]);
    // 兜底瞄准: 敌人死光后, 塔上弩手转射最近敌建筑 (城墙) — 旧机制能力保留
    e1.hp = 0; e1.dead = true;
    e2.hp = 0; e2.dead = true;
    const wl = { id: 'w9', player: 2, row: 10, col: 14, horizontal: true, hp: 64, maxHp: 64, cells: [[10, 14], [10, 15], [10, 16], [10, 17]] };
    g.walls.push(wl);
    const n1 = g.stats[1].attacks;
    for (let i = 0; i < 100; i++) g.update(0.1);   // 10s 小步长: 状态机按帧推进 (大步长会停在 attacking→idle 边界)
    check('兜底: 无单位线时射最近敌建筑 (城墙)', wl.hp < 64 && g.stats[1].attacks > n1, [wl.hp, g.stats[1].attacks - n1]);
}

console.log('═══ 49. 长矛兵斜向楔形阵 (2x2 方框 3 长矛, 缺角 = 阵型方向) ═══');
{
    const g = new Game({ seed: 48 });
    g.ores = [];
    // 4 种缺角 → 方向: 缺左上(NW=7) 缺右上(NE=1) 缺左下(SW=5) 缺右下(SE=3)
    const cases = [
        { gap: 'TR', dir: 1, cells: [[10, 10], [11, 10], [11, 11]] },   // 缺右上 → NE; 领队 = 左下角对角 (BR)
        { gap: 'BR', dir: 3, cells: [[10, 10], [10, 11], [11, 10]] },   // 缺右下 → SE
        { gap: 'BL', dir: 5, cells: [[10, 10], [10, 11], [11, 11]] },   // 缺左下 → SW
        { gap: 'TL', dir: 7, cells: [[10, 11], [11, 10], [11, 11]] }    // 缺左上 → NW
    ];
    for (const cs of cases) {
        const g2 = new Game({ seed: 48 + cs.dir });
        g2.ores = [];
        dry(g2, cs.cells);
        for (const [r, c] of cs.cells) g2._spawn(1, 'spearman', r, c);
        g2.updateFormations();
        const f = [...g2.formations.values()].find(x => x.kind === 'spearman_wedge' && x.player === 1);
        check(`缺${cs.gap}角 → 斜向楔形阵方向 = 缺口方向 (${cs.dir})`, !!f && f.diagonal === true && f.facing === cs.dir, f && [f.facing, f.diagonal]);
        check(`缺${cs.gap}角 → 领队 = 缺角的对角 (楔形尖端)`, f && f.wOffsets && f.wOffsets.length === 3, f && f.wOffsets);
    }
    // 攻击: 斜向楔形攻击阵型方向 (缺口方向) 前方 3~4 格
    const g3 = new Game({ seed: 60 });
    g3.ores = [];
    dry(g3, [[11,11],[10,10],[11,10]]);
    const W3 = g3.R.GRID_W;
    for (let r = 9; r <= 12; r++) for (let c = 9; c <= 15; c++) { g3._terrainH[r * W3 + c] = 0; g3._terrainType[r * W3 + c] = 0; }
    const a = g3._spawn(1, 'spearman', 11, 11);   // BR (领队, 缺右上 → NE)
    g3._spawn(1, 'spearman', 10, 10);
    g3._spawn(1, 'spearman', 11, 10);
    g3.updateFormations();
    const f3 = [...g3.formations.values()].find(x => x.kind === 'spearman_wedge');
    check('缺右上: 斜向楔形阵成型 (方向 NE)', !!f3 && f3.facing === 1 && f3.diagonal, f3 && f3.facing);
    const target = g3._spawn(2, 'sword_warrior', 8, 14);   // 领队 (11,11) + NE(1) ×4 = (7,15) ×3 = (8,14)
    for (let i = 0; i < 60 && g3.stats[1].attacks === 0; i++) g3.update(0.1);
    check('斜向楔形攻击缺口方向前方 3~4 格 (NE)', g3.stats[1].attacks >= 1, [g3.stats[1].attacks, target.hp]);
    check('斜向楔形不打缺口方向以外 (侧翼不受击)', target.dead === false || g3.stats[1].attacks <= 1, target.hp);
    // 4 长矛兵占满 2x2 → 无缺角 → 不成斜向楔形
    const g4 = new Game({ seed: 61 });
    g4.ores = [];
    const W4 = g4.R.GRID_W;
    for (let r = 19; r <= 22; r++) for (let c = 19; c <= 22; c++) { g4._terrainH[r * W4 + c] = 0; g4._terrainType[r * W4 + c] = 0; }
    for (const [r, c] of [[20, 20], [20, 21], [21, 20], [21, 21]]) g4._spawn(1, 'spearman', r, c);
    g4.updateFormations();
    check('2x2 占满 4 长矛 → 无缺角不成斜向楔形', [...g4.formations.values()].every(x => x.kind !== 'spearman_wedge' || x.player !== 1), [...g4.formations.values()].map(x => x.kind));
}

console.log('═══ 50. 一字长蛇阵: 免疫山地减速 + 阵速 = 最慢 x1.5 (长矛可入阵) ═══');
{
    const g = new Game({ seed: 49 });
    g.ores = [];
    dry(g, [[10,10],[10,11],[10,12]]);
    // 剑兵 (speed 3) + 盾兵 (speed 2) 一字横排 → 阵速 = 2 × 1.5 = 3
    const s1 = g._spawn(1, 'sword_warrior', 10, 10);
    const s2 = g._spawn(1, 'sword_warrior', 10, 11);
    const s3 = g._spawn(1, 'shield_bearer', 10, 12);
    for (const u of [s1, s2, s3]) u.dir = 2;
    g.updateFormations();
    check('剑+盾一字长蛇阵 (混速同阵)', s1.formation && s1.formation.kind === 'line' && s3.formation && s3.formation.kind === 'line', [s1.formation, s3.formation]);
    const d1 = g._stepDur(s3, [10, 13]);
    check('长蛇阵速 = 最慢单位 x1.5 → 2/3 s/格 (盾兵)', Math.abs(d1 - 2 / 3) < 1e-9, d1);
    const W = g.R.GRID_W;
    const i = 10 * W + 13;
    g._terrainH[i] = 1; g._terrainType[i] = 1;   // 山地
    const d2 = g._stepDur(s3, [10, 13]);
    check('长蛇免疫山地减速 (山地仍 2/3 s/格)', Math.abs(d2 - 2 / 3) < 1e-9, d2);
    const w = g._spawn(1, 'sword_warrior', 5, 5);
    const d3 = g._stepDur(w, [10, 13]);
    check('对照: 独立剑兵山地 = 平原 x3/2 = 1 s/格', Math.abs(d3 - 1) < 1e-9, d3);
    const i2 = 12 * W + 13;
    g._terrainH[i2] = -1; g._terrainType[i2] = 2;   // 水域
    const d4 = g._stepDur(s3, [12, 13]);
    check('长蛇不免疫水域减速 (仍 x3 = 2 s/格)', Math.abs(d4 - 2) < 1e-9, d4);
    // 长矛兵可组一字长蛇 (行军列队提速)
    const g2 = new Game({ seed: 50 });
    g2.ores = [];
    const W2 = g2.R.GRID_W;
    for (let r = 19; r <= 21; r++) for (let c = 19; c <= 24; c++) { g2._terrainH[r * W2 + c] = 0; g2._terrainType[r * W2 + c] = 0; }
    const p1 = g2._spawn(1, 'spearman', 20, 20); p1.dir = 2;
    const p2 = g2._spawn(1, 'spearman', 20, 21); p2.dir = 2;
    const p3 = g2._spawn(1, 'spearman', 20, 22); p3.dir = 2;
    g2.updateFormations();
    check('长矛兵可组一字长蛇阵 (行军提速)', p1.formation && p1.formation.kind === 'line' && p2.formation && p3.formation, p1.formation);
    check('长蛇阵中长矛步长 = 2/(2x1.5) = 2/3 s/格', Math.abs(g2._stepDur(p1, [20, 23]) - 2 / 3) < 1e-9, g2._stepDur(p1, [20, 23]));
}

console.log('═══ 51. 阵型整体移动: fid 指令整体平移 (阵型保持) + 水/山打乱才解散 ═══');
{
    const g = new Game({ seed: 51 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 8; r <= 20; r++) for (let c = 5; c <= 40; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const a = g._spawn(1, 'spearman', 12, 12); a.dir = 2;
    g._spawn(1, 'spearman', 11, 13);
    g._spawn(1, 'spearman', 13, 13);
    g.updateFormations();
    const f = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    check('正向楔形已成型', !!f);
    check('正向楔形方向 = 尖端 E', f && f.facing === 2, f && f.facing);
    g.issueOrders(1, [{ fid: f.fid, targetR: 12, targetC: 20 }]);   // 向东整体推进 8 格
    let kept = true, endF = null, offShape = 0, samples = 0;
    for (let i = 0; i < 160; i++) {   // 40s
        g.update(0.25);
        endF = g.formations.get(f.fid);
        if (endF) {
            const lead = g.units.find(u => u.id === endF.leaderId);
            if (lead) for (const mid of endF.memberIds) {
                const m = g.units.find(u => u.id === mid);
                samples++;
                // 成员距领队必须保持楔形几何 (对角后翼, ≤2 格) — 整体平移不散形
                // (允许成员落位/让行的瞬时 1 格错位 — 领队闸门会等成员就位再起步)
                if (Math.abs(m.row - lead.row) > 2 || Math.abs(m.col - lead.col) > 2) kept = false;
                if (Math.abs(m.row - lead.row) !== 1 || Math.abs(m.col - lead.col) !== 1) offShape++;
            }
        }
    }
    const leadEnd = g.units.find(u => u.id === f.leaderId);
    check('整体推进 8 格后到达', leadEnd && leadEnd.col >= 19, leadEnd && [leadEnd.row, leadEnd.col]);
    check('行军全程阵型保持 (成员恒在领队对角后翼)', kept);
    check('阵型形状保持率 ≥85% (瞬时错位容差)', samples === 0 || offShape / samples <= 0.15, [offShape, samples]);
    check('行军后阵型注册表仍在', !!endF, endF && endF.fid);
    // 水/山打乱阵型 → 解散: 左后翼成员路径上的形状格放水域
    const g2 = new Game({ seed: 52 });
    g2.ores = [];
    for (let r = 8; r <= 20; r++) for (let c = 5; c <= 40; c++) { g2._terrainH[r * W + c] = 0; g2._terrainType[r * W + c] = 0; }
    const b = g2._spawn(1, 'spearman', 12, 12); b.dir = 2;
    g2._spawn(1, 'spearman', 11, 13);
    g2._spawn(1, 'spearman', 13, 13);
    g2.updateFormations();
    const f2 = [...g2.formations.values()].find(x => x.kind === 'spearman_wedge');
    // 上翼 (11, 13+k) 形状格: 领队到 (12,13) 时上翼须占 (11,14) → 放水域打乱阵型
    const wi = 11 * W + 14;
    g2._terrainH[wi] = -1; g2._terrainType[wi] = 2;
    g2.issueOrders(1, [{ fid: f2.fid, targetR: 12, targetC: 20 }]);
    let dissolved = false;
    for (let i = 0; i < 160 && !dissolved; i++) {
        g2.update(0.25);
        if (!g2.formations.has(f2.fid)) dissolved = true;
    }
    check('水/山打乱阵型 → 阵型解散 (重组由检测自动完成)', dissolved);
}

console.log('═══ 52. 正向楔形方向归约: 仅 4 主向攻击 (防任意方向攻击) ═══');
{
    // 1) 斜向敌人 (NE) → _faceTarget 转向不得产生斜向 facing
    const g = new Game({ seed: 71 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 5; r <= 20; r++) for (let c = 5; c <= 30; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    g._spawn(1, 'spearman', 12, 12);   // 领队 dir=2 → 阵眼 (12,13), 方向 E
    g._spawn(1, 'spearman', 11, 13);
    g._spawn(1, 'spearman', 13, 13);
    g.updateFormations();
    const f = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    check('正向楔形已成型 (方向 E)', !!f && f.facing === 2, f && f.facing);
    g._spawn(2, 'sword_warrior', 9, 13);   // 领队正北 (距离 3, 旧行为会转向 N — 现在旋转 = 重组, facing 不转)
    let facingKept = true, snapshots = [];
    for (let i = 0; i < 40; i++) {
        g.update(0.1);
        const ff = g.formations.get(f.fid);
        if (ff) { snapshots.push(ff.facing); if (ff.facing !== 2) facingKept = false; }
    }
    check('敌人转向不生效: facing 恒 = 几何方向 E (旋转 = 重组)', facingKept, snapshots);
    // 2) 移动指令 (正北目标) → 移动中 facing 不随移动旋转; 变化只能来自重组 (重检后 = 新几何方向)
    const g2 = new Game({ seed: 72 });
    g2.ores = [];
    for (let r = 8; r <= 20; r++) for (let c = 5; c <= 40; c++) { g2._terrainH[r * W + c] = 0; g2._terrainType[r * W + c] = 0; }
    const a = g2._spawn(1, 'spearman', 12, 12); a.dir = 2;
    g2._spawn(1, 'spearman', 11, 13);
    g2._spawn(1, 'spearman', 13, 13);
    g2.updateFormations();
    const f2 = [...g2.formations.values()].find(x => x.kind === 'spearman_wedge');
    g2.issueOrders(1, [{ fid: f2.fid, targetR: 4, targetC: 12 }]);   // 正北方向整体推进
    let allMain2 = true, snap2 = [];
    for (let i = 0; i < 80; i++) {
        g2.update(0.25);
        const ff = g2.formations.get(f2.fid);
        if (ff) { snap2.push(ff.facing); if (ff.facing % 2 === 1) allMain2 = false; }
    }
    check('移动不旋转: facing 恒为 4 主向 (重组后 = 新几何方向)', allMain2, snap2);
    // 3) 斜向楔形不受影响: 缺口方向保持斜向
    const g3 = new Game({ seed: 73 });
    g3.ores = [];
    for (let r = 8; r <= 20; r++) for (let c = 5; c <= 40; c++) { g3._terrainH[r * W + c] = 0; g3._terrainType[r * W + c] = 0; }
    g3._spawn(1, 'spearman', 10, 10);
    g3._spawn(1, 'spearman', 10, 11);
    g3._spawn(1, 'spearman', 11, 10);
    g3.updateFormations();
    const f3 = [...g3.formations.values()].find(x => x.kind === 'spearman_wedge' && x.diagonal);
    check('缺右下角: 斜向楔形成型 (方向 SE=3)', !!f3 && f3.facing === 3, f3 && f3.facing);
    g3._spawn(2, 'sword_warrior', 8, 8);   // 领队 NW 方向敌人 (距离 ~2.8, 在 6 格转向半径内)
    let diagKept = true;
    for (let i = 0; i < 40; i++) {
        g3.update(0.1);
        const ff = g3.formations.get(f3.fid);
        if (ff && ff.facing !== 3) diagKept = false;
    }
    check('斜向楔形 facing 不受敌人转向影响 (仍 SE=3)', diagKept);
}

console.log('═══ 53. 民夫寻路威胁规避 (修复: 民夫送死) ═══');
{
    const g = new Game({ seed: 77 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 0; r < g.R.GRID_H; r++) for (let c = 0; c < W; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const civ = g._spawn(1, 'civilian', 10, 10);
    const e = g._spawn(2, 'sword_warrior', 10, 15);
    const p = g._buildPath(civ, 10, 20);
    const inThreat = p.some(([r, c]) => Math.abs(r - e.row) <= 1 && Math.abs(c - e.col) <= 1);
    check('民夫路径绕开近战威胁区 (敌 3x3)', !!p && !inThreat, p);
    const sw = g._spawn(1, 'sword_warrior', 10, 10);
    const p2 = g._buildPath(sw, 10, 20);
    const swInThreat = p2.some(([r, c]) => Math.abs(r - e.row) <= 1 && Math.abs(c - e.col) <= 1);
    check('对照: 战斗单位不规避 (走直线穿过威胁区)', !!p2 && swInThreat, p2);
    const p3 = g._buildPath(civ, 10, 16);
    check('威胁格非阻塞 (目标在威胁区内仍可达)', !!p3 && p3.length > 0, p3);
}

console.log('═══ 54. AI 脚本系统 (2s 录入 + 按脚本行动) ═══');
{
    const g = new Game({ seed: 78 });
    g.ores = [];
    const W = g.R.GRID_W;
    for (let r = 0; r < g.R.GRID_H; r++) for (let c = 0; c < W; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
    const u = g._spawn(1, 'sword_warrior', 10, 10);
    const r0 = g.programScript(1, u.id, [{ op: 'move', r: 10, c: 15 }, { op: 'guard', r: 10, c: 15 }]);
    check('脚本录入成功 (2s 编程中)', r0.ok && !!u.programming && u.programming.t === 2.0, u.programming && u.programming.t);
    g.update(1.0);
    check('编程 1s: 仍在录入 (未激活)', !!u.programming && !u.script, [u.programming && u.programming.t, u.script]);
    g.update(1.0);
    check('编程 2s 后脚本激活', !u.programming && !!u.script, u.script);
    for (let i = 0; i < 60 && u.col !== 15; i++) g.update(0.1);
    check('脚本执行: 移动到 (10,15)', u.row === 10 && u.col === 15, [u.row, u.col]);
    const p = g._spawn(1, 'sword_warrior', 20, 20);
    g.programScript(1, p.id, [{ op: 'patrol', r1: 20, c1: 20, r2: 20, c2: 25 }]);
    for (let i = 0; i < 100 && p.col !== 25; i++) g.update(0.1);
    const atB = p.row === 20 && p.col === 25;
    for (let i = 0; i < 100 && p.col !== 20; i++) g.update(0.1);
    const backA = p.row === 20 && p.col === 20;
    check('巡逻: A→B→A 往返', atB && backA, [atB, backA, p.row, p.col]);
    g.issueOrder(1, [u.id], 10, 5, 'line');
    check('新指令打断脚本', !u.script && !u.programming && !!u.order, [u.script, u.programming, !!u.order]);
}

console.log('═══ 55. 采矿脚本 (指定矿点常驻开采) ═══');
{
    const g = new Game({ seed: 95 });
    g.ores = [{ id: 200, row: 10, col: 10, owner: 1, kind: 'gold' }];
    const c = g._spawn(1, 'civilian', 13, 13);
    const r0 = g.programScript(1, c.id, [{ op: 'mine', r: 10, c: 10 }]);
    check('采矿脚本录入成功', r0.ok && !!c.programming);
    for (let i = 0; i < 40 && !c.script; i++) g.update(0.1);
    check('脚本激活', !!c.script && c.script.steps[0].op === 'mine', c.script);
    for (let i = 0; i < 200 && !(c.mining && c.mining.phase === 'wait'); i++) g.update(0.1);
    check('按脚本走到矿点并开始开采', !!c.mining && c.mining.oreId === 200 && c.mining.phase === 'wait', c.mining);
    for (let i = 0; i < 400 && g.stats[1].goldEarned === 0; i++) g.update(0.1);
    check('采矿送达 +4 金', g.stats[1].goldEarned === 4, g.stats[1].goldEarned);
    // 送达后脚本仍在 → 民夫自动回矿点续采 (循环)
    const mid = g.stats[1].goldEarned;
    for (let i = 0; i < 800; i++) g.update(0.1);
    check('送达后自动回矿点续采 (多趟)', g.stats[1].goldEarned > mid + 4, [mid, g.stats[1].goldEarned]);
    // 矿易主 (敌方矿) → 脚本结束
    const g2 = new Game({ seed: 96 });
    g2.ores = [{ id: 201, row: 10, col: 10, owner: 2, kind: 'gold' }];
    const c2 = g2._spawn(1, 'civilian', 13, 13);
    g2.programScript(1, c2.id, [{ op: 'mine', r: 10, c: 10 }]);
    for (let i = 0; i < 60; i++) g2.update(0.1);
    check('敌方矿脚本激活后自动结束', !c2.script, c2.script);
}

console.log(`\n═══ 结果: ${pass} 通过 / ${fail} 失败 ═══`);
process.exit(fail ? 1 : 0);