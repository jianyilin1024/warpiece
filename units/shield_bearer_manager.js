class ShieldBearerManager {
    constructor(game) {
        this.game = game;
        this.usedThisTurn = new Set();
        this.protectionIndicators = [];
        
        this.initEventListeners();
    }
    
    initEventListeners() {
        this.boundHandleSpaceKey = this.handleSpaceKey.bind(this);
        eventBus.off('key:space', this.boundHandleSpaceKey);
        eventBus.on('key:space', this.boundHandleSpaceKey);
    }
    
    destroy() {
        eventBus.off('key:space', this.boundHandleSpaceKey);
    }
    
    resetTurnUsage() {
        this.usedThisTurn.clear();
    }
    
    getProtectionRange(piece) {
        if (!piece || !piece.direction) return [];
        
        let perpendicular;
        if (piece.direction === 'right' || piece.direction === 'left') {
            perpendicular = { row: 1, col: 0 };
        } else {
            perpendicular = { row: 0, col: 1 };
        }
        
        const positions = [
            { row: piece.row, col: piece.col },
            { row: piece.row - perpendicular.row, col: piece.col - perpendicular.col },
            { row: piece.row + perpendicular.row, col: piece.col + perpendicular.col }
        ];
        
        return positions.filter(pos => 
            pos.row >= 0 && pos.row < this.game.gridSizeY &&
            pos.col >= 0 && pos.col < this.game.gridSizeX
        );
    }
    
    isPositionBlockedByShieldDirection(shieldBearer, targetRow, targetCol, fromRow, fromCol) {
        if (!shieldBearer || !shieldBearer.direction) {
            return false;
        }
        
        const protectionRange = this.getProtectionRange(shieldBearer);
        const isTargetProtected = protectionRange.some(pos => pos.row === targetRow && pos.col === targetCol);
        
        if (!isTargetProtected) {
            return false;
        }
        
        const moveDirection = this.getMoveDirection(fromRow, fromCol, targetRow, targetCol);
        const shieldDirection = shieldBearer.direction;
        
        const blockedMoveDirections = {
            'up': ['down', 'down-left', 'down-right', 'left', 'right'],
            'down': ['up', 'up-left', 'up-right', 'left', 'right'],
            'left': ['right', 'up-right', 'down-right', 'up', 'down'],
            'right': ['left', 'up-left', 'down-left', 'up', 'down']
        };
        
        const isBlocked = blockedMoveDirections[shieldDirection] && blockedMoveDirections[shieldDirection].includes(moveDirection);
        
        return isBlocked;
    }
    
    getMoveDirection(fromRow, fromCol, toRow, toCol) {
        const rowDiff = toRow - fromRow;
        const colDiff = toCol - fromCol;
        
        if (rowDiff < 0 && colDiff === 0) return 'up';
        if (rowDiff > 0 && colDiff === 0) return 'down';
        if (rowDiff === 0 && colDiff < 0) return 'left';
        if (rowDiff === 0 && colDiff > 0) return 'right';
        if (rowDiff < 0 && colDiff < 0) return 'up-left';
        if (rowDiff < 0 && colDiff > 0) return 'up-right';
        if (rowDiff > 0 && colDiff < 0) return 'down-left';
        if (rowDiff > 0 && colDiff > 0) return 'down-right';
        
        return null;
    }
    
    getFrontPositions(piece) {
        if (!piece || !piece.direction) return [];
        
        const directionOffsets = {
            'right': { row: 0, col: 1 },
            'left': { row: 0, col: -1 },
            'up': { row: -1, col: 0 },
            'down': { row: 1, col: 0 }
        };
        
        const offset = directionOffsets[piece.direction];
        if (!offset) return [];
        
        let perpendicular;
        if (piece.direction === 'right' || piece.direction === 'left') {
            perpendicular = { row: 1, col: 0 };
        } else {
            perpendicular = { row: 0, col: 1 };
        }
        
        const frontRow = piece.row + offset.row;
        const frontCol = piece.col + offset.col;
        
        const positions = [
            { row: frontRow, col: frontCol },
            { row: frontRow - perpendicular.row, col: frontCol - perpendicular.col },
            { row: frontRow + perpendicular.row, col: frontCol + perpendicular.col }
        ];
        
        return positions.filter(pos => 
            pos.row >= 0 && pos.row < this.game.gridSizeY &&
            pos.col >= 0 && pos.col < this.game.gridSizeX
        );
    }
    
    getShieldBlockInfo(attacker, centerRow, centerCol, enemyOnly = false) {
        const aliveUnits = this.game.unitRegistry ? this.game.unitRegistry.getAll() : (this.game.aliveUnits || this.game.pieces);
        const attackArea = new Set();
        
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                const row = centerRow + dr;
                const col = centerCol + dc;
                if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX) {
                    attackArea.add(`${row},${col}`);
                }
            }
        }
        
        const blockingShields = [];
        
        for (const piece of aliveUnits) {
            if (piece.type === 'shield_bearer' && piece.shieldMode === 'erected' && piece.shield) {
                const shieldHealth = piece.shield.health !== undefined ? piece.shield.health : piece.shield;
                if (shieldHealth <= 0) continue;
                
                if (enemyOnly && attacker && piece.player === attacker.player) {
                    continue;
                }
                
                const protectionRange = this.getProtectionRange(piece);
                
                const overlappingPositions = protectionRange.filter(pos => 
                    attackArea.has(`${pos.row},${pos.col}`)
                );
                
                if (overlappingPositions.length > 0) {
                    const shieldDirection = piece.direction;
                    
                    const blockedAttackDirections = {
                        'up': ['down', 'down-left', 'down-right', 'left', 'right'],
                        'down': ['up', 'up-left', 'up-right', 'left', 'right'],
                        'left': ['right', 'up-right', 'down-right', 'up', 'down'],
                        'right': ['left', 'up-left', 'down-left', 'up', 'down']
                    };
                    
                    let shouldBlock = false;
                    for (const overlapPos of overlappingPositions) {
                        const attackDirection = this.getAttackDirection(attacker, { row: overlapPos.row, col: overlapPos.col });
                        if (blockedAttackDirections[shieldDirection] && blockedAttackDirections[shieldDirection].includes(attackDirection)) {
                            shouldBlock = true;
                            break;
                        }
                    }
                    
                    if (shouldBlock) {
                        blockingShields.push({
                            shieldBearer: piece,
                            protectionRange: protectionRange,
                            frontPositions: this.getFrontPositions(piece)
                        });
                    }
                }
            }
        }
        
        return blockingShields;
    }
    
    getAttackDirection(attacker, target) {
        if (!attacker || !target) return null;
        
        const rowDiff = target.row - attacker.row;
        const colDiff = target.col - attacker.col;
        
        if (Math.abs(colDiff) > Math.abs(rowDiff)) {
            return colDiff > 0 ? 'right' : 'left';
        } else if (Math.abs(rowDiff) > Math.abs(colDiff)) {
            return rowDiff > 0 ? 'down' : 'up';
        } else {
            if (colDiff > 0) return 'right';
            else if (colDiff < 0) return 'left';
            else if (rowDiff > 0) return 'down';
            else return 'up';
        }
    }
    
    showProtectionRange(piece, clearExisting = true) {
        if (clearExisting) {
            this.clearProtectionRange();
        }
        
        const positions = this.getProtectionRange(piece);
        const mapContainer = document.getElementById('map-container');
        const cellSize = 30;
        const gap = 2;
        
        const direction = piece.direction;
        
        positions.forEach((pos, index) => {
            const existingIndicator = this.protectionIndicators.find(
                ind => ind.dataset.row == pos.row && ind.dataset.col == pos.col
            );
            
            if (existingIndicator) return;
            
            const indicator = document.createElement('div');
            indicator.className = 'shield-protection-indicator';
            indicator.style.position = 'absolute';
            indicator.style.width = `${cellSize}px`;
            indicator.style.height = `${cellSize}px`;
            indicator.style.backgroundColor = 'rgba(0, 0, 0, 0.2)';
            indicator.style.left = `${pos.col * (cellSize + gap)}px`;
            indicator.style.top = `${pos.row * (cellSize + gap)}px`;
            indicator.style.pointerEvents = 'none';
            indicator.style.zIndex = '1';
            indicator.dataset.row = pos.row;
            indicator.dataset.col = pos.col;
            
            let borderStyle = '';
            const borderWidth = '3px';
            const borderColor = 'black';
            
            if (direction === 'left') {
                if (index === 0) {
                    borderStyle = `border-left: ${borderWidth} solid ${borderColor};`;
                } else if (index === 1) {
                    borderStyle = `border-top: ${borderWidth} solid ${borderColor}; border-left: ${borderWidth} solid ${borderColor};`;
                } else if (index === 2) {
                    borderStyle = `border-bottom: ${borderWidth} solid ${borderColor}; border-left: ${borderWidth} solid ${borderColor};`;
                }
            } else if (direction === 'right') {
                if (index === 0) {
                    borderStyle = `border-right: ${borderWidth} solid ${borderColor};`;
                } else if (index === 1) {
                    borderStyle = `border-top: ${borderWidth} solid ${borderColor}; border-right: ${borderWidth} solid ${borderColor};`;
                } else if (index === 2) {
                    borderStyle = `border-bottom: ${borderWidth} solid ${borderColor}; border-right: ${borderWidth} solid ${borderColor};`;
                }
            } else if (direction === 'up') {
                if (index === 0) {
                    borderStyle = `border-top: ${borderWidth} solid ${borderColor};`;
                } else if (index === 1) {
                    borderStyle = `border-top: ${borderWidth} solid ${borderColor}; border-left: ${borderWidth} solid ${borderColor};`;
                } else if (index === 2) {
                    borderStyle = `border-top: ${borderWidth} solid ${borderColor}; border-right: ${borderWidth} solid ${borderColor};`;
                }
            } else if (direction === 'down') {
                if (index === 0) {
                    borderStyle = `border-bottom: ${borderWidth} solid ${borderColor};`;
                } else if (index === 1) {
                    borderStyle = `border-bottom: ${borderWidth} solid ${borderColor}; border-left: ${borderWidth} solid ${borderColor};`;
                } else if (index === 2) {
                    borderStyle = `border-bottom: ${borderWidth} solid ${borderColor}; border-right: ${borderWidth} solid ${borderColor};`;
                }
            }
            
            indicator.style.cssText += borderStyle;
            
            mapContainer.appendChild(indicator);
            this.protectionIndicators.push(indicator);
        });
    }
    
    clearProtectionRange() {
        this.protectionIndicators.forEach(indicator => {
            if (indicator.parentNode) {
                indicator.parentNode.removeChild(indicator);
            }
        });
        this.protectionIndicators = [];
    }
    
    /** 盾牌模式切换的前置规则（客户端乐观执行与服务端权威共用同一套判断） */
    canToggleShieldMode(piece) {
        if (!piece || piece.type !== 'shield_bearer') return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (piece.movesThisTurn > 0) return false;
        if (piece.shieldBroken) return false;
        if (this.usedThisTurn.has(piece.id)) return false;
        return true;
    }

    toggleShieldMode(piece, options) {
        if (!this.canToggleShieldMode(piece)) {
            return false;
        }
        const opts = options || {};
        // 服务端权威沙箱没有真实 DOM：跳过视觉更新，只做规则状态/状态层修改
        const skipDom = !!(opts.skipDom || this.game.isServerMode);
        let shieldOverlay = null;
        if (!skipDom) {
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer && piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
            if (!pieceElement) return false;
            shieldOverlay = pieceElement.querySelector('.shield-overlay');
            if (!shieldOverlay) return false;
        }
        const pieceId = piece.id;
        const shield2Image = 'images/armor%20and%20weapon/shields/shield2.png';
        const shield1Image = 'images/armor%20and%20weapon/shields/shield.png';

        if (!piece.shieldMode || piece.shieldMode === 'raised') {
            piece.shieldMode = 'erected';
            if (!skipDom) {
                shieldOverlay.style.transition = 'transform 0.3s ease-out';
                shieldOverlay.style.transform = 'rotate(0deg)';
                setTimeout(() => {
                    shieldOverlay.style.backgroundImage = `url(${shield2Image})`;
                }, 150);
                this.showProtectionRange(piece);
            }
            piece.shield = {
                health: 16,
                maxHealth: 16,
                armor: 6,
                durability: Infinity
            };
            this.game.statusManager.addStatus(piece, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE, 2);
        } else if (piece.shieldMode === 'erected') {
            piece.shieldMode = 'raised';
            if (!skipDom) {
                this.clearProtectionRange();
                shieldOverlay.style.backgroundImage = `url(${shield1Image})`;
                setTimeout(() => {
                    shieldOverlay.style.transition = 'transform 0.3s ease-out';
                    shieldOverlay.style.transform = 'rotate(-45deg)';
                }, 150);
            }
            piece.shield = null;
            this.game.statusManager.removeStatus(piece, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE);
        }

        this.usedThisTurn.add(pieceId);

        // 联机权威：本地乐观切换后把「目标模式」作为意图上报；服务端拥有最终裁定，
        // 拒绝/回合快照会把它同步回权威状态。热座/单机/服务端沙箱不发。
        if (!this.game.isServerMode && this.game.isOnlineMode && this.game.authorityMode &&
            this.game.onlineBattle && this.game.onlineBattle.connected &&
            typeof this.game.onlineBattle.sendIntent === 'function' &&
            !(this.game.onlineSync && this.game.onlineSync._receiving)) {
            this.game.onlineBattle.sendIntent({
                type: 'toggleShield',
                from: { row: piece.row, col: piece.col },
                mode: piece.shieldMode
            });
        }
        return true;
    }
    
    updateProtectionRangeDisplay(piece) {
        if (!piece || piece.type !== 'shield_bearer') return;
        
        if (piece.shieldMode === 'erected' && piece.shield) {
            const positions = this.getProtectionRange(piece);
            const needsDisplay = positions.some(pos => 
                !this.protectionIndicators.some(ind => 
                    ind.dataset.row == pos.row && ind.dataset.col == pos.col
                )
            );
            
            if (needsDisplay) {
                this.showProtectionRange(piece, false);
            }
        }
    }
    
    updateAllShieldBearersProtectionRange() {
        this.clearProtectionRange();
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.type === 'shield_bearer' && piece.shieldMode === 'erected' && piece.shield) {
                    this.showProtectionRange(piece, false);
                }
            }
        }
    }
    
    updateShieldVisuals(piece) {
        if (!piece || piece.type !== 'shield_bearer') return;
        
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) return;
        
        const shieldOverlay = pieceElement.querySelector('.shield-overlay');
        if (!shieldOverlay) return;
        
        if (piece.shieldMode === 'erected') {
            if (piece.shield && piece.shield.health !== undefined && piece.shield.health <= 0) {
                piece.shieldMode = 'broken';
                piece.shield = null;
                piece.shieldBroken = true;
                
                const brokenShieldImage = 'images/armor and weapon/shields/broken_shield.png';
                shieldOverlay.style.backgroundImage = `url(${brokenShieldImage})`;
                shieldOverlay.style.transform = 'rotate(-45deg)';
                
                this.clearProtectionRange();
                this.game.statusManager.removeStatus(piece, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE);
            }
        }
    }
    
    handleSpaceKey() {
        let pieces = [];
        
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            pieces = this.game.selectedPieces.filter(piece => 
                piece && piece.type === 'shield_bearer' && 
                piece.player === this.game.playerManager.currentPlayerId
            );
        } else if (this.game.selectedPiece) {
            const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
            if (piece && piece.type === 'shield_bearer' && piece.player === this.game.playerManager.currentPlayerId) {
                pieces = [piece];
            }
        }
        
        if (pieces.length === 0) {
            return false;
        }
        
        let anySuccess = false;
        
        for (const piece of pieces) {
            const success = this.toggleShieldMode(piece);
            if (success) {
                anySuccess = true;
            }
        }
        
        return anySuccess;
    }
}

window.ShieldBearerManager = ShieldBearerManager;
