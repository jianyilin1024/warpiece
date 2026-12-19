/**
 * DeadUnitBoard — 死亡单位隐性棋盘
 *
 * 设计目的：
 * 1. 将死亡单位从主 grid[][] 中彻底分离，grid 中的死亡格清为 null
 * 2. 记录死亡时间（回合/阶段/玩家/时间戳）和完整单位快照
 * 3. 提供查询接口，供 AI 推理、回放、统计、状态恢复使用
 *
 * 生命周期：
 * - recordDeath(piece, round, player, phase) — 插入死亡记录 + 清空 grid
 * - isDead(unitId) — 快速判断
 * - getDeadUnit(unitId) — 获取完整记录
 * - getAll() — 全部死亡单位 (用于存档/统计)
 * - clear() — 回合/对局重置时
 */
class DeadUnitBoard {
    constructor(game) {
        this.game = game;
        /** @type {Map<string|number, DeadUnitRecord>} */
        this._store = new Map();
    }

    /**
     * 记录一个单位死亡，并从主 grid 中移除
     * @param {Object} piece        - 死亡的单位对象
     * @param {number} [round]      - 死亡时的回合数，默认取 turnManager.roundNumber
     * @param {number} [player]     - 死亡时的当前玩家，默认取 playerManager.currentPlayerId
     * @param {string} [phase]      - 死亡阶段 ('attack'|'counter'|'move'|'formation')
     */
    recordDeath(piece, round, phase) {
        if (!piece) return;
        if (this._store.has(piece.id)) return; // 防重复

        const turnMgr = this.game.turnManager;
        const playerMgr = this.game.playerManager;

        // 单位一旦死亡就标记
        piece.isDead = true;

        // 清空主网格
        const { row, col } = piece;
        if (row !== undefined && col !== undefined &&
            row >= 0 && row < this.game.gridSizeY &&
            col >= 0 && col < this.game.gridSizeX) {
            // 仅当 grid 中确实是这个单位时才清
            if (this.game.grid[row] && this.game.grid[row][col] === piece) {
                this.game.grid[row][col] = null;
            }
        }

        // 如果有多格占用（床弩/战象），也清空副格
        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            for (const oc of piece.occupiedCells) {
                if (oc.row === row && oc.col === col) continue;
                if (this.game.grid[oc.row] && this.game.grid[oc.row][oc.col] === piece) {
                    this.game.grid[oc.row][oc.col] = null;
                }
            }
        }

        // 从 aliveUnits / pieces 集合中移除
        if (this.game.aliveUnits) {
            this.game.aliveUnits.delete(piece);
        }
        if (this.game.unitRegistry) {
            this.game.unitRegistry.remove(piece);
        }

        // 从 selectedPieces 中移除
        if (this.game.selectedPiece &&
            this.game.selectedPiece.row === piece.row &&
            this.game.selectedPiece.col === piece.col) {
            this.game.selectedPiece = null;
        }
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            this.game.selectedPieces = this.game.selectedPieces.filter(p =>
                p.id !== piece.id &&
                !(p.row === piece.row && p.col === piece.col)
            );
        }

        // 清理 formations 标记
        if (piece.formations) piece.formations.clear();
        piece.formationStatus = false;

        // 构建死亡记录
        const deadRecord = {
            // 唯一标识
            id: piece.id,
            name: piece.name,
            type: piece.type,
            player: piece.player,

            // 死亡位置
            row: piece.row,
            col: piece.col,

            // 死亡时状态
            healthAtDeath: piece.health,
            maxHealth: piece.getMaxHealth ? piece.getMaxHealth() : (piece.maxHealth || piece.health || 100),

            // 死亡元数据
            deathRound: round !== undefined ? round : (turnMgr ? turnMgr.roundNumber : 0),
            deathPlayer: playerMgr ? playerMgr.currentPlayerId : 0,
            deathPhase: phase || 'attack',
            deathTimestamp: Date.now(),

            // 完整快照 (深拷贝, 供回放/复盘)
            fullData: JSON.parse(JSON.stringify(piece))
        };

        this._store.set(piece.id, deadRecord);

        // 触发事件（供 UI 更新/死亡动画）
        try {
            if (typeof eventBus !== 'undefined' && eventBus.emit) {
                eventBus.emit('piece:death', {
                    piece,
                    deadRecord,
                    row: piece.row,
                    col: piece.col,
                    player: piece.player,
                    type: piece.type
                });
            }
        } catch (e) {
            // 事件系统未就绪时静默处理
        }
    }

    /**
     * 判断某单位 ID 是否已死亡
     */
    isDead(unitId) {
        return this._store.has(unitId);
    }

    /**
     * 判断某网格位置上的单位是否已死亡
     * 注意：已死亡单位的 grid 格已清 null，此方法主要用于记录查证
     */
    isDeadAt(row, col) {
        for (const record of this._store.values()) {
            if (record.row === row && record.col === col) return true;
        }
        return false;
    }

    /**
     * 获取死亡记录
     */
    getDeadUnit(unitId) {
        return this._store.get(unitId) || null;
    }

    /**
     * 获取某玩家的所有死亡记录
     */
    getDeadUnitsByPlayer(player) {
        const result = [];
        for (const rec of this._store.values()) {
            if (rec.player === player) result.push(rec);
        }
        return result;
    }

    /**
     * 获取全部死亡记录
     */
    getAll() {
        return Array.from(this._store.values());
    }

    /**
     * 获取死亡总数
     */
    get count() {
        return this._store.size;
    }

    /**
     * 清空所有记录 (新对局/重置时调用)
     */
    clear() {
        this._store.clear();
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = DeadUnitBoard;
}
window.DeadUnitBoard = DeadUnitBoard;
