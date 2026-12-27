class SelectionManager {
    constructor(game) {
        this.game = game;
    }
    
    getSelectedUnits() {
        const { selectedPiece, selectedPieces, grid, playerManager } = this.game;
        const currentPlayerId = playerManager.currentPlayerId;
        
        if (selectedPiece) {
            const piece = grid[selectedPiece.row][selectedPiece.col];
            if (piece && piece.player === currentPlayerId) {
                return [piece];
            }
            return [];
        }
        
        if (selectedPieces && selectedPieces.length > 0) {
            return selectedPieces.filter(p => p.player === currentPlayerId);
        }
        
        return [];
    }
    
    getSelectedUnitsOfType(type) {
        return this.getSelectedUnits().filter(p => p.type === type);
    }
    
    getSelectedPiece() {
        if (!this.game.selectedPiece) return null;
        
        const { row, col } = this.game.selectedPiece;
        return this.game.grid[row][col] || null;
    }
    
    hasSelectedUnits() {
        return this.getSelectedUnits().length > 0;
    }
    
    hasSelectedPiece() {
        return this.game.selectedPiece !== null;
    }
    
    hasBatchSelection() {
        return this.game.selectedPieces && this.game.selectedPieces.length > 0;
    }
    
    getSelectionInfo() {
        return {
            selectedPiece: this.game.selectedPiece,
            selectedPieces: this.game.selectedPieces,
            units: this.getSelectedUnits(),
            unitCount: this.getSelectedUnits().length,
            hasSingleSelection: this.hasSelectedPiece(),
            hasBatchSelection: this.hasBatchSelection()
        };
    }
    
    selectPiece(row, col, pieceId) {
        if (!this.game.gameActive) return;
        
        const piece = this.game.grid[row][col];
        if (piece && piece.isStructure) return;
        if (piece) {
            this.clearSelection();
            
            let selectedRow = row;
            let selectedCol = col;
            
            if ((piece.type === 'ballista' || piece.type === 'elephant_warrior') && piece.row !== undefined && piece.col !== undefined) {
                selectedRow = piece.row;
                selectedCol = piece.col;
            }
            
            this.game.selectedPiece = { row: selectedRow, col: selectedCol, id: pieceId };
            
            if (this.game.formationManager) {
                this.game.formationManager.checkAllFormations(piece.player);
            }

            // 选中塔上弓/弩的瞬间就朝最后鼠标指针定向，无需先等一次额外 mousemove。
            const pointerEvent = this.game.mouseHandler ? this.game.mouseHandler.lastMouseEvent : null;
            const aimMgr = this.game.aimedAttackManager;
            if (piece.type !== 'ballista' && pointerEvent && aimMgr &&
                aimMgr.isFlexibleAimed(piece) && aimMgr.isOwnTurn(piece)) {
                aimMgr.aimAtPointer(piece, pointerEvent);
            }
            
            if (piece.type === 'ballista' && this.game.ballistaManager) {
                // 读档/选中时把单位身上的瞄准角同步给管理器；否则未移动鼠标直接按空格会按旧 rotation 射偏
                if (typeof this.game.ballistaManager.syncRotationFromPiece === 'function') {
                    this.game.ballistaManager.syncRotationFromPiece(piece);
                }
                const mouseEvent = this.game.mouseHandler ? this.game.mouseHandler.lastMouseEvent : null;
                this.game.ballistaManager.showAttackIndicators(piece, mouseEvent);
            } else {
                this.showAttackIndicators(piece);
            }
            // ballista 也已创建指示器，同步到副本投影
            if (piece.type === 'ballista' && this.game.scrollingMap && this.game.projectionManager) {
                this.game.projectionManager.syncAttackIndicators();
            }
            
            if (this.game.mouseHandler) {
                // 多格单位（象兵/床弩）以锚点/中心为选中框与方向箭头的基准；
                // 点头部格选中时也要把箭头显示在正确的元素上。
                this.game.mouseHandler.createSelectionEffect(selectedRow, selectedCol);
            }
            
            eventBus.emit('piece:select', {
                row: selectedRow,
                col: selectedCol,
                pieceId,
                piece,
                player: piece.player,
                type: piece.type
            });
        }
    }
    
    clearSelection() {
        this.clearAttackIndicators();
        
        const previousPiece = this.game.selectedPiece;
        const previousPieces = this.game.selectedPieces ? [...this.game.selectedPieces] : [];
        
        if (previousPiece && this.game.ballistaManager) {
            const piece = this.game.grid[previousPiece.row]?.[previousPiece.col];
            if (piece && piece.type === 'ballista') {
                this.game.ballistaManager.clearAttackRange();
            }
        }
        
        this.game.selectedPiece = null;
        this.game.selectedPieces = [];
        
        if (this.game.mouseHandler) {
            this.game.mouseHandler.clearSelectionEffect();
        }
        
        eventBus.emit('piece:deselect', {
            previousSelection: {
                piece: previousPiece,
                pieces: previousPieces
            }
        });
        eventBus.emit('selection:clear', {});
    }
    
    batchSelect(pieces, options = {}) {
        this.clearSelection();
        
        this.game.selectedPieces = [...pieces];

        // 多选弓/弩：每个单位都按自己的中心指向同一个鼠标指针（各自 aimAngle 不同）。
        const pointerEvent = this.game.mouseHandler ? this.game.mouseHandler.lastMouseEvent : null;
        const aimMgr = this.game.aimedAttackManager;
        if (pointerEvent && aimMgr) {
            for (const piece of pieces) {
                if (aimMgr.isFlexibleAimed(piece) && aimMgr.isOwnTurn(piece)) aimMgr.aimAtPointer(piece, pointerEvent);
            }
        }
        
        if (this.game.formationManager && pieces.length > 0) {
            this.game.formationManager.checkAllFormations(pieces[0].player);
        }
        
        if (this.game.mouseHandler) {
            this.game.mouseHandler.clearSelectionEffect();
            pieces.forEach(piece => {
                this.game.mouseHandler.addSelectionEffect(piece);
            });
        }
        
        this.showAttackIndicatorsForMultiple(pieces);
        
        // 框选拖动中可静默更新集合，由 MouseHandler 在抬起时只发一次音效/提示事件。
        if (!options.silent) eventBus.emit('batch:select', { pieces });
    }
    
    showAttackIndicators(piece) {
        if (!piece) return;
        
        const mgr = this.game[UNIT_TYPE_TO_MANAGER[piece.type]];
        if (mgr && typeof mgr.showAttackIndicators === 'function') {
            mgr.showAttackIndicators(piece);
        }
        // 滚筒地图：将指示器克隆到所有副本投影的对应格子
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.syncAttackIndicators();
        }
    }
    
    showAttackIndicatorsForMultiple(pieces) {
        if (!pieces || pieces.length === 0) return;
        
        this.clearAttackIndicators();
        
        const swordWarriors = pieces.filter(p => p.type === 'sword_warrior');
        if (swordWarriors.length > 0 && this.game.swordWarriorManager) {
            this.game.swordWarriorManager.showAttackIndicators(swordWarriors);
        }
        
        const spearmen = pieces.filter(p => p.type === 'spearman');
        if (spearmen.length > 0 && this.game.spearmanManager) {
            this.game.spearmanManager.showAttackIndicators(spearmen);
        }
        
        const otherPieces = pieces.filter(p => p.type !== 'sword_warrior' && p.type !== 'spearman');
        
        otherPieces.forEach(piece => {
            const managerName = UNIT_TYPE_TO_MANAGER[piece.type];
            if (managerName && this.game[managerName]) {
                const manager = this.game[managerName];
                // 盾兵管理器不继承 UnitManager、没有攻击指示器接口；
                // 此前多选含盾兵时直接调用 manager.showAttackIndicators 抛 TypeError（每帧刷屏）。
                if (typeof manager.showAttackIndicatorsWithoutClear === 'function') {
                    manager.showAttackIndicatorsWithoutClear(piece);
                } else if (typeof manager.showAttackIndicators === 'function') {
                    manager.showAttackIndicators(piece);
                }
            }
        });
        
        // 滚筒地图：将指示器克隆到所有副本投影的对应格子
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.syncAttackIndicators();
        }
    }
    
    clearAttackIndicators() {
        const managerSet = new Set(Object.values(UNIT_TYPE_TO_MANAGER).filter(Boolean));
        managerSet.forEach(managerName => {
            const mgr = this.game[managerName];
            if (mgr && typeof mgr.clearAttackIndicators === 'function') {
                mgr.clearAttackIndicators();
            }
        });
        // 民夫攻击框由 throwerManager 独立管理
        if (this.game.throwerManager && typeof this.game.throwerManager.clearThrowerAttackRange === 'function') {
            this.game.throwerManager.clearThrowerAttackRange();
        }
        // 滚筒地图：从所有投影细胞中移除指示器
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.removeProjectionIndicators();
        }
    }
    
    updateAttackIndicators() {
        if (this.game.selectedPiece) {
            const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
            if (piece) {
                this.showAttackIndicators(piece);
            }
        }
        
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            this.showAttackIndicatorsForMultiple(this.game.selectedPieces);
        }
    }
}

window.SelectionManager = SelectionManager;
