/* 列王征阵·即时战略版 — 核心引擎
 * 纯 JS 无 DOM 依赖，可在 Node 中无头运行测试。
 * 时间语义: 1 回合 = 2s; 移动动画期间单位算在原格; 攻击需播放动画。
 */
'use strict';

if (typeof require !== 'undefined') {
    var { RTS_RULES, RTS_UNITS, RTS_ROSTER, RTS_FORMATIONS, RTS_CAMPS, RTS_CAMP_BANNED, RTS_TERRAIN_SPEED, RTS_TOWER } = require('./units.js');
    var FormationRules = require('../formations/formation_rules.js');
}
if (typeof FormationRules === 'undefined' && typeof globalThis !== 'undefined' && globalThis.FormationRules) {
    var FormationRules = globalThis.FormationRules;
}

// 可复现随机数
function mulberry32(seed) {
    return function () {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const DIRS = [[-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1]];
const CARD_DIRS = [[-1, 0], [0, 1], [1, 0], [0, -1]];   // 上下左右 (象兵只能直向移动)
const dirOf = (dr, dc) => {
    for (let i = 0; i < 8; i++) if (DIRS[i][0] === dr && DIRS[i][1] === dc) return i;
    return 2; // E
};
const dirVec = (d) => DIRS[d % 8];

// 最小堆 (A* 开放集)
class MinHeap {
    constructor() { this.a = []; }
    get size() { return this.a.length; }
    push(key, f) {
        const a = this.a;
        a.push([key, f]);
        let i = a.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (a[p][1] <= f) break;
            a[i] = a[p];
            i = p;
        }
        a[i] = [key, f];
    }
    pop() {
        const a = this.a;
        const top = a[0];
        const last = a.pop();
        if (a.length && last) {
            a[0] = last;
            let i = 0;
            for (;;) {
                const l = i * 2 + 1, r = l + 1;
                let m = i;
                if (l < a.length && a[l][1] < a[m][1]) m = l;
                if (r < a.length && a[r][1] < a[m][1]) m = r;
                if (m === i) break;
                const t = a[i]; a[i] = a[m]; a[m] = t;
                i = m;
            }
        }
        return top[0];
    }
}

class Game {
    constructor(opts) {
        opts = opts || {};
        this.R = RTS_RULES;
        this.rand = mulberry32(opts.seed || 42);
        this.time = 0;
        this.over = null;              // null | {winner, reason}
        this.units = [];               // 所有单位
        this.nextId = 1;
        this.camps = {};
        this.ores = [];
        this.players = { 1: { gold: RTS_RULES.START_GOLD, ore: 0 }, 2: { gold: RTS_RULES.START_GOLD, ore: 0 } };
        this.stats = {
            1: { recruited: 0, attacks: 0, kills: 0, goldEarned: 0, oreMined: 0, dmg: 0 },
            2: { recruited: 0, attacks: 0, kills: 0, goldEarned: 0, oreMined: 0, dmg: 0 }
        };
        this.events = [];              // 事件日志 (供 HUD/测试)
        this._eventDropped = 0;        // 已丢弃的旧事件数 (main 的消费游标要减去它)
        this.fx = [];                  // 特效队列 (攻击/死亡, 供渲染层)
        this.formations = new Map();   // 阵型注册表 fid → {fid,kind,player,leaderId,memberIds,facing,offsets} (编组指挥用)
        this.throwerRings = [];        // 投掷者方阵: {player,cells,middle,center,active} (0.5s 扫描)
        this._subCells = new Map();    // 次级营地占用: 'r*1000+c' → {p, sub}
        this.production = [];          // 营地产出队列: {player,type,campId,cells,timer,total,slots} (等待期占营地格子)
        this._prodResv = new Map();    // 产出占格: 'r*1000+c' → production 条目 (等待中的单位占格, 他人不可入)
        this.walls = [];               // 城墙 {player,row,col,horizontal,hp,cells}
        this.towers = [];              // 箭塔 {player,row,col,hp,cells} (2x2)
        this._occGrid = null;          // Int8Array(H*W): 0空 1=P1单位 2=P2单位 3=P1墙 4=P2墙 5=大营/矿石
        this._occUnit = new Map();     // 'r*1000+c' → 占用该格的单位 (大单位: 全部脚印格指向本体)
        this._resvGrid = null;         // 移动软预订: moving 单位的目标格计数 (寻路/落脚/到点避让, 防多单位抢同一格)
        this._formT = 0;
        this._engageT = 0;
        this._orderSeq = 0;            // 指令优先级序号 (碰撞模式 2: 同格只保留最早指令者)
        this._occDirty = true;

        // 大营: 5x5, P1 左 (15,5), P2 右 (15,45)
        for (const p of [1, 2]) {
            const center = p === 1 ? [15, 5] : [15, 45];
            this.camps[p] = { row: center[0], col: center[1], hp: RTS_RULES.BASE_HP, maxHp: RTS_RULES.BASE_HP, armor: RTS_RULES.BASE_ARMOR, armorDur: RTS_RULES.BASE_ARMOR_DUR, subs: [] };
        }
        this._placeSubCamps();     // 次级营地 (先建, 其占用格铲平为平原)
        this._genTerrain();        // 地形: 山地团/湖泊/平原, 保证相邻格高度差 ≤ 1
        this._placeOres();
    }

    /* ───────────── 次级营地 (每方 5 个, 全部在己方半区) ───────────── */
    // 前线营地 ×3: 2x2 格, 可招募剑兵/长矛兵, HP 64 — 离大营远 (P1 列 18)
    // 次前线营地 ×2: 十字 5 格 (中心+上下左右), 可招募除骑士/象兵/轻骑兵/床弩外全部, HP 80 — 离大营近 (P1 列 11)
    // P1 布局镜像到 P2 (列 = W-1-c)
    _placeSubCamps() {
        const W = this.R.GRID_W;
        const defs = [
            { id: 'front1', kind: 'front', row: 5, col: 18 },
            { id: 'front2', kind: 'front', row: 15, col: 18 },
            { id: 'front3', kind: 'front', row: 25, col: 18 },
            { id: 'second1', kind: 'second', row: 8, col: 11 },
            { id: 'second2', kind: 'second', row: 22, col: 11 }
        ];
        for (const p of [1, 2]) {
            this.camps[p].initSubs = { front: defs.filter(d => d.kind === 'front').length, second: defs.filter(d => d.kind === 'second').length };
            for (const d of defs) {
                const mirror = p === 2;
                const cells = [];
                if (d.kind === 'front') {
                    for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) {
                        cells.push([d.row + dr, mirror ? W - 1 - (d.col + dc) : d.col + dc]);
                    }
                } else {
                    for (const [dr, dc] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        cells.push([d.row + dr, mirror ? W - 1 - (d.col + dc) : d.col + dc]);
                    }
                }
                const hp = RTS_CAMPS[d.kind].hp;
                const sub = {
                    id: `${p}:${d.id}`, kind: d.kind, name: RTS_CAMPS[d.kind].name,
                    row: d.row, col: mirror ? W - 1 - d.col : d.col,
                    cells, hp, maxHp: hp
                };
                this.camps[p].subs.push(sub);
                for (const [r, c] of cells) this._subCells.set(r * 1000 + c, { p, sub });
            }
        }
    }

    _subAt(r, c) { return this._subCells.get(r * 1000 + c) || null; }

    /* ───────────── 地形生成 (通过性: 高度差 ≤ 1; 移速: 山地 2/3, 水域 1/3) ───────────── */
    // 类型: 0 平原(低地 -1/高地 1/丘陵 2) / 1 山地 / 2 水域; 高度: -2(深水)~3(高山)
    // 地貌参照手绘示例地图 (示例地图.warpiecemap.json): 山团/山脊/孤峰 + 丘陵晕圈 + 不规则湖 + 蜿蜒河流
    // 生成保证相邻格（8 向）高度差 ≤ 1 → 按"只能进入比自身高或低 1 个高度"的规则全图互通
    _genTerrain() {
        const R = this.R, H = R.GRID_H, W = R.GRID_W;
        const N = H * W;
        this._terrainType = new Int8Array(N);   // 默认全平原
        this._terrainH = new Int8Array(N);      // 默认全高度 0
        const idx = (r, c) => r * W + c;

        // 大营 5x5 + 周边余量内不生成山/水
        const inCampMargin = (r, c) => {
            for (const p of [1, 2]) {
                const cp = this.camps[p];
                if (Math.abs(r - cp.row) <= 4 && Math.abs(c - cp.col) <= 4) return true;
            }
            return false;
        };

        const raiseTo = (r, c, h) => {
            const i = idx(r, c);
            if (h > this._terrainH[i]) { this._terrainH[i] = h; this._terrainType[i] = 1; }
        };

        // 山脉: 大块山团(有机不规则) + 蜿蜒山脊带 + 小山团 + 孤峰 混合 (参照示例地图地貌);
        // 山团高度按离中心 3/2/1 分档 (核心高山、边缘低山); 数量/位置/尺寸全部随机 → 每局地貌差异大
        const randInt = (a, b) => a + Math.floor(this.rand() * (b - a + 1));   // [a,b] 闭区间
        const raisePlain = (r, c, h) => {   // 丘陵/高地: 抬升但保持平原类型 (示例: 山地外圈高地/丘陵)
            const i = idx(r, c);
            if (h > this._terrainH[i]) this._terrainH[i] = h;
        };

        // 有机山团: 12 点径向扰动 → 不规则团块 (示例: 中西大块山脉/南侧山带)
        const placeMass = (cr, cc, baseR) => {
            const np = 12;
            const pert = [];
            for (let i = 0; i < np; i++) pert[i] = baseR * (0.55 + this.rand() * 0.9);
            const maxR = Math.ceil(Math.max(...pert)) + 1;
            for (let dy = -maxR; dy <= maxR; dy++) {
                for (let dx = -maxR; dx <= maxR; dx++) {
                    const r = cr + dy, c = cc + dx;
                    if (r < 1 || r >= H - 1 || c < 1 || c >= W - 1) continue;
                    if (inCampMargin(r, c)) continue;
                    const ang = Math.atan2(dy, dx);
                    const fa = (((ang % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * np;
                    const fi = Math.floor(fa) % np, t = fa - Math.floor(fa);
                    const maxDist = pert[fi] * (1 - t) + pert[(fi + 1) % np] * t;
                    const dist = Math.hypot(dy, dx);
                    if (dist > maxDist) continue;
                    const k = dist / maxDist + (this.rand() - 0.5) * 0.25;   // 噪声打散同心环
                    if (k < 0.38) raiseTo(r, c, 3);
                    else if (k < 0.68) raiseTo(r, c, 2);
                    else raiseTo(r, c, 1);
                }
            }
        };

        // 山脊带: 沿蜿蜒走向填充宽度 2~3, 高度沿横截面衰减+噪声; 可分支、可留垭口
        const placeRidge = (startR, startC) => {
            const length = randInt(14, 26);
            const width = randInt(2, 3);
            let angle = this.rand() * Math.PI;
            let x = startC, y = startR;
            let gapT = 0;
            for (let step = 0; step < length; step++) {
                if (gapT > 0) {   // 垭口: 沿走向空走几格再续
                    gapT--;
                    x += Math.cos(angle); y += Math.sin(angle);
                    angle += (this.rand() - 0.5) * 0.35;
                    continue;
                }
                if (step > 4 && this.rand() < 0.14) { gapT = randInt(1, 3); continue; }
                const cx = Math.floor(x), cy = Math.floor(y);
                for (let wy = -width; wy <= width; wy++) {
                    for (let wx = -width; wx <= width; wx++) {
                        const tx = cx + wx, ty = cy + wy;
                        if (tx < 1 || tx >= W - 1 || ty < 1 || ty >= H - 1) continue;
                        if (inCampMargin(ty, tx)) continue;
                        const dist = Math.hypot(wx, wy);
                        if (dist > width) continue;
                        const hv = (1 - dist / (width + 1)) + (this.rand() - 0.5) * 0.3;
                        if (hv > 0.7) raiseTo(ty, tx, 3);
                        else if (hv > 0.4) raiseTo(ty, tx, 2);
                        else if (hv > 0.1) raiseTo(ty, tx, 1);
                    }
                }
                if (this.rand() < 0.12) {   // 支脉
                    let ba = angle + (this.rand() - 0.5) * 0.8;
                    let bx = x, by = y;
                    const bl = randInt(4, 9);
                    for (let bs = 0; bs < bl; bs++) {
                        const btx = Math.floor(bx), bty = Math.floor(by);
                        if (btx < 1 || btx >= W - 1 || bty < 1 || bty >= H - 1) break;
                        if (inCampMargin(bty, btx)) break;
                        raiseTo(bty, btx, randInt(1, 2));
                        ba += (this.rand() - 0.5) * 0.4;
                        bx += Math.cos(ba); by += Math.sin(ba);
                    }
                }
                x += Math.cos(angle); y += Math.sin(angle);
                angle += (this.rand() - 0.5) * 0.3;
            }
        };

        const nMasses = randInt(1, 2);        // 1~2 大块山团
        const nRidges = randInt(1, 2);        // 1~2 条山脊带
        const nClusters = randInt(0, 2);      // 0~2 小山团
        const nPeaks = randInt(2, 5);         // 2~5 孤峰
        for (let m = 0; m < nMasses; m++) {
            let cr, cc, guard = 0;
            do { cr = randInt(2, H - 3); cc = randInt(2, W - 3); guard++; }
            while (inCampMargin(cr, cc) && guard < 80);
            placeMass(cr, cc, randInt(3, 6));
        }
        for (let m = 0; m < nRidges; m++) {
            let cr, cc, guard = 0;
            do { cr = randInt(1, H - 2); cc = randInt(1, W - 2); guard++; }
            while (inCampMargin(cr, cc) && guard < 80);
            placeRidge(cr, cc);
        }
        for (let m = 0; m < nClusters; m++) {
            let cr, cc, guard = 0;
            do { cr = randInt(2, H - 3); cc = randInt(2, W - 3); guard++; }
            while (inCampMargin(cr, cc) && guard < 80);
            placeMass(cr, cc, randInt(2, 3));
        }
        for (let p = 0; p < nPeaks; p++) {
            let r, c, guard = 0;
            do { r = randInt(1, H - 2); c = randInt(1, W - 2); guard++; }
            while (inCampMargin(r, c) && guard < 80);
            raiseTo(r, c, randInt(1, 3));
        }

        // 平滑: 相邻格高度差 > 1 时削高 (降到邻格 +1), 削到 0 以下的山地退化为平原; 迭代至收敛
        for (let iter = 0; iter < 16; iter++) {
            let fixed = false;
            for (let r = 0; r < H; r++) {
                for (let c = 0; c < W; c++) {
                    const i = idx(r, c);
                    const h = this._terrainH[i];
                    for (let d = 0; d < 8; d++) {
                        const rr = r + DIRS[d][0], cc2 = c + DIRS[d][1];
                        if (rr < 0 || rr >= H || cc2 < 0 || cc2 >= W) continue;
                        const nh = this._terrainH[idx(rr, cc2)];
                        if (nh < h - 1) {
                            this._terrainH[i] = nh + 1;
                            if (this._terrainH[i] <= 0) this._terrainType[i] = 0;
                            fixed = true;
                            break;
                        }
                    }
                }
            }
            if (!fixed) break;
        }

        // 丘陵/高地晕圈: 山地(含孤峰) 8 邻的平原格按距离抬升但保持平原类型 (示例: 山脉外圈的高地/丘陵)。
        // 第一圈: 邻高山(≥2)的 → 2 (|3-2|=1), 只邻低山(1)的 → 1; 第二圈: 邻第一圈 2 高丘陵的平原 → 1
        const rings = [];
        for (let r = 0; r < H; r++) {
            for (let c = 0; c < W; c++) {
                if (this._terrainType[idx(r, c)] !== 0 || this._terrainH[idx(r, c)] !== 0) continue;
                let maxMtn = 0;
                for (let d = 0; d < 8; d++) {
                    const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    if (this._terrainType[idx(nr, nc)] === 1 && this._terrainH[idx(nr, nc)] > maxMtn) {
                        maxMtn = this._terrainH[idx(nr, nc)];
                    }
                }
                if (maxMtn > 0) rings.push({ r, c, h: maxMtn >= 2 ? 2 : 1 });
            }
        }
        for (const rc of rings) raisePlain(rc.r, rc.c, rc.h);
        // 第二圈: 邻 2 高丘陵且不邻山的平原 → 1 (山体边缘自然过渡, 全图高度差仍 ≤ 1)
        const ring2 = [];
        for (let r = 0; r < H; r++) {
            for (let c = 0; c < W; c++) {
                if (this._terrainType[idx(r, c)] !== 0 || this._terrainH[idx(r, c)] !== 0) continue;
                let nearHill2 = false, nearMtn = false;
                for (let d = 0; d < 8; d++) {
                    const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    if (this._terrainType[idx(nr, nc)] === 1) nearMtn = true;
                    else if (this._terrainH[idx(nr, nc)] >= 2) nearHill2 = true;
                }
                if (nearHill2 && !nearMtn) ring2.push({ r, c });
            }
        }
        for (const rc of ring2) raisePlain(rc.r, rc.c, 1);

        // 湖泊: 1~3 个有机不规则湖 (示例: 西北大湖/南侧小湖), 深水中心 -2 + 浅水环缘 -1;
        // 12 点径向扰动决定湖形, 边缘可贴地图边; 只在不破坏 ±1 邻接处放水
        const lakes = [];   // [{cells:[[r,c],...]}]
        const nLakes = randInt(1, 3);
        for (let l = 0; l < nLakes; l++) {
            // 湖心: 避开基地余量; 40% 概率靠边 (示例: 湖贴图边)
            let cr = 0, cc = 0, guard = 0;
            do {
                if (this.rand() < 0.4) { cr = randInt(0, H - 1); cc = randInt(0, W - 1); }
                else { cr = randInt(2, H - 3); cc = randInt(2, W - 3); }
                guard++;
            } while (inCampMargin(cr, cc) && guard < 80);
            const baseR = randInt(3, 5);
            const np = 12, pert = [];
            for (let i = 0; i < np; i++) pert[i] = baseR * (0.55 + this.rand() * 0.9);
            const maxR = Math.ceil(Math.max(...pert)) + 1;
            // 湖格: 距心近=深, 缘=浅; 按 浅缘→深心 顺序放置 (深水只允许邻水/浅水)
            const order = [];
            for (let dy = -maxR; dy <= maxR; dy++) {
                for (let dx = -maxR; dx <= maxR; dx++) {
                    const r = cr + dy, c = cc + dx;
                    if (r < 0 || r >= H || c < 0 || c >= W) continue;
                    if (inCampMargin(r, c)) continue;
                    if (this._terrainType[idx(r, c)] === 1) continue;   // 不在山地上挖湖
                    const ang = Math.atan2(dy, dx);
                    const fa = (((ang % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * np;
                    const fi = Math.floor(fa) % np, t = fa - Math.floor(fa);
                    const maxDist = pert[fi] * (1 - t) + pert[(fi + 1) % np] * t;
                    const dist = Math.hypot(dy, dx);
                    if (dist > maxDist) continue;
                    order.push({ r, c, deep: dist <= maxDist * 0.55 });
                }
            }
            order.sort((a, b) => (a.deep ? 1 : 0) - (b.deep ? 1 : 0));   // 浅缘 → 深心
            const cells = [];
            for (const o of order) {
                // 先试深水 -2, 8 邻高度差 >1 则降为浅水 -1, 再不行放弃该格
                for (const want of [o.deep ? -2 : -1, -1]) {
                    let ok = true;
                    for (let d = 0; d < 8; d++) {
                        const nr = o.r + DIRS[d][0], nc = o.c + DIRS[d][1];
                        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                        if (Math.abs(this._terrainH[idx(nr, nc)] - want) > 1) { ok = false; break; }
                    }
                    if (ok) {
                        this._terrainH[idx(o.r, o.c)] = want;
                        this._terrainType[idx(o.r, o.c)] = 2;
                        cells.push([o.r, o.c]);
                        break;
                    }
                }
            }
            if (cells.length >= 4) lakes.push({ cells });
        }

        // 小水塘: 0~2 个浅水小塘 (示例: 北侧小塘), 作河流节点
        const ponds = [];
        const nPonds = randInt(0, 2);
        for (let p = 0; p < nPonds; p++) {
            let cr = 0, cc = 0, guard = 0;
            do { cr = randInt(1, H - 2); cc = randInt(1, W - 2); guard++; }
            while (inCampMargin(cr, cc) && guard < 60);
            const rad = randInt(1, 2);
            const placedP = [];
            for (let dy = -rad; dy <= rad; dy++) {
                for (let dx = -rad; dx <= rad; dx++) {
                    const r = cr + dy, c = cc + dx;
                    if (r < 1 || r >= H - 1 || c < 1 || c >= W - 1) continue;
                    if (inCampMargin(r, c)) continue;
                    if (this._terrainType[idx(r, c)] !== 0) continue;
                    let ok = true;
                    for (let d = 0; d < 8; d++) {
                        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                        if (Math.abs(this._terrainH[idx(nr, nc)] - (-1)) > 1) { ok = false; break; }
                    }
                    if (ok) {
                        this._terrainH[idx(r, c)] = -1;
                        this._terrainType[idx(r, c)] = 2;
                        placedP.push([r, c]);
                    }
                }
            }
            if (placedP.length >= 2) ponds.push({ cells: placedP });
        }

        // 河流 (水域 -1): 只沿低平原蜿蜒 (8 邻不能有山/丘陵, 保证 ±1 通过性)。
        // 起于: 湖/塘缘(60%) / 山脚低地 / 地图上缘; 途中 12% 加宽成双格河段; 汇入其他水域或渐隐
        const waterOk = (r, c) => {
            if (r < 0 || r >= H || c < 0 || c >= W) return false;
            if (inCampMargin(r, c)) return false;
            for (let d = 0; d < 8; d++) {
                const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                if (this._terrainH[idx(nr, nc)] > 0) return false;   // 邻山/邻丘陵不行
            }
            return true;
        };
        const isWater = (r, c) => r >= 0 && r < H && c >= 0 && c < W && this._terrainType[idx(r, c)] === 2;
        const placeRiver = (r, c) => {
            if (!waterOk(r, c)) return false;
            if (!isWater(r, c)) { this._terrainH[idx(r, c)] = -1; this._terrainType[idx(r, c)] = 2; }
            return true;
        };
        const meanderStep = (r, c, dirs) => {
            // 主方向优先, 30% 概率先试斜向 → 河道蜿蜒 (避免笔直运河)
            const start = this.rand() < 0.3 ? 1 : 0;
            for (let i = 0; i < dirs.length; i++) {
                const [dr, dc] = dirs[(start + i) % dirs.length];
                const nr = r + dr, nc = c + dc;
                if (waterOk(nr, nc)) return [nr, nc];
            }
            return null;
        };
        const flowRiver = (r0, c0, maxLen) => {
            // 从 (r0,c0) 出发蜿蜒流动; 返回实际放置格数
            let r = r0, c = c0, placed = 0;
            const drift = this.rand() < 0.5 ? -1 : 1;   // 初始左右偏移随机
            const dirs = [[1, 0], [1, drift], [1, -drift], [0, drift], [0, -drift]];
            for (let step = 0; step < maxLen; step++) {
                if (!placeRiver(r, c)) break;
                placed++;
                if (this.rand() < 0.12) {   // 12% 加宽: 旁格再放一格 → 双格河段 (示例: 宽河段)
                    const sc = c + (this.rand() < 0.5 ? -1 : 1);
                    if (this._terrainType[idx(r, sc)] === 0 && waterOk(r, sc)) placeRiver(r, sc);
                }
                const nxt = meanderStep(r, c, dirs);
                if (!nxt) break;
                if (isWater(nxt[0], nxt[1])) break;   // 汇入其他水域 → 并入
                r = nxt[0]; c = nxt[1];
            }
            // 末端渐隐: 溪流尽头 50% 概率留 1 个浅水格作河尾水洼 (示例: 溪流末端小池)
            if (placed >= 3 && this.rand() < 0.5) placeRiver(r + (this.rand() < 0.5 ? -1 : 1), c);
            return placed;
        };
        // a) 湖/塘外流河: 60% 的湖/塘引一条溪流, 从水缘向低处蜿蜒 (示例: 西北湖→溪流, 南湖→南流)
        for (const lw of [...lakes, ...ponds]) {
            if (this.rand() < 0.4) continue;
            let start = null;
            for (const [lr, lc] of lw.cells) {
                if (this.rand() < 0.4) continue;
                for (const [dr, dc] of [[1, 0], [0, 1], [0, -1], [1, -1], [1, 1]]) {
                    const nr = lr + dr, nc = lc + dc;
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    if (this._terrainType[idx(nr, nc)] === 0 && this._terrainH[idx(nr, nc)] === 0 && waterOk(nr, nc)) {
                        start = [nr, nc];
                        break;
                    }
                }
                if (start) break;
            }
            if (start) flowRiver(start[0], start[1], randInt(18, 40));
        }
        // b) 上缘河: 1~2 条从地图上缘向南蜿蜒 (避开营区垂直投影), 放不出则换列重试
        const nRivers = randInt(1, 2);
        for (let k = 0; k < nRivers; k++) {
            let placed = 0;
            for (let attempt = 0; attempt < 4 && placed < 3; attempt++) {
                const c = randInt(10, W - 11);
                placed = flowRiver(0, c, randInt(20, 45));
            }
        }
        // c) 山脚河: 60% 概率 1 条从山地南缘低地出发的溪流 (示例: 山脚下的溪流)
        if (this.rand() < 0.6) {
            for (let attempt = 0; attempt < 60; attempt++) {
                const r = randInt(2, Math.floor(H * 0.6)), c = randInt(1, W - 2);
                if (this._terrainType[idx(r, c)] === 0 && this._terrainH[idx(r, c)] === 0 &&
                    this._terrainType[idx(r - 1, c)] === 1 && waterOk(r, c)) {
                    flowRiver(r, c, randInt(14, 30));
                    break;
                }
            }
        }

        // 水岸低地: 水域 4 邻的平原格下沉为低地 (示例: 河岸/湖岸的低地), 视觉上更自然
        for (let r = 0; r < H; r++) {
            for (let c = 0; c < W; c++) {
                if (this._terrainType[idx(r, c)] !== 2) continue;
                for (let d = 0; d < 4; d++) {
                    const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    const ni = idx(nr, nc);
                    if (this._terrainType[ni] === 0 && this._terrainH[ni] === 0) this._terrainH[ni] = -1;
                }
            }
        }

        // 大营 5x5 + 外圈铲平为平原 0
        for (const p of [1, 2]) {
            const cp = this.camps[p];
            for (let r = cp.row - 3; r <= cp.row + 3; r++) {
                for (let c = cp.col - 3; c <= cp.col + 3; c++) {
                    if (r >= 0 && r < H && c >= 0 && c < W) {
                        const i = idx(r, c);
                        this._terrainH[i] = 0;
                        this._terrainType[i] = 0;
                    }
                }
            }
        }

        // 次级营地占用格也铲平为平原 0 (先于 _placeSubCamps 无法操作, 这里统一处理)
        for (const p of [1, 2]) {
            for (const s of this.camps[p].subs) {
                for (const [sr, sc] of s.cells) {
                    const i = idx(sr, sc);
                    this._terrainH[i] = 0;
                    this._terrainType[i] = 0;
                }
            }
        }

        // 最终平滑: 双向钳制 — 削高 (降到邻格 +1, 山地削到 ≤0 退化为平原) +
        // 水域抬低 (水面升到邻格 -1, 升到 ≥0 退化为平原), 迭代至收敛 → 全图 8 邻高度差 ≤ 1
        for (let iter = 0; iter < 64; iter++) {
            let fixed = false;
            for (let r = 0; r < H; r++) {
                for (let c = 0; c < W; c++) {
                    const i = idx(r, c);
                    const h = this._terrainH[i];
                    for (let d = 0; d < 8; d++) {
                        const rr = r + DIRS[d][0], cc2 = c + DIRS[d][1];
                        if (rr < 0 || rr >= H || cc2 < 0 || cc2 >= W) continue;
                        const nh = this._terrainH[idx(rr, cc2)];
                        if (nh < h - 1) {
                            // 削高
                            const nh2 = nh + 1;
                            if (this._terrainType[i] === 1 && nh2 <= 0) this._terrainType[i] = 0;
                            this._terrainH[i] = nh2;
                            fixed = true;
                            break;
                        }
                        if (nh > h + 1 && this._terrainType[i] === 2) {
                            // 水域抬低 (平原/丘陵不做抬升, 避免与削高互相震荡)
                            const nh2 = nh - 1;
                            if (nh2 >= 0) { this._terrainH[i] = 0; this._terrainType[i] = 0; }
                            else this._terrainH[i] = nh2;
                            fixed = true;
                            break;
                        }
                    }
                }
            }
            if (!fixed) break;
        }

        // ★ 隘口地形: 悬崖化 + 开凿通道 (规则: 落差 ≥ 2 的地形单位无法通过)
        // 1) 悬崖化: 山团边缘山格整体抬高 → 与平原有 ≥2 落差 (不可通行悬崖),
        //    山体从"可翻越的慢速丘陵"变为"必须绕行或走隘口的屏障"
        // 2) 开凿: 悬崖化后按通过性 (8 向 |高度差| ≤ 1) 重新分区, 对孤立区域开凿 1 格宽通道
        //    (山口/渡口), 保证全图连通 — 通道即隘口 (AI 盾兵/城墙堵口的目标点)
        {
            const clusters = this._mountainClusters();
            let largest = null;
            for (const cl of clusters) if (!largest || cl.length > largest.length) largest = cl;
            for (const cluster of clusters) {
                // 最大山团必悬崖化 (保证每局都有高落差地形), 其余 60% 概率 (地貌多样)
                if (cluster !== largest && this.rand() >= 0.6) continue;
                for (const [r, c] of cluster) {
                    let edge = false;
                    for (let d = 0; d < 8; d++) {
                        const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                        if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                        if (this._terrainType[idx(nr, nc)] !== 1) { edge = true; break; }
                    }
                    if (edge && this._terrainH[idx(r, c)] < 3) this._terrainH[idx(r, c)]++;
                }
            }
            // 开凿通道至全图连通
            let regions = this._passableRegions();
            for (let iter = 0; iter < 12 && regions.length > 1; iter++) {
                regions.sort((a, b) => b.length - a.length);
                const main = regions[0];
                let merged = false;
                for (let i = 1; i < regions.length; i++) {
                    const reg = regions[i];
                    if (this._carvePass(main, reg)) merged = true;
                }
                regions = this._passableRegions();
                if (!merged) break;
            }
        }
    }

    // 山地连通簇 (8 向)
    _mountainClusters() {
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const N = H * W;
        const seen = new Int8Array(N);
        const out = [];
        for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
            const i = r * W + c;
            if (seen[i] || this._terrainType[i] !== 1) continue;
            const stack = [[r, c]]; seen[i] = 1;
            const cells = [];
            while (stack.length) {
                const [cr, cc] = stack.pop();
                cells.push([cr, cc]);
                for (let d = 0; d < 8; d++) {
                    const nr = cr + DIRS[d][0], nc = cc + DIRS[d][1];
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    const ni = nr * W + nc;
                    if (!seen[ni] && this._terrainType[ni] === 1) { seen[ni] = 1; stack.push([nr, nc]); }
                }
            }
            out.push(cells);
        }
        return out;
    }

    // 通过性分区: 8 向 |高度差| ≤ 1 的连通区域 (与移动规则一致)
    _passableRegions() {
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const N = H * W;
        const vis = new Int8Array(N);
        const out = [];
        for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
            const i = r * W + c;
            if (vis[i]) continue;
            const stack = [[r, c]]; vis[i] = 1;
            const cells = [];
            while (stack.length) {
                const [cr, cc] = stack.pop();
                cells.push([cr, cc]);
                const ch = this._terrainH[cr * W + cc];
                for (let d = 0; d < 8; d++) {
                    const nr = cr + DIRS[d][0], nc = cc + DIRS[d][1];
                    if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                    const ni = nr * W + nc;
                    if (vis[ni]) continue;
                    if (Math.abs(this._terrainH[ni] - ch) > 1) continue;
                    vis[ni] = 1; stack.push([nr, nc]);
                }
            }
            out.push(cells);
        }
        return out;
    }

    // 开凿 1 格宽通道: 从 main 区域最近格走到 reg 最近格, 每格高度钳到上一步 ±1
    // (山地削为山口 / 深水抬为浅水渡口 / 平原保持) — 通道两侧保持悬崖 (隘口)
    _carvePass(main, reg) {
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const s1 = main.length <= 500 ? main : main.filter(() => this.rand() < 0.35);
        const s2 = reg.length <= 300 ? reg : reg.filter(() => this.rand() < 0.35);
        let bd = 1e9, a = null, b = null;
        for (const [r1, c1] of s1) for (const [r2, c2] of s2) {
            const d = Math.abs(r1 - r2) + Math.abs(c1 - c2);
            if (d < bd) { bd = d; a = [r1, c1]; b = [r2, c2]; }
        }
        if (!a) return false;
        const setH = (r, c, h) => {
            const i = r * W + c;
            if (this._terrainType[i] === 2 && h < 0) {
                this._terrainH[i] = Math.max(-1, h);   // 水域: 浅水渡口 (与陆地差 ≤1 可过)
            } else {
                this._terrainH[i] = h;
                this._terrainType[i] = 0;              // 山地削为山口 / 水面填为平原
            }
        };
        let [cr, cc] = a;
        let prevH = this._terrainH[cr * W + cc];
        let guard = 0;
        while ((cr !== b[0] || cc !== b[1]) && guard++ < 500) {
            const i = cr * W + cc;
            const origH = this._terrainH[i];
            const h = Math.max(prevH - 1, Math.min(prevH + 1, origH));
            setH(cr, cc, h);
            prevH = this._terrainH[i];
            if (cr !== b[0]) cr += Math.sign(b[0] - cr);
            if (cc !== b[1]) cc += Math.sign(b[1] - cc);
        }
        const gi = b[0] * W + b[1];
        const gh = Math.max(prevH - 1, Math.min(prevH + 1, this._terrainH[gi]));
        setH(b[0], b[1], gh);
        return true;
    }

    // 隘口检测: 通过性图 (8 向 |高度差| ≤ 1) 的割点 (articulation points) — 1 格宽通道中的
    // 每一格都是割点; 地形静态 → 缓存一次。AI 盾兵/城墙部署目标。
    _chokepoints() {
        if (this._chokesCache) return this._chokesCache;
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const N = H * W;
        const disc = new Int32Array(N).fill(-1);
        const low = new Int32Array(N);
        const parent = new Int32Array(N).fill(-1);
        const isArt = new Int8Array(N);
        let timer = 0;
        const dfs = (u) => {
            disc[u] = low[u] = timer++;
            let children = 0;
            const r = (u / W) | 0, c = u % W;
            const h = this._terrainH[u];
            for (let d = 0; d < 8; d++) {
                const nr = r + DIRS[d][0], nc = c + DIRS[d][1];
                if (nr < 0 || nr >= H || nc < 0 || nc >= W) continue;
                const v = nr * W + nc;
                if (Math.abs(this._terrainH[v] - h) > 1) continue;
                if (disc[v] === -1) {
                    children++;
                    parent[v] = u;
                    dfs(v);
                    low[u] = Math.min(low[u], low[v]);
                    if (parent[u] === -1 ? children > 1 : low[v] >= disc[u]) isArt[u] = 1;
                } else if (v !== parent[u]) {
                    low[u] = Math.min(low[u], disc[v]);
                }
            }
        };
        for (let i = 0; i < N; i++) if (disc[i] === -1) dfs(i);
        const out = [];
        for (let i = 0; i < N; i++) if (isArt[i]) out.push({ row: (i / W) | 0, col: i % W });
        this._chokesCache = out;
        return out;
    }

    // 查询格地形 {type: 'plains'|'mountain'|'water', height}
    _terrainAt(r, c) {
        const i = r * this.R.GRID_W + c;
        return {
            type: this._terrainType[i] === 1 ? 'mountain' : this._terrainType[i] === 2 ? 'water' : 'plains',
            height: this._terrainH[i]
        };
    }

    // 攻营门槛机制 (规则): 需先攻陷 ≥1 个敌方前线营地才能伤害次级营地;
    // 需先攻陷 ≥1 个次级营地才能伤害大营。前线营地始终可打。
    _canDamage(p, t) {
        // t.player 可能是玩家编号 (测试/直接调用) 或营地对象 (_findTarget 传入)
        const enemy = typeof t.player === 'number' ? this.camps[t.player] : t.player;
        if (!enemy || !enemy.initSubs) return true;
        if (t.camp) {
            return enemy.subs.filter(s => s.kind === 'second').length < enemy.initSubs.second;
        }
        if (t.sub) {
            if (t.sub.kind !== 'second') return true;
            return enemy.subs.filter(s => s.kind === 'front').length < enemy.initSubs.front;
        }
        return true;
    }

    /* ───────────── 矿石点位 (规则二) ───────────── */
    // 对称布局: 左半随机 4 点, 镜像到右半 → 双方公平
    _placeOres() {
        const R = this.R;
        const placed = [];
        const half = Math.floor(R.ORE_DEPOSITS / 2);
        const W = R.GRID_W;
        // 避让: 大营 5x5 + 周边 2 格余量 (镜像格也要查, 防止镜像进敌方营区)
        const inMargin = (r, c) => {
            for (const p of [1, 2]) {
                const cp = this.camps[p];
                if (Math.abs(r - cp.row) <= 4 && Math.abs(c - cp.col) <= 2) return true;
            }
            return !!this._subAt(r, c);
        };
        // 矿格可放: 界内 + 平原 + 不挤他人 + 不在营区余量内 (金矿/铁矿共用)
        const freeSpot = (r, c) => {
            if (r < 0 || r >= R.GRID_H || c < 0 || c >= W) return false;
            if (placed.some(o => Math.abs(o.row - r) + Math.abs(o.col - c) < 4)) return false;
            if (inMargin(r, c)) return false;
            if (this._terrainAt(r, c).type !== 'plains') return false;
            return true;
        };
        let guard = 0;
        // 双矿物: 每个矿石点 → 1 金矿 + 1 铁矿 (1 矿石 = 金矿 1 + 铁矿 1)
        while (placed.length < half * 4 && guard++ < 8000) {
            const r = 1 + Math.floor(this.rand() * (R.GRID_H - 2));
            const c = 1 + Math.floor(this.rand() * (Math.floor(W / 2) - 2));   // 左半
            if (!freeSpot(r, c) || !freeSpot(r, W - 1 - c)) continue;
            // 铁矿: 金矿旁 (4 主向 + 2 格兜底), 镜像格也须可放
            let ir = -1, ic = -1;
            for (const [ar, ac] of [[r, c + 1], [r - 1, c], [r + 1, c], [r, c - 1], [r, c + 2], [r - 2, c], [r + 2, c], [r, c - 2]]) {
                if (freeSpot(ar, ac) && freeSpot(ar, W - 1 - ac)) { ir = ar; ic = ac; break; }
            }
            if (ir < 0) continue;
            // 归属: 距 P1 营 ≤15 → P1; 否则中立 (左半距 P2 营恒 >15)
            const d1 = this._distCamp(r, c, 1);
            const roll = this.rand();
            const owner = (roll < 0.6 && d1 <= R.ORE_ZONE) ? 1 : 0;
            if (owner === 0 && d1 <= R.ORE_ZONE) continue;   // 中立必须远离双方
            const mc = W - 1 - c;                            // 镜像列
            const mic = W - 1 - ic;
            placed.push({ id: placed.length + 1, kind: 'gold', row: r, col: c, owner });
            placed.push({ id: placed.length + 1, kind: 'gold', row: r, col: mc, owner: owner === 1 ? 2 : 0 });
            placed.push({ id: placed.length + 1, kind: 'iron', row: ir, col: ic, owner });
            placed.push({ id: placed.length + 1, kind: 'iron', row: ir, col: mic, owner: owner === 1 ? 2 : 0 });
        }
        this.ores = placed;
    }

    _inCamp(r, c, p) {
        const cp = this.camps[p], s = this.R.BASE_SIZE;
        return r >= cp.row - 2 && r <= cp.row + 2 && c >= cp.col - 2 && c <= cp.col + 2;
    }
    _distCamp(r, c, p) {
        const cp = this.camps[p];
        return Math.max(Math.abs(r - cp.row), Math.abs(c - cp.col));
    }
    _campEdgeFree(p, def) {
        // 大营 5x5 外一圈的空格; 大单位: 整个脚印格都须为空 (象兵 1x2 / 床弩 3x3)
        def = def || RTS_UNITS.civilian;
        const cp = this.camps[p];
        if (def.foot) {
            for (let ring = 1; ring <= 5; ring++) {
                for (let dr = -ring; dr <= ring; dr++) {
                    for (let dc = -ring; dc <= ring; dc++) {
                        if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
                        if (this._footprintFits(p, def, cp.row + dr, cp.col + dc)) return [cp.row + dr, cp.col + dc];
                    }
                }
            }
            return null;
        }
        for (let dr = 0; dr < 8; dr++) {
            const rr = cp.row + DIRS[dr][0] * (2 + 1), cc = cp.col + DIRS[dr][1] * (2 + 1);
            if (rr >= 0 && rr < this.R.GRID_H && cc >= 0 && cc < this.R.GRID_W && !this.cellBlocked(rr, cc, null)) {
                return [rr, cc];
            }
        }
        // 兜底: 绕圈找
        for (let r = cp.row - 3; r <= cp.row + 3; r++) for (let c = cp.col - 3; c <= cp.col + 3; c++) {
            if (r >= 0 && r < this.R.GRID_H && c >= 0 && c < this.R.GRID_W && !this.cellBlocked(r, c, null)) return [r, c];
        }
        return null;
    }

    // 大单位出生位: 脚印格全部为空 (不压营地/矿石/次级营地/墙/单位, 不出界)
    _footprintFits(p, def, row, col) {
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const cells = this._footCellsAt(row, col, p === 1 ? 2 : 6, def);
        for (const [r, c] of cells) {
            if (r < 0 || r >= H || c < 0 || c >= W) return false;
            if (this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) return false;
            if (this._subAt(r, c)) return false;
            if (this.ores.some(o => o.row === r && o.col === c)) return false;
            if (this._occAt(r, c) !== 0) return false;
        }
        return true;
    }

    /* ───────────── 城墙 (4x1, 生命 64, 仅民夫放置; 敌不可穿, 友可穿) ───────────── */
    placeWall(player, row, col, horizontal) {
        const R = this.R;
        if (this.over) return { ok: false, err: '游戏已结束' };
        const civ = this.units.find(u => !u.dead && u.player === player && u.def.cls === 'civilian' && u.row === row && u.col === col);
        if (!civ) return { ok: false, err: '需要民夫站在起点格才能放置城墙' };
        const cells = [];
        for (let i = 0; i < 4; i++) {
            const r = horizontal ? row : row + i;
            const c = horizontal ? col + i : col;
            if (r < 1 || r >= R.GRID_H - 1 || c < 1 || c >= R.GRID_W - 1) return { ok: false, err: '超出地图边界' };
            if (this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) return { ok: false, err: '不能压大营' };
            if (this.ores.some(o => o.row === r && o.col === c)) return { ok: false, err: '不能压矿石' };
            if (this._subAt(r, c)) return { ok: false, err: '不能压次级营地' };
            if (this._towerAt(r, c)) return { ok: false, err: '不能压箭塔' };
            if (r === row && c === col) continue;   // 起点格由放置民夫占据, 放行
            const v = this._occAt(r, c);
            if (v !== 0) return { ok: false, err: '格已被占用' };
            cells.push([r, c]);
        }
        cells.push([row, col]);
        const w = { id: 'w' + (this._wallSeq = (this._wallSeq || 0) + 1), player, row, col, horizontal, hp: 64, maxHp: 64, cells };
        this.walls.push(w);
        this._occDirty = true;
        this._log(player, `🧱 城墙建成 ${horizontal ? '横向' : '纵向'} @(${row},${col})`);
        return { ok: true, wall: w };
    }

    // 派民夫筑墙: 民夫走到起点格后自动放置 (AI/玩家友好接口)
    orderBuildWall(player, row, col, horizontal) {
        const R = this.R;
        if (this.over) return { ok: false, err: '游戏已结束' };
        // 先校验 4 格合法 (起点格除外, 民夫还没到)
        for (let i = 0; i < 4; i++) {
            const r = horizontal ? row : row + i;
            const c = horizontal ? col + i : col;
            if (r < 1 || r >= R.GRID_H - 1 || c < 1 || c >= R.GRID_W - 1) return { ok: false, err: '超出地图边界' };
            if (this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) return { ok: false, err: '不能压大营' };
            if (this.ores.some(o => o.row === r && o.col === c)) return { ok: false, err: '不能压矿石' };
            if (this._subAt(r, c)) return { ok: false, err: '不能压次级营地' };
            if (this._towerAt(r, c)) return { ok: false, err: '不能压箭塔' };
            if (r === row && c === col) continue;
            const v = this._occAt(r, c);
            if (v !== 0) return { ok: false, err: '格已被占用' };
        }
        // 空闲民夫 (优先); 无空闲 → 征用采矿民夫 (筑墙优先于采矿, 修复: 民夫永不停歇 → 筑墙必然失败)
        let civ = this.units.find(u => !u.dead && u.player === player && u.def.cls === 'civilian' && !u.def.noMine && !u.mining && u.state === 'idle' && !u._buildWall);
        if (!civ) {
            civ = this.units.find(u => !u.dead && u.player === player && u.def.cls === 'civilian' && !u.def.noMine && !u._buildWall);
        }
        if (!civ) return { ok: false, err: '无空闲民夫' };
        civ._buildWall = { row, col, horizontal };
        if (civ.mining || civ.state === 'moving') { civ.mining = null; civ.state = 'idle'; }   // 中断采矿/赶路, 立即接受筑墙指令
        const r = this.issueOrder(player, [civ.id], row, col, 'line');
        if (!r.ok) { civ._buildWall = null; return r; }
        this._log(player, `民夫前往筑墙 @(${row},${col})`);
        return { ok: true };
    }

    /* ───────────── 箭塔 (2x2, 生命 32, 价格 12 金, 仅民夫放置) ───────────── */
    // 弓手/弩手入内后自动变为类似床弩的全向贯穿射线 (射程 -2); 敌不可入可拆, 友方可入
    placeTower(player, row, col) {
        const R = this.R;
        if (this.over) return { ok: false, err: '游戏已结束' };
        const civ = this.units.find(u => !u.dead && u.player === player && u.def.cls === 'civilian' && u.row === row && u.col === col);
        if (!civ) return { ok: false, err: '需要民夫站在锚点格才能放置箭塔' };
        const cells = [];
        for (let dr = 0; dr < 2; dr++) {
            for (let dc = 0; dc < 2; dc++) {
                const r = row + dr, c = col + dc;
                if (r < 1 || r >= R.GRID_H - 1 || c < 1 || c >= R.GRID_W - 1) return { ok: false, err: '超出地图边界' };
                if (this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) return { ok: false, err: '不能压大营' };
                if (this.ores.some(o => o.row === r && o.col === c)) return { ok: false, err: '不能压矿石' };
                if (this._subAt(r, c)) return { ok: false, err: '不能压次级营地' };
                if (this._wallAt(r, c)) return { ok: false, err: '不能压城墙' };
                if (this._towerAt(r, c)) return { ok: false, err: '不能压箭塔' };
                if (r === row && c === col) continue;   // 锚点格由放置民夫占据, 放行
                const v = this._occAt(r, c);
                if (v !== 0) return { ok: false, err: '格已被占用' };
                cells.push([r, c]);
            }
        }
        cells.push([row, col]);
        const pl = this.players[player];
        if (pl.gold < RTS_TOWER.price) return { ok: false, err: '金币不足 (需 12 金)' };
        pl.gold -= RTS_TOWER.price;
        const tw = { id: 'tw' + (this._towerSeq = (this._towerSeq || 0) + 1), player, row, col, hp: RTS_TOWER.hp, maxHp: RTS_TOWER.hp, cells };
        this.towers.push(tw);
        this._occDirty = true;
        this._log(player, `🗼 箭塔建成 @(${row},${col})`);
        return { ok: true, tower: tw };
    }

    // 派民夫建塔: 民夫走到锚点格后自动放置 (AI/玩家友好接口)
    orderBuildTower(player, row, col) {
        const R = this.R;
        if (this.over) return { ok: false, err: '游戏已结束' };
        if (this.players[player].gold < RTS_TOWER.price) return { ok: false, err: '金币不足 (需 12 金)' };
        // 先校验 2x2 格合法 (锚点格除外, 民夫还没到)
        for (let dr = 0; dr < 2; dr++) {
            for (let dc = 0; dc < 2; dc++) {
                const r = row + dr, c = col + dc;
                if (r < 1 || r >= R.GRID_H - 1 || c < 1 || c >= R.GRID_W - 1) return { ok: false, err: '超出地图边界' };
                if (this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) return { ok: false, err: '不能压大营' };
                if (this.ores.some(o => o.row === r && o.col === c)) return { ok: false, err: '不能压矿石' };
                if (this._subAt(r, c)) return { ok: false, err: '不能压次级营地' };
                if (this._wallAt(r, c)) return { ok: false, err: '不能压城墙' };
                if (this._towerAt(r, c)) return { ok: false, err: '不能压箭塔' };
                if (r === row && c === col) continue;
                const v = this._occAt(r, c);
                if (v !== 0) return { ok: false, err: '格已被占用' };
            }
        }
        // 空闲民夫 (优先); 无空闲 → 征用采矿民夫 (建塔优先于采矿)
        let civ = this.units.find(u => !u.dead && u.player === player && u.def.cls === 'civilian' && !u.def.noMine && !u.mining && u.state === 'idle' && !u._buildWall && !u._buildTower);
        if (!civ) {
            civ = this.units.find(u => !u.dead && u.player === player && u.def.cls === 'civilian' && !u.def.noMine && !u._buildWall && !u._buildTower);
        }
        if (!civ) return { ok: false, err: '无空闲民夫' };
        civ._buildTower = { row, col };
        if (civ.mining || civ.state === 'moving') { civ.mining = null; civ.state = 'idle'; }
        const r = this.issueOrder(player, [civ.id], row, col, 'line');
        if (!r.ok) { civ._buildTower = null; return r; }
        this._log(player, `民夫前往建塔 @(${row},${col})`);
        return { ok: true };
    }

    /* ───────────── 占用查询 (占用网格 O(1)) ───────────── */
    // 0空 1=P1单位 2=P2单位 3=P1墙 4=P2墙 5=大营/矿石 6=箭塔 7/8=P1/P2 立盾盾牌防御区
    _rebuildOcc() {
        const R = this.R, W = R.GRID_W;
        if (!this._occGrid || this._occGrid.length !== R.GRID_H * W) this._occGrid = new Int8Array(R.GRID_H * W);
        this._occGrid.fill(0);
        const set = (r, c, v) => { if (r >= 0 && r < R.GRID_H && c >= 0 && c < W) this._occGrid[r * W + c] = v; };
        for (const p of [1, 2]) {
            const cp = this.camps[p];
            for (let r = cp.row - 2; r <= cp.row + 2; r++) for (let c = cp.col - 2; c <= cp.col + 2; c++) set(r, c, 5);
        }
        for (const o of this.ores) set(o.row, o.col, 5);
        for (const p of [1, 2]) for (const s of this.camps[p].subs) for (const [r, c] of s.cells) set(r, c, 5);
        for (const w of this.walls) for (const [r, c] of w.cells) set(r, c, w.player === 1 ? 3 : 4);
        for (const tw of this.towers) for (const [r, c] of tw.cells) set(r, c, 6);   // 6 = 箭塔
        this._occUnit = new Map();
        for (const u of this.units) {
            if (u.dead) continue;
            for (const [r, c] of this._footCells(u)) {
                set(r, c, u.player);
                this._occUnit.set(r * 1000 + c, u);
            }
        }
        // 立盾盾牌防御区 (自身 + 垂直两翼): 敌方不可通过/停留, 己方可入 (躲在盾后) —
        // 不覆盖已有占用 (单位/墙/营地优先), 盾兵本体格仍是 1/2
        for (const sb of this.units) {
            if (sb.dead || sb.type !== 'shield_bearer' || sb.shieldMode !== 'erected') continue;
            for (const [r, c] of this._shieldCells(sb)) {
                // 必须走 set()：盾兵站在地图边缘时保护格会越界（曾把远端格误锁）
                const i = r * W + c;
                if (r < 0 || r >= R.GRID_H || c < 0 || c >= W) continue;
                if (this._occGrid[i] !== 0) continue;   // 已有占用 (含盾兵自身格) 不覆盖
                set(r, c, sb.player === 1 ? 7 : 8);
            }
        }
        this._occDirty = false;
    }

    _occAt(r, c) {
        if (this._occDirty) this._rebuildOcc();
        const W = this.R.GRID_W;
        return this._occGrid[r * W + c];
    }

    /* ───────────── 多格占位 (主游戏移植: 象兵 1x2 / 床弩 3x3) ───────────── */
    // 床弩: 锚点=3x3 中心 (ballista_manager.calculateOccupiedCells); 象兵: 锚点+朝向格 (elephant_warrior_manager.calculateOccupiedCells)
    _footCellsAt(row, col, dir, def) {
        if (def.foot === 3) {
            const cells = [];
            for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) cells.push([row + dr, col + dc]);
            return cells;
        }
        if (def.foot === 2) {
            const v = DIRS[dir % 8];
            return [[row, col], [row + v[0], col + v[1]]];
        }
        return [[row, col]];
    }

    // 单位当前脚印格 (移动动画期间用 fromDir — 朝向在 _startStep 已更新, 脚印须按出发朝向算)
    _footCells(u) {
        const dir = (u.state === 'moving' && u.fromDir !== undefined) ? u.fromDir : u.dir;
        return this._footCellsAt(u.row, u.col, dir, u.def);
    }

    // 占用格 → 单位本体 (大单位: 任一脚印格都能查到)
    _unitAt(r, c) {
        if (r < 0 || r >= this.R.GRID_H || c < 0 || c >= this.R.GRID_W) return null;
        if (this._occDirty) this._rebuildOcc();
        return this._occUnit.get(r * 1000 + c) || null;
    }

    _wallAt(r, c) {
        for (const w of this.walls) if (w.cells.some(([wr, wc]) => wr === r && wc === c)) return w;
        return null;
    }

    _towerAt(r, c) {
        for (const tw of this.towers) if (tw.cells.some(([tr, tc]) => tr === r && tc === c)) return tw;
        return null;
    }

    // 驻军判定: 弓手/弩手站在己方箭塔格上 → 返回箭塔 (规则: 入内变灵活射击)
    _garrisonTower(u) {
        if (!u || u.dead) return null;
        if (u.type !== 'archer' && u.type !== 'crossbowman') return null;
        const tw = this._towerAt(u.row, u.col);
        return (tw && tw.player === u.player) ? tw : null;
    }

    /* ───────────── 移动软预订 (修复: 多单位抢同一格 / 动画乱飘) ─────────────
     * 动画期间单位算在原格 (硬占用), 但它的"目标格"对其他单位不可见 →
     * 两个单位同时走向同一格, 到点后双双失败/弹回 (乱飘)。
     * 每帧重建预订表: moving 单位的目标格对其他单位的寻路/落脚/到点判定视为占用;
     * 预订者到达 (或取消) 后预订自然消失, 无需显式释放。
     */
    _rebuildResv() {
        const R = this.R, W = R.GRID_W;
        if (!this._resvGrid || this._resvGrid.length !== R.GRID_H * W) this._resvGrid = new Int8Array(R.GRID_H * W);
        this._resvGrid.fill(0);
        if (this.R.COLLISION_MODE === 2) {
            // V2 优先级: 同一格被多个单位预订 → 只保留最早指令 (优先级最高) 者的预订,
            // 低优先级立即绕行, 到点不撞车; 优先级 = 指令序号 (issueOrder 时递增)
            const best = new Int16Array(this._resvGrid.length).fill(0x7fff);
            for (const u of this.units) {
                if (u.dead || u.state !== 'moving') continue;
                if (u.order && u.order.engage) continue;   // 迎击单位不预订
                const i = u.toRow * W + u.toCol;
                if (i >= 0 && i < this._resvGrid.length) {
                    const prio = (u.order && u.order.prio) || 0;
                    if (prio < best[i]) best[i] = prio;
                }
            }
            for (const u of this.units) {
                if (u.dead || u.state !== 'moving') continue;
                if (u.order && u.order.engage) continue;
                const i = u.toRow * W + u.toCol;
                if (i >= 0 && i < this._resvGrid.length) {
                    const prio = (u.order && u.order.prio) || 0;
                    if (prio === best[i]) this._resvGrid[i] = 1;
                }
            }
            return;
        }
        // V1 穿越: 全部计数 (预订只用于最终落位互斥, 过路可穿)
        for (const u of this.units) {
            if (u.dead || u.state !== 'moving') continue;
            if (u.order && u.order.engage) continue;   // 迎击单位不预订: 战斗逼近不相让 (否则双方互让绕圈死循环)
            const i = u.toRow * W + u.toCol;
            if (i >= 0 && i < this._resvGrid.length) this._resvGrid[i]++;
        }
    }

    // 软占用查询: 自身预订的格放行 (仅当该格没有其他预订者)
    _resvAt(r, c, ignoreU) {
        if (!this._resvGrid) return false;
        const W = this.R.GRID_W;
        let n = this._resvGrid[r * W + c];
        if (n <= 0) return false;
        if (ignoreU && ignoreU.state === 'moving' && ignoreU.toRow === r && ignoreU.toCol === c) n--;
        return n > 0;
    }

    // 单位占其"当前逻辑格"(移动动画期间 = 起始格); 城墙: 敌方不可穿, 友方可穿
    cellBlocked(r, c, ignoreUnit) {
        const R = this.R;
        if (r < 0 || r >= R.GRID_H || c < 0 || c >= R.GRID_W) return true;
        // 营地产出占格 (等待中的单位): 对所有人封闭 (含己方)
        if (this._prodResv.has(r * 1000 + c)) return true;
        const v = this._occAt(r, c);
        if (v === 0) return false;
        if (v === 1 || v === 2) {
            if (ignoreUnit) {
                // 自身占用格 (大单位: 全部脚印格放行)
                const cells = this._footCells(ignoreUnit);
                if (cells.some(([fr, fc]) => fr === r && fc === c)) return false;
                // 碰撞模式 1 (穿越): 友方单位可通过 (最终落位仍互斥, _canOccupy 保证)
                if (this.R.COLLISION_MODE === 1) {
                    const occ = this._occUnit.get(r * 1000 + c);
                    if (occ && occ.player === ignoreUnit.player) return false;
                }
            }
            return true;
        }
        if (v === 3 || v === 4) {
            if (ignoreUnit && ignoreUnit.player === (v === 3 ? 1 : 2)) return false;  // 友方穿墙
            return true;
        }
        if (v === 5) {
            // 大营/次级营地: 己方可穿 (修复: 我方单位无法进入我方营地), 敌方/矿石不可
            if (ignoreUnit && (this._inCamp(r, c, ignoreUnit.player) || (this._subAt(r, c) || {}).p === ignoreUnit.player)) return false;
            return true;
        }
        if (v === 6) {
            // 箭塔: 己方可入 (弓手/弩手驻军), 敌方不可入 (敌可拆)
            const tw = this._towerAt(r, c);
            if (ignoreUnit && tw && tw.player === ignoreUnit.player) return false;
            return true;
        }
        if (v === 7 || v === 8) {
            // 立盾盾牌防御区: 己方可过/可驻 (躲盾后), 敌方不可通过 (规则: 盾牌防御位置敌方不可通行)
            if (ignoreUnit && ignoreUnit.player === (v === 7 ? 1 : 2)) return false;
            return true;
        }
        return true;
    }

    _countUnits(p) {
        let n = 0;
        for (const u of this.units) if (u.player === p) n++;
        return n;
    }

    /* ───────────── 招募 (规则三: 价格; 次级营地分流) ───────────── */
    // 默认从主大营招募; 指定次级营地用 recruitAt
    recruit(player, type) {
        return this.recruitAt(player, type, 'main');
    }

    // 指定营地招募: campId = 'main' | 次级营地 id ('p:front1' 等)
    // 前线营地: 仅剑兵/长矛兵; 次前线营地: 除骑士/象兵/轻骑兵/床弩外全部
    recruitAt(player, type, campId) {
        const def = RTS_UNITS[type];
        if (!def) return { ok: false, err: '未知单位' };
        const R = this.R;
        if (this.over) return { ok: false, err: '游戏已结束' };
        const pl = this.players[player];
        if (pl.gold < def.price[0] || pl.ore < def.price[1]) return { ok: false, err: '资源不足' };
        // 上限: 象兵≤2 床弩≤3 骑士/魔法师/轻骑兵/治疗师≤24
        const elite = ['knight', 'mage', 'cavalry', 'healer'];
        let nBall = 0, nEle = 0, nElite = 0;
        for (const u of this.units) if (u.player === player) {
            if (u.type === 'ballista') nBall++;
            if (u.type === 'elephant_warrior') nEle++;
            if (elite.includes(u.type)) nElite++;
        }
        if (type === 'ballista' && nBall >= R.LIMITS.ballista) return { ok: false, err: '床弩已达上限' };
        if (type === 'elephant_warrior' && nEle >= R.LIMITS.elephant_warrior) return { ok: false, err: '象兵已达上限' };
        if (elite.includes(type) && nElite >= R.LIMITS.elite_total) return { ok: false, err: '精英单位已达上限' };
        // 人口上限含产出队列: 40 = 在场 + 产出中 (否则产出完成时超过 40 → AI 永远卡在满员状态)
        let inProd = 0;
        for (const p of this.production) if (p.player === player) inProd++;
        if (this._countUnits(player) + inProd >= 40) return { ok: false, err: '单位数量已达上限' };
        // 骑士学徒: 必须在场上有骑士 (含产出队列中的) 才能招募 (needsKnight)
        if (type === 'knight_apprentice') {
            const hasKnight = this.units.some(u => !u.dead && u.player === player && u.type === 'knight') ||
                this.production.some(p => p.player === player && p.type === 'knight');
            if (!hasKnight) return { ok: false, err: '场上无骑士, 不能招募学徒' };
        }
        // 营地校验
        let sub = null;
        if (campId !== 'main') {
            sub = this.camps[player].subs.find(s => s.id === campId);
            if (!sub) return { ok: false, err: '营地不存在' };
            if (sub.hp <= 0) return { ok: false, err: '营地已被摧毁' };
            const rec = RTS_CAMPS[sub.kind].recruits;
            if (rec ? !rec.includes(type) : RTS_CAMP_BANNED.includes(type)) return { ok: false, err: '该营地不能招募此单位' };
        }
        // ★ 营地格子槽: 单位只能在营地所在格子内部出现 (废除边缘出生)
        // 槽位 = 营地占地格数: 前线营地 4 格 = 4 槽; 次前线营地 5 槽; 大营 25 槽
        // 象兵占 2 格 / 床弩占 9 格 (仅大营可招); 等待产出期间占格, 计时结束在营地内生成
        const spot = this._campSlotFree(player, sub, def);
        if (!spot) return { ok: false, err: '营地已满' };
        pl.gold -= def.price[0];
        pl.ore -= def.price[1];
        const where = sub ? sub.name : '大营';
        const prodTime = def.prod || 0;
        if (prodTime > 0) {
            const entry = { player, type, campId, anchor: spot.anchor, cells: spot.cells, timer: prodTime, total: prodTime, slots: spot.cells.length };
            this.production.push(entry);
            for (const [r, c] of spot.cells) this._prodResv.set(r * 1000 + c, entry);
            this._log(player, `开始招募 ${def.name} [${where}] (产出 ${prodTime}s, 占 ${entry.slots} 格) 花费 ${def.price[0]}金${def.price[1] ? def.price[1] + '矿' : ''}`);
        } else {
            const u = this._spawn(player, type, spot.anchor[0], spot.anchor[1]);
            this.stats[player].recruited++;
            this._log(player, `招募 ${def.name} @(${u.row},${u.col}) [${where}] 花费 ${def.price[0]}金${def.price[1] ? def.price[1] + '矿' : ''}`);
        }
        return { ok: true };
    }

    // 营地内部落位: 在营地占地格内找单位脚印全部可放的锚点 (确定性顺序)
    // 返回 { cells: [[r,c],...] } — 等待产出占格 / 出生格
    _campSlotFree(player, sub, def) {
        const cells = sub ? sub.cells : (() => {
            const cp = this.camps[player];
            const out = [];
            for (let r = cp.row - 2; r <= cp.row + 2; r++) for (let c = cp.col - 2; c <= cp.col + 2; c++) out.push([r, c]);
            return out;
        })();
        const campSet = new Set(cells.map(([r, c]) => r * 1000 + c));
        const spawnDir = player === 1 ? 2 : 6;   // 与 _spawn 的出生朝向一致 (大单位脚印按此旋转)
        const foot = def.foot ? this._footCellsAt(0, 0, spawnDir, def) : [[0, 0]];
        const ordered = cells.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        for (const [r, c] of ordered) {
            const fcells = foot.map(([dr, dc]) => [r + dr, c + dc]);
            let ok = true;
            for (const [fr, fc] of fcells) {
                if (!campSet.has(fr * 1000 + fc)) { ok = false; break; }   // 脚印须全在营地内
                if (this._prodResv.has(fr * 1000 + fc)) { ok = false; break; }   // 产出占格
                if (this._unitAt(fr, fc)) { ok = false; break; }   // 已有单位 (含移动中停在原格)
            }
            if (ok) return { anchor: [r, c], cells: fcells };
        }
        return null;
    }

    // 产出计时结束: 在保留格生成单位; 营地被摧毁 → 退还资源
    _finishProduction(prod) {
        let alive = true;
        if (prod.campId === 'main') {
            alive = this.camps[prod.player].hp > 0;
        } else {
            const sub = this.camps[prod.player].subs.find(s => s.id === prod.campId);
            alive = !!sub && sub.hp > 0;
        }
        const def = RTS_UNITS[prod.type];
        if (!alive) {
            this.players[prod.player].gold += def.price[0];
            this.players[prod.player].ore += def.price[1];
            this._log(prod.player, `营地被摧毁, 退还 ${def.name} 资源 (${def.price[0]}金${def.price[1] ? def.price[1] + '矿' : ''})`);
            this._removeProduction(prod);
            return;
        }
        // 床弩/象兵: cells[0] 是脚印左上角, 生成须用锚点 (床弩锚点 = 3x3 中心)
        const u = this._spawn(prod.player, prod.type, prod.anchor[0], prod.anchor[1]);
        this.stats[prod.player].recruited++;
        this._log(prod.player, `🛠 ${def.name} 训练完成 @(${u.row},${u.col})`);
        this._removeProduction(prod);
    }

    _removeProduction(prod) {
        const i = this.production.indexOf(prod);
        if (i >= 0) this.production.splice(i, 1);
        for (const [r, c] of prod.cells) this._prodResv.delete(r * 1000 + c);
    }

    // 次级营地周边第一个空位 (ring 8 向; 大单位脚印须全部为空)
    _subEdgeFree(player, cells, def) {
        def = def || RTS_UNITS.civilian;
        const seen = new Set();
        for (const [r, c] of cells) {
            for (const [dr, dc] of DIRS) {
                const rr = r + dr, cc = c + dc;
                const k = rr * 1000 + cc;
                if (seen.has(k)) continue;
                seen.add(k);
                if (def.foot) {
                    if (this._footprintFits(player, def, rr, cc)) return [rr, cc];
                    continue;
                }
                if (rr >= 0 && rr < this.R.GRID_H && cc >= 0 && cc < this.R.GRID_W &&
                    !this._subAt(rr, cc) && !this._inCamp(rr, cc, 1) && !this._inCamp(rr, cc, 2) &&
                    !this.cellBlocked(rr, cc, null)) return [rr, cc];
            }
        }
        return null;
    }

    _spawn(player, type, row, col) {
        const def = RTS_UNITS[type];
        const u = {
            id: this.nextId++, player, type, row, col,
            hp: def.hp, maxHp: def.hp,
            armorDur: def.armor ? def.armor[1] : 0,
            dir: player === 1 ? 2 : 6,       // P1 朝东, P2 朝西
            state: 'idle',                    // idle|moving|mining|attacking|reloading
            cool: 0,                          // 攻击冷却剩余
            reloadT: 0,                       // 装填剩余
            animT: 0, animDur: 0, fromRow: 0, fromCol: 0, toRow: 0, toCol: 0,
            height: this._terrainAt(row, col).height,   // 单位自身高度 = 所在格高度
            order: null,                      // {targetR,targetC,formation,path:[...]}
            mining: null,                     // {oreId, phase:'toOre'|'wait'|'toCamp', timer}
            attackCount: 0,                   // 远程矿石计数
            formation: null,                  // 阵型 {kind, fid, role}
            shieldMode: 'raised',             // 盾兵: raised|erected(立盾)|broken
            shield: null,                     // 立盾时 {health,maxHealth,armor}
            shieldBroken: false,
            dead: false,
            engagePath: null,                 // 迎击路径
            big: !!def.foot,                  // 多格占位 (主游戏: 象兵 1x2 / 床弩 3x3)
            meleeCool: 0,                     // 象兵近战独立冷却 (主游戏: 每回合近战+远程各一次)
            fromDir: undefined,               // 移动出发朝向 (动画期间脚印按此计算)
            def
        };
        if (def.foot) u.dir = player === 1 ? 2 : 6;   // 大单位出生面朝敌方半场
        this.units.push(u);
        this._occDirty = true;
        return u;
    }

    /* ───────────── 单位查询 ───────────── */
    _unitsByPlayer(p) { return this.units.filter(u => u.player === p && !u.dead); }
    _enemies(p) { return this.units.filter(u => u.player !== p && !u.dead); }
    _dist(a, b) { return Math.hypot(a.row - b.row, a.col - b.col); }
    _cellOf(u) { return u.state === 'moving' ? [u.fromRow, u.fromCol] : [u.row, u.col]; }

    // 共享阵型规则（formations/formation_rules.js）—— 所有模式唯一的阵型实现
    _sharedFormation(u) {
        if (!u || !u.formation) return null;
        const f = this.formations.get(u.formation.fid);
        return f && f.descriptor ? f.descriptor : null;
    }

    _relCells(u, cells) {
        // 刚性行军时阵型会保留数帧，描述符存的是成阵时的世界坐标。
        // 以领队实际位移平移攻击格，不能向成阵前的旧位置出击。
        const f = u.formation && this.formations.get(u.formation.fid);
        const lead = f && f.origin && f.descriptor.members.find(m => m.id === f.leaderId);
        const dr = lead ? lead.row - f.origin.row : 0;
        const dc = lead ? lead.col - f.origin.col : 0;
        return (cells || []).map(c => [c.row + dr - u.row, c.col + dc - u.col]);
    }

    // 找一个可攻击的敌方目标: 近战=相邻单位/大营/城墙; 远程=主方向射线最近 (规则集 §10)
    // 近战攻击形状 (世界格偏移): 以单位/阵型方向为前方基准 (规则: 只能攻击自己前方)
    // 返回: 形状格数组 / 'pair'(民夫传统阵型→2x2空位) / null(无攻击形状, 如未成阵的民夫/长矛兵)
    meleeCells(u) {
        const def = u.def;
        const v = dirVec(u.dir);
        // 盾兵: 不能攻击 (只掩护)
        if (def.noAttack) return null;
        // 破甲锥手: 固有规则 (本体 armor_destroyer_manager getAttackPositions) — 仅 4 主向可攻击,
        // 攻击自身左/右各 1 格 (垂直两翼, 不含正前方); 斜向朝向无攻击形状
        if (u.type === 'armor_destroyer') {
            if (u.dir % 2 === 1) return null;
            return def.meleeCells.map(c => this._formWorld(v, c));
        }
        // 共享阵型规则：传统阵=空位攻击；楔形/长矛=阵型攻击格；骑士矢型=各成员 T3
        const sf = this._sharedFormation(u);
        if (sf) {
            if (sf.kind.endsWith('_traditional')) {
                return (u.formation && u.formation.role === 'leader') ? 'pair' : null;
            }
            if (sf.kind === 'strong_civilian_wedge') {
                return (u.formation && u.formation.role === 'leader') ? this._relCells(u, sf.formationAttackCells) : null;
            }
            if (sf.kind === 'knight_charge') {
                const own = (sf.unitAttackRanges && sf.unitAttackRanges[u.id]) || sf.attackCells;
                return this._relCells(u, own);
            }
            if (sf.kind === 'spearman_wedge' || sf.kind === 'spearman_wedge_diagonal' || sf.kind === 'axe_wedge') {
                return this._relCells(u, sf.attackCells);
            }
            if (sf.kind === 'snake') return null;
        }
        // 民夫类: 仅传统阵型可攻击, 攻击 2x2 框的两个空位
        if (def.cls === 'civilian') {
            return (u.formation && u.formation.kind === 'pair') ? 'pair' : null;
        }
        // 剑兵: 仅传统阵型 (剑兵+剑兵对角 2x2) 可攻击, 攻击 2x2 框的两个空位 (本体 sword_traditional 移植)
        if (u.type === 'sword_warrior') {
            return (u.formation && u.formation.kind === 'pair') ? 'pair' : null;
        }
        // 长矛兵: 仅楔形阵可攻击 — 阵型前方格 (正向 3~4 格 / 对角 2~3 格, 全成员);
        // 未成阵无攻击形状 (formationOnly): 长矛需成阵才有战力, 靠楔形 3~4 格射程在战斧兵
        // 近身前先手拒止 (长矛不灵活但威力大, 未成阵单兵不能攻击)
        if (u.type === 'spearman') {
            if (!(u.formation && u.formation.kind === 'spearman_wedge')) return null;
            return this._formationFrontCells(u);
        }
        // 楔形阵形状优先 (战斧兵/健壮民夫: 阵型方向前方 1~2 格, 全成员)
        if (u.formation && u.formation.kind === 'wedge' && def.formCells) return this._formationFrontCells(u);
        // 单位自身形状 (骑士/学徒 T3, 轻骑兵 T; 默认前方 1 格)
        if (def.attackCells) return def.attackCells.map(c => this._formWorld(v, c));
        if (def.meleeCells) return def.meleeCells.map(c => this._formWorld(v, c));
        return [v];
    }

    // 楔形阵成员前方攻击格 (世界偏移, 相对调用单位 u):
    // 每个成员沿阵型方向 (f.facing) 前方 dists 格 — 本体 axe/spearman_manager 移植 (全成员攻击)
    // 战斧/健壮民夫楔形: 前方 1~2 格; 长矛兵楔形: 正向 3~4 格 / 对角 2~3 格 (阵型效用表)
    _formationFrontCells(u) {
        const sf = this._sharedFormation(u);
        if (sf) {
            const cells = sf.attackMode === 'formation'
                ? sf.formationAttackCells
                : ((sf.unitAttackRanges && sf.unitAttackRanges[u.id]) || sf.attackCells);
            return this._relCells(u, cells);
        }
        const f = this.formations.get(u.formation.fid);
        if (!f) return [];
        const fv = dirVec(f.facing);
        const dists = u.formation.kind === 'spearman_wedge' ? (f.diagonal ? [2, 3] : [3, 4]) : [1, 2];
        const cells = [];
        for (const mid of [f.leaderId, ...f.memberIds]) {
            const m = this.units.find(x => x.id === mid && !x.dead);
            if (!m) continue;
            for (const d of dists) {
                cells.push([m.row - u.row + fv[0] * d, m.col - u.col + fv[1] * d]);
            }
        }
        const seen = new Set();
        return cells.filter(([r, c]) => {
            const k = r * 1000 + c;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
        });
    }

    // 传统阵攻击格 (世界坐标):
    // - 剑兵: 本体 sword_traditional getAttackPositions 移植 — 2x2 对角框两端外侧各 2x2 区域 (≤8 格, 重叠去重)
    // - 民夫: RTS 设计 — 2x2 框内另外两个空位
    pairGapCells(u) {
        if (!u.formation) return null;   // 未成阵 (如被水域/死亡解散) — 无攻击区域
        const sf = this._sharedFormation(u);
        if (sf && (sf.kind.endsWith('_traditional'))) {
            return this._relCells(u, sf.formationAttackCells).map(([dr, dc]) => [u.row + dr, u.col + dc]);
        }
        const f = this.formations.get(u.formation.fid);
        if (!f) return null;
        let other = null;
        for (const mid of f.memberIds) {
            other = this.units.find(x => x.id === mid && !x.dead);
            if (other) break;
        }
        if (!other) return null;
        if (u.type === 'sword_warrior') {
            // 本体: 以每个剑兵为基, 先朝框外方向 (right/left × up/down) 走 1 格, 再各扩展 2x2 区域
            const cells = [];
            const add = (br, bc, d1, d2) => {
                const b0 = br + d1[0], c0 = bc + d1[1];   // base = 剑兵 + 框外第一方向 (本体 baseRow/BaseCol)
                for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
                    cells.push([b0 + d1[0] * a + d2[0] * b, c0 + d1[1] * a + d2[1] * b]);
                }
            };
            const dr = other.row - u.row, dc = other.col - u.col;
            if (dr === -1 && dc === 1)       { add(u.row, u.col, [0, 1], [1, 0]); add(other.row, other.col, [0, -1], [-1, 0]); }
            else if (dr === 1 && dc === -1)  { add(u.row, u.col, [0, -1], [-1, 0]); add(other.row, other.col, [0, 1], [1, 0]); }
            else if (dr === -1 && dc === -1) { add(u.row, u.col, [0, -1], [1, 0]); add(other.row, other.col, [0, 1], [-1, 0]); }
            else if (dr === 1 && dc === 1)   { add(u.row, u.col, [0, 1], [-1, 0]); add(other.row, other.col, [0, -1], [1, 0]); }
            // 去重
            const seen = new Set();
            return cells.filter(([r, c]) => {
                const k = r * 1000 + c;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
            });
        }
        // 民夫: 2x2 框内另外两个空位
        const minR = Math.min(u.row, other.row), minC = Math.min(u.col, other.col);
        const cells = [];
        for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) {
            const r = minR + dr, c = minC + dc;
            if ((r === u.row && c === u.col) || (r === other.row && c === other.col)) continue;
            cells.push([r, c]);
        }
        return cells;
    }

    // 传统阵攻击 (剑兵/民夫): 2x2 框空位/框外 2x2 区域上的敌方目标
    // 修复: 剑兵可拆建筑 — 除箭塔/单位外, 大营/次级营地/城墙均按近战同规则可打 (攻营门槛 _canDamage)
    _pairGapTarget(u) {
        const cells = this.pairGapCells(u);
        if (!cells) return null;
        const epl = u.player === 1 ? 2 : 1;
        const ec = this.camps[epl];
        let best = null, bd = 1e9;
        for (const [r, c] of cells) {
            // 箭塔保护其内单位: 传统阵攻击格在敌方箭塔上 → 先打塔
            const tw = this._towerAt(r, c);
            if (tw && tw.player !== u.player) {
                const d = Math.hypot(r - u.row, c - u.col);
                if (d < bd) { bd = d; best = { tower: tw, row: r, col: c }; }
                continue;
            }
            const e = this._unitAt(r, c);
            if (e && e.player !== u.player) { const d = Math.hypot(r - u.row, c - u.col); if (d < bd) { bd = d; best = e; } continue; }
            // 前方格是大营格
            if (Math.abs(r - ec.row) <= 2 && Math.abs(c - ec.col) <= 2) {
                if (this._canDamage(u.player, { camp: true, player: ec }) && Math.hypot(r - u.row, c - u.col) < bd) {
                    bd = Math.hypot(r - u.row, c - u.col);
                    best = { camp: true, player: ec, row: r, col: c };
                }
                continue;
            }
            // 次级营地
            const sc = this._subAt(r, c);
            if (sc && sc.p !== u.player) {
                if (this._canDamage(u.player, { sub: sc.sub, player: sc.p }) && Math.hypot(r - u.row, c - u.col) < bd) {
                    bd = Math.hypot(r - u.row, c - u.col);
                    best = { sub: sc.sub, player: sc.p, row: r, col: c };
                }
                continue;
            }
            // 城墙
            for (const w of this.walls) {
                if (w.player !== u.player && w.cells.some(([wr, wc]) => wr === r && wc === c)) {
                    const d = Math.hypot(r - u.row, c - u.col);
                    if (d < bd) { bd = d; best = { wall: w, row: r, col: c }; }
                    break;
                }
            }
        }
        return best;
    }

    // 转身: 范围内有敌人/敌建筑但不在攻击方位 → 面朝最近目标
    // (非灵活远程只面朝主方向; 未成阵的民夫/长矛兵不转身)
    _faceTarget(u) {
        const def = u.def;
        // 远程方向由上次移动决定: 不自由转身瞄准 (例外: 箭塔驻军/床弩 自由射击; 象兵走下方近战转身分支)
        if (def.range > 1 && !this._garrisonTower(u) && u.type !== 'ballista' && u.type !== 'elephant_warrior') return;
        // 象兵: 近战半径内转身 (远程射线在攻击时自行瞄准)
        if (u.type === 'elephant_warrior') {
            let best = null, bd = 1e9;
            for (const e of this._enemies(u.player)) {
                const d = this._dist(u, e);
                if (d <= 6.5 && d < bd) { bd = d; best = e; }
            }
            if (best) this._face(u, dirOf(Math.sign(best.row - u.row), Math.sign(best.col - u.col)));
            return;
        }
        // 楔形阵 (战斧/长矛, 含斜向): 方向恒 = 几何方向 (阵眼缺失侧/缺口方向, 成阵时确定),
        // 不随敌人/移动旋转 — 改变方向 = 阵型重组 (解散重排, AI 负责); 旋转 facing 会让
        // 攻击形状与阵型几何脱离 (曾导致长矛兵任意方向攻击, 见 CHANGELOG)
        if (u.formation && (u.formation.kind === 'wedge' || u.formation.kind === 'spearman_wedge')) return;
        if (u.formation) return;                       // 阵型保持统一朝向 (成员不单独转身)
        if (def.formationOnly && !u.formation) return;   // 未成阵的剑兵/民夫/长矛兵不转身 (无攻击形状)
        // 破甲锥手: 固有规则攻击自身左/右 — 不自动转身 (本体靠走位, 转身后目标变正前反而打不到)
        if (u.type === 'armor_destroyer') return;
        const reach = def.range > 1 ? def.range + 0.5 : 4;
        let best = null, bd = 1e9;
        for (const e of this._enemies(u.player)) {
            const d = this._dist(u, e);
            if (d <= reach && d < bd) { bd = d; best = e; }
        }
        if (!best) {
            const epl = u.player === 1 ? 2 : 1;
            const ec = this.camps[epl];
            best = { row: ec.row, col: ec.col, d: Math.hypot(u.row - ec.row, u.col - ec.col) };
            for (const s of this.camps[epl].subs) {
                const ds = Math.hypot(u.row - s.row, u.col - s.col);
                if (ds < best.d) best = { row: s.row, col: s.col, d: ds };
            }
            for (const w of this.walls) {
                if (w.player === u.player) continue;
                for (const [wr, wc] of w.cells) {
                    const d = Math.hypot(wr - u.row, wc - u.col);
                    if (d < best.d) best = { row: wr, col: wc, d };
                }
            }
            for (const tw of this.towers) {
                if (tw.player === u.player) continue;
                for (const [tr, tc] of tw.cells) {
                    const d = Math.hypot(tr - u.row, tc - u.col);
                    if (d < best.d) best = { row: tr, col: tc, d };
                }
            }
            if (best.d > reach) return;
        }
        const nd = dirOf(Math.sign(best.row - u.row), Math.sign(best.col - u.col));
        if (def.range > 1 && !def.flexible && !u.formation && nd % 2 === 1) return;  // 弓箭手等不面朝斜向
        if (nd !== u.dir) this._face(u, nd);   // 大单位转向校验脚印可占
    }

    // 找一个可攻击的敌方目标 (规则: 只能攻击自己前方 — 以单位/阵型方向为前方基准)
    _findTarget(u) {
        const def = u.def;
        // 象兵: 近战扇形优先 (主游戏 handleSpaceKey: 近战先于远程), 无近战目标则远程射线
        if (u.type === 'elephant_warrior') {
            if (u.meleeCool <= 0) {
                const fan = this._elephantMeleeTargets(u);
                if (fan.length) { const t = fan[0]; t.meleeHit = true; return t; }
            }
            return this._elephantRangedTarget(u);
        }
        // 床弩: 贯穿射线 (取第一个目标定朝向, 实际命中全部射线目标)
        if (u.type === 'ballista') {
            const ts = this._findRayTargets(u);
            return ts.length ? ts[0] : null;
        }
        let best = null, bd = 1e9;
        const isMelee = def.range === 1 || def.meleeCells || def.cls === 'civilian' || def.formationOnly;
        if (isMelee) {
            if (def.noAttack) return null;   // 盾兵: 不能攻击
            if (def.needsKnight && !u.formation) return null;   // 学徒需矢型阵才能攻击
            const cells = this.meleeCells(u);
            if (cells === null) return null;                    // 无攻击形状 (未成阵的民夫/长矛兵)
            if (cells === 'pair') return this._pairGapTarget(u); // 民夫: 2x2 空位
            const H = this.R.GRID_H, W = this.R.GRID_W;
            const v = dirVec(u.dir);
            const knightRay = u.type === 'knight' || u.type === 'knight_apprentice';
            const friends = new Set(this._unitsByPlayer(u.player).map(f => f.row * 1000 + f.col));
            const epl = u.player === 1 ? 2 : 1;
            const ec = this.camps[epl];
            let rayBlocked = false;
            for (const [dr, dc] of cells) {
                const r = u.row + dr, c = u.col + dc;
                if (r < 0 || r >= H || c < 0 || c >= W) continue;
                // 骑士/学徒: 前方射线格被友军挡住则后续射线格不可打 (侧翼格不受影响)
                if (knightRay && dr === v[0] && dc === v[1]) {
                    if (rayBlocked) continue;
                    if (friends.has(r * 1000 + c)) { rayBlocked = true; continue; }
                }
                const d = Math.hypot(dr, dc);
                // 箭塔保护其内单位: 塔格上的敌方驻军必须先打塔 (近战打塔格)
                const tw0 = this._towerAt(r, c);
                if (tw0 && tw0.player !== u.player) { if (d < bd) { bd = d; best = { tower: tw0, row: r, col: c }; } continue; }
                const e = this._unitAt(r, c);   // 大单位: 命中任一脚印格都算 (锚点查不到时回退)
                if (e && e.player !== u.player) { if (d < bd) { bd = d; best = e; } continue; }
                if (Math.abs(r - ec.row) <= 2 && Math.abs(c - ec.col) <= 2) {   // 前方格是大营格
                    if (this._canDamage(u.player, { camp: true, player: ec }) && d < bd) { bd = d; best = { camp: true, player: ec, row: r, col: c }; }
                    continue;
                }
                const sc = this._subAt(r, c);
                if (sc && sc.p !== u.player) {
                    if (this._canDamage(u.player, { sub: sc.sub, player: sc.p }) && d < bd) { bd = d; best = { sub: sc.sub, player: sc.p, row: r, col: c }; }
                    continue;
                }
                for (const w of this.walls) {
                    if (w.player !== u.player && w.cells.some(([wr, wc]) => wr === r && wc === c)) {
                        if (d < bd) { bd = d; best = { wall: w, row: r, col: c }; }
                        break;
                    }
                }
            }
            if (best) { if (def.meleeCells) best.meleeHit = true; return best; }  // 轻骑兵/破甲锥手近战命中(不耗矿)
            if (def.range === 1) return null;
            // 轻骑兵: 近战格无目标 → 转远程射线
        }
        // 远程: 沿自身朝向的射线 (弓箭手等只能面朝主方向射击; 灵活攻击/阵型中可斜向)
        if (u.dir % 2 === 1 && !def.flexible && !u.formation) return null;
        const v = dirVec(u.dir);
        const ec = this.camps[u.player === 1 ? 2 : 1];
            for (let i = 1; i <= def.range; i++) {
                const r = u.row + v[0] * i, c = u.col + v[1] * i;
                if (r < 0 || r >= this.R.GRID_H || c < 0 || c >= this.R.GRID_W) break;
                // 高地阻挡 (规则集 §10.2: 弩手/象兵/床弩的远程攻击被高于自身的高地阻挡)
                if (def.heightBlocked && this._terrainAt(r, c).height > (u.height || 0)) break;
                // 大营 5x5 区域挡射线
                if (Math.abs(r - ec.row) <= 2 && Math.abs(c - ec.col) <= 2) {
                    if (this._canDamage(u.player, { camp: true, player: ec }) && i < bd) { bd = i; best = { camp: true, player: ec, row: ec.row, col: ec.col }; }
                    break;
                }
                // 次级营地挡射线 (敌我皆挡, 同墙)
                const sc = this._subAt(r, c);
                if (sc) {
                    if (sc.p !== u.player && this._canDamage(u.player, { sub: sc.sub, player: sc.p }) && i < bd) { bd = i; best = { sub: sc.sub, player: sc.p, row: r, col: c }; }
                    break;
                }
                // 箭塔保护其内单位: 塔挡射线 (敌我皆挡) 且塔格上的敌方驻军必须先打塔
                const twr = this._towerAt(r, c);
                if (twr) {
                    if (twr.player !== u.player && i < bd) { bd = i; best = { tower: twr, row: r, col: c }; }
                    break;
                }
                const vv = this._occAt(r, c);
                if (vv === 1 || vv === 2) {
                    if (vv !== u.player) {
                        // 用 _unitAt: 大单位 (象兵/床弩) 只有任一脚印格能查到本体
                        const e = this._unitAt(r, c);
                        if (e && i < bd) { bd = i; best = e; }
                        break;   // 敌人挡射线 (取最近)
                    }
                    // 友方单位不挡射线 (可隔友射击)
                }
                if (vv === 3 || vv === 4) {
                    const owner = vv === 3 ? 1 : 2;
                    if (owner !== u.player) {
                        const w = this.walls.find(x => x.cells.some(([wr, wc]) => wr === r && wc === c));
                        if (w && i < bd) { bd = i; best = { wall: w, row: r, col: c }; }
                    }
                    break;   // 墙挡射线 (敌我皆挡)
                }
            }
        return best;
    }

    /* ───────────── 盾兵立盾 (本体机制移植: shield_bearer_manager.js + battle_manager.js) ───────────── */
    // 立盾: 盾牌 {health:16, armor:6}, 保护格 = 自身格 + 垂直朝向 2 格;
    // 保护格上来自非正面 (正面 3 向放行) 的攻击由盾吸收; 盾血 ≤0 → 永久 broken
    raiseShield(u) {
        if (u.type !== 'shield_bearer' || u.shieldBroken || u.shieldMode === 'erected') return false;
        if (u.state === 'moving' || u.mining) return false;
        // 面向最近敌人 (任意距离); 无敌人则面朝敌方大营
        let best = null, bd = 1e9;
        for (const e of this._enemies(u.player)) {
            const d = this._dist(u, e);
            if (d < bd) { bd = d; best = e; }
        }
        if (!best) best = this.camps[u.player === 1 ? 2 : 1];
        // 本体: 盾朝向仅 4 主向 (up/down/left/right) → 保护格 = 自身 + 垂直 2 格
        const nd = dirOf(Math.sign(best.row - u.row), Math.sign(best.col - u.col));
        u.dir = nd % 2 === 1 ? (nd + 1) % 8 : nd;   // 斜向归约到顺时针侧主向 (NE→E, SE→S, SW→W, NW→N)
        u.shieldMode = 'erected';
        u.shield = { health: 16, maxHealth: 16, armor: 6 };
        u.order = null; u.engagePath = null;
        this._occDirty = true;   // 盾牌防御区进入占用网格 (封锁敌方通行)
        this._log(u.player, `🛡 盾兵#${u.id} 举盾立防`);
        return true;
    }

    lowerShield(u) {
        if (u.shieldMode === 'erected') {
            u.shieldMode = 'raised';
            u.shield = null;
            this._occDirty = true;   // 盾牌防御区释放
            this._log(u.player, `盾兵#${u.id} 收盾`);
        }
    }

    // 立盾保护格: 自身 + 垂直朝向左右各 1 格 (本体 getProtectionRange)
    // 本体 direction 仅 4 主向 → 保护格恒为自身 + 另一轴两格 (斜向朝向先归约到主向)
    // 举盾移动中: 保护格跟随单位前进 (用目标格, 引擎拦截/渲染不再滞后)
    _shieldCells(sb) {
        const d = sb.dir % 2 === 1 ? (sb.dir + 1) % 8 : sb.dir;
        const v = dirVec(d);
        const l = this._formLeft(v);
        const r = sb.state === 'moving' ? sb.toRow : sb.row;
        const c = sb.state === 'moving' ? sb.toCol : sb.col;
        return [[r, c], [r + l[0], c + l[1]], [r - l[0], c - l[1]]];
    }

    // 攻击 (attacker → 目标格 t) 是否被敌方立盾盾兵拦截
    // 本体 blockedAttackDirections: 攻击方向按主分量归 4 向 (getAttackDirection), 正面 3 向 (面朝+两斜) 放行, 其余拦截
    _attackDir4(attacker, t) {
        const dr = t.row - attacker.row, dc = t.col - attacker.col;
        if (Math.abs(dc) > Math.abs(dr)) return dc > 0 ? 2 : 6;   // 水平分量为主
        if (dr !== 0 || dc !== 0) return dr > 0 ? 4 : 0;          // 垂直为主 (平手取垂直, 本体 getAttackDirection)
        return 2;
    }

    _shieldBlockFor(attacker, t) {
        if (attacker.type === 'armor_destroyer') return null;   // 破甲锥手无视盾牌防御 (规则)
        const aDir = this._attackDir4(attacker, t);
        for (const sb of this.units) {
            if (sb.dead || sb.player === attacker.player || sb.type !== 'shield_bearer' || sb.shieldMode !== 'erected' || !sb.shield || sb.shield.health <= 0) continue;
            const cells = this._shieldCells(sb);
            if (!cells.some(([r, c]) => r === t.row && c === t.col)) continue;
            const sbDir = sb.dir % 2 === 1 ? (sb.dir + 1) % 8 : sb.dir;
            const front = (aDir - sbDir + 8) % 8;
            if (front === 0) continue;   // 正面攻击不拦截
            return sb;
        }
        return null;
    }

    /* ───────────── 移动 (规则一/四: 动画期间算原格) ───────────── */
    // ★ 接敌免打扰 (2026-08-10): 近战单位"当前有可攻击目标"时不下移动指令 — 原地接战。
    // 背景: 纯长矛 vs 纯战斧 1v1 中, AI 指令层在双方第一轮交火后把单位拉去拆营,
    // 移动中的单位无法攻击, 残血长矛兵在移动途中被战斧白打致死 (0 胜率)。
    // 判定用 _findTarget (而非"相邻即接敌"): 只有当前攻击形状内真有目标才冻结 —
    // 落单剑兵/民夫 (无阵型无攻击形状) 相邻敌人时仍可被下令走位重组, 不会被冻死。
    _inMelee(u) {
        if (u.dead || u.def.foot || u.def.noAttack) return false;
        if (u.def.range !== 1) return false;                    // 只约束近战 (远程风筝/站桩不受影响)
        return this._findTarget(u) !== null;
    }

    // 发布移动指令: 最多 MAX_CONTROL 个单位
    issueOrder(player, unitIds, targetR, targetC, formation) {
        if (this.over) return { ok: false, err: '游戏已结束' };
        const ids = unitIds.slice(0, this.R.MAX_CONTROL);
        const us = [];
        for (const id of ids) {
            const u = this.units.find(x => x.id === id && !x.dead);
            if (u && u.player === player && u.state !== 'mining' && !this._inMelee(u)) us.push(u);
        }
        if (!us.length) return { ok: false, err: '无单位' };
        for (const u of us) {
            const f = formation || 'line';
            if (u.shieldMode === 'erected' && u.type !== 'shield_bearer') this.lowerShield(u);   // 立盾单位接令 → 收盾移动 (盾兵例外: 举盾移动掩护)
            u.order = { targetR, targetC, formation: f, path: null };
            u.order.prio = ++this._orderSeq;   // 指令优先级 (碰撞模式 2: 同格只保留最早指令者)
            u.engagePath = null;
            u.script = null; u.programming = null;   // 新指令打断已录入脚本
            if (u.def.cls === 'knight') this._knightCharge(u);   // 骑士直线冲锋
        }
        this._log(player, `指令: ${us.length} 单位 → (${targetR},${targetC})`);
        return { ok: true, n: us.length };
    }

    // 按单位独立目标发布指令 (阵型偏移形状): list = [{id, targetR, targetC, formation}]
    // RTS 扩展: 条目可为 {fid, targetR, targetC} —— 一个阵型整体 = 1 控制槽
    // (成员目标 = 阵型目标 + 按移动方向旋转的阵型形状偏移; 总展开单位 ≤ MAX_ORDER_UNITS)
    issueOrders(player, list) {
        if (this.over) return { ok: false, err: '游戏已结束' };
        let slots = 0, units = 0, n = 0;
        for (const it of list) {
            if (slots >= this.R.MAX_CONTROL || units >= this.R.MAX_ORDER_UNITS) break;
            if (it.fid) {
                // ── 编组条目: 阵型 = 1 槽 (整体移动: 领队走路径, 成员刚性跟随形状) ──
                slots++;
                const f = this.formations.get(it.fid);
                if (!f || f.player !== player) continue;
                const lead = this.units.find(x => x.id === f.leaderId && !x.dead);
                if (!lead) continue;
                if (this._inMelee(lead)) continue;   // ★ 领队接敌: 阵型整体原地拒止, 不推进
                const dr = Math.sign(it.targetR - lead.row), dc = Math.sign(it.targetC - lead.col);
                const mvDir = dirOf(dr, dc);              // 移动方向 = 领队→目标
                const v = dirVec(mvDir);
                const allIds = [f.leaderId, ...f.memberIds];
                // 楔形阵 (正向/斜向): 方向恒 = 几何方向, 不随移动旋转 — 改变方向 = 重组 (解散重排);
                // 后撤 (移动方向 = 阵面朝向正对): 刚性平移不转身 — 保持拒止朝向,
                // 放风筝后退后依然面朝敌人继续 3~4 格齐射 (其余阵型: 形状偏移旋转到移动方向)
                const retreat = (f.kind === 'wedge' || f.kind === 'spearman_wedge') &&
                    (mvDir - f.facing + 8) % 8 === 4;
                // 楔形阵: facing 不更新 (几何方向固定, 旋转 = 重组); 其余阵型: 形状偏移旋转到移动方向
                if (!f.wOffsets && !retreat && f.kind !== 'wedge' && f.kind !== 'spearman_wedge') f.facing = mvDir;
                for (let i = 0; i < allIds.length; i++) {
                    if (units >= this.R.MAX_ORDER_UNITS) break;
                    const u = this.units.find(x => x.id === allIds[i] && !x.dead);
                    if (!u || u.player !== player || u.state === 'mining') continue;
                    const off = f.wOffsets ? (f.wOffsets[i] || [0, 0])
                        : (i === 0 ? [0, 0] : (f.offsets[i] || [0, 0]));
                    // 后撤: 成员形状 = 当前实际几何 (相对领队即时偏移), 不随移动旋转
                    const w = retreat ? (i === 0 ? [0, 0] : [u.row - lead.row, u.col - lead.col])
                        : (f.wOffsets ? off : this._formWorld(v, off));
                    if (u.shieldMode === 'erected' && u.type !== 'shield_bearer') this.lowerShield(u);
                    if (i === 0) {
                        // 领队: 正常指令 (阵型整体目标)
                        u.order = { targetR: it.targetR, targetC: it.targetC, formation: f.kind, path: null, fid: it.fid };
                    } else {
                        // 成员: 刚性跟随 — 每 tick 以领队当前格 + 形状偏移为即时目标 (整体平移保持形状)
                        u.order = { fid: it.fid, off: w, formation: f.kind, path: null, rigid: true,
                            targetR: lead.row + w[0], targetC: lead.col + w[1] };
                    }
                    u.order.prio = ++this._orderSeq;   // 指令优先级 (碰撞模式 2)
                    u.engagePath = null;
                    u.script = null; u.programming = null;   // 新指令打断已录入脚本
                    if (i === 0 && u.def.cls === 'knight') this._knightCharge(u);   // 仅领队骑士直线冲锋
                    units++; n++;
                }
            } else {
                // ── 单体条目: 1 槽 1 单位 ──
                slots++;
                const u = this.units.find(x => x.id === it.id && !x.dead);
                if (!u || u.player !== player || u.state === 'mining' || this._inMelee(u)) continue;   // ★ 接敌: 原地接战, 不拉走
                const f = it.formation || 'line';
                // 阵型形状偏移: 组内第 i 个单位相对目标错开
                let tr = it.targetR, tc = it.targetC;
                const gi = it.groupIndex || 0, gn = it.groupSize || 1;
                if (f === 'wedge' && gn > 1) {
                    // 楔形: 0=前锋, 1=左后, 2=右后 (朝目标方向)
                    const dr = Math.sign(tr - u.row), dc = Math.sign(tc - u.col);
                    if (gi === 1) { tr -= dr + dc; tc -= dc - dr; }
                    else if (gi === 2) { tr -= dr - dc; tc -= dc + dr; }
                    else if (gi > 2) { tr -= (gi - 2) * dr; tc -= (gi - 2) * dc; }
                } else if (f === 'line' && gn > 1) {
                    const off = gi - Math.floor(gn / 2);
                    tr += off * (Math.abs(u.col - tc) >= Math.abs(u.row - tr) ? 0 : 1);
                    tc += off * (Math.abs(u.col - tc) >= Math.abs(u.row - tr) ? 1 : 0);
                }
                u.order = { targetR: tr, targetC: tc, formation: f, path: null };
                u.order.prio = ++this._orderSeq;   // 指令优先级 (碰撞模式 2)
                u.engagePath = null;
                u.script = null; u.programming = null;   // 新指令打断已录入脚本
                if (u.def.cls === 'knight') this._knightCharge(u);
                units++; n++;
            }
        }
        if (n) this._log(player, `阵型指令: ${n} 单位`);
        return { ok: true, n };
    }

    // 编组指挥: 把整个阵型 (领队+成员) 作为 1 个控制槽派向目标
    orderFormation(player, fid, targetR, targetC) {
        const f = this.formations.get(fid);
        if (!f || f.player !== player) return { ok: false, err: '阵型不存在' };
        return this.issueOrders(player, [{ fid, targetR, targetC }]);
    }

    // ─── AI 脚本录入: 单位进入 2s 编程状态, 之后按脚本步骤行动 (脚本规定行为, AI 不再逐帧派发) ───
    // steps = [{op:'move'|'guard', r, c}, {op:'patrol', r1,c1,r2,c2}, {op:'mine', r, c}]
    // mine: 固定矿点常驻开采 (走到矿点开采 → 采完送达大营 → 自动回矿点循环; 矿不可采 → 脚本结束)
    // 编程中单位不自主行动但可自卫; 新指令 (issueOrder/issueOrders) 打断脚本;
    // 引擎迎击/被动攻击优先于脚本执行 (遇敌先自卫); 单位 idle 时执行脚本
    programScript(player, unitId, steps) {
        if (this.over) return { ok: false, err: '游戏已结束' };
        const u = this.units.find(x => x.id === unitId && !x.dead);
        if (!u || u.player !== player) return { ok: false, err: '单位不存在' };
        if (!Array.isArray(steps) || !steps.length) return { ok: false, err: '脚本为空' };
        if (u.programming) return { ok: false, err: '编程中' };
        u.programming = { steps: steps.map(s => Object.assign({}, s)), t: 2.0 };   // 2s 录入
        u.script = null;
        this._log(player, `脚本录入: 单位 ${unitId} (2s)`);
        return { ok: true };
    }

    // 脚本步骤执行 (单位 idle 时逐帧驱动): move/guard = 走到点后推进; patrol = 两点往返 (持续)
    _runScript(u) {
        const sc = u.script;
        if (!sc || !sc.steps || !sc.steps.length) { u.script = null; return; }
        if (u._scRetry && this.time < u._scRetry) return;
        const idx = sc.idx || 0;
        const st = sc.steps[idx];
        if (!st) { u.script = null; return; }
        if (st.op === 'move' || st.op === 'guard') {
            if (u.row === st.r && u.col === st.c) { sc.idx = idx + 1; return; }   // 到位 → 下一步
            const first = this._stepPath(u, st.r, st.c);
            if (first && this._startStep(u, first.cell, first.transit)) return;
            u._scRetry = this.time + 0.3;   // 目标被占/无路 → 原地等待重试
        } else if (st.op === 'patrol') {
            if (sc._patrol !== 2) sc._patrol = 1;   // 先去 A 点
            const t = sc._patrol === 1 ? [st.r1, st.c1] : [st.r2, st.c2];
            if (u.row === t[0] && u.col === t[1]) { sc._patrol = sc._patrol === 1 ? 2 : 1; return; }
            const first = this._stepPath(u, t[0], t[1]);
            if (first && this._startStep(u, first.cell, first.transit)) return;
            u._scRetry = this.time + 0.3;
        } else if (st.op === 'mine') {
            // 采矿脚本: 固定矿点循环 — 去 (st.r, st.c) 矿点开采, 采完送达大营后引擎自动回脚本续采;
            // 预置 toOre 采矿状态: 矿格仅采矿民夫可占 (_canOccupy 校验需要), 到点后由 _arrive 转 wait
            if (u._scRetry && this.time < u._scRetry) return;
            const ore = this.ores.find(o => o.row === st.r && o.col === st.c && (o.owner === 0 || o.owner === u.player));
            if (!ore) { u.script = null; return; }
            if (u.row === ore.row && u.col === ore.col) {
                u.mining = { oreId: ore.id, phase: 'wait', timer: u.def.mineWait || this.R.ORE_MINE_WAIT };
                u.state = 'mining';
                return;
            }
            const first = this._stepPath(u, ore.row, ore.col);
            if (first) {
                u.mining = { oreId: ore.id, phase: 'toOre', timer: 0 };
                if (this._startStep(u, first.cell, first.transit)) return;
                u.mining = null;
            }
            u._scRetry = this.time + 0.3;   // 矿格被占/无路 → 稍后重试
        }
    }

    _knightCharge(u) {
        // 骑士: 沿朝向目标方向直线冲锋, 最多 charge 格, 冲锋中不转向
        // (指令间可转向, 冲锋中不能)
        const t = u.order;
        if (t) u.dir = dirOf(Math.sign(t.targetR - u.row), Math.sign(t.targetC - u.col));
        const v = dirVec(u.dir);
        const n = u.def.charge || 5;
        const path = [];
        let r = u.row, c = u.col;
        for (let i = 0; i < n; i++) {
            r += v[0]; c += v[1];
            if (r < 0 || r >= this.R.GRID_H || c < 0 || c >= this.R.GRID_W) break;
            if (this.cellBlocked(r, c, u)) break;
            path.push([r, c]);
        }
        u.order.path = path;
    }

    _stepPath(u, targetR, targetC) {
        // BFS 一步: 返回下一格 + 是否只是路过 (碰撞模式 1 穿越用)
        const p = this._buildPath(u, targetR, targetC);
        return p ? { cell: p[0], transit: p.length > 1 } : null;
    }

    _buildPath(u, targetR, targetC) {
        // A* (8 向): 斜步成本 1.5 > 直步 1 → 最短路径优先直线 (修复“只会斜向移动”)
        const H = this.R.GRID_H, W = this.R.GRID_W;
        if (u.row === targetR && u.col === targetC) return [];
        const start = u.row * W + u.col, goal = targetR * W + targetC;
        const enemyCamp = this.camps[u.player === 1 ? 2 : 1];
        const h = (r, c) => {
            const dr = Math.abs(r - targetR), dc = Math.abs(c - targetC);
            return Math.max(dr, dc) + 0.001 * Math.min(dr, dc);
        };
        // ★ 民夫威胁规避 (修复: 民夫送死): 近战敌方单位 3x3 邻域 = 威胁格 (行进中会被攻击) —
        // A* 高成本加权 (非阻塞, 无路可绕时仍可穿过); 远程射程大绕不开, 不纳入
        const threat = u.def.cls === 'civilian' ? new Set() : null;
        if (threat) {
            for (const e of this._enemies(u.player)) {
                if (e.dead || !e.def) continue;
                const melee = e.def.range === 1 || e.def.meleeCells || e.def.cls === 'civilian';
                if (!melee) continue;
                for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
                    const tr = e.row + dr, tc = e.col + dc;
                    if (tr >= 0 && tr < H && tc >= 0 && tc < W) threat.add(tr * W + tc);
                }
            }
        }
        const passable = (r, c, fromR, fromC) => {
            if (r < 0 || r >= H || c < 0 || c >= W) return false;
            if (r >= enemyCamp.row - 2 && r <= enemyCamp.row + 2 && c >= enemyCamp.col - 2 && c <= enemyCamp.col + 2) return false;  // 敌营不可入
            if (r === targetR && c === targetC) return !this._resvAt(r, c, u);   // 目标格可入 (即使被占), 但他人预订中除外
            // 碰撞模式 1 (穿越): 不避开他人软预订 (可穿过); 模式 2/默认: 避开
            if (this.R.COLLISION_MODE !== 1 && this._resvAt(r, c, u)) return false;
            if (u.def.foot) {
                // 大单位: 整块脚印须可过 (象兵可踩踏非重装敌单位)
                const nd = dirOf(Math.sign(r - fromR), Math.sign(c - fromC));
                return this._footPassable(u, r, c, nd, fromR, fromC);
            }
            return !this.cellBlocked(r, c, u);
        };
        const g = new Map([[start, 0]]);
        const prev = new Map();
        const open = new MinHeap();
        open.push(start, h(u.row, u.col));
        let found = null;
        // 象兵只能上下左右移动 (规则): 禁用斜向步
        const dirs = u.type === 'elephant_warrior' ? CARD_DIRS : DIRS;
        while (open.size) {
            const cur = open.pop();
            if (cur === goal) { found = cur; break; }
            const cr = (cur / W) | 0, cc = cur % W;
            const cg = g.get(cur);
            for (const [dr, dc] of dirs) {
                const rr = cr + dr, cc2 = cc + dc;
                if (!passable(rr, cc2, cr, cc)) continue;   // 大单位: 步向 = 当前节点 → 邻居
                // 地形通过性: 每步只能进入比自身高或低 1 个高度（含相等）的格子
                if (Math.abs(this._terrainAt(rr, cc2).height - this._terrainAt(cr, cc).height) > 1) continue;
                const nk = rr * W + cc2;
                // ★ 移动最快路径: 步代价按"进入格"的地形移速系数加权 (山地 ÷2/3 = 1.5 倍耗时, 水域 ÷1/3 = 3 倍耗时)
                // 替代原来的均匀最短路径 — 直线穿过山地/水域反而更慢时, A* 自动绕行平原
                const mult = RTS_TERRAIN_SPEED[this._terrainAt(rr, cc2).type] || 1;
                const ng = cg + (dr !== 0 && dc !== 0 ? 1.5 : 1) / mult + (threat && threat.has(nk) ? 5 : 0);
                const old = g.get(nk);
                if (old === undefined || ng < old) {
                    g.set(nk, ng);
                    prev.set(nk, cur);
                    open.push(nk, ng + h(rr, cc2));
                }
            }
        }
        if (!found) return null;
        const path = [];
        let cur = found;
        while (cur !== start) {
            path.unshift([(cur / W) | 0, cur % W]);
            cur = prev.get(cur);
        }
        return path;
    }

    // 抵达格占用校验: 动画完成时目标格必须可占 (严格“动画期间算原格”语义)
    // 注意: 移动动画期间单位仍算旧格 → 旧脚印格标记着"自己", 需放行
    // 抵达格占用校验: 动画完成时目标格必须可占 (严格“动画期间算原格”语义)
    // 注意: 移动动画期间单位仍算旧格 → 旧脚印格标记着"自己", 需放行
    // transit=true: 仅路过 (路径还有后续格) — 碰撞模式 1 下允许穿过友方单位所在格;
    // 最终落位 (transit=false) 与敌方占用在任何模式下都互斥
    _canOccupy(u, r, c, transit) {
        // 旧脚印格 (移动动画期间单位仍算旧格): 含锚点与大单位全部脚印格
        const selfCell = (rr, cc) => this._footCells(u).some(([or, oc]) => or === rr && oc === cc);
        // 营地产出占格 (等待中的单位): 任何人不可入
        if (this._prodResv.has(r * 1000 + c)) return false;
        // 大营: 己方单位可进入 (驻守/穿过/采矿送达), 敌方不可入 (修复: 我方营地无法进入)
        // 但目标格已被其他单位占住时不可叠 (修复: 多单位重叠同格)
        if (this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) {
            if (!this._inCamp(r, c, u.player)) return false;
            if (this.units.some(x => !x.dead && x !== u && x.row === r && x.col === c)) {
                // 碰撞模式 1 (穿越): 己方营地内过路可穿过友军 (不停留)
                if (!(transit && this.R.COLLISION_MODE === 1)) return false;
            }
            return true;
        }
        // 次级营地: 己方可进入, 敌方不可入; 已被占住不可叠
        const sc = this._subAt(r, c);
        if (sc) {
            if (sc.p !== u.player) return false;
            if (this.units.some(x => !x.dead && x !== u && x.row === r && x.col === c)) {
                if (!(transit && this.R.COLLISION_MODE === 1)) return false;   // 穿越: 过路可穿过友军
            }
            return true;
        }
        // 箭塔: 己方可入 (弓手/弩手驻军或路过), 敌方不可入; 已被占住不可叠
        const tw = this._towerAt(r, c);
        if (tw) {
            if (tw.player !== u.player) return false;
            if (this.units.some(x => !x.dead && x !== u && x.row === r && x.col === c)) {
                if (!(transit && this.R.COLLISION_MODE === 1)) return false;   // 穿越: 过路可穿过友军
            }
            return true;
        }
        for (const o of this.ores) {
            if (o.row === r && o.col === c) {
                // 碰撞模式 1 (穿越): 过路可穿过矿格 (空矿/友军矿工占矿都不挡路, 不停留)
                if (transit && this.R.COLLISION_MODE === 1) {
                    const occ = this._unitAt(r, c);
                    if (!occ || occ.player === u.player) return true;
                    return false;   // 敌方单位在矿上 → 仍不可穿
                }
                // 矿石: 仅采矿民夫可占; 矿上已有单位 (含待机/开采中的民夫) 时不可叠
                if (this.units.some(x => !x.dead && x !== u && x.row === r && x.col === c)) return false;
                return !!(u.mining && u.mining.oreId === o.id && u.mining.phase === 'toOre');
            }
        }
        // 移动软预订: 目标格被其他单位预订 (正移入) → 让行等待 (预订者到达后释放);
        // 碰撞模式 1 过路 (transit) 时不理会预订
        if (!(transit && this.R.COLLISION_MODE === 1) && this._resvAt(r, c, u)) return false;
        const v = this._occAt(r, c);
        if (v === 1 || v === 2) {
            if (!selfCell(r, c)) {
                // 碰撞模式 1 (穿越): 允许过路落位在友军格上 (静止/移动均可);
                // 由 _passing 标记 + 下一步受阻退避兜底, 保证不"停留"同格
                if (this.R.COLLISION_MODE === 1 && transit) {
                    const occ = this._occUnit.get(r * 1000 + c);
                    if (!(occ && occ.player === u.player)) return false;
                } else {
                    return false;              // 他人主格/脚印格
                }
            }
        } else if (v === 3 || v === 4) {
            if (u.player !== (v === 3 ? 1 : 2)) return false;  // 敌方墙不可上
            if (this.units.some(x => !x.dead && x !== u && x.row === r && x.col === c)) return false;  // 友墙可上但不可叠
        } else if (v === 7 || v === 8) {
            if (u.player !== (v === 7 ? 1 : 2)) return false;  // 立盾盾牌防御区: 敌方不可停留, 己方可驻 (躲盾后)
        } else if (v !== 0) {
            return false;   // 5 矿石
        }
        // 大型单位 (象兵 1x2 / 床弩 3x3): 全部脚印格须可占
        if (u.def.foot) {
            const nd = (r === u.row && c === u.col) ? u.dir : dirOf(Math.sign(r - u.row), Math.sign(c - u.col));
            const cells = this._footCellsAt(r, c, nd, u.def);
            for (const [fr, fc] of cells) {
                if (selfCell(fr, fc)) continue;   // 旧脚印格放行
                if (this._inCamp(fr, fc, 1) || this._inCamp(fr, fc, 2)) {
                    if (!this._inCamp(fr, fc, u.player)) return false;   // 敌方大营不可入
                    if (this.units.some(x => !x.dead && x !== u && x.row === fr && x.col === fc)) {
                        if (!(transit && this.R.COLLISION_MODE === 1)) return false;   // 穿越: 过路可穿过友军
                    }
                    continue;
                }
                const sc2 = this._subAt(fr, fc);
                if (sc2) {
                    if (sc2.p !== u.player) return false;
                    if (this.units.some(x => !x.dead && x !== u && x.row === fr && x.col === fc)) {
                        if (!(transit && this.R.COLLISION_MODE === 1)) return false;   // 穿越: 过路可穿过友军
                    }
                    continue;
                }
                for (const o of this.ores) {
                    if (o.row === fr && o.col === fc) {
                        if (transit && this.R.COLLISION_MODE === 1) break;   // 穿越: 过路可压矿格
                        return false;   // 矿石不可压
                    }
                }
                const v2 = this._occAt(fr, fc);
                if (v2 === 1 || v2 === 2) {
                    // 敌单位: 象兵可踩踏 (主游戏: 骑士/象兵/立盾盾兵不可踩, 推链须畅通); 床弩不可踩
                    const e = this._unitAt(fr, fc);
                    if (u.type === 'elephant_warrior' && e && e.player !== u.player) {
                        if (e.type === 'knight' || e.type === 'elephant_warrior') return false;
                        if (e.type === 'shield_bearer' && e.shieldMode === 'erected') return false;
                        if (!this._trampleChainOk(u, fr, fc, nd)) return false;
                        continue;
                    }
                    // 碰撞模式 1 (穿越): 大单位可穿过友方脚印格 (落位仍互斥, 退避兜底)
                    if (this.R.COLLISION_MODE === 1 && transit && e && e.player === u.player) continue;
                    return false;
                } else if (v2 === 3 || v2 === 4) {
                    if (u.player !== (v2 === 3 ? 1 : 2)) return false;   // 敌方墙不可压
                    if (this.units.some(x => !x.dead && x !== u && x.row === fr && x.col === fc)) return false;
                } else if (v2 !== 0) {
                    if (transit && this.R.COLLISION_MODE === 1) continue;   // 穿越: 过路可压矿石/塔格
                    return false;
                }
            }
        }
        return true;
    }

    // 每 tick 推进单个单位
    _updateUnit(u, dt) {
        if (u.dead) return;
        // 营地恢复: 单位站在己方营地格内回血 — 大营格 2HP/s, 次级营地格 1HP/s (RTS_RULES.CAMP_HEAL)
        // 自动撤退战术配套: 残血单位撤回营地即可恢复 (对双方单位一律生效, 纯位置规则)
        if (u.hp < u.maxHp) {
            let rate = 0;
            if (this._inCamp(u.row, u.col, u.player)) rate = this.R.CAMP_HEAL.main;
            else {
                const sc = this._subAt(u.row, u.col);
                if (sc && sc.p === u.player) rate = this.R.CAMP_HEAL.sub;
            }
            if (rate > 0) u.hp = Math.min(u.maxHp, u.hp + rate * dt);
        }
        if (u.cool > 0) u.cool -= dt;
        if (u.meleeCool > 0) u.meleeCool -= dt;   // 象兵近战独立冷却
        if (u.reloadT > 0) { u.reloadT -= dt; if (u.reloadT <= 0 && u.state === 'reloading') u.state = 'idle'; }

        if (u.state === 'moving') {
            // ★ 接敌免打扰: 移动途中相邻格出现敌人 → 取消指令停下接战 (防止单位在移动中被白打致死;
            // 骑士冲锋例外: 冲锋自动攻击, 保持动量不打断)
            // 阵型移动豁免 (fid/rigid): 楔形风筝后撤时杀伤带会滑过尖端敌人 — 成员中途停步会散阵;
            // 阵型级门控已在发布时拦截 (领队有目标 → 整体拒止原地射击, 不推进)
            if (u.order && u.def.cls !== 'knight' && !u.order.rigid && !u.order.fid && this._inMelee(u)) {
                u.order = null;
                u.state = 'idle';
                u.animT = 0;
                return;
            }
            // ★ 自动攻击 (规则): autoAttack 单位移动中攻击范围与敌人重合 → 自动攻击, 不影响移动
            if (u.def.autoAttack && !u.def.autoAttackStationary) {
                this._tryMoveAutoAttack(u);
            }
            u.animT += dt;
            if (u.animT >= u.animDur) {
                u.animT = 0;
                // 象兵: 移动前捕获目标脚印格上的敌单位 (占用格重建后它们会被象兵脚印遮蔽)
                const trampled = u.type === 'elephant_warrior' ? this._trampleCandidates(u) : null;
                if (!this._canOccupy(u, u.toRow, u.toCol, u._stepTransit)) {
                    u.state = 'idle';
                    u._stepTransit = false;   // 落位失败, 穿越标记清除
                    u._passing = false;
                    // 目标格已被占用: 清指令 + 节流重寻路 (避免反复踏入被占格死循环/囤积)
                    if (u.mining) { u.mining = null; u._mineRetry = this.time + 0.3; }   // 采矿: 矿被占 → 换矿
                    if (u.order) { u.order = null; u._pathRetry = this.time + 0.5; }
                    return;
                }
                u.row = u.toRow; u.col = u.toCol;
                u.height = this._terrainAt(u.row, u.col).height;   // 到达后更新单位高度
                u.state = 'idle';            // 先置 idle: 脚印按新位置+新朝向重建
                u._stepTransit = false;      // 到达完成, 穿越标记清除
                // 碰撞模式 1: 过路落位在静止友军格上 → 标记"穿越中" (下一步受阻时退避, 避免同格停留)
                if (this.R.COLLISION_MODE === 1) {
                    const occ = this._occUnit.get(u.row * 1000 + u.col);
                    u._passing = !!(occ && occ !== u && occ.player === u.player && occ.state !== 'moving');
                } else {
                    u._passing = false;
                }
                this._occDirty = true;   // 移动完成 → 占用格变更
                this._rebuildOcc();      // 立即生效, 防止同帧两单位同时抵达同一格 (重叠竞态)
                if (trampled && trampled.length) this._trampleOnArrive(u, trampled);   // 象兵踩踏: 踏入敌格 → 伤害+推链
                this._arrive(u);
            }
            return;
        }

        if (u.state === 'attacking') {
            u.animT += dt;
            if (u.animT >= 0.3) u.state = u.reloadT > 0 ? 'reloading' : 'idle';
            return;
        }

        if (u.state === 'mining') {
            this._updateMining(u, dt);
            return;
        }

        // idle: 优先级 战斗 > 迎击 > 阵型跟随 (刚性) > 指令移动 > 采矿 > 脚本
        if (this._tryAttack(u, dt)) return;
        if (this._tryEngage(u, dt)) return;
        if (u.mining) { this._resumeMine(u); return; }
        if (u.order && u.order.rigid) { this._formationFollow(u); return; }
        if (u.order && u.order.path !== null) { this._followPath(u, dt); return; }
        if (u.order && u.order.path === null) { this._planPath(u); return; }
        // AI 脚本: 编程 2s (期间静止, 可自卫) → 激活后按步骤行动
        if (u.programming) {
            u.programming.t -= dt;
            if (u.programming.t <= 0) {
                u.script = { steps: u.programming.steps };
                u.programming = null;
            }
            return;
        }
        if (u.script) { this._runScript(u); return; }
        if (u.def.cls === 'civilian' && !u.mining) { this._planMine(u); return; }
    }

    _resumeMine(u) {
        // 采矿途中停下(被战斗打断等) → 继续走向矿石/大营
        if (u._mineRetry && this.time < u._mineRetry) return;   // 目标格不可占重试节流
        const m = u.mining;
        if (m.phase === 'toOre') {
            const o = this.ores.find(x => x.id === m.oreId);
            if (!o) { u.mining = null; this._planMine(u); return; }
            const first = this._stepPath(u, o.row, o.col);
            if (first) {
                // 穿越中压友军格且下一步受阻 → 退避 (采矿民夫同理, 避免矿点排队叠格)
                if (!this._startStep(u, first.cell, first.transit)) {
                    if (u._passing && this.R.COLLISION_MODE === 1) {
                        const bk = this._backOffCell(u);
                        if (bk) { this._startStep(u, bk, false); return; }
                    }
                    u._mineRetry = this.time + 0.3;   // 稍后重试
                }
            } else { u.mining = null; u.state = 'idle'; }
        } else {
            // 回营: 目标 = 大营边缘空格 (路径不穿大营);
            // 有激活的投掷者方阵 (营地 12 格内, 且比回营更近) → 改投中间格, 到阵直接入库 (投掷动画)
            const ring = this._nearestActiveRing(u.player, u.row, u.col);
            const edge = this._campEdgeFree(u.player);
            let first = null;
            if (ring) {
                const dRing = Math.hypot(ring.middle[0][0] - u.row, ring.middle[0][1] - u.col);
                const dEdge = edge ? Math.hypot(edge[0] - u.row, edge[1] - u.col) : 1e9;
                if (dRing <= dEdge) first = this._stepPath(u, ring.middle[0][0], ring.middle[0][1]);
            }
            if (!first && edge) first = this._stepPath(u, edge[0], edge[1]);
            if (first && !this._startStep(u, first.cell, first.transit)) u._mineRetry = this.time + 0.3;
        }
    }

    _arrive(u) {
        // 筑墙: 民夫到达起点自动放置
        if (u._buildWall && u.row === u._buildWall.row && u.col === u._buildWall.col) {
            const r = this.placeWall(u.player, u._buildWall.row, u._buildWall.col, u._buildWall.horizontal);
            u._buildWall = null;
            if (!r.ok) this._log(u.player, `筑墙失败: ${r.err}`);
            else return;   // 放置后原地待命
        }
        // 建塔: 民夫到达锚点格自动放置 (箭塔 2x2)
        if (u._buildTower && u.row === u._buildTower.row && u.col === u._buildTower.col) {
            const r = this.placeTower(u.player, u._buildTower.row, u._buildTower.col);
            u._buildTower = null;
            if (!r.ok) this._log(u.player, `建塔失败: ${r.err}`);
            else return;   // 放置后原地待命
        }
        // 抵达: 被动攻击单位每移动一次攻击一次 (规则一) — 在整条路径走完后触发
        if (u.mining) {
            const m = u.mining;
            if (m.phase === 'toOre') {
                const o = this.ores.find(x => x.id === m.oreId);
                if (o && u.row === o.row && u.col === o.col) {
                    m.phase = 'wait'; m.timer = u.def.mineWait || this.R.ORE_MINE_WAIT; u.state = 'mining';
                    return;
                }
            } else if (m.phase === 'toCamp') {
                if (this._nearCamp(u.row, u.col, u.player) || this._ringAt(u.player, u.row, u.col)) {
                    this._deliver(u);
                    return;
                }
            }
        }
        if (u.order && u.order.path) {
            while (u.order.path.length && u.order.path[0][0] === u.row && u.order.path[0][1] === u.col) {
                u.order.path.shift();
            }
            if (u.order.path.length) {
                const [nr, nc] = u.order.path[0];
                if (this.cellBlocked(nr, nc, u)) {
                    // 前方硬占用: 穿越中压友军格 → 先退避; 骑士重新直线瞄准, 其他重寻路
                    if (u._passing && this.R.COLLISION_MODE === 1) {
                        const bk = this._backOffCell(u);
                        if (bk) { this._startStep(u, bk, false); return; }
                    }
                    if (u.def.cls === 'knight') this._knightCharge(u);
                    else { u.order.path = null; u._pathRetry = this.time + 0.3; }
                    u.state = 'idle';
                } else if (this._resvAt(nr, nc, u)) {
                    // 前方仅被软预订 (单位正移入): 保持路径原地等 0.25s 再跟进, 避免硬挤
                    u._pathRetry = this.time + 0.25;
                    u.state = 'idle';
                } else if (!this._startStep(u, u.order.path[0], u.order.path.length > 1)) {
                    // 目标格瞬间不可占: 穿越中压友军格 → 先退避; 否则保留路径稍后重试
                    if (u._passing && this.R.COLLISION_MODE === 1) {
                        const bk = this._backOffCell(u);
                        if (bk) { this._startStep(u, bk, false); return; }
                    }
                    // 连续多次同一步失败 → 丢弃路径重规划 (目标被占 → 就近散开)
                    u._followFails = (u._followFails || 0) + 1;
                    if (u._followFails > 4) {
                        u._followFails = 0;
                        u.order.path = null;
                    }
                    u._pathRetry = this.time + 0.25;
                    u.state = 'idle';
                } else {
                    u._followFails = 0;
                    u.order.path.shift();
                }
                return;
            }
            u.order = null;
            if (u._passing) { u._passing = false; const bk = this._backOffCell(u); if (bk) this._startStep(u, bk, false); }   // 穿越中: 退避出友军格
        }
        u.state = 'idle';
        if (u.def.passiveAttack) this._tryAttack(u, 0, true);   // 民夫/骑士: 移完即攻
    }

    _followPath(u, dt) {
        if (u._pathRetry && this.time < u._pathRetry) return;   // 前方预订让行等待
        if (u.order.path && u.order.path.length) {
            if (!this._startStep(u, u.order.path[0], u.order.path.length > 1)) {
                // 穿越中压友军格且下一步受阻 → 退避到相邻空格 (避免同格停留)
                if (u._passing && this.R.COLLISION_MODE === 1) {
                    const bk = this._backOffCell(u);
                    if (bk) { this._startStep(u, bk, false); return; }
                }
                // 连续多次同一步失败 (目标格被占, 如营集合点) → 丢弃路径重规划 (就近散开)
                u._followFails = (u._followFails || 0) + 1;
                if (u._followFails > 4) {
                    u._followFails = 0;
                    u.order.path = null;
                }
                // 目标格暂时不可占 (软预订/大单位脚印): 稍后重试, 不启动动画
                u._pathRetry = this.time + 0.3;
                u.state = 'idle';
                return;
            }
            u._followFails = 0;
            u.order.path.shift();
        } else {
            u.order = null;
            if (u._passing) { u._passing = false; const bk = this._backOffCell(u); if (bk) this._startStep(u, bk, false); }   // 穿越中: 退避出友军格
            u.state = 'idle';
        }
    }

    // 阵型刚性跟随: 成员以"领队下一步落点 + 形状偏移"为即时目标 — 与领队同拍到位,
    // 阵型在行军全程保持几何 (0.5s 检测持续命中, 阵型不散);
    // 只有水/山打乱阵型才解散 (重组由 0.5s 阵型检测自动完成); 目标格被占则原地等待 (不主动散开)
    _formationFollow(u) {
        const f = this.formations.get(u.order.fid);
        const lead = f ? this.units.find(x => x.id === f.leaderId && !x.dead) : null;
        if (!f || !lead || !u.formation || u.formation.fid !== f.fid) {
            u.order = null;   // 阵型已散 → 独立行动
            return;
        }
        const off = u.order.off || [0, 0];
        // 领队的下一步目标格 = 其路径首格 (预测跟随: 成员瞄准领队将到达的格 + 偏移)
        let tr, tc;
        const lorder = lead.order;
        if (lorder && lorder.path && lorder.path.length) {
            tr = lorder.path[0][0] + off[0]; tc = lorder.path[0][1] + off[1];
        } else {
            tr = lead.row + off[0]; tc = lead.col + off[1];
        }
        if (u.row === tr && u.col === tc) return;   // 已就位
        if (u._pathRetry && this.time < u._pathRetry) return;   // 让行等待节流
        // 水/山打乱阵型 → 解散 (成员独立行动, 引擎检测自动重组)
        if (tr < 0 || tc < 0 || tr >= this.R.GRID_H || tc >= this.R.GRID_W) { this._dissolveFormation(f); u.order = null; return; }
        const terr = this._terrainAt(tr, tc);
        if (terr.type === 'water' || terr.type === 'mountain') {
            this._dissolveFormation(f);
            u.order = null;
            return;
        }
        const first = this._stepPath(u, tr, tc);
        if (!first || !this._startStep(u, first.cell, first.transit)) {
            u._pathRetry = this.time + 0.3;   // 目标格被占/无路 → 原地等 (阵型不散)
        }
    }

    // 阵型整体移动闸门: 领队起步前校验全体成员就位 (成员 = 领队当前格 + 形状偏移)
    // 成员未就位 → 领队原地等待 (阵型作为整体移动, 途中保持几何); 阵型已散/成员失联 → 放行
    _formationReady(u) {
        if (!u.order || !u.order.fid) return true;
        const f = this.formations.get(u.order.fid);
        if (!f || f.leaderId !== u.id) return true;
        for (const mid of f.memberIds) {
            const m = this.units.find(x => x.id === mid && !x.dead);
            if (!m || !m.order || !m.order.rigid || !m.formation) return true;   // 成员失联 → 放行 (由检测重组)
            const off = m.order.off || [0, 0];
            if (m.row !== u.row + off[0] || m.col !== u.col + off[1]) return false;   // 成员未就位 → 等
        }
        return true;
    }

    // 解散阵型: 清除注册表与成员标记 (重组由 0.5s 阵型检测自动完成)
    _dissolveFormation(f) {
        this.formations.delete(f.fid);
        for (const id of [f.leaderId, ...f.memberIds]) {
            const m = this.units.find(x => x.id === id);
            if (m && m.formation && m.formation.fid === f.fid) m.formation = null;
        }
    }

    _startStep(u, cell, transit) {
        // ★ 阵型整体移动闸门: 领队必须等全体成员就位才起步 (阵型作为整体移动, 途中保持几何)
        if (!this._formationReady(u)) {
            // 闸门超时: 成员长时间无法就位 (地形绕路/被打乱) → 解散阵型, 领队按原指令继续走
            u._gateSince = u._gateSince || this.time;
            if (this.time - u._gateSince > 3) {
                u._gateSince = null;
                const f = u.order && u.order.fid ? this.formations.get(u.order.fid) : null;
                if (f) this._dissolveFormation(f);
                return true;
            }
            u._pathRetry = this.time + 0.25; u._followFails = 0; return false;
        }
        u._gateSince = null;
        // ★ 移动动画前置校验: 目标格此刻不可占 → 拒绝启动 (返回 false)。
        // 否则动画播完到点 _canOccupy 失败, 单位瞬移到目标格又弹回原位 = "移动动画回撤"。
        // transit: 该步只是路过 (路径还有后续格) — 碰撞模式 1 下允许穿过友方格
        if (!this._canOccupy(u, cell[0], cell[1], transit)) return false;
        const dr = Math.sign(cell[0] - u.row), dc = Math.sign(cell[1] - u.col);
        u.fromRow = u.row; u.fromCol = u.col;
        u.fromDir = u.dir;                     // 记录出发朝向: 动画期间脚印按旧朝向计算
        u.toRow = cell[0]; u.toCol = cell[1];
        u._stepTransit = !!transit;            // 本步是否只是路过: 到达时 _canOccupy 沿用 (穿越模式放行友方格)
        u._passing = false;                    // 已离开友方格, 穿越标记清除
        u.dir = dirOf(dr, dc);
        u._stepAtkUsed = false;                // 移动中自动攻击: 每步一次
        u.animDur = this._stepDur(u, cell);   // 步长计时: 移速 N → 2/N 秒/格 (地形另有倍率); MOVE_ANIM=false 时渲染层不做平滑插值, 到点直接瞬移
        u.animT = 0;
        u.state = 'moving';
        return true;
    }

    // 单格移动时长: 移速 N → 平原 2/N 秒; 山地 = 平原 × 3/2 (移速 2/3); 水域 = 平原 × 3 (移速 1/3)
    // 盾兵举盾移动: 平原 4 秒一格 (移速减半; 不举盾保持移速 2 = 1s/格)
    _stepDur(u, cell) {
        const terr = this._terrainAt(cell[0], cell[1]);
        const mult = RTS_TERRAIN_SPEED[terr.type] || 1;
        // 一字长蛇阵: 免疫山地减速; 阵速 = 阵内最慢单位移速 x1.5 (规则: 长蛇行军提速)
        if (u.formation && u.formation.kind === 'line') {
            const f = this.formations.get(u.formation.fid);
            let sp = u.def.speed;
            if (f) {
                let slow = 1e9;
                const lead = this.units.find(x => x.id === f.leaderId && !x.dead);
                if (lead) slow = Math.min(slow, lead.def.speed);
                for (const mid of f.memberIds) {
                    const m = this.units.find(x => x.id === mid && !x.dead);
                    if (m) slow = Math.min(slow, m.def.speed);
                }
                if (slow < 1e9) sp = slow * 1.5;
            }
            const m2 = terr.type === 'mountain' ? 1 : mult;
            return 2 / sp / m2;
        }
        if (u.type === 'shield_bearer' && u.shieldMode === 'erected') return 4 / mult;
        return 2 / u.def.speed / mult;
    }

    // 穿越退避: 单位压着友军格 (穿越中) 且下一步受阻 → 找最近可落位空格 (8 向 2 圈, 沿朝向优先)
    // 保证\"走过同一格\"后不会\"停留在同一格\" (用户规则: 同格不可停留 2+ 单位)
    _backOffCell(u) {
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const v = dirVec(u.dir);
        let best = null, bd = 1e9;
        for (let dr = -3; dr <= 3; dr++) {
            for (let dc = -3; dc <= 3; dc++) {
                if (!dr && !dc) continue;
                const r = u.row + dr, c = u.col + dc;
                if (r < 0 || r >= H || c < 0 || c >= W) continue;
                if (Math.abs(this._terrainAt(r, c).height - this._terrainAt(u.row, u.col).height) > 1) continue;   // 不能隔崖瞬移
                if (!this._canOccupy(u, r, c, false)) continue;   // 严格落位 (不压友军/敌/建筑)
                const score = Math.hypot(dr, dc) - 0.3 * (dr * v[0] + dc * v[1]);   // 沿当前朝向优先
                if (score < bd) { bd = score; best = [r, c]; }
            }
        }
        return best;
    }

    // 目标格被他人占用 → 在目标周围找最近的空闲格作为落脚点 (散开, 避免多单位囤积同一格)
    _findArrivalCell(u, tr, tc) {        const H = this.R.GRID_H, W = this.R.GRID_W;
        if (u.row === tr && u.col === tc) return [tr, tc];
        // 本可占用 (友方墙/己方营地/采矿目标等) → 不散开
        if (this._canOccupy(u, tr, tc)) return [tr, tc];
        let best = null, bd = 1e9;
        for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
            const rr = tr + dr, cc = tc + dc;
            if (rr < 0 || rr >= H || cc < 0 || cc >= W) continue;
            if (rr === u.row && cc === u.col) continue;
            if (!this.cellBlocked(rr, cc, u) && this._canOccupy(u, rr, cc)) {
                // 落脚点也要满足高度差 ≤ 1 (不能隔崖瞬移)
                if (Math.abs(this._terrainAt(rr, cc).height - this._terrainAt(u.row, u.col).height) > 1) continue;
                // 距离优先 + 轻微偏移偏好, 让同目标的单位分散到不同落脚点
                const d = Math.hypot(rr - u.row, cc - u.col) + 0.05 * (Math.abs(dr) + Math.abs(dc));
                if (d < bd) { bd = d; best = [rr, cc]; }
            }
        }
        return best || [tr, tc];
    }

    // 大单位寻路: 整个脚印的可过性 (含象兵踩踏)
    _footPassable(u, r, c, nd, fromR, fromC) {
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const cells = this._footCellsAt(r, c, nd, u.def);
        for (const [fr, fc] of cells) {
            if (fr < 0 || fr >= H || fc < 0 || fc >= W) return false;
            // 自身脚印格放行 (占用表 O(1) 自引用判断, 替代每邻居重算 _footCells)
            const e = this._unitAt(fr, fc);
            if (e === u) continue;
            // 高度: 每个脚印格与当前锚点高度差 ≤ 1
            if (Math.abs(this._terrainAt(fr, fc).height - this._terrainAt(fromR, fromC).height) > 1) return false;
            if (e) {
                if (e.player === u.player) return false;   // 友军不可过
                if (u.type === 'elephant_warrior') {
                    // 象兵踩踏: 重装/立盾盾兵不可踩, 推链须畅通 (主游戏 moveElephantWarrior)
                    if (e.type === 'knight' || e.type === 'elephant_warrior') return false;
                    if (e.type === 'shield_bearer' && e.shieldMode === 'erected') return false;
                    if (!this._trampleChainOk(u, fr, fc, nd)) return false;
                    continue;
                }
                return false;   // 床弩不可踩单位
            }
            if (this._inCamp(fr, fc, 1) || this._inCamp(fr, fc, 2)) {
                if (!this._inCamp(fr, fc, u.player)) return false;   // 敌方大营不可入
                continue;
            }
            const sc = this._subAt(fr, fc);
            if (sc) { if (sc.p !== u.player) return false; continue; }
            const tw = this._towerAt(fr, fc);
            if (tw) { if (tw.player !== u.player) return false; continue; }   // 敌方箭塔不可压, 己方可过
            const v = this._occAt(fr, fc);
            if (v === 3 || v === 4) { if (u.player !== (v === 3 ? 1 : 2)) return false; continue; }   // 敌方墙不可压
            if (v === 7 || v === 8) { if (u.player !== (v === 7 ? 1 : 2)) return false; continue; }   // 敌方盾牌防御区不可压
            if (v !== 0) return false;   // 矿石/其他
        }
        return true;
    }

    // 象兵踩踏推链校验 (主游戏 getPushChain): 沿移动方向的单位链须可推
    // — 骑士/象兵/立盾盾兵推不动; 链尾到地图边或山地 → 不可踩
    _trampleChainOk(u, r, c, dir) {
        const v = DIRS[dir % 8];
        const H = this.R.GRID_H, W = this.R.GRID_W;
        let rr = r, cc = c;
        while (true) {
            rr += v[0]; cc += v[1];
            if (rr < 0 || rr >= H || cc < 0 || cc >= W) return false;   // 链尾到地图边 → 不可推
            if (this._terrainAt(rr, cc).type === 'mountain') return false;   // 山挡推 (主游戏 getPushChain)
            const t = this._unitAt(rr, cc);
            if (!t) break;
            if (t.type === 'knight' || t.type === 'elephant_warrior') return false;   // 重装推不动
            if (t.type === 'shield_bearer' && t.shieldMode === 'erected') return false;   // 立盾推不动
        }
        return true;
    }

    // 象兵踩踏 (主游戏 moveElephantWarrior): 踏入敌格 → 16 伤/破甲4 + 沿移动方向推链
    // 被踩单位由 _trampleCandidates 在移动前捕获 (重建占用格后会被象兵脚印遮蔽)
    _trampleOnArrive(u, trampled) {
        if (!trampled || !trampled.length) return;
        const dr = Math.sign(u.toRow - u.fromRow), dc = Math.sign(u.toCol - u.fromCol);
        // 伤害 (主游戏: 16 伤破甲 4, 直接 applyDamage 不经盾牌拦截)
        for (const t of trampled) this._rawHit(u, t, u.def.meleeAtk || 16, u.def.meleePen || 4);
        // 推链 (主游戏 getPushChain 从被踩格下一格开始): 身后单位全部顺移一格 (从最远开始, pushChain.reverse())
        const chain = [];
        let rr = u.toRow + dr, cc = u.toCol + dc;
        while (true) {
            const t = this._unitAt(rr, cc);
            if (!t) break;
            if (t.id === u.id) { rr += dr; cc += dc; continue; }   // 跳过象兵自身脚印格
            chain.push(t);
            rr += dr; cc += dc;
        }
        for (let i = chain.length - 1; i >= 0; i--) {
            const t = chain[i];
            if (t.dead) continue;
            t.row += dr; t.col += dc;
            this._occDirty = true;
        }
        // 存活的被踩单位: 沿移动方向找空位让位 (跳过象兵脚印; 主游戏吞没幸存者, RTS 不允许重叠 → 让位)
        for (const t of trampled) {
            if (t.dead) continue;
            let nr = t.row + dr, nc = t.col + dc;
            for (let k = 0; k < 8; k++) {
                if (nr < 0 || nr >= this.R.GRID_H || nc < 0 || nc >= this.R.GRID_W) break;
                const occ = this._unitAt(nr, nc);
                if (!occ) {
                    t.row = nr; t.col = nc;
                    this._occDirty = true;
                    break;
                }
                if (occ.id === u.id) { nr += dr; nc += dc; continue; }   // 象兵脚印格: 继续找
                break;   // 他人占格: 让位失败 (保持原位, 主游戏吞没语义)
            }
        }
        this._log(u.player, `🐘 象兵#${u.id} 踩踏 ${trampled.length} 单位 (16伤/破甲4)`);
    }

    // 捕获移动目标脚印格上的敌单位 (占用格重建前调用 — 重建后它们会被象兵脚印遮蔽)
    _trampleCandidates(u) {
        const cells = this._footCellsAt(u.toRow, u.toCol, u.dir, u.def);
        const out = [];
        for (const [r, c] of cells) {
            const t = this._unitAt(r, c);
            if (t && t.id !== u.id && t.player !== u.player && !t.dead) out.push(t);
        }
        return out;
    }

    _planPath(u) {
        const t = u.order;
        if (!t) return;
        if (u._pathRetry && this.time < u._pathRetry) return;   // 堵路重试节流 0.5s
        // 目标格被占 → 就近散开 (修复: 部分位置囤积过多单位)
        const goal = this._findArrivalCell(u, t.targetR, t.targetC);
        const path = this._buildPath(u, goal[0], goal[1]);
        if (path && path.length) {
            u._planFails = 0;
            u.order.path = path;
            if (!this._startStep(u, path[0], path.length > 1)) {
                // 穿越中压友军格且下一步受阻 → 退避 (保留指令继续绕行)
                if (u._passing && this.R.COLLISION_MODE === 1) {
                    const bk = this._backOffCell(u);
                    if (bk) { this._startStep(u, bk, false); return; }
                }
                u.order.path = null;   // 目标格不可占 → 稍后重规划
                u._pathRetry = this.time + 0.5;
                return;
            }
            u.order.path.shift();
        } else if (Math.abs(u.row - t.targetR) + Math.abs(u.col - t.targetC) <= 1) {
            u.order = null;
            if (u._passing) { u._passing = false; const bk = this._backOffCell(u); if (bk) this._startStep(u, bk, false); }   // 穿越中: 退避出友军格
            u.state = 'idle';
        } else {
            u.order.path = null;   // 暂时无路
            // 连续多次规划失败 (目标不可达, 如敌营中心/被墙围死) → 放弃指令, 避免永久卡死压友军格
            u._planFails = (u._planFails || 0) + 1;
            if (u._planFails > 6) {
                u.order = null;
                if (u._passing) { u._passing = false; const bk = this._backOffCell(u); if (bk) this._startStep(u, bk, false); }
                u.state = 'idle';
                return;
            }
            u._pathRetry = this.time + 0.5;
        }
    }

    /* ───────────── 采矿 (规则二) ───────────── */
    _mineableOres(p) {
        return this.ores.filter(o => o.owner === 0 || o.owner === p);
    }

    _planMine(u) {
        if (u.def.noMine) return;   // 投掷者民夫: 不采矿
        if (this._countUnits(u.player) === 0) return;
        if (u._mineRetry && this.time < u._mineRetry) return;   // 待命重试节流
        // 就近选矿 (跳过已被其他单位占用的矿; 金矿/铁矿均可采, 各自结算)
        const os = this._mineableOres(u.player)
            .filter(o => !this.units.some(x => x !== u && !x.dead && x.row === o.row && x.col === o.col))
            .sort((a, b) =>
                Math.hypot(a.row - u.row, a.col - u.col) - Math.hypot(b.row - u.row, b.col - u.col));
        for (const o of os) {
            if (u.row === o.row && u.col === o.col) { // 已在矿上
                u.mining = { oreId: o.id, phase: 'wait', timer: u.def.mineWait || this.R.ORE_MINE_WAIT };
                u.state = 'mining';
                return;
            }
            const first = this._stepPath(u, o.row, o.col);
            if (first) {
                u.mining = { oreId: o.id, phase: 'toOre', timer: 0 };
                if (!this._startStep(u, first.cell, first.transit)) {
                    if (u._passing && this.R.COLLISION_MODE === 1) {
                        const bk = this._backOffCell(u);
                        if (bk) { this._startStep(u, bk, false); return; }
                    }
                    u._mineRetry = this.time + 0.3;   // 目标格不可占 → 稍后重试
                    return;
                }
                return;
            }
        }
        // 无矿可采: 原地待命 (1s 后重试)
        u.mining = null;
        u._mineRetry = this.time + 1;
    }

    _nearCamp(r, c, p) {
        const cp = this.camps[p];
        return Math.max(Math.abs(r - cp.row), Math.abs(c - cp.col)) <= 3 && !this._inCamp(r, c, p);
    }

    _updateMining(u, dt) {
        const m = u.mining;
        if (!m) { u.state = 'idle'; return; }   // 采矿被打断 (大力士抛掷等): 恢复待命
        if (m.phase === 'wait') {
            m.timer -= dt;
            if (m.timer <= 0) {
                // 停顿完成 → 回大营送达
                m.phase = 'toCamp';
                this._resumeMine(u);
            }
        } else if (m.phase === 'toCamp') {
            // 上一步寻路失败后单位会停在 toCamp: 每 tick 重试，否则民夫永久卡死占矿
            this._resumeMine(u);
        }
    }

    _deliver(u) {
        const m = u.mining;
        const o = this.ores.find(x => x.id === m.oreId);
        const mult = u.def.mineYield || 1;   // 健壮民夫: 3 倍产出
        const iron = !!(o && o.kind === 'iron');
        const gold = iron ? 0 : this.R.MINE_YIELD.gold * mult;
        const ore = iron ? this.R.MINE_YIELD.ore * mult : 0;
        const ring = this._ringAt(u.player, u.row, u.col);
        if (ring) {
            // 投掷者方阵: 资源直接入库 + 投掷动画 (四角投掷者向大营抛投)
            this.players[u.player].gold += gold;
            this.players[u.player].ore += ore;
            this.stats[u.player].goldEarned += gold;
            this.stats[u.player].oreMined += ore;
            const cp = this.camps[u.player];
            for (const [fr, fc] of ring.cells) {
                this.fx.push({ type: 'attack', kind: 'throw', player: u.player, fr, fc, tr: cp.row, tc: cp.col, t: this.time });
            }
            this._log(u.player, `${u.def.name}经投掷者方阵投送入库: +${gold}金${ore ? '+' + ore + '矿' : ''}`);
        } else if (iron) {
            this.players[u.player].ore += ore;
            this.stats[u.player].oreMined += ore;
            this._log(u.player, `${u.def.name}送达铁矿: +${ore}矿`);
        } else {
            this.players[u.player].gold += gold;
            this.stats[u.player].goldEarned += gold;
            this._log(u.player, `${u.def.name}送达金矿: +${gold}金`);
        }
        u.mining = null;
        u.state = 'idle';
        if (!u.script) this._planMine(u);   // 脚本采矿民夫: 送达后回脚本续采 (固定矿点); 普通民夫: 继续自动找矿
    }

    /* ───────────── 投掷者方阵 (本体 thrower_manager + checkThrowerFormations 移植) ───────────── */
    // 4 个投掷者民夫围 3x2 (水平) 或 2x3 (垂直) 环, 中间 2 格必须为空;
    // active: 阵中心 12 格内 (切比雪夫) 有己方营地 (大营/次级营地) → 回营民夫改投中间格, 到阵直接入库
    _scanThrowerRings() {
        const R = this.R, W = R.GRID_W, H = R.GRID_H;
        const rings = [];
        const uAt = (r, c) => {
            if (r < 0 || c < 0 || r >= H || c >= W) return null;
            const v = this._unitAt(r, c);
            return v && !v.dead ? v : null;
        };
        const isThrower = u => !!(u && u.type === 'thrower_civilian');
        const mkRing = (corners, middle, p) => {
            const center = middle[0];
            // 入库条件: 阵中心 12 格内 (切比雪夫) 有己方营地 (大营/次级营地, 存活) — 与敌方位置无关
            const cp = this.camps[p];
            let active = false;
            if (cp && cp.hp > 0 && Math.max(Math.abs(cp.row - center[0]), Math.abs(cp.col - center[1])) <= 12) active = true;
            if (!active && cp) {
                for (const s of cp.subs) {
                    if (s.hp > 0 && Math.max(Math.abs(s.row - center[0]), Math.abs(s.col - center[1])) <= 12) { active = true; break; }
                }
            }
            rings.push({ player: p, cells: corners.map(([r, c]) => [r, c]), middle: middle.map(([r, c]) => [r, c]), center: [center[0], center[1]], active });
        };
        // 水平 3x2 环: 四角投掷者, 中行 2 格空
        for (let r = 0; r < H - 2; r++) for (let c = 0; c < W - 1; c++) {
            const tl = uAt(r, c), tr = uAt(r, c + 1), bl = uAt(r + 2, c), br = uAt(r + 2, c + 1);
            if (isThrower(tl) && isThrower(tr) && isThrower(bl) && isThrower(br) &&
                !uAt(r + 1, c) && !uAt(r + 1, c + 1) &&
                tl.player === tr.player && tl.player === bl.player && tl.player === br.player) {
                mkRing([[r, c], [r, c + 1], [r + 2, c], [r + 2, c + 1]], [[r + 1, c], [r + 1, c + 1]], tl.player);
            }
        }
        // 垂直 2x3 环: 四角投掷者, 中列 2 格空
        for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 2; c++) {
            const tl = uAt(r, c), bl = uAt(r + 1, c), tr = uAt(r, c + 2), br = uAt(r + 1, c + 2);
            if (isThrower(tl) && isThrower(bl) && isThrower(tr) && isThrower(br) &&
                !uAt(r, c + 1) && !uAt(r + 1, c + 1) &&
                tl.player === bl.player && tl.player === tr.player && tl.player === br.player) {
                mkRing([[r, c], [r + 1, c], [r, c + 2], [r + 1, c + 2]], [[r, c + 1], [r + 1, c + 1]], tl.player);
            }
        }
        this.throwerRings = rings;
    }

    _nearestActiveRing(player, r, c) {
        let best = null, bd = 1e9;
        for (const ring of this.throwerRings) {
            if (ring.player !== player || !ring.active) continue;
            const d = Math.hypot(ring.center[0] - r, ring.center[1] - c);
            if (d < bd) { bd = d; best = ring; }
        }
        return best;
    }

    // 民夫当前所在格是否为某激活方阵的中间格 (到阵即入库)
    _ringAt(player, r, c) {
        for (const ring of this.throwerRings) {
            if (ring.player !== player || !ring.active) continue;
            if (ring.middle.some(([mr, mc]) => mr === r && mc === c)) return ring;
        }
        return null;
    }

    /* ───────────── 攻击 (规则一/三/五) ───────────── */

    // 水域限制: 单位当前所在格 (移动中=目标格) 为水域 → 不能攻击/组阵型
    _onWater(u) {
        const r = u.state === 'moving' ? u.toRow : u.row;
        const c = u.state === 'moving' ? u.toCol : u.col;
        return this._terrainAt(r, c).type === 'water';
    }

    // 治疗师: 治疗射程内受伤友军 (主游戏 healer_manager 移植: 最多 3 目标各 +6, 冷却 3 回合; 不耗矿)
    // 治疗不要求朝向 (站后排治疗, 方向仍由移动决定)
    _healerHeal(u) {
        const def = u.def;
        if (u.cool > 0 || u.reloadT > 0) return false;
        const friends = this._unitsByPlayer(u.player)
            .filter(f => f !== u && f.hp < f.maxHp)
            .sort((a, b) => this._dist(u, a) - this._dist(u, b));
        const targets = [];
        for (const f of friends) {
            if (this._dist(u, f) <= def.range + 0.4) { targets.push(f); if (targets.length >= 3) break; }
        }
        if (!targets.length) return false;
        u.state = 'attacking'; u.animT = 0;
        u.cool = def.cooldown || 6.0;
        u._lastAtkT = this.time;
        this.stats[u.player].attacks++;
        for (const f of targets) {
            const heal = 6;
            f.hp = Math.min(f.maxHp, f.hp + heal);
            this.fx.push({ type: 'heal', player: u.player, r: f.row, c: f.col, t: this.time });
        }
        this._log(u.player, `✨ 治疗师#${u.id} 治疗 ${targets.length} 名友军 (+6)`);
        return true;
    }

    // ★ 自动攻击 (规则): autoAttack 单位在移动中攻击范围与敌人重合 → 自动攻击, 不影响移动
    // — 象兵: 近战扇形 + 远程射线 (各自 2s 独立冷却)
    // — 骑士: 每步最多攻击一次 (被动攻击无攻击间隔)
    // — 长矛兵: autoAttackStationary → 仅静止自动攻击, 移动中不攻击
    _tryMoveAutoAttack(u) {
        const def = u.def;
        if (!def.autoAttack || def.autoAttackStationary) return false;
        if (this._onWater(u)) return false;   // 水域限制: 水中不能攻击
        const savedState = u.state, savedAnimT = u.animT;
        let ok = false;
        if (u.type === 'elephant_warrior') {
            ok = this._elephantAttack(u);
        } else {
            if (u._stepAtkUsed) return false;   // 每步一次, 防每帧刷攻击
            const t = this._findTarget(u);
            if (!t) return false;
            ok = this._doAttack(u, t);
            if (ok) u._stepAtkUsed = true;
        }
        // 恢复移动状态: 攻击动画/装填不打断移动
        u.state = savedState;
        u.animT = savedAnimT;
        return ok;
    }

    _tryAttack(u, dt, forced) {
        const def = u.def;
        if (def.noAttack) return false;   // 投掷者民夫等: 不能攻击
        // 箭塔驻军 (弓手/弩手): 类似床弩的全向贯穿射线 (射程-2), 内部自管冷却
        if (this._garrisonTower(u)) return this._towerAttack(u);
        // 水域限制: 水中的单位不能攻击
        if (this._onWater(u)) return false;
        // 治疗师: 治疗射程内受伤友军 (不参与攻击)
        if (u.type === 'healer') return this._healerHeal(u);
        // 象兵/床弩: 复合攻击流程 (近战扇形+远程射线 / 贯穿射线), 内部自管冷却
        if (u.type === 'elephant_warrior') return this._elephantAttack(u);
        if (u.type === 'ballista') return this._ballistaAttack(u);
        // 大力士: 抛掷阵型优先 (本体 units/strongman_manager.js 移植 — 隔 1 空格双大力士把敌方单位抛出 6~7 格)
        if (u.type === 'strongman' && u.cool <= 0 && u.reloadT <= 0 && this._strongmanThrow(u)) return true;
        if (def.noAttack) return false;   // 盾兵: 不能攻击 (只掩护)
        // 冷却/装填/冲锋中 (被动攻击单位移后攻击不受冷却限制, 规则一)
        if (!(def.passiveAttack && forced)) {
            if (u.cool > 0 || u.reloadT > 0) return false;
        }
        if (u.state === 'moving') return false;
        // 被动攻击单位: 每移动一次攻击一次, 无攻击间隔; 但空闲时也防御 (1s 节流)
        if (def.passiveAttack && !forced) {
            if (u._lastAtkT !== undefined && this.time - u._lastAtkT < 1.0) return false;
        }
        const t = this._findTarget(u);
        if (!t) { this._faceTarget(u); return false; }   // 打不到 → 转身瞄准, 下帧再打
        return this._doAttack(u, t);
    }

    // ★ 大力士抛掷阵型 (本体 strongman_manager 移植): 两名大力士同列/同行、相隔 1 个空格;
    // 间隔格侧翼 (垂直方向) 的敌方单位被抛离 6 格 (横向抛) / 7 格 (竖向抛)。
    // 纯位移不造成伤害; 路径上单位被顺推一格 (推链); 不抛入水域/营地/城墙/箭塔/越界/软预订格。
    _strongmanThrow(u) {
        if (u.type !== 'strongman' || u.state === 'moving') return false;
        const H = this.R.GRID_H, W = this.R.GRID_W;
        const cannotLand = (r, c) => {
            if (r < 0 || r >= H || c < 0 || c >= W) return true;
            if (this._terrainAt(r, c).type === 'water') return true;   // 不抛入水域
            if (this._wallAt(r, c) || this._towerAt(r, c)) return true;
            if (this._subAt(r, c) || this._inCamp(r, c, 1) || this._inCamp(r, c, 2)) return true;
            if (this._resvAt(r, c, null)) return true;   // 他人正移入的格
            return false;
        };
        // 4 主向找搭档 (距离 2, 中间格为空)
        for (const [dr, dc] of [[0, 2], [0, -2], [2, 0], [-2, 0]]) {
            const pr = u.row + dr, pc = u.col + dc;
            if (pr < 0 || pr >= H || pc < 0 || pc >= W) continue;
            const partner = this._unitAt(pr, pc);
            if (!partner || partner.dead || partner.player !== u.player || partner.type !== 'strongman') continue;
            const gr = u.row + dr / 2, gc = u.col + dc / 2;
            if (this._unitAt(gr, gc)) continue;   // 间隔格须为空
            const vertical = dr !== 0;             // 竖向搭档 → 抛横向; 横向搭档 → 抛竖向
            const flanks = vertical ? [[gr, gc - 1], [gr, gc + 1]] : [[gr - 1, gc], [gr + 1, gc]];
            for (const [tr, tc] of flanks) {
                const t = this._unitAt(tr, tc);
                if (!t || t.dead || t.player === u.player || t.def.foot || t.shieldMode === 'erected') continue;
                // 抛出方向: 目标在间隔格左侧 → 向右抛 (远离间隔); 上方 → 向下抛
                let dR = 0, dC = 0;
                if (vertical) { dC = tc < gc ? 1 : -1; } else { dR = tr < gr ? 1 : -1; }
                const dist = vertical ? 6 : 7;   // 本体: 横向抛 6 格 / 竖向抛 7 格
                let finalR = t.row, finalC = t.col;
                for (let i = 1; i <= dist; i++) {
                    const nr = t.row + dR * i, nc = t.col + dC * i;
                    if (cannotLand(nr, nc)) break;
                    const blocker = this._unitAt(nr, nc);
                    if (blocker && !blocker.dead) {
                        // 推链: 挡路单位顺移一格 (空位可入时); 否则目标停在挡路者前一格
                        const br = nr + dR, bc = nc + dC;
                        if (!cannotLand(br, bc) && !this._unitAt(br, bc)) {
                            blocker.row = br; blocker.col = bc;
                            blocker.height = this._terrainAt(br, bc).height;
                            if (blocker.order) blocker.order = null;
                            if (blocker.mining) blocker.mining = null;
                            if (blocker.state === 'mining' || blocker.state === 'moving') { blocker.state = 'idle'; blocker.animT = 0; }   // 采矿/赶路中断
                            this._occDirty = true;
                        }
                        break;
                    }
                    finalR = nr; finalC = nc;
                }
                if (finalR === t.row && finalC === t.col) continue;   // 无处可抛
                const oR = t.row, oC = t.col;
                t.row = finalR; t.col = finalC;
                t.height = this._terrainAt(finalR, finalC).height;
                t.order = null; t.engagePath = null;
                if (t.mining) { t.mining = null; t._mineRetry = this.time + 0.5; }   // 打断采矿
                if (t.state === 'moving' || t.state === 'mining') { t.state = 'idle'; t.animT = 0; }
                this._occDirty = true;
                u.cool = 2.0; u.state = 'attacking'; u.animT = 0;
                u._lastAtkT = this.time;
                this.stats[u.player].attacks++;
                this.fx.push({ type: 'attack', player: u.player, fr: u.row, fc: u.col, tr: finalR, tc: finalC, t: this.time });
                this._log(u.player, `💪 大力士#${u.id} 抛出 ${t.def.name}#${t.id} (${oR},${oC})→(${finalR},${finalC})`);
                return true;
            }
        }
        return false;
    }

    _doAttack(u, target) {
        const def = u.def;
        // 箭塔驻军: 灵活射击
        if (this._garrisonTower(u)) return this._towerAttack(u);
        // 象兵/床弩: 完整复刻攻击流程 (见 _elephantAttack/_ballistaAttack)
        if (u.type === 'elephant_warrior' || u.type === 'ballista') return this._specialAttack(u, target);
        const pl = this.players[u.player];
        // 远程消耗矿石: 每四次攻击 1 矿 (规则三; 轻骑兵近战命中不消耗)
        // (2→4 次: 远程过多时矿石净产出为负 → 床弩/骑士 16 矿永远攒不出, 经济死锁)
        if (def.rangedCost && !target.meleeHit) {
            u.attackCount++;
            if (u.attackCount % 4 === 0) {
                if (pl.ore < 1) { u.attackCount--; return false; }
                pl.ore--;
            }
        }
        // 床弩: 每炮 6 矿
        if (def.shotOre && !target.meleeHit) {
            if (pl.ore < def.shotOre) return false;
            pl.ore -= def.shotOre;
        }
        // 转向目标: 近战攻击前面向目标; 远程方向由上次移动决定, 攻击前不自由转身
        // (例外: 箭塔驻军/床弩 自由射击; 破甲锥手固有规则不自动转身, 靠走位)
        const freeTurn = this._garrisonTower(u) || u.type === 'ballista' || u.type === 'elephant_warrior';
        if (u.type !== 'armor_destroyer' && (def.range === 1 || freeTurn) &&
            !this._face(u, dirOf(Math.sign(target.row - u.row), Math.sign(target.col - u.col)))) return false;
        u.state = 'attacking';
        u.animT = 0;
        // 冷却: 被动类短冷却 1s (长矛楔形 3~4 格拒止), 其余标准 2s
        u.cool = def.passiveAttack ? 1.0 : (def.cooldown || 2.0);
        u.reloadT = def.reload || 0;   // 先播 0.3s 攻击动画, _updateUnit 结束后自动转 reloading 装填
        u._lastAtkT = this.time;
        this.stats[u.player].attacks++;

        // 伤害结算: 原始攻击力(阵型加成) — 目标护甲值 (只减一次)
        // 阵型攻击力: 战斧兵楔形固定 12, 其余 = 基础攻击 + 阵型加成
        // 长矛兵特殊伤害公式 (本体 spearman_manager.js 移植): 6 + x*(⌊x/4⌋+1)
        // 本体 x = 攻击方+目标上回合移动格数之和; RTS 无回合概念 → x = 双方移速之和 (相对接近速度)
        const baseDmg = (t) => {
            if (u.type === 'spearman') {
                const x = u.def.speed + (t.def ? t.def.speed : 0);
                return 6 + x * (Math.floor(x / 4) + 1);
            }
            if (def.aoe) return def.aoe;
            if (def.formAtk && u.formation && u.formation.kind === 'wedge') return def.formAtk;
            return def.atk;   // 与主游戏一致：阵型不加固定伤害（只改变攻击范围/资格）
        };
        let targets = [target];
        if (u.type === 'sword_warrior') {
            // 剑兵范围攻击: 攻击区域内所有敌方单位 (不只目标格一个) — 区域 = 传统阵 2x2 框外两端各 2x2
            // 修复: 保留建筑目标 (营地/城墙/箭塔不在 _enemies 列表, 否则打建筑时目标被替换掉)
            const area = this.pairGapCells(u);
            if (area) {
                const set = new Set(area.map(([r, c]) => r * 1000 + c));
                const all = this._enemies(u.player).filter(e => set.has(e.row * 1000 + e.col));
                targets = [target, ...all.filter(e => e !== target)];
            }
        } else if (def.aoe) {
            for (const e of this._enemies(u.player)) {
                if (e !== target && Math.abs(e.row - target.row) <= 1 && Math.abs(e.col - target.col) <= 1) targets.push(e);
            }
        }
        // 远程攻击标记: 传给 _rawHit 决定建筑远程护甲 (箭塔4/城墙6/营地3); 近战命中不标记
        const isRanged = def.range > 1 && !target.meleeHit;
        for (const t of targets) {
            this._applyHit(u, t, baseDmg(t), def.pen || 0, isRanged);   // 立盾拦截 + 护甲/穿透/碎甲 (GAME_RULES 公式)
        }
        // 大力士冲击: 目标后移一格 (仅单位; 立盾盾兵免疫冲击)
        // 落点用严格 _canOccupy (transit=false): 碰撞模式 1 下也不能把目标推进友军格/盾区
        if (def.impact && !target.camp && !target.wall && !target.sub && !target.tower && target.shieldMode !== 'erected') {
            const v = dirVec(u.dir);
            const nr = target.row + v[0], nc = target.col + v[1];
            if (nr >= 0 && nr < this.R.GRID_H && nc >= 0 && nc < this.R.GRID_W && this._canOccupy(target, nr, nc)) {
                target.row = nr; target.col = nc;
            }
        }
        const tname = target.camp ? '敌方大营' : target.wall ? '敌方城墙' : target.sub ? ('敌方' + target.sub.name) : target.tower ? '敌方箭塔' : (target.def.name + '#' + target.id);
        this._log(u.player, `${def.name}#${u.id} 攻击 → ${tname}`);
        this.fx.push({ type: 'attack', player: u.player, fr: u.row, fc: u.col, tr: target.row, tc: target.col, t: this.time });
        return true;
    }

    _damageUnit(t, dmg, attacker) {
        // 攻营门槛: 未满足前置攻陷条件时营地不受伤害 (前线营 → 次级营 → 大营)
        if ((t.camp || t.sub) && !this._canDamage(attacker ? attacker.player : 0, t)) return;
        if (t.camp) {
            const cp = t.player;
            cp.hp -= dmg;
            this.stats[attacker.player].dmg += dmg;
            if (cp.hp <= 0) {
                cp.hp = 0;
                this.over = { winner: attacker.player, reason: '敌方大营被摧毁' };
                this._log(attacker.player, `🏁 敌方大营被摧毁! 玩家${attacker.player} 获胜`);
            }
            return;
        }
        if (t.sub) {
            const s = t.sub;
            s.hp -= dmg;
            this.stats[attacker.player].dmg += dmg;
            if (s.hp <= 0) {
                s.hp = 0;
                const subs = this.camps[t.player].subs;
                const i = subs.indexOf(s);
                if (i >= 0) subs.splice(i, 1);
                for (const [r, c] of s.cells) this._subCells.delete(r * 1000 + c);
                this._occDirty = true;
                this._log(attacker.player, `🏚 ${s.name}被摧毁 @(${s.row},${s.col})`);
                this.fx.push({ type: 'death', player: attacker.player, r: t.row, c: t.col, t: this.time });
            }
            return;
        }
        if (t.wall) {
            const w = t.wall;
            w.hp -= dmg;
            this.stats[attacker.player].dmg += dmg;
            if (w.hp <= 0) {
                w.hp = 0;
                const i = this.walls.indexOf(w);
                if (i >= 0) this.walls.splice(i, 1);
                this._occDirty = true;
                this._log(attacker.player, `🏚 城墙被摧毁 @(${w.row},${w.col})`);
                this.fx.push({ type: 'death', player: attacker.player, r: t.row, c: t.col, t: this.time });
            }
            return;
        }
        if (t.tower) {
            const tw = t.tower;
            tw.hp -= dmg;
            this.stats[attacker.player].dmg += dmg;
            if (tw.hp <= 0) {
                tw.hp = 0;
                const i = this.towers.indexOf(tw);
                if (i >= 0) this.towers.splice(i, 1);
                this._occDirty = true;
                this._log(attacker.player, `🗼 箭塔被摧毁 @(${tw.row},${tw.col})`);
                this.fx.push({ type: 'death', player: attacker.player, r: t.row, c: t.col, t: this.time });
            }
            return;
        }
        t.hp -= dmg;
        this.stats[attacker.player].dmg += dmg;
        if (t.hp <= 0) {
            t.hp = 0; t.dead = true;
            this._occDirty = true;   // 尸体清出占用格
            this.stats[attacker.player].kills++;
            this._log(attacker.player, `💀 击杀 ${t.def.name}#${t.id}`);
            this.fx.push({ type: 'death', player: attacker.player, r: t.row, c: t.col, t: this.time });
        }
    }

    /* ───────────── 象兵 / 床弩 (主游戏完整复刻) ───────────── */
    // 转向 (大单位: 象兵脚印随朝向旋转, 新脚印须可占; 床弩 3x3 旋转不变, 直接转)
    _face(u, nd) {
        nd = ((nd % 8) + 8) % 8;
        // 象兵: 只能面朝上下左右 (规则: 只能直向移动) — 斜向归约到顺时针侧主向 (同盾兵举盾)
        if (u.def.foot === 2 && nd % 2 === 1) nd = (nd + 1) % 8;
        if (u.dir === nd) return true;
        if (u.def.foot === 2) {
            // 象兵: 脚印随朝向旋转 (主游戏 updateOccupiedCells) — 新脚印格须可占
            const cells = this._footCellsAt(u.row, u.col, nd, u.def);
            for (const [r, c] of cells) {
                if (r === u.row && c === u.col) continue;   // 锚点自占
                const v = this._occAt(r, c);
                if (v === 1 || v === 2) return false;        // 他人占格不可旋入
                if (v === 3 || v === 4) { if (u.player !== (v === 3 ? 1 : 2)) return false; continue; }
                if (v === 5) {
                    if (!(this._inCamp(r, c, u.player) || (this._subAt(r, c) || {}).p === u.player)) return false;
                    continue;
                }
                if (v !== 0) return false;
            }
            u.dir = nd;
            this._occDirty = true;
            return true;
        }
        u.dir = nd;
        if (u.def.foot) this._occDirty = true;   // 床弩: 3x3 旋转不变, 无占用变化 (脏标记无害)
        return true;
    }

    // 复合攻击分发 (直调 _doAttack 也走完整流程)
    _specialAttack(u, explicitTarget) {
        if (u.type === 'ballista') return this._ballistaAttack(u, explicitTarget);
        if (u.type === 'elephant_warrior') return this._elephantAttack(u, explicitTarget);
        return false;
    }

    // 床弩: 贯穿射线 (主游戏 ballista_manager 移植) — 沿朝向射线命中路径上所有敌人
    _ballistaAttack(u, explicitTarget) {
        const def = u.def;
        // 直调 (_doAttack 显式目标) = 强制攻击, 不检查冷却; AI 路径 (_tryAttack) 走冷却
        if (!explicitTarget && (u.cool > 0 || u.reloadT > 0)) return false;
        // 朝向: 显式目标 (直调) 或自动瞄准"命中敌方单位最多的直线"
        let t = explicitTarget;
        if (t) {
            const dr = t.row - u.row, dc = t.col - u.col;
            if (dr === 0 && dc === 0) return false;
            // 自由旋转 (主游戏 crossbowRotation): 弩弓任意角度, 射线沿该角度; 底座仍按 8 向
            u.angleDeg = Math.atan2(dr, dc) * 180 / Math.PI;
        } else {
            const best = this._ballistaBestAim(u);
            if (!best) return false;
            t = best.first;
            u.angleDeg = best.angleDeg;
        }
        if (!this._face(u, dirOf(Math.sign(t.row - u.row), Math.sign(t.col - u.col)))) return false;
        const targets = this._findRayTargets(u);
        if (!targets.length) return false;
        // 直调语义: 显式目标必须命中 (即使不在重算后的射线上)
        if (explicitTarget && !targets.some(x => x.row === explicitTarget.row && x.col === explicitTarget.col)) {
            targets.unshift(explicitTarget);
        }
        const pl = this.players[u.player];
        if (pl.ore < (def.shotOre || 0)) return false;   // 每炮耗矿 (命令.txt: 攻击1次消耗矿石6)
        pl.ore -= def.shotOre || 0;
        u.state = 'attacking'; u.animT = 0;
        u.cool = def.cooldown || 6.0;        // 冷却 3 回合 = 6s (主游戏 ballistaAttackCooldown = 3)
        u.reloadT = def.reload || 0;         // 装填动画 2s (主游戏 3 次上弦状态机 → RTS 装填条)
        u._lastAtkT = this.time;
        this.stats[u.player].attacks++;
        for (const tg of targets) this._applyHit(u, tg, def.atk, 0, true);   // 远程: 建筑远程护甲
        this._log(u.player, `床弩#${u.id} 贯穿射击 → ${targets.length} 目标 (耗矿 ${def.shotOre || 0})`);
        const last = targets[targets.length - 1];
        this.fx.push({ type: 'attack', kind: 'bolt', player: u.player, fr: u.row, fc: u.col, tr: last.row, tc: last.col, t: this.time });
        return true;
    }

    // 床弩射线目标: 路径上所有敌方单位/大营/次级营地/城墙 (敌人不挡射线, 主游戏 getBallistaAttackTargets)
    // range 可覆盖 (箭塔驻军: 射程-2)
    _findRayTargets(u, range) {
        const def = u.def;
        if (range === undefined) range = def.range;
        const targets = [];
        // 床弩/箭塔驻军自由旋转: 沿 angleDeg 任意角度超覆盖采样 (主游戏 _cellsOnLine 移植, 不漏格);
        // 其他单位 (象兵等) 仍沿 8 向 dirVec
        const useAngle = (u.type === 'ballista' || this._garrisonTower(u)) && u.angleDeg !== undefined;
        const rad = useAngle ? u.angleDeg * Math.PI / 180 : 0;
        const v = useAngle ? null : dirVec(u.dir);
        const ec = this.camps[u.player === 1 ? 2 : 1];
        const ah = u.height || 0;
        const seen = new Set();
        let cells;
        if (useAngle) {
            const endR = u.row + Math.round(Math.sin(rad) * range);
            const endC = u.col + Math.round(Math.cos(rad) * range);
            cells = this._rayCells(u.row, u.col, endR, endC);
        } else {
            cells = [];
            for (let i = 1; i <= range; i++) cells.push([u.row + v[0] * i, u.col + v[1] * i]);
        }
        for (const [r, c] of cells) {
            if (useAngle && r === u.row && c === u.col) continue;   // 超覆盖含起点, 跳过自身格
            if (r < 0 || r >= this.R.GRID_H || c < 0 || c >= this.R.GRID_W) break;
            if (def.heightBlocked) {
                const terr = this._terrainAt(r, c);
                if (terr.height > ah) break;   // 高地阻挡 (主游戏: cellData.height > attackerHeight → break)
            }
            if (Math.abs(r - ec.row) <= 2 && Math.abs(c - ec.col) <= 2) {
                if (this._canDamage(u.player, { camp: true, player: ec })) targets.push({ camp: true, player: ec, row: r, col: c });
                break;   // 大营挡射线 (RTS 营地规则)
            }
            const sc = this._subAt(r, c);
            if (sc) {
                if (sc.p !== u.player && this._canDamage(u.player, { sub: sc.sub, player: sc.p })) targets.push({ sub: sc.sub, player: sc.p, row: r, col: c });
                break;
            }
            const w = this._wallAt(r, c);
            if (w) {
                if (w.player !== u.player) targets.push({ wall: w, row: r, col: c });
                break;
            }
            const tw = this._towerAt(r, c);
            if (tw) {
                // 箭塔驻军: 穿过自身驻守的塔格不挡射线 (旧 _towerRayTargets 规则)
                if (tw === this._garrisonTower(u)) continue;
                if (tw.player !== u.player) targets.push({ tower: tw, row: r, col: c });
                break;
            }
            const t = this._unitAt(r, c);
            if (t && !t.dead && t.player !== u.player && !seen.has(t)) { seen.add(t); targets.push(t); }   // 敌人全部命中, 不挡射线 (目标=单位对象)
        }
        return targets;
    }

    // 床弩自动瞄准: 尝试射程内每个敌方单位/敌营方向, 选命中敌方单位最多的直线
    // (主游戏 ballista_manager._findBestAim 移植; 床弩弩头可旋转到任意方向)
    // range 可覆盖 (箭塔驻军: 射程-2)
    // u.siegePrefer (AI 战术"床弩优先攻击建筑"): 有建筑线 → 建筑价值优先 (营地>次级营地>箭塔>城墙),
    //   无建筑线 → 回退默认单位线 (避免空转不开炮)
    _ballistaBestAim(u, range) {
        const def = u.def;
        if (range === undefined) range = def.range;
        const candidates = [];
        const myP = u.player;
        const rSq = (range + 0.5) * (range + 0.5);
        const inR = (r, c) => {
            const dr = r - u.row, dc = c - u.col;
            return dr * dr + dc * dc <= rSq;
        };
        for (const e of this._enemies(myP)) {
            const dr = e.row - u.row, dc = e.col - u.col;
            if (dr === 0 && dc === 0) continue;
            if (!inR(e.row, e.col)) continue;
            candidates.push({ row: e.row, col: e.col });
        }
        // 敌大营作为攻坚候选 (RTS: 大营 5x5 挡射线)
        const ec = this.camps[myP === 1 ? 2 : 1];
        if (ec) {
            for (let r = ec.row - 2; r <= ec.row + 2; r++) {
                for (let c = ec.col - 2; c <= ec.col + 2; c++) {
                    if (inR(r, c)) candidates.push({ row: r, col: c });
                }
            }
            // 床弩优先攻击建筑: 次级营地/箭塔/城墙格也作为候选方向
            if (u.siegePrefer) {
                for (const s of ec.subs) for (const [r, c] of s.cells) if (inR(r, c)) candidates.push({ row: r, col: c });
                for (const w of this.walls) if (w.player !== myP) for (const [r, c] of w.cells) if (inR(r, c)) candidates.push({ row: r, col: c });
                for (const tw of this.towers) if (tw.player !== myP) for (const [r, c] of tw.cells) if (inR(r, c)) candidates.push({ row: r, col: c });
            }
        }
        const prev = u.angleDeg;
        const lines = [];
        const seen = new Set();
        for (const cand of candidates) {
            const ang = Math.atan2(cand.row - u.row, cand.col - u.col) * 180 / Math.PI;
            const key = ang.toFixed(2);
            if (seen.has(key)) continue;
            seen.add(key);
            u.angleDeg = ang;
            const targets = this._findRayTargets(u, range);
            if (!targets.length) continue;
            let units = 0, valueSum = 0, firstDist = Infinity, bScore = 0;
            const bSeen = new Set();
            for (const tg of targets) {
                if (tg.camp || tg.sub || tg.wall || tg.tower) {
                    // 建筑按"命中不同建筑数"计 (同建筑多格只计一次; 建筑权重: 大营5 次级营4 箭塔3 城墙2)
                    const bKey = tg.camp ? 'camp' : tg.sub ? 'sub:' + tg.sub.id : tg.wall ? 'wall:' + tg.wall.id : 'tower:' + tg.tower.id;
                    if (!bSeen.has(bKey)) { bSeen.add(bKey); bScore += tg.camp ? 5 : tg.sub ? 4 : tg.tower ? 3 : 2; }
                    continue;
                }
                units++;
                valueSum += (tg.def && tg.def.price) ? tg.def.price[0] : 6;
                const d = Math.abs(tg.row - u.row) + Math.abs(tg.col - u.col);
                if (d < firstDist) firstDist = d;
            }
            lines.push({ ang, targets, units, valueSum, firstDist, bScore });
        }
        u.angleDeg = prev;
        // 床弩优先攻击建筑: 有建筑线 → 建筑价值优先; 无建筑线 → 回退默认单位线
        if (u.siegePrefer) {
            const withB = lines.filter(l => l.bScore > 0);
            if (withB.length) {
                withB.sort((a, b) => (b.bScore * 1000000 + b.units * 1000 + b.valueSum + (1000 - b.firstDist)) -
                    (a.bScore * 1000000 + a.units * 1000 + a.valueSum + (1000 - a.firstDist)));
                return { angleDeg: withB[0].ang, first: withB[0].targets[0] };
            }
        }
        const usable = lines.filter(l => l.units > 0);   // 只有建筑: 不抢单位线 (默认瞄准)
        if (!usable.length) return null;
        usable.sort((a, b) => (b.units * 100000 + b.valueSum + (1000 - b.firstDist)) -
            (a.units * 100000 + a.valueSum + (1000 - a.firstDist)));
        return { angleDeg: usable[0].ang, first: usable[0].targets[0] };
    }

    // 超覆盖线段: 返回 (r0,c0)→(r1,c1) 连线经过的所有格子 (主游戏 ballista_manager._cellsOnLine 移植)
    _rayCells(r0, c0, r1, c1) {
        const cells = [];
        const dr = r1 - r0, dc = c1 - c0;
        const nr = Math.abs(dr), nc = Math.abs(dc);
        const sr = dr > 0 ? 1 : dr < 0 ? -1 : 0;
        const sc = dc > 0 ? 1 : dc < 0 ? -1 : 0;
        let r = r0, c = c0;
        cells.push([r, c]);
        if (nr === 0 && nc === 0) return cells;
        if (nr === 0) { for (let i = 1; i <= nc; i++) cells.push([r, c + sc * i]); return cells; }
        if (nc === 0) { for (let i = 1; i <= nr; i++) cells.push([r + sr * i, c]); return cells; }
        let ix = 0, iy = 0;
        while (ix < nr || iy < nc) {
            const decision = (1 + 2 * ix) * nc - (1 + 2 * iy) * nr;
            if (decision === 0) {
                if (ix < nr) { r += sr; ix++; cells.push([r, c]); }
                if (iy < nc) { c += sc; iy++; cells.push([r, c]); }
            } else if (decision < 0) {
                r += sr; ix++; cells.push([r, c]);
            } else {
                c += sc; iy++; cells.push([r, c]);
            }
        }
        return cells;
    }

    // 象兵: 近战扇形优先, 无目标则远程射线 (主游戏 handleSpaceKey 顺序)
    // 主游戏: 象兵按自身朝向攻击 (玩家走位), 不自动转身 → 扇形目标全部命中
    _elephantAttack(u, explicitTarget) {
        const def = u.def;
        // 直调 = 强制攻击; AI 路径近战独立冷却 (主游戏 每回合近战+远程各一次)
        if (u.meleeCool <= 0 || explicitTarget) {
            let fan = this._elephantMeleeTargets(u);
            if (explicitTarget) {
                // 直调语义: 面朝显式目标后重算扇形
                if (this._face(u, dirOf(Math.sign(explicitTarget.row - u.row), Math.sign(explicitTarget.col - u.col)))) {
                    fan = this._elephantMeleeTargets(u);
                }
                if (!fan.some(x => x.row === explicitTarget.row && x.col === explicitTarget.col)) {
                    return this._elephantRangedFire(u, explicitTarget);   // 扇形外 → 试远程
                }
            }
            if (fan.length) {
                u.state = 'attacking'; u.animT = 0;
                u.meleeCool = def.cooldown || 2.0;   // 每回合一次 (主游戏 elephantHasAttackedThisTurn)
                u._lastAtkT = this.time;
                this.stats[u.player].attacks++;
                for (const tg of fan) this._applyHit(u, tg, def.meleeAtk || 16, def.meleePen || 4, false);   // 近战扇形: 不走建筑远程护甲
                const c = this._elephantFanCenter(u);
                this._log(u.player, `🐘 象兵#${u.id} 近战扇形 → ${fan.length} 目标 (16伤/破甲4)`);
                this.fx.push({ type: 'attack', player: u.player, fr: u.row, fc: u.col, tr: c[0], tc: c[1], t: this.time });
                return true;
            }
        }
        return this._elephantRangedFire(u, explicitTarget);
    }

    _elephantRangedFire(u, explicitTarget) {
        const def = u.def;
        // 直调 = 强制攻击, 不检查冷却; AI 路径走冷却
        if (!explicitTarget && (u.cool > 0 || u.reloadT > 0)) return false;
        let rt = this._elephantRangedTarget(u);
        if (explicitTarget) {
            if (this._face(u, dirOf(Math.sign(explicitTarget.row - u.row), Math.sign(explicitTarget.col - u.col)))) {
                rt = this._elephantRangedTarget(u);
            }
            if (!rt || rt.row !== explicitTarget.row || rt.col !== explicitTarget.col) rt = null;
        } else if (rt) {
            if (this._face(u, dirOf(Math.sign(rt.row - u.row), Math.sign(rt.col - u.col)))) {
                rt = this._elephantRangedTarget(u);   // 按新朝向重算
            }
        }
        if (!rt) return false;
        // 远程耗矿: 每 4 次 1 矿 (规则三)
        if (def.rangedCost) {
            u.attackCount++;
            if (u.attackCount % 4 === 0) {
                if (this.players[u.player].ore < 1) { u.attackCount--; return false; }
                this.players[u.player].ore--;
            }
        }
        u.state = 'attacking'; u.animT = 0;
        u.cool = def.cooldown || 2.0;
        u._lastAtkT = this.time;
        this.stats[u.player].attacks++;
        this._applyHit(u, rt, def.atk, def.pen || 0, true);   // 远程: 建筑远程护甲
        const name = rt.camp ? '敌方大营' : rt.wall ? '敌方城墙' : rt.sub ? ('敌方' + rt.sub.name) : rt.tower ? '敌方箭塔' : (rt.def.name + '#' + rt.id);
        this._log(u.player, `🐘 象兵#${u.id} 远程 → ${name} (8伤/破甲2)`);
        this.fx.push({ type: 'attack', player: u.player, fr: u.row, fc: u.col, tr: rt.row, tc: rt.col, t: this.time });
        return true;
    }

    // 象兵远程目标: 从方向格 (脚印第 2 格) 出发的 16 格射线, 首个目标 (主游戏 getAttackRange 远程段)
    _elephantRangedTarget(u) {
        const def = u.def;
        const front = this._footCells(u)[1];
        if (!front) return null;
        const v = dirVec(u.dir);
        const ec = this.camps[u.player === 1 ? 2 : 1];
        const ah = u.height || 0;
        for (let i = 1; i <= def.range; i++) {
            const r = front[0] + v[0] * i, c = front[1] + v[1] * i;
            if (r < 0 || r >= this.R.GRID_H || c < 0 || c >= this.R.GRID_W) break;
            if (def.heightBlocked) {
                const terr = this._terrainAt(r, c);
                if (terr.height > ah) break;   // 高地阻挡 (主游戏: 远程攻击会被高地阻挡)
            }
            if (Math.abs(r - ec.row) <= 2 && Math.abs(c - ec.col) <= 2) {
                if (this._canDamage(u.player, { camp: true, player: ec })) return { camp: true, player: ec, row: r, col: c };
                return null;
            }
            const sc = this._subAt(r, c);
            if (sc) {
                if (sc.p !== u.player && this._canDamage(u.player, { sub: sc.sub, player: sc.p })) return { sub: sc.sub, player: sc.p, row: r, col: c };
                return null;
            }
            const w = this._wallAt(r, c);
            if (w) {
                if (w.player !== u.player) return { wall: w, row: r, col: c };
                return null;
            }
            const tw = this._towerAt(r, c);
            if (tw) {
                if (tw.player !== u.player) return { tower: tw, row: r, col: c };
                return null;   // 友方箭塔挡射线
            }
            const t = this._unitAt(r, c);
            if (t && !t.dead) {
                if (t.player !== u.player) return t;
                return null;   // 友军挡射线 (主游戏: 任何单位都停射线)
            }
        }
        return null;
    }

    // 象兵近战扇形: 方向格前方 3x3 (主游戏 executeMeleeAttack); 建筑优先 (扇形内有建筑则只打建筑)
    _elephantMeleeTargets(u) {
        const c = this._elephantFanCenter(u);
        const ec = this.camps[u.player === 1 ? 2 : 1];
        const units = [], buildings = [];
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
            const r = c[0] + dr, cc = c[1] + dc;
            if (r < 0 || r >= this.R.GRID_H || cc < 0 || cc >= this.R.GRID_W) continue;
            const t = this._unitAt(r, cc);
            if (t && !t.dead && t.player !== u.player) { units.push(t); continue; }
            if (t) continue;
            if (Math.abs(r - ec.row) <= 2 && Math.abs(cc - ec.col) <= 2) {
                if (this._canDamage(u.player, { camp: true, player: ec })) buildings.push({ camp: true, player: ec, row: r, col: cc });
                continue;
            }
            const sc = this._subAt(r, cc);
            if (sc) {
                if (sc.p !== u.player && this._canDamage(u.player, { sub: sc.sub, player: sc.p })) buildings.push({ sub: sc.sub, player: sc.p, row: r, col: cc });
                continue;
            }
            const w = this._wallAt(r, cc);
            if (w && w.player !== u.player) buildings.push({ wall: w, row: r, col: cc });
            const tw = this._towerAt(r, cc);
            if (tw && tw.player !== u.player) buildings.push({ tower: tw, row: r, col: cc });
        }
        return buildings.length ? buildings : units;
    }

    _elephantFanCenter(u) {
        const front = this._footCells(u)[1] || [u.row, u.col];
        const v = dirVec(u.dir);
        return [front[0] + v[0], front[1] + v[1]];
    }

    // 兜底瞄准: 射程内最近的敌建筑 (城墙/箭塔/次级营地/大营) — 无单位线时的备用目标
    _nearestEnemyBuilding(u, range) {
        const epl = u.player === 1 ? 2 : 1;
        const ec = this.camps[epl];
        let best = null, bd = range + 0.5;
        const tryC = (row, col, mark) => {
            const d = Math.hypot(row - u.row, col - u.col);
            if (d <= bd) { bd = d; best = { row, col, ...mark }; }
        };
        for (const w of this.walls) if (w.player !== u.player) for (const [r, c] of w.cells) tryC(r, c, { wall: w });
        for (const tw of this.towers) if (tw.player !== u.player) for (const [r, c] of tw.cells) tryC(r, c, { tower: tw });
        for (const s of ec.subs) for (const [r, c] of s.cells) tryC(r, c, { sub: s, player: ec });
        if (this._canDamage(u.player, { camp: true, player: ec })) tryC(ec.row, ec.col, { camp: true, player: ec });
        return best;
    }

    /* ───────────── 箭塔驻军攻击 (弓手/弩手入内 → 与床弩机制对齐的灵活射击) ───────────── */
    // 与床弩完全同构: 自由旋转瞄准"命中敌方单位最多的直线" (非 8 向最近目标定朝向),
    // 沿最佳射线贯穿命中所有敌人; 塔特性保留: 射程 = 原射程 - 2, 塔高 +2 俯射每层 +2 伤
    _towerAttack(u) {
        const def = u.def;
        const tower = this._garrisonTower(u);
        if (!tower) return false;
        if (u.cool > 0 || u.reloadT > 0) return false;
        const range = Math.max(1, def.range - 2);
        // 自由旋转最佳射线 (床弩同款瞄准: 命中单位最多/价值最高/最近优先)
        const best = this._ballistaBestAim(u, range);
        let first;
        if (best) {
            first = best.first;
            u.angleDeg = best.angleDeg;
        } else {
            // 无单位线 → 兜底打最近的敌建筑 (保留旧机制能力: 塔/墙/次级营/大营)
            const b = this._nearestEnemyBuilding(u, range);
            if (!b) return false;
            first = b;
            u.angleDeg = Math.atan2(b.row - u.row, b.col - u.col) * 180 / Math.PI;
        }
        this._face(u, dirOf(Math.sign(first.row - u.row), Math.sign(first.col - u.col)));
        const targets = this._findRayTargets(u, range);
        if (!targets.length) return false;
        const pl = this.players[u.player];
        // 远程耗矿: 每 4 次 1 矿 (规则三)
        if (def.rangedCost) {
            u.attackCount++;
            if (u.attackCount % 4 === 0) {
                if (pl.ore < 1) { u.attackCount--; return false; }
                pl.ore--;
            }
        }
        u.state = 'attacking'; u.animT = 0;
        u.cool = def.cooldown || 2.0;
        u.reloadT = def.reload || 0;   // 先播 0.3s 攻击动画, _updateUnit 结束后自动转 reloading 装填
        u._lastAtkT = this.time;
        this.stats[u.player].attacks++;
        // 箭塔提供高度 +2: 高处俯射 → 每高出目标 1 高度 +2 杀伤 (目标无高度按平地 0 计)
        const towerH = (u.height || 0) + 2;
        for (const tg of targets) {
            const bonus = 2 * Math.max(0, towerH - (tg.height || 0));
            this._applyHit(u, tg, def.atk + bonus, def.pen || 0, true);   // 远程: 建筑远程护甲
        }
        const last = targets[targets.length - 1];
        const name = first.camp ? '敌方大营' : first.wall ? '敌方城墙' : first.sub ? ('敌方' + first.sub.name) : first.tower ? '敌方箭塔' : (first.def.name + '#' + first.id);
        this._log(u.player, `🗼 箭塔内${def.name}#${u.id} 灵活射击 → ${name}${targets.length > 1 ? ` (+${targets.length - 1} 目标)` : ''} (射程${range})`);
        this.fx.push({ type: 'attack', kind: 'bolt', player: u.player, fr: u.row, fc: u.col, tr: last.row, tc: last.col, t: this.time });
        return true;
    }

    // 标准命中: 立盾拦截 + 伤害 (带穿透 + 远程标记, GAME_RULES 伤害公式)
    // isRanged: 远程攻击标记 → 建筑远程护甲结算
    _applyHit(u, t, baseDmg, pen, isRanged) {
        let dmg = baseDmg;
        const sbi = this._shieldBlockFor(u, t);
        if (sbi) {
            let sd = dmg + (u.type === 'axe_warrior' ? 4 : 0);   // 战斧兵对盾 +4 (本体 SHIELD_DAMAGE)
            const sa = Math.max(0, sd - sbi.shield.armor);
            const absorbed = Math.min(sa, sbi.shield.health);
            sbi.shield.health -= absorbed;
            if (sbi.shield.health <= 0) {
                sbi.shield.health = 0;
                sbi.shieldMode = 'broken';
                sbi.shield = null;
                sbi.shieldBroken = true;
            }
            this.fx.push({ type: 'shield', player: sbi.player, r: sbi.row, c: sbi.col, t: this.time });
            this._log(sbi.player, `🛡 盾兵#${sbi.id} 格挡 ${absorbed} 伤害`);
            dmg = sa - absorbed;   // 溢出
            if (!(t.def && t.id === sbi.id)) dmg = 0;   // 保护友军: 攻击完全被盾吸收, 溢出不穿透
        }
        return this._rawHit(u, t, dmg, pen, isRanged);
    }

    // 纯伤害结算 (GAME_RULES.md §2.1 公式: 穿透 ≥ 护甲 → 全额; 穿透 > 0 → 减(护甲-穿透); 否则减护甲)
    // 建筑远程护甲 (新增机制): 箭塔 4 / 城墙 6 / 营地(大营+次级) 3 — 仅远程攻击结算, 近战不变
    _rawHit(u, t, dmg, penIn, isRanged) {
        // 象兵对建筑物伤害翻倍 (规则: 自动攻击单位攻击建筑, 象兵双倍)
        if (u.type === 'elephant_warrior' && (t.camp || t.sub || t.wall || t.tower)) dmg = dmg * 2;
        let tv = 0;
        if (t.camp) tv = isRanged ? 3 : t.player.armor;      // 大营: 远程 3 甲 (与近战 BASE_ARMOR 3 一致)
        else if (t.sub) tv = isRanged ? 3 : 0;               // 次级营地: 远程 3 甲
        else if (t.tower) tv = isRanged ? 4 : 0;             // 箭塔: 远程 4 甲
        else if (t.wall) tv = isRanged ? 6 : 0;              // 城墙: 远程 6 甲
        else tv = t.def && t.def.armor && t.armorDur > 0 ? t.def.armor[0] : 0;
        const pen = penIn || 0;
        let tt;
        // 主游戏 damage_calculator.js: 穿透只在护甲 > 0 时生效 (无甲目标全额伤害, 穿透不增伤)
        if (tv > 0 && pen >= tv) tt = dmg;
        else if (tv > 0) tt = Math.max(0, dmg - (tv - pen));
        else tt = dmg;
        // 护甲耐久 -1 (+碎甲) — 仅未完全格挡时
        if (tt > 0 && !t.camp && !t.wall && t.armorDur > 0) {
            t.armorDur -= (u.def.armorBreak || 0) + 1;
            if (t.armorDur <= 0) t.armorDur = 0;
        }
        if (t.camp && tt > 0) {
            const cp = t.player;
            cp.armorDur -= (u.def.armorBreak || 0) + 1;
            if (cp.armorDur <= 0) cp.armorDur = 0;
        }
        this._damageUnit(t, tt, u);
        return tt;
    }

    /* ───────────── 迎击 (规则五) ───────────── */
    // 敌人在 2 秒内可移动到的范围内能攻击到 → 主动迎击
    _tryEngage(u, dt) {
        if (this._garrisonTower(u)) return false;          // 箭塔驻军坚守: 不走出箭塔
        if (u.def.cls === 'civilian') return false;        // 民夫坚守(采矿), 仅阵型空位攻击
        if (u.type === 'sword_warrior') return false;      // 剑兵坚守: 仅传统阵型 2x2 框攻击 (本体 sword_traditional)
        if (u.shieldMode === 'erected') return false;     // 立盾坚守, 不主动迎击
        if (u.def.noAttack) return false;                  // 盾兵: 不能攻击, 不迎击
        if (u.def.formationOnly && !u.formation) return false;   // 未成阵的剑兵/民夫/长矛兵不迎击
        if (u.formation && u.formation.kind === 'spearman_wedge') return false;  // 楔形原地拒止: 攻击由前方 3~4 格触发
        if (u.order) return false;                          // 有指令时按指令走
        // 迎击扫描节流: 主循环每 0.4s 置位 _engageReady, 未就绪跳过 (失败路径也节流 — 否则每帧全量扫描+寻路)
        if (!u._engageReady) return false;
        if (u._engageAt && this.time < u._engageAt) return false;   // 相位未到: 保持就绪, 下帧重试
        u._engageReady = false;
        const def = u.def;
        // 象兵: 近战主战 — 贴脸搏杀 (远程射线由 _tryAttack 自行瞄准); 其他远程: range + 2 秒可移动格数
        const isElephant = u.type === 'elephant_warrior';
        const reach = isElephant ? 1 + (def.speed / 2) * this.R.ENGAGE_WINDOW + 1 : def.range + (def.speed / 2) * this.R.ENGAGE_WINDOW + 1;
        let best = null, bd = 1e9;
        for (const e of this._enemies(u.player)) {
            const d = this._dist(u, e);
            if (d <= reach && d < bd) { bd = d; best = e; }
        }
        if (!best) return false;
        const d = this._dist(u, best);
        // 远程已入射程且目标在主方向上: 不追击 — 箭塔驻军/床弩 自由转身待命 (自由射击);
        // 其余远程方向由上次移动决定 (不自由更改), 直接待命 (方向由最后一步移动设定)
        if (!isElephant && def.range > 1 && d <= def.range + 0.4 && (best.row === u.row || best.col === u.col)) {
            if (this._garrisonTower(u) || u.type === 'ballista') {
                u.dir = dirOf(Math.sign(best.row - u.row), Math.sign(best.col - u.col));
            }
            return false;
        }
        // 朝敌人走: 近战停在相邻格, 远程停在射程内(尽量与敌人同行/同列 → 主方向攻击)
        const path = this._buildPath(u, best.row, best.col);
        if (!path || !path.length) return false;
        let cut = path.length;
        if (def.range === 1 || isElephant) {
            cut = path.length - 1;                 // 去掉敌人所在格 (象兵贴身打近战扇形/踩踏)
        } else {
            let alignedCut = -1;
            // 远程停点: 与目标同行/同列 (主方向攻击) 且最后一步必须主向进入 —
            // 远程方向由上次移动决定 (不自由转身), 斜向进入会打不到
            for (let i = path.length - 1; i >= 0; i--) {
                const [pr, pc] = path[i];
                const horiz = pr === best.row;
                const vert = pc === best.col;
                if (!horiz && !vert) continue;
                if (Math.hypot(pr - best.row, pc - best.col) > def.range - 0.5) continue;
                const prev = path[i - 1];
                const alignedEnter = !prev || (horiz ? prev[0] === pr : prev[1] === pc);
                if (alignedEnter) { alignedCut = i + 1; break; }
            }
            if (alignedCut > 0) {
                cut = alignedCut;
            } else {
                for (let i = path.length - 1; i >= 0; i--) {
                    if (Math.hypot(path[i][0] - best.row, path[i][1] - best.col) <= def.range - 0.5) { cut = i + 1; break; }
                }
            }
            if (cut >= 1 && path[cut - 1][0] === best.row && path[cut - 1][1] === best.col) cut--;  // 停格≠敌格
        }
        if (cut <= 0) return false;
        path.length = cut;
        u._lastEngage = this.time;
        const last = path[path.length - 1];
        u.order = { targetR: last[0], targetC: last[1], formation: null, path, engage: true };
        if (!this._startStep(u, path[0], path.length > 1)) {
            u.order = null;   // 目标格不可占: 放弃本次迎击 (下轮扫描重试)
            return false;
        }
        path.shift();
        return true;
    }

    /* ───────────── 阵型 (规则集 §4.1 + RTS 重设计) ───────────── */
    // 朝向帧变换: 以"朝东"为基准帧定义形状偏移, 旋转到单位朝向/移动方向
    // left(v) = 朝向量 v 的左手侧; world(v, p) = 基准帧偏移 p → 世界偏移
    _formLeft(v) { return [-v[1], v[0]]; }
    _formWorld(v, p) {
        return [p[1] * v[0] + p[0] * v[1], p[1] * v[1] - p[0] * v[0]];
    }

    // 阵型检测: 几何 + 兵种资格 → 写入 u.formation 并维护 game.formations 注册表
    // 优先级: arrow > wedge > spearman_wedge > line > pair (高优先级先占单位)
    updateFormations() {
        // fid 指令移动中的阵型整体保留: 刚性跟随保持几何, 但途中成员攻击 (0.5s 动画) 会短暂错位 —
        // 按几何重检会把移动中的阵型误拆 (长矛楔形风筝后撤时边走边射会散阵);
        // 领队到达 (指令完成) 后恢复几何重检
        const keep = new Map();
        for (const [fid, f] of this.formations) {
            const all = [f.leaderId, ...f.memberIds].map(id => this.units.find(x => x.id === id));
            // some 而非 every: 领队到达后指令即清除, 而成员 (刚性跟随) 可能因途中攻击延迟仍在追赶 —
            // 领队先到 + 成员未就位时按 every 判定会误拆 (长矛风筝后撤边走边射的典型时序);
            // 水域上的阵型不保留 (水上单位本就被重检过滤, 保留会让水/山打乱阵型失效)
            if (all.length && !all.some(u => u && this._onWater(u)) &&
                all.some(u => u && !u.dead && u.order && (u.order.rigid || u.order.fid))) keep.set(fid, f);
        }
        // 阵型检测统一走 formations/formation_rules.js（与主游戏同一实现）
        const rules = (typeof FormationRules !== 'undefined') ? FormationRules : null;
        if (!rules) return;

        this.formations = new Map(keep);
        const keptIds = new Set();
        for (const f of keep.values()) {
            keptIds.add(f.leaderId);
            for (const id of f.memberIds) keptIds.add(id);
        }
        for (const u of this.units) {
            if (!(u.formation && keep.has(u.formation.fid))) u.formation = null;
        }

        const rtsKindOf = {
            knight_charge: 'arrow',
            axe_wedge: 'wedge',
            strong_civilian_wedge: 'wedge',
            spearman_wedge: 'spearman_wedge',
            spearman_wedge_diagonal: 'spearman_wedge',
            sword_traditional: 'pair',
            civilian_traditional: 'pair',
            swift_civilian_traditional: 'pair',
            strong_civilian_traditional: 'pair',
            mixed_traditional: 'pair',
            snake: 'line'
        };
        const DIR_NAMES = ['up', 'up-right', 'right', 'down-right', 'down', 'down-left', 'left', 'up-left'];
        const DIR_TO_NUM = {
            up: 0, 'up-right': 1, right: 2, 'down-right': 3,
            down: 4, 'down-left': 5, left: 6, 'up-left': 7
        };
        const numToDir = d => DIR_NAMES[((d % 8) + 8) % 8];
        const freeIds = new Set();
        const isFree = u => !!u && !u.dead && !keptIds.has(u.id) &&
            !(u.formation && keep.has(u.formation.fid));
        const freeList = () => this.units.filter(u =>
            isFree(u) && !u.def.foot && !this._onWater(u));
        const adapter = {
            width: this.R.GRID_W,
            height: this.R.GRID_H,
            units: () => {
                const list = freeList();
                freeIds.clear();
                for (const u of list) freeIds.add(u.id);
                return list;
            },
            get: (r, c) => {
                const u = this._unitAt(r, c);
                return u && freeIds.has(u.id) ? u : null;
            },
            alive: u => !!u && !u.dead,
            type: u => u.type,
            player: u => u.player,
            row: u => u.row,
            col: u => u.col,
            dir: u => numToDir(u.dir),
            heightOf: u => this._terrainAt(u.row, u.col).height,
            isWater: (r, c) => this._terrainAt(r, c).type === 'water'
        };

        // 共享规则层同时提供候选阵型（detectAllCandidates）：RTS 保留全部候选描述符供跨引擎规则审计/UI 使用；
        // 实际战斗分配仍严格沿用 detectAll 的独占结果（与改动前逐项一致），避免候选名单改变旧 RTS 的跳过/回退行为。
        const detect = typeof rules.detectAllCandidates === 'function' ? rules.detectAllCandidates : rules.detectAll;
        this._formationDescriptors = detect.call(rules, adapter);
        const selectedDescriptors = rules.detectAll(adapter);
        for (const desc of selectedDescriptors) {
            const rtsKind = rtsKindOf[desc.kind];
            if (!rtsKind) continue;   // 投掷者/大力士抛掷等由 RTS 专有系统处理
            const F = RTS_FORMATIONS[rtsKind];
            if (!F) continue;
            const members = desc.members.filter(u => isFree(u));
            if (members.length !== desc.members.length || !members.length) continue;

            let leader = null;
            if (rtsKind === 'arrow') {
                leader = members.find(u => u.type === 'knight') || members[0];
            } else if (rtsKind === 'pair') {
                leader = members.slice().sort((a, b) => a.row - b.row || a.col - b.col)[0];
            } else if (rtsKind === 'line') {
                leader = members.slice().sort((a, b) => a.row - b.row || a.col - b.col)[0];
            } else {
                const v = rules.DIRS[desc.direction] || { row: 0, col: 1 };
                leader = members.slice().sort((a, b) =>
                    (a.row * v.row + a.col * v.col) - (b.row * v.row + b.col * v.col))[0];
            }
            if (!leader) continue;
            const facing = DIR_TO_NUM[desc.direction] !== undefined ? DIR_TO_NUM[desc.direction] : 2;
            const others = members.filter(u => u !== leader);
            const fid = desc.id;
            if (rtsKind === 'wedge' || rtsKind === 'spearman_wedge' || rtsKind === 'arrow') {
                for (const m of members) m.dir = facing;
            }
            leader.formation = { kind: rtsKind, fid, role: 'leader' };
            for (const m of others) m.formation = { kind: rtsKind, fid, role: 'member' };
            this.formations.set(fid, {
                fid, kind: rtsKind, name: F.name, player: desc.player,
                leaderId: leader.id,
                memberIds: others.map(u => u.id),
                facing,
                offsets: [[0, 0], ...others.map(m => [m.row - leader.row, m.col - leader.col])],
                wOffsets: [[0, 0], ...others.map(m => [m.row - leader.row, m.col - leader.col])],
                diagonal: desc.kind === 'spearman_wedge_diagonal',
                origin: { row: leader.row, col: leader.col },
                descriptor: desc
            });
        }
    }

    /* ───────────── 主循环 ───────────── */
    update(dt) {
        if (this.over) return;
        this.time += dt;

        // 超时兜底: 15 分钟未分胜负 → 按剩余营地价值判定 (避免 AI 对轰僵局无限拉锯)
        if (this.time > 900) {
            const v = p => this.camps[p].hp + this.camps[p].subs.filter(s => s.hp > 0).length * 20;
            const v1 = v(1), v2 = v(2);
            this.over = v1 !== v2 ? { winner: v1 > v2 ? 1 : 2, reason: '时间耗尽·营地价值判定' }
                : { winner: 1, reason: '时间耗尽·平局判定' };
            return;
        }

        // 营地产出计时: 等待单位占营地格子, 计时结束在营地内生成
        if (this.production.length) {
            for (const prod of this.production.slice()) {
                // 营地被毁 → 立即取消并退款 (不等计时结束)
                const alive = prod.campId === 'main'
                    ? this.camps[prod.player].hp > 0
                    : !!this.camps[prod.player].subs.find(s => s.id === prod.campId && s.hp > 0);
                if (!alive) {
                    const pdef = RTS_UNITS[prod.type];
                    this.players[prod.player].gold += pdef.price[0];
                    this.players[prod.player].ore += pdef.price[1];
                    this._log(prod.player, `营地被摧毁, 退还 ${pdef.name} 资源 (${pdef.price[0]}金${pdef.price[1] ? pdef.price[1] + '矿' : ''})`);
                    this._removeProduction(prod);
                    continue;
                }
                prod.timer -= dt;
                if (prod.timer <= 0) this._finishProduction(prod);
            }
        }

        // 阵型刷新 0.5s (含投掷者方阵扫描)
        this._formT += dt;
        if (this._formT >= 0.5) { this._formT = 0; this.updateFormations(); this._scanThrowerRings(); }

        // 迎击扫描 0.4s — 相位错开: 每 0.4s 全队置就绪, 但各自扫描相位散布在窗口内,
        // 避免全队同帧 A* 寻路尖峰 (对轰时 40+ 单位同帧迎击 → 单 tick 20ms)
        this._engageT += dt;
        if (this._engageT >= 0.4) {
            this._engageT = 0;
            for (const u of this.units) {
                if (!u.dead && !u._engageReady) {
                    u._engageReady = true;
                    u._engageAt = this.time + ((u.id * 37) % 100) / 250;   // 0~0.4s 相位散布
                }
            }
        }

        this._rebuildResv();   // 移动软预订表: 每帧重建 (moving 单位的目标格 = 他人避让格)
        for (const u of this.units.slice()) this._updateUnit(u, dt);

        // 清理尸体
        if (this.units.some(u => u.dead)) this.units = this.units.filter(u => !u.dead);
    }

    _log(player, msg) {
        if (this.events.length > 400) this.events.shift();
        this.events.push({ t: this.time.toFixed(1), p: player, msg });
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Game, mulberry32, DIRS, dirOf, dirVec };
}
