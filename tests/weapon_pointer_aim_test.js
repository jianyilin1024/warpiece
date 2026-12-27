#!/usr/bin/env node
/**
 * v3.2.1.3 弓弩／床弩瞄准复用回归（无头）
 *  - 床弩原来的指针→武器中心几何抽成 AimedAttackManager.pointerAngleFromRects / pointerAngle；
 *  - 塔上弓手/弩手单选、多选都各自朝同一鼠标指针旋转（不是同一个角度）；
 *  - 武器 DOM 覆盖层、piece.aimAngle/aimTarget 同步；非灵活（地面）弓手不受影响；
 *  - 权威快照重绘后同 id 的塔上武器恢复上次指针朝向。
 */
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.message || e)); if (e && e.stack) console.log(String(e.stack).split('\n').slice(0, 5).join('\n')); }
}
function near(a, b, eps = 1e-7) { return Math.abs(a - b) <= eps; }

function makeDom() {
    const mapRect = { left: 100, top: 80, width: 800, height: 600, right: 900, bottom: 680 };
    const gridRect = { left: 100, top: 80, width: 800, height: 600, right: 900, bottom: 680 };
    const elements = new Map();
    function makeOverlay() { return { style: {} }; }
    function makeRoot(left, top, width = 32, height = 32) {
        const root = {
            style: {}, _overlays: new Map(),
            getBoundingClientRect() { return { left, top, width, height, right: left + width, bottom: top + height }; },
            querySelector(sel) { return this._overlays.get(sel) || null; }
        };
        root._overlays.set('.bow-flash', makeOverlay());
        root._overlays.set('.crossbow-flash', makeOverlay());
        return root;
    }
    const mapContainer = { style: {}, getBoundingClientRect() { return { ...mapRect }; } };
    const grid = { style: {}, getBoundingClientRect() { return { ...gridRect }; } };
    const document = {
        getElementById(id) { return id === 'map-container' ? mapContainer : (id === 'game-grid' ? grid : null); },
        addEventListener() {}, removeEventListener() {}
    };
    const windowObj = { getComputedStyle() { return { transform: 'matrix(1, 0, 0, 1, 0, 0)' }; } };
    return { document, windowObj, elements, makeRoot, mapRect, gridRect };
}

(async () => {
    console.log('\n弓弩/床弩指针瞄准复用 · 无头回归');
    console.log('='.repeat(72));

    await check('P1 共享几何：床弩原角度换算覆盖右/下/左/上、CSS scale 与大偏移', () => {
        const AMsrc = fs.readFileSync(path.join(ROOT, 'managers/aimed_attack_manager.js'), 'utf8');
        const Bsrc = fs.readFileSync(path.join(ROOT, 'units/ballista_manager.js'), 'utf8');
        assert(AMsrc.includes('static pointerAngleFromRects(') && AMsrc.includes('static pointerAngle(game, piece, event)'), '共享指针几何方法缺失');
        assert(Bsrc.includes('AimedAttackManager.pointerAngle(this.game, piece, event)'), '床弩未复用共享指针换算');
        const ballistaMouse = Bsrc.slice(Bsrc.indexOf('handleMouseMove(event) {'), Bsrc.indexOf('/** 把鼠标事件换算成格子坐标'));
        assert(ballistaMouse.includes('AimedAttackManager.pointerAngle') && !ballistaMouse.includes('pieceCenterX'), '床弩 handleMouseMove 仍内联旧角度换算');
        const map = { left: 100, top: 50, width: 800, height: 600 };
        const pr = { left: 300, top: 200, width: 40, height: 40 }; // center 320,220
        const A = vm.runInNewContext('(' + AMsrc.match(/class AimedAttackManager \{[\s\S]*?\n\}/)[0] + ')', {});
        assert(near(A.pointerAngleFromRects(pr, map, 420, 220), 0), '右侧应0°');
        assert(near(A.pointerAngleFromRects(pr, map, 320, 320), 90), '下方应90°');
        assert(near(A.pointerAngleFromRects(pr, map, 220, 220), 180), '左侧应180°');
        assert(near(A.pointerAngleFromRects(pr, map, 320, 120), -90), '上方应-90°');
        // CSS transform: scale(2)：地图与棋子矩形都是屏幕像素，角度须用同一缩放还原
        const map2 = { left: 100, top: 50, width: 1600, height: 1200 };
        const pr2 = { left: 280, top: 210, width: 80, height: 80 }; // world center (110,100)
        assert(near(A.pointerAngleFromRects(pr2, map2, 700, 250, 2), 0), 'scale(2) 右向换算错误');
        assert(near(A.pointerAngleFromRects(pr2, map2, 320, 90, 2), -90), 'scale(2) 上向换算错误');
        assert(A.pointerAngleFromRects(null, map, 1, 1) === null && A.pointerAngleFromRects(pr, map, NaN, 1) === null, '异常输入应返回 null');
        return '右0/下90/左180/上-90；scale(2) 与大偏移一致；床弩改用同一函数';
    });

    await check('P2 多选（2弓+2弩+地面弓）：四个塔上武器都指向真实指针但各自角度不同，地面弓不转', () => {
        const src = fs.readFileSync(path.join(ROOT, 'managers/aimed_attack_manager.js'), 'utf8');
        const dom = makeDom();
        const ctx = { window: dom.windowObj, document: dom.document, console, Math, Number, Map, Set, Array, Object, String, Symbol, JSON };
        vm.createContext(ctx); vm.runInContext(src, ctx);
        const AMcls = ctx.window.AimedAttackManager;
        assert(typeof AMcls === 'function' && AMcls.pointerAngleFromRects, 'AimedAttackManager 未挂到 window');
        const flexible = new Set(), byPos = new Map();
        const game = {
            grid: Array.from({ length: 20 }, () => Array(20).fill(null)),
            gridSizeX: 20, gridSizeY: 20, selectedPiece: null, selectedPieces: [],
            playerManager: { currentPlayerId: 1 },
            statusManager: { hasFlexibleShot(piece) { return flexible.has(piece.id); } },
            selectionManager: { updates: 0, updateAttackIndicators() { this.updates++; } },
            getPieceElement(row, col) { return byPos.get(row + ',' + col) || null; }
        };
        const all = [];
        const add = (id, type, row, col, left, top, isFlexible = true) => {
            const el = dom.makeRoot(left, top);
            const p = { id, type, player: 1, row, col, isDead: false, el };
            if (isFlexible) flexible.add(id);
            byPos.set(row + ',' + col, el);
            if (game.grid && game.grid[row]) game.grid[row][col] = p;
            all.push(p); return p;
        };
        // 真实格子坐标只用于 eventToCell / aimTarget；DOM 矩形中心是角度唯一依据。
        const arA = add('arA', 'archer', 5, 5, 284, 234);       // center 300,250
        const arB = add('arB', 'archer', 5, 8, 404, 234);       // center 420,250
        const cbA = add('cbA', 'crossbowman', 8, 12, 524, 314); // center 540,330
        const cbB = add('cbB', 'crossbowman', 10, 15, 644, 394); // center 660,410
        const ground = add('ground', 'archer', 12, 10, 344, 414, false); // center 360,430
        const AM = new AMcls(game);
        game.selectedPieces = [arA, arB, cbA, cbB, ground];
        const ev = { clientX: 750, clientY: 500 };
        assert(AM.handleMouseMove(ev) === true, '多选 mousemove 未处理 sel=' + q(AM.getSelectedAimedPieces().map(p => p.id)) + ' flex=' + [...flexible].join(',') + ' gameSel=' + q(game.selectedPieces.length));
        const expected = [arA, arB, cbA, cbB].map(p => {
            const r = p.el.getBoundingClientRect();
            return Math.atan2(ev.clientY - (r.top + r.height / 2), ev.clientX - (r.left + r.width / 2)) * 180 / Math.PI;
        });
        [arA, arB, cbA, cbB].forEach((p, i) => {
            const selector = p.type === 'archer' ? '.bow-flash' : '.crossbow-flash';
            const overlay = p.el._overlays.get(selector);
            const m = /^rotate\((.+)deg\)$/.exec(overlay.style.transform || '');
            assert(m, `${p.id} 无 rotate 变换: ${q(overlay.style.transform)}`);
            assert(near(p.aimAngle, expected[i], 1e-6) && near(Number(m[1]), expected[i], 1e-6), `${p.id} 角度不对: ${q({ a: p.aimAngle, css: overlay.style.transform, exp: expected[i] })}`);
            assert(p.aimTarget && p.aimTarget.col === 16 && p.aimTarget.row === 14, `${p.id} 瞄准格错 ${q(p.aimTarget)}`);
            assert(overlay.style.transformOrigin === 'center center', `${p.id} 旋转中心未固定`);
        });
        assert(Math.max(...[arA, arB, cbA, cbB].map(p => p.aimAngle)) - Math.min(...[arA, arB, cbA, cbB].map(p => p.aimAngle)) > 10, '多把武器应各自计算角度，不应完全相同');
        assert(ground.aimAngle === undefined && ground.aimTarget === undefined && ground.el._overlays.get('.bow-flash').style.transform === undefined, '地面非灵活弓手不应被指针旋转');
        assert(game.selectionManager.updates === 1, '一次 mousemove 应统一刷新一次射线指示器，实际 ' + game.selectionManager.updates);

        // 单选：只更新选中的 arA，按新指针方向重算；之前多选的其它单位不再被此事件更新。
        const beforeB = arB.aimAngle, beforeCb = cbA.aimAngle;
        game.selectedPieces = []; game.selectedPiece = { row: arA.row, col: arA.col, id: arA.id };
        const ev2 = { clientX: 420, clientY: 100 }; // arA center300,250 -> dx120,dy-150 => -51.34°
        assert(AM.handleMouseMove(ev2) === true, '单选第二次 mousemove 未处理');
        assert(near(arA.aimAngle, Math.atan2(100 - 250, 420 - 300) * 180 / Math.PI, 1e-6), '单选指针角度未更新 ' + arA.aimAngle);
        assert(near(Number(/^rotate\((.+)deg\)$/.exec(arA.el._overlays.get('.bow-flash').style.transform)[1]), arA.aimAngle, 1e-6), '单选 DOM 未随指针更新');
        assert(arB.aimAngle === beforeB && cbA.aimAngle === beforeCb, '未选中的单位不应被单选鼠标事件改写');
        assert(game.selectionManager.updates === 2, '单选 mousemove 应刷新指示器一次');
        return `2弓+2弩同指针角度 ${expected.map(x => x.toFixed(1)).join('/')}°；地面弓不动；单选仅更新选中单位`;
    });

    await check('P3 重绘/换 DOM 后恢复指针朝向：同 id 的快照新对象恢复 aimAngle/aimTarget 并重新旋转新武器层', () => {
        const src = fs.readFileSync(path.join(ROOT, 'managers/aimed_attack_manager.js'), 'utf8');
        const dom = makeDom();
        const ctx = { window: dom.windowObj, document: dom.document, console, Math, Number, Map, Set, Array, Object, String, Symbol, JSON };
        vm.createContext(ctx); vm.runInContext(src, ctx);
        const AMcls = ctx.window.AimedAttackManager;
        const flexible = new Set(['cb1']);
        let byPos = new Map();
        const game = {
            grid: Array.from({ length: 20 }, () => Array(20).fill(null)), gridSizeX: 20, gridSizeY: 20, selectedPiece: null, selectedPieces: [],
            playerManager: { currentPlayerId: 1 },
            statusManager: { hasFlexibleShot(piece) { return flexible.has(piece.id); } },
            selectionManager: { updateAttackIndicators() {} },
            getPieceElement(row, col) { return byPos.get(row + ',' + col) || null; }
        };
        const oldEl = dom.makeRoot(500, 300); // center516,316
        const oldPiece = { id: 'cb1', type: 'crossbowman', player: 1, row: 4, col: 8, isDead: false, el: oldEl };
        game.grid[4][8] = oldPiece;
        byPos.set('4,8', oldEl);
        const AM = new AMcls(game); game.selectedPiece = { row: 4, col: 8, id: 'cb1' };
        const ev = { clientX: 300, clientY: 600 }; // dx -216, dy 284 -> 127.25°
        assert(AM.handleMouseMove(ev) === true, '首次瞄准未处理');
        const angle = oldPiece.aimAngle, target = { ...oldPiece.aimTarget };
        assert(angle > 127 && angle < 128, '测试前提角度不在预期 ' + angle);
        assert(/^rotate\(127\./.test(oldEl._overlays.get('.crossbow-flash').style.transform), '旧 DOM 未旋转');
        // 模拟权威快照创建同 id 的新棋子对象、UnitRenderer 重绘出新的 .crossbow-flash
        const newEl = dom.makeRoot(500, 300);
        const newPiece = { id: 'cb1', type: 'crossbowman', player: 1, row: 4, col: 8, isDead: false, el: newEl };
        byPos.set('4,8', newEl);
        assert(AM.restoreAimVisual(newPiece, newEl) === true, '重绘未恢复瞄准');
        assert(near(newPiece.aimAngle, angle) && q(newPiece.aimTarget) === q(target), '恢复的 aimAngle/aimTarget 不同 ' + q({ a: newPiece.aimAngle, t: newPiece.aimTarget }));
        assert(near(Number(/^rotate\((.+)deg\)$/.exec(newEl._overlays.get('.crossbow-flash').style.transform)[1]), angle, 1e-6), '新 DOM 未恢复旋转');
        const unitRenderer = require('../utils/unit_renderer');
        assert(near(unitRenderer._weaponRotation({ statuses: new Set(['flexible_shot']), aimAngle: -37.5 }, 'right'), -37.5), 'UnitRenderer 灵活射击仍按方向');
        assert(unitRenderer._weaponRotation({ statuses: new Set(), aimAngle: -37.5 }, 'left') === 180, 'UnitRenderer 普通弓手应恢复八向');
        return `快照重绘后同 id 弩手 ${angle.toFixed(2)}° 保持；普通弓手仍八向`;
    });

    console.log('\n弓弩/床弩指针瞄准复用: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
