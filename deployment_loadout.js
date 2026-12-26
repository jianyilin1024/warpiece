/**
 * deployment_loadout.js — 排兵布阵「12 卡槽选卡」数据与规则（2026-12-22 大更新）
 *
 * 纯数据 + 纯函数：不依赖 DOM、不依赖任何 Manager，可在浏览器、headless 沙箱
 * （server/engine/sandbox.js 的 vm）与 node 测试中直接加载。
 *
 * 对外（window.DeploymentLoadout / module.exports）：
 *   SLOT_COUNT=10（UB_SLOT_COUNT=6 单位/建筑 + TACTIC_SLOT_COUNT=4 锦囊）
 *   units/cards/buildings  可选目录（14 单位 / 14 牌 / 3 建筑；cards 带 pool:'public'|'tactic'）
 *   BANNER              军旗（免费、固定每方 1 面、不占卡槽；由 fortificationManager 放置）
 *   normalizeLoadout(raw, {fill})   v2 去重/过滤/上限 6+4；fill 补满；旧 v1 无 version 只读兼容
 *   validateLoadout(raw)            v2 严格校验：6 UB +4 锦囊、至少1单位、无重复/未知/错池
 *   getLoadout(game, playerId)      v2 {version:2,units,buildings,tactics,...}；旧 v1 readOnly；缺失 legacy
 *   getSelectedUnitIds / getSelectedCardIds / getSelectedBuildingIds
 *   isUnitAllowed / isCardAllowed / isBuildingAllowed
 *   generateDefaultLoadout()        推荐 v2（含骑士+学徒协同，不孤立学徒）
 *   generateRandomLoadout(rng)      随机合法 v2
 *   chooseAILoadout(playerId, rng)  AI 秘密 v2 选卡（4~6单位+0~2建筑，恰4锦囊）
 *   readStoredLoadouts / writeStoredLoadouts / clearStoredLoadouts   sessionStorage 存根
 *   getEntry(kind, id)、getCatalogEntry(id)、STORAGE_KEY、PUBLIC_CARD_IDS、TACTIC_CARD_IDS、PLANNED_V31_CARDS
 *
 * v2 形状固定为 `{ version:2, units:[unitId], buildings:[buildingId], tactics:[tacticCardId] }`：
 * units+buildings 合计6且至少1单位，tactics恰4且只能来自锦囊池（公共五张永远可抽，不占槽/不可选入）。
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof root !== 'undefined' && root) root.DeploymentLoadout = api;
    if (typeof window !== 'undefined' && window) window.DeploymentLoadout = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
    'use strict';

    /** v2 选卡：6 个单位/建筑槽 + 4 个锦囊槽 = 10 项；旧 v1 的 12 混合槽仅只读兼容。 */
    var LOADOUT_VERSION = 2;
    var UB_SLOT_COUNT = 6;
    var TACTIC_SLOT_COUNT = 4;
    var SLOT_COUNT = UB_SLOT_COUNT + TACTIC_SLOT_COUNT;
    var LEGACY_SLOT_COUNT = 12;
    var STORAGE_KEY = 'wp_deployment_loadouts';

    /* ───────────────────────── 单位目录（14，与 data/buildings.json / BuildingManager 对齐） ───────────────────────── */
    var units = [
        { id: 'axe_warrior', name: '战斧兵', icon: '🪓', basePrice: 10, role: '近战', desc: '斧刃厚重，劈砍附带额外伤害' },
        { id: 'armor_destroyer', name: '破甲锥手', icon: '🗡️', basePrice: 4, role: '近战', desc: '廉价的破甲好手，长蛇阵首尾可远击' },
        { id: 'sword_warrior', name: '剑士', icon: '⚔️', basePrice: 6, role: '近战', desc: '攻守均衡的战场主力' },
        { id: 'spearman', name: '长矛兵', icon: '🔱', basePrice: 7, role: '近战', desc: '长矛楔形阵的核心，性价比极高' },
        { id: 'strongman', name: '壮汉', icon: '🏋️', basePrice: 8, role: '近战', desc: '力大无穷，可建造篝火' },
        { id: 'shield_bearer', name: '盾兵', icon: '🛡️', basePrice: 12, role: '防御', desc: '举盾庇护相邻友军，阵线基石' },
        { id: 'archer', name: '弓箭手', icon: '🏹', basePrice: 6, role: '远程', desc: '远程射手，占据高处更精准' },
        { id: 'crossbowman', name: '弩手', icon: '🎯', basePrice: 6, role: '远程', desc: '高穿甲远程，可列长蛇齐射' },
        { id: 'cavalry', name: '轻骑兵', icon: '🐎', basePrice: 16, role: '机动', desc: '高机动突袭，无法踏入山地' },
        { id: 'knight', name: '骑士', icon: '🦄', basePrice: 36, role: '重装', desc: '重装冲阵，攻防一体的精锐' },
        { id: 'knight_apprentice', name: '骑士学徒', icon: '🐴', basePrice: 8, role: '机动', desc: '低费骑兵，可觉醒为魔法师' },
        { id: 'healer', name: '治疗师', icon: '💚', basePrice: 32, role: '辅助', desc: '治疗周围受伤的友军单位' },
        { id: 'ballista', name: '床弩', icon: '⚙️', basePrice: 32, role: '远程', desc: '蓄力后发射贯穿重弩' },
        { id: 'elephant_warrior', name: '象兵', icon: '🐘', basePrice: 100, role: '重装', desc: '巨型肉盾，每方最多 2 头' }
    ];

    /* ───────────────────────── 卡牌目录（15，id/名称/费用与 cards/card_classes.js 一致） ───────────────────────── */
    var cards = [
        { id: 'battle_armor', name: '护甲修复', icon: '🛡️', cost: 2, cardType: 'map', desc: '3×3 内友军护甲 +4，未满 8 再 +1' },
        { id: 'battle_medic', name: '战地医疗', icon: '💉', cost: 3, cardType: 'map', desc: '3×3 内友军回复 8 生命或 6 临时生命' },
        { id: 'quick_action', name: '快速行动', icon: '⚡', cost: 0, cardType: 'instant', desc: '行动点补满，每回合行动点 +1' },
        { id: 'rolling_connection', name: '滚动联通', icon: '🌀', cost: 3, cardType: 'map', desc: '左右边界环形相连，持续整局' },
        { id: 'charge_forward', name: '一鼓作气', icon: '🏇', cost: 5, cardType: 'instant', desc: '本回合我方单位无视行动点移动' },
        { id: 'japanese_apology', name: '日式道歉', icon: '🙇', cost: 8, cardType: 'map', desc: '选中一名敌方单位，立即击杀' },
        { id: 'light_possession', name: '光武附体', icon: '☄️', cost: 12, cardType: 'instant', desc: '7×7 内随机 25 格陨石，每发 16 伤害' },
        { id: 'global_view', name: '纵观全局', icon: '👁️', cost: 4, cardType: 'instant', desc: '本回合移除全部战争迷雾' },
        { id: 'eternal_night', name: '永夜诅咒', icon: '🌙', cost: 5, cardType: 'instant', desc: '当日剩余白天转为黑夜' },
        { id: 'sunshine', name: '阳光普照', icon: '☀️', cost: 5, cardType: 'instant', desc: '当日剩余黑夜转为白天' },
        { id: 'armor_piercing_edge', name: '破甲兵锋', icon: '🔨', cost: 5, cardType: 'map', desc: '3×3 内敌军护甲耐久 -9' },
        { id: 'voodoo_doll', name: '扎小人', icon: '🪆', cost: 6, cardType: 'map', desc: '3×3 内单位诅咒 2，可能转为负面状态' },
        { id: 'fire_attack', name: '火攻', icon: '🔥', cost: 6, cardType: 'map', desc: '3×3 内我方远程单位升级为火焰远程' },
        { id: 'transcendent_awakening', name: '超凡觉醒', icon: '✨', cost: 0, cardType: 'unit', desc: '消耗 42 金币，将骑士学徒变为魔法师' }
    ];

    /* v3.1.0 新卡规划元数据（implemented:false = 效果尚未实装，不进入可选目录/卡池；M4–M6 逐张启用）。 */
    var PLANNED_V31_CARDS = [
        { id: 'day_night_reversal', name: '日月倒悬', icon: '🌗', cost: 4, stock: 2, pool: 'public', cardType: 'instant', implemented: true, desc: '将今天剩下的日间回合与夜间回合对调' },
        { id: 'reinforcements', name: '整军待援', icon: '🚩', cost: 8, stock: 3, pool: 'public', cardType: 'instant', implemented: true, desc: '双方+150金币；双方3大轮内可在己方军旗3格内买兵' },
        { id: 'pray_for_rain', name: '求雨', icon: '🌧️', cost: 4, stock: 3, pool: 'public', cardType: 'instant', implemented: true, desc: '雨天3大轮：全单位视野-1、移动速度-1' },
        { id: 'strong_wind', name: '烈风', icon: '🌬️', cost: 4, stock: 3, pool: 'public', cardType: 'map', implemented: true, desc: '指定8向风3大轮：移动过的可吹单位回合末逆风移1格，箭矢落点随风偏移' },
        { id: 'scorching_sun', name: '烈日高悬', icon: '🌞', cost: 3, stock: 3, pool: 'public', cardType: 'instant', implemented: true, desc: '3大轮全单位视野+1，重甲（甲>3）护甲值降至3，轻甲不受影响' },
        { id: 'duel_of_generals', name: '斗将', icon: '⚔️', cost: 4, stock: 4, pool: 'public', cardType: 'map', implemented: true, desc: '双方价值最高的非床弩单位绑定决斗；5大轮未决胜则传至红线两侧' },
        { id: 'war_spoils', name: '以战养战', icon: '💰', cost: 8, stock: 2, pool: 'tactic', cardType: 'instant', implemented: true, desc: '3大轮内任何单位死亡且其3格内有己方单位，己方获得其基础价一半金币（向下取整）' }
    ];
    var V32_TACTIC_CARDS = [
        { id: 'astrology', name: '占星术', icon: '🔭', cost: 4, stock: 2, pool: 'tactic', cardType: 'instant', implemented: true, desc: '消耗4行动点，立即开启一次公共事件：双方决定不支付/支付一半/超额支付' }
    ];

    /* ───────────────────────── 建筑目录（3，军旗不占卡槽） ───────────────────────── */
    var buildings = [
        { id: 'campfire', name: '篝火', icon: '🔥', price: 6, width: 1, height: 1, health: 12, desc: '开局布设，点亮周围 7 格视野' },
        { id: 'wall', name: '城墙', icon: '🧱', price: 8, width: 4, height: 1, health: 32, desc: '4×1 墙体，可旋转方向，只留一面出入口' },
        { id: 'arrow_tower', name: '箭塔', icon: '🏹', price: 12, width: 2, height: 2, health: 40, desc: '2×2 箭塔：其上单位灵活射击，高度 +3' }
    ];

    /** 军旗：免费、每方固定 1 面、不占卡槽、不参与 loadout 校验（由 fortificationManager 放置）。 */
    var BANNER = Object.freeze({
        id: 'banner', name: '军旗', icon: '🚩', price: 0, width: 1, height: 3, health: 100,
        desc: '1×3 军旗，免费且必定携带；被击倒或我方单位全灭即失败'
    });

    // 卡池分类：公共五张（人人可抽、不占锦囊槽）+ 旧有锦囊九张。
    var PUBLIC_CARD_IDS = ['rolling_connection', 'global_view', 'eternal_night', 'sunshine', 'light_possession', 'day_night_reversal', 'reinforcements', 'pray_for_rain', 'strong_wind', 'scorching_sun', 'duel_of_generals'];
    var TACTIC_CARD_IDS = ['battle_armor', 'battle_medic', 'quick_action', 'charge_forward', 'japanese_apology', 'armor_piercing_edge', 'voodoo_doll', 'fire_attack', 'transcendent_awakening', 'war_spoils', 'astrology'];
    var TACTIC_IDS = TACTIC_CARD_IDS.slice();

    // M4–M6：7张新卡效果已实装，加入正式目录/可选池与库存。
    PLANNED_V31_CARDS.forEach(function (c) { if (c.implemented !== false) { c.implemented = true; cards.push(c); } });
    V32_TACTIC_CARDS.forEach(function (c) { cards.push(c); });

    // 给每条目录补上统一的 kind / cost / pool / implemented 字段，UI 与校验共用。
    units.forEach(function (u) { u.kind = 'unit'; u.cost = u.basePrice; u.implemented = true; });
    cards.forEach(function (c) { c.kind = 'card'; c.cost = c.cost; c.implemented = true; c.pool = PUBLIC_CARD_IDS.indexOf(c.id) !== -1 ? 'public' : 'tactic'; });
    buildings.forEach(function (b) { b.kind = 'building'; b.cost = b.price; b.implemented = true; });

    var KIND_KEYS = { unit: 'units', card: 'cards', building: 'buildings' };
    var KEY_KINDS = { units: 'unit', cards: 'card', buildings: 'building' };
    var CATALOG_BY_KIND = { unit: units, card: cards, building: buildings };
    var CATALOG_BY_KEY = { units: units, cards: cards, buildings: buildings };

    var UNIT_IDS = units.map(function (u) { return u.id; });
    var CARD_IDS = cards.map(function (c) { return c.id; });
    var BUILDING_IDS = buildings.map(function (b) { return b.id; });

    function _toArray(v) {
        if (Array.isArray(v)) return v;
        if (v && typeof v === 'object') {
            // 容错：允许 {id:'spearman'} 或 {unit:'spearman'} 这类对象数组
            return Object.keys(v).map(function (k) { return v[k]; });
        }
        return [];
    }

    function _idOf(item) {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') return item.id || item.unitId || item.cardId || item.buildingId || null;
        return null;
    }

    /** 目录查询：kind = 'unit'|'card'|'building'，也接受 'units'|'cards'|'buildings'。 */
    function getEntry(kind, id) {
        var key = KIND_KEYS[kind] || kind;
        var list = CATALOG_BY_KEY[key];
        if (!list) return null;
        for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return null;
    }

    /** 不知道类别时按 id 查目录条目（含 BANNER 时 banner 单独处理）。 */
    function getCatalogEntry(id) {
        if (id === BANNER.id) return BANNER;
        for (var k = 0; k < 3; k++) {
            var key = ['units', 'cards', 'buildings'][k];
            var hit = getEntry(key, id);
            if (hit) return hit;
        }
        return null;
    }

    function _emptyLoadout() { return { version: LOADOUT_VERSION, units: [], buildings: [], tactics: [] }; }
    function _emptyV1Loadout() { return { units: [], cards: [], buildings: [] }; }
    function isV2Loadout(raw) { return !!(raw && typeof raw === 'object' && !Array.isArray(raw) && (Number(raw.version) === LOADOUT_VERSION || Array.isArray(raw.tactics))); }

    /** 旧 v1 十二槽选卡的只读归一化（仅旧存档/旧会话兼容，新局禁止提交）。 */
    function normalizeV1Loadout(raw, options) {
        var src = (raw && typeof raw === 'object') ? raw : {};
        var out = _emptyV1Loadout();
        var seen = new Set();
        var total = 0;
        var keys = ['units', 'cards', 'buildings'];
        for (var ki = 0; ki < keys.length; ki++) {
            var key = keys[ki];
            var list = _toArray(src[key]);
            for (var i = 0; i < list.length; i++) {
                var id = _idOf(list[i]);
                if (!id || seen.has(id) || total >= LEGACY_SLOT_COUNT) continue;
                if (!getEntry(key, id)) continue;
                seen.add(id);
                out[key].push(id);
                total++;
            }
        }
        return out;
    }

    /**
     * 规范化选卡（v2）：{ version:2, units, buildings, tactics }。
     * 单位/建筑共享6槽；锦囊4槽且只能从锦囊池选。默认只清洗，fill:true 时补满。
     * 旧 v1（无version且无tactics）仍按旧12混合槽只读清洗，供旧存档兼容。
     */
    function normalizeLoadout(raw, options) {
        if (!isV2Loadout(raw)) return normalizeV1Loadout(raw, options);
        var src = raw;
        var out = _emptyLoadout();
        var seen = new Set();
        var ubCount = 0;
        var keys = ['units', 'buildings'];
        for (var ki = 0; ki < keys.length; ki++) {
            var key = keys[ki];
            var list = _toArray(src[key]);
            var kind = KEY_KINDS[key];
            for (var i = 0; i < list.length; i++) {
                var id = _idOf(list[i]);
                var entry = id ? getEntry(kind, id) : null;
                if (!entry || entry.implemented === false || seen.has(id) || ubCount >= UB_SLOT_COUNT) continue;
                seen.add(id);
                out[key].push(id);
                ubCount++;
            }
        }
        var tlist = _toArray(src.tactics);
        for (var ti = 0; ti < tlist.length && out.tactics.length < TACTIC_SLOT_COUNT; ti++) {
            var tid = _idOf(tlist[ti]);
            var tEntry = tid ? getEntry('card', tid) : null;
            if (!tEntry || tEntry.implemented === false || tEntry.pool !== 'tactic' || seen.has(tid)) continue;
            seen.add(tid);
            out.tactics.push(tid);
        }
        if (options && options.fill) {
            var order = DEFAULT_UNIT_PICKS.concat(DEFAULT_BUILDING_PICKS, UNIT_IDS, BUILDING_IDS);
            for (var oi = 0; oi < order.length && ubCount < UB_SLOT_COUNT; oi++) {
                var fid = order[oi];
                if (seen.has(fid)) continue;
                var fEntry = getCatalogEntry(fid);
                if (!fEntry || fEntry.implemented === false || fid === BANNER.id) continue;
                var fKey = KIND_KEYS[fEntry.kind];
                if (fKey !== 'units' && fKey !== 'buildings') continue;
                seen.add(fid);
                out[fKey].push(fid);
                ubCount++;
            }
            var tOrder = DEFAULT_TACTIC_PICKS.concat(TACTIC_IDS);
            for (var toi = 0; toi < tOrder.length && out.tactics.length < TACTIC_SLOT_COUNT; toi++) {
                var tfid = tOrder[toi];
                if (seen.has(tfid)) continue;
                var tfEntry = getEntry('card', tfid);
                if (!tfEntry || tfEntry.implemented === false || tfEntry.pool !== 'tactic') continue;
                seen.add(tfid);
                out.tactics.push(tfid);
            }
        }
        return out;
    }

    /** 严格校验 v2：6 个单位/建筑（合计满6、至少1单位）+4 个锦囊，全部有效不重复且分类正确。 */
    function validateLoadout(raw) {
        var counts = { units: 0, buildings: 0, tactics: 0, cards: 0 };
        if (!isV2Loadout(raw)) {
            return { valid: false, errors: ['旧版12槽选卡只读兼容；新局必须使用 6+4 选卡（version:2）'], total: 0, counts: counts, loadout: _emptyLoadout() };
        }
        var errors = [];
        var seen = new Set();
        var total = 0;
        var scan = function (key, kind, max) {
            if (!Array.isArray(raw[key])) { errors.push(key + ' 必须是 id 数组'); return 0; }
            var list = raw[key];
            var n = 0;
            for (var i = 0; i < list.length; i++) {
                var id = _idOf(list[i]);
                if (!id || typeof id !== 'string') { errors.push(key + ' 中存在无效条目'); continue; }
                var e = getEntry(kind, id);
                if (!e || e.implemented === false) { errors.push('未知的' + key + '条目: ' + id); continue; }
                if (kind === 'card' && e.pool !== 'tactic') { errors.push('公共卡不能放入锦囊槽: ' + id); continue; }
                if (seen.has(id)) { errors.push('重复选择: ' + id); continue; }
                seen.add(id);
                n++;
                total++;
            }
            if (n > max) errors.push(key + ' 超出上限 ' + max + '（当前 ' + n + '）');
            return n;
        };
        counts.units = scan('units', 'unit', UB_SLOT_COUNT);
        counts.buildings = scan('buildings', 'building', UB_SLOT_COUNT);
        counts.cards = counts.tactics = scan('tactics', 'card', TACTIC_SLOT_COUNT);
        var ub = counts.units + counts.buildings;
        if (ub !== UB_SLOT_COUNT) errors.push('单位/建筑必须恰好选择 ' + UB_SLOT_COUNT + ' 项（当前 ' + ub + ' 项）');
        if (counts.tactics !== TACTIC_SLOT_COUNT) errors.push('锦囊必须恰好选择 ' + TACTIC_SLOT_COUNT + ' 项（当前 ' + counts.tactics + ' 项）');
        if (counts.units === 0) errors.push('你没有选择单位');
        return { valid: errors.length === 0, errors: errors, total: total, counts: counts, loadout: normalizeLoadout(raw) };
    }

    /**
     * 选卡确认前的非阻断警告：孤立骑士学徒（选了学徒但没有骑士，也没有选中超凡觉醒）。
     * 公共光武附体不算协同；玩家可在原生确认框选择取消回改或确认继续。
     * @returns {Array<{code:string,confirm:boolean,message:string}>}
     */
    function getLoadoutWarnings(raw) {
        var out = [];
        if (!isV2Loadout(raw)) return out;
        var units = _toArray(raw.units);
        var tactics = _toArray(raw.tactics);
        if (units.indexOf('knight_apprentice') !== -1 && units.indexOf('knight') === -1 && tactics.indexOf('transcendent_awakening') === -1) {
            out.push({ code: 'orphan_knight_apprentice', confirm: true, message: '骑士学徒搭配骑士/超凡觉醒才有用，你确定要这样选卡吗？' });
        }
        return out;
    }

    /** legacy（无 loadout）：旧玩法全量目录（隐藏的经营/预置单位地图/老测试兼容）。 */
    function legacyLoadout() {
        return { version: 0, units: UNIT_IDS.slice(), cards: CARD_IDS.slice(), tactics: TACTIC_IDS.slice(), buildings: BUILDING_IDS.slice(), legacy: true, valid: false, total: UNIT_IDS.length + CARD_IDS.length + BUILDING_IDS.length, source: 'legacy' };
    }

    /** 读取某玩家本局选卡：缺失→legacy；version2→新6+4；旧12混合→只读 v1。不修改 game，不抛异常。 */
    function getLoadout(game, playerId) {
        var pid = Number(playerId) === 2 ? 2 : 1;
        var cfg = game && game.deploymentConfig;
        var loads = cfg && cfg.loadouts;
        var raw = null;
        if (Array.isArray(loads)) raw = loads[pid - 1];
        else if (loads && typeof loads === 'object') raw = loads[pid] != null ? loads[pid] : loads[String(pid)];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return legacyLoadout();
        if (isV2Loadout(raw)) {
            var norm = normalizeLoadout(raw);
            var v = validateLoadout(raw);
            return { version: 2, units: norm.units.slice(), buildings: norm.buildings.slice(), tactics: norm.tactics.slice(), cards: norm.tactics.slice(), legacy: false, valid: v.valid, total: v.total, errors: v.errors, source: 'config' };
        }
        var norm1 = normalizeV1Loadout(raw);
        return { version: 1, units: norm1.units.slice(), buildings: norm1.buildings.slice(), cards: norm1.cards.slice(), tactics: [], legacy: false, readOnly: true, valid: false, total: norm1.units.length + norm1.cards.length + norm1.buildings.length, errors: ['旧版12槽选卡只读兼容'], source: 'config-v1' };
    }

    function getSelectedUnitIds(game, playerId) { return getLoadout(game, playerId).units.slice(); }
    function getSelectedCardIds(game, playerId) { var l = getLoadout(game, playerId); return (l.version === 2 ? l.tactics : l.cards || []).slice(); }
    function getSelectedBuildingIds(game, playerId) { return getLoadout(game, playerId).buildings.slice(); }

    function isUnitAllowed(game, playerId, unitId) { if (!getEntry('unit', unitId)) return false; return getLoadout(game, playerId).units.indexOf(unitId) !== -1; }
    function isCardAllowed(game, playerId, cardId) {
        var e = getEntry('card', cardId); if (!e || e.implemented === false) return false;
        var l = getLoadout(game, playerId);
        if (l.version === 2) return e.pool === 'public' ? true : l.tactics.indexOf(cardId) !== -1;
        return l.cards.indexOf(cardId) !== -1;
    }
    function isBuildingAllowed(game, playerId, buildingId) { if (buildingId === BANNER.id) return true; if (!getEntry('building', buildingId)) return false; return getLoadout(game, playerId).buildings.indexOf(buildingId) !== -1; }

    /* 推荐/随机/AI 的 v2 池（不放孤立骑士学徒） */
    var DEFAULT_UNIT_PICKS = ['spearman', 'shield_bearer', 'sword_warrior', 'knight', 'knight_apprentice'];
    var DEFAULT_BUILDING_PICKS = ['campfire'];
    var DEFAULT_TACTIC_PICKS = ['battle_medic', 'quick_action', 'battle_armor', 'transcendent_awakening'];
    function generateDefaultLoadout() {
        return normalizeLoadout({ version: 2, units: DEFAULT_UNIT_PICKS.slice(), buildings: DEFAULT_BUILDING_PICKS.slice(), tactics: DEFAULT_TACTIC_PICKS.slice() }, { fill: true });
    }

    function _makeRng(rng) {
        var fn = (typeof rng === 'function') ? rng : Math.random;
        return function () {
            var v = Number(fn());
            if (!Number.isFinite(v)) v = Math.random();
            if (v < 0) v = 0;
            if (v >= 1) v = 0.999999;
            return v;
        };
    }
    function _shuffle(arr, rand) { var a = arr.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rand() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
    function _pick(arr, n, rand) { return _shuffle(arr, rand).slice(0, Math.max(0, Math.min(n, arr.length))); }
    /** 骑士学徒是协同单位：随机/AI 若选了它而没有骑士或超凡觉醒，则替换成其他单位，绝不推荐孤立学徒。 */
    function _fixOrphanApprentice(units, tactics) {
        if (units.indexOf('knight_apprentice') < 0) return units;
        if (units.indexOf('knight') >= 0 || tactics.indexOf('transcendent_awakening') >= 0) return units;
        for (var i = 0; i < UNIT_IDS.length; i++) {
            var id = UNIT_IDS[i];
            if (id === 'knight_apprentice' || units.indexOf(id) >= 0) continue;
            units[units.indexOf('knight_apprentice')] = id;
            break;
        }
        return units;
    }

    /** UI「随机搭配」：6单位/建筑（至少1单位）+4锦囊；不产生孤立骑士学徒。 */
    function generateRandomLoadout(rng) {
        var rand = _makeRng(rng);
        var bCount = Math.floor(rand() * 3);
        var uCount = UB_SLOT_COUNT - bCount;
        var unitsSel = _pick(UNIT_IDS, uCount, rand);
        var buildingsSel = _pick(BUILDING_IDS, bCount, rand);
        var tacticsSel = _pick(TACTIC_IDS, TACTIC_SLOT_COUNT, rand);
        _fixOrphanApprentice(unitsSel, tacticsSel);
        return normalizeLoadout({ version: 2, units: unitsSel, buildings: buildingsSel, tactics: tacticsSel }, { fill: true });
    }

    /** AI 秘密选卡：6单位/建筑（4~6单位+0~2建筑）+4锦囊；保证核心阵型兵，不孤立学徒。 */
    function chooseAILoadout(playerId, rng) {
        var rand = _makeRng(rng);
        var buildingCount = rand() < 0.55 ? 1 : 0;
        var unitCount = UB_SLOT_COUNT - buildingCount;
        var cores = ['spearman', 'shield_bearer', 'sword_warrior', 'archer', 'crossbowman', 'axe_warrior', 'strongman'];
        var corePickCount = Math.max(3, Math.min(cores.length, unitCount - 1));
        var chosen = _pick(cores, corePickCount, rand);
        var flex = _shuffle(['knight', 'knight_apprentice', 'cavalry', 'healer', 'ballista', 'elephant_warrior', 'armor_destroyer'], rand).filter(function (id) { return chosen.indexOf(id) === -1; });
        while (chosen.length < unitCount && flex.length) chosen.push(flex.shift());
        if (chosen.length < unitCount) {
            var rest = _shuffle(UNIT_IDS, rand);
            for (var ri = 0; ri < rest.length && chosen.length < unitCount; ri++) if (chosen.indexOf(rest[ri]) === -1) chosen.push(rest[ri]);
        }
        var pickedBuildings = _pick(BUILDING_IDS, buildingCount, rand);
        var pickedTactics = _pick(TACTIC_IDS, TACTIC_SLOT_COUNT, rand);
        _fixOrphanApprentice(chosen, pickedTactics);
        return normalizeLoadout({ version: 2, units: chosen, buildings: pickedBuildings, tactics: pickedTactics }, { fill: true });
    }

    /* ───────────────────────── sessionStorage（选卡界面 → 游戏页） ───────────────────────── */
    function _storage() {
        try {
            if (typeof sessionStorage !== 'undefined' && sessionStorage) return sessionStorage;
        } catch (_) { /* ignore */ }
        try {
            if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage;
        } catch (_) { /* ignore */ }
        return null;
    }

    /**
     * 读取 sessionStorage 里暂存的双方选卡。只返回通过校验的项（{1?,2?}）。
     * 也接受传入对象/JSON 字符串（测试用）。
     */
    function readStoredLoadouts(input) {
        var raw = input;
        if (raw === undefined) {
            var st = _storage();
            if (!st) return {};
            try { raw = st.getItem(STORAGE_KEY); } catch (_) { raw = null; }
        }
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch (_) { return {}; }
        }
        if (!raw || typeof raw !== 'object') return {};
        var out = {};
        for (var pid = 1; pid <= 2; pid++) {
            var one = Array.isArray(raw) ? raw[pid - 1] : (raw[pid] != null ? raw[pid] : raw[String(pid)]);
            if (!one || typeof one !== 'object') continue;
            var v = validateLoadout(one);
            if (v.valid) out[pid] = normalizeLoadout(one);
        }
        return out;
    }

    /** 写入 sessionStorage（{1:{...},2:{...}}）；返回是否成功。 */
    function writeStoredLoadouts(loadouts) {
        var payload = {};
        if (loadouts && typeof loadouts === 'object') {
            for (var pid = 1; pid <= 2; pid++) {
                var one = Array.isArray(loadouts) ? loadouts[pid - 1] : (loadouts[pid] != null ? loadouts[pid] : loadouts[String(pid)]);
                if (!one) continue;
                var v = validateLoadout(one);
                if (v.valid) payload[pid] = normalizeLoadout(one);
            }
        }
        var st = _storage();
        if (!st) return false;
        try { st.setItem(STORAGE_KEY, JSON.stringify(payload)); return true; } catch (_) { return false; }
    }

    function clearStoredLoadouts() {
        var st = _storage();
        if (!st) return false;
        try { st.removeItem(STORAGE_KEY); return true; } catch (_) { return false; }
    }

    var api = {
        LOADOUT_VERSION: LOADOUT_VERSION,
        UB_SLOT_COUNT: UB_SLOT_COUNT,
        TACTIC_SLOT_COUNT: TACTIC_SLOT_COUNT,
        LEGACY_SLOT_COUNT: LEGACY_SLOT_COUNT,
        SLOT_COUNT: SLOT_COUNT,
        STORAGE_KEY: STORAGE_KEY,
        PLANNED_V31_CARDS: PLANNED_V31_CARDS,
        PUBLIC_CARD_IDS: PUBLIC_CARD_IDS,
        TACTIC_CARD_IDS: TACTIC_CARD_IDS,
        TACTIC_IDS: TACTIC_IDS,
        isV2Loadout: isV2Loadout,
        units: units,
        cards: cards,
        buildings: buildings,
        BANNER: BANNER,
        UNIT_IDS: UNIT_IDS,
        CARD_IDS: CARD_IDS,
        BUILDING_IDS: BUILDING_IDS,
        KIND_KEYS: KIND_KEYS,
        KEY_KINDS: KEY_KINDS,
        getEntry: getEntry,
        getCatalogEntry: getCatalogEntry,
        normalizeLoadout: normalizeLoadout,
        validateLoadout: validateLoadout,
        getLoadout: getLoadout,
        legacyLoadout: legacyLoadout,
        getSelectedUnitIds: getSelectedUnitIds,
        getSelectedCardIds: getSelectedCardIds,
        getSelectedBuildingIds: getSelectedBuildingIds,
        isUnitAllowed: isUnitAllowed,
        isCardAllowed: isCardAllowed,
        isBuildingAllowed: isBuildingAllowed,
        getLoadoutWarnings: getLoadoutWarnings,
        generateDefaultLoadout: generateDefaultLoadout,
        generateRandomLoadout: generateRandomLoadout,
        chooseAILoadout: chooseAILoadout,
        readStoredLoadouts: readStoredLoadouts,
        writeStoredLoadouts: writeStoredLoadouts,
        clearStoredLoadouts: clearStoredLoadouts
    };
    return api;
});
