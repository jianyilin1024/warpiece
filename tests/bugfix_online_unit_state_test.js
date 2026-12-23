#!/usr/bin/env node
/**
 * bugfix_online_unit_state_test.js — 2026-12-22 公共 BUG 板（turn91）在线单位状态修复回归
 *
 * 覆盖：
 *  1. w3vx-盾兵画面：UnitRenderer 按 shieldMode 画 raised/erected/broken；权威快照跨回合后
 *     shieldMode=erected 重绘仍为 shield2.png/0°（此前无条件画抬起盾牌）。
 *  2. w3vx-弓箭手方向：UnitRenderer 弓/弩贴图旋转带 deg（此前 rotate(270) 缺单位被浏览器丢弃）；
 *     快照跨回合后 piece.direction 与重绘后的 .bow-flash transform 都保持。
 *  3. w3vx-箭矢同步：权威端 archer 攻击产出带 attacker/target 坐标的 attack 事件；对手端
 *     OnlineBattle 收到 authority_events 时调用 UnitRenderer.playProjectile 补播箭矢
 *     （弓/弩/骑射；近战不播；不影响事件分发/血量）。真实 DOM 写入与飞行样式可测。
 *  4. q0i1-轻骑兵 S：客户端 P2 已移动 5/6 次仍可切骑射并上报 toggleCavalry；权威端
 *     _doToggleCavalry 经 move×5 → toggle → 跨回合保持；selectedPiece 坐标过期
 *     （投影/主 DOM 丢失导致 getSelectedUnits()=[]）时 handleSKey 按 id/grid 兜底仍生效。
 *
 * 用法：node tests/bugfix_online_unit_state_test.js
 */
'use strict';

const H = require('./headless_smoke.js');
const { AuthoritativeMatch } = require('../server/engine/match.js');

const { sandbox } = H.boot();
const g = expr => H.globalValue(sandbox, expr);
const doc = g('document');
const UnitRenderer = g('UnitRenderer');
const OnlineBattle = g('OnlineBattle');
const KeyboardHandler = g('KeyboardHandler');
const SaveManager = g('SaveManager');
const Unit = g('Unit');
const CavalryManager = g('CavalryManager');

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const d = await fn();
        passed++;
        console.log('  OK    ' + name + (d ? ' — ' + d : ''));
    } catch (e) {
        failed++;
        console.log('  FAIL  ' + name + ' — ' + e.message);
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

function renderPiece(piece) {
    const el = doc.createElement('div');
    UnitRenderer.render(el, piece, piece.player || 1);
    return el;
}
function childByClass(el, cls) {
    return (el.children || []).find(c => c && c.className === cls) || null;
}
async function makeMatch() {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const game = m.game;
    if (game.fogOfWarManager) game.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < game.gridSizeY; r++) for (let c = 0; c < game.gridSizeX; c++) game.grid[r][c] = null;
    game.playerManager.currentPlayerId = 1;
    game.playerManager.setActionPoints(1, 8);
    game.playerManager.setActionPoints(2, 8);
    return m;
}

(async () => {
    console.log('\n在线单位状态修复回归（w3vx 盾兵/弓手方向/箭矢 + q0i1 轻骑兵 S）');
    console.log('='.repeat(64));

    /* ───────── 1. 盾兵画面跟随状态 ───────── */
    await check('S1 UnitRenderer：盾兵 raised/erected/broken 分别画抬起盾/立盾/破盾', () => {
        const raised = renderPiece({ type: 'shield_bearer', player: 1, shieldMode: 'raised' });
        const ovR = childByClass(raised, 'shield-overlay');
        assert(ovR, 'raised 盾兵缺少 .shield-overlay');
        assert(/shields\/shield\.png/.test(ovR.style.backgroundImage) && !/shield2\.png/.test(ovR.style.backgroundImage), 'raised 应画 shield.png：' + ovR.style.backgroundImage);
        assert(ovR.style.transform === 'rotate(-45deg)', 'raised 应 -45°：' + ovR.style.transform);

        const erected = renderPiece({ type: 'shield_bearer', player: 2, shieldMode: 'erected' });
        const ovE = childByClass(erected, 'shield-overlay');
        assert(ovE && /shields\/shield2\.png/.test(ovE.style.backgroundImage), 'erected 应画 shield2.png（旧实现无条件 shield.png）：' + (ovE && ovE.style.backgroundImage));
        assert(ovE.style.transform === 'rotate(0deg)', 'erected 应 0°：' + ovE.style.transform);

        const broken = renderPiece({ type: 'shield_bearer', player: 1, shieldMode: 'broken', shieldBroken: true });
        const ovB = childByClass(broken, 'shield-overlay');
        assert(ovB && /broken_shield\.png/.test(ovB.style.backgroundImage), 'broken 应画 broken_shield.png：' + (ovB && ovB.style.backgroundImage));
        assert(ovB.style.transform === 'rotate(-45deg)', 'broken 应 -45°：' + ovB.style.transform);
        return 'raised=shield/-45°；erected=shield2/0°；broken=broken_shield/-45°';
    });

    await check('S2 权威快照跨回合：盾兵仍 erected，反序列化重绘为立盾图', async () => {
        const m = await makeMatch();
        try {
            const sb = m.game.placePiece(10, 12, 1, 'shield_bearer');
            sb.direction = 'right';
            let r = await m.applyIntent(1, { type: 'toggleShield', from: { row: 10, col: 12 }, mode: 'erected' });
            assert(r.ok && sb.shieldMode === 'erected' && sb.shield && sb.shield.health === 16, '立盾意图失败：' + q(r));
            r = await m.applyIntent(1, { type: 'endTurn' });
            assert(r.ok, 'P1 结束回合失败：' + q(r));
            r = await m.applyIntent(2, { type: 'endTurn' });
            assert(r.ok, 'P2 结束回合失败：' + q(r));
            const snap = m.snapshot();
            const sp = snap.save.pieces.find(p => p.id === sb.id);
            assert(sp && sp.shieldMode === 'erected' && sp.shield && sp.shield.health === 16, '快照中盾兵状态未保持 erected：' + q(sp && { m: sp.shieldMode, s: sp.shield }));
            const restored = SaveManager.prototype.deserializePiece.call(null, sp);
            assert(restored.shieldMode === 'erected' && restored.shield && restored.shield.health === 16, '反序列化后盾兵状态丢失：' + q({ m: restored.shieldMode, s: restored.shield }));
            const el = renderPiece(restored);
            const ov = childByClass(el, 'shield-overlay');
            assert(ov && /shields\/shield2\.png/.test(ov.style.backgroundImage) && ov.style.transform === 'rotate(0deg)', '快照重绘后未画立盾图：' + q(ov && { bg: ov.style.backgroundImage, tr: ov.style.transform }));
            return 'round=' + m.round + '；shieldMode=erected/hp16 经快照→反序列化→重绘仍 shield2/0°';
        } finally { m.dispose(); }
    });

    /* ───────── 2. 弓箭手/弩手方向 ───────── */
    await check('D1 UnitRenderer：弓手四向 bow-flash 旋转均带 deg（旧实现非 right 被浏览器丢弃）', () => {
        const cases = [['right', 'rotate(0deg)'], ['down', 'rotate(90deg)'], ['left', 'rotate(180deg)'], ['up', 'rotate(270deg)']];
        const got = {};
        for (const [dir, want] of cases) {
            const el = renderPiece({ type: 'archer', player: 1, direction: dir });
            const bow = childByClass(el, 'bow-flash');
            assert(bow, dir + ' 弓手缺少 .bow-flash');
            assert(bow.style.transform === want, dir + ' 弓图旋转应为 ' + want + '，实际 ' + q(bow.style.transform));
            got[dir] = bow.style.transform;
        }
        assert(UnitRenderer._dirRotation('up') === 270, '_dirRotation(up) 应为数字 270');
        const xb = childByClass(renderPiece({ type: 'crossbowman', player: 2, direction: 'left' }), 'crossbow-flash');
        assert(xb && xb.style.transform === 'rotate(180deg)', '弩手 left 旋转应为 rotate(180deg)：' + q(xb && xb.style.transform));
        const cv = childByClass(renderPiece({ type: 'cavalry', player: 2, direction: 'up', cavalryMode: 'archer' }), 'bow-flash');
        assert(cv && cv.style.transform === 'rotate(270deg)', '骑射形态 up 旋转应为 rotate(270deg)：' + q(cv && cv.style.transform));
        return q(got) + '；crossbow/cavalry 同步修复';
    });

    await check('D2 权威快照跨回合：弓手 direction=up 保持，反序列化重绘 bow 仍 rotate(270deg)', async () => {
        const m = await makeMatch();
        try {
            const arch = m.game.placePiece(10, 10, 1, 'archer');
            arch.direction = 'right';
            m.game.placePiece(10, 14, 2, 'sword_warrior');
            let r = await m.applyIntent(1, { type: 'rotate', from: { row: 10, col: 10 }, direction: 'up' });
            assert(r.ok && arch.direction === 'up', 'rotate up 未生效：' + q(r));
            r = await m.applyIntent(1, { type: 'endTurn' });
            assert(r.ok, 'P1 结束回合失败：' + q(r));
            r = await m.applyIntent(2, { type: 'endTurn' });
            assert(r.ok, 'P2 结束回合失败：' + q(r));
            const snap = m.snapshot();
            const sp = snap.save.pieces.find(p => p.id === arch.id);
            assert(sp && sp.direction === 'up', '快照中弓手方向被重置：' + q(sp && sp.direction));
            const restored = SaveManager.prototype.deserializePiece.call(null, sp);
            assert(restored.direction === 'up', '反序列化后方向丢失：' + restored.direction);
            const bow = childByClass(renderPiece(restored), 'bow-flash');
            assert(bow && bow.style.transform === 'rotate(270deg)', '快照重绘后弓图方向被重置：' + q(bow && bow.style.transform));
            return 'round=' + m.round + '；direction=up → bow rotate(270deg)';
        } finally { m.dispose(); }
    });

    /* ───────── 3. 远程箭矢同步 ───────── */
    await check('A1 权威端弓手攻击产出 attack 事件（含攻击者/目标坐标）；对手端补播箭矢', async () => {
        const m = await makeMatch();
        try {
            const arch = m.game.placePiece(10, 10, 1, 'archer');
            arch.direction = 'right';
            const target = m.game.placePiece(10, 14, 2, 'sword_warrior');
            const hpBefore = target.health;
            const r = await m.applyIntent(1, { type: 'attack', from: { row: 10, col: 10 }, target: { row: 10, col: 14 } });
            assert(r.ok, '弓手攻击意图被拒：' + q({ code: r.code, error: r.error, events: r.events }));
            assert(target.health < hpBefore, '弓手攻击未造成伤害：' + hpBefore + '→' + target.health);
            const atkEvents = (r.events || []).filter(e => e && e.op === 'attack' && e.data && e.data.attackerRow === 10 && e.data.attackerCol === 10 && e.data.targetRow === 10 && e.data.targetCol === 14);
            assert(atkEvents.length >= 1, '权威端未产出带 attacker/target 坐标的 attack 事件：' + q(r.events));

            // 模拟对手端：可见 P1 弓手；收到 authority_events 应调用 playProjectile 补播箭矢
            const attackerView = { id: arch.id, type: 'archer', player: 1, row: 10, col: 10, direction: 'right' };
            const guestGame = {
                unitRegistry: { getById: id => (id === arch.id ? attackerView : null) },
                grid: []
            };
            guestGame.grid[10] = [];
            guestGame.grid[10][10] = attackerView;
            const ob = new OnlineBattle();
            ob.game = guestGame;
            const played = [];
            const received = [];
            ob.callbacks.onAuthorityEvents = (events) => received.push(events);
            const origPlay = UnitRenderer.playProjectile;
            UnitRenderer.playProjectile = (opts) => { played.push(opts); return true; };
            try {
                ob._handleMessage({ type: 'authority_events', data: { seq: 7, fromPlayer: 1, events: r.events } });
            } finally { UnitRenderer.playProjectile = origPlay; }
            assert(received.length === 1 && received[0].length === r.events.length, 'authority_events 回调未正常分发：' + q({ cb: received.length, ev: r.events.length }));
            assert(played.length === 1, '对手端应恰好补播 1 支箭，实际 ' + played.length + '：' + q(played));
            const opts = played[0];
            assert(opts.className === 'arrow-projectile' && /bow_flash\/arrow\.png/.test(opts.image), '箭矢样式不对：' + q(opts));
            assert(opts.fromRow === 10 && opts.fromCol === 10 && opts.toRow === 10 && opts.toCol === 14, '箭矢起止坐标不对：' + q(opts));
            assert(Math.abs(opts.rotation) < 1e-6, '朝右射击 rotation 应为 0：' + opts.rotation);
            return 'archer attack 事件 ' + atkEvents.length + ' 条；HP ' + hpBefore + '→' + target.health + '；guest 补播 1 支 arrow(10,10→10,14)';
        } finally { m.dispose(); }
    });

    await check('A2 仅远程攻击者补播：骑射/弩手可播，近战骑兵/斧兵不播', () => {
        const archer = { id: 'a1', type: 'archer', row: 1, col: 1 };
        const cavArcher = { id: 'c1', type: 'cavalry', cavalryMode: 'archer', row: 2, col: 2 };
        const cavMelee = { id: 'c2', type: 'cavalry', cavalryMode: 'melee', row: 3, col: 3 };
        const cross = { id: 'x1', type: 'crossbowman', row: 4, col: 4 };
        const axe = { id: 'w1', type: 'axe_warrior', row: 5, col: 5 };
        const byId = { a1: archer, c1: cavArcher, c2: cavMelee, x1: cross, w1: axe };
        const game = { unitRegistry: { getById: id => byId[id] || null }, grid: [] };
        const ev = (id, ar, ac, tr, tc) => ({ attackerId: id, attackerRow: ar, attackerCol: ac, targetId: 't', targetRow: tr, targetCol: tc });
        const oa = UnitRenderer.remoteProjectileForAttack(ev('a1', 1, 1, 1, 9), game);
        assert(oa && oa.className === 'arrow-projectile' && /arrow\.png/.test(oa.image), '弓手应解析为 arrow：' + q(oa));
        const oc = UnitRenderer.remoteProjectileForAttack(ev('c1', 2, 2, 2, 8), game);
        assert(oc && oc.className === 'arrow-projectile', '骑射 cavalryMode=archer 应解析为 arrow：' + q(oc));
        const om = UnitRenderer.remoteProjectileForAttack(ev('c2', 3, 3, 3, 4), game);
        assert(om === null, '近战骑兵不应播箭矢：' + q(om));
        const ox = UnitRenderer.remoteProjectileForAttack(ev('x1', 4, 4, 4, 9), game);
        assert(ox && ox.className === 'crossbow-arrow-projectile' && /crossbow_arrow\.png/.test(ox.image), '弩手应解析为 crossbow arrow：' + q(ox));
        const ow = UnitRenderer.remoteProjectileForAttack(ev('w1', 5, 5, 5, 6), game);
        assert(ow === null, '斧兵近战不应播箭矢：' + q(ow));

        // 攻击者不在本端 registry 时：按坐标查 grid；仍查不到时退回 data.attackerType
        const gridGame = { unitRegistry: null, grid: [] };
        gridGame.grid[1] = [];
        gridGame.grid[1][1] = { id: 'a1', type: 'archer', row: 1, col: 1 };
        const og = UnitRenderer.remoteProjectileForAttack(ev('unknown', 1, 1, 1, 5), gridGame);
        assert(og && og.className === 'arrow-projectile', '无 registry 时应按 grid 坐标识别弓手：' + q(og));
        const ot = UnitRenderer.remoteProjectileForAttack({ attackerType: 'archer', attackerRow: 1, attackerCol: 1, targetRow: 1, targetCol: 5 }, { unitRegistry: null, grid: [] });
        assert(ot && ot.className === 'arrow-projectile', '事件带 attackerType 时应可识别：' + q(ot));
        return 'archer/骑射/crossbow 播；melee cavalry/axe 不播；可回退 grid 坐标/data.attackerType';
    });

    await check('A3 OnlineBattle 真实 DOM 补播：追加 arrow-projectile 并按起止坐标定位/旋转', () => {
        const mapContainer = doc.getElementById('map-container');
        const before = mapContainer.children.length;
        const ok = UnitRenderer.playProjectile({
            image: 'images/armor and weapon/bow_flash/arrow.png',
            className: 'arrow-projectile',
            fromRow: 2, fromCol: 3, toRow: 2, toCol: 8, rotation: 0, duration: 40
        });
        assert(ok === true, 'playProjectile 应返回 true');
        const added = mapContainer.children[mapContainer.children.length - 1];
        assert(mapContainer.children.length === before + 1 && added, '未把箭矢追加到 #map-container');
        assert(added.className === 'arrow-projectile' && /arrow\.png/.test(added.src), '箭矢元素属性不对：' + q({ c: added.className, s: added.src }));
        assert(added.style.transform === 'rotate(0deg)', '箭矢朝向应为 rotate(0deg)：' + added.style.transform);
        assert(/px$/.test(added.style.left) && /px$/.test(added.style.top), '箭矢未按格坐标定位：' + q({ left: added.style.left, top: added.style.top }));
        // 清理避免残留（正常由动画 finish 移除）
        try { mapContainer.removeChild(added); } catch (_) {}
        return 'append 1 个 .arrow-projectile，rotate(0deg)，left/top 已定位';
    });

    await check('A4 旧通道 opponent_op attack 同样补播；非 attack 事件不播', () => {
        const fakeGame = {
            unitRegistry: { getById: () => ({ id: 'a1', type: 'archer', row: 3, col: 4 }) },
            grid: []
        };
        const ob = new OnlineBattle();
        ob.game = fakeGame;
        const played = [];
        const origPlay = UnitRenderer.playProjectile;
        UnitRenderer.playProjectile = (opts) => { played.push(opts); return true; };
        try {
            ob._handleMessage({ type: 'opponent_op', data: { op: 'attack', opData: { attackerId: 'a1', attackerRow: 3, attackerCol: 4, targetId: 't1', targetRow: 3, targetCol: 9 }, fromPlayer: 1 } });
            ob._handleMessage({ type: 'opponent_op', data: { op: 'move_piece', opData: { pieceId: 'a1', fromRow: 3, fromCol: 4, toRow: 3, toCol: 5, direction: 'right' }, fromPlayer: 1 } });
            ob._handleMessage({ type: 'authority_events', data: { seq: 2, fromPlayer: 1, events: [{ op: 'move_piece', data: { pieceId: 'a1' } }] } });
        } finally { UnitRenderer.playProjectile = origPlay; }
        assert(played.length === 1 && played[0].fromCol === 4 && played[0].toCol === 9, '旧通道 opponent_op attack 应只补播 1 支箭：' + q(played));
        return 'opponent_op attack → 1 支；move_piece/无 attack 的 authority_events → 0 支';
    });

    /* ───────── 4. 轻骑兵 S 切换（客户端 + 权威） ───────── */
    function makeCavClient(overrides = {}) {
        const sent = [];
        const cav = new Unit(2, 20, 40, 'cavalry');
        cav.id = 'cav1';
        cav.direction = 'left';
        cav.cavalryMode = 'melee';
        cav.attackPower = 12;
        cav.armorPenetration = 4;
        cav.moveSpeed = 6;
        const game = {
            gameActive: true,
            isOnlineMode: true,
            authorityMode: true,
            isServerMode: false,
            gameMode: 'deployment',
            onlinePlayerId: 2,
            gridSizeX: 50,
            gridSizeY: 30,
            grid: [],
            selectedPiece: null,
            selectedPieces: [],
            selectionManager: null,
            playerManager: {
                currentPlayerId: 2,
                getActionPoints: () => 8,
                consumeActionPoints: () => true
            },
            movementManager: {
                pieceMoves: { cav1: 5 },
                movedPieces: new Set(['cav1']),
                hasMovedPiece: true,
                getPieceMoves(id) { return this.pieceMoves[id] || 0; },
                getActionPointCost() { return 1; },
                consumeActionPointsForPiece() { return true; }
            },
            onlineBattle: { connected: true, sendIntent(intent) { sent.push(intent); } },
            onlineSync: { _receiving: false },
            statusManager: { addStatus() {}, removeStatus() {}, isStunned: () => false },
            updateGameInfo() { this.updateCount = (this.updateCount || 0) + 1; }
        };
        for (let r = 0; r < 30; r++) game.grid.push(new Array(50).fill(null));
        game.grid[20][40] = cav;
        game.unitRegistry = { getById: id => (id === 'cav1' ? cav : null) };
        game.selectionManager = {
            getSelectedUnits() {
                const sp = game.selectedPiece;
                if (!sp) return [];
                const p = game.grid[sp.row] && game.grid[sp.row][sp.col];
                if (p && p.player === game.playerManager.currentPlayerId) return [p];
                return [];
            }
        };
        Object.assign(game, overrides);
        game.cavalryManager = new CavalryManager(game);
        const kh = new KeyboardHandler(game);
        return { game, cav, sent, kh };
    }
    function pressS(kh) {
        kh.handleKeyDown({ key: 's', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: {}, preventDefault() {}, stopPropagation() {} });
    }

    await check('C1 客户端 P2 骑兵已移动 5/6 次：选中按 S → 本地切骑射并上报 toggleCavalry(archer)', () => {
        const { game, cav, sent, kh } = makeCavClient();
        game.selectedPiece = { row: 20, col: 40, id: 'cav1' };
        assert(game.selectionManager.getSelectedUnits().length === 1, '前置：应能选中骑兵');
        pressS(kh);
        assert(cav.cavalryMode === 'archer' && cav.attackPower === 6 && cav.armorPenetration === 0, '本地未切到骑射：' + q({ m: cav.cavalryMode, p: cav.attackPower, pen: cav.armorPenetration }));
        assert(game.movementManager.pieceMoves.cav1 === 6, '切换应消耗 1 次移动次数：' + game.movementManager.pieceMoves.cav1);
        assert(sent.length === 1 && sent[0].type === 'toggleCavalry' && sent[0].mode === 'archer' && sent[0].from.row === 20 && sent[0].from.col === 40, '未上报正确 toggleCavalry：' + q(sent));
        return 'melee(12/4) → archer(6/0)，moves 5→6，intent=' + q(sent[0]);
    });

    await check('C2 q0i1 现场：selectedPiece 坐标过期（投影/DOM 丢失）getSelectedUnits=[]，S 仍按 id 找到骑兵并校正选择', () => {
        const { game, cav, sent, kh } = makeCavClient();
        // 模拟：选中后单位被移走，selectedPiece 仍指旧坐标（旧格为空 → getSelectedUnits 返回 []）
        game.selectedPiece = { row: 20, col: 42, id: 'cav1' };
        assert(game.selectionManager.getSelectedUnits().length === 0, '前置：过期坐标下 SelectionManager 应返回空');
        pressS(kh);
        assert(cav.cavalryMode === 'archer' && cav.attackPower === 6, '过期选择下 S 未切换骑兵：' + q({ m: cav.cavalryMode, p: cav.attackPower }));
        assert(sent.length === 1 && sent[0].type === 'toggleCavalry' && sent[0].from.row === 20 && sent[0].from.col === 40, '兜底未按真实坐标上报：' + q(sent));
        assert(game.selectedPiece && game.selectedPiece.row === 20 && game.selectedPiece.col === 40, 'selectedPiece 未校正回真实坐标：' + q(game.selectedPiece));
        assert(game.selectionManager.getSelectedUnits().length === 1, '校正后 SelectionManager 应能重新选中');
        return 'selectedPiece(20,42 过期) → 按 id 兜底切 archer，上报 from(20,40)，坐标已校正';
    });

    await check('C3 无 unitRegistry 时按 grid 扫描兜底；移动次数用尽则拒绝且不发意图', () => {
        const a = makeCavClient({ unitRegistry: null });
        a.game.selectedPiece = { row: 20, col: 42, id: 'cav1' };
        pressS(a.kh);
        assert(a.cav.cavalryMode === 'archer' && a.sent.length === 1 && a.sent[0].type === 'toggleCavalry', '无 registry 时 grid 扫描兜底失败：' + q({ m: a.cav.cavalryMode, sent: a.sent }));

        const b = makeCavClient();
        b.game.movementManager.pieceMoves.cav1 = 6; // moveSpeed=6，次数用尽
        b.game.selectedPiece = { row: 20, col: 40, id: 'cav1' };
        pressS(b.kh);
        assert(b.cav.cavalryMode === 'melee' && b.sent.length === 0, '移动次数用尽仍切换或误发意图：' + q({ m: b.cav.cavalryMode, sent: b.sent }));
        return 'grid 扫描→archer；6/6 步时 S 不切换、0 intent';
    });

    await check('C4 权威端：P2 骑兵 move×5 → toggleCavalry(archer) 接受，跨回合经快照保持', async () => {
        const m = await makeMatch();
        try {
            const game = m.game;
            game.playerManager.currentPlayerId = 2;
            game.playerManager.setActionPoints(2, 8);
            const cav = game.placePiece(20, 10, 2, 'cavalry');
            cav.direction = 'right';
            for (let i = 0; i < 5; i++) {
                const r = await m.applyIntent(2, { type: 'move', from: { row: cav.row, col: cav.col }, to: { row: cav.row - 1, col: cav.col } });
                assert(r.ok, '第 ' + (i + 1) + ' 次移动失败：' + q({ code: r.code, error: r.error }));
            }
            assert(game.movementManager.getPieceMoves(cav.id) === 5, '服务端计步应为 5：' + game.movementManager.getPieceMoves(cav.id));
            assert(cav.cavalryMode === 'melee', '前置应为 melee');
            const r = await m.applyIntent(2, { type: 'toggleCavalry', from: { row: cav.row, col: cav.col }, mode: 'archer' });
            assert(r.ok && r.accepted && r.accepted.cavalryMode === 'archer', '服务端 toggleCavalry 被拒：' + q({ ok: r.ok, code: r.code, error: r.error }));
            assert(cav.cavalryMode === 'archer' && cav.attackPower === 6, '服务端切换后属性不对：' + q({ m: cav.cavalryMode, p: cav.attackPower, pen: cav.armorPenetration }));
            let e = await m.applyIntent(2, { type: 'endTurn' });
            assert(e.ok, 'P2 结束回合失败：' + q(e));
            e = await m.applyIntent(1, { type: 'endTurn' });
            assert(e.ok, 'P1 结束回合失败：' + q(e));
            const sp = m.snapshot().save.pieces.find(p => p.id === cav.id);
            assert(sp && sp.cavalryMode === 'archer' && sp.attackPower === 6, '跨回合快照骑兵模式/攻击力丢失：' + q(sp && { m: sp.cavalryMode, p: sp.attackPower }));
            return 'move×5（m=5/6）→ toggleCavalry 接受 archer/power6；跨回合快照保持';
        } finally { m.dispose(); }
    });

    console.log('\n' + '─'.repeat(64));
    console.log('在线单位状态修复回归结果: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('\n脚本异常：' + (e && e.stack || e)); process.exit(2); });
