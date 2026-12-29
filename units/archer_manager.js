class ArcherManager extends UnitManager {
    static UNIT_TYPE = 'archer';

    /** 灵活射击：与床弩同一套鼠标瞄准射线（空格=朝当前瞄准方向发射）；普通状态仍按朝向扫描 */
    executeSpace(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) return AM.fireAtCurrentAim(piece);
        const targets = this.getAttackRange(piece);
        if (!targets || targets.length === 0) return false;
        this.executeAttack(piece, targets[0], false);
        return true;
    }

    static ATTACK_FRAMES = {
        selector: '.bow-flash',
        frames: [
            'images/armor and weapon/bow_flash/bow_flash_1.png',
            'images/armor and weapon/bow_flash/bow_flash_2.png',
            'images/armor and weapon/bow_flash/bow_flash_3.png',
            'images/armor and weapon/bow_flash/bow_flash_4.png'
        ],
        frameMs: 100,
        restore: 'images/armor and weapon/bow_flash/bow_flash_0.png'
    };

    constructor(game) {
        super(game);
        this.initEventListeners();
    }
    
    /**
     * 沿朝向扫描到第一个阻挡目标。攻击范围与指示器共用这一份扫描，
     * 修掉历史问题：指示器画满 12 格但实际只打第一格，且敌军格永远不高亮。
     */
    scanArcherRay(piece) {
        const cells = [];
        const targets = [];
        if (!piece || !piece.direction) return { cells, targets };

        const offset = this.getDirectionOffset(piece.direction);
        const enemyPlayer = piece.player === 1 ? 2 : 1;

        for (let i = 1; i <= 12; i++) {
            const row = piece.row + offset.row * i;
            const col = piece.col + offset.col * i;
            if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) break;

            const info = { row, col, distance: i, kind: 'empty' };
            const isBase = this.game.isPositionInBase(row, col, enemyPlayer);
            const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(row, col);
            const shieldBearer = this.game.battleManager
                ? this.game.battleManager.checkShieldProtectionAtPosition(row, col, piece)
                : null;
            const targetPiece = this.game.grid[row] && this.game.grid[row][col];

            if (isBase) {
                info.kind = 'base';
                info.type = 'base';
            } else if (trainingCamp && trainingCamp.player === enemyPlayer) {
                info.kind = 'trainingCamp';
                info.type = 'trainingCamp';
                info.trainingCampId = trainingCamp.id;
            } else if (shieldBearer && shieldBearer.player !== piece.player) {
                info.kind = 'shield';
                info.type = 'shield';
                info.shieldBearer = shieldBearer;
            } else if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player === piece.player) {
                    // 友军不阻挡射线，也不作为目标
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
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) return AM.getCurrentAimTargets(piece);
        return this.scanArcherRay(piece).targets;
    }
    
    showAttackIndicators(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) return AM.showAimIndicators(piece);
        if (!piece || !piece.direction || !['up', 'down', 'left', 'right'].includes(piece.direction)) {
            this.clearOwnIndicators();
            return 0;
        }
        const colorByKind = {
            base: { border: '2px solid #ff6600', backgroundColor: 'rgba(255, 102, 0, 0.4)' },
            trainingCamp: { border: '2px solid #ff6600', backgroundColor: 'rgba(255, 102, 0, 0.4)' },
            shield: { border: '2px solid #4169E1', backgroundColor: 'rgba(65, 105, 225, 0.4)' },
            unit: { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.4)' }
        };
        const cells = this.scanArcherRay(piece).cells
            .map(c => ({ row: c.row, col: c.col, style: colorByKind[c.kind] || {} }));
        return this.showRangeCells(cells, {
            className: 'attack-indicator archer-attack-indicator',
            baseStyle: {
                left: '0', top: '0', width: '100%', height: '100%',
                border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.3)', zIndex: '1'
            }
        });
    }
    
    
    /** 兼容入口：灵活射击的目标不再按欧氏距离“全图最近”，而是当前瞄准射线上的目标（与指示器/实际命中一致） */
    getFlexibleShotTargets(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && typeof AM.getCurrentAimTargets === 'function') return AM.getCurrentAimTargets(piece);
        return [];
    }

    /** 多选时叠加显示：灵活射击同样画瞄准射线（不清掉其它单位的指示器） */
    showAttackIndicatorsWithoutClear(piece) {
        const AM = this.game.aimedAttackManager;
        if (AM && AM.isFlexibleAimed(piece)) return AM.showAimIndicators(piece, { append: true });
        return super.showAttackIndicatorsWithoutClear(piece);
    }

    /**
     * 灵活射击·瞄准射线（与床弩共用 AimedAttackManager 的几何/目标/盾牌判定）。
     * 保留弓箭手规则：1 AP、伤害=attackPower、普通箭不穿透（命中射线首个阻挡物即停）。
     * 允许空射（与床弩一致）；在线权威下只发一条显式 attack intent，服务端按同一角度重放。
     */
    executeAimedAttackWithCallback(attacker, aim, callback = null) {
        const AM = this.game.aimedAttackManager;
        const done = () => { if (callback) callback(); };
        if (!AM || !attacker || attacker.type !== 'archer') { done(); return false; }
        if (attacker.player !== this.game.playerManager.currentPlayerId) { done(); return false; }
        if (attacker.health <= 0 || attacker.isDead) { done(); return false; }
        if (this.game.statusManager && this.game.statusManager.isStunned(attacker)) { done(); return false; }
        if (this.isUsed(attacker)) { done(); return false; }

        const shot = AM.prepareShot(attacker, aim);
        // 先扣行动点再标记「已行动」：行动点不足时不能把弓箭手整回合锁死
        if (!this.game.playerManager.consumeActionPoints(attacker.player, 1)) {
            if (this.game.displayManager) this.game.displayManager.showMessage('行动点不足，无法射击');
            done();
            return false;
        }
        this.markUsed(attacker);

        // 在线：整次射击一条意图（含空射）；本地命中级广播抑制，成功后恢复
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
                    const attackResults = this.emitAttackToCells(attacker, shot.targets, {
                        baseDamage: attacker.attackPower || 6,
                        isRangedAttack: true,
                        showVisualEffect: true
                    });
                    this.game.emitOperation('archer_attack', {
                        attacker,
                        targetType: targetInfo ? (targetInfo.type || 'unit') : null,
                        target: attackResults.hits[0]?.entity || null,
                        targetRow: targetInfo ? targetInfo.row : shot.cell.row,
                        targetCol: targetInfo ? targetInfo.col : shot.cell.col,
                        distance: targetInfo ? targetInfo.distance : 0,
                        isFlexibleShot: true,
                        aimed: true,
                        damageDealt: attackResults.totalDamage,
                        kills: attackResults.killedUnits.length
                    });
                    this.game.checkGameEnd();
                    this.game.updateGameInfo();
                } finally {
                    finish();
                }
            }, true);
        });
        return true;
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
        // 先扣行动点再标记「已行动」：行动点不足时不能把弓箭手整回合锁死
        const actionPointsConsumed = this.game.playerManager.consumeActionPoints(attacker.player, 1);
        if (!actionPointsConsumed) {
            if (callback) callback();
            return;
        }
        this.markUsed(attacker);
        
        const targetInfo = {
            row: target.row,
            col: target.col,
            type: target.type,
            piece: target.piece,
            trainingCampId: target.trainingCampId,
            distance: target.distance
        };
        
        this.playAttackAnimation(attacker, () => {
            this.fireArrow(attacker, targetInfo, () => {
                const attackResults = this.emitAttackToCells(attacker, [targetInfo], {
                    baseDamage: attacker.attackPower || 6,
                    isRangedAttack: true,
                    showVisualEffect: true
                });
                
                this.game.emitOperation('archer_attack', { 
                    attacker, 
                    targetType: targetInfo.type || (attackResults.hits[0]?.entityType),
                    target: attackResults.hits[0]?.entity,
                    targetRow: targetInfo.row,
                    targetCol: targetInfo.col,
                    distance: targetInfo.distance,
                    isFlexibleShot: isFlexibleShot,
                    damageDealt: attackResults.totalDamage,
                    kills: attackResults.killedUnits.length
                });
                
                this.game.checkGameEnd();
                this.game.updateGameInfo();
                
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
        const fakeTarget = { row: targetRow, col: targetCol };
        
        this.playAttackAnimation(piece, () => {
            this.fireArrow(piece, { ...fakeTarget, distance: 1 }, null, isFlexibleShot);
        });
        
        return true;
    }
    
    fireArrow(attacker, target, callback, useFlexibleDirection = false) {
        const rotation = useFlexibleDirection && target
            ? Math.atan2(target.row - attacker.row, target.col - attacker.col) * 180 / Math.PI
            : (attacker.direction || 'right');
        try {
            if (typeof wpAudioCue === 'function') wpAudioCue('bow_release');
            setTimeout(() => { try { if (typeof wpAudioCue === 'function') wpAudioCue('arrow_whoosh'); } catch (_) {} }, 120);
        } catch (_) {}
        return this.flyProjectile({
            image: 'images/armor and weapon/bow_flash/arrow.png',
            className: 'arrow-projectile',
            fromRow: attacker.row, fromCol: attacker.col,
            toRow: target.row, toCol: target.col,
            rotation,
            onDone: callback
        });
    }
}
