class KnightApprenticeManager extends UnitManager {
    showAttackIndicators(piece) {
        return this.renderKnightIndicators(piece, false);
    }

    showAttackIndicatorsWithoutClear(piece) {
        return this.renderKnightIndicators(piece, true);
    }

    /** 骑士学徒：必须成反向楔形阵才有攻击范围 */
    renderKnightIndicators(piece, append) {
        if (!piece || !piece.direction) return 0;
        const formationInfo = this.isInReverseWedgeFormation(piece);
        if (!formationInfo) return 0;
        return this.showConeIndicators(piece, formationInfo.direction, {
            maxRange: 3,
            includeSide: true,
            append
        });
    }

    static ATTACK_FX = { selector: '.lance-overlay', transform: 'scale(1.2) rotate(45deg)', restore: 'rotate(45deg)' };

    constructor(game) {
        super(game);
        this.wedgeFormationBonusUsed = new Map();
    }
    
    resetTurnUsage() {
        super.resetTurnUsage();
        this.wedgeFormationBonusUsed.clear();
    }
    
    isInReverseWedgeFormation(piece) {
        if (!piece || (piece.type !== 'knight' && piece.type !== 'knight_apprentice')) {
            return false;
        }
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                if (this.game.grid[row][col] !== null) continue;
                
                const emptyRow = row;
                const emptyCol = col;
                
                const directions = [
                    { row: -1, col: 0, name: '上', nameEn: 'up' },
                    { row: 1, col: 0, name: '下', nameEn: 'down' },
                    { row: 0, col: -1, name: '左', nameEn: 'left' },
                    { row: 0, col: 1, name: '右', nameEn: 'right' }
                ];
                
                const neighbors = [];
                let missingDirection = null;
                
                for (const dir of directions) {
                    const checkRow = emptyRow + dir.row;
                    const checkCol = emptyCol + dir.col;
                    
                    if (checkRow >= 0 && checkRow < this.game.gridSizeY && 
                        checkCol >= 0 && checkCol < this.game.gridSizeX) {
                        const neighbor = this.game.grid[checkRow][checkCol];
                        if (neighbor && 
                            (neighbor.type === 'knight' || neighbor.type === 'knight_apprentice') &&
                            neighbor.player === piece.player) {
                            neighbors.push({ row: checkRow, col: checkCol, piece: neighbor, dir: dir.name });
                        } else {
                            missingDirection = dir.name;
                        }
                    } else {
                        missingDirection = dir.name;
                    }
                }
                
                if (neighbors.length === 3 && missingDirection) {
                    let allNotInWater = true;
                    if (this.game.gridManager) {
                        for (const neighbor of neighbors) {
                            const cellData = this.game.gridManager.getCellData(neighbor.row, neighbor.col);
                            if (cellData && cellData.terrainType === 'water') {
                                allNotInWater = false;
                                break;
                            }
                        }
                    }
                    if (!allNotInWater) {
                        continue;
                    }
                    
                    const oppositeDirection = this.getOppositeDirection(missingDirection);
                    const formationDirectionEn = this.normalizeDirection(oppositeDirection);
                    
                    const allNeighbors = [...neighbors, piece].filter(n => n.piece || n === piece);
                    const pieceDirection = piece.direction || 'right';
                    const normalizedPieceDirection = this.normalizeDirection(pieceDirection);
                    
                    const allSameDirection = allNeighbors.every(n => {
                        const nDirection = n.piece ? n.piece.direction : n.direction;
                        return this.normalizeDirection(nDirection || 'right') === normalizedPieceDirection;
                    });
                    
                    if (!allSameDirection) {
                        continue;
                    }
                    
                    if (normalizedPieceDirection !== formationDirectionEn) {
                        continue;
                    }
                    
                    const coreOffset = this.getDirectionOffset(oppositeDirection);
                    const coreRow = emptyRow + coreOffset.row;
                    const coreCol = emptyCol + coreOffset.col;
                    
                    if (piece.row === coreRow && piece.col === coreCol) {
                        return {
                            center: { row: emptyRow, col: emptyCol },
                            core: { row: coreRow, col: coreCol, piece: piece },
                            direction: formationDirectionEn,
                            isCore: true
                        };
                    }
                    
                    for (const neighbor of neighbors) {
                        if (neighbor.row === piece.row && neighbor.col === piece.col) {
                            
                            return {
                                center: { row: emptyRow, col: emptyCol },
                                core: { row: coreRow, col: coreCol },
                                direction: formationDirectionEn,
                                isCore: false
                            };
                        }
                    }
                }
            }
        }
        
        return false;
    }
    
    getOppositeDirection(direction) {
        const oppositeMap = {
            '上': '下',
            '下': '上',
            '左': '右',
            '右': '左',
            'up': 'down',
            'down': 'up',
            'left': 'right',
            'right': 'left'
        };
        return oppositeMap[direction] || direction;
    }
    
    normalizeDirection(direction) {
        const directionMap = {
            '上': 'up',
            '下': 'down',
            '左': 'left',
            '右': 'right',
            'up': 'up',
            'down': 'down',
            'left': 'left',
            'right': 'right'
        };
        return directionMap[direction] || 'right';
    }
    
    getChineseDirection(direction) {
        const chineseMap = {
            'up': '上',
            'down': '下',
            'left': '左',
            'right': '右',
            '上': '上',
            '下': '下',
            '左': '左',
            '右': '右'
        };
        return chineseMap[direction] || direction;
    }
    
    canUseWedgeBonus(piece) {
        const pieceKey = piece.id;
        return !this.wedgeFormationBonusUsed.has(pieceKey);
    }
    
    useWedgeBonus(piece) {
        const pieceKey = piece.id;
        this.wedgeFormationBonusUsed.set(pieceKey, true);
    }
    
    getAttackRange(piece) {
        const formationInfo = this.isInReverseWedgeFormation(piece);
        
        if (!formationInfo) return [];
        
        const direction = formationInfo.direction;
        const offset = this.getDirectionOffset(direction);
        const targets = [];
        
        for (let i = 1; i <= 3; i++) {
            const targetRow = piece.row + offset.row * i;
            const targetCol = piece.col + offset.col * i;
            
            if (targetRow < 0 || targetRow >= this.game.gridSizeY ||
                targetCol < 0 || targetCol >= this.game.gridSizeX) {
                break;
            }
            
            const targetPiece = this.game.grid[targetRow][targetCol];
            
            if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player !== piece.player) {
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
        
        return targets;
    }
    
    calculateDamage(piece) {
        const pieceId = piece.id;
        const moveCount = this.game.movementManager.getPieceMoves(pieceId) || 0;
        return 5 * moveCount;
    }
    
    autoAttack(piece) {
        if (!piece || piece.health <= 0) return false;
        
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        
        const formationInfo = this.isInReverseWedgeFormation(piece);
        if (!formationInfo) return false;
        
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
    
    
    
    updatePieceVisual(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) return;
        
        const direction = piece.direction || 'right';
        
        if (piece.type === 'knight_apprentice') {
            const lanceOverlay = pieceElement.querySelector('.lance-overlay');
            if (lanceOverlay) {
                const rotationMap = {
                    'right': '0deg',
                    'down': '90deg',
                    'left': '180deg',
                    'up': '270deg',
                    'up-right': '45deg',
                    'down-right': '135deg',
                    'down-left': '225deg',
                    'up-left': '315deg'
                };
                const baseRotation = 45;
                const directionRotation = parseInt(rotationMap[direction]) || 0;
                lanceOverlay.style.transform = `rotate(${baseRotation + directionRotation}deg)`;
            }
        }
        
        this.game.directionArrowManager.createDirectionArrow(pieceElement, direction);
    }
    
    updatePieceVisuals(piece, searchRow, searchCol) {
        const piecesLayer = document.getElementById('pieces-layer');
        const row = searchRow !== undefined ? searchRow : piece.row;
        const col = searchCol !== undefined ? searchCol : piece.col;
        const pieceElement = piecesLayer.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        
        if (!pieceElement) return;
        
        const direction = piece.direction || 'right';
        
        if (piece.type === 'knight_apprentice') {
            const lanceOverlay = pieceElement.querySelector('.lance-overlay');
            if (lanceOverlay) {
                const rotationMap = {
                    'right': '0deg',
                    'down': '90deg',
                    'left': '180deg',
                    'up': '270deg',
                    'up-right': '45deg',
                    'down-right': '135deg',
                    'down-left': '225deg',
                    'up-left': '315deg'
                };
                const baseRotation = 45;
                const directionRotation = parseInt(rotationMap[direction]) || 0;
                lanceOverlay.style.transform = `rotate(${baseRotation + directionRotation}deg)`;
                lanceOverlay.style.transformOrigin = 'center center';
            }
        }
    }
}
