/**
 * StatusManager - 状态管理器
 * 负责管理单位的各种状态效果，包括灵活攻击、破甲、昏迷等
 * 提供状态的添加、移除、查询和处理功能
 */
class StatusManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
    }

    /**
     * 状态类型常量
     * 定义所有可用的状态效果类型
     */
    static STATUS_TYPES = {
        FLEXIBLE_ATTACK: 'flexible_attack',
        FLEXIBLE_SHOT: 'flexible_shot',
        MAGIC_ATTACK: 'magic_attack',
        ARMOR_BREAK: 'armor_break',
        ARMOR_PENETRATION: 'armor_penetration',
        STUNNED: 'stunned',
        IMPACT: 'impact',
        IMPACT_RESISTANCE: 'impact_resistance',
        POISONED: 'poisoned',
        BURNING: 'burning',
        ARROGANT: 'arrogant',
        JEALOUS: 'jealous',
        GREEDY: 'greedy',
        GLUTTONOUS: 'gluttonous',
        LUSTFUL: 'lustful',
        LAZY: 'lazy',
        ANGRY: 'angry',
        COWARDLY: 'cowardly',
        RESISTANT: 'resistant',
        CURSE: 'curse',
        SYNCHRONIZED: 'synchronized',
        FIRE_ATTACK: 'fire_attack'
    };

    /**
     * 状态信息配置
     * 包含每种状态的名称、描述
     */
    static STATUS_INFO = {
        [StatusManager.STATUS_TYPES.FLEXIBLE_ATTACK]: {
            name: '灵活攻击',
            description: '允许在次方向攻击'
        },
        [StatusManager.STATUS_TYPES.FLEXIBLE_SHOT]: {
            name: '灵活射击',
            description: '取消攻击范围，改为射击射程内距离自己最近的单位'
        },
        [StatusManager.STATUS_TYPES.MAGIC_ATTACK]: {
            name: '魔法攻击',
            description: '造成的伤害无视护甲'
        },
        [StatusManager.STATUS_TYPES.ARMOR_BREAK]: {
            name: '碎甲',
            description: '每次攻击多扣敌方x点护甲耐久'
        },
        [StatusManager.STATUS_TYPES.ARMOR_PENETRATION]: {
            name: '破甲',
            description: '免除敌方x点护甲值的效果'
        },
        [StatusManager.STATUS_TYPES.STUNNED]: {
            name: '眩晕',
            description: '本回合不能攻击和移动，并在回合结束后使该状态点数-1'
        },
        [StatusManager.STATUS_TYPES.IMPACT]: {
            name: '冲击',
            description: '攻击敌方时使得敌方后退1格'
        },
        [StatusManager.STATUS_TYPES.IMPACT_RESISTANCE]: {
            name: '冲击抗性',
            description: '受到的击退距离减少2格'
        },
        [StatusManager.STATUS_TYPES.POISONED]: {
            name: '中毒',
            description: '每回合失去1点生命值，无视护甲'
        },
        [StatusManager.STATUS_TYPES.BURNING]: {
            name: '灼烧',
            description: '每回合失去2点生命值，无视护甲，回合结束后状态数值-1'
        },
        [StatusManager.STATUS_TYPES.ARROGANT]: {
            name: '傲慢',
            description: '不可以攻击伤害比本单位低的单位（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.JEALOUS]: {
            name: '嫉妒',
            description: '不能对价格高于你的单位造成伤害（1训练点折算2金币计算，所有成本均考虑在内）（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.GREEDY]: {
            name: '贪婪',
            description: '攻击时将目标护甲值翻倍，并使自己碎甲+1（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.GLUTTONOUS]: {
            name: '暴食',
            description: '每击杀1个单位，本单位生命值+2，但只有在本单位的生命值低于上限的一半才能造成伤害（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.LUSTFUL]: {
            name: '色欲',
            description: '不能杀死敌单位，至少使得敌单位剩下1点生命（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.LAZY]: {
            name: '懒惰',
            description: '不能对速度高于你的单位造成伤害（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.ANGRY]: {
            name: '愤怒',
            description: '如果本次攻击无法击杀敌单位，则本次攻击的伤害作废（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.COWARDLY]: {
            name: '胆怯',
            description: '不可以攻击伤害比本单位高的单位（点数标记型）'
        },
        [StatusManager.STATUS_TYPES.RESISTANT]: {
            name: '抗性',
            description: '抵消x点负面状态的效果，同时作为魔法攻击的护甲值（点数有效型）'
        },
        [StatusManager.STATUS_TYPES.CURSE]: {
            name: '诅咒',
            description: '过渡状态，如果没有被抵消，则会随机变为某种负面状态，点数不变'
        },
        [StatusManager.STATUS_TYPES.SYNCHRONIZED]: {
            name: '同调',
            description: '拥有该状态的所有单位中，只有第一个移动的单位消耗行动点（点数为标识，不随回合减少）'
        },
        [StatusManager.STATUS_TYPES.FIRE_ATTACK]: {
            name: '火焰攻击',
            description: '攻击时给敌方施加灼烧状态，每次攻击后点数-1'
        }
    };

    /**
     * 对角线方向常量
     */
    static DIAGONAL_DIRECTIONS = ['up-left', 'up-right', 'down-left', 'down-right'];
    
    /**
     * 基本方向常量
     */
    static CARDINAL_DIRECTIONS = ['up', 'down', 'left', 'right'];

    /**
     * 检查单位是否拥有指定状态
     * @param {Object} piece - 单位对象
     * @param {string} statusType - 状态类型
     * @returns {boolean} 是否拥有该状态
     */
    hasStatus(piece, statusType) {
        if (!piece || !piece.statuses) return false;
        return piece.statuses.has(statusType);
    }

    /**
     * 为单位添加状态
     * @param {Object} piece - 单位对象
     * @param {string} statusType - 状态类型
     * @param {*} value - 状态值（可选）
     * @returns {boolean} 是否添加成功
     */
    addStatus(piece, statusType, value = null) {
        if (!piece) return false;
        
        if (!piece.statuses) {
            piece.statuses = new Map();
        }

        if (!StatusManager.STATUS_INFO[statusType]) {
            console.warn(`未知的状态类型: ${statusType}`);
            return false;
        }

        if (statusType === StatusManager.STATUS_TYPES.SYNCHRONIZED && value === null) {
            value = 3;
        }

        piece.statuses.set(statusType, {
            type: statusType,
            value: value
        });

        this._notifyStatusChanged(piece);
        return true;
    }

    /**
     * 移除单位的指定状态
     * @param {Object} piece - 单位对象
     * @param {string} statusType - 状态类型
     * @returns {boolean} 是否移除成功
     */
    removeStatus(piece, statusType) {
        if (!piece || !piece.statuses) return false;
        const removed = piece.statuses.delete(statusType);
        if (removed) this._notifyStatusChanged(piece);
        return removed;
    }

    /**
     * 状态变化后通知 UI：若该单位正显示在「单位信息 / 单位状态」面板中，立即重绘。
     * 例如用扎小人命中当前选中的长矛兵后，面板要马上显示「诅咒 点数: 2」，
     * 而不是停在旧的「无状态」直到鼠标移出再移入（面板刷新遗漏）。
     * @param {Object} piece - 状态发生变化的单位
     */
    _notifyStatusChanged(piece) {
        if (!piece) return;
        try {
            const dm = this.game && this.game.displayManager;
            // 所有可见投影同步更新，既不切换选中对象，也不改变迷雾可见性。
            const overlay = this.game?.overlayManager;
            if (!piece.isDead && overlay?.renderStatusBadges && dm?._getPieceElementsForFog) {
                for (const el of dm._getPieceElementsForFog(piece)) overlay.renderStatusBadges(el, piece);
            }
            if (dm && typeof dm.refreshStatusForPiece === 'function') {
                dm.refreshStatusForPiece(piece);
            }
        } catch (_) { /* UI 刷新失败不能影响状态/战斗逻辑 */ }
    }

    /**
     * 获取单位的状态值
     * @param {Object} piece - 单位对象
     * @param {string} statusType - 状态类型
     * @returns {*} 状态值，不存在则返回null
     */
    getStatusValue(piece, statusType) {
        if (!piece || !piece.statuses) return null;
        const status = piece.statuses.get(statusType);
        return status ? status.value : null;
    }

    /**
     * 检查单位是否可以在指定方向攻击
     * 考虑灵活攻击状态和阵型状态
     * @param {Object} piece - 单位对象
     * @param {string} direction - 攻击方向
     * @returns {boolean} 是否可以攻击
     */
    canAttackInDirection(piece, direction) {
        if (!piece) return false;

        const isCardinal = StatusManager.CARDINAL_DIRECTIONS.includes(direction);
        const isDiagonal = StatusManager.DIAGONAL_DIRECTIONS.includes(direction);

        if (isCardinal) {
            return true;
        }

        if (isDiagonal) {
            if (this.hasStatus(piece, StatusManager.STATUS_TYPES.FLEXIBLE_ATTACK)) {
                return true;
            }

            if (piece.formationStatus && piece.formations && piece.formations.size > 0) {
                return true;
            }

            return false;
        }

        return false;
    }

    /**
     * 获取单位的碎甲值
     * @param {Object} piece - 单位对象
     * @returns {number} 碎甲值
     */
    getArmorBreakValue(piece) {
        if (!piece) return 0;

        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.ARMOR_BREAK)) {
            const statusValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.ARMOR_BREAK);
            return statusValue !== null ? statusValue : 1;
        }

        return 0;
    }

    /**
     * 获取单位的破甲值
     * @param {Object} piece - 单位对象
     * @returns {number} 破甲值
     */
    getArmorPenetrationValue(piece) {
        if (!piece) return 0;

        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.ARMOR_PENETRATION)) {
            const statusValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.ARMOR_PENETRATION);
            return statusValue !== null ? statusValue : 0;
        }

        return piece.armorPenetration || 0;
    }

    /**
     * 检查单位是否有灵活射击状态
     * @param {Object} piece - 单位对象
     * @returns {boolean} 是否有灵活射击
     */
    hasFlexibleShot(piece) {
        return this.hasStatus(piece, StatusManager.STATUS_TYPES.FLEXIBLE_SHOT);
    }

    /**
     * 获取单位的灵活射击范围
     * @param {Object} piece - 单位对象
     * @returns {number} 灵活射击范围
     */
    getFlexibleShotRange(piece) {
        if (!piece) return 0;
        
        const statusValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.FLEXIBLE_SHOT);
        return statusValue !== null ? statusValue : 12;
    }

    /**
     * 检查单位是否有魔法攻击状态
     * @param {Object} piece - 单位对象
     * @returns {boolean} 是否有魔法攻击
     */
    hasMagicAttack(piece) {
        return this.hasStatus(piece, StatusManager.STATUS_TYPES.MAGIC_ATTACK);
    }

    /**
     * 应用碎甲伤害
     * 对目标的护甲耐久造成额外伤害
     * @param {Object} targetPiece - 目标单位
     * @param {Object} attackerPiece - 攻击者单位
     * @returns {number} 实际造成的护甲耐久伤害
     */
    applyArmorBreakDamage(targetPiece, attackerPiece) {
        if (!targetPiece || !attackerPiece) return 0;

        const armorBreakValue = this.getArmorBreakValue(attackerPiece);

        if (armorBreakValue <= 0) return 0;

        if (targetPiece.armor && targetPiece.armor.durability !== undefined) {
            const originalDurability = targetPiece.armor.durability;
            targetPiece.armor.durability = Math.max(0, targetPiece.armor.durability - armorBreakValue);
            return originalDurability - targetPiece.armor.durability;
        }

        return 0;
    }

    /**
     * 获取单位状态的显示信息
     * 用于UI显示
     * @param {Object} piece - 单位对象
     * @returns {Array} 状态显示信息数组
     */
    getStatusDisplayInfo(piece) {
        if (!piece || !piece.statuses || piece.statuses.size === 0) {
            return [];
        }

        const displayInfo = [];
        for (const [statusType, status] of piece.statuses) {
            const info = StatusManager.STATUS_INFO[statusType];
            if (info) {
                displayInfo.push({
                    type: statusType,
                    name: info.name,
                    description: info.description,
                    value: status.value
                });
            }
        }
        return displayInfo;
    }

    /**
     * 获取单位所有状态
     * @param {Object} piece - 单位对象
     * @returns {Array} 状态数组
     */
    getAllStatuses(piece) {
        if (!piece || !piece.statuses) {
            return [];
        }
        return Array.from(piece.statuses.values());
    }

    /**
     * 清除单位所有状态
     * @param {Object} piece - 单位对象
     */
    clearAllStatuses(piece) {
        if (!piece || !piece.statuses) return;
        const hadStatuses = piece.statuses.size > 0;
        piece.statuses.clear();
        if (hadStatuses) this._notifyStatusChanged(piece);
    }

    /**
     * 复制状态从一个单位到另一个单位
     * @param {Object} fromPiece - 源单位
     * @param {Object} toPiece - 目标单位
     */
    copyStatuses(fromPiece, toPiece) {
        if (!fromPiece || !toPiece) return;
        
        if (fromPiece.statuses) {
            toPiece.statuses = new Map(fromPiece.statuses);
            this._notifyStatusChanged(toPiece);
        }
    }

    /**
     * 处理回合结束时的昏迷状态
     * 昏迷状态的点数每回合减少1
     * @param {Object} piece - 单位对象
     * @returns {boolean} 状态是否发生变化
     */
    processStunnedOnTurnEnd(piece) {
        if (!piece || !piece.statuses) return false;
        
        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.STUNNED)) {
            const currentValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.STUNNED);
            if (currentValue !== null && currentValue > 1) {
                this.addStatus(piece, StatusManager.STATUS_TYPES.STUNNED, currentValue - 1);
                return true;
            } else {
                this.removeStatus(piece, StatusManager.STATUS_TYPES.STUNNED);
                return true;
            }
        }
        return false;
    }

    processPoisonedOnTurnEnd(piece) {
        if (!piece || !piece.statuses) return false;
        
        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.POISONED)) {
            piece.health = Math.max(0, piece.health - 1);
            this.game.turnManager?.markDamage?.(piece);
            return true;
        }
        return false;
    }

    processBurningOnTurnEnd(piece) {
        if (!piece || !piece.statuses) return false;
        
        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.BURNING)) {
            piece.health = Math.max(0, piece.health - 2);
            this.game.turnManager?.markDamage?.(piece);
            const currentValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.BURNING);
            if (currentValue !== null && currentValue > 1) {
                this.addStatus(piece, StatusManager.STATUS_TYPES.BURNING, currentValue - 1);
            } else {
                this.removeStatus(piece, StatusManager.STATUS_TYPES.BURNING);
            }
            return true;
        }
        return false;
    }

    /**
     * 检查单位是否处于昏迷状态
     * @param {Object} piece - 单位对象
     * @returns {boolean} 是否昏迷
     */
    isStunned(piece) {
        return this.hasStatus(piece, StatusManager.STATUS_TYPES.STUNNED);
    }

    /**
     * 获取单位的冲击抗性值
     * @param {Object} piece - 单位对象
     * @returns {number} 冲击抗性值
     */
    getImpactResistance(piece) {
        if (!piece) return 0;

        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE)) {
            const statusValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE);
            return statusValue !== null ? statusValue : 2;
        }

        return 0;
    }

    getUnitCost(piece) {
        if (!piece) return 0;
        
        let goldCost = piece.goldCost || 0;
        let trainingPointCost = piece.trainingPointCost || 0;
        
        return goldCost + (trainingPointCost * 2);
    }

    getUnitAttackPower(piece) {
        if (!piece) return 0;
        return piece.attackPower || 0;
    }

    getUnitSpeed(piece) {
        if (!piece) return 0;
        return piece.moveSpeed || 0;
    }

    canAttackTarget(attacker, target) {
        if (!attacker || !target) return true;

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.ARROGANT)) {
            const statusValue = this.getStatusValue(attacker, StatusManager.STATUS_TYPES.ARROGANT);
            if (statusValue !== null && statusValue <= 0) {
                return true;
            }
            
            const attackerPower = this.getUnitAttackPower(attacker);
            const targetPower = this.getUnitAttackPower(target);
            if (targetPower < attackerPower) {
                return false;
            }
        }

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.COWARDLY)) {
            const statusValue = this.getStatusValue(attacker, StatusManager.STATUS_TYPES.COWARDLY);
            if (statusValue !== null && statusValue <= 0) {
                return true;
            }
            
            const attackerPower = this.getUnitAttackPower(attacker);
            const targetPower = this.getUnitAttackPower(target);
            if (targetPower > attackerPower) {
                return false;
            }
        }

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.LAZY)) {
            const statusValue = this.getStatusValue(attacker, StatusManager.STATUS_TYPES.LAZY);
            if (statusValue !== null && statusValue <= 0) {
                return true;
            }
            
            const attackerSpeed = this.getUnitSpeed(attacker);
            const targetSpeed = this.getUnitSpeed(target);
            if (targetSpeed > attackerSpeed) {
                return false;
            }
        }

        return true;
    }

    canDealDamageToTarget(attacker, target) {
        if (!attacker || !target) return true;

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.JEALOUS)) {
            const statusValue = this.getStatusValue(attacker, StatusManager.STATUS_TYPES.JEALOUS);
            if (statusValue !== null && statusValue <= 0) {
                return true;
            }
            
            const attackerCost = this.getUnitCost(attacker);
            const targetCost = this.getUnitCost(target);
            if (targetCost > attackerCost) {
                return false;
            }
        }

        return true;
    }

    canDealDamage(attacker) {
        if (!attacker) return true;

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.GLUTTONOUS)) {
            const statusValue = this.getStatusValue(attacker, StatusManager.STATUS_TYPES.GLUTTONOUS);
            if (statusValue !== null && statusValue <= 0) {
                return true;
            }
            
            const maxHealth = attacker.getMaxHealth ? attacker.getMaxHealth() : (attacker.health || 10);
            if (attacker.health >= maxHealth / 2) {
                return false;
            }
        }

        return true;
    }

    limitDamageToNonLethal(target, damage) {
        if (!target || damage <= 0) return damage;

        if (this.hasStatus(target, StatusManager.STATUS_TYPES.LUSTFUL)) {
            const statusValue = this.getStatusValue(target, StatusManager.STATUS_TYPES.LUSTFUL);
            if (statusValue !== null && statusValue <= 0) {
                return damage;
            }
            
            if (target.health <= damage) {
                // 色欲：不能击杀 —— 1 血目标必须降到 0 伤害而不是 1
                return Math.max(0, target.health - 1);
            }
        }

        return damage;
    }

    checkAngryAttack(attacker, target, damage) {
        if (!attacker || !target) return true;

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.ANGRY)) {
            const statusValue = this.getStatusValue(attacker, StatusManager.STATUS_TYPES.ANGRY);
            if (statusValue !== null && statusValue <= 0) {
                return true;
            }
            
            if (target.health > damage) {
                return false;
            }
        }

        return true;
    }

    onKill(attacker, target) {
        if (!attacker || !target) return;

        if (this.hasStatus(attacker, StatusManager.STATUS_TYPES.GLUTTONOUS)) {
            const maxHealth = attacker.getMaxHealth ? attacker.getMaxHealth() : (attacker.health || 10);
            attacker.health = Math.min(maxHealth, attacker.health + 2);
        }
    }

    getMagicResistance(piece) {
        if (!piece) return 0;

        if (this.hasStatus(piece, StatusManager.STATUS_TYPES.RESISTANT)) {
            const statusValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.RESISTANT);
            return statusValue !== null ? statusValue : 0;
        }

        return 0;
    }

    reduceNegativeStatusEffects(piece, reduction) {
        if (!piece || !piece.statuses) return;

        const negativeStatuses = [
            StatusManager.STATUS_TYPES.ARROGANT,
            StatusManager.STATUS_TYPES.JEALOUS,
            StatusManager.STATUS_TYPES.GREEDY,
            StatusManager.STATUS_TYPES.GLUTTONOUS,
            StatusManager.STATUS_TYPES.LUSTFUL,
            StatusManager.STATUS_TYPES.LAZY,
            StatusManager.STATUS_TYPES.ANGRY,
            StatusManager.STATUS_TYPES.COWARDLY,
            StatusManager.STATUS_TYPES.POISONED,
            StatusManager.STATUS_TYPES.BURNING,
            StatusManager.STATUS_TYPES.CURSE
        ];

        for (const statusType of negativeStatuses) {
            if (this.hasStatus(piece, statusType)) {
                const currentValue = this.getStatusValue(piece, statusType);
                if (currentValue !== null && currentValue > 0) {
                    const newValue = Math.max(0, currentValue - reduction);
                    if (newValue === 0) {
                        this.removeStatus(piece, statusType);
                    } else {
                        this.addStatus(piece, statusType, newValue);
                    }
                } else {
                    this.removeStatus(piece, statusType);
                }
            }
        }
    }

    /**
     * 把诅咒转化为随机负面状态（点数保持不变）。
     * @returns {string|null} 转化后的状态类型；未发生转化时返回 null。
     *   回合结算据此跳过「本轮刚转化的七宗罪」的当轮自动减 1，保证转化后的点数不被重复扣减。
     */
    transformCurse(piece) {
        if (!piece || !this.hasStatus(piece, StatusManager.STATUS_TYPES.CURSE)) return null;

        const curseValue = this.getStatusValue(piece, StatusManager.STATUS_TYPES.CURSE);
        if (curseValue === null || curseValue <= 0) {
            this.removeStatus(piece, StatusManager.STATUS_TYPES.CURSE);
            return null;
        }

        const negativeStatuses = [
            StatusManager.STATUS_TYPES.ARROGANT,
            StatusManager.STATUS_TYPES.JEALOUS,
            StatusManager.STATUS_TYPES.GREEDY,
            StatusManager.STATUS_TYPES.GLUTTONOUS,
            StatusManager.STATUS_TYPES.LUSTFUL,
            StatusManager.STATUS_TYPES.LAZY,
            StatusManager.STATUS_TYPES.ANGRY,
            StatusManager.STATUS_TYPES.COWARDLY,
            StatusManager.STATUS_TYPES.POISONED,
            StatusManager.STATUS_TYPES.BURNING
        ];

        const randomStatus = negativeStatuses[Math.floor(Math.random() * negativeStatuses.length)];

        this.removeStatus(piece, StatusManager.STATUS_TYPES.CURSE);
        this.addStatus(piece, randomStatus, curseValue);
        return randomStatus;
    }
}

window.StatusManager = StatusManager;
