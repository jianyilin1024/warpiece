#!/usr/bin/env node
/**
 * bug_notebook_test.js — BUG 速记「附带当前对局快照」的采集逻辑测试（无头，无需浏览器）
 *
 * 覆盖：
 *  - 没有游戏对象时 collectSnapshot() 返回 null
 *  - 主游戏对象：抓到 saveManager.createSaveData / 对局信息（模式/地图/回合/玩家/联机/权威）
 *  - 联机时附带服务端权威快照（game.lastAuthoritySnapshot）
 *  - RTS 风格对象（有 units 数组、无 saveManager）退化成单位列表
 *  - buildPayload(includeSnapshot) 带/不带快照、tags 正确
 *
 * 用法：node tests/bug_notebook_test.js
 * 退出码：0 全通过，1 有失败
 */
'use strict';

const { boot, globalValue } = require('./headless_smoke.js');

const results = [];
function check(name, fn) {
    try {
        const detail = fn();
        results.push({ ok: true, name, detail });
        console.log('  ✅ ' + name + (detail ? ' — ' + detail : ''));
    } catch (err) {
        results.push({ ok: false, name, detail: err.message });
        console.log('  ❌ ' + name + ' — ' + err.message);
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}

const { sandbox } = boot();
const BN = globalValue(sandbox, 'BugNotebook');

function fakeMainGame(overrides) {
    return Object.assign({
        saveManager: {
            createSaveData(name) {
                return {
                    name,
                    grid: [[1, 2], [3, 4]],
                    pieces: [{ id: 'p1' }],
                    cards: { 1: ['sunshine'], 2: [] },
                    cardPool: ['fire_attack', 'battle_armor'],
                    cardStates: { hasDrawnCard: true, temporaryCards: { 1: [], 2: [] } }
                };
            }
        },
        playerManager: { currentPlayerId: 2 },
        turnManager: { roundNumber: 7 },
        isOnlineMode: true,
        authorityMode: true,
        onlinePlayerId: 2,
        gameMode: 'deployment',
        mapName: '经典山地1.json',
        isPreparationPhase: false,
        aiPlayerId: null,
        onlineBattle: {
            roomId: 'ABC123', playerId: 2,
            recentIntents: [
                { type: 'move' }, { type: 'attack' }, { type: 'endTurn' },
                { type: 'prepPlace' }, { type: 'playCard' }, { type: 'move' }
            ]
        },
        cardManager: {
            playerCards: { 1: ['sunshine', 'fire_attack'], 2: [] },
            temporaryCards: { 1: [], 2: [] },
            cardPool: ['battle_armor', 'quick_action', 'sunshine'],
            hasDrawnCard: true
        },
        failedOperations: [
            { at: '2026-12-08T00:00:01.000Z', type: 'SERVER_REJECTED', code: 'not_your_turn', error: '现在不是你的回合', intentType: 'move' }
        ],
        getRecentFailedOperations(n) {
            return (this.failedOperations || []).slice(-(Number(n) || 5));
        },
        recentOperations: [
            { seq: 1, type: 'MOVE', player: 1, row: 1, col: 1 },
            { seq: 2, type: 'ATTACK', player: 1, row: 2, col: 2 },
            { seq: 3, type: 'CARD', player: 1, cardId: 'sunshine' },
            { seq: 4, type: 'END_TURN', player: 1 },
            { seq: 5, type: 'MOVE', player: 2, row: 3, col: 3 }
        ],
        getRecentOperations(n) {
            return (this.recentOperations || []).slice(-(Number(n) || 5));
        },
        unitRegistry: { getAll: () => [{ isDead: false }, { isDead: true }, { isDead: false }] },
        lastAuthoritySnapshot: {
            at: '2026-12-08T00:00:00.000Z',
            reason: 'turn',
            meta: { phase: 'battle', currentPlayerId: 2 },
            save: { pieces: [{ id: 'p1' }] }
        }
    }, overrides || {});
}

console.log('\nBUG 速记 · 对局快照采集测试');
console.log('='.repeat(46));

check('模块暴露 BugNotebook API', () => {
    assert(BN && typeof BN.collectSnapshot === 'function', 'window.BugNotebook 不存在');
    assert(typeof BN.buildPayload === 'function', '缺少 buildPayload');
    return 'collectSnapshot / buildPayload / snapshotAvailability';
});

check('没有游戏对象：collectSnapshot 返回 null（标注器/主菜单页）', () => {
    delete sandbox.game;
    if (sandbox.window) delete sandbox.window.game;
    const snap = BN.collectSnapshot();
    assert(snap === null, '无游戏时不应采集快照，实际 ' + JSON.stringify(snap && snap.kind));
    const payload = BN.buildPayload('无游戏', true);
    assert(!payload.snapshot, '无游戏时 payload 不应带 snapshot');
    return 'null';
});

check('主游戏对象：采集存档 + 对局信息 + 客户端信息', () => {
    sandbox.game = fakeMainGame();
    const snap = BN.collectSnapshot();
    assert(snap && snap.kind === 'warpiece-bug-snapshot' && snap.version === 1, '快照头不对');
    assert(snap.page && snap.page.path === '/index.html', '页面路径不对：' + JSON.stringify(snap.page));
    assert(snap.client.userAgent === 'node-smoke', 'userAgent 不对');
    assert(snap.game && snap.game.kind === 'war-piece-main', 'game.kind 不对');
    assert(snap.game.gameMode === 'deployment', 'gameMode 不对');
    assert(snap.game.mapName === '经典山地1.json', 'mapName 不对');
    assert(snap.game.currentPlayerId === 2 && snap.game.round === 7, '回合/玩家不对');
    assert(snap.game.phase === 'battle', 'phase 不对');
    assert(snap.game.isOnlineMode === true && snap.game.authorityMode === true, '联机/权威标记不对');
    assert(snap.game.roomId === 'ABC123', 'roomId 不对：' + snap.game.roomId);
    assert(snap.game.alivePieces === 2, '存活单位数不对：' + snap.game.alivePieces);
    assert(snap.save && snap.save.name === 'bug_snapshot', 'save 没抓到');
    assert(Array.isArray(snap.errors) && Array.isArray(snap.warnings), 'errors/warnings 应为数组');
    return 'P' + snap.game.currentPlayerId + ' 回合 ' + snap.game.round + ' / ' + snap.game.mapName;
});

check('快照包含前五次操作 + 卡牌摘要 + 最近意图', () => {
    sandbox.game = fakeMainGame();
    const snap = BN.collectSnapshot();
    const ops = snap.game.recentOperations;
    assert(Array.isArray(ops) && ops.length === 5, '前五次操作应为 5 条，实际 ' + (ops && ops.length));
    assert(ops[4].type === 'MOVE' && ops[4].row === 3 && ops[4].player === 2, '最后一条操作不对：' + JSON.stringify(ops[4]));
    assert(snap.game.cards && Array.isArray(snap.game.cards.hand['1']) && snap.game.cards.hand['1'].length === 2,
        '卡牌摘要缺手牌：' + JSON.stringify(snap.game.cards));
    assert(snap.game.cards.poolSize === 3 && snap.game.cards.hasDrawnCard === true, '卡量/抽卡标记不对');
    assert(snap.game.recentIntents.length === 5 && snap.game.recentIntents[4].type === 'move', '最近意图不对');
    assert(snap.game.recentFailedOperations.length === 1 && snap.game.recentFailedOperations[0].code === 'not_your_turn', '失败操作没进快照');
    assert(snap.ui && Array.isArray(snap.ui.panels) && Array.isArray(snap.ui.visibleButtons), '地图外 UI 快照缺失');
    assert(snap.save && snap.save.cards && snap.save.cards['1'].length === 1, '存档里的卡牌数据不在快照里');
    return '操作5 手牌2 牌池3 意图5';
});

check('操作流水：recordOperation 只留最近 20 条；emitOperation 只记玩家操作', () => {
    const WarPieceGame = globalValue(sandbox, 'WarPieceGame');
    const fake = Object.create(WarPieceGame.prototype);
    fake.operationListeners = [];
    fake.recentOperations = [];
    fake._operationSeq = 0;
    fake.playerManager = { currentPlayerId: 2 };
    fake.turnManager = { roundNumber: 3 };
    fake.isPreparationPhase = false;

    for (let i = 0; i < 25; i++) fake.recordOperation('MOVE', { row: i, col: 0 });
    assert(fake.recentOperations.length === 20, '应只保留 20 条，实际 ' + fake.recentOperations.length);
    const recent = fake.getRecentOperations(5);
    assert(recent.length === 5 && recent[4].row === 24, '最近 5 条不对：' + JSON.stringify(recent.map(r => r.row)));

    const before = fake.recentOperations.length;
    fake.emitOperation('damage', { piece: { type: 'civilian', player: 1, row: 1, col: 1 }, damage: 3 });
    assert(fake.recentOperations.length === before, 'damage 不应进操作流水');

    fake.emitOperation('attack', { targetRow: 4, targetCol: 5, piece: { type: 'archer', player: 1, row: 2, col: 3 } });
    const last = fake.recentOperations[fake.recentOperations.length - 1];
    assert(last.type === 'attack' && last.row === 4 && last.col === 5, 'attack 事件没记对：' + JSON.stringify(last));
    assert(last.piece && last.piece.type === 'archer', '攻击事件应带棋子摘要');

    fake.recordOperation('CARD', { cardId: 'sunshine', player: 2 });
    const cardEntry = fake.recentOperations[fake.recentOperations.length - 1];
    assert(cardEntry.type === 'CARD' && cardEntry.cardId === 'sunshine', '出牌操作没记对');
    return 'ring=20 / damage 忽略 / attack+card 记录';
});

check('联机时附带服务端权威快照（便于对比本地预测）', () => {
    sandbox.game = fakeMainGame();
    const snap = BN.collectSnapshot();
    assert(snap.authority && snap.authority.save, '缺 authority.save');
    assert(snap.authority.meta && snap.authority.meta.phase === 'battle', 'authority.meta 不对');
    assert(snap.authority.reason === 'turn', 'authority.reason 不对');
    return 'reason=' + snap.authority.reason;
});

check('存档读取失败时仍然产出快照（只记 warning，不炸）', () => {
    sandbox.game = fakeMainGame({
        saveManager: { createSaveData() { throw new Error('grid 未初始化'); } }
    });
    const snap = BN.collectSnapshot();
    assert(snap && snap.game.kind === 'war-piece-main', '快照本体应仍存在');
    assert(snap.save === null, 'save 应为 null');
    assert(snap.warnings.some(w => /存档/.test(w)), '应有存档失败 warning：' + JSON.stringify(snap.warnings));
    return snap.warnings.join(' / ').slice(0, 40);
});

check('RTS 风格对象：无 saveManager 时退化成 units 列表', () => {
    sandbox.game = {
        units: [
            { id: 1, type: 'spearman', player: 1, row: 2, col: 3, hp: 5, dead: false },
            { id: 2, type: 'archer', player: 2, row: 4, col: 5, hp: 0, dead: true }
        ],
        time: 12.5
    };
    const snap = BN.collectSnapshot();
    assert(snap && snap.game.kind === 'other', 'game.kind 应为 other');
    assert(snap.rts && snap.rts.units.length === 2, 'RTS 单位列表不对');
    assert(snap.rts.time === 12.5, 'RTS time 不对');
    assert(snap.save === null, 'RTS 不应有 save');
    return snap.rts.units.length + ' 个单位 / t=' + snap.rts.time;
});

check('buildPayload：勾选时带快照并打标签，不勾选时不带', () => {
    sandbox.game = fakeMainGame();
    const withSnap = BN.buildPayload('点滑轨后单位不渲染', true);
    assert(withSnap.snapshot && withSnap.snapshot.kind === 'warpiece-bug-snapshot', '勾选时应带快照');
    assert(withSnap.tags.includes('含快照'), '应打「含快照」标签：' + JSON.stringify(withSnap.tags));
    assert(withSnap.text === '点滑轨后单位不渲染', 'text 不对');
    assert(withSnap.page === '/index.html', 'page 不对');

    const without = BN.buildPayload('不附快照', false);
    assert(!without.snapshot, '不勾选时不应带快照');
    assert(!without.tags.includes('含快照'), '不应有「含快照」标签');
    return 'bytes=' + BN.snapshotBytes(withSnap.snapshot);
});

check('snapshotAvailability：可用性 + 体积估算', () => {
    sandbox.game = fakeMainGame();
    const info = BN.snapshotAvailability();
    assert(info.available === true, '应可用');
    assert(info.bytes > 100, '体积估算太小：' + info.bytes);
    assert(info.snapshot.game.currentPlayerId === 2, '快照内容不对');
    return '≈' + Math.round(info.bytes / 1024) + 'KB';
});

const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '─'.repeat(46));
console.log('BUG 快照采集测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
