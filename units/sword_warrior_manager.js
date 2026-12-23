class SwordWarriorManager extends UnitManager {
    static ATTACK_FX = { selector: '.sword-overlay', transform: 'rotate(60deg)', restore: 'rotate(0deg)', transition: 'transform 0.15s ease-out', flash: true };

    constructor(game) {
        super(game);
        this.groupAttacksThisTurn = new Map();
        this.groupDamageDealt = new Map();
        this.groupsAttackedInOwnTurn = new Set();
    }
    
    resetTurnUsage(player) {
        // 直接清空所有组攻击记录（groupId 格式为 "sword_traditional-名-名"，不含玩家前缀）
        this.groupAttacksThisTurn.clear();
        this.groupDamageDealt.clear();
        this.groupsAttackedInOwnTurn.delete(`p${player}`);
        super.resetTurnUsage();
    }
    
    /**
     * 是否是当前棋盘上合法的剑兵传统阵：**恰好 2 把**、存活、同玩家、位于各自 grid 格、
     * 且互为 2×2 对角相邻（行、列各差 1）的剑兵。
     * 这是剑兵攻击/迎击的唯一几何门禁：单剑兵、死者、离场者、残留 formations 一律不合法。
     */
    isValidGroupPieces(pieces) {
        if (!Array.isArray(pieces) || pieces.length !== 2) return false;
        const [a, b] = pieces;
        if (!a || !b || a === b) return false;
        if (a.id != null && b.id != null && a.id === b.id) return false;
        if (a.isDead || b.isDead) return false;
        if (a.type !== 'sword_warrior' || b.type !== 'sword_warrior') return false;
        if (a.player !== b.player) return false;
        if (!this.game.grid || this.game.grid[a.row]?.[a.col] !== a) return false;
        if (this.game.grid[b.row]?.[b.col] !== b) return false;
        return Math.abs(a.row - b.row) === 1 && Math.abs(a.col - b.col) === 1;
    }

    /**
     * 把任意候选组（可能来自旧 formations 残留/调用方拼装）归一化为当前棋盘上的合法阵型组；
     * 不合法返回 null。归一化后 group.id / pieces 均为 canonical（与 findSwordWarriorFormationGroups 一致），
     * 保证 groupAttacksThisTurn / groupDamageDealt 等限次记录使用同一套 key。
     */
    normalizeGroup(group) {
        if (!group || !Array.isArray(group.pieces)) return null;
        if (!this.isValidGroupPieces(group.pieces)) return null;
        const player = group.pieces[0].player;
        return this.findSwordWarriorFormationGroups(player)
            .find(g => g.pieces.length === 2 && g.pieces.every(p => group.pieces.includes(p))) || null;
    }

    findSwordWarriorFormationGroups(player) {
        const groups = [];
        const processedKeys = new Set();
        
        for (let row = 0; row < this.game.gridSizeY - 1; row++) {
            for (let col = 0; col < this.game.gridSizeX - 1; col++) {
                const formation = this.findFormationAt2x2(row, col, player);
                if (formation) {
                    // 去重 key 用成员 id（不用名字：无名/重名时会把不同组误当同一组），
                    // 避免 X 形多组剑兵传统阵只返回一个组。
                    const memberKey = formation.pieces
                        .map(p => String(p.id != null ? p.id : `${p.row},${p.col}`))
                        .sort().join('|');
                    if (!processedKeys.has(memberKey)) {
                        groups.push(formation);
                        processedKeys.add(memberKey);
                    }
                }
            }
        }
        
        return groups;
    }
    
    /** 单位所在的剑兵传统阵组（客户端/服务端权威共用的唯一入口） */
    getFormationGroupForPiece(piece) {
        if (!piece || piece.type !== 'sword_warrior') return null;
        const groups = this.findSwordWarriorFormationGroups(piece.player);
        return groups.find(group => (group.pieces || []).some(p => p.id === piece.id)) || null;
    }

    findFormationAt2x2(startRow, startCol, player) {
        const positions = [
            { row: startRow, col: startCol },
            { row: startRow, col: startCol + 1 },
            { row: startRow + 1, col: startCol },
            { row: startRow + 1, col: startCol + 1 }
        ];

        const swordWarriors = [];
        for (const pos of positions) {
            if (pos.row >= 0 && pos.row < this.game.gridSizeY &&
                pos.col >= 0 && pos.col < this.game.gridSizeX) {
                const piece = this.game.grid[pos.row][pos.col];
                if (piece && !piece.isDead && piece.type === 'sword_warrior' && piece.player === player) {
                    swordWarriors.push(piece);
                }
            }
        }

        if (swordWarriors.length !== 2) {
            return null;
        }

        const piece1 = swordWarriors[0];
        const piece2 = swordWarriors[1];
        const isDiagonal = (piece1.row !== piece2.row && piece1.col !== piece2.col);

        if (!isDiagonal) {
            return null;
        }

        const names = swordWarriors.map(p => p.name || '').sort();
        // 兼容旧格式 `sword_traditional-名-名`（真实对局名字唯一）；无名/重名时回退到成员 id，
        // 避免多个组撞成同一个 key（旧实现会让限次/已伤害目标记录互相污染，X 形阵也只返回 1 组）。
        const uid = swordWarriors.map(p => String(p.id != null ? p.id : `${p.row},${p.col}`)).sort();
        const groupId = (names[0] && names[1] && names[0] !== names[1])
            ? `sword_traditional-${names[0]}-${names[1]}`
            : `sword_traditional-${uid.join('-')}`;

        return {
            id: groupId,
            pieces: swordWarriors,
            startRow: startRow,
            startCol: startCol
        };
    }

    /**
     * 自动攻击组来源（checkAndExecuteAttacks 用）：
     * 以**当前棋盘**为准重新识别合法 2 人斜向阵，不再信任 `piece.formations` 残留。
     * 旧实现直接读 piece.formations 并收集所有带同 formationId 的棋子，但不校验存活/类型/玩家/
     * 对角关系——死者残留、离阵残留或旧 id 复用都可能让单独一把剑兵或失效阵型继续“自动攻击”。
     */
    getFormationGroupsFromPieces(player) {
        return this.findSwordWarriorFormationGroups(player)
            .filter(group => this.isValidGroupPieces(group.pieces));
    }
    
    getAttackPositions(group) {
        // 唯一门禁：只有当前棋盘上合法的 2 人斜向传统阵才有攻击格；单剑兵/残留阵型返回空。
        const normalized = this.normalizeGroup(group);
        if (!normalized) return [];
        group = normalized;
        const fm = this.game.formationManager;
        // 候选阵型 + 自动攻击锁定：已锁定成员只用锁定范围，未锁定成员用本阵型范围（取并集）
        if (fm && typeof fm.getEffectiveGroupAttackCells === 'function') {
            const effective = fm.getEffectiveGroupAttackCells(group.pieces, 'sword_traditional', group.pieces[0].player);
            if (Array.isArray(effective)) return effective.map(c => ({ row: c.row, col: c.col }));
        }
        if (fm && typeof fm.getFormationAttackCells === 'function') {
            const cells = fm.getFormationAttackCells(group.pieces);
            if (Array.isArray(cells)) return cells.map(c => ({ row: c.row, col: c.col }));
        }
        return this._getAttackPositionsLegacy(group);
    }

    _getAttackPositionsLegacy(group) {
        const positions = [];
        
        const piece1 = group.pieces[0];
        const piece2 = group.pieces[1];
        
        const rowDiff = piece2.row - piece1.row;
        const colDiff = piece2.col - piece1.col;
        
        let square1Base = null;
        let square1Dir1 = null;
        let square1Dir2 = null;
        let square2Base = null;
        let square2Dir1 = null;
        let square2Dir2 = null;
        
        if (rowDiff === -1 && colDiff === 1) {
            square1Base = piece1;
            square1Dir1 = 'right';
            square1Dir2 = 'down';
            square2Base = piece2;
            square2Dir1 = 'left';
            square2Dir2 = 'up';
        } else if (rowDiff === 1 && colDiff === -1) {
            square1Base = piece1;
            square1Dir1 = 'left';
            square1Dir2 = 'up';
            square2Base = piece2;
            square2Dir1 = 'right';
            square2Dir2 = 'down';
        } else if (rowDiff === -1 && colDiff === -1) {
            square1Base = piece1;
            square1Dir1 = 'left';
            square1Dir2 = 'down';
            square2Base = piece2;
            square2Dir1 = 'right';
            square2Dir2 = 'up';
        } else if (rowDiff === 1 && colDiff === 1) {
            square1Base = piece1;
            square1Dir1 = 'right';
            square1Dir2 = 'up';
            square2Base = piece2;
            square2Dir1 = 'left';
            square2Dir2 = 'down';
        }
        
        if (square1Base && square1Dir1 && square1Dir2) {
            const dir1Offset = this.getDirectionOffset(square1Dir1);
            const dir2Offset = this.getDirectionOffset(square1Dir2);
            
            const baseRow = square1Base.row + dir1Offset.row;
            const baseCol = square1Base.col + dir1Offset.col;
            
            for (let d1 = 0; d1 <= 1; d1++) {
                for (let d2 = 0; d2 <= 1; d2++) {
                    const targetRow = baseRow + dir1Offset.row * d1 + dir2Offset.row * d2;
                    const targetCol = baseCol + dir1Offset.col * d1 + dir2Offset.col * d2;
                    
                    if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                        targetCol >= 0 && targetCol < this.game.gridSizeX) {
                        positions.push({
                            row: targetRow,
                            col: targetCol
                        });
                    }
                }
            }
        }
        
        if (square2Base && square2Dir1 && square2Dir2) {
            const dir1Offset = this.getDirectionOffset(square2Dir1);
            const dir2Offset = this.getDirectionOffset(square2Dir2);
            
            const baseRow = square2Base.row + dir1Offset.row;
            const baseCol = square2Base.col + dir1Offset.col;
            
            for (let d1 = 0; d1 <= 1; d1++) {
                for (let d2 = 0; d2 <= 1; d2++) {
                    const targetRow = baseRow + dir1Offset.row * d1 + dir2Offset.row * d2;
                    const targetCol = baseCol + dir1Offset.col * d1 + dir2Offset.col * d2;
                    
                    if (targetRow >= 0 && targetRow < this.game.gridSizeY &&
                        targetCol >= 0 && targetCol < this.game.gridSizeX) {
                        positions.push({
                            row: targetRow,
                            col: targetCol
                        });
                    }
                }
            }
        }
        
        return positions;
    }
    
    canGroupAttack(groupId) {
        const attacks = this.groupAttacksThisTurn.get(groupId) || 0;
        return attacks < 2;
    }
    
    // 修复: 剑兵可拆建筑 — 目标不仅限于 grid 内单位, 敌方基地/训练营同样可打
    // (AttackManager._validateTarget 已支持 base/trainingCamp, 此处过滤须同步放行)
    _getEnemyAt(row, col, player) {
        const piece = this.game.grid[row]?.[col];
        if (piece && !piece.isDead && piece.player !== player) {
            return { entity: piece, entityType: 'unit' };
        }
        const sm = this.game.structureManager;
        if (sm) {
            const base = sm.getLocationBase(row, col);
            if (base && base.player !== player) return { entity: base, entityType: 'base' };
            const camp = sm.getTrainingCampAt(row, col);
            if (camp && camp.player !== player) return { entity: camp, entityType: 'trainingCamp' };
        }
        return null;
    }
    
    hasDamagedTarget(groupId, targetRow, targetCol) {
        const key = `${groupId}-target-${targetRow},${targetCol}`;
        return this.groupDamageDealt.has(key);
    }
    
    recordGroupAttack(groupId) {
        const attacks = this.groupAttacksThisTurn.get(groupId) || 0;
        this.groupAttacksThisTurn.set(groupId, attacks + 1);
    }
    
    recordDamageToTarget(groupId, targetRow, targetCol) {
        const key = `${groupId}-target-${targetRow},${targetCol}`;
        this.groupDamageDealt.set(key, true);
    }
    
    executeAttack(group, isCounterAttack = false) {
        // ★ 所有入口（手动空格 / 自动阵型攻击 / 回合外迎击 / 服务端权威）的统一收口：
        //   必须恰好 2 把存活剑兵、在当前棋盘上互为 2×2 对角；否则一律不攻击。
        //   同时把 group.id 归一到 canonical 组 id，保证各类限次/已伤害记录一致。
        const normalized = this.normalizeGroup(group);
        if (!normalized) return false;
        group = normalized;
        if (!this.canGroupAttack(group.id)) {
            return false;
        }
        const formationPlayer = group.pieces[0].player;
        // 阵型对象门禁：读档/快照恢复的“本回合已用阵型攻击”同样生效
        if (this.game.formationManager && this.game.formationManager.canFormationAttack &&
            this.game.formationManager.canFormationAttack('sword_traditional', formationPlayer, group.pieces) === false) {
            return false;
        }
        
        const attackPositions = this.getAttackPositions(group);
        
        // ★ 多格单位去重：同一 piece 只保留第一次出现的格子
        const seenPieces = new Set();
        const validTargets = attackPositions.filter(pos => {
            if (this.hasDamagedTarget(group.id, pos.row, pos.col)) return false;
            const enemy = this._getEnemyAt(pos.row, pos.col, group.pieces[0].player);
            if (!enemy) return false;
            // 去重：同一个实体（象兵/床弩多格/基地/训练营多格）只攻击一次
            if (seenPieces.has(enemy.entity.id)) return false;
            seenPieces.add(enemy.entity.id);
            return true;
        });
        
        if (validTargets.length === 0) {
            return false;
        }
        
        const attacker = group.pieces[0];
        const attackPower = 8;
        
        const attackResults = this.emitAttackToCells(attacker, validTargets, {
            baseDamage: attackPower
        });
        
        // 0 伤命中（盾牌/护甲吸收、回合外首次免疫）同样是已执行攻击：
        // 必须记录目标已攻击（防止同一目标再次被该阵打）并锁本回合成组攻击。
        const hitAny = attackResults.hits.some(hit => !!(hit && hit.entity));
        for (const pos of validTargets) {
            if (attackResults.hits.some(hit => hit.row === pos.row && hit.col === pos.col && (hit.entity || hit.damage > 0))) {
                this.recordDamageToTarget(group.id, pos.row, pos.col);
            }
        }
        
        const acted = attackResults.totalDamage > 0 || hitAny;
        if (acted) {
            this.recordGroupAttack(group.id);
            if (this.game.formationManager && this.game.formationManager.markFormationAttack) {
                this.game.formationManager.markFormationAttack('sword_traditional', formationPlayer, group.pieces);
            }
            
            if (!isCounterAttack) {
                const player = group.pieces[0].player;
                this.groupsAttackedInOwnTurn.add(`p${player}`);
            }
            
            this.playAttackAnimation(group.pieces);
        }
        
        return acted;
    }
    
    canCounterAttack(player) {
        return !this.groupsAttackedInOwnTurn.has(`p${player}`);
    }
    
    checkAndExecuteOutOfTurnAttacks(movingPiece) {
        if (!movingPiece || movingPiece.isDead) return;
        // 只在“敌方单位移动”时触发：移动者是剑兵一方玩家时不能替对手迎击
        if (movingPiece.player !== 1 && movingPiece.player !== 2) return;
        
        const opponentPlayer = movingPiece.player;
        const currentPlayer = opponentPlayer === 1 ? 2 : 1;
        
        if (!this.canCounterAttack(currentPlayer)) {
            return;
        }
        
        // 只看当前棋盘上的合法 2 人斜向传统阵（不读 piece.formations 残留；单剑兵不在列表里）
        const groups = this.findSwordWarriorFormationGroups(currentPlayer);
        
        for (const group of groups) {
            const normalized = this.normalizeGroup(group);
            if (!normalized) continue;
            const attackPositions = this.getAttackPositions(normalized);
            
            const canReachTarget = attackPositions.some(pos => 
                pos.row === movingPiece.row && pos.col === movingPiece.col
            );
            
            if (canReachTarget && this.canGroupAttack(normalized.id)) {
                const attacked = this.executeAttack(normalized, true);
                if (attacked) {
                    if (this.game.formationManager && typeof this.game.formationManager.lockGroupAutoAttack === 'function') {
                        this.game.formationManager.lockGroupAutoAttack(normalized.pieces, 'sword_traditional', currentPlayer);
                    }
                    this.playAttackAnimation(normalized.pieces);
                    return;
                }
            }
        }
    }
    
    showAttackIndicators(pieceOrPieces) {
        const pieces = Array.isArray(pieceOrPieces) ? pieceOrPieces : [pieceOrPieces];
        const player = pieces[0] && pieces[0].player;
        if (player === undefined) {
            this.clearOwnIndicators();
            return 0;
        }

        const selectedPositions = new Set(pieces.map(p => `${p.row},${p.col}`));
        const cells = [];
        for (const group of this.findSwordWarriorFormationGroups(player)) {
            // 只有“选中单位在本阵型内”时才显示该阵型的攻击框
            if (!group.pieces.some(p => selectedPositions.has(`${p.row},${p.col}`))) continue;
            for (const pos of this.getAttackPositions(group)) {
                cells.push({ row: pos.row, col: pos.col });
            }
        }
        return this.showRangeCells(cells, {
            className: 'attack-indicator sword-attack',
            baseStyle: {
                // showRangeCells 的 spec.baseStyle 会整体覆盖默认 geometry；
                // 剑兵范围沿用最初设定：整格 100% 蓝色半透明块 + 圆角 + 5 层。
                left: '0', top: '0', width: '100%', height: '100%',
                backgroundColor: 'rgba(0, 150, 255, 0.3)',
                border: '2px solid rgba(0, 150, 255, 0.6)',
                borderRadius: '4px',
                zIndex: '5'
            }
        });
    }



    
    checkAndExecuteAttacks(player) {
        const groups = this.getFormationGroupsFromPieces(player);
        let anyAttacked = false;
        
        for (const group of groups) {
            if (this.canGroupAttack(group.id)) {
                const attackPositions = this.getAttackPositions(group);
                const hasTarget = attackPositions.some(pos => {
                    return !!this._getEnemyAt(pos.row, pos.col, player);
                });
                
                if (hasTarget) {
                    const attacked = this.executeAttack(group);
                    if (attacked) {
                        if (this.game.formationManager && typeof this.game.formationManager.lockGroupAutoAttack === 'function') {
                            this.game.formationManager.lockGroupAutoAttack(group.pieces, 'sword_traditional', player);
                        }
                        this.playAttackAnimation(group.pieces);
                        anyAttacked = true;
                    }
                }
            }
        }
        
        return anyAttacked;
    }
    
    handleAttackKey(selectedUnits) {
        const swordWarriors = selectedUnits.filter(u => u.type === 'sword_warrior');
        if (swordWarriors.length === 0) return false;
        
        const player = swordWarriors[0].player;
        const groups = this.findSwordWarriorFormationGroups(player);
        
        // ▸ 调试：输出当前选中的剑兵
        console.log(`[SwordWarrior] 阵型攻击 | 选中${swordWarriors.length}个剑兵 | 找到${groups.length}个阵型`);
        
        for (const group of groups) {
            const groupPositions = new Set(group.pieces.map(p => `${p.row},${p.col}`));
            const selectedPositions = new Set(swordWarriors.map(u => `${u.row},${u.col}`));
            
            // ★ 选中单个也能攻击：只要选中的任一剑兵属于该阵型即可
            const hasAnySelected = [...groupPositions].some(pos => selectedPositions.has(pos));
            
            if (hasAnySelected) {
                if (this.canGroupAttack(group.id)) {
                    const attackPositions = this.getAttackPositions(group);
                    const hasTarget = attackPositions.some(pos => {
                        return !!this._getEnemyAt(pos.row, pos.col, player);
                    });
                    
                    if (hasTarget) {
                        console.log(`[SwordWarrior] 发起攻击 | 阵型:${group.id} | 目标位置:${attackPositions.filter(p => this.game.grid[p.row]?.[p.col]?.player !== player).map(p => `(${p.row},${p.col})`).join(',')}`);
                        const attacked = this.executeAttack(group);
                        if (attacked) {
                            this.playAttackAnimation(group.pieces);
                            console.log(`[SwordWarrior] 攻击成功 ✓`);
                            return true;
                        }
                    } else {
                        console.log(`[SwordWarrior] 无有效目标，跳过`);
                    }
                }
            }
        }
        
        return false;
    }
}

window.SwordWarriorManager = SwordWarriorManager;
