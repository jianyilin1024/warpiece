class ArmorDestroyerManager extends UnitManager {
    static ATTACK_FX = { selector: '.armor-destroyer-image', transform: 'rotate(60deg)', restore: 'rotate(0deg)', transition: 'transform 0.15s ease-in-out' };

    constructor(game) {
        super(game);
    }
    
    isMainDirection(direction) {
        return ['up', 'down', 'left', 'right'].includes(direction);
    }

    /* ───────────── 破甲锥一字长蛇（横行） ─────────────
     * 规则来源（与 formations/formation_rules.js 的 snake 候选、formations/formation.js 的标记保持一致）：
     * 只沿同一玩家 armor_destroyer 的连续段走（遇非 armor_destroyer、其他玩家或空格立即断开）；
     * 该段同高度、非水、长度 >=2 即成一字长蛇（不限旧 3~5 上限），可独立于旧通用 snake 3~5 线存在。
     * 成阵后无视每名成员自身 direction：每名成员的攻击范围重置为长蛇两端外侧格
     * （横向=最左端左一格 + 最右端右一格；纵向=最上端上一格 + 最下端下一格；越界端忽略）。
     * 同时属于横/纵两条长蛇（十字交叉）时取两条端格的并集。
     */
    _isArmorSnakeUnit(piece, player) {
        return !!piece && !piece.isDead && piece.player === player && piece.type === 'armor_destroyer';
    }

    _isWaterCell(row, col) {
        const gm = this.game.gridManager;
        if (!gm || typeof gm.getCellData !== 'function') return false;
        const data = gm.getCellData(row, col);
        return !!(data && data.terrainType === 'water');
    }

    /** 取包含 piece 的整条同玩家破甲锥连续段（沿指定轴；遇非破甲锥/其他玩家/空格立即断开） */
    _collectArmorSnakeLine(piece, horizontal) {
        const grid = this.game.grid;
        const height = this.game.gridSizeY;
        const width = this.game.gridSizeX;
        const dr = horizontal ? 0 : 1;
        const dc = horizontal ? 1 : 0;
        const inside = (r, c) => r >= 0 && r < height && c >= 0 && c < width;
        const member = p => this._isArmorSnakeUnit(p, piece.player);

        let startRow = piece.row;
        let startCol = piece.col;
        while (inside(startRow - dr, startCol - dc) && member(grid[startRow - dr][startCol - dc])) {
            startRow -= dr;
            startCol -= dc;
        }
        const line = [];
        let r = startRow;
        let c = startCol;
        while (inside(r, c) && member(grid[r][c])) {
            line.push(grid[r][c]);
            r += dr;
            c += dc;
        }
        return line;
    }

    /** 返回 piece 所在的全部破甲锥长蛇段；不满足成阵条件返回 [] */
    _getArmorSnakeLines(piece) {
        const lines = [];
        const baseHeight = piece.height || 0;
        for (const horizontal of [true, false]) {
            const line = this._collectArmorSnakeLine(piece, horizontal);
            if (line.length < 2) continue;
            if (!line.every(p => p.type === 'armor_destroyer')) continue;
            if (!line.every(p => (p.height || 0) === baseHeight)) continue;
            if (line.some(p => this._isWaterCell(p.row, p.col))) continue;
            lines.push({ horizontal, line });
        }
        return lines;
    }

    /**
     * 破甲锥长蛇的端格（每名成员都可攻击这些格）。
     * 不在任何破甲锥长蛇中返回 null（调用方回退旧行为）；是长蛇成员时返回数组，可能为空（两端都越界）。
     */
    _getArmorSnakeAttackCells(piece) {
        const lines = this._getArmorSnakeLines(piece);
        if (lines.length === 0) return null;
        const cells = [];
        const seen = new Set();
        for (const { horizontal, line } of lines) {
            const ends = [];
            if (horizontal) {
                const row = line[0].row;
                let minCol = Infinity, maxCol = -Infinity;
                for (const p of line) {
                    minCol = Math.min(minCol, p.col);
                    maxCol = Math.max(maxCol, p.col);
                }
                ends.push({ row, col: minCol - 1, direction: 'left' });
                ends.push({ row, col: maxCol + 1, direction: 'right' });
            } else {
                const col = line[0].col;
                let minRow = Infinity, maxRow = -Infinity;
                for (const p of line) {
                    minRow = Math.min(minRow, p.row);
                    maxRow = Math.max(maxRow, p.row);
                }
                ends.push({ row: minRow - 1, col, direction: 'up' });
                ends.push({ row: maxRow + 1, col, direction: 'down' });
            }
            for (const cell of ends) {
                if (cell.row < 0 || cell.row >= this.game.gridSizeY ||
                    cell.col < 0 || cell.col >= this.game.gridSizeX) continue;   // 越界端格忽略
                const key = `${cell.row},${cell.col}`;
                if (seen.has(key)) continue;
                seen.add(key);
                cells.push(cell);
            }
        }
        return cells;
    }

    getAttackPositions(piece) {
        if (piece.type !== 'armor_destroyer') return [];

        // 破甲锥一字长蛇：攻击范围重置为两端外侧格，完全无视自身 direction
        const snakeCells = this._getArmorSnakeAttackCells(piece);
        if (snakeCells) return snakeCells;
        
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

    /** 与 getAttackPositions 同源：供权威端射程门禁/通用指示器使用 */
    getAttackRange(piece) {
        return this.getAttackPositions(piece);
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
