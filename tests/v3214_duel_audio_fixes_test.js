#!/usr/bin/env node
/**
 * v3.2.1.4 四条新报 BUG 回归（无头）
 *  - 斗将绑定单位：第三方普通攻击/范围攻击/直达伤害/壮汉冲击均不能伤害或附加状态；绑定双方互伤仍生效。
 *  - 斗将视觉：名字进入引导名牌与单位状态；每次重绘的新 DOM 重新获得 .duel-bound / data-duel-label / data-duel-state。
 *  - 长按拖框：拖动期间多次移动只静默更新选择，不重复广播 batch:select；松手一次只播一次选中音效事件。
 */
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.stack || e)); }
}
function make() { return new (require('../server/engine/match').AuthoritativeMatch)({ mode: 'deployment', mapName: '完全平原.json', enforceLoadout: false }); }
function put(g, pid, row, col, type, dir = 'right') {
    const prev = g.isPreparationPhase, prevOnline = g._onlinePrepReceiving;
    g.isPreparationPhase = false; g._onlinePrepReceiving = true;
    try { const p = g.placePiece(row, col, pid, type, dir); assert(p, `放置失败 ${type}`); return p; }
    finally { g._onlinePrepReceiving = prevOnline; g.isPreparationPhase = prev; }
}
function fakeEl() {
    const classes = new Set();
    return {
        dataset: {}, classes,
        classList: {
            toggle(c, on) { if (on) classes.add(c); else classes.delete(c); return !!on; },
            contains(c) { return classes.has(c); }
        }
    };
}

(async () => {
    console.log('\nv3.2.1.4 斗将标记/名字/外部伤害与拖框音效回归');
    console.log('='.repeat(72));

    await check('D1 斗将绑定单位：第三方普通攻击与范围攻击无效（不扣血/甲/盾、不挂火不眩晕），绑定双方互伤正常', () => {
        const m = make();
        try {
            const g = m.game;
            const k1 = put(g, 1, 10, 10, 'knight', 'right');
            const k2 = put(g, 2, 10, 12, 'knight', 'left');
            const a1 = put(g, 1, 12, 10, 'axe_warrior', 'right');
            const a2 = put(g, 2, 12, 12, 'axe_warrior', 'left');
            const pm = g.persistentEffectManager;
            assert(pm.startDuel([k1.id, k2.id], 1), '斗将开局失败');
            const before = { hp: k2.health, armor: k2.armor.durability, stun: g.statusManager.isStunned(k2), burning: g.statusManager.hasStatus(k2, 'burning') };
            const r = g.attackManager.executeAttack(a1, [{ row: k2.row, col: k2.col }], { baseDamage: 18, showVisualEffect: false });
            assert(r.totalDamage === 0 && r.hits.length === 1 && r.hits[0].blocked && r.hits[0].reason === 'duel_bound' && r.hits[0].entity === null, '第三方单攻未被斗将屏障拦下: ' + q(r.hits));
            assert(k2.health === before.hp && k2.armor.durability === before.armor && !g.statusManager.isStunned(k2) && g.statusManager.hasStatus(k2, 'burning') === before.burning, '第三方攻击改变了绑定目标生命/护甲/状态');
            // 范围攻击同时打绑定目标与普通目标：只允许非绑定目标受伤。
            const hp2 = a2.health, hpK1 = k1.health, armor2 = a2.armor.durability;
            const aoe = g.attackManager.executeAttack(a1, [{ row: k2.row, col: k2.col }, { row: a2.row, col: a2.col }], { baseDamage: 12, showVisualEffect: false });
            assert(a2.health < hp2 && k2.health === before.hp, 'AOE 应只伤非绑定者: ' + q({ a2: [hp2, a2.health], k2: [before.hp, k2.health] }));
            assert(aoe.totalDamage > 0 && aoe.hits.some(h => h.row === k2.row && h.col === k2.col && h.blocked && h.reason === 'duel_bound'), 'AOE 命中分类错: ' + q(aoe.hits.map(h => ({ r: h.row, c: h.col, d: h.damage, blocked: h.blocked, reason: h.reason }))));
            // 绑定双方彼此伤害仍通过正常攻击管线。
            const hpBefore = k2.health;
            const mutual = g.attackManager.executeAttack(k1, [{ row: k2.row, col: k2.col }], { baseDamage: 8, showVisualEffect: false });
            assert(mutual.totalDamage > 0 && k2.health < hpBefore, '绑定双方互伤被误拦: ' + q(mutual.hits));
            return `第三方18伤→0（blocked duel_bound），AOE只伤非绑定者；绑定互伤 ${hpBefore}→${k2.health}`;
        } finally { m.dispose(); }
    });

    await check('D2 直达伤害与壮汉冲击同样受斗将保护：battleManager直伤=0、强汉不消耗命中/不推位/不眩晕，绑定对手仍可伤', () => {
        const m = make();
        try {
            const g = m.game;
            const k1 = put(g, 1, 10, 10, 'knight', 'right');
            const k2 = put(g, 2, 10, 12, 'knight', 'left');
            const a1 = put(g, 1, 12, 10, 'axe_warrior', 'right');
            const sm = put(g, 1, 14, 10, 'strongman', 'right');
            put(g, 1, 15, 9, 'strongman', 'right'); // 斜向成阵
            const victim = put(g, 2, 14, 13, 'civilian', 'left'); // 普通对照目标
            const pm = g.persistentEffectManager;
            assert(pm.startDuel([k1.id, k2.id], 1), '斗将开局失败');
            // 把斗将目标放到壮汉面前两格：若没拦住，壮汉会攻击并眩晕/冲击。
            const saved = { r: k2.row, c: k2.col };
            g.grid[k2.row][k2.col] = null; k2.row = 14; k2.col = 12; g.grid[14][12] = k2;
            const hp = k2.health, armor = k2.armor.durability;
            // 直接伤害（不经攻击验证）：仍必须 0。
            const direct = g.battleManager.applyDamageToPiece(k2, 9, 1, a1, false, false, false, 0);
            assert(direct === 0 && k2.health === hp, 'battleManager 直伤绕过斗将: ' + q({ direct, hp, now: k2.health }));
            // 壮汉斜阵有 IMPACT 时可攻击前方2格；第三方强汉的目标是绑定骑士，应该被完全拦下。
            g.statusManager.addStatus(sm, 'impact', 1);
            const beforeStatuses = k2.statuses ? k2.statuses.size : 0;
            const res = g.strongmanManager.executeAttack(sm);
            assert(res === false, '第三方壮汉攻击绑定单位不应算命中: ' + q(res));
            assert(k2.health === hp && k2.armor.durability === armor && k2.row === saved.r + 4 && k2.col === saved.c, '壮汉改变了绑定目标生命/护甲/位置: ' + q({ hp: k2.health, r: k2.row, c: k2.col }));
            assert((k2.statuses ? k2.statuses.size : 0) === beforeStatuses && !g.statusManager.isStunned(k2), '壮汉给绑定目标附加了眩晕/状态');
            // 同一壮汉攻击自己的斗将对手？这里 sm 非绑定者，只验证绑定双方正常攻击仍可伤。
            const hit = g.attackManager.executeAttack(k1, [{ row: k2.row, col: k2.col }], { baseDamage: 8, showVisualEffect: false });
            assert(hit.totalDamage > 0 && k2.health < hp, '绑定双方仍应能互伤');
            return `battleManager直伤9→0；第三方壮汉对绑定目标命中=false、HP/甲/位置/状态均不变；绑定骑士互相攻击仍掉血`;
        } finally { m.dispose(); }
    });

    await check('D3 斗将状态/引导补全：显示“玩家1 兵种「名字」”；斗将状态可注入单位信息；新 DOM 重绘仍恢复专属标记', () => {
        const m = make();
        try {
            const g = m.game;
            const e1 = put(g, 1, 12, 20, 'elephant_warrior', 'right');
            const k2 = put(g, 2, 12, 24, 'knight', 'left');
            e1.name = 'Janet Anderson'; k2.name = 'Jack Roberts';
            const pm = g.persistentEffectManager;
            assert(pm.startDuel([e1.id, k2.id], 1), '斗将开局失败');
            const gd = pm.getDuelGuidance();
            assert(gd.short.includes('玩家1 象兵「Janet Anderson」') && gd.short.includes('玩家2 骑士「Jack Roberts」'), '引导未包含双方具体名字: ' + gd.short);
            assert(gd.detail.includes('玩家1 象兵「Janet Anderson」') && gd.detail.includes('玩家2 骑士「Jack Roberts」') && gd.detail.includes('只可彼此') && gd.detail.includes('还剩 '+gd.remaining+' 大轮'), '详细引导不完整: ' + gd.detail);
            const el = fakeEl(), el2 = fakeEl();
            assert(pm.applyDuelPieceVisual(el, e1) === true && el.classList.contains('duel-bound') && el.dataset.duelState === '斗将' && el.dataset.duelLabel === '玩家1 象兵「Janet Anderson」', '绑定单位专属标记/名字缺失: ' + q({ el: el.dataset, classes: [...el.classes] }));
            // 模拟权威快照重建 DOM：新元素默认空，Overlay 会调用同一 applyDuelPieceVisual；名字/斗将角标应回来。
            assert(pm.applyDuelPieceVisual(el2, k2) === true && el2.classList.contains('duel-bound') && el2.dataset.duelState === '斗将' && el2.dataset.duelLabel === '玩家2 骑士「Jack Roberts」', '重绘后标记丢失: ' + q(el2.dataset));
            const ordinary = put(g, 1, 16, 20, 'knight', 'right'); ordinary.name = 'No Duel';
            const el3 = fakeEl(); pm.applyDuelPieceVisual(el3, ordinary);
            assert(!el3.classes.size && !el3.dataset.duelLabel, '非绑定单位不应有斗将标记');
            // 单位信息面板注入的派生斗将状态（不写进 piece.statuses，不参与存档点数目）。
            const src = fs.readFileSync(path.join(ROOT, 'ui/display_manager.js'), 'utf8');
            assert(src.includes("present.isDuelBound(piece)") && src.includes("type: 'duel'") && src.includes("'duel': { name: '斗将'"), '单位信息未派生斗将状态');
            assert(!e1.statuses || !e1.statuses.has('duel'), '斗将视觉状态不应污染真实状态/点数');
            pm.onPieceDeath({ piece: k2 });
            const el4 = fakeEl(); pm.applyDuelPieceVisual(el4, e1);
            assert(!el4.classes.size && !el4.dataset.duelLabel, '死亡解绑后旧单位标记未清');
            return `${gd.short}；截止第${gd.deadline}轮剩${gd.remaining}轮；新DOM恢复class/名字/“斗将”派生状态；死亡全清`;
        } finally { m.dispose(); }
    });

    await check('A1 框选音频：拖动40次/选中集合3次变化期间 batch:select=0；松手只发1次且携带最终多单位；重复松手不再响', () => {
        const mhSrc = fs.readFileSync(path.join(ROOT, 'ui/mouse_handler.js'), 'utf8');
        const smSrc = fs.readFileSync(path.join(ROOT, 'ui/selection_manager.js'), 'utf8');
        const events = [];
        const ctx = {
            window: {}, console, Math, Map, Set, Array, Object, String, Number, JSON, Date,
            setTimeout: (fn) => { return 0; },
            eventBus: { emits: [], emit(name, data) { this.emits.push({ name, data }); events.push({ name, data }); } }
        };
        vm.createContext(ctx);
        vm.runInContext(smSrc, ctx); // SelectionManager for real
        vm.runInContext(mhSrc, ctx);
        const SM = ctx.window.SelectionManager, MH = ctx.window.MouseHandler;
        assert(typeof SM === 'function' && typeof MH === 'function', '无法加载真实 SelectionManager/MouseHandler');
        const makePiece = (id, row, col) => ({ id, row, col, player: 1, isDead: false });
        const a = makePiece('a', 2, 1), b = makePiece('b', 2, 2), c = makePiece('c', 2, 3), d = makePiece('d', 2, 4);
        const grid = Array.from({ length: 8 }, () => Array(10).fill(null));
        for (const p of [a, b, c, d]) grid[p.row][p.col] = p;
        const game = {
            grid, gridSizeX: 10, gridSizeY: 8, playerManager: { currentPlayerId: 1 },
            selectedPiece: null, selectedPieces: [], formationManager: null, aimedAttackManager: null,
            mouseHandler: null, scrollingMap: false, justDidBoxSelection: false,
            selectionManager: null
        };
        const rectFor = p => ({ left: p.col * 30, top: p.row * 30, width: 26, height: 26, right: p.col * 30 + 26, bottom: p.row * 30 + 26 });
        const mh = Object.create(MH.prototype);
        Object.assign(mh, {
            game, isSelecting: true, isDragging: true, _pendingBatchSelectSound: true,
            selectionStart: { x: 0, y: 0 }, selectionEnd: { x: 70, y: 80 }, selectionBox: { remove() {} },
            clearSelectionEffect() {}, updateSelectedUnitsAttackIndicators() { this._indicatorUpdates = (this._indicatorUpdates || 0) + 1; }
        });
        game.mouseHandler = mh;
        const sm = new SM(game); game.selectionManager = sm;
        const originalBatch = sm.batchSelect.bind(sm);
        sm._batchCalls = 0;
        sm.batchSelect = function (pieces, opts) { this._batchCalls++; return originalBatch(pieces, opts); };
        sm.updateAttackIndicators = function () { this._indUpdates = (this._indUpdates || 0) + 1; };
        sm.clearAttackIndicators = function () {};
        sm.showAttackIndicatorsForMultiple = function () {};
        const ctxDoc = {
            querySelector(sel) {
                if (sel === '.game-container') return { getBoundingClientRect() { return { left: 0, top: 0 }; } };
                return null;
            },
            querySelectorAll() { return []; }
        };
        ctx.document = ctxDoc;
        game.getPieceElement = (row, col) => { const p = grid[row] && grid[row][col]; return p ? { getBoundingClientRect() { return rectFor(p); } } : null; };
        // 选中 a,b（[0,70]覆盖列1和2），随后反复40次相同框选
        mh.updateSelectedPieces();
        const afterFirst = sm._batchCalls || 0;
        for (let i = 0; i < 40; i++) mh.updateSelectedPieces();
        const batchCount = () => events.filter(e => e.name === 'batch:select').length;
        assert(game.selectedPieces.length === 2 && batchCount() === 0, '拖动中不应广播音效: ' + q(events.map(e => e.name)));
        const callsAfter = sm._batchCalls || 0;
        assert(callsAfter === afterFirst, '选中集合未变时不应每帧重建 selection（实际 '+afterFirst+'→'+callsAfter+'）');
        // 扩大框选到 a,b,c（第3次集合变化）
        mh.selectionEnd = { x: 100, y: 80 };
        mh.updateSelectedPieces(); mh.updateSelectedPieces();
        assert(game.selectedPieces.length === 3 && batchCount() === 0, '扩大框选过程仍不应发声: ' + q(events.map(e => e.name)));
        mh.handleMouseUp({});
        const batch = events.filter(e => e.name === 'batch:select');
        assert(batch.length === 1 && batch[0].data.pieces.map(p => p.id).join(',') === 'a,b,c' && mh._pendingBatchSelectSound === false && mh.isSelecting === false, '松手应恰好广播1次最终集合: ' + q({ batch, pending: mh._pendingBatchSelectSound }));
        mh.handleMouseUp({}); mh.handleMouseUp({});
        assert(events.filter(e => e.name === 'batch:select').length === 1, '重复松手重复发声');
        return '首入2人静默→固定40帧仅1次selection更新、0事件→扩至3人仍静默→松手1次 batch:select(a,b,c)，重复松手不再响';
    });

    console.log('\nv3.2.1.4 斗将/框选音效回归: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
