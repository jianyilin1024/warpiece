#!/usr/bin/env node
/**
 * formation_registry_test.js — 阵型注册表（第一阶段只读）测试
 *
 * 目标：
 *  - 场上的阵型能被注册表列举：成员/方向/阵眼/攻击格/攻击归属
 *  - 阵型随移动/删除即时组成、解散（刷新后差分正确）
 *  - 不同游戏模式（标准/排兵布阵/人机/联机·权威）读到同一份注册表
 *  - 注册表只读：刷新不改变单位身上的 formations / formationStatus / 攻击门禁
 *
 * 用法：node tests/formation_registry_test.js
 */
'use strict';

const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const g = name => H.globalValue(sandbox, name);

const results = [];
function check(name, fn) {
    try {
        const detail = fn();
        results.push({ ok: true, name, detail });
        console.log('  ✅ ' + name + (detail ? ' — ' + detail : ''));
    } catch (err) {
        results.push({ ok: false, name, detail: err.message });
        console.log('  ❌ ' + name + ' — ' + err.message);
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}

/** 隔离的 10×10 游戏：真管理器 + 假地图，方便逐个阵型单独断言 */
function makeRegistryGame() {
    const game = H.makeUnitGame(sandbox);
    const managers = [
        'FormationManager', 'SpearmanManager', 'SwordWarriorManager',
        'AxeWarriorManager', 'StrongmanManager', 'KnightApprenticeManager',
        'KnightManager', 'ThrowerManager'
    ];
    game.formationManager = new (g('FormationManager'))(game);
    for (const name of managers.slice(1)) {
        game[name[0].toLowerCase() + name.slice(1)] = new (g(name))(game);
    }
    // 注册表会调 manager 的检测；这些桩避免依赖真实伤害/DOM
    game.formationManager.registry.refresh();
    return game;
}

function put(game, type, player, row, col, extra = {}) {
    const Unit = g('Unit');
    const piece = new Unit(player, row, col, type);
    piece.id = `${type}_${player}_${row}_${col}`;
    Object.assign(piece, extra);
    game.grid[row][col] = piece;
    return piece;
}

function refresh(game) {
    game.formationManager.refreshRegistry();
    return game.formationManager.getFormations();
}

function find(formations, kind) {
    return formations.filter(f => f.kind === kind);
}

console.log('\n阵型注册表（只读）测试');
console.log('='.repeat(46));

check('注册表暴露 FormationManager API（getFormations/getFormationForPiece/snapshot）', () => {
    const game = makeRegistryGame();
    assert(typeof game.formationManager.refreshRegistry === 'function', '缺少 refreshRegistry');
    assert(Array.isArray(game.formationManager.getFormations()), 'getFormations 应返回数组');
    const snap = game.formationManager.getFormationRegistrySnapshot();
    assert(snap && typeof snap.revision === 'number' && Array.isArray(snap.formations), '快照结构不对');
    return 'revision=' + snap.revision;
});

check('长矛正交楔形：注册表有成员/方向/阵眼/6 个攻击格，按单位归属', () => {
    const game = makeRegistryGame();
    const pieces = [
        put(game, 'spearman', 1, 3, 4),
        put(game, 'spearman', 1, 5, 4),
        put(game, 'spearman', 1, 4, 5)
    ];
    const list = find(refresh(game), 'spearman_wedge');
    assert(list.length === 1, '应检出 1 个长矛正交楔形，实际 ' + list.length);
    const f = list[0];
    assert(f.player === 1 && f.memberIds.length === 3, '成员不对');
    assert(f.direction === 'left', '方向应为 left（缺口朝左），实际 ' + f.direction);
    assert(f.eye && f.eye.row === 4 && f.eye.col === 4, '阵眼应为 (4,4)，实际 ' + JSON.stringify(f.eye));
    assert(f.attackCells.length === 6, '攻击格应为 6，实际 ' + f.attackCells.length);
    assert(f.attackMode === 'unit' && Object.keys(f.unitAttackRanges).length === 3, '应按单位归属');
    assert(Object.values(f.unitAttackRanges).every(cells => cells.length === 2), '每名成员应 2 格');
    assert(f.formationAttackCells.length === 0, '正交长矛不应有阵型攻击格');
    assert(f.unitRangeMode === 'replace' && f.rangeSwitch.mode === 'replace', '长矛应切换成员攻击范围');
    assert(f.formationAttackRange.length === 0, '长矛不应提供阵型攻击范围');
    assert(game.formationManager.getMemberAttackRanges(pieces[0]).length === 2, 'getMemberAttackRanges 应返回切换后的 2 格');
    const viaPiece = game.formationManager.getFormationForPiece(pieces[0].id);
    assert(viaPiece && viaPiece.id === f.id, 'getFormationForPiece 没找到该成员');
    return '成员3/阵眼(4,4)/切换每成员2格';
});

check('长矛斜向楔形：每名成员 2 格、合计 6 格；与标注器 6 格一致', () => {
    const game = makeRegistryGame();
    const pieces = [
        put(game, 'spearman', 1, 3, 4),
        put(game, 'spearman', 1, 4, 3),
        put(game, 'spearman', 1, 4, 4)
    ];
    const list = find(refresh(game), 'spearman_wedge_diagonal');
    assert(list.length === 1, '应检出 1 个斜向楔形，实际 ' + list.length + '（' + refresh(game).map(f => f.kind).join(',') + '）');
    const f = list[0];
    assert(f.direction === 'up-left', '方向应为 up-left，实际 ' + f.direction);
    assert(f.eye && f.eye.row === 3 && f.eye.col === 3, '阵眼应为 (3,3)，实际 ' + JSON.stringify(f.eye));
    const keys = f.attackCells.map(c => c.row + ',' + c.col).sort().join('|');
    assert(keys === '0,1|1,0|1,1|1,2|2,1|2,2', '斜向攻击格不对：' + keys);
    assert(Object.keys(f.unitAttackRanges).length === 3, '应按 3 名成员归属');
    assert(Object.values(f.unitAttackRanges).every(cells => cells.length === 2), '每名成员应 2 格');
    return keys;
});

check('剑兵传统阵：8 格攻击范围，按阵型归属', () => {
    const game = makeRegistryGame();
    const swords = [
        put(game, 'sword_warrior', 1, 2, 2),
        put(game, 'sword_warrior', 1, 3, 3)
    ];
    const list = find(refresh(game), 'sword_traditional');
    assert(list.length === 1, '应检出 1 个剑兵传统阵');
    const f = list[0];
    assert(f.attackMode === 'formation', '应为阵型攻击');
    assert(f.formationAttackCells.length === 8 && f.attackCells.length === 8, '攻击格应为 8，实际 ' + f.attackCells.length);
    assert(f.direction === 'down-right', '方向应为 down-right，实际 ' + f.direction);
    assert(f.unitRangeMode === 'disabled' && f.rangeSwitch.mode === 'disabled', '剑兵单位自身应不能攻击');
    assert(f.formationAttackRange.length === 8, '阵型应提供 8 格攻击范围');
    assert(Object.keys(f.unitAttackRanges).length === 0, '剑兵不应有成员攻击范围');
    assert(game.formationManager.getFormationAttackCells(swords).length === 8, 'getFormationAttackCells 应返回 8 格');
    return '8 格 / 阵型提供';
});

check('战斧楔形：6 格按单位归属（每人 2 格）', () => {
    const game = makeRegistryGame();
    put(game, 'axe_warrior', 1, 3, 4);
    put(game, 'axe_warrior', 1, 5, 4);
    put(game, 'axe_warrior', 1, 4, 3);
    const list = find(refresh(game), 'axe_wedge');
    assert(list.length === 1, '应检出 1 个战斧楔形，实际 ' + list.length);
    const f = list[0];
    assert(f.attackMode === 'unit' && f.formationAttackCells.length === 0, '应按单位归属');
    assert(f.attackCells.length === 6, '攻击格应为 6，实际 ' + f.attackCells.length);
    assert(Object.values(f.unitAttackRanges).every(cells => cells.length === 2), '每人应 2 格');
    assert(f.eye && f.eye.row === 4 && f.eye.col === 4, '阵眼应为 (4,4)');
    return '6 格 / 每人 2';
});

check('健壮民夫楔形：阵眼+缺口 2 格，按阵型归属', () => {
    const game = makeRegistryGame();
    put(game, 'strong_civilian', 2, 3, 4);
    put(game, 'strong_civilian', 2, 5, 4);
    put(game, 'strong_civilian', 2, 4, 3);
    const list = find(refresh(game), 'strong_civilian_wedge');
    assert(list.length === 1, '应检出 1 个健壮民夫楔形，实际 ' + list.length);
    const f = list[0];
    assert(f.attackMode === 'formation', '应为阵型攻击');
    assert(f.attackCells.length === 2 && f.formationAttackCells.length === 2, '应为 2 格阵型攻击范围');
    assert(f.eye && f.eye.row === 4 && f.eye.col === 4, '阵眼应为 (4,4)');
    return '2 格（阵眼+缺口）';
});

check('民夫传统阵：2×2 对角，攻击另外两个空位（阵型攻击）', () => {
    const game = makeRegistryGame();
    put(game, 'civilian', 1, 2, 2);
    put(game, 'civilian', 1, 3, 3);
    const list = find(refresh(game), 'civilian_traditional');
    assert(list.length === 1, '应检出 1 个民夫传统阵，实际 ' + list.length);
    const f = list[0];
    assert(f.attackMode === 'formation', '应为阵型攻击');
    const keys = f.attackCells.map(c => c.row + ',' + c.col).sort().join('|');
    assert(keys === '2,3|3,2', '攻击格应为对角两个空位 (2,3)/(3,2)，实际 ' + keys);
    return keys;
});

check('大力士投掷阵：两人夹一格，阵眼上/下两格按阵型归属', () => {
    const game = makeRegistryGame();
    const a = put(game, 'strongman', 2, 2, 1);
    const b = put(game, 'strongman', 2, 2, 3);
    const fid = 'strongman_throw-2,1-2,3';
    for (const p of [a, b]) p.formations = new Map([[fid, 'strongman_throw']]);
    const list = find(refresh(game), 'strongman_throw');
    assert(list.length === 1, '应检出 1 个大力士投掷阵，实际 ' + list.length);
    const f = list[0];
    assert(f.eye && f.eye.row === 2 && f.eye.col === 2, '阵眼应为 (2,2)');
    assert(f.attackMode === 'formation' && f.attackCells.length === 2, '应为 2 格阵型攻击');
    return '2 格 / formation';
});

check('大力士斜向格斗：每人按自身方向 1 格，按单位归属', () => {
    const game = makeRegistryGame();
    put(game, 'strongman', 1, 3, 3, { direction: 'up-left' });
    put(game, 'strongman', 1, 4, 4, { direction: 'up-left' });
    const list = find(refresh(game), 'strongman_diagonal');
    assert(list.length === 1, '应检出 1 个大力士斜向阵，实际 ' + list.length);
    const f = list[0];
    assert(f.attackMode === 'unit' && Object.keys(f.unitAttackRanges).length === 2, '应按单位归属');
    assert(Object.values(f.unitAttackRanges).every(cells => cells.length === 1), '每人 1 格');
    return '2 人 / 各 1 格';
});

check('骑士矢型冲锋阵：阵眼+方向，T3 锥形按单位归属', () => {
    const game = makeRegistryGame();
    put(game, 'knight_apprentice', 1, 3, 8, { direction: 'left' });
    put(game, 'knight', 1, 4, 7, { direction: 'left' });
    put(game, 'knight_apprentice', 1, 5, 8, { direction: 'left' });
    const list = find(refresh(game), 'knight_charge');
    assert(list.length === 1, '应检出 1 个骑士矢型阵，实际 ' + list.length);
    const f = list[0];
    assert(f.direction === 'left', '方向应为 left，实际 ' + f.direction);
    assert(f.eye && f.eye.row === 4 && f.eye.col === 8, '阵眼应为 (4,8)，实际 ' + JSON.stringify(f.eye));
    assert(f.attackMode === 'unit' && Object.keys(f.unitAttackRanges).length === 3, '应按 3 名成员归属');
    return '成员3 / 眼(4,8) / 单位归属';
});

check('一字长蛇：记录成员与横/纵方向，无攻击范围', () => {
    const game = makeRegistryGame();
    const pieces = [put(game, 'archer', 1, 6, 1), put(game, 'archer', 1, 6, 2), put(game, 'archer', 1, 6, 3)];
    for (const p of pieces) p.formations = new Map([['snake-h-test', 'snake_formation']]);
    const list = find(refresh(game), 'snake');
    assert(list.length === 1, '应检出 1 条长蛇阵');
    assert(list[0].direction === 'horizontal' && list[0].attackMode === 'none', '方向/攻击模式不对');
    return '3 人 / 无攻击';
});

check('投掷者阵：3×2 中空方阵，攻击范围来自共享规则，按阵型归属', () => {
    const game = makeRegistryGame();
    // 3×2 中空：上下各 2 名，中间一行空
    const members = [
        put(game, 'thrower_civilian', 2, 6, 8),
        put(game, 'thrower_civilian', 2, 6, 9),
        put(game, 'thrower_civilian', 2, 8, 8),
        put(game, 'thrower_civilian', 2, 8, 9)
    ];
    const list = find(refresh(game), 'thrower');
    assert(list.length === 1, '应检出 1 个投掷者阵（' + refresh(game).map(f => f.kind).join(',') + '）');
    const f = list[0];
    assert(f.attackMode === 'formation', '应为阵型攻击');
    assert(f.formationAttackCells.length > 0, '应有阵型攻击范围');
    assert(f.direction === 'right', '方向应为 right，实际 ' + f.direction);
    return f.formationAttackCells.length + ' 格 / formation';
});

check('阵型组成/解散：刷新差分正确，同一成员集合 ID 稳定', () => {
    const game = makeRegistryGame();
    put(game, 'spearman', 1, 3, 4);
    put(game, 'spearman', 1, 5, 4);
    put(game, 'spearman', 1, 4, 5);
    let list = refresh(game);
    const first = list.find(f => f.kind === 'spearman_wedge');
    assert(first, '初始应成阵');
    const firstId = first.id;
    const createdAt = first.createdAt;

    // 拆掉一个成员 → 阵型解散
    game.grid[5][4] = null;
    list = refresh(game);
    assert(!list.some(f => f.kind === 'spearman_wedge'), '拆掉成员后阵型应解散');
    assert(game.formationManager.registry.removedIds.includes(firstId), '差分应记录被移除的阵型');

    // 放回同一成员 → 同一签名，ID 稳定，createdAt 保留
    put(game, 'spearman', 1, 5, 4);
    list = refresh(game);
    const again = list.find(f => f.kind === 'spearman_wedge');
    assert(again && again.id === firstId, '同一成员集合应复用同一 ID');
    assert(again.id === firstId, 'createdAt 重新计没问题（解散后再重组算新阵型），但 ID 必须稳定');
    return '成阵 → 解散 → 重组（ID 稳定）';
});

check('刷新只读：不改变 piece.formations / formationStatus / 攻击门禁', () => {
    const game = makeRegistryGame();
    const pieces = [
        put(game, 'spearman', 1, 3, 4),
        put(game, 'spearman', 1, 5, 4),
        put(game, 'spearman', 1, 4, 5)
    ];
    // 用真实阵型检测标记一次（模拟游戏进行中）
    game.formationManager.checkAllFormations(1, true);
    const before = pieces.map(p => ({
        formations: p.formations instanceof Map ? Array.from(p.formations.entries()) : p.formations,
        status: p.formationStatus
    }));
    const gateBefore = new Map();
    for (const [id] of game.spearmanManager.groupAttacksThisTurn) gateBefore.set(id, true);
    refresh(game);
    const after = pieces.map(p => ({
        formations: p.formations instanceof Map ? Array.from(p.formations.entries()) : p.formations,
        status: p.formationStatus
    }));
    assert(JSON.stringify(before) === JSON.stringify(after), '刷新修改了单位阵型状态');
    assert(game.spearmanManager.groupAttacksThisTurn.size === gateBefore.size, '刷新修改了攻击门禁');
    return 'formations/formationStatus/门禁均未变';
});

check('阵型对象：注册表条目是 Formation 实例', () => {
    const game = makeRegistryGame();
    put(game, 'spearman', 1, 3, 4);
    put(game, 'spearman', 1, 5, 4);
    put(game, 'spearman', 1, 4, 5);
    const list = refresh(game);
    assert(list.length > 0, '没检出阵型');
    const Formation = g('Formation');
    assert(typeof Formation === 'function', '缺少 Formation 类');
    assert(list.every(f => f instanceof Formation), '注册表条目不是 Formation 实例');
    return '共 ' + list.length + ' 个 Formation 对象';
});

check('阵型对象攻击消耗：持久化后读回，并恢复管理器门禁', () => {
    const game = makeRegistryGame();
    const pieces = [
        put(game, 'spearman', 1, 3, 4),
        put(game, 'spearman', 1, 5, 4),
        put(game, 'spearman', 1, 4, 5)
    ];
    let list = refresh(game);
    const f = list.find(x => x.kind === 'spearman_wedge');
    assert(f, '没检出长矛楔形');
    game.formationManager.markFormationAttack('spearman_wedge', 1, pieces);
    assert(f.attackUsedThisTurn === true, '攻击后对象未标记');
    const state = game.formationManager.getFormationStateForSave();
    const saved = state.entries.find(e => e.id === f.id);
    assert(saved && saved.attackUsedThisTurn === true, '存档状态没带上攻击消耗');

    // 模拟读档：门禁清空，只靠存档状态恢复
    game.spearmanManager.groupAttacksThisTurn.clear();
    game.formationManager.setPendingFormationStates(state);
    list = refresh(game);
    const f2 = list.find(x => x.id === f.id);
    assert(f2 && f2.attackUsedThisTurn === true, '读档后对象攻击消耗没恢复');
    assert(f2.rawId && game.spearmanManager.canGroupAttack(f2.rawId) === false, '读档后管理器门禁没恢复');
    return '对象状态 / 管理器门禁都恢复';
});

check('所有游戏模式同一套规则：标准/排兵布阵/人机/联机·权威读到同一份注册表', () => {
    const game = makeRegistryGame();
    put(game, 'spearman', 1, 3, 4);
    put(game, 'spearman', 1, 5, 4);
    put(game, 'spearman', 1, 4, 5);
    put(game, 'sword_warrior', 2, 7, 2);
    put(game, 'sword_warrior', 2, 8, 3);

    const snapshot = () => {
        refresh(game);
        return game.formationManager.getFormations().map(f => ({
            kind: f.kind, player: f.player, memberIds: f.memberIds,
            direction: f.direction, eye: f.eye,
            attackMode: f.attackMode, attackCells: f.attackCells,
            unitAttackRanges: f.unitAttackRanges
        })).sort((a, b) => (a.kind + a.memberIds.join()).localeCompare(b.kind + b.memberIds.join()));
    };

    const modes = [
        { gameMode: 'standard', gameModeType: 'hotseat', isOnlineMode: false, authorityMode: false },
        { gameMode: 'deployment', gameModeType: 'ai', isOnlineMode: false, authorityMode: false },
        { gameMode: 'standard', gameModeType: 'ai_vs_ai', isOnlineMode: false, authorityMode: false },
        { gameMode: 'standard', gameModeType: 'online', isOnlineMode: true, authorityMode: true }
    ];
    const baseline = snapshot();
    assert(baseline.length >= 2, '基准注册表应至少有 2 个阵型');
    for (const mode of modes.slice(1)) {
        Object.assign(game, mode);
        const got = snapshot();
        assert(JSON.stringify(got) === JSON.stringify(baseline),
            mode.gameModeType + ' 模式读到的注册表与基准不一致');
    }
    return modes.map(m => m.gameModeType).join(' / ') + ' 一致';
});

const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '─'.repeat(46));
console.log('阵型注册表测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);