// 鼠标事件处理器
class MouseHandler {
    constructor(game) {
        this.game = game;
        this.boundHandleDocumentClick = this.handleDocumentClick.bind(this);
        this.boundHandleCellClick = this.handleCellClick.bind(this);
        this.boundHandleMouseDown = this.handleMouseDown.bind(this);
        this.boundHandleMouseMoveGlobal = this.handleMouseMoveGlobal.bind(this);
        this.boundHandleMouseUp = this.handleMouseUp.bind(this);
        
        // 框选相关属性
        this.isSelecting = false;
        this.isDragging = false;        // true: 鼠标真正拖动过（移动>5px）；false: 仅点击未拖动
        this.selectionStart = { x: 0, y: 0 };
        this.selectionEnd = { x: 0, y: 0 };
        this.selectionBox = null;
        // 一次拖框手势只发一次 batch:select（拖动过程中静默更新高亮/指示器）
        this._pendingBatchSelectSound = false;
        
        // 记录最后的鼠标事件
        this.lastMouseEvent = null;
        
        this.initMouseEvents();
    }

    initMouseEvents() {
        document.addEventListener('click', this.boundHandleDocumentClick);
        
        // 添加框选相关的事件监听器
        const gameContainer = document.querySelector('.game-container');
        if (gameContainer) {
            gameContainer.addEventListener('mousedown', this.boundHandleMouseDown);
        }
        
        // 鼠标移动（框选 + 坐标显示）统一由 handleMouseMoveGlobal 处理：
        // 原先还额外绑了一个 handleMouseMove，导致每次移动重复做两遍坐标换算
        document.addEventListener('mousemove', this.boundHandleMouseMoveGlobal);
        document.addEventListener('mouseup', this.boundHandleMouseUp);
    }
    
    // 处理文档点击事件，区分单元格点击和其他点击
    handleDocumentClick(e) {
        // Ctrl/⌘ 拖图松手后浏览器仍会派发 click：不能把它当成点格子/切选中
        if (this.game.mapWindowManager && typeof this.game.mapWindowManager.shouldSuppressClick === 'function'
            && this.game.mapWindowManager.shouldSuppressClick(e)) {
            return;
        }
        // 检查是否正在框选（避免在框选结束时清除选择）
        if (this.isSelecting) {
            return; // 如果正在框选，不处理点击事件
        }

        // 检查是否刚完成框选（避免干扰框选逻辑）
        if (this.game.justDidBoxSelection) {
            return; // 刚完成框选，不处理点击事件
        }

        // 检查是否在建筑模式（放置单位或建筑）
        const buildingMode = this.game.buildingManager ? this.game.buildingManager.buildingMode : false;
        if (this.game.buildingManager && buildingMode) {
            // 检查是否点击了部署面板中的按钮
            if (e.target.closest('.deploy-unit-button') || e.target.closest('.building-button')) {
                // 点击的是建筑/部署按钮，不阻止，让按钮的点击事件处理
            } else {
                return; // 在建筑模式下，不处理点击事件，让 buildingClickListener 处理
            }
        }

        // 检查是否点击了格子或单位
        const cell = e.target.closest('.cell');
        const pieceEl = e.target.closest('.piece');

        // 优先处理piece点击
        if (pieceEl) {
            const row = parseInt(pieceEl.dataset.row);
            const col = parseInt(pieceEl.dataset.col);
            e.stopPropagation();
            this.boundHandleCellClick(row, col, pieceEl);
        } else if (cell) {
            const row = parseInt(cell.dataset.row);
            const col = parseInt(cell.dataset.col);
            this.boundHandleCellClick(row, col);
        } else if (!e.target.closest('.cell') && !e.target.closest('.piece') && !e.target.closest('.game-board')) {
            this.game.selectionManager.clearSelection();
        }
    }

    handleCellClick(row, col, pieceElement = null) {
        if (this.game.isPreparationPhase) {
            return;
        }

        // 战争迷雾：雾内格子不可点击/选中（之前只有视觉遮罩，DOM 和格子仍可被点）
        const fog = this.game.fogOfWarManager;
        if (fog && fog.fogEnabled && fog.canvas && typeof fog.isCellVisible === 'function' &&
            !fog.isCellVisible(row, col)) {
            return;
        }

        if (this.game.isOnlineMode && this.game.playerManager.currentPlayerId !== this.game.onlinePlayerId) {
            this.game.displayManager.showMessage('现在是对手的回合');
            return;
        }

        // 检查是否刚完成框选（避免干扰框选逻辑）
        if (this.game.justDidBoxSelection) {
            return; // 刚完成框选，不处理点击事件
        }

        // 如果游戏结束则不处理点击
        if (this.game.gameEnded) return;

        let piece = this.game.grid[row][col];
        
        // 兜底：网格中无单位但 DOM 元素仍存在（死亡渐隐动画期间），
        // 尝试通过 data-piece-id 从 unitRegistry/pieces 中查找
        if (!piece && pieceElement) {
            const pieceId = pieceElement.dataset.pieceId;
            if (pieceId) {
                const registry = this.game.unitRegistry;
                piece = registry
                    ? registry.getById(pieceId)
                    : (this.game.pieces || []).find(p => p.id === pieceId);
                if (piece && piece.isDead) piece = null;
            }
        }
        
        // 首先检查是否在卡牌使用状态
        if (this.game.cardManager && this.game.cardManager.usingCard) {
            if (this.game.cardManager.usingCard.type === 'map') {
                this.game.cardManager.handleMapClick(row, col);
                return;
            }
            // 单位卡：由 CardManager 统一判归属/目标（非法目标给出角落提示并保持选目标态）
            this.game.cardManager.handlePieceClick(piece, row, col);
            return;
        }

        // 3.0 城墙/箭塔/军旗占位对象不是可选中单位：按空格处理（不进入选中/敌方查看）
        if (piece && piece.isStructure) piece = null;

        // 如果点击的是己方单位，选中它
        if (piece && piece.player === this.game.playerManager.currentPlayerId) {
            this.game.selectionManager.selectPiece(row, col, piece.id);
        } 
        // 如果点击的是敌方单位
        else if (piece) {
            // 选中敌方单位
            this.game.selectionManager.selectPiece(row, col, piece.id);
            
            // 显示敌方单位点击反馈
            if (this.game.mapWindowManager) {
                this.game.mapWindowManager.showEnemyClickFeedback(row, col);
            }
        } 
        // 如果点击的是空白格子，清除所有选中状态
        else {
            const base = this.game.structureManager.getLocationBase(row, col);
            if (base && base.player === this.game.playerManager.currentPlayerId) {
                this.game.selectedBase = base;
                this.game.selectionManager.clearSelection();
                this.showBaseSelectionFeedback(base);
            } else {
                this.game.selectedBase = null;
                this.game.selectionManager.clearSelection();
            }
        }
    }
    
    getUnitManagerName(unitType) {
        return UNIT_TYPE_TO_MANAGER[unitType] || null;
    }
    
    showBaseSelectionFeedback(base) {
        const baseHighlight = document.getElementById(`base-highlight-player${base.player}`);
        if (baseHighlight) {
            baseHighlight.classList.add('selected');
            setTimeout(() => {
                baseHighlight.classList.remove('selected');
            }, 300);
        }
    }

    // 处理鼠标按下事件（用于框选）
    handleMouseDown(e) {
        // 只有在游戏区域且没有使用卡牌、医疗模式，并且没有按Ctrl键时才允许框选
        if (this.game.cardManager.usingCard || e.ctrlKey) {
            // 如果按下了Ctrl键，让地图拖动处理，不进行框选
            return;
        }

        this.isSelecting = true;
        this.isDragging = false;
        this._pendingBatchSelectSound = false;

        // 获取地图容器相对于视口的位置
        const gameContainer = document.querySelector('.game-container');
        const containerRect = gameContainer.getBoundingClientRect();

        // 计算相对于地图容器的坐标
        this.selectionStart = { 
            x: e.clientX - containerRect.left, 
            y: e.clientY - containerRect.top 
        };
        // 拖动阈值必须用同一坐标系（clientX/Y）比较；旧实现拿 clientX 减容器相对坐标，
        // 只要容器不在视口最左（left>5），真实点击的轻微抖动也会被误判成框选。
        this.selectionStartClient = { x: e.clientX, y: e.clientY };
        this.selectionEnd = { 
            x: e.clientX - containerRect.left, 
            y: e.clientY - containerRect.top 
        };

        // 创建框选可视化元素
        this.createSelectionBox();

        // 阻止默认行为
        e.preventDefault();
        e.stopPropagation();
    }
    
    // 处理全局鼠标移动事件（用于框选）
    handleMouseMoveGlobal(e) {
        // 框选拖动时也持续记录最新指针位置，供弓/弩多选定向与床弩瞄准复用。
        this.lastMouseEvent = e;
        if (this.isSelecting) {
            // 标记为真实拖动（移动超过 5px 才算拖选）
            if (!this.isDragging) {
                const startClient = this.selectionStartClient || {
                    x: this.selectionStart.x + (document.querySelector('.game-container')?.getBoundingClientRect().left || 0),
                    y: this.selectionStart.y + (document.querySelector('.game-container')?.getBoundingClientRect().top || 0)
                };
                const dx = e.clientX - startClient.x;
                const dy = e.clientY - startClient.y;
                if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
                    this.isDragging = true;
                }
            }
            // 更新框选
            this.updateSelection(e);
        } else {
            // 通过地图窗口管理器处理鼠标移动（坐标显示）
            if (this.game.mapWindowManager) {
                this.game.mapWindowManager.handleMouseMove(e);
            }
        }
    }
    
    // 处理全局鼠标释放事件（用于框选）
    handleMouseUp(e) {
        if (this.isSelecting) {
            if (this.isDragging) {
                // 真实拖动框选 → 结束选择，标记为"刚完成框选"
                const finalPieces = (this.game.selectedPieces || []).slice();
                this.endSelection();
                this.updateSelectedUnitsAttackIndicators();
                if (finalPieces.length > 0 && this._pendingBatchSelectSound) {
                    eventBus.emit('batch:select', { pieces: finalPieces });
                }
                this._pendingBatchSelectSound = false;
                this.game.justDidBoxSelection = true;
                setTimeout(() => {
                    this.game.justDidBoxSelection = false;
                }, 100);
            } else {
                // 仅点击未拖动 → 不是框选，留给 click 事件处理
                this.isSelecting = false;
                if (this.selectionBox) {
                    this.selectionBox.remove();
                    this.selectionBox = null;
                }
            }
        }
    }

    // 更新框选
    updateSelection(e) {
        if (!this.isSelecting) return;

        // 获取地图容器相对于视口的位置
        const gameContainer = document.querySelector('.game-container');
        const containerRect = gameContainer.getBoundingClientRect();

        // 计算相对于地图容器的坐标
        this.selectionEnd = { 
            x: e.clientX - containerRect.left, 
            y: e.clientY - containerRect.top 
        };

        this.updateSelectionBox();

        // 更新选中的单位
        this.updateSelectedPieces();
    }

    // 结束框选
    endSelection() {
        if (!this.isSelecting) return;

        this.isSelecting = false;

        // 移除框选可视化元素
        if (this.selectionBox) {
            this.selectionBox.remove();
            this.selectionBox = null;
        }

        // 如果没有选中任何单位，清除选择
        if (!this.game.selectedPieces || this.game.selectedPieces.length === 0) {
            this.game.selectionManager.clearSelection();
        }
    }

    // 创建框选可视化元素
    createSelectionBox() {
        if (this.selectionBox) {
            this.selectionBox.remove();
            this.selectionBox = null;
        }
        
        this.selectionBox = document.createElement('div');
        this.selectionBox.className = 'selection-box';
        this.selectionBox.style.position = 'absolute';
        this.selectionBox.style.border = '2px solid #ffd700';
        this.selectionBox.style.backgroundColor = 'rgba(255, 215, 0, 0.1)';
        this.selectionBox.style.pointerEvents = 'none';
        this.selectionBox.style.zIndex = '20';
        
        const left = Math.min(this.selectionStart.x, this.selectionEnd.x);
        const top = Math.min(this.selectionStart.y, this.selectionEnd.y);
        const width = Math.abs(this.selectionEnd.x - this.selectionStart.x);
        const height = Math.abs(this.selectionEnd.y - this.selectionStart.y);
        
        this.selectionBox.style.left = left + 'px';
        this.selectionBox.style.top = top + 'px';
        this.selectionBox.style.width = width + 'px';
        this.selectionBox.style.height = height + 'px';

        // 添加到地图容器中
        document.querySelector('.game-container').appendChild(this.selectionBox);
    }

    // 更新框选可视化元素
    updateSelectionBox() {
        if (!this.selectionBox) return;

        const left = Math.min(this.selectionStart.x, this.selectionEnd.x);
        const top = Math.min(this.selectionStart.y, this.selectionEnd.y);
        const width = Math.abs(this.selectionEnd.x - this.selectionStart.x);
        const height = Math.abs(this.selectionEnd.y - this.selectionStart.y);

        this.selectionBox.style.left = left + 'px';
        this.selectionBox.style.top = top + 'px';
        this.selectionBox.style.width = width + 'px';
        this.selectionBox.style.height = height + 'px';
    }

    // 更新选中的单位
    updateSelectedPieces() {
        // 计算框选区域的范围（已经相对于地图容器）
        const startX = Math.min(this.selectionStart.x, this.selectionEnd.x);
        const startY = Math.min(this.selectionStart.y, this.selectionEnd.y);
        const endX = Math.max(this.selectionStart.x, this.selectionEnd.x);
        const endY = Math.max(this.selectionStart.y, this.selectionEnd.y);

        // 临时存储当前框选到的单位
        const newSelectedPieces = [];

        // 遍历所有单位，检查是否在框选区域内
        const addedPieceIds = new Set();
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const piece = this.game.grid[row][col];
                if (piece && piece.player === this.game.playerManager.currentPlayerId) {
                    if (addedPieceIds.has(piece.id)) {
                        continue;
                    }
                    
                    // 滑动地图下同一棋子会同时存在于主投影与多个环绕副本的 .pieces-layer 中。
                    // 只取 querySelector 的第一个命中在相机平移后可能是离屏副本（主投影/另一副本在视口内），
                    // 导致 getBoundingClientRect 与框选区域不相交而永远选不中；这里对每个候选元素做相交检测，
                    // 主投影元素优先，任一副本与框选区域相交即视为选中该单位。
                    const hasValidSelection = (endX - startX) > 5 && (endY - startY) > 5;
                    if (!hasValidSelection) continue;
                    const gameContainer = document.querySelector('.game-container');
                    const containerRect = gameContainer.getBoundingClientRect();
                    const candidates = [];
                    const primaryEl = (typeof this.game.getPieceElement === 'function')
                        ? this.game.getPieceElement(row, col) : null;
                    if (primaryEl) candidates.push(primaryEl);
                    const allEls = document.querySelectorAll(`.pieces-layer .piece[data-row="${row}"][data-col="${col}"]:not(.ghost-piece)`);
                    for (let i = 0; i < allEls.length; i++) {
                        if (!candidates.includes(allEls[i])) candidates.push(allEls[i]);
                    }
                    let isOverlapping = false;
                    for (const pieceElement of candidates) {
                        const pieceRect = pieceElement.getBoundingClientRect();
                        if (pieceRect.width === 0 || pieceRect.height === 0) continue;
                        const pieceLeft = pieceRect.left - containerRect.left;
                        const pieceTop = pieceRect.top - containerRect.top;
                        const pieceRight = pieceRect.right - containerRect.left;
                        const pieceBottom = pieceRect.bottom - containerRect.top;
                        if (!(pieceRight < startX || pieceLeft > endX ||
                              pieceBottom < startY || pieceTop > endY)) {
                            isOverlapping = true;
                            break;
                        }
                    }
                    if (isOverlapping) {
                        newSelectedPieces.push(piece);
                        addedPieceIds.add(piece.id);
                    }
                }
            }
        }

        // 拖动中集合可能每帧变化：高亮/指示器实时更新，但不每帧触发 batch:select 音效。
        // 只有抬起鼠标完成一次框选手势时，handleMouseUp 才广播一次 unit_select。
        this._pendingBatchSelectSound = newSelectedPieces.length > 0;
        const prev = this.game.selectedPieces || [];
        const same = !this.game.selectedPiece && prev.length === newSelectedPieces.length &&
            prev.every((p, i) => p && p === newSelectedPieces[i]);
        // 空集合仍按旧约定通知选择管理器清一次；非空且集合未变时无需每帧重建高亮。
        if (!same || newSelectedPieces.length === 0) {
            this.clearSelectionEffect();
            this.game.selectionManager.batchSelect(newSelectedPieces, { silent: true });
        }
    }

    // 添加选择效果
    addSelectionEffect(piece) {
        this.createSelectionEffect(piece.row, piece.col);
    }
    
    // selectPiece 已移至 selection_manager.js
    
    updateSelectedUnitsAttackIndicators() {
        this.game.selectionManager.updateAttackIndicators();
    }
    
    // clearSelection 已移至 selection_manager.js
    
    clearSelectionEffect() {
        // 清除所有 pieces-layer 中的选中框 + 方向箭头（含投影）
        document.querySelectorAll('.pieces-layer .piece .piece-selection').forEach(el => el.remove());
        document.querySelectorAll('.pieces-layer .piece .direction-arrow').forEach(el => el.style.display = 'none');
        document.querySelectorAll('.piece.selected').forEach(el => el.classList.remove('selected'));
    }
    
    createSelectionEffect(row, col) {
        const piece = this.game.grid[row][col];
        if (!piece) return;
        
        const occupiedCells = piece.occupiedCells && piece.occupiedCells.length > 1 
            ? piece.occupiedCells 
            : [{ row, col }];
        
        for (const cell of occupiedCells) {
            // 滚筒地图：对所有投影（含本体层）中的棋子应用选中效果
            const pieces = document.querySelectorAll(`.pieces-layer .piece[data-row="${cell.row}"][data-col="${cell.col}"]`);
            for (const pieceElement of pieces) {
                if (!pieceElement.querySelector('.piece-selection')) {
                    const sel = document.createElement('div');
                    sel.className = 'piece-selection';
                    if (pieceElement.classList.contains('large-unit')) sel.classList.add('large-unit');
                    pieceElement.appendChild(sel);
                }
                // 多格单位（象兵）DOM 元素按占用格最小行列定位，data-row/col 是视觉左上角，
                // 不一定等于锚点 (piece.row,piece.col)（如朝左时 data-col = 锚点列-1）。
                // 方向箭头应挂到实际命中的棋子元素上，而不是要求“命中格 === 锚点”。
                const direction = piece.direction || 'right';
                this.game.directionArrowManager.showDirectionArrow(pieceElement, direction);
            }
        }
    }
    
    cancelSelection() {
        // 卡牌选目标/飞行中：统一委托 CardManager（只清 UI 状态，手牌/AP 不变；不删牌不返还）
        if (this.game.cardManager && (this.game.cardManager.usingCard || this.game.cardManager._cardInFlight)) {
            this.game.cardManager.cancelSelection();
            return;
        }
        if (this.game.selectedPiece) {
            this.game.selectedPiece = null;
            this.clearSelectionEffect();
        }
    }
    
    showDamageEffect(row, col, damage = null, options = {}) {
        const normCol = this.game.scrollingMap && this.game.ncol ? this.game.ncol(col) : col;
        const piece = this.game.grid[row] && this.game.grid[row][normCol];
        // 优先用 map/window 提供的棋子元素；找不到时退回投影层查询（滚筒地图）
        let pieceElement = piece && this.game.getPieceElement
            ? this.game.getPieceElement(piece.row, piece.col)
            : null;
        if (!pieceElement && piece) {
            const pieces = document.querySelectorAll(`.pieces-layer .piece[data-row="${piece.row}"][data-col="${piece.col}"]`);
            pieceElement = pieces[0] || null;
        }

        // 没有棋子 DOM（建筑格 / 已销毁单位 / 未渲染）也要把伤害数字显示出来 ——
        // 历史 bug：这里直接 return，导致攻击基地/营地时完全没有伤害反馈
        if (!pieceElement) {
            if (damage !== null && damage > 0 && options.showNumber !== false) {
                this.showDamageNumber(row, col, damage);
            }
            return null;
        }

        const animationId = `damage-${this.game.animationCounter++}`;
        
        // ★ 动画元素仍挂到 pieceElement（利用已有的 position:relative），
        //    但提前标记让 death 回调延迟清 grid，确保动画播完
        const damageAnimation = document.createElement('div');
        damageAnimation.className = 'damage-animation';
        pieceElement.appendChild(damageAnimation);
        
        const impactWave = document.createElement('div');
        impactWave.className = 'impact-wave';
        pieceElement.appendChild(impactWave);
        
        const hitSpark = document.createElement('div');
        hitSpark.className = 'hit-spark';
        pieceElement.appendChild(hitSpark);
        
        this.game.activeAnimations.set(animationId, [damageAnimation, impactWave, hitSpark]);
        
        pieceElement.classList.add('piece-hit');
        setTimeout(() => {
            pieceElement.classList.remove('piece-hit');
        }, 400);
        
        // 保持单位元素的震动效果
        pieceElement.style.animation = 'shake 0.4s cubic-bezier(0.25, 0.46, 0.45, 0.94)';
        setTimeout(() => {
            pieceElement.style.animation = '';
        }, 400);
        
        // 伤害数字只在这里画一次；调用方不要再额外调用 showDamageNumber
        if (options.showNumber !== false && damage !== null && damage > 0) {
            this.showDamageNumber(row, col, damage);
        }
        
        setTimeout(() => {
            if (damageAnimation.parentNode) damageAnimation.parentNode.removeChild(damageAnimation);
            if (impactWave.parentNode) impactWave.parentNode.removeChild(impactWave);
            if (hitSpark.parentNode) hitSpark.parentNode.removeChild(hitSpark);
            this.game.activeAnimations.delete(animationId);
        }, 500);
        
        return animationId;
    }
    
    /**
     * 显示伤害/治疗数字（唯一入口）
     *
     * 历史遗留问题（本次修复）：
     *  1. 文本一律 `-${dmg}` → 传入 `盾-4` / `-2护甲` 这类带语义的字符串会变成 `-盾-4` / `--2护甲`
     *  2. 治疗（isTempHealth=true + 绿色）显示成 `-8`，且营火/训练营治疗传的是负数 → `--3`
     *  3. 同一次命中经常被画两遍（特效内部画一次、调用方再画一次）
     *
     * @param {number} row 目标格行
     * @param {number} col 目标格列
     * @param {number|string} value 数字（伤害为正数）或已带语义的文本
     * @param {boolean|{kind?:'damage'|'temp'|'heal'|'block', color?:string}} [isTempHealth]
     *        兼容旧签名：true = 临时生命（蓝色）；也可传 {kind} 精确指定
     * @param {string} [color] 覆盖颜色
     * @returns {HTMLElement|null}
     */
    showDamageNumber(row, col, value, isTempHealth = false, color = null) {
        // 滚筒地图：列坐标可能落在环外，取格子前先归一化
        const normCol = this.game.scrollingMap && this.game.ncol ? this.game.ncol(col) : col;
        const cellElement = this.game.getCellElement(row, normCol);
        if (!cellElement) return null;

        let kind = 'damage';
        let customColor = color;
        if (isTempHealth === true) {
            kind = 'temp';
        } else if (isTempHealth && typeof isTempHealth === 'object') {
            kind = isTempHealth.kind || 'damage';
            if (!customColor && isTempHealth.color) customColor = isTempHealth.color;
        }

        const label = this.formatDamageLabel(value, kind);
        if (!label) return null;

        // 同一格 150ms 内同文案视为同一次命中的重复绘制，吞掉
        const key = `${row},${col}|${label}`;
        const now = Date.now();
        if (!this._recentDamageNumbers) this._recentDamageNumbers = new Map();
        const last = this._recentDamageNumbers.get(key);
        if (last !== undefined && now - last < 150) return null;
        this._recentDamageNumbers.set(key, now);
        if (this._recentDamageNumbers.size > 200) this._recentDamageNumbers.clear();

        const damageElement = document.createElement('div');
        // CSS 里普通伤害用 .normal（红色）、临时生命用 .temp（青色），这里保持兼容
        const cssKind = kind === 'damage' ? 'normal' : kind;
        damageElement.className = `damage-number ${cssKind}`;
        damageElement.textContent = label;

        if (kind === 'heal' && !customColor) customColor = '#4ade80';
        if (kind === 'block' && !customColor) customColor = '#9ca3af';
        if (customColor) {
            damageElement.style.setProperty('color', customColor, 'important');
        }

        cellElement.appendChild(damageElement);

        setTimeout(() => {
            if (damageElement.parentNode) {
                damageElement.parentNode.removeChild(damageElement);
            }
        }, 1200);
        return damageElement;
    }

    /** 统一数字文案：字符串原样；治疗 `+N`；伤害 `.N`；0 显示 `0` */
    formatDamageLabel(value, kind = 'damage') {
        if (value === null || value === undefined) return '';
        if (typeof value === 'string') return value;
        if (typeof value !== 'number' || !Number.isFinite(value)) return '';
        if (kind === 'heal') return `+${Math.abs(value)}`;
        if (value === 0) return '0';
        return `-${Math.abs(value)}`;
    }
    
    showDamageNumberForPiece(piece, damage, isTempHealth = false, color = null) {
        if (!piece) return null;
        // 统一走 showDamageNumber，避免两套格式化逻辑（字符串/治疗/颜色）
        return this.showDamageNumber(piece.row, piece.col, damage, isTempHealth, color);
    }
    
    destroy() {
        document.removeEventListener('click', this.boundHandleDocumentClick);
        document.removeEventListener('mousemove', this.boundHandleMouseMoveGlobal);
        document.removeEventListener('mouseup', this.boundHandleMouseUp);
        
        const gameContainer = document.querySelector('.game-container');
        if (gameContainer) {
            gameContainer.removeEventListener('mousedown', this.boundHandleMouseDown);
        }
    }
}

// 导出鼠标处理器类
if (typeof module !== 'undefined' && module.exports) {
    module.exports = MouseHandler;
} else {
    // 在浏览器环境中，将类添加到全局作用域
    window.MouseHandler = MouseHandler;
}
