/**
 * FortificationManager — 3.0 大更新：军旗 + 开局防御建筑（篝火/城墙/箭塔）
 *
 * 设计要点（详见 docs/大更新_排兵布阵_2026-12-22.md）：
 *  - 军旗：每方 1 面，1×3，固定，HP100；被摧毁或该方非军旗单位全灭 → 该方失败。
 *  - 城墙：8 金、4×1、HP32；只能从唯一无垛口的长边进入/离开（right=横向·入口在下，
 *    left=横向·入口在上，down=纵向·入口在右，up=纵向·入口在左）；可沿墙移动；其余面不可穿入/离开。
 *  - 箭塔：12 金、2×2、HP40；站在塔格上的单位获得「灵活射击」状态 + 高度 +2（离开/塔毁恢复）。
 *  - 篝火：6 金、1 格、HP12、视野 7；沿用 StructureManager.createCampfire（标准模式既有实现）。
 *  - 所有结构以 grid 内伪棋子/占位对象表示（isStructure:true）。军旗/篝火不可站立；
 *    城墙/箭塔格可由单位站立：单位进入时把该格占位对象换成单位（记入 unitOn），离开时恢复。
 *  - 不加入 unitRegistry、不参与阵型/单位计数/AI 单位枚举；选择/阵型检测需跳过 isStructure。
 */
(function (root) {
    'use strict';

    const STRUCTURE_TYPES = ['banner', 'wall', 'arrow_tower'];
    const WALKABLE_TYPES = ['wall', 'arrow_tower'];
    const DEFAULT_DIRECTION = { banner: 'horizontal', wall: 'right', arrow_tower: 'right', campfire: 'right' };
    const COSTS = { banner: 0, wall: 8, arrow_tower: 12, campfire: 6 };
    const HEALTH = { banner: 100, wall: 32, arrow_tower: 40, campfire: 12 };

    class FortificationManager {
        constructor(game) {
            this.game = game;
            this.structures = new Map();     // id -> structure (banner/wall/arrow_tower)
            this.cellStruct = new Map();     // "r,c" -> structure
            this.unitOn = new Map();         // pieceId -> { structureId, row, col }
            this.bannerDestroyed = { 1: false, 2: false };
            this._seq = 0;
            this._towerStatusValue = 12;
        }

        // ───────────────────────── 基础目录/查询 ─────────────────────────

        getCost(kind) { return COSTS[kind] != null ? COSTS[kind] : 0; }
        getHealth(kind) { return HEALTH[kind] || 1; }
        isWalkableKind(kind) { return WALKABLE_TYPES.includes(kind); }

        _cellKey(row, col) { return `${row},${col}`; }
        _inBounds(row, col) {
            return Number.isInteger(row) && Number.isInteger(col) &&
                row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX;
        }
        _midCol() { return Math.floor(this.game.gridSizeX / 2); }

        getAllStructures() {
            return Array.from(this.structures.values());
        }
        getStructuresByPlayer(player) {
            const pid = Number(player);
            const out = this.getAllStructures().filter(s => Number(s.player) === pid);
            try {
                const sm = this.game.structureManager;
                if (sm && typeof sm.getCampfiresByPlayer === 'function') {
                    for (const c of sm.getCampfiresByPlayer(pid)) out.push(c);
                }
            } catch (_) { /* ignore */ }
            return out;
        }
        getBanner(player) {
            const pid = Number(player);
            for (const s of this.structures.values()) {
                if (s.type === 'banner' && Number(s.player) === pid) return s;
            }
            return null;
        }
        getWallsByPlayer(player) { return this.getStructuresByPlayer(player).filter(s => s.type === 'wall'); }
        getTowersByPlayer(player) { return this.getStructuresByPlayer(player).filter(s => s.type === 'arrow_tower'); }
        getBanners() { return this.getAllStructures().filter(s => s.type === 'banner'); }

        /** 该格所属结构（含单位正站在上面的情况）；篝火回退 structureManager */
        getStructureAt(row, col) {
            const s = this.cellStruct.get(this._cellKey(row, col)) || null;
            if (s) return s;
            try {
                const sm = this.game.structureManager;
                if (sm && typeof sm.getCampfireAt === 'function') {
                    const c = sm.getCampfireAt(row, col);
                    if (c) return c;
                }
            } catch (_) { /* ignore */ }
            return null;
        }

        isCellOccupiedByStructure(row, col) {
            return !!this.getStructureAt(row, col);
        }

        isCellBlockedForPlacement(row, col) {
            if (!this._inBounds(row, col)) return true;
            if (this.isCellOccupiedByStructure(row, col)) return true;
            const p = this.game.grid[row] && this.game.grid[row][col];
            if (p && !p.isDead) return true;
            try {
                const sm = this.game.structureManager;
                if (sm && typeof sm.getLocationBase === 'function' && sm.getLocationBase(row, col)) return true;
                if (sm && typeof sm.getTrainingCampAt === 'function' && sm.getTrainingCampAt(row, col)) return true;
            } catch (_) { /* ignore */ }
            return false;
        }

        // ───────────────────────── 形状/占格计算 ─────────────────────────

        _cellsFor(kind, row, col, direction) {
            const cells = [];
            if (kind === 'banner') {
                const vertical = direction === 'vertical' || direction === 'down' || direction === 'up';
                if (vertical) for (let i = 0; i < 3; i++) cells.push({ row: row + i, col });
                else for (let i = 0; i < 3; i++) cells.push({ row, col: col + i });
                return cells;
            }
            if (kind === 'wall') {
                const dir = ['right', 'left', 'down', 'up'].includes(direction) ? direction : 'right';
                if (dir === 'down' || dir === 'up') for (let i = 0; i < 4; i++) cells.push({ row: row + i, col });
                else for (let i = 0; i < 4; i++) cells.push({ row, col: col + i });
                return cells;
            }
            if (kind === 'arrow_tower') {
                for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) cells.push({ row: row + dr, col: col + dc });
                return cells;
            }
            if (kind === 'campfire') return [{ row, col }];
            return [];
        }

        /** 城墙唯一入口长边：横向水平墙 right=下 / left=上；纵向竖墙 down=右 / up=左。与画中垛口对侧一致。 */
        _wallEntrySide(structure) {
            const cells = Array.isArray(structure && structure.cells) ? structure.cells : [];
            if (!cells.length) return 'bottom';
            const minC = Math.min(...cells.map(c => c.col)), maxC = Math.max(...cells.map(c => c.col));
            const dir = structure.direction || 'right';
            if (minC === maxC) return dir === 'up' ? 'left' : 'right';
            return dir === 'left' ? 'top' : 'bottom';
        }

        /** 城墙只能从唯一的长边正面（无垛口侧）进入/离开；整条长边任意墙格，短边端头与背面不可。 */
        _wallEntries(structure) {
            if (!structure || structure.type !== 'wall') return [];
            const cells = Array.isArray(structure.cells) ? structure.cells.slice() : [];
            if (!cells.length) return [];
            const minR = Math.min(...cells.map(c => c.row)), maxR = Math.max(...cells.map(c => c.row));
            const minC = Math.min(...cells.map(c => c.col)), maxC = Math.max(...cells.map(c => c.col));
            const out = [];
            const side = this._wallEntrySide(structure);
            if (minC === maxC) {
                const wallCol = side === 'left' ? minC : maxC;
                const outsideCol = side === 'left' ? wallCol - 1 : wallCol + 1;
                for (let r = minR; r <= maxR; r++) {
                    out.push({ side, cell: { row: r, col: wallCol }, outside: { row: r, col: outsideCol } });
                }
            } else {
                const wallRow = side === 'top' ? minR : maxR;
                const outsideRow = side === 'top' ? wallRow - 1 : wallRow + 1;
                for (let c = minC; c <= maxC; c++) {
                    out.push({ side, cell: { row: wallRow, col: c }, outside: { row: outsideRow, col: c } });
                }
            }
            return out;
        }
        _wallEntry(structure) { return this._wallEntries(structure)[0] || null; }

        // ───────────────────────── 放置 ─────────────────────────

        _validatePlacement(kind, player, row, col, direction) {
            const pid = Number(player) === 2 ? 2 : 1;
            if (!['banner', 'wall', 'arrow_tower', 'campfire'].includes(kind)) {
                return { ok: false, reason: 'bad_item', message: '未知建筑类型' };
            }
            if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) {
                return { ok: false, reason: 'not_preparation', message: '准备阶段已结束，无法放置建筑' };
            }
            const dir = direction || DEFAULT_DIRECTION[kind] || 'right';
            const cells = this._cellsFor(kind, Number(row), Number(col), dir);
            for (const c of cells) {
                if (!this._inBounds(c.row, c.col)) return { ok: false, reason: 'out_of_bounds', message: '建筑超出地图边界' };
            }
            // 半区规则与 game.placePiece 一致：P1 左半、P2 右半（按所有占格检查）
            if (this.game.gameMode === 'deployment') {
                const mid = this._midCol();
                for (const c of cells) {
                    if ((pid === 1 && c.col >= mid) || (pid === 2 && c.col < mid)) {
                        return { ok: false, reason: 'out_of_zone', message: '只能把建筑放在己方半场' };
                    }
                }
            }
            // 地形：不可放在水中
            for (const c of cells) {
                let cd = null;
                try {
                    cd = this.game.gridManager && this.game.gridManager.getCellData
                        ? this.game.gridManager.getCellData(c.row, c.col) : null;
                } catch (_) { cd = null; }
                if (cd && cd.terrainType === 'water') return { ok: false, reason: 'water', message: '不能建在水域上' };
                if (this.isCellBlockedForPlacement(c.row, c.col)) {
                    return { ok: false, reason: 'occupied', message: '目标格已被占用' };
                }
            }
            if (kind === 'banner') {
                if (this.getBanner(pid)) return { ok: false, reason: 'banner_exists', message: '每方只能放置一面军旗' };
            }
            const cost = this.getCost(kind);
            if (cost > 0) {
                const gold = this.game.playerManager && typeof this.game.playerManager.getGold === 'function'
                    ? this.game.playerManager.getGold(pid) : 0;
                if (gold < cost) return { ok: false, reason: 'not_enough_gold', message: `金币不足（需要 ${cost} 金币）` };
            }
            return { ok: true, pid, dir, cells, cost };
        }

        _place(kind, player, row, col, direction, opts) {
            const opts2 = opts || {};
            const check = this._validatePlacement(kind, player, row, col, direction);
            if (!check.ok) return check;
            const pid = check.pid;
            const cost = check.cost;
            if (cost > 0 && !opts2.skipCost && !opts2.silent) {
                if (!this.game.playerManager || typeof this.game.playerManager.consumeGold !== 'function' ||
                    !this.game.playerManager.consumeGold(pid, cost)) {
                    return { ok: false, reason: 'not_enough_gold', message: `金币不足（需要 ${cost} 金币）` };
                }
            }
            // 篝火沿用既有 StructureManager（视野/存档/渲染），不占 grid
            if (kind === 'campfire') {
                let camp = null;
                try {
                    if (this.game.structureManager && this.game.structureManager.createCampfire) {
                        camp = this.game.structureManager.createCampfire(pid, Number(row), Number(col));
                    }
                } catch (err) {
                    camp = null;
                }
                if (!camp) {
                    if (cost > 0 && !opts2.skipCost && !opts2.silent) {
                        try { this.game.playerManager.refundGold(pid, cost); } catch (_) { /* ignore */ }
                    }
                    return { ok: false, reason: 'rejected', message: '无法在此放置篝火' };
                }
                camp._fortKind = 'campfire';
                camp.cost = cost;
                if (!this.game.isServerMode) { try { if (typeof wpAudioCue === 'function') wpAudioCue('building_place'); } catch (_) {} }
                return { ok: true, structure: camp, cost };
            }

            const id = `${kind}_${pid}_${Date.now().toString(36)}_${++this._seq}`;
            const s = {
                id, type: kind, player: pid,
                row: Number(row), col: Number(col),
                direction: check.dir,
                cells: check.cells.map(c => ({ row: c.row, col: c.col })),
                health: this.getHealth(kind), maxHealth: this.getHealth(kind),
                cost: this.getCost(kind), isStructure: true,
                isDead: false, armor: null, isBanner: kind === 'banner',
                occupiedCells: check.cells.map(c => ({ row: c.row, col: c.col })),
                createdAt: Date.now()
            };
            this.structures.set(id, s);
            for (const c of s.cells) {
                this.cellStruct.set(this._cellKey(c.row, c.col), s);
                // 初始放占位对象（可站立结构在单位进入时替换）
                if (!this.game.grid[c.row]) this.game.grid[c.row] = [];
                this.game.grid[c.row][c.col] = s;
            }
            if (!this.game.isServerMode) this.renderStructure(s);
            if (!this.game.isServerMode) { try { if (typeof wpAudioCue === 'function') wpAudioCue(kind === 'banner' ? 'banner_plant' : 'building_place'); } catch (_) {} }
            return { ok: true, structure: s, cost };
        }

        placeDeploymentBuilding(id, row, col, playerId, direction) {
            const kind = String(id || '');
            const res = this._place(kind, Number(playerId) === 2 ? 2 : 1, Number(row), Number(col), direction);
            if (!res.ok) return res;
            this.syncUnitAuras();
            return res;
        }

        /**
         * 在线权威：按服务端下发的结构快照在本地重建（不扣金币/不做半区校验，服务端已校验）。
         * 支持同一结构 id 幂等（本地自己已预测或事件重放时不重复建）。
         */
        applyRemotePlacement(data) {
            if (!data || !data.type) return null;
            if (data.type === 'campfire') {
                try {
                    const sm = this.game.structureManager;
                    if (sm && sm.createCampfire && !sm.getCampfireAt(data.row, data.col)) {
                        const c = sm.createCampfire(Number(data.player) === 2 ? 2 : 1, Number(data.row), Number(data.col));
                        if (c && data.id) c.id = data.id;
                        return c;
                    }
                } catch (_) { /* ignore */ }
                return null;
            }
            if (!['banner', 'wall', 'arrow_tower'].includes(data.type)) return null;
            if (data.id && this.structures.has(data.id)) return this.structures.get(data.id);
            // 已存在同类型同格结构（本地预测）
            for (const s of this.structures.values()) {
                if (s.type === data.type && Number(s.player) === Number(data.player) &&
                    s.cells.some(c => (data.cells || []).some(d => d.row === c.row && d.col === c.col))) {
                    return s;
                }
            }
            const cells = Array.isArray(data.cells) && data.cells.length
                ? data.cells.map(c => ({ row: Number(c.row), col: Number(c.col) }))
                : this._cellsFor(data.type, Number(data.row), Number(data.col), data.direction);
            const s = {
                id: data.id || `${data.type}_${data.player}_${Date.now().toString(36)}_${++this._seq}`,
                type: data.type, player: Number(data.player) === 2 ? 2 : 1,
                row: Number(data.row), col: Number(data.col), direction: data.direction || DEFAULT_DIRECTION[data.type],
                cells, health: Number(data.health != null ? data.health : this.getHealth(data.type)),
                maxHealth: Number(data.maxHealth || this.getHealth(data.type)),
                cost: Number(data.cost || 0), isStructure: true, isDead: false, armor: null,
                isBanner: data.type === 'banner', occupiedCells: cells.map(c => ({ row: c.row, col: c.col }))
            };
            this.structures.set(s.id, s);
            for (const c of s.cells) {
                this.cellStruct.set(this._cellKey(c.row, c.col), s);
                // 仅在目标格无单位时放占位对象
                const cur = this.game.grid[c.row] && this.game.grid[c.row][c.col];
                if (!cur || cur.isDead) this.game.grid[c.row][c.col] = s;
            }
            if (!this.game.isServerMode) this.renderStructure(s);
            this.syncUnitAuras();
            this.syncSentinels();
            return s;
        }

        // 独立 API：成功返回结构对象；失败返回 null（供旧调用方/测试）
        placeBanner(player, row, col, direction) {
            const d = direction === 'vertical' || direction === 'down' || direction === 'up' ? 'vertical' : 'horizontal';
            const r = this._place('banner', player, row, col, d);
            if (r.ok) this.syncUnitAuras();
            return r.ok ? r.structure : null;
        }
        placeWall(player, row, col, direction) {
            const r = this._place('wall', player, row, col, direction || 'right');
            if (r.ok) this.syncUnitAuras();
            return r.ok ? r.structure : null;
        }
        placeArrowTower(player, row, col) {
            const r = this._place('arrow_tower', player, row, col, 'right');
            if (r.ok) this.syncUnitAuras();
            return r.ok ? r.structure : null;
        }
        placeCampfire(player, row, col) {
            const r = this._place('campfire', player, row, col, 'right');
            if (r.ok) this.syncUnitAuras();
            return r.ok ? r.structure : null;
        }

        // ───────────────────────── 销毁 / 受伤 ─────────────────────────

        removeStructure(structureOrId, opts) {
            const s = typeof structureOrId === 'string' ? this.structures.get(structureOrId) : structureOrId;
            if (!s) return false;
            const id = s.id || (structureOrId && structureOrId.id);
            // 若对象在 structures 内（banner/wall/tower）
            const real = this.structures.get(id) || s;
            if (this.structures.has(id)) {
                this.structures.delete(id);
                for (const c of real.cells || []) {
                    const key = this._cellKey(c.row, c.col);
                    if (this.cellStruct.get(key) === real) this.cellStruct.delete(key);
                    if (this.game.grid[c.row] && this.game.grid[c.row][c.col] === real) this.game.grid[c.row][c.col] = null;
                }
                real.isDestroyed = true; real.health = 0;
                // 站在其上的单位：保留在原格（墙/塔碎了，人仍在格上），仅解绑
                for (const [pid, info] of Array.from(this.unitOn.entries())) {
                    if (info.structureId === id) this.unitOn.delete(pid);
                }
                if (real.type === 'banner') {
                    real.isDestroyed = true;
                    this.bannerDestroyed[Number(real.player)] = true;
                    // 军旗被摧毁即判负：任何伤害来源（攻击/卡牌/脚本）都立即走统一胜负检查
                    if (!this.game.isPreparationPhase && typeof this.game.checkGameEnd === 'function') {
                        try { this.game.checkGameEnd(); } catch (_) { /* ignore */ }
                    }
                }
                if (!this.game.isServerMode) this.removeStructureElement(real);
                this.syncUnitAuras();
            }
            return true;
        }

        damageStructure(structure, damage, attacker) {
            const s = structure && this.structures.get(structure.id) ? this.structures.get(structure.id) : structure;
            if (!s || s.isDestroyed) return { ok: false, damage: 0, killed: false };
            const dmg = Math.max(0, Math.round(Number(damage) || 0));
            if (dmg <= 0) return { ok: true, damage: 0, killed: false };
            s.health = Math.max(0, (Number(s.health) || 0) - dmg);
            if (!this.game.isServerMode) this.updateStructureHealth(s);
            if (s.health <= 0) {
                this.removeStructure(s);
                return { ok: true, damage: dmg, killed: true, structure: s };
            }
            return { ok: true, damage: dmg, killed: false, structure: s };
        }

        isBannerDestroyed(player) { return !!this.bannerDestroyed[Number(player)]; }

        removeDeploymentBuilding(structureOrId) {
            const s = typeof structureOrId === 'string' ? this.structures.get(structureOrId) : structureOrId;
            if (!s) return false;
            if (s.type === 'campfire') {
                try {
                    if (this.game.structureManager && this.game.structureManager.removeCampfire) {
                        return !!this.game.structureManager.removeCampfire(s.id);
                    }
                } catch (_) { /* ignore */ }
                return false;
            }
            return this.removeStructure(s);
        }

        // ───────────────────────── 移动/站墙/塔 ─────────────────────────

        isWalkableStructureAt(row, col) {
            const s = this.cellStruct.get(this._cellKey(row, col)) || null;
            return !!(s && this.isWalkableKind(s.type));
        }

        isUnitOnStructure(piece) {
            return !!(piece && this.unitOn.has(piece.id));
        }

        /** 单位当前所在结构（用于 UI/特效） */
        getStructureUnderUnit(piece) {
            if (!piece) return null;
            const info = this.unitOn.get(piece.id);
            return info ? this.structures.get(info.structureId) || null : null;
        }

        /** 单步移动：目标格若是结构/从结构离开时是否允许（不含普通格子占用判断） */
        canUnitMove(piece, fromRow, fromCol, toRow, toCol) {
            if (!piece || piece.isStructure) return false;
            // 多格单位不能站墙/塔
            if (Array.isArray(piece.occupiedCells) && piece.occupiedCells.length > 1) {
                return !this.isWalkableStructureAt(toRow, toCol) && !this.unitOn.has(piece.id);
            }
            const cur = this.unitOn.get(piece.id) || null;
            const targetStruct = this.cellStruct.get(this._cellKey(toRow, toCol)) || null;
            if (cur && !targetStruct) {
                // 离开结构：城墙只能从入口端离开；箭塔任意相邻格可离开
                const st = this.structures.get(cur.structureId);
                if (!st) return true;
                if (st.type === 'wall') {
                    return this._wallEntries(st).some(entry => entry.cell.row === fromRow && entry.cell.col === fromCol && entry.outside.row === toRow && entry.outside.col === toCol);
                }
                return true; // arrow_tower
            }
            if (targetStruct) {
                if (!this.isWalkableKind(targetStruct.type)) return false;
                if (cur) {
                    if (cur.structureId === targetStruct.id) return true; // 沿同一结构移动
                    return false; // 不能从结构直接跨到另一个结构
                }
                // 从地面进入：城墙只能从入口外侧进入入口端格；箭塔任意相邻（含斜向）可登塔
                if (targetStruct.type === 'wall') {
                    return this._wallEntries(targetStruct).some(entry => entry.outside.row === fromRow && entry.outside.col === fromCol && entry.cell.row === toRow && entry.cell.col === toCol);
                }
                if (targetStruct.type === 'arrow_tower') {
                    return Math.max(Math.abs(toRow - fromRow), Math.abs(toCol - fromCol)) === 1;
                }
                return false;
            }
            return true;
        }

        /** 批量移动预检：单格单位按单步规则校验登塔/离塔/沿墙；多格单位不参与结构批量移动 */
        canBatchMove(piece, fromRow, fromCol, toRow, toCol) {
            if (!piece) return true;
            const multiCell = Array.isArray(piece.occupiedCells) && piece.occupiedCells.length > 1;
            const onStructure = this.unitOn.has(piece.id) || this.isWalkableStructureAt(fromRow, fromCol);
            const targetStructure = this.cellStruct.has(this._cellKey(toRow, toCol));
            if (!onStructure && !targetStructure) return true;
            // 多格单位仍不能参与结构批量移动；单格单位按与单步完全相同的规则校验登塔/离塔。
            if (multiCell) return false;
            return this.canUnitMove(piece, fromRow, fromCol, toRow, toCol);
        }

        /** 移动成功后的占位交换：离开旧结构格恢复占位对象；进入新结构格记录 unitOn */
        onUnitMoved(piece, fromRow, fromCol, toRow, toCol) {
            if (!piece || piece.isStructure) return;
            const prev = this.unitOn.get(piece.id) || null;
            if (prev && !(prev.row === toRow && prev.col === toCol)) {
                this.unitOn.delete(piece.id);
                const prevStruct = this.structures.get(prev.structureId);
                if (prevStruct && !prevStruct.isDestroyed &&
                    this.game.grid[prev.row] && this.game.grid[prev.row][prev.col] === null) {
                    this.game.grid[prev.row][prev.col] = prevStruct;
                }
            }
            const target = this.cellStruct.get(this._cellKey(toRow, toCol)) || null;
            if (target && this.isWalkableKind(target.type) && this.game.grid[toRow] && this.game.grid[toRow][toCol] === piece) {
                this.unitOn.set(piece.id, { structureId: target.id, row: toRow, col: toCol });
            }
            this.syncUnitAuras();
        }

        /** 强制位移/传送等的结构守卫：正站在结构或目标是结构时一律拒绝（由调用方走普通移动） */
        blocksForcedMove(piece, toRow, toCol) {
            if (!piece) return false;
            if (this.unitOn.has(piece.id)) return true;
            if (this.cellStruct.has(this._cellKey(toRow, toCol))) return true;
            return false;
        }

        // ───────────────────────── 箭塔光环 / 占位修复 ─────────────────────────

        syncUnitAuras() {
            const sm = this.game.statusManager;
            const pieces = [];
            try {
                if (this.game.unitRegistry && this.game.unitRegistry.getAll) pieces.push(...this.game.unitRegistry.getAll());
                else if (Array.isArray(this.game.pieces)) pieces.push(...this.game.pieces);
            } catch (_) { /* ignore */ }
            const seen = new Set();
            for (const u of pieces) {
                if (!u || u.isStructure || u.isDead || seen.has(u.id)) continue;
                seen.add(u.id);
                const info = this.unitOn.get(u.id);
                const st = info ? this.structures.get(info.structureId) : null;
                const onTower = !!(st && st.type === 'arrow_tower');
                if (onTower) {
                    if (!u._fortTowerBuff) {
                        u._fortBaseHeight = (typeof u.height === 'number') ? u.height : 0;
                        u._fortTowerBuff = true;
                    }
                    // 以当前塔格地形高度为基底重算，旧档/重载不会在已保存的塔上高度上继续叠加。
                    let baseHeight = (typeof u._fortBaseHeight === 'number') ? u._fortBaseHeight : 0;
                    try {
                        const cell = this.game.gridManager && typeof this.game.gridManager.getCellData === 'function'
                            ? this.game.gridManager.getCellData(u.row, u.col) : null;
                        if (cell && typeof cell.height === 'number') baseHeight = cell.height;
                    } catch (_) { /* 无地形时退回记录基底 */ }
                    u._fortBaseHeight = baseHeight;
                    u.height = baseHeight + 2;
                    if (sm && typeof sm.addStatus === 'function' && !sm.hasStatus(u, 'flexible_shot')) {
                        sm.addStatus(u, 'flexible_shot', this._towerStatusValue);
                    }
                } else if (u._fortTowerBuff) {
                    u.height = u._fortBaseHeight || 0;
                    delete u._fortTowerBuff;
                    if (sm && typeof sm.removeStatus === 'function' && sm.hasStatus(u, 'flexible_shot')) {
                        sm.removeStatus(u, 'flexible_shot');
                    }
                }
            }
            // 清理已离场/已死单位的 unitOn（其结构格占位由 syncSentinels 修复）
            for (const id of Array.from(this.unitOn.keys())) {
                const u = this._unitById(id);
                if (!u || u.isDead) this.unitOn.delete(id);
            }
        }

        _unitById(id) {
            try {
                if (this.game.unitRegistry && this.game.unitRegistry.getById) return this.game.unitRegistry.getById(id);
                return (this.game.pieces || []).find(p => p.id === id) || null;
            } catch (_) { return null; }
        }

        /** 修复结构占位：空/死单位格恢复占位；单位站格的记录补全 unitOn */
        syncSentinels() {
            for (const s of this.structures.values()) {
                if (s.isDestroyed) continue;
                for (const c of s.cells || []) {
                    const cur = this.game.grid[c.row] && this.game.grid[c.row][c.col];
                    if (cur === s) continue;
                    if (!cur || cur.isDead) {
                        // 该格应为占位
                        const stillThere = this.unitOn.get(cur && cur.id);
                        if (cur && !cur.isDead) continue;
                        this.unitOn.delete(cur && cur.id);
                        this.game.grid[c.row][c.col] = s;
                    } else if (cur && !cur.isStructure) {
                        // 单位站在结构上：补 unitOn
                        this.unitOn.set(cur.id, { structureId: s.id, row: c.row, col: c.col });
                    }
                }
            }
            // 清理指向不存在结构的 unitOn
            for (const [id, info] of Array.from(this.unitOn.entries())) {
                const st = this.structures.get(info.structureId);
                if (!st || st.isDestroyed) this.unitOn.delete(id);
            }
            this.syncUnitAuras();
        }

        _rebuildUnitOnFromGrid() {
            this.unitOn.clear();
            for (const s of this.structures.values()) {
                if (!this.isWalkableKind(s.type)) continue;
                for (const c of s.cells || []) {
                    const cur = this.game.grid[c.row] && this.game.grid[c.row][c.col];
                    if (cur && !cur.isStructure && !cur.isDead) {
                        this.unitOn.set(cur.id, { structureId: s.id, row: c.row, col: c.col });
                    }
                }
            }
        }

        // ───────────────────────── 渲染（纯 DOM，可无 DOM 环境安全跳过） ─────────────────────────

        _layers() {
            if (typeof document === 'undefined') return null;
            const layer = document.getElementById('pieces-layer');
            if (!layer) return null;
            return layer;
        }

        _cellSize() {
            try {
                if (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.GRID) {
                    return { size: GAME_CONFIG.GRID.CELL_SIZE || 30, gap: GAME_CONFIG.GRID.GAP != null ? GAME_CONFIG.GRID.GAP : 2 };
                }
            } catch (_) { /* ignore */ }
            return { size: 30, gap: 2 };
        }

        renderStructure(s) {
            const layer = this._layers();
            if (!layer || !s || s.type === 'campfire') return;
            const { size, gap } = this._cellSize();
            const pitch = size + gap;
            const rows = s.cells.map(c => c.row), cols = s.cells.map(c => c.col);
            const minR = Math.min(...rows), maxR = Math.max(...rows), minC = Math.min(...cols), maxC = Math.max(...cols);
            let el = document.getElementById('fort-' + s.id);
            if (!el) {
                el = document.createElement('div');
                el.id = 'fort-' + s.id;
                el.className = `fortification fort-${s.type} player${s.player}`;
                el.style.position = 'absolute';
                el.style.pointerEvents = 'none';
                el.style.zIndex = '4';
                layer.appendChild(el);
            }
            el.style.left = (minC * pitch) + 'px';
            el.style.top = (minR * pitch) + 'px';
            el.style.width = ((maxC - minC + 1) * pitch - gap) + 'px';
            el.style.height = ((maxR - minR + 1) * pitch - gap) + 'px';
            let img = '';
            if (s.type === 'banner') {
                const vert = s.direction === 'vertical' || s.direction === 'down' || s.direction === 'up';
                img = `images/structures/banner_${vert ? 'vertical' : 'horizontal'}_p${s.player}.png`;
            } else if (s.type === 'wall') {
                const vert = s.direction === 'down' || s.direction === 'up';
                img = `images/structures/wall_${vert ? 'vertical' : 'horizontal'}.png`;
            } else if (s.type === 'arrow_tower') {
                img = 'images/structures/arrow_tower.png';
            }
            const entries = s.type === 'wall' ? this._wallEntries(s) : [];
            const sides = Array.from(new Set(entries.map(e => e.side)));
            const entryHtml = sides.map(side => `<span class="fort-entry fort-entry-${side}" title="无垛口长边可进入/离开（整面任意墙格）">⇥</span>`).join('');
            // 底图横向垛口在上 / 纵向垛口在左；left 与 up 翻转画面，使无垛口的可通行侧与入口规则一致。
            const wallFlip = s.type === 'wall' ? (s.direction === 'left' ? ' scaleY(-1)' : (s.direction === 'up' ? ' scaleX(-1)' : '')) : '';
            el.innerHTML = `<img class="fort-img" src="${img}" alt="${s.type}" draggable="false"${wallFlip ? ` style="transform:${wallFlip.trim()}"` : ''}>${entryHtml}` +
                `<div class="fort-hp" title="HP"><div class="fort-hp-fill" style="width:${Math.max(0, Math.min(100, s.health / s.maxHealth * 100))}%"></div></div>`;
            el.dataset.hp = String(s.health);
            el.dataset.maxHp = String(s.maxHealth);
            this.updateStructureHealth(s);
        }

        updateStructureHealth(s) {
            if (!s) return;
            const el = typeof document !== 'undefined' ? document.getElementById('fort-' + s.id) : null;
            if (!el) return;
            const fill = el.querySelector('.fort-hp-fill');
            const pct = Math.max(0, Math.min(100, (Number(s.health) || 0) / (Number(s.maxHealth) || 1) * 100));
            if (fill) fill.style.width = pct + '%';
            el.dataset.hp = String(s.health);
            el.classList.toggle('fort-low', pct <= 34);
        }

        removeStructureElement(s) {
            if (typeof document === 'undefined' || !s) return;
            const el = document.getElementById('fort-' + s.id);
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }

        refreshVisuals() {
            if (typeof document === 'undefined') return;
            for (const s of this.structures.values()) this.renderStructure(s);
        }

        renderAll() { this.refreshVisuals(); }

        clearAll(opts) {
            const opts2 = opts || {};
            for (const s of Array.from(this.structures.values())) {
                for (const c of s.cells || []) {
                    if (this.game.grid[c.row] && this.game.grid[c.row][c.col] === s) this.game.grid[c.row][c.col] = null;
                }
                if (!this.game.isServerMode) this.removeStructureElement(s);
            }
            this.structures.clear();
            this.cellStruct.clear();
            this.unitOn.clear();
            this.bannerDestroyed = { 1: false, 2: false };
            if (!opts2.keepCampfires) { /* campfires belong to structureManager */ }
        }

        // ───────────────────────── 存档 ─────────────────────────

        getSaveData() {
            const list = [];
            for (const s of this.structures.values()) {
                if (s.isDestroyed || Number(s.health) <= 0) continue;
                list.push({
                    id: s.id, type: s.type, player: s.player, row: s.row, col: s.col, direction: s.direction,
                    health: s.health, maxHealth: s.maxHealth, cost: s.cost || 0,
                    cells: (s.cells || []).map(c => ({ row: c.row, col: c.col }))
                });
            }
            return { structures: list, bannerDestroyed: { ...this.bannerDestroyed } };
        }

        applySaveData(data) {
            this.clearAll();
            if (!data || typeof data !== 'object') return;
            this.bannerDestroyed = { 1: !!(data.bannerDestroyed && data.bannerDestroyed[1]), 2: !!(data.bannerDestroyed && data.bannerDestroyed[2]) };
            for (const raw of (data.structures || [])) {
                if (!raw || !['banner', 'wall', 'arrow_tower'].includes(raw.type)) continue;
                if (raw.isDestroyed || Number(raw.health) <= 0) continue;
                const s = {
                    id: raw.id || `${raw.type}_${raw.player}_${++this._seq}`,
                    type: raw.type, player: Number(raw.player) === 2 ? 2 : 1,
                    row: Number(raw.row), col: Number(raw.col), direction: raw.direction || DEFAULT_DIRECTION[raw.type],
                    cells: Array.isArray(raw.cells) ? raw.cells.map(c => ({ row: Number(c.row), col: Number(c.col) })) : [],
                    health: Number(raw.health != null ? raw.health : this.getHealth(raw.type)),
                    maxHealth: Number(raw.maxHealth || this.getHealth(raw.type)),
                    cost: Number(raw.cost || 0), isStructure: true, isDead: false, armor: null,
                    isBanner: raw.type === 'banner', occupiedCells: []
                };
                s.occupiedCells = s.cells.map(c => ({ row: c.row, col: c.col }));
                this.structures.set(s.id, s);
                for (const c of s.cells) this.cellStruct.set(this._cellKey(c.row, c.col), s);
            }
            this._rebuildUnitOnFromGrid();
            this.syncSentinels();
            this.refreshVisuals();
            this.syncUnitAuras();
        }
    }

    root.FortificationManager = FortificationManager;
    if (typeof module !== 'undefined' && module.exports) module.exports = FortificationManager;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
