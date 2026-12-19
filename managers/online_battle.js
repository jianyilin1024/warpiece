class OnlineBattle {
    constructor() {
        this.ws = null;
        this.connected = false;
        this.roomId = null;
        this.playerId = null;
        this.isHost = false;
        this.mapName = null;
        this.mode = null;
        this.game = null;
        this.inGame = false;
        // 服务端权威模式：由服务端结算，本端只发意图
        this.authority = false;
        this.authoritySeq = 0;

        this.callbacks = {
            onRoomList: null,
            onRoomCreated: null,
            onRoomJoined: null,
            onOpponentJoined: null,
            onGameStart: null,
            onOpponentAction: null,
            onGameStateUpdate: null,
            onOpponentOp: null,
            onReconnectOk: null,
            onPrepPlace: null,
            onPrepSkip: null,
            onGameOver: null,
            onOpponentDisconnected: null,
            onOpponentReconnected: null,
            onOpponentLeft: null,
            onRoomClosed: null,
            onAuthorityReady: null,
            onAuthoritySnapshot: null,
            onAuthorityEvents: null,
            onIntentAck: null,
            onIntentRejected: null,
            onError: null,
            onConnectionChange: null,
            onTurnAck: null,
            onResumeCheckpoint: null,
            onResumeWaiting: null,
            onResumeError: null,
            onResumeCancelled: null
        };
    }

    connect(serverUrl) {
        if (this.ws) {
            this.disconnect();
        }

        this.ws = new WebSocket(serverUrl);

        this.ws.onopen = () => {
            this.connected = true;
            if (this.callbacks.onConnectionChange) {
                this.callbacks.onConnectionChange(true);
            }
        };

        this.ws.onclose = () => {
            this.connected = false;
            this.inGame = false;
            if (this.callbacks.onConnectionChange) {
                this.callbacks.onConnectionChange(false);
            }
        };

        this.ws.onerror = () => {
            this.connected = false;
            if (this.callbacks.onError) {
                this.callbacks.onError({ message: '无法连接服务器' });
            }
        };

        this.ws.onmessage = (event) => {
            let msg;
            try {
                msg = JSON.parse(event.data);
            } catch (e) {
                return;
            }

            this._handleMessage(msg);
        };
    }

    disconnect() {
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.connected = false;
        this.roomId = null;
        this.playerId = null;
        this.isHost = false;
        this.inGame = false;
    }

    _send(data) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            // 在线对战要求登录：每次发送自动带账号令牌，服务端创建/加入房间时会校验
            let payload = data;
            try {
                const token = localStorage.getItem('warpiece.account.token');
                if (token && data && typeof data === 'object') {
                    payload = Object.assign({}, data, { token });
                }
            } catch (_) { /* 隐私模式/非浏览器环境 */ }
            this.ws.send(JSON.stringify(payload));
        }
    }

    _rememberRoom(d) {
        this.roomId = d.roomId;
        this.playerId = d.playerId;
        this.isHost = d.playerId === 1;
        if (d.mapName) this.mapName = d.mapName;
        if (d.mode) this.mode = d.mode;
    }

    _handleMessage(msg) {
        // 服务端统一发 { type, data: {...} }，业务字段都在 data 里
        const d = msg.data || {};
        const cb = this.callbacks;
        switch (msg.type) {

            case 'room_list':
                cb.onRoomList && cb.onRoomList(d.rooms || []);
                break;

            case 'room_created':
                this._rememberRoom(d);
                cb.onRoomCreated && cb.onRoomCreated(d);
                cb.onRoomJoined && cb.onRoomJoined(d.roomId, true);
                break;

            case 'room_joined':
                this._rememberRoom(d);
                cb.onRoomJoined && cb.onRoomJoined(d.roomId, false);
                break;

            case 'opponent_joined':
                cb.onOpponentJoined && cb.onOpponentJoined(d);
                break;

            case 'game_start':
                // 双方都会收到：playerId 决定自己是 1 号（先手/左）还是 2 号
                this._rememberRoom(d);
                this.inGame = true;
                cb.onGameStart && cb.onGameStart({
                    roomId: d.roomId,
                    mapName: d.mapName,
                    mode: d.mode,
                    playerId: d.playerId,
                    mapData: d.mapData,
                    resumed: !!d.resumed,
                    resumeId: d.resumeId || null,
                    resumeMeta: d.resumeMeta || null,
                    previousRoomId: d.previousRoomId || null
                });
                break;

            case 'reconnect_ok':
                this._rememberRoom(d);
                this.inGame = true;
                cb.onReconnectOk && cb.onReconnectOk(d);
                break;

            case 'opponent_action':
                cb.onOpponentAction && cb.onOpponentAction(d.action, d.fromPlayer);
                break;

            case 'game_state_update':
                cb.onGameStateUpdate && cb.onGameStateUpdate(d.stateData, d.fromPlayer);
                break;

            case 'game_over':
            case 'opponent_game_over':
                cb.onGameOver && cb.onGameOver({ winner: d.winner, fromOpponent: true });
                break;

            case 'opponent_op':
                cb.onOpponentOp && cb.onOpponentOp(d.op, d.opData, d.fromPlayer);
                break;

            case 'prep_place':
                cb.onPrepPlace && cb.onPrepPlace(d.unitData, d.fromPlayer);
                break;

            case 'prep_skip':
                cb.onPrepSkip && cb.onPrepSkip(d.stateData, d.fromPlayer);
                break;

            case 'opponent_disconnected':
                cb.onOpponentDisconnected && cb.onOpponentDisconnected(d.fromPlayer);
                break;

            case 'opponent_reconnected':
                cb.onOpponentReconnected && cb.onOpponentReconnected(d.fromPlayer);
                break;

            case 'opponent_left':
                cb.onOpponentLeft && cb.onOpponentLeft(d.fromPlayer);
                break;

            case 'room_closed':
                cb.onRoomClosed && cb.onRoomClosed(d);
                break;

            /* ── 断线续玩 ── */
            case 'resume_checkpoint':
                cb.onResumeCheckpoint && cb.onResumeCheckpoint(d);
                break;

            case 'resume_waiting':
                cb.onResumeWaiting && cb.onResumeWaiting(d);
                break;

            case 'resume_error':
                cb.onResumeError && cb.onResumeError(d);
                break;

            case 'resume_cancelled':
                cb.onResumeCancelled && cb.onResumeCancelled(d);
                break;

            case 'turn_ack':
                cb.onTurnAck && cb.onTurnAck(d.fromPlayer);
                break;

            /* ── 服务端权威通道 ── */
            case 'authority_ready':
                this.authority = true;
                if (d.meta) this.authorityMeta = d.meta;
                cb.onAuthorityReady && cb.onAuthorityReady(d);
                break;

            case 'authority_snapshot':
                this.authority = true;
                this.authoritySeq = d.seq || this.authoritySeq;
                if (d.snapshot && d.snapshot.meta) this.authorityMeta = d.snapshot.meta;
                cb.onAuthoritySnapshot && cb.onAuthoritySnapshot(d);
                break;

            case 'authority_events':
                this.authoritySeq = d.seq || this.authoritySeq;
                cb.onAuthorityEvents && cb.onAuthorityEvents(d.events || [], d.fromPlayer, d);
                break;

            case 'intent_ack':
                this.authoritySeq = d.seq || this.authoritySeq;
                if (d.meta) this.authorityMeta = d.meta;
                cb.onIntentAck && cb.onIntentAck(d);
                break;

            case 'intent_rejected':
                this.authoritySeq = d.seq || this.authoritySeq;
                try {
                    if (!this.recentFailures) this.recentFailures = [];
                    const lastIntent = (this.recentIntents && this.recentIntents.length)
                        ? this.recentIntents[this.recentIntents.length - 1].intent : null;
                    this.recentFailures.push({
                        at: new Date().toISOString(),
                        code: d.code || null,
                        error: d.error || null,
                        seq: d.seq != null ? d.seq : null,
                        intent: lastIntent
                    });
                    if (this.recentFailures.length > 10) this.recentFailures.shift();
                } catch (_) { /* ignore */ }
                cb.onIntentRejected && cb.onIntentRejected(d);
                break;

            case 'error':
                cb.onError && cb.onError(d);
                break;
        }
    }

    createRoom(mapName, mode) {
        this._send({ type: 'create_room', mapName, mode });
    }

    joinRoom(roomId) {
        this._send({ type: 'join_room', roomId });
    }

    leaveRoom() {
        this._send({ type: 'leave_room' });
        this.roomId = null;
        this.isHost = false;
        this.inGame = false;
    }

    /** 断线/刷新后坐回原座位 */
    reconnect(roomId, playerId) {
        this._send({ type: 'reconnect', roomId, playerId });
    }

    /** 大厅：提交本机保存的续玩检查点（与另一位玩家在等待期内各自提交同一局后自动恢复） */
    claimResume(record) {
        if (!record) return;
        this._send({
            type: 'resume_claim',
            resumeId: record.resumeId,
            playerId: record.playerId,
            resumeToken: record.resumeToken,
            sealedCheckpoint: record.sealedCheckpoint,
            checkpointHash: record.checkpointHash || null
        });
    }

    cancelResume(resumeId) {
        this._send({ type: 'resume_cancel', resumeId });
    }

    sendGameAction(action) {
        this._send({ type: 'game_action', action });
    }

    /** 服务端权威：只上报「想做什么」 */
    sendIntent(intent) {
        if (!intent || !intent.type) return;
        // BUG 快照用：最近发出的意图（联机权威模式下排查「本地预测 vs 服务端」很有用）
        if (!this.recentIntents) this.recentIntents = [];
        try {
            this.recentIntents.push({
                at: new Date().toISOString(),
                type: intent.type,
                intent: JSON.parse(JSON.stringify(intent))
            });
            if (this.recentIntents.length > 10) this.recentIntents.shift();
        } catch (_) { /* ignore */ }
        this._send({ type: 'intent', intent });
    }

    sendGameOp(op, opData) {
        if (this.authority) return;   // 权威模式下不再上报自算结果
        this._send({ type: 'game_op', op, opData });
    }

    syncGameState(stateData) {
        if (this.authority) return;   // 整状态由服务端快照下发
        this._send({ type: 'game_state_sync', stateData });
    }

    sendPrepPlace(unitData) {
        if (this.authority) {
            this.sendIntent({
                type: 'prepPlace',
                row: unitData.row,
                col: unitData.col,
                unitType: unitData.type,
                direction: unitData.direction || null
            });
            return;
        }
        this._send({ type: 'prep_place', unitData });
    }

    sendPrepSkip(stateData) {
        if (this.authority) {
            this.sendIntent({ type: 'prepSkip' });
            return;
        }
        this._send({ type: 'prep_skip', stateData });
    }

    declareGameOver(winner) {
        // 权威模式：投降交给服务端结算，由服务端把 game_over 广播给双方
        if (this.authority) {
            this.sendIntent({ type: 'surrender' });
            return;
        }
        this._send({ type: 'game_over', winner });
    }

    sendTurnAck() {
        this._send({ type: 'turn_ack' });
    }

    requestRoomList() {
        this._send({ type: 'request_room_list' });
    }

    on(event, callback) {
        if (this.callbacks.hasOwnProperty(event)) {
            this.callbacks[event] = callback;
        }
    }

    off(event) {
        if (this.callbacks.hasOwnProperty(event)) {
            this.callbacks[event] = null;
        }
    }
}

window.OnlineBattle = OnlineBattle;
