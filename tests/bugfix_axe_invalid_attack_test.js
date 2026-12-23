#!/usr/bin/env node
/**
 * bugfix_axe_invalid_attack_test.js — 战斧兵“无效攻击后还原回上一步状态/方向”回归
 *
 * 线上复现（2026-12-23 用户补充；bug 快照 071011-467n → 071256-2m92）：
 *   战斧兵 (20,22) 朝向 left；斜前方 (21,23) 有敌方骑士。
 *   玩家按斜向移动键撞向被占格 → 客户端 movePiece 的“被挡原地转向”分支本地转到 down-right
 *   并扣首次移动 AP / 移动次数，但**没有把这次转向同步给权威端**（既不移动也不发 intent）。
 *   随后按空格：本地按新朝向看到骑士并命中 → 发 attack intent；服务端仍按旧朝向 left，
 *   AxeWarriorManager.executeAttack 找不到目标 → _judge 返回 illegal_attack → 回传权威快照
 *   （旧朝向 / 旧 AP / 旧移动次数）→ 客户端 applyAuthoritySnapshot 把战斧兵整套状态连同方向
 *   还原到“上一步动作”之后。用户描述与复现完全一致。
 *
 * 修复：managers/movement_manager.js 被挡转向分支在在线权威模式下同步发 rotate 意图
 * （与服务端 _doRotate → changeDirection 同一套扣点/计步规则）；被挡转向后按空格攻击正常。
 *
 * 覆盖：
 *   A1 被挡转向：本地转向 + 首次 AP/移动次数消耗，且在 online authority 下只发 1 条 rotate intent
 *      （from=当前坐标，direction=转向后朝向），不发 move intent；
 *   A2 真实权威端重放该 rotate：ack 且快照/状态与客户端一致（方向/AP/移动次数），随后 attack 被接受；
 *   A3 对照（修复前行为）：服务端未收到 rotate → attack 被 illegal_attack 拒绝，拒绝快照方向/AP/
 *      移动次数仍为旧值；在客户端应用该快照确实会把战斧兵回滚到上一步状态（bug 机制）；
 *   A4 正常有效攻击（无被挡转向）仍生效、目标掉血、不被拒；
 *   A5 已朝向目标时撞被占格：不转向、不扣点/计步、不发任何意图；
 *   A6 已移动过（首移 AP 已付）后再被挡转向：不再扣 AP、只计步，rotate 同步后服务端与客户端一致。
 *
 * 用法：node tests/bugfix_axe_invalid_attack_test.js
 */
'use strict';

const { AuthoritativeMatch } = require('../server/engine/match');

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e && e.message ? e.message : e}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }

/**
 * 建一个可控的在线对局（standard 模式、清空棋盘、P2 行动、双方 8 AP、无声望/迷雾干扰）。
 * @param {{axeDir?:string, targetRow?:number, targetCol?:number, targetHp?:number}} opts
 */
function makeAxeScene(opts = {}) {
    const m = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'standard' });
    const g = m.game;
    if (g.fogOfWarManager) g.fogOfWarManager.fogEnabled = false;
    for (let r = 0; r < g.gridSizeY; r++) for (let c = 0; c < g.gridSizeX; c++) g.grid[r][c] = null;
    g.playerManager.currentPlayerId = 2;
    g.playerManager.setActionPoints(1, 8);
    g.playerManager.setActionPoints(2, 8);
    for (const k of ['pieceMoves', 'moveDistance', 'lastPhaseMoveDistance']) g.movementManager[k] = {};
    g.movementManager.movedPieces = new Set();
    g.movementManager.hasMovedPiece = false;
    g.playerManager.players[1].units = [];
    g.playerManager.players[2].units = [];
    // 清空单位注册表（新构造后仅可能残留无；防御性清理）
    if (g.unitRegistry && typeof g.unitRegistry.getAll === 'function') {
        for (const u of g.unitRegistry.getAll().slice()) {
            if (typeof g.unitRegistry.remove === 'function') { try { g.unitRegistry.remove(u); } catch (_) {} }
        }
    }
    const axe = g.placePiece(20, 25, 2, 'axe_warrior');
    axe.direction = opts.axeDir || 'right';
    axe.health = axe.maxHealth = 12;
    const target = g.placePiece(opts.targetRow != null ? opts.targetRow : 21, opts.targetCol != null ? opts.targetCol : 24, 1, 'spearman');
    target.direction = 'left';
    target.health = target.maxHealth = opts.targetHp != null ? opts.targetHp : 20;
    target.armor = null;
    if (Array.isArray(g.playerManager.players[2].units) && !g.playerManager.players[2].units.includes(axe)) g.playerManager.players[2].units.push(axe);
    if (Array.isArray(g.playerManager.players[1].units) && !g.playerManager.players[1].units.includes(target)) g.playerManager.players[1].units.push(target);
    return { m, g, axe, target };
}

/** 把真实权威对局的 game 接管为“在线权威客户端”：捕获 sendIntent / broadcast 而不真发网络 */
function asAuthorityClient(g) {
    const intents = [];
    const sentOps = [];
    g.isOnlineMode = true;
    g.authorityMode = true;
    g.onlineSync = { _receiving: false, broadcast(op, data) { sentOps.push({ op, data }); } };
    g.onlineBattle = {
        connected: true,
        sendIntent(intent) { intents.push(intent); },
        sendGameOp() {}, sendGameAction() {}, syncGameState() {},
        sendPrepPlace() {}, sendPrepSkip() {}, sendTurnAck() {}, declareGameOver() {}
    };
    return { intents, sentOps };
}

function axeInfo(g, axe) {
    return {
        row: axe.row, col: axe.col, direction: axe.direction,
        ap: g.playerManager.getActionPoints(2),
        moves: g.movementManager.getPieceMoves(axe.id),
        moveDist: g.movementManager.getMoveDistance(axe.id)
    };
}
function snapAxe(m, axe) {
    const s = m.snapshotFor(2);
    const p = s.save.pieces.find(x => x.id === axe.id);
    return p ? { row: p.row, col: p.col, direction: p.direction, ap: s.meta.actionPoints[2] } : null;
}

(async () => {
    console.log('\n战斧兵无效攻击还原上一步状态/方向回归（movement_manager 被挡转向同步）');
    console.log('='.repeat(72));

    await check('A1 被挡原地转向：本地转向 + 扣首次 AP/计步，权威在线只发 1 条 rotate intent（无 move intent）', async () => {
        const { m, g, axe, target } = makeAxeScene({ axeDir: 'right' });
        try {
            const { intents } = asAuthorityClient(g);
            // 斜向撞向被占格 (21,24)：right → down-left
            g.movementManager.movePiece(20, 25, 21, 24);
            const info = axeInfo(g, axe);
            assert(axe.row === 20 && axe.col === 25, `被挡不应移动位置，实际 (${axe.row},${axe.col})`);
            assert(target.health === 20, '被挡转向不应伤害目标');
            assert(axe.direction === 'down-left', `本地应转向 down-left，实际 ${axe.direction}`);
            assert(info.ap === 7, `首次被挡转向应扣 1 AP（8→7），实际 ${info.ap}`);
            assert(info.moves === 1, `被挡转向应计 1 次移动，实际 ${info.moves}`);
            assert(intents.length === 1, `应恰好发送 1 条意图，实际 ${q(intents)}`);
            const it = intents[0];
            assert(it.type === 'rotate', '发出的意图必须是 rotate：' + q(it));
            assert(it.from && it.from.row === 20 && it.from.col === 25, 'rotate.from 必须是单位当前坐标：' + q(it.from));
            assert(it.direction === 'down-left', 'rotate.direction 必须是转向后的朝向：' + q(it.direction));
            assert(!intents.some(x => x.type === 'move' || x.type === 'moveGroup'), '被挡转向不应发 move/moveGroup：' + q(intents));
            return `ape(${q(info)})；intent=${q(it)}`;
        } finally { m.dispose(); }
    });

    await check('A2 权威端重放 rotate 后状态与客户端一致（方向/AP/移动次数），随后 attack 被接受且目标掉血', async () => {
        // 客户端本地先做被挡转向；服务端（独立真实 match）收到同一条 rotate
        const client = makeAxeScene({ axeDir: 'right' });
        const server = makeAxeScene({ axeDir: 'right' });
        try {
            const c = client.g, s = server.g;
            asAuthorityClient(c);
            c.movementManager.movePiece(20, 25, 21, 24);
            const cInfoAfterBlocked = axeInfo(c, client.axe);

            const rot = await server.m.applyIntent(2, { type: 'rotate', from: { row: 20, col: 25 }, direction: 'down-left' });
            assert(rot.ok, `服务端 rotate 应被接受：${rot.code} ${rot.error || ''}`);
            const sSnapAfterRot = snapAxe(server.m, server.axe);
            const sInfoAfterRot = axeInfo(s, server.axe);
            assert(sInfoAfterRot.direction === 'down-left', '服务端方向应为 down-left：' + q(sInfoAfterRot));
            assert(sInfoAfterRot.ap === 7 && sInfoAfterRot.moves === 1, '服务端 AP/移动次数应与客户端一致（7/1）：' + q(sInfoAfterRot));
            assert(sSnapAfterRot.direction === 'down-left' && sSnapAfterRot.ap === 7, 'rotate 后权威快照方向/AP 不对：' + q(sSnapAfterRot));
            assert(sInfoAfterRot.ap === cInfoAfterBlocked.ap && sInfoAfterRot.moves === cInfoAfterBlocked.moves && sInfoAfterRot.direction === cInfoAfterBlocked.direction,
                `客户端/服务端转向消耗不一致 client=${q(cInfoAfterBlocked)} server=${q(sInfoAfterRot)}`);

            // 客户端按空格：本地真实攻击（应为有效攻击并广播 attack intent）
            const localHp0 = client.target.health;
            const acted = c.axeWarriorManager.executeAttack(client.axe);
            assert(acted === true, '本地转向后战斧兵应能攻击到目标');
            assert(client.target.health < localHp0, `本地攻击应使目标掉血：${localHp0}→${client.target.health}`);
            const hpAfterLocal = client.target.health;

            // 服务端重放 attack：应与客户端同向判定并接受
            const atk = await server.m.applyIntent(2, { type: 'attack', from: { row: 20, col: 25 }, target: { row: 21, col: 24 } });
            assert(atk.ok, `rotate 已同步后 attack 应被接受：${atk.code} ${atk.error || ''}`);
            assert(server.target.health === hpAfterLocal, `服务端/客户端伤害应一致：server=${server.target.health} client=${hpAfterLocal}`);
            assert(server.axe.direction === 'down-left', '攻击后战斧兵方向不应被还原：' + server.axe.direction);
            assert(server.m.actionPoints()[2] === 7, '攻击后 AP 应保持 7（不被还原为 8）：' + server.m.actionPoints()[2]);
            const snapAfterAtk = snapAxe(server.m, server.axe);
            assert(snapAfterAtk.direction === 'down-left' && snapAfterAtk.ap === 7, '攻击后权威快照方向/AP 不应回退：' + q(snapAfterAtk));
            return `被挡后 client=${q(cInfoAfterBlocked)}；rotate ack → server=${q(sInfoAfterRot)}；attack ok：目标 HP ${localHp0}→${hpAfterLocal}`;
        } finally { client.m.dispose(); server.m.dispose(); }
    });

    await check('A3 对照：若未同步 rotate，服务端按旧朝向判 illegal_attack，拒绝快照会还原方向/AP/移动次数', async () => {
        const client = makeAxeScene({ axeDir: 'right' });
        const server = makeAxeScene({ axeDir: 'right' });
        try {
            const c = client.g, s = server.g;
            asAuthorityClient(c);
            c.movementManager.movePiece(20, 25, 21, 24); // 本地已转向 down-left、AP 7、moves 1
            const beforeBug = axeInfo(c, client.axe);
            assert(beforeBug.direction === 'down-left' && beforeBug.ap === 7 && beforeBug.moves === 1, '本地被挡转向状态异常：' + q(beforeBug));
            // 服务端没收到 rotate（旧行为）→ 直接收到 attack
            const res = await server.m.applyIntent(2, { type: 'attack', from: { row: 20, col: 25 }, target: { row: 21, col: 24 } });
            assert(!res.ok && res.code === 'illegal_attack', `未同步转向时服务端应 illegal_attack 拒绝：${q({ ok: res.ok, code: res.code })}`);
            assert(server.target.health === 20, '被拒攻击不应改变目标血量');
            const rejectSnap = server.m.snapshotFor(2);
            const sp = rejectSnap.save.pieces.find(p => p.id === server.axe.id);
            assert(sp && sp.direction === 'right', '拒绝快照应仍是旧朝向 right：' + q(sp && sp.direction));
            assert(rejectSnap.meta.actionPoints[2] === 8, '拒绝快照 AP 应为旧值 8：' + rejectSnap.meta.actionPoints[2]);
            // 客户端应用拒绝快照（真实回滚路径）→ 复现“还原回上一步状态/方向”
            c.saveManager.applySaveData(JSON.parse(JSON.stringify(rejectSnap.save)));
            const restored = c.unitRegistry.getById(server.axe.id) || c.grid[20] && c.grid[20][25];
            assert(restored && restored.direction === 'right', '回滚后方向应被还原成 right：' + q(restored && restored.direction));
            assert(c.playerManager.getActionPoints(2) === 8, '回滚后 AP 被还原成 8：' + c.playerManager.getActionPoints(2));
            assert(c.movementManager.getPieceMoves(restored.id) === 0, '回滚后移动次数被还原成 0：' + c.movementManager.getPieceMoves(restored.id));
            return `未同步→${res.code}；拒绝快照 axe=${q({ dir: sp.direction, ap: rejectSnap.meta.actionPoints[2] })}；客户端应用后 dir=${restored.direction}/AP=8/moves=0（bug 复现）`;
        } finally { client.m.dispose(); server.m.dispose(); }
    });

    await check('A4 正常有效攻击（无被挡转向）：直接攻击正面目标被接受、目标掉血、方向不变', async () => {
        const server = makeAxeScene({ axeDir: 'right', targetRow: 20, targetCol: 26 });
        try {
            const s = server.g;
            const atk = await server.m.applyIntent(2, { type: 'attack', from: { row: 20, col: 25 }, target: { row: 20, col: 26 } });
            assert(atk.ok, `正面有效攻击应被接受：${atk.code} ${atk.error || ''}`);
            assert(server.target.health === 12, `目标应掉 8 血（20→12），实际 ${server.target.health}`);
            assert(server.axe.direction === 'right', '有效攻击不应改变战斧兵方向：' + server.axe.direction);
            assert(server.m.actionPoints()[2] === 8, '战斧兵攻击不应扣/还原 AP：' + server.m.actionPoints()[2]);
            return `attack ok；目标 20→${server.target.health}；方向 right；AP 8`;
        } finally { server.m.dispose(); }
    });

    await check('A5 已朝向目标时撞被占格：不转向、不扣 AP/不计步、不发任何意图', async () => {
        const { m, g, axe, target } = makeAxeScene({ axeDir: 'down-left' });
        try {
            const { intents, sentOps } = asAuthorityClient(g);
            g.movementManager.movePiece(20, 25, 21, 24);
            const info = axeInfo(g, axe);
            assert(axe.row === 20 && axe.col === 25 && axe.direction === 'down-left', '不应移动/转向：' + q(info));
            assert(info.ap === 8 && info.moves === 0, '不应扣 AP / 计移动次数：' + q(info));
            assert(intents.length === 0 && sentOps.length === 0, '不应发任何意图/操作：' + q({ intents, sentOps }));
            assert(target.health === 20, '不应伤害目标');
            return `方向已对：无意图、AP 8/moves 0 保持`;
        } finally { m.dispose(); }
    });

    await check('A6 已移动过（首移 AP 已付）后再被挡转向：不再扣 AP、只计步，rotate 仍同步，服务端不双扣/不少扣', async () => {
        const client = makeAxeScene({ axeDir: 'right' });
        const server = makeAxeScene({ axeDir: 'right' });
        try {
            const c = client.g, s = server.g;
            asAuthorityClient(c);
            // 先正常左移一步 (20,25)→(20,24)：首次移动扣 1 AP、方向变 left
            c.movementManager.movePiece(20, 25, 20, 24);
            const sMove = await server.m.applyIntent(2, { type: 'move', from: { row: 20, col: 25 }, to: { row: 20, col: 24 } });
            assert(sMove.ok, '服务端正常移动应被接受：' + q({ code: sMove.code }));
            assert(axeInfo(c, client.axe).ap === 7 && axeInfo(c, client.axe).moves === 1, '首移后客户端应 AP7/moves1：' + q(axeInfo(c, client.axe)));
            // 再被下方目标挡住 (21,24)：只转向 down，不扣 AP，moves+1，并同步 rotate
            const { intents } = asAuthorityClient(c);
            c.movementManager.movePiece(20, 24, 21, 24);
            const cInfo = axeInfo(c, client.axe);
            assert(cInfo.direction === 'down' && cInfo.ap === 7 && cInfo.moves === 2, '第二次被挡转向应只计步不扣 AP：' + q(cInfo));
            assert(intents.length === 1 && intents[0].type === 'rotate' && intents[0].from.row === 20 && intents[0].from.col === 24 && intents[0].direction === 'down',
                '应发 rotate from(20,24) down：' + q(intents));
            const sRot = await server.m.applyIntent(2, { type: 'rotate', from: { row: 20, col: 24 }, direction: 'down' });
            assert(sRot.ok, '服务端 rotate 应被接受：' + q({ code: sRot.code }));
            const sInfo = axeInfo(s, server.axe);
            assert(sInfo.direction === 'down' && sInfo.ap === 7 && sInfo.moves === 2, '服务端不应双扣 AP/应计步一致：' + q(sInfo));
            const atk = await server.m.applyIntent(2, { type: 'attack', from: { row: 20, col: 24 }, target: { row: 21, col: 24 } });
            assert(atk.ok, '同步 rotate 后攻击应被接受：' + q({ code: atk.code, error: atk.error }));
            assert(server.target.health === 12, '目标应掉血 20→12：' + server.target.health);
            return `client=${q(cInfo)} server=${q(sInfo)}；attack ok 目标 HP 20→12`;
        } finally { client.m.dispose(); server.m.dispose(); }
    });

    console.log('\n' + '-'.repeat(72));
    console.log(`战斧兵无效攻击还原回归: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
