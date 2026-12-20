/* 列王征阵·RTS — AI 控制器 (规则六)
 * 双层架构: 指令层 (command + 各计划器) 决定"命令什么" → 执行层 (executeLayer) 驱动单位
 * 指令类型: move 前往地点 / deploy 部署 / kill 击杀特定单位 / siege 对建筑持续伤害 / retreat 撤退
 * 执行层单位策略: 命令优先 / 击杀优先 / 拆建筑优先 / 撤离优先 (纪律优先战术控制击杀目标是否允许偏离)
 * 参考: docs/AI架构设计.md 的分层架构 + ai/ 原有管理器
 */
'use strict';

if (typeof require !== 'undefined') {
    var { RTS_RULES, RTS_UNITS, RTS_CAMP_BANNED } = require('./units.js');
}

// 方向表 (与 engine.js 一致): 8 向 + 方向向量/角度换算
// 注意: 用内部专用名 _DIRS/_dirOf/_dirVec — engine.js 已用同名全局 const,
// 浏览器 script 标签共享全局作用域, 同名 const 声明会直接 SyntaxError (页面白屏)
const _DIRS = [[-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1]];
const _dirOf = (dr, dc) => {
    for (let i = 0; i < 8; i++) if (_DIRS[i][0] === dr && _DIRS[i][1] === dc) return i;
    return 2; // E
};
const _dirVec = d => _DIRS[d];

// 基础近战混编池 (规则: 长矛兵/剑兵/破甲锥手/盾兵 更倾向混编一队)
// 长矛兵回归混编 — "长矛楔形"战术已移除, 楔形只在编队部署展开时由 squadPlan 成型
const MELEE_MIX = ['spearman', 'sword_warrior', 'armor_destroyer', 'shield_bearer'];

// 编队规模规则 (AI 控制上限): 编队 ≤8 个, 每队 ≤8 单位, 总编队单位 ≤16 (1 编队 ≈ 2 单位),
// 盾兵每队 ≤2 且优先与长矛兵同队 (搭配组队), 象兵/床弩不入编队 (自行行动)
const AI_SQUAD_MAX = 8;       // 编队数上限
const AI_SQUAD_UNITS = 16;    // 所有编队总单位上限
const AI_SQUAD_MEMBERS = 8;   // 单编队单位上限
const AI_SQUAD_SHIELDS = 2;   // 单编队盾兵上限

// 战术库 (开局面板可配置; AIController 缺省 = 全部开启)
const AI_TACTICS = {
    squad: '编队作战',        // 同类同队 + 混编 + 分翼推进
    attack: '进攻态势',        // 军队成型后主动压营拆营
    defense: '防御优先',       // 大营受威胁 → 编队拦截
    reserve: '备用金',         // 非威胁期保留 100 金
    build: '防御建筑',         // 城墙/箭塔
    shield: '盾牌掩护',        // 立盾 + 盾后掩护 + 移动城墙
    ballistaSiege: '床弩优先攻击建筑', // 床弩瞄准线优先命中敌方建筑 (营地/次级营/箭塔/城墙)
    discipline: '纪律优先',    // 击杀命令有效时不许偏离 (关闭 → 执行层可违令换更近/更高收益目标)
    layeredAttack: '分层攻击', // 远程恒在近战身后输出, 近战恒在盾兵身后
    autoRetreat: '自动撤退',   // 单位 hp<25% 立即弃任务回最近营地恢复 (营地恢复: 大营 2HP/s 次级营 1HP/s)
    thrower: '投掷者方阵'      // 投掷者民夫围 3x2 中空环, 回营民夫穿中直接入库
};
const AI_CFG_DEFAULT = () => ({
    tactics: Object.assign({}, ...Object.keys(AI_TACTICS).map(k => ({ [k]: true }))),
    recruit: {}               // type -> { on: bool, minTime: 秒 (阶段起始) }
});

class AIController {
    constructor(game, player, cfg) {
        this.game = game;
        this.player = player;
        // 配置 (缺省全开): 战术开关 + 单位招募 (启用/阶段)
        const d = AI_CFG_DEFAULT();
        this.cfg = { tactics: Object.assign(d.tactics, (cfg && cfg.tactics) || {}), recruit: {} };
        for (const t of Object.keys(RTS_UNITS)) {
            const c = (cfg && cfg.recruit && cfg.recruit[t]) || {};
            this.cfg.recruit[t] = { on: c.on !== false, minTime: Math.max(0, c.minTime || 0) };
        }
        this.tickT = 0;
        this.lastCommand = 0;      // 上次进攻指令时间
        this.attacking = false;    // 当前是否处于进攻状态
        this.attackGroup = new Set();
        this.minerTarget = RTS_RULES.MINING_CIVILIANS;
        this.squads = [];          // 编队: {id, kind, members:Set(unitId), anchor:[r,c]}
        this._squadT = 0;          // 编队重评计时
        this._squadSeq = 0;        // 编队 id 序列
        this._defRetry = 0;        // 防御任务重评计时
        this._reserveArmed = false; // 备用金已建立 (金币首次 ≥100 或 t≥150s)
    }

    _enemy() { return this.player === 1 ? 2 : 1; }
    _my(pred) { return this.game.units.filter(u => u.player === this.player && !u.dead && !u._retreating && (!pred || pred(u))); }
    _enemies(pred) { return this.game.units.filter(u => u.player === this._enemy() && !u.dead && (!pred || pred(u))); }
    _count(type) {
        let n = this._my(u => u.type === type).length;
        // 营地产出队列中的单位尚未生成, 计入数量 (避免生产期间 AI 重复下单)
        for (const prod of this.game.production) if (prod.player === this.player && prod.type === type) n++;
        return n;
    }

    _camp() { return this.game.camps[this.player]; }
    _enemyCamp() { return this.game.camps[this._enemy()]; }

    // 大营受威胁判定: 最近敌人 <12 格 或 20 格内敌人 ≥2 ("过多敌方单位距离大营较近")
    _defensePressure() {
        const cp = this._camp();
        let near = 0, nearest = 1e9;
        for (const e of this._enemies()) {
            const d = Math.hypot(e.row - cp.row, e.col - cp.col);
            if (d < nearest) nearest = d;
            if (d < 20) near++;
        }
        return { threatened: nearest < 12 || near >= 2, near, nearest };
    }

    // 备用金: 建立后非威胁期保留 100 金, 只在大营受威胁时动用 (返回 0 = 放行)
    _reserveGold() {
        if (!this.cfg.tactics.reserve) return 0;   // 战术库: 备用金关闭 → 不保留
        const g = this.game;
        if (!this._reserveArmed) {
            if (g.players[this.player].gold >= 100 || g.time >= 150) this._reserveArmed = true;
        }
        if (!this._reserveArmed) return 0;
        return this._defensePressure().threatened ? 0 : 100;
    }

    // 敌方单位离我方大营最近距离
    _enemyThreat() {
        const cp = this._camp();
        let best = 1e9;
        for (const e of this._enemies()) {
            const d = Math.hypot(e.row - cp.row, e.col - cp.col);
            if (d < best) best = d;
        }
        return best;
    }

    // ─────────── 态势感知: 军队价值 ───────────
    _armyValue() {
        let v = 0;
        for (const u of this._my(x => x.def.cls !== 'civilian')) v += u.def.price[0] + u.def.price[1] * 2;
        return v;
    }

    // ─────────── 经济: 保证采矿民夫 (规则二) ───────────
    economy() {
        const g = this.game;
        const miners = this._count('civilian') + this._count('swift_civilian');
        const target = this.minerTarget;
        // 补员民夫: 预留 8 金余额给盾兵/长矛兵 (开局 30s 内不受限, 首轮 4 矿工正常招募)
        const threshold = g.time < 30 ? 6 : 14;
        if (miners < target && g.players[this.player].gold >= threshold) {
            this._campRecruit('civilian');   // 营地格子槽分流: 次级营地有空位也在那边招 (离矿更近)
        }
        // 健壮民夫 (同步放出): 采矿 2 倍停顿 / 3 倍产出 — 主力矿工成型后补 2~3 名提效
        if (this._count('strong_civilian') < 3 && g.players[this.player].gold >= 10 && g.time >= 45) {
            this._campRecruit('strong_civilian');
        }
        // 迅捷民夫 (民夫 2 倍移速矿工): 30s 后补 2~3 名, 缩短采矿往返时间
        if (this._count('swift_civilian') < 3 && g.players[this.player].gold >= 7 && g.time >= 30) {
            this._campRecruit('swift_civilian');
        }
        // 投掷者民夫: 60s 后凑 4 名组方阵 (回营民夫穿中直接入库, 营地 12 格内生效)
        if (this._count('thrower_civilian') < 4 && g.players[this.player].gold >= 5 && g.time >= 60) {
            this._campRecruit('thrower_civilian');
        }
    }

    // ─────────── 招募: 按阶段计划 + 针对敌方构成 (规则三价格) ───────────
    recruit() {
        const g = this.game;
        const pl = g.players[this.player];
        const melee = this._count('axe_warrior') + this._count('sword_warrior') + this._count('shield_bearer') + this._count('strongman') + this._count('spearman') + this._count('armor_destroyer');
        const ranged = this._count('archer') + this._count('crossbowman') + this._count('mage') + this._count('healer') + this._count('cavalry');
        const knights = this._count('knight');
        const total = this._my().length;
        if (total >= 40) return;
        // 大件即时购买: 床弩 16金16矿 → 资源一够就买 (上限 2 台)
        if (this._count('ballista') < 2 && g.players[this.player].gold >= 16 && g.players[this.player].ore >= 8 &&
            this._tryRecruit('ballista', [16, 8])) return;
        // 大件攒资期: 150s 后床弩/象兵未出且资源不足 → 全阶段停买战斗单位 (存钱出重装; 民夫由 economy 单独补)
        if (this._savingNow()) return;

        // 敌方构成 → 克制选择
        const eMelee = this._enemies(u => ['axe_warrior', 'sword_warrior', 'shield_bearer', 'spearman', 'strongman', 'armor_destroyer', 'knight', 'knight_apprentice', 'civilian'].includes(u.type)).length;
        const eRanged = this._enemies(u => ['archer', 'crossbowman', 'mage', 'healer', 'cavalry', 'ballista', 'elephant_warrior'].includes(u.type)).length;

        const threat = this._enemyThreat();
        const value = this._armyValue();
        const t = g.time;

        // ★ 破甲锥反制: 敌方大量破甲锥手 (无视盾牌 + 碎甲, 盾兵无效) →
        // 剑兵 (传统阵范围攻击) + 远程应对最为妥当, 停止把资源投向盾兵防线
        const eDestroyers = this._enemies(u => u.type === 'armor_destroyer').length;
        if (eDestroyers >= 3) {
            if (this._count('sword_warrior') < 8 && this._tryRecruit('sword_warrior', [6, 0])) return;
            if (ranged < 8 && this._tryRecruit('archer', [6, 0])) return;
        }

        // 防御优先战术 (仅当进攻态势关闭时接管招募 — 互斥配置): 以远程单位和防御建筑为主 —
        // 远程招募上限 10, 盾兵护远程, 剑兵保底拦截; 防御到底, 不再走常规阶段计划
        if (this.cfg.tactics.defense && !this.cfg.tactics.attack) {
            if (this._count('shield_bearer') < 3 && this._tryRecruit('shield_bearer', [8, 6])) return;
            if (ranged < 4 && this._tryRecruit('archer', [6, 0])) return;
            if (pl.gold >= 14 && this._count('crossbowman') < 4 && this._tryRecruit('crossbowman', [6, 0])) return;
            if (ranged < 10 && this._tryRecruit('archer', [6, 0])) return;
            if (melee < 6 && this._tryRecruit('sword_warrior', [6, 0])) return;
            if (this._count('shield_bearer') < 6 && this._tryRecruit('shield_bearer', [8, 6])) return;
            return;   // 防御到底: 不补常规兵种 (长矛/斧/骑士等进攻单位)
        }

        // 威胁优先级: 敌人兵临城下 → 出防御兵 (盾兵优先)
        if (threat < 12 && melee < 3) {
            if (this._tryRecruit('shield_bearer', [8, 6])) return;
            if (this._tryRecruit('axe_warrior', [6, 6])) return;
            if (this._tryRecruit('sword_warrior', [6, 0])) return;
        }

        // 阶段计划
        if (t < 120 || value < 10) {
            // 前期: 采矿民夫 + 盾兵防线 + 剑兵/弓箭手撑起部队 (盾兵/长矛兵提前铺线)
            if (ranged < 2 && eMelee >= 3 && this._tryRecruit('archer', [6, 0])) return;
            if (this._count('shield_bearer') < 2 && this._tryRecruit('shield_bearer', [8, 6])) return;
            if (melee < 6 && this._tryRecruit('sword_warrior', [6, 0])) return;
            if (ranged < 3 && this._tryRecruit('archer', [6, 0])) return;
            // 长矛兵: 前期先出 2 个楔形 (6 人) — 数量 %3!==1 时招, 上限 6 (廉价高权重)
            if (this._count('spearman') < 6 && this._count('spearman') % 3 !== 1 && this._tryRecruit('spearman', [5, 2])) return;
            if (this._tryRecruit('axe_warrior', [6, 6])) return;
        } else if (t < 150 || value < 30) {
            // 中期: 长矛楔形部署成形 → 盾兵防线 → 学徒/弩手; 便宜单位保留余额
            const sc = this._count('spearman');
            // 长矛兵优先于弩手招募 (5金2矿): 只要买得起就先出长矛 (数量保持 %3 对齐, 便于编队部署展开楔形)
            if (pl.gold >= 5 && sc < 12 && sc % 3 !== 1 && this._tryRecruit('spearman', [5, 2])) return;
            // 破甲锥手: 敌方重甲 ≥3 → 招募猎杀 (4金, 碎甲6, 速度4)
            if (this._enemies(u => u.def.armor && u.def.armor[0] >= 4).length >= 3 && this._count('armor_destroyer') < 8 && this._tryRecruit('armor_destroyer')) return;
            if (this._count('shield_bearer') < 2 && this._tryRecruit('shield_bearer', [8, 6])) return;
            if (this._count('shield_bearer') < 4 && this._tryRecruit('shield_bearer', [8, 6])) return;
            // 矢型阵成本优化: 1 骑士+2 学徒 (24金24矿) ≈ 3 骑士 (48金48矿) 半价 — 已有骑士先补翼位
            const apps = this._count('knight_apprentice');
            if (knights >= 1 && apps < knights * 2 && pl.gold >= 12 && pl.ore >= 8 && this._tryRecruit('knight_apprentice', [4, 4])) return;
            // 轻骑兵: 机动骚扰敌方后勤 (上限 2)
            if (this._count('cavalry') < 2 && pl.gold >= 12 && this._tryRecruit('cavalry', [10, 0])) return;
            if (pl.gold >= 14 && eMelee >= 4 && this._tryRecruit('crossbowman', [6, 0])) return;
            if (pl.gold >= 14 && ranged < 4 && this._tryRecruit('archer', [6, 0])) return;
            // 斧兵: 保留矿石余额 ≥8 (床弩 16 矿雏形, 修复: 中期斧兵把矿花光 → 后期床弩永远攒不出)
            if (pl.gold >= 14 && pl.ore >= 8 && this._count('axe_warrior') < 10 && this._tryRecruit('axe_warrior', [6, 6])) return;
            if (pl.gold >= 14 && ranged < 8 && this._tryRecruit('archer', [6, 0])) return;       // 兜底远程 (上限 8, 修复: 金富余时无限买弓手烧光攒的钱)
        } else {
            // 后期: 长矛楔形部署成形 → 盾兵防线 → 骑士/床弩/魔法师, 便宜单位保留余额
            // 大件攒资期: 不补战斗单位 (防线靠现有兵力+迎击), 金币/矿石全部留给象兵/床弩
            // (修复: 攒资期买盾兵/长矛会把攒的钱花光 → 永远攒不出大件)
            const saving = this._savingNow();
            if (saving) return;
            const sc = this._count('spearman');
            // 长矛兵优先于弩手招募 (5金2矿): 只要买得起就先出长矛 (sc=1 例外: 阵亡后必须补回楔形)
            if (pl.gold >= 5 && sc < 12 && (sc % 3 !== 1 || sc === 1) && this._tryRecruit('spearman', [5, 2])) return;
            // 破甲锥手: 敌方重甲 ≥3 → 招募猎杀 (4金, 碎甲6, 速度4)
            if (this._enemies(u => u.def.armor && u.def.armor[0] >= 4).length >= 3 && this._count('armor_destroyer') < 8 && this._tryRecruit('armor_destroyer')) return;
            if (this._count('shield_bearer') < 2 && this._tryRecruit('shield_bearer', [8, 6])) return;
            if (this._count('shield_bearer') < 4 && this._tryRecruit('shield_bearer', [8, 6])) return;
            if (this._count('shield_bearer') < 6 && this._tryRecruit('shield_bearer', [8, 6])) return;   // 后期防线加厚: 保护脆皮远程 + 多路拒止
            // 大件统筹 (16金16矿): 床弩#1 → 骑士 → 床弩#2; 矿不足时停手攒矿 (修复: 骑士吃光矿石 → 床弩永远攒不出)
            const wantBallista = this._count('ballista') < 2;
            if (wantBallista && this._count('ballista') < 1) {
                if (pl.ore >= 8 && pl.gold >= 16) { if (this._tryRecruit('ballista', [16, 8])) return; }
                if (pl.ore >= 8 && pl.gold < 16) return;   // 矿够了攒金买床弩
            }
            if (knights < 2) {
                // ★ 矢型阵成本优化 (1 骑士+2 学徒 = 24金24矿 vs 3 骑士 48金48矿):
                // 骑士先开阵 → 每骑士补满 2 翼位 → 翼位齐再开下一骑士
                const apps = this._count('knight_apprentice');
                if (knights >= 1 && apps < knights * 2 && pl.gold >= 12 && pl.ore >= 8 && this._tryRecruit('knight_apprentice', [4, 4])) return;
                if (knights === 0 && pl.gold >= 16 && pl.ore >= 16 && this._tryRecruit('knight', [16, 16])) return;
                if (knights >= 1 && apps >= knights * 2 && pl.gold >= 16 && pl.ore >= 16 && this._tryRecruit('knight', [16, 16])) return;
                // 矿不足攒资: 低价补学徒等矿 (翼位/晋升储备; 失败后买学徒会把金币花光, 床弩/骑士永远排不上)
                if (pl.gold >= 12 && pl.ore >= 8 && apps < this._apprenticeCap() && this._tryRecruit('knight_apprentice', [4, 4])) return;
            }
            // 轻骑兵: 机动骚扰敌方后勤 (采矿民夫) — 移速 6 快进快出, 上限 2
            if (this._count('cavalry') < 2 && pl.gold >= 12 && this._tryRecruit('cavalry', [10, 0])) return;
            // 大力士: 辅助快速部署 (瞬间产出) — 我方招募了大量低速单位 (移速≤2) 时才使用,
            // 抛掷阵型开路/冲击, 帮低速部队快速展开; 上限 4
            const slowUnits = this._count('axe_warrior') + this._count('spearman') + this._count('shield_bearer') + this._count('crossbowman') + this._count('thrower_civilian');
            if (slowUnits >= 8 && this._count('strongman') < 4 && pl.gold >= 12 && this._tryRecruit('strongman', [8, 0])) return;
            if (wantBallista && pl.ore >= 8 && pl.gold >= 16) {
                if (this._tryRecruit('ballista', [16, 8])) return;
            }
            // 床弩攒矿: 未满 2 台 → 收缩远程规模 (远程攻击耗矿, 远程过多则矿石净产出为负 → 床弩永远攒不出)
            // 攻坚攒象兵期: 同样收缩远程 (远程攻击耗矿, 矿留给 100 矿象兵)
            const rangedCap = (wantBallista && pl.ore < 8) ? 2 : 8;
            if (this._count('mage') < 3 && this._tryRecruit('mage', [20, 0])) return;   // 魔法师: 范围伤害 (上限 3)
            if (this._count('healer') < 2 && this._tryRecruit('healer', [20, 0])) return;   // 治疗师: 后排治疗 (上限 2)
            if (pl.gold >= 14 && ranged < rangedCap && this._tryRecruit('crossbowman', [6, 0])) return;
            if (pl.gold >= 14 && this._count('axe_warrior') < 10 && (pl.ore >= 10 || !wantBallista) && this._tryRecruit('axe_warrior', [6, 6])) return;
            if (pl.gold >= 14 && ranged < 8 && this._tryRecruit('crossbowman', [6, 0])) return;   // 兜底远程 (上限 8)
        }
        // 兜底招募: 特定策略全部未成交 (单位被禁用/门控未开/敌方构成不匹配) →
        // 只考虑"已启用且买得起"的战斗单位 (过滤无效部署), 保证每个 tick 尽量出单位
        this._fallbackRecruit();
    }

    // 兜底招募: 配置面板只允许少数单位时, 硬编码策略分支可能全部被禁用/门槛挡住 →
    // 从"已启用且可负担"的战斗类型中选最便宜者 (民夫类由 economy 负责; 学徒需有骑士)
    _fallbackRecruit() {
        const g = this.game;
        const pl = g.players[this.player];
        if (this._my(x => x.def.cls !== 'civilian').length >= 20) return;   // 兵力足够, 防无限溢出
        const options = [];
        for (const t of Object.keys(RTS_UNITS)) {
            const d = RTS_UNITS[t];
            if (d.cls === 'civilian') continue;                              // 民夫类由 economy 负责
            if (d.needsKnight && this._count('knight') === 0) continue;      // 学徒无骑士不招
            const rc = this.cfg.recruit[t];
            if (!rc || !rc.on || g.time < rc.minTime) continue;              // 只考虑可部署单位
            const price = d.price;
            const reserve = this._reserveGold();
            if (pl.gold < price[0] + reserve || pl.ore < price[1]) continue;
            options.push({ t, price });
        }
        if (!options.length) return;
        options.sort((a, b) => (a.price[0] + a.price[1] * 2) - (b.price[0] + b.price[1] * 2));
        this._tryRecruit(options[0].t, options[0].price);
    }

    // 学徒人口: 必须场上有骑士 (engine 强制), 每骑士配 2 翼
    _apprenticeCap() { return this._count('knight') * 2; }

    // 大件攒资期: 后期床弩未出且资源不足 → 暂缓进攻/精简招募, 防御攒钱 (最多 40s, 防止无限拉锯)
    _savingNow() {
        const g = this.game;
        const want = g.time >= 150 && this._count('ballista') < 1 &&
            g.players[this.player].gold + g.players[this.player].ore * 2 < 60;
        if (want) {
            if (this._savingSince === undefined) this._savingSince = g.time;
            return g.time - this._savingSince <= 60;
        }
        this._savingSince = undefined;
        return false;
    }

    // 招募分流: 剑兵/长矛兵 → 前线营地; 其他非禁招 → 次前线营地; 精英/兜底 → 主大营
    // (次级营地在己方半区更靠前, 部队出生即接近前线; 营地被拆后自动回退主大营)
    _campRecruit(type) {
        const g = this.game;
        const pl = g.players[this.player];
        const price = RTS_UNITS[type].price;
        if (pl.gold < price[0] || pl.ore < price[1]) return false;
        // 配置关口: 单位禁用 / 未到阶段起始时间 (开局面板可配置; 缺省全启用)
        const rc = this.cfg.recruit[type];
        if (!rc || !rc.on) return false;
        if (g.time < rc.minTime) return false;
        // 备用金: 非威胁期保留 100 金 (只在大营受威胁时动用)
        // 民夫豁免 — 民夫是备用金的收入来源, 卡住民夫 = 永远攒不出备用金 (自锁)
        // 迅捷/投掷者民夫豁免 — 同为经济单位 (高速矿工/投送方阵), 卡死 = 经济体系残缺
        if (type !== 'civilian' && type !== 'strong_civilian' && type !== 'swift_civilian' && type !== 'thrower_civilian' &&
            pl.gold - price[0] < this._reserveGold()) return false;
        const tryCamp = (kind, allow) => {
            for (const s of g.camps[this.player].subs) {
                if (s.kind !== kind || s.hp <= 0) continue;
                if (!allow(type)) continue;
                if (g.recruitAt(this.player, type, s.id).ok) return true;
            }
            return false;
        };
        if (type === 'sword_warrior') {
            if (tryCamp('front', () => true)) return true;
        }
        if (type === 'spearman') {
            // 长矛兵直接在大营招募: 未成阵时无战斗力, 需在主力保护下成军
            return g.recruit(this.player, type).ok;
        }
        if (!RTS_CAMP_BANNED.includes(type)) {
            if (tryCamp('second', () => true)) return true;
        }
        return g.recruit(this.player, type).ok;
    }

    _tryRecruit(type, price) {
        return this._campRecruit(type);
    }

    // ─────────── 防御: 盾兵立盾 (本体机制: 保护格 + 非正面攻击吸收) ───────────
    // 敌方单位进入盾兵 9 格内且空闲时举盾; 进攻阶段不立盾 (接令自动收盾)
    shieldPlan() {
        const g = this.game;
        for (const sb of this._my(u => u.type === 'shield_bearer' && u.shieldMode !== 'erected' && !u.shieldBroken)) {
            if (sb.state === 'moving' || sb.mining || sb.order) continue;
            if (sb._shieldRetry && g.time < sb._shieldRetry) continue;
            // 移动城墙部署中 (有部署目标且未到位): 不半路立盾 — 原地立盾会堵不住敌人,
            // 到位后由 movingWallPlan 的到位分支或本函数立盾
            if (sb._chokeTarget && Math.hypot(sb.row - sb._chokeTarget[0], sb.col - sb._chokeTarget[1]) > 2) continue;
            let d = 1e9;
            for (const e of this._enemies()) {
                const dd = Math.hypot(e.row - sb.row, e.col - sb.col);
                if (dd < d) d = dd;
            }
            if (d <= 9) {
                sb._chokeTarget = null;   // 立盾完成, 部署结束
                sb._shieldRetry = g.time + 4;
                g.raiseShield(sb);
            }
        }
    }

    // ─────────── 防御: 城墙 (仅民夫放置, 敌不可穿; 主动筑墙保护营地) ───────────
    wallPlan() {
        const g = this.game;
        const pressure = this._defensePressure();
        const threatened = pressure.threatened;
        const walls = g.walls.filter(w => w.player === this.player).length;
        // 大营受威胁或防御优先战术 (进攻关闭) → 优先修防御建筑 (上限 2→4 面: 第二道防线)
        const defensive = threatened || (this.cfg.tactics.defense && !this.cfg.tactics.attack);
        const maxWalls = defensive ? 4 : 2;
        if (walls >= maxWalls) return;
        if (!threatened) {
            if (this.cfg.tactics.defense && !this.cfg.tactics.attack) {
                // 防御优先: 城墙建造为主 — 更早开始筑墙 (30s), 第二面墙 60s, 民夫 ≥2 即可
                if (g.time < 30) return;
                if (walls >= 1 && g.time < 60) return;
                if (this._count('civilian') < 2) return;
            } else {
                if (g.time < 60) return;                       // 前期先发展
                if (walls >= 1 && g.time < 120) return;        // 第二面墙 120s 后再筑
                if (this._count('civilian') < 3) return;       // 采矿业先铺开
            }
        }
        if (this._wallRetry && g.time < this._wallRetry) return;
        const camp = this._camp();
        const east = this.player === 1;                // P1 敌在东 (营右侧), P2 敌在西 (营左侧)
        // ★ 隘口优先: 敌方侧 2~12 格内存在地形隘口 (割点) → 城墙横跨隘口部署 (堵必经之路)
        const chokes = g._chokepoints();
        let bestChoke = null, bd = 1e9;
        for (const c of chokes) {
            const dc = east ? c.col - camp.col : camp.col - c.col;
            if (dc < 2 || dc > 12) continue;
            const d = Math.hypot(c.row - camp.row, c.col - camp.col);
            if (d < bd) { bd = d; bestChoke = c; }
        }
        if (bestChoke && walls < 1) {
            let r = g.orderBuildWall(this.player, bestChoke.row, bestChoke.col - 2, true);   // 横墙封南北通道
            if (!r.ok) r = g.orderBuildWall(this.player, bestChoke.row - 2, bestChoke.col, false);   // 竖墙封东西通道
            if (r.ok) { this._wallRetry = g.time + 25; return; }   // 放不下退回默认位置
        }
        const baseCol = east ? camp.col + 3 : camp.col - 6;
        if (walls === 0) {
            // 第一面墙: 大营敌侧正中横向 4 格 (贴营, 挡中路直攻)
            const r = g.orderBuildWall(this.player, camp.row, baseCol, true);
            if (r.ok) this._wallRetry = g.time + 25;   // 民夫会走到位自动放置
            else this._wallRetry = g.time + 10;
        } else if (walls === 1) {
            // 第二面墙: 竖墙与第一面墙组成 L 形 — 封死大营上方的绕行缺口
            // (修复: 原第二面墙是与墙1平行的横墙, 留下 2 格缺口, 敌军直接绕行攻营)
            const vc = east ? camp.col + 3 : camp.col - 3;
            let r = g.orderBuildWall(this.player, camp.row - 4, vc, false);
            if (!r.ok) {
                // 上方被矿/地形/占用挡住 → 改封下方 (避开墙1所在行)
                r = g.orderBuildWall(this.player, camp.row + 1, vc, false);
            }
            if (r.ok) this._wallRetry = g.time + 25;
            else this._wallRetry = g.time + 10;
        } else {
            // 受威胁时的第二道防线 (第 3/4 面墙): 外侧横墙 + 镜像竖墙
            const line2 = east ? camp.col + 6 : camp.col - 9;
            let r = g.orderBuildWall(this.player, camp.row, line2, true);
            if (!r.ok) {
                r = g.orderBuildWall(this.player, camp.row + (walls === 2 ? 3 : -3), east ? camp.col + 3 : camp.col - 3, false);
            }
            if (r.ok) this._wallRetry = g.time + 25;
            else this._wallRetry = g.time + 10;
        }
    }

    // ─────────── 防御: 箭塔 (2x2, 12金; 弓手/弩手入内 → 全向贯穿射线, 射程-2) ───────────
    // 位置: 大营敌侧上下错位 (配合城墙封两翼); 建造后空闲弓手/弩手自动入驻
    towerPlan() {
        const g = this.game;
        const pressure = this._defensePressure();
        const threatened = pressure.threatened;
        const towers = g.towers.filter(t => t.player === this.player).length;
        // 大营受威胁或防御优先战术 (进攻关闭) → 优先修防御建筑 (跳过时间门槛, 上限 2→3 座, 塔位更贴营)
        const maxTowers = (threatened || (this.cfg.tactics.defense && !this.cfg.tactics.attack)) ? 3 : 2;
        if (towers >= maxTowers) return;
        if (!threatened) {
            if (this.cfg.tactics.defense && !this.cfg.tactics.attack) {
                // 防御优先: 防御建筑为主 — 60s 后起箭塔 (常规 90s), 民夫 ≥3, 备用金放行
                if (g.time < 60) return;
                if (this._count('civilian') < 3) return;
            } else {
                if (g.time < 90) return;                       // 前期先发展
                if (this._count('civilian') < 4) return;       // 采矿业先铺开
                if (g.players[this.player].gold - 12 < this._reserveGold()) return;   // 备用金 (受威胁时放行)
            }
        }
        if (this._towerRetry && g.time < this._towerRetry) return;
        const camp = this._camp();
        const east = this.player === 1;
        // 受威胁时塔位更贴大营 (覆盖城墙前缘); 平时 ±7 配合城墙封两翼
        const off = threatened ? 4 : 7;
        const ac = east ? camp.col + off : camp.col - off;
        const ar = towers === 0 ? camp.row - 2 : towers === 1 ? camp.row + 2 : camp.row;
        const r = g.orderBuildTower(this.player, ar, ac);
        if (r.ok) this._towerRetry = g.time + 30;
        else this._towerRetry = g.time + 10;
    }

    // 空闲弓手/弩手入驻箭塔 (已驻军/已在途中/战斗中不征用)
    garrisonPlan() {
        const g = this.game;
        const towers = g.towers.filter(t => t.player === this.player && t.hp > 0);
        if (!towers.length) return;
        for (const tw of towers) {
            const occupied = g.units.some(u => !u.dead && u.player === this.player && u.type !== 'civilian' && g._garrisonTower(u) === tw);
            if (occupied) continue;
            const anchor = tw.cells[0];
            const ranger = g.units.find(u => !u.dead && u.player === this.player &&
                (u.type === 'archer' || u.type === 'crossbowman') &&
                u.state === 'idle' && !u.order && !g._garrisonTower(u));
            if (!ranger) continue;
            g.issueOrder(this.player, [ranger.id], anchor[0], anchor[1], 'line');
        }
    }

    // ─────────── 投掷者方阵: 4 民夫围 3x2 中空环 (引擎检测), 回营民夫穿中直接入库 ───────────
    // 阵点 = 大营→敌营连线 9 格处 (横向环; 营距 <12 保证方阵激活); 空闲投掷者依次占四角, 中格留空 (环检测需中空)
    throwerPlan() {
        const g = this.game;
        if (!this.cfg.tactics.thrower) return;
        const throwers = this._my(u => u.type === 'thrower_civilian');
        if (!throwers.length) return;   // 1~3 名也先向阵位集结, 凑齐 4 名即成环
        const cp = this._camp(), ec = this._enemyCamp();
        const dr = ec.row - cp.row, dc = ec.col - cp.col;
        const dl = Math.max(1, Math.hypot(dr, dc));
        // 阵点: 大营→敌营 9 格 + 垂直方向 ±5 (避开主力交战走廊, 靠己方次级营地侧)
        const dx = dr / dl, dy = dc / dl;
        const off = this.player === 1 ? -1 : 1;   // P1 偏北, P2 偏南 (镜像)
        const ar = Math.max(1, Math.min(g.R.GRID_H - 3, Math.round(cp.row + dx * 9 + dy * off * 5)));
        const ac = Math.max(1, Math.min(g.R.GRID_W - 3, Math.round(cp.col + dy * 9 - dx * off * 5)));
        // 横向 3x2 环: 锚点 = 中间格 (ar,ac), 四角 = ±1 行 × 0/1 列
        const corners = [[ar - 1, ac], [ar - 1, ac + 1], [ar + 1, ac], [ar + 1, ac + 1]];
        const items = [];
        // 已被引擎识别成环的投掷者: 标记已部署 (-1), 不再挪动
        for (const ring of g.throwerRings) {
            if (ring.player !== this.player) continue;
            for (const [r, c] of ring.cells) {
                const u = g.units.find(x => x.row === r && x.col === c && !x.dead);
                if (u && u.type === 'thrower_civilian') u._trSlot = -1;
            }
        }
        const free = throwers.filter(u => u._trSlot === undefined && !u.order && u.state === 'idle');
        const cornerBusy = (r, c) => g.units.some(x => !x.dead && x.row === r && x.col === c);
        for (let slot = 0; slot < 4 && items.length < 4; slot++) {
            const taken = throwers.find(t => t._trSlot === slot);
            if (taken) {
                // 已分配: 未精确落位且空闲 → 重发同一目标 (引擎指令"曼哈顿 ≤1 即完成"会停在邻格, 重发直到精确到位成环)
                if ((taken.row !== corners[slot][0] || taken.col !== corners[slot][1]) &&
                    !taken.order && taken.state === 'idle') {
                    items.push({ id: taken.id, targetR: corners[slot][0], targetC: corners[slot][1], formation: 'line' });
                }
                continue;
            }
            if (cornerBusy(corners[slot][0], corners[slot][1])) continue;   // 阵位被占 (含已成环成员): 跳过该角
            const u = free.shift();
            if (!u) break;
            u._trSlot = slot;
            items.push({ id: u.id, targetR: corners[slot][0], targetC: corners[slot][1], formation: 'line' });
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 移动城墙: 盾兵进长矛楔形阵眼立盾; 无楔形时兜底关隘立盾线 ───────────
    // ★ 重设计 (盾护矛): 敌方主力逼近 (<24 格) 时, 优先把空闲盾兵派进长矛楔形的阵眼 —
    //   盾保护格 = 自身 + 垂直两翼 = 阵眼 + 楔形上/下翼长矛; 盾面朝敌 → 敌方正面攻击
    //   (攻击行进方向 ≠ 盾面朝向) 被盾吸收; 盾同时封死"敌人穿阵眼贴脸"的缺口 (盾牌防御区)。
    //   无长矛楔形 (或盾多于楔) 时退回旧行为: 盾兵前出关隘错位立盾成线。
    // 进攻状态 (attacking) 不部署; 已接令/移动中不重复派发; 每 6s 重新评估。
    _chokepoint() {
        const cp = this._camp();
        const near = this._enemies(e => Math.hypot(e.row - cp.row, e.col - cp.col) < 24);
        if (!near.length) return null;
        let ang = 0;
        let threat = 1e9;
        for (const e of near) {
            const d = Math.hypot(e.row - cp.row, e.col - cp.col);
            ang += Math.atan2(e.row - cp.row, e.col - cp.col);
            if (d < threat) threat = d;
        }
        ang /= near.length;   // 敌方平均方位 (多路敌人取合力方向)
        // 防线距离: 敌我之间 (敌前 2 格), 距大营 6~11 格 — 敌人越过防线前就被堵住
        const dist = Math.max(6, Math.min(11, threat - 2));
        // ★ 地形隘口优先: 威胁轴上 6 格内存在割点 (必经之路) → 盾线锚定隘口, 堵住唯一通道
        const axPt = { row: cp.row + Math.sin(ang) * dist, col: cp.col + Math.cos(ang) * dist };
        let bestC = null, bcd = 6;
        for (const c of this.game._chokepoints()) {
            const d = Math.hypot(c.row - axPt.row, c.col - axPt.col);
            if (d < bcd) { bcd = d; bestC = c; }
        }
        if (bestC) return { row: bestC.row, col: bestC.col, ang };
        return {
            row: Math.round(cp.row + Math.sin(ang) * dist),
            col: Math.round(cp.col + Math.cos(ang) * dist),
            ang
        };
    }

    movingWallPlan() {
        const g = this.game;
        if (this.attacking) return;              // 总攻时不部署 (全队出击)
        if (this._chokeRetry && g.time < this._chokeRetry) return;
        const cp = this._chokepoint();
        if (!cp) {
            // 威胁解除: 清除部署标记 (下次威胁再来时重新部署)
            for (const u of this._my(x => x._chokeTarget || x._chokeRally || x._chokeShape || x._chokeDone)) {
                u._chokeTarget = null; u._chokeRally = null; u._chokeShape = null; u._chokeDone = null;
            }
            return;
        }
        this._chokeRetry = g.time + 6;
        const cmd = [];
        // ★ 盾兵进长矛楔形阵眼 (正向楔): 每楔配 1 盾 — 复用 _choke* 标记, 编队/集结/执行层自动排除
        const idleShields = this._my(u => u.type === 'shield_bearer' && u.shieldMode !== 'erected' && !u.shieldBroken && !u.order && u.state === 'idle');
        for (const f of [...g.formations.values()]) {
            if (f.player !== this.player || f.kind !== 'spearman_wedge' || f.diagonal || !idleShields.length) continue;
            const lead = g.units.find(x => x.id === f.leaderId && !x.dead);
            if (!lead) continue;
            const v = _dirVec(f.facing);
            const eye = [lead.row + v[0], lead.col + v[1]];   // 领队 = 阵眼正后方成员 → 阵眼 = 领队 + 朝向
            if (eye[0] < 0 || eye[0] >= g.R.GRID_H || eye[1] < 0 || eye[1] >= g.R.GRID_W) continue;
            if (g.units.some(x => !x.dead && x.player !== this.player && x.row === eye[0] && x.col === eye[1])) continue;   // 阵眼被敌占
            const onEye = g.units.find(x => !x.dead && x.player === this.player && x.row === eye[0] && x.col === eye[1]);
            if (onEye) {
                // 盾已到位 → 立盾 (含上一轮派发刚到达的情形); 其他己方单位占阵眼 → 跳过
                if (onEye.type === 'shield_bearer' && onEye.shieldMode !== 'erected' && onEye.state === 'idle') {
                    onEye._chokeTarget = null;
                    g.raiseShield(onEye);   // 自动面朝最近敌人 → 正面攻击被盾拦截
                }
                continue;
            }
            // 已有盾在赶往该阵眼 (上轮派发) → 不重复派发; 若指令丢失 (idle 且未到位) → 重发
            const incoming = this._my(s => s._chokeTarget && s._chokeTarget[0] === eye[0] && s._chokeTarget[1] === eye[1]);
            if (incoming.length) {
                const sb = incoming[0];
                if (sb.state === 'idle' && !(sb.row === eye[0] && sb.col === eye[1])) {
                    cmd.push({ id: sb.id, targetR: eye[0], targetC: eye[1], formation: 'line' });
                }
                continue;
            }
            const sb = idleShields.shift();
            sb._chokeTarget = [eye[0], eye[1]];
            cmd.push({ id: sb.id, targetR: eye[0], targetC: eye[1], formation: 'line' });
        }
        // 兜底: 其余盾兵 → 旧行为: 关隘错位立盾成线
        const nx = -Math.sin(cp.ang), ny = Math.cos(cp.ang);   // 防线法线 (垂直方向)
        let sbIdx = 0;
        for (const sb of idleShields) {
            const off = [0, 1, -1, 2][sbIdx % 4];
            sbIdx++;
            const tr = Math.round(cp.row + nx * off);
            const tc = Math.round(cp.col + ny * off);
            sb._chokeTarget = [tr, tc];
            const d = Math.hypot(sb.row - tr, sb.col - tc);
            if (d <= 2) {
                sb._chokeTarget = null;
                const e = this._nearestEnemy(sb);
                if (e) sb.dir = _dirOf(Math.sign(e.row - sb.row), Math.sign(e.col - sb.col));
                g.raiseShield(sb);   // 到位立盾: 盾面朝敌 (保护格垂直于朝向)
            } else {
                cmd.push({ id: sb.id, targetR: tr, targetC: tc, formation: 'line' });
            }
        }
        if (cmd.length) g.issueOrders(this.player, cmd.slice(0, RTS_RULES.MAX_CONTROL));
    }

    // ─────────── 编队: 同类同队 (超 8 拆队) + 基础近战混编 (盾矛搭配), 队内保持近距离 ───────────
    // 每 2s 重评: 空闲且未被其他机制征用的战斗单位入队 (排除: 有指令/移动中/引擎阵型成员/
    // 箭塔驻军/移动城墙部署中/轻骑兵(骚扰职责)/象兵/床弩(自行行动)/民夫/脚本单位)
    // 规模规则: 编队 ≤8 个, 每队 ≤8 单位, 总编队单位 ≤16, 盾兵每队 ≤2 且优先与长矛同队
    updateSquads() {
        const g = this.game;
        this._squadT = 0;
        const pool = this._my(u => u.state === 'idle' && !u.order && !u.formation &&
            !g._garrisonTower(u) && !u.mining && !u._buildWall && !u._buildTower &&
            !u._chokeTarget && !u._chokeRally && !u._chokeShape && !u._chokeDone &&
            !u._sqWedge &&            // 部署展开中的长矛/战斧: 由编队部署负责
            !u._demolish &&           // 拆建筑中: 不入编队 (拆建筑优先)
            u.shieldMode !== 'erected' &&   // 已立盾盾兵: 防线部署中, 不入编队
            !u.script && !u.programming &&  // 脚本单位 (巡逻/采矿): 脚本已托管, 不入编队
            u.def.cls !== 'civilian' && u.type !== 'knight' && u.type !== 'cavalry' &&
            u.type !== 'elephant_warrior' && u.type !== 'ballista');   // 象兵/床弩不入编队
        // 长矛兵入混编 (行军长蛇 / 部署展开楔形); 骑士自行冲锋、轻骑兵自行游猎, 不入编队
        const MIX = MELEE_MIX;
        const claimed = u => u.formation || u._chokeTarget || u._chokeRally || u._chokeShape || u._chokeDone ||
            u._demolish || u.shieldMode === 'erected';
        // 旧编队: 剔除阵亡/被征用成员; 重算锚点后剔除离新锚点过远的空闲掉队成员
        for (const s of this.squads) {
            s.members = new Set([...s.members].filter(id => {
                const u = g.units.find(x => x.id === id);
                return !!(u && !u.dead && !claimed(u));
            }));
            let r = 0, c = 0;
            for (const id of s.members) {
                const u = g.units.find(x => x.id === id);
                if (u) { r += u.row; c += u.col; }
            }
            s.anchor = s.members.size ? [Math.round(r / s.members.size), Math.round(c / s.members.size)] : s.anchor;
            s.members = new Set([...s.members].filter(id => {
                const u = g.units.find(x => x.id === id);
                if (u && u.state === 'idle' && !u.order &&
                    Math.hypot(u.row - s.anchor[0], u.col - s.anchor[1]) > 12) return false;
                return true;
            }));
        }
        this.squads = this.squads.filter(s => s.members.size > 0);
        const used = new Set();
        for (const s of this.squads) for (const id of s.members) used.add(id);
        let totalUnits = this.squads.reduce((s, q) => s + q.members.size, 0);
        const shieldOf = s => [...s.members].filter(id => {
            const u = g.units.find(x => x.id === id);
            return u && u.type === 'shield_bearer';
        }).length;
        const canAdd = n => this.squads.length < AI_SQUAD_MAX && totalUnits + n <= AI_SQUAD_UNITS;
        const newSquad = (kind, u) => {
            const s = { id: ++this._squadSeq, kind, members: new Set(), anchor: [u.row, u.col], mode: 'hold', deployPt: null, modeAt: 0, hpSnap: null };
            this.squads.push(s);
            return s;
        };
        // 1) 同类同队 (基础近战之外): 同类型超 8 人自动拆多队 (编队数/总单位受控)
        const byType = new Map();
        for (const u of pool) {
            if (used.has(u.id) || MIX.includes(u.type)) continue;
            if (!byType.has(u.type)) byType.set(u.type, []);
            byType.get(u.type).push(u);
        }
        for (const [type, arr] of byType) {
            for (const u of arr) {
                if (!canAdd(1)) break;
                let squad = this.squads.find(s => s.kind === type && s.members.size < AI_SQUAD_MEMBERS);
                if (!squad) {
                    if (this.squads.length >= AI_SQUAD_MAX) break;   // 编队数满
                    squad = newSquad(type, u);
                }
                squad.members.add(u.id); used.add(u.id); totalUnits++;
            }
        }
        // 2) 基础近战混编 (长矛/剑/破甲锥/盾): 拆多队; 长矛先落队, 盾兵优先入含长矛的队 (搭配组队)
        const mix = pool.filter(u => MIX.includes(u.type) && !used.has(u.id));
        const rank = t => t === 'spearman' ? 0 : t === 'shield_bearer' ? 1 : 2;   // 长矛→盾→其余
        mix.sort((a, b) => rank(a.type) - rank(b.type));
        for (const u of mix) {
            if (!canAdd(1)) break;
            let squad = null;
            if (u.type === 'shield_bearer') {
                // 盾兵: 优先入含长矛的混编队, 次选任意未满盾的混编队
                const hasSpear = s => [...s.members].some(id => {
                    const m = g.units.find(x => x.id === id);
                    return m && m.type === 'spearman';
                });
                squad = this.squads.find(s => s.kind === 'melee_mix' && s.members.size < AI_SQUAD_MEMBERS &&
                    shieldOf(s) < AI_SQUAD_SHIELDS && hasSpear(s)) ||
                    this.squads.find(s => s.kind === 'melee_mix' && s.members.size < AI_SQUAD_MEMBERS &&
                        shieldOf(s) < AI_SQUAD_SHIELDS);
            } else {
                squad = this.squads.find(s => s.kind === 'melee_mix' && s.members.size < AI_SQUAD_MEMBERS);
            }
            if (!squad) {
                if (this.squads.length >= AI_SQUAD_MAX) break;
                squad = newSquad('melee_mix', u);
            }
            squad.members.add(u.id); used.add(u.id); totalUnits++;
        }
        // 3) 落单单位: 加入 8 格内最近的同类编队 (保持队形完整; 盾兵 ≤2/队)
        for (const u of pool) {
            if (used.has(u.id) || !canAdd(1)) continue;
            let best = null, bd = 8;
            for (const s of this.squads) {
                if (s.members.size >= AI_SQUAD_MEMBERS) continue;
                const cat = MIX.includes(u.type) ? s.kind === 'melee_mix' : s.kind === u.type;
                if (!cat) continue;
                if (u.type === 'shield_bearer' && shieldOf(s) >= AI_SQUAD_SHIELDS) continue;
                const d = Math.hypot(u.row - s.anchor[0], u.col - s.anchor[1]);
                if (d < bd) { bd = d; best = s; }
            }
            if (best) { best.members.add(u.id); used.add(u.id); totalUnits++; }
        }
        // 最终锚点 = 成员质心
        for (const s of this.squads) {
            let r = 0, c = 0;
            for (const id of s.members) {
                const u = g.units.find(x => x.id === id);
                if (u) { r += u.row; c += u.col; }
            }
            if (s.members.size) s.anchor = [Math.round(r / s.members.size), Math.round(c / s.members.size)];
        }
    }

    // 编队集结: 空闲队员向队锚点收拢 (队内距离小, 方便协调; 进攻/防守指令优先)
    squadHold() {
        if (this.attacking) return;
        const g = this.game;
        const items = [];
        for (const s of this.squads) {
            let cnt = 0;
            for (const id of s.members) {
                if (items.length >= RTS_RULES.MAX_CONTROL) break;
                const u = g.units.find(x => x.id === id);
                if (!u || u.dead || u.order || u.state !== 'idle') continue;
                if (u.formation) continue;   // 已成阵 (楔形/长蛇): 阵位由部署/阵型机制管理, 不收拢 (拉回锚点会拆阵)
                if (u.script || u.programming) continue;   // 脚本单位: 由脚本驱动, 不收拢 (拉回会打断巡逻/采矿脚本)
                if (u._chokeTarget || u._chokeRally || u._chokeShape || u._chokeDone) continue;
                if (u._demolish) continue;   // 拆建筑中: 不拉回 (拆建筑优先)
                if (u.shieldMode === 'erected') continue;   // 已立盾防线不撤
                if (Math.hypot(u.row - s.anchor[0], u.col - s.anchor[1]) <= 2) continue;   // 已就位
                items.push({ id: u.id, targetR: s.anchor[0], targetC: s.anchor[1], formation: 'line' });
                cnt++;
                if (cnt >= 4) break;   // 每队每轮最多 4 人, 避免单队占满控制槽
            }
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 编队三模式: 待命 → 行军 (一字长蛇列队) → 部署 (展开攻击阵型) ───────────
    // 待命: 无额外特征 (squadHold 收拢; 长矛兵随混编待命);
    // 行军: 沿"锚点→部署点"轴向列长蛇队向部署点行进 (一字长蛇阵速度加成);
    // 部署: 到达后展开攻击阵型 — 长矛/战斧楔形, 剑兵斜向对角 (传统阵), 盾兵举盾; 引擎自动迎击 2s 内可达敌人;
    // 受袭: 行军中被攻击 → 立即切部署还击; 撤退: 部署中全员长时间无法成阵 → 解散编队向最近编队靠拢补充
    squadPlan() {
        const g = this.game;
        const target = this._campTarget();
        const squads = this.squads;
        for (const s of squads) {
            const members = [...s.members].map(id => g.units.find(u => u.id === id)).filter(u => u && !u.dead);
            if (!members.length) continue;
            // ★ 威胁提前部署 (长矛守势): 防守阶段含长矛兵的编队, 敌方逼近锚点 (<12 格) →
            // 立即切部署展开楔形 — 不等总攻指令; 楔形 3~4 格拒止提前就位才能先手拒止
            if (!this.attacking && s.mode !== 'deploy' && members.some(u => u.type === 'spearman')) {
                const near = this._enemies(e => Math.hypot(e.row - s.anchor[0], e.col - s.anchor[1]) < 12);
                if (near.length) {
                    s.mode = 'deploy'; s.modeAt = g.time; s.deployFacing = null;
                    s.deployPt = s.anchor;   // 原地展开: 阵眼 = 当前锚点, 朝向最近敌人
                }
            }
            // 受袭检测: 行军模式中任意成员掉血 → 立即切部署还击
            if (s.mode === 'march' && s.hpSnap && members.some(u => (s.hpSnap.get(u.id) || u.maxHp) > u.hp)) {
                s.mode = 'deploy'; s.modeAt = g.time; s.deployFacing = null;
            }
            s.hpSnap = new Map(members.map(u => [u.id, u.hp]));
            const lead = members[0];
            const items = [];
            if (s.mode === 'hold') {
                if (!this.attacking) continue;
                // 待命 → 行军: 部署点 = 攻营目标附近停靠点 (队间侧翼错开, 不挤同一条路)
                const ranged = lead.def.range > 1;
                const stop = ranged ? Math.max(4, lead.def.range - 2) : target.stop;
                let pt = this._campPoint(lead, stop, target);
                const si = squads.indexOf(s);
                if (squads.length > 1) {
                    const dr = target.row - s.anchor[0], dc = target.col - s.anchor[1];
                    const dl = Math.max(1, Math.hypot(dr, dc));
                    const off = (si - (squads.length - 1) / 2) * 5;
                    pt = [Math.round(pt[0] + (-dc / dl) * off), Math.round(pt[1] + (dr / dl) * off)];
                }
                s.deployPt = this._clearOfCamp(pt[0], pt[1]); s.mode = 'march'; s.modeAt = g.time;
                // 固定列队轴向 (锚点→部署点): 行军途中不再随锚点漂移, 目标稳定才能精确落位成阵
                const madr = s.deployPt[0] - s.anchor[0], madc = s.deployPt[1] - s.anchor[1];
                const madi = Math.max(1, Math.hypot(madr, madc));
                s.marchAxis = [madr / madi, madc / madi];
                continue;
            }
            if (s.mode === 'march') {
                // 行军: 一字长蛇列队 (第 i 个成员沿轴向排在部署点后方), 全员到点 → 部署
                let ax, ay;
                if (s.marchAxis) { ax = s.marchAxis[0]; ay = s.marchAxis[1]; }
                else {
                    const dr = s.deployPt[0] - s.anchor[0], dc = s.deployPt[1] - s.anchor[1];
                    const dl = Math.max(1, Math.hypot(dr, dc));
                    ax = dr / dl; ay = dc / dl;
                }
                // 到点判定: 每名成员距自己的列队格 ≤2 (尾部成员天然在部署点后方 4~5 格)
                const arrived = members.every((u, i) => {
                    const cell = this._clearOfCamp(Math.round(s.deployPt[0] - ax * i), Math.round(s.deployPt[1] - ay * i));
                    return Math.hypot(u.row - cell[0], u.col - cell[1]) <= 2;
                });
                if (arrived || g.time - s.modeAt > 40) { s.mode = 'deploy'; s.modeAt = g.time; s.deployFacing = null; continue; }
                let i = 0;
                for (const u of members) {
                    if (items.length >= RTS_RULES.MAX_CONTROL) break;
                    if (u.order || u.state !== 'idle' || u.formation || u.shieldMode === 'erected') continue;
                    if (u.script || u.programming) continue;   // 脚本单位不派发 (脚本已托管)
                    const cell = this._clearOfCamp(Math.round(s.deployPt[0] - ax * i), Math.round(s.deployPt[1] - ay * i));
                    i++;
                    if (Math.hypot(u.row - cell[0], u.col - cell[1]) <= 1) continue;   // 已到位 (含列队尾部)
                    items.push({ id: u.id, targetR: cell[0], targetC: cell[1], formation: 'line' });
                }
            } else {
                // 部署模式: 展开攻击阵型; 引擎 _tryEngage 自动搜索 2s 内可抵达的敌人并攻击
                for (const u of members) if (u.formation) u._sqWedge = false;   // 已成阵: 解除部署展开标记
                // 行军残留的一字长蛇阵 (line): 部署 = 重组攻击阵型 — 解散长蛇 (行军过渡形态),
                // 成员重新派发楔形/传统阵位; 楔形阵 (spearman_wedge/wedge) 保留 (部署目标阵型)
                for (const u of members) {
                    if (u.formation && u.formation.kind === 'line') {
                        u.order = null;
                        if (u.state === 'moving') { u._stepT = 0; u.state = 'idle'; }
                        u.formation = null;   // 拆长蛇 → 引擎重检 (成员随后派发攻击阵位)
                    }
                }
                // ★ 楔形重组 (旋转 = 重组): 楔形方向恒 = 几何方向 (引擎不再自动转向), 敌人绕到
                // 侧翼 (偏差 ≥90° 且 ≤10 格) 时阵型打不到 → 拆散重排: 清成员指令破坏阵型几何,
                // 重置部署朝向 → 下轮按敌人方向重新部署 (重组冷却 10s 防抖动)
                const wedgeFormed = members.filter(u => u.formation && (u.formation.kind === 'spearman_wedge' || u.formation.kind === 'wedge'));
                if (wedgeFormed.length && s.deployFacing != null && g.time - (s._reorgT || -1e9) > 10) {
                    const e = this._nearestEnemy(lead);
                    if (e) {
                        const d = Math.hypot(e.row - s.anchor[0], e.col - s.anchor[1]);
                        const want = _dirOf(Math.sign(e.row - s.anchor[0]), Math.sign(e.col - s.anchor[1]));
                        const diff = Math.abs((((want - s.deployFacing) % 8) + 8) % 8);
                        if (d <= 10 && diff >= 2 && diff <= 6) {
                            s._reorgT = g.time;
                            s.deployFacing = null;   // 重置 → 下轮按敌人方向重新部署
                            for (const u of members) {
                                u._sqWedge = false;
                                u.order = null;      // 清 rigid 跟随 → 阵型解散 (keep 失效)
                                if (u.state === 'moving') { u._stepT = 0; u.state = 'idle'; }
                                const off = ((u.id % 3) - 1);
                                items.push({ id: u.id, targetR: s.anchor[0] + off * 2, targetC: s.anchor[1] + 2, formation: 'line' });
                            }
                        }
                    }
                }
                const idle = members.filter(u => !u.order && u.state === 'idle' && !u.formation);
                if (idle.length) {
                    const pt = s.deployPt || this._campPoint(lead, target.stop, target);
                    // 部署朝向首次确定后固定 (s.deployFacing): 朝向随"最近敌人"逐 tick 变化
                    // 会让楔形阵位旋转、长矛来回走位, 阵型无法落位 — 改向 = 重组 (拆散重排,
                    // 见上方楔形重组); 每次进部署模式时重置
                    const e = this._nearestEnemy(lead);
                    const facing = s.deployFacing ?? (s.deployFacing =
                        e ? _dirOf(Math.sign(e.row - pt[0]), Math.sign(e.col - pt[1])) : (this.player === 1 ? 2 : 6));
                    const v = _dirVec(facing);
                    // 长矛/战斧: 3 人一组楔形 (阵眼制: 部署点 = 阵眼/尖端空位, 成员环列左/上/下, 朝向敌人)
                    const wedgeCands = idle.filter(u => u.type === 'spearman' || u.type === 'axe_warrior');
                    for (let k = 0; k + 2 < wedgeCands.length; k += 3) {
                        if (items.length >= RTS_RULES.MAX_CONTROL - 2) break;
                        for (let j = 0; j < 3; j++) {
                            const w = g._formWorld(v, [[-1, 0], [0, -1], [1, 0]][j]);
                            const m = wedgeCands[k + j];
                            m._sqWedge = true;
                            const cell = this._clearOfCamp(pt[0] + w[0], pt[1] + w[1]);
                            items.push({ id: m.id, targetR: cell[0], targetC: cell[1], formation: 'line' });
                        }
                    }
                    // 剑兵: 两两斜向对角 (传统阵 2x2 空位攻击)
                    const swords = idle.filter(u => u.type === 'sword_warrior');
                    for (let k = 0; k + 1 < swords.length; k += 2) {
                        if (items.length >= RTS_RULES.MAX_CONTROL - 1) break;
                        const a = swords[k], b = swords[k + 1];
                        const dr = b.row >= a.row ? 1 : -1, dc = b.col >= a.col ? 1 : -1;
                        const ca = this._clearOfCamp(b.row + dr, b.col + dc);
                        const cb = this._clearOfCamp(a.row - dr, a.col - dc);
                        items.push({ id: a.id, targetR: ca[0], targetC: ca[1], formation: 'line' });
                        items.push({ id: b.id, targetR: cb[0], targetC: cb[1], formation: 'line' });
                    }
                    // 盾兵: 举盾 (面朝最近敌人)
                    for (const u of idle) {
                        if (u.type === 'shield_bearer' && u.shieldMode !== 'erected' && !u.shieldBroken && u.state !== 'moving') g.raiseShield(u);
                    }
                    // 其余: 楔形分组后剩余的落单战斧 → 部署点侧翼错位列阵 (近战); 长矛兵跳过 —
                    // 未成阵长矛兵无攻击形状 (仅楔形 3~4 格拒止是唯一攻击手段), 列阵也打不到,
                    // 留待下次楔形分组; 剑兵奇数落单无法成阵 (跳过); 破甲锥/大力士/学徒等线列集结
                    let flank = 0;
                    for (const u of idle) {
                        if (items.length >= RTS_RULES.MAX_CONTROL) break;
                        if (u._sqWedge) continue;   // 已分配楔形阵位, 不重复下令
                        if (['sword_warrior', 'shield_bearer', 'spearman'].includes(u.type)) continue;
                        if (u.type === 'axe_warrior') {
                            // 落单近战: 部署点侧翼错位列阵 (面向敌方, 引擎自动迎击)
                            const side = (flank % 2 === 0 ? 1 : -1) * (Math.floor(flank / 2) + 1);
                            flank++;
                            const cell = this._clearOfCamp(pt[0] + side, pt[1]);
                            if (Math.hypot(u.row - cell[0], u.col - cell[1]) <= 1) continue;
                            items.push({ id: u.id, targetR: cell[0], targetC: cell[1], formation: 'line' });
                            continue;
                        }
                        const cell = this._clearOfCamp(pt[0], pt[1]);
                        items.push({ id: u.id, targetR: cell[0], targetC: cell[1], formation: 'line' });
                    }
                }
                // 撤退: 部署中全员无法成阵且无任务 (阵亡过多/几何被拆) → 解散编队, 向最近编队靠拢补充
                const busy = members.some(u => u.order || u.state !== 'idle' || u.formation);
                if (!busy && g.time - s.modeAt > 10) {
                    let best = null, bd = 1e9;
                    for (const o of squads) {
                        if (o === s || !o.members.size) continue;
                        const d = Math.hypot(o.anchor[0] - s.anchor[0], o.anchor[1] - s.anchor[1]);
                        if (d < bd) { bd = d; best = o; }
                    }
                    for (const u of members) {
                        u._sqWedge = false;
                        if (u.order || u.state !== 'idle') continue;
                        const pt = best ? best.anchor : [this._camp().row, this._camp().col];
                        items.push({ id: u.id, targetR: pt[0], targetC: pt[1], formation: 'line' });
                    }
                    // 用实时列表过滤：squads 是本 tick 开始时的快照，
                    // 同一 tick 解散两个编队时会把先解散的写回（编队复活）
                    this.squads = this.squads.filter(o => o !== s);   // 解散 (成员稍后被其他编队吸收)
                }
            }
            if (items.length) g.issueOrders(this.player, items.slice(0, RTS_RULES.MAX_CONTROL));
        }
    }

    // ─────────── 长矛楔形放风筝: 攻击后主动后退, 换取更多轮 3~4 格齐射 ───────────
    // 部署模式的长矛楔形 (防守阶段): 敌人近身到尖端 (杀伤带 3~4 格之外, 当前打不到) 时,
    // 沿朝向后退 2 格 — 敌人重新踏入杀伤带要再吃 2 轮齐射 (1s 冷却 × 跨 2 格),
    // 楔形自身保持面朝敌人 (引擎: 楔形后撤刚性平移不转身)。
    // 敌在杀伤带内时接敌免打扰自动拦撤退 (原地打完再撤); 后退上限 6 格防无限风筝脱离战场。
    kitePlan() {
        const g = this.game;
        if (this.attacking) return;   // 总攻推进由编队行军主导, 不风筝
        const items = [];
        for (const f of [...g.formations.values()]) {
            if (f.player !== this.player || f.kind !== 'spearman_wedge' || f.diagonal) continue;
            const lead = g.units.find(x => x.id === f.leaderId && !x.dead);
            if (!lead) continue;
            const v = _dirVec(f.facing);
            const tip = [lead.row + v[0] * 2, lead.col + v[1] * 2];   // 尖端 = 领队 + 朝向*2 (阵眼在 +1)
            // 近身威胁: 尖端 2 格内最近敌人 (阵眼/尖端/尖端前 1 格; 后者在杀伤带内, 撤退被接敌免打扰拦下)
            let danger = null, bd = 3;
            for (const e of this._enemies(u => u.def.cls !== 'civilian')) {
                const d = Math.max(Math.abs(e.row - tip[0]), Math.abs(e.col - tip[1]));
                if (d < bd) { bd = d; danger = e; }
            }
            if (!danger) { lead._kiteDanger = false; continue; }
            // 新威胁出现立即后退 (不等节拍 — 敌人已近身, 晚 1s 就多挨一刀);
            // 持续威胁按 2s 节拍重评 (配合 1s 冷却齐射节奏, 且后退中被接敌免打扰拦截后不空转)
            // 状态挂在领队单位上: 阵型对象每 0.5s 被引擎几何重检重建, 挂阵型上会丢
            const fresh = !lead._kiteDanger;
            lead._kiteDanger = true;
            if (!fresh && lead._kiteAt && g.time < lead._kiteAt + 2) continue;
            lead._kiteAt = g.time;
            if (!lead._kiteBase) lead._kiteBase = [lead.row, lead.col];   // 后退基准 = 首次风筝时的位置
            if (Math.max(Math.abs(lead.row - lead._kiteBase[0]), Math.abs(lead.col - lead._kiteBase[1])) >= 6) continue;   // 后退上限
            items.push({ fid: f.fid, targetR: lead.row - v[0] * 2, targetC: lead.col - v[1] * 2 });
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 防御优先: 敌方逼近大营 → 击杀命令拦截 ───────────
    // 编队人数 < 敌人数时调拨其他空闲单位补强; 拦截单位收到"击杀某单位"命令 (执行层追击)
    defensePlan() {
        const g = this.game;
        if (this.attacking) return;   // 总攻不抽调
        const camp = this._camp();
        const near = this._enemies(e => Math.hypot(e.row - camp.row, e.col - camp.col) < 18);
        if (!near.length) return;
        if (this._defRetry && g.time < this._defRetry) return;
        this._defRetry = g.time + 3;
        // 敌群质心
        let cr = 0, cc = 0;
        for (const e of near) { cr += e.row; cc += e.col; }
        const centroid = { row: Math.round(cr / near.length), col: Math.round(cc / near.length) };
        // 指定锚点离敌群最近的编队为防御编队
        let squad = null, bd = 1e9;
        for (const s of this.squads) {
            const d = Math.hypot(s.anchor[0] - centroid.row, s.anchor[1] - centroid.col);
            if (d < bd) { bd = d; squad = s; }
        }
        const ids = new Set();
        if (squad) {
            for (const id of squad.members) {
                const u = g.units.find(x => x.id === id);
                if (u && !u.dead) ids.add(id);
            }
        }
        // 必要时调拨: 编队人数不足 (或没有编队) → 补充大营 22 格内空闲战斗单位
        if (ids.size < Math.min(near.length, 6)) {
            for (const u of this._my(x => x.state === 'idle' && !x.order && !x.formation &&
                x.def.cls !== 'civilian' && !g._garrisonTower(x) && x.shieldMode !== 'erected' &&
                !x._chokeTarget && !x._chokeRally && !x._chokeShape && !x._chokeDone && !x._demolish &&
                Math.hypot(x.row - camp.row, x.col - camp.col) < 22)) {
                if (ids.size >= 6) break;
                ids.add(u.id);
            }
        }
        if (!ids.size) return;
        // 击杀命令 (指令层 → 执行层): 每个拦截单位分配威胁群内最近目标,
        // 执行层持续追击目标当前位置 — 修复: 单位不会主动靠近并击杀近处敌人
        // 部署模式编队成员不参与: 楔形/阵型展开由编队部署负责, 击杀追逐会拆阵
        const inDeploy = new Set();
        for (const s of this.squads) if (s.mode === 'deploy') for (const id of s.members) inDeploy.add(id);
        const sorted = [...near].sort((a, b) =>
            Math.hypot(a.row - camp.row, a.col - camp.col) - Math.hypot(b.row - camp.row, b.col - camp.col));
        const items = [];
        for (const id of ids) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            const u = g.units.find(x => x.id === id);
            if (!u || u.dead || u.order || u.state !== 'idle' || u.shieldMode === 'erected' || u._demolish || u.formation || u._sqWedge || inDeploy.has(id)) continue;   // 阵型成员/部署展开中: 不拆阵拉走
            let t = sorted[0], bd = 1e9;
            for (const e of sorted) {
                const d = Math.hypot(e.row - u.row, e.col - u.col);
                if (d < bd) { bd = d; t = e; }
            }
            u._strat = 'kill';
            u._killTargetId = t.id;
            items.push({ id: u.id, targetR: t.row, targetC: t.col, formation: 'line' });
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 脚本录入 (AI 为单位录入脚本, 2s 后按脚本行动): ───────────
    // 民夫: 采矿脚本 (指定矿点常驻开采, 矿点均衡分配; 被筑墙/战斗派发打断后脚本释放矿点);
    // 远程/编队外战斗单位: 防守阶段 (非进攻/非攒资) 营地 14 格内已就位的空闲单位 → 巡逻脚本
    // (沿敌侧前沿 ±10 格往返警戒 — 脚本跨度为两翼巡逻线, 不是原地站桩);
    // 近战混编池 (长矛/剑/盾/斧/破甲锥) 不录 — 编队优先接管;
    // 引擎迎击/被动攻击优先于脚本 (遇敌自卫), 有敌人时 AI 击杀派发/驻守派发会打断脚本 (战斗优先);
    // 治疗师/特殊机制单位不录入
    scriptPlan() {
        const g = this.game;
        if (this.attacking || this._savingNow()) return;
        const camp = this._camp();
        // 矿点分配表: oreId → 民夫 id (脚本采矿; 民夫死亡/脚本中断 → 释放矿点)
        if (!this._scriptOre) this._scriptOre = new Map();
        for (const [oid, uid] of [...this._scriptOre]) {
            const u = g.units.find(x => x.id === uid);
            if (!u || u.dead || !u.script) this._scriptOre.delete(oid);
        }
        const avail = g.ores
            .filter(o => (o.owner === 0 || o.owner === this.player) && !this._scriptOre.has(o.id))
            .sort((a, b) => Math.hypot(a.row - camp.row, a.col - camp.col) - Math.hypot(b.row - camp.row, b.col - camp.col));
        for (const u of this._my(x => x.def.cls === 'civilian' && x.state === 'idle' && !x.order && !x.mining &&
            !x._buildWall && !x._buildTower && !x.script && !x.programming)) {
            if (!avail.length) break;
            const o = avail.shift();   // 已按距大营升序，取最近的一个
            const r = g.programScript(this.player, u.id, [{ op: 'mine', r: o.row, c: o.col }]);
            if (r.ok) this._scriptOre.set(o.id, u.id);
        }
        const squadded = new Set();
        for (const s of this.squads) for (const id of s.members) squadded.add(id);
        // 近战混编池单位不录巡逻: 编队 (混编/楔形/传统阵) 优先接管, 巡逻只服务远程/编队外单位
        // (修复: 巡逻抢在 2s 编队重评前录入 → 近战全被脚本占用 → 混编队凑不齐)
        const PATROL_MELEE = new Set(['spearman', 'sword_warrior', 'armor_destroyer', 'shield_bearer', 'axe_warrior']);
        const east = this.player === 1;   // P1 敌在东 (营地右侧), P2 敌在西 (营地左侧)
        for (const u of this._my(x => x.def.cls !== 'civilian' && x.type !== 'healer' && x.type !== 'spearman' &&
            !PATROL_MELEE.has(x.type) &&
            !g._garrisonTower(x) && x.state === 'idle' && !x.order && !x.formation &&
            !x.mining && !x._buildWall && !x._buildTower && !x._demolish &&
            !x._sqWedge && !x._chokeTarget && x.shieldMode !== 'erected' &&
            !squadded.has(x.id) && !x.script && !x.programming)) {
            if (Math.hypot(u.row - camp.row, u.col - camp.col) <= 14) {
                // 巡逻跨度 10 格: 敌侧前沿横线两点 (P1: col+6 ↔ col+16; P2: col-16 ↔ col-6)
                const c1 = east ? camp.col + 6 : camp.col - 16;
                const c2 = east ? camp.col + 16 : camp.col - 6;
                g.programScript(this.player, u.id, [
                    { op: 'patrol', r1: camp.row, c1, r2: camp.row, c2 }
                ]);
            }
        }
    }

    // ─────────── 盾后掩护: 敌方远程威胁时弱单位躲到盾兵身后/保护格; 近战守护盾兵后方 ───────────
    // 规则: 大部分远程单位打不动盾兵 → 受到远程威胁时弱单位躲在立盾盾兵后方或保护范围内;
    // 同时近战绕到盾兵后方站岗, 防止敌方绕后偷盾。总攻时 (attacking) 不执行。
    shieldCoverPlan() {
        const g = this.game;
        if (this.attacking) return;   // 总攻全队出击, 不躲
        const threats = this._enemies(u => u.def.range > 1 || u.def.foot);   // 远程/床弩/象兵威胁
        if (!threats.length) return;
        const sbs = this._my(u => u.type === 'shield_bearer' && u.shieldMode === 'erected');
        if (!sbs.length) return;
        const items = [];
        const used = new Set();
        const rearOf = (sb) => {
            // 盾后方 = 面朝最近威胁的反方向 2 格 (保护格覆盖站位)
            let te = threats[0], td = 1e9;
            for (const t of threats) {
                const d = Math.hypot(t.row - sb.row, t.col - sb.col);
                if (d < td) { td = d; te = t; }
            }
            return { r: sb.row + (Math.sign(sb.row - te.row) || 1) * 2, c: sb.col + (Math.sign(sb.col - te.col) || 1) * 2 };
        };
        // 1) 弱单位 (脆皮 hp≤8 或远程): 躲到最近立盾盾兵后方 (14 格内)
        const weak = this._my(u => u.state === 'idle' && !u.order && u.shieldMode !== 'erected' &&
            u.def.cls !== 'civilian' && (u.def.hp <= 8 || u.def.cls === 'ranged'));
        for (const u of weak) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            let best = null, bd = 14;
            for (const sb of sbs) {
                const d = Math.hypot(sb.row - u.row, sb.col - u.col);
                if (d < bd) { bd = d; best = sb; }
            }
            if (!best) continue;
            const rear = rearOf(best);
            // 已站在盾后方 (含侧翼) → 不动
            if (Math.sign(u.row - best.row) === Math.sign(rear.r - best.row) && Math.sign(u.col - best.col) === Math.sign(rear.c - best.col)) continue;
            items.push({ id: u.id, targetR: rear.r, targetC: rear.c, formation: 'line' });
            used.add(u.id);
        }
        // 2) 盾旁近战: 绕到盾后方站岗 (防绕后偷盾)
        for (const u of this._my(v => v.def.range === 1 && v.def.cls === 'melee' && v.state === 'idle' && !v.order && v.shieldMode !== 'erected' && !used.has(v.id))) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            let best = null, bd = 6;
            for (const sb of sbs) {
                const d = Math.hypot(sb.row - u.row, sb.col - u.col);
                if (d < bd) { bd = d; best = sb; }
            }
            if (!best) continue;
            const rear = rearOf(best);
            if (Math.sign(u.row - best.row) === Math.sign(rear.r - best.row) && Math.sign(u.col - best.col) === Math.sign(rear.c - best.col)) continue;
            items.push({ id: u.id, targetR: rear.r, targetC: rear.c, formation: 'line' });
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 指令层: 防御 + 阵型进攻 (规则四/五/六) ───────────
    // 指令层决定"命令什么": 各计划器为所属单位打执行层策略标签 (_strat)
    // 命令类型: move/deploy (前往/部署) → 命令优先; kill (击杀某单位) → 击杀优先;
    //           siege (对建筑持续伤害) → 拆建筑优先; retreat (撤退) → 撤离优先
    command() {
        const g = this.game;
        // 执行层标签每 tick 重置 — 指令层重新评估 (撤离标记 _retreating 由执行层跨 tick 维护)
        for (const u of g.units) {
            if (u.player === this.player && !u.dead) { u._strat = undefined; u._killTargetId = undefined; }
        }
        // 自动撤退 (战术): 残血单位弃任务回营 — 先于一切指令
        this.retreatPlan();

        const combat = this._my(u => u.def.cls !== 'civilian' && !u.mining && !g._garrisonTower(u));
        if (!combat.length) return;

        const threat = this._enemyThreat();
        const value = this._armyValue();

        // 移动城墙: 盾兵前出关隘立盾成线堵敌 (进攻时跳过)
        // 先于 shieldPlan: 盾兵先前出再立盾 (原地立盾会堵不住敌人)
        if (this.cfg.tactics.shield) this.movingWallPlan();

        // 盾兵立盾: 敌方逼近时举盾防御 (阵地坚守; 进攻接令会自动收盾)
        if (this.cfg.tactics.shield) this.shieldPlan();

        // 盾后掩护: 远程威胁时弱单位躲盾后, 近战守护盾兵后方
        if (this.cfg.tactics.shield) this.shieldCoverPlan();

        // 分层攻击 (战术): 空闲远程跟在最近近战身后, 近战跟在盾兵身后 (站位规则)
        this.layeredHoldPlan();

        // 编队集结: 空闲队员向队锚点收拢 (保持队内距离, 方便协调)
        if (this.cfg.tactics.squad) this.squadHold();

        // 编队三模式: 待命/行军/部署 (长蛇行军 + 展开攻击阵型 + 受袭反击 + 撤退补充)
        if (this.cfg.tactics.squad) this.squadPlan();

        // 长矛楔形放风筝: 攻击后主动后退换取更多轮齐射 (防守阶段)
        if (this.cfg.tactics.squad) this.kitePlan();

        // 防御优先: 大营受威胁 → 指定最近编队拦截, 必要时调拨空闲单位补强
        if (this.cfg.tactics.defense) this.defensePlan();

        // 脚本录入: 防守阶段空闲单位录入巡逻脚本 (2s 编程 → 按脚本行动, AI 不再逐帧派发)
        // 营地附近已就位单位沿前沿巡逻警戒; 有敌人时引擎迎击/击杀派发打断脚本 (战斗优先)
        this.scriptPlan();

        // 主动攻击: 空闲战斗单位靠近敌人 → 击杀命令 (修复: AI 不主动靠近并击杀近处敌人)
        this._cmdAggression();

        // 大件攒资期: 部队全部回营集结 (优先于反击 — 双方对称停战, 中场清空后民夫才能安全采矿;
        // 回营途中的守军遇敌会自动攻击 (攻击优先于移动指令), 大营不会空门)
        if (this._savingNow()) {
            if (this.attacking) this.attacking = false;
            const home = combat.filter(u => u._strat !== 'kill' &&   // 击杀命令进行中: 不召回
                !(u.type === 'spearman' && u.formation) &&
                Math.hypot(u.row - this._camp().row, u.col - this._camp().col) > 8);
            if (home.length) {
                const rp = this._camp();
                g.issueOrders(this.player, home.slice(0, RTS_RULES.MAX_CONTROL).map(u => ({
                    id: u.id, targetR: rp.row, targetC: rp.col, formation: 'line'
                })));
            }
            return;
        }

        // 敌军压境 → 就地反击 (进攻状态下继续执行进攻指令, 不转入防御)
        if (threat < 10 && !this.attacking) {
            const near = this._enemies(e => Math.hypot(e.row - this._camp().row, e.col - this._camp().col) < 14);
            if (near.length) {
                const home = combat.filter(u =>
                    u._strat !== 'kill' &&     // 已有击杀目标: 由执行层追击, 不重复派发
                    u.shieldMode !== 'erected' &&
                    u.type !== 'spearman' &&   // 长矛兵: 未成阵留营集结, 已成阵保持楔形拒止
                    Math.hypot(u.row - this._camp().row, u.col - this._camp().col) < 14).slice(0, RTS_RULES.MAX_CONTROL);
                if (home.length) {
                    const t = near[0];
                    g.issueOrder(this.player, home.map(u => u.id), t.row, t.col, 'line');
                    this.attacking = false;
                }
            }
            return;
        }

        // 进攻判定: 军队足够 且 距离上次指令 ≥2s (轮换波次维持压制)
        // 僵局解除: 15s 无新指令 → 强制进攻 (防止对峙冻结平局)
        const stale = g.time - this.lastCommand > 15;
        const shouldAttack = (stale || combat.length >= 7 || value >= 24) && (g.time - this.lastCommand >= 2);
        if (!shouldAttack) {
            // 兵力不足: 部队撤回大营附近集结 (避免孤军送死)
            if (this.attacking && combat.length < 4) {
                this.attacking = false;
            }
            return;
        }

        this.attacking = true;
        this.lastCommand = g.time;
        if (this.cfg.tactics.attack) this._attackOrder(combat);   // 战术库: 进攻态势关闭 → 不出击 (防御到底)
    }

    // 当前攻营阶段目标: 前线营地 → 次级营地 → 大营 (规则: 需依次攻陷前置营地)
    // stop: 近战停靠距目标中心距离 (2x2/十字营 = 1, 5x5 大营 = 2)
    _campTarget() {
        const ec = this._enemyCamp();
        const pick = (arr) => {
            let best = arr[0], bd = 1e9;
            const me = this._camp();
            for (const s of arr) {
                const d = Math.hypot(s.row - me.row, s.col - me.col);
                if (d < bd) { bd = d; best = s; }
            }
            return best;
        };
        const fronts = ec.subs.filter(s => s.kind === 'front');
        if (fronts.length) {
            const s = pick(fronts);
            return { kind: 'front', row: s.row, col: s.col, stop: 1 };
        }
        const seconds = ec.subs.filter(s => s.kind === 'second');
        if (seconds.length) {
            const s = pick(seconds);
            return { kind: 'second', row: s.row, col: s.col, stop: 1 };
        }
        return { kind: 'main', row: ec.row, col: ec.col, stop: 2 };
    }

    _nearestEnemy(u) {
        let best = null, bd = 1e9;
        for (const e of this._enemies()) {
            const d = Math.hypot(e.row - u.row, e.col - u.col);
            if (d < bd) { bd = d; best = e; }
        }
        return best;
    }

    // 最近的敌方无甲单位 (armor 为 null 或护甲 0, 30 格内) — 剑兵传统阵猎杀目标 (民夫/弓手等)
    _nearestUnarmored(u) {
        let best = null, bd = 30;
        for (const e of this._enemies()) {
            const a = e.def.armor;
            if (a && a[0] > 0) continue;
            const d = Math.hypot(e.row - u.row, e.col - u.col);
            if (d < bd) { bd = d; best = e; }
        }
        return best;
    }

    // 进攻指令: 阵型编组优先 (1 阵型 = 1 控制槽, 可指挥 8×3 单位),
    // 其余单位补足槽位; 近战楔形阵攻城, 远程保持射程, 骑士冲锋
    _attackOrder(combat) {
        const g = this.game;
        const ec = this._enemyCamp();
        const target = this._campTarget();   // 当前攻营阶段目标

        const items = [];
        const used = new Set();

        // 敌营周边敌方箭塔/城墙: 近战优先拆除 (塔挡射线+驻军输出, 墙挡推进; 塔在墙外侧, 先拆塔再拆墙)
        // 拆除是"途中任务"而非独占波次 — 只派 4 名近战专注拆建筑, 其余部队照常推进;
        // (修复: 独占波次在重防 (防御优先+威胁修塔) 下拆塔波次被中途拦截 → 塔永不倒 → 大营永不挨打)
        // 仅派"能攻击"的近战 (盾兵 noAttack/未成阵长矛兵 formationOnly 拆不了建筑, 不占槽位)
        // 已贴近目标的近战不重复派发 — 引擎 _tryAttack 会自动攻击 (重复指令 → moving → 无法攻击, 拆塔被拖慢)
        const canMelee = (u) => u.def.range === 1 && !u.def.noAttack &&
            !(u.def.formationOnly && !(u.formation && (u.formation.kind === 'pair' || u.formation.kind === 'spearman_wedge')));
        const nearCells = (u, cells) => cells.some(([r, c]) => Math.max(Math.abs(r - u.row), Math.abs(c - u.col)) <= 1);
        const towers = g.towers.filter(tw => tw.player !== this.player &&
            tw.cells.some(([r, c]) => Math.hypot(r - ec.row, c - ec.col) <= 14));
        if (towers.length) {
            const tw = towers[0];
            const melee = combat.filter(canMelee).filter(u => !used.has(u.id) && !nearCells(u, tw.cells)).slice(0, 4);
            if (melee.length) {
                // 全部指向建筑格本身 — 引擎软预订自动环绕散开 (纵列错开会把后排甩到 3~8 格外打不到)
                // 拆建筑优先 (执行层策略): 标记 _demolish, 建筑存活期间不被编队/集结/主动攻击拉走
                for (const u of melee) {
                    u._strat = 'siege';
                    u._demolish = true;
                    u._demolishRef = { row: tw.row, col: tw.col };
                }
                g.issueOrders(this.player, melee.map(u => ({ id: u.id, targetR: tw.row, targetC: tw.col, formation: 'line' })));
                for (const u of melee) used.add(u.id);
            }
        }
        const walls = g.walls.filter(w => w.player !== this.player &&
            w.cells.some(([r, c]) => Math.hypot(r - ec.row, c - ec.col) <= 12));
        if (walls.length) {
            const w = walls[0];
            // 拆墙与拆塔合计 ≤6 人, 剩余槽位留给大营推进 (修复: 双建筑在场时独占全部 8 槽)
            const melee = combat.filter(canMelee).filter(u => !used.has(u.id) && !nearCells(u, w.cells)).slice(0, Math.min(4, Math.max(2, 6 - used.size)));
            if (melee.length) {
                for (const u of melee) {
                    u._strat = 'siege';
                    u._demolish = true;
                    u._demolishRef = { row: w.row, col: w.col };
                }
                g.issueOrders(this.player, melee.map(u => ({ id: u.id, targetR: w.row, targetC: w.col, formation: 'line' })));
                for (const u of melee) used.add(u.id);
            }
        }

        // 波次轮换: 每波从不同单位开始选取, 让 8 槽覆盖更多部队
        this.waveIdx = (this.waveIdx || 0) + 1;
        const rot = this.waveIdx % Math.max(1, combat.length);
        const rotated = [...combat.slice(rot), ...combat.slice(0, rot)];

        // 1. 阵型编组: 每个阵型 = 1 槽 (楔形/长蛇/传统 → 压营; 矢型 → 直线冲锋)
        const fmts = [...g.formations.values()].filter(f => f.player === this.player &&
            g.units.some(u => u.id === f.leaderId && !u.dead) &&
            f.memberIds.every(mid => g.units.some(u => u.id === mid && !u.dead)));
        for (const f of fmts) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            const lead = g.units.find(u => u.id === f.leaderId);
            // 已派去拆塔/拆墙的单位: 阵型整组跳过, 不覆盖拆除派工
            if (used.has(lead.id) || f.memberIds.some(mid => used.has(mid))) continue;
            // 纯民夫传统阵型 (采矿搭档) 不参与进攻编组
            const allCiv = [f.leaderId, ...f.memberIds].every(id => {
                const u = g.units.find(x => x.id === id);
                return u && u.def.cls === 'civilian';
            });
            if (allCiv) continue;
            if (f.kind === 'arrow') {
                // 矢型: 直线冲锋当前阶段目标; 避开长矛楔形阵攻击范围 (攻击成阵长矛兵受额外伤害 → 绕开后攻)
                const pt = this._avoidSpearRanges(lead, { row: target.row, col: target.col });
                items.push({ fid: f.fid, targetR: pt.row, targetC: pt.col });
            } else if (f.kind === 'spearman_wedge') {
                // 长矛楔形: 拦截最近敌单位 (阵前 3~4 格打敌), 无敌人则压向目标营地
                const e = this._nearestEnemy(lead);
                if (e) {
                    const pt = this._campPoint(lead, 4, { row: e.row, col: e.col });
                    items.push({ fid: f.fid, targetR: pt[0], targetC: pt[1] });
                } else {
                    const pt = this._campPoint(lead, target.stop, target);
                    items.push({ fid: f.fid, targetR: pt[0], targetC: pt[1] });
                }
            } else if (f.kind === 'pair') {
                // 传统阵型 (剑兵): 优先猎杀敌方无甲单位 (民夫/弓手等, 剑兵 10 伤秒杀 8hp 民夫), 无则压向目标营地
                const e = this._nearestUnarmored(lead);
                if (e) {
                    const pt = this._campPoint(lead, 2, { row: e.row, col: e.col });
                    items.push({ fid: f.fid, targetR: pt[0], targetC: pt[1] });
                } else {
                    const pt = this._campPoint(lead, target.stop, target);
                    items.push({ fid: f.fid, targetR: pt[0], targetC: pt[1] });
                }
            } else {
                const pt = this._campPoint(lead, target.stop, target);
                items.push({ fid: f.fid, targetR: pt[0], targetC: pt[1] });
            }
            used.add(f.leaderId);
            for (const mid of f.memberIds) used.add(mid);
        }

        // 1.5 编队出击 → 由 squadPlan (编队三模式: 待命/行军/部署) 接管;
        // 编队成员不在此重复派发 (避免与行军列队/部署展开指令冲突)
        const squadded = new Set();
        for (const s of this.squads) for (const id of s.members) squadded.add(id);

        // 2. 未入编骑士: 直线冲锋当前阶段目标 (1 槽 1 单位)
        for (const k of rotated) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            if (k.type !== 'knight' || used.has(k.id)) continue;
            const pt = this._avoidSpearRanges(k, { row: target.row, col: target.col });
            items.push({ id: k.id, targetR: pt.row, targetC: pt.col, formation: 'line' });
            used.add(k.id);
        }

        // 3. 剩余槽位: 未入编单位 (近战压营边, 远程保持射程; 盾兵举盾压最前线掩护冲锋)
        for (const u of rotated) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            if (used.has(u.id) || u.def.cls === 'knight' || squadded.has(u.id)) continue;
            // 象兵: 攻坚重器 — 近战压营 (扇形 16 破甲4 + 对建筑双倍, 远程射线由引擎自动补)
            if (u.type === 'elephant_warrior') {
                const pt = this._campPoint(u, target.stop, target);
                items.push({ id: u.id, targetR: pt[0], targetC: pt[1], formation: 'line' });
                used.add(u.id);
                continue;
            }
            // 盾兵: 举盾顶在最前线 (比近战靠前 1 格), 保护格掩护身后的友军; 引擎允许举盾移动 (4s/格)
            if (u.type === 'shield_bearer') {
                if (u.shieldMode !== 'erected' && !u.shieldBroken && u.state !== 'moving') g.raiseShield(u);
                const pt = this._campPoint(u, Math.max(0, target.stop - 1), target);
                items.push({ id: u.id, targetR: pt[0], targetC: pt[1], formation: 'line' });
                used.add(u.id);
                continue;
            }
            // 脆皮远程 (弓/弩/法师/治疗师): 分层攻击开启 → 不冲锋, 恒在最近近战身后 2 格输出;
            // 否则旧逻辑: 有立盾盾兵保护才前出 (站位在盾兵后方 2 格), 无盾留守大营, 盾被禁用按射程推进
            if (u.type === 'archer' || u.type === 'crossbowman' || u.type === 'mage' || u.type === 'healer') {
                if (this.cfg.tactics.layeredAttack) {
                    const e = this._nearestEnemy(u) || target;
                    let melee = null, md = 14;
                    for (const m of this._my(x => x.def.range === 1 && x.def.cls !== 'civilian' && x.type !== 'shield_bearer' && !g._garrisonTower(x))) {
                        const d = Math.hypot(m.row - u.row, m.col - u.col);
                        if (d < md) { md = d; melee = m; }
                    }
                    if (melee) {
                        const dr = Math.sign(melee.row - e.row) || 1;
                        const dc = Math.sign(melee.col - e.col) || 1;
                        items.push({ id: u.id, targetR: melee.row + dr * 2, targetC: melee.col + dc * 2, formation: 'line' });
                    } else {
                        const pt = this._campPoint(u, Math.max(4, u.def.range - 2), target);
                        items.push({ id: u.id, targetR: pt[0], targetC: pt[1], formation: 'line' });
                    }
                    used.add(u.id);
                    continue;
                }
                const sb = this._my(x => x.type === 'shield_bearer' && x.shieldMode === 'erected')[0];
                if (sb) {
                    const e = this._nearestEnemy(sb) || target;
                    const dr = Math.sign(sb.row - e.row) || 1;
                    const dc = Math.sign(sb.col - e.col) || 1;
                    items.push({ id: u.id, targetR: sb.row + dr * 2, targetC: sb.col + dc * 2, formation: 'line' });
                } else if (this.cfg.tactics.shield && this.cfg.recruit.shield_bearer.on) {
                    // 盾兵可用但尚未成型: 留守大营集结 (等盾兵掩护)
                    const rp = this._camp();
                    items.push({ id: u.id, targetR: rp.row, targetC: rp.col, formation: 'line' });
                } else {
                    // 盾兵被禁用/战术关闭: 按射程正常推进 (过滤无效的"等盾"部署 → 远程每次都能出阵)
                    const pt = this._campPoint(u, Math.max(4, u.def.range - 2), target);
                    items.push({ id: u.id, targetR: pt[0], targetC: pt[1], formation: 'line' });
                }
                used.add(u.id);
                continue;
            }
            // 未成楔形的长矛兵: 回大营按楔形几何集结 (安全成军; 单独长矛兵无战斗力)
            if (u.type === 'spearman' && !(u.formation && u.formation.kind === 'spearman_wedge')) {
                const myCamps = g.camps[this.player];
                // 集结地: 大营 (最安全, 需在己方主力保护下成军)
                const rp = { row: myCamps.row, col: myCamps.col };
                const group = this._my(x => x.type === 'spearman' && !(x.formation && x.formation.kind === 'spearman_wedge'));
                const gi = group.indexOf(u);
                items.push({ id: u.id, targetR: rp.row, targetC: rp.col, formation: 'wedge', groupIndex: gi, groupSize: group.length });
                used.add(u.id);
                continue;
            }
            // 未成阵的剑兵: 与最近同类剑兵凑成传统阵型 (单独剑兵无战斗力; 成阵后由阵型编组接管)
            if (u.type === 'sword_warrior' && !u.formation) {
                let mate = null, md = 1e9;
                for (const x of this._my(v => v.type === 'sword_warrior' && !v.formation && v.id !== u.id && !used.has(v.id))) {
                    const d = Math.hypot(x.row - u.row, x.col - u.col);
                    if (d < md) { md = d; mate = x; }
                }
                if (mate) {
                    const dr = mate.row >= u.row ? 1 : -1, dc = mate.col >= u.col ? 1 : -1;
                    items.push({ id: u.id, targetR: mate.row + dr, targetC: mate.col + dc, formation: 'line' });
                    used.add(u.id);
                    continue;
                }
            }
            // 近战分层: 跟在最近立盾盾兵身后 1 格 (无盾 → 压营边); 远程按射程推进
            if (this.cfg.tactics.layeredAttack && u.def.range === 1) {
                const e = this._nearestEnemy(u) || target;
                let sb = null, bd = 12;
                for (const s of this._my(x => x.type === 'shield_bearer' && x.shieldMode === 'erected')) {
                    const d = Math.hypot(s.row - u.row, s.col - u.col);
                    if (d < bd) { bd = d; sb = s; }
                }
                if (sb) {
                    const dr = Math.sign(sb.row - e.row) || 1;
                    const dc = Math.sign(sb.col - e.col) || 1;
                    items.push({ id: u.id, targetR: sb.row + dr, targetC: sb.col + dc, formation: 'line' });
                    used.add(u.id);
                    continue;
                }
            }
            const pt = u.def.range === 1 ? this._campPoint(u, target.stop, target) : this._campPoint(u, Math.max(4, u.def.range - 2), target);
            items.push({ id: u.id, targetR: pt[0], targetC: pt[1], formation: 'line' });
            used.add(u.id);
        }

        if (items.length) g.issueOrders(this.player, items);
    }

    // 部署格修正: 目标格在敌方营地/建筑内 → 沿 "营地中心→目标" 方向外推至可部署格
    // (营地格不可占 → 阵型形状落位失败 → 部署永远无法展开; 外推保证形状可成形)
    _clearOfCamp(r, c) {
        const g = this.game;
        const bad = (rr, cc) => g._inCamp(rr, cc, this._enemy()) || !!g._subAt(rr, cc) ||
            !!g._wallAt(rr, cc) || !!g._towerAt(rr, cc);
        if (!bad(r, c)) return [r, c];
        const ec = this._enemyCamp();
        const dr = r - ec.row, dc = c - ec.col;
        const dl = Math.max(1, Math.hypot(dr, dc));
        for (let k = 1; k <= 8; k++) {
            const nr = Math.round(ec.row + (dr / dl) * (dl + k));
            const nc = Math.round(ec.col + (dc / dl) * (dl + k));
            if (!bad(nr, nc)) return [nr, nc];
        }
        return [r, c];
    }

    // 骑士矢型阵冲击: 避开长矛楔形阵攻击范围 (攻击成阵长矛兵 = 额外伤害) — 沿垂直方向绕开
    _avoidSpearRanges(u, pt) {
        const g = this.game;
        const inRange = (r, c) => {
            for (const f of g.formations.values()) {
                // 只收集「敌方」长矛楔形：这是己方骑士要绕开的杀伤带
                if (f.player === this.player || f.kind !== 'spearman_wedge') continue;
                const lead = g.units.find(x => x.id === f.leaderId && !x.dead);
                if (!lead) continue;
                const fv = _dirVec(f.facing);
                for (const p of [[0, 3], [0, 4]]) {
                    const w = g._formWorld(fv, p);
                    if (Math.hypot(lead.row + w[0] - r, lead.col + w[1] - c) <= 3.5) return true;
                }
            }
            return false;
        };
        if (!inRange(pt.row, pt.col)) return pt;
        const dr = pt.row - u.row, dc = pt.col - u.col;
        const dl = Math.max(1, Math.hypot(dr, dc));
        for (const off of [6, -6, 9, -9, 12, -12]) {
            const cand = { row: Math.round(pt.row + (-dc / dl) * off), col: Math.round(pt.col + (dr / dl) * off) };
            if (!inRange(cand.row, cand.col)) return cand;
        }
        return pt;   // 绕不开 → 原目标 (由碰撞/战斗自行解决)
    }

    // 沿 "单位→目标" 方向, 停在距目标中心 stopDist 处; 远程单位强制与目标同行/同列 (主方向攻击 — 方向由移动决定, 斜向停点打不到)
    _campPoint(u, stopDist, target) {
        const t = target || this._enemyCamp();
        const dr = u.row - t.row, dc = u.col - t.col;
        const dist = Math.max(1, Math.hypot(dr, dc));
        const pt = [Math.round(t.row + (dr / dist) * stopDist), Math.round(t.col + (dc / dist) * stopDist)];
        if (u.def.range > 1) {
            // 远程: 只取同行/同列候选 (最近者) — 主向停点, 到达后最后一步主向 → 方向正确
            const cands = [
                [t.row, Math.round(t.col + Math.sign(dc || 1) * stopDist)],
                [Math.round(t.row + Math.sign(dr || 1) * stopDist), t.col]
            ];
            let best = cands[0], bd = 1e9;
            for (const c of cands) {
                const d = Math.hypot(c[0] - u.row, c[1] - u.col);
                if (d < bd) { bd = d; best = c; }
            }
            return best;
        }
        const cands = [
            pt,
            [t.row, Math.round(t.col + Math.sign(dc || 1) * stopDist)],
            [Math.round(t.row + Math.sign(dr || 1) * stopDist), t.col]
        ];
        let best = pt, bd = 1e9;
        for (const c of cands) {
            const d = Math.hypot(c[0] - u.row, c[1] - u.col);
            if (d < bd) { bd = d; best = c; }
        }
        return best;
    }

    // ═══════════════════════════════════════════════════════════════
    // 执行层: 单位级策略解析 (指令层 → 执行层)
    // 策略: _strat ∈ { 'order' 命令优先 / 'kill' 击杀优先 / 'siege' 拆建筑优先 / 'retreat' 撤离优先 }
    // 每 tick 在指令层之后运行: 击杀目标追击与纪律判定、撤退维持、拆建筑标记清理、床弩建筑偏好
    // ═══════════════════════════════════════════════════════════════

    // 单位硬价值 (纪律优先偏离评分用; 与 ai/ 主游戏 _getHardValue 同构)
    _unitValue(u) {
        const v = { civilian: 2, swift_civilian: 2, strong_civilian: 4, thrower_civilian: 1,
            axe_warrior: 6, armor_destroyer: 4, sword_warrior: 6, spearman: 5, strongman: 8,
            shield_bearer: 12, archer: 6, crossbowman: 6, cavalry: 10, knight: 16,
            knight_apprentice: 4, mage: 20, healer: 20, ballista: 16, elephant_warrior: 56 };
        return v[u.type] || 6;
    }

    // 击杀目标综合价值: 硬价值 + 残血加成 (残血目标优先补刀)
    _killScore(e) {
        return this._unitValue(e) + (1 - Math.max(0, e.hp) / e.maxHp) * 20;
    }

    // "1 秒内可抵达"判定: 距离 ≤ 移速/2 (1s 可移动格数) + 攻击触及 (近战 +1) + 容差
    _inOneSecReach(u, e) {
        return Math.hypot(e.row - u.row, e.col - u.col) <= (u.def.speed / 2) + (u.def.range === 1 ? 1 : 0) + 0.5;
    }

    // ─────────── 自动撤退 (战术): hp < 25% 弃任务回最近营地 ───────────
    // 指令层: 残血单位立即清空任务并标记 _retreating (执行层持续重发撤退指令直到恢复)
    // 营地恢复设定: 大营格内 2HP/s, 次级营地格内 1HP/s (RTS_RULES.CAMP_HEAL, 引擎侧生效)
    retreatPlan() {
        const g = this.game;
        if (!this.cfg.tactics.autoRetreat) return;
        for (const u of this._my()) {
            if (u.dead) continue;
            if (u.hp < u.maxHp * 0.25 && !u._retreating) {
                u._retreating = true;
                u.order = null; u.engagePath = null;   // 放弃所有任务
                u.mining = null; u._mineRetry = 0;     // 采矿中: 终止采矿 (引擎 idle 优先恢复采矿 → 会无视撤退指令)
                u._buildWall = null; u._buildTower = null;   // 筑墙/建塔任务放弃
                if (u.shieldMode === 'erected') g.lowerShield(u);
                this._stratTag(u, 'retreat');
            }
        }
    }

    _stratTag(u, strat) { if (u) u._strat = strat; }

    // 最近营地 (大营 + 存活次级营地取最近); 目标格 = 营地内可部署空格 (恢复只在营地格内生效)
    _retreatPoint(u) {
        const g = this.game;
        const subs = this._camp().subs.filter(s => s.hp > 0);
        let best = this._camp(), bd = 1e9;
        for (const c of [this._camp(), ...subs]) {
            const d = Math.hypot(c.row - u.row, c.col - u.col);
            if (d < bd) { bd = d; best = c; }
        }
        const free = (r, c) => !g.cellBlocked(r, c, u) && !g._resvAt(r, c, u);
        const cells = best.cells || [];
        for (const [r, c] of cells) if (free(r, c)) return { row: r, col: c };
        for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
            const r = best.row + dr, c = best.col + dc;
            if (free(r, c)) return { row: r, col: c };
        }
        return { row: best.row, col: best.col };
    }

    // ─────────── 主动攻击 (修复): 空闲战斗单位靠近敌人 → 击杀命令 ───────────
    // 引擎迎击只覆盖"射程 + 2s 移动 + 1" (约 4~6 格) — 本计划把主动击杀范围扩到 ~7/10 格,
    // 空闲单位直接收到"击杀某单位"命令并由执行层追击 (不再干等引擎迎击)
    _cmdAggression() {
        const g = this.game;
        if (this.attacking || this._savingNow()) return;   // 总攻/攒资期不散兵游斗
        const squadded = new Set();
        for (const s of this.squads) for (const id of s.members) squadded.add(id);
        const items = [];
        for (const u of this._my(x => x.def.cls !== 'civilian' && x.type !== 'healer' &&
            !g._garrisonTower(x) && x.state === 'idle' && !x.order && !x.formation &&
            !x._chokeTarget && !x._chokeRally && !x._chokeShape && !x._chokeDone &&
            x.shieldMode !== 'erected' && !x._sqWedge && !x._demolish && !squadded.has(x.id))) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            const reach = x => x.def.range === 1 ? 7 : 10;   // 近战 ~1s 移动+攻击, 远程 10
            let best = null, bd = reach(u);
            for (const e of this._enemies()) {
                const d = Math.hypot(e.row - u.row, e.col - u.col);
                if (d < bd) { bd = d; best = e; }
            }
            if (!best) continue;
            u._strat = 'kill';
            u._killTargetId = best.id;
            items.push({ id: u.id, targetR: best.row, targetC: best.col, formation: 'line' });
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 分层攻击 (战术): 空闲单位站位 — 远程恒在近战身后, 近战恒在盾兵身后 ───────────
    // 进攻部署的站位见 _attackOrder (远程 → 最近近战身后 2 格 / 近战 → 最近立盾盾兵身后 1 格)
    layeredHoldPlan() {
        const g = this.game;
        if (!this.cfg.tactics.layeredAttack) return;
        if (this.attacking) return;
        if (!this._enemies().length) return;
        const items = [];
        // 近战 → 最近立盾盾兵身后 1 格
        const sbs = this._my(u => u.type === 'shield_bearer' && u.shieldMode === 'erected');
        for (const u of this._my(x => x.def.range === 1 && x.def.cls === 'melee' && x.type !== 'shield_bearer' &&
            x.state === 'idle' && !x.order && !x.formation && !g._garrisonTower(x) && !x._demolish)) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            if (!sbs.length) break;
            let sb = null, bd = 10;
            for (const s of sbs) {
                const d = Math.hypot(s.row - u.row, s.col - u.col);
                if (d < bd) { bd = d; sb = s; }
            }
            if (!sb) continue;
            const e = this._nearestEnemy(sb);
            if (!e) continue;
            const dr = Math.sign(sb.row - e.row) || 1, dc = Math.sign(sb.col - e.col) || 1;
            items.push({ id: u.id, targetR: sb.row + dr, targetC: sb.col + dc, formation: 'line' });
        }
        // 远程 → 最近近战身后 2 格
        for (const u of this._my(x => x.def.cls === 'ranged' && x.type !== 'ballista' && x.type !== 'healer' &&
            x.state === 'idle' && !x.order && !x.formation && !g._garrisonTower(x))) {
            if (items.length >= RTS_RULES.MAX_CONTROL) break;
            const e = this._nearestEnemy(u);
            if (!e) continue;
            let melee = null, md = 12;
            for (const m of this._my(x => x.def.range === 1 && x.def.cls !== 'civilian' && x.type !== 'shield_bearer')) {
                const d = Math.hypot(m.row - u.row, m.col - u.col);
                if (d < md) { md = d; melee = m; }
            }
            if (!melee) continue;
            const dr = Math.sign(melee.row - e.row) || 1, dc = Math.sign(melee.col - e.col) || 1;
            items.push({ id: u.id, targetR: melee.row + dr * 2, targetC: melee.col + dc * 2, formation: 'line' });
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    // ─────────── 执行层主循环: 逐单位维持/纠正指令层命令 ───────────
    // 1) 撤离优先: 撤退中持续重发指令 (防被其他机制拉走), 恢复 (hp ≥ 60%) 后解除
    // 2) 击杀优先: 目标存活 → 重发"接近并攻击"到目标当前位置 (追击);
    //    纪律优先 (战术) 开启 → 命令有效时绝不偏离; 关闭 → 1s 内可抵达的更高价值目标可违令切换
    // 3) 拆建筑优先: 建筑被拆 → 清标记 (回归编队/集结)
    // 4) 床弩优先攻击建筑 (战术): 设置引擎瞄准偏好 u.siegePrefer
    executeLayer() {
        const g = this.game;
        const discipline = this.cfg.tactics.discipline;
        const items = [];
        const send = (u, r, c) => {
            if (items.length < RTS_RULES.MAX_CONTROL) items.push({ id: u.id, targetR: r, targetC: c, formation: 'line' });
        };

        for (const u of g.units) {
            if (u.dead || u.player !== this.player) continue;
            // 床弩优先攻击建筑: 引擎瞄准偏好 (每 tick 同步战术开关)
            if (u.type === 'ballista') u.siegePrefer = !!this.cfg.tactics.ballistaSiege;

            if (u._retreating) {
                // 撤离优先: 恢复后解除; 未恢复 → 重发撤退指令 (持续占住单位, 防迎击追敌/被拉走)
                if (u.hp >= u.maxHp * 0.6) {
                    u._retreating = false;
                    u._strat = undefined;
                    continue;
                }
                const pt = this._retreatPoint(u);
                if (!u.order || Math.hypot(u.order.targetR - pt.row, u.order.targetC - pt.col) > 2) {
                    send(u, pt.row, pt.col);
                }
                continue;
            }

            if (u._strat === 'kill' && u._killTargetId !== undefined) {
                // 击杀优先: 目标有效性 (存活/敌方/30 格内可达)
                let t = g.units.find(x => x.id === u._killTargetId);
                const valid = t && !t.dead && t.player !== u.player &&
                    Math.hypot(t.row - u.row, t.col - u.col) <= 30;
                if (!valid) { u._killTargetId = undefined; u._strat = undefined; continue; }
                // 纪律优先: 开启 → 命令有效时绝不偏离; 关闭 → 允许违令 (1s 内可抵达且价值更高)
                if (!discipline) {
                    let best = t, bs = this._killScore(t);
                    for (const e of this._enemies()) {
                        if (e.id === t.id || !this._inOneSecReach(u, e)) continue;
                        const s = this._killScore(e);
                        if (s > bs) { bs = s; best = e; }
                    }
                    if (best.id !== t.id) { u._killTargetId = best.id; t = best; }
                }
                // 重发指令到目标当前位置 (目标移动后持续追击)
                if (!u.order || Math.hypot(u.order.targetR - t.row, u.order.targetC - t.col) > 1.5) {
                    send(u, t.row, t.col);
                }
                continue;
            }

            if (u._strat === 'siege' && u._demolishRef) {
                // 拆建筑优先: 建筑被拆 → 清标记 (下一轮回归编队/集结); 未拆 → 引擎自动攻击, 不派发
                const { row, col } = u._demolishRef;
                const epl = u.player === 1 ? 2 : 1;
                const alive = !!g._towerAt(row, col) || !!g._wallAt(row, col) ||
                    (g._subAt(row, col) || {}).p === epl || g._inCamp(row, col, epl);
                if (!alive) {
                    u._demolish = false; u._demolishRef = null; u._strat = undefined;
                }
                continue;
            }
            // 命令优先/空闲: 由指令层每 tick 重新评估, 执行层不干预 (引擎按指令/迎击自行运转)
        }
        if (items.length) g.issueOrders(this.player, items);
    }

    tick(dt) {
        this.tickT += dt;
        if (this.tickT < 0.25) return;
        this.tickT = 0;
        if (this.game.over) return;
        this.economy();
        this.recruit();
        if (this.cfg.tactics.build) {
            this.wallPlan();
            this.towerPlan();
            this.garrisonPlan();
        }
        this.throwerPlan();
        this._squadT += 0.25;
        if (this._squadT >= 2 && this.cfg.tactics.squad) this.updateSquads();   // 编队每 2s 重评 (轻量)
        this.command();        // 指令层: 决定命令
        this.executeLayer();   // 执行层: 逐单位执行/维持命令 (击杀追击/纪律/撤退/拆建筑/床弩偏好)
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AIController };
}
