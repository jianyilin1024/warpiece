class SpearmanManager extends UnitManager {
    constructor(game) {
        super(game);
        this.attacksThisTurn = new Set();
        this.groupsAttackedInOwnTurn = new Set();
        this.groupAttacksThisTurn = new Map();  // 组攻击计数（防止同一楔形重复攻击）
    }
    
    findSpearmanWedgeGroups(player) {
        const groups = [];
        const groupSignatures = new Set();
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && !piece.isDead && piece.type === 'spearman' && piece.player === player) {
                    const wedgeGroups = this.findAllWedgesAtPosition(row, col, player);
                    for (const wedgeGroup of wedgeGroups) {
                        const signature = `${wedgeGroup.direction}-${wedgeGroup.pieces.map(p => p.id).sort().join('-')}`;
                        if (!groupSignatures.has(signature)) {
                            groups.push(wedgeGroup);
                            groupSignatures.add(signature);
                        }
                    }
                }
            }
        }
        
        return groups;
    }
    
    findAllWedgesAtPosition(row, col, player) {
        const centerPiece = this.game.grid[row][col];
        if (!centerPiece || centerPiece.isDead || centerPiece.type !== 'spearman' || centerPiece.player !== player) {
            return [];
        }
        
        const allGroups = [];
        
        const orthogonalGroups = this.findAllOrthogonalWedges(row, col, player, centerPiece);
        allGroups.push(...orthogonalGroups);
        
        const diagonalGroups = this.findAllDiagonalWedges(row, col, player, centerPiece);
        allGroups.push(...diagonalGroups);
        
        return allGroups;
    }
    
    findWedgeAtPosition(row, col, player) {
        const allGroups = this.findAllWedgesAtPosition(row, col, player);
        return allGroups.length > 0 ? allGroups[0] : null;
    }
    
    findAllOrthogonalWedges(row, col, player, centerPiece) {
        const directions = [
            { name: 'up', row: -1, col: 0 },
            { name: 'down', row: 1, col: 0 },
            { name: 'left', row: 0, col: -1 },
            { name: 'right', row: 0, col: 1 }
        ];
        
        const centerHeight = centerPiece.height || 0;
        const foundGroups = [];
        
        for (const dir of directions) {
            const emptyRow = row + dir.row;
            const emptyCol = col + dir.col;
            
            if (emptyRow >= 0 && emptyRow < this.game.gridSizeY &&
                emptyCol >= 0 && emptyCol < this.game.gridSizeX) {
                
                const emptyCell = this.game.grid[emptyRow][emptyCol];
                const canBeEmpty = emptyCell === null || 
                    (emptyCell && emptyCell.player === player && !emptyCell.isDead);
                
                if (canBeEmpty) {
                    let validUnitCount = 0;
                    let formationPieces = [];
                    let missingDirections = [];
                    let allSameHeight = true;
                    let allNotInWater = true;
                    
                    for (const checkDir of directions) {
                        const checkRow = emptyRow + checkDir.row;
                        const checkCol = emptyCol + checkDir.col;
                        
                        if (checkRow >= 0 && checkRow < this.game.gridSizeY &&
                            checkCol >= 0 && checkCol < this.game.gridSizeX) {
                            
                            const neighbor = this.game.grid[checkRow][checkCol];
                            if (neighbor && !neighbor.isDead && neighbor.type === 'spearman' && neighbor.player === player) {
                                const neighborHeight = neighbor.height || 0;
                                if (neighborHeight !== centerHeight) {
                                    allSameHeight = false;
                                }
                                if (this.game.gridManager) {
                                    const cellData = this.game.gridManager.getCellData(checkRow, checkCol);
                                    if (cellData && cellData.terrainType === 'water') {
                                        allNotInWater = false;
                                    }
                                }
                                validUnitCount++;
                                formationPieces.push(neighbor);
                            } else {
                                missingDirections.push(checkDir);
                            }
                        }
                    }
                    
                    if (validUnitCount === 3 && missingDirections.length === 1 && allSameHeight && allNotInWater) {
                        const missingDirection = missingDirections[0];
                        
                        const noSameTypeInExtraCells = this.checkNoSameTypeInExtraCells(
                            emptyRow, emptyCol, missingDirection, player, 'spearman'
                        );
                        
                        if (!noSameTypeInExtraCells) {
                            continue;
                        }
                        
                        const groupId = `spearman_wedge-${formationPieces.map(p => p.id).sort().join('-')}-${missingDirection.name}`;
                        
                        foundGroups.push({
                            id: groupId,
                            pieces: formationPieces,
                            direction: missingDirection.name,
                            frontPiece: formationPieces[0],
                            center: { row: emptyRow, col: emptyCol },
                            isDiagonal: false
                        });
                    }
                }
            }
        }
        
        return foundGroups;
    }
    
    findAllDiagonalWedges(row, col, player, centerPiece) {
        const diagonalDirections = [
            { name: 'up-left', row: -1, col: -1 },
            { name: 'up-right', row: -1, col: 1 },
            { name: 'down-left', row: 1, col: -1 },
            { name: 'down-right', row: 1, col: 1 }
        ];
        
        const centerHeight = centerPiece.height || 0;
        const foundGroups = [];
        
        for (let baseRow = row - 1; baseRow <= row; baseRow++) {
            for (let baseCol = col - 1; baseCol <= col; baseCol++) {
                if (baseRow < 0 || baseRow + 1 >= this.game.gridSizeY ||
                    baseCol < 0 || baseCol + 1 >= this.game.gridSizeX) {
                    continue;
                }
                
                const cells = [
                    { row: baseRow, col: baseCol, dir: 'up-left' },
                    { row: baseRow, col: baseCol + 1, dir: 'up-right' },
                    { row: baseRow + 1, col: baseCol, dir: 'down-left' },
                    { row: baseRow + 1, col: baseCol + 1, dir: 'down-right' }
                ];
                
                let validUnitCount = 0;
                let formationPieces = [];
                let emptyCellInfo = null;
                let allSameHeight = true;
                let allNotInWater = true;
                
                for (const cell of cells) {
                    const piece = this.game.grid[cell.row][cell.col];
                    if (piece && !piece.isDead && piece.type === 'spearman' && piece.player === player) {
                        const pieceHeight = piece.height || 0;
                        if (pieceHeight !== centerHeight) {
                            allSameHeight = false;
                        }
                        if (this.game.gridManager) {
                            const cellData = this.game.gridManager.getCellData(cell.row, cell.col);
                            if (cellData && cellData.terrainType === 'water') {
                                allNotInWater = false;
                            }
                        }
                        validUnitCount++;
                        formationPieces.push(piece);
                    } else if (!piece || (piece && piece.player === player && !piece.isDead)) {
                        if (emptyCellInfo === null) {
                            emptyCellInfo = { row: cell.row, col: cell.col, dir: cell.dir };
                        }
                    }
                }
                
                if (validUnitCount === 3 && emptyCellInfo && allSameHeight && allNotInWater) {
                    const groupId = `spearman_diagonal_wedge-${formationPieces.map(p => p.id).sort().join('-')}-${emptyCellInfo.dir}`;
                    
                    foundGroups.push({
                        id: groupId,
                        pieces: formationPieces,
                        direction: emptyCellInfo.dir,
                        frontPiece: formationPieces[0],
                        center: { row: emptyCellInfo.row, col: emptyCellInfo.col },
                        isDiagonal: true
                    });
                }
            }
        }
        
        return foundGroups;
    }
    
    findOrthogonalWedge(row, col, player, centerPiece) {
        const groups = this.findAllOrthogonalWedges(row, col, player, centerPiece);
        return groups.length > 0 ? groups[0] : null;
    }
    
    findDiagonalWedge(row, col, player, centerPiece) {
        const groups = this.findAllDiagonalWedges(row, col, player, centerPiece);
        return groups.length > 0 ? groups[0] : null;
    }
    
    checkNoSameTypeInExtraCells(emptyRow, emptyCol, missingDirection, player, unitType) {
        const extraCells = this.getExtraCellsForWedge(emptyRow, emptyCol, missingDirection);
        
        for (const cell of extraCells) {
            if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                cell.col >= 0 && cell.col < this.game.gridSizeX) {
                const piece = this.game.grid[cell.row][cell.col];
                if (piece && !piece.isDead && piece.type === unitType && piece.player === player) {
                    return false;
                }
            }
        }
        
        return true;
    }
    
    getExtraCellsForWedge(emptyRow, emptyCol, missingDirection) {
        const cells = [];
        
        const dir = missingDirection.name;
        
        if (dir === 'right') {
            cells.push({ row: emptyRow - 1, col: emptyCol - 1 });
            cells.push({ row: emptyRow + 1, col: emptyCol - 1 });
        } else if (dir === 'left') {
            cells.push({ row: emptyRow - 1, col: emptyCol + 1 });
            cells.push({ row: emptyRow + 1, col: emptyCol + 1 });
        } else if (dir === 'down') {
            cells.push({ row: emptyRow - 1, col: emptyCol - 1 });
            cells.push({ row: emptyRow - 1, col: emptyCol + 1 });
        } else if (dir === 'up') {
            cells.push({ row: emptyRow + 1, col: emptyCol - 1 });
            cells.push({ row: emptyRow + 1, col: emptyCol + 1 });
        }
        
        return cells;
    }
    
    /**
     * 长矛兵在楔形阵中的实际攻击格：
     * 优先取阵型对象切换后的成员攻击范围（FormationRules/registry 的 unitAttackRanges），
     * 没有注册表时退回楔形几何（正交 3/4 格、斜向 2/3 格）。
     */
    getGroupFormationKind(group) {
        return group && group.isDiagonal ? 'spearman_wedge_diagonal' : 'spearman_wedge';
    }

    getGroupFormation(piece, group) {
        const fm = this.game.formationManager;
        if (!fm || typeof fm.findFormation !== 'function') return null;
        try {
            return fm.findFormation(this.getGroupFormationKind(group), piece.player, group.pieces);
        } catch (_) { return null; }
    }

    /** 旧几何兜底：正交 3/4 格、斜向 2/3 格 */
    getLegacyGroupMemberCells(piece, group) {
        const direction = (group && group.direction) || piece.direction || 'right';
        const offset = this.getDirectionOffset(direction);
        const distances = (group && group.isDiagonal) ? [2, 3] : [3, 4];
        const cells = [];
        for (const distance of distances) {
            const row = piece.row + offset.row * distance;
            const col = piece.col + offset.col * distance;
            if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX) {
                cells.push({ row, col });
            }
        }
        return cells;
    }

    /**
     * 自动/阵型组攻击时，该成员在指定楔形组中的有效攻击格：
     *  - 已锁定自动攻击范围的单位：只使用锁定范围（即使另一个候选阵型方向不同）；
     *  - 未锁定：使用该组对应候选阵型的成员范围（首次自动攻击触发后再锁定）；
     *  - 无注册表/无候选阵型：退回旧楔形几何。
     */
    getEffectiveGroupMemberCells(piece, group) {
        const fm = this.game.formationManager;
        if (fm) {
            const lock = typeof fm.getAutoAttackLock === 'function' ? fm.getAutoAttackLock(piece) : null;
            const formation = this.getGroupFormation(piece, group);
            if (lock) {
                // 锁定范围只对首次自动攻击的那个阵型生效；该单位在其它候选阵型中不贡献攻击格。
                // 长矛锁只固定方向：范围按该成员当前位置重新计算（随阵型移动保持前方第 3/4 或 2/3 格）。
                if (!formation || lock.formationId === formation.id) {
                    return fm.getAutoAttackLockCells(piece, lock);
                }
                return [];
            }
            const ranges = formation && formation.unitAttackRanges && formation.unitAttackRanges[String(piece.id)];
            // 阵型对象显式把该成员范围切换为空数组时，必须尊重对象（不能回退旧几何）
            if (formation && formation.unitRangeMode === 'replace' && Array.isArray(ranges)) {
                return ranges.map(c => ({ row: c.row, col: c.col }));
            }
        }
        return this.getLegacyGroupMemberCells(piece, group);
    }

    getMemberAttackCells(piece, group) {
        return this.getEffectiveGroupMemberCells(piece, group);
    }

    /**
     * 手动攻击（玩家按空格/右键）可用的全部攻击格：
     *  - 未锁定：该长矛兵所属所有候选阵型范围的并集（X 形阵中心 = 4 个方向共 8 格）；
     *  - 已锁定自动攻击范围：仅锁定范围；
     *  - 无阵型/无注册表：回退旧几何。
     */
    getManualAttackCells(piece) {
        const fm = this.game.formationManager;
        if (fm && typeof fm.getMemberAttackRanges === 'function') {
            const ranges = fm.getMemberAttackRanges(piece);
            if (Array.isArray(ranges)) return ranges.map(c => ({ row: c.row, col: c.col }));
        }
        const group = this.findSpearmanWedgeGroups(piece.player).find(g => g.pieces.some(p => p.id === piece.id));
        return group ? this.getLegacyGroupMemberCells(piece, group) : [];
    }

    getAttackPositions(group) {
        const positions = [];
        const byKey = new Map();

        for (const piece of group.pieces) {
            for (const cell of this.getEffectiveGroupMemberCells(piece, group)) {
                if (cell.row < 0 || cell.row >= this.game.gridSizeY ||
                    cell.col < 0 || cell.col >= this.game.gridSizeX) continue;
                const key = `${cell.row},${cell.col}`;
                let entry = byKey.get(key);
                if (!entry) {
                    entry = {
                        row: cell.row,
                        col: cell.col,
                        distance: Math.max(Math.abs(cell.row - piece.row), Math.abs(cell.col - piece.col)),
                        fromPiece: piece,
                        // 同一格可能被多名成员的有效范围覆盖：保留全部实际贡献者，动画/锁定不能只看首个成员
                        fromPieces: [piece]
                    };
                    byKey.set(key, entry);
                    positions.push(entry);
                } else if (!entry.fromPieces.includes(piece)) {
                    entry.fromPieces.push(piece);
                }
            }
        }

        return positions;
    }
    
    hasShieldBearerInPath(group) {
        // 以各成员当前有效攻击格（锁定时只算锁定方向）判断射线上是否有敌方立盾盾兵
        return this.getShieldBearerPositions(group).length > 0;
    }
    
    getShieldBearerPositions(group) {
        const positions = [];
        const byKey = new Map();

        for (const piece of group.pieces) {
            for (const cell of this.getEffectiveGroupMemberCells(piece, group)) {
                const targetRow = cell.row;
                const targetCol = cell.col;
                if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                    targetCol < 0 || targetCol >= this.game.gridSizeX) continue;
                const targetPiece = this.game.grid[targetRow][targetCol];
                if (!targetPiece || targetPiece.isDead ||
                    targetPiece.type !== 'shield_bearer' ||
                    targetPiece.shieldMode !== 'erected' ||
                    targetPiece.player === piece.player) continue;
                const key = `${targetRow},${targetCol}`;
                let entry = byKey.get(key);
                if (!entry) {
                    entry = {
                        row: targetRow,
                        col: targetCol,
                        distance: Math.max(Math.abs(targetRow - piece.row), Math.abs(targetCol - piece.col)),
                        fromPiece: piece,
                        fromPieces: [piece],
                        piece: targetPiece
                    };
                    byKey.set(key, entry);
                    positions.push(entry);
                } else if (!entry.fromPieces.includes(piece)) {
                    entry.fromPieces.push(piece);
                }
            }
        }
        
        return positions;
    }
    
    calculateDamage(attacker, target) {
        const attackerMoveDistance = this.game.movementManager.getMoveDistance(attacker.id);
        const targetMoveDistance = this.game.movementManager.getMoveDistance(target.id);
        const x = attackerMoveDistance + targetMoveDistance;
        
        const baseDamage = 6;
        const bonusDamage = x * (Math.floor(x / 4) + 1);
        
        return baseDamage + bonusDamage;
    }
    
    canAttack(piece) {
        // 长矛兵必须在楔形阵型中才能攻击
        const pieceObj = typeof piece === 'string' ? this._getPieceById(piece) : piece;
        if (!pieceObj) return false;
        
        if (this.attacksThisTurn.has(pieceObj.id)) return false;
        
        const hasFormation = (pieceObj.formations && pieceObj.formations.size > 0) ||
            this.findWedgeAtPosition(pieceObj.row, pieceObj.col, pieceObj.player);
        return !!hasFormation;
    }
    
    _getPieceById(id) {
        if (this.game.unitRegistry) return this.game.unitRegistry.getById(id);
        return this.game.pieces.find(p => p.id === id) || null;
    }
    
    recordAttack(pieceKey) {
        this.attacksThisTurn.add(pieceKey);
    }
    
    // 组攻击计数（防同一楔形重复攻击，每回合每组 ≤1 次）
    canGroupAttack(groupId) {
        const attacks = this.groupAttacksThisTurn.get(groupId) || 0;
        return attacks < 1;
    }
    
    recordGroupAttack(groupId) {
        const attacks = this.groupAttacksThisTurn.get(groupId) || 0;
        this.groupAttacksThisTurn.set(groupId, attacks + 1);
    }
    
    executeAttack(piece) {
        const pieceKey = piece.id;
        
        if (!this.canAttack(pieceKey)) {
            return false;
        }

        // 长矛兵必须在楔形阵型中才能攻击 — 查找单位所属阵型
        const player = piece.player;
        const groups = this.findSpearmanWedgeGroups(player);
        const group = groups.find(g => g.pieces.some(p => p.id === piece.id));
        if (!group) {
            return false;
        }
        
        // ★ 使用阵型方向，不是 piece.direction（单位自身朝向可能与阵型方向不同）
        // 攻击格来自阵型对象切换后的成员攻击范围；没有注册表时退回楔形几何
        // 手动攻击：使用该长矛兵所有候选阵型范围的并集（已锁定时仅锁定范围）
        const targetCells = [];
        for (const cell of this.getManualAttackCells(piece)) {
            const targetRow = cell.row;
            const targetCol = cell.col;

            if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                targetCol >= 0 && targetCol < this.game.gridSizeX) {

                const targetPiece = this.game.grid[targetRow][targetCol];
                if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                    targetCells.push({ row: targetRow, col: targetCol });
                }
            }
        }
        
        if (targetCells.length === 0) {
            return false;
        }
        
        const damage = piece.attackPower || 8;
        
        const attackResults = this.emitAttackToCells(piece, targetCells, {
            baseDamage: damage
        });
        
        // 0 伤命中（盾/护甲吸收、回合外首次免疫、挂状态）同样是已执行攻击：
        // 锁本回合已攻击，避免服务端与客户端同时允许同回合第二次攻击。
        const hitAny = attackResults.hits.some(hit => !!(hit && hit.entity));
        const acted = attackResults.totalDamage > 0 || hitAny;
        if (acted) {
            this.playAttackAnimation(piece, group.direction);
            this.recordAttack(pieceKey);
            this.groupsAttackedInOwnTurn.add(`p${piece.player}`);
        }
        
        return acted;
    }
    
    /**
     * 获取该长矛兵在阵型方向上的攻击目标列表（范围攻击：3-4 格都可能命中）
     * @param {Object} spearman
     * @returns {{targets:Array, direction:string}|null}
     */
    getFormationAttackInfo(spearman) {
        const player = spearman.player;
        const groups = this.findSpearmanWedgeGroups(player);
        if (groups.length === 0) return null;
        
        const group = groups.find(g => g.pieces.some(p => p.id === spearman.id));
        if (!group) return null;
        
        const direction = group.direction;
        const targets = [];

        // 手动攻击目标：多方向候选范围并集（自动攻击锁定后仅锁定范围）
        for (const cell of this.getManualAttackCells(spearman)) {
            const targetRow = cell.row;
            const targetCol = cell.col;
            if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                targetCol < 0 || targetCol >= this.game.gridSizeX) continue;

            const targetPiece = this.game.grid[targetRow][targetCol];
            if (!targetPiece || targetPiece.player === player) continue;

            const attackerMove = this.game.movementManager.getMoveDistance(spearman.id);
            const targetMove = this.game.movementManager.getMoveDistance(targetPiece.id);
            const x = attackerMove + targetMove;
            const damage = 6 + x * (Math.floor(x / 4) + 1);

            targets.push({
                targetPiece, targetRow, targetCol,
                distance: Math.max(Math.abs(targetRow - spearman.row), Math.abs(targetCol - spearman.col)),
                damage
            });
        }
        
        return targets.length > 0 ? { targets, direction } : null;
    }
    
    handleAttackKey(selectedUnits) {
        const spearmen = selectedUnits.filter(u => u.type === 'spearman');
        if (spearmen.length === 0) return false;
        
        let attacked = false;
        
        for (const spearman of spearmen) {
            if (!this.canAttack(spearman.id)) continue;
            
            const info = this.getFormationAttackInfo(spearman);
            if (!info) continue;
            
            // ★ 范围攻击：3 格和 4 格都可能命中，逐个执行
            for (const t of info.targets) {
                this.applyDamage(t.targetPiece, t.damage, spearman);
                this.game.checkAndHandleDeath(t.targetRow, t.targetCol);
            }
            
            this.playAttackAnimation(spearman, info.direction);
            this.recordAttack(spearman.id);
            attacked = true;
        }
        
        return attacked;
    }
    
    sortGroupsByPriority(availableGroups, player) {
        const directionPriority = this.getDirectionPriority(player);
        
        for (const item of availableGroups) {
            const { group, hasShieldBearer } = item;
            const direction = group.direction;
            const offset = this.getDirectionOffset(direction);
            const isDiagonal = group.isDiagonal;
            const distances = isDiagonal ? [2, 3] : [3, 4];
            
            let targetCount = 0;
            let effectiveDamage = 0;
            
            if (hasShieldBearer) {
                const shieldPositions = this.getShieldBearerPositions(group);
                targetCount = shieldPositions.length;
                for (const pos of shieldPositions) {
                    const targetPiece = pos.piece;
                    if (targetPiece) {
                        const totalMoveDistance = group.pieces.reduce((sum, p) => {
                            return sum + this.game.movementManager.getMoveDistance(p.id);
                        }, 0) + this.game.movementManager.getMoveDistance(targetPiece.id);
                        const x = totalMoveDistance;
                        const baseDamage = 6;
                        const bonusDamage = (Math.floor(x / 4) + 1) * x;
                        const damage = baseDamage + bonusDamage;
                        effectiveDamage += Math.min(damage, targetPiece.health);
                    }
                }
            } else {
                const targetPositions = new Set();
                for (const pos of this.getAttackPositions(group)) {
                    const targetPiece = this.game.grid[pos.row] && this.game.grid[pos.row][pos.col];
                    if (targetPiece && targetPiece.player !== player) {
                        targetPositions.add(`${pos.row},${pos.col}`);
                    }
                }
                targetCount = targetPositions.size;
                
                for (const posKey of targetPositions) {
                    const [row, col] = posKey.split(',').map(Number);
                    const targetPiece = this.game.grid[row][col];
                    if (targetPiece) {
                        const totalMoveDistance = group.pieces.reduce((sum, p) => {
                            return sum + this.game.movementManager.getMoveDistance(p.id);
                        }, 0) + this.game.movementManager.getMoveDistance(targetPiece.id);
                        const x = totalMoveDistance;
                        const baseDamage = 6;
                        const bonusDamage = (Math.floor(x / 4) + 1) * x;
                        const damage = baseDamage + bonusDamage;
                        effectiveDamage += Math.min(damage, targetPiece.health);
                    }
                }
            }
            
            item.targetCount = targetCount;
            item.effectiveDamage = effectiveDamage;
            item.directionPriority = directionPriority[direction] || 0;
            item.hasShieldBearer = hasShieldBearer;
        }
        
        availableGroups.sort((a, b) => {
            if (a.hasShieldBearer !== b.hasShieldBearer) {
                return a.hasShieldBearer ? 1 : -1;
            }
            
            if (a.targetCount !== b.targetCount) {
                return b.targetCount - a.targetCount;
            }
            
            if (a.effectiveDamage !== b.effectiveDamage) {
                return b.effectiveDamage - a.effectiveDamage;
            }
            
            return a.directionPriority - b.directionPriority;
        });
        
        return availableGroups;
    }
    
    getDirectionPriority(player) {
        if (player === 1) {
            return {
                'right': 1,
                'up-right': 2,
                'up': 3,
                'up-left': 4,
                'left': 5,
                'down-left': 6,
                'down': 7,
                'down-right': 8
            };
        } else {
            return {
                'left': 1,
                'down-left': 2,
                'down': 3,
                'down-right': 4,
                'right': 5,
                'up-right': 6,
                'up': 7,
                'up-left': 8
            };
        }
    }
    
    executeFormationAttack(group) {
        // ★ 组攻击门禁：同一楔形阵型每回合最多攻击 1 次
        if (!this.canGroupAttack(group.id)) {
            return false;
        }
        const direction = group.direction;
        const offset = this.getDirectionOffset(direction);
        const player = group.pieces[0].player;
        const isDiagonal = group.isDiagonal;
        const formationKind = isDiagonal ? 'spearman_wedge_diagonal' : 'spearman_wedge';
        // 阵型对象门禁（读档/快照后仍能阻止已用过的阵型再次攻击）
        if (this.game.formationManager && this.game.formationManager.canFormationAttack &&
            this.game.formationManager.canFormationAttack(formationKind, player, group.pieces) === false) {
            return false;
        }
        
        const distances = isDiagonal ? [2, 3] : [3, 4];
        
        const hasShieldBearer = this.hasShieldBearerInPath(group);
        
        if (hasShieldBearer) {
            const shieldPositions = this.getShieldBearerPositions(group);
            let attacked = false;
            const hitPieces = new Set();
            
            for (const pos of shieldPositions) {
                const targetPiece = pos.piece;
                const totalMoveDistance = group.pieces.reduce((sum, p) => {
                    return sum + this.game.movementManager.getMoveDistance(p.id);
                }, 0) + this.game.movementManager.getMoveDistance(targetPiece.id);
                
                const x = totalMoveDistance;
                const baseDamage = 6;
                const bonusDamage = (Math.floor(x / 4) + 1) * x;
                const damage = baseDamage + bonusDamage;
                
                this.applyDamage(targetPiece, damage, group.pieces[0]);
                
                this.game.checkAndHandleDeath(pos.row, pos.col);
                attacked = true;
                if (pos.fromPiece) hitPieces.add(pos.fromPiece);
                for (const p of (pos.fromPieces || [])) hitPieces.add(p);
            }
            
            if (attacked) {
                // 与普通分支一致：同一楔形每回合只能攻击一次，否则盾兵目标会被无限重复攻击
                this.recordGroupAttack(group.id);
                if (this.game.formationManager && this.game.formationManager.markFormationAttack) {
                    this.game.formationManager.markFormationAttack(formationKind, player, group.pieces);
                }
                if (this.game.formationManager && typeof this.game.formationManager.lockGroupAutoAttack === 'function') {
                    // 逐单位锁定：只锁实际命中盾兵格子的成员（相对范围随当前位置计算）
                    this.game.formationManager.lockGroupAutoAttack(group.pieces, formationKind, player, hitPieces);
                }
                // 仅让实际命中目标的成员播放攻击动画；同组未贡献攻击格的成员保持不动
                for (const piece of group.pieces) {
                    if (hitPieces.has(piece)) this.playAttackAnimation(piece, group.direction);
                }
            }
            
            return attacked;
        }
        
        let attacked = false;
        const attackedPositions = new Set();
        const hitPieces = new Set();

        // 攻击格由阵型对象切换后的成员范围提供（fallback 为楔形几何）
        for (const pos of this.getAttackPositions(group)) {
            const targetRow = pos.row;
            const targetCol = pos.col;
            const posKey = `${targetRow},${targetCol}`;

            if (attackedPositions.has(posKey)) continue;

            if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                targetCol >= 0 && targetCol < this.game.gridSizeX) {

                const targetPiece = this.game.grid[targetRow][targetCol];
                if (targetPiece && targetPiece.player !== player) {
                    const totalMoveDistance = group.pieces.reduce((sum, p) => {
                        return sum + this.game.movementManager.getMoveDistance(p.id);
                    }, 0) + this.game.movementManager.getMoveDistance(targetPiece.id);

                    const x = totalMoveDistance;
                    const baseDamage = 6;
                    const bonusDamage = (Math.floor(x / 4) + 1) * x;
                    const damage = baseDamage + bonusDamage;

                    this.applyDamage(targetPiece, damage, group.pieces[0]);

                    this.game.checkAndHandleDeath(targetRow, targetCol);
                    attacked = true;
                    attackedPositions.add(posKey);
                    if (pos.fromPiece) hitPieces.add(pos.fromPiece);
                    for (const p of (pos.fromPieces || [])) hitPieces.add(p);
                }
            }
        }
        
        if (attacked) {
            this.recordGroupAttack(group.id);
            if (this.game.formationManager && this.game.formationManager.markFormationAttack) {
                this.game.formationManager.markFormationAttack(formationKind, player, group.pieces);
            }
            if (this.game.formationManager && typeof this.game.formationManager.lockGroupAutoAttack === 'function') {
                // 逐单位锁定：只锁实际命中目标的成员；同级未命中成员不因本次攻击被固定方向
                this.game.formationManager.lockGroupAutoAttack(group.pieces, formationKind, player, hitPieces);
            }
            // 只播放真正出招（有攻击格命中目标）的成员动画，避免“一人触发、全组播放”
            for (const piece of group.pieces) {
                if (hitPieces.has(piece)) this.playAttackAnimation(piece, group.direction);
            }
        }
        
        return attacked;
    }
    
    showAttackIndicators(pieceOrPieces) {
        const pieces = Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces];
        if (pieces.length === 0) {
            this.clearOwnIndicators();
            return 0;
        }

        const player = pieces[0].player;
        const fm = this.game.formationManager;
        const allGroups = this.findSpearmanWedgeGroups(player);
        const seen = new Set();
        const cells = [];
        const style = { backgroundColor: 'rgba(255, 150, 0, 0.35)', border: '2px solid rgba(255, 150, 0, 0.7)' };
        const addCell = (row, col) => {
            const key = `${row},${col}`;
            if (seen.has(key)) return;
            seen.add(key);
            cells.push({ row, col, style });
        };

        // 只显示“选中单位自己”的攻击范围（候选阵型并集；自动锁定后仅锁定范围）；
        // 旧实现会把同阵型其他成员的范围也一并画出，X 形阵选中中心时会混入其它楔形成员的范围。
        for (const piece of pieces) {
            if (!piece) continue;
            const groups = allGroups.filter(g => g.pieces.some(p => p.id === piece.id));
            const shieldGroups = groups.filter(g => this.hasShieldBearerInPath(g));
            const normalGroups = groups.filter(g => !shieldGroups.includes(g));

            if (shieldGroups.length > 0) {
                // 有盾兵挡在阵前时，展示盾兵实际能护到的格子（未挡的阵型组仍展示该单位范围）
                for (const group of shieldGroups) {
                    for (const pos of this.getShieldBearerPositions(group)) addCell(pos.row, pos.col);
                }
                for (const group of normalGroups) {
                    for (const cell of this.getEffectiveGroupMemberCells(piece, group)) addCell(cell.row, cell.col);
                }
                continue;
            }

            let own = null;
            if (fm && typeof fm.getMemberAttackRanges === 'function') {
                const ranges = fm.getMemberAttackRanges(piece);
                if (Array.isArray(ranges)) own = ranges;
            }
            if (Array.isArray(own)) {
                for (const cell of own) addCell(cell.row, cell.col);
            } else {
                for (const group of groups) {
                    for (const cell of this.getLegacyGroupMemberCells(piece, group)) addCell(cell.row, cell.col);
                }
            }
        }
        return this.showRangeCells(cells, { className: 'attack-indicator spear-attack' });
    }
    
    getDirectionRotation(direction) {
        const rotations = {
            'up': -45,
            'down': 135,
            'left': -135,
            'right': 45,
            'up-left': -90,
            'up-right': 0,
            'down-left': 180,
            'down-right': 90
        };
        return rotations[direction] || 0;
    }
    
    playAttackAnimation(piece, direction) {
        const piecesLayer = document.getElementById('pieces-layer');
        if (!piecesLayer) return;
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        // ★ 回退动画：无论武将 overlay 是否存在，总是闪一下 piece 元素
        if (pieceElement) {
            pieceElement.classList.add('attack-flash');
            setTimeout(() => pieceElement.classList.remove('attack-flash'), 300);
        }
        
        const spearOverlay = pieceElement ? pieceElement.querySelector('.spear-overlay') : null;
        if (!spearOverlay) return;  // 没有矛 overlay 时，回退动画（attack-flash）已播放
        
        const attackRotation = this.getDirectionRotation(direction);
        
        const offset = this.getDirectionOffset(direction);
        const translateDistance = 15;
        const translateX = offset.col * translateDistance;
        const translateY = offset.row * translateDistance;
        
        spearOverlay.style.transition = 'transform 0.15s ease-out';
        spearOverlay.style.transform = `rotate(${attackRotation}deg)`;
        
        setTimeout(() => {
            spearOverlay.style.transition = 'transform 0.1s ease-out';
            spearOverlay.style.transform = `translate(${translateX}px, ${translateY}px) rotate(${attackRotation}deg)`;
        }, 250);
        
        setTimeout(() => {
            spearOverlay.style.transition = 'transform 0.1s ease-out';
            spearOverlay.style.transform = `rotate(${attackRotation}deg)`;
        }, 350);
        
        setTimeout(() => {
            spearOverlay.style.transition = 'transform 0.15s ease-out';
            spearOverlay.style.transform = 'rotate(0deg)';
        }, 450);
    }
    
    executeEmptyAttack(piece, targetRow, targetCol) {
        const attackRange = this.getAttackRange(piece);
        
        if (!attackRange.some(t => t.row === targetRow && t.col === targetCol)) return false;
        
        const direction = this.getDirectionFromPositions(piece.row, piece.col, targetRow, targetCol);
        this.playAttackAnimation(piece, direction);
        
        return true;
    }
    
    resetTurnUsage(player) {
        const keysToDelete = [];
        for (const key of this.attacksThisTurn) {
            if (typeof key === 'string') {
                if (key.startsWith('spearman_wedge-')) {
                    keysToDelete.push(key);
                } else if (!key.includes('-')) {
                    const piece = this.game.unitRegistry ? this.game.unitRegistry.getByName(key) : this.game.pieces.find(p => p.name === key);
                    if (piece && piece.player === player) {
                        keysToDelete.push(key);
                    }
                }
            }
        }
        for (const key of keysToDelete) {
            this.attacksThisTurn.delete(key);
        }
        
        this.groupAttacksThisTurn.clear();
        this.groupsAttackedInOwnTurn.delete(`p${player}`);
    }
    
    markSpearmanFormations(player, isForActionPoints = false) {
        const groups = this.findSpearmanWedgeGroups(player);
        
        for (const group of groups) {
            for (const piece of group.pieces) {
                if (isForActionPoints) {
                    piece.formationStatus = true;
                }
                if (!piece.formations) {
                    piece.formations = new Map();
                }
                piece.formations.set(group.id, 'spearman_wedge');
            }
        }
    }
    
    checkAndExecuteOutOfTurnAttacks(movingPiece) {
        if (!movingPiece) return;
        
        const opponentPlayer = movingPiece.player;
        const currentPlayer = opponentPlayer === 1 ? 2 : 1;
        
        const groups = this.findSpearmanWedgeGroups(currentPlayer);
        
        for (const group of groups) {
            // 同一楔形每回合最多攻击一次：移动路径上的 checkForAttacks 已触发过本组自动攻击时，
            // 回合外迎击不再重复出招（否则同一次移动会播两次动画/结算两次伤害）。
            if (this.canGroupAttack && !this.canGroupAttack(group.id)) continue;
            const direction = group.direction;
            const attackers = [];
            if (this.hasShieldBearerInPath(group)) {
                const shieldPositions = this.getShieldBearerPositions(group);
                for (const pos of shieldPositions) {
                    if (pos.row === movingPiece.row && pos.col === movingPiece.col) {
                        for (const p of (pos.fromPieces || [pos.fromPiece])) {
                            if (p && !attackers.includes(p)) attackers.push(p);
                        }
                    }
                }
            } else {
                for (const piece of group.pieces) {
                    for (const cell of this.getMemberAttackCells(piece, group)) {
                        if (cell.row === movingPiece.row && cell.col === movingPiece.col) {
                            if (!attackers.includes(piece)) attackers.push(piece);
                            break;
                        }
                    }
                }
            }
            if (attackers.length === 0) continue;
            // 只让攻击格实际覆盖到该移动单位的成员触发并播放动画；锁定也只落在这些成员上
            this.executeOutOfTurnAttack(group, movingPiece, direction, attackers);
            return;
        }
    }
    
    executeOutOfTurnAttack(group, targetPiece, direction, triggeringPiece = null) {
        const player = group.pieces[0].player;
        const targetRow = targetPiece.row;
        const targetCol = targetPiece.col;
        // 触发本次迎击的成员：调用方可传单个成员或成员数组；直接调用未传时按有效攻击格反推全部命中者
        const rawTrigger = triggeringPiece == null
            ? []
            : (Array.isArray(triggeringPiece) ? triggeringPiece
                : (triggeringPiece instanceof Set ? Array.from(triggeringPiece) : [triggeringPiece]));
        let attackerPieces = rawTrigger.filter(piece => piece && group.pieces.includes(piece));
        if (attackerPieces.length === 0) {
            if (this.hasShieldBearerInPath(group)) {
                for (const pos of this.getShieldBearerPositions(group)) {
                    if (pos.row !== targetRow || pos.col !== targetCol) continue;
                    for (const p of (pos.fromPieces || [pos.fromPiece])) {
                        if (p && group.pieces.includes(p) && !attackerPieces.includes(p)) attackerPieces.push(p);
                    }
                }
            } else {
                for (const piece of group.pieces) {
                    if (this.getMemberAttackCells(piece, group).some(cell => cell.row === targetRow && cell.col === targetCol) &&
                        !attackerPieces.includes(piece)) {
                        attackerPieces.push(piece);
                    }
                }
            }
        }
        if (attackerPieces.length === 0) attackerPieces = group.pieces[0] ? [group.pieces[0]] : [];
        const attackerSet = new Set(attackerPieces);
        const formationKind = this.getGroupFormationKind(group);

        // 首次自动攻击（含回合外迎击）后，只把实际触发迎击的成员锁定到该阵型方向（相对范围随当前位置）
        if (this.game.formationManager && typeof this.game.formationManager.lockGroupAutoAttack === 'function') {
            this.game.formationManager.lockGroupAutoAttack(group.pieces, formationKind, player, attackerSet);
        }
        // 与阵型自动攻击共用「每回合每组 ≤1 次」门禁与阵型对象消耗状态
        this.recordGroupAttack(group.id);
        if (this.game.formationManager && typeof this.game.formationManager.markFormationAttack === 'function') {
            this.game.formationManager.markFormationAttack(formationKind, player, group.pieces);
        }
        
        const attackerMoveDistance = this.game.movementManager.getMoveDistance(group.pieces[0].id);
        
        const targetMoveDistance = this.game.movementManager.getMoveDistance(targetPiece.id);
        
        const x = attackerMoveDistance + targetMoveDistance;
        const baseDamage = 6;
        const bonusDamage = x * (Math.floor(x / 4) + 1);
        const damage = baseDamage + bonusDamage;
        
        this.applyDamage(targetPiece, damage, group.pieces[0]);
        
        // 只有实际在该目标格上出招的成员播放动画，其他成员状态/伤害/计数不变
        for (const piece of attackerSet) this.playAttackAnimation(piece, direction);
        
        this.game.checkAndHandleDeath(targetRow, targetCol);
    }
    
}

window.SpearmanManager = SpearmanManager;
