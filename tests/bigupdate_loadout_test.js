#!/usr/bin/env node
/**
 * tests/bigupdate_loadout_test.js — 大更新（2026-12-22）12 卡槽选卡系统 / 隐藏经营 / 10×10 地图
 *
 * 覆盖：
 *  1) 目录：14 单位 / 14 卡牌 / 3 建筑，与 data/buildings.json、CardManager.cardTypes 一致；
 *  2) 12 槽校验：恰好 12、去重、未知过滤、normalize/validate/fill、legacy 全量；
 *  3) AI 秘密选卡：恰好 12、6~10 单位 + 1~2 建筑 + 0~2 卡、非全量、可复现 rng；
 *  4) sessionStorage 暂存：写/读/清理、非法项丢弃；
 *  5) CardManager：初始手牌/抽卡只来自玩家所选卡池、空卡池、幂等 applyPlayerLoadout、
 *     已动牌不重抽、读档/快照剩余池重建（含延迟 resync）、legacy 旧逻辑不回归；
 *  6) BuildingManager：部署面板只显示所选单位/建筑 + 免费军旗；未选单位/建筑拒绝、
 *     选中单位可放、legacy 仍全量；城墙朝向旋转；placeDeploymentBuilding 走 fortificationManager；
 *  7) AIDeploymentManager：只部署 AI loadout 内单位（含穷尽兜底），仍能完成布阵；
 *  8) 新局应用 / 在线 setLoadout hook：写入 deploymentConfig.loadouts、AI 自动补齐、不覆盖读档；
 *  9) 隐藏经营模式：showModeSelection 隐藏 standard 按钮（保留内部 onclick）；loadout 流程 headless 不崩；
 * 10) 10×10 地图：TerrainGenerator.SIZE_LIMITS/generate、随机地图面板下限、地图编辑器下限。
 *
 * 用法：node tests/bigupdate_loadout_test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const H = require('./headless_smoke.js');

const ROOT = path.resolve(__dirname, '..');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const DL = g('DeploymentLoadout');
const CardManager = g('CardManager');
const BuildingManager = g('BuildingManager');
const AIDeploymentManager = g('AIDeploymentManager');
const TerrainGenerator = g('TerrainGenerator');
const RandomMapOptions = g('window.RandomMapOptions');
const WarPieceGame = g('WarPieceGame');
const sessionStorageStub = g('window.sessionStorage');

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const d = await fn();
        passed++;
        console.log(`  ✅ ${name}${d ? '  — ' + d : ''}`);
    } catch (e) {
        failed++;
        console.log(`  ❌ ${name}  — ${e.message}`);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { return JSON.stringify(v); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sameSet = (a, b) => q((a || []).slice().sort()) === q((b || []).slice().sort());
const TOTAL = l => (l.units || []).length + ((l.tactics || l.cards || []).length) + (l.buildings || []).length;
const clone = v => JSON.parse(JSON.stringify(v));

/** 用真实目录造一套合法 12 项 loadout（可覆盖某些字段） */
function loadoutWith(over) {
    const base = DL.generateDefaultLoadout();
    const o = Object.assign({}, over || {});
    if (o.cards && !o.tactics) o.tactics = o.cards;
    delete o.cards;
    return Object.assign({}, base, o);
}

const ALL_UNITS = DL.units.map(u => u.id);

/* ───────────────────────── 1. 目录 ───────────────────────── */
async function testCatalog() {
    console.log('\n── 1. 选卡目录（14 单位 / 14 卡牌 / 3 建筑） ──');
    await check('K1 目录数量与 v2 槽位（6 单位/建筑 + 4 锦囊）', () => {
        assert(DL.SLOT_COUNT === 10 && DL.UB_SLOT_COUNT === 6 && DL.TACTIC_SLOT_COUNT === 4, 'v2 槽位常量不对: ' + [DL.SLOT_COUNT, DL.UB_SLOT_COUNT, DL.TACTIC_SLOT_COUNT]);
        assert(DL.units.length === 14 && DL.cards.length === 22 && DL.buildings.length === 3,
            `目录数量不对: ${DL.units.length}/${DL.cards.length}/${DL.buildings.length}`);
        return '14 单位 / 22 卡牌（21+v3.2占星术）/ 3 建筑 / v2 = 6 UB +4 锦囊';
    });
    await check('K2 单位目录与 data/buildings.json 的 id/名称/价格一致', () => {
        const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'buildings.json'), 'utf8'));
        const deps = json.deploymentUnits || [];
        assert(deps.length === DL.units.length, `buildings.json 单位数 ${deps.length} ≠ ${DL.units.length}`);
        for (const d of deps) {
            const e = DL.units.find(u => u.id === d.id);
            assert(e, '选卡目录缺少单位: ' + d.id);
            assert(e.name === d.name && e.basePrice === d.basePrice && e.icon === d.icon,
                `单位 ${d.id} 与 buildings.json 不一致: ${q({ e, d })}`);
        }
        return '14/14 一致（id / name / icon / basePrice）';
    });
    await check('K3 卡牌目录与 CardManager.cardTypes 的 id/名称/费用/类型一致', () => {
        const game = { deploymentConfig: {}, playerManager: { currentPlayerId: 1, players: { 1: {}, 2: {} } }, updateGameInfo() {} };
        const cm = new CardManager(game);
        const real = Object.values(cm.cardTypes).filter(c => c && c.id !== 'light_possession_temp');
        assert(real.length === 22, 'cardTypes 应有 22 张正式卡（原14+7新卡+v3.2占星术），实际 ' + real.length);
        for (const c of DL.cards) {
            const r = cm.cardTypes[c.id];
            assert(r && r.id === c.id, '卡牌目录 id 无对应 Card 类: ' + c.id);
            assert(r.name === c.name, `${c.id} 名称不一致: ${r.name} vs ${c.name}`);
            assert(Number(r.cost) === Number(c.cost), `${c.id} 费用不一致: ${r.cost} vs ${c.cost}`);
            assert(r.type === c.cardType, `${c.id} 类型不一致: ${r.type} vs ${c.cardType}`);
        }
        return '21/21 一致（含7新卡 id / name / cost / type）';
    });
    await check('K4 建筑目录：campfire 6金 1×1 / wall 8金 4×1 / arrow_tower 12金 2×2', () => {
        const b = id => DL.getEntry('building', id);
        assert(b('campfire').price === 6 && b('campfire').width === 1 && b('campfire').height === 1, 'campfire 价格/尺寸不对');
        assert(b('wall').price === 8 && b('wall').width === 4 && b('wall').height === 1 && b('wall').health === 32, 'wall 价格/尺寸/生命不对');
        assert(b('arrow_tower').price === 12 && b('arrow_tower').width === 2 && b('arrow_tower').height === 2 && b('arrow_tower').health === 40, 'arrow_tower 价格/尺寸/生命不对');
        assert(DL.BANNER.id === 'banner' && DL.BANNER.price === 0 && DL.BANNER.width === 1 && DL.BANNER.height === 3 && DL.BANNER.health === 100, '军旗定义不对');
        assert(!DL.buildings.some(x => x.id === 'banner'), '军旗不应出现在可选建筑目录（不占卡槽）');
        return '6/8/12 金；1×1 / 4×1 / 2×2；军旗 1×3 免费不占槽';
    });
    await check('K5 v3.1 库存：休养生息已删；旧有锦囊库存 ceil(旧/2)，公共牌保持原值', () => {
        const cm = new CardManager({ deploymentConfig: {}, playerManager: { currentPlayerId: 1, players: { 1: {}, 2: {} } } });
        const cfg = cm.baseCardPoolConfig;
        assert(!Object.prototype.hasOwnProperty.call(cfg, 'rest_and_recover'), '基础池不应再有休养生息');
        assert(!cm.cardTypes.rest_and_recover, 'cardTypes 不应再有休养生息');
        assert(!DL.getEntry('card', 'rest_and_recover'), '卡牌目录不应再有休养生息');
        const oldTactics = { quick_action: [3, 2], battle_armor: [8, 4], battle_medic: [4, 2], charge_forward: [6, 3], japanese_apology: [2, 1], armor_piercing_edge: [3, 2], voodoo_doll: [4, 2], fire_attack: [5, 3], transcendent_awakening: [2, 1] };
        for (const id of Object.keys(oldTactics)) {
            const [oldN, want] = oldTactics[id];
            assert(want === Math.ceil(oldN / 2), '测试期望值不是向上取整: ' + id);
            assert(cfg[id] === want, `旧锦囊 ${id} 库存应为 ceil(${oldN}/2)=${want}，实际 ${cfg[id]}`);
        }
        const publicCards = { rolling_connection: 3, global_view: 3, eternal_night: 3, sunshine: 4, light_possession: 2 };
        for (const id of Object.keys(publicCards)) assert(cfg[id] === publicCards[id], `公共牌 ${id} 库存不应被腰斩：期望 ${publicCards[id]}，实际 ${cfg[id]}`);
        return '旧锦囊 9 张全部 ceil(旧/2)；公共 5 张保持；休养生息三处均无';
    });
}

/* ───────────────────────── 2. 校验 ───────────────────────── */
async function testValidation() {
    console.log('\n── 2. 6+4 v2校验 / normalize / 旧v1只读兼容 ──');
    await check('V1 generateDefaultLoadout：合法 v2（5单位+1建筑=6；4锦囊；含骑士学徒+骑士协同）', () => {
        const def = DL.generateDefaultLoadout();
        const v = DL.validateLoadout(def);
        assert(v.valid === true && v.total === 10, '默认配置应合法: ' + q(v.errors));
        assert(def.version === 2 && def.units.length === 5 && def.buildings.length === 1 && def.tactics.length === 4, '默认配比不对: ' + q(def));
        assert(def.units.includes('knight') && def.units.includes('knight_apprentice'), '推荐配置应成对包含骑士+学徒');
        return q({ u: def.units.length, b: def.buildings.length, t: def.tactics.length });
    });
    await check('V2 必须恰好 6 单位/建筑 + 4 锦囊：少/多任意一边均非法', () => {
        const d = DL.generateDefaultLoadout();
        const ub5 = clone(d); ub5.units.pop();
        const va = DL.validateLoadout(ub5);
        assert(va.valid === false && va.errors.some(e => /单位\/建筑必须恰好选择 6/.test(e)), '5 单位/建筑应非法: ' + q(va.errors));
        const ub7 = clone(d); ub7.units.push('sword_warrior');
        assert(DL.validateLoadout(ub7).valid === false, '7 单位/建筑应非法');
        const t3 = clone(d); t3.tactics.pop();
        const vt = DL.validateLoadout(t3);
        assert(vt.valid === false && vt.errors.some(e => /锦囊必须恰好选择 4/.test(e)), '3 锦囊应非法: ' + q(vt.errors));
        const t5 = clone(d); t5.tactics.push('voodoo_doll');
        assert(DL.validateLoadout(t5).valid === false, '5 锦囊应非法');
        return '单位/建筑 5/7 非法，锦囊 3/5 非法';
    });
    await check('V3 重复 / 未知 / 公共卡塞锦囊槽 / 没有单位 / 旧v1均被拒', () => {
        const d = DL.generateDefaultLoadout();
        const dup = clone(d); dup.tactics[1] = dup.tactics[0];
        assert(DL.validateLoadout(dup).errors.some(e => /重复/.test(e)), '重复锦囊应报错');
        const unk = clone(d); unk.units[0] = 'not_a_unit';
        assert(DL.validateLoadout(unk).errors.some(e => /未知/.test(e)), '未知单位应报错');
        const pub = clone(d); pub.tactics[0] = 'sunshine';
        assert(DL.validateLoadout(pub).errors.some(e => /公共卡不能放入锦囊槽/.test(e)), '公共卡作为锦囊应报错');
        const none = clone(d); none.units = []; none.buildings = ['campfire','wall','arrow_tower'];
        assert(DL.validateLoadout(none).errors.includes('你没有选择单位'), '0单位应报指定提示: ' + q(DL.validateLoadout(none).errors));
        assert(DL.validateLoadout(null).valid === false, 'null 应非法');
        assert(DL.validateLoadout({ units: 'spearman', tactics: [], buildings: [] }).valid === false, '非数组应非法');
        assert(DL.validateLoadout({ units: d.units, cards: d.tactics, buildings: d.buildings }).valid === false, '旧v1形状不得作为新局合法配置');
        return '重复/未知/公共入锦囊/0单位/null/非数组/旧v1 → invalid';
    });
    await check('V4 合法组合：6单位+0建筑、4单位+2建筑、3单位+3建筑均可；锦囊只能战术池4张', () => {
        const t = DL.TACTIC_CARD_IDS.slice(0, 4);
        const a = DL.validateLoadout({ version: 2, units: DL.UNIT_IDS.slice(0, 6), buildings: [], tactics: t });
        assert(a.valid === true && a.total === 10, '6单位应合法: ' + q(a.errors));
        const b = DL.validateLoadout({ version: 2, units: DL.UNIT_IDS.slice(0, 4), buildings: ['campfire', 'wall'], tactics: t });
        assert(b.valid === true, '4单位+2建筑应合法: ' + q(b.errors));
        const c = DL.validateLoadout({ version: 2, units: DL.UNIT_IDS.slice(0, 3), buildings: DL.BUILDING_IDS.slice(), tactics: t });
        assert(c.valid === true, '3单位+3建筑应合法: ' + q(c.errors));
        return '6+0 / 4+2 / 3+3 合法，均恰4锦囊';
    });
    await check('V5 normalizeLoadout：去重/过滤未知/公共不混入/上限6+4；fill=true补满合法v2', () => {
        const n = DL.normalizeLoadout({ version: 2, units: ['spearman','spearman','bogus','archer'], buildings: ['campfire'], tactics: ['quick_action','quick_action','sunshine','nope'] });
        assert(q(n.units) === q(['spearman','archer']) && q(n.buildings) === q(['campfire']), '去重/过滤结果不对: ' + q(n));
        assert(q(n.tactics) === q(['quick_action']), '锦囊去重/过滤公共应正确: ' + q(n));
        const many = DL.normalizeLoadout({ version: 2, units: ALL_UNITS, buildings: ['campfire','wall','arrow_tower'], tactics: DL.TACTIC_CARD_IDS });
        assert(many.units.length + many.buildings.length === 6 && many.tactics.length === 4, '应截断到 6+4，实际 ' + TOTAL(many));
        const filled = DL.normalizeLoadout({ version: 2, units: ['spearman'], buildings: [], tactics: [] }, { fill: true });
        assert(DL.validateLoadout(filled).valid && TOTAL(filled) === 10, 'fill 后应恰好 6+4 且合法: ' + q(filled));
        return '去重/过滤/截断/补足 v2 OK';
    });
    await check('V6 getLoadout：缺失legacy全量；v2受限并暴露tactics；旧v1只读兼容', () => {
        const legacy = DL.getLoadout({}, 1);
        assert(legacy.legacy === true && legacy.version === 0 && legacy.units.length === 14 && legacy.cards.length === 22 && legacy.buildings.length === 3, 'legacy 应全量: ' + q(legacy));
        const chosen = DL.generateDefaultLoadout();
        const game = { deploymentConfig: { loadouts: { 1: chosen } } };
        const l1 = DL.getLoadout(game, 1);
        assert(l1.legacy === false && l1.version === 2 && l1.valid === true && sameSet(l1.units, chosen.units) && sameSet(l1.tactics, chosen.tactics), '配置后应v2受限: ' + q(l1));
        assert(DL.getLoadout(game, 2).legacy === true, '只配了 P1 时 P2 应回退 legacy');
        assert(sameSet(DL.getSelectedUnitIds(game, 1), chosen.units) && sameSet(DL.getSelectedCardIds(game, 1), chosen.tactics) && sameSet(DL.getSelectedBuildingIds(game, 1), chosen.buildings), 'selected helpers 不对');
        assert(DL.isUnitAllowed(game, 1, 'spearman') === true && DL.isUnitAllowed(game, 1, 'healer') === false, 'isUnitAllowed 不对');
        assert(DL.isCardAllowed(game, 1, 'quick_action') === true && DL.isCardAllowed(game, 1, 'charge_forward') === false, 'isCardAllowed(锦囊) 不对');
        assert(DL.isCardAllowed(game, 1, 'sunshine') === true, '公共牌应对所有人可用');
        assert(DL.isBuildingAllowed(game, 1, 'campfire') === true && DL.isBuildingAllowed(game, 1, 'arrow_tower') === false && DL.isBuildingAllowed(game, 1, 'banner') === true, 'isBuildingAllowed 不对');
        const old = { units: DL.UNIT_IDS.slice(0,8), cards: ['quick_action','battle_medic'], buildings: ['campfire','wall'] };
        const lv1 = DL.getLoadout({ deploymentConfig: { loadouts: { 1: old } } }, 1);
        assert(lv1.version === 1 && lv1.readOnly === true && lv1.legacy === false && lv1.cards.length === 2, '旧v1应只读兼容: ' + q(lv1));
        return 'legacy全量 → v2 6+4；旧v1 readOnly';
    });
    await check('V7 loadouts 数组/空对象/显式空v2仍可读，别偷偷回退legacy', () => {
        const chosen = DL.generateDefaultLoadout();
        assert(DL.getLoadout({ deploymentConfig: { loadouts: [chosen, null] } }, 1).version === 2, '数组形式应可读 P1');
        assert(DL.getLoadout({ deploymentConfig: { loadouts: [chosen, null] } }, 2).legacy === true, '数组 P2 缺失应 legacy');
        const empty = DL.getLoadout({ deploymentConfig: { loadouts: { 1: { version: 2, units: [], buildings: [], tactics: [] } } } }, 1);
        assert(empty.legacy === false && empty.version === 2 && empty.units.length === 0 && empty.valid === false, '显式空 v2 不应回退 legacy');
        return '数组/空v2兼容（空v2 invalid但非legacy）';
    });
    await check('V8 新卡实装：7张 implemented:true 已入目录/卡池，库存/AP按拍板记录', () => {
        assert(DL.PLANNED_V31_CARDS.length === 7, '应有7张规划新卡');
        const by = Object.fromEntries(DL.PLANNED_V31_CARDS.map(c => [c.id, c]));
        assert(by.day_night_reversal.cost === 4 && by.day_night_reversal.stock === 2 && by.day_night_reversal.pool === 'public', '日月倒悬元数据不对');
        assert(by.reinforcements.cost === 8 && by.reinforcements.stock === 3, '整军待援元数据不对');
        assert(by.war_spoils.cost === 8 && by.war_spoils.stock === 2 && by.war_spoils.pool === 'tactic', '以战养战元数据应为8AP/库存2/锦囊');
        for (const c of DL.PLANNED_V31_CARDS) {
            assert(c.implemented === true, c.id + ' 实装后应 implemented:true');
            assert(!!DL.getEntry('card', c.id), c.id + ' 实装后应进入可选目录');
        }
        return '7张新卡元数据齐全，均已实装并进入目录';
    });
    await check('V9 孤立骑士学徒警告：无骑士且无超凡觉醒才提示指定文案；骑士/超凡觉醒/光武附体边界', () => {
        const d = DL.generateDefaultLoadout();
        assert(DL.getLoadoutWarnings(d).length === 0, '默认推荐含骑士+学徒应无警告');
        const orphan = clone(d); orphan.units = orphan.units.map(id => id === 'knight' ? 'crossbowman' : id); orphan.tactics = orphan.tactics.map(id => id === 'transcendent_awakening' ? 'voodoo_doll' : id);
        assert(DL.validateLoadout(orphan).valid, '夹具应是合法6+4: ' + q(DL.validateLoadout(orphan).errors));
        const w = DL.getLoadoutWarnings(orphan);
        assert(w.length === 1 && w[0].code === 'orphan_knight_apprentice' && w[0].confirm === true && w[0].message === '骑士学徒搭配骑士/超凡觉醒才有用，你确定要这样选卡吗？', '孤立学徒警告不对: ' + q(w));
        const noApp = clone(orphan); noApp.units = noApp.units.map(id => id === 'knight_apprentice' ? 'archer' : id);
        assert(DL.getLoadoutWarnings(noApp).length === 0, '没选学徒不应警告');
        const byKnight = clone(d); byKnight.tactics = byKnight.tactics.map(id => id === 'transcendent_awakening' ? 'voodoo_doll' : id);
        assert(DL.getLoadoutWarnings(byKnight).length === 0, '有骑士不应警告');
        const orphanWithAwake = clone(orphan); orphanWithAwake.tactics = orphanWithAwake.tactics.map(id => id === 'voodoo_doll' ? 'transcendent_awakening' : id);
        assert(DL.getLoadoutWarnings(orphanWithAwake).length === 0, '选了超凡觉醒不应警告');
        const publicOnly = clone(orphan); publicOnly.tactics = publicOnly.tactics.map(id => id === 'voodoo_doll' ? 'light_possession' : id);
        assert(!DL.validateLoadout(publicOnly).valid, '公共光武附体不能占锦囊');
        return '仅无骑士且无超凡觉醒的学徒触发，精确文案/confirm:true；公开光武附体不算';
    });
}

/* ───────────────────────── 3. 随机 / AI ───────────────────────── */
async function testRandomAndAI() {
    console.log('\n── 3. 随机搭配 / AI 秘密选卡（v2 6+4） ──');
    await check('R1 generateRandomLoadout × 300：全部合法6+4、单位4~6、建筑0~2、不孤立学徒', () => {
        let minU=99,maxU=0,minB=99,maxB=0;
        for (let i=0;i<300;i++) {
            const l=DL.generateRandomLoadout(); const v=DL.validateLoadout(l);
            assert(v.valid && l.version===2 && TOTAL(l)===10, '随机配置非法: '+q({l,e:v.errors}));
            assert(l.tactics.length===4 && l.buildings.length<=2 && l.units.length>=4, '配比不对: '+q(l));
            if (l.units.includes('knight_apprentice')) assert(l.units.includes('knight') || l.tactics.includes('transcendent_awakening'), '出现孤立学徒: '+q(l));
            minU=Math.min(minU,l.units.length); maxU=Math.max(maxU,l.units.length); minB=Math.min(minB,l.buildings.length); maxB=Math.max(maxB,l.buildings.length);
        }
        assert(maxU-minU>=1 && maxB-minB>=1, '随机搭配应有变化');
        return `单位 ${minU}~${maxU} / 建筑 ${minB}~${maxB} / 锦囊恒4`;
    });
    await check('R2 chooseAILoadout × 300：合法6+4、4~6单位+0~2建筑、核心≥4、不孤立学徒', () => {
        const cores=['spearman','shield_bearer','sword_warrior','archer','crossbowman','axe_warrior','strongman'];
        for(let i=0;i<300;i++){
            const l=DL.chooseAILoadout(2); const v=DL.validateLoadout(l);
            assert(v.valid && l.version===2 && TOTAL(l)===10, 'AI 选卡非法: '+q({l,e:v.errors}));
            assert(l.units.length>=4 && l.units.length<=6 && l.buildings.length<=2 && l.tactics.length===4, 'AI 配比不对: '+q(l));
            assert(l.units.filter(id=>cores.includes(id)).length>=4, 'AI 核心阵型兵不足4: '+q(l.units));
            if(l.units.includes('knight_apprentice')) assert(l.units.includes('knight')||l.tactics.includes('transcendent_awakening'),'AI孤立学徒: '+q(l));
            assert(l.units.length<DL.units.length, 'AI 不应全选');
        }
        return '300次合法；单位4~6/建筑0~2/锦囊4/核心≥4';
    });
    await check('R3 确定性 rng 可复现；P1/P2 都可用', () => {
        const rng=()=>0.42; const a=DL.chooseAILoadout(1,rng), b=DL.chooseAILoadout(2,rng), c=DL.chooseAILoadout(1,rng);
        assert(q(a)===q(c), '同一 rng 结果应可复现');
        assert(DL.validateLoadout(a).valid && DL.validateLoadout(b).valid, 'P1/P2 均合法');
        return q({u:a.units.length,t:a.tactics.length,b:a.buildings.length});
    });
}

/* ───────────────────────── 4. sessionStorage ───────────────────────── */
async function testStorage() {
    console.log('\n── 4. sessionStorage 暂存（wp_deployment_loadouts） ──');
    await check('S1 写/读/清理：{1,2} 往返一致，非法项丢弃', () => {
        sessionStorageStub.clear();
        const l1 = DL.generateDefaultLoadout();
        const l2 = DL.generateRandomLoadout();
        assert(DL.writeStoredLoadouts({ 1: l1, 2: l2 }) === true, '写入应成功');
        const raw = sessionStorageStub.getItem('wp_deployment_loadouts');
        assert(!!raw, '应写入 wp_deployment_loadouts');
        const back = DL.readStoredLoadouts();
        assert(q(back[1]) === q(l1) && q(back[2]) === q(l2), '往返不一致: ' + q(back));
        const bad = clone(l1); bad.units = bad.units.slice(0, 4);
        DL.writeStoredLoadouts({ 1: bad, 2: l2 });
        const back2 = DL.readStoredLoadouts();
        assert(!back2[1] && q(back2[2]) === q(l2), '非法项应被丢弃');
        assert(DL.clearStoredLoadouts() === true && DL.readStoredLoadouts() && Object.keys(DL.readStoredLoadouts()).length === 0, '清理后应为空');
        return 'write/read/clear OK';
    });
}

/* ───────────────────────── 5. CardManager ───────────────────────── */
function makeCardGame(loadouts) {
    const game = {
        deploymentConfig: loadouts ? { loadouts } : {},
        playerManager: { currentPlayerId: 1, players: { 1: { gold: 100 }, 2: { gold: 100 } } },
        updateGameInfo() {}, isOnlineMode: false, gameMode: 'deployment', hasDrawnCard: false
    };
    return game;
}
const PUBLIC_SET = new Set(DL.PUBLIC_CARD_IDS);
const P1_TACTICS = ['quick_action', 'battle_medic', 'battle_armor', 'fire_attack'];
const P2_TACTICS = ['quick_action', 'battle_medic', 'armor_piercing_edge', 'voodoo_doll'];
const CARD_HAND_P1 = loadoutWith({ tactics: P1_TACTICS });
const CARD_HAND_P2 = loadoutWith({ tactics: P2_TACTICS });
const CARD_HAND_BOTH = { 1: CARD_HAND_P1, 2: CARD_HAND_P2 };
const countOfId = (arr, id) => (arr || []).filter(x => x === id).length;

async function testCardManager() {
    console.log('\n── 5. CardManager：公共共享库存 + 个人独立锦囊池 ──');
    await check('C1 旧逻辑不回归（无 loadout）：共享池=基础库存总计−6、双方各3张初始手牌', () => {
        const game = makeCardGame(null); const cm = new CardManager(game);
        const totalBase = Object.values(cm.baseCardPoolConfig).reduce((a,b)=>a+b,0);
        assert(cm.cardPool.length === totalBase - 6, `legacy 共享池应 ${totalBase-6}，实际 ${cm.cardPool.length}`);
        assert(cm.playerCards[1].length===3 && cm.playerCards[2].length===3, 'legacy 初始手牌应各3张');
        assert(cm.getCardPoolForPlayer(1) === cm.cardPool, 'legacy 应返回共享池引用');
        return `共享池 ${cm.cardPool.length}，手牌3/3`;
    });
    await check('C2 构造后应用v2：公共池双方共享、锦囊只含各自4张所选，初始手牌合法', () => {
        const game=makeCardGame(null); const cm=new CardManager(game);
        game.deploymentConfig.loadouts=CARD_HAND_BOTH;
        assert(cm.applyAllPlayerLoadouts()===true, 'applyAll 应返回 true');
        const pubInit = cm.createPublicCardPool().length;
        assert(pubInit===33, '公共池初始总库存应33（旧公共15+新公共18），实际 '+pubInit);
        const hands=[cm.playerCards[1],cm.playerCards[2]];
        for (const pid of [1,2]) {
            const ownT = pid===1 ? P1_TACTICS : P2_TACTICS;
            assert(cm.playerCards[pid].length===3, '初始手牌应3张: '+pid);
            assert(cm.playerCards[pid].every(id => PUBLIC_SET.has(id) || ownT.includes(id)), '抽到未选锦囊/非法牌: '+q(cm.playerCards[pid]));
        }
        const pubInHands=hands.flat().filter(id=>PUBLIC_SET.has(id)).length;
        assert(cm.cardPool.length===33-pubInHands, '共享公共池未正确扣除双方手牌: '+q({left:cm.cardPool.length,pubInHands}));
        for (const pid of [1,2]) {
            const ownT=pid===1?P1_TACTICS:P2_TACTICS;
            const tStock=ownT.reduce((n,id)=>n+cm.baseCardPoolConfig[id],0);
            const used=cm.playerCards[pid].filter(id=>!PUBLIC_SET.has(id)).length;
            assert(cm.playerCardPools[pid].length===tStock-used, '个人锦囊池剩余不对 P'+pid);
            assert(cm.playerCardPools[pid].every(id=>ownT.includes(id)), '个人池混入非所选锦囊 P'+pid);
            assert(cm.getCardPoolForPlayer(pid).length===cm.cardPool.length+cm.playerCardPools[pid].length, '合并可抽池长度不对');
        }
        return `公共15−${pubInHands}=${cm.cardPool.length}；P1锦囊${cm.playerCardPools[1].length}/11，P2锦囊${cm.playerCardPools[2].length}/8`;
    });
    await check('C3 applyPlayerLoadout/applyAll 幂等：不重抽不改手牌/池', () => {
        const cm=new CardManager(makeCardGame(null)); cm.game.deploymentConfig.loadouts=CARD_HAND_BOTH; cm.applyAllPlayerLoadouts();
        const h1=cm.playerCards[1].slice(), h2=cm.playerCards[2].slice(), pub=cm.cardPool.slice(), t1=cm.playerCardPools[1].slice(), t2=cm.playerCardPools[2].slice();
        assert(cm.applyPlayerLoadout(1)===false && cm.applyPlayerLoadout(2)===false && cm.applyAllPlayerLoadouts()===false, '重复调用应均false');
        assert(q(cm.playerCards[1])===q(h1)&&q(cm.playerCards[2])===q(h2)&&q(cm.cardPool)===q(pub)&&q(cm.playerCardPools[1])===q(t1)&&q(cm.playerCardPools[2])===q(t2), '幂等调用改变状态');
        return '重复调用无变化';
    });
    await check('C4 drawCard 从合并池抽并从正确库存扣除；抽完不补充', () => {
        const cm=new CardManager(makeCardGame(null)); cm.game.deploymentConfig.loadouts=CARD_HAND_BOTH; cm.applyAllPlayerLoadouts();
        cm.playerCards[1]=[]; cm.hasDrawnCard=false; cm._playerTouched[1]=true;
        const pubBefore=cm.cardPool.length, tacBefore=cm.playerCardPools[1].length;
        const drawEvents=[]; const offDraw=g('eventBus').on('card:draw', d => drawEvents.push(d));
        assert(cm.drawCard(1)===true, '应可抽1张');
        const got=cm.playerCards[1][0];
        assert(drawEvents.length===1 && drawEvents[0].cardId===got && drawEvents[0].playerId===1, 'drawCard成功应发出本地card:draw事件(供调试音频用): '+q(drawEvents));
        assert((PUBLIC_SET.has(got) && cm.cardPool.length===pubBefore-1 && cm.playerCardPools[1].length===tacBefore) || (!PUBLIC_SET.has(got) && cm.cardPool.length===pubBefore && cm.playerCardPools[1].length===tacBefore-1), '扣除的库存来源不对: '+q({got,pubBefore,tacBefore}));
        assert(cm.hasDrawnCard===true, 'hasDrawnCard应true');
        // 抽干合并池：把两处库存都清空后不能再抽，也不扣标记
        cm.cardPool=[]; cm.playerCardPools[1]=[]; cm.playerCards[1]=[]; cm.hasDrawnCard=false;
        assert(cm.drawCard(1)===false && cm.playerCards[1].length===0 && cm.hasDrawnCard===false, '空池应拒绝且不置已抽标记');
        assert(drawEvents.length===1, '抽牌失败不应再发card:draw事件'); offDraw();
        return `抽到 ${got} 并只扣公共或个人库存之一；card:draw事件1次；双空拒绝`;
    });
    await check('C5 公共库存真共享：P1抽走公共牌P2可见数同步减少；锦囊库存互不消耗', () => {
        const cm=new CardManager(makeCardGame(null)); cm.game.deploymentConfig.loadouts=CARD_HAND_BOTH; cm.applyAllPlayerLoadouts();
        cm._v2Applied[1]=true; cm._v2Applied[2]=true;
        cm.cardPool=['sunshine']; cm.playerCardPools[1]=[]; cm.playerCardPools[2]=['battle_armor'];
        cm.playerCards[1]=[]; cm.playerCards[2]=[]; cm.hasDrawnCard=false;
        assert(cm.getCardPoolForPlayer(2).filter(id=>id==='sunshine').length===1, 'P2 抽前应能看到1张公共阳光');
        assert(cm.drawCard(1)===true && cm.playerCards[1][0]==='sunshine' && cm.cardPool.length===0, 'P1 应抽走公共阳光');
        assert(cm.getCardPoolForPlayer(2).filter(id=>id==='sunshine').length===0, 'P2 可见公共库存未同步减少');
        cm.hasDrawnCard=false; cm.playerCards[2]=[];
        assert(cm.drawCard(2)===true && cm.playerCards[2][0]==='battle_armor', 'P2 应仍能抽自己的锦囊');
        assert(cm.playerCardPools[2].length===0, 'P2 锦囊扣完');
        return 'P1抽公共→P2公共0；P2锦囊battle_armor仍独立抽到';
    });
    await check('C6 快照读取：手牌/公共剩余/个人锦囊剩余全部按持久化恢复，不重抽', () => {
        const game=makeCardGame(null); const cm=new CardManager(game); game.deploymentConfig.loadouts=CARD_HAND_BOTH;
        cm.setCardsData({1:['battle_medic','sunshine'],2:['quick_action']}, ['global_view','sunshine'], {tacticPools:{1:['quick_action','battle_armor'],2:['battle_medic']}});
        assert(q(cm.playerCards[1])===q(['battle_medic','sunshine']) && q(cm.playerCards[2])===q(['quick_action']), '恢复手牌被改: '+q(cm.playerCards));
        assert(q(cm.cardPool)===q(['global_view','sunshine']), '公共剩余未按卡池恢复: '+q(cm.cardPool));
        assert(q(cm.playerCardPools[1])===q(['quick_action','battle_armor']) && q(cm.playerCardPools[2])===q(['battle_medic']), '个人锦囊剩余未按卡池恢复: '+q(cm.playerCardPools));
        assert(cm.applyPlayerLoadout(1)===false, '快照恢复后 applyPlayerLoadout 应幂等');
        assert(q(cm.playerCards[1])===q(['battle_medic','sunshine']), '恢复手牌被重抽');
        return '手牌/公共池/锦囊池原样恢复；幂等';
    });
    await check('C7 延迟 resync：setCardsData先到、deploymentConfig后恢复，仍采用持久化池', async () => {
        const game=makeCardGame(null); const cm=new CardManager(game);
        cm.setCardsData({1:['battle_medic','sunshine'],2:['quick_action','battle_armor']}, ['global_view','sunshine'], {tacticPools:{1:['quick_action','battle_armor'],2:['battle_medic']}});
        game.deploymentConfig.loadouts=CARD_HAND_BOTH; await sleep(40);
        assert(q(cm.playerCards[1])===q(['battle_medic','sunshine']) && q(cm.playerCards[2])===q(['quick_action','battle_armor']), '延迟resync改了手牌');
        assert(q(cm.cardPool)===q(['global_view','sunshine']), '延迟resync改了公共池');
        assert(q(cm.playerCardPools[1])===q(['quick_action','battle_armor']) && q(cm.playerCardPools[2])===q(['battle_medic']), '延迟resync个人池不对: '+q(cm.playerCardPools));
        assert(cm.applyPlayerLoadout(1)===false, 'resync后应幂等');
        return '延迟恢复：手牌/公共池/锦囊池仍正确';
    });
    await check('C8 已动过手牌后换锦囊：保留手牌，口袋只含新锦囊并扣同名，旧未选锦囊不返回', () => {
        const cm=new CardManager(makeCardGame(null)); cm.game.deploymentConfig.loadouts={1:clone(CARD_HAND_BOTH[1]),2:clone(CARD_HAND_BOTH[2])}; cm.applyAllPlayerLoadouts();
        cm.playerCards[1]=['battle_medic','quick_action']; cm._playerTouched[1]=true;
        const p2hand=cm.playerCards[2].slice();
        const next=loadoutWith({tactics:['battle_medic','battle_armor','fire_attack','voodoo_doll']});
        cm.game.deploymentConfig.loadouts[1]=next;
        assert(cm.applyPlayerLoadout(1)===true, '换锦囊应重建池');
        assert(q(cm.playerCards[1])===q(['battle_medic','quick_action']) && q(cm.playerCards[2])===q(p2hand), '已动过的手牌不应被重抽，P2手牌也不应改变');
        const t=cm.playerCardPools[1];
        assert(t.every(c=>next.tactics.includes(c)), '玩家池含新选锦囊之外的牌: '+q(t));
        assert(t.length===10 && countOfId(t,'battle_medic')===1 && countOfId(t,'battle_armor')===4 && countOfId(t,'fire_attack')===3 && countOfId(t,'voodoo_doll')===2, '新锦囊池数量不对: '+q(t));
        assert(!cm.cardPool.includes('quick_action') && !cm.getCardPoolForPlayer(1).includes('quick_action'), '旧未选锦囊quick_action不应返回可抽池');
        return '手牌保留；新池=medic×1+armor×4+fire×3+voodoo×2（无quick_action）';
    });
    await check('C9 SaveCodec：v2 cardStates.tacticPools 紧凑存档往返保留（公共池/个人锦囊池分别保存）', () => {
        const SaveCodec = g('SaveCodec');
        const src = { type:'game_save', version:'1.0', gameMode:'deployment', gridSizeX:10, gridSizeY:10, pieces:[], grid:[], bases:{}, trainingCamps:{}, campfires:{}, playerStats:{1:{},2:{}}, cards:{1:['sunshine'],2:['quick_action']}, cardPool:['global_view','sunshine'], cardStates:{hasDrawnCard:true, temporaryCards:{1:[],2:[]}, tacticPools:{1:['quick_action','battle_armor'],2:['battle_medic']}}, deploymentConfig:{ loadouts: CARD_HAND_BOTH } };
        const compact = JSON.parse(JSON.stringify(SaveCodec.toCompact(src)));
        assert(compact.cs && compact.cs.tp && q(compact.cs.tp[1]) === q(['quick_action','battle_armor']) && q(compact.cs.tp[2]) === q(['battle_medic']), '紧凑存档未保留tacticPools: ' + q(compact.cs));
        const back = SaveCodec.fromCompact(compact);
        assert(back.cardPool && q(back.cardPool) === q(['global_view','sunshine']), '紧凑恢复公共池不对: ' + q(back.cardPool));
        assert(back.cardStates && q(back.cardStates.tacticPools[1]) === q(['quick_action','battle_armor']) && q(back.cardStates.tacticPools[2]) === q(['battle_medic']), '紧凑恢复个人锦囊池不对: ' + q(back.cardStates));
        assert(back.deploymentConfig && back.deploymentConfig.loadouts[1].version === 2 && q(back.deploymentConfig.loadouts[1].tactics) === q(P1_TACTICS), '紧凑存档v2 loadout丢失: ' + q(back.deploymentConfig) + ' / want ' + q(P1_TACTICS));
        return 'SaveCodec往返：cardPool(公共) + tacticPools(1/2) + v2 loadout 全保留';
    });
}

/* ───────────────────────── 6. BuildingManager ───────────────────────── */
const BUILD_LOADOUT = loadoutWith({
    units: ['spearman', 'shield_bearer', 'crossbowman', 'archer'],
    buildings: ['campfire', 'wall'],
    tactics: ['battle_medic', 'quick_action', 'battle_armor', 'fire_attack']
});
function makeBuildingGame(loadouts) {
    const game = {
        gameMode: 'deployment', isPreparationPhase: true, preparationPhasePlayer: 1, onlinePlayerId: null,
        gridSizeX: 50, gridSizeY: 30, grid: [],
        deploymentConfig: loadouts ? { loadouts } : {},
        playerManager: {
            currentPlayerId: 1, currentPlayer: 1,
            players: { 1: { gold: 100 }, 2: { gold: 100 } },
            getGold(pid) { return this.players[pid].gold; },
            consumeGold(pid, n) { if (this.players[pid].gold < n) return false; this.players[pid].gold -= n; return true; },
            addGold(pid, n) { this.players[pid].gold += n; },
            updatePlayerUI() {}
        },
        placePiece(row, col, player, type) { game.placed.push({ row, col, player, type }); return { id: 'p_' + type, type, player, row, col, isDead: false }; },
        placed: [],
        displayManager: { messages: [], showMessage(m) { this.messages.push(m); } },
        updateGameInfo() {}, _isCavalryMountainBlockedAt: () => false,
        fortificationManager: null, structureManager: {}
    };
    return game;
}
function makeFortManager() {
    const calls = [];
    return {
        calls,
        placeDeploymentBuilding(id, row, col, playerId, direction) {
            calls.push({ id, row, col, playerId, direction });
            if (id === 'banner') return { ok: true, structure: { id: 'banner_' + playerId, type: 'banner' }, cost: 0 };
            return { ok: true, structure: { id: id + '_x', type: id }, cost: { campfire: 6, wall: 8, arrow_tower: 12 }[id] || 0 };
        },
        removeDeploymentBuilding() { return true; },
        getStructuresByPlayer() { return []; }
    };
}

async function testBuildingManager() {
    console.log('\n── 6. BuildingManager：单位/建筑按 loadout 过滤、面板与放置 ──');
    await check('B1 getDeploymentUnitsForPlayer / getDeploymentBuildingsForPlayer 按 loadout 过滤', () => {
        const game = makeBuildingGame({ 1: BUILD_LOADOUT });
        const bm = new BuildingManager(game);
        const units = bm.getDeploymentUnitsForPlayer(1).map(u => u.id);
        assert(sameSet(units, BUILD_LOADOUT.units), '单位过滤不对: ' + q(units));
        assert(!units.includes('knight') && !units.includes('elephant_warrior'), '未选单位不应出现');
        const blds = bm.getDeploymentBuildingsForPlayer(1).map(b => b.id);
        assert(sameSet(blds, ['campfire', 'wall']), '建筑过滤不对: ' + q(blds));
        const legacy = makeBuildingGame(null);
        const bmLegacy = new BuildingManager(legacy);
        assert(bmLegacy.getDeploymentUnitsForPlayer(1).length === 14, 'legacy 应显示全部 14 单位');
        assert(bmLegacy.getDeploymentBuildingsForPlayer(1).length === 3, 'legacy 应显示全部 3 建筑');
        return 'P1 8 单位 / 2 建筑；legacy 14 / 3';
    });
    await check('B2 placeDeploymentUnit：未选单位拒绝且不扣金币；选中单位可放；legacy 全量', () => {
        const game = makeBuildingGame({ 1: BUILD_LOADOUT });
        const bm = new BuildingManager(game);
        const before = game.playerManager.getGold(1);
        const denied = bm.placeDeploymentUnit(5, 5, 'knight', 1);
        assert(denied === null, '未选中的 knight 应被拒绝');
        assert(game.playerManager.getGold(1) === before && game.placed.length === 0, '拒绝时不应扣金币/落子');
        const ok = bm.placeDeploymentUnit(5, 5, 'spearman', 1);
        assert(!!ok && game.placed.length === 1 && game.placed[0].type === 'spearman', '选中单位应可放置');
        assert(game.playerManager.getGold(1) === before - 7, '应扣 7 金币，实际 ' + (before - game.playerManager.getGold(1)));
        assert(bm.placeDeploymentUnit(6, 6, 'civilian', 1) === null, '非部署目录单位应拒绝');
        const legacyGame = makeBuildingGame(null);
        const bmLegacy = new BuildingManager(legacyGame);
        assert(!!bmLegacy.placeDeploymentUnit(5, 5, 'knight', 1), 'legacy 应允许 knight');
        return 'knight 拒绝/金币不变；spearman 放置扣 7；legacy knight 可放';
    });
    await check('B3 generateDeploymentPanel：只渲染所选单位/建筑 + 免费军旗 + 朝向控件', () => {
        const doc = g('document');
        const game = makeBuildingGame({ 1: BUILD_LOADOUT });
        const bm = new BuildingManager(game);
        bm.generateDeploymentPanel();
        const html = doc.getElementById('building-panel-content').innerHTML || '';
        assert(html.includes('id="deploy-unit-spearman"') && html.includes('id="deploy-unit-shield_bearer"'), '应包含选中的单位');
        assert(!html.includes('id="deploy-unit-knight"') && !html.includes('id="deploy-unit-healer"'), '不应包含未选单位');
        assert(html.includes('id="deploy-building-campfire"') && html.includes('id="deploy-building-wall"'), '应包含选中的建筑');
        assert(!html.includes('id="deploy-building-arrow_tower"'), '未选箭塔不应出现');
        assert(html.includes('id="deploy-building-banner"'), '军旗按钮应始终存在（不占卡槽）');
        assert(html.includes('id="deploy-rotate-direction"') && html.includes('id="deploy-direction-row"'), '应包含旋转朝向控件');
        assert(doc.getElementById('building-panel-content').classList.contains('deployment-panel-content'), '应带两列部署面板 class');
        // legacy 全量
        const legacyGame = makeBuildingGame(null);
        const bmLegacy = new BuildingManager(legacyGame);
        bmLegacy.generateDeploymentPanel();
        const html2 = doc.getElementById('building-panel-content').innerHTML || '';
        assert(html2.includes('id="deploy-unit-knight"') && html2.includes('id="deploy-unit-elephant_warrior"'), 'legacy 应渲染全部单位');
        assert(html2.includes('id="deploy-building-arrow_tower"') && html2.includes('id="deploy-building-banner"'), 'legacy 应渲染全部建筑 + 军旗');
        return 'P1: 8 单位 + 2 建筑 + banner；legacy: 14 + 3 + banner';
    });
    await check('B4 placeDeploymentBuilding：未选建筑拒绝；选中建筑/军旗走 fortificationManager 且不重复扣费', () => {
        const game = makeBuildingGame({ 1: BUILD_LOADOUT });
        const fm = makeFortManager();
        game.fortificationManager = fm;
        const bm = new BuildingManager(game);
        const denied = bm.placeDeploymentBuilding('arrow_tower', 3, 3, 1);
        assert(denied && denied.ok === false && denied.reason === 'not_in_loadout', '未选箭塔应拒绝: ' + q(denied));
        assert(fm.calls.length === 0, '被拒时不应调用 fortificationManager');
        const before = game.playerManager.getGold(1);
        const wall = bm.placeDeploymentBuilding('wall', 3, 3, 1);
        assert(wall && wall.ok === true && wall.cost === 8, '选中的城墙应放置成功: ' + q(wall));
        assert(fm.calls.length === 1 && fm.calls[0].id === 'wall' && fm.calls[0].direction === 'right', '应调用 fortificationManager.placeDeploymentBuilding(wall, dir=right): ' + q(fm.calls));
        assert(game.playerManager.getGold(1) === before, '金币由 fortificationManager 扣，本层不应重复扣费');
        assert(bm.placementHistory.some(h => h.type === 'fortification' && h.buildingId === 'wall' && h.cost === 8), '应记入撤销历史');
        const banner = bm.placeDeploymentBuilding('banner', 1, 2, 1);
        assert(banner && banner.ok === true && fm.calls[fm.calls.length - 1].id === 'banner', '军旗应不受 loadout 限制可放置');
        assert(fm.calls[fm.calls.length - 1].direction === 'horizontal', '军旗默认横向');
        assert(!bm.placementHistory.some(h => h.buildingId === 'banner'), '军旗不应进撤销栈（移除会触发判负）');
        return 'arrow_tower 拒绝；wall 调用 fm 成功、本层不扣钱；banner 免费可放';
    });
    await check('B5 朝向旋转：城墙 right→left→down→up 循环；军旗 horizontal↔vertical', () => {
        const game = makeBuildingGame({ 1: BUILD_LOADOUT });
        game.fortificationManager = makeFortManager();
        const bm = new BuildingManager(game);
        bm.buildingMode = true;
        bm.selectedBuilding = { id: 'wall', name: '城墙' };
        bm.deploymentBuildingDirection = 'right';
        const seq = [];
        for (let i = 0; i < 4; i++) { bm.rotateDeploymentBuildingDirection(); seq.push(bm.deploymentBuildingDirection); }
        assert(q(seq) === q(['left', 'down', 'up', 'right']), '城墙朝向循环不对: ' + q(seq));
        bm.selectedBuilding = { id: 'banner', name: '军旗' };
        bm.deploymentBuildingDirection = 'horizontal';
        bm.rotateDeploymentBuildingDirection();
        assert(bm.deploymentBuildingDirection === 'vertical', '军旗应变为纵向');
        bm.rotateDeploymentBuildingDirection();
        assert(bm.deploymentBuildingDirection === 'horizontal', '军旗应回到横向');
        assert(bm.getDeploymentDirectionLabel().includes('横向'), '朝向文案应含横向');
        return '城墙 4 向循环；军旗横↔竖';
    });
}

/* ───────────────────────── 7. AI 布阵 ───────────────────────── */
function makeAIGame(loadout) {
    const placed = [];
    const grid = Array.from({ length: 30 }, () => new Array(50).fill(null));
    const game = {
        gameMode: 'deployment', gameModeType: 'ai', isPreparationPhase: true, preparationPhasePlayer: 2,
        isOnlineMode: false, gridSizeX: 50, gridSizeY: 30, grid,
        deploymentConfig: loadout ? { loadouts: { 2: loadout } } : {},
        playerManager: { currentPlayerId: 1, players: { 1: { gold: 0 }, 2: { gold: 1024 } }, getGold: () => 1024, consumeGold: () => true, addGold() {} },
        gridManager: { getCellData: () => ({ terrainType: 'plains', height: 0 }) },
        unitRegistry: { getByType: t => placed.filter(p => p.type === t), getByPlayer: pid => placed.filter(p => p.player === pid), getAll: () => placed },
        displayManager: { showMessage() {} }, updateGameInfo() {}, skipped: 0,
        buildingManager: {
            deploymentUnits: DL.units.map(u => ({ id: u.id, name: u.name, basePrice: u.basePrice })),
            placeDeploymentUnit(row, col, type, playerId) {
                if (loadout && Array.isArray(loadout.units) && !loadout.units.includes(type)) return null;
                // 与真实 game.placePiece 一致：P1 左半场（col<25）、P2 右半场（col>=25）
                if (playerId === 2 && col < 25) return null;
                if (playerId === 1 && col >= 25) return null;
                const p = { type, player: playerId, row, col, isDead: false };
                placed.push(p); game.grid[row][col] = p;
                return p;
            }
        },
        gameInitManager: { skipPreparationPhase() { game.skipped++; game.isPreparationPhase = false; } },
        fortificationManager: null
    };
    return { game, placed };
}

async function testAIDeployment() {
    console.log('\n── 7. AIDeploymentManager：只部署 AI loadout 内单位 ──');
    await check('A1 AI 自动布阵（标准 AI 选卡）：完成布阵且所有单位 ⊆ loadout，自动跳过准备', async () => {
        const loadout = DL.chooseAILoadout(2, () => 0.42);
        const { game, placed } = makeAIGame(loadout);
        const ai = new AIDeploymentManager(game);
        ai.executeDeployment();
        await sleep(650);
        assert(placed.length > 0, 'AI 应至少部署 1 个单位');
        assert(placed.every(p => loadout.units.includes(p.type)), 'AI 部署了未选单位: ' + q([...new Set(placed.map(p => p.type))]));
        assert(placed.every(p => p.player === 2 && p.col >= 25), 'AI 应只在右半场部署 P2 单位');
        assert(game.skipped === 1 && game.isPreparationPhase === false, 'AI 布阵后应自动跳过准备阶段');
        return `${placed.length} 个单位：${q([...new Set(placed.map(p => p.type))])}`;
    });
    await check('A2 受限 loadout（3单位+3建筑，healer/cavalry/knight）：不硬编码偷放，走兜底单兵仍能完成布阵', async () => {
        const loadout = { version: 2, units: ['healer', 'cavalry', 'knight'], buildings: ['campfire', 'wall', 'arrow_tower'], tactics: DL.TACTIC_CARD_IDS.slice(0, 4) };
        assert(DL.validateLoadout(loadout).valid, '测试 loadout 应为 v2 6+4: ' + q(DL.validateLoadout(loadout).errors));
        const { game, placed } = makeAIGame(loadout);
        const ai = new AIDeploymentManager(game);
        ai.executeDeployment();
        await sleep(650);
        assert(placed.length > 0, '兜底单兵应至少放置一个可用单位');
        assert(placed.every(p => loadout.units.includes(p.type)), '只应部署 loadout 中单位: ' + q(placed.map(p => p.type)));
        assert(game.skipped === 1, '应自动跳过准备阶段');
        return `兜底放置 ${placed.length} 个（${q([...new Set(placed.map(p => p.type))])}）`;
    });
    await check('A3 无 loadout（legacy）：AI 仍按全量部署（旧测试/旧存档兼容）', async () => {
        const { game, placed } = makeAIGame(null);
        const ai = new AIDeploymentManager(game);
        ai.executeDeployment();
        await sleep(650);
        assert(placed.length > 0, 'legacy AI 应照常布阵');
        return `legacy AI 部署 ${placed.length} 个单位`;
    });
}

/* ───────────────────────── 8. 新局应用 / 在线 hook ───────────────────────── */
function makeNewGameInstance() {
    const game = new WarPieceGame();
    game.deploymentConfig = {};
    game.gameMode = 'deployment';
    game.loadedFromSave = false;
    game.isOnlineMode = false;
    game.pendingMapData = null;
    game.aiVersusAi = false;
    game.aiPlayerId = null;
    game.gameModeType = 'hotseat';
    game.onlinePlayerId = null;
    game.onlineBattle = null;
    game.isPreparationPhase = false;
    const bmStub = { calls: [], exitDeleteMode() { this.calls.push('exitDelete'); }, generateDeploymentPanel() { this.calls.push('gen'); }, initializeDeploymentMode() { this.calls.push('init'); }, updateDeploymentSelection() { this.calls.push('sel'); } };
    game.buildingManager = bmStub;
    game.updateGameInfo = function () { this._updated = (this._updated || 0) + 1; };
    return game;
}

async function testNewGameAndOnline() {
    console.log('\n── 8. 新局 loadout 应用 / 在线 setLoadout hook ──');
    await check('N1 _applyDeploymentLoadoutsForNewGame：热座读取 sessionStorage 双方；缺失一方 → legacy 兼容', () => {
        sessionStorageStub.clear();
        const l1 = DL.generateDefaultLoadout();
        const l2 = DL.generateRandomLoadout();
        DL.writeStoredLoadouts({ 1: l1, 2: l2 });
        let game = makeNewGameInstance();
        assert(game._applyDeploymentLoadoutsForNewGame() === true, '应写入 loadouts');
        assert(q(game.deploymentConfig.loadouts[1]) === q(l1) && q(game.deploymentConfig.loadouts[2]) === q(l2), '双方 loadout 不一致');
        assert(DL.getLoadout(game, 1).legacy === false && DL.getLoadout(game, 2).legacy === false, '应非 legacy');
        // 只有 P1，无 AI → 仅 P1 生效，P2 legacy
        DL.writeStoredLoadouts({ 1: l1 });
        game = makeNewGameInstance();
        assert(game._applyDeploymentLoadoutsForNewGame() === true, 'P1 单方也应生效');
        assert(game.deploymentConfig.loadouts[1] && !game.deploymentConfig.loadouts[2], 'P2 不应被写入');
        assert(DL.getLoadout(game, 2).legacy === true, 'P2 应 legacy 全量');
        // 不清 session → loadedFromSave 不覆盖
        const saved = { 1: l2 };
        game = makeNewGameInstance();
        game.loadedFromSave = true;
        game.deploymentConfig = { loadouts: saved };
        assert(game._applyDeploymentLoadoutsForNewGame() === false, '读档不应覆盖');
        assert(q(game.deploymentConfig.loadouts) === q(saved), '读档 loadout 被改');
        return '热座双方写入；单方兼容；读档不覆盖';
    });
    await check('N2 人机：AI 自动补齐合法6+4（非全量），不会让 AI 走 legacy 全量', () => {
        sessionStorageStub.clear();
        const l1 = DL.generateDefaultLoadout();
        DL.writeStoredLoadouts({ 1: l1 });
        const game = makeNewGameInstance();
        game.gameModeType = 'ai'; game.aiPlayerId = 2;
        assert(game._applyDeploymentLoadoutsForNewGame() === true, '应写入');
        assert(q(game.deploymentConfig.loadouts[1]) === q(l1), 'P1 应保持玩家所选');
        const ai = game.deploymentConfig.loadouts[2];
        assert(ai && DL.validateLoadout(ai).valid && TOTAL(ai) === 10, 'AI loadout 应合法6+4: ' + q(ai));
        assert(ai.units.length < 14, 'AI 不应全选单位');
        return `P1 5单位/1建筑/4锦囊；AI ${ai.units.length} 单位+${ai.buildings.length} 建筑+${ai.tactics.length} 锦囊`;
    });
    await check('N3 AI 对战：双方自动秘密选卡（无需 session），均合法6+4', () => {
        sessionStorageStub.clear();
        const game = makeNewGameInstance();
        game.aiVersusAi = true; game.gameModeType = 'ai_vs_ai'; game.aiPlayerId = 0;
        assert(game._applyDeploymentLoadoutsForNewGame() === true, '应自动生成双方');
        const l1 = game.deploymentConfig.loadouts[1], l2 = game.deploymentConfig.loadouts[2];
        assert(l1 && l2 && DL.validateLoadout(l1).valid && DL.validateLoadout(l2).valid, '双方 AI loadout 应合法');
        assert(l1.units.length < 14 && l2.units.length < 14, 'AI 不应全量');
        // 无任何来源 → 不写 loadouts（legacy）
        sessionStorageStub.clear();
        const plain = makeNewGameInstance();
        assert(plain._applyDeploymentLoadoutsForNewGame() === false && !plain.deploymentConfig.loadouts, '无来源应保持 legacy');
        return `AI 对战双方 ${TOTAL(l1)}/${TOTAL(l2)} 项`;
    });
    await check('N4 导入地图（pendingMapData）/ 在线：_applyDeploymentLoadoutsForNewGame 不接管（legacy）', () => {
        sessionStorageStub.clear();
        DL.writeStoredLoadouts({ 1: DL.generateDefaultLoadout(), 2: DL.generateRandomLoadout() });
        const mapGame = makeNewGameInstance();
        mapGame.pendingMapData = { units: [] };
        assert(mapGame._applyDeploymentLoadoutsForNewGame() === false && !mapGame.deploymentConfig.loadouts, '导入地图不应套用 session 选卡');
        const onlineGame = makeNewGameInstance();
        onlineGame.isOnlineMode = true;
        assert(onlineGame._applyDeploymentLoadoutsForNewGame() === false && !onlineGame.deploymentConfig.loadouts, '在线不应被本地 session 覆盖');
        return '导入地图/在线保持 legacy（在线由 setLoadout 写入）';
    });
    await check('N5 submitOnlineLoadout：写本地 loadout[myId] + 发 setLoadout intent；不写对手、不生成 AI', () => {
        const game = makeNewGameInstance();
        game.isOnlineMode = true;
        game.onlinePlayerId = 2;
        game.isPreparationPhase = true;
        const intents = [];
        game.onlineBattle = { connected: true, sendIntent(i) { intents.push(i); } };
        const l = DL.generateRandomLoadout();
        const ok = game.submitOnlineLoadout(l, 2);
        assert(ok === true, 'submitOnlineLoadout 应返回 true');
        assert(DL.validateLoadout(game.deploymentConfig.loadouts[2]).valid, '本地应写入合法 loadout[2]');
        assert(!game.deploymentConfig.loadouts[1], '不应写对手 loadout');
        assert(intents.length === 1 && intents[0].type === 'setLoadout' && q(intents[0].loadout) === q(DL.normalizeLoadout(l)), '应发送 setLoadout intent: ' + q(intents));
        assert(game.buildingManager.calls.includes('gen') && game.buildingManager.calls.includes('init'), '应刷新部署面板: ' + q(game.buildingManager.calls));
        return 'loadout[2] 写入 + setLoadout intent + 面板重建';
    });
    await check('N6 在线断线：暂存 _pendingOnlineLoadout，连接恢复后 resendOnlineLoadout 补发', () => {
        const game = makeNewGameInstance();
        game.isOnlineMode = true;
        game.onlinePlayerId = 1;
        const handlers = {};
        const intents = [];
        game.onlineBattle = { connected: false, sendIntent(i) { intents.push(i); }, on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); } };
        const l = DL.generateDefaultLoadout();
        game.submitOnlineLoadout(l, 1);
        assert(intents.length === 0 && game._pendingOnlineLoadout && DL.validateLoadout(game._pendingOnlineLoadout).valid, '断线时应暂存待发');
        game.onlineBattle.connected = true;
        (handlers.onConnectionChange || []).forEach(fn => fn(true));
        assert(intents.length === 1 && intents[0].type === 'setLoadout', '连接恢复应补发 setLoadout: ' + q(intents));
        return '暂存 + 重连补发成功';
    });
    await check('N7 maybeShowOnlineLoadoutSelection：快照已有本人 loadout → 不弹选卡；预置单位地图 → 不弹', async () => {
        sessionStorageStub.clear();
        const game = makeNewGameInstance();
        game.isOnlineMode = true; game.gameMode = 'deployment'; game.onlinePlayerId = 2;
        game.deploymentConfig = { loadouts: { 2: DL.generateDefaultLoadout() } };
        const r = await game.maybeShowOnlineLoadoutSelection();
        assert(r === false && game._onlineLoadoutFlowShown === true, '已有 loadout 应跳过');
        assert(g('window.LoadoutSelection').isOpen() === false, '不应打开选卡界面');
        const game2 = makeNewGameInstance();
        game2.isOnlineMode = true; game2.gameMode = 'deployment'; game2.onlinePlayerId = 1;
        game2.pendingMapData = { units: [{ type: 'spearman', player: 1, row: 1, col: 1 }] };
        const r2 = await game2.maybeShowOnlineLoadoutSelection();
        assert(r2 === false, '预置单位地图应跳过选卡');
        return '已有 loadout / 预置单位地图均跳过 overlay';
    });
    await check('N8 在线续玩恢复：isPreparationPhase=false / 已应用快照时 maybeShow 直接跳过；误弹的选卡在带 loadout 快照到达后关闭', async () => {
        const game = makeNewGameInstance();
        game.isOnlineMode = true; game.onlinePlayerId = 1; game.isPreparationPhase = false;
        game._authoritySnapshotApplied = true;
        game.deploymentConfig = { loadouts: { 1: DL.generateDefaultLoadout() } };
        const r = await game.maybeShowOnlineLoadoutSelection();
        assert(r === false && game._onlineLoadoutFlowShown === true, '已恢复战斗中的续玩局应跳过选卡');
        // 模拟“快照已带 loadout，但选卡误开”：_dismissStaleOnlineLoadoutAfterSnapshot 应关闭且不提交
        const w = g('window');
        const realLS = w.LoadoutSelection;
        let open = true, closed = false;
        w.LoadoutSelection = { isOpen: () => open, close: () => { open = false; closed = true; } };
        try {
            const game2 = makeNewGameInstance();
            game2.isOnlineMode = true; game2.onlinePlayerId = 2; game2.isPreparationPhase = false;
            game2._onlineLoadoutSent = false; game2._onlineLoadoutFlowShown = true;
            game2.deploymentConfig = { loadouts: { 2: DL.generateDefaultLoadout() } };
            game2._dismissStaleOnlineLoadoutAfterSnapshot();
            assert(open === false && closed === true, '误开的选卡应被关闭');
            assert(game2._onlineLoadoutSent === false, '关闭选卡不应提交 setLoadout');
        } finally { w.LoadoutSelection = realLS; }
        return '战斗续玩跳过选卡；快照带 loadout 关闭误弹 overlay';
    });
}

/* ───────────────────────── 9. 隐藏经营模式 ───────────────────────── */
async function testHideStandard() {
    console.log('\n── 9. 隐藏经营模式 / 选卡流程 headless 安全 ──');
    await check('H1 showModeSelection：standard 按钮隐藏但保留内部 onclick；deployment 按钮点击进入选卡（不直接开局）', async () => {
        const doc = g('document');
        const game = new WarPieceGame();
        game.gameModeType = 'hotseat';
        game.showModeSelection();
        const std = doc.getElementById('standard-mode-btn');
        const dep = doc.getElementById('deployment-mode-btn');
        assert(std.style.display === 'none', 'standard 按钮应 display:none');
        assert(std.getAttribute('aria-hidden') === 'true' && std.tabIndex === -1, 'standard 按钮应 aria-hidden / 不可聚焦');
        assert(typeof std.onclick === 'function', '应保留内部 onclick（旧存档/旧测试路径）');
        assert(typeof dep.onclick === 'function', 'deployment 按钮应绑定 onclick');
        // 点击 deployment：headless 下 LoadoutSelection.open 返回 unavailable（不弹），不应直接 startGame
        let started = false;
        game.startGame = () => { started = true; };
        await dep.onclick();
        await sleep(30);
        assert(!started, '选卡界面不可用(headless)时不应直接 startGame 进入 legacy');
        return 'standard display:none + onclick 保留；deployment → 选卡流程';
    });
    await check('H2 选卡界面模块接口完整；headless open 不抛异常（返回 unavailable）', async () => {
        const LS = g('window.LoadoutSelection');
        assert(LS && typeof LS.open === 'function' && typeof LS.close === 'function' && typeof LS.confirmCurrent === 'function', 'LoadoutSelection API 缺失');
        const res = await LS.open({ mode: 'hotseat' });
        assert(res && res.cancelled === true && (res.unavailable === true || res.headless === true), 'headless open 应返回 unavailable/cancelled: ' + q(res));
        assert(LS.isOpen() === false, 'headless 不应处于打开态');
        return 'open → {cancelled, unavailable, headless}';
    });
    await check('H3 隐藏经营模式的页面接线：index 脚本顺序 / 样式 / start 在线房间隐藏', () => {
        const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const startHtml = fs.readFileSync(path.join(ROOT, 'start.html'), 'utf8');
        const pos = s => indexHtml.indexOf(s);
        assert(pos('deployment_loadout.js') > 0 && pos('cards/cards.js') > pos('deployment_loadout.js'), 'deployment_loadout.js 应在 cards.js 之前');
        assert(pos('ui/loadout_selection.js') > pos('game.js'), 'loadout_selection.js 应在 game.js 之后');
        assert(pos('managers/fortification_manager.js') > pos('managers/structure_manager.js') && pos('managers/manager_config.js') > pos('managers/fortification_manager.js'), 'fortification_manager 应在 structure_manager 之后、manager_config 之前');
        assert(pos('styles/loadout.css') > 0 && pos('styles/fortifications.css') > 0, '两个新样式应接入 index');
        assert(/name="room-mode" value="standard"[^>]*tabindex="-1"/.test(startHtml), 'start.html standard radio 应隐藏但保留');
        assert(/value="standard"[\s\S]{0,160}?display:\s*none/.test(startHtml) || /display:\s*none[^>]*>[\s\S]{0,120}?value="standard"/.test(startHtml), 'start.html standard 模式应 display:none');
        assert(/return 'deployment';/.test(startHtml), 'chooseImportedMapMode 应固定返回 deployment');
        return '脚本顺序 / 样式 / start 隐藏 OK';
    });
}

/* ───────────────────────── 10. 10×10 地图 ───────────────────────── */
async function testSmallMap() {
    console.log('\n── 10. 10×10 最小地图 ──');
    await check('M1 TerrainGenerator.SIZE_LIMITS：最小 10×10，最大/默认不变', () => {
        const L = TerrainGenerator.SIZE_LIMITS;
        assert(L.minWidth === 10 && L.minHeight === 10, '最小应为 10×10: ' + q(L));
        assert(L.maxWidth === 72 && L.maxHeight === 48, '最大值不应变: ' + q(L));
        assert(L.defaultWidth === 50 && L.defaultHeight === 30, '默认值不应变: ' + q(L));
        assert(RandomMapOptions && RandomMapOptions.limits && RandomMapOptions.limits.minWidth === 10 && RandomMapOptions.limits.minHeight === 10, 'RandomMapOptions.limits 应跟随 TG');
        return 'min 10×10 / max 72×48 / default 50×30';
    });
    await check('M2 TerrainGenerator.generate(seed,10,10)：多 seed 不崩、10×10 网格、地形合法', () => {
        const seen = new Set();
        for (const seed of [1, 7, 42, 2026, 123456, 999999, 31415926]) {
            const out = TerrainGenerator.generate(seed, 10, 10);
            assert(Array.isArray(out.terrainMap) && out.terrainMap.length === 10, 'terrainMap 应为 10 行');
            assert(out.terrainMap.every(r => Array.isArray(r) && r.length === 10), '每行应 10 列');
            let plains = 0, water = 0, mountain = 0;
            for (const row of out.terrainMap) for (const c of row) {
                assert(c && ['water', 'plains', 'mountain'].includes(c.terrain), '非法地形: ' + q(c));
                assert(Number.isFinite(c.height), 'height 应为数字');
                if (c.terrain === 'plains') plains++;
                else if (c.terrain === 'water') water++;
                else mountain++;
            }
            assert(plains >= 10, '10×10 应保留足够陆地（平原）：' + plains);
            seen.add(JSON.stringify(out.terrainMap));
        }
        assert(seen.size >= 2, '不同 seed 应生成不同地形');
        return '7 个 seed 全部 10×10 合法、互相不同';
    });
    await check('M3 generate 确定性 & 尺寸下限：同 seed 一致；5×5 被夹到 10×10；默认仍 50×30', () => {
        const a = TerrainGenerator.generate(777, 10, 10);
        const b = TerrainGenerator.generate(777, 10, 10);
        assert(q(a.terrainMap) === q(b.terrainMap), '同 seed 两次生成应一致');
        const small = TerrainGenerator.generate(777, 5, 5);
        assert(small.terrainMap.length === 10 && small.terrainMap[0].length === 10, '5×5 应被夹到 10×10');
        const def = TerrainGenerator.generate(777);
        assert(def.terrainMap.length === 30 && def.terrainMap[0].length === 50, '默认应仍为 50×30');
        return '确定性 + 下限夹取 + 默认尺寸 OK';
    });
    await check('M4 10×10 带基地的连通性保障不崩（basePositions + canReach）', () => {
        for (const seed of [11, 22, 33, 44]) {
            const bases = [{ row: 5, col: 1, radius: 2 }, { row: 5, col: 8, radius: 2 }];
            const out = TerrainGenerator.generate(seed, 10, 10, { basePositions: bases });
            assert(out.terrainMap[5][1].terrain === 'plains' && out.terrainMap[5][8].terrain === 'plains', '基地中心应被保护为平原');
            // connectBases 保证高度差 ≤1 可步行可达
            assert(TerrainGenerator.canReach(out.terrainMap, 10, 10, bases[0], bases[1]) === true, `seed ${seed}: 10×10 双方基地应连通`);
        }
        return '4 个 seed 基地保护 + 连通性 OK';
    });
    await check('M5 地图编辑器最小限制为 10×10', () => {
        const src = fs.readFileSync(path.join(ROOT, 'map_editor', 'map_editor.js'), 'utf8');
        assert(/const\s+MIN_WIDTH\s*=\s*10\s*;/.test(src) && /const\s+MIN_HEIGHT\s*=\s*10\s*;/.test(src), 'map_editor MIN 应为 10');
        return 'map_editor MIN_WIDTH/MIN_HEIGHT = 10';
    });
}

/* ───────────────────────── 运行 ───────────────────────── */
(async () => {
    console.log('══════ 大更新：v2 6+4 选卡/卡池系统 / 隐藏经营 / 10×10 地图 ══════');
    try {
        await testCatalog();
        await testValidation();
        await testRandomAndAI();
        await testStorage();
        await testCardManager();
        await testBuildingManager();
        await testAIDeployment();
        await testNewGameAndOnline();
        await testHideStandard();
        await testSmallMap();
    } catch (e) {
        failed++;
        console.error('测试脚本异常:', e && e.stack || e);
    }
    console.log('\n' + '─'.repeat(64));
    console.log(`6+4 选卡/卡池系统测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
