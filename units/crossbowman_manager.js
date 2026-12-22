class CrossbowmanManager extends UnitManager {
    static ATTACK_FRAMES = {
        selector: '.crossbow-flash',
        frames: [
            'images/armor and weapon/crossbow_flash/crossbow_6.png',
            'images/armor and weapon/crossbow_flash/crossbow_5.png',
            'images/armor and weapon/crossbow_flash/crossbow_4.png',
            'images/armor and weapon/crossbow_flash/crossbow_3.png',
            'images/armor and weapon/crossbow_flash/crossbow_2.png',
            'images/armor and weapon/crossbow_flash/crossbow_1.png'
        ],
        frameMs: 50,
        restore: 'images/armor and weapon/crossbow_flash/crossbow_1.png'
    };

    constructor(game) {
        super(game);
        this.attackingCrossbowmen = new Set();
        
        this.initEventListeners();
    }
    
    resetTurnUsage() {
        super.resetTurnUsage();
        this.attackingCrossbowmen.clear();
        this.resetPieceFlags('crossbowman', ['crossbowmanSpacePressedThisTurn']);
    }
    
    getCrossbowmanState(piece) {
        if (piece.crossbowmanState === undefined) {
            piece.crossbowmanState = 0;
        }
        return piece.crossbowmanState;
    }
    
    setCrossbowmanState(piece, state) {
        piece.crossbowmanState = state;
    }

    /** 直线扫描（攻击范围与指示器共用；高地阻挡，先判盾牌再判建筑） */
    scanCrossbowRay(piece) {
        const cells = [];
        const targets = [];
        if (!piece || !piece.direction) return { cells, targets };

        const offset = this.getDirectionOffset(piece.direction);
        const enemyPlayer = piece.player === 1 ? 2 : 1;
        const attackerHeight = piece.height || 0;

        for (let i = 1; i <= 16; i++) {
            const row = piece.row + offset.row * i;
            const col = piece.col + offset.col * i;
            if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) break;

            if (this.game.gridManager) {
                const cellData = this.game.gridManager.getCellData(row, col);
                if (cellData && typeof cellData.height === 'number' && cellData.height > attackerHeight) break;
            }

            const info = { row, col, distance: i, kind: 'empty' };
            const targetPiece = this.game.grid[row] && this.game.grid[row][col];
            const shieldBearer = this.game.battleManager
                ? this.game.battleManager.checkShieldProtectionAtPosition(row, col, piece)
                : null;
            const isBase = this.game.isPositionInBase(row, col, enemyPlayer);
            const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(row, col);

            if (shieldBearer && shieldBearer.player !== piece.player) {
                info.kind = 'shield';
                info.type = 'shield';
                info.shieldBearer = shieldBearer;
            } else if (isBase) {
                info.kind = 'base';
                info.type = 'base';
            } else if (trainingCamp && trainingCamp.player === enemyPlayer) {
                info.kind = 'trainingCamp';
                info.type = 'trainingCamp';
                info.trainingCampId = trainingCamp.id;
            } else if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player === piece.player) {
                    cells.push(info);
                    continue;
                }
                info.kind = 'unit';
                info.piece = targetPiece;
            }

            cells.push(info);
            if (info.kind !== 'empty') {
                targets.push(info);
                break;
            }
        }
        return { cells, targets };
    }

    getAttackRange(piece) {
        if (!piece || !piece.direction) return [];
        if (this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece)) {
            return this.getFlexibleShotTargets(piece);
        }
        return this.scanCrossbowRay(piece).targets;
    }

    showAttackIndicators(piece) {
        if (!piece) return 0;
        const selected = this.game.selectedPiece;
        const isSelected = selected && selected.row === piece.row && selected.col === piece.col;
        if (!isSelected || this.getCrossbowmanState(piece) !== 1) {
            this.clearOwnIndicators();
            return 0;
        }
        if (this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece)) {
            return this.showFlexibleShotIndicators(piece);
        }

        const colorByKind = {
            shield: { border: '2px solid #4169E1', backgroundColor: 'rgba(65, 105, 225, 0.4)' },
            base: { border: '2px solid #ff6600', backgroundColor: 'rgba(255, 102, 0, 0.4)' },
            trainingCamp: { border: '2px solid #ff6600', backgroundColor: 'rgba(255, 102, 0, 0.4)' },
            unit: { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.4)' }
        };
        const cells = this.scanCrossbowRay(piece).cells
            .map(c => ({ row: c.row, col: c.col, style: colorByKind[c.kind] || {} }));
        return this.showRangeCells(cells, {
            className: 'attack-indicator crossbowman-attack-indicator',
            baseStyle: {
                left: '-1px', top: '-1px', width: '30px', height: '30px',
                border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.3)', zIndex: '1'
            }
        });
    }

    showFlexibleShotIndicators(piece) {
        if (!piece) return 0;
        const cells = this.getFlexibleShotTargets(piece).map(target => ({
            row: target.row,
            col: target.col,
            style: { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.4)' }
        }));
        return this.showRangeCells(cells, {
            className: 'attack-indicator crossbowman-attack-indicator',
            baseStyle: {
                left: '-1px', top: '-1px', width: '30px', height: '30px', zIndex: '1'
            }
        });
    }
    
    
    
    
    handleSpaceKey() {
        if (!this.game.selectedPiece) {
            return false;
        }
        
        const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
        
        if (!piece || piece.type !== 'crossbowman') {
            return false;
        }
        
        if (piece.player !== this.game.playerManager.currentPlayerId) {
            return false;
        }
        
        const pieceId = piece.id;
        
        if (this.attackingCrossbowmen.has(pieceId)) {
            return false;
        }
        
        if (piece.crossbowmanSpacePressedThisTurn) {
            return false;
        }
        
        const currentState = this.getCrossbowmanState(piece);
        
        if (currentState === 0) {
            this.setCrossbowmanState(piece, 1);
            piece.crossbowmanSpacePressedThisTurn = true;
            this.startReload(piece);
            return true;
        } else if (currentState === 1) {
            let targets;
            let isFlexibleShot = false;
            
            if (this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece)) {
                targets = this.getFlexibleShotTargets(piece);
                isFlexibleShot = true;
            } else {
                targets = this.getAttackRange(piece);
            }
            
            if (targets.length === 0) {
                return false;
            }
            
            this.setCrossbowmanState(piece, 0);
            piece.crossbowmanSpacePressedThisTurn = true;
            const nearestTarget = targets[0];
            this.executeAttack(piece, nearestTarget, isFlexibleShot);
            return true;
        }
        
        return false;
    }
    
    getFlexibleShotTargets(piece) {
        if (!piece) return [];
        
        const maxRange = this.game.statusManager ? 
            this.game.statusManager.getFlexibleShotRange(piece) : 16;
        
        const targets = [];
        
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

                targets.push({
                    row: row,
                    col: col,
                    piece: targetPiece,
                    distance: geometricDistance
                });
            }
        }
        
        targets.sort((a, b) => a.distance - b.distance);
        
        return targets;
    }
    
    startReload(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) {
            return;
        }
        
        const crossbowFlash = pieceElement.querySelector('.crossbow-flash');
        if (!crossbowFlash) {
            return;
        }
        
        const frames = [
            'images/armor and weapon/crossbow_flash/crossbow_1.png',
            'images/armor and weapon/crossbow_flash/crossbow_2.png',
            'images/armor and weapon/crossbow_flash/crossbow_3.png',
            'images/armor and weapon/crossbow_flash/crossbow_4.png',
            'images/armor and weapon/crossbow_flash/crossbow_5.png',
            'images/armor and weapon/crossbow_flash/crossbow_6.png'
        ];
        
        let frameIndex = 0;
        const frameDuration = 150;
        
        const playNextFrame = () => {
            if (frameIndex < frames.length) {
                crossbowFlash.src = frames[frameIndex];
                frameIndex++;
                setTimeout(playNextFrame, frameDuration);
            }
        };
        
        playNextFrame();
    }
    
    executeAttackWithCallback(attacker, target, isFlexibleShot = false, callback = null) {
        const pieceId = attacker.id;
        this.attackingCrossbowmen.add(pieceId);
        
        const actionPointsConsumed = this.game.playerManager.consumeActionPoints(attacker.player, 1);
        if (!actionPointsConsumed) {
            this.attackingCrossbowmen.delete(pieceId);
            if (callback) callback();
            return;
        }
        
        const goldConsumed = this.game.playerManager.consumeGold(attacker.player, 6);
        if (!goldConsumed) {
            this.game.playerManager.refundActionPoints(attacker.player, 1);
            this.attackingCrossbowmen.delete(pieceId);
            if (callback) callback();
            return;
        }
        
        const targetInfo = {
            row: target.row,
            col: target.col,
            type: target.type,
            piece: target.piece,
            shieldBearer: target.shieldBearer,
            trainingCampId: target.trainingCampId,
            isFlexibleShot: isFlexibleShot
        };
        
        this.playAttackAnimation(attacker, () => {
            this.fireArrow(attacker, targetInfo, () => {
                const damage = attacker.attackPower || 6;
                
                if (targetInfo.type === 'shield') {
                    // 目标可能是「保护范围里的空格」：盾兵不在该格，必须用扫描时记录的 shieldBearer
                    const shieldBearer = targetInfo.shieldBearer || this.game.grid[targetInfo.row][targetInfo.col];
                    if (!shieldBearer || shieldBearer.isDead || shieldBearer.type !== 'shield_bearer' || shieldBearer.shieldMode !== 'erected') {
                        this.game.checkGameEnd();
                        this.game.updateGameInfo();
                        this.setCrossbowmanState(attacker, 0);
                        this.attackingCrossbowmen.delete(pieceId);
                        if (callback) callback();
                        return;
                    }
                    const result = this.game.battleManager.attackShieldAtPosition(
                        targetInfo.row, targetInfo.col, damage, attacker
                    );
                    this.game.emitOperation('crossbowman_attack', { 
                        attacker, 
                        targetType: 'shield',
                        targetRow: targetInfo.row,
                        targetCol: targetInfo.col,
                        shieldDamage: result.shieldDamage,
                        isFlexibleShot: isFlexibleShot
                    });
                    this.game.checkGameEnd();
                    this.game.updateGameInfo();
                    this.setCrossbowmanState(attacker, 0);
                    this.attackingCrossbowmen.delete(pieceId);
                    if (callback) callback();
                    return;
                }
                
                let armorPenetration = this.game.statusManager ? 
                    this.game.statusManager.getArmorBreakValue(attacker) : 2;
                
                const attackResults = this.emitAttackToCells(attacker, [targetInfo], {
                    baseDamage: damage,
                    isRangedAttack: true,
                    armorPenetration: armorPenetration,
                    showVisualEffect: true
                });
                
                this.game.emitOperation('crossbowman_attack', { 
                    attacker, 
                    targetType: targetInfo.type || (attackResults.hits[0]?.entityType),
                    target: attackResults.hits[0]?.entity,
                    targetRow: targetInfo.row,
                    targetCol: targetInfo.col,
                    isFlexibleShot: isFlexibleShot,
                    damageDealt: attackResults.totalDamage,
                    kills: attackResults.killedUnits.length
                });
                
                this.game.checkGameEnd();
                this.game.updateGameInfo();
                this.setCrossbowmanState(attacker, 0);
                this.attackingCrossbowmen.delete(pieceId);
                if (callback) callback();
            }, isFlexibleShot);
        });
    }
    
    executeAttack(attacker, target, isFlexibleShot = false) {
        this.executeAttackWithCallback(attacker, target, isFlexibleShot, null);
    }
    
    executeEmptyAttack(piece, targetRow, targetCol) {
        const attackRange = this.getAttackRange(piece);
        const target = attackRange.find(t => t.row === targetRow && t.col === targetCol);
        
        if (!target) return false;
        
        const isFlexibleShot = this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece);
        
        this.playAttackAnimation(piece, () => {
            this.fireArrow(piece, { row: targetRow, col: targetCol }, null, isFlexibleShot);
        });
        
        return true;
    }
    
    fireArrow(attacker, target, callback, useFlexibleDirection = false) {
        const rotation = useFlexibleDirection && target
            ? Math.atan2(target.row - attacker.row, target.col - attacker.col) * 180 / Math.PI
            : (attacker.direction || 'right');
        return this.flyProjectile({
            image: 'images/armor and weapon/crossbow_flash/crossbow_arrow.png',
            className: 'crossbow-arrow-projectile',
            fromRow: attacker.row, fromCol: attacker.col,
            toRow: target.row, toCol: target.col,
            rotation,
            onDone: callback
        });
    }
}

window.CrossbowmanManager = CrossbowmanManager;
