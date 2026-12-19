/**
 * PlayerManager - 玩家管理器
 * 负责管理玩家状态、行动点、金币资源以及攻击记录等
 */
class PlayerManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.players = {
            1: { id: 1, actionPoints: 8, gold: 32, trainingPoints: 0, units: [] },
            2: { id: 2, actionPoints: 0, gold: 32, trainingPoints: 0, units: [] }
        };
        this.currentPlayerId = 1;
        this.attackRecords = new Map();
        this.lastPlayer = 1;
        this.currentRoundId = 1;
        this.attackedUnits = new Set();
        this.strongCivilianAttackRecords = new Map();
        this.damageRecords = new Map();
        this.formationGroups = new Map();
        
        this.updatePlayerUI();
    }

    /**
     * 获取当前玩家对象
     * @returns {Object} 当前玩家对象
     */
    getCurrentPlayer() {
        return this.players[this.currentPlayerId];
    }

    /**
     * 获取对手玩家对象
     * @returns {Object} 对手玩家对象
     */
    getOpponentPlayer() {
        return this.currentPlayerId === 1 ? this.players[2] : this.players[1];
    }

    /**
     * 切换当前玩家
     * @returns {number} 上一个玩家ID
     */
    switchPlayer() {
        const previousPlayer = this.currentPlayerId;
        this.currentPlayerId = this.currentPlayerId === 1 ? 2 : 1;
        
        this.lastPlayer = previousPlayer;
        
        this.clearAttackedUnits();
        
        this.updatePlayerUI();
        
        return previousPlayer;
    }

    /**
     * 更新玩家UI显示
     * 更新滑轨小球位置、抽卡按钮颜色、回合计数器等
     */
    updatePlayerUI() {
        const sliderBall = document.getElementById('slider-ball');
        if (sliderBall) {
            sliderBall.className = `slider-ball player${this.currentPlayerId}-turn`;
            sliderBall.style.left = this.currentPlayerId === 1 ? '0%' : '100%';
        }
        
        const cardDeck = document.getElementById('draw-card');
        if (cardDeck) {
            cardDeck.className = `card-deck player${this.currentPlayerId}`;
        }
        
        const roundNumber = document.getElementById('round-number');
        if (roundNumber) {
            roundNumber.textContent = this.currentRoundId || 1;
        }
    }

    /**
     * 获取玩家行动点
     * @param {number} playerId - 玩家ID
     * @returns {number} 行动点数量
     */
    getActionPoints(playerId) {
        return this.players[playerId].actionPoints;
    }
    
    /**
     * 获取玩家行动点显示值（整数部分）
     * @param {number} playerId - 玩家ID
     * @returns {number} 行动点整数部分
     */
    getActionPointsDisplay(playerId) {
        return Math.floor(this.players[playerId].actionPoints);
    }

    /**
     * 设置玩家行动点
     * @param {number} playerId - 玩家ID
     * @param {number} points - 行动点数量
     */
    setActionPoints(playerId, points) {
        this.players[playerId].actionPoints = points;
        
        if (this.game && this.game.updateRecruitButton) {
            this.game.updateRecruitButton();
        }
    }

    /**
     * 消耗玩家行动点
     * @param {number} playerId - 玩家ID
     * @param {number} amount - 消耗数量
     * @returns {boolean} 是否消耗成功
     */
    consumeActionPoints(playerId, amount) {
        const currentPoints = this.players[playerId].actionPoints;
        if (currentPoints < amount) {
            return false;
        }
        this.players[playerId].actionPoints = currentPoints - amount;
        
        if (this.game && this.game.updateRecruitButton) {
            this.game.updateRecruitButton();
        }
        return true;
    }

    refundActionPoints(playerId, amount) {
        this.players[playerId].actionPoints += amount;
        
        if (this.game && this.game.updateRecruitButton) {
            this.game.updateRecruitButton();
        }
    }

    /**
     * 获取玩家金币
     * @param {number} playerId - 玩家ID
     * @returns {number} 金币数量
     */
    getGold(playerId) {
        return this.players[playerId].gold;
    }

    /**
     * 设置玩家金币
     * @param {number} playerId - 玩家ID
     * @param {number} amount - 金币数量
     */
    setGold(playerId, amount) {
        this.players[playerId].gold = amount;
    }

    /**
     * 增加玩家金币
     * @param {number} playerId - 玩家ID
     * @param {number} amount - 增加数量
     */
    addGold(playerId, amount) {
        this.players[playerId].gold += amount;
    }

    /**
     * 消耗玩家金币
     * @param {number} playerId - 玩家ID
     * @param {number} amount - 消耗数量
     * @returns {boolean} 是否消耗成功
     */
    consumeGold(playerId, amount) {
        if (this.players[playerId].gold < amount) {
            return false;
        }
        this.players[playerId].gold -= amount;
        return true;
    }

    /**
     * 获取玩家训练点
     * @param {number} playerId - 玩家ID
     * @returns {number} 训练点数量
     */
    getTrainingPoints(playerId) {
        return this.players[playerId].trainingPoints;
    }

    /**
     * 设置玩家训练点
     * @param {number} playerId - 玩家ID
     * @param {number} points - 训练点数量
     */
    setTrainingPoints(playerId, points) {
        this.players[playerId].trainingPoints = points;
    }

    /**
     * 增加玩家训练点
     * @param {number} playerId - 玩家ID
     * @param {number} amount - 增加数量
     */
    addTrainingPoints(playerId, amount) {
        this.players[playerId].trainingPoints += amount;
    }

    /**
     * 消耗玩家训练点
     * @param {number} playerId - 玩家ID
     * @param {number} amount - 消耗数量
     * @returns {boolean} 是否消耗成功
     */
    consumeTrainingPoints(playerId, amount) {
        if (this.players[playerId].trainingPoints < amount) {
            return false;
        }
        this.players[playerId].trainingPoints -= amount;
        return true;
    }

    /**
     * 获取玩家单位数量
     * @param {number} playerId - 玩家ID
     * @returns {number} 单位数量
     */
    getPlayerUnitCount(playerId) {
        let count = 0;
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.player === playerId) {
                    count++;
                }
            }
        }
        return count;
    }

    /**
     * 生成攻击记录键值
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {string} attackBoxKey - 攻击盒键
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @returns {string} 攻击记录键
     */
    getAttackRecordKey(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        return `${attackingPlayer}-${attackBoxKey}-${targetRow},${targetCol}`;
    }

    /**
     * 检查是否已经攻击过指定目标
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {string} attackBoxKey - 攻击盒键
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @returns {boolean} 是否已攻击
     */
    hasAttacked(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        const recordKey = this.getAttackRecordKey(attackingPlayer, attackBoxKey, targetRow, targetCol);
        const record = this.attackRecords.get(recordKey);
        if (!record) return false;
        
        return record.roundId === this.currentRoundId;
    }

    /**
     * 记录攻击
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {string} attackBoxKey - 攻击盒键
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     */
    recordAttack(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        const recordKey = this.getAttackRecordKey(attackingPlayer, attackBoxKey, targetRow, targetCol);
        this.attackRecords.set(recordKey, {
            roundId: this.currentRoundId,
            timestamp: Date.now()
        });
    }

    /**
     * 重置玩家回合状态
     * 根据基地等级计算行动点上限和增量
     * @param {number} playerId - 玩家ID
     */
    resetPlayerTurn(playerId) {
        const player = this.players[playerId];
        let actionPointLimit = this.game.actionPointLimit || 16;
        let actionPointIncrement = 8;
        
        // 第二天起行动点上限 ×2，增量也 ×2
        const roundNum = this.game.turnManager ? this.game.turnManager.roundNumber : 1;
        const currentDay = Math.floor((roundNum - 1) / 24) + 1;
        const isDay2Plus = currentDay >= 2;
        if (isDay2Plus) {
            actionPointLimit = (this.game.actionPointLimit || 16) * 2;
            actionPointIncrement = 16;
        }
        
        if (this.game.deploymentConfig && this.game.deploymentConfig.actionPointIncrement) {
            actionPointIncrement = this.game.deploymentConfig.actionPointIncrement;
            actionPointLimit = 32;
        } else if (this.game.structureManager) {
            actionPointLimit = this.game.structureManager.getBaseMaxActionPoints(playerId);
            if (isDay2Plus) {
                actionPointLimit = actionPointLimit * 2;
                actionPointIncrement = 16;
            }
            const base = this.game.structureManager.getBase(playerId);
            if (base && base.level >= 2) {
                actionPointIncrement = Math.max(actionPointIncrement, 10);
            }
        }
        // 快速行动：baseActionPoints 记录每回合行动点增量加成（初始 4，+1 即每回合获得行动点 +1）
        const baseAP = this.game.baseActionPoints && this.game.baseActionPoints[playerId] != null
            ? Number(this.game.baseActionPoints[playerId]) : 4;
        if (Number.isFinite(baseAP) && baseAP > 4) {
            actionPointIncrement += Math.min(6, baseAP - 4);
        }
        
        if (player.actionPoints <= 0) {
            player.actionPoints = Math.min(actionPointIncrement, actionPointLimit);
        } else {
            player.actionPoints = Math.min(
                player.actionPoints + actionPointIncrement,
                actionPointLimit
            );
        }
    }
    
    /**
     * 根据阵型情况计算额外行动点
     * @param {number} playerId - 玩家ID
     */
    calculateActionPointsFromFormation(playerId) {
        let formationUnitCount = 0;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.player === playerId && piece.formationStatus === true) {
                    formationUnitCount++;
                }
            }
        }
        
        if (formationUnitCount > 0) {
            const bonusActionPoints = formationUnitCount;
            this.players[playerId].actionPoints += bonusActionPoints;
        }
    }
    
    /**
     * 记录单位已攻击
     * @param {string} unitId - 单位ID
     */
    recordUnitAttack(unitId) {
        this.attackedUnits.add(unitId);
    }
    
    /**
     * 检查单位是否已在当前回合攻击过
     * @param {string} unitId - 单位ID
     * @returns {boolean} 是否已攻击
     */
    hasUnitAttacked(unitId) {
        return this.attackedUnits.has(unitId);
    }
    
    /**
     * 清空已攻击单位记录
     */
    clearAttackedUnits() {
        this.attackedUnits.clear();
        this.strongCivilianAttackRecords.clear();
        this.damageRecords.clear();
        this.formationGroups.clear();
    }
    
    /**
     * 记录健壮民夫攻击
     * @param {string} attackKey - 攻击键
     */
    recordStrongCivilianAttack(attackKey) {
        this.strongCivilianAttackRecords.set(attackKey, true);
    }
    
    /**
     * 检查是否已经使用过健壮民夫攻击
     * @param {string} attackKey - 攻击键
     * @returns {boolean} 是否已使用
     */
    hasUsedStrongCivilianAttack(attackKey) {
        return this.strongCivilianAttackRecords.has(attackKey);
    }
    
    /**
     * 记录对目标单位造成的伤害
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @param {number} damage - 伤害值
     * @returns {number} 累计伤害
     */
    recordDamageToTarget(attackingPlayer, targetRow, targetCol, damage) {
        const damageKey = `${attackingPlayer}-${targetRow},${targetCol}`;
        const currentDamage = this.damageRecords.get(damageKey) || 0;
        this.damageRecords.set(damageKey, currentDamage + damage);
        return currentDamage + damage;
    }
    
    /**
     * 获取对目标单位已造成的伤害
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @returns {number} 累计伤害
     */
    getDamageToTarget(attackingPlayer, targetRow, targetCol) {
        const damageKey = `${attackingPlayer}-${targetRow},${targetCol}`;
        return this.damageRecords.get(damageKey) || 0;
    }
    
    /**
     * 记录阵型编组
     * @param {string} attackKey - 攻击键
     * @param {Array} positions - 位置数组
     * @param {number} player - 玩家ID
     */
    recordFormationGroup(attackKey, positions, player) {
        this.formationGroups.set(attackKey, {
            positions: positions,
            player: player,
            timestamp: Date.now()
        });
    }
    
    /**
     * 获取阵型编组信息
     * @param {string} attackKey - 攻击键
     * @returns {Object|null} 阵型编组信息
     */
    getFormationGroup(attackKey) {
        return this.formationGroups.get(attackKey);
    }
    
    /**
     * 检查位置是否属于某个阵型编组
     * @param {Object} position - 位置对象
     * @param {string} attackKey - 攻击键
     * @returns {boolean} 是否属于该阵型
     */
    isPositionInFormationGroup(position, attackKey) {
        const group = this.formationGroups.get(attackKey);
        if (!group) return false;
        
        return group.positions.some(pos => 
            pos.row === position.row && pos.col === position.col
        );
    }


    /**
     * 设置玩家状态（用于加载存档）
     * @param {number} playerId - 玩家ID
     * @param {Object} stats - 状态对象
     */
    setPlayerStats(playerId, stats) {
        if (this.players[playerId]) {
            this.players[playerId].actionPoints = stats.actionPoints;
            this.players[playerId].gold = stats.gold || 0;
            this.players[playerId].trainingPoints = stats.trainingPoints || 0;
            // 休养生息剩余回合：读档必须恢复，否则持续效果/禁买禁卡/三倍金币会消失
            this.players[playerId].restAndRecoverTurns = stats.restAndRecoverTurns || 0;
        }
    }
}

window.PlayerManager = PlayerManager;
