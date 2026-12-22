// 象兵有近战践踏（正前方 3x3 扇形）和远程直线两种攻击形态；
// 两者共用 elephantHasAttackedThisTurn，保证一回合只攻击一次。
const ELEPHANT_MELEE_ENABLED = true;

class ElephantWarriorManager extends UnitManager {
    showAttackIndicators(piece) {
        if (!piece || !piece.direction) {
            this.clearOwnIndicators();
            return 0;
        }
        const offset = this.getDirectionOffset(piece.direction);
        const directionCell = this.getDirectionCell(piece.occupiedCells);
        if (!directionCell) {
            this.clearOwnIndicators();
            return 0;
        }

        const hostileStyle = { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.3)' };
        const baseStyle = { left: '-1px', top: '-1px', width: '30px', height: '30px', zIndex: '1' };

        // 远程：16 格射线，遇敌/敌方建筑即停
        const rangedCells = [];
        if (!piece.elephantHasAttackedThisTurn) {
            for (let i = 1; i <= 16; i++) {
                const row = directionCell.row + offset.row * i;
                const col = directionCell.col + offset.col * i;
                if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) break;

                const targetPiece = this.game.grid[row] && this.game.grid[row][col];
                const targetBase = this.game.structureManager.getLocationBase(row, col);
                const trainingCamp = this.game.structureManager.getTrainingCampAt(row, col);
                const hostile = (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player)
                    || (targetBase && targetBase.player !== piece.player)
                    || (trainingCamp && trainingCamp.player !== piece.player);

                rangedCells.push({
                    row, col,
                    style: hostile ? hostileStyle : { border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.2)' }
                });
                if (hostile) break;
            }
        }

        // 近战：方向格前方 3x3 扇形（默认关闭，见文件顶部说明）
        const meleeCells = [];
        if (ELEPHANT_MELEE_ENABLED && !piece.elephantHasAttackedThisTurn) {
            const centerRow = directionCell.row + offset.row;
            const centerCol = directionCell.col + offset.col;
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    const row = centerRow + dr;
                    const col = centerCol + dc;
                    if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) continue;

                    const targetPiece = this.game.grid[row] && this.game.grid[row][col];
                    const targetBase = this.game.structureManager.getLocationBase(row, col);
                    const trainingCamp = this.game.structureManager.getTrainingCampAt(row, col);
                    const hostile = (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player)
                        || (targetBase && targetBase.player !== piece.player)
                        || (trainingCamp && trainingCamp.player !== piece.player);

                    meleeCells.push({
                        row, col,
                        style: hostile
                            ? { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.4)' }
                            : { border: '2px solid orange', backgroundColor: 'rgba(255, 165, 0, 0.3)' }
                    });
                }
            }
        }

        let created = this.showRangeCells(rangedCells, {
            className: 'attack-indicator elephant-ranged-attack-indicator',
            baseStyle
        });
        created += this.showRangeCells(meleeCells, {
            className: 'attack-indicator elephant-melee-attack-indicator',
            baseStyle,
            append: rangedCells.length > 0
        });
        return created;
    }

    constructor(game) {
        super(game);
        this.attackingElephants = new Set();
        this.processingSpaceKey = new Set();
        
        this.initEventListeners();
    }


    resetTurnUsage() {
        super.resetTurnUsage();
        this.resetPieceFlags('elephant_warrior', ['elephantHasAttackedThisTurn', 'elephantHasRangedAttackedThisTurn']);
        this.attackingElephants.clear();
        this.processingSpaceKey.clear();
    }

    createPiece(pieceData) {
        const piece = super.createPiece(pieceData);
        
        if (piece.type === 'elephant_warrior') {
            piece.elephantHasAttackedThisTurn = false;
            piece.elephantHasRangedAttackedThisTurn = false;
            
            const direction = piece.direction || 'right';
            piece.occupiedCells = this.calculateOccupiedCells(piece.row, piece.col, direction);
        }
        
        return piece;
    }

    calculateOccupiedCells(anchorRow, anchorCol, direction) {
        switch (direction) {
            case 'right':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow, col: anchorCol + 1 }
                ];
            case 'up':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow - 1, col: anchorCol }
                ];
            case 'left':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow, col: anchorCol - 1 }
                ];
            case 'down':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow + 1, col: anchorCol }
                ];
            case 'up-left':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow - 1, col: anchorCol - 1 }
                ];
            case 'up-right':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow - 1, col: anchorCol + 1 }
                ];
            case 'down-left':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow + 1, col: anchorCol - 1 }
                ];
            case 'down-right':
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow + 1, col: anchorCol + 1 }
                ];
            default:
                return [
                    { row: anchorRow, col: anchorCol },
                    { row: anchorRow, col: anchorCol + 1 }
                ];
        }
    }

    getDirectionCell(occupiedCells) {
        return occupiedCells[1];
    }


    clearGridCells(piece) {
        if (!piece.occupiedCells) return;
        
        for (const cell of piece.occupiedCells) {
            if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                cell.col >= 0 && cell.col < this.game.gridSizeX) {
                const gridPiece = this.game.grid[cell.row][cell.col];
                if (gridPiece && gridPiece.id === piece.id) {
                    this.game.grid[cell.row][cell.col] = null;
                }
            }
        }
    }

    setGridCells(piece) {
        if (!piece.occupiedCells) return;
        
        for (const cell of piece.occupiedCells) {
            if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                cell.col >= 0 && cell.col < this.game.gridSizeX) {
                this.game.grid[cell.row][cell.col] = piece;
            }
        }
    }

    updateOccupiedCells(piece, newDirection) {
        const newOccupiedCells = this.calculateOccupiedCells(piece.row, piece.col, newDirection);
        
        for (const cell of newOccupiedCells) {
            if (cell.row < 0 || cell.row >= this.game.gridSizeY ||
                cell.col < 0 || cell.col >= this.game.gridSizeX) {
                return false;
            }
            
            const existingPiece = this.game.grid[cell.row][cell.col];
            if (existingPiece && existingPiece.id !== piece.id) {
                return false;
            }
        }
        
        this.clearGridCells(piece);
        
        piece.direction = newDirection;
        piece.occupiedCells = newOccupiedCells;
        
        this.setGridCells(piece);
        this.updateDirectionVisual(piece);
        return true;
    }

    /**
     * 象兵图片朝向：
     * - 左右/斜向：侧视图，朝右时水平翻转；
     * - 上下：使用专门的俯视图，并切换为 30×61 的竖直占位。
     * 方向箭头仍由 DirectionArrowManager 负责。
     */
    updateDirectionVisual(piece) {
        if (!piece || piece.type !== 'elephant_warrior') return;
        if (!this.game || !this.game.getPieceElement) return;
        const element = document.querySelector(`[data-piece-id="${piece.id}"]`) ||
            this.game.getPieceElement(piece.row, piece.col);
        const direction = piece.direction || 'right';
        // 方向箭头即时跟随朝向（此前只在重新选中/createSelectionEffect 时更新，转向后箭头仍是旧方向）
        const arrow = element && element.querySelector('.direction-arrow');
        if (arrow && this.game.directionArrowManager) {
            this.game.directionArrowManager.updateDirectionArrow(arrow, direction);
        }
        const img = element && element.querySelector('img');
        if (!img) return;
        const vertical = direction === 'up' || direction === 'down';
        const faceRight = ['right', 'up-right', 'down-right'].includes(direction);
        const base = piece.player === 2 ? 'elephant_warrior_2' : 'elephant_warrior';
        const topImg = piece.player === 2 ? 'elephant_warrior_top_p2.png' : 'elephant_warrior_top.png';
        img.src = vertical ? `images/${topImg}` : `images/${base}.png`;
        img.style.transformOrigin = 'center center';
        if (vertical) {
            img.style.transform = direction === 'down' ? 'scaleY(-1)' : 'scaleY(1)';
        } else {
            img.style.transform = faceRight ? 'scaleX(-1)' : 'scaleX(1)';
        }

        // 象兵斜向占位（up-left/up-right/down-left/down-right）时，逻辑占格是“锚点 + 对角朝向格”，
        // 而侧视图是 61×30 的横向长条：旧实现按 min(row),min(col) 把它横着摆在包围盒左上角，
        // 结果图片实际盖住的是“锚点同行的相邻格 + 锚点”（如 down-left 的 (14,26)+(15,25) 被画成
        // (14,25)+(14,26)），那个本不属于象兵的格子上站了别的单位，看起来就像“前面那一格被占了”。
        // 现在斜向朝向时把图片沿“锚点→朝向格”的 45° 对角线居中摆放，视觉两块与 game.grid 的两格一致。
        const diagonal = ['up-left', 'up-right', 'down-left', 'down-right'].includes(direction);
        const diagonalRotation = { 'up-left': 45, 'up-right': -45, 'down-left': -45, 'down-right': 45 };

        if (element) {
            element.classList.toggle('orientation-vertical', vertical);
            element.classList.toggle('orientation-diagonal', diagonal && !vertical);
            const oc = (piece.occupiedCells && piece.occupiedCells.length)
                ? piece.occupiedCells
                : [{ row: piece.row, col: piece.col }];
            const minRow = Math.min(...oc.map(c => c.row));
            const minCol = Math.min(...oc.map(c => c.col));
            if (this.game.displayManager && typeof this.game.displayManager.updatePiecePosition === 'function') {
                this.game.displayManager.updatePiecePosition(element, minRow, minCol, piece.row, piece.col);
            }
            if (vertical) {
                const pitch = GAME_CONFIG.GRID.CELL_SIZE + GAME_CONFIG.GRID.GAP;
                element.style.left = (minCol * pitch + 1) + 'px';
                element.style.top = (minRow * pitch + 1) + 'px';
                element.style.removeProperty('--ele-diag-rot');
            } else if (diagonal) {
                const pitch = GAME_CONFIG.GRID.CELL_SIZE + GAME_CONFIG.GRID.GAP;
                // 与 DisplayManager.updatePiecePosition 的格子中心同一坐标系：
                // 棋子中心 = col*pitch + (CELL_SIZE/2 + 2)（+2 为 .grid 的 2px 边框/基准偏移）。
                // 这样图片中心才落在两个真实格子中心连线的中点，而不是偏 2px。
                const half = GAME_CONFIG.GRID.CELL_SIZE / 2 + 2;
                const anchorCell = oc[0] || { row: piece.row, col: piece.col };
                const headCell = oc[1] || anchorCell;
                const cx = ((anchorCell.col + headCell.col) / 2) * pitch + half;
                const cy = ((anchorCell.row + headCell.row) / 2) * pitch + half;
                // 横向象兵 DOM 61×30；中心对齐两格中心连线中点，再整体旋转 45°（CSS 类负责 transform）
                element.style.left = (cx - 30.5) + 'px';
                element.style.top = (cy - 15) + 'px';
                element.style.setProperty('--ele-diag-rot', `${diagonalRotation[direction] || 0}deg`);
            } else {
                element.style.removeProperty('--ele-diag-rot');
            }
        }
    }

    /**
     * 原地转向：非头部格（occupiedCells[0]）不动，只把头部格转到新方向。
     * 返回是否成功；头部格被占用/越界时不转向。
     */
    rotateToDirection(piece, newDirection) {
        if (!piece || piece.type !== 'elephant_warrior' || !newDirection) return false;
        if (piece.direction === newDirection) return false;
        const anchor = (piece.occupiedCells && piece.occupiedCells[0]) || { row: piece.row, col: piece.col };
        const newCells = this.calculateOccupiedCells(anchor.row, anchor.col, newDirection);
        for (const cell of newCells) {
            if (cell.row < 0 || cell.row >= this.game.gridSizeY ||
                cell.col < 0 || cell.col >= this.game.gridSizeX) {
                return false;
            }
            const occupant = this.game.grid[cell.row][cell.col];
            if (occupant && occupant !== piece && !occupant.isDead) {
                return false;
            }
        }
        this.clearGridCells(piece);
        piece.direction = newDirection;
        piece.occupiedCells = newCells;
        this.setGridCells(piece);
        this.updateDirectionVisual(piece);
        if (this.game.fogOfWarManager) this.game.fogOfWarManager.updateFog();
        return true;
    }

    /** 象兵移动会重建 DOM：若它仍处于选中状态，重新挂上选中框与方向箭头 */
    refreshSelectionVisual(piece) {
        if (!piece || piece.type !== 'elephant_warrior') return;
        const mh = this.game && this.game.mouseHandler;
        if (!mh || typeof mh.createSelectionEffect !== 'function') return;
        const single = this.game.selectedPiece;
        const batch = this.game.selectedPieces || [];
        const isSelected = !!(single && single.id === piece.id) ||
            batch.some(p => p && p.id === piece.id);
        if (!isSelected) return;
        // 旧元素的选中框随旧元素移除；新元素需要重新添加（createSelectionEffect 会同时显示方向箭头）
        mh.createSelectionEffect(piece.row, piece.col);
    }

    canMoveTo(piece, toRow, toCol) {
        if (!piece || piece.type !== 'elephant_warrior') {
            return super.canMoveTo(piece, toRow, toCol);
        }

        const direction = piece.direction || 'right';
        const newOccupiedCells = this.calculateOccupiedCells(toRow, toCol, direction);
        
        for (const cell of newOccupiedCells) {
            if (cell.row < 0 || cell.row >= this.game.gridSizeY ||
                cell.col < 0 || cell.col >= this.game.gridSizeX) {
                return false;
            }
            
            // 两格互斥：锚点 + 朝向格任一格被其它存活单位占用 → 不可进入（不推挤/不重叠）
            const cellPiece = this.game.grid[cell.row][cell.col];
            if (cellPiece && cellPiece !== piece && !cellPiece.isDead) {
                return false;
            }
        }
        
        return true;
    }

    movePiece(piece, toRow, toCol) {
        if (piece.type !== 'elephant_warrior') {
            return super.movePiece(piece, toRow, toCol);
        }

        // 与 movement_manager.moveElephantWarrior 同一门禁：目标两格有其它存活单位则拒绝，
        // 否则会覆盖/压住其它单位（两格占位不再被“挤开/推走”）。
        if (!this.canMoveTo(piece, toRow, toCol)) return false;

        this.clearGridCells(piece);
        
        piece.row = toRow;
        piece.col = toCol;
        piece.occupiedCells = this.calculateOccupiedCells(toRow, toCol, piece.direction);
        
        this.setGridCells(piece);
        
        return true;
    }

    getAttackRange(piece) {
        if (!piece || piece.type !== 'elephant_warrior') {
            return super.getAttackRange(piece);
        }

        const targets = [];
        const direction = piece.direction || 'right';
        const offset = this.getDirectionOffset(direction);
        
        const directionCell = this.getDirectionCell(piece.occupiedCells);
        const attackerHeight = piece.height || 0;
        
        if (!piece.elephantHasAttackedThisTurn) {
            const range = 16;
            
            for (let i = 1; i <= range; i++) {
                const targetRow = directionCell.row + offset.row * i;
                const targetCol = directionCell.col + offset.col * i;
                
                if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                    targetCol < 0 || targetCol >= this.game.gridSizeX) {
                    break;
                }
                
                if (this.game.gridManager) {
                    const cellData = this.game.gridManager.getCellData(targetRow, targetCol);
                    if (cellData && typeof cellData.height === 'number') {
                        if (cellData.height > attackerHeight) {
                            break;
                        }
                    }
                }
                
                const targetBase = this.game.structureManager.getLocationBase(targetRow, targetCol);
                if (targetBase && targetBase.player !== piece.player) {
                    targets.push({
                        row: targetRow,
                        col: targetCol,
                        type: 'base',
                        piece: { type: 'base', player: targetBase.player },
                        distance: i,
                        attackType: 'ranged'
                    });
                    break;
                }
                
                const trainingCamp = this.game.structureManager.getTrainingCampAt(targetRow, targetCol);
                if (trainingCamp && trainingCamp.player !== piece.player) {
                    targets.push({
                        row: targetRow,
                        col: targetCol,
                        type: 'trainingCamp',
                        trainingCampId: trainingCamp.id,
                        piece: { type: 'trainingCamp', player: trainingCamp.player },
                        distance: i,
                        attackType: 'ranged'
                    });
                    break;
                }
                
                const targetPiece = this.game.grid[targetRow][targetCol];
                if (targetPiece && !targetPiece.isDead) {
                    if (targetPiece.player !== piece.player) {
                        targets.push({
                            row: targetRow,
                            col: targetCol,
                            piece: targetPiece,
                            distance: i,
                            attackType: 'ranged'
                        });
                    }
                    break;
                }
            }
        }

        if (ELEPHANT_MELEE_ENABLED && !piece.elephantHasAttackedThisTurn) {
            const centerRow = directionCell.row + offset.row;
            const centerCol = directionCell.col + offset.col;

            const buildingTargets = [];
            const unitTargets = [];

            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    const targetRow = centerRow + dr;
                    const targetCol = centerCol + dc;

                    if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                        targetCol < 0 || targetCol >= this.game.gridSizeX) {
                        continue;
                    }

                    const targetPiece = this.game.grid[targetRow][targetCol];
                    if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                        unitTargets.push({
                            row: targetRow,
                            col: targetCol,
                            piece: targetPiece,
                            distance: 1,
                            attackType: 'melee'
                        });
                    }
                    
                    if (!targetPiece) {
                        const targetBase = this.game.structureManager.getLocationBase(targetRow, targetCol);
                        if (targetBase && targetBase.player !== piece.player) {
                            buildingTargets.push({
                                row: targetRow,
                                col: targetCol,
                                type: 'base',
                                piece: { type: 'base', player: targetBase.player },
                                distance: 1,
                                attackType: 'melee'
                            });
                        }
                        
                        const trainingCamp = this.game.structureManager.getTrainingCampAt(targetRow, targetCol);
                        if (trainingCamp && trainingCamp.player !== piece.player) {
                            buildingTargets.push({
                                row: targetRow,
                                col: targetCol,
                                type: 'trainingCamp',
                                trainingCampId: trainingCamp.id,
                                piece: { type: 'trainingCamp', player: trainingCamp.player },
                                distance: 1,
                                attackType: 'melee'
                            });
                        }
                    }
                }
            }
            
            if (buildingTargets.length > 0) {
                targets.push(...buildingTargets);
            } else {
                targets.push(...unitTargets);
            }
        }
        
        return targets;
    }

    executeMeleeAttack(piece, centerRow, centerCol) {
        if (piece.elephantHasAttackedThisTurn) {
            return false;
        }
        
        const attackedUnitIds = new Set();
        const buildingTargets = [];
        const unitTargets = [];
        
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const targetRow = centerRow + dr;
                const targetCol = centerCol + dc;
                
                if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                    targetCol < 0 || targetCol >= this.game.gridSizeX) {
                    continue;
                }
                
                const targetPiece = this.game.grid[targetRow][targetCol];
                if (targetPiece && targetPiece.player !== piece.player && !attackedUnitIds.has(targetPiece.id)) {
                    unitTargets.push({ piece: targetPiece, row: targetRow, col: targetCol });
                    attackedUnitIds.add(targetPiece.id);
                }
                
                if (!targetPiece) {
                    const targetBase = this.game.structureManager.getLocationBase(targetRow, targetCol);
                    if (targetBase && targetBase.player !== piece.player) {
                        buildingTargets.push({ 
                            type: 'base',
                            piece: { type: 'base', player: targetBase.player }, 
                            row: targetRow, 
                            col: targetCol 
                        });
                    }
                    
                    const trainingCamp = this.game.structureManager.getTrainingCampAt(targetRow, targetCol);
                    if (trainingCamp && trainingCamp.player !== piece.player) {
                        buildingTargets.push({ 
                            type: 'trainingCamp',
                            trainingCampId: trainingCamp.id,
                            piece: { type: 'trainingCamp', player: trainingCamp.player }, 
                            row: targetRow, 
                            col: targetCol 
                        });
                    }
                }
            }
        }
        
        const targets = buildingTargets.length > 0 ? buildingTargets : unitTargets;
        
        if (targets.length === 0) {
            return false;
        }
        
        piece.elephantHasAttackedThisTurn = true;
        piece.elephantHasRangedAttackedThisTurn = true;
        piece.lastElephantAttackType = 'melee';
        
        const damage = 16;
        const armorPenetration = 4;
        
        this.emitAttackToCells(piece, targets, {
            baseDamage: damage,
            armorPenetration: armorPenetration
        });
        
        this.game.updateGameInfo();
        
        return true;
    }

    executeRangedAttack(piece, target) {
        if (piece.type !== 'elephant_warrior') {
            return super.executeAttack(piece, target.row, target.col);
        }

        const attackTargets = this.getAttackRange(piece);
        const attackTarget = attackTargets.find(t => t.row === target.row && t.col === target.col);
        
        if (!attackTarget) return false;

        let damage = 8;
        let armorPenetration = 2;
        
        if (attackTarget.attackType === 'ranged') {
            if (piece.elephantHasAttackedThisTurn) {
                return false;
            }
            piece.elephantHasAttackedThisTurn = true;
            piece.elephantHasRangedAttackedThisTurn = true;
            piece.lastElephantAttackType = 'ranged';
        } else {
            return false;
        }
        
        const attackResults = this.emitAttackToCells(piece, [target], {
            baseDamage: damage,
            isRangedAttack: true,
            armorPenetration: armorPenetration
        });
        
        this.game.updateGameInfo();
        
        return attackResults.totalDamage > 0;
    }


    handleSpaceKey(eventData) {
        let piece = eventData?.selectedPiece || this.game.selectedPiece;
        
        if (!piece) {
            return false;
        }
        
        if (piece.row !== undefined && piece.col !== undefined && !piece.type) {
            piece = this.game.grid[piece.row][piece.col];
        }
        
        if (!piece || piece.type !== 'elephant_warrior') {
            return false;
        }
        
        if (piece.player !== this.game.playerManager.currentPlayerId) {
            return false;
        }
        
        const pieceId = piece.id;
        
        if (this.processingSpaceKey.has(pieceId)) {
            return false;
        }
        
        if (this.attackingElephants.has(pieceId)) {
            return false;
        }
        
        this.processingSpaceKey.add(pieceId);
        
        const targets = this.getAttackRange(piece);
        
        if (targets.length === 0) {
            this.processingSpaceKey.delete(pieceId);
            return false;
        }
        
        const rangedTargets = targets.filter(t => t.attackType === 'ranged');
        const meleeTargets = targets.filter(t => t.attackType === 'melee');
        
        let targetToAttack = null;
        let attackType = null;
        
        if (piece.elephantHasAttackedThisTurn) {
            this.processingSpaceKey.delete(pieceId);
            return false;
        }
        if (ELEPHANT_MELEE_ENABLED && meleeTargets.length > 0) {
            targetToAttack = meleeTargets[0];
            attackType = 'melee';
        } else if (rangedTargets.length > 0) {
            targetToAttack = rangedTargets[0];
            attackType = 'ranged';
        } else {
            this.processingSpaceKey.delete(pieceId);
            return false;
        }
        
        this.attackingElephants.add(pieceId);
        
        if (attackType === 'ranged') {
            this.fireRangedAttack(piece, targetToAttack);
        } else {
            const direction = piece.direction || 'right';
            const offset = this.getDirectionOffset(direction);
            const directionCell = this.getDirectionCell(piece.occupiedCells);
            const centerRow = directionCell.row + offset.row;
            const centerCol = directionCell.col + offset.col;
            
            this.executeMeleeAttack(piece, centerRow, centerCol);
            this.attackingElephants.delete(pieceId);
            this.processingSpaceKey.delete(pieceId);
            this.showAttackIndicators(piece);
        }
        return true;
    }

    fireRangedAttack(piece, target) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-piece-id="${piece.id}"]`);
        
        if (!pieceElement) {
            this.attackingElephants.delete(piece.id);
            this.processingSpaceKey.delete(piece.id);
            return;
        }
        
        const arrow = document.createElement('div');
        arrow.className = 'elephant-arrow';
        arrow.style.position = 'absolute';
        arrow.style.width = '20px';
        arrow.style.height = '20px';
        arrow.style.backgroundImage = 'url("images/armor and weapon/crossbow_flash/crossbow_arrow.png")';
        arrow.style.backgroundSize = 'contain';
        arrow.style.backgroundPosition = 'center';
        arrow.style.backgroundRepeat = 'no-repeat';
        arrow.style.zIndex = '100';
        arrow.style.pointerEvents = 'none';
        
        const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
        const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
        const startLeft = minCol * 32 + 30;
        const startTop = minRow * 32 + 15;
        const endLeft = target.col * 32 + 15;
        const endTop = target.row * 32 + 15;
        
        arrow.style.left = startLeft + 'px';
        arrow.style.top = startTop + 'px';
        
        const direction = piece.direction || 'right';
        const rotationMap = {
            'right': '0deg',
            'down': '90deg',
            'left': '180deg',
            'up': '270deg'
        };
        arrow.style.transform = `rotate(${rotationMap[direction] || '0deg'})`;
        
        piecesLayer.appendChild(arrow);
        
        const duration = 300;
        const startTime = performance.now();
        
        const animate = (currentTime) => {
            const elapsed = currentTime - startTime;
            const progress = Math.min(elapsed / duration, 1);
            
            const currentLeft = startLeft + (endLeft - startLeft) * progress;
            const currentTop = startTop + (endTop - startTop) * progress;
            
            arrow.style.left = currentLeft + 'px';
            arrow.style.top = currentTop + 'px';
            
            if (progress < 1) {
                requestAnimationFrame(animate);
            } else {
                if (arrow.parentNode) {
                    arrow.parentNode.removeChild(arrow);
                }
                
                this.executeRangedAttack(piece, target);
                this.attackingElephants.delete(piece.id);
                this.processingSpaceKey.delete(piece.id);
                this.showAttackIndicators(piece);
            }
        };
        
        requestAnimationFrame(animate);
    }



}

window.ElephantWarriorManager = ElephantWarriorManager;
