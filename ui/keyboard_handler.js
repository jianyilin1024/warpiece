class KeyboardHandler {
    constructor(game) {
        this.game = game;
        this.boundHandleKeyDown = this.handleKeyDown.bind(this);
        
        this.initKeyboardEvents();
    }

    initKeyboardEvents() {
        document.addEventListener('keydown', this.boundHandleKeyDown);
    }

    handleKeyDown(e) {
        if (!this.game.gameActive) return;

        if (e.ctrlKey && e.key.toLowerCase() === 'z') {
            if (this.game.isPreparationPhase) {
                if (this.game.buildingManager && this.game.buildingManager.undoLastPlacement) {
                    this.game.buildingManager.undoLastPlacement();
                }
                return;
            }
            // 非准备阶段：ctrl+z 交给下面的「方向旋转」映射（原先这里直接 return，旋转失效）
        }

        // H：切换紧凑模式；Shift+H：打开/关闭显示样式选项卡（布阵阶段也可用；不抢输入框按键）
        if (e.key === 'h' || e.key === 'H') {
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
            const inStylePanel = e.target && e.target.closest && e.target.closest('#style-panel');
            const editing = !inStylePanel && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
                (e.target && e.target.isContentEditable));
            if (!editing) {
                e.preventDefault();
                if (e.shiftKey) {
                    if (this.game.gridManager && typeof this.game.gridManager.toggleStylePanel === 'function') {
                        this.game.gridManager.toggleStylePanel();
                    } else if (this.game.gridManager && typeof this.game.gridManager.toggleHeightLabels === 'function') {
                        this.game.gridManager.toggleHeightLabels();
                    }
                } else if (window.CompactMode && typeof window.CompactMode.toggle === 'function') {
                    window.CompactMode.toggle();
                }
                return;
            }
        }

        if (e.key === 'Escape' && this.game.gridManager && this.game.gridManager.stylePanelOpen) {
            e.preventDefault();
            this.game.gridManager.closeStylePanel();
            return;
        }

        // 控制说明/帮助面板：F1 打开，Esc / F1 / × 关闭（不再要求 Windows 徽标键）
        const controlsOverlay = document.getElementById('controls-overlay');
        const controlsOpen = !!(controlsOverlay && controlsOverlay.classList.contains('active'));
        if (e.key === 'F1') {
            e.preventDefault();
            if (controlsOpen) controlsOverlay.classList.remove('active');
            else if (this.game.mapWindowManager) this.game.mapWindowManager.toggleControlsOverlay();
            return;
        }
        if (controlsOpen && (e.key === 'Escape' || e.key === 'Meta')) {
            e.preventDefault();
            controlsOverlay.classList.remove('active');
            return;
        }

        if (this.game.isPreparationPhase) {
            return;
        }

        if (this.game.isOnlineMode && this.game.playerManager.currentPlayerId !== this.game.onlinePlayerId) {
            return;
        }

        if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'i') {
            e.preventDefault();
            this.spawnAllUnitTypes();
            return;
        }
        
        // 's' 不进批量移动（它是"原地/转向"键，由 handleSKey 处理），否则一次按键派发两次
        const validKeys = ['q', 'w', 'e', 'a', 'd', 'z', 'x', 'c'];
        
        if (e.ctrlKey || e.metaKey) {
            const directionMap = {
                'q': 'up-left',
                'w': 'up',
                'e': 'up-right',
                'a': 'left',
                'd': 'right',
                'z': 'down-left',
                'x': 'down',
                'c': 'down-right'
            };
            
            const key = e.key.toLowerCase();
            if (directionMap[key]) {
                e.preventDefault();
                this.handleDirectionChange(directionMap[key]);
            }
            return;
        }
        
        if (validKeys.includes(e.key.toLowerCase())) {
            this.handleKeyPress(e.key.toLowerCase());
        }
        
        if (e.key === 'Escape') {
            if (this.game.mouseHandler) {
                this.game.mouseHandler.cancelSelection();
            }
        }
        
        if (e.key === 's' || e.key === 'S') {
            this.handleSKey();
        }
        
        if (e.key === ' ') {
            e.preventDefault();
            this.handleSpaceKey();
        }
        
        if (e.key === 'Meta') {
            if (this.game.mapWindowManager) {
                this.game.mapWindowManager.toggleControlsOverlay();
            }
        }
        
        if (e.key === '1') {
            this.game.damageSelectedUnit(1);
        }
        
        if (e.key === 'F3') {
            e.preventDefault();
            this.showDetailedUnitInfo();
        }
    }
    
    showDetailedUnitInfo() {
        const selectedPieces = this.game.selectedPieces;
        const selectedPiece = this.game.selectedPiece;
        const dm = this.game.displayManager;
        const displayed = dm && ((dm.persistentDisplayPiece && dm.persistentDisplayPiece.piece) || dm._displayedPiece);
        
        if (selectedPieces && selectedPieces.length > 0) {
            for (const piece of selectedPieces) {
                this.logUnitInfo(piece);
            }
        } else if (selectedPiece) {
            const piece = this.game.grid[selectedPiece.row][selectedPiece.col];
            if (piece) {
                this.logUnitInfo(piece);
            }
        } else if (displayed && !displayed.isDead) {
            // 仅悬停/面板正在显示的单位也可 F3 查询，不必先左键选中（长矛兵等阵型成员同样适用）
            this.logUnitInfo(displayed);
        } else {
            console.log('未选中任何单位');
        }
    }
    
    logUnitInfo(piece) {
        console.log('========== 单位详细信息 ==========');
        console.log(`名称: ${piece.name || '未命名'}`);
        console.log(`ID: ${piece.id}`);
        console.log(`类型: ${piece.type}`);
        console.log(`玩家: ${piece.player}`);
        console.log(`位置: (${piece.row}, ${piece.col})`);
        console.log(`方向: ${piece.direction}`);
        console.log(`高度: ${piece.height}`);
        console.log(`生命值: ${piece.health}/${piece.maxHealth}`);
        console.log(`移速: ${piece.moveSpeed}`);
        console.log(`攻击力: ${piece.attackPower}`);
        console.log(`攻击范围: ${piece.attackRange}`);
        console.log(`熟练度: ${piece.proficiency}`);
        
        if (piece.armor) {
            console.log(`护甲: ${piece.armor.value}/${piece.armor.durability}`);
        }
        
        console.log(`临时生命: ${piece.tempHealth}`);
        console.log(`阵型状态: ${piece.formationStatus}`);
        
        if (piece.formations && piece.formations.size > 0) {
            console.log(`所属阵型: ${Array.from(piece.formations.keys()).join(', ')}`);
        }
        
        if (piece.statuses && piece.statuses.size > 0) {
            // 统一用状态管理器生成可读文案（名称/点数/效果描述）；旧实现直接拼对象会输出 curse:[object Object]
            const sm = this.game && this.game.statusManager;
            const infos = (sm && typeof sm.getStatusDisplayInfo === 'function')
                ? sm.getStatusDisplayInfo(piece)
                : Array.from(piece.statuses.values()).map(s => ({ type: s && s.type, name: s && s.type, value: s && s.value, description: '' }));
            const text = infos.map(s => {
                const points = (s.value !== null && s.value !== undefined) ? `（点数: ${s.value}）` : '';
                const desc = s.description ? `：${s.description}` : '';
                return `${s.name || s.type}${points}${desc}`;
            }).join('；');
            console.log(`状态效果: ${text || '无'}`);
        }
        
        console.log('--- 回合信息 ---');
        console.log(`本回合移动次数: ${piece.movesThisTurn}`);
        console.log(`本回合攻击次数: ${piece.attacksThisTurn || 0}`);
        console.log(`上回合移动次数: ${piece.lastTurnMoves || 0}`);
        console.log(`上回合攻击次数: ${piece.lastTurnAttacks || 0}`);
        
        console.log('--- 统计信息 ---');
        console.log(`总移动次数: ${piece.totalMoves || 0}`);
        console.log(`总攻击次数: ${piece.totalAttacks || 0}`);
        console.log(`总造成伤害: ${piece.damageDealt || 0}`);
        console.log(`总受到伤害: ${piece.damageTaken || 0}`);
        
        if (piece.type === 'ballista') {
            console.log(`床弩已移动: ${piece.ballistaHasMovedThisTurn || false}`);
            console.log(`床弩已攻击: ${piece.ballistaHasAttackedThisTurn || false}`);
            console.log(`床弩冷却: ${piece.ballistaCurrentCooldown || 0}/${piece.ballistaAttackCooldown || 3}`);
        }
        
        if (piece.type === 'mage' || piece.type === 'healer') {
            console.log(`上次战斗回合: ${piece.lastCombatRound || 0}`);
        }
        
        if (piece.type === 'cavalry') {
            console.log(`骑兵模式: ${piece.cavalryMode || 'melee'}`);
        }
        
        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            console.log(`占据格子: ${piece.occupiedCells.map(c => `(${c.row},${c.col})`).join(', ')}`);
        }
        
        console.log(`是否死亡: ${piece.isDead}`);
        console.log('==================================');
    }

    handleKeyPress(key) {
        if (this.game.selectedPieces.length > 0) {
            const hasMyUnits = this.game.selectedPieces.some(p => p.player === this.game.playerManager.currentPlayerId);
            if (!hasMyUnits) return;
            
            this.handleBatchKeyPress(key);
            return;
        }
        
        if (!this.game.selectedPiece) return;
        
        const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
        if (!piece || piece.player !== this.game.playerManager.currentPlayerId) return;
        
        const { row, col } = this.game.selectedPiece;
        let newRow = row;
        let newCol = col;
        
        switch (key.toLowerCase()) {
            case 'q': newRow--; newCol--; break;
            case 'w': newRow--; break;
            case 'e': newRow--; newCol++; break;
            case 'a': newCol--; break;
            case 's': break;
            case 'd': newCol++; break;
            case 'z': newRow++; newCol--; break;
            case 'x': newRow++; break;
            case 'c': newRow++; newCol++; break;
        }
        
        if (newRow !== row || newCol !== col) {
            this.game.movementManager.movePiece(row, col, newRow, newCol);
        }
    }

    handleBatchKeyPress(key) {
        if (this.game.selectedPieces.length === 0) return;
        
        let rowDiff = 0;
        let colDiff = 0;
        
        switch (key.toLowerCase()) {
            case 'q': rowDiff = -1; colDiff = -1; break;
            case 'w': rowDiff = -1; colDiff = 0; break;
            case 'e': rowDiff = -1; colDiff = 1; break;
            case 'a': rowDiff = 0; colDiff = -1; break;
            case 's': rowDiff = 0; colDiff = 0; break;
            case 'd': rowDiff = 0; colDiff = 1; break;
            case 'z': rowDiff = 1; colDiff = -1; break;
            case 'x': rowDiff = 1; colDiff = 0; break;
            case 'c': rowDiff = 1; colDiff = 1; break;
        }
        
        if (rowDiff === 0 && colDiff === 0) return;
        
        const firstPiece = this.game.selectedPieces[0];
        const targetRow = firstPiece.row + rowDiff;
        const targetCol = firstPiece.col + colDiff;
        
        this.game.movementManager.batchMovePieces(rowDiff, colDiff);
    }

    handleDirectionChange(direction) {
        let piecesToRotate = [];
        
        if (this.game.selectedPiece) {
            const piece = this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
            if (piece) {
                piecesToRotate.push(piece);
            }
        } else if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            piecesToRotate = [...this.game.selectedPieces];
        }
        
        if (piecesToRotate.length === 0) {
            return;
        }
        
        let successCount = 0;
        piecesToRotate.forEach(piece => {
            if (this.game.movementManager.changeDirection(piece, direction)) {
                successCount++;
                // 原地转向的即时视觉：changeDirection 只更新方向箭头，弓/弩贴图旋转需同步；
                // 否则要等快照重绘才更新（滚动投影副本一并更新）。
                if (piece && (piece.type === 'archer' || piece.type === 'crossbowman') && typeof UnitRenderer !== 'undefined') {
                    try {
                        const deg = UnitRenderer._dirRotation(piece.direction);
                        const cls = piece.type === 'archer' ? '.bow-flash' : '.crossbow-flash';
                        document.querySelectorAll(`.pieces-layer .piece[data-piece-id="${piece.id}"], .pieces-layer .piece[data-piece-id^="${piece.id}_p"]`).forEach(el => {
                            const overlay = el.querySelector(cls);
                            if (overlay) {
                                overlay.style.transform = `rotate(${deg}deg)`;
                                overlay.style.transformOrigin = 'center center';
                            }
                        });
                    } catch (_) { /* 表现失败不影响转向 */ }
                }
            }
        });
        
        if (successCount > 0) {
            this.game.updateGameInfo();
            if (this.game.mouseHandler) {
                this.game.mouseHandler.updateSelectedUnitsAttackIndicators();
            }
        }
    }

    /**
     * 解析当前选中的轻骑兵。
     * 正常路径走 SelectionManager.getSelectedUnits()（按 selectedPiece 的当前坐标查 grid）。
     * 滚筒投影异常/被销毁、快照重建瞬间等场景下主 DOM 或 selectedPiece 坐标可能过期，
     * 导致 getSelectedUnits() 返回 []，按 S 静默失效（公共 BUG q0i1 现场）。
     * 这里补一条按 id / 对象引用解析真实单位的兜底，并把过期的 selectedPiece 校正回真实坐标。
     */
    _resolveSelectedCavalry() {
        const game = this.game || {};
        const currentPlayerId = game.playerManager ? game.playerManager.currentPlayerId : null;
        let selected = [];
        try {
            if (game.selectionManager && typeof game.selectionManager.getSelectedUnits === 'function') {
                selected = game.selectionManager.getSelectedUnits() || [];
            }
        } catch (_) { selected = []; }
        const seen = new Set();
        const out = [];
        const push = (piece) => {
            if (!piece || piece.isDead || piece.type !== 'cavalry' || (piece.health != null && piece.health <= 0)) return;
            // 真实单位一定有 player；极简测试桩可能省略，此时不据此拒绝（保持旧行为）
            if (currentPlayerId != null && piece.player != null && piece.player !== currentPlayerId) return;
            const key = piece.id || piece;
            if (seen.has(key)) return;
            seen.add(key);
            out.push(piece);
        };
        (selected || []).forEach(push);
        if (out.length > 0) return out;

        const findById = (id) => {
            if (!id) return null;
            try {
                if (game.unitRegistry && typeof game.unitRegistry.getById === 'function') {
                    const p = game.unitRegistry.getById(id);
                    if (p && !p.isDead) return p;
                }
            } catch (_) { /* ignore */ }
            try {
                for (let r = 0; r < game.gridSizeY; r++) {
                    const row = game.grid[r];
                    if (!row) continue;
                    for (let c = 0; c < game.gridSizeX; c++) {
                        const p = row[c];
                        if (p && p.id === id && !p.isDead) return p;
                    }
                }
            } catch (_) { /* ignore */ }
            return null;
        };

        const sp = game.selectedPiece;
        if (sp) {
            let piece = null;
            try { piece = game.grid[sp.row] && game.grid[sp.row][sp.col]; } catch (_) { piece = null; }
            if (!piece || piece.isDead || (sp.id && piece.id !== sp.id)) {
                piece = findById(sp.id) || piece;
            }
            if (piece) {
                push(piece);
                if (piece.row !== sp.row || piece.col !== sp.col || (piece.id && sp.id && piece.id !== sp.id)) {
                    try { game.selectedPiece = { row: piece.row, col: piece.col, id: piece.id }; } catch (_) { /* ignore */ }
                }
            }
        }
        if (out.length === 0 && Array.isArray(game.selectedPieces)) {
            game.selectedPieces.forEach(push);
        }
        return out;
    }

    handleSKey() {
        const cavalry = this._resolveSelectedCavalry();

        if (cavalry.length > 0 && this.game.cavalryManager) {
            cavalry.forEach(cavalryman => {
                this.game.cavalryManager.toggleCavalryMode(cavalryman);
            });
        } else if (this.game.gameMode === 'deployment') {
            // 排兵布阵模式没有训练营/训练系统；S 不得唤起训练菜单（仍保留上面选中轻骑兵时切换形态）
            return;
        } else if (this.game.trainingManager) {
            this.game.trainingManager.handleTrainingKey();
        }
    }
    
    handleBaseUpgrade() {
        if (this.game.isOnlineMode && this.game.playerManager.currentPlayerId !== this.game.onlinePlayerId) {
            this.game.displayManager.showMessage('现在是对手的回合');
            return;
        }
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const base = this.game.structureManager.getBase(currentPlayer);
        
        if (!base) {
            alert('未找到己方基地！');
            return;
        }
        
        if (base.isUpgrading) {
            alert('基地正在升级中！');
            return;
        }
        
        if (base.level >= base.maxLevel) {
            alert('基地已达到最高等级！');
            return;
        }
        
        const currentUnits = this.game.structureManager.getCurrentUnitCount(currentPlayer);
        const unitLimit = this.game.structureManager.getUnitLimit(currentPlayer);
        
        if (currentUnits < unitLimit) {
            alert(`升级条件不满足：场上需要有${unitLimit}个我方单位（当前${currentUnits}个）`);
            return;
        }
        
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);
        const gold = this.game.playerManager.getGold(currentPlayer);
        
        if (actionPoints < 16 || gold < 48) {
            alert(`资源不足！需要16行动点（当前${Math.floor(actionPoints)}）和48金币（当前${gold}）`);
            return;
        }
        
        const success = this.game.structureManager.startBaseUpgrade(currentPlayer);
        if (success) {
            this.game.updateGameInfo();
            alert('基地升级已开始！需要3回合完成，每回合消耗8行动点和5金币。');
        }
    }

    handleSpaceKey() {
        const selectedUnits = this.game.selectionManager.getSelectedUnits();
        
        if (selectedUnits.length === 0) return;

        // 长矛兵不再支持按空格主动攻击：只能通过阵型/自动攻击（battle/formation 检测）
        // 攻击进入其攻击范围内的单位。这里直接拦截，避免继续走 executeUnitAttack
        // 或向 eventBus 发 key:space 兜底；AI 回合动作仍走 executeUnitAttack 的独立调用路径。
        if (selectedUnits.length === 1 && selectedUnits[0] && selectedUnits[0].type === 'spearman') {
            return;
        }
        
        // 单选中 Knight → 切换攻击模式
        if (selectedUnits.length === 1 && selectedUnits[0].type === 'knight') {
            if (this.game.knightManager) {
                this.game.knightManager.toggleAttackMode(selectedUnits[0]);
            }
            return;
        }
        
        // 多选 → 批量攻击
        if (selectedUnits.length > 1) {
            this.handleBatchAttack(selectedUnits);
            return;
        }
        
        // 单单位非骑士 → 同 E 键攻击逻辑
        const piece = selectedUnits[0];
        if (piece.player !== this.game.playerManager.currentPlayerId) return;
        
        const acted = this.executeUnitAttack(piece);
        if (acted) return;
        
        // 兜底：发给 eventBus 给已注册的 manager 处理（弓/弩/炮/法等）
        const eventData = {
            selectedUnits,
            selectedPiece: this.game.selectedPiece,
            selectedPieces: this.game.selectedPieces
        };
        eventBus.emit('key:space', eventData);
    }
    
    handleBatchAttack(selectedUnits) {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const myUnits = selectedUnits.filter(u => u.player === currentPlayer && !u.isDead);
        if (myUnits.length === 0) return;
        
        // ── 1. 阵型单位（剑士/长矛兵） ──
        if (myUnits.some(u => u.type === 'sword_warrior')) {
            const swords = myUnits.filter(u => u.type === 'sword_warrior');
            if (!this.game.swordWarriorManager.handleAttackKey(swords)) {
                for (const piece of swords) this.executeUnitAttack(piece);
            }
        }
        
        // 长矛兵已移除空格主动攻击入口（仅保留自动攻击/阵型攻击），多选时也不再触发 handleAttackKey
        
        // ── 2. 单体近战（斧兵/破甲兵/壮汉） ──
        for (const piece of myUnits) {
            if (['axe_warrior', 'armor_destroyer', 'strongman'].includes(piece.type)) {
                this.executeUnitAttack(piece);
            }
        }
        
        // ── 3. 强力士投掷攻击（不 return，让其他单位也能攻击） ──
        if (myUnits.some(u => u.type === 'strongman')) {
            const strongmen = myUnits.filter(u => u.type === 'strongman');
            if (this.checkStrongmanThrowAttack(strongmen)) {
                this.game.strongmanManager.handleAttackKey(strongmen);
            }
        }

        // ── 3.5 盾兵：多选时空格也能切换立盾/收盾（此前 batch 路径完全漏掉盾兵） ──
        if (myUnits.some(u => u.type === 'shield_bearer') && this.game.shieldBearerManager) {
            this.game.shieldBearerManager.handleSpaceKey();
        }
        
        // ── 4. 远程/特殊单位 → 收集攻击队列 ──
        const attackQueue = [];
        
        const rangedConfig = [
            { type: 'archer',    filter: u => u.type === 'archer',            getTargets: (p, g) => g.archerManager.getAttackRange(p) },
            { type: 'crossbowman', filter: u => u.type === 'crossbowman',     getTargets: (p, g) => g.crossbowmanManager.getCrossbowmanState(p) === 1 ? g.crossbowmanManager.getAttackRange(p) : [] },
            { type: 'ballista',  filter: u => u.type === 'ballista',          getTargets: (p, g) => g.ballistaManager.getBallistaState(p) === 3 ? g.ballistaManager.getAttackRange(p) : [] },
            { type: 'mage',     filter: u => u.type === 'mage',               getTargets: (p, g) => g.mageManager.getAttackRange ? g.mageManager.getAttackRange(p) : [] },
            { type: 'cavalry',  filter: u => u.type === 'cavalry',            getTargets: (p, g) => g.cavalryManager.getAttackRange ? g.cavalryManager.getAttackRange(p) : [] },
            { type: 'elephant_warrior', filter: u => u.type === 'elephant_warrior', getTargets: (p, g) => g.elephantWarriorManager.getAttackRange ? g.elephantWarriorManager.getAttackRange(p) : [] }
        ];
        
        for (const cfg of rangedConfig) {
            for (const piece of myUnits.filter(cfg.filter)) {
                const targets = cfg.getTargets(piece, this.game);
                if (targets.length > 0) {
                    // 用统一映射表取管理器：直接拼 type + 'Manager' 会得到
                    // elephant_warriorManager（实际是 elephantWarriorManager）
                    const managerName = (window.UNIT_TYPE_TO_MANAGER || {})[cfg.type];
                    attackQueue.push({ piece, targets, manager: managerName ? this.game[managerName] : null, type: cfg.type });
                }
            }
        }
        
        // ── 5. 执行远程队列 ──
        if (attackQueue.length > 0) {
            this.executeAttackQueue(attackQueue, 0);
            return;  // executeAttackQueue 内部会在结束时调 updateGameInfo + checkGameEnd
        }
        
        // ── 6. 状态切换（弩/炮装填） ──
        let anyAttacked = false;
        
        for (const piece of myUnits.filter(u => u.type === 'crossbowman')) {
            const state = this.game.crossbowmanManager.getCrossbowmanState(piece);
            if (state === 0) {
                this.game.crossbowmanManager.setCrossbowmanState(piece, 1);
                piece.crossbowmanSpacePressedThisTurn = true;
                // 在线权威：上弦状态必须同步（否则下一回合权威快照把弩手重置回未上弦，BUG 4xvi）
                if (typeof this.game.crossbowmanManager.syncWindIntent === 'function') {
                    this.game.crossbowmanManager.syncWindIntent(piece);
                }
                this.game.crossbowmanManager.startReload(piece);
                anyAttacked = true;
            }
        }
        
        for (const piece of myUnits.filter(u => u.type === 'ballista')) {
            // 统一走 tryWind：一回合一次、每段 1 AP、眩晕/移动/冷却/动画检查一致；
            // 旧的批量旁路直接 setBallistaState/playStateAnimation，不扣 AP 且可连续上弦。
            if (typeof this.game.ballistaManager.tryWind === 'function') {
                if (this.game.ballistaManager.tryWind(piece)) anyAttacked = true;
            }
        }
        
        if (anyAttacked) {
            this.game.updateGameInfo();
            this.game.checkGameEnd();
        }
    }
    
    executeAttackQueue(attackQueue, index) {
        if (index >= attackQueue.length) {
            this.game.updateGameInfo();
            this.game.checkGameEnd();
            return;
        }
        
        const unitInfo = attackQueue[index];
        const validTargets = [];
        
        for (const target of unitInfo.targets) {
            const targetPiece = this.game.grid[target.row][target.col];
            if (target.type === 'base' || target.type === 'trainingCamp') {
                validTargets.push(target);
            } else if (target.type === 'shield') {
                const shieldBearer = target.shieldBearer || this.game.grid[target.row][target.col];
                if (shieldBearer && !shieldBearer.isDead && shieldBearer.shieldMode === 'erected') {
                    validTargets.push(target);
                }
            } else if (targetPiece && !targetPiece.isDead && targetPiece.health > 0) {
                validTargets.push(target);
            }
        }
        
        if (validTargets.length > 0) {
            const target = validTargets[0];
            this.executeRangedAttackWithCallback(unitInfo.piece, target, unitInfo.manager, unitInfo.type, () => {
                setTimeout(() => {
                    this.executeAttackQueue(attackQueue, index + 1);
                }, 50);
            });
        } else {
            this.executeAttackQueue(attackQueue, index + 1);
        }
    }
    
    executeRangedAttackWithCallback(piece, target, manager, type, callback) {
        // 灵活射击（塔上）远程单位：与床弩同款瞄准射线，目标格即瞄准格。
        // 各兵种 manager 的 executeAimedAttackWithCallback 负责自己的 AP/金币/装填/已行动/动画/在线意图，
        // 这里不能再走旧分支（旧弩手分支会先把装填状态清零、旧骑兵分支会按朝向自动打最近）。
        const aimedMgr = this.game.aimedAttackManager;
        if (aimedMgr && aimedMgr.isFlexibleAimed(piece) &&
            manager && typeof manager.executeAimedAttackWithCallback === 'function' &&
            target && Number.isFinite(target.row) && Number.isFinite(target.col)) {
            manager.executeAimedAttackWithCallback(piece, { cell: { row: target.row, col: target.col } }, callback || null);
            return;
        }
        if (type === 'archer') {
            const isFlexibleShot = this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece);
            manager.executeAttackWithCallback(piece, target, isFlexibleShot, callback);
            return;
        }
        
        if (type === 'crossbowman') {
            const isFlexibleShot = this.game.statusManager && this.game.statusManager.hasFlexibleShot(piece);
            manager.setCrossbowmanState(piece, 0);
            piece.crossbowmanSpacePressedThisTurn = true;
            manager.executeAttackWithCallback(piece, target, isFlexibleShot, callback);
            return;
        }
        
        if (type === 'ballista') {
            manager.setBallistaState(piece, 0);
            piece.ballistaSpacePressedThisTurn = true;
            manager.executeAttackWithCallback(piece, target, callback);
            return;
        }
        
        if (type === 'mage') {
            if (manager.executeAttackWithCallback) {
                manager.executeAttackWithCallback(piece, target, callback);
                return;
            }
        }
        
        if (type === 'cavalry') {
            if (manager.attack) {
                const result = manager.attack(piece);
                setTimeout(callback, 100);
                return;
            }
        }
        
        if (type === 'elephant_warrior') {
            if (manager.attack) {
                const result = manager.attack(piece);
                setTimeout(callback, 100);
                return;
            }
        }
        
        setTimeout(callback, 50);
    }
    
    checkStrongmanThrowAttack(strongmen) {
        if (!this.game.strongmanManager) return false;
        
        for (const strongman of strongmen) {
            const throwerGroups = this.game.strongmanManager.findThrowerGroups 
                ? this.game.strongmanManager.findThrowerGroups(strongman.player)
                : [];
            
            for (const group of throwerGroups) {
                if (group.pieces && group.pieces.some(p => p.id === strongman.id)) {
                    if (!this.game.strongmanManager.usedThisTurn || 
                        !this.game.strongmanManager.usedThisTurn.has(group.id)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }
    
    executeUnitAttack(piece) {
        const managerMap = {
            'archer': this.game.archerManager,
            'crossbowman': this.game.crossbowmanManager,
            'cavalry': this.game.cavalryManager,
            'ballista': this.game.ballistaManager,
            'elephant_warrior': this.game.elephantWarriorManager,
            'mage': this.game.mageManager,
            'healer': this.game.healerManager,
            'thrower': this.game.throwerManager,
            'strongman': this.game.strongmanManager,
            'spearman': this.game.spearmanManager,
            'sword_warrior': this.game.swordWarriorManager,
            'axe_warrior': this.game.axeWarriorManager,
            'armor_destroyer': this.game.armorDestroyerManager,
            'knight': this.game.knightManager,
            'knight_apprentice': this.game.knightApprenticeManager,
            'shield_bearer': this.game.shieldBearerManager
        };
        
        const manager = managerMap[piece.type];
        if (!manager) return false;
        
        // 录像录制（攻击成功时记录）
        const recordAttack = (r, c) => {
            if (this.game._recordAction) {
                this.game._recordAction('ATTACK', piece.id || piece.uid, r, c);
            }
        };
        
        if (piece.type === 'cavalry') {
            const result = manager.attack(piece);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (piece.type === 'sword_warrior') {
            const result = manager.handleAttackKey([piece]);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (piece.type === 'strongman') {
            const result = manager.handleAttackKey([piece]);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (piece.type === 'spearman') {
            const result = manager.handleAttackKey([piece]);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (piece.type === 'axe_warrior') {
            const result = manager.handleAttackKey([piece]);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (piece.type === 'armor_destroyer') {
            const result = manager.handleAttackKey([piece]);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (manager.handleSpaceKey && typeof manager.handleSpaceKey === 'function') {
            const originalSelected = this.game.selectedPiece;
            this.game.selectedPiece = piece;
            
            const result = manager.handleSpaceKey();
            
            this.game.selectedPiece = originalSelected;
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        if (manager.attack && typeof manager.attack === 'function') {
            const result = manager.attack(piece);
            if (result) recordAttack(piece.row, piece.col);
            return result;
        }
        
        return false;
    }

    spawnAllUnitTypes() {
        const unitTypes = [
            'civilian', 'strong_civilian', 'swift_civilian',
            'sword_warrior', 'spearman', 'archer', 'crossbowman',
            'knight', 'knight_apprentice', 'cavalry',
            'thrower', 'strongman', 'mage', 'healer',
            'axe_warrior', 'armor_destroyer', 'ballista'
        ];
        
        const midRow = Math.floor(this.game.gridSizeY / 2);
        const midCol = Math.floor(this.game.gridSizeX / 2);
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        
        let spawnedCount = 0;
        let currentRow = midRow;
        let currentCol = midCol - 10;
        if (currentCol < 0) currentCol = 0;
        
        for (const type of unitTypes) {
            const countPerType = type === 'ballista' ? 1 : 3;
            
            for (let i = 0; i < countPerType; i++) {
                let placed = false;
                let attempts = 0;
                const maxAttempts = 100;
                
                while (!placed && attempts < maxAttempts) {
                    const targetRow = currentRow + Math.floor(attempts / 20);
                    const targetCol = currentCol + (attempts % 20);
                    
                    if (targetRow < this.game.gridSizeY && targetCol >= 0 && targetCol < this.game.gridSizeX) {
                        const existingPiece = this.game.grid[targetRow][targetCol];
                        if (!existingPiece || existingPiece.isDead) {
                            if (existingPiece && existingPiece.isDead) {
                                this.game.grid[targetRow][targetCol] = null;
                            }
                            
                            const piece = this.game.placePiece(targetRow, targetCol, currentPlayer, type);
                            if (piece) {
                                placed = true;
                                spawnedCount++;
                                currentCol = targetCol + 1;
                                if (currentCol >= this.game.gridSizeX - 1) {
                                    currentCol = 0;
                                    currentRow++;
                                }
                            }
                        }
                    }
                    attempts++;
                }
            }
            
            currentCol += 2;
            if (currentCol >= this.game.gridSizeX - 3) {
                currentCol = 0;
                currentRow++;
            }
        }
        
        this.game.updateGameInfo();
        this.game.renderGrid();
        
        console.log(`已放置 ${spawnedCount} 个单位用于测试`);
    }

    destroy() {
        document.removeEventListener('keydown', this.boundHandleKeyDown);
    }
}

window.KeyboardHandler = KeyboardHandler;
