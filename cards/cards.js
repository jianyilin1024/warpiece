class CardManager {
    constructor(game) {
        this.game = game;
        
        this.hasDrawnCard = false;
        this.recruitMode = false;
        
        this.cardTypes = {
            'battle_armor': new BattleArmorCard(),
            'quick_action': new QuickActionCard(),
            'battle_medic': new BattleMedicCard(),
            'rolling_connection': new RollingConnectionCard(),
            'charge_forward': new ChargeForwardCard(),
            'japanese_apology': new JapaneseApologyCard(),
            'light_possession': new LightPossessionCard(),
            'global_view': new GlobalViewCard(),
            'eternal_night': new EternalNightCard(),
            'sunshine': new SunshineCard(),
            'armor_piercing_edge': new ArmorPiercingEdgeCard(),
            'voodoo_doll': new VoodooDollCard(),
            'fire_attack': new FireAttackCard(),
            'transcendent_awakening': new TranscendentAwakeningCard(),
            'day_night_reversal': new DayNightReversalCard(),
            'reinforcements': new ReinforcementsCard(),
            'pray_for_rain': new PrayForRainCard(),
            'strong_wind': new StrongWindCard(),
            'scorching_sun': new ScorchingSunCard(),
            'duel_of_generals': new DuelOfGeneralsCard(),
            'war_spoils': new WarSpoilsCard(),
            'astrology': new AstrologyCard()
        };
        // 稳定的临时卡类型 id：存档/权威快照只存 id，不能再用 Date.now() 动态 id
        // （读档/在线快照恢复后 cardTypes 里找不到动态 id，手牌会变成空白/不可用）。
        this.cardTypes['light_possession_temp'] = new LightPossessionCard();
        this.cardTypes['light_possession_temp'].id = 'light_possession_temp';
        this.cardTypes['light_possession_temp'].setTemporary(true);

        this._onlinePreviewCard = null;
        this._onlinePreviewMove = null;
        
        this.playerCards = {
            1: [],
            2: []
        };
        
        // v3.2 手牌上限保留 3（用户 2026-12-26 明确确认）；不再抽取公共牌。
        this.maxCards = 3;
        this.draft = null;
        this._draftSerial = 0;
        this._v32Initialized = false;
        this._draftSent = null;
        this.usingCard = null;
        this.currentCardIndex = null;
        this.temporaryCards = {
            1: [],
            2: []
        };
        
        // v3.1.0：休养生息已删除；旧有锦囊牌库存 ceil(原库存/2)。
        // 公共牌（滚动联通/纵观全局/永夜诅咒/光武附体/阳光普照）库存保持原值。
        this.baseCardPoolConfig = {
            'quick_action': 2,
            'battle_armor': 4,
            'battle_medic': 2,
            'rolling_connection': 3,
            'charge_forward': 3,
            'japanese_apology': 1,
            'light_possession': 2,
            'global_view': 3,
            'eternal_night': 3,
            'sunshine': 4,
            'armor_piercing_edge': 2,
            'voodoo_doll': 2,
            'fire_attack': 3,
            'transcendent_awakening': 1,
            'day_night_reversal': 2,
            'reinforcements': 3,
            'pray_for_rain': 3,
            'strong_wind': 3,
            'scorching_sun': 3,
            'duel_of_generals': 4,
            'war_spoils': 2,
            'astrology': 2
        };
        
        // ── v3.1 卡池：v2=共享公共池(cardPool)+玩家独立锦囊池(playerCardPools)；
        // legacy=共享全量旧逻辑；旧v1=玩家独立全所选池只读兼容。
        this.playerCardPools = { 1: null, 2: null };
        this._loadoutSigs = { 1: null, 2: null };
        this._initialHands = { 1: [], 2: [] };
        this._playerTouched = { 1: false, 2: false };
        this._v2Applied = { 1: false, 2: false };
        this._restoredTacticPools = null;

        this.cardPool = this.createCardPool();
        
        this.drawInitialCards();
        
        this.setupEventListeners();
    }
    
    setupEventListeners() {
        eventBus.on('card:select', ({ card, index, player, element }) => {
            this.handleCardSelect(card, index, player, element);
        });
        
        eventBus.on('card:discard', ({ card, index, player, element }) => {
            this.handleCardDiscard(card, index, player, element);
        });
        
        eventBus.on('card:use', ({ cardId, index }) => {
            this.handleCardUse(cardId, index);
        });

        // 回合结束只退出选目标/清选牌态：手牌不删除、不返还、不扣 AP。
        eventBus.on('turn:end', () => {
            this.hasDrawnCard = false;
            if (this.usingCard || this._cardInFlight) this.cancelSelection();
        });

        // 右键取消选牌/选目标（非阻塞、不会触发浏览器菜单）
        this._contextCancelHandler = (e) => {
            if (!this.usingCard) return;
            try { e.preventDefault(); } catch (_) { /* ignore */ }
            this.cancelSelection();
        };
        document.addEventListener('contextmenu', this._contextCancelHandler);
    }
    
    getScaledCardCost(card) {
        if (!card) return 0;
        const baseCost = card.cost || 0;
        // 0 费卡不能因为 Math.max(1, ...) 被当成 1 费（快速行动/休养生息/超凡觉醒）
        if (baseCost === 0) return 0;
        const increment = (this.game.deploymentConfig && this.game.deploymentConfig.actionPointIncrement) || 8;
        const m = increment / 8;
        return Math.max(1, Math.round(baseCost * m));
    }
    
    handleCardSelect(card, index, player, cardElement) {
        if (player !== this.game.playerManager.currentPlayerId) {
            alert('当前不是你的回合！');
            return;
        }
        // 在线权威已发出上一张牌、尚未收到快照：忽略新的点牌，避免重复意图/残留选中
        if (this._cardInFlight) return;
        
        const currentPlayer = this.game.playerManager.players[player];
        if (currentPlayer && currentPlayer.restAndRecoverTurns > 0) {
            alert('休养生息期间无法使用指令卡！');
            return;
        }

        // 选目标时可以直接改选另一张牌：取消当前选目标态（卡牌一直留在手牌里，不需要返还）
        if (this.usingCard) {
            this.cancelSelection();
        }
        
        document.querySelectorAll('.card.selected').forEach(cardEl => {
            cardEl.classList.remove('selected');
        });
        
        if (cardElement && cardElement.classList) cardElement.classList.add('selected');
        
        if (this.game.selectionManager) {
            this.game.selectionManager.clearSelection();
        }
        
        eventBus.emit('card:use', { cardId: card.id, index });
    }
    
    async handleCardDiscard(card, index, player, cardElement) {
        if (player !== this.game.playerManager.currentPlayerId) {
            alert('当前不是你的回合！');
            return;
        }
        
        if (this.usingCard || this._cardInFlight) {
            alert('请先完成当前卡牌的使用！');
            return;
        }
        
        // 用角落非阻塞确认，不再弹原生居中对话框（测试覆写 window.confirm 时沿用其桩）
        const confirmDiscard = (typeof window !== 'undefined' && typeof window.wpAskConfirm === 'function')
            ? await window.wpAskConfirm(`确定要弃掉"${card.name}"吗？`)
            : confirm(`确定要弃掉"${card.name}"吗？`);
        if (!confirmDiscard) {
            return;
        }
        
        this.hideCardTooltip();
        // 在线权威：弃牌也必须由服务端移牌（不能本地移完，下一次权威快照又把它变回来）
        if (this.game.isOnlineMode && this.game.authorityMode) {
            const ob = this.game.onlineBattle;
            if (ob && ob.connected && typeof ob.sendIntent === 'function') {
                this.hideCardUseHint();
                ob.sendIntent({ type: 'discardCard', cardId: card.id, index });
            }
            return;
        }
        this.removeCardFromHand(player, card.id, index);
        this._playerTouched[player] = true;
        this.updateCardsDisplay();
        
        const cardName = card.name;
        console.log(`已弃掉卡牌: ${cardName}`);
    }
    
    /**
     * 解析卡牌所在手牌/临时区及准确索引；不在手里返回 null。
     * 临时卡用 index='temp_N'，普通手牌用数字索引（同名牌按索引区分）。
     */
    _resolveCardEntry(cardId, index) {
        const cp = this.game.playerManager.currentPlayerId;
        const temp = (this.temporaryCards && this.temporaryCards[cp]) || [];
        if (typeof index === 'string' && index.startsWith('temp_')) {
            const ti = parseInt(index.slice(5), 10);
            const id = Number.isInteger(ti) ? temp[ti] : null;
            if (!id || !this.cardTypes[id]) return null;
            return { card: this.cardTypes[id], cardId: id, index, source: 'temp', tempIndex: ti };
        }
        const hand = (this.playerCards && this.playerCards[cp]) || [];
        let i = Number.isInteger(index) ? index : -1;
        if (i < 0 || i >= hand.length || (cardId && hand[i] !== cardId)) i = cardId ? hand.indexOf(cardId) : -1;
        if (i < 0 || i >= hand.length) return null;
        const id = hand[i];
        if (!this.cardTypes[id]) return null;
        return { card: this.cardTypes[id], cardId: id, index: i, source: 'hand' };
    }

    /** 从手牌/临时区精确移除已使用的卡（只在成功使用后调用） */
    _removeResolvedEntry(entry) {
        if (!entry) return false;
        const cp = this.game.playerManager.currentPlayerId;
        if (entry.source === 'temp') {
            const arr = this.temporaryCards && this.temporaryCards[cp];
            if (!arr) return false;
            const ti = typeof entry.index === 'string' ? parseInt(entry.index.slice(5), 10) : Number(entry.index);
            if (Number.isInteger(ti) && ti >= 0 && ti < arr.length) { arr.splice(ti, 1); return true; }
            return false;
        }
        const hand = this.playerCards && this.playerCards[cp];
        if (!hand) return false;
        if (Number.isInteger(entry.index) && hand[entry.index] === entry.cardId) { hand.splice(entry.index, 1); return true; }
        const j = hand.indexOf(entry.cardId);
        if (j >= 0) { hand.splice(j, 1); return true; }
        return false;
    }

    /** 清空选牌/选目标 UI 状态；不删牌、不返还、不扣 AP（卡牌始终留在手牌里） */
    _clearCardSelectionState() {
        const active = this.usingCard || (this._usingCardEntry && this._usingCardEntry.card) || (this._pendingEntry && this._pendingEntry.card);
        if (active && typeof active.cancel === 'function') {
            try { active.cancel(this.game, this); } catch (_) { /* 清理型 cancel 失败不影响退出选牌 */ }
        }
        this.usingCard = null;
        this._usingCardEntry = null;
        this._pendingEntry = null;
        this.currentCardIndex = null;
        this.stopCardTargetPreview();
        this.hideCardUseHint();
        this.hideCardTooltip();
        if (typeof document !== 'undefined') {
            document.querySelectorAll('.card.selected').forEach(el => el.classList.remove('selected'));
        }
    }

    /** 权威快照到达后清空待确认/选牌 UI（手牌由快照恢复，成功才真正消失） */
    resetAfterSnapshot() {
        this._cardInFlight = null;
        this._clearCardSelectionState();
    }

    cancelSelection() {
        this._clearCardSelectionState();
        if (this.game.selectionManager) this.game.selectionManager.clearSelection();
    }

    /** 在线权威：发送 playCard 意图（卡牌留在手牌里，等权威快照成功才移除） */
    /* ───────── 光武附体（及同类卡）在线陨石化表现：动画与权威快照延迟应用 ───────── */

    /** 施放端：立即播放陨石动画，并在动画结束前暂存权威快照 */
    _beginLocalCardFx(card, cells, duration = 850) {
        if (typeof document === 'undefined') return;
        const list = (cells || []).map(c => ({ row: c.row, col: c.col }));
        this._cardFx = { cells: list, duration, endsAt: Date.now() + duration + 150, timer: null };
        try { card.showMeteorEffect(this.game, list); } catch (_) { /* ignore */ }
        if (this._cardFx.timer) clearTimeout(this._cardFx.timer);
        this._cardFx.timer = setTimeout(() => this._finishLocalCardFx(), duration + 170);
        this._scheduleDeferredFlush();
    }

    _finishLocalCardFx() {
        if (this._cardFx && this._cardFx.timer) { clearTimeout(this._cardFx.timer); this._cardFx.timer = null; }
        this._cardFx = null;
        this._flushDeferredAuthoritySnapshot();
    }

    /** 对手端：服务端通过 authority_events 广播实际落点（按己方视野过滤后的格子） */
    handleRemoteCardFx(data) {
        if (!data || data.kind !== 'light_possession') return;
        if (!Number.isInteger(data.row) || !Number.isInteger(data.col)) return;
        const duration = Number(data.duration) || 850;
        let fx = this._remoteCardFx;
        const now = Date.now();
        if (!fx || now > fx.endsAt + 80) {
            fx = this._remoteCardFx = { cells: [], duration, endsAt: now + duration + 150, started: false, timer: null };
        }
        fx.cells.push({ row: data.row, col: data.col });
        fx.endsAt = Math.max(fx.endsAt, now + duration + 150);
        if (!fx.started && typeof document !== 'undefined') {
            fx.started = true;
            setTimeout(() => this._playRemoteCardFx(fx), 25);
        }
        this._scheduleDeferredFlush();
    }

    _playRemoteCardFx(fx) {
        if (!fx || this._remoteCardFx !== fx) return;
        const card = this.cardTypes && this.cardTypes['light_possession'];
        try {
            if (card && typeof card.showMeteorEffect === 'function' && typeof document !== 'undefined') {
                card.showMeteorEffect(this.game, fx.cells);
            }
        } catch (_) { /* ignore */ }
        fx.endsAt = Date.now() + fx.duration + 150;
        if (fx.timer) clearTimeout(fx.timer);
        fx.timer = setTimeout(() => {
            if (this._remoteCardFx === fx) this._remoteCardFx = null;
            this._flushDeferredAuthoritySnapshot();
        }, fx.duration + 170);
    }

    /** game.applyAuthoritySnapshot 入口调用：动画未结束时暂存快照，动画结束再应用（不重复结算） */
    shouldDeferSnapshot(payload) {
        const now = Date.now();
        const localActive = !!(this._cardFx && now < this._cardFx.endsAt);
        const remoteActive = !!(this._remoteCardFx && now < this._remoteCardFx.endsAt);
        if (!localActive && !remoteActive) return false;
        this._deferredAuthoritySnapshot = payload;
        this._scheduleDeferredFlush();
        return true;
    }

    _scheduleDeferredFlush() {
        if (this._deferredFlushTimer) return;
        const t = [];
        if (this._cardFx) t.push(this._cardFx.endsAt);
        if (this._remoteCardFx) t.push(this._remoteCardFx.endsAt);
        if (!t.length) return;
        const wait = Math.max(0, Math.max(...t) - Date.now()) + 30;
        this._deferredFlushTimer = setTimeout(() => {
            this._deferredFlushTimer = null;
            this._flushDeferredAuthoritySnapshot();
        }, wait);
    }

    _flushDeferredAuthoritySnapshot() {
        const now = Date.now();
        const localActive = !!(this._cardFx && now < this._cardFx.endsAt);
        const remoteActive = !!(this._remoteCardFx && now < this._remoteCardFx.endsAt);
        const payload = this._deferredAuthoritySnapshot;
        if (!payload || localActive || remoteActive) {
            if (payload) this._scheduleDeferredFlush();
            return;
        }
        this._deferredAuthoritySnapshot = null;
        if (this._deferredFlushTimer) { clearTimeout(this._deferredFlushTimer); this._deferredFlushTimer = null; }
        try {
            this.game._flushingCardFxSnapshot = true;
            if (typeof this.game.applyAuthoritySnapshot === 'function') this.game.applyAuthoritySnapshot(payload);
        } catch (err) {
            console.error('[CardFx] 应用延迟快照失败:', err && err.message || err);
        } finally {
            this.game._flushingCardFxSnapshot = false;
        }
    }

    _sendPlayCardIntent(entry, target) {
        const card = entry && entry.card;
        if (!card) return false;
        const ob = this.game.onlineBattle;
        if (!ob || !ob.connected || typeof ob.sendIntent !== 'function') {
            alert('与服务器的连接已断开，请稍后重试');
            return false;
        }
        const intent = { type: 'playCard', cardId: entry.cardId, index: entry.index };
        if (target) intent.target = { row: target.row, col: target.col };
        ob.sendIntent(intent);
        this._cardInFlight = { cardId: entry.cardId, index: entry.index };
        this._clearCardSelectionState();
        return true;
    }

    /** 进入选目标态：手牌不动、AP 不扣；只设置提示/预览/选中态 */
    _enterTargetMode(entry) {
        if (!entry || !entry.card) return;
        const card = entry.card;
        this.usingCard = card;
        this._usingCardEntry = entry;
        this._pendingEntry = entry;
        this.currentCardIndex = entry.index;
        this.hideCardTooltip();
        this.showCardUseHint(card);
        this.startCardTargetPreview(card);
    }

    /** 本地（热座/单机）选目标：成功 → 移牌+扣 AP；失败 → 卡留手牌、AP 不变、退出选目标 */
    _executeLocalCardTarget(entry, row, col, piece) {
        const card = entry.card;
        let ok = false;
        try {
            if (card.type === 'map') {
                ok = typeof card.applyMapClick === 'function' && card.applyMapClick(this.game, this, row, col) !== false;
            } else if (card.type === 'unit') {
                ok = !!piece && card.apply(this.game, this, piece) !== false;
            }
        } catch (err) {
            console.error('卡牌结算异常:', err);
            ok = false;
        }
        if (ok) this._commitLocalCard(entry, piece);
        else this._abortLocalCard(entry);
        return ok;
    }

    /** 本地使用成功：此时才真正移出手牌并扣 AP（不再“先删后返还”） */
    _commitLocalCard(entry, targetPiece) {
        const cp = this.game.playerManager.currentPlayerId;
        const cost = this.getScaledCardCost(entry.card);
        if (cost > 0) this.game.playerManager.consumeActionPoints(cp, cost);
        this._removeResolvedEntry(entry);
        this._playerTouched[cp] = true;
        this._clearCardSelectionState();
        if (this.game.updateGameInfo) this.game.updateGameInfo();
        if (typeof this.updateCardsDisplay === 'function') this.updateCardsDisplay();
        if (targetPiece && this.game.updateUnitInfo) this.game.updateUnitInfo(targetPiece);
    }

    /** 本地取消/失败：保留手牌与 AP，仅退出选目标态 */
    _abortLocalCard(entry) {
        this._clearCardSelectionState();
        if (this.game.updateGameInfo) this.game.updateGameInfo();
    }

    /** 选目标预览（本地与在线共用；仅高亮，不结算、不拦截点击） */
    startCardTargetPreview(card) {
        this.stopCardTargetPreview();
        if (!card || card.type !== 'map' || card.needsTarget === false) return;
        this._previewCard = card;
        this._previewMoveHandler = (e) => {
            const t = e && e.target;
            const cell = t && typeof t.closest === 'function' ? t.closest('.cell') : null;
            if (!cell) { this._clearTargetPreviewCells(); return; }
            const row = parseInt(cell.dataset.row, 10);
            const col = parseInt(cell.dataset.col, 10);
            if (!Number.isFinite(row) || !Number.isFinite(col)) return;
            this._updateCardTargetPreview(row, col);
        };
        document.addEventListener('mousemove', this._previewMoveHandler, { capture: true });
    }

    _clearTargetPreviewCells() {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('.cell.card-target-preview').forEach(el => el.classList.remove('card-target-preview'));
    }

    _updateCardTargetPreview(row, col) {
        const card = this._previewCard;
        this._clearTargetPreviewCells();
        if (!card) return;
        const cells = card.id === 'japanese_apology'
            ? [{ row, col }]
            : (typeof card.get3x3Cells === 'function' ? card.get3x3Cells(this.game, row, col) : []);
        cells.forEach(cell => {
            const el = this.game.getCellElement
                ? this.game.getCellElement(cell.row, cell.col)
                : document.querySelector(`.cell[data-row="${cell.row}"][data-col="${cell.col}"]`);
            if (el) el.classList.add('card-target-preview');
        });
    }

    stopCardTargetPreview() {
        try {
            if (this._previewMoveHandler) document.removeEventListener('mousemove', this._previewMoveHandler, { capture: true });
        } catch (_) { /* ignore */ }
        this._previewMoveHandler = null;
        this._previewCard = null;
        this._clearTargetPreviewCells();
    }

    /** 选卡入口：即时/无目标卡立即生效；map/unit 卡进入选目标态（卡仍在手牌）；成功才消失 */
    handleCardUse(cardId, index) {
        if (this._cardInFlight) return; // 上一张牌等待权威快照确认，防连点重复意图
        const entry = this._resolveCardEntry(cardId, index);
        if (!entry) {
            console.error(`卡牌未找到或不在手中: ${cardId}`);
            this._clearCardSelectionState();
            return;
        }
        const card = entry.card;
        const cp = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players ? this.game.playerManager.players[cp] : null;

        // BUG 快照：出牌也算一步玩家操作
        if (this.game.recordOperation) {
            this.game.recordOperation('CARD', {
                cardId: entry.cardId,
                index: entry.index,
                cardType: card.type,
                player: cp
            });
        }

        if (player && Number(player.restAndRecoverTurns) > 0) {
            alert('休养生息期间无法使用指令卡！');
            this._clearCardSelectionState();
            return;
        }

        const cost = this.getScaledCardCost(card);
        if (this.game.playerManager.getActionPoints(cp) < cost) {
            alert(`行动点不足！需要${cost}点行动点。`);
            this._clearCardSelectionState();
            return;
        }

        const authority = this.game.isOnlineMode && this.game.authorityMode;
        const targetless = card.type === 'instant' || (card.type === 'map' && card.needsTarget === false);

        if (targetless) {
            // 点击即时卡/无目标卡：立即生效；在线只发意图，等快照成功后才从手牌消失
            if (authority) {
                // 光武附体：施放端先用确定性落点提前播放陨石动画；服务端仍权威结算，
                // 随后到达的权威快照会被 shouldDeferSnapshot 暂存到动画结束再应用。
                if (card.id === 'light_possession' && typeof card.computeStrikePlan === 'function' && typeof document !== 'undefined') {
                    try {
                        const plan = card.computeStrikePlan(this.game, cp);
                        if (plan && plan.strikeCells && plan.strikeCells.length) {
                            this._beginLocalCardFx(card, plan.strikeCells, 850);
                        }
                    } catch (_) { /* 表现层失败不影响出牌意图 */ }
                }
                if (!this._sendPlayCardIntent(entry, null)) this._clearCardSelectionState();
                return;
            }
            let ok = false;
            try { ok = card.apply(this.game, this) !== false; } catch (err) { console.error('卡牌结算异常:', err); ok = false; }
            if (ok) this._commitLocalCard(entry);
            else this._abortLocalCard(entry);
            return;
        }

        // 需要目标的卡：只进入选目标态，手牌/AP 都不动
        this._enterTargetMode(entry);
    }

    /** 本地/在线统一选目标执行（map 任意格 / 己方单位） */
    _executeCardTarget(target) {
        const entry = this._pendingEntry || this._usingCardEntry ||
            (this.usingCard ? this._resolveCardEntry(this.usingCard.id, this.currentCardIndex) : null);
        if (!entry) { this._clearCardSelectionState(); return false; }
        const row = target.row, col = target.col;
        if (this.game.isOnlineMode && this.game.authorityMode) {
            const sent = this._sendPlayCardIntent(entry, { row, col });
            if (!sent) this._clearCardSelectionState();
            return sent;
        }
        return this._executeLocalCardTarget(entry, row, col, target.piece || null);
    }

    /** 选中卡牌后点击地图/棋子：唯一目标入口（竞态/重复点击也只结算一次） */
    handleMapClick(row, col) {
        if (!this.usingCard || this.usingCard.type !== 'map' || this.usingCard.needsTarget === false) return false;
        return this._executeCardTarget({ row, col, piece: null });
    }

    handlePieceClick(piece, row, col) {
        if (!this.usingCard) return false;
        if (this.usingCard.type === 'map') return this.handleMapClick(row, col);
        if (!piece || piece.player !== this.game.playerManager.currentPlayerId) {
            alert('只能选择我方单位！');
            return true; // 已处理：不转去普通选中/攻击
        }
        if (this.usingCard.id === 'transcendent_awakening' && piece.type !== 'knight_apprentice') {
            alert('请选择一个骑士学徒！');
            return true; // 留在选目标态，可继续选择其它单位
        }
        return this._executeCardTarget({ row, col, piece });
    }

    showCardUseHint(card) {
        const hintElement = document.getElementById('card-use-hint');
        const nameElement = document.getElementById('card-use-name');
        
        if (hintElement && nameElement) {
            nameElement.textContent = card.name;
            const textEl = hintElement.querySelector('.card-use-text');
            if (textEl) {
                textEl.textContent = card.id === 'japanese_apology'
                    ? '请选择敌方单位（右键/Esc 取消）'
                    : (card.type === 'map'
                        ? '请选择目标格（右键/Esc 取消）'
                        : '请选择目标单位（右键/Esc 取消）');
            }
            hintElement.classList.add('active');
        }
        
        const cancelButton = document.getElementById('card-use-cancel');
        if (cancelButton) {
            cancelButton.onclick = () => {
                this.cancelSelection();
            };
        }
    }
    
    hideCardUseHint() {
        const hintElement = document.getElementById('card-use-hint');
        if (hintElement) {
            hintElement.classList.remove('active');
        }
    }
    
    showCardTooltip(event, card) {
        const tooltip = document.getElementById('card-tooltip');
        if (!tooltip) return;
        
        tooltip.innerHTML = `
            <div class="tooltip-name">
                ${card.name}
                <span class="tooltip-cost">消耗: ${this.getScaledCardCost(card)}</span>
            </div>
            <div class="tooltip-desc">${card.description}</div>
            <div class="tooltip-type">${card.type === 'instant' ? '立即生效' : card.type === 'unit' ? '单位有效' : '地图有效'}</div>
        `;
        
        const cardRect = event.target.getBoundingClientRect();
        const tooltipWidth = 280;
        const tooltipHeight = 120;
        
        let left = cardRect.right + 10;
        let top = cardRect.top;
        
        if (left + tooltipWidth > window.innerWidth) {
            left = cardRect.left - tooltipWidth - 10;
        }
        
        if (top + tooltipHeight > window.innerHeight) {
            top = window.innerHeight - tooltipHeight - 20;
        }
        
        if (top < 10) {
            top = 10;
        }
        
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;
        tooltip.style.display = 'block';
        tooltip.classList.add('show');
    }
    
    hideCardTooltip() {
        const tooltip = document.getElementById('card-tooltip');
        if (tooltip) {
            tooltip.classList.remove('show');
            tooltip.style.display = 'none';
        }
    }
    
    updateCardsDisplay() {
        try { this.renderDraftUI(); } catch (_) {}
        this.hideCardTooltip();
        
        let tooltip = document.getElementById('card-tooltip');
        if (!tooltip) {
            tooltip = document.createElement('div');
            tooltip.id = 'card-tooltip';
            tooltip.className = 'card-tooltip';
            document.body.appendChild(tooltip);
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const cardsContainer = document.getElementById('current-player-cards');
        
        if (!cardsContainer) return;
        
        cardsContainer.innerHTML = '';
        
        const playerCards = this.playerCards[currentPlayer];
        playerCards.forEach((cardId, index) => {
            const card = this.cardTypes[cardId];
            if (!card) return;
            
            const cardElement = document.createElement('div');
            cardElement.className = `card card-${cardId}`;
            cardElement.innerHTML = `
                <div class="card-cost">消耗: ${this.getScaledCardCost(card)}</div>
                <div class="card-name">${card.name}</div>
                <div class="card-desc">${card.description}</div>
            `;
            
            cardElement.addEventListener('click', (e) => {
                if (e.ctrlKey) {
                    eventBus.emit('card:discard', {
                        card,
                        index,
                        player: currentPlayer,
                        element: cardElement
                    });
                } else {
                    eventBus.emit('card:select', {
                        card,
                        index,
                        player: currentPlayer,
                        element: cardElement
                    });
                }
            });
            
            cardElement.addEventListener('mouseenter', (e) => {
                this.showCardTooltip(e, card);
            });
            
            cardElement.addEventListener('mouseleave', () => {
                this.hideCardTooltip();
            });
            
            cardsContainer.appendChild(cardElement);
        });
        
        const tempCards = this.temporaryCards[currentPlayer] || [];
        tempCards.forEach((cardId, index) => {
            const card = this.cardTypes[cardId];
            if (!card) return;
            
            const cardElement = document.createElement('div');
            cardElement.className = `card card-temporary`;
            cardElement.innerHTML = `
                <div class="card-cost">消耗: ${this.getScaledCardCost(card)}</div>
                <div class="card-name">${card.name} ★</div>
                <div class="card-desc">${card.description}</div>
            `;
            cardElement.style.border = '2px solid gold';
            cardElement.style.boxShadow = '0 0 10px rgba(255, 215, 0, 0.5)';
            
            cardElement.addEventListener('click', (e) => {
                if (e.ctrlKey) {
                    eventBus.emit('card:discard', {
                        card,
                        index: 'temp_' + index,
                        player: currentPlayer,
                        element: cardElement
                    });
                } else {
                    eventBus.emit('card:select', {
                        card,
                        index: 'temp_' + index,
                        player: currentPlayer,
                        element: cardElement
                    });
                }
            });
            
            cardElement.addEventListener('mouseenter', (e) => {
                this.showCardTooltip(e, card);
            });
            
            cardElement.addEventListener('mouseleave', () => {
                this.hideCardTooltip();
            });
            
            cardsContainer.appendChild(cardElement);
        });
    }
    
    removeCardFromHand(player, cardId, index = null) {
        if (typeof index === 'string' && index.startsWith('temp_')) {
            const tempIndex = parseInt(index.replace('temp_', ''));
            const tempCards = this.temporaryCards[player];
            if (tempIndex >= 0 && tempIndex < tempCards.length) {
                const removedCardId = tempCards.splice(tempIndex, 1)[0];
                // 只删除旧的动态临时卡类型（light_possession_temp_<时间戳>）；
                // 稳定类型 light_possession_temp 常驻 cardTypes，供读档/快照恢复使用。
                if (this.cardTypes[removedCardId] && removedCardId !== 'light_possession_temp' &&
                    String(removedCardId).startsWith('light_possession_temp_')) {
                    delete this.cardTypes[removedCardId];
                }
                return true;
            }
            return false;
        }
        
        const playerCards = this.playerCards[player];
        
        if (index !== null && index >= 0 && index < playerCards.length) {
            playerCards.splice(index, 1);
            return true;
        } else if (index === null) {
            const cardIndex = playerCards.indexOf(cardId);
            if (cardIndex !== -1) {
                playerCards.splice(cardIndex, 1);
                return true;
            }
        }
        
        return false;
    }
    
    /* ───────────────────────── v3.1 卡池：公共共享库存 + 锦囊独立库存 / 旧v1只读兼容 ───────────────────────── */

    _loadoutApi() {
        try { if (typeof window !== 'undefined' && window.DeploymentLoadout) return window.DeploymentLoadout; } catch (_) {}
        try { if (typeof DeploymentLoadout !== 'undefined' && DeploymentLoadout) return DeploymentLoadout; } catch (_) {}
        return null;
    }

    _loadoutInfo(playerId) {
        try { const dl = this._loadoutApi(); return dl && this.game ? dl.getLoadout(this.game, playerId) : null; } catch (_) { return null; }
    }
    _isV2Loadout(l) { return !!(l && !l.legacy && l.version === 2); }
    _isV1Loadout(l) { return !!(l && !l.legacy && l.version !== 2); }
    _hasPlayerLoadout(playerId) { const l = this._loadoutInfo(playerId); return !!(l && l.legacy === false); }
    _isV2Player(playerId) { return this._isV2Loadout(this._loadoutInfo(playerId)); }
    _loadoutSig(l) {
        if (!l || l.legacy) return null;
        if (l.version === 2) return 'v2:' + (l.tactics || []).join(',');
        return 'v1:' + (l.cards || []).join(',');
    }

    _catalogCard(cardId) {
        try { const dl = this._loadoutApi(); return dl && typeof dl.getEntry === 'function' ? dl.getEntry('card', cardId) : null; } catch (_) { return null; }
    }
    _isPublicCard(cardId) { const e = this._catalogCard(cardId); return !!(e && e.pool === 'public'); }
    _publicCardIds() {
        try { const dl = this._loadoutApi(); if (dl && Array.isArray(dl.PUBLIC_CARD_IDS)) return dl.PUBLIC_CARD_IDS.slice(); } catch (_) {}
        return ['rolling_connection', 'global_view', 'eternal_night', 'sunshine', 'light_possession'];
    }
    _tacticCardIds() {
        try { const dl = this._loadoutApi(); if (dl && Array.isArray(dl.TACTIC_CARD_IDS)) return dl.TACTIC_CARD_IDS.slice(); } catch (_) {}
        return Object.keys(this.baseCardPoolConfig).filter(id => !this._isPublicCard(id));
    }

    _isV32() { return !!(this.game && this.game.rulesVersion === '3.2'); }
    /** v3.2 新局：公共牌不再进手牌；双方只拿各自4锦囊的库存，初始随机3张锦囊、上限3。 */
    initV32Rules() {
        if (!this._isV32() || this._v32Initialized) return false;
        this.maxCards = 3; this.cardPool = []; this.draft = null; this._draftSent = null;
        this.playerCards = { 1: [], 2: [] }; this.temporaryCards = { 1: [], 2: [] };
        this.playerCardPools = { 1: [], 2: [] }; this._loadoutSigs = { 1: null, 2: null }; this._initialHands = { 1: [], 2: [] }; this._playerTouched = { 1: false, 2: false }; this._v2Applied = { 1: false, 2: false }; this._restoredTacticPools = null;
        this._v32Initialized = true;
        for (const pid of [1, 2]) if (this._isV2Player(pid)) this.applyPlayerLoadout(pid);
        try { this.updateCardsDisplay(); } catch (_) {}
        return true;
    }

    _copiesOf(cardId) { const n = Number(this.baseCardPoolConfig[cardId]) || 0, out = []; for (let i = 0; i < n; i++) out.push(cardId); return out; }
    /** v3.1 公共卡池：双方共享一份库存，一方抽走永久减少。 */
    createPublicCardPool() { const out = []; if (this._isV32()) return out; for (const id of this._publicCardIds()) out.push(...this._copiesOf(id)); return out; }
    /** v3.1 玩家锦囊池：只装该玩家选择的4张锦囊的独立副本。 */
    createTacticCardPoolForPlayer(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1; const l = this._loadoutInfo(pid); const out = [];
        if (this._isV2Loadout(l)) for (const id of (l.tactics || [])) { if (this._isPublicCard(id)) continue; out.push(...this._copiesOf(id)); }
        return out;
    }
    /** 旧 v1 12混合槽：沿用旧版独立池（只含所选卡牌）；legacy 返回基础全量池。 */
    createCardPoolForPlayer(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1; const l = this._loadoutInfo(pid);
        const selected = this._isV1Loadout(l) ? (Array.isArray(l.cards) ? l.cards : []) : Object.keys(this.baseCardPoolConfig);
        const pool = [];
        for (const cardId of selected) { const count = Number(this.baseCardPoolConfig[cardId]) || 0; for (let i = 0; i < count; i++) pool.push(cardId); }
        return pool;
    }
    /** 兼容读取：v2=公共剩余+该玩家锦囊剩余（新数组）；v1=旧独立池；legacy=共享旧池。 */
    getCardPoolForPlayer(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1; const l = this._loadoutInfo(pid);
        if (this._isV2Loadout(l)) return (Array.isArray(this.cardPool) ? this.cardPool : []).concat(Array.isArray(this.playerCardPools[pid]) ? this.playerCardPools[pid] : []);
        if (this._isV1Loadout(l)) { if (!Array.isArray(this.playerCardPools[pid])) this.playerCardPools[pid] = this.createCardPoolForPlayer(pid); return this.playerCardPools[pid]; }
        return this.cardPool;
    }
    getPublicCardPool() { return this.cardPool; }
    getTacticCardPoolForPlayer(playerId) { const pid = Number(playerId) === 2 ? 2 : 1; return this.playerCardPools[pid] || []; }

    /** v2 从 [公共剩余, 个人锦囊剩余] 的并集中等概率抽1张，并从对应库存扣除。 */
    _drawV2Card(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        const pub = Array.isArray(this.cardPool) ? this.cardPool : (this.cardPool = []);
        const per = Array.isArray(this.playerCardPools[pid]) ? this.playerCardPools[pid] : (this.playerCardPools[pid] = []);
        if (this._isV32()) { if (!per.length) return null; const onlyIdx = Math.floor(Math.random() * per.length); return per.splice(onlyIdx, 1)[0]; }
        const total = pub.length + per.length; if (total <= 0) return null;
        const idx = Math.floor(Math.random() * total);
        return idx < pub.length ? pub.splice(idx, 1)[0] : per.splice(idx - pub.length, 1)[0];
    }
    _v2PlayerIds() { const ids = []; for (const pid of [1, 2]) if (this._isV2Player(pid)) ids.push(pid); return ids; }

    /**
     * v2 应用/重选选卡：从全部 v2 玩家 loadout 重新构造公共池+各自锦囊池，
     * 保留已生效的其他 v2 玩家手牌（从新池扣除），本次新提交/未生效玩家重抽3张。
     */
    _applyV2Loadout(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        const l = this._loadoutInfo(pid); if (!this._isV2Loadout(l)) return false;
        const sig = this._loadoutSig(l);
        if (this._v2Applied[pid] && this._loadoutSigs[pid] === sig) return false;
        const v2ids = this._v2PlayerIds();
        const preserve = {};
        for (const q of v2ids) {
            if (!this._v2Applied[q]) continue;
            if (q !== pid || this._playerTouched[q]) preserve[q] = (this.playerCards[q] || []).slice();
        }
        const freshPublic = this.createPublicCardPool();
        const freshTactic = {};
        for (const q of v2ids) freshTactic[q] = this.createTacticCardPoolForPlayer(q);
        const takeOne = (arr, id) => { const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); };
        for (const q of Object.keys(preserve)) {
            for (const id of preserve[q]) { if (this._isPublicCard(id)) takeOne(freshPublic, id); else takeOne(freshTactic[q], id); }
        }
        this.cardPool = freshPublic;
        for (const q of v2ids) { this.playerCardPools[q] = freshTactic[q]; this._loadoutSigs[q] = this._loadoutSig(this._loadoutInfo(q)); }
        for (const q of v2ids) {
            const qn = Number(q);
            if (preserve[qn]) { this.playerCards[qn] = preserve[qn]; continue; }
            const hand = [];
            for (let i = 0; i < 3; i++) { const id = this._drawV2Card(qn); if (!id) break; hand.push(id); }
            this.playerCards[qn] = hand; this._initialHands[qn] = hand.slice(); this._playerTouched[qn] = false; this._v2Applied[qn] = true;
        }
        try { this.updateCardsDisplay(); } catch (_) {}
        return true;
    }

    /** 旧 v1 选卡（只读兼容）沿用旧版独立池逻辑；legacy 清空。 */
    _applyV1Loadout(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1; const l = this._loadoutInfo(pid);
        if (!this._isV1Loadout(l)) { this.playerCardPools[pid] = null; this._loadoutSigs[pid] = null; return false; }
        const sig = this._loadoutSig(l);
        if (this._loadoutSigs[pid] === sig && Array.isArray(this.playerCardPools[pid])) return false;
        const hand = Array.isArray(this.playerCards[pid]) ? this.playerCards[pid].slice() : [];
        const init = this._initialHands[pid] || [];
        const handIsInitial = hand.length === init.length && hand.every((id, i) => id === init[i]);
        const canRedraw = !this._playerTouched[pid] && (hand.length === 0 || handIsInitial);
        const fresh = this.createCardPoolForPlayer(pid); this._loadoutSigs[pid] = sig;
        if (canRedraw) {
            const newHand = []; for (let i = 0; i < 3 && fresh.length > 0; i++) { const idx = Math.floor(Math.random() * fresh.length); newHand.push(fresh.splice(idx, 1)[0]); }
            this.playerCardPools[pid] = fresh; this.playerCards[pid] = newHand; this._initialHands[pid] = newHand.slice(); this._playerTouched[pid] = false;
        } else {
            for (const cardId of hand) { const i = fresh.indexOf(cardId); if (i >= 0) fresh.splice(i, 1); }
            this.playerCardPools[pid] = fresh; if (!init.length) this._initialHands[pid] = hand.slice();
        }
        try { this.updateCardsDisplay(); } catch (_) {}
        return true;
    }

    /** 选卡确认/权威 setLoadout 后调用：幂等；v2 重算共享+独立池，v1 保留旧行为。 */
    applyPlayerLoadout(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1; const l = this._loadoutInfo(pid);
        if (!l || l.legacy) { this.playerCardPools[pid] = null; this._loadoutSigs[pid] = null; return false; }
        return this._isV2Loadout(l) ? this._applyV2Loadout(pid) : this._applyV1Loadout(pid);
    }
    applyAllPlayerLoadouts() {
        let changed = false;
        for (const pid of [1, 2]) { try { if (this.applyPlayerLoadout(pid)) changed = true; } catch (e) { console.warn('[Cards] 应用玩家选卡池失败:', e && e.message); } }
        return changed;
    }

    /** 读档/权威快照 setCardsData 后：优先用持久化的 v2 锦囊池；缺失才按 loadout−手牌重建。 */
    _rebuildLoadoutPoolsAfterRestore() {
        for (const pid of [1, 2]) {
            const hand = Array.isArray(this.playerCards[pid]) ? this.playerCards[pid].slice() : [];
            this._initialHands[pid] = hand.slice(); this._playerTouched[pid] = true;
            const l = this._loadoutInfo(pid);
            if (!l || l.legacy) { this.playerCardPools[pid] = null; this._loadoutSigs[pid] = null; continue; }
            this._loadoutSigs[pid] = this._loadoutSig(l);
            if (this._isV2Loadout(l)) {
                this._v2Applied[pid] = true;
                const restored = this._restoredTacticPools && Array.isArray(this._restoredTacticPools[pid]) ? this._restoredTacticPools[pid] : null;
                if (restored) { this.playerCardPools[pid] = this._filterKnownCardIds(restored).filter(id => !this._isPublicCard(id)); }
                else { const pool = this.createTacticCardPoolForPlayer(pid); for (const cardId of hand) { if (this._isPublicCard(cardId)) continue; const i = pool.indexOf(cardId); if (i >= 0) pool.splice(i, 1); } this.playerCardPools[pid] = pool; }
                continue;
            }
            const pool = this.createCardPoolForPlayer(pid);
            for (const cardId of hand) { const i = pool.indexOf(cardId); if (i >= 0) pool.splice(i, 1); }
            this.playerCardPools[pid] = pool;
        }
    }
    _scheduleLoadoutPoolResync() {
        if (this._loadoutResyncTimer) return;
        this._loadoutResyncTimer = setTimeout(() => {
            this._loadoutResyncTimer = null;
            try { const dl = this._loadoutApi(); if (!dl || !this.game) return; let need = false;
                for (const pid of [1, 2]) { const l = dl.getLoadout(this.game, pid); const sig = this._loadoutSig(l); if (sig && this._loadoutSigs[pid] !== sig) { need = true; break; } }
                if (need) this._rebuildLoadoutPoolsAfterRestore();
            } catch (e) { console.warn('[Cards] 延迟重建选卡池失败:', e && e.message); }
        }, 0);
    }
    drawInitialCards() {
        const v2ids = this._v2PlayerIds();
        if (v2ids.length === 2) {
            // v3.1 新局：公共牌一份共享库存 + 每玩家独立锦囊池；双方各抽3张初始手牌。
            this.cardPool = this.createPublicCardPool();
            for (const pid of [1, 2]) { this.playerCardPools[pid] = this.createTacticCardPoolForPlayer(pid); this._loadoutSigs[pid] = this._loadoutSig(this._loadoutInfo(pid)); this._v2Applied[pid] = true; }
            for (const player of [1, 2]) {
                for (let i = 0; i < 3; i++) { const id = this._drawV2Card(player); if (!id) { console.warn('玩家可抽卡池已空，无法继续抽取初始卡牌'); break; } this.playerCards[player].push(id); }
                this._initialHands[player] = this.playerCards[player].slice(); this._playerTouched[player] = false;
            }
            return;
        }
        for (let player of [1, 2]) {
            const usePlayerPool = this._isV1Loadout(this._loadoutInfo(player));
            for (let i = 0; i < 3; i++) {
                let drawnCardId = null;
                if (usePlayerPool) {
                    if (!Array.isArray(this.playerCardPools[player])) this.playerCardPools[player] = this.createCardPoolForPlayer(player);
                    const pool = this.playerCardPools[player];
                    if (!pool || pool.length === 0) { console.warn('玩家选卡池已空，无法继续抽取初始卡牌'); break; }
                    const randomIndex = Math.floor(Math.random() * pool.length);
                    drawnCardId = pool.splice(randomIndex, 1)[0];
                } else {
                    this.refillCardPoolIfNeeded();
                    if (this.cardPool.length === 0) { console.warn('共享卡池已空，无法抽取初始卡牌'); continue; }
                    const randomIndex = Math.floor(Math.random() * this.cardPool.length);
                    drawnCardId = this.cardPool[randomIndex];
                    this.cardPool.splice(randomIndex, 1);
                }
                this.playerCards[player].push(drawnCardId);
            }
            this._initialHands[player] = this.playerCards[player].slice();
            this._playerTouched[player] = false;
        }
    }
    
    createCardPool() {
        const newCardPool = [];
        
        for (const [cardId, count] of Object.entries(this.baseCardPoolConfig)) {
            for (let i = 0; i < count; i++) {
                newCardPool.push(cardId);
            }
        }
        
        return newCardPool;
    }
    
    refillCardPoolIfNeeded() {
        if (this.cardPool.length === 0) {
            console.log('卡池已空，正在重新填充并洗牌...');
            
            this.cardPool = this.createCardPool();
            
            for (let i = this.cardPool.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [this.cardPool[i], this.cardPool[j]] = [this.cardPool[j], this.cardPool[i]];
            }
            
            console.log(`卡池已重新填充，共有 ${this.cardPool.length} 张卡牌`);
            return true;
        }
        return false;
    }
    
    drawCard(playerId = null) {
        if (this.hasDrawnCard) {
            alert('本回合已经抽过卡牌了！');
            return false;
        }
        
        const currentPlayer = playerId || this.game.playerManager.currentPlayerId;
        
        if (this.playerCards[currentPlayer].length >= this.maxCards) {
            alert('手牌已满，无法抽牌！');
            return false;
        }
        
        if (this._isV32()) return this._openCardDraft(currentPlayer);
        let drawnCardId = null;
        const loNow = this._loadoutInfo(currentPlayer);
        if (this._isV2Loadout(loNow)) {
            // v3.1：从共享公共剩余 + 自己的锦囊剩余中抽取；两边任何一边空了仍可抽另一边。
            if (!this._v2Applied[currentPlayer]) this._applyV2Loadout(currentPlayer);
            drawnCardId = this._drawV2Card(currentPlayer);
            if (!drawnCardId) { alert('公共牌与你的锦囊牌都已经抽完了，无法继续抽牌！'); return false; }
        } else if (this._isV1Loadout(loNow)) {
            const pool = this.getCardPoolForPlayer(currentPlayer);
            if (!pool || pool.length === 0) { alert('你选择的卡牌已经抽完了，无法继续抽牌！'); return false; }
            const randomIndex = Math.floor(Math.random() * pool.length);
            drawnCardId = pool.splice(randomIndex, 1)[0];
        } else {
            this.refillCardPoolIfNeeded();
            if (this.cardPool.length === 0) {
                alert('卡池已空，无法抽牌！');
                return false;
            }
            const randomIndex = Math.floor(Math.random() * this.cardPool.length);
            drawnCardId = this.cardPool[randomIndex];
            this.cardPool.splice(randomIndex, 1);
        }
        
        this.playerCards[currentPlayer].push(drawnCardId);
        // 本地调试音频监听用；无监听者时事件总线是空操作，不参与权威结算
        try { if (typeof eventBus !== 'undefined' && eventBus && typeof eventBus.emit === 'function') eventBus.emit('card:draw', { playerId: currentPlayer, cardId: drawnCardId }); } catch (_) { /* ignore */ }
        
        this.hasDrawnCard = true;
        this._playerTouched[currentPlayer] = true;
        
        this.updateCardsDisplay();
        
        const card = this.cardTypes[drawnCardId];
        this.showDrawCardAnimation(card, () => {
            console.log(`玩家${currentPlayer}抽到了: ${card.name}`);
        });
        
        return true;
    }
    
    /** 开发者测试预置（仅本机校验通过的开发者进入新局）；只影响玩家1初始手牌，不突破上限。 */
    applyDeveloperTestCards(cardIds) {
        if (!this._isV32() || !Array.isArray(cardIds) || !cardIds.length) return false;
        const picked = cardIds.filter(id => this.cardTypes[id] && !this._isPublicCard(id)).slice(0, this.maxCards);
        if (!picked.length) return false;
        const old = (this.playerCards[1] || []).slice();
        const fresh = picked.slice();
        for (const id of old) if (fresh.length < this.maxCards && !fresh.includes(id)) fresh.push(id);
        this.playerCards[1] = fresh; this._initialHands[1] = fresh.slice(); this._playerTouched[1] = true;
        const pool = this.playerCardPools[1] || (this.playerCardPools[1] = []);
        for (const id of picked) { const i = pool.indexOf(id); if (i >= 0) pool.splice(i, 1); }
        this.draft = null; this._draftSent = null;
        try { this.updateCardsDisplay(); } catch (_) {}
        return true;
    }

    _openCardDraft(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1; if (this.draft) return false;
        const hand = this.playerCards[pid] || (this.playerCards[pid] = []); if (hand.length >= this.maxCards) return false;
        if (!Array.isArray(this.playerCardPools[pid])) this.playerCardPools[pid] = this.createTacticCardPoolForPlayer(pid);
        const pool = this.playerCardPools[pid]; if (!pool.length) return false;
        const options = []; for (let i = 0; i < 3 && pool.length; i++) { const idx = Math.floor(Math.random() * pool.length); options.push(pool.splice(idx, 1)[0]); }
        this.draft = { id: 'draft_' + (++this._draftSerial) + '_' + pid, owner: pid, options }; this._draftSent = null; this.hasDrawnCard = true; this._playerTouched[pid] = true;
        this.renderDraftUI(); return true;
    }
    resolveCardDraft(playerId, cardId) {
        const pid = Number(playerId) === 2 ? 2 : 1, d = this.draft; if (!d || d.owner !== pid || !Array.isArray(d.options) || !d.options.includes(cardId)) return false;
        const hand = this.playerCards[pid] || (this.playerCards[pid] = []); if (hand.length >= this.maxCards) return false;
        hand.push(cardId); this.draft = null; this._draftSent = null; this._playerTouched[pid] = true;
        try { this.updateCardsDisplay(); if (typeof eventBus !== 'undefined' && eventBus && eventBus.emit) eventBus.emit('card:draw', { playerId: pid, cardId }); if (this.game.updateGameInfo) this.game.updateGameInfo(); } catch (_) {}
        return true;
    }
    renderDraftUI() {
        if (typeof document === 'undefined' || !document.createElement) return; let ov = document.getElementById('card-draft-overlay');
        if (!ov) { ov = document.createElement('div'); ov.id = 'card-draft-overlay'; ov.innerHTML = '<div class="card-draft-dialog"><div class="draft-eyebrow">✦ 锦囊三选一 ✦</div><div class="draft-title">选择一张锦囊加入手牌</div><div class="draft-note">展示3张候选；未选中的2张移出本次抽牌池。</div><div class="draft-options"></div></div>'; document.body.appendChild(ov); ov.addEventListener('click', (e) => { const b = e.target && e.target.closest && e.target.closest('button[data-draft-card]'); if (!b) return; this._clickDraftCard(b.getAttribute('data-draft-card')); }); }
        const d = this.draft; ov.classList.toggle('show', !!d); document.body.classList.toggle('card-draft-open', !!d); if (!d) return;
        const owner = d.owner, online = this.game.isOnlineMode && this.game.authorityMode && !this.game.isServerMode;
        const box = ov.querySelector('.draft-options'); box.innerHTML = d.options.map(id => { const card = this.cardTypes[id] || {}; return '<button class="card-draft-option" data-draft-card="' + id + '"><span class="draft-cost">' + this.getScaledCardCost(card) + ' AP</span><b>' + (card.name || id) + '</b><small>' + (card.description || '') + '</small></button>'; }).join('');
        if (online && this._draftSent === d.id) { box.querySelectorAll('button').forEach(b => b.disabled = true); ov.dataset.state = 'submitted'; } else ov.dataset.state = 'choosing';
        const eyebrow = ov.querySelector('.draft-eyebrow'); if (eyebrow) eyebrow.textContent = '玩家' + owner + ' · 锦囊三选一';
    }
    _clickDraftCard(cardId) {
        const d = this.draft; if (!d || this._draftSent === d.id) return; const pid = d.owner; if (Number(this.game.playerManager.currentPlayerId) !== Number(pid)) return;
        if (this.game.isOnlineMode && this.game.authorityMode && !this.game.isServerMode) { const ob = this.game.onlineBattle; if (ob && ob.connected && typeof ob.sendIntent === 'function') { this._draftSent = d.id; this.renderDraftUI(); ob.sendIntent({ type: 'chooseCardDraft', cardId }); } return; }
        if (!this.resolveCardDraft(pid, cardId)) this.renderDraftUI();
    }

    showDrawCardAnimation(card, callback) {
        const drawCardButton = document.getElementById('draw-card');
        const cardsContainer = document.getElementById('current-player-cards');
        
        const cardElement = document.createElement('div');
        cardElement.className = 'flying-card';
        cardElement.innerHTML = `
            <div class="card-cost">消耗: ${this.getScaledCardCost(card)}</div>
            <div class="card-name">${card.name}</div>
        `;
        
        let startX = window.innerWidth / 2;
        let startY = window.innerHeight / 2;
        let endX = window.innerWidth - 100;
        let endY = window.innerHeight / 2;
        
        if (drawCardButton) {
            const btnRect = drawCardButton.getBoundingClientRect();
            startX = btnRect.left + btnRect.width / 2;
            startY = btnRect.top + btnRect.height / 2;
        }
        
        if (cardsContainer) {
            const containerRect = cardsContainer.getBoundingClientRect();
            endX = containerRect.left + containerRect.width / 2;
            endY = containerRect.top + containerRect.height / 2;
        }
        
        cardElement.style.cssText = `
            position: fixed;
            left: ${startX}px;
            top: ${startY}px;
            transform: translate(-50%, -50%) scale(0.5);
            background: linear-gradient(135deg, #2c3e50, #34495e);
            color: white;
            padding: 15px;
            border-radius: 8px;
            box-shadow: 0 10px 30px rgba(0,0,0,0.5);
            z-index: 10000;
            pointer-events: none;
            transition: all 0.5s cubic-bezier(0.4, 0, 0.2, 1);
            border: 2px solid #4a5568;
        `;
        
        document.body.appendChild(cardElement);
        
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                cardElement.style.left = `${endX}px`;
                cardElement.style.top = `${endY}px`;
                cardElement.style.transform = 'translate(-50%, -50%) scale(1)';
            });
        });
        
        setTimeout(() => {
            cardElement.style.transform = 'translate(-50%, -50%) scale(0)';
            cardElement.style.opacity = '0';
            setTimeout(() => {
                cardElement.remove();
                callback();
            }, 200);
        }, 500);
    }
    
    getPlayerCards(player) {
        return this.playerCards[player];
    }
    
    exitRecruitMode() {
        this.recruitMode = false;
        this.usingCard = null;
    }
    
    /** v3.1.0 已删除卡（如 rest_and_recover）从旧存档/旧手牌/旧池中移除：不退费、不报错。 */
    _filterKnownCardIds(list) {
        if (!Array.isArray(list)) return [];
        return list.filter(id => typeof id === 'string' && Object.prototype.hasOwnProperty.call(this.cardTypes, id));
    }

    debugCardStatus(context = '') {
        console.group(`🔍 卡牌状态检测 - ${context}`);
        console.log('玩家1手牌:', this.playerCards[1]);
        console.log('玩家2手牌:', this.playerCards[2]);
        console.log('当前使用的卡牌:', this.usingCard ? this.usingCard.id : '无');
        console.log('当前卡牌索引:', this.currentCardIndex);
        const currentPlayerCards = document.querySelectorAll('#current-player-cards .card');
        console.log('屏幕中当前玩家卡牌数量:', currentPlayerCards.length);
        console.log('共享卡池剩余:', this.cardPool.length);
        console.groupEnd();
    }

    setCardsData(cardsData, cardPoolData, cardStates) {
        console.log('setCardsData: cardsData =', cardsData);
        console.log('setCardsData: cardPoolData =', cardPoolData);
        cardsData = cardsData || {};
        this.playerCards = {
            1: this._filterKnownCardIds(cardsData[1]),
            2: this._filterKnownCardIds(cardsData[2])
        };
        
        this.cardPool = Array.isArray(cardPoolData) ? this._filterKnownCardIds(cardPoolData) : this.createCardPool();
        // v3.1：v2 的锦囊剩余池随快照/存档显式持久化；旧v1/legacy无此字段时走兼容重建。
        this._restoredTacticPools = (cardStates && cardStates.tacticPools && typeof cardStates.tacticPools === 'object')
            ? { 1: this._filterKnownCardIds(cardStates.tacticPools[1]), 2: this._filterKnownCardIds(cardStates.tacticPools[2]) }
            : null;
        this.draft = (cardStates && cardStates.draft && Array.isArray(cardStates.draft.options)) ? { id: String(cardStates.draft.id || 'draft_restored'), owner: Number(cardStates.draft.owner) === 2 ? 2 : 1, options: this._filterKnownCardIds(cardStates.draft.options).slice(0, 3) } : null;
        this._draftSent = null;
        // 读档/权威快照：按快照里的 loadout 重建各玩家剩余抽卡池（不重抽已恢复的手牌）
        try { this._rebuildLoadoutPoolsAfterRestore(); } catch (e) { console.warn('[Cards] 重建选卡池失败:', e && e.message); }
        try { this._scheduleLoadoutPoolResync(); } catch (_) { /* ignore */ }
        
        console.log('setCardsData: playerCards =', this.playerCards);
        console.log('setCardsData: cardPool =', this.cardPool);
    }
}
