#!/usr/bin/env node
/**
 * bugfix_sword_light_test.js — 2026-12-23 turn93 回归：
 *  1) zd07：剑兵攻击范围恢复「整格 100% 蓝色半透明 + 圆角 + zIndex5」（不是 4px 蓝点）
 *  2) zd07/ege2：滚动投影多副本下框选命中（主投影离屏时仍按可见副本 rect 入选；不误选）
 *  3) ege2：真实点击 2px 抖动不被误判成框选拖动
 *  4) 2m92：光武附体服务端同步结算 + 广播 card_fx 实际落点（确定性，与客户端预测一致）
 *  5) 2m92：客户端播放陨石动画期间暂存权威快照，动画结束后只应用一次（不提前/不重复扣血）
 *  6) 2m92：对手端收到 card_fx 后播动画；无 DOM/无头环境不崩
 *
 * 用法：node tests/bugfix_sword_light_test.js
 */
'use strict';

const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const { AuthoritativeMatch } = require('../server/engine/match.js');

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const d = await fn();
        passed++;
        console.log('  OK    ' + name + (d ? ' — ' + d : ''));
    } catch (e) {
        failed++;
        console.log('  FAIL  ' + name + ' — ' + (e && e.message || e));
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

(async () => {
    console.log('\n剑兵多选/攻击范围显示 + 光武附体动画 回归测试\n' + '='.repeat(56));

    await check('01 剑兵攻击范围 baseStyle：整格 100% 蓝色块（非蓝点）', async () => {
        const SwordWarriorManager = g('SwordWarriorManager');
        const mk = (player, row, col, id) => ({ id, type: 'sword_warrior', player, row, col, name: id, health: 8, isDead: false });
        const a = mk(2, 5, 48, 'sw_a'), b = mk(2, 6, 49, 'sw_b'), c = mk(2, 5, 25, 'sw_c');
        const grid = Array.from({ length: 30 }, () => new Array(50).fill(null));
        grid[a.row][a.col] = a; grid[b.row][b.col] = b; grid[c.row][c.col] = c;
        const cells = [];
        const game = {
            grid, gridSizeX: 50, gridSizeY: 30,
            getCellElement(row, col) {
                const el = g('document').createElement('div');
                el.className = 'cell'; el.dataset.row = String(row); el.dataset.col = String(col);
                cells.push(el);
                return el;
            },
            formationManager: null
        };
        const mgr = new SwordWarriorManager(game);
        assert(mgr.formationManager === undefined || mgr.formationManager === null, '');
        assert(typeof mgr.showAttackIndicators === 'function', '缺 showAttackIndicators');
        const n = mgr.showAttackIndicators([a, b]);
        assert(n > 0 && mgr.attackIndicators.length === n, '应创建剑兵范围指示器，实际 ' + n);
        const ind = mgr.attackIndicators[0];
        assert(ind.className === 'attack-indicator sword-attack', 'className 不对：' + ind.className);
        const st = ind.style;
        assert(st.left === '0' && st.top === '0', '应贴合格子左上，实际 left=' + st.left + ' top=' + st.top);
        assert(st.width === '100%' && st.height === '100%', '应铺满整格，实际 ' + st.width + ' × ' + st.height + '（这条失败即旧 4px 蓝点回归）');
        assert(st.borderRadius === '4px', '圆角应为 4px，实际 ' + st.borderRadius);
        assert(String(st.zIndex) === '5', 'zIndex 应为 5，实际 ' + st.zIndex);
        assert(/rgba\(0,\s*150,\s*255/.test(st.backgroundColor || ''), '底色应保持蓝色半透明，实际 ' + st.backgroundColor);
        assert(/rgba\(0,\s*150,\s*255/.test(st.border || ''), '边框应保持蓝色，实际 ' + st.border);
        return `${n} 格范围，尺寸 ${st.width}×${st.height}，圆角 ${st.borderRadius}，zIndex ${st.zIndex}`;
    });

    await check('02 滚动投影多副本框选：主投影离屏、可见副本在框内时仍选中剑兵', async () => {
        const MouseHandler = g('MouseHandler');
        const doc = g('document');
        const mkEl = (left, top, w, h, id) => ({
            dataset: { pieceId: id }, className: 'piece',
            getBoundingClientRect() { return { left, top, width: w, height: h, right: left + w, bottom: top + h }; }
        });
        const container = { addEventListener() {}, getBoundingClientRect() { return { left: 180, top: 109, width: 800, height: 592, right: 980, bottom: 701 }; } };
        const offscreenPrimary = mkEl(-982, 276, 26, 26, 'sword_p2');   // copy 0 主投影：相机右移后离屏
        const visibleCopy1 = mkEl(618, 276, 26, 26, 'sword_p2_p1');      // copy 1 可视副本
        const visibleCopy1b = mkEl(586, 276, 26, 26, 'other_p2_p1');
        const oldQS = doc.querySelector, oldQSA = doc.querySelectorAll;
        const oldGameGet = null;
        const batchCalls = [];
        const piece = { id: 'sword_p2', type: 'sword_warrior', player: 2, row: 5, col: 26, isDead: false };
        const grid = Array.from({ length: 30 }, () => new Array(50).fill(null));
        grid[5][26] = piece;
        const game = {
            gridSizeX: 50, gridSizeY: 30, grid,
            playerManager: { currentPlayerId: 2 },
            selectedPiece: null, selectedPieces: [],
            selectionManager: { batchSelect(list) { batchCalls.push(list.map(p => p.id)); game.selectedPieces = list.slice(); } },
            cardManager: { usingCard: null },
            binarySearchDummy: true
        };
        doc.querySelector = (sel) => {
            if (String(sel).includes('.game-container')) return container;
            if (String(sel).includes('data-row="5"') && String(sel).includes('data-col="26"')) return null;
            return null;
        };
        doc.querySelectorAll = (sel) => {
            const s = String(sel);
            if (s.includes('.pieces-layer .piece[data-row="5"][data-col="26"]')) return [offscreenPrimary, visibleCopy1];
            return [];
        };
        try {
            const mh = new MouseHandler(game);
            mh.clearSelectionEffect = () => {};
            game.getPieceElement = () => offscreenPrimary;
            // 框选区域(相对容器)覆盖可视副本 [618..644]（容器坐标 438..464）→ 436..470, 160..200
            mh.selectionStart = { x: 436, y: 160 };
            mh.selectionEnd = { x: 470, y: 200 };
            mh.updateSelectedPieces();
            assert(batchCalls.length === 1 && batchCalls[0].includes('sword_p2'), '主投影离屏但可见副本在框内应选中：' + q(batchCalls));
            // 框选不覆盖任何副本：不得误选
            mh.selectionStart = { x: 10, y: 10 }; mh.selectionEnd = { x: 40, y: 40 };
            mh.updateSelectedPieces();
            assert(batchCalls.length === 2 && batchCalls[1].length === 0, '框外不得误选：' + q(batchCalls));
            // 极小框(<5px)不触发选区
            mh.selectionStart = { x: 440, y: 160 }; mh.selectionEnd = { x: 442, y: 162 };
            mh.updateSelectedPieces();
            assert(batchCalls.length === 3 && batchCalls[2].length === 0, '过小框选不应选中：' + q(batchCalls));
            return '主投影离屏(-982) + 副本1可见(618) → 命中选中；框外/小框不误选';
        } finally {
            doc.querySelector = oldQS; doc.querySelectorAll = oldQSA;
        }
    });

    await check('03 点击 2px 抖动不被误判为拖动（拖动阈值使用 clientX/Y 同坐标系）', async () => {
        const MouseHandler = g('MouseHandler');
        const container = { addEventListener() {}, getBoundingClientRect() { return { left: 180, top: 109, width: 800, height: 592, right: 980, bottom: 701 }; } };
        const doc = g('document');
        const oldQS = doc.querySelector;
        doc.querySelector = (sel) => String(sel).includes('.game-container') ? container : null;
        try {
            const mh = new MouseHandler({ cardManager: { usingCard: null }, mapWindowManager: null });
            mh.updateSelection = () => {};
            mh.createSelectionBox = () => {};
            mh.handleMouseDown({ clientX: 229, clientY: 289, ctrlKey: false, preventDefault() {}, stopPropagation() {} });
            mh.handleMouseMoveGlobal({ clientX: 231, clientY: 291 });
            assert(mh.isDragging === false, '2px 抖动应为点击而非拖动，isDragging=' + mh.isDragging);
            mh.handleMouseMoveGlobal({ clientX: 240, clientY: 289 });
            assert(mh.isDragging === true, '>5px 应判为拖动');
            return '容器 left=180：2px 抖动 isDragging=false，9px 拖动 isDragging=true';
        } finally { doc.querySelector = oldQS; }
    });

    await check('04 光武附体（服务端权威）：同步结算 + 广播 25 格 card_fx 实际落点 + 确定性计划', async () => {
        const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
        const game = m.game;
        try {
            game.fogOfWarManager.fogEnabled = false;
            game.playerManager.currentPlayerId = 1;
            for (let r = 0; r < game.gridSizeY; r++) for (let c = 0; c < game.gridSizeX; c++) game.grid[r][c] = null;
            const Unit = g('Unit');
            for (let i = 0; i < 12; i++) {
                const u = new Unit(2, 10 + Math.floor(i / 4), 30 + (i % 4), 'sword_warrior');
                u.id = 'fx_stub_' + i; u.health = u.maxHealth = 30; u.isDead = false;
                game.grid[u.row][u.col] = u;
                game.aliveUnits && game.aliveUnits.add && game.aliveUnits.add(u);
                game.unitRegistry && game.unitRegistry.add && game.unitRegistry.add(u);
            }
            game.playerManager.currentPlayerId = 1;
            game.playerManager.players[1].actionPoints = 20;
            game.cardManager.playerCards[1] = ['light_possession'];
            const lm = game.cardManager.cardTypes['light_possession'];
            const before = game.grid[10][30].health;
            const plan = lm.computeStrikePlan(game, 1);
            assert(plan && plan.strikeCells && plan.strikeCells.length === 25, '确定性计划应取 25 格：' + (plan && plan.strikeCells && plan.strikeCells.length));
            // 并用同样状态独立再算一次，结果一致
            const plan2 = lm.computeStrikePlan(game, 1);
            assert(q(plan.strikeCells) === q(plan2.strikeCells), '同局面两次计划应一致（确定性 PRNG）');
            const r = await m.applyIntent(1, { type: 'playCard', cardId: 'light_possession', index: 0 });
            assert(r.ok, '出牌应成功：' + q({ code: r.code, err: r.error }));
            assert(m.actionPoints()[1] === 8 && game.cardManager.playerCards[1].length === 0, 'AP/手牌不对：' + q({ ap: m.actionPoints()[1], hand: game.cardManager.playerCards[1] }));
            assert(game.grid[10][30].health < before || game.grid[10][30].isDead, '陨石应同步造成伤害');
            const fx = (r.events || []).filter(e => e.op === 'card_fx');
            assert(fx.length === 25, '应广播 25 条 card_fx（实际落点），实际 ' + fx.length);
            const got = fx.map(e => e.data.row + ',' + e.data.col).sort();
            const want = plan.strikeCells.map(c => c.row + ',' + c.col).sort();
            assert(q(got) === q(want), '广播落点应与确定性计划一致');
            assert(fx.every(e => e.data.kind === 'light_possession' && e.data.player === 1 && e.data.duration > 0), 'card_fx 数据结构不对');
            // 可见性过滤：对手只能收到其视野内的格子（用 visibility grid 调 filterEventsForPlayer 验证不抛错）
            assert(typeof m.filterEventsForPlayer === 'function', '缺 filterEventsForPlayer');
            const filtered = m.filterEventsForPlayer(2, r.events || []);
            assert(Array.isArray(filtered), 'filterEventsForPlayer 应返回数组');
            return `25 格 card_fx 广播；同步扣血 ${before}→${game.grid[10][30].isDead ? 'dead' : game.grid[10][30].health}；AP20→8`;
        } finally { m.dispose(); }
    });

    await check('05 施放端：动画期间权威快照被暂存，动画结束后只应用一次（不提前结算/不重复扣血）', async () => {
        const CardManager = g('CardManager');
        const cm = Object.create(CardManager.prototype);
        const applied = [];
        const fakeGame = { _flushingCardFxSnapshot: false, appliedSnapshots: applied, applyAuthoritySnapshot(p) { applied.push(p); } };
        cm.game = fakeGame;
        cm.cardTypes = {
            light_possession: { showMeteorEffect(game, cells) { cm._fxCalls = (cm._fxCalls || 0) + 1; cm._fxCells = cells.slice(); } }
        };
        const cells = [{ row: 5, col: 25 }, { row: 5, col: 26 }, { row: 6, col: 49 }];
        cm._beginLocalCardFx(cm.cardTypes.light_possession, cells, 140);
        assert(cm._fxCalls === 1 && cm._fxCells.length === 3, '应立刻播放陨石动画：' + q({ calls: cm._fxCalls }));
        const payload = { snapshot: { save: { stamp: 1 }, meta: { seq: 9 } }, reason: 'turn' };
        const deferred = cm.shouldDeferSnapshot(payload);
        assert(deferred === true, '动画期间应暂存权威快照');
        assert(applied.length === 0, '动画未结束前不得应用快照（否则提前结算）');
        // 期间又来一个快照：仍暂存最新，不重复应用
        const payload2 = { snapshot: { save: { stamp: 2 }, meta: { seq: 10 } }, reason: 'sync' };
        assert(cm.shouldDeferSnapshot(payload2) === true && applied.length === 0, '动画期间第二个快照也应暂存');
        await sleep(420);
        assert(applied.length === 1, '动画结束应恰好应用 1 次快照，实际 ' + applied.length);
        assert(applied[0] === payload2, '应应用动画结束后最新暂存的快照');
        assert(fakeGame._flushingCardFxSnapshot === false, '应用后应复位 flush 标志');
        assert(cm.shouldDeferSnapshot({ snapshot: { save: {}, meta: {} } }) === false, '动画结束后新快照不应再被暂存');
        return '动画中 2 帧快照均暂存；~300ms 后仅应用最新 1 次';
    });

    await check('06 对手端：收到 card_fx 落点事件 → 播动画并延迟应用快照', async () => {
        const CardManager = g('CardManager');
        const cm = Object.create(CardManager.prototype);
        const applied = [];
        const fakeGame = { _flushingCardFxSnapshot: false, applyAuthoritySnapshot(p) { applied.push(p); } };
        cm.game = fakeGame;
        cm.cardTypes = {
            light_possession: { showMeteorEffect(game, cells) { cm._remoteFx = cells.slice(); } }
        };
        // 模拟服务端 authority_events 批量到达（按对手视野过滤后的部分落点）
        for (const [row, col] of [[5, 48], [6, 49], [5, 25]]) cm.handleRemoteCardFx({ kind: 'light_possession', row, col, player: 2, duration: 140 });
        const payload = { snapshot: { save: { stamp: 'remote' }, meta: { seq: 21 } }, reason: 'turn' };
        assert(cm.shouldDeferSnapshot(payload) === true, '对手端动画期间也应暂存快照');
        assert(applied.length === 0, '对手端动画未结束不得提前结算');
        await sleep(600);
        assert(applied.length === 1 && applied[0] === payload, '对手端动画结束应恰好应用 1 次快照：' + applied.length);
        assert(cm._remoteFx && cm._remoteFx.length === 3, '对手端应播放 3 格陨石动画：' + q(cm._remoteFx));
        return '收到 3 条 card_fx → 动画 3 格 → 快照暂存 → 结束后应用 1 次';
    });

    await check('07 光武附体本地（非在线）：先播动画、800ms 后结算且只结算一次', async () => {
        const LightPossessionCard = g('LightPossessionCard');
        const card = new LightPossessionCard();
        const shown = [];
        card.showMeteorEffect = (game, cells) => shown.push(cells.length);
        let applyCount = 0;
        const units = [];
        const grid = Array.from({ length: 30 }, () => new Array(50).fill(null));
        for (let i = 0; i < 6; i++) {
            const u = { id: 'loc_' + i, type: 'sword_warrior', player: 2, row: 10, col: 30 + i, health: 30, maxHealth: 30, isDead: false };
            grid[u.row][u.col] = u; units.push(u);
        }
        const game = {
            isServerMode: false, isOnlineMode: false, authorityMode: false,
            grid, gridSizeX: 50, gridSizeY: 30,
            turnManager: { roundNumber: 3 }, playerManager: { currentPlayerId: 1 },
            aliveUnits: null, structureManager: null,
            updateGameInfo() {}, checkGameEnd() {},
            checkAndHandleDeath(row, col) { const p = grid[row][col]; if (p) { p.isDead = true; applyCount++; } },
            updateHealthBar() {}
        };
        const plan = card.computeStrikePlan(game, 1);
        assert(plan && plan.strikeCells.length === 25, '本地计划应 25 格');
        const cardManager = { usingCard: null };
        const ok = card.apply(game, cardManager);
        assert(ok !== false, '本地 apply 应成功');
        assert(shown.length === 1 && shown[0] === 25, '本地应立即播放 25 格陨石动画：' + q(shown));
        assert(units.every(u => u.health === 30 && !u.isDead), '动画结束前不得结算伤害');
        await sleep(950);
        assert(units.some(u => u.health < 30 || u.isDead), '800ms 后应结算伤害');
        const after = units.map(u => `${u.id}:${u.health}:${u.isDead}`).join('|');
        await sleep(300);
        assert(units.map(u => `${u.id}:${u.health}:${u.isDead}`).join('|') === after, '不得重复结算');
        return '先播 25 格动画；800ms 前无伤；800ms 后一次性结算';
    });

    console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
