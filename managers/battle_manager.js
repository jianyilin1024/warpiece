/**
 * BattleManager - 战斗管理器
 * 负责处理战斗相关的逻辑，包括伤害计算、护甲处理、单位死亡等
 */
class BattleManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
    }

    _getPieceElement(piece) {
        const layer = domCache.get('pieces-layer');
        if (!layer) return null;
        let el = layer.querySelector(`[data-piece-id="${piece.id}"]`);
        if (!el) el = layer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        return el;
    }
    
    /**
     * 更新床弩血条显示
     * @param {HTMLElement} pieceElement - 单位DOM元素
     * @param {Object} piece - 床弩对象
     */
    updateBallistaHealthBar(pieceElement, piece) {
        // 统一走 HealthBarController：床弩的 base-health-bar + 下方护甲耐久条一起更新
        if (this.game.healthBarController && typeof this.game.healthBarController.updateUnitHealthBar === 'function') {
            this.game.healthBarController.updateUnitHealthBar(pieceElement, piece);
            return;
        }
        const healthBar = pieceElement.querySelector('.base-health-bar .health-bar-fill');
        if (!healthBar) return;
        
        const maxHealth = piece.getMaxHealth ? piece.getMaxHealth() : 20;
        const healthPercent = (piece.health / maxHealth) * 100;
        
        healthBar.style.width = `${Math.max(0, healthPercent)}%`;
        
        if (piece.health > maxHealth / 2) {
            healthBar.style.backgroundColor = '#4ade80';
        } else if (piece.health > maxHealth / 4) {
            healthBar.style.backgroundColor = '#fbbf24';
        } else {
            healthBar.style.backgroundColor = '#ef4444';
        }
    }
    
    updateElephantWarriorHealthBar(pieceElement, piece) {
        if (this.game.healthBarController && typeof this.game.healthBarController.updateUnitHealthBar === 'function') {
            this.game.healthBarController.updateUnitHealthBar(pieceElement, piece);
            return;
        }
        const healthBarFill = pieceElement.querySelector('.health-bar .health-bar-fill');
        if (!healthBarFill) return;
        
        const maxHealth = piece.getMaxHealth ? piece.getMaxHealth() : 32;
        const healthPercent = (piece.health / maxHealth) * 100;
        
        healthBarFill.style.width = `${Math.max(0, healthPercent)}%`;
        
        if (piece.health > maxHealth / 2) {
            healthBarFill.style.backgroundColor = '#4ade80';
        } else if (piece.health > maxHealth / 4) {
            healthBarFill.style.backgroundColor = '#fbbf24';
        } else {
            healthBarFill.style.backgroundColor = '#ef4444';
        }
    }
    
    /**
     * 处理单位死亡
     * 标记单位为死亡状态，清除网格，播放死亡动画
     * @param {Object} piece - 死亡的单位对象
     */
    handleUnitDeath(piece) {
        this.game.handleUnitDeath(piece);
    }
    
    animatePieceRemoval(row, col, pieceId = null) {
        const piecesLayer = domCache.get('pieces-layer');
        if (!piecesLayer) return;
        let pieceElement;
        
        if (pieceId) {
            try { pieceElement = piecesLayer.querySelector(`[data-piece-id="${pieceId}"]`); } catch (e) {}
        }
        if (!pieceElement) {
            try { pieceElement = piecesLayer.querySelector(`[data-row="${row}"][data-col="${col}"]`); } catch (e) {}
        }
        if (!pieceElement) return;
        
        const healthBarFill = pieceElement.querySelector('.health-bar-fill');
        const tempHealthBarFill = pieceElement.querySelector('.temp-health-bar-fill');
        if (healthBarFill) {
            healthBarFill.style.width = '0%';
            healthBarFill.style.backgroundColor = '#ef4444';
        }
        if (tempHealthBarFill) {
            tempHealthBarFill.style.width = '0%';
        }
        
        // 立即删除 DOM，跳过动画（避免幽灵残留）
        if (pieceElement.parentNode) {
            pieceElement.parentNode.removeChild(pieceElement);
        }
    }
    
    /**
     * 对单位造成伤害 —— 委托给 AttackManager 的唯一伤害管线
     * （历史遗留：本文件原有一份独立实现，临时生命/护甲结算顺序与 attack_manager 相反，
     *  导致同一发攻击走不同入口结果不同；现在只保留一套。）
     * @returns {number} 实际造成的伤害
     */
    applyDamageToPiece(piece, damage, attackingPlayer = null, attacker = null, isRangedAttack = false, skipArmor = false, skipArmorPenetration = false, extraArmorPenetration = 0) {
        if (!piece || damage <= 0) return 0;

        const attackManager = this.game.attackManager;
        if (!attackManager || typeof attackManager._applyDamageToPiece !== 'function') {
            // 极端兜底（管理器未初始化）：直接扣血
            piece.health -= damage;
            if (damage > 0) this.game.turnManager?.markDamage?.(piece, attacker);
            return damage;
        }

        const attacking = attacker || { player: attackingPlayer, type: 'unknown' };
        const result = attackManager._applyDamageToPiece(piece, damage, attacking, {
            isRangedAttack,
            skipArmor,
            skipArmorPenetration,
            armorPenetration: extraArmorPenetration,
            // 状态门控由调用方（UnitManager.applyDamage / executeAttack）负责，避免重复消费
            skipStatusCheck: true
        });
        return result.actualDamage || 0;
    }
    
    /**
     * 检查盾牌保护
     * 检查目标单位是否在盾兵的保护范围内
     * @param {Object} targetPiece - 目标单位
     * @param {Object} attacker - 攻击者
     * @returns {Object|null} 提供保护的盾兵对象，或null
     */
    checkShieldProtection(targetPiece, attacker) {
        if (!targetPiece || !attacker) return null;
        return this.checkShieldProtectionAtPosition(targetPiece.row, targetPiece.col, attacker);
    }
    
    checkShieldProtectionAtPosition(row, col, attacker) {
        if (!this.game.shieldBearerManager || typeof this.game.shieldBearerManager.getProtectionRange !== 'function') {
            return null;
        }
        // 没有可判定的攻击者位置时无法判断攻击来向，不能凭空把格子算成受保护
        if (!attacker || typeof attacker.row !== 'number' || typeof attacker.col !== 'number') {
            return null;
        }
        
        const aliveUnits = this.game.unitRegistry ? this.game.unitRegistry.getAll() : (this.game.aliveUnits || this.game.pieces);
        
        for (const piece of aliveUnits) {
            // 死亡/0 血单位（在线事件延迟、回滚残留、旧存档）绝不能再提供盾牌保护
            if (!piece || piece.isDead || piece.isStructure) continue;
            if (piece.health !== undefined && piece.health <= 0) continue;
            if (piece.type === 'shield_bearer' && piece.shieldMode === 'erected' && piece.shield) {
                const shieldHealth = piece.shield.health !== undefined ? piece.shield.health : piece.shield;
                // 非有限值（旧版 NaN 存档/事件）不能当作有效盾体：盾已不可信，按无盾处理
                if (!Number.isFinite(Number(shieldHealth)) || Number(shieldHealth) <= 0) continue;
                
                const protectionRange = this.game.shieldBearerManager.getProtectionRange(piece);
                const isProtected = protectionRange.some(pos => pos.row === row && pos.col === col);
                
                if (isProtected) {
                    const attackDirection = this.game.shieldBearerManager.getAttackDirection(attacker, { row, col });
                    
                    const blockedAttackDirections = {
                        'up': ['down', 'down-left', 'down-right', 'left', 'right'],
                        'down': ['up', 'up-left', 'up-right', 'left', 'right'],
                        'left': ['right', 'up-right', 'down-right', 'up', 'down'],
                        'right': ['left', 'up-left', 'down-left', 'up', 'down']
                    };
                    
                    const shouldBlock = blockedAttackDirections[piece.direction] && blockedAttackDirections[piece.direction].includes(attackDirection);
                    
                    if (shouldBlock) {
                        return piece;
                    }
                }
            }
        }
        
        return null;
    }

    /**
     * 斧兵破盾加成：兼容 data_loader 覆盖后的 GAME_CONFIG.BATTLE（{shieldDamage}）与
     * manager_config 兜底键（{SHIELD_DAMAGE}）；两者都缺失时回落 4，绝不返回 undefined
     * （否则 `damage + undefined = NaN` 会把盾的生命值写成 NaN）。
     */
    getShieldDamageBonus() {
        try {
            const cfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.BATTLE) || {};
            const candidates = [cfg.SHIELD_DAMAGE, cfg.shieldDamage, cfg.axeExtraDamage];
            for (const v of candidates) {
                const n = Number(v);
                if (Number.isFinite(n)) return n;
            }
        } catch (_) { /* ignore */ }
        return 4;
    }

    /**
     * 规整盾体状态：旧存档/旧事件可能带 NaN/null/超界盾血或缺失护甲值。
     * 非有限生命按满盾恢复（16 或 maxHealth），始终 clamp 到 [0, maxHealth]。
     */
    normalizeShieldState(shieldBearer) {
        if (!shieldBearer || shieldBearer.type !== 'shield_bearer' || !shieldBearer.shield) return;
        const sh = shieldBearer.shield;
        if (typeof sh !== 'object') return;
        const rawMax = Number(sh.maxHealth);
        const maxHealth = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 16;
        const rawHealth = Number(sh.health);
        const health = (sh.health === null || sh.health === undefined || !Number.isFinite(rawHealth))
            ? maxHealth
            : Math.max(0, Math.min(rawHealth, maxHealth));
        sh.health = health;
        sh.maxHealth = maxHealth;
        const rawArmor = Number(sh.armor);
        sh.armor = Number.isFinite(rawArmor) ? rawArmor : 6;
    }

    /**
     * 从 attacker 所在格攻击 (row,col) 时，是否会打在该格上的敌方盾牌上。
     * 盾牌保护范围即便没有单位也应是合法攻击目标；无保护 / 友方盾 / 来向不挡时返回 null。
     */
    getEnemyShieldBlockingAttack(row, col, attacker) {
        if (!attacker) return null;
        const shieldBearer = this.checkShieldProtectionAtPosition(row, col, attacker);
        if (!shieldBearer || shieldBearer.player === attacker.player) return null;
        return shieldBearer;
    }
    
    attackShieldAtPosition(row, col, damage, attacker) {
        const shieldBearer = this.checkShieldProtectionAtPosition(row, col, attacker);
        
        if (!shieldBearer || !shieldBearer.shield) {
            return { shieldDamage: 0, shieldDestroyed: false };
        }
        this.normalizeShieldState(shieldBearer);
        if (!Number.isFinite(Number(shieldBearer.shield.health))) shieldBearer.shield.health = 16;
        
        const baseDamage = Number(damage);
        let shieldDamage = Number.isFinite(baseDamage) && baseDamage > 0 ? baseDamage : 0;
        if (attacker && attacker.type === 'axe_warrior') {
            shieldDamage += this.getShieldDamageBonus();
        }
        
        const shieldArmor = Number(shieldBearer.shield.armor) || 6;
        const damageAfterArmor = Math.max(0, shieldDamage - shieldArmor);
        
        if (damageAfterArmor <= 0) {
            this.updateShieldHealthBar(shieldBearer);
            return { shieldDamage: 0, shieldDestroyed: false };
        }
        
        const shieldHealth = Number(shieldBearer.shield.health);
        if (!Number.isFinite(shieldHealth)) return { shieldDamage: 0, shieldDestroyed: false };
        const shieldAbsorb = Math.min(damageAfterArmor, Math.max(0, shieldHealth));
        
        if (shieldBearer.shield && typeof shieldBearer.shield === 'object') {
            shieldBearer.shield.health = Math.max(0, shieldHealth - shieldAbsorb);
        }
        
        this.updateShieldHealthBar(shieldBearer);
        
        if (this.game.mouseHandler) {
            this.game.mouseHandler.showDamageNumber(row, col, shieldAbsorb, false, '#4169E1');
        }
        
        const currentShieldHealth = shieldBearer.shield
            ? (Number.isFinite(Number(shieldBearer.shield.health)) ? Number(shieldBearer.shield.health) : 0)
            : 0;
        let shieldDestroyed = false;
        
        if (currentShieldHealth <= 0) {
            if (shieldBearer.shield && shieldBearer.shield.health !== undefined) {
                shieldBearer.shield.health = 0;
            }
            shieldBearer.shieldMode = 'broken';
            shieldBearer.shield = null;
            this.updateShieldDestroyedVisuals(shieldBearer);
            shieldDestroyed = true;
        }
        
        return { shieldDamage: shieldAbsorb, shieldDestroyed };
    }
    
    isAttackFromShieldFront(shieldBearer, attacker, targetPiece) {
        if (!shieldBearer || !attacker || !shieldBearer.direction) return false;
        
        const shieldDir = shieldBearer.direction;
        
        const attackDir = this.getAttackDirection(shieldBearer, attacker);
        
        return attackDir === shieldDir;
    }
    
    getAttackDirection(shieldBearer, attacker) {
        const rowDiff = attacker.row - shieldBearer.row;
        const colDiff = attacker.col - shieldBearer.col;
        
        if (Math.abs(colDiff) > Math.abs(rowDiff)) {
            return colDiff > 0 ? 'right' : 'left';
        } else if (Math.abs(rowDiff) > Math.abs(colDiff)) {
            return rowDiff > 0 ? 'down' : 'up';
        } else {
            if (colDiff > 0) return 'right';
            if (colDiff < 0) return 'left';
            if (rowDiff > 0) return 'down';
            if (rowDiff < 0) return 'up';
        }
        
        return null;
    }
    
    /**
     * 应用伤害并考虑盾牌保护
     * 如果目标在盾牌保护范围内，伤害会先被盾牌吸收
     * @param {Object} targetPiece - 目标单位
     * @param {number} damage - 伤害值
     * @param {number} attackingPlayer - 攻击方玩家ID
     * @param {Object} attacker - 攻击者对象
     * @param {boolean} isRangedAttack - 是否远程攻击
     * @param {boolean} skipArmor - 是否跳过护甲计算
     * @param {boolean} skipArmorPenetration - 是否跳过护甲穿透
     * @param {number} extraArmorPenetration - 额外护甲穿透值
     * @returns {number} 实际造成的伤害
     */
    applyDamageWithShieldProtection(targetPiece, damage, attackingPlayer, attacker, isRangedAttack = false, skipArmor = false, skipArmorPenetration = false, extraArmorPenetration = 0) {
        const pem = this.game && this.game.persistentEffectManager;
        if (pem && !pem.canDamage(attacker, targetPiece)) return 0;
        // 盾牌吸收逻辑同时存在于 attack_manager，这里委托过去，避免两套判定漂移
        const attackManager = this.game.attackManager;
        if (attackManager && typeof attackManager._applyDamageWithShieldProtection === 'function') {
            return attackManager._applyDamageWithShieldProtection(targetPiece, damage, attackingPlayer, attacker, {
                isRangedAttack, skipArmor, skipArmorPenetration, extraArmorPenetration
            });
        }
        return this.applyDamageToPiece(targetPiece, damage, attackingPlayer, attacker, isRangedAttack, skipArmor, skipArmorPenetration, extraArmorPenetration);
    }
    
    updateShieldHealthBar(shieldBearer) {
        const pieceElement = this._getPieceElement(shieldBearer);
        
        if (pieceElement && this.game.healthBarController) {
            this.game.healthBarController.updateUnitHealthBar(pieceElement, shieldBearer);
        }
        
        if (this.game.displayManager) {
            this.game.displayManager.updateUnitInfo(shieldBearer);
        }
    }
    
    updateShieldDestroyedVisuals(shieldBearer) {
        if (!shieldBearer) return;
        shieldBearer.shieldBroken = true;
        // 状态与战斗管线保持一致：破盾后不再有任何生效的立盾/保护范围
        if (shieldBearer.shield && typeof shieldBearer.shield === 'object') {
            shieldBearer.shield.health = 0;
        }
        shieldBearer.shieldMode = 'broken';
        shieldBearer.shield = null;
        
        const pieceElement = this._getPieceElement(shieldBearer);
        
        if (pieceElement) {
            const shieldOverlay = pieceElement.querySelector('.shield-overlay');
            if (shieldOverlay) {
                const brokenShieldImage = 'images/armor and weapon/shields/broken_shield.png';
                shieldOverlay.style.backgroundImage = `url(${brokenShieldImage})`;
                shieldOverlay.style.transform = 'rotate(-45deg)';
            }
        }
        
        if (this.game.statusManager) {
            this.game.statusManager.removeStatus(shieldBearer, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE);
        }

        // 保护范围指示器必须随破盾立即消失；多盾兵时只重建仍生效者，不误删其它盾的范围
        if (this.game.shieldBearerManager && typeof this.game.shieldBearerManager.updateAllShieldBearersProtectionRange === 'function') {
            this.game.shieldBearerManager.updateAllShieldBearersProtectionRange();
        }
        
        this.updateShieldHealthBar(shieldBearer);
    }
    
    /**
     * 检查攻击
     * 更新阵型状态、投掷者阵型、攻击指示器等
     */
    checkForAttacks() {
        if (this.game.formationManager) {
            this.game.formationManager.clearAttackBox();
            this.game.formationManager.clearRealtimeFormationData();
            
            const opponentPlayer = this.game.playerManager.currentPlayerId === 1 ? 2 : 1;
            
            this.game.formationManager.checkAllFormations(opponentPlayer);
            this.game.formationManager.checkAllFormations(this.game.playerManager.currentPlayerId);
            
            this.game.formationManager.checkAllHexagramFormations();
        }
        
        if (this.game.throwerManager) {
            this.game.throwerManager.checkThrowerFormations();
            this.game.throwerManager.updateNearestEnemyDisplay();
        }
        
        if (this.game.mouseHandler) {
            this.game.mouseHandler.updateSelectedUnitsAttackIndicators();
        }
    }

    // ════════════════════════════════════════════
    //  胜利判定（从 game.js 迁移）
    // ════════════════════════════════════════════

    /**
     * 检查游戏是否结束
     * @returns {boolean} 游戏是否已结束
     */
    checkGameEnd() {
        const game = this.game;
        if (game.isPreparationPhase) return false;
        // 在线权威：客户端快照按迷雾裁剪，不能用本地单位数判断胜负
        if (game.isOnlineMode && game.authorityMode) return false;

        if (game.gameMode === 'deployment') {
            return this.checkDeploymentGameEnd();
        }

        // 100 回合以上视为平局
        if (game.turnManager && game.turnManager.roundNumber >= 100) {
            game.endGame(0);
            return true;
        }

        if (game.structureManager.isBaseDestroyed(1)) {
            game.endGame(2);
            return true;
        }
        if (game.structureManager.isBaseDestroyed(2)) {
            game.endGame(1);
            return true;
        }

        // 占领空营：P1 的存活单位进入 P2 大营 ≥3（且营内无 P2 守军）→ P1 胜；反向同理。
        // checkEnemyInBase(player) 返回的是“player 在对方大营中的存活单位数”（多格单位按 ID 去重），
        // 旧代码把 1 的结果当成守方并反向判胜、且外层阈值 2 与内层 3 不一致。
        const p1InP2Base = this.checkEnemyInBase(1);
        const p2InP1Base = this.checkEnemyInBase(2);
        if (p1InP2Base >= 3) {
            game.endGame(1);
            return true;
        }
        if (p2InP1Base >= 3) {
            game.endGame(2);
            return true;
        }

        return false;
    }

    /**
     * 检查部署模式下的胜利条件
     * @returns {boolean}
     */
    checkDeploymentGameEnd() {
        const game = this.game;
        if (game.isPreparationPhase) return false;

        // 3.0 大更新：军旗被摧毁即该方失败（未被放置的旧存档不因缺旗判负）
        const fm = game.fortificationManager;
        if (fm && typeof fm.isBannerDestroyed === 'function') {
            if (fm.isBannerDestroyed(1)) { game.endGame(2); return true; }
            if (fm.isBannerDestroyed(2)) { game.endGame(1); return true; }
        }

        let player1Units = 0;
        let player2Units = 0;
        const pieces = game.unitRegistry ? game.unitRegistry.getAll() : game.pieces;

        for (let i = 0, len = pieces.length; i < len; i++) {
            const piece = pieces[i];
            if (piece && !piece.isDead && !piece.isStructure) {
                if (piece.player === 1) player1Units++;
                else if (piece.player === 2) player2Units++;
            }
        }

        if (player1Units === 0) {
            game.endGame(2);
            return true;
        }
        if (player2Units === 0) {
            game.endGame(1);
            return true;
        }
        return false;
    }

    /**
     * 检查敌方基地内是否有己方单位（用于额外胜利条件）
     * @param {number} player - 己方玩家ID
     * @returns {number} 敌方基地内的己方单位数量
     */
    checkEnemyInBase(player) {
        const game = this.game;
        const enemyPlayer = player === 1 ? 2 : 1;
        const enemyBase = game.structureManager.getBase(enemyPlayer);
        if (!enemyBase) return false;

        // 存活单位 ID 去重（象兵/床弩等多格单位会在网格中出现多次，不能按格子数计人）
        const myUnitIds = new Set();
        const enemyUnitIds = new Set();

        for (let row = enemyBase.startRow; row <= enemyBase.endRow; row++) {
            for (let col = enemyBase.startCol; col <= enemyBase.endCol; col++) {
                if (row >= 0 && row < game.gridSizeY && col >= 0 && col < game.gridSizeX) {
                    const piece = game.grid[row][col];
                    if (piece && !piece.isDead) {
                        if (piece.player === player) myUnitIds.add(String(piece.id));
                        else enemyUnitIds.add(String(piece.id));
                    }
                }
            }
        }

        // 营内仍有守军则不触发占领；返回进攻方存活单位数（阈值统一由调用方/规则层判断为 3）
        if (enemyUnitIds.size > 0) return 0;
        return myUnitIds.size;
    }

    /**
     * 预测目标位置是否会被攻击
     * @param {number} targetRow - 目标行
     * @param {number} targetCol - 目标列
     * @param {number} player - 己方玩家ID
     * @returns {boolean} 是否会被攻击
     */
    willBeAttacked(targetRow, targetCol, player) {
        for (let row = Math.max(0, targetRow - 1); row <= Math.min(this.game.gridSizeY - 2, targetRow); row++) {
            for (let col = Math.max(0, targetCol - 1); col <= Math.min(this.game.gridSizeX - 2, targetCol); col++) {
                const positions = [
                    { row: row, col: col, piece: this.game.grid[row][col] },
                    { row: row, col: col + 1, piece: this.game.grid[row][col + 1] },
                    { row: row + 1, col: col, piece: this.game.grid[row + 1][col] },
                    { row: row + 1, col: col + 1, piece: this.game.grid[row + 1][col + 1] }
                ];
                const existingPieces = positions.filter(p => p.piece !== null);
                const targetInSquare = (row <= targetRow && targetRow <= row + 1 &&
                                       col <= targetCol && targetCol <= col + 1);

                if (targetInSquare && existingPieces.length === 2) {
                    const player1Count = existingPieces.filter(p => p.piece.player === 1).length;
                    const player2Count = existingPieces.filter(p => p.piece.player === 2).length;
                    const piece1 = existingPieces[0];
                    const piece2 = existingPieces[1];
                    const isDiagonal = (piece1.row !== piece2.row && piece1.col !== piece2.col);

                    if (isDiagonal) {
                        const enemyPlayer = player === 1 ? 2 : 1;
                        if ((player1Count === 2 && enemyPlayer === 1) || (player2Count === 2 && enemyPlayer === 2)) {
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    /**
     * 调试用：对选中单位造成伤害
     * @param {number} damage - 伤害值
     * @returns {boolean} 是否成功
     */
    damageSelectedUnit(damage) {
        if (!this.game.selectedPiece) return false;
        const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
        if (!piece) return false;
        const attacker = { type: 'debug' };
        this.applyDamageWithShieldProtection(piece, damage, piece.player, attacker);
        this.game.emitOperation('damage', { piece, damage });
        return true;
    }
}

window.BattleManager = BattleManager;
