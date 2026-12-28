class OnlineBattle {
    constructor() {
        this.ws = null;
        this.connected = false;
        this.roomId = null;
        this.playerId = null;
        this.isHost = false;
        this.mapName = null;
        this.mode = null;
        this.initialGold = null;
        this.game = null;
        this.inGame = false;
        // 服务端权威模式：由服务端结算，本端只发意图
        this.authority = false;
        this.authoritySeq = 0;
        // 权威快照与本地乐观预测的时序对账：
        //  - _pendingIntents：已发给服务端但尚未收到 intent_ack / intent_rejected 的意图；
        //  - 在途期间收到的 authority_snapshot 是「处理这些意图之前」的状态，直接应用会把已移动/已攻击的
        //    单位回退成旧坐标/旧血量（随后本地用旧坐标发起攻击 → 服务端 no_piece/illegal_attack → 本地预测
        //    击杀被回滚，玩家看到“砍死的单位又出现”）。先暂存，待在途意图清空后只应用不比已确认状态旧的快照。
        this._pendingIntents = [];
        this._deferredAuthoritySnapshot = null;
        this._lastAckSeq = 0;
        this._lastRejectSeq = 0;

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
        this._pendingIntents = [];
        this._deferredAuthoritySnapshot = null;
        this._lastAckSeq = 0;
        this._lastRejectSeq = 0;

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
            this._pendingIntents = [];
            this._deferredAuthoritySnapshot = null;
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
        this._pendingIntents = [];
        this._deferredAuthoritySnapshot = null;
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
        if (d.initialGold != null) this.initialGold = Number(d.initialGold);
    }

    _handleMessage(msg) {
        // 服务端统一发 { type, data: {...} }，业务字段都在 data 里
        const d = msg.data || {};
        const cb = this.callbacks;
        switch (msg.type) {

            case 'loadout_preview':
                this.opponentPreview = d.loadout;
                if (typeof window !== 'undefined') window.LoadoutSelection?.syncOnline?.(this);
                break;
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
                    previousRoomId: d.previousRoomId || null,
                    initialGold: d.initialGold != null ? Number(d.initialGold) : this.initialGold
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
                if (d.op === 'attack') this._playRemoteProjectiles([{ op: 'attack', data: d.opData }]);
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
                // 有在途本地意图时，这个快照可能早于本地预测（服务端尚未处理那些意图）。
                // 暂存最新一条，等在途意图全部确认/拒绝后再决定是否应用，避免旧状态覆盖乐观结果。
                if (this._pendingIntents && this._pendingIntents.length > 0) {
                    const prev = this._deferredAuthoritySnapshot;
                    const prevSeq = prev && prev.seq != null ? Number(prev.seq) : -1;
                    const curSeq = d.seq != null ? Number(d.seq) : 0;
                    if (!prev || curSeq >= prevSeq) this._deferredAuthoritySnapshot = d;
                    break;
                }
                this._deferredAuthoritySnapshot = null;
                cb.onAuthoritySnapshot && cb.onAuthoritySnapshot(d);
                break;

            case 'authority_events':
                this.authoritySeq = d.seq || this.authoritySeq;
                // 权威事件只发给对手：为对手的远程 attack 事件补播箭矢（不改血量/规则）
                this._playRemoteProjectiles(d.events || []);
                cb.onAuthorityEvents && cb.onAuthorityEvents(d.events || [], d.fromPlayer, d);
                break;

            case 'intent_ack':
                this.authoritySeq = d.seq || this.authoritySeq;
                if (d.meta) this.authorityMeta = d.meta;
                if (d.seq != null) this._lastAckSeq = Math.max(this._lastAckSeq, Number(d.seq) || 0);
                this._removePendingIntent(d.intentType);
                if (!this._pendingIntents.length) this._flushDeferredAuthoritySnapshot();
                cb.onIntentAck && cb.onIntentAck(d);
                break;

            case 'intent_rejected':
                this.authoritySeq = d.seq || this.authoritySeq;
                if (d.seq != null) this._lastRejectSeq = Math.max(this._lastRejectSeq, Number(d.seq) || 0);
                this._removePendingIntent(null);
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
                if (!this._pendingIntents.length) this._flushDeferredAuthoritySnapshot();
                break;

            case 'error':
                cb.onError && cb.onError(d);
                break;
        }
    }

    /** 取当前游戏实例：优先显式注入（测试/未来接线），否则取页面全局 game */
    _resolveGame() {
        if (this.game) return this.game;
        try {
            if (typeof window !== 'undefined' && window.game) return window.game;
            if (typeof game !== 'undefined') return game;
        } catch (_) { /* ignore */ }
        return null;
    }

    /**
     * 对手的权威 attack 事件到达时补播远程箭矢动画（公共 BUG w3vx：在线模式下一个玩家射出的箭
     * 另一个玩家看不到）。只处理发给本端的对手事件；本端自己发起的攻击已有本地预测动画。
     * 纯表现：失败不影响事件分发/规则状态。
     */
    _playRemoteProjectiles(events) {
        try {
            if (!Array.isArray(events) || events.length === 0) return 0;
            if (typeof UnitRenderer === 'undefined' || !UnitRenderer ||
                typeof UnitRenderer.remoteProjectileForAttack !== 'function' ||
                typeof UnitRenderer.playProjectile !== 'function') return 0;
            const g = this._resolveGame();
            if (!g) return 0;
            let played = 0;
            for (const ev of events) {
                if (!ev || ev.op !== 'attack') continue;
                const opts = UnitRenderer.remoteProjectileForAttack(ev.data, g);
                if (opts && UnitRenderer.playProjectile(opts)) played++;
            }
            return played;
        } catch (_) { return 0; }
    }

    createRoom(mapName, mode, options) {
        const payload = { type: 'create_room', mapName, mode, rulesVersion: '3.2', mercenaries: true }; try { const dp = window.DeveloperTestPreset && window.DeveloperTestPreset.read(); if (dp) payload.developerPreset = dp; } catch (_) {}
        // v3.1：房主开局设置（部署模式初始金币 512/1024）；服务端重新归一化，不信任客户端任意值。
        if (options && options.initialGold != null) payload.initialGold = Number(options.initialGold);
        this._send(payload);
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
    previewLoadout(loadout) {
        this._send({ type: 'loadout_preview', loadout });
    }

    sendIntent(intent) {
        if (!intent || !intent.type) return;
        // 只有真正发出去的意图才进在途队列（连接未就绪时 _send 会静默丢弃，不能等一个不会来的 ack）
        if (this.ws && this.ws.readyState === 1) {
            if (!this._pendingIntents) this._pendingIntents = [];
            this._pendingIntents.push({ type: intent.type, at: Date.now() });
        }
        // BUG 快照用：最近发出的意图（联机权威模式下排查「本地预测 vs 服务端」很有用）
        if (!this.recentIntents) this.recentIntents = [];
        try {
            this.recentIntents.push({
                at: new Date().toISOString(),
                type: intent.type,
                intent: intent.type === 'mercenaryBid' ? {type:intent.type} : JSON.parse(JSON.stringify(intent))
            });
            if (this.recentIntents.length > 10) this.recentIntents.shift();
        } catch (_) { /* ignore */ }
        this._send({ type: 'intent', intent });
    }

    /** 从在途意图队列移除一条（按类型匹配；无匹配时移除最早一条，服务端按发送顺序响应） */
    _removePendingIntent(type) {
        const list = this._pendingIntents || [];
        if (!list.length) return null;
        let idx = type ? list.findIndex(p => p && p.type === type) : -1;
        if (idx < 0) idx = 0;
        return list.splice(idx, 1)[0] || null;
    }

    /**
     * 在途意图清空后处理被暂存的权威快照：
     *  - 若快照 seq 比已确认的 ack/reject 更旧 → 它描述的是本地预测之前的状态，丢弃，避免回退已确认的操作；
     *  - 否则应用它（正常补齐回合/状态差异）。
     */
    _flushDeferredAuthoritySnapshot() {
        const d = this._deferredAuthoritySnapshot;
        this._deferredAuthoritySnapshot = null;
        if (!d) return;
        if (d.seq != null) {
            const seq = Number(d.seq) || 0;
            if (seq < this._lastAckSeq || seq < this._lastRejectSeq) return;
        }
        const cb = this.callbacks;
        cb.onAuthoritySnapshot && cb.onAuthoritySnapshot(d);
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
