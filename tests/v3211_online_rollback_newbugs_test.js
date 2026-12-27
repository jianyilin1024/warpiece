#!/usr/bin/env node
/**
 * v3.2.1.1 回归：
 *  - 象兵移动/转向、床弩移动必须上传权威意图并由服务端重放为同一结果（旧：完全不上传，下次快照回退）；
 *  - 骑士/学徒移动后的自动攻击属于 move/moveGroup 重放的一部分，客户端不得另发 attack intent；
 *  - 轻骑近战扇形多目标只发一条 attack intent，客户端预测与服务端重放三点伤害一致；
 *  - 床弩贯穿被城墙与正面盾牌阻挡；友方城墙同样阻挡且不受伤；
 *  - 城墙每个朝向只开放唯一无垛口长边，局面存档结构不受影响。
 */
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const { AuthoritativeMatch } = require('../server/engine/match');
const { skipPrep } = require('./_prep_helpers');
const HotseatAuthorityClient = require('../managers/hotseat_authority_client');
const ROOT = path.resolve(__dirname, '..');
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'managers/online_sync_manager.js'), 'utf8'), ctx);
const OnlineSyncManager = ctx.window.OnlineSyncManager;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log('  OK    ' + name + (d ? ' — ' + d : '')); }
    catch (e) { failed++; console.log('  FAIL  ' + name + ' — ' + (e && e.message || e)); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function make() { return new AuthoritativeMatch({ mode: 'deployment', mapName: '完全平原.json' }); }
function place(g, pid, row, col, type, dir) {
    const prevPrep = g.isPreparationPhase;
    g.isPreparationPhase = false; g._onlinePrepReceiving = true;
    const p = g.placePiece(row, col, pid, type, dir);
    g._onlinePrepReceiving = false; g.isPreparationPhase = prevPrep;
    assert(p, `放置失败 ${type} P${pid} @${row},${col}`);
    return p;
}
function battle(g, pid = 1) {
    g.isPreparationPhase = false; g.preparationPhasePlayer = null;
    g.playerManager.currentPlayerId = pid;
    g.playerManager.setActionPoints(1, 20); g.playerManager.setActionPoints(2, 20);
    g.fogOfWarManager.fogEnabled = false;
}
/** 仅把服务端沙箱当成「客户端预测」环境：真实 MovementManager/AttackManager/OnlineSyncManager + 假在线通道。 */
function asClient(g) {
    g.isServerMode = false; g.isOnlineMode = true; g.authorityMode = true;
    g.onlineSync = new OnlineSyncManager(g);
    const sent = [];
    g.onlineBattle = { connected: true, sent, sendIntent(intent) { sent.push(JSON.parse(JSON.stringify(intent))); return true; } };
    return sent;
}
function occ(p) { return (p.occupiedCells || []).map(c => c.row + ',' + c.col).join(' '); }

async function main() {
    console.log('\nv3.2.1.1 在线回退 / 新报 BUG 回归');
    console.log('='.repeat(66));

    await check('R1 象兵头格拖动：客户端发出 anchor→newAnchor 的 move，服务端接受后锚点/双占格/AP 与预测一致', async () => {
        const c = make(), s = make();
        try {
            const ele = place(c.game, 2, 13, 27, 'elephant_warrior', 'left');
            const se = place(s.game, 2, 13, 27, 'elephant_warrior', 'left');
            battle(c.game, 2); battle(s.game, 2);
            const sent = asClient(c.game);
            assert(c.game.movementManager.movePiece(13, 26, 13, 25) === true, '头格拖动本地未移动');
            assert(sent.length === 1 && sent[0].type === 'move' && sent[0].from.row === 13 && sent[0].from.col === 27 && sent[0].to.row === 13 && sent[0].to.col === 26, '未发出正确 move 意图: ' + q(sent));
            const res = await s.applyIntent(2, sent[0]);
            assert(res.ok, '服务端拒绝象兵 move: ' + q(res).slice(0, 180));
            assert(se.row === ele.row && se.col === ele.col && occ(se) === occ(ele) && occ(se) === '13,26 13,25', '服务端与预测不一致: ' + q({ local: [ele.row, ele.col, occ(ele)], server: [se.row, se.col, occ(se)] }));
            assert(c.game.playerManager.getActionPoints(2) === s.game.playerManager.getActionPoints(2), 'AP 不一致');
            return '客户端 1 条 move(13,27→13,26)；服务端接受；双方锚点13,26 / 占格26,25 / AP相同';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('R2 象兵原地转向：客户端发出 rotate（旧锚点/目标方向），服务端旋转同一格且扣点/步数一致', async () => {
        const c = make(), s = make();
        try {
            const ele = place(c.game, 2, 13, 27, 'elephant_warrior', 'left');
            const se = place(s.game, 2, 13, 27, 'elephant_warrior', 'left');
            battle(c.game, 2); battle(s.game, 2);
            const sent = asClient(c.game);
            assert(c.game.movementManager.movePiece(13, 26, 12, 26) === true, '象兵转向未成功');
            assert(sent.length === 1 && sent[0].type === 'rotate' && sent[0].from.row === 13 && sent[0].from.col === 27 && sent[0].direction === 'up', '未发出正确 rotate 意图: ' + q(sent));
            assert(ele.direction === 'up' && occ(ele) === '13,27 12,27', '本地新占格不对: ' + q({ d: ele.direction, o: occ(ele) }));
            const res = await s.applyIntent(2, sent[0]);
            assert(res.ok, '服务端拒绝象兵 rotate: ' + q(res).slice(0, 180));
            assert(se.direction === ele.direction && occ(se) === occ(ele) && s.game.playerManager.getActionPoints(2) === c.game.playerManager.getActionPoints(2), '服务端转向/AP 不一致: ' + q({ l: [ele.direction, occ(ele)], s: [se.direction, occ(se)], ap: [c.game.playerManager.getActionPoints(2), s.game.playerManager.getActionPoints(2)] }));
            return 'rotate 旧锚点(13,27)→up；双方占格13,27+12,27；AP 20→19一致';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('R3 床弩移动：补发 move 意图，服务端重放后中心/九格与 AP 一致', async () => {
        const c = make(), s = make();
        try {
            const bal = place(c.game, 1, 18, 15, 'ballista', 'right');
            const sb = place(s.game, 1, 18, 15, 'ballista', 'right');
            battle(c.game, 1); battle(s.game, 1);
            const sent = asClient(c.game);
            assert(c.game.movementManager.movePiece(18, 15, 18, 16) === true, '床弩本地未移动');
            assert(sent.length === 1 && sent[0].type === 'move' && sent[0].from.row === 18 && sent[0].from.col === 15 && sent[0].to.row === 18 && sent[0].to.col === 16, '床弩未发 move: ' + q(sent));
            const res = await s.applyIntent(1, sent[0]);
            assert(res.ok, '服务端拒绝床弩 move: ' + q(res).slice(0, 180));
            assert(sb.row === bal.row && sb.col === bal.col && sb.col === 16 && s.game.playerManager.getActionPoints(1) === c.game.playerManager.getActionPoints(1), '床弩服务端/预测不一致');
            return '客户端 1 条 move(18,15→18,16)；服务端接受；中心18,16 / AP相同';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('R4 骑士单步自动攻击：只上传 move，不额外发 attack；服务端重放伤害一致（旧：illegal_attack 回退）', async () => {
        const c = make(), s = make();
        try {
            const kn = place(c.game, 1, 10, 10, 'knight', 'right');
            place(c.game, 2, 10, 13, 'civilian', 'left');
            const sk = place(s.game, 1, 10, 10, 'knight', 'right');
            const sa = place(s.game, 2, 10, 13, 'civilian', 'left');
            battle(c.game, 1); battle(s.game, 1);
            const sent = asClient(c.game);
            c.game.movementManager.movePiece(10, 10, 10, 11);
            assert(c.game.grid[10][11] === kn && c.game.grid[10][10] === null, '骑士未移动');
            assert(sent.length === 1 && sent[0].type === 'move', '骑士移动自动攻击被另发成额外意图: ' + q(sent));
            assert(c.game.grid[10][13].health < 8, '本地自动攻击未命中: hp=' + c.game.grid[10][13].health);
            const localHp = c.game.grid[10][13].health;
            const res = await s.applyIntent(1, sent[0]);
            assert(res.ok, '服务端拒绝骑士 move: ' + q(res).slice(0, 180));
            assert(sk.row === 10 && sk.col === 11 && s.game.grid[10][13].health === localHp && sa.health === localHp, '服务端重放自动攻击与预测不一致: ' + q({ localHp, serverHp: sa.health }));
            return '仅 1 条 move；本地/服务端平民 HP8→' + localHp + '；无 attack intent/无拒绝';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('R5 三骑士编队移动：仅 1 条 moveGroup，三次自动攻击不上传；服务端重放逐一同伤', async () => {
        const c = make(), s = make();
        try {
            for (const row of [9, 11, 13]) {
                place(c.game, 1, row, 10, 'knight', 'right');
                place(c.game, 2, row, 13, 'civilian', 'left');
                place(s.game, 1, row, 10, 'knight', 'right');
                place(s.game, 2, row, 13, 'civilian', 'left');
            }
            battle(c.game, 1); battle(s.game, 1);
            const sent = asClient(c.game);
            c.game.selectedPieces = c.game.unitRegistry.getAll().filter(p => p.player === 1 && p.type === 'knight');
            assert(c.game.selectedPieces.length === 3, '三骑士选中数不对');
            c.game.movementManager.batchMovePieces(0, 1);
            assert(sent.length === 1 && sent[0].type === 'moveGroup' && sent[0].moves.length === 3, '编队移动意图不对（应仅1条moveGroup）: ' + q(sent));
            const local = [9, 11, 13].map(r => c.game.grid[r][13].health);
            assert(local.every(h => h < 8), '本地三次自动攻击未全命中: ' + q(local));
            const res = await s.applyIntent(1, sent[0]);
            assert(res.ok, '服务端拒绝 moveGroup: ' + q(res).slice(0, 180));
            const server = [9, 11, 13].map(r => s.game.grid[r][13].health);
            assert(q(server) === q(local), '服务端三次自动攻击伤害不一致: local=' + q(local) + ' server=' + q(server));
            return '1 条 moveGroup(3骑士)；本地/服务端三目标 HP→' + q(local) + '；0 条 attack intent';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('R6 轻骑近战扇形三目标：只发 1 条 attack，客户端预测/服务端重放三目标伤害与 AP 完全一致', async () => {
        const c = make(), s = make();
        try {
            const cav = place(c.game, 1, 10, 10, 'cavalry', 'right');
            place(c.game, 2, 9, 11, 'axe_warrior', 'left');
            place(c.game, 2, 10, 11, 'axe_warrior', 'left');
            place(c.game, 2, 11, 11, 'axe_warrior', 'left');
            place(s.game, 1, 10, 10, 'cavalry', 'right');
            place(s.game, 2, 9, 11, 'axe_warrior', 'left');
            place(s.game, 2, 10, 11, 'axe_warrior', 'left');
            place(s.game, 2, 11, 11, 'axe_warrior', 'left');
            battle(c.game, 1); battle(s.game, 1);
            const sent = asClient(c.game);
            assert(c.game.cavalryManager.attack(cav) === true, '轻骑近战未发动');
            assert(sent.length === 1 && sent[0].type === 'attack' && sent[0].from.row === 10 && sent[0].from.col === 10, '轻骑多目标攻击意图数/内容不对: ' + q(sent));
            const rows = [9, 10, 11];
            const local = rows.map(r => c.game.grid[r][11].health);
            assert(local.every(h => h < 12), '本地三目标未全部受伤: ' + q(local));
            const res = await s.applyIntent(1, sent[0]);
            assert(res.ok, '服务端拒绝轻骑 attack: ' + q(res).slice(0, 180));
            const server = rows.map(r => s.game.grid[r][11].health);
            assert(q(server) === q(local), '三目标伤害不一致: local=' + q(local) + ' server=' + q(server));
            assert(s.game.playerManager.getActionPoints(1) === c.game.playerManager.getActionPoints(1) && c.game.playerManager.getActionPoints(1) === 19, 'AP 不一致: ' + q({ l: c.game.playerManager.getActionPoints(1), s: s.game.playerManager.getActionPoints(1) }));
            return '1 条 attack；三目标 HP 12→' + q(local) + '（双端一致）；AP 20→19';
        } finally { c.dispose(); s.dispose(); }
    });

    await check('R7 城墙阻挡床弩贯穿：敌墙受一次20伤即停，墙后两敌不再受伤；友墙同样挡线且不受伤', async () => {
        const c = make();
        try {
            place(c.game, 1, 5, 10, 'ballista', 'right');
            await skipPrep(c, 1);
            const wr = await c.applyIntent(2, { type: 'prepPlaceBuilding', buildingId: 'wall', row: 5, col: 25, direction: 'right' });
            assert(wr.ok, 'P2 城墙放置失败: ' + q(wr).slice(0, 160));
            place(c.game, 2, 5, 30, 'civilian', 'left');
            place(c.game, 2, 5, 34, 'civilian', 'left');
            await skipPrep(c, 2);
            const g = c.game; g.fogOfWarManager.fogEnabled = false;
            const bal = g.grid[5][10]; bal.ballistaState = 3;
            const wall = g.fortificationManager.getWallsByPlayer(2)[0];
            const e1 = g.grid[5][30], e2 = g.grid[5][34];
            const targets = g.aimedAttackManager.collectAimTargets(bal, 0).targets;
            assert(targets.length === 1 && targets[0].piece === wall && targets[0].row === 5 && targets[0].col === 25, '床弩目标应只有第一格敌墙: ' + q(targets.map(t => [t.row, t.col, t.piece && t.piece.type])));
            const r = await c.applyIntent(1, { type: 'attack', from: { row: 5, col: 10 }, target: { row: 5, col: 30 }, aimed: true, aimAngle: 0 });
            assert(r.ok, '床弩射击被拒: ' + q(r).slice(0, 180));
            await sleep(320);
            assert(wall.health === 12 && e1.health === 8 && e2.health === 8, '敌墙/墙后单位血量不对: ' + q({ wall: wall.health, e1: e1.health, e2: e2.health }));
            // 友方城墙：直接插入 P1 城墙在射线中，仍只挡不受伤
            g.isPreparationPhase = true;
            let fw;
            try { fw = g.fortificationManager._place('wall', 1, 5, 18, 'right'); }
            finally { g.isPreparationPhase = false; }
            assert(fw.ok, 'P1 友墙放置失败');
            const targets2 = g.aimedAttackManager.collectAimTargets(bal, 0).targets;
            assert(targets2.length === 0, '友墙应挡住射线且不作为目标: ' + q(targets2.map(t => [t.row, t.col])));
            assert(fw.structure.health === 32, '友墙不应因挡线受伤');
            return '敌墙32→12（单次20伤）后停止；墙后平民8/8不变；友墙挡线且HP32不变';
        } finally { c.dispose(); }
    });

    await check('R8 正面盾牌阻挡床弩贯穿：只命中盾，盾16→2，盾兵本体16与盾后平民均不受伤', async () => {
        const c = make();
        try {
            place(c.game, 1, 5, 10, 'ballista', 'right');
            await skipPrep(c, 1);
            place(c.game, 2, 5, 27, 'shield_bearer', 'left');
            place(c.game, 2, 5, 30, 'civilian', 'left');
            place(c.game, 2, 5, 34, 'civilian', 'left');
            await skipPrep(c, 2);
            const g = c.game; g.fogOfWarManager.fogEnabled = false;
            const bal = g.grid[5][10]; bal.ballistaState = 3;
            const sb = g.grid[5][27];
            sb.shieldMode = 'erected'; sb.shield = { health: 16, maxHealth: 16, armor: 6, durability: Infinity };
            const targets = g.aimedAttackManager.collectAimTargets(bal, 0).targets;
            assert(targets.length === 1 && targets[0].type === 'shield' && targets[0].shieldBearer === sb, '床弩应先命中正面盾: ' + q(targets.map(t => ({ r: t.row, c: t.col, type: t.type }))));
            const e1 = g.grid[5][30], e2 = g.grid[5][34];
            const r = await c.applyIntent(1, { type: 'attack', from: { row: 5, col: 10 }, target: { row: 5, col: 30 }, aimed: true, aimAngle: 0 });
            assert(r.ok, '床弩射盾被拒: ' + q(r).slice(0, 180));
            await sleep(320);
            assert(sb.shield && sb.shield.health === 2 && sb.health === 16 && e1.health === 8 && e2.health === 8, '盾/本体/盾后单位血量不对: ' + q({ shield: sb.shield && sb.shield.health, sbhp: sb.health, e1: e1.health, e2: e2.health }));
            return '目标仅盾(5,27)；盾16→2；盾兵本体16、盾后平民8/8不变';
        } finally { c.dispose(); }
    });

    await check('R9 城墙四向唯一入口与镜像图：right下/left上/down右/up左，每向4格，长短边/背面判定正确', () => {
        const m = make();
        try {
            const fm = m.game.fortificationManager;
            const dirs = [['right', 4, 2, ['bottom'], '4,2'], ['left', 8, 2, ['top'], '8,2'], ['down', 2, 30, ['right'], '2,30'], ['up', 2, 34, ['left'], '2,34']];
            for (const [dir, row, col, sides, first] of dirs) {
                const r = fm._place('wall', dir === 'right' || dir === 'left' ? 1 : 2, row, col, dir);
                assert(r.ok, dir + ' 墙放置失败: ' + q(r));
                const es = fm._wallEntries(r.structure);
                assert(es.length === 4 && q([...new Set(es.map(e => e.side))]) === q(sides), dir + ' 应仅开放 ' + sides + ': ' + q(es.map(e => [e.side, e.cell.row, e.cell.col, e.outside.row, e.outside.col])));
                assert(es.every(e => e.outside.row >= 0 && e.outside.row < 60 && e.outside.col >= 0 && e.outside.col < 60), dir + ' 入口外侧格异常');
                const u = { id: 'u_' + dir, type: 'civilian', occupiedCells: [{ row: es[0].outside.row, col: es[0].outside.col }] };
                assert(fm.canUnitMove(u, es[0].outside.row, es[0].outside.col, es[0].cell.row, es[0].cell.col), dir + ' 首格应从唯一入口进入');
                assert(fm.canUnitMove(u, es[3].outside.row, es[3].outside.col, es[3].cell.row, es[3].cell.col), dir + ' 末格应从唯一入口进入');
                fm.unitOn.set(u.id, { structureId: r.structure.id, row: es[1].cell.row, col: es[1].cell.col });
                assert(fm.canUnitMove(u, es[1].cell.row, es[1].cell.col, es[1].outside.row, es[1].outside.col), dir + ' 应能从入口侧离开');
                const back = { row: 2 * es[1].cell.row - es[1].outside.row, col: 2 * es[1].cell.col - es[1].outside.col };
                assert(!fm.canUnitMove(u, es[1].cell.row, es[1].cell.col, back.row, back.col), dir + ' 不可从背面离开');
                fm.unitOn.delete(u.id);
            }
            return 'right→下 / left→上 / down→右 / up→左；各4格入口与出口，背面不可';
        } finally { m.dispose(); }
    });

    await check('C1 热座权威客户端：有待确认意图时暂存快照，旧序号不回滚；确认后只应用最新快照，拒绝序号不被同序号快照覆盖', () => {
        const c = new HotseatAuthorityClient({});
        c._seedDone = true;
        const applied = [];
        c.on('onAuthoritySnapshot', d => applied.push(['snap', d.seq]));
        c.on('onIntentRejected', d => applied.push(['reject', d.seq]));
        const snap = seq => ({ type: 'hotseat_snapshot', data: { seq, snapshot: { meta: { seq }, save: { seq } } } });
        c._pendingIntents.push({ type: 'move' });
        c._handle(snap(10), 'host');
        c._handle(snap(11), 'host');
        assert(applied.length === 0 && c._deferredSnapshot && c._deferredSnapshot.seq === 11, '待确认期间应暂存且保留最高序号快照: ' + q({ applied, def: c._deferredSnapshot && c._deferredSnapshot.seq }));
        c._onAck({ seq: 10, intentType: 'move', meta: { seq: 10 } });
        assert(q(applied) === q([['snap', 11]]) && c.lastSnapshotSeq === 11 && c._pendingIntents.length === 0, 'ack 后应只应用最新暂存快照: ' + q({ applied, last: c.lastSnapshotSeq }));
        c._handle(snap(9), 'host');
        assert(applied.length === 1, '旧序号快照不应回滚已确认状态');
        c._pendingIntents.push({ type: 'attack' });
        c._handle(snap(12), 'host');
        assert(applied.length === 1, '第二次待确认快照应继续暂存');
        c._onRejected({ seq: 12, code: 'illegal_attack', error: 'bad' });
        assert(q(applied) === q([['snap', 11], ['reject', 12]]) && c._deferredSnapshot === null && c._pendingIntents.length === 0, '拒绝只触发拒绝回滚，同序号快照不重复应用: ' + q(applied));
        c._handle(snap(12), 'host');
        assert(applied.length === 2, '同序号旧快照不应覆盖拒绝状态');
        c._pendingIntents.push({ type: 'rotate' });
        c._handle(snap(13), 'host');
        c._onAck({ seq: 13, intentType: 'rotate', meta: { seq: 13 } });
        assert(q(applied) === q([['snap', 11], ['reject', 12], ['snap', 13]]) && c.lastSnapshotSeq === 13, '新确认序号后应恢复应用: ' + q(applied));
        return 'pending 暂存最高 seq；ack 后应用 seq11；旧 seq9 丢弃；reject seq12 不重复应用；新 seq13 恢复';
    });

    console.log('\nv3.2.1.1 在线回退/新BUG回归: ' + passed + ' 通过 / ' + failed + ' 失败');
    process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
