class AIManager {
    constructor(game) {
        this.game = game;
    }

    /* ═══════════════════════════════════════════════════════════════
       Phase 1: 态势感知 - 控制范围深度集成
       ═══════════════════════════════════════════════════════════════ */

    buildBattleSnapshot() {
        const myPlayer = this.game.playerManager.currentPlayerId;
        const enemyPlayer = myPlayer === 1 ? 2 : 1;

        const myAP = this.game.playerManager.getActionPoints(myPlayer);
        let formationUnitCount = 0;

        const snapshot = {
            myPlayer,
            enemyPlayer,
            myUnits: [],
            enemyUnits: [],
            myControlRange: new Set(),
            enemyControlRange: new Set(),
            myAttackRange: new Set(),
            enemyAttackRange: new Set(),
            myActionPoints: myAP,
            myActionPointLimit: this._getActionPointLimit(myPlayer),
            myFormationUnitCount: 0,
            grid: this.game.grid,
            gridWidth: this.game.gridSizeX,
            gridHeight: this.game.gridSizeY,
            roundNumber: this.game.turnManager ? this.game.turnManager.roundNumber : 1,
            isDaytime: this.game.turnManager ? this.game.turnManager.isDaytime : true
        };

        for (let r = 0; r < this.game.gridSizeY; r++) {
            for (let c = 0; c < this.game.gridSizeX; c++) {
                const piece = this.game.grid[r][c];
                if (!piece || piece.isDead) continue;

                const info = this._extractUnitInfo(piece);

                const controlRangeMap = this.game.gridManager.calculateControlRange(piece);
                info.controlRange = new Set(controlRangeMap.keys());
                info.controlRangeMap = controlRangeMap;

                const attackableFromBase = this._getAttackableCells(piece, piece.row, piece.col);
                info.attackRange = new Set(attackableFromBase);

                if (piece.player === myPlayer) {
                    if (info.hasFormation) formationUnitCount++;
                    snapshot.myUnits.push(info);
                    for (const key of controlRangeMap.keys()) {
                        snapshot.myControlRange.add(key);
                    }
                    for (const key of attackableFromBase) {
                        snapshot.myAttackRange.add(key);
                    }
                } else {
                    snapshot.enemyUnits.push(info);
                    for (const key of controlRangeMap.keys()) {
                        snapshot.enemyControlRange.add(key);
                    }
                    for (const key of attackableFromBase) {
                        snapshot.enemyAttackRange.add(key);
                    }
                }
            }
        }

        snapshot.myFormationUnitCount = formationUnitCount;

        return snapshot;
    }

    _getActionPointLimit(player) {
        const baseLimit = this.game.actionPointLimit || 10;
        const baseBonus = this.game.structureManager ? this.game.structureManager.getBaseMaxActionPoints(player) : 0;
        return Math.max(baseLimit, baseBonus);
    }

    getActionCost(pieceOrInfo) {
        return this._getActionCost(pieceOrInfo);
    }

    _getActionCost(pieceOrInfo) {
        // 与真实引擎保持同一规则：未在阵型中首次移动 1 AP；在阵型中 1/x（x=回合开始所属最大候选阵型人数）。
        // 优先直接询问移动管理器的回合开始快照；AI 若只拿到单位信息，再回退到其 turnStart* 字段。
        const g = this.game;
        if (pieceOrInfo && pieceOrInfo.id != null && g && g.movementManager &&
            typeof g.movementManager.getActionPointCost === 'function') {
            let live = null;
            if (g.unitRegistry && typeof g.unitRegistry.getById === 'function') live = g.unitRegistry.getById(pieceOrInfo.id);
            if (!live && Array.isArray(g.pieces)) live = g.pieces.find(p => p && p.id === pieceOrInfo.id && !p.isDead);
            if (!live && Array.isArray(g.grid) && pieceOrInfo.row != null && pieceOrInfo.col != null) {
                const cell = g.grid[pieceOrInfo.row] && g.grid[pieceOrInfo.row][pieceOrInfo.col];
                if (cell && cell.id === pieceOrInfo.id) live = cell;
            }
            if (live && !live.isDead) return g.movementManager.getActionPointCost(live);
        }
        const snapshotFormations = pieceOrInfo && pieceOrInfo.turnStartFormations;
        if (pieceOrInfo && pieceOrInfo.turnStartFormationStatus &&
            snapshotFormations && snapshotFormations.size > 0 && g.formationManager &&
            typeof g.formationManager.getUnityFormationUnitCountFromFormations === 'function') {
            const realCount = g.formationManager.getUnityFormationUnitCountFromFormations(snapshotFormations);
            if (realCount > 0) return 1 / realCount;
        }
        return 1;
    }

    _estimateRemainingActions(snapshot) {
        let remainingAP = snapshot.myActionPoints;
        let unmovedCount = 0;
        let cheapestCost = Infinity;

        for (const unit of snapshot.myUnits) {
            if (!unit.hasMovedThisTurn) {
                unmovedCount++;
                if (unit.moveActionCost < cheapestCost) {
                    cheapestCost = unit.moveActionCost;
                }
            }
        }

        const maxPossibleMoves = Math.floor(remainingAP / Math.max(0.25, cheapestCost));
        return {
            remainingAP,
            unmovedUnits: unmovedCount,
            maxPossibleMoves: Math.min(unmovedCount, maxPossibleMoves),
            canMove: remainingAP >= cheapestCost
        };
    }

    canAffordMove(unitOrInfo) {
        const cost = this._getActionCost(unitOrInfo);
        const currentAP = this.game.playerManager.getActionPoints(this.game.playerManager.currentPlayerId);
        return currentAP >= cost;
    }

    canAffordMoveWithRemaining(unitOrInfo, remainingAP) {
        const cost = this._getActionCost(unitOrInfo);
        return remainingAP >= cost;
    }

    _getAttackableCells(piece, row, col) {
        const cells = [];
        const range = piece.attackRange || 1;
        const dir = piece.direction || 'right';
        const pairs = [];

        if (piece.type === 'mage') {
            for (let r = 0; r < this.game.gridSizeY; r++) {
                for (let c = 0; c < this.game.gridSizeX; c++) {
                    cells.push(`${r},${c}`);
                }
            }
            return new Set(cells);
        }

        // 床弩：弩头可旋转到任意方向 → 射程内（半径 20）所有格子都可被其直线命中
        if (piece.type === 'ballista') {
            for (let r = 0; r < this.game.gridSizeY; r++) {
                for (let c = 0; c < this.game.gridSizeX; c++) {
                    const dr = r - row, dc = c - col;
                    if (Math.sqrt(dr * dr + dc * dc) <= range) {
                        cells.push(`${r},${c}`);
                    }
                }
            }
            return new Set(cells);
        }

        const straightDirs = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
        for (const name in straightDirs) {
            if (name !== dir) continue;
            const [dr, dc] = straightDirs[name];
            for (let i = 1; i <= range; i++) {
                const nr = row + dr * i, nc = col + dc * i;
                if (nr < 0 || nr >= this.game.gridSizeY || nc < 0 || nc >= this.game.gridSizeX) break;
                cells.push(`${nr},${nc}`);
            }
        }

        return new Set(cells);
    }

    _extractUnitInfo(piece) {
        const hasFormation = piece.formations && piece.formations.size > 0;
        const moveActionCost = this._getActionCost({
            id: piece.id,
            row: piece.row,
            col: piece.col,
            type: piece.type,
            hasFormation,
            formations: piece.formations,
            turnStartFormationStatus: piece.turnStartFormationStatus,
            turnStartFormations: piece.turnStartFormations
        });

        return {
            id: piece.id,
            type: piece.type,
            player: piece.player,
            row: piece.row,
            col: piece.col,
            direction: piece.direction,
            health: piece.health,
            maxHealth: piece.maxHealth,
            moveSpeed: piece.moveSpeed || 3,
            attackPower: piece.attackPower || 0,
            attackRange: piece.attackRange || 1,
            armorValue: piece.armor ? piece.armor.value || 0 : 0,
            armorDurability: piece.armor ? piece.armor.durability || 0 : 0,
            armorPenetration: piece.armorPenetration || 0,
            formations: piece.formations ? new Map(piece.formations) : new Map(),
            hasFormation,
            requiresFormation: !!piece.requiresFormation,
            isMage: piece.type === 'mage',
            isBallista: piece.type === 'ballista',
            isElephant: piece.type === 'elephant_warrior',
            isHealer: piece.type === 'healer',
            isLargeUnit: piece.occupiedCells && piece.occupiedCells.length > 1,
            statuses: piece.statuses ? new Map(piece.statuses) : new Map(),
            hasMovedThisTurn: !!(piece.movesThisTurn && piece.movesThisTurn > 0),
            moveActionCost,
            controlRange: null,
            controlRangeMap: null,
            attackRange: null
        };
    }

    /* ═══════════════════════════════════════════════════════════════
       控制范围查询接口
       ═══════════════════════════════════════════════════════════════ */

    canUnitReachCell(controlRangeMap, row, col) {
        if (!controlRangeMap) return false;
        return controlRangeMap.has(`${row},${col}`);
    }

    stepsToReach(controlRangeMap, row, col) {
        if (!controlRangeMap) return Infinity;
        return controlRangeMap.get(`${row},${col}`) ?? Infinity;
    }

    isInAnyControlRange(controlRangeSet, row, col) {
        if (!controlRangeSet) return false;
        return controlRangeSet.has(`${row},${col}`);
    }

    isInAnyAttackRange(attackRangeSet, row, col) {
        if (!attackRangeSet) return false;
        return attackRangeSet.has(`${row},${col}`);
    }

    /* ═══════════════════════════════════════════════════════════════
       查询: 哪些我方单位能攻击到指定敌方单位
       ═══════════════════════════════════════════════════════════════ */

    findAttackersForTarget(targetUnit, snapshot) {
        const key = `${targetUnit.row},${targetUnit.col}`;
        const attackers = [];

        for (const myUnit of snapshot.myUnits) {
            if (!myUnit.controlRange || !myUnit.controlRange.has(key)) continue;
            if (!this._canDamage(targetUnit, myUnit)) continue;

            const steps = this.stepsToReach(myUnit.controlRangeMap, targetUnit.row, targetUnit.col);
            attackers.push({
                unit: myUnit,
                steps,
                immediate: myUnit.attackRange && myUnit.attackRange.has(key),
                canDamageAtAll: true
            });
        }

        attackers.sort((a, b) => a.steps - b.steps);
        return attackers;
    }

    /* ═══════════════════════════════════════════════════════════════
       查询: 哪些敌方单位威胁到我方指定单位
       ═══════════════════════════════════════════════════════════════ */

    findThreatsToUnit(friendlyUnit, snapshot) {
        const key = `${friendlyUnit.row},${friendlyUnit.col}`;
        const threats = [];

        for (const enemy of snapshot.enemyUnits) {
            if (!enemy.controlRange || !enemy.controlRange.has(key)) continue;
            if (!this._canDamage(friendlyUnit, enemy)) continue;

            const steps = this.stepsToReach(enemy.controlRangeMap, friendlyUnit.row, friendlyUnit.col);
            threats.push({
                unit: enemy,
                steps,
                immediate: enemy.attackRange && enemy.attackRange.has(key),
                estimatedDamage: this._estimateDamage(enemy, friendlyUnit)
            });
        }

        threats.sort((a, b) => a.steps - b.steps);
        return threats;
    }

    /* ═══════════════════════════════════════════════════════════════
       Phase 2: 敌方单位攻击价值评估
       ═══════════════════════════════════════════════════════════════ */

    evaluateEnemyTargets() {
        const snapshot = this.buildBattleSnapshot();
        const results = [];

        for (const enemy of snapshot.enemyUnits) {
            if (enemy.isDead) continue;

            const value = this._calculateTargetValue(enemy, snapshot);

            if (value > 0) {
                results.push({
                    unit: enemy,
                    value,
                    breakdown: this._lastBreakdown
                });
            }
        }

        results.sort((a, b) => b.value - a.value);
        return { targets: results, snapshot };
    }

    evaluateEnemyTargetsWithFilter(aiOwnUnits) {
        const { targets, snapshot } = this.evaluateEnemyTargets();
        const key = `${targets.length}targets`;

        const filtered = targets.filter(target => {
            for (const myUnit of aiOwnUnits) {
                const myKey = `${myUnit.row},${myUnit.col}`;
                if (snapshot.myAttackRange && snapshot.myAttackRange.has(myKey)) {
                    continue;
                }
                if (this._canDamage(target.unit, myUnit)) {
                    if (myUnit.controlRange && myUnit.controlRange.has(`${target.unit.row},${target.unit.col}`)) {
                        return true;
                    }
                }
            }
            return false;
        });

        return { targets: filtered.length > 0 ? filtered : targets, snapshot };
    }

    _lastBreakdown = null;

    _calculateTargetValue(enemyUnit, snapshot) {
        const weights = {
            hard: 1.0,
            residue: 2.0,
            threat: 1.5,
            formation: 1.2,
            proximity: 1.0,
            isolation: 0.8
        };

        const hardValue = this._getHardValue(enemyUnit.type);
        const residueBonus = this._calculateResidueBonus(enemyUnit);
        const threatBonus = this._calculateThreatBonus(enemyUnit, snapshot);
        const formationBonus = this._calculateFormationBonus(enemyUnit);
        const proximityBonus = this._calculateProximityBonus(enemyUnit, snapshot);
        const isolationBonus = this._calculateIsolationBonus(enemyUnit, snapshot);

        let total = hardValue * weights.hard
            + residueBonus * weights.residue
            + threatBonus * weights.threat
            + formationBonus * weights.formation
            + proximityBonus * weights.proximity
            + isolationBonus * weights.isolation;

        if (enemyUnit.isMage) {
            total = Math.max(total, 9999);
        }

        this._lastBreakdown = { hardValue, residueBonus, threatBonus, formationBonus, proximityBonus, isolationBonus, total };

        return total;
    }

    /* ─── 5.1.1 硬价值 ─── */

    _getHardValue(type) {
        const values = {
            'civilian': 6, 'swift_civilian': 4, 'strong_civilian': 8,
            'thrower_civilian': 6,
            'axe_warrior': 10, 'armor_destroyer': 4,
            'sword_warrior': 6, 'spearman': 7, 'strongman': 8,
            'shield_bearer': 12,
            'archer': 6, 'crossbowman': 6,
            'cavalry': 16, 'knight': 36, 'knight_apprentice': 8,
            'mage': 48, 'healer': 32,
            'ballista': 32, 'elephant_warrior': 100
        };
        return values[type] || 6;
    }

    /* ─── 5.1.2 残血加成 ─── */

    _calculateResidueBonus(unit) {
        return (1 - unit.health / unit.maxHealth) * 100;
    }

    /* ─── 5.1.3 威胁加成 ─── */

    _calculateThreatBonus(enemyUnit, snapshot) {
        if (this._isStunned(enemyUnit)) return 0;
        if (!enemyUnit.controlRange) return 0;

        let totalDamage = 0;
        for (const myUnit of snapshot.myUnits) {
            const key = `${myUnit.row},${myUnit.col}`;
            if (!enemyUnit.controlRange.has(key)) continue;

            const damage = this._estimateDamage(enemyUnit, myUnit);
            const steps = this.stepsToReach(enemyUnit.controlRangeMap, myUnit.row, myUnit.col);
            const turnsToReach = Math.max(1, steps / Math.max(1, enemyUnit.moveSpeed));
            totalDamage += damage * 0.5 * (3 - turnsToReach + 1);
        }

        return Math.max(0, totalDamage);
    }

    _estimateDamage(attacker, defender) {
        if (attacker.isHealer) return 0;
        const atk = attacker.attackPower || 0;
        const pen = attacker.armorPenetration || 0;
        let def = defender.armorValue || 0;
        if (defender.armorDurability <= 0) def = 0;
        return Math.max(0, atk + pen - def);
    }

    _isStunned(unit) {
        return unit.statuses && unit.statuses.has('stunned');
    }

    /* ─── 5.1.4 阵型加成 ─── */

    _calculateFormationBonus(unit) {
        if (!unit.hasFormation) return 0;
        const formationTypes = Array.from(unit.formations.values());
        if (formationTypes.includes('wedge') || formationTypes.includes('vanguard')) {
            return 80;
        }
        return 50;
    }

    /* ─── 5.1.5 位置加成 ─── */

    _calculateProximityBonus(enemyUnit, snapshot) {
        const key = `${enemyUnit.row},${enemyUnit.col}`;
        if (snapshot.myAttackRange && snapshot.myAttackRange.has(key)) {
            return 45;
        }
        if (snapshot.myControlRange && snapshot.myControlRange.has(key)) {
            return 30;
        }
        return 0;
    }

    /* ─── 5.1.6 孤立加成 ─── */

    _calculateIsolationBonus(enemyUnit, snapshot) {
        let nearby = 0;
        for (const other of snapshot.enemyUnits) {
            if (other.id === enemyUnit.id || other.isDead) continue;
            const dist = Math.abs(other.row - enemyUnit.row) + Math.abs(other.col - enemyUnit.col);
            if (dist <= 3) nearby++;
        }
        return Math.max(0, 3 - nearby) * 10;
    }

    /* ═══════════════════════════════════════════════════════════════
       攻击可行性过滤器
       ═══════════════════════════════════════════════════════════════ */

    canDamage(target, attacker) {
        return this._canDamage(target, attacker);
    }

    _canDamage(target, attacker) {
        if (attacker.isHealer) return false;
        const atk = attacker.attackPower || 0;
        const pen = attacker.armorPenetration || 0;
        let def = target.armorValue || 0;
        if (target.armorDurability <= 0) def = 0;
        return atk + pen - def > 0;
    }

    /* ═══════════════════════════════════════════════════════════════
       己方单位受保护优先级（基于控制范围）
       ═══════════════════════════════════════════════════════════════ */

    calculateProtectionPriorities(snapshot) {
        if (!snapshot) snapshot = this.buildBattleSnapshot();
        const results = [];

        for (const myUnit of snapshot.myUnits) {
            if (myUnit.isDead) continue;

            const valueInEnemyEyes = this._calculateTargetValue(myUnit, {
                ...snapshot,
                myUnits: snapshot.enemyUnits,
                enemyUnits: snapshot.myUnits,
                myControlRange: snapshot.enemyControlRange,
                enemyControlRange: snapshot.myControlRange,
                myAttackRange: snapshot.enemyAttackRange,
                enemyAttackRange: snapshot.myAttackRange
            });

            const key = `${myUnit.row},${myUnit.col}`;

            const threats = this.findThreatsToUnit(myUnit, snapshot);
            const immediateThreat = threats.some(t => t.immediate);
            const canBeReached = threats.length > 0;

            let riskMultiplier = 0.5;
            if (immediateThreat) {
                riskMultiplier = 2.5;
            } else if (canBeReached) {
                riskMultiplier = this.isInAnyControlRange(snapshot.enemyControlRange, myUnit.row, myUnit.col) ? 1.5 : 1.2;
            }

            results.push({
                unit: myUnit,
                priority: valueInEnemyEyes * riskMultiplier,
                value: valueInEnemyEyes,
                riskMultiplier,
                threatCount: threats.length,
                immediateThreat,
                threats: threats.slice(0, 3)
            });
        }

        results.sort((a, b) => b.priority - a.priority);
        return results;
    }

    /* ═══════════════════════════════════════════════════════════════
       优先攻击目标选择（综合控制范围距离）
       ═══════════════════════════════════════════════════════════════ */

    getPrioritizedEnemyTargets() {
        return this.evaluateEnemyTargets();
    }

    getPrioritizedEnemyTargetsWithFilter(aiOwnUnits) {
        return this.evaluateEnemyTargetsWithFilter(aiOwnUnits);
    }

    getBestTargetForUnit(aiUnit, snapshot) {
        if (!snapshot) snapshot = this.buildBattleSnapshot();
        const unitKey = `${aiUnit.row},${aiUnit.col}`;
        let best = null;
        let bestScore = -Infinity;

        for (const myUnitInfo of snapshot.myUnits) {
            if (myUnitInfo.id !== aiUnit.id) continue;
            const controlMap = myUnitInfo.controlRangeMap;
            if (!controlMap) return null;

            for (const enemy of snapshot.enemyUnits) {
                const enemyKey = `${enemy.row},${enemy.col}`;
                if (!controlMap.has(enemyKey)) continue;
                if (!this._canDamage(enemy, myUnitInfo)) continue;

                const value = this._calculateTargetValue(enemy, snapshot);
                const steps = controlMap.get(enemyKey);
                const score = value - (steps * 5);

                if (score > bestScore) {
                    bestScore = score;
                    best = { unit: enemy, steps, value: score };
                }
            }
            break;
        }

        return best;
    }

    /* ═══════════════════════════════════════════════════════════════
       调试工具
       ═══════════════════════════════════════════════════════════════ */

    debugTargetValues() {
        const result = this.evaluateEnemyTargets();
        console.group('AI - 敌方目标价值评估 (控制范围集成)');
        // // (console.log removed)
        // // (console.log removed)
        // // (console.log removed)
        // // (console.log removed)
        for (const t of result.targets) {
            const u = t.unit;
            const b = t.breakdown;
            const attackers = u.controlRange ? result.snapshot.myUnits.filter(mu => mu.controlRange && mu.controlRange.has(`${u.row},${u.col}`)) : [];
            const threats = this.findThreatsToUnit(u, result.snapshot);
            // // (console.log removed)
            // // (console.log removed)
            // // (console.log removed)
        }
        console.groupEnd();
        return result;
    }
}

window.AIManager = AIManager;
