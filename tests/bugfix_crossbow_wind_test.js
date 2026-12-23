#!/usr/bin/env node
/**
 * bugfix_crossbow_wind_test.js — 2026-12-23 晚 BUG 4xvi
 * 「弩手上弦后，下一回合会自动重置为未上弦状态。」
 * 根因：上弦只在客户端本地 setCrossbowmanState(1)，没有给权威端发意图；下一回合权威快照 state=0 把本地状态冲掉。
 * 修复：客户端上弦发送 crossbowWind 意图；服务端 _doCrossbowWind 持久化 state=1 + 本回合已上弦锁；跨回合保留 state。
 * 用法：node tests/bugfix_crossbow_wind_test.js
 */
'use strict';
const H = require('./headless_smoke');
const { AuthoritativeMatch } = require('../server/engine/match');

const results = [];
let failed = 0;
async function check(name, fn) {
    try { const d = await fn(); results.push({ name, ok: true }); console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; results.push({ name, ok: false, error: e.message }); console.log('  FAIL  ' + name + ' — ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

function makeWorkingCrossbowMatch() {
    return new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
}
async function startBattle(m, p2Row = 14, p2Col = 40, includeKnight = false) {
    const g = m.game;
    g.isPreparationPhase = false;
    g.simultaneousPreparation = false;
    g.playerManager.currentPlayerId = 2;
    g.playerManager.players[2].actionPoints = 8;
    const xbow = g.placePiece(p2Row, p2Col, 2, 'crossbowman');
    const target = g.placePiece(10, 34, 1, 'sword_warrior');
    const knight = includeKnight ? g.placePiece(p2Row, p2Col - 2, 1, 'knight') : null;
    return { g, xbow, target, knight };
}

(async () => {
    console.log('\n弩手上弦跨回合保持 / 在线权威同步回归（4xvi）');
    console.log('='.repeat(60));

    await check('C1 客户端上弦：本地 state=1 且发送 1 条 crossbowWind intent（不再只本地改状态）', async () => {
        const { sandbox } = H.boot();
        const CrossbowManager = H.globalValue(sandbox, 'CrossbowmanManager');
        const sent = [];
        const mgr = Object.create(CrossbowManager.prototype);
        mgr.attackingCrossbowmen = new Set();
        mgr.startReload = () => {};
        const piece = { type: 'crossbowman', player: 1, row: 14, col: 40, crossbowmanState: 0, crossbowmanSpacePressedThisTurn: false, health: 6 };
        mgr.game = {
            selectedPiece: { row: 14, col: 40 },
            grid: Array.from({ length: 30 }, () => new Array(50).fill(null)),
            playerManager: { currentPlayerId: 1 }, displayManager: { showMessage() {} },
            isOnlineMode: true, authorityMode: true, onlineSync: { _receiving: false },
            onlineBattle: { connected: true, sendIntent(i) { sent.push(i); } },
            statusManager: { hasStatus: () => false }
        };
        mgr.game.grid[14][40] = piece;
        const ok = mgr.handleSpaceKey();
        assert(ok === true, '上弦应成功');
        assert(piece.crossbowmanState === 1 && piece.crossbowmanSpacePressedThisTurn === true, '本地状态应为已上弦/本回合已上弦：' + q(piece));
        assert(sent.length === 1 && sent[0].type === 'crossbowWind' && sent[0].from.row === 14 && sent[0].from.col === 40, '应发 1 条 crossbowWind intent：' + q(sent));
        // 同回合再按空格：旧流程（无目标）不得重复上弦/重复发 intent
        const ok2 = mgr.handleSpaceKey();
        assert(ok2 === false, '已上弦且无目标时不应再次上弦');
        assert(sent.length === 1, '不得重复发 crossbowWind：' + q(sent));
        return 'state0→1 + intent=' + q(sent[0]);
    });

    await check('C2 权威 crossbowWind：接受并持久化 state=1/本回合锁；同回合重复/错误单位被拒且无副作用', async () => {
        const m = makeWorkingCrossbowMatch();
        const { g, xbow, knight } = await startBattle(m);
        const r = await m.applyIntent(2, { type: 'crossbowWind', from: { row: 14, col: 40 } });
        assert(r.ok === true && r.accepted && r.accepted.state === 1, '上弦应被接受：' + q(r));
        const mgr = g.crossbowmanManager;
        assert(mgr.getCrossbowmanState(xbow) === 1, '权威 state 应为1');
        assert(xbow.crossbowmanSpacePressedThisTurn === true, '本回合上弦锁应为 true');
        const dup = await m.applyIntent(2, { type: 'crossbowWind', from: { row: 14, col: 40 } });
        assert(dup.ok === false && dup.code === 'already_loaded', '重复上弦应被拒 already_loaded：' + q(dup));
        const wrong = await m.applyIntent(2, { type: 'crossbowWind', from: { row: 10, col: 34 } });
        assert(wrong.ok === false && (wrong.code === 'no_piece' || wrong.code === 'bad_unit'), '非己方/非弩手应被拒：' + q(wrong));
        return 'state=1 accepted；重复=' + dup.code + '；他人单位=' + wrong.code;
    });

    await check('C3 跨回合保持：上弦后结束回合→对手回合快照→再回己方回合，state 仍=1 且本回合可发射', async () => {
        const m = makeWorkingCrossbowMatch();
        const { g, xbow, target } = await startBattle(m, 14, 40, false);
        // P2 上弦
        const w = await m.applyIntent(2, { type: 'crossbowWind', from: { row: 14, col: 40 } });
        assert(w.ok === true, 'P2 上弦失败：' + q(w));
        // P2 结束回合 → P1 回合
        const e1 = await m.applyIntent(2, { type: 'endTurn' });
        assert(e1.ok === true, 'P2 endTurn 失败：' + q(e1));
        assert(g.playerManager.currentPlayerId === 1, '应轮到 P1');
        // P1 回合快照里弩手 state 必须仍为 1（供客户端恢复；不再被重置为0）
        const snapP1 = m.snapshotFor(2, { reason: 'turn' });
        const sv1 = snapP1 && snapP1.save;
        const x1 = sv1 && (sv1.pieces || []).find(p => p.id === xbow.id);
        assert(x1 && x1.crossbowmanState === 1, 'P1 回合的 P2 快照里弩手应仍为上弦 state=1：' + q(x1 && { s: x1.crossbowmanState, p: x1.crossbowmanSpacePressedThisTurn }));
        // P1 结束回合 → 回到 P2
        const e2 = await m.applyIntent(1, { type: 'endTurn' });
        assert(e2.ok === true, 'P1 endTurn 失败：' + q(e2));
        assert(g.playerManager.currentPlayerId === 2, '应回到 P2');
        assert(g.crossbowmanManager.getCrossbowmanState(xbow) === 1, '回到 P2 后权威 state 应仍=1');
        assert(xbow.crossbowmanSpacePressedThisTurn === false, '新回合上弦锁应已清（可发射）');
        const snapP2 = m.snapshotFor(2, { reason: 'turn' });
        const x2 = snapP2 && snapP2.save && (snapP2.save.pieces || []).find(p => p.id === xbow.id);
        assert(x2 && x2.crossbowmanState === 1, 'P2 回合快照弩手 state 仍=1：' + q(x2 && x2.crossbowmanState));
        // 下一回合真正发射：朝右 16 格，目标 (10,34) 不在同排；把目标移到同排 (14,44) 再攻击
        g.grid[10][34] = null; target.row = 14; target.col = 44; g.grid[14][44] = target; if (target.occupiedCells) target.occupiedCells = [{ row: 14, col: 44 }];
        const atk = await m.applyIntent(2, { type: 'attack', from: { row: 14, col: 40 }, target: { row: 14, col: 44 } });
        assert(atk.ok === true, '上弦后下一回合发射应被接受：' + q(atk));
        assert(xbow.crossbowmanState === 0, '发射后 state 回0');
        assert(target.health < 8, '目标应受伤（发射生效）：hp=' + target.health);
        return `P2上弦→P1回合快照 state=1→P2回合仍 state=1→发射 accepted, 目标 HP 8→${target.health}`;
    });

    console.log('\n' + '-'.repeat(60));
    console.log(`弩手上弦跨回合回归结果: ${results.length - failed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
