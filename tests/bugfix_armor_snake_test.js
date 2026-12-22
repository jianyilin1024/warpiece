#!/usr/bin/env node
/**
 * bugfix_armor_snake_test.js — 破甲锥手「一字长蛇阵·横行」规则测试（2026-12-22）
 *
 * 规则来源：用户 2026-12-22 晚《修正版阵型对应》
 *   - 破甲锥手 2 个及以上连续相邻（同玩家、同高度、非水、单格）成一字长蛇阵，不限旧 3~5 上限；
 *   - 2026-12-22 澄清：攻击范围是单独的——只有首尾两名成员各有攻击范围，中间成员没有：
 *     横向=最左成员→左侧外格、最右成员→右侧外格；纵向=最上成员→上方外格、最下成员→下方外格；
 *     越界端忽略（该端点范围为空）；2 人蛇左右成员各只打本端；
 *   - 横/纵多条破甲锥长蛇交叉/共用时都成阵：成员范围=各条蛇分配给自己（端点）的端格并集；
 *     在某条蛇中间则该蛇不贡献；中间成员无范围；
 *   - 主游戏通过共享规则层 opt-in（armorSnakeSpecial）启用；RTS 不传标志、保持旧长蛇 3~5 / 无攻击范围；
 *   - 非全破甲锥线（含 2 破甲锥+1 其他）仍只按旧通用长蛇 3~5 规则，无破甲锥特殊攻击。
 *
 * 覆盖：
 *   A. 规则层 FormationRules：opt-in / 未 opt-in / 水与高度 / RTS 真实引擎
 *   B. 主游戏注册表 + ArmorDestroyerManager：2 横/纵、3/5/6 长线、反例、交叉/共用端点、越界端、指示器/
 *      handleAttackKey/usedThisTurn/6 伤害+破甲穿透、非长蛇旧左右侧击；只有首尾各有本端范围，中间无
 *   C. AP 回合快照（2→1/2、3→1/3、6→1/6）、存读档/续玩后保持、旧长蛇 id 回退
 *   D. 在线权威 AuthoritativeMatch：2 人蛇各只打本端 accepted / 另一端与非端格拒绝 / 方向无关 /
 *      6 人蛇中间成员不可攻击、首尾各打本端 / 同成员每回合一次
 *
 * 用法：node tests/bugfix_armor_snake_test.js
 */
'use strict';

const { AuthoritativeMatch } = require('../server/engine/match');
const { Game } = require('../rts/engine.js');
const H = require('./headless_smoke');
const { sandbox } = H.boot();
const gv = name => H.globalValue(sandbox, name);

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const detail = await fn();
        passed++;
        console.log(`  OK    ${name}${detail ? ' — ' + detail : ''}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name} — ${err && err.message ? err.message : err}`);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function near(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }
function rcKey(r, c) { return `${r},${c}`; }
function cellKeys(cells) { return (cells || []).map(c => rcKey(c.row, c.col)).sort(); }
function expectCells(actual, expected, label) {
    const a = cellKeys(actual), e = expected.map(([r, c]) => rcKey(r, c)).sort();
    assert(q(a) === q(e), `${label}: 期望 ${q(e)}，实际 ${q(a)}`);
}

function newMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    return m;
}
function place(m, type, row, col, player = 1, extra = {}) {
    const g = m.game;
    assert(g.placePiece(row, col, player, type), `placePiece ${type}@(${row},${col}) 失败`);
    const piece = g.grid[row][col];
    Object.assign(piece, extra);
    return piece;
}
function setEnemyHp(piece, hp = 90) { piece.health = hp; piece.maxHealth = hp; return piece; }
function refresh(m) { m.game.formationManager.refreshRegistry(); }
function snakes(m) { return m.game.formationManager.getFormations().filter(f => f.kind === 'snake'); }
function snapshotAP(g) {
    g.playerManager.currentPlayerId = 1;
    g.turnManager.roundNumber = 1;
    g.detectFormationStatusForActionPoints();
}
function clearMarks(g) {
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) {
        const p = g.grid[r][c];
        if (!p) continue;
        p.formations = new Map();
        p.formationStatus = false;
    }
}

/** 规则层纯棋盘：不依赖主游戏管理器 */
function buildRuleBoard(specs, opts = {}) {
    const width = opts.width || 10, height = opts.height || 10;
    const grid = Array.from({ length: height }, () => Array(width).fill(null));
    const units = [];
    for (const s of specs) {
        const u = {
            id: `${s.type}_${s.player}_${s.row}_${s.col}`,
            type: s.type, player: s.player, row: s.row, col: s.col,
            height: s.height || 0, direction: s.direction || 'right', isDead: false
        };
        grid[s.row][s.col] = u;
        units.push(u);
    }
    const water = new Set((opts.water || []).map(([r, c]) => rcKey(r, c)));
    const api = {
        width, height,
        units: () => units.filter(u => !u.isDead),
        get: (r, c) => (r >= 0 && r < height && c >= 0 && c < width ? grid[r][c] : null),
        alive: u => !!u && !u.isDead,
        type: u => u && u.type,
        player: u => u && u.player,
        row: u => u && u.row,
        col: u => u && u.col,
        dir: u => u && u.direction,
        heightOf: u => (u && u.height) || 0,
        isWater: (r, c) => water.has(rcKey(r, c)),
        isHexagram: () => false
    };
    if (opts.armorSnakeSpecial !== undefined) api.armorSnakeSpecial = opts.armorSnakeSpecial;
    return api;
}
function candsByCells(cands, positions) {
    const target = positions.map(([r, c]) => rcKey(r, c)).sort().join('|');
    return cands.filter(c => c.cells.map(x => rcKey(x.row, x.col)).sort().join('|') === target);
}
/** 破甲锥长蛇：成员 i 按“只有首尾各有本端外侧格”应得的范围（中间成员 []；越界端忽略） */
function armorMemberExpected(positions, i, direction, width = 10, height = 10) {
    const sorted = positions.slice().sort((a, b) => direction === 'horizontal'
        ? a[1] - b[1] || a[0] - b[0]
        : a[0] - b[0] || a[1] - b[1]);
    const pos = positions[i];
    const isFirst = pos[0] === sorted[0][0] && pos[1] === sorted[0][1];
    const isLast = pos[0] === sorted[sorted.length - 1][0] && pos[1] === sorted[sorted.length - 1][1];
    if (!isFirst && !isLast) return [];
    const cell = isFirst
        ? (direction === 'horizontal' ? [pos[0], pos[1] - 1] : [pos[0] - 1, pos[1]])
        : (direction === 'horizontal' ? [pos[0], pos[1] + 1] : [pos[0] + 1, pos[1]]);
    return (cell[0] >= 0 && cell[0] < height && cell[1] >= 0 && cell[1] < width) ? [cell] : [];
}

(async () => {
    console.log('\n破甲锥手「一字长蛇阵·横行」测试\n' + '='.repeat(52));

    /* ═══════════════ A. 共享规则层 / RTS ═══════════════ */

    await check('A1 规则层 opt-in：2/6 横、2 纵全破甲锥成阵；attackCells=两端，仅首尾各本端、中间无范围；1/2 弓/混合线不特殊', async () => {
        const FormationRules = gv('FormationRules');
        const armorRow2 = [[1, 1], [1, 2]];
        const armorRow6 = [[3, 0], [3, 1], [3, 2], [3, 3], [3, 4], [3, 5]];
        const armorCol2 = [[1, 8], [2, 8]];
        const armorSep2 = [[9, 6], [9, 7]];
        const specs = [
            ...armorRow2.map(([row, col]) => ({ type: 'armor_destroyer', player: 1, row, col })),
            ...armorRow6.map(([row, col]) => ({ type: 'armor_destroyer', player: 1, row, col })),
            ...armorCol2.map(([row, col]) => ({ type: 'armor_destroyer', player: 1, row, col })),
            ...armorSep2.map(([row, col]) => ({ type: 'armor_destroyer', player: 1, row, col })),
            { type: 'armor_destroyer', player: 1, row: 6, col: 1 },                                  // 单个
            { type: 'archer', player: 1, row: 6, col: 3 }, { type: 'archer', player: 1, row: 6, col: 4 }, // 2 弓
            { type: 'armor_destroyer', player: 1, row: 8, col: 1 },                                  // 混合 3 连
            { type: 'armor_destroyer', player: 1, row: 8, col: 2 },
            { type: 'archer', player: 1, row: 8, col: 3 }
        ];
        const cands = FormationRules.detectAllCandidates(buildRuleBoard(specs, { armorSnakeSpecial: true }));
        const armorCands = cands.filter(c => c.armorSnake);
        assert(armorCands.length === 5, `armorSnake 候选应为 5（2横/6横/2纵/独立2横/混合线2人段），实际 ${armorCands.length}：${q(cands.map(c => c.kind + ':' + c.cells.map(x => rcKey(x.row, x.col))))}`);

        const checkArmor = (positions, expectedEnds, label, expectedDirection) => {
            const list = candsByCells(cands, positions);
            assert(list.length === 1, `${label}: 应恰好 1 个候选，实际 ${list.length}`);
            const f = list[0];
            assert(f.kind === 'snake' && f.armorSnake === true && f.attackMode === 'unit', `${label}: kind/armorSnake/attackMode 不对：${q({ kind: f.kind, armorSnake: f.armorSnake, attackMode: f.attackMode })}`);
            assert(f.direction === expectedDirection, `${label}: direction 应为 ${expectedDirection}，实际 ${f.direction}`);
            assert(f.unitRangeMode === 'replace' && f.rangeSwitch && f.rangeSwitch.mode === 'replace', `${label}: 应切换成员攻击范围`);
            expectCells(f.attackCells, expectedEnds, `${label} attackCells`);
            assert(f.formationAttackCells.length === 0, `${label}: 应为单位归属而非阵型归属`);
            for (let i = 0; i < positions.length; i++) {
                const pos = positions[i];
                const id = `armor_destroyer_1_${pos[0]}_${pos[1]}`;
                const ranges = f.unitAttackRanges[id];
                assert(Array.isArray(ranges), `${label}: ${id} 缺少 unitAttackRanges`);
                expectCells(ranges, armorMemberExpected(positions, i, expectedDirection), `${label} ${id} 成员范围`);
            }
            return f;
        };
        checkArmor(armorRow2, [[1, 0], [1, 3]], '2 人横蛇', 'horizontal');
        const f6 = checkArmor(armorRow6, [[3, 6]], '6 人横蛇（左端越界）', 'horizontal');
        assert(f6.links.length === 1 && f6.links[0].from.row === 3 && f6.links[0].from.col === 5 && f6.links[0].to.col === 6, '6 人横蛇越界左端不应有 links：' + q(f6.links));
        checkArmor(armorCol2, [[0, 8], [3, 8]], '2 人纵蛇', 'vertical');
        const fSep = checkArmor(armorSep2, [[9, 5], [9, 8]], '独立 2 人横蛇', 'horizontal');
        assert(fSep.links.length === 2 && fSep.links.every(l => l.fromKind === 'unit' && l.toKind === 'attack'), '2 人横蛇 links 应有 2 条 unit→attack：' + q(fSep.links));

        // 混合线 [破甲锥, 破甲锥, 弓]：旧通用 3 人蛇（none）仍存在，同时破甲锥 2 人子段独立成 armorSnake（有端格）
        const mixedArmor = checkArmor([[8, 1], [8, 2]], [[8, 0], [8, 3]], '混合线破甲锥子段', 'horizontal');
        assert(mixedArmor.memberIds.length === 2, '混合线破甲锥段应为 2 人');
        const mixed = candsByCells(cands, [[8, 1], [8, 2], [8, 3]]);
        assert(mixed.length === 1 && mixed[0].kind === 'snake' && !mixed[0].armorSnake, '2 破甲锥+1 弓应为旧通用长蛇且非 armorSnake：' + q(mixed.map(c => ({ k: c.kind, a: c.armorSnake }))));
        assert(mixed[0].attackMode === 'none' && mixed[0].attackCells.length === 0 && Object.keys(mixed[0].unitAttackRanges).length === 0, '混合 3 连不应有任何攻击范围');
        // 1 个破甲锥 / 2 弓不成阵
        assert(candsByCells(cands, [[6, 1]]).length === 0, '单个破甲锥不应成阵');
        assert(candsByCells(cands, [[6, 3], [6, 4]]).length === 0, '2 弓不应成阵');
        // 独占模式（RTS 用）：5 个候选入选；混合线上通用 3 人蛇按 id 排序先占成员 → 与其重叠的 armor 2 人段被跳过，
        // 其余 4 个独立破甲锥段仍带 unit 攻击归属（主游戏注册表走 detectAllCandidates，两者并存，不受此限）
        const selected = FormationRules.detectAll(buildRuleBoard(specs, { armorSnakeSpecial: true }));
        assert(selected.length === 5, `detectAll 应得 5 个阵型，实际 ${selected.length}`);
        assert(selected.filter(c => c.armorSnake && c.attackMode === 'unit').length === 4, 'detectAll 中 4 个独立破甲锥段应带 unit 攻击归属：' + q(selected.map(c => ({ a: c.armorSnake, m: c.attackMode, n: c.memberIds.length }))));
        assert(selected.some(c => !c.armorSnake && c.attackMode === 'none' && c.memberIds.length === 3), '独占模式下重叠的通用 3 人蛇应占位且无攻击范围');
        return 'opt-in：2横/6横(左端越界)/2纵/独立2横/混合线2人段；attackCells=两端、成员仅首尾各本端；混合3连仍有通用none；1/2弓不成阵';
    });

    await check('A2 规则层未 opt-in（RTS 旧规则）：2/6 破甲锥不成阵，3 破甲锥仅旧通用长蛇且无攻击', async () => {
        const FormationRules = gv('FormationRules');
        const armor3 = [[5, 1], [5, 2], [5, 3]];
        const specs = [
            { type: 'armor_destroyer', player: 1, row: 1, col: 1 }, { type: 'armor_destroyer', player: 1, row: 1, col: 2 },
            ...[0, 1, 2, 3, 4, 5].map(c => ({ type: 'armor_destroyer', player: 1, row: 3, col: c })),
            ...armor3.map(([row, col]) => ({ type: 'armor_destroyer', player: 1, row, col })),
            { type: 'archer', player: 1, row: 6, col: 3 }, { type: 'archer', player: 1, row: 6, col: 4 },
            { type: 'armor_destroyer', player: 1, row: 8, col: 1 }, { type: 'armor_destroyer', player: 1, row: 8, col: 2 }, { type: 'archer', player: 1, row: 8, col: 3 }
        ];
        const cands = FormationRules.detectAllCandidates(buildRuleBoard(specs, { armorSnakeSpecial: false }));
        assert(cands.every(c => !c.armorSnake), '未 opt-in 不应产生 armorSnake 标记');
        const snakes = cands.filter(c => c.kind === 'snake');
        assert(snakes.length === 2, `未 opt-in 只应有 3 破甲锥与混合 3 连两条旧长蛇，实际 ${snakes.length}：${q(snakes.map(s => s.cells))}`);
        assert(snakes.every(s => s.attackMode === 'none' && s.attackCells.length === 0 && Object.keys(s.unitAttackRanges).length === 0), '未 opt-in 的长蛇应全部无攻击范围');
        assert(candsByCells(cands, [[5, 1], [5, 2], [5, 3]]).length === 1, '未 opt-in 时 3 破甲锥应仍按旧通用长蛇成阵');
        assert(candsByCells(cands, [[1, 1], [1, 2]]).length === 0, '未 opt-in 时 2 破甲锥不应成阵');
        assert(candsByCells(cands, [[3, 0], [3, 1], [3, 2], [3, 3], [3, 4], [3, 5]]).length === 0, '未 opt-in 时 6 破甲锥不应成阵');
        return '未 opt-in：2/6 不成阵；3 破甲锥+混合 3 连=旧通用 snake（none）';
    });

    await check('A3 规则层：破甲锥蛇要求同高度、非水；3 人含 1 格水不回落通用长蛇；真实 RTS 引擎不启用新规则', async () => {
        const FormationRules = gv('FormationRules');
        const specs = [
            { type: 'armor_destroyer', player: 1, row: 1, col: 1 }, { type: 'armor_destroyer', player: 1, row: 1, col: 2, height: 1 },
            { type: 'armor_destroyer', player: 1, row: 3, col: 1 }, { type: 'armor_destroyer', player: 1, row: 3, col: 2 },
            ...[1, 2, 3].map(c => ({ type: 'armor_destroyer', player: 1, row: 5, col: c })),
            ...[1, 2, 3].map(c => ({ type: 'armor_destroyer', player: 1, row: 7, col: c, height: c === 3 ? 1 : 0 })),
            { type: 'armor_destroyer', player: 1, row: 9, col: 1 }, { type: 'armor_destroyer', player: 1, row: 9, col: 2 }
        ];
        const api = buildRuleBoard(specs, { armorSnakeSpecial: true, water: [[3, 2], [5, 2]] });
        const cands = FormationRules.detectAllCandidates(api);
        // 高度不一致（行1）、水（行3 含右格、行5 中间格）、行7 高度不一致 → 均不成阵
        assert(candsByCells(cands, [[1, 1], [1, 2]]).length === 0, '高度不同的 2 破甲锥不应成阵');
        assert(candsByCells(cands, [[3, 1], [3, 2]]).length === 0, '水中 2 破甲锥不应成阵');
        assert(candsByCells(cands, [[5, 1], [5, 2], [5, 3]]).length === 0, '3 破甲锥中一格为水不应成阵（也不应回落通用长蛇）');
        assert(candsByCells(cands, [[7, 1], [7, 2], [7, 3]]).length === 0, '3 破甲锥高度不一致不应成阵');
        const ok = candsByCells(cands, [[9, 1], [9, 2]]);
        assert(ok.length === 1 && ok[0].armorSnake === true, '正常 2 破甲锥对照组应成阵');
        assert(cands.length === 1, `仅应有 1 个候选（对照组），实际 ${cands.length}：${q(cands.map(c => c.cells))}`);

        // 真实 RTS 引擎：2/6 不成阵；3 仅旧通用 line（无攻击范围）
        const rts = new Game({ seed: 7 });
        rts.units = [];
        rts.formations = new Map();
        rts._occGrid = null;
        rts._occUnit = new Map();
        rts._terrainH.fill(0);
        rts._terrainType.fill(0);
        const spawn = (r, c) => { const u = rts._spawn(1, 'armor_destroyer', r, c); assert(u, `RTS _spawn (${r},${c}) 失败`); };
        for (const c of [10, 11]) spawn(10, c);
        for (const c of [5, 6, 7, 8, 9, 10]) spawn(14, c);
        for (const c of [6, 7, 8]) spawn(18, c);
        rts.updateFormations();
        const descs = (rts._formationDescriptors || []).filter(d => d.kind === 'snake');
        assert(descs.length === 1, `RTS 只应识别 1 条长蛇（3 人），实际 ${descs.length}：${q(descs.map(d => d.memberIds.length))}`);
        assert(descs[0].memberIds.length === 3 && descs[0].attackMode === 'none' && !descs[0].armorSnake, 'RTS 的 3 人破甲锥长蛇应为旧通用 none 蛇：' + q({ n: descs[0].memberIds.length, am: descs[0].attackMode, a: descs[0].armorSnake }));
        assert(descs[0].attackCells.length === 0 && Object.keys(descs[0].unitAttackRanges || {}).length === 0, 'RTS 长蛇不应有攻击范围');
        const lines = [...rts.formations.values()].filter(f => f.kind === 'line');
        assert(lines.length === 1 && lines[0].memberIds.length === 2 && lines[0].memberIds.concat(lines[0].leaderId).length === 3, 'RTS 实际成阵应只有 1 条 3 人 line：' + q(lines.map(l => ({ leader: l.leaderId, members: l.memberIds }))));
        return '高度/水/3 人含水不成阵；RTS 真实引擎仅 3 人旧 line、2/6 不成阵、无攻击范围';
    });

    await check('A4 规则层破甲锥段边界：只沿同玩家 armor_destroyer 连续段；非 armor/其他玩家邻居两端断开；[友军弓+6armor] 成 6 人段', async () => {
        const FormationRules = gv('FormationRules');
        const specs = [
            // 行1：[友军弓, armor, armor, 友军弓] → 通用 4 人 + armor 2 人（端格=两侧友军弓格）
            { type: 'archer', player: 1, row: 1, col: 0 },
            { type: 'armor_destroyer', player: 1, row: 1, col: 1 }, { type: 'armor_destroyer', player: 1, row: 1, col: 2 },
            { type: 'archer', player: 1, row: 1, col: 3 },
            // 行3：[友军弓, armor, armor] → 通用 3 人 + armor 2 人
            { type: 'archer', player: 1, row: 3, col: 1 },
            { type: 'armor_destroyer', player: 1, row: 3, col: 2 }, { type: 'armor_destroyer', player: 1, row: 3, col: 3 },
            // 行5：[友军弓 + 6 armor] → 整段 7 人不成通用蛇；armor 段 6 人成阵（端格=左友军弓格与右外侧格）
            { type: 'archer', player: 1, row: 5, col: 0 },
            ...[1, 2, 3, 4, 5, 6].map(c => ({ type: 'armor_destroyer', player: 1, row: 5, col: c })),
            // 行7：[P2 armor, P1 armor, P1 armor, P2 armor] → 不同玩家即断：只有 P1 中间 2 人段成阵
            { type: 'armor_destroyer', player: 2, row: 7, col: 1 },
            { type: 'armor_destroyer', player: 1, row: 7, col: 2 }, { type: 'armor_destroyer', player: 1, row: 7, col: 3 },
            { type: 'armor_destroyer', player: 2, row: 7, col: 4 },
            // 行9：[P1 armor x2][P2 armor x2] → 各自 2 人段都成阵（互为边界）
            { type: 'armor_destroyer', player: 1, row: 9, col: 1 }, { type: 'armor_destroyer', player: 1, row: 9, col: 2 },
            { type: 'armor_destroyer', player: 2, row: 9, col: 3 }, { type: 'armor_destroyer', player: 2, row: 9, col: 4 }
        ];
        const cands = FormationRules.detectAllCandidates(buildRuleBoard(specs, { armorSnakeSpecial: true }));
        const armorCands = cands.filter(c => c.armorSnake);
        const genericCands = cands.filter(c => c.kind === 'snake' && !c.armorSnake);
        assert(armorCands.length === 6, `应检出 6 个破甲锥段（行1/3/5/7/9P1/9P2），实际 ${armorCands.length}：${q(armorCands.map(c => c.cells))}`);
        assert(genericCands.length === 2, `只应剩行1 通用4 与行3 通用3 两个通用蛇，实际 ${genericCands.length}：${q(genericCands.map(c => c.cells))}`);
        assert(cands.length === 8, `总候选应为 8，实际 ${cands.length}`);

        const expectArmor = (positions, ends, expectedPlayer, label) => {
            const list = candsByCells(cands, positions).filter(c => c.armorSnake);
            assert(list.length === 1, `${label}: 应恰好 1 个 armorSnake，实际 ${list.length}`);
            const f = list[0];
            assert(f.player === expectedPlayer && f.attackMode === 'unit' && f.armorSnake === true, `${label}: player/attackMode 不对`);
            expectCells(f.attackCells, ends, `${label} 端格`);
            for (let i = 0; i < positions.length; i++) {
                const [r, c] = positions[i];
                const id = `armor_destroyer_${expectedPlayer}_${r}_${c}`;
                assert(f.memberIds.includes(id), `${label}: 成员应只含 P${expectedPlayer} 的 (${r},${c})，实际 ${q(f.memberIds)}`);
                expectCells(f.unitAttackRanges[id], armorMemberExpected(positions, i, f.direction), `${label} 成员 (${r},${c}) 范围`);
            }
            return f;
        };
        expectArmor([[1, 1], [1, 2]], [[1, 0], [1, 3]], 1, '行1 夹在友军弓之间的 2 人段');
        expectArmor([[3, 2], [3, 3]], [[3, 1], [3, 4]], 1, '行3 [弓,armor,armor] 的 2 人段');
        expectArmor([[5, 1], [5, 2], [5, 3], [5, 4], [5, 5], [5, 6]], [[5, 0], [5, 7]], 1, '行5 友军弓+6armor 的 6 人段');
        const f7 = expectArmor([[7, 2], [7, 3]], [[7, 1], [7, 4]], 1, '行7 玩家边界中间的 P1 2 人段');
        assert(f7.memberIds.sort().join(',') === 'armor_destroyer_1_7_2,armor_destroyer_1_7_3', '行7 P1 段不得包含两侧 P2 破甲锥：' + q(f7.memberIds));
        expectArmor([[9, 1], [9, 2]], [[9, 0], [9, 3]], 1, '行9 P1 2 人段');
        const f92 = expectArmor([[9, 3], [9, 4]], [[9, 2], [9, 5]], 2, '行9 P2 2 人段');
        assert(f92.memberIds.sort().join(',') === 'armor_destroyer_2_9_3,armor_destroyer_2_9_4', '行9 P2 段成员应为 P2 两人：' + q(f92.memberIds));

        // 通用蛇仍按整段同玩家 3~5 人（含两侧友军弓），且无攻击范围
        const g1 = candsByCells(cands, [[1, 0], [1, 1], [1, 2], [1, 3]]);
        assert(g1.length === 1 && g1[0].kind === 'snake' && !g1[0].armorSnake && g1[0].attackMode === 'none' && g1[0].attackCells.length === 0, '行1 通用 4 人蛇不对：' + q(g1.map(c => ({ a: c.armorSnake, m: c.attackMode }))));
        const g3 = candsByCells(cands, [[3, 1], [3, 2], [3, 3]]);
        assert(g3.length === 1 && g3[0].kind === 'snake' && !g3[0].armorSnake && g3[0].attackMode === 'none' && g3[0].attackCells.length === 0, '行3 通用 3 人蛇不对：' + q(g3.map(c => ({ a: c.armorSnake, m: c.attackMode }))));
        return 'armor 段：行1 2/行3 2/行5 6/行7 P1 2/行9 P1 2+P2 2（6 个）；通用：行1 4 + 行3 3（2 个）；非 armor 与玩家边界均正确断开';
    });

    /* ═══════════════ B. 主游戏注册表 + 管理器 ═══════════════ */

    await check('B1 主游戏 2 人横/纵蛇：注册表 armorSnake+两端端格，每名成员只打自己那端；目标只取敌方存活', async () => {
        const m = newMatch();
        try {
            const g = m.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            const h1 = place(m, 'armor_destroyer', 6, 8);
            const h2 = place(m, 'armor_destroyer', 6, 9);
            const v1 = place(m, 'armor_destroyer', 10, 15);
            const v2 = place(m, 'armor_destroyer', 11, 15);
            refresh(m);
            const all = snakes(m);
            assert(all.length === 2 && all.every(f => f.armorSnake === true), `应检出 2 条 armorSnake，实际 ${all.length}：${q(all.map(f => ({ n: f.memberIds.length, a: f.armorSnake, d: f.direction })))}`);
            const fH = fm.getFormationsForPiece(h1.id).find(f => f.kind === 'snake' && f.direction === 'horizontal');
            const fV = fm.getFormationsForPiece(v1.id).find(f => f.kind === 'snake' && f.direction === 'vertical');
            assert(fH && fV, '应分别找到横向/纵向 Formation');
            assert(fH.memberIds.length === 2 && fH.attackMode === 'unit' && fH.unitRangeMode === 'replace' && fH.rangeSwitch.mode === 'replace', '横蛇归属/范围切换元数据不对：' + q({ n: fH.memberIds.length, am: fH.attackMode, urm: fH.unitRangeMode, rs: fH.rangeSwitch && fH.rangeSwitch.mode }));
            assert(fH.formationAttackCells.length === 0 && fH.formationAttackRange.length === 0, '破甲锥蛇应为单位归属（无阵型攻击格）');
            expectCells(fH.attackCells, [[6, 7], [6, 10]], '2 人横蛇 attackCells');
            expectCells(fV.attackCells, [[9, 15], [12, 15]], '2 人纵蛇 attackCells');
            // 2 人横蛇：左端 h1 只打左外格 (6,7)；右端 h2 只打右外格 (6,10)
            expectCells(fH.unitAttackRanges[String(h1.id)], [[6, 7]], '横蛇左端 h1 unitAttackRanges');
            expectCells(fm.getMemberAttackRanges(h1), [[6, 7]], '横蛇左端 h1 getMemberAttackRanges');
            expectCells(fH.unitAttackRanges[String(h2.id)], [[6, 10]], '横蛇右端 h2 unitAttackRanges');
            expectCells(fm.getMemberAttackRanges(h2), [[6, 10]], '横蛇右端 h2 getMemberAttackRanges');
            // 2 人纵蛇：上端 v1 只打上外格 (9,15)；下端 v2 只打下外格 (12,15)
            expectCells(fV.unitAttackRanges[String(v1.id)], [[9, 15]], '纵蛇上端 v1 unitAttackRanges');
            expectCells(fm.getMemberAttackRanges(v1), [[9, 15]], '纵蛇上端 v1 getMemberAttackRanges');
            expectCells(fV.unitAttackRanges[String(v2.id)], [[12, 15]], '纵蛇下端 v2 unitAttackRanges');
            expectCells(fm.getMemberAttackRanges(v2), [[12, 15]], '纵蛇下端 v2 getMemberAttackRanges');
            const linkPairs = fH.links.map(l => `${l.from.row},${l.from.col}>${l.to.row},${l.to.col}`).sort();
            assert(q(linkPairs) === q(['6,8>6,7', '6,9>6,10']), '横蛇 links 应为左端→左外、右端→右外：' + q(linkPairs));
            const opts = fm.getAttackOptionsForPiece(h1);
            assert(opts.length === 1 && opts[0].kind === 'snake' && opts[0].formationOwned === false, 'getAttackOptionsForPiece 应给出单位归属的蛇选项：' + q(opts));
            expectCells(opts[0].cells, [[6, 7]], 'getAttackOptionsForPiece 横蛇左端仅左外格');
            const opts2 = fm.getAttackOptionsForPiece(h2);
            assert(opts2.length === 1 && opts2[0].formationOwned === false, 'getAttackOptionsForPiece 横蛇右端应给出单位归属选项');
            expectCells(opts2[0].cells, [[6, 10]], 'getAttackOptionsForPiece 横蛇右端仅右外格');
            assert(fm.getUnityFormationUnitCount(h1) === 2 && fm.getUnityFormationUnitCount(v2) === 2, '2 人蛇人数应为 2');

            // 方向无关：8 个方向逐一验证（含斜向）
            const dirs = ['up', 'up-right', 'right', 'down-right', 'down', 'down-left', 'left', 'up-left'];
            for (const dir of dirs) {
                h1.direction = dir; h2.direction = dir; v1.direction = dir; v2.direction = dir;
                expectCells(mgr.getAttackPositions(h1), [[6, 7]], `横蛇左端方向=${dir} getAttackPositions`);
                expectCells(mgr.getAttackPositions(h2), [[6, 10]], `横蛇右端方向=${dir} getAttackPositions`);
                expectCells(mgr.getAttackPositions(v1), [[9, 15]], `纵蛇上端方向=${dir} getAttackPositions`);
                expectCells(mgr.getAttackPositions(v2), [[12, 15]], `纵蛇下端方向=${dir} getAttackPositions`);
            }
            h1.direction = 'up-left'; h2.direction = 'down-right'; v1.direction = 'left'; v2.direction = 'up';

            // 目标只取敌方存活：端格为空 → []；两端放敌人 → 返回两端敌方（用弓手做靶，避免靶子自己成民夫阵）
            assert(mgr.getAttackTargets(h1).length === 0, '端格为空时不应有目标');
            const eL = setEnemyHp(place(m, 'archer', 6, 7, 2));
            const eR = setEnemyHp(place(m, 'archer', 6, 10, 2));
            refresh(m);
            const targets = mgr.getAttackTargets(h1);
            expectCells(targets, [[6, 7]], 'getAttackTargets 横蛇左端只取左外格');
            assert(targets.every(t => t.piece && t.piece.player === 2 && !t.piece.isDead), '目标应只含敌方存活单位');
            assert(targets.some(t => t.piece === eL) && !targets.some(t => t.piece === eR), 'h1 目标应只指向左端敌人，不含右端');
            expectCells(mgr.getAttackTargets(h2), [[6, 10]], 'getAttackTargets 横蛇右端只取右外格');
            assert(mgr.getAttackTargets(h2).some(t => t.piece === eR) && !mgr.getAttackTargets(h2).some(t => t.piece === eL), 'h2 目标应只指向右端敌人');
            return '2 横/2 纵 armorSnake；attackCells=两端，成员各只打本端（h1→(6,7)、h2→(6,10)）；8 方向一致；links 正确；目标只取本端敌人';
        } finally { m.dispose(); }
    });

    await check('B2 主游戏 3/5/6 人横蛇：整条成阵不截断，attackCells=最外侧两端；仅首尾各有本端，中间成员无范围', async () => {
        const m = newMatch();
        try {
            const g = m.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            const specs = [
                { n: 3, row: 3, c0: 4, ends: [[3, 3], [3, 7]] },
                { n: 5, row: 7, c0: 2, ends: [[7, 1], [7, 7]] },
                { n: 6, row: 11, c0: 3, ends: [[11, 2], [11, 9]] }
            ];
            const groups = [];
            for (const s of specs) {
                const ps = [];
                for (let i = 0; i < s.n; i++) ps.push(place(m, 'armor_destroyer', s.row, s.c0 + i, 1, { direction: ['up-left', 'down-right', 'left', 'right'][i % 4] }));
                groups.push({ ...s, pieces: ps });
            }
            refresh(m);
            const all = snakes(m);
            assert(all.length === 3, `应检出 3/5/6 三条蛇，实际 ${all.length}：${q(all.map(f => ({ n: f.memberIds.length, d: f.direction })))}`);
            for (const grp of groups) {
                const list = all.filter(f => f.memberIds.length === grp.n);
                assert(list.length === 1 && list[0].armorSnake === true && list[0].direction === 'horizontal', `${grp.n} 人蛇应恰好 1 条 horizontal armorSnake`);
                const f = list[0];
                expectCells(f.attackCells, grp.ends, `${grp.n} 人蛇 attackCells`);
                for (let i = 0; i < grp.pieces.length; i++) {
                    const p = grp.pieces[i];
                    const want = i === 0 ? [grp.ends[0]] : (i === grp.pieces.length - 1 ? [grp.ends[1]] : []);
                    expectCells(f.unitAttackRanges[String(p.id)], want, `${grp.n} 人蛇 ${p.id} unitAttackRanges`);
                    expectCells(fm.getMemberAttackRanges(p), want, `${grp.n} 人蛇 ${p.id} getMemberAttackRanges`);
                    expectCells(mgr.getAttackPositions(p), want, `${grp.n} 人蛇 ${p.id} getAttackPositions`);
                    assert(fm.getUnityFormationUnitCount(p) === grp.n, `${grp.n} 人蛇成员人数应为 ${grp.n}，实际 ${fm.getUnityFormationUnitCount(p)}`);
                }
            }
            // checkSnakeFormations 标记：清空后重标，6 人蛇成员应得到整条 6 位置标记（不截断）
            clearMarks(g);
            fm.checkSnakeFormations(1, true);
            for (const grp of groups) {
                for (const p of grp.pieces) {
                    const keys = [...p.formations.keys()];
                    assert(keys.length === 1 && keys[0].startsWith('snake_horizontal-'), `${grp.n} 人蛇成员应有 1 个 horizontal 标记，实际 ${q(keys)}`);
                    const posCount = keys[0].split('-').length - 1;
                    assert(posCount === grp.n, `${grp.n} 人蛇标记应含 ${grp.n} 个位置，实际 ${posCount}：${keys[0]}`);
                    assert(p.formationStatus === true, `${grp.n} 人蛇成员 formationStatus 应为 true`);
                }
            }
            const six = groups[2].pieces[0];
            assert(fm.getUnityFormationUnitCountFromFormations(six.formations) === 6, '6 人蛇旧标记 id 回退解析应为 6');
            // 补一个 7 人蛇验证真正无上限（另起一局，避免 3/5/6 三组占满单位上限 18）
            const m7 = newMatch();
            try {
                for (let i = 0; i < 7; i++) place(m7, 'armor_destroyer', 18, 2 + i);
                refresh(m7);
                const seven = snakes(m7).filter(f => f.memberIds.length === 7);
                assert(seven.length === 1 && seven[0].armorSnake === true, '7 人全破甲锥连续线也应成阵（无上限）');
                expectCells(seven[0].attackCells, [[18, 1], [18, 9]], '7 人蛇端格');
                expectCells(m7.game.armorDestroyerManager.getAttackPositions(m7.game.grid[18][2]), [[18, 1]], '7 人蛇左端成员范围');
                expectCells(m7.game.armorDestroyerManager.getAttackPositions(m7.game.grid[18][5]), [], '7 人蛇中间成员无范围');
                expectCells(m7.game.armorDestroyerManager.getAttackPositions(m7.game.grid[18][8]), [[18, 9]], '7 人蛇右端成员范围');
            } finally { m7.dispose(); }
            return '3/5/6 人（另 7 人）均整条成阵；attackCells=最外侧两端；首端只打左端、尾端只打右端、中间无范围；6 人标记 6 位置/#6';
        } finally { m.dispose(); }
    });

    await check('B3 破甲锥段独立成阵（审计场景）：[弓,破甲锥,破甲锥] 通用3+armor2 并存；[友军弓+6破甲锥] 6 人段；目标/标记/AP 与注册表一致', async () => {
        const m = newMatch();
        try {
            const g = m.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            // 行3：[友军弓, 破甲锥, 破甲锥] → 通用 3 人蛇 + 破甲锥 2 人段并存
            const leadArcher = place(m, 'archer', 3, 2, 1, { direction: 'right' });
            const subA = place(m, 'armor_destroyer', 3, 3, 1, { direction: 'up-left' });
            const subB = place(m, 'armor_destroyer', 3, 4, 1, { direction: 'down-right' });
            // 行7：[友军弓 + 6 破甲锥] → 整段 7 人不成通用蛇；6 个破甲锥独立成 6 人段
            const frontArcher = place(m, 'archer', 7, 2, 1);
            const six = [];
            for (let c = 3; c <= 8; c++) six.push(place(m, 'armor_destroyer', 7, c, 1, { direction: 'right' }));
            // 行11：单个破甲锥、2 弓（对照组，不应成阵）
            const lone = place(m, 'armor_destroyer', 11, 6, 1, { direction: 'right' });
            place(m, 'archer', 11, 10, 1);
            place(m, 'archer', 11, 11, 1);
            refresh(m);

            const all = snakes(m);
            assert(all.length === 3, `应检出 3 条蛇（行3 通用3 + 行3 armor2、行7 armor6），实际 ${all.length}：${q(all.map(f => ({ n: f.memberIds.length, a: f.armorSnake, d: f.direction, cells: f.cells })))}`);
            const generic3 = all.find(f => !f.armorSnake && f.direction === 'horizontal' && f.memberIds.length === 3 && f.cells.every(c => c.row === 3));
            const armor2 = all.find(f => f.armorSnake && f.direction === 'horizontal' && f.memberIds.length === 2);
            const armor6 = all.find(f => f.armorSnake && f.direction === 'horizontal' && f.memberIds.length === 6);
            assert(generic3 && generic3.attackMode === 'none', '行3 混合线应保留旧通用 3 人蛇（attackMode=none）');
            assert(generic3.memberIds.includes(String(leadArcher.id)) && generic3.memberIds.includes(String(subA.id)) && generic3.memberIds.includes(String(subB.id)), '行3 通用 3 人蛇成员应含弓手与两名破甲锥');
            expectCells(generic3.attackCells, [], '通用 3 人蛇无攻击格');
            assert(armor2 && armor2.attackMode === 'unit', '行3 破甲锥 2 人子段应成 armorSnake（unit）');
            assert(armor2.memberIds.sort().join(',') === [String(subA.id), String(subB.id)].sort().join(','), '行3 armor2 成员应只含两名破甲锥（不含弓手）：' + q(armor2.memberIds));
            assert(armor6 && armor6.attackMode === 'unit', '行7 友军弓+6 破甲锥应成 6 人 armorSnake');
            assert(armor6.memberIds.sort().join(',') === six.map(p => String(p.id)).sort().join(','), '行7 armor6 成员应只含 6 名破甲锥（不含友军弓）：' + q(armor6.memberIds));

            // 端格：armor 段两端外侧格（行3 左端=友军弓所在格 (3,2)、右端 (3,5)；行7 左端=友军弓格 (7,2)、右端 (7,9)）
            expectCells(armor2.attackCells, [[3, 2], [3, 5]], '行3 armor2 attackCells');
            expectCells(armor6.attackCells, [[7, 2], [7, 9]], '行7 armor6 attackCells');
            // 2 人段：左端 subA 只打左外格 (3,2)；右端 subB 只打右外格 (3,5)
            expectCells(armor2.unitAttackRanges[String(subA.id)], [[3, 2]], '行3 armor2 左端 subA 成员范围');
            expectCells(fm.getMemberAttackRanges(subA), [[3, 2]], '行3 armor2 左端 subA getMemberAttackRanges');
            expectCells(mgr.getAttackPositions(subA), [[3, 2]], '行3 armor2 左端 subA getAttackPositions');
            expectCells(armor2.unitAttackRanges[String(subB.id)], [[3, 5]], '行3 armor2 右端 subB 成员范围');
            expectCells(fm.getMemberAttackRanges(subB), [[3, 5]], '行3 armor2 右端 subB getMemberAttackRanges');
            expectCells(mgr.getAttackPositions(subB), [[3, 5]], '行3 armor2 右端 subB getAttackPositions');
            // 6 人段：仅 six[0]→(7,2)、six[5]→(7,9)；中间 4 人无范围
            for (let i = 0; i < six.length; i++) {
                const p = six[i];
                const want = i === 0 ? [[7, 2]] : (i === six.length - 1 ? [[7, 9]] : []);
                expectCells(armor6.unitAttackRanges[String(p.id)], want, `行7 armor6 ${p.id} 成员范围`);
                expectCells(fm.getMemberAttackRanges(p), want, `行7 armor6 ${p.id} getMemberAttackRanges`);
                expectCells(mgr.getAttackPositions(p), want, `行7 armor6 ${p.id} getAttackPositions`);
            }
            expectCells(mgr.getAttackPositions(leadArcher), [], '弓手不是破甲锥→不参与破甲锥蛇范围');
            assert(!all.some(f => f.cells.some(c => c.row === 11)), '行11 单个破甲锥/2 弓不应成阵');
            expectCells(mgr.getAttackPositions(lone), [[10, 6], [12, 6]], '单个破甲锥仍走旧两翼范围');

            // 目标只取敌方：行3 左端是友军弓 → 过滤；右端放敌人 → 只有右端 subB 能命中且不伤友军弓
            assert(mgr.getAttackTargets(subA).length === 0, '端格无敌人时目标应为空（友军弓不算目标）');
            const e3 = setEnemyHp(place(m, 'archer', 3, 5, 2));
            const e7 = setEnemyHp(place(m, 'archer', 7, 9, 2));
            refresh(m);
            expectCells(mgr.getAttackTargets(subA), [], '行3 左端 subA 只打左端友军弓 → 目标为空');
            expectCells(mgr.getAttackTargets(subB), [[3, 5]], '行3 右端 subB 目标只取右端敌人');
            const archerHp0 = leadArcher.health;
            assert(mgr.handleAttackKey([subA]) === false, '行3 左端 subA 本端无敌人 → 攻击不执行');
            assert(mgr.handleAttackKey([subB]) === true, '行3 右端 subB 攻击应执行');
            assert(e3.health === 84, '行3 右端敌人应 90→84（6 伤害），实际 ' + e3.health);
            assert(leadArcher.health === archerHp0, '行3 友军弓在端格内不应受伤：' + q({ before: archerHp0, after: leadArcher.health }));
            const frontHp0 = frontArcher.health;
            const midSix = six[3];   // 6 人段中间成员
            expectCells(mgr.getAttackTargets(midSix), [], '行7 6 人段中间成员无目标（无攻击范围）');
            assert(mgr.handleAttackKey([midSix]) === false, '行7 armor6 中间成员不能攻击');
            assert(e7.health === 90, '行7 中间成员攻击被拒后右端敌人不应掉血，实际 ' + e7.health);
            assert(mgr.handleAttackKey([six[5]]) === true, '行7 右端 six[5] 攻击应执行');
            assert(e7.health === 84, '行7 右端敌人应 90→84（6 伤害），实际 ' + e7.health);
            assert(frontArcher.health === frontHp0, '行7 友军弓在端格内不应受伤');
            assert(mgr.getAttackTargets(six[5]).length === 1 && mgr.getAttackTargets(six[5])[0].piece === e7, '行7 armor6 右端 six[5] 目标应只含右端敌人（左端友军弓被过滤）');
            expectCells(mgr.getAttackTargets(six[0]), [], '行7 左端 six[0] 只打左端友军弓 → 目标为空');

            // 标记：清空后重标——行3 破甲锥同时有通用 3 人标记 + armor 2 人标记；弓手只有通用 3 人；行7 破甲锥只有 6 人 armor 标记，友军弓无标记
            clearMarks(g);
            fm.checkSnakeFormations(1, true);
            const subMarks = [...subA.formations.keys()].sort();
            assert(subMarks.length === 2 && subMarks.some(k => k.split('-').length - 1 === 3) && subMarks.some(k => k.split('-').length - 1 === 2), '行3 破甲锥应有通用 3 人 + armor 2 人两个标记：' + q(subMarks));
            const archerMarks = [...leadArcher.formations.keys()];
            assert(archerMarks.length === 1 && archerMarks[0].split('-').length - 1 === 3, '行3 友军弓应只有通用 3 人标记：' + q(archerMarks));
            assert([...frontArcher.formations.keys()].length === 0, '行7 友军弓不应有任何长蛇标记：' + q([...frontArcher.formations.keys()]));
            const sixMarks = [...six[0].formations.keys()];
            assert(sixMarks.length === 1 && sixMarks[0].split('-').length - 1 === 6, '行7 破甲锥应只有 6 人 armor 标记：' + q(sixMarks));

            // AP 快照：行3 破甲锥同时属于通用3(#3) + armor2(#2) → 取最大 3 → 1/3；弓手 1/3；行7 6 人段 → 1/6，友军弓不在任何阵型 → 1
            snapshotAP(g);
            assert(near(g.movementManager.getActionPointCost(subA), 1 / 3), '行3 破甲锥成本应按最大候选 3 → 1/3，实际 ' + g.movementManager.getActionPointCost(subA));
            assert(subA.turnStartFormations.size === 2 && [...subA.turnStartFormations.keys()].every(k => /^cand:.+#[23]$/.test(k)), '行3 破甲锥快照应含 #3 与 #2：' + q([...subA.turnStartFormations.keys()]));
            assert(near(g.movementManager.getActionPointCost(leadArcher), 1 / 3), '行3 弓手成本应为 1/3，实际 ' + g.movementManager.getActionPointCost(leadArcher));
            assert(near(g.movementManager.getActionPointCost(midSix), 1 / 6), '行7 破甲锥成本应为 1/6，实际 ' + g.movementManager.getActionPointCost(midSix));
            assert([...midSix.turnStartFormations.keys()].every(k => /^cand:.+#6$/.test(k)) && midSix.turnStartFormations.size === 1, '行7 破甲锥快照应只带 #6：' + q([...midSix.turnStartFormations.keys()]));
            assert(frontArcher.turnStartFormationStatus === false && near(g.movementManager.getActionPointCost(frontArcher), 1), '行7 友军弓不在阵型→1 AP，实际 ' + g.movementManager.getActionPointCost(frontArcher));
            return '混线：通用3+armor2 并存、仅端点各自打本端、中间无范围/不能攻击、友军端格不受伤；友军+6armor→armor6 且弓不在蛇/AP=1；标记/AP 与注册表一致';
        } finally { m.dispose(); }
    });

    await check('B4 主游戏十字交叉 5 破甲锥：横/纵两条 3 人蛇都成阵；中心为两条蛇的中间成员→无范围；四端成员各只打本端；共用端点并集另测', async () => {
        const m = newMatch();
        try {
            const g = m.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            const center = place(m, 'armor_destroyer', 10, 10, 1, { direction: 'up-left' });
            const left = place(m, 'armor_destroyer', 10, 9, 1, { direction: 'right' });
            const right = place(m, 'armor_destroyer', 10, 11, 1, { direction: 'down' });
            const top = place(m, 'armor_destroyer', 9, 10, 1, { direction: 'left' });
            const bottom = place(m, 'armor_destroyer', 11, 10, 1, { direction: 'up-right' });
            refresh(m);
            const all = snakes(m);
            assert(all.length === 2 && all.every(f => f.armorSnake === true), `交叉应检出横/纵两条 armorSnake，实际 ${all.length}：${q(all.map(f => ({ d: f.direction, n: f.memberIds.length })))}`);
            const fH = all.find(f => f.direction === 'horizontal'), fV = all.find(f => f.direction === 'vertical');
            assert(fH && fV && fH.memberIds.length === 3 && fV.memberIds.length === 3, '两条都应为 3 人蛇');
            assert(fH.memberIds.includes(String(center.id)) && fV.memberIds.includes(String(center.id)), '中心应同时属于两条蛇');
            expectCells(fH.attackCells, [[10, 8], [10, 12]], '横蛇端格');
            expectCells(fV.attackCells, [[8, 10], [12, 10]], '纵蛇端格');
            // 2026-12-22 澄清：中心在横/纵两条蛇里都是“中间成员”→ 该两条蛇都不给它范围 → 无范围、无攻击选项
            expectCells(mgr.getAttackPositions(center), [], '交叉中心（两条蛇的中间成员）getAttackPositions 应为空');
            expectCells(fm.getMemberAttackRanges(center), [], '交叉中心 getMemberAttackRanges 应为空');
            assert(fm.getAttackOptionsForPiece(center).length === 0, '交叉中心（非端点）不应有阵型攻击选项：' + q(fm.getAttackOptionsForPiece(center)));
            // 四端成员各自只打本端
            expectCells(mgr.getAttackPositions(left), [[10, 8]], '左端成员仅左外格');
            expectCells(mgr.getAttackPositions(right), [[10, 12]], '右端成员仅右外格');
            expectCells(mgr.getAttackPositions(top), [[8, 10]], '上端成员仅上外格');
            expectCells(mgr.getAttackPositions(bottom), [[12, 10]], '下端成员仅下外格');
            // 在四个端格放敌人：中心无法攻击；每个端点只命中自己那端的敌人
            const eL = setEnemyHp(place(m, 'archer', 10, 8, 2));
            const eR = setEnemyHp(place(m, 'archer', 10, 12, 2));
            const eT = setEnemyHp(place(m, 'archer', 8, 10, 2));
            const eB = setEnemyHp(place(m, 'archer', 12, 10, 2));
            refresh(m);
            assert(mgr.handleAttackKey([center]) === false, '交叉中心无范围，不能攻击');
            assert(eL.health === 90 && eR.health === 90 && eT.health === 90 && eB.health === 90, '中心攻击被拒后四端敌人不应掉血');
            assert(mgr.handleAttackKey([left]) === true, '左端成员攻击应执行');
            assert(eL.health === 84 && eR.health === 90 && eT.health === 90 && eB.health === 90, '左端只应命中左外格敌人：' + q([eL.health, eR.health, eT.health, eB.health]));

            // checkSnakeFormations 标记：清空后重标，中心同时拥有横向+纵向两条 3 人标记
            clearMarks(g);
            fm.checkSnakeFormations(1, true);
            const centerKeys = [...center.formations.keys()].sort();
            assert(centerKeys.length === 2, `中心应有 2 条长蛇标记（横+纵），实际 ${q(centerKeys)}`);
            const hKey = centerKeys.find(k => k.startsWith('snake_horizontal-')), vKey = centerKeys.find(k => k.startsWith('snake_vertical-'));
            assert(hKey && vKey, '中心标记应同时含 horizontal 与 vertical：' + q(centerKeys));
            assert(hKey.split('-').length - 1 === 3 && vKey.split('-').length - 1 === 3, '横/纵标记都应含 3 个位置：' + q(centerKeys));
            assert([...left.formations.keys()].length === 1 && [...left.formations.keys()][0].startsWith('snake_horizontal-'), '左端只应标横蛇');
            assert([...top.formations.keys()].length === 1 && [...top.formations.keys()][0].startsWith('snake_vertical-'), '上端只应标纵蛇');

            // AP 快照：中心属于两条 3 人候选蛇 → 取最大 3 → 1/3，快照保存 2 条 #3
            snapshotAP(g);
            assert(near(g.movementManager.getActionPointCost(center), 1 / 3), '交叉中心首次移动应为 1/3 AP，实际 ' + g.movementManager.getActionPointCost(center));
            assert(center.turnStartFormations.size === 2 && [...center.turnStartFormations.keys()].every(k => /^cand:.+#3$/.test(k)), '交叉中心回合开始快照应为 2 条 #3：' + q([...center.turnStartFormations.keys()]));
            assert(fm.getUnityFormationUnitCountFromFormations(center.turnStartFormations) === 3, '交叉中心快照最大人数应为 3');
            return '横/纵 3 人蛇并发；中心为中间成员→无范围/无选项/不能攻击；四端各只打本端；标记 2 条；AP 快照 2×#3 → 1/3';
        } finally { m.dispose(); }

        // 共用端点（L 形两条 2 人蛇）：A 同时是横蛇左端与纵蛇上端 → 范围=两条蛇各自分给它的端格并集；
        // B/C 只各拿自己那 1 格；其他成员不共享。
        const m2 = newMatch();
        try {
            const g = m2.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            const A = place(m2, 'armor_destroyer', 12, 10, 1, { direction: 'up-left' });
            const B = place(m2, 'armor_destroyer', 12, 11, 1, { direction: 'left' });
            const C = place(m2, 'armor_destroyer', 13, 10, 1, { direction: 'down' });
            refresh(m2);
            const all = snakes(m2);
            assert(all.length === 2 && all.every(f => f.armorSnake === true), 'L 形应检出横/纵两条 armorSnake，实际 ' + all.length);
            const fH = all.find(f => f.direction === 'horizontal'), fV = all.find(f => f.direction === 'vertical');
            assert(fH && fV && fH.memberIds.length === 2 && fV.memberIds.length === 2, 'L 形应为两条 2 人蛇');
            expectCells(fH.attackCells, [[12, 9], [12, 12]], 'L 横蛇 attackCells');
            expectCells(fV.attackCells, [[11, 10], [14, 10]], 'L 纵蛇 attackCells');
            // A 是两条蛇的端点：并集 = 左外格 (12,9) + 上外格 (11,10)
            expectCells(mgr.getAttackPositions(A), [[12, 9], [11, 10]], '共用端点 A getAttackPositions 并集');
            expectCells(fm.getMemberAttackRanges(A), [[12, 9], [11, 10]], '共用端点 A getMemberAttackRanges 并集');
            const aOpts = fm.getAttackOptionsForPiece(A);
            assert(aOpts.length === 2 && aOpts.every(o => o.cells.length === 1), '共用端点 A 应有两个阵型选项、各 1 格：' + q(aOpts));
            assert(q(aOpts.map(o => rcKey(o.cells[0].row, o.cells[0].col)).sort()) === q(['11,10', '12,9']), 'A 两选项应分别为 (11,10)/(12,9)：' + q(aOpts));
            // B/C 只各拿自己那 1 格，不共享 A 的并集
            expectCells(mgr.getAttackPositions(B), [[12, 12]], 'B 只打横蛇右外格');
            expectCells(mgr.getAttackPositions(C), [[14, 10]], 'C 只打纵蛇下外格');
            expectCells(fm.getMemberAttackRanges(B), [[12, 12]], 'B 注册表范围');
            expectCells(fm.getMemberAttackRanges(C), [[14, 10]], 'C 注册表范围');
            // A 攻击同时命中两条蛇分给它的两个端格敌人
            const e1 = setEnemyHp(place(m2, 'archer', 12, 9, 2));
            const e2 = setEnemyHp(place(m2, 'archer', 11, 10, 2));
            refresh(m2);
            assert(mgr.handleAttackKey([A]) === true, '共用端点 A 攻击应执行');
            assert(e1.health === 84 && e2.health === 84, 'A 应同时命中 (12,9)/(11,10) 两个端格敌人：' + q([e1.health, e2.health]));
            return 'L 形共用端点：A=横左端∪纵上端=(12,9)/(11,10)；B/C 各仅本端 1 格；A 一次攻击双端命中';
        } finally { m2.dispose(); }
    });

    await check('B5 越界端格忽略：贴近棋盘边界的 2 人横/纵蛇只返回界内端格', async () => {
        const m = newMatch();
        try {
            const g = m.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            // 上边界：横蛇 (0,0)-(0,1) 左端越界；纵蛇 (0,5)-(1,5) 上端越界
            const hLeft1 = place(m, 'armor_destroyer', 0, 0), hLeft2 = place(m, 'armor_destroyer', 0, 1);
            const vTop1 = place(m, 'armor_destroyer', 0, 5), vTop2 = place(m, 'armor_destroyer', 1, 5);
            // 右上角（50 列棋盘最右列 49）：横蛇 (0,48)-(0,49) 右端越界；纵蛇 (0,45)-(1,45) 上端越界
            const hRight1 = place(m, 'armor_destroyer', 0, 48), hRight2 = place(m, 'armor_destroyer', 0, 49);
            const vTop3 = place(m, 'armor_destroyer', 0, 45), vTop4 = place(m, 'armor_destroyer', 1, 45);
            refresh(m);
            const all = snakes(m);
            assert(all.length === 4 && all.every(f => f.armorSnake === true), `应有 4 条边界 armorSnake，实际 ${all.length}：${q(all.map(f => ({ d: f.direction, c: f.cells })))}`);
            // 越界端点的成员范围为空；另一端成员只拿自己那 1 格（2026-12-22 澄清）
            expectCells(mgr.getAttackPositions(hLeft1), [], '左上横蛇左端越界→左端成员无范围');
            expectCells(mgr.getAttackPositions(hLeft2), [[0, 2]], '左上横蛇右端成员仅右外格');
            expectCells(mgr.getAttackPositions(hRight1), [[0, 47]], '右上横蛇左端成员仅左外格');
            expectCells(mgr.getAttackPositions(hRight2), [], '右上横蛇右端越界→右端成员无范围');
            expectCells(mgr.getAttackPositions(vTop1), [], '上边界纵蛇上端越界→上端成员无范围');
            expectCells(mgr.getAttackPositions(vTop2), [[2, 5]], '上边界纵蛇下端成员仅下外格');
            expectCells(mgr.getAttackPositions(vTop3), [], '右上纵蛇上端越界→上端成员无范围');
            expectCells(mgr.getAttackPositions(vTop4), [[2, 45]], '右上纵蛇下端成员仅下外格');
            expectCells(fm.getMemberAttackRanges(hLeft1), [], '左上横蛇左端越界→注册表范围为空');
            expectCells(fm.getMemberAttackRanges(hLeft2), [[0, 2]], '左上横蛇右端注册表范围仅界内端格');
            expectCells(fm.getMemberAttackRanges(vTop1), [], '上边界纵蛇上端越界→注册表范围为空');
            expectCells(fm.getMemberAttackRanges(vTop2), [[2, 5]], '上边界纵蛇下端注册表范围仅界内端格');
            const fHl = fm.getFormationsForPiece(hLeft1.id).find(f => f.direction === 'horizontal');
            assert(fHl && fHl.links.length === 1 && fHl.links[0].from.col === 1 && fHl.links[0].to.row === 0 && fHl.links[0].to.col === 2, '越界端不应出现在 links，且应只保留界内端：' + q(fHl && fHl.links));
            expectCells(fHl.attackCells, [[0, 2]], '左上横蛇注册表 attackCells');
            const fHr = fm.getFormationsForPiece(hRight1.id).find(f => f.direction === 'horizontal');
            assert(fHr && fHr.attackCells.length === 1, '右上横蛇注册表应仅保留界内左端 1 格：' + q(fHr && fHr.attackCells));
            expectCells(fHr.attackCells, [[0, 47]], '右上横蛇注册表 attackCells');
            assert(fHr.links.length === 1 && fHr.links[0].from.col === 48 && fHr.links[0].to.col === 47, '右上横蛇越界右端不应进 links：' + q(fHr.links));
            assert(vTop2 && hRight2 && vTop4, '其余成员应已放置');
            return '4 条边界蛇：左/上/右越界端均被忽略；越界端点成员无范围，另一端成员仅拿界内本端 1 格；links/attackCells 保留界内端';
        } finally { m.dispose(); }
    });

    await check('B6 handleAttackKey/showAttackIndicators：每成员只打自己那端、每回合一次；6 基础伤害+破甲穿透生效', async () => {
        const m = newMatch();
        try {
            const g = m.game, mgr = g.armorDestroyerManager;
            const a = place(m, 'armor_destroyer', 10, 10, 1, { direction: 'up-left' });   // 左端 → (10,9)
            const b = place(m, 'armor_destroyer', 10, 11, 1, { direction: 'down-right' }); // 右端 → (10,12)
            const left = setEnemyHp(place(m, 'archer', 10, 9, 2));
            const right = setEnemyHp(place(m, 'spearman', 10, 12, 2));
            refresh(m);
            assert(right.armor && right.armor.value === 3 && right.armor.durability === 8, '前置：长矛兵护甲应为 3/8，实际 ' + q(right.armor));

            // showAttackIndicators：a 只贡献左端 1 格、b 只贡献右端 1 格 → 共 2 输入格 + armor-destroyer 样式
            const origShowRange = mgr.showRangeCells;
            let captured = null;
            mgr.showRangeCells = (cells, spec) => {
                captured = { cells: cells.map(c => ({ row: c.row, col: c.col })), spec };
                return cells.length;
            };
            let indicatorCount;
            try { indicatorCount = mgr.showAttackIndicators([a, b]); }
            finally { mgr.showRangeCells = origShowRange; }
            assert(captured && indicatorCount > 0, 'showAttackIndicators 应调用 showRangeCells 且有格子');
            const uniqueIndicators = [...new Map(captured.cells.map(c => [rcKey(c.row, c.col), c])).values()];
            expectCells(uniqueIndicators, [[10, 9], [10, 12]], 'showAttackIndicators 指示格');
            assert(captured.cells.length === 2, 'showAttackIndicators 应汇总两名成员各 1 格（共 2 输入格），实际 ' + captured.cells.length);
            assert(captured.spec && captured.spec.mode === 'absolute' && /armor-destroyer-attack/.test(captured.spec.className || ''), 'showAttackIndicators 样式/mode 不对：' + q(captured.spec));

            // 仅 a 攻击：a 是左端 → 只命中左端；右端（护甲 3）不受影响
            assert(mgr.handleAttackKey([a]) === true, 'handleAttackKey([a]) 应成功');
            assert(left.health === 84, `左端无甲目标应 90→84（6 伤害），实际 ${left.health}`);
            assert(right.health === 90 && right.armor.durability === 8, `a 只打左端，右端不应掉血/掉甲：hp=${right.health} dur=${right.armor.durability}`);
            assert(mgr.usedThisTurn.has(a.id) && !mgr.usedThisTurn.has(b.id), '只有已行动的 a 应进入 usedThisTurn');
            // 同成员每回合一次：再次 handleAttackKey 不再造成伤害
            assert(mgr.handleAttackKey([a]) === false, '同一成员本回合第二次攻击应被拒');
            assert(left.health === 84 && right.health === 90, '同成员第二次攻击不应再造成伤害');

            // b 攻击：b 是右端 → 只命中右端；护甲 3 被破甲 6 穿透仍为 6 伤害，耐久 8→7
            assert(mgr.usedThisTurn.size === 1, '此时 usedThisTurn 应仍只有 1 人');
            assert(mgr.handleAttackKey([b]) === true, 'handleAttackKey([b]) 应成功');
            assert(right.health === 84, `右端护甲 3 目标应 90→84（破甲 6 穿透全额 6），实际 ${right.health}`);
            assert(right.armor.durability === 7, '破甲命中应扣 1 点护甲耐久（8→7），实际 ' + right.armor.durability);
            assert(left.health === 84, 'b 只打右端，左端不应再掉血，实际 ' + left.health);
            assert(mgr.usedThisTurn.has(a.id) && mgr.usedThisTurn.has(b.id), '两名成员应都在 usedThisTurn 中');
            // 两人都用过后再调用 [a,b]：无任何效果
            assert(mgr.handleAttackKey([a, b]) === false, '两成员均已行动后 handleAttackKey([a,b]) 应返回 false');
            assert(left.health === 84 && right.health === 84, '均行动过后血量不应再变');

            // 回合切换会通过统一管理器重置清空 usedThisTurn
            g.playerManager.currentPlayerId = 1;
            g.turnManager.resetAllManagersTurnUsage(1, 2);
            assert(mgr.usedThisTurn.size === 0, '回合切换 resetAllManagersTurnUsage 应清空破甲锥 usedThisTurn');
            return '指示器=两端各 1 格（共 2 输入格）；a 只打左端 90→84、b 只打右端 90→84（护甲 3 穿透 6、耐久 8→7）；同成员二次拒绝；回合重置清空';
        } finally { m.dispose(); }
    });

    await check('B7 非长蛇旧行为不回归：单个破甲锥仍仅左右两翼、正前不中；斜向单个破甲锥无范围', async () => {
        const m = newMatch();
        try {
            const g = m.game, mgr = g.armorDestroyerManager;
            // 单个破甲锥朝右：左=上、右=下 → (5,6)/(7,6)；正前 (6,7) 不可攻击
            // 靶子统一用弓手（不会自行组成民夫/剑兵等自动攻击阵型干扰测试）
            const single = place(m, 'armor_destroyer', 6, 6, 1, { direction: 'right' });
            const upE = setEnemyHp(place(m, 'archer', 5, 6, 2));
            const downE = setEnemyHp(place(m, 'archer', 7, 6, 2));
            const frontE = setEnemyHp(place(m, 'archer', 6, 7, 2));
            // 斜向单个破甲锥：无攻击范围
            const diag = place(m, 'armor_destroyer', 6, 12, 1, { direction: 'up-left' });
            setEnemyHp(place(m, 'archer', 5, 12, 2));
            refresh(m);

            expectCells(mgr.getAttackPositions(single), [[5, 6], [7, 6]], '单个破甲锥旧两翼范围');
            expectCells(mgr.getAttackTargets(single), [[5, 6], [7, 6]], '单个破甲锥旧目标');
            assert(mgr.handleAttackKey([single]) === true, '单个破甲锥旧攻击应执行');
            assert(upE.health === 84 && downE.health === 84, '旧两翼敌人应各受 6 伤害：' + q([upE.health, downE.health]));
            assert(frontE.health === 90, '单个破甲锥不应攻击正前方 (6,7)，实际 ' + frontE.health);

            assert(mgr.getAttackPositions(diag).length === 0, '斜向非长蛇破甲锥应无攻击范围');
            assert(mgr.handleAttackKey([diag]) === false, '斜向非长蛇破甲锥不应能攻击');
            return '单兵朝右=上/下两翼各 6 点、正前不中；斜向单个无范围/不可攻击';
        } finally { m.dispose(); }
    });

    await check('B8 邻接边界（审计）：非 armor/不同玩家邻居在两端均断开；P1/P2 相邻破甲锥各自成段；两端友军时仅 armor 段成阵且不伤友军', async () => {
        const m = newMatch();
        try {
            const g = m.game, fm = g.formationManager, mgr = g.armorDestroyerManager;
            // 行9：两端敌方弓手夹 P1 2 破甲锥 → armor 段 2，端格=两侧敌人
            const eL = setEnemyHp(place(m, 'archer', 9, 2, 2));
            const p1a = place(m, 'armor_destroyer', 9, 3, 1, { direction: 'right' });
            const p1b = place(m, 'armor_destroyer', 9, 4, 1, { direction: 'right' });
            const eR = setEnemyHp(place(m, 'archer', 9, 5, 2));
            // 行12：[P1 armor, P1 armor][P2 armor, P2 armor] → 不同玩家立即断，各自 2 人段
            const q1 = place(m, 'armor_destroyer', 12, 3, 1, { direction: 'right' });
            const q2 = place(m, 'armor_destroyer', 12, 4, 1, { direction: 'right' });
            const r1 = place(m, 'armor_destroyer', 12, 5, 2, { direction: 'left' });
            const r2 = place(m, 'armor_destroyer', 12, 6, 2, { direction: 'left' });
            // 行15：[友军弓, armor, armor, 友军弓] → 通用 4 人 + armor 2 人（两端均为友军格）
            const fL = place(m, 'archer', 15, 2, 1);
            const fA = place(m, 'armor_destroyer', 15, 3, 1, { direction: 'up-left' });
            const fB = place(m, 'armor_destroyer', 15, 4, 1, { direction: 'down-right' });
            const fR = place(m, 'archer', 15, 5, 1);
            // 行18：[P2 弓, armor, armor, P1 弓] → 通用 3 人 + armor 2 人（左端敌、右端友）
            const edgeEnemy = setEnemyHp(place(m, 'archer', 18, 2, 2));
            const edgeA = place(m, 'armor_destroyer', 18, 3, 1, { direction: 'right' });
            const edgeB = place(m, 'armor_destroyer', 18, 4, 1, { direction: 'right' });
            const edgeFriend = place(m, 'archer', 18, 5, 1);
            refresh(m);

            const all = snakes(m);
            const armorSnakes = all.filter(f => f.armorSnake);
            const genericSnakes = all.filter(f => !f.armorSnake);
            assert(armorSnakes.length === 5, `应检出 5 个 armor 段（行9、行12P1、行12P2、行15、行18），实际 ${armorSnakes.length}：${q(armorSnakes.map(f => ({ cells: f.cells, p: f.player })))}`);
            assert(genericSnakes.length === 2, `通用蛇应只剩行15 4 人 + 行18 3 人，实际 ${genericSnakes.length}：${q(genericSnakes.map(f => f.cells))}`);
            const findArmor = (positions, label) => {
                const key = positions.map(([r, c]) => rcKey(r, c)).sort().join('|');
                const list = armorSnakes.filter(f => f.cells.map(c => rcKey(c.row, c.col)).sort().join('|') === key);
                assert(list.length === 1, `${label}: 应恰好 1 个 armor 段，实际 ${list.length}`);
                return list[0];
            };

            // 行9：端格=两侧敌人；manager 位置/目标/攻击正确
            const f9 = findArmor([[9, 3], [9, 4]], '行9');
            assert(f9.player === 1 && f9.memberIds.sort().join(',') === [String(p1a.id), String(p1b.id)].sort().join(','), '行9 armor 段成员应只含 P1 两人');
            expectCells(f9.attackCells, [[9, 2], [9, 5]], '行9 armor 段端格（两侧敌人格）');
            expectCells(mgr.getAttackPositions(p1a), [[9, 2]], '行9 左端 p1a 只拿左外格');
            expectCells(mgr.getAttackPositions(p1b), [[9, 5]], '行9 右端 p1b 只拿右外格');
            expectCells(mgr.getAttackTargets(p1a), [[9, 2]], '行9 p1a 目标=左端敌人');
            assert(mgr.handleAttackKey([p1a]) === true, '行9 armor 段攻击应执行');
            assert(eL.health === 84 && eR.health === 90, '行9 p1a 只应命中左端敌人 90→84，右端不变：' + q([eL.health, eR.health]));

            // 行12：不同玩家邻居即断；P1/P2 各自 2 人段，端格落在对方破甲锥格上
            const f12p1 = findArmor([[12, 3], [12, 4]], '行12 P1');
            const f12p2 = findArmor([[12, 5], [12, 6]], '行12 P2');
            assert(f12p1.player === 1 && f12p1.memberIds.sort().join(',') === [String(q1.id), String(q2.id)].sort().join(',') && !f12p1.memberIds.includes(String(r1.id)), '行12 P1 段应只含 P1 两名破甲锥：' + q(f12p1.memberIds));
            assert(f12p2.player === 2 && f12p2.memberIds.sort().join(',') === [String(r1.id), String(r2.id)].sort().join(',') && !f12p2.memberIds.includes(String(q1.id)), '行12 P2 段应只含 P2 两名破甲锥：' + q(f12p2.memberIds));
            expectCells(f12p1.attackCells, [[12, 2], [12, 5]], '行12 P1 段端格（右端=相邻 P2 破甲锥格）');
            expectCells(f12p2.attackCells, [[12, 4], [12, 7]], '行12 P2 段端格（左端=相邻 P1 破甲锥格）');
            expectCells(mgr.getAttackPositions(q1), [[12, 2]], '行12 P1 左端 q1 只拿左外格');
            expectCells(mgr.getAttackPositions(q2), [[12, 5]], '行12 P1 右端 q2 只拿右外格（相邻 P2 破甲锥格）');
            expectCells(mgr.getAttackPositions(r1), [[12, 4]], '行12 P2 左端 r1 只拿左外格（相邻 P1 破甲锥格）');
            expectCells(mgr.getAttackPositions(r2), [[12, 7]], '行12 P2 右端 r2 只拿右外格');

            // 行15：两端友军弓 → 端格=两个友军格；目标为空，攻击不执行，不伤友军
            const f15 = findArmor([[15, 3], [15, 4]], '行15');
            assert(f15.memberIds.sort().join(',') === [String(fA.id), String(fB.id)].sort().join(',') && !f15.memberIds.includes(String(fL.id)) && !f15.memberIds.includes(String(fR.id)), '行15 armor 段成员应只含 2 名破甲锥，不含友军弓');
            expectCells(f15.attackCells, [[15, 2], [15, 5]], '行15 armor 段端格（两侧友军弓格）');
            expectCells(mgr.getAttackPositions(fA), [[15, 2]], '行15 左端 fA 只拿左外格');
            expectCells(mgr.getAttackPositions(fB), [[15, 5]], '行15 右端 fB 只拿右外格');
            assert(mgr.getAttackTargets(fA).length === 0, '行15 端格均为友军 → 目标为空');
            assert(mgr.getAttackTargets(fB).length === 0, '行15 右端也是友军 → fB 目标为空');
            const fLhp = fL.health, fRhp = fR.health;
            assert(mgr.handleAttackKey([fA]) === false, '行15 端格仅友军 → 攻击不应执行');
            assert(mgr.handleAttackKey([fB]) === false, '行15 fB 端格仅友军 → 攻击不应执行');
            assert(fL.health === fLhp && fR.health === fRhp, '行15 友军弓不应受伤：' + q([fL.health, fR.health]));
            assert(genericSnakes.some(f => f.cells.every(c => c.row === 15) && f.memberIds.length === 4), '行15 应仍有旧通用 4 人蛇（含两侧弓手）');

            // 行18：左端敌、右端友 → 目标只含左端敌人；攻击只伤敌、不伤友军
            const f18 = findArmor([[18, 3], [18, 4]], '行18');
            assert(f18.memberIds.sort().join(',') === [String(edgeA.id), String(edgeB.id)].sort().join(','), '行18 armor 段成员应只含 2 名破甲锥');
            expectCells(f18.attackCells, [[18, 2], [18, 5]], '行18 armor 段端格（左敌右友）');
            expectCells(mgr.getAttackPositions(edgeA), [[18, 2]], '行18 左端 edgeA 只拿左外格（敌）');
            expectCells(mgr.getAttackPositions(edgeB), [[18, 5]], '行18 右端 edgeB 只拿右外格（友）');
            expectCells(mgr.getAttackTargets(edgeA), [[18, 2]], '行18 目标只含左端敌人（右端友军弓被过滤）');
            expectCells(mgr.getAttackTargets(edgeB), [], '行18 右端 edgeB 只打友军格 → 无目标');
            const friendHp0 = edgeFriend.health;
            assert(mgr.handleAttackKey([edgeA]) === true, '行18 armor 段攻击应执行');
            assert(edgeEnemy.health === 84, '行18 左端敌人应 90→84，实际 ' + edgeEnemy.health);
            assert(edgeFriend.health === friendHp0, '行18 右端友军弓不应受伤：' + q({ before: friendHp0, after: edgeFriend.health }));
            assert(genericSnakes.some(f => f.cells.every(c => c.row === 18) && f.memberIds.length === 3), '行18 应仍有旧通用 3 人蛇（含两侧弓手）');

            // 标记：清空后重标
            clearMarks(g);
            fm.checkSnakeFormations(1, true);
            const marks = p => [...p.formations.keys()].sort();
            const posCount = k => k.split('-').length - 1;
            assert(marks(p1a).length === 1 && posCount(marks(p1a)[0]) === 2, '行9 破甲锥应只有 armor 2 人标记：' + q(marks(p1a)));
            assert(marks(q1).length === 1 && posCount(marks(q1)[0]) === 2, '行12 P1 破甲锥应只有 armor 2 人标记：' + q(marks(q1)));
            assert(marks(fA).length === 2 && marks(fA).some(k => posCount(k) === 4) && marks(fA).some(k => posCount(k) === 2), '行15 破甲锥应有通用 4 人 + armor 2 人两个标记：' + q(marks(fA)));
            assert(marks(fL).length === 1 && posCount(marks(fL)[0]) === 4, '行15 友军弓应只有通用 4 人标记：' + q(marks(fL)));
            assert(marks(edgeA).length === 2 && marks(edgeA).some(k => posCount(k) === 3) && marks(edgeA).some(k => posCount(k) === 2), '行18 破甲锥应有通用 3 人 + armor 2 人两个标记：' + q(marks(edgeA)));
            assert(marks(edgeFriend).length === 1 && posCount(marks(edgeFriend)[0]) === 3, '行18 友军弓应只有通用 3 人标记：' + q(marks(edgeFriend)));

            // AP 快照：与注册表候选一致（行15 破甲锥属于通用4+armor2→取4→1/4；行18→取3→1/3；行9/行12→armor2→1/2）
            snapshotAP(g);
            assert(near(g.movementManager.getActionPointCost(fA), 1 / 4), '行15 破甲锥成本应按最大候选 4 → 1/4，实际 ' + g.movementManager.getActionPointCost(fA));
            assert(fA.turnStartFormations.size === 2 && [...fA.turnStartFormations.keys()].every(k => /^cand:.+#[24]$/.test(k)), '行15 破甲锥快照应含 #4/#2：' + q([...fA.turnStartFormations.keys()]));
            assert(near(g.movementManager.getActionPointCost(edgeA), 1 / 3), '行18 破甲锥成本应按最大候选 3 → 1/3，实际 ' + g.movementManager.getActionPointCost(edgeA));
            assert(edgeA.turnStartFormations.size === 2 && [...edgeA.turnStartFormations.keys()].every(k => /^cand:.+#[23]$/.test(k)), '行18 破甲锥快照应含 #3/#2：' + q([...edgeA.turnStartFormations.keys()]));
            assert(near(g.movementManager.getActionPointCost(p1a), 1 / 2), '行9 破甲锥成本应为 1/2，实际 ' + g.movementManager.getActionPointCost(p1a));
            assert(p1a.turnStartFormations.size === 1 && [...p1a.turnStartFormations.keys()].every(k => /#2$/.test(k)), '行9 破甲锥快照应只含 #2：' + q([...p1a.turnStartFormations.keys()]));
            assert(near(g.movementManager.getActionPointCost(q1), 1 / 2), '行12 P1 破甲锥成本应为 1/2，实际 ' + g.movementManager.getActionPointCost(q1));
            assert(near(g.movementManager.getActionPointCost(fL), 1 / 4), '行15 友军弓成本应为 1/4，实际 ' + g.movementManager.getActionPointCost(fL));
            assert(near(g.movementManager.getActionPointCost(edgeFriend), 1 / 3), '行18 友军弓成本应为 1/3，实际 ' + g.movementManager.getActionPointCost(edgeFriend));
            return '行9 敌夹2→各打本端（p1a 仅伤左端）；行12 P1/P2 各2 互为边界、各只拿本端；行15 友夹2→通用4+armor2、两端均不伤友军、AP 1/4；行18 敌友各端→左端仅敌/右端无目标、AP 1/3；标记与注册表一致';
        } finally { m.dispose(); }
    });

    /* ═══════════════ C. AP 回合快照 / 存读档 ═══════════════ */

    await check('C1 AP 快照：2 人蛇 1/2、3 人蛇 1/3、6 人蛇 1/6；存读档/续玩后 turnStartFormations 与折扣保持；旧 id 回退', async () => {
        const m = newMatch();
        let m2 = null;
        try {
            const g = m.game, fm = g.formationManager;
            // 2 人横蛇 / 3 人横蛇 / 6 人横蛇 分三行隔离；另在第 22 行放一条 2 人蛇用于实际移动扣 AP（不动被快照检查的行）
            for (let c = 2; c <= 3; c++) place(m, 'armor_destroyer', 3, c);
            for (let c = 2; c <= 4; c++) place(m, 'armor_destroyer', 6, c);
            for (let c = 2; c <= 7; c++) place(m, 'armor_destroyer', 9, c);
            place(m, 'armor_destroyer', 22, 4);
            place(m, 'armor_destroyer', 22, 5);
            snapshotAP(g);
            const regSnakes = snakes(m);
            assert(q(regSnakes.map(f => f.memberIds.length).sort((a, b) => a - b)) === q([2, 2, 3, 6]), 'AP 前置：注册表应检出 2/2/3/6 四条蛇：' + q(regSnakes.map(f => f.memberIds.length)));
            const samples = [
                { row: 3, col: 2, n: 2, cost: 1 / 2 },
                { row: 6, col: 3, n: 3, cost: 1 / 3 },
                { row: 9, col: 2, n: 6, cost: 1 / 6 },
                { row: 9, col: 4, n: 6, cost: 1 / 6 },
                { row: 9, col: 7, n: 6, cost: 1 / 6 }
            ];
            for (const s of samples) {
                const p = g.grid[s.row][s.col];
                assert(p && p.type === 'armor_destroyer', `样本 (${s.row},${s.col}) 应为破甲锥`);
                assert(p.turnStartFormationStatus === true, `(${s.row},${s.col}) 回合开始应在阵型中`);
                assert(p.turnStartFormations instanceof Map && p.turnStartFormations.size === 1, `(${s.row},${s.col}) 快照应只含 1 条蛇：` + q(p.turnStartFormations && [...p.turnStartFormations.entries()]));
                const key = [...p.turnStartFormations.keys()][0];
                assert(new RegExp(`^cand:.+#${s.n}$`).test(key), `(${s.row},${s.col}) 快照键应带 cand: 与 #${s.n}：` + key);
                assert(fm.getUnityFormationUnitCountFromFormations(p.turnStartFormations) === s.n, `(${s.row},${s.col}) 快照解析人数应为 ${s.n}`);
                assert(fm.getUnityFormationUnitCount(p) === s.n, `(${s.row},${s.col}) getUnityFormationUnitCount 应为 ${s.n}`);
                const cost = g.movementManager.getActionPointCost(p);
                assert(near(cost, s.cost), `(${s.row},${s.col}) 首次移动成本应为 1/${s.n}，实际 ${cost}`);
            }
            // 2 人蛇全部成员、3 人蛇全部成员成本一致
            for (const [row, cost, n] of [[3, 1 / 2, 2], [6, 1 / 3, 3]]) {
                for (let c = 2; c < 2 + n; c++) {
                    const p = g.grid[row][c];
                    assert(near(g.movementManager.getActionPointCost(p), cost), `(${row},${c}) 成本应为 1/${n}，实际 ${g.movementManager.getActionPointCost(p)}`);
                }
            }
            // 实际单步移动扣 1/2：第 22 行 2 人蛇成员首移一格（(22,4)→(22,3)，仅用于验证实际扣点，不影响上面的快照样本）
            const moveP = g.grid[22][4];
            assert(moveP && near(g.movementManager.getActionPointCost(moveP), 1 / 2), '第 22 行 2 人蛇成员成本应为 1/2');
            g.playerManager.setActionPoints(1, 8);
            const mv = await m.applyIntent(1, { type: 'move', from: { row: 22, col: 4 }, to: { row: 22, col: 3 } });
            assert(mv.ok, '2 人蛇成员首移应成功：' + q({ code: mv.code, err: mv.error }));
            assert(near(m.actionPoints()[1], 8 - 1 / 2), '2 人蛇首移实际应扣 1/2 AP → 7.5，实际 ' + m.actionPoints()[1]);

            // 完整快照保存 turnStartFormations
            const snap = m.snapshot();
            for (const s of samples.slice(0, 3)) {
                const p = g.grid[s.row][s.col];
                const saved = snap.save.pieces.find(x => x.id === p.id);
                assert(saved && Array.isArray(saved.turnStartFormations) && saved.turnStartFormations.some(([k]) => new RegExp(`#${s.n}$`).test(String(k))), `完整快照未保存 (${s.row},${s.col}) 的 #${s.n} 快照：` + q(saved && saved.turnStartFormations));
            }
            // 续玩恢复：不重新结算回合，先读持久化的 turnStartFormations 成本
            m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard', resumeState: snap });
            const g2 = m2.game;
            for (const s of samples) {
                const orig = g.grid[s.row][s.col];
                const p = m2.unitById(orig.id);
                assert(p, `续玩后找不到 (${s.row},${s.col}) 破甲锥`);
                assert(p.turnStartFormationStatus === true, `续玩后 (${s.row},${s.col}) turnStartFormationStatus 应保持 true`);
                assert(p.turnStartFormations instanceof Map && p.turnStartFormations.size === 1, `续玩后 (${s.row},${s.col}) 应恢复 1 条快照`);
                assert(g2.formationManager.getUnityFormationUnitCountFromFormations(p.turnStartFormations) === s.n, `续玩后 (${s.row},${s.col}) 快照人数应为 ${s.n}`);
                const cost = g2.movementManager.getActionPointCost(p);
                assert(near(cost, s.cost), `续玩后 (${s.row},${s.col}) 成本应为 1/${s.n}，实际 ${cost}`);
            }
            // 续玩后重算回合开始快照：2/3/6 蛇仍被识别、成本不变
            g2.formationManager.refreshRegistry();
            assert(q(snakes(m2).map(f => f.memberIds.length).sort((a, b) => a - b)) === q([2, 3, 6]), '续玩后注册表应仍检出 2/3/6 三条蛇：' + q(snakes(m2).map(f => f.memberIds.length)));
            expectCells(m2.game.armorDestroyerManager.getAttackPositions(g2.grid[9][2]), [[9, 1]], '续玩后 6 人蛇左端成员范围');
            expectCells(m2.game.armorDestroyerManager.getAttackPositions(g2.grid[9][4]), [], '续玩后 6 人蛇中间成员无范围');
            expectCells(m2.game.armorDestroyerManager.getAttackPositions(g2.grid[9][7]), [[9, 8]], '续玩后 6 人蛇右端成员范围');
            snapshotAP(g2);
            for (const s of samples) {
                const p = g2.grid[s.row][s.col];
                assert(near(g2.movementManager.getActionPointCost(p), s.cost), `续玩后重算快照 (${s.row},${s.col}) 成本应为 1/${s.n}，实际 ${g2.movementManager.getActionPointCost(p)}`);
                assert([...p.turnStartFormations.keys()].every(k => new RegExp(`#${s.n}$`).test(k)), `续玩后重算快照 (${s.row},${s.col}) 应仍带 #${s.n}：` + q([...p.turnStartFormations.keys()]));
            }
            // 旧存档 legacy id（无 cand:/#n）回退：按 '-' 数量得人数，破甲锥 2/6 也可解析
            const legacy2 = new Map([['snake_horizontal-4,4-4,5', 'snake_formation']]);
            const legacy3 = new Map([['snake_vertical-4,4-5,4-6,4', 'snake_formation']]);
            const legacy6 = new Map([['snake_horizontal-9,2-9,3-9,4-9,5-9,6-9,7', 'snake_formation']]);
            const legacy1 = new Map([['snake_horizontal-4,4', 'snake_formation']]);
            assert(fm.getUnityFormationUnitCountFromFormations(legacy2) === 2, 'legacy 2 人蛇 id 应解析为 2，实际 ' + fm.getUnityFormationUnitCountFromFormations(legacy2));
            assert(fm.getUnityFormationUnitCountFromFormations(legacy3) === 3, 'legacy 3 人蛇 id 应解析为 3');
            assert(fm.getUnityFormationUnitCountFromFormations(legacy6) === 6, 'legacy 6 人蛇 id 应解析为 6，实际 ' + fm.getUnityFormationUnitCountFromFormations(legacy6));
            assert(fm.getUnityFormationUnitCountFromFormations(legacy1) === 0, 'legacy 1 位置不应算成阵');
            return '2→1/2（实际移动 8→7.5）、3→1/3、6→1/6；快照保存/续玩后成本不变；重算仍 2/3/6；legacy 2/3/6 解析正确';
        } finally { m.dispose(); if (m2) m2.dispose(); }
    });

    /* ═══════════════ D. 在线权威 AuthoritativeMatch ═══════════════ */

    await check('D1 权威 2 人蛇端格攻击：accepted/目标掉血、方向无关、每人只打本端（另一端被拒）、非端格被拒、同成员每回合一次', async () => {
        const m = newMatch();
        try {
            const g = m.game, mgr = g.armorDestroyerManager;
            const a = place(m, 'armor_destroyer', 10, 10, 1, { direction: 'right' });       // 左端 → (10,9)；主方向旧范围=上/下两翼
            const b = place(m, 'armor_destroyer', 10, 11, 1, { direction: 'up-left' });     // 右端 → (10,12)；斜向旧规则无范围
            const left = setEnemyHp(place(m, 'archer', 10, 9, 2));
            const right = setEnemyHp(place(m, 'archer', 10, 12, 2));
            const trap = setEnemyHp(place(m, 'archer', 11, 10, 2));   // a 朝右时旧范围的下翼格（非端格）
            refresh(m);
            assert(g.playerManager.currentPlayerId === 1, '前置：当前行动方应为 P1，实际 ' + g.playerManager.currentPlayerId);
            expectCells(mgr.getAttackTargets(a), [[10, 9]], '权威前置：a（左端）目标只含左端敌人');
            expectCells(mgr.getAttackTargets(b), [[10, 12]], '权威前置：b（右端）目标只含右端敌人');
            assert(!mgr.getAttackTargets(a).some(t => t.piece === trap), 'a 目标不应包含旧两翼格 (11,10) 的敌人');

            // 非端格（旧两翼格）攻击：权威端按新范围拒绝，不得掉血/不得误伤端格
            const trapRes = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 10 }, target: { row: 11, col: 10 } });
            assert(trapRes.ok === false && trapRes.code === 'illegal_attack', '攻击旧两翼格 (11,10) 应被拒：' + q({ ok: trapRes.ok, code: trapRes.code, err: trapRes.error, acc: trapRes.accepted }));
            assert(trap.health === 90 && left.health === 90 && right.health === 90, '被拒攻击不应造成任何掉血：' + q([trap.health, left.health, right.health]));
            assert(!mgr.usedThisTurn.has(a.id), '被拒攻击不应消耗 a 的本回合攻击');

            // 左端 a 攻击右端格（另一端）→ 不在自己的范围 → 拒绝，不消耗
            const aWrong = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 10 }, target: { row: 10, col: 12 } });
            assert(aWrong.ok === false && aWrong.code === 'illegal_attack', 'a（左端）攻击右端格应被拒：' + q({ ok: aWrong.ok, code: aWrong.code, err: aWrong.error, acc: aWrong.accepted }));
            assert(right.health === 90 && left.health === 90 && !mgr.usedThisTurn.has(a.id), 'a 打另一端被拒后不得掉血/消耗');

            // a 朝右（旧规则会打上/下两翼）→ 权威端允许攻击自己那端左端格 (10,9)，命中 6 点；只命中左端
            const rLeft = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 10 }, target: { row: 10, col: 9 } });
            assert(rLeft.ok, 'a 攻击左端格应 accepted：' + q({ ok: rLeft.ok, code: rLeft.code, err: rLeft.error, acc: rLeft.accepted }));
            assert(rLeft.accepted && rLeft.accepted.damaged === true && rLeft.accepted.targetId === left.id, 'a 左端攻击 accepted 应标记 damaged 且 targetId=左端敌人：' + q(rLeft.accepted));
            assert(rLeft.accepted.targetHp === 84 && left.health === 84, `左端目标应 90→84，实际 accepted=${rLeft.accepted && rLeft.accepted.targetHp} hp=${left.health}`);
            assert(right.health === 90 && trap.health === 90, 'a 只打左端：右端敌人与旧两翼格均不受伤：' + q([left.health, right.health, trap.health]));
            assert(mgr.usedThisTurn.has(a.id), 'a 攻击后应进入 usedThisTurn');
            // 同成员本回合再次攻击：管理器 usedThisTurn 拒绝，不再掉血
            const againA = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 10 }, target: { row: 10, col: 9 } });
            assert(againA.ok === false && againA.code === 'illegal_attack', '同一成员 a 本回合第二次攻击应被拒：' + q({ ok: againA.ok, code: againA.code, acc: againA.accepted }));
            assert(left.health === 84 && right.health === 90, 'a 被拒的第二次攻击不应再造成伤害：' + q([left.health, right.health]));

            // 右端 b 攻击左端格（另一端）→ 拒绝，不消耗
            const bWrong = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 11 }, target: { row: 10, col: 9 } });
            assert(bWrong.ok === false && bWrong.code === 'illegal_attack', 'b（右端）攻击左端格应被拒：' + q({ ok: bWrong.ok, code: bWrong.code, err: bWrong.error, acc: bWrong.accepted }));
            assert(left.health === 84 && right.health === 90 && !mgr.usedThisTurn.has(b.id), 'b 打另一端被拒后不得掉血/消耗');

            // b 斜向朝 up-left（旧规则无范围）→ 权威端允许攻击自己那端右端格 (10,12)，只命中右端
            const rRight = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 11 }, target: { row: 10, col: 12 } });
            assert(rRight.ok, 'b（斜向）攻击右端格应 accepted（方向无关）：' + q({ ok: rRight.ok, code: rRight.code, err: rRight.error, acc: rRight.accepted }));
            assert(rRight.accepted && rRight.accepted.damaged === true && rRight.accepted.targetId === right.id, 'b 右端攻击 accepted 应标记 damaged 且 targetId=右端敌人：' + q(rRight.accepted));
            assert(right.health === 84 && rRight.accepted.targetHp === 84, `右端目标应 90→84，实际 accepted=${rRight.accepted && rRight.accepted.targetHp} hp=${right.health}`);
            assert(left.health === 84 && trap.health === 90, 'b 只打右端：左端敌人不再掉血、旧两翼格不变：' + q([left.health, right.health, trap.health]));
            assert(mgr.usedThisTurn.has(a.id) && mgr.usedThisTurn.has(b.id), 'a、b 都应已进入 usedThisTurn');
            const againB = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 11 }, target: { row: 10, col: 12 } });
            assert(againB.ok === false && againB.code === 'illegal_attack', '同一成员 b 本回合第二次攻击应被拒');
            assert(left.health === 84 && right.health === 84, 'b 被拒的第二次攻击不应再造成伤害');
            return '非端格(11,10)拒；a 打右端被拒→打左端 90→84；b 打左端被拒→打右端 90→84；各只命中本端、旧两翼格不变；同成员二次均拒';
        } finally { m.dispose(); }
    });

    await check('D2 权威 6 人蛇：中间成员无范围/不能攻击；首尾各只打本端（最外侧端格）', async () => {
        const m = newMatch();
        try {
            const g = m.game;
            const members = [];
            for (let c = 4; c <= 9; c++) members.push(place(m, 'armor_destroyer', 10, c, 1, { direction: 'up-left' }));
            const leftEnd = setEnemyHp(place(m, 'archer', 10, 3, 2));
            const rightEnd = setEnemyHp(place(m, 'archer', 10, 10, 2));
            const inner = setEnemyHp(place(m, 'archer', 11, 6, 2));   // 蛇身下侧相邻格（旧两翼/非端格）
            refresh(m);
            // 6 人蛇：中间成员 (10,6) 无范围；左端 members[0] 只打 (10,3)，右端 members[5] 只打 (10,10)
            const centerMember = members[2];
            expectCells(g.armorDestroyerManager.getAttackPositions(centerMember), [], '6 人蛇中间成员无范围');
            expectCells(g.armorDestroyerManager.getAttackPositions(members[0]), [[10, 3]], '6 人蛇左端成员仅左外格');
            expectCells(g.armorDestroyerManager.getAttackPositions(members[5]), [[10, 10]], '6 人蛇右端成员仅右外格');
            const bad = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 11, col: 6 } });
            assert(bad.ok === false && bad.code === 'illegal_attack', '攻击蛇身相邻非端格 (11,6) 应被拒：' + q({ ok: bad.ok, code: bad.code }));
            const midAttack = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 6 }, target: { row: 10, col: 3 } });
            assert(midAttack.ok === false && midAttack.code === 'illegal_attack', '中间成员攻击端格也应被拒（无攻击范围）：' + q({ ok: midAttack.ok, code: midAttack.code, err: midAttack.error, acc: midAttack.accepted }));
            assert(inner.health === 90 && leftEnd.health === 90 && rightEnd.health === 90, '中间成员被拒后不应掉血：' + q([leftEnd.health, rightEnd.health, inner.health]));
            assert(!g.armorDestroyerManager.usedThisTurn.has(centerMember.id), '中间成员被拒后不应消耗攻击次数');
            // 左端成员只打左端
            const rL = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 4 }, target: { row: 10, col: 3 } });
            assert(rL.ok && rL.accepted && rL.accepted.damaged === true && rL.accepted.targetHp === 84, '6 人蛇左端成员攻击 (10,3) 应击中 90→84：' + q({ ok: rL.ok, code: rL.code, err: rL.error, acc: rL.accepted }));
            assert(leftEnd.health === 84 && rightEnd.health === 90 && inner.health === 90, '左端成员只应命中左端：' + q([leftEnd.health, rightEnd.health, inner.health]));
            // 右端成员只打右端
            const rR = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 9 }, target: { row: 10, col: 10 } });
            assert(rR.ok && rR.accepted && rR.accepted.damaged === true && rR.accepted.targetHp === 84, '6 人蛇右端成员攻击 (10,10) 应击中 90→84：' + q({ ok: rR.ok, code: rR.code, err: rR.error, acc: rR.accepted }));
            assert(leftEnd.health === 84 && rightEnd.health === 84 && inner.health === 90, '两端各 90→84，相邻非端格不受伤：' + q([leftEnd.health, rightEnd.health, inner.health]));
            return '6 人蛇：中间成员无范围/攻击端格被拒；左端仅打 (10,3)、右端仅打 (10,10)；两端各 90→84、相邻格不变';
        } finally { m.dispose(); }
    });

    console.log('\n' + '─'.repeat(52));
    console.log(`破甲锥长蛇测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(err => { console.error('测试脚本异常：', err); process.exit(1); });
