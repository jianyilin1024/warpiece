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
        const prevState = piece.crossbowmanState === undefined ? 0 : piece.crossbowmanState;
        piece.crossbowmanState = state;
        if (state === 1 && prevState !== 1) { try { if (typeof wpAudioCue === 'function') wpAudioCue('crossbow_wind'); } catch (_) {} }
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
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) return AM.getCurrentAimTargets(piece);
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
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) {
            // 与床弩一致的瞄准射线（=实际命中路径）：不再只高亮“射程内最近敌人”的目标格
            return AM.showAimIndicators(piece);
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
                left: '0', top: '0', width: '100%', height: '100%',
                border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.3)', zIndex: '1'
            }
        });
    }

    showFlexibleShotIndicators(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) return AM.showAimIndicators(piece);
        return 0;
    }

    /** 多选时叠加显示：灵活射击同样画瞄准射线（不清掉其它单位的指示器） */
    showAttackIndicatorsWithoutClear(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) {
            if (this.getCrossbowmanState(piece) === 1) return AM.showAimIndicators(piece, { append: true });
            return 0;
        }
        return super.showAttackIndicatorsWithoutClear(piece);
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
            this.syncWindIntent(piece);
            // 上弦完成后立即显示瞄准射线（塔上灵活射击），避免“装了弦却看不到范围”
            const AM = this.game.aimedAttackManager;
            if (AM && AM.isFlexibleAimed(piece)) AM.showAimIndicators(piece);
            return true;
        } else if (currentState === 1) {
            // 灵活射击（塔上）：与床弩同款鼠标瞄准射线，空格=朝当前瞄准方向发射；允许空射
            const AM = this.game.aimedAttackManager;
            if (AM && AM.isFlexibleAimed(piece)) {
                return AM.fireAtCurrentAim(piece);
            }
            const targets = this.getAttackRange(piece);
            if (targets.length === 0) {
                return false;
            }
            
            this.setCrossbowmanState(piece, 0);
            piece.crossbowmanSpacePressedThisTurn = true;
            const nearestTarget = targets[0];
            this.executeAttack(piece, nearestTarget, false);
            return true;
        }
        
        return false;
    }

    /**
     * 在线权威：弩手“上弦”必须同步给服务端（状态 1 需跨回合保留）。
     * 旧实现只在本地 setCrossbowmanState(1)，权威端始终是 0，下一回合快照把上弦状态清掉（BUG 4xvi）。
     * 只走状态同步，不扣 AP/金币、不产生伤害；服务端 _doCrossbowWind 用同一规则校验并写状态。
     */
    syncWindIntent(piece) {
        const g = this.game;
        if (!piece || !g || g.isServerMode || !g.isOnlineMode || !g.authorityMode) return false;
        if (g.onlineSync && g.onlineSync._receiving) return false;
        if (!g.onlineBattle || !g.onlineBattle.connected || typeof g.onlineBattle.sendIntent !== 'function') return false;
        g.onlineBattle.sendIntent({ type: 'crossbowWind', from: { row: piece.row, col: piece.col } });
        return true;
    }
    
    /** 兼容入口：灵活射击不再按欧氏距离选“最近敌人”，改为当前瞄准射线上的目标（与指示器/实际命中一致） */
    getFlexibleShotTargets(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && typeof AM.getCurrentAimTargets === 'function') return AM.getCurrentAimTargets(piece);
        return [];
    }

    /**
     * 灵活射击·瞄准射线（与床弩共用 AimedAttackManager，但保留弩手原规则）：
     * 两段装填（state=1 才能发射）、1 AP + 6 金币、不穿透（命中射线首个阻挡物即停）。
     */
    executeAimedAttackWithCallback(attacker, aim, callback = null) {
        const AM = this.game.aimedAttackManager;
        const done = () => { if (callback) callback(); };
        if (!AM || !attacker || attacker.type !== 'crossbowman') { done(); return false; }
        if (attacker.player !== this.game.playerManager.currentPlayerId) { done(); return false; }
        if (attacker.health <= 0 || attacker.isDead) { done(); return false; }
        if (this.game.statusManager && this.game.statusManager.isStunned(attacker)) { done(); return false; }
        const pieceId = attacker.id;
        if (this.attackingCrossbowmen.has(pieceId)) { done(); return false; }
        // 两段操作：本回合刚上弦（或已发射）不能同回合发射；必须已上弦（state=1）
        if (attacker.crossbowmanSpacePressedThisTurn) { done(); return false; }
        if (this.getCrossbowmanState(attacker) !== 1) { done(); return false; }

        const shot = AM.prepareShot(attacker, aim);
        const actionPointsConsumed = this.game.playerManager.consumeActionPoints(attacker.player, 1);
        if (!actionPointsConsumed) {
            if (this.game.displayManager) this.game.displayManager.showMessage('行动点不足，无法射击');
            done();
            return false;
        }
        const goldConsumed = this.game.playerManager.consumeGold(attacker.player, 6);
        if (!goldConsumed) {
            this.game.playerManager.refundActionPoints(attacker.player, 1);
            if (this.game.displayManager) this.game.displayManager.showMessage('金币不足，弩手射击需要 6 金币');
            done();
            return false;
        }
        this.attackingCrossbowmen.add(pieceId);
        this.setCrossbowmanState(attacker, 0);
        attacker.crossbowmanSpacePressedThisTurn = true;

        const sentIntent = AM.sendAimedIntent(attacker, shot);
        if (sentIntent) AM.beginSuppressBroadcast(attacker);
        const finish = () => {
            if (sentIntent) AM.endSuppressBroadcast(attacker);
            AM.clearAimIndicators(attacker);
            done();
        };

        const targetInfo = shot.targets[0] || null;
        const arrowTarget = targetInfo
            ? { row: targetInfo.row, col: targetInfo.col }
            : { row: shot.cell.row, col: shot.cell.col };
        this.playAttackAnimation(attacker, () => {
            this.fireArrow(attacker, arrowTarget, () => {
                try {
                    const damage = attacker.attackPower || 6;
                    const armorPenetration = this.game.statusManager
                        ? this.game.statusManager.getArmorBreakValue(attacker) : 2;
                    const attackResults = this.emitAttackToCells(attacker, shot.targets, {
                        baseDamage: damage,
                        isRangedAttack: true,
                        armorPenetration,
                        showVisualEffect: true
                    });
                    this.game.emitOperation('crossbowman_attack', {
                        attacker,
                        targetType: targetInfo ? (targetInfo.type || 'unit') : null,
                        target: attackResults.hits[0]?.entity || null,
                        targetRow: targetInfo ? targetInfo.row : shot.cell.row,
                        targetCol: targetInfo ? targetInfo.col : shot.cell.col,
                        isFlexibleShot: true,
                        aimed: true,
                        damageDealt: attackResults.totalDamage,
                        kills: attackResults.killedUnits.length
                    });
                    this.game.checkGameEnd();
                    this.game.updateGameInfo();
                    this.setCrossbowmanState(attacker, 0);
                } finally {
                    this.attackingCrossbowmen.delete(pieceId);
                    finish();
                }
            }, true);
        });
        return true;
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
        const AM = this.game.aimedAttackManager;
        // 灵活射击（塔上）或显式标记：走共享瞄准射线；目标格即瞄准格（批量/旧调用/服务端重放共用）
        if (target && (isFlexibleShot || (AM && AM.isFlexibleAimed(attacker)))) {
            const aim = (target.aimAngle !== undefined && target.aimAngle !== null)
                ? { cell: { row: target.row, col: target.col }, angle: target.aimAngle }
                : { cell: { row: target.row, col: target.col } };
            return this.executeAimedAttackWithCallback(attacker, aim, callback);
        }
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
        try { if (typeof wpAudioCue === 'function') wpAudioCue('crossbow_bolt'); } catch (_) {}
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
