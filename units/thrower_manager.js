// 投掷者民夫管理模块
class ThrowerManager {
    constructor(game) {
        this.game = game;
        this.throwerGroups = new Map(); // 存储投掷者组合信息
        this.activeTargets = new Map(); // 存储当前激活的目标
        this.usedThisTurn = new Set(); // 存储本轮已使用的投掷者组合ID
        this.usedThrowers = new Set(); // 存储本轮已攻击的投掷者单位位置
        this.highlightedTarget = null; // 当前高亮的目标
    }

    // 检测投掷者阵型
    checkThrowerFormations() {

        
        // 清除之前的目标
        this.clearPreviousTargets();
        
        // 使用formation.js中的阵型检测接口
        const throwerFormation = this.game.formationManager.checkThrowerFormations(this.game.playerManager.currentPlayerId);
        

        
        if (throwerFormation) {
            // 计算攻击范围
            const attackRange = this.game.formationManager.calculateThrowerAttackRange(throwerFormation.targetPositions, throwerFormation.center, throwerFormation.direction);
            
            // 创建投掷者攻击范围
            this.createThrowerRange(throwerFormation.throwerPieces, throwerFormation.targetPositions, throwerFormation.player, throwerFormation.direction);
        }
    }

    // 创建投掷者攻击范围
    createThrowerRange(throwerPieces, targetPositions, player, direction = 'horizontal') {
        // 使用目标位置作为标识符
        const targetPosKey = targetPositions.map(pos => `${pos.row},${pos.col}`).join('|');
        const groupId = `thrower-${targetPosKey}-${player}`;
        
        const attackRange = [];
        
        if (direction === 'horizontal') {
            // 水平阵型：从两个目标位置分别向左右延伸8格
            for (const targetPos of targetPositions) {
                // 向右8格
                for (let i = 1; i <= 8; i++) {
                    const col = targetPos.col + i;
                    if (col < this.game.gridSizeX) {
                        const pos = { row: targetPos.row, col: col };
                        // 避免重复添加
                        if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                            attackRange.push(pos);
                        }
                    }
                }
                
                // 向左8格
                for (let i = 1; i <= 8; i++) {
                    const col = targetPos.col - i;
                    if (col >= 0) {
                        const pos = { row: targetPos.row, col: col };
                        // 避免重复添加
                        if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                            attackRange.push(pos);
                        }
                    }
                }
            }
        } else if (direction === 'vertical') {
            // 垂直阵型：从两个目标位置分别向上下延伸8格
            for (const targetPos of targetPositions) {
                // 向下8格
                for (let i = 1; i <= 8; i++) {
                    const row = targetPos.row + i;
                    if (row < this.game.gridSizeY) {
                        const pos = { row: row, col: targetPos.col };
                        // 避免重复添加
                        if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                            attackRange.push(pos);
                        }
                    }
                }
                
                // 向上8格
                for (let i = 1; i <= 8; i++) {
                    const row = targetPos.row - i;
                    if (row >= 0) {
                        const pos = { row: row, col: targetPos.col };
                        // 避免重复添加
                        if (!attackRange.some(p => p.row === pos.row && p.col === pos.col)) {
                            attackRange.push(pos);
                        }
                    }
                }
            }
        }

        // 为参与阵型的投掷者单位添加阵型状态
        for (const unit of throwerPieces) {
            if (unit) {
                unit.formationStatus = true;
                unit.formations.set(groupId, 'thrower_attack');
            }
        }

        // 检查投掷者单位是否已经攻击过
        const hasUsedThrower = throwerPieces.some(unit => {
            if (!unit) return false;
            const posKey = unit.id;
            return this.usedThrowers.has(posKey);
        });

        // 如果有投掷者已经攻击过，不创建新的攻击范围
        if (hasUsedThrower) {
            // 仍然登记分组：读档/注册表需要靠 throwerGroups 找回 rawId 与本回合“已用”状态，
            // 否则投掷者阵型读档后会丢掉攻击门禁并可再次投掷（只是不再显示攻击范围）。
            this.throwerGroups.set(groupId, {
                throwerPieces: throwerPieces,
                targetPositions: targetPositions,
                attackRange: attackRange,
                player: player,
                direction: direction,
                lastUsed: null
            });
            return;
        }

        // 存储阵型信息
        this.throwerGroups.set(groupId, {
            throwerPieces: throwerPieces,
            targetPositions: targetPositions,
            attackRange: attackRange,
            player: player,
            direction: direction,
            lastUsed: null
        });

        // 显示攻击范围
        this.markThrowerAttackBox(attackRange, player, direction);
        
        // 检查攻击范围内是否有敌方单位
        this.findAndHighlightTarget(groupId);
    }

    /** 标记投掷者阵型本回合已攻击（同步阵型对象状态） */
    markGroupAttackUsed(groupId) {
        this.usedThisTurn.add(groupId);
        const group = this.throwerGroups.get(groupId);
        if (group && this.game.formationManager && this.game.formationManager.markFormationAttack) {
            const player = group.player || (group.throwerPieces && group.throwerPieces[0] && group.throwerPieces[0].player);
            this.game.formationManager.markFormationAttack('thrower', player, group.throwerPieces);
        }
    }

    // 查找并高亮最近的敌方单位
    findAndHighlightTarget(groupId) {
        const group = this.throwerGroups.get(groupId);
        if (!group) return;

        // 在攻击范围内寻找最近的敌方单位
        let closestTarget = null;
        let minDistance = Infinity;

        for (const pos of group.attackRange) {
            const piece = this.game.grid[pos.row][pos.col];
            if (piece && piece.player !== group.player) {
                // 计算到目标中心位置的平均距离
                let minToTargets = Infinity;
                for (const targetPos of group.targetPositions) {
                    const distance = Math.abs(pos.row - targetPos.row) + Math.abs(pos.col - targetPos.col);
                    if (distance < minToTargets) {
                        minToTargets = distance;
                    }
                }

                if (minToTargets < minDistance) {
                    minDistance = minToTargets;
                    closestTarget = { piece, pos, distance: minToTargets };
                }
            }
        }

        if (closestTarget) {
            // 高亮最近的目标
            this.highlightTarget(closestTarget.pos.row, closestTarget.pos.col);
            this.activeTargets.set(groupId, closestTarget);
        }
    }

    // 高亮目标单位
    highlightTarget(row, col) {
        // 清除之前的高亮
        if (this.highlightedTarget) {
            this.removeHighlight(this.highlightedTarget.row, this.highlightedTarget.col);
        }

        // 设置新的高亮
        const cell = this.game.getCellElement(row, col);
        if (cell) {
            const pieceElement = cell.querySelector('.piece');
            if (pieceElement) {
                pieceElement.classList.add('thrower-target-highlight');
                this.highlightedTarget = { row, col };
            }
        }
    }

    // 移除高亮
    removeHighlight(row, col) {
        const cell = this.game.getCellElement(row, col);
        if (cell) {
            const pieceElement = cell.querySelector('.piece');
            if (pieceElement) {
                pieceElement.classList.remove('thrower-target-highlight');
            }
        }
    }

    // 清除之前的目标高亮
    clearPreviousTargets() {
        if (this.highlightedTarget) {
            this.removeHighlight(this.highlightedTarget.row, this.highlightedTarget.col);
            this.highlightedTarget = null;
        }
        this.activeTargets.clear();
        
        // 清除投掷者攻击范围指示器
        this.clearThrowerAttackRange();
    }

    // 检查是否可以攻击目标
    canAttackTarget(row, col) {
        // 检查点击的位置是否有敌方单位或敌方基地
        const clickedPiece = this.game.grid[row][col];
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const enemyPlayer = currentPlayer === 1 ? 2 : 1;

        // 检查是否是敌方单位
        if (clickedPiece && !clickedPiece.isDead && clickedPiece.player !== currentPlayer) {
            // 检查点击的敌方单位是否在任何投掷者组合的攻击范围内
            for (const [groupId, group] of this.throwerGroups.entries()) {
                if (this.usedThisTurn.has(groupId)) {
                    continue; // 跳过已使用的组合
                }
                
                // 检查点击的敌方单位是否在该组合的攻击范围内
                const isInRange = group.attackRange.some(rangePos => 
                    rangePos.row === row && rangePos.col === col
                );

                if (isInRange) {
                    const result = { 
                        canAttack: true, 
                        groupId: groupId,
                        targetRow: row,  // 直接使用点击的敌方单位位置
                        targetCol: col,
                        direction: group.direction || 'horizontal'
                    };
                    
                    return result;
                }
        
            }
        }
        
        // 检查是否是敌方基地（无论该位置是否有单位）
        if (this.game.isPositionInBase(row, col, enemyPlayer)) {
            // 检查是否在任何投掷者组合的攻击范围内
            for (const [groupId, group] of this.throwerGroups.entries()) {
                if (this.usedThisTurn.has(groupId)) {
                    continue; // 跳过已使用的组合
                }
                
                // 检查基地位置是否在该组合的攻击范围内
                const isInRange = group.attackRange.some(rangePos => 
                    rangePos.row === row && rangePos.col === col
                );

                if (isInRange) {
                    const result = { 
                        canAttack: true, 
                        groupId: groupId,
                        targetRow: row,
                        targetCol: col,
                        isBase: true,  // 标记这是对基地的攻击
                        direction: group.direction || 'horizontal'
                    };
                    
                    return result;
                }
        
            }
        }
        
        // 检查是否是敌方训练营
        const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(row, col);
        if (trainingCamp && trainingCamp.player === enemyPlayer) {
            // 检查是否在任何投掷者组合的攻击范围内
            for (const [groupId, group] of this.throwerGroups.entries()) {
                if (this.usedThisTurn.has(groupId)) {
                    continue; // 跳过已使用的组合
                }
                
                // 检查训练营位置是否在该组合的攻击范围内
                const isInRange = group.attackRange.some(rangePos => 
                    rangePos.row === row && rangePos.col === col
                );

                if (isInRange) {
                    const result = { 
                        canAttack: true, 
                        groupId: groupId,
                        targetRow: row,
                        targetCol: col,
                        isTrainingCamp: true,  // 标记这是对训练营的攻击
                        trainingCampId: trainingCamp.id,
                        direction: group.direction || 'horizontal'
                    };
                    
                    return result;
                }
        
            }
        }
        
        return { canAttack: false, groupId: null };
    }
    
    // 在攻击范围内找到距离攻击方阵中心最近的敌方单位
    findNearestEnemyInRange(groupId) {
        const group = this.throwerGroups.get(groupId);
        if (!group) {
            console.warn('⚠️ 未找到指定的投掷者组合:', groupId);
            return null;
        }
        

        
        let nearestEnemy = null;
        let minDistance = Infinity;
        
        // 清除之前的高亮
        const oldHighlights = document.querySelectorAll('.thrower-nearest-target');

        oldHighlights.forEach(el => el.classList.remove('thrower-nearest-target'));
        
        // 遍历攻击范围内的所有位置
        let enemyCount = 0;
        for (const rangePos of group.attackRange) {
            const piece = this.game.grid[rangePos.row][rangePos.col];
            
            // 检查是否是敌方单位
            if (piece && piece.player !== group.player) {
                enemyCount++;
                // 计算到攻击方阵中心位置的最小距离
                let minToTargets = Infinity;
                for (const targetPos of group.targetPositions) {
                    const distance = Math.abs(rangePos.row - targetPos.row) + Math.abs(rangePos.col - targetPos.col);
                    if (distance < minToTargets) {
                        minToTargets = distance;
                    }
                }
                
        
                
                // 找到距离攻击方阵中心最近的敌方单位
                if (minToTargets < minDistance) {
                    minDistance = minToTargets;
                    nearestEnemy = { row: rangePos.row, col: rangePos.col };
                }
            }
        }
        

        
        // 高亮显示最近的敌方单位
        if (nearestEnemy) {


            
            const cell = this.game.getCellElement(nearestEnemy.row, nearestEnemy.col);
            if (cell) {
                const pieceElement = cell.querySelector('.piece');
                if (pieceElement) {
                    pieceElement.classList.add('thrower-nearest-target');

                }
            }
        } else {

        }
        
        if (console && typeof console.groupEnd === 'function') console.groupEnd();
        return nearestEnemy;
    }
    
    // 重新计算并显示新的最近敌人（攻击后调用）
    updateNearestEnemyDisplay() {
        let activeCount = 0;
        // 遍历所有可用的投掷者组合
        for (const [groupId, group] of this.throwerGroups.entries()) {
            if (this.usedThisTurn.has(groupId)) {
                continue; // 跳过已使用的组合
            }

            activeCount++;
            
            // 清除之前的高亮
            const oldHighlights = document.querySelectorAll('.thrower-nearest-target');

            oldHighlights.forEach(el => el.classList.remove('thrower-nearest-target'));
            
            // 找到最近的敌人并高亮显示
            this.findNearestEnemyInRange(groupId);
        }
    }

    // 执行投掷者攻击
    executeThrowerAttack(targetRow, targetCol, groupId) {

        
        // 调试：检查接收到的参数


        
        // 检查是否是基地攻击（先检查基地攻击，因为基地位置可能没有单位）
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const enemyPlayer = currentPlayer === 1 ? 2 : 1;
        
        const isBase = this.game.isPositionInBase(targetRow, targetCol, enemyPlayer);
        
        if (isBase) {
            // 对基地的攻击 - 播放投掷物动画后执行攻击
            const group = this.throwerGroups.get(groupId);
            if (!group) {
                return false;
            }
            
            if (this.usedThisTurn.has(groupId)) {
                return false;
            }
            
            // 创建投掷物动画
            this.createProjectileAnimation(group.targetPositions, targetRow, targetCol, () => {
                // 投掷物到达目标后执行基地攻击逻辑（统一走 AttackManager：扣基地护甲/血 +
                // 发 attack 事件/意图，服务端才能重放；旧实现直接 damageBase 没有任何广播 → 联机漏上传）
                this._resolveThrowerHit(targetRow, targetCol, group, groupId);
                
                // 检查游戏是否结束
                this.game.checkGameEnd();
                
                // 更新游戏信息
                this.game.updateGameInfo();
            });
            
            return true;
        }
        
        // 检查是否是训练营攻击
        const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(targetRow, targetCol);
        if (trainingCamp && trainingCamp.player === enemyPlayer) {
            const group = this.throwerGroups.get(groupId);
            if (!group) {
                return false;
            }
            
            if (this.usedThisTurn.has(groupId)) {
                return false;
            }
            
            // 创建投掷物动画
            this.createProjectileAnimation(group.targetPositions, targetRow, targetCol, () => {
                // 投掷物到达目标后执行训练营攻击逻辑（统一走 AttackManager：扣血 + attack 事件/意图）
                this._resolveThrowerHit(targetRow, targetCol, group, groupId);
                
                // 更新游戏信息
                this.game.updateGameInfo();
            });
            
            return true;
        }

        // 验证目标位置确实存在敌方单位（非基地攻击）
        const targetPiece = this.game.grid[targetRow][targetCol];
        if (!targetPiece || targetPiece.isDead) {
            console.warn(`❌ 目标位置 (${targetRow}, ${targetCol}) 没有单位或单位已死亡`);
            // 再次检查所有投掷者组合的攻击范围内是否有敌方单位
            for (const [checkGroupId, group] of this.throwerGroups.entries()) {
                if (checkGroupId === groupId) {

                    for (const rangePos of group.attackRange) {
                        const checkPiece = this.game.grid[rangePos.row][rangePos.col];
                        if (checkPiece && checkPiece.player !== group.player) {

                        }
                    }
                }
            }
            if (console && typeof console.groupEnd === 'function') console.groupEnd();
            return false;
        }

        const group = this.throwerGroups.get(groupId);
        if (!group) {
            console.warn('❌ 找不到对应的投掷者组合:', groupId);
            if (console && typeof console.groupEnd === 'function') console.groupEnd();
            return false;
        }
        
        if (this.usedThisTurn.has(groupId)) {
            console.warn('❌ 该投掷者组合本回合已使用:', groupId);
            if (console && typeof console.groupEnd === 'function') console.groupEnd();
            return false;
        }

        // 不再检查目标是否在攻击范围内，因为目标是由系统自动选择的最近敌方单位



        // 创建投掷物动画
        this.createProjectileAnimation(group.targetPositions, targetRow, targetCol, () => {
            // 投掷物到达目标后执行攻击逻辑
            this.performAttack(targetRow, targetCol, targetPiece, group, groupId);
        });
        
        return true;
    }
    
    // 创建投掷物动画
    createProjectileAnimation(startPositions, targetRow, targetCol, onHit) {
        const piecesLayer = document.getElementById('pieces-layer');
        const cellSize = 30; // 每个格子30px（调整为新 grid size）
        const gap = 2; // 格子间距1px（调整为新 gap size）
        const pitch = cellSize + gap;
        
        // 计算目标位置的中心点（格距 32px，中心 = 格左上 + 16）
        const targetX = targetCol * pitch + pitch / 2;
        const targetY = targetRow * pitch + pitch / 2;
        
        // 为每个起始位置创建投掷物
        startPositions.forEach((startPos, index) => {
            const startX = startPos.col * pitch + pitch / 2;
            const startY = startPos.row * pitch + pitch / 2;
            
            // 创建投掷物元素
            const projectile = document.createElement('div');
            projectile.className = 'thrower-projectile';
            projectile.style.left = startX + 'px';
            projectile.style.top = startY + 'px';
            
            piecesLayer.appendChild(projectile);
            
            // 延迟发射，让投掷物依次飞出
            setTimeout(() => {
                // 计算投掷物轨迹
                const deltaX = targetX - startX;
                const deltaY = targetY - startY;
                const distance = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
                const duration = Math.min(400, distance * 2); // 根据距离计算飞行时间
                
                // 设置动画
                projectile.style.transition = `left ${duration}ms cubic-bezier(0.25, 0.46, 0.45, 0.94), top ${duration}ms cubic-bezier(0.25, 0.46, 0.45, 0.94), transform ${duration}ms ease-in`;
                
                // 添加抛物线效果
                const midX = (startX + targetX) / 2;
                const midY = (startY + targetY) / 2 - 30; // 抛物线高度
                
                // 使用CSS动画实现抛物线
                projectile.animate([
                    { left: startX + 'px', top: startY + 'px', transform: 'scale(1)' },
                    { left: midX + 'px', top: midY + 'px', transform: 'scale(1.2)' },
                    { left: targetX + 'px', top: targetY + 'px', transform: 'scale(0.5)' }
                ], {
                    duration: duration,
                    easing: 'cubic-bezier(0.25, 0.46, 0.45, 0.94)'
                }).onfinish = () => {
                    // 移除投掷物
                    if (projectile.parentNode) {
                        projectile.parentNode.removeChild(projectile);
                    }
                    
                    // 最后一个投掷物到达时执行攻击
                    if (index === startPositions.length - 1) {
                        onHit();
                    }
                };
            }, index * 100); // 每个投掷物延迟100ms发射
        });
    }
    
    // 创建爆炸效果
    createExplosionEffect(row, col) {
        const piecesLayer = document.getElementById('pieces-layer');
        const cellSize = 30; // 每个格子30px（调整为新 grid size）
        const gap = 2; // 格子间距1px（调整为新 gap size）
        
        // 计算爆炸位置的中心点
        const pitch = cellSize + gap;
        const centerX = col * pitch + pitch / 2;
        const centerY = row * pitch + pitch / 2;
        
        // 创建爆炸元素
        const explosion = document.createElement('div');
        explosion.className = 'thrower-explosion';
        explosion.style.left = centerX + 'px';
        explosion.style.top = centerY + 'px';
        
        piecesLayer.appendChild(explosion);
        
        // 动画结束后移除元素
        setTimeout(() => {
            if (explosion.parentNode) {
                explosion.parentNode.removeChild(explosion);
            }
        }, 400);
    }
    
    // 执行攻击逻辑
    performAttack(targetRow, targetCol, targetPiece, group, groupId) {
        // 创建爆炸效果
        this.createExplosionEffect(targetRow, targetCol);
        // 基地/训练营/单位统一走真实伤害管线（AttackManager）：旧实现 `this.applyDamage(...)` 在
        // ThrowerManager 上根本不存在 → 打单位直接 TypeError；且三条分支都不发 attack 事件/意图。
        // 统一后：单位→_processUnitHit（护甲/盾/状态/死亡+联机广播）；基地/训练营→_processBaseHit/
        // _processTrainingCampHit（装甲扣除 + 联机广播）。
        this._resolveThrowerHit(targetRow, targetCol, group, groupId);

        this.game.emitOperation('thrower_attack', { targetRow, targetCol, targetPiece });

        this.removeHighlight(targetRow, targetCol);
        this.highlightedTarget = null;

        // 检查是否还有其他可攻击目标
        setTimeout(() => {
            this.checkThrowerFormations();
            
            // 5. 攻击后重新计算并显示新的最近敌人

            this.updateNearestEnemyDisplay();
        }, 100);

        // 添加攻击成功视觉反馈
        this.showAttackSuccessFeedback(targetRow, targetCol);

        // 攻击完成后清理阵型状态
        // 为参与阵型的投掷者单位清理阵型状态
        if (group && group.throwerPieces) {
            for (const unit of group.throwerPieces) {
                if (unit && unit.formations) {
                    // 只删除当前投掷者阵型，保留其他阵型
                    const otherFormations = new Map();
                    for (const [id, type] of unit.formations) {
                        if (id !== groupId) {
                            otherFormations.set(id, type);
                        }
                    }
                    unit.formations = otherFormations;
                    
                    // 更新formationStatus标志
                    unit.formationStatus = unit.formations.size > 0;
                }
            }
        }

        if (console && typeof console.groupEnd === 'function') console.groupEnd();
        return true;
    }

    /**
     * 投掷者命中的统一结算（基地/训练营/单位/护盾保护格）。
     * - 本地：调用 AttackManager.executeAttack → 真实伤害管线；命中即通过 onlineSync.broadcast('attack')
     *   产生 1 条 attack intent（同一 tick 同攻击者由 OnlineSyncManager 去重）。
     * - 服务端：_dispatchAttack['thrower_civilian'] 重放同一管线并标记组/单位已用。
     * 旧实现的三条分支（base/camp 直接 damageBase/damageTrainingCamp，unit 调不存在的 applyDamage）
     * 都不发 intent → 本地掉血/掉甲而服务端从未重放。
     * @returns {number} 本次实际伤害（命中为 0 时也仍会发 intent）
     */
    _resolveThrowerHit(targetRow, targetCol, group, groupId) {
        if (!group || !Array.isArray(group.throwerPieces)) return 0;
        const attacker = group.throwerPieces.find(p => p && !p.isDead) || group.throwerPieces[0];
        if (!attacker) return 0;
        const am = this.game.attackManager;
        let total = 0;
        if (am && typeof am.executeAttack === 'function') {
            const result = am.executeAttack(attacker, [{ row: targetRow, col: targetCol }], {
                baseDamage: 6,
                isRangedAttack: true,
                showVisualEffect: false
            });
            total = result && typeof result.totalDamage === 'number' ? result.totalDamage : 0;
        } else {
            // 降级（测试桩/无 AttackManager）：保留旧行为，避免规则中断
            const currentPlayer = this.game.playerManager.currentPlayerId;
            const enemyPlayer = currentPlayer === 1 ? 2 : 1;
            if (this.game.isPositionInBase(targetRow, targetCol, enemyPlayer)) {
                this.game.damageBase(enemyPlayer, 6);
            } else {
                const camp = this.game.structureManager.isPositionInTrainingCamp(targetRow, targetCol);
                if (camp && camp.player === enemyPlayer) {
                    this.game.structureManager.damageTrainingCamp(camp.id, 6);
                } else {
                    const targetPiece = this.game.grid[targetRow] && this.game.grid[targetRow][targetCol];
                    if (targetPiece && this.game.battleManager) {
                        total = this.game.battleManager.applyDamageWithShieldProtection(targetPiece, 6, attacker.player, attacker, true) || 0;
                    }
                }
            }
        }
        // 无论伤害是否被护甲/盾完全吸收，这都是一次已执行的投掷攻击：标记组/成员已用
        this.markGroupAttackUsed(groupId);
        this.markThrowersAsUsed(group.throwerPieces);
        return total;
    }

    // 在回合开始时重置使用状态
    resetTurnUsage() {
        this.usedThisTurn.clear();
        this.usedThrowers.clear();
    }
    
    // 标记投掷者单位已攻击
    markThrowersAsUsed(throwerPieces) {
        for (const unit of throwerPieces) {
            if (unit) {
                const posKey = unit.id;
                this.usedThrowers.add(posKey);
            }
        }
    }

    // 在回合结束时清理
    clearOnTurnEnd() {
        this.clearPreviousTargets();
    }
    
    // 显示攻击成功反馈
    showAttackSuccessFeedback(row, col) {
        const cell = this.game.getCellElement(row, col);
        if (cell) {
            // 创建攻击反馈效果（CSS 视觉爆发，无 emoji）
            const feedback = document.createElement('div');
            feedback.className = 'attack-feedback';
            feedback.style.position = 'absolute';
            feedback.style.top = '50%';
            feedback.style.left = '50%';
            feedback.style.transform = 'translate(-50%, -50%)';
            feedback.style.width = '20px';
            feedback.style.height = '20px';
            feedback.style.borderRadius = '50%';
            feedback.style.background = 'radial-gradient(circle, rgba(255,200,50,0.9) 0%, rgba(255,80,0,0.6) 60%, rgba(255,0,0,0) 100%)';
            feedback.style.pointerEvents = 'none';
            feedback.style.animation = 'fadeOut 1s forwards';
            feedback.style.zIndex = '100';
            
            cell.appendChild(feedback);
            
            // 添加CSS动画样式（如果不存在）
            if (!document.getElementById('attack-feedback-style')) {
                const style = document.createElement('style');
                style.id = 'attack-feedback-style';
                style.textContent = `
                    @keyframes fadeOut {
                        0% { opacity: 1; transform: translate(-50%, -50%) scale(1); }
                        100% { opacity: 0; transform: translate(-50%, -50%) scale(1.5); }
                    }
                `;
                document.head.appendChild(style);
            }
            
            // 1秒后移除反馈元素
            setTimeout(() => {
                if (feedback.parentNode) {
                    feedback.parentNode.removeChild(feedback);
                }
            }, 1000);
        }
    }
    
    // 空格键执行投掷者攻击
    executeThrowerAttackWithSpace() {
        // 获取当前玩家的投掷者组合
        const availableGroups = [];
        for (const [groupId, group] of this.throwerGroups.entries()) {
            // 只获取当前玩家的组合，且未使用的组合
            if (!this.usedThisTurn.has(groupId) && group.player === this.game.playerManager.currentPlayerId) {
                availableGroups.push({groupId, group});
            }
        }
        
        if (availableGroups.length === 0) {
            return false;
        }
        
        // 查找最近的敌方单位或基地
        let nearestTarget = null;
        let minDistance = Infinity;
        let bestGroup = null;
        
        // 遍历所有可用的投掷者组合，寻找可攻击的最近敌人或基地
        for (const {groupId, group} of availableGroups) {
            // 遍历该组合的攻击范围
            for (const rangePos of group.attackRange) {
                const piece = this.game.grid[rangePos.row][rangePos.col];
                const enemyPlayer = group.player === 1 ? 2 : 1;
                
                // 检查是否是敌方单位
                if (piece && piece.player !== group.player) {
                    // 计算到攻击方阵中心的最小距离
                    let minToTargets = Infinity;
                    for (const targetPos of group.targetPositions) {
                        const distance = Math.abs(rangePos.row - targetPos.row) + Math.abs(rangePos.col - targetPos.col);
                        if (distance < minToTargets) {
                            minToTargets = distance;
                        }
                    }
                    
                    // 找到最近的敌人
                    if (minToTargets < minDistance) {
                        minDistance = minToTargets;
                        nearestTarget = { row: rangePos.row, col: rangePos.col };
                        bestGroup = { groupId, group };
                    }
                }
                
                // 检查是否是敌方基地（无论该位置是否有单位）
                else if (this.game.isPositionInBase(rangePos.row, rangePos.col, enemyPlayer)) {
                    // 计算到攻击方阵中心的最小距离
                    let minToTargets = Infinity;
                    for (const targetPos of group.targetPositions) {
                        const distance = Math.abs(rangePos.row - targetPos.row) + Math.abs(rangePos.col - targetPos.col);
                        if (distance < minToTargets) {
                            minToTargets = distance;
                        }
                    }
                    
                    // 找到最近的基地
                    if (minToTargets < minDistance) {
                        minDistance = minToTargets;
                        nearestTarget = { row: rangePos.row, col: rangePos.col };
                        bestGroup = { groupId, group };
                    }
                }
                
                // 检查是否是敌方训练营
                else {
                    const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(rangePos.row, rangePos.col);
                    if (trainingCamp && trainingCamp.player === enemyPlayer) {
                        // 计算到攻击方阵中心的最小距离
                        let minToTargets = Infinity;
                        for (const targetPos of group.targetPositions) {
                            const distance = Math.abs(rangePos.row - targetPos.row) + Math.abs(rangePos.col - targetPos.col);
                            if (distance < minToTargets) {
                                minToTargets = distance;
                            }
                        }
                        
                        // 找到最近的训练营
                        if (minToTargets < minDistance) {
                            minDistance = minToTargets;
                            nearestTarget = { row: rangePos.row, col: rangePos.col };
                            bestGroup = { groupId, group };
                        }
                    }
                }
            }
        }
        
        // 播放投掷者民夫的攻击动画（无论有没有敌人）
        this.playThrowerAttackAnimation(availableGroups);
        
        if (nearestTarget && bestGroup) {
            // 延迟执行攻击，让动画先播放
            setTimeout(() => {
                // 执行攻击
                const attackSuccess = this.executeThrowerAttack(
                    nearestTarget.row,
                    nearestTarget.col,
                    bestGroup.groupId
                );
                
                if (attackSuccess) {
                    // 更新游戏信息
                    this.game.updateGameInfo();
                    
                    // 重新检测攻击
                    this.game.checkForAttacks();
                }
            }, 300); // 等待300ms让动画播放
        }
        
        return nearestTarget !== null;
    }
    
    // 播放投掷者民夫的攻击动画
    playThrowerAttackAnimation(availableGroups) {
        // 为每个可用的投掷者组合播放攻击动画
        availableGroups.forEach(({groupId, group}) => {
            const throwerPieces = group.throwerPieces;
            
            // 查找攻击范围内且离自己最近的敌方目标（单位、基地或训练营）来确定攻击方向
            let nearestTarget = null;
            let minDistance = Infinity;
            
            // 只在攻击范围内查找目标
            for (const rangePos of group.attackRange) {
                const piece = this.game.grid[rangePos.row][rangePos.col];
                const enemyPlayer = group.player === 1 ? 2 : 1;
                let isTarget = false;
                
                // 检查是否是敌方单位
                if (piece && piece.player !== group.player) {
                    isTarget = true;
                }
                // 检查是否是敌方基地
                else if (this.game.structureManager.isPositionInBase(rangePos.row, rangePos.col, enemyPlayer)) {
                    isTarget = true;
                }
                // 检查是否是敌方训练营
                else {
                    const trainingCamp = this.game.structureManager.isPositionInTrainingCamp(rangePos.row, rangePos.col);
                    if (trainingCamp && trainingCamp.player === enemyPlayer) {
                        isTarget = true;
                    }
                }
                
                if (isTarget) {
                    // 计算到攻击方阵中心的最小距离
                    let minToTargets = Infinity;
                    for (const targetPos of group.targetPositions) {
                        const distance = Math.abs(rangePos.row - targetPos.row) + 
                                      Math.abs(rangePos.col - targetPos.col);
                        if (distance < minToTargets) {
                            minToTargets = distance;
                        }
                    }
                    
                    // 找到攻击范围内最近的目标
                    if (minToTargets < minDistance) {
                        minDistance = minToTargets;
                        nearestTarget = rangePos;
                    }
                }
            }
            
            // 确定是否需要镜像翻转（目标在左侧）
            let shouldFlip = false;
            if (nearestTarget) {
                // 检查目标是否在投掷者的左侧
                const avgThrowerCol = throwerPieces.reduce((sum, pos) => sum + pos.col, 0) / throwerPieces.length;
                shouldFlip = nearestTarget.col < avgThrowerCol;
            }
            
            // 为每个投掷者民夫播放攻击动画
            throwerPieces.forEach((throwerPos) => {
                const piece = this.game.grid[throwerPos.row][throwerPos.col];
                if (piece && piece.type === 'thrower_civilian') {
                    this.animateThrowerPiece(piece, shouldFlip);
                }
            });
        });
    }
    
    // 为单个投掷者民夫播放攻击动画
    animateThrowerPiece(piece, shouldFlip) {
        const piecesLayer = document.getElementById('pieces-layer');
        const pieceElement = piecesLayer.querySelector(`.piece[data-row="${piece.row}"][data-col="${piece.col}"]`);
        
        if (!pieceElement) return;
        
        const player = piece.player;
        const frameDuration = 50; // 每帧50ms，更快
        
        // 如果需要镜像翻转，先翻转单位（立即翻转，无动画效果）
        if (shouldFlip) {
            pieceElement.style.transform = 'scaleX(-1)';
        }
        
        // 播放6帧攻击动画
        let currentFrame = 1;
        const animationInterval = setInterval(() => {
            if (currentFrame > 6) {
                // 动画结束，恢复原状并回到第一帧
                clearInterval(animationInterval);
                pieceElement.style.transform = '';
                
                // 回到第一帧
                const firstFrameImage = player === 1 
                    ? `images/player_1_thrower_flash/player_1_thrower_1.png`
                    : `images/player_2_thrower_flash/player_2_thrower_1.png`;
                pieceElement.style.backgroundImage = `url(${firstFrameImage})`;
                return;
            }
            
            // 切换到当前帧
            const frameImage = player === 1 
                ? `images/player_1_thrower_flash/player_1_thrower_${currentFrame}.png`
                : `images/player_2_thrower_flash/player_2_thrower_${currentFrame}.png`;
            
            pieceElement.style.backgroundImage = `url(${frameImage})`;
            currentFrame++;
        }, frameDuration);
    }
    
    // 创建投掷者攻击范围指示器（统一为细胞内标准 attack-indicator 画法）
    markThrowerAttackBox(attackRange, player, direction = 'horizontal') {
        for (const pos of attackRange) {
            // 去重：检查相同位置的指示器是否存在
            const existing = document.querySelectorAll('.thrower-attack-indicator[data-row="' + pos.row + '"][data-col="' + pos.col + '"]');
            if (existing.length > 0) continue;

            const cell = this.game.getCellElement(pos.row, pos.col);
            if (!cell) continue;

            const indicator = document.createElement('div');
            indicator.className = 'attack-indicator thrower-attack-indicator';
            indicator.dataset.row = pos.row;
            indicator.dataset.col = pos.col;
            indicator.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;pointer-events:none;z-index:5;opacity:0.6;border-style:dashed';

            if (direction === 'vertical') {
                indicator.style.backgroundColor = 'rgba(255, 153, 0, 0.15)';
                indicator.style.borderColor = '#ff9900';
            } else {
                indicator.style.backgroundColor = 'rgba(255, 0, 0, 0.15)';
                indicator.style.borderColor = '#ff0000';
            }
            indicator.style.borderWidth = '2px';

            cell.appendChild(indicator);
        }
    }
    
    // 清除投掷者攻击范围指示器
    clearThrowerAttackRange() {
        // 只清除投掷者攻击范围指示器，保留其他类型的攻击框
        const throwerIndicators = document.querySelectorAll('.thrower-attack-indicator');
        throwerIndicators.forEach(indicator => indicator.remove());
    }

    // 兼容标准接口：显示攻击指示器
    showAttackIndicators(piece) {
        this.checkThrowerFormations();
    }
}

// 导出模块
window.ThrowerManager = ThrowerManager;
