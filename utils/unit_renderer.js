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
            case 'shield_bearer': this._renderShieldBearer(container, p, imagePrefix, unitData); break;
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

    static _renderShieldBearer(el, p, pref, unitData) {
        el.classList.add('shield-bearer');
        el.style.backgroundImage = this._img(this._base(p, pref));
        el.style.backgroundSize = 'cover';
        el.style.backgroundPosition = 'center';
        const armorOverlay = this._overlay(`${pref}images/armor and weapon/armor.png`, 'armor-overlay', 1);
        el.appendChild(armorOverlay);
        // 盾牌外观必须跟随单位状态：raised=抬起盾牌（默认 -45°）、erected=举盾（正面 0°、shield2）、
        // broken=破盾。旧实现无条件画 raised，导致跨回合/读档/权威快照 reloadAllPieces 后
        // 逻辑仍为 erected（保护范围/状态都在）但画面变成抬起盾牌（公共 BUG w3vx）。
        const mode = unitData && unitData.shieldMode;
        const broken = !!(unitData && (unitData.shieldBroken || mode === 'broken'));
        let shieldSrc;
        let shieldRot;
        if (broken) {
            shieldSrc = `${pref}images/armor and weapon/shields/broken_shield.png`;
            shieldRot = '-45deg';
        } else if (mode === 'erected') {
            shieldSrc = `${pref}images/armor and weapon/shields/shield2.png`;
            shieldRot = '0deg';
        } else {
            shieldSrc = `${pref}images/armor and weapon/shields/shield.png`;
            shieldRot = '-45deg';
        }
        const shieldOverlay = this._overlay(shieldSrc, 'shield-overlay', 2);
        shieldOverlay.style.transform = `rotate(${shieldRot})`;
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
        // 注意必须带 deg：_dirRotation 返回数字角度；此前拼成 rotate(270)（缺单位）被浏览器丢弃，
        // 导致非 right 朝向的弓手在跨回合/快照/读档重绘后弓方向被重置回默认 right（公共 BUG w3vx）。
        flash.style.transform = `rotate(${this._weaponRotation(unitData, unitData.direction || 'right')}deg)`;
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
        // 动画帧 1=松弦、6=拉满上弦（startReload 1→6，ATTACK_FRAMES 6→1）。
        // 4xvi：权威快照重绘（下一回合/读档/断线重连）曾无条件画回帧 1，
        // 即使持久化的 crossbowmanState=1 仍在，玩家也会看到弩手“被重置为未上弦”。
        // 与床弩 OverlayManager 按 ballistaState 选持久化帧同理，静态重绘必须跟随装填状态。
        const loaded = !!(unitData && Number(unitData.crossbowmanState) === 1);
        const frame = loaded ? 'crossbow_6.png' : 'crossbow_1.png';
        flash.src = `${pref}images/armor and weapon/crossbow_flash/${frame}`;
        flash.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2;';
        flash.style.transform = `rotate(${this._weaponRotation(unitData, unitData.direction || 'right')}deg)`;
        flash.style.transformOrigin = 'center center';
        el.appendChild(flash);
    }

    static _renderCavalry(el, unitData, p, pref) {
        el.classList.add('cavalry');
        const dir = unitData.direction || 'right';
        // 轻骑兵只有当前模式对应的一件武器：melee=近战弯刀；archer=骑射弓。
        // 旧实现无视 cavalryMode 永远画弯刀，且 snapshot/reload 后弓元素 display:none，
        // 导致「远程攻击状态的轻骑兵跨回合后近战刀和远程弓全部渲染 / 模式与武器不一致」。
        const mode = unitData && unitData.cavalryMode === 'archer' ? 'archer' : 'melee';
        el.dataset.cavalryMode = mode;
        el.style.backgroundImage = `${this._img(`${pref}images/armor and weapon/knight_armor.png`)}, ${this._img(this._base(p, pref))}`;
        el.style.backgroundSize = 'cover, cover';
        el.style.backgroundPosition = 'center, center';
        el.style.backgroundRepeat = 'no-repeat, no-repeat';
        const weaponSrc = mode === 'archer'
            ? `${pref}images/armor and weapon/bow_flash/bow_flash_0.png`
            : `${pref}images/armor and weapon/machete.png`;
        const weaponOverlay = this._overlay(weaponSrc, 'weapon-overlay', 2);
        if (mode === 'archer') {
            weaponOverlay.style.transform = `rotate(${this._dirRotation(dir)}deg)`;
            weaponOverlay.style.transformOrigin = 'center center';
        }
        el.appendChild(weaponOverlay);
        // 弓矢命中帧动画元素：仅在骑射攻击瞬间显示，静态/重绘后一律隐藏
        const bowFlash = document.createElement('img');
        bowFlash.className = 'bow-flash';
        bowFlash.src = `${pref}images/armor and weapon/bow_flash/bow_flash_0.png`;
        bowFlash.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:2;display:none;';
        // 显式再写 display（无头 DOM 桩不解析 cssText；真实浏览器同值幂等）
        bowFlash.style.display = 'none';
        bowFlash.style.transform = `rotate(${this._dirRotation(dir)}deg)`;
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

    /* ═══════════ 远程投射物（对手端表现） ═══════════
     * 服务端权威只把 attack 事件发给对手，且不重放攻击者的本地动画；对手端此前只扣血/飘字，
     * 看不到箭矢飞行。这里按 attack 事件里的 attacker/target 坐标还原与本端一致的箭矢动画
     * （只做表现，不改任何规则/血量；本端预测动画仍由各 UnitManager.flyProjectile 播放）。
     */
    /** 依据攻击者兵种返回 {image, className}；非远程箭矢返回 null */
    static projectileSpecForAttacker(attacker, data) {
        const type = (attacker && attacker.type) || (data && data.attackerType) || null;
        if (type === 'archer') {
            return { image: 'images/armor and weapon/bow_flash/arrow.png', className: 'arrow-projectile' };
        }
        if (type === 'crossbowman') {
            return { image: 'images/armor and weapon/crossbow_flash/crossbow_arrow.png', className: 'crossbow-arrow-projectile' };
        }
        if (type === 'cavalry') {
            const mode = (attacker && attacker.cavalryMode) || (data && data.attackerCavalryMode) || 'melee';
            if (mode === 'archer') {
                return { image: 'images/armor and weapon/bow_flash/arrow.png', className: 'arrow-projectile' };
            }
        }
        return null;
    }

    /**
     * 从一条 attack 规则事件解析远程投射物参数。
     * 事件只需带 attackerRow/attackerCol/targetRow/targetCol；攻击者兵种优先查本端
     * unitRegistry/grid，查不到时可退回 data.attackerType / data.attackerCavalryMode。
     * @returns {Object|null} 可直接传给 playProjectile 的参数
     */
    static remoteProjectileForAttack(data, game) {
        if (!data) return null;
        const fromRow = Number(data.attackerRow);
        const fromCol = Number(data.attackerCol);
        const toRow = Number(data.targetRow);
        const toCol = Number(data.targetCol);
        if (![fromRow, fromCol, toRow, toCol].every(Number.isFinite)) return null;
        let attacker = null;
        try {
            if (data.attackerId && game && game.unitRegistry && typeof game.unitRegistry.getById === 'function') {
                attacker = game.unitRegistry.getById(data.attackerId);
            }
            if (!attacker && game && game.grid && game.grid[fromRow]) {
                attacker = game.grid[fromRow][fromCol] || null;
            }
        } catch (_) { /* ignore */ }
        const spec = this.projectileSpecForAttacker(attacker, data);
        if (!spec) return null;
        // 与 archer/cavalry 本端 fireArrow 的 atan2 角度一致：right=0°、down=90°、left=180°、up=-90°(270°)
        const rotation = Math.atan2(toRow - fromRow, toCol - fromCol) * 180 / Math.PI;
        const distance = Math.abs(toRow - fromRow) + Math.abs(toCol - fromCol);
        return {
            image: spec.image,
            className: spec.className,
            fromRow, fromCol, toRow, toCol,
            rotation,
            duration: Math.min(220, Math.max(90, distance * 20))
        };
    }

    /**
     * 播放一支投射物（与 UnitManager.flyProjectile 同一套样式/飞行动画，独立于攻击结算）。
     * 无 DOM（服务端沙箱/纯无头规则测试）时安全返回 false。
     */
    static playProjectile(opts = {}) {
        if (typeof document === 'undefined' || !document || typeof document.getElementById !== 'function') return false;
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer || typeof document.createElement !== 'function') return false;
        const { image, className = 'arrow-projectile', fromRow, fromCol, toRow, toCol, rotation, duration } = opts;
        if (typeof image !== 'string' || !image) return false;
        if (![fromRow, fromCol, toRow, toCol].every(v => Number.isFinite(Number(v)))) return false;
        const gridCfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.GRID) || {};
        const cellSize = gridCfg.CELL_SIZE || 30;
        const gap = gridCfg.GAP != null ? gridCfg.GAP : 1;
        const degrees = typeof rotation === 'number' ? rotation : this._dirRotation(rotation || 'right');

        const projectile = document.createElement('img');
        projectile.src = image;
        projectile.className = className;
        projectile.style.position = 'absolute';
        projectile.style.zIndex = '100';
        projectile.style.pointerEvents = 'none';
        projectile.style.transformOrigin = 'center center';
        projectile.style.display = 'block';
        projectile.style.transform = `rotate(${degrees}deg)`;

        // 真实格心 = 列*32 + 16（旧 cellSize/2=15 在 32px 格中偏 1px）
        const startLeft = fromCol * (cellSize + gap) + (cellSize + gap) / 2;
        const startTop = fromRow * (cellSize + gap) + (cellSize + gap) / 2;
        const endLeft = toCol * (cellSize + gap) + (cellSize + gap) / 2;
        const endTop = toRow * (cellSize + gap) + (cellSize + gap) / 2;
        projectile.style.left = `${startLeft}px`;
        projectile.style.top = `${startTop}px`;
        mapContainer.appendChild(projectile);

        let finished = false;
        let started = false;
        const timers = [];
        const pushTimer = (fn, ms) => {
            const t = setTimeout(fn, ms);
            if (t && typeof t.unref === 'function') t.unref();
            timers.push(t);
            return t;
        };
        const finish = () => {
            if (finished) return;
            finished = true;
            for (const t of timers) clearTimeout(t);
            try { if (projectile.parentNode) projectile.parentNode.removeChild(projectile); } catch (_) { /* ignore */ }
        };
        const fly = () => {
            if (finished || started) return;
            started = true;
            const width = projectile.offsetWidth || 0;
            const height = projectile.offsetHeight || 0;
            const distance = Math.abs(toRow - fromRow) + Math.abs(toCol - fromCol);
            const ms = duration || Math.min(200, Math.max(60, distance * 20));
            const start = Date.now();
            const animate = () => {
                if (finished) return;
                const progress = Math.min((Date.now() - start) / Math.max(1, ms), 1);
                projectile.style.left = `${startLeft + (endLeft - startLeft) * progress - width / 2}px`;
                projectile.style.top = `${startTop + (endTop - startTop) * progress - height / 2}px`;
                if (progress < 1) {
                    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(animate);
                    else pushTimer(animate, 16);
                } else {
                    finish();
                }
            };
            animate();
        };
        projectile.onload = fly;
        projectile.onerror = finish;
        // 缓存图/无 onload 环境：短延时启动；最长兜底清理，避免残留 DOM
        pushTimer(fly, 60);
        pushTimer(finish, 2500);
        return true;
    }

    static _dirRotation(direction) {
        const map = { right: 0, down: 90, left: 180, up: 270, 'up-right': 315, 'down-right': 45, 'down-left': 135, 'up-left': 225 };
        return map[direction] || 0;
    }

    /** 塔上弓/弩的武器覆盖层可由鼠标指针连续定向；其余仍按八向。 */
    static _weaponRotation(unitData, direction) {
        const flexible = !!(unitData && unitData.statuses && typeof unitData.statuses.has === 'function' &&
            unitData.statuses.has('flexible_shot'));
        const angle = Number(unitData && unitData.aimAngle);
        if (flexible && unitData.aimAngle !== undefined && unitData.aimAngle !== null && Number.isFinite(angle)) return angle;
        return this._dirRotation(direction);
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = UnitRenderer;
}
