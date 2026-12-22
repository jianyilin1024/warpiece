class BallistaManager extends UnitManager {
    constructor(game) {
        super(game);
        this.occupiedCells = new Map();
        this.rotation = 0;
        this.isAnimating = false;
        this._crossbowFramesPreloaded = false;
        this._preloadCrossbowFrames();
        this.initEventListeners();
    }

    /** 预加载上弦帧，避免动画播放到一半图片还没加载导致床弩头部闪空 */
    _preloadCrossbowFrames() {
        if (this._crossbowFramesPreloaded || typeof Image === 'undefined') return;
        this._crossbowFramesPreloaded = true;
        this._crossbowFrameImages = [];
        for (let i = 1; i <= 21; i++) {
            const img = new Image();
            img.src = `images/ballista/ballista_crossbow_f${i}.png`;
            this._crossbowFrameImages.push(img);
        }
        const finalImg = new Image();
        finalImg.src = 'images/ballista/ballista_crossbow_final.png';
        this._crossbowFrameImages.push(finalImg);
    }
    
    calculateOccupiedCells(anchorRow, anchorCol, direction) {
        const cells = [];
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                cells.push({
                    row: anchorRow + dr,
                    col: anchorCol + dc
                });
            }
        }
        return cells;
    }
    
    initEventListeners() {
        this.boundHandleMouseMove = this.handleMouseMove.bind(this);
        this.boundHandleSpaceKey = this.handleSpaceKey.bind(this);
        this.boundHandleCellClick = this.handleCellClick.bind(this);
        
        document.removeEventListener('mousemove', this.boundHandleMouseMove);
        document.removeEventListener('click', this.boundHandleCellClick);
        eventBus.off('key:space', this.boundHandleSpaceKey);
        
        document.addEventListener('mousemove', this.boundHandleMouseMove);
        document.addEventListener('click', this.boundHandleCellClick);
        eventBus.on('key:space', this.boundHandleSpaceKey);
    }
    
    destroy() {
        this.clearAttackRange();
        document.removeEventListener('mousemove', this.boundHandleMouseMove);
        document.removeEventListener('click', this.boundHandleCellClick);
        eventBus.off('key:space', this.boundHandleSpaceKey);
        super.destroy();
    }
    
    resetTurnUsage(player) {
        super.resetTurnUsage();
        // 回合开始只递减“下一位行动玩家”自己的床弩冷却；未传玩家时退回当前玩家（兼容旧调用）
        const cooldownPlayer = (player === 1 || player === 2) ? player : this.game.playerManager.currentPlayerId;
        this.updateBallistaCooldowns(cooldownPlayer);
        this.resetPieceFlags('ballista', ['ballistaHasMovedThisTurn', 'ballistaHasAttackedThisTurn', 'ballistaSpacePressedThisTurn']);
    }
    
    getBallistaState(piece) {
        if (piece.ballistaState === undefined) {
            piece.ballistaState = 0;
        }
        return piece.ballistaState;
    }
    
    setBallistaState(piece, state) {
        piece.ballistaState = state;
        this.updateBallistaVisualByState(piece);
    }
    
    updateBallistaVisualByState(piece) {
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        
        if (!pieceElement) return;
        
        const crossbowOverlay = pieceElement.querySelector('.ballista-crossbow-overlay');
        if (!crossbowOverlay) return;
        
        const state = this.getBallistaState(piece);
        let crossbowImage = 'images/ballista/ballista_crossbow.png';
        
        if (state === 0) {
            crossbowImage = 'images/ballista/ballista_crossbow.png';
        } else if (state === 1) {
            crossbowImage = 'images/ballista/ballista_crossbow_f7.png';
        } else if (state === 2) {
            crossbowImage = 'images/ballista/ballista_crossbow_f14.png';
        } else if (state === 3) {
            crossbowImage = 'images/ballista/ballista_crossbow_final.png';
        }
        
        crossbowOverlay.style.backgroundImage = `url('${crossbowImage}')`;
    }
    
    updateBallistaCooldowns(playerId) {
        const currentPlayerId = (playerId === 1 || playerId === 2) ? playerId : this.game.playerManager.currentPlayerId;
        // 床弩占 3×3 共 9 格，同一单位会出现在多个格子上；必须按单位去重，
        // 否则“每回合冷却 -1”实际会减最多 9 次（读档/回合切换时直接清零）。
        const units = this.game.unitRegistry && typeof this.game.unitRegistry.getAll === 'function'
            ? this.game.unitRegistry.getAll()
            : (this.game.pieces || []);
        const seen = new Set();
        for (const piece of units) {
            if (!piece || piece.type !== 'ballista' || piece.player !== currentPlayerId || piece.isDead) continue;
            if (seen.has(piece.id)) continue;
            seen.add(piece.id);
            if (piece.ballistaCurrentCooldown > 0) piece.ballistaCurrentCooldown--;
        }
    }
    
    handleMouseMove(event) {
        if (!this.game.selectedPiece) return;
        
        const piece = this.game.grid[this.game.selectedPiece.row]?.[this.game.selectedPiece.col];
        if (!piece || piece.type !== 'ballista') return;
        
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        
        if (!pieceElement) return;
        
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;
        
        const mapRect = mapContainer.getBoundingClientRect();
        const pieceRect = pieceElement.getBoundingClientRect();
        
        let scale = 1;
        const computedStyle = window.getComputedStyle(mapContainer);
        const transform = computedStyle.transform;
        if (transform && transform !== 'none') {
            const matrix = transform.match(/matrix\(([^)]+)\)/);
            if (matrix) {
                const values = matrix[1].split(',').map(parseFloat);
                scale = values[0];
            }
        }
        
        const pieceWidth = pieceRect.width;
        const pieceHeight = pieceRect.height;
        
        const pieceCenterX = (pieceRect.left - mapRect.left + pieceWidth / 2) / scale;
        const pieceCenterY = (pieceRect.top - mapRect.top + pieceHeight / 2) / scale;
        
        const mouseX = (event.clientX - mapRect.left) / scale;
        const mouseY = (event.clientY - mapRect.top) / scale;
        
        const angle = Math.atan2(mouseY - pieceCenterY, mouseX - pieceCenterX);
        const degrees = angle * (180 / Math.PI);
        
        piece.crossbowRotation = degrees;
        this.rotation = degrees;
        this._rotateHeadVisual(piece, degrees);
        
        if (this.getBallistaState(piece) === 3) {
            this.showBallistaAttackRange(piece, event, false);
        } else {
            this.clearAttackRange();
        }
    }
    
    /** 把鼠标事件换算成格子坐标（兼容地图缩放/平移；目标可以是格子上的单位） */
    _eventToCell(event) {
        const grid = document.getElementById('game-grid');
        if (!grid || !event) return null;
        const rect = grid.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        const fx = (event.clientX - rect.left) / rect.width;
        const fy = (event.clientY - rect.top) / rect.height;
        if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return null;
        return {
            row: Math.min(this.game.gridSizeY - 1, Math.max(0, Math.floor(fy * this.game.gridSizeY))),
            col: Math.min(this.game.gridSizeX - 1, Math.max(0, Math.floor(fx * this.game.gridSizeX)))
        };
    }

    /** 让弩头指向某个格子中心（手动瞄准/点击目标时使用） */
    _aimAtCell(piece, row, col) {
        const angle = Math.atan2(row - piece.row, col - piece.col) * (180 / Math.PI);
        piece.crossbowRotation = angle;
        this.rotation = angle;
        this._rotateHeadVisual(piece, angle);
        return angle;
    }

    handleCellClick(event) {
        // 只处理真正落在棋盘格子/棋子上的普通左键点击；Ctrl/⌘ 拖图、弹窗/速记面板/按钮上的点击不能误触发射
        if (event) {
            if (event.ctrlKey || event.metaKey || (event.button != null && event.button !== 0)) return;
            const target = event.target;
            if (target && typeof target.closest === 'function') {
                if (!target.closest('#game-grid, .cell, .piece')) return;
                if (target.closest('.modal-overlay, .save-modal-overlay, #ap-modal, #bn-panel, .bug-notebook, .style-panel, .building-panel, button, input, textarea, select, a')) return;
            }
        }
        if (!this.game.selectedPiece) {
            return;
        }
        
        const piece = this.game.grid[this.game.selectedPiece.row]?.[this.game.selectedPiece.col];
        if (!piece || piece.type !== 'ballista') {
            return;
        }
        if (piece.player !== this.game.playerManager.currentPlayerId) {
            return;
        }

        const cell = this._eventToCell(event);
        if (!cell) return;

        // 点自己/自己占用的格子：只是选中/刷新射程，不误触发射
        const occupied = (piece.occupiedCells || [{ row: piece.row, col: piece.col }])
            .some(c => c.row === cell.row && c.col === cell.col);
        if (occupied) {
            if (this.getBallistaState(piece) === 3) this.showBallistaAttackRange(piece, event, true);
            return;
        }

        if (this.getBallistaState(piece) !== 3) return;
        // 本回合已经上过弦（或已经行动过）：即使已满弦也不能同回合发射，需等下一回合
        if (piece.ballistaSpacePressedThisTurn) {
            if (this.game.displayManager) {
                this.game.displayManager.showMessage('本回合已经上过弦，需下回合才能发射');
            }
            this.showBallistaAttackRange(piece, event, true);
            return;
        }
        // 点击即手动瞄准该方向；允许空放（射线无目标也扣 8 金币并进冷却），
        // 所有门禁/金币/标记回滚统一由 tryFireAtCell/tryFireAtAngle 负责。
        const fired = this.tryFireAtCell(piece, cell.row, cell.col);
        if (!fired && this.getBallistaState(piece) === 3) {
            this.showBallistaAttackRange(piece, event, true);
        }
    }
    
    showBallistaAttackRange(piece, mouseEvent) {
        this.clearAttackRange();
        
        const maxRange = 20;
        const cellSize = 30;
        const gap = 2;
        
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;
        
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        
        if (!pieceElement) return;
        
        const mapRect = mapContainer.getBoundingClientRect();
        const pieceRect = pieceElement.getBoundingClientRect();
        
        let scale = 1;
        const computedStyle = window.getComputedStyle(mapContainer);
        const transform = computedStyle.transform;
        if (transform && transform !== 'none') {
            const matrix = transform.match(/matrix\(([^)]+)\)/);
            if (matrix) {
                const values = matrix[1].split(',').map(parseFloat);
                scale = values[0];
            }
        }
        
        const pieceWidth = pieceRect.width;
        const pieceHeight = pieceRect.height;
        
        const pieceCenterX = (pieceRect.left - mapRect.left + pieceWidth / 2) / scale;
        const pieceCenterY = (pieceRect.top - mapRect.top + pieceHeight / 2) / scale;
        
        const mouseX = (mouseEvent.clientX - mapRect.left) / scale;
        const mouseY = (mouseEvent.clientY - mapRect.top) / scale;
        
        const angle = Math.atan2(mouseY - pieceCenterY, mouseX - pieceCenterX);
        
        // 攻击方式：中心格 → 距离 20 格的格子连线（超覆盖采样，任意方向，不漏格）
        const endRow = piece.row + Math.round(Math.sin(angle) * maxRange);
        const endCol = piece.col + Math.round(Math.cos(angle) * maxRange);
        const cells = this._cellsOnLine(piece.row, piece.col, endRow, endCol);
        
        const markedCells = new Set();
        
        for (const [checkRow, checkCol] of cells) {
            if (checkRow === piece.row && checkCol === piece.col) continue;  // 不含自身中心格
            
            if (checkRow < 0 || checkRow >= this.game.gridSizeY ||
                checkCol < 0 || checkCol >= this.game.gridSizeX) {
                continue;
            }
            
            const cellElement = document.querySelector(`.cell[data-row="${checkRow}"][data-col="${checkCol}"]`);
            if (!cellElement) continue;
            
            markedCells.add(`${checkRow},${checkCol}`);
            
            const highlight = document.createElement('div');
            highlight.className = 'ballista-range-cell';
            highlight.style.position = 'absolute';
            highlight.style.left = '-1px';
            highlight.style.top = '-1px';
            highlight.style.width = `${cellSize}px`;
            highlight.style.height = `${cellSize}px`;
            highlight.style.backgroundColor = 'rgba(255, 69, 0, 0.3)';
            highlight.style.border = '2px solid rgba(255, 69, 0, 0.8)';
            highlight.style.pointerEvents = 'none';
            highlight.style.zIndex = '1';
            highlight.style.boxSizing = 'border-box';
            
            cellElement.appendChild(highlight);
        }
        
        this.currentMarkedCells = Array.from(markedCells);
    }
    
    clearAttackRange() {
        const indicators = document.querySelectorAll('.ballista-range-cell');
        indicators.forEach(indicator => {
            if (indicator.parentNode) {
                indicator.parentNode.removeChild(indicator);
            }
        });
        this.currentMarkedCells = [];
    }
    
    /** 读档/选中时把存档里的瞄准角同步到管理器，避免“鼠标未再移动就按空格”按旧角度（0°）空放 */
    syncRotationFromPiece(piece) {
        if (!piece || piece.type !== 'ballista') return;
        const deg = Number(piece.crossbowRotation);
        if (Number.isFinite(deg)) this.rotation = deg;
    }

    /** 满弦且本回合未行动/未移动/未上弦/未冷却/未眩晕/动画空闲，才允许发射 */
    canFire(piece) {
        if (!piece || piece.type !== 'ballista') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.isAnimating) return false;
        if (piece.ballistaCurrentCooldown > 0) return false;
        if (piece.ballistaHasMovedThisTurn || piece.ballistaHasAttackedThisTurn || piece.ballistaSpacePressedThisTurn) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
        if (this.getBallistaState(piece) !== 3) return false;
        return true;
    }

    /** 统一上弦入口：每回合最多一次、每段 1 AP；联机权威额外上报 ballistaWind */
    tryWind(piece) {
        if (!piece || piece.type !== 'ballista') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (piece.health <= 0 || this.isAnimating) return false;
        // 冷却只限制发射（canFire），不限制上弦：开火后的冷却回合仍可继续装填
        if (piece.ballistaHasMovedThisTurn) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
        if (piece.ballistaSpacePressedThisTurn) return false;
        const state = this.getBallistaState(piece);
        if (state >= 3) return false;
        if (!this.game.playerManager.consumeActionPoints(piece.player, 1)) {
            if (this.game.displayManager) {
                this.game.displayManager.showMessage('行动点不足，无法给床弩上弦（每次上弦消耗 1 行动点）');
            }
            return false;
        }
        const nextState = state + 1;
        piece.ballistaSpacePressedThisTurn = true;
        this.setBallistaState(piece, nextState);
        this.playStateAnimation(piece, nextState);
        this.game.updateGameInfo();
        if (this.game.isOnlineMode && this.game.authorityMode &&
            this.game.onlineBattle && this.game.onlineBattle.connected &&
            typeof this.game.onlineBattle.sendIntent === 'function') {
            this.game.onlineBattle.sendIntent({
                type: 'ballistaWind',
                from: { row: piece.row, col: piece.col }
            });
        }
        return true;
    }

    /** 统一发射入口：先检查门禁与金币，再写标记/回状态；失败完整回滚，不做假成功 */
    tryFireAtAngle(piece, angleDeg) {
        if (!this.canFire(piece)) return false;
        if (this.game.playerManager.getGold(piece.player) < 8) {
            if (this.game.displayManager) this.game.displayManager.showMessage('金币不足，床弩发射需要 8 金币');
            return false;
        }
        const prevState = this.getBallistaState(piece);
        const prevPressed = !!piece.ballistaSpacePressedThisTurn;
        const prevAttacked = !!piece.ballistaHasAttackedThisTurn;
        this.rotation = angleDeg;
        piece.crossbowRotation = angleDeg;
        this._rotateHeadVisual(piece, angleDeg);
        piece.ballistaHasAttackedThisTurn = true;
        piece.ballistaSpacePressedThisTurn = true;
        this.setBallistaState(piece, 0);
        const ok = this.executeBallistaAttack(piece);
        if (!ok) {
            piece.ballistaHasAttackedThisTurn = prevAttacked;
            piece.ballistaSpacePressedThisTurn = prevPressed;
            this.setBallistaState(piece, prevState);
        }
        return !!ok;
    }

    tryFireAtCell(piece, row, col) {
        if (!this.canFire(piece)) return false;
        const occupied = (piece.occupiedCells || [{ row: piece.row, col: piece.col }])
            .some(c => c.row === row && c.col === col);
        if (occupied) return false;
        const angle = this._aimAtCell(piece, row, col);
        return this.tryFireAtAngle(piece, angle);
    }

    /** 真实 DOM 点击棋子（敌方单位）时由 game.handlePieceClick 调用：满弦可点击目标单位发射 */
    tryHandlePieceClick(clickedPiece, row, col) {
        if (!this.game.selectedPiece) return false;
        const piece = this.game.grid[this.game.selectedPiece.row]?.[this.game.selectedPiece.col];
        if (!piece || piece.type !== 'ballista' || piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (clickedPiece && clickedPiece.player === piece.player) return false;
        return this.tryFireAtCell(piece, row, col);
    }

    handleSpaceKey() {
        if (!this.game.selectedPiece) return false;
        const piece = this.game.grid[this.game.selectedPiece.row]?.[this.game.selectedPiece.col];
        if (!piece || piece.type !== 'ballista') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;

        const currentState = this.getBallistaState(piece);
        if (this.isAnimating || piece.ballistaHasMovedThisTurn) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;

        // 本回合已经上过弦（或已经发射过）：本回合不能再上弦，也不能发射——
        // 即使第三段刚好在本回合上满，也必须等到下一回合才能发射。
        if (piece.ballistaSpacePressedThisTurn) {
            if (currentState === 3 && this.game.displayManager) {
                this.game.displayManager.showMessage('本回合已经上过弦，需下回合才能发射');
            }
            return false;
        }

        // 冷却只限制“发射”，不限制“上弦”：开火后的冷却回合仍可继续装填，
        // 冷却归零且已满弦后才能发射（否则床弩射一次后会连续多个回合无法上弦）。
        if (currentState < 3) {
            return this.tryWind(piece);
        }
        if (currentState === 3) {
            if (piece.ballistaCurrentCooldown > 0) {
                if (this.game.displayManager) {
                    this.game.displayManager.showMessage('床弩冷却中，暂时无法发射');
                }
                return false;
            }
            const ok = this.tryFireAtAngle(piece, this.rotation);
            if (!ok && this.game.displayManager && this.game.playerManager.getGold(piece.player) >= 8) {
                this.game.displayManager.showMessage('本回合已经上过弦或床弩当前无法发射');
            }
            return ok;
        }
        return false;
    }
    
    playStateAnimation(piece, targetState) {
        if (this.isAnimating) return;
        this.isAnimating = true;
        this._preloadCrossbowFrames();
        
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        
        if (!pieceElement) {
            this.isAnimating = false;
            return;
        }
        
        const crossbowOverlay = pieceElement.querySelector('.ballista-crossbow-overlay');
        if (!crossbowOverlay) {
            this.isAnimating = false;
            return;
        }
        
        let startFrame, endFrame;
        
        if (targetState === 1) {
            startFrame = 1;
            endFrame = 7;
        } else if (targetState === 2) {
            startFrame = 8;
            endFrame = 14;
        } else if (targetState === 3) {
            startFrame = 15;
            endFrame = 21;
        } else {
            this.isAnimating = false;
            return;
        }
        
        let currentFrame = startFrame;
        const frameDelay = 70;
        let lastFrameAt = 0;
        let finished = false;

        const finishAnimation = () => {
            if (finished) return;
            finished = true;
            // 后台标签页/窗口被遮挡时 rAF 会暂停；兜底直接落到最终帧并解除 isAnimating，
            // 否则下一次上弦/发射会被永久挡住。
            crossbowOverlay.style.backgroundImage = targetState === 3
                ? `url('images/ballista/ballista_crossbow_final.png')`
                : `url('images/ballista/ballista_crossbow_f${endFrame}.png')`;
            this.isAnimating = false;
        };

        const drawFrame = () => {
            if (currentFrame > endFrame) {
                finishAnimation();
                return false;
            }
            crossbowOverlay.style.backgroundImage = `url('images/ballista/ballista_crossbow_f${currentFrame}.png')`;
            currentFrame++;
            return true;
        };
        
        // 先同步画出本段起始帧，再交给 rAF 推进：
        // setBallistaState() 会先把覆盖层设成“本段末帧”，若不立即覆盖，会闪一帧末帧。
        crossbowOverlay.style.backgroundImage = `url('images/ballista/ballista_crossbow_f${startFrame}.png')`;
        currentFrame = startFrame + 1;

        // 用 rAF 按真实时间推进，避免 setTimeout(100) 在掉帧时一卡一卡
        const animateFrame = (timestamp) => {
            if (finished) return;
            if (!lastFrameAt) lastFrameAt = timestamp;
            if (timestamp - lastFrameAt >= frameDelay) {
                lastFrameAt = timestamp;
                if (!drawFrame()) return;
            }
            if (currentFrame <= endFrame + 1 && typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(animateFrame);
            } else {
                finishAnimation();
            }
        };
        
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(animateFrame);
        } else {
            const fallback = () => {
                if (finished) return;
                if (!drawFrame()) return;
                setTimeout(fallback, frameDelay);
            };
            fallback();
        }
        setTimeout(finishAnimation, (endFrame - startFrame + 2) * frameDelay + 250);
    }
    
    executeBallistaAttack(piece) {
        if (!piece) return false;
        
        if (this.isAnimating) return false;
        
        // 设计规则：床弩发射一次消耗 8 金币（不再是 1 行动点）。
        if (!this.game.playerManager.consumeGold(piece.player, 8)) {
            if (this.game.displayManager) {
                this.game.displayManager.showMessage('金币不足，床弩发射需要 8 金币');
            }
            this.setBallistaState(piece, 3);   // 金币不足：保持已装填状态
            return false;
        }
        
        this.isAnimating = true;
        
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        
        const crossbowOverlay = pieceElement ? pieceElement.querySelector('.ballista-crossbow-overlay') : null;
        const targets = this.getBallistaAttackTargets(piece);
        const finishFire = () => {
            this.fireArrowProjectile(piece, targets, () => {
                this.applyDamageToTargets(piece, targets);
                
                piece.ballistaCurrentCooldown = piece.ballistaAttackCooldown || 3;
                
                this.setBallistaState(piece, 0);
                
                this.clearAttackRange();
                this.game.updateGameInfo();
                this.isAnimating = false;
            });
        };
        // 无头规则测试/极端降级没有 DOM 覆盖层时：跳过纯表现动画，照常走投射物与结算管线
        if (pieceElement && crossbowOverlay) {
            this.playBallistaFireAnimation(piece, crossbowOverlay, finishFire);
        } else {
            finishFire();
        }
        return true;
    }
    
    /**
     * 超覆盖线段：返回从 (r0,c0) 到 (r1,c1) 连线经过的所有格子（含起点）
     * 修复旧版按单位向量逐格采样在陡峭角度下漏格的问题
     */
    _cellsOnLine(r0, c0, r1, c1) {
        const cells = [];
        const dr = r1 - r0, dc = c1 - c0;
        const nr = Math.abs(dr), nc = Math.abs(dc);
        const sr = dr > 0 ? 1 : dr < 0 ? -1 : 0;
        const sc = dc > 0 ? 1 : dc < 0 ? -1 : 0;
        let r = r0, c = c0;
        cells.push([r, c]);
        if (nr === 0 && nc === 0) return cells;
        if (nr === 0) {
            for (let i = 1; i <= nc; i++) cells.push([r, c + sc * i]);
            return cells;
        }
        if (nc === 0) {
            for (let i = 1; i <= nr; i++) cells.push([r + sr * i, c]);
            return cells;
        }
        let ix = 0, iy = 0;
        while (ix < nr || iy < nc) {
            const decision = (1 + 2 * ix) * nc - (1 + 2 * iy) * nr;
            if (decision === 0) {
                // 恰好穿过格角：包含角旁格，并从对角格继续
                if (ix < nr) { r += sr; ix++; cells.push([r, c]); }
                if (iy < nc) { c += sc; iy++; cells.push([r, c]); }
            } else if (decision < 0) {
                r += sr; ix++; cells.push([r, c]);
            } else {
                c += sc; iy++; cells.push([r, c]);
            }
        }
        return cells;
    }

    /**
     * 沿指定角度（度）收集床弩射线命中的所有目标。
     * 攻击方式：选择距自身 20 格的一个格子，弩头旋转面向该格，
     * 做中心格到它的连线，攻击连线经过的所有格子上的单位。
     * @param {number} angleDeg - 弩头朝向角度（度，0°=向右）
     */
    _collectLineTargets(piece, angleDeg) {
        const targets = [];
        const maxRange = 20;
        const rad = angleDeg * (Math.PI / 180);
        const endRow = piece.row + Math.round(Math.sin(rad) * maxRange);
        const endCol = piece.col + Math.round(Math.cos(rad) * maxRange);
        const cells = this._cellsOnLine(piece.row, piece.col, endRow, endCol);
        const ownCell = this.game.gridManager ? this.game.gridManager.getCellData(piece.row, piece.col) : null;
        const attackerHeight = ownCell && typeof ownCell.height === 'number'
            ? ownCell.height
            : (piece.height || 0);
        const enemyPlayer = piece.player === 1 ? 2 : 1;

        for (let i = 1; i < cells.length; i++) {
            const [checkRow, checkCol] = cells[i];
            if (checkRow < 0 || checkRow >= this.game.gridSizeY ||
                checkCol < 0 || checkCol >= this.game.gridSizeX) {
                break;
            }

            // 高于自身的高地阻挡射线
            if (this.game.gridManager) {
                const cellData = this.game.gridManager.getCellData(checkRow, checkCol);
                if (cellData && typeof cellData.height === 'number') {
                    if (cellData.height > attackerHeight) {
                        break;
                    }
                }
            }

            const isBase = this.game.isPositionInBase(checkRow, checkCol, enemyPlayer);
            if (isBase) {
                targets.push({ row: checkRow, col: checkCol, type: 'base' });
                continue;
            }

            const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(checkRow, checkCol);
            if (trainingCamp && trainingCamp.player === enemyPlayer) {
                targets.push({
                    row: checkRow, col: checkCol,
                    type: 'trainingCamp', trainingCampId: trainingCamp.id
                });
                continue;
            }

            const targetPiece = this.game.grid[checkRow]?.[checkCol];
            if (targetPiece && targetPiece.health > 0 && targetPiece.player !== piece.player) {
                targets.push({ row: checkRow, col: checkCol, piece: targetPiece });
            }
        }

        return targets;
    }

    getBallistaAttackTargets(piece) {
        return this._collectLineTargets(piece, this.rotation);
    }

    _targetValue(piece) {
        const values = {
            'civilian': 6, 'swift_civilian': 4, 'strong_civilian': 8, 'thrower_civilian': 6,
            'axe_warrior': 10, 'armor_destroyer': 4, 'sword_warrior': 6, 'spearman': 7,
            'strongman': 8, 'shield_bearer': 12, 'archer': 6, 'crossbowman': 6,
            'cavalry': 16, 'knight': 36, 'knight_apprentice': 8, 'mage': 48, 'healer': 32,
            'ballista': 32, 'elephant_warrior': 100
        };
        return values[piece.type] || 6;
    }

    /**
     * 自动瞄准：在所有方向中找出命中敌方单位最多的直线。
     * 候选方向 = 射程内每个敌方单位/敌方建筑所在方向；同线单位越多得分越高。
     * @returns {{angleDeg: number, targets: Array}|null}
     */
    _findBestAim(piece) {
        const r0 = piece.row, c0 = piece.col;
        const maxRange = 20;
        const enemyPlayer = piece.player === 1 ? 2 : 1;
        const candidates = [];

        // 候选方向 1：射程内每个敌方单位
        for (let r = 0; r < this.game.gridSizeY; r++) {
            for (let c = 0; c < this.game.gridSizeX; c++) {
                const p = this.game.grid[r][c];
                if (!p || p.isDead || p.player !== enemyPlayer) continue;
                const dr = r - r0, dc = c - c0;
                if (dr === 0 && dc === 0) continue;
                if (Math.sqrt(dr * dr + dc * dc) > maxRange) continue;
                candidates.push({ row: r, col: c });
            }
        }

        // 候选方向 2：敌方建筑（无单位可打时的攻坚目标）
        if (this.game.structureManager) {
            const enemyBase = this.game.structureManager.getBase(enemyPlayer);
            if (enemyBase) {
                for (let r = enemyBase.startRow; r <= enemyBase.endRow; r++) {
                    for (let c = enemyBase.startCol; c <= enemyBase.endCol; c++) {
                        const dr = r - r0, dc = c - c0;
                        if (Math.sqrt(dr * dr + dc * dc) <= maxRange) {
                            candidates.push({ row: r, col: c });
                        }
                    }
                }
            }
            if (this.game.structureManager.trainingCamps) {
                for (const id in this.game.structureManager.trainingCamps) {
                    const camp = this.game.structureManager.trainingCamps[id];
                    if (!camp || camp.player !== enemyPlayer) continue;
                    const cr = Math.floor((camp.startRow + camp.endRow) / 2);
                    const cc = Math.floor((camp.startCol + camp.endCol) / 2);
                    const dr = cr - r0, dc = cc - c0;
                    if (Math.sqrt(dr * dr + dc * dc) <= maxRange) {
                        candidates.push({ row: cr, col: cc });
                    }
                }
            }
        }

        let best = null;
        let bestScore = -Infinity;
        const seenAngles = new Set();

        for (const cand of candidates) {
            const angleDeg = Math.atan2(cand.row - r0, cand.col - c0) * (180 / Math.PI);
            const key = angleDeg.toFixed(2);
            if (seenAngles.has(key)) continue;
            seenAngles.add(key);

            const targets = this._collectLineTargets(piece, angleDeg);
            if (targets.length === 0) continue;

            let units = 0, structures = 0, valueSum = 0, firstDist = Infinity;
            for (const t of targets) {
                if (t.piece) {
                    units++;
                    valueSum += this._targetValue(t.piece);
                } else {
                    structures++;
                }
                const d = Math.abs(t.row - r0) + Math.abs(t.col - c0);
                if (d < firstDist) firstDist = d;
            }

            // 主指标：命中单位数最多；次指标：建筑数、单位总价值、首目标距离近
            const score = units * 100000 + structures * 10000 + valueSum + (1000 - firstDist);
            if (score > bestScore) {
                bestScore = score;
                best = { angleDeg, targets };
            }
        }

        return best;
    }

    /**
     * 将弩头视觉旋转到指定角度（任意方向，非 8 向）
     */
    _rotateHeadVisual(piece, degrees) {
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        if (!pieceElement) return;
        const crossbowOverlay = pieceElement.querySelector('.ballista-crossbow-overlay');
        if (crossbowOverlay) crossbowOverlay.style.transform = `rotate(${degrees}deg)`;
        const directionArrow = pieceElement.querySelector('.direction-arrow');
        if (directionArrow) directionArrow.style.transform = `rotate(${degrees}deg)`;
    }

    /**
     * AI 自动攻击：与人类按空格一致的装填节奏（每回合上弦一段），
     * 满弦后自动旋转弩头瞄准"命中敌方单位最多的直线"发射。
     * @returns {boolean} 是否执行了动作（装填一段或发射）
     */
    autoAttack(piece) {
        if (!piece || piece.isDead || piece.type !== 'ballista') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
        if (this.isAnimating) return false;
        if (piece.ballistaSpacePressedThisTurn) return false;
        if (piece.ballistaHasMovedThisTurn) return false;

        const state = this.getBallistaState(piece);

        // 未满弦：每回合装填一段（与人类玩家按空格节奏一致）；冷却只限制发射，不限制装填
        if (state < 3) {
            if (!this.game.playerManager.consumeActionPoints(piece.player, 1)) return false;
            this.game.updateGameInfo();
            const next = state + 1;
            this.setBallistaState(piece, next);
            piece.ballistaSpacePressedThisTurn = true;
            this.playStateAnimation(piece, next);
            return true;
        }

        // 满弦但仍在冷却中/本回合已攻击：不可发射
        if (piece.ballistaCurrentCooldown > 0 || piece.ballistaHasAttackedThisTurn) return false;

        // 满弦：自动瞄准敌方单位最多的直线发射
        const best = this._findBestAim(piece);
        if (!best) return false;

        this.rotation = best.angleDeg;
        piece.crossbowRotation = best.angleDeg;
        this._rotateHeadVisual(piece, best.angleDeg);

        piece.ballistaHasAttackedThisTurn = true;
        piece.ballistaSpacePressedThisTurn = true;
        this.executeBallistaAttack(piece);
        return true;
    }
    
    playBallistaFireAnimation(piece, crossbowOverlay, callback) {
        let frame = -1;
        
        const animateFrame = () => {
            if (frame < -4) {
                callback();
                return;
            }
            
            crossbowOverlay.style.backgroundImage = `url('images/ballista/ballista_crossbow_${frame}.png')`;
            frame--;
            
            setTimeout(animateFrame, 80);
        };
        
        animateFrame();
    }
    
    fireArrowProjectile(piece, targets, callback) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        const maxRange = 20;
        
        let pieceElement = this.game.getPieceElement(piece.row, piece.col);
        
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = this.game.getPieceElement(minRow, minCol);
        }
        
        if (!pieceElement) {
            callback();
            return;
        }
        
        const pieceRect = pieceElement.getBoundingClientRect();
        const pieceCenterX = pieceRect.left + pieceRect.width / 2;
        const pieceCenterY = pieceRect.top + pieceRect.height / 2;
        
        const angle = this.rotation * (Math.PI / 180);
        
        const rayDirX = Math.cos(angle);
        const rayDirY = Math.sin(angle);
        
        // 床弩占 3x3，piece.row/col 是中心锚点；从 3x3 中心格发射，而不是从 DOM 左上角/边缘
        const centerRow = piece.row;
        const centerCol = piece.col;
        const endCol = Math.round(centerCol + rayDirX * maxRange);
        const endRow = Math.round(centerRow + rayDirY * maxRange);
        
        const endLeft = endCol * (cellSize + gap) + cellSize / 2;
        const endTop = endRow * (cellSize + gap) + cellSize / 2;
        
        const arrow = document.createElement('div');
        arrow.className = 'ballista-arrow';
        arrow.style.position = 'absolute';
        arrow.style.width = '60px';
        arrow.style.height = '4px';
        arrow.style.background = 'linear-gradient(to right, #8B4513 0%, #8B4513 80%, #FFD700 80%, #FFD700 100%)';
        arrow.style.borderRadius = '2px';
        arrow.style.zIndex = '1000';
        arrow.style.pointerEvents = 'none';
        arrow.style.transformOrigin = 'left center';
        arrow.style.boxShadow = '0 0 5px rgba(255, 255, 0, 0.8)';
        
        const startLeft = centerCol * (cellSize + gap) + cellSize / 2;
        const startTop = centerRow * (cellSize + gap) + cellSize / 2;
        
        // 箭尾从 3x3 中心开始，旋转轴在中心，避免旧版 -30px 造成“从左上角射出”
        arrow.style.left = `${startLeft}px`;
        arrow.style.top = `${startTop - 2}px`;
        arrow.style.transform = `rotate(${this.rotation}deg)`;
        
        mapContainer.appendChild(arrow);
        
        const distance = Math.sqrt(Math.pow(endLeft - startLeft, 2) + Math.pow(endTop - startTop, 2));
        const duration = Math.min(300, distance * 1.5);
        let startTime = null;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            if (arrow.parentNode) arrow.parentNode.removeChild(arrow);
            callback();
        };
        
        const animate = (now) => {
            if (finished) return;
            const timestamp = typeof now === 'number' ? now : Date.now();
            if (startTime === null) startTime = timestamp;
            const elapsed = timestamp - startTime;
            const progress = Math.min(elapsed / duration, 1);
            
            const currentLeft = startLeft + (endLeft - startLeft) * progress;
            const currentTop = startTop + (endTop - startTop) * progress;
            
            arrow.style.left = `${currentLeft}px`;
            arrow.style.top = `${currentTop - 2}px`;
            
            if (progress < 1) {
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(animate);
                else setTimeout(() => animate(Date.now()), 16);
            } else {
                finish();
            }
        };
        
        // 首帧交给 rAF：DOM 刚插入时箭头精确位于起点，玩家不会看到提前跳 1~2px
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(animate);
        } else {
            setTimeout(() => animate(Date.now()), 0);
        }
        // 后台标签页 rAF 会暂停：兜底完成动画并结算，避免床弩卡在 isAnimating
        setTimeout(finish, duration + 250);
    }
    
    applyDamageToTargets(piece, targets) {
        const damage = piece.attackPower || 20;
        
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: damage,
            isRangedAttack: true
        });
        
        this.game.checkGameEnd();
    }
    
    getBallistaTarget(piece) {
        if (!piece) return null;
        
        const maxRange = piece.attackRange || 15;
        
        let closestTarget = null;
        let closestDistance = Infinity;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                if (row === piece.row && col === piece.col) continue;
                
                const rowDiff = row - piece.row;
                const colDiff = col - piece.col;
                const geometricDistance = Math.sqrt(rowDiff * rowDiff + colDiff * colDiff);
                
                if (geometricDistance > maxRange) continue;
                
                const targetPiece = this.game.grid[row][col];
                if (!targetPiece || targetPiece.player === piece.player) continue;

                if (targetPiece.isDead || targetPiece.health <= 0) continue;
                
                if (geometricDistance < closestDistance) {
                    closestDistance = geometricDistance;
                    closestTarget = {
                        row: row,
                        col: col,
                        piece: targetPiece,
                        distance: geometricDistance
                    };
                }
            }
        }
        
        return closestTarget;
    }
    
    showAttackIndicators(piece, mouseEvent) {
        if (!piece || piece.type !== 'ballista') return;
        
        if (piece.ballistaCurrentCooldown > 0) return;
        
        if (mouseEvent && this.getBallistaState(piece) === 3) {
            this.showBallistaAttackRange(piece, mouseEvent);
        }
    }
    
    executeAttackWithCallback(attacker, target, callback = null) {
        // 所有发射路径共用同一门禁：满弦但本回合已上弦/已移动/已发射/冷却/眩晕/金币不足时一律不可发射
        if (!attacker || !target || !this.canFire(attacker) || this.game.playerManager.getGold(attacker.player) < 8) {
            if (callback) callback();
            return;
        }
        if (this.isAnimating) {
            if (callback) callback();
            return;
        }
        this.isAnimating = true;
        
        const pieceId = attacker.id;
        
        const actionPointsConsumed = this.game.playerManager.consumeActionPoints(attacker.player, 1);
        if (!actionPointsConsumed) {
            // 行动点不足：不能标记已用、也不能进冷却（否则白白锁 3 回合）
            this.isAnimating = false;
            if (callback) callback();
            return;
        }
        
        this.usedThisTurn.add(pieceId);
        attacker.ballistaCurrentCooldown = attacker.ballistaAttackCooldown || 3;
        
        const currentRound = this.game.turnManager ? this.game.turnManager.roundNumber : 0;
        attacker.lastCombatRound = currentRound;
        
        this.playBallistaAttackAnimation(attacker, target.row, target.col, () => {
            const damage = attacker.attackPower || 20;
            
            const targetPiece = this.game.grid[target.row][target.col];
            if (!targetPiece || targetPiece.isDead || targetPiece.health <= 0) {
                this.setBallistaState(attacker, 0);
                this.game.updateGameInfo();
                this.isAnimating = false;
                if (callback) callback();
                return;
            }
            
            super.applyDamage(targetPiece, damage, attacker, {
                isRangedAttack: true,
                skipArmor: false,
                skipArmorPenetration: false
            });
            
            targetPiece.lastCombatRound = currentRound;
            
            this.setBallistaState(attacker, 0);
            
            this.game.checkAndHandleDeath(target.row, target.col);
            this.game.updateGameInfo();
            this.isAnimating = false;
            if (callback) callback();
        });
        
        this.game.emitOperation('ballista_attack', {
            attacker,
            target: { target: target.piece, targetRow: target.row, targetCol: target.col }
        });
        
        this.game.checkGameEnd();
    }
    
    executeAttack(attacker, target) {
        this.executeAttackWithCallback(attacker, target, null);
    }
    
    executeEmptyAttack(piece, targetRow, targetCol) {
        const attackRange = this.getAttackRange(piece);
        const target = attackRange.find(t => t.row === targetRow && t.col === targetCol);
        
        if (!target) return false;
        
        this.playBallistaAttackAnimation(piece, targetRow, targetCol, () => {});
        
        return true;
    }
    
    playBallistaAttackAnimation(attacker, targetRow, targetCol, callback) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${attacker.row}"][data-col="${attacker.col}"]`);
        
        if (!pieceElement) {
            callback();
            return;
        }
        
        this.createBoltProjectile(attacker, targetRow, targetCol, callback);
    }
    
    createBoltProjectile(attacker, targetRow, targetCol, callback) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const projectile = document.createElement('div');
        projectile.className = 'ballista-bolt';
        projectile.style.position = 'absolute';
        projectile.style.zIndex = '100';
        projectile.style.pointerEvents = 'none';
        projectile.style.width = '40px';
        projectile.style.height = '4px';
        projectile.style.background = '#8B4513';
        projectile.style.borderRadius = '2px';
        
        const startLeft = attacker.col * (cellSize + gap) + cellSize / 2;
        const startTop = attacker.row * (cellSize + gap) + cellSize / 2;
        const endLeft = targetCol * (cellSize + gap) + cellSize / 2;
        const endTop = targetRow * (cellSize + gap) + cellSize / 2;
        
        const angle = Math.atan2(endTop - startTop, endLeft - startLeft);
        const degrees = angle * (180 / Math.PI);
        
        projectile.style.left = `${startLeft - 20}px`;
        projectile.style.top = `${startTop - 2}px`;
        projectile.style.transform = `rotate(${degrees}deg)`;
        
        mapContainer.appendChild(projectile);
        
        const rowDiff = targetRow - attacker.row;
        const colDiff = targetCol - attacker.col;
        const distance = Math.sqrt(rowDiff * rowDiff + colDiff * colDiff);
        const duration = Math.min(400, distance * 25);
        const startTime = Date.now();
        
        const animate = () => {
            const elapsed = Date.now() - startTime;
            const progress = Math.min(elapsed / duration, 1);
            
            const currentLeft = startLeft + (endLeft - startLeft) * progress;
            const currentTop = startTop + (endTop - startTop) * progress;
            
            projectile.style.left = `${currentLeft - 20}px`;
            projectile.style.top = `${currentTop - 2}px`;
            
            if (progress < 1) {
                requestAnimationFrame(animate);
            } else {
                if (projectile.parentNode) {
                    projectile.parentNode.removeChild(projectile);
                }
                
                this.createImpactEffect(targetRow, targetCol);
                callback();
            }
        };
        
        animate();
    }
    
    createImpactEffect(row, col) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const impact = document.createElement('div');
        impact.className = 'ballista-impact';
        impact.style.position = 'absolute';
        impact.style.zIndex = '101';
        impact.style.pointerEvents = 'none';
        impact.style.width = '50px';
        impact.style.height = '50px';
        impact.style.left = `${col * (cellSize + gap) + cellSize / 2 - 25}px`;
        impact.style.top = `${row * (cellSize + gap) + cellSize / 2 - 25}px`;
        impact.style.background = 'radial-gradient(circle, #fff, #ff4500, #8b0000)';
        impact.style.borderRadius = '50%';
        impact.style.opacity = '1';
        impact.style.transition = 'opacity 0.3s ease-out, transform 0.3s ease-out';
        impact.style.transform = 'scale(0.5)';
        
        mapContainer.appendChild(impact);
        
        requestAnimationFrame(() => {
            impact.style.transform = 'scale(1.5)';
            impact.style.opacity = '0';
        });
        
        setTimeout(() => {
            if (impact.parentNode) {
                impact.parentNode.removeChild(impact);
            }
        }, 300);
    }
    
    canAttack(piece) {
        if (!this.canFire(piece)) return false;
        
        const target = this.getBallistaTarget(piece);
        return target !== null;
    }
    
    attack(piece) {
        if (!this.canAttack(piece)) return false;
        
        const target = this.getBallistaTarget(piece);
        if (!target) return false;
        
        this.executeAttack(piece, target);
        return true;
    }
    
    getOccupiedCells(piece) {
        if (!piece || piece.type !== 'ballista') return [];
        
        const cells = [];
        const centerRow = piece.row;
        const centerCol = piece.col;
        
        for (let row = centerRow - 1; row <= centerRow + 1; row++) {
            for (let col = centerCol - 1; col <= centerCol + 1; col++) {
                if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX) {
                    cells.push({ row, col });
                }
            }
        }
        
        return cells;
    }
}

window.BallistaManager = BallistaManager;
