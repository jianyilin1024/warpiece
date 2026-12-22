/**
 * deployment_loadout.js — 排兵布阵「12 卡槽选卡」数据与规则（2026-12-22 大更新）
 *
 * 纯数据 + 纯函数：不依赖 DOM、不依赖任何 Manager，可在浏览器、headless 沙箱
 * （server/engine/sandbox.js 的 vm）与 node 测试中直接加载。
 *
 * 对外（window.DeploymentLoadout / module.exports）：
 *   SLOT_COUNT          必须带入选卡的总数（12）
 *   units/cards/buildings  三类可选目录（14 单位 / 15 卡牌 / 3 建筑）
 *   BANNER              军旗（免费、固定每方 1 面、不占卡槽；由 fortificationManager 放置）
 *   normalizeLoadout(raw, {fill})   去重 / 过滤未知 / 截断到 12；fill=true 时补足到 12
 *   validateLoadout(raw)            {valid, errors, total, counts, loadout}
 *   getLoadout(game, playerId)      {units, cards, buildings, legacy, valid, ...}
 *                                   game.deploymentConfig.loadouts 缺失 → legacy 全量
 *   getSelectedUnitIds / getSelectedCardIds / getSelectedBuildingIds
 *   isUnitAllowed / isCardAllowed / isBuildingAllowed
 *   generateDefaultLoadout()        推荐配置（恰好 12）
 *   generateRandomLoadout(rng)      随机 12 项（UI「随机搭配」）
 *   chooseAILoadout(playerId, rng)  AI 秘密选卡（恰好 12；6~10 单位 + 1~2 建筑 + 0~2 卡）
 *   readStoredLoadouts / writeStoredLoadouts / clearStoredLoadouts   sessionStorage 存根
 *   getEntry(kind, id)、getCatalogEntry(id)、STORAGE_KEY
 *
 * 选卡对象形状固定为 `{ units:[unitId], cards:[cardId], buildings:[buildingId] }`，
 * 三类合计恰好 12 个、互不重复、全部来自目录 —— 见 validateLoadout。
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof root !== 'undefined' && root) root.DeploymentLoadout = api;
    if (typeof window !== 'undefined' && window) window.DeploymentLoadout = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function () {
    'use strict';

    /** 必须带入选卡的总数（单位 + 卡牌 + 建筑三类合计） */
    var SLOT_COUNT = 12;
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
        { id: 'rest_and_recover', name: '休养生息', icon: '🛌', cost: 0, cardType: 'instant', desc: '5 回合金币 ×3，但禁止购兵与用卡' },
        { id: 'armor_piercing_edge', name: '破甲兵锋', icon: '🔨', cost: 5, cardType: 'map', desc: '3×3 内敌军护甲耐久 -9' },
        { id: 'voodoo_doll', name: '扎小人', icon: '🪆', cost: 6, cardType: 'map', desc: '3×3 内单位诅咒 2，可能转为负面状态' },
        { id: 'fire_attack', name: '火攻', icon: '🔥', cost: 6, cardType: 'map', desc: '3×3 内我方远程单位升级为火焰远程' },
        { id: 'transcendent_awakening', name: '超凡觉醒', icon: '✨', cost: 0, cardType: 'unit', desc: '消耗 42 金币，将骑士学徒变为魔法师' }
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

    // 给每条目录补上统一的 kind / cost 字段，UI 与校验共用（不改变原始字段）。
    units.forEach(function (u) { u.kind = 'unit'; u.cost = u.basePrice; });
    cards.forEach(function (c) { c.kind = 'card'; c.cost = c.cost; });
    buildings.forEach(function (b) { b.kind = 'building'; b.cost = b.price; });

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

    function _emptyLoadout() { return { units: [], cards: [], buildings: [] }; }

    /**
     * 规范化选卡：过滤未知 id、跨类别去重、限制总数不超过 12、保持原有顺序。
     * 默认只清洗不补足（未满 12 时 validateLoadout 会报错）；
     * 传 { fill: true } 时按默认推荐顺序把剩余槽补满到恰好 12 项。
     */
    function normalizeLoadout(raw, options) {
        var src = (raw && typeof raw === 'object') ? raw : {};
        var out = _emptyLoadout();
        var seen = new Set();
        var total = 0;
        var keys = ['units', 'cards', 'buildings'];
        for (var ki = 0; ki < keys.length; ki++) {
            var key = keys[ki];
            var list = _toArray(src[key]);
            for (var i = 0; i < list.length; i++) {
                var id = _idOf(list[i]);
                if (!id || seen.has(id) || total >= SLOT_COUNT) continue;
                if (!getEntry(key, id)) continue;
                seen.add(id);
                out[key].push(id);
                total++;
            }
        }
        if (options && options.fill) {
            var order = DEFAULT_FILL_ORDER.concat(UNIT_IDS, CARD_IDS, BUILDING_IDS);
            for (var oi = 0; oi < order.length && total < SLOT_COUNT; oi++) {
                var fid = order[oi];
                if (seen.has(fid)) continue;
                var entry = getCatalogEntry(fid);
                if (!entry || fid === BANNER.id) continue;
                var targetKey = KIND_KEYS[entry.kind];
                if (!targetKey) continue;
                // 已选满 12 时不再添加；按顺序补足剩余槽位
                seen.add(fid);
                out[targetKey].push(fid);
                total++;
            }
        }
        return out;
    }

    /**
     * 严格校验选卡：三类合计必须恰好 12 个、互不重复、全部来自目录。
     * @returns {{valid:boolean, errors:string[], total:number, counts:{units:number,cards:number,buildings:number}, loadout:object}}
     */
    function validateLoadout(raw) {
        var errors = [];
        var counts = { units: 0, cards: 0, buildings: 0 };
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { valid: false, errors: ['选卡数据必须是 { units, cards, buildings } 对象'], total: 0, counts: counts, loadout: _emptyLoadout() };
        }
        var seen = new Set();
        var total = 0;
        var keys = ['units', 'cards', 'buildings'];
        for (var ki = 0; ki < keys.length; ki++) {
            var key = keys[ki];
            if (raw[key] == null) continue;
            if (!Array.isArray(raw[key])) { errors.push(key + ' 必须是 id 数组'); continue; }
            var list = raw[key];
            for (var i = 0; i < list.length; i++) {
                var id = _idOf(list[i]);
                if (!id || typeof id !== 'string') { errors.push(key + ' 中存在无效条目'); continue; }
                if (!getEntry(key, id)) { errors.push('未知的' + key + '条目: ' + id); continue; }
                if (seen.has(id)) { errors.push('重复选择: ' + id); continue; }
                seen.add(id);
                counts[key]++;
                total++;
            }
        }
        if (total !== SLOT_COUNT) errors.push('需要恰好选择 ' + SLOT_COUNT + ' 项（当前 ' + total + ' 项）');
        if (total > SLOT_COUNT) errors.push('超出卡槽上限 ' + SLOT_COUNT + ' 项');
        return {
            valid: errors.length === 0,
            errors: errors,
            total: total,
            counts: counts,
            loadout: normalizeLoadout(raw)
        };
    }

    /** 旧规则（无 loadout 的存档/地图/测试）：全部单位 + 全部卡牌 + 全部建筑。 */
    function legacyLoadout() {
        return {
            units: UNIT_IDS.slice(),
            cards: CARD_IDS.slice(),
            buildings: BUILDING_IDS.slice(),
            legacy: true,
            valid: false,
            total: UNIT_IDS.length + CARD_IDS.length + BUILDING_IDS.length,
            source: 'legacy'
        };
    }

    /**
     * 读取某玩家本局生效的选卡。
     * - game.deploymentConfig.loadouts[playerId] 存在 → 该配置（即使未选满也按它限制）；
     * - 缺失（旧存档 / 旧地图 / 现有测试未设置）→ legacy 全量，legacy=true。
     * 不修改 game，不抛异常。
     */
    function getLoadout(game, playerId) {
        var pid = Number(playerId) === 2 ? 2 : 1;
        var cfg = game && game.deploymentConfig;
        var loads = cfg && cfg.loadouts;
        var raw = null;
        if (Array.isArray(loads)) raw = loads[pid - 1];
        else if (loads && typeof loads === 'object') raw = loads[pid] != null ? loads[pid] : loads[String(pid)];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return legacyLoadout();
        var norm = normalizeLoadout(raw);
        var v = validateLoadout(raw);
        var out = {
            units: norm.units.slice(),
            cards: norm.cards.slice(),
            buildings: norm.buildings.slice(),
            legacy: false,
            valid: v.valid,
            total: v.total,
            errors: v.errors,
            source: 'config'
        };
        return out;
    }

    function getSelectedUnitIds(game, playerId) { return getLoadout(game, playerId).units.slice(); }
    function getSelectedCardIds(game, playerId) { return getLoadout(game, playerId).cards.slice(); }
    function getSelectedBuildingIds(game, playerId) { return getLoadout(game, playerId).buildings.slice(); }

    function isUnitAllowed(game, playerId, unitId) {
        if (!getEntry('unit', unitId)) return false;
        return getLoadout(game, playerId).units.indexOf(unitId) !== -1;
    }
    function isCardAllowed(game, playerId, cardId) {
        if (!getEntry('card', cardId)) return false;
        return getLoadout(game, playerId).cards.indexOf(cardId) !== -1;
    }
    function isBuildingAllowed(game, playerId, buildingId) {
        if (buildingId === BANNER.id) return true; // 军旗免费固定，不占卡槽、不受 loadout 限制
        if (!getEntry('building', buildingId)) return false;
        return getLoadout(game, playerId).buildings.indexOf(buildingId) !== -1;
    }

    /** 推荐配置（恰好 12）：8 单位 + 2 建筑 + 2 卡，攻守均衡、上手友好。 */
    var DEFAULT_FILL_ORDER = [
        'spearman', 'shield_bearer', 'sword_warrior', 'archer', 'crossbowman', 'axe_warrior', 'knight_apprentice', 'cavalry',
        'campfire', 'wall', 'battle_medic', 'quick_action'
    ];
    function generateDefaultLoadout() {
        return normalizeLoadout({
            units: ['spearman', 'shield_bearer', 'sword_warrior', 'archer', 'crossbowman', 'axe_warrior', 'knight_apprentice', 'cavalry'],
            cards: ['battle_medic', 'quick_action'],
            buildings: ['campfire', 'wall']
        }, { fill: true });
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
    function _shuffle(arr, rand) {
        var a = arr.slice();
        for (var i = a.length - 1; i > 0; i--) {
            var j = Math.floor(rand() * (i + 1));
            var t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
    }
    function _pick(arr, n, rand) { return _shuffle(arr, rand).slice(0, Math.max(0, Math.min(n, arr.length))); }

    /**
     * UI「随机搭配」：随机 12 项（至少 5 个单位），用于快速体验不同组合。
     */
    function generateRandomLoadout(rng) {
        var rand = _makeRng(rng);
        var bCount = Math.floor(rand() * 4);        // 0..3 建筑
        var cCount = Math.floor(rand() * 6);        // 0..5 卡牌
        var uCount = SLOT_COUNT - bCount - cCount;
        if (uCount < 5) { cCount = Math.max(0, cCount - (5 - uCount)); uCount = SLOT_COUNT - bCount - cCount; }
        if (uCount > UNIT_IDS.length) { cCount += uCount - UNIT_IDS.length; uCount = UNIT_IDS.length; }
        var out = normalizeLoadout({
            units: _pick(UNIT_IDS, uCount, rand),
            cards: _pick(CARD_IDS, cCount, rand),
            buildings: _pick(BUILDING_IDS, bCount, rand)
        });
        return normalizeLoadout(out, { fill: true });
    }

    /**
     * AI 秘密选卡：恰好 12 项，保证至少 5 个核心阵型兵（可组长矛楔形/盾墙/弓弩蛇阵），
     * 单位 8~10、建筑 1~2、卡牌 0~2；不使用全量，不展示给对手。
     * @param {number} playerId 1 或 2（保留用于未来差异化偏好）
     * @param {function} rng 0~1 随机函数（测试可注入确定性 rng）
     */
    function chooseAILoadout(playerId, rng) {
        var rand = _makeRng(rng);
        var buildingCount = rand() < 0.65 ? 2 : 1;
        var cardCount = rand() < 0.5 ? 1 : (rand() < 0.5 ? 0 : 2);
        var unitCount = SLOT_COUNT - buildingCount - cardCount; // 8..10
        // 最多 10 个单位（例如 1 建筑 + 0 卡时 11 个单位 → 补 1 张卡，保持 10 单位 / 1 建筑 / 1 卡）
        if (unitCount > 10) {
            cardCount += unitCount - 10;
            unitCount = 10;
        }

        // 核心阵型兵（7）：spearman/shield/sword/archer/crossbow/axe/strongman
        var cores = ['spearman', 'shield_bearer', 'sword_warrior', 'archer', 'crossbowman', 'axe_warrior', 'strongman'];
        // 至少 5 个核心兵，至少 2 个弹性位（保证 AI 有阵可组、也有变化）
        var corePickCount = Math.max(5, Math.min(cores.length, unitCount - 2));
        var chosen = _pick(cores, corePickCount, rand);
        var flex = ['knight', 'knight_apprentice', 'cavalry', 'healer', 'ballista', 'elephant_warrior', 'armor_destroyer'];
        var flexPool = _shuffle(flex, rand).filter(function (id) { return chosen.indexOf(id) === -1; });
        while (chosen.length < unitCount && flexPool.length) chosen.push(flexPool.shift());
        if (chosen.length < unitCount) {
            var rest = _shuffle(UNIT_IDS, rand);
            for (var i = 0; i < rest.length && chosen.length < unitCount; i++) {
                if (chosen.indexOf(rest[i]) === -1) chosen.push(rest[i]);
            }
        }

        var pickedBuildings = _pick(BUILDING_IDS, buildingCount, rand);
        var pickedCards = _pick(CARD_IDS, cardCount, rand);

        var out = normalizeLoadout({ units: chosen, cards: pickedCards, buildings: pickedBuildings });
        // 兜底：极端 rng（常量等）导致去重后不足 12 时补齐
        return normalizeLoadout(out, { fill: true });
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
        SLOT_COUNT: SLOT_COUNT,
        STORAGE_KEY: STORAGE_KEY,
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
        generateDefaultLoadout: generateDefaultLoadout,
        generateRandomLoadout: generateRandomLoadout,
        chooseAILoadout: chooseAILoadout,
        readStoredLoadouts: readStoredLoadouts,
        writeStoredLoadouts: writeStoredLoadouts,
        clearStoredLoadouts: clearStoredLoadouts
    };
    return api;
});
