/**
 * 地图投影管理器 — 动态管理网格 + 棋子投影
 *
 * 思路：
 * - game.grid / game.cellData = 绝对母本（不直接渲染为 DOM）
 * - 每个投影 = <div class="map-projection">，内含网格 + 棋子层
 * - 视口显示哪些投影 → 创建哪些，移除远端投影
 * - 棋子操作自动同步到所有存在的投影
 */
class MapProjectionManager {
    constructor(game) {
        this.game = game;
        this.mapContainer = document.getElementById('map-container');
        this.cellSize = GAME_CONFIG.GRID.CELL_SIZE || 30;
        this.gap = GAME_CONFIG.GRID.GAP || 1;
        this.cellTotal = this.cellSize + this.gap;
        this.BUFFER = 2;
        /** Map<copyIndex, { root, gridEl, piecesEl }> */
        this.projections = new Map();
        /** 已按哪组列×行渲染投影（地图尺寸变化时用于判断是否要重建投影格子） */
        this._projectedCols = game.gridSizeX;
        this._projectedRows = game.gridSizeY;
        /** 网格单元格模板缓存：新建滚筒副本时 clone 模板，避免每次重建 1500 个 cell 的 JS/样式开销 */
        this._cellTemplate = null;
        this._cellTemplateKey = '';
        /**
         * syncAttackIndicators 生成的同步产物（各投影副本 + 主投影里被替换的红框）。
         * 每次同步前必须整体清掉：旧代码只清管理器自己跟踪的原始指示器，副本被当成新源反复克隆，
         * 一轮 ×(投影数) 指数膨胀（实测 10→50→250→1250→6250…），且移动后的旧范围不消失。
         */
        this._syncedIndicators = [];
        // 在 map-container 中创建或查找共享迷雾层
        this.fogCanvas = domCache.get('fog-layer');
        // 显式设置 map-container 的尺寸，覆盖 CSS width:fit-content 的约束
        // （fit-content 会被 .game-container 的 padding+max-width 限制到 ~780px）
        this._updateContainerSize();
    }

    /** 显式设置 #map-container 的尺寸（覆盖 CSS fit-content 的约束） */
    _updateContainerSize() {
        if (!this.mapContainer || !this.mapContainer.isConnected) {
            this.mapContainer = document.getElementById('map-container');
        }
        if (!this.mapContainer) return;
        this.mapContainer.style.width = this.gridW + 'px';
        this.mapContainer.style.height = this.gridH + 'px';
    }

    /**
     * 地图尺寸变化后同步所有相关尺寸（随机地图 32×32/读档/读地图时 gridSizeX/Y 会晚于
     * 管理器构造才确定）：#map-container、已存在的滚筒投影根节点与网格轨道、迷雾层。
     *
     * 历史问题：本管理器在游戏初始化最早期按默认 50×30 把 map-container 设为 1600×960；
     * 之后随机地图/读档改为更小地图（如 32×32）时只重建了格子，容器仍保持旧尺寸。
     * `.grid` 宽度 100% 会铺满旧容器，绿色渐变背景超出实际格子，形成「多余的绿色幕布」。
     */
    syncMapSize() {
        this._updateContainerSize();
        if (!this.mapContainer || !this.projections || this.projections.size === 0) return;

        const cols = this.game.gridSizeX;
        const rows = this.game.gridSizeY;
        const sizeChanged = this._projectedCols !== cols || this._projectedRows !== rows;
        for (const [copyIndex, p] of this.projections) {
            p.root.style.left = (copyIndex * this.gridW) + 'px';
            p.root.style.width = this.gridW + 'px';
            p.root.style.height = this.gridH + 'px';
        }
        if (sizeChanged) {
            // 滚筒模式下地图尺寸真的变了：按新列×行重建各投影格子（棋子层位置随新格宽对齐）
            for (const [, p] of this.projections) {
                p.gridEl.innerHTML = '';
                // 与主投影/迷雾同一坐标系：track=CELL_SIZE+GAP(32px)、gap=0，cell 为 32×32 从原点起
                p.gridEl.style.gridTemplateColumns = 'repeat(' + cols + ',' + this.cellTotal + 'px)';
                p.gridEl.style.gridTemplateRows = 'repeat(' + rows + ',' + this.cellTotal + 'px)';
                p.gridEl.style.gap = '0px';
                this._renderCellsInto(p.gridEl);
            }
            this._projectedCols = cols;
            this._projectedRows = rows;
            this._cellTemplate = null;
            this._cellTemplateKey = '';
            this._lastMin = undefined;
            this._lastMax = undefined;
            // 让下一次投影/迷雾同步按新尺寸重建（仅在真实浏览器且已有镜头管理器时）
            if (typeof requestAnimationFrame === 'function' && this.game && this.game.mapWindowManager) {
                this.updateProjections();
            }
        }
    }

    /** 每份投影的像素宽度（动态反映 game.gridSizeX，地图加载后尺寸变化时自动适配） */
    get gridW() {
        return this.game.gridSizeX * this.cellTotal;
    }
    /** 每份投影的像素高度 */
    get gridH() {
        return this.game.gridSizeY * this.cellTotal;
    }

    /** 根据当前 transform 更新投影（核心方法 — requestAnimationFrame 节流） */
    updateProjections() {
        // 同一帧内多次调用只执行最后一次，避免缩放时抖动
        if (this._rafId) cancelAnimationFrame(this._rafId);
        this._rafId = requestAnimationFrame(() => {
            this._rafId = null;
            this._syncProjections();
        });
    }

    /** 实际同步投影（由 updateProjections 通过 rAF 节流后调用） */
    _syncProjections() {
        if (!this.mapContainer || !this.game.mapWindowManager) return;
        const mwm = this.game.mapWindowManager;
        const x = mwm.mapTransform.x;
        const scale = mwm.mapTransform.scale;
        const viewW = document.querySelector('.game-container')?.clientWidth || 800;

        const visibleLeft = (-x) / scale;
        const visibleRight = (-x + viewW) / scale;

        const minCopy = Math.floor(visibleLeft / this.gridW) - this.BUFFER;
        const maxCopy = Math.floor(visibleRight / this.gridW) + this.BUFFER;

        // 投影范围没变 → 跳过 DOM 操作
        if (this._lastMin === minCopy && this._lastMax === maxCopy) return;
        this._lastMin = minCopy;
        this._lastMax = maxCopy;

        // 创建缺失的投影
        for (let c = minCopy; c <= maxCopy; c++) {
            if (!this.projections.has(c)) this._createProjection(c);
        }
        // 销毁远端投影
        for (const [c] of this.projections) {
            if (c < minCopy || c > maxCopy) this._destroyProjection(c);
        }
        // 确保容器尺寸匹配当前 grid 尺寸（地图加载后可能已改变）
        this._updateContainerSize();
        // 更新迷雾 canvas 尺寸
        this._updateFogSize();
    }

    /** 创建单个投影（网格 + 棋子层） */
    _createProjection(copyIndex) {
        const isPrimary = (copyIndex === 0);
        const root = document.createElement('div');
        root.className = 'map-projection' + (isPrimary ? ' primary-projection' : '');
        root.dataset.copy = '' + copyIndex;
        // 投影 0 是主交互区，需要 pointer-events
        const pe = isPrimary ? 'auto' : 'none';
        root.style.cssText = 'position:absolute;left:' + (copyIndex * this.gridW) + 'px;top:0;width:' + this.gridW + 'px;height:' + this.gridH + 'px;overflow:hidden;pointer-events:' + pe;

        // 网格
        const gridEl = document.createElement('div');
        gridEl.className = 'grid projection-grid' + (isPrimary ? ' primary-grid' : '');
        if (isPrimary) gridEl.id = 'game-grid';
        gridEl.style.cssText = 'display:grid;grid-template-columns:repeat(' + this.game.gridSizeX + ',' + this.cellTotal + 'px);grid-template-rows:repeat(' + this.game.gridSizeY + ',' + this.cellTotal + 'px);gap:0px;pointer-events:auto;width:100%';
        // 优先从缓存模板快速复制（每个副本仍拥有独立 DOM 节点）；模板失效时回退逐格渲染
        const tpl = this._getCellTemplate();
        if (tpl) {
            const clone = tpl.cloneNode(true);
            while (clone.firstChild) gridEl.appendChild(clone.firstChild);
        } else {
            this._renderCellsInto(gridEl);
        }
        root.appendChild(gridEl);

        // 棋子层
        const piecesEl = document.createElement('div');
        piecesEl.className = 'pieces-layer' + (isPrimary ? '' : ' projection-pieces');
        piecesEl.dataset.copy = '' + copyIndex;
        // 投影 0 的棋子需要接收点击
        piecesEl.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;' + (isPrimary ? '' : 'pointer-events:none;') + 'overflow:visible';
        root.appendChild(piecesEl);

        this.mapContainer.appendChild(root);
        this.projections.set(copyIndex, { root, gridEl, piecesEl });
        this._projectedCols = this.game.gridSizeX;
        this._projectedRows = this.game.gridSizeY;

        if (isPrimary) {
            // 投影 0 取代锚点 — 把原 #pieces-layer 中的棋子搬过来
            const oldAnchor = document.getElementById('pieces-layer');
            if (oldAnchor) {
                const existing = oldAnchor.querySelectorAll('.piece');
                for (let i = 0; i < existing.length; i++) {
                    piecesEl.appendChild(existing[i]); // move node
                }
                // 把 'pieces-layer' 这个 ID 移到投影 0 的 DOM 上
                oldAnchor.id = '';
                // 保留旧锚点作为 fallback 容器但使其不可见
                oldAnchor.style.display = 'none';
            }
            piecesEl.id = 'pieces-layer';
            // 重定向 domCache 的 'pieces-layer' → 投影 0 的 piecesEl
            domCache.set('pieces-layer', piecesEl);
            // 隐藏原始锚点网格（移除 ID 避免冲突）
            const ag = document.getElementById('game-grid');
            if (ag && ag !== gridEl && ag.id === 'game-grid') {
                // 只隐藏“真正的主投影之前那个旧锚点”；若旧锚点已不存在，绝不能把新建的 gridEl 自己隐藏掉
                ag.removeAttribute('id');
                ag.style.display = 'none';
            }
            // 把 domCache 的 'game-grid' 也重定向到投影 0 的 gridEl。
            // 之前它一直指向被隐藏的旧锚点：在线快照 setGridData() 会去重建隐藏旧网格，
            // 投影 0 的格子永不更新，控制范围等按 domCache 挂载的覆盖层也挂到看不见的旧网格上。
            domCache.set('game-grid', gridEl);
        } else {
            // 非主投影：从现有 pieces-layer 同步复制棋子
            this._syncPiecesToProjection(piecesEl, copyIndex);
        }
    }

    /** 将投影 0 中的棋子克隆到指定投影 */
    _syncPiecesToProjection(piecesEl, copyIndex) {
        if (copyIndex === 0) return; // 自身无需同步
        // 源改为投影 0 的 pieces-layer（原 #pieces-layer 已被隐藏）
        const proj0 = this.projections.get(0);
        const sourceLayer = proj0 ? proj0.piecesEl : document.getElementById('pieces-layer');
        if (!sourceLayer) return;
        const anchors = sourceLayer.querySelectorAll('.piece');
        const pieceSize = 26;
        const G = this.game;
        for (let i = 0; i < anchors.length; i++) {
            const src = anchors[i];
            const ghost = src.cloneNode(true);
            ghost.dataset.pieceId = ghost.dataset.pieceId + '_p' + copyIndex;
            // 投影内的 pieces-layer 与主 pieces-layer 同坐标系（root 原点相同）：
            // 直接沿用源元素的 left/top（含多格单位/象兵斜向等特殊覆盖），不再按 dataset.col 重算
            // （旧实现既多 +2 边框补偿，又对床弩/象兵用逻辑锚点列而非视觉左上角，副本会错格）。
            ghost.style.left = src.style.left;
            ghost.style.top = src.style.top;
            // cloneNode 不复制 addEventListener，手动补齐交互
            ghost.addEventListener('mouseenter', () => {
                const r = parseInt(ghost.dataset.row);
                const c = parseInt(ghost.dataset.col);
                const p = G.grid[r]?.[c];
                if (p && !p.isDead) G.showUnitInfoOnHover(p);
            });
            ghost.addEventListener('mouseleave', () => G.hideUnitInfo());
            piecesEl.appendChild(ghost);
        }
    }

    _destroyProjection(copyIndex) {
        // 投影 0 是主交互区（#game-grid / #pieces-layer 与 domCache 锚点都在它上面），任何时候都不能销毁。
        // 相机拖到远离原点（minCopy>0 或 maxCopy<0）时旧逻辑会把它删掉：#pieces-layer 消失、
        // reloadAllPieces 抛错、幽灵副本没棋子可克隆，地图“越拖越坏”。
        if (Number(copyIndex) === 0) return;
        const p = this.projections.get(copyIndex);
        if (p && p.root && p.root.parentNode) p.root.remove();
        this.projections.delete(copyIndex);
    }

    /** 填充单元格（委托给 gridManager 的 _createCellElement 以确保风格一致） */
    _renderCellsInto(gridEl) {
        const gm = this.game.gridManager;
        if (!gm || !gm.CELL_TYPES) return;
        const colorCache = gm._buildColorCache();
        const R = this.game.gridSizeY, C = this.game.gridSizeX;
        const cellTypes = gm.CELL_TYPES;
        const frag = document.createDocumentFragment();
        for (let r = 0; r < R; r++) {
            for (let c = 0; c < C; c++) {
                const cd = this.game.cellData?.[r]?.[c];
                let terrain = 'plains', height = 0;
                if (cd) {
                    terrain = cd.terrainType || 'plains';
                    height = cd.height || 0;
                }
                // 从 CELL_TYPES 查找标准颜色（与 gridManager 的 renderGrid 一致）
                let color = '#1F5A2E';
                for (let i = 0; i < cellTypes.length; i++) {
                    if (cellTypes[i].terrain === terrain && cellTypes[i].height === height) {
                        color = cellTypes[i].color;
                        break;
                    }
                }
                const cell = gm._createCellElement(r, c, terrain, height, color, colorCache);
                frag.appendChild(cell);
            }
        }
        gridEl.appendChild(frag);
    }

    /** 取得/构建当前地图尺寸的网格模板（detached；仅作 clone 源，不挂到页面） */
    _getCellTemplate() {
        const gm = this.game.gridManager;
        const key = this.game.gridSizeX + 'x' + this.game.gridSizeY + ':' + (gm && gm.heightDisplayActive ? 'h1' : 'h0');
        if (this._cellTemplate && this._cellTemplateKey === key) return this._cellTemplate;
        const tpl = document.createElement('div');
        this._renderCellsInto(tpl);
        if (!tpl.firstChild) return null;
        this._cellTemplate = tpl;
        this._cellTemplateKey = key;
        return tpl;
    }

    /** 调整 fog canvas 位置和尺寸以覆盖所有投影 */
    _updateFogSize() {
        if (!this.fogCanvas || this._lastMin === undefined) return;
        const fow = this.game.fogOfWarManager;
        if (!fow) return;

        const totalCopies = this._lastMax - this._lastMin + 1;
        const leftEdge = this._lastMin * this.gridW;
        const newW = this.gridW * totalCopies;
        const newH = this.gridH;

        // 两层迷雾 canvas（第一层不透明地形遮罩 + 第二层半透明单位遮罩）同步 left/尺寸
        if (typeof fow.syncLayerGeometry === 'function') {
            fow.syncLayerGeometry(leftEdge, newW, newH);
        } else {
            this.fogCanvas.style.left = leftEdge + 'px';
            this.fogCanvas.style.width = newW + 'px';
            this.fogCanvas.style.height = newH + 'px';
            if (this.fogCanvas.width !== newW || this.fogCanvas.height !== newH) {
                this.fogCanvas.width = newW;
                this.fogCanvas.height = newH;
            }
            fow._canvasWidth = newW;
            fow._canvasHeight = newH;
        }

        // 重绘迷雾（canvas.width resize 已清空像素缓冲）
        if (this.game.gameActive) {
            fow.renderFog();
        }
    }

    /* ---------- 棋子操作（同步到所有投影） ---------- */

    /** 在所有投影的棋子层中创建棋子元素 */
    addPieceToAllProjections(row, col, player, pieceId, createFn) {
        for (const [copyIndex, p] of this.projections) {
            // 投影 0 已经有原始棋子元素（renderPiece 里 append 到主 pieces-layer），
            // 不再额外 clone 一份 _p0（历史上会在主投影里叠出双份单位 DOM）。
            if (Number(copyIndex) === 0) continue;
            // createFn(piecesEl, copyIndex) → 创建并追加元素
            createFn(p.piecesEl, Number(p.root.dataset.copy));
        }
    }

    /** 从所有投影的棋子层中移除匹配 ID 的棋子（含 _p 后缀副本） */
    removePieceById(pieceId) {
        for (const [, p] of this.projections) {
            const els = p.piecesEl.querySelectorAll('[data-piece-id^="' + pieceId + '_p"]');
            for (let i = 0; i < els.length; i++) els[i].remove();
        }
    }

    /** 从所有投影的棋子层中移除匹配坐标的棋子 */
    removePieceAt(row, col) {
        for (const [, p] of this.projections) {
            const els = p.piecesEl.querySelectorAll('.piece[data-row="' + row + '"][data-col="' + col + '"]');
            for (let i = 0; i < els.length; i++) els[i].remove();
        }
    }

    /** 获取所有投影中匹配坐标的棋子元素 */
    getAllPieceElements(row, col) {
        const out = [];
        for (const [, p] of this.projections) {
            const els = p.piecesEl.querySelectorAll('.piece[data-row="' + row + '"][data-col="' + col + '"]');
            for (let i = 0; i < els.length; i++) out.push(els[i]);
        }
        return out;
    }

    /** 获取所有投影中匹配 ID 的棋子元素 */
    getPieceElementsById(pieceId) {
        const out = [];
        for (const [, p] of this.projections) {
            const el = p.piecesEl.querySelector('[data-piece-id="' + pieceId + '"]');
            if (el) out.push(el);
        }
        return out;
    }

    /** 获取指定 copyIndex 的投影记录，不存在返回 undefined */
    getProjection(copyIndex) {
        return this.projections.get(copyIndex);
    }

    /** 遍历所有投影: fn(root, copyIndex) */
    forEachProjection(fn) {
        for (const [copyIndex, p] of this.projections) {
            fn(p.root, Number(copyIndex));
        }
    }

    /* ---------- 攻击指示器同步（克隆 DOM 元素到各投影的格子） ---------- */

    /** 攻击指示器选择器（与各兵种管理器 / selection_manager 的清理列表保持一致） */
    _indicatorSelectors() {
        return '.attack-indicator,.attack-box,.archer-attack-indicator,.spear-attack,' +
            '.sword-attack,.cavalry-attack-indicator,.crossbowman-attack-indicator,' +
            '.mage-attack-indicator,.healer-attack-indicator,.knight-attack-indicator,' +
            '.elephant-ranged-attack-indicator,.elephant-melee-attack-indicator,' +
            '.strongman-attack-indicator,.thrower-attack-indicator,.ballista-range-cell';
    }

    /** 记录一个“同步产物”，方便下次同步 / 清除选择时精确移除 */
    _trackSyncedIndicator(el) {
        if (!el) return el;
        try { el.dataset.projSynced = '1'; } catch (_) { /* ignore */ }
        if (!Array.isArray(this._syncedIndicators)) this._syncedIndicators = [];
        this._syncedIndicators.push(el);
        return el;
    }

    /**
     * 清掉上一轮 syncAttackIndicators 生成的副本（含主投影中被替换的红框）。
     * 只删“同步产物 / 非主投影里的历史副本”，保留主投影/绝对层的原始指示器作为克隆源。
     */
    _clearSyncedIndicators() {
        const tracked = this._syncedIndicators || [];
        for (let i = 0; i < tracked.length; i++) {
            const el = tracked[i];
            if (el && el.parentNode) el.parentNode.removeChild(el);
        }
        if (Array.isArray(this._syncedIndicators)) this._syncedIndicators.length = 0;
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        // 兜底：带标记但未在数组里的产物（数组丢引用/跨投影残留）也清掉
        try {
            const marked = document.querySelectorAll('[data-proj-synced="1"]');
            for (let i = 0; i < marked.length; i++) {
                if (marked[i].parentNode) marked[i].parentNode.removeChild(marked[i]);
            }
        } catch (_) { /* ignore */ }
        // 兼容旧版本遗留：非主投影里没有标记的副本也一并清除（主投影原始指示器保留供下面克隆）
        const selectors = this._indicatorSelectors();
        for (const [copyIndex, p] of this.projections) {
            if (Number(copyIndex) === 0 || !p || !p.gridEl) continue;
            const els = p.gridEl.querySelectorAll(selectors);
            for (let i = 0; i < els.length; i++) {
                if (els[i].parentNode) els[i].parentNode.removeChild(els[i]);
            }
        }
    }

    /** 将攻击指示器统一为标准 attack-indicator 画法，同步到所有投影（幂等，不累积副本） */
    syncAttackIndicators() {
        const selectors = this._indicatorSelectors();
        // 先清上一轮同步产物：否则旧副本会被当成新源反复克隆（每轮 ×(投影数) 指数膨胀，
        // 且移动后旧位置的范围永远不消失）。清完剩下的才是管理器画出的“源”指示器。
        this._clearSyncedIndicators();
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        const els = document.querySelectorAll(selectors);
        if (els.length === 0) return;

        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            // 防御：非主投影里的元素只可能是历史副本，不能再当源
            const hostProj = el.closest ? el.closest('.map-projection') : null;
            if (hostProj && hostProj.dataset && hostProj.dataset.copy !== undefined
                && String(hostProj.dataset.copy) !== '0') continue;
            const cell = el.closest ? el.closest('.cell') : null;
            let row, col;
            if (cell) {
                row = parseInt(cell.dataset.row);
                col = parseInt(cell.dataset.col);
            } else if (el.dataset.row !== undefined && el.dataset.col !== undefined) {
                row = parseInt(el.dataset.row);
                col = parseInt(el.dataset.col);
            } else {
                continue;
            }

            // 收集颜色信息（用于统一画法）
            const cs = (typeof getComputedStyle === 'function') ? getComputedStyle(el) : {};
            const bgColor = cs.backgroundColor || 'rgba(255,0,0,0.15)';
            const borderColor = cs.borderTopColor || 'rgba(255,0,0,0.8)';
            // 只有真正的粗框 attack-box / spear-attack 需要换画法；thrower 已是标准 attack-indicator，
            // 且它保留 thrower-attack-indicator 类（clearThrowerAttackRange 按该类清理，不能改名丢掉）。
            const isRedBox = el.classList.contains('attack-box')
                || el.classList.contains('spear-attack');

            for (const [copyIdx, p] of this.projections) {
                const projCell = p.gridEl.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
                if (!projCell) continue;

                if (isRedBox) {
                    // 红色攻击框（attack-box、thrower、spearman）→
                    // 不用原始 DOM（3px border + 60×60 畸变），
                    // 全部改用标准 attack-indicator 画法，只继承颜色
                    if (Number(copyIdx) === 0) {
                        // 主投影：把原始红框“就地改造”成标准 attack-indicator 并移进对应格，保留为源（不标记）。
                        // 这样重复 sync 时它只是普通的 attack-indicator，不会再生成一份；管理器 clear 时仍能
                        // 通过自己 tracked 的原始引用把它移除（红框不会被丢成永远残留的旧范围）。
                        el.className = 'attack-indicator';
                        el.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;pointer-events:none;z-index:5';
                        el.style.backgroundColor = bgColor;
                        el.style.borderColor = borderColor;
                        el.style.borderWidth = '2px';
                        el.style.borderStyle = 'solid';
                        el.dataset.row = row;
                        el.dataset.col = col;
                        if (el.parentNode !== projCell) projCell.appendChild(el);
                    } else {
                        const fresh = document.createElement('div');
                        fresh.className = 'attack-indicator';
                        fresh.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;pointer-events:none;z-index:5';
                        fresh.style.backgroundColor = bgColor;
                        fresh.style.borderColor = borderColor;
                        fresh.style.borderWidth = '2px';
                        fresh.style.borderStyle = 'solid';
                        projCell.appendChild(fresh);
                        this._trackSyncedIndicator(fresh);
                    }
                } else {
                    // 标准指示器（已在 .cell 内，样式适配）→ 直接克隆
                    if (Number(copyIdx) === 0) continue;
                    const dupe = el.cloneNode(true);
                    // 克隆源可能带旧的同步标记（防御），统一重打标记
                    try { dupe.dataset.projSynced = '1'; } catch (_) { /* ignore */ }
                    projCell.appendChild(dupe);
                    this._trackSyncedIndicator(dupe);
                }
            }
        }
    }

    /** 从所有投影的细胞中移除攻击指示器 */
    removeProjectionIndicators() {
        const selectors = this._indicatorSelectors();
        this._clearSyncedIndicators();
        for (const [, p] of this.projections) {
            if (!p || !p.gridEl) continue;
            const els = p.gridEl.querySelectorAll(selectors);
            for (let i = 0; i < els.length; i++) {
                if (els[i].parentNode) els[i].parentNode.removeChild(els[i]);
            }
        }
    }

    /** 创建投影 0（主交互区），取代隐藏的原始锚点。应在游戏初始化最后调用。 */
    createPrimaryProjection() {
        if (this.projections.has(0)) return; // 已创建
        const anchorGrid = document.getElementById('game-grid');
        if (!anchorGrid) return;
        this._createProjection(0);
    }

    /** 清除所有投影 */
    clearAll() {
        for (const [c] of this.projections) this._destroyProjection(c);
        this.projections.clear();
    }
}

window.MapProjectionManager = MapProjectionManager;
