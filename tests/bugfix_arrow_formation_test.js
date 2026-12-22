#!/usr/bin/env node
/**
 * bugfix_arrow_formation_test.js — 矢形阵（knight_charge）2026-12-22 两条新规则 + 当晚澄清专项回归
 *
 * 用户规则原文：
 *  1. 组成矢形阵的单位，只有在本回合第一次移动时全部面向矢型阵，才算矢形阵的成员，
 *     也就是说，后退，左右平移的矢型阵不是阵型；
 *  2. 矢形阵为阵型内的所有成员提供额外的1次移动机会，但必须是在其本回合内所有的移动
 *     都是作为矢形阵的成员做出的，才可以在不能移动时移动次数+1。
 *
 * 2026-12-22 晚澄清：回合开始时组成的矢型阵，无论其内部单位朝向如何均生效——成员资格只看
 * 几何矢型 + 首移方向兼容，不再要求成员当前 facing == 阵型方向（任意朝向/含斜向均可）；
 * 攻击范围/指示器方向一律按阵型方向（不是单位自身 facing）。
 *
 * 实现语义（lead 定稿）：
 *  规则1 成员资格 = 几何矢型（阵眼 + 1 骑士 + 2 学徒；方向由几何决定）
 *                  + 每名成员本回合 firstMoveDir（若已移动过）必须等于该候选矢型阵方向。
 *                  firstMoveDir 整回合有效（重新面向/重组不恢复），下回合清空；从未移动的成员不受限。
 *  规则2 额外 +1 移动 = 到基础上限（moveSpeed+extraMoves）时，同时满足：
 *                  当前仍是合法矢型成员；本回合所有移动都“作为矢型成员做出”
 *                  （移动前是合法成员 且 移动方向 == 阵型主方向，8 向斜移不算）；
 *                  本回合额外次数未用；本次移动方向 == 阵型主方向。
 *                  单步 / 批量 / 原地转向 / 被挡转向等所有消耗移动次数的路径逐次记录，不留绕过。
 *                  批量整组全有或全无：任一成员不满足 → 整组拒绝，不消耗任何人的额外次数。
 *
 * 覆盖：
 *   T1  合法矢型首次向前 → 成员/攻击/AP 正常
 *   T2  首次后退（整组 / 个别）→ 不是阵型、不能攻击、重新面向仍不算、到上限无额外移动
 *   T3  首次左右平移 → 不是阵型（重新面向仍不算、攻击/AP 快照无效）
 *   T4  两名先向前、另一名先横移再向前 → 仍不算（firstMove 持久），并拖累整组上限
 *   T5  从未移动的起始合法矢型仍算 → 成员/攻击范围/AP 快照正常
 *   T6  全部移动作为成员（批量 + 13 骑士重叠核心单步）→ 到上限 +1 成功且只一次
 *   T7  有过一次非成员移动（先不成阵走位再组阵）→ 成员/攻击仍有效但到上限不获 +1
 *   T8  额外移动方向必须 == 阵型方向（横移/后退/斜向均不获；用 3 学徒避免骑士方向锁干扰）
 *   T9  单步与批量混合 / 箭队+其他单位批量：全有或全无、各成员独立判定
 *   T10 回合切换后 firstMoveDir / allMovesAsMember / bonusUsed 清零，下回合可重新获得
 *   T11 SaveManager runtime / SaveCodec 往返 + AuthoritativeMatch snapshot→resume
 *      （5 步→resume→第 6 步 +1；bonusUsed 恢复后第 7 步干净拒绝；firstMove 错配也恢复）
 *   T12 registry 严格校验（仅 firstMove/水域；facing 任意）与 isInReverseWedgeFormation 一致；
 *       攻击范围/指示器按阵型方向；RTS 保持旧行为
 *   T13 原地转向 / 被挡转向分支同样计入移动记录，不能绕过规则1/规则2
 *   T14 单步逐个移动（affiliation 兜底）：3 人逐个右移 5 轮 → 第 6 轮逐个三人均可 +1；
 *      左/上/斜向仍拒；成员退队横移后 allMoves=false 不再恢复，到上限不可 +1
 *   T15 回合开始三人朝向各异（含斜向核心）：仍成阵/可攻击/指示器按阵型方向；
 *      首移沿阵型方向后仍可加，5 步 → 第 6 步 +1
 *
 * 用法：node tests/bugfix_arrow_formation_test.js
 */
'use strict';

const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const gv = expr => H.globalValue(sandbox, expr);
const { AuthoritativeMatch } = require('../server/engine/match');
const { Game: RtsGame } = require('../rts/engine.js');

const SaveCodec = gv('SaveCodec');
const Unit = gv('Unit');
const FormationManager = gv('FormationManager');
const KnightManager = gv('KnightManager');
const KnightApprenticeManager = gv('KnightApprenticeManager');

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const d = await fn();
        passed++;
        console.log(`  OK    ${name}${d ? ' — ' + d : ''}`);
    } catch (e) {
        failed++;
        console.log(`  FAIL  ${name} — ${e.message}`);
        console.log('        ' + (e.stack || '').split('\n').slice(1, 4).join('\n        '));
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function near(a, b, eps = 1e-8) { return Math.abs(a - b) <= eps; }
function fmt(n) { return Number(Number(n).toFixed(4)); }

/* ───────────────────────── 权威引擎夹具（服务端同款真实管理器） ───────────────────────── */

const MAP = '完全平原.json';

function newMatch(ap = 20) {
    const m = new AuthoritativeMatch({ mapName: MAP, mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    g.playerManager.currentPlayerId = 1;
    g.playerManager.setActionPoints(1, ap);
    return m;
}

function place(g, type, row, col, player = 1, direction = 'right') {
    const ok = g.placePiece(row, col, player, type);
    assert(ok, `placePiece ${type} @(${row},${col}) 失败（单位上限/占格？）`);
    const p = g.grid[row][col];
    assert(p && p.type === type, `(${row},${col}) 未产生 ${type}`);
    p.direction = direction;
    return p;
}

/**
 * 在 (eyeRow, eyeCol) 放一个朝右的矢型阵：阵眼(空) + 上/下翼 + 核心（阵眼右侧）。
 * 默认 1 骑士核心 + 2 学徒后翼；可改为 3 学徒以排除骑士方向锁干扰。
 */
function putArrow(g, eyeRow, eyeCol, opts = {}) {
    const coreType = opts.coreType || 'knight';
    const wingTypes = opts.wingTypes || ['knight_apprentice', 'knight_apprentice'];
    const player = opts.player || 1;
    const direction = opts.direction || 'right';
    const wingUp = place(g, wingTypes[0], eyeRow - 1, eyeCol, player, direction);
    const wingDown = place(g, wingTypes[1], eyeRow + 1, eyeCol, player, direction);
    const core = place(g, coreType, eyeRow, eyeCol + 1, player, direction);
    return { eye: { row: eyeRow, col: eyeCol }, wingUp, wingDown, core, members: [wingUp, wingDown, core] };
}

/** 拍回合开始阵型快照（与真实回合/布阵完成时同一入口） */
function snapshotAP(g) {
    g.playerManager.currentPlayerId = 1;
    g.detectFormationStatusForActionPoints();
}

const step = (p, dr = 0, dc = 1) => ({ from: { row: p.row, col: p.col }, to: { row: p.row + dr, col: p.col + dc } });
const moveGroup = (m, pieces, dr = 0, dc = 1) =>
    m.applyIntent(1, { type: 'moveGroup', moves: pieces.map(p => step(p, dr, dc)) });
const moveOne = (m, p, dr = 0, dc = 1) =>
    m.applyIntent(1, { type: 'move', from: { row: p.row, col: p.col }, to: { row: p.row + dr, col: p.col + dc } });
const rotate = (m, p, direction) =>
    m.applyIntent(1, { type: 'rotate', from: { row: p.row, col: p.col }, direction });
const endTurn = (m, pid) => m.applyIntent(pid, { type: 'endTurn' });

/** 重新刷新并返回当前注册表中的 knight_charge 条目 */
function arrowRegistry(g) {
    g.formationManager.refreshRegistry();
    return g.formationManager.getFormations().filter(f => f.kind === 'knight_charge');
}
function arrowValid(g, members) {
    return members.every(p => !!g.knightApprenticeManager.isInReverseWedgeFormation(p));
}
function positions(members) {
    return members.map(p => [p.row, p.col, p.direction]);
}
function movesOf(g, members) {
    return members.map(p => g.movementManager.getPieceMoves(p.id));
}
function bonusFlags(g, members) {
    return members.map(p => g.knightApprenticeManager.wedgeFormationBonusUsed.has(p.id));
}
function firstDirs(g, members) {
    return members.map(p => g.knightApprenticeManager.arrowFirstMoveDirs.get(p.id));
}
function allMember(g, members) {
    return members.map(p => g.knightApprenticeManager.arrowAllMovesAsMember.get(p.id));
}
function energy(g) { return g.playerManager.getActionPoints(1); }

(async () => {
    console.log('\n「矢形阵」2026-12-22 新规则专项回归（firstMove 成员资格 + 额外 1 次移动）');
    console.log('='.repeat(84));

    /* ═══════════════ T1 合法矢型首次向前 → 成员/攻击/AP 正常 ═══════════════ */
    await check('T1 合法矢型首次向前（knight 核心 + 2 学徒）：成员/攻击/AP 正常，firstMove/全成员状态建立', async () => {
        const m = newMatch(8);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10);
            // 初始：wingUp(9,10)/wingDown(11,10) 的 T3 射程到 col13；core(10,11) 的射程也覆盖 (10,13)。
            // 整组右移 1 后三人的攻击范围仍覆盖这三格 → 各命中 5。
            const eUp = place(g, 'civilian', 9, 13, 2, 'left');
            const eCore = place(g, 'civilian', 10, 13, 2, 'left');
            const eDown = place(g, 'civilian', 11, 13, 2, 'left');
            snapshotAP(g);

            assert(arrowRegistry(g).length === 1, '回合开始应登记 1 个 knight_charge，实际 ' + arrowRegistry(g).length);
            assert(arrowValid(g, a.members), '合法矢型三名成员都应被 isInReverseWedgeFormation 认可');
            assert([a.wingUp, a.wingDown, a.core].every(p => near(g.movementManager.getActionPointCost(p), 1 / 3)),
                '回合开始快照：3 人矢型成员首移成本应各 1/3');
            // 未移动时：学徒已能按矢型方向取得攻击范围（伤害=0 是 5×moveCount 既有公式，另测）
            assert(g.knightApprenticeManager.getAttackRange(a.wingUp).some(t => t.row === 9 && t.col === 13),
                'wingUp 学徒应对 (9,13) 有攻击范围');
            assert(g.knightApprenticeManager.getAttackRange(a.wingDown).some(t => t.row === 11 && t.col === 13),
                'wingDown 学徒应对 (11,13) 有攻击范围');
            assert(g.knightManager.getAttackRange(a.core).some(t => t.row === 10 && t.col === 13),
                'knight 核心应对 (10,13) 有攻击范围');

            const r = await moveGroup(m, a.members);
            assert(r.ok, '矢型整组首移右应成功：' + q({ code: r.code, err: r.error }));
            assert(near(energy(g), 7), '首移 3×(1/3)=1 AP，8→7，实际 ' + energy(g));
            assert(movesOf(g, a.members).every(n => n === 1), '计步应各 1：' + q(movesOf(g, a.members)));
            assert(arrowValid(g, a.members), '首次向前后仍应是合法矢型成员');
            assert(arrowRegistry(g).length === 1 && arrowRegistry(g)[0].direction === 'right', '首次向前后注册表应仍登记 right 矢型');
            assert(q(firstDirs(g, a.members)) === q(['right', 'right', 'right']), 'firstMoveDir 应均为 right：' + q(firstDirs(g, a.members)));
            assert(q(allMember(g, a.members)) === q([true, true, true]), 'allMovesAsMember 应均为 true：' + q(allMember(g, a.members)));
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '尚未到上限，不应消耗额外次数');
            // 攻击：三人在首次向前后各自自动攻击命中：
            // - wingUp 学徒命中 (9,13) 5、wingDown 学徒命中 (11,13) 5；
            // - knight 核心命中正前 (10,13) 5，且其距离 1 的两翼格 (9,13)/(11,13) 也各再吃 5（既有 T3 + 两翼范围）。
            // 结果：(9,13)/(11,13) 共 10 伤（8→-2），(10,13) 5 伤（8→3）。
            assert(eCore.health === 3 && !eCore.isDead, '核心正面敌 (10,13) 应被 knight 命中 5（8→3），实际 hp=' + eCore.health);
            assert(eUp.health <= 0 && eDown.health <= 0, '两翼敌 (9,13)/(11,13) 应被学徒 5 + knight 侧翼 5 命中（8→-2），实际 hp=' + q([eUp.health, eDown.health]));
            assert(arrowValid(g, a.members), '攻击后仍应为合法矢型成员');
            return '成员/2 名学徒范围/knight 范围正常；整组首移 AP 8→7；firstDir=right×3；敌 8→-2/3/-2（学徒5 + knight 正面/侧翼5）';
        } finally { m.dispose(); }
    });

    /* ═══════════════ T2 首次后退：整组 / 个别 ═══════════════ */
    await check('T2 首次后退（整组 / 个别）：不是阵型、不能攻击；重新面向/重组仍不算；到上限无额外移动', async () => {
        /* (a) 整组首次后退：用 3 学徒（无骑士方向锁，可原地转回 right），隔离 firstMove 持久性 */
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            assert(arrowValid(g, a.members), '前置：初始合法矢型');

            let r = await moveGroup(m, a.members, 0, -1); // 首次移动：整组后退（左）
            assert(r.ok, '学徒组后退（无方向锁）应能移动：' + q({ code: r.code }));
            assert(near(energy(g), 19), '回合开始快照下首移成本 3×(1/3)=1 → AP 19，实际 ' + energy(g));
            assert(q(positions(a.members)) === q([[9, 9, 'left'], [11, 9, 'left'], [10, 10, 'left']]),
                '后退后位置/朝向不对：' + q(positions(a.members)));
            assert(q(firstDirs(g, a.members)) === q(['left', 'left', 'left']), 'firstMoveDir 应记 left：' + q(firstDirs(g, a.members)));
            assert(q(allMember(g, a.members)) === q([false, false, false]), '后退不是作为成员移动，应 allMoves=false');
            assert(!arrowValid(g, a.members), '整组后退后不应再是矢型成员');
            assert(arrowRegistry(g).length === 0, '整组后退后注册表不应登记 knight_charge');

            // 重新面向 right：当前位置 (9,9)(11,9)(10,10) 恰好构成 right 矢型几何（眼(10,9)），但 firstMove=left → 仍不算
            for (const p of [a.wingUp, a.wingDown, a.core]) {
                r = await rotate(m, p, 'right');
                assert(r.ok && r.code !== 'illegal_rotate', '原地转回 right 应成功：' + q({ ok: r.ok, code: r.code }));
            }
            assert(q(positions(a.members)) === q([[9, 9, 'right'], [11, 9, 'right'], [10, 10, 'right']]),
                '重新面向后应全部朝 right：' + q(positions(a.members)));
            assert(!arrowValid(g, a.members), '首次后退后即使重新面向 right、几何吻合，也不得成为矢型成员（firstMove 持久）');
            assert(arrowRegistry(g).length === 0, '重新面向 right 后注册表仍不应登记 knight_charge');

            // 继续向右 3 次到基础上限 5（学徒 moveSpeed=5）；全程 firstMove=left，不是成员 → 第 6 次不获 +1
            for (let i = 0; i < 3; i++) {
                r = await moveGroup(m, a.members);
                assert(r.ok, `重新面向后第 ${i + 1} 次右移应成功（未到上限）：` + q({ code: r.code }));
            }
            assert(q(movesOf(g, a.members)) === q([5, 5, 5]), '应到基础上限 5：' + q(movesOf(g, a.members)));
            const before = positions(a.members);
            r = await moveGroup(m, a.members);
            assert(!r.ok && r.code === 'illegal_move', 'firstMove=left 的伪矢型到上限后第 6 次右移应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([5, 5, 5]), '被拒后位置/计步不得变化');
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '被拒不得消耗额外次数');

            // 在最终位置 (9,12)(11,12)(10,13) 补放敌人在“若是合法 right 矢型则应命中”的射线上 → 仍无攻击范围
            place(g, 'civilian', 9, 14, 2, 'left');
            place(g, 'civilian', 10, 14, 2, 'left');
            place(g, 'civilian', 11, 14, 2, 'left');
            assert(a.members.every(p => g.knightApprenticeManager.getAttackRange(p).length === 0),
                '重新面向后的伪矢型仍无矢型攻击范围（敌人已放在本应射程内）');
            assert(a.members.every(p => g.knightApprenticeManager.autoAttack(p) === false), '伪矢型不得按矢型自动攻击');
        } finally { m.dispose(); }

        /* (b) 个别首次后退：一翼先左再右归位，几何/朝向恢复但 firstMove 仍 left → 整组不算 */
        const m2 = newMatch(20);
        try {
            const g = m2.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);

            let r = await moveOne(m2, a.wingUp, 0, -1);
            assert(r.ok, '个别后退（wingUp 左移）应成功：' + q({ code: r.code }));
            assert(q([a.wingUp.row, a.wingUp.col, a.wingUp.direction]) === q([9, 9, 'left']), 'wingUp 应在 (9,9) 朝 left');
            assert(firstDirs(g, [a.wingUp])[0] === 'left', 'wingUp firstMoveDir 应为 left');
            assert(allMember(g, [a.wingUp])[0] === false, 'wingUp 后退移动应记 allMoves=false');

            r = await moveOne(m2, a.wingUp, 0, 1); // 退回原格 (9,10)
            assert(r.ok, 'wingUp 右移归位应成功：' + q({ code: r.code }));
            assert(q(positions(a.members)) === q([[9, 10, 'right'], [11, 10, 'right'], [10, 11, 'right']]),
                '归位后位置/朝向应完全恢复初始：' + q(positions(a.members)));
            assert(firstDirs(g, [a.wingUp])[0] === 'left', 'firstMoveDir 应保持 left（不被后续移动覆盖）');
            assert(!arrowValid(g, a.members), '个别成员首次后退：即使几何/朝向恢复，整组也不得成为矢型成员');
            assert(arrowRegistry(g).length === 0, '个别后退后注册表不应登记 knight_charge');

            // 继续整组右移 3 次：wingUp 到上限 5，另两名只到 3；第 4 次因 wingUp 到上限且非成员 → 整组拒绝
            for (let i = 0; i < 3; i++) {
                r = await moveGroup(m2, a.members);
                assert(r.ok, `归位后第 ${i + 1} 次整组右移应成功：` + q({ code: r.code }));
            }
            assert(q(movesOf(g, a.members)) === q([5, 3, 3]), '计步应为 [wingUp 5, wingDown 3, core 3]：' + q(movesOf(g, a.members)));
            const before = positions(a.members);
            r = await moveGroup(m2, a.members);
            assert(!r.ok && r.code === 'illegal_move', 'wingUp 到上限但非矢型成员：整组第 4 次应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([5, 3, 3]), '整组拒绝后不得有任何单位位移/计步');
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '整组拒绝不得消耗额外次数');

            // 最终位置 (9,13)(11,13)(10,14)：补放敌人到“若是合法 right 矢型则应命中”的射线上 → 仍无攻击范围
            place(g, 'civilian', 9, 15, 2, 'left');
            place(g, 'civilian', 10, 15, 2, 'left');
            place(g, 'civilian', 11, 15, 2, 'left');
            assert(a.members.every(p => g.knightApprenticeManager.getAttackRange(p).length === 0),
                '个别后退后 wingUp 不应有矢型攻击范围（敌人已放在本应射程内）');
            assert(a.members.every(p => g.knightApprenticeManager.autoAttack(p) === false), '个别后退后不得按矢型自动攻击');
        } finally { m2.dispose(); }
        return '整组后退：AP19/被拒第6步；重新面向仍 invalid/0 登记/0 范围；个别后退归位后仍 invalid，wingUp 上限拖累整组';
    });

    /* ═══════════════ T3 首次左右平移 → 不是阵型 ═══════════════ */
    await check('T3 首次左右平移（整组下移）：不是阵型；转回 right 后 firstMove=down 仍不算；AP 快照也不认', async () => {
        const m = newMatch(20);
        try {
            const g = m.game;
            // 纯学徒三人组：无骑士方向锁，便于验证“ sideways 后即使转回 right 也不算”
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            assert(arrowValid(g, a.members), '前置：初始合法矢型');

            let r = await moveGroup(m, a.members, 1, 0); // 首次移动：整组向下（左右/垂直平移）
            assert(r.ok, '整组首次向下平移应成功（学徒无方向锁）：' + q({ code: r.code }));
            assert(near(energy(g), 19), '首移成本 3×(1/3)=1 → AP 19，实际 ' + energy(g));
            assert(q(positions(a.members)) === q([[10, 10, 'down'], [12, 10, 'down'], [11, 11, 'down']]),
                '下移后位置/朝向不对：' + q(positions(a.members)));
            assert(q(firstDirs(g, a.members)) === q(['down', 'down', 'down']), 'firstMoveDir 应记 down');
            assert(q(allMember(g, a.members)) === q([false, false, false]), '平移不是作为成员移动，应 allMoves=false');
            assert(!arrowValid(g, a.members), '首次平移后不应是矢型成员（当前位置几何虽是 right 矢型，但朝向 down）');
            assert(arrowRegistry(g).length === 0, '首次平移后注册表不应登记 knight_charge');

            // 转回 right：位置 (10,10)(12,10)(11,11) 构成 right 矢型几何（眼(11,10)），但 firstMove=down → 仍不算
            for (const p of [a.wingUp, a.wingDown, a.core]) {
                r = await rotate(m, p, 'right');
                assert(r.ok, '平移后原地转回 right 应成功：' + q({ ok: r.ok, code: r.code }));
            }
            assert(q(positions(a.members)) === q([[10, 10, 'right'], [12, 10, 'right'], [11, 11, 'right']]), '转回后应全朝 right');
            assert(!arrowValid(g, a.members), '首次平移（firstMove=down）后即使转回 right、几何吻合，也不得成为矢型成员');
            assert(arrowRegistry(g).length === 0, '转回 right 后注册表仍不应登记 knight_charge');

            // AP 快照：此时重新拍回合开始快照，不应把伪矢型当成阵型（成本回 1，而非 1/3）
            snapshotAP(g);
            assert(a.members.every(p => near(g.movementManager.getActionPointCost(p), 1)),
                '首次平移的伪矢型不应享受 AP 折扣（快照后成本应为 1）：' + q(a.members.map(p => g.movementManager.getActionPointCost(p))));

            // 继续右移 3 次到上限 5；再第 6 次右移不获额外移动（成员无效）
            for (let i = 0; i < 3; i++) {
                r = await moveGroup(m, a.members);
                assert(r.ok, `平移转回后第 ${i + 1} 次右移应成功（未到上限）：` + q({ code: r.code }));
            }
            assert(q(movesOf(g, a.members)) === q([5, 5, 5]), '应到基础上限 5：' + q(movesOf(g, a.members)));
            const before = positions(a.members);
            r = await moveGroup(m, a.members);
            assert(!r.ok && r.code === 'illegal_move', 'firstMove=down 的伪矢型到上限后第 6 次右移应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(bonusFlags(g, a.members)) === q([false, false, false]), '被拒不得位移/消耗');

            // 在最终位置补放敌人在“若是合法 right 矢型则应命中”的射线上 → 仍无攻击范围
            place(g, 'civilian', 10, 16, 2, 'left'); // wingUp (10,13) 朝右覆盖 10,14..16
            place(g, 'civilian', 12, 16, 2, 'left'); // wingDown (12,13)
            place(g, 'civilian', 11, 16, 2, 'left'); // core (11,14) 覆盖 11,15..17
            assert(a.members.every(p => g.knightApprenticeManager.getAttackRange(p).length === 0),
                '首次平移后的伪矢型不应有矢型攻击范围（敌人已放在本应射程内）');
            assert(arrowRegistry(g).length === 0, '最终注册表仍不应登记 knight_charge');
        } finally { m.dispose(); }
        return '首次下移 AP19/位置朝向 down/firstDir=down；转回 right 仍 invalid/0 登记/0 范围/AP 成本 1；第 6 步被拒';
    });

    /* ═══════════════ T4 两名先向前、另一名先横移再向前 ═══════════════ */
    await check('T4 两名先向前、另一名先横移再向前归位：仍不算（firstMove 持久），并拖累整组上限', async () => {
        const m = newMatch(20);
        try {
            const g = m.game;
            // wingUp 学徒 / wingDown 学徒 / core 骑士：两名（wingUp+core）先向前，wingDown 先下移再归位
            const a = putArrow(g, 10, 10);
            place(g, 'civilian', 9, 14, 2, 'left'); // wingUp 本应射程（归位后 (9,11) 朝右覆盖 9,12..14）
            snapshotAP(g);

            let r = await moveGroup(m, [a.wingUp, a.core], 0, 1); // 两名先向前
            assert(r.ok, 'wingUp + core 先整组右移应成功：' + q({ code: r.code }));
            assert(q([a.wingUp.row, a.wingUp.col, a.core.row, a.core.col]) === q([9, 11, 10, 12]), '两名前移后位置不对');
            assert(q(firstDirs(g, [a.wingUp, a.core])) === q(['right', 'right']), '两名 firstMoveDir 应为 right');

            r = await moveOne(m, a.wingDown, 1, 0); // 第三名先向下横移
            assert(r.ok, 'wingDown 下移应成功：' + q({ code: r.code }));
            r = await moveOne(m, a.wingDown, 0, 1); // 右移
            assert(r.ok, 'wingDown 右移应成功：' + q({ code: r.code }));
            r = await moveOne(m, a.wingDown, -1, 0); // 上移归位到 (11,11)
            assert(r.ok, 'wingDown 上移归位应成功：' + q({ code: r.code }));
            assert(q([a.wingDown.row, a.wingDown.col, a.wingDown.direction]) === q([11, 11, 'up']), 'wingDown 归位后应朝 up');
            r = await rotate(m, a.wingDown, 'right'); // 原地转回 right
            assert(r.ok, 'wingDown 转回 right 应成功：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q([[9, 11, 'right'], [11, 11, 'right'], [10, 12, 'right']]),
                '三人归位/面向后应构成 right 矢型几何：' + q(positions(a.members)));
            assert(q(firstDirs(g, a.members)) === q(['right', 'down', 'right']),
                'firstMoveDir 应为 [wingUp right, wingDown down, core right]：' + q(firstDirs(g, a.members)));
            assert(q(allMember(g, a.members)) === q([true, false, true]),
                'allMovesAsMember 应为 [wingUp true, wingDown false, core true]：' + q(allMember(g, a.members)));

            // 几何+朝向都吻合 right 矢型，但 wingDown 首次移动为 down → 整组不是阵型
            assert(!arrowValid(g, a.members), '一名成员首移 down：即使归位朝 right，整组也不得成为矢型成员');
            assert(arrowRegistry(g).length === 0, '注册表不应登记 knight_charge（firstMove 持久）');
            assert(g.knightApprenticeManager.getAttackRange(a.wingUp).length === 0,
                'wingUp 不应有矢型攻击范围（(9,14) 敌人在本应射程内）');
            assert(g.knightApprenticeManager.autoAttack(a.wingUp) === false, 'wingUp 不应能按矢型自动攻击');

            // 再整组右移 1 次：wingDown 4→5，两名 1→2；下一次 wingDown 到上限 5 但非成员 → 整组拒绝
            r = await moveGroup(m, a.members);
            assert(r.ok, '归位后整组右移 1 次应成功：' + q({ code: r.code }));
            assert(q(movesOf(g, a.members)) === q([2, 5, 2]), '计步应为 [wingUp 2, wingDown 5, core 2]：' + q(movesOf(g, a.members)));
            const before = positions(a.members);
            r = await moveGroup(m, a.members);
            assert(!r.ok && r.code === 'illegal_move', 'wingDown 到上限且非成员 → 整组第 2 次右移应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([2, 5, 2]), '整组拒绝后不得位移/计步');
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '不得消耗额外次数');
        } finally { m.dispose(); }
        return '两名先向前 firstDir=right；wingDown 先下再归位 firstDir=down；几何/朝向吻合仍 invalid/0 登记/0 范围；wingDown 上限拖累整组';
    });

    /* ═══════════════ T5 从未移动的起始合法矢型仍算 ═══════════════ */
    await check('T5 从未移动的起始合法矢型仍算：成员/攻击范围/AP 快照正常（firstMove 为空不视为失效）', async () => {
        const m = newMatch(8);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10);
            place(g, 'civilian', 9, 13, 2, 'left'); // wingUp 射程内 (距离 3)
            place(g, 'civilian', 11, 13, 2, 'left'); // wingDown 射程内
            place(g, 'civilian', 10, 13, 2, 'left'); // core knight 射程内 (距离 2)
            snapshotAP(g);

            assert(g.knightApprenticeManager.arrowFirstMoveDirs.size === 0, '未移动时不应有 firstMoveDir');
            assert(g.knightApprenticeManager.arrowAllMovesAsMember.size === 0, '未移动时不应有 allMovesAsMember 记录');
            assert(arrowValid(g, a.members), '从未移动的起始合法矢型应被 isInReverseWedgeFormation 认可');
            const fs = arrowRegistry(g);
            assert(fs.length === 1 && fs[0].direction === 'right' && fs[0].memberIds.length === 3, '注册表应登记 1 个 3 人 right 矢型：' + q(fs.map(f => [f.kind, f.direction, f.memberIds.length])));
            assert(a.members.every(p => near(g.movementManager.getActionPointCost(p), 1 / 3)), 'AP 快照成本应各 1/3');
            assert(g.knightApprenticeManager.getAttackRange(a.wingUp).some(t => t.row === 9 && t.col === 13),
                'wingUp 应对 (9,13) 有范围');
            assert(g.knightApprenticeManager.getAttackRange(a.wingDown).some(t => t.row === 11 && t.col === 13),
                'wingDown 应对 (11,13) 有范围');
            assert(g.knightManager.getAttackRange(a.core).some(t => t.row === 10 && t.col === 13),
                'core knight 应对 (10,13) 有范围');

            // 未移动成员直接以“整组向前”首移：属于合法成员移动，之后仍有效
            let r = await moveGroup(m, a.members);
            assert(r.ok, '未移动起始合法矢型整组首移应成功：' + q({ code: r.code }));
            assert(arrowValid(g, a.members), '首次向前后仍应合法');
            assert(q(firstDirs(g, a.members)) === q(['right', 'right', 'right']), '首移后 firstMoveDir 应建立为 right');
            assert(q(allMember(g, a.members)) === q([true, true, true]), '首移后 allMovesAsMember 应为 true');
            return '未移动 maps 空仍算成员：注册表 1 个 3 人 right；AP 各 1/3；三方向范围正常；首移后状态建立';
        } finally { m.dispose(); }
    });

    /* ═══════════════ T6 全部移动作为成员 → 到上限 +1 且只一次 ═══════════════ */
    await check('T6 全部移动都是成员（批量 5 步 + 单步 5 步）：到基础上限 +1 成功且只一次，第 7 步拒绝', async () => {
        /* (a) 批量：knight + 2 学徒整组向前 6 次 */
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10);
            snapshotAP(g);
            for (let i = 1; i <= 5; i++) {
                const r = await moveGroup(m, a.members);
                assert(r.ok, `批量右移第 ${i} 步应成功：` + q({ code: r.code, err: r.error }));
                assert(movesOf(g, a.members).every(n => n === i), `第 ${i} 步后计步应各 ${i}：` + q(movesOf(g, a.members)));
                assert(arrowValid(g, a.members), `第 ${i} 步后仍应是合法成员`);
                assert(q(allMember(g, a.members)) === q([true, true, true]), `第 ${i} 步后 allMovesAsMember 应为 true`);
            }
            assert(q(movesOf(g, a.members)) === q([5, 5, 5]), '应到基础上限 5（moveSpeed=5）：' + q(movesOf(g, a.members)));
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '第 5 步前不应消耗额外次数');
            assert(near(energy(g), 19), '前 5 步总 AP 应为 3×(1/3)=1（20→19），实际 ' + energy(g));

            // 第 6 步：当前合法成员 + 全部移动作为成员 + 未用 + 方向 right → +1 成功
            let r = await moveGroup(m, a.members);
            assert(r.ok, '到达基础上限后的第 6 次整组右移应使用额外 +1 成功：' + q({ code: r.code, err: r.error }));
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]), '第 6 步后计步应各 6：' + q(movesOf(g, a.members)));
            assert(q(bonusFlags(g, a.members)) === q([true, true, true]), '第 6 步成功后应消耗额外次数：' + q(bonusFlags(g, a.members)));
            assert(a.members.every(p => g.knightApprenticeManager.canUseWedgeBonus(p) === false), '额外次数只可用一次');
            assert(arrowValid(g, a.members), '第 6 步后几何仍完整、仍是合法成员');
            assert(near(energy(g), 19), '额外移动不额外扣 AP（已付费），实际 ' + energy(g));

            // 第 7 步：仍是合法成员、仍全部作为成员，但额外次数已用 → 拒绝
            const before = positions(a.members);
            r = await moveGroup(m, a.members);
            assert(!r.ok && r.code === 'illegal_move', '额外次数已用后的第 7 次整组右移应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([6, 6, 6]), '第 7 步被拒后位置/计步不得变化');
            assert(near(energy(g), 19), '被拒不得扣 AP');
        } finally { m.dispose(); }

        /* (b) 单步 movePiece：13 骑士重叠核心链，核心连续 6 次 move 都保持“移动前是合法矢型成员” */
        const m2 = newMatch(8);
        try {
            const g = m2.game;
            // 核心沿第 10 行 col 11→16 右移；为其每一步在 (9,c)/(11,c) 预置两翼（c=10..15），
            // 使核心在移动前/后都恰好处于某个 right 矢型的核心位（eye=(10,c-1)）。
            const wings = [];
            for (let c = 10; c <= 15; c++) {
                wings.push(place(g, 'knight', 9, c));
                wings.push(place(g, 'knight', 11, c));
            }
            const core = place(g, 'knight', 10, 11);
            snapshotAP(g);
            assert(g.knightApprenticeManager.isInReverseWedgeFormation(core), '单步前置：核心应在合法矢型中');
            assert(near(g.movementManager.getActionPointCost(core), 1 / 3), '单步核心 AP 成本应 1/3，实际 ' + g.movementManager.getActionPointCost(core));

            for (let i = 1; i <= 5; i++) {
                const r = await moveOne(m2, core, 0, 1);
                assert(r.ok, `核心第 ${i} 次单步右移应成功：` + q({ code: r.code, err: r.error }));
                assert(g.movementManager.getPieceMoves(core.id) === i, `核心第 ${i} 步后计步应为 ${i}`);
                assert(g.knightApprenticeManager.isInReverseWedgeFormation(core), `核心第 ${i} 步后仍应是合法矢型成员`);
                assert(q(allMember(g, [core])) === q([true]), `核心第 ${i} 步后 allMovesAsMember 应为 true`);
                assert(g.knightApprenticeManager.arrowFirstMoveDirs.get(core.id) === 'right', 'firstMoveDir 应为 right');
                assert(g.knightApprenticeManager.canUseWedgeBonus(core), `第 ${i} 步前/后不应消耗额外次数`);
            }
            assert(near(energy(g), 8 - 1 / 3), '核心首步扣 1/3 AP（8→7.6667），后续免费，实际 ' + fmt(energy(g)));

            // 第 6 次单步：到基础上限 → 额外 +1（方向 right == 阵型方向）
            let r = await moveOne(m2, core, 0, 1);
            assert(r.ok, '单步到基础上限后的第 6 次右移应使用额外 +1 成功：' + q({ code: r.code, err: r.error }));
            assert(g.movementManager.getPieceMoves(core.id) === 6, '第 6 步后计步应为 6，实际 ' + g.movementManager.getPieceMoves(core.id));
            assert(g.knightApprenticeManager.wedgeFormationBonusUsed.has(core.id), '第 6 步成功后应消耗额外次数（Set）');
            assert(g.knightApprenticeManager.canUseWedgeBonus(core) === false, '额外次数只可用一次');
            assert(q(allMember(g, [core])) === q([true]), '单步全程 allMovesAsMember 应为 true');

            // 第 7 次：额外次数已用 + 离开阵型 → 拒绝
            const before = [core.row, core.col];
            r = await moveOne(m2, core, 0, 1);
            assert(!r.ok && r.code === 'illegal_move', '单步第 7 次应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            assert(q([core.row, core.col]) === q(before) && g.movementManager.getPieceMoves(core.id) === 6, '第 7 次被拒后位置/计步不得变化');
            return '批量：5 步→第6步+1成功/第7步拒；单步（13 骑士重叠核心链）：5 步→第6步+1成功/第7步拒；AP 仅首步 1/3';
        } finally { m2.dispose(); }
    });

    /* ═══════════════ T7 有过一次非成员移动（先不成阵走位）→ 到上限不获 +1 ═══════════════ */
    await check('T7 先不成阵走位再组成矢型：成员/攻击有效，但先前的非成员移动使 allMovesAsMember=false → 到上限不获 +1', async () => {
        const m = newMatch(8);
        try {
            const g = m.game;
            // 初始不是矢型：wingUp(9,10)、wingDown(11,10)、core(10,12)（眼(10,11) 缺上下两翼）
            const wingUp = place(g, 'knight_apprentice', 9, 10);
            const wingDown = place(g, 'knight_apprentice', 11, 10);
            const core = place(g, 'knight', 10, 12);
            const members = [wingUp, wingDown, core];
            snapshotAP(g);
            assert(!arrowValid(g, members) && arrowRegistry(g).length === 0, '前置：初始布局不应是矢型');
            assert(members.every(p => near(g.movementManager.getActionPointCost(p), 1)), '前置：未成阵首移成本应各 1');

            // 两翼各右移 1 补成 right 矢型：移动前不是成员 → 非成员移动（没有 affiliation 可兜底）
            let r = await moveOne(m, wingUp, 0, 1);
            assert(r.ok, 'wingUp 右移 1 应成功：' + q({ code: r.code }));
            assert(allMember(g, [wingUp])[0] === false, 'wingUp 走位时移动前非成员 → allMoves=false');
            r = await moveOne(m, wingDown, 0, 1);
            assert(r.ok, 'wingDown 右移 1 应成功：' + q({ code: r.code }));
            assert(allMember(g, [wingDown])[0] === false, 'wingDown 走位时移动前非成员 → allMoves=false');
            assert(near(energy(g), 8 - 2), '两翼各 1 AP → AP 6，实际 ' + fmt(energy(g)));

            // 走位完成：几何/朝向/首移方向都满足规则1 → 成员/攻击/注册表有效；但两翼 allMoves=false
            assert(q(positions(members)) === q([[9, 11, 'right'], [11, 11, 'right'], [10, 12, 'right']]), '走位后应组成 right 矢型：' + q(positions(members)));
            assert(q(firstDirs(g, members)) === q(['right', 'right', undefined]), 'firstMoveDir 应为 [wingUp right, wingDown right, core 未移动]：' + q(firstDirs(g, members)));
            assert(q(allMember(g, members)) === q([false, false, undefined]), 'allMovesAsMember 应为 [false, false, 未移动]：' + q(allMember(g, members)));
            assert(arrowValid(g, members), '先走位后组阵：规则1 满足，应被认可为合法矢型成员');
            assert(arrowRegistry(g).length === 1, '组成后注册表应登记 1 个 knight_charge');

            // 整组右移 4 次：wingUp/wingDown 1→5，core 0→4；首次合法成员移动起才建立 affiliation
            for (let i = 0; i < 4; i++) {
                r = await moveGroup(m, members);
                assert(r.ok, `组成后整组右移第 ${i + 1} 次应成功：` + q({ code: r.code }));
            }
            assert(q(movesOf(g, members)) === q([5, 5, 4]), '计步应为 [wingUp 5, wingDown 5, core 4]：' + q(movesOf(g, members)));
            assert(arrowValid(g, members), '到 wingUp/wingDown 上限时仍应是合法成员（规则1 满足）');
            assert(q(bonusFlags(g, members)) === q([false, false, false]), '尚未使用额外次数');
            assert(q(allMember(g, members)) === q([false, false, true]), 'allMovesAsMember 应为 [false, false, true]（core 移动均为成员移动）');
            assert(near(energy(g), 5), '两翼首移各 1 AP + core 首移 1 AP → AP 5，实际 ' + fmt(energy(g)));

            // 最终位置 (9,15)(11,15)(10,16)：补放敌人在“若是合法 right 矢型则应命中”的射线上 → 规则1 攻击仍有效
            place(g, 'civilian', 9, 17, 2, 'left');
            place(g, 'civilian', 10, 17, 2, 'left');
            place(g, 'civilian', 11, 17, 2, 'left');
            assert(g.knightApprenticeManager.getAttackRange(wingUp).some(t => t.row === 9 && t.col === 17), 'wingUp 应对 (9,17) 有矢型攻击范围');
            assert(g.knightApprenticeManager.getAttackRange(wingDown).some(t => t.row === 11 && t.col === 17), 'wingDown 应对 (11,17) 有矢型攻击范围');
            assert(g.knightManager.getAttackRange(core).some(t => t.row === 10 && t.col === 17), 'core 应对 (10,17) 有攻击范围');

            // 第 5 次整组：wingUp/wingDown 到上限但 allMoves=false → 不满足规则2 → 整组拒绝（全有或全无）
            const before = positions(members);
            r = await moveGroup(m, members);
            assert(!r.ok && r.code === 'illegal_move', '有非成员移动的成员到上限后不得获得 +1：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(members)) === q(before) && q(movesOf(g, members)) === q([5, 5, 4]), '拒绝后不得位移/计步');
            assert(q(bonusFlags(g, members)) === q([false, false, false]), '拒绝不得消耗额外次数');
            assert(near(energy(g), 5), '拒绝不得扣 AP');

            // 单步：wingUp 到上限且 allMoves=false → 拒绝
            r = await moveOne(m, wingUp, 0, 1);
            assert(!r.ok && r.code === 'illegal_move', 'wingUp 单步到上限也不得获 +1：' + q({ ok: r.ok, code: r.code }));
            assert(g.movementManager.getPieceMoves(wingUp.id) === 5 && !g.knightApprenticeManager.wedgeFormationBonusUsed.has(wingUp.id), 'wingUp 拒绝后不得计步/消耗');
            assert(arrowValid(g, members) && arrowRegistry(g).length === 1, '拒绝后仍应是合法成员/登记（规则1 未被破坏）');
            return '先走位组阵：规则1 成员/攻击/注册表有效；allMoves=[false,false,true]；wingUp/wingDown 到上限后整组与单步均拒；bonus 未消耗';
        } finally { m.dispose(); }
    });

    /* ═══════════════ T8 额外移动方向必须 == 阵型方向 ═══════════════ */
    await check('T8 额外移动方向必须 == 阵型方向：到上限后横移/后退/斜向均不获 +1（3 学徒排除骑士方向锁）', async () => {
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            for (let i = 0; i < 5; i++) {
                const r = await moveGroup(m, a.members);
                assert(r.ok, `前置第 ${i + 1} 次右移应成功：` + q({ code: r.code }));
            }
            assert(q(movesOf(g, a.members)) === q([5, 5, 5]) && arrowValid(g, a.members), '前置：到上限 5 且仍为合法成员');
            assert(near(energy(g), 19), '前置 AP 应为 19，实际 ' + energy(g));
            const before = positions(a.members);

            // 8 向中的非主方向：后退、侧移、斜向 — 都不等于阵型主方向 right，不得获得额外移动
            for (const [label, dr, dc] of [['后退 left', 0, -1], ['侧移 down', 1, 0], ['侧移 up', -1, 0], ['斜移 down-right', 1, 1], ['斜移 up-left', -1, -1]]) {
                const r = await moveGroup(m, a.members, dr, dc);
                assert(!r.ok && r.code === 'illegal_move', `到上限后尝试${label} 应被拒 illegal_move：` + q({ ok: r.ok, code: r.code }));
                assert(q(positions(a.members)) === q(before), `${label} 被拒后不得改位置/朝向`);
                assert(q(movesOf(g, a.members)) === q([5, 5, 5]), `${label} 被拒后不得计步`);
                assert(q(bonusFlags(g, a.members)) === q([false, false, false]), `${label} 被拒不得消耗额外次数`);
                assert(q(firstDirs(g, a.members)) === q(['right', 'right', 'right']), `${label} 被拒不得改写 firstMoveDir`);
                assert(q(allMember(g, a.members)) === q([true, true, true]), `${label} 被拒不得污染 allMovesAsMember`);
                assert(near(energy(g), 19), `${label} 被拒不得扣 AP`);
            }
            // 单步斜向也不行
            let r = await moveOne(m, a.core, 1, 1);
            assert(!r.ok && r.code === 'illegal_move', '到上限后单步斜移应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([5, 5, 5]), '单步斜移被拒后零副作用');

            // 同向 right 仍可 +1（证明不是其它条件导致拒绝）
            r = await moveGroup(m, a.members, 0, 1);
            assert(r.ok, '方向 == 阵型方向 right 时第 6 步应成功：' + q({ code: r.code, err: r.error }));
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]) && q(bonusFlags(g, a.members)) === q([true, true, true]), '第 6 步应 +1 并消耗');
            assert(near(energy(g), 19), '额外移动不扣 AP');
            r = await moveGroup(m, a.members, 0, 1);
            assert(!r.ok && r.code === 'illegal_move', '额外次数用完后第 7 步应被拒');
            return '5 步后 right 方向成功 +1；left/down/up/down-right/up-left 及单步斜移全拒且零消耗；第 7 步拒';
        } finally { m.dispose(); }
    });

    /* ═══════════════ T9 单步与批量混合 / 箭队+其他单位批量：全有或全无 ═══════════════ */
    await check('T9 批量全有或全无：箭队+平民同批（平民未到上限正常走；另一箭队失败/平民已到上限则整组拒）；单步+批量混合', async () => {
        /* (a) 箭队到上限 + 平民未到上限：整批成功；箭队各 +1 并消耗，平民正常首移扣 1 AP */
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10);
            const civ = place(g, 'civilian', 20, 10);
            snapshotAP(g);
            for (let i = 0; i < 5; i++) { const r = await moveGroup(m, a.members); assert(r.ok, '前置箭队右移失败：' + q({ code: r.code })); }
            assert(near(energy(g), 19), '前置 AP 应为 19，实际 ' + energy(g));

            let r = await moveGroup(m, [...a.members, civ]);
            assert(r.ok, '箭队(到上限)+平民(未到上限) 同批右移应成功：' + q({ code: r.code, err: r.error }));
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]) && q(bonusFlags(g, a.members)) === q([true, true, true]),
                '箭队三人应各获得 +1 并消耗：' + q({ moves: movesOf(g, a.members), bonus: bonusFlags(g, a.members) }));
            assert([civ.row, civ.col, g.movementManager.getPieceMoves(civ.id)] .join(',') === '20,11,1', '平民应正常右移 1 步：' + q([civ.row, civ.col, g.movementManager.getPieceMoves(civ.id)]));
            assert(near(energy(g), 18), '平民首移 1 AP（箭队已付费免费），AP 19→18，实际 ' + energy(g));
            assert(arrowValid(g, a.members), '移动后箭队仍是合法矢型');
        } finally { m.dispose(); }

        /* (b) 箭队1(到上限5、可+1) + 箭队2(到上限6、bonus 已用) 同批：箭队2 不满足 → 整组拒绝；箭队1 不被消耗 */
        const m2 = newMatch(20);
        try {
            const g = m2.game;
            const a1 = putArrow(g, 9, 10);
            const a2 = putArrow(g, 16, 10);
            snapshotAP(g);
            for (let i = 0; i < 5; i++) { const r = await moveGroup(m2, a1.members); assert(r.ok, 'a1 前置失败：' + q({ code: r.code })); }
            for (let i = 0; i < 6; i++) { const r = await moveGroup(m2, a2.members); assert(r.ok, 'a2 前置失败：' + q({ code: r.code })); }
            assert(q(movesOf(g, a1.members)) === q([5, 5, 5]) && q(bonusFlags(g, a1.members)) === q([false, false, false]), 'a1 前置：上限 5、bonus 未用');
            assert(q(movesOf(g, a2.members)) === q([6, 6, 6]) && q(bonusFlags(g, a2.members)) === q([true, true, true]), 'a2 前置：上限 6、bonus 已用');
            const apBefore = energy(g);
            const a1Before = positions(a1.members);
            const a2Before = positions(a2.members);

            let r = await moveGroup(m2, [...a1.members, ...a2.members]);
            assert(!r.ok && r.code === 'illegal_move', '含 bonus 已用箭队2 的混合批量应整组拒绝：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a1.members)) === q(a1Before) && q(positions(a2.members)) === q(a2Before), '整组拒绝后任何单位不得位移/改向');
            assert(q(movesOf(g, a1.members)) === q([5, 5, 5]) && q(bonusFlags(g, a1.members)) === q([false, false, false]), '整组拒绝不得消耗/计步 a1（即使它本可 +1）');
            assert(q(movesOf(g, a2.members)) === q([6, 6, 6]), 'a2 计步不得变化');
            assert(near(energy(g), apBefore), '整组拒绝不得扣 AP');

            // a1 单独再走：可正常 +1 并消耗
            r = await moveGroup(m2, a1.members);
            assert(r.ok, 'a1 单独第 6 步应成功：' + q({ code: r.code, err: r.error }));
            assert(q(movesOf(g, a1.members)) === q([6, 6, 6]) && q(bonusFlags(g, a1.members)) === q([true, true, true]), 'a1 单独应 +1 并消耗');
            assert(near(energy(g), apBefore), 'a1 额外移动不扣 AP');
        } finally { m2.dispose(); }

        /* (c) 箭队到上限 + 平民已到上限（moveSpeed=3）：整组拒绝；箭队不被消耗 */
        const m3 = newMatch(20);
        try {
            const g = m3.game;
            const a = putArrow(g, 10, 10);
            const civ = place(g, 'civilian', 20, 10);
            snapshotAP(g);
            for (let i = 0; i < 5; i++) { const r = await moveGroup(m3, a.members); assert(r.ok, 'c 前置箭队失败'); }
            for (let i = 0; i < 3; i++) { const r = await moveOne(m3, civ, 0, 1); assert(r.ok, 'c 前置平民右移失败：' + q({ code: r.code })); }
            assert(g.movementManager.getPieceMoves(civ.id) === 3, '平民应到上限 3');
            const apBefore = energy(g);
            const before = positions([...a.members, civ]);
            const r = await moveGroup(m3, [...a.members, civ]);
            assert(!r.ok && r.code === 'illegal_move', '含已到上限平民的混合批量应整组拒绝：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions([...a.members, civ])) === q(before) && near(energy(g), apBefore), '整组拒绝后不得位移/扣 AP');
            assert(q(movesOf(g, a.members)) === q([5, 5, 5]) && q(bonusFlags(g, a.members)) === q([false, false, false]), '箭队不得被计步/消耗');
        } finally { m3.dispose(); }

        /* (d) 单步+批量混合：箭队到上限后先单步核心 +1（消耗核心 bonus，破阵），再整组批量 → 整组拒绝 */
        const m4 = newMatch(20);
        try {
            const g = m4.game;
            const a = putArrow(g, 10, 10);
            snapshotAP(g);
            for (let i = 0; i < 5; i++) { const r = await moveGroup(m4, a.members); assert(r.ok, 'd 前置箭队失败'); }
            let r = await moveOne(m4, a.core, 0, 1);
            assert(r.ok, '到上限后单步核心应使用 +1 成功：' + q({ code: r.code, err: r.error }));
            assert(q(movesOf(g, a.members)) === q([5, 5, 6]), '单步核心后计步应为 [翼 5, 翼 5, 核 6]：' + q(movesOf(g, a.members)));
            assert(q(bonusFlags(g, a.members)) === q([false, false, true]), '仅核心消耗额外次数：' + q(bonusFlags(g, a.members)));
            const before = positions(a.members);
            r = await moveGroup(m4, a.members);
            assert(!r.ok && r.code === 'illegal_move', '核心已用 +1 且阵型已破：再整组批量应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([5, 5, 6]), '整组拒绝后不得位移/计步');
            assert(q(bonusFlags(g, a.members)) === q([false, false, true]), '两翼不得被顺带消耗');
            return 'a 混平民成功(AP19→18)/b 失败箭队整组拒且不消耗 a1/c 上限平民整组拒/d 单步核心+1后整组拒';
        } finally { m4.dispose(); }
    });

    /* ═══════════════ T10 回合切换后状态清零 ═══════════════ */
    await check('T10 回合切换（P1→P2→P1）：firstMoveDir / allMovesAsMember / bonusUsed 全部清零，下回合可重新获得 +1', async () => {
        /* (a) firstMoveDir 清零：上回合后退 firstMove=left；新回合首移 right 后 firstMove 应重新记为 right 且成员恢复 */
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            let r = await moveGroup(m, a.members, 0, -1); // 首次后退：firstMove=left，整回合无效
            assert(r.ok, '前置：后退应成功');
            assert(q(firstDirs(g, a.members)) === q(['left', 'left', 'left']), '前置 firstMoveDir 应为 left');
            assert(q(allMember(g, a.members)) === q([false, false, false]), '前置 allMoves=false');

            r = await endTurn(m, 1); assert(r.ok, 'P1 结束回合应成功：' + q({ code: r.code }));
            r = await endTurn(m, 2); assert(r.ok, 'P2 结束回合应成功：' + q({ code: r.code }));
            assert(m.currentPlayerId === 1, '应回到 P1 回合，实际 ' + m.currentPlayerId);
            assert(g.knightApprenticeManager.arrowFirstMoveDirs.size === 0, '回合切换后 firstMoveDir 应清空，实际 ' + g.knightApprenticeManager.arrowFirstMoveDirs.size);
            assert(g.knightApprenticeManager.arrowAllMovesAsMember.size === 0, '回合切换后 allMovesAsMember 应清空，实际 ' + g.knightApprenticeManager.arrowAllMovesAsMember.size);
            assert(g.knightApprenticeManager.wedgeFormationBonusUsed.size === 0, '回合切换后 bonusUsed 应清空');
            assert(q(movesOf(g, a.members)) === q([0, 0, 0]), '回合切换后计步应清零');
            // 2026-12-22 澄清：回合开始只看几何，不要求内部朝向 → 位置左移、朝 left 但几何仍是 right 矢型，
            // 新回合开始即应被认作合法矢型（AP 折扣 1/3），首移右即“作为成员移动”。
            assert(a.members.every(p => near(g.movementManager.getActionPointCost(p), 1 / 3)), '回合开始几何矢型（朝向 left 亦生效）应享 AP 折扣 1/3，实际 ' + q(a.members.map(p => g.movementManager.getActionPointCost(p))));
            assert(arrowValid(g, a.members) && arrowRegistry(g).length === 1, '新回合开始几何 right 矢型应被认可（facing 任意）');

            const apReset = energy(g);
            r = await moveGroup(m, a.members, 0, 1); // 新回合首移右：归位并重新面向 right
            assert(r.ok, '新回合首移右应成功：' + q({ code: r.code, err: r.error }));
            assert(near(energy(g), apReset - 1), '新回合首移整组 3×(1/3)=1 AP → 应扣 1，实际 ' + fmt(apReset - energy(g)));
            assert(q(positions(a.members)) === q([[9, 10, 'right'], [11, 10, 'right'], [10, 11, 'right']]), '新回合首移后应回原位/朝 right');
            assert(q(firstDirs(g, a.members)) === q(['right', 'right', 'right']), '新回合 firstMoveDir 应重新记为 right（旧 left 已清）');
            assert(arrowValid(g, a.members), '旧 firstMove=left 已清：新回合首次右移后应恢复为合法矢型成员');
            assert(arrowRegistry(g).length === 1, '新回合首次右移归位后注册表应登记 knight_charge');
            // 首移前已是合法成员（几何矢型 + facing 任意），首移方向 == 阵型方向 right → 作为成员移动
            assert(q(allMember(g, a.members)) === q([true, true, true]), '新回合首移前已是合法成员 → allMoves=true');
        } finally { m.dispose(); }

        /* (b) bonusUsed / allMoves 清零：上回合用掉 +1；新回合 6 步应可再次 +1，第 7 步再拒 */
        const m2 = newMatch(20);
        try {
            const g = m2.game;
            const a = putArrow(g, 10, 10); // knight+2 学徒：移动 6 次后仍保持完整 right 矢型
            snapshotAP(g);
            for (let i = 0; i < 6; i++) { const r = await moveGroup(m2, a.members); assert(r.ok, `上回合第 ${i + 1} 步应成功：` + q({ code: r.code })); }
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]) && q(bonusFlags(g, a.members)) === q([true, true, true]), '上回合应已用掉额外次数');

            let r = await endTurn(m2, 1); assert(r.ok, 'P1 结束回合应成功');
            r = await endTurn(m2, 2); assert(r.ok, 'P2 结束回合应成功');
            assert(m2.currentPlayerId === 1, '应回到 P1 回合');
            assert(g.knightApprenticeManager.wedgeFormationBonusUsed.size === 0, '新回合 bonusUsed 应清空');
            assert(g.knightApprenticeManager.arrowFirstMoveDirs.size === 0, '新回合 firstMoveDir 应清空');
            assert(g.knightApprenticeManager.arrowAllMovesAsMember.size === 0, '新回合 allMovesAsMember 应清空');
            assert(q(movesOf(g, a.members)) === q([0, 0, 0]), '新回合计步应清零');
            assert(a.members.every(p => g.knightApprenticeManager.canUseWedgeBonus(p) === true), '新回合额外次数应恢复可用');
            // 位置/朝向未变（始终整组右移），仍是合法 right 矢型；回合开始快照应给 AP 折扣 1/3
            assert(arrowValid(g, a.members) && arrowRegistry(g).length === 1, '新回合开始仍应是合法 right 矢型');
            assert(a.members.every(p => near(g.movementManager.getActionPointCost(p), 1 / 3)), '新回合开始合法矢型 AP 成本应 1/3');

            const apReset = energy(g);
            for (let i = 1; i <= 6; i++) {
                r = await moveGroup(m2, a.members);
                assert(r.ok, `新回合第 ${i} 步应成功：` + q({ code: r.code, err: r.error }));
            }
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]) && q(bonusFlags(g, a.members)) === q([true, true, true]), '新回合应可再次获得 +1 并消耗');
            assert(near(energy(g), apReset - 1), '新回合首移整组 3×(1/3)=1 AP，实际扣 ' + fmt(apReset - energy(g)));
            r = await moveGroup(m2, a.members);
            assert(!r.ok && r.code === 'illegal_move', '新回合额外次数用完后第 7 步应再次被拒');
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]), '第 7 步拒绝后计步不得变化');
            return '(a) 旧 firstMove=left 清空后新回合开始即按几何成阵（facing 任意）、AP 扣 1，首移 right 仍合法；(b) bonus 清零后新回合 6 步再次 +1，第 7 步拒';
        } finally { m2.dispose(); }
    });

    /* ═══════════════ T11 持久化：SaveCodec / AuthoritativeMatch snapshot→resume ═══════════════ */
    await check('T11 持久化：runtime(arrowFirstMoveDirs/arrowAllMovesAsMember/wedgeFormationBonusUsed) SaveCodec 往返 + snapshot→resume 后第 6 步 +1、第 7 步干净拒绝', async () => {
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10);
            snapshotAP(g);
            for (let i = 0; i < 5; i++) { const r = await moveGroup(m, a.members); assert(r.ok, '前置 5 步失败：' + q({ code: r.code })); }
            assert(q(movesOf(g, a.members)) === q([5, 5, 5]) && q(bonusFlags(g, a.members)) === q([false, false, false]), '前置：上限 5、bonus 未用');
            const ids = a.members.map(p => p.id);

            const snap = m.snapshot();
            const rt = snap.save.runtime;
            assert(rt && rt.managers && rt.managers.knightApprentice, 'save.runtime.managers.knightApprentice 缺失');
            const ka = rt.managers.knightApprentice;
            assert(Array.isArray(ka.wedgeFormationBonusUsed) && ka.wedgeFormationBonusUsed.length === 0, 'bonusUsed 应为空数组（未用）');
            assert(Array.isArray(ka.arrowFirstMoveDirs) && ka.arrowFirstMoveDirs.length === 3, 'arrowFirstMoveDirs 应保存 3 条 entries：' + q(ka.arrowFirstMoveDirs));
            assert(ka.arrowFirstMoveDirs.every(([id, dir]) => ids.includes(id) && dir === 'right'), 'arrowFirstMoveDirs 应为 3×right：' + q(ka.arrowFirstMoveDirs));
            assert(Array.isArray(ka.arrowAllMovesAsMember) && ka.arrowAllMovesAsMember.length === 3, 'arrowAllMovesAsMember 应保存 3 条 entries：' + q(ka.arrowAllMovesAsMember));
            assert(ka.arrowAllMovesAsMember.every(([id, v]) => ids.includes(id) && v === true), 'arrowAllMovesAsMember 应为 3×true：' + q(ka.arrowAllMovesAsMember));
            assert(Array.isArray(ka.arrowAffiliatedDir) && ka.arrowAffiliatedDir.length === 3, 'arrowAffiliatedDir 应保存 3 条 entries：' + q(ka.arrowAffiliatedDir));
            assert(ka.arrowAffiliatedDir.every(([id, dir]) => ids.includes(id) && dir === 'right'), 'arrowAffiliatedDir 应为 3×right：' + q(ka.arrowAffiliatedDir));

            // SaveCodec 紧凑档往返（runtime 原样带在 rt 里）
            const compact = SaveCodec.toCompact(snap.save);
            assert(compact.rt && compact.rt.managers && compact.rt.managers.knightApprentice, '紧凑档未包含 runtime.managers.knightApprentice');
            const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(compact)));
            assert(q(back.runtime.managers.knightApprentice) === q(ka), 'SaveCodec 往返丢失/改写了 knightApprentice runtime：' + q(back.runtime.managers.knightApprentice).slice(0, 260));

            // snapshotFor（在线下发给客户端的权威快照也走同一 saveManager.createSaveData → runtime）
            const vis = m.snapshotFor(1);
            assert(vis && vis.save && vis.save.runtime && vis.save.runtime.managers.knightApprentice, 'snapshotFor 快照缺少 knightApprentice runtime');
            assert(vis.save.runtime.managers.knightApprentice.arrowFirstMoveDirs.length === 3, 'snapshotFor 应保留 3 条 firstMoveDir');
        } finally { m.dispose(); }

        /* 从快照恢复：5 步 → resume → 第 6 步 +1 → 保存/再恢复 → 第 7 步干净拒绝（不崩、不半改） */
        const mr = newMatch(20);
        let m2 = null, m3 = null;
        try {
            const g = mr.game;
            const a = putArrow(g, 10, 10);
            snapshotAP(g);
            for (let i = 0; i < 5; i++) { const r = await moveGroup(mr, a.members); assert(r.ok, 'resume 前置失败'); }
            const ids = a.members.map(p => p.id);
            const snap = mr.snapshot();

            m2 = new AuthoritativeMatch({ mapName: MAP, mode: 'standard', resumeState: snap });
            const g2 = m2.game;
            const gs = ids.map(id => m2.unitById(id));
            assert(gs.every(Boolean) && gs.length === 3, 'resume 后应找回 3 名成员');
            const mgr2 = g2.knightApprenticeManager;
            assert(mgr2.wedgeFormationBonusUsed instanceof Set, 'resume 后 wedgeFormationBonusUsed 应为 Set（audit 修复）');
            assert(mgr2.arrowFirstMoveDirs instanceof Map, 'resume 后 arrowFirstMoveDirs 应为 Map');
            assert(mgr2.arrowAllMovesAsMember instanceof Map, 'resume 后 arrowAllMovesAsMember 应为 Map');
            assert(mgr2.arrowAffiliatedDir instanceof Map, 'resume 后 arrowAffiliatedDir 应为 Map');
            assert(gs.every(p => mgr2.arrowAffiliatedDir.get(p.id) === 'right'), 'resume 后 arrowAffiliatedDir 应恢复为 3×right');
            assert(q(firstDirs(g2, gs)) === q(['right', 'right', 'right']), 'resume 后 firstMoveDir 应恢复为 right：' + q(firstDirs(g2, gs)));
            assert(q(allMember(g2, gs)) === q([true, true, true]), 'resume 后 allMovesAsMember 应恢复为 true：' + q(allMember(g2, gs)));
            assert(q(movesOf(g2, gs)) === q([5, 5, 5]), 'resume 后计步应恢复为 5');
            assert(arrowValid(g2, gs), 'resume 后仍应是合法矢型成员');
            assert(arrowRegistry(g2).length === 1, 'resume 后注册表应登记 knight_charge');
            const apResumed = m2.actionPoints()[1];
            assert(near(apResumed, 19), 'resume 后 AP 应为 19，实际 ' + apResumed);

            // 第 6 步：用额外 +1 → 成功；全程不得出现 engine_error / sandbox error
            let r = await moveGroup(m2, gs);
            assert(r.ok, 'resume 后第 6 步（额外 +1）应成功，不得报 engine_error：' + q({ ok: r.ok, code: r.code, err: r.error }));
            assert(q(movesOf(g2, gs)) === q([6, 6, 6]), 'resume 后第 6 步计步应各 6：' + q(movesOf(g2, gs)));
            assert(q(bonusFlags(g2, gs)) === q([true, true, true]), 'resume 后第 6 步应消耗额外次数（Set.add 不崩）');
            assert(m2.sandboxErrors.length === 0, 'resume 后第 6 步不得有沙箱错误：' + q(m2.sandboxErrors.slice(0, 2)));
            assert(near(m2.actionPoints()[1], apResumed), 'resume 后额外移动不扣 AP');

            // 再次 snapshot（bonusUsed 非空）→ resume → 第 7 步干净拒绝：
            // 旧实现（Map 被 asSet 还原成 Set）会在这里抛 "this.wedgeFormationBonusUsed.set is not a function" 并半改状态。
            const snap2 = m2.snapshot();
            const ka2 = snap2.save.runtime.managers.knightApprentice;
            assert(q(ka2.wedgeFormationBonusUsed.slice().sort()) === q(ids.slice().sort()), 'bonusUsed 应以 id 数组保存 3 人：' + q(ka2.wedgeFormationBonusUsed));
            m2.dispose(); m2 = null;

            m3 = new AuthoritativeMatch({ mapName: MAP, mode: 'standard', resumeState: snap2 });
            const g3 = m3.game;
            const gs3 = ids.map(id => m3.unitById(id));
            assert(g3.knightApprenticeManager.wedgeFormationBonusUsed instanceof Set && g3.knightApprenticeManager.wedgeFormationBonusUsed.size === 3,
                'resume 后 bonusUsed 应为含 3 人的 Set');
            assert(gs3.every(p => g3.knightApprenticeManager.wedgeFormationBonusUsed.has(p.id)), 'resume 后 3 人 bonusUsed 标记应保留');
            const before = positions(gs3);
            r = await moveGroup(m3, gs3);
            assert(!r.ok && r.code === 'illegal_move', 'resume 后 bonusUsed 已用：第 7 步应被拒 illegal_move（clean，不是 engine_error）：' + q({ ok: r.ok, code: r.code, err: r.error }));
            assert(r.code !== 'engine_error', '不得出现 engine_error（Set.add 崩溃）');
            assert(q(positions(gs3)) === q(before) && q(movesOf(g3, gs3)) === q([6, 6, 6]), '第 7 步被拒后不得位移/计步（无半完成态）');
            assert(m3.sandboxErrors.length === 0, 'resume 后第 7 步不得有沙箱错误：' + q(m3.sandboxErrors.slice(0, 2)));
        } finally {
            if (m2) m2.dispose();
            if (m3) m3.dispose();
            mr.dispose();
        }

        /* firstMoveDir 错配 + allMoves=false 也随存档往返保留：resume 后仍不是矢型成员，上限被拖累 */
        const mp = newMatch(20);
        let mr2 = null;
        try {
            const g = mp.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            let r = await moveOne(mp, a.wingUp, 0, -1); assert(r.ok, '前置：wingUp 左移失败');
            r = await moveOne(mp, a.wingUp, 0, 1); assert(r.ok, '前置：wingUp 右移失败');
            r = await moveOne(mp, a.wingUp, 0, 1); assert(r.ok, '前置：wingUp 再右移失败');
            r = await moveOne(mp, a.core, 0, 1); assert(r.ok, '前置：core 右移失败');
            r = await moveOne(mp, a.wingDown, 0, 1); assert(r.ok, '前置：wingDown 右移失败');
            // 终态：(9,11)(11,11)(10,12) 朝 right，几何是合法 right 矢型；但 wingUp firstMove=left
            assert(q(positions(a.members)) === q([[9, 11, 'right'], [11, 11, 'right'], [10, 12, 'right']]), '前置终态位置不对：' + q(positions(a.members)));
            assert(q(firstDirs(g, a.members)) === q(['left', 'right', 'right']), '前置 firstMoveDir 应为 [left, right, right]：' + q(firstDirs(g, a.members)));
            assert(q(allMember(g, a.members)) === q([false, false, false]), '前置 allMoves 应全 false：' + q(allMember(g, a.members)));
            assert(!arrowValid(g, a.members) && arrowRegistry(g).length === 0, '前置：firstMove 错配 → 非成员/0 登记');
            const snap = mp.snapshot();
            const ids = a.members.map(p => p.id);
            const ka = snap.save.runtime.managers.knightApprentice;
            assert(ka.arrowFirstMoveDirs.some(([id, d]) => id === ids[0] && d === 'left'), 'runtime firstMoveDirs 应保存 wingUp=left：' + q(ka.arrowFirstMoveDirs));
            assert(ka.arrowAllMovesAsMember.every(([, v]) => v === false), 'runtime allMovesAsMember 应保存 3×false：' + q(ka.arrowAllMovesAsMember));
            const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(SaveCodec.toCompact(snap.save))));
            assert(q(back.runtime.managers.knightApprentice) === q(ka), 'SaveCodec 往返丢失 firstMove 错配/allMoves=false');

            mr2 = new AuthoritativeMatch({ mapName: MAP, mode: 'standard', resumeState: snap });
            const g2 = mr2.game;
            const gs = ids.map(id => mr2.unitById(id));
            assert(q(firstDirs(g2, gs)) === q(['left', 'right', 'right']), 'resume 后 firstMoveDir 错配应保留：' + q(firstDirs(g2, gs)));
            assert(q(allMember(g2, gs)) === q([false, false, false]), 'resume 后 allMoves=false 应保留');
            assert(!arrowValid(g2, gs) && arrowRegistry(g2).length === 0, 'resume 后 firstMove 错配仍不得成为矢型成员');
            // wingUp 已有 3 步；整组右移 2 次 → wingUp 到上限 5，另两人 3；第 3 次整组因 wingUp 非成员到上限 → 拒绝
            for (let i = 0; i < 2; i++) { r = await moveGroup(mr2, gs); assert(r.ok, `resume 错配后整组第 ${i + 1} 次右移应成功：` + q({ code: r.code })); }
            assert(q(movesOf(g2, gs)) === q([5, 3, 3]), 'resume 后计步应 [5,3,3]：' + q(movesOf(g2, gs)));
            const before = positions(gs);
            r = await moveGroup(mr2, gs);
            assert(!r.ok && r.code === 'illegal_move', 'resume 后 firstMove 错配的 wingUp 到上限：整组应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(gs)) === q(before) && q(movesOf(g2, gs)) === q([5, 3, 3]), '拒绝后不得位移/计步');
            assert(q(bonusFlags(g2, gs)) === q([false, false, false]), '不得消耗额外次数');
        } finally {
            if (mr2) mr2.dispose();
            mp.dispose();
        }
        return 'runtime/compact 往返保留；snapshotFor 含状态；resume 第6步+1/第7步 clean illegal_move 无沙箱错误；firstMove 错配与 allMoves=false 恢复后仍生效';
    });

    /* ═══════════════ T12 registry 严格校验 + RTS 不回归 ═══════════════ */
    await check('T12 主游戏 registry 严格校验（仅 firstMove/水域；facing 任意）与 isInReverseWedgeFormation 一致；攻击范围/指示器按阵型方向；RTS 保持旧行为', () => {
        function put(game, type, row, col, dir) {
            const p = new Unit(1, row, col, type);
            p.id = `${type}_1_${row}_${col}`;
            p.direction = dir;
            game.grid[row][col] = p;
            return p;
        }
        function makeMainGame() {
            const game = H.makeUnitGame(sandbox);
            game.formationManager = new FormationManager(game);
            game.knightApprenticeManager = new KnightApprenticeManager(game);
            game.knightManager = new KnightManager(game);
            return game;
        }
        function state(game, members) {
            game.formationManager.refreshRegistry();
            const n = game.formationManager.getFormations().filter(f => f.kind === 'knight_charge').length;
            const mgrOk = members.every(p => !!game.knightApprenticeManager.isInReverseWedgeFormation(p));
            return { n, mgrOk };
        }
        function expect(game, members, wantArrow, label) {
            const s = state(game, members);
            assert(s.mgrOk === wantArrow, `${label}：isInReverseWedgeFormation 应为 ${wantArrow}，实际 ${s.mgrOk}`);
            assert((s.n > 0) === wantArrow, `${label}：registry knight_charge 应为 ${wantArrow ? '登记' : '不登记'}，实际 ${s.n} 条`);
            if (wantArrow) assert(s.n === 1, `${label}：应恰好 1 条 knight_charge，实际 ${s.n}`);
        }

        // 合法 right 矢型：眼 (2,2)，翼 (1,2)/(3,2)，核心 (2,3)
        const g = makeMainGame();
        const wu = put(g, 'knight_apprentice', 1, 2, 'right');
        const wd = put(g, 'knight_apprentice', 3, 2, 'right');
        const core = put(g, 'knight', 2, 3, 'right');
        const members = [wu, wd, core];
        expect(g, members, true, '初始合法 right 矢型');
        assert(g.formationManager.getFormations().find(f => f.kind === 'knight_charge').direction === 'right', '注册表方向应为 right');

        // 2026-12-22 澄清：成员当前朝向不再参与成员资格判定 —— 任意朝向（含斜向）都仍成阵。
        wu.direction = 'down';
        expect(g, members, true, '一翼朝 down（facing 任意仍成阵）');
        wd.direction = 'left';
        core.direction = 'up';
        expect(g, members, true, '三人朝向 down/left/up 各异仍成阵');
        wu.direction = 'right'; wd.direction = 'down-right'; core.direction = 'up-left';
        expect(g, members, true, '全员斜向 facing（含核心斜向）仍成阵');

        // 注册表攻击范围按阵型方向 right，而不是成员各自 facing
        const f = g.formationManager.getFormations().find(x => x.kind === 'knight_charge');
        assert(f && f.direction === 'right', '注册表方向仍应为 right（由几何决定）');
        for (const p of members) {
            const cells = f.unitAttackRanges[String(p.id)] || [];
            assert(cells.some(c => c.row === p.row && c.col === p.col + 1), `facing 任意时 ${p.type}@(${p.row},${p.col}) 的注册表范围仍应沿阵型方向 right 至少含 (${p.row},${p.col + 1})：` + q(cells));
            assert(!cells.some(c => c.col === p.col - 1), `不应按自身朝向/反向生成范围：` + q(cells));
        }
        // 攻击方向按阵型方向（含斜向核心）：在阵型方向放敌人后 getAttackRange 必须命中
        const enemies = [];
        for (const [r, c] of [[1, 5], [2, 5], [3, 5]]) {
            const e = new Unit(2, r, c, 'civilian');
            e.id = `t12_enemy_${r}_${c}`; e.isDead = false; e.health = 90;
            g.grid[r][c] = e; enemies.push(e);
        }
        const enemyFront = { up: [1, 5], core: [2, 5], down: [3, 5] };
        for (const p of members) {
            const range = (p.type === 'knight' ? g.knightManager : g.knightApprenticeManager).getAttackRange(p);
            const key = p === wu ? 'up' : (p === wd ? 'down' : 'core');
            const [er, ec] = enemyFront[key];
            assert(range.some(t => t.row === er && t.col === ec), `facing=${p.direction} 的 ${p.type} 应按阵型方向 right 命中 (${er},${ec})：` + q(range.map(t => [t.row, t.col])));
        }
        // 指示器方向也按阵型方向（不按自身 facing）
        const origCone = g.knightManager.showConeIndicators;
        let capturedDir = null;
        g.knightManager.showConeIndicators = (piece, direction) => { capturedDir = direction; return 1; };
        g.knightManager.showAttackIndicators(core);
        g.knightManager.showConeIndicators = origCone;
        assert(capturedDir === 'right', '斜向 knight 指示器方向应为阵型方向 right，实际 ' + capturedDir);
        const origCone2 = g.knightApprenticeManager.showConeIndicators;
        let capturedDir2 = null;
        g.knightApprenticeManager.showConeIndicators = (piece, direction) => { capturedDir2 = direction; return 1; };
        g.knightApprenticeManager.showAttackIndicators(wu);
        g.knightApprenticeManager.showConeIndicators = origCone2;
        assert(capturedDir2 === 'right', '学徒指示器方向应为阵型方向 right，实际 ' + capturedDir2);
        for (const e of enemies) g.grid[e.row][e.col] = null;

        // firstMoveDir 错配：wingUp 首移 down → 整组不认（整回合有效；facing 仍为任意斜向）
        g.knightApprenticeManager.arrowFirstMoveDirs.set(wu.id, 'down');
        expect(g, members, false, 'wingUp firstMoveDir=down');
        // 斜向 firstMoveDir（down-right）也不等于主方向 right
        g.knightApprenticeManager.arrowFirstMoveDirs.set(wu.id, 'down-right');
        expect(g, members, false, 'wingUp firstMoveDir=down-right（斜向）');
        // firstMoveDir 切到 right 后恢复（仅单测规则；真实回合不会改 firstMoveDir）
        g.knightApprenticeManager.arrowFirstMoveDirs.set(wu.id, 'right');
        expect(g, members, true, 'wingUp firstMoveDir=right');
        // 其它成员 firstMoveDir 错配同样不认
        g.knightApprenticeManager.arrowFirstMoveDirs.set(core.id, 'left');
        expect(g, members, false, 'core firstMoveDir=left');
        g.knightApprenticeManager.arrowFirstMoveDirs.clear();

        // 规则4：首移已为阵型方向 right 后，后续 facing 被改成任意方向也不应让合法成员失效（facing 不再检查）
        for (const p of members) {
            g.knightApprenticeManager.arrowFirstMoveDirs.set(p.id, 'right');
            p.direction = 'down';
        }
        expect(g, members, true, '首移 right 后 facing 改为 down 仍合法');
        g.knightApprenticeManager.arrowFirstMoveDirs.clear();
        for (const p of members) p.direction = 'right';

        // 水域：旧实现只查 3 个邻居、漏查查询单位自身格 → 自身站在水上的成员在 manager 侧被误认，
        // 与 registry strict（查全部成员）不一致。现在 manager 也补查自身格 → 两边都不认。
        const waterCell = g.cellData[3][2]; // wingDown 自身格
        const oldTerrain = waterCell.terrainType;
        waterCell.terrainType = 'water';
        expect(g, members, false, 'wingDown 自身格为水域');
        waterCell.terrainType = oldTerrain;
        expect(g, members, true, '水域恢复 plains');

        // 合法状态下的“主游戏 registry vs RTS”：RTS adapter 不启用严格校验（facing/firstMove 均不检查）
        // 先让主游戏 firstMoveDir=left（facing 仍为任意斜向）：registry 0，manager false
        for (const p of members) p.direction = 'down';
        g.knightApprenticeManager.arrowFirstMoveDirs.set(wu.id, 'left');
        expect(g, members, false, '主游戏：firstMoveDir=left（facing down 不影响）');

        const rts = new RtsGame({ seed: 7 });
        rts.units = [];
        rts.formations = new Map();
        rts._occGrid = null;
        rts._occUnit = new Map();
        rts._terrainH.fill(0);
        rts._terrainType.fill(0);
        const dirs = ['up', 'up-right', 'right', 'down-right', 'down', 'down-left', 'left', 'up-left'];
        for (let row = 0; row < g.gridSizeY; row++) {
            for (let col = 0; col < g.gridSizeX; col++) {
                const piece = g.grid[row][col];
                if (!piece) continue;
                const u = rts._spawn(piece.player, piece.type, row, col);
                assert(u, `RTS 放不下 ${piece.type} @(${row},${col})`);
                if (piece.direction) {
                    const d = dirs.indexOf(piece.direction);
                    if (d >= 0) u.dir = d;
                }
            }
        }
        rts.updateFormations();
        const rtsArrows = (rts._formationDescriptors || []).filter(d => d.kind === 'knight_charge');
        assert(rtsArrows.length >= 1, 'RTS 不应启用严格校验：firstMove 错配的矢型仍应按旧行为识别，实际 ' + rtsArrows.length);
        assert(rtsArrows[0].direction === 'right', 'RTS 旧行为：几何方向应为 right，实际 ' + rtsArrows[0].direction);
        assert(rtsArrows[0].members.length === 3, 'RTS 旧行为：应识别 3 名成员');

        // 恢复主游戏 firstMove 清空：主游戏与 RTS 都识别（与既有 cross_engine 用例一致；facing 仍为 down）
        g.knightApprenticeManager.arrowFirstMoveDirs.clear();
        expect(g, members, true, '主游戏恢复合法 right 矢型（facing 仍为 down）');
        return 'facing 任意（含斜向）仍成阵，范围/指示器按阵型方向；firstMove 错配/水域仍不认；RTS 对 firstMove 错配仍按旧行为识别 right 矢型';
    });

    /* ═══════════════ T13 原地转向 / 被挡转向分支不能绕过 ═══════════════ */
    await check('T13 原地转向(changeDirection) / 被挡转向消耗移动分支：同样计入 firstMoveDir 与 allMovesAsMember，不能绕过两条规则', async () => {
        /* (1) movePiece 被挡且朝向不对 → 只转向/原地消耗一次移动：算 firstMoveDir+非成员移动 */
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            place(g, 'civilian', 8, 10, 1, 'right'); // 挡住 wingUp 上方目标格
            snapshotAP(g);
            let r = await moveOne(m, a.wingUp, -1, 0); // 向上移动被挡 → 原地转向 up
            // 权威裁判按“位置是否变化”判 move：位置未变 → illegal_move；但原地转向消耗移动/AP 的状态必须已生效
            assert(!r.ok && r.code === 'illegal_move', '被挡原地转向在权威裁决中应报 illegal_move（位置未变）：' + q({ ok: r.ok, code: r.code }));
            assert(q([a.wingUp.row, a.wingUp.col, a.wingUp.direction]) === q([9, 10, 'up']), 'wingUp 应原地不动、朝向 up：' + q([a.wingUp.row, a.wingUp.col, a.wingUp.direction]));
            assert(g.movementManager.getPieceMoves(a.wingUp.id) === 1, '被挡转向应计 1 次移动');
            assert(near(energy(g), 20 - 1 / 3), '被挡转向首移应扣 1/3 AP，实际 ' + fmt(energy(g)));
            assert(firstDirs(g, [a.wingUp])[0] === 'up', '被挡转向的尝试方向 up 应记 firstMoveDir');
            assert(allMember(g, [a.wingUp])[0] === false, '被挡转向不是作为成员移动 → allMoves=false');

            // 转回 right：位置/朝向恢复成初始合法矢型几何，但 firstMove=up → 整组不认
            r = await rotate(m, a.wingUp, 'right');
            assert(r.ok, 'wingUp 转回 right 应成功：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q([[9, 10, 'right'], [11, 10, 'right'], [10, 11, 'right']]), '转回后应恢复初始几何/朝向');
            assert(!arrowValid(g, a.members), '被挡转向 firstMove=up 后即使转回 right 也不得成为矢型成员');
            assert(arrowRegistry(g).length === 0, '被挡转向后注册表不应登记 knight_charge');
            assert(g.movementManager.getPieceMoves(a.wingUp.id) === 2, '转回原地转向也计 1 次移动 → 共 2');
        } finally { m.dispose(); }

        /* (2) 被挡但朝向已正确 → 直接 return，不计移动、不记任何状态（无副作用） */
        const m2 = newMatch(20);
        try {
            const g = m2.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            place(g, 'civilian', 9, 11, 2, 'left'); // 挡住 wingUp 向右的目标格
            snapshotAP(g);
            const r = await moveOne(m2, a.wingUp, 0, 1);
            assert(!r.ok && r.code === 'illegal_move', '朝向已正确的被挡移动在权威裁决中报 illegal_move（位置未变）：' + q({ ok: r.ok, code: r.code }));
            assert(g.movementManager.getPieceMoves(a.wingUp.id) === 0, '朝向已正确的被挡移动不应计步');
            assert(near(energy(g), 20), '不应扣 AP，实际 ' + energy(g));
            assert(g.knightApprenticeManager.arrowFirstMoveDirs.size === 0, '不应记录 firstMoveDir');
            assert(g.knightApprenticeManager.arrowAllMovesAsMember.size === 0, '不应记录 allMovesAsMember');
            assert(q([a.wingUp.row, a.wingUp.col, a.wingUp.direction]) === q([9, 10, 'right']), '位置/朝向不变');
            assert(arrowValid(g, a.members), '仍应是合法矢型成员');
        } finally { m2.dispose(); }

        /* (3) 原地转向 changeDirection（Ctrl+方向）：转向 down 再转回 right 也不能恢复成员/获得额外移动 */
        const m3 = newMatch(20);
        try {
            const g = m3.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            let r = await rotate(m3, a.wingUp, 'down');
            assert(r.ok, 'wingUp 原地转向 down 应成功：' + q({ ok: r.ok, code: r.code }));
            assert(g.movementManager.getPieceMoves(a.wingUp.id) === 1, '原地转向应消耗 1 次移动');
            assert(firstDirs(g, [a.wingUp])[0] === 'down', '原地转向 down 应记 firstMoveDir=down');
            assert(allMember(g, [a.wingUp])[0] === false, '原地转向 down 不是作为成员移动 → allMoves=false');

            r = await rotate(m3, a.wingUp, 'right');
            assert(r.ok, 'wingUp 转回 right 应成功：' + q({ ok: r.ok, code: r.code }));
            assert(g.movementManager.getPieceMoves(a.wingUp.id) === 2, '转回 right 再消耗 1 次移动 → 共 2');
            assert(q(firstDirs(g, [a.wingUp])[0]) === q('down'), 'firstMoveDir 应保持 down');
            assert(!arrowValid(g, a.members), '先转向 down 再转回 right：几何/朝向吻合也不得成为矢型成员');
            assert(arrowRegistry(g).length === 0, '注册表不应登记 knight_charge');

            // 继续整组右移 3 次：wingUp 2→5，另两人 0→3；第 4 次因 wingUp 到上限且非成员 → 整组拒绝
            for (let i = 0; i < 3; i++) { r = await moveGroup(m3, a.members); assert(r.ok, `转向后第 ${i + 1} 次右移应成功：` + q({ code: r.code })); }
            assert(q(movesOf(g, a.members)) === q([5, 3, 3]), '计步应为 [wingUp 5, wingDown 3, core 3]：' + q(movesOf(g, a.members)));
            const before = positions(a.members);
            r = await moveGroup(m3, a.members);
            assert(!r.ok && r.code === 'illegal_move', '转向过的 wingUp 到上限且非成员 → 整组第 4 次应拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([5, 3, 3]), '拒绝后不得位移/计步');
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '不得消耗额外次数');
            // 最终位置 (9,13)(11,13)(10,14)：补放敌人到“若是合法 right 矢型则应命中”的射线上 → 仍无攻击范围
            place(g, 'civilian', 9, 15, 2, 'left');
            place(g, 'civilian', 10, 15, 2, 'left');
            place(g, 'civilian', 11, 15, 2, 'left');
            assert(g.knightApprenticeManager.getAttackRange(a.wingUp).length === 0, 'wingUp 不应有矢型攻击范围（敌人已放在本应射程内）');
            assert(a.members.every(p => g.knightApprenticeManager.autoAttack(p) === false), '转向过的伪矢型不得按矢型自动攻击');
            return '被挡转向(up)记 firstDir/非成员并扣 AP；朝向已正确的被挡移动零副作用；原地转向 down→right 后仍 invalid/0 登记，且 wingUp 上限拖累整组';
        } finally { m3.dispose(); }
    });

    /* ═══════════════ T14 单步逐个移动（affiliation 兜底） ═══════════════ */
    await check('T14 单步逐个移动：3 人逐个右移 5 轮（affiliation 兜底）→ 第 6 轮逐个三人均可 +1；左/上仍拒；退队横移者不可', async () => {
        /* (a) 3 学徒矢型：逐个右移 5 轮（每轮 wingUp→wingDown→core），第 6 轮仍逐个右移 */
        const m = newMatch(20);
        try {
            const g = m.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            const order = [a.wingUp, a.wingDown, a.core];
            for (let round = 1; round <= 5; round++) {
                for (const p of order) {
                    const r = await moveOne(m, p, 0, 1);
                    assert(r.ok, `第 ${round} 轮单步右移应成功：` + q({ code: r.code, err: r.error }));
                }
                assert(q(movesOf(g, a.members)) === q([round, round, round]), `第 ${round} 轮后计步应各 ${round}：` + q(movesOf(g, a.members)));
                assert(arrowValid(g, a.members), `第 ${round} 轮后阵型应完整恢复为合法矢型`);
                assert(q(allMember(g, a.members)) === q([true, true, true]), `第 ${round} 轮后 allMovesAsMember 应仍全 true（affiliation 兜底）：` + q(allMember(g, a.members)));
                assert(q(bonusFlags(g, a.members)) === q([false, false, false]), `第 ${round} 轮不应消耗额外次数`);
            }
            assert(near(energy(g), 19), '5 轮共 3 次首移（各 1/3）→ AP 20→19，实际 ' + fmt(energy(g)));
            assert(g.knightApprenticeManager.arrowAffiliatedDir.size === 3 && a.members.every(p => g.knightApprenticeManager.arrowAffiliatedDir.get(p.id) === 'right'),
                'affiliation 应记给 3 名成员且方向 right：' + q(Array.from(g.knightApprenticeManager.arrowAffiliatedDir.entries())));

            // 到上限 5 后：左/上（非亲和方向）逐个/批量都拒，零副作用
            const before = positions(a.members);
            let r = await moveOne(m, a.wingUp, 0, -1);
            assert(!r.ok && r.code === 'illegal_move', '到上限后单步左移应被拒：' + q({ ok: r.ok, code: r.code }));
            r = await moveOne(m, a.wingUp, -1, 0);
            assert(!r.ok && r.code === 'illegal_move', '到上限后单步上移应被拒：' + q({ ok: r.ok, code: r.code }));
            r = await moveGroup(m, a.members, 0, -1);
            assert(!r.ok && r.code === 'illegal_move', '到上限后整组左移应被拒：' + q({ ok: r.ok, code: r.code }));
            r = await moveGroup(m, a.members, -1, 0);
            assert(!r.ok && r.code === 'illegal_move', '到上限后整组上移应被拒：' + q({ ok: r.ok, code: r.code }));
            assert(q(positions(a.members)) === q(before) && q(movesOf(g, a.members)) === q([5, 5, 5]), '左/上拒绝后不得位移/计步');
            assert(q(bonusFlags(g, a.members)) === q([false, false, false]), '左/上拒绝不得消耗额外次数');

            // 第 6 轮：逐个右移 —— 第一个/后续成员均因 affiliation 可 +1（即使移动前几何瞬时不全）
            for (const p of order) {
                r = await moveOne(m, p, 0, 1);
                assert(r.ok, `第 6 轮 ${p.id} 单步右移应获额外 +1 成功（affiliation 兜底）：` + q({ ok: r.ok, code: r.code, err: r.error }));
            }
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]), '第 6 轮逐个后三人计步应各 6：' + q(movesOf(g, a.members)));
            assert(q(bonusFlags(g, a.members)) === q([true, true, true]), '第 6 轮逐个后三人 bonus 均应消耗：' + q(bonusFlags(g, a.members)));
            assert(arrowValid(g, a.members), '第 6 轮逐个完成后阵型应再次完整恢复');
            assert(near(energy(g), 19), '额外移动不扣 AP，实际 ' + fmt(energy(g)));

            // 第 7 轮：额外次数已用 → 逐个/批量均拒
            r = await moveOne(m, a.wingUp, 0, 1);
            assert(!r.ok && r.code === 'illegal_move', '第 7 轮单步应被拒（bonus 已用）');
            r = await moveGroup(m, a.members);
            assert(!r.ok && r.code === 'illegal_move', '第 7 轮整组应被拒（bonus 已用）');
            assert(q(movesOf(g, a.members)) === q([6, 6, 6]) && near(energy(g), 19), '第 7 轮拒绝后不得计步/扣 AP');
        } finally { m.dispose(); }

        /* (b) 反例：affiliation 已建立后，成员退队横移 → 其 allMoves=false 不再恢复，到上限不可 +1 */
        const m2 = newMatch(20);
        try {
            const g = m2.game;
            const a = putArrow(g, 10, 10, { coreType: 'knight_apprentice', wingTypes: ['knight_apprentice', 'knight_apprentice'] });
            snapshotAP(g);
            // wingUp 先合法右移：建立 affiliation=right（给全体，包括尚未移动的 wingDown）
            let r = await moveOne(m2, a.wingUp, 0, 1);
            assert(r.ok && allMember(g, [a.wingUp])[0] === true, 'wingUp 合法成员右移应记 allMoves=true');
            assert(a.members.every(p => g.knightApprenticeManager.arrowAffiliatedDir.get(p.id) === 'right'), 'affiliation=right 应预置给全体成员');

            // wingDown 横移 down（非亲和方向）→ 退队/横移，allMoves=false（之后不再恢复）
            r = await moveOne(m2, a.wingDown, 1, 0);
            assert(r.ok, 'wingDown 横移 down 应成功（学徒无锁）：' + q({ code: r.code }));
            assert(allMember(g, [a.wingDown])[0] === false, 'wingDown 横移后 allMoves 应为 false');
            assert(firstDirs(g, [a.wingDown])[0] === 'down', 'wingDown firstMoveDir 应记 down');

            // 让 wingDown 继续移动到达上限 5（右移 4 次会用上 affiliation 方向，但 allMoves 已 false 不会恢复）
            for (let i = 0; i < 4; i++) {
                r = await moveOne(m2, a.wingDown, 0, 1);
                assert(r.ok, `wingDown 横移后右移第 ${i + 1} 次应成功（未到上限）：` + q({ code: r.code }));
            }
            assert(g.movementManager.getPieceMoves(a.wingDown.id) === 5, 'wingDown 应到基础上限 5');
            assert(allMember(g, [a.wingDown])[0] === false, 'wingDown 的 allMoves 应保持 false（横移后不再恢复）');
            assert(!arrowValid(g, a.members), 'wingDown 首移 down → 整组不得成为合法矢型成员');
            assert(arrowRegistry(g).length === 0, '注册表不应登记 knight_charge');

            // 到上限后 wingDown 右移（即使方向==affiliation right）不获 +1：allMoves=false
            const before = [a.wingDown.row, a.wingDown.col, a.wingDown.direction];
            r = await moveOne(m2, a.wingDown, 0, 1);
            assert(!r.ok && r.code === 'illegal_move', '退队横移者到上限后沿亲和方向也不得获 +1：' + q({ ok: r.ok, code: r.code }));
            assert(q([a.wingDown.row, a.wingDown.col, a.wingDown.direction]) === q(before) && g.movementManager.getPieceMoves(a.wingDown.id) === 5, '拒绝后不得位移/计步');
            assert(!g.knightApprenticeManager.wedgeFormationBonusUsed.has(a.wingDown.id), '不得消耗额外次数');
            return '(a) 3 人逐个右移 5 轮（affiliation）→ 第 6 轮逐个三人均 +1/第 7 轮拒/左上都拒；(b) 横移退队者 allMoves=false 不复原，到上限不获 +1';
        } finally { m2.dispose(); }
    });

    /* ═══════════════ T15 回合开始三人朝向各异：仍成阵/可攻击/按阵型方向；5 步→第 6 步 +1 ═══════════════ */
    await check('T15 回合开始三人朝向各异（down/left/up-left）：仍成阵、攻击/指示器按阵型方向；整组沿阵型方向 5 步→第 6 步 +1', async () => {
        const m = newMatch(20);
        try {
            const g = m.game;
            // right 矢型：眼 (10,10)，翼 (9,10)/(11,10)，核心 (10,11)；三人朝向各异（含斜向核心）
            const wingUp = place(g, 'knight_apprentice', 9, 10, 1, 'down');
            const wingDown = place(g, 'knight_apprentice', 11, 10, 1, 'left');
            const core = place(g, 'knight', 10, 11, 1, 'up-left');
            const members = [wingUp, wingDown, core];
            // 每人阵型方向（right）正前方放一个敌人，验证“未移动即可按阵型方向攻击”
            const eUp = place(g, 'civilian', 9, 13, 2, 'left');
            const eCore = place(g, 'civilian', 10, 13, 2, 'left');
            const eDown = place(g, 'civilian', 11, 13, 2, 'left');
            for (const e of [eUp, eCore, eDown]) { e.health = 90; e.maxHealth = 90; }
            snapshotAP(g);

            assert(arrowValid(g, members), '回合开始三人朝向各异仍应被 isInReverseWedgeFormation 认可');
            const regs = arrowRegistry(g);
            assert(regs.length === 1 && regs[0].direction === 'right' && regs[0].memberIds.length === 3, '注册表应登记 1 个 right 3 人矢型：' + q(regs.map(f => [f.direction, f.memberIds.length])));
            assert(members.every(p => near(g.movementManager.getActionPointCost(p), 1 / 3)), '回合开始朝向各异的合法矢型 AP 成本应各 1/3：' + q(members.map(p => g.movementManager.getActionPointCost(p))));

            // 未移动时：攻击范围按阵型方向 right（不是自身朝向）
            assert(g.knightApprenticeManager.getAttackRange(wingUp).some(t => t.row === 9 && t.col === 13), 'wingUp 朝 down 仍应按阵型方向 right 覆盖 (9,13)');
            assert(g.knightApprenticeManager.getAttackRange(wingDown).some(t => t.row === 11 && t.col === 13), 'wingDown 朝 left 仍应按阵型方向 right 覆盖 (11,13)');
            assert(g.knightManager.getAttackRange(core).some(t => t.row === 10 && t.col === 13), 'core 朝斜向 up-left 仍应按阵型方向 right 覆盖 (10,13)');
            // 指示器方向按阵型方向
            const origCone = g.knightManager.showConeIndicators;
            let coneDir = null;
            g.knightManager.showConeIndicators = (piece, direction) => { coneDir = direction; return 1; };
            g.knightManager.showAttackIndicators(core);
            g.knightManager.showConeIndicators = origCone;
            assert(coneDir === 'right', '斜向 core 的指示器方向应为阵型方向 right，实际 ' + coneDir);
            const origCone2 = g.knightApprenticeManager.showConeIndicators;
            let coneDir2 = null;
            g.knightApprenticeManager.showConeIndicators = (piece, direction) => { coneDir2 = direction; return 1; };
            g.knightApprenticeManager.showAttackIndicators(wingUp);
            g.knightApprenticeManager.showConeIndicators = origCone2;
            assert(coneDir2 === 'right', 'wingUp 的指示器方向应为阵型方向 right，实际 ' + coneDir2);

            // 首移沿阵型方向 right：三人均可作为成员移动（facing 不匹配不再是障碍），并触发按阵型方向的自动攻击
            let r = await moveGroup(m, members);
            assert(r.ok, '朝向各异的合法矢型整组右移首步应成功：' + q({ code: r.code, err: r.error }));
            assert(q(firstDirs(g, members)) === q(['right', 'right', 'right']), '首移后 firstMoveDir 应均为 right：' + q(firstDirs(g, members)));
            assert(q(allMember(g, members)) === q([true, true, true]), '首移后 allMovesAsMember 应均为 true：' + q(allMember(g, members)));
            assert(arrowValid(g, members) && arrowRegistry(g).length === 1, '首移右后仍是合法矢型成员/登记');
            assert(near(energy(g), 19), '整组首移 3×(1/3)=1 AP（20→19），实际 ' + energy(g));
            // 首移后自动攻击按阵型方向命中：wingUp/wingDown 各 5；core 正面 5 + 两翼各 5
            assert(eUp.health === 80 && eCore.health === 85 && eDown.health === 80, `首移自动攻击应按阵型方向命中：上=${eUp.health} 中=${eCore.health} 下=${eDown.health}（期望 80/85/80）`);
            // 清掉已受击的靶子，避免挡住后续整组右移的落点
            for (const e of [eUp, eCore, eDown]) { e.isDead = true; g.grid[e.row][e.col] = null; }

            // 继续沿阵型方向 right 前进到基础上限 5；第 6 步获得额外 +1 并消耗
            for (let i = 2; i <= 5; i++) {
                r = await moveGroup(m, members);
                assert(r.ok, `沿阵型方向第 ${i} 步应成功：` + q({ code: r.code, err: r.error }));
                assert(movesOf(g, members).every(n => n === i), `第 ${i} 步后计步应各 ${i}：` + q(movesOf(g, members)));
                assert(arrowValid(g, members), `第 ${i} 步后仍应为合法矢型成员`);
            }
            assert(q(movesOf(g, members)) === q([5, 5, 5]), '应到基础上限 5：' + q(movesOf(g, members)));
            assert(q(bonusFlags(g, members)) === q([false, false, false]), '第 6 步前不应消耗额外次数');
            r = await moveGroup(m, members);
            assert(r.ok, '回合开始朝向各异的矢型：第 6 步应获额外 +1 成功：' + q({ code: r.code, err: r.error }));
            assert(q(movesOf(g, members)) === q([6, 6, 6]), '第 6 步后计步应各 6：' + q(movesOf(g, members)));
            assert(q(bonusFlags(g, members)) === q([true, true, true]), '第 6 步后应消耗额外次数：' + q(bonusFlags(g, members)));
            r = await moveGroup(m, members);
            assert(!r.ok && r.code === 'illegal_move', '第 7 步应被拒 illegal_move：' + q({ ok: r.ok, code: r.code }));
            return '朝向 down/left/up-left 的 right 矢型：回合开始即合法/AP 1/3；攻击与指示器均按阵型方向 right（首移自动攻击 80/85/80）；5 步→第 6 步 +1→第 7 步拒';
        } finally { m.dispose(); }
    });

    console.log('\n' + '─'.repeat(84));
    console.log(`「矢形阵」2026-12-22 新规则专项回归结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed > 0 ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
