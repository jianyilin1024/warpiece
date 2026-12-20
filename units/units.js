class Unit {
    constructor(player, row, col, type = 'civilian') {
        this.player = player;
        this.row = row;
        this.col = col;
        this.type = type;
        
        this.tempHealth = 0;
        this.armor = null;
        
        this.movesThisTurn = 0;
        this.formationStatus = false;
        this.turnStartFormationStatus = false;
        this.turnStartFormations = new Map();
        // 自动攻击单位首次自动攻击后的攻击范围锁定（候选阵型机制；跨当前+下一行动阶段，阵型解散重组后清空）
        this.autoAttackRangeLock = null;
        this.formations = new Map();
        this.statuses = new Map();
        this.name = '';
        
        this.proficiency = 0;
        
        this.direction = 'right';
        
        this.shieldMode = 'raised';
        
        this.height = 0;
        
        this.isDead = false;
        this.shieldBroken = false;
        this.hasAttacked = false;
        this.attackedShieldThisTurn = false;
        this.occupiedCells = [{ row: row, col: col }];
        this.extraMoves = 0;
        this.tempHealthArmor = 0;
        
        this.attacksThisTurn = 0;
        this.lastTurnMoves = 0;
        this.lastTurnAttacks = 0;
        this.totalMoves = 0;
        this.totalAttacks = 0;
        this.damageDealt = 0;
        this.damageTaken = 0;
        
        this.setTypeProperties();
        if (type === 'crossbowman') {
            this.crossbowmanState = 0;
            this.crossbowmanSpacePressedThisTurn = false;
        }
    }
    
    updateHeight(cellData) {
        if (cellData && typeof cellData.height === 'number') {
            this.height = cellData.height;
        }
    }
    
    canMove() {
        return this.movesThisTurn < this.moveSpeed;
    }
    
    move(newRow, newCol) {
        this.row = newRow;
        this.col = newCol;
        this.movesThisTurn++;
        this.totalMoves++;
        if (this.occupiedCells && this.occupiedCells.length === 1) {
            this.occupiedCells = [{ row: newRow, col: newCol }];
        }
    }
    
    recordAttack() {
        this.attacksThisTurn++;
        this.totalAttacks++;
    }
    
    recordDamageDealt(damage) {
        this.damageDealt += damage;
    }
    
    recordDamageTaken(damage) {
        this.damageTaken += damage;
    }
    
    resetTurn() {
        this.lastTurnMoves = this.movesThisTurn;
        this.lastTurnAttacks = this.attacksThisTurn;
        this.movesThisTurn = 0;
        this.attacksThisTurn = 0;
    }
    
    isInWedgeFormation(grid, gridSizeX, gridSizeY, gridManager = null) {
        if (this.type !== 'strong_civilian' && this.type !== 'axe_warrior') {
            return false;
        }
        
        // 历史遗留：这里读 window.game，而 game 实例从来没有挂到 window 上，
        // 导致"水中不能结阵"的校验一直没生效。改为由调用方传入 gridManager。
        const gm = gridManager || (typeof window !== 'undefined' && window.game && window.game.gridManager) || null;
        
        const directions = [
            { row: -1, col: 0, name: '上' },
            { row: 1, col: 0, name: '下' },
            { row: 0, col: -1, name: '左' },
            { row: 0, col: 1, name: '右' }
        ];
        
        const myHeight = this.height || 0;
        
        for (const dir of directions) {
            const emptyRow = this.row + dir.row;
            const emptyCol = this.col + dir.col;
            
            if (emptyRow >= 0 && emptyRow < gridSizeY && 
                emptyCol >= 0 && emptyCol < gridSizeX && 
                grid[emptyRow][emptyCol] === null) {
                
                let validUnitCount = 0;
                let missingDirection = null;
                let allSameHeight = true;
                let allNotInWater = true;
                
                for (const checkDir of directions) {
                    const checkRow = emptyRow + checkDir.row;
                    const checkCol = emptyCol + checkDir.col;
                    
                    if (checkRow >= 0 && checkRow < gridSizeY && 
                        checkCol >= 0 && checkCol < gridSizeX) {
                        
                        const neighbor = grid[checkRow][checkCol];
                        if (neighbor && 
                            (neighbor.type === 'strong_civilian' || neighbor.type === 'axe_warrior') && 
                            neighbor.player === this.player) {
                            const neighborHeight = neighbor.height || 0;
                            if (neighborHeight !== myHeight) {
                                allSameHeight = false;
                            }
                            if (gm) {
                                const cellData = gm.getCellData(checkRow, checkCol);
                                if (cellData && cellData.terrainType === 'water') {
                                    allNotInWater = false;
                                }
                            }
                            validUnitCount++;
                        } else {
                            missingDirection = checkDir;
                        }
                    }
                }
                
                if (validUnitCount === 3 && missingDirection && allSameHeight && allNotInWater) {
                    const extraCells = this.getExtraCellsForWedge(emptyRow, emptyCol, missingDirection, gridSizeX, gridSizeY);
                    let hasSameTypeInExtraCells = false;
                    
                    for (const cell of extraCells) {
                        if (cell.row >= 0 && cell.row < gridSizeY && 
                            cell.col >= 0 && cell.col < gridSizeX) {
                            const piece = grid[cell.row][cell.col];
                            if (piece && !piece.isDead && piece.type === this.type && piece.player === this.player) {
                                hasSameTypeInExtraCells = true;
                                break;
                            }
                        }
                    }
                    
                    if (hasSameTypeInExtraCells) {
                        continue;
                    }
                    
                    return {
                        center: { row: emptyRow, col: emptyCol, piece: this },
                        missingSide: {
                            row: emptyRow + missingDirection.row,
                            col: emptyCol + missingDirection.col
                        },
                        formationType: 'wedge',
                        direction: missingDirection
                    };
                }
            }
        }
        
        return false;
    }
    
    getExtraCellsForWedge(emptyRow, emptyCol, missingDirection, gridSizeX, gridSizeY) {
        const cells = [];
        
        const dir = missingDirection.name;
        
        if (dir === '右') {
            cells.push({ row: emptyRow - 1, col: emptyCol - 1 });
            cells.push({ row: emptyRow + 1, col: emptyCol - 1 });
        } else if (dir === '左') {
            cells.push({ row: emptyRow - 1, col: emptyCol + 1 });
            cells.push({ row: emptyRow + 1, col: emptyCol + 1 });
        } else if (dir === '下') {
            cells.push({ row: emptyRow - 1, col: emptyCol - 1 });
            cells.push({ row: emptyRow - 1, col: emptyCol + 1 });
        } else if (dir === '上') {
            cells.push({ row: emptyRow + 1, col: emptyCol - 1 });
            cells.push({ row: emptyRow + 1, col: emptyCol + 1 });
        }
        
        return cells;
    }
    
    // 获取单位显示名称（名称数据统一来自 data/units.json）
    getDisplayName() {
        const data = window.UNIT_DATA && window.UNIT_DATA[this.type];
        return (data && data.name) || this.type;
    }
    
    // 复制单位（用于训练转换）
    copy() {
        const newUnit = new Unit(this.player, this.row, this.col, this.type);
        newUnit.health = this.health;
        newUnit.tempHealth = this.tempHealth;
        newUnit.armor = this.armor ? { ...this.armor } : null;
        newUnit.name = this.name;
        return newUnit;
    }
    
    // 转换单位类型
    transformTo(newType) {
        this.type = newType;
        this.setTypeProperties();
        
        // 转换时保持当前生命值比例
        const maxHealth = this.getMaxHealth();
        const healthRatio = this.health / 8; // 相对于基础民夫的比例
        this.health = Math.min(Math.floor(maxHealth * healthRatio), maxHealth);
    }
    
    // 获取最大生命值
    getMaxHealth() {
        return this.maxHealth || (Unit.UNIT_STATS[this.type] && Unit.UNIT_STATS[this.type].hp) || 8;
    }
    
    /* ──── 单位数值表 ────
     * 唯一的内置回退表：hp / atk / spd / range。
     * 实际生效值由 data/units.json 经 data_loader.js 写入 GAME_CONFIG.UNITS 后覆盖；
     * 两者必须一致（tests/headless_smoke.js 会校验），否则 file:// 与 http:// 下数值不同。
     */
    static UNIT_STATS = {
        civilian:           { hp: 8,  atk: 6,  spd: 3, range: 1 },
        strong_civilian:    { hp: 12, atk: 8,  spd: 2, range: 1 },
        swift_civilian:     { hp: 6,  atk: 6,  spd: 5, range: 1 },
        thrower_civilian:   { hp: 6,  atk: 6,  spd: 2, range: 3 },
        axe_warrior:        { hp: 12, atk: 12, spd: 3, range: 1 },
        armor_destroyer:    { hp: 6,  atk: 6,  spd: 4, range: 1 },
        sword_warrior:      { hp: 8,  atk: 8,  spd: 3, range: 1 },
        spearman:           { hp: 8,  atk: 8,  spd: 2, range: 1 },
        strongman:          { hp: 12, atk: 10, spd: 2, range: 1 },
        shield_bearer:      { hp: 16, atk: 0,  spd: 2, range: 1 },
        archer:             { hp: 6,  atk: 6,  spd: 2, range: 12 },
        crossbowman:        { hp: 6,  atk: 6,  spd: 2, range: 16 },
        cavalry:            { hp: 12, atk: 12, spd: 6, range: 1 },
        knight:             { hp: 16, atk: 16, spd: 5, range: 1 },
        knight_apprentice:  { hp: 10, atk: 10, spd: 5, range: 1 },
        mage:               { hp: 6,  atk: 6,  spd: 3, range: 20 },
        healer:             { hp: 6,  atk: 6,  spd: 3, range: 12 },
        ballista:           { hp: 20, atk: 20, spd: 2, range: 20 },
        elephant_warrior:   { hp: 32, atk: 8,  spd: 4, range: 16 }
    };

    /** 兵种专属属性：护甲[值,耐久]、破甲、初始状态、特殊标记 */
    static UNIT_TRAITS = {
        axe_warrior:       { armor: [6, 10], statuses: { ARMOR_BREAK: 1, FLEXIBLE_ATTACK: true } },
        armor_destroyer:   { pen: 6, statuses: { ARMOR_PENETRATION: 6 } },
        sword_warrior:     { armor: [3, 6] },
        spearman:          { armor: [3, 8] },
        strongman:         { armor: [0, 0], statuses: { IMPACT: 1 } },
        shield_bearer:     { armor: [6, 10] },
        archer:            { armor: [0, 0], fireType: 'arc' },
        crossbowman:       { armor: [0, 0], pen: 2, fireType: 'direct', statuses: { ARMOR_PENETRATION: 2, FLEXIBLE_ATTACK: true } },
        cavalry:           { armor: [4, 18], pen: 4, fireType: 'arc', cavalryMode: 'melee', statuses: { ARMOR_PENETRATION: 4, FLEXIBLE_ATTACK: true } },
        knight:            { armor: [6, 18], autoAttack: true, attackMode: 'normal' },
        knight_apprentice: { armor: [4, 12], autoAttack: true, requiresFormation: true },
        mage:              { armor: [0, 0], cooldowns: { mageAttackCooldown: 3, mageCurrentCooldown: 0, lastCombatRound: -1 }, statuses: { MAGIC_ATTACK: true, FLEXIBLE_SHOT: 20 } },
        healer:            { armor: [0, 0], cooldowns: { healerAttackCooldown: 3, healerCurrentCooldown: 0, lastCombatRound: -1 }, statuses: { FLEXIBLE_SHOT: 12 } },
        ballista:          { armor: [5, 20], cooldowns: { ballistaAttackCooldown: 3, ballistaCurrentCooldown: 0, ballistaAnimationFrame: 0, lastCombatRound: -1 }, multiCell: true },
        elephant_warrior:  { armor: [7, 10], maxArmor: 10, armorDurability: 10, maxArmorDurability: 12, armorType: 'heavy', multiCell: true, statuses: { ARMOR_BREAK: 1 } }
    };

    // 设置单位类型的属性（可用于实例方法或静态方法）
    static setUnitProperties(unit, type) {
        const stats = Unit.UNIT_STATS[type] || Unit.UNIT_STATS.civilian;
        const traits = Unit.UNIT_TRAITS[type] || {};
        const key = type.toUpperCase();
        // data/units.json 优先，缺失时用内置表。用 ?? 而非 || —— 0 是合法数值（盾兵攻击力）
        const cfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG.UNITS) || {};
        const pick = (section, fallback) =>
            (cfg[section] && cfg[section][key] !== undefined) ? cfg[section][key] : fallback;

        unit.type = type;
        unit.maxHealth = unit.health = pick('BASE_HEALTH', stats.hp);
        unit.attackPower = unit.formationAttackPower = pick('BASE_ATTACK', stats.atk);
        unit.moveSpeed = pick('MOVE_SPEED', stats.spd);
        unit.attackRange = pick('ATTACK_RANGE', stats.range);

        if (traits.armor) {
            unit.armor = { value: traits.armor[0], durability: traits.armor[1] };
            // 血条下方的护甲耐久条需要知道满耐久；具体兵种可在下面覆盖
            unit.maxArmorDurability = traits.armor[1];
        }
        if (traits.pen) unit.armorPenetration = traits.pen;
        if (traits.fireType) unit.fireType = traits.fireType;
        if (traits.cavalryMode) unit.cavalryMode = traits.cavalryMode;
        if (traits.autoAttack) unit.autoAttack = true;
        if (traits.requiresFormation) unit.requiresFormation = true;
        if (traits.attackMode) unit.attackMode = traits.attackMode;
        for (const prop of ['maxArmor', 'armorDurability', 'maxArmorDurability', 'armorType']) {
            if (traits[prop] !== undefined) unit[prop] = traits[prop];
        }
        if (traits.cooldowns) Object.assign(unit, traits.cooldowns);
        if (traits.multiCell) {
            // 多格单位（床弩/象兵）的占位由各自经理计算，构造时先清空
            unit.direction = 'right';
            unit.crossbowRotation = 0;
            unit.occupiedCells = [];
            unit.ballistaHasMovedThisTurn = false;
            unit.ballistaHasAttackedThisTurn = false;
            unit.ballistaSpacePressedThisTurn = false;
            unit.elephantHasAttackedThisTurn = false;
            unit.elephantHasRangedAttackedThisTurn = false;
        }
        if (traits.statuses && unit.statuses) {
            for (const [name, value] of Object.entries(traits.statuses)) {
                const t = StatusManager.STATUS_TYPES[name];
                if (t) unit.statuses.set(t, { type: t, value });
            }
        }
    }
    
    // 实例方法：设置当前实例的属性（兼容旧用法）
    setTypeProperties() {
        Unit.setUnitProperties(this, this.type);
    }
}
