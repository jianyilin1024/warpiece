/**
 * UnitRegistry — 单位注册中心
 *
 * 替代散落在 game.pieces（数组）和 game.aliveUnits（Set）中的单位管理，
 * 提供 O(1) 增删查、按玩家/按类型/按 ID 快速索引。
 * 保留 game.grid[row][col] 作为空间数据结构（不变）。
 *
 * 用法：
 *   game.unitRegistry.add(unit)       // 注册新单位
 *   game.unitRegistry.remove(unit)    // 移除死亡/销毁的单位
 *   game.unitRegistry.getAll()        // 全部存活单位
 *   game.unitRegistry.getByPlayer(1)  // 玩家1的所有单位
 *   game.unitRegistry.getByType('archer') // 所有弓箭手
 *   game.unitRegistry.getById(id)     // 按 ID 查找
 *   game.unitRegistry.forEach(cb)     // 遍历
 *   game.unitRegistry.getCount()      // 总数
 */
class UnitRegistry {
    constructor(game) {
        this.game = game;
        this._byId = new Map();       // unit.id → unit
        this._byPlayer = new Map();   // playerId → Set<unit>
        this._byType = new Map();     // type → Set<unit>
    }

    /* ─── 增删 ─── */

    /**
     * 注册一个单位。grid[r][c] = piece 由调用方负责。
     * @returns {boolean} 是否成功（id 重复返回 false）
     */
    add(unit) {
        if (!unit || !unit.id) {
            console.warn('[UnitRegistry] add 失败：单位无 id', unit);
            return false;
        }
        if (this._byId.has(unit.id)) {
            return false;
        }

        this._byId.set(unit.id, unit);

        // 按玩家索引
        const player = unit.player;
        if (!this._byPlayer.has(player)) {
            this._byPlayer.set(player, new Set());
        }
        this._byPlayer.get(player).add(unit);

        // 按类型索引
        const type = unit.type;
        if (!this._byType.has(type)) {
            this._byType.set(type, new Set());
        }
        this._byType.get(type).add(unit);

        return true;
    }

    /**
     * 移除一个单位（死亡/销毁）。grid[r][c] = null 由调用方负责。
     * @returns {boolean} 是否成功
     */
    remove(unit) {
        if (!unit || !unit.id) return false;
        const realUnit = this._byId.get(unit.id);
        if (!realUnit) return false;

        this._byId.delete(unit.id);

        if (this._byPlayer.has(unit.player)) {
            this._byPlayer.get(unit.player).delete(unit);
        }

        if (this._byType.has(unit.type)) {
            this._byType.get(unit.type).delete(unit);
        }

        return true;
    }

    /**
     * 清空全部索引（用于地图重置/存档加载）
     */
    clear() {
        this._byId.clear();
        this._byPlayer.clear();
        this._byType.clear();
    }

    /* ─── 查询 ─── */

    /** 获取全部存活单位（数组） */
    getAll() {
        return Array.from(this._byId.values());
    }

    /** 按 ID 查找 */
    getById(id) {
        return this._byId.get(id) || null;
    }

    /** 按名称查找（name 不是强制字段，退化为线性扫描） */
    getByName(name) {
        for (const unit of this._byId.values()) {
            if (unit.name === name) return unit;
        }
        return null;
    }

    /** 按玩家过滤 */
    getByPlayer(playerId) {
        const set = this._byPlayer.get(playerId);
        return set ? Array.from(set) : [];
    }

    /** 按类型过滤 */
    getByType(type) {
        const set = this._byType.get(type);
        return set ? Array.from(set) : [];
    }

    /** 存活单位总数 */
    getCount() {
        return this._byId.size;
    }

    /** size 属性（兼容 Set 风格） */
    get size() {
        return this._byId.size;
    }

    /** 是否包含该单位 */
    has(unit) {
        if (!unit || !unit.id) return false;
        return this._byId.has(unit.id);
    }

    /** 遍历所有存活单位 */
    forEach(callback) {
        this._byId.forEach(callback);
    }

    /** 遍历指定玩家的单位 */
    forEachByPlayer(playerId, callback) {
        const set = this._byPlayer.get(playerId);
        if (set) set.forEach(callback);
    }

    /** 遍历指定类型的单位 */
    forEachByType(type, callback) {
        const set = this._byType.get(type);
        if (set) set.forEach(callback);
    }

    /* ─── 快照 ─── */

    /**
     * 获取所有单位的序列化数据（用于存档）
     */
    snapshot() {
        return this.getAll().map(unit => {
            const data = {};
            for (const key in unit) {
                if (key === 'formations' || key === 'statuses') continue;
                data[key] = unit[key];
            }
            return data;
        });
    }
}

window.UnitRegistry = UnitRegistry;
