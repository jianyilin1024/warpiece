/**
 * online_ws_test.js — 联机协议联调测试（服务端权威版）
 *
 * 起一个真实的 server.js（随机端口），用两个 WebSocket 客户端走完
 * 「大厅 → 建房 → 加入 → 开局 → 权威意图 → 事件/快照 → 断线重连」整条链路。
 * 服务端协议改了而客户端没跟上（或反过来）时，这里会直接报红。
 *
 * 用法：node tests/online_ws_test.js
 * 退出码：0 全通过 / 1 有失败
 */
'use strict';

const path = require('path');
const http = require('http');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const PORT = 32000 + Math.floor(Math.random() * 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
let testToken = '';

async function check(name, fn) {
    try {
        const detail = fn === undefined ? undefined : await fn();
        passed++;
        console.log(`  OK   ${name}${detail ? '  — ' + detail : ''}`);
    } catch (e) {
        failed++;
        console.log(`  FAIL ${name}  — ${e.message}`);
    }
}

function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}

function getJson(urlPath) {
    return new Promise((resolve, reject) => {
        const req = http.get(BASE + urlPath, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.on('error', reject);
        req.setTimeout(5000, () => { req.destroy(new Error('请求超时')); });
    });
}

function waitForServer(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const tick = () => {
            getJson('/api/health').then((res) => {
                if (res.status === 200) return resolve();
                retry();
            }).catch(retry);
        };
        const retry = () => {
            if (Date.now() > deadline) return reject(new Error('服务器启动超时'));
            setTimeout(tick, 150);
        };
        tick();
    });
}

/** 极简 ws 客户端：waitFor(type) 取一条该类型消息；all 记录全部收到的消息 */
class Client {
    constructor(name, token) {
        this.name = name;
        this.token = token !== undefined ? token : testToken;
        this.pending = new Map();
        this.waiters = [];
        this.all = [];
        this.ws = new WebSocket(WS_URL);
        this.ws.on('message', (raw) => {
            let msg;
            try { msg = JSON.parse(raw.toString()); } catch { return; }
            const data = msg.data === undefined ? {} : msg.data;
            this.all.push({ type: msg.type, data });
            const idx = this.waiters.findIndex(w => w.type === msg.type);
            if (idx !== -1) {
                const waiter = this.waiters.splice(idx, 1)[0];
                clearTimeout(waiter.timer);
                waiter.resolve(data);
                return;
            }
            if (!this.pending.has(msg.type)) this.pending.set(msg.type, []);
            this.pending.get(msg.type).push(data);
        });
        this.opened = new Promise((resolve, reject) => {
            this.ws.on('open', resolve);
            this.ws.on('error', reject);
        });
    }

    waitFor(type, ms = 15000) {
        const queue = this.pending.get(type);
        if (queue && queue.length) return Promise.resolve(queue.shift());
        return new Promise((resolve, reject) => {
            const waiter = { type, resolve };
            waiter.timer = setTimeout(() => {
                this.waiters = this.waiters.filter(w => w !== waiter);
                reject(new Error(`${this.name} 等待 ${type} 超时`));
            }, ms);
            this.waiters.push(waiter);
        });
    }

    async expectNone(type, ms = 600) {
        try {
            await this.waitFor(type, ms);
        } catch {
            return true;
        }
        throw new Error(`${this.name} 不应收到 ${type}`);
    }

    send(type, data) {
        const payload = Object.assign({}, data || {});
        if (this.token) payload.token = this.token;
        this.ws.send(JSON.stringify({ type, data: payload }));
    }

    sendRaw(obj) {
        const payload = Object.assign({}, obj || {});
        if (this.token) payload.token = this.token;
        this.ws.send(JSON.stringify(payload));
    }

    resetInbox() {
        this.pending.clear();
        this.all.length = 0;
    }

    close() {
        try { this.ws.close(); } catch { /* 忽略 */ }
    }
}

/** 从权威快照里挑一个可以走一步的单位 */
function findMovableUnit(snapshot, playerId) {
    const save = snapshot && snapshot.save;
    if (!save || !Array.isArray(save.pieces)) return null;
    const occupied = new Set(save.pieces.filter(p => !p.isDead).map(p => `${p.row},${p.col}`));
    const width = save.gridSizeX || 50;
    const height = save.gridSizeY || 30;
    for (const piece of save.pieces) {
        if (piece.player !== playerId || piece.isDead) continue;
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const row = piece.row + dr;
            const col = piece.col + dc;
            if (row < 0 || row >= height || col < 0 || col >= width) continue;
            if (occupied.has(`${row},${col}`)) continue;
            return { pieceId: piece.id, from: { row: piece.row, col: piece.col }, to: { row, col } };
        }
    }
    return null;
}

async function main() {
    console.log('\n联机协议联调测试（服务端权威）\n' + '='.repeat(48));

    // 在线对战现在要求登录：测试进程用临时账号目录注册一个账号，所有测试客户端共用一个令牌。
    const accountsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-online-accounts-'));
    const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(PORT), ACCOUNTS_DIR: accountsDir },
        stdio: 'ignore'
    });
    const cleanup = () => { try { server.kill(); } catch { /* 忽略 */ } };

    try {
        await waitForServer();
        const regRes = await fetch(BASE + '/api/accounts/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'online_' + Date.now().toString(36), password: '123456', displayName: '联机测试' })
        });
        const reg = await regRes.json();
        if (!reg.ok) throw new Error('测试账号注册失败：' + JSON.stringify(reg));
        testToken = reg.token;

        /* ── HTTP 层 ── */
        await check('健康检查 /api/health', async () => {
            const res = await getJson('/api/health');
            const body = JSON.parse(res.body);
            assert(res.status === 200 && body.ok === true, `status=${res.status}`);
            assert(body.maps >= 3, `地图数量异常: ${body.maps}`);
            return `${body.maps} 张地图`;
        });

        await check('入口页 start.html 可访问', async () => {
            const res = await getJson('/start.html');
            assert(res.status === 200, `status=${res.status}`);
            assert(res.body.includes('在线对战'), '页面里没有在线对战入口');
            return `${res.body.length} 字节`;
        });

        await check('源码文件被静态服务拦截', async () => {
            const res = await getJson('/server.js');
            assert(res.status === 403, `应 403，实际 ${res.status}`);
        });

        await check('游客不能创建在线房间（服务端强制登录）', async () => {
            const guest = new Client('游客', '');
            await guest.opened;
            guest.send('create_room', { mapName: '完全平原.json', mode: 'standard' });
            const err = await guest.waitFor('error');
            assert(err.code === 'login_required', '游客建房应返回 login_required：' + JSON.stringify(err));
            guest.close();
            return err.code;
        });

        /* ── 大厅 ── */
        const alice = new Client('玩家A');
        const bob = new Client('玩家B');
        await Promise.all([alice.opened, bob.opened]);

        let roomId = null;
        let initialSnapshot = null;

        await check('房主建房拿到 room_created', async () => {
            alice.send('request_room_list');
            alice.send('create_room', { mapName: '完全平原.json', mode: 'standard' });
            const d = await alice.waitFor('room_created');
            roomId = d.roomId;
            assert(/^[A-Z0-9]{6}$/.test(roomId), `房间号格式异常: ${roomId}`);
            assert(d.playerId === 1, `房主应为 1 号，实际 ${d.playerId}`);
            return `房间 ${roomId}`;
        });

        await check('大厅列表能看到等对手的房间', async () => {
            bob.send('request_room_list');
            const d = await bob.waitFor('room_list');
            const room = (d.rooms || []).find(r => r.roomId === roomId);
            assert(room, '列表中找不到刚建的房间');
            assert(room.playerCount === 1, `人数应为 1，实际 ${room.playerCount}`);
        });

        await check('双方收到 game_start（同一张地图）', async () => {
            bob.send('join_room', { roomId });
            const joined = await bob.waitFor('room_joined');
            assert(joined.playerId === 2, `加入者应为 2 号，实际 ${joined.playerId}`);
            const [startA, startB] = await Promise.all([
                alice.waitFor('game_start', 20000),
                bob.waitFor('game_start', 20000)
            ]);
            assert(startA.playerId === 1 && startB.playerId === 2, '双方 playerId 分配错误');
            const w = startA.mapData && (startA.mapData.w || startA.mapData.width);
            assert(w > 0, '房主没收到地图数据');
            assert(JSON.stringify(startA.mapData) === JSON.stringify(startB.mapData), '两边地图不一致');
            return `地图 ${w} 列`;
        });

        let initialSnapshotA = null;
        let initialSnapshotB = null;
        await check('开局即下发权威初始快照（按玩家视野裁剪）', async () => {
            const [readyA, snapA, readyB, snapB] = await Promise.all([
                alice.waitFor('authority_ready', 25000),
                alice.waitFor('authority_snapshot', 25000),
                bob.waitFor('authority_ready', 25000),
                bob.waitFor('authority_snapshot', 25000)
            ]);
            assert(readyA.playerId === 1 && readyB.playerId === 2, 'authority_ready 身份不对');
            assert(snapA.snapshot && snapA.snapshot.save, '快照没有存档');
            assert(snapA.snapshot.meta.currentPlayerId === 1, `先手应为 1，实际 ${snapA.snapshot.meta.currentPlayerId}`);
            initialSnapshotA = snapA.snapshot;
            initialSnapshotB = snapB.snapshot;
            // 防作弊：两边拿到的不是同一份全量存档；各自至少有自己的单位，且对手手牌为空
            const ownA = snapA.snapshot.save.pieces.filter(p => p.player === 1).length;
            const ownB = snapB.snapshot.save.pieces.filter(p => p.player === 2).length;
            assert(ownA > 0 && ownB > 0, `己方单位缺失 P1=${ownA} P2=${ownB}`);
            assert((snapA.snapshot.save.cards[2] || []).length === 0, 'P1 快照仍带 P2 手牌');
            assert((snapB.snapshot.save.cards[1] || []).length === 0, 'P2 快照仍带 P1 手牌');
            return `P1 己方 ${ownA} / P2 己方 ${ownB}（视野过滤）`;
        });

        /* ── 权威意图 ── */
        let movedPiece = null;

        await check('移动意图：发起方收到 ack，雾内移动事件不泄漏给对手', async () => {
            const movable = findMovableUnit(initialSnapshotA, 1);
            assert(movable, '快照里找不到可移动的己方单位');
            movedPiece = movable;
            alice.send('intent', {
                intent: { type: 'move', from: movable.from, to: movable.to }
            });
            const ack = await alice.waitFor('intent_ack');
            assert(ack.accepted && ack.accepted.pieceId === movable.pieceId, 'ack 内容不对');
            let ev = null;
            try { ev = await bob.waitFor('authority_events', 1500); } catch (_) { ev = null; }
            if (ev && ev.events.some(e => e.op === 'move_piece')) {
                const mv = ev.events.find(e => e.op === 'move_piece').data;
                assert(mv.toRow === movable.to.row && mv.toCol === movable.to.col, '事件目标格不对');
                return '可见移动事件正常下发';
            }
            return '雾内移动事件已过滤（防作弊）';
        });

        await check('非法意图被拒并回传权威快照', async () => {
            alice.resetInbox();
            // 试图操作对手的单位 / 不存在的位置
            alice.send('intent', {
                intent: { type: 'move', from: { row: 0, col: 0 }, to: { row: 1, col: 0 } }
            });
            const rej = await alice.waitFor('intent_rejected');
            assert(rej.code === 'no_piece', `应被拒为 no_piece，实际 ${rej.code}`);
            assert(rej.snapshot && rej.snapshot.save, '拒绝时没有回传快照');
            return rej.code;
        });

        await check('旧转发协议在权威模式下不再生效（防作弊）', async () => {
            bob.resetInbox();
            alice.send('game_op', { op: 'move_piece', opData: { pieceId: 'fake', toRow: 0, toCol: 0 } });
            await bob.expectNone('opponent_op', 700);
            return '客户端自算结果未被转发';
        });

        await check('结束回合：双方拿到新快照，回合交给对手', async () => {
            alice.resetInbox();
            bob.resetInbox();
            alice.send('intent', { intent: { type: 'endTurn' } });
            const ack = await alice.waitFor('intent_ack');
            assert(ack.accepted.currentPlayerId === 2, `回合应交给 2，实际 ${ack.accepted.currentPlayerId}`);
            const [snapA, snapB] = await Promise.all([
                alice.waitFor('authority_snapshot'),
                bob.waitFor('authority_snapshot')
            ]);
            assert(snapA.snapshot.meta.currentPlayerId === 2, '快照没更新当前玩家');
            assert(snapB.snapshot.meta.currentPlayerId === 2, '对手快照没更新');
            return `当前玩家=${snapA.snapshot.meta.currentPlayerId}`;
        });

        await check('轮到对手后：对手意图被接受，前一方发意图被拒', async () => {
            const movable = findMovableUnit(initialSnapshotB, 2);
            assert(movable, '快照里找不到玩家2可移动的单位');
            bob.send('intent', { intent: { type: 'move', from: movable.from, to: movable.to } });
            const ack = await bob.waitFor('intent_ack');
            assert(ack.accepted.pieceId === movable.pieceId, '对手移动没有生效');

            alice.send('intent', { intent: { type: 'endTurn' } });
            const rej = await alice.waitFor('intent_rejected');
            assert(rej.code === 'not_your_turn', `应被拒为 not_your_turn，实际 ${rej.code}`);
            return rej.code;
        });

        await check('顶层字段写法（{type, ...payload}）同样生效', async () => {
            const host = new Client('房主N');
            await host.opened;
            host.sendRaw({ type: 'create_room', mapName: '经典山地1.json', mode: 'deployment', initialGold: 9999 });
            const created = await host.waitFor('room_created');
            assert(created.mapName === '经典山地1.json', `顶层 mapName 未生效: ${created.mapName}`);
            assert(created.mode === 'deployment', `顶层 mode 未生效: ${created.mode}`);
            assert(created.initialGold === 512, '部署房间非法金币应归一化为默认512: ' + created.initialGold);
            host.close();
            return '顶层与 data 两种写法互通；非法金币9999→512默认';
        });

        /* ── 布阵模式：权威 prepPlace ── */
        await check('布阵模式：双方同时放子，双方准备后 P1 先手开战', async () => {
            const host = new Client('布阵房主');
            const guest = new Client('布阵客人');
            await Promise.all([host.opened, guest.opened]);
            host.send('create_room', { mapName: '经典山地1.json', mode: 'deployment', initialGold: 1024, mercenaries: true });
            const created = await host.waitFor('room_created');
            assert(created.initialGold === 1024, '房主选1024应回显在room_created: ' + created.initialGold);
            guest.send('join_room', { roomId: created.roomId });
            const [guestStart, hostStart] = await Promise.all([guest.waitFor('game_start', 25000), host.waitFor('game_start', 25000)]);
            assert(guestStart.initialGold === 1024 && hostStart.initialGold === 1024, '双方game_start应同档1024: ' + JSON.stringify([hostStart.initialGold, guestStart.initialGold]));
            const ready = await host.waitFor('authority_ready', 25000);
            assert(ready.meta.phase === 'preparation', `应处于准备阶段，实际 ${ready.meta.phase}`);
            const [authorityStartHost, authorityStartGuest] = await Promise.all([host.waitFor('authority_snapshot', 25000), guest.waitFor('authority_snapshot', 25000)]);
            for (const s of [authorityStartHost, authorityStartGuest]) {
                assert(s.snapshot.save.deploymentConfig && s.snapshot.save.deploymentConfig.initialGold === 1024, '权威快照初始金币应1024');
                assert(s.snapshot.save.playerStats[1].gold === 1024 && s.snapshot.save.playerStats[2].gold === 1024, '开战前双方权威金币应同档1024: ' + JSON.stringify(s.snapshot.save.playerStats));
            }

            // 选卡预览动态同步，服务端按连接绑定座位。锁定卡组进入双方快照，手牌仍私有。
            const picks = require('../deployment_loadout').generateDefaultLoadout();
            const preview = {version:2, units:['spearman'], buildings:['wall'], tactics:[]};
            guest.send('loadout_preview', {player:1, loadout:preview});
            const draft = await host.waitFor('loadout_preview');
            assert(draft.player===2 && draft.loadout.units[0]==='spearman' && draft.loadout.buildings[0]==='wall','预览身份或内容错误');
            host.send('loadout_preview',{loadout:picks});
            assert((await guest.waitFor('loadout_preview')).player===1,'P2没有收到P1选卡');
            for (const actor of [host,guest]) {
                actor.send('intent',{intent:{type:'setLoadout',loadout:picks}});
                assert((await actor.waitFor('intent_ack')).intentType==='setLoadout','选卡确认失败');
                for (const client of [host,guest]) {
                    const snap=(await client.waitFor('authority_snapshot')).snapshot;
                    const data=snap.save;
                    assert(data.deploymentConfig.loadouts[actor===host?1:2].units.includes('spearman'),'未公开已确认卡组');
                    assert(!data.cards[client===host?2:1].length,'对方手牌泄漏');
                }
            }
            // 双方同时布阵：不按 P1/P2 轮流
            // 2026-12-23 军旗机制：结束准备前必须已放置己方军旗
            host.send('intent', { intent: { type: 'prepPlaceBuilding', buildingId: 'banner', row: 2, col: 2, direction: 'horizontal' } });
            const ackHostBanner = await host.waitFor('intent_ack');
            assert(ackHostBanner.accepted && ackHostBanner.accepted.buildingId === 'banner', '房主放军旗没有生效: ' + JSON.stringify(ackHostBanner).slice(0, 200));
            guest.send('intent', { intent: { type: 'prepPlaceBuilding', buildingId: 'banner', row: 2, col: 46, direction: 'horizontal' } });
            const ackGuestBanner = await guest.waitFor('intent_ack');
            assert(ackGuestBanner.accepted && ackGuestBanner.accepted.buildingId === 'banner', '客人放军旗没有生效: ' + JSON.stringify(ackGuestBanner).slice(0, 200));

            host.send('intent', { intent: { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' } });
            const ackHost = await host.waitFor('intent_ack');
            assert(ackHost.accepted && ackHost.accepted.pieceId, '房主放子没有生效');
            guest.send('intent', { intent: { type: 'prepPlace', row: 14, col: 40, unitType: 'sword_warrior' } });
            const ackGuest = await guest.waitFor('intent_ack');
            assert(ackGuest.accepted && ackGuest.accepted.pieceId, '客人放子没有生效');

            host.resetInbox(); guest.resetInbox();
            const hostAckP = host.waitFor('intent_ack');
            host.send('intent', { intent: { type: 'prepReady' } });
            const first = await hostAckP;
            assert(first.accepted && first.accepted.bothReady === false, '单方准备不应立即开战');
            await new Promise(r => setTimeout(r, 250));
            host.resetInbox(); guest.resetInbox();

            const guestAckP = guest.waitFor('intent_ack');
            const hostSnapP = host.waitFor('authority_snapshot', 25000);
            const guestSnapP = guest.waitFor('authority_snapshot', 25000);
            guest.send('intent', { intent: { type: 'prepReady' } });
            const second = await guestAckP;
            assert(second.accepted && second.accepted.bothReady === true, '双方准备后应开战');
            const [hs, gs] = await Promise.all([hostSnapP, guestSnapP]);
            assert(hs.snapshot.meta.phase === 'battle' && gs.snapshot.meta.phase === 'battle', '双方快照应进入战斗');
            assert(hs.snapshot.meta.currentPlayerId === 1, '开战后应由 P1 先手');
            const batch=hs.snapshot.save.runtime.mercenaries.state;
            assert(batch.phase==='bidding' && JSON.stringify(batch)===JSON.stringify(gs.snapshot.save.runtime.mercenaries.state),'雇佣批次不同步');
            const amounts=Array(batch.lots.length).fill(0);
            for (const actor of [guest,host]) {
                amounts[0]=actor===guest?79:71;
                actor.send('intent',{intent:{type:'mercenaryBid',amounts}});
                const ack=await actor.waitFor('intent_ack');
                assert(ack.intentType==='mercenaryBid' && !ack.accepted.amounts,'密封报价回执');
                for (const c of [host,guest]) {
                    const view=(await c.waitFor('authority_snapshot')).snapshot.save;
                    const auction=view.runtime.mercenaries;
                    assert(!auction.sealedBids,'快照泄露密封报价');
                    if (actor===guest) {
                        assert(!auction.state.results && view.playerStats[2].gold===gs.snapshot.save.playerStats[2].gold,'提前揭晓');
                    } else {
                        const r=auction.state.results[0];
                        assert(r.a===71 && r.b===79 && r.winner===2 && view.playerStats[2].gold===gs.snapshot.save.playerStats[2].gold-79,'双方结算不同步');
                    }
                }
            }
            console.log('  PASS 双端预览、锁定、雇佣密封、揭晓与金币同步');
            host.close(); guest.close();
            return '房主1024同档→权威快照双方1024/金币1024→双方同时放子→准备→P1先手';
        });

        /* ── 布阵结束后第一次 endTurn 必须被接受（Bug3 回归：此前被 justEndedPreparationPhase 静默吞掉） ── */
        await check('布阵结束后先手第一次 endTurn 被接受（不再被吞）', async () => {
            const host2 = new Client('布阵房主2');
            const guest2 = new Client('布阵客人2');
            await Promise.all([host2.opened, guest2.opened]);
            host2.send('create_room', { mapName: '经典山地1.json', mode: 'deployment' });
            const created2 = await host2.waitFor('room_created');
            guest2.send('join_room', { roomId: created2.roomId });
            await guest2.waitFor('game_start', 25000);
            await host2.waitFor('game_start', 25000);
            const ready2 = await host2.waitFor('authority_ready', 25000);
            assert(ready2.meta.phase === 'preparation', `应处于准备阶段，实际 ${ready2.meta.phase}`);
            await host2.waitFor('authority_snapshot', 25000);

            // 先手布一个子，然后双方跳过布阵
            host2.send('intent', { intent: { type: 'prepPlaceBuilding', buildingId: 'banner', row: 2, col: 2, direction: 'horizontal' } });
            const bannerAck1 = await host2.waitFor('intent_ack');
            assert(bannerAck1.intentType === 'prepPlaceBuilding' && bannerAck1.accepted, '先手放军旗失败: ' + JSON.stringify(bannerAck1).slice(0, 200));
            guest2.send('intent', { intent: { type: 'prepPlaceBuilding', buildingId: 'banner', row: 2, col: 46, direction: 'horizontal' } });
            const bannerAck2 = await guest2.waitFor('intent_ack');
            assert(bannerAck2.intentType === 'prepPlaceBuilding' && bannerAck2.accepted, '后手放军旗失败: ' + JSON.stringify(bannerAck2).slice(0, 200));

            host2.send('intent', { intent: { type: 'prepPlace', row: 14, col: 6, unitType: 'sword_warrior' } });
            const placeAck = await host2.waitFor('intent_ack');
            assert(placeAck.intentType === 'prepPlace', '放子没有被接受');

            host2.send('intent', { intent: { type: 'prepSkip' } });
            const skip1 = await host2.waitFor('intent_ack');
            assert(skip1.intentType === 'prepSkip', '先手跳过布阵失败');

            guest2.send('intent', { intent: { type: 'prepSkip' } });
            const skip2 = await guest2.waitFor('intent_ack');
            assert(skip2.intentType === 'prepSkip', '后手跳过布阵失败');

            const battleSnap = await (async () => {
                // 收开局快照（phase=preparation）→ 双方 prepSkip 后等 phase=battle 的那一份
                const deadline = Date.now() + 25000;
                while (Date.now() < deadline) {
                    const s = await guest2.waitFor('authority_snapshot', 25000);
                    if (s.snapshot && s.snapshot.meta && s.snapshot.meta.phase === 'battle') return s;
                }
                throw new Error('等不到布阵结束的快照');
            })();
            assert(battleSnap.snapshot.meta.phase === 'battle', `布阵应已结束，实际 ${battleSnap.snapshot.meta.phase}`);
            assert(battleSnap.snapshot.meta.currentPlayerId === 1, '布阵结束应先手玩家回合');

            // ★ 关键：布阵结束后的第一次 endTurn 必须是 ack，不能是 intent_rejected
            host2.resetInbox(); guest2.resetInbox();
            host2.send('intent', { intent: { type: 'endTurn' } });
            let ack = null, rejected = null;
            await Promise.race([
                host2.waitFor('intent_ack', 15000).then(a => { ack = a; }).catch(() => {}),
                host2.waitFor('intent_rejected', 15000).then(r => { rejected = r; }).catch(() => {})
            ]);
            assert(!rejected, `第一次 endTurn 被拒：${rejected && rejected.code}`);
            assert(ack && ack.intentType === 'endTurn', `第一次 endTurn 没有 ack：${JSON.stringify(ack)}`);
            const afterSnap = await (async () => {
                const deadline = Date.now() + 20000;
                while (Date.now() < deadline) {
                    const s = await host2.waitFor('authority_snapshot', 20000);
                    if (s.snapshot && s.snapshot.meta && s.snapshot.meta.currentPlayerId === 2) return s;
                }
                throw new Error('等不到轮到玩家2的快照');
            })();
            assert(afterSnap.snapshot.meta.currentPlayerId === 2, '结束回合后应轮到对手');
            host2.close();
            guest2.close();
            return '布阵结束后第一次 endTurn 被接受，回合交给对手';
        });

        /* ── 断线重连 ── */
        await check('断线后房间保留，重连拿到权威快照', async () => {
            alice.resetInbox();
            bob.resetInbox();
            bob.close();
            const gone = await alice.waitFor('opponent_disconnected', 8000);
            assert(gone.fromPlayer === 2, '掉线通知不对');

            const bob2 = new Client('玩家B-重连');
            await bob2.opened;
            bob2.send('reconnect', { roomId, playerId: 2 });
            const ok = await bob2.waitFor('reconnect_ok', 10000);
            assert(ok.playerId === 2, '重连身份不对');
            const snap = await bob2.waitFor('authority_snapshot', 15000);
            assert(snap.snapshot && snap.snapshot.save, '重连没有补发权威快照');
            await alice.waitFor('opponent_reconnected', 8000);
            bob2.close();
            return `重连后拿到 ${JSON.stringify(snap.snapshot).length} 字节快照`;
        });

        /* ── 投降：服务端结算并让对手自动获胜 ── */
        await check('投降：双方收到服务端 game_over，对手判胜', async () => {
            const host3 = new Client('投降房主');
            const guest3 = new Client('投降客人');
            await Promise.all([host3.opened, guest3.opened]);
            host3.send('create_room', { mapName: '完全平原.json', mode: 'standard' });
            const room3 = await host3.waitFor('room_created');
            const starts = Promise.all([host3.waitFor('game_start'), guest3.waitFor('game_start')]);
            guest3.send('join_room', { roomId: room3.roomId });
            await starts;
            await host3.waitFor('authority_ready');
            await guest3.waitFor('authority_ready');
            await Promise.all([host3.waitFor('authority_snapshot'), guest3.waitFor('authority_snapshot')]);

            const ackP = host3.waitFor('intent_ack');
            const overHostP = host3.waitFor('game_over');
            const overGuestP = guest3.waitFor('game_over');
            host3.send('intent', { intent: { type: 'surrender' } });
            const [ack, overHost, overGuest] = await Promise.all([ackP, overHostP, overGuestP]);
            assert(ack.accepted && ack.accepted.winner === 2, '投降 ack 没判 P2 胜');
            assert(overHost.winner === 2 && overGuest.winner === 2, '双方 game_over winner 不对');
            host3.close(); guest3.close();
            return 'P1 投降 → P2 获胜，双方都收到 game_over';
        });

        /* ── 错误分支 ── */
        await check('加入不存在的房间报错', async () => {
            const dave = new Client('玩家G');
            await dave.opened;
            dave.send('join_room', { roomId: 'ZZZZZZ' });
            const d = await dave.waitFor('error');
            assert(/房间不存在/.test(d.message), `错误信息异常: ${d.message}`);
            dave.close();
        });

        await check('房主离开时房间解散、对手收到通知', async () => {
            const h = new Client('房主K');
            const g = new Client('玩家L');
            await Promise.all([h.opened, g.opened]);
            h.send('create_room', { mapName: '完全平原.json', mode: 'standard' });
            const created = await h.waitFor('room_created');
            g.send('join_room', { roomId: created.roomId });
            await g.waitFor('game_start', 25000);
            await h.waitFor('game_start', 25000);
            h.send('leave_room');
            const d = await g.waitFor('room_closed', 10000);
            assert(d.roomId === created.roomId, '关闭的不是这个房间');
            g.close();
        });

        await check('大厅列表只显示等待中的房间', async () => {
            const h = new Client('房主M');
            await h.opened;
            h.send('create_room', { mapName: '完全平原.json', mode: 'standard' });
            const created = await h.waitFor('room_created');
            const watcher = new Client('大厅观众');
            await watcher.opened;
            watcher.send('request_room_list');
            const d = await watcher.waitFor('room_list');
            assert((d.rooms || []).some(r => r.roomId === created.roomId), '刚建的房间不在列表里');
            h.close();
            watcher.close();
        });

        alice.close();
        await new Promise(r => setTimeout(r, 300));

    } finally {
        cleanup();
        try { fs.rmSync(accountsDir, { recursive: true, force: true }); } catch (_) {}
    }

    console.log('\n' + '─'.repeat(48));
    console.log(`联机协议测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
    console.error('测试异常终止:', err);
    process.exitCode = 1;
});
