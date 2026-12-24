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
            'transcendent_awakening': new TranscendentAwakeningCard()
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
        
        this.maxCards = 3;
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
            'transcendent_awakening': 1
        };
        
        // ── 选卡系统（2026-12-22）：玩家各自的抽卡池 ─────────────────────────
        // legacy（无 loadout）时仍走共享 cardPool + refill 的旧逻辑；
        // 有 loadout 时每个玩家有独立池：只含所选卡牌、按 baseCardPoolConfig 数量配置、不重复补充。
        this.playerCardPools = { 1: null, 2: null };
        this._loadoutSigs = { 1: null, 2: null };
        this._initialHands = { 1: [], 2: [] };
        this._playerTouched = { 1: false, 2: false };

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
    
    /* ───────────────────────── 选卡系统：按玩家 loadout 建池 / 重抽 ───────────────────────── */

    /** 选卡模块（浏览器全局 / headless 全局 / node require 三种环境都兼容） */
    _loadoutApi() {
        // headless / 服务端沙箱的 window 是 stub 对象（不是 globalThis），模块挂在 window 上，
        // 所以必须优先读 window.DeploymentLoadout，再退回裸全局（真实浏览器两者等价）。
        try {
            if (typeof window !== 'undefined' && window.DeploymentLoadout) return window.DeploymentLoadout;
        } catch (_) { /* ignore */ }
        try {
            if (typeof DeploymentLoadout !== 'undefined' && DeploymentLoadout) return DeploymentLoadout;
        } catch (_) { /* ignore */ }
        return null;
    }

    /** 该玩家本局是否使用了显式 12 槽选卡（legacy 无 loadout → false） */
    _hasPlayerLoadout(playerId) {
        try {
            const dl = this._loadoutApi();
            if (!dl || !this.game) return false;
            const l = dl.getLoadout(this.game, playerId);
            return !!(l && l.legacy === false);
        } catch (_) { return false; }
    }

    /** 按玩家 loadout.cards 生成一份全新卡池（未扣除已抽走的牌）；legacy 时返回基础全量池。 */
    createCardPoolForPlayer(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        let selected = null;
        try {
            const dl = this._loadoutApi();
            if (dl && this.game) {
                const l = dl.getLoadout(this.game, pid);
                if (l && !l.legacy) selected = Array.isArray(l.cards) ? l.cards : [];
            }
        } catch (_) { selected = null; }
        if (!selected) selected = Object.keys(this.baseCardPoolConfig);
        const pool = [];
        for (const cardId of selected) {
            // 只认已知卡牌；数量沿用 baseCardPoolConfig（例如 quick_action 3 张）
            const count = Number(this.baseCardPoolConfig[cardId]) || 0;
            for (let i = 0; i < count; i++) pool.push(cardId);
        }
        return pool;
    }

    /**
     * 玩家当前可抽的卡池（剩余牌）。
     * - 有 loadout：返回该玩家独立池（只含所选卡；cards 为空则空池；抽完不补充）；
     * - legacy：返回共享 cardPool（旧逻辑，可 refill）。
     */
    getCardPoolForPlayer(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        if (!this._hasPlayerLoadout(pid)) return this.cardPool;
        if (!Array.isArray(this.playerCardPools[pid])) {
            this.playerCardPools[pid] = this.createCardPoolForPlayer(pid);
        }
        return this.playerCardPools[pid];
    }

    /**
     * 选卡确认 / 权威端收到 setLoadout 后调用：按当前 game.deploymentConfig.loadouts[playerId]
     * 重建该玩家卡池并重抽初始手牌（幂等、可重复调用）。
     *
     * 重抽条件：该玩家尚未抽卡/出牌/弃牌，且手牌为空或仍等于初始手牌（没被动过）。
     * 若已动过手牌（读档/快照/已出牌）：保留手牌，只重建「剩余池 = 所选卡池 − 手牌」。
     * 未设置 loadout（legacy）→ 清掉该玩家独立池，返回 false。
     * @returns {boolean} 是否实际应用了新的选卡池/手牌。
     */
    applyPlayerLoadout(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        let loadout = null;
        try {
            const dl = this._loadoutApi();
            if (dl && this.game) loadout = dl.getLoadout(this.game, pid);
        } catch (_) { loadout = null; }
        if (!loadout || loadout.legacy) {
            this.playerCardPools[pid] = null;
            this._loadoutSigs[pid] = null;
            return false;
        }
        const sig = (loadout.cards || []).join(',');
        // 幂等：同一套选卡且池已建好 → 不重复重抽
        if (this._loadoutSigs[pid] === sig && Array.isArray(this.playerCardPools[pid])) return false;

        const hand = Array.isArray(this.playerCards[pid]) ? this.playerCards[pid].slice() : [];
        const init = this._initialHands[pid] || [];
        const handIsInitial = hand.length === init.length && hand.every((id, i) => id === init[i]);
        const canRedraw = !this._playerTouched[pid] && (hand.length === 0 || handIsInitial);

        const fresh = this.createCardPoolForPlayer(pid);
        this._loadoutSigs[pid] = sig;
        if (canRedraw) {
            // 独立池：每个玩家各抽各的，最多 3 张；池里不够就抽到空为止（不 refill）
            const newHand = [];
            for (let i = 0; i < 3 && fresh.length > 0; i++) {
                const idx = Math.floor(Math.random() * fresh.length);
                newHand.push(fresh.splice(idx, 1)[0]);
            }
            this.playerCardPools[pid] = fresh;
            this.playerCards[pid] = newHand;
            this._initialHands[pid] = newHand.slice();
            this._playerTouched[pid] = false;
        } else {
            // 保留现有手牌，剩余池去掉手牌里的同名牌
            for (const cardId of hand) {
                const i = fresh.indexOf(cardId);
                if (i >= 0) fresh.splice(i, 1);
            }
            this.playerCardPools[pid] = fresh;
            if (!init.length) this._initialHands[pid] = hand.slice();
        }
        try { this.updateCardsDisplay(); } catch (_) { /* 无 DOM 环境 */ }
        return true;
    }

    /** 对双方依次应用当前 loadout（选卡确认后 / 新开局初始化时调用）；返回是否有变化。 */
    applyAllPlayerLoadouts() {
        let changed = false;
        for (const pid of [1, 2]) {
            try { if (this.applyPlayerLoadout(pid)) changed = true; } catch (e) { console.warn('[Cards] 应用玩家选卡池失败:', e && e.message); }
        }
        return changed;
    }

    /** 读档/权威快照 setCardsData 后：按快照里的 loadout + 手牌重建各玩家剩余池（不重抽）。 */
    _rebuildLoadoutPoolsAfterRestore() {
        for (const pid of [1, 2]) {
            const hand = Array.isArray(this.playerCards[pid]) ? this.playerCards[pid].slice() : [];
            this._initialHands[pid] = hand.slice();
            // 快照/读档恢复的手牌是权威状态：视为已动过，applyPlayerLoadout 不会重抽它
            this._playerTouched[pid] = true;
            if (!this._hasPlayerLoadout(pid)) {
                this.playerCardPools[pid] = null;
                this._loadoutSigs[pid] = null;
                continue;
            }
            let loadout = null;
            try { const dl = this._loadoutApi(); loadout = dl ? dl.getLoadout(this.game, pid) : null; } catch (_) { loadout = null; }
            this._loadoutSigs[pid] = loadout ? (loadout.cards || []).join(',') : null;
            const pool = this.createCardPoolForPlayer(pid);
            for (const cardId of hand) {
                const i = pool.indexOf(cardId);
                if (i >= 0) pool.splice(i, 1);
            }
            this.playerCardPools[pid] = pool;
        }
    }

    /** 读档/快照后部署配置可能晚于 setCardsData 才被恢复：延迟检查一次，必要时重建剩余池。 */
    _scheduleLoadoutPoolResync() {
        if (this._loadoutResyncTimer) return;
        this._loadoutResyncTimer = setTimeout(() => {
            this._loadoutResyncTimer = null;
            try {
                const dl = this._loadoutApi();
                if (!dl || !this.game) return;
                let need = false;
                for (const pid of [1, 2]) {
                    const l = dl.getLoadout(this.game, pid);
                    const sig = l && !l.legacy ? (l.cards || []).join(',') : null;
                    if (this._loadoutSigs[pid] !== sig) { need = true; break; }
                }
                if (need) this._rebuildLoadoutPoolsAfterRestore();
            } catch (e) { console.warn('[Cards] 延迟重建选卡池失败:', e && e.message); }
        }, 0);
    }

    drawInitialCards() {
        for (let player of [1, 2]) {
            const usePlayerPool = this._hasPlayerLoadout(player);
            for (let i = 0; i < 3; i++) {
                let drawnCardId = null;
                if (usePlayerPool) {
                    // 选卡模式：独立池、不 refill；选卡种类不足 3 张时按可抽数抽
                    if (!Array.isArray(this.playerCardPools[player])) {
                        this.playerCardPools[player] = this.createCardPoolForPlayer(player);
                    }
                    const pool = this.playerCardPools[player];
                    if (!pool || pool.length === 0) {
                        console.warn('玩家选卡池已空，无法继续抽取初始卡牌');
                        break;
                    }
                    const randomIndex = Math.floor(Math.random() * pool.length);
                    drawnCardId = pool.splice(randomIndex, 1)[0];
                } else {
                    this.refillCardPoolIfNeeded();
                    if (this.cardPool.length === 0) {
                        console.warn('共享卡池已空，无法抽取初始卡牌');
                        continue;
                    }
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
        
        let drawnCardId = null;
        if (this._hasPlayerLoadout(currentPlayer)) {
            // 选卡模式：只从该玩家自己的池（仅所选卡）抽；抽完不补充
            const pool = this.getCardPoolForPlayer(currentPlayer);
            if (!pool || pool.length === 0) {
                alert('你选择的卡牌已经抽完了，无法继续抽牌！');
                return false;
            }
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
        
        this.hasDrawnCard = true;
        this._playerTouched[currentPlayer] = true;
        
        this.updateCardsDisplay();
        
        const card = this.cardTypes[drawnCardId];
        this.showDrawCardAnimation(card, () => {
            console.log(`玩家${currentPlayer}抽到了: ${card.name}`);
        });
        
        return true;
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

    setCardsData(cardsData, cardPoolData) {
        console.log('setCardsData: cardsData =', cardsData);
        console.log('setCardsData: cardPoolData =', cardPoolData);
        
        this.playerCards = {
            1: this._filterKnownCardIds(cardsData[1]),
            2: this._filterKnownCardIds(cardsData[2])
        };
        
        this.cardPool = Array.isArray(cardPoolData) ? this._filterKnownCardIds(cardPoolData) : this.createCardPool();
        // 读档/权威快照：按快照里的 loadout 重建各玩家剩余抽卡池（不重抽已恢复的手牌）
        try { this._rebuildLoadoutPoolsAfterRestore(); } catch (e) { console.warn('[Cards] 重建选卡池失败:', e && e.message); }
        try { this._scheduleLoadoutPoolResync(); } catch (_) { /* ignore */ }
        
        console.log('setCardsData: playerCards =', this.playerCards);
        console.log('setCardsData: cardPool =', this.cardPool);
    }
}
