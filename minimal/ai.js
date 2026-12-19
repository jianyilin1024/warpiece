/**
 * 最简战棋 · 民夫阵型 AI
 *
 * 民夫没有主动攻击，AI 的所有伤害都来自“把两名民夫摆成对角、让敌人落在缺口里”
 * 的被动攻击。因此 AI 每步只做一件事：
 *   1. 对每个还没移动的民夫，试算所有可达落点（含原地待机）；
 *   2. 在克隆局面上移动、结算被动攻击，给“造成伤害 / 受到伤害 / 走位”打分；
 *   3. 选分数最高的一步执行。
 *
 * 输出仍然是单步动作，方便页面逐步播放和暂停。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./rules.js'));
    } else {
        root.MinimalAI = factory(root.MinimalRules);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (R) {
    'use strict';

    function enemiesOf(game, unit) {
        return game.units.filter(function (u) { return u.player !== unit.player; });
    }

    function minDistanceToEnemy(game, unit) {
        let best = Infinity;
        const enemies = enemiesOf(game, unit);
        for (let i = 0; i < enemies.length; i++) {
            const d = R.manhattan(enemies[i], unit);
            if (d < best) best = d;
        }
        return best;
    }

    function diagonalPartnerCount(game, unit) {
        let count = 0;
        const units = game.units;
        for (let i = 0; i < units.length; i++) {
            const other = units[i];
            if (other.id === unit.id || other.player !== unit.player) continue;
            if (Math.abs(other.row - unit.row) === 1 && Math.abs(other.col - unit.col) === 1) {
                count++;
            }
        }
        return count;
    }

    function adjacentEnemyCount(game, unit) {
        let count = 0;
        const enemies = enemiesOf(game, unit);
        for (let i = 0; i < enemies.length; i++) {
            if (R.manhattan(enemies[i], unit) === 1) count++;
        }
        return count;
    }

    /** 站在敌方阵型的缺口里有多危险（无论对方本轮是否已经触发过）。 */
    function enemyGapThreat(game, unit) {
        let count = 0;
        const formations = R.detectFormations(game);
        for (let i = 0; i < formations.length; i++) {
            const formation = formations[i];
            if (formation.player === unit.player) continue;
            for (let g = 0; g < formation.gaps.length; g++) {
                const gap = formation.gaps[g];
                if (gap.row === unit.row && gap.col === unit.col) {
                    count++;
                    break;
                }
            }
        }
        return count;
    }

    /**
     * 两步夹击预判：
     * 当前单位移动到某个角后，是否还存在“另一个未移动的己方民夫能在本回合内
     * 走到这个 2×2 的另一角”的走法。如果能，下一步就可以完成阵型并触发被动攻击。
     *
     * 敌人本回合不会移动，所以这种两步夹击是可靠的。
     */
    function pincerSetupBonus(game, unit) {
        if (unit.attackedThisRound) return false;

        const enemies = enemiesOf(game, unit);
        for (let e = 0; e < enemies.length; e++) {
            const enemy = enemies[e];

            const blockOrigins = [
                [enemy.row - 1, enemy.col - 1],
                [enemy.row - 1, enemy.col],
                [enemy.row, enemy.col - 1],
                [enemy.row, enemy.col]
            ];

            for (let b = 0; b < blockOrigins.length; b++) {
                const br = blockOrigins[b][0];
                const bc = blockOrigins[b][1];
                if (br < 0 || bc < 0 || br + 1 >= R.RULES.BOARD || bc + 1 >= R.RULES.BOARD) continue;

                const cells = [
                    { row: br, col: bc },
                    { row: br, col: bc + 1 },
                    { row: br + 1, col: bc },
                    { row: br + 1, col: bc + 1 }
                ];
                const idx = cells.findIndex(function (cell) {
                    return cell.row === enemy.row && cell.col === enemy.col;
                });
                if (idx === -1) continue;

                // 敌人所在对角线的另一条对角线 = 两名民夫要占的两个角
                const pairIdx = (idx === 0 || idx === 3) ? [1, 2] : [0, 3];
                const pair = [cells[pairIdx[0]], cells[pairIdx[1]]];

                const myCell = pair.find(function (cell) {
                    return cell.row === unit.row && cell.col === unit.col;
                });
                if (!myCell) continue;
                const otherCell = pair.find(function (cell) { return cell !== myCell; });
                if (game.board[otherCell.row][otherCell.col] !== null) continue;

                // 2×2 内除敌人外的另一格不能有己方单位（否则会变成 3 人，不成阵）
                let blocked = false;
                for (let c = 0; c < cells.length; c++) {
                    const cell = cells[c];
                    if (cell === myCell || cell === otherCell) continue;
                    if (cell.row === enemy.row && cell.col === enemy.col) continue;
                    const occupant = game.board[cell.row][cell.col];
                    if (occupant && occupant.player === unit.player) {
                        blocked = true;
                        break;
                    }
                }
                if (blocked) continue;

                // 找另一个未移动、本轮未攻击的己方民夫，且它能走到另一角
                for (let p = 0; p < game.units.length; p++) {
                    const partner = game.units[p];
                    if (partner.id === unit.id) continue;
                    if (partner.player !== unit.player) continue;
                    if (partner.moved || partner.attackedThisRound) continue;
                    if (R.reachable(game, partner).has(otherCell.row + ',' + otherCell.col)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * 试算一步。
     * @param {boolean} isStay 原地待机（不移动，不触发新的被动攻击）
     */
    function evaluate(game, unit, row, col, isStay) {
        const clone = R.cloneGame(game);
        const cloneUnit = clone.units.find(function (u) { return u.id === unit.id; });
        if (!cloneUnit) return null;

        let events = [];
        if (isStay) {
            cloneUnit.moved = true;
        } else {
            const moved = R.moveUnit(clone, cloneUnit, row, col);
            if (!moved.ok) return null;
            events = R.checkPassiveAttacks(clone);
        }

        let score = isStay ? 0 : 0.25;

        for (let i = 0; i < events.length; i++) {
            const event = events[i];
            for (let h = 0; h < event.hits.length; h++) {
                const hit = event.hits[h];
                if (event.player === game.current) {
                    score += hit.damage * 10;
                    if (hit.killed) score += 60;
                } else {
                    score -= hit.damage * 14;
                    if (hit.killed) score -= 90;
                }
            }
        }

        const after = clone.units.find(function (u) { return u.id === unit.id; });
        if (!after) {
            score -= 300;   // 这一步把自己送死了
        } else {
            score -= minDistanceToEnemy(clone, after) * 1.5;
            score += diagonalPartnerCount(clone, after) * 2.2;
            score += adjacentEnemyCount(clone, after) * 0.6;
            score -= enemyGapThreat(clone, after) * 1.5;

            // 没有立即造成伤害的走法，如果有“下一步可完成夹击”的价值，给一个高额引导分
            const dealtDamage = events.some(function (event) {
                return event.player === game.current && event.hits.length > 0;
            });
            if (!isStay && !dealtDamage && pincerSetupBonus(clone, after)) {
                score += 50;
            }
        }

        return {
            score: score,
            unit: unit,
            row: row,
            col: col,
            isStay: isStay
        };
    }

    /**
     * 决定当前玩家的下一步。
     * @returns {{type:'move',unit:Object,row:number,col:number}
     *          |{type:'wait',unit:Object}
     *          |{type:'endTurn'}
     *          |{type:'none'}}
     */
    function chooseStep(game) {
        if (!game || game.over) return { type: 'none' };

        const mine = R.unitsOf(game, game.current).filter(function (u) { return !u.moved; });
        if (mine.length === 0) return { type: 'endTurn' };

        let best = null;

        for (let i = 0; i < mine.length; i++) {
            const unit = mine[i];

            const stay = evaluate(game, unit, unit.row, unit.col, true);
            if (stay && (!best || stay.score > best.score)) best = stay;

            const reach = R.reachable(game, unit);
            reach.forEach(function (distance, k) {
                if (distance === 0) return;
                const parts = k.split(',');
                const row = Number(parts[0]);
                const col = Number(parts[1]);
                const candidate = evaluate(game, unit, row, col, false);
                if (candidate && (!best || candidate.score > best.score)) best = candidate;
            });
        }

        if (!best) return { type: 'endTurn' };
        if (best.isStay) return { type: 'wait', unit: best.unit };
        return { type: 'move', unit: best.unit, row: best.row, col: best.col };
    }

    function applyStep(game, step) {
        if (!step) return { ok: false, reason: 'no-step' };
        switch (step.type) {
            case 'move':
                return R.moveAndResolve(game, step.unit, step.row, step.col);
            case 'wait':
                return R.waitUnit(game, step.unit);
            case 'endTurn':
                return R.endTurn(game);
            default:
                return { ok: false, reason: 'unknown-step' };
        }
    }

    /**
     * 无头执行当前玩家的整个回合，结束时自动开始下一回合。
     * 注意：调用前需要先对当前玩家调用过 R.startTurn。
     * @returns {Array<{step, result}>}
     */
    function playTurn(game, maxSteps) {
        const limit = maxSteps || 200;
        const actions = [];

        for (let i = 0; i < limit; i++) {
            if (!game || game.over) break;
            const step = chooseStep(game);
            if (!step || step.type === 'none') break;

            const result = applyStep(game, step);
            actions.push({ step: step, result: result });

            if (step.type === 'endTurn') {
                if (!game.over) R.startTurn(game);
                break;
            }
        }

        return actions;
    }

    return Object.freeze({
        chooseStep: chooseStep,
        applyStep: applyStep,
        playTurn: playTurn,
        evaluate: evaluate
    });
});
