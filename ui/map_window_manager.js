class MapWindowManager {
    constructor(game) {
        this.game = game;
        
        // 地图拖动和缩放系统
        this.mapTransform = { x: 0, y: 0, scale: 1 };
        this.isDragging = false;
        this.dragMoved = false;
        this._suppressClickUntil = 0;
        this.lastMouseX = 0;
        this.lastMouseY = 0;
        /** 拖拽/缩放期间用 rAF 合并 transform 写入（鼠标事件频率可远高于刷新率） */
        this._transformRaf = null;
        this._mapContainerEl = null;
        this._flushTransform = this._flushTransform.bind(this);
        
        this.initializeMapDragZoom();
    }
    
    // 初始化地图拖拽和缩放功能
    initializeMapDragZoom() {
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer) return;

        // 鼠标按下事件（开始拖拽）
        mapContainer.addEventListener('mousedown', (e) => {
            if (e.button === 0 && e.ctrlKey) { // 左键 + Ctrl键
                this.isDragging = true;
                this.dragMoved = false;
                this.lastMouseX = e.clientX;
                this.lastMouseY = e.clientY;
                mapContainer.classList.add('dragging');
            }
        });

        // 鼠标移动事件（持续拖拽）
        document.addEventListener('mousemove', (e) => {
            if (!this.isDragging) return;

            const deltaX = e.clientX - this.lastMouseX;
            const deltaY = e.clientY - this.lastMouseY;

            this.mapTransform.x += deltaX;
            this.mapTransform.y += deltaY;
            if (deltaX !== 0 || deltaY !== 0) this.dragMoved = true;

            // 只更新数据 + 预约一帧，避免每个 mousemove（可 200+Hz）都写 transform
            this._scheduleTransform();

            this.lastMouseX = e.clientX;
            this.lastMouseY = e.clientY;
        });

        // 鼠标释放事件（结束拖拽）
        document.addEventListener('mouseup', () => {
            if (this.isDragging) {
                // 落点这一帧的位移必须生效（不能丢掉最后一段鼠标增量）
                if (this._transformRaf != null) {
                    cancelAnimationFrame(this._transformRaf);
                    this._transformRaf = null;
                    this._flushTransform();
                }
                const moved = this.dragMoved;
                this.isDragging = false;
                this.dragMoved = false;
                mapContainer.classList.remove('dragging');
                // 浏览器在 mouseup 之后仍会合成 click（拖图也常落在同一格）。
                // 记一个短时抑制窗口：拖图/ Ctrl 点击后的 click 不应被当成“点击格子放兵”。
                // 浏览器合成 click 紧跟 mouseup（同帧/数毫秒）；只抑制紧接着的这一个短窗口，
                // 正常玩家松手后再点地放子不应被长期吞掉。
                if (moved) this._suppressClickUntil = Date.now() + 150;
            }
        });

        // 鼠标滚轮事件（缩放）
        mapContainer.addEventListener('wheel', (e) => {
            e.preventDefault();

            const rect = mapContainer.getBoundingClientRect();
            const mouseX = e.clientX - rect.left;
            const mouseY = e.clientY - rect.top;

            const wheel = e.deltaY > 0 ? -1 : 1;
            const zoomIntensity = 0.1;
            const zoom = Math.exp(wheel * zoomIntensity);

            // 缩放时保持鼠标位置不变
            this.mapTransform.x -= (mouseX - this.mapTransform.x) * (zoom - 1);
            this.mapTransform.y -= (mouseY - this.mapTransform.y) * (zoom - 1);
            this.mapTransform.scale *= zoom;

            // 限制缩放范围
            this.mapTransform.scale = Math.max(0.5, Math.min(3, this.mapTransform.scale));

            this.updateMapTransform();
        }, { passive: false }); // 明确指定passive为false，因为我们需要调用preventDefault
    }

    /** 拖图/按住 Ctrl 后的合成 click 是否需要被棋盘点击逻辑忽略 */
    shouldSuppressClick(e) {
        if (e && (e.ctrlKey || e.metaKey)) return true;
        if (this.isDragging) return true;
        return Date.now() < this._suppressClickUntil;
    }
    
    // 更新地图变换（滚筒模式：自由滚动 + 投影管理）
    updateMapTransform() {
        // 外部主动调用（重置视图/镜头定位）走同步路径，保证调用方立即读到新 transform
        if (this._transformRaf != null) {
            cancelAnimationFrame(this._transformRaf);
            this._transformRaf = null;
        }
        this._flushTransform();
    }

    /** 拖拽热路径：合并到下一帧统一写 transform + 同步投影 */
    _scheduleTransform() {
        if (this._transformRaf != null) return;
        this._transformRaf = requestAnimationFrame(() => {
            this._transformRaf = null;
            this._flushTransform();
        });
    }

    _flushTransform() {
        const mapContainer = (this._mapContainerEl && this._mapContainerEl.isConnected)
            ? this._mapContainerEl
            : (this._mapContainerEl = document.getElementById('map-container'));
        if (mapContainer) {
            // 用 2D translate（与旧版一致）：实测 translate3d/will-change 会把 7000+ 格子的整张地图
            // 提升为巨型合成层，软件合成/低端 GPU 上反而更慢；2D transform 让 Chromium 复用网格缓存。
            mapContainer.style.transform = `translate(${this.mapTransform.x}px, ${this.mapTransform.y}px) scale(${this.mapTransform.scale})`;
        }
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.updateProjections();
        }
    }
    
    // 重置视图
    resetView() {
        this.mapTransform.x = 0;
        this.mapTransform.y = 0;
        this.mapTransform.scale = 1;
        this.updateMapTransform();
    }

    /**
     * 把镜头对准某玩家的大营/半场（在线 P2 开局不再停在左半边 P1 基地）。
     * 通过 mapTransform 更新，保证后续拖拽/缩放与镜头位置一致；结果限制在地图范围内避免大片留白。
     */
    centerOnPlayerBase(player, point = null) {
        try {
            const g = this.game;
            if (!g || !g.structureManager) return false;
            const gameContainer = document.getElementById('game-container');
            const mapContainer = document.getElementById('map-container');
            if (!gameContainer || !mapContainer) return false;
            const cellTotal = 32; // 30px + 2px gap，与 centerMapOnPlayerBase 一致
            const gridW = (g.gridSizeX || 50) * cellTotal;
            const gridH = (g.gridSizeY || 30) * cellTotal;
            const scale = this.mapTransform.scale || 1;
            const viewW = gameContainer.clientWidth || gameContainer.offsetWidth || window.innerWidth || 800;
            const viewH = gameContainer.clientHeight || gameContainer.offsetHeight || window.innerHeight || 600;
            const pid = Number(player) === 2 ? 2 : 1;
            const base = g.structureManager.getBase ? g.structureManager.getBase(pid) : null;
            let centerX, centerY;
            if (point && Number.isFinite(point.col) && Number.isFinite(point.row)) {
                centerX = (point.col + 0.5) * cellTotal;
                centerY = (point.row + 0.5) * cellTotal;
            } else if (base && Number.isFinite(Number(base.centerCol)) && Number.isFinite(Number(base.centerRow))) {
                centerX = (Number(base.centerCol) + 0.5) * cellTotal;
                centerY = (Number(base.centerRow) + 0.5) * cellTotal;
            } else {
                // 没有大营数据（部分自定义地图）：P1 看左半场中心，P2 看右半场中心
                centerX = gridW * (pid === 2 ? 0.75 : 0.25);
                // 公共 BUG av68：无大营的自定义地图若强制垂直居中，32×32（1024 高）在 500~700 高视口
                // 会把顶部行滚出容器（实测 y=-188，最后 archer 在 row2 完全不可见，玩家误以为 AI 全灭）。
                // 地图比视口高时保持顶对齐（y=0），让所有行至少可从顶部看到/滚动到；比视口矮时才居中。
                centerY = Math.min(gridH * 0.5, (viewH * 0.5) / scale);
            }
            let x = viewW / 2 - centerX * scale;
            let y = viewH / 2 - centerY * scale;
            // 限制不滚出地图外（地图比视口小时贴左/上）
            const minX = Math.min(0, viewW - gridW * scale);
            const minY = Math.min(0, viewH - gridH * scale);
            if (!point || !g.scrollingMap) x = Math.max(minX, Math.min(0, x));
            y = Math.max(minY, Math.min(0, y));
            this.setMapTransform({ x: Math.round(x), y: Math.round(y), scale });
            return true;
        } catch (err) {
            console.warn('[Camera] 对准己方基地失败:', err.message);
            return false;
        }
    }
    
    // 获取地图变换状态
    getMapTransform() {
        return { ...this.mapTransform };
    }
    
    // 设置地图变换状态
    setMapTransform(transform) {
        this.mapTransform = { ...transform };
        this.updateMapTransform();
    }
    
    // 创建模态窗口
    createModalWindow(title, content, onConfirm, onCancel) {
        // 创建模态窗口（使用与主界面相同的风格）
        const modal = document.createElement('div');
        modal.className = 'controls-overlay active';
        
        // 创建选择窗口内容（使用与控制说明相同的样式）
        const selectionWindow = document.createElement('div');
        selectionWindow.className = 'controls-content';
        
        selectionWindow.innerHTML = `
            <button type="button" class="controls-close" aria-label="关闭">×</button>
            <h2>${title}</h2>
            ${content}
            <p class="close-hint">按 ESC / F1 或右上角 × 关闭</p>
        `;
        
        modal.appendChild(selectionWindow);
        document.body.appendChild(modal);
        const modalCloseBtn = selectionWindow.querySelector('.controls-close');
        if (modalCloseBtn) {
            modalCloseBtn.addEventListener('click', () => {
                this.closeModalWindow(modal);
                if (onCancel) onCancel();
            });
        }
        
        // 添加关闭事件监听器（ESC键和Windows徽标键）
        const closeHandler = (e) => {
            if (e.key === 'Escape' || e.key === 'Meta') {
                this.closeModalWindow(modal);
                document.removeEventListener('keydown', closeHandler);
                if (onCancel) onCancel();
            }
        };
        document.addEventListener('keydown', closeHandler);
        
        return modal;
    }
    
    // 关闭模态窗口
    closeModalWindow(modal) {
        if (modal && modal.parentNode) {
            modal.parentNode.removeChild(modal);
        }
        this.game.trainingWindowOpen = false;
    }
    
    // 显示调试单位自定义窗口
    showDebugUnitCustomization(piece) {
        const modal = document.createElement('div');
        // 调试单位自定义：右侧浮层（非居中、不铺满、不挡地图），仅调试码路径触发
        modal.style.cssText = 'position:fixed;top:86px;right:16px;bottom:16px;left:auto;width:min(400px,calc(100vw - 32px));height:auto;background:transparent;display:flex;justify-content:flex-end;align-items:flex-start;z-index:10020;pointer-events:none;';
        
        const customizationDiv = document.createElement('div');
        customizationDiv.style.backgroundColor = '#333';
        customizationDiv.style.color = 'white';
        customizationDiv.style.padding = '22px';
        customizationDiv.style.borderRadius = '10px';
        customizationDiv.style.textAlign = 'left';
        customizationDiv.style.width = '100%';
        customizationDiv.style.maxHeight = '100%';
        customizationDiv.style.overflowY = 'auto';
        customizationDiv.style.boxSizing = 'border-box';
        customizationDiv.style.minWidth = '0';
        customizationDiv.style.pointerEvents = 'auto';
        customizationDiv.style.boxShadow = '0 4px 8px rgba(0,0,0,0.3)';
        
        customizationDiv.innerHTML = `
            <h3 style="color: #ff6b6b; margin-bottom: 20px;">调试模式 - 单位自定义</h3>
            <div style="margin: 15px 0; text-align: left;">
                <label style="display: block; margin-bottom: 5px;">生命值 (当前: ${piece.health}):</label>
                <input type="number" id="debug-health" value="${piece.health}" style="width: 100%; padding: 8px; border: 1px solid #555; background: #222; color: white; border-radius: 4px;">
            </div>
            <div style="margin: 15px 0; text-align: left;">
                <label style="display: block; margin-bottom: 5px;">攻击力 (当前: ${piece.attackPower}):</label>
                <input type="number" id="debug-attack" value="${piece.attackPower}" style="width: 100%; padding: 8px; border: 1px solid #555; background: #222; color: white; border-radius: 4px;">
            </div>
            <div style="margin: 15px 0; text-align: left;">
                <label style="display: block; margin-bottom: 5px;">移动速度 (当前: ${piece.moveSpeed}):</label>
                <input type="number" id="debug-move" value="${piece.moveSpeed}" style="width: 100%; padding: 8px; border: 1px solid #555; background: #222; color: white; border-radius: 4px;">
            </div>
            <div style="margin: 15px 0; text-align: left;">
                <label style="display: block; margin-bottom: 5px;">单位类型:</label>
                <select id="debug-type" style="width: 100%; padding: 8px; border: 1px solid #555; background: #222; color: white; border-radius: 4px;">
                    <option value="civilian" ${piece.type === 'civilian' ? 'selected' : ''}>民夫</option>
                    <option value="strong_civilian" ${piece.type === 'strong_civilian' ? 'selected' : ''}>健壮民夫</option>
                    <option value="swift_civilian" ${piece.type === 'swift_civilian' ? 'selected' : ''}>迅捷民夫</option>
                </select>
            </div>
            <div style="margin-top: 25px;">
                <button id="debug-apply" style="margin: 5px; padding: 10px 20px; background: #28a745; color: white; border: none; border-radius: 5px; cursor: pointer;">应用修改</button>
                <button id="debug-cancel" style="margin: 5px; padding: 10px 20px; background: #6c757d; color: white; border: none; border-radius: 5px; cursor: pointer;">取消</button>
            </div>
        `;
        
        modal.appendChild(customizationDiv);
        document.body.appendChild(modal);
        
        // 添加事件监听器
        document.getElementById('debug-apply').addEventListener('click', () => {
            this.applyDebugCustomization(piece);
            document.body.removeChild(modal);
        });
        
        document.getElementById('debug-cancel').addEventListener('click', () => {
            document.body.removeChild(modal);
        });
        
        // 点击模态背景关闭
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                document.body.removeChild(modal);
            }
        });
    }
    
    // 应用调试自定义设置
    applyDebugCustomization(piece) {
        const health = parseInt(document.getElementById('debug-health').value) || piece.health;
        const attack = parseInt(document.getElementById('debug-attack').value) || piece.attackPower;
        const moveSpeed = parseInt(document.getElementById('debug-move').value) || piece.moveSpeed;
        const type = document.getElementById('debug-type').value;
        
        // 应用修改
        piece.health = Math.max(1, health);
        piece.attackPower = Math.max(1, attack);
        piece.moveSpeed = Math.max(1, moveSpeed);
        piece.type = type;
        
        // 更新显示
        this.game.updatePieceDisplay(piece);
        
        alert(`单位属性已修改！\n生命值: ${piece.health}\n攻击力: ${piece.attackPower}\n移动速度: ${piece.moveSpeed}\n类型: ${type === 'civilian' ? '民夫' : type === 'strong_civilian' ? '健壮民夫' : '迅捷民夫'}`);
    }
    
    // 处理鼠标移动（显示坐标）
    handleMouseMove(e) {
        // 拖拽中不更新坐标显示：既无必要，也避免额外 getComputedStyle 强制样式计算
        if (this.isDragging) return;
        // 获取鼠标在游戏容器中的相对位置
        const gameContainer = document.querySelector('.game-container');
        if (!gameContainer) return;
        
        const rect = gameContainer.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        
        // 检查鼠标是否在游戏容器内
        if (mouseX >= 0 && mouseX <= rect.width && mouseY >= 0 && mouseY <= rect.height) {
            // 直接读自身维护的 mapTransform（与 transform 写入同源），
            // 避免每次 mousemove 都 getComputedStyle → 强制样式重算
            const scale = this.mapTransform.scale || 1;
            const translateX = this.mapTransform.x || 0;
            const translateY = this.mapTransform.y || 0;
            
            // 计算在网格中的坐标
            const cellSize = 30; // 每个格子30px（调整为新 grid size）
            const gap = 2; // 格子间距1px（调整为新 gap size）
            
            const gridX = (mouseX - translateX) / scale;
            const gridY = (mouseY - translateY) / scale;
            
            let col = Math.floor(gridX / (cellSize + gap));
            const row = Math.floor(gridY / (cellSize + gap));
            
            // 滚筒地图：将副本列的坐标包装到真实列
            const W = this.game.gridSizeX;
            if (this.game.scrollingMap) {
                col = ((col % W) + W) % W;
            }
            
            // 检查坐标是否在有效范围内
            if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < W) {
                // 更新坐标显示
                this.updateCoordinateDisplay(row, col);
            } else {
                // 鼠标在游戏容器内但不在网格上
                this.updateCoordinateDisplay(-1, -1);
            }
        } else {
            // 鼠标不在游戏容器内
            this.updateCoordinateDisplay(-1, -1);
        }
    }
    
    // 更新坐标显示
    updateCoordinateDisplay(row, col) {
        const coordinatesElement = document.getElementById('mouse-coordinates');
        if (coordinatesElement) {
            if (row >= 0 && col >= 0) {
                coordinatesElement.textContent = `(${row}, ${col})`;
            } else {
                coordinatesElement.textContent = `(-, -)`;
            }
        }
    }
    
    // 切换控制说明屏幕
    toggleControlsOverlay() {
        const overlay = document.getElementById('controls-overlay');
        if (overlay) {
            overlay.classList.toggle('active');
        }
    }
    
    // 显示敌方单位点击反馈
    showEnemyClickFeedback(row, col) {
        const cell = this.game.getCellElement(row, col);
        if (cell) {
            // 创建点击反馈效果
            const feedback = document.createElement('div');
            feedback.className = 'enemy-click-feedback';
            feedback.textContent = '!';
            
            cell.appendChild(feedback);
            
            // 0.6秒后移除反馈元素
            setTimeout(() => {
                if (feedback.parentNode) {
                    feedback.parentNode.removeChild(feedback);
                }
            }, 600);
        }
    }
}

window.MapWindowManager = MapWindowManager;
