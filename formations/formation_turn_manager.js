class FormationTurnManager {
    constructor(game) {
        this.game = game;
    }
    
    detectFormationStatusForActionPoints() {
        if (!this.game.formationManager) return;
        
        this.clearFormationStatusForActionPoints();
        
        const opponentPlayer = this.game.playerManager.currentPlayerId === 1 ? 2 : 1;
        
        this.game.formationManager.checkAllFormations(opponentPlayer, true);
        this.game.formationManager.checkAllFormations(this.game.playerManager.currentPlayerId, true);
        
        this.game.formationManager.checkAllHexagramFormations();
        
        if (this.game.throwerManager) {
            this.game.throwerManager.checkThrowerFormations();
        }
        
        this.saveFormationStatusForActionPoints();
        // ★ 候选阵型快照：AP 折扣以“当前所有候选阵型”为准（取包含单位的最大阵型人数）
        this.captureCandidateFormationSnapshot();
    }

    /**
     * 回合开始阵型快照（候选阵型模式）：
     * piece.turnStartFormations = Map('cand:<formationId>#<成员数>' → kind)
     * 之后移动首次扣费只需从键尾解析人数并取最大值；旧存档的 legacy id/type 仍可回退解析。
     */
    captureCandidateFormationSnapshot() {
        const fm = this.game.formationManager;
        if (!fm || typeof fm.refreshRegistry !== 'function') return;
        fm.refreshRegistry();
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row] && this.game.grid[row][col];
                if (!piece) continue;
                const formations = fm.getFormationsForPiece(piece.id) || [];
                piece.turnStartFormationStatus = formations.length > 0;
                piece.turnStartFormations = new Map(
                    formations.map(f => [`cand:${f.id}#${f.memberIds.length}`, f.kind])
                );
            }
        }
    }
    
    saveFormationStatusForActionPoints() {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece) {
                    piece.turnStartFormationStatus = piece.formationStatus;
                    piece.turnStartFormations = piece.formations ? new Map(piece.formations) : new Map();
                }
            }
        }
    }
    
    clearFormationStatusForActionPoints() {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece) {
                    piece.formationStatus = false;
                    piece.formations = new Map();
                }
            }
        }
    }
    
    detectFormationStatusAtTurnStart() {
        if (!this.game.formationManager) return;
        
        const opponentPlayer = this.game.playerManager.currentPlayerId === 1 ? 2 : 1;
        
        this.game.formationManager.checkAllFormations(opponentPlayer, false);
        this.game.formationManager.checkAllFormations(this.game.playerManager.currentPlayerId, false);
        
        this.game.formationManager.checkAllHexagramFormations();
        
        if (this.game.throwerManager) {
            this.game.throwerManager.checkThrowerFormations();
        }
    }
}

window.FormationTurnManager = FormationTurnManager;
