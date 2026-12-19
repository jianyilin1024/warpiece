/**
 * MovementManager - 单位移动管理器
 * 负责处理游戏中所有单位的移动逻辑
 * 包括普通移动、滚动地图移动、床弩移动、批量移动等
 */
class MovementManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.pieceMoves = {};
        this.movedPieces = new Set();
        this.hasMovedPiece = false;
        this.moveDistance = {};
        this.lastPhaseMoveDistance = {};
        this.enteredWaterThisTurn = new Set();
        this.startedTurnInWater = new Set();
        this.synchronizedUnitsMovedThisTurn = new Set();
        // 多格单位（象兵/床弩）移动后延迟重建 DOM 的定时器；按单位只保留最新一次，避免快速连移产生空壳 DOM
        this._multiCellRenderTimers = new Map();
    }

    /** 多格单位 DOM 重建后，若仍处于选中态则重新挂上选中框/方向箭头（象兵、床弩通用） */
    _restoreSelectionEffects(piece) {
        if (!piece || !piece.id) return;
        const mh = this.game && this.game.mouseHandler;
        if (!mh || typeof mh.createSelectionEffect !== 'function') return;
        const single = this.game.selectedPiece;
        const singleHit = !!(single && (single.id === piece.id ||
            (single.row != null && single.col != null && this.game.grid[single.row]?.[single.col] === piece)));
        const batchHit = (this.game.selectedPieces || []).some(p => p && p.id === piece.id);
        if (!singleHit && !batchHit) return;
        const el = document.querySelector(`.pieces-layer .piece[data-piece-id="${piece.id}"]`);
        if (!el) return;
        mh.createSelectionEffect(piece.row, piece.col);
    }

    /**
     * 多格单位移动后的 DOM 收尾：按单位“当前”坐标重建，而不是使用上次调度时捕获的旧坐标。
     * 连续快速移动时只保留最新定时器；重建前先清除同名棋子的全部旧元素（含空壳），
     * 避免 renderPiece 看到已存在的多格元素就提前 return，留下无图/无选中的空壳。
     */
    _finalizeMultiCellRender(piece) {
        if (!piece || !piece.id) return;
        document.querySelectorAll(`.pieces-layer .piece[data-piece-id="${piece.id}"]`).forEach(el => el.remove());
        this.game.renderPiece(piece.row, piece.col, piece.player, piece.id);
        const newEl = document.querySelector(`.pieces-layer .piece[data-piece-id="${piece.id}"]`);
        if (newEl && this.game.directionArrowManager) {
            this.game.directionArrowManager.createDirectionArrow(newEl, piece.direction);
        }
        this._restoreSelectionEffects(piece);
        this.updateAttackIndicators();
    }
    
    /**
     * 获取单位移动的行动点消耗
     * 阵型中的单位消耗会减少
     * @param {Object} piece - 单位对象
     * @returns {number} 行动点消耗
     */
    getActionPointCost(piece) {
        const gridPiece = this.game.grid[piece.row]?.[piece.col];
        const actualPiece = gridPiece || piece;
        
        const formationStatus = actualPiece.turnStartFormationStatus;
        const formations = actualPiece.turnStartFormations;
        
        if (formationStatus === true && formations && formations.size > 0) {
            const unitCount = this.game.formationManager.getUnityFormationUnitCountFromFormations(formations);
            const cost = unitCount > 0 ? 1 / unitCount : 1;
            return cost;
        }
        
        const isFirstMove = !this.movedPieces.has(piece.id);
        
        if (piece.type === 'elephant_warrior') {
            return isFirstMove ? 4 : 0;
        }
        
        if (piece.type === 'ballista') {
            return isFirstMove ? 2 : 0;
        }
        
        const isCavalry = piece.type === 'cavalry' || piece.type === 'knight';
        
        if (isCavalry && isFirstMove) {
            return 2;
        }
        
        return isFirstMove ? 1 : 0;
    }
    
    /**
     * 为单位移动消耗行动点
     * @param {Object} piece - 单位对象
     * @returns {boolean} 是否成功消耗
     */
    consumeActionPointsForPiece(piece) {
        if (this.game.chargeForwardActive) {
            return true;
        }
        
        if (this.game.statusManager && this.game.statusManager.hasStatus(piece, StatusManager.STATUS_TYPES.SYNCHRONIZED)) {
            const currentPlayer = this.game.playerManager.currentPlayerId;
            if (piece.player === currentPlayer) {
                if (this.synchronizedUnitsMovedThisTurn.has(currentPlayer)) {
                    return true;
                }
                this.synchronizedUnitsMovedThisTurn.add(currentPlayer);
            }
        }
        
        const cost = this.getActionPointCost(piece);
        const currentPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
        
        if (currentPoints < cost) {
            return false;
        }
        
        this.game.playerManager.consumeActionPoints(
            this.game.playerManager.currentPlayerId, 
            cost
        );
        return true;
    }
    
    /**
     * 获取单位当前回合的移动距离
     * @param {string} pieceId - 单位ID
     * @returns {number} 移动距离
     */
    getMoveDistance(pieceId) {
        return this.moveDistance[pieceId] || 0;
    }
    
    
    /**
     * 记录单位移动距离
     * @param {string} pieceId - 单位ID
     * @param {number} distance - 移动距离
     */
    recordMoveDistance(pieceId, distance) {
        if (!this.moveDistance[pieceId]) {
            this.moveDistance[pieceId] = 0;
        }
        this.moveDistance[pieceId] += distance;
    }
    
    
    
    /**
     * 重置指定玩家的所有单位移动距离
     * @param {number} playerId - 玩家ID
     */
    resetPlayerMoveDistances(playerId) {
        const units = this.game.unitRegistry ? this.game.unitRegistry.getByPlayer(playerId) : this.game.pieces.filter(p => p.player === playerId);
        for (const piece of units) {
                this.lastPhaseMoveDistance[piece.id] = this.moveDistance[piece.id] || 0;
                this.moveDistance[piece.id] = 0;
                
                if (this.game.gridManager) {
                    const cellData = this.game.gridManager.getCellData(piece.row, piece.col);
                    if (cellData && cellData.terrainType === 'mountain') {
                        if (!this.pieceMoves[piece.id]) {
                            this.pieceMoves[piece.id] = 0;
                        }
                        this.pieceMoves[piece.id]++;
                    }
                    
                    if (cellData && cellData.terrainType === 'water') {
                        this.startedTurnInWater.add(piece.id);
                    }
                }
        }
    }
    
    /**
     * 滑动移动单位（带动画效果）
     * @param {number} fromRow - 起始行
     * @param {number} fromCol - 起始列
     * @param {number} toRow - 目标行
     * @param {number} toCol - 目标列
     * @param {Object} piece - 单位对象
     * @param {boolean} isBatchMove - 是否批量移动
     * @param {Function} onComplete - 完成回调
     */
    slidePiece(fromRow, fromCol, toRow, toCol, piece, isBatchMove = false, onComplete = null) {
        const piecesLayer = document.getElementById('pieces-layer');

        if (this.game.isOnlineMode && this.game.onlineSync && piece && !this.game.onlineSync._receiving) {
            const moveData = {
                pieceId: piece.id,
                fromRow, fromCol,
                toRow, toCol,
                direction: piece.direction || null
            };
            this.game.onlineSync.broadcast('move_piece', moveData);
        }

        let pieceElement = piecesLayer.querySelector(`[data-row="${fromRow}"][data-col="${fromCol}"]`);
        
        if (!pieceElement && piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = piecesLayer.querySelector(`[data-row="${minRow}"][data-col="${minCol}"]`);
        }
        
        if (!pieceElement) return;
        
        let targetMinRow = toRow;
        let targetMinCol = toCol;
        
        if (piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            targetMinRow = toRow - 1;
            targetMinCol = toCol - 1;
        }
        
        pieceElement.dataset.row = targetMinRow;
        pieceElement.dataset.col = targetMinCol;
        
        const cellSize = GAME_CONFIG.GRID.CELL_SIZE;
        const gap = GAME_CONFIG.GRID.GAP;
        const pieceSize = 26;
        
        let targetLeft, targetTop;
        let currentLeft, currentTop;
        
        if (piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            targetLeft = targetMinCol * (cellSize + gap);
            targetTop = targetMinRow * (cellSize + gap);
            currentLeft = (fromCol - 1) * (cellSize + gap);
            currentTop = (fromRow - 1) * (cellSize + gap);
        } else {
            targetLeft = toCol * (cellSize + gap) + (cellSize - pieceSize) / 2 + 2;
            targetTop = toRow * (cellSize + gap) + (cellSize - pieceSize) / 2 + 2;
            currentLeft = fromCol * (cellSize + gap) + (cellSize - pieceSize) / 2 + 2;
            currentTop = fromRow * (cellSize + gap) + (cellSize - pieceSize) / 2 + 2;
        }
        
        // 滚筒地图：同步所有投影中对应棋子的位置 + dataset
        if (this.game.scrollingMap && this.game.projectionManager) {
            const baseId = pieceElement.dataset.pieceId;
            if (baseId) {
                const G = this.game;
                this.game.projectionManager.forEachProjection((root, copyIndex) => {
                    const ghosts = root.querySelectorAll(`[data-piece-id="${baseId}_p${copyIndex}"]`);
                    for (let g = 0; g < ghosts.length; g++) {
                        const ghost = ghosts[g];
                        ghost.style.left = targetLeft + 'px';
                        ghost.style.top = targetTop + 'px';
                        ghost.dataset.row = targetMinRow;
                        ghost.dataset.col = targetMinCol;
                    }
                });
            }
        }
        
        const isFastMove = this.pieceMoves[piece.id] > 0 && !isBatchMove;
        
        const isSwift = piece.type === 'swift_civilian';
        const baseMoveDuration = isSwift ? 120 : 250;
        // AI 加速时移动动画缩到极短
        const moveDuration = this.game.aiAccelerated ? 10 : baseMoveDuration;
        
        if (isFastMove) {
            pieceElement.style.left = targetLeft + 'px';
            pieceElement.style.top = targetTop + 'px';
            if (onComplete) onComplete(pieceElement);
        } else {
            this.createGhostEffect(pieceElement, currentLeft, currentTop, targetLeft, targetTop, piece.player, moveDuration);
            
            pieceElement.classList.add('piece-moving');
            pieceElement.style.left = targetLeft + 'px';
            pieceElement.style.top = targetTop + 'px';
            
            pieceElement.style.transition = `left ${moveDuration}ms cubic-bezier(0.4, 0, 0.2, 1), top ${moveDuration}ms cubic-bezier(0.4, 0, 0.2, 1)`;
            
            setTimeout(() => {
                pieceElement.classList.remove('piece-moving');
                pieceElement.style.transition = '';
                if (onComplete) onComplete(pieceElement);
            }, moveDuration);
        }
    }
    
    /**
     * 创建移动残影效果
     * @param {HTMLElement} pieceElement - 单位DOM元素
     * @param {number} startX - 起始X坐标
     * @param {number} startY - 起始Y坐标
     * @param {number} endX - 结束X坐标
     * @param {number} endY - 结束Y坐标
     * @param {number} player - 玩家ID
     * @param {number} duration - 动画持续时间
     */
    createGhostEffect(pieceElement, startX, startY, endX, endY, player, duration = 300) {
        const piecesLayer = document.getElementById('pieces-layer');
        
        const ghostCount = 2;
        
        for (let i = 0; i < ghostCount; i++) {
            const ghost = pieceElement.cloneNode(true);
            ghost.classList.add('ghost-piece');
            ghost.style.opacity = '0.6';
            ghost.style.filter = `brightness(0.8) contrast(1.2)`;
            ghost.style.pointerEvents = 'none';
            ghost.style.zIndex = '5';
            
            ghost.style.left = startX + 'px';
            ghost.style.top = startY + 'px';
            ghost.style.transition = `opacity ${duration}ms cubic-bezier(0.4, 0, 0.2, 1), transform ${duration}ms cubic-bezier(0.4, 0, 0.2, 1)`;
            
            piecesLayer.appendChild(ghost);
            
            const delay = (i + 1) * (duration / (ghostCount + 1));
            setTimeout(() => {
                ghost.style.opacity = '0';
                ghost.style.transform = 'scale(0.7)';
            }, delay);
            
            setTimeout(() => {
                if (ghost.parentNode) {
                    ghost.parentNode.removeChild(ghost);
                }
            }, duration + 100);
        }
    }
    
    /**
     * 移动单位
     * 处理单位移动的核心逻辑，包括方向更新、状态检查等
     * @param {number} fromRow - 起始行
     * @param {number} fromCol - 起始列
     * @param {number} toRow - 目标行
     * @param {number} toCol - 目标列
     */
    movePiece(fromRow, fromCol, toRow, toCol, opts) {
        if (this.game.isPreparationPhase) {
            return;
        }

        const piece = this.game.grid[fromRow][fromCol];
        if (!piece) {
            return;
        }
        
        if (piece.type === 'ballista' && piece.ballistaHasAttackedThisTurn) {
            return;
        }
        
        if (piece.type === 'ballista' && piece.ballistaSpacePressedThisTurn) {
            return;
        }
        
        if (piece.type === 'ballista') {
            return this.moveBallista(fromRow, fromCol, toRow, toCol, piece);
        }
        
        if (piece.type === 'elephant_warrior' && this.game.elephantWarriorManager) {
            return this.moveElephantWarrior(fromRow, fromCol, toRow, toCol, piece);
        }
        
        const hasStunStatus = this.game.statusManager.hasStatus(piece, 'stunned');
        
        if (this.game.statusManager.hasStatus(piece, 'stunned')) {
            return;
        }
        
        const shieldBearerCheck = piece.type === 'shield_bearer' && piece.shieldMode === 'erected';
        
        if (piece.type === 'shield_bearer' && piece.shieldMode === 'erected') {
            return;
        }
        
        const pieceId = piece.id;
        
        let maxMoves = piece.moveSpeed + (piece.extraMoves || 0);
        
        const currentMoves = this.pieceMoves[pieceId] || 0;
        
        if (currentMoves >= maxMoves) {
            if ((piece.type === 'knight' || piece.type === 'knight_apprentice') && this.game.knightApprenticeManager) {
                const formationInfo = this.game.knightApprenticeManager.isInReverseWedgeFormation(piece);
                if (formationInfo && this.game.knightApprenticeManager.canUseWedgeBonus(piece)) {
                    maxMoves += 1;
                }
            }
        }
        
        if (currentMoves >= maxMoves) {
            return;
        }
        
        const rowDiff = Math.abs(toRow - fromRow);
        const colDiff = Math.abs(toCol - fromCol);
        
        const isNormalMove = (rowDiff <= 1 && colDiff <= 1) && (rowDiff > 0 || colDiff > 0);
        
        let adjustedToCol = toCol;
        let isRollingMove = false;
        
        if (this.game.scrollingMap) {
            // 滚动模式下任何越界列都通过 ncol 包装（跨边界移动或直接跳跃）
            adjustedToCol = this.game.ncol(toCol);
            isRollingMove = (adjustedToCol !== toCol) || 
                Math.abs(toCol - fromCol) > 1 ||
                (toCol === -1 || toCol === this.game.gridSizeX);
        }
        
        const colDiffForDirection = toCol - fromCol;
        const rowDiffForDirection = toRow - fromRow;
        
        if (piece.type === 'knight' && this.game.knightManager) {
            const moveDirection = this.getDirectionFromMovement(colDiffForDirection, rowDiffForDirection);
            if (moveDirection && !this.game.knightManager.canMoveInDirection(piece, moveDirection)) {
                return;
            }
        }
        
        if (isNormalMove || isRollingMove) {
            const isOutOfBounds = toRow < 0 || toRow >= this.game.gridSizeY || adjustedToCol < 0 || adjustedToCol >= this.game.gridSizeX;
            
            let targetCellOccupied = false;
            
            if (this.game.gridManager) {
                const fromCellData = this.game.gridManager.getCellData(fromRow, fromCol);
                const targetCellData = this.game.gridManager.getCellData(toRow, adjustedToCol);
                
                if (fromCellData && targetCellData) {
                    if (fromCellData.terrainType === 'water' && targetCellData.terrainType !== 'water') {
                        if (this.enteredWaterThisTurn.has(pieceId) && !this.startedTurnInWater.has(pieceId)) {
                            return;
                        }
                    }
                    
                    if (piece.type === 'cavalry' && targetCellData.terrainType === 'mountain') {
                        return;
                    }
                }
            }
            
            if (piece.occupiedCells && piece.occupiedCells.length > 1) {
                const newOccupiedCells = [];
                for (let r = toRow - 1; r <= toRow + 1; r++) {
                    for (let c = adjustedToCol - 1; c <= adjustedToCol + 1; c++) {
                        newOccupiedCells.push({ row: r, col: c });
                    }
                }
                
                const currentOccupiedSet = new Set(
                    piece.occupiedCells.map(c => `${c.row},${c.col}`)
                );
                
                for (const cell of newOccupiedCells) {
                    if (cell.row < 0 || cell.row >= this.game.gridSizeY || 
                        cell.col < 0 || cell.col >= this.game.gridSizeX) {
                        targetCellOccupied = true;
                        break;
                    }
                    
                    const cellKey = `${cell.row},${cell.col}`;
                    if (currentOccupiedSet.has(cellKey)) {
                        continue;
                    }
                    
                    const cellContent = this.game.grid[cell.row]?.[cell.col];
                    if (cellContent && cellContent !== piece && !cellContent.isDead) {
                        targetCellOccupied = true;
                        break;
                    }
                }
            } else {
                const targetPiece = this.game.grid[toRow][adjustedToCol];
                targetCellOccupied = !isOutOfBounds && targetPiece !== null && !targetPiece?.isDead;
            }
            
            const isBlockedByShield = !isOutOfBounds && this.isBlockedByEnemyShield(toRow, adjustedToCol, piece, fromRow, fromCol);
            
            if (isOutOfBounds || targetCellOccupied || isBlockedByShield) {
                if (this.isDirectionAlreadyCorrect(piece, colDiffForDirection, rowDiffForDirection)) {
                    return;
                }
                
                if (!this.movedPieces.has(pieceId)) {
                    const turnCost = this.getActionPointCost(piece);
                    const currentPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
                    
                    if (!this.game.chargeForwardActive && currentPoints < turnCost) {
                        return;
                    }
                    
                    if (!this.game.chargeForwardActive) {
                        this.game.playerManager.consumeActionPoints(
                            this.game.playerManager.currentPlayerId, 
                            turnCost
                        );
                    }
                    this.movedPieces.add(pieceId);
                }
                
                this.updatePieceDirection(piece, colDiffForDirection, rowDiffForDirection, piece.row, piece.col);
                
                const piecesLayer = document.getElementById('pieces-layer');
                const pieceElement = piecesLayer.querySelector(`[data-row="${fromRow}"][data-col="${fromCol}"]`);
                if (pieceElement) {
                    this.game.directionArrowManager.createDirectionArrow(pieceElement, piece.direction);
                }
                
                if (!this.pieceMoves[pieceId]) {
                    this.pieceMoves[pieceId] = 0;
                }
                this.pieceMoves[pieceId]++;
                
                if (piece.type === 'ballista') {
                    piece.ballistaHasMovedThisTurn = true;
                }
                
                if (this.game.gridManager) {
                    const fromCellData = this.game.gridManager.getCellData(fromRow, fromCol);
                    const targetCellData = this.game.gridManager.getCellData(toRow, adjustedToCol);
                    if (fromCellData && targetCellData && 
                        fromCellData.terrainType !== 'water' && targetCellData.terrainType === 'water') {
                        this.enteredWaterThisTurn.add(pieceId);
                    }
                }
                
                this.recordMoveDistance(pieceId, 1);
                
                this.hasMovedPiece = true;
                this.game.updateGameInfo();
                
                if (this.game.fogOfWarManager) {
                    this.game.fogOfWarManager.updateFog();
                }
                
                return;
            }
            
            const targetPiece = this.game.grid[toRow][adjustedToCol];
            if (targetPiece === null || targetPiece?.isDead) {
                const targetBase = this.game.structureManager.getLocationBase(toRow, adjustedToCol);
                if (targetBase && targetBase.player !== piece.player) {
                    if (this.game.structureManager.hasOpponentUnitsInEnemyBase(piece.player)) {
                        if (this.isDirectionAlreadyCorrect(piece, colDiffForDirection, rowDiffForDirection)) {
                            return;
                        }
                        
                        if (!this.movedPieces.has(pieceId)) {
                            const turnCost = this.getActionPointCost(piece);
                            const currentPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
                            
                            if (!this.game.chargeForwardActive && currentPoints < turnCost) {
                                return;
                            }
                            
                            if (!this.game.chargeForwardActive) {
                                this.game.playerManager.consumeActionPoints(
                                    this.game.playerManager.currentPlayerId, 
                                    turnCost
                                );
                            }
                            this.movedPieces.add(pieceId);
                        }
                        
                        this.updatePieceDirection(piece, colDiffForDirection, rowDiffForDirection, piece.row, piece.col);
                        
                        const piecesLayer = document.getElementById('pieces-layer');
                        const pieceElement = piecesLayer.querySelector(`[data-row="${fromRow}"][data-col="${fromCol}"]`);
                        if (pieceElement) {
                            this.game.directionArrowManager.createDirectionArrow(pieceElement, piece.direction);
                        }
                        
                        if (!this.pieceMoves[pieceId]) {
                            this.pieceMoves[pieceId] = 0;
                        }
                        this.pieceMoves[pieceId]++;
                        
                        this.recordMoveDistance(pieceId, 0);
                        
                        this.hasMovedPiece = true;
                        this.game.updateGameInfo();
                        
                        if (this.game.fogOfWarManager) {
                            this.game.fogOfWarManager.updateFog();
                        }
                        
                        return;
                    }
                    return;
                }
                
                const moveCost = this.getActionPointCost(piece);
                const currentActionPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
                // 本回合是否已经为该单位付过移动点（付过后本回合后续移动免费）
                const chargeNeeded = !this.game.chargeForwardActive && !this.movedPieces.has(pieceId);
                
                if (chargeNeeded && currentActionPoints < moveCost) {
                    return;
                }
                
                if (this.game.gridManager && this.game.cellData) {
                    const fromCellData = this.game.gridManager.getCellData(fromRow, fromCol);
                    const toCellData = this.game.gridManager.getCellData(toRow, adjustedToCol);
                    
                    if (fromCellData && toCellData) {
                        // 通过性规则：单位只能进入"比自身（所在格）高或低 1 个高度（含相等）"的格子；
                        // 地形类型不封锁（与 isTerrainPassable 同一规则）
                        if (!this.game.gridManager.isTerrainPassable(toCellData, fromCellData)) {
                            return;
                        }
                    }
                }
                
                this.game.grid[toRow][adjustedToCol] = piece;
                this.game.grid[fromRow][fromCol] = null;
                
                const willBeAttacked = this.game.willBeAttacked(toRow, adjustedToCol, piece.player);
                
                this.game.grid[fromRow][fromCol] = piece;
                this.game.grid[toRow][adjustedToCol] = null;
                
                if (willBeAttacked && !(opts && opts.skipThreatConfirm)) {
                    // 浏览器里用角落确认卡（非阻塞、不居中），确认后再重入本方法执行真实移动；
                    // 无头/服务端沙箱（无 WpConfirm）沿用原有 confirm 路径。
                    const wp = (typeof window !== 'undefined') ? window.WpConfirm : null;
                    if (wp && typeof wp.ask === 'function' && !this.game.isServerMode) {
                        wp.ask('警告：移动到这个位置可能会受到敌方攻击！确定要移动吗？', { okText: '确定移动', cancelText: '取消' })
                            .then((confirmed) => {
                                if (confirmed) this.movePiece(fromRow, fromCol, toRow, toCol, { skipThreatConfirm: true });
                            });
                        return;
                    }
                    const confirmed = confirm("警告：移动到这个位置可能会受到敌方攻击！确定要移动吗？");
                    if (!confirmed) return;
                }
                
                // ★ 确认移动之后才扣行动点：否则地形不通/玩家取消时白扣一点
                if (chargeNeeded) {
                    this.game.playerManager.consumeActionPoints(
                        this.game.playerManager.currentPlayerId,
                        moveCost
                    );
                    this.movedPieces.add(pieceId);
                }
                
                this.game.grid[toRow][adjustedToCol] = piece;
                this.game.grid[fromRow][fromCol] = null;
                
                piece.row = toRow;
                piece.col = adjustedToCol;

                // 单格单位：occupiedCells 必须跟着走。
                // 此前只有多格单位会更新 oc，单格单位移动后 oc 还停在原位，
                // 联机快照/整状态同步把这个旧 oc 发给对方 → 对方 reloadAllPieces 按旧格判主格 → 移动过的单位不渲染
                if (!piece.occupiedCells || piece.occupiedCells.length <= 1) {
                    piece.occupiedCells = [{ row: toRow, col: adjustedToCol }];
                }
                
                // 录像录制
                if (this.game._recordAction) {
                    this.game._recordAction('MOVE', piece.id || piece.uid, toRow, adjustedToCol);
                }
                
                if (piece.occupiedCells && piece.occupiedCells.length >1) {
                    for (const cell of piece.occupiedCells) {
                        if (cell.row >= 0 && cell.row < this.game.gridSizeY && 
                            cell.col >= 0 && cell.col < this.game.gridSizeX) {
                            this.game.grid[cell.row][cell.col] = null;
                        }
                    }
                    
                    const newOccupiedCells = [];
                    for (let r = toRow - 1; r <= toRow + 1; r++) {
                        for (let c = adjustedToCol - 1; c <= adjustedToCol + 1; c++) {
                            if (r >= 0 && r < this.game.gridSizeY && c >= 0 && c < this.game.gridSizeX) {
                                newOccupiedCells.push({ row: r, col: c });
                                this.game.grid[r][c] = piece;
                            }
                        }
                    }
                    piece.occupiedCells = newOccupiedCells;
                }
                
                if (this.game.fogOfWarManager) {
                    this.game.fogOfWarManager.updateFog();
                }
                
                if (this.game.gridManager) {
                    const newCellData = this.game.gridManager.getCellData(toRow, adjustedToCol);
                    piece.updateHeight(newCellData);
                }
                
                this.updatePieceDirection(piece, adjustedToCol - fromCol, toRow - fromRow, fromRow, fromCol);
                
                const wasInCamp = this.game.structureManager.isPositionInTrainingCamp(fromRow, fromCol);
                const nowInCamp = this.game.structureManager.isPositionInTrainingCamp(toRow, adjustedToCol);
                if (wasInCamp && !nowInCamp && piece.proficiency > 0) {
                    piece.proficiency = 0;
                }
                
                const currentPieceId = pieceId;
                const currentPiece = piece;
                this.slidePiece(fromRow, fromCol, toRow, adjustedToCol, piece, false, (pieceElement) => {
                    if (this.game.selectedPiece && this.game.selectedPiece.id === currentPieceId) {
                        this.game.selectedPiece = { row: toRow, col: adjustedToCol, id: currentPieceId };
                        
                        if (pieceElement) {
                            this.game.directionArrowManager.createDirectionArrow(pieceElement, currentPiece.direction);
                        }
                    }
                    
                    if (currentPiece.type === 'strongman') {
                        if (this.game.strongmanManager) {
                            this.game.strongmanManager.clearAttackIndicators();
                            
                            if (this.game.selectedPiece && this.game.selectedPiece.id === currentPieceId) {
                                this.game.strongmanManager.showAttackIndicators(currentPiece);
                            } else if (this.game.selectedPieces && this.game.selectedPieces.some(p => p.id === currentPieceId)) {
                                const selectedStrongmen = this.game.selectedPieces.filter(p => p.type === 'strongman');
                                if (selectedStrongmen.length > 0) {
                                    this.game.strongmanManager.showAttackIndicators(selectedStrongmen);
                                }
                            }
                        }
                    }
                    
                    if (currentPiece.type === 'cavalry') {
                        if (this.game.cavalryManager) {
                            this.game.cavalryManager.clearAttackIndicators();
                            
                            if (this.game.selectedPiece && this.game.selectedPiece.id === currentPieceId) {
                                this.game.cavalryManager.showAttackIndicators(currentPiece);
                            } else if (this.game.selectedPieces && this.game.selectedPieces.some(p => p.id === currentPieceId)) {
                                const selectedCavalry = this.game.selectedPieces.filter(p => p.type === 'cavalry');
                                if (selectedCavalry.length > 0) {
                                    this.game.cavalryManager.showAttackIndicators(selectedCavalry);
                                }
                            }
                        }
                    }
                });
                
                if (!this.pieceMoves[pieceId]) {
                    this.pieceMoves[pieceId] = 0;
                }
                // 所有地形进入消耗统一 1 步（RTS 模式的山地/水域移速比例不适用于回合制）
                this.pieceMoves[pieceId]++;
                
                if (piece.type === 'ballista') {
                    piece.ballistaHasMovedThisTurn = true;
                }
                
                this.recordMoveDistance(pieceId, 1);
                
                this.hasMovedPiece = true;
                
                if (this.game.fogOfWarManager) {
                    this.game.fogOfWarManager.updateFog();
                }
                
                this.game.checkForAttacks();
                
                if (this.game.spearmanManager) {
                    this.game.spearmanManager.checkAndExecuteOutOfTurnAttacks(piece);
                }
                
                if (this.game.swordWarriorManager) {
                    this.game.swordWarriorManager.checkAndExecuteOutOfTurnAttacks(piece);
                }
                
                // 通用贴邻反击：移动后检查周围是否有敌方单位，有则触发基础攻击
                this._executeAdjacentCounterattacks(piece);
                
                if (this.game.knightManager && piece.type === 'knight') {
                    this.game.knightManager.autoAttack(piece);
                }
                
                if (this.game.knightApprenticeManager && piece.type === 'knight_apprentice') {
                    this.game.knightApprenticeManager.autoAttack(piece);
                }
                
                if ((piece.type === 'knight' || piece.type === 'knight_apprentice') && this.game.knightApprenticeManager) {
                    const baseMaxMoves = piece.moveSpeed + (piece.extraMoves || 0);
                    const currentMoves = this.pieceMoves[piece.id] || 0;
                    if (currentMoves > baseMaxMoves) {
                        this.game.knightApprenticeManager.useWedgeBonus(piece);
                    }
                }
                
                this.game.checkGameEnd();
                this.game.updateGameInfo();
                
                if (this.game.displayManager) {
                    this.game.displayManager.updatePersistentDisplay();
                }
                
                if (this.game.fogOfWarManager) {
                    this.game.fogOfWarManager.updateFog();
                }

                // 阵型随移动即时组成/解散：刷新只读注册表（所有模式共用）
                if (this.game.formationManager && typeof this.game.formationManager.refreshRegistry === 'function') {
                    this.game.formationManager.refreshRegistry();
                }
            }
        }
    }
    
    /**
     * 批量移动选中的单位
     * @param {number} rowDiff - 行偏移量
     * @param {number} colDiff - 列偏移量
     */
    batchMovePieces(rowDiff, colDiff) {
        if (!this.game.selectedPieces || this.game.selectedPieces.length === 0) {
            return;
        }

        const candidatePieces = [];
        const cannotMoveUnits = [];

        for (const piece of this.game.selectedPieces) {
            if (this.game.statusManager.hasStatus(piece, 'stunned')) {
                cannotMoveUnits.push(piece);
                continue;
            }

            if (piece.type === 'shield_bearer' && piece.shieldMode === 'erected') {
                cannotMoveUnits.push(piece);
                continue;
            }

            const pieceId = piece.id;
            const maxMoves = piece.moveSpeed + (piece.extraMoves || 0);
            const currentMoves = this.pieceMoves[pieceId] || 0;

            if (currentMoves >= maxMoves) {
                cannotMoveUnits.push(piece);
                continue;
            }

            candidatePieces.push(piece);
        }

        if (candidatePieces.length === 0) {
            return;
        }

        // 多选移动“整组全有或全无”：只要组内有单位因为眩晕/已立盾/移动次数耗尽
        // 等原因不能移动，就静默拒绝本次操作——不扣 AP、不改朝向/计步、不播动画、
        // 也不向服务端发送注定被拒的意图（此前会先动画再被权威快照撤回）。
        if (cannotMoveUnits.length > 0) {
            return;
        }

        const sortedPieces = this.sortPiecesForMovement(candidatePieces, rowDiff, colDiff);

        const canMoveMap = new Map();
        for (const piece of sortedPieces) {
            canMoveMap.set(piece.id, true);
        }

        for (const piece of sortedPieces) {
            const oldRow = piece.row;
            const oldCol = piece.col;
            const newRow = oldRow + rowDiff;
            const newCol = oldCol + colDiff;

            if (newRow < 0 || newRow >= this.game.gridSizeY || newCol < 0 || newCol >= this.game.gridSizeX) {
                canMoveMap.set(piece.id, false);
                cannotMoveUnits.push(piece);
                continue;
            }

            if (this.game.gridManager) {
                const fromCellData = this.game.gridManager.getCellData(oldRow, oldCol);
                const targetCellData = this.game.gridManager.getCellData(newRow, newCol);
                
                if (fromCellData && targetCellData) {
                    if (fromCellData.terrainType === 'water' && targetCellData.terrainType !== 'water') {
                        if (this.enteredWaterThisTurn.has(piece.id) && !this.startedTurnInWater.has(piece.id)) {
                            canMoveMap.set(piece.id, false);
                            cannotMoveUnits.push(piece);
                            continue;
                        }
                    }
                    
                    if (piece.type === 'cavalry' && targetCellData.terrainType === 'mountain') {
                        canMoveMap.set(piece.id, false);
                        cannotMoveUnits.push(piece);
                        continue;
                    }
                    
                    // 通过性规则：单位只能进入"比自身（所在格）高或低 1 个高度（含相等）"的格子
                    if (!this.game.gridManager.isTerrainPassable(targetCellData, fromCellData)) {
                        canMoveMap.set(piece.id, false);
                        cannotMoveUnits.push(piece);
                        continue;
                    }
                }
            }

            if (piece.occupiedCells && piece.occupiedCells.length > 1) {
                let canMove = true;
                for (let r = newRow - 1; r <= newRow + 1; r++) {
                    for (let c = newCol - 1; c <= newCol + 1; c++) {
                        if (r < 0 || r >= this.game.gridSizeY || c < 0 || c >= this.game.gridSizeX) {
                            continue;
                        }

                        const cellContent = this.game.grid[r][c];
                        if (cellContent && cellContent !== piece && !cellContent.isDead) {
                            const isImmobile = cellContent.type === 'shield_bearer' && cellContent.shieldMode === 'erected';
                            const isOtherSelectedPiece = this.game.selectedPieces.includes(cellContent);
                            // 只有明确进入候选且尚未被判不可移动的选中单位才会让开；
                            // canMoveMap 里没有的选中单位（已耗尽移动等）绝不会移动，
                            // undefined 不能再被当作“会移动”（BUG fz2g 的根因）。
                            const willOtherMove = isOtherSelectedPiece && canMoveMap.get(cellContent.id) === true;
                            
                            if (isImmobile || !isOtherSelectedPiece || !willOtherMove) {
                                canMove = false;
                                break;
                            }
                        }
                    }
                    if (!canMove) break;
                }

                if (!canMove) {
                    canMoveMap.set(piece.id, false);
                    cannotMoveUnits.push(piece);
                    continue;
                }
            } else {
                const targetPiece = this.game.grid[newRow][newCol];
                if (targetPiece !== null && !targetPiece?.isDead) {
                    const isImmobile = targetPiece.type === 'shield_bearer' && targetPiece.shieldMode === 'erected';
                    const isOtherSelectedPiece = this.game.selectedPieces.includes(targetPiece);
                    const willOtherMove = isOtherSelectedPiece && canMoveMap.get(targetPiece.id) === true;
                    
                    if (isImmobile || !isOtherSelectedPiece || !willOtherMove) {
                        canMoveMap.set(piece.id, false);
                        cannotMoveUnits.push(piece);
                        continue;
                    }
                }
                
                if (this.isBlockedByEnemyShield(newRow, newCol, piece, oldRow, oldCol)) {
                    canMoveMap.set(piece.id, false);
                    cannotMoveUnits.push(piece);
                    continue;
                }
            }
        }

        const moveData = [];
        const movedPieces = new Set();

        // 任一候选校验失败：整组静默拒绝（在任何扣点/改 grid/动画之前返回）
        if (sortedPieces.some(piece => canMoveMap.get(piece.id) !== true)) {
            return;
        }

        for (const piece of sortedPieces) {
            if (canMoveMap.get(piece.id) === false) {
                continue;
            }

            const oldRow = piece.row;
            const oldCol = piece.col;
            const newRow = oldRow + rowDiff;
            const newCol = oldCol + colDiff;

            movedPieces.add(piece.id);
            moveData.push({
                piece,
                oldRow,
                oldCol,
                newRow,
                newCol,
                isFirstMove: !this.movedPieces.has(piece.id)
            });
        }

        if (moveData.length === 0) {
            return;
        }

        let totalCost = 0;
        const processedFormations = new Set();
        
        for (const { piece, isFirstMove } of moveData) {
            if (!isFirstMove) {
                continue;
            }
            
            const gridPiece = this.game.grid[piece.row]?.[piece.col];
            const actualPiece = gridPiece || piece;
            
            const formationStatus = actualPiece.turnStartFormationStatus;
            const formations = actualPiece.turnStartFormations;
            
            if (formationStatus === true && formations && formations.size > 0) {
                const formationKey = Array.from(formations).map(f => f.id).sort().join(',');
                if (!processedFormations.has(formationKey)) {
                    const unitCount = this.game.formationManager.getUnityFormationUnitCountFromFormations(formations);
                    totalCost += unitCount > 0 ? 1 / unitCount : 1;
                    processedFormations.add(formationKey);
                }
                continue;
            }
            
            if (piece.type === 'elephant_warrior') {
                totalCost += 4;
            } else if (piece.type === 'ballista' || piece.type === 'cavalry' || piece.type === 'knight') {
                totalCost += 2;
            } else {
                totalCost += 1;
            }
        }

        const currentPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);

        if (!this.game.chargeForwardActive && currentPoints < totalCost) {
            alert(`行动点不足！需要 ${totalCost.toFixed(2)} 点，当前只有 ${currentPoints} 点`);
            return;
        }

        if (!this.game.chargeForwardActive) {
            this.game.playerManager.consumeActionPoints(
                this.game.playerManager.currentPlayerId,
                totalCost
            );
        }
        
        for (const { piece, isFirstMove } of moveData) {
            if (isFirstMove) {
                this.movedPieces.add(piece.id);
            }
        }

        // 联机权威：多选移动作为“一条批量意图”发给服务器，避免逐个移动时
        // 服务器按旧起点找单位/目标格互相占用而误报“当前位置没有你的单位”。
        let groupMoveIntentSent = false;
        if (this.game.isOnlineMode && this.game.authorityMode &&
            this.game.onlineBattle && this.game.onlineBattle.connected &&
            this.game.onlineSync && !this.game.onlineSync._receiving &&
            moveData.length > 1) {
            this.game.onlineBattle.sendIntent({
                type: 'moveGroup',
                moves: moveData.map(m => ({
                    from: { row: m.oldRow, col: m.oldCol },
                    to: { row: m.newRow, col: m.newCol }
                }))
            });
            this.game.onlineSync._suppressMoveIntents = true;
            groupMoveIntentSent = true;
        }

        // 清除所有旧位置（倒序：先清除后面的，防止前面清除覆盖）
        for (let i = moveData.length - 1; i >= 0; i--) {
            const { piece, oldRow, oldCol } = moveData[i];
            if (piece.occupiedCells && piece.occupiedCells.length > 1) {
                for (const cell of piece.occupiedCells) {
                    if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                        cell.col >= 0 && cell.col < this.game.gridSizeX) {
                        this.game.grid[cell.row][cell.col] = null;
                    }
                }
            } else {
                this.game.grid[oldRow][oldCol] = null;
            }
        }

        // 设置所有新位置（倒序：后面的先设置，防止前面的覆盖后面的新位置）
        for (let i = moveData.length - 1; i >= 0; i--) {
            const { piece, newRow, newCol } = moveData[i];
            if (piece.occupiedCells && piece.occupiedCells.length > 1) {
                piece.row = newRow;
                piece.col = newCol;

                const newOccupiedCells = [];
                for (let r = newRow - 1; r <= newRow + 1; r++) {
                    for (let c = newCol - 1; c <= newCol + 1; c++) {
                        if (r >= 0 && r < this.game.gridSizeY && c >= 0 && c < this.game.gridSizeX) {
                            newOccupiedCells.push({ row: r, col: c });
                            this.game.grid[r][c] = piece;
                        }
                    }
                }
                piece.occupiedCells = newOccupiedCells;
            } else {
                // 防止覆盖其他已移动单位的格子
                const cellOwner = this.game.grid[newRow][newCol];
                if (cellOwner && cellOwner !== piece && moveData.some(m => m.piece === cellOwner)) {
                    // 目标格已被同一批量中的另一个单位占据，不做覆盖
                    // row/col 仍用旧值，此单位在这次移动中未执行
                    continue;
                }
                piece.row = newRow;
                piece.col = newCol;
                this.game.grid[newRow][newCol] = piece;
            }
        }
        
        for (const { piece, oldRow, oldCol, newRow, newCol } of moveData) {
            this.updatePieceDirection(piece, newCol - oldCol, newRow - oldRow, oldRow, oldCol);
            
            const currentPiece = piece;
            this.slidePiece(oldRow, oldCol, newRow, newCol, piece, true, (pieceElement) => {
                if (pieceElement) {
                    this.game.directionArrowManager.createDirectionArrow(pieceElement, currentPiece.direction);
                }
            });
            
            if (!this.pieceMoves[piece.id]) {
                this.pieceMoves[piece.id] = 0;
            }
            // 所有地形进入消耗统一 1 步
            this.pieceMoves[piece.id]++;
            
            if (piece.type === 'ballista') {
                piece.ballistaHasMovedThisTurn = true;
            }
            
            if (this.game.gridManager) {
                const fromCellData = this.game.gridManager.getCellData(oldRow, oldCol);
                const targetCellData = this.game.gridManager.getCellData(newRow, newCol);
                if (fromCellData && targetCellData && 
                    fromCellData.terrainType !== 'water' && targetCellData.terrainType === 'water') {
                    this.enteredWaterThisTurn.add(piece.id);
                }
                piece.updateHeight(targetCellData);
            }
            
            this.recordMoveDistance(piece.id, 1);
        }

        if (groupMoveIntentSent && this.game.onlineSync) {
            this.game.onlineSync._suppressMoveIntents = false;
        }
        
        for (const piece of cannotMoveUnits) {
            if (this.isDirectionAlreadyCorrect(piece, colDiff, rowDiff)) {
                continue;
            }
            
            this.updatePieceDirection(piece, colDiff, rowDiff, piece.row, piece.col);
            
            const piecesLayer = document.getElementById('pieces-layer');
            let pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
            
            if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
                const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
                const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
                pieceElement = piecesLayer.querySelector(`[data-row="${minRow}"][data-col="${minCol}"]`);
            }
            
            if (pieceElement) {
                this.game.directionArrowManager.createDirectionArrow(pieceElement, piece.direction);
            }
            
            if (!this.pieceMoves[piece.id]) {
                this.pieceMoves[piece.id] = 0;
            }
            this.pieceMoves[piece.id]++;
            
            this.recordMoveDistance(piece.id, 0);
        }
        
        this.hasMovedPiece = true;
        
        this.game.checkForAttacks();

        for (const { piece } of moveData) {
            if (this.game.spearmanManager) {
                this.game.spearmanManager.checkAndExecuteOutOfTurnAttacks(piece);
            }
            
            if (this.game.swordWarriorManager) {
                this.game.swordWarriorManager.checkAndExecuteOutOfTurnAttacks(piece);
            }
            
            // 通用贴邻反击
            this._executeAdjacentCounterattacks(piece);
            
            if (this.game.knightManager && piece.type === 'knight') {
                this.game.knightManager.autoAttack(piece);
            }
            
            if (this.game.knightApprenticeManager && piece.type === 'knight_apprentice') {
                this.game.knightApprenticeManager.autoAttack(piece);
            }
            
            if ((piece.type === 'knight' || piece.type === 'knight_apprentice') && this.game.knightApprenticeManager) {
                const baseMaxMoves = piece.moveSpeed + (piece.extraMoves || 0);
                const currentMoves = this.pieceMoves[piece.id] || 0;
                if (currentMoves > baseMaxMoves) {
                    this.game.knightApprenticeManager.useWedgeBonus(piece);
                }
            }
        }
        
        this.game.checkGameEnd();
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        if (this.game.selectedPiece && (!this.game.selectedPieces || this.game.selectedPieces.length === 0)) {
            const movedPiece = moveData.find(m => m.piece.id === this.game.selectedPiece.id);
            if (movedPiece) {
                this.game.selectedPiece.row = movedPiece.piece.row;
                this.game.selectedPiece.col = movedPiece.piece.col;
            }
        }
        
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            this.game.selectedPieces = this.game.selectedPieces.filter(piece => {
                const movedPiece = moveData.find(m => m.piece.id === piece.id);
                if (movedPiece) {
                    return true;
                }
                // 对于未移动的单位，检查其当前在 grid 中的位置一致
                const gridPiece = this.game.grid[piece.row]?.[piece.col];
                return gridPiece === piece;
            });
            
            for (const piece of this.game.selectedPieces) {
                const movedPiece = moveData.find(m => m.piece.id === piece.id);
                if (movedPiece) {
                    piece.row = movedPiece.newRow;
                    piece.col = movedPiece.newCol;
                }
            }
        }
        
        // 同步更新 selectedPiece（单选引用）
        if (this.game.selectedPiece) {
            const movedOne = moveData.find(m => m.piece.id === this.game.selectedPiece.id);
            if (movedOne) {
                this.game.selectedPiece.row = movedOne.piece.row;
                this.game.selectedPiece.col = movedOne.piece.col;
            }
        }
        
        this.updateAttackIndicators();
    }
    
    /**
     * 根据移动方向对单位进行排序
     * @param {Array} pieces - 待排序的单位数组
     * @param {number} rowDiff - 行偏移量
     * @param {number} colDiff - 列偏移量
     * @returns {Array} 排序后的单位数组
     */
    sortPiecesForMovement(pieces, rowDiff, colDiff) {
        const sortedPieces = [...pieces];

        sortedPieces.sort((a, b) => {
            let comparison = 0;
            
            if (colDiff !== 0) {
                if (colDiff > 0) {
                    comparison = b.col - a.col;
                } else {
                    comparison = a.col - b.col;
                }
            }
            
            if (rowDiff !== 0) {
                if (rowDiff > 0) {
                    if (comparison === 0) {
                        comparison = b.row - a.row;
                    } else {
                        comparison = comparison || (b.row - a.row);
                    }
                } else {
                    if (comparison === 0) {
                        comparison = a.row - b.row;
                    } else {
                        comparison = comparison || (a.row - b.row);
                    }
                }
            }
            
            return comparison;
        });

        return sortedPieces;
    }
    
    clearAllAttackIndicators() {
        const managers = [
            'axeWarriorManager',
            'armorDestroyerManager',
            'swordWarriorManager',
            'spearmanManager',
            'strongmanManager',
            'archerManager',
            'crossbowmanManager',
            'cavalryManager',
            'knightManager',
            'knightApprenticeManager',
            'elephantWarriorManager'
        ];
        
        managers.forEach(managerName => {
            if (this.game[managerName]) {
                this.game[managerName].clearAttackIndicators();
            }
        });
        
        // 民夫攻击框
        if (this.game.throwerManager && typeof this.game.throwerManager.clearThrowerAttackRange === 'function') {
            this.game.throwerManager.clearThrowerAttackRange();
        }
    }
    
    /**
     * 更新攻击指示器
     * 移动后刷新选中单位的攻击范围显示
     */
    updateAttackIndicators() {
        if (!this.game.selectedPiece && (!this.game.selectedPieces || this.game.selectedPieces.length === 0)) {
            return;
        }
        
        this.clearAllAttackIndicators();
        
        let pieces = [];
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            pieces = this.game.selectedPieces;
        } else if (this.game.selectedPiece) {
            const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
            if (piece) {
                pieces = [piece];
            }
        }
        
        if (!pieces || pieces.length === 0) {
            return;
        }
        
        const axeWarriors = pieces.filter(p => p && p.type === 'axe_warrior');
        if (axeWarriors.length > 0 && this.game.axeWarriorManager) {
            this.game.axeWarriorManager.showAttackIndicators(axeWarriors);
        }
        
        const armorDestroyers = pieces.filter(p => p && p.type === 'armor_destroyer');
        if (armorDestroyers.length > 0 && this.game.armorDestroyerManager) {
            this.game.armorDestroyerManager.showAttackIndicators(armorDestroyers);
        }
        
        const swordWarriors = pieces.filter(p => p && p.type === 'sword_warrior');
        if (swordWarriors.length > 0 && this.game.swordWarriorManager) {
            this.game.swordWarriorManager.showAttackIndicators(swordWarriors);
        }
        
        const spearmen = pieces.filter(p => p && p.type === 'spearman');
        if (spearmen.length > 0 && this.game.spearmanManager) {
            this.game.spearmanManager.showAttackIndicators(spearmen);
        }
        
        const strongmen = pieces.filter(p => p && p.type === 'strongman');
        if (strongmen.length > 0 && this.game.strongmanManager) {
            this.game.strongmanManager.showAttackIndicators(strongmen);
        }
        
        const archers = pieces.filter(p => p && p.type === 'archer');
        if (archers.length > 0 && this.game.archerManager) {
            archers.forEach(archer => {
                if (this.game.archerManager.showAttackIndicatorsWithoutClear) {
                    this.game.archerManager.showAttackIndicatorsWithoutClear(archer);
                } else {
                    this.game.archerManager.showAttackIndicators(archer);
                }
            });
        }
        
        const crossbowmen = pieces.filter(p => p && p.type === 'crossbowman');
        if (crossbowmen.length > 0 && this.game.crossbowmanManager) {
            crossbowmen.forEach(crossbowman => {
                this.game.crossbowmanManager.showAttackIndicators(crossbowman);
            });
        }
        
        const mages = pieces.filter(p => p && p.type === 'mage');
        if (mages.length > 0 && this.game.mageManager) {
            mages.forEach(mage => {
                this.game.mageManager.showAttackIndicators(mage);
            });
        }
        
        const healers = pieces.filter(p => p && p.type === 'healer');
        if (healers.length > 0 && this.game.healerManager) {
            healers.forEach(healer => {
                this.game.healerManager.showAttackIndicators(healer);
            });
        }
        
        const cavalries = pieces.filter(p => p && p.type === 'cavalry');
        if (cavalries.length > 0 && this.game.cavalryManager) {
            cavalries.forEach(cavalry => {
                this.game.cavalryManager.showAttackIndicators(cavalry);
            });
        }
        
        const knights = pieces.filter(p => p && p.type === 'knight');
        if (knights.length > 0 && this.game.knightManager) {
            knights.forEach(knight => {
                if (this.game.knightManager.showAttackIndicatorsWithoutClear) {
                    this.game.knightManager.showAttackIndicatorsWithoutClear(knight);
                } else {
                    this.game.knightManager.showAttackIndicators(knight);
                }
            });
        }
        
        const knightApprentices = pieces.filter(p => p && p.type === 'knight_apprentice');
        if (knightApprentices.length > 0 && this.game.knightApprenticeManager) {
            knightApprentices.forEach(apprentice => {
                if (this.game.knightApprenticeManager.showAttackIndicatorsWithoutClear) {
                    this.game.knightApprenticeManager.showAttackIndicatorsWithoutClear(apprentice);
                } else {
                    this.game.knightApprenticeManager.showAttackIndicators(apprentice);
                }
            });
        }
        
        const elephantWarriors = pieces.filter(p => p && p.type === 'elephant_warrior');
        if (elephantWarriors.length > 0 && this.game.elephantWarriorManager) {
            elephantWarriors.forEach(elephant => {
                if (this.game.elephantWarriorManager.showAttackIndicatorsWithoutClear) {
                    this.game.elephantWarriorManager.showAttackIndicatorsWithoutClear(elephant);
                } else {
                    this.game.elephantWarriorManager.showAttackIndicators(elephant);
                }
            });
        }
        
        const ballistas = pieces.filter(p => p && p.type === 'ballista');
        if (ballistas.length > 0 && this.game.ballistaManager) {
            ballistas.forEach(ballista => {
                this.game.ballistaManager.showAttackIndicators(ballista);
            });
        }
        
        // 民夫阵型攻击范围（throwerManager 独立管理）
        if (pieces.some(p => p && p.type === 'thrower_civilian') && this.game.throwerManager) {
            this.game.throwerManager.checkThrowerFormations();
        }
        
        // 滚筒地图同步到所有投影
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.syncAttackIndicators();
        }
    }
    
    /**
     * 更新单位朝向
     * @param {Object} piece - 单位对象
     * @param {number} colDiff - 列方向偏移
     * @param {number} rowDiff - 行方向偏移
     * @param {number} oldRow - 原始行
     * @param {number} oldCol - 原始列
     */
    updatePieceDirection(piece, colDiff, rowDiff, oldRow, oldCol) {
        if (piece.type === 'ballista') {
            return;
        }

        // 象兵：转向不移动，只把“头部格”绕着锚点转到新方向
        if (piece.type === 'elephant_warrior' && this.game.elephantWarriorManager) {
            let dir = null;
            if (colDiff > 0 && rowDiff === 0) dir = 'right';
            else if (colDiff < 0 && rowDiff === 0) dir = 'left';
            else if (rowDiff > 0 && colDiff === 0) dir = 'down';
            else if (rowDiff < 0 && colDiff === 0) dir = 'up';
            else if (colDiff > 0 && rowDiff > 0) dir = 'down-right';
            else if (colDiff < 0 && rowDiff > 0) dir = 'down-left';
            else if (colDiff > 0 && rowDiff < 0) dir = 'up-right';
            else if (colDiff < 0 && rowDiff < 0) dir = 'up-left';
            if (dir) {
                this.game.elephantWarriorManager.rotateToDirection(piece, dir);
                this.updateAttackIndicators();
            }
            return;
        }

        const oldDirection = piece.direction;
        
        if (colDiff > 0 && rowDiff === 0) {
            piece.direction = 'right';
        } else if (colDiff < 0 && rowDiff === 0) {
            piece.direction = 'left';
        } else if (rowDiff > 0 && colDiff === 0) {
            piece.direction = 'down';
        } else if (rowDiff < 0 && colDiff === 0) {
            piece.direction = 'up';
        } else if (colDiff > 0 && rowDiff > 0) {
            piece.direction = 'down-right';
        } else if (colDiff < 0 && rowDiff > 0) {
            piece.direction = 'down-left';
        } else if (colDiff > 0 && rowDiff < 0) {
            piece.direction = 'up-right';
        } else if (colDiff < 0 && rowDiff < 0) {
            piece.direction = 'up-left';
        }
        
        if (oldDirection !== piece.direction && piece.type === 'archer') {
            const piecesLayer = document.getElementById('pieces-layer');
            const searchRow = oldRow !== undefined ? oldRow : piece.row;
            const searchCol = oldCol !== undefined ? oldCol : piece.col;
            const pieceElement = piecesLayer.querySelector(`[data-row="${searchRow}"][data-col="${searchCol}"]`);
            if (pieceElement) {
                const bowFlash = pieceElement.querySelector('.bow-flash');
                if (bowFlash) {
                    const rotationMap = {
                        'right': '0deg',
                        'down': '90deg',
                        'left': '180deg',
                        'up': '270deg',
                        'up-right': '0deg',
                        'down-right': '90deg',
                        'down-left': '180deg',
                        'up-left': '270deg'
                    };
                    const rotation = rotationMap[piece.direction] || '0deg';
                    bowFlash.style.transform = `rotate(${rotation})`;
                    bowFlash.style.transformOrigin = 'center center';
                }
            }
            
            if (this.game.archerManager) {
                this.game.archerManager.showAttackIndicators(piece);
            }
        }
        
        if (oldDirection !== piece.direction && piece.type === 'knight') {
            this.game.knightManager.updatePieceVisuals(piece, oldRow, oldCol);
        }

        if (oldDirection !== piece.direction && piece.type === 'elephant_warrior' &&
            this.game.elephantWarriorManager && typeof this.game.elephantWarriorManager.updateDirectionVisual === 'function') {
            this.game.elephantWarriorManager.updateDirectionVisual(piece);
        }
        
        if (oldDirection !== piece.direction && piece.type === 'knight_apprentice') {
            this.game.knightApprenticeManager.updatePieceVisuals(piece, oldRow, oldCol);
        }

        // ★ 修复：朝向改变后刷新选中单位的攻击范围
        if (oldDirection !== piece.direction) {
            this.updateAttackIndicators();
        }
        
        if (piece.type === 'crossbowman') {
            const piecesLayer = document.getElementById('pieces-layer');
            const searchRow = oldRow !== undefined ? oldRow : piece.row;
            const searchCol = oldCol !== undefined ? oldCol : piece.col;
            const pieceElement = piecesLayer.querySelector(`[data-row="${searchRow}"][data-col="${searchCol}"]`);
            if (pieceElement) {
                const crossbowFlash = pieceElement.querySelector('.crossbow-flash');
                if (crossbowFlash) {
                    const rotationMap = {
                        'right': '0deg',
                        'down': '90deg',
                        'left': '180deg',
                        'up': '270deg',
                        'up-right': '315deg',
                        'down-right': '45deg',
                        'down-left': '135deg',
                        'up-left': '225deg'
                    };
                    const rotation = rotationMap[piece.direction] || '0deg';
                    crossbowFlash.style.transform = `rotate(${rotation})`;
                    crossbowFlash.style.transformOrigin = 'center center';
                }
            }
            
            if (this.game.crossbowmanManager) {
                this.game.crossbowmanManager.showAttackIndicators(piece);
            }
        }
        
        if (piece.type === 'knight') {
            if (this.game.knightManager) {
                this.game.knightManager.updatePieceVisuals(piece, oldRow, oldCol);
                this.game.knightManager.showAttackIndicators(piece);
            }
        }
        
        // ★ 修复：每次移动后刷新选中单位的攻击范围
        this.updateAttackIndicators();

        if (piece.type === 'knight' && this.game.knightManager) {
            const currentMoves = this.getPieceMoves(piece.id) || 0;
            if (currentMoves === 0) {
                this.game.knightManager.setMoveDirection(piece.id, piece.direction);
            }
        }
        
        if (piece.type === 'knight_apprentice') {
            const piecesLayer = document.getElementById('pieces-layer');
            const searchRow = oldRow !== undefined ? oldRow : piece.row;
            const searchCol = oldCol !== undefined ? oldCol : piece.col;
            const pieceElement = piecesLayer.querySelector(`[data-row="${searchRow}"][data-col="${searchCol}"]`);
            if (pieceElement) {
                const lanceOverlay = pieceElement.querySelector('.lance-overlay');
                if (lanceOverlay) {
                    const rotationMap = {
                        'right': '0deg',
                        'down': '90deg',
                        'left': '180deg',
                        'up': '270deg',
                        'up-right': '45deg',
                        'down-right': '135deg',
                        'down-left': '225deg',
                        'up-left': '315deg'
                    };
                    const baseRotation = 45;
                    const directionRotation = parseInt(rotationMap[piece.direction]) || 0;
                    lanceOverlay.style.transform = `rotate(${baseRotation + directionRotation}deg)`;
                    lanceOverlay.style.transformOrigin = 'center center';
                }
            }
            
            if (this.game.knightApprenticeManager) {
                this.game.knightApprenticeManager.showAttackIndicators(piece);
            }
        }
    }
    
    /**
     * 从移动偏移获取方向
     * @param {number} colDiff - 列方向偏移
     * @param {number} rowDiff - 行方向偏移
     * @returns {string|null} 方向字符串
     */
    getDirectionFromMovement(colDiff, rowDiff) {
        if (colDiff > 0 && rowDiff === 0) {
            return 'right';
        } else if (colDiff < 0 && rowDiff === 0) {
            return 'left';
        } else if (rowDiff > 0 && colDiff === 0) {
            return 'down';
        } else if (rowDiff < 0 && colDiff === 0) {
            return 'up';
        } else if (colDiff > 0 && rowDiff > 0) {
            return 'down-right';
        } else if (colDiff < 0 && rowDiff > 0) {
            return 'down-left';
        } else if (colDiff > 0 && rowDiff < 0) {
            return 'up-right';
        } else if (colDiff < 0 && rowDiff < 0) {
            return 'up-left';
        }
        return null;
    }
    
    /**
     * 获取目标方向
     * @param {number} colDiff - 列方向偏移
     * @param {number} rowDiff - 行方向偏移
     * @returns {string|null} 方向字符串
     */
    getTargetDirection(colDiff, rowDiff) {
        if (colDiff > 0 && rowDiff === 0) {
            return 'right';
        } else if (colDiff < 0 && rowDiff === 0) {
            return 'left';
        } else if (rowDiff > 0 && colDiff === 0) {
            return 'down';
        } else if (rowDiff < 0 && colDiff === 0) {
            return 'up';
        } else if (colDiff > 0 && rowDiff > 0) {
            return 'down-right';
        } else if (colDiff < 0 && rowDiff > 0) {
            return 'down-left';
        } else if (colDiff > 0 && rowDiff < 0) {
            return 'up-right';
        } else if (colDiff < 0 && rowDiff < 0) {
            return 'up-left';
        }
        return null;
    }
    
    /**
     * 检查方向是否已经正确
     * @param {Object} piece - 单位对象
     * @param {number} colDiff - 列方向偏移
     * @param {number} rowDiff - 行方向偏移
     * @returns {boolean} 方向是否正确
     */
    isDirectionAlreadyCorrect(piece, colDiff, rowDiff) {
        const targetDirection = this.getTargetDirection(colDiff, rowDiff);
        return targetDirection && piece.direction === targetDirection;
    }
    
    /**
     * 获取方向对应的旋转角度
     * @param {string} direction - 方向字符串
     * @returns {number} 旋转角度
     */
    getDirectionRotation(direction) {
        const rotationMap = {
            'up': 270,
            'up-right': 315,
            'right': 0,
            'down-right': 45,
            'down': 90,
            'down-left': 135,
            'left': 180,
            'up-left': 225
        };
        return rotationMap[direction] || 0;
    }
    
    /**
     * 移动床弩
     * 床弩占据3x3格子，有特殊的移动逻辑
     * @param {number} fromRow - 起始行
     * @param {number} fromCol - 起始列
     * @param {number} toRow - 目标行
     * @param {number} toCol - 目标列
     * @param {Object} piece - 床弩对象
     * @returns {boolean} 是否成功移动
     */
    moveBallista(fromRow, fromCol, toRow, toCol, piece) {
        const centerRow = piece.row;
        const centerCol = piece.col;
        
        const rowDiff = toRow - centerRow;
        const colDiff = toCol - centerCol;
        
        if (Math.abs(rowDiff) > 1 || Math.abs(colDiff) > 1) {
            return false;
        }
        
        const pieceId = piece.id;
        const maxMoves = piece.moveSpeed || 2;
        const currentMoves = this.pieceMoves[pieceId] || 0;
        
        if (currentMoves >= maxMoves) {
            return false;
        }
        
        const targetDirection = this.getTargetDirection(colDiff, rowDiff);
        
        const cardinalDirections = ['up', 'down', 'left', 'right'];
        if (!cardinalDirections.includes(targetDirection)) {
            return false;
        }
        
        const moveCost = this.getActionPointCost(piece);
        const currentActionPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
        
        if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId) && currentActionPoints < moveCost) {
            return false;
        }
        
        if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId)) {
            this.game.playerManager.consumeActionPoints(
                this.game.playerManager.currentPlayerId, 
                moveCost
            );
            this.movedPieces.add(pieceId);
        }
        
        piece.direction = targetDirection;
        
        const oldOccupiedCells = [...piece.occupiedCells];
        
        const newOccupiedCells = [];
        for (let r = toRow - 1; r <= toRow + 1; r++) {
            for (let c = toCol - 1; c <= toCol + 1; c++) {
                if (r >= 0 && r < this.game.gridSizeY && c >= 0 && c < this.game.gridSizeX) {
                    newOccupiedCells.push({ row: r, col: c });
                }
            }
        }
        
        const currentOccupiedSet = new Set(
            piece.occupiedCells.map(c => `${c.row},${c.col}`)
        );
        
        for (const cell of newOccupiedCells) {
            const cellKey = `${cell.row},${cell.col}`;
            if (currentOccupiedSet.has(cellKey)) {
                continue;
            }
            
            const cellContent = this.game.grid[cell.row]?.[cell.col];
            if (cellContent && cellContent !== piece) {
                return false;
            }
            
            const targetBase = this.game.structureManager.getLocationBase(cell.row, cell.col);
            if (targetBase && targetBase.player !== piece.player) {
                if (this.game.structureManager.hasOpponentUnitsInEnemyBase(piece.player)) {
                    return false;
                }
            }
        }
        
        for (const cell of oldOccupiedCells) {
            if (cell.row >= 0 && cell.row < this.game.gridSizeY && 
                cell.col >= 0 && cell.col < this.game.gridSizeX) {
                this.game.grid[cell.row][cell.col] = null;
            }
        }
        
        piece.row = toRow;
        piece.col = toCol;
        piece.occupiedCells = newOccupiedCells;
        
        for (const cell of newOccupiedCells) {
            if (cell.row >= 0 && cell.row < this.game.gridSizeY && 
                cell.col >= 0 && cell.col < this.game.gridSizeX) {
                this.game.grid[cell.row][cell.col] = piece;
            }
        }
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        piece.ballistaHasMovedThisTurn = true;
        
        if (!this.pieceMoves[pieceId]) {
            this.pieceMoves[pieceId] = 0;
        }
        this.pieceMoves[pieceId]++;
        
        this.hasMovedPiece = true;
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        const piecesLayer = document.getElementById('pieces-layer');
        const oldPieceElement = piecesLayer.querySelector(`[data-piece-id="${pieceId}"]`);
        
        const direction = piece.direction || 'right';
        const rotation = this.getDirectionRotation(direction);
        
        if (oldPieceElement) {
            const baseOverlay = oldPieceElement.querySelector('.ballista-base-overlay');
            if (baseOverlay) {
                baseOverlay.style.transform = `rotate(${rotation}deg)`;
            }
            
            const cellSize = GAME_CONFIG.GRID.CELL_SIZE + GAME_CONFIG.GRID.GAP;
            const rowOffset = (toRow - centerRow) * cellSize;
            const colOffset = (toCol - centerCol) * cellSize;
            
            oldPieceElement.style.transition = 'transform 0.2s ease-out';
            oldPieceElement.style.transform = `translate(${colOffset}px, ${rowOffset}px)`;
            
            if (this.game.selectedPiece && this.game.selectedPiece.id === piece.id) {
                this.game.selectedPiece.row = toRow;
                this.game.selectedPiece.col = toCol;
            }
            const prevTimer = this._multiCellRenderTimers.get(pieceId);
            if (prevTimer) clearTimeout(prevTimer);
            const timer = setTimeout(() => {
                this._multiCellRenderTimers.delete(pieceId);
                this._finalizeMultiCellRender(piece);
            }, 200);
            this._multiCellRenderTimers.set(pieceId, timer);
        } else {
            for (const cell of oldOccupiedCells) {
                this.game.removePieceFromLayer(cell.row, cell.col);
            }
            this.game.renderPiece(toRow, toCol, piece.player, piece.id);
            
            if (this.game.selectedPiece && this.game.selectedPiece.id === piece.id) {
                this.game.selectedPiece.row = toRow;
                this.game.selectedPiece.col = toCol;
            }
            
            const newPieceElement = document.getElementById('pieces-layer').querySelector(`[data-row="${toRow}"][data-col="${toCol}"]`);
            if (newPieceElement) {
                this.game.directionArrowManager.createDirectionArrow(newPieceElement, piece.direction);
            }
            this._restoreSelectionEffects(piece);
        }
        
        return true;
    }
    
    moveElephantWarrior(fromRow, fromCol, toRow, toCol, piece) {
        const centerRow = piece.row;
        const centerCol = piece.col;
        
        const rowDiff = toRow - centerRow;
        const colDiff = toCol - centerCol;
        
        if (Math.abs(rowDiff) > 1 || Math.abs(colDiff) > 1) {
            return false;
        }
        
        const pieceId = piece.id;
        const maxMoves = piece.moveSpeed || 4;
        const currentMoves = this.pieceMoves[pieceId] || 0;
        
        if (currentMoves >= maxMoves) {
            return false;
        }
        
        const targetDirection = this.getTargetDirection(colDiff, rowDiff);
        
        const cardinalDirections = ['up', 'down', 'left', 'right'];
        if (!cardinalDirections.includes(targetDirection)) {
            return false;
        }

        // 象兵改变方向：不移动，只把头部格绕锚点转到新方向。
        if (targetDirection !== (piece.direction || 'right')) {
            if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId)) {
                const cost0 = this.getActionPointCost(piece);
                if (this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId) < cost0) return false;
            }
            const rotated = this.game.elephantWarriorManager &&
                this.game.elephantWarriorManager.rotateToDirection(piece, targetDirection);
            if (!rotated) return false;
            if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId)) {
                this.game.playerManager.consumeActionPoints(
                    this.game.playerManager.currentPlayerId,
                    this.getActionPointCost(piece)
                );
                this.movedPieces.add(pieceId);
            }
            if (!this.pieceMoves[pieceId]) this.pieceMoves[pieceId] = 0;
            this.pieceMoves[pieceId]++;
            this.hasMovedPiece = true;
            this.game.updateGameInfo();
            if (this.game.fogOfWarManager) this.game.fogOfWarManager.updateFog();
            this.updateAttackIndicators();
            return true;
        }
        
        const moveCost = this.getActionPointCost(piece);
        const currentActionPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
        
        if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId) && currentActionPoints < moveCost) {
            return false;
        }
        
        if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId)) {
            this.game.playerManager.consumeActionPoints(
                this.game.playerManager.currentPlayerId, 
                moveCost
            );
            this.movedPieces.add(pieceId);
        }
        
        const newOccupiedCells = this.game.elephantWarriorManager.calculateOccupiedCells(toRow, toCol, targetDirection);
        
        const currentOccupiedSet = new Set(
            piece.occupiedCells.map(c => `${c.row},${c.col}`)
        );
        
        const targetPieces = [];
        const pushChain = [];
        
        for (const cell of newOccupiedCells) {
            const cellKey = `${cell.row},${cell.col}`;
            if (currentOccupiedSet.has(cellKey)) {
                continue;
            }
            
            const cellContent = this.game.grid[cell.row]?.[cell.col];
            if (cellContent && cellContent !== piece) {
                if (cellContent.type === 'knight' || cellContent.type === 'elephant_warrior') {
                    return false;
                }
                
                if (cellContent.type === 'shield_bearer' && cellContent.shieldMode === 'erected') {
                    return false;
                }
                
                targetPieces.push({ piece: cellContent, row: cell.row, col: cell.col });
            }
            
            if (!cellContent) {
                const targetBase = this.game.structureManager.getLocationBase(cell.row, cell.col);
                if (targetBase && targetBase.player !== piece.player) {
                    if (this.game.structureManager.hasOpponentUnitsInEnemyBase(piece.player)) {
                        return false;
                    }
                }
            }
        }
        
        if (targetPieces.length > 0) {
            const directionOffsets = {
                'up': { row: -1, col: 0 },
                'down': { row: 1, col: 0 },
                'left': { row: 0, col: -1 },
                'right': { row: 0, col: 1 }
            };
            
            const offset = directionOffsets[targetDirection];
            
            for (const target of targetPieces) {
                const pushChainResult = this.getPushChain(target.row, target.col, offset, piece.player);
                if (!pushChainResult.canPush) {
                    return false;
                }
                pushChain.push(...pushChainResult.chain);
            }
        }
        
        this.game.elephantWarriorManager.clearGridCells(piece);
        
        if (targetPieces.length > 0) {
            for (const target of targetPieces) {
                this.game.elephantWarriorManager.applyDamage(target.piece, 16, piece, {
                    isRangedAttack: false,
                    armorPenetration: 4,
                    targetRow: target.row,
                    targetCol: target.col
                });
                
                if (target.piece.health <= 0) {
                    this.game.handleUnitDeath(target.piece);
                }
            }
            
            for (const chainUnit of pushChain.reverse()) {
                const newRow = chainUnit.row + (targetDirection === 'up' ? -1 : targetDirection === 'down' ? 1 : 0);
                const newCol = chainUnit.col + (targetDirection === 'left' ? -1 : targetDirection === 'right' ? 1 : 0);
                
                if (chainUnit.piece.health > 0) {
                    this.game.grid[chainUnit.row][chainUnit.col] = null;
                    chainUnit.piece.row = newRow;
                    chainUnit.piece.col = newCol;
                    this.game.grid[newRow][newCol] = chainUnit.piece;
                    
                    const piecesLayer = document.getElementById('pieces-layer');
                    const oldElement = piecesLayer.querySelector(`[data-piece-id="${chainUnit.piece.id}"]`);
                    if (oldElement) {
                        oldElement.parentNode.removeChild(oldElement);
                    }
                    this.game.renderPiece(newRow, newCol, chainUnit.piece.player, chainUnit.piece.id);
                }
            }
        }
        
        piece.row = toRow;
        piece.col = toCol;
        piece.direction = targetDirection;
        piece.occupiedCells = newOccupiedCells;
        
        this.game.elephantWarriorManager.setGridCells(piece);
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        if (!this.pieceMoves[pieceId]) {
            this.pieceMoves[pieceId] = 0;
        }
        this.pieceMoves[pieceId]++;
        
        this.hasMovedPiece = true;
        this.game.updateGameInfo();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        const piecesLayer = document.getElementById('pieces-layer');
        const oldPieceElement = piecesLayer.querySelector(`[data-piece-id="${pieceId}"]`);
        
        if (oldPieceElement) {
            const cellSize = GAME_CONFIG.GRID.CELL_SIZE + GAME_CONFIG.GRID.GAP;
            const oldMinRow = Math.min(...piece.occupiedCells.map(c => c.row)) - rowDiff;
            const oldMinCol = Math.min(...piece.occupiedCells.map(c => c.col)) - colDiff;
            const newMinRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const newMinCol = Math.min(...piece.occupiedCells.map(c => c.col));
            const rowOffset = (newMinRow - oldMinRow) * cellSize;
            const colOffset = (newMinCol - oldMinCol) * cellSize;
            
            oldPieceElement.style.transition = 'transform 0.2s ease-out';
            oldPieceElement.style.transform = `translate(${colOffset}px, ${rowOffset}px)`;
        }

        // 选中状态保存的是锚点；象兵/床弩 DOM 用占用格最小行列定位，必须在最后一次移动后按 piece 当前坐标恢复
        if (this.game.selectedPiece && this.game.selectedPiece.id === piece.id) {
            this.game.selectedPiece.row = piece.row;
            this.game.selectedPiece.col = piece.col;
        }
        if (oldPieceElement) {
            const prevTimer = this._multiCellRenderTimers.get(pieceId);
            if (prevTimer) clearTimeout(prevTimer);
            const timer = setTimeout(() => {
                this._multiCellRenderTimers.delete(pieceId);
                this._finalizeMultiCellRender(piece);
            }, 200);
            this._multiCellRenderTimers.set(pieceId, timer);
        } else {
            this._finalizeMultiCellRender(piece);
        }
        
        this.updateAttackIndicators();
        
        return true;
    }
    
    getPushChain(startRow, startCol, offset, attackerPlayer) {
        const chain = [];
        let currentRow = startRow + offset.row;
        let currentCol = startCol + offset.col;
        
        while (true) {
            const piece = this.game.grid[currentRow]?.[currentCol];
            if (!piece) {
                break;
            }
            
            if (piece.type === 'knight' || piece.type === 'elephant_warrior') {
                return { canPush: false, chain: [] };
            }
            
            chain.push({ piece, row: currentRow, col: currentCol });
            
            const nextRow = currentRow + offset.row;
            const nextCol = currentCol + offset.col;
            
            if (nextRow < 0 || nextRow >= this.game.gridSizeY ||
                nextCol < 0 || nextCol >= this.game.gridSizeX) {
                return { canPush: false, chain: [] };
            }
            
            if (this.game.gridManager) {
                const cellData = this.game.gridManager.getCellData(nextRow, nextCol);
                if (cellData && cellData.terrainType === 'mountain') {
                    return { canPush: false, chain: [] };
                }
            }
            
            currentRow = nextRow;
            currentCol = nextCol;
        }
        
        return { canPush: true, chain };
    }
    
    /**
     * 改变单位朝向
     * @param {Object} piece - 单位对象
     * @param {string} newDirection - 新方向
     * @returns {boolean} 是否成功改变
     */
    changeDirection(piece, newDirection) {
        if (!piece) {
            return false;
        }
        
        if (piece.player !== this.game.playerManager.currentPlayerId) {
            return false;
        }
        
        const pieceId = piece.id;
        const currentMoves = this.getPieceMoves(pieceId);
        const maxMoves = piece.moveSpeed || 3;
        
        if (currentMoves >= maxMoves) {
            return false;
        }
        
        if (!this.movedPieces.has(pieceId)) {
            const turnCost = this.getActionPointCost(piece);
            const currentPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
            
            if (!this.game.chargeForwardActive && currentPoints < turnCost) {
                return false;
            }
            
            if (!this.game.chargeForwardActive) {
                this.game.playerManager.consumeActionPoints(
                    this.game.playerManager.currentPlayerId, 
                    turnCost
                );
            }
            this.movedPieces.add(pieceId);
        }
        
        const oldDirection = piece.direction;
        
        if (piece.type === 'elephant_warrior' && oldDirection !== newDirection) {
            const success = this.game.elephantWarriorManager.updateOccupiedCells(piece, newDirection);
            if (!success) {
                return false;
            }
            
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer.querySelector(`[data-piece-id="${piece.id}"]`);
            
            if (pieceElement) {
                this.game.removePieceFromLayer(piece.row, piece.col, piece.id);
                this.game.renderPiece(piece.row, piece.col, piece.player, piece.id);
                
                const newPieceElement = document.getElementById('pieces-layer').querySelector(`[data-piece-id="${piece.id}"]`);
                if (newPieceElement) {
                    this.game.directionArrowManager.createDirectionArrow(newPieceElement, piece.direction);
                }
                // 转向会重建象兵 DOM：立即恢复选中框与方向箭头（此前要重新选中才显示）
                this._restoreSelectionEffects(piece);
            }
        } else if (piece.type === 'knight' && oldDirection !== newDirection) {
            piece.direction = newDirection;
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer.querySelector(`[data-piece-id="${piece.id}"]`);
            
            if (pieceElement) {
                this.game.removePieceFromLayer(piece.row, piece.col, piece.id);
                this.game.renderPiece(piece.row, piece.col, piece.player, piece.id);
                
                const newPieceElement = document.getElementById('pieces-layer').querySelector(`[data-piece-id="${piece.id}"]`);
                if (newPieceElement) {
                    this.game.directionArrowManager.createDirectionArrow(newPieceElement, piece.direction);
                }
                this._restoreSelectionEffects(piece);
            }
        } else {
            piece.direction = newDirection;
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer.querySelector(`[data-piece-id="${piece.id}"]`);
            if (pieceElement) {
                this.game.directionArrowManager.createDirectionArrow(pieceElement, piece.direction);
            }
        }
        
        if (!this.pieceMoves[pieceId]) {
            this.pieceMoves[pieceId] = 0;
        }
        this.pieceMoves[pieceId]++;
        
        this.hasMovedPiece = true;
        this.game.updateGameInfo();
        
        this.updateAttackIndicators();
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }

        // 联机权威：转向本身也要让服务器知道；否则客户端转了方向后再按空格攻击，
        // 服务端仍按旧朝向判定，会误判攻击非法。
        if (this.game.isOnlineMode && this.game.authorityMode &&
            this.game.onlineBattle && this.game.onlineBattle.connected &&
            this.game.onlineSync && !this.game.onlineSync._receiving && oldDirection !== piece.direction) {
            this.game.onlineBattle.sendIntent({
                type: 'rotate',
                from: { row: piece.row, col: piece.col },
                direction: piece.direction
            });
        }
        
        return true;
    }
    
    /**
     * 强制移动单位
     * 用于冲击等效果，不消耗行动点
     * @param {Object} piece - 单位对象
     * @param {number} fromRow - 起始行
     * @param {number} fromCol - 起始列
     * @param {number} toRow - 目标行
     * @param {number} toCol - 目标列
     * @returns {boolean} 是否成功移动
     */
    forceMovePiece(piece, fromRow, fromCol, toRow, toCol) {
        if (!piece || piece.health <= 0) {
            return false;
        }
        
        if (toRow < 0 || toRow >= this.game.gridSizeY || toCol < 0 || toCol >= this.game.gridSizeX) {
            return false;
        }
        
        const targetPiece = this.game.grid[toRow][toCol];
        if (targetPiece !== null && !targetPiece?.isDead) {
            return false;
        }
        
        this.game.grid[toRow][toCol] = piece;
        this.game.grid[fromRow][fromCol] = null;
        
        piece.row = toRow;
        piece.col = toCol;
        
        this.slidePiece(fromRow, fromCol, toRow, toCol, piece);
        return true;
    }
    
    /**
     * 重置回合状态
     * 清空移动记录和已移动单位集合
     */
    resetTurnState() {
        this.pieceMoves = {};
        this.movedPieces = new Set();
        this.hasMovedPiece = false;
        this.enteredWaterThisTurn = new Set();
        this.startedTurnInWater = new Set();
        this.synchronizedUnitsMovedThisTurn = new Set();
    }
    
    /**
     * 获取单位已移动次数
     * @param {string} pieceId - 单位ID
     * @returns {number} 移动次数
     */
    getPieceMoves(pieceId) {
        return this.pieceMoves[pieceId] || 0;
    }
    
    
    /**
     * 获取是否有单位已移动
     * @returns {boolean} 是否有单位已移动
     */
    getHasMovedPiece() {
        return this.hasMovedPiece;
    }
    
    /**
     * 反击触发：移动后检查所有敌方单位，
     * 若被移动单位落入了该敌方的**攻击范围内**则触发反击。
     * （不计行动点、不消耗回合攻击次数）
     */
    _executeAdjacentCounterattacks(movedPiece) {
        if (!movedPiece || !this.game.battleManager) return;
        
        const movedPlayer = movedPiece.player;
        const pieces = this.game.unitRegistry ? this.game.unitRegistry.getAll()
            : (this.game.aliveUnits || this.game.pieces);
        if (!pieces) return;
        
        for (const enemy of pieces) {
            if (!enemy || enemy.isDead || enemy.player === movedPlayer) continue;
            if (enemy.hasAttacked) continue;
            // 已有专有反击逻辑的兵种由 spearmanManager/sword_warriorManager 处理
            if (enemy.type === 'spearman' || enemy.type === 'sword_warrior') continue;
            
            // 通过管理器检查目标格是否在攻击范围
            // （用统一映射表取管理器：直接拼 `${type}Manager` 对 elephant_warrior 会取不到）
            const managerName = (typeof UNIT_TYPE_TO_MANAGER !== 'undefined' && UNIT_TYPE_TO_MANAGER[enemy.type])
                || `${enemy.type}Manager`;
            const enemyUnitMgr = this.game[managerName];
            let inRange = false;
            if (enemyUnitMgr) {
                if (typeof enemyUnitMgr.isPositionInAttackRange === 'function') {
                    inRange = enemyUnitMgr.isPositionInAttackRange(enemy, movedPiece.row, movedPiece.col);
                } else if (typeof enemyUnitMgr.getAttackTargets === 'function') {
                    // 近战兵种（战斧/破甲锥/壮汉）只实现 getAttackTargets，没有 getAttackRange
                    try {
                        inRange = enemyUnitMgr.getAttackTargets(enemy)
                            .some(t => t.row === movedPiece.row && t.col === movedPiece.col);
                    } catch { inRange = false; }
                }
            }
            // 没有范围判定能力的单位不参与反击（原先只要有 executeAttack 就视为在射程内，
            // 会从地图另一头打出反击）
            if (!inRange) continue;
            
            // 更新朝向
            const dr = movedPiece.row - enemy.row;
            const dc = movedPiece.col - enemy.col;
            this.updatePieceDirection(enemy, dc, dr, enemy.row, enemy.col);
            
            // 执行反击：统一走伤害管线。
            // （原先调用 enemyUnitMgr.executeAttack(enemy, row, col)，而弓手/弩手的
            //  签名是 executeAttack(attacker, targetObject)，拿到两个数字后 target.row 为
            //  undefined → 远程反击永远打不中）
            const baseDamage = enemy.attackPower || enemy.damage || 4;
            if (this.game.attackManager) {
                this.game.attackManager.executeAttack(enemy, [{ row: movedPiece.row, col: movedPiece.col }], {
                    baseDamage,
                    isRangedAttack: (enemy.attackRange || 1) > 1
                });
            } else {
                this.game.battleManager.applyDamageWithShieldProtection(
                    movedPiece, baseDamage, enemy.player, enemy, false, false, false, 0
                );
                this.game.checkAndHandleDeath(movedPiece.row, movedPiece.col);
            }
            
            enemy.hasAttacked = true;
        }
    }
    
    isBlockedByEnemyShield(row, col, movingPiece, fromRow = null, fromCol = null) {
        if (!movingPiece || !this.game.shieldBearerManager) {
            return false;
        }
        
        for (let r = 0; r < this.game.gridSizeY; r++) {
            for (let c = 0; c < this.game.gridSizeX; c++) {
                const piece = this.game.grid[r][c];
                if (piece && piece.type === 'shield_bearer') {
                    
                    if (piece.shieldMode === 'erected' && piece.shield) {
                        const shieldHealth = piece.shield.health !== undefined ? piece.shield.health : piece.shield;
                        if (shieldHealth <= 0) {
                            continue;
                        }
                        
                        if (piece.player === movingPiece.player) {
                            continue;
                        }
                        
                        if (fromRow !== null && fromCol !== null) {
                            if (this.game.shieldBearerManager.isPositionBlockedByShieldDirection(piece, row, col, fromRow, fromCol)) {
                                return true;
                            }
                        } else {
                            const protectionRange = this.game.shieldBearerManager.getProtectionRange(piece);
                            const isProtected = protectionRange.some(pos => pos.row === row && pos.col === col);
                            
                            if (isProtected) {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        
        return false;
    }
}

window.MovementManager = MovementManager;
