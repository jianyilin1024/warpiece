class AxeWarriorManager extends UnitManager {
    static ATTACK_FX = { selector: '.axe-overlay', transform: 'rotate(60deg)', restore: 'rotate(0deg)', transition: 'transform 0.15s ease-out' };

    constructor(game) {
        super(game);
    }
    
    getWedgeFormationDirection(piece) {
        if (!piece || (piece.type !== 'strong_civilian' && piece.type !== 'axe_warrior')) {
            return null;
        }
        
        const wedgeFormation = piece.isInWedgeFormation(this.game.grid, this.game.gridSizeX, this.game.gridSizeY, this.game.gridManager);
        if (wedgeFormation && wedgeFormation.direction) {
            return this.getOppositeDirectionFromOffset(wedgeFormation.direction);
        }
        
        return null;
    }
    
    getOppositeDirectionFromOffset(offset) {
        if (offset.row === -1) return 'up';
        if (offset.row === 1) return 'down';
        if (offset.col === -1) return 'left';
        if (offset.col === 1) return 'right';
        return 'right';
    }
    
    getAttackTargets(piece) {
        if (piece.type !== 'axe_warrior') return [];
        
        const targets = [];
        
        const wedgeDirection = this.getWedgeFormationDirection(piece);
        
        if (wedgeDirection) {
            const offset = this.getDirectionOffset(wedgeDirection);
            
            for (let distance = 1; distance <= 2; distance++) {
                const targetRow = piece.row + offset.row * distance;
                const targetCol = piece.col + offset.col * distance;
                
                if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                    targetCol >= 0 && targetCol < this.game.gridSizeX) {
                    
                    const targetPiece = this.game.grid[targetRow][targetCol];
                    if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                        targets.push({
                            piece: targetPiece,
                            row: targetRow,
                            col: targetCol,
                            distance: distance
                        });
                    }
                }
            }
        } else {
            const offset = this.getDirectionOffset(piece.direction || 'right');
            const targetRow = piece.row + offset.row;
            const targetCol = piece.col + offset.col;
            
            if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                targetCol >= 0 && targetCol < this.game.gridSizeX) {
                
                const targetPiece = this.game.grid[targetRow][targetCol];
                if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                    targets.push({
                        piece: targetPiece,
                        row: targetRow,
                        col: targetCol,
                        distance: 1
                    });
                }
            }
        }
        
        return targets;
    }
    
    canAttack(piece) {
        if (piece.type !== 'axe_warrior') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        
        const targets = this.getAttackTargets(piece);
        return targets.length > 0;
    }
    
    executeAttack(piece) {
        if (!this.canAttack(piece)) return false;
        
        // ★ 修复：同时检查 playerManager 的统一攻击记录，防止 formation.js 已攻击过的单位二次攻击
        if (this.game.playerManager.hasUnitAttacked(piece.id)) {
            return false;
        }
        
        const pieceKey = piece.id;
        if (this.usedThisTurn.has(pieceKey)) {
            return false;
        }
        
        const targets = this.getAttackTargets(piece);
        if (targets.length === 0) return false;
        
        const wedgeDirection = this.getWedgeFormationDirection(piece);
        const isInFormation = wedgeDirection !== null;
        const attackPower = isInFormation ? (piece.attackPower || 12) : 8;
        
        // 护甲耐久的额外伤害由攻击管线的 _handleAxeWarriorArmorDamage 统一处理
        // （原先这里又手动扣一次耐久并弹一次「-N护甲」，与管线重复）
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: attackPower,
            skipArmor: true,
            axeWarriorAttack: true
        });
        
        if (attackResults.totalDamage > 0 || targets.some(t => t.piece)) {
            this.usedThisTurn.add(pieceKey);
            // ★ 修复：同步记录到 playerManager 统一攻击记录
            this.game.playerManager.recordUnitAttack(piece.id);
            this.playAttackAnimation(piece);
        }
        
        return attackResults.totalDamage > 0;
    }
    
    showAttackIndicators(pieceOrPieces) {
        const pieces = (Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces])
            .filter(p => p && p.type === 'axe_warrior');
        if (pieces.length === 0) {
            this.clearOwnIndicators();
            return 0;
        }

        const cells = [];
        for (const piece of pieces) {
            const wedgeDirection = this.getWedgeFormationDirection(piece);
            if (wedgeDirection) {
                const offset = this.getDirectionOffset(wedgeDirection);
                for (let distance = 1; distance <= 2; distance++) {
                    cells.push({ row: piece.row + offset.row * distance, col: piece.col + offset.col * distance });
                }
            } else {
                const offset = this.getDirectionOffset(piece.direction || 'right');
                cells.push({ row: piece.row + offset.row, col: piece.col + offset.col });
            }
        }
        return this.showRangeCells(cells, {
            className: `attack-box axe-warrior-attack can-attack player${pieces[0].player}`,
            mode: 'absolute'
        });
    }
    
    handleAttackKey() {
        const axeWarriors = this.getSelectedAxeWarriors();
        
        if (axeWarriors.length === 0) {
            return false;
        }
        
        let attacked = false;
        
        for (const piece of axeWarriors) {
            if (this.executeAttack(piece)) {
                this.playAttackAnimation(piece);
                attacked = true;
            }
        }
        
        return attacked;
    }
    
    getSelectedAxeWarriors() {
        const axeWarriors = [];
        
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            for (const unit of this.game.selectedPieces) {
                const piece = this.game.grid[unit.row][unit.col];
                if (piece && piece.type === 'axe_warrior' && 
                    piece.player === this.game.playerManager.currentPlayerId) {
                    axeWarriors.push(piece);
                }
            }
        } else if (this.game.selectedPiece) {
            const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
            if (piece && piece.type === 'axe_warrior' && 
                piece.player === this.game.playerManager.currentPlayerId) {
                axeWarriors.push(piece);
            }
        }
        
        return axeWarriors;
    }
}

window.AxeWarriorManager = AxeWarriorManager;
