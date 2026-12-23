/**
 * 健康条管理器
 * 用于管理单位和基地的健康条显示
 */
class HealthBarController {
    constructor(game) {
        this.game = game;
    }

    /**
     * 更新单位健康值条
     * @param {HTMLElement} pieceElement - 单位DOM元素
     * @param {Object} piece - 单位对象
     */
    updateUnitHealthBar(pieceElement, piece) {
        // 迷雾内单位只保留位置标记，不创建/更新血条 DOM
        if (!pieceElement || pieceElement.classList.contains('fog-hidden')) return;
        let healthBar;
        let healthBarFill;
        let tempHealthBarFill;
        let shieldBar;
        let shieldBarFill;

        if (piece.type === 'ballista') {
            const baseHealthBar = pieceElement.querySelector('.base-health-bar');
            if (!baseHealthBar) return;
            healthBarFill = baseHealthBar.querySelector('.health-bar-fill');
            if (!healthBarFill) return;
        } else {
            healthBar = pieceElement.querySelector('.health-bar');
            if (!healthBar) {
                healthBar = this.createHealthBar();
                pieceElement.appendChild(healthBar);
            }

            healthBarFill = healthBar.querySelector('.health-bar-fill');
            if (!healthBarFill) {
                healthBarFill = document.createElement('div');
                healthBarFill.className = 'health-bar-fill';
                healthBar.appendChild(healthBarFill);
            }

            tempHealthBarFill = healthBar.querySelector('.temp-health-bar-fill');
            if (!tempHealthBarFill) {
                tempHealthBarFill = document.createElement('div');
                tempHealthBarFill.className = 'temp-health-bar-fill';
                healthBar.appendChild(tempHealthBarFill);
            }

            shieldBar = healthBar.querySelector('.shield-bar');
            shieldBarFill = healthBar.querySelector('.shield-bar-fill');
            if (piece.type === 'shield_bearer' && piece.shield) {
                if (!shieldBar) {
                    shieldBar = document.createElement('div');
                    shieldBar.className = 'shield-bar';
                    shieldBarFill = document.createElement('div');
                    shieldBarFill.className = 'shield-bar-fill';
                    shieldBar.appendChild(shieldBarFill);
                    healthBar.appendChild(shieldBar);
                }
                // 盾血必须始终是有限数字：旧版 NaN 存档/事件会让血条宽度变成 NaN%、面板显示 [盾:NaN]
                const rawShieldMax = Number(piece.shield.maxHealth);
                const shieldMaxHealth = Number.isFinite(rawShieldMax) && rawShieldMax > 0 ? rawShieldMax : 16;
                const rawShieldHealth = piece.shield.health !== undefined ? piece.shield.health : piece.shield;
                const parsedShieldHealth = Number(rawShieldHealth);
                const shieldHealth = (rawShieldHealth === null || rawShieldHealth === undefined || !Number.isFinite(parsedShieldHealth))
                    ? shieldMaxHealth
                    : Math.max(0, Math.min(parsedShieldHealth, shieldMaxHealth));
                const shieldPercent = (shieldHealth / shieldMaxHealth) * 100;
                shieldBarFill.style.width = `${Math.max(0, shieldPercent)}%`;
                shieldBar.style.display = 'block';
            } else if (shieldBar) {
                shieldBar.style.display = 'none';
            }
        }

        const maxHealth = Math.max(1, piece.getMaxHealth());
        const currentHealth = Math.max(0, piece.health);

        const healthPercent = Math.min(100, (currentHealth / maxHealth) * 100);
        healthBarFill.style.width = `${healthPercent}%`;

        if (piece.tempHealth > 0 && piece.type !== 'ballista') {
            const afterTemp = Math.min(maxHealth, currentHealth + piece.tempHealth);
            const tempPercent = (afterTemp / maxHealth) * 100;
            tempHealthBarFill.style.width = `${Math.max(0, tempPercent - healthPercent)}%`;
            tempHealthBarFill.style.left = `${healthPercent}%`;
        } else if (piece.type !== 'ballista') {
            tempHealthBarFill.style.width = '0%';
            tempHealthBarFill.style.left = '0%';
        }

        const ratio = currentHealth / maxHealth;
        if (ratio > 0.6) {
            healthBarFill.style.backgroundColor = '#4ade80';
        } else if (ratio > 0.3) {
            healthBarFill.style.backgroundColor = '#fbbf24';
        } else {
            healthBarFill.style.backgroundColor = '#ef4444';
        }

        this.updateArmorDurabilityBar(pieceElement, piece);
    }

    /** 血条下方的黄色护甲耐久条；没有护甲（或护甲为 0）的单位不显示 */
    updateArmorDurabilityBar(pieceElement, piece) {
        if (!pieceElement || !piece || !piece.armor) {
            const old = pieceElement && pieceElement.querySelector ? pieceElement.querySelector('.armor-bar') : null;
            if (old) old.remove();
            return;
        }
        const durability = Math.max(0, Number(piece.armor.durability) || 0);
        const maxDurability = Math.max(0, Number(piece.maxArmorDurability) || durability);
        // 无护甲单位（armor:[0,0]、maxArmorDurability=0）不显示耐久条；
        // 有护甲但已打空（max>0, durability=0）保留空条并变灰，避免误以为该单位从来无甲。
        if (maxDurability <= 0) {
            const old = pieceElement.querySelector ? pieceElement.querySelector('.armor-bar') : null;
            if (old) old.remove();
            return;
        }

        let armorBar = pieceElement.querySelector('.armor-bar');
        if (!armorBar) {
            armorBar = document.createElement('div');
            armorBar.className = 'armor-bar';
            const fill = document.createElement('div');
            fill.className = 'armor-bar-fill';
            armorBar.appendChild(fill);
            pieceElement.appendChild(armorBar);
        }
        let fill = armorBar.querySelector('.armor-bar-fill');
        if (!fill) {
            fill = document.createElement('div');
            fill.className = 'armor-bar-fill';
            armorBar.appendChild(fill);
        }
        const percent = Math.max(0, Math.min(100, durability / maxDurability * 100));
        fill.style.width = percent + '%';
        armorBar.classList.toggle('broken', durability <= 0);
        armorBar.title = `护甲耐久 ${durability}/${maxDurability}`;
    }

    createHealthBar() {
        const healthBar = document.createElement('div');
        healthBar.className = 'health-bar';
        return healthBar;
    }

    /**
     * 为结构（如基地）创建健康条
     * @param {HTMLElement} structureElement - 结构DOM元素
     * @param {Object} structure - 结构对象（如基地）
     * @param {string} className - CSS类名
     */
    updateStructureHealthBar(structureElement, structure, className) {
        const healthBarClass = `${className.replace(/\s+/g, '.')}-health-bar`;
        
        // 查找已存在的健康条
        let healthBar = document.querySelector(`.${healthBarClass}`);
        
        if (!healthBar) {
            // 如果健康条不存在，创建新的健康条
            healthBar = document.createElement('div');
            healthBar.className = healthBarClass;
            healthBar.style.position = 'absolute';
            healthBar.style.width = '120px';
            healthBar.style.height = '12px';
            healthBar.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
            healthBar.style.border = '1px solid rgba(0, 0, 0, 0.7)';
            healthBar.style.zIndex = '30';
            healthBar.style.display = 'flex';
            
            // 创建健康条填充
            const healthBarFill = document.createElement('div');
            healthBarFill.className = 'health-bar-fill';
            healthBarFill.style.height = '100%';
            healthBarFill.style.transition = 'width 0.3s ease, background-color 0.3s ease';
            healthBar.appendChild(healthBarFill);
            
            // 将健康条添加到地图容器中
            const mapContainer = document.getElementById('map-container');
            if (mapContainer) {
                mapContainer.appendChild(healthBar);
            }
        }
        
        // 更新健康条填充
        const healthBarFill = healthBar.querySelector('.health-bar-fill');
        if (healthBarFill) {
            const maxHealth = Math.max(1, structure.maxHealth || 100);
            const healthPercent = (Math.max(0, structure.health) / maxHealth) * 100;
            healthBarFill.style.width = `${healthPercent}%`;
            
            const ratio = structure.health / maxHealth;
            if (ratio > 0.6) {
                healthBarFill.style.backgroundColor = '#4ade80';
            } else if (ratio > 0.3) {
                healthBarFill.style.backgroundColor = '#fbbf24';
            } else {
                healthBarFill.style.backgroundColor = '#ef4444';
            }
        }
        
        // 更新健康条位置（确保位置正确）
        const mapContainer = document.getElementById('map-container');
        if (mapContainer) {
            // 获取地图的当前变换状态
            const mapTransform = this.game.mapWindowManager?.getMapTransform() || { x: 0, y: 0, scale: 1 };
            
            // 计算健康条相对于地图容器的位置
            const cellRect = structureElement.getBoundingClientRect();
            const mapRect = mapContainer.getBoundingClientRect();
            
            // 计算相对于地图容器的偏移（考虑地图缩放）
            const relativeX = (cellRect.left - mapRect.left) / mapTransform.scale;
            const relativeY = (cellRect.top - mapRect.top) / mapTransform.scale;
            const cellWidth = cellRect.width / mapTransform.scale;
            const cellHeight = cellRect.height / mapTransform.scale;
            
            // 设置健康条位置（在格子下方）
            healthBar.style.position = 'absolute';
            healthBar.style.left = `${relativeX + cellWidth / 2 - 60}px`; // 60 = 120/2，水平居中
            healthBar.style.top = `${relativeY + cellHeight}px`; // 在格子下方
            
            // 应用与地图相同的变换，使健康条跟随地图移动和缩放
            healthBar.style.transform = `translate(${mapTransform.x}px, ${mapTransform.y}px) scale(${mapTransform.scale})`;
            
            // 设置旋转中心为健康条中心
            healthBar.style.transformOrigin = 'center center';
        }
    }

    /**
     * 更新基地健康值条
     * @param {number} player - 玩家编号 (1 或 2)
     */
    updateBaseHealthBar(player) {
        // 根据玩家获取基地信息
        let baseInfo;
        if (player === 1) {
            baseInfo = this.game.player1Base;
        } else if (player === 2) {
            baseInfo = this.game.player2Base;
        } else {
            return;
        }

        // 查找基地框元素中的生命值条
        const baseHighlight = document.getElementById(`base-highlight-player${player}`);
        if (!baseHighlight) return;
        
        const healthBar = baseHighlight.querySelector('.base-health-bar');
        if (!healthBar) return;
        
        const healthBarFill = healthBar.querySelector('.health-bar-fill');
        if (!healthBarFill) return;

        const maxHealth = Math.max(1, baseInfo.maxHealth);
        const healthPercent = (Math.max(0, baseInfo.health) / maxHealth) * 100;
        healthBarFill.style.width = `${healthPercent}%`;

        const ratio = baseInfo.health / maxHealth;
        if (ratio > 0.6) {
            healthBarFill.style.backgroundColor = '#4ade80';
        } else if (ratio > 0.3) {
            healthBarFill.style.backgroundColor = '#fbbf24';
        } else {
            healthBarFill.style.backgroundColor = '#ef4444';
        }
    }

    /**
     * 治疗基地
     * @param {number} player - 玩家编号 (1 或 2)
     * @param {number} healAmount - 治疗量
     * @returns {boolean} 是否成功治疗
     */
    healBase(player, healAmount) {
        let baseInfo;
        if (player === 1) {
            baseInfo = this.game.player1Base;
        } else if (player === 2) {
            baseInfo = this.game.player2Base;
        } else {
            return false;
        }

        // 治疗基地
        const oldHealth = baseInfo.health;
        baseInfo.health = Math.min(baseInfo.health + healAmount, baseInfo.maxHealth);

        // 更新健康条
        this.updateBaseHealthBar(player);

        console.log(`🏥 玩家${player}基地被治疗，生命值: ${oldHealth} -> ${baseInfo.health}`);

        // 检查游戏是否结束
        this.game.checkGameEnd();

        return true;
    }

    /**
     * 更新所有单位的健康条
     */
    updateAllHealthBars() {
        const pieces = this.game.unitRegistry ? this.game.unitRegistry.getAll() : (this.game.pieces || []);
        for (const piece of pieces) {
            if (piece && !piece.isDead) {
                const pieceElement = document.querySelector(`[data-piece-id="${piece.id}"]`);
                if (pieceElement) {
                    this.updateUnitHealthBar(pieceElement, piece);
                }
            }
        }
    }

    /**
     * 为单位元素添加健康条
     * @param {HTMLElement} pieceElement - 单位DOM元素
     * @param {Object} piece - 单位对象
     */
    addHealthBarToUnit(pieceElement, piece) {
        const healthBar = this.createHealthBar();
        pieceElement.appendChild(healthBar);
        this.updateUnitHealthBar(pieceElement, piece);
    }
}

window.HealthBarController = HealthBarController;

// 导出HealthBarController类（如果在模块环境中）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = HealthBarController;
}
