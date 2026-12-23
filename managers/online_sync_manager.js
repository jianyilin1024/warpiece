class OnlineSyncManager {
    constructor(game) {
        this.game = game;
        this._receiving = false;
        // 一次多目标攻击会按每个命中目标各广播一条 attack；权威端一次 attack intent
        // 会重放整套兵种攻击（如破甲锥长蛇同时打两端、法师3×3、床弩贯穿），
        // 同一攻击者在同一调用栈里只应发送一条 intent，否则第二条会因 usedThisTurn 被拒并触发回滚抖动。
        this._attackIntentsThisTick = new Set();
    }

    /**
     * 本地规则执行完后的同步出口。
     * 服务端权威模式下：这里不再把「我算出来的结果」发给对手，
     * 而是翻译成一条「意图」交给服务器，由服务器重新判定并把权威结果发回去。
     */
    broadcast(op, data) {
        if (!this.game.isOnlineMode) return;
        if (this._receiving) return;
        // 多选移动已经合并成一条 moveGroup 意图，逐单位 slidePiece 不再重复上报
        if (op === 'move_piece' && this._suppressMoveIntents) return;
        const ob = this.game.onlineBattle;
        if (!ob || !ob.connected) return;

        if (op === 'attack' && data) {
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
