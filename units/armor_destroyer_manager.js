class ArmorDestroyerManager extends UnitManager {
    static ATTACK_FX = { selector: '.armor-destroyer-image', transform: 'rotate(60deg)', restore: 'rotate(0deg)', transition: 'transform 0.15s ease-in-out' };

    constructor(game) {
        super(game);
    }
    
    isMainDirection(direction) {
        return ['up', 'down', 'left', 'right'].includes(direction);
    }
    
    getAttackPositions(piece) {
        if (piece.type !== 'armor_destroyer') return [];
        
        const currentDirection = piece.direction || 'right';
        
        if (!this.isMainDirection(currentDirection)) {
            return [];
        }
        
        const positions = [];
        
        const leftDir = this.getLeftDirection(currentDirection);
        const rightDir = this.getRightDirection(currentDirection);
        
        const leftOffset = this.getDirectionOffset(leftDir);
        const rightOffset = this.getDirectionOffset(rightDir);
        
        const leftPos = {
            row: piece.row + leftOffset.row,
            col: piece.col + leftOffset.col,
            direction: leftDir
        };
        
        const rightPos = {
            row: piece.row + rightOffset.row,
            col: piece.col + rightOffset.col,
            direction: rightDir
        };
        
        if (leftPos.row >= 0 && leftPos.row < this.game.gridSizeY &&
            leftPos.col >= 0 && leftPos.col < this.game.gridSizeX) {
            positions.push(leftPos);
        }
        
        if (rightPos.row >= 0 && rightPos.row < this.game.gridSizeY &&
            rightPos.col >= 0 && rightPos.col < this.game.gridSizeX) {
            positions.push(rightPos);
        }
        
        return positions;
    }
    
    getAttackTargets(piece) {
        if (piece.type !== 'armor_destroyer') return [];
        
        const targets = [];
        const positions = this.getAttackPositions(piece);
        
        for (const pos of positions) {
            const targetPiece = this.game.grid[pos.row][pos.col];
            if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                targets.push({
                    piece: targetPiece,
                    row: pos.row,
                    col: pos.col
                });
            }
        }
        
        return targets;
    }
    
    canAttack(piece) {
        if (piece.type !== 'armor_destroyer') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        
        const targets = this.getAttackTargets(piece);
        return targets.length > 0;
    }
    
    executeAttack(piece) {
        if (!this.canAttack(piece)) return false;
        
        const pieceKey = piece.id;
        if (this.usedThisTurn.has(pieceKey)) {
            return false;
        }
        
        const targets = this.getAttackTargets(piece);
        if (targets.length === 0) return false;
        
        const attackPower = piece.attackPower || 6;
        const armorBreak = this.game.statusManager ? 
            this.game.statusManager.getArmorBreakValue(piece) : 0;
        
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: attackPower,
            armorPenetration: armorBreak
        });
        
        if (attackResults.totalDamage > 0) {
            this.usedThisTurn.add(pieceKey);
        }
        
        return attackResults.totalDamage > 0;
    }
    
    showAttackIndicators(pieceOrPieces) {
        const pieces = (Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces])
            .filter(p => p && p.type === 'armor_destroyer');
        if (pieces.length === 0) {
            this.clearOwnIndicators();
            return 0;
        }

        const cells = [];
        for (const piece of pieces) {
            for (const pos of this.getAttackPositions(piece)) {
                cells.push({ row: pos.row, col: pos.col });
            }
        }
        return this.showRangeCells(cells, {
            className: `attack-box armor-destroyer-attack can-attack player${pieces[0].player}`,
            mode: 'absolute'
        });
    }
    
    handleAttackKey(pieces) {
        if (!pieces || pieces.length === 0) return false;
        
        const armorDestroyers = pieces.filter(p => p && p.type === 'armor_destroyer');
        if (armorDestroyers.length === 0) return false;
        
        let anyAttacked = false;
        
        for (const piece of armorDestroyers) {
            const pieceKey = piece.id;
            if (this.usedThisTurn.has(pieceKey)) {
                continue;
            }
            
            if (this.executeAttack(piece)) {
                anyAttacked = true;
                this.playAttackAnimation(piece);
            }
        }
        
        if (anyAttacked) {
            this.showAttackIndicators(armorDestroyers);
        }
        
        return anyAttacked;
    }
}

window.ArmorDestroyerManager = ArmorDestroyerManager;
