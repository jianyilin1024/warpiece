class OverlayManager {
    constructor(game) {
        this.game = game;
    }
    
    applyPieceOverlay(pieceElement, piece, player) {
        if (!piece) return;
        UnitRenderer.render(pieceElement, piece, player);
        const aimMgr = this.game && this.game.aimedAttackManager;
        if (aimMgr && typeof aimMgr.restoreAimVisual === 'function') aimMgr.restoreAimVisual(piece, pieceElement);
        // 新 DOM（权威快照/重绘/改兵种）必须重新带出斗将专属标记；不能只依赖开局那一次持久效果刷新。
        const pem = this.game && this.game.persistentEffectManager;
        if (pem && typeof pem.applyDuelPieceVisual === 'function') pem.applyDuelPieceVisual(pieceElement, piece);
        this.renderStatusBadges(pieceElement, piece);
        if (piece.type === 'ballista') {
            this._applyBallistaExtras(pieceElement, piece);
        }
    }

    static statusGlyphs = {
        fire_attack: '火', burning: '灼', stunned: '晕', poisoned: '毒', curse: '咒',
        flexible_attack: '灵', flexible_shot: '射', magic_attack: '魔', armor_break: '碎',
        armor_penetration: '破', impact: '冲', impact_resistance: '稳', resistant: '抗',
        synchronized: '同', arrogant: '傲', jealous: '妒', greedy: '贪', gluttonous: '食',
        lustful: '欲', lazy: '懒', angry: '怒', cowardly: '怯'
    };

    renderStatusBadges(el, piece) {
        if (!el?.querySelector) return;
        el.querySelector('.status-ribbon')?.remove();
        if (!piece.statuses?.size || piece.isDead || piece.isStructure) return;
        const defaults = Unit.UNIT_TRAITS[piece.type]?.statuses || {};
        const states = this.game.statusManager.getStatusDisplayInfo(piece).filter(s =>
            defaults[s.type.toUpperCase()] !== s.value || !Object.hasOwn(defaults, s.type.toUpperCase()));
        if (!states.length) return;
        const ribbon = document.createElement('span');
        ribbon.className = 'status-ribbon';
        const label = states.map(s => s.name + (Number.isFinite(s.value) ? ' ' + s.value : '')).join('、');
        ribbon.setAttribute('aria-label', label);
        // 26px 棋子保留中间兵种图。超过两个时显示余数，悬停棋子可在原状态栏查阅全部明细。
        for (const state of states.slice(0, 2)) {
            const badge = document.createElement('span');
            badge.dataset.state = state.type;
            badge.textContent = (OverlayManager.statusGlyphs[state.type] || state.name[0]) +
                (Number.isFinite(state.value) ? state.value : '');
            ribbon.appendChild(badge);
        }
        if (states.length > 2) {
            const more = document.createElement('span');
            more.className = 'status-more';
            more.textContent = '+' + (states.length - 2);
            ribbon.appendChild(more);
        }
        el.appendChild(ribbon);
    }

    _applyBallistaExtras(pieceElement, piece) {
        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            const rows = piece.occupiedCells.map(c => c.row);
            const cols = piece.occupiedCells.map(c => c.col);
            const minCol = Math.min(...cols), maxCol = Math.max(...cols);
            const minRow = Math.min(...rows), maxRow = Math.max(...rows);
            const cellSize = 30, gap = 2;
            const width = (maxCol - minCol + 1) * (cellSize + gap) - gap;
            let healthBar = pieceElement.querySelector('.base-health-bar');
            if (!healthBar) {
                healthBar = document.createElement('div');
                healthBar.className = 'base-health-bar';
                healthBar.style.width = `${width * 0.9}px`;
                healthBar.style.bottom = '-20px';
                const healthBarFill = document.createElement('div');
                healthBarFill.className = 'health-bar-fill';
                healthBarFill.style.width = '100%';
                healthBarFill.style.backgroundColor = '#4ade80';
                healthBar.appendChild(healthBarFill);
                pieceElement.appendChild(healthBar);
            }
        }
        let crossbowSrc = 'images/ballista/ballista_crossbow.png';
        if (piece.ballistaAnimationFrame && piece.ballistaAnimationFrame >= 1) {
            if (piece.ballistaAnimationFrame >= 22) crossbowSrc = 'images/ballista/ballista_crossbow_final.png';
            else if (piece.ballistaAnimationFrame >= 21) crossbowSrc = 'images/ballista/ballista_crossbow_f21.png';
            else if (piece.ballistaAnimationFrame >= 15) crossbowSrc = `images/ballista/ballista_crossbow_f${piece.ballistaAnimationFrame}.png`;
            else if (piece.ballistaAnimationFrame >= 8) crossbowSrc = `images/ballista/ballista_crossbow_f${piece.ballistaAnimationFrame}.png`;
            else crossbowSrc = `images/ballista/ballista_crossbow_f${piece.ballistaAnimationFrame}.png`;
        } else if (piece.ballistaState !== undefined) {
            const s = piece.ballistaState;
            if (s === 3) crossbowSrc = 'images/ballista/ballista_crossbow_final.png';
            else if (s === 2) crossbowSrc = 'images/ballista/ballista_crossbow_f14.png';
            else if (s === 1) crossbowSrc = 'images/ballista/ballista_crossbow_f7.png';
        }
        const crossbowEl = pieceElement.querySelector('.ballista-crossbow-overlay');
        if (crossbowEl) crossbowEl.style.backgroundImage = `url("${crossbowSrc}")`;
    }
    
    createImageOverlay(imageSrc, className, zIndex) {
        const overlay = document.createElement('div');
        if (className) overlay.className = className;
        overlay.style.position = 'absolute';
        overlay.style.top = '0';
        overlay.style.left = '0';
        overlay.style.width = '100%';
        overlay.style.height = '100%';
        overlay.style.backgroundImage = `url("${imageSrc}")`;
        overlay.style.backgroundSize = 'contain';
        overlay.style.backgroundPosition = 'center';
        overlay.style.backgroundRepeat = 'no-repeat';
        overlay.style.pointerEvents = 'none';
        overlay.style.zIndex = zIndex !== undefined ? String(zIndex) : '2';
        return overlay;
    }
    
    getDirectionRotation(direction) {
        return UnitRenderer._dirRotation(direction);
    }
}

window.OverlayManager = OverlayManager;
