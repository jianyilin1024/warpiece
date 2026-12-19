class DirectionArrowManager {
    constructor(game) {
        this.game = game;
    }

    updateDirectionArrow(arrowElement, direction) {
        let rotation = 0;
        switch (direction) {
            case 'up': rotation = 0; break;
            case 'up-right': rotation = 45; break;
            case 'right': rotation = 90; break;
            case 'down-right': rotation = 135; break;
            case 'down': rotation = 180; break;
            case 'down-left': rotation = 225; break;
            case 'left': rotation = 270; break;
            case 'up-left': rotation = 315; break;
        }
        
        arrowElement.style.transform = `rotate(${rotation}deg)`;
    }

    createDirectionArrow(pieceElement, direction) {
        const arrowElement = pieceElement.querySelector('.direction-arrow');
        if (!arrowElement) return;
        
        this.updateDirectionArrow(arrowElement, direction);
    }

    showDirectionArrow(pieceElement, direction) {
        const arrowElement = pieceElement.querySelector('.direction-arrow');
        if (arrowElement) {
            this.updateDirectionArrow(arrowElement, direction);
            arrowElement.style.display = 'block';
        }
    }

    hideDirectionArrow(pieceElement) {
        const arrowElement = pieceElement.querySelector('.direction-arrow');
        if (arrowElement) {
            arrowElement.style.display = 'none';
        }
    }

    hideAllDirectionArrows() {
        const piecesLayer = document.getElementById('pieces-layer');
        if (!piecesLayer) return;
        
        const arrows = piecesLayer.querySelectorAll('.direction-arrow');
        arrows.forEach(arrow => {
            arrow.style.display = 'none';
        });
    }
}

window.DirectionArrowManager = DirectionArrowManager;
