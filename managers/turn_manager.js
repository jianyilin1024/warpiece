/**
 * TurnManager - 回合管理器
 * 负责处理回合切换、回合开始/结束事件、状态重置等核心回合逻辑
 */
class TurnManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.mageHexagramTurnCount = {};
        this.roundNumber = 1;
        this.isDaytime = true;
        this.dayNightCycleLength = 24;
        this.dayStartRound = 1;
        this.dayEndRound = 14;
        this.forcedNightUntilRound = null;
        this.forcedDayUntilRound = null;
        this.goldIncome = 24;
    }
    
    /**
     * 结束当前回合
     * 执行回合切换的所有必要操作，包括：
     * - 清除选择状态
     * - 移除死亡单位
     * - 切换玩家
     * - 重置各种状态
     * - 处理阵型和卡牌
     */
    endTurn() {
        if (this.game.isPreparationPhase) {
            return;
        }
        
        const previousPlayer = this.game.playerManager.currentPlayerId;
        
        if (this.game.selectionManager) {
            this.game.selectionManager.clearSelection();
        }
        
        if (this.game.removeDeadUnits) {
            this.game.removeDeadUnits();
        }
        
        this.game.playerManager.switchPlayer();
        
        const nextPlayer = this.game.playerManager.currentPlayerId;
        
        // 录像录制
        if (this.game._recordAction) {
            this.game._recordAction('END_TURN', null, null, null);
        }
        
        eventBus.emit('turn:end', { 
            player: previousPlayer,
            nextPlayer: nextPlayer
        });
        
        eventBus.emit('turn:start', { 
            player: nextPlayer,
            previousPlayer: previousPlayer
        });
        
        if (!this.game.playerTurnsInCurrentFullRound) {
            this.game.playerTurnsInCurrentFullRound = new Set();
        }
        this.game.playerTurnsInCurrentFullRound.add(previousPlayer);
        
        const bothPlayersFinished = this.game.playerTurnsInCurrentFullRound.size >= 2;
        
        if (this.game.movementManager) {
            this.game.movementManager.resetPlayerMoveDistances(this.game.playerManager.currentPlayerId);
        }
        
        this.game.playerManager.resetPlayerTurn(this.game.playerManager.currentPlayerId);
        
        const previousPlayerData = this.game.playerManager.players[previousPlayer];
        
        let baseGoldIncome;
        const currentDay = Math.floor((this.roundNumber - 1) / 24) + 1;
        if (currentDay === 1) {
            baseGoldIncome = 16;
        } else if (currentDay === 2) {
            baseGoldIncome = 24;
        } else {
            baseGoldIncome = 32;
        }
        
        if (this.game.gameMode !== 'deployment') {
            const goldIncome = previousPlayerData && previousPlayerData.restAndRecoverTurns > 0 ? baseGoldIncome * 3 : baseGoldIncome;
            this.game.playerManager.addGold(previousPlayer, goldIncome);
        }
        
        if (this.game.structureManager) {
            this.game.structureManager.processTurnStart(this.game.playerManager.currentPlayerId);
            this.game.structureManager.processBaseUpgrade(this.game.playerManager.currentPlayerId);
        }
        
        this.centerMapOnPlayerBase(nextPlayer);
        
        this.resetAllManagersTurnUsage(previousPlayer, nextPlayer);
        
        this.resetAllPiecesAttackShieldFlag();
        
        if (bothPlayersFinished) {
            this.processStunnedStatus();
            this.game.fullRoundCounter = (this.game.fullRoundCounter || 0) + 1;
            this.game.playerTurnsInCurrentFullRound.clear();
            
            this.roundNumber++;
            this.game.playerManager.currentRoundId = this.roundNumber;
            
            this.updateDayNightCycle();
            
            const roundNumberEl = document.getElementById('round-number');
            if (roundNumberEl) {
                roundNumberEl.textContent = this.roundNumber;
            }
        }
        
        if (this.game.movementManager) {
            this.game.movementManager.resetTurnState();
        }
        
        this.game.hasDrawnCard = false;
        this.game.chargeForwardActive = false;
        
        if (this.game.cardManager) {
            if (this.game.cardManager.usingCard) {
                this.game.cardManager.cancelSelection();
            }
            if (this.game.cardManager.recruitMode) {
                this.game.cardManager.exitRecruitMode();
            }
        }
        
        if (this.game.actionManager && this.game.actionManager.recruitMode) {
            this.game.actionManager.exitRecruitMode();
        }
        
        if (this.game.detectFormationStatusForActionPoints) {
            this.game.detectFormationStatusForActionPoints();
        }
        
        if (this.game.detectFormationStatusAtTurnStart) {
            this.game.detectFormationStatusAtTurnStart();
        }
        
        if (this.game.updateAttackBoxVisibility) {
            this.game.updateAttackBoxVisibility();
        }
        
        if (this.game.cardManager) {
            this.game.cardManager.updateCardsDisplay();
        }
        
        this.checkMageHexagramForTemporaryCard(nextPlayer);
        
        if (this.game.actionManager) {
            this.game.actionManager.updateRecruitButton();
        }
        
        // 回合结束时检测胜负
        if (this.game.checkGameEnd) {
            this.game.checkGameEnd();
        }

        if (this.game.buildingManager) {
            this.game.buildingManager.updateBuildingPanel();
        }
        
        const currentPlayer = this.game.playerManager.players[this.game.playerManager.currentPlayerId];
        if (currentPlayer && currentPlayer.restAndRecoverTurns > 0) {
            currentPlayer.restAndRecoverTurns--;
        }
        
        if (this.game.throwerManager) {
            this.game.throwerManager.clearOnTurnEnd();
        }
        
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        if (this.game.checkForAttacks) {
            this.game.checkForAttacks();
        }
        
        setTimeout(() => {
            if (this.game.displayManager) {
                this.game.displayManager.updateAttackBoxVisibility();
            }
        }, 0);
        
        if (this.game.displayManager) {
            this.game.displayManager.updateGameInfo();
            this.game.displayManager.updatePersistentDisplay();
        }

        // AI回合处理：把「这条 AI 行动是为谁排的」记下来，执行时校验，别让排队期间的玩家操作把归属改掉
        if (this._isAITurn(nextPlayer)) {
            const scheduledPlayer = nextPlayer;
            this._aiTurnTimer = setTimeout(() => {
                this._aiTurnTimer = null;
                this._executeAITurn(scheduledPlayer);
            }, 1000);
        }

        if (this.game.isOnlineMode && !this.game.authorityMode && this.game.onlineBattle && this.game.onlineBattle.connected) {
            setTimeout(() => {
                const saveData = this.game.saveManager.createSaveData('online_sync');
                this.game.onlineBattle.syncGameState(saveData);
            }, 100);
        }
    }

    /**
     * 检查是否是AI回合
     * @param {number} playerId - 玩家ID
     * @returns {boolean} 是否是AI回合
     */
    _isAITurn(playerId) {
        // ★ AI vs AI 模式：两个玩家都是 AI
        if (this.game.aiVersusAi) return true;

        // 优先从 game 对象状态读取（更可靠）
        if (this.game.gameModeType === 'ai' || this.game.aiPlayerId) {
            const gameMode = this.game.gameModeType;
            const aiPlayer = this.game.aiPlayerId;
            if (gameMode === 'ai' && aiPlayer) return playerId === aiPlayer;
        }

        // 降级到 sessionStorage（用于页面间传递）
        const gameMode = sessionStorage.getItem('game_mode');
        if (gameMode === 'ai_vs_ai') return true;
        if (gameMode !== 'ai') return false;
        const aiPlayer = parseInt(sessionStorage.getItem('ai_player') || '2');
        return playerId === aiPlayer;
    }

    /**
     * 执行AI回合
     * @param {number} [scheduledPlayer] 排队时属于哪个玩家；与当前玩家不一致就放弃（防止 AI 接管玩家单位）
     */
    async _executeAITurn(scheduledPlayer) {
        const currentAtEntry = this.game.playerManager.currentPlayerId;
        const playerId = (scheduledPlayer === 1 || scheduledPlayer === 2) ? scheduledPlayer : currentAtEntry;
        // 排队（endTurn 里的 1 秒定时器）到真正执行之间，玩家可能又点了滑轨/被同步改过当前玩家：
        // 此时若照旧按“当前玩家”跑 AI，AI 会开始指挥玩家方单位，表现为「AI 互相对战」
        if (currentAtEntry !== playerId) return;

        // AI 回合：将投降按钮变为加速按钮
        if (this.game.setupAIAccelerateButton) {
            this.game.setupAIAccelerateButton();
        }

        // ★ AI 每个单位每回合最多攻击一次：Python/legacy 两条路径共用这个集合
        this.game.aiAttackedUnits = new Set();
        this.game.aiAttackLog = [];
        
        // 尝试使用 Python AI 桥接
        const usePythonAI = true;
        if (usePythonAI && typeof this.game._collectAIBridgeState === 'function' && typeof this.game._requestAIAction === 'function') {
            await this._executePythonAITurn(playerId);
        } else {
            await this._executeLegacyAITurn(playerId);
        }

        // 兜底：AI 象兵贴到敌人身边后，Python 计划有时只给远程目标或直接跳过攻击；
        // 这里对“相邻敌人”统一执行一次践踏，保证不会出现“敌人在面前却不冲锋”。
        await this._executeElephantStomps(playerId);

        // AI 执行期间玩家如果抢回回合（或对局状态变化），不要再自动 endTurn，否则会多翻一次回合
        if (this.game.playerManager.currentPlayerId !== playerId) return;
        
        // AI回合结束后自动结束回合
        if (this.game.restoreSurrenderButton) {
            this.game.restoreSurrenderButton();
        }
        // 加速时缩短回合结束延迟到 100ms
        const endDelay = this.game.aiAccelerated ? 100 : 1000;
        setTimeout(() => {
            // (log removed));
            this.endTurn();
        }, endDelay);
    }
    
    /**
     * 格式化AI动作的调试信息
     * @param {string} actionType - 动作类型 (MOVE/ATTACK/DEPLOY)
     * @param {Object} piece - 单位对象
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @param {Object} [targetPiece] - 攻击目标单位
     */
    _logAIAction(actionType, piece, targetRow, targetCol, targetPiece) {
        if (!piece) return;
        const typeName = piece.type || 'unknown';
        const pieceId = piece.id || piece.uid || '?';
        const fromPos = `(${piece.row},${piece.col})`;
        const toPos = `(${targetRow},${targetCol})`;
        const player = piece.player;

        // 阵型信息
        let formationStr = '无阵型';
        if (piece.formations && piece.formations.size > 0) {
            const forms = [];
            for (const [fid, ftype] of piece.formations) {
                forms.push(`${ftype}[${fid}]`);
            }
            formationStr = forms.join(', ');
        }

        if (actionType === 'ATTACK' && targetPiece) {
            const targetType = targetPiece.type || 'unknown';
            const targetHp = targetPiece.health || 0;
            console.log(
                `[AI调试] P${player} ${typeName}#${pieceId} ${fromPos} ` +
                `→ 攻击 ${targetType} ${toPos} (HP:${targetHp}) ` +
                `| 阵型: ${formationStr}`
            );
        } else if (actionType === 'MOVE') {
            console.log(
                `[AI调试] P${player} ${typeName}#${pieceId} ${fromPos} ` +
                `→ 移动到 ${toPos} | 阵型: ${formationStr}`
            );
        }
    }
    
    /** AI 象兵践踏：找前方 3×3 内的敌人，原地转向后攻击（头部格必须为空） */
    async _executeElephantStomps(playerId) {
        const g = this.game;
        if (!g || !g.keyboardHandler || !g.playerManager || !g.playerManager.players) return;
        const own = g.playerManager.players[playerId];
        const enemyId = playerId === 1 ? 2 : 1;
        const enemy = g.playerManager.players[enemyId];
        if (!own || !enemy) return;
        const elephants = (own.units || []).filter(u => u.type === 'elephant_warrior' && !u.isDead);
        const enemies = (enemy.units || []).filter(u => !u.isDead);
        for (const piece of elephants) {
            if (g.aiAttackedUnits && g.aiAttackedUnits.has(piece.id)) continue;
            // 头部格在锚点前方 1 格；践踏中心在其前方 2 格，3×3 范围可覆盖横向 ±1。
            const targets = enemies.filter(e => {
                const dr = e.row - piece.row, dc = e.col - piece.col;
                return (Math.abs(dr) === 2 && Math.abs(dc) <= 1) ||
                    (Math.abs(dc) === 2 && Math.abs(dr) <= 1);
            });
            if (!targets.length) continue;
            targets.sort((a, b) =>
                (Math.abs(a.row - piece.row) + Math.abs(a.col - piece.col)) -
                (Math.abs(b.row - piece.row) + Math.abs(b.col - piece.col)));
            const target = targets[0];
            const dr = target.row - piece.row, dc = target.col - piece.col;
            const dir = Math.abs(dr) >= Math.abs(dc) ? (dr > 0 ? 'down' : 'up') : (dc > 0 ? 'right' : 'left');
            if (g.movementManager && typeof g.movementManager.updatePieceDirection === 'function') {
                g.movementManager.updatePieceDirection(piece, dc, dr, piece.row, piece.col);
            }
            if (piece.direction !== dir) continue; // 头部格被挡住，本轮无法转向
            const attacked = g.keyboardHandler.executeUnitAttack(piece);
            if (attacked) {
                if (g.aiAttackedUnits) g.aiAttackedUnits.add(piece.id);
                if (g.aiAttackLog) {
                    g.aiAttackLog.push({
                        unitId: piece.id, type: piece.type,
                        mode: piece.lastElephantAttackType || 'melee',
                        targetRow: target.row, targetCol: target.col,
                        at: new Date().toISOString()
                    });
                }
                if (typeof g.checkAndHandleDeath === 'function') g.checkAndHandleDeath(target.row, target.col);
            }
            await new Promise(resolve => setTimeout(resolve, 60));
        }
    }

    async _executePythonAITurn(playerId) {
        // (log removed));
        try {
            const maxActions = 50;
            for (let i = 0; i < maxActions; i++) {
                // 每轮都确认「还是这个 AI 的回合」，否则立刻停手（AI 不能替玩家下命令）
                if (this.game.playerManager.currentPlayerId !== playerId) break;
                const stateData = await this.game._collectAIBridgeState(playerId);
                const action = await this.game._requestAIAction(stateData);
                if (!action) break;
                
                const { action_type, unit_id, target_row, target_col, deploy_type } = action;
                if (action_type === 'END_TURN' || action_type === 'NOOP') break;
                
                // 查找单位
                let piece = null;
                let fromRow = -1, fromCol = -1;
                if (unit_id) {
                    for (let r = 0; r < this.game.gridSizeY && !piece; r++) {
                        for (let c = 0; c < this.game.gridSizeX && !piece; c++) {
                            const p = this.game.grid[r][c];
                            if (p && (p.id === unit_id || p.uid === unit_id) && !p.isDead) {
                                piece = p;
                                fromRow = r; fromCol = c;
                            }
                        }
                    }
                }
                // 只允许操作自己（AI）的单位，避免桥返回歧义时把玩家单位走掉
                if (piece && piece.player !== playerId) piece = null;
                
                if (action_type === 'MOVE' && piece) {
                    // 使用移动管理器单步移动
                    if (this.game.movementManager && fromRow >= 0 && fromCol >= 0) {
                        this._logAIAction('MOVE', piece, target_row, target_col);
                        this.game.movementManager.movePiece(fromRow, fromCol, target_row, target_col);
                        
                        // 加速时跳过动画延迟
                        if (!this.game.aiAccelerated) {
                            const spd = this.game.aiSpeedMultiplier || 1;
                            await new Promise(r => setTimeout(r, 200 * spd));
                        }
                    }
                } else if (action_type === 'ATTACK' && piece && target_row >= 0) {
                    // 每个 AI 单位每回合最多攻击一次
                    if (this.game.aiAttackedUnits && this.game.aiAttackedUnits.has(piece.id)) {
                        continue;
                    }
                    // 触发攻击
                    const target = this.game.grid[target_row][target_col];
                    if (target && !target.isDead && target.player !== piece.player) {
                        // 调试：记录AI攻击信息
                        this._logAIAction('ATTACK', piece, target_row, target_col, target);
                        
                        // 更新单位方向指向目标
                        const dr = target_row - fromRow;
                        const dc = target_col - fromCol;
                        if (this.game.movementManager) {
                            this.game.movementManager.updatePieceDirection(piece, dc, dr, fromRow, fromCol);
                        }
                        
                        // ★ 与人类玩家一致：走 keyboardHandler.executeUnitAttack，
                        // 由兵种管理器判定射程/方向/冷却/攻击次数；象兵不会再用通用伤害绕过规则。
                        let attacked = false;
                        if (this.game.keyboardHandler && typeof this.game.keyboardHandler.executeUnitAttack === 'function') {
                            attacked = this.game.keyboardHandler.executeUnitAttack(piece);
                        }
                        // 有专属兵种管理器的单位（尤其象兵）必须由管理器判定；
                        // 管理器返回 false 表示当前不能攻击，不能再用通用伤害兜底（否则会绕过践踏/射程/次数规则）。
                        const dedicatedAttackTypes = new Set([
                            'archer', 'crossbowman', 'cavalry', 'ballista', 'elephant_warrior',
                            'mage', 'healer', 'thrower', 'strongman', 'spearman', 'sword_warrior',
                            'axe_warrior', 'armor_destroyer', 'knight', 'knight_apprentice', 'shield_bearer'
                        ]);
                        if (!attacked && !dedicatedAttackTypes.has(piece.type) &&
                            this.game.attackManager && typeof this.game.attackManager.executeAttack === 'function') {
                            // 降级兜底：只在管理器不支持时使用
                            this.game.attackManager.executeAttack(piece, [{ row: target_row, col: target_col }], {
                                baseDamage: piece.attackPower || piece.damage || 6,
                                isRangedAttack: piece.attackRange > 1 || false,
                                axeWarriorAttack: piece.type === 'axe_warrior'
                            });
                            this.game.checkAndHandleDeath(target_row, target_col);
                            attacked = true;
                        }
                        if (attacked) {
                            this.game.aiAttackedUnits.add(piece.id);
                            if (this.game.aiAttackLog) this.game.aiAttackLog.push({ unitId: piece.id, type: piece.type, mode: piece.lastElephantAttackType || null, targetRow: target_row, targetCol: target_col, at: new Date().toISOString() });
                            // 雾战中 AI 从视野外开火时短暂暴露攻击者，避免玩家只看到掉血却找不到敌人
                            if (this.game.fogOfWarManager && this.game.fogOfWarManager.revealTemporarily) {
                                this.game.fogOfWarManager.revealTemporarily(piece.row, piece.col, 2200);
                            }
                            this.game.checkAndHandleDeath(target_row, target_col);
                        }
                        
                        // 记录回放
                        if (attacked && this.game._recordAction) {
                            this.game._recordAction('ATTACK', unit_id, target_row, target_col);
                        }
                        // 加速时跳过动画延迟
                        if (!this.game.aiAccelerated) {
                            const spd = this.game.aiSpeedMultiplier || 1;
                            await new Promise(r => setTimeout(r, 300 * spd));
                        }
                        
                        // AI 攻击后检测胜负
                        if (attacked && this.game.checkGameEnd) {
                            this.game.checkGameEnd();
                        }
                    }
                } else if (action_type === 'DEPLOY' && target_row >= 0 && deploy_type) {
                    if (typeof this.game.placePiece === 'function') {
                        const placed = this.game.placePiece(target_row, target_col, playerId, deploy_type);
                        if (placed && this.game._recordAction) {
                            this.game._recordAction('DEPLOY', null, target_row, target_col, deploy_type);
                        }
                        if (!this.game.aiAccelerated) {
                            const spd = this.game.aiSpeedMultiplier || 1;
                            await new Promise(r => setTimeout(r, 100 * spd));
                        }
                    }
                }
            }
            // ★ 阵型攻击检测（Python AI 路径也需要）
            if (this.game.battleManager && typeof this.game.battleManager.checkForAttacks === 'function') {
                this.game.battleManager.checkForAttacks();
            } else if (this.game.formationManager) {
                this.game.formationManager.checkAllFormations(playerId);
            }
        } catch (error) {
            console.error('[AI] Python AI 桥接出错:', error);
        }
    }
    
    async _executeLegacyAITurn(playerId) {
        try {
            // 阶段1: 移动单位（移动中会触发各单位管理器的攻击API）
            if (this.game.aiMovementManager) {
                await this.game.aiMovementManager.executeAIMoves();
            }
            
            // 阶段2: 触发全面攻击检测（阵型攻击由 formationManager 自动完成）
            if (this.game.battleManager && typeof this.game.battleManager.checkForAttacks === 'function') {
                this.game.battleManager.checkForAttacks();
            } else if (this.game.formationManager) {
                this.game.formationManager.checkAllFormations(playerId);
            }
        } catch (error) {
            console.error('[AI] 执行AI回合时出错:', error);
        }
    }
    
    /**
     * 重置所有管理器的回合使用状态
     * @param {number} previousPlayer - 上一个玩家ID
     * @param {number} nextPlayer - 下一个玩家ID
     */
    resetAllManagersTurnUsage(previousPlayer, nextPlayer) {
        // 统一按管理器注册表重置，避免每加一个管理器都要改这里（漏掉 attackManager 曾导致
        // 阵型攻击记录永不清理：同一格全局限一次伤害）
        const registry = (typeof window !== 'undefined' && window.MANAGER_CONFIG)
            ? window.MANAGER_CONFIG.managers
            : [];
        for (const entry of registry) {
            const mgr = this.game[entry.name];
            if (mgr && typeof mgr.resetTurnUsage === 'function') {
                mgr.resetTurnUsage(nextPlayer);
            }
        }

        // 阵型对象：管理器门禁清空后重建注册表，readonly 的 attackUsedThisTurn 一并归零
        if (this.game.formationManager && typeof this.game.formationManager.refreshRegistry === 'function') {
            this.game.formationManager.refreshRegistry();
        }
        
        if (this.game.knightManager) {
            for (let row = 0; row < this.game.gridSizeY; row++) {
                for (let col = 0; col < this.game.gridSizeX; col++) {
                    const piece = this.game.grid[row][col];
                    if (piece && piece.type === 'knight') {
                        if (piece.player === this.game.playerManager.currentPlayerId) {
                            this.game.knightManager.resetMoveDirection(piece.id);
                        } else {
                            this.game.knightManager.setFirstAttackImmunity(piece.id, true);
                        }
                    }
                }
            }
        }
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece) {
                    if (this.game.playerManager && piece.player === nextPlayer) {
                        if (piece.id && this.game.playerManager.attackedUnits) {
                            this.game.playerManager.attackedUnits.delete(piece.id);
                        }
                    }
                    
                    if (piece.type === 'ballista') {
                        piece.ballistaHasAttackedThisTurn = false;
                        piece.ballistaHasMovedThisTurn = false;
                    }
                    
                    piece.attackedShieldThisTurn = false;
                    // 反击标记：此前只会被置为 true、从不复位，导致每个单位全局只能反击一次
                    piece.hasAttacked = false;
                    
                    if (piece.player === nextPlayer) {
                        piece.movesThisTurn = 0;
                    }
                }
            }
        }
    }
    
    /**
     * 重置所有单位的攻击护盾标志
     */
    resetAllPiecesAttackShieldFlag() {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece) {
                    piece.attackedShieldThisTurn = false;
                }
            }
        }
    }
    
    /**
     * 检查魔法师六芒星阵型并给予临时卡牌
     * 每3回合给予一张临时「光武附体」卡牌
     * @param {number} player - 玩家ID
     */
    checkMageHexagramForTemporaryCard(player) {
        const hexagramPositions = this.findMageHexagrams(player);
        
        if (hexagramPositions.length > 0) {
            if (!this.mageHexagramTurnCount[player]) {
                this.mageHexagramTurnCount[player] = 0;
            }
            
            this.mageHexagramTurnCount[player]++;
            
            if (this.mageHexagramTurnCount[player] >= 3) {
                this.mageHexagramTurnCount[player] = 0;
                
                this.addTemporaryLightPossessionCard(player);
            }
        } else {
            this.mageHexagramTurnCount[player] = 0;
        }
    }
    
    /**
     * 查找指定玩家的魔法师六芒星阵型
     * @param {number} player - 玩家ID
     * @returns {Array} 找到的六芒星阵型列表
     */
    findMageHexagrams(player) {
        const hexagrams = [];
        
        for (let startRow = 0; startRow <= this.game.gridSizeY - 5; startRow++) {
            for (let startCol = 0; startCol <= this.game.gridSizeX - 5; startCol++) {
                const result = this.checkMageHexagramFormation(startRow, startCol, player);
                if (result) {
                    hexagrams.push(result);
                }
            }
        }
        
        return hexagrams;
    }
    
    /**
     * 检查指定位置是否存在魔法师六芒星阵型
     * @param {number} startRow - 起始行
     * @param {number} startCol - 起始列
     * @param {number} player - 玩家ID
     * @returns {Object|null} 阵型信息或null
     */
    checkMageHexagramFormation(startRow, startCol, player) {
        if (startRow + 4 >= this.game.gridSizeY || startCol + 4 >= this.game.gridSizeX) {
            return null;
        }
        
        const hexagramRotations = [
            [
                { relRow: 0, relCol: 1 },
                { relRow: 0, relCol: 3 },
                { relRow: 4, relCol: 1 },
                { relRow: 4, relCol: 3 },
                { relRow: 2, relCol: 0 },
                { relRow: 2, relCol: 4 }
            ],
            [
                { relRow: 1, relCol: 4 },
                { relRow: 3, relCol: 4 },
                { relRow: 1, relCol: 0 },
                { relRow: 3, relCol: 0 },
                { relRow: 0, relCol: 2 },
                { relRow: 4, relCol: 2 }
            ]
        ];
        
        for (const rotation of hexagramRotations) {
            const positionsWithUnits = [];
            let hasEmptyPosition = false;
            let allMages = true;
            let correctPlayer = true;
            
            for (const pos of rotation) {
                const row = startRow + pos.relRow;
                const col = startCol + pos.relCol;
                const piece = this.game.grid[row][col];
                
                if (!piece || piece.isDead) {
                    hasEmptyPosition = true;
                    break;
                }
                
                if (piece.type !== 'mage') {
                    allMages = false;
                    break;
                }
                
                if (piece.player !== player) {
                    correctPlayer = false;
                    break;
                }
                
                positionsWithUnits.push({ row, col, piece });
            }
            
            if (!hasEmptyPosition && allMages && correctPlayer) {
                return {
                    startRow,
                    startCol,
                    player,
                    units: positionsWithUnits
                };
            }
        }
        
        return null;
    }
    
    /**
     * 添加临时「光武附体」卡牌到玩家手牌
     * @param {number} player - 玩家ID
     */
    addTemporaryLightPossessionCard(player) {
        if (!this.game.cardManager) return;
        
        const cardTypes = this.game.cardManager.cardTypes;
        // 稳定 id：快照只存 id，恢复端构造时已常驻注册 light_possession_temp；
        // 旧实现用 Date.now() 动态 id，读档/权威快照后 cardTypes 里不存在该卡，显示与出牌都会失败。
        const tempCardId = 'light_possession_temp';
        if (!cardTypes[tempCardId]) {
            const tempCard = new LightPossessionCard();
            tempCard.setTemporary(true);
            tempCard.id = tempCardId;
            cardTypes[tempCardId] = tempCard;
        } else {
            cardTypes[tempCardId].setTemporary(true);
        }
        
        if (!this.game.cardManager.temporaryCards[player]) {
            this.game.cardManager.temporaryCards[player] = [];
        }
        this.game.cardManager.temporaryCards[player].push(tempCardId);
        
        this.game.cardManager.updateCardsDisplay();
        
        this.game.displayManager.showMessage('魔法师六芒星凝聚力量，获得临时卡牌「光武附体」！');
    }
    
    /**
     * 处理眩晕状态
     * 在完整回合结束时处理所有单位的眩晕状态
     */
    processStunnedStatus() {
        if (!this.game.statusManager || !this.game.displayManager) return;

        const pieces = this.game.unitRegistry ? this.game.unitRegistry.getAll() : this.game.pieces;
        const sm = this.game.statusManager;
        const dm = this.game.displayManager;
        const hbc = this.game.healthBarController;
        const ST = StatusManager.STATUS_TYPES;

        let anyUpdated = false;
        for (let i = 0, len = pieces.length; i < len; i++) {
            const piece = pieces[i];
            if (!piece || piece.isDead) continue;

            let statusProcessed = false;

            if (sm.hasStatus(piece, ST.STUNNED)) {
                sm.processStunnedOnTurnEnd(piece);
                statusProcessed = true;
            }

            if (sm.hasStatus(piece, ST.POISONED)) {
                sm.processPoisonedOnTurnEnd(piece);
                statusProcessed = true;
            }

            if (sm.hasStatus(piece, ST.BURNING)) {
                sm.processBurningOnTurnEnd(piece);
                statusProcessed = true;
            }

            // ★ DOT 后检查死亡（中毒/灼烧可能杀死单位）
            if (piece.health !== undefined && piece.health <= 0 && !piece.isDead) {
                this.game.handleUnitDeath(piece);
                continue; // 单位已死，跳过剩余处理
            }

            if (sm.hasStatus(piece, ST.CURSE)) {
                sm.transformCurse(piece);
                statusProcessed = true;
            }

            // ★ 七宗罪（点数标记型）回合自动减 1
            const sins = [
                ST.ARROGANT, ST.JEALOUS, ST.GREEDY, ST.GLUTTONOUS,
                ST.LUSTFUL, ST.LAZY, ST.ANGRY, ST.COWARDLY
            ];
            for (const sin of sins) {
                if (sm.hasStatus(piece, sin)) {
                    const val = sm.getStatusValue(piece, sin);
                    if (val !== null && val > 1) {
                        sm.addStatus(piece, sin, val - 1);
                    } else {
                        sm.removeStatus(piece, sin);
                    }
                    statusProcessed = true;
                }
            }

            if (statusProcessed) {
                dm.updateUnitInfo(piece);
                anyUpdated = true;
            }
        }

        if (anyUpdated && hbc.updateAllHealthBars) {
            hbc.updateAllHealthBars();
        }
    }
    
    updateDayNightCycle() {
        const wasDaytime = this.isDaytime;
        
        // “持续到本日结束”包含 currentCycleEnd 当回合（旧 < 判断会让第 24 回合提前恢复自然昼夜）
        if (this.forcedNightUntilRound && this.roundNumber <= this.forcedNightUntilRound) {
            this.isDaytime = false;
        } else if (this.forcedDayUntilRound && this.roundNumber <= this.forcedDayUntilRound) {
            this.isDaytime = true;
        } else {
            if (this.forcedNightUntilRound && this.roundNumber > this.forcedNightUntilRound) {
                this.forcedNightUntilRound = null;
            }
            if (this.forcedDayUntilRound && this.roundNumber > this.forcedDayUntilRound) {
                this.forcedDayUntilRound = null;
            }
            
            const currentRoundInCycle = ((this.roundNumber - 1) % this.dayNightCycleLength) + 1;
            
            if (currentRoundInCycle >= this.dayStartRound && currentRoundInCycle <= this.dayEndRound) {
                this.isDaytime = true;
            } else {
                this.isDaytime = false;
            }
        }
        
        if (this.isDaytime !== wasDaytime && this.game.displayManager) {
            const message = this.isDaytime ? '天亮了！所有单位视野+3' : '夜幕降临...';
            this.game.displayManager.showMessage(message);
        }
    }
    
    centerMapOnPlayerBase(player) {
        // 在线模式：每个客户端始终对准“自己”的半场/大营（P2 不再被切到左半边 P1 基地）
        const targetPlayer = (this.game.isOnlineMode && this.game.onlinePlayerId)
            ? (Number(this.game.onlinePlayerId) === 2 ? 2 : 1)
            : (Number(player) === 2 ? 2 : 1);
        // 优先走统一 mapTransform 镜头实现（在线 P2 也能正确居中己方半场）
        if (this.game.mapWindowManager && typeof this.game.mapWindowManager.centerOnPlayerBase === 'function') {
            if (this.game.mapWindowManager.centerOnPlayerBase(targetPlayer)) return;
        }
        const base = this.game.structureManager.getBase(targetPlayer);
        if (!base) return;
        
        const mapContainer = document.getElementById('map-container');
        const gameContainer = document.getElementById('game-container');
        if (!mapContainer || !gameContainer) return;
        
        const cellSize = 30;
        const gap = 2;
        const cellTotalSize = cellSize + gap;
        
        const baseCenterX = base.centerCol * cellTotalSize + cellTotalSize / 2;
        const baseCenterY = base.centerRow * cellTotalSize + cellTotalSize / 2;
        
        const containerWidth = gameContainer.offsetWidth;
        const containerHeight = gameContainer.offsetHeight;
        
        const scrollX = baseCenterX - containerWidth / 2;
        const scrollY = baseCenterY - containerHeight / 2;
        
        mapContainer.style.transform = `translate(${-scrollX}px, ${-scrollY}px)`;
    }
    
    getSaveData() {
        return {
            roundNumber: this.roundNumber,
            isDaytime: this.isDaytime,
            forcedNightUntilRound: this.forcedNightUntilRound,
            forcedDayUntilRound: this.forcedDayUntilRound
        };
    }
    
    applySaveData(data) {
        if (data.roundNumber !== undefined) {
            this.roundNumber = data.roundNumber;
            this.game.playerManager.currentRoundId = this.roundNumber;
        }
        if (data.isDaytime !== undefined) {
            this.isDaytime = data.isDaytime;
        }
        if (data.forcedNightUntilRound !== undefined) {
            this.forcedNightUntilRound = data.forcedNightUntilRound;
        }
        if (data.forcedDayUntilRound !== undefined) {
            this.forcedDayUntilRound = data.forcedDayUntilRound;
        }
    }
    
    /**
     * 生成攻击记录的键
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {string} attackBoxKey - 攻击盒键
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @param {string} unitType - 单位类型（可选）
     * @returns {string} 攻击记录键
     */
    getAttackRecordKey(attackingPlayer, attackBoxKey, targetRow, targetCol, unitType = null) {
        return `${attackingPlayer}-${attackBoxKey}-${targetRow},${targetCol}`;
    }
    
    /**
     * 检查是否已攻击过指定目标
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {string} attackBoxKey - 攻击盒键
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @returns {boolean} 是否已攻击
     */
    hasAttacked(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        return this.game.playerManager.hasAttacked(attackingPlayer, attackBoxKey, targetRow, targetCol);
    }
    
    /**
     * 记录攻击
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {string} attackBoxKey - 攻击盒键
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     */
    recordAttack(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        this.game.playerManager.recordAttack(attackingPlayer, attackBoxKey, targetRow, targetCol);
    }
}

window.TurnManager = TurnManager;
