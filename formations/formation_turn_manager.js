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
