/**
 * 最简战棋 · 10×10 民夫阵型战
 *
 * 从《列王征阵》剥离出的最小可玩规则，重点保留民夫真正的阵型机制：
 *
 *   - 10×10 棋盘，双方各 10 名民夫
 *   - 民夫：8 HP / 3 移动 / 无主动攻击 / 阵型伤害 6
 *   - 2 名民夫在 2×2 内“对角相邻”即形成传统阵型
 *   - 2×2 内另外两格是【被动攻击格】，不是主动攻击范围
 *   - 敌人进入或停留在被动攻击格时，阵型自动造成 6 点伤害；
 *     民夫自己不能点敌人主动攻击
 *
 * 依据：
 *   - formation.txt:25-29（1 = 被动攻击格，2 = 主动攻击格；民夫图例为 c 1 / 1 c）
 *   - sim/formations.py:265-323（“民夫/长矛：被动防御，仅攻击 2×2 区域内 2 个空位的敌人”）
 *   - formations/formation.js:805-818（民夫阵型攻击由 checkAllFormations 自动执行）
 *
 * 纯逻辑、无 DOM、无随机数，可直接在 Node 中测试。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.MinimalRules = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const RULES = Object.freeze({
        BOARD: 10,
        UNITS_PER_SIDE: 10,
        HP: 8,
        MOV: 3,
        /** 纯民夫传统阵型的被动攻击伤害（formations/formation.js:1261-1264） */
        FORMATION_DAMAGE: 6,
        /** 120 个玩家回合（= 60 个完整回合）后判和 */
        TURN_LIMIT: 120,
        DEPLOY_ROWS: Object.freeze([2, 3, 4, 5, 6]),
        P1_COLS: Object.freeze([0, 1]),
        P2_COLS: Object.freeze([9, 8])
    });

    const DIRECTIONS = Object.freeze([
        Object.freeze([-1, 0]),
        Object.freeze([1, 0]),
        Object.freeze([0, -1]),
        Object.freeze([0, 1])
    ]);

    function key(row, col) {
        return row + ',' + col;
    }

    function inBounds(row, col) {
        return Number.isInteger(row) && Number.isInteger(col) &&
            row >= 0 && row < RULES.BOARD && col >= 0 && col < RULES.BOARD;
    }

    function manhattan(a, b) {
        return Math.abs(a.row - b.row) + Math.abs(a.col - b.col);
    }

    function fail(reason) {
        return { ok: false, reason: reason };
    }

    function unitAt(game, row, col) {
        if (!inBounds(row, col)) return null;
        return game.board[row][col];
    }

    function getUnit(game, unitOrId) {
        if (!unitOrId) return null;
        if (typeof unitOrId === 'object') {
            return unitOrId.alive === false ? null : unitOrId;
        }
        for (let i = 0; i < game.units.length; i++) {
            if (game.units[i].id === unitOrId) return game.units[i];
        }
        return null;
    }

    function unitsOf(game, player) {
        return game.units.filter(function (u) { return u.player === player; });
    }

    function aliveCount(game, player) {
        let n = 0;
        for (let i = 0; i < game.units.length; i++) {
            if (game.units[i].player === player) n++;
        }
        return n;
    }

    function createUnit(player, row, col, serial) {
        return {
            id: 'p' + player + '-' + serial,
            type: 'civilian',
            player: player,
            row: row,
            col: col,
            hp: RULES.HP,
            maxHp: RULES.HP,
            mov: RULES.MOV,
            alive: true,
            moved: false,
            attackedThisRound: false
        };
    }

    /**
     * 新开一局：
     * 双方各 2 列 × 5 行（行 2~6），蓝方 0/1 列，红方 9/8 列。
     * 初始 2×2 区块内都是 4 名己方民夫，所以开局没有阵型，需要靠移动拆出对角双人。
     */
    function createGame() {
        const game = {
            board: [],
            units: [],
            current: 1,
            turn: 1,
            over: false,
            winner: null
        };

        for (let r = 0; r < RULES.BOARD; r++) {
            game.board.push(new Array(RULES.BOARD).fill(null));
        }

        let serial = 1;
        RULES.DEPLOY_ROWS.forEach(function (row) {
            RULES.P1_COLS.forEach(function (col) {
                const unit = createUnit(1, row, col, serial++);
                game.board[row][col] = unit;
                game.units.push(unit);
            });
            RULES.P2_COLS.forEach(function (col) {
                const unit = createUnit(2, row, col, serial++);
                game.board[row][col] = unit;
                game.units.push(unit);
            });
        });

        return game;
    }

    /**
     * 返回该单位可达的所有格子 Map<"row,col", 步数>，包含原地（0 步）。
     * 四方向逐格移动，不能穿过任何单位，不能越界。
     */
    function reachable(game, unitOrId) {
        const unit = getUnit(game, unitOrId);
        const result = new Map();
        if (!unit) return result;

        const startKey = key(unit.row, unit.col);
        result.set(startKey, 0);

        const queue = [{ row: unit.row, col: unit.col, dist: 0 }];
        let head = 0;
        while (head < queue.length) {
            const cur = queue[head++];
            if (cur.dist >= unit.mov) continue;
            for (let i = 0; i < DIRECTIONS.length; i++) {
                const nr = cur.row + DIRECTIONS[i][0];
                const nc = cur.col + DIRECTIONS[i][1];
                if (!inBounds(nr, nc)) continue;
                const k = key(nr, nc);
                if (result.has(k)) continue;
                if (game.board[nr][nc] !== null) continue;
                result.set(k, cur.dist + 1);
                queue.push({ row: nr, col: nc, dist: cur.dist + 1 });
            }
        }
        return result;
    }

    /**
     * 移动一个民夫：目标为空、在移动力内、本回合尚未移动。
     * 只移动，不结算攻击；页面/AI 用 moveAndResolve。
     */
    function moveUnit(game, unitOrId, row, col) {
        if (!game || game.over) return fail('game-over');
        const unit = getUnit(game, unitOrId);
        if (!unit) return fail('no-unit');
        if (unit.player !== game.current) return fail('not-your-turn');
        if (unit.moved) return fail('already-moved');

        row = Number(row);
        col = Number(col);
        if (!inBounds(row, col)) return fail('out-of-bounds');
        if (unit.row === row && unit.col === col) return fail('same-cell');
        if (game.board[row][col] !== null) return fail('occupied');

        const distance = reachable(game, unit).get(key(row, col));
        if (distance === undefined) return fail('too-far');

        const from = { row: unit.row, col: unit.col };
        game.board[from.row][from.col] = null;
        game.board[row][col] = unit;
        unit.row = row;
        unit.col = col;
        unit.moved = true;

        return { ok: true, unit: unit, from: from, to: { row: row, col: col }, distance: distance };
    }

    /** 移动并立即结算所有阵型的被动攻击。 */
    function moveAndResolve(game, unitOrId, row, col) {
        const result = moveUnit(game, unitOrId, row, col);
        if (!result.ok) return result;
        result.passive = checkPassiveAttacks(game);
        return result;
    }

    /** 原地待机：只标记本回合不再移动。 */
    function waitUnit(game, unitOrId) {
        if (!game || game.over) return fail('game-over');
        const unit = getUnit(game, unitOrId);
        if (!unit) return fail('no-unit');
        if (unit.player !== game.current) return fail('not-your-turn');
        if (unit.moved) return fail('already-moved');
        unit.moved = true;
        return { ok: true, unit: unit };
    }

    /**
     * 检测所有传统阵型：
     *   - 2×2 区块内某玩家恰好有 2 个民夫；
     *   - 两人在对角位置（行、列都不同）；
     *   - 另外两格是被动攻击格（可以有敌人，但不能有第 3 个己方单位）。
     *
     * 一个单位只能属于一个阵型（概念版规则第 1 条）。因此不能把同一个民夫
     * 同时算进多个 2×2，否则 10 个民夫会膨胀出十几个“阵型”。
     * 本版的配对规则：
     *   1. 优先选“两名民夫本轮都未攻击、且缺口里有敌人”的配对；
     *   2. 再优先缺口里敌人多的；
     *   3. 再按 2×2 的扫描顺序（左上到右下）贪心配对；
     *   4. 已经被占用的民夫不再参与第二个阵型。
     *
     * @returns {Array<{id, player, block, units, unitIds, gaps}>}
     */
    function detectFormations(game) {
        const candidates = [];
        if (!game) return candidates;

        for (let r = 0; r < RULES.BOARD - 1; r++) {
            for (let c = 0; c < RULES.BOARD - 1; c++) {
                const cells = [
                    { row: r, col: c, unit: game.board[r][c] },
                    { row: r, col: c + 1, unit: game.board[r][c + 1] },
                    { row: r + 1, col: c, unit: game.board[r + 1][c] },
                    { row: r + 1, col: c + 1, unit: game.board[r + 1][c + 1] }
                ];

                for (let player = 1; player <= 2; player++) {
                    const friendlies = cells.filter(function (cell) {
                        return cell.unit && cell.unit.player === player;
                    });
                    if (friendlies.length !== 2) continue;

                    const first = friendlies[0];
                    const second = friendlies[1];
                    // 必须是对角：行、列都不同
                    if (first.row === second.row || first.col === second.col) continue;

                    const gaps = cells.filter(function (cell) {
                        return cell !== first && cell !== second;
                    });

                    let targets = 0;
                    for (let g = 0; g < gaps.length; g++) {
                        const occupant = gaps[g].unit;
                        if (occupant && occupant.player !== player) targets++;
                    }
                    const unmarked = !first.unit.attackedThisRound && !second.unit.attackedThisRound;

                    candidates.push({
                        id: 'f-' + player + '-' + r + '-' + c,
                        player: player,
                        block: { row: r, col: c },
                        units: [first.unit, second.unit],
                        unitIds: [first.unit.id, second.unit.id],
                        gaps: gaps.map(function (gap) {
                            return { row: gap.row, col: gap.col };
                        }),
                        targets: targets,
                        unmarked: unmarked,
                        priority: unmarked ? targets : 0
                    });
                }
            }
        }

        candidates.sort(function (a, b) {
            if (b.priority !== a.priority) return b.priority - a.priority;
            if (b.unmarked !== a.unmarked) return (b.unmarked ? 1 : 0) - (a.unmarked ? 1 : 0);
            if (b.targets !== a.targets) return b.targets - a.targets;
            if (a.block.row !== b.block.row) return a.block.row - b.block.row;
            if (a.block.col !== b.block.col) return a.block.col - b.block.col;
            return a.player - b.player;
        });

        const used = new Set();
        const selected = [];
        for (let i = 0; i < candidates.length; i++) {
            const formation = candidates[i];
            if (used.has(formation.unitIds[0]) || used.has(formation.unitIds[1])) continue;
            used.add(formation.unitIds[0]);
            used.add(formation.unitIds[1]);
            selected.push(formation);
        }
        return selected;
    }

    /**
     * 结算所有阵型的被动攻击：
     *   - 阵型两名民夫本轮都未参与过被动攻击；
     *   - 两个缺口格中至少有一个敌人；
     *   - 对两个缺口中的所有敌人各造成 6 点伤害；
     *   - 标记两人 attackedThisRound，不消耗移动、不结束回合。
     */
    function checkPassiveAttacks(game) {
        const events = [];
        if (!game || game.over) return events;

        const formations = detectFormations(game);
        for (let i = 0; i < formations.length; i++) {
            if (game.over) break;
            const formation = formations[i];

            const attackers = formation.unitIds.map(function (id) {
                return getUnit(game, id);
            }).filter(Boolean);
            if (attackers.length !== 2) continue;
            if (attackers.some(function (u) { return u.attackedThisRound; })) continue;

            const targets = [];
            const seen = new Set();
            for (let g = 0; g < formation.gaps.length; g++) {
                const gap = formation.gaps[g];
                const target = game.board[gap.row][gap.col];
                if (target && target.player !== formation.player && !seen.has(target.id)) {
                    seen.add(target.id);
                    targets.push(target);
                }
            }
            if (targets.length === 0) continue;

            attackers.forEach(function (u) { u.attackedThisRound = true; });

            const hits = [];
            for (let t = 0; t < targets.length; t++) {
                const target = targets[t];
                if (target.hp <= 0) continue;

                const damage = RULES.FORMATION_DAMAGE;
                target.hp -= damage;
                let killed = false;
                if (target.hp <= 0) {
                    killed = true;
                    target.hp = 0;
                    target.alive = false;
                    game.board[target.row][target.col] = null;
                    const index = game.units.indexOf(target);
                    if (index !== -1) game.units.splice(index, 1);
                }

                hits.push({
                    targetId: target.id,
                    player: target.player,
                    row: target.row,
                    col: target.col,
                    damage: damage,
                    killed: killed,
                    hpAfter: target.hp
                });
            }

            if (hits.length > 0) {
                events.push({
                    formationId: formation.id,
                    player: formation.player,
                    unitIds: formation.unitIds.slice(),
                    gaps: formation.gaps.map(function (g) { return { row: g.row, col: g.col }; }),
                    hits: hits
                });
            }

            checkEnd(game);
        }

        return events;
    }

    /** 民夫没有主动攻击；保留 API 让调用方明确知道不能主动攻击。 */
    function canAttack() {
        return false;
    }

    function attackUnit() {
        return fail('passive-only');
    }

    function checkEnd(game) {
        const p1 = aliveCount(game, 1);
        const p2 = aliveCount(game, 2);
        if (p1 === 0 || p2 === 0) {
            game.over = true;
            if (p1 === 0 && p2 === 0) game.winner = 'draw';
            else game.winner = p1 === 0 ? 2 : 1;
        }
        return game.winner;
    }

    /** 结束当前玩家回合；新回合的移动重置和被动攻击由 startTurn 负责。 */
    function endTurn(game) {
        if (!game || game.over) return fail('game-over');

        game.current = 3 - game.current;
        game.turn += 1;

        if (game.turn > RULES.TURN_LIMIT) {
            game.over = true;
            game.winner = 'draw';
        }

        return { ok: true, current: game.current, turn: game.turn, over: game.over };
    }

    /**
     * 开始当前玩家的回合：
     *   1. 重置当前方所有民夫的 moved；
     *   2. 回到蓝方回合（新一轮）时清除所有 attackedThisRound；
     *   3. 结算一次全场被动攻击。
     */
    function startTurn(game) {
        const events = [];
        if (!game || game.over) return { ok: false, reason: 'game-over', events: events };

        const currentUnits = unitsOf(game, game.current);
        for (let i = 0; i < currentUnits.length; i++) {
            currentUnits[i].moved = false;
        }

        if (game.current === 1) {
            for (let i = 0; i < game.units.length; i++) {
                game.units[i].attackedThisRound = false;
            }
        }

        const passive = checkPassiveAttacks(game);
        for (let i = 0; i < passive.length; i++) events.push(passive[i]);

        return { ok: true, events: events, current: game.current, turn: game.turn };
    }

    /** 深拷贝一局，供 AI 试算。 */
    function cloneGame(game) {
        const copy = {
            board: [],
            units: [],
            current: game.current,
            turn: game.turn,
            over: game.over,
            winner: game.winner
        };
        const map = new Map();
        for (let i = 0; i < game.units.length; i++) {
            const unit = Object.assign({}, game.units[i]);
            map.set(unit.id, unit);
            copy.units.push(unit);
        }
        for (let r = 0; r < RULES.BOARD; r++) {
            const row = new Array(RULES.BOARD).fill(null);
            for (let c = 0; c < RULES.BOARD; c++) {
                const unit = game.board[r][c];
                row[c] = unit ? map.get(unit.id) : null;
            }
            copy.board.push(row);
        }
        return copy;
    }

    return Object.freeze({
        RULES: RULES,
        DIRECTIONS: DIRECTIONS,
        key: key,
        inBounds: inBounds,
        manhattan: manhattan,
        createGame: createGame,
        unitAt: unitAt,
        getUnit: getUnit,
        unitsOf: unitsOf,
        aliveCount: aliveCount,
        reachable: reachable,
        moveUnit: moveUnit,
        moveAndResolve: moveAndResolve,
        waitUnit: waitUnit,
        detectFormations: detectFormations,
        checkPassiveAttacks: checkPassiveAttacks,
        canAttack: canAttack,
        attackUnit: attackUnit,
        checkEnd: checkEnd,
        endTurn: endTurn,
        startTurn: startTurn,
        cloneGame: cloneGame
    });
});
