// 从 data/data_loader.js 加载的 JSON 数据读取（含数据→getPositions 函数重建）
// fallback：若 JSON 加载失败使用空对象
var AI_FORMATIONS = window.AI_FORMATIONS || {
            SPEARMAN_WEDGE: {
                id: 'spearman_wedge', units: ['spearman', 'spearman', 'spearman'],
                cost: 21, line: 'front', minCount: 1, variantCount: 4,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar - 1, c: ac, u: 'spearman' }, { r: ar + 1, c: ac, u: 'spearman' }, { r: ar, c: ac + 1, u: 'spearman' }];
                    if (v === 1) return [{ r: ar - 1, c: ac, u: 'spearman' }, { r: ar + 1, c: ac, u: 'spearman' }, { r: ar, c: ac - 1, u: 'spearman' }];
                    if (v === 2) return [{ r: ar, c: ac - 1, u: 'spearman' }, { r: ar, c: ac + 1, u: 'spearman' }, { r: ar - 1, c: ac, u: 'spearman' }];
                    return [{ r: ar, c: ac - 1, u: 'spearman' }, { r: ar, c: ac + 1, u: 'spearman' }, { r: ar + 1, c: ac, u: 'spearman' }];
                }
            },
            SHIELD_WALL: {
                id: 'shield_wall', units: ['shield_bearer', 'shield_bearer', 'shield_bearer'],
                cost: 36, line: 'front', minCount: 1, variantCount: 2,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar, c: ac, u: 'shield_bearer' }, { r: ar, c: ac + 1, u: 'shield_bearer' }, { r: ar, c: ac + 2, u: 'shield_bearer' }];
                    return [{ r: ar, c: ac, u: 'shield_bearer' }, { r: ar + 1, c: ac, u: 'shield_bearer' }, { r: ar + 2, c: ac, u: 'shield_bearer' }];
                }
            },
            SPEARMAN_TRADITIONAL: {
                id: 'spearman_traditional', units: ['spearman', 'spearman'],
                cost: 14, line: 'front', minCount: 2, variantCount: 2,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar, c: ac, u: 'spearman' }, { r: ar + 1, c: ac + 1, u: 'spearman' }];
                    return [{ r: ar, c: ac, u: 'spearman' }, { r: ar + 1, c: ac - 1, u: 'spearman' }];
                }
            },
            SWORD_TRADITIONAL: {
                id: 'sword_traditional', units: ['sword_warrior', 'sword_warrior'],
                cost: 12, line: 'mid', minCount: 2, variantCount: 2,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar, c: ac, u: 'sword_warrior' }, { r: ar + 1, c: ac + 1, u: 'sword_warrior' }];
                    return [{ r: ar, c: ac, u: 'sword_warrior' }, { r: ar + 1, c: ac - 1, u: 'sword_warrior' }];
                }
            },
            KNIGHT_CHARGE: {
                id: 'knight_charge', units: ['knight', 'knight_apprentice', 'knight_apprentice'],
                cost: 52, line: 'mid', minCount: 1, variantCount: 2,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar, c: ac, u: 'knight' }, { r: ar + 1, c: ac - 1, u: 'knight_apprentice' }, { r: ar + 1, c: ac + 1, u: 'knight_apprentice' }];
                    return [{ r: ar, c: ac, u: 'knight' }, { r: ar - 1, c: ac - 1, u: 'knight_apprentice' }, { r: ar - 1, c: ac + 1, u: 'knight_apprentice' }];
                }
            },
            ARCHER_SNAKE: {
                id: 'archer_snake', units: ['archer', 'archer', 'archer'],
                cost: 18, line: 'back', minCount: 1, variantCount: 2,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar, c: ac, u: 'archer' }, { r: ar, c: ac + 1, u: 'archer' }, { r: ar, c: ac + 2, u: 'archer' }];
                    return [{ r: ar, c: ac, u: 'archer' }, { r: ar + 1, c: ac, u: 'archer' }, { r: ar + 2, c: ac, u: 'archer' }];
                }
            },
            CROSSBOW_SNAKE: {
                id: 'crossbow_snake', units: ['crossbowman', 'crossbowman', 'crossbowman'],
                cost: 18, line: 'back', minCount: 1, variantCount: 2,
                getPositions: (ar, ac, v) => {
                    if (v === 0) return [{ r: ar, c: ac, u: 'crossbowman' }, { r: ar, c: ac + 1, u: 'crossbowman' }, { r: ar, c: ac + 2, u: 'crossbowman' }];
                    return [{ r: ar, c: ac, u: 'crossbowman' }, { r: ar + 1, c: ac, u: 'crossbowman' }, { r: ar + 2, c: ac, u: 'crossbowman' }];
                }
            }
        };

class AIDeploymentManager {
    constructor(game) {
        this.game = game;
        this.gridManager = game.gridManager;
        this.buildingManager = game.buildingManager;
    }

    executeDeployment() {
        // 布阵是通过 300ms 定时器排队的：玩家可能在它执行前就跳过/结束布阵，
        // 这时不能再放兵，更不能改 currentPlayerId（否则战斗中途被改成 AI 玩家）
        if (!this.game.isPreparationPhase) return;
        // 支持 AI vs AI：从 preparationPhasePlayer 获取当前玩家
        const playerId = this.game.preparationPhasePlayer || 2;
        this.playerId = playerId;
        // 选卡系统：AI 也只能部署自己 loadout 里的单位（legacy 无 loadout → 全量）
        this._initLoadoutFilter(playerId);
        const gold = this.game.playerManager.getGold(playerId);
        // // (console.log removed)

        this.deploymentZone = this._buildZone();
        this.fmPlaced = [];

        this._executeFormationPlan(gold, playerId);
        // 3.0 大更新：AI 也会放置军旗与已选建筑（免费军旗必放；建筑按 loadout）
        try { this._placeFortifications(playerId); } catch (_) { /* 建筑放置失败不阻断 AI 布阵 */ }

        const unitCount = this.game.unitRegistry ? this.game.unitRegistry.getByPlayer(playerId).length : this.game.pieces.filter(p => p.player === playerId && !p.isDead).length;
        // // (console.log removed)
        this.autoSkipPreparation(playerId);
    }

    /* ─── 选卡系统：只从 AI 的 loadout 里选兵布阵 ─── */

    _loadoutApi() {
        try { if (typeof window !== 'undefined' && window.DeploymentLoadout) return window.DeploymentLoadout; } catch (_) { /* ignore */ }
        try { if (typeof DeploymentLoadout !== 'undefined' && DeploymentLoadout) return DeploymentLoadout; } catch (_) { /* ignore */ }
        return null;
    }

    _initLoadoutFilter(playerId) {
        const all = new Set((this.buildingManager.deploymentUnits || []).map(u => u.id));
        let loadout = null;
        const dl = this._loadoutApi();
        try { if (dl) loadout = dl.getLoadout(this.game, playerId); } catch (_) { loadout = null; }
        if (loadout && !loadout.legacy && Array.isArray(loadout.units)) {
            this.allowedUnits = new Set(loadout.units.filter(id => all.has(id)));
            this.allowedBuildings = new Set(Array.isArray(loadout.buildings) ? loadout.buildings : []);
            this.loadoutApplied = true;
        } else {
            this.allowedUnits = all;
            this.allowedBuildings = new Set(['campfire', 'wall', 'arrow_tower']);
            this.loadoutApplied = false;
        }
    }

    /**
     * 3.0：AI 的开局建筑。军旗免费必放（退到己方后方找 3 格空位）；已选建筑在后方/前沿各尝试放 1 个。
     * 不改变既有 AI 部队/阵型逻辑；金币不足或没有位置时静默跳过。
     */
    _placeFortifications(playerId) {
        const fm = this.game.fortificationManager;
        const bm = this.game.buildingManager;
        if (!fm || typeof fm.placeDeploymentBuilding !== 'function') return;
        const zone = this.deploymentZone || this._buildZone();
        const midCol = Math.floor(this.game.gridSizeX / 2);
        const rowMid = this.game.gridSizeY / 2;
        const anchors = (zone || []).slice().sort((a, b) => {
            const ca = playerId === 1 ? a.col : -a.col;
            const cb = playerId === 1 ? b.col : -b.col;
            if (ca !== cb) return ca - cb;
            return Math.abs(a.row - rowMid) - Math.abs(b.row - rowMid);
        });
        const tryPlace = (id, dirs, limit) => {
            let placed = 0;
            for (const dir of dirs) {
                for (const cell of anchors) {
                    const r = Number(cell.row), c = Number(cell.col);
                    if (r == null || c == null) continue;
                    const res = fm.placeDeploymentBuilding(id, r, c, playerId, dir);
                    if (res && res.ok) { placed++; break; }
                }
                if (placed >= limit) break;
            }
            return placed;
        };
        // 军旗：优先横向/纵向，退到己方后方；若已存在（外部已放）则跳过
        if (!fm.getBanner(playerId)) tryPlace('banner', ['horizontal', 'vertical'], 1);
        const allowed = this.allowedBuildings instanceof Set ? this.allowedBuildings : new Set(['campfire', 'wall', 'arrow_tower']);
        if (allowed.has('campfire')) tryPlace('campfire', ['right'], 1);
        if (allowed.has('wall')) tryPlace('wall', playerId === 1 ? ['right', 'down'] : ['left', 'down'], 1);
        if (allowed.has('arrow_tower')) tryPlace('arrow_tower', ['right'], 1);
    }

    _ensureLoadoutFilter() {
        if (this.allowedUnits) return;
        this._initLoadoutFilter(this.playerId || this.game.preparationPhasePlayer || 2);
    }

    _isUnitAllowed(unitId) {
        this._ensureLoadoutFilter();
        return this.allowedUnits.has(unitId);
    }

    _isFormationAllowed(fmDef) {
        if (!fmDef || !Array.isArray(fmDef.units)) return false;
        for (const u of fmDef.units) {
            if (!this._isUnitAllowed(u)) return false;
        }
        return true;
    }

    autoSkipPreparation(playerId) {
        setTimeout(() => {
            if (this.game.isPreparationPhase && this.game.preparationPhasePlayer === playerId) {
                this.game.gameInitManager.skipPreparationPhase();
            }
        }, 500);
    }

    /* ─── 区域分析 ─── */

    _buildZone() {
        const midCol = Math.floor(this.game.gridSizeX / 2);
        const cells = [];
        // AI 对战（P1 也由 AI 操作）时按当前 AI 玩家选半场：P1 左半场、P2 右半场
        const player = this.playerId || this.game.preparationPhasePlayer || 2;
        const cStart = player === 1 ? 0 : midCol;
        const cEnd = player === 1 ? midCol : this.game.gridSizeX;

        // P2：右半场；P1：左半场
        for (let r = 0; r < this.game.gridSizeY; r++) {
            for (let c = cStart; c < cEnd; c++) {
                const cd = this.gridManager.getCellData(r, c);
                if (cd && cd.terrainType !== 'water' && cd.terrainType !== 'mountain') {
                    cells.push({ row: r, col: c, data: cd, key: `${r},${c}` });
                }
            }
        }
        return cells;
    }

    _getLine(col) {
        // P1 在左半场（后方在左、前锋在中线），P2 在右半场：用“距己方后方的深度”统一前线/中段/后排
        const player = this.playerId || this.game.preparationPhasePlayer || 2;
        const depthCol = player === 1 ? (this.game.gridSizeX - 1 - col) : col;
        const b = Math.floor(this.game.gridSizeX * 0.72);
        const f = Math.floor(this.game.gridSizeX * 0.58);
        if (depthCol >= b) return 'back';
        if (depthCol >= f) return 'mid';
        return 'front';
    }

    _countPassableNeighbors(row, col) {
        const dirs = [[-1,0],[1,0],[0,-1],[0,1]];
        let count = 0;
        for (const [dr, dc] of dirs) {
            const nr = row + dr, nc = col + dc;
            if (nr >= 0 && nr < this.game.gridSizeY && nc >= 0 && nc < this.game.gridSizeX) {
                const cd = this.gridManager.getCellData(nr, nc);
                if (cd && cd.terrainType !== 'water' && cd.terrainType !== 'mountain') count++;
            }
        }
        return count;
    }

    _isOpenTerrain(row, col) {
        return this._countPassableNeighbors(row, col) >= 3;
    }

    _isNarrowTerrain(row, col) {
        return this._countPassableNeighbors(row, col) <= 2;
    }

    /* ─── 阵型级布阵引擎 ─── */

    _executeFormationPlan(gold, playerId) {
        this._ensureLoadoutFilter();
        let remaining = gold;
        const MAX_UNITS = 35;

        const totalDeployed = () => {
            let count = 0;
            for (let r = 0; r < this.game.gridSizeY; r++) {
                for (let c = 0; c < this.game.gridSizeX; c++) {
                    const p = this.game.grid[r][c];
                    if (p && !p.isDead && p.player === playerId) count++;
                }
            }
            return count;
        };

        /* 阶段0：必须单兵（象兵/床弩无法组成阵型）—— 从预算中扣减实际花费，
           否则 remaining 失真 → 后续阵型计划按虚假预算放置全部失败 */
        if (remaining >= 100 && totalDeployed() < MAX_UNITS && this._isUnitAllowed('elephant_warrior')) {
            remaining -= this._placeSingles('elephant_warrior', remaining >= 200 ? 2 : 1, 'front');
        }
        if (remaining >= 32 && totalDeployed() < MAX_UNITS && this._isUnitAllowed('ballista')) {
            remaining -= this._placeSingles('ballista', 2, 'back');
        }

        /* 阶段1：计算可用的阵型队列 */
        const plan = [];
        const roll = Math.random();

        /* 选择主力阵型主题 */
        if (remaining >= 130 && roll < 0.35) {
            plan.push({ fm: 'KNIGHT_CHARGE', count: Math.min(Math.floor(remaining / 52), 2), priority: 0 });
        }
        /* 长矛楔形（3 长矛兵一组）：长矛兵是最有性价比的兵种，且楔形是它唯一能攻击的阵型，
           任何地形都部署（隘口地形由 _tryPlaceFormation 额外加分），不再受 hasNarrow 门槛限制 */
        plan.push({ fm: 'SPEARMAN_WEDGE', count: Math.min(Math.floor(remaining / 21), 3), priority: 1 });
        if (plan.length === 0 || roll < 0.6) {
            plan.push({ fm: 'SPEARMAN_TRADITIONAL', count: Math.min(Math.floor(remaining / 14), 4), priority: 2 });
        }
        plan.push({ fm: 'SHIELD_WALL', count: Math.min(Math.floor(remaining / 36), 2), priority: 3 });
        plan.push({ fm: 'SWORD_TRADITIONAL', count: Math.min(Math.floor(remaining / 12), 4), priority: 4 });
        plan.push({ fm: 'ARCHER_SNAKE', count: Math.min(Math.floor(remaining / 18), 3), priority: 5 });
        plan.push({ fm: 'CROSSBOW_SNAKE', count: Math.min(Math.floor(remaining / 18), 2), priority: 6 });

        /* 按优先级排序 */
        plan.sort((a, b) => a.priority - b.priority);

        /* 阶段2：依次尝试放置每个阵型 */
        for (const item of plan) {
            if (totalDeployed() >= MAX_UNITS) break;
            const fmDef = AI_FORMATIONS[item.fm];
            if (!fmDef) continue;
            // 选卡：阵型里有任何一个未选中的单位就整组跳过（不偷放没有的兵）
            if (!this._isFormationAllowed(fmDef)) continue;

            let affordable = Math.min(item.count, Math.floor(remaining / fmDef.cost));
            if (affordable === 0) continue;

            let placed = 0;
            for (let i = 0; i < affordable; i++) {
                if (totalDeployed() + fmDef.units.length > MAX_UNITS) break;
                const result = this._tryPlaceFormation(fmDef);
                if (result) {
                    remaining -= fmDef.cost;
                    placed++;
                    this.fmPlaced.push(fmDef.id);
                } else {
                    break;
                }
            }
            if (placed > 0) {
                // // (console.log removed)
            }
        }

        /* 阶段3：用剩余金币填充单兵 */
        const fillerPool = [
            { id: 'shield_bearer', cost: 12, weight: 5, line: 'front' },
            { id: 'axe_warrior', cost: 10, weight: 6, line: 'mid' },
            { id: 'strongman', cost: 8, weight: 4, line: 'mid' },
            { id: 'spearman', cost: 7, weight: 8, line: 'front' },
            { id: 'sword_warrior', cost: 6, weight: 8, line: 'mid' },
            { id: 'archer', cost: 6, weight: 7, line: 'back' },
            { id: 'crossbowman', cost: 6, weight: 5, line: 'back' }
        ];
        if (remaining >= 32 && this._countDeployedOfType('ballista') < 2) fillerPool.push({ id: 'ballista', cost: 32, weight: 2, line: 'back' });
        if (remaining >= 32 && Math.random() < 0.25) fillerPool.push({ id: 'healer', cost: 32, weight: 2, line: 'back' });

        let iterations = 0;
        while (remaining >= 6 && totalDeployed() < MAX_UNITS && iterations < 40) {
            iterations++;
            const affordable = fillerPool.filter(u => u.cost <= remaining && this._isUnitAllowed(u.id));
            if (affordable.length === 0) break;
            const totalW = affordable.reduce((s, u) => s + u.weight, 0);
            let r = Math.random() * totalW;
            let picked = affordable[0];
            for (const u of affordable) { r -= u.weight; if (r <= 0) { picked = u; break; } }
            if (this._placeSingle(picked.id, picked.line)) {
                remaining -= picked.cost;
            } else {
                affordable.splice(affordable.indexOf(picked), 1);
                if (affordable.length === 0) break;
            }
        }

        /* 补骑士学徒 */
        const knights = this._countDeployedOfType('knight');
        const kapps = this._countDeployedOfType('knight_apprentice');
        if (knights > 0 && kapps < knights * 2 && remaining >= 8 && this._isUnitAllowed('knight_apprentice')) {
            this._placeSingles('knight_apprentice', knights * 2 - kapps, 'mid');
        }

        /* 兜底：选卡里没有任何「阵型核心/填充池」单位时（例如只选了骑士/治疗师/象兵），
           至少把可用且买得起的单位以单兵放上去，避免 AI 空手进战斗。 */
        if (totalDeployed() === 0) {
            const allowedDefs = (this.buildingManager.deploymentUnits || [])
                .filter(d => this._isUnitAllowed(d.id))
                .sort((a, b) => (a.basePrice || 0) - (b.basePrice || 0));
            for (const def of allowedDefs) {
                if (totalDeployed() >= MAX_UNITS) break;
                if ((def.basePrice || 0) > remaining) continue;
                const line = ['archer', 'crossbowman', 'ballista', 'healer'].indexOf(def.id) !== -1 ? 'back' : 'front';
                if (this._placeSingle(def.id, line)) remaining -= (def.basePrice || 0);
            }
        }

        // // (console.log removed)
    }

    _tryPlaceFormation(fmDef) {
        if (!this._isFormationAllowed(fmDef)) return false;
        const variants = fmDef.variantCount || 2;
        const anchors = [];

        for (const cell of this.deploymentZone) {
            if (this.game.grid[cell.row][cell.col] !== null) continue;

            const cellLine = this._getLine(cell.col);
            const targetLine = fmDef.line;

            for (let v = 0; v < variants; v++) {
                const positions = fmDef.getPositions(cell.row, cell.col, v);
                let valid = true;
                for (const p of positions) {
                    if (p.r < 0 || p.r >= this.game.gridSizeY || p.c < 0 || p.c >= this.game.gridSizeX) { valid = false; break; }
                    // 半区校验由 game.placePiece 统一完成
                    const occ = this.game.grid[p.r][p.c];
                    if (occ && !occ.isDead) { valid = false; break; }
                    const cd = this.gridManager.getCellData(p.r, p.c);
                    if (!cd || cd.terrainType === 'water' || cd.terrainType === 'mountain') { valid = false; break; }
                }
                if (!valid) continue;

                let score = 0;

                /* 线路匹配 */
                if (cellLine === targetLine) score += 30;
                else if (targetLine === 'front' && cellLine === 'mid') score += 10;
                else if (targetLine === 'back' && cellLine === 'mid') score += 5;

                /* 地形适配 */
                if (fmDef.id === 'archer_snake' || fmDef.id === 'crossbow_snake' || fmDef.id === 'ballista') {
                    if (cell.data.height >= 1) score += 20;
                }
                if ((fmDef.id === 'spearman_wedge' || fmDef.id === 'shield_wall') && this._isNarrowTerrain(cell.row, cell.col)) {
                    score += 15;
                }

                /* 楔形朝向：缺口方向 = 攻击方向，必须朝向敌方
                   （P2 在右半场朝左，P1 在左半场朝右）；变体 v0~v3 缺口为 左/右/下/上 */
                if (fmDef.id === 'spearman_wedge') {
                    const facingByVariant = ['left', 'right', 'down', 'up'];
                    const wantDir = this.playerId === 2 ? 'left' : 'right';
                    if (facingByVariant[v] === wantDir) score += 45;
                }
                if (fmDef.id === 'knight_charge' && this._isOpenTerrain(cell.row, cell.col)) {
                    score += 15;
                }

                /* 间距 - 检查阵型边界外是否有空隙 */
                const allPositions = [{ r: cell.row, c: cell.col, u: null }, ...positions];
                let tightCount = 0;
                for (const pp of allPositions) {
                    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
                        const nr = pp.r + dr, nc = pp.c + dc;
                        if (allPositions.some(p2 => p2.r === nr && p2.c === nc)) continue;
                        if (this._isOccupiedByAny(nr, nc)) tightCount++;
                    }
                }
                score -= tightCount * 10;

                score += Math.random() * 20;

                anchors.push({ row: cell.row, col: cell.col, variant: v, score, positions });
            }
        }

        if (anchors.length === 0) return false;
        anchors.sort((a, b) => b.score - a.score);
        const best = anchors[0];

        /* 验证金币 */
        const totalCost = this._calcTotalCost(best.positions.map(p => p.u));
        if (totalCost <= 0) return false;

        /* 按顺序放置 */
        for (const pos of best.positions) {
            if (!this._executePlace(pos.u, pos.r, pos.c)) return false;
        }

        this.fmPlaced.push(fmDef.id);
        return true;
    }

    _calcTotalCost(unitTypes) {
        let total = 0;
        for (const u of unitTypes) {
            const def = this.buildingManager.deploymentUnits.find(d => d.id === u);
            if (def) total += def.basePrice;
        }
        return total;
    }

    _placeSingle(unitId, targetLine) {
        // 选卡限制：未在 AI loadout 中的单位一律不部署
        if (!this._isUnitAllowed(unitId)) return false;
        const candidates = [];
        for (const cell of this.deploymentZone) {
            if (this.game.grid[cell.row][cell.col] !== null) continue;
            const cd = this.gridManager.getCellData(cell.row, cell.col);
            if (!cd || cd.terrainType === 'water' || cd.terrainType === 'mountain') continue;
            const cellLine = this._getLine(cell.col);
            let score = 0;
            if (cellLine === targetLine) score += 30;
            else if (targetLine === 'front' && cellLine === 'mid') score += 10;
            else if (targetLine === 'back' && cellLine === 'mid') score += 5;

            let tightCount = 0;
            for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
                if (this._isOccupiedByAny(cell.row + dr, cell.col + dc)) tightCount++;
            }
            score -= tightCount * 20;

            if (unitId === 'archer' || unitId === 'crossbowman' || unitId === 'ballista') {
                if (cell.data && cell.data.height >= 1) score += 20;
            }
            if ((unitId === 'cavalry' || unitId === 'elephant_warrior') && this._isOpenTerrain(cell.row, cell.col)) score += 10;
            if ((unitId === 'spearman' || unitId === 'shield_bearer') && this._isNarrowTerrain(cell.row, cell.col)) score += 10;

            if (unitId === 'knight_apprentice' && this._isAdjacentToType(cell.row, cell.col, 'knight')) score += 40;

            score += Math.random() * 15;
            candidates.push({ row: cell.row, col: cell.col, score });
        }

        if (candidates.length === 0) return false;
        candidates.sort((a, b) => b.score - a.score);
        const sel = candidates[0];
        return this._executePlace(unitId, sel.row, sel.col);
    }

    _placeSingles(unitId, count, targetLine) {
        // 返回实际花费的金币（含放置失败的情况），供调用方扣减预算
        let d = 0;
        const def = this.buildingManager.deploymentUnits.find(u => u.id === unitId);
        for (let i = 0; i < count; i++) {
            if (this._placeSingle(unitId, targetLine)) d++;
        }
        return d * (def ? def.basePrice : 0);
    }

    _isOccupiedByAny(row, col) {
        if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) return true;
        const p = this.game.grid[row][col];
        return !!(p && !p.isDead);
    }

    _executePlace(unitId, row, col) {
        const playerId = this.playerId;
        if (!this._isUnitAllowed(unitId)) return false;
        this.game.preparationPhasePlayer = playerId;
        this.game.playerManager.currentPlayerId = playerId;

        // 走玩家相同的统一放置入口（building_manager.placeDeploymentUnit）
        return !!this.buildingManager.placeDeploymentUnit(row, col, unitId, playerId);
    }

    _countDeployedOfType(type) {
        if (this.game.unitRegistry) {
            return this.game.unitRegistry.getByType(type).filter(p => p.player === this.playerId && !p.isDead).length;
        }
        return this.game.pieces.filter(p => p.player === this.playerId && !p.isDead && p.type === type).length;
    }

    _isAdjacentToType(row, col, type) {
        const dirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];
        for (const [dr, dc] of dirs) {
            const nr = row + dr, nc = col + dc;
            if (nr >= 0 && nr < this.game.gridSizeY && nc >= 0 && nc < this.game.gridSizeX) {
                const p = this.game.grid[nr][nc];
                if (p && !p.isDead && p.type === type) return true;
            }
        }
        return false;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = AIDeploymentManager;
}
