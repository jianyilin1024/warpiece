#!/usr/bin/env node
/**
 * bugfix_crossbow_wind_test.js — 2026-12-23 晚 BUG 4xvi
 * 「弩手上弦后，下一回合会自动重置为未上弦状态。」
 * 根因：上弦只在客户端本地 setCrossbowmanState(1)，没有给权威端发意图；下一回合权威快照 state=0 把本地状态冲掉。
 * 修复：客户端上弦发送 crossbowWind 意图；服务端 _doCrossbowWind 持久化 state=1 + 本回合已上弦锁；跨回合保留 state。
 * 残余（2026-12-24 玩家确认仍存在）：逻辑 state 已保留，但权威快照触发 reloadAllPieces 重绘时，
 * UnitRenderer._renderCrossbowman 无条件把动画帧重设为 crossbow_1（松弦），玩家仍看到「回到未上弦」。
 * 补齐：静态重绘必须按 crossbowmanState 选帧——1 画 crossbow_6（满弦），0/缺省画 crossbow_1。
 * 用法：node tests/bugfix_crossbow_wind_test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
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

    const makeFlashReader = () => {
        const { sandbox } = H.boot();
        const UR = H.globalValue(sandbox, 'UnitRenderer');
        const doc = H.globalValue(sandbox, 'document');
        return (unitData, player = 2) => {
            const el = doc.createElement('div');
            UR.render(el, unitData, player);
            return (el.children || []).find(c => c && c.className === 'crossbow-flash') || null;
        };
    };
    const isFrame = (flash, n) => {
        const src = flash && (flash.src || (flash.getAttribute && flash.getAttribute('src')) || '');
        return new RegExp(`crossbow_${n}\\.png$`).test(String(src));
    };

    await check('C4 跨回合快照反序列化后重绘：state=1 画满弦帧 crossbow_6，0/缺省画松弦帧 crossbow_1，朝向保持', async () => {
        const m = makeWorkingCrossbowMatch();
        try {
            const { g, xbow } = await startBattle(m);
            const w = await m.applyIntent(2, { type: 'crossbowWind', from: { row: 14, col: 40 } });
            assert(w.ok === true, '上弦失败：' + q(w));
            assert((await m.applyIntent(2, { type: 'endTurn' })).ok, 'P2 结束回合失败');
            assert((await m.applyIntent(1, { type: 'endTurn' })).ok, 'P1 结束回合失败');
            const save = m.snapshotFor(2).save;
            const pd = (save.pieces || []).find(p => p.id === xbow.id);
            assert(pd && pd.crossbowmanState === 1, '权威快照 state 应为 1：' + q(pd && { s: pd.crossbowmanState, p: pd.crossbowmanSpacePressedThisTurn }));
            const restored = g.saveManager.deserializePiece(pd);
            assert(restored.crossbowmanState === 1, '客户端反序列化后 state 应为 1：' + restored.crossbowmanState);
            const readFlash = makeFlashReader();
            const loaded = readFlash(restored, 2);
            assert(isFrame(loaded, 6), '上弦快照重绘应显示满弦帧 crossbow_6，实际 ' + q(loaded && loaded.src));
            const expectedRot = { right: 'rotate(0deg)', down: 'rotate(90deg)', left: 'rotate(180deg)', up: 'rotate(270deg)' }[restored.direction || 'right'];
            assert(loaded.style.transform === expectedRot, '满弦重绘不应丢失朝向：期望 ' + expectedRot + '，实际 ' + loaded.style.transform);
            const unloaded = readFlash(Object.assign({}, restored, { crossbowmanState: 0, direction: 'left' }), 2);
            assert(isFrame(unloaded, 1), 'state=0 重绘应为松弦帧 crossbow_1，实际 ' + q(unloaded && unloaded.src));
            const legacy = readFlash({ type: 'crossbowman', player: 2, direction: 'up' }, 2);
            assert(isFrame(legacy, 1) && legacy.style.transform === 'rotate(270deg)', '缺省 state/up 方向重绘错误：' + q(legacy && { src: legacy.src, t: legacy.style.transform }));
            return '权威快照 state=1 → 反序列化 state=1 → crossbow_6.png；state=0/旧档 → crossbow_1.png';
        } finally { m.dispose(); }
    });

    await check('C5 实盘 4xvi 快照复核：上弦弩手（客户端 state=1）重绘为满弦，不再被画成松弦', async () => {
        const snapFile = path.join(__dirname, '..', '.out', 'qa', 'bugs-turn107', 'bug-4xvi.json');
        if (!fs.existsSync(snapFile)) return '（无本机实盘快照，跳过；核心断言见 C4）';
        const j = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
        assert(j.bug && j.bug.id === 'bug-20261223-131120-4xvi', '快照不是 4xvi');
        const pieces = (j.bug.snapshot.save && j.bug.snapshot.save.pieces) || [];
        const loadedPd = pieces.find(p => p.type === 'crossbowman' && p.crossbowmanState === 1);
        assert(loadedPd, '实盘快照缺少 state=1 的弩手');
        const readFlash = makeFlashReader();
        assert(isFrame(readFlash(loadedPd, loadedPd.player), 6), '实盘 state=1 弩手重绘仍显示松弦帧');
        const unloadedPd = pieces.find(p => p.type === 'crossbowman' && p.crossbowmanState === 0);
        if (unloadedPd) assert(isFrame(readFlash(unloadedPd, unloadedPd.player), 1), '实盘 state=0 弩手重绘应为松弦帧');
        return `实盘 ${loadedPd.id} state=1 → crossbow_6.png；同局另一弩手 state=0 → crossbow_1.png`;
    });

    console.log('\n' + '-'.repeat(60));
    console.log(`弩手上弦跨回合回归结果: ${results.length - failed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
