/**
 * engine_match_test.js — 服务端权威对局引擎测试（不渲染、无浏览器、无 WebSocket）
 *
 * 验证：建局、快照、移动/攻击/结束回合/布阵的权威执行、各类非法意图被拒、
 *      拒绝时回传快照、胜负标记。
 *
 * 用法：node tests/engine_match_test.js
 */
'use strict';
const { skipPrep, readyPrep } = require('./_prep_helpers');

const { AuthoritativeMatch } = require('../server/engine/match');

let passed = 0;
let failed = 0;

const pendingChecks = [];
function check(name, fn) {
    const task = (async () => {
        try {
            const detail = fn === undefined ? undefined : await fn();
            passed++;
            console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
        } catch (e) {
            failed++;
            console.log(`  ❌ ${name}  — ${e.message}`);
        }
    })();
    pendingChecks.push(task);
    return task;
}

function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}

async function main() {
    console.log('\n服务端权威引擎测试\n' + '='.repeat(46));

    /* ── 1. 建局 ── */
    const match = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const game = match.game;

    check('建局：地图与单位就绪', () => {
        const units = match.publicUnits();
        const p1 = units.filter(u => u.player === 1).length;
        const p2 = units.filter(u => u.player === 2).length;
        assert(game.gridSizeX === 50 && game.gridSizeY === 30, `地图尺寸异常 ${game.gridSizeX}x${game.gridSizeY}`);
        assert(p1 > 0 && p2 > 0, `双方单位缺失 p1=${p1} p2=${p2}`);
        return `${game.gridSizeX}x${game.gridSizeY}，P1 ${p1} / P2 ${p2} 个单位`;
    });

    check('开局：玩家1先手、有行动点', () => {
        assert(match.currentPlayerId === 1, `当前玩家应为 1，实际 ${match.currentPlayerId}`);
        assert(game.playerManager.getActionPoints(1) > 0, '玩家1没有行动点');
        return `AP=${game.playerManager.getActionPoints(1)} 回合=${match.round}`;
    });

    check('快照包含完整存档与元信息', () => {
        const snap = match.snapshot();
        assert(snap.save, '没有存档数据');
        assert(Array.isArray(snap.save.grid) && snap.save.grid.length === 30, '存档网格不完整');
        assert(snap.save.pieces.length === match.publicUnits().length, '存档单位数与运行时不符');
        assert(snap.meta.currentPlayerId === 1 && snap.meta.phase === 'battle', '元信息不对');
        return `${JSON.stringify(snap).length} 字节`;
    });

    check('防作弊：权威快照按玩家视野过滤单位/对手手牌', () => {
        const fog = game.fogOfWarManager;
        assert(fog && fog.fogEnabled && fog.canvas, '服务器迷雾未启用，无法验证过滤');
        const cols = game.gridSizeX, rows = game.gridSizeY;
        const full = match.snapshot();
        const visibleFor = (pid) => {
            const grid = fog.computeFogGridFor(pid);
            const visible = new Set();
            full.save.pieces.forEach((p, i) => {
                if (p.player === pid) return;
                const cells = (p.occupiedCells && p.occupiedCells.length) ? p.occupiedCells : [{ row: p.row, col: p.col }];
                if (cells.some(c => c.row >= 0 && c.row < rows && c.col >= 0 && c.col < cols && grid[c.row * cols + c.col] === 1)) {
                    visible.add(i);
                }
            });
            return visible;
        };
        const s1 = match.snapshotFor(1);
        const s2 = match.snapshotFor(2);
        assert(s1.save && s2.save, '过滤快照缺 save');
        const own1Full = full.save.pieces.filter(p => p.player === 1).length;
        const own1 = s1.save.pieces.filter(p => p.player === 1).length;
        assert(own1 === own1Full, `P1 己方单位丢失 ${own1}/${own1Full}`);
        const expectEnemy1 = full.save.pieces.filter((p, i) => p.player === 2 && visibleFor(1).has(i)).length;
        const gotEnemy1 = s1.save.pieces.filter(p => p.player === 2).length;
        assert(gotEnemy1 === expectEnemy1, `P1 视野内敌方单位 ${gotEnemy1}，应为 ${expectEnemy1}`);
        assert(s1.save.fogOfWar && s1.save.fogOfWar.fogGrid, '过滤快照缺迷雾网格');
        assert(Array.isArray(s1.save.cards[2]) && s1.save.cards[2].length === 0, '对手手牌仍下发');
        const own2Full = full.save.pieces.filter(p => p.player === 2).length;
        const own2 = s2.save.pieces.filter(p => p.player === 2).length;
        assert(own2 === own2Full, `P2 己方单位丢失 ${own2}/${own2Full}`);
        return `P1 看到敌方 ${gotEnemy1} 个 / P2 快照独立裁剪`;
    });

    check('原地转向：转向意图被权威接受，方向随服务器更新', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        try {
            const unit = m.publicUnits().find(u => u.player === 1);
            const dirs = ['up', 'down', 'left', 'right', 'up-left', 'up-right', 'down-left', 'down-right'];
            const dir = dirs.find(d => d !== unit.direction);
            const res = await m.applyIntent(1, {
                type: 'rotate',
                from: { row: unit.row, col: unit.col },
                direction: dir
            });
            assert(res.ok, `转向被拒：${res.code} ${res.error || ''}`);
            assert(res.accepted && res.accepted.direction === dir, '方向没有更新到服务器');
            return `${unit.direction} → ${dir}`;
        } finally {
            m.dispose();
        }
    });

    check('批量移动：多选单位作为一条 moveGroup 意图被接受', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        try {
            const grid = m.game.grid;
            const pieces = m.publicUnits().filter(u => u.player === 1);
            let chosen = null;
            for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                for (let i = 0; i < pieces.length && !chosen; i++) {
                    for (let j = i + 1; j < pieces.length; j++) {
                        const a = pieces[i], b = pieces[j];
                        const ar = a.row + dr, ac = a.col + dc;
                        const br = b.row + dr, bc = b.col + dc;
                        if (ar < 0 || ar >= m.game.gridSizeY || ac < 0 || ac >= m.game.gridSizeX) continue;
                        if (br < 0 || br >= m.game.gridSizeY || bc < 0 || bc >= m.game.gridSizeX) continue;
                        if (grid[ar][ac] || grid[br][bc]) continue;
                        chosen = [{ from: { row: a.row, col: a.col }, to: { row: ar, col: ac } },
                                  { from: { row: b.row, col: b.col }, to: { row: br, col: bc } }];
                        break;
                    }
                }
                if (chosen) break;
            }
            assert(chosen, '没有找到可同向移动的两个单位');
            const res = await m.applyIntent(1, { type: 'moveGroup', moves: chosen });
            assert(res.ok, `批量移动被拒：${res.code} ${res.error || ''}`);
            assert(res.accepted && res.accepted.moves.length >= 1, '没有报告实际移动的单位');
            return `${res.accepted.moves.length} 个单位同时移动`;
        } finally {
            m.dispose();
        }
    });

    check('投降：服务端标记结束并判对手获胜', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        try {
            const res = await m.applyIntent(1, { type: 'surrender' });
            assert(res.ok, `投降被拒：${res.code} ${res.error || ''}`);
            assert(m.finished === true && m.winner === 2, `胜负未结算 finished=${m.finished} winner=${m.winner}`);
            return 'P1 投降 → P2 获胜';
        } finally {
            m.dispose();
        }
    });

    check('布阵成阵型：进入战斗首回合移动按阵型折扣', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const a = await m.applyIntent(1, { type: 'prepPlace', row: 5, col: 5, unitType: 'civilian' });
            const b = await m.applyIntent(1, { type: 'prepPlace', row: 6, col: 6, unitType: 'civilian' });
            assert(a.ok && b.ok, `放子失败：${a.code || b.code}`);
            await skipPrep(m, 1);
            await skipPrep(m, 2);
            const unitA = m.unitById(a.accepted.pieceId);
            const unitB = m.unitById(b.accepted.pieceId);
            assert(unitA && unitB, '找不到布阵单位');
            const formations = m.game.formationManager.getFormations();
            const formation = formations.find(f => f.memberIds.includes(String(unitA.id)));
            assert(formation, '布阵成阵后注册表没有阵型：' + formations.map(f => f.kind).join(','));
            assert(unitA.turnStartFormationStatus === true, '首回合没有保存阵型状态');
            assert(unitB.turnStartFormationStatus === true, '第二名成员没有保存阵型状态');
            const cost = m.game.movementManager.getActionPointCost(unitA);
            assert(cost < 1, `首回合移动成本没有折扣：${cost}`);
            return `${formation.kind}，移动成本 ${cost}`;
        } finally {
            m.dispose();
        }
    });

    /* ── 2. 移动 ── */
    const mover = match.publicUnits().find(u => u.player === 1 && u.type === 'civilian');
    const moveTarget = (() => {
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const r = mover.row + dr;
            const c = mover.col + dc;
            const cell = game.grid[r] && game.grid[r][c];
            if (!cell) return { row: r, col: c };
        }
        return null;
    })();

    await check('移动：合法移动生效并扣行动点', async () => {
        const apBefore = game.playerManager.getActionPoints(1);
        const res = await match.applyIntent(1, {
            type: 'move',
            from: { row: mover.row, col: mover.col },
            to: moveTarget
        });
        assert(res.ok, `移动被拒：${res.code} ${res.error}`);
        const piece = match.unitById(mover.id);
        assert(piece.row === moveTarget.row && piece.col === moveTarget.col, '单位没有落到目标格');
        assert(game.playerManager.getActionPoints(1) === apBefore - 1, '行动点没有扣减');
        assert(res.events.some(e => e.op === 'move_piece'), '没有产生 move_piece 事件');
        return `${apBefore} → ${game.playerManager.getActionPoints(1)} AP，事件 ${res.events.length} 条`;
    });

    await check('移动：撞到已占用格被拒', async () => {
        const occ = match.publicUnits().find(u => u.player === 1 && u.id !== mover.id
            && Math.abs(u.row - mover.row) <= 1 && Math.abs(u.col - mover.col) <= 1
            && (u.row !== mover.row || u.col !== mover.col));
        if (!occ) return '（附近没有相邻友军，跳过）';
        const res = await match.applyIntent(1, {
            type: 'move',
            from: { row: mover.row, col: mover.col },
            to: { row: occ.row, col: occ.col }
        });
        assert(!res.ok, '移动到友军格应当被拒');
        assert(res.snapshot, '拒绝时没有回传快照');
        return res.code;
    });

    await check('移动：操作对手单位被拒', async () => {
        const enemy = match.publicUnits().find(u => u.player === 2);
        const res = await match.applyIntent(1, {
            type: 'move',
            from: { row: enemy.row, col: enemy.col },
            to: { row: enemy.row + 1, col: enemy.col }
        });
        assert(!res.ok && res.code === 'no_piece', `应被拒（no_piece），实际 ${res.code}`);
        return res.code;
    });

    await check('移动：非当前回合方操作被拒', async () => {
        const p2Unit = match.publicUnits().find(u => u.player === 2);
        const res = await match.applyIntent(2, {
            type: 'move',
            from: { row: p2Unit.row, col: p2Unit.col },
            to: { row: p2Unit.row + 1, col: p2Unit.col }
        });
        assert(!res.ok && res.code === 'not_your_turn', `应被拒（not_your_turn），实际 ${res.code}`);
        return res.code;
    });

    /* ── 3. 攻击（布阵模式摆好对阵：弓箭手 vs 近身目标） ── */
    async function setupArcherDuel() {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const g = dep.game;
        const placeArcher = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'archer' });
        if (!placeArcher.ok) throw new Error(`弓箭手放置失败: ${placeArcher.code} ${placeArcher.error}`);
        await skipPrep(dep, 1);
        const placeVictim = await dep.applyIntent(2, { type: 'prepPlace', row: 14, col: 30, unitType: 'civilian' });
        if (!placeVictim.ok) throw new Error(`目标单位放置失败: ${placeVictim.code} ${placeVictim.error}`);
        await skipPrep(dep, 2);
        const archer = dep.unitById(placeArcher.accepted.pieceId);
        const victim = dep.unitById(placeVictim.accepted.pieceId);
        if (!archer || !victim) throw new Error('放子后找不到单位');
        return { dep, g, archer, victim };
    }

    await check('攻击：远程单位命中扣血并扣行动点', async () => {
        const { dep, g, archer, victim } = await setupArcherDuel();
        // 白盒：把目标挪进射程（真实对局里由移动达成）
        g.grid[victim.row][victim.col] = null;
        victim.row = archer.row;
        victim.col = archer.col + 3;
        g.grid[victim.row][victim.col] = victim;

        const hpBefore = victim.health;
        const apBefore = g.playerManager.getActionPoints(1);
        const res = await dep.applyIntent(1, {
            type: 'attack',
            from: { row: archer.row, col: archer.col },
            target: { row: victim.row, col: victim.col }
        });
        assert(res.ok, `攻击被拒：${res.code} ${res.error}`);
        assert(victim.health < hpBefore, `目标没有掉血 ${hpBefore} → ${victim.health}`);
        assert(g.playerManager.getActionPoints(1) < apBefore, '攻击没有扣行动点');
        assert(res.events.some(e => e.op === 'attack'), '没有产生 attack 事件');
        return `HP ${hpBefore} → ${victim.health}，AP ${apBefore} → ${g.playerManager.getActionPoints(1)}，事件 ${res.events.length} 条`;
    });

    await check('攻击：空目标格被拒', async () => {
        const { dep, archer } = await setupArcherDuel();
        const res = await dep.applyIntent(1, {
            type: 'attack',
            from: { row: archer.row, col: archer.col },
            target: { row: 0, col: 0 }
        });
        assert(!res.ok, '攻击空格应当被拒');
        return res.code;
    });

    await check('攻击：非本单位被拒', async () => {
        const { dep, victim } = await setupArcherDuel();
        const res = await dep.applyIntent(1, {
            type: 'attack',
            from: { row: victim.row, col: victim.col },
            target: { row: victim.row + 1, col: victim.col }
        });
        assert(!res.ok && res.code === 'no_piece', `应被拒，实际 ${res.code}`);
        return res.code;
    });

    /* ── 4. 回合 ── */
    await check('回合：结束回合切到玩家2并广播事件', async () => {
        const res = await match.applyIntent(1, { type: 'endTurn' });
        assert(res.ok, `结束回合被拒：${res.code} ${res.error}`);
        assert(match.currentPlayerId === 2, `当前玩家应为 2，实际 ${match.currentPlayerId}`);
        assert(res.events.some(e => e.op === 'turn_end'), '没有 turn_end 事件');
        return `当前玩家=${match.currentPlayerId} 回合=${match.round}`;
    });

    await check('回合：玩家1再想结束回合被拒', async () => {
        const res = await match.applyIntent(1, { type: 'endTurn' });
        assert(!res.ok && res.code === 'not_your_turn', `应被拒，实际 ${res.code}`);
        return res.code;
    });

    await check('回合：玩家2可以正常结束回合', async () => {
        const res = await match.applyIntent(2, { type: 'endTurn' });
        assert(res.ok, `玩家2结束回合被拒：${res.code} ${res.error}`);
        assert(match.currentPlayerId === 1, `应回到玩家1，实际 ${match.currentPlayerId}`);
        return `回合=${match.round}`;
    });

    /* ── 5. 胜负 ── */
    await check('胜负：基地被打空后标记 finished 与 winner', async () => {
        const base = game.structureManager.getBase(2);
        base.health = 0;
        const res = await match.applyIntent(1, { type: 'endTurn' });
        assert(res.ok, `结束回合被拒：${res.code}`);
        assert(match.finished, '没有标记对局结束');
        assert(match.winner === 1, `胜者应为 1，实际 ${match.winner}`);
        assert(match.snapshot().meta.finished, '快照没有带结束标记');
        return `winner=${match.winner}`;
    });

    await check('结束时再发意图被拒', async () => {
        const res = await match.applyIntent(2, { type: 'endTurn' });
        assert(!res.ok && res.code === 'game_finished', `应被拒（game_finished），实际 ${res.code}`);
        return res.code;
    });

    /* ── 6. 布阵模式 ── */
    await check('抽卡：手牌满被拒；清空手牌后本回合可抽一次', async () => {
        const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const g = dep.game;
        // 开局手牌是满的（3/3）：规则上不能抽
        const fullHand = await dep.applyIntent(1, { type: 'drawCard' });
        assert(!fullHand.ok && fullHand.code === 'cannot_draw', `满手牌应被拒，实际 ${fullHand.code}`);

        // 白盒清空手牌后再抽
        g.cardManager.playerCards[1].length = 0;
        g.cardManager.hasDrawnCard = false;
        g.hasDrawnCard = false;
        const first = await dep.applyIntent(1, { type: 'drawCard' });
        assert(first.ok, `抽卡被拒：${first.code} ${first.error}`);
        assert(first.events.some(e => e.op === 'draw_card'), '没有 draw_card 事件');
        const second = await dep.applyIntent(1, { type: 'drawCard' });
        assert(!second.ok, '同一回合第二次抽卡应被拒');
        return `满手牌=${fullHand.code}，抽到后手牌 ${first.accepted.handSize} 张，再抽=${second.code}`;
    });

    await check('升级大营：扣金币升到 2 级，重复升级被拒', async () => {
        const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const g = dep.game;
        const base = g.structureManager.getBase(1);
        const goldBefore = g.playerManager.getGold(1);
        // 开局只有 32 金币，先测金币不足
        const poor = await dep.applyIntent(1, { type: 'upgradeBase' });
        assert(!poor.ok && poor.code === 'not_enough_gold', `金币不足应被拒，实际 ${poor.code}`);

        g.playerManager.players[1].gold = 500;
        const up = await dep.applyIntent(1, { type: 'upgradeBase' });
        assert(up.ok, `升级被拒：${up.code} ${up.error}`);
        assert(base.level === 2, '大营没有升到 2 级');
        assert(g.playerManager.getGold(1) === 500 - 128, `金币扣减异常：${g.playerManager.getGold(1)}`);
        assert(up.events.some(e => e.op === 'upgrade_base'), '没有 upgrade_base 事件');
        const again = await dep.applyIntent(1, { type: 'upgradeBase' });
        assert(!again.ok && again.code === 'already_upgraded', `重复升级应被拒，实际 ${again.code}`);
        return `金币 ${goldBefore}→${g.playerManager.getGold(1)}，重复升级=${again.code}`;
    });

    await check('抽卡/升级在对手回合会被拒', async () => {
        const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        await dep.applyIntent(1, { type: 'endTurn' });
        const draw = await dep.applyIntent(1, { type: 'drawCard' });
        const up = await dep.applyIntent(1, { type: 'upgradeBase' });
        assert(!draw.ok && draw.code === 'not_your_turn', `抽卡应被拒（not_your_turn），实际 ${draw.code}`);
        assert(!up.ok && up.code === 'not_your_turn', `升级应被拒（not_your_turn），实际 ${up.code}`);
        return `draw=${draw.code} upgrade=${up.code}`;
    });

    /* ── 5.x 卡牌 ── */
    async function setupCardDuel() {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const g = dep.game;
        const archer = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'archer' });
        const apprentice = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 8, unitType: 'knight_apprentice' });
        await skipPrep(dep, 1);
        // 玩家2 也放一个单位，否则布阵模式的「一方无单位即败」会立刻结束对局
        await dep.applyIntent(2, { type: 'prepPlace', row: 14, col: 40, unitType: 'civilian' });
        await skipPrep(dep, 2);
        assert(!dep.finished, '布阵结束后对局不应立刻结束');
        return { dep, g, archer, apprentice };
    }

    await check('卡牌：即时卡（阳光普照）由服务端结算', async () => {
        const { dep, g } = await setupCardDuel();
        const cm = g.cardManager;
        cm.playerCards[1] = ['sunshine'];
        g.playerManager.players[1].actionPoints = 20;
        const apBefore = g.playerManager.getActionPoints(1);
        const res = await dep.applyIntent(1, { type: 'playCard', cardId: 'sunshine', index: 0 });
        assert(res.ok, `出牌被拒：${res.code} ${res.error}`);
        assert(res.events.some(e => e.op === 'play_card'), '没有 play_card 事件');
        assert(cm.playerCards[1].length === 0, '卡牌没有离开手牌');
        const cost = res.accepted.cost;
        assert(g.playerManager.getActionPoints(1) === apBefore - cost, `行动点扣减异常：${apBefore} → ${g.playerManager.getActionPoints(1)}`);
        return `阳光普照，花费 ${cost} AP（${apBefore}→${g.playerManager.getActionPoints(1)}）`;
    });

    await check('卡牌：地图卡（战地医疗）按目标格结算', async () => {
        const { dep, g, archer } = await setupCardDuel();
        const cm = g.cardManager;
        cm.playerCards[1] = ['battle_medic'];
        g.playerManager.players[1].actionPoints = 20;
        const a = dep.unitById(archer.accepted.pieceId);
        a.health = Math.max(1, a.maxHealth - 3);
        const hpBefore = a.health;
        const res = await dep.applyIntent(1, {
            type: 'playCard', cardId: 'battle_medic', index: 0,
            target: { row: a.row, col: a.col }
        });
        assert(res.ok, `出牌被拒：${res.code} ${res.error}`);
        assert(cm.playerCards[1].length === 0, '卡牌没有离开手牌');
        return `战地医疗作用于 (${a.row},${a.col})，目标血量 ${hpBefore} → ${a.health}`;
    });

    await check('卡牌：单位卡（超凡觉醒）把骑士学徒变法师并扣金币', async () => {
        const { dep, g, apprentice } = await setupCardDuel();
        const cm = g.cardManager;
        cm.playerCards[1] = ['transcendent_awakening'];
        g.playerManager.players[1].actionPoints = 20;
        g.playerManager.players[1].gold = 100;
        const unit = dep.unitById(apprentice.accepted.pieceId);
        const res = await dep.applyIntent(1, {
            type: 'playCard', cardId: 'transcendent_awakening', index: 0,
            target: { row: unit.row, col: unit.col }
        });
        assert(res.ok, `出牌被拒：${res.code} ${res.error}`);
        assert(unit.type === 'mage', `目标没有变成法师：${unit.type}`);
        assert(g.playerManager.getGold(1) === 100 - 42, `金币扣减异常：${g.playerManager.getGold(1)}`);
        return `骑士学徒 → ${unit.type}，金币 100 → ${g.playerManager.getGold(1)}`;
    });

    await check('卡牌：不在手里 / 目标非法 / 不是你的回合 都拒绝', async () => {
        const { dep, g } = await setupCardDuel();
        const cm = g.cardManager;
        cm.playerCards[1] = [];
        const notInHand = await dep.applyIntent(1, { type: 'playCard', cardId: 'quick_action', index: 0 });
        assert(!notInHand.ok && notInHand.code === 'not_in_hand', `应被拒（not_in_hand），实际 ${notInHand.code}`);

        cm.playerCards[1] = ['battle_medic'];
        g.playerManager.players[1].actionPoints = 20;
        const noTarget = await dep.applyIntent(1, { type: 'playCard', cardId: 'battle_medic', index: 0 });
        assert(!noTarget.ok && noTarget.code === 'bad_target', `缺目标应被拒（bad_target），实际 ${noTarget.code}`);
        assert(cm.playerCards[1].length === 1, '失败后卡牌应留在手里');
        assert(g.playerManager.getActionPoints(1) === 20, '失败后行动点应退回');

        const enemyTurn = await dep.applyIntent(2, { type: 'playCard', cardId: 'battle_medic', index: 0 });
        assert(!enemyTurn.ok && enemyTurn.code === 'not_your_turn', `非当前回合应被拒，实际 ${enemyTurn.code}`);
        return `未持有=${notInHand.code}，缺目标=${noTarget.code}，非本回合=${enemyTurn.code}`;
    });

    await check('招募：基地内空位可招募（扣 3 行动点），重复位置被拒', async () => {
        const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const g = dep.game;
        const base = g.structureManager.getBase(1);
        const apBefore = g.playerManager.getActionPoints(1);
        const spot = { row: base.centerRow, col: base.centerCol };
        if (g.grid[spot.row][spot.col]) return '（基地中心被占，跳过）';

        const res = await dep.applyIntent(1, { type: 'recruit', row: spot.row, col: spot.col });
        assert(res.ok, `招募被拒：${res.code} ${res.error}`);
        assert(g.grid[spot.row][spot.col], '招募后该格没有单位');
        assert(g.playerManager.getActionPoints(1) === apBefore - 3, `行动点没有扣 3：${apBefore} → ${g.playerManager.getActionPoints(1)}`);
        assert(res.events.some(e => e.op === 'recruit'), '没有 recruit 事件');

        const again = await dep.applyIntent(1, { type: 'recruit', row: spot.row, col: spot.col });
        assert(!again.ok, '同一格重复招募应被拒');
        return `AP ${apBefore} → ${g.playerManager.getActionPoints(1)}，重复=${again.code}`;
    });

    await check('建造营火：没有大力士视野时被拒，有视野时扣金建成', async () => {
        const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const g = dep.game;
        // 先找一个空格（开局基地周围有单位占据）
        let spot = null;
        for (let r = 10; r < 20 && !spot; r++) {
            for (let c = 6; c < 14; c++) {
                if (!g.grid[r][c]) { spot = { row: r, col: c }; break; }
            }
        }
        assert(spot, '找不到空格用来建造');

        const blocked = await dep.applyIntent(1, { type: 'placeBuilding', row: spot.row, col: spot.col, buildingId: 'campfire' });
        assert(!blocked.ok && blocked.code === 'no_vision', `没有视野应被拒，实际 ${blocked.code}`);

        // 白盒：给一个「有大力士视野」的条件
        g.buildingManager.hasStrongmanInVision = () => true;
        g.playerManager.players[1].gold = 100;
        const res = await dep.applyIntent(1, { type: 'placeBuilding', row: spot.row, col: spot.col, buildingId: 'campfire' });
        assert(res.ok, `建造被拒：${res.code} ${res.error}`);
        assert(g.playerManager.getGold(1) === 100 - 6, `金币扣减异常：${g.playerManager.getGold(1)}`);
        const after = g.structureManager.getCampfireAt ? g.structureManager.getCampfireAt(spot.row, spot.col) : null;
        assert(after, '营火没有建成');
        return `(${spot.row},${spot.col}) 建成篝火，金币 100 → ${g.playerManager.getGold(1)}`;
    });

    await check('布阵模式：删除自己布下的单位会退金币', async () => {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const g = dep.game;
        const placed = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' });
        assert(placed.ok, `放兵失败：${placed.code}`);
        const goldAfterPlace = g.playerManager.getGold(1);

        const del = await dep.applyIntent(1, { type: 'deletePiece', row: 14, col: 6 });
        assert(del.ok, `删除被拒：${del.code} ${del.error}`);
        assert(!g.grid[14][6], '单位没有被删掉');
        assert(g.playerManager.getGold(1) > goldAfterPlace, `删除后没有退金币：${goldAfterPlace} → ${g.playerManager.getGold(1)}`);
        assert(del.events.some(e => e.op === 'delete_piece'), '没有 delete_piece 事件');

        const again = await dep.applyIntent(1, { type: 'deletePiece', row: 14, col: 6 });
        assert(!again.ok && again.code === 'no_piece', `空格删除应被拒，实际 ${again.code}`);
        return `金币 ${goldAfterPlace} → ${g.playerManager.getGold(1)}，重复删除=${again.code}`;
    });

    await check('布阵模式：建局进入准备阶段，双方可同时布阵', async () => {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        assert(dep.isPreparationPhase, '没有进入准备阶段');
        assert(dep.preparationPhasePlayer === 1, `准备阶段玩家字段应为 1，实际 ${dep.preparationPhasePlayer}`);
        assert(dep.game.simultaneousPreparation === true, '在线排兵布阵应启用双方同时放置');
        const p1 = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' });
        const p2 = await dep.applyIntent(2, { type: 'prepPlace', row: 14, col: 30, unitType: 'sword_warrior' });
        assert(p1.ok && p2.ok, `双方同时放子应都成功：${p1.code || p2.code}`);
        const ready2 = await skipPrep(dep, 2);
        assert(ready2.ok && dep.isPreparationPhase, '只准备一方时不应开战');
        const ready1 = await skipPrep(dep, 1);
        assert(ready1.ok && !dep.isPreparationPhase, '双方都准备后应进入战斗');
        assert(dep.currentPlayerId === 1, `开战后应由 P1 先手，实际 ${dep.currentPlayerId}`);
        dep.dispose();
        return '双方同时放子/准备 → P1 先手';
    });

    await check('布阵模式：合法放子成功、越界/占位被拒', async () => {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const ok = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' });
        assert(ok.ok, `放子被拒：${ok.code} ${ok.error}`);
        const again = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' });
        assert(!again.ok, '同一格重复放子应被拒');
        const wrongHalf = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 40, unitType: 'sword_warrior' });
        assert(!wrongHalf.ok, '越过半区放子应被拒');
        return `已放子，重复=${again.code}，越半区=${wrongHalf.code}`;
    });

    await check('布阵模式：放兵扣金币，金币不足被拒', async () => {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const g = dep.game;
        const goldBefore = g.playerManager.getGold(1);
        const ok = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' });
        assert(ok.ok, `放兵被拒：${ok.code} ${ok.error}`);
        const price = ok.accepted.price;
        assert(price > 0, `没有返回价格：${price}`);
        assert(g.playerManager.getGold(1) === goldBefore - price, `金币没有扣：${goldBefore} → ${g.playerManager.getGold(1)}`);

        g.playerManager.players[1].gold = 1;
        const poor = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 8, unitType: 'sword_warrior' });
        assert(!poor.ok && poor.code === 'not_enough_gold', `金币不足应被拒，实际 ${poor.code}`);
        return `单价 ${price}，金币 ${goldBefore} → ${g.playerManager.getGold(1)}，不足时=${poor.code}`;
    });

    await check('布阵模式：一方准备后仍可继续布阵，双方准备后开战', async () => {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const res = await skipPrep(dep, 1);
        assert(res.ok, `准备被拒：${res.code} ${res.error}`);
        assert(dep.isPreparationPhase, '只准备 P1 时不应结束布阵');
        const lateP2 = await dep.applyIntent(2, { type: 'prepPlace', row: 14, col: 30, unitType: 'civilian' });
        assert(lateP2.ok, 'P2 准备前仍可放子：' + (lateP2.code || ''));
        const res2 = await skipPrep(dep, 2);
        assert(res2.ok, `玩家2准备被拒：${res2.code}`);
        assert(!dep.isPreparationPhase, '双方准备后应结束布阵');
        assert(dep.currentPlayerId === 1, '开战后应由 P1 先手');
        const currentPlayer = dep.currentPlayerId;
        dep.dispose();
        return `结束后当前玩家=${currentPlayer}`;
    });

    await check('床弩：在线权威上一回合只能上弦一次', async () => {
        const dep = new AuthoritativeMatch({ mapName: '经典山地1.json', mode: 'deployment' });
        const placed = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'ballista' });
        assert(placed.ok, '床弩放置失败：' + (placed.code || ''));
        const placed2 = await dep.applyIntent(2, { type: 'prepPlace', row: 14, col: 40, unitType: 'civilian' });
        assert(placed2.ok, 'P2 放置失败：' + (placed2.code || ''));
        await skipPrep(dep, 1);
        await skipPrep(dep, 2);
        const from = { row: 14, col: 6 };
        const w1 = await dep.applyIntent(1, { type: 'ballistaWind', from });
        assert(w1.ok && w1.accepted.state === 1, '第一次上弦失败：' + (w1.code || '') + ' ' + (w1.error || ''));
        const w2 = await dep.applyIntent(1, { type: 'ballistaWind', from });
        assert(!w2.ok && w2.code === 'already_wound', '同一回合第二次上弦应被拒，实际 ' + w2.code);
        await dep.applyIntent(1, { type: 'endTurn' });
        await dep.applyIntent(2, { type: 'endTurn' });
        const w3 = await dep.applyIntent(1, { type: 'ballistaWind', from });
        assert(w3.ok && w3.accepted.state === 2, '下一回合上弦失败：' + (w3.code || ''));
        dep.dispose();
        return '同回合锁 / 下一回合 state 2';
    });

    await check('权威引擎维护同一套阵型注册表（服务端/客户端同一检测）', () => {
        const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const g = dep.game;
        let spot = null;
        for (let r = 5; r < g.gridSizeY - 5 && !spot; r++) {
            for (let c = 5; c < g.gridSizeX - 5 && !spot; c++) {
                let empty = true;
                for (let dr = -1; dr <= 1 && empty; dr++) {
                    for (let dc = -1; dc <= 1; dc++) {
                        if (g.grid[r + dr][c + dc]) { empty = false; break; }
                    }
                }
                if (empty) spot = { row: r, col: c };
            }
        }
        assert(spot, '地图上找不到 3x3 空位');
        const put = (type, row, col) => {
            const piece = {
                id: `registry_${type}_${row}_${col}`, type, player: 1,
                row, col, isDead: false, height: 0, direction: 'left',
                formations: new Map(), occupiedCells: [{ row, col }]
            };
            g.grid[row][col] = piece;
            return piece;
        };
        const arms = [
            put('spearman', spot.row - 1, spot.col),
            put('spearman', spot.row + 1, spot.col),
            put('spearman', spot.row, spot.col + 1)
        ];
        g.formationManager.refreshRegistry();
        const list = g.formationManager.getFormations();
        const wedge = list.find(f => f.kind === 'spearman_wedge' &&
            f.memberIds.length === 3 && f.eye && f.eye.row === spot.row && f.eye.col === spot.col);
        assert(wedge, '权威端注册表没检出长矛楔形：' + list.map(f => f.kind).join(','));
        const viaPiece = g.formationManager.getFormationForPiece(arms[0].id);
        assert(viaPiece && viaPiece.id === wedge.id, '权威端 getFormationForPiece 没找到成员');
        assert(wedge.attackCells.length === 6 && Object.keys(wedge.unitAttackRanges).length === 3, '攻击格/归属不对：dir=' + wedge.direction + ' atk=' + wedge.attackCells.length + ' ranges=' + JSON.stringify(Object.keys(wedge.unitAttackRanges)));
        for (const piece of arms) g.grid[piece.row][piece.col] = null;
        g.formationManager.refreshRegistry();
        assert(!g.formationManager.getFormations().some(f => f.kind === 'spearman_wedge'), '清掉成员后阵型应解散');
        return '服务端检出 / 攻击 6 格 / 每人 2 格 / 解散正常';
    });

    /* ── 2026-12-19：公共 BUG 对应的权威规则新增回归 ── */

    check('权威意图：盾兵 toggleShield 立盾经快照跨回合保留；重复切换/非盾兵被拒', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const place = async (pid, row, col, unitType) => {
                const r = await m.applyIntent(pid, { type: 'prepPlace', row, col, unitType });
                assert(r.ok, `放置 ${unitType} 失败：${r.code} ${r.error || ''}`);
                return m.game.grid[row][col];
            };
            const shield = await place(1, 14, 6, 'shield_bearer');
            await place(1, 15, 6, 'sword_warrior');
            await place(2, 14, 26, 'sword_warrior');
            await place(2, 15, 26, 'sword_warrior');
            await skipPrep(m, 1);
            await skipPrep(m, 2);
            assert(!m.isPreparationPhase && m.currentPlayerId === 1, '未进入战斗/P1 先手');
            let r = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 6 }, mode: 'erected' });
            assert(r.ok && r.accepted && r.accepted.shieldMode === 'erected' && r.accepted.shieldHealth === 16, 'toggleShield 未接受：' + JSON.stringify(r).slice(0, 300));
            let snap = m.snapshotFor(1);
            let sp = snap.save.pieces.find(p => p.id === shield.id);
            assert(sp && sp.shieldMode === 'erected' && sp.shield && sp.shield.health === 16, '快照未带立盾状态：' + JSON.stringify(sp && { m: sp.shieldMode, s: sp.shield }));
            assert(Array.isArray(sp.statuses) && sp.statuses.some(x => (Array.isArray(x) ? x[0] : x.type) === 'impact_resistance'), '立盾未带 impact_resistance：' + JSON.stringify(sp.statuses));
            const again = await m.applyIntent(1, { type: 'toggleShield', from: { row: 14, col: 6 }, mode: 'erected' });
            assert(!again.ok && again.code === 'already_mode', '重复切换应被拒：' + JSON.stringify({ ok: again.ok, code: again.code }));
            const wrong = await m.applyIntent(1, { type: 'toggleShield', from: { row: 15, col: 6 }, mode: 'erected' });
            assert(!wrong.ok && wrong.code === 'bad_unit', '非盾兵切换应被拒：' + JSON.stringify({ ok: wrong.ok, code: wrong.code }));
            await m.applyIntent(1, { type: 'endTurn' });
            await m.applyIntent(2, { type: 'endTurn' });
            snap = m.snapshotFor(1);
            sp = snap.save.pieces.find(p => p.id === shield.id);
            assert(m.currentPlayerId === 1 && sp.shieldMode === 'erected' && sp.shield && sp.shield.health === 16, '跨回合后立盾被自动收起：' + JSON.stringify({ cur: m.currentPlayerId, mode: sp && sp.shieldMode, sh: sp && sp.shield }));
            return 'erected/hp16/impact_resistance 经快照跨回合保持；重复/already_mode、非盾兵/bad_unit 被拒';
        } finally { m.dispose(); }
    });

    check('权威意图：轻骑兵 toggleCavalry 切骑射后 attack 命中并跨回合保持；未切模式远射被拒', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const place = async (pid, row, col, unitType) => {
                const r = await m.applyIntent(pid, { type: 'prepPlace', row, col, unitType });
                assert(r.ok, `放置 ${unitType} 失败：${r.code} ${r.error || ''}`);
                return m.game.grid[row][col];
            };
            const cav = await place(1, 14, 20, 'cavalry');
            const sword = await place(1, 15, 6, 'sword_warrior');
            const target = await place(2, 14, 25, 'sword_warrior');
            await place(2, 15, 25, 'axe_warrior');
            await skipPrep(m, 1);
            await skipPrep(m, 2);
            m.game.fogOfWarManager.fogEnabled = false;
            const hp0 = target.health;
            const pre = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(!pre.ok && pre.code === 'illegal_attack', 'melee 模式不应命中 5 格外目标：' + JSON.stringify({ ok: pre.ok, code: pre.code }));
            assert(target.health === hp0, '被拒攻击不应扣血');
            const r = await m.applyIntent(1, { type: 'toggleCavalry', from: { row: 14, col: 20 }, mode: 'archer' });
            assert(r.ok && r.accepted && r.accepted.cavalryMode === 'archer' && cav.attackPower === 6, 'toggleCavalry 未接受或攻击力未更新：' + JSON.stringify({ ok: r.ok, code: r.code, acc: r.accepted, power: cav.attackPower }).slice(0, 360));
            assert(m.actionPoints()[1] === 7, '切骑射应消耗首次移动 1 AP（未在阵型中首次移动规则），实际 ' + m.actionPoints()[1]);
            const atk = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(atk.ok && atk.accepted && atk.accepted.damaged && target.health < hp0 && atk.accepted.targetHp === target.health,
                '切骑射后攻击未命中：' + JSON.stringify({ ok: atk.ok, code: atk.code, acc: atk.accepted, hp: target.health }).slice(0, 400));
            assert(m.actionPoints()[1] === 6 && atk.events.some(e => e.op === 'attack'), '骑射 AP/事件异常：' + JSON.stringify({ ap: m.actionPoints(), ev: atk.events && atk.events.map(e => e.op) }));
            const again = await m.applyIntent(1, { type: 'attack', from: { row: 14, col: 20 }, target: { row: 14, col: 25 } });
            assert(!again.ok, '同回合同骑兵不应能射第二次');
            await m.applyIntent(1, { type: 'endTurn' });
            await m.applyIntent(2, { type: 'endTurn' });
            const snap = m.snapshotFor(1);
            const cp = snap.save.pieces.find(p => p.id === cav.id);
            assert(cp && cp.cavalryMode === 'archer' && cp.attackPower === 6, '跨回合后骑兵模式回退：' + JSON.stringify(cp && { mode: cp.cavalryMode, power: cp.attackPower }));
            const wrong = await m.applyIntent(1, { type: 'toggleCavalry', from: { row: 15, col: 6 }, mode: 'archer' });
            assert(!wrong.ok && wrong.code === 'bad_unit', '非骑兵切换应被拒');
            return `melee 远射被拒；切 archer AP8→6→攻击命中 HP ${hp0}→${target.health}/AP5；跨回合仍 archer/power6`;
        } finally { m.dispose(); }
    });

    check('权威 moveGroup 全有或全无：混合已耗尽/占用冲突整组拒绝且零位移；全员可动整组通过', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const place = async (row, col) => {
                const r = await m.applyIntent(1, { type: 'prepPlace', row, col, unitType: 'armor_destroyer' });
                assert(r.ok, '放置失败：' + (r.error || r.code));
                return m.game.grid[row][col];
            };
            const a = await place(10, 8), b = await place(10, 9), c = await place(10, 10);
            await m.applyIntent(2, { type: 'prepPlace', row: 14, col: 32, unitType: 'sword_warrior' });
            await skipPrep(m, 1);
            await skipPrep(m, 2);
            const g = m.game, mm = g.movementManager;
            const moves = [
                { from: { row: 10, col: 8 }, to: { row: 10, col: 9 } },
                { from: { row: 10, col: 9 }, to: { row: 10, col: 10 } },
                { from: { row: 10, col: 10 }, to: { row: 10, col: 11 } }
            ];
            mm.pieceMoves[c.id] = 4; // 前排已耗尽移动（speed 4）；其余可动
            const ap0 = m.actionPoints()[1];
            let r = await m.applyIntent(1, { type: 'moveGroup', moves });
            assert(!r.ok && r.code === 'illegal_move', '混合已耗尽的 moveGroup 应整组拒绝：' + JSON.stringify({ ok: r.ok, code: r.code, acc: r.accepted }));
            assert(g.grid[10][8] === a && g.grid[10][9] === b && g.grid[10][10] === c && g.grid[10][11] == null && m.actionPoints()[1] === ap0, '被拒 moveGroup 仍产生位移/扣点');
            // 复位后全组可动：链条推进一格
            mm.pieceMoves[a.id] = 0; mm.pieceMoves[b.id] = 0; mm.pieceMoves[c.id] = 0;
            mm.movedPieces = new Set();
            const ap1 = m.actionPoints()[1];
            r = await m.applyIntent(1, { type: 'moveGroup', moves });
            assert(r.ok && r.accepted && r.accepted.moves.length === 3, '全员可动 moveGroup 未全组通过：' + JSON.stringify({ ok: r.ok, code: r.code, acc: r.accepted }));
            assert(g.grid[10][9] === a && g.grid[10][10] === b && g.grid[10][11] === c && !g.grid[10][8], '全组移动后位置不对');
            assert(m.actionPoints()[1] < ap1, '全组移动应扣行动点：' + ap1 + '→' + m.actionPoints()[1]);
            return '混合耗尽→整组拒/no 位移/AP 不变；复位→3 单位链条同时 +1 格/AP ' + ap1 + '→' + m.actionPoints()[1];
        } finally { m.dispose(); }
    });

    check('权威阶段门禁：战斗中 prepPlace/prepReady/prepSkip/布阵删除全部被拒，无新单位/无退款', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
        try {
            const p1 = await m.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' });
            const p2 = await m.applyIntent(2, { type: 'prepPlace', row: 14, col: 32, unitType: 'sword_warrior' });
            assert(p1.ok && p2.ok, '前置放置失败');
            await skipPrep(m, 1);
            await skipPrep(m, 2);
            const count = m.publicUnits().length, gold1 = m.game.playerManager.getGold(1), gold2 = m.game.playerManager.getGold(2);
            const attempts = [
                [1, { type: 'prepPlace', row: 10, col: 10, unitType: 'sword_warrior' }],
                [1, { type: 'prepPlace', row: 10, col: 10, unitType: 'civilian', player: 2 }],
                [1, { type: 'prepReady' }],
                [1, { type: 'prepSkip' }],
                [2, { type: 'prepPlace', row: 10, col: 36, unitType: 'shield_bearer' }],
                [2, { type: 'prepReady' }]
            ];
            for (const [pid, intent] of attempts) {
                const r = await m.applyIntent(pid, intent);
                if (r.ok || r.code !== 'bad_phase') throw new Error(`${intent.type} (P${pid}) 战斗期应 bad_phase，实际 ${JSON.stringify({ ok: r.ok, code: r.code })}`);
            }
            // 布阵删除退款在战斗中也不可用
            const del = await m.applyIntent(1, { type: 'deletePiece', row: 14, col: 6 });
            if (del.ok || del.code !== 'bad_phase') throw new Error('战斗期 deletePiece 应 bad_phase，实际 ' + JSON.stringify({ ok: del.ok, code: del.code }));
            assert(m.publicUnits().length === count, '战斗期布阵意图改变了单位数：' + count + '→' + m.publicUnits().length);
            assert(m.game.playerManager.getGold(1) === gold1 && m.game.playerManager.getGold(2) === gold2, '战斗期布阵意图改变了金币');
            assert(m.game.grid[14][6] && m.game.grid[14][32], '战斗期布阵意图删掉了单位');
            return '6 个布阵意图 + deletePiece 全部 bad_phase；单位/金币/棋盘不变';
        } finally { m.dispose(); }
    });

    await Promise.all(pendingChecks);

    console.log('\n' + '═'.repeat(46));
    console.log(`═══ 权威引擎测试结果: ${passed} 通过 / ${failed} 失败 ═══`);
    process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
    console.error('测试异常终止:', err);
    process.exitCode = 1;
});
