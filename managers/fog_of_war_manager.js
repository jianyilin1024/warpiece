class FogOfWarManager {
    constructor(game) {
        this.game = game;
        /** 当前视角玩家的「当前可见」单位视野（0/1）：isCellVisible 的语义保持不变 */
        this.fogGrid = {};
        /** 当前视角玩家的「已探索」地形记忆（0/1，只增不减） */
        this.exploredGrid = [];
        /** 每位玩家各自的地形记忆：exploredByPlayer[1|2] = 0/1 数组，本局只增不减 */
        this.exploredByPlayer = { 1: [], 2: [] };
        /** 当前迷雾显示视角（人机 AI 回合保持玩家视角） */
        this._viewPlayer = 1;
        this.baseVisionRange = 4;
        this.fogEnabled = true;
        this.canvas = null;        // 第一层：未探索地形遮罩（不透明）
        this.ctx = null;
        this.unitCanvas = null;    // 第二层：已探索但当前不可见的单位遮罩（半透明）
        this.unitCtx = null;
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
        // 第二层半透明迷雾：已探索但当前不可见 → 遮住单位但透出地形（alpha 明显小于 1）
        this._dayShroudColor = 'rgba(200, 200, 180, 0.58)';
        this._nightShroudColor = 'rgba(20, 20, 40, 0.68)';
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

    _clampPlayer(player) {
        return Number(player) === 2 ? 2 : 1;
    }

    /**
     * 滚动联通（左右边界环形相连）：视野列号必须环向归一。
     * 非滚动模式原样返回（越界由调用方按 r/c 范围过滤）。
     * 例：50 列地图上，(5,49) 的视野 dc=+4 应点亮 (5,3) 而不是被丢弃。
     */
    _wrapVisionCol(col, cols) {
        if (!this.game || !this.game.scrollingMap) return col;
        const w = cols || this._gridCols;
        if (!w) return col;
        return ((col % w) + w) % w;
    }

    /** 当前应当按哪位玩家的视角渲染迷雾（与旧 updateFog 的视角选择一致） */
    _currentViewPlayer() {
        const g = this.game;
        if (g.isOnlineMode && g.onlinePlayerId) return this._clampPlayer(g.onlinePlayerId);
        if (g.isPreparationPhase) {
            const prep = g.preparationPhasePlayer || (g.playerManager && g.playerManager.currentPlayerId) || 1;
            return this._clampPlayer(prep);
        }
        const cur = g.playerManager && g.playerManager.currentPlayerId;
        return this._clampPlayer(cur || 1);
    }

    /** 第二层 canvas：动态创建，放在 fog-layer 之下（z-index 99 < 100），全屏宽同步 */
    _ensureUnitLayer() {
        if (this.unitCanvas && this.unitCanvas.parentNode) {
            this.unitCtx = this.unitCanvas.getContext('2d');
            return;
        }
        if (typeof document === 'undefined' || !this.canvas || !this.canvas.parentNode) return;
        let uc = document.getElementById('unit-fog-layer');
        if (!uc) {
            uc = document.createElement('canvas');
            uc.id = 'unit-fog-layer';
            uc.className = 'unit-fog-layer';
            // 插到第一层之前（DOM 顺序）并显式 z-index，保证在棋子层之上、第一层之下
            this.canvas.parentNode.insertBefore(uc, this.canvas);
        }
        uc.style.position = 'absolute';
        uc.style.top = '0px';
        uc.style.left = (this.canvas && this.canvas.style && this.canvas.style.left) || '0px';
        uc.style.pointerEvents = 'none';
        uc.style.zIndex = '99';
        if (this.canvas && this.canvas.style) {
            if (this.canvas.style.width) uc.style.width = this.canvas.style.width;
            if (this.canvas.style.height) uc.style.height = this.canvas.style.height;
        }
        this.unitCanvas = uc;
        this.unitCtx = uc.getContext('2d');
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
        this._ensureUnitLayer();

        this._gridRows = this.game.gridSizeY;
        this._gridCols = this.game.gridSizeX;

        // 滚筒地图：迷雾覆盖所有副本列
        const fogCopies = (this.game.scrollingMap && this.game.gridSizeX) ? 4 : 1;
        this._canvasWidth = this._gridCols * (this.cellSize + this.gap) * fogCopies;
        this._canvasHeight = this._gridRows * (this.cellSize + this.gap);

        this._applyCanvasSize(this._canvasWidth, this._canvasHeight);
        this.canvas.style.width = this._canvasWidth + 'px';
        this.canvas.style.height = this._canvasHeight + 'px';
        // 第二层 canvas 的 CSS 尺寸必须与第一层一致（否则非滚动模式默认 300×150 会被拉伸错位）
        if (this.unitCanvas && this.unitCanvas.style) {
            this.unitCanvas.style.left = this.canvas.style.left || '0px';
            this.unitCanvas.style.width = this._canvasWidth + 'px';
            this.unitCanvas.style.height = this._canvasHeight + 'px';
        }

        const totalCells = this._gridRows * this._gridCols;
        this.fogGrid = new Array(totalCells);
        for (let i = 0; i < totalCells; i++) {
            this.fogGrid[i] = 0;
        }
        // 新的一局：双方的地形记忆归零；布阵/首次 updateFog 会写入己方半区或基地视野
        this.exploredByPlayer = { 1: new Array(totalCells).fill(0), 2: new Array(totalCells).fill(0) };
        this._viewPlayer = this._currentViewPlayer();
        this.exploredGrid = this.exploredByPlayer[this._viewPlayer];
        this.updateFog();
    }

    /** 同步两层 canvas 的像素缓冲尺寸 */
    _applyCanvasSize(width, height) {
        width = Math.max(0, Math.round(width || 0));
        height = Math.max(0, Math.round(height || 0));
        if (this.canvas && (this.canvas.width !== width || this.canvas.height !== height)) {
            this.canvas.width = width;
            this.canvas.height = height;
        }
        if (this.unitCanvas && (this.unitCanvas.width !== width || this.unitCanvas.height !== height)) {
            this.unitCanvas.width = width;
            this.unitCanvas.height = height;
        }
    }

    /**
     * 供投影管理器在滚筒副本范围变化时调用：把两层 canvas 一起移动到相同的 left/size。
     * 任意一层尺寸改变都会清空像素缓冲，调用方随后应调用 renderFog()。
     */
    syncLayerGeometry(left, width, height) {
        const l = (left || 0) + 'px';
        if (this.canvas) {
            this.canvas.style.left = l;
            this.canvas.style.width = width + 'px';
            this.canvas.style.height = height + 'px';
        }
        if (this.unitCanvas) {
            this.unitCanvas.style.left = l;
            this.unitCanvas.style.width = width + 'px';
            this.unitCanvas.style.height = height + 'px';
        }
        this._canvasWidth = width;
        this._canvasHeight = height;
        this._applyCanvasSize(width, height);
        if (this.unitCtx) {
            this.unitCtx.fillStyle = this._nightShroudColor;
        }
    }

    _toIndex(row, col) {
        return row * this._gridCols + col;
    }

    _totalCells() {
        return this._gridRows * this._gridCols;
    }

    /** 取得（必要时初始化）某位玩家的探索数组 */
    _exploredFor(player) {
        const total = this._totalCells();
        if (!total) return null;
        const pid = this._clampPlayer(player);
        let arr = this.exploredByPlayer[pid];
        if (!Array.isArray(arr) || arr.length !== total) {
            arr = new Array(total).fill(0);
            this.exploredByPlayer[pid] = arr;
        }
        if (this._viewPlayer === pid) this.exploredGrid = arr;
        return arr;
    }

    /** 确保 fogGrid / explored 数组与当前棋盘尺寸一致（不重置已有数据） */
    _ensureGrids() {
        const total = this._totalCells();
        if (!total) return;
        if (!Array.isArray(this.fogGrid) || this.fogGrid.length !== total) {
            this.fogGrid = new Array(total).fill(0);
        }
        for (const pid of [1, 2]) {
            const arr = this.exploredByPlayer[pid];
            if (!Array.isArray(arr) || arr.length !== total) {
                this.exploredByPlayer[pid] = new Array(total).fill(0);
            }
        }
        if (!this.exploredGrid || this.exploredGrid.length !== total) {
            this.exploredGrid = this.exploredByPlayer[this._clampPlayer(this._viewPlayer)];
        }
    }

    /** 把本次可见格并入该玩家的永久探索记录 */
    _markExplored(player, visibleGrid) {
        const ex = this._exploredFor(player);
        if (!ex || !visibleGrid) return;
        for (let i = 0, len = ex.length; i < len; i++) {
            if (visibleGrid[i] === 1) ex[i] = 1;
        }
    }

    /** 临时暴露一个格子（AI 从雾外远程攻击时让玩家看到攻击者，避免“看不见的敌人掉血”） */
    revealTemporarily(row, col, durationMs = 2000) {
        if (!this.fogEnabled || !this.canvas) return;
        if (row < 0 || row >= this._gridRows || col < 0 || col >= this._gridCols) return;
        const key = row + ',' + col;
        this._temporaryReveals.set(key, Date.now() + Math.max(300, Number(durationMs) || 2000));
        // AI 回合 updateFog 会刻意不重绘玩家视角；这里点亮当前可见格再重绘。
        // 注意：只影响第二层（当前可见），不改 exploredGrid / 第一层（未探索地形遮罩）。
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
        if (!totalCells) return;
        this._ensureGrids();

        const currentPlayer = this.game.isOnlineMode
            ? this.game.onlinePlayerId
            : this.game.playerManager.currentPlayerId;
        const viewPlayer = this._clampPlayer(currentPlayer || 1);

        // 纵观全局（权威模式）：globalViewPlayers 记录“本回合全图可见”的施放者。
        // 服务端快照已给该玩家全亮 fogGrid/explored，但 applyAuthoritySnapshot 在 applySaveData 之后
        // 还会调用 updateFog()；旧实现无条件按单位视野重算：explored 仍全 1（地形无雾），
        // fogGrid 却缩回常规视野 → 只剩地形迷雾被撤、敌方单位仍被 applyFogVisibility 隐藏。
        // 只要施放者仍在 globalViewPlayers 中，这里就必须维持全亮网格；回合结束服务端清掉该玩家后
        // （或本地 turn:end → enableFog），再恢复常规视野计算。
        const gv = this.game.globalViewPlayers;
        const isGlobalView = !!(gv && typeof gv.has === 'function' && gv.has(viewPlayer));
        const grid = isGlobalView ? new Array(rows * cols).fill(1) : this.computeFogGridFor(viewPlayer);
        if (!grid) return;
        // 先把“真实当前可见”并入永久探索，再叠加临时揭示（临时揭示不改变第一层/已探索）
        this._markExplored(viewPlayer, grid);
        this._applyTemporaryReveals(grid);
        this.fogGrid = grid;
        this._viewPlayer = viewPlayer;
        this.exploredGrid = this._exploredFor(viewPlayer);

        this.renderFog();
    }

    /**
     * 只计算某个玩家的当前视野格（不改 this.fogGrid / 不重绘），供服务端按玩家过滤快照使用。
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
     * 某位玩家的「已探索」网格（并入当前可见格）。
     * 供读档/服务端接线：默认也把当前可见并入 this.exploredByPlayer[player]，使探索只增不减。
     */
    getExploredGridFor(player, visibleGrid, accumulate = true) {
        const pid = this._clampPlayer(player);
        const ex = this._exploredFor(pid);
        if (!ex) return null;
        const vis = visibleGrid || this.computeFogGridFor(pid) || [];
        if (accumulate) {
            for (let i = 0; i < ex.length; i++) {
                if (vis[i] === 1) ex[i] = 1;
            }
        }
        return ex.slice();
    }

    /**
     * 布阵迷雾：我方半区全可见、敌方半区全迷雾；不使用任何单位/基地视野。
     * 与部署规则一致：P1 左半区（col < midCol），P2 右半区（col >= midCol）。
     * 己方半区同时写入该玩家的永久 explored（本局不再出现第一层）；敌方半区保持未探索。
     */
    renderPreparationFog(player) {
        if (!this.canvas || !this.ctx) return;
        const rows = this._gridRows;
        const cols = this._gridCols;
        if (!rows || !cols) return;
        this._ensureGrids();
        const pid = this._clampPlayer(player);
        const midCol = Math.floor(cols / 2);
        const grid = new Array(rows * cols);
        const explored = this._exploredFor(pid);
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                const visible = pid === 1 ? col < midCol : col >= midCol;
                const idx = row * cols + col;
                grid[idx] = visible ? 1 : 0;
                if (visible && explored) explored[idx] = 1;
            }
        }
        this._viewPlayer = pid;
        this.fogGrid = grid;
        this.exploredGrid = explored || new Array(rows * cols).fill(0);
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

            const visionRange = this.game.persistentEffectManager ? this.game.persistentEffectManager.getUnitVisionRange(unit, visionBonus) : ((unit.moveSpeed || 0) + visionBonus);
            const offsets = this._getVisionOffsets(visionRange);

            const unitRow = unit.row;
            const unitCol = unit.col;

            for (let oi = 0, olen = offsets.length; oi < olen; oi++) {
                const { dr, dc } = offsets[oi];
                const tr = unitRow + dr;
                const tc = this._wrapVisionCol(unitCol + dc, cols);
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
            const c = this._wrapVisionCol(centerCol + dc, cols);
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
                const c = this._wrapVisionCol(centerCol + dc, cols);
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
                const c = this._wrapVisionCol(campfire.col + dc, cols);
                if (r >= 0 && r < rows && c >= 0 && c < cols) {
                    fog[this._toIndex(r, c)] = 1;
                }
            }
        }
    }

    _clearLayerCanvases() {
        if (this.ctx) this.ctx.clearRect(0, 0, this._canvasWidth, this._canvasHeight);
        if (this.unitCtx) this.unitCtx.clearRect(0, 0, this._canvasWidth, this._canvasHeight);
    }

    clearFog() {
        if (!this.ctx) return;
        this._clearLayerCanvases();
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

    /** 在指定层画“需要遮罩”的格子；按行合并连续段，减少 fillRect 调用（滚筒副本复用同一段） */
    _paintMask(ctx, shouldFill) {
        const rows = this._gridRows;
        const cols = this._gridCols;
        const cellTotal = this.cellSize + this.gap;
        const copies = Math.max(1, Math.round(this._canvasWidth / (cols * cellTotal)));
        const copyWidth = cols * cellTotal;
        for (let row = 0; row < rows; row++) {
            const y = row * cellTotal;
            let runStart = -1;
            for (let col = 0; col <= cols; col++) {
                const on = col < cols && shouldFill(row, col);
                if (on && runStart < 0) runStart = col;
                else if (!on && runStart >= 0) {
                    const x = runStart * cellTotal;
                    const w = (col - runStart) * cellTotal;
                    for (let k = 0; k < copies; k++) {
                        ctx.fillRect(k * copyWidth + x, y, w, cellTotal);
                    }
                    runStart = -1;
                }
            }
        }
    }

    /**
     * 双层渲染：
     *  - fog-layer（第一层，不透明）：仅未探索格（exploredGrid=0）→ 完全遮住地形；
     *  - unit-fog-layer（第二层，半透明）：已探索但当前不可见（explored=1 && visible=0）→ 遮住单位、透出地形；
     *  - 当前可见格两层都不画 → 完全清晰。
     */
    renderFog() {
        if (!this.ctx) return;

        this._clearLayerCanvases();

        if (!this.fogEnabled) {
            if (this.game.displayManager && this.game.displayManager.applyFogVisibility) {
                this.game.displayManager.applyFogVisibility();
            }
            return;
        }

        const isDaytime = this.game.turnManager && this.game.turnManager.isDaytime;
        const terrainColor = isDaytime ? this._dayFogColor : this._nightFogColor;
        const shroudColor = isDaytime ? this._dayShroudColor : this._nightShroudColor;

        const rows = this._gridRows;
        const cols = this._gridCols;
        if (!rows || !cols) return;
        if (!this.unitCtx) this._ensureUnitLayer();

        const explored = (this.exploredGrid && this.exploredGrid.length === rows * cols)
            ? this.exploredGrid
            : (this.exploredByPlayer[this._clampPlayer(this._viewPlayer)] || []);
        const visible = this.fogGrid || [];

        // 第一层：未探索 → 不透明地形遮罩
        this.ctx.fillStyle = terrainColor;
        this._paintMask(this.ctx, (row, col) => explored[this._toIndex(row, col)] !== 1);

        // 第二层：已探索但当前不可见 → 半透明单位遮罩（不覆盖未探索格，未探索由第一层全遮）
        if (this.unitCtx) {
            this.unitCtx.fillStyle = shroudColor;
            this._paintMask(this.unitCtx, (row, col) => {
                const idx = this._toIndex(row, col);
                return explored[idx] === 1 && visible[idx] !== 1;
            });
        }

        // 绘制完迷雾后同步棋子可见性：当前不可见的单位隐藏（滚动模式覆盖所有投影副本）
        if (this.game.displayManager && this.game.displayManager.applyFogVisibility) {
            this.game.displayManager.applyFogVisibility();
        }
    }

    /** 当前单位视野是否可见（单位显隐/AI/点击门槛；语义保持不变） */
    isCellVisible(row, col) {
        if (!this.fogEnabled) return true;
        if (row < 0 || row >= this._gridRows || col < 0 || col >= this._gridCols) {
            return false;
        }
        return this.fogGrid[this._toIndex(row, col)] === 1;
    }

    /** 地形是否已被探索（第一层不再遮罩）；当前可见必然已探索 */
    isCellExplored(row, col) {
        if (!this.fogEnabled) return true;
        if (row < 0 || row >= this._gridRows || col < 0 || col >= this._gridCols) {
            return false;
        }
        return this.exploredGrid[this._toIndex(row, col)] === 1;
    }

    /** 语义别名：地形可见 = 已探索（第一层不遮） */
    isTerrainVisible(row, col) {
        return this.isCellExplored(row, col);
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

    /* ───────────── 存档 ───────────── */

    getSaveData() {
        const viewPlayer = this._clampPlayer(this._viewPlayer || this._currentViewPlayer());
        return this._buildSaveData(this.fogGrid, viewPlayer);
    }

    /**
     * 把任意视野网格转成存档结构（服务端按玩家过滤快照时用；向后兼容单参数）。
     * 若服务端想持久化“已探索”，可改用 toSaveDataForPlayer(pid, grid)。
     */
    toSaveData(grid, player) {
        const viewPlayer = player ? this._clampPlayer(player) : this._clampPlayer(this._viewPlayer || this._currentViewPlayer());
        return this._buildSaveData(grid || this.fogGrid, viewPlayer);
    }

    /** 服务端按玩家快照：累计该玩家的 explored 后生成存档迷雾数据 */
    toSaveDataForPlayer(player, grid) {
        const pid = this._clampPlayer(player);
        const vis = grid || this.computeFogGridFor(pid) || this.fogGrid;
        this.getExploredGridFor(pid, vis, true);
        return this._buildSaveData(vis, pid);
    }

    _rowsToSave(arr) {
        const rows = this._gridRows;
        const cols = this._gridCols;
        const out = [];
        for (let row = 0; row < rows; row++) {
            let s = '';
            for (let col = 0; col < cols; col++) {
                s += (arr && arr[this._toIndex(row, col)] === 1) ? '1' : '0';
            }
            out.push(s);
        }
        return out;
    }

    _buildSaveData(visibleGrid, viewPlayer) {
        const rows = this._gridRows;
        const cols = this._gridCols;
        const total = rows * cols;
        const vis = (visibleGrid && visibleGrid.length === total) ? visibleGrid : (this.fogGrid || []);
        const pid = this._clampPlayer(viewPlayer || this._viewPlayer);
        const byPlayer = {};
        for (const p of [1, 2]) {
            let arr = this.exploredByPlayer[p];
            if (!Array.isArray(arr) || arr.length !== total) arr = new Array(total).fill(0);
            if (p === pid) {
                // 当前可见必然已探索：即使调用方手动改过 fogGrid 也能从存档恢复出一致状态
                arr = arr.slice();
                for (let i = 0; i < total; i++) if (vis[i] === 1) arr[i] = 1;
            }
            byPlayer[p] = this._rowsToSave(arr);
        }
        return {
            fogGrid: this._fogGridToSave(vis),
            // 当前视角玩家的已探索（行字符串），便于外部/旧逻辑读取
            exploredGrid: byPlayer[pid],
            // 双方各自的永久地形记忆（行字符串）
            exploredByPlayer: byPlayer,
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

    /** 解析多种 explored 存储形态 → 0/1 扁平数组；无法识别返回 null */
    _parseExplored(raw, rows, cols) {
        const total = rows * cols;
        const out = new Array(total).fill(0);
        if (!raw || typeof raw !== 'object') return null;
        // 行字符串数组：["0101", ...]
        if (Array.isArray(raw) && raw.length === rows && typeof raw[0] === 'string') {
            for (let r = 0; r < rows; r++) {
                const s = raw[r] || '';
                for (let c = 0; c < cols; c++) if (s[c] === '1') out[r * cols + c] = 1;
            }
            return out;
        }
        // 扁平数组（0/1 或布尔）
        if (Array.isArray(raw) && raw.length === total && typeof raw[0] !== 'object') {
            for (let i = 0; i < total; i++) if (raw[i] === 1 || raw[i] === true || raw[i] === '1') out[i] = 1;
            return out;
        }
        // 行数组：[[0,1,...], ...]
        if (Array.isArray(raw) && raw.length === rows && Array.isArray(raw[0])) {
            for (let r = 0; r < rows; r++) {
                const line = raw[r] || [];
                for (let c = 0; c < cols; c++) if (line[c] === 1 || line[c] === true) out[r * cols + c] = 1;
            }
            return out;
        }
        // 行对象：{row: {col: true | {explored:true} | {visible:true}}}
        let sawRow = false;
        for (const rowStr in raw) {
            const row = parseInt(rowStr);
            if (!(row >= 0 && row < rows)) continue;
            const line = raw[rowStr];
            if (!line || typeof line !== 'object') continue;
            sawRow = true;
            for (const colStr in line) {
                const col = parseInt(colStr);
                if (!(col >= 0 && col < cols)) continue;
                const v = line[colStr];
                if (v === true || v === 1 || v === '1' || (v && typeof v === 'object' && (v.explored || v.visible))) {
                    out[row * cols + col] = 1;
                }
            }
        }
        return sawRow ? out : null;
    }

    /** 旧存档兼容：没有 explored 数据时，用旧 fogGrid 的可见格 + 双方己方半区推导 */
    _legacyExplored(rows, cols, savedVisible) {
        const total = rows * cols;
        const midCol = Math.floor(cols / 2);
        const byPlayer = {
            1: new Array(total).fill(0),
            2: new Array(total).fill(0)
        };
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                if (col < midCol) byPlayer[1][row * cols + col] = 1;
                else byPlayer[2][row * cols + col] = 1;
            }
        }
        if (savedVisible) {
            for (const pid of [1, 2]) {
                for (let i = 0; i < total; i++) if (savedVisible[i] === 1) byPlayer[pid][i] = 1;
            }
        }
        return byPlayer;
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
        if (!this.canvas || !this.ctx) {
            if (typeof saveData.fogEnabled === 'boolean') this.fogEnabled = saveData.fogEnabled;
            return;
        }

        const rows = this._gridRows;
        const cols = this._gridCols;
        const totalCells = rows * cols;
        if (rows > 0 && cols > 0) {
            this._ensureGrids();
            const viewPlayer = this._clampPlayer(this._currentViewPlayer());
            this._viewPlayer = viewPlayer;

            // 1) 当前可见（保持旧字段语义）
            const grid = new Array(totalCells).fill(0);
            if (hasGrid) {
                for (const rowStr in savedGrid) {
                    const row = parseInt(rowStr);
                    if (row >= 0 && row < rows) {
                        for (const colStr in savedGrid[rowStr]) {
                            const col = parseInt(colStr);
                            const cell = savedGrid[rowStr][colStr];
                            if (col >= 0 && col < cols && cell && (cell.visible === true || cell.visible === 1)) {
                                grid[this._toIndex(row, col)] = 1;
                            }
                        }
                    }
                }
            }

            // 2) 已探索：新存档直接恢复双方；旧存档用旧 fogGrid + 己方半区推导
            const byPlayerSave = saveData.exploredByPlayer;
            const hasNewExplored = (byPlayerSave && typeof byPlayerSave === 'object') ||
                Array.isArray(saveData.exploredGrid) || (saveData.exploredGrid && typeof saveData.exploredGrid === 'object');
            if (hasNewExplored) {
                let restoredAny = false;
                for (const pid of [1, 2]) {
                    const raw = byPlayerSave ? byPlayerSave[pid] : (pid === viewPlayer ? saveData.exploredGrid : null);
                    const parsed = this._parseExplored(raw, rows, cols);
                    if (parsed) {
                        this.exploredByPlayer[pid] = parsed;
                        restoredAny = true;
                    }
                }
                if (!restoredAny) {
                    // explored 字段存在但格式无法识别 → 走旧存档兼容
                    this.exploredByPlayer = this._legacyExplored(rows, cols, grid);
                } else {
                    // 缺少某方数据时：保留其现有探索（在线快照累积）；若为空则给己方半区
                    for (const pid of [1, 2]) {
                        const raw = byPlayerSave ? byPlayerSave[pid] : (pid === viewPlayer ? saveData.exploredGrid : null);
                        if (!this._parseExplored(raw, rows, cols)) {
                            const cur = this.exploredByPlayer[pid];
                            if (!Array.isArray(cur) || cur.length !== totalCells || !cur.some(v => v === 1)) {
                                const half = new Array(totalCells).fill(0);
                                const midCol = Math.floor(cols / 2);
                                for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
                                    if ((pid === 1 && c < midCol) || (pid === 2 && c >= midCol)) half[r * cols + c] = 1;
                                }
                                this.exploredByPlayer[pid] = half;
                            }
                        }
                    }
                }
            } else {
                // 旧存档：保留当前运行中的探索累积（在线快照无 explored 时不能把已探索缩小），
                // 同时并入旧可见格与己方半区。
                const legacy = this._legacyExplored(rows, cols, grid);
                for (const pid of [1, 2]) {
                    const cur = this.exploredByPlayer[pid];
                    if (Array.isArray(cur) && cur.length === totalCells) {
                        for (let i = 0; i < totalCells; i++) if (legacy[pid][i] === 1) cur[i] = 1;
                    } else {
                        this.exploredByPlayer[pid] = legacy[pid];
                    }
                }
            }

            // 3) 存档里的当前可见格必然已探索（防止 explored 与 fogGrid 不一致）
            const ex = this._exploredFor(viewPlayer);
            for (let i = 0; i < totalCells; i++) if (grid[i] === 1 && ex) ex[i] = 1;

            this.fogGrid = grid;
            this.exploredGrid = this._exploredFor(viewPlayer);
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
