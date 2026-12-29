class DisplayManager {
    constructor(game) {
        this.game = game;
        this.persistentDisplayPiece = null;
        // 当前单位信息/状态面板正在显示的单位（选中/悬停/常驻）；状态变化时据此即时刷新面板
        this._displayedPiece = null;
        
        this.setupSelectionListeners();
    }
    
    setupSelectionListeners() {
        eventBus.on('piece:select', ({ piece, row, col }) => {
            if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
                this.persistentDisplayPiece = null;
                this.hideUnitInfo();
            } else {
                this.persistentDisplayPiece = { piece, row, col };
                this.updateUnitInfo(piece);
            }
        });
        
        eventBus.on('selection:clear', () => {
            this.persistentDisplayPiece = null;
            this.hideUnitInfo();
        });
        
        eventBus.on('piece:deselect', () => {
            this.persistentDisplayPiece = null;
            this.hideUnitInfo();
        });
        
        eventBus.on('batch:select', () => {
            this.persistentDisplayPiece = null;
            this.hideUnitInfo();
        });
        
        eventBus.on('piece:death', ({ piece, row, col }) => {
            if (this.persistentDisplayPiece && 
                this.persistentDisplayPiece.row === row && 
                this.persistentDisplayPiece.col === col) {
                this.persistentDisplayPiece = null;
                this.hideUnitInfo();
            }
        });
    }
    
    clearPersistentDisplay() {
        this.persistentDisplayPiece = null;
    }
    
    updatePersistentDisplay() {
        if (this.persistentDisplayPiece) {
            const { row, col, piece } = this.persistentDisplayPiece;
            if (piece && piece.row !== undefined && piece.col !== undefined && !piece.isDead) {
                this.persistentDisplayPiece.row = piece.row;
                this.persistentDisplayPiece.col = piece.col;
                this.updateUnitInfo(piece);
            } else {
                const gridPiece = this.game.grid[row]?.[col];
                if (gridPiece && !gridPiece.isDead) {
                    this.updateUnitInfo(gridPiece);
                    this.persistentDisplayPiece.piece = gridPiece;
                } else {
                    this.persistentDisplayPiece = null;
                    this.hideUnitInfo();
                }
            }
        }
    }

    updateGameInfo() {
        const game = this.game;
        const pm = game.playerManager;
        const dc = domCache;

        let player1Count = 0;
        let player2Count = 0;

        const pieces = game.unitRegistry ? game.unitRegistry.getAll() : game.pieces;
        for (let i = 0, len = pieces.length; i < len; i++) {
            const p = pieces[i];
            if (p && !p.isDead) {
                if (p.player === 1) player1Count++;
                else if (p.player === 2) player2Count++;
            }
        }

        dc.get('player1-count').textContent = player1Count;
        dc.get('player2-count').textContent = player2Count;

        if (pm && typeof pm.getActionPointsDisplay === 'function') {
            dc.get('player1-action-points').textContent = pm.getActionPointsDisplay(1);
            dc.get('player2-action-points').textContent = pm.getActionPointsDisplay(2);
        } else if (pm) {
            dc.get('player1-action-points').textContent = Math.floor(pm.getActionPoints(1));
            dc.get('player2-action-points').textContent = Math.floor(pm.getActionPoints(2));
        }

        dc.get('player1-gold').textContent = pm.getGold(1);
        dc.get('player2-gold').textContent = pm.getGold(2);

        dc.get('player1-training-points').textContent = pm.getTrainingPoints(1);
        dc.get('player2-training-points').textContent = pm.getTrainingPoints(2);

        for (const playerId of [1, 2]) {
            const player = pm.players[playerId];
            const restStatusElement = dc.get(`player${playerId}-rest-status`);
            const restTurnsElement = dc.get(`player${playerId}-rest-turns`);

            if (restStatusElement && restTurnsElement) {
                if (player && player.restAndRecoverTurns > 0) {
                    restStatusElement.style.display = 'flex';
                    restTurnsElement.textContent = player.restAndRecoverTurns;
                } else {
                    restStatusElement.style.display = 'none';
                }
            }
        }

        const batchMoveHint = dc.get('batch-move-hint');
        if (batchMoveHint) {
            batchMoveHint.style.display = 'none';
        }

        this.updateCardPoolDebugInfo();

        return { player1Count, player2Count };
    }
    
    updateCardPoolDebugInfo() {
        // 调试面板元素 #card-pool-count 在 HTML 中并不存在，原先每次刷新都在做无效 DOM 查询
        const cardPoolElement = domCache.get('card-pool-count');
        if (cardPoolElement && this.game.cardManager) {
            cardPoolElement.textContent = this.game.cardManager.cardPool.length;
        }
    }
    
    showMessage(text) {
        // 失败/被拒提示进入 BUG 快照，方便回看“玩家尝试失败的操作”
        try {
            if (this.game && typeof this.game.recordFailedOperation === 'function' &&
                /失败|不能|无法|不足|非法|拒绝|不可|只能|已满|没有可|不在|请先/.test(String(text || ''))) {
                this.game.recordFailedOperation('LOCAL_MESSAGE', { message: String(text || '') });
            }
        } catch (_) { /* ignore */ }
        // 2026-12-19：提示条改为左下角小卡片（可点 × 关闭，自动消失），不再居中遮挡棋盘。
        const messageElement = domCache.get('message') || document.getElementById('message');
        if (messageElement) {
            messageElement.textContent = text;
            messageElement.classList.add('show');
            const wrap = document.getElementById('message-wrap');
            if (wrap) wrap.classList.add('show');
            const closeBtn = document.getElementById('message-close');
            if (closeBtn) closeBtn.style.display = 'flex';
            if (this._messageTimer) clearTimeout(this._messageTimer);
            this._messageTimer = setTimeout(() => this.hideMessage(), 4500);
        }
    }

    hideMessage() {
        if (this._messageTimer) { clearTimeout(this._messageTimer); this._messageTimer = null; }
        const messageElement = domCache.get('message') || document.getElementById('message');
        if (messageElement) messageElement.classList.remove('show');
        const wrap = document.getElementById('message-wrap');
        if (wrap) wrap.classList.remove('show');
        const closeBtn = document.getElementById('message-close');
        if (closeBtn) closeBtn.style.display = 'none';
    }

    showVictoryScreen(text) {
        const existingOverlay = document.querySelector('.victory-overlay');
        if (existingOverlay) existingOverlay.remove();

        const overlay = document.createElement('div');
        overlay.className = 'victory-overlay';
        overlay.innerHTML = `
            <div class="victory-content">
                <button type="button" class="victory-close" aria-label="关闭并返回主菜单" title="关闭并返回主菜单">×</button>
                <div class="victory-title">${text}</div>
                <div class="victory-timer">5秒后将自动返回主菜单</div>
            </div>
        `;
        document.body.appendChild(overlay);
        const closeBtn = overlay.querySelector('.victory-close');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => {
                try {
                    if (this.game && this.game._endGameReturnTimer) {
                        clearTimeout(this.game._endGameReturnTimer);
                        this.game._endGameReturnTimer = null;
                    }
                    if (this.game && this.game._victoryReturnTimer) {
                        clearTimeout(this.game._victoryReturnTimer);
                        this.game._victoryReturnTimer = null;
                    }
                } catch (_) { /* ignore */ }
                overlay.remove();
                try {
                    if (typeof window !== 'undefined' && window.location && window.navigator &&
                        window.navigator.userAgent !== 'warpiece-authoritative') {
                        window.location.href = 'start.html';
                    }
                } catch (_) { /* ignore */ }
            });
        }
    }
    
    endGame(winner) {
        this.game.gameActive = false;
        this.showMessage(`玩家${winner}胜利！`);
    }
    
    updateAttackBoxVisibility() {
        const attackBoxes = document.querySelectorAll('.attack-box');
        attackBoxes.forEach(box => {
            const player = box.dataset.player;
            if (player) {
                if (player === this.game.playerManager.currentPlayerId.toString()) {
                    box.classList.remove('hidden');
                } else {
                    box.classList.add('hidden');
                }
            }
        });
    }
    
    showUnitInfoOnHover(piece) {
        // 直接调用updateUnitInfo方法来显示单位信息
        this.updateUnitInfo(piece);
    }
    
    updateUnitInfo(piece) {
        if (!piece) {
            this.hideUnitInfo();
            return;
        }
        this._displayedPiece = piece;
        
        const dc = domCache;
        const unitName = dc.get('unit-name');
        const unitType = dc.get('unit-type');
        const unitHealth = dc.get('unit-health');
        const unitMoveSpeed = dc.get('unit-move-speed');
        const unitAttack = dc.get('unit-attack');
        const unitArmor = dc.get('unit-armor');
        const unitArmorDurability = dc.get('unit-armor-durability');
        const unitFormation = dc.get('unit-formation');
        const unitProficiency = dc.get('unit-proficiency');
        
        if (unitName) unitName.textContent = piece.name || 'Unit';
        
        // 名称统一取自 data/units.json（UNIT_DATA），不再在 UI 里维护一份对照表
        const typeDisplayName = (window.UNIT_DATA && window.UNIT_DATA[piece.type] && window.UNIT_DATA[piece.type].name)
            || (piece.getDisplayName ? piece.getDisplayName() : piece.type);
        if (unitType) unitType.textContent = typeDisplayName;
        
        if (unitHealth) {
            const maxHealth = piece.getMaxHealth ? piece.getMaxHealth() : piece.health;
            let healthText = `${piece.health}/${maxHealth}`;
            
            if (piece.tempHealth > 0) {
                healthText += `+${piece.tempHealth}`;
            }
            
            if (piece.type === 'shield_bearer' && piece.shieldMode === 'erected' && piece.shield) {
                healthText += ` [盾:${piece.shield.health}]`;
            }
            
            unitHealth.textContent = healthText;
        }
        
        if (unitMoveSpeed) unitMoveSpeed.textContent = piece.moveSpeed || 2;
        
        if (unitAttack) {
            let attackPower = piece.attackPower || 1;
            unitAttack.textContent = attackPower;
        }
        
        if (piece.armor && piece.armor.durability > 0) {
            if (unitArmor) unitArmor.textContent = piece.armor.value;
            if (unitArmorDurability) unitArmorDurability.textContent = piece.armor.durability;
        } else if (piece.armor && piece.armor.durability === 0) {
            if (unitArmor) unitArmor.textContent = `${piece.armor.value} (破损)`;
            if (unitArmorDurability) unitArmorDurability.textContent = '0';
        } else {
            if (unitArmor) unitArmor.textContent = '0';
            if (unitArmorDurability) unitArmorDurability.textContent = '0';
        }
        
        if (unitFormation) {
            const formationInfo = this.game.formationManager.getFormationDisplayInfo(piece);
            unitFormation.textContent = formationInfo;
        }
        
        if (unitProficiency) unitProficiency.textContent = piece.proficiency;
        
        this.updateStatusDisplay(piece);
        
        const unitInfoSection = document.querySelector('.unit-info-section');
        if (unitInfoSection) {
            unitInfoSection.classList.add('active');
        }
    }
    
    updateStatusDisplay(piece) {
        const statusContainer = domCache.get('status-container');
        if (!statusContainer) return;
        
        const statusInfo = this.game.statusManager.getStatusDisplayInfo(piece).slice();
        const present = this.game.persistentEffectManager;
        if (present && typeof present.isDuelBound === 'function' && present.isDuelBound(piece)) {
            statusInfo.unshift({ type: 'duel', name: '斗将', value: null });
        }
        
        if (statusInfo.length === 0) {
            statusContainer.innerHTML = '<div class="status-empty">无状态</div>';
            return;
        }
        
        statusContainer.innerHTML = '';
        
        const statusConfig = {
            'duel': { name: '斗将', effect: '仅参与斗将的双方可互相造成/承受伤害；其他单位的攻击无效。每回合未移动的绑定单位受未战之罚，期满将传至中线两侧并解除。' },
            'flexible_attack': { name: '灵活攻击', effect: '允许在次方向攻击' },
            'flexible_shot': { name: '灵活射击', effect: '取消固定攻击范围，改为沿瞄准方向命中射线覆盖格内最近的目标' },
            'magic_attack': { name: '魔法攻击', effect: '造成的伤害无视护甲' },
            'armor_break': { name: '碎甲', effect: '每次攻击多扣敌方x点护甲耐久' },
            'armor_penetration': { name: '破甲', effect: '免除敌方x点护甲值的效果' },
            'stunned': { name: '眩晕', effect: '本回合不能攻击和移动，并在回合结束后使该状态点数-1' },
            'impact': { name: '冲击', effect: '攻击敌方时使得敌方后退x格' },
            'impact_resistance': { name: '冲击抗性', effect: '受到的击退距离减少2格' },
            'poisoned': { name: '中毒', effect: '每回合失去1点生命值，无视护甲' },
            'burning': { name: '灼烧', effect: '每回合失去2点生命值，无视护甲，回合结束后状态数值-1' },
            'arrogant': { name: '傲慢', effect: '不可以攻击伤害比本单位低的单位（点数标记型）' },
            'jealous': { name: '嫉妒', effect: '不能对价格高于你的单位造成伤害（1训练点折算2金币计算，所有成本均考虑在内）（点数标记型）' },
            'greedy': { name: '贪婪', effect: '一次攻击相当于两次伤害减半的攻击（点数标记型）' },
            'gluttonous': { name: '暴食', effect: '每击杀1个单位，本单位生命值+2，但只有在本单位的生命值低于上限的一半才能造成伤害（点数标记型）' },
            'lustful': { name: '色欲', effect: '不能杀死敌单位，至少使得敌单位剩下1点生命（点数标记型）' },
            'lazy': { name: '懒惰', effect: '不能对速度高于你的单位造成伤害（点数标记型）' },
            'angry': { name: '愤怒', effect: '如果本次攻击无法击杀敌单位，则本次攻击的伤害作废（点数标记型）' },
            'cowardly': { name: '胆怯', effect: '不可以攻击伤害比本单位高的单位（点数标记型）' },
            'resistant': { name: '抗性', effect: '抵消x点负面状态的效果，同时作为魔法攻击的护甲值（点数有效型）' },
            'curse': { name: '诅咒', effect: '过渡状态，如果没有被抵消，则会随机变为某种负面状态，点数不变' },
            'synchronized': { name: '同调', effect: '拥有该状态的所有单位中，只有第一个移动的单位消耗行动点（点数为标识，不随回合减少）' },
            'fire_attack': { name: '火焰攻击', effect: '攻击时给敌方施加灼烧状态，每次攻击后点数-1' }
        };

        statusInfo.forEach(status => {
            const config = statusConfig[status.type] || { name: status.name, effect: '未知效果' };
            const statusItem = document.createElement('div');
            statusItem.className = `status-item ${status.type}`;

            const statusName = document.createElement('div');
            statusName.className = 'status-name';
            statusName.textContent = config.name;
            
            const statusEffect = document.createElement('div');
            statusEffect.className = 'status-effect';
            statusEffect.textContent = config.effect;
            
            statusItem.appendChild(statusName);
            statusItem.appendChild(statusEffect);
            
            const statusDuration = document.createElement('div');
            statusDuration.className = 'status-duration';
            
            if (status.value !== null && status.value !== undefined) {
                statusDuration.textContent = `点数: ${status.value}`;
                statusItem.appendChild(statusDuration);
            }
            
            statusContainer.appendChild(statusItem);
        });
    }
    
    hideStatusDisplay() {
        const statusContainer = domCache.get('status-container');
        if (statusContainer) {
            statusContainer.innerHTML = '<div class="status-empty">无状态</div>';
        }
    }
    
    hideUnitInfo() {
        if (this.persistentDisplayPiece) {
            const { piece } = this.persistentDisplayPiece;
            if (piece && !piece.isDead) {
                this.updateUnitInfo(piece);
                return;
            }
        }
        this._displayedPiece = null;
        
        const dc = domCache;
        const ids = ['unit-name', 'unit-type', 'unit-health', 'unit-move-speed',
                     'unit-attack', 'unit-armor', 'unit-armor-durability',
                     'unit-formation', 'unit-proficiency'];
        for (let i = 0; i < ids.length; i++) {
            const el = dc.get(ids[i]);
            if (el) el.textContent = '-';
        }
        
        this.hideStatusDisplay();
        
        const unitInfoSection = document.querySelector('.unit-info-section');
        if (unitInfoSection) {
            unitInfoSection.classList.remove('active');
        }
    }

    /**
     * 状态变化（诅咒/中毒/眩晕等施加、转化或移除）后的面板即时刷新：
     * 仅当该单位正在单位信息/状态面板中显示时才重绘，不改变选中/悬停关系，也不会把
     * 其他单位的曝光出来。修复「扎小人命中当前选中的长矛兵后，单位状态仍停在无状态」。
     * @param {Object} piece - 状态发生变化的单位
     */
    refreshStatusForPiece(piece) {
        if (!piece || piece.isDead) return;
        const persistent = this.persistentDisplayPiece && this.persistentDisplayPiece.piece;
        if (piece !== this._displayedPiece && piece !== persistent) return;
        this.updateUnitInfo(piece);
    }

    /** 刷新当前面板单位的状态/信息（无显示单位时无操作） */
    refreshDisplayedUnit() {
        const persistent = this.persistentDisplayPiece && this.persistentDisplayPiece.piece;
        const piece = persistent || this._displayedPiece;
        if (piece && !piece.isDead) this.updateUnitInfo(piece);
    }
    
    updateHealthBar(pieceElement, piece) {
        this.game.healthBarController.updateUnitHealthBar(pieceElement, piece);
    }

    // ════════════════════════════════════════════
    //  棋子渲染（从 game.js 迁移）
    // ════════════════════════════════════════════

    renderPiece(row, col, player, pieceId) {
        const piecesLayer = domCache.get('pieces-layer');
        const piece = this.game.grid[row][col];
        // 3.0 军旗/城墙/箭塔占位对象不是单位：不要用 UnitRenderer 默认单位图渲染
        if (piece && piece.isStructure) return;

        const existingElement = piecesLayer.querySelector(`[data-piece-id="${pieceId}"]`);
        if (existingElement && piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            return;
        }

        const pieceElement = document.createElement('div');
        pieceElement.className = `piece player${player}`;
        pieceElement.dataset.pieceId = pieceId;

        const fogVisible = piece ? this.isPieceFogVisible(piece) : true;

        // 3.0 修复：迷雾隐藏单位也始终构建子节点（只加 fog-hidden 隐藏）；
        // 否则排兵布阵阶段敌方半区单位首次创建时就是“空壳”，之后关雾/开雾/滚动副本都不恢复。
        if (piece) {
            this.game.overlayManager.applyPieceOverlay(pieceElement, piece, player);

            if (piece.armor && piece.armor.durability > 0 &&
                (piece.type === 'civilian' || piece.type === 'strong_civilian' ||
                 piece.type === 'swift_civilian' || piece.type === 'thrower_civilian')) {
                pieceElement.classList.add('armored');
            }
        }

        let visualRow = row;
        let visualCol = col;
        let logicalRow = row;
        let logicalCol = col;
        if (piece && piece.type === 'elephant_warrior' && piece.occupiedCells) {
            visualRow = Math.min(...piece.occupiedCells.map(c => c.row));
            visualCol = Math.min(...piece.occupiedCells.map(c => c.col));
            logicalRow = visualRow;
            logicalCol = visualCol;
        } else if (piece && piece.type === 'ballista' && piece.occupiedCells && piece.occupiedCells.length > 1) {
            // 床弩的锚点/逻辑位置就是 3×3 的中心格；DOM 左上角画在最小格，
            // 但 data-row/data-col 记录中心格，点击/查找/动画都按中心格解析，避免“坐标漂移”。
            visualRow = Math.min(...piece.occupiedCells.map(c => c.row));
            visualCol = Math.min(...piece.occupiedCells.map(c => c.col));
            logicalRow = row;
            logicalCol = col;
        }
        pieceElement.dataset.row = logicalRow;
        pieceElement.dataset.col = logicalCol;

        pieceElement.style.position = 'absolute';
        this.updatePiecePosition(pieceElement, visualRow, visualCol, logicalRow, logicalCol);

        // 事件绑定
        pieceElement.addEventListener('click', (e) => {
            e.stopPropagation();
            const r = parseInt(pieceElement.dataset.row);
            const c = parseInt(pieceElement.dataset.col);
            const p = this.game.grid[r][c];
            if (p && !p.isDead) this.game.handlePieceClick(p, r, c);
        });
        pieceElement.addEventListener('mouseenter', (e) => {
            const r = parseInt(pieceElement.dataset.row);
            const c = parseInt(pieceElement.dataset.col);
            const p = this.game.grid[r][c];
            if (p && !p.isDead) this.showUnitInfoOnHover(p);
        });
        pieceElement.addEventListener('mouseleave', () => this.hideUnitInfo());

        if (piece && fogVisible) this.game.healthBarController.updateUnitHealthBar(pieceElement, piece);

        if (piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            pieceElement.classList.add('large-unit');
        }

        // 床弩头部自己会旋转瞄准，不再额外画红色方向箭头
        if (!piece || piece.type !== 'ballista') {
            const arrowElement = document.createElement('div');
            arrowElement.className = 'direction-arrow';
            arrowElement.style.display = 'none';
            pieceElement.appendChild(arrowElement);
        }

        piecesLayer.appendChild(pieceElement);

        if (piece && piece.type === 'elephant_warrior' && this.game.elephantWarriorManager) {
            this.game.elephantWarriorManager.updateDirectionVisual(piece);
        }

        // 迷雾内单位只保留轻量位置标记：不渲染精灵/血条，等视野打开再重建完整 DOM
        this._applyFogToPieceElement(pieceElement, piece);

        // 滚筒地图：同步到所有投影
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.addPieceToAllProjections(row, col, player, pieceId, (piecesEl, copyIndex) => {
                const ghostId = pieceId + '_p' + copyIndex;
                const old = piecesEl.querySelector(`[data-piece-id="${ghostId}"]`);
                if (old) old.remove();
                const ghost = pieceElement.cloneNode(true);
                ghost.dataset.pieceId = ghostId;
                ghost.classList.remove('selected', 'piece-hit');
                const sel = ghost.querySelector('.piece-selection');
                if (sel) sel.remove();
                ghost.addEventListener('mouseenter', () => {
                    const r = parseInt(ghost.dataset.row);
                    const c = parseInt(ghost.dataset.col);
                    const p = this.game.grid[r]?.[c];
                    if (p && !p.isDead) this.showUnitInfoOnHover(p);
                });
                ghost.addEventListener('mouseleave', () => this.hideUnitInfo());
                piecesEl.appendChild(ghost);
            });
        }
    }

    /**
     * 迷雾可见性：当前单位是否在己方视野内。
     * 多格单位任一格可见即认为可见（避免象兵/床弩一半在雾里被整只隐藏）。
     */
    isPieceFogVisible(piece) {
        // 滚动地图的多份投影也会统一按当前视野隐藏（见 applyFogVisibility / revealPieceFromFog）
        const fog = this.game.fogOfWarManager;
        if (!fog || !fog.fogEnabled || !fog.canvas) return true;
        if (typeof fog.isCellVisible !== 'function') return true;
        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            return piece.occupiedCells.some(c => fog.isCellVisible(c.row, c.col));
        }
        return fog.isCellVisible(piece.row, piece.col);
    }

    /**
     * 隐藏单位：只加 fog-hidden（display:none），保留子节点。
     * 保留子节点的原因：滚动联通模式各投影副本是 cloneNode 出来的，若有朝一日视野重新打开，
     * 直接移除 class 即可恢复主投影与全部副本（无需重建 DOM，也不会出现副本空壳）。
     */
    hidePieceForFog(pieceElement) {
        if (!pieceElement || pieceElement.classList.contains('fog-hidden')) return;
        pieceElement.classList.add('fog-hidden');
        pieceElement.style.display = 'none';
    }

    /** 收集某单位在主投影 + 全部滚筒投影副本中的 DOM 元素 */
    _getPieceElementsForFog(piece) {
        const out = [];
        if (!piece || !piece.id) return out;
        const layers = [];
        const primary = domCache.get('pieces-layer');
        if (primary) layers.push(primary);
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.forEachProjection((root, copyIndex) => {
                const p = this.game.projectionManager.getProjection(copyIndex);
                const layer = p && p.piecesEl;
                if (layer && layer !== primary) layers.push(layer);
            });
        }
        for (let li = 0; li < layers.length; li++) {
            const layer = layers[li];
            const copy = layer.dataset && layer.dataset.copy !== undefined && layer.dataset.copy !== ''
                ? String(layer.dataset.copy) : '0';
            const id = copy === '0' ? piece.id : (piece.id + '_p' + copy);
            const el = layer.querySelector(`[data-piece-id="${id}"]`);
            if (el) out.push(el);
        }
        return out;
    }

    /** 点亮单位：主投影与全部投影副本同时移除雾隐藏 */
    revealPieceFromFog(piece) {
        if (!piece || !piece.id) return;
        const els = this._getPieceElementsForFog(piece);
        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            if (!el.classList.contains('fog-hidden')) continue;
            el.classList.remove('fog-hidden');
            el.style.display = '';
        }
    }

    /** 当前棋子是否需要隐藏（用于 renderPiece 新建后立即处理） */
    _applyFogToPieceElement(pieceElement, piece) {
        if (!pieceElement || !piece) return;
        if (!this.isPieceFogVisible(piece)) this.hidePieceForFog(pieceElement);
    }

    /**
     * 迷雾变化后统一刷新棋子可见性：雾外完整渲染，雾内只留位置标记。
     * 滚动联通模式：主投影 + 每个投影副本一视同仁（按当前视野隐藏/恢复）。
     */
    applyFogVisibility() {
        const primary = domCache.get('pieces-layer');
        if (!primary) return;
        const fog = this.game.fogOfWarManager;
        const showAll = !fog || !fog.fogEnabled || !fog.canvas;
        const game = this.game;

        // 只遍历实际存在的 .piece 元素（主投影 + 投影副本），按副本规则反推基础 pieceId。
        const layers = [primary];
        if (game.scrollingMap && game.projectionManager) {
            game.projectionManager.forEachProjection((root, copyIndex) => {
                const p = game.projectionManager.getProjection(copyIndex);
                if (p && p.piecesEl && p.piecesEl !== primary) layers.push(p.piecesEl);
            });
        }

        const pieceById = new Map();
        const registry = game.unitRegistry;
        if (registry && typeof registry.getAll === 'function') {
            const units = registry.getAll() || [];
            for (let i = 0; i < units.length; i++) {
                const p = units[i];
                if (p && p.id && !p.isDead) pieceById.set(p.id, p);
            }
        }
        if (pieceById.size === 0 && Array.isArray(game.grid)) {
            for (let row = 0; row < game.gridSizeY; row++) {
                const line = game.grid[row];
                if (!Array.isArray(line)) continue;
                for (let col = 0; col < game.gridSizeX; col++) {
                    const p = line[col];
                    if (!p || p.isDead || !p.id) continue;
                    if (!pieceById.has(p.id)) pieceById.set(p.id, p);
                }
            }
        }

        for (let li = 0; li < layers.length; li++) {
            const layer = layers[li];
            const copy = layer.dataset && layer.dataset.copy !== undefined && layer.dataset.copy !== ''
                ? String(layer.dataset.copy) : '0';
            const els = layer.querySelectorAll('.piece[data-piece-id]');
            for (let i = 0; i < els.length; i++) {
                const el = els[i];
                const rawId = el.dataset.pieceId || '';
                const baseId = copy === '0' ? rawId : rawId.replace(/_p\d+$/, '');
                const piece = pieceById.get(baseId);
                if (!piece) continue;
                const hidden = !showAll && !this.isPieceFogVisible(piece);
                if (hidden) this.hidePieceForFog(el);
                else if (el.classList.contains('fog-hidden')) {
                    el.classList.remove('fog-hidden');
                    el.style.display = '';
                }
            }
        }
    }

    updatePiecePosition(pieceElement, row, col, logicalRow = row, logicalCol = col) {
        const cellSize = GAME_CONFIG.GRID.CELL_SIZE;
        const gap = GAME_CONFIG.GRID.GAP;
        const pieceSize = 26;
        const pitch = cellSize + gap;

        // 真实 cell 为 pitch×pitch（32×32），从 map 原点起算；26px 棋子居中 → 偏移 (32-26)/2 = 3px。
        const left = col * pitch + (pitch - pieceSize) / 2;
        const top = row * pitch + (pitch - pieceSize) / 2;

        pieceElement.style.left = left + 'px';
        pieceElement.style.top = top + 'px';
        pieceElement.dataset.row = logicalRow;
        pieceElement.dataset.col = logicalCol;

        // 滚筒地图：同步所有投影中对应棋子的位置
        if (this.game.scrollingMap && this.game.projectionManager && pieceElement.dataset.pieceId) {
            const baseId = pieceElement.dataset.pieceId;
            this.game.projectionManager.forEachProjection((root, copyIndex) => {
                const ghosts = root.querySelectorAll(`[data-piece-id="${baseId}_p${copyIndex}"]`);
                for (let g = 0; g < ghosts.length; g++) {
                    const ghost = ghosts[g];
                    ghost.style.left = left + 'px';
                    ghost.style.top = top + 'px';
                    ghost.dataset.row = logicalRow;
                    ghost.dataset.col = logicalCol;
                }
            });
        }
    }

    removePieceFromLayer(row, col, pieceId = null) {
        const piecesLayer = domCache.get('pieces-layer');

        if (pieceId) {
            const el = piecesLayer.querySelector(`[data-piece-id="${pieceId}"]`);
            if (el) el.remove();
            if (this.game.scrollingMap && this.game.projectionManager) {
                this.game.projectionManager.removePieceById(pieceId);
            }
        } else {
            const els = piecesLayer.querySelectorAll(`.piece[data-row="${row}"][data-col="${col}"]`);
            els.forEach(el => el.remove());
            if (this.game.scrollingMap && this.game.projectionManager) {
                this.game.projectionManager.removePieceAt(row, col);
            }
        }
    }

    reloadAllPieces() {
        const piecesLayer = domCache.get('pieces-layer');
        if (piecesLayer) piecesLayer.innerHTML = '';
        // 遍历唯一单位并按锚点渲染：多格单位（床弩 3×3 / 象兵）的 DOM data-row/col
        // 必须保持“锚点”而不是 occupiedCells[0]（床弩的左上角），否则联机快照后点击/目标错位。
        let units = (this.game.unitRegistry && typeof this.game.unitRegistry.getAll === 'function')
            ? this.game.unitRegistry.getAll()
            : [];
        if (!Array.isArray(units) || units.length === 0) {
            // 旧测试/降级路径没有 unitRegistry：直接扫网格并按 id 去重
            const seen = new Set();
            units = [];
            for (let r = 0; r < this.game.gridSizeY; r++) {
                for (let c = 0; c < this.game.gridSizeX; c++) {
                    const piece = this.game.grid[r][c];
                    if (piece && piece.id && !piece.isDead && !piece.isStructure && !seen.has(piece.id)) {
                        seen.add(piece.id);
                        units.push(piece);
                    }
                }
            }
        }
        for (const piece of units) {
            if (piece && piece.id && !piece.isDead) {
                this.renderPiece(piece.row, piece.col, piece.player, piece.id);
            }
        }

        // 3.0：pieces-layer 被清空会连军旗/城墙/箭塔 DOM 一起删掉，重绘单位后必须恢复结构覆盖层
        // （否则在线快照/重连后建筑消失，或空 registry 回退把结构占位渲染成默认单位图）
        try {
            if (this.game.fortificationManager && typeof this.game.fortificationManager.refreshVisuals === 'function') {
                this.game.fortificationManager.refreshVisuals();
            }
        } catch (_) { /* 结构重绘失败不影响单位显示 */ }

        if (this.game.healthBarController) this.game.healthBarController.updateAllHealthBars();
        this.applyFogVisibility();
    }

    getCellElement(row, col) {
        if (this.game.scrollingMap && this.game.projectionManager) {
            const p0 = this.game.projectionManager.getProjection(0);
            if (p0) {
                const el = p0.gridEl.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
                if (el) return el;
            }
        }
        return document.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
    }

    getPieceElement(row, col) {
        const layer = domCache.query('#pieces-layer');
        if (!layer) return null;
        const direct = layer.querySelector(`.piece[data-row="${row}"][data-col="${col}"]`);
        if (direct) return direct;
        // 多格单位（床弩/象兵）DOM 的 data-row/data-col 是最小格，而 piece.row/col 是锚点；
        // 用网格里的单位 id 兜底，避免“按锚点找不到自己”的动画/血条/点击问题。
        const piece = this.game && this.game.grid && this.game.grid[row] ? this.game.grid[row][col] : null;
        if (piece && piece.id) {
            const byId = layer.querySelector(`.piece[data-piece-id="${piece.id}"]`);
            if (byId) return byId;
        }
        if (piece && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            return layer.querySelector(`.piece[data-row="${minRow}"][data-col="${minCol}"]`) || null;
        }
        return null;
    }

    // ════════════════════════════════════════════
    //  UI 对话框（从 game.js 迁移）
    // ════════════════════════════════════════════

    showSyncOverlay(text) {
        let overlay = document.getElementById('sync-waiting-overlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'sync-waiting-overlay';
            overlay.innerHTML = '<div class="sync-waiting-content"><div class="sync-spinner"></div><p class="sync-text"></p><button type="button" class="sync-close" aria-label="关闭同步提示" title="关闭">×</button></div>';
            document.body.appendChild(overlay);
        }
        const syncText = overlay.querySelector('.sync-text');
        if (syncText) syncText.textContent = text;
        overlay.style.display = 'flex';
    }

    hideSyncOverlay() {
        const overlay = document.getElementById('sync-waiting-overlay');
        if (overlay) overlay.style.display = 'none';
        this.game._waitingForTurnAck = false;
        if (this.game._turnAckTimeout) clearTimeout(this.game._turnAckTimeout);
        if (this.game._turnAckTimeout2) clearTimeout(this.game._turnAckTimeout2);
        if (this.game._turnAckTimeout3) clearTimeout(this.game._turnAckTimeout3);
    }

    setupAIAccelerateButton() {
        const btn = document.getElementById('surrender-button');
        if (!btn) return;
        btn.textContent = '加速';
        btn.title = '加速AI回合 (点击后10倍速)';
        btn.onclick = () => {
            this.game.aiAccelerated = true;
            this.game.aiSpeedMultiplier = 0.1;
            btn.textContent = '已加速';
            btn.title = '加速AI回合 (已加速至10倍)';
        };
    }

    restoreSurrenderButton() {
        this.game.aiAccelerated = false;
        this.game.aiSpeedMultiplier = 1;
        const btn = document.getElementById('surrender-button');
        if (!btn) return;
        btn.textContent = '投降';
        btn.title = '投降';
        btn.onclick = () => this.showSurrenderConfirm();
    }

    _askConfirm(message) {
        try {
            if (window.WpConfirm && typeof window.WpConfirm.ask === 'function') {
                return window.WpConfirm.ask(message, { okText: '确定', cancelText: '取消' });
            }
        } catch (_) { /* fall through */ }
        return Promise.resolve(!!confirm(message));
    }

    async showSurrenderConfirm() {
        if (!this.game.gameActive) return;

        if (this.game.isOnlineMode && this.game.onlineBattle && this.game.onlineBattle.connected) {
            if (await this._askConfirm('确定要投降吗？投降后对手将获得胜利！')) {
                const winner = this.game.onlinePlayerId === 1 ? 2 : 1;
                if ((this.game.authorityMode || this.game.onlineBattle.authority) && this.game.onlineBattle.authority) {
                    // 权威模式：只发投降意图，等服务端广播 game_over，避免本地和服务器各结束一次
                    this.game.onlineBattle.declareGameOver(winner);
                    return;
                }
                this.game.onlineBattle.declareGameOver(winner);
                this.game.endGame(winner);
            }
            return;
        }

        const currentPlayer = this.game.playerManager.currentPlayerId;
        const opponentPlayer = currentPlayer === 1 ? 2 : 1;

        if (await this._askConfirm(`玩家${currentPlayer}确定要投降吗？\n投降后玩家${opponentPlayer}将获得胜利！`)) {
            this.game.endGame(opponentPlayer);
        }
    }

    showSaveModal() {
        if (this.game && typeof this.game.isAIControlledTurn === 'function' && this.game.isAIControlledTurn()) {
            this.showMessage('AI 回合进行中，请等你的回合再存档');
            return;
        }
        const account = this._currentSaveAccount();
        if (!account) {
            // 存档按账号保存在本机：未登录时先打开账号登录弹窗，登录后再次点存档即可
            this.showMessage('请先登录账号后再保存：存档按账号保存在本机浏览器');
            if (window.AccountPanel && typeof window.AccountPanel.open === 'function') {
                window.AccountPanel.open();
            } else {
                alert('请先登录账号后再保存：存档按账号保存在本机浏览器');
            }
            return;
        }
        const existingModal = document.querySelector('.save-modal-overlay');
        if (existingModal) existingModal.remove();

        const overlay = document.createElement('div');
        overlay.className = 'save-modal-overlay';

        const modal = document.createElement('div');
        modal.className = 'save-modal';

        const defaultName = `存档_${new Date().toLocaleString('zh-CN').replace(/[/:]/g, '-')}`;

        modal.innerHTML = `
            <button type="button" class="save-modal-close" id="close-save-modal" aria-label="关闭存档面板" title="关闭">×</button>
            <h3 class="save-modal-title">保存游戏</h3>
            <div class="save-modal-hint" id="save-modal-hint"></div>
            <input type="text" class="save-modal-input" id="save-name-input"
                   placeholder="输入存档名称" value="${defaultName}">
            <div class="save-modal-buttons">
                <button class="save-modal-btn confirm" id="confirm-save">保存</button>
                <button class="save-modal-btn cancel" id="cancel-save">取消</button>
            </div>
        `;

        overlay.appendChild(modal);
        document.body.appendChild(overlay);

        const saveNameInput = modal.querySelector('#save-name-input');
        const confirmBtn = modal.querySelector('#confirm-save');
        const cancelBtn = modal.querySelector('#cancel-save');
        const closeBtn = modal.querySelector('#close-save-modal');
        const hintEl = modal.querySelector('#save-modal-hint');
        if (hintEl) {
            hintEl.textContent = `当前账号 @${account.username} · 按账号保存在本机浏览器，不上传服务器`;
        }
        let saving = false;

        saveNameInput.focus();
        saveNameInput.select();

        const closeModal = () => { if (saving) return; overlay.remove(); };
        if (closeBtn) closeBtn.addEventListener('click', closeModal);

        const doSave = async () => {
            if (saving || confirmBtn.disabled) return;
            if (this.game && typeof this.game.isAIControlledTurn === 'function' && this.game.isAIControlledTurn()) {
                this.showMessage('AI 回合进行中，请等你的回合再存档');
                return;
            }
            const saveName = saveNameInput.value.trim();
            if (!saveName) {
                alert('请输入存档名称！');
                return;
            }
            saving = true;
            confirmBtn.disabled = true;
            confirmBtn.textContent = '保存中...';
            cancelBtn.disabled = true;
            const restoreBtns = () => {
                saving = false;
                confirmBtn.disabled = false;
                confirmBtn.textContent = '保存';
                cancelBtn.disabled = false;
            };
            // 同名覆盖确认（仅当前账号范围；不同账号互不影响）
            try {
                const acct = this._currentSaveAccount();
                const store = window.LocalSaveStore;
                if (acct && store && typeof store.list === 'function') {
                    const existing = await store.list(acct.id);
                    if (existing.some(x => x && x.name === saveName.slice(0, 120))) {
                        if (!(await this._askConfirm(`账号 @${acct.username} 已存在同名本机存档「${saveName.slice(0, 120)}」，要覆盖吗？`))) {
                            restoreBtns();
                            return;
                        }
                    }
                }
            } catch (_) { /* 列表失败不阻断保存，save 阶段会报明确错误 */ }
            let result;
            try {
                result = await this.game.saveManager.saveGame(saveName);
            } catch (e) {
                result = { ok: false, error: e.message };
            }
            restoreBtns();
            
            if (result && result.ok) {
                if (result.savedLocally) {
                    this.showMessage(`游戏已保存到本机（@${result.accountUsername || account.username}）：${result.name || saveName}`);
                } else if (result.downloaded) {
                    this.showMessage(`本机存储不可用，存档已下载为文件：${result.filename}`);
                } else {
                    this.showMessage(`游戏已保存：${result.name || saveName}`);
                }
                closeModal();
            } else {
                if (result && result.needLogin && window.AccountPanel && typeof window.AccountPanel.open === 'function') {
                    window.AccountPanel.open();
                }
                alert('保存失败：' + ((result && result.error) || '未知错误'));
            }
        };

        confirmBtn.addEventListener('click', doSave);
        cancelBtn.addEventListener('click', closeModal);
        saveNameInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter' && !e.isComposing && !e.repeat) doSave();
        });
        overlay.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !saving) closeModal();
        });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    }

    _currentSaveAccount() {
        try {
            if (window.AccountSession && typeof window.AccountSession.current === 'function') {
                const a = window.AccountSession.current();
                if (a && a.id) return a;
                return null;
            }
            const raw = localStorage.getItem('warpiece.account.profile');
            const p = raw ? JSON.parse(raw) : null;
            return (p && typeof p === 'object' && p.id && p.username) ? p : null;
        } catch (_) { return null; }
    }
}

// 导出显示管理器类
if (typeof module !== 'undefined' && module.exports) {
    module.exports = DisplayManager;
} else {
    // 在浏览器环境中，将类添加到全局作用域
    window.DisplayManager = DisplayManager;
}
