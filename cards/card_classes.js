// 基础卡牌类
class Card {
    constructor(id, name, type, cost, description) {
        this.id = id;
        this.name = name;
        this.type = type;
        this.cost = cost;
        this.description = description;
    }
    
    // 应用卡牌效果（由子类实现；返回 false 表示未生效，卡牌保留）
    apply(game, cardManager) {
        throw new Error('子类必须实现apply方法');
    }
    
    // 默认无需清理：选目标/取消 UI 统一由 CardManager 管理
    cancel(game, cardManager) {}
    
    // 获取3x3范围内的所有格子
    get3x3Cells(game, centerRow, centerCol) {
        const cells = [];
        for (let r = centerRow - 1; r <= centerRow + 1; r++) {
            for (let c = centerCol - 1; c <= centerCol + 1; c++) {
                if (r >= 0 && r < game.gridSizeY && c >= 0 && c < game.gridSizeX) {
                    cells.push({ row: r, col: c });
                }
            }
        }
        return cells;
    }
}

// 护甲修复卡牌
class BattleArmorCard extends Card {
    constructor() {
        super('battle_armor', '护甲修复', 'map', 2, 
              '为3x3范围内所有单位的护甲增加4点耐久值，若护甲值不满8则+1。轻装单位护甲上限3，中装单位护甲上限6，重装单位护甲上限10，耐久上限12');
    }
    
    getArmorMaxValue(piece) {
        if (piece.type === 'armor_destroyer' || piece.type === 'strongman') {
            return 3;  // 轻装单位：破甲锥手、大力士
        } else if (piece.type === 'sword_warrior' || piece.type === 'spearman') {
            return 6;  // 中装单位：剑兵、矛兵
        } else if (piece.type === 'axe_warrior') {
            return 10; // 重装单位：战斧兵
        }
        return 8; // 民夫默认值
    }
    
    apply(game, cardManager) {
        return true;
    }
    
    
    applyMapClick(game, cardManager, row, col) {
        return this.applyArmorRepair(game, cardManager, row, col);
    }
    
    
    
    applyArmorRepair(game, cardManager, centerRow, centerCol) {
        const currentPlayer = game.playerManager.currentPlayerId;
        let repairedCount = 0;
        
        const soldierTypes = ['sword_warrior', 'axe_warrior', 'spearman'];
        const civilianTypes = ['civilian', 'strong_civilian', 'swift_civilian', 'thrower_civilian'];
        
        const cells = this.get3x3Cells(game, centerRow, centerCol);
        
        for (const cell of cells) {
            const r = cell.row;
            const c = cell.col;
            
            const piece = game.grid[r][c];
            if (piece && piece.player === currentPlayer && !piece.isDead) {
                const hadArmorBefore = piece.armor && piece.armor.durability > 0;
                
                if (!piece.armor) {
                    const initialDurability = (piece.type === 'armor_destroyer' || piece.type === 'strongman') ? 6 : 0;
                    
                    piece.armor = {
                        value: 0,
                        durability: initialDurability,
                        layers: 0
                    };
                }
                
                const armorMax = this.getArmorMaxValue(piece);
                
                if (piece.armor.value < 8) {
                    piece.armor.value = Math.min(piece.armor.value + 1, armorMax);
                }
                
                piece.armor.durability = Math.min(piece.armor.durability + 4, 12);
                
                if (!game.isServerMode) {
                    const piecesLayer = document.getElementById('pieces-layer');
                    const pieceElement = piecesLayer && piecesLayer.querySelector(`[data-row="${r}"][data-col="${c}"]`);
                    if (pieceElement) {
                        if (civilianTypes.includes(piece.type)) {
                            pieceElement.classList.add('armored');
                        } else if (piece.type === 'armor_destroyer' && !hadArmorBefore) {
                            this.addSoldierArmorOverlay(pieceElement, piece.player);
                        }
                        game.updateHealthBar(pieceElement, piece);
                    }
                }
                
                repairedCount++;
            }
        }
        
        if (repairedCount > 0) {
            if (game.updateGameInfo) game.updateGameInfo();
            return true;
        }
        return false;
    }
    
    addSoldierArmorOverlay(pieceElement, player) {
        const baseImage = player === 1 ? 'images/player_1_unit.png' : 'images/player_2_unit.png';
        const armorImage = 'images/armor%20and%20weapon/armor.png';
        const destroyerImage = 'images/armor%20and%20weapon/ArmorDestroyer.png';
        
        pieceElement.style.backgroundImage = `url(${destroyerImage}), url(${armorImage}), url(${baseImage})`;
        pieceElement.style.backgroundSize = 'cover, cover, cover';
        pieceElement.style.backgroundPosition = 'center, center, center';
        pieceElement.style.backgroundRepeat = 'no-repeat, no-repeat, no-repeat';
    }
    
}

// 战地医疗卡牌
class BattleMedicCard extends Card {
    constructor() {
        super('battle_medic', '战地医疗', 'map', 3, 
              '为3x3范围内的所有我方单位生命值+8，若目标为满生命值单位则叠加6点临时生命值（护甲值为单位护甲值的一半）。若包含己方基地则基地生命值+16');
    }
    
    apply(game, cardManager) {
        return true;
    }
    
    applyMapClick(game, cardManager, row, col) {
        const affectedCells = this.get3x3Cells(game, row, col);
        return !!this.applyMedicEffect(game, affectedCells);
    }
    
    
    
    
    applyMedicEffect(game, cells) {
        const currentPlayer = game.playerManager.currentPlayerId;
        let healedUnits = 0;
        let healedBase = false;
        
        cells.forEach(cell => {
            const piece = game.grid[cell.row][cell.col];
            if (piece && piece.player === currentPlayer) {
                const maxHealth = piece.getMaxHealth();
                
                if (piece.health >= maxHealth) {
                    if (!piece.tempHealth) {
                        piece.tempHealth = 0;
                    }
                    piece.tempHealth += 6;
                    
                    const armorValue = piece.armor ? Math.floor(piece.armor.value / 2) : 0;
                    if (!piece.tempHealthArmor) {
                        piece.tempHealthArmor = 0;
                    }
                    piece.tempHealthArmor = Math.max(piece.tempHealthArmor, armorValue);
                } else {
                    piece.health = Math.min(piece.health + 8, maxHealth);
                }
                
                if (!game.isServerMode) {
                    const piecesLayer = document.getElementById('pieces-layer');
                    const pieceElement = piecesLayer && piecesLayer.querySelector(`.piece[data-row="${piece.row}"][data-col="${piece.col}"]`);
                    if (pieceElement && game.healthBarController) {
                        game.healthBarController.updateUnitHealthBar(pieceElement, piece);
                    }
                    this.showHealEffect(cell.row, cell.col);
                }
                healedUnits++;
            } else if (game.isPositionInBase(cell.row, cell.col, currentPlayer)) {
                if (!healedBase) {
                    game.structureManager.healBase(currentPlayer, 16);
                    if (!game.isServerMode) this.showHealEffect(cell.row, cell.col);
                    healedBase = true;
                }
            }
        });
        
        let message = '';
        if (healedUnits > 0 && healedBase) {
            message = `成功治疗了${healedUnits}个单位和基地！`;
        } else if (healedUnits > 0) {
            message = `成功治疗了${healedUnits}个单位！`;
        } else if (healedBase) {
            message = `成功治疗了基地！`;
        } else {
            message = '该区域内没有我方单位或基地！';
        }
        
        if (!game.isServerMode) alert(message);
        
        if (healedUnits > 0 || healedBase) {
            return true;
        } else {
            return false;
        }
    }
    
    showHealEffect(row, col) {
        const piecesLayer = document.getElementById('pieces-layer');
        if (!piecesLayer) return;
        const pieceElement = piecesLayer.querySelector(`[data-row="${row}"][data-col="${col}"]`);
        
        if (pieceElement) {
            const effect = document.createElement('div');
            effect.className = 'heal-effect';
            effect.style.position = 'absolute';
            effect.style.left = '50%';
            effect.style.top = '50%';
            effect.style.transform = 'translate(-50%, -50%)';
            effect.style.width = '40px';
            effect.style.height = '40px';
            effect.style.border = '2px solid #00ff00';
            effect.style.borderRadius = '50%';
            effect.style.animation = 'heal-pulse 0.3s ease-out forwards';
            
            pieceElement.appendChild(effect);
            
            setTimeout(() => {
                effect.remove();
            }, 300);
        }
    }
    

    // 基类 Card.cancel 默认抛错；战地医疗旧实现漏了 cancel，Esc/取消/切回合都会抛异常卡死

}

// 快速行动卡牌
class QuickActionCard extends Card {
    constructor() {
        super('quick_action', '快速行动', 'instant', 0, 
              '将行动点补满，并提高一点每回合获得的行动点');
    }
    
    apply(game, cardManager) {
        const currentPlayerId = game.playerManager.currentPlayerId;
        
        game.playerManager.setActionPoints(currentPlayerId, 16);
        
        if (!game.baseActionPoints) {
            game.baseActionPoints = {
                1: 4,
                2: 4
            };
        }
        
        game.baseActionPoints[currentPlayerId] = Math.min(game.baseActionPoints[currentPlayerId] + 1, 10);
        
        game.updateGameInfo();
        
        if (game.actionManager) {
            game.actionManager.updateRecruitButton();
        }
        
        if (!game.isServerMode) {
            setTimeout(() => {
                alert('快速行动卡牌已使用！行动点已补满到16点，每回合获得的行动点+1');
            }, 100);
        }
        
        return true;
    }
    
}

// 滚动联通卡牌
class RollingConnectionCard extends Card {
    constructor() {
        super('rolling_connection', '滚动联通', 'map', 3,
              '激活滚筒地图：列边界环形连接，单位/攻击/阵型均可跨越左右边界。效果持续整局游戏。');
        // 无目标格：打出即生效（权威端/客户端都按即时卡处理）
        this.needsTarget = false;
    }
    
    apply(game, cardManager) {
        if (!game.scrollingMap) {
            game.scrollingMap = true;
            alert('滚动联通已激活！列边界环形连接 — 移动、攻击、阵型均可跨越左右边界。');
        } else {
            alert('滚动联通已处于激活状态。');
            return false;
        }
        
        game.updateGameInfo();

        // 本地/热座中途开启时创建滚动投影；在线由权威快照统一恢复投影
        try {
            if (!game.isServerMode && !game.isOnlineMode && game.projectionManager) {
                const proj = game.projectionManager.projections;
                if (proj && !proj.has(0)) game.projectionManager.createPrimaryProjection();
                game.projectionManager.updateProjections();
            }
        } catch (_) { /* 表现层失败不影响规则 */ }
        
        return true;
    }
    
    applyMapClick(game, cardManager, row, col) {
        return true;
    }
    
}

// 一鼓作气卡牌
class ChargeForwardCard extends Card {
    constructor() {
        super('charge_forward', '一鼓作气', 'instant', 5, 
              '免除行动点限制，使得所有单位都可以移动');
    }
    
    apply(game, cardManager) {
        game.chargeForwardActive = true;
        
        alert('一鼓作气卡牌已使用！本回合所有我方单位无视行动点限制，可以自由移动！');
        
        game.updateGameInfo();
        
        return true;
    }
    
    // 更新单位显示，显示额外的移动次数
    updatePieceDisplay(pieceElement, piece) {
        // 移除现有的额外移动指示器
        const existingIndicator = pieceElement.querySelector('.extra-moves-indicator');
        if (existingIndicator) {
            existingIndicator.remove();
        }
        
        // 如果有额外移动次数，添加指示器
        if (piece.extraMoves && piece.extraMoves > 0) {
            const indicator = document.createElement('div');
            indicator.className = 'extra-moves-indicator';
            indicator.textContent = `+${piece.extraMoves}`;
            indicator.style.position = 'absolute';
            indicator.style.top = '2px';
            indicator.style.right = '2px';
            indicator.style.backgroundColor = 'rgba(255, 215, 0, 0.8)';
            indicator.style.color = 'black';
            indicator.style.borderRadius = '50%';
            indicator.style.width = '16px';
            indicator.style.height = '16px';
            indicator.style.fontSize = '10px';
            indicator.style.display = 'flex';
            indicator.style.alignItems = 'center';
            indicator.style.justifyContent = 'center';
            indicator.style.fontWeight = 'bold';
            
            pieceElement.appendChild(indicator);
        }
    }
    
}

// 日式道歉卡牌
class JapaneseApologyCard extends Card {
    constructor() {
        super('japanese_apology', '日式道歉', 'map', 8, 
              '选中一个敌方单位，立即击杀该单位，并弹出"红豆泥私密马赛"的弹窗');
    }
    
    apply(game, cardManager) {
        return true;
    }
    
    applyMapClick(game, cardManager, row, col) {
        const piece = game.grid[row][col];
        if (piece && piece.player !== game.playerManager.currentPlayerId) {
            this.applyApologyEffect(game, cardManager, piece);
            return true;
        }
        alert('请选择一个敌方单位！');
        return false;
    }
    
    
    
    applyApologyEffect(game, cardManager, targetPiece) {
        const targetRow = targetPiece.row;
        const targetCol = targetPiece.col;
        
        const currentPlayerId = game.playerManager.currentPlayerId;
        const playerName = `玩家${currentPlayerId}`;
        
        // 走统一死亡管线：清 grid/多格占用、unitRegistry、玩家单位列表、阵型/状态、死亡记录与事件；
        // 旧实现只清 grid + 删一个 DOM，下一次权威快照会按 registry 把目标复活。
        if (typeof game.handleUnitDeath === 'function') {
            game.handleUnitDeath(targetPiece);
        } else {
            game.grid[targetRow][targetCol] = null;
            if (targetPiece) targetPiece.isDead = true;
        }
        
        if (!game.isServerMode) {
            this.showKillEffect(targetRow, targetCol);
            setTimeout(() => {
                alert(`${playerName}：红豆泥私密马赛`);
            }, 300);
        }
        
        if (!game.isServerMode && game.updateGameInfo) game.updateGameInfo();
    }
    
    showKillEffect(row, col) {
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;
        // 与真实 .cell 对齐：track=32px、从 map 原点起
        const cellSize = 32;
        const gap = 0;
        
        const effect = document.createElement('div');
        effect.className = 'kill-effect';
        effect.style.position = 'absolute';
        effect.style.left = `${col * (cellSize + gap)}px`;
        effect.style.top = `${row * (cellSize + gap)}px`;
        effect.style.width = `${cellSize}px`;
        effect.style.height = `${cellSize}px`;
        effect.style.border = '3px solid red';
        effect.style.borderRadius = '50%';
        effect.style.animation = 'kill-pulse 0.5s ease-out forwards';
        effect.style.zIndex = '100';
        
        mapContainer.appendChild(effect);
        
        setTimeout(() => {
            effect.remove();
        }, 500);
    }
    
    
}

class LightPossessionCard extends Card {
    constructor() {
        super('light_possession', '光武附体', 'instant', 12, 
              '在单位最密集的7×7区域随机选取25个格子进行陨石攻击，每个陨石造成16伤害，破甲6。');
        this.isTemporary = false;
    }
    
    setTemporary(isTemp) {
        this.isTemporary = isTemp;
        return this;
    }
    
    apply(game, cardManager) {
        const currentPlayer = game.playerManager.currentPlayerId;
        const enemyPlayer = currentPlayer === 1 ? 2 : 1;

        // 确定性落点：服务端与施放者客户端基于同一局面可算出相同 25 格（用于提前播放动画）
        const plan = this.computeStrikePlan(game, currentPlayer);
        if (!plan || !plan.strikeCells || plan.strikeCells.length === 0) {
            alert('地图上没有任何单位！');
            return false;
        }
        this.executeMeteorStrike(game, plan.strikeCells, currentPlayer, enemyPlayer);
        return true;
    }

    /** 确定性 PRNG：保证服务端结算与施放端本地预测的陨石落点一致 */
    _seedFromState(game, currentPlayer) {
        const parts = [];
        try {
            const round = (game.turnManager && game.turnManager.roundNumber) || game.roundNumber || 1;
            parts.push('r' + round, 'p' + currentPlayer, 'g' + game.gridSizeX + 'x' + game.gridSizeY);
            const units = [];
            for (let r = 0; r < (game.gridSizeY || 0); r++) {
                for (let c = 0; c < (game.gridSizeX || 0); c++) {
                    const p = game.grid && game.grid[r] && game.grid[r][c];
                    if (p && !p.isDead && !p.isStructure) {
                        units.push(p.player + ':' + p.type + ':' + r + ',' + c + ':' + (p.health || 0) + ':' + ((p.armor && p.armor.durability) || 0));
                    }
                }
            }
            units.sort();
            parts.push(units.join('|'));
        } catch (_) { /* 容错：退化为仅按回合/玩家播种 */ }
        const str = parts.join(';');
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }

    _mulberry32(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /** 计算本次「光武附体」的落点计划（不修改任何状态） */
    computeStrikePlan(game, currentPlayer) {
        const enemyPlayer = currentPlayer === 1 ? 2 : 1;
        const bestAreas = this.findBestAreas(game, currentPlayer, enemyPlayer);
        if (!Array.isArray(bestAreas) || bestAreas.length === 0) return null;
        const rnd = this._mulberry32(this._seedFromState(game, currentPlayer));
        const targetArea = bestAreas.length === 1 ? bestAreas[0] : bestAreas[Math.floor(rnd() * bestAreas.length) % bestAreas.length];
        const cells = [...targetArea.allCells];
        for (let i = cells.length - 1; i > 0; i--) {
            const j = Math.floor(rnd() * (i + 1));
            const t = cells[i]; cells[i] = cells[j]; cells[j] = t;
        }
        return { targetArea, strikeCells: cells.slice(0, Math.min(25, cells.length)).map(c => ({ row: c.row, col: c.col })) };
    }

    findBestAreas(game, currentPlayer, enemyPlayer) {
        const areas = [];
        
        for (let startRow = 0; startRow <= game.gridSizeY - 7; startRow++) {
            for (let startCol = 0; startCol <= game.gridSizeX - 7; startCol++) {
                const areaInfo = this.analyzeArea(game, startRow, startCol, currentPlayer, enemyPlayer);
                if (areaInfo.totalUnits > 0) {
                    areas.push(areaInfo);
                }
            }
        }
        
        if (areas.length === 0) return [];
        
        const maxUnits = Math.max(...areas.map(a => a.totalUnits));
        const maxUnitAreas = areas.filter(a => a.totalUnits === maxUnits);
        
        if (maxUnitAreas.length === 1) {
            return maxUnitAreas;
        }
        
        const maxEnemyUnits = Math.max(...maxUnitAreas.map(a => a.enemyUnits));
        const maxEnemyAreas = maxUnitAreas.filter(a => a.enemyUnits === maxEnemyUnits);
        
        return maxEnemyAreas;
    }

    analyzeArea(game, startRow, startCol, currentPlayer, enemyPlayer) {
        let totalUnits = 0;
        let enemyUnits = 0;
        let friendlyUnits = 0;
        const allCells = [];
        const affectedBases = [];
        const affectedTrainingCamps = [];

        const aliveUnits = (game.aliveUnits instanceof Set) ? game.aliveUnits : null;
        
        for (let r = startRow; r < startRow + 7; r++) {
            for (let c = startCol; c < startCol + 7; c++) {
                allCells.push({ row: r, col: c });
                
                const piece = game.grid[r]?.[c];
                if (piece && !piece.isDead && (!aliveUnits || aliveUnits.has(piece))) {
                    totalUnits++;
                    if (piece.player === enemyPlayer) {
                        enemyUnits++;
                    } else {
                        friendlyUnits++;
                    }
                }
                
                const base1 = game.structureManager?.isPositionInBase(r, c, 1);
                if (base1) {
                    if (!affectedBases.find(b => b.player === 1)) {
                        affectedBases.push({ player: 1, base: base1 });
                    }
                }
                
                const base2 = game.structureManager?.isPositionInBase(r, c, 2);
                if (base2) {
                    if (!affectedBases.find(b => b.player === 2)) {
                        affectedBases.push({ player: 2, base: base2 });
                    }
                }
                
                const trainingCamp = game.structureManager?.isPositionInTrainingCamp(r, c);
                if (trainingCamp) {
                    if (!affectedTrainingCamps.find(t => t.id === trainingCamp.id)) {
                        affectedTrainingCamps.push(trainingCamp);
                    }
                }
            }
        }
        
        return {
            startRow,
            startCol,
            totalUnits,
            enemyUnits,
            friendlyUnits,
            allCells,
            affectedBases,
            affectedTrainingCamps
        };
    }
    
    executeMeteorStrike(game, strikeCells, currentPlayer, enemyPlayer) {
        // 兼容旧调用：第二参传 area 对象时按旧逻辑随机取 25 格（仅用于兜底）
        if (strikeCells && !Array.isArray(strikeCells) && Array.isArray(strikeCells.allCells)) {
            strikeCells = this.pickRandomCells(strikeCells.allCells, 25);
        }
        strikeCells = Array.isArray(strikeCells) ? strikeCells : [];
        
        const aliveUnits = (game.aliveUnits instanceof Set) ? game.aliveUnits : null;
        const damagedUnits = new Set();
        
        const applyStrikeDamage = () => {
            for (const cell of strikeCells) {
                const piece = game.grid[cell.row]?.[cell.col];
                if (piece && !piece.isDead && (!aliveUnits || aliveUnits.has(piece)) && piece.health !== undefined) {
                    if (damagedUnits.has(piece)) {
                        continue;
                    }
                    damagedUnits.add(piece);

                    let damage = 16;
                    let armorPiercing = 6;
                    
                    if (piece.armor && piece.armor.durability > 0) {
                        const effectiveArmor = Math.min(piece.armor.value, armorPiercing);
                        const armorAbsorbed = Math.min(piece.armor.durability, effectiveArmor);
                        piece.armor.durability -= armorAbsorbed;
                        damage -= armorAbsorbed;
                    }
                    
                    piece.health -= damage;
                    if (damage > 0) game.turnManager?.markDamage?.(piece);
                    
                    if (piece.health <= 0) {
                        game.checkAndHandleDeath(cell.row, cell.col);
                        eventBus.emit('piece:death', {
                            piece,
                            row: cell.row,
                            col: cell.col,
                            player: piece.player,
                            type: piece.type
                        });
                    } else if (!game.isServerMode) {
                        const piecesLayer = document.getElementById('pieces-layer');
                        const pieceElement = piecesLayer && piecesLayer.querySelector(`[data-row="${cell.row}"][data-col="${cell.col}"]`);
                        if (pieceElement) game.updateHealthBar(pieceElement, piece);
                    }
                }
                
                if (Math.random() < 0.08) {
                    const base1 = game.structureManager?.isPositionInBase(cell.row, cell.col, 1);
                    if (base1 && 1 !== currentPlayer) {
                        game.structureManager.damageBase(1, 16);
                    }
                    const base2 = game.structureManager?.isPositionInBase(cell.row, cell.col, 2);
                    if (base2 && 2 !== currentPlayer) {
                        game.structureManager.damageBase(2, 16);
                    }
                }
                
                const trainingCamp = game.structureManager?.isPositionInTrainingCamp(cell.row, cell.col);
                if (trainingCamp && trainingCamp.player !== currentPlayer) {
                    game.structureManager.damageTrainingCamp(trainingCamp.id, 16);
                }
            }
            
            game.updateGameInfo();
            game.checkGameEnd();
        };
        // 服务端权威：必须同步落定（快照/校验依赖最终状态）；同时把实际落点广播给客户端播放陨石动画。
        if (game.isServerMode) {
            applyStrikeDamage();
            try {
                if (game.onlineSync && typeof game.onlineSync.broadcast === 'function') {
                    for (const cell of strikeCells) {
                        game.onlineSync.broadcast('card_fx', {
                            kind: 'light_possession', cardId: 'light_possession', player: currentPlayer,
                            row: cell.row, col: cell.col, duration: 850
                        });
                    }
                }
            } catch (_) { /* 表现层广播失败不影响规则 */ }
            return;
        }
        // 在线权威客户端不自行结算伤害（服务端权威快照会带回最终血量/死亡）；动画由 CardManager 播放并延迟应用快照。
        if (game.isOnlineMode && game.authorityMode) return;
        // 本地/热座/非权威在线：先播动画，800ms 后再结算伤害
        this.showMeteorEffect(game, strikeCells);
        setTimeout(applyStrikeDamage, 800);
    }
    
    pickRandomCells(cells, count) {
        const shuffled = [...cells];
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        return shuffled.slice(0, Math.min(count, shuffled.length));
    }
    
    showMeteorEffect(game, strikeCells) {
        if (typeof document === 'undefined' || !document.getElementById) return;
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;
        try { if (typeof wpAudioCue === 'function') setTimeout(() => { try { wpAudioCue('meteor_impact'); } catch (_) {} }, 300); } catch (_) {}
        // 滚动联通：落点用地图世界坐标，需平移到当前视口可见的投影副本
        let copyOffsetX = 0;
        try {
            if (game.scrollingMap && game.projectionManager && game.projectionManager.projections) {
                const cont = document.querySelector('.game-container');
                const cr = cont ? cont.getBoundingClientRect() : null;
                for (const [idx, p] of game.projectionManager.projections) {
                    const r = p && p.root ? p.root.getBoundingClientRect() : null;
                    if (r && cr && r.right > cr.left && r.left < cr.right) { copyOffsetX = Number(idx) * game.projectionManager.gridW; break; }
                }
            }
        } catch (_) { /* ignore */ }
        // 与真实 .cell 对齐：track=32px、从 map 原点起（流星 2×2 覆盖 64×64）
        const cellSize = 32;
        const gap = 0;
        
        const meteors = [];
        
        for (let i = 0; i < strikeCells.length; i++) {
            const cell = strikeCells[i];
            const meteor = document.createElement('div');
            meteor.className = 'meteor-effect';
            
            const startOffsetX = 200 + Math.random() * 150;
            const startOffsetY = -200 - Math.random() * 150;
            
            meteor.style.position = 'absolute';
            meteor.style.left = `${(cell.col * (cellSize + gap) + startOffsetX + copyOffsetX)}px`;
            meteor.style.top = `${(cell.row * (cellSize + gap) + startOffsetY)}px`;
            meteor.style.width = `${cellSize * 2}px`;
            meteor.style.height = `${cellSize * 2}px`;
            meteor.style.backgroundImage = 'url("images/aerolite.png")';
            meteor.style.backgroundSize = 'contain';
            meteor.style.backgroundPosition = 'center';
            meteor.style.backgroundRepeat = 'no-repeat';
            meteor.style.zIndex = '1000';
            meteor.style.pointerEvents = 'none';
            meteor.style.opacity = '0';
            
            mapContainer.appendChild(meteor);
            meteors.push(meteor);
            
            const delay = i * 20 + Math.random() * 30;
            setTimeout(() => {
                meteor.style.transition = 'opacity 0.1s ease-in, left 0.3s ease-in, top 0.3s ease-in';
                meteor.style.opacity = '1';
                meteor.style.left = `${(cell.col * (cellSize + gap) + copyOffsetX)}px`;
                meteor.style.top = `${(cell.row * (cellSize + gap))}px`;
                
                setTimeout(() => {
                    this.shakeWindow();
                    
                    meteor.style.transition = 'opacity 0.1s ease-out';
                    meteor.style.opacity = '0';
                    
                    setTimeout(() => {
                        meteor.remove();
                    }, 100);
                }, 300);
            }, delay);
        }
        
        setTimeout(() => {
            meteors.forEach(m => {
                if (m.parentNode) {
                    m.remove();
                }
            });
        }, 2000);
    }
    
    shakeWindow() {
        const gameArea = document.getElementById('game-area');
        if (!gameArea) return;
        
        gameArea.style.transition = 'transform 0.05s ease-in-out';
        gameArea.style.transform = 'translate(5px, 5px)';
        
        setTimeout(() => {
            gameArea.style.transform = 'translate(-5px, -5px)';
        }, 50);
        
        setTimeout(() => {
            gameArea.style.transform = 'translate(5px, -5px)';
        }, 100);
        
        setTimeout(() => {
            gameArea.style.transform = 'translate(-5px, 5px)';
        }, 150);
        
        setTimeout(() => {
            gameArea.style.transform = 'translate(0, 0)';
        }, 200);
    }
    
}

// 纵观全局卡牌
class GlobalViewCard extends Card {
    constructor() {
        super('global_view', '纵观全局', 'instant', 4, 
              '在本回合内移除所有的战争迷雾，仅限当前玩家的操作阶段');
        this.isTemporary = false;
    }
    
    apply(game, cardManager) {
        if (!game.fogOfWarManager) {
            return false;
        }
        
        const currentPlayer = game.playerManager.currentPlayerId;
        // 权威模式：不能全局 disableFog（会让对手也全亮且污染过滤），
        // 改为登记“该玩家本回合全图可见”，由 snapshotFor(pid) 按玩家给全亮迷雾。
        if (game.isServerMode || (game.isOnlineMode && game.authorityMode)) {
            if (!(game.globalViewPlayers instanceof Set)) game.globalViewPlayers = new Set();
            game.globalViewPlayers.add(currentPlayer);
            game.updateGameInfo();
            return true;
        }
        
        game.fogOfWarManager.disableFog();
        
        game.displayManager.showMessage('战争迷雾已移除！本回合内可见全图');
        
        const turnEndHandler = (data) => {
            if (data.player === currentPlayer) {
                game.fogOfWarManager.enableFog();
                game.fogOfWarManager.updateFog();
                eventBus.off('turn:end', turnEndHandler);
            }
        };
        
        eventBus.on('turn:end', turnEndHandler);
        
        return true;
    }
    
}

// 长夜难明卡牌
class EternalNightCard extends Card {
    constructor() {
        super('eternal_night', '永夜诅咒', 'instant', 5, 
              '使当日所有白天变成黑夜，持续到本日结束');
        this.isTemporary = false;
    }
    
    apply(game, cardManager) {
        if (!game.turnManager) {
            return false;
        }
        
        const currentCycleStart = Math.floor((game.turnManager.roundNumber - 1) / 24) * 24 + 1;
        const currentCycleEnd = currentCycleStart + 23;
        
        game.turnManager.forcedNightUntilRound = currentCycleEnd;
        game.turnManager.forcedDayUntilRound = null;
        game.turnManager.isDaytime = false;
        
        if (game.fogOfWarManager) {
            game.fogOfWarManager.updateFog();
        }
        
        game.displayManager.showMessage('永夜降临！第' + currentCycleStart + '-' + currentCycleEnd + '回合全部为黑夜');
        
        return true;
    }
    
}

// 阳光普照卡牌
class SunshineCard extends Card {
    constructor() {
        super('sunshine', '阳光普照', 'instant', 5, 
              '使当日所有黑夜变成白天，持续到本日结束');
        this.isTemporary = false;
    }
    
    apply(game, cardManager) {
        if (!game.turnManager) {
            return false;
        }
        
        const currentCycleStart = Math.floor((game.turnManager.roundNumber - 1) / 24) * 24 + 1;
        const currentCycleEnd = currentCycleStart + 23;
        
        game.turnManager.forcedDayUntilRound = currentCycleEnd;
        game.turnManager.forcedNightUntilRound = null;
        game.turnManager.isDaytime = true;
        
        if (game.fogOfWarManager) {
            game.fogOfWarManager.updateFog();
        }
        
        game.displayManager.showMessage('阳光普照！第' + currentCycleStart + '-' + currentCycleEnd + '回合全部为白天');
        
        return true;
    }
    
}


// 破甲兵锋卡牌
class ArmorPiercingEdgeCard extends Card {
    constructor() {
        super('armor_piercing_edge', '破甲兵锋', 'map', 5, 
              '让3x3范围内敌方单位的护甲耐久-9');
    }
    
    apply(game, cardManager) {
        return true;
    }
    
    
    applyMapClick(game, cardManager, row, col) {
        return this.applyArmorPiercing(game, cardManager, row, col);
    }
    
    
    
    applyArmorPiercing(game, cardManager, centerRow, centerCol) {
        const currentPlayer = game.playerManager.currentPlayerId;
        const enemyPlayer = currentPlayer === 1 ? 2 : 1;
        
        let affectedCount = 0;
        
        const cells = this.get3x3Cells(game, centerRow, centerCol);
        
        for (const cell of cells) {
            const piece = game.grid[cell.row][cell.col];
            if (piece && piece.player === enemyPlayer && piece.armor) {
                piece.armor.durability = Math.max(0, piece.armor.durability - 9);
                if (piece.armor.durability === 0) {
                    piece.armor.value = 0;
                }
                affectedCount++;
            }
        }
        
        game.updateGameInfo();
        game.displayManager.showMessage(`破甲兵锋！${affectedCount}个敌方单位护甲耐久-9`);
        
        if (affectedCount === 0) {
            return false;
        }
        return true;
    }
    
    
}

// 扎小人卡牌
class VoodooDollCard extends Card {
    constructor() {
        super('voodoo_doll', '扎小人', 'map', 6, 
              '对3x3范围内的单位施加诅咒2，诅咒是一种过渡状态，如果没有被抵消，则会随机变为某种负面状态，点数不变');
    }
    
    apply(game, cardManager) {
        return true;
    }
    
    
    applyMapClick(game, cardManager, row, col) {
        return this.applyVoodooDoll(game, cardManager, row, col);
    }
    
    
    
    applyVoodooDoll(game, cardManager, centerRow, centerCol) {
        let affectedCount = 0;
        
        const cells = this.get3x3Cells(game, centerRow, centerCol);
        
        for (const cell of cells) {
            const piece = game.grid[cell.row][cell.col];
            if (piece) {
                game.statusManager.addStatus(piece, StatusManager.STATUS_TYPES.CURSE, 2);
                affectedCount++;
            }
        }
        
        game.updateGameInfo();
        game.displayManager.showMessage(`扎小人！${affectedCount}个单位被施加诅咒2`);
        
        if (affectedCount === 0) {
            return false;
        }
        return true;
    }
    
    
}

// 火攻卡牌
class FireAttackCard extends Card {
    constructor() {
        super('fire_attack', '火攻', 'map', 6, 
              '使3x3范围内的我方远程单位升级为火焰远程单位，被这些单位攻击到的单位会获得灼烧3');
    }
    
    apply(game, cardManager) {
        return true;
    }
    
    
    applyMapClick(game, cardManager, row, col) {
        return this.applyFireAttack(game, cardManager, row, col);
    }
    
    
    
    applyFireAttack(game, cardManager, centerRow, centerCol) {
        const currentPlayer = game.playerManager.currentPlayerId;
        const remoteUnitTypes = ['cavalry', 'mage', 'archer', 'crossbowman', 'thrower_civilian'];
        
        let upgradedCount = 0;
        const upgradedUnits = [];
        
        const cells = this.get3x3Cells(game, centerRow, centerCol);
        
        for (const cell of cells) {
            const piece = game.grid[cell.row][cell.col];
            if (piece && piece.player === currentPlayer && remoteUnitTypes.includes(piece.type)) {
                if (!game.statusManager.hasStatus(piece, StatusManager.STATUS_TYPES.FIRE_ATTACK)) {
                    game.statusManager.addStatus(piece, StatusManager.STATUS_TYPES.FIRE_ATTACK, 3);
                    upgradedUnits.push(piece);
                    upgradedCount++;
                }
            }
        }
        if (upgradedCount === 0) {
            game.displayManager.showMessage('火攻！范围内没有可升级的远程单位');
            return false;
        }
        
        if (!game.isServerMode && upgradedUnits.length > 0 && game.updateUnitInfo) {
            game.updateUnitInfo(upgradedUnits[0]);
        }
        
        game.updateGameInfo();
        game.displayManager.showMessage(`火攻！${upgradedCount}个远程单位升级为火焰单位`);
        
        return true;
    }
    
}

// 超凡觉醒卡牌
class TranscendentAwakeningCard extends Card {
    constructor() {
        super('transcendent_awakening', '超凡觉醒', 'unit', 0,
              '消耗42金币，点击一个我方骑士学徒，将其转化为魔法师');
    }
    
    apply(game, cardManager, piece) {
        if (!piece || piece.type !== 'knight_apprentice') {
            alert('请选择一个骑士学徒！');
            return false;
        }
        
        if (piece.player !== game.playerManager.currentPlayerId) {
            alert('只能选择我方单位！');
            return false;
        }
        
        if (!game.playerManager.consumeGold(piece.player, 42)) {
            alert('金币不足！需要42金币。');
            return false;
        }
        
        const oldRow = piece.row;
        const oldCol = piece.col;
        
        piece.type = 'mage';
        Unit.setUnitProperties(piece, 'mage');
        
        if (!game.isServerMode) {
            const piecesLayer = document.getElementById('pieces-layer');
            const pieceElement = piecesLayer && piecesLayer.querySelector(`[data-row="${oldRow}"][data-col="${oldCol}"]`);
            if (pieceElement) {
                pieceElement.className = `piece mage player${piece.player}`;
                pieceElement.style.backgroundImage = `url('images/armor and weapon/managers/mage_p${piece.player}.png')`;
                pieceElement.style.backgroundSize = 'cover';
                pieceElement.style.backgroundPosition = 'center';
                if (game.displayManager && typeof game.displayManager.updatePieceDisplay === 'function') {
                    game.displayManager.updatePieceDisplay(pieceElement, piece);
                } else if (game.unitRenderer && typeof game.unitRenderer.render === 'function') {
                    game.unitRenderer.render(pieceElement, piece);
                }
            }
        }
        
        game.formationManager.clearFormationStatus();
        game.formationManager.checkWedgeFormations(game.playerManager.currentPlayerId);
        
        game.updateGameInfo();
        
        if (!game.isServerMode) alert('骑士学徒已觉醒为魔法师！消耗42金币。');
        
        return true;
    }
    
}

// 导出卡牌类
window.Card = Card;
window.BattleArmorCard = BattleArmorCard;
window.BattleMedicCard = BattleMedicCard;
window.QuickActionCard = QuickActionCard;
window.RollingConnectionCard = RollingConnectionCard;
window.ChargeForwardCard = ChargeForwardCard;
window.JapaneseApologyCard = JapaneseApologyCard;
window.LightPossessionCard = LightPossessionCard;
window.GlobalViewCard = GlobalViewCard;
window.EternalNightCard = EternalNightCard;
window.SunshineCard = SunshineCard;
window.ArmorPiercingEdgeCard = ArmorPiercingEdgeCard;
window.VoodooDollCard = VoodooDollCard;
window.FireAttackCard = FireAttackCard;
window.TranscendentAwakeningCard = TranscendentAwakeningCard;

// ═══════════════════════ v3.1 M4–M6 新卡（持久效果统一由 PersistentEffectManager 记录） ═══════════════════════
class DayNightReversalCard extends Card { constructor(){ super('day_night_reversal','日月倒悬','instant',4,'将今天剩余白天/黑夜对调（永夜/阳光强制优先）'); } apply(game){ const m=game.persistentEffectManager; if(!m||!game.turnManager)return false; m.applyDayNightReversal(); game.turnManager.updateDayNightCycle(); if(game.fogOfWarManager)game.fogOfWarManager.updateFog(); if(game.displayManager)game.displayManager.showMessage('日月倒悬：本日剩余昼夜对调'); return true; } }
class ReinforcementsCard extends Card { constructor(){ super('reinforcements','整军待援','instant',8,'双方各+150金币；3大轮内双方可在己方军旗3格内正常价买兵'); } apply(game){ const m=game.persistentEffectManager; if(!m)return false; m.applyReinforcements(3); try{if(game.buildingManager&&game.buildingManager.generateDeploymentPanel)game.buildingManager.generateDeploymentPanel();}catch(_){} if(game.updateGameInfo)game.updateGameInfo(); if(game.displayManager)game.displayManager.showMessage('整军待援：双方+150金币，军旗3格内可补兵'); return true; } }
class PrayForRainCard extends Card { constructor(){ super('pray_for_rain','求雨','instant',4,'雨天3大轮：所有单位视野-1、移动速度-1（至少1）'); } apply(game){ const m=game.persistentEffectManager; if(!m)return false; m.applyRain(3); if(game.fogOfWarManager)game.fogOfWarManager.updateFog(); if(game.updateGameInfo)game.updateGameInfo(); if(game.displayManager)game.displayManager.showMessage('求雨：雨天降临3大轮'); return true; } }
class ScorchingSunCard extends Card { constructor(){ super('scorching_sun','烈日高悬','instant',3,'3大轮所有单位视野+1；重甲（>3）有效护甲降至3，轻甲不受影响'); } apply(game){ const m=game.persistentEffectManager; if(!m)return false; m.applyScorchingSun(3); if(game.fogOfWarManager)game.fogOfWarManager.updateFog(); if(game.updateGameInfo)game.updateGameInfo(); if(game.displayManager)game.displayManager.showMessage('烈日高悬：全局视野+1，重甲受抑'); return true; } }
class WarSpoilsCard extends Card { constructor(){ super('war_spoils','以战养战','instant',8,'3大轮内任何单位死亡且3格内有己方存活单位：获得其基础价一半金币（向下取整）'); } apply(game,cardManager){ const m=game.persistentEffectManager; if(!m)return false; const cp=game.playerManager.currentPlayerId; m.applyWarSpoils(cp,3); if(game.displayManager)game.displayManager.showMessage('以战养战：玩家'+cp+' 3大轮内收割战场'); return true; } }
class StrongWindCard extends Card {
  constructor(){ super('strong_wind','烈风','map',4,'8向烈风3大轮；点击己方军旗/大营指向方向施放。回合末吹动已动单位、箭矢落点随风偏移'); }
  apply(game,cardManager,direction){ const m=game.persistentEffectManager; if(!m)return false; const dir=m.normalizeDirection(direction||'right'); if(!dir)return false; m.applyWind(dir,3); if(game.displayManager)game.displayManager.showMessage('烈风起：'+dir+' · 持续3大轮'); return true; }
  applyMapClick(game,cardManager,row,col){ const cp=game.playerManager.currentPlayerId; let ref=null; try{const fm=game.fortificationManager; ref=fm&&fm.getBanner(cp); if(!ref){const base=game.structureManager&&game.structureManager.getBase(cp); if(base)ref={row:base.centerRow!=null?base.centerRow:base.row,col:base.centerCol!=null?base.centerCol:base.col};}}catch(_){} if(!ref)ref={row:Math.floor(game.gridSizeY/2),col:Math.floor(game.gridSizeX/2)}; const m=game.persistentEffectManager; if(!m)return false; const dir=m.directionFromVector(Math.sign(Number(row)-Number(ref.row)),Math.sign(Number(col)-Number(ref.col))); return this.apply(game,cardManager,dir||'right'); }
}
class DuelOfGeneralsCard extends Card {
  constructor(){ super('duel_of_generals','斗将','map',4,'双方最高价值非床弩单位绑定；仅彼此可造成/承受伤害，5大轮未决传至中线两侧'); }
  static choosePair(game){
    const pidNow=game.playerManager.currentPlayerId; const sides={1:[],2:[]}; const units=game.unitRegistry&&game.unitRegistry.getAll?game.unitRegistry.getAll():(game.pieces||[]);
    for(const u of units){ if(!u||u.isDead||u.isStructure||u.type==='ballista'||!u.player)continue; if(!sides[u.player])continue; const price=(typeof UNIT_DATA!=='undefined'&&UNIT_DATA[u.type]?Number(UNIT_DATA[u.type].basePrice)||0:0); sides[u.player].push({unit:u,value:price,tie:(Number(u.health)||0)+(u.armor?Number(u.armor.durability)||0:0)}); }
    for(const p of [1,2]){ if(!sides[p].length)return null; const maxV=Math.max(...sides[p].map(x=>x.value)); sides[p]=sides[p].filter(x=>x.value===maxV); const maxT=Math.max(...sides[p].map(x=>x.tie)); sides[p]=sides[p].filter(x=>x.tie===maxT); }
    let best=null; for(const a of sides[1])for(const b of sides[2]){ const dist=Math.max(Math.abs(a.unit.row-b.unit.row),Math.abs(a.unit.col-b.unit.col)); if(!best||dist<best.dist)best={a,b,dist}; } return best?[best.a.unit.id,best.b.unit.id]:null;
  }
  apply(game,cardManager,pairIds){ const m=game.persistentEffectManager; if(!m)return false; if(m.isDuelActive())return false; const pair=Array.isArray(pairIds)?pairIds:DuelOfGeneralsCard.choosePair(game); if(!pair)return false; const ok=m.startDuel(pair,game.turnManager.roundNumber); if(ok&&game.displayManager)game.displayManager.showMessage('斗将始：胜者生还，五轮未决移师中线'); return ok; }
  applyMapClick(game,cardManager,row,col){ return this.apply(game,cardManager); }
}

// ═══════════════════════ v3.2 占星术（新锦囊）═══════════════════════
class AstrologyCard extends Card { constructor(){ super('astrology','占星术','instant',4,'消耗4行动点，立即开启一次公共事件并让双方竞付；已有未决事件时不能施放'); } apply(game,cardManager){ const m=game&&game.publicEventManager; if(!m||!m.isV32()||m.state.pending)return false; const ok=m.startEvent({source:'astrology',cardId:null,round:game.turnManager&&game.turnManager.roundNumber}); if(ok&&game.displayManager)game.displayManager.showMessage('占星术：星图翻开新的公共事件，双方决定是否支付'); return ok; } }
