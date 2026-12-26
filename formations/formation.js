class FormationManager {
    constructor(game) {
        this.game = game;
        // 阵型注册表（第一阶段只读）：记录当前场上存在的阵型，供 UI/测试/后续攻击消耗迁移使用
        this.registry = new FormationRegistry(game);
        // 追踪持有自动攻击范围锁的单位（即使暂时离开网格也要在阵型刷新时校验/清锁）
        this._autoLockedPieces = new Set();
        
        this.unityFormationTypes = new Set([
            'traditional',
            'wedge',
            'sword_traditional',
            'spearman_wedge',
            'thrower_attack',
            'mixed',
            'snake_formation'
        ]);
        
        this.formationUnitCounts = {
            'traditional': 2,
            'wedge': 3,
            'sword_traditional': 2,
            'spearman_wedge': 3,
            'thrower_attack': 4,
            'mixed': 2,
            'snake_formation': 3
        };
    }
    
    getUnityFormationUnitCount(piece) {
        if (!piece) return 0;
        // 候选阵型模式：以注册表当前所有包含该单位的阵型为准（取人数最多者）
        if (this.registry) {
            const fs = this.getFormationsForPiece(piece.id);
            if (fs.length > 0) return Math.max(...fs.map(f => f.memberIds.length));
        }
        return this.getUnityFormationUnitCountFromFormations(piece.formations);
    }
    
    getUnityFormationUnitCountFromFormations(formations) {
        if (!formations || formations.size === 0) {
            return 0;
        }
        
        let maxUnitCount = 0;
        
        for (const [formationId, formationType] of formations) {
            // 候选阵型快照键：cand:<id>#<成员数>（回合开始快照用这个精确人数，兼容旧档的原始 id+type）
            const sizeMatch = String(formationId).match(/#(\d+)$/);
            if (sizeMatch) {
                maxUnitCount = Math.max(maxUnitCount, Number(sizeMatch[1]) || 0);
                continue;
            }
            if (this.unityFormationTypes.has(formationType)) {
                if (formationType === 'snake_formation') {
                    const positionCount = (formationId.match(/-/g) || []).length;
                    // 主游戏破甲锥长蛇 >=2 且不限长度；旧通用长蛇 3~5 的 id 仍按原方式解析。
                    // 现代回合开始快照走 cand:<id>#<人数> 分支，不依赖这里的旧 id 回退。
                    if (positionCount >= 2) {
                        maxUnitCount = Math.max(maxUnitCount, positionCount);
                    }
                } else {
                    const unitCount = this.formationUnitCounts[formationType] || 0;
                    maxUnitCount = Math.max(maxUnitCount, unitCount);
                }
            }
        }
        
        return maxUnitCount;
    }
    
    isInUnityFormation(piece) {
        if (!piece || !piece.formations || piece.formations.size === 0) {
            return false;
        }
        
        for (const [formationId, formationType] of piece.formations) {
            if (this.unityFormationTypes.has(formationType)) {
                return true;
            }
        }
        
        return false;
    }
    
    // ─── 滚筒地图：安全访问格子（滚动模式下列自动包装） ───
    _getCell(row, col) {
        if (this.game.scrollingMap) col = this.game.ncol(col);
        if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX) {
            return this.game.grid[row][col];
        }
        return null;
    }

    // 清理阵型状态（用于行动点核算，只在回合开始时调用）
    clearFormationStatus() {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const unit = this.game.grid[row][col];
                if (unit) {
                    unit.formationStatus = false;
                }
            }
        }
    }
    
    // 清理实时阵型数据（用于阵型效果检测）
    clearRealtimeFormationData() {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const unit = this.game.grid[row][col];
                if (unit && unit.formations) {
                    const hexagramFormations = new Map();
                    for (const [id, type] of unit.formations) {
                        if (type === 'hexagram') {
                            hexagramFormations.set(id, type);
                        }
                    }
                    unit.formations = hexagramFormations;
                }
            }
        }
        
        // 清理所有非六芒星魔法阵的攻击框（包括大力士、战斧兵等的攻击范围指示器）
        const attackBoxes = document.querySelectorAll('.attack-box:not(.hexagram-magic)');
        attackBoxes.forEach(box => {
            if (box.parentNode) {
                box.parentNode.removeChild(box);
            }
        });
    }
    
    canAttackAtWithType(row, col, player, unitType) {
        return this.canAttackAtWithTypeWithReason(row, col, player, unitType).success;
    }
    
    canAttackAtWithTypeWithReason(row, col, player, unitType) {
        const positions = [
            { row: row, col: this.game.scrollingMap ? this.game.ncol(col) : col, piece: this._getCell(row, col) },
            { row: row, col: this.game.scrollingMap ? this.game.ncol(col + 1) : col + 1, piece: this._getCell(row, col + 1) },
            { row: row + 1, col: this.game.scrollingMap ? this.game.ncol(col) : col, piece: this._getCell(row + 1, col) },
            { row: row + 1, col: this.game.scrollingMap ? this.game.ncol(col + 1) : col + 1, piece: this._getCell(row + 1, col + 1) }
        ];
        
        const hasTargetUnit = positions.some(p => p.piece && !p.piece.isDead && p.piece.type === unitType && p.piece.player === player);
        if (!hasTargetUnit) {
            return { success: false, reason: null };
        }
        
        for (const pos of positions) {
            if (pos.piece && !pos.piece.isDead && pos.piece.player === player && pos.piece.type === 'thrower_civilian') {
                return { success: false, reason: '存在己方投掷者' };
            }
            if (pos.piece && !pos.piece.isDead && pos.piece.player === player && pos.piece.type === 'axe_warrior') {
                return { success: false, reason: '存在己方战斧兵' };
            }
            if (pos.piece && !pos.piece.isDead && pos.piece.player === player && pos.piece.type === 'spearman') {
                return { success: false, reason: '存在己方长矛兵' };
            }
        }
        
        for (const pos of positions) {
            if (pos.piece && !pos.piece.isDead && pos.piece.player === player && pos.piece.formations) {
                for (const [id, type] of pos.piece.formations) {
                    if (type === 'hexagram') {
                        return { success: false, reason: '存在六芒星阵型单位' };
                    }
                }
            }
        }
        
        for (const pos of positions) {
            if (pos.piece && this.game.gridManager) {
                const cellData = this.game.gridManager.getCellData(pos.row, pos.col);
                if (cellData && cellData.terrainType === 'water') {
                    return { success: false, reason: '存在水域单位' };
                }
            }
        }
        
        if (unitType === 'mixed') {
            const mixedPieces = positions.filter(p => 
                p.piece !== null && !p.piece.isDead && p.piece.player === player && 
                (p.piece.type === 'civilian' || p.piece.type === 'swift_civilian')
            );
            
            if (mixedPieces.length !== 2) {
                return { success: false, reason: `混合阵型单位数量为${mixedPieces.length}，需要2个` };
            }
            
            const piece1 = mixedPieces[0];
            const piece2 = mixedPieces[1];
            const isDiagonal = (piece1.row !== piece2.row && piece1.col !== piece2.col);
            
            if (!isDiagonal) {
                return { success: false, reason: '不是对角位置' };
            }
            
            const height1 = piece1.piece.height || 0;
            const height2 = piece2.piece.height || 0;
            if (height1 !== height2) {
                return { success: false, reason: '高度不一致' };
            }
            
            return { success: true, reason: null };
        } else {
            const targetUnitPieces = positions.filter(p => 
                p.piece !== null && !p.piece.isDead && p.piece.player === player && p.piece.type === unitType
            );
            
            if (targetUnitPieces.length !== 2) {
                return { success: false, reason: `${unitType === 'sword_warrior' ? '剑兵' : unitType}数量为${targetUnitPieces.length}，需要2个` };
            }
            
            const piece1 = targetUnitPieces[0];
            const piece2 = targetUnitPieces[1];
            const isDiagonal = (piece1.row !== piece2.row && piece1.col !== piece2.col);
            
            if (!isDiagonal) {
                return { success: false, reason: '不是对角位置' };
            }
            
            const height1 = piece1.piece.height || 0;
            const height2 = piece2.piece.height || 0;
            if (height1 !== height2) {
                return { success: false, reason: '高度不一致' };
            }
            
            return { success: true, reason: null };
        }
    }
    
    // 检查所有阵型并执行攻击（按单位类型独立检测）
    // isForActionPoints: true表示用于行动点核算（回合开始时），false表示用于实时阵型效果检测
    checkAllFormations(player, isForActionPoints = false) {
        // 候选阵型/自动攻击范围锁依赖当前棋盘上的全部候选阵型；先刷新一次，保证自动攻击发生前注册表是当前的
        // （也顺便清理已解散/重组阵型的旧自动攻击范围锁）。
        if (!isForActionPoints) this.refreshRegistry();
        // 为每种单位类型独立检测阵型
        this.checkCivilianFormations(player, isForActionPoints);        // 民夫传统阵型（含执行）
        this.checkStrongCivilianFormations(player, isForActionPoints);  // 健壮民夫阵型（楔形+传统，含执行）
        this.checkSwiftCivilianFormations(player, isForActionPoints);   // 迅捷民夫传统阵型（含执行）
        this.checkMixedFormations(player, isForActionPoints);           // 民夫和迅捷民夫混合阵型（含执行）
        this.checkSwordWarriorFormations(player, isForActionPoints);    // 剑兵传统阵型（标记）
        this.checkSpearmanFormations(player, isForActionPoints);        // 长矛兵楔形阵型（标记）
        // this.checkStrongmanFormations(player, isForActionPoints);       // 大力士传统阵型 - 已禁用，使用斜向格斗阵型替代
        this.checkStrongmanThrowFormation(player, isForActionPoints);   // 大力士减半攻击方阵
        this.checkSnakeFormations(player, isForActionPoints);           // 一字长蛇阵（标记）

        // ★ 执行阵型攻击（非行动点核算时才执行实际攻击）
        if (!isForActionPoints) {
            this._executeMarkedFormationAttacks(player);
        }

        // 所有游戏模式共用的阵型注册表：每次检测后刷新（只读，不影响战斗）
        this.refreshRegistry();
    }

    /* ───────────────────────── 阵型注册表 ───────────────────────── */

    /** 重建注册表（阵型组成/解散后的权威列表） */
    refreshRegistry() {
        if (this.registry) this.registry.refresh();
        this._pruneAutoAttackLocks();
        return this.registry;
    }

    /** 当前场上所有阵型（副本数组，元素仍是注册表内对象） */
    getFormations() {
        return this.registry ? this.registry.getAll() : [];
    }

    /** 单位参与的所有阵型 */
    getFormationsForPiece(pieceId) {
        return this.registry ? this.registry.getByMember(pieceId) : [];
    }

    /** 单位所在的第一个阵型（便捷方法） */
    getFormationForPiece(pieceId) {
        const list = this.getFormationsForPiece(pieceId);
        return list.length ? list[0] : null;
    }

    /**
     * 阵型对成员攻击范围的切换结果。
     * @returns {Array|null} null=没有阵型/不切换（用单位原本范围）；[]=阵型禁用单位自身攻击；否则为替换后的成员攻击格
     */
    getMemberAttackRanges(piece) {
        if (!piece) return null;
        // 自动攻击单位锁定后：所有攻击范围只保留首次自动攻击选定的那一个范围
        const lock = this.getAutoAttackLock(piece);
        // 长矛兵锁只固定方向：范围按该成员当前位置重新计算（正交 3/4 格、斜向 2/3 格）；
        // 剑兵/民夫等阵型归属锁仍使用锁定时的阵型范围。
        if (lock) return this.getAutoAttackLockCells(piece, lock);

        // 候选阵型模式：单位可同时属于多个阵型，把各候选阵型切换后的成员范围叠加（取并集）
        const formations = this.getFormationsForPiece(piece.id);
        if (formations.length === 0) return null;
        const seen = new Set();
        const merged = [];
        let hadReplace = false;
        let hadDisabled = false;
        for (const formation of formations) {
            if (formation.unitRangeMode === 'replace') {
                hadReplace = true;
                const cells = formation.unitAttackRanges[String(piece.id)] || [];
                for (const c of cells) {
                    const k = `${c.row},${c.col}`;
                    if (seen.has(k)) continue;
                    seen.add(k);
                    merged.push({ row: c.row, col: c.col });
                }
            } else if (formation.unitRangeMode === 'disabled') {
                hadDisabled = true;
            }
        }
        if (hadReplace) return merged;
        if (hadDisabled) return [];
        return null;
    }

    /** 单位可用的候选阵型攻击选项（多方向/多阵型）；每项含阵型、方向、该单位的攻击格与归属 */
    getAttackOptionsForPiece(piece) {
        if (!piece) return [];
        const out = [];
        for (const formation of this.getFormationsForPiece(piece.id)) {
            let cells = [];
            let formationOwned = false;
            if (formation.unitRangeMode === 'replace') {
                cells = formation.unitAttackRanges[String(piece.id)] || [];
            } else if (formation.unitRangeMode === 'disabled') {
                cells = formation.formationAttackCells || [];
                formationOwned = true;
            }
            if (!cells.length) continue;
            out.push({
                formationId: formation.id,
                kind: formation.kind,
                direction: formation.direction || '',
                cells: cells.map(c => ({ row: c.row, col: c.col })),
                formationOwned
            });
        }
        return out;
    }

    /* ───────────── 自动攻击单位：攻击范围锁定（候选阵型机制） ───────────── */

    /** 当前行动阶段序号：P1 回合为偶数（第 r 轮为 2(r-1)），P2 为奇数；每个行动阶段 +1。 */
    _phaseSerial() {
        const tm = this.game.turnManager || {};
        const round = Number(tm.roundNumber) || 1;
        const current = Number(this.game.playerManager && this.game.playerManager.currentPlayerId) || 1;
        return (round - 1) * 2 + (current === 2 ? 1 : 0);
    }

    _autoLockSignatureFor(formations) {
        return (formations || []).map(f => `${f.id}@${f.direction || ''}`).sort().join('|');
    }

    _isSpearmanWedgeKind(kind) {
        return kind === 'spearman_wedge' || kind === 'spearman_wedge_diagonal';
    }

    _autoLockDirectionOffset(direction) {
        const offsets = {
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 },
            'left': { row: 0, col: -1 },
            'right': { row: 0, col: 1 },
            'up-left': { row: -1, col: -1 },
            'up-right': { row: -1, col: 1 },
            'down-left': { row: 1, col: -1 },
            'down-right': { row: 1, col: 1 }
        };
        return offsets[direction] || null;
    }

    _autoLockDirectionFromDelta(dr, dc) {
        const sr = dr === 0 ? 0 : (dr < 0 ? -1 : 1);
        const sc = dc === 0 ? 0 : (dc < 0 ? -1 : 1);
        const map = {
            '-1,0': 'up', '1,0': 'down', '0,-1': 'left', '0,1': 'right',
            '-1,-1': 'up-left', '-1,1': 'up-right', '1,-1': 'down-left', '1,1': 'down-right'
        };
        return map[`${sr},${sc}`] || '';
    }

    /**
     * 旧版长矛兵锁（带绝对 cells、可能缺 kind/isDiagonal）标准化。
     * 长矛锁只保留方向等元数据：丢弃旧 cells，范围永远按该单位当前位置计算。
     * 剑兵/民夫等阵型归属锁保持原结构（仍用锁定时的阵型范围）。
     */
    _normalizeAutoLock(piece, lock) {
        if (!lock || typeof lock !== 'object') return null;
        let kind = lock.kind || '';
        const fid = String(lock.formationId || '');
        if (!this._isSpearmanWedgeKind(kind)) {
            if (fid.indexOf('spearman_wedge_diagonal|') === 0 || fid.indexOf('spearman_diagonal_wedge-') === 0) {
                kind = 'spearman_wedge_diagonal';
            } else if (fid.indexOf('spearman_wedge|') === 0 || fid.indexOf('spearman_wedge-') === 0) {
                kind = 'spearman_wedge';
            }
        }
        if (!this._isSpearmanWedgeKind(kind)) return lock;
        lock.kind = kind;
        let direction = lock.direction || '';
        if (!this._autoLockDirectionOffset(direction)) {
            direction = '';
            // 旧数据若方向字段缺失：用旧绝对 cells 相对当前单位位置的差值反推方向
            const legacyCells = Array.isArray(lock.cells) ? lock.cells : [];
            const first = legacyCells.find(c => c && Number.isFinite(Number(c.row)) && Number.isFinite(Number(c.col)));
            if (first && piece) {
                direction = this._autoLockDirectionFromDelta(
                    Number(first.row) - Number(piece.row),
                    Number(first.col) - Number(piece.col)
                );
            }
        }
        if (!direction) return null;
        lock.direction = direction;
        lock.isDiagonal = kind === 'spearman_wedge_diagonal';
        // 绝对 cells 不再作为固定范围保存/使用
        delete lock.cells;
        return lock;
    }

    /** 长矛兵锁定方向在当前坐标下的相对攻击格：正交 3/4 格、斜向 2/3 格。 */
    getSpearmanLockCells(piece, lock) {
        if (!piece || !lock) return [];
        const offset = this._autoLockDirectionOffset(lock.direction || '');
        if (!offset) return [];
        const distances = lock.kind === 'spearman_wedge_diagonal' ? [2, 3] : [3, 4];
        const grid = this.game.grid || [];
        const maxRow = Number(this.game.gridSizeY) || grid.length;
        const maxCol = Number(this.game.gridSizeX) || ((grid[0] && grid[0].length) || 0);
        const out = [];
        for (const distance of distances) {
            const row = Number(piece.row) + offset.row * distance;
            const col = Number(piece.col) + offset.col * distance;
            if (row >= 0 && row < maxRow && col >= 0 && col < maxCol) out.push({ row, col });
        }
        return out;
    }

    /** 某单位当前有效锁范围（长矛相对位置计算；其它阵型取锁定时的阵型范围）。 */
    getAutoAttackLockCells(piece, lock = null) {
        const activeLock = lock || this.getAutoAttackLock(piece);
        if (!activeLock) return [];
        if (this._isSpearmanWedgeKind(activeLock.kind)) {
            return this.getSpearmanLockCells(piece, activeLock);
        }
        return Array.isArray(activeLock.cells) ? activeLock.cells.map(c => ({ row: c.row, col: c.col })) : [];
    }

    /**
     * 读取单位有效的自动攻击范围锁。无效时清理（并返回 null）：
     * - 超过有效期：首次自动攻击所在行动阶段 + 下一个行动阶段（当前 S、下一 S+1；S+2 起失效）；
     * - 阵型解散/重组：当前包含该单位的候选阵型集合（含方向）与锁定时的签名不一致。
     */
    getAutoAttackLock(piece) {
        if (!piece || !piece.autoAttackRangeLock) { if (piece) this._autoLockedPieces.delete(piece); return null; }
        const lock = piece.autoAttackRangeLock;
        if (Number(lock.expiresAtPhase) < this._phaseSerial()) {
            piece.autoAttackRangeLock = null;
            this._autoLockedPieces.delete(piece);
            return null;
        }
        const currentSig = this._autoLockSignatureFor(this.getFormationsForPiece(piece.id));
        if (!lock.signature || currentSig !== lock.signature) {
            piece.autoAttackRangeLock = null;
            this._autoLockedPieces.delete(piece);
            return null;
        }
        const normalized = this._normalizeAutoLock(piece, lock);
        if (!normalized) {
            piece.autoAttackRangeLock = null;
            this._autoLockedPieces.delete(piece);
            return null;
        }
        piece.autoAttackRangeLock = normalized;
        this._autoLockedPieces.add(piece);
        return normalized;
    }

    /**
     * 锁定某单位的自动攻击范围到指定候选阵型选项；已有有效锁则保持原锁。
     * 长矛兵锁只保存方向（kind/formationId/signature/有效期），不保存绝对 cells；
     * 范围在使用时按该成员当前位置计算，随阵型一起移动后仍是自身前方第 3/4（斜向 2/3）格。
     */
    lockAutoAttackRange(piece, option) {
        if (!piece || !option) return null;
        const existing = this.getAutoAttackLock(piece);
        if (existing) { this._autoLockedPieces.add(piece); return existing; }
        const phase = this._phaseSerial();
        const kind = option.kind || null;
        const direction = option.direction || '';
        let lock;
        if (this._isSpearmanWedgeKind(kind)) {
            if (!this._autoLockDirectionOffset(direction)) return null;
            lock = {
                formationId: option.formationId || null,
                kind,
                direction,
                isDiagonal: kind === 'spearman_wedge_diagonal',
                formationOwned: !!option.formationOwned,
                signature: this._autoLockSignatureFor(this.getFormationsForPiece(piece.id)),
                createdAtPhase: phase,
                expiresAtPhase: phase + 1
            };
        } else {
            lock = {
                formationId: option.formationId || null,
                kind,
                direction,
                cells: (option.cells || []).map(c => ({ row: c.row, col: c.col })),
                formationOwned: !!option.formationOwned,
                signature: this._autoLockSignatureFor(this.getFormationsForPiece(piece.id)),
                createdAtPhase: phase,
                expiresAtPhase: phase + 1
            };
        }
        piece.autoAttackRangeLock = lock;
        this._autoLockedPieces.add(piece);
        return lock;
    }

    /** 取某候选阵型对指定成员的单元攻击选项（未锁定时用于首次自动攻击） */
    _autoOptionForFormation(piece, formation) {
        if (!piece || !formation) return null;
        let cells = [];
        let formationOwned = false;
        if (formation.unitRangeMode === 'replace') {
            cells = formation.unitAttackRanges[String(piece.id)] || [];
        } else if (formation.unitRangeMode === 'disabled') {
            cells = formation.formationAttackCells || [];
            formationOwned = true;
        }
        if (!cells.length) return null;
        return {
            formationId: formation.id,
            kind: formation.kind,
            direction: formation.direction || '',
            cells: cells.map(c => ({ row: c.row, col: c.col })),
            formationOwned
        };
    }

    /**
     * 自动攻击组（长矛/剑兵/民夫等）的有效攻击格：
     * 已锁定的成员只用锁定范围（防止多方向候选阵型在锁定后切换到其他方向），
     * 未锁定成员使用本次阵型选项的范围；再取并集。
     */
    getEffectiveGroupAttackCells(pieces, kind, player) {
        if (!Array.isArray(pieces) || pieces.length === 0) return null;
        const formation = this.findFormation(kind, player, pieces);
        if (!formation) return null;
        return this.getEffectiveCellsForFormation(formation, pieces);
    }

    /** 按单位 id 找棋盘上的存活单位（候选阵型成员回查） */
    _findBoardPieceById(id) {
        if (id == null) return null;
        const target = String(id);
        if (this.game.unitRegistry && typeof this.game.unitRegistry.getById === 'function') {
            const p = this.game.unitRegistry.getById(target);
            if (p && !p.isDead) return p;
        }
        const grid = this.game.grid || [];
        for (let r = 0; r < (this.game.gridSizeY || grid.length); r++) {
            const row = grid[r];
            if (!Array.isArray(row)) continue;
            for (let c = 0; c < (this.game.gridSizeX || row.length); c++) {
                const p = row[c];
                if (p && !p.isDead && String(p.id) === target) return p;
            }
        }
        return null;
    }

    /**
     * 阵型归属（formation-owned）攻击的有效格：
     * 已锁定成员仅当其锁定的就是本阵型时才贡献（并用锁定格）；锁定到其它阵型的成员不贡献；
     * 未锁定成员贡献本阵型的 formationAttackCells。取并集。
     */
    getEffectiveCellsForFormation(formation, memberPieces = null) {
        if (!formation) return [];
        const pieces = Array.isArray(memberPieces) ? memberPieces :
            (formation.memberIds || []).map(id => this._findBoardPieceById(id)).filter(Boolean);
        const seen = new Set();
        const out = [];
        for (const piece of pieces) {
            const lock = this.getAutoAttackLock(piece);
            let cells;
            if (lock) {
                // 锁定范围只属于首次自动攻击的那个阵型；该单位仍可留在其它候选阵型中，
                // 但不会把锁定方向贡献给其它阵型（否则 X 形阵会导致 4 个楔形都借中心锁定方向重复攻击）。
                cells = lock.formationId === formation.id ? this.getAutoAttackLockCells(piece, lock) : [];
            } else {
                const option = this._autoOptionForFormation(piece, formation);
                cells = option ? option.cells : [];
            }
            for (const c of cells) {
                const k = `${c.row},${c.col}`;
                if (seen.has(k)) continue;
                seen.add(k);
                out.push({ row: c.row, col: c.col });
            }
        }
        return out;
    }

    /**
     * 自动攻击实际发生后：把尚未锁定的成员锁定到本次阵型选项；已有锁保持。
     * hitPieces 仅长矛兵使用：只锁定实际出招/命中的成员（逐单位锁定），不传时保持旧行为（剑兵/民夫等整组锁定）。
     */
    lockGroupAutoAttack(pieces, kind, player, hitPieces = null) {
        if (!Array.isArray(pieces) || pieces.length === 0) return;
        const formation = this.findFormation(kind, player, pieces);
        if (!formation) return;
        const targets = hitPieces && typeof hitPieces.has === 'function'
            ? pieces.filter(piece => hitPieces.has(piece))
            : pieces;
        for (const piece of targets) {
            if (this.getAutoAttackLock(piece)) continue;
            const option = this._autoOptionForFormation(piece, formation);
            if (option) this.lockAutoAttackRange(piece, option);
        }
    }

    /** 阵型刷新后清理已失效的自动攻击范围锁（解散/重组/过期）。 */
    _pruneAutoAttackLocks() {
        const grid = this.game.grid || [];
        const candidates = new Set(this._autoLockedPieces);
        for (let r = 0; r < (this.game.gridSizeY || grid.length); r++) {
            const row = grid[r];
            if (!Array.isArray(row)) continue;
            for (let c = 0; c < (this.game.gridSizeX || row.length); c++) {
                const piece = row[c];
                if (piece && piece.autoAttackRangeLock) candidates.add(piece);
            }
        }
        for (const piece of candidates) {
            if (piece && piece.autoAttackRangeLock) this.getAutoAttackLock(piece);
            else this._autoLockedPieces.delete(piece);
        }
    }

    /** 阵型自身提供的攻击范围；找不到阵型返回 null（调用方走旧的几何兜底） */
    getFormationAttackCells(pieces) {
        if (!Array.isArray(pieces) || pieces.length === 0) return null;
        const ids = pieces.map(p => String(p.id)).sort().join('|');
        const formation = this.getFormations().find(f => f.memberIds.join('|') === ids);
        return formation ? formation.formationAttackCells.map(c => ({ row: c.row, col: c.col })) : null;
    }

    /** 按「阵型类型 + 玩家 + 成员」查找当前阵型对象 */
    findFormation(kind, player, pieces) {
        if (!this.registry) return null;
        const ids = (pieces || []).map(p => String(p.id)).sort().join('|');
        return this.getAllFormationsByKind(kind, player).find(f => f.memberIds.join('|') === ids) || null;
    }

    getAllFormationsByKind(kind, player) {
        return this.getFormations().filter(f => f.kind === kind && Number(f.player) === Number(player));
    }

    /** 阵型攻击门禁：阵型对象存在时以 `attackUsedThisTurn` 为准；不存在时返回 true（由管理器旧门禁兜底） */
    canFormationAttack(kind, player, pieces) {
        const formation = this.findFormation(kind, player, pieces);
        if (!formation) return true;
        return !formation.isAttackUsed();
    }

    /** 标记阵型攻击已用（对象化状态；读档/快照会持久化这个字段） */
    markFormationAttack(kind, player, pieces) {
        const formation = this.findFormation(kind, player, pieces);
        if (formation) {
            formation.markAttackUsed();
            if (this.registry && this.registry.seedManagerAttackGate) {
                this.registry.seedManagerAttackGate(formation);
            }
        }
        return formation;
    }

    /** 按管理器原始组 id 查阵型对象 */
    findFormationByRawId(rawId) {
        if (!rawId) return null;
        return this.getFormations().find(f => f.rawId === rawId) || null;
    }

    canFormationAttackByRawId(rawId) {
        const formation = this.findFormationByRawId(rawId);
        return !formation || !formation.isAttackUsed();
    }

    markFormationAttackByRawId(rawId) {
        const formation = this.findFormationByRawId(rawId);
        if (formation) {
            formation.markAttackUsed();
            if (this.registry && this.registry.seedManagerAttackGate) {
                this.registry.seedManagerAttackGate(formation);
            }
        }
        return formation;
    }

    /** 给存档/调试/联机快照用的纯 JSON */
    getFormationRegistrySnapshot() {
        return this.registry ? this.registry.toJSON() : { revision: 0, formations: [] };
    }

    /** 本回合阵型攻击消耗状态（存档/联机快照） */
    getFormationStateForSave() {
        if (!this.registry) return { version: 1, entries: [] };
        this.refreshRegistry();
        return this.registry.getStateForSave();
    }

    /** 读档/快照恢复：暂存状态，下一次 refresh 时贴回阵型对象并恢复管理器门禁 */
    setPendingFormationStates(state) {
        if (this.registry) this.registry.setPendingState(state);
    }

    /**
     * 执行已被标记的阵型攻击（剑兵/长矛兵等需手动触发的阵型）
     * 民夫传统/健壮楔形等已在各自的 check* 方法中自动执行，此处仅处理
     * 仅标记不执行的阵型类型
     */
    _executeMarkedFormationAttacks(player) {
        // ── 剑兵传统阵型 ──
        if (this.game.swordWarriorManager) {
            try {
                this.game.swordWarriorManager.checkAndExecuteAttacks(player);
            } catch (e) {
                // 忽略阵型执行错误
            }
        }

        // ── 长矛兵楔形阵型 ──
        if (this.game.spearmanManager) {
            try {
                const groups = this.game.spearmanManager.findSpearmanWedgeGroups(player);
                for (const group of groups) {
                    // 布阵阶段长矛阵只标记不攻击：落位不能提前伤害敌兵（报告 bug）。
                    if (this.game.isPreparationPhase) continue;
                    // ★ 组攻击门禁：同一楔形每回合 ≤1 次（由 canGroupAttack 保障）
                    if (this.game.spearmanManager.canGroupAttack && !this.game.spearmanManager.canGroupAttack(group.id)) {
                        continue;
                    }
                    const attacked = this.game.spearmanManager.executeFormationAttack(group);
                    // executeFormationAttack 内部已调用 recordGroupAttack + recordAttack
                }
            } catch (e) {
                // 忽略阵型执行错误
            }
        }
    }
    
    // 检查一字长蛇阵：
    //  - 旧规则（checkHorizontalSnake/checkVerticalSnake）：同玩家连续 3~5 个单位（同行/列相邻、同高度、非水）
    //  - 破甲锥特殊规则（checkArmorSnakeFormations）：只沿同玩家破甲锥手连续段走，遇非破甲锥/其他玩家立即断；
    //    段长 >=2 即成一字长蛇，不限长度；与旧通用长蛇独立并存（如 [弓,破甲锥,破甲锥]：通用 3 人 + 破甲锥 2 人）
    checkSnakeFormations(player, isForActionPoints = false) {
        const markedPositions = new Set();
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const posKey = `${row},${col}`;
                if (markedPositions.has(posKey)) continue;
                
                const piece = this.game.grid[row][col];
                if (piece && !piece.isDead && !piece.isStructure && piece.player === player) {
                    const horizontalSnake = this.checkHorizontalSnake(row, col, player, markedPositions);
                    if (horizontalSnake) {
                        this.markSnakeFormation(horizontalSnake, player, 'horizontal', isForActionPoints);
                        for (const p of horizontalSnake) {
                            markedPositions.add(`${p.row},${p.col}`);
                        }
                    }
                }
            }
        }
        
        for (let col = 0; col < this.game.gridSizeX; col++) {
            for (let row = 0; row < this.game.gridSizeY; row++) {
                const posKey = `${row},${col}`;
                if (markedPositions.has(posKey)) continue;
                
                const piece = this.game.grid[row][col];
                if (piece && !piece.isDead && !piece.isStructure && piece.player === player) {
                    const verticalSnake = this.checkVerticalSnake(row, col, player, markedPositions);
                    if (verticalSnake) {
                        this.markSnakeFormation(verticalSnake, player, 'vertical', isForActionPoints);
                        for (const p of verticalSnake) {
                            markedPositions.add(`${p.row},${p.col}`);
                        }
                    }
                }
            }
        }

        // 破甲锥手特殊一字长蛇（破甲锥连续段 >=2、无上限）。独立于通用长蛇的 markedPositions：
        // 通用长蛇的横/纵交叉仍保持旧行为，但破甲锥横纵交叉时两条都应成阵；
        // 混合线中破甲锥子段也可独立成阵（通用长蛇照旧按整段同玩家 3~5 人标记）。
        this.checkArmorSnakeFormations(player, isForActionPoints);
    }

    /** 破甲锥长蛇段成员：同玩家、存活、armor_destroyer；非破甲锥（含其他玩家/多格）立即断开 */
    _isArmorSnakeUnit(piece, player) {
        return !!piece && !piece.isDead && piece.player === player && piece.type === 'armor_destroyer';
    }

    /** 旧通用长蛇判定：同玩家连续 3~5 人（同高度、非水）；破甲锥特殊段由 checkArmorSnakeFormations 单独判定 */
    _classifySnakeLine(pieces) {
        if (!pieces || pieces.length < 3 || pieces.length > 5) return null;
        if (!this.checkSameHeight(pieces)) return null;
        if (!this.checkNotInWater(pieces)) return null;
        return pieces;
    }
    
    checkHorizontalSnake(row, startCol, player, markedPositions) {
        const marked = markedPositions || new Set();
        // 从连续段中间调用时回退到该段最左端（不跨过已标记格，保持旧通用长蛇的分段行为）
        let firstCol = startCol;
        while (firstCol > 0 && !marked.has(`${row},${firstCol - 1}`)) {
            const prev = this.game.grid[row] && this.game.grid[row][firstCol - 1];
            if (prev && !prev.isDead && !prev.isStructure && prev.player === player) firstCol--;
            else break;
        }
        const pieces = [];
        let col = firstCol;
        
        while (col < this.game.gridSizeX) {
            const posKey = `${row},${col}`;
            if (marked.has(posKey)) break;
            
            const piece = this.game.grid[row] && this.game.grid[row][col];
            if (piece && !piece.isDead && !piece.isStructure && piece.player === player) {
                pieces.push(piece);
                col++;
            } else {
                break;
            }
        }
        
        return this._classifySnakeLine(pieces);
    }
    
    checkVerticalSnake(startRow, col, player, markedPositions) {
        const marked = markedPositions || new Set();
        // 从连续段中间调用时回退到该段最上端（不跨过已标记格）
        let firstRow = startRow;
        while (firstRow > 0 && !marked.has(`${firstRow - 1},${col}`)) {
            const prev = this.game.grid[firstRow - 1] && this.game.grid[firstRow - 1][col];
            if (prev && !prev.isDead && !prev.isStructure && prev.player === player) firstRow--;
            else break;
        }
        const pieces = [];
        let row = firstRow;
        
        while (row < this.game.gridSizeY) {
            const posKey = `${row},${col}`;
            if (marked.has(posKey)) break;
            
            const piece = this.game.grid[row] && this.game.grid[row][col];
            if (piece && !piece.isDead && !piece.isStructure && piece.player === player){
                pieces.push(piece);
                row++;
            } else{
                break;
            }
        }
        
        return this._classifySnakeLine(pieces);
    }

    /**
     * 破甲锥特殊长蛇：只沿同一玩家 armor_destroyer 的连续段走，遇非破甲锥/其他玩家/空格立即断；
     * 段内同高度、非水、长度 >=2 即成一字长蛇（不限长度）。
     * 只从 armor 段的最左/最上端生成一次；横向与纵向独立检测（十字/交叉时两条都标记，与注册表 candidate 模式一致）。
     */
    checkArmorSnakeFormations(player, isForActionPoints = false) {
        const grid = this.game.grid;
        const height = this.game.gridSizeY;
        const width = this.game.gridSizeX;

        // 横向
        for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
                const piece = grid[row] && grid[row][col];
                if (!piece || piece.isDead || piece.player !== player || piece.type !== 'armor_destroyer') continue;
                const left = col > 0 ? grid[row][col - 1] : null;
                if (this._isArmorSnakeUnit(left, player)) continue;   // 不是该 armor 段最左端
                const line = [];
                let c = col;
                while (c < width) {
                    const p = grid[row][c];
                    if (!this._isArmorSnakeUnit(p, player)) break;
                    line.push(p);
                    c++;
                }
                if (line.length < 2) continue;
                if (!this.checkSameHeight(line) || !this.checkNotInWater(line)) continue;
                this.markSnakeFormation(line, player, 'horizontal', isForActionPoints);
            }
        }

        // 纵向
        for (let col = 0; col < width; col++) {
            for (let row = 0; row < height; row++) {
                const piece = grid[row] && grid[row][col];
                if (!piece || piece.isDead || piece.player !== player || piece.type !== 'armor_destroyer') continue;
                const above = row > 0 ? grid[row - 1][col] : null;
                if (this._isArmorSnakeUnit(above, player)) continue;   // 不是该 armor 段最上端
                const line = [];
                let r = row;
                while (r < height) {
                    const p = grid[r][col];
                    if (!this._isArmorSnakeUnit(p, player)) break;
                    line.push(p);
                    r++;
                }
                if (line.length < 2) continue;
                if (!this.checkSameHeight(line) || !this.checkNotInWater(line)) continue;
                this.markSnakeFormation(line, player, 'vertical', isForActionPoints);
            }
        }
    }
    
    checkSameHeight(pieces) {
        if (!pieces || pieces.length === 0) return true;
        const firstHeight = pieces[0].height || 0;
        for (const piece of pieces) {
            if ((piece.height || 0) !== firstHeight) {
                return false;
            }
        }
        return true;
    }
    
    checkNotInWater(pieces) {
        if (!pieces || pieces.length === 0) return true;
        for (const piece of pieces) {
            if (this.game.gridManager) {
                const cellData = this.game.gridManager.getCellData(piece.row, piece.col);
                if (cellData && cellData.terrainType === 'water') {
                    return false;
                }
            }
        }
        return true;
    }
    
    markSnakeFormation(pieces, player, direction, isForActionPoints = false) {
        const formationId = `snake_${direction}-${pieces.map(p => `${p.row},${p.col}`).join('-')}`;
        
        for (const piece of pieces) {
            if (isForActionPoints) {
                piece.formationStatus = true;
            }
            if (!piece.formations) {
                piece.formations = new Map();
            }
            piece.formations.set(formationId, 'snake_formation');
        }
    }
    
    // 检查大力士传统阵型
    checkStrongmanFormations(player, isForActionPoints = false) {
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                if (this.canAttackAtWithType(row, col, player, 'strongman')) {
                    const positions = [
                        { row: row, col: col },
                        { row: row, col: col + 1 },
                        { row: row + 1, col: col },
                        { row: row + 1, col: col + 1 }
                    ];
                    
                    const strongmanPieces = positions
                        .filter(pos => {
                            const piece = this.game.grid[pos.row][pos.col];
                            return piece && !piece.isDead && piece.player === player && piece.type === 'strongman';
                        })
                        .map(pos => ({ ...pos, piece: this.game.grid[pos.row][pos.col] }));
                    
                    if (strongmanPieces.length === 2) {
                        this.markStrongmanFormationStatus(strongmanPieces, player, isForActionPoints);
                        this.markStrongmanAttackRange(strongmanPieces, player);
                    }
                }
            }
        }
    }
    
    markStrongmanFormationStatus(strongmanPieces, player, isForActionPoints = false) {
        const piece1 = strongmanPieces[0].piece;
        const piece2 = strongmanPieces[1].piece;
        
        const groupId = `strongman_diagonal-${piece1.row},${piece1.col}-${piece2.row},${piece2.col}`;
        
        for (const pos of strongmanPieces) {
            if (isForActionPoints) {
                pos.piece.formationStatus = true;
            }
            if (!pos.piece.formations) {
                pos.piece.formations = new Map();
            }
            pos.piece.formations.set(groupId, 'strongman_diagonal');
        }
    }
    
    markStrongmanAttackRange(strongmanPieces, player) {
        for (const pos of strongmanPieces) {
            const piece = pos.piece;
            const attackDirection = this.getDirectionOffset(piece.direction || 'right');
            const targetRow = piece.row + attackDirection.row * 2;
            const targetCol = piece.col + attackDirection.col * 2;
            
            if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                targetCol >= 0 && targetCol < this.game.gridSizeX) {
                
                const existingBoxes = document.querySelectorAll('.attack-box');
                let exists = false;
                for (const box of existingBoxes) {
                    if (parseInt(box.dataset.row) === targetRow && 
                        parseInt(box.dataset.col) === targetCol) {
                        exists = true;
                        break;
                    }
                }
                
                if (!exists) {
                    const attackBox = document.createElement('div');
                    attackBox.className = `attack-box player${player}`;
                    attackBox.dataset.row = targetRow;
                    attackBox.dataset.col = targetCol;
                    attackBox.style.position = 'absolute';
                    // 与真实格距一致：track = CELL_SIZE + GAP = 32px（旧值 40px 每格错 8px）
                    const pitch = (() => { const g = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.GRID) || {}; return (g.CELL_SIZE || 30) + (g.GAP != null ? g.GAP : 2); })();
                    attackBox.style.left = `${targetCol * pitch}px`;
                    attackBox.style.top = `${targetRow * pitch}px`;
                    attackBox.style.width = `${pitch}px`;
                    attackBox.style.height = `${pitch}px`;
                    attackBox.style.border = '2px solid #ff6600';
                    attackBox.style.backgroundColor = 'rgba(255, 102, 0, 0.3)';
                    attackBox.style.pointerEvents = 'none';
                    attackBox.style.zIndex = '50';
                    
                    const mapContainer = document.getElementById('map-container');
                    if (mapContainer) {
                        mapContainer.appendChild(attackBox);
                    }
                }
            }
        }
    }
    
    checkStrongmanThrowFormation(player, isForActionPoints = false) {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                if (col > 0 && col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1)) {
                    const leftPiece = this.game.grid[row][col - 1];
                    const centerPiece = this.game.grid[row][col];
                    const rightPiece = this.game.grid[row][col + 1];
                    
                    if (leftPiece && !leftPiece.isDead && leftPiece.player === player && leftPiece.type === 'strongman' &&
                        !centerPiece &&
                        rightPiece && !rightPiece.isDead && rightPiece.player === player && rightPiece.type === 'strongman') {
                        
                        const leftHeight = leftPiece.height || 0;
                        const rightHeight = rightPiece.height || 0;
                        
                        let notInWater = true;
                        if (this.game.gridManager) {
                            const leftCell = this.game.gridManager.getCellData(row, col - 1);
                            const rightCell = this.game.gridManager.getCellData(row, col + 1);
                            if ((leftCell && leftCell.terrainType === 'water') || (rightCell && rightCell.terrainType === 'water')) {
                                notInWater = false;
                            }
                        }
                        
                        if (leftHeight === rightHeight && notInWater) {
                            this.markStrongmanThrowFormationStatus([{
                                row: row, col: col - 1, piece: leftPiece
                            }, {
                                row: row, col: col + 1, piece: rightPiece
                            }], player, isForActionPoints);
                        }
                    }
                }
                
                if (row > 0 && row < this.game.gridSizeY - 1) {
                    const topPiece = this.game.grid[row - 1][col];
                    const centerPiece = this.game.grid[row][col];
                    const bottomPiece = this.game.grid[row + 1][col];
                    
                    if (topPiece && !topPiece.isDead && topPiece.player === player && topPiece.type === 'strongman' &&
                        !centerPiece &&
                        bottomPiece && !bottomPiece.isDead && bottomPiece.player === player && bottomPiece.type === 'strongman') {
                        
                        const topHeight = topPiece.height || 0;
                        const bottomHeight = bottomPiece.height || 0;
                        
                        let notInWater = true;
                        if (this.game.gridManager) {
                            const topCell = this.game.gridManager.getCellData(row - 1, col);
                            const bottomCell = this.game.gridManager.getCellData(row + 1, col);
                            if ((topCell && topCell.terrainType === 'water') || (bottomCell && bottomCell.terrainType === 'water')) {
                                notInWater = false;
                            }
                        }
                        
                        if (topHeight === bottomHeight && notInWater) {
                            this.markStrongmanThrowFormationStatus([{
                                row: row - 1, col: col, piece: topPiece
                            }, {
                                row: row + 1, col: col, piece: bottomPiece
                            }], player, isForActionPoints);
                        }
                    }
                }
            }
        }
    }
    
    markStrongmanThrowFormationStatus(strongmanPieces, player, isForActionPoints = false) {
        const piece1 = strongmanPieces[0].piece;
        const piece2 = strongmanPieces[1].piece;
        
        const groupId = `strongman_throw-${piece1.row},${piece1.col}-${piece2.row},${piece2.col}`;
        
        for (const pos of strongmanPieces) {
            if (isForActionPoints) {
                pos.piece.formationStatus = true;
            }
            if (!pos.piece.formations) {
                pos.piece.formations = new Map();
            }
            pos.piece.formations.set(groupId, 'strongman_throw');
        }
    }
    
    getDirectionOffset(direction) {
        const offsets = {
            'right': { row: 0, col: 1 },
            'left': { row: 0, col: -1 },
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 },
            'up-left': { row: -1, col: -1 },
            'up-right': { row: -1, col: 1 },
            'down-left': { row: 1, col: -1 },
            'down-right': { row: 1, col: 1 }
        };
        return offsets[direction] || { row: 0, col: 1 };
    }
    
    // 检查剑兵传统阵型
    checkSwordWarriorFormations(player, isForActionPoints = false) {
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                const result = this.canAttackAtWithTypeWithReason(row, col, player, 'sword_warrior');
                
                if (result.success) {
                    const positions = [
                        { row: row, col: col },
                        { row: row, col: col + 1 },
                        { row: row + 1, col: col },
                        { row: row + 1, col: col + 1 }
                    ];
                    
                    const playerPieces = positions
                        .filter(pos => {
                            const piece = this.game.grid[pos.row][pos.col];
                            return piece && !piece.isDead && piece.player === player && piece.type === 'sword_warrior';
                        })
                        .map(pos => this.game.grid[pos.row][pos.col]);
                    
                    if (playerPieces.length === 2) {
                        const groupId = `sword_traditional-${playerPieces[0].row},${playerPieces[0].col}-${playerPieces[1].row},${playerPieces[1].col}`;
                        
                        for (const piece of playerPieces) {
                            if (isForActionPoints) {
                                piece.formationStatus = true;
                            }
                            if (!piece.formations) {
                                piece.formations = new Map();
                            }
                            piece.formations.set(groupId, 'sword_traditional');
                        }
                    }
                }
            }
        }
    }
    
    // 检查长矛兵楔形阵型
    checkSpearmanFormations(player, isForActionPoints = false) {
        if (this.game.spearmanManager) {
            this.game.spearmanManager.markSpearmanFormations(player, isForActionPoints);
        }
    }
    
    // 检查民夫和迅捷民夫混合阵型
    checkMixedFormations(player, isForActionPoints = false) {
        // 遍历所有可能的2x2方格
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                // 检查是否形成混合阵型（民夫和迅捷民夫）
                if (this.canAttackAtWithType(row, col, player, 'mixed')) {
                    // 标记混合阵型攻击红框
                    this.markAttackBox(row, col, 'traditional', 'mixed');
                    // 执行混合阵型攻击
                    this.executeAttack('traditional', { row, col }, player, 'mixed_traditional');
                }
            }
        }
    }
    
    // 检查民夫传统阵型（仅限民夫）
    checkCivilianFormations(player, isForActionPoints = false) {
        // 遍历所有可能的2x2方格
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                // 检查是否形成传统阵型（仅限民夫）
                if (this.canAttackAtWithType(row, col, player, 'civilian')) {
                    // 标记民夫传统攻击红框
                    this.markAttackBox(row, col, 'traditional', 'civilian');
                    // 执行民夫传统攻击
                    this.executeAttack('traditional', { row, col }, player, 'civilian_traditional');
                }
            }
        }
    }
    
    // 检查健壮民夫阵型（楔形+传统）
    checkStrongCivilianFormations(player, isForActionPoints = false) {
        // 先检查楔形阵型（优先级最高）
        const wedgePositions = this.checkWedgeFormations(player, isForActionPoints);
        
        // 然后检查传统阵型，排除已经参与楔形阵型的健壮民夫
        this.checkStrongCivilianTraditionalFormations(player, wedgePositions, isForActionPoints);
    }
    
    // 检查健壮民夫传统阵型
    checkStrongCivilianTraditionalFormations(player, wedgePositions = new Set(), isForActionPoints = false) {
        // 遍历所有可能的2x2方格
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                // 检查是否形成传统阵型（只包含健壮民夫单位）
                if (this.canAttackAtWithType(row, col, player, 'strong_civilian')) {
                    // 检查这个位置是否已经被楔形阵型占用（健壮民夫优先机制）
                    const positions = [
                        { row: row, col: col },
                        { row: row, col: col + 1 },
                        { row: row + 1, col: col },
                        { row: row + 1, col: col + 1 }
                    ];
                    
                    // 获取阵型中的所有健壮民夫单位
                    const playerUnits = positions
                        .map(pos => this.game.grid[pos.row][pos.col])
                        .filter(piece => piece && !piece.isDead && piece.player === player && piece.type === 'strong_civilian');
                    
                    // 检查健壮民夫是否已经参与了楔形阵型
                    let shouldExecute = true;
                    
                    if (playerUnits.length > 0) {
                        const strongCiviliansInWedge = playerUnits.filter(piece => 
                            wedgePositions.has(`${piece.row},${piece.col}`)
                        );
                        
                        // 如果所有健壮民夫都参与了楔形阵型，跳过传统攻击
                        if (strongCiviliansInWedge.length === playerUnits.length) {
                            shouldExecute = false;
                        }
                    }
                    
                    // 如果满足条件，执行健壮民夫传统攻击
                    if (shouldExecute) {
                        // 标记健壮民夫传统攻击红框
                        this.markAttackBox(row, col, 'traditional', 'strong_civilian');
                        this.executeAttack('traditional', { row, col }, player, 'strong_civilian_traditional');
                    }
                }
            }
        }
    }
    
    // 检查迅捷民夫传统阵型
    checkSwiftCivilianFormations(player, isForActionPoints = false) {
        // 遍历所有可能的2x2方格
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                // 检查是否形成传统阵型（只包含迅捷民夫单位）
                if (this.canAttackAtWithType(row, col, player, 'swift_civilian')) {
                    // 标记迅捷民夫传统攻击红框
                    this.markAttackBox(row, col, 'traditional', 'swift_civilian');
                    // 执行迅捷民夫传统攻击
                    this.executeAttack('traditional', { row, col }, player, 'swift_civilian_traditional');
                }
            }
        }
    }
    
    checkThrowerFormations(player) {
        for (let row = 0; row < this.game.gridSizeY - 2; row++) {
            for (let col = 0; col < (this.game.scrollingMap ? this.game.gridSizeX : this.game.gridSizeX - 1); col++) {
                
                const topLeft = this.game.grid[row][col];
                const topRight = this.game.grid[row][col+1];
                const bottomLeft = this.game.grid[row+2][col];
                const bottomRight = this.game.grid[row+2][col+1];
                const middleLeft = this.game.grid[row+1][col];
                const middleRight = this.game.grid[row+1][col+1];
                
                if (topLeft && topLeft.type === 'thrower_civilian' &&
                    topRight && topRight.type === 'thrower_civilian' &&
                    bottomLeft && bottomLeft.type === 'thrower_civilian' &&
                    bottomRight && bottomRight.type === 'thrower_civilian' &&
                    !middleLeft && !middleRight &&
                    topLeft.player === topRight.player &&
                    topLeft.player === bottomLeft.player &&
                    topLeft.player === bottomRight.player) {
                    
                    const throwers = [topLeft, topRight, bottomLeft, bottomRight];
                    let hasHexagramUnit = false;
                    for (const thrower of throwers) {
                        if (thrower.formations) {
                            for (const [id, type] of thrower.formations) {
                                if (type === 'hexagram') {
                                    hasHexagramUnit = true;
                                    break;
                                }
                            }
                        }
                        if (hasHexagramUnit) break;
                    }
                    if (hasHexagramUnit) continue;
                    
                    const firstHeight = topLeft.height || 0;
                    let allSameHeight = true;
                    for (const thrower of throwers) {
                        if ((thrower.height || 0) !== firstHeight) {
                            allSameHeight = false;
                            break;
                        }
                    }
                    if (!allSameHeight) continue;
                    
                    let allNotInWater = true;
                    if (this.game.gridManager) {
                        for (const thrower of throwers) {
                            const cellData = this.game.gridManager.getCellData(thrower.row, thrower.col);
                            if (cellData && cellData.terrainType === 'water') {
                                allNotInWater = false;
                                break;
                            }
                        }
                    }
                    if (!allNotInWater) continue;
                    
                    const throwerPlayer = topLeft.player;
                    if (throwerPlayer === player) {
                        return {
                            throwerPieces: [topLeft, topRight, bottomLeft, bottomRight],
                            targetPositions: [{row: row+1, col: col}, {row: row+1, col: col+1}],
                            player: throwerPlayer,
                            direction: 'horizontal',
                            center: {row: row+1, col: col}
                        };
                    }
                }
            }
        }
        
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < this.game.gridSizeX - 2; col++) {
                
                const topLeft = this.game.grid[row][col];
                const bottomLeft = this.game.grid[row+1][col];
                const topRight = this.game.grid[row][col+2];
                const bottomRight = this.game.grid[row+1][col+2];
                const topMiddle = this.game.grid[row][col+1];
                const bottomMiddle = this.game.grid[row+1][col+1];
                
                if (topLeft && topLeft.type === 'thrower_civilian' &&
                    bottomLeft && bottomLeft.type === 'thrower_civilian' &&
                    topRight && topRight.type === 'thrower_civilian' &&
                    bottomRight && bottomRight.type === 'thrower_civilian' &&
                    !topMiddle && !bottomMiddle &&
                    topLeft.player === bottomLeft.player &&
                    topLeft.player === topRight.player &&
                    topLeft.player === bottomRight.player) {
                    
                    const throwers = [topLeft, bottomLeft, topRight, bottomRight];
                    let hasHexagramUnit = false;
                    for (const thrower of throwers) {
                        if (thrower.formations) {
                            for (const [id, type] of thrower.formations) {
                                if (type === 'hexagram') {
                                    hasHexagramUnit = true;
                                    break;
                                }
                            }
                        }
                        if (hasHexagramUnit) break;
                    }
                    if (hasHexagramUnit) continue;
                    
                    const firstHeight = topLeft.height || 0;
                    let allSameHeight = true;
                    for (const thrower of throwers) {
                        if ((thrower.height || 0) !== firstHeight) {
                            allSameHeight = false;
                            break;
                        }
                    }
                    if (!allSameHeight) continue;
                    
                    let allNotInWater = true;
                    if (this.game.gridManager) {
                        for (const thrower of throwers) {
                            const cellData = this.game.gridManager.getCellData(thrower.row, thrower.col);
                            if (cellData && cellData.terrainType === 'water') {
                                allNotInWater = false;
                                break;
                            }
                        }
                    }
                    if (!allNotInWater) continue;
                    
                    const throwerPlayer = topLeft.player;
                    if (throwerPlayer === player) {
                        return {
                            throwerPieces: [topLeft, bottomLeft, topRight, bottomRight],
                            targetPositions: [{row: row, col: col+1}, {row: row+1, col: col+1}],
                            player: throwerPlayer,
                            direction: 'vertical',
                            center: {row: row, col: col+1}
                        };
                    }
                }
            }
        }
        
        return null;
    }
    
    // 计算投掷者攻击范围
    calculateThrowerAttackRange(targetPositions, center, direction) {
        const attackRange = [];
        
        if (direction === 'horizontal') {
            // 水平阵型：从中间两个位置分别向左右延伸8格
            for (const targetPos of targetPositions) {
                // 向右8格（考虑滚动连接）
                for (let i = 1; i <= 8; i++) {
                    let col = targetPos.col + i;
                    // 如果超出右边界，滚动到左边界
                    if (col >= this.game.gridSizeX) {
                        col = col % this.game.gridSizeX;
                    }
                    const pos = { row: targetPos.row, col: col };
                    // 避免重复添加相同位置
                    if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                        attackRange.push(pos);
                    }
                }
                
                // 向左8格（考虑滚动连接）
                for (let i = 1; i <= 8; i++) {
                    let col = targetPos.col - i;
                    // 如果超出左边界，滚动到右边界
                    if (col < 0) {
                        col = this.game.gridSizeX + (col % this.game.gridSizeX);
                        if (col >= this.game.gridSizeX) {
                            col = col - this.game.gridSizeX;
                        }
                    }
                    const pos = { row: targetPos.row, col: col };
                    // 避免重复添加相同位置
                    if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                        attackRange.push(pos);
                    }
                }
            }
        } else if (direction === 'vertical') {
            // 垂直阵型：从中间两个位置分别向上下延伸8格
            for (const targetPos of targetPositions) {
                // 向下8格（考虑滚动连接）
                for (let i = 1; i <= 8; i++) {
                    let row = targetPos.row + i;
                    // 如果超出下边界，滚动到上边界
                    if (row >= this.game.gridSizeY) {
                        row = row % this.game.gridSizeY;
                    }
                    const pos = { row: row, col: targetPos.col };
                    // 避免重复添加相同位置
                    if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                        attackRange.push(pos);
                    }
                }
                
                // 向上8格（考虑滚动连接）
                for (let i = 1; i <= 8; i++) {
                    let row = targetPos.row - i;
                    // 如果超出上边界，滚动到下边界
                    if (row < 0) {
                        row = this.game.gridSizeY + (row % this.game.gridSizeY);
                        if (row >= this.game.gridSizeY) {
                            row = row - this.game.gridSizeY;
                        }
                    }
                    const pos = { row: row, col: targetPos.col };
                    // 避免重复添加相同位置
                    if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                        attackRange.push(pos);
                    }
                }
            }
        }
        
        return attackRange;
    }
    
    // 检查楔形攻击阵型
    checkWedgeFormations(player, isForActionPoints = false) {
        this.clearWedgeAttackBoxes();
        
        const wedgePositions = new Set();
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && !piece.isDead && piece.player === player && piece.type === 'strong_civilian') {
                    let isInHexagram = false;
                    if (piece.formations) {
                        for (const [id, type] of piece.formations) {
                            if (type === 'hexagram') {
                                isInHexagram = true;
                                break;
                            }
                        }
                    }
                    if (isInHexagram) continue;
                    
                    const wedgeFormation = piece.isInWedgeFormation(this.game.grid, this.game.gridSizeX, this.game.gridSizeY, this.game.gridManager);
                    if (wedgeFormation) {
                        let hasAxeWarrior = false;
                        const directions = [
                            { row: -1, col: 0 }, { row: 1, col: 0 },
                            { row: 0, col: -1 }, { row: 0, col: 1 }
                        ];
                        const emptyRow = wedgeFormation.center.row;
                        const emptyCol = wedgeFormation.center.col;
                        
                        for (const dir of directions) {
                            const checkRow = emptyRow + dir.row;
                            const checkCol = emptyCol + dir.col;
                            if (checkRow >= 0 && checkRow < this.game.gridSizeY &&
                                checkCol >= 0 && checkCol < this.game.gridSizeX) {
                                const neighbor = this.game.grid[checkRow][checkCol];
                                if (neighbor && neighbor.type === 'axe_warrior') {
                                    hasAxeWarrior = true;
                                    break;
                                }
                            }
                        }
                        
                        if (hasAxeWarrior) continue;
                        
                        this.markWedgeAttackBoxForFormation(wedgeFormation);
                        
                        if (isForActionPoints) {
                            piece.formationStatus = true;
                        }
                        
                        wedgePositions.add(`${wedgeFormation.center.row},${wedgeFormation.center.col}`);
                        if (wedgeFormation.missingSide) {
                            wedgePositions.add(`${wedgeFormation.missingSide.row},${wedgeFormation.missingSide.col}`);
                        }
                        
                        this.executeAttack('wedge', wedgeFormation, player, 'strong_civilian_wedge');
                    }
                }
            }
        }
        
        return wedgePositions;
    }
    
    // 标记楔形攻击红框
    markWedgeAttackBoxForFormation(wedgeFormation) {
        const { center, missingSide } = wedgeFormation;
        
        // 计算楔形攻击框的位置和大小
        // 楔形攻击框是1*2的，覆盖中心和缺失方向的位置
        if (missingSide) {
            // 确定攻击框的起始位置（左上角）
            let startRow = Math.min(center.row, missingSide.row);
            let startCol = Math.min(center.col, missingSide.col);
            
            // 计算攻击框的宽度和高度
            let width = Math.abs(center.col - missingSide.col) + 1;
            let height = Math.abs(center.row - missingSide.row) + 1;
            
            // 创建1*2的攻击框
            this.markWedgeAttackBox(startRow, startCol, width, height);
        }
    }
    
    // 统一的攻击执行方法
    executeAttack(attackType, attackData, attackingPlayer, kindHint = null) {
        let attackKey;
        let attackPositions = [];
        let attackPower = 8; // 默认攻击力
        let autoFormation = null;
        let attackedByFormation = false;
        
        if (attackType === 'wedge') {
            // 楔形攻击
            const { center, missingSide } = attackData;
            const wedgePositions = [center];
            if (missingSide) {
                wedgePositions.push(missingSide);
            }
            
            // 对楔形攻击框进行排序，确保相同的攻击框有相同的标识
            wedgePositions.sort((a, b) => {
                if (a.row !== b.row) return a.row - b.row;
                return a.col - b.col;
            });
            
            attackKey = `wedge-${wedgePositions.map(p => `${p.row},${p.col}`).join('-')}`;
            attackPositions = wedgePositions;
            
            // 使用阵型攻击力
            attackPower = center.piece && center.piece.formationAttackPower ? 
                         center.piece.formationAttackPower : 8; // 默认攻击力
        } else if (attackType === 'traditional') {
            // 传统阵型攻击
            attackKey = `${attackData.row},${attackData.col}`;
            
            // 获取2x2方格内的所有位置
            for (let i = 0; i < 4; i++) {
                const r = attackData.row + Math.floor(i / 2);
                const c = attackData.col + (i % 2);
                attackPositions.push({ row: r, col: c });
            }
            
            // 检查阵型中是否有健壮民夫，如果有则使用10点攻击力
            let hasStrongCivilian = false;
            let hasSwiftCivilian = false;
            let civilianCount = 0;
            
            for (let r = attackData.row; r <= attackData.row + 1; r++) {
                for (let c = attackData.col; c <= attackData.col + 1; c++) {
                    if (r < this.game.gridSizeY && c < this.game.gridSizeX) {
                        const piece = this.game.grid[r][c];
                        if (piece && !piece.isDead && piece.player === attackingPlayer) {
                            if (piece.type === 'strong_civilian') {
                                hasStrongCivilian = true;
                            } else if (piece.type === 'swift_civilian') {
                                hasSwiftCivilian = true;
                            } else if (piece.type === 'civilian') {
                                civilianCount++;
                            }
                        }
                    }
                }
            }
            
            // 如果阵型中有健壮民夫，使用10点攻击力
            if (hasStrongCivilian) {
                attackPower = 10;
            } else {
                // 检查是否为纯民夫阵型（只有民夫，没有迅捷民夫）
                if (civilianCount >= 2 && !hasSwiftCivilian) {
                    // 纯民夫阵型：伤害降低到6
                    attackPower = 6;
                } else {
                    // 使用阵型攻击力（取第一个攻击单位的攻击力）
                    const firstPiece = this.game.grid[attackData.row][attackData.col];
                    if (firstPiece) {
                        attackPower = firstPiece.formationAttackPower;
                    }
                }
            }
        }
        
        // 民夫/健壮民夫等“阵型归属”自动攻击：候选阵型 + 自动攻击范围锁定（2026-12-20）
        if (kindHint && this.registry) {
            const candidates = this.getFormations().filter(f => f.player === attackingPlayer && f.kind === kindHint);
            if (attackType === 'wedge') {
                autoFormation = candidates.find(f => f.eye && attackData.center &&
                    f.eye.row === attackData.center.row && f.eye.col === attackData.center.col) || null;
            } else if (attackType === 'traditional') {
                autoFormation = candidates.find(f => {
                    const cells = f.formationAttackCells || [];
                    return cells.length > 0 && cells.every(c =>
                        c.row >= attackData.row && c.row <= attackData.row + 1 &&
                        c.col >= attackData.col && c.col <= attackData.col + 1);
                }) || null;
            }
            if (autoFormation) {
                const effective = this.getEffectiveCellsForFormation(autoFormation);
                // 全员都已锁定到别的阵型 → 本阵型不再贡献自动攻击
                if (!effective.length) return false;
                // 没有任何敌方目标 → 不标记已攻击、不锁定（等目标进入有效范围后再触发首次自动攻击）
                // 注意：盾兵保护范围里的空格也是合法目标（命中该格上的敌方盾牌），不能只按格内单位判断
                const attackerRep = this.game.attackManager && typeof this.game.attackManager._findFormationAttacker === 'function'
                    ? this.game.attackManager._findFormationAttacker(attackPositions, attackingPlayer)
                    : attackPositions.map(pos => this.game.grid[pos.row] && this.game.grid[pos.row][pos.col])
                        .find(p => p && !p.isDead && p.player === attackingPlayer) || null;
                const hasEnemy = attackPositions.some(pos => {
                    const p = this.game.grid[pos.row] && this.game.grid[pos.row][pos.col];
                    if (p) return !p.isDead && p.player !== attackingPlayer;
                    if (!attackerRep || !this.game.battleManager) return false;
                    const shieldBearer = typeof this.game.battleManager.getEnemyShieldBlockingAttack === 'function'
                        ? this.game.battleManager.getEnemyShieldBlockingAttack(pos.row, pos.col, attackerRep)
                        : this.game.battleManager.checkShieldProtectionAtPosition(pos.row, pos.col, attackerRep);
                    return !!(shieldBearer && shieldBearer.player !== attackingPlayer);
                });
                if (!hasEnemy) return false;
            }
        }

        // 检查：只有当阵型中 ALL 单位都已攻击过才跳过
        //（已攻击单位 + 未攻击单位组成的阵型仍可攻击，只标记未攻击的那个）
        let allAttackersMarked = true;
        let anyAttackerFound = false;
        for (const attackPos of attackPositions) {
            if (attackPos.row >= 0 && attackPos.row < this.game.gridSizeY && 
                attackPos.col >= 0 && attackPos.col < this.game.gridSizeX) {
                
                const attackerPiece = this.game.grid[attackPos.row][attackPos.col];
                if (attackerPiece && attackerPiece.player === attackingPlayer) {
                    anyAttackerFound = true;
                    if (!this.game.playerManager.hasUnitAttacked(attackerPiece.id)) {
                        allAttackersMarked = false;
                    }
                }
            }
        }
        if (anyAttackerFound && allAttackersMarked) {
            return; // 所有单位都已攻击过 → 跳过
        }
        
        // 检查是否是健壮民夫的传统攻击，且之前已经使用过楔形攻击（绑定逻辑）
        if (attackType === 'traditional') {
            // 检查该区域是否已经有过健壮民夫的攻击（楔形或传统）
            const strongCivilianAttackKey = `strong_civilian-${attackKey}`;
            if (this.game.playerManager.hasUsedStrongCivilianAttack(strongCivilianAttackKey)) {
                return; // 已经使用过健壮民夫攻击，跳过传统攻击
            }
        }
        
        // ★ 统一委托给 AttackManager
        if (this.game.attackManager && typeof this.game.attackManager.executeFormationAttack === 'function') {
            const managerResult = this.game.attackManager.executeFormationAttack(attackType, {
                attackKey,
                attackPositions,
                attackPower,
                formationType: null
            }, attackingPlayer);
            attackedByFormation = managerResult !== false;
        } else {
            // ── 降级路径 ──
            for (const pos of attackPositions) {
                if (pos.row >= 0 && pos.row < this.game.gridSizeY && 
                    pos.col >= 0 && pos.col < this.game.gridSizeX) {
                    
                    const targetPiece = this.game.grid[pos.row][pos.col];
                    if (!targetPiece || targetPiece.player === attackingPlayer) continue;
                    attackedByFormation = true;
                    // 检查是否已经攻击过该单位
                    if (this.game.hasAttacked(
                        attackingPlayer, 
                        attackKey, 
                        pos.row, pos.col
                    )) {
                        continue; // 已经攻击过该单位
                    }
                    
                    // 计算实际伤害（考虑护甲）
                    let actualDamage = attackPower;
                    
                    // 使用 game 的统一伤害处理方法
                    const attacker = this.game.grid[attackPositions[0].row][attackPositions[0].col];
                    actualDamage = this.game.applyDamageWithShieldProtection(targetPiece, attackPower, attackingPlayer, attacker);
                    
                    // 伤害上限检查
                    const totalDamageToTarget = this.game.playerManager.getDamageToTarget(attackingPlayer, pos.row, pos.col);
                    if (totalDamageToTarget >= 10) {
                        continue;
                    }
                    
                    const remainingDamageAllowance = 10 - totalDamageToTarget;
                    const effectiveDamage = Math.min(actualDamage, remainingDamageAllowance);
                    
                    if (effectiveDamage > 0) {
                        this.game.mouseHandler.showDamageEffect(pos.row, pos.col, effectiveDamage);
                        this.game.playerManager.recordDamageToTarget(attackingPlayer, pos.row, pos.col, effectiveDamage);
                    }
                    
                    let attackerWithImpact = null;
                    for (const attackPos of attackPositions) {
                        const attackerPiece = this.game.grid[attackPos.row][attackPos.col];
                        if (attackerPiece && attackerPiece.player === attackingPlayer) {
                            if (this.game.statusManager.hasStatus(attackerPiece, StatusManager.STATUS_TYPES.IMPACT)) {
                                attackerWithImpact = attackerPiece;
                                break;
                            }
                        }
                    }
                    
                    if (attackerWithImpact && targetPiece.health > 0) {
                        this.applyImpactEffect(attackerWithImpact, targetPiece, pos.row, pos.col, effectiveDamage);
                    }
                    
                    this.game.recordAttack(
                        attackingPlayer, 
                        attackKey, 
                        pos.row, pos.col
                    );
                    
                    // ★ 记录：根据单位类型选择标记策略
                    if (!this.game.playerManager.hasUnitAttacked(`${attackingPlayer}-${attackKey}`)) {
                        this.game.playerManager.recordUnitAttack(`${attackingPlayer}-${attackKey}`);
                        const formUnits = [];
                        for (const ap of attackPositions) {
                            const p = this.game.grid[ap.row]?.[ap.col];
                            if (p && p.player === attackingPlayer) formUnits.push(p);
                        }
                        if (formUnits.length === 0) continue;
                        // 判断是否体系适用单位（剑兵/战斧兵/长矛兵）
                        const isEligible = formUnits.some(u =>
                            ['sword_warrior','axe_warrior','spearman'].includes(u.type)
                        );
                        if (isEligible) {
                            // → 只标记 ONE 个
                            let toMark = null;
                            const sel = this.game.selectedPiece;
                            if (sel) {
                                const match = formUnits.find(u => u.id === sel.id);
                                if (match && !this.game.playerManager.hasUnitAttacked(match.id)) {
                                    toMark = match;
                                }
                            }
                            if (!toMark) {
                                const selPieces = this.game.selectedPieces || [];
                                const multi = formUnits.filter(u =>
                                    selPieces.some(sp => sp.id === u.id)
                                );
                                if (multi.length >= 2) {
                                    const um = multi.filter(u => !this.game.playerManager.hasUnitAttacked(u.id));
                                    if (um.length > 0) toMark = um[Math.floor(Math.random() * um.length)];
                                }
                            }
                            if (!toMark) {
                                const um = formUnits.filter(u => !this.game.playerManager.hasUnitAttacked(u.id));
                                if (um.length > 0) toMark = um[Math.floor(Math.random() * um.length)];
                                else toMark = formUnits[0];
                            }
                            if (toMark) this.game.playerManager.recordUnitAttack(toMark.id);
                        } else {
                            // → 其他单位（民夫等）标记 ALL
                            for (const fu of formUnits) {
                                this.game.playerManager.recordUnitAttack(fu.id);
                            }
                        }
                    }
                    
                    // 记录阵型编组信息
                    this.game.playerManager.recordFormationGroup(attackKey, [...attackPositions], attackingPlayer);
                    
                    // 如果是健壮民夫的攻击，记录到特殊攻击记录中（用于绑定）
                    if (attackType === 'wedge' || attackType === 'traditional') {
                        // 检查是否涉及健壮民夫
                        let hasStrongCivilian = false;
                        for (const attackPos of attackPositions) {
                            const attackerPiece = this.game.grid[attackPos.row][attackPos.col];
                            if (attackerPiece && attackerPiece.player === attackingPlayer && 
                                attackerPiece.type === 'strong_civilian') {
                                hasStrongCivilian = true;
                                break;
                            }
                        }
                        
                        if (hasStrongCivilian) {
                            const strongCivilianAttackKey = `strong_civilian-${attackKey}`;
                            this.game.playerManager.recordStrongCivilianAttack(strongCivilianAttackKey);
                        }
                    }
                    
                    // 更新棋子显示
                    const pieceElement = this.game.getCellElement(pos.row, pos.col).querySelector('.piece');
                    if (pieceElement) {
                        let displayText = `${targetPiece.player} (${targetPiece.health})`;
                        if (targetPiece.armor && targetPiece.armor.durability > 0) {
                            displayText += ` [${targetPiece.armor.value}/${targetPiece.armor.durability}]`;
                        }
                        pieceElement.textContent = displayText;
                        
                        this.game.updateHealthBar(pieceElement, targetPiece);
                    }
                }
            }
        }
        
        this.game.emitOperation('attack', { attackType, attackPositions, attackingPlayer });

        // 首次自动攻击实际发生后：本次阵型成员锁定到该阵型范围；已锁定到其它阵型的成员保持原锁
        if (autoFormation && attackedByFormation) {
            const members = (autoFormation.memberIds || []).map(id => this._findBoardPieceById(id)).filter(Boolean);
            for (const member of members) {
                if (this.getAutoAttackLock(member)) continue;
                const option = this._autoOptionForFormation(member, autoFormation);
                if (option) this.lockAutoAttackRange(member, option);
            }
        }
        return attackedByFormation;
    }
    
    applyImpactEffect(attacker, target, targetRow, targetCol, damage) {
        const directionOffsets = {
            'right': { row: 0, col: 1 },
            'left': { row: 0, col: -1 },
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 },
            'up-left': { row: -1, col: -1 },
            'up-right': { row: -1, col: 1 },
            'down-left': { row: 1, col: -1 },
            'down-right': { row: 1, col: 1 }
        };
        
        const attackerDir = attacker.direction || 'right';
        const offset = directionOffsets[attackerDir] || { row: 0, col: 1 };
        
        const impactResistance = this.game.statusManager.getImpactResistance(target);
        const pushDistance = Math.max(0, 1 - impactResistance);
        
        if (pushDistance <= 0) {
            return;
        }
        
        const behindRow = targetRow + offset.row * pushDistance;
        const behindCol = targetCol + offset.col * pushDistance;
        
        if (behindRow < 0 || behindRow >= this.game.gridSizeY || 
            behindCol < 0 || behindCol >= this.game.gridSizeX) {
            return;
        }
        
        const unitBehind = this.game.grid[behindRow][behindCol];
        
        if (unitBehind && unitBehind.player !== attacker.player) {
            const actualDamage = this.game.applyDamageWithShieldProtection(unitBehind, damage, attacker.player, attacker);
            if (actualDamage > 0) {
                this.game.mouseHandler.showDamageEffect(behindRow, behindCol, actualDamage);
            }
            
            const pieceElement = this.game.getCellElement(behindRow, behindCol)?.querySelector('.piece');
            if (pieceElement) {
                this.game.updateHealthBar(pieceElement, unitBehind);
            }
            
            this.game.checkAndHandleDeath(behindRow, behindCol);
        } else {
            const pushRow = behindRow;
            const pushCol = behindCol;
            
            // 轻骑兵不能进入山脉格：冲击/推挤落点为 mountain 时只取消这次推挤（伤害已结算，不移动单位），
            // 避免把轻骑兵推到山上或留下半完成位移；其它兵种不受影响。
            let pushBlockedByMountain = false;
            if (target && target.type === 'cavalry') {
                const gm = this.game.gridManager;
                const pushCellData = gm && typeof gm.getCellData === 'function' ? gm.getCellData(pushRow, pushCol) : null;
                pushBlockedByMountain = !!(pushCellData && pushCellData.terrainType === 'mountain');
            }
            
            if (!pushBlockedByMountain && pushRow >= 0 && pushRow < this.game.gridSizeY && 
                pushCol >= 0 && pushCol < this.game.gridSizeX &&
                !this.game.grid[pushRow][pushCol]) {
                
                this.game.grid[pushRow][pushCol] = target;
                this.game.grid[targetRow][targetCol] = null;
                
                target.row = pushRow;
                target.col = pushCol;
                
                const pieceElement = this.game.getCellElement(targetRow, targetCol)?.querySelector('.piece');
                if (pieceElement) {
                    pieceElement.dataset.row = pushRow;
                    pieceElement.dataset.col = pushCol;
                    
                    const targetCell = this.game.getCellElement(pushRow, pushCol);
                    if (targetCell) {
                        targetCell.appendChild(pieceElement);
                    }
                }
            }
        }
    }
    
    // 标记攻击框
    markAttackBox(row, col, type = 'traditional', unitType = null) {
        // 创建新的攻击方框
        const mapContainer = document.getElementById('map-container');
        
        // 检查是否已经存在相同位置的攻击框，如果存在则不再创建
        // 这样可以确保每个位置只显示一个攻击框，避免重复
        const existingBoxes = document.querySelectorAll('.attack-box');
        for (const box of existingBoxes) {
            if (parseInt(box.dataset.row) === row && 
                parseInt(box.dataset.col) === col) {
                // 如果同一位置已经有攻击框，则不再创建
                return; // 已存在相同位置的攻击框，不再创建
            }
        }
        
        const attackBox = document.createElement('div');
        
        // 确定攻击方框属于哪个玩家
        let playerClass = '';
        let playerNumber = '';
        
        if (type === 'traditional') {
            // 传统2x2阵型
            const positions = [
                { row: row, col: col, piece: this.game.grid[row][col] },
                { row: row, col: col + 1, piece: this.game.grid[row][col + 1] },
                { row: row + 1, col: col, piece: this.game.grid[row + 1][col] },
                { row: row + 1, col: col + 1, piece: this.game.grid[row + 1][col + 1] }
            ];
            
            const existingPieces = positions.filter(p => p.piece !== null && !p.piece.isDead);
            
            // 根据单位类型过滤棋子
            let player1Count, player2Count;
            if (unitType) {
                if (unitType === 'civilian') {
                    // 处理民夫和迅捷民夫混合阵型的情况
                    player1Count = existingPieces.filter(p => 
                        p.piece.player === 1 && (p.piece.type === 'civilian' || p.piece.type === 'swift_civilian')
                    ).length;
                    player2Count = existingPieces.filter(p => 
                        p.piece.player === 2 && (p.piece.type === 'civilian' || p.piece.type === 'swift_civilian')
                    ).length;
                } else {
                    player1Count = existingPieces.filter(p => p.piece.player === 1 && p.piece.type === unitType).length;
                    player2Count = existingPieces.filter(p => p.piece.player === 2 && p.piece.type === unitType).length;
                }
            } else {
                player1Count = existingPieces.filter(p => p.piece.player === 1).length;
                player2Count = existingPieces.filter(p => p.piece.player === 2).length;
            }
            
            if (player1Count === 2) {
                playerClass = 'player1';
                playerNumber = '1';
            } else if (player2Count === 2) {
                playerClass = 'player2';
                playerNumber = '2';
            }
            
            // 为传统阵型中的单位设置阵型状态
            // 创建传统阵型的唯一ID（基于阵型位置）
            const formationId = 'traditional-' + row + '-' + col;
            for (const pos of positions) {
                if (pos.piece && !pos.piece.isDead) {
                    pos.piece.formationStatus = true;
                    pos.piece.formations.set(formationId, 'traditional');
                }
            }
        } else if (type === 'wedge') {
            // 楔形阵型 - 需要检查周围单位来确定玩家
            const piece = this.game.grid[row][col];
            if (piece && !piece.isDead) {
                playerClass = piece.player === 1 ? 'player1' : 'player2';
                playerNumber = piece.player.toString();
                
                // 为楔形阵型中的单位设置阵型状态
            // 创建楔形阵型的唯一ID（基于中心位置）
            const formationId = 'wedge-' + row + '-' + col;
            piece.formationStatus = true;
            piece.formations.set(formationId, 'wedge');
            } else {
                // 如果是空位置，检查周围单位
                const directions = [
                    { row: -1, col: 0 }, { row: 1, col: 0 }, { row: 0, col: -1 }, { row: 0, col: 1 }
                ];
                
                for (const dir of directions) {
                    const checkRow = row + dir.row;
                    const checkCol = col + dir.col;
                    if (checkRow >= 0 && checkRow < this.game.gridSizeY && checkCol >= 0 && checkCol < this.game.gridSizeX) {
                        const neighbor = this.game.grid[checkRow][checkCol];
                        if (neighbor && neighbor.type === 'strong_civilian') {
                            playerClass = neighbor.player === 1 ? 'player1' : 'player2';
                            playerNumber = neighbor.player.toString();
                            
                            // 为楔形阵型中的健壮民夫设置阵型状态
            // 创建楔形阵型的唯一ID（基于中心位置）
            const formationId = 'wedge-' + row + '-' + col;
            neighbor.formationStatus = true;
            neighbor.formations.set(formationId, 'wedge');
                            break;
                        }
                    }
                }
            }
        }
        
        // 添加单位类型类名
        const unitTypeClass = unitType ? `unit-${unitType.replace('_', '-')}` : '';
        attackBox.className = `attack-box ${playerClass} ${type} ${unitTypeClass}`;
        attackBox.dataset.row = row;
        attackBox.dataset.col = col;
        attackBox.dataset.player = playerNumber;
        attackBox.dataset.type = type;
        if (unitType) {
            attackBox.dataset.unitType = unitType;
        }
        
        // 隐藏对方攻击红框（只对传统阵型生效，楔形阵型总是可见）
        if (type === 'traditional') {
            if (playerClass === 'player1' && this.game.playerManager.currentPlayerId === 2) {
                attackBox.classList.add('hidden');
            } else if (playerClass === 'player2' && this.game.playerManager.currentPlayerId === 1) {
                attackBox.classList.add('hidden');
            }
        }
        
        // 计算方框位置和大小（基于网格坐标，与棋子同步）
        // 真实 .cell：track = CELL_SIZE + GAP = 32px，从 map 原点起（grid 边框不再占布局）
        const cellSize = 32;
        const gap = 0;
        
        if (type === 'traditional') {
            // 传统2x2阵型
            const left = col * (cellSize + gap);
            const top = row * (cellSize + gap);
            const size = 2 * (cellSize + gap);
            
            attackBox.style.left = left + 'px';
            attackBox.style.top = top + 'px';
            attackBox.style.width = size + 'px';
            attackBox.style.height = size + 'px';
        } else if (type === 'wedge') {
            // 楔形阵型 - 单个格子
            const left = col * (cellSize + gap);
            const top = row * (cellSize + gap);
            const size = cellSize + gap;
            
            attackBox.style.left = left + 'px';
            attackBox.style.top = top + 'px';
            attackBox.style.width = size + 'px';
            attackBox.style.height = size + 'px';
        }
        
        // 将攻击红框添加到地图容器中，使其与棋子同步变换
        mapContainer.appendChild(attackBox);
    }
    
    // 标记楔形攻击框（1*2）
    markWedgeAttackBox(row, col, width, height) {
        // 创建新的攻击方框
        const mapContainer = document.getElementById('map-container');
        const attackBox = document.createElement('div');
        
        // 确定攻击方框属于哪个玩家
        let playerClass = '';
        let playerNumber = '';
        
        // 检查攻击框内的单位来确定玩家
        for (let r = row; r < row + height; r++) {
            for (let c = col; c < col + width; c++) {
                if (r >= 0 && r < this.game.gridSizeY && c >= 0 && c < this.game.gridSizeX) {
                    const piece = this.game.grid[r][c];
                    if (piece && !piece.isDead) {
                        playerClass = piece.player === 1 ? 'player1' : 'player2';
                        playerNumber = piece.player.toString();
                        break;
                    }
                }
            }
            if (playerClass) break;
        }
        
        // 如果没有找到单位，检查周围单位
        if (!playerClass) {
            const directions = [
                { row: -1, col: 0 }, { row: 1, col: 0 }, { row: 0, col: -1 }, { row: 0, col: 1 }
            ];
            
            for (const dir of directions) {
                for (let r = row; r < row + height; r++) {
                    for (let c = col; c < col + width; c++) {
                        const checkRow = r + dir.row;
                        const checkCol = c + dir.col;
                        if (checkRow >= 0 && checkRow < this.game.gridSizeY && checkCol >= 0 && checkCol < this.game.gridSizeX) {
                            const neighbor = this.game.grid[checkRow][checkCol];
                            if (neighbor && neighbor.type === 'strong_civilian') {
                                playerClass = neighbor.player === 1 ? 'player1' : 'player2';
                                playerNumber = neighbor.player.toString();
                                break;
                            }
                        }
                    }
                    if (playerClass) break;
                }
                if (playerClass) break;
            }
        }
        
        attackBox.className = `attack-box ${playerClass} wedge`;
        attackBox.dataset.row = row;
        attackBox.dataset.col = col;
        attackBox.dataset.player = playerNumber;
        attackBox.dataset.type = 'wedge';
        
        // 计算方框位置和大小（基于网格坐标，与棋子同步）
        // 真实 .cell：track = CELL_SIZE + GAP = 32px，从 map 原点起（grid 边框不再占布局）
        const cellSize = 32;
        const gap = 0;
        
        // 楔形攻击框是1*2的
        const left = col * (cellSize + gap);
        const top = row * (cellSize + gap);
        const boxWidth = width * (cellSize + gap);
        const boxHeight = height * (cellSize + gap);
        
        attackBox.style.left = left + 'px';
        attackBox.style.top = top + 'px';
        attackBox.style.width = boxWidth + 'px';
        attackBox.style.height = boxHeight + 'px';
        
        // 将攻击红框添加到地图容器中，使其与棋子同步变换
        mapContainer.appendChild(attackBox);
    }
    
    // 清除所有攻击框
    clearAttackBox() {
        const attackBoxes = document.querySelectorAll('.attack-box');
        attackBoxes.forEach(box => box.remove());
    }
    
    // 清除楔形攻击框
    clearWedgeAttackBoxes() {
        const wedgeBoxes = document.querySelectorAll('.attack-box.wedge');
        wedgeBoxes.forEach(box => box.remove());
    }
    
    // 检测六芒星魔法阵（包括轴对称版本）
    checkHexagramFormation(startRow, startCol) {
        // 检查起始位置是否有效（确保5x5范围在网格内）
        if (startRow + 4 >= this.game.gridSizeY || startCol + 4 >= this.game.gridSizeX) {
            return false;
        }
        
        // 定义两种轴对称的六芒星位置
        // 0度: (0,1), (0,3), (4,1), (4,3), (2,0), (2,4) - 原始
        // 90度: (1,4), (3,4), (1,0), (3,0), (0,2), (4,2) - 逆时针旋转90度
        const hexagramRotations = [
            // 0度旋转 - 原始
            [
                { relRow: 0, relCol: 1 },  // (0,1)
                { relRow: 0, relCol: 3 },  // (0,3)
                { relRow: 4, relCol: 1 },  // (4,1)
                { relRow: 4, relCol: 3 },  // (4,3)
                { relRow: 2, relCol: 0 },  // (2,0)
                { relRow: 2, relCol: 4 }   // (2,4)
            ],
            // 90度旋转 - 逆时针
            [
                { relRow: 1, relCol: 4 },  // (1,4) - 原(0,1)旋转后
                { relRow: 3, relCol: 4 },  // (3,4) - 原(0,3)旋转后
                { relRow: 1, relCol: 0 },  // (1,0) - 原(4,1)旋转后
                { relRow: 3, relCol: 0 },  // (3,0) - 原(4,3)旋转后
                { relRow: 0, relCol: 2 },  // (0,2) - 原(2,0)旋转后
                { relRow: 4, relCol: 2 }   // (4,2) - 原(2,4)旋转后
            ]
        ];
        
        // 检查所有轴对称版本
        for (const rotation of hexagramRotations) {
            // 获取这六个位置的实际坐标和单位
            const positionsWithUnits = [];
            let hasEmptyPosition = false;
            
            for (const pos of rotation) {
                const row = startRow + pos.relRow;
                const col = startCol + pos.relCol;
                const piece = this.game.grid[row][col];
                
                if (!piece || piece.isDead) {
                    // 如果任意一个关键位置没有单位或单位已死亡，则此旋转版本不成立
                    hasEmptyPosition = true;
                    break;
                }
                
                positionsWithUnits.push({ row, col, piece });
            }
            
            if (hasEmptyPosition) {
                continue;
            }
            
            const firstUnitType = positionsWithUnits[0].piece.type;
            const firstHeight = positionsWithUnits[0].piece.height || 0;
            let hasDifferentType = false;
            let hasDifferentHeight = false;
            
            for (const pos of positionsWithUnits) {
                if (pos.piece.type !== firstUnitType) {
                    hasDifferentType = true;
                    break;
                }
                if ((pos.piece.height || 0) !== firstHeight) {
                    hasDifferentHeight = true;
                    break;
                }
            }
            
            if (hasDifferentType || hasDifferentHeight) {
                continue;
            }
            
            let hasWaterUnit = false;
            if (this.game.gridManager) {
                for (const pos of positionsWithUnits) {
                    const cellData = this.game.gridManager.getCellData(pos.row, pos.col);
                    if (cellData && cellData.terrainType === 'water') {
                        hasWaterUnit = true;
                        break;
                    }
                }
            }
            if (hasWaterUnit) {
                continue;
            }
            
            let hasInvalidBoundaryUnit = false;
            
            // 检查当前旋转版本的边界位置
            const occupiedPositions = new Set();
            for (const pos of rotation) {
                const absRow = startRow + pos.relRow;
                const absCol = startCol + pos.relCol;
                occupiedPositions.add(`${absRow},${absCol}`);
            }
            
            // 检查边界：第一行、最后一行、第一列、最后一列
            // 检查第一行（row = startRow）
            for (let col = 0; col < 5; col++) {
                const absCol = startCol + col;
                const positionKey = `${startRow},${absCol}`;
                if (!occupiedPositions.has(positionKey) && this.game.grid[startRow][absCol]) {
                    hasInvalidBoundaryUnit = true;
                    break;
                }
            }
            
            if (hasInvalidBoundaryUnit) continue;
            
            // 检查最后一行（row = startRow + 4）
            for (let col = 0; col < 5; col++) {
                const absCol = startCol + col;
                const positionKey = `${startRow + 4},${absCol}`;
                if (!occupiedPositions.has(positionKey) && this.game.grid[startRow + 4][absCol]) {
                    hasInvalidBoundaryUnit = true;
                    break;
                }
            }
            
            if (hasInvalidBoundaryUnit) continue;
            
            // 检查第一列（col = startCol）
            for (let row = 0; row < 5; row++) {
                const absRow = startRow + row;
                const positionKey = `${absRow},${startCol}`;
                if (!occupiedPositions.has(positionKey) && this.game.grid[absRow][startCol]) {
                    hasInvalidBoundaryUnit = true;
                    break;
                }
            }
            
            if (hasInvalidBoundaryUnit) continue;
            
            // 检查最后一列（col = startCol + 4）
            for (let row = 0; row < 5; row++) {
                const absRow = startRow + row;
                const positionKey = `${absRow},${startCol + 4}`;
                if (!occupiedPositions.has(positionKey) && this.game.grid[absRow][startCol + 4]) {
                    hasInvalidBoundaryUnit = true;
                    break;
                }
            }
            
            if (hasInvalidBoundaryUnit) continue;
            
            // 如果所有条件都满足，则六芒星魔法阵成立
            return {
                isValid: true,
                centerStartRow: startRow + 1,  // 中心区域起始行 (1,1)相对于start位置
                centerStartCol: startCol + 1,  // 中心区域起始列
                centerEndRow: startRow + 3,    // 中心区域结束行 (3,3)相对于start位置
                centerEndCol: startCol + 3,    // 中心区域结束列
                unitType: firstUnitType,
                player: positionsWithUnits[0].piece.player
            };
        }
        
        // 所有旋转版本都不成立
        return false;
    }
    
    // 清除所有六芒星魔法阵标记
    clearHexagramMarkers() {
        const hexagramBoxes = document.querySelectorAll('.attack-box.hexagram-magic');
        hexagramBoxes.forEach(box => {
            box.remove();
        });
    }
    
    // 标记六芒星魔法阵的中心区域
    markHexagramCenter(startRow, startCol, endRow, endCol, player) {
        const mapContainer = document.getElementById('map-container');
        
        // 创建六芒星魔法阵的特殊攻击框
        const hexagramBox = document.createElement('div');
        hexagramBox.className = `attack-box player${player} hexagram-magic`;
        hexagramBox.dataset.row = startRow;
        hexagramBox.dataset.col = startCol;
        hexagramBox.dataset.player = player.toString();
        hexagramBox.dataset.type = 'hexagram';
        
        // 计算方框位置和大小（覆盖3x3区域）
        // 真实 .cell：track = CELL_SIZE + GAP = 32px，从 map 原点起（grid 边框不再占布局）
        const cellSize = 32;
        const gap = 0;
        
        const left = startCol * (cellSize + gap);
        const top = startRow * (cellSize + gap);
        const width = (endCol - startCol + 1) * (cellSize + gap);
        const height = (endRow - startRow + 1) * (cellSize + gap);
        
        hexagramBox.style.left = left + 'px';
        hexagramBox.style.top = top + 'px';
        hexagramBox.style.width = width + 'px';
        hexagramBox.style.height = height + 'px';
        
        // 将六芒星魔法阵攻击框添加到地图容器中
        mapContainer.appendChild(hexagramBox);
    }
    
    // 检测整个网格中的六芒星魔法阵
    checkAllHexagramFormations() {
        // 清除现有的六芒星魔法阵标记
        this.clearHexagramMarkers();
        
        let hexagramCount = 0;
        // 遍历所有可能的5x5区域起始位置
        for (let row = 0; row <= this.game.gridSizeY - 5; row++) {
            for (let col = 0; col <= this.game.gridSizeX - 5; col++) {
                const result = this.checkHexagramFormation(row, col);
                if (result && result.isValid) {
                    hexagramCount++;
                    this.markHexagramCenter(
                        result.centerStartRow, 
                        result.centerStartCol, 
                        result.centerEndRow, 
                        result.centerEndCol, 
                        result.player
                    );
                }
            }
        }
    }
    
    getFormationDisplayInfo(piece) {
        if (!piece.formations || piece.formations.size === 0) {
            return '不在阵型中';
        }
        
        const formationNames = {
            'traditional': '传统阵型',
            'wedge': '楔形阵型',
            'hexagram': '六芒星阵型',
            'thrower_attack': '投掷阵型'
        };
        
        const formationTypes = new Set();
        for (const [id, type] of piece.formations) {
            formationTypes.add(type);
        }
        
        const displayNames = [];
        for (const type of formationTypes) {
            displayNames.push(formationNames[type] || type);
        }
        
        return displayNames.join(', ');
    }

}
