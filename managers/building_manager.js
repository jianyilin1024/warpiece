class BuildingManager {
    constructor(game) {
        this.game = game;
        this.buildingMode = false;
        this.selectedBuilding = null;
        this.buildingClickListener = null;
        this.placementHistory = [];
        this.availableBuildings = (window._BUILDINGS_AVAILABLE) || [
            { id: 'campfire', name: '篝火', icon: '🔥', price: 6, visionRange: 7, health: 12, size: 1 },
            { id: 'recruit', name: '招募援兵', actionPoints: 3 },
            { id: 'upgrade', name: '升级大营', type: 'upgrade' }
        ];
        this.deploymentUnits = (window._BUILDINGS_DEPLOYMENT_UNITS) || [
            { id: 'axe_warrior', name: '战斧兵', basePrice: 10 },
            { id: 'armor_destroyer', name: '破甲锥手', basePrice: 4 },
            { id: 'sword_warrior', name: '剑士', basePrice: 6 },
            { id: 'spearman', name: '长矛兵', basePrice: 7 },
            { id: 'strongman', name: '壮汉', basePrice: 8 },
            { id: 'shield_bearer', name: '盾兵', basePrice: 12 },
            { id: 'archer', name: '弓箭手', basePrice: 6 },
            { id: 'crossbowman', name: '弩手', basePrice: 6 },
            { id: 'cavalry', name: '轻骑兵', basePrice: 16 },
            { id: 'knight', name: '骑士', basePrice: 36 },
            { id: 'knight_apprentice', name: '骑士学徒', basePrice: 8 },
            { id: 'healer', name: '治疗师', basePrice: 32 },
            { id: 'ballista', name: '床弩', basePrice: 32 },
            { id: 'elephant_warrior', name: '象兵', basePrice: 100 }
        ];
        this.selectedDeploymentIndex = 0;
        this.deleteMode = false;
    }

    initializeDeploymentMode() {
        this.selectedDeploymentIndex = 0;
        this.deleteMode = false;
        this.exitBuildingMode();
        
        if (this.deploymentUnits.length > 0) {
            const unit = this.deploymentUnits[0];
            this.enterDeploymentMode(unit);
        }
        this.updateDeploymentSelection();
    }
    
    setupListeners() {
        this.setupBuildingPanelListeners();
        this.setupKeyboardListeners();
    }

    setupKeyboardListeners() {
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.key === 'z' && this.game.isPreparationPhase) {
                e.preventDefault();
                if (this.undoLastPlacement()) {
                    console.log('Undo successful');
                } else {
                    console.log('Nothing to undo');
                }
            }
            
            if (this.game.gameMode === 'deployment' && this.game.isPreparationPhase) {
                if (e.key === 'h' || e.key === 'H') {
                    this.handleDeploymentKeyH();
                } else if (e.key === 'w' || e.key === 'W') {
                    this.handleDeploymentKeyW();
                } else if (e.key === 's' || e.key === 'S') {
                    this.handleDeploymentKeyS();
                }
            }
        });
    }
    
    handleDeploymentKeyH() {
        if (this.deleteMode) {
            this.exitDeleteMode();
            this.game.displayManager.showMessage('已退出删除模式');
        }
    }
    
    handleDeploymentKeyW() {
        if (this.deploymentUnits.length === 0) return;

        if (this.selectedDeploymentIndex < 0) {
            this.selectedDeploymentIndex = 0;
        } else {
            this.selectedDeploymentIndex--;
            if (this.selectedDeploymentIndex < 0) {
                this.selectedDeploymentIndex = this.deploymentUnits.length;
            }
        }

        this.updatePlacementMode();
        this.updateDeploymentSelection();
    }

    handleDeploymentKeyS() {
        if (this.deploymentUnits.length === 0) return;

        if (this.selectedDeploymentIndex < 0) {
            this.selectedDeploymentIndex = 0;
        } else {
            this.selectedDeploymentIndex++;
            if (this.selectedDeploymentIndex > this.deploymentUnits.length) {
                this.selectedDeploymentIndex = 0;
            }
        }

        this.updatePlacementMode();
        this.updateDeploymentSelection();
    }

    updatePlacementMode() {
        if (this.selectedDeploymentIndex === this.deploymentUnits.length) {
            if (!this.deleteMode) {
                this.exitBuildingMode();
                this.enterDeleteMode();
            }
        } else if (this.selectedDeploymentIndex >= 0) {
            const unit = this.deploymentUnits[this.selectedDeploymentIndex];
            if (this.deleteMode) {
                this.exitDeleteMode();
            }
            if (!this.buildingMode || this.selectedBuilding?.id !== unit.id) {
                this.enterDeploymentMode(unit);
            }
        }
    }
    
    updateDeploymentSelection() {
        // 没有进入放置/删除模式时不显示选中高亮，避免“看起来选了战斧兵但实际没选”
        const showSelection = this.buildingMode || this.deleteMode;
        let selectedButton = null;
        this.deploymentUnits.forEach((unit, index) => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (button) {
                if (showSelection && !this.deleteMode && index === this.selectedDeploymentIndex) {
                    button.classList.add('selected-deployment-unit');
                    selectedButton = button;
                } else {
                    button.classList.remove('selected-deployment-unit');
                }
            }
        });

        const deleteButton = document.getElementById('deploy-unit-delete');
        if (deleteButton) {
            if (showSelection && this.deleteMode && this.selectedDeploymentIndex === this.deploymentUnits.length) {
                deleteButton.classList.add('selected-deployment-unit');
                selectedButton = deleteButton;
            } else {
                deleteButton.classList.remove('selected-deployment-unit');
            }
        }

        if (selectedButton) {
            selectedButton.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
    }
    
    getSelectedDeploymentUnit() {
        if (this.selectedDeploymentIndex >= 0 && this.selectedDeploymentIndex < this.deploymentUnits.length) {
            return this.deploymentUnits[this.selectedDeploymentIndex];
        }
        return null;
    }
    
    setupBuildingPanelListeners() {
        if (this.game.gameMode === 'deployment') {
            this.setupDeploymentPanelListeners();
        } else {
            this.availableBuildings.forEach(building => {
                const button = document.getElementById(`building-${building.id}`);
                if (button) {
                    button.addEventListener('click', () => {
                        this.handleBuildingSelect(building);
                    });
                }
            });
        }
    }
    
    setupDeploymentPanelListeners() {
        this.deploymentUnits.forEach((unit, index) => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (button) {
                button.addEventListener('click', () => {
                    this.selectedDeploymentIndex = index;
                    this.updatePlacementMode();
                    this.updateDeploymentSelection();
                });
            }
        });

        const deleteButton = document.getElementById('deploy-unit-delete');
        if (deleteButton) {
            deleteButton.addEventListener('click', () => {
                this.selectedDeploymentIndex = this.deploymentUnits.length;
                this.updatePlacementMode();
                this.updateDeploymentSelection();
            });
        }
    }

    enterDeleteMode() {
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) return;
        this.exitBuildingMode();
        this.deleteMode = true;
        this.setupBuildingClickListener();
        this.game.displayManager.showMessage('删除模式：点击地图上的单位删除');
    }

    exitDeleteMode() {
        this.deleteMode = false;
        this.removeBuildingClickListener();
    }

    handleDeploymentUnitSelect(unit) {
        const index = this.deploymentUnits.findIndex(u => u.id === unit.id);
        if (index >= 0) {
            this.selectedDeploymentIndex = index;
            this.updateDeploymentSelection();
        }
    }
    
    checkDeploymentUnitLimit(unitId, player) {
        if (unitId === 'elephant_warrior') {
            const playerUnits = this.game.playerManager.players[player].units;
            const elephantCount = playerUnits.filter(u => u.type === 'elephant_warrior' && !u.isDead).length;
            if (elephantCount >= 2) {
                return { allowed: false, message: '每个玩家最多只能拥有2个象兵！' };
            }
        }
        return { allowed: true };
    }
    
    /** 当前应该操作/展示哪个玩家：在线同时布阵时是本人，否则按准备阶段玩家 */
    getActivePreparationPlayer() {
        if (this.game.isPreparationPhase) {
            if (this.game.isOnlineMode && this.game.simultaneousPreparation) return this.game.onlinePlayerId || this.game.preparationPhasePlayer || 1;
            return this.game.preparationPhasePlayer;
        }
        return this.game.playerManager.currentPlayerId;
    }

    enterDeploymentMode(unit) {
        if (!this.game.isPreparationPhase) {
            alert('准备阶段已结束，无法放置单位！');
            return false;
        }

        const currentPlayer = this.getActivePreparationPlayer();

        const limitCheck = this.checkDeploymentUnitLimit(unit.id, currentPlayer);
        if (!limitCheck.allowed) {
            alert(limitCheck.message);
            return false;
        }

        this.buildingMode = true;
        this.selectedBuilding = unit;

        this.setupBuildingClickListener();
        this.updateDeploymentSelection();
        return true;
    }
    
    updateDeploymentButtons() {
        this.deploymentUnits.forEach(unit => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (!button) return;
            
            if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === unit.id) {
                button.classList.add('selected-deployment-unit');
                button.classList.remove('selected');
            } else {
                button.classList.remove('selected-deployment-unit');
                button.classList.remove('selected');
            }
        });
    }
    
    handleBuildingSelect(building) {
        if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === building.id) {
            this.exitBuildingMode();
            return;
        }
        
        if (building.id === 'recruit') {
            this.handleRecruitSelect();
            return;
        }
        
        if (building.id === 'upgrade') {
            this.handleUpgradeSelect();
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        
        if (player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法建造建筑！');
            return;
        }
        
        const gold = this.game.playerManager.getGold(currentPlayer);
        if (gold < building.price) {
            alert(`金币不足！建造${building.name}需要${building.price}金币。`);
            return;
        }
        
        if (!this.hasStrongmanInVision(currentPlayer)) {
            alert('建造篝火需要在大力士的视野范围内！');
            return;
        }
        
        this.enterBuildingMode(building);
    }
    
    handleRecruitSelect() {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        
        if (player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法招募援兵！');
            return;
        }
        
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);
        if (actionPoints < 3) {
            alert('行动点不足！招募援兵需要3行动点。');
            return;
        }
        
        this.exitBuildingMode();
        this.game.actionManager.enterRecruitMode();
    }
    
    handleUpgradeSelect() {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const base = this.game.structureManager.getBase(currentPlayer);
        
        if (!base) {
            alert('找不到己方大营！');
            return;
        }
        
        if (base.level >= base.maxLevel) {
            alert('大营已达最高等级！');
            return;
        }
        
        const unitCount = this.game.playerManager.players[currentPlayer].units.length;
        const maxUnits = 32;
        
        if (unitCount < maxUnits) {
            alert(`单位数量不足！升级大营需要达到单位上限(${maxUnits}个)，当前有${unitCount}个单位。`);
            return;
        }
        
        const roundNumber = this.game.turnManager ? this.game.turnManager.roundNumber : 1;
        const currentDay = Math.floor((roundNumber - 1) / 24) + 1;
        const upgradeCost = currentDay >= 2 ? 256 : 128;
        
        const gold = this.game.playerManager.getGold(currentPlayer);
        
        if (gold < upgradeCost) {
            alert(`金币不足！升级大营需要${upgradeCost}金币。`);
            return;
        }
        
        const success = this.game.playerManager.consumeGold(currentPlayer, upgradeCost);
        
        if (success) {
            // 与 StructureManager.completeBaseUpgrade 的 2 级大营效果保持一致：
            // 等级、生命上限/当前生命、单位上限、行动点加成、训练营上限一起提升；
            // 否则只涨 level，存档恢复后这些“隐藏加成”也从没生效过。
            base.level = 2;
            base.maxLevel = base.maxLevel || 2;
            base.maxHealth = (base.maxHealth || 128) + 32;
            base.health = Math.min((base.health || 0) + 32, base.maxHealth);
            base.unitLimit = 64;
            base.actionPointBonus = 4;
            base.trainingCampBonus = 2;
            if (this.game.healthBarController && typeof this.game.healthBarController.updateBaseHealthBar === 'function') {
                this.game.healthBarController.updateBaseHealthBar(currentPlayer);
            }
            if (this.game.structureManager && typeof this.game.structureManager.updateBaseUpgradeDisplay === 'function') {
                this.game.structureManager.updateBaseUpgradeDisplay(base);
            }
            this.game.updateGameInfo();

            if (this.game.isOnlineMode && this.game.onlineSync) {
                this.game.onlineSync.broadcast('upgrade_base', {
                    player: currentPlayer,
                    level: base.level
                });
            }

            alert('大营升级成功！已升级为2级大营。');
        }
    }
    
    hasStrongmanInVision(player) {
        const strongmen = this.game.strongmanManager?.getStrongmenByPlayer?.(player) || [];
        if (strongmen.length === 0) return false;
        return true;
    }
    
    isInStrongmanVision(row, col, player) {
        const strongmen = this.game.strongmanManager?.getStrongmenByPlayer?.(player) || [];
        
        for (const strongman of strongmen) {
            const visionRange = this.game.fogOfWarManager?.getUnitVisionRange?.(strongman) || (strongman.speed + 3);
            const distance = Math.abs(strongman.row - row) + Math.abs(strongman.col - col);
            
            if (distance <= visionRange) {
                return true;
            }
        }
        
        return false;
    }
    
    enterBuildingMode(building) {
        this.buildingMode = true;
        this.selectedBuilding = building;
        document.body.classList.add('building-mode');
        
        this.markAvailableBuildingPositions();
        this.setupBuildingClickListener();
        this.updateBuildingButtons();
    }
    
    exitBuildingMode() {
        this.buildingMode = false;
        this.selectedBuilding = null;
        document.body.classList.remove('building-mode');
        
        this.clearAvailableBuildingPositions();
        this.removeBuildingClickListener();
        
        if (this.game.gameMode === 'deployment') {
            this.updateDeploymentButtons();
        } else {
            this.updateBuildingButtons();
        }
    }
    
    markAvailableBuildingPositions() {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const cell = document.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
                if (!cell) continue;
                
                const piece = this.game.grid[row][col];
                const isOccupied = piece !== null && piece !== undefined && !piece?.isDead;
                const hasCampfire = this.game.structureManager.getCampfireAt(row, col) !== null;
                
                if (!isOccupied && !hasCampfire && this.isInStrongmanVision(row, col, currentPlayer)) {
                    cell.classList.add('available-building');
                }
            }
        }
    }
    
    clearAvailableBuildingPositions() {
        const availableCells = document.querySelectorAll('.available-building');
        availableCells.forEach(cell => cell.classList.remove('available-building'));
    }
    
    setupBuildingClickListener() {
        const gameContainer = document.querySelector('.game-container');

        if (this.buildingClickListener) {
            gameContainer.removeEventListener('click', this.buildingClickListener);
        }

        this.buildingClickListener = (e) => {
            // Ctrl/⌘ 拖图会平移地图；浏览器 mouseup 后仍会合成 click，必须抑制，
            // 否则拖图松手会被当成“点击格子放置单位”（真实布阵阶段也会误放）。
            if (e.ctrlKey || e.metaKey || (e.button != null && e.button !== 0)) return;
            if (this.game.mapWindowManager && typeof this.game.mapWindowManager.shouldSuppressClick === 'function'
                && this.game.mapWindowManager.shouldSuppressClick(e)) return;

            // 部署模式只允许在准备阶段放置/删除；战斗开始后立即丢弃残留的布阵点击模式。
            if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) {
                this.deleteMode = false;
                this.exitBuildingMode();
                return;
            }
            // 联机对局：对手回合不允许本地建造/放置任何东西
            if (this.game.isOnlineMode && !this.game.isPreparationPhase && !this.game.simultaneousPreparation &&
                this.game.onlinePlayerId && Number(this.game.playerManager.currentPlayerId) !== Number(this.game.onlinePlayerId)) {
                if (this.game.displayManager) this.game.displayManager.showMessage('现在是对手的回合');
                return;
            }
            if (this.game.isOnlineMode && this.game.isPreparationPhase &&
                this.game.onlinePlayerId && !this.game.simultaneousPreparation &&
                Number(this.getActivePreparationPlayer()) !== Number(this.game.onlinePlayerId)) return;

            const cell = e.target.closest('.cell');
            if (!cell) {
                if (this.deleteMode) {
                    return;
                }
                this.exitBuildingMode();
                return;
            }

            const row = parseInt(cell.dataset.row);
            const col = parseInt(cell.dataset.col);

            if (this.deleteMode) {
                this.deletePieceAt(row, col);
                return;
            }

            if (this.game.gameMode !== 'deployment') {
                if (!cell.classList.contains('available-building')) {
                    alert('该位置不可建造！需要在大力士的视野范围内。');
                    this.exitBuildingMode();
                    return;
                }
            }

            this.placeBuilding(row, col);
        };

        gameContainer.addEventListener('click', this.buildingClickListener);
    }

    deletePieceAt(row, col) {
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) return;
        const piece = this.game.grid[row]?.[col];
        if (!piece || piece.isDead) {
            this.game.displayManager.showMessage('该位置没有可删除的单位');
            return;
        }

        const currentPlayer = this.getActivePreparationPlayer();

        if (this.game.isOnlineMode && this.game.onlinePlayerId) {
            const active = this.game.isPreparationPhase && this.game.simultaneousPreparation
                ? this.game.onlinePlayerId
                : this.getActivePreparationPlayer();
            if (Number(currentPlayer) !== Number(this.game.onlinePlayerId) || Number(currentPlayer) !== Number(active)) {
                this.game.displayManager.showMessage('现在不能删除该单位');
                return;
            }
        }

        if (piece.player !== currentPlayer) {
            this.game.displayManager.showMessage('只能删除自己的单位');
            return;
        }

        const unitData = this.deploymentUnits.find(u => u.id === piece.type);
        const refund = unitData ? unitData.basePrice : 0;

        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            for (const cell of piece.occupiedCells) {
                if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                    cell.col >= 0 && cell.col < this.game.gridSizeX) {
                    this.game.grid[cell.row][cell.col] = null;
                }
            }
        } else {
            this.game.grid[row][col] = null;
        }

        if (this.game.unitRegistry) {
            this.game.unitRegistry.remove(piece);
        } else {
            const pieceIndex = this.game.pieces.indexOf(piece);
            if (pieceIndex > -1) {
                this.game.pieces.splice(pieceIndex, 1);
            }
        }

        if (this.game.isOnlineMode && this.game.onlineSync) {
            this.game.onlineSync.broadcast('delete_piece', { row, col, player: currentPlayer, pieceId: piece.id });
        }

        const playerUnits = this.game.playerManager.players[currentPlayer].units;
        const unitIndex = playerUnits.indexOf(piece);
        if (unitIndex > -1) {
            playerUnits.splice(unitIndex, 1);
        }

        const pieceElement = document.querySelector(`.piece[data-piece-id="${piece.id}"]`);
        if (pieceElement) {
            pieceElement.remove();
        }

        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            for (const cell of piece.occupiedCells) {
                const cellElement = this.game.getCellElement(cell.row, cell.col);
                if (cellElement) {
                    const cellPiece = cellElement.querySelector('.piece');
                    if (cellPiece) {
                        cellPiece.remove();
                    }
                }
            }
        }

        if (refund > 0) {
            this.game.playerManager.addGold(currentPlayer, refund);
        }

        this.game.updateGameInfo();
        this.updateDeploymentPanel();
        this.game.displayManager.showMessage(`已删除${piece.name || piece.type}，返还${refund}金币`);
    }
    
    removeBuildingClickListener() {
        const gameContainer = document.querySelector('.game-container');
        
        if (this.buildingClickListener) {
            gameContainer.removeEventListener('click', this.buildingClickListener);
            this.buildingClickListener = null;
        }
    }
    
    /**
     * 统一部署单位放置入口 — 玩家和 AI 共用同一路径
     * @param {number} row - 目标行
     * @param {number} col - 目标列
     * @param {string} unitId - 单位类型ID
     * @param {number} playerId - 放置玩家
     * @returns {Object|null} 放置成功的棋子对象，失败返回 null
     */
    placeDeploymentUnit(row, col, unitId, playerId) {
        const def = this.deploymentUnits.find(u => u.id === unitId);
        if (!def) return null;

        // 阶段与归属门禁：部署放子只能发生在准备阶段；联机只能操作自己的布阵。
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) return null;
        if (this.game.isOnlineMode && this.game.onlinePlayerId) {
            const allowed = this.game.simultaneousPreparation
                ? this.game.onlinePlayerId
                : (this.game.preparationPhasePlayer || this.game.onlinePlayerId);
            if (Number(playerId) !== Number(this.game.onlinePlayerId) || Number(playerId) !== Number(allowed)) return null;
        }

        // 轻骑兵不能放在山脉格（与 game.placePiece / 在线权威 _doPrepPlace 同一判定）。
        // 在扣金币之前拒绝，避免“先扣再退”的瞬时状态；placePiece 内仍有同一道兜底（失败会退回金币）。
        if (typeof this.game._isCavalryMountainBlockedAt === 'function' &&
            this.game._isCavalryMountainBlockedAt(unitId, row, col)) {
            return null;
        }

        const gold = this.game.playerManager.getGold(playerId);
        if (gold < def.basePrice) return null;
        if (!this.game.playerManager.consumeGold(playerId, def.basePrice)) return null;

        const placedPiece = this.game.placePiece(row, col, playerId, unitId);
        if (placedPiece) {
            if (this.game.isPreparationPhase) {
                this.placementHistory.push({
                    type: 'unit', player: playerId, piece: placedPiece,
                    row, col, cost: def.basePrice
                });
            }
            this.game.updateGameInfo();
            this.updateDeploymentPanel();
            return placedPiece;
        }
        // placePiece 失败 → 回滚金币（玩家和 AI 都适用）
        this.game.playerManager.addGold(playerId, def.basePrice);
        return null;
    }

    placeBuilding(row, col) {
        if (!this.selectedBuilding) return;

        const currentPlayer = this.getActivePreparationPlayer();

        if (this.game.gameMode === 'deployment') {
            if (!this.game.isPreparationPhase) {
                this.exitBuildingMode();
                return;
            }
            if (this.game.isOnlineMode && this.game.onlinePlayerId &&
                Number(this.game.playerManager.currentPlayerId) !== Number(this.game.onlinePlayerId) &&
                !this.game.simultaneousPreparation) {
                if (this.game.displayManager) this.game.displayManager.showMessage('现在是对手的回合');
                return;
            }
            const unit = this.selectedBuilding;
            this.placeDeploymentUnit(row, col, unit.id, currentPlayer);
            return;
        }

        if (this.selectedBuilding.id === 'campfire') {
            // 先校验金币再建造：否则 createCampfire 成功后 consumeGold 失败会白拿营火
            if (!this.game.playerManager.consumeGold(currentPlayer, this.selectedBuilding.price)) {
                alert('金币不足，无法建造营火。');
                return;
            }
            const campfire = this.game.structureManager.createCampfire(currentPlayer, row, col);

            if (campfire) {
                if (this.game.isPreparationPhase) {
                    this.placementHistory.push({
                        type: 'campfire',
                        player: currentPlayer,
                        structure: campfire,
                        row: row,
                        col: col,
                        cost: this.selectedBuilding.price
                    });
                }
                if (this.game.isOnlineMode && this.game.onlineSync) {
                    this.game.onlineSync.broadcast('place_building', { row, col, player: currentPlayer, buildingId: this.selectedBuilding.id });
                }
                this.game.updateGameInfo();
                this.exitBuildingMode();

                if (this.game.fogOfWarManager && !this.game.isPreparationPhase) {
                    this.game.fogOfWarManager.updateFog();
                }
            } else {
                // 建造失败退还金币
                this.game.playerManager.players[currentPlayer].gold += this.selectedBuilding.price;
                alert('建造失败！该位置可能被占用。');
            }
        }
    }

    undoLastPlacement() {
        if (!this.game.isPreparationPhase) {
            return false;
        }

        // 服务端权威：撤销历史只存在于本端，服务端没有对应的放置记录，
        // 强行撤销会在下一次权威快照被还原，所以联机下改用「点单位删除」这条权威路径
        if (this.game.isOnlineMode && this.game.authorityMode) {
            if (this.game.displayManager) {
                this.game.displayManager.showMessage('联机对局请用「删除」按钮撤销布阵（Ctrl+Z 仅单机可用）');
            }
            return false;
        }

        if (this.placementHistory.length === 0) {
            return false;
        }

        const lastAction = this.placementHistory.pop();

        if (lastAction.type === 'unit') {
            const piece = lastAction.piece;
            if (piece && !piece.isDead) {
                for (const cell of piece.occupiedCells) {
                    this.game.grid[cell.row][cell.col] = null;
                }

                if (this.game.unitRegistry) {
                    this.game.unitRegistry.remove(piece);
                } else {
                    const index = this.game.pieces.indexOf(piece);
                    if (index > -1) {
                        this.game.pieces.splice(index, 1);
                    }
                }

                const playerUnits = this.game.playerManager.players[lastAction.player].units;
                const unitIndex = playerUnits.indexOf(piece);
                if (unitIndex > -1) {
                    playerUnits.splice(unitIndex, 1);
                }

                const pieceElement = document.querySelector(`.piece[data-piece-id="${piece.id}"]`);
                if (pieceElement) {
                    pieceElement.remove();
                }

                this.game.playerManager.players[lastAction.player].gold += lastAction.cost;
                this.game.updateGameInfo();

                return true;
            }
        } else if (lastAction.type === 'campfire') {
            if (lastAction.structure) {
                // 营火存在 structureManager.campfires 里，必须用 removeCampfire（会一并删 DOM）
                this.game.structureManager.removeCampfire(lastAction.structure.id);
                this.game.playerManager.players[lastAction.player].gold += lastAction.cost;
                this.game.updateGameInfo();
                return true;
            }
        }

        return false;
    }
    
    updateBuildingButtons() {
        this.availableBuildings.forEach(building => {
            const button = document.getElementById(`building-${building.id}`);
            if (!button) return;
            
            if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === building.id) {
                button.classList.add('selected');
            } else {
                button.classList.remove('selected');
            }
        });
    }
    
    updateBuildingPanel() {
        if (this.game.gameMode === 'deployment') {
            this.updateDeploymentPanel();
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const gold = this.game.playerManager.getGold(currentPlayer);
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);
        const base = this.game.structureManager.getBase(currentPlayer);
        
        this.availableBuildings.forEach(building => {
            const button = document.getElementById(`building-${building.id}`);
            if (!button) return;
            
            const costElement = button.querySelector('.building-cost');
            if (costElement) {
                if (building.id === 'upgrade' && base) {
                    const roundNumber = this.game.turnManager ? this.game.turnManager.roundNumber : 1;
                    const currentDay = Math.floor((roundNumber - 1) / 24) + 1;
                    const upgradeCost = currentDay >= 2 ? 256 : 128;
                    
                    const unitCount = this.game.playerManager.players[currentPlayer].units.length;
                    const maxUnits = 32;
                    
                    costElement.textContent = `${upgradeCost}金币`;
                    costElement.style.color = gold >= upgradeCost ? '#4ade80' : '#ef4444';

                    if (base.level >= base.maxLevel) {
                        button.disabled = true;
                        button.style.opacity = '0.5';
                        costElement.textContent = '已满级';
                    } else if (unitCount < maxUnits) {
                        button.disabled = true;
                        button.style.opacity = '0.5';
                    } else {
                        button.disabled = false;
                        button.style.opacity = '1';
                    }
                } else if (building.price !== undefined) {
                    costElement.textContent = `${building.price}金币`;
                    costElement.style.color = gold >= building.price ? '#4ade80' : '#ef4444';
                } else if (building.actionPoints !== undefined) {
                    costElement.textContent = `${building.actionPoints}行动点`;
                    costElement.style.color = actionPoints >= building.actionPoints ? '#4ade80' : '#ef4444';
                }
            }
        });
    }
    
    generateDeploymentPanel() {
        const panelContent = document.getElementById('building-panel-content');
        if (!panelContent) return;

        const currentPlayer = this.getActivePreparationPlayer();
        const gold = this.game.playerManager.getGold(currentPlayer);
        const isPreparation = this.game.isPreparationPhase;

        let html = '';

        this.deploymentUnits.forEach(unit => {
            const canAfford = gold >= unit.basePrice;
            const costColor = canAfford ? '#4ade80' : '#ef4444';
            const disabled = !isPreparation ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : '';

            html += `
                <button class="building-button deploy-unit-button" id="deploy-unit-${unit.id}" title="${unit.name} - ${unit.basePrice}金币" ${disabled}>
                    <div class="building-unit-icon" id="deploy-unit-img-${unit.id}" data-unit-type="${unit.id}"></div>
                    <span class="building-name">${unit.name}</span>
                    <span class="building-cost" style="color: ${costColor}">${unit.basePrice}金币</span>
                </button>
            `;
        });

        const deleteDisabled = !isPreparation ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : '';
        html += `
            <button class="building-button deploy-unit-button delete-button" id="deploy-unit-delete" title="删除单位 - 点击地图上的单位删除" ${deleteDisabled}>
                <span class="building-icon">🗑️</span>
                <span class="building-name">删除</span>
                <span class="building-cost" style="color: #ff6666">退回金币</span>
            </button>
        `;

        panelContent.innerHTML = html;

        // 渲染每个单位的图片素材（多层叠加）
        if (typeof UnitRenderer !== 'undefined') {
            this.deploymentUnits.forEach(unit => {
                const imgContainer = document.getElementById(`deploy-unit-img-${unit.id}`);
                if (!imgContainer) return;
                try {
                    UnitRenderer.render(imgContainer, {
                        type: unit.id,
                        direction: 'right',
                        occupiedCells: null
                    }, currentPlayer, {});
                } catch (e) {
                    console.warn(`[BuildingManager] 渲染单位图片失败: ${unit.id}`, e);
                }
            });
        }

        if (isPreparation) {
            this.setupDeploymentPanelListeners();
        }
    }
    
    updateDeploymentPanel() {
        const currentPlayer = this.getActivePreparationPlayer();
        const gold = this.game.playerManager.getGold(currentPlayer);
        
        this.deploymentUnits.forEach(unit => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (!button) return;
            
            const costElement = button.querySelector('.building-cost');
            if (costElement) {
                costElement.style.color = gold >= unit.basePrice ? '#4ade80' : '#ef4444';
            }
        });
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = BuildingManager;
}

window.BuildingManager = BuildingManager;
