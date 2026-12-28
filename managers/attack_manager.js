/**
 * AttackManager — 统一攻击管理器
 *
 * 设计目的：
 * 合并原本的 emitAttackToCells（单位管理器路径）和 formation.js.executeAttack（阵型路径）
 * 为两条路径提供统一的伤害计算、特效显示、死亡处理管线。
 *
 * 所有外部攻击调用应经过 executeAttack (单个/批量) 或 executeFormationAttack (阵型)。
 *
 * 守卫一致性（与 processCellAttack / formation.js 对齐）：
 *   ✓ 目标存在且存活 (!isDead && health > 0)
 *   ✓ 目标是敌方 (player !== attackingPlayer)
 *   ✓ 未超出本回合该格伤害上限 (formation cap 10)
 *   ✓ 未被相同的 attackKey 在本回合重复攻击 (hasAttacked)
 */
class AttackManager {
    constructor(game) {
        this.game = game;

        /** 统一攻击记录: Set<"attackingPlayer-attackKey-targetRow-targetCol"> */
        this._attackRecords = new Set();

        /** 单格本回合已受伤害: Map<"player-row-col", totalDamage> */
        this._targetDamageThisTurn = new Map();
    }

    // ════════════════════════════════════════════
    //  对外核心接口
    // ════════════════════════════════════════════

    /**
     * 统一执行攻击（替换各单位管理器的 emitAttackToCells）
     *
     * @param {Object} attacker           - 攻击者单位
     * @param {Array<{row:number,col:number,piece?:Object}>} targetCells - 目标格子列表
     * @param {Object} [config={}]
     * @param {number}   config.baseDamage         - 基础伤害，默认 attacker.attackPower || 6
     * @param {string}   config.damageType         - 'normal'|'ranged'|'piercing'|'siege'
     * @param {boolean}  config.isRangedAttack     - 是否远程
     * @param {number}   config.armorPenetration   - 护甲穿透值
     * @param {boolean}  config.skipArmor          - 跳过护甲计算
     * @param {boolean}  config.axeWarriorAttack   - 斧兵攻击标记（破盾额外伤害）
     * @param {boolean}  config.skipArmorPenetration - 跳过护甲穿透
     * @param {boolean}  config.showVisualEffect   - 是否显示特效，默认 true
     * @param {Function} [config.onBeforeHit]      - 命中前回调，返回 false 可跳过
     * @param {Function} [config.onAfterHit]       - 命中后回调
     * @returns {{totalDamage:number, hits:Array, killedUnits:Array, damagedShields:Array}}
     */
    executeAttack(attacker, targetCells, config = {}) {
        const {
            baseDamage = attacker.attackPower || 6,
            damageType = 'normal',
            isRangedAttack = false,
            armorPenetration = 0,
            skipArmor = false,
            skipArmorPenetration = false,
            showVisualEffect = true,
            onBeforeHit = null,
            onAfterHit = null
        } = config;

        const results = {
            totalDamage: 0,
            hits: [],
            killedUnits: [],
            damagedShields: []
        };

        const attackKey = this._makeAttackKey(attacker, targetCells);
        const attackingPlayer = attacker.player;
        // 同一实体在多格目标列表中只结算一次：多格敌人的多个占格命中不得重复扣血。
        const hitEntities = new Set();

        for (const cell of targetCells) {
            const row = cell.row !== undefined ? cell.row : cell[0];
            let col = cell.col !== undefined ? cell.col : cell[1];
            
            // 滚动地图模式下列包装
            if (this.game.scrollingMap) col = this.game.ncol(col);

            if (row < 0 || row >= this.game.gridSizeY ||
                col < 0 || col >= this.game.gridSizeX) continue;

            // ── 守卫：验证目标 ──
            const validation = this._validateTarget(row, col, attackingPlayer, attacker);
            if (!validation.valid) {
                results.hits.push({
                    row, col, entity: null, entityType: null,
                    damage: 0, killed: false, blocked: true, reason: validation.reason
                });
                continue;
            }
            // 斗将：双方仅可彼此造成/承受伤害。第三方（或无来源）直接攻击绑定单位时整格无效，
            // 不能扣血/护甲/盾，也不能附加火焰、眩晕、冲击等派生状态。
            if (validation.entityType === 'unit' && this.game.persistentEffectManager &&
                !this.game.persistentEffectManager.canDamage(attacker, validation.entity)) {
                results.hits.push({ row, col, entity: null, entityType: null, damage: 0, killed: false, blocked: true, reason: 'duel_bound' });
                continue;
            }
            const hitEntityId = validation.entity && validation.entity.id != null ? String(validation.entity.id) : '';
            if (hitEntityId && hitEntities.has(hitEntityId)) {
                results.hits.push({ row, col, entity: validation.entity, entityType: validation.entityType, damage: 0, killed: false, blocked: true, reason: 'duplicate_cell' });
                continue;
            }
            if (hitEntityId) hitEntities.add(hitEntityId);

            // ── 命中前回调 ──
            if (onBeforeHit) {
                const shouldContinue = onBeforeHit(row, col, validation, results);
                if (shouldContinue === false) {
                    results.hits.push({
                        row, col,
                        entity: validation.entity,
                        entityType: validation.entityType,
                        damage: 0, killed: false, blocked: true
                    });
                    continue;
                }
            }

            // ── 本次命中结果 ──
            let hitResult;

            if (validation.entityType === 'unit') {
                hitResult = this._processUnitHit(
                    validation.entity, attacker, baseDamage, attackingPlayer, {
                        damageType, isRangedAttack, armorPenetration,
                        skipArmor, skipArmorPenetration, showVisualEffect,
                        axeWarriorAttack: config.axeWarriorAttack || false
                    }
                );
            } else if (validation.entityType === 'base') {
                hitResult = this._processBaseHit(validation.entity, attacker, baseDamage, row, col);
            } else if (validation.entityType === 'trainingCamp') {
                hitResult = this._processTrainingCampHit(validation.entity, attacker, baseDamage, row, col);
            } else if (validation.entityType === 'shield') {
                hitResult = this._processShieldHit(validation.entity, attacker, baseDamage,
                    config.axeWarriorAttack || false, showVisualEffect);
            } else if (validation.entityType === 'structure') {
                hitResult = this._processStructureHit(validation.entity, attacker, baseDamage, row, col, {
                    isRangedAttack, showVisualEffect, armorPenetration: (config && config.armorPenetration) || 0
                });
            } else {
                hitResult = { entity: null, entityType: null, damage: 0, killed: false, shieldDamaged: false };
            }

            hitResult.row = row;
            hitResult.col = col;
            // 盾牌保护空格被命中（无单位目标）：与单位命中一样发 attack 事件/意图，
            // 服务端才能重放「只打盾」的攻击并即时同步盾血/破盾。
            if (validation.entityType === 'shield') {
                this._broadcastShieldHit(hitResult, attacker, row, col);
            }
            results.hits.push(hitResult);
            results.totalDamage += (hitResult.damage || 0);
            // 盾牌破碎不是单位死亡：不把盾兵本体塞进 killedUnits（否则击杀统计/死亡处理会误判）
            if (hitResult.killed && hitResult.entityType !== 'shield' && hitResult.entityType !== 'structure') results.killedUnits.push(hitResult.entity);
            if (hitResult.shieldDamaged) results.damagedShields.push(hitResult.shieldInfo);

            // ── 记录本回合攻击 ──
            this._recordTargetDamage(attackingPlayer, row, col, hitResult.damage || 0);
            this.recordAttack(attackingPlayer, attackKey, row, col);

            // ── 命中后回调 ──
            if (onAfterHit) onAfterHit(row, col, hitResult);
        }

        // 本地调试音频：只通知 AudioDebug（非开发者/无 AudioDebug/权威服务端自动 no-op）。
        try {
            if (typeof wpAudioCue === 'function' && results.hits.some(h => h && !h.blocked)) {
                const at = attacker && attacker.type;
                if (isRangedAttack && at === 'ballista') wpAudioCue('ballista_pierce');
                else if (isRangedAttack && (at === 'archer' || at === 'crossbowman' || at === 'cavalry')) wpAudioCue('arrow_hit');
                else if (!isRangedAttack && at !== 'mage' && at !== 'healer') wpAudioCue('melee_hit');
            }
        } catch (_) {}

        return results;
    }

    /**
     * 执行阵型攻击（替换 formation.js 的 executeAttack）
     *
     * @param {string} attackType    - 'traditional' | 'wedge'
     * @param {Object} formationData - 阵型数据，含 attackPositions / attackKey / attackPower
     * @param {number} attackingPlayer
     */
    /** 体系适用的单位类型（剑兵/战斧兵/长矛兵 → 标记 ONE） */
    static ELIGIBLE_TYPES = new Set(['sword_warrior', 'axe_warrior', 'spearman']);

    /** 判断阵型是否适用新标记体系 */
    _isEligibleFormation(attackPositions, attackingPlayer) {
        for (const pos of attackPositions) {
            const p = this.game.grid[pos.row]?.[pos.col];
            if (p && p.player === attackingPlayer && AttackManager.ELIGIBLE_TYPES.has(p.type)) {
                return true;
            }
        }
        return false;
    }

    executeFormationAttack(attackType, formationData, attackingPlayer) {
        const {
            attackKey,
            attackPositions,
            attackPower = 8,
            formationType = null
        } = formationData;

        const isEligible = this._isEligibleFormation(attackPositions, attackingPlayer);

        // ▸ 调试（仅体系适用单位显示）
        if (isEligible) {
            const preStatus = attackPositions
                .map(pos => {
                    const p = this.game.grid[pos.row]?.[pos.col];
                    if (!p || p.player !== attackingPlayer) return null;
                    const marked = this.game.playerManager.hasUnitAttacked(p.id);
                    return `${p.name || p.type || p.id}${marked ? '✓' : '○'}`;
                })
                .filter(Boolean)
                .join(', ');
            const preSel = this.game.selectedPiece
                ? ` (选中:${this.game.selectedPiece.name || this.game.selectedPiece.type || this.game.selectedPiece.id})`
                : ' (未选中)';
            console.log(`[AttackManager] 阵型攻击启动 ${attackType} | ${preStatus}${preSel}`);
        }

        // 检查：如果阵型中所有单位都已攻击过 → 跳过
        let allMarked = true;
        let anyUnitExists = false;
        for (const pos of attackPositions) {
            const p = this.game.grid[pos.row]?.[pos.col];
            if (p && p.player === attackingPlayer) {
                anyUnitExists = true;
                if (!this.game.playerManager.hasUnitAttacked(p.id)) {
                    allMarked = false;
                }
            }
        }
        if (anyUnitExists && allMarked) {
            console.log(`[AttackManager] 阵型攻击跳过 → 所有单位均已标记`);
            return false; // 所有单位都已攻击过 → 跳过
        }

        // 检查健壮民夫绑定攻击
        if (attackType === 'traditional') {
            const strongCivilianKey = `strong_civilian-${attackKey}`;
            if (this.game.playerManager.hasUsedStrongCivilianAttack(strongCivilianKey)) {
                return false;
            }
        }

        // ★ 多格单位去重：同一 piece 只处理一次
        const processedPieces = new Set();
        let anyTargetHandled = false;
        // 阵型攻击格常是空中心/2x2 的一角：从成员中找攻击者代表，供盾牌方向判定与冲击使用
        const attacker = this._findFormationAttacker(attackPositions, attackingPlayer)
            || (attackPositions[0] ? this.game.grid[attackPositions[0].row]?.[attackPositions[0].col] : null);
        const duelFx = this.game.persistentEffectManager;

        for (const pos of attackPositions) {
            let col = pos.col;
            if (this.game.scrollingMap) col = this.game.ncol(col);
            if (pos.row < 0 || pos.row >= this.game.gridSizeY ||
                col < 0 || col >= this.game.gridSizeX) continue;

            const targetPiece = this.game.grid[pos.row]?.[col];
            if (targetPiece) {
                // 跳过已被攻击的多格单位（象兵/床弩出现在多个 attackPositions 中）
                if (processedPieces.has(targetPiece.id)) continue;
                processedPieces.add(targetPiece.id);
                // ★ 统一守卫：必须存活、敌方
                if (targetPiece.isDead || targetPiece.health <= 0) continue;
                if (targetPiece.player === attackingPlayer) continue;
                if (duelFx && !duelFx.canDamage(attacker, targetPiece)) continue;
            }

            // 已攻击过该格？
            if (this.hasAttacked(attackingPlayer, attackKey, pos.row, pos.col)) continue;

            // 伤害上限
            const baseKey = `${attackingPlayer}-${pos.row}-${pos.col}`;
            const currentTotal = this._targetDamageThisTurn.get(baseKey) || 0;
            if (currentTotal >= 10) continue;
            const remaining = 10 - currentTotal;

            let effectiveDamage = 0;
            if (!targetPiece) {
                // 保护范围里的空格也可被攻击：命中覆盖该格的敌方盾牌，不波及无关单位
                if (!attacker || !this.game.battleManager) continue;
                const shieldTarget = typeof this.game.battleManager.getEnemyShieldBlockingAttack === 'function'
                    ? this.game.battleManager.getEnemyShieldBlockingAttack(pos.row, pos.col, attacker)
                    : this.game.battleManager.checkShieldProtectionAtPosition(pos.row, pos.col, attacker);
                if (!shieldTarget || shieldTarget.player === attackingPlayer) continue;
                if (shieldTarget.shieldMode !== 'erected' || !shieldTarget.shield) continue;
                const shieldHealth = shieldTarget.shield.health !== undefined ? shieldTarget.shield.health : shieldTarget.shield;
                if (!(shieldHealth > 0)) continue;
                if (duelFx && !duelFx.canDamage(attacker, shieldTarget)) continue;

                const shieldHit = this._processShieldHit(
                    shieldTarget, attacker, attackPower,
                    attacker.type === 'axe_warrior', true, remaining
                );
                effectiveDamage = Math.min(shieldHit.damage || 0, remaining);
                if (effectiveDamage > 0) {
                    this._recordTargetDamage(attackingPlayer, pos.row, pos.col, effectiveDamage);
                }
            } else {
                // ── 统一伤害处理 ──
                const rawDamage = this._applyDamageWithShieldProtection(
                    targetPiece, attackPower, attackingPlayer, attacker,
                    { isRangedAttack: false, skipArmor: false, extraArmorPenetration: 0 }
                );

                effectiveDamage = Math.min(rawDamage, remaining);
                if (effectiveDamage > 0) {
                    this._showDamageEffect(pos.row, pos.col, effectiveDamage);
                    this._recordTargetDamage(attackingPlayer, pos.row, pos.col, effectiveDamage);

                    // 冲击效果
                    this._applyImpactEffect(attacker, targetPiece, pos.row, pos.col, effectiveDamage);
                }
            }

            // 记录
            this.recordAttack(attackingPlayer, attackKey, pos.row, pos.col);
            anyTargetHandled = true;

            // 火焰攻击：命中即施加灼烧（不要求本次造成生命伤害；被护甲/护盾/临时生命吸收也算命中）
            if (targetPiece) this._applyFireAttackOnHit(targetPiece, attacker);

            // ★ 统一死亡处理
            if (targetPiece) this._checkAndHandleDeath(targetPiece);
        }

        // ★ 记录攻击：体系单位（剑兵/战斧兵/长矛兵）只标记 ONE 个；
        // 其他单位（民夫等）标记 ALL（旧行为）
        if (isEligible) {
            this._recordFormationUnitAttack(attackPositions, attackingPlayer, attackKey, formationData);
        } else {
            // 其他单位（民夫等）→ 标记 ALL（旧行为）
            if (!this.game.playerManager.hasUnitAttacked(`${attackingPlayer}-${attackKey}`)) {
                this.game.playerManager.recordUnitAttack(`${attackingPlayer}-${attackKey}`);
                for (const ap of attackPositions) {
                    const p = this.game.grid[ap.row]?.[ap.col];
                    if (p && p.player === attackingPlayer) {
                        this.game.playerManager.recordUnitAttack(p.id);
                    }
                }
            }
        }

        // 记录阵型编组
        this.game.playerManager.recordFormationGroup(attackKey, [...attackPositions], attackingPlayer);

        // 健壮民夫特殊记录
        if (attackType === 'traditional' && formationType === 'strong_civilian') {
            const scKey = `strong_civilian-${attackKey}`;
            this.game.playerManager.recordStrongCivilianAttack(scKey, attackingPlayer);
        }
        return anyTargetHandled;
    }

    // ════════════════════════════════════════════
    //  单元命中处理
    // ════════════════════════════════════════════

    _processUnitHit(piece, attacker, baseDamage, attackingPlayer, config) {
        // 斗将屏障必须早于骑士首击免疫/护盾/斧兵破甲/火焰与广播：被拦下的外袭不是一次命中，
        // 不消耗免疫或护盾，也不向在线权威发一个“生效攻击”意图。
        const duelFx = this.game && this.game.persistentEffectManager;
        if (duelFx && !duelFx.canDamage(attacker, piece)) {
            return { entity: null, entityType: null, damage: 0, killed: false, blocked: true, reason: 'duel_bound' };
        }
        const {
            isRangedAttack, armorPenetration,
            skipArmor, skipArmorPenetration, showVisualEffect,
            axeWarriorAttack
        } = config;

        // 额外护甲穿透 (斧兵/高度差等)
        let extraPen = armorPenetration || 0;
        if (this.game.gridManager && attacker.height !== undefined && piece.height !== undefined) {
            const heightDiff = attacker.height - piece.height;
            if (heightDiff > 0) extraPen += heightDiff;
        }

        // 骑士回合外首次受击免疫（BUG kc0d 澄清：回合外只免疫一次，不是整回合持续免疫）。
        // 关键：首次免疫命中必须发 attack intent 并被权威接受（消耗服务端免疫标记），
        // 否则服务端仍认为免疫未消耗，后续周期快照会把客户端已消耗的标记重置回 true，
        // 导致第二个不同单位攻击同一骑士时又被免疫（用户实测现象）。
        if (piece.type === 'knight') {
            const km = this.game.knightManager;
            if (km && km.hasFirstAttackImmunity(piece.id)) {
                km.consumeFirstAttackImmunity(piece.id);
                if (showVisualEffect) {
                    this._showDamageNumber(piece.row, piece.col, '免疫', { kind: 'block' });
                }
                // 免疫也算命中：火焰攻击仍应挂上灼烧（不造成伤害）并扣火焰攻击点数
                const immuneFire = this._applyFireAttackOnHit(piece, attacker);
                // 联机：免疫/0 伤害的命中同样是一次已执行的攻击，必须发 attack intent，
                // 否则服务端不会重放本次攻击（免疫标记/已攻击状态/火攻状态都可能回退）。
                this._broadcastUnitHit(piece, attacker, 0, immuneFire);
                return { entity: piece, entityType: 'unit', damage: 0, killed: false };
            }
        }

        // 盾牌保护 + 伤害结算（唯一实现；此前单位伤害与盾牌伤害各算一次，
        // 导致站在盾后/盾兵自己被同时扣血又扣盾，并弹两个数字）
        const damageResult = this._applyDamageWithShields(piece, baseDamage, attackingPlayer, attacker, {
            isRangedAttack, skipArmor, skipArmorPenetration, armorPenetration: extraPen, showVisualEffect
        });

        if (showVisualEffect) {
            const tempAbsorbed = damageResult.tempHealthDamage || 0;
            const healthDamaged = Math.max(0, damageResult.actualDamage - tempAbsorbed);
            // 盾牌吸收数字已在 _applyDamageWithShields 内显示；这里只补临时生命与真实扣血
            if (tempAbsorbed > 0) {
                this._showDamageNumber(piece.row, piece.col, tempAbsorbed, { kind: 'temp' });
            }
            this._showDamageEffect(piece.row, piece.col, healthDamaged, { showNumber: healthDamaged > 0 });
            this._updatePieceHealthBar(piece);
            this.game.updateUnitInfo(piece);
        }

        let killed = false;
        if (piece.health <= 0 && !piece.isDead) {
            this._handleDeath(piece);
            killed = true;
        }

        // 盾牌信息来自上面的统一结算；这里只保留斧兵的额外护甲伤害
        const shieldInfo = damageResult.shieldInfo;
        const shieldBlocked = !!damageResult.shieldBlocked;

        const armorDmg = this._handleAxeWarriorArmorDamage(piece, attacker, axeWarriorAttack, showVisualEffect);

        // 火焰攻击：只要命中就施加灼烧（无论伤害是否为 0 / 被护盾吸收 / 被护甲抵消）
        const fireVal = this._applyFireAttackOnHit(piece, attacker);

        // 联机：把命中结果实时同步给对手（回合结束时还会整状态同步一次兜底）。
        // 只要确实命中（造成伤害、0 伤害被护甲/盾牌/免疫吸收、命中挂状态、命中盾牌含完全格挡）
        // 就是一次已执行的攻击，都要发 attack intent；服务端据此重放，否则本地扣 AP/破盾/
        // 标记已攻击后服务端不知道，下一次快照会回滚（9g74）。
        this._broadcastUnitHit(piece, attacker, damageResult.actualDamage, fireVal, shieldInfo, shieldBlocked);

        return {
            entity: piece,
            entityType: 'unit',
            damage: damageResult.actualDamage + (armorDmg || 0),
            killed,
            shieldDamaged: !!shieldInfo,
            shieldBlocked,
            shieldInfo
        };
    }

    /** 目标被敌方盾牌挡住时的联机字段（客户端 shield 状态即时同步由 shield-online 接收端消费） */
    _shieldAttackFields(shieldBearer, shieldInfo, destroyedOverride) {
        const shield = shieldBearer && shieldBearer.shield;
        const raw = shield && typeof shield === 'object' && shield.health !== undefined
            ? shield.health
            : (typeof shield === 'number' ? shield : 0);
        const shieldHealth = shield ? Math.max(0, Number(raw) || 0) : 0;
        const destroyed = destroyedOverride !== undefined ? !!destroyedOverride
            : (!!shieldBearer && (shieldBearer.shieldMode === 'broken' || !shieldBearer.shield || shieldHealth <= 0));
        return {
            targetType: 'shield',
            shieldBearerId: shieldBearer ? shieldBearer.id : null,
            shieldBearerRow: shieldBearer ? shieldBearer.row : null,
            shieldBearerCol: shieldBearer ? shieldBearer.col : null,
            shieldDamage: shieldInfo ? (shieldInfo.damage || 0) : 0,
            shieldHealth,
            shieldMode: destroyed ? 'broken' : (shieldBearer ? (shieldBearer.shieldMode || 'erected') : 'broken'),
            shieldDestroyed: destroyed
        };
    }

    /** 联机命中事件（同时是 attack intent 来源；服务端重放时收集给对手） */
    _broadcastUnitHit(piece, attacker, actualDamage, fireVal, shieldInfo = null, shieldBlocked = false) {
        if (!this.game.isOnlineMode || !this.game.onlineSync || this.game.onlineSync._receiving) return false;
        if (this.game.aimedAttackManager && typeof this.game.aimedAttackManager.shouldSuppressBroadcast === 'function' &&
            this.game.aimedAttackManager.shouldSuppressBroadcast(attacker)) return false;
        // 注意：调用本方法即代表一次真实命中（_processUnitHit 只在通过目标校验并结算后调用）。
        // 盾牌完全格挡/护甲吸收/回合外免疫等 0 本体伤的命中同样是已执行的攻击，必须发 intent，
        // 否则本地已扣 AP/金币、盾状态/已攻击标记已变，服务端却未重放 → 快照回滚。
        if (!piece || !attacker) return false;
        const data = {
            targetId: piece.id,
            remainingHealth: Math.max(0, piece.health),
            damage: actualDamage || 0,
            armorDurability: piece.armor ? piece.armor.durability : undefined,
            attackerId: attacker.id || null,
            attackerRow: attacker.row,
            attackerCol: attacker.col,
            targetRow: piece.row,
            targetCol: piece.col
        };
        if (fireVal) data.appliedStatus = { type: 'burning', value: fireVal };
        if (shieldInfo || shieldBlocked) {
            const bearer = (shieldInfo && shieldInfo.bearer) ||
                (this.game.battleManager && typeof this.game.battleManager.checkShieldProtection === 'function'
                    ? this.game.battleManager.checkShieldProtection(piece, attacker)
                    : null);
            if (bearer) Object.assign(data, this._shieldAttackFields(bearer, shieldInfo, shieldInfo ? shieldInfo.destroyed : undefined));
        }
        this.game.onlineSync.broadcast('attack', data);
        return true;
    }

    /**
     * 命中「盾牌保护格」（该格没有单位，或目标就是盾兵本体被护盾完全吸收）时补发 attack 事件/意图。
     * 服务端重放时该事件进入 authority_events 给对手；客户端发送时 onlineSync._toIntent 转成 attack intent
     * （target = 实际被瞄准的格），服务端 _doAttack 允许盾保护空格并重放。
     */
    _broadcastShieldHit(hitResult, attacker, row, col) {
        if (!this.game.isOnlineMode || !this.game.onlineSync || this.game.onlineSync._receiving) return false;
        if (this.game.aimedAttackManager && typeof this.game.aimedAttackManager.shouldSuppressBroadcast === 'function' &&
            this.game.aimedAttackManager.shouldSuppressBroadcast(attacker)) return false;
        const bearer = hitResult && hitResult.entity;
        if (!attacker || !bearer || bearer.type !== 'shield_bearer') return false;
        const info = hitResult.shieldInfo || { bearer, damage: 0, destroyed: false };
        const data = {
            targetId: bearer.id,
            remainingHealth: Math.max(0, bearer.health),
            damage: hitResult.damage || 0,
            armorDurability: bearer.armor ? bearer.armor.durability : undefined,
            attackerId: attacker.id || null,
            attackerRow: attacker.row,
            attackerCol: attacker.col,
            targetRow: row,
            targetCol: col
        };
        Object.assign(data, this._shieldAttackFields(bearer, info, hitResult.killed));
        this.game.onlineSync.broadcast('attack', data);
        return true;
    }

    _processBaseHit(base, attacker, baseDamage, row, col) {
        const enemyPlayer = attacker.player === 1 ? 2 : 1;
        const beforeHp = Number(base && base.health) || 0;
        this.game.damageBase(enemyPlayer, baseDamage);
        const hpLoss = Math.max(0, beforeHp - (Number(base && base.health) || 0));
        if (hpLoss > 0) this.game.turnManager?.markDamage?.(null, attacker);
        // 建筑格没有棋子元素，由 showDamageEffect 退化为「只在格子上显示数字」
        this._showDamageEffect(row, col, baseDamage);
        // 在线：基地没有棋子 id，旧实现完全没有 broadcast('attack') → 客户端根本不产 attack intent，
        // 服务端从未重放这次攻击（本地扣基地血/护甲、服务端不知道；无 AP 的攻击即使发了 intent 也会被
        // _judge 判 illegal_attack）。这里与结构受击对齐：发带 targetRow/targetCol 的 attack 事件/意图。
        this._broadcastPropertyHit('base', base, attacker, row, col, hpLoss);
        return { entity: base, entityType: 'base', damage: baseDamage, killed: false };
    }

    _processTrainingCampHit(camp, attacker, baseDamage, row, col) {
        const beforeHp = Number(camp && camp.health) || 0;
        this.game.structureManager.damageTrainingCamp(camp.id, baseDamage);
        const hpLoss = Math.max(0, beforeHp - (Number(camp && camp.health) || 0));
        if (hpLoss > 0) this.game.turnManager?.markDamage?.(null, attacker);
        this._showDamageEffect(row, col, baseDamage);
        // 在线：训练营同基地，旧实现无 attack 广播 → 本地训练营掉血但服务端不重放。
        this._broadcastPropertyHit('trainingCamp', camp, attacker, row, col, hpLoss);
        return { entity: camp, entityType: 'trainingCamp', damage: baseDamage, killed: false };
    }

    /**
     * 基地/训练营受击的联机广播（无棋子 id 的“地块型”目标）。
     * 客户端：broadcast('attack') → OnlineSyncManager._toIntent → { type:'attack', from, target:{row,col} }。
     * 服务端：收集为 authority_events 的 attack 事件，对手可按 targetRow/targetCol 即时更新基地/训练营血量。
     * 不依赖棋子 id；字段保持与 _broadcastUnitHit 一致（attackerId/attackerRow/attackerCol/targetRow/targetCol）。
     */
    _broadcastPropertyHit(kind, entity, attacker, row, col, hpLoss) {
        if (!attacker || !entity) return false;
        if (!this.game.isOnlineMode || !this.game.onlineSync || this.game.onlineSync._receiving) return false;
        if (this.game.aimedAttackManager && typeof this.game.aimedAttackManager.shouldSuppressBroadcast === 'function' &&
            this.game.aimedAttackManager.shouldSuppressBroadcast(attacker)) return false;
        const enemyPlayer = attacker.player === 1 ? 2 : 1;
        const data = {
            targetId: null,
            targetKind: kind,
            targetPlayer: entity.player != null ? entity.player : enemyPlayer,
            remainingHealth: Math.max(0, Number(entity.health) || 0),
            damage: Math.max(0, Number(hpLoss) || 0),
            attackerId: attacker.id || null,
            attackerRow: attacker.row,
            attackerCol: attacker.col,
            targetRow: row,
            targetCol: col
        };
        if (kind === 'base' && entity.armor) data.armorDurability = Number(entity.armor.durability) || 0;
        this.game.onlineSync.broadcast('attack', data);
        return true;
    }

    /**
     * 3.0 大更新：军旗 / 城墙 / 箭塔受击。
     * 结构无护甲，直接扣 HP；由 FortificationManager 统一管理占位、摧毁与胜负。
     */
    _processStructureHit(structure, attacker, baseDamage, row, col, config) {
        config = config || {};
        const fm = this.game.fortificationManager;
        if (!fm || !structure || structure.isDestroyed) {
            return { entity: structure || null, entityType: 'structure', damage: 0, killed: false };
        }
        const dmg = Math.max(1, Math.round(Number(baseDamage) || 0));
        const res = fm.damageStructure(structure, dmg, attacker);
        if (res.damage > 0) this.game.turnManager?.markDamage?.(null, attacker);
        if (config.showVisualEffect !== false) this._showDamageEffect(row, col, res.damage || 0);
        // 在线：结构受伤也广播 attack 事件，让权威端 _judge 判定生效并让对手看到伤害
        if (this.game.isOnlineMode && this.game.onlineSync && !this.game.onlineSync._receiving &&
            res.damage > 0 && attacker &&
            !(this.game.aimedAttackManager && typeof this.game.aimedAttackManager.shouldSuppressBroadcast === 'function' &&
                this.game.aimedAttackManager.shouldSuppressBroadcast(attacker))) {
            try {
                this.game.onlineSync.broadcast('attack', {
                    targetId: null,
                    targetStructureId: structure.id,
                    remainingHealth: structure.health,
                    damage: res.damage,
                    attackerId: attacker.id || null,
                    attackerRow: attacker.row,
                    attackerCol: attacker.col,
                    targetRow: row,
                    targetCol: col
                });
            } catch (_) { /* ignore */ }
        }
        if (res.killed) {
            try {
                if (this.game.checkGameEnd) this.game.checkGameEnd();
                if (this.game.updateGameInfo) this.game.updateGameInfo();
            } catch (_) { /* ignore */ }
        }
        return { entity: structure, entityType: 'structure', damage: res.damage || 0, killed: !!res.killed };
    }

    /**
     * 战斧对盾额外伤害：真实浏览器里 data_loader 可能只提供小写 shieldDamage，
     * 或 GAME_CONFIG.BATTLE 尚未合并 → 旧代码 `damage + undefined = NaN` 把盾血打成 NaN。
     * 统一安全取数，任何情况下都返回有限数字（默认 4）。
     */
    _shieldDamageBonus() {
        try {
            const b = (typeof GAME_CONFIG !== 'undefined' && GAME_CONFIG && GAME_CONFIG.BATTLE) || {};
            const raw = b.SHIELD_DAMAGE !== undefined ? b.SHIELD_DAMAGE : b.shieldDamage;
            const n = Number(raw);
            return Number.isFinite(n) ? n : 4;
        } catch (_) { return 4; }
    }

    /** 盾血归一：非有限值（NaN/undefined/字符串）回退到 maxHealth 或 16，并夹在 [0, max] 内 */
    _normalizeShieldHealth(bearer) {
        const shield = bearer && bearer.shield;
        if (!shield) return 0;
        const maxRaw = Number(shield.maxHealth);
        const max = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : 16;
        let raw = (typeof shield === 'object' && shield.health !== undefined) ? shield.health : shield;
        let n = Number(raw);
        if (!Number.isFinite(n)) n = max;
        return Math.max(0, Math.min(n, max));
    }

    _processShieldHit(shieldBearer, attacker, baseDamage, isAxeWarrior, showVisualEffect, damageCap = Infinity) {
        const none = {
            entity: shieldBearer || null, entityType: 'shield',
            damage: 0, killed: false, shieldDamaged: false, shieldInfo: null
        };
        if (!shieldBearer || !shieldBearer.shield) return none;
        const duelFx = this.game && this.game.persistentEffectManager;
        if (duelFx && !duelFx.canDamage(attacker, shieldBearer)) return none;

        let shieldDamage = Number(baseDamage);
        if (!Number.isFinite(shieldDamage)) shieldDamage = 0;
        if (isAxeWarrior) shieldDamage += this._shieldDamageBonus();

        const shieldArmorRaw = Number(shieldBearer.shield.armor);
        const shieldArmor = Number.isFinite(shieldArmorRaw) ? shieldArmorRaw : 6;
        const afterArmor = Math.max(0, shieldDamage - shieldArmor);
        const cap = Number.isFinite(damageCap) ? Math.max(0, damageCap) : Infinity;
        if (afterArmor <= 0 || cap <= 0) {
            if (this.game.battleManager && typeof this.game.battleManager.updateShieldHealthBar === 'function') {
                this.game.battleManager.updateShieldHealthBar(shieldBearer);
            }
            return none;
        }

        // 先归一盾血（防 NaN 存档/旧档/缺字段），再算吸收量
        const sh = this._normalizeShieldHealth(shieldBearer);
        const absorbed = Math.min(afterArmor, sh, cap);

        if (shieldBearer.shield && typeof shieldBearer.shield === 'object') {
            shieldBearer.shield.health = Math.max(0, sh - absorbed);
        }

        if (this.game.battleManager && typeof this.game.battleManager.updateShieldHealthBar === 'function') {
            this.game.battleManager.updateShieldHealthBar(shieldBearer);
        }

        if (showVisualEffect && absorbed > 0) {
            this._showDamageNumber(shieldBearer.row, shieldBearer.col, absorbed, false, '#4169E1');
        }

        const current = shieldBearer.shield ?
            (shieldBearer.shield.health !== undefined ? shieldBearer.shield.health : shieldBearer.shield) : 0;
        const destroyed = current <= 0;

        if (destroyed) {
            // 与直接攻击盾兵本体/各远程破盾路径共用同一套收尾：状态、护甲、动画、保护范围一起清
            shieldBearer.shieldMode = 'broken';
            shieldBearer.shieldBroken = true;
            shieldBearer.shield = null;
            if (this.game.battleManager && typeof this.game.battleManager.updateShieldDestroyedVisuals === 'function') {
                this.game.battleManager.updateShieldDestroyedVisuals(shieldBearer);
            }
        }

        return {
            entity: shieldBearer,
            entityType: 'shield',
            damage: absorbed,
            killed: destroyed,
            shieldDamaged: absorbed > 0,
            shieldInfo: { bearer: shieldBearer, damage: absorbed, destroyed }
        };
    }

    // ════════════════════════════════════════════
    //  目标验证
    // ════════════════════════════════════════════

    _validateTarget(row, col, attackingPlayer, attacker = null) {
        const piece = this.game.grid[row]?.[col];
        const base = this.game.structureManager ?
            this.game.structureManager.getLocationBase(row, col) : null;
        const trainingCamp = this.game.structureManager ?
            this.game.structureManager.getTrainingCampAt(row, col) : null;

        // 优先级: 存活单位 > 敌方基地 > 敌方训练营 > 盾牌
        // grid 中无死亡单位（DeadUnitBoard 即时清空），piece 存在即存活
        if (piece && piece.isStructure) {
            if (Number(piece.player) === Number(attackingPlayer)) return { valid: false, reason: 'friendly_fire' };
            if (piece.isDestroyed || piece.isDead) return { valid: false, reason: 'no_valid_target' };
            return { valid: true, entity: piece, entityType: 'structure' };
        }
        if (piece) {
            if (piece.player === attackingPlayer) {
                return { valid: false, reason: 'friendly_fire' };
            }
            return { valid: true, entity: piece, entityType: 'unit' };
        }

        if (base && base.player !== attackingPlayer) {
            return { valid: true, entity: base, entityType: 'base' };
        }

        if (trainingCamp && trainingCamp.player !== attackingPlayer) {
            return { valid: true, entity: trainingCamp, entityType: 'trainingCamp' };
        }

        // 盾牌检查
        if (this.game.battleManager) {
            // 必须用真实攻击者位置判断来向（旧实现拿目标格自己当攻击者，向右/向上盾牌会被误判为不可攻击）
            const checkAttacker = attacker || { row, col, player: attackingPlayer };
            const sb = typeof this.game.battleManager.getEnemyShieldBlockingAttack === 'function'
                ? this.game.battleManager.getEnemyShieldBlockingAttack(row, col, checkAttacker)
                : this.game.battleManager.checkShieldProtectionAtPosition(row, col, checkAttacker);
            if (sb && sb.player !== attackingPlayer && sb.shield && sb.shield.health !== undefined && sb.shield.health > 0) {
                return { valid: true, entity: sb, entityType: 'shield' };
            }
        }

        return { valid: false, reason: 'no_valid_target' };
    }

    // ════════════════════════════════════════════
    //  伤害计算
    // ════════════════════════════════════════════

    _applyDamageToPiece(piece, damage, attacker, options = {}) {
        if (!piece || damage <= 0) return { actualDamage: 0 };
        // 最低层兜底：直接调用伤害管线（阵型/战报/脚本）同样受斗将关系约束。
        const duelFx = this.game && this.game.persistentEffectManager;
        if (duelFx && !duelFx.canDamage(attacker, piece)) return { actualDamage: 0, blockedByDuel: true };

        const {
            isRangedAttack = false,
            skipArmor = false,
            skipArmorPenetration = false,
            armorPenetration = 0,
            showVisualEffect = true,
            damageType = 'normal',
            skipStatusCheck = false
        } = options;

        // ★ 统一状态门控检查（所有攻击路径必经此入口）
        if (attacker && this.game.statusManager && !skipStatusCheck) {
            const sm = this.game.statusManager;
            // 眩晕：阻止一切行动（安全网，UI 层也应检查）
            if (sm.isStunned(attacker)) return { actualDamage: 0 };
            // 傲慢/胆怯/懒惰：目标属性比较
            if (!sm.canAttackTarget(attacker, piece)) return { actualDamage: 0 };
            // 嫉妒：目标成本比较
            if (!sm.canDealDamageToTarget(attacker, piece)) return { actualDamage: 0 };
            // 暴食：自身血量比较
            if (!sm.canDealDamage(attacker)) return { actualDamage: 0 };
            // 愤怒：伤害不足以击杀则取消
            if (!sm.checkAngryAttack(attacker, piece, damage)) return { actualDamage: 0 };
        }

        // 贪婪状态特殊处理（放在门控之后，走自己的 damage 子路径）
        if (attacker && this.game.statusManager && !skipStatusCheck &&
            this.game.statusManager.hasStatus(attacker, StatusManager.STATUS_TYPES.GREEDY)) {
            return this._handleGreedyDamage(piece, damage, attacker, options);
        }

        // 骑士回合外首次受击免疫（统一兜底，覆盖所有伤害来源/直接调用入口）。
        // _processUnitHit 里的同款判断负责保留 0 伤害特效与命中挂火攻；这里再判一次不会重复消费。
        const attackerPlayer = attacker ? attacker.player : this.game.playerManager.currentPlayerId;
        if (piece.type === 'knight' && piece.player !== attackerPlayer && this.game.knightManager) {
            if (this.game.knightManager.hasFirstAttackImmunity(piece.id)) {
                this.game.knightManager.consumeFirstAttackImmunity(piece.id);
                if (showVisualEffect) this._showDamageNumber(piece.row, piece.col, '免疫', { kind: 'block' });
                return { actualDamage: 0 };
            }
        }

        // 非致命限制
        let actualDamage = damage;
        if (this.game.statusManager) {
            actualDamage = this.game.statusManager.limitDamageToNonLethal(piece, actualDamage);
        }

        // 远程魔法抗性
        if (isRangedAttack && this.game.statusManager) {
            const mr = this.game.statusManager.getMagicResistance(piece);
            if (mr > 0) actualDamage = Math.max(0, actualDamage - mr);
        }

        // 护甲计算
        if (!skipArmor && piece.armor && piece.armor.durability > 0) {
            const armorValue = this.game.persistentEffectManager ? this.game.persistentEffectManager.getEffectiveArmor(piece) : piece.armor.value;
            let pen = armorPenetration || 0;
            if (!skipArmorPenetration && this.game.statusManager) {
                pen += this.game.statusManager.getArmorPenetrationValue(attacker) || 0;
            }
            actualDamage = this.game.damageCalculator.calculateDamage(actualDamage, armorValue, pen);

            // 每次近战/造成伤害的远程扣耐久
            if (!isRangedAttack || actualDamage > 0) {
                piece.armor.durability = Math.max(0, piece.armor.durability - 1);
            }
            if (piece.armor.durability === 0) {
                piece.armor.value = 0;
                this._removeArmorStyle(piece);
            }
        }

        // 临时生命值（吸收量回传给调用方决定显示哪种数字，这里不画）
        let tempHealthDamage = 0;
        if (piece.tempHealth && piece.tempHealth > 0) {
            const tempArmor = piece.tempHealthArmor || 0;
            const effTempDmg = Math.max(0, actualDamage - tempArmor);
            if (effTempDmg > 0) {
                tempHealthDamage = Math.min(effTempDmg, piece.tempHealth);
                piece.tempHealth -= tempHealthDamage;
                if (tempHealthDamage > 0) this.game.turnManager?.markDamage?.(piece, attacker);
                if (piece.tempHealth <= 0) { piece.tempHealth = 0; piece.tempHealthArmor = 0; }
            }
            const remaining = effTempDmg - tempHealthDamage;
            if (remaining <= 0) {
                this._updatePieceHealthBar(piece);
                return { actualDamage: tempHealthDamage, tempHealthDamage };
            }
            actualDamage = remaining;
        }

        // 最终扣血
        if (actualDamage > 0) {
            piece.health -= actualDamage;
            this.game.turnManager?.markDamage?.(piece, attacker);
        }

        this._updatePieceHealthBar(piece);

        // 连锁事件
        if (piece.health <= 0) {
            this.game.emitOperation('piece:kill', {
                targetPiece: piece, attacker, damage: actualDamage
            });
        }

        return { actualDamage: tempHealthDamage + (actualDamage > 0 ? actualDamage : 0), tempHealthDamage };
    }

    /**
     * 火焰攻击命中结算：给目标挂灼烧，并把攻击者的火焰攻击点数 -1（每次命中都消耗，与伤害无关）。
     * 命中判定由调用方（_processUnitHit / executeFormationAttack）完成；未命中/无效目标不会走到这里。
     * 注意：必须只调用一次/每次命中，不能放进 _applyDamageToPiece（护盾完全吸收/免疫时不会进那里）。
     */
    _applyFireAttackOnHit(target, attacker) {
        if (!attacker || !target) return 0;
        const sm = this.game && this.game.statusManager;
        if (!sm) return 0;
        const ST = StatusManager.STATUS_TYPES;
        if (!sm.hasStatus(attacker, ST.FIRE_ATTACK)) return 0;
        const fireVal = sm.getStatusValue(attacker, ST.FIRE_ATTACK) || 3;
        sm.addStatus(target, ST.BURNING, fireVal);
        const newVal = fireVal - 1;
        if (newVal <= 0) {
            sm.removeStatus(attacker, ST.FIRE_ATTACK);
        } else {
            sm.addStatus(attacker, ST.FIRE_ATTACK, newVal);
        }
        return fireVal;
    }

    /**
     * 盾牌保护 + 伤害结算的唯一实现。
     * 返回完整结果，供「数字显示」和「只取实际伤害」两种调用方使用。
     * @returns {{actualDamage:number, tempHealthDamage:number, shieldInfo:Object|null, absorbedByShield:number}}
     */
    _applyDamageWithShields(targetPiece, damage, attackingPlayer, attacker, config = {}) {
        const {
            isRangedAttack = false, skipArmor = false, skipArmorPenetration = false,
            extraArmorPenetration = 0, showVisualEffect = true
        } = config;
        const damageOptions = { isRangedAttack, skipArmor, skipArmorPenetration, armorPenetration: extraArmorPenetration };
        const none = { actualDamage: 0, tempHealthDamage: 0, shieldInfo: null, absorbedByShield: 0 };
        const duelFx = this.game && this.game.persistentEffectManager;
        if (duelFx && !duelFx.canDamage(attacker, targetPiece)) return none;

        if (!this.game.battleManager) {
            const r = this._applyDamageToPiece(targetPiece, damage, attacker, damageOptions);
            return { ...none, actualDamage: r.actualDamage, tempHealthDamage: r.tempHealthDamage || 0 };
        }

        const shieldBearer = this.game.battleManager.checkShieldProtection(targetPiece, attacker);
        // 绑定中的盾兵也不得被非斗将对手借“打受保护友军”削盾。
        if (shieldBearer && duelFx && !duelFx.canDamage(attacker, shieldBearer)) return none;
        if (!shieldBearer || (attacker && attacker.type === 'armor_destroyer')) {
            // 没有盾牌 / 破甲锥无视盾牌
            const r = this._applyDamageToPiece(targetPiece, damage, attacker, damageOptions);
            return { ...none, actualDamage: r.actualDamage, tempHealthDamage: r.tempHealthDamage || 0 };
        }

        let shieldDamage = Number(damage);
        if (!Number.isFinite(shieldDamage)) shieldDamage = 0;
        if (attacker && attacker.type === 'axe_warrior') {
            shieldDamage += this._shieldDamageBonus();
        }
        const shieldArmorRaw = Number(shieldBearer.shield.armor);
        const shieldArmor = Number.isFinite(shieldArmorRaw) ? shieldArmorRaw : 6;
        const afterArmor = Math.max(0, shieldDamage - shieldArmor);
        if (afterArmor <= 0) {
            if (this.game.battleManager) this.game.battleManager.updateShieldHealthBar(shieldBearer);
            // 盾牌完全格挡（箭矢 6 伤 vs 盾甲 6）：仍算一次“命中盾牌”的生效攻击，需发 intent 同步 AP/金币
            return { ...none, shieldBlocked: true };
        }

        const shieldHealth = this._normalizeShieldHealth(shieldBearer);
        const absorbed = Math.min(afterArmor, shieldHealth);
        if (shieldBearer.shield && typeof shieldBearer.shield === 'object') {
            shieldBearer.shield.health = Math.max(0, shieldHealth - absorbed);
        }
        if (this.game.battleManager) this.game.battleManager.updateShieldHealthBar(shieldBearer);

        // 盾牌吸收数字在这里统一显示（阵型攻击等直接调用本方法的路径也需要它）
        if (showVisualEffect && absorbed > 0) {
            this._showDamageNumber(targetPiece.row, targetPiece.col, absorbed, false, '#4169E1');
        }

        const shieldInfo = { bearer: shieldBearer, damage: absorbed, destroyed: false };
        const breakShieldIfNeeded = () => {
            if (!shieldBearer.shield) return false;
            const cur = shieldBearer.shield.health !== undefined ? shieldBearer.shield.health : shieldBearer.shield;
            if (cur > 0) return false;
            shieldBearer.shieldMode = 'broken';
            shieldBearer.shield = null;
            shieldInfo.destroyed = true;
            if (this.game.battleManager) this.game.battleManager.updateShieldDestroyedVisuals(shieldBearer);
            return true;
        };

        const remaining = afterArmor - absorbed;
        if (remaining > 0) {
            const r = this._applyDamageToPiece(targetPiece, remaining, attacker, damageOptions);
            breakShieldIfNeeded();
            return {
                actualDamage: r.actualDamage,
                tempHealthDamage: r.tempHealthDamage || 0,
                shieldInfo,
                absorbedByShield: absorbed
            };
        }

        breakShieldIfNeeded();
        return { ...none, shieldInfo, absorbedByShield: absorbed };
    }

    /** 兼容旧签名：只要实际伤害数字 */
    _applyDamageWithShieldProtection(targetPiece, damage, attackingPlayer, attacker, config = {}) {
        const pem = this.game && this.game.persistentEffectManager;
        if (pem && !pem.canDamage(attacker, targetPiece)) return 0;
        return this._applyDamageWithShields(targetPiece, damage, attackingPlayer, attacker, config).actualDamage;
    }

    // ════════════════════════════════════════════
    //  特效 & 死亡
    // ════════════════════════════════════════════

    _showDamageEffect(row, col, damage, options = {}) {
        if (this.game.mouseHandler) {
            this.game.mouseHandler.showDamageEffect(row, col, damage, options);
        }
    }

    _showDamageNumber(row, col, damage, isTempHealth = false, color = null) {
        if (!this.game.mouseHandler) return;
        // 数字与字符串都原样转发 kind/color（字符串是「盾-4」「-2护甲」「免疫」这类带语义文案）
        this.game.mouseHandler.showDamageNumber(row, col, damage, isTempHealth, color);
    }

    _updatePieceHealthBar(piece) {
        const piecesLayer = document.getElementById('pieces-layer');
        if (!piecesLayer) return;
        // 多格单位（象兵/床弩）的 DOM data-row/data-col 是 min 格，piece.row/col 是锚点，
        // 只按坐标查会找不到元素 → 血条不更新；优先用 data-piece-id。
        let el = piecesLayer.querySelector(`[data-piece-id="${piece.id}"]`);
        if (!el) el = piecesLayer.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        if (el) this.game.updateHealthBar(el, piece);
    }

    _handleDeath(piece) {
        if (!piece) return;
        // 统一死亡收尾：走 game.handleUnitDeath（清 grid/registry/playerUnits、清盾与保护范围、清指示器、
        // 在线模式广播 piece_death）；避免只记 DeadUnitBoard 导致“盾兵死了盾还在”“对手客户端不知道死亡”。
        if (typeof this.game.handleUnitDeath === 'function') {
            try { this.game.handleUnitDeath(piece); } catch (_) { /* 表现层失败仍要完成规则死亡 */ }
        }
        // 兜底：测试桩/表现层失败的 handleUnitDeath 可能没有真正移出单位，这里补统一死亡清理
        const stillAlive = !piece.isDead;
        const stillInGrid = !!(this.game.grid && this.game.grid[piece.row] &&
            this.game.grid[piece.row][piece.col] === piece);
        const stillInRegistry = !!(this.game.unitRegistry && typeof this.game.unitRegistry.getById === 'function' &&
            this.game.unitRegistry.getById(piece.id));
        if (!stillAlive && !stillInGrid && !stillInRegistry) return;
        if (this.game.deadUnitBoard && typeof this.game.deadUnitBoard.recordDeath === 'function') {
            this.game.deadUnitBoard.recordDeath(piece);
            return;
        }
        piece.isDead = true;
        if (piece.type === 'shield_bearer') {
            piece.shield = null;
            piece.shieldMode = 'broken';
            piece.shieldBroken = true;
        }
        if (this.game.grid && this.game.grid[piece.row] && this.game.grid[piece.row][piece.col] === piece) {
            this.game.grid[piece.row][piece.col] = null;
        }
        if (this.game.unitRegistry && typeof this.game.unitRegistry.remove === 'function') {
            try { this.game.unitRegistry.remove(piece); } catch (_) { /* ignore */ }
        }
        if (this.game.aliveUnits) this.game.aliveUnits.delete(piece);
    }

    _checkAndHandleDeath(piece) {
        if (piece.health <= 0 && !piece.isDead) {
            this._handleDeath(piece);
        }
    }

    // ════════════════════════════════════════════
    //  辅助方法
    // ════════════════════════════════════════════

    _handleGreedyDamage(piece, damage, attacker, options) {
        const statusVal = this.game.statusManager.getStatusValue(attacker, StatusManager.STATUS_TYPES.GREEDY);

        // 贪婪点数 ≤ 0 → 移除状态，走正常伤害（不返回 0）
        if (statusVal !== null && statusVal <= 0) {
            this.game.statusManager.removeStatus(attacker, StatusManager.STATUS_TYPES.GREEDY);
            return this._applyDamageToPiece(piece, damage, attacker, {
                ...options, skipStatusCheck: true
            });
        }

        const extraArmorBreak = 1;
        const newPen = (options.armorPenetration || 0) + extraArmorBreak;
        const origArmor = piece.armor ? piece.armor.value : 0;
        if (piece.armor && piece.armor.value > 0) piece.armor.value *= 2;

        const result = this._applyDamageToPiece(piece, damage, attacker, {
            ...options, armorPenetration: newPen, skipStatusCheck: true
        });

        if (piece.armor && origArmor > 0) {
            const cur = piece.armor.value;
            if (cur > origArmor) piece.armor.value = Math.max(0, cur - origArmor);
        }
        return result;
    }

    _handleAxeWarriorArmorDamage(piece, attacker, isAxeWarriorAttack, showVisualEffect) {
        if (!isAxeWarriorAttack) return 0;
        if (!piece.armor || piece.armor.durability <= 0) return 0;

        const armorBreak = this.game.statusManager ?
            this.game.statusManager.getArmorBreakValue(attacker) : 0;
        const durabilityLoss = 1 + (armorBreak || 0);
        piece.armor.durability = Math.max(0, piece.armor.durability - durabilityLoss);
        if (piece.armor.durability === 0) {
            piece.armor.value = 0;
            this._removeArmorStyle(piece);
        }
        // 护甲消耗改为单位血条下方的黄色耐久条显示，不再弹红色“-x护甲”文字
        return durabilityLoss;
    }

    _removeArmorStyle(piece) {
        const el = document.getElementById('pieces-layer')
            ?.querySelector(`[data-row="${piece.row}"][data-col="${piece.col}"]`);
        if (el) el.classList.remove('armored');
    }

    _applyImpactEffect(attacker, targetPiece, row, col, damage) {
        if (!attacker || !targetPiece || targetPiece.health <= 0) return;
        if (!this.game.statusManager) return;
        if (!this.game.statusManager.hasStatus(attacker, StatusManager.STATUS_TYPES.IMPACT)) return;

        // 冲击效果：推开一格
        const dx = targetPiece.col - attacker.col;
        const dy = targetPiece.row - attacker.row;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        if (dist === 0) return;

        const pushRow = Math.round(dy / dist);
        const pushCol = Math.round(dx / dist);
        const nr = targetPiece.row + pushRow;
        const nc = targetPiece.col + pushCol;

        if (nr < 0 || nr >= this.game.gridSizeY || nc < 0 || nc >= this.game.gridSizeX) return;
        const occupant = this.game.grid[nr]?.[nc];
        if (occupant && !occupant.isDead) return;

        // 轻骑兵不能进入山脉格：冲击推开落点是 mountain 时取消本次推挤（伤害已结算，不移动），
        // 与其它位移入口同一规则；不会留下半完成状态。
        if (targetPiece.type === 'cavalry') {
            const gm = this.game.gridManager;
            const cd = gm && typeof gm.getCellData === 'function' ? gm.getCellData(nr, nc) : null;
            if (cd && cd.terrainType === 'mountain') return;
        }

        // 移动
        this.game.grid[targetPiece.row][targetPiece.col] = null;
        targetPiece.row = nr;
        targetPiece.col = nc;
        this.game.grid[nr][nc] = targetPiece;

        if (this.game.movementManager) {
            this.game.movementManager.updatePieceVisuals(targetPiece);
        }
    }

    /**
     * 阵型攻击后标记单位：从阵型中挑一个单位标记为已攻击
     * @param {Array} attackPositions
     * @param {number} attackingPlayer
     * @param {string} attackKey
     * @param {Object} [formationData]
     */
    _recordFormationUnitAttack(attackPositions, attackingPlayer, attackKey, formationData) {
        if (this.game.playerManager.hasUnitAttacked(`${attackingPlayer}-${attackKey}`)) return;
        this.game.playerManager.recordUnitAttack(`${attackingPlayer}-${attackKey}`);

        // 搜集阵型中隶属攻击方的单位
        const formUnits = [];
        for (const ap of attackPositions) {
            const p = this.game.grid[ap.row]?.[ap.col];
            if (p && p.player === attackingPlayer) formUnits.push(p);
        }
        if (formUnits.length === 0) return;

        // ▸ 调试：阵型各单位攻击标记状态
        const statusStr = formUnits.map(u => {
            const marked = this.game.playerManager.hasUnitAttacked(u.id);
            return `${u.name || u.type || u.id}${marked ? '✓' : '○'}`;
        }).join(', ');
        console.log(`[AttackManager] 阵型攻击标记 | ${statusStr}`);

        let toMarkId = null;
        let rule = '';

        // 1. 优先规则：玩家有单个选中单位且在阵型中、且未标记 → 标记它
        const selectedPiece = this.game.selectedPiece;
        if (selectedPiece) {
            const match = formUnits.find(u => u.id === selectedPiece.id);
            if (match && !this.game.playerManager.hasUnitAttacked(match.id)) {
                toMarkId = match.id;
                rule = '1-单选中';
            }
        }

        // 2. 多选规则：玩家选中了多个阵型单位 → 从未标记中随机挑一个
        if (!toMarkId) {
            const selectedPieces = this.game.selectedPieces || [];
            const multipleSelected = formUnits.filter(u =>
                selectedPieces.some(sp => sp.id === u.id)
            );
            if (multipleSelected.length >= 2) {
                const unmarkedMult = multipleSelected.filter(u => !this.game.playerManager.hasUnitAttacked(u.id));
                if (unmarkedMult.length > 0) {
                    const picked = unmarkedMult[Math.floor(Math.random() * unmarkedMult.length)];
                    toMarkId = picked.id;
                    rule = '2-多选随机';
                }
            }
        }

        // 3. 兜底：从未标记中随机挑一个
        if (!toMarkId) {
            const unmarked = formUnits.filter(u => !this.game.playerManager.hasUnitAttacked(u.id));
            if (unmarked.length > 0) {
                const picked = unmarked[Math.floor(Math.random() * unmarked.length)];
                toMarkId = picked.id;
                rule = '3-兜底随机';
            } else {
                toMarkId = formUnits[0].id;
                rule = '3-全已标记';
            }
        }

        if (toMarkId) {
            const target = formUnits.find(u => u.id === toMarkId);
            const name = target ? (target.name || target.type || target.id) : toMarkId;
            console.log(`[AttackManager] 标记 → ${name} (规则 ${rule})`);
            this.game.playerManager.recordUnitAttack(toMarkId);
        }
    }

    _makeAttackKey(attacker, targetCells) {
        const pos = targetCells.map(c => `${c.row||c[0]},${c.col||c[1]}`).sort().join('|');
        return `${attacker.player}-${attacker.id || attacker.name || pos}-${pos}`;
    }

    _recordTargetDamage(player, row, col, damage) {
        const key = `${player}-${row}-${col}`;
        const prev = this._targetDamageThisTurn.get(key) || 0;
        this._targetDamageThisTurn.set(key, prev + damage);
    }

    /**
     * 找到阵型攻击格对应的攻击者代表（用于盾牌方向判定/冲击）。
     * - 传统 2x2：攻击格内含己方攻击者 → 直接取；
     * - 楔形：攻击格是中心/缺口（不含攻击者）→ 从中心周围找己方成员。
     */
    _findFormationAttacker(attackPositions, attackingPlayer) {
        if (!Array.isArray(attackPositions) || attackPositions.length === 0) return null;
        const isMine = p => p && !p.isDead && p.player === attackingPlayer;
        for (const pos of attackPositions) {
            const p = this.game.grid[pos.row]?.[pos.col];
            if (isMine(p)) return p;
        }
        const seen = new Set();
        for (let radius = 1; radius <= 2; radius++) {
            for (const pos of attackPositions) {
                for (let dr = -radius; dr <= radius; dr++) {
                    for (let dc = -radius; dc <= radius; dc++) {
                        if (Math.max(Math.abs(dr), Math.abs(dc)) !== radius) continue;
                        const r = pos.row + dr, c = pos.col + dc;
                        if (r < 0 || r >= this.game.gridSizeY || c < 0 || c >= this.game.gridSizeX) continue;
                        const key = `${r},${c}`;
                        if (seen.has(key)) continue;
                        seen.add(key);
                        const p = this.game.grid[r]?.[c];
                        if (isMine(p)) return p;
                    }
                }
            }
        }
        return null;
    }

    // ════════════════════════════════════════════
    //  攻击记录（供外部兼容）
    // ════════════════════════════════════════════

    hasAttacked(attackingPlayer, attackKey, targetRow, targetCol) {
        return this._attackRecords.has(`${attackingPlayer}-${attackKey}-${targetRow}-${targetCol}`);
    }

    recordAttack(attackingPlayer, attackKey, targetRow, targetCol) {
        this._attackRecords.add(`${attackingPlayer}-${attackKey}-${targetRow}-${targetCol}`);
    }

    resetTurnUsage() {
        this._attackRecords.clear();
        this._targetDamageThisTurn.clear();
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = AttackManager;
}
window.AttackManager = AttackManager;
