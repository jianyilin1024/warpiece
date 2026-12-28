/**
 * server/engine/room_runtime.js — 把权威对局接进房间（服务端侧）
 *
 * 职责：
 *  - 开局时为房间创建 AuthoritativeMatch（失败不阻断，房间退回旧的转发模式）
 *  - 串行处理客户端意图（同一房间的意图必须按序结算）
 *  - 把权威结果翻译成对前端友好的报文：
 *      intent_ack      → 发起方（含 accepted/meta）
 *      intent_rejected → 发起方（含权威快照，用于回滚）
 *      authority_events→ 对手（逐条规则事件，复用现有 onlineSync.receive 渲染）
 *      authority_snapshot → 双方（回合边界/重连，整状态对齐）
 *  - 兼容：客户端没发 intent 时房间仍按旧的转发模式工作
 */
'use strict';

const { AuthoritativeMatch } = require('./match');
const resumeTicket = require('./resume_ticket');

const SNAPSHOT_EVERY_INTENTS = 8;   // 连续这么多条意图还没到回合边界，就补一次整状态对齐
// 每个权威对局要占一份 vm 沙箱 + 整局状态（实测约 40MB / 85ms）。
// 小机器上并发房间数要封顶，超出就退回旧的转发模式，保证还能玩。
const MAX_AUTHORITY_ROOMS = Number(process.env.MAX_AUTHORITY_ROOMS || 10);
let activeRoomCount = 0;

function createRoomRuntime(room, deps, opts) {
    const send = deps.send;
    const log = deps.log || (() => {});
    const runtimeOpts = opts || {};

    if (activeRoomCount >= MAX_AUTHORITY_ROOMS) {
        log(`[authority] 已达权威对局上限 ${MAX_AUTHORITY_ROOMS}，房间 ${room.id} 退回转发模式`);
        return { enabled: false, reason: 'capacity' };
    }

    let match = null;
    try {
        match = new AuthoritativeMatch({
            mapName: room.mapName,
            mode: room.mode,
            enforceLoadout: room.mode !== 'standard',
            mercenaries: room.mercenaries === true,
            initialGold: runtimeOpts.initialGold != null ? runtimeOpts.initialGold : room.initialGold,
            hotseatTest: !!runtimeOpts.hotseatTest || !!room.hotseatTest,
            mapData: room.hotseatTest ? room.hotseatMapData : null,
            rulesVersion: runtimeOpts.rulesVersion || room.rulesVersion || null,
            developerPreset: runtimeOpts.developerPreset || room.developerPreset || null,
            resumeState: runtimeOpts.resumeState || null
        });
    } catch (err) {
        log(`[authority] 房间 ${room.id} 创建权威对局失败，退回转发模式: ${err.message}`);
        return { enabled: false };
    }

    room.match = match;
    activeRoomCount++;
    room.intentSeq = 0;
    room.lastSnapshotSeq = match.seq || 0;
    room.chain = Promise.resolve();
    room.authority = true;

    const playerAt = pid => (pid === 1 ? room.slots[1] : room.slots[2]);
    const opponentAt = pid => (pid === 1 ? room.slots[2] : room.slots[1]);

    function broadcast(type, data) {
        send(playerAt(1), type, data);
        if (!room.hotseatTest) send(playerAt(2), type, data);
    }

    // 预览只在准备阶段双方之间传递，不触发抽卡、状态回滚、结算或持久化。
    const previews = {};
    function previewLoadout(pid, raw) {
        if (!match?.isPreparationPhase || room.hotseatTest || room.finished ||
            (pid !== 1 && pid !== 2) || match._loadoutFor(pid) || !raw || raw.version !== 2) return;
        if (![raw.units, raw.buildings, raw.tactics].every(list =>
            Array.isArray(list) && list.length <= 6 && list.every(id => typeof id === 'string' && id.length <= 64))) return;
        const D = match._loadoutApi();
        if (!D) return;
        const clean = D.normalizeLoadout(raw);
        if (['units','buildings','tactics'].some(key => clean[key].length !== raw[key].length)) return;
        previews[pid] = clean;
        send(opponentAt(pid), 'loadout_preview', { player: pid, loadout: clean });
    }

    function sendSnapshot(reason) {
        if (!match) return;
        // 防作弊：给每个玩家发的是按各自视野过滤后的快照，而不是同一份全量状态
        const snap1 = match.snapshotFor(1);
        const snap2 = match.snapshotFor(2);
        if (!snap1 || !snap1.save || !snap2 || !snap2.save) return;
        room.lastSnapshotSeq = match.seq;
        if (match.isPreparationPhase) {
            snap1.opponentPreview = previews[2] || null;
            snap2.opponentPreview = previews[1] || null;
        }
        if (room.hotseatTest) {
            // 同机热座测试：同一浏览器同时验证两位，回传完整权威状态（不进入公开在线、不泄露给第三账号）。
            send(playerAt(1), 'hotseat_snapshot', { snapshot: match.snapshot(), seq: match.seq, reason: reason || 'turn' });
            return;
        }
        send(playerAt(1), 'authority_snapshot', {
            snapshot: snap1,
            seq: match.seq,
            reason: reason || 'turn'
        });
        send(playerAt(2), 'authority_snapshot', {
            snapshot: snap2,
            seq: match.seq,
            reason: reason || 'turn'
        });
    }

    /**
     * 生成并下发“断线续玩检查点”：完整 match.snapshot()（非过滤视图）→ 服务端 AES-GCM 密封，
     * 客户端只拿到密文 + 自己的续玩票据并同步存入本机 localStorage。
     */
    function sendResumeCheckpoint(reason) {
        if (!match || match.finished || room.hotseatTest) return;
        const resumeId = room.resumeId;
        if (!resumeId || !room.resumeTokens || !room.resumePlayers) return;
        try {
            const full = match.snapshot(true);
            if (!full || !full.save || !full.meta) return;
            const payload = resumeTicket.buildPayload({
                resumeId,
                roomId: room.id,
                originRoomId: room.originRoomId || room.id,
                createdAt: room.resumeCreatedAt || Date.now(),
                expiresAt: room.resumeExpiresAt || (Date.now() + resumeTicket.TTL_MS),
                players: room.resumePlayers,
                tokens: room.resumeTokens,
                mapName: room.mapName,
                mode: room.mode,
                save: full.save,
                meta: full.meta
            });
            const sealed = resumeTicket.sealCheckpoint(payload);
            const base = {
                resumeId,
                roomId: room.id,
                originRoomId: payload.originRoomId,
                mapName: room.mapName,
                mode: room.mode,
                seq: payload.state.meta.seq,
                round: payload.state.meta.round,
                currentPlayerId: payload.state.meta.currentPlayerId,
                phase: payload.state.meta.phase,
                expiresAt: payload.expiresAt,
                issuedAt: payload.issuedAt,
                sealedCheckpoint: sealed,
                checkpointHash: resumeTicket.checkpointHash(sealed),
                stateHash: payload.stateHash,
                reason: reason || 'checkpoint'
            };
            for (const pid of [1, 2]) {
                const ws = playerAt(pid);
                const opp = pid === 1 ? 2 : 1;
                const opponentName = room.resumePlayers && room.resumePlayers[opp]
                    ? (room.resumePlayers[opp].displayName || room.resumePlayers[opp].username || ('玩家' + opp)) : ('玩家' + opp);
                if (ws) send(ws, 'resume_checkpoint', Object.assign({}, base, {
                    playerId: pid,
                    resumeToken: room.resumeTokens[pid],
                    opponentName
                }));
            }
        } catch (err) {
            log(`[authority] 生成续玩检查点失败（不影响对局）: ${err.message}`);
        }
    }

    /** 开局：把权威初始状态推给双方 */
    function start() {
        sendSnapshot('start');
        send(playerAt(1), 'authority_ready', { playerId: 1, map: match.mapInfo(), meta: match.meta() });
        send(playerAt(2), 'authority_ready', { playerId: 2, map: match.mapInfo(), meta: match.meta() });
        sendResumeCheckpoint('start');
    }

    function enqueue(pid, intent) {
        room.chain = room.chain.then(() => handleIntent(pid, intent)).catch((err) => {
            log(`[authority] 房间 ${room.id} 意图链异常: ${err.message}`);
        });
        return room.chain;
    }

    async function handleIntent(pid, intent) {
        if (!match) return;
        const target = playerAt(pid);
        const result = await match.applyIntent(pid, intent);

        if (!result.ok) {
            const rejectSnapshot = room.hotseatTest ? match.snapshot() : match.snapshotFor(pid);
            send(target, 'intent_rejected', {
                seq: result.meta ? result.meta.seq : match.seq,
                code: result.code,
                error: result.error,
                meta: result.meta,
                snapshot: rejectSnapshot || result.snapshot || null
            });
            // 拒绝也要让对手回到权威状态（万一它本地被同步过）
            sendSnapshot('reject');
            log(`[authority] 房间 ${room.id} P${pid} 意图被拒 ${result.code}: ${result.error}`);
            return;
        }

        room.intentSeq++;
        send(target, 'intent_ack', {
            seq: result.seq,
            intentType: intent.type,
            accepted: result.accepted,
            meta: result.meta
        });

        // 规则事件只发给对手：发起方已经在本地执行过（客户端预测）
        // 防作弊：对手只收到自己视野内的事件，避免通过事件日志看到雾内单位
        const events = result.events || [];
        const opponentPid = pid === 1 ? 2 : 1;
        const visibleEvents = match.filterEventsForPlayer
            ? match.filterEventsForPlayer(opponentPid, events)
            : events;
        if (visibleEvents.length && !room.hotseatTest) {
            send(opponentAt(pid), 'authority_events', {
                seq: result.seq,
                fromPlayer: pid,
                events: visibleEvents
            });
        }

        if (intent.type === 'setLoadout') delete previews[pid];
        const boundary = intent.type === 'mercenaryBid' || intent.type === 'setLoadout' || intent.type === 'endTurn' || intent.type === 'prepSkip' || intent.type === 'prepReady'
            || intent.type === 'moveGroup' || intent.type === 'rotate' || intent.type === 'surrender'
            || intent.type === 'drawCard' || intent.type === 'chooseCardDraft' || intent.type === 'publicEventBid' || intent.type === 'upgradeBase'
            || intent.type === 'recruit' || intent.type === 'placeBuilding' || intent.type === 'playCard'
            || intent.type === 'discardCard'
            || intent.type === 'deletePiece'
            || intent.type === 'toggleShield' || intent.type === 'toggleCavalry'
            || intent.type === 'toggleAttackMode' || intent.type === 'reinforcePlace'
            || intent.type === 'ballistaWind' || intent.type === 'crossbowWind';
        const drifted = match.seq - room.lastSnapshotSeq >= SNAPSHOT_EVERY_INTENTS;
        if (boundary || drifted || match.finished) {
            sendSnapshot(boundary ? 'turn' : (match.finished ? 'game_over' : 'sync'));
        }
        if (match.finished) {
            room.finished = true;
            try { if (typeof deps.onFinished === 'function') deps.onFinished(room, match); } catch (_) { /* ignore */ }
            broadcast('game_over', { winner: match.winner, authoritative: true });
        } else {
            sendResumeCheckpoint('intent');
        }
    }

    const dispose = () => {
        if (!room.match) return;
        room.match.dispose();
        room.match = null;
        room.runtime = null;
        activeRoomCount = Math.max(0, activeRoomCount - 1);
    };

    return {
        enabled: true,
        start,
        enqueue,
        previewLoadout,
        sendSnapshot,
        sendResumeCheckpoint,
        dispose,
        get match() { return match; },
        get seq() { return match ? match.seq : 0; }
    };
}

function getActiveRoomCount() {
    return activeRoomCount;
}

/** 联机防作弊：权威对局容量不足时不允许开新局（不能再退回客户端互信的转发模式） */
function canCreateAuthorityRoom() {
    return activeRoomCount < MAX_AUTHORITY_ROOMS;
}

module.exports = { createRoomRuntime, getActiveRoomCount, canCreateAuthorityRoom, SNAPSHOT_EVERY_INTENTS, MAX_AUTHORITY_ROOMS };
