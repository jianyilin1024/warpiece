class KnightManager extends UnitManager {
    showAttackIndicators(piece) {
        return this.renderKnightIndicators(piece, false);
    }

    showAttackIndicatorsWithoutClear(piece) {
        return this.renderKnightIndicators(piece, true);
    }

    /** 骑士：3 格直冲 + 两翼；attackMode=extended 时改为 4 格直线 */
    renderKnightIndicators(piece, append) {
        if (!piece) return 0;
        let direction = piece.direction;
        if (this.game.knightApprenticeManager) {
            const formationInfo = this.game.knightApprenticeManager.isInReverseWedgeFormation(piece);
            if (formationInfo) direction = formationInfo.direction;
        }
        if (!direction) return 0;
        const extended = piece.attackMode === 'extended';
        return this.showConeIndicators(piece, direction, {
            maxRange: extended ? 4 : 3,
            includeSide: !extended,
            append
        });
    }

    static ATTACK_FX = { selector: '.knight-overlay', transform: 'scale(1.1)', restore: 'scale(1)' };

    constructor(game) {
        super(game);
        this.moveDirections = new Map();
        this.firstAttackImmunity = new Map();
    }
    
    resetMoveDirection(pieceId) {
        this.moveDirections.delete(pieceId);
    }
    
    setMoveDirection(pieceId, direction) {
        this.moveDirections.set(pieceId, direction);
    }
    
    getMoveDirection(pieceId) {
        return this.moveDirections.get(pieceId) || null;
    }
    
    canMoveInDirection(piece, direction) {
        if (!piece || piece.type !== 'knight') return true;
        
        const pieceId = piece.id;
        const lockedDirection = this.getMoveDirection(pieceId);
        
        if (!lockedDirection) return true;
        
        return direction === lockedDirection;
    }

    /**
     * 转向/朝向更新是否允许：
     * 本回合首次移动完成并锁定方向后，骑士只能保持该朝向，不能再被转向或由其它路径改写。
     */
    canChangeDirection(piece, direction) {
        if (!piece || piece.type !== 'knight') return true;
        const lockedDirection = this.getMoveDirection(piece.id);
        if (!lockedDirection) return true;
        return direction === lockedDirection;
    }

    /**
     * 首次移动完成后锁定本回合方向；已经锁定则保持不变（不覆盖）。
     */
    lockMoveDirection(piece) {
        if (!piece || piece.type !== 'knight') return;
        if (!this.getMoveDirection(piece.id) && piece.direction) {
            this.setMoveDirection(piece.id, piece.direction);
        }
    }
    
    setFirstAttackImmunity(pieceId, value) {
        this.firstAttackImmunity.set(pieceId, value);
    }
    
    hasFirstAttackImmunity(pieceId) {
        return this.firstAttackImmunity.get(pieceId) === true;
    }
    
    consumeFirstAttackImmunity(pieceId) {
        if (this.hasFirstAttackImmunity(pieceId)) {
            this.firstAttackImmunity.set(pieceId, false);
            return true;
        }
        return false;
    }

    getAttackRange(piece) {
        if (!piece) return [];
        let formationInfo = null;
        if (this.game.knightApprenticeManager) {
            formationInfo = this.game.knightApprenticeManager.isInReverseWedgeFormation(piece);
        }
        // 2026-12-22 澄清：在合法矢型阵中时攻击方向一律按阵型方向（与自身 facing 无关，
        // 斜向/反向朝向的骑士核心同样可以按阵型方向攻击）；不在阵中才沿用旧的“仅主方向可攻击”。
        let attackDirection = formationInfo ? formationInfo.direction : piece.direction;
        if (!attackDirection) return [];
        if (!formationInfo) {
            // 与骑士指示器（renderKnightIndicators/showConeIndicators）支持的全部 8 向保持一致；
            // 斜向冲刺既然显示攻击范围，就必须在自动攻击时按同一方向结算。
            const validDirections = ['right', 'left', 'up', 'down', 'down-right', 'down-left', 'up-right', 'up-left'];
            if (!validDirections.includes(attackDirection)) {
                return [];
            }
        }
        
        const offset = this.getDirectionOffset(attackDirection);
        const targets = [];
        
        const perpendicularOffsets = this.getPerpendicularOffsets(attackDirection);
        const maxRange = piece.attackMode === 'extended' ? 4 : 3;
        
        for (let i = 1; i <= maxRange; i++) {
            const targetRow = piece.row + offset.row * i;
            const targetCol = piece.col + offset.col * i;
            
            if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                targetCol < 0 || targetCol >= this.game.gridSizeX) {
                break;
            }
            
            const targetPiece = this.game.grid[targetRow][targetCol];
            
            if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player !== piece.player) {
                    // 斗将绑定期间，第三方既不能伤害绑定者，也不应挡住绑定者与其对手的直线。
                    const duelFx = this.game.persistentEffectManager;
                    if (duelFx && typeof duelFx.canDamage === 'function' && !duelFx.canDamage(piece, targetPiece)) {
                        continue;
                    }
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
        
        const firstTargetRow = piece.row + offset.row;
        const firstTargetCol = piece.col + offset.col;
        
        if (piece.attackMode !== 'extended' && firstTargetRow >= 0 && firstTargetRow < this.game.gridSizeY &&
            firstTargetCol >= 0 && firstTargetCol < this.game.gridSizeX) {
            
            for (const perpOffset of perpendicularOffsets) {
                const sideRow = firstTargetRow + perpOffset.row;
                const sideCol = firstTargetCol + perpOffset.col;
                
                if (sideRow >= 0 && sideRow < this.game.gridSizeY &&
                    sideCol >= 0 && sideCol < this.game.gridSizeX) {
                    
                    const sidePiece = this.game.grid[sideRow][sideCol];
                    if (sidePiece && !sidePiece.isDead && sidePiece.player !== piece.player) {
                        const duelFx = this.game.persistentEffectManager;
                        if (duelFx && typeof duelFx.canDamage === 'function' && !duelFx.canDamage(piece, sidePiece)) {
                            continue;
                        }
                        targets.push({
                            row: sideRow,
                            col: sideCol,
                            piece: sidePiece,
                            distance: 1
                        });
                    }
                }
            }
        }
        
        return targets;
    }

    /** 骑士不能手动空格攻击；伤害只由移动后的 autoAttack 结算，避免非法调用抛 TypeError。 */
    executeSpace() {
        return false;
    }
    
    calculateDamage(piece) {
        const pieceId = piece.id;
        const moveCount = this.game.movementManager.getPieceMoves(pieceId) || 0;
        return 5 * moveCount;
    }
    
    autoAttack(piece) {
        if (!piece || piece.health <= 0) return false;
        
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        
        const targets = this.getAttackRange(piece);
        
        if (targets.length === 0) return false;
        
        const damage = this.calculateDamage(piece);
        
        if (damage <= 0) return false;
        
        this.playAttackAnimation(piece);
        
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: damage
        });
        
        if (attackResults.totalDamage > 0) {
            this.game.checkGameEnd();
            this.game.updateGameInfo();
        }
        
        return attackResults.totalDamage > 0;
    }
    
    
    
    updatePieceVisuals(piece, searchRow, searchCol) {
        const piecesLayer = document.getElementById('pieces-layer');
        const row = searchRow !== undefined ? searchRow : piece.row;
        const col = searchCol !== undefined ? searchCol : piece.col;
        const pieceElement = piecesLayer.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        
        if (!pieceElement) return;
        
        const direction = piece.direction || 'right';
        const validDirections = ['right', 'left', 'up', 'down'];
        
        if (!validDirections.includes(direction)) {
            return;
        }
        
        const player = piece.player;
        const knightImage = player === 1 
            ? `images/armor and weapon/knights/p1_knight_${direction}.png`
            : `images/armor and weapon/knights/p2_knight_${direction}.png`;
        
        const knightImg = pieceElement.querySelector('.knight-image');
        if (knightImg) {
            knightImg.src = knightImage;
        }

        this._updateModeLabel(piece, pieceElement);
    }

    toggleAttackMode(piece) {
        if (!piece || piece.type !== 'knight') return;

        const oldMode = piece.attackMode || 'normal';
        piece.attackMode = oldMode === 'normal' ? 'extended' : 'normal';
        // 联机权威：攻击模式影响之后移动自动攻击的范围，必须进入服务端状态；
        // 旧实现只改本地字段，下一张快照会把模式重置，长距突刺的伤害/命中被判非法。
        const g = this.game;
        if (!g.isServerMode && g.isOnlineMode && g.authorityMode &&
            g.onlineBattle && g.onlineBattle.connected &&
            typeof g.onlineBattle.sendIntent === 'function' &&
            !(g.onlineSync && g.onlineSync._receiving)) {
            g.onlineBattle.sendIntent({
                type: 'toggleAttackMode',
                from: { row: piece.row, col: piece.col },
                mode: piece.attackMode
            });
        }

        const modeName = piece.attackMode === 'extended' ? '长距突刺' : '冲锋攻击';
        const rangeInfo = piece.attackMode === 'extended' ? '1-4格' : '1-3格';

        if (this.game.displayManager) {
            this.game.displayManager.showMessage(`骑士切换为${modeName}（${rangeInfo}）`);
        }

        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        if (pieceElement) {
            this._updateModeLabel(piece, pieceElement);
        }

        if (this.game.mouseHandler) {
            const selectedPiece = this.game.selectedPiece;
            if (selectedPiece && selectedPiece.id === piece.id) {
                this.showAttackIndicators(piece);
            }
        }
    }

    _updateModeLabel(piece, pieceElement) {
        if (!pieceElement) return;
        let label = pieceElement.querySelector('.knight-mode-label');
        if (!label) {
            label = document.createElement('div');
            label.className = 'knight-mode-label';
            label.style.cssText = 'position:absolute;bottom:-14px;left:50%;transform:translateX(-50%);font-size:9px;color:#ffd700;white-space:nowrap;font-family:monospace;text-shadow:1px 1px 0 #000;pointer-events:none;z-index:20;';
            pieceElement.appendChild(label);
        }
        if (piece.attackMode === 'extended') {
            label.textContent = '长距';
            label.style.color = '#ff6b6b';
        } else {
            label.textContent = '冲锋';
            label.style.color = '#ffd700';
        }
    }
}
