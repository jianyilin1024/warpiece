class CavalryManager extends UnitManager {
    static UNIT_TYPE = 'cavalry';

    executeSpace(piece) {
        return this.attack(piece);
    }

    static ATTACK_FX = { selector: '.weapon-overlay', transform: 'scale(1.2)', restore: 'scale(1)' };

    constructor(game) {
        super(game);
        this.cavalryModes = new Map();
        
        this.initEventListeners();
    }

    
    updatePieceVisuals(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) return;
        
        const weaponOverlay = pieceElement.querySelector('.weapon-overlay');
        const bowFlash = pieceElement.querySelector('.bow-flash');
        
        const direction = piece.direction || 'right';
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
        
        if (piece.cavalryMode === 'melee') {
            if (weaponOverlay) {
                weaponOverlay.style.backgroundImage = `url(images/armor%20and%20weapon/machete.png)`;
                weaponOverlay.style.display = 'block';
                weaponOverlay.style.transform = 'none';
            }
            if (bowFlash) {
                bowFlash.style.display = 'none';
            }
        } else {
            if (weaponOverlay) {
                weaponOverlay.style.backgroundImage = `url(images/armor%20and%20weapon/bow_flash/bow_flash_0.png)`;
                weaponOverlay.style.display = 'block';
                weaponOverlay.style.transform = `rotate(${rotationMap[direction] || '0deg'})`;
                weaponOverlay.style.transformOrigin = 'center center';
            }
            if (bowFlash) {
                bowFlash.style.display = 'none';
            }
        }
    }
    
    /** 切换骑射/近战模式的前置规则（客户端乐观执行与服务端权威共用） */
    canToggleCavalryMode(piece) {
        if (!piece || piece.type !== 'cavalry') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (piece.health <= 0) return false;
        const pieceId = piece.id;
        const maxMoves = piece.moveSpeed + (piece.extraMoves || 0);
        const currentMoves = this.game.movementManager.getPieceMoves(pieceId) || 0;
        if (currentMoves >= maxMoves) return false;
        // 首次切模式按一次移动结算行动点；AP 不足时应在改状态/扣点前拒绝
        if (!this.game.movementManager.movedPieces.has(pieceId) && !this.game.chargeForwardActive) {
            const cost = this.game.movementManager.getActionPointCost(piece);
            if (this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId) < cost) return false;
        }
        return true;
    }

    toggleCavalryMode(piece, options) {
        if (!this.canToggleCavalryMode(piece)) {
            return false;
        }
        const opts = options || {};
        const skipVisual = !!(opts.skipVisual || this.game.isServerMode);
        const pieceId = piece.id;
        const currentMode = piece.cavalryMode === 'archer'
            ? 'archer'
            : (this.cavalryModes.get(pieceId) || 'melee');
        const newMode = currentMode === 'melee' ? 'archer' : 'melee';

        piece.cavalryMode = newMode;
        this.cavalryModes.set(pieceId, newMode);
        this.updatePieceStats(piece);
        if (!skipVisual) this.updatePieceVisuals(piece);

        if (!this.game.movementManager.pieceMoves[pieceId]) {
            this.game.movementManager.pieceMoves[pieceId] = 0;
        }
        this.game.movementManager.pieceMoves[pieceId]++;

        if (!this.game.movementManager.movedPieces.has(pieceId)) {
            const paid = this.game.movementManager.consumeActionPointsForPiece(piece);
            if (paid === false) {
                // 回滚模式与属性，避免“没扣到 AP 却切换成功”
                piece.cavalryMode = currentMode;
                this.cavalryModes.set(pieceId, currentMode);
                this.updatePieceStats(piece);
                if (!skipVisual) this.updatePieceVisuals(piece);
                this.game.movementManager.pieceMoves[pieceId]--;
                return false;
            }
            this.game.movementManager.movedPieces.add(pieceId);
        }

        this.game.movementManager.hasMovedPiece = true;
        this.game.updateGameInfo();

        // 联机权威：本地乐观切换后上报目标模式（服务端会走同一规则并快照回来；
        // 此前没发意图，导致服务端仍是 melee，随后的骑射 attack 被误判非法）。
        if (!this.game.isServerMode && this.game.isOnlineMode && this.game.authorityMode &&
            this.game.onlineBattle && this.game.onlineBattle.connected &&
            typeof this.game.onlineBattle.sendIntent === 'function' &&
            !(this.game.onlineSync && this.game.onlineSync._receiving)) {
            this.game.onlineBattle.sendIntent({
                type: 'toggleCavalry',
                from: { row: piece.row, col: piece.col },
                mode: newMode
            });
        }
        return true;
    }
    

    
    getMeleeAttackRange(piece) {
        if (!piece || !piece.direction) return [];
        
        const targets = [];
        
        const directionOffsets = {
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 },
            'left': { row: 0, col: -1 },
            'right': { row: 0, col: 1 },
            'up-left': { row: -1, col: -1 },
            'up-right': { row: -1, col: 1 },
            'down-left': { row: 1, col: -1 },
            'down-right': { row: 1, col: 1 }
        };
        
        const offset = directionOffsets[piece.direction];
        if (!offset) return [];
        
        const validTargets = [];
        
        if (piece.direction === 'up' || piece.direction === 'down') {
            validTargets.push(
                { row: offset.row, col: offset.col - 1 },
                { row: offset.row, col: offset.col },
                { row: offset.row, col: offset.col + 1 }
            );
        } else if (piece.direction === 'left' || piece.direction === 'right') {
            validTargets.push(
                { row: offset.row - 1, col: offset.col },
                { row: offset.row, col: offset.col },
                { row: offset.row + 1, col: offset.col }
            );
        } else {
            validTargets.push({ row: offset.row, col: offset.col });
        }
        
        for (const targetOffset of validTargets) {
            const targetRow = piece.row + targetOffset.row;
            const targetCol = piece.col + targetOffset.col;
            
            if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                targetCol >= 0 && targetCol < this.game.gridSizeX) {
                const targetPiece = this.game.grid[targetRow][targetCol];
                if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                    targets.push({
                        row: targetRow,
                        col: targetCol,
                        piece: targetPiece,
                        distance: 1
                    });
                }
            }
        }
        
        return targets;
    }
    
    getArcherAttackRange(piece) {
        if (!piece || !piece.direction) return [];
        
        const offset = this.getDirectionOffset(piece.direction);
        const targets = [];
        const fireType = piece.fireType || 'direct';
        
        for (let i = 1; i <= 12; i++) {
            const targetRow = piece.row + offset.row * i;
            const targetCol = piece.col + offset.col * i;
            
            if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                targetCol < 0 || targetCol >= this.game.gridSizeX) {
                break;
            }
            
            const targetPiece = this.game.grid[targetRow][targetCol];
            
            if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player !== piece.player) {
                    targets.push({
                        row: targetRow,
                        col: targetCol,
                        piece: targetPiece,
                        distance: i
                    });
                    break;
                } else {
                    continue;
                }
            }
        }
        
        return targets;
    }
    
    showAttackIndicators(piece) {
        if (!piece || !piece.direction) {
            this.clearOwnIndicators();
            return 0;
        }
        return piece.cavalryMode === 'melee'
            ? this.showMeleeAttackIndicators(piece)
            : this.showArcherAttackIndicators(piece);
    }

    showMeleeAttackIndicators(piece) {
        const offset = this.getDirectionOffset(piece.direction);
        const offsets = [];
        if (piece.direction === 'up' || piece.direction === 'down') {
            offsets.push(
                { row: offset.row, col: offset.col - 1 },
                { row: offset.row, col: offset.col },
                { row: offset.row, col: offset.col + 1 }
            );
        } else if (piece.direction === 'left' || piece.direction === 'right') {
            offsets.push(
                { row: offset.row - 1, col: offset.col },
                { row: offset.row, col: offset.col },
                { row: offset.row + 1, col: offset.col }
            );
        } else {
            offsets.push({ row: offset.row, col: offset.col });
        }

        const enemyStyle = { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.4)' };
        const cells = offsets.map(o => {
            const row = piece.row + o.row;
            const col = piece.col + o.col;
            const rowData = this.game.grid[row];
            const target = rowData && rowData[col];
            const isEnemy = target && !target.isDead && target.player !== piece.player;
            return { row, col, style: isEnemy ? enemyStyle : {} };
        });

        return this.showRangeCells(cells, {
            className: 'attack-indicator cavalry-attack-indicator',
            baseStyle: {
                left: '-1px', top: '-1px', width: '30px', height: '30px',
                border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.3)', zIndex: '1'
            }
        });
    }

    showArcherAttackIndicators(piece) {
        if (!['up', 'down', 'left', 'right'].includes(piece.direction)) {
            this.clearOwnIndicators();
            return 0;
        }
        const offset = this.getDirectionOffset(piece.direction);
        const enemyStyle = { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.4)' };
        const cells = [];
        for (let i = 1; i <= 12; i++) {
            const row = piece.row + offset.row * i;
            const col = piece.col + offset.col * i;
            if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) break;
            const rowData = this.game.grid[row];
            const target = rowData && rowData[col];
            const isEnemy = target && !target.isDead && target.player !== piece.player;
            cells.push({ row, col, style: isEnemy ? enemyStyle : {} });
        }
        return this.showRangeCells(cells, {
            className: 'attack-indicator cavalry-attack-indicator',
            baseStyle: {
                left: '-1px', top: '-1px', width: '30px', height: '30px',
                border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.3)', zIndex: '1'
            }
        });
    }

    
    attack(piece) {
        if (!piece || piece.health <= 0) {
            return false;
        }
        
        if (piece.player !== this.game.playerManager.currentPlayerId) {
            return false;
        }
        
        const pieceKey = piece.id;
        
        if (this.usedThisTurn.has(pieceKey)) {
            return false;
        }
        
        if (this.game.statusManager.isStunned(piece)) {
            return false;
        }
        
        if (piece.cavalryMode === 'melee') {
            return this.meleeAttack(piece);
        } else {
            return this.archerAttack(piece);
        }
    }
    
    meleeAttack(piece) {
        const targets = this.getMeleeAttackRange(piece);
        
        if (targets.length === 0) {
            return false;
        }
        
        const pieceKey = piece.id;
        
        const damage = piece.attackPower || 8;
        
        this.playAttackAnimation(piece);
        
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: damage
        });
        
        if (attackResults.totalDamage > 0) {
            this.usedThisTurn.add(pieceKey);
            this.game.playerManager.consumeActionPoints(piece.player, 1);
        }
        
        this.game.checkGameEnd();
        this.game.updateGameInfo();
        
        return attackResults.totalDamage > 0;
    }
    
    archerAttack(piece) {
        const targets = this.getArcherAttackRange(piece);
        
        if (targets.length === 0) {
            return false;
        }
        
        const target = targets[0];
        
        const pieceKey = piece.id;
        
        const damage = piece.attackPower || 8;
        
        this.playArcherAttackAnimation(piece, target.row, target.col, () => {
            const attackResults = this.emitAttackToCells(piece, [target], {
                baseDamage: damage,
                isRangedAttack: true,
                skipArmorPenetration: true
            });
            
            this.game.checkGameEnd();
            this.game.updateGameInfo();
        });
        
        this.usedThisTurn.add(pieceKey);
        
        this.game.playerManager.consumeActionPoints(piece.player, 1);
        
        return true;
    }


    
    playArcherAttackAnimation(piece, targetRow, targetCol, callback) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) {
            if (callback) callback();
            return;
        }
        
        const bowFlash = pieceElement.querySelector('.bow-flash');
        if (!bowFlash) {
            if (callback) callback();
            return;
        }
        
        bowFlash.style.display = 'block';
        
        const direction = piece.direction || 'right';
        const rotationMap = {
            'right': '0deg',
            'down': '90deg',
            'left': '180deg',
            'up': '270deg'
        };
        
        bowFlash.style.transform = `rotate(${rotationMap[direction] || '0deg'})`;
        bowFlash.style.transformOrigin = 'center center';
        
        const frames = [
            'images/armor and weapon/bow_flash/bow_flash_1.png',
            'images/armor and weapon/bow_flash/bow_flash_2.png',
            'images/armor and weapon/bow_flash/bow_flash_3.png',
            'images/armor and weapon/bow_flash/bow_flash_4.png'
        ];
        
        let frameIndex = 0;
        const frameDuration = 80;
        
        const playNextFrame = () => {
            if (frameIndex < frames.length) {
                bowFlash.src = frames[frameIndex];
                frameIndex++;
                setTimeout(playNextFrame, frameDuration);
            } else {
                bowFlash.src = 'images/armor and weapon/bow_flash/bow_flash_0.png';
                this.fireArrow(piece, targetRow, targetCol, callback);
            }
        };
        
        playNextFrame();
    }
    
    fireArrow(piece, targetRow, targetCol, callback) {
        const rotation = Math.atan2(targetRow - piece.row, targetCol - piece.col) * 180 / Math.PI;
        return this.flyProjectile({
            image: 'images/armor and weapon/bow_flash/arrow.png',
            className: 'arrow-projectile',
            fromRow: piece.row, fromCol: piece.col,
            toRow: targetRow, toCol: targetCol,
            rotation,
            onDone: callback
        });
    }

    
    updatePieceStats(piece) {
        if (piece.cavalryMode === 'melee') {
            piece.attackPower = 8;
            piece.armorPenetration = 4;
        } else {
            piece.attackPower = 6;
            piece.armorPenetration = 0;
        }
    }
}

window.CavalryManager = CavalryManager;
