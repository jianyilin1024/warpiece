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
     * 单位本回合“首次移动”的行动点消耗（规则单一来源）：
     *  - 不在任何阵型中：1 AP；
     *  - 在阵型中：1 / x AP，x = 该单位所属的所有回合开始候选阵型中，人数最多那个阵型的单位数。
     * 仅首次移动收费；后续移动免费（由各调用方的 movedPieces 门禁保证），一鼓作气/同调等例外按原逻辑跳过。
     * 回合开始阵型快照由 FormationTurnManager.captureCandidateFormationSnapshot() 写入。
     * @param {Object} piece - 单位对象
     * @returns {number} 首次移动行动点消耗
     */
    getActionPointCost(piece) {
        if (!piece) return 1;
        const gridPiece = this.game.grid[piece.row]?.[piece.col];
        const actualPiece = gridPiece || piece;

        const formations = actualPiece.turnStartFormations;
        if (actualPiece.turnStartFormationStatus === true && formations && formations.size > 0) {
            const unitCount = this.game.formationManager.getUnityFormationUnitCountFromFormations(formations);
            if (unitCount > 0) return 1 / unitCount;
        }
        return 1;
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
    /** v3.1 派生移动速度：雨天全单位-1且至少1，基础piece.moveSpeed不被覆写。 */
    _getMoveSpeedFor(piece) {
        try { if (this.game.persistentEffectManager) return this.game.persistentEffectManager.getMoveSpeed(piece); } catch (_) {}
        return piece && Number(piece.moveSpeed) || 0;
    }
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
        
        if (!pieceElement) {
            // 3.0 在线 BUG 修补：滚动投影切换/主 pieces-layer 短暂失效时 DOM 可能找不到，
            // 但规则层已移动成功；必须继续回调更新选中态/攻击范围，不能把 selectedPiece 留在旧格。
            if (onComplete) onComplete(null);
            return;
        }
        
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
        const pitch = cellSize + gap;
        
        let targetLeft, targetTop;
        let currentLeft, currentTop;
        
        if (piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            targetLeft = targetMinCol * pitch;
            targetTop = targetMinRow * pitch;
            currentLeft = (fromCol - 1) * pitch;
            currentTop = (fromRow - 1) * pitch;
        } else {
            targetLeft = toCol * pitch + (pitch - pieceSize) / 2;
            targetTop = toRow * pitch + (pitch - pieceSize) / 2;
            currentLeft = fromCol * pitch + (pitch - pieceSize) / 2;
            currentTop = fromRow * pitch + (pitch - pieceSize) / 2;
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
     * 轻骑兵（cavalry）不能进入山脉格（terrainType === 'mountain'）。
     *
     * 这是既有设计：单步 movePiece 与框选 batchMovePieces 原先各自内联了一份同样的判断，
     * 且都嵌在 `fromCellData && targetCellData` 同时存在才执行的分支里；AI 模拟器则完全没同步。
     * 现在统一到本方法，供单步 / 批量 / 在线权威预检共用（服务端与浏览器加载的是同一份类）。
     *
     * 约定：
     *  - 只限制“进入”：已经在山脉格上的轻骑兵（旧存档/特殊效果）仍可离开；原地转向不移动，不受限。
     *  - 只针对轻骑兵 `cavalry`：骑士 `knight` / 骑士学徒 `knight_apprentice` 是独立兵种，不受此限。
     *  - 判定只看地形类型 `terrainType === 'mountain'`（低山/中山/高山同属 mountain），与高度无关；
     *    高度差仍由 isTerrainPassable 单独判定。
     *
     * @param {Object} piece - 要移动的单位
     * @param {Object|null} targetCellData - 目标格数据（已按滚动地图列包装后的真实格）
     * @returns {boolean} true 表示该单位不能进入该目标格
     */
    isCavalryMountainBlocked(piece, targetCellData) {
        if (!piece || piece.type !== 'cavalry') return false;
        return !!(targetCellData && targetCellData.terrainType === 'mountain');
    }

    /* ───────────── 矢型阵（knight_charge）移动状态 2026-12-22 新规则 ─────────────
     * 规则1：只有本回合第一次移动方向 == 所在矢型阵方向（且移动前/后仍为合法成员）才算成员；
     * 规则2：只有本回合每一次移动都是“作为矢型成员做出”，到基础上限后才可 +1 移动（方向仍须为主方向）。
     * 成员资格/记录/门禁的唯一实现在 KnightApprenticeManager；这里只负责在每条移动路径上
     * 取“移动前”快照、调用门禁并记录已生效的移动，避免单步/批量/转向出现绕过。 */

    /** 取移动前的矢型成员资格快照（无学徒管理器 / 非骑士系 → null） */
    getArrowPreMoveFormation(piece) {
        const mgr = this.game.knightApprenticeManager;
        if (!mgr || !piece || (piece.type !== 'knight' && piece.type !== 'knight_apprentice')) return null;
        if (typeof mgr.isInReverseWedgeFormation !== 'function') return null;
        return mgr.isInReverseWedgeFormation(piece) || null;
    }

    /** 到基础移动上限时，本次移动请求能否使用矢型阵额外 +1 移动机会（不消耗；成功移动后由现有逻辑消耗） */
    canUseArrowExtraMove(piece, moveDirection, preMoveFormation) {
        const mgr = this.game.knightApprenticeManager;
        if (!mgr || !piece) return false;
        if (piece.type !== 'knight' && piece.type !== 'knight_apprentice') return false;
        if (typeof mgr.canUseArrowBonusMove !== 'function') return false;
        return !!mgr.canUseArrowBonusMove(piece, moveDirection, preMoveFormation);
    }

    /** 记录一次已生效的移动 / 原地转向（消耗了一次移动次数）对矢型阵本回合状态的影响 */
    recordArrowMovement(piece, moveDirection, preMoveFormation) {
        const mgr = this.game.knightApprenticeManager;
        if (!mgr || !piece) return;
        if (piece.type !== 'knight' && piece.type !== 'knight_apprentice') return;
        if (typeof mgr.recordArrowMove !== 'function') return;
        mgr.recordArrowMove(piece, moveDirection, preMoveFormation);
    }

    /**
     * 移动单位
     * 处理单位移动的核心逻辑，包括方向更新、状态检查等
     * @param {number} fromRow - 起始行
     * @param {number} fromCol - 起始列
     * @param {number} toRow - 目标行
     * @param {number} toCol - 目标列
     */
    /** 联机权威：象兵/床弩等不走 slidePiece 的移动路径，成功改状态后必须补发同一条 move 意图。 */
    _sendAuthorityMove(fromRow, fromCol, toRow, toCol) {
        const g = this.game;
        if (!g || g.isServerMode || !g.isOnlineMode || !g.authorityMode) return false;
        const ob = g.onlineBattle;
        if (!ob || !ob.connected || typeof ob.sendIntent !== 'function') return false;
        if (!g.onlineSync || g.onlineSync._receiving) return false;
        ob.sendIntent({ type: 'move', from: { row: fromRow, col: fromCol }, to: { row: toRow, col: toCol } });
        return true;
    }

    /** 联机权威：原地转向（含移动被挡后转向、象兵拖向非当前方向）同步 rotate 意图。 */
    _sendAuthorityRotate(piece, direction) {
        const g = this.game;
        if (!g || g.isServerMode || !g.isOnlineMode || !g.authorityMode || !piece) return false;
        const ob = g.onlineBattle;
        if (!ob || !ob.connected || typeof ob.sendIntent !== 'function') return false;
        if (!g.onlineSync || g.onlineSync._receiving) return false;
        ob.sendIntent({ type: 'rotate', from: { row: piece.row, col: piece.col }, direction });
        return true;
    }

    /** 骑士/学徒移动后的自动攻击由服务端重放 move 时结算，客户端只做预测表现、不另发 attack intent。 */
    _runMoveAutoAttacks(piece) {
        const run = () => {
            if (piece.type === 'knight' && this.game.knightManager) {
                this.game.knightManager.autoAttack(piece);
            }
            if (piece.type === 'knight_apprentice' && this.game.knightApprenticeManager) {
                this.game.knightApprenticeManager.autoAttack(piece);
            }
        };
        const sync = this.game.onlineSync;
        if (sync && typeof sync.suppressAutoAttackIntents === 'function') {
            return sync.suppressAutoAttackIntents(run);
        }
        return run();
    }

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
        
        // 矢型阵（2026-12-22）：成员资格必须按“移动前”判定，先取快照；本次移动方向按意图位移计算（8 向）。
        // 额外 +1 移动与移动后的 firstMoveDir / allMovesAsMember 记录共用这两项。
        const preMoveFormation = this.getArrowPreMoveFormation(piece);
        // 滚动联通：方向必须按“环向一步”的有符号位移判定。旧实现用 raw toCol-fromCol：
        // 49→0（按右键向右跨边界）会得到 -49 → 被误判为向左/左斜，方向与玩家操作相反。
        const ringColDiff = (this.game.scrollingMap && typeof this.game.ringDelta === 'function')
            ? this.game.ringDelta(fromCol, toCol)
            : (toCol - fromCol);
        const arrowMoveDirection = this.getDirectionFromMovement(ringColDiff, toRow - fromRow);

        let maxMoves = this._getMoveSpeedFor(piece) + (piece.extraMoves || 0);
        
        const currentMoves = this.pieceMoves[pieceId] || 0;
        
        if (currentMoves >= maxMoves) {
            // 矢型阵额外 +1 移动：当前仍是合法成员（含规则1）、本回合所有移动都作为成员做出、
            // 额外次数未用，且本次移动方向 == 该矢型阵方向（斜向不算）。
            if (this.canUseArrowExtraMove(piece, arrowMoveDirection, preMoveFormation)) {
                maxMoves += 1;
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
            // 滚动联通：列环向归一后，仅当「环形列距 ≤ 1」且行距 ≤ 1 的一步才允许。
            // 旧实现 Math.abs(toCol-fromCol)>1 会把 49→25 这类任意列跳跃当成合法移动（无路径/不计步）；
            // 现在只有跨边界一步（49→0 / 0→49，或 raw -1/50 包回）才进入滚动移动分支。
            adjustedToCol = this.game.ncol(toCol);
            const ringStep = Math.abs(ringColDiff);
            const wrapCol = adjustedToCol !== toCol;
            isRollingMove = rowDiff <= 1 && ringStep <= 1 && (rowDiff > 0 || ringStep > 0) &&
                (rowDiff > 0 || wrapCol || ringStep === 1);
        }
        
        const colDiffForDirection = ringColDiff;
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
                
                // 轻骑兵不能进入山脉格。必须在任何扣点/改位置/改朝向之前返回，
                // 且不依赖 fromCellData 是否存在（旧写法把该判定嵌在 from&&target 都存在的分支里）。
                if (this.isCavalryMountainBlocked(piece, targetCellData)) {
                    return;
                }
                
                if (fromCellData && targetCellData) {
                    if (fromCellData.terrainType === 'water' && targetCellData.terrainType !== 'water') {
                        if (this.enteredWaterThisTurn.has(pieceId) && !this.startedTurnInWater.has(pieceId)) {
                            return;
                        }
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
                // 3.0 城墙/箭塔可站立：目标格是结构占位/或单位正站在结构上时，按入口规则判断
                const fm = this.game.fortificationManager;
                if (fm && !isOutOfBounds) {
                    if (targetPiece && targetPiece.isStructure) {
                        targetCellOccupied = !fm.canUnitMove(piece, fromRow, fromCol, toRow, adjustedToCol);
                    } else if (fm.isUnitOnStructure(piece)) {
                        targetCellOccupied = !fm.canUnitMove(piece, fromRow, fromCol, toRow, adjustedToCol);
                    }
                }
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
                
                const oldDirectionBeforeBlocked = piece.direction;
                this.updatePieceDirection(piece, colDiffForDirection, rowDiffForDirection, piece.row, piece.col);
                if (this.game.knightManager) {
                    this.game.knightManager.lockMoveDirection(piece);
                }
                // 被挡只转向/原地消耗移动的分支：同样算一次移动（方向=尝试移动方向），
                // 计入 firstMoveDir 与“是否全部作为矢型成员移动”，避免借此绕过两条新规则。
                this.recordArrowMovement(piece, arrowMoveDirection, preMoveFormation);
                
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

                // 联机权威：被挡路时“原地转向”同样改了朝向并扣了首次移动 AP/移动次数，
                // 必须同步为 rotate 意图；否则服务端仍按旧朝向判定，随后按空格攻击会被
                // illegal_attack 拒绝，回滚快照把本回合的转向/扣点整个还原回上一步状态。
                // （与 changeDirection 的联机同步条件保持一致；服务端 _doRotate 走同一 changeDirection。）
                if (oldDirectionBeforeBlocked !== piece.direction &&
                    this.game.isOnlineMode && this.game.authorityMode &&
                    this.game.onlineBattle && this.game.onlineBattle.connected &&
                    typeof this.game.onlineBattle.sendIntent === 'function' &&
                    this.game.onlineSync && !this.game.onlineSync._receiving) {
                    this.game.onlineBattle.sendIntent({
                        type: 'rotate',
                        from: { row: piece.row, col: piece.col },
                        direction: piece.direction
                    });
                }
                
                this.hasMovedPiece = true;
                this.game.updateGameInfo();
                
                if (this.game.fogOfWarManager) {
                    this.game.fogOfWarManager.updateFog();
                }
                
                return;
            }
            
            const targetPiece = this.game.grid[toRow][adjustedToCol];
            const fmStruct = this.game.fortificationManager;
            const targetAllowsStructureMove = !!(fmStruct && targetPiece && targetPiece.isStructure &&
                fmStruct.canUnitMove(piece, fromRow, fromCol, toRow, adjustedToCol));
            if (targetPiece === null || targetPiece?.isDead || targetAllowsStructureMove) {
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
                if (this.game.gridManager) {
                    const newCellData = this.game.gridManager.getCellData(toRow, adjustedToCol);
                    // 先更新地形基底，再让箭塔光环在基底上叠加 +2（否则 updateHeight 会覆盖塔高）。
                    piece.updateHeight(newCellData);
                }
                // 3.0 城墙/箭塔：进入/离开结构格时交换占位对象并记录单位站位
                if (fmStruct && typeof fmStruct.onUnitMoved === 'function') {
                    fmStruct.onUnitMoved(piece, fromRow, fromCol, toRow, adjustedToCol);
                }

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
                
                this.updatePieceDirection(piece, ringColDiff, toRow - fromRow, fromRow, fromCol);
                if (this.game.knightManager) {
                    this.game.knightManager.lockMoveDirection(piece);
                }
                // 移动已生效：按“移动前”成员资格 + 本次移动方向记录（用于规则1/规则2的后续判定）。
                this.recordArrowMovement(piece, arrowMoveDirection, preMoveFormation);
                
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
                
                this._runMoveAutoAttacks(piece);
                
                if ((piece.type === 'knight' || piece.type === 'knight_apprentice') && this.game.knightApprenticeManager) {
                    const baseMaxMoves = this._getMoveSpeedFor(piece) + (piece.extraMoves || 0);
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
        // 矢型阵（2026-12-22）：批量移动是整组同一位移，先按移动前的棋盘/状态给每名骑士系成员
        // 取成员资格快照（供额外移动门禁与移动后记录使用）；批量方向（8 向）对本批所有单位相同。
        const batchMoveDirection = this.getDirectionFromMovement(colDiff, rowDiff);
        const preMoveFormations = new Map();

        for (const piece of this.game.selectedPieces) {
            if (this.game.statusManager.hasStatus(piece, 'stunned')) {
                cannotMoveUnits.push(piece);
                continue;
            }

            if (piece.type === 'shield_bearer' && piece.shieldMode === 'erected') {
                cannotMoveUnits.push(piece);
                continue;
            }

            // 象兵不参与框选/批量移动：它的 2 格占位随朝向变化、只能沿朝向正方向单步前进或原地转向，
            // 与“整组同一位移”的批量语义不兼容。旧代码把它当 3×3 多格单位（按 occupiedCells.length>1
            // 的床弩分支）处理，一次批量移动就会把象兵改成 9 格占位并覆盖周围单位。
            // 整组全有或全无 → 含象兵的多选移动整组拒绝；单步/转向仍走 movePiece → moveElephantWarrior。
            if (piece.type === 'elephant_warrior') {
                cannotMoveUnits.push(piece);
                continue;
            }

            // 3.0 城墙/箭塔：单格单位可随整组批量按单步规则登塔/离塔/沿墙；多格单位仍不可参与。
            const fmBatch = this.game.fortificationManager;
            if (fmBatch && typeof fmBatch.canBatchMove === 'function' &&
                !fmBatch.canBatchMove(piece, piece.row, piece.col, piece.row + rowDiff, piece.col + colDiff)) {
                cannotMoveUnits.push(piece);
                continue;
            }

            if (piece.type === 'knight' || piece.type === 'knight_apprentice') {
                preMoveFormations.set(piece.id, this.getArrowPreMoveFormation(piece));
            }

            // 批量移动同样逐单位校验骑士方向锁：锁定后不能跟随整组转向/改向。
            // 任一单位不符合即计入 cannotMoveUnits，下方按“整组全有或全无”在扣点/改位置/动画之前拒绝。
            if (piece.type === 'knight' && this.game.knightManager) {
                const moveDirection = this.getDirectionFromMovement(colDiff, rowDiff);
                if (moveDirection && !this.game.knightManager.canMoveInDirection(piece, moveDirection)) {
                    cannotMoveUnits.push(piece);
                    continue;
                }
            }

            const pieceId = piece.id;
            const maxMoves = this._getMoveSpeedFor(piece) + (piece.extraMoves || 0);
            const currentMoves = this.pieceMoves[pieceId] || 0;

            if (currentMoves >= maxMoves) {
                // 矢型阵额外 +1 移动（批量）：每个到上限的矢型成员各自按规则2判定
                // （当前仍是合法成员、本回合全部移动都作为成员做出、额外次数未用、方向==阵型方向）。
                // 任一不符合 → 计入 cannotMoveUnits，下方整组拒绝（全有或全无，且不消耗任何人的额外次数）。
                if (!this.canUseArrowExtraMove(piece, batchMoveDirection, preMoveFormations.get(pieceId) || null)) {
                    cannotMoveUnits.push(piece);
                    continue;
                }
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
                
                // 轻骑兵不能进入山脉格：任一目标格是 mountain → 该单位标记不可移动，
                // 下方“整组全有或全无”会在扣点/改 grid/动画之前整组拒绝。
                if (this.isCavalryMountainBlocked(piece, targetCellData)) {
                    canMoveMap.set(piece.id, false);
                    cannotMoveUnits.push(piece);
                    continue;
                }
                
                if (fromCellData && targetCellData) {
                    if (fromCellData.terrainType === 'water' && targetCellData.terrainType !== 'water') {
                        if (this.enteredWaterThisTurn.has(piece.id) && !this.startedTurnInWater.has(piece.id)) {
                            canMoveMap.set(piece.id, false);
                            cannotMoveUnits.push(piece);
                            continue;
                        }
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
                const fmTarget = this.game.fortificationManager;
                const targetIsStructure = !!(targetPiece && targetPiece.isStructure && fmTarget &&
                    typeof fmTarget.canUnitMove === 'function' &&
                    fmTarget.canUnitMove(piece, oldRow, oldCol, newRow, newCol));
                if (targetPiece !== null && !targetPiece?.isDead && !targetIsStructure) {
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

        // 批量移动 = 逐单位首次移动费用之和（与逐个移动完全一致，不再按阵型/分组去重）：
        // 未在阵型中每人 1 AP；在阵型中每人 1/x AP（x=所属最大阵型人数，回合开始快照）。
        // 这同时修复了旧逻辑用 f.id（undefined）去重导致两个独立阵型只收一份费用、分组方式影响 AP 的问题。
        let totalCost = 0;
        for (const { piece, isFirstMove } of moveData) {
            if (!isFirstMove) continue;
            totalCost += this.getActionPointCost(piece);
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
                if (!piece.occupiedCells || piece.occupiedCells.length <= 1) {
                    piece.occupiedCells = [{ row: newRow, col: newCol }];
                }
            }
        }
        
        for (const { piece, oldRow, oldCol, newRow, newCol } of moveData) {
            this.updatePieceDirection(piece, newCol - oldCol, newRow - oldRow, oldRow, oldCol);
            if (this.game.knightManager) {
                this.game.knightManager.lockMoveDirection(piece);
            }
            // 批量移动已生效：按“移动前”快照 + 本次批量方向记录（全部移动都在移动前判定）。
            this.recordArrowMovement(piece, batchMoveDirection, preMoveFormations.get(piece.id) || null);
            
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
            // 网格已落到新位置后再同步结构占位与箭塔光环（登塔/离塔/塔内移动统一走同一入口）。
            // 不依赖 gridManager 是否存在，保证纯逻辑/测试沙箱也能正确进塔出塔。
            const fmMove = this.game.fortificationManager;
            if (fmMove && typeof fmMove.onUnitMoved === 'function') {
                fmMove.onUnitMoved(piece, oldRow, oldCol, newRow, newCol);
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
            // 被挡原地转向分支（当前批量路径总会整组拒绝，此处仅作防御）：同样记一次移动。
            this.recordArrowMovement(piece, batchMoveDirection, preMoveFormations.get(piece.id) || null);
            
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
            
            this._runMoveAutoAttacks(piece);
            
            if ((piece.type === 'knight' || piece.type === 'knight_apprentice') && this.game.knightApprenticeManager) {
                const baseMaxMoves = this._getMoveSpeedFor(piece) + (piece.extraMoves || 0);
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

        // 骑士方向锁：本回合首次移动后，任何调用方（转向、移动、AI 瞄准/攻击、反击等）
        // 都不能再改写其朝向；非当前行动方的骑士（如移动触发的敌方反击）不受此限。
        if (piece.type === 'knight' && this.game.knightManager &&
            this.game.playerManager && piece.player === this.game.playerManager.currentPlayerId) {
            const lockedDirection = this.game.knightManager.getMoveDirection(piece.id);
            if (lockedDirection) {
                const targetDirection = this.getDirectionFromMovement(colDiff, rowDiff);
                if (targetDirection && targetDirection !== lockedDirection) {
                    return;
                }
            }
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
                this.game.knightManager.lockMoveDirection(piece);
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
        const oldCenterRow = centerRow;
        const oldCenterCol = centerCol;
        
        const rowDiff = toRow - centerRow;
        const colDiff = toCol - centerCol;
        
        if (Math.abs(rowDiff) > 1 || Math.abs(colDiff) > 1) {
            return false;
        }
        
        const pieceId = piece.id;
        const maxMoves = this._getMoveSpeedFor(piece) || 2;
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
        this._sendAuthorityMove(oldCenterRow, oldCenterCol, piece.row, piece.col);
        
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
        // 两格任意可见格（锚点或头格）都可作为拖动起点；位移相对该起点，锚点同步同位移。
        const rowDiff = toRow - fromRow;
        const colDiff = toCol - fromCol;
        const oldAnchorRow = piece.row;
        const oldAnchorCol = piece.col;
        
        if (Math.abs(rowDiff) > 1 || Math.abs(colDiff) > 1) {
            return false;
        }
        
        const pieceId = piece.id;
        const maxMoves = this._getMoveSpeedFor(piece) || 4;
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
            this._sendAuthorityRotate({ row: oldAnchorRow, col: oldAnchorCol }, targetDirection);
            return true;
        }
        
        const moveCost = this.getActionPointCost(piece);
        const currentActionPoints = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
        
        if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId) && currentActionPoints < moveCost) {
            return false;
        }
        
        const newAnchorRow=piece.row+rowDiff, newAnchorCol=piece.col+colDiff;
        const newOccupiedCells = this.game.elephantWarriorManager.calculateOccupiedCells(newAnchorRow, newAnchorCol, targetDirection);
        const currentOccupiedSet = new Set(
            (piece.occupiedCells || []).map(c => `${c.row},${c.col}`)
        );
        
        // 两格占位互斥（2026-12-22 规则对齐）：
        // 象兵在主游戏只有两种主动伤害：玩家/AI 主动的 3×3 近战践踏与 16 格远程攻击；
        // GAME_RULES 1.3 / 3.19 没有“移动撞人 16 伤 + 推链”（那是 RTS 引擎的机制）。
        // 任何其它存活单位站在锚点格或朝向格上时，象兵移动必须被阻止（不压住/不推走/不造成伤害），
        // 且要在扣 AP、计步、改 grid 之前返回。
        for (const cell of newOccupiedCells) {
            if (cell.row < 0 || cell.row >= this.game.gridSizeY ||
                cell.col < 0 || cell.col >= this.game.gridSizeX) {
                return false;
            }
            const cellKey = `${cell.row},${cell.col}`;
            if (currentOccupiedSet.has(cellKey)) continue;
            const cellContent = this.game.grid[cell.row]?.[cell.col];
            if (cellContent && cellContent !== piece && !cellContent.isDead) {
                return false;
            }
        }
        
        // 校验通过后才扣行动点
        if (!this.game.chargeForwardActive && !this.movedPieces.has(pieceId)) {
            this.game.playerManager.consumeActionPoints(
                this.game.playerManager.currentPlayerId,
                moveCost
            );
            this.movedPieces.add(pieceId);
        }
        
        this.game.elephantWarriorManager.clearGridCells(piece);
        
        piece.row = newAnchorRow;
        piece.col = newAnchorCol;
        piece.direction = targetDirection;
        piece.occupiedCells = newOccupiedCells;
        
        this.game.elephantWarriorManager.setGridCells(piece);
        this._sendAuthorityMove(oldAnchorRow, oldAnchorCol, piece.row, piece.col);
        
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
    
    /** @deprecated 主游戏象兵改为“目标占格被占即阻止移动”，不再推链；仅保留给旧调用/参考（RTS 有独立实现）。 */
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

        // 骑士：本回合首次移动后方向锁定，持有锁时拒绝任何改向
        // （在扣除 AP / 消耗移动次数 / 改朝向 / 发联机意图之前返回）。
        if (piece.type === 'knight' && this.game.knightManager &&
            !this.game.knightManager.canChangeDirection(piece, newDirection)) {
            return false;
        }
        
        const pieceId = piece.id;
        // 原地转向同样消耗一次移动次数：移动前先取矢型成员资格快照（下方成功后按一次移动记录）。
        const preMoveFormation = this.getArrowPreMoveFormation(piece);
        const currentMoves = this.getPieceMoves(pieceId);
        const maxMoves = this._getMoveSpeedFor(piece) || 3;
        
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
        // 转向后即使朝向矢型阵方向，只要转向之前不是合法成员或转向方向不符，仍算“非成员移动”；
        // 记一次移动（方向=转向后朝向），避免用 Ctrl+方向 原地转向绕过规则1/规则2。
        this.recordArrowMovement(piece, piece.direction, preMoveFormation);
        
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
        // 3.0 城墙/箭塔：强制位移/传送不参与“站在结构上/落在结构格”的交换逻辑，直接拒绝
        const fmForce = this.game.fortificationManager;
        if (fmForce && typeof fmForce.blocksForcedMove === 'function' && fmForce.blocksForcedMove(piece, toRow, toCol)) {
            return false;
        }
        
        if (toRow < 0 || toRow >= this.game.gridSizeY || toCol < 0 || toCol >= this.game.gridSizeX) {
            return false;
        }
        
        // 轻骑兵不能进入山脉格：强制位移（大力士投掷/冲击等）同样不允许把 cavalry 放到 mountain 上；
        // 返回 false 时调用方不移动/不播动画/不扣点（strongman_manager 已做落点预检兜底）。
        if (this.game.gridManager) {
            const targetCellData = this.game.gridManager.getCellData(toRow, toCol);
            if (this.isCavalryMountainBlocked(piece, targetCellData)) {
                return false;
            }
        }
        
        const targetPiece = this.game.grid[toRow][toCol];
        if (targetPiece !== null && !targetPiece?.isDead) {
            return false;
        }
        
        this.game.grid[toRow][toCol] = piece;
        this.game.grid[fromRow][fromCol] = null;
        
        piece.row = toRow;
        piece.col = toCol;
        
        // 强制位移只属于触发它的攻击/卡牌意图重放，绝不能把被推走的单位另发成它自己的 move。
        const sync = this.game.onlineSync;
        if (sync && typeof sync.suppressMoveIntents === 'function') {
            sync.suppressMoveIntents(() => this.slidePiece(fromRow, fromCol, toRow, toCol, piece));
        } else {
            this.slidePiece(fromRow, fromCol, toRow, toCol, piece);
        }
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
     * 通用「贴邻反击」入口 — 已停用（保留方法名，调用方/旧测试不会崩）。
     *
     * 规则依据：GAME_RULES / docs/游戏规则集 只把“回合外攻击”给了两种合法机制：
     *   1) 剑兵传统阵的迎击（SwordWarriorManager.checkAndExecuteOutOfTurnAttacks）；
     *   2) 长矛楔形阵的迎击（SpearmanManager.checkAndExecuteOutOfTurnAttacks）。
     * 其余兵种（弓手/弩手/象兵/法师/床弩/骑士/斧兵/破甲锥/盾兵……）都是**主动**单位：
     * 只能在当前行动方主动选择攻击、或 AI 回合正常行动时造成伤害。
     *
     * 旧实现会对每个敌方单位调用 isPositionInAttackRange / getAttackTargets，只要移动后的
     * 单位落在它的射程里就直接 executeAttack（并用 attackPower 绕过各兵种管理器，
     * 也不扣 AP/次数），导致：
     *   - 弓手（射程 12）对任何移动进射线上的敌人都“被动射击”；
     *   - 象兵把“移动到前方 3×3”的敌人当被动 8 点伤害目标（而非合法 16 伤近战/远程）；
     *   - 手动/远程单位一移动就莫名其妙掉血（公共 BUG 8bxg / cs9t 现场）。
     * 现已整体停用：移动后只保留 spear/sword 的专属迎击（见 movePiece / batchMovePieces 中
     * 紧随 checkForAttacks 的 checkAndExecuteOutOfTurnAttacks 调用）。
     *
     * @deprecated 仅保留兼容签名，不做任何伤害/朝向/标记。
     * @returns {boolean} 恒为 false（未触发任何反击）
     */
    _executeAdjacentCounterattacks(movedPiece) {
        return false;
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
