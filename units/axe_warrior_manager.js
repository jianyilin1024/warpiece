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
    
    /**
     * 战斧兵当前可用攻击格（不筛选目标）：
     *  - 候选阵型模式：叠加所有包含该单位的 axe_wedge 阵型范围（X 形阵中心 = 4 方向各 2 格）；
     *  - 若已被自动攻击锁定（战斧本身手动，保留兼容）只取锁定范围；
     *  - 无阵型：自身朝向面前 1 格。
     */
    getAttackRangeCells(piece) {
        if (!piece || piece.type !== 'axe_warrior') return [];
        const fm = this.game.formationManager;
        if (fm && typeof fm.getMemberAttackRanges === 'function') {
            const ranges = fm.getMemberAttackRanges(piece);
            if (Array.isArray(ranges) && ranges.length) {
                return ranges.map(c => ({ row: c.row, col: c.col }));
            }
        }
        const wedgeDirection = this.getWedgeFormationDirection(piece);
        if (wedgeDirection) {
            const offset = this.getDirectionOffset(wedgeDirection);
            return [1, 2].map(distance => ({
                row: piece.row + offset.row * distance,
                col: piece.col + offset.col * distance
            })).filter(c => c.row >= 0 && c.row < this.game.gridSizeY && c.col >= 0 && c.col < this.game.gridSizeX);
        }
        const offset = this.getDirectionOffset(piece.direction || 'right');
        const targetRow = piece.row + offset.row;
        const targetCol = piece.col + offset.col;
        if (targetRow < 0 || targetRow >= this.game.gridSizeY || targetCol < 0 || targetCol >= this.game.gridSizeX) return [];
        return [{ row: targetRow, col: targetCol }];
    }

    getAttackTargets(piece) {
        if (piece.type !== 'axe_warrior') return [];
        const targets = [];
        const seen = new Set();
        for (const cell of this.getAttackRangeCells(piece)) {
            const key = `${cell.row},${cell.col}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const targetPiece = this.game.grid[cell.row] && this.game.grid[cell.row][cell.col];
            if (targetPiece && !targetPiece.isDead && targetPiece.player !== piece.player) {
                targets.push({
                    piece: targetPiece,
                    row: cell.row,
                    col: cell.col,
                    distance: Math.max(Math.abs(cell.row - piece.row), Math.abs(cell.col - piece.col))
                });
            } else if (!targetPiece && this.game.battleManager) {
                // 盾牌保护范围即使没有单位也是合法攻击目标：命中覆盖该格、且来向会被挡下的敌方盾牌
                const shieldBearer = typeof this.game.battleManager.getEnemyShieldBlockingAttack === 'function'
                    ? this.game.battleManager.getEnemyShieldBlockingAttack(cell.row, cell.col, piece)
                    : this.game.battleManager.checkShieldProtectionAtPosition(cell.row, cell.col, piece);
                if (shieldBearer && shieldBearer.player !== piece.player) {
                    targets.push({
                        piece: null,
                        shieldBearer,
                        type: 'shield',
                        row: cell.row,
                        col: cell.col,
                        distance: Math.max(Math.abs(cell.row - piece.row), Math.abs(cell.col - piece.col))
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
        
        const fm = this.game.formationManager;
        const hasCandidateWedge = !!(fm && typeof fm.getAttackOptionsForPiece === 'function' &&
            fm.getAttackOptionsForPiece(piece).some(o => o.kind === 'axe_wedge'));
        const isInFormation = this.getWedgeFormationDirection(piece) !== null || hasCandidateWedge;
        const attackPower = isInFormation ? (piece.attackPower || 12) : 8;
        
        // 护甲耐久的额外伤害由攻击管线的 _handleAxeWarriorArmorDamage 统一处理
        // （原先这里又手动扣一次耐久并弹一次「-N护甲」，与管线重复）
        const attackResults = this.emitAttackToCells(piece, targets, {
            baseDamage: attackPower,
            skipArmor: true,
            axeWarriorAttack: true
        });
        
        const acted = attackResults.totalDamage > 0 || targets.some(t => t.piece || t.shieldBearer);
        if (acted) {
            this.usedThisTurn.add(pieceKey);
            // ★ 修复：同步记录到 playerManager 统一攻击记录
            this.game.playerManager.recordUnitAttack(piece.id);
            this.playAttackAnimation(piece);
        }
        
        // 伤害被盾牌完全吸收（本体 0 伤害）也是一次有效攻击：不能返回 false，否则 AI/键盘会当失败重试
        return acted;
    }
    
    showAttackIndicators(pieceOrPieces) {
        const pieces = (Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces])
            .filter(p => p && p.type === 'axe_warrior');
        if (pieces.length === 0) {
            this.clearOwnIndicators();
            return 0;
        }

        const cells = [];
        const seen = new Set();
        for (const piece of pieces) {
            for (const c of this.getAttackRangeCells(piece)) {
                const key = `${c.row},${c.col}`;
                if (seen.has(key)) continue;
                seen.add(key);
                cells.push(c);
            }
        }
        return this.showRangeCells(cells, {
            className: `attack-box axe-warrior-attack can-attack player${pieces[0].player}`,
            mode: 'absolute'
        });
    }
    
    handleAttackKey(selectedUnits = null) {
        // AI/程序化调用会显式传入单位数组；只有键盘/UI 直接调用才回退读取当前选中。
        const axeWarriors = Array.isArray(selectedUnits)
            ? selectedUnits.filter(piece => piece && !piece.isDead && piece.type === 'axe_warrior' &&
                piece.player === this.game.playerManager.currentPlayerId)
            : this.getSelectedAxeWarriors();
        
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
