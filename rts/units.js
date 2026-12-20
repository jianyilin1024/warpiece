/* 列王征阵·即时战略版 — 单位与规则定义
 * 规则来源: docs/游戏规则集.md + 命令.txt (RTS 修改条款)
 * 时间节奏: 1 回合 = 2 秒; 移速 N = N/2 格/秒; 攻击冷却 = 2s
 */
'use strict';

var RTS_RULES = {
    TURN: 2.0,            // 1 回合 = 2 秒
    TICK: 1 / 60,         // 逻辑步长
    CELL: 30,             // 格子像素
    GRID_W: 50,
    GRID_H: 30,
    MOVE_ANIM: true,      // 平滑插值: 单位在格间连续移动 (软预订机制已防抢格/乱飘; 步长计时仍按移速 N → 2/N 秒/格)
    // ★ 碰撞模式由基准测试选定 (rts/tests/collision_bench.js, 5 种子×整局对比):
    //   V1 穿越: 静止重叠 66 次采样 (其中 73/85 持续停留 >10s, 违反"同格不可停留"规则) → 未选用;
    //   V2 优先级: 静止重叠 0, tick 2.3ms vs 2.6ms → 选定为默认。V1 保留可切换 (COLLISION_MODE=1)。
    COLLISION_MODE: 2,    // 单位碰撞: 1=穿越 (友方可互相穿过, 同格不可停留/组阵型), 2=优先级 (同格只保留最早指令者的预订, 其余绕行)
    MAX_CONTROL: 16,      // 最多同时控制 16 个单位移动 (编组阵型 = 1 槽; AI 编队上限 8 × 单位 ≤8, 总编队单位 ≤16)
    MAX_ORDER_UNITS: 24,  // 单次指令展开后总单位数上限 (阵型编组可突破 8 槽/8 单位)
    ENGAGE_WINDOW: 2.0,   // 迎击判定: 2 秒内可够到则主动迎击
    ORE_DEPOSITS: 8,      // 矿石点位总数
    ORE_ZONE: 15,         // 大营 15 格内的矿石归属该玩家
    ORE_MINE_WAIT: 1.0,   // 民夫在矿上停顿 1s (健壮民夫 2 倍 = 2s)
    MINE_YIELD: { gold: 4, ore: 6 },   // 双矿物: 金矿每次送达 +4 金; 铁矿每次送达 +6 矿 (健壮民夫 ×3 产出; 无营地免费收入, 经济全靠采矿)
    START_GOLD: 40,
    MINING_CIVILIANS: 5,  // 每个玩家目标采矿民夫数 (床弩 16 矿需矿石净积累, 4 人产出不足)
    BASE_HP: 128,
    BASE_ARMOR: 3,
    BASE_ARMOR_DUR: 3,
    BASE_SIZE: 5,         // 大营占地 5x5
    CAMP_HEAL: { main: 2, sub: 1 },   // 营地恢复 (自动撤退配套): 单位站大营格内 2HP/s, 次级营地格内 1HP/s
    LIMITS: { elephant_warrior: 2, ballista: 3, elite_total: 24 } // 象兵≤2 床弩≤3 骑士/魔法师/轻骑兵/治疗师≤24
};

// 地形移速系数: 进入该地形格子的移速 = 平原移速 × 系数
// 山地 = 平原 × 2/3; 水域 = 平原 × 1/3
var RTS_TERRAIN_SPEED = {
    plains: 1,
    mountain: 2 / 3,
    water: 1 / 3
};

// 单位定义。price: [金币, 矿石]。armor: [值, 耐久]。
// passiveAttack: 民夫类/骑士类 — 每移动一次可攻击一次, 无攻击间隔
// reload: 攻击后播放装填动画秒数(期间不可攻击)
// rangedCost: 远程单位每四次攻击消耗 1 矿石 (原每两次: 矿石净产出为负 → 床弩/骑士攒不出)
var RTS_UNITS = {
    civilian:          { name: '民夫', hp: 8,  atk: 8,  speed: 3, armor: null, range: 1, price: [2, 0], cls: 'civilian', passiveAttack: true, flexible: false, formationOnly: true, mineWait: 1.0, mineYield: 1, prod: 0, desc: '生产单位: 自动开采金矿/铁矿; 仅传统阵型可攻击' },
    strong_civilian:   { name: '健壮民夫', hp: 12, atk: 10, speed: 3, armor: null, range: 1, price: [8, 0], cls: 'civilian', passiveAttack: true, flexible: false, formationOnly: true, mineWait: 2.0, mineYield: 3, prod: 0, desc: '采矿 2 倍停顿 / 3 倍产出 (+12金或+18矿); 仅传统阵型可攻击' },
    swift_civilian:    { name: '迅捷民夫', hp: 6,  atk: 8,  speed: 6, armor: null, range: 1, price: [5, 0], cls: 'civilian', passiveAttack: true, flexible: false, formationOnly: true, mineWait: 1.0, mineYield: 1, prod: 0, desc: '移速为民夫 2 倍的高速矿工; 仅传统阵型可攻击' },
    thrower_civilian:  { name: '投掷者民夫', hp: 6, atk: 0,  speed: 2, armor: null, range: 1, price: [3, 0], cls: 'civilian', passiveAttack: true, flexible: false, formationOnly: true, noMine: true, noAttack: true, mineWait: 1.0, mineYield: 1, prod: 0, desc: '不能采矿/攻击; 4 人围 3x2 中空方阵 → 回营民夫穿中直接入库 (营地 12 格内)' },
    axe_warrior:       { name: '战斧兵', hp: 12, atk: 10, speed: 2, armor: [6, 10], range: 1, price: [6, 6], cls: 'melee', armorBreak: 1, flexible: true, attackCells: [[0, 1]], formCells: [[0, 1], [0, 2]], formAtk: 12, prod: 4, desc: '碎甲1·前方1格·阵型前方1-2格(12伤)·产出4s' },
    armor_destroyer:   { name: '破甲锥手', hp: 6,  atk: 6,  speed: 4, armor: [3, 8],  range: 1, price: [4, 0], cls: 'melee', armorBreak: 6, meleeCells: [[-1, 0], [1, 0]], prod: 0, desc: '碎甲6·攻击自身左/右各1格(不含正前方·仅4主向·不自动转身)' },
    sword_warrior:     { name: '剑兵', hp: 8,  atk: 8,  speed: 3, armor: [3, 6],  range: 1, price: [6, 0], cls: 'melee', formationOnly: true, cooldown: 1.0, prod: 0, desc: '仅传统阵型可攻击·范围攻击(攻区域内所有敌人)·每秒攻击一次' },
    spearman:          { name: '长矛兵', hp: 10, atk: 6,  speed: 2, armor: [3, 8],  range: 1, price: [5, 2], cls: 'melee', formationOnly: true, passiveAttack: true, autoAttack: true, autoAttackStationary: true, formCells: [[0, 3], [0, 4]], prod: 0, desc: '5金2矿·被动攻击·静止时自动攻击·仅楔形阵可攻·阵型前方3-4格' },
    strongman:         { name: '大力士', hp: 12, atk: 6,  speed: 3, armor: null, range: 1, price: [8, 0], cls: 'melee', impact: 1, prod: 0, desc: '冲击1·双大力士隔 1 空格成阵可抛出敌方单位 6~7 格' },
    shield_bearer:     { name: '盾兵', hp: 16, atk: 6,  speed: 2, armor: [6, 10], range: 1, price: [8, 6], cls: 'melee', noAttack: true, prod: 4, desc: '重甲·不可攻击·举盾掩护(移速减半)·产出4s' },
    archer:            { name: '弓箭手', hp: 6,  atk: 6,  speed: 3, armor: null, range: 12, price: [6, 0], cls: 'ranged', rangedCost: true, prod: 4, desc: '远程12·产出4s' },
    crossbowman:       { name: '弩手', hp: 6,  atk: 6,  speed: 2, armor: null, range: 16, price: [6, 0], cls: 'ranged', rangedCost: true, pen: 2, reload: 2.0, flexible: true, prod: 4, desc: '破甲2·需装填·产出4s' },
    cavalry:           { name: '轻骑兵', hp: 12, atk: 8,  speed: 6, armor: [3, 8],  range: 8, price: [10, 0], cls: 'ranged', rangedCost: true, flexible: true, meleeCells: [[0, 1], [-1, 1], [1, 1]], prod: 6, desc: '近战T形(前1+左右)/远程8·机动骚扰·产出6s' },
    knight:            { name: '骑士', hp: 16, atk: 10, speed: 5, armor: [6, 10], range: 1, price: [16, 16], cls: 'knight', passiveAttack: true, autoAttack: true, charge: 5, attackCells: [[0, 1], [0, 2], [0, 3], [-1, 1], [1, 1]], prod: 6, desc: '矢型核心·T3自动攻击·直线冲锋·产出6s' },
    knight_apprentice: { name: '骑士学徒', hp: 8, atk: 6,  speed: 5, armor: [2, 6],  range: 1, price: [4, 4], cls: 'knight', passiveAttack: true, needsKnight: true, attackCells: [[0, 1], [0, 2], [0, 3], [-1, 1], [1, 1]], prod: 4, desc: '随骑士冲锋·T3攻击·矢型翼位·产出4s' },
    mage:              { name: '魔法师', hp: 6,  atk: 8,  speed: 3, armor: null, range: 20, price: [20, 0], cls: 'ranged', rangedCost: true, aoe: 20, armorBreak: 6, cooldown: 6.0, prod: 10, desc: '范围伤害·产出10s' },
    healer:            { name: '治疗师', hp: 6,  atk: 6,  speed: 3, armor: null, range: 12, price: [20, 0], cls: 'ranged', rangedCost: true, cooldown: 6.0, prod: 4, desc: '治疗友军·射程12·每6s治疗最多3名受伤友军各+6·产出4s' },
    ballista:          { name: '床弩', hp: 20, atk: 20, speed: 4, armor: [5, 20], range: 20, price: [16, 8], cls: 'ranged', foot: 3, flexible: true, heightBlocked: true, reload: 6.0, cooldown: 6.0, shotOre: 6, prod: 10, desc: '3x3大型·占 9 格·仅大营招募·自由旋转贯穿射线20·高地阻挡·每炮耗矿6·产出10s' },
    elephant_warrior:  { name: '象兵', hp: 32, atk: 8,  speed: 4, armor: [7, 10], range: 16, price: [56, 100], cls: 'ranged', foot: 2, flexible: true, heightBlocked: true, pen: 2, meleeAtk: 16, meleePen: 4, rangedCost: true, autoAttack: true, armorBreak: 1, cooldown: 2.0, prod: 10, desc: '自动攻击·2格大型·占 2 格·仅大营招募·近战扇形16破甲4·远程16破甲2·碎甲1·可踩踏·产出10s' }
};

var RTS_ROSTER = [
    'civilian', 'strong_civilian', 'swift_civilian', 'thrower_civilian',
    'axe_warrior', 'sword_warrior', 'spearman', 'armor_destroyer', 'strongman', 'shield_bearer',
    'archer', 'crossbowman', 'cavalry',
    'knight_apprentice', 'knight', 'mage', 'healer', 'ballista', 'elephant_warrior'
];

// 次级营地: 前线营地 (2x2) / 次前线营地 (十字 5 格)
// 次前线营地可招募除 骑士/象兵/轻骑兵/床弩 外的所有单位
var RTS_CAMPS = {
    front:  { name: '前线营地', hp: 64, size: '2x2', recruits: ['sword_warrior', 'spearman'] },
    second: { name: '次前线营地', hp: 80, size: 'cross5', recruits: null }
};
var RTS_CAMP_BANNED = ['knight', 'elephant_warrior', 'cavalry', 'ballista'];

// 箭塔: 2x2 占地, 生命 32, 价格 12 金 (民夫到锚点格后放置);
// 弓手/弩手入内后自动变为类似床弩的全向贯穿射线, 射程 -2
var RTS_TOWER = { name: '箭塔', price: 12, hp: 32, size: 2, desc: '弓手/弩手入内→全向贯穿射线(射程-2)·塔高+2俯射每层+2伤' };

// 阵型定义 (规则集 §4.1, RTS 重设计 + 阵型效用表)
// offsets: 成员相对阵眼/领队的偏移 [dr,dc], 以"朝东"为基准帧 (front=+col, left=-row);
// 检测/编组时按单位朝向或移动方向旋转 (见 engine._formWorld)。
// - arrow: 骑士领队 (箭头尖端) + 2 学徒后左/后右尾翼 (阵型效用表: 箭形 ">")
// - wedge: 阵眼制 — 阵眼 = 尖端空位 (不能有同种单位; 战斧楔须严格为空), 3 单位环列阵眼左/上/下,
//          方向 = 阵眼 4 邻中缺失侧; 攻击 = 各成员阵型方向前方 1~2 格 (12 伤)
// - spearman_wedge: 同阵眼制 (正向 3~4 格) + 2x2 缺角对角楔 (2~3 格)
// - line: 3~5 单位横/竖一线, 朝向沿阵线
// - pair: 2 单位 2x2 内对角 (任意朝向; 民夫只与民夫、剑兵只与剑兵成对 — 剑兵/民夫靠此攻击)
var RTS_FORMATIONS = {
    arrow: {
        name: '矢型冲锋', size: 3,
        kind: 'arrow',
        leaderTypes: ['knight'], memberTypes: ['knight_apprentice'],
        offsets: [[0, 0], [-1, -1], [1, -1]],
        desc: '骑士尖端+2学徒尾翼·各成员T3'
    },
    wedge: {
        name: '楔形阵', size: 3,
        kind: 'wedge',
        types: ['axe_warrior', 'strong_civilian'],
        offsets: [[-1, 0], [0, -1], [1, 0]],
        desc: '阵眼制·阵眼=尖端空位·斧兵/健壮民夫环列·各成员前方1-2格(12伤)'
    },
    spearman_wedge: {
        name: '长矛兵楔形阵', size: 3,
        kind: 'spearman_wedge',
        types: ['spearman'],
        offsets: [[-1, 0], [0, -1], [1, 0]],
        desc: '阵眼制·正向各成员前方3-4格/对角(2x2缺角)2-3格'
    },
    line: {
        name: '一字长蛇阵', size: 5,
        kind: 'line',
        types: null,
        offsets: [[0, -1], [0, 0], [0, 1]],
        desc: '3~5单位一线·朝向沿阵线'
    },
    pair: {
        name: '传统阵型', size: 2,
        kind: 'pair',
        types: null,
        offsets: [[0, 0], [1, 1]],
        desc: '2单位2x2对角·剑兵/民夫靠此攻击'
    }
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { RTS_RULES, RTS_UNITS, RTS_ROSTER, RTS_FORMATIONS, RTS_CAMPS, RTS_CAMP_BANNED, RTS_TERRAIN_SPEED, RTS_TOWER };
}
