class StrongmanManager extends UnitManager {
    static ATTACK_FX = { selector: '.flagstaff-overlay', transform: 'rotate(60deg)', restore: 'rotate(0deg)', transition: 'transform 0.15s ease-out' };

    constructor(game) {
        super(game);
        this.throwUsedThisTurn = new Set(); // 追踪每组大力士的抛掷使用情况
    }
    
    resetTurnUsage() {
        super.resetTurnUsage();
        this.throwUsedThisTurn.clear();
    }
    
    safeMovePiece(piece, fromRow, fromCol, toRow, toCol) {
        if (piece.type === 'elephant_warrior' && piece.occupiedCells && this.game.elephantWarriorManager) {
            this.game.elephantWarriorManager.clearGridCells(piece);
            piece.row = toRow;
            piece.col = toCol;
            piece.occupiedCells = this.game.elephantWarriorManager.calculateOccupiedCells(toRow, toCol, piece.direction || 'right');
            this.game.elephantWarriorManager.setGridCells(piece);
            
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer.querySelector('.piece[data-id="' + piece.id + '"]');
            if (pieceElement) {
                pieceElement.dataset.row = toRow;
                pieceElement.dataset.col = toCol;
                // 象兵可能是竖向/斜向占位：交给象兵管理器按真实 32px 格距统一重算位置
                if (this.game.elephantWarriorManager && typeof this.game.elephantWarriorManager.updateDirectionVisual === 'function') {
                    this.game.elephantWarriorManager.updateDirectionVisual(piece);
                } else {
                    const cellSize = 30;
                    const gap = 2;
                    const pitch = cellSize + gap;
                    pieceElement.style.left = `${toCol * pitch + (pitch - 26) / 2}px`;
                    pieceElement.style.top = `${toRow * pitch + (pitch - 26) / 2}px`;
                }
            }
        } else {
            this.game.movementManager.forceMovePiece(piece, fromRow, fromCol, toRow, toCol);
        }
    }
    
    getDiagonalFormationDirection(piece) {
        if (!piece || piece.type !== 'strongman') {
            return null;
        }
        
        const diagonalFormation = this.checkDiagonalFormation(piece);
        if (diagonalFormation) {
            // 斜向格斗阵型是无方向阵型，返回单位自身方向
            return piece.direction || 'right';
        }
        
        return null;
    }
    
    checkDiagonalFormation(piece) {
        if (!piece || piece.type !== 'strongman') return null;
        
        const diagonalDirections = [
            { dir: 'up-left', row: -1, col: -1 },
            { dir: 'up-right', row: -1, col: 1 },
            { dir: 'down-left', row: 1, col: -1 },
            { dir: 'down-right', row: 1, col: 1 }
        ];
        
        for (const diag of diagonalDirections) {
            const neighborRow = piece.row + diag.row;
            const neighborCol = piece.col + diag.col;
            
            if (neighborRow >= 0 && neighborRow < this.game.gridSizeY &&
                neighborCol >= 0 && neighborCol < this.game.gridSizeX) {
                
                const neighbor = this.game.grid[neighborRow][neighborCol];
                if (neighbor && neighbor.type === 'strongman' && neighbor.player === piece.player) {
                    const attackDirection = this.getOppositeDirection(diag.dir);
                    return {
                        formationType: 'strongman_diagonal',
                        pieces: [piece, neighbor],
                        attackDirection: attackDirection,
                        centerRow: (piece.row + neighborRow) / 2,
                        centerCol: (piece.col + neighborCol) / 2
                    };
                }
            }
        }
        
        return null;
    }
    
    getAttackTargets(piece) {
        if (piece.type !== 'strongman') return [];
        
        const targets = [];
        
        if (this.game.statusManager.isStunned(piece)) {
            return [];
        }
        
        const diagonalFormation = this.checkDiagonalFormation(piece);
        if (!diagonalFormation) {
            return [];
        }
        
        const attackDirection = piece.direction || 'right';
        const offset = this.getDirectionOffset(attackDirection);
        
        const targetRow = piece.row + offset.row * 2;
        const targetCol = piece.col + offset.col * 2;
        
        if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
            targetCol >= 0 && targetCol < this.game.gridSizeX) {
            
            const targetPiece = this.game.grid[targetRow][targetCol];
            if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                targets.push({
                    piece: targetPiece,
                    row: targetRow,
                    col: targetCol,
                    distance: 2
                });
            }
        }
        
        return targets;
    }
    
    canAttack(piece) {
        if (piece.type !== 'strongman') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.game.statusManager.isStunned(piece)) return false;
        
        const diagonalFormation = this.checkDiagonalFormation(piece);
        if (!diagonalFormation) return false;
        
        const targets = this.getAttackTargets(piece);
        return targets.length > 0;
    }
    
    executeAttack(piece) {
        if (!piece || piece.type !== 'strongman') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.game.statusManager.isStunned(piece)) return false;
        const pieceKey = piece.id;
        const pushFormation = this.checkPushFormation(piece);
        if (pushFormation) {
            const pusherFormationIds = piece.formations ? Array.from(piece.formations.keys()).filter(id => id.startsWith('strongman_throw')) : [];
            if (pusherFormationIds.length > 0) {
                const formationId = pusherFormationIds[0];
                if (this.throwUsedThisTurn.has(formationId)) {
                    return false;
                }
            }
            
            const result = this.executeThrowAction(pushFormation);
            
            if (result && pusherFormationIds.length > 0) {
                const formationId = pusherFormationIds[0];
                this.throwUsedThisTurn.add(formationId);
                if (this.game.formationManager && this.game.formationManager.markFormationAttackByRawId) {
                    this.game.formationManager.markFormationAttackByRawId(formationId);
                }
            }
            
            return result;
        }
        if (!this.canAttack(piece)) return false;
        if (this.usedThisTurn.has(pieceKey)) {
            return false;
        }
        
        const diagonalFormation = this.checkDiagonalFormation(piece);
        const isInAttackFormation = diagonalFormation !== null;
        
        if (!isInAttackFormation) {
            return false;
        }
        
        const targets = this.getAttackTargets(piece);
        if (targets.length === 0) {
            return false;
        }
        
        let attackPower = piece.attackPower || 6;
        
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: attackPower,
            showVisualEffect: false
        });
        
        for (const hit of attackResults.hits) {
            if (!hit.entity || hit.entityType !== 'unit') continue;
            
            // 护甲耐久改由血条下方黄色条显示，不再弹红色“-1护甲”文字
            const shieldBearer = this._getShieldBearer(hit.entity, piece);
            if (!shieldBearer) {
                this.game.statusManager.addStatus(hit.entity, StatusManager.STATUS_TYPES.STUNNED, 1);
            }
            
            if (this.game.mouseHandler && typeof this.game.mouseHandler.showDamageNumber === 'function') {
                this.game.mouseHandler.showDamageNumber(hit.row, hit.col, hit.damage, false, '#ff4444');
            }
            
            if (this.game.statusManager.hasStatus(piece, StatusManager.STATUS_TYPES.IMPACT)) {
                this.applyImpactEffect(piece, hit.entity, hit.row, hit.col, hit.damage);
            }
        }
        
        // 只要确实命中（含被盾牌/护甲吸收为 0、回合外首次免疫等 0 伤命中）就锁本回合已攻击：
        // 否则 0 伤命中后同回合可再次攻击（服务端同样未锁 → 二次意图也会被接受）。
        const hitAny = attackResults.hits.some(hit => !!(hit && hit.entity));
        const acted = attackResults.totalDamage > 0 || hitAny;
        if (acted) {
            this.usedThisTurn.add(pieceKey);
            this.playAttackAnimation(piece);
            if (this.game.playerManager && typeof this.game.playerManager.recordUnitAttack === 'function') {
                this.game.playerManager.recordUnitAttack(piece.id);
            }
            this.game.updateGameInfo();
        }
        
        return acted;
    }

    /** 目标是否被敌盾保护；兼容旧桩（game.checkShieldProtection 已不存在，统一走 battleManager） */
    _getShieldBearer(target, attacker) {
        if (!target) return null;
        const bm = this.game && this.game.battleManager;
        if (bm && typeof bm.checkShieldProtection === 'function') return bm.checkShieldProtection(target, attacker);
        if (bm && typeof bm.checkShieldProtectionAtPosition === 'function') {
            return bm.checkShieldProtectionAtPosition(target.row, target.col, attacker);
        }
        if (this.game && typeof this.game.checkShieldProtection === 'function') {
            return this.game.checkShieldProtection(target, attacker);
        }
        return null;
    }

    /** 联机权威：投掷/推击本身是一次 attack 意图（位移由服务端重放 executeThrowAction 产生）。 */
    _sendThrowAttackIntent(pusher, targetRow, targetCol) {
        const g = this.game;
        if (!pusher || !g || g.isServerMode || !g.isOnlineMode || !g.authorityMode) return false;
        if (g.onlineSync && g.onlineSync._receiving) return false;
        const ob = g.onlineBattle;
        if (!ob || !ob.connected || typeof ob.sendIntent !== 'function') return false;
        ob.sendIntent({ type: 'attack', from: { row: pusher.row, col: pusher.col }, target: { row: targetRow, col: targetCol } });
        return true;
    }
    
    executeThrowAction(pushFormation) {
        const singleFormation = Array.isArray(pushFormation) ? pushFormation[0] : pushFormation;
        
        const { target, targetRow, targetCol, pushDirection, pushDistance } = singleFormation;
        
        if (typeof targetRow === 'undefined' || typeof targetCol === 'undefined') {
            return false;
        }
        
        const currentTargetAtPosition = this.game.grid[targetRow][targetCol];
        if (!currentTargetAtPosition || currentTargetAtPosition !== target || currentTargetAtPosition.health <= 0) {
            return false;
        }
        
        const throwDistance = 7;
        
        let finalRow = target.row;
        let finalCol = target.col;
        
        if (pushDirection === 'down') {
            finalRow = target.row + throwDistance;
            finalCol = target.col;
        } else if (pushDirection === 'up') {
            finalRow = target.row - throwDistance;
            finalCol = target.col;
        } else {
            switch (pushDirection) {
                case 'up':
                    finalRow = Math.max(0, finalRow - pushDistance);
                    break;
                case 'down':
                    finalRow = Math.min(this.game.gridSizeY - 1, finalRow + pushDistance);
                    break;
                case 'left':
                    finalCol = Math.max(0, finalCol - pushDistance);
                    break;
                case 'right':
                    finalCol = Math.min(this.game.gridSizeX - 1, finalCol + pushDistance);
                    break;
            }
        }
        
        finalRow = Math.max(0, Math.min(this.game.gridSizeY - 1, finalRow));
        finalCol = Math.max(0, Math.min(this.game.gridSizeX - 1, finalCol));
        
        let actualFinalRow = target.row;
        let actualFinalCol = target.col;
        // 被投掷/推挤路径上顺带被推开的单位先记账，落点预检通过后再统一执行，避免中途发现
        // 轻骑兵会被推进山脉时已经移动了其它单位（半完成状态）。
        const pendingBlockerMoves = [];
        
        if (pushDirection === 'up' || pushDirection === 'down') {
            const directionStep = pushDirection === 'down' ? 1 : -1;
            
            for (let checkRow = target.row + directionStep; 
                 (pushDirection === 'down' && checkRow <= finalRow) || (pushDirection === 'up' && checkRow >= finalRow); 
                 checkRow += directionStep) {
                
                if (checkRow < 0 || checkRow >= this.game.gridSizeY) break;
                
                const unitAtCheckPos = this.game.grid[checkRow][target.col];
                
                if (unitAtCheckPos) {
                    const nextRow = checkRow + directionStep;
                    
                    if (nextRow >= 0 && nextRow < this.game.gridSizeY && !this.game.grid[nextRow][target.col]) {
                        pendingBlockerMoves.push({ piece: unitAtCheckPos, fromRow: checkRow, fromCol: target.col, toRow: nextRow, toCol: target.col });
                        actualFinalRow = checkRow;
                        actualFinalCol = target.col;
                        break;
                    } else {
                        let foundSpot = false;
                        for (let backRow = checkRow - directionStep; 
                             (pushDirection === 'down' && backRow >= target.row) || (pushDirection === 'up' && backRow <= target.row); 
                             backRow -= directionStep) {
                            if (backRow >= 0 && backRow < this.game.gridSizeY && !this.game.grid[backRow][target.col]) {
                                actualFinalRow = backRow;
                                actualFinalCol = target.col;
                                foundSpot = true;
                                break;
                            }
                        }
                        
                        if (!foundSpot) {
                            for (let forwardRow = checkRow + directionStep; 
                                 (pushDirection === 'down' && forwardRow < this.game.gridSizeY) || (pushDirection === 'up' && forwardRow >= 0); 
                                 forwardRow += directionStep) {
                                if (forwardRow < 0 || forwardRow >= this.game.gridSizeY) break;
                                
                                if (!this.game.grid[forwardRow][target.col]) {
                                    actualFinalRow = forwardRow;
                                    actualFinalCol = target.col;
                                    foundSpot = true;
                                    break;
                                }
                            }
                        }
                        break;
                    }
                } else if (checkRow === finalRow) {
                    actualFinalRow = checkRow;
                    actualFinalCol = target.col;
                    break;
                }
            }
            
            if (actualFinalRow === target.row && actualFinalCol === target.col) {
                if (!this.game.grid[finalRow][finalCol]) {
                    actualFinalRow = finalRow;
                    actualFinalCol = finalCol;
                } else {
                    for (let backRow = finalRow - directionStep; 
                         (pushDirection === 'down' && backRow >= target.row) || (pushDirection === 'up' && backRow <= target.row); 
                         backRow -= directionStep) {
                        if (backRow >= 0 && backRow < this.game.gridSizeY && !this.game.grid[backRow][target.col]) {
                            actualFinalRow = backRow;
                            actualFinalCol = target.col;
                            break;
                        }
                    }
                }
            }
        } else {
            const unitAtTarget = this.game.grid[finalRow][finalCol];
            if (unitAtTarget) {
                let nextRow = finalRow;
                let nextCol = finalCol;
                
                switch (pushDirection) {
                    case 'up':
                        nextRow = finalRow - 1;
                        break;
                    case 'down':
                        nextRow = finalRow + 1;
                        break;
                    case 'left':
                        nextCol = finalCol - 1;
                        break;
                    case 'right':
                        nextCol = finalCol + 1;
                        break;
                }
                
                if (nextRow >= 0 && nextRow < this.game.gridSizeY && 
                    nextCol >= 0 && nextCol < this.game.gridSizeX && 
                    !this.game.grid[nextRow][nextCol]) {
                    pendingBlockerMoves.push({ piece: unitAtTarget, fromRow: finalRow, fromCol: finalCol, toRow: nextRow, toCol: nextCol });
                    actualFinalRow = finalRow;
                    actualFinalCol = finalCol;
                } else {
                    let foundSpot = false;
                    
                    let checkRow = finalRow;
                    let checkCol = finalCol;
                    
                    while (((pushDirection === 'right' && checkCol > targetCol) || 
                            (pushDirection === 'left' && checkCol > targetCol) ||
                            (pushDirection === 'down' && checkRow > targetRow) ||
                            (pushDirection === 'up' && checkRow > targetRow)) &&
                           checkRow >= 0 && checkRow < this.game.gridSizeY && 
                           checkCol >= 0 && checkCol < this.game.gridSizeX) {
                        
                        switch (pushDirection) {
                            case 'right':
                                checkCol--;
                                break;
                            case 'left':
                                checkCol++;
                                break;
                            case 'down':
                                checkRow--;
                                break;
                            case 'up':
                                checkRow++;
                                break;
                        }
                        
                        if (checkRow >= 0 && checkRow < this.game.gridSizeY && 
                            checkCol >= 0 && checkCol < this.game.gridSizeX && 
                            !this.game.grid[checkRow][checkCol]) {
                            actualFinalRow = checkRow;
                            actualFinalCol = checkCol;
                            foundSpot = true;
                            break;
                        }
                    }
                    
                    if (!foundSpot) {
                        checkRow = finalRow;
                        checkCol = finalCol;
                        
                        while ((pushDirection === 'right' && checkCol < this.game.gridSizeX) || 
                               (pushDirection === 'left' && checkCol >= 0) ||
                               (pushDirection === 'down' && checkRow < this.game.gridSizeY) ||
                               (pushDirection === 'up' && checkRow >= 0)) {
                            
                            switch (pushDirection) {
                                case 'right':
                                    checkCol++;
                                    break;
                                case 'left':
                                    checkCol--;
                                    break;
                                case 'down':
                                    checkRow++;
                                    break;
                                case 'up':
                                    checkRow--;
                                    break;
                            }
                            
                            if (checkRow < 0 || checkRow >= this.game.gridSizeY || 
                                checkCol < 0 || checkCol >= this.game.gridSizeX) {
                                break;
                            }
                            
                            if (!this.game.grid[checkRow][checkCol]) {
                                actualFinalRow = checkRow;
                                actualFinalCol = checkCol;
                                foundSpot = true;
                                break;
                            }
                        }
                    }
                }
            } else {
                actualFinalRow = finalRow;
                actualFinalCol = finalCol;
            }
        }
        
        // 轻骑兵不能进入山脉格：投掷/推挤的最终落点（目标本身 + 被顺带推开的单位）先预检；
        // 任一轻骑兵会落到 mountain → 整次投掷拒绝：不移动任何单位、不扣 AP、不播动画、不消耗阵型次数。
        const cavalryMountainBlockedAt = (piece, row, col) => {
            if (!piece || piece.type !== 'cavalry') return false;
            const gm = this.game.gridManager;
            const cd = gm && typeof gm.getCellData === 'function' ? gm.getCellData(row, col) : null;
            return !!(cd && cd.terrainType === 'mountain');
        };
        const targetWouldEnterMountain = (actualFinalRow !== target.row || actualFinalCol !== target.col) &&
            cavalryMountainBlockedAt(target, actualFinalRow, actualFinalCol);
        const blockerWouldEnterMountain = pendingBlockerMoves.some(m => cavalryMountainBlockedAt(m.piece, m.toRow, m.toCol));
        if (targetWouldEnterMountain || blockerWouldEnterMountain) {
            return false;
        }

        const pusher = pushFormation.pusher || (Array.isArray(pushFormation) && pushFormation.length > 0 ? pushFormation[0].pusher : null);
        const currentPlayerId = this.game.playerManager.currentPlayerId;
        const currentPoints = this.game.playerManager.getActionPoints(currentPlayerId);
        if (pusher && currentPoints < 2) {
            if (this.game.displayManager) this.game.displayManager.showMessage('行动点不足！壮汉投掷需要 2 行动点');
            return false;
        }
        // 先登记唯一一次 attack 意图，再执行本地乐观位移；被推单位不会再经 forceMovePiece 误发 move。
        this._sendThrowAttackIntent(pusher, targetRow, targetCol);
        
        // 落点预检通过后再统一执行：先推被挤开的单位，再移动被投掷目标（与原先顺序一致）。
        for (const m of pendingBlockerMoves) {
            this.safeMovePiece(m.piece, m.fromRow, m.fromCol, m.toRow, m.toCol);
        }
        if (actualFinalRow !== target.row || actualFinalCol !== target.col) {
            this.safeMovePiece(target, target.row, target.col, actualFinalRow, actualFinalCol);
        }
        
        if (pusher) {
            this.game.playerManager.consumeActionPoints(currentPlayerId, 2);
        }
        
        this.playThrowAnimation(target, target.row, target.col, actualFinalRow, actualFinalCol, pushDirection);
        
        this.game.updateGameInfo();
        
        return true;
    }
    
    playThrowAnimation(target, startRow, startCol, endRow, endCol, direction) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${startRow}"][data-col="${startCol}"]`) || 
                           piecesLayer.querySelector(`[data-row="${target.row}"][data-col="${target.col}"]`);
        
        if (!pieceElement) return;
        
        // 获取旗杆元素（武器）
        const flagstaffOverlay = pieceElement.querySelector('.flagstaff-overlay');
        
        // 播放武器旋转动画（以右上角为旋转中心，顺时针旋转90度再回来）
        if (flagstaffOverlay) {
            flagstaffOverlay.style.transition = 'transform 0.2s ease-out';
            flagstaffOverlay.style.transformOrigin = 'top right'; // 设置旋转中心为右上角
            flagstaffOverlay.style.transform = 'rotate(90deg)';
            
            setTimeout(() => {
                flagstaffOverlay.style.transition = 'transform 0.2s ease-out';
                flagstaffOverlay.style.transform = 'rotate(0deg)';
                flagstaffOverlay.style.transformOrigin = 'center center'; // 恢复旋转中心
            }, 200);
        }
        
        const cellSize = 30;
        const gap = 2;
        const pitch = cellSize + gap;
        // 26px 棋子在 32px 格中居中（偏移 3px），动画起止点与真实渲染位置一致
        const pieceOffset = (pitch - 26) / 2;
        
        // 计算起始和结束位置（像素）
        const startX = startCol * pitch + pieceOffset;
        const startY = startRow * pitch + pieceOffset;
        const endX = endCol * pitch + pieceOffset;
        const endY = endRow * pitch + pieceOffset;
        
        // 计算抛物线参数（参考植物大战僵尸的投掷效果）
        const duration = 500; // 动画持续时间（毫秒）
        const arcHeight = 60; // 抛物线高度（像素）
        
        // 使用抛物线动画
        const startTime = Date.now();
        
        const animate = () => {
            const elapsed = Date.now() - startTime;
            const progress = Math.min(elapsed / duration, 1);
            
            // x轴：线性移动（从起点到终点）
            const currentX = startX + (endX - startX) * progress;
            
            // y轴：抛物线运动（先向上再向下）
            // 使用抛物线公式：y = startY + (endY - startY) * progress - arcHeight * 4 * progress * (1 - progress)
            const currentY = startY + (endY - startY) * progress - arcHeight * 4 * progress * (1 - progress);
            
            // 根据抛物线高度调整缩放（向上时变大，向下时变小）
            // 使用正弦函数模拟高度变化
            const heightFactor = Math.sin(progress * Math.PI);
            const scale = 1 + heightFactor * 0.3;
            
            // 应用变换
            pieceElement.style.transition = 'none';
            pieceElement.style.left = `${currentX}px`;
            pieceElement.style.top = `${currentY}px`;
            pieceElement.style.transform = `scale(${scale})`;
            pieceElement.style.zIndex = '100'; // 提高z-index确保在动画时显示在最上层
            
            if (progress < 1) {
                requestAnimationFrame(animate);
            } else {
                // 动画结束，更新最终位置
                pieceElement.style.transition = 'transform 0.2s ease-out';
                pieceElement.style.transform = 'scale(1)';
                pieceElement.style.zIndex = '';
                this.game.updatePiecePosition(pieceElement, endRow, endCol);
            }
        };
        
        // 开始动画
        requestAnimationFrame(animate);
    }
    
    applyImpactEffect(attacker, target, targetRow, targetCol, damage) {
        // 获取攻击者（大力士）的冲击状态的点数
        const impactValue = this.game.statusManager.getStatusValue(attacker, StatusManager.STATUS_TYPES.IMPACT) || 1;
        
        // 获取攻击者的方向
        const directionOffsets = {
            'right': { row: 0, col: 1 },
            'left': { row: 0, col: -1 },
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 },
            'up-left': { row: -1, col: -1 },
            'up-right': { row: -1, col: 1 },
            'down-left': { row: 1, col: -1 },
            'down-right': { row: 1, col: 1 }
        };
        
        const attackerDir = attacker.direction || 'right';
        const offset = directionOffsets[attackerDir] || { row: 0, col: 1 };
        
        // 根据用户澄清：冲击效果是把被攻击单位推开，方向与攻击方向相反
        // 如果攻击者面向右方，攻击方向是右方，但冲击效果把目标推向左方（与攻击方向相反）
        // 但用户说实际上应该向右方移动，这可能意味着冲击方向与攻击者方向相同
        // 让我们按用户说明：面向右方的单位攻击，被攻击单位向右方移动
        const pushRowOffset = offset.row;
        const pushColOffset = offset.col;
        
        let pushDirectionStr = '';
        if (pushRowOffset === 0 && pushColOffset === 1) pushDirectionStr = 'right';
        else if (pushRowOffset === 0 && pushColOffset === -1) pushDirectionStr = 'left';
        else if (pushRowOffset === -1 && pushColOffset === 0) pushDirectionStr = 'up';
        else if (pushRowOffset === 1 && pushColOffset === 0) pushDirectionStr = 'down';
        else if (pushRowOffset === -1 && pushColOffset === -1) pushDirectionStr = 'up-left';
        else if (pushRowOffset === -1 && pushColOffset === 1) pushDirectionStr = 'up-right';
        else if (pushRowOffset === 1 && pushColOffset === -1) pushDirectionStr = 'down-left';
        else if (pushRowOffset === 1 && pushColOffset === 1) pushDirectionStr = 'down-right';
        
        const impactResistance = this.game.statusManager.getImpactResistance(target);
        const effectiveImpactValue = Math.max(0, impactValue - impactResistance);
        
        if (effectiveImpactValue <= 0) {
            return;
        }
        
        const finalRow = targetRow + pushRowOffset * effectiveImpactValue;
        const finalCol = targetCol + pushColOffset * effectiveImpactValue;
        
        let canMove = true;
        let actualFinalRow = targetRow;
        let actualFinalCol = targetCol;
        
        for (let i = 1; i <= impactValue; i++) {
            const checkRow = targetRow + pushRowOffset * i;
            const checkCol = targetCol + pushColOffset * i;
            
            if (checkRow < 0 || checkRow >= this.game.gridSizeY || 
                checkCol < 0 || checkCol >= this.game.gridSizeX) {
                actualFinalRow = targetRow + pushRowOffset * (i - 1);
                actualFinalCol = targetCol + pushColOffset * (i - 1);
                canMove = false;
                break;
            }
            
            const unitInPath = this.game.grid[checkRow][checkCol];
            if (unitInPath) {
                actualFinalRow = targetRow + pushRowOffset * (i - 1);
                actualFinalCol = targetCol + pushColOffset * (i - 1);
                canMove = false;
                break;
            }
            
            if (i === impactValue) {
                actualFinalRow = checkRow;
                actualFinalCol = checkCol;
            }
        }
        
        // 轻骑兵不能进入山脉格：落点预检失败时按“推不动”处理（走下方 else 的眩晕兜底），
        // 不移动、不改 grid/DOM，避免半完成位移。
        if (canMove && target && target.type === 'cavalry' &&
            ((actualFinalRow !== targetRow) || (actualFinalCol !== targetCol))) {
            const gm = this.game.gridManager;
            const cd = gm && typeof gm.getCellData === 'function' ? gm.getCellData(actualFinalRow, actualFinalCol) : null;
            if (cd && cd.terrainType === 'mountain') {
                canMove = false;
                actualFinalRow = targetRow;
                actualFinalCol = targetCol;
            }
        }
        
        if (canMove && ((actualFinalRow !== targetRow) || (actualFinalCol !== targetCol))) {
            this.safeMovePiece(target, targetRow, targetCol, actualFinalRow, actualFinalCol);
        } else {
            const shieldBearer = this._getShieldBearer(target, attacker);
            if (!shieldBearer) {
                const currentStunValue = this.game.statusManager.getStatusValue(target, StatusManager.STATUS_TYPES.STUNNED) || 0;
                this.game.statusManager.addStatus(target, StatusManager.STATUS_TYPES.STUNNED, currentStunValue + 1);
            }
        }
        
        const behindRow = actualFinalRow + offset.row;
        const behindCol = actualFinalCol + offset.col;
        
        if (behindRow >= 0 && behindRow < this.game.gridSizeY && 
            behindCol >= 0 && behindCol < this.game.gridSizeX) {
            
            const unitBehind = this.game.grid[behindRow][behindCol];
            if (unitBehind && unitBehind.player !== attacker.player) {
                this.applyDamage(unitBehind, damage, attacker);
            }
        }
    }
    
    showAttackIndicators(pieceOrPieces) {
        const pieces = (Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces])
            .filter(p => p && p.type === 'strongman');
        if (pieces.length === 0) {
            this.clearOwnIndicators();
            return 0;
        }

        const pushStyle = { backgroundColor: 'rgba(0, 255, 0, 0.3)', border: '2px solid green' };
        const attackStyle = { backgroundColor: 'rgba(255, 0, 0, 0.3)', border: '2px solid red' };
        const cells = [];
        for (const piece of pieces) {
            const pushFormation = this.checkPushFormation(piece);
            if (pushFormation) {
                const targets = Array.isArray(pushFormation) ? pushFormation : [pushFormation];
                for (const target of targets) {
                    cells.push({ row: target.targetRow, col: target.targetCol, style: pushStyle });
                }
            } else if (this.canAttack(piece)) {
                for (const target of this.getAttackTargets(piece)) {
                    cells.push({ row: target.row, col: target.col, style: attackStyle });
                }
            }
        }
        return this.showRangeCells(cells, { className: 'strongman-attack-indicator' });
    }
    
    checkPushFormation(piece) {
        if (!piece || piece.type !== 'strongman') return null;
        
        if (piece.formations && piece.formations.size > 0) {
            for (const [formationId, formationType] of piece.formations) {
                if (formationType === 'strongman_throw') {
                    const parts = formationId.split('-');
                    if (parts.length >= 3) {
                        const pos1Str = parts[1];
                        const pos2Str = parts[2];
                        
                        const [pos1Row, pos1Col] = pos1Str.split(',').map(Number);
                        const [pos2Row, pos2Col] = pos2Str.split(',').map(Number);
                        
                        const currentRow = piece.row;
                        const currentCol = piece.col;
                        
                        let otherRow, otherCol;
                        if (currentRow === pos1Row && currentCol === pos1Col) {
                            otherRow = pos2Row;
                            otherCol = pos2Col;
                        } else if (currentRow === pos2Row && currentCol === pos2Col) {
                            otherRow = pos1Row;
                            otherCol = pos1Col;
                        } else {
                            continue;
                        }
                        
                        if (currentCol === otherCol) {
                            const emptyRow = Math.min(currentRow, otherRow) + Math.abs(otherRow - currentRow) / 2;
                            const emptyCol = currentCol;
                            
                            const leftTarget = emptyCol > 0 ? this.game.grid[emptyRow]?.[emptyCol - 1] : null;
                            const rightTarget = emptyCol < this.game.gridSizeX - 1 ? this.game.grid[emptyRow]?.[emptyCol + 1] : null;
                            
                            const possibleTargets = [];
                            
                            if (leftTarget) {
                                possibleTargets.push({
                                    formationType: 'push_formation',
                                    pusher: piece,
                                    target: leftTarget,
                                    targetRow: leftTarget.row,
                                    targetCol: leftTarget.col,
                                    pushDirection: 'right',
                                    pushDistance: 6,
                                    priority: (leftTarget.player === piece.player) ? 1 : 2
                                });
                            }
                            
                            if (rightTarget) {
                                possibleTargets.push({
                                    formationType: 'push_formation',
                                    pusher: piece,
                                    target: rightTarget,
                                    targetRow: rightTarget.row,
                                    targetCol: rightTarget.col,
                                    pushDirection: 'left',
                                    pushDistance: 6,
                                    priority: (rightTarget.player === piece.player) ? 1 : 2
                                });
                            }
                            
                            possibleTargets.sort((a, b) => {
                                if (a.priority !== b.priority) {
                                    return a.priority - b.priority;
                                }
                                return a.target.col - b.target.col;
                            });
                            
                            if (possibleTargets.length > 0) {
                                const result = possibleTargets.map(target => {
                                    const { priority, ...cleanTarget } = target;
                                    return cleanTarget;
                                });
                                return result;
                            }
                        } 
                        else if (currentRow === otherRow) {
                            const emptyRow = currentRow;
                            const emptyCol = Math.min(currentCol, otherCol) + Math.abs(otherCol - currentCol) / 2;
                            
                            const upTarget = emptyRow > 0 ? this.game.grid[emptyRow - 1]?.[emptyCol] : null;
                            const downTarget = emptyRow < this.game.gridSizeY - 1 ? this.game.grid[emptyRow + 1]?.[emptyCol] : null;
                            
                            const possibleTargets = [];
                            
                            if (upTarget) {
                                possibleTargets.push({
                                    formationType: 'push_formation',
                                    pusher: piece,
                                    target: upTarget,
                                    targetRow: upTarget.row,
                                    targetCol: upTarget.col,
                                    pushDirection: 'down',
                                    pushDistance: 6,
                                    priority: (upTarget.player === piece.player) ? 1 : 2
                                });
                            }
                            
                            if (downTarget) {
                                possibleTargets.push({
                                    formationType: 'push_formation',
                                    pusher: piece,
                                    target: downTarget,
                                    targetRow: downTarget.row,
                                    targetCol: downTarget.col,
                                    pushDirection: 'up',
                                    pushDistance: 6,
                                    priority: (downTarget.player === piece.player) ? 1 : 2
                                });
                            }
                            
                            possibleTargets.sort((a, b) => {
                                if (a.priority !== b.priority) {
                                    return a.priority - b.priority;
                                }
                                return b.target.row - a.target.row;
                            });
                            
                            if (possibleTargets.length > 0) {
                                const result = possibleTargets.map(target => {
                                    const { priority, ...cleanTarget } = target;
                                    return cleanTarget;
                                });
                                return result;
                            }
                        }
                    }
                }
            }
        }
        
        return null;
    }
    
    checkHorizontalPushFormation(piece) {
        // 这个方法现在是辅助方法，用于内部逻辑
        return null; // 已经整合到checkPushFormation中
    }
    
    checkVerticalPushFormation(piece) {
        // 这个方法现在是辅助方法，用于内部逻辑
        return null; // 已经整合到checkPushFormation中
    }
    
    canPush(piece) {
        if (piece.type !== 'strongman') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.game.statusManager.isStunned(piece)) return false;
        
        return this.checkPushFormation(piece) !== null;
    }
    
    executePush(piece) {
        if (!this.canPush(piece)) return false;
        
        const pieceKey = piece.id;
        if (this.usedThisTurn.has(pieceKey)) {
            return false;
        }
        
        const pushFormation = this.checkPushFormation(piece);
        if (!pushFormation) return false;
        
        const { target, pushDirection, pushDistance } = pushFormation;
        
        const directionOffsets = {
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 },
            'left': { row: 0, col: -1 },
            'right': { row: 0, col: 1 }
        };
        
        const offset = directionOffsets[pushDirection];
        let finalRow = target.row;
        let finalCol = target.col;
        let blocked = false;
        let blockingPiece = null;
        
        for (let i = 1; i <= pushDistance; i++) {
            const checkRow = target.row + offset.row * i;
            const checkCol = target.col + offset.col * i;
            
            if (checkRow < 0 || checkRow >= this.game.gridSizeY ||
                checkCol < 0 || checkCol >= this.game.gridSizeX) {
                finalRow = target.row + offset.row * (i - 1);
                finalCol = target.col + offset.col * (i - 1);
                break;
            }
            
            const cellContent = this.game.grid[checkRow][checkCol];
            if (cellContent) {
                blocked = true;
                blockingPiece = cellContent;
                finalRow = target.row + offset.row * (i - 1);
                finalCol = target.col + offset.col * (i - 1);
                break;
            }
            
            finalRow = checkRow;
            finalCol = checkCol;
        }
        
        this.game.grid[target.row][target.col] = null;
        
        if (blocked && blockingPiece) {
            const knockbackRow = blockingPiece.row + offset.row;
            const knockbackCol = blockingPiece.col + offset.col;
            
            if (knockbackRow >= 0 && knockbackRow < this.game.gridSizeY &&
                knockbackCol >= 0 && knockbackCol < this.game.gridSizeX &&
                !this.game.grid[knockbackRow][knockbackCol]) {
                
                this.game.grid[blockingPiece.row][blockingPiece.col] = null;
                this.game.grid[knockbackRow][knockbackCol] = blockingPiece;
                blockingPiece.row = knockbackRow;
                blockingPiece.col = knockbackCol;
                
                this.updatePiecePosition(blockingPiece, knockbackRow, knockbackCol);
            }
        }
        
        this.game.grid[finalRow][finalCol] = target;
        target.row = finalRow;
        target.col = finalCol;
        
        this.updatePiecePosition(target, finalRow, finalCol);
        
        this.usedThisTurn.add(pieceKey);
        this.game.updateGameInfo();
        
        return true;
    }
    
    updatePiecePosition(piece, newRow, newCol) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`) ||
                            piecesLayer.querySelector(`[data-piece-id="${piece.id}"]`);
        
        if (pieceElement) {
            // 历史遗留 40px 格距（真实 32px）；与 displayManager.updatePiecePosition 保持一致
            const gridCfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.GRID) || {};
            const pitch = (gridCfg.CELL_SIZE || 30) + (gridCfg.GAP != null ? gridCfg.GAP : 2);
            if (this.game.displayManager && typeof this.game.displayManager.updatePiecePosition === 'function') {
                this.game.displayManager.updatePiecePosition(pieceElement, newRow, newCol, newRow, newCol);
            } else {
                pieceElement.style.left = `${newCol * pitch + (pitch - 26) / 2}px`;
                pieceElement.style.top = `${newRow * pitch + (pitch - 26) / 2}px`;
            }
            pieceElement.dataset.row = newRow;
            pieceElement.dataset.col = newCol;
        }
    }
    
    getSelectedStrongmen() {
        const strongmen = [];
        
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            for (const unit of this.game.selectedPieces) {
                const piece = this.game.grid[unit.row][unit.col];
                if (piece && piece.type === 'strongman' && 
                    piece.player === this.game.playerManager.currentPlayerId) {
                    strongmen.push(piece);
                }
            }
        } else if (this.game.selectedPiece) {
            const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
            if (piece && piece.type === 'strongman' && 
                piece.player === this.game.playerManager.currentPlayerId) {
                strongmen.push(piece);
            }
        }
        
        return strongmen;
    }
    
    handleAttackKey(selectedUnits = null) {
        let strongmen;
        
        if (selectedUnits) {
            // 如果提供了选中的单位，从中筛选大力士
            strongmen = selectedUnits.filter(u => u.type === 'strongman');
        } else {
            // 否则使用旧的方法
            strongmen = this.getSelectedStrongmen();
        }
        
        if (strongmen.length === 0) {
            return false;
        }
        
        let performedAction = false;
        
        for (const piece of strongmen) {
            const pushFormation = this.checkPushFormation(piece);
            if (pushFormation) {
                const pusherFormationIds = piece.formations ? Array.from(piece.formations.keys()).filter(id => id.startsWith('strongman_throw')) : [];
                if (pusherFormationIds.length > 0) {
                    const formationId = pusherFormationIds[0];
                    if (this.throwUsedThisTurn.has(formationId)) {
                        continue;
                    }
                }
                
                const result = this.executeThrowAction(pushFormation);
                
                if (result && pusherFormationIds.length > 0) {
                    const formationId = pusherFormationIds[0];
                    this.throwUsedThisTurn.add(formationId);
                    if (this.game.formationManager && this.game.formationManager.markFormationAttackByRawId) {
                        this.game.formationManager.markFormationAttackByRawId(formationId);
                    }
                if (this.game.formationManager && this.game.formationManager.markFormationAttackByRawId) {
                    this.game.formationManager.markFormationAttackByRawId(formationId);
                }
                }
                
                if (result) {
                    this.playAttackAnimation(piece);
                    performedAction = true;
                }
            } else if (this.canAttack(piece)) {
                if (this.executeAttack(piece)) {
                    this.playAttackAnimation(piece);
                    performedAction = true;
                }
            }
        }
        
        return performedAction;
    }
    
    getStrongmenByPlayer(player) {
        const strongmen = [];
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.type === 'strongman' && piece.player === player && !piece.isDead) {
                    strongmen.push(piece);
                }
            }
        }
        return strongmen;
    }
}

window.StrongmanManager = StrongmanManager;
