/* 长矛兵 vs 战斧兵 实测探针 (单兵刺击移除后)
 * A. 独立长矛兵 vs 独立战斧兵 (贴脸): 长矛未成阵不能攻击
 * B. 长矛楔形 (3人) vs 战斧兵逼近: 3~4 格拒止击杀过程
 * B2. 长矛楔形 + 阵眼盾兵 vs 3 战斧: 盾护矛 (移动城墙重设计)
 * B3. 拦截验证: 盾面朝敌立盾, 上/下翼长矛受击 → 盾吸收; 后翼不保护; 阵眼不可进
 * B4. 楔形后撤刚性平移 (引擎): fid 后撤指令保持朝向, 杀伤带仍朝敌
 * C. 长矛伤害公式数值表 (裸伤/净伤)
 * D. AI 整局 纯长矛 vs 纯战斧 ×8 (无盾基线)
 * D2. AI 整局 长矛+盾 vs 战斧+盾 ×8 (双方各带盾, 移动城墙盾进楔形阵眼)
 * D3. AI 整局 长矛+盾 vs 战斧+盾 ×8 (+威胁提前部署 +楔形风筝)
 */
'use strict';
const { Game } = require('../engine.js');
const { AIController } = require('../ai.js');
const { RTS_UNITS } = require('../units.js');

function dry(g, r0, r1, c0, c1) {
    const W = g.R.GRID_W;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { g._terrainH[r * W + c] = 0; g._terrainType[r * W + c] = 0; }
}

// ─── A. 独立长矛兵 vs 独立战斧兵 (贴脸) ───
console.log('═══ A. 独立长矛兵 vs 独立战斧兵 (贴脸, 10s) ═══');
{
    const g = new Game({ seed: 9001 });
    g.ores = [];
    dry(g, 14, 16, 9, 12);
    const sp = g._spawn(1, 'spearman', 15, 10);
    const ax = g._spawn(2, 'axe_warrior', 15, 11);
    for (let i = 0; i < 100; i++) g.update(0.1);
    console.log(`  长矛攻击=${g.stats[1].attacks}  战斧攻击=${g.stats[2].attacks}`);
    console.log(`  战斧 hp=${ax.hp}/${ax.maxHp}  长矛 hp=${sp.hp}/${sp.maxHp}`);
    console.log(`  → 长矛 ${g.stats[1].attacks === 0 ? '不能攻击 (刺击已移除, 符合预期)' : '竟然能攻击?!'}`);
    console.log(`  → 战斧每击 10-3甲=${10 - RTS_UNITS.spearman.armor[0]} 伤`);
}

// ─── B. 长矛楔形 (3人) 拒止战斧兵逼近 ───
console.log('═══ B. 长矛楔形 (阵眼 E, 成员左/上/下) vs 战斧兵从东走近 ═══');
{
    const g = new Game({ seed: 9002 });
    g.ores = [];
    dry(g, 13, 17, 8, 18);
    // 阵眼 (15,12) 空位, 3 矛环列左/上/下 → 方向 = 阵眼 4 邻缺失侧 (东) → 各成员前方 3~4 格
    const s1 = g._spawn(1, 'spearman', 15, 11);
    g._spawn(1, 'spearman', 14, 12);
    g._spawn(1, 'spearman', 16, 12);
    g.updateFormations();
    const f = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    console.log(`  楔形成型: ${!!f}  朝向=${f ? f.facing : '-'} (2=东)`);
    const ax = g._spawn(2, 'axe_warrior', 15, 17);
    g.issueOrder(2, [ax.id], 15, 12, 'line');   // 目标: 楔形阵眼
    let lastHp = ax.hp, prevAtk = g.stats[1].attacks;
    for (let t = 0; t < 120; t++) {   // 12s
        g.update(0.1);
        const nAtk = g.stats[1].attacks - prevAtk;
        if (nAtk > 0) {
            console.log(`  t=${(t / 10).toFixed(1)}s  战斧 @(${ax.row},${ax.col})  新${nAtk}击 (8/击)  战斧 hp ${lastHp}→${ax.hp}`);
        }
        if (ax.hp < lastHp) lastHp = ax.hp;   // 只追踪 hp 下降, 便于下一条日志显示残血
        prevAtk = g.stats[1].attacks;
    }
    console.log(`  战斧最终: dead=${ax.dead} hp=${ax.hp}/${ax.maxHp} @(${ax.row},${ax.col})`);
    console.log(`  长矛总攻击=${g.stats[1].attacks}  总伤害=${g.stats[1].dmg}  战斧攻击=${g.stats[2].attacks}`);
    console.log(`  长矛存活=${g.units.filter(u => u.player === 1 && !u.dead).length}/3`);
}

// ─── B2. 长矛楔形 + 阵眼盾兵 vs 3 战斧 (盾护矛) ───
console.log('═══ B2. 长矛楔形 + 阵眼盾兵 vs 3 战斧兵 (盾护矛) ═══');
{
    const g = new Game({ seed: 9003 });
    g.ores = [];
    dry(g, 13, 17, 8, 18);
    const s1 = g._spawn(1, 'spearman', 15, 11);
    g._spawn(1, 'spearman', 14, 12);
    g._spawn(1, 'spearman', 16, 12);
    const sb = g._spawn(1, 'shield_bearer', 15, 13);   // 阵眼东侧 1 格 → 走进阵眼
    g.issueOrder(1, [sb.id], 15, 12, 'line');
    g.updateFormations();
    const f = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    console.log(`  盾未到时楔形成型: ${!!f}  朝向=${f ? f.facing : '-'} (2=东)`);
    for (let i = 0; i < 60 && !(sb.row === 15 && sb.col === 12); i++) g.update(0.1);   // 盾走进阵眼
    g.updateFormations();
    console.log(`  盾兵进阵眼: (${sb.row},${sb.col})  立盾=${sb.shieldMode === 'erected'}  盾血=${sb.shield ? sb.shield.health : '-'}`);
    g.raiseShield(sb);
    const f2 = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    console.log(`  盾占阵眼后楔形仍成立: ${!!f2}  盾面朝=${sb.dir} (2=东)`);
    // 3 战斧从东逼近阵眼
    const axes = [14, 15, 16].map(r => g._spawn(2, 'axe_warrior', r, 17));
    g.issueOrders(2, axes.map(a => ({ id: a.id, targetR: 15, targetC: 12, formation: 'line' })));
    for (let i = 0; i < 200; i++) {
        g.update(0.1);
        if (i % 50 === 0) {
            const ts = (i / 10).toFixed(1);
            console.log(`  [t=${ts}s] 斧: ${axes.map(a => `${a.hp}@(${a.row},${a.col})`).join(' ')}  矛攻=${g.stats[1].attacks} 斧攻=${g.stats[2].attacks} 盾池=${sb.shield ? sb.shield.health : '-'}`);
        }
    }   // 20s
    const alive1 = g.units.filter(u => u.player === 1 && !u.dead);
    const deadAxes = axes.filter(a => a.dead).length;   // 引擎每次 update 后清理尸体 (units 数组移除) → 用引用统计
    console.log(`  20s 后: 长矛存活=${alive1.filter(u => u.type === 'spearman').length}/3  盾存活=${alive1.filter(u => u.type === 'shield_bearer').length}/1`);
    console.log(`  盾池=${sb.shield ? sb.shield.health : '破'}  盾兵hp=${sb.hp}/${sb.maxHp}`);
    for (const u of g.units) if (u.player === 1 && u.type === 'spearman') console.log(`  长矛#${u.id} hp=${u.hp}/${u.maxHp}`);
    console.log(`  战斧阵亡=${deadAxes}/3  长矛攻=${g.stats[1].attacks} 伤=${g.stats[1].dmg}  战斧攻=${g.stats[2].attacks}`);
}

// ─── B3. 拦截验证: 盾面朝敌, 上/下翼被吸收 / 后翼直伤 / 阵眼不可进 ───
console.log('═══ B3. 盾拦截方向验证 (确定性 _doAttack) ═══');
{
    const g = new Game({ seed: 9004 });
    g.ores = [];
    dry(g, 13, 17, 8, 18);
    const up = g._spawn(1, 'spearman', 14, 12);      // 上翼 (保护格)
    const rear = g._spawn(1, 'spearman', 15, 11);    // 后翼 (不在保护格)
    g._spawn(1, 'spearman', 16, 12);                 // 下翼 (保护格)
    const sb = g._spawn(1, 'shield_bearer', 15, 12); // 阵眼
    const ax = g._spawn(2, 'axe_warrior', 14, 14);   // 东侧: 立盾自动面朝它 → 面东
    g.updateFormations();
    g.raiseShield(sb);
    g._occDirty = true;
    const f = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    console.log(`  楔形成型(盾占阵眼): ${!!f}  盾面朝=${sb.dir} (2=东)  盾池=${sb.shield.health}`);
    // 上翼受击 (行进方向 W, 非盾面 E) → 盾吸收
    const hp0 = up.hp;
    g._doAttack(ax, up);
    console.log(`  上翼长矛受战斧攻击: hp ${hp0}→${up.hp} (吸收=${up.hp === hp0})  盾池=${sb.shield.health}/16`);
    // 后翼受击 → 不在保护格, 直伤
    const ax2 = g._spawn(2, 'axe_warrior', 15, 14);
    const hp1 = rear.hp;
    g._doAttack(ax2, rear);
    console.log(`  后翼长矛受攻击: hp ${hp1}→${rear.hp} (10-3甲=7 直伤, 不被保护)`);
    // 阵眼防御区: 敌方不可进入阵眼
    const ax3 = g._spawn(2, 'axe_warrior', 15, 13);
    g.update(0.1);
    console.log(`  敌方进入阵眼? ${g._canOccupy(ax3, 15, 12)} (应为 false → 穿阵眼贴脸被堵死)`);
}

// ─── B4. 楔形后撤刚性平移 (引擎): 后撤保持朝向, 杀伤带仍朝敌 ───
console.log('═══ B4. 楔形后撤刚性平移 (fid 反向指令) ═══');
{
    const g = new Game({ seed: 9005 });
    g.ores = [];
    dry(g, 13, 17, 8, 20);
    g._spawn(1, 'spearman', 15, 11);
    g._spawn(1, 'spearman', 14, 12);
    g._spawn(1, 'spearman', 16, 12);
    g.updateFormations();
    const f = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    const lead = g.units.find(x => x.id === f.leaderId);
    console.log(`  楔形成型: 朝向=${f.facing} (2=东)  领队@(${lead.row},${lead.col})`);
    // fid 后撤 2 格 (方向 = 朝向反方向 → 触发刚性平移分支)
    g.issueOrders(1, [{ fid: f.fid, targetR: lead.row, targetC: lead.col - 2 }]);
    for (let i = 0; i < 60 && g.units.find(x => x.id === lead.id).state !== 'idle'; i++) g.update(0.1);
    const f2 = [...g.formations.values()].find(x => x.kind === 'spearman_wedge');
    const lead2 = g.units.find(x => x.id === f2.leaderId);
    console.log(`  后撤后: 朝向=${f2.facing} (应仍=2)  领队@(${lead2.row},${lead2.col}) (应西移 2)`);
    // 杀伤带仍朝东: 东侧 3~4 格内站一个敌人 → 楔形能打到
    const k = g._spawn(2, 'knight', 15, lead2.col + 3);
    const hp0 = k.hp;
    for (let i = 0; i < 30; i++) g.update(0.1);
    console.log(`  后撤后东侧敌人被命中: hp ${hp0}→${k.hp} (应 < ${hp0}, 朝向保持)`);
}

// ─── C. 伤害公式数值表 (长矛 x = 攻速+目标速) ───
console.log('═══ C. 长矛兵伤害公式 6+x*(⌊x/4⌋+1), x=2+目标移速 ═══');
{
    const rows = [];
    for (const t of ['axe_warrior', 'sword_warrior', 'spearman', 'civilian', 'knight']) {
        const d = RTS_UNITS[t];
        if (!d) continue;
        const x = RTS_UNITS.spearman.speed + d.speed;
        const raw = 6 + x * (Math.floor(x / 4) + 1);
        const net = raw - (d.armor ? d.armor[0] : 0);
        rows.push({ target: t, spd: d.speed, x, raw, armor: d.armor ? d.armor[0] : 0, net });
    }
    for (const r of rows) {
        console.log(`  长矛 vs ${r.target.padEnd(14)} 移速${r.spd} → x=${r.x}  裸伤 ${r.raw}  -${r.armor}甲 = ${r.net} 净伤`);
    }
    console.log('  注: RTS 版 x = 双方 def.speed 之和 (静态), 与单位实际是否移动无关;');
    console.log('      主游戏(回合制) x = 双方上回合移动格数, 满速对满速 2+2=4 时同为 14 裸伤.');
}

// ─── D. AI 整局: 纯长矛 vs 纯战斧 ×8 (无盾基线) ───
console.log('═══ D. AI 整局 纯长矛 vs 纯战斧 (900s 上限) ═══');
{
    function makeRec(combatTypes) {
        const rec = {};
        for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: ['civilian', ...combatTypes].includes(t), minTime: 0 };
        return rec;
    }
    let spearWins = 0, axeWins = 0, timeouts = 0;
    for (let seed = 9100; seed < 9108; seed++) {
        const g = new Game({ seed });
        const ai1 = new AIController(g, 1, { recruit: makeRec(['spearman']) });
        const ai2 = new AIController(g, 2, { recruit: makeRec(['axe_warrior']) });
        const DT = 1 / 6;
        while (!g.over && g.time < 900) { g.update(DT); ai1.tick(DT); ai2.tick(DT); }
        const r = g.over ? `P${g.over.winner}` : '超时';
        if (g.over && g.over.winner === 1) spearWins++;
        else if (g.over && g.over.winner === 2) axeWins++;
        else timeouts++;
        console.log(`  seed=${seed}: ${r} @ ${g.time.toFixed(0)}s  P1攻=${g.stats[1].attacks} P2攻=${g.stats[2].attacks} P1杀=${g.stats[1].kills} P2杀=${g.stats[2].kills}`);
    }
    console.log(`  → 长矛胜=${spearWins} 战斧胜=${axeWins} 超时=${timeouts}`);
}

// ─── D2. AI 整局: 长矛+盾 vs 战斧+盾 (移动城墙: 盾进长矛楔形阵眼) ───
console.log('═══ D2. AI 整局 长矛+盾 vs 战斧+盾 (900s 上限) ═══');
{
    function makeRec(combatTypes) {
        const rec = {};
        for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: ['civilian', ...combatTypes].includes(t), minTime: 0 };
        return rec;
    }
    let spearWins = 0, axeWins = 0, timeouts = 0;
    for (let seed = 9200; seed < 9208; seed++) {
        const g = new Game({ seed });
        const ai1 = new AIController(g, 1, { recruit: makeRec(['spearman', 'shield_bearer']) });
        const ai2 = new AIController(g, 2, { recruit: makeRec(['axe_warrior', 'shield_bearer']) });
        const DT = 1 / 6;
        while (!g.over && g.time < 900) { g.update(DT); ai1.tick(DT); ai2.tick(DT); }
        const r = g.over ? `P${g.over.winner}` : '超时';
        if (g.over && g.over.winner === 1) spearWins++;
        else if (g.over && g.over.winner === 2) axeWins++;
        else timeouts++;
        console.log(`  seed=${seed}: ${r} @ ${g.time.toFixed(0)}s  P1攻=${g.stats[1].attacks} P2攻=${g.stats[2].attacks} P1杀=${g.stats[1].kills} P2杀=${g.stats[2].kills}`);
    }
    console.log(`  → 长矛胜=${spearWins} 战斧胜=${axeWins} 超时=${timeouts}  (对照 D 无盾基线: 2-6)`);
}

// ─── D3. AI 整局: 长矛+盾 vs 战斧+盾 (威胁提前部署 + 楔形风筝) ───
console.log('═══ D3. AI 整局 长矛+盾 vs 战斧+盾 + 提前部署/风筝 (900s 上限) ═══');
{
    function makeRec(combatTypes) {
        const rec = {};
        for (const t of Object.keys(RTS_UNITS)) rec[t] = { on: ['civilian', ...combatTypes].includes(t), minTime: 0 };
        return rec;
    }
    let spearWins = 0, axeWins = 0, timeouts = 0;
    for (let seed = 9300; seed < 9308; seed++) {
        const g = new Game({ seed });
        const ai1 = new AIController(g, 1, { recruit: makeRec(['spearman', 'shield_bearer']) });
        const ai2 = new AIController(g, 2, { recruit: makeRec(['axe_warrior', 'shield_bearer']) });
        const DT = 1 / 6;
        while (!g.over && g.time < 900) { g.update(DT); ai1.tick(DT); ai2.tick(DT); }
        const r = g.over ? `P${g.over.winner}` : '超时';
        if (g.over && g.over.winner === 1) spearWins++;
        else if (g.over && g.over.winner === 2) axeWins++;
        else timeouts++;
        console.log(`  seed=${seed}: ${r} @ ${g.time.toFixed(0)}s  P1攻=${g.stats[1].attacks} P2攻=${g.stats[2].attacks} P1杀=${g.stats[1].kills} P2杀=${g.stats[2].kills}`);
    }
    console.log(`  → 长矛胜=${spearWins} 战斧胜=${axeWins} 超时=${timeouts}  (对照 D2 无智能: 3-5)`);
}
