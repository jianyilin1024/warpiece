class UnitManager {
    constructor(game) {
        this.game = game;
        this.attackIndicators = [];
        this.usedThisTurn = new Set();
        
        this.setupEventListeners();
    }
    
    resetTurnUsage() {
        this.usedThisTurn.clear();
    }

    /** 遍历场上某一兵种，重置该兵种自己的「本回合」标志（crossbow/ballista/elephant 共用） */
    resetPieceFlags(type, flags) {
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (!piece || piece.type !== type) continue;
                for (const flag of flags) piece[flag] = false;
            }
        }
    }
    
    setupEventListeners() {
        this.unsubscribers = [];
    }
    
    /** 绑定空格（攻击）键；子类构造时调用即可 */
    initEventListeners() {
        this.boundHandleSpaceKey = this.handleSpaceKey.bind(this);
        eventBus.off('key:space', this.boundHandleSpaceKey);
        eventBus.on('key:space', this.boundHandleSpaceKey);
    }
    
    destroy() {
        if (this.boundHandleSpaceKey) {
            eventBus.off('key:space', this.boundHandleSpaceKey);
        }
        this.cleanup();
    }
    
    on(eventType, callback) {
        const unsubscribe = eventBus.on(eventType, callback);
        this.unsubscribers.push(unsubscribe);
        return unsubscribe;
    }
    
    off(eventType, callback) {
        eventBus.off(eventType, callback);
    }
    
    emit(eventType, data) {
        eventBus.emit(eventType, data);
    }
    
    cleanup() {
        this.unsubscribers.forEach(unsub => unsub());
        this.unsubscribers = [];
    }
    
    /* ═══════════ 方向工具（全项目唯一来源） ═══════════
     * 历史遗留：knight / knight_apprentice / elephant / cavalry / strongman / spearman
     * 各自抄了一份方向表，且斜向角度互相矛盾。统一到这里，子类不要再重写。
     */
    static DIRECTION_VECTORS = {
        up: { row: -1, col: 0 },
        down: { row: 1, col: 0 },
        left: { row: 0, col: -1 },
        right: { row: 0, col: 1 },
        'up-left': { row: -1, col: -1 },
        'up-right': { row: -1, col: 1 },
        'down-left': { row: 1, col: -1 },
        'down-right': { row: 1, col: 1 },
        上: { row: -1, col: 0 },
        下: { row: 1, col: 0 },
        左: { row: 0, col: -1 },
        右: { row: 0, col: 1 }
    };

    static OPPOSITE_DIRECTIONS = {
        right: 'left', left: 'right', up: 'down', down: 'up',
        'up-left': 'down-right', 'up-right': 'down-left',
        'down-left': 'up-right', 'down-right': 'up-left',
        上: '下', 下: '上', 左: '右', 右: '左'
    };

    static LEFT_DIRECTIONS = {
        right: 'up', left: 'down', up: 'left', down: 'right',
        'up-left': 'up-right', 'up-right': 'down-right',
        'down-left': 'up-left', 'down-right': 'down-left',
        上: '左', 下: '右', 左: '下', 右: '上'
    };

    static RIGHT_DIRECTIONS = {
        right: 'down', left: 'up', up: 'right', down: 'left',
        'up-left': 'down-left', 'up-right': 'up-left',
        'down-left': 'down-right', 'down-right': 'up-right',
        上: '右', 下: '左', 左: '上', 右: '下'
    };

    static PERPENDICULAR_OFFSETS = {
        up: [{ row: 0, col: -1 }, { row: 0, col: 1 }],
        down: [{ row: 0, col: -1 }, { row: 0, col: 1 }],
        left: [{ row: -1, col: 0 }, { row: 1, col: 0 }],
        right: [{ row: -1, col: 0 }, { row: 1, col: 0 }],
        'up-left': [{ row: 1, col: -1 }, { row: -1, col: 1 }],
        'up-right': [{ row: 1, col: 1 }, { row: -1, col: -1 }],
        'down-left': [{ row: -1, col: -1 }, { row: 1, col: 1 }],
        'down-right': [{ row: -1, col: 1 }, { row: 1, col: -1 }],
        上: [{ row: 0, col: -1 }, { row: 0, col: 1 }],
        下: [{ row: 0, col: -1 }, { row: 0, col: 1 }],
        左: [{ row: -1, col: 0 }, { row: 1, col: 0 }],
        右: [{ row: -1, col: 0 }, { row: 1, col: 0 }]
    };

    /** 朝向 → 旋转角度（度）。斜向在此统一为 45° 步进 */
    static DIRECTION_DEGREES = {
        right: 0, 'down-right': 45, down: 90, 'down-left': 135,
        left: 180, 'up-left': 225, up: 270, 'up-right': 315,
        右: 0, 下: 90, 左: 180, 上: 270
    };

    getDirectionOffset(direction) {
        return UnitManager.DIRECTION_VECTORS[direction] || UnitManager.DIRECTION_VECTORS.right;
    }

    /** 朝向 → {x,y} 单位向量（渲染旋转用） */
    getDirectionVector(direction) {
        const offset = this.getDirectionOffset(direction);
        return { x: offset.col, y: offset.row };
    }

    /** 朝向 → 旋转角度（度） */
    getDirectionRotation(direction) {
        const deg = UnitManager.DIRECTION_DEGREES[direction];
        return deg === undefined ? 0 : deg;
    }

    getOppositeDirection(direction) {
        return UnitManager.OPPOSITE_DIRECTIONS[direction] || 'right';
    }

    getLeftDirection(direction) {
        return UnitManager.LEFT_DIRECTIONS[direction] || 'up';
    }

    getRightDirection(direction) {
        return UnitManager.RIGHT_DIRECTIONS[direction] || 'down';
    }

    getPerpendicularOffsets(direction) {
        return UnitManager.PERPENDICULAR_OFFSETS[direction] || [];
    }
    
    isValidTarget(piece, targetPiece) {
        if (!targetPiece) return false;
        if (targetPiece.isDead) return false;
        if (targetPiece.health !== undefined && targetPiece.health <= 0) return false;
        return true;
    }
    
    isValidEnemyTarget(piece, targetPiece) {
        if (!this.isValidTarget(piece, targetPiece)) return false;
        if (targetPiece.player === piece.player) return false;
        return true;
    }
    
    isValidFriendlyTarget(piece, targetPiece) {
        if (!this.isValidTarget(piece, targetPiece)) return false;
        if (targetPiece.player !== piece.player) return false;
        return true;
    }
    
    /* 旧的分方向表已删除（现在由上方静态表统一提供） */

    
    /* ═══════════ 攻击指示器（统一实现） ═══════════
     * 历史遗留：15 个兵种各自重写 showAttackIndicators（合计 800+ 行），
     * 且 clearAttackIndicators 用全局 querySelectorAll 按类名清理 —— 会清掉别的
     * 兵种（例如弓骑与弓箭手共用 .archer-attack-indicator）的指示器。
     * 现在统一为：子类只负责算出格子列表，渲染/清理由基类按实例跟踪。
     */
    getPieceElement(piece) {
        const layer = document.getElementById('pieces-layer');
        if (!layer || !piece) return null;
        return layer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
    }

    /** 指示器默认外观（子类可覆盖） */
    indicatorSpec() {
        return {
            className: 'attack-indicator',
            mode: 'cell',
            baseStyle: {
                left: '0', top: '0', width: '100%', height: '100%',
                border: '2px solid #ff0000',
                backgroundColor: 'rgba(255, 0, 0, 0.3)',
                borderRadius: '4px',
                zIndex: '5'
            }
        };
    }

    /**
     * 渲染一组格子指示器（唯一入口）。
     * @param {Array<{row:number, col:number, style?:Object}>} cells
     * @param {{className?:string, mode?:'cell'|'absolute', baseStyle?:Object, cellSize?:number, gap?:number}} [spec]
     * @returns {number} 实际创建的指示器数量
     */
    showRangeCells(cells, spec = {}) {
        if (!spec.append) this.clearOwnIndicators();
        // baseStyle 深合并：只传配色（如 mage/healer 只给 border/background）的子类也必须继承
        // 默认几何 left/top 0 + 100%×100%，否则绝对定位在 flex 居中的 .cell 里会缩成 4×4 的
        // 静态位置小点（实测 mage/healer 曾偏 14px、宽高仅 4px）。
        const defaultSpec = this.indicatorSpec();
        const cfg = Object.assign({}, defaultSpec, spec);
        cfg.baseStyle = Object.assign({}, defaultSpec.baseStyle || {}, spec.baseStyle || {});
        const gridCfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG.GRID) || {};
        const cellSize = cfg.cellSize || gridCfg.CELL_SIZE || 30;
        const gap = cfg.gap != null ? cfg.gap : (gridCfg.GAP != null ? gridCfg.GAP : 1);
        const pitch = cellSize + gap;
        const layer = cfg.mode === 'absolute' ? document.getElementById('map-container') : null;
        const seen = new Set();
        let created = 0;

        for (const cell of cells || []) {
            if (!cell || cell.row == null || cell.col == null) continue;
            const row = cell.row;
            const col = cell.col;
            if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) continue;
            const key = `${row},${col}`;
            if (seen.has(key)) continue;
            seen.add(key);

            const indicator = document.createElement('div');
            indicator.className = cfg.className;
            indicator.dataset.row = row;
            indicator.dataset.col = col;
            indicator.style.position = 'absolute';
            indicator.style.pointerEvents = 'none';
            Object.assign(indicator.style, cfg.baseStyle || {}, cell.style || {});

            if (cfg.mode === 'absolute') {
                if (!layer) continue;
                // 绝对层以 map-container 为坐标原点，与 .grid 的 cell 起点完全一致（不再 +2 边框补偿）
                indicator.style.left = `${col * pitch}px`;
                indicator.style.top = `${row * pitch}px`;
                indicator.style.width = `${pitch}px`;
                indicator.style.height = `${pitch}px`;
                layer.appendChild(indicator);
            } else {
                const cellElement = this.game.getCellElement(row, col);
                if (!cellElement) continue;
                cellElement.appendChild(indicator);
            }
            this.attackIndicators.push(indicator);
            created++;
        }
        return created;
    }

    /** 只清理本实例创建的指示器 */
    clearOwnIndicators() {
        for (const indicator of this.attackIndicators) {
            if (indicator && indicator.parentNode) indicator.parentNode.removeChild(indicator);
        }
        this.attackIndicators.length = 0;
    }

    /** 兼容旧名 */
    clearAttackIndicators() {
        this.clearOwnIndicators();
    }

    /** 默认实现：把 getAttackRange 的结果画成指示器（子类通常只需要 getAttackRange） */
    showAttackIndicators(pieceOrPieces) {
        const pieces = Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces];
        const cells = [];
        for (const piece of pieces) {
            if (!piece) continue;
            const range = this.getAttackRange(piece);
            if (range && range.length) cells.push(...range);
        }
        return this.showRangeCells(cells);
    }

    /** 多选时逐个叠加显示（不清除已有指示器）；子类有特殊逻辑可覆盖 */
    showAttackIndicatorsWithoutClear(piece) {
        const range = piece ? this.getAttackRange(piece) : [];
        return this.showRangeCells(range || [], { append: true });
    }

    /** 该格有敌人 → 红色；空/友军 → 橙色（骑士系指示器配色） */
    targetCellStyle(piece, target) {
        if (target && !target.isDead && target.player !== piece.player) {
            return { backgroundColor: 'rgba(255, 0, 0, 0.4)', border: '2px solid #ff0000' };
        }
        return { backgroundColor: 'rgba(255, 165, 0, 0.3)', border: '2px solid #ffa500' };
    }

    /**
     * 「直冲 + 两翼」指示器（骑士/骑士学徒共用；原先两份各 100 行的重复实现）
     * @param {Object} piece
     * @param {string} direction
     * @param {{maxRange?:number, includeSide?:boolean, append?:boolean, className?:string}} [opts]
     */
    showConeIndicators(piece, direction, opts = {}) {
        if (!piece) return 0;
        const { maxRange = 3, includeSide = true, append = false,
            className = 'attack-indicator knight-attack-indicator' } = opts;
        const offset = this.getDirectionOffset(direction);
        const cells = [];

        for (let i = 1; i <= maxRange; i++) {
            const row = piece.row + offset.row * i;
            const col = piece.col + offset.col * i;
            if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) break;
            const target = this.game.grid[row] && this.game.grid[row][col];
            cells.push({ row, col, style: this.targetCellStyle(piece, target) });
        }

        if (includeSide) {
            const firstRow = piece.row + offset.row;
            const firstCol = piece.col + offset.col;
            for (const perpendicular of this.getPerpendicularOffsets(direction)) {
                const row = firstRow + perpendicular.row;
                const col = firstCol + perpendicular.col;
                if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) continue;
                const target = this.game.grid[row] && this.game.grid[row][col];
                cells.push({ row, col, style: this.targetCellStyle(piece, target) });
            }
        }

        return this.showRangeCells(cells, {
            className,
            append,
            baseStyle: { left: '0', top: '0', width: '100%', height: '100%', borderRadius: '3px' }
        });
    }
    
    getAttackRange(piece) {
        return [];
    }
    
    isPositionInAttackRange(piece, row, col) {
        const attackRange = this.getAttackRange(piece);
        return attackRange.some(target => target.row === row && target.col === col);
    }
    
    /**
     * 发出攻击到格子 — 统一委托给 AttackManager.executeAttack
     * 保持与原返值格式一致 {totalDamage, hits, killedUnits, damagedShields}
     */
    emitAttackToCells(attacker, targetCells, attackConfig = {}) {
        console.log(`=== 发出攻击到格子 ===`);
        console.log(`攻击者: ${attacker.type} at (${attacker.row}, ${attacker.col})`);
        console.log(`目标格子数量: ${targetCells.length}`);
        
        if (!targetCells || targetCells.length === 0) {
            console.log('无目标格子，攻击取消');
            return { totalDamage: 0, hits: [], killedUnits: [] };
        }
        
        // ★ 统一委托给 AttackManager
        if (this.game.attackManager) {
            const result = this.game.attackManager.executeAttack(attacker, targetCells, attackConfig);
            console.log(`[AttackManager] 总伤害: ${result.totalDamage}, 击杀: ${result.killedUnits.length}`);
            return result;
        }
        
        // ── 降级路径 ──
        const {
            baseDamage = attacker.attackPower || 6,
            damageType = 'normal',
            isRangedAttack = false,
            armorPenetration = 0,
            skipArmor = false,
            showVisualEffect = true,
            onBeforeHit = null,
            onAfterHit = null
        } = attackConfig;
        
        const results = {
            totalDamage: 0,
            hits: [],
            killedUnits: [],
            damagedShields: []
        };
        
        for (const cell of targetCells) {
            const row = cell.row || cell[0];
            const col = cell.col || cell[1];
            
            if (row === undefined || col === undefined) continue;
            if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) {
                console.log(`格子(${row}, ${col})超出边界，跳过`);
                continue;
            }
            
            const hitResult = this.processCellAttack(row, col, {
                attacker, baseDamage, damageType, isRangedAttack,
                armorPenetration, skipArmor, showVisualEffect,
                onBeforeHit, onAfterHit
            });
            
            results.hits.push(hitResult);
            results.totalDamage += (hitResult.damage || 0);
            if (hitResult.killed) results.killedUnits.push(hitResult.entity);
            if (hitResult.shieldDamaged) results.damagedShields.push(hitResult.shieldInfo);
        }
        
        console.log(`=== 攻击完成 ===`);
        console.log(`总伤害: ${results.totalDamage}, 命中数: ${results.hits.length}, 击杀数: ${results.killedUnits.length}`);
        return results;
    }
    
    /**
     * 处理格子攻击 (fallback 路径，当 AttackManager 不可用时)
     */
    processCellAttack(row, col, attackInfo) {
        // 优先走 AttackManager
        if (this.game.attackManager) {
            const v = this.game.attackManager._validateTarget(row, col, attackInfo.attacker.player, attackInfo.attacker);
            if (!v.valid) {
                return { row, col, entity: null, entityType: null, damage: 0, killed: false, blocked: true, reason: v.reason };
            }
            const result = this.game.attackManager._processUnitHit(
                v.entity, attackInfo.attacker, attackInfo.baseDamage, attackInfo.attacker.player, attackInfo
            );
            result.row = row;
            result.col = col;
            return result;
        }
        
        console.log(`处理格子攻击: (${row}, ${col})`);
        
        const result = {
            row, col,
            entity: null, entityType: null,
            damage: 0, killed: false,
            shieldDamaged: false, shieldInfo: null,
            blocked: false
        };
        
        const { attacker, showVisualEffect } = attackInfo;
        
        const piece = this.game.grid[row][col];
        const base = this.game.structureManager.getLocationBase(row, col);
        const trainingCamp = this.game.structureManager.getTrainingCampAt(row, col);
        
        if (attackInfo.onBeforeHit) {
            const shouldContinue = attackInfo.onBeforeHit(row, col, { piece, base, trainingCamp }, result);
            if (shouldContinue === false) {
                result.blocked = true;
                return result;
            }
        }
        
        // grid 中无死亡单位，piece 存在即存活
        if (piece) {
            result.entityType = 'unit';
            result.entity = piece;
            
            const damageResult = this.applyDamageToUnit(piece, attackInfo);
            result.damage = damageResult.actualDamage;
            result.killed = damageResult.killed;
            
            // 伤害数字由 applyDamageToUnit → applyDamage → showDamageEffect 负责，这里不再重复
            
            if (damageResult.shieldDamaged) {
                result.shieldDamaged = true;
                result.shieldInfo = damageResult.shieldInfo;
            }
        } else if (base && base.player !== attacker.player) {
            result.entityType = 'base';
            result.entity = base;
            
            const enemyPlayer = attacker.player === 1 ? 2 : 1;
            this.game.damageBase(enemyPlayer, attackInfo.baseDamage);
            result.damage = attackInfo.baseDamage;
            
            if (showVisualEffect) {
                this.game.mouseHandler.showDamageNumber(row, col, result.damage);
            }
        } else if (trainingCamp && trainingCamp.player !== attacker.player) {
            result.entityType = 'trainingCamp';
            result.entity = trainingCamp;
            
            this.game.structureManager.damageTrainingCamp(trainingCamp.id, attackInfo.baseDamage);
            result.damage = attackInfo.baseDamage;
            
            if (showVisualEffect) {
                this.game.mouseHandler.showDamageNumber(row, col, result.damage);
            }
        } else {
            console.log(`格子(${row}, ${col})无有效目标`);
            
            if (this.game.battleManager) {
                const shieldBearer = this.game.battleManager.checkShieldProtectionAtPosition(row, col, attacker);
                if (shieldBearer && shieldBearer.player !== attacker.player) {
                    result.entityType = 'shield';
                    result.entity = shieldBearer;
                    
                    const shieldResult = this.game.battleManager.attackShieldAtPosition(
                        shieldBearer.row, shieldBearer.col, attackInfo.baseDamage, attacker
                    );
                    result.damage = shieldResult.shieldDamage;
                    result.shieldDamaged = shieldResult.shieldDamage > 0;
                    result.shieldInfo = {
                        bearer: shieldBearer,
                        damage: shieldResult.shieldDamage,
                        destroyed: shieldResult.shieldDestroyed
                    };
                    
                    if (shieldResult.shieldDestroyed) {
                        this.game.shieldBearerManager.updateShieldVisual(shieldBearer);
                    }
                }
            }
        }
        
        if (attackInfo.onAfterHit) {
            attackInfo.onAfterHit(row, col, result);
        }
        
        return result;
    }
    
    applyDamageToUnit(targetPiece, attackInfo) {
        const { attacker, baseDamage, isRangedAttack, armorPenetration, skipArmor } = attackInfo;
        
        let finalPenetration = armorPenetration || 0;
        
        if (this.game.gridManager && attacker.height !== undefined && targetPiece.height !== undefined) {
            const heightDiff = attacker.height - targetPiece.height;
            if (heightDiff > 0) {
                finalPenetration += heightDiff;
            }
        }
        
        let actualDamage = this.applyDamage(targetPiece, baseDamage, attacker, {
            isRangedAttack: isRangedAttack,
            armorPenetration: finalPenetration,
            skipArmor: skipArmor,
            targetRow: targetPiece.row,
            targetCol: targetPiece.col
        });
        
        const result = {
            actualDamage,
            killed: false,
            shieldDamaged: false,
            shieldInfo: null
        };
        
        if (actualDamage > 0) {
            // applyDamage 内部已经播过受击动画并画过一次数字
            this.updatePieceHealthBar(targetPiece);
            this.game.updateUnitInfo(targetPiece);
            
            if (targetPiece.health <= 0) {
                this.game.handleUnitDeath(targetPiece);
                result.killed = true;
            }
        }
        
        const shieldBearer = this.game.battleManager.checkShieldProtectionAtPosition(
            targetPiece.row, targetPiece.col, attacker
        );
        
        if (shieldBearer) {
            const shieldResult = this.game.battleManager.attackShieldAtPosition(
                shieldBearer.row, shieldBearer.col, baseDamage, attacker
            );
            
            if (shieldResult.shieldDamage > 0) {
                result.shieldDamaged = true;
                result.shieldInfo = {
                    bearer: shieldBearer,
                    damage: shieldResult.shieldDamage,
                    destroyed: shieldResult.shieldDestroyed
                };
                
                this.game.mouseHandler.showDamageNumber(
                    shieldBearer.row, shieldBearer.col,
                    `盾-${shieldResult.shieldDamage}`,
                    false, '#ffaa00'
                );
                
                if (shieldResult.shieldDestroyed) {
                    this.game.shieldBearerManager.updateShieldVisual(shieldBearer);
                }
            }
        }
        
        return result;
    }

    /**
     * 空格空放攻击（目标格上没有单位，只播动画）
     * 各兵种若只是「范围内 → 播动画」，用本实现即可，无需各自重写。
     */
    executeEmptyAttack(piece, targetRow, targetCol) {
        const attackRange = this.getAttackRange(piece);
        if (!attackRange.some(t => t.row === targetRow && t.col === targetCol)) return false;
        this.playAttackAnimation(piece);
        return true;
    }
    
    /* ═══════════ 空格攻击（统一入口） ═══════════
     * 历史遗留：archer / healer / mage / cavalry 各写一份几乎相同的 handleSpaceKey。
     * 现在基类负责「取选中单位 → 归属/已用/眩晕检查 → 取目标 → 执行」，子类只覆盖钩子。
     */
    /** 取当前选中单位（兼容 {row,col} 与单位对象；支持事件携带） */
    getSelectedPiece(eventData) {
        let selected = (eventData && eventData.selectedPiece) || this.game.selectedPiece;
        if (!selected) return null;
        if (selected.type) return selected;
        const rowData = this.game.grid[selected.row];
        return (rowData && rowData[selected.col]) || null;
    }

    /** 子类可追加的状态检查（冷却、行动点等） */
    canUseSpace(piece) {
        return true;
    }

    /** 默认拦截：非本兵种 / 非当前玩家 / 本回合已用 / 眩晕 / 子类条件 */
    canHandleSpace(piece) {
        const unitType = this.constructor.UNIT_TYPE;
        if (unitType && piece.type !== unitType) return false;
        if (piece.player !== this.game.playerManager.currentPlayerId) return false;
        if (this.isUsed(piece)) return false;
        if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
        return this.canUseSpace(piece);
    }

    /** 默认目标集合 */
    getSpaceTargets(piece) {
        return this.getAttackRange(piece);
    }

    /** 默认行为：打第一个射程内目标 */
    executeSpace(piece) {
        const targets = this.getSpaceTargets(piece);
        if (!targets || targets.length === 0) return false;
        this.executeAttack(piece, targets[0]);
        return true;
    }

    handleSpaceKey(eventData) {
        const piece = this.getSelectedPiece(eventData);
        if (!piece || !this.canHandleSpace(piece)) return false;
        return this.executeSpace(piece);
    }

    /* ═══════════ 本回合已行动标记辅助 ═══════════
     * 历史遗留：键名混用 "row,col" / 人名 / id，单位移动或被投掷后会误判。
     * 统一用 piece.id（读档后 id 稳定）。
     */
    markUsed(piece) {
        if (piece && piece.id) this.usedThisTurn.add(piece.id);
    }

    isUsed(piece) {
        return !!(piece && piece.id && this.usedThisTurn.has(piece.id));
    }

    /** 兼容旧签名：可传单位对象或键 */
    canAttack(pieceOrKey) {
        const key = (pieceOrKey && typeof pieceOrKey === 'object') ? pieceOrKey.id : pieceOrKey;
        return !this.usedThisTurn.has(key);
    }

    /* ═══════════ 攻击动画（数据驱动） ═══════════
     * 子类只声明配置，不再各写一份 playAttackAnimation：
     *   static ATTACK_FX = { selector: '.axe-overlay', transform: 'rotate(60deg)',
     *                        restore: 'rotate(0deg)', transition: '...', duration: 150, flash: false }
     *   static ATTACK_FRAMES = { selector: '.bow-flash', frames: [...], frameMs: 100, restore: '...' }
     */
    playOverlayPulse(piece, fx) {
        const pieceElement = this.getPieceElement(piece);
        if (!pieceElement) return;
        if (fx.flash) {
            pieceElement.classList.add('attack-flash');
            setTimeout(() => pieceElement.classList.remove('attack-flash'), 300);
        }
        const overlay = pieceElement.querySelector(fx.selector);
        if (!overlay) return;
        if (fx.transition) overlay.style.transition = fx.transition;
        overlay.style.transform = fx.transform;
        setTimeout(() => {
            if (fx.transition) overlay.style.transition = fx.transition;
            overlay.style.transform = fx.restore;
        }, fx.duration || 150);
    }

    playFrameSequence(piece, fx, onDone) {
        const pieceElement = this.getPieceElement(piece);
        const flash = pieceElement ? pieceElement.querySelector(fx.selector) : null;
        if (!flash) {
            if (onDone) onDone();
            return;
        }
        let index = 0;
        const playNext = () => {
            if (index >= fx.frames.length) {
                if (fx.restore) flash.src = fx.restore;
                if (onDone) onDone();
                return;
            }
            flash.src = fx.frames[index++];
            setTimeout(playNext, fx.frameMs || 100);
        };
        playNext();
    }

    /** 播放攻击动画（支持单件或数组；无配置时直接回调） */
    playAttackAnimation(pieceOrPieces, callback) {
        const pieces = Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces];
        const frames = this.constructor.ATTACK_FRAMES;
        const fx = this.constructor.ATTACK_FX;
        if (frames) {
            this.playFrameSequence(pieces[0], frames, callback);
            return;
        }
        if (fx) {
            for (const piece of pieces) this.playOverlayPulse(piece, fx);
            if (typeof callback === 'function') callback();
            return;
        }
        if (typeof callback === 'function') callback();
    }

    /* ═══════════ 抛射物（箭/弩箭/火球共用） ═══════════ */
    /**
     * @param {{image:string, className?:string, fromRow:number, fromCol:number,
     *          toRow:number, toCol:number, rotation?:number|string,
     *          duration?:number, onDone?:Function}} opts
     * @returns {boolean}
     */
    flyProjectile(opts) {
        const { image, className = 'arrow-projectile', fromRow, fromCol, toRow, toCol, rotation, duration, onDone } = opts;
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) {
            if (onDone) onDone();
            return false;
        }
        const gridCfg = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG.GRID) || {};
        const cellSize = gridCfg.CELL_SIZE || 30;
        const gap = gridCfg.GAP != null ? gridCfg.GAP : 1;
        const degrees = typeof rotation === 'number' ? rotation : this.getDirectionRotation(rotation || 'right');

        const projectile = document.createElement('img');
        projectile.src = image;
        projectile.className = className;
        projectile.style.position = 'absolute';
        projectile.style.zIndex = '100';
        projectile.style.pointerEvents = 'none';
        projectile.style.transformOrigin = 'center center';
        projectile.style.display = 'block';
        projectile.style.transform = `rotate(${degrees}deg)`;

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
        const finish = () => {
            if (finished) return;
            finished = true;
            for (const t of timers) clearTimeout(t);
            if (projectile.parentNode) projectile.parentNode.removeChild(projectile);
            if (onDone) onDone();
        };
        const fly = () => {
            if (finished || started) return;
            started = true;
            const width = projectile.offsetWidth || 0;
            const height = projectile.offsetHeight || 0;
            const distance = Math.abs(toRow - fromRow) + Math.abs(toCol - fromCol);
            const ms = duration || Math.min(200, distance * 20);
            const start = Date.now();
            const animate = () => {
                const progress = Math.min((Date.now() - start) / Math.max(1, ms), 1);
                projectile.style.left = `${startLeft + (endLeft - startLeft) * progress - width / 2}px`;
                projectile.style.top = `${startTop + (endTop - startTop) * progress - height / 2}px`;
                if (progress < 1) requestAnimationFrame(animate);
                else finish();
            };
            animate();
            // 后台标签页/被遮挡窗口里 rAF 可能暂停：仍要按动画时长兜底结算，避免攻击链永久卡死
            timers.push(setTimeout(finish, Math.max(120, ms + 300)));
        };
        projectile.onload = fly;
        // 图片加载失败也要走回调，否则攻击链（已扣的行动点）永远卡死
        projectile.onerror = finish;
        // 缓存图片可能不触发 onload / 加载过慢：兜底启动与最终结算
        timers.push(setTimeout(fly, 450));
        timers.push(setTimeout(finish, 2500));
        return true;
    }
    
    attack(piece, target) {
        return false;
    }
    
    /**
     * 统一伤害入口：状态门控 + 事件 + 特效/日志，伤害结算本身交给 AttackManager 唯一管线
     * （历史遗留：这里曾自带一份「临时生命 → 护甲」结算，与 attack_manager 顺序相反；
     *  魔法抗性/非致命限制/贪婪/火焰在此处和管线里各做一次 → 双重结算，现已收敛）
     */
    applyDamage(targetPiece, baseDamage, attacker = null, options = {}) {
        if (!targetPiece || baseDamage <= 0) return 0;
        
        const {
            isRangedAttack = false,
            skipArmor = false,
            skipArmorPenetration = false,
            armorPenetration = 0,
            showDamageEffect = true,
            targetRow = null,
            targetCol = null
        } = options;
        
        // 状态门控（眩晕/傲慢/嫉妒/暴食/愤怒）；攻击管线内部还会兜底一次（均为纯判断）
        if (attacker && this.game.statusManager) {
            const sm = this.game.statusManager;
            if (sm.isStunned(attacker)) return 0;
            if (!sm.canAttackTarget(attacker, targetPiece)) return 0;
            if (!sm.canDealDamageToTarget(attacker, targetPiece)) return 0;
            if (!sm.canDealDamage(attacker)) return 0;
            if (!sm.checkAngryAttack(attacker, targetPiece, baseDamage)) return 0;
        }
        
        const beforeDamageData = {
            targetPiece,
            baseDamage,
            attacker,
            options,
            cancelled: false
        };
        this.emit('beforeDamage', beforeDamageData);
        
        if (beforeDamageData.cancelled) {
            return 0;
        }
        
        const attackingPlayer = attacker ? attacker.player : this.game.playerManager.currentPlayerId;
        const actualDamage = this.game.applyDamageWithShieldProtection(
            targetPiece, baseDamage, attackingPlayer, attacker,
            isRangedAttack, skipArmor, skipArmorPenetration, armorPenetration
        );
        
        if (showDamageEffect && actualDamage > 0 && this.game.mouseHandler) {
            const displayRow = targetRow !== null ? targetRow : targetPiece.row;
            const displayCol = targetCol !== null ? targetCol : targetPiece.col;
            // showDamageEffect 内部会画一次伤害数字；不要再额外调用 showDamageNumber
            this.game.mouseHandler.showDamageEffect(displayRow, displayCol, actualDamage);
        }
        
        this.emit('afterDamage', {
            targetPiece,
            baseDamage,
            actualDamage,
            attacker,
            options
        });
        
        // 火焰灼烧、贪婪破甲、非致命限制、魔法抗性都在 AttackManager._applyDamageToPiece 内处理
        if (targetPiece.health <= 0) {
            this.emit('onKill', {
                targetPiece,
                attacker,
                damage: actualDamage
            });
            
            this.emit('piece:death', {
                piece: targetPiece,
                attacker,
                damage: actualDamage,
                row: targetPiece.row,
                col: targetPiece.col,
                player: targetPiece.player,
                type: targetPiece.type
            });
            
            if (attacker && this.game.statusManager) {
                this.game.statusManager.onKill(attacker, targetPiece);
            }
        }
        
        return actualDamage;
    }
    
    removeArmorStyle(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        if (!piecesLayer) return;
        
        const els = piecesLayer.querySelectorAll(`.piece[data-row="${piece.row}"][data-col="${piece.col}"]`);
        els.forEach(el => el.classList.remove('armored'));
    }
    
    updatePieceHealthBar(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        if (!piecesLayer) return;
        
        const pieceElements = piecesLayer.querySelectorAll(`.piece[data-row="${piece.row}"][data-col="${piece.col}"]`);
        pieceElements.forEach(el => {
            this.game.updateHealthBar(el, piece);
        });
    }
}
