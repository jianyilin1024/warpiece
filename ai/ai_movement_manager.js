/**
 * AIMovementManager - AI移动管理器
 * 负责AI单位的移动决策和执行
 * 整合控制范围计算、路径规划和移动执行
 */
class AIMovementManager {
    constructor(game) {
        this.game = game;
        this.aiManager = game.aiManager;
        // movementManager 在 managers 数组中的位置 (index #16) 比本类 (index #6) 靠后，
        // 不能在构造函数中按值缓存，必须通过 this.game 惰性访问
        this.gridManager = game.gridManager;
        
        // 移动决策缓存
        this.moveCache = new Map();
        this.lastDecisionRound = -1;
    }

    /**
     * 执行AI回合的所有移动
     * 这是AI移动的主入口
     */
    async executeAIMoves() {
        const aiPlayer = this.game.playerManager.currentPlayerId;
        // // (console.log removed)
        
        // 获取战场快照
        const snapshot = this.aiManager.buildBattleSnapshot();
        
        // === 阶段0：先尝试所有单位的主动攻击（移动前攻击） ===
        // 阵型单位（spearman/sword_warrior）由 _tryUnitAttack 内部跳过，此处无需重复
        const initialUnits = snapshot.myUnits.filter(u => !u.isDead);
        for (const unitInfo of initialUnits) {
            const piece = this._getPieceFromInfo(unitInfo);
            if (!piece || piece.isDead) continue;
            
            const attacked = await this._tryAttackFromCurrentPosition(piece);
            if (attacked) {
                // 攻击后更新快照（敌人可能已死亡）
                await this._delay(500);
            }
        }
        
        // 获取可移动的单位（按优先级排序）
        const movableUnits = this._getMovableUnits(snapshot);
        
        if (movableUnits.length === 0) {
            // // (console.log removed)
            return;
        }
        
        // 为每个单位决定移动
        for (const unitInfo of movableUnits) {
            // 检查是否还有行动点
            const currentAP = this.game.playerManager.getActionPoints(aiPlayer);
            if (currentAP <= 0) {
                // // (console.log removed)
                break;
            }
            
            // 获取单位当前状态
            const piece = this._getPieceFromInfo(unitInfo);
            if (!piece || piece.isDead) continue;
            
            // 检查单位是否还能移动
            if (unitInfo.hasMovedThisTurn && !this._canMoveAgain(piece)) {
                continue;
            }
            
            // 决定移动目标
            const moveDecision = this._decideMoveTarget(unitInfo, snapshot);
            
            if (moveDecision && moveDecision.targetRow !== undefined) {
                // 调试：记录AI移动信息
                let formationStr = '无阵型';
                if (piece.formations && piece.formations.size > 0) {
                    const forms = [];
                    for (const [fid, ftype] of piece.formations) {
                        forms.push(`${ftype}[${fid}]`);
                    }
                    formationStr = forms.join(', ');
                }
                console.log(
                    `[AI调试] P${piece.player} ${piece.type}#${piece.id} (${piece.row},${piece.col}) ` +
                    `→ 移动到 (${moveDecision.targetRow},${moveDecision.targetCol}) | 阵型: ${formationStr}`
                );
                await this._executeMove(piece, moveDecision);
                
                // 更新快照（因为单位位置已改变）
                snapshot.myUnits = snapshot.myUnits.map(u => {
                    if (u.id === unitInfo.id) {
                        return { ...u, row: moveDecision.targetRow, col: moveDecision.targetCol };
                    }
                    return u;
                });
            }
            
            // 添加延迟，让移动有节奏感
            await this._delay(300);
        }
        
        // 所有单位移动完毕，触发阵型攻击检测
        if (this.game.formationManager) {
            // // (console.log removed)
            this.game.formationManager.checkAllFormations(aiPlayer);
        }
        
        // // (console.log removed)
    }

    /**
     * 获取可移动的单位列表，按优先级排序
     */
    _getMovableUnits(snapshot) {
        const movable = snapshot.myUnits.filter(unit => {
            // 检查单位是否还有移动能力
            if (unit.isDead) return false;
            
            // 检查是否有足够的行动点
            const cost = unit.moveActionCost || 1;
            return snapshot.myActionPoints >= cost;
        });
        
        // 按优先级排序：高价值单位优先，近战单位优先
        return movable.sort((a, b) => {
            // 优先移动能攻击到敌人的单位
            const aCanAttack = a.attackRange && a.attackRange.size > 0;
            const bCanAttack = b.attackRange && b.attackRange.size > 0;
            if (aCanAttack !== bCanAttack) return bCanAttack - aCanAttack;
            
            // 然后按单位类型价值排序
            const valueOrder = {
                'mage': 100, 'healer': 90, 'ballista': 85,
                'knight': 80, 'elephant_warrior': 75, 'cavalry': 70,
                'knight_apprentice': 60, 'shield_bearer': 55,
                'spearman': 50, 'strongman': 45, 'sword_warrior': 40,
                'axe_warrior': 35, 'archer': 30, 'crossbowman': 30,
                'thrower_civilian': 25, 'armor_destroyer': 20,
                'strong_civilian': 15, 'civilian': 10, 'swift_civilian': 10
            };
            
            return (valueOrder[b.type] || 0) - (valueOrder[a.type] || 0);
        });
    }

    /**
     * 决定单位的移动目标
     * 这是AI移动决策的核心算法
     */
    _decideMoveTarget(unitInfo, snapshot) {
        const currentRow = unitInfo.row;
        const currentCol = unitInfo.col;

        const isFormationSeeking = this._isFormationCapable(unitInfo) && !unitInfo.hasFormation;

        let controlRange = unitInfo.controlRangeMap;
        if (!controlRange || controlRange.size === 0) {
            controlRange = this._computeSimpleMoveRange(unitInfo);
        }
        if (!controlRange || controlRange.size === 0) {
            return null;
        }

        let idealFormationCells = null;
        if (isFormationSeeking) {
            idealFormationCells = this._findIdealFormationCells(unitInfo, snapshot);
        }

        const candidates = [];

        for (const [key, steps] of controlRange.entries()) {
            const [row, col] = key.split(',').map(Number);

            if (row === currentRow && col === currentCol) continue;

            if (!this._isValidMoveTarget(row, col, unitInfo)) continue;

            const score = this._evaluateMovePosition(row, col, unitInfo, snapshot, steps, isFormationSeeking, idealFormationCells);

            candidates.push({
                targetRow: row,
                targetCol: col,
                steps,
                score
            });
        }

        if (candidates.length === 0) {
            return null;
        }

        candidates.sort((a, b) => b.score - a.score);
        const selected = candidates[0];

        const mode = isFormationSeeking ? ' [寻阵]' : '';
        // // (console.log removed)

        return selected;
    }

    _isFormationCapable(unitInfo) {
        if (!unitInfo) return false;
        const canForm = this.game.gridManager._canUnitFormFormation({ type: unitInfo.type });
        if (canForm) return true;
        const snakeTypes = new Set(['archer', 'crossbowman']);
        return snakeTypes.has(unitInfo.type);
    }

    _findIdealFormationCells(unitInfo, snapshot) {
        const cells = new Set();
        const myType = unitInfo.type;
        const playerId = snapshot.myPlayer;

        if (myType === 'spearman') {
            this._findSpearmanWedgeCells(cells, unitInfo, snapshot);
        }

        if (myType === 'archer' || myType === 'crossbowman') {
            this._findSnakeFormationCells(cells, unitInfo, snapshot);
        }

        this._findTraditionalFormationCells(cells, unitInfo, snapshot);

        return cells;
    }

    _findSpearmanWedgeCells(cells, unitInfo, snapshot) {
        const myType = 'spearman';
        const playerId = snapshot.myPlayer;

        const otherSpearmen = snapshot.myUnits.filter(u =>
            u.id !== unitInfo.id && u.type === myType && !u.isDead
        );

        const dirs = [[-1,0],[1,0],[0,-1],[0,1]];
        const allDirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];
        const wedgePositions = [];

        for (const ally of otherSpearmen) {
            for (let dr = -1; dr <= 0; dr++) {
                for (let dc = -1; dc <= 0; dc++) {
                    const br = dr === -1 ? ally.row + dr : ally.row;
                    const bc = dc === -1 ? ally.col + dc : ally.col;
                    const boxR = Math.min(ally.row, ally.row + dr);
                    const boxC = Math.min(ally.col, ally.col + dc);
                    if (boxR < 0 || boxR >= this.game.gridSizeY - 1 ||
                        boxC < 0 || boxC >= this.game.gridSizeX - 1) continue;

                    let wedgeEmptyR = -1, wedgeEmptyC = -1;
                    let spearCount = 0;
                    const invalid = { currentBlocked: false };

                    for (let r = boxR; r <= boxR + 1; r++) {
                        for (let c = boxC; c <= boxC + 1; c++) {
                            const p = this.game.grid[r][c];
                            if (p && !p.isDead && p.player === playerId && p.type === 'spearman') {
                                spearCount++;
                                wedgePositions.push({ row: r, col: c });
                            } else if (!p || p.isDead) {
                                if (wedgeEmptyR === -1) {
                                    wedgeEmptyR = r;
                                    wedgeEmptyC = c;
                                } else {
                                    invalid.currentBlocked = true;
                                }
                            // ★ 修复：敌方单位不阻挡楔形阵型
                            } else if (p && !p.isDead && p.player !== playerId) {
                                // 敌方单位在2×2框内不阻挡阵型
                            }
                        }
                    }

                    if (invalid.currentBlocked) continue;
                    if (spearCount !== 2) continue;
                    if (wedgeEmptyR === -1 || wedgeEmptyC === -1) continue;

                    for (const [ddr, ddc] of dirs) {
                        const nr = wedgeEmptyR + ddr;
                        const nc = wedgeEmptyC + ddc;
                        if (nr < 0 || nr >= this.game.gridSizeY || nc < 0 || nc >= this.game.gridSizeX) continue;

                        const existing = this.game.grid[nr][nc];
                        if (existing && !existing.isDead) continue;
                        if (this.occupied && this.occupied.has(`${nr},${nc}`)) continue;

                        const cd = this.gridManager.getCellData(nr, nc);
                        if (!cd || !this.gridManager.isTerrainPassable(cd)) continue;

                        cells.add(`${nr},${nc}`);
                    }
                }
            }
        }

        for (const ally of otherSpearmen) {
            const ar = ally.row;
            const ac = ally.col;
            for (const [ddr, ddc] of allDirs) {
                const nr = ar + ddr;
                const nc = ac + ddc;
                if (nr < 0 || nr >= this.game.gridSizeY || nc < 0 || nc >= this.game.gridSizeX) continue;

                const existing = this.game.grid[nr][nc];
                if (existing && !existing.isDead) continue;
                if (this.occupied && this.occupied.has(`${nr},${nc}`)) continue;

                const cd = this.gridManager.getCellData(nr, nc);
                if (!cd || !this.gridManager.isTerrainPassable(cd)) continue;

                const br = Math.min(ar, nr);
                const bc = Math.min(ac, nc);
                if (br < 0 || br >= this.game.gridSizeY - 1 || bc < 0 || bc >= this.game.gridSizeX - 1) continue;

                let thirdSpearman = false;
                let validWedge = true;
                for (let r = br; r <= br + 1; r++) {
                    for (let c = bc; c <= bc + 1; c++) {
                        if (r === ar && c === ac) continue;
                        if (r === nr && c === nc) continue;
                        const p = this.game.grid[r][c];
                        if (p && !p.isDead && p.player === playerId && p.type === 'spearman') {
                            thirdSpearman = true;
                        } else if (p && !p.isDead && p.player === playerId) {
                            validWedge = false;
                        // ★ 修复：敌方单位不阻挡楔形阵型
                        } else if (p && !p.isDead && p.player !== playerId) {
                            // 敌方单位在2×2框内不阻挡阵型
                        }
                    }
                }
                if (validWedge && thirdSpearman) {
                    cells.add(`${nr},${nc}`);
                }
            }
        }
    }

    _findSnakeFormationCells(cells, unitInfo, snapshot) {
        const playerId = snapshot.myPlayer;
        const row = unitInfo.row;
        const col = unitInfo.col;

        const myUnits = snapshot.myUnits.filter(u => !u.isDead);

        const horizontalLines = new Map();
        for (const u of myUnits) {
            const key = `h_${u.row}`;
            if (!horizontalLines.has(key)) horizontalLines.set(key, []);
            horizontalLines.get(key).push(u.col);
        }

        for (const [key, cols] of horizontalLines) {
            cols.sort((a, b) => a - b);
            const r = parseInt(key.split('_')[1]);
            for (let i = 0; i < cols.length - 1; i++) {
                if (cols[i + 1] - cols[i] === 2) {
                    const gapCol = cols[i] + 1;
                    if (gapCol === col && Math.abs(r - row) === 0) {
                        const cd = this.gridManager.getCellData(r, gapCol);
                        if (cd && this.gridManager.isTerrainPassable(cd)) {
                            cells.add(`${r},${gapCol}`);
                        }
                    }
                }
            }
        }

        const verticalLines = new Map();
        for (const u of myUnits) {
            const key = `v_${u.col}`;
            if (!verticalLines.has(key)) verticalLines.set(key, []);
            verticalLines.get(key).push(u.row);
        }

        for (const [key, rows] of verticalLines) {
            rows.sort((a, b) => a - b);
            const c = parseInt(key.split('_')[1]);
            for (let i = 0; i < rows.length - 1; i++) {
                if (rows[i + 1] - rows[i] === 2) {
                    const gapRow = rows[i] + 1;
                    if (gapRow === row && Math.abs(c - col) === 0) {
                        const cd = this.gridManager.getCellData(gapRow, c);
                        if (cd && this.gridManager.isTerrainPassable(cd)) {
                            cells.add(`${gapRow},${c}`);
                        }
                    }
                }
            }
        }

        for (const u of myUnits) {
            if (u.id === unitInfo.id) continue;
            if (Math.abs(u.row - row) === 1 && u.col === col) {
                if (!this.game.grid[row][col] || this.game.grid[row][col] === null) continue;
            }
            if (u.row === row && Math.abs(u.col - col) === 1) {
                if (!this.game.grid[row][col] || this.game.grid[row][col] === null) continue;
            }

            if (Math.abs(u.row - row) === 0 && Math.abs(u.col - col) <= 2) {
                const startC = Math.min(col, u.col);
                const endC = Math.max(col, u.col);
                let allPassable = true;
                let samePlayerCount = 0;
                for (let c = startC; c <= endC; c++) {
                    const p = this.game.grid[row][c];
                    if (p && !p.isDead && p.player === playerId) {
                        samePlayerCount++;
                    } else if (p && !p.isDead) {
                        allPassable = false;
                    } else {
                        const cd = this.gridManager.getCellData(row, c);
                        if (!cd || !this.gridManager.isTerrainPassable(cd)) {
                            allPassable = false;
                        }
                    }
                }
                if (allPassable && samePlayerCount >= 2) {
                    cells.add(`${u.row},${u.col}`);
                }
            }

            if (Math.abs(u.col - col) === 0 && Math.abs(u.row - row) <= 2) {
                const startR = Math.min(row, u.row);
                const endR = Math.max(row, u.row);
                let allPassable = true;
                let samePlayerCount = 0;
                for (let r = startR; r <= endR; r++) {
                    const p = this.game.grid[r][col];
                    if (p && !p.isDead && p.player === playerId) {
                        samePlayerCount++;
                    } else if (p && !p.isDead) {
                        allPassable = false;
                    } else {
                        const cd = this.gridManager.getCellData(r, col);
                        if (!cd || !this.gridManager.isTerrainPassable(cd)) {
                            allPassable = false;
                        }
                    }
                }
                if (allPassable && samePlayerCount >= 2) {
                    cells.add(`${u.row},${u.col}`);
                }
            }
        }
    }

    _findTraditionalFormationCells(cells, unitInfo, snapshot) {
        const myType = unitInfo.type;
        const playerId = snapshot.myPlayer;

        const sameTypeAllies = snapshot.myUnits.filter(u =>
            u.id !== unitInfo.id && u.type === myType && !u.isDead
        );

        for (const ally of sameTypeAllies) {
            for (let dr = -1; dr <= 0; dr++) {
                for (let dc = -1; dc <= 0; dc++) {
                    const boxRow = ally.row + dr;
                    const boxCol = ally.col + dc;
                    if (boxRow < 0 || boxRow >= this.game.gridSizeY - 1 ||
                        boxCol < 0 || boxCol >= this.game.gridSizeX - 1) continue;

                    const localR = ally.row - boxRow;
                    const localC = ally.col - boxCol;
                    const diagR = 1 - localR;
                    const diagC = 1 - localC;
                    const tr = boxRow + diagR;
                    const tc = boxCol + diagC;

                    const cd = this.gridManager.getCellData(tr, tc);
                    if (!cd || !this.gridManager.isTerrainPassable(cd)) continue;
                    const occupant = this.game.grid[tr][tc];
                    if (occupant && !occupant.isDead) continue;

                    const other1 = this.game.grid[boxRow + localR][boxCol + (1 - localC)];
                    const other2 = this.game.grid[boxRow + (1 - localR)][boxCol + localC];

                    let blocked = false;
                    for (const p of [other1, other2]) {
                        // ★ 修复：敌方单位不阻挡阵型，只检查己方非同类单位
                        if (p && !p.isDead && p.player === playerId && p.type !== myType) { blocked = true; break; }
                    }
                    if (blocked) continue;

                    const cd1 = this.gridManager.getCellData(boxRow + localR, boxCol + (1 - localC));
                    const cd2 = this.gridManager.getCellData(boxRow + (1 - localR), boxCol + localC);
                    if ((cd1 && !this.gridManager.isTerrainPassable(cd1)) ||
                        (cd2 && !this.gridManager.isTerrainPassable(cd2))) continue;

                    cells.add(`${tr},${tc}`);
                }
            }
        }
    }

    /**
     * 当单位的正式控制范围为空时，基于移动速度计算简易移动范围
     * 解决可组阵型但未在阵型中的单位无法移动的问题
     */
    _computeSimpleMoveRange(unitInfo) {
        const range = new Map();
        const speed = unitInfo.moveSpeed || 3;
        const startRow = unitInfo.row;
        const startCol = unitInfo.col;

        range.set(`${startRow},${startCol}`, 0);

        const queue = [{ r: startRow, c: startCol, s: 0 }];
        const visited = new Set();
        visited.add(`${startRow},${startCol}`);
        const dirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];

        while (queue.length > 0) {
            const { r, c, s } = queue.shift();
            if (s >= speed) continue;

            for (const [dr, dc] of dirs) {
                const nr = r + dr;
                const nc = c + dc;
                const key = `${nr},${nc}`;
                if (visited.has(key)) continue;

                if (nr < 0 || nr >= this.game.gridSizeY || nc < 0 || nc >= this.game.gridSizeX) continue;

                const cellData = this.gridManager.getCellData(nr, nc);
                if (!cellData || !this.gridManager.isTerrainPassable(cellData)) continue;

                const occupant = this.game.grid[nr][nc];
                if (occupant && !occupant.isDead) continue;

                visited.add(key);
                const ns = s + 1;
                range.set(key, ns);
                queue.push({ r: nr, c: nc, s: ns });
            }
        }

        return range;
    }

    /**
     * 评估移动位置的评分
     * 综合考虑多个因素
     */
    _evaluateMovePosition(row, col, unitInfo, snapshot, steps, isFormationSeeking = false, idealFormationCells = null) {
        let score = 0;
        const key = `${row},${col}`;

        if (isFormationSeeking) {
            const isIdeal = idealFormationCells && idealFormationCells.has(key);
            if (isIdeal) {
                score += 200;
            }
            const nearAlly = this._isAdjacentToType(row, col, unitInfo.type);
            if (nearAlly) {
                score += 60;
            }
            const hasAllyNearby = this._isNearType(row, col, unitInfo.type, 2);
            if (hasAllyNearby) {
                score += 30;
            }
            if (unitInfo.type === 'knight_apprentice') {
                if (this._isAdjacentToType(row, col, 'knight')) {
                    score += 100;
                }
            }
            if (unitInfo.type === 'archer' || unitInfo.type === 'crossbowman') {
                const lineCount = this._countSameLineAllies(row, col, snapshot);
                if (lineCount >= 2) {
                    score += 80;
                }
                if (this._isAdjacentToType(row, col, 'archer') || this._isAdjacentToType(row, col, 'crossbowman')) {
                    score += 40;
                }
            }
        }

        const attackValue = this._evaluateAttackOpportunity(row, col, unitInfo, snapshot);
        score += attackValue * 10;

        // 象兵优先贴脸践踏：相邻敌人可转向后践踏，额外加分，避免 AI 只站远处射箭
        if (unitInfo.isElephant && snapshot.enemyUnits && snapshot.enemyUnits.length) {
            const hasMeleeTarget = snapshot.enemyUnits.some(e =>
                Math.abs(e.row - row) <= 1 && Math.abs(e.col - col) <= 1);
            if (hasMeleeTarget) score += 25;
        }

        const threatLevel = this._evaluateThreatAtPosition(row, col, unitInfo, snapshot);
        score -= threatLevel * 5;

        const formationBonus = this._evaluateFormationPosition(row, col, unitInfo, snapshot);
        score += formationBonus * 3;

        const proximityBonus = this._evaluateProximityToEnemies(row, col, unitInfo, snapshot);
        score += proximityBonus * 2;

        const advanceBonus = this._evaluateAdvancement(row, col, unitInfo, snapshot);
        score += advanceBonus;

        const terrainPenalty = this._evaluateTerrain(row, col);
        score -= terrainPenalty * 2;

        score -= steps * 0.5;

        const hasNoAttackTarget = attackValue <= 0;
        if (hasNoAttackTarget && !isFormationSeeking) {
            score += proximityBonus * 3;
            score += advanceBonus * 0.5;
        }

        if (unitInfo.isMage || unitInfo.isHealer) {
            const nearestEnemyDist = this._getNearestEnemyDistance(row, col, snapshot);
            if (nearestEnemyDist < 3) {
                score -= 20;
            } else if (nearestEnemyDist > 5) {
                score += 5;
            }
        }

        if (unitInfo.type === 'archer' || unitInfo.type === 'crossbowman' || unitInfo.type === 'ballista') {
            const nearestEnemyDist = this._getNearestEnemyDistance(row, col, snapshot);
            if (nearestEnemyDist >= unitInfo.attackRange) {
                score += 10;
            }
        }

        return score;
    }

    /**
     * 评估攻击机会
     */
    _evaluateAttackOpportunity(row, col, unitInfo, snapshot) {
        let maxValue = 0;
        
        // 检查从该位置能攻击到的所有敌人
        const attackableCells = this._getAttackableCellsFromPosition(row, col, unitInfo);
        
        for (const cellKey of attackableCells) {
            // 查找该位置是否有敌人
            const enemy = snapshot.enemyUnits.find(e => `${e.row},${e.col}` === cellKey);
            if (enemy) {
                // 获取敌人的价值
                const enemyValue = this.aiManager._getHardValue ? 
                    this.aiManager._getHardValue(enemy.type) : 50;
                
                // 残血加成
                const healthRatio = enemy.health / enemy.maxHealth;
                const residueBonus = (1 - healthRatio) * 50;
                
                const totalValue = enemyValue + residueBonus;
                if (totalValue > maxValue) {
                    maxValue = totalValue;
                }
            }
        }
        
        return maxValue;
    }

    /**
     * 评估位置的威胁等级
     */
    _evaluateThreatAtPosition(row, col, unitInfo, snapshot) {
        const key = `${row},${col}`;
        let threatLevel = 0;
        
        // 检查该位置是否在敌人控制范围内
        for (const enemy of snapshot.enemyUnits) {
            if (enemy.controlRange && enemy.controlRange.has(key)) {
                // 计算威胁值
                const enemyValue = this.aiManager._getHardValue ? 
                    this.aiManager._getHardValue(enemy.type) : 50;
                
                // 距离越近威胁越大
                const dist = Math.abs(enemy.row - row) + Math.abs(enemy.col - col);
                const distFactor = Math.max(0, 5 - dist) / 5;
                
                threatLevel += enemyValue * distFactor * 0.1;
            }
        }
        
        return threatLevel;
    }

    /**
     * 评估阵型位置
     */
    _evaluateFormationPosition(row, col, unitInfo, snapshot) {
        let bonus = 0;
        
        // 检查周围是否有友方单位
        const directions = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        let adjacentFriends = 0;
        
        for (const [dr, dc] of directions) {
            const nr = row + dr;
            const nc = col + dc;
            
            const friend = snapshot.myUnits.find(u => u.row === nr && u.col === nc);
            if (friend) {
                adjacentFriends++;
                
                // 如果是同类型单位，可能形成阵型
                if (friend.type === unitInfo.type) {
                    bonus += 5;
                }
            }
        }
        
        // 适当的友方单位相邻是好的
        if (adjacentFriends >= 2 && adjacentFriends <= 3) {
            bonus += 10;
        }
        
        return bonus;
    }

    /**
     * 评估与敌人的距离
     * 与单位当前位置比较，计算"接近程度"
     */
    _evaluateProximityToEnemies(row, col, unitInfo, snapshot) {
        if (snapshot.enemyUnits.length === 0) return 0;
        
        const currentRow = unitInfo.row;
        const currentCol = unitInfo.col;
        
        let currentDist = 0;
        let newDist = 0;
        let minEnemyDist = Infinity;
        
        for (const enemy of snapshot.enemyUnits) {
            const distToNew = Math.abs(enemy.row - row) + Math.abs(enemy.col - col);
            const distToCurrent = Math.abs(enemy.row - currentRow) + Math.abs(enemy.col - currentCol);
            newDist += distToNew;
            currentDist += distToCurrent;
            if (distToNew < minEnemyDist) minEnemyDist = distToNew;
        }
        
        const avgNewDist = newDist / snapshot.enemyUnits.length;
        const avgCurrentDist = currentDist / snapshot.enemyUnits.length;
        
        let score = 0;
        
        // 基础分：越靠近敌人得分越高（始终为正）
        // 地图对角最大距离约 80，用 80 - avgDist 保证正数
        score += Math.max(0, 60 - avgNewDist);
        
        // "接近"奖励：如果新位置比当前位置更靠近敌人
        const closingIn = avgCurrentDist - avgNewDist;
        if (closingIn > 0) {
            score += closingIn * 3;
        }
        
        // 离任何敌人足够近时有额外奖励
        if (minEnemyDist <= 5) {
            score += (5 - minEnemyDist) * 4;
        }
        
        return score;
    }

    /**
     * 评估前进奖励
     * 计算目标位置相比当前位置是否更接近敌方阵地
     * 确保AI在没有直接攻击目标时仍然有向敌人推进的动力
     */
    _evaluateAdvancement(row, col, unitInfo, snapshot) {
        const myPlayer = snapshot.myPlayer;
        const currentCol = unitInfo.col;
        
        // 获取双方基地所在的大致列位置
        const gridMidCol = Math.floor(this.game.gridSizeX / 2);
        
        // 根据玩家判断"前进"方向
        // Player 1 在左，向右侧前进（col增加）
        // Player 2 在右，向左侧前进（col减少）
        let advanceScore = 0;
        
        if (myPlayer === 2) {
            // 玩家2向左（朝玩家1方向）前进
            const currentAdvance = gridMidCol - currentCol;
            const newAdvance = gridMidCol - col;
            if (newAdvance > currentAdvance) {
                advanceScore += (newAdvance - currentAdvance) * 3;
            }
            // 已经越过中线有额外奖励
            if (col < gridMidCol) {
                advanceScore += 15;
            }
            // 越靠近左边界（敌方基地）分越高
            advanceScore += Math.max(0, gridMidCol - col) * 0.5;
        } else {
            // 玩家1向右（朝玩家2方向）前进
            const currentAdvance = currentCol - gridMidCol;
            const newAdvance = col - gridMidCol;
            if (newAdvance > currentAdvance) {
                advanceScore += (newAdvance - currentAdvance) * 3;
            }
            if (col >= gridMidCol) {
                advanceScore += 15;
            }
            advanceScore += Math.max(0, col - gridMidCol) * 0.5;
        }
        
        return advanceScore;
    }

    /**
     * 评估地形
     */
    _evaluateTerrain(row, col) {
        const cellData = this.gridManager.getCellData(row, col);
        if (!cellData) return 0;
        
        if (!this.gridManager.isTerrainPassable(cellData)) {
            return 5;
        }
        // 浅水消耗 2 步 → 惩罚 1（等价两格平原移动）；其余地形无惩罚
        const moveCost = this.gridManager.terrainMoveCost(cellData);
        return moveCost > 1 ? moveCost - 1 : 0;
    }

    _isAdjacentToType(row, col, type) {
        const dirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]];
        for (const [dr, dc] of dirs) {
            const nr = row + dr;
            const nc = col + dc;
            if (nr >= 0 && nr < this.game.gridSizeY && nc >= 0 && nc < this.game.gridSizeX) {
                const piece = this.game.grid[nr][nc];
                if (piece && !piece.isDead && piece.type === type) return true;
            }
        }
        return false;
    }

    _isNearType(row, col, type, distance) {
        for (let dr = -distance; dr <= distance; dr++) {
            for (let dc = -distance; dc <= distance; dc++) {
                if (dr === 0 && dc === 0) continue;
                const nr = row + dr;
                const nc = col + dc;
                if (nr >= 0 && nr < this.game.gridSizeY && nc >= 0 && nc < this.game.gridSizeX) {
                    const piece = this.game.grid[nr][nc];
                    if (piece && !piece.isDead && piece.type === type) return true;
                }
            }
        }
        return false;
    }

    _countSameLineAllies(row, col, snapshot) {
        let horizontalCount = 1;
        let c = col - 1;
        while (c >= 0) {
            const p = this.game.grid[row][c];
            if (p && !p.isDead && p.player === snapshot.myPlayer) { horizontalCount++; c--; }
            else break;
        }
        c = col + 1;
        while (c < this.game.gridSizeX) {
            const p = this.game.grid[row][c];
            if (p && !p.isDead && p.player === snapshot.myPlayer) { horizontalCount++; c++; }
            else break;
        }

        let verticalCount = 1;
        let r = row - 1;
        while (r >= 0) {
            const p = this.game.grid[r][col];
            if (p && !p.isDead && p.player === snapshot.myPlayer) { verticalCount++; r--; }
            else break;
        }
        r = row + 1;
        while (r < this.game.gridSizeY) {
            const p = this.game.grid[r][col];
            if (p && !p.isDead && p.player === snapshot.myPlayer) { verticalCount++; r++; }
            else break;
        }

        return Math.max(horizontalCount, verticalCount);
    }

    /**
     * 获取从指定位置可以攻击到的格子
     */
    _getAttackableCellsFromPosition(row, col, unitInfo) {
        const cells = new Set();
        const range = unitInfo.attackRange || 1;
        const direction = unitInfo.direction || 'right';
        
        // 法师可以攻击全图
        if (unitInfo.isMage) {
            for (let r = 0; r < this.game.gridSizeY; r++) {
                for (let c = 0; c < this.game.gridSizeX; c++) {
                    cells.add(`${r},${c}`);
                }
            }
            return cells;
        }
        
        // 床弩：弩头可旋转到任意方向 → 射程内所有格子都可被其直线命中
        if (unitInfo.isBallista) {
            const ballistaRange = unitInfo.attackRange || 20;
            for (let r = 0; r < this.game.gridSizeY; r++) {
                for (let c = 0; c < this.game.gridSizeX; c++) {
                    const dr = r - row, dc = c - col;
                    if (Math.sqrt(dr * dr + dc * dc) <= ballistaRange) {
                        cells.add(`${r},${c}`);
                    }
                }
            }
            return cells;
        }
        
        // 其他单位根据方向计算攻击范围（含斜向）
        const dirMap = {
            'up': [-1, 0], 'down': [1, 0],
            'left': [0, -1], 'right': [0, 1],
            'up-left': [-1, -1], 'up-right': [-1, 1],
            'down-left': [1, -1], 'down-right': [1, 1]
        };
        
        const [dr, dc] = dirMap[direction] || [0, 1];

        // 象兵近战践踏：AI 在攻击前会把朝向转向目标，因此相邻 8 格都视为可践踏；
        // 否则 AI 会误以为只能按“当前朝向”的 3x3 攻击，贴着敌人也不打。
        if (unitInfo.isElephant) {
            for (let rr = row - 1; rr <= row + 1; rr++) {
                for (let cc = col - 1; cc <= col + 1; cc++) {
                    if (rr >= 0 && rr < this.game.gridSizeY && cc >= 0 && cc < this.game.gridSizeX) {
                        cells.add(`${rr},${cc}`);
                    }
                }
            }
        }
        
        for (let i = 1; i <= range; i++) {
            const nr = row + dr * i;
            const nc = col + dc * i;
            
            if (nr >= 0 && nr < this.game.gridSizeY && nc >= 0 && nc < this.game.gridSizeX) {
                cells.add(`${nr},${nc}`);
            }
        }
        
        return cells;
    }

    /**
     * 获取最近敌人的距离
     */
    _getNearestEnemyDistance(row, col, snapshot) {
        let minDist = Infinity;
        
        for (const enemy of snapshot.enemyUnits) {
            const dist = Math.abs(enemy.row - row) + Math.abs(enemy.col - col);
            if (dist < minDist) {
                minDist = dist;
            }
        }
        
        return minDist === Infinity ? 999 : minDist;
    }

    /**
     * 检查目标位置是否有效
     */
    _isValidMoveTarget(row, col, unitInfo) {
        // 检查边界
        if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) {
            return false;
        }
        
        // 检查是否有其他单位占据
        const occupant = this.game.grid[row][col];
        if (occupant && !occupant.isDead) {
            return false;
        }
        
        // 检查地形
        const cellData = this.gridManager.getCellData(row, col);
        if (!cellData || !this.gridManager.isTerrainPassable(cellData)) {
            return false;
        }
        
        // 轻骑兵不能进入山脉格（与客户端 movePiece/batchMovePieces、在线权威、Python 模拟器同一规则；
        // 正常对局走 Python 桥接 AI，本 legacy 路径默认不启用，仅保持过滤一致避免生成必被拒的 MOVE）
        if (unitInfo && unitInfo.type === 'cavalry' && cellData.terrainType === 'mountain') {
            return false;
        }
        
        return true;
    }

    /**
     * 检查单位是否可以再次移动
     */
    _canMoveAgain(piece) {
        // 大象和床弩通常只能移动一次
        if (piece.type === 'elephant_warrior' || piece.type === 'ballista') {
            return false;
        }
        
        // 骑兵和骑士第一次移动消耗2点，之后不能移动
        if ((piece.type === 'cavalry' || piece.type === 'knight') && piece.movesThisTurn > 0) {
            return false;
        }
        
        return true;
    }

    /**
     * 执行单位移动
     */
    async _executeMove(piece, moveDecision) {
        const { targetRow, targetCol } = moveDecision;
        const fromRow = piece.row;
        const fromCol = piece.col;
        
        // // (console.log removed)
        
        try {
            // 使用游戏的移动系统
            if (this.game.movementManager) {
                // 检查是否消耗行动点
                const cost = this.game.movementManager.getActionPointCost(piece);
                const currentAP = this.game.playerManager.getActionPoints(piece.player);
                
                if (currentAP < cost) {
                    // // (console.log removed)
                    return;
                }
                
                // 执行移动 - 使用 movePiece 方法
                this.game.movementManager.movePiece(fromRow, fromCol, targetRow, targetCol);
                
                // // (console.log removed)
                
                // 等待移动动画完成
                await this._delay(500);
                
                // 移动后尝试攻击
                await this._tryAttackAfterMove(piece);
            }
        } catch (error) {
            console.error('[AI] 移动执行出错:', error);
        }
    }

    /**
     * 移动后尝试攻击 — 使用各单位管理器提供的真实攻击 API
     * 阵型攻击由 endTurn → checkForAttacks 自动触发，此处只处理单位专属攻击
     */
    async _tryAttackAfterMove(piece) {
        const updatedPiece = this._getPieceFromInfo({ id: piece.id });
        if (!updatedPiece || updatedPiece.isDead) return;
        
        await this._tryUnitAttack(updatedPiece);
    }
    
    /**
     * 尝试从当前位置攻击
     * 在移动前调用，检查能否直接攻击
     */
    async _tryAttackFromCurrentPosition(piece) {
        if (!piece || piece.isDead) return false;
        return await this._tryUnitAttack(piece);
    }
    
    /**
     * 通用单位攻击逻辑
     * 尝试让单位从当前位置攻击敌人
     */
    async _tryUnitAttack(piece) {
        if (!piece || piece.isDead) return false;

        // ★ 阵型单位（spearman / sword_warrior）必须组阵型才能攻击，
        // 阵型攻击统一由 Phase 2 _executeMarkedFormationAttacks 执行。
        // 此处跳过，避免双路径重复攻击。
        if (piece.type === 'spearman' || piece.type === 'sword_warrior') return false;

        // ★ 每个 AI 单位每回合最多攻击一次（Python/legacy 共用）
        if (this.game.aiAttackedUnits && this.game.aiAttackedUnits.has(piece.id)) return false;

        // ★ 床弩：全向自动瞄准（弩头旋转到命中敌方单位最多的直线发射）
        if (piece.type === 'ballista' && this.game.ballistaManager &&
            typeof this.game.ballistaManager.autoAttack === 'function') {
            const attacked = this.game.ballistaManager.autoAttack(piece);
            if (attacked) {
                if (this.game.aiAttackedUnits) this.game.aiAttackedUnits.add(piece.id);
                if (this.game.aiAttackLog) this.game.aiAttackLog.push({ unitId: piece.id, type: piece.type, mode: piece.lastElephantAttackType || null, at: new Date().toISOString() });
                await this._delay(800);
            }
            return attacked;
        }
        // 调试：记录AI攻击尝试
        let formationStr = '无阵型';
        if (piece.formations && piece.formations.size > 0) {
            const forms = [];
            for (const [fid, ftype] of piece.formations) {
                forms.push(`${ftype}[${fid}]`);
            }
            formationStr = forms.join(', ');
        }
        console.log(
            `[AI调试] P${piece.player} ${piece.type}#${piece.id} (${piece.row},${piece.col}) ` +
            `→ 尝试攻击 | 阵型: ${formationStr}`
        );

        // ★ 模拟人类玩家操作：选中单位 → 按空格攻击
        // 所有单位统一走 keyboardHandler.executeUnitAttack，
        // 确保阵型检查、状态检查等规则与人类玩家完全一致。
        const prevSelectedPieces = this.game.selectedPieces;
        const prevSelectedPiece = this.game.selectedPiece;

        this.game.selectedPieces = [{ row: piece.row, col: piece.col }];
        this.game.selectedPiece = { row: piece.row, col: piece.col };

        let attacked = false;
        try {
            if (this.game.keyboardHandler &&
                typeof this.game.keyboardHandler.executeUnitAttack === 'function') {
                attacked = this.game.keyboardHandler.executeUnitAttack(piece);
            }
        } finally {
            this.game.selectedPieces = prevSelectedPieces;
            this.game.selectedPiece = prevSelectedPiece;
        }

        if (attacked) {
            if (this.game.aiAttackedUnits) this.game.aiAttackedUnits.add(piece.id);
            if (this.game.aiAttackLog) this.game.aiAttackLog.push({ unitId: piece.id, type: piece.type, mode: piece.lastElephantAttackType || null, at: new Date().toISOString() });
            if (this.game.fogOfWarManager && this.game.fogOfWarManager.revealTemporarily) {
                this.game.fogOfWarManager.revealTemporarily(piece.row, piece.col, 2200);
            }
            await this._delay(800);
            return true;
        }
        return false;
    }


    /**
     * 从unitInfo获取实际的piece对象
     */
    _getPieceFromInfo(unitInfo) {
        // 在网格中查找单位（因为位置可能已经改变）
        for (let r = 0; r < this.game.gridSizeY; r++) {
            for (let c = 0; c < this.game.gridSizeX; c++) {
                const piece = this.game.grid[r][c];
                if (piece && piece.id === unitInfo.id) {
                    return piece;
                }
            }
        }
        return null;
    }

    /**
     * 延迟函数 — 响应加速设置（投降按钮 → 10倍速）
     * - aiAccelerated=true 时完全跳过延迟
     * - 否则乘以 aiSpeedMultiplier（默认 1，加速时 0.1）
     */
    _delay(ms) {
        if (this.game.aiAccelerated) {
            return Promise.resolve();  // 跳过所有延迟
        }
        const spd = this.game.aiSpeedMultiplier || 1;
        return new Promise(resolve => setTimeout(resolve, ms * spd));
    }

    /**
     * 清除缓存
     */
    clearCache() {
        this.moveCache.clear();
        this.lastDecisionRound = -1;
    }
}

// 导出
if (typeof module !== 'undefined' && module.exports) {
    module.exports = AIMovementManager;
}
