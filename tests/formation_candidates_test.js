#!/usr/bin/env node
/**
 * formation_candidates_test.js — 候选阵型 / 多攻击范围 / 自动攻击范围锁定（2026-12-20）
 *
 * 覆盖：
 *  - 3×3 X 形长矛阵：5 名长矛兵 → 4 个候选楔形（上/左/右/下），中心属于 4 个阵型，
 *    攻击范围 = 4 方向各 2 格（共 8 格）；每个角属于 2 个阵型（4 格）。
 *  - 候选阵型均有效：注册表列出全部候选；RTS 共享规则仍返回全部候选描述符（战斗侧独占分配）。
 *  - 手动攻击：未锁定的多范围单位可同时攻击多个方向的敌人（长矛 / 战斧）；手动攻击不产生自动锁定。
 *  - 自动攻击锁定（长矛兵逐单位、只锁方向）：首次自动攻击后只锁定实际命中的成员；范围按该成员当前位置计算
 *    （正交 3/4 格、斜向 2/3 格），阵型移动后仍相对自身；同阶段其它候选阵型不再借其锁定方向重复攻击。
 *    锁定跨当前+下一行动阶段有效，第 3 个行动阶段失效；阵型解散/重组后清空并重新计算。
 *  - 剑兵/民夫仍保留旧口径：首次自动攻击后整组锁定到该次阵型的固定范围。
 *  - 快照/续玩/SaveCodec 持久化 autoAttackRangeLock。
 */
'use strict';
const { AuthoritativeMatch } = require('../server/engine/match');
const H = require('./headless_smoke');
const { sandbox } = H.boot();
const gv = name => H.globalValue(sandbox, name);

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function near(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }

function newMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    return m;
}
const X_OCC = [[4, 4], [4, 6], [5, 5], [6, 4], [6, 6]];
function placeX(m, type = 'spearman', player = 1) {
    const g = m.game;
    for (const [r, c] of X_OCC) assert(g.placePiece(r, c, player, type), 'placePiece 失败 ' + type);
    g.formationManager.refreshRegistry();
    return { center: g.grid[5][5], tl: g.grid[4][4], tr: g.grid[4][6], bl: g.grid[6][4], br: g.grid[6][6] };
}
function placeEnemy(m, row, col, health = 90) {
    const g = m.game;
    assert(g.placePiece(row, col, 2, 'civilian'), 'place enemy failed');
    const e = g.grid[row][col];
    e.health = e.maxHealth = health;
    return e;
}

(async () => {
    console.log('\n候选阵型 · 多方向攻击范围 · 自动攻击锁定\n' + '='.repeat(52));

    await check('F1 规则层 X 形长矛阵：detectAllCandidates 得到 4 个楔形，中心参与 4 个；独占 detectAll 仍只有 1 个', async () => {
        const FormationRules = gv('FormationRules');
        const Unit = gv('Unit');
        assert(FormationRules && typeof FormationRules.detectAllCandidates === 'function', 'FormationRules.detectAllCandidates 未导出');
        const grid = Array.from({ length: 10 }, () => Array(10).fill(null));
        const units = [];
        for (const [r, c] of X_OCC) {
            const u = new Unit(1, r, c, 'spearman');
            u.id = `s_${r}_${c}`;
            grid[r][c] = u; units.push(u);
        }
        const api = {
            width: 10, height: 10, units: () => units.filter(u => !u.isDead),
            get: (r, c) => grid[r] && grid[r][c] || null,
            alive: u => !!u && !u.isDead, type: u => u && u.type, player: u => u && u.player,
            row: u => u && u.row, col: u => u && u.col, dir: u => u && u.direction,
            heightOf: () => 0, isWater: () => false, isHexagram: () => false
        };
        const all = FormationRules.detectAllCandidates(api);
        assert(all.length === 4 && all.every(f => f.kind === 'spearman_wedge'), '候选阵型数/类型不对：' + q(all.map(f => f.kind + ':' + f.direction)));
        assert(q(all.map(f => f.direction).sort()) === q(['down', 'left', 'right', 'up']), '方向集合不对：' + q(all.map(f => f.direction)));
        const centerId = 's_5_5';
        const withCenter = all.filter(f => f.memberIds.includes(centerId));
        assert(withCenter.length === 4, '中心应属于 4 个候选阵型，实际 ' + withCenter.length);
        assert(all.filter(f => f.memberIds.includes('s_4_4')).length === 2, '左上角应属于 2 个候选阵型');
        assert(all.every(f => Object.keys(f.unitAttackRanges).length === 3), '每个候选应有 3 名成员范围');
        const greedy = FormationRules.detectAll(api);
        assert(greedy.length === 1, '独占模式应仍只选 1 个阵型，实际 ' + greedy.length);
        return `候选 4（${all.map(f => f.direction).join('/')}）；中心 4 阵型；角 2 阵型；独占 detectAll=1`;
    });

    await check('F2 注册表 X 形长矛阵：4 个 Formation，中心/角攻击范围并集为 8/4 格，阵型人数 3', async () => {
        const m = newMatch();
        try {
            const { center, tl } = placeX(m, 'spearman');
            const fm = m.game.formationManager;
            const formations = fm.getFormations().filter(f => f.kind === 'spearman_wedge');
            assert(formations.length === 4, '注册表应列出 4 个候选楔形，实际 ' + formations.length);
            const centerFs = fm.getFormationsForPiece(center.id);
            assert(centerFs.length === 4, '中心 getFormationsForPiece 应为 4，实际 ' + centerFs.length);
            const centerRanges = fm.getMemberAttackRanges(center);
            assert(Array.isArray(centerRanges) && centerRanges.length === 8, '中心多范围应为 8 格，实际 ' + q(centerRanges));
            const tlRanges = fm.getMemberAttackRanges(tl);
            assert(Array.isArray(tlRanges) && tlRanges.length === 4, '角应属于 2 阵型 → 4 格范围，实际 ' + tlRanges.length);
            const options = fm.getAttackOptionsForPiece(center);
            assert(options.length === 4 && options.every(o => o.cells.length === 2), '中心应有 4 个方向选项各 2 格：' + q(options.map(o => o.direction)));
            assert(fm.getUnityFormationUnitCount(center) === 3, '所属最大阵型人数应为 3');
            assert(fm.getFormationForPiece(center.id), 'getFormationForPiece 仍应返回一个兼容条目');
            return '4 个 Formation；中心 4 阵型/8 格；角 2 阵型/4 格；options=4×2；最大人数 3';
        } finally { m.dispose(); }
    });

    await check('F3 战斧兵 X 形阵：中心 4 方向 8 格；角属于 up+left 两阵，手动可同时命中两个方向敌人', async () => {
        const m = newMatch();
        try {
            const { center, tl } = placeX(m, 'axe_warrior');
            const fm = m.game.formationManager;
            assert(fm.getFormationsForPiece(center.id).length === 4, '战斧中心应属于 4 个楔形');
            const cells = fm.getMemberAttackRanges(center);
            assert(cells.length === 8, '战斧中心应为 8 格范围，实际 ' + cells.length);
            // 中心 4 个方向的距离 1~2 格恰好是各楔形的阵眼/缺口（必须为空才能成阵），
            // 因此用同时属于 up+left 两个楔形的左上角战斧验证多方向手动攻击：
            // 其 up 范围 (3,4)/(2,4)、left 范围 (4,3)/(4,2) 不在任何阵眼/缺口上。
            const tlCells = fm.getMemberAttackRanges(tl);
            assert(tlCells.length === 4, '战斧角应属于 2 个楔形 → 4 格范围，实际 ' + tlCells.length);
            const e1 = placeEnemy(m, 2, 4), e2 = placeEnemy(m, 4, 2);
            const targets = m.game.axeWarriorManager.getAttackTargets(tl);
            const keys = targets.map(t => `${t.row},${t.col}`).sort();
            assert(q(keys) === q(['2,4', '4,2']), '战斧角手动目标应覆盖 up+left 两个方向：' + q(keys));
            m.game.axeWarriorManager.playAttackAnimation = () => {};
            const attacked = m.game.axeWarriorManager.executeAttack(tl);
            assert(attacked === true, '战斧手动攻击未执行');
            assert(e1.health < 90 && e2.health < 90, '两个方向敌人应同时受伤：' + q([e1.health, e2.health]));
            return `中心 4 方向 8 格；角 TL 2 方向 4 格；目标 ${keys.join(' / ')} 均命中；HP 90→${e1.health}/${e2.health}`;
        } finally { m.dispose(); }
    });

    await check('F4 长矛手动攻击（未锁定）：中心可同时打三个方向，且手动攻击不产生自动锁定', async () => {
        const m = newMatch();
        try {
            const { center } = placeX(m, 'spearman');
            const eDown = placeEnemy(m, 8, 5), eRight = placeEnemy(m, 5, 8), eLeft = placeEnemy(m, 5, 2);
            const info = m.game.spearmanManager.getFormationAttackInfo(center);
            assert(info && info.targets.length === 3, '手动多范围应覆盖 3 个方向的敌人：' + q(info && info.targets.map(t => [t.targetRow, t.targetCol])));
            m.game.spearmanManager.playAttackAnimation = () => {};
            const ok = m.game.spearmanManager.handleAttackKey([center]);
            assert(ok === true, '手动攻击未执行');
            assert(eDown.health < 90 && eRight.health < 90 && eLeft.health < 90, '多方向目标应同时受伤');
            assert(!center.autoAttackRangeLock, '手动攻击不应产生自动攻击锁定');
            const ranges = m.game.formationManager.getMemberAttackRanges(center);
            assert(ranges.length === 8, '手动攻击后仍未锁定，范围应保持 8 格，实际 ' + ranges.length);
            return `命中 (8,5)/(5,8)/(5,2) 各方向；HP 均 90→${eDown.health}；未锁定，范围仍 8 格`;
        } finally { m.dispose(); }
    });

    await check('F5 首次自动攻击：只锁定实际命中的 center（逐单位）；其他同阵成员不锁、仍可各自攻击/锁其它方向；其它方向不借锁重复打', async () => {
        const m = newMatch();
        try {
            const { center, tl, tr, bl, br } = placeX(m, 'spearman');
            const fm = m.game.formationManager;
            const upEnemy = placeEnemy(m, 1, 5, 90); // center up 第 4 格
            fm.checkAllFormations(1);
            assert(upEnemy.health < 90, 'up 楔形首次自动攻击应命中');
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '中心应锁定 up：' + q(center.autoAttackRangeLock && center.autoAttackRangeLock.direction));
            assert(!tl.autoAttackRangeLock && !tr.autoAttackRangeLock, '同组未命中的 TL/TR 不应被一起锁定');
            assert(!bl.autoAttackRangeLock && !br.autoAttackRangeLock, '非本次阵型成员不应被锁定');
            const lockedRanges = fm.getMemberAttackRanges(center);
            assert(lockedRanges.length === 2 && lockedRanges.every(c => c.col === 5), '锁定后 center 只保留 up 2 格：' + q(lockedRanges));
            assert(fm.getMemberAttackRanges(tl).length === 4 && fm.getMemberAttackRanges(tr).length === 4, '未锁成员应保持各自多方向范围（4 格）');

            // 在 center 的 down 范围放敌人、在 BL 的 left 范围放敌人；同阶段再次检测
            const downEnemy = placeEnemy(m, 8, 5, 90); // center down 范围
            const leftEnemy = placeEnemy(m, 6, 1, 90); // BL 的 left 范围（1 个成员贡献）
            fm.checkAllFormations(1);
            assert(downEnemy.health === 90, 'down 敌人不应被自动攻击（center 已锁 up，down 组其余成员范围不含 (8,5)），HP=' + downEnemy.health);
            assert(leftEnemy.health < 90, 'left 楔形应由未锁定的 BL 贡献 left 范围攻击');
            assert(center.autoAttackRangeLock.direction === 'up', 'center 锁定应保持 up');
            assert(bl.autoAttackRangeLock && bl.autoAttackRangeLock.direction === 'left', 'BL 首次自动攻击后锁 left');
            assert(!tl.autoAttackRangeLock && !tr.autoAttackRangeLock, 'TL/TR 未参与本次命中，不应被同步锁定');
            assert(!br.autoAttackRangeLock, 'BR（right/down）仍未自动攻击，不应被锁定');
            return `首次 up 仅 center 锁 up（TL/TR 未锁）；center 范围 8→2；down 攻击被抑制；left 仅由 BL 命中并只锁 BL；TL/TR/BR 未锁`;
        } finally { m.dispose(); }
    });

    await check('F6 锁定有效期：当前 + 下一行动阶段有效，第 3 个行动阶段失效后重新按首次自动攻击锁定', async () => {
        const m = newMatch();
        try {
            const { center } = placeX(m, 'spearman');
            const fm = m.game.formationManager;
            const upEnemy = placeEnemy(m, 1, 5, 90);
            fm.checkAllFormations(1);
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '初始应锁 up');
            assert(center.autoAttackRangeLock.expiresAtPhase === 1 && center.autoAttackRangeLock.createdAtPhase === 0, '锁定时段应为 phase 0→1：' + q({ c: center.autoAttackRangeLock.createdAtPhase, e: center.autoAttackRangeLock.expiresAtPhase }));
            // 移走敌人，避免回合切换时再次自动攻击干扰阶段测试
            m.game.grid[1][5] = null;
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 endTurn 失败');
            assert(m.currentPlayerId === 2, '应轮到 P2');
            assert(fm.getAutoAttackLock(center) && fm.getAutoAttackLock(center).direction === 'up', '下一行动阶段（P2）锁定仍应有效');
            assert((await m.applyIntent(2, { type: 'endTurn' })).ok, 'P2 endTurn 失败');
            assert(m.currentPlayerId === 1 && m.round === 2, '应回到 P1 第 2 回合');
            assert(!fm.getAutoAttackLock(center), '第 3 个行动阶段（新回合 P1）锁定应失效并清除');
            assert(!center.autoAttackRangeLock, '失效后单位字段应清空');
            // 新阶段在 down 范围放敌人：应能重新首次自动攻击并锁 down
            const downEnemy = placeEnemy(m, 8, 5, 90);
            fm.checkAllFormations(1);
            assert(downEnemy.health < 90, '锁定失效后 down 方向应重新可自动攻击');
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'down', '重新锁定应为 down：' + q(center.autoAttackRangeLock && center.autoAttackRangeLock.direction));
            return `阶段0 锁 up；阶段1(P2) 仍有效；阶段2(P1 R2) 失效清除；重新自动攻击锁 down（expires=${center.autoAttackRangeLock.expiresAtPhase}）`;
        } finally { m.dispose(); }
    });

    await check('F7 阵型解散/重组：移除成员→锁定清除；恢复同一成员后不沿用旧锁，重新首次自动攻击', async () => {
        const m = newMatch();
        try {
            const { center, tl } = placeX(m, 'spearman');
            const fm = m.game.formationManager;
            const upEnemy = placeEnemy(m, 1, 5, 90);
            fm.checkAllFormations(1);
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '前置：应锁 up');
            // 移除 TL：up/left 两个楔形解散；center 的候选集合改变 → 解散旧锁
            m.game.grid[4][4] = null;
            fm.refreshRegistry();
            assert(!center.autoAttackRangeLock, '阵型解散后 center 锁定应清除');
            assert(!tl.autoAttackRangeLock, '被移除成员的锁定应清除');
            // 恢复同一成员：仍不应恢复旧锁（需重新计算）
            m.game.grid[4][4] = tl;
            fm.refreshRegistry();
            assert(!center.autoAttackRangeLock, '阵型重组后不应沿用旧锁');
            // 放 down 敌人；up 组本阶段已攻击过（门禁仍在），down 组未用 → 重新首次自动攻击锁 down
            const downEnemy = placeEnemy(m, 8, 5, 90);
            fm.checkAllFormations(1);
            assert(downEnemy.health < 90, '重组后 down 方向应可自动攻击');
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'down', '重组后重新锁定的方向应为 down，实际 ' + q(center.autoAttackRangeLock && center.autoAttackRangeLock.direction));
            return '移除 TL → 锁定清空；恢复 TL → 仍无锁；重新自动攻击锁 down';
        } finally { m.dispose(); }
    });

    await check('F8 自动攻击锁定持久化：完整快照 / 续玩恢复 / SaveCodec 紧凑存档均保留', async () => {
        const m = newMatch();
        let m2 = null;
        try {
            const { center } = placeX(m, 'spearman');
            placeEnemy(m, 1, 5, 90);
            m.game.formationManager.checkAllFormations(1);
            assert(center.autoAttackRangeLock && center.autoAttackRangeLock.direction === 'up', '前置锁定失败');
            const snap = m.snapshot();
            const saved = snap.save.pieces.find(p => p.id === center.id);
            assert(saved && saved.autoAttackRangeLock && saved.autoAttackRangeLock.direction === 'up', '完整快照未保存 autoAttackRangeLock');
            assert(!('cells' in saved.autoAttackRangeLock), '长矛锁不应把绝对 cells 作为固定范围保存：' + q(saved.autoAttackRangeLock));
            m2 = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard', resumeState: snap });
            const restored = m2.unitById(center.id);
            const rlock = m2.game.formationManager.getAutoAttackLock(restored);
            assert(rlock && rlock.direction === 'up' && rlock.kind === 'spearman_wedge', '续玩恢复后锁定丢失/错误：' + q(rlock));
            assert(!('cells' in rlock), '续玩恢复后长矛锁仍不应带绝对 cells：' + q(rlock));
            const restoredRanges = m2.game.formationManager.getMemberAttackRanges(restored);
            assert(restoredRanges.length === 2 && restoredRanges.every(c => c.col === 5), '续玩恢复后应按当前位置算出 up 2 格：' + q(restoredRanges));
            // SaveCodec 紧凑序列化
            const SaveCodec = gv('SaveCodec');
            const compact = SaveCodec.serializePieceCompact(center);
            const decoded = SaveCodec.deserializePieceCompact(compact);
            assert(decoded.autoAttackRangeLock && decoded.autoAttackRangeLock.direction === 'up', 'SaveCodec 紧凑存档未保留锁定');
            assert(!('cells' in decoded.autoAttackRangeLock), 'SaveCodec 紧凑存档不应带绝对 cells');
            return 'snapshot/续玩恢复 up 锁（相对范围仍为 2 格）；SaveCodec 紧凑序列化保留方向';
        } finally { m.dispose(); if (m2) m2.dispose(); }
    });

    await check('F9 剑兵 X 形传统阵：中心同时属于 4 个候选传统阵型；自动攻击后锁定首个阵型范围（formationOwned）', async () => {
        const m = newMatch();
        try {
            const { center, tl, tr, bl, br } = placeX(m, 'sword_warrior');
            const fm = m.game.formationManager;
            const fs = fm.getFormationsForPiece(center.id).filter(f => f.kind === 'sword_traditional');
            assert(fs.length === 4, '中心应属于 4 个候选剑兵传统阵，实际 ' + fs.length);
            const options = fm.getAttackOptionsForPiece(center);
            assert(options.length === 4 && options.every(o => o.formationOwned && o.cells.length > 0), '中心应有 4 个阵型归属攻击范围选项：' + q(options.map(o => ({ k: o.kind, n: o.cells.length, own: o.formationOwned }))));
            // (4,5) 位于左上-中心、右上-中心两对的 formationAttackCells 中
            const enemy = placeEnemy(m, 4, 5, 90);
            fm.checkAllFormations(1);
            assert(enemy.health < 90, '剑兵传统阵首次自动攻击应命中 (4,5)');
            const lock = center.autoAttackRangeLock;
            assert(lock && lock.kind === 'sword_traditional' && lock.formationOwned === true, '中心应锁定到一个剑兵传统阵范围：' + q(lock && { k: lock.kind, own: lock.formationOwned }));
            assert(lock.cells.length === 8, '该传统阵锁定范围应来自 Formation 的 formationAttackCells（8 格），实际 ' + lock.cells.length);
            assert(tl.autoAttackRangeLock && tr.autoAttackRangeLock, '参与首次自动攻击的角应一起锁定');
            assert(fm.getAttackOptionsForPiece(center).length === 4, '锁定后候选阵型仍然有效（不会删除其它候选阵型）');
            return `中心 4 个候选剑兵阵 → 首次自动攻击锁 ${lock.direction}（formationOwned，${lock.cells.length} 格）；候选仍 4 个`;
        } finally { m.dispose(); }
    });

    await check('F10 民夫 X 形传统阵：中心 4 个候选传统阵；自动攻击锁定首对范围，其它对由未锁角续打并各自锁定', async () => {
        const m = newMatch();
        try {
            const { center, tl, tr, bl, br } = placeX(m, 'civilian');
            const fm = m.game.formationManager;
            const fs = fm.getFormationsForPiece(center.id).filter(f => f.kind === 'civilian_traditional');
            assert(fs.length === 4, '民夫中心应属于 4 个候选传统阵，实际 ' + fs.length);
            const options = fm.getAttackOptionsForPiece(center);
            assert(options.length === 4 && options.every(o => o.formationOwned && o.cells.length === 2), '中心应有 4 个各 2 格的民夫阵范围选项');
            const eTop = placeEnemy(m, 4, 5, 90); // 位于 TL-中心 / TR-中心 两对的攻击格
            fm.checkAllFormations(1);
            assert(eTop.health < 90, '顶部民夫传统阵首次自动攻击应命中 (4,5)');
            const lock = center.autoAttackRangeLock;
            assert(lock && lock.kind === 'civilian_traditional' && lock.formationOwned && lock.cells.length === 2, '中心应锁定一个民夫传统阵（2 格）：' + q(lock && { k: lock.kind, n: lock.cells.length }));
            assert(tl.autoAttackRangeLock && tr.autoAttackRangeLock, '参与首次自动攻击的角应锁定');
            assert(!bl.autoAttackRangeLock && !br.autoAttackRangeLock, '底部未参战成员不应被锁');
            assert(fm.getFormationsForPiece(center.id).filter(f => f.kind === 'civilian_traditional').length === 4, '锁定后中心候选阵型仍为 4（仅范围锁定，不是删阵型）');
            const eBottom = placeEnemy(m, 6, 5, 90); // 位于 BL-中心 / BR-中心 两对的攻击格
            fm.checkAllFormations(1);
            assert(eBottom.health < 90, '底部民夫传统阵应由未锁定的 BL/BR 命中');
            assert(center.autoAttackRangeLock.cells.length === 2 && center.autoAttackRangeLock.cells[0].row === 4, '中心应保持首次锁定的顶部 2 格范围');
            assert(bl.autoAttackRangeLock && br.autoAttackRangeLock, 'BL/BR 首次自动攻击后各自锁定其阵型范围');
            return `中心 4 候选 → 锁 ${lock.cells.map(c => c.row + ',' + c.col).join('/')}；顶部命中；底部由 BL/BR 续打并锁各自阵型；中心锁不变`;
        } finally { m.dispose(); }
    });

    console.log('\n' + '─'.repeat(52));
    console.log(`候选阵型/自动攻击锁定测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
