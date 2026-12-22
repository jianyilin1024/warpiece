#!/usr/bin/env node
/**
 * bugfix_online_multitarget_attack_test.js — 一次多目标攻击只发一条在线 attack intent
 *
 * 背景：破甲锥手「横行」长蛇一次 executeAttack 同时命中两端；AttackManager 会按每个目标
 * 各 broadcast('attack')。权威端一条 attack intent 就会重放整套兵种攻击（同时打两端），
 * 若客户端为每个目标各发一条 intent，第二条会因 usedThisTurn 被拒绝并触发 intent_rejected
 * + reject 快照抖动。同一次调用栈/同一 tick 内同一攻击者只发第一条 attack intent。
 */
'use strict';
const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const OnlineSyncManager = H.globalValue(sandbox, 'OnlineSyncManager');

let passed = 0, failed = 0;
async function check(name, fn) {
    try {
        const d = await fn();
        passed++; console.log('  OK    ' + name + (d ? ' — ' + d : ''));
    } catch (e) {
        failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.message ? e.message : e));
    }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function makeGame() {
    const sent = [];
    const game = {
        isOnlineMode: true,
        onlineBattle: { connected: true, sendIntent(i) { sent.push(i); } }
    };
    const sync = new OnlineSyncManager(game);
    game.onlineSync = sync;
    return { game, sync, sent };
}
const atk = (attackerId, row, col, targetRow, targetCol) => ({
    attackerId, attackerRow: row, attackerCol: col,
    targetRow, targetCol, targetId: 't_' + targetRow + '_' + targetCol,
    remainingHealth: 10, damage: 6
});
const tick = () => new Promise(r => setImmediate(r));

(async () => {
    await check('M1 同一次多目标攻击（破甲锥长蛇两端）：同一攻击者只发 1 条 attack intent', async () => {
        const { sync, sent } = makeGame();
        sync.broadcast('attack', atk('armorA', 4, 4, 4, 3));
        sync.broadcast('attack', atk('armorA', 4, 4, 4, 6));
        assert(sent.length === 1, '同 tick 同攻击者应只发 1 条，实际 ' + sent.length + '：' + JSON.stringify(sent));
        assert(sent[0].type === 'attack' && sent[0].from.row === 4 && sent[0].from.col === 4, 'intent 结构/起点不对：' + JSON.stringify(sent[0]));
        await tick();
        sync.broadcast('attack', atk('armorA', 4, 4, 4, 3));
        assert(sent.length === 2, '下一 tick 再次攻击应允许发送新 intent，实际 ' + sent.length);
        return '2 目标 → 1 intent；下一 tick 可再发';
    });

    await check('M2 同一 tick 不同攻击者各自保留 1 条 intent（多选破甲锥逐个攻击）', async () => {
        const { sync, sent } = makeGame();
        sync.broadcast('attack', atk('armorA', 4, 4, 4, 3));
        sync.broadcast('attack', atk('armorA', 4, 4, 4, 6));
        sync.broadcast('attack', atk('armorB', 4, 5, 4, 6));
        sync.broadcast('attack', atk('armorB', 4, 5, 4, 3));
        assert(sent.length === 2, '两个攻击者应各 1 条，实际 ' + sent.length);
        assert(sent[0].from.col === 4 && sent[1].from.col === 5, '两名攻击者起点不对：' + JSON.stringify(sent));
        return 'A 1 条 + B 1 条';
    });

    await check('M3 非 attack 事件/单目标攻击不受影响', async () => {
        const { sync, sent } = makeGame();
        sync.broadcast('attack', atk('axe1', 2, 2, 2, 3));
        assert(sent.length === 1, '单目标 attack 应发 1 条，实际 ' + sent.length);
        sync.broadcast('piece_death', { id: 'x' });
        assert(sent.length === 1, '非 intent 事件不应多发 attack，实际 ' + sent.length);
        return '单目标不变';
    });

    console.log(`\n在线多目标攻击 intent 去重测试: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
