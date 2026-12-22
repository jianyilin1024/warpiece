/**
 * formation_registry.js — 阵型注册表（第一阶段：只读）
 *
 * 背景：主游戏里的“阵型”一直是隐式的——只有单位身上的 `piece.formations` Map +
 * 各个管理器自己的临时组，没有“当前场上存在哪些阵型”的权威列表。阵型又会随着
 * 移动/死亡/攻击时刻组成和解散，所以需要注册表：每次检测后重建/差分。
 *
 * ★ 阵型识别/方向/阵眼/攻击范围/归属的唯一实现是 `formations/formation_rules.js`；
 *   本文件只负责把规则层结果接到主游戏的管理器状态（攻击门禁/原始组 id）上。
 *   RTS 版也调用同一个 `FormationRules`，两边不会再各自维护一套规则。
 *
 * ★ 第一阶段只读：只读现有检测/门禁，不改变任何战斗行为。
 */
/**
 * Formation — 主游戏里的阵型对象。
 * 由 FormationRules 检测结果构建，拥有成员、方向、阵眼、攻击范围/归属和本回合攻击消耗状态；
 * 主游戏各管理器仍负责具体攻击动作，但“阵型是否存在/是否已用阵型攻击”以本对象为准。
 */
class Formation {
    constructor(game, desc) {
        this.game = game;
        this.id = desc.id;
        this.kind = desc.kind;
        this.player = desc.player;
        this.memberIds = desc.memberIds.slice();
        this.members = desc.members.slice();
        this.cells = desc.cells.map(c => ({ row: c.row, col: c.col }));
        this.direction = desc.direction || '';
        this.eye = desc.eye ? { row: desc.eye.row, col: desc.eye.col } : null;
        this.attackMode = desc.attackMode || 'none';
        this.unitRangeMode = desc.unitRangeMode || (this.attackMode === 'formation' ? 'disabled' : (this.attackMode === 'unit' ? 'replace' : 'none'));
        this.unitAttackRanges = Object.fromEntries(Object.entries(desc.unitAttackRanges || {}).map(([id, cells]) =>
            [id, cells.map(c => ({ row: c.row, col: c.col }))]
        ));
        this.formationAttackCells = (desc.formationAttackCells || []).map(c => ({ row: c.row, col: c.col }));
        // 两种能力：rangeSwitch.mode / rangeSwitch.ranges（切换成员范围），formationAttackRange（阵型提供的范围）
        this.rangeSwitch = {
            mode: this.unitRangeMode,
            ranges: Object.fromEntries(Object.entries(this.unitAttackRanges).map(([id, cells]) =>
                [id, cells.map(c => ({ row: c.row, col: c.col }))]
            ))
        };
        this.formationAttackRange = this.formationAttackCells.map(c => ({ row: c.row, col: c.col }));
        this.attackCells = (desc.attackCells || []).map(c => ({ row: c.row, col: c.col }));
        if (this.attackCells.length === 0 && this.formationAttackCells.length > 0) {
            this.attackCells = this.formationAttackCells.map(c => ({ row: c.row, col: c.col }));
        }
        // 破甲锥一字长蛇（主游戏 opt-in）：全破甲锥连续线 >=2，攻击归属 unit
        // （2026-12-22 澄清：只有首尾成员各自拥有本端外侧格，中间成员无范围；多条蛇时端点取并集）
        this.armorSnake = !!desc.armorSnake;
        this.links = Array.isArray(desc.links) ? desc.links.map(l => ({
            from: l.from ? { row: l.from.row, col: l.from.col } : null,
            to: l.to ? { row: l.to.row, col: l.to.col } : null,
            fromKind: l.fromKind,
            toKind: l.toKind
        })) : [];
        this.attackUsedThisTurn = false;
        this.rawId = null;
        this.source = 'formationRules';
        this.createdAt = Date.now();
        this.lastSeenAt = Date.now();
    }

    isAttackUsed() { return !!this.attackUsedThisTurn; }

    markAttackUsed() { this.attackUsedThisTurn = true; return this; }

    resetAttackUsed() { this.attackUsedThisTurn = false; return this; }

    hasMember(pieceId) { return this.memberIds.includes(String(pieceId)); }

    toJSON() {
        return {
            id: this.id,
            kind: this.kind,
            player: this.player,
            memberIds: this.memberIds,
            cells: this.cells,
            direction: this.direction,
            eye: this.eye,
            attackMode: this.attackMode,
            attackCells: this.attackCells,
            formationAttackCells: this.formationAttackCells,
            unitAttackRanges: this.unitAttackRanges,
            armorSnake: !!this.armorSnake,
            links: this.links,
            attackUsedThisTurn: !!this.attackUsedThisTurn,
            source: this.source,
            createdAt: this.createdAt,
            lastSeenAt: this.lastSeenAt
        };
    }
}

class FormationRegistry {
    constructor(game) {
        this.game = game;
        this.formations = new Map();   // stableId → Formation 对象
        this.revision = 0;
        this.lastRefreshAt = 0;
        this.removedIds = [];
        this.lastError = null;
    }

    static DIRECTIONS = {
        up: { row: -1, col: 0 }, down: { row: 1, col: 0 },
        left: { row: 0, col: -1 }, right: { row: 0, col: 1 },
        'up-left': { row: -1, col: -1 }, 'up-right': { row: -1, col: 1 },
        'down-left': { row: 1, col: -1 }, 'down-right': { row: 1, col: 1 }
    };

    /* ───────────────────────── 公共 API ───────────────────────── */

    /** 重建注册表并与上一版做差分（阵型组成/解散都靠这个刷新） */
    refresh() {
        const next = new Map();
        try {
            const rules = this._rules();
            if (!rules) throw new Error('FormationRules 未加载');
            // 主游戏采用候选阵型模式：同一单位可同时参与多个方向/成员的阵型（X 形长矛阵等）
            const detect = typeof rules.detectAllCandidates === 'function' ? rules.detectAllCandidates : rules.detectAll;
            const descriptors = detect.call(rules, this._adapter());
            for (const desc of descriptors) {
                const entry = this._toEntry(desc);
                this._attachManagerState(entry, desc);
                next.set(entry.id, entry);
            }
            this.lastError = null;
        } catch (err) {
            // 注册表是只读旁路：采集失败不能影响正常游戏
            this.lastError = err && err.message ? err.message : String(err);
        }

        const removed = [];
        for (const id of this.formations.keys()) {
            if (!next.has(id)) removed.push(id);
        }
        for (const entry of next.values()) {
            const prev = this.formations.get(entry.id);
            entry.createdAt = prev ? prev.createdAt : Date.now();
            entry.lastSeenAt = Date.now();
        }

        // 读档/联机快照恢复：把持久化的「本回合阵型攻击已用」状态贴回新对象，并同步回各管理器门禁
        if (this._pendingStates) {
            for (const entry of next.values()) {
                const state = this._findPendingState(entry);
                if (!state) continue;
                entry.attackUsedThisTurn = !!state.attackUsedThisTurn;
                if (entry.attackUsedThisTurn) this.seedManagerAttackGate(entry);
            }
            this._pendingStates = null;
        }

        this.formations = next;
        this.removedIds = removed;
        this.revision += 1;
        this.lastRefreshAt = Date.now();
        return this;
    }

    getAll() {
        return Array.from(this.formations.values());
    }

    get(id) {
        return this.formations.get(id) || null;
    }

    getByMember(pieceId) {
        return this.getAll().filter(f => f.memberIds.includes(pieceId));
    }

    /** 给存档/调试用的纯 JSON（去掉管理器原始引用） */
    toJSON() {
        return {
            revision: this.revision,
            refreshedAt: this.lastRefreshAt,
            formations: this.getAll().map(f => ({
                id: f.id,
                kind: f.kind,
                player: f.player,
                memberIds: f.memberIds,
                cells: f.cells,
                direction: f.direction || '',
                eye: f.eye || null,
                attackMode: f.attackMode,
                unitRangeMode: f.unitRangeMode,
                attackCells: f.attackCells,
                formationAttackCells: f.formationAttackCells,
                formationAttackRange: f.formationAttackRange,
                unitAttackRanges: f.unitAttackRanges,
                rangeSwitch: f.rangeSwitch,
                armorSnake: !!f.armorSnake,
                links: f.links,
                attackUsedThisTurn: !!f.attackUsedThisTurn,
                source: f.source,
                createdAt: f.createdAt,
                lastSeenAt: f.lastSeenAt
            }))
        };
    }

    /** 本回合阵型攻击消耗状态（存档/联机快照用） */
    getStateForSave() {
        return {
            version: 1,
            entries: this.getAll().map(f => ({
                id: f.id,
                kind: f.kind,
                player: f.player,
                memberIds: f.memberIds,
                attackUsedThisTurn: !!f.attackUsedThisTurn
            }))
        };
    }

    /** 读取存档/快照后暂存状态，等下一次 refresh（阵型重建后）贴回并同步管理器门禁 */
    setPendingState(state) {
        this._pendingStates = (state && Array.isArray(state.entries)) ? state : null;
    }

    _findPendingState(entry) {
        if (!this._pendingStates) return null;
        return this._pendingStates.entries.find(s =>
            s && s.id === entry.id &&
            s.kind === entry.kind &&
            Number(s.player) === entry.player &&
            Array.isArray(s.memberIds) &&
            s.memberIds.slice().sort().join('|') === entry.memberIds.join('|')
        ) || null;
    }

    seedManagerAttackGate(entry) {
        if (!entry || !entry.rawId) return;
        const game = this.game;
        try {
            if (entry.kind === 'spearman_wedge' || entry.kind === 'spearman_wedge_diagonal') {
                if (game.spearmanManager && game.spearmanManager.groupAttacksThisTurn) {
                    game.spearmanManager.groupAttacksThisTurn.set(entry.rawId, 1);
                }
            } else if (entry.kind === 'sword_traditional') {
                if (game.swordWarriorManager && game.swordWarriorManager.groupAttacksThisTurn) {
                    game.swordWarriorManager.groupAttacksThisTurn.set(entry.rawId, 2);
                }
            } else if (entry.kind === 'thrower') {
                if (game.throwerManager && game.throwerManager.usedThisTurn) {
                    game.throwerManager.usedThisTurn.add(entry.rawId);
                }
            } else if (entry.kind === 'strongman_throw') {
                if (game.strongmanManager && game.strongmanManager.throwUsedThisTurn) {
                    game.strongmanManager.throwUsedThisTurn.add(entry.rawId);
                }
            }
        } catch (_) { /* 管理器未初始化时忽略 */ }
    }

    /* ───────────────────────── 内部 ───────────────────────── */

    _rules() {
        if (typeof FormationRules !== 'undefined') return FormationRules;
        return null;
    }

    _adapter() {
        const game = this.game;
        return {
            width: game.gridSizeX,
            height: game.gridSizeY,
            units: () => this._allAlivePieces(),
            // 3.0 城墙/箭塔/军旗占位对象不是单位：阵型几何把它们视为空格，避免被当作蛇/传统阵成员或阵眼阻塞
            get: (row, col) => {
                const p = this._pieceAt(row, col);
                return (p && p.isStructure) ? null : p;
            },
            alive: piece => !!piece && !piece.isDead,
            type: piece => piece && piece.type,
            player: piece => piece && piece.player,
            row: piece => piece && piece.row,
            col: piece => piece && piece.col,
            dir: piece => piece && piece.direction,
            heightOf: piece => (piece && (piece.height || 0)) || 0,
            // 主游戏 opt-in：破甲锥手 2 个及以上可成一字长蛇阵并重置攻击范围为两端外侧格。
            // RTS adapter 不传此标志，保持旧长蛇规则（3~5 人、无攻击范围）。
            armorSnakeSpecial: true,
            // 主游戏 opt-in（2026-12-22 矢形阵规则1）：本回合首次移动方向（若已移动）必须等于阵型方向；
            // 2026-12-22 澄清：不再校验成员当前朝向（回合开始任意朝向均生效）。RTS adapter 不传 → 保持旧行为。
            // 与 KnightApprenticeManager.isInReverseWedgeFormation 的成员资格门禁一致，
            // 避免“注册表/AP 快照认作阵型但攻击门禁不认”。
            strictKnightArrow: true,
            arrowFirstMoveDir: piece => {
                const mgr = game.knightApprenticeManager;
                const dirs = mgr && mgr.arrowFirstMoveDirs;
                if (!dirs || !piece || piece.id == null) return undefined;
                if (typeof dirs.get === 'function') {
                    return dirs.has(piece.id) ? dirs.get(piece.id) : undefined;
                }
                return dirs[piece.id];
            },
            isWater: (row, col) => {
                const gm = game.gridManager;
                if (!gm || typeof gm.getCellData !== 'function') return false;
                const data = gm.getCellData(row, col);
                return !!(data && data.terrainType === 'water');
            },
            isHexagram: piece => this._pieceFormations(piece).some(([, type]) => type === 'hexagram')
        };
    }

    _toEntry(desc) {
        return new Formation(this.game, desc);
    }

    /** 把注册表条目接到主游戏管理器的“原始组 id / 本回合是否已用阵型攻击”上（只读） */
    _attachManagerState(entry, desc) {
        const game = this.game;
        const sameMembers = (pieces) => (pieces || [])
            .map(p => String(p.id))
            .sort()
            .join('|') === entry.memberIds.join('|');

        try {
            if (entry.kind === 'spearman_wedge' || entry.kind === 'spearman_wedge_diagonal') {
                const mgr = game.spearmanManager;
                if (mgr && typeof mgr.findSpearmanWedgeGroups === 'function') {
                    const group = (mgr.findSpearmanWedgeGroups(entry.player) || [])
                        .find(g => sameMembers(g.pieces));
                    if (group) {
                        entry.rawId = group.id;
                        entry.attackUsedThisTurn = !!(mgr.canGroupAttack && !mgr.canGroupAttack(group.id));
                    }
                }
            } else if (entry.kind === 'sword_traditional') {
                const mgr = game.swordWarriorManager;
                if (mgr && typeof mgr.findSwordWarriorFormationGroups === 'function') {
                    const group = (mgr.findSwordWarriorFormationGroups(entry.player) || [])
                        .find(g => sameMembers(g.pieces));
                    if (group) {
                        entry.rawId = group.id;
                        entry.attackUsedThisTurn = !!(mgr.canGroupAttack && !mgr.canGroupAttack(group.id));
                    }
                }
            } else if (entry.kind === 'thrower') {
                const mgr = game.throwerManager;
                if (mgr && mgr.throwerGroups) {
                    for (const [fid, group] of mgr.throwerGroups.entries()) {
                        if (sameMembers(group.throwerPieces)) {
                            entry.rawId = fid;
                            entry.attackUsedThisTurn = !!(mgr.usedThisTurn && mgr.usedThisTurn.has(fid));
                            break;
                        }
                    }
                }
            } else if (entry.kind === 'strongman_throw') {
                const mgr = game.strongmanManager;
                const piece = entry.members[0];
                const fidEntry = this._pieceFormations(piece).find(([, type]) => type === 'strongman_throw');
                if (fidEntry) {
                    entry.rawId = fidEntry[0];
                    entry.attackUsedThisTurn = !!(mgr && mgr.throwUsedThisTurn && mgr.throwUsedThisTurn.has(fidEntry[0]));
                }
            }
        } catch (_) {
            // 管理器状态缺失/形状变化时不影响注册表本体
        }
    }

    _pieceFormations(piece) {
        if (!piece || !piece.formations) return [];
        if (piece.formations instanceof Map) return Array.from(piece.formations.entries());
        if (Array.isArray(piece.formations)) return piece.formations;
        return [];
    }

    _allAlivePieces() {
        const out = [];
        const seen = new Set();
        const grid = this.game.grid || [];
        for (let row = 0; row < (this.game.gridSizeY || grid.length); row++) {
            const line = grid[row];
            if (!Array.isArray(line)) continue;
            for (let col = 0; col < (this.game.gridSizeX || line.length); col++) {
                const piece = line[col];
                // 多格单位（象兵/床弩）占据多个网格格；阵型检测按“单位”计，必须按单位 ID 去重
                if (piece && !piece.isDead) {
                    const key = piece.id != null ? String(piece.id) : piece;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    out.push(piece);
                }
            }
        }
        return out;
    }

    _pieceAt(row, col) {
        const line = this.game.grid && this.game.grid[row];
        return Array.isArray(line) ? (line[col] || null) : null;
    }
}

if (typeof module === 'object' && module.exports) {
    module.exports = { FormationRegistry, Formation };
}
