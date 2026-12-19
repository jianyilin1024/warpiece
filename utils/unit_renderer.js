class UnitRenderer {
    static render(container, unitData, player, options = {}) {
        while (container.firstChild) container.removeChild(container.firstChild);
        container.style.backgroundImage = 'none';

        const type = unitData.type || unitData;
        const p = player != null ? player : (unitData.player || 1);
        const direction = unitData.direction || 'right';
        const occupiedCells = unitData.occupiedCells || null;
        const imagePrefix = options.imagePrefix || '';

        switch (type) {
            case 'civilian': this._renderCivilian(container, p, imagePrefix); break;
            case 'axe_warrior': this._renderAxeWarrior(container, p, imagePrefix); break;
            case 'armor_destroyer': this._renderArmorDestroyer(container, p, imagePrefix); break;
            case 'sword_warrior': this._renderSwordWarrior(container, p, imagePrefix); break;
            case 'spearman': this._renderSpearman(container, p, imagePrefix); break;
            case 'thrower_civilian': this._renderThrowerCivilian(container, p, imagePrefix); break;
            case 'strongman': this._renderStrongman(container, p, imagePrefix); break;
            case 'shield_bearer': this._renderShieldBearer(container, p, imagePrefix); break;
            case 'archer': this._renderArcher(container, unitData, p, imagePrefix); break;
            case 'crossbowman': this._renderCrossbowman(container, unitData, p, imagePrefix); break;
            case 'cavalry': this._renderCavalry(container, unitData, p, imagePrefix); break;
            case 'knight': this._renderKnight(container, p, direction, imagePrefix); break;
            case 'mage': this._renderMage(container, p, imagePrefix); break;
            case 'healer': this._renderHealer(container, p, imagePrefix); break;
            case 'ballista': this._renderBallista(container, unitData, imagePrefix); break;
            case 'knight_apprentice': this._renderKnightApprentice(container, p, imagePrefix); break;
            case 'strong_civilian': this._renderStrongCivilian(container, p, imagePrefix); break;
            case 'swift_civilian': this._renderSwiftCivilian(container, p, imagePrefix); break;
            case 'elephant_warrior': this._renderElephantWarrior(container, p, direction, imagePrefix); break;
            default: this._renderDefault(container, p, imagePrefix); break;
        }
    }

    static _img(src) { return `url("${src}")`; }

    static _overlay(src, className, zIndex) {
        const el = document.createElement('div');
        if (className) el.className = className;
        el.style.position = 'absolute';
        el.style.top = '0';
        el.style.left = '0';
        el.style.width = '100%';
        el.style.height = '100%';
        el.style.backgroundImage = this._img(src);
        el.style.backgroundSize = 'contain';
        el.style.backgroundPosition = 'center';
        el.style.backgroundRepeat = 'no-repeat';
        el.style.pointerEvents = 'none';
        el.style.zIndex = String(zIndex || 2);
        return el;
    }

    static _base(p, imagePrefix) {
        return `${imagePrefix}images/${p === 1 ? 'player_1_unit.png' : 'player_2_unit.png'}`;
    }

    static _renderCivilian(el, p, pref) {
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _renderAxeWarrior(el, p, pref) {
        el.classList.add('axe-warrior');
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/armor.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover';
        el.style.backgroundPosition = 'center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat';
        el.appendChild(this._overlay(`${pref}images/armor and weapon/axe.png`, 'axe-overlay'));
    }

    static _renderArmorDestroyer(el, p, pref) {
        el.classList.add('armor-destroyer');
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/ArmorDestroyer.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover';
        el.style.backgroundPosition = 'center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat';
    }

    static _renderSwordWarrior(el, p, pref) {
        el.classList.add('sword-warrior');
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/sword.png`)}, ${this._img(`${pref}images/armor and weapon/armor.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover, cover';
        el.style.backgroundPosition = 'center, center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat, no-repeat';
        el.appendChild(this._overlay(`${pref}images/armor and weapon/sword.png`, 'sword-overlay'));
    }

    static _renderSpearman(el, p, pref) {
        el.classList.add('spearman');
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/armor.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover';
        el.style.backgroundPosition = 'center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat';
        el.appendChild(this._overlay(`${pref}images/armor and weapon/spear.png`, 'spear-overlay'));
    }

    static _renderThrowerCivilian(el, p, pref) {
        el.classList.add('thrower-civilian');
        const img = `${pref}images/${p === 1 ? 'player_1_thrower_flash/player_1_thrower_1.png' : 'player_2_thrower_flash/player_2_thrower_1.png'}`;
        el.style.backgroundImage = this._img(img);
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _renderStrongman(el, p, pref) {
        el.classList.add('strongman');
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        el.appendChild(this._overlay(`${pref}images/armor and weapon/flagstaff.png`, 'flagstaff-overlay'));
        el.style.transform = 'scale(1.2)';
        el.style.transformOrigin = 'center center';
    }

    static _renderShieldBearer(el, p, pref) {
        el.classList.add('shield-bearer');
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        const armorOverlay = this._overlay(`${pref}images/armor and weapon/armor.png`, 'armor-overlay', 1);
        el.appendChild(armorOverlay);
        const shieldOverlay = this._overlay(`${pref}images/armor and weapon/shields/shield.png`, 'shield-overlay', 2);
        shieldOverlay.style.transform = 'rotate(-45deg)';
        el.appendChild(shieldOverlay);
    }

    static _renderArcher(el, unitData, p, pref) {
        el.classList.add('archer');
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        const flash = document.createElement('img');
        flash.className = 'bow-flash';
        flash.src = `${pref}images/armor and weapon/bow_flash/bow_flash_0.png`;
        flash.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2;';
        flash.style.transform = `rotate(${this._dirRotation(unitData.direction || 'right')})`;
        flash.style.transformOrigin = 'center center';
        el.appendChild(flash);
    }

    static _renderCrossbowman(el, unitData, p, pref) {
        el.classList.add('crossbowman');
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        const flash = document.createElement('img');
        flash.className = 'crossbow-flash';
        flash.src = `${pref}images/armor and weapon/crossbow_flash/crossbow_1.png`;
        flash.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2;';
        flash.style.transform = `rotate(${this._dirRotation(unitData.direction || 'right')})`;
        flash.style.transformOrigin = 'center center';
        el.appendChild(flash);
    }

    static _renderCavalry(el, unitData, p, pref) {
        el.classList.add('cavalry');
        const dir = unitData.direction || 'right';
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/knight_armor.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover';
        el.style.backgroundPosition = 'center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat';
        const weaponOverlay = this._overlay(`${pref}images/armor and weapon/machete.png`, 'weapon-overlay', 2);
        el.appendChild(weaponOverlay);
        const bowFlash = document.createElement('img');
        bowFlash.className = 'bow-flash';
        bowFlash.src = `${pref}images/armor and weapon/bow_flash/bow_flash_0.png`;
        bowFlash.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2;display:none;';
        bowFlash.style.transform = `rotate(${this._dirRotation(dir)})`;
        bowFlash.style.transformOrigin = 'center center';
        el.appendChild(bowFlash);
    }

    static _renderKnight(el, p, dir, pref) {
        el.classList.add('knight');
        const map1 = { up: 'p1_knight_up.png', down: 'p1_knight_down.png', left: 'p1_knight_left.png', right: 'p1_knight_right.png' };
        const map2 = { up: 'p2_knight_up.png', down: 'p2_knight_down.png', left: 'p2_knight_left.png', right: 'p2_knight_right.png' };
        const map = p === 1 ? map1 : map2;
        const knightImage = `${pref}images/armor and weapon/knights/${map[dir] || map.right}`;
        const img = document.createElement('img');
        img.className = 'knight-image';
        img.src = knightImage;
        img.style.cssText = 'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) scale(1.25);width:auto;height:auto;max-width:none;max-height:none;pointer-events:none;z-index:1;';
        el.appendChild(img);
    }

    static _renderMage(el, p, pref) {
        el.classList.add('mage');
        el.style.backgroundImage = this._img(`${pref}images/${p === 1 ? 'player_1_magician.png' : 'player_2_magician.png'}`);
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _renderHealer(el, p, pref) {
        el.classList.add('healer');
        el.style.backgroundImage = this._img(`${pref}images/${p === 1 ? 'player_1_curer.png' : 'player_2_curer.png'}`);
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _renderBallista(el, unitData, pref) {
        el.classList.add('ballista');
        const occ = unitData.occupiedCells;
        if (occ && occ.length > 1) {
            const rows = occ.map(c => c.row);
            const cols = occ.map(c => c.col);
            const minCol = Math.min(...cols), maxCol = Math.max(...cols);
            const minRow = Math.min(...rows), maxRow = Math.max(...rows);
            const cs = 30, gap = 2;
            el.style.width = `${(maxCol - minCol + 1) * (cs + gap) - gap}px`;
            el.style.height = `${(maxRow - minRow + 1) * (cs + gap) - gap}px`;
            el.style.zIndex = '10';
        }
        el.style.backgroundImage = 'none';
        el.style.backgroundColor = 'transparent';

        const dirMap = { right: 0, down: 90, left: 180, up: 270, 'up-right': 315, 'down-right': 45, 'down-left': 135, 'up-left': 225 };
        const baseRot = dirMap[unitData.direction || 'right'] || 0;

        const baseEl = this._overlay(`${pref}images/ballista/ballista_base.png`, 'ballista-base-overlay', 1);
        baseEl.style.backgroundSize = 'cover';
        baseEl.style.transformOrigin = 'center center';
        baseEl.style.transform = `rotate(${baseRot}deg)`;
        el.appendChild(baseEl);

        let crossbowSrc = `${pref}images/ballista/ballista_crossbow.png`;
        const cRot = unitData.crossbowRotation || 0;

        const crossbowEl = this._overlay(crossbowSrc, 'ballista-crossbow-overlay', 2);
        crossbowEl.style.backgroundSize = 'cover';
        crossbowEl.style.transformOrigin = 'center center';
        crossbowEl.style.transform = `rotate(${cRot}deg)`;
        el.appendChild(crossbowEl);
    }

    static _renderKnightApprentice(el, p, pref) {
        el.classList.add('knight-apprentice');
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/armor.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover';
        el.style.backgroundPosition = 'center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat';
        const lanceOverlay = this._overlay(`${pref}images/armor and weapon/lance.png`, 'lance-overlay', 3);
        lanceOverlay.style.transform = 'rotate(45deg)';
        lanceOverlay.style.backgroundSize = 'contain';
        el.appendChild(lanceOverlay);
    }

    static _renderStrongCivilian(el, p, pref) {
        el.classList.add('strong-civilian');
        el.style.backgroundImage = this._img(`${pref}images/${p === 1 ? 'player_1_strong_civilian.png' : 'player_2_strong_civilian.png'}`);
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _renderSwiftCivilian(el, p, pref) {
        el.classList.add('swift-civilian');
        el.style.backgroundImage = this._img(`${pref}images/${p === 1 ? 'player_1_swift_civilian.png' : 'player_2_swift_civilian.png'}`);
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _renderElephantWarrior(el, p, direction, pref) {
        el.classList.add('elephant-warrior');
        // 左右移动用侧视图；上下移动用俯视图（朝下由 CSS 垂直镜像；P1/P2 用不同宝石颜色）
        const vertical = direction === 'up' || direction === 'down';
        const topImg = p === 1 ? 'elephant_warrior_top.png' : 'elephant_warrior_top_p2.png';
        const src = vertical
            ? `${pref}images/${topImg}`
            : `${pref}images/${p === 1 ? 'elephant_warrior' : 'elephant_warrior_2'}.png`;
        const img = document.createElement('img');
        img.src = src;
        img.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;object-fit:contain;image-rendering:pixelated;';
        el.appendChild(img);
    }

    static _renderDefault(el, p, pref) {
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
    }

    static _dirRotation(direction) {
        const map = { right: 0, down: 90, left: 180, up: 270, 'up-right': 315, 'down-right': 45, 'down-left': 135, 'up-left': 225 };
        return map[direction] || 0;
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = UnitRenderer;
}
