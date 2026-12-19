/**
 * 最简战棋 · 民夫阵型规则无头测试
 * 运行：node minimal/test_rules.js
 */
'use strict';

const assert = require('assert');
const R = require('./rules.js');
const AI = require('./ai.js');

let passed = 0;
const failures = [];

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log('[ok] ' + name);
    } catch (err) {
        failures.push({ name: name, error: err });
        console.error('[FAIL] ' + name + '\n       ' + err.message);
    }
}

let spawnSerial = 0;

function emptyGame() {
    const game = R.createGame();
    game.units = [];
    for (let r = 0; r < R.RULES.BOARD; r++) {
        for (let c = 0; c < R.RULES.BOARD; c++) {
            game.board[r][c] = null;
        }
    }
    return game;
}

function spawn(game, player, row, col) {
    const unit = {
        id: 'test-' + (++spawnSerial),
        type: 'civilian',
        player: player,
        row: row,
        col: col,
        hp: R.RULES.HP,
        maxHp: R.RULES.HP,
        mov: R.RULES.MOV,
        alive: true,
        moved: false,
        attackedThisRound: false
    };
    game.board[row][col] = unit;
    game.units.push(unit);
    return unit;
}

function explodeBoard(game) {
    const positions = new Set();
    for (let r = 0; r < R.RULES.BOARD; r++) {
        for (let c = 0; c < R.RULES.BOARD; c++) {
            const unit = game.board[r][c];
            if (!unit) continue;
            const k = r + ',' + c;
            assert.ok(!positions.has(k), 'board 出现重叠单位 ' + k);
            positions.add(k);
            assert.strictEqual(unit.row, r, '单位 row 与 board 不一致');
            assert.strictEqual(unit.col, c, '单位 col 与 board 不一致');
            assert.ok(game.units.indexOf(unit) !== -1, 'board 上的单位不在 units 数组');
            assert.ok(unit.hp > 0, '存活单位 hp 必须 > 0');
        }
    }
    for (const unit of game.units) {
        assert.ok(unit.alive, 'units 中存在已死亡单位');
        assert.strictEqual(game.board[unit.row][unit.col], unit, 'units 数组单位未落到 board');
        assert.ok(Number.isInteger(unit.row) && unit.row >= 0 && unit.row < R.RULES.BOARD, 'row 越界');
        assert.ok(Number.isInteger(unit.col) && unit.col >= 0 && unit.col < R.RULES.BOARD, 'col 越界');
        assert.ok(unit.hp >= 1 && unit.hp <= unit.maxHp, 'hp 超出范围');
    }
}

function formationAt(game, row, col, player) {
    return R.detectFormations(game).find(function (f) {
        return f.player === player && f.block.row === row && f.block.col === col;
    });
}

function hasCell(cells, row, col) {
    return cells.some(function (cell) { return cell.row === row && cell.col === col; });
}

// ── 初始局面 ──────────────────────────────────────────────

test('初始：10×10，双方各 10 名民夫，无主动攻击属性', function () {
    const game = R.createGame();
    assert.strictEqual(game.board.length, 10);
    assert.ok(game.board.every(function (row) { return row.length === 10; }));
    assert.strictEqual(game.units.length, 20);
    assert.strictEqual(R.aliveCount(game, 1), 10);
    assert.strictEqual(R.aliveCount(game, 2), 10);
    assert.strictEqual(game.current, 1);
    assert.strictEqual(game.turn, 1);
    assert.strictEqual(game.over, false);
    for (const unit of game.units) {
        assert.strictEqual(unit.type, 'civilian');
        assert.strictEqual(unit.hp, 8);
        assert.strictEqual(unit.maxHp, 8);
        assert.strictEqual(unit.mov, 3);
        assert.strictEqual(unit.atk, undefined, '民夫不应有主动攻击力字段');
        assert.strictEqual(unit.range, undefined, '民夫不应有主动射程字段');
    }
    explodeBoard(game);
});

test('初始：双方部署在两侧，且开局没有现成阵型', function () {
    const game = R.createGame();
    for (const unit of R.unitsOf(game, 1)) {
        assert.ok(unit.col === 0 || unit.col === 1, '蓝方应在 0/1 列');
        assert.ok(unit.row >= 2 && unit.row <= 6, '蓝方应在行 2~6');
    }
    for (const unit of R.unitsOf(game, 2)) {
        assert.ok(unit.col === 8 || unit.col === 9, '红方应在 8/9 列');
        assert.ok(unit.row >= 2 && unit.row <= 6, '红方应在行 2~6');
    }
    assert.strictEqual(R.detectFormations(game).length, 0, '2×5 实心方块内不应有阵型');
});

// ── 移动 ──────────────────────────────────────────────────

test('移动：空棋盘角格 3 移动力可达 15 格', function () {
    const game = emptyGame();
    const unit = spawn(game, 1, 2, 0);
    const reach = R.reachable(game, unit);
    assert.strictEqual(reach.size, 15);
    assert.strictEqual(reach.get('2,0'), 0);
    assert.strictEqual(reach.get('2,3'), 3);
    assert.ok(!reach.has('2,4'));
});

test('移动：空棋盘中心 3 移动力可达 25 格', function () {
    const game = emptyGame();
    const unit = spawn(game, 1, 5, 5);
    assert.strictEqual(R.reachable(game, unit).size, 25);
});

test('移动：不能穿人、不能落在单位上', function () {
    const game = emptyGame();
    const unit = spawn(game, 1, 2, 0);
    spawn(game, 1, 2, 1);
    const reach = R.reachable(game, unit);
    assert.ok(!reach.has('2,1'));
    assert.ok(!reach.has('2,2'));
    assert.ok(reach.has('1,0'));
    assert.strictEqual(R.moveUnit(game, unit, 2, 1).reason, 'occupied');
});

test('移动：一次移动后不能再次移动；距离/越界/非当前方校验', function () {
    const game = emptyGame();
    const unit = spawn(game, 1, 2, 0);
    assert.strictEqual(R.moveUnit(game, unit, 2, 4).reason, 'too-far');
    assert.strictEqual(R.moveUnit(game, unit, 2, 0).reason, 'same-cell');
    assert.strictEqual(R.moveUnit(game, unit, -1, 0).reason, 'out-of-bounds');

    const enemy = spawn(game, 2, 8, 9);
    assert.strictEqual(R.moveUnit(game, enemy, 8, 8).reason, 'not-your-turn');

    const result = R.moveUnit(game, unit, 2, 3);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.distance, 3);
    assert.strictEqual(unit.col, 3);
    assert.strictEqual(unit.moved, true);
    assert.strictEqual(R.moveUnit(game, unit, 1, 3).reason, 'already-moved');
});

test('移动：待机只标记移动过，不改变位置', function () {
    const game = emptyGame();
    const unit = spawn(game, 1, 5, 5);
    assert.strictEqual(R.waitUnit(game, unit).ok, true);
    assert.strictEqual(unit.moved, true);
    assert.strictEqual(unit.row, 5);
    assert.strictEqual(unit.col, 5);
    assert.strictEqual(R.waitUnit(game, unit).reason, 'already-moved');
});

// ── 阵型判定 ──────────────────────────────────────────────

test('阵型：左上-右下对角 2 人成阵，缺口为另外两格', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    const formations = R.detectFormations(game);
    assert.strictEqual(formations.length, 1);
    const f = formations[0];
    assert.strictEqual(f.player, 1);
    assert.strictEqual(f.block.row, 4);
    assert.strictEqual(f.block.col, 4);
    assert.strictEqual(f.gaps.length, 2);
    assert.ok(hasCell(f.gaps, 4, 5), '缺口应包含 (4,5)');
    assert.ok(hasCell(f.gaps, 5, 4), '缺口应包含 (5,4)');
});

test('阵型：右上-左下对角 2 人成阵，缺口为另外两格', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 5);
    spawn(game, 1, 5, 4);
    const f = formationAt(game, 4, 4, 1);
    assert.ok(f, '应检测到阵型');
    assert.strictEqual(f.gaps.length, 2);
    assert.ok(hasCell(f.gaps, 4, 4));
    assert.ok(hasCell(f.gaps, 5, 5));
});

test('阵型：正交相邻 / 2×2 内 3 人 / 2×2 内 4 人都不成阵', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 4, 5);
    assert.strictEqual(R.detectFormations(game).length, 0, '正交相邻不应成阵');

    spawn(game, 1, 5, 5);
    assert.strictEqual(R.detectFormations(game).length, 0, '2×2 内 3 人不应成阵');

    spawn(game, 1, 5, 4);
    assert.strictEqual(R.detectFormations(game).length, 0, '2×2 内 4 人不应成阵');
});

test('阵型：3 人斜线只保留 1 对（一个民夫只属于一个阵型）', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    spawn(game, 1, 6, 6);
    const formations = R.detectFormations(game);
    assert.strictEqual(formations.length, 1, '3 人斜线不应同时成立 2 个阵型');
    const ids = formations.reduce(function (all, f) { return all.concat(f.unitIds); }, []);
    assert.strictEqual(new Set(ids).size, ids.length, '同一民夫不能出现在两个阵型中');
});

test('阵型：密集棋盘中每个民夫最多属于一个阵型', function () {
    const game = emptyGame();
    const positions = [[0, 0], [0, 2], [1, 1], [1, 3], [2, 0], [2, 2], [3, 1], [3, 3]];
    for (const pos of positions) spawn(game, 1, pos[0], pos[1]);

    const formations = R.detectFormations(game);
    assert.ok(formations.length > 0, '密集棋盘应至少能配出阵型');
    assert.ok(formations.length <= 4, '8 名民夫最多 4 个阵型，实际 ' + formations.length);
    const ids = formations.reduce(function (all, f) { return all.concat(f.unitIds); }, []);
    assert.strictEqual(new Set(ids).size, ids.length, '阵型之间不应共用民夫');
});

test('阵型：缺口内有敌人时阵型仍然成立', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    spawn(game, 2, 4, 5);
    const f = formationAt(game, 4, 4, 1);
    assert.ok(f, '缺口有敌人不影响成阵');
    assert.strictEqual(f.gaps.length, 2);
    assert.strictEqual(game.board[4][5].player, 2);
});

// ── 主动攻击不存在 ────────────────────────────────────────

test('民夫不能主动攻击', function () {
    const game = emptyGame();
    const a = spawn(game, 1, 5, 4);
    const b = spawn(game, 2, 5, 5);
    assert.strictEqual(R.canAttack(game, a, b), false);
    const result = R.attackUnit(game, a, b);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.reason, 'passive-only');
    assert.strictEqual(b.hp, 8, '主动攻击不应造成伤害');
    assert.strictEqual(a.moved, false);
});

// ── 被动攻击 ──────────────────────────────────────────────

test('被动攻击：敌人进入缺口，自动造成 6 点伤害并标记阵型', function () {
    const game = emptyGame();
    const a = spawn(game, 1, 4, 4);
    const b = spawn(game, 1, 5, 5);
    const enemy = spawn(game, 2, 4, 5);

    const events = R.checkPassiveAttacks(game);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].player, 1);
    assert.strictEqual(events[0].hits.length, 1);
    assert.strictEqual(events[0].hits[0].damage, 6);
    assert.strictEqual(events[0].hits[0].killed, false);
    assert.strictEqual(enemy.hp, 2);
    assert.strictEqual(a.attackedThisRound, true);
    assert.strictEqual(b.attackedThisRound, true);

    const second = R.checkPassiveAttacks(game);
    assert.strictEqual(second.length, 0, '同一轮不能再次触发');
    assert.strictEqual(enemy.hp, 2);
});

test('被动攻击：两个缺口都有敌人时各打 6 点（2v2 对角时双方阵型互打）', function () {
    const game = emptyGame();
    const a = spawn(game, 1, 4, 4);
    const b = spawn(game, 1, 5, 5);
    const e1 = spawn(game, 2, 4, 5);
    const e2 = spawn(game, 2, 5, 4);

    const events = R.checkPassiveAttacks(game);
    // 2×2 内双方各有 2 人，双方都成阵：蓝方打红方两个缺口，红方打蓝方两个缺口
    assert.strictEqual(events.length, 2);
    assert.strictEqual(events[0].player, 1);
    assert.strictEqual(events[1].player, 2);
    assert.strictEqual(e1.hp, 2);
    assert.strictEqual(e2.hp, 2);
    assert.strictEqual(a.hp, 2);
    assert.strictEqual(b.hp, 2);
});

test('被动攻击：敌人在阵型外（非缺口）不触发', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    const enemy = spawn(game, 2, 4, 6);
    const events = R.checkPassiveAttacks(game);
    assert.strictEqual(events.length, 0);
    assert.strictEqual(enemy.hp, 8);
});

test('被动攻击：阵型中有一人本轮已攻击过，则不再触发', function () {
    const game = emptyGame();
    const a = spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    const enemy = spawn(game, 2, 4, 5);
    a.attackedThisRound = true;

    const events = R.checkPassiveAttacks(game);
    assert.strictEqual(events.length, 0);
    assert.strictEqual(enemy.hp, 8);
});

test('被动攻击：击杀后从 board/units 移除，并判定胜负', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    const enemy = spawn(game, 2, 4, 5);
    enemy.hp = 2;

    const events = R.checkPassiveAttacks(game);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].hits[0].killed, true);
    assert.strictEqual(game.board[4][5], null);
    assert.strictEqual(game.units.indexOf(enemy), -1);
    assert.strictEqual(game.over, true);
    assert.strictEqual(game.winner, 1);
    explodeBoard(game);
});

test('被动攻击：不消耗移动，打过人后本回合仍可移动', function () {
    const game = emptyGame();
    const a = spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    spawn(game, 2, 4, 5);

    R.checkPassiveAttacks(game);
    assert.strictEqual(a.attackedThisRound, true);
    assert.strictEqual(a.moved, false);
    assert.strictEqual(R.moveUnit(game, a, 3, 4).ok, true);
});

// ── 移动与阵型的联动 ──────────────────────────────────────

test('移动成阵：第二名民夫走对角位，自动夹击缺口中的敌人', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    const mover = spawn(game, 1, 5, 6);
    const enemy = spawn(game, 2, 4, 5);

    assert.strictEqual(R.detectFormations(game).length, 0, '移动前尚未成阵');
    const result = R.moveAndResolve(game, mover, 5, 5);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.distance, 1);
    assert.strictEqual(result.passive.length, 1, '移动成阵后应触发被动攻击');
    assert.strictEqual(enemy.hp, 2);
});

test('移动进敌方缺口：会被敌方阵型被动攻击', function () {
    const game = emptyGame();
    spawn(game, 2, 4, 4);
    spawn(game, 2, 5, 5);
    const mover = spawn(game, 1, 3, 5);

    const result = R.moveAndResolve(game, mover, 4, 5);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.passive.length, 1);
    assert.strictEqual(result.passive[0].player, 2, '应由红方阵型反击');
    assert.strictEqual(mover.hp, 2);
    explodeBoard(game);
});

// ── 回合与轮次 ────────────────────────────────────────────

test('回合：切换玩家、重置当前方移动、保留上一方 moved', function () {
    const game = R.createGame();
    R.startTurn(game);
    const p1Unit = R.unitsOf(game, 1)[0];
    const p2Unit = R.unitsOf(game, 2)[0];
    R.moveUnit(game, p1Unit, 1, 0);
    assert.strictEqual(p1Unit.moved, true);

    R.endTurn(game);
    assert.strictEqual(game.current, 2);
    R.startTurn(game);
    assert.strictEqual(p2Unit.moved, false, '红方新回合应重置移动');
    assert.strictEqual(p1Unit.moved, true, '蓝方 moved 保持');

    R.endTurn(game);
    assert.strictEqual(game.current, 1);
    R.startTurn(game);
    assert.strictEqual(p1Unit.moved, false, '蓝方回到自己回合应重置移动');
});

test('回合：新一轮开始时清除 attackedThisRound，敌人可再次被被动攻击', function () {
    const game = emptyGame();
    spawn(game, 1, 4, 4);
    spawn(game, 1, 5, 5);
    const enemy = spawn(game, 2, 4, 5);

    R.checkPassiveAttacks(game);
    assert.strictEqual(enemy.hp, 2);

    R.endTurn(game);          // 蓝方 -> 红方
    R.startTurn(game);        // 红方回合：不清除蓝方标记，不应再次挨打
    assert.strictEqual(enemy.hp, 2);

    R.endTurn(game);          // 红方 -> 蓝方
    const start = R.startTurn(game); // 新一轮：清除标记并结算
    assert.strictEqual(start.events.length, 1, '新一轮应再次触发');
    assert.strictEqual(enemy.hp, 0);
    assert.strictEqual(game.over, true);
});

test('回合：120 个玩家回合后判和', function () {
    const game = R.createGame();
    for (let i = 0; i < R.RULES.TURN_LIMIT - 1; i++) {
        assert.strictEqual(R.endTurn(game).ok, true);
    }
    assert.strictEqual(game.turn, R.RULES.TURN_LIMIT);
    assert.strictEqual(game.over, false);
    R.endTurn(game);
    assert.strictEqual(game.over, true);
    assert.strictEqual(game.winner, 'draw');
});

// ── 深拷贝 ────────────────────────────────────────────────

test('cloneGame：试算移动和伤害不影响原局', function () {
    const game = emptyGame();
    const unit = spawn(game, 1, 5, 5);
    spawn(game, 2, 4, 5);
    const copy = R.cloneGame(game);
    const copyUnit = copy.units.find(function (u) { return u.id === unit.id; });

    assert.strictEqual(R.moveUnit(copy, copyUnit, 4, 4).ok, true);
    assert.strictEqual(unit.row, 5);
    assert.strictEqual(unit.col, 5);
    assert.strictEqual(copyUnit.row, 4);
    assert.strictEqual(game.board[4][4], null);
    assert.strictEqual(copy.board[4][4], copyUnit);
});

// ── AI ────────────────────────────────────────────────────

test('AI：能找到“移动成阵夹击缺口敌人”的一步', function () {
    const game = emptyGame();
    game.current = 2;
    R.startTurn(game);
    spawn(game, 2, 4, 4);
    spawn(game, 2, 5, 6);
    const enemy = spawn(game, 1, 4, 5);

    const step = AI.chooseStep(game);
    assert.strictEqual(step.type, 'move', 'AI 应选择移动而不是待机');
    const result = AI.applyStep(game, step);
    assert.strictEqual(result.ok, true);
    assert.ok(result.passive && result.passive.length >= 1, 'AI 的移动应触发被动攻击');
    assert.ok(enemy.hp < 8, 'AI 应对缺口中的敌人造成伤害');
});

test('AI：动作只有移动/待机/结束回合，不存在主动攻击', function () {
    const game = R.createGame();
    R.startTurn(game);
    const step = AI.chooseStep(game);
    assert.ok(['move', 'wait', 'endTurn'].indexOf(step.type) !== -1, '非法 AI 动作: ' + step.type);
});

test('AI 对 AI：整局可正常结束，状态自洽且结果确定', function () {
    function simulate() {
        const game = R.createGame();
        R.startTurn(game);
        let playerTurns = 0;

        while (!game.over && playerTurns < R.RULES.TURN_LIMIT + 5) {
            const beforeTurn = game.turn;
            const actions = AI.playTurn(game);
            playerTurns++;
            explodeBoard(game);
            assert.ok(actions.length > 0, 'AI 回合不应为空');
            assert.ok(game.turn > beforeTurn || game.over, 'AI 回合没有结束');
            assert.ok(playerTurns <= R.RULES.TURN_LIMIT + 1, 'AI 对局超过回合上限');
        }

        return { game: game, playerTurns: playerTurns };
    }

    const a = simulate();
    assert.strictEqual(a.game.over, true, 'AI 对局应在回合上限内结束');
    assert.ok([1, 2, 'draw'].indexOf(a.game.winner) !== -1, '非法胜负: ' + a.game.winner);

    const b = simulate();
    assert.strictEqual(b.game.winner, a.game.winner, 'AI 应具有确定性');
    assert.strictEqual(b.playerTurns, a.playerTurns, 'AI 回合数应具有确定性');
});

// ── 汇总 ──────────────────────────────────────────────────

console.log('\n' + passed + ' passed, ' + failures.length + ' failed');
if (failures.length > 0) {
    process.exitCode = 1;
}
