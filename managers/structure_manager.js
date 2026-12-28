/**
 * StructureManager - 特殊建筑管理器
 * 负责管理游戏中的特殊建筑，包括基地和训练营
 * 处理建筑的创建、升级、伤害、治疗等功能
 */
class StructureManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.structures = {};
        this.trainingCamps = {};
        this.trainingCampCounter = 0;
        this.maxTrainingCampsPerPlayer = 5;
        this.campfires = {};
        this.campfireCounter = 0;
    }

    /**
     * 初始化玩家基地
     * @param {number} player - 玩家ID
     * @param {number} centerRow - 基地中心行
     * @param {number} centerCol - 基地中心列
     * @returns {Object} 创建的基地对象
     */
    initializeBase(player, centerRow, centerCol) {
        const startRow = centerRow - 2;
        const startCol = centerCol - 2;
        const endRow = centerRow + 2;
        const endCol = centerCol + 2;
        
        let totalHeight = 0;
        let cellCount = 0;
        for (let row = startRow; row <= endRow; row++) {
            for (let col = startCol; col <= endCol; col++) {
                const cellData = this.game.gridManager.getCellData(row, col);
                if (cellData) {
                    totalHeight += cellData.height || 0;
                    cellCount++;
                }
            }
        }
        const averageHeight = cellCount > 0 ? Math.round(totalHeight / cellCount) : 0;
        
        for (let row = startRow; row <= endRow; row++) {
            for (let col = startCol; col <= endCol; col++) {
                const cellData = this.game.gridManager.getCellData(row, col);
                if (cellData && cellData.height !== averageHeight) {
                    cellData.height = averageHeight;
                    const cell = document.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
                    if (cell) {
                        const heightLabel = cell.querySelector('.height-label');
                        if (heightLabel) {
                            heightLabel.textContent = averageHeight;
                        }
                    }
                }
            }
        }
        
        const base = {
            id: `base_${player}`,
            type: 'base',
            player: player,
            health: 128,
            maxHealth: 128,
            level: 1,
            maxLevel: 2,
            isUpgrading: false,
            upgradeTurnsRemaining: 0,
            unitLimit: 32,
            actionPointBonus: 0,
            trainingCampBonus: 0,
            armor: {
                value: 3,
                durability: 3
            },
            centerRow: centerRow,
            centerCol: centerCol,
            startRow: startRow,
            startCol: startCol,
            endRow: endRow,
            endCol: endCol,
            flattenedHeight: averageHeight
        };

        this.structures[base.id] = base;

        if (player === 1) {
            this.game.player1Base = base;
        } else if (player === 2) {
            this.game.player2Base = base;
        }

        return base;
    }

    /**
     * 获取指定玩家的基地
     * @param {number} player - 玩家编号 (1 或 2)
     * @returns {Object|null} 基地对象或null
     */
    getBase(player) {
        return this.structures[`base_${player}`] || null;
    }

    /**
     * 检查位置是否在指定玩家的基地范围内
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @param {number} player - 玩家编号
     * @returns {boolean} 是否在基地范围内
     */
    isPositionInBase(row, col, player) {
        const base = this.getBase(player);
        if (!base) return false;

        return row >= base.startRow && row <= base.endRow &&
               col >= base.startCol && col <= base.endCol;
    }

    /**
     * 对基地造成伤害
     * 考虑护甲减伤，护甲每次受击减少耐久度
     * @param {number} player - 玩家编号 (1 或 2)
     * @param {number} damage - 伤害值
     */
    damageBase(player, damage) {
        const base = this.getBase(player);
        if (!base) return;

        let actualDamage = damage;
        if (base.armor && base.armor.durability > 0) {
            actualDamage = Math.max(0, damage - base.armor.value);
            
            base.armor.durability = Math.max(0, base.armor.durability - 1);
            
            if (base.armor.durability === 0) {
                base.armor.value = 0;
            }
        }
        
        base.health -= actualDamage;
        
        this.game.healthBarController.updateBaseHealthBar(player);
        
        if (base.health <= 0) {
            this.game.endGame(player === 1 ? 2 : 1);
        }
    }

    /**
     * 治疗基地
     * @param {number} player - 玩家编号 (1 或 2)
     * @param {number} healAmount - 治疗量
     * @returns {boolean} 是否成功治疗
     */
    healBase(player, healAmount) {
        const base = this.getBase(player);
        if (!base) return false;

        const oldHealth = base.health;
        base.health = Math.min(base.health + healAmount, base.maxHealth);

        this.game.healthBarController.updateBaseHealthBar(player);

        this.game.checkGameEnd();

        return true;
    }

    /**
     * 检查基地是否被摧毁
     * @param {number} player - 玩家编号 (1 或 2)
     * @returns {boolean} 基地是否被摧毁
     */
    isBaseDestroyed(player) {
        const base = this.getBase(player);
        if (!base) return true;

        return base.health <= 0;
    }

    /**
     * 获取所有结构
     * @returns {Object} 结构对象映射
     */
    getAllStructures() {
        return this.structures;
    }

    /**
     * 添加新的特殊建筑
     * @param {string} id - 建筑ID
     * @param {Object} structure - 建筑对象
     */
    addStructure(id, structure) {
        this.structures[id] = structure;
    }

    /**
     * 移除特殊建筑
     * @param {string} id - 建筑ID
     */
    removeStructure(id) {
        delete this.structures[id];
    }

    /**
     * 检查敌方基地内是否有敌方单位
     * @param {number} player - 当前移动/放置单位的玩家编号
     * @returns {boolean} 敌方基地内是否有敌方单位
     */
    hasOpponentUnitsInEnemyBase(player) {
        const opponentPlayer = player === 1 ? 2 : 1;
        const enemyBase = this.getBase(opponentPlayer);
        if (!enemyBase) return false;

        for (let row = enemyBase.startRow; row <= enemyBase.endRow; row++) {
            for (let col = enemyBase.startCol; col <= enemyBase.endCol; col++) {
                const piece = this.game.grid[row]?.[col];
                if (piece && piece.player === opponentPlayer) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * 检查指定位置是否在任一基地内
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @returns {Object|null} 如果在基地内则返回基地对象，否则返回null
     */
    getLocationBase(row, col) {
        for (const baseId in this.structures) {
            const base = this.structures[baseId];
            if (row >= base.startRow && row <= base.endRow &&
                col >= base.startCol && col <= base.endCol) {
                return base;
            }
        }
        return null;
    }
    
    /**
     * 创建训练营
     * 检查数量限制、位置冲突等条件
     * @param {number} player - 玩家ID
     * @param {number} centerRow - 中心行
     * @param {number} centerCol - 中心列
     * @returns {Object|null} 创建的训练营对象或null
     */
    createTrainingCamp(player, centerRow, centerCol) {
        if (!this.canCreateTrainingCamp(player)) {
            return null;
        }
        
        const validPosition = this.findValidTrainingCampPosition(centerRow, centerCol);
        if (!validPosition) {
            return null;
        }
        
        centerRow = validPosition.row;
        centerCol = validPosition.col;
        
        for (let p = 1; p <= 2; p++) {
            const base = this.getBase(p);
            if (base) {
                const campStartRow = centerRow - 1;
                const campStartCol = centerCol - 1;
                const campEndRow = centerRow + 1;
                const campEndCol = centerCol + 1;
                
                if (!(campEndRow < base.startRow || campStartRow > base.endRow ||
                      campEndCol < base.startCol || campStartCol > base.endCol)) {
                    return null;
                }
            }
        }
        
        for (const id in this.trainingCamps) {
            const existingCamp = this.trainingCamps[id];
            const campStartRow = centerRow - 1;
            const campStartCol = centerCol - 1;
            const campEndRow = centerRow + 1;
            const campEndCol = centerCol + 1;
            
            if (!(campEndRow < existingCamp.startRow || campStartRow > existingCamp.endRow ||
                  campEndCol < existingCamp.startCol || campStartCol > existingCamp.endCol)) {
                return null;
            }
        }
        
        const id = `training_camp_${++this.trainingCampCounter}`;
        
        const trainingCamp = {
            id: id,
            type: 'training_camp',
            player: player,
            health: 40,
            maxHealth: 40,
            centerRow: centerRow,
            centerCol: centerCol,
            startRow: centerRow - 1,
            startCol: centerCol - 1,
            endRow: centerRow + 1,
            endCol: centerCol + 1
        };
        
        this.trainingCamps[id] = trainingCamp;
        
        this.renderTrainingCamp(trainingCamp);
        
        return trainingCamp;
    }
    
    findValidTrainingCampPosition(centerRow, centerCol) {
        if (this.isTrainingCampAreaFlat(centerRow, centerCol)) {
            return { row: centerRow, col: centerCol };
        }
        
        const maxSearchRadius = 10;
        for (let radius = 1; radius <= maxSearchRadius; radius++) {
            for (let dr = -radius; dr <= radius; dr++) {
                for (let dc = -radius; dc <= radius; dc++) {
                    if (Math.abs(dr) === radius || Math.abs(dc) === radius) {
                        const newRow = centerRow + dr;
                        const newCol = centerCol + dc;
                        
                        if (newRow >= 2 && newRow < this.game.gridSizeY - 2 &&
                            newCol >= 2 && newCol < this.game.gridSizeX - 2) {
                            if (this.isTrainingCampAreaFlat(newRow, newCol)) {
                                return { row: newRow, col: newCol };
                            }
                        }
                    }
                }
            }
        }
        
        const validPosition = { row: centerRow, col: centerCol };
        this.flattenTrainingCampArea(validPosition.row, validPosition.col);
        return validPosition;
    }
    
    flattenTrainingCampArea(centerRow, centerCol) {
        const startRow = centerRow - 1;
        const startCol = centerCol - 1;
        const endRow = centerRow + 1;
        const endCol = centerCol + 1;
        
        for (let r = startRow; r <= endRow; r++) {
            for (let c = startCol; c <= endCol; c++) {
                if (r >= 0 && r < this.game.gridSizeY && c >= 0 && c < this.game.gridSizeX) {
                    // 整平的是地形高度（cellData），不是格子上的单位
                    const cellData = this.game.gridManager.getCellData(r, c);
                    if (cellData) {
                        if (cellData.terrainType === 'water') {
                            cellData.terrainType = 'plains';
                        }
                        cellData.height = 0;
                    }
                }
            }
        }
    }
    
    isTrainingCampAreaFlat(centerRow, centerCol) {
        const startRow = centerRow - 1;
        const startCol = centerCol - 1;
        const endRow = centerRow + 1;
        const endCol = centerCol + 1;
        
        let firstHeight = null;
        for (let row = startRow; row <= endRow; row++) {
            for (let col = startCol; col <= endCol; col++) {
                const cellData = this.game.gridManager.getCellData(row, col);
                if (!cellData) {
                    return false;
                }
                
                const terrainType = cellData.terrainType || 'plains';
                if (terrainType === 'water') {
                    return false;
                }
                
                const h = cellData.height || 0;
                if (firstHeight === null) {
                    firstHeight = h;
                } else if (h !== firstHeight) {
                    return false;
                }
            }
        }
        
        return true;
    }
    
    /**
     * 渲染训练营到地图上
     * @param {Object} trainingCamp - 训练营对象
     */
    renderTrainingCamp(trainingCamp) {
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;
        
        const existingCamp = document.getElementById(trainingCamp.id);
        if (existingCamp) {
            existingCamp.remove();
        }
        
        const campElement = document.createElement('div');
        campElement.className = `training-camp player${trainingCamp.player}`;
        campElement.id = trainingCamp.id;
        campElement.dataset.centerRow = trainingCamp.centerRow;
        campElement.dataset.centerCol = trainingCamp.centerCol;
        
        const cellSize = GAME_CONFIG.GRID.CELL_SIZE;
        const gap = GAME_CONFIG.GRID.GAP;
        const left = trainingCamp.startCol * (cellSize + gap);
        const top = trainingCamp.startRow * (cellSize + gap);
        // 3×3 实际占格 = 3 个完整 pitch（旧写法 3*30+2*2=94 比真实 96 少 2px）
        const width = 3 * (cellSize + gap);
        const height = 3 * (cellSize + gap);
        
        campElement.style.left = left + 'px';
        campElement.style.top = top + 'px';
        campElement.style.width = width + 'px';
        campElement.style.height = height + 'px';
        
        const healthBar = document.createElement('div');
        healthBar.className = 'base-health-bar';
        
        const healthBarFill = document.createElement('div');
        healthBarFill.className = 'health-bar-fill';
        healthBarFill.style.width = '100%';
        healthBarFill.style.backgroundColor = '#4ade80';
        
        healthBar.appendChild(healthBarFill);
        campElement.appendChild(healthBar);
        
        mapContainer.appendChild(campElement);
    }
    
    /**
     * 更新训练营血条显示
     * @param {Object} trainingCamp - 训练营对象
     */
    updateTrainingCampHealthBar(trainingCamp) {
        const campElement = document.getElementById(trainingCamp.id);
        if (!campElement) return;
        
        const healthFill = campElement.querySelector('.health-bar-fill');
        if (healthFill) {
            const healthPercent = (trainingCamp.health / trainingCamp.maxHealth) * 100;
            healthFill.style.width = `${Math.max(0, healthPercent)}%`;
            
            if (trainingCamp.health > trainingCamp.maxHealth / 2) {
                healthFill.style.backgroundColor = '#4ade80';
            } else if (trainingCamp.health > trainingCamp.maxHealth / 4) {
                healthFill.style.backgroundColor = '#fbbf24';
            } else {
                healthFill.style.backgroundColor = '#ef4444';
            }
        }
    }
    
    /**
     * 获取指定ID的训练营
     * @param {string} id - 训练营ID
     * @returns {Object|null} 训练营对象
     */
    getTrainingCamp(id) {
        return this.trainingCamps[id] || null;
    }
    
    getTrainingCampAt(row, col) {
        for (const id in this.trainingCamps) {
            const camp = this.trainingCamps[id];
            if (row >= camp.startRow && row <= camp.endRow &&
                col >= camp.startCol && col <= camp.endCol) {
                return camp;
            }
        }
        return null;
    }
    
    /**
     * 获取指定玩家的所有训练营
     * @param {number} player - 玩家ID
     * @returns {Array} 训练营数组
     */
    getTrainingCampsByPlayer(player) {
        return Object.values(this.trainingCamps).filter(camp => camp.player === player);
    }
    
    /**
     * 对训练营造成伤害
     * @param {string} id - 训练营ID
     * @param {number} damage - 伤害值
     * @returns {boolean} 是否被摧毁
     */
    damageTrainingCamp(id, damage) {
        const camp = this.trainingCamps[id];
        if (!camp) return false;
        
        camp.health -= damage;
        
        this.updateTrainingCampHealthBar(camp);
        
        if (camp.health <= 0) {
            this.destroyTrainingCamp(id);
            return true;
        }
        
        return false;
    }
    
    /**
     * 销毁训练营
     * 惩罚训练营内的单位并移除DOM元素
     * @param {string} id - 训练营ID
     */
    destroyTrainingCamp(id) {
        const camp = this.trainingCamps[id];
        if (!camp) return;
        
        this.punishUnitsInCamp(camp);
        
        const campElement = document.getElementById(id);
        if (campElement) {
            campElement.remove();
        }
        
        delete this.trainingCamps[id];
    }
    
    /**
     * 惩罚训练营内的单位
     * 重置熟练度为0，造成6点伤害
     * @param {Object} camp - 训练营对象
     */
    punishUnitsInCamp(camp) {
        for (let row = camp.startRow; row <= camp.endRow; row++) {
            for (let col = camp.startCol; col <= camp.endCol; col++) {
                const piece = this.game.grid[row]?.[col];
                if (piece && piece.player === camp.player) {
                    if (piece.proficiency !== undefined) {
                        piece.proficiency = 0;
                    }
                    
                    piece.health -= 6;
                    this.game.turnManager?.markDamage?.(piece);
                    
                    this.game.mouseHandler.showDamageNumber(row, col, 6);
                    
                    if (piece.health <= 0) {
                        this.game.checkAndHandleDeath(row, col);
                    } else {
                        const cellElement = this.game.getCellElement(row, col);
                        const pieceElement = cellElement?.querySelector('.piece');
                        if (pieceElement) {
                            pieceElement.textContent = `${piece.player} (${piece.health})`;
                            this.game.updateHealthBar(pieceElement, piece);
                        }
                    }
                }
            }
        }
        
        this.game.emitOperation('training_camp_destroyed', { camp });
    }
    
    /**
     * 检查位置是否在任一训练营内
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @returns {Object|null} 训练营对象或null
     */
    isPositionInTrainingCamp(row, col) {
        for (const id in this.trainingCamps) {
            const camp = this.trainingCamps[id];
            if (row >= camp.startRow && row <= camp.endRow &&
                col >= camp.startCol && col <= camp.endCol) {
                return camp;
            }
        }
        return null;
    }
    
    /**
     * 检查是否可以在指定位置放置训练营
     * @param {number} centerRow - 中心行
     * @param {number} centerCol - 中心列
     * @returns {boolean} 是否可以放置
     */
    canPlaceTrainingCamp(centerRow, centerCol) {
        for (let r = centerRow - 1; r <= centerRow + 1; r++) {
            for (let c = centerCol - 1; c <= centerCol + 1; c++) {
                if (r < 0 || r >= this.game.gridSizeY || c < 0 || c >= this.game.gridSizeX) {
                    return false;
                }
                
                if (this.game.grid[r][c] !== null) {
                    return false;
                }
                
                if (this.isPositionInTrainingCamp(r, c)) {
                    return false;
                }
            }
        }
        
        return true;
    }
    
    /**
     * 处理回合开始时的训练营逻辑
     * 增加训练点，增加单位熟练度
     * @param {number} player - 玩家ID
     */
    processTurnStart(player) {
        const playerCamps = this.getTrainingCampsByPlayer(player);
        
        if (playerCamps.length > 0) {
            this.game.playerManager.addTrainingPoints(player, playerCamps.length);
        }
        
        for (const camp of playerCamps) {
            this.processUnitsInCamp(camp, player);
        }
        
        this.processUnitsInBase(player);
    }
    
    processUnitsInBase(player) {
        const base = this.getBase(player);
        if (!base) return;
        
        for (let row = base.startRow; row <= base.endRow; row++) {
            for (let col = base.startCol; col <= base.endCol; col++) {
                const piece = this.game.grid[row]?.[col];
                if (piece && piece.player === player) {
                    if (piece.health !== undefined && piece.maxHealth !== undefined && piece.health < piece.maxHealth) {
                        const healAmount = Math.min(3, piece.maxHealth - piece.health);
                        piece.health += healAmount;
                        
                        if (healAmount > 0) {
                            this.game.mouseHandler.showDamageNumber(row, col, healAmount, { kind: 'heal' });
                            this.updatePieceHealthDisplay(piece, row, col);
                        }
                    }
                }
            }
        }
    }
    
    /**
     * 处理训练营内单位的熟练度增长
     * @param {Object} camp - 训练营对象
     * @param {number} player - 玩家ID
     */
    processUnitsInCamp(camp, player) {
        for (let row = camp.startRow; row <= camp.endRow; row++) {
            for (let col = camp.startCol; col <= camp.endCol; col++) {
                const piece = this.game.grid[row]?.[col];
                if (piece && piece.player === player) {
                    if (piece.proficiency !== undefined) {
                        piece.proficiency++;
                    }
                    
                    if (piece.health !== undefined && piece.maxHealth !== undefined && piece.health < piece.maxHealth) {
                        const healAmount = Math.min(2, piece.maxHealth - piece.health);
                        piece.health += healAmount;
                        
                        if (healAmount > 0) {
                            this.game.mouseHandler.showDamageNumber(row, col, healAmount, { kind: 'heal' });
                            this.updatePieceHealthDisplay(piece, row, col);
                        }
                    }
                }
            }
        }
    }
    
    updatePieceHealthDisplay(piece, row, col) {
        const cellElement = this.game.getCellElement(row, col);
        if (!cellElement) return;
        
        const pieceElement = cellElement.querySelector('.piece');
        if (pieceElement) {
            this.game.updateHealthBar(pieceElement, piece);
        }
    }
    
    /**
     * 获取玩家最大训练营数量
     * 基础5个，基地升级后增加
     * @param {number} player - 玩家ID
     * @returns {number} 最大训练营数量
     */
    getMaxTrainingCamps(player) {
        const base = this.getBase(player);
        if (!base) return this.maxTrainingCampsPerPlayer;
        return this.maxTrainingCampsPerPlayer + (base.trainingCampBonus || 0);
    }
    
    /**
     * 检查玩家是否可以创建更多训练营
     * @param {number} player - 玩家ID
     * @returns {boolean} 是否可以创建
     */
    canCreateTrainingCamp(player) {
        const currentCount = this.getTrainingCampsByPlayer(player).length;
        const maxAllowed = this.getMaxTrainingCamps(player);
        return currentCount < maxAllowed;
    }
    
    /**
     * 获取玩家单位上限
     * @param {number} player - 玩家ID
     * @returns {number} 单位上限
     */
    getUnitLimit(player) {
        const base = this.getBase(player);
        if (!base) return 32;
        return base.unitLimit || 32;
    }
    
    /**
     * 获取玩家当前单位数量
     * @param {number} player - 玩家ID
     * @returns {number} 当前单位数量
     */
    getCurrentUnitCount(player) {
        if (this.game.unitRegistry) {
            return this.game.unitRegistry.getByPlayer(player).length;
        }
        return this.game.pieces.filter(p => p.player === player && !p.isDead).length;
    }
    
    /**
     * 检查是否可以开始基地升级
     * 需要满足等级、状态、单位数量等条件
     * @param {number} player - 玩家ID
     * @returns {boolean} 是否可以开始升级
     */
    canStartBaseUpgrade(player) {
        const base = this.getBase(player);
        if (!base) return false;
        if (base.level >= base.maxLevel) return false;
        if (base.isUpgrading) return false;
        
        const currentUnits = this.getCurrentUnitCount(player);
        const unitLimit = this.getUnitLimit(player);
        if (currentUnits < unitLimit) return false;
        
        return true;
    }
    
    /**
     * 开始基地升级
     * 消耗16行动点和48训练点，升级过程持续3回合
     * @param {number} player - 玩家ID
     * @returns {boolean} 是否成功开始升级
     */
    startBaseUpgrade(player) {
        const base = this.getBase(player);
        if (!base) return false;
        
        if (!this.canStartBaseUpgrade(player)) {
            return false;
        }
        
        const actionPoints = this.game.playerManager.getActionPoints(player);
        const gold = this.game.playerManager.getGold(player);
        
        if (actionPoints < 16 || gold < 48) {
            return false;
        }
        
        this.game.playerManager.consumeActionPoints(player, 16);
        this.game.playerManager.consumeGold(player, 48);
        
        base.isUpgrading = true;
        base.upgradeTurnsRemaining = 3;
        
        this.updateBaseUpgradeDisplay(base);
        
        return true;
    }
    
    /**
     * 处理基地升级进度
     * 每回合消耗8行动点和5金币
     * @param {number} player - 玩家ID
     */
    processBaseUpgrade(player) {
        const base = this.getBase(player);
        if (!base || !base.isUpgrading) return;
        
        const actionPoints = this.game.playerManager.getActionPoints(player);
        const gold = this.game.playerManager.getGold(player);
        
        if (actionPoints < 8 || gold < 5) {
            this.cancelBaseUpgrade(player);
            return;
        }
        
        this.game.playerManager.consumeActionPoints(player, 8);
        this.game.playerManager.consumeGold(player, 5);
        
        base.upgradeTurnsRemaining--;
        
        if (base.upgradeTurnsRemaining <= 0) {
            this.completeBaseUpgrade(player);
        } else {
            this.updateBaseUpgradeDisplay(base);
        }
    }
    
    /**
     * 取消基地升级
     * @param {number} player - 玩家ID
     */
    cancelBaseUpgrade(player) {
        const base = this.getBase(player);
        if (!base) return;
        
        base.isUpgrading = false;
        base.upgradeTurnsRemaining = 0;
        
        this.updateBaseUpgradeDisplay(base);
        
        if (this.game.displayManager) {
            this.game.displayManager.showMessage('基地升级已取消！资源不足。');
        }
    }
    
    /**
     * 完成基地升级
     * 提升基地等级，增加生命值、单位上限、行动点上限、训练营上限
     * @param {number} player - 玩家ID
     */
    completeBaseUpgrade(player) {
        const base = this.getBase(player);
        if (!base) return;
        
        base.isUpgrading = false;
        base.upgradeTurnsRemaining = 0;
        base.level = 2;
        
        base.maxHealth += 32;
        base.health = Math.min(base.health + 32, base.maxHealth);
        base.unitLimit = 64;
        base.actionPointBonus = 4;
        base.trainingCampBonus = 2;
        
        this.updateBaseUpgradeDisplay(base);
        this.game.healthBarController.updateBaseHealthBar(player);
        
        if (this.game.displayManager) {
            this.game.displayManager.showMessage(`玩家${player}的基地已升级到2级！`);
        }
    }
    
    /**
     * 更新基地升级显示
     * @param {Object} base - 基地对象
     */
    updateBaseUpgradeDisplay(base) {
        const baseHighlight = document.getElementById(`base-highlight-player${base.player}`);
        if (!baseHighlight) return;
        
        let upgradeIndicator = baseHighlight.querySelector('.upgrade-indicator');
        
        if (base.isUpgrading) {
            if (!upgradeIndicator) {
                upgradeIndicator = document.createElement('div');
                upgradeIndicator.className = 'upgrade-indicator';
                baseHighlight.appendChild(upgradeIndicator);
            }
            upgradeIndicator.textContent = `升级中(${base.upgradeTurnsRemaining}回合)`;
            upgradeIndicator.style.display = 'block';
        } else {
            if (upgradeIndicator) {
                upgradeIndicator.style.display = 'none';
            }
        }
        
        let levelIndicator = baseHighlight.querySelector('.level-indicator');
        if (!levelIndicator) {
            levelIndicator = document.createElement('div');
            levelIndicator.className = 'level-indicator';
            baseHighlight.appendChild(levelIndicator);
        }
        levelIndicator.textContent = `Lv.${base.level}`;
    }
    
    /**
     * 获取基地行动点加成
     * @param {number} player - 玩家ID
     * @returns {number} 行动点加成
     */
    getBaseActionPointBonus(player) {
        const base = this.getBase(player);
        if (!base) return 0;
        return base.actionPointBonus || 0;
    }
    
    /**
     * 获取基地最大行动点数
     * @param {number} player - 玩家ID
     * @returns {number} 最大行动点数
     */
    getBaseMaxActionPoints(player) {
        const baseLimit = 16;
        const base = this.getBase(player);
        if (!base) return baseLimit;
        return baseLimit + (base.actionPointBonus || 0);
    }
    
    /**
     * 添加基地高亮显示
     * @param {number} player - 玩家ID
     * @param {number} startRow - 起始行
     * @param {number} startCol - 起始列
     * @param {number} width - 宽度
     * @param {number} height - 高度
     */
    addBaseHighlight(player, startRow, startCol, width, height) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = GAME_CONFIG.GRID.CELL_SIZE;
        const gap = GAME_CONFIG.GRID.GAP;
        
        const baseHighlight = document.createElement('div');
        baseHighlight.className = `base-highlight player${player}`;
        baseHighlight.dataset.player = player;
        baseHighlight.id = `base-highlight-player${player}`;
        
        const left = startCol * (cellSize + gap) - 3;
        const top = startRow * (cellSize + gap) - 3;
        const highlightWidth = width * cellSize + (width - 1) * gap + 6;
        const highlightHeight = height * cellSize + (height - 1) * gap + 6;
        
        baseHighlight.style.left = left + 'px';
        baseHighlight.style.top = top + 'px';
        baseHighlight.style.width = highlightWidth + 'px';
        baseHighlight.style.height = highlightHeight + 'px';
        
        const healthBar = document.createElement('div');
        healthBar.className = 'base-health-bar';
        healthBar.style.position = 'absolute';
        healthBar.style.bottom = '5px';
        healthBar.style.left = '50%';
        healthBar.style.transform = 'translateX(-50%)';
        healthBar.style.width = '120px';
        healthBar.style.height = '12px';
        healthBar.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        healthBar.style.border = '1px solid rgba(0, 0, 0, 0.7)';
        healthBar.style.zIndex = '30';
        healthBar.style.display = 'flex';
        
        const healthBarFill = document.createElement('div');
        healthBarFill.className = 'health-bar-fill';
        healthBarFill.style.height = '100%';
        healthBarFill.style.width = '100%';
        healthBarFill.style.backgroundColor = '#4ade80';
        healthBarFill.style.transition = 'width 0.3s ease, background-color 0.3s ease';
        healthBar.appendChild(healthBarFill);
        
        baseHighlight.appendChild(healthBar);
        
        mapContainer.appendChild(baseHighlight);
    }

    updateAllBaseHighlights() {
        [1, 2].forEach(player => {
            const base = this.getBase(player);
            if (base) {
                const existingHighlight = document.getElementById(`base-highlight-player${player}`);
                if (existingHighlight) {
                    existingHighlight.remove();
                }
                this.addBaseHighlight(player, base.startRow, base.startCol, 5, 5);
            }
        });
    }
    
    createCampfire(player, row, col) {
        if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) {
            return null;
        }
        
        const piece = this.game.grid[row][col];
        if (piece !== null && piece !== undefined && !piece?.isDead) {
            return null;
        }
        
        const existingCampfire = this.getCampfireAt(row, col);
        if (existingCampfire) {
            return null;
        }
        
        const id = `campfire_${++this.campfireCounter}`;
        
        const campfire = {
            id: id,
            type: 'campfire',
            player: player,
            health: 12,
            maxHealth: 12,
            row: row,
            col: col,
            visionRange: 7,
            basePrice: 6
        };
        
        this.campfires[id] = campfire;
        this.renderCampfire(campfire);
        
        return campfire;
    }
    
    getCampfireAt(row, col) {
        for (const id in this.campfires) {
            const campfire = this.campfires[id];
            if (campfire.row === row && campfire.col === col) {
                return campfire;
            }
        }
        return null;
    }
    
    getCampfiresByPlayer(player) {
        return Object.values(this.campfires).filter(c => c.player === player);
    }
    
    damageCampfire(campfireId, damage) {
        const campfire = this.campfires[campfireId];
        if (!campfire) return false;
        
        campfire.health -= damage;
        
        if (campfire.health <= 0) {
            this.removeCampfire(campfireId);
            return true;
        }
        
        this.updateCampfireHealthBar(campfire);
        return false;
    }
    
    removeCampfire(campfireId) {
        const campfire = this.campfires[campfireId];
        if (!campfire) return;
        
        const element = document.getElementById(campfireId);
        if (element) {
            element.remove();
        }
        
        delete this.campfires[campfireId];
    }
    
    renderCampfire(campfire) {
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;
        // 同页重复读档/快照时同 id 旧节点先移除，避免叠加重复营火
        const existing = document.getElementById(campfire.id);
        if (existing) existing.remove();
        
        // 与 .cell 使用同一几何：pitch = CELL_SIZE + GAP = 32，cell 从 map 原点 (0,0) 起算。
        // 旧实现用 col*30/row*30/30×30（忽略 2px 间距与原点），每列/行漂移 2px，
        // 例如 (7,26) 会偏到 (963,323)，而真实格在 (1017,339)（li5q）。
        const gridCfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.GRID) || {};
        const cellSize = gridCfg.CELL_SIZE || 30;
        const gap = gridCfg.GAP != null ? gridCfg.GAP : 2;
        const pitch = cellSize + gap;
        
        const campfireElement = document.createElement('div');
        campfireElement.id = campfire.id;
        campfireElement.className = 'campfire building';
        campfireElement.style.position = 'absolute';
        campfireElement.style.left = `${campfire.col * pitch}px`;
        campfireElement.style.top = `${campfire.row * pitch}px`;
        campfireElement.style.width = `${pitch}px`;
        campfireElement.style.height = `${pitch}px`;
        campfireElement.style.zIndex = '3';
        campfireElement.dataset.row = campfire.row;
        campfireElement.dataset.col = campfire.col;
        campfireElement.dataset.player = campfire.player;
        
        campfireElement.innerHTML = `
            <img class="campfire-icon" src="images/structures/campfire.png" alt="篝火" style="width: 100%; height: 100%; object-fit: contain;">
            <div class="campfire-health-bar">
                <div class="campfire-health-fill" style="width: 100%"></div>
            </div>
        `;
        
        mapContainer.appendChild(campfireElement);
    }
    
    updateCampfireHealthBar(campfire) {
        const element = document.getElementById(campfire.id);
        if (!element) return;
        
        const healthFill = element.querySelector('.campfire-health-fill');
        if (healthFill) {
            const percentage = (campfire.health / campfire.maxHealth) * 100;
            healthFill.style.width = `${percentage}%`;
        }
    }
    
    getCampfireVisionRange(campfire) {
        return campfire.visionRange || 7;
    }
    
    isPositionInCampfire(row, col) {
        return this.getCampfireAt(row, col) !== null;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = StructureManager;
}

window.StructureManager = StructureManager;
