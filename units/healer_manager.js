class HealerManager extends UnitManager {
    static UNIT_TYPE = 'healer';

    canUseSpace(piece) {
        return !(piece.healerCurrentCooldown > 0);
    }

    executeSpace(piece) {
        const targets = this.getHealerTargets(piece);
        if (!targets || targets.length === 0) return false;
        return this.executeAttack(piece, targets);
    }

    constructor(game) {
        super(game);
        this.initEventListeners();
    }
    
    resetTurnUsage() {
        super.resetTurnUsage();
        this.updateHealerCooldowns();
    }
    
    updateHealerCooldowns() {
        const currentPlayerId = this.game.playerManager.currentPlayerId;
        const currentRound = this.game.turnManager ? this.game.turnManager.roundNumber : 0;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.type === 'healer' && piece.player === currentPlayerId) {
                    if (piece.healerCurrentCooldown > 0) {
                        piece.healerCurrentCooldown--;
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
                            this.showSelfHealEffect(piece.row, piece.col, actualHeal);
                        }
                    }
                }
            }
        }
    }
    
    
    getAttackRange(piece) {
        return this.getHealerTargets(piece);
    }
    
    getHealerTargets(piece) {
        if (!piece) return [];
        
        const maxRange = piece.attackRange || 12;
        
        const targets = [];
        const nearest = new Map();
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                if (row === piece.row && col === piece.col) continue;
                
                const rowDiff = row - piece.row;
                const colDiff = col - piece.col;
                const geometricDistance = Math.sqrt(rowDiff * rowDiff + colDiff * colDiff);
                
                if (geometricDistance > maxRange) continue;
                
                const targetPiece = this.game.grid[row][col];
                if (!targetPiece || targetPiece.player !== piece.player) continue;

                if (targetPiece.isDead || targetPiece.health <= 0 || targetPiece.isStructure || targetPiece === piece) continue;
                const previous = nearest.get(targetPiece);
                if (previous && previous.distance <= geometricDistance) continue;
                nearest.set(targetPiece, {
                    row: row,
                    col: col,
                    piece: targetPiece,
                    distance: geometricDistance
                });
            }
        }
        
        targets.push(...nearest.values());
        targets.sort((a, b) => a.distance - b.distance);
        
        return targets.slice(0, 3);
    }
    
    showAttackIndicators(piece) {
        if (!piece || piece.type !== 'healer' || piece.healerCurrentCooldown > 0) {
            this.clearOwnIndicators();
            return 0;
        }
        return this.showRangeCells(this.getHealerTargets(piece), {
            className: 'healer-attack-indicator',
            baseStyle: { backgroundColor: 'rgba(0, 255, 0, 0.3)', border: '2px solid green' }
        });
    }
    
    executeAttack(attacker, targets) {
        if (!targets || !targets.length || !this.canAttack(attacker)) return false;
        const g = this.game;
        if (g.isOnlineMode && g.authorityMode && !g.isServerMode) {
            const ob = g.onlineBattle, first = targets[0];
            if (!ob || !ob.connected || typeof ob.sendIntent !== 'function') return false;
            // 动画异步回调不能在权威快照之后再加血，客户端只发送一次治疗意图。
            const sent = ob.sendIntent({ type:'attack', from:{row:attacker.row,col:attacker.col},
                target:{row:first.row,col:first.col} });
            if (sent === false) return false;
            if (typeof wpAudioCue === 'function') wpAudioCue('heal_spell');
            for (const t of targets) this.playHealerAttackAnimation(attacker, t.row, t.col, () => {});
            return true;
        }
        // 先扣行动点再写状态：不足时不能把治疗师标记成「本回合已用」
        const actionPointsConsumed = this.game.playerManager.consumeActionPoints(attacker.player, 1);
        if (!actionPointsConsumed) {
            return false;
        }
        
        const pieceId = attacker.id;
        this.usedThisTurn.add(pieceId);
        try { if (typeof wpAudioCue === 'function') wpAudioCue('heal_spell'); } catch (_) {}
        
        attacker.healerCurrentCooldown = attacker.healerAttackCooldown || 3;
        
        const currentRound = this.game.turnManager ? this.game.turnManager.roundNumber : 0;
        attacker.lastCombatRound = currentRound;
        
        const healedUnits = new Set();
        const uniqueTargets = targets.filter(target => {
            if (target.piece && healedUnits.has(target.piece)) {
                return false;
            }
            if (target.piece) {
                healedUnits.add(target.piece);
            }
            return true;
        });
        
        // 权威快照必须包含全部目标。服务器没有 DOM，也不能延后 200ms 逐个回血。
        if (g.isServerMode) {
            for (const t of uniqueTargets) {
                this.applyHeal(t.piece, 6, attacker);
                t.piece.lastCombatRound = currentRound;
            }
            return true;
        }
        let attackIndex = 0;
        
        const executeNextAttack = () => {
            if (attackIndex >= uniqueTargets.length) {
                this.game.updateGameInfo();
                return;
            }
            
            const target = uniqueTargets[attackIndex];
            
            this.playHealerAttackAnimation(attacker, target.row, target.col, () => {
                const healAmount = 6;
                
                this.applyHeal(target.piece, healAmount, attacker);
                
                target.piece.lastCombatRound = currentRound;
                
                attackIndex++;
                
                setTimeout(() => {
                    executeNextAttack();
                }, 200);
            });
        };
        
        executeNextAttack();
        
        this.game.emitOperation('healer_attack', {
            attacker,
            targets: uniqueTargets.map(t => ({ target: t.piece, targetRow: t.row, targetCol: t.col }))
        });
        
        this.game.checkGameEnd();
        return true;
    }
    
    applyHeal(target, healAmount, attacker) {
        const maxHealth = target.getMaxHealth ? target.getMaxHealth() : (target.health || 8);
        const actualHeal = Math.min(healAmount, maxHealth - target.health);
        
        if (actualHeal > 0) {
            target.health += actualHeal;
            if (this.game.isServerMode) return;
            
            this.updatePieceHealthBar(target);
            
            this.game.mouseHandler.showDamageNumber(target.row, target.col, actualHeal, { kind: 'heal' });
            
            if (this.game.updateUnitInfo) {
                this.game.updateUnitInfo(target);
            }
        }
    }
    
    playHealerAttackAnimation(attacker, targetRow, targetCol, callback) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${attacker.row}"][data-col="${attacker.col}"]`);
        
        if (!pieceElement) {
            callback();
            return;
        }
        
        this.createHealingProjectile(attacker, targetRow, targetCol, callback);
    }
    
    createHealingProjectile(attacker, targetRow, targetCol, callback) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const projectile = document.createElement('div');
        projectile.className = 'healing-projectile';
        projectile.style.position = 'absolute';
        projectile.style.zIndex = '100';
        projectile.style.pointerEvents = 'none';
        projectile.style.width = '20px';
        projectile.style.height = '20px';
        projectile.style.background = 'radial-gradient(circle, #90ee90, #00ff00, #008000)';
        projectile.style.borderRadius = '50%';
        projectile.style.boxShadow = '0 0 10px #90ee90, 0 0 20px #00ff00';
        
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
                
                this.createHealingEffect(targetRow, targetCol);
                callback();
            }
        };
        
        animate();
    }
    
    createHealingEffect(row, col) {
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const healing = document.createElement('div');
        healing.className = 'healing-effect';
        healing.style.position = 'absolute';
        healing.style.zIndex = '101';
        healing.style.pointerEvents = 'none';
        healing.style.width = '40px';
        healing.style.height = '40px';
        healing.style.left = `${col * (cellSize + gap) + (cellSize + gap) / 2 - 20}px`;
        healing.style.top = `${row * (cellSize + gap) + (cellSize + gap) / 2 - 20}px`;
        healing.style.background = 'radial-gradient(circle, #fff, #90ee90, #00ff00)';
        healing.style.borderRadius = '50%';
        healing.style.opacity = '1';
        healing.style.transition = 'opacity 0.3s ease-out, transform 0.3s ease-out';
        healing.style.transform = 'scale(0.5)';
        
        mapContainer.appendChild(healing);
        
        requestAnimationFrame(() => {
            healing.style.transform = 'scale(1.5)';
            healing.style.opacity = '0';
        });
        
        setTimeout(() => {
            if (healing.parentNode) {
                healing.parentNode.removeChild(healing);
            }
        }, 300);
    }
    
    showSelfHealEffect(row, col, healAmount) {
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
    
    executeEmptyAttack(piece, targetRow, targetCol) {
        const attackRange = this.getAttackRange(piece);
        
        if (!attackRange.some(t => t.row === targetRow && t.col === targetCol)) return false;
        
        this.playHealerAttackAnimation(piece, targetRow, targetCol, () => {});
        
        return true;
    }
    
    canAttack(piece) {
        if (!piece || piece.type !== 'healer') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
        if (piece.healerCurrentCooldown > 0) return false;
        
        const pieceId = piece.id;
        if (this.usedThisTurn.has(pieceId)) return false;
        
        const targets = this.getHealerTargets(piece);
        return targets.length > 0;
    }
    
    attack(piece) {
        if (!this.canAttack(piece)) return false;
        
        const targets = this.getHealerTargets(piece);
        if (targets.length === 0) return false;
        
        return this.executeAttack(piece, targets);
    }
}

window.HealerManager = HealerManager;
