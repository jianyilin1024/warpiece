#!/usr/bin/env node
/**
 * bugfix_scroll_wrap_test.js — 2026-12-23 玩家实测 5hzm「滚动联通视野/移动不环向」回归
 *
 * 玩家反馈（P2，完全平原 50×30，round1，rolling_connection 已生效）：
 *  - 贴着最右侧的单位应看到最左侧，实际看不到；
 *  - 最右侧单位向右移动无法到达最左侧。
 *
 * 真实快照根因（5hzm + 同房 2 分钟后的 zd07）：
 *  - P1 部署了 3 个 axe_warrior 在 (4,0)/(5,0)/(6,0)，round2 快照里它们的 moveDistance 仍全为 0
 *    → round1 时就在那里；P2 要移动的 (5,0) 被 axe 占据。
 *  - FogOfWarManager.revealUnitVision 用 tc = unitCol + dc 后只判 0<=tc<cols，**没有环向**
 *    → (5,49) 的视野 6 只亮 44..49，不亮 0..5；P1 三个 axe 不进 P2 fogGrid，snapshotFor(2) 也过滤掉，
 *    玩家看不到占位者，以为 (5,0) 是空位；movePiece 走 blocked 分支（且旧实现把 49→0 的方向算成向左，
 *    与按右键相反）→ 服务端 `_judge` 判定未移动 → illegal_move@seq18。
 *  - 空目标时 49→0 / 0→49 本身可被权威接受（本测试第 06 项），但旧实现：
 *      · 方向按 raw `toCol-fromCol=-49` 判成 left（按右键跨右边界却朝左）→ 本测试断言应为 right；
 *      · `isRollingMove = Math.abs(toCol-fromCol)>1` 放行任意列跳跃（49→25 一格直达）→ 本测试断言必须拒绝。
 *
 * 覆盖：
 *  A. 真实 AuthoritativeMatch + FogOfWarManager：滚动开启前后 P2 的 computeFogGridFor / updateFog /
 *     snapshotFor(2) 对 (4..6,0) 三个 axe 的可见性与下发（修复前 0 个/不可见 → 修复后 3 个可见）；
 *     反向：P1 在 (20,0) 的 axe 滚动后能看到 (20,49) 的 P2 剑兵。
 *  B. 真实权威移动：P2 49→0、0→49 双向接受（方向 right/left、tiles、AP、move_piece 事件、seq）；
 *     P1 0→49、49→0 双向接受。
 *  C. 边界占用 / 山（轻骑兵）/ 高度差 / 深水 / 浅水合法；占用被拒时不扣 AP、不发事件、不移动。
 *  D. 任意列跳跃（49→25、49→47）拒绝且零副作用；raw to.col=50 仍 bad_target。
 *  E. 续玩：m.snapshot() → 新 match.restoreState() 后 scrollingMap/环向视野/跨边界移动仍正确。
 *  F. 非滚动模式不回归：49→0 被拒、视野不环向（(5,0) 不可见、snapshot 不含 axe）、普通相邻移动正常。
 *  G. Fog 层 explored/visible：离开视野后 visible=0 但 explored 保留（合成游戏，非滚动对照）。
 *
 * 用法：node tests/bugfix_scroll_wrap_test.js
 */
'use strict';

const { boot, globalValue, makeFakeGame } = require('./headless_smoke.js');
const { AuthoritativeMatch } = require('../server/engine/match.js');
const { skipPrep } = require('./_prep_helpers');

const results = [];
async function check(name, fn) {
    try {
        const detail = await fn();
        results.push({ ok: true, name, detail });
        console.log('  OK    ' + name + (detail ? ' — ' + detail : ''));
    } catch (e) {
        results.push({ ok: false, name, detail: e.message });
        console.log('  FAIL  ' + name + ' — ' + e.message);
    }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
const q = (v) => { try { return JSON.stringify(v); } catch (_) { return String(v); } };

const { sandbox } = boot();
const G = (name) => globalValue(sandbox, name);
const FogOfWarManager = G('FogOfWarManager');

const MAP = '完全平原.json';
const W = 50, H = 30;

/** 真实权威对局：P1 三个 axe 在 (4..6,0) + (20,0)；P2 剑兵 (5,49)/(10,49)/(12,49)，轻骑兵 (14,49) */
async function setupScrollScenario(opts = {}) {
    const m = new AuthoritativeMatch({ mapName: MAP, mode: 'deployment' });
    const g = m.game;
    const place = async (pid, r, c, t) => {
        const x = await m.applyIntent(pid, { type: 'prepPlace', row: r, col: c, unitType: t });
        if (!x.ok) throw new Error(`place P${pid} ${t}@(${r},${c}) failed: ${x.code} ${x.error || ''}`);
    };
    await place(1, 4, 0, 'axe_warrior');
    await place(1, 5, 0, 'axe_warrior');
    await place(1, 6, 0, 'axe_warrior');
    await place(1, 20, 0, 'axe_warrior');
    await place(2, 5, 49, 'sword_warrior');
    await place(2, 10, 49, 'sword_warrior');
    await place(2, 12, 49, 'sword_warrior');
    await place(2, 14, 49, 'cavalry');
    const s1 = await skipPrep(m, 1);
    const s2 = await skipPrep(m, 2);
    assert(s1 && s2 && s1.ok && s2.ok, '准备阶段结束失败：' + q({ s1: s1 && s1.code, s2: s2 && s2.code }));
    assert(!g.isPreparationPhase, '前置：应进入战斗阶段');
    const e = await m.applyIntent(1, { type: 'endTurn' });
    assert(e && e.ok, 'P1 结束首回合失败：' + q(e && { code: e.code, err: e.error }));
    assert(m.currentPlayerId === 2, '前置：应轮到 P2');
    g.playerManager.players[2].actionPoints = 20;
    if (opts.scrolling !== false) {
        g.cardManager.playerCards[2] = ['rolling_connection'];
        const pc = await m.applyIntent(2, { type: 'playCard', cardId: 'rolling_connection', index: 0 });
        assert(pc && pc.ok && g.scrollingMap === true, '滚动联通未生效：' + q({ ok: pc && pc.ok, code: pc && pc.code, err: pc && pc.error }));
    }
    return { m, g };
}

function pieceList(snap) {
    return (snap.save.pieces || []).map(p => ({ player: p.player, type: p.type, row: p.row, col: p.col, id: p.id }));
}
function p1At(snap, row, col) {
    return pieceList(snap).some(p => p.player === 1 && p.row === row && p.col === col);
}
const ap = (m, pid) => m.actionPoints()[pid];

/* ───────────────────────── 测试 ───────────────────────── */
(async () => {
    console.log('\n滚动联通：环向视野 / 跨边界移动 / 边界占用·地形 / 任意跳跃拒绝 回归（真实权威 + Fog）');
    console.log('='.repeat(78));

    await check('01 视野（非滚动对照）：未开滚动时 P2 (5,49) 看不到 (4..6,0) 的三个 axe；snapshotFor(2) 不含它们，snapshotFor(1) 含', async () => {
        const { m, g } = await setupScrollScenario({ scrolling: false });
        const fog = g.fogOfWarManager;
        assert(fog && fog.fogEnabled === true, '前置：服务器迷雾应开启');
        const grid = fog.computeFogGridFor(2);
        assert(grid, 'computeFogGridFor(2) 应返回网格');
        for (const [r, c] of [[4, 0], [5, 0], [6, 0]]) {
            assert(grid[r * W + c] === 0, `非滚动模式 (${r},${c}) 不应在 P2 视野内（实际 ${grid[r * W + c]}）`);
        }
        assert(grid[5 * W + 49] === 1, 'P2 自身 (5,49) 应可见');
        const s2 = m.snapshotFor(2), s1 = m.snapshotFor(1);
        assert(!p1At(s2, 5, 0) && !p1At(s2, 4, 0) && !p1At(s2, 6, 0), '非滚动快照不应下发隐藏的 3 个 axe');
        assert(p1At(s1, 5, 0), 'P1 自己的 axe 必须在 P1 快照中');
        m.dispose();
        return '非滚动：P2 视野/快照均无 (4..6,0)；P1 快照有';
    });

    await check('02 视野（滚动 5hzm 场景）：P2 (5,49) 环向看到 (4..6,0) 的三个 axe；computeFogGridFor + updateFog + snapshotFor(2) 均可见/下发', async () => {
        const { m, g } = await setupScrollScenario();
        const fog = g.fogOfWarManager;
        const grid = fog.computeFogGridFor(2);
        for (const [r, c] of [[4, 0], [5, 0], [6, 0]]) {
            assert(grid[r * W + c] === 1, `滚动后 P2 应看到 (${r},${c})（环向视野 6；实际 ${grid[r * W + c]}）`);
        }
        // 环向边界另一侧同样成立：dc 负向的 44..49 与 dc 正向的 0..5 都在视野内，更远的 6/43 不在
        assert(grid[5 * W + 5] === 1, 'P2 (5,49) 环向应看到 (5,5)（右侧 6 格）');
        assert(grid[5 * W + 6] === 0, 'P2 (5,49) 不应看到 (5,6)（超视野 7 格）');
        assert(grid[5 * W + 43] === 1, 'P2 (5,49) 应看到 (5,43)（左侧 6 格）');
        assert(grid[5 * W + 42] === 0, 'P2 (5,49) 不应看到 (5,42)（超视野 7 格）');
        assert(grid[5 * W + 44] === 1, 'P2 (5,49) 应看到 (5,44)');
        // updateFog（客户端/服务端共用的当前视角计算）+ isCellVisible/isCellExplored
        g.onlinePlayerId = 2;
        fog.updateFog();
        assert(fog.isCellVisible(5, 0) === true, 'updateFog 后 isCellVisible(5,0) 应为 true');
        assert(fog.isCellExplored(5, 0) === true, 'updateFog 后 isCellExplored(5,0) 应为 true');
        // 权威快照按环向视野过滤：3 个 axe 必须下发
        const s2 = m.snapshotFor(2);
        const axes = pieceList(s2).filter(p => p.player === 1 && (p.row === 4 || p.row === 5 || p.row === 6) && p.col === 0);
        assert(axes.length === 3, 'snapshotFor(2) 应下发 (4..6,0) 三个 axe，实际 ' + axes.length + '：' + q(pieceList(s2)));
        const s2Grid = s2.save.fogOfWar && s2.save.fogOfWar.fogGrid;
        assert(s2Grid && s2Grid[5] && s2Grid[5][0] && s2Grid[5][0].visible === true, 'P2 快照 fogGrid[5][0] 应为 visible');
        // 反向：P1 在 (20,0) 的 axe（视野 6）滚动后应看到 (20,49) 的 P2 剑兵（列距 1 环向）
        const grid1 = fog.computeFogGridFor(1);
        assert(grid1[20 * W + 49] === 1, 'P1 (20,0) 应环向看到 (20,49)，实际 ' + grid1[20 * W + 49]);
        const s1 = m.snapshotFor(1);
        assert(pieceList(s1).some(p => p.player === 2 && p.row === 10 && p.col === 49), 'P1 快照应下发 (10,49) 的 P2 剑兵（环向可见）');
        m.dispose();
        return 'P2 看到并收到 3 个 axe；P1 看到并收到 (10,49) 剑兵；fog 5/6/43/44 边界正确';
    });

    await check('03 续玩：snapshot() → restoreState() 后 scrollingMap 保留；环向视野仍看到 3 个 axe；跨边界 49→0 仍被接受', async () => {
        const { m, g } = await setupScrollScenario();
        const full = m.snapshot();
        assert(full && full.save && full.meta, 'snapshot() 应返回 save+meta');
        const m2 = new AuthoritativeMatch({ mapName: MAP, mode: 'deployment' });
        const meta = m2.restoreState({ save: full.save, meta: full.meta });
        assert(meta && m2.game.scrollingMap === true, 'restoreState 后 scrollingMap 丢失');
        const g2 = m2.game;
        const grid = g2.fogOfWarManager.computeFogGridFor(2);
        assert(grid[5 * W + 0] === 1 && grid[4 * W + 0] === 1 && grid[6 * W + 0] === 1, '续玩后 P2 环向视野丢失 (4..6,0)');
        const s2 = m2.snapshotFor(2);
        assert(p1At(s2, 5, 0) && p1At(s2, 4, 0) && p1At(s2, 6, 0), '续玩后 snapshotFor(2) 未下发 3 个 axe');
        const r = await m2.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 0 } });
        assert(r.ok, '续玩后 49→0 跨边界移动应被接受：' + q({ code: r.code, err: r.error }));
        assert(g2.grid[10][0] && g2.grid[10][0].player === 2 && g2.grid[10][0].direction === 'right', '续玩后 49→0 落点/方向错误');
        assert(g2.grid[10][49] === null, '续玩后旧位置 (10,49) 应清空');
        m2.dispose(); m.dispose();
        return 'restoreState 保留 scrollingMap；P2 视野/快照仍含 3 axe；49→0 接受且落点 (10,0) 朝右';
    });

    await check('04 滚动移动 P2 双向：49→0（按右键）接受且方向=right、AP-1、事件/seq/tile 正确；0→49（按左键）接受且方向=left、二次移动免费', async () => {
        const { m, g } = await setupScrollScenario();
        const seq0 = m.seq;
        const ap0 = ap(m, 2);
        const mover = g.grid[10][49];
        assert(mover && mover.player === 2 && mover.type === 'sword_warrior', '前置：P2 剑兵应在 (10,49)');
        const cost = g.movementManager.getActionPointCost(mover);
        let r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 0 } });
        assert(r.ok, '49→0 应被权威接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.grid[10][0] === mover && g.grid[10][49] === null, '49→0 后网格不一致');
        assert(mover.row === 10 && mover.col === 0, '49→0 后单位坐标应为 (10,0)，实际 ' + q({ row: mover.row, col: mover.col }));
        assert(mover.direction === 'right', '向右跨右边界后方向应为 right（旧实现按 raw -49 算成 left），实际 ' + mover.direction);
        assert(ap(m, 2) === ap0 - cost, `49→0 应扣 ${cost} AP：${ap0} → ${ap(m, 2)}`);
        assert(r.seq === seq0 + 1, '49→0 应推进 seq：' + seq0 + ' → ' + r.seq);
        const mvEv = (r.events || []).find(e => e.op === 'move_piece');
        assert(mvEv && mvEv.data.pieceId === mover.id && mvEv.data.fromRow === 10 && mvEv.data.fromCol === 49
            && mvEv.data.toRow === 10 && mvEv.data.toCol === 0, 'move_piece 事件坐标错误：' + q(mvEv && mvEv.data));
        assert((r.events || []).every(e => e.op === 'move_piece' || e.op === 'turn_end' || e.op === 'play_card'),
            '49→0 不应产生回合/攻击等额外事件：' + q((r.events || []).map(e => e.op)));
        // 0→49：按左键（环向 -1）
        const ap1 = ap(m, 2);
        r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 0 }, to: { row: 10, col: 49 } });
        assert(r.ok, '0→49 应被权威接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.grid[10][49] === mover && g.grid[10][0] === null && mover.col === 49, '0→49 后落点错误：' + q({ row: mover.row, col: mover.col }));
        assert(mover.direction === 'left', '向左跨左边界后方向应为 left，实际 ' + mover.direction);
        assert(ap(m, 2) === ap1, '同一单位本回合第二次移动不应再扣 AP：' + ap1 + ' → ' + ap(m, 2));
        const mvEv2 = (r.events || []).find(e => e.op === 'move_piece');
        assert(mvEv2 && mvEv2.data.fromCol === 0 && mvEv2.data.toCol === 49 && mvEv2.data.direction === 'left',
            '0→49 move_piece 事件错误：' + q(mvEv2 && mvEv2.data));
        // 记录移动次数已 +2（上限 3）
        assert((g.movementManager.pieceMoves[mover.id] || 0) === 2, '跨边界两次移动后 pieceMoves 应为 2，实际 ' + g.movementManager.pieceMoves[mover.id]);
        m.dispose();
        return `P2 49→0 方向 right/AP-${cost}/事件 toCol=0/seq+1；0→49 方向 left 且免费；两次后 pieceMoves=2`;
    });

    await check('05 滚动移动 P1 双向：P1 (20,0) → 49（按左键，left）→ 0（按右键，right）均被权威接受', async () => {
        const { m, g } = await setupScrollScenario();
        // 先让 P2 结束回合，轮到 P1
        const et = await m.applyIntent(2, { type: 'endTurn' });
        assert(et.ok, 'P2 结束回合失败：' + q(et && { code: et.code, err: et.error }));
        assert(m.currentPlayerId === 1, '前置：应轮到 P1');
        const mover = g.grid[20][0];
        assert(mover && mover.player === 1 && mover.type === 'axe_warrior', '前置：P1 axe 应在 (20,0)');
        let r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 0 }, to: { row: 20, col: 49 } });
        assert(r.ok, 'P1 0→49 应被接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.grid[20][49] === mover && g.grid[20][0] === null && mover.col === 49, 'P1 0→49 落点错误：' + q({ row: mover.row, col: mover.col }));
        assert(mover.direction === 'left', 'P1 按左键跨左边界方向应为 left，实际 ' + mover.direction);
        const ev = (r.events || []).find(e => e.op === 'move_piece');
        assert(ev && ev.data.fromCol === 0 && ev.data.toCol === 49, 'P1 0→49 事件错误：' + q(ev && ev.data));
        r = await m.applyIntent(1, { type: 'move', from: { row: 20, col: 49 }, to: { row: 20, col: 0 } });
        assert(r.ok, 'P1 49→0 应被接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.grid[20][0] === mover && g.grid[20][49] === null && mover.col === 0, 'P1 49→0 落点错误：' + q({ row: mover.row, col: mover.col }));
        assert(mover.direction === 'right', 'P1 按右键跨右边界方向应为 right，实际 ' + mover.direction);
        m.dispose();
        return 'P1 0→49（left）/ 49→0（right）均接受；tile/方向正确';
    });

    await check('06 边界占用：P2 (5,49) 向右撞上 P1 (5,0) 的 axe → 被拒 illegal_move，不移动/不扣 AP/不推 seq；且该 axe 在 P2 视野内已可见', async () => {
        const { m, g } = await setupScrollScenario();
        const s2 = m.snapshotFor(2);
        assert(p1At(s2, 5, 0), '前置：占用者 (5,0) axe 应已对 P2 可见/下发（否则就是 5hzm 的视野根因）');
        const piece = g.grid[5][49];
        assert(piece && piece.player === 2, '前置：P2 单位应在 (5,49)');
        const ap0 = ap(m, 2), seq0 = m.seq;
        const dir0 = piece.direction;
        const r = await m.applyIntent(2, { type: 'move', from: { row: 5, col: 49 }, to: { row: 5, col: 0 } });
        assert(!r.ok && r.code === 'illegal_move', '占用目标的跨边界移动应被拒 illegal_move：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(piece.row === 5 && piece.col === 49 && g.grid[5][49] === piece && g.grid[5][0] && g.grid[5][0].player === 1,
            '被拒后位置/网格不应改变');
        assert(ap(m, 2) === ap0, '被拒后 AP 不应变化：' + ap0 + ' → ' + ap(m, 2));
        assert(m.seq === seq0, '被拒不应推进 seq：' + seq0 + ' → ' + m.seq);
        assert(!(r.events && r.events.length), '被拒不应产生事件：' + q(r.events));
        // 目标是已可见的敌人 → 玩家按“撞到占用”处理；若朝右已是默认朝向则直接零消耗返回
        assert(dir0 === 'right', '前置：P2 剑兵默认朝右（撞右键目标方向一致 → 无转向消耗）');
        assert((g.movementManager.pieceMoves[piece.id] || 0) === 0, '已朝右时撞占用不应计移动步数');
        m.dispose();
        return '占用 → illegal_move；位置/AP/seq/事件零变化；占用者可见（不再误以为空位）';
    });

    await check('07 边界地形：轻骑兵进山被拒、高度差 2 被拒、深水被拒（均零 AP/零移动）；浅水（高度差 1）跨边界合法', async () => {
        const { m, g } = await setupScrollScenario();
        // (a) 轻骑兵 → 对侧 (14,0) 山脉（高度 0，仅地形类型拦截）
        const cav = g.grid[14][49];
        assert(cav && cav.type === 'cavalry' && cav.player === 2, '前置：P2 轻骑兵应在 (14,49)');
        g.cellData[14][0] = { terrainType: 'mountain', height: 0, states: [] };
        let apC = ap(m, 2);
        let r = await m.applyIntent(2, { type: 'move', from: { row: 14, col: 49 }, to: { row: 14, col: 0 } });
        assert(!r.ok && r.code === 'illegal_move', '轻骑兵跨边界进山应被拒：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(cav.row === 14 && cav.col === 49 && g.grid[14][49] === cav && ap(m, 2) === apC, '轻骑兵进山被拒后不应移动/扣 AP');
        g.cellData[14][0] = { terrainType: 'plains', height: 0, states: [] };

        // (b) 剑兵 (12,49) → (12,0)：高度 2 的平原不可进入
        const sw = g.grid[12][49];
        assert(sw && sw.player === 2 && sw.type === 'sword_warrior', '前置：P2 剑兵应在 (12,49)');
        g.cellData[12][0] = { terrainType: 'plains', height: 2, states: [] };
        apC = ap(m, 2);
        r = await m.applyIntent(2, { type: 'move', from: { row: 12, col: 49 }, to: { row: 12, col: 0 } });
        assert(!r.ok && r.code === 'illegal_move', '高度差 2 的跨边界目标应被拒：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(sw.row === 12 && sw.col === 49 && ap(m, 2) === apC, '高度差被拒后不应移动/扣 AP');

        // (c) 深水（height -2，高差 2）不可进入
        g.cellData[12][0] = { terrainType: 'water', height: -2, states: [] };
        r = await m.applyIntent(2, { type: 'move', from: { row: 12, col: 49 }, to: { row: 12, col: 0 } });
        assert(!r.ok && r.code === 'illegal_move', '深水（高差 2）跨边界目标应被拒：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(sw.row === 12 && sw.col === 49 && ap(m, 2) === apC, '深水被拒后不应移动/扣 AP');

        // (d) 浅水（height -1，高差 1）合法，且 AP 正常扣 1、方向 right
        g.cellData[12][0] = { terrainType: 'water', height: -1, states: [] };
        const cost = g.movementManager.getActionPointCost(sw);
        r = await m.applyIntent(2, { type: 'move', from: { row: 12, col: 49 }, to: { row: 12, col: 0 } });
        assert(r.ok, '浅水（高差 1）跨边界应可进入：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.grid[12][0] === sw && sw.col === 0 && sw.direction === 'right', '浅水落点/方向错误：' + q({ row: sw.row, col: sw.col, dir: sw.direction }));
        assert(ap(m, 2) === apC - cost, '浅水移动应扣 ' + cost + ' AP：' + apC + ' → ' + ap(m, 2));
        m.dispose();
        return '山（轻骑兵）/高差2/深水均 illegal_move 且零副作用；浅水跨边界合法扣 1 AP 朝右';
    });

    await check('08 任意列跳跃拒绝：滚动模式下 49→25、49→47 均 illegal_move 且不扣 AP/不转向/不发事件；raw to.col=50 仍 bad_target', async () => {
        const { m, g } = await setupScrollScenario();
        const piece = g.grid[10][49];
        assert(piece && piece.player === 2, '前置：P2 剑兵应在 (10,49)');
        assert(g.grid[10][25] === null && g.grid[10][47] === null, '前置：(10,25)/(10,47) 应为空');
        const ap0 = ap(m, 2), seq0 = m.seq, dir0 = piece.direction;
        for (const targetCol of [25, 47]) {
            const r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: targetCol } });
            assert(!r.ok && r.code === 'illegal_move', `49→${targetCol} 任意跳跃应被拒 illegal_move：` + q({ ok: r.ok, code: r.code, err: r.error }));
            assert(piece.row === 10 && piece.col === 49 && g.grid[10][49] === piece, `49→${targetCol} 被拒后不应移动`);
            assert(g.grid[10][targetCol] === null, `49→${targetCol} 被拒后目标格应仍为空`);
            assert(piece.direction === dir0, `49→${targetCol} 被拒后不应转向`);
            assert(ap(m, 2) === ap0, `49→${targetCol} 被拒后 AP 不应变化：` + ap0 + ' → ' + ap(m, 2));
            assert(m.seq === seq0, `49→${targetCol} 被拒不应推进 seq`);
            assert(!(r.events && r.events.length), `49→${targetCol} 被拒不应产生事件：` + q(r.events));
            assert((g.movementManager.pieceMoves[piece.id] || 0) === 0, `49→${targetCol} 被拒不应计移动步数`);
        }
        // raw to.col=50 仍按越界拒绝（客户端必须发换算后的 0）
        const r50 = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 50 } });
        assert(!r50.ok && r50.code === 'bad_target', 'raw to.col=50 应为 bad_target：' + q({ ok: r50.ok, code: r50.code }));
        assert(piece.col === 49 && ap(m, 2) === ap0, 'raw 50 被拒后不应移动/扣 AP');
        m.dispose();
        return '49→25 / 49→47 均 illegal_move 零副作用；raw 50 → bad_target';
    });

    await check('09 非滚动模式不回归：49→0 / 0→49 均被拒（不能瞬移）；普通相邻移动 (10,49)→(10,48) 正常；环向视野仍关闭', async () => {
        const { m, g } = await setupScrollScenario({ scrolling: false });
        assert(g.scrollingMap === false, '前置：scrollingMap 应 false');
        const piece = g.grid[10][49];
        const ap0 = ap(m, 2);
        let r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 0 } });
        assert(!r.ok && r.code === 'illegal_move', '非滚动 49→0 应被拒（不能瞬移）：' + q({ ok: r.ok, code: r.code }));
        assert(piece.col === 49 && ap(m, 2) === ap0, '非滚动 49→0 被拒后不应移动/扣 AP');
        const grid = g.fogOfWarManager.computeFogGridFor(2);
        assert(grid[5 * W + 0] === 0, '非滚动迷雾不应环向（(5,0) 不可见）');
        r = await m.applyIntent(2, { type: 'move', from: { row: 10, col: 49 }, to: { row: 10, col: 48 } });
        assert(r.ok, '非滚动普通相邻移动 49→48 应接受：' + q({ ok: r.ok, code: r.code, err: r.error }));
        assert(g.grid[10][48] === piece && piece.col === 48 && piece.direction === 'left', '普通相邻移动后位置/方向错误：' + q({ row: piece.row, col: piece.col, dir: piece.direction }));
        m.dispose();
        return '非滚动 49→0 拒绝；相邻 49→48 接受且朝左；视野不环向';
    });

    await check('10 Fog 层 explored/visible 语义（滚动）：环向看到左列 → 离开视野后 visible=0 但 explored 保留', async () => {
        // 合成游戏：无 canvas 依赖，直接驱动真实 FogOfWarManager.updateFog/computeFogGridFor
        const game = makeFakeGame(sandbox);
        game.gridSizeX = W; game.gridSizeY = H;
        game.grid = Array.from({ length: H }, () => new Array(W).fill(null));
        game.scrollingMap = true;
        game.isPreparationPhase = false;
        game.isOnlineMode = false;
        game.aiAccelerated = false;
        game.turnManager = { isDaytime: true, _isAITurn: () => false };
        game.playerManager = { currentPlayerId: 1 };
        game.structureManager = { getBase: () => null, getTrainingCampsByPlayer: () => [], getCampfiresByPlayer: () => [] };
        const unit = { id: 'u1', player: 1, type: 'sword_warrior', row: 5, col: 49, moveSpeed: 3, isDead: false, occupiedCells: [{ row: 5, col: 49 }] };
        game.getAlivePieces = (player) => (player === 1 ? [unit] : []);
        const fog = new FogOfWarManager(game);
        // 无 DOM canvas：注入最小层 + 网格尺寸，避免 initializeFog 依赖真实画布
        fog._gridRows = H; fog._gridCols = W;
        fog._ensureGrids();
        fog.canvas = { width: 0, height: 0, style: {} };
        fog.ctx = { clearRect() {}, fillRect() {}, fillStyle: '' };
        fog.unitCanvas = { width: 0, height: 0, style: {} };
        fog.unitCtx = { clearRect() {}, fillRect() {}, fillStyle: '' };
        fog.fogEnabled = true;
        fog.updateFog();
        assert(fog.isCellVisible(5, 0) === true, '滚动：单位在 (5,49) 时应环向看到 (5,0)');
        assert(fog.isCellExplored(5, 0) === true, '滚动：环向看到的 (5,0) 应写入 explored');
        assert(fog.isCellVisible(5, 6) === false && fog.isCellExplored(5, 6) === false, '(5,6) 超视野应不可见且未探索');
        // 单位移到 (5,44)：环向到 (5,0) 的距离为 6（仍可见）；移到 (5,43)：距离 7 → 不可见但已探索
        unit.row = 5; unit.col = 43; unit.occupiedCells = [{ row: 5, col: 43 }];
        fog.updateFog();
        assert(fog.isCellVisible(5, 0) === false, '移到 (5,43) 后 (5,0) 应离开当前视野');
        assert(fog.isCellExplored(5, 0) === true, '离开视野后 (5,0) 应保留 explored');
        // 非滚动对照：同样单位在 (5,49) 不环向
        game.scrollingMap = false;
        unit.col = 49; unit.occupiedCells = [{ row: 5, col: 49 }];
        fog.exploredByPlayer = { 1: new Array(W * H).fill(0), 2: new Array(W * H).fill(0) };
        fog.updateFog();
        assert(fog.isCellVisible(5, 0) === false && fog.isCellExplored(5, 0) === false, '非滚动：单位在 (5,49) 不应看到/探索 (5,0)');
        return '环向可见→explored；离开视野 visible=0 但 explored=1；非滚动不环向';
    });

    const passed = results.filter(r => r.ok).length;
    const failed = results.length - passed;
    console.log('\n' + '─'.repeat(66));
    console.log('滚动联通环向视野 / 跨边界移动回归结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})();
