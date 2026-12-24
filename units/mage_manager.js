class MageManager extends UnitManager {
    static UNIT_TYPE = 'mage';

    canUseSpace(piece) {
        if (piece.mageCurrentCooldown > 0) return false;
        return this.game.playerManager.getActionPoints(piece.player) >= 3;
    }

    executeSpace(piece) {
        const targets = this.getMageTargets(piece);
        if (!targets || targets.length === 0) return false;
        this.executeAttack(piece, targets);
        return true;
    }

    constructor(game) {
        super(game);
        this.initEventListeners();
    }
    
    resetTurnUsage() {
        super.resetTurnUsage();
        this.updateMageCooldowns();
    }
    
    updateMageCooldowns() {
        const currentPlayerId = this.game.playerManager.currentPlayerId;
        const currentRound = this.game.turnManager ? this.game.turnManager.roundNumber : 0;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.type === 'mage' && piece.player === currentPlayerId) {
                    if (piece.mageCurrentCooldown > 0) {
                        piece.mageCurrentCooldown--;
                    }
                    
                    const wasInCombat = piece.lastCombatRound === currentRound - 1;
                    const isInBuilding = this.game.structureManager && 
                        this.game.structureManager.isPositionInBase(piece.row, piece.col, piece.player);
                    
                    if (!wasInCombat || isInBuilding) {
                        const healAmount = 4;
                        const maxHealth = piece.getMaxHealth ? piece.getMaxHealth() : 12;
                        const actualHeal = Math.min(healAmount, maxHealth - piece.health);
                    if (actualHeal > 0) {
                            piece.health += actualHeal;
                            this.updatePieceHealthBar(piece);
                            this.showHealEffect(piece.row, piece.col, actualHeal);
                        }
                    }
                }
            }
        }
    }
    
    
    getAttackRange(piece) {
        return this.getMageTargets(piece);
    }
    
    getMageTargets(piece) {
        if (!piece) return [];
        
        const maxRange = piece.attackRange || 20;
        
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
        
        return targets.slice(0, 1);
    }
    
    getSectorOffset(mageRow, mageCol, targetRow, targetCol) {
        const rowDiff = targetRow - mageRow;
        const colDiff = targetCol - mageCol;
        
        if (rowDiff === 0 && colDiff === 0) {
            return { row: 0, col: 0 };
        }
        
        let angle = Math.atan2(-rowDiff, colDiff) * (180 / Math.PI);
        
        if (angle < 0) {
            angle += 360;
        }
        
        const sectorAngles = [
            { min: -22.5, max: 22.5, offset: { row: 0, col: 1 }, name: 'right' },
            { min: 22.5, max: 67.5, offset: { row: -1, col: 1 }, name: 'up-right' },
            { min: 67.5, max: 112.5, offset: { row: -1, col: 0 }, name: 'up' },
            { min: 112.5, max: 157.5, offset: { row: -1, col: -1 }, name: 'up-left' },
            { min: 157.5, max: 202.5, offset: { row: 0, col: -1 }, name: 'left' },
            { min: 202.5, max: 247.5, offset: { row: 1, col: -1 }, name: 'down-left' },
            { min: 247.5, max: 292.5, offset: { row: 1, col: 0 }, name: 'down' },
            { min: 292.5, max: 337.5, offset: { row: 1, col: 1 }, name: 'down-right' }
        ];
        
        const boundaryAngles = [22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5];
        
        for (const boundary of boundaryAngles) {
            if (Math.abs(angle - boundary) < 0.1) {
                const lowerSector = sectorAngles.find(s => s.max === boundary);
                const higherSector = sectorAngles.find(s => s.min === boundary);
                
                if (Math.random() < 0.5) {
                    return lowerSector.offset;
                } else {
                    return higherSector.offset;
                }
            }
        }
        
        for (const sector of sectorAngles) {
            let min = sector.min;
            let max = sector.max;
            
            if (min < 0) {
                if (angle >= 0 && angle < max) {
                    return sector.offset;
                }
                if (angle >= 360 + min && angle < 360) {
                    return sector.offset;
                }
            } else {
                if (angle >= min && angle < max) {
                    return sector.offset;
                }
            }
        }
        
        return { row: 0, col: 0 };
    }
    
    getTargetsIn3x3Area(centerRow, centerCol, attacker) {
        const targets = [];
        
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const row = centerRow + dr;
                const col = centerCol + dc;
                
                if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) continue;
                
                const targetPiece = this.game.grid[row][col];
                if (!targetPiece || targetPiece.player === attacker.player) continue;
                if (targetPiece.isDead || targetPiece.health <= 0) continue;
                
                targets.push({
                    row: row,
                    col: col,
                    piece: targetPiece
                });
            }
        }
        
        return targets;
    }
    
    showAttackIndicators(piece) {
        if (!piece || piece.type !== 'mage' || piece.mageCurrentCooldown > 0) {
            this.clearOwnIndicators();
            return 0;
        }
        // 每个可选目标的 3x3 爆心范围（重复格子由 showRangeCells 去重）
        const cells = [];
        for (const target of this.getMageTargets(piece)) {
            const sectorOffset = this.getSectorOffset(piece.row, piece.col, target.row, target.col);
            const centerRow = target.row + sectorOffset.row;
            const centerCol = target.col + sectorOffset.col;
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    cells.push({ row: centerRow + dr, col: centerCol + dc });
                }
            }
        }
        return this.showRangeCells(cells, {
            className: 'mage-attack-indicator',
            baseStyle: { backgroundColor: 'rgba(147, 112, 219, 0.3)', border: '2px solid purple' }
        });
    }
    
    executeAttack(attacker, targets) {
        console.log('=== 魔法师攻击调试 ===');
        console.log('攻击者:', attacker ? `${attacker.type} at (${attacker.row}, ${attacker.col})` : 'null');
        
        if (!targets || targets.length === 0) {
            console.log('没有目标，攻击取消');
            console.log('=== 魔法师攻击调试结束 ===');
            return;
        }
        
        const primaryTarget = targets[0];
        console.log('主要目标:', `(${primaryTarget.row}, ${primaryTarget.col})`);
        
        const pieceId = attacker.id;
        
        const actionPointsConsumed = this.game.playerManager.consumeActionPoints(attacker.player, 3);
        if (!actionPointsConsumed) {
            console.log('行动点不足，攻击取消');
            console.log('=== 魔法师攻击调试结束 ===');
            return;
        }
        
        this.usedThisTurn.add(pieceId);
        try { if (typeof wpAudioCue === 'function') wpAudioCue('mage_cast'); } catch (_) {}
        
        attacker.mageCurrentCooldown = attacker.mageAttackCooldown || 3;
        
        const currentRound = this.game.turnManager ? this.game.turnManager.roundNumber : 0;
        attacker.lastCombatRound = currentRound;
        
        const sectorOffset = this.getSectorOffset(attacker.row, attacker.col, primaryTarget.row, primaryTarget.col);
        const centerRow = primaryTarget.row + sectorOffset.row;
        const centerCol = primaryTarget.col + sectorOffset.col;
        const blockingShields = this.game.shieldBearerManager.getShieldBlockInfo(attacker, centerRow, centerCol);
        
        let allowedPositions = null;
        if (blockingShields.length > 0) {
            allowedPositions = new Set();
            for (const shield of blockingShields) {
                for (const pos of shield.protectionRange) {
                    allowedPositions.add(`${pos.row},${pos.col}`);
                }
                for (const pos of shield.frontPositions) {
                    allowedPositions.add(`${pos.row},${pos.col}`);
                }
            }
        }
        
        const areaTargets = this.getTargetsIn3x3Area(centerRow, centerCol, attacker);
        console.log('范围内目标:', areaTargets.map(t => `(${t.row},${t.col})`).join(', '));
        
        const damagedUnits = new Set();
        const uniqueTargets = areaTargets.filter(target => {
            if (allowedPositions && !allowedPositions.has(`${target.row},${target.col}`)) {
                console.log(`目标(${target.row},${target.col})不在允许位置，跳过`);
                return false;
            }
            if (target.piece && !damagedUnits.has(target.piece)) {
                damagedUnits.add(target.piece);
                return true;
            }
            return false;
        });
        console.log('最终目标:', uniqueTargets.map(t => `(${t.row},${t.col})`).join(', '));
        console.log('=== 魔法师攻击调试结束 ===');
        
        const processedShields = new Set();
        
        this.playMageAttackAnimation(attacker, centerRow, centerCol, () => {
            this.createExplosionEffect(centerRow, centerCol);
            
            const damage = attacker.attackPower || 6;
            const hasMagicAttack = this.game.statusManager && 
                this.game.statusManager.hasMagicAttack(attacker);
            
            const attackResults = this.emitAttackToCells(attacker, uniqueTargets, {
                baseDamage: damage,
                isRangedAttack: true,
                skipArmor: hasMagicAttack,
                skipArmorPenetration: hasMagicAttack,
                showVisualEffect: true
            });
            
            for (const shield of blockingShields) {
                if (!processedShields.has(shield.shieldBearer.id)) {
                    const shieldResult = this.game.battleManager.attackShieldAtPosition(
                        shield.shieldBearer.row, shield.shieldBearer.col, damage, attacker
                    );
                    
                    if (shieldResult.shieldDestroyed) {
                        this.game.shieldBearerManager.updateShieldVisual(shield.shieldBearer);
                    }
                    
                    processedShields.add(shield.shieldBearer.id);
                }
            }
            
            this.game.emitOperation('mage_attack', {
                attacker,
                target: { target: primaryTarget.piece, targetRow: primaryTarget.row, targetCol: primaryTarget.col },
                areaCenter: { row: centerRow, col: centerCol },
                areaTargets: uniqueTargets.map(t => ({ target: t.piece, targetRow: t.row, targetCol: t.col })),
                totalDamage: attackResults.totalDamage,
                kills: attackResults.killedUnits.length
            });
            
            this.game.updateGameInfo();
            this.game.checkGameEnd();
        });
    }
    
    playMageAttackAnimation(attacker, targetRow, targetCol, callback) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${attacker.row}"][data-col="${attacker.col}"]`);
        
        if (!pieceElement) {
            callback();
            return;
        }
        
        this.createMagicProjectile(attacker, targetRow, targetCol, callback);
    }
    
    createMagicProjectile(attacker, targetRow, targetCol, callback) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const projectile = document.createElement('div');
        projectile.className = 'magic-projectile';
        projectile.style.position = 'absolute';
        projectile.style.zIndex = '100';
        projectile.style.pointerEvents = 'none';
        projectile.style.width = '20px';
        projectile.style.height = '20px';
        projectile.style.background = 'radial-gradient(circle, #9370db, #4b0082)';
        projectile.style.borderRadius = '50%';
        projectile.style.boxShadow = '0 0 10px #9370db, 0 0 20px #4b0082';
        
        const startLeft = attacker.col * (cellSize + gap) + (cellSize + gap) / 2;
        const startTop = attacker.row * (cellSize + gap) + (cellSize + gap) / 2;
        const endLeft = targetCol * (cellSize + gap) + (cellSize + gap) / 2;
        const endTop = targetRow * (cellSize + gap) + (cellSize + gap) / 2;
        
        projectile.style.left = `${startLeft - 10}px`;
        projectile.style.top = `${startTop - 10}px`;
        
        mapContainer.appendChild(projectile);
        
        const rowDiff = targetRow - attacker.row;
        const colDiff = targetCol - attacker.col;
        const distance = Math.sqrt(rowDiff * rowDiff + colDiff * colDiff);
        const duration = Math.min(300, distance * 20);
        const startTime = Date.now();
        
        const animate = () => {
            const elapsed = Date.now() - startTime;
            const progress = Math.min(elapsed / duration, 1);
            
            const currentLeft = startLeft + (endLeft - startLeft) * progress;
            const currentTop = startTop + (endTop - startTop) * progress;
            
            projectile.style.left = `${currentLeft - 10}px`;
            projectile.style.top = `${currentTop - 10}px`;
            projectile.style.opacity = 1 - progress * 0.5;
            
            if (progress < 1) {
                requestAnimationFrame(animate);
            } else {
                if (projectile.parentNode) {
                    projectile.parentNode.removeChild(projectile);
                }
                
                this.createExplosionEffect(targetRow, targetCol);
                callback();
            }
        };
        
        animate();
    }
    
    createExplosionEffect(row, col) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const explosion = document.createElement('div');
        explosion.className = 'magic-explosion';
        explosion.style.position = 'absolute';
        explosion.style.zIndex = '101';
        explosion.style.pointerEvents = 'none';
        explosion.style.width = '40px';
        explosion.style.height = '40px';
        explosion.style.left = `${col * (cellSize + gap) + (cellSize + gap) / 2 - 20}px`;
        explosion.style.top = `${row * (cellSize + gap) + (cellSize + gap) / 2 - 20}px`;
        explosion.style.background = 'radial-gradient(circle, #fff, #9370db, #4b0082)';
        explosion.style.borderRadius = '50%';
        explosion.style.opacity = '1';
        explosion.style.transition = 'opacity 0.3s ease-out, transform 0.3s ease-out';
        explosion.style.transform = 'scale(0.5)';
        
        mapContainer.appendChild(explosion);
        
        requestAnimationFrame(() => {
            explosion.style.transform = 'scale(1.5)';
            explosion.style.opacity = '0';
        });
        
        setTimeout(() => {
            if (explosion.parentNode) {
                explosion.parentNode.removeChild(explosion);
            }
        }, 300);
    }
    
    executeEmptyAttack(piece, targetRow, targetCol) {
        const targets = this.getMageTargets(piece);
        
        if (targets.length === 0) return false;
        
        const primaryTarget = targets[0];
        const sectorOffset = this.getSectorOffset(piece.row, piece.col, targetRow, targetCol);
        const centerRow = targetRow + sectorOffset.row;
        const centerCol = targetCol + sectorOffset.col;
        
        this.playMageAttackAnimation(piece, centerRow, centerCol, () => {
            this.createExplosionEffect(centerRow, centerCol);
        });
        
        return true;
    }
    
    canAttack(piece) {
        if (!piece || piece.type !== 'mage') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
        if (piece.mageCurrentCooldown > 0) return false;
        
        const pieceId = piece.id;
        if (this.usedThisTurn.has(pieceId)) return false;
        
        const targets = this.getMageTargets(piece);
        return targets.length > 0;
    }
    
    showHealEffect(row, col, healAmount) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer?.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        
        if (!pieceElement) return;
        
        const effect = document.createElement('div');
        effect.className = 'heal-effect';
        effect.style.position = 'absolute';
        effect.style.left = '50%';
        effect.style.top = '50%';
        effect.style.transform = 'translate(-50%, -50%)';
        effect.style.width = '40px';
        effect.style.height = '40px';
        effect.style.border = '2px solid #00ff00';
        effect.style.borderRadius = '50%';
        effect.style.animation = 'heal-pulse 0.3s ease-out forwards';
        effect.style.pointerEvents = 'none';
        effect.style.zIndex = '100';
        
        pieceElement.appendChild(effect);
        
        const numberEffect = document.createElement('div');
        numberEffect.style.position = 'absolute';
        numberEffect.style.left = '50%';
        numberEffect.style.top = '20%';
        numberEffect.style.transform = 'translateX(-50%)';
        numberEffect.style.color = '#00ff00';
        numberEffect.style.fontSize = '12px';
        numberEffect.style.fontWeight = 'bold';
        numberEffect.style.textShadow = '0 0 2px #000';
        numberEffect.style.animation = 'heal-float 0.5s ease-out forwards';
        numberEffect.style.pointerEvents = 'none';
        numberEffect.style.zIndex = '101';
        numberEffect.textContent = `+${healAmount}`;
        
        pieceElement.appendChild(numberEffect);
        
        setTimeout(() => {
            if (effect.parentNode) effect.parentNode.removeChild(effect);
            if (numberEffect.parentNode) numberEffect.parentNode.removeChild(numberEffect);
        }, 500);
    }
    
    attack(piece) {
        if (!this.canAttack(piece)) return false;
        
        const targets = this.getMageTargets(piece);
        if (targets.length === 0) return false;
        
        this.executeAttack(piece, targets);
        return true;
    }
}

window.MageManager = MageManager;
