/**
 * GameInitManager - 游戏初始化管理器
 * 负责游戏启动时的各项初始化工作，包括网格渲染、基地初始化、单位放置、事件监听设置等
 */
class GameInitManager {
    constructor(game) {
        this.game = game;
    }
    
    /**
     * 执行游戏初始化的主方法
     * 按顺序调用各个初始化步骤
     * @param {boolean} skipRenderGrid - 是否跳过渲染网格（用于加载地图时）
     */
    initializeGame(skipRenderGrid = false) {
        // 地图/存档从 setGridData 载入时跳过下文的随机地形生成
        if (!skipRenderGrid) {
            this.game.renderGrid();
        }
        
        // 读档：基地/单位/迷雾/结构都已由 SaveManager.applySaveData 恢复，
        // 这里再跑一遍新开局的初始化会把基地血量重置、追加初始民夫、重置迷雾
        const loadedFromSave = !!this.game.loadedFromSave;
        
        if (!loadedFromSave) {
            if (this.game.gameMode === 'deployment') {
                if (this.game.pendingMapData && this.game.pendingMapData.units && this.game.pendingMapData.units.length > 0) {
                    this.initializeDeploymentModeWithUnits();
                } else {
                    this.initializeDeploymentMode();
                }
            } else {
                // 标准模式：按网格比例放置基地（而非硬编码 15/5/45）
                const W = this.game.gridSizeX;
                const H = this.game.gridSizeY;
                const midRow = Math.floor(H / 2);
                const p1Col = Math.max(3, Math.floor(W * 0.1));
                const p2Col = Math.min(W - 4, Math.floor(W * 0.9));
                this.initializePlayerBase(1, midRow, p1Col);
                this.initializePlayerBase(2, midRow, p2Col);
                this.initializeAll();
            }
        }
        
        this.game.cardManager.updateCardsDisplay();
        this.game.updateGameInfo();
        
        this.setupSliderBallListener();
        this.setupDebugManager();
        this.initializeActionManager();
        this.setupOperationListeners();
        this.setupDeathListener();
        
        if (loadedFromSave && this.game.isPreparationPhase) {
            this.restorePreparationPhaseUI();
        }

        // 迷雾：新开局要建雾层；读档时如果存档没带有效迷雾（雾层还没建），也补建一次
        // （否则标准/人机读档后视野系统整体失效，画面全亮）
        if (this.game.gameMode !== 'deployment' && this.game.fogOfWarManager) {
            const fog = this.game.fogOfWarManager;
            if (!loadedFromSave || !fog.canvas) {
                this.initializeFogOfWar();
            }
        }
        
        // 创建投影 0（主交互地图），替换原始锚点 #game-grid / #pieces-layer
        if (this.game.scrollingMap && this.game.projectionManager) {
            this.game.projectionManager.createPrimaryProjection();
        }
        
        // 录像录制：在单位放置完成后初始化（延迟一小帧确保所有单位已放好；服务端不需要）
        if (!this.game.isServerMode) {
            setTimeout(() => {
                if (this.game._initReplay) this.game._initReplay();
            }, 50);
        }
        // 阵型注册表：初始化/读档完成后先建一次（所有模式共用；后续移动/攻击会随检测刷新）
        if (this.game.formationManager && typeof this.game.formationManager.refreshRegistry === 'function') {
            this.game.formationManager.refreshRegistry();
        }
        this.delayedInitialization();
        this.resumeAITurnIfNeeded();
    }

    /**
     * 旧版本或外部导入的存档可能停在 AI 回合/AI 布阵阶段。
     * 读档初始化完成后补一次调度，避免 AI 不行动、人类操作又被回合校验拒绝造成软锁。
     * （新版本在 AI 回合/布阵阶段直接禁止手动存档。）
     */
    resumeAITurnIfNeeded() {
        const g = this.game;
        if (!g || !g.loadedFromSave || g.isOnlineMode || !g.gameActive) return;
        if (g.isPreparationPhase && typeof this._isAIDeploymentTurn === 'function' && this._isAIDeploymentTurn()) {
            setTimeout(() => {
                if (!g.isPreparationPhase || !g.gameActive) return;
                if (typeof this._isAIDeploymentTurn !== 'function' || !this._isAIDeploymentTurn()) return;
                if (g.aiDeploymentManager && typeof g.aiDeploymentManager.executeDeployment === 'function') {
                    g.aiDeploymentManager.executeDeployment();
                }
            }, 800);
            return;
        }
        const tr = g.turnManager;
        if (!tr || typeof tr._isAITurn !== 'function' || typeof tr._executeAITurn !== 'function') return;
        const pid = g.playerManager.currentPlayerId;
        if (!tr._isAITurn(pid)) return;
        setTimeout(() => {
            if (!g.gameActive || g.isPreparationPhase) return;
            if (g.playerManager.currentPlayerId !== pid) return;
            if (tr._aiTurnTimer) return;
            tr._aiTurnTimer = setTimeout(() => {
                tr._aiTurnTimer = null;
                tr._executeAITurn(pid);
            }, 900);
        }, 700);
    }

    initializeDeploymentModeWithUnits() {
        const mapUnits = this.game.pendingMapData.units;
        
        const unitPrices = {
            'civilian': 6, 'strong_civilian': 8, 'swift_civilian': 4,
            'thrower_civilian': 6, 'axe_warrior': 10, 'armor_destroyer': 4,
            'sword_warrior': 6, 'spearman': 7, 'strongman': 8,
            'shield_bearer': 12, 'archer': 6, 'crossbowman': 6,
            'cavalry': 16, 'knight': 36, 'knight_apprentice': 8,
            'healer': 32, 'ballista': 32, 'elephant_warrior': 100
        };
        
        let costP1 = 0, costP2 = 0;
        for (const u of mapUnits) {
            const price = unitPrices[u.type] || 0;
            if (u.player === 1) costP1 += price;
            else if (u.player === 2) costP2 += price;
        }
        
        const defaultGold = 1024;
        const presetGold = Math.max(defaultGold, costP1, costP2);
        
        this.game.deploymentConfig = this.game.deploymentConfig || {};
        this.game.deploymentConfig.initialGold = presetGold;
        this.game.deploymentConfig.actionPointIncrement = 16;

        this.game.playerManager.players[1].gold = presetGold - costP1;
        this.game.playerManager.players[2].gold = presetGold - costP2;
        this.game.playerManager.updatePlayerUI();

        for (const u of mapUnits) {
            // ★ 传入 direction 让 placePiece 中的 getUnitOccupiedCells 使用正确方向
            const dir = u.direction || (u.player === 1 ? 'right' : 'left');
            this.game.placePiece(u.row, u.col, u.player, u.type, dir);

            if (u.type === 'elephant_warrior' || u.type === 'ballista') {
                const piece = this.game.grid[u.row][u.col];
                if (piece) {
                    piece.direction = dir;
                }
            }
        }

        this.game.isPreparationPhase = false;
        this.game.preparationPhasePlayer = 1;
        this.game.player1PreparationComplete = true;
        this.game.player2PreparationComplete = true;

        this.game.playerManager.currentPlayerId = 1;
        this.game.playerManager.players[1].actionPoints = 16;
        this.game.playerManager.players[2].actionPoints = 0;
        this.game.playerManager.updatePlayerUI();
        
        if (this.game.buildingManager) {
            if (typeof this.game.buildingManager.exitDeleteMode === 'function') this.game.buildingManager.exitDeleteMode();
            this.game.buildingManager.exitBuildingMode();
            this.game.buildingManager.generateDeploymentPanel();
        }
        
        if (this.game.turnManager) {
            this.game.turnManager.resetAllManagersTurnUsage(2, 1);
        }
        
        if (this.game.displayManager) {
            this.game.displayManager.updateGameInfo();
        }
        
        eventBus.emit('preparation:complete');
    }
    
    initializeDeploymentMode() {
        if (!this.game.loadedFromSave) {
            const goldInput = document.getElementById('deployment-initial-gold');
            const apInput = document.getElementById('deployment-ap-increment');

            if (this.game.isOnlineMode) {
                if (goldInput && this.game.onlinePlayerId !== 1) {
                    goldInput.disabled = true;
                }
                if (apInput && this.game.onlinePlayerId !== 1) {
                    apInput.disabled = true;
                }
            }

            const MC = (typeof MatchConfig !== 'undefined') ? MatchConfig : (typeof window !== 'undefined' ? window.MatchConfig : null);
            // v3.1：排兵布阵只允许 512/1024，默认512；值已在开局前按本地选择/在线房主配置写入。
            const initialGold = MC ? MC.normalizeInitialGold(this.game.deploymentConfig && this.game.deploymentConfig.initialGold) : (Number(this.game.deploymentConfig && this.game.deploymentConfig.initialGold) === 1024 ? 1024 : 512);
            const apIncrement = apInput ? parseInt(apInput.value) || 8 : 8;

            this.game.deploymentConfig = this.game.deploymentConfig || {};
            this.game.deploymentConfig.initialGold = initialGold;
            this.game.deploymentConfig.actionPointIncrement = apIncrement;

            // 准备面板设置真正生效：修改初始金币按“已放置单位的已花费金币”重算双方余额；
            // 修改每回合行动点增量写入 deploymentConfig（后续 resetPlayerTurn 使用）。
            const goldGroup = document.getElementById('deployment-initial-gold');
            if (goldGroup && !goldGroup._prepSettingsBound) {
                goldGroup._prepSettingsBound = true;
                goldGroup.addEventListener('click', (ev) => {
                    const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-gold]') : null;
                    if (!btn || btn.disabled) return;
                    this.setDeploymentInitialGold(Number(btn.dataset.gold));
                });
            }
            if (apInput && !apInput._prepSettingsBound) {
                apInput._prepSettingsBound = true;
                apInput.addEventListener('change', () => {
                    if (this.game.isOnlineMode || this.game.loadedFromSave || this.game.preparationPhasePlayer !== 1) return;
                    let v = parseInt(apInput.value, 10);
                    if (!Number.isFinite(v)) v = 8;
                    v = Math.max(1, Math.min(20, v));
                    apInput.value = String(v);
                    this.game.deploymentConfig.actionPointIncrement = v;
                });
            }
            
            this.game.playerManager.players[1].gold = initialGold;
            this.game.playerManager.players[2].gold = initialGold;
            this.game.playerManager.updatePlayerUI();
            this.game.isPreparationPhase = true;
            this.game.preparationPhasePlayer = 1;
            this.game.player1PreparationComplete = false;
            this.game.player2PreparationComplete = false;
            // 在线排兵布阵：双方同时放置，不再按 P1→P2 轮流
            this.game.simultaneousPreparation = !!this.game.isOnlineMode;
            this.game.onlinePrepReadySent = false;
        }

        if (this.game.gameMode === 'deployment') {
            // 在线布阵即使是从快照/存档恢复，也必须启用双方同时布阵；
            // 否则 preparationPhasePlayer 仍停在 1，P2 客户端会把“轮到对方”而拒绝自己的放置。
            this.game.simultaneousPreparation = !!this.game.isOnlineMode;
        }

        if (this.game.isPreparationPhase) {
            const prepPlayer = (this.game.isOnlineMode && this.game.simultaneousPreparation)
                ? this.game.onlinePlayerId
                : this.game.preparationPhasePlayer;
            this.showPreparationPhaseUI(prepPlayer);
            this.highlightDeploymentZone(prepPlayer);
        }

        if (this.game.buildingManager) {
            this.game.buildingManager.generateDeploymentPanel();
            if (this.game.isPreparationPhase) {
                this.game.buildingManager.initializeDeploymentMode();
            } else {
                this.game.buildingManager.selectedDeploymentIndex = 0;
                this.game.buildingManager.updateDeploymentSelection();
            }
        }

        this.setupPreparationPhaseListeners();
    }
    
    /** v3.1 本地选金币档：仅P1未读档/非在线可切换；已花费超过目标档时拒绝并恢复当前档。 */
    setDeploymentInitialGold(raw) {
        if (this.game.isOnlineMode || this.game.loadedFromSave || this.game.preparationPhasePlayer !== 1) return false;
        const MC = (typeof MatchConfig !== 'undefined') ? MatchConfig : (typeof window !== 'undefined' ? window.MatchConfig : null);
        const v = MC ? MC.normalizeInitialGold(raw) : (Number(raw) === 1024 ? 1024 : 512);
        const spent = { 1: 0, 2: 0 };
        for (const h of (this.game.buildingManager && this.game.buildingManager.placementHistory) || []) {
            if (h && h.player) spent[h.player] += Number(h.cost) || 0;
        }
        const old = (this.game.deploymentConfig && this.game.deploymentConfig.initialGold) || 512;
        if (v < spent[1] || v < spent[2]) {
            try { if (typeof alert === 'function') alert('初始金币不能低于已经放置单位花费的金币，请先撤回单位再调整。'); } catch (_) {}
            this.syncInitialGoldButtons();
            return false;
        }
        this.game.deploymentConfig = this.game.deploymentConfig || {};
        this.game.deploymentConfig.initialGold = v;
        for (const pid of [1, 2]) this.game.playerManager.players[pid].gold = v - (spent[pid] || 0);
        this.game.playerManager.updatePlayerUI();
        if (this.game.updateGameInfo) this.game.updateGameInfo();
        if (this.game.buildingManager && this.game.buildingManager.updateDeploymentPanel) this.game.buildingManager.updateDeploymentPanel();
        this.syncInitialGoldButtons();
        return true;
    }

    /** 同步准备面板的 512/1024 按钮、只读状态与旧档(如2048)回显。 */
    syncInitialGoldButtons() {
        const group = typeof document !== 'undefined' ? document.getElementById('deployment-initial-gold') : null;
        if (!group) return;
        const MC = typeof MatchConfig !== 'undefined' ? MatchConfig : (typeof window !== 'undefined' ? window.MatchConfig : null);
        const cfg = this.game.deploymentConfig || {};
        const value = cfg.initialGold != null ? Number(cfg.initialGold) : (MC ? MC.DEFAULT_INITIAL_GOLD : 512);
        const valid = !!(MC ? MC.isValidInitialGold(value) : (value === 512 || value === 1024));
        const editable = !this.game.isOnlineMode && !this.game.loadedFromSave && this.game.preparationPhasePlayer === 1;
        for (const b of group.querySelectorAll('button[data-gold]')) {
            const on = valid && Number(b.dataset.gold) === value;
            b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.disabled = !editable || !valid;
        }
        const legacy = document.getElementById('deployment-gold-legacy');
        if (legacy) { legacy.hidden = valid; legacy.textContent = valid ? '' : ('旧档 ' + value); }
    }

    showPreparationPhaseUI(player) {
        const unitInfoContainer = document.getElementById('unit-info-container');

        if (unitInfoContainer) {
            unitInfoContainer.style.display = 'none';
        }

        // 准备阶段面板（初始金币/AP 增量/跳过准备阶段）。此前 HTML 内联 display:none
        // 没有任何 JS 把它显示出来，导致布阵/读档布阵时玩家看不到“跳过准备阶段”和设置。
        const prepUI = document.getElementById('preparation-phase-ui');
        if (prepUI) {
            const online = !!this.game.isOnlineMode && !this.game.hotseatOnlineTest;
            prepUI.style.display = online ? 'none' : 'block';
            if (!online) {
                const prepLabel = document.getElementById('preparation-phase-player');
                if (prepLabel) prepLabel.textContent = `玩家${player}`;
                const cfg = this.game.deploymentConfig || {};
                const goldInput = document.getElementById('deployment-initial-gold');
                const apInput = document.getElementById('deployment-ap-increment');
                const editable = Number(player) === 1 && !this.game.loadedFromSave;
                this.syncInitialGoldButtons();
                if (apInput) {
                    if (cfg.actionPointIncrement != null) apInput.value = String(cfg.actionPointIncrement);
                    apInput.disabled = !editable;
                }
            }
        }

        this.updateSliderBallForPreparation(player);
        this.clearAllDeploymentZoneHighlights();
        this.highlightDeploymentZone(player);

        // 布阵也要画迷雾：我方半区全可见、敌方半区全迷雾（不使用单位视野）
        if (this.game.fogOfWarManager) {
            if (!this.game.fogOfWarManager.canvas) {
                this.game.fogOfWarManager.initializeFog();
            } else {
                this.game.fogOfWarManager.updateFog();
            }
        }

        // 部署面板的单位图标按当前布阵玩家重新渲染（P2 布阵时不能还是 P1 的蓝色图标）
        if (this.game.gameMode === 'deployment' && this.game.isPreparationPhase && this.game.buildingManager) {
            this.game.buildingManager.generateDeploymentPanel();
        }

        this.syncOnlinePreparationReadyUI();
    }

    /** 在线排兵布阵：隐藏回合滑轨，显示「准备完成」面板 */
    syncOnlinePreparationReadyUI() {
        const onlineSimultaneous = !!(this.game.isOnlineMode && this.game.simultaneousPreparation);
        if (!onlineSimultaneous) return;
        const slider = document.querySelector('.turn-slider');
        if (slider) slider.style.display = 'none';
        const panel = document.getElementById('online-prep-ready-panel');
        if (panel) panel.style.display = 'block';
        this.updateOnlinePreparationReadyUI();
    }

    updateOnlinePreparationReadyUI() {
        if (!this.game.isOnlineMode || !this.game.simultaneousPreparation) return;
        const myId = Number(this.game.onlinePlayerId) === 2 ? 2 : 1;
        const oppId = myId === 1 ? 2 : 1;
        const myReady = myId === 1 ? !!this.game.player1PreparationComplete : !!this.game.player2PreparationComplete;
        const oppReady = oppId === 1 ? !!this.game.player1PreparationComplete : !!this.game.player2PreparationComplete;
        const cfgEl = document.getElementById('online-prep-config');
        if (cfgEl) { const gv = this.game.deploymentConfig && this.game.deploymentConfig.initialGold; cfgEl.textContent = gv != null ? ('初始金币 ' + gv + ' · 房主设定，双方同档，只读') : ''; }
        const status = document.getElementById('online-prep-ready-status');
        const btn = document.getElementById('online-prep-ready-btn');
        if (status) {
            status.textContent = myReady
                ? (oppReady ? '双方已准备，即将开始' : '我方已准备，等待对手…')
                : (oppReady ? '对手已准备，等待我方…' : '双方同时布阵，点击准备完成');
        }
        if (btn) {
            btn.disabled = myReady;
            btn.textContent = myReady ? '已准备，等待对手' : '准备完成';
        }
    }

    hideOnlinePreparationReadyUI() {
        if (!this.game.isOnlineMode || !this.game.simultaneousPreparation) return;
        const panel = document.getElementById('online-prep-ready-panel');
        if (panel) panel.style.display = 'none';
        const slider = document.querySelector('.turn-slider');
        if (slider) slider.style.display = '';
        const roundNumber = document.getElementById('round-number');
        if (roundNumber) {
            roundNumber.textContent = '1';
            roundNumber.style.fontSize = '';
            roundNumber.style.fontWeight = '';
        }
        const sliderBall = document.getElementById('slider-ball');
        if (sliderBall && !this.game.isPreparationPhase) {
            sliderBall.title = '';
            sliderBall.style.cursor = 'pointer';
        }
        this.game.onlinePrepReadySent = false;
    }

    sendOnlinePrepReady() {
        if (!this.game.isOnlineMode || !this.game.isPreparationPhase) return;
        const myId = Number(this.game.onlinePlayerId) === 2 ? 2 : 1;
        if (!this.hasPreparedBanner(myId)) return;
        if (this.game.onlinePrepReadySent) return;
        this.game.onlinePrepReadySent = true;
        if (this.game.onlineBattle && typeof this.game.onlineBattle.sendIntent === 'function') {
            this.game.onlineBattle.sendIntent({ type: 'prepReady' });
        }
        this.updateOnlinePreparationReadyUI();
    }

    /** 结束准备的前置：排兵布阵模式下必须已在己方半场放置存活军旗 */
    hasPreparedBanner(player) {
        if (this.game.gameMode !== 'deployment') return true;
        const fm = this.game.fortificationManager;
        const banner = fm && typeof fm.getBanner === 'function' ? fm.getBanner(player) : null;
        const alive = banner && !banner.isDead && !banner.isDestroyed && !banner.destroyed &&
            !(typeof banner.health === 'number' && banner.health <= 0);
        if (!alive) {
            if (this.game.displayManager && typeof this.game.displayManager.showMessage === 'function') {
                this.game.displayManager.showMessage('请先放置军旗，才能结束准备状态');
            }
            return false;
        }
        return true;
    }

    updateSliderBallForPreparation(player) {
        const roundNumber = document.getElementById('round-number');
        const sliderBall = document.getElementById('slider-ball');

        if (roundNumber) {
            roundNumber.textContent = 'P';
            roundNumber.style.fontSize = '14px';
            roundNumber.style.fontWeight = 'bold';
        }

        if (sliderBall) {
            sliderBall.style.cursor = 'pointer';
            sliderBall.title = `玩家${player}准备阶段 - 点击跳过`;
            // 注意：这里不再挂 onclick —— 点击入口统一在 setupSliderBallListener：
            // 准备阶段点它=跳过，战斗阶段点它=结束回合。两处都挂会让一次点击既 skip 又 endTurn，
            // 当年就是为了吞掉这多出来的一次 endTurn 才引入 justEndedPreparationPhase 那个补丁。
        }
    }

    hidePreparationPhaseUI() {
        const unitInfoContainer = document.getElementById('unit-info-container');

        if (unitInfoContainer) {
            unitInfoContainer.style.display = 'block';
        }
        const prepUI = document.getElementById('preparation-phase-ui');
        if (prepUI) prepUI.style.display = 'none';

        this.hideOnlinePreparationReadyUI();
        this.resetSliderBallAfterPreparation();
    }

    resetSliderBallAfterPreparation() {
        const roundNumber = document.getElementById('round-number');
        const sliderBall = document.getElementById('slider-ball');

        if (roundNumber) {
            roundNumber.textContent = '1';
            roundNumber.style.fontSize = '';
            roundNumber.style.fontWeight = '';
        }

        if (sliderBall) {
            sliderBall.title = '';
            sliderBall.onclick = null;
        }
    }
    
    setupPreparationPhaseListeners() {
    }
    
    skipPreparationPhase() {
        const currentPlayer = this.game.preparationPhasePlayer;

        if (this.game.isOnlineMode && currentPlayer !== this.game.onlinePlayerId) {
            return false;
        }

        // 3.0 新机制（2026-12-23）：排兵布阵必须先放置己方军旗，才能结束准备状态。
        // 本地热座、AI 布阵与在线（服务端另有同名校验）都走这里；AI 的 executeDeployment 会先放军旗。
        if (!this.hasPreparedBanner(currentPlayer)) return false;

        if (this.game.isOnlineMode && this.game.onlineBattle && this.game.onlineBattle.connected) {
            const saveData = this.game.saveManager.createSaveData('online_prep_skip');
            this.game.player1PreparationComplete = currentPlayer === 1 ? true : this.game.player1PreparationComplete;
            this.game.player2PreparationComplete = currentPlayer === 2 ? true : this.game.player2PreparationComplete;
            saveData.player1PreparationComplete = this.game.player1PreparationComplete;
            saveData.player2PreparationComplete = this.game.player2PreparationComplete;
            this.game.onlineBattle.sendPrepSkip(saveData);
        }

        if (currentPlayer === 1) {
            this.game.player1PreparationComplete = true;
            this.game.preparationPhasePlayer = 2;
            this.game.playerManager.currentPlayerId = 2;
            this.game.playerManager.updatePlayerUI();
            this.showPreparationPhaseUI(2);
            
            if (this.game.buildingManager) {
                this.game.buildingManager.exitBuildingMode();
                this.game.buildingManager.selectedDeploymentIndex = 0;
                this.game.buildingManager.updateDeploymentSelection();
                this.game.buildingManager.updateDeploymentPanel();
            }
            
            this.highlightDeploymentZone(2);

            if (this.game.aiDeploymentManager && this._isAIDeploymentTurn()) {
                setTimeout(() => {
                    this.game.aiDeploymentManager.executeDeployment();
                }, 300);
            }
        } else if (currentPlayer === 2) {
            this.game.player2PreparationComplete = true;
            this.endPreparationPhase();
        }
        return true;
    }
    
    _isAIDeploymentTurn() {
        // AI vs AI 模式：两个玩家都由 AI 部署
        if (this.game.aiVersusAi) {
            return this.game.isPreparationPhase;
        }
        return this.game.gameModeType === 'ai'
            && this.game.aiPlayerId === 2
            && this.game.isPreparationPhase
            && this.game.preparationPhasePlayer === 2;
    }

    endPreparationPhase() {
        // 防重入：布阵结束可能被「跳过按钮 + 滑轨点击 + 定时器」同时触发，
        // 重复执行会二次重置回合状态/AP，甚至把 AI 布阵排到战斗里再改 currentPlayerId
        if (!this.game.isPreparationPhase) return;
        this.game.isPreparationPhase = false;
        this.hidePreparationPhaseUI();
        this.clearAllDeploymentZoneHighlights();
        
        this.game.playerManager.currentPlayerId = 1;
        this.game.playerManager.players[1].actionPoints = 8;
        this.game.playerManager.players[2].actionPoints = 0;
        this.game.playerManager.updatePlayerUI();
        
        if (this.game.buildingManager) {
            this.game.buildingManager.exitBuildingMode();
            this.game.buildingManager.generateDeploymentPanel();
        }
        
        if (this.game.turnManager) {
            this.game.turnManager.resetAllManagersTurnUsage(2, 1);
        }
        
        if (this.game.displayManager) {
            this.game.displayManager.updateGameInfo();
        }

        // 布阵摆好的阵型要参与首回合移动折扣：进战斗前拍一次“回合开始阵型快照”
        if (this.game.detectFormationStatusForActionPoints) {
            this.game.detectFormationStatusForActionPoints();
        }

        // 布阵期间迷雾是关闭的（看不到基地/单位视野），进战斗第一帧就恢复
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.updateFog();
        }
        
        if (!this.game.isOnlineMode) this.game.turnManager?.focusTurn?.(1);
        this.game.mercenaryManager?.begin();

        // 开发者选定公共事件：进入战斗第一刻立即翻开，无需等待第3轮或占星。
        try { const pe=this.game.publicEventManager; if (pe && pe.isV32() && pe.state.forcedEvent && !pe.state.pending) pe.startEvent({source:'developer'}); } catch (_) {}
        eventBus.emit('preparation:complete');
    }
    
    clearAllDeploymentZoneHighlights() {
        const line = document.getElementById('deployment-mid-line');
        if (line) {
            line.remove();
        }
    }
    
    highlightDeploymentZone(player) {
        this.clearAllDeploymentZoneHighlights();
        
        const gridSizeX = this.game.gridSizeX;
        const gridSizeY = this.game.gridSizeY;
        const midCol = Math.floor(gridSizeX / 2);
        
        // 滚筒地图：部署中线挂到投影 0 的网格（#game-grid 已被隐藏）
        let gridElement = null;
        if (this.game.scrollingMap && this.game.projectionManager) {
            const proj0 = this.game.projectionManager.getProjection(0);
            if (proj0) gridElement = proj0.gridEl;
        }
        if (!gridElement) gridElement = document.getElementById('game-grid');
        if (!gridElement) return;
        
        const cellSize = 30;
        const gap = 2;
        
        const line = document.createElement('div');
        line.id = 'deployment-mid-line';
        line.style.position = 'absolute';
        line.style.left = (midCol * (cellSize + gap)) + 'px';
        line.style.top = '0';
        line.style.width = '2px';
        line.style.height = (gridSizeY * (cellSize + gap)) + 'px';
        line.style.backgroundColor = '#ff4444';
        line.style.zIndex = '1000';
        line.style.pointerEvents = 'none';
        
        gridElement.style.position = 'relative';
        gridElement.appendChild(line);
    }
    
    /**
     * 设置回合结束滑块按钮监听器
     */
    setupSliderBallListener() {
        const sliderBall = document.getElementById('slider-ball');
        if (sliderBall) {
            sliderBall.addEventListener('click', () => {
                // 滑轨是唯一的「结束回合」入口；准备阶段点它则是「跳过布阵」
                if (this.game.isPreparationPhase) {
                    this.skipPreparationPhase();
                    return;
                }
                this.game.endTurn();
            });
        }

        // 在线排兵布阵的「准备完成」按钮
        const readyButton = document.getElementById('online-prep-ready-btn');
        if (readyButton) {
            readyButton.addEventListener('click', () => {
                if (!this.game.isPreparationPhase) return;
                this.sendOnlinePrepReady();
            });
        }

        // 布阵阶段面板上的「跳过」按钮（此前没有任何监听，是个死按钮）
        const skipButton = document.getElementById('preparation-skip-button');
        if (skipButton) {
            skipButton.addEventListener('click', () => {
                if (this.game.isPreparationPhase) this.skipPreparationPhase();
            });
        }
        
        const upgradeBaseButton = document.getElementById('upgrade-base-button');
        if (upgradeBaseButton) {
            upgradeBaseButton.addEventListener('click', () => {
                if (this.game.keyboardHandler) {
                    this.game.keyboardHandler.handleBaseUpgrade();
                }
            });
        }
    }
    
    /**
     * 初始化调试管理器的事件监听
     */
    setupDebugManager() {
        if (this.game.debugManager) {
            this.game.debugManager.setupEventListeners();
        }
    }
    
    /**
     * 初始化行动管理器（招募、抽卡等）
     */
    initializeActionManager() {
        if (this.game.actionManager) {
            this.game.actionManager.setupListeners();
        }
        if (this.game.buildingManager) {
            this.game.buildingManager.setupListeners();
        }
    }
    
    /**
     * 设置操作监听器
     * 监听游戏操作事件，触发相应的处理逻辑
     */
    setupOperationListeners() {
        this.game.onOperation((operationType, data) => {
            this.game.removeDeadUnits();
        });
    }
    
    /**
     * 设置单位死亡监听器
     * 当单位死亡时更新投掷手的最近敌人显示
     */
    setupDeathListener() {
        eventBus.on('piece:death', ({ piece, attacker, damage, row, col, player, type }) => {
            this.game.throwerManager.updateNearestEnemyDisplay();
        });
    }
    
    /**
     * 初始化战争迷雾
     */
    /**
     * 读档落在布阵/准备阶段时，把布阵 UI（面板、半区高亮、跳过按钮）恢复到可继续操作的状态。
     * 新开局走 initializeDeploymentMode()/initializeAll() 会做这些；读档为不重置单位会跳过它们，
     * 结果布阵存档读进来后玩家找不到放兵面板，看起来像「读档坏了」。
     */
    restorePreparationPhaseUI() {
        const game = this.game;
        try {
            if (game.gameMode === 'deployment' && game.buildingManager) {
                // initializeDeploymentMode 内部会按 loadedFromSave 跳过金币/配置重置，只恢复布阵面板与监听
                this.initializeDeploymentMode();
                // 布阵阶段的滑轨/回合数字要显示成 "P"，不能显示成回合数
                this.updateSliderBallForPreparation(game.preparationPhasePlayer || 1);
                return;
            }
            const player = game.preparationPhasePlayer || 1;
            this.showPreparationPhaseUI(player);
            this.setupPreparationPhaseListeners();
            if (game.buildingManager) {
                game.buildingManager.generateDeploymentPanel();
                game.buildingManager.updateDeploymentPanel();
            }
            if (typeof game.updateRecruitButton === 'function') game.updateRecruitButton();
            game.playerManager.updatePlayerUI();
            // updatePlayerUI 会把 round-number 改回数字，准备阶段要重新标成 "P"
            this.updateSliderBallForPreparation(player);
            if (game.displayManager && game.displayManager.updateGameInfo) game.displayManager.updateGameInfo();
        } catch (err) {
            console.warn('[读档] 恢复布阵 UI 失败:', err.message);
        }
    }

    initializeFogOfWar() {
        if (this.game.fogOfWarManager) {
            this.game.fogOfWarManager.initializeFog();
        }
    }
    
    /**
     * 延迟初始化
     * 在游戏主流程完成后执行，检测阵型状态和攻击范围
     */
    delayedInitialization() {
        // 服务端由 AuthoritativeMatch 统一做一次规则刷新，避免 setTimeout 延迟/重复扫图
        if (this.game.isServerMode) return;
        setTimeout(() => {
            if (this.game.loadedFromSave) {
                // 读档：formationStatus/formations 与 turnStartFormationStatus/turnStartFormations
                // 已从存档恢复；这里只刷新阵型注册表与投掷者攻击范围，不能重跑检测：
                // 1) detectFormationStatusForActionPoints 会覆盖回合开始阵型快照（长蛇阵折扣错）；
                // 2) checkAllFormations/checkForAttacks 会自动执行民夫/健壮/楔形等阵型攻击，
                //    读档 100ms 后凭空再结算一次伤害；门禁也可能在首次 refresh 后才恢复。
                if (this.game.formationManager && typeof this.game.formationManager.refreshRegistry === 'function') {
                    this.game.formationManager.refreshRegistry();
                }
                if (this.game.throwerManager) {
                    try {
                        this.game.throwerManager.checkThrowerFormations();
                        this.game.throwerManager.updateNearestEnemyDisplay();
                    } catch (_) { /* 读档视觉刷新失败不影响规则状态 */ }
                }
                return;
            }
            this.game.detectFormationStatusForActionPoints();
            this.game.detectFormationStatusAtTurnStart();
            this.game.checkForAttacks();
        }, 100);
    }
    
    /**
     * 初始化所有游戏元素
     */
    initializeAll() {
        this.initializePlayerBases();
        this.initializeCivilians();
    }
    
    /**
     * 初始化玩家基地
     * 创建双方基地、更新血条显示、创建初始训练营
     */
    initializePlayerBases() {
        const W = this.game.gridSizeX;
        const H = this.game.gridSizeY;
        const midRow = Math.floor(H / 2);
        // 按比例计算基地位置（5/50=0.1, 45/50=0.9）
        const p1Col = Math.max(3, Math.floor(W * 0.1));
        const p2Col = Math.min(W - 4, Math.floor(W * 0.9));
        
        this.game.structureManager.initializeBase(1, midRow, p1Col);
        this.game.structureManager.initializeBase(2, midRow, p2Col);
        
        this.game.healthBarController.updateBaseHealthBar(1);
        this.game.healthBarController.updateBaseHealthBar(2);
        
        this.game.structureManager.updateBaseUpgradeDisplay(this.game.structureManager.getBase(1));
        this.game.structureManager.updateBaseUpgradeDisplay(this.game.structureManager.getBase(2));
        
        // 训练营：向内缩约 14%，上下错开 3 格
        const inset = Math.max(2, Math.floor(W * 0.14));
        const rowOff = Math.min(3, Math.floor(H * 0.1));
        this.game.structureManager.createTrainingCamp(1, midRow - rowOff, p1Col + inset);
        this.game.structureManager.createTrainingCamp(1, midRow + rowOff, p1Col + inset);
        this.game.structureManager.createTrainingCamp(2, midRow - rowOff, p2Col - inset);
        this.game.structureManager.createTrainingCamp(2, midRow + rowOff, p2Col - inset);
    }
    
    /**
     * 初始化初始平民单位
     * 在双方基地周围放置初始的平民单位
     */
    initializeCivilians() {
        const W = this.game.gridSizeX;
        const H = this.game.gridSizeY;
        const midRow = Math.floor(H / 2);
        const p1Col = Math.max(3, Math.floor(W * 0.1));
        const p2Col = Math.min(W - 4, Math.floor(W * 0.9));
        const spread = Math.min(3, Math.floor(W * 0.06)); // ~3 on 50-wide
        const rowSpread = Math.min(3, Math.floor(H * 0.1));
        
        const player1Positions = [];
        const player2Positions = [];
        for (let dr = -rowSpread; dr <= rowSpread; dr += 2 * rowSpread) {
            for (let dc = -spread; dc <= spread; dc++) {
                const r = midRow + dr;
                const c = p1Col + dc;
                if (r >= 0 && r < H && c >= 0 && c < W) {
                    player1Positions.push([r, c]);
                }
                const r2 = midRow + dr;
                const c2 = p2Col + dc;
                if (r2 >= 0 && r2 < H && c2 >= 0 && c2 < W) {
                    player2Positions.push([r2, c2]);
                }
            }
        }
        
        for (const [row, col] of player1Positions) {
            this.game.placePiece(row, col, 1, 'civilian');
        }
        for (const [row, col] of player2Positions) {
            this.game.placePiece(row, col, 2, 'civilian');
        }
    }
    
    /**
     * 初始化玩家基地高亮区域
     * @param {number} player - 玩家ID
     * @param {number} centerRow - 基地中心行
     * @param {number} centerCol - 基地中心列
     */
    initializePlayerBase(player, centerRow, centerCol) {
        const startRow = centerRow - 2;
        const startCol = centerCol - 2;
        this.game.structureManager.addBaseHighlight(player, startRow, startCol, 5, 5);
    }
}

window.GameInitManager = GameInitManager;
