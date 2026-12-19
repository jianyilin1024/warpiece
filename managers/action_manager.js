/**
 * ActionManager - 玩家行动管理器
 * 负责处理玩家的主动行动操作，包括招募援兵和抽卡
 */
class ActionManager {
    constructor(game) {
        this.game = game;
        this.recruitMode = false;
        this.recruitClickListener = null;
    }

    /**
     * 设置所有按钮监听器
     * 在游戏初始化时调用，统一设置招募和抽卡按钮的事件监听
     */
    setupListeners() {
        this.setupRecruitButtonListener();
        this.setupDrawCardButtonListener();
    }

    /**
     * 设置招募援兵按钮监听器
     */
    setupRecruitButtonListener() {
        const recruitButton = document.getElementById('recruit-button');
        if (!recruitButton) return;

        recruitButton.addEventListener('click', () => {
            this.handleRecruitButtonClick();
        });
    }

    /**
     * 设置抽卡按钮监听器
     */
    setupDrawCardButtonListener() {
        const drawCardButton = document.getElementById('draw-card');
        if (!drawCardButton) return;

        drawCardButton.addEventListener('click', () => {
            this.handleDrawCardClick();
        });
    }

    /**
     * 处理招募援兵按钮点击
     * 如果已在招募模式则退出，否则检查行动点后进入招募模式
     */
    handleRecruitButtonClick() {
        if (this.game.isOnlineMode && this.game.playerManager.currentPlayerId !== this.game.onlinePlayerId) {
            this.game.displayManager.showMessage('现在是对手的回合');
            return;
        }

        if (this.recruitMode) {
            this.exitRecruitMode();
            return;
        }

        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        
        if (player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法购买单位！');
            return;
        }

        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);

        if (actionPoints < 3) {
            alert('行动点不足！招募援兵需要3行动点。');
            return;
        }

        this.enterRecruitMode();
    }

    /**
     * 处理抽卡按钮点击
     * 检查是否已移动单位或已抽卡，满足条件后执行抽卡
     */
    handleDrawCardClick() {
        if (this.game.isOnlineMode && this.game.playerManager.currentPlayerId !== this.game.onlinePlayerId) {
            this.game.displayManager.showMessage('现在是对手的回合');
            return;
        }

        // 在线权威：抽卡由服务端从共享卡池抽取并扣减/写入权威快照，
        // 客户端只发 drawCard 意图，不再本地 drawCard + 旧 onlineSync.broadcast。
        if (this.game.isOnlineMode && this.game.authorityMode) {
            if (this.game.movementManager.getHasMovedPiece()) {
                alert('本回合已移动单位，无法抽卡！');
                return;
            }
            if (this.game.hasDrawnCard) {
                alert('本回合已抽过卡，无法再次抽卡！');
                return;
            }
            const ob = this.game.onlineBattle;
            if (!ob || !ob.connected || typeof ob.sendIntent !== 'function') return;
            this.game.hasDrawnCard = true; // 乐观锁防连点；若服务端拒绝会由随拒绝快照回滚
            const drawCardButton = document.getElementById('draw-card');
            if (drawCardButton) {
                drawCardButton.classList.add('drawing');
                setTimeout(() => drawCardButton.classList.remove('drawing'), 500);
            }
            ob.sendIntent({ type: 'drawCard' });
            return;
        }

        if (this.game.movementManager.getHasMovedPiece()) {
            alert('本回合已移动单位，无法抽卡！');
            return;
        }
        
        if (this.game.hasDrawnCard) {
            alert('本回合已抽过卡，无法再次抽卡！');
            return;
        }
        
        const drawCardButton = document.getElementById('draw-card');
        if (drawCardButton) {
            drawCardButton.classList.add('drawing');
        }
        
        if (this.game.cardManager.drawCard(this.game.playerManager.currentPlayerId)) {
            this.game.hasDrawnCard = true;
            this.game.cardManager.updateCardsDisplay();
            this.game.updateGameInfo();

            if (this.game.isOnlineMode && this.game.onlineSync) {
                this.game.onlineSync.broadcast('draw_card', {});
            }
            
            setTimeout(() => {
                if (drawCardButton) {
                    drawCardButton.classList.remove('drawing');
                }
            }, 500);
        } else {
            setTimeout(() => {
                if (drawCardButton) {
                    drawCardButton.classList.remove('drawing');
                }
            }, 500);
        }
    }

    /**
     * 进入招募模式
     * 标记可用招募位置，设置点击监听，更新按钮状态
     */
    enterRecruitMode() {
        this.recruitMode = true;
        document.body.classList.add('recruit-mode');

        this.markAvailableRecruitPositions();
        this.setupRecruitClickListener();
        this.updateRecruitButton();
    }

    /**
     * 退出招募模式
     * 清除所有招募相关的UI标记和监听器
     */
    exitRecruitMode() {
        this.recruitMode = false;
        document.body.classList.remove('recruit-mode');

        this.clearAvailableRecruitPositions();
        this.removeRecruitClickListener();
        this.updateRecruitButton();
    }

    /**
     * 标记可用的招募位置
     * 遍历当前玩家的基地范围，标记空白格子为可招募位置
     */
    markAvailableRecruitPositions() {
        const currentPlayer = this.game.playerManager.currentPlayerId;

        const base = this.game.structureManager.getBase(currentPlayer);
        if (!base) {
            return;
        }

        for (let row = base.startRow; row <= base.endRow; row++) {
            for (let col = base.startCol; col <= base.endCol; col++) {
                if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX) {
                    const cell = document.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
                    if (cell) {
                        const piece = this.game.grid[row][col];
                        if (piece === null || piece?.isDead) {
                            cell.classList.add('available-recruit');
                        } else {
                            cell.classList.remove('available-recruit');
                        }
                    }
                }
            }
        }
    }

    /**
     * 清除所有可用招募位置标记
     */
    clearAvailableRecruitPositions() {
        const availableCells = document.querySelectorAll('.available-recruit');
        availableCells.forEach(cell => cell.classList.remove('available-recruit'));
    }

    /**
     * 设置招募模式的点击监听器
     * 处理玩家在招募模式下点击格子的逻辑
     */
    setupRecruitClickListener() {
        const gameContainer = document.querySelector('.game-container');

        if (this.recruitClickListener) {
            gameContainer.removeEventListener('click', this.recruitClickListener);
        }

        this.recruitClickListener = (e) => {
            const cell = e.target.closest('.cell');
            if (!cell) return;

            if (!cell.classList.contains('available-recruit')) {
                alert('该位置不可招募！');
                return;
            }

            const row = parseInt(cell.dataset.row);
            const col = parseInt(cell.dataset.col);

            const currentPlayer = this.game.playerManager.currentPlayerId;
            
            const base = this.game.structureManager.getBase(currentPlayer);
            if (!base) {
                alert('找不到己方基地！');
                return;
            }
            
            const isValidPosition = (row >= base.startRow && row <= base.endRow && 
                                     col >= base.startCol && col <= base.endCol);

            if (!isValidPosition) {
                alert('招募援兵只能在己方基地范围内进行！');
                return;
            }

            const targetPiece = this.game.grid[row][col];
            if (targetPiece !== null && targetPiece !== undefined && !targetPiece?.isDead) {
                alert('该位置已有单位！');
                return;
            }

            const success = this.createRecruitedUnit(row, col);

            if (success) {
                this.exitRecruitMode();
            }
        };

        gameContainer.addEventListener('click', this.recruitClickListener);
    }

    /**
     * 移除招募模式的点击监听器
     */
    removeRecruitClickListener() {
        const gameContainer = document.querySelector('.game-container');

        if (this.recruitClickListener) {
            gameContainer.removeEventListener('click', this.recruitClickListener);
            this.recruitClickListener = null;
        }
    }

    /**
     * 创建招募的单位
     * @param {number} row - 目标行
     * @param {number} col - 目标列
     * @returns {boolean} 是否成功创建
     */
    createRecruitedUnit(row, col) {
        const currentPlayer = this.game.playerManager.currentPlayerId;

        const targetPiece = this.game.grid[row][col];
        if (targetPiece !== null && targetPiece !== undefined && !targetPiece?.isDead) {
            alert('该位置已有单位！');
            return false;
        }

        const currentPoints = this.game.playerManager.getActionPoints(currentPlayer);
        if (currentPoints < 3) {
            alert('行动点不足！');
            return false;
        }

        const piece = this.game.placePiece(row, col, currentPlayer, 'civilian');

        if (piece) {
            this.game.playerManager.consumeActionPoints(currentPlayer, 3);
            this.game.updateGameInfo();

            if (this.game.isOnlineMode && this.game.onlineSync) {
                this.game.onlineSync.broadcast('recruit', { row, col, player: currentPlayer });
            }

            if (this.game.fogOfWarManager) {
                this.game.fogOfWarManager.updateFog();
            }

            setTimeout(() => {
                this.game.formationManager.clearFormationStatus();
                this.game.formationManager.checkWedgeFormations(this.game.playerManager.currentPlayerId);
                this.game.formationManager.checkAllHexagramFormations();
                this.game.throwerManager.checkThrowerFormations();
            }, 0);

            return true;
        }
        
        alert('招募援兵失败！该位置可能被占用。');
        return false;
    }

    /**
     * 更新招募援兵按钮状态
     * 根据当前模式和行动点数量更新按钮显示
     */
    updateRecruitButton() {
        const recruitButton = document.getElementById('recruit-button');
        if (!recruitButton) return;

        const currentPlayer = this.game.playerManager.currentPlayerId;
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);

        if (this.recruitMode) {
            recruitButton.innerHTML = `
                <div class="recruit-icon">X</div>
                <span class="recruit-text">取消招募</span>
                <span class="recruit-cost">点击取消</span>
            `;
        } else {
            if (actionPoints < 3) {
                recruitButton.disabled = true;
                recruitButton.innerHTML = `
                    <div class="recruit-icon">+</div>
                    <span class="recruit-text">招募援兵</span>
                    <span class="recruit-cost">行动点不足</span>
                `;
            } else {
                recruitButton.disabled = false;
                recruitButton.innerHTML = `
                    <div class="recruit-icon">+</div>
                    <span class="recruit-text">招募援兵</span>
                    <span class="recruit-cost">3行动点</span>
                `;
            }
        }
    }

    /**
     * 检查是否处于招募模式
     * @returns {boolean}
     */
    isInRecruitMode() {
        return this.recruitMode;
    }
}

window.ActionManager = ActionManager;
