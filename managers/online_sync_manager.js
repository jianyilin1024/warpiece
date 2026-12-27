class OnlineSyncManager {
    constructor(game) {
        this.game = game;
        this._receiving = false;
        // 一次多目标攻击会按每个命中目标各广播一条 attack；权威端一次 attack intent
        // 会重放整套兵种攻击（如破甲锥长蛇同时打两端、法师3×3、床弩贯穿），
        // 同一攻击者在同一调用栈里只应发送一条 intent，否则第二条会因 usedThisTurn 被拒并触发回滚抖动。
        this._attackIntentsThisTick = new Set();
        // 移动会同步触发骑士/学徒自动攻击；服务端重放 move/moveGroup 时已结算，
        // 客户端不得再把这些自动命中另发成独立 attack intent（会被权威拒绝并回滚）。
        this._suppressAttackIntents = false;
        // 强制位移（壮汉冲击/投掷等）是某次 attack/卡牌意图的派生结果，不能把被移动单位另发成 move 意图。
        this._suppressMoveIntents = false;
    }

    /** 在 fn 执行期间抑制「由移动重放派生」的自动攻击广播，只保留移动/旋转意图本身。 */
    suppressAutoAttackIntents(fn) {
        const prev = this._suppressAttackIntents;
        this._suppressAttackIntents = true;
        try { return typeof fn === 'function' ? fn() : undefined; }
        finally { this._suppressAttackIntents = prev; }
    }

    /** 在 fn 执行期间抑制派生强制位移的 move_piece 广播；调用方负责发送触发它的主意图。 */
    suppressMoveIntents(fn) {
        const prev = this._suppressMoveIntents;
        this._suppressMoveIntents = true;
        try { return typeof fn === 'function' ? fn() : undefined; }
        finally { this._suppressMoveIntents = prev; }
    }

    /**
     * 本地规则执行完后的同步出口。
     * 服务端权威模式下：这里不再把「我算出来的结果」发给对手，
     * 而是翻译成一条「意图」交给服务器，由服务器重新判定并把权威结果发回去。
     */
    broadcast(op, data) {
        if (!this.game.isOnlineMode) return;
        if (this._receiving) return;
        if (op === 'attack' && this._suppressAttackIntents) return;
        // 多选移动已经合并成一条 moveGroup 意图，逐单位 slidePiece 不再重复上报
        if (op === 'move_piece' && this._suppressMoveIntents) return;
        const ob = this.game.onlineBattle;
        if (!ob || !ob.connected) return;

        if (op === 'attack' && data) {
            // 回合外防守方反击（剑兵/长矛迎击）由触发它的移动/行动 intent 在权威端重放，
            // 本地命中广播只是预测；攻击者不是当前行动方时绝不能另发 attack intent，
            // 否则服务端 _doAttack 会按当前行动方找攻击者 → no_piece 拒绝并回滚（误伤首击结果）。
            // 当前行动方自己的攻击（含 0 伤命中、空射）照常上传。
            const cur = this.game && this.game.playerManager ? this.game.playerManager.currentPlayerId : null;
            if (cur != null) {
                let attackerPlayer = null;
                const reg = this.game.unitRegistry;
                if (data.attackerId != null && reg && typeof reg.getById === 'function') {
                    const ap = reg.getById(data.attackerId);
                    if (ap) attackerPlayer = ap.player;
                }
                if (attackerPlayer == null && this.game.grid && data.attackerRow != null && data.attackerCol != null) {
                    const ap = this.game.grid[data.attackerRow] && this.game.grid[data.attackerRow][data.attackerCol];
                    if (ap) attackerPlayer = ap.player;
                }
                if (attackerPlayer != null && attackerPlayer !== cur) return;
            }
            const attackerKey = data.attackerId != null
                ? String(data.attackerId)
                : `${data.attackerRow},${data.attackerCol}`;
            if (this._attackIntentsThisTick.has(attackerKey)) return;
            this._attackIntentsThisTick.add(attackerKey);
            const clear = () => this._attackIntentsThisTick.delete(attackerKey);
            if (typeof queueMicrotask === 'function') queueMicrotask(clear);
            else Promise.resolve().then(clear);
        }

        const intent = this._toIntent(op, data);
        if (intent) ob.sendIntent(intent);
    }

    /** 操作事件 → 意图（服务端只需要「想做什么」，不需要结果） */
    _toIntent(op, data) {
        const d = data || {};
        switch (op) {
            case 'setLoadout':
            case 'loadout_select':
                return (d.loadout || d.data) ? { type: 'setLoadout', loadout: d.loadout || d.data } : null;

            case 'move_piece':
                if (d.fromRow == null || d.toRow == null) return null;
                return { type: 'move', from: { row: d.fromRow, col: d.fromCol }, to: { row: d.toRow, col: d.toCol } };

            case 'attack':
                if (d.attackerRow == null || d.targetRow == null) return null;
                return {
                    type: 'attack',
                    from: { row: d.attackerRow, col: d.attackerCol },
                    target: { row: d.targetRow, col: d.targetCol }
                };

            case 'draw_card':
                return { type: 'drawCard' };

            case 'upgrade_base':
                return { type: 'upgradeBase' };

            case 'recruit':
                return { type: 'recruit', row: d.row, col: d.col };

            case 'place_building':
                return { type: 'placeBuilding', row: d.row, col: d.col, buildingId: d.buildingId || 'campfire' };

            case 'delete_piece':
                return { type: 'deletePiece', row: d.row, col: d.col };

            default:
                // 阵亡由服务端在重放意图时自行推导，不再单独上报
                return null;
        }
    }

    receive(op, data) {
        this._receiving = true;
        try {
            switch (op) {

                case 'move_piece':
                    this._applyMove(data);
                    break;

                case 'attack':
                    this._applyAttack(data);
                    break;

                case 'piece_death':
                    this._applyDeath(data);
                    break;

                case 'draw_card':
                    this._applyDrawCard(data);
                    break;

                case 'upgrade_base':
                    this._applyUpgradeBase(data);
                    break;
            }
        } catch (e) {
            console.error('Failed to apply remote op:', op, e);
        }
        this._receiving = false;
    }

    /** 批量应用服务端权威事件 */
    receiveBatch(events) {
        if (!Array.isArray(events)) return;
        for (const event of events) {
            if (!event || !event.op) continue;
            this.game.handleAuthorityEvent(event.op, event.data);
        }
    }

    _findPiece(id) {
        if (this.game.unitRegistry) {
            return this.game.unitRegistry.getById(id);
        }
        for (const p of this.game.pieces) {
            if (p.id === id && !p.isDead) return p;
        }
        return null;
    }

    _applyMove(data) {
        const piece = this._findPiece(data.pieceId);
        if (!piece) return;

        const fromRow = data.fromRow;
        const fromCol = data.fromCol;
        const toRow = data.toRow;
        const toCol = data.toCol;

        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            for (const cell of piece.occupiedCells) {
                if (this.game.grid[cell.row] && this.game.grid[cell.row][cell.col] === piece) {
                    this.game.grid[cell.row][cell.col] = null;
                }
            }
        } else {
            if (this.game.grid[fromRow] && this.game.grid[fromRow][fromCol] === piece) {
                this.game.grid[fromRow][fromCol] = null;
            }
        }

        piece.row = toRow;
        piece.col = toCol;

        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            const dRow = toRow - fromRow;
            const dCol = toCol - fromCol;
            piece.occupiedCells = piece.occupiedCells.map(c => ({
                row: c.row + dRow,
                col: c.col + dCol
            }));
            for (const cell of piece.occupiedCells) {
                if (this.game.grid[cell.row]) {
                    this.game.grid[cell.row][cell.col] = piece;
                }
            }
        } else {
            if (this.game.grid[toRow]) {
                this.game.grid[toRow][toCol] = piece;
            }
        }

        this.game.removePieceFromLayer(fromRow, fromCol, piece.id);
        this.game.renderPiece(toRow, toCol, piece.player, piece.id);

        if (data.direction && piece.direction !== data.direction) {
            piece.direction = data.direction;
        }
    }

    _applyAttack(data) {
        if (!data) return;
        // 盾牌同步：attack 事件可携带 shieldBearerId / shieldHealth / shieldMode / shieldBroken / shieldDestroyed。
        // 必须在处理 target 之前先落盾状态：纯打盾（目标格为空、targetId=null）或护盾完全吸收（本体 0 伤）时
        // 防守方也要立刻看到盾条扣减/破盾/保护范围消失，而不是等下一回合快照。
        const shieldBearer = data.shieldBearerId != null ? this._findPiece(data.shieldBearerId) : null;
        if (shieldBearer && !shieldBearer.isDead) {
            this._applyShieldState(shieldBearer, data);
        }
        const target = data.targetId != null ? this._findPiece(data.targetId) : null;
        if (!target || target.isDead) {
            // 基地/训练营/军旗城墙箭塔等“没有棋子 id”的攻击目标：按 targetKind/targetStructureId/
            // targetRow+targetCol 定位并应用权威血量（旧实现直接 return，对手端基地/训练营/建筑血量
            // 直到下一次整状态快照才更新，建筑甚至完全不更新）。
            // 只有 targetId 为空（或目标已从本地消失）时才走这里；普通单位事件不会误入。
            if (this._applyStructureAttackEvent(data)) return;
            // 纯打盾/只更新盾：刷新盾兵血条与单位信息面板后结束
            if (shieldBearer && this.game.displayManager && typeof this.game.displayManager.updateUnitInfo === 'function') {
                try { this.game.displayManager.updateUnitInfo(shieldBearer); } catch (_) { /* ignore */ }
            }
            return;
        }

        const remaining = Math.max(0, Number(data.remainingHealth) || 0);
        target.health = remaining;

        if (this.game.mouseHandler) {
            this.game.mouseHandler.showDamageNumberForPiece(target, data.damage, false);
        }

        if (data.armorDurability !== undefined && target.armor) {
            target.armor.durability = data.armorDurability;
            if (target.armor.durability <= 0) {
                target.armor.value = 0;
                const el = document.querySelector(`[data-piece-id="${target.id}"]`);
                if (el) el.classList.remove('armored');
            }
        }

        // 火焰攻击等「命中即附加」状态：服务端把本次命中附加的状态随 attack 事件带过来，防守方即时同步
        if (data.appliedStatus && this.game.statusManager && typeof this.game.statusManager.addStatus === 'function') {
            try {
                const st = data.appliedStatus;
                this.game.statusManager.addStatus(target, st.type || 'burning', st.value != null ? st.value : 3);
                if (this.game.displayManager && typeof this.game.displayManager.updateUnitInfo === 'function') {
                    this.game.displayManager.updateUnitInfo(target);
                }
            } catch (_) { /* 状态同步失败时由回合快照兜底 */ }
        }

        // 权威端判定这次命中后生命归零：走与本地死亡/服务端重放同一套死亡收尾
        // （由对手攻击击杀时服务端可能只发 attack 事件；这里不能只把血改成 0 留在场上）。
        if (remaining <= 0) {
            this._finalizeRemoteDeath(target, { row: target.row, col: target.col });
            return;
        }

        const pieceElement = document.querySelector(`[data-piece-id="${target.id}"]`);
        if (pieceElement) {
            if (pieceElement.classList.contains('piece')) {
                pieceElement.classList.add('piece-hit');
                setTimeout(() => pieceElement.classList.remove('piece-hit'), 400);
            }
        }

        if (this.game.healthBarController) {
            if (target.type !== 'ballista' || !target.occupiedCells || target.occupiedCells.length <= 1) {
                this.game.healthBarController.updateUnitHealthBar(
                    document.querySelector(`[data-piece-id="${target.id}"]`),
                    target
                );
            } else {
                const el = document.querySelector(`[data-piece-id="${target.id}"]`);
                if (el) this.game.battleManager.updateBallistaHealthBar(el, target);
            }
        }
    }

    /**
     * 把 attack 事件应用到基地/训练营/工事（无单位 targetId 的目标）。
     * 权威端事件字段：targetKind('base'|'trainingCamp'|'structure') / targetStructureId / targetRow+targetCol /
     * remainingHealth / damage / armorDurability。旧服务端事件没有这些字段时返回 false，保持旧行为（快照兜底）。
     * @returns {boolean} 是否识别并应用了结构类目标
     */
    _applyStructureAttackEvent(data) {
        if (!data) return false;
        // 普通单位事件（带 targetId）即使本地因迷雾找不到该单位，也绝不能按坐标误当成基地/训练营/工事。
        if (data.targetId != null && !data.targetKind && !data.targetStructureId) return false;
        const g = this.game;
        const sm = g.structureManager;
        const fm = g.fortificationManager;
        const row = Number(data.targetRow);
        const col = Number(data.targetCol);
        const hasCell = Number.isInteger(row) && Number.isInteger(col);
        const rawRem = Number(data.remainingHealth);
        const remaining = Number.isFinite(rawRem) ? Math.max(0, rawRem) : null;
        const kind = data.targetKind || null;
        const sid = data.targetStructureId || null;
        const fallbackLoss = Math.max(0, Number(data.damage) || 0);
        const withArmor = (entity) => {
            const d = Number(data.armorDurability);
            if (data.armorDurability !== undefined && entity && entity.armor && Number.isFinite(d)) {
                entity.armor.durability = Math.max(0, d);
                if (entity.armor.durability === 0) entity.armor.value = 0;
            }
        };
        const applyBase = (base) => {
            if (!base) return false;
            const cur = Number(base.health) || 0;
            base.health = remaining != null ? remaining : Math.max(0, cur - fallbackLoss);
            withArmor(base);
            // 归属：优先 base.player；旧结构对象没有 player 时按坐标反查
            let owner = base.player != null ? Number(base.player) : null;
            if (owner !== 1 && owner !== 2 && sm && typeof sm.getBase === 'function') {
                if (sm.getBase(1) === base) owner = 1;
                else if (sm.getBase(2) === base) owner = 2;
            }
            try {
                if (g.healthBarController && typeof g.healthBarController.updateBaseHealthBar === 'function') {
                    g.healthBarController.updateBaseHealthBar(owner);
                }
            } catch (_) { /* 无 DOM 不影响规则状态 */ }
            if (base.health <= 0) {
                try { if (typeof g.checkGameEnd === 'function') g.checkGameEnd(); } catch (_) { /* ignore */ }
            }
            return true;
        };
        const applyCamp = (camp) => {
            if (!camp) return false;
            const cur = Number(camp.health) || 0;
            const targetHp = remaining != null ? remaining : Math.max(0, cur - fallbackLoss);
            if (targetHp < cur && sm && typeof sm.damageTrainingCamp === 'function') {
                // 走真实训练营收尾：归零会清营地/惩罚营内单位/更新血条，与权威端重放一致
                try { sm.damageTrainingCamp(camp.id, cur - targetHp); } catch (_) { camp.health = targetHp; }
            } else if (targetHp !== cur) {
                camp.health = targetHp;
                try {
                    if (sm && typeof sm.updateTrainingCampHealthBar === 'function') sm.updateTrainingCampHealthBar(camp);
                } catch (_) { /* ignore */ }
            }
            return true;
        };
        const applyFort = (fort) => {
            if (!fort || fort.isDestroyed) return false;
            const cur = Number(fort.health) || 0;
            const targetHp = remaining != null ? remaining : Math.max(0, cur - fallbackLoss);
            if (targetHp < cur && fm && typeof fm.damageStructure === 'function') {
                try { fm.damageStructure(fort, cur - targetHp, null); }
                catch (_) { fort.health = targetHp; }
            } else if (targetHp !== cur) {
                fort.health = targetHp;
                try {
                    if (fm && typeof fm.updateStructureHealth === 'function') fm.updateStructureHealth(fort);
                } catch (_) { /* ignore */ }
            }
            return true;
        };

        // 1) 明确 targetKind
        if (kind === 'base') {
            let base = hasCell && sm && typeof sm.getLocationBase === 'function' ? sm.getLocationBase(row, col) : null;
            if (!base && sm && data.targetPlayer != null && typeof sm.getBase === 'function') base = sm.getBase(Number(data.targetPlayer));
            if (!base && sm && typeof sm.getBase === 'function') base = sm.getBase(1) || sm.getBase(2);
            return applyBase(base);
        }
        if (kind === 'trainingCamp') {
            let camp = hasCell && sm && typeof sm.getTrainingCampAt === 'function' ? sm.getTrainingCampAt(row, col) : null;
            if (!camp && sid && sm && sm.trainingCamps) camp = sm.trainingCamps[sid] || null;
            // 营地被摧毁后已从 trainingCamps 删除：本地也无从更新，保持与权威快照一致即可
            return camp ? applyCamp(camp) : false;
        }
        if (kind && kind !== 'structure') return false;

        // 2) 按 id 定位工事/营地/基地（旧事件只有 targetStructureId）
        if (sid) {
            let fort = fm && fm.structures && typeof fm.structures.get === 'function' ? fm.structures.get(sid) : null;
            if (fort) return applyFort(fort);
            if (sm && sm.trainingCamps && sm.trainingCamps[sid]) return applyCamp(sm.trainingCamps[sid]);
            const base = sm && typeof sm.getBase === 'function' && /^base_([12])$/.exec(sid);
            if (base) return applyBase(sm.getBase(Number(base[1])));
        }
        // 3) 无 targetKind/未知 id 的旧/通用结构事件：按坐标识别工事 → 基地 → 训练营
        if (!hasCell) return false;
        let fort = fm && typeof fm.getStructureAt === 'function' ? fm.getStructureAt(row, col) : null;
        if (fort) return applyFort(fort);
        const base = sm && typeof sm.getLocationBase === 'function' ? sm.getLocationBase(row, col) : null;
        if (base) return applyBase(base);
        const camp = sm && typeof sm.getTrainingCampAt === 'function' ? sm.getTrainingCampAt(row, col) : null;
        if (camp) return applyCamp(camp);
        return false;
    }

    /**
     * 把 attack 事件中的权威盾状态应用到本地盾兵：
     *  - 盾血扣减/未破：更新 shield.health + 立盾外观/血条/单位信息；
     *  - 盾血归 0 / destroyed / broken：立即清盾（shield=null、shieldMode='broken'、shieldBroken=true）、
     *    移除冲击减伤状态、切破盾外观，并立刻重算保护范围指示器（不再残留不可见的盾格）。
     * 对旧服务端（事件不带盾字段）保持 no-op，仍由回合快照兜底。
     */
    _applyShieldState(shieldBearer, data) {
        if (!shieldBearer || shieldBearer.type !== 'shield_bearer' || shieldBearer.isDead || !data) return;
        const hasShieldInfo = data.shieldHealth !== undefined || data.shieldMode !== undefined ||
            data.shieldBroken !== undefined || data.shieldDestroyed !== undefined || data.shieldDamage !== undefined;
        if (!hasShieldInfo) return;
        const game = this.game;
        const rawMax = shieldBearer.shield ? Number(shieldBearer.shield.maxHealth) : NaN;
        const maxHealth = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 16;
        let nextHealth;
        if (data.shieldHealth !== undefined) {
            const parsed = Number(data.shieldHealth);
            nextHealth = Number.isFinite(parsed) ? Math.max(0, Math.min(parsed, maxHealth)) : 0;
        } else if (shieldBearer.shield) {
            const cur = Number(shieldBearer.shield.health);
            nextHealth = Number.isFinite(cur) ? Math.max(0, cur) : 0;
        } else {
            nextHealth = 0;
        }
        if (data.shieldMode === 'broken' || data.shieldBroken === true || data.shieldDestroyed === true || nextHealth <= 0) {
            // 立即破盾：与本地预测/权威端同一套收尾（状态、减伤、外观、保护范围指示器）
            shieldBearer.shield = null;
            shieldBearer.shieldMode = 'broken';
            shieldBearer.shieldBroken = true;
            try {
                if (game.statusManager && typeof StatusManager !== 'undefined' && StatusManager.STATUS_TYPES) {
                    game.statusManager.removeStatus(shieldBearer, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE);
                }
            } catch (_) { /* ignore */ }
            let visualDone = false;
            try {
                if (game.battleManager && typeof game.battleManager.updateShieldDestroyedVisuals === 'function') {
                    game.battleManager.updateShieldDestroyedVisuals(shieldBearer);
                    visualDone = true;
                }
            } catch (_) { /* ignore */ }
            if (!visualDone) {
                try {
                    if (game.shieldBearerManager && typeof game.shieldBearerManager.updateAllShieldBearersProtectionRange === 'function') {
                        game.shieldBearerManager.updateAllShieldBearersProtectionRange();
                    }
                } catch (_) { /* ignore */ }
            }
            return;
        }
        // 未破盾：扣减后的盾血与模式即时生效（并同步血条/立盾外观/面板）
        if (shieldBearer.shield && typeof shieldBearer.shield === 'object') {
            shieldBearer.shield.health = nextHealth;
            if (shieldBearer.shield.maxHealth == null) shieldBearer.shield.maxHealth = maxHealth;
        } else {
            shieldBearer.shield = { health: nextHealth, maxHealth, armor: 6, durability: Infinity };
        }
        if (data.shieldMode === 'erected' || data.shieldMode === 'raised') {
            shieldBearer.shieldMode = data.shieldMode;
        }
        let barDone = false;
        try {
            if (game.shieldBearerManager && typeof game.shieldBearerManager.updateShieldVisuals === 'function') {
                // 会同步立盾/收盾外观 + 保护范围指示器
                game.shieldBearerManager.updateShieldVisuals(shieldBearer);
            }
        } catch (_) { /* ignore */ }
        try {
            if (game.battleManager && typeof game.battleManager.updateShieldHealthBar === 'function') {
                game.battleManager.updateShieldHealthBar(shieldBearer);
                barDone = true;
            }
        } catch (_) { /* ignore */ }
        if (!barDone && game.healthBarController && typeof game.healthBarController.updateUnitHealthBar === 'function') {
            try {
                const el = document.querySelector(`[data-piece-id="${shieldBearer.id}"]`);
                if (el) game.healthBarController.updateUnitHealthBar(el, shieldBearer);
            } catch (_) { /* ignore */ }
        }
    }

    _applyDeath(data) {
        const piece = this._findPiece(data && data.pieceId);
        if (!piece) return;
        this._finalizeRemoteDeath(piece, {
            row: data && data.row != null ? data.row : piece.row,
            col: data && data.col != null ? data.col : piece.col
        });
        this.game.checkGameEnd();
    }

    /**
     * 远端确认死亡：与本地击杀/服务端重放共用同一套收尾。
     *  - 清 grid / unitRegistry / playerUnits / aliveUnits / deadUnits / deadUnitBoard
     *  - 盾兵：清盾（shield=null、shieldMode='broken'、shieldBroken=true）、移除减伤状态，重算保护范围/指示器
     *  - 播放移除动画；不再把已死单位留在 registry/grid 里（否则会“盾还在/再次出现”）
     */
    _finalizeRemoteDeath(piece, pos) {
        if (!piece) return;
        const g = this.game;
        const row = pos && pos.row != null ? pos.row : piece.row;
        const col = pos && pos.col != null ? pos.col : piece.col;
        if (typeof g.handleUnitDeath === 'function' && !piece.isDead) {
            // 服务端事件位置与本地对象不一致时先对齐坐标，保证 grid 清理与动画落点正确
            if (piece.row !== row || piece.col !== col) {
                if (g.grid[piece.row] && g.grid[piece.row][piece.col] === piece) g.grid[piece.row][piece.col] = null;
                piece.row = row;
                piece.col = col;
            }
            try { g.handleUnitDeath(piece); } catch (_) { /* 表现层失败仍要完成死亡清理 */ }
            const gridClean = !(g.grid && ((g.grid[row] && g.grid[row][col] === piece) ||
                (g.grid[piece.row] && g.grid[piece.row][piece.col] === piece)));
            const regClean = !(g.unitRegistry && typeof g.unitRegistry.getById === 'function' &&
                g.unitRegistry.getById(piece.id));
            if (piece.isDead && gridClean && regClean) return;
        }
        // 已标记死亡 / 测试桩没有 handleUnitDeath / 桩未真正清干净：显式兜底清理
        piece.isDead = true;
        if (piece.type === 'shield_bearer') {
            piece.shield = null;
            piece.shieldMode = 'broken';
            piece.shieldBroken = true;
        }
        if (g.grid) {
            if (g.grid[row] && g.grid[row][col] === piece) g.grid[row][col] = null;
            if (g.grid[piece.row] && g.grid[piece.row][piece.col] === piece) g.grid[piece.row][piece.col] = null;
        }
        if (piece.occupiedCells && piece.occupiedCells.length > 0) {
            for (const cell of piece.occupiedCells) {
                if (g.grid && g.grid[cell.row] && g.grid[cell.row][cell.col] === piece) {
                    g.grid[cell.row][cell.col] = null;
                }
            }
        }
        if (g.unitRegistry && typeof g.unitRegistry.remove === 'function') {
            try { g.unitRegistry.remove(piece); } catch (_) { /* ignore */ }
        }
        if (g.aliveUnits) g.aliveUnits.delete(piece);
        if (g.deadUnits) g.deadUnits.add(piece);
        try {
            const pu = g.playerManager && g.playerManager.players &&
                g.playerManager.players[piece.player] && g.playerManager.players[piece.player].units;
            if (Array.isArray(pu)) {
                const idx = pu.indexOf(piece);
                if (idx !== -1) pu.splice(idx, 1);
            }
        } catch (_) { /* ignore */ }
        if (g.deadUnitBoard && typeof g.deadUnitBoard.recordDeath === 'function') {
            try { g.deadUnitBoard.recordDeath(piece); } catch (_) { /* ignore */ }
        }
        if (g.statusManager && typeof StatusManager !== 'undefined' &&
            g.statusManager.removeStatus && StatusManager.STATUS_TYPES) {
            try { g.statusManager.removeStatus(piece, StatusManager.STATUS_TYPES.IMPACT_RESISTANCE); } catch (_) { /* ignore */ }
        }
        try {
            if (g.shieldBearerManager && typeof g.shieldBearerManager.updateAllShieldBearersProtectionRange === 'function') {
                g.shieldBearerManager.updateAllShieldBearersProtectionRange();
            }
        } catch (_) { /* ignore */ }
        try {
            if (typeof g.animatePieceRemoval === 'function') g.animatePieceRemoval(row, col, piece.id);
        } catch (_) { /* ignore */ }
    }

    _applyDrawCard() {
        const drawCardButton = document.getElementById('draw-card');
        if (drawCardButton) {
            drawCardButton.classList.add('drawing');
            setTimeout(() => drawCardButton.classList.remove('drawing'), 500);
        }
    }

    _applyUpgradeBase(data) {
        const base = this.game.structureManager.getBase(data.player);
        if (!base) return;
        base.level = data.level;
        if (this.game.healthBarController) {
            this.game.healthBarController.updateBaseHealthBar(data.player);
        }
    }
}

window.OnlineSyncManager = OnlineSyncManager;
