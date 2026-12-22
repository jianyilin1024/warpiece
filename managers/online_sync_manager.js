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
        const target = this._findPiece(data.targetId);
        if (!target) return;

        target.health = data.remainingHealth;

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

    _applyDeath(data) {
        const piece = this._findPiece(data.pieceId);
        if (!piece) return;

        piece.isDead = true;
        if (this.game.aliveUnits) this.game.aliveUnits.delete(piece);
        if (this.game.deadUnits) this.game.deadUnits.add(piece);

        if (piece.formations) piece.formations.clear();
        piece.formationStatus = false;

        if (piece.occupiedCells && piece.occupiedCells.length > 0) {
            for (const cell of piece.occupiedCells) {
                if (this.game.grid[cell.row] && this.game.grid[cell.row][cell.col] === piece) {
                    this.game.grid[cell.row][cell.col] = null;
                }
            }
        } else {
            if (this.game.grid[data.row] && this.game.grid[data.row][data.col] === piece) {
                this.game.grid[data.row][data.col] = null;
            }
        }

        this.game.animatePieceRemoval(data.row, data.col, piece.id);
        this.game.checkGameEnd();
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
