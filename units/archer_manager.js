class ArcherManager extends UnitManager {
    static UNIT_TYPE = 'archer';

    /** 灵活射击状态下改为全向目标 */
    executeSpace(piece) {
        const flexible = !!(this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece));
        const targets = flexible ? this.getFlexibleShotTargets(piece) : this.getAttackRange(piece);
        if (!targets || targets.length === 0) return false;
        this.executeAttack(piece, targets[0], flexible);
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
        return this.scanArcherRay(piece).targets;
    }
    
    showAttackIndicators(piece) {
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
                left: '-1px', top: '-1px', width: '30px', height: '30px',
                border: '2px solid red', backgroundColor: 'rgba(255, 0, 0, 0.3)', zIndex: '1'
            }
        });
    }
    
    
    getFlexibleShotTargets(piece) {
        if (!piece) return [];
        
        const maxRange = this.game.statusManager ? 
            this.game.statusManager.getFlexibleShotRange(piece) : 12;
        
        const targets = [];
        const attackerHeight = piece.height || 0;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                if (row === piece.row && col === piece.col) continue;
                
                const rowDiff = row - piece.row;
                const colDiff = col - piece.col;
                const geometricDistance = Math.sqrt(rowDiff * rowDiff + colDiff * colDiff);
                
                if (geometricDistance > maxRange) continue;
                
                const targetPiece = this.game.grid[row][col];
                if (!targetPiece || targetPiece.player === piece.player) continue;
                
                if (targetPiece.health <= 0) continue;
                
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
    
    executeAttackWithCallback(attacker, target, isFlexibleShot = false, callback = null) {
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
