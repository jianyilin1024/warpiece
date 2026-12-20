class FogOfWarManager {
    constructor(game) {
        this.game = game;
        this.fogGrid = {};
        this.baseVisionRange = 4;
        this.fogEnabled = true;
        this.canvas = null;
        this.ctx = null;
        this.cellSize = 30;
        this.gap = 2;

        this._offsetCache = new Map();
        this._temporaryReveals = new Map();   // "key" → 过期时间：AI 远程攻击时短暂暴露攻击者
        this._canvasWidth = 0;
        this._canvasHeight = 0;
        this._gridRows = 0;
        this._gridCols = 0;
        this._dayFogColor = 'rgba(200, 200, 180, 1)';
        this._nightFogColor = 'rgba(20, 20, 40, 1)';
    }

    _getVisionOffsets(range) {
        if (this._offsetCache.has(range)) {
            return this._offsetCache.get(range);
        }
        const offsets = [];
        for (let dr = -range; dr <= range; dr++) {
            for (let dc = -range; dc <= range; dc++) {
                if (Math.abs(dr) + Math.abs(dc) <= range) {
                    offsets.push({ dr, dc });
                }
            }
        }
        this._offsetCache.set(range, offsets);
        return offsets;
    }

    initializeFog() {
        this.canvas = domCache.get('fog-layer');
        if (!this.canvas) {
            this.canvas = document.getElementById('fog-layer');
            if (!this.canvas) {
                console.error('找不到 fog-layer canvas');
                return;
            }
        }
        this.ctx = this.canvas.getContext('2d');

        this._gridRows = this.game.gridSizeY;
        this._gridCols = this.game.gridSizeX;

        // 滚筒地图：迷雾覆盖所有副本列
        const fogCopies = (this.game.scrollingMap && this.game.gridSizeX) ? 4 : 1;
        this._canvasWidth = this._gridCols * (this.cellSize + this.gap) * fogCopies;
        this._canvasHeight = this._gridRows * (this.cellSize + this.gap);

        this.canvas.width = this._canvasWidth;
        this.canvas.height = this._canvasHeight;

        this.canvas.style.width = this._canvasWidth + 'px';
        this.canvas.style.height = this._canvasHeight + 'px';

        const totalCells = this._gridRows * this._gridCols;
        this.fogGrid = new Array(totalCells);
        for (let i = 0; i < totalCells; i++) {
            this.fogGrid[i] = 0;
        }
        this.updateFog();
    }

    _toIndex(row, col) {
        return row * this._gridCols + col;
    }

    /** 临时暴露一个格子（AI 从雾外远程攻击时让玩家看到攻击者，避免“看不见的敌人掉血”） */
    revealTemporarily(row, col, durationMs = 2000) {
        if (!this.fogEnabled || !this.canvas) return;
        if (row < 0 || row >= this._gridRows || col < 0 || col >= this._gridCols) return;
        const key = row + ',' + col;
        this._temporaryReveals.set(key, Date.now() + Math.max(300, Number(durationMs) || 2000));
        // AI 回合 updateFog 会刻意不重绘玩家视角；这里直接点亮临时格再重绘。
        if (this.fogGrid) this.fogGrid[this._toIndex(row, col)] = 1;
        this.renderFog();
        setTimeout(() => {
            this._temporaryReveals.delete(key);
            if (!this.game.isPreparationPhase) this.updateFog();
        }, Math.max(300, Number(durationMs) || 2000));
    }

    _applyTemporaryReveals(grid) {
        if (!this._temporaryReveals || this._temporaryReveals.size === 0) return;
        const now = Date.now();
        for (const [key, expiry] of this._temporaryReveals.entries()) {
            if (expiry <= now) {
                this._temporaryReveals.delete(key);
                continue;
            }
            const [r, c] = key.split(',').map(Number);
            if (r >= 0 && r < this._gridRows && c >= 0 && c < this._gridCols) {
                grid[this._toIndex(r, c)] = 1;
            }
        }
    }

    updateFog() {
        if (!this.canvas || !this.ctx) {
            this.initializeFog();
            if (!this.canvas || !this.ctx) return;
        }

        if (!this.fogEnabled) {
            this.clearFog();
            return;
        }

        // 排兵布阵阶段：不使用单位视野，也不让敌方区域可见。
        // 我方半区全亮、敌方半区全迷雾（中线仍是分界）；这样部署时不会因为单位视野互相“看穿”。
        if (this.game.isPreparationPhase) {
            const prepPlayer = this.game.isOnlineMode
                ? this.game.onlinePlayerId
                : (this.game.preparationPhasePlayer || (this.game.playerManager && this.game.playerManager.currentPlayerId) || 1);
            this.renderPreparationFog(prepPlayer);
            return;
        }

        // 人机对战：AI 回合不重绘迷雾，保持玩家视角
        if (this.game.aiAccelerated || 
            (this.game.playerManager && this.game.turnManager &&
             this.game.turnManager._isAITurn(this.game.playerManager.currentPlayerId))) {
            return;
        }

        const rows = this._gridRows;
        const cols = this._gridCols;
        const totalCells = rows * cols;

        const currentPlayer = this.game.isOnlineMode
            ? this.game.onlinePlayerId
            : this.game.playerManager.currentPlayerId;

        const grid = this.computeFogGridFor(currentPlayer);
        if (!grid) return;
        this._applyTemporaryReveals(grid);
        this.fogGrid = grid;

        this.renderFog();
    }

    /**
     * 只计算某个玩家的视野格（不改 this.fogGrid / 不重绘），供服务端按玩家过滤快照使用。
     * @returns {number[]|null} 长度 rows*cols 的 0/1 数组
     */
    computeFogGridFor(player) {
        const rows = this._gridRows;
        const cols = this._gridCols;
        if (!rows || !cols) return null;
        const grid = new Array(rows * cols);
        for (let i = 0; i < grid.length; i++) grid[i] = 0;
        if (!player) return grid;
        this.revealBaseVision(player, grid);
        this.revealUnitVision(player, grid);
        this.revealTrainingCampVision(player, grid);
        this.revealCampfireVision(player, grid);
        return grid;
    }

    /**
     * 布阵迷雾：我方半区全可见、敌方半区全迷雾；不使用任何单位/基地视野。
     * 与部署规则一致：P1 左半区（col < midCol），P2 右半区（col >= midCol）。
     */
    renderPreparationFog(player) {
        if (!this.canvas || !this.ctx) return;
        const rows = this._gridRows;
        const cols = this._gridCols;
        if (!rows || !cols) return;
        const pid = Number(player) === 2 ? 2 : 1;
        const midCol = Math.floor(cols / 2);
        const grid = new Array(rows * cols);
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                const visible = pid === 1 ? col < midCol : col >= midCol;
                grid[row * cols + col] = visible ? 1 : 0;
            }
        }
        this.fogGrid = grid;
        this.renderFog();
    }

    revealUnitVision(player, targetGrid) {
        const fog = targetGrid || this.fogGrid;
        const isDaytime = this.game.turnManager && this.game.turnManager.isDaytime;
        const visionBonus = isDaytime ? 3 : 0;

        const pieces = this.game.getAlivePieces(player);
        if (!pieces || pieces.length === 0) return;

        const rows = this._gridRows;
        const cols = this._gridCols;

        for (let i = 0, len = pieces.length; i < len; i++) {
            const unit = pieces[i];
            if (!unit || unit.isDead) continue;

            const visionRange = (unit.moveSpeed || 0) + visionBonus;
            const offsets = this._getVisionOffsets(visionRange);

            const unitRow = unit.row;
            const unitCol = unit.col;

            for (let oi = 0, olen = offsets.length; oi < olen; oi++) {
                const { dr, dc } = offsets[oi];
                const tr = unitRow + dr;
                const tc = unitCol + dc;
                if (tr >= 0 && tr < rows && tc >= 0 && tc < cols) {
                    fog[this._toIndex(tr, tc)] = 1;
                }
            }

            if (unit.occupiedCells && unit.occupiedCells.length > 0) {
                for (let oci = 0, oclen = unit.occupiedCells.length; oci < oclen; oci++) {
                    const cell = unit.occupiedCells[oci];
                    if (cell.row >= 0 && cell.row < rows && cell.col >= 0 && cell.col < cols) {
                        fog[this._toIndex(cell.row, cell.col)] = 1;
                    }
                }
            }
        }
    }

    revealBaseVision(player, targetGrid) {
        const fog = targetGrid || this.fogGrid;
        const base = this.game.structureManager.getBase(player);
        if (!base) return;

        const centerRow = base.centerRow;
        const centerCol = base.centerCol;

        const isDaytime = this.game.turnManager && this.game.turnManager.isDaytime;
        const visionBonus = isDaytime ? 3 : 0;
        const totalVisionRange = this.baseVisionRange + visionBonus;

        const offsets = this._getVisionOffsets(totalVisionRange);
        const rows = this._gridRows;
        const cols = this._gridCols;


        for (let oi = 0, olen = offsets.length; oi < olen; oi++) {
            const { dr, dc } = offsets[oi];
            const r = centerRow + dr;
            const c = centerCol + dc;
            if (r >= 0 && r < rows && c >= 0 && c < cols) {
                fog[this._toIndex(r, c)] = 1;
            }
        }
    }

    revealTrainingCampVision(player, targetGrid) {
        const trainingCamps = this.game.structureManager.getTrainingCampsByPlayer(player);
        if (!trainingCamps || trainingCamps.length === 0) return;

        const isDaytime = this.game.turnManager && this.game.turnManager.isDaytime;
        const visionBonus = isDaytime ? 3 : 0;
        const campVisionRange = 2 + visionBonus;

        const offsets = this._getVisionOffsets(campVisionRange);
        const rows = this._gridRows;
        const cols = this._gridCols;
        const fog = targetGrid || this.fogGrid;

        for (let ci = 0, clen = trainingCamps.length; ci < clen; ci++) {
            const camp = trainingCamps[ci];
            const centerRow = camp.centerRow;
            const centerCol = camp.centerCol;

            for (let oi = 0, olen = offsets.length; oi < olen; oi++) {
                const { dr, dc } = offsets[oi];
                const r = centerRow + dr;
                const c = centerCol + dc;
                if (r >= 0 && r < rows && c >= 0 && c < cols) {
                    fog[this._toIndex(r, c)] = 1;
                }
            }
        }
    }

    revealCampfireVision(player, targetGrid) {
        const campfires = this.game.structureManager.getCampfiresByPlayer(player);
        if (!campfires || campfires.length === 0) return;

        const rows = this._gridRows;
        const cols = this._gridCols;
        const fog = targetGrid || this.fogGrid;

        for (let ci = 0, clen = campfires.length; ci < clen; ci++) {
            const campfire = campfires[ci];
            const visionRange = campfire.visionRange || 7;
            const offsets = this._getVisionOffsets(visionRange);

            for (let oi = 0, olen = offsets.length; oi < olen; oi++) {
                const { dr, dc } = offsets[oi];
                const r = campfire.row + dr;
                const c = campfire.col + dc;
                if (r >= 0 && r < rows && c >= 0 && c < cols) {
                    fog[this._toIndex(r, c)] = 1;
                }
            }
        }
    }

    clearFog() {
        if (!this.ctx) return;
        this.ctx.clearRect(0, 0, this._canvasWidth, this._canvasHeight);
        if (this.game.displayManager && this.game.displayManager.applyFogVisibility) {
            this.game.displayManager.applyFogVisibility();
        }
    }

    disableFog() {
        this.fogEnabled = false;
        this.clearFog();
    }

    enableFog() {
        this.fogEnabled = true;
    }

    renderFog() {
        if (!this.ctx) return;

        this.ctx.clearRect(0, 0, this._canvasWidth, this._canvasHeight);

        if (!this.fogEnabled) return;

        const isDaytime = this.game.turnManager && this.game.turnManager.isDaytime;
        const fogColor = isDaytime ? this._dayFogColor : this._nightFogColor;

        const ctx = this.ctx;
        ctx.fillStyle = fogColor;

        const rows = this._gridRows;
        const cols = this._gridCols;
        const cellTotal = this.cellSize + this.gap;
        const fog = this.fogGrid;
        const fogCopies = this._canvasWidth / (cols * cellTotal);
        // 用箭头函数包装，避免 ncol 中 this 丢失
        const ncol = (c) => this.game.ncol ? this.game.ncol(c) : ((c % cols) + cols) % cols;

        for (let row = 0; row < rows; row++) {
            const y = row * cellTotal;
            for (let dcol = 0; dcol < cols * fogCopies; dcol++) {
                const realCol = ncol(dcol);
                if (fog[this._toIndex(row, realCol)]) continue;
                ctx.fillRect(dcol * cellTotal, y, cellTotal, cellTotal);
            }
        }

        // 绘制完迷雾后同步棋子可见性：雾内单位不渲染精灵，只留位置标记
        if (this.game.displayManager && this.game.displayManager.applyFogVisibility) {
            this.game.displayManager.applyFogVisibility();
        }
    }

    isCellVisible(row, col) {
        if (!this.fogEnabled) return true;
        if (row < 0 || row >= this._gridRows || col < 0 || col >= this._gridCols) {
            return false;
        }
        return this.fogGrid[this._toIndex(row, col)] === 1;
    }

    findNearestFogCell(unitRow, unitCol) {
        if (!this.fogEnabled || !this._gridRows) {
            return null;
        }

        const maxSearchDist = Math.max(this._gridRows, this._gridCols);
        const fog = this.fogGrid;
        const rows = this._gridRows;
        const cols = this._gridCols;

        for (let dist = 1; dist <= maxSearchDist; dist++) {
            for (let dr = -dist; dr <= dist; dr++) {
                const dc = dist - Math.abs(dr);
                const r1 = unitRow + dr;
                const c1 = unitCol + dc;
                if (r1 >= 0 && r1 < rows && c1 >= 0 && c1 < cols) {
                    if (fog[this._toIndex(r1, c1)] === 0) {
                        return { row: r1, col: c1, distance: dist };
                    }
                }
                if (dc !== 0) {
                    const c2 = unitCol - dc;
                    if (c2 >= 0 && c2 < cols) {
                        if (fog[this._toIndex(r1, c2)] === 0) {
                            return { row: r1, col: c2, distance: dist };
                        }
                    }
                }
            }
        }

        return null;
    }

    toggleFog() {
        this.fogEnabled = !this.fogEnabled;
        this.updateFog();
        return this.fogEnabled;
    }

    setFogEnabled(enabled) {
        this.fogEnabled = enabled;
        this.updateFog();
    }

    getSaveData() {
        return this.toSaveData(this.fogGrid);
    }

    /** 把任意视野网格转成存档结构（服务端按玩家过滤快照时用） */
    toSaveData(grid) {
        return {
            fogGrid: this._fogGridToSave(grid || this.fogGrid),
            fogEnabled: this.fogEnabled
        };
    }

    _fogGridToSave(grid) {
        const obj = {};
        const rows = this._gridRows;
        const cols = this._gridCols;
        const source = grid || this.fogGrid;
        for (let row = 0; row < rows; row++) {
            const rObj = {};
            for (let col = 0; col < cols; col++) {
                rObj[col] = { visible: source[this._toIndex(row, col)] === 1 };
            }
            obj[row] = rObj;
        }
        return obj;
    }

    applySaveData(saveData) {
        if (!saveData || typeof saveData !== 'object') return;

        const savedGrid = saveData.fogGrid;
        const hasGrid = !!savedGrid && typeof savedGrid === 'object' && Object.keys(savedGrid).length > 0;

        // 读档路径：迷雾层此时通常还没初始化（_gridRows=0），直接按存档网格恢复会一格都恢复不上，
        // 表现为「读档后迷雾全丢/全黑」。先按当前棋盘建好雾层，再覆盖成存档里的可见格。
        if (hasGrid && (!this.canvas || !this.ctx)) {
            this.initializeFog();
        }

        if (hasGrid && this._gridRows > 0 && this._gridCols > 0) {
            const rows = this._gridRows;
            const cols = this._gridCols;
            const totalCells = rows * cols;
            this.fogGrid = new Array(totalCells);
            for (let i = 0; i < totalCells; i++) {
                this.fogGrid[i] = 0;
            }
            for (const rowStr in savedGrid) {
                const row = parseInt(rowStr);
                if (row >= 0 && row < rows) {
                    for (const colStr in savedGrid[rowStr]) {
                        const col = parseInt(colStr);
                        if (col >= 0 && col < cols && savedGrid[rowStr][colStr].visible) {
                            this.fogGrid[this._toIndex(row, col)] = 1;
                        }
                    }
                }
            }
        }
        if (typeof saveData.fogEnabled === 'boolean') {
            this.fogEnabled = saveData.fogEnabled;
        }
        // 只重绘，不能 updateFog()：那会按当前单位重新计算，把刚恢复的存档迷雾覆盖掉
        this.renderFog();
        // fogEnabled=false 时 renderFog 只清画布不刷新棋子显隐；这里统一同步一次，
        // 避免“关雾存档”读档后单位仍带 fog-hidden 而不可见。
        if (this.game.displayManager && typeof this.game.displayManager.applyFogVisibility === 'function') {
            this.game.displayManager.applyFogVisibility();
        }
    }
}

window.FogOfWarManager = FogOfWarManager;
