class FormationEffectsManager {
    constructor(game) {
        this.game = game;
        this.hexagramFormations = [];
        
        this.teleportMode = false;
        this.sourceHexagram = null;
        this.sourceUnits = [];
        
        this.initEventListeners();
    }
    
    initEventListeners() {
        this.boundHandleSpaceKey = this.handleSpaceKey.bind(this);
        eventBus.off('key:space', this.boundHandleSpaceKey);
        eventBus.on('key:space', this.boundHandleSpaceKey);
    }
    
    destroy() {
        eventBus.off('key:space', this.boundHandleSpaceKey);
    }

    handleSpaceKey(eventData = {}) {
        if (this.teleportMode) {
            return this.handleTeleportTarget();
        }
        
        let selectedUnits = eventData.selectedUnits || [];
        
        if (selectedUnits.length === 0) {
            selectedUnits = this.game.selectionManager.getSelectedUnits();
        }
        
        if (this.game.axeWarriorManager && this.game.axeWarriorManager.handleAttackKey(selectedUnits)) {
            return true;
        }
        
        if (this.game.armorDestroyerManager && this.game.armorDestroyerManager.handleAttackKey(selectedUnits)) {
            return true;
        }
        
        if (this.game.swordWarriorManager && this.game.swordWarriorManager.handleAttackKey(selectedUnits)) {
            return true;
        }
        
        // 长矛兵已移除空格主动攻击入口：不再通过 key:space 兜底触发 handleAttackKey，
        // 仅保留 battle/formation 自动攻击进入攻击范围的单位。
        
        if (this.game.strongmanManager && this.game.strongmanManager.handleAttackKey()) {
            return true;
        }
        
        if (this.game.selectedPieces.length > 0) {
            if (this.game.selectedPieces.length > 6) {
                const swiftHexagramResult = this.findSwiftHexagramWithUnits(this.game.selectedPieces);
                if (swiftHexagramResult) {
                    this.teleportMode = true;
                    this.sourceHexagram = swiftHexagramResult.hexagram;
                    this.sourceUnits = swiftHexagramResult.innerUnits;
                    
                    this.game.displayManager.showMessage('传送模式：请选中目标六芒星后按空格键');
                    return true;
                }
            }
            
            const commonFormation = this.findCommonFormation(this.game.selectedPieces);
            if (commonFormation) {
                switch (commonFormation.type) {
                    case 'hexagram':
                        if (this.isSwiftCivilianHexagram(this.game.selectedPieces)) {
                            return this.handleSwiftHexagram(this.game.selectedPieces);
                        }
                        this.executeHexagramEffect(this.game.selectedPieces);
                        return true;
                    case 'thrower_attack':
                        if (this.game.throwerManager) {
                            this.game.throwerManager.executeThrowerAttackWithSpace();
                        }
                        return true;
                    default:
                        return false;
                }
            }
            
            if (this.game.selectedPieces.length === 6 && this.isHexagramFormation(this.game.selectedPieces)) {
                for (const unit of this.game.selectedPieces) {
                    unit.formationStatus = true;
                    const formationId = 'hexagram-' + this.getFormationSignature(this.game.selectedPieces);
                    unit.formations.set(formationId, 'hexagram');
                }
                
                if (this.isSwiftCivilianHexagram(this.game.selectedPieces)) {
                    return this.handleSwiftHexagram(this.game.selectedPieces);
                }
                
                this.executeHexagramEffect(this.game.selectedPieces);
                return true;
            }
            
            if (this.isThrowerAttackFormation(this.game.selectedPieces)) {
                if (this.game.throwerManager) {
                    this.game.throwerManager.executeThrowerAttackWithSpace();
                }
                return true;
            }
        }
        
        return false;
    }
    
    // 从选中的单位中找出迅捷民夫六芒星和内部单位
    findSwiftHexagramWithUnits(selectedPieces) {
        // 找出所有迅捷民夫
        const swiftCivilians = selectedPieces.filter(unit => unit.type === 'swift_civilian');
        
        if (swiftCivilians.length < 6) {
            return null;
        }
        
        // 尝试找出6个迅捷民夫组成的六芒星
        for (let i = 0; i < swiftCivilians.length; i++) {
            for (let j = i + 1; j < swiftCivilians.length; j++) {
                for (let k = j + 1; k < swiftCivilians.length; k++) {
                    for (let l = k + 1; l < swiftCivilians.length; l++) {
                        for (let m = l + 1; m < swiftCivilians.length; m++) {
                            for (let n = m + 1; n < swiftCivilians.length; n++) {
                                const hexagram = [swiftCivilians[i], swiftCivilians[j], swiftCivilians[k], 
                                                  swiftCivilians[l], swiftCivilians[m], swiftCivilians[n]];
                                
                                if (this.isHexagramFormation(hexagram)) {
                                    // 找到了六芒星，检查内部单位
                                    const innerUnits = this.getUnitsInHexagramCenter(hexagram);
                                    const selectedInnerUnits = innerUnits.filter(u => selectedPieces.includes(u));
                                    
                                    if (selectedInnerUnits.length > 0) {
                                        // 检查是否所有内部单位都被选中
                                        const allInnerSelected = innerUnits.every(u => selectedPieces.includes(u));
                                        if (allInnerSelected) {
                                            return {
                                                hexagram: hexagram,
                                                innerUnits: innerUnits
                                            };
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        
        return null;
    }
    
    // 检查是否是迅捷民夫组成的六芒星
    isSwiftCivilianHexagram(units) {
        if (units.length !== 6) return false;
        return units.every(unit => unit.type === 'swift_civilian');
    }
    
    // 获取六芒星内部3x3范围的单位
    getUnitsInHexagramCenter(units) {
        const positions = units.map(unit => ({ row: unit.row, col: unit.col }));
        const minRow = Math.min(...positions.map(p => p.row));
        const minCol = Math.min(...positions.map(p => p.col));
        
        const centerUnits = [];
        for (let r = minRow + 1; r <= minRow + 3; r++) {
            for (let c = minCol + 1; c <= minCol + 3; c++) {
                const piece = this.game.grid[r][c];
                if (piece && !units.includes(piece)) {
                    centerUnits.push(piece);
                }
            }
        }
        return centerUnits;
    }
    
    // 获取六芒星中心位置
    getHexagramCenter(units) {
        const positions = units.map(unit => ({ row: unit.row, col: unit.col }));
        const minRow = Math.min(...positions.map(p => p.row));
        const minCol = Math.min(...positions.map(p => p.col));
        return { minRow, minCol };
    }
    
    // 处理迅捷民夫六芒星
    handleSwiftHexagram(units) {
        const centerUnits = this.getUnitsInHexagramCenter(units);
        
        if (centerUnits.length > 0) {
            this.teleportMode = true;
            this.sourceHexagram = units;
            this.sourceUnits = centerUnits;
            
            this.game.displayManager.showMessage('传送模式：请选中目标六芒星后按空格键');
            
            return true;
        } else {
            this.game.displayManager.showMessage('迅捷民夫六芒星内部需要有单位才能传送');
            return false;
        }
    }
    
    // 处理传送目标选择
    handleTeleportTarget() {
        if (this.game.selectedPieces.length !== 6) {
            this.game.displayManager.showMessage('请选中一个目标六芒星');
            return false;
        }
        
        if (!this.isSwiftCivilianHexagram(this.game.selectedPieces)) {
            this.game.displayManager.showMessage('目标必须是迅捷民夫六芒星');
            this.cancelTeleportMode();
            return false;
        }
        
        const targetCenterUnits = this.getUnitsInHexagramCenter(this.game.selectedPieces);
        if (targetCenterUnits.length > 0) {
            this.game.displayManager.showMessage('目标六芒星内部必须为空');
            this.cancelTeleportMode();
            return false;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);
        if (actionPoints < 3) {
            this.game.displayManager.showMessage('行动点不足！传送需要3点');
            this.cancelTeleportMode();
            return false;
        }
        
        return this.executeTeleport(this.game.selectedPieces);
    }
    
    /**
     * 轻骑兵不能进入山脉格：传送落点预检（与 MovementManager.isCavalryMountainBlocked 同一判定）。
     * @param {number} row - 落点行
     * @param {number} col - 落点列
     * @returns {boolean} true 表示该格是山脉，轻骑兵不能落入
     */
    _isCavalryMountainBlockedAt(row, col) {
        let cell = null;
        if (this.game && this.game.gridManager && typeof this.game.gridManager.getCellData === 'function') {
            cell = this.game.gridManager.getCellData(row, col);
        } else if (this.game && this.game.cellData && this.game.cellData[row]) {
            cell = this.game.cellData[row][col] || null;
        }
        const mm = this.game && this.game.movementManager;
        if (mm && typeof mm.isCavalryMountainBlocked === 'function') {
            return mm.isCavalryMountainBlocked({ type: 'cavalry' }, cell);
        }
        return !!(cell && cell.terrainType === 'mountain');
    }
    
    // 执行传送
    executeTeleport(targetHexagram) {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        
        const sourceCenter = this.getHexagramCenter(this.sourceHexagram);
        const targetCenter = this.getHexagramCenter(targetHexagram);
        
        // 轻骑兵不能进入山脉格：整次传送先预检所有落点；任一轻骑兵会落到 mountain → 整次拒绝
        // （不扣 AP、不移动任何单位、不改 grid/DOM，避免传送到一半才发现非法落点）。
        const blockedByMountain = this.sourceUnits.some(unit => {
            if (!unit || unit.type !== 'cavalry') return false;
            const relRow = unit.row - sourceCenter.minRow - 1;
            const relCol = unit.col - sourceCenter.minCol - 1;
            const newRow = targetCenter.minRow + 1 + relRow;
            const newCol = targetCenter.minCol + 1 + relCol;
            return this._isCavalryMountainBlockedAt(newRow, newCol);
        });
        if (blockedByMountain) {
            if (this.game.displayManager && typeof this.game.displayManager.showMessage === 'function') {
                this.game.displayManager.showMessage('轻骑兵无法进入山脉格，无法传送到该位置');
            }
            this.cancelTeleportMode();
            return false;
        }
        
        this.game.playerManager.consumeActionPoints(currentPlayer, 3);
        
        for (const unit of this.sourceUnits) {
            const oldRow = unit.row;
            const oldCol = unit.col;
            const relRow = oldRow - sourceCenter.minRow - 1;
            const relCol = oldCol - sourceCenter.minCol - 1;
            
            const newRow = targetCenter.minRow + 1 + relRow;
            const newCol = targetCenter.minCol + 1 + relCol;
            
            this.game.grid[oldRow][oldCol] = null;
            
            unit.row = newRow;
            unit.col = newCol;
            
            this.game.grid[newRow][newCol] = unit;
            
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer.querySelector(`.piece[data-piece-id="${unit.id}"]`);
            if (pieceElement) {
                pieceElement.dataset.row = newRow;
                pieceElement.dataset.col = newCol;
                
                const cellSize = 30;
                const gap = 2;
                const pieceSize = 26;
                // 真实格距 32px，26px 棋子居中 → 偏移 3px（不再 +2 边框补偿）
                const newLeft = newCol * (cellSize + gap) + ((cellSize + gap) - pieceSize) / 2;
                const newTop = newRow * (cellSize + gap) + ((cellSize + gap) - pieceSize) / 2;
                pieceElement.style.left = newLeft + 'px';
                pieceElement.style.top = newTop + 'px';
            }
        }
        
        this.game.emitOperation('teleport', { 
            sourceUnits: this.sourceUnits, 
            sourceHexagram: this.sourceHexagram,
            targetHexagram: targetHexagram 
        });
        
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        this.game.displayManager.showMessage(`传送成功！${this.sourceUnits.length}个单位已传送`);
        
        if (this.game.selectionManager) {
            this.game.selectionManager.clearSelection();
        }
        
        this.cancelTeleportMode();
        
        return true;
    }
    
    cancelTeleportMode() {
        this.teleportMode = false;
        this.sourceHexagram = null;
        this.sourceUnits = [];
    }
    
    // 检查选中的单位是否属于同一个阵型实例
    findCommonFormation(units) {
        if (units.length === 0) return null;
        
        // 如果只有一个单位，检查它是否属于某个阵型
        if (units.length === 1) {
            const unit = units[0];
            if (unit.formations && unit.formations.size > 0) {
                // 返回该单位参与的第一个阵型
                for (const [id, type] of unit.formations) {
                    return { id, type };
                }
            }
            return null;
        }
        
        // 如果有多个单位，检查它们是否都属于同一个阵型实例
        const firstUnit = units[0];
        if (!firstUnit.formations || firstUnit.formations.size === 0) {
            return null;
        }
        
        // 遍历第一个单位的所有阵型，检查其他单位是否也属于这些阵型
        for (const [formationId, formationType] of firstUnit.formations) {
            // 检查其他所有单位是否也都属于这个阵型实例
            const allShareFormation = units.every(unit => 
                unit.formations && unit.formations.has(formationId)
            );
            
            if (allShareFormation) {
                return { id: formationId, type: formationType };
            }
        }
        
        return null;
    }
    
    // 生成阵型签名，用于标识唯一的阵型实例
    getFormationSignature(units) {
        // 根据单位位置生成唯一签名
        const positions = units.map(u => `${u.row},${u.col}`).sort();
        return positions.join('|');
    }

    // 检查是否为六芒星魔法阵中的6个民夫单位
    isHexagramFormation(units) {
        if (units.length !== 6) {
            return false;
        }

        const firstUnit = units[0];
        
        const validTypes = ['civilian', 'swift_civilian'];
        if (!validTypes.includes(firstUnit.type)) {
            return false;
        }

        const firstUnitType = firstUnit.type;
        for (const unit of units) {
            if (unit.type !== firstUnitType) {
                return false;
            }
            if (unit.player !== firstUnit.player) {
                return false;
            }
        }

        const positions = units.map(unit => ({ row: unit.row, col: unit.col }));
        const result = this.isValidHexagramShape(positions);
        return result;
    }

    isValidHexagramShape(positions) {
        const sortedPositions = [...positions].sort((a, b) => {
            if (a.row !== b.row) return a.row - b.row;
            return a.col - b.col;
        });

        const minRow = sortedPositions[0].row;
        const minCol = Math.min(...sortedPositions.map(p => p.col));
        const maxRow = sortedPositions[5].row;
        const maxCol = Math.max(...sortedPositions.map(p => p.col));

        if (maxRow - minRow !== 4 || maxCol - minCol !== 4) {
            return false;
        }

        const relativePositions = sortedPositions.map(pos => ({
            relRow: pos.row - minRow,
            relCol: pos.col - minCol
        }));

        const normalizedPositions = relativePositions.map(pos => 
            `${pos.relRow},${pos.relCol}`
        ).sort();

        const hexagramShape0 = ['0,1', '0,3', '2,0', '2,4', '4,1', '4,3'].sort();
        const hexagramShape90 = ['1,0', '3,0', '0,2', '4,2', '1,4', '3,4'].sort();

        const shapeMatch0 = this.arraysEqual(normalizedPositions, hexagramShape0);
        const shapeMatch90 = this.arraysEqual(normalizedPositions, hexagramShape90);

        return shapeMatch0 || shapeMatch90;
    }

    // 检查是否为投掷者攻击阵型
    isThrowerAttackFormation(units) {
        if (units.length !== 4) return false;
        
        // 检查所有单位是否都是投掷者民夫且属于同一玩家
        const firstUnit = units[0];
        if (firstUnit.type !== 'thrower_civilian') {  // 注意：游戏中使用的是 'thrower_civilian' 而不是 'thrower'
            return false;
        }

        for (const unit of units) {
            if (unit.type !== 'thrower_civilian' || unit.player !== firstUnit.player) {
                return false;
            }
        }

        // 检查是否构成有效的投掷者攻击阵型（3x2或2x3矩形阵型）
        return this.isValidThrowerFormation(units);
    }

    // 检查是否为有效的投掷者攻击阵型（基于游戏实际逻辑）
    isValidThrowerFormation(throwers) {
        // 获取所有投掷者的位置并排序
         const positions = [];
         for (const unit of throwers) {
             positions.push({ row: unit.row, col: unit.col });
         }
        
        // 检查是否符合3x2水平阵型或2x3垂直阵型
        return this.checkForValidThrowerPattern(positions);
    }

    // 检查是否符合有效的投掷者模式
    checkForValidThrowerPattern(positions) {
        // 排序位置
        positions.sort((a, b) => {
            if (a.row !== b.row) return a.row - b.row;
            return a.col - b.col;
        });

        // 检查3x2水平阵型（第一行和第三行有投掷者，中间行为空）
        for (let i = 0; i < positions.length; i++) {
            for (let j = i + 1; j < positions.length; j++) {
                for (let k = j + 1; k < positions.length; k++) {
                    for (let l = k + 1; l < positions.length; l++) {
                        const pos1 = positions[i];
                        const pos2 = positions[j];
                        const pos3 = positions[k];
                        const pos4 = positions[l];

                        // 检查是否为3x2水平阵型
                        if (this.isHorizontal3x2Pattern(pos1, pos2, pos3, pos4)) {
                            // 检查中间两格是否为空
                            const mid1 = { row: pos1.row + 1, col: pos1.col }; // 中间左边
                            const mid2 = { row: pos2.row + 1, col: pos2.col }; // 中间右边
                            if (!this.game.grid[mid1.row][mid1.col] && !this.game.grid[mid2.row][mid2.col]) {
                                return true;
                            }
                        }

                        // 检查是否为2x3垂直阵型
                        if (this.isVertical2x3Pattern(pos1, pos2, pos3, pos4)) {
                            // 检查中间一列是否为空
                            const mid1 = { row: pos1.row, col: pos1.col + 1 }; // 上面中间
                            const mid2 = { row: pos3.row, col: pos3.col + 1 }; // 下面中间
                            if (!this.game.grid[mid1.row][mid1.col] && !this.game.grid[mid2.row][mid2.col]) {
                                return true;
                            }
                        }
                    }
                }
            }
        }

        return false;
    }

    // 检查是否为3x2水平阵型 (3行2列，中间行为空)
    isHorizontal3x2Pattern(pos1, pos2, pos3, pos4) {
        const positions = [pos1, pos2, pos3, pos4].sort((a, b) => {
            if (a.row !== b.row) return a.row - b.row;
            return a.col - b.col;
        });

        // 需要有两个在上面一行，两个在下面一行，且同列
        const rows = [...new Set(positions.map(p => p.row))];
        const cols = [...new Set(positions.map(p => p.col))];

        if (rows.length !== 2 || cols.length !== 2) return false;

        // 检查是否是2行2列的布局（但实际是3行2列，中间行为空）
        const [minRow, maxRow] = [rows[0], rows[rows.length - 1]];
        if (maxRow - minRow !== 2) return false; // 应该是相差2行（中间隔一行）

        // 检查每列都有上下两个
        const topRowCols = positions.filter(p => p.row === minRow).map(p => p.col).sort();
        const bottomRowCols = positions.filter(p => p.row === maxRow).map(p => p.col).sort();

        if (topRowCols.length === 2 && bottomRowCols.length === 2 &&
            topRowCols[0] === bottomRowCols[0] && topRowCols[1] === bottomRowCols[1]) {
            return true;
        }

        return false;
    }

    // 检查是否为2x3垂直阵型 (2行3列，中间列为)
    isVertical2x3Pattern(pos1, pos2, pos3, pos4) {
        const positions = [pos1, pos2, pos3, pos4].sort((a, b) => {
            if (a.row !== b.row) return a.row - b.row;
            return a.col - b.col;
        });

        // 需要有两个在同一行，另外两个在下一行，形成2行3列的格局（中间列为空）
        const rows = [...new Set(positions.map(p => p.row))];
        const cols = [...new Set(positions.map(p => p.col))];

        if (rows.length !== 2 || cols.length !== 2) return false;

        // 检查是否是2行2列的布局（但实际是2行3列，中间列为空）
        const [minCol, maxCol] = [cols[0], cols[cols.length - 1]];
        if (maxCol - minCol !== 2) return false; // 应该是相差2列（中间隔一列）

        // 检查每行都有左右两个
        const leftColRows = positions.filter(p => p.col === minCol).map(p => p.row).sort();
        const rightColRows = positions.filter(p => p.col === maxCol).map(p => p.row).sort();

        if (leftColRows.length === 2 && rightColRows.length === 2 &&
            leftColRows[0] === rightColRows[0] && leftColRows[1] === rightColRows[1]) {
            return true;
        }

        return false;
    }

    // 辅助函数：比较两个数组是否相等
    arraysEqual(arr1, arr2) {
        if (arr1.length !== arr2.length) return false;
        for (let i = 0; i < arr1.length; i++) {
            if (arr1[i] !== arr2[i]) return false;
        }
        return true;
    }

    // 执行六芒星魔法阵效果
    executeHexagramEffect(selectedPieces) {
        const damage = 8;
        
        for (const unit of selectedPieces) {
            unit.health -= damage;
            
            this.game.mouseHandler.showDamageNumber(unit.row, unit.col, damage);
            
            const cellElement = this.game.getCellElement(unit.row, unit.col);
            const pieceElement = cellElement.querySelector('.piece');
            if (pieceElement) {
                pieceElement.textContent = `${unit.player} (${unit.health})`;
                this.game.updateHealthBar(pieceElement, unit);
            }
        }
        
        const positions = selectedPieces.map(unit => ({ row: unit.row, col: unit.col }));
        const minRow = Math.min(...positions.map(p => p.row));
        const minCol = Math.min(...positions.map(p => p.col));
        const centerRow = minRow + 2;
        const centerCol = minCol + 2;
        
        const currentPlayer = selectedPieces[0].player;
        this.game.structureManager.createTrainingCamp(currentPlayer, centerRow, centerCol);
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        this.game.formationManager.checkAllHexagramFormations();
        
        this.game.emitOperation('hexagram', { selectedPieces, damage, centerRow, centerCol });
        
        if (this.game.selectionManager) {
            this.game.selectionManager.clearSelection();
        }
        
        return true;
    }






}
