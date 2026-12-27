#!/usr/bin/env node
/**
 * v3.2.1.2 回归：整军待援补兵 / 骑士攻击模式 / 壮汉投掷与冲击的在线意图与权威重放。
 * 客户端侧用真实 AuthoritativeMatch 沙箱中的规则代码 + 假在线通道；
 * 服务端重放用全新 AuthoritativeMatch 对同一意图序列验收（不经客户端本地预测）。
 */
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const { AuthoritativeMatch } = require('../server/engine/match');
const ROOT = path.resolve(__dirname, '..');
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'managers/online_sync_manager.js'), 'utf8'), ctx);
const OnlineSyncManager = ctx.window.OnlineSyncManager;
let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.message || e)); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function make() { return new AuthoritativeMatch({ mode: 'deployment', mapName: '完全平原.json' }); }
function place(g, pid, row, col, type, dir) {
    const prev = g.isPreparationPhase;
    g.isPreparationPhase = false; g._onlinePrepReceiving = true;
    let p = null;
    try { p = g.placePiece(row, col, pid, type, dir); }
    finally { g._onlinePrepReceiving = false; g.isPreparationPhase = prev; }
    assert(p, `放置失败 ${type} P${pid} @${row},${col}`);
    return p;
}
function battle(g, pid = 1) {
    g.isPreparationPhase = false; g.preparationPhasePlayer = null;
    g.playerManager.currentPlayerId = pid;
    g.playerManager.setActionPoints(1, 20); g.playerManager.setActionPoints(2, 20);
    g.fogOfWarManager.fogEnabled = false;
}
function asClient(g) {
    g.isServerMode = false; g.isOnlineMode = true; g.authorityMode = true;
    g.onlineSync = new OnlineSyncManager(g);
    const sent = [];
    g.onlineBattle = { connected: true, sent, sendIntent(intent) { sent.push(JSON.parse(JSON.stringify(intent))); return true; } };
    return sent;
}
function asServer(m) {
    const g = m.game;
    g.isServerMode = true; g.isOnlineMode = false; g.authorityMode = false;
    g.onlineBattle = null; g.onlineSync = null;
    return m;
}
function throwFormation(a, b, row, leftCol, rightCol) {
    const fid = `strongman_throw-${row},${leftCol}-${row},${rightCol}`;
    a.formations = new Map([[fid, 'strongman_throw']]);
    b.formations = new Map([[fid, 'strongman_throw']]);
    return fid;
}

async function main() {
    console.log('\nv3.2.1.2 遗漏上传类型回归（整军待援 / 骑士模式 / 壮汉投掷与冲击）');
    console.log('='.repeat(72));

    await check('N1 整军待援补兵：reinforcePlace 进入服务端分派并扣金币落子；同格重试/超范围不重复扣费', async () => {
        const m = make();
        try {
            const g = m.game;
            const b = g.fortificationManager.placeDeploymentBuilding('banner', 14, 24, 1, 'vertical');
            assert(b && b.ok, 'P1 军旗放置失败: ' + q(b));
            g.isPreparationPhase = false; g.preparationPhasePlayer = null;
            g.playerManager.currentPlayerId = 1; g.playerManager.setActionPoints(1, 20);
            g.fogOfWarManager.fogEnabled = false;
            assert(g.persistentEffectManager.applyReinforcements(3) === true, '整军待援未激活');
            assert(g.persistentEffectManager.isReinforcementsActive() === true, '整军待援应生效');
            const gold0 = g.playerManager.getGold(1), ap0 = g.playerManager.getActionPoints(1);
            const r = await m.applyIntent(1, { type: 'reinforcePlace', unitId: 'axe_warrior', row: 14, col: 22 });
            assert(r.ok === true && r.accepted && r.accepted.pieceId, 'reinforcePlace 未被接受: ' + q(r).slice(0, 240));
            const unit = g.grid[14][22];
            assert(unit && unit.type === 'axe_warrior' && unit.player === 1, '补兵未落子: ' + q(unit && { type: unit.type, p: unit.player }));
            assert(unit.id === r.accepted.pieceId && g.playerManager.getGold(1) === gold0 - 10 && g.playerManager.getActionPoints(1) === ap0, '金币/AP/棋子不符: ' + q({ gold0, gold: g.playerManager.getGold(1), ap0, ap: g.playerManager.getActionPoints(1) }));
            assert(r.events.some(e => e.op === 'prep_place' && e.data && e.data.reinforcement === true && e.data.type === 'axe_warrior' && e.data.row === 14 && e.data.col === 22), '缺少 reinforcement prep_place 事件: ' + q(r.events));
            const gold1 = g.playerManager.getGold(1);
            const r2 = await m.applyIntent(1, { type: 'reinforcePlace', unitId: 'axe_warrior', row: 14, col: 22 });
            assert(!r2.ok && g.playerManager.getGold(1) === gold1 && g.grid[14][22] === unit, '同格重复补兵不应生效/扣金: ' + q(r2).slice(0, 180));
            const r3 = await m.applyIntent(1, { type: 'reinforcePlace', unitId: 'axe_warrior', row: 2, col: 2 });
            assert(!r3.ok && r3.code === 'out_of_range' && g.playerManager.getGold(1) === gold1, '军旗3格外应拒绝且不扣金: ' + q(r3).slice(0, 180));
            return `雷同分派已接通；金币 ${gold0}→${g.playerManager.getGold(1)}（-10）；AP 20 不变；重复/超范围 0 副作用`;
        } finally { m.dispose(); }
    });

    await check('N2 骑士切换长距突刺：上传 toggleAttackMode，服务端重放 extended；随后移动自动攻击 4 格目标双端同伤', async () => {
        const c = make(), s = make();
        try {
            const kn = place(c.game, 1, 10, 10, 'knight', 'right');
            place(c.game, 2, 10, 15, 'civilian', 'left');
            const sk = place(s.game, 1, 10, 10, 'knight', 'right');
            const sv = place(s.game, 2, 10, 15, 'civilian', 'left');
            battle(c.game, 1); battle(s.game, 1);
            const sent = asClient(c.game);
            c.game.knightManager.toggleAttackMode(kn);
            assert(kn.attackMode === 'extended', '本地模式未切到 extended');
            assert(sent.length === 1 && sent[0].type === 'toggleAttackMode' && sent[0].from.row === 10 && sent[0].from.col === 10 && sent[0].mode === 'extended', '骑士模式切换未上传/内容错: ' + q(sent));
            c.game.movementManager.movePiece(10, 10, 10, 11);
            assert(c.game.grid[10][11] === kn && c.game.grid[10][15].health === 3, '本地长距自动攻击未命中(应8→3): ' + q({ pos: [kn.row, kn.col], hp: c.game.grid[10][15] && c.game.grid[10][15].health }));
            assert(sent.length === 2 && sent[1].type === 'move', '移动自动攻击不应另发 attack: ' + q(sent));
            const r1 = await s.applyIntent(1, sent[0]);
            const r2 = await s.applyIntent(1, sent[1]);
            assert(r1.ok && r2.ok, '服务端拒绝模式/移动: ' + q({ r1: r1.code || r1.ok, r2: r2.code || r2.ok }));
            assert(sk.attackMode === 'extended' && sk.row === 10 && sk.col === 11 && sv.health === 3 && sv.health === c.game.grid[10][15].health, '服务端模式/落点/伤害不一致: ' + q({ mode: sk.attackMode, pos: [sk.row, sk.col], hp: sv.health }));
            return '意图=[toggleAttackMode, move]；服务端 extended 保持；远端平民 HP8→3（与预测一致）';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('N3 壮汉投掷：只发 1 条 attack（不再把被扔目标发成 move）；AP-2、目标移动7格，服务端重放一致；AP不足拒绝', async () => {
        const c = make(), s = make();
        try {
            const a = place(c.game, 1, 10, 9, 'strongman', 'right');
            const b = place(c.game, 1, 10, 11, 'strongman', 'right');
            place(c.game, 2, 9, 10, 'axe_warrior', 'left');
            const sa = place(s.game, 1, 10, 9, 'strongman', 'right');
            const sb = place(s.game, 1, 10, 11, 'strongman', 'right');
            const sv = place(s.game, 2, 9, 10, 'axe_warrior', 'left');
            battle(c.game, 1); battle(s.game, 1);
            throwFormation(a, b, 10, 9, 11); throwFormation(sa, sb, 10, 9, 11);
            const sent = asClient(c.game);
            assert(c.game.strongmanManager.handleAttackKey([a]) === true, '本地壮汉投掷未发动');
            assert(c.game.grid[16][10] && c.game.grid[16][10].row === 16 && c.game.grid[16][10].col === 10 && c.game.grid[9][10] === null, '本地目标未落点(16,10): ' + q({ r16c10: c.game.grid[16][10] && c.game.grid[16][10].type, old: c.game.grid[9][10] && c.game.grid[9][10].type }));
            assert(c.game.playerManager.getActionPoints(1) === 18, '本地应扣 2 AP，实际 ' + c.game.playerManager.getActionPoints(1));
            assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 10 && sent[0].from.col === 9 && sent[0].target.row === 9 && sent[0].target.col === 10, '投掷意图应仅为 1 条 attack(10,9→9,10): ' + q(sent));
            assert(c.game.strongmanManager.handleAttackKey([a]) === false && sent.length === 1, '同阵型同回合二次投掷应本地拒绝且不发意图');
            const r = await s.applyIntent(1, sent[0]);
            assert(r.ok === true, '服务端拒绝壮汉投掷: ' + q(r).slice(0, 240));
            assert(sv.row === 16 && sv.col === 10 && s.game.grid[16][10] === sv && s.game.grid[9][10] === null, '服务端目标落点不一致: ' + q([sv.row, sv.col]));
            assert(s.game.playerManager.getActionPoints(1) === 18, '服务端 AP 应为18，实际 ' + s.game.playerManager.getActionPoints(1));
            // AP<2：本地不应移动/扣点/上传
            const c2 = make();
            try {
                const a2 = place(c2.game, 1, 10, 9, 'strongman', 'right');
                const b2 = place(c2.game, 1, 10, 11, 'strongman', 'right');
                const v2 = place(c2.game, 2, 9, 10, 'axe_warrior', 'left');
                battle(c2.game, 1); c2.game.playerManager.setActionPoints(1, 1);
                throwFormation(a2, b2, 10, 9, 11);
                const s2 = asClient(c2.game);
                assert(c2.game.strongmanManager.handleAttackKey([a2]) === false, 'AP不足仍能投掷');
                assert(v2.row === 9 && v2.col === 10 && c2.game.playerManager.getActionPoints(1) === 1 && s2.length === 0, 'AP不足产生位移/扣点/意图');
            } finally { c2.dispose(); }
            return '仅 1 条 attack；本地/服务端目标9,10→16,10、AP20→18；二次与AP不足均0副作用';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('N4 壮汉斜阵冲击：攻击命中后派生推位不再发 move；服务端重放同一 attack 后目标位置/血量/AP一致', async () => {
        const c = make(), s = make();
        try {
            const a = place(c.game, 1, 10, 10, 'strongman', 'right');
            place(c.game, 1, 11, 9, 'strongman', 'right');
            const v = place(c.game, 2, 10, 12, 'axe_warrior', 'left');
            const sa = place(s.game, 1, 10, 10, 'strongman', 'right');
            place(s.game, 1, 11, 9, 'strongman', 'right');
            const sv = place(s.game, 2, 10, 12, 'axe_warrior', 'left');
            battle(c.game, 1); battle(s.game, 1);
            c.game.statusManager.addStatus(a, 'impact', 1);
            s.game.statusManager.addStatus(sa, 'impact', 1);
            const sent = asClient(c.game);
            const hp0 = v.health;
            assert(c.game.strongmanManager.executeAttack(a) === true, '本地壮汉斜阵攻击未命中');
            assert(v.row === 10 && v.col === 13, '本地冲击未把目标推 1 格到10,13: ' + q([v.row, v.col]));
            assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 10 && sent[0].from.col === 10 && sent[0].target.row === 10 && sent[0].target.col === 12, '冲击应仅 1 条 attack、不得多发 move: ' + q(sent));
            const localHp = v.health;
            const r = await s.applyIntent(1, sent[0]);
            assert(r.ok === true, '服务端拒绝壮汉斜阵攻击: ' + q(r).slice(0, 240));
            assert(sv.row === 10 && sv.col === 13 && sv.health === localHp && s.game.grid[10][13] === sv, '服务端冲击落点/血量不一致: ' + q({ pos: [sv.row, sv.col], localHp, serverHp: sv.health }));
            assert(s.game.playerManager.getActionPoints(1) === c.game.playerManager.getActionPoints(1), 'AP 不一致: ' + q({ local: c.game.playerManager.getActionPoints(1), server: s.game.playerManager.getActionPoints(1) }));
            return `仅 1 条 attack；目标斧兵 HP${hp0}→${localHp} 且推至10,13（双端一致）；0 条派生 move`;
        } finally { c.dispose(); s.dispose(); }
    });

    console.log('\nv3.2.1.2 遗漏上传类型回归: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
