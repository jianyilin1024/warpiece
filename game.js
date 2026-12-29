/** 玩家可感知的事件类型：命中/攻击类事件会进 BUG 快照的「最近操作」（伤害/死亡不单独算一步） */
const PLAYER_OPERATION_EVENTS = new Set([
    'attack', 'archer_attack', 'crossbowman_attack', 'healer_attack', 'mage_attack',
    'ballista_attack', 'thrower_attack', 'hexagram', 'teleport', 'card_used'
]);

class WarPieceGame {
    constructor() {
        this.operationListeners = [];
        this.skipModeSelection = false;
        this.onlineBattle = null;
        this.isOnlineMode = false;
        this.onlinePlayerId = null;
        this.onlineSync = null;
        this.authorityMode = false;   // 在线对战：以服务端权威判定为准
        this.aiSpeedMultiplier = 1;
        this.aiAccelerated = false;
        // BUG 速记用：最近的操作流水（玩家操作/攻击事件/出牌），只保留最近 20 条
        this.recentOperations = [];
        this.failedOperations = [];
        this._operationSeq = 0;
    }

    /**
     * 记录一条「玩家可感知的操作」，供 BUG 速记快照附带「前五次操作」。
     * 只做摘要，不存对象引用（避免快照里出现循环结构）。
     */
    recordOperation(type, detail) {
        try {
            const entry = Object.assign({
                seq: ++this._operationSeq,
                at: new Date().toISOString(),
                type: String(type || 'unknown'),
                player: this.playerManager ? this.playerManager.currentPlayerId : null,
                round: this.turnManager ? this.turnManager.roundNumber : null,
                phase: this.isPreparationPhase ? 'preparation' : 'battle'
            }, detail || {});
            // 同一种操作在 400ms 内对同一格只记一次（攻击事件和 replay 记录可能成对出现）
            const last = this.recentOperations[this.recentOperations.length - 1];
            if (last && last.type === entry.type &&
                last.row === entry.row && last.col === entry.col &&
                Math.abs(Date.parse(entry.at) - Date.parse(last.at)) < 400) {
                return;
            }
            this.recentOperations.push(entry);
            if (this.recentOperations.length > 20) this.recentOperations.shift();
        } catch (_) { /* 快照辅助信息，失败不影响游戏 */ }
    }

    /** 取最近 n 条操作（BUG 速记默认取 5 条） */
    getRecentOperations(n) {
        return (this.recentOperations || []).slice(-(Number(n) || 5));
    }

    /** 记录一次失败/被拒操作（BUG 快照要能看到“我尝试过什么但没成功”） */
    recordFailedOperation(type, detail) {
        try {
            const d = detail || {};
            let intent = null;
            try { intent = d.intent ? JSON.parse(JSON.stringify(d.intent)) : null; } catch (_) { intent = null; }
            this.failedOperations.push({
                at: new Date().toISOString(),
                type: String(type || 'FAILED').slice(0, 40),
                code: d.code != null ? String(d.code).slice(0, 80) : null,
                error: d.error != null ? String(d.error).slice(0, 300) : null,
                message: d.message != null ? String(d.message).slice(0, 300) : null,
                intentType: d.intentType != null ? String(d.intentType).slice(0, 40) : null,
                intent
            });
            if (this.failedOperations.length > 20) this.failedOperations.shift();
        } catch (_) { /* 快照辅助信息，失败不影响游戏 */ }
    }

    getRecentFailedOperations(n) {
        return (this.failedOperations || []).slice(-(Number(n) || 5));
    }

    /** 把事件数据压成快照可读的小对象（不塞入整颗棋子对象） */
    _summarizeEventData(data) {
        const out = {};
        if (!data || typeof data !== 'object') return out;
        for (const key of ['targetRow', 'targetCol', 'row', 'col', 'centerRow', 'centerCol', 'attackingPlayer', 'attackType', 'cardId', 'index']) {
            if (data[key] !== undefined) out[key] = data[key];
        }
        if (data.piece && typeof data.piece === 'object') {
            out.piece = {
                type: data.piece.type, player: data.piece.player,
                row: data.piece.row, col: data.piece.col
            };
        }
        if (Array.isArray(data.attackPositions)) out.attackCount = data.attackPositions.length;
        if (Array.isArray(data.selectedPieces)) out.selectedCount = data.selectedPieces.length;
        // 统一成 row/col 便于和「移动/攻击」操作放在一起看（目标坐标也保留原字段）
        if (out.row === undefined && out.targetRow !== undefined) out.row = out.targetRow;
        if (out.col === undefined && out.targetCol !== undefined) out.col = out.targetCol;
        if (out.row === undefined && out.centerRow !== undefined) out.row = out.centerRow;
        if (out.col === undefined && out.centerCol !== undefined) out.col = out.centerCol;
        return out;
    }
    
    updateLoadingProgress(text, progress) {
        const loadingText = document.getElementById('loading-text');
        const progressBar = document.getElementById('loading-progress-bar');
        if (loadingText) loadingText.textContent = text;
        if (progressBar) progressBar.style.width = progress + '%';
    }
    
    hideLoadingScreen() {
        const loadingScreen = document.getElementById('loading-screen');
        const gameArea = document.getElementById('game-area');
        if (loadingScreen) {
            loadingScreen.classList.add('fade-out');
            setTimeout(() => {
                loadingScreen.style.display = 'none';
            }, 500);
        }
        if (gameArea) {
            gameArea.style.display = 'flex';
        }
    }
    
    async initialize() {
        try {
            this.resourceLoader = new ResourceLoader();
            this.resourceLoader.setProgressCallback((text, progress) => {
                this.updateLoadingProgress(text, progress);
            });
            
            const resources = await this.resourceLoader.loadAll();
            
            this.updateLoadingProgress('正在初始化管理器...', 70);
            this.managerLoader = new ManagerLoader(this);
            this.managerLoader.loadAllManagers();
            
            this.nameManager.setNameList(resources.nameList);
            
            const urlParams = new URLSearchParams(window.location.search);
            const loadFromFile = urlParams.get('loadFromFile');
            const loadMapFromFile = urlParams.get('loadMapFromFile');

            // 联机对局刷新页面时，sessionStorage 里的地图已被上一次加载消费掉：
            // 按开局时记下的地图名回服务器再取一份，保证刷新后仍是同一张图
            const isOnline = urlParams.get('online') === 'true' || sessionStorage.getItem('online_battle_active') === 'true';
            if (isOnline && loadMapFromFile && !sessionStorage.getItem('load_map_data')) {
                await this.restoreOnlineMap();
            }

            this.pendingMapData = null;

            // ── 本机刷新自动续玩（2026-12-20）────────────────────────────────────
            // 仅当本次导航是 reload、且没有“新的待读存档/地图数据”时，才恢复上一局自动快照。
            // 正常从开始页点“开始新游戏/读取存档/读取地图”属于 navigate，不会误恢复旧局。
            let autoResumeConsumed = false;
            try {
                const hasFreshSaveData = !!loadFromFile && !!sessionStorage.getItem('load_save_data');
                const hasFreshMapData = !!loadMapFromFile && !!sessionStorage.getItem('load_map_data');
                const auto = (!isOnline && !hasFreshSaveData && !hasFreshMapData && window.LocalAutoResume) ? window.LocalAutoResume : null;
                if (auto && typeof auto.isReloadNavigation === 'function' && auto.isReloadNavigation()) {
                    const autoCompact = auto.readCompact();
                    if (autoCompact) {
                        const autoSaveData = this._decodeSaveData(autoCompact);
                        if (!autoSaveData) throw new Error('自动续玩快照格式无效');
                        this.saveManager.applySaveData(autoSaveData);
                        this.loadedFromSave = true;
                        this.resumedFromAutoResume = true;
                        this.skipModeSelection = true;
                        autoResumeConsumed = true;
                        // 清理 ?loadFromFile=true 等一次性查询串：自动续玩已接管，后续刷新无需依赖一次性 session 数据
                        try {
                            if (window.history && typeof window.history.replaceState === 'function' && window.location.search) {
                                window.history.replaceState({}, '', window.location.pathname);
                            }
                        } catch (_) { /* ignore */ }
                        console.log('[AutoResume] 已从本机刷新快照恢复：', {
                            round: this.turnManager ? this.turnManager.roundNumber : null,
                            current: this.playerManager ? this.playerManager.currentPlayerId : null,
                            mode: this.gameMode, gameModeType: this.gameModeType,
                            width: this.gridSizeX, height: this.gridSizeY
                        });
                    }
                }
            } catch (autoErr) {
                console.warn('[AutoResume] 自动续玩恢复失败，已清除快照并继续正常流程：', autoErr && autoErr.message);
                autoResumeConsumed = false;
                this.loadedFromSave = false;
                this.resumedFromAutoResume = false;
                this.skipModeSelection = false;
                try { if (window.LocalAutoResume) window.LocalAutoResume.clear(); } catch (_) { /* ignore */ }
            }

            if (!autoResumeConsumed) {
                if (loadFromFile) {
                    this.updateLoadingProgress('正在加载存档...', 85);
                    const saveDataJson = sessionStorage.getItem('load_save_data');
                    if (saveDataJson) {
                        try {
                            const saveData = this._decodeSaveData(saveDataJson);
                            if (!saveData) throw new Error('存档格式无法识别（既不是紧凑存档也不是展开存档）');
                            this.saveManager.applySaveData(saveData);
                            this.loadedFromSave = true;
                            sessionStorage.removeItem('load_save_data');
                            sessionStorage.removeItem('load_map_name');
                            this.skipModeSelection = true;
                        } catch (e) {
                            console.error('加载存档失败:', e);
                            this.lastLoadError = e.message;
                            this._failSaveLoad(e && e.message ? e.message : '读取存档失败');
                            return;
                        }
                    } else {
                        console.warn('找不到存档数据');
                        this.lastLoadError = '没有找到存档数据';
                        this._failSaveLoad('没有找到待读取的存档数据（链接或缓存已失效），请重新选择存档');
                        return;
                    }
                } else if (loadMapFromFile) {
                    this.updateLoadingProgress('正在加载地图...', 85);
                    const mapDataJson = sessionStorage.getItem('load_map_data');
                    const mapMode = sessionStorage.getItem('load_map_mode');
                    if (mapDataJson) {
                        try {
                            const format = SaveCodec.detectFormat(mapDataJson);
                            const mapData = SaveCodec.decode(mapDataJson, format);
                            this.gridSizeX = mapData.width;
                            this.gridSizeY = mapData.height;
                            this.gridManager.setGridData(mapData.cells);
                            this.pendingMapData = mapData;
                            // 优先用发起读取时传入的地图名（存档库文件夹名）；旧流程没有时用地图文件内名称
                            this.mapName = String(sessionStorage.getItem('load_map_name') || mapData.name || '').trim();
                            sessionStorage.removeItem('load_map_data');
                            sessionStorage.removeItem('load_map_mode');
                            sessionStorage.removeItem('load_map_name');
                        
                            if (mapMode === 'standard' || mapMode === 'deployment') {
                                this.gameMode = mapMode;
                                this.skipModeSelection = true;
                            }
                            if (mapData.units && mapData.units.length > 0) {
                                this.gameMode = 'deployment';
                                this.skipModeSelection = true;
                            }
                        } catch (e) {
                            console.error('加载地图失败:', e);
                            this._failSaveLoad('地图加载失败，' + e.message);
                            return;
                        }
                    } else {
                        this._failSaveLoad('找不到地图数据，请重新选择文件');
                        return;
                    }
                }

            }
            const isOnlineMode = isOnline;
            if (isOnlineMode) {
                this.isOnlineMode = true;
                this.onlinePlayerId = parseInt(sessionStorage.getItem('online_player_id') || '1');
                // v3.1：房主选定的初始金币随 game_start 写入本机暂存；服务器快照/续玩会以权威 deploymentConfig 再对齐。
                try {
                    const onlineGoldRaw = sessionStorage.getItem('online_initial_gold');
                    const onlineGold = Number(onlineGoldRaw);
                    if (onlineGoldRaw != null && Number.isFinite(onlineGold) && onlineGold >= 0) {
                        this.deploymentConfig = Object.assign({}, this.deploymentConfig || {}, { initialGold: Math.floor(onlineGold) });
                    }
                } catch (_) { /* ignore */ }
                // online_player_id / online_room_id 保留：刷新页面时 setupOnlineBattle 要用它们坐回原座位
                sessionStorage.removeItem('online_battle_active');

                this.setupOnlineBattle();
            }
            
            // 读取游戏模式（热座/人机/在线/AI对战）
            const gameMode = sessionStorage.getItem('game_mode');
            const aiPlayer = sessionStorage.getItem('ai_player');
            if (gameMode) {
                console.log(`[Game] 游戏模式: ${gameMode}, AI玩家: ${aiPlayer || '无'}`);
                this.gameModeType = gameMode;
                if (gameMode === 'ai_vs_ai') {
                    this.aiVersusAi = true;
                    this.aiPlayerId = 0; // 两个都是 AI
                } else if (aiPlayer) {
                    this.aiPlayerId = parseInt(aiPlayer);
                }
            }

            const gameStartMode = sessionStorage.getItem('game_start_mode');
            if (gameStartMode === 'deployment') {
                this.gameMode = 'deployment';
                this.skipModeSelection = true;
            }
            sessionStorage.removeItem('game_start_mode');
            
            this.updateLoadingProgress('正在设置事件监听...', 95);
            this.setupEventListeners();
            this.setupSaveButton();
            this.setupSurrenderButton();
            
            this.updateLoadingProgress('加载完成!', 100);
            // 留一帧让“加载完成”画出来即可；原来等 300ms 是白等（线上慢网时更明显）
            await new Promise(resolve => setTimeout(resolve, 60));
            
            this.hideLoadingScreen();
            
            // 主页已完成地图设置。仅新局进入选卡，读档、预置单位地图、联机沿用原入口。
            const randomRequest = sessionStorage.getItem('random_map_options');
            sessionStorage.removeItem('random_map_options');
            if (!isOnline && !this.loadedFromSave && this.pendingMapData && !this.pendingMapData.units?.length) {
                const res = await this.showLoadoutSelection();
                if (!res || res.cancelled) { window.location.href = 'start.html'; return; }
                this.rulesVersion = '3.2';
                if (this.mercenaryManager) this.mercenaryManager.enabled = true;
            }
            if (this.skipModeSelection) {
                const gameArea = document.getElementById('game-area');
                if (gameArea) gameArea.style.display = 'flex';
                const skipRenderGrid = this.pendingMapData !== null || this.loadedFromSave;
                this.initializeGame(skipRenderGrid);
            } else {
                this.showModeSelection();
                if (!isOnline && randomRequest && !loadFromFile && !loadMapFromFile) {
                    const request = JSON.parse(randomRequest);
                    window.RandomMapOptions.setSize(request.width, request.height);
                    window.RandomMapOptions.setWeights(request.weights);
                    await this.beginLoadoutSelectionAndStart();
                    if (!this.gameActive && !this.isPreparationPhase) window.location.href = 'start.html';
                }
            }
            
        } catch (error) {
            console.error('游戏初始化失败:', error);
            this.updateLoadingProgress('加载失败: ' + error.message, 100);
        }
    }
    
    /**
     * 解码存档：兼容紧凑字符串（_v 3.0）、base64、以及已展开的对象
     * （本地文件导入 / 旧版本导出的 .warpiece.json 可能是展开对象）
     */
    _decodeSaveData(raw) {
        if (!raw) return null;
        if (typeof raw === 'object') {
            return (raw.type !== 'map_editor_save' && SaveCodec.validate(raw, 'game_save')) ? raw : null;
        }
        let decoded = null;
        try {
            const format = SaveCodec.detectFormat(raw);
            decoded = SaveCodec.decode(raw, format);
            if (decoded && decoded.type !== 'map_editor_save' && SaveCodec.validate(decoded, 'game_save')) return decoded;
        } catch (_) { /* 继续尝试按展开格式解析 */ }
        try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.type !== 'map_editor_save' && SaveCodec.validate(parsed, 'game_save')) return parsed;
        } catch (_) { /* ignore */ }
        return null;
    }

    /** 读档失败：不落到模式选择/半初始化对局；回主菜单显示可读错误 */
    _failSaveLoad(message) {
        const msg = String(message || '读取存档失败');
        this.lastLoadError = msg;
        try { if (typeof window !== 'undefined' && window.LocalAutoResume && window.LocalAutoResume.clear) window.LocalAutoResume.clear(); } catch (_) { /* ignore */ }
        try { sessionStorage.removeItem('load_save_data'); } catch (_) { /* ignore */ }
        try { sessionStorage.setItem('save_load_error', msg); } catch (_) { /* ignore */ }
        try {
            if (typeof window !== 'undefined' && window.location && typeof window.location.replace === 'function') {
                window.location.replace('start.html');
            }
        } catch (_) { /* ignore */ }
    }

    showModeSelection() {
        const loadingScreen = document.getElementById('loading-screen');
        const modeScreen = document.getElementById('mode-selection-screen');
        
        if (loadingScreen) loadingScreen.style.display = 'none';
        if (modeScreen) modeScreen.style.display = 'flex';
        
        const standardBtn = document.getElementById('standard-mode-btn');
        const deploymentBtn = document.getElementById('deployment-mode-btn');
        
        // 经营模式入口隐藏（仅保留内部旧路径）；v3.1 起模式页不再让玩家选模式，只保留「进入选卡」。
        // 注意是「隐藏」不是删除：旧存档/旧测试仍可通过内部路径进入标准模式；
        // 界面上按钮不可见、不可聚焦、不参与 Tab 顺序。
        if (standardBtn) {
            standardBtn.style.display = 'none';
            standardBtn.setAttribute('aria-hidden', 'true');
            standardBtn.tabIndex = -1;
            standardBtn.onclick = () => {
                this.gameMode = 'standard';
                this.startGame();
            };
        }

        this._bindDeploymentGoldChoice();

        if (deploymentBtn) {
            deploymentBtn.onclick = () => {
                if (this._loadoutFlowBusy) return;
                this.gameMode = 'deployment';
                // 不再直接 startGame：先进入「战前选卡」界面（选满 6+4 确认后再开局）
                this.beginLoadoutSelectionAndStart();
            };
        }
    }

    /** v3.1 本地战前金币 512/1024 分段按钮：默认512，页面选择只写 sessionStorage，确认开局时读入。 */
    _bindDeploymentGoldChoice() {
        try {
            const M = (typeof window !== 'undefined' && window.MatchConfig) || null;
            const group = typeof document !== 'undefined' ? document.getElementById('deployment-gold-choice') : null;
            if (!M || !group) return;
            const sync = () => {
                const selected = M.readLocalInitialGold();
                for (const b of group.querySelectorAll('button[data-initial-gold]')) {
                    const on = Number(b.dataset.initialGold) === selected;
                    b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
                }
                const hint = document.getElementById('deployment-gold-hint');
                if (hint) hint.textContent = selected === 1024 ? '已选 1024 · 双方同档 · 开局后不可改' : '默认 512 · 双方同档 · 开局后不可改';
            };
            if (!group._goldBound) {
                group._goldBound = true;
                group.addEventListener('click', (ev) => {
                    const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-initial-gold]') : null;
                    if (!btn || btn.disabled) return;
                    M.writeLocalInitialGold(Number(btn.dataset.initialGold));
                    sync();
                });
            }
            sync();
        } catch (_) { /* 无 DOM/旧界面安全跳过 */ }
    }

    /**
     * 模式页点击「排兵布阵」后的选卡入口：
     *  - 热座：P1 选卡 → 隐私交接遮罩 → P2 选卡 → 开局；
     *  - 人机：玩家选卡 → AI 公开选卡 → 开局；
     *  - AI 对战：双方自动公开选卡 → 直接开局；
     *  - 取消：回到模式选择页。
     * 选卡结果由 LoadoutSelection 写入 sessionStorage（wp_deployment_loadouts），
     * startGame → initializeGame 时读取并写入 game.deploymentConfig.loadouts。
     */
    async beginLoadoutSelectionAndStart() {
        if (this._loadoutFlowBusy) return;
        this.gameMode = 'deployment';
        const mode = this.aiVersusAi ? 'ai_vs_ai'
            : ((this.gameModeType === 'ai' || this.aiPlayerId) ? 'ai' : 'hotseat');

        if (mode === 'ai_vs_ai') {
            // 两个 AI：自动各选 12 项（不展示给任何人），直接开局
            const DL = (typeof window !== 'undefined') ? window.DeploymentLoadout : null;
            if (DL) {
                try { DL.writeStoredLoadouts({ 1: DL.chooseAILoadout(1), 2: DL.chooseAILoadout(2) }); } catch (_) { /* ignore */ }
            }
            this.startGame();
            return;
        }

        this._loadoutFlowBusy = true;
        let res = null;
        try {
            res = await this.showLoadoutSelection({ mode });
        } finally {
            this._loadoutFlowBusy = false;
        }
        if (!res || res.cancelled) return;   // 取消选卡：留在模式选择页
        this.startGame();
    }

    /**
     * 打开选卡界面（可供 root / 在线流程 / 测试直接调用）。
     * @param {object} options { mode?:'hotseat'|'ai'|'ai_vs_ai'|'online', playerId?:number, ... }
     * @returns {Promise<{loadouts?:object, cancelled?:boolean}>}
     */
    async showLoadoutSelection(options = {}) {
        const LS = (typeof window !== 'undefined') ? window.LoadoutSelection : null;
        if (!LS || typeof LS.open !== 'function') {
            console.warn('[Loadout] 选卡界面未加载（ui/loadout_selection.js），跳过选卡');
            return { cancelled: true, unavailable: true };
        }
        const mode = options.mode || (this.aiVersusAi ? 'ai_vs_ai'
            : ((this.gameModeType === 'ai' || this.aiPlayerId) ? 'ai' : 'hotseat'));
        try {
            const res = await LS.open(Object.assign({ game: this, mode }, options));
            return res || { cancelled: true };
        } catch (e) {
            console.warn('[Loadout] 选卡流程异常，按 legacy 规则继续:', e && e.message);
            return { cancelled: true, error: e };
        }
    }
    
    startGame() {
        // v3.2 新版本：公共事件竞付 + 锦囊三选一。旧存档/旧测试实例不设此标记，保持兼容。
        this.rulesVersion = this.gameMode === 'deployment' ? '3.2' : null;
        if (this.mercenaryManager) this.mercenaryManager.enabled = this.gameMode === 'deployment';
        try { this._developerTestPreset = (window.DeveloperTestPreset && window.DeveloperTestPreset.read()) || null; } catch (_) { this._developerTestPreset = null; }
        const modeScreen = document.getElementById('mode-selection-screen');
        const gameArea = document.getElementById('game-area');
        
        if (modeScreen) modeScreen.style.display = 'none';
        if (gameArea) gameArea.style.display = 'flex';

        // 随机地图（未读取存档/地图）：读取模式选择页上的长宽 + 可拖拽地形权重
        let randomOpts = null;
        try {
            if (window.RandomMapOptions && typeof window.RandomMapOptions.get === 'function') {
                randomOpts = window.RandomMapOptions.get();
            }
        } catch (e) { console.warn('读取随机地图设置失败，使用默认地形:', e && e.message); }
        if (randomOpts && randomOpts.width && randomOpts.height) {
            this.randomMapOptions = randomOpts;
            this.gridSizeX = Number(randomOpts.width) || this.gridSizeX;
            this.gridSizeY = Number(randomOpts.height) || this.gridSizeY;
        } else {
            this.randomMapOptions = null;
        }
        // 2026-12-21：记录本局所用地图名称（存档库按地图文件夹归档；随存档 mn 字段保存）
        try {
            const presetLabels = { classic: '经典山地', water: '多水体', plains: '多平原', highlands: '多高原', mountains: '多山地', uniform: '均匀型' };
            if (randomOpts) {
                const seedNum = Math.abs(Number(randomOpts.seed) || 0) % 10000;
                this.mapName = '随机地图 · ' + (presetLabels[randomOpts.preset] || '自定义') + ' #' + String(seedNum).padStart(4, '0');
            } else {
                this.mapName = '随机地图';
            }
            sessionStorage.removeItem('load_map_name');
        } catch (_) { /* ignore */ }
        // 明确开始新随机对局：清掉上一局的刷新恢复快照（之后由本局自动保存覆盖）
        try {
            if (window.LocalAutoResume && typeof window.LocalAutoResume.clear === 'function') window.LocalAutoResume.clear();
        } catch (_) { /* ignore */ }
        
        this.initializeGame(false);
    }
    
    onOperation(callback) {
        this.operationListeners.push(callback);
    }
    
    offOperation(callback) {
        this.operationListeners = this.operationListeners.filter(cb => cb !== callback);
    }
    
    emitOperation(operationType, data = {}) {
        // 攻击/出牌这类「玩家操作」记进快照流水；伤害、死亡等派生事件不单独算一步
        if (PLAYER_OPERATION_EVENTS.has(operationType)) {
            this.recordOperation(operationType, this._summarizeEventData(data));
        }
        for (const callback of this.operationListeners) {
            try {
                callback(operationType, data);
            } catch (e) {
                console.error(`操作监听器错误: ${e.message}`);
            }
        }
    }
    
    executeOperation(operationType, operation, data = {}) {
        const result = operation();
        this.emitOperation(operationType, { ...data, result });
        return result;
    }
    
    initializeGame(skipRenderGrid = false) {
        // v3.1：本地新局读取战前金币档；在线/预设/旧档已有配置不在这里覆盖。
        try { this._applyDeploymentInitialGoldForNewGame(); } catch (e) { console.warn('[GoldTier] 应用初始金币档失败:', e && e.message); }
        // 新开局：应用选卡结果（sessionStorage → deploymentConfig.loadouts）+ AI 自动选卡；
        // 读档 / 导入地图 / 在线不覆盖（已有 loadout 或 legacy 全量）。
        try { this._applyDeploymentLoadoutsForNewGame(); } catch (e) { console.warn('[Loadout] 应用新局选卡失败:', e && e.message); }
        try { if (this.rulesVersion === '3.2' && this.cardManager && typeof this.cardManager.initV32Rules === 'function') this.cardManager.initV32Rules(); } catch (e) { console.warn('[v3.2] 初始化新卡牌循环失败:', e && e.message); }
        try { this.applyDeveloperTestPreset(); } catch (e) { console.warn('[DevPreset] apply failed', e && e.message); }
        // 选卡在 CardManager 构造之后才确定：在初始化/渲染手牌前按玩家卡池重抽初始牌
        try {
            if (this.cardManager && typeof this.cardManager.applyAllPlayerLoadouts === 'function') {
                this.cardManager.applyAllPlayerLoadouts();
            }
        } catch (e) { console.warn('[Loadout] 应用玩家选卡池失败:', e && e.message); }

        this.gameInitManager.initializeGame(skipRenderGrid);
        this._gameInitialized = true;
        // AI 对战（双方 AI）：新开局时 P1 也由 AI 布阵（旧流程只自动调度 P2；读档由 resumeAITurnIfNeeded 兜底）
        try { this._triggerAiVersusAiDeployment(); } catch (e) { console.warn('[AI vs AI] 触发自动布阵失败:', e && e.message); }
        // 在线模式：镜头初始对准自己的半场/大营（P2 不再停留在左半边 P1 基地）
        if (this.isOnlineMode && this.onlinePlayerId && this.mapWindowManager &&
            typeof this.mapWindowManager.centerOnPlayerBase === 'function') {
            const centerOwn = () => {
                try {
                    if (this._cameraInitialized) return;
                    if (this.mapWindowManager.centerOnPlayerBase(Number(this.onlinePlayerId) === 2 ? 2 : 1)) {
                        this._cameraInitialized = true;
                    }
                } catch (_) { /* ignore */ }
            };
            // 等布局/地图渲染完成一帧后定位；下一次事件循环再兜底一次（尺寸未就绪时）
            centerOwn(); // 初始化完成即刻对准，避免首帧/慢机仍停在默认左半边
            setTimeout(centerOwn, 60);
            setTimeout(() => { if (!this._cameraInitialized) centerOwn(); }, 260);
        }
        // 续玩/刷新时权威首帧可能早于棋盘初始化到达：初始化完成后立刻补应用
        if (this._pendingAuthoritySnapshot) {
            const pending = this._pendingAuthoritySnapshot;
            this._pendingAuthoritySnapshot = null;
            if (this._pendingAuthoritySnapshotTimer) {
                clearTimeout(this._pendingAuthoritySnapshotTimer);
                this._pendingAuthoritySnapshotTimer = null;
            }
            setTimeout(() => {
                try { this.applyAuthoritySnapshot(pending); } catch (e) { console.error('[Online] 补应用首帧权威快照失败:', e); }
            }, 0);
        }

        // 设置面板：应用显示偏好 / 新局迷雾偏好（读档保留存档迷雾），并同步控件状态
        try {
            if (typeof window !== 'undefined' && window.UISettings && typeof window.UISettings.onGameReady === 'function') {
                window.UISettings.onGameReady(this);
            }
        } catch (e) { console.warn('[UI Settings] 初始化同步失败:', e && e.message); }
        // 开发者本地音频调试：只刷新本机试听状态，不进入存档/权威（普通玩家为 no-op）
        try {
            if (typeof window !== 'undefined' && window.AudioDebug && typeof window.AudioDebug.onGameReady === 'function') {
                window.AudioDebug.onGameReady(this);
            }
        } catch (e) { console.warn('[AudioDebug] 初始化同步失败:', e && e.message); }
        // M7 正式玩家音频层：仅创建本机管理器/设置控件；首次可信手势前绝不创建/播放Audio。
        try { if (typeof window !== 'undefined' && window.AudioManager && typeof window.AudioManager.create === 'function') window.AudioManager.create({ window }); } catch (e) { console.warn('[AudioManager] 初始化失败:', e && e.message); }
        // 本机热座/人机：挂载刷新自动续玩（在线由服务器断线续玩处理，不参与）
        try {
            if (!this.isOnlineMode && !this.isServerMode && typeof window !== 'undefined' && sessionStorage.getItem('hotseat_online_test') !== '1' &&
                window.LocalAutoResume && typeof window.LocalAutoResume.attach === 'function') {
                window.LocalAutoResume.attach(this);
            }
        } catch (e) { console.warn('[AutoResume] 挂载失败:', e && e.message); }

        // 在线排兵布阵：权威快照里没有本地玩家 loadout 时，弹出同款选卡界面（选完即开始布阵）。
        // 已有 loadout（重连/续玩/root 已同步）则跳过；标准模式/预置单位地图不弹。
        if (this.isOnlineMode && this.gameMode === 'deployment' && !this.hotseatOnlineTest) {
            setTimeout(() => {
                try { this.maybeShowOnlineLoadoutSelection(); } catch (e) { console.warn('[Loadout] 在线选卡触发失败:', e && e.message); }
            }, 200);
        }
        // 热座·在线测试：本地热座已完成初始化后，再挂双座位上云；普通热座默认不进入。
        try { this._startHotseatOnlineTestIfNeeded(); } catch (e) { console.warn('[HotseatOnlineTest] 启动失败:', e && e.message); }
    }

    /* ───────────────────────── 12 卡槽选卡：新局应用 / 在线 hook ───────────────────────── */

    /** AI 对战新开局：若 P1 也由 AI 控制，延迟触发其自动布阵（之后 autoSkip → P2 AI → 战斗）。 */
    _triggerAiVersusAiDeployment() {
        if (!this.aiVersusAi || this.loadedFromSave || this.isOnlineMode) return;
        const self = this;
        setTimeout(() => {
            try {
                if (!self.isPreparationPhase || !self.aiVersusAi || self.isOnlineMode) return;
                if ((self.preparationPhasePlayer || 1) !== 1) return;
                if (self.aiDeploymentManager && typeof self.aiDeploymentManager.executeDeployment === 'function') {
                    self.aiDeploymentManager.executeDeployment();
                }
            } catch (e) { console.warn('[AI vs AI] 自动布阵失败:', e && e.message); }
        }, 350);
    }

    /**
     * v3.1 本地新局初始金币：默认 512，仅接受 512/1024 档；在线由房主权威 game_start/快照写入。
     * 读档/旧存档/预设单位地图/服务端不走此处。
     */
    _applyDeploymentInitialGoldForNewGame() {
        if (this.loadedFromSave || this.isServerMode || this.gameMode !== 'deployment') return false;
        this.deploymentConfig = (this.deploymentConfig && typeof this.deploymentConfig === 'object') ? this.deploymentConfig : {};
        if (this.isOnlineMode) return this.deploymentConfig.initialGold != null;
        const M = (typeof window !== 'undefined' && window.MatchConfig) || null;
        if (!M) return false;
        if (this.deploymentConfig.initialGold != null) {
            this.deploymentConfig.initialGold = M.normalizeInitialGold(this.deploymentConfig.initialGold);
            return true;
        }
        this.deploymentConfig.initialGold = M.consumeLocalInitialGold();
        return true;
    }

    /**
     * 新开局时把选卡结果写入 game.deploymentConfig.loadouts：
     *  - 来源：已有的 deploymentConfig.loadouts（root/测试预设）优先，其次 sessionStorage 暂存；
     *  - AI 座位（aiPlayerId / aiVersusAi）缺省时自动 chooseAILoadout() 补齐（不展示给玩家）；
     *  - 读档（loadedFromSave）、导入地图（pendingMapData）、在线（isOnlineMode）不处理；
     *  - 双方都没有 loadout → 不写 loadouts（legacy 全量，兼容旧测试/旧地图）。
     * @returns {boolean} 是否写入了 loadouts
     */
    _applyDeploymentLoadoutsForNewGame() {
        try {
            if (this.loadedFromSave || this.isOnlineMode) return false;
            if (this.pendingMapData) return false; // 导入的旧地图：legacy 全量兼容
            // 只有排兵布阵新局才应用 12 槽选卡；经营模式（已隐藏，仅旧存档/内部路径）保持全量
            if (this.gameMode !== 'deployment') return false;
            const DL = (typeof window !== 'undefined') ? window.DeploymentLoadout : null;
            if (!DL) return false;
            if (!this.deploymentConfig || typeof this.deploymentConfig !== 'object') this.deploymentConfig = {};
            const existing = (this.deploymentConfig.loadouts && typeof this.deploymentConfig.loadouts === 'object')
                ? this.deploymentConfig.loadouts : {};
            let stored = {};
            try { stored = DL.readStoredLoadouts() || {}; } catch (_) { stored = {}; }
            const out = {};
            for (const pid of [1, 2]) {
                const raw = existing[pid] || existing[String(pid)] || stored[pid] || stored[String(pid)];
                if (!raw) continue;
                let v = null;
                try { v = DL.validateLoadout(raw); } catch (_) { v = null; }
                if (v && v.valid) out[pid] = DL.normalizeLoadout(raw);
            }
            // AI 座位自动公开选卡（AI 对战两个座位；人机只补 AI 座位）
            const aiIds = this.aiVersusAi ? [1, 2]
                : (this.gameModeType === 'ai' && this.aiPlayerId ? [Number(this.aiPlayerId) === 1 ? 1 : 2] : []);
            for (const pid of aiIds) {
                if (!out[pid]) {
                    try { out[pid] = DL.chooseAILoadout(pid); } catch (_) { /* ignore */ }
                }
            }
            if (Object.keys(out).length === 0) return false;
            this.deploymentConfig.loadouts = out;
            return true;
        } catch (e) {
            console.warn('[Loadout] 新局选卡应用失败（按 legacy 继续）:', e && e.message);
            return false;
        }
    }

    /** 在线：本地玩家确认选卡后写入 deploymentConfig 并发送 setLoadout 意图（root 约定）。 */
    submitOnlineLoadout(loadout, playerId) {
        if (!loadout) return false;
        const DL = (typeof window !== 'undefined') ? window.DeploymentLoadout : null;
        const pid = Number(playerId || this.onlinePlayerId) === 2 ? 2 : 1;
        let normalized = loadout;
        try { if (DL) normalized = DL.normalizeLoadout(loadout); } catch (_) { /* keep */ }
        if (!this.deploymentConfig || typeof this.deploymentConfig !== 'object') this.deploymentConfig = {};
        if (!this.deploymentConfig.loadouts || typeof this.deploymentConfig.loadouts !== 'object') this.deploymentConfig.loadouts = {};
        this.deploymentConfig.loadouts[pid] = normalized;
        this._pendingOnlineLoadout = normalized;
        // 在线只发自己的 loadout；不要为在线生成 AI loadout，也不要写对手的
        const ob = this.onlineBattle;
        let sent = false;
        try {
            if (ob && typeof ob.sendIntent === 'function' && ob.connected) {
                ob.sendIntent({ type: 'setLoadout', loadout: normalized });
                sent = true;
            }
        } catch (e) { console.warn('[Loadout] 发送 setLoadout 失败:', e && e.message); }
        if (!sent) {
            // 断线/重连中：连接恢复后补发一次（也可由 root 调 resendOnlineLoadout()）
            try {
                if (ob && typeof ob.on === 'function') {
                    const self = this;
                    ob.on('onConnectionChange', (connected) => { if (connected) self.resendOnlineLoadout(); });
                }
            } catch (_) { /* ignore */ }
        }
        try { this._refreshDeploymentAfterLoadout(); } catch (e) { console.warn('[Loadout] 刷新布阵面板失败:', e && e.message); }
        return true;
    }

    /** 补发尚未被服务器确认的在线 loadout（连接恢复 / root 可手动调用）。 */
    resendOnlineLoadout() {
        const loadout = this._pendingOnlineLoadout;
        if (!loadout) return false;
        const ob = this.onlineBattle;
        try {
            if (ob && typeof ob.sendIntent === 'function' && ob.connected) {
                ob.sendIntent({ type: 'setLoadout', loadout });
                return true;
            }
        } catch (e) { console.warn('[Loadout] 补发 setLoadout 失败:', e && e.message); }
        return false;
    }

    /** 在线选卡后：按新 loadout 重建布阵面板（不是在线时不调用）。 */
    _refreshDeploymentAfterLoadout() {
        const bm = this.buildingManager;
        if (!bm) return;
        try {
            bm.exitDeleteMode();
            bm.generateDeploymentPanel();
            if (this.isPreparationPhase && typeof bm.initializeDeploymentMode === 'function') {
                bm.initializeDeploymentMode();
            } else if (typeof bm.updateDeploymentSelection === 'function') {
                bm.updateDeploymentSelection();
            }
        } catch (e) { console.warn('[Loadout] 重建部署面板失败:', e && e.message); }
        if (typeof this.updateGameInfo === 'function') this.updateGameInfo();
    }

    /**
     * 在线排兵布阵：初始化完成后，如果本地玩家还没有 loadout（快照未带），
     * 打开同款选卡 overlay；选完写入本地并发送 setLoadout（见 submitOnlineLoadout）。
     * 重连/续玩（快照已有 loadout）、预置单位地图、标准模式不会弹出。
     */
    async maybeShowOnlineLoadoutSelection() {
        if (!this.isOnlineMode || this.gameMode !== 'deployment') return false;
        if (this._onlineLoadoutFlowShown || this._onlineLoadoutSent) return false;
        if (this.pendingMapData && Array.isArray(this.pendingMapData.units) && this.pendingMapData.units.length > 0) {
            // 预置单位的旧地图：legacy 全量，不弹选卡
            this._onlineLoadoutFlowShown = true;
            return false;
        }
        const DL = (typeof window !== 'undefined') ? window.DeploymentLoadout : null;
        const LS = (typeof window !== 'undefined') ? window.LoadoutSelection : null;
        if (!DL || !LS || typeof LS.open !== 'function') return false;
        const myId = Number(this.onlinePlayerId) === 2 ? 2 : 1;
        // 在线续玩/重连：首帧权威快照可能晚于 initializeGame；先等它应用，避免把“快照已带 loadout 的续玩局”
        // 误判为未选卡而弹出选卡界面（随后 setLoadout 在战斗阶段会被服务端 bad_phase 拒绝）。
        // 新局首帧通常很快；最多等 1.5s 兜底，且快照到达后会主动关闭已误开的选卡。
        if (!this._authoritySnapshotApplied) {
            const waitStart = Date.now();
            while (!this._authoritySnapshotApplied && Date.now() - waitStart < 1500) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        }
        // 快照已显示当前处于战斗/已准备（续玩），或已带 loadout：不弹选卡
        if (this.isPreparationPhase === false) {
            this._onlineLoadoutFlowShown = true;
            return false;
        }
        let cur = null;
        try { cur = DL.getLoadout(this, myId); } catch (_) { cur = null; }
        if (cur && cur.legacy === false) { this._onlineLoadoutFlowShown = true; return false; }
        this._onlineLoadoutFlowShown = true;
        const res = await this.showLoadoutSelection({ mode: 'online', playerId: myId });
        if (!res || res.cancelled) return false;
        this._onlineLoadoutSent = true;
        return true;
    }

    /**
     * 权威快照/在线状态应用后：若续玩快照已带 loadout，而本地误弹了在线选卡界面，立即关闭并继续布阵。
     * 不发送 setLoadout（服务端在战斗阶段会拒绝）；不触碰已经由玩家提交的选卡。
     */
    _dismissStaleOnlineLoadoutAfterSnapshot() {
        try {
            if (!this.isOnlineMode || this.gameMode !== 'deployment' || this._onlineLoadoutSent) return;
            const LS = (typeof window !== 'undefined') ? window.LoadoutSelection : null;
            if (!LS || typeof LS.isOpen !== 'function' || !LS.isOpen()) return;
            const DL = (typeof window !== 'undefined') ? window.DeploymentLoadout : null;
            const myId = Number(this.onlinePlayerId) === 2 ? 2 : 1;
            let cur = null;
            try { cur = DL && DL.getLoadout(this, myId); } catch (_) { cur = null; }
            if (cur && cur.legacy === false) {
                this._onlineLoadoutFlowShown = true;
                try { LS.close(); } catch (_) { /* ignore */ }
                if (this.displayManager && this.displayManager.showMessage) {
                    this.displayManager.showMessage('已恢复本局选卡，继续上局');
                }
            }
        } catch (_) { /* 选卡恢复失败不影响对局 */ }
    }
    
    isPositionInBase(row, col, player) {
        return this.structureManager.isPositionInBase(row, col, player);
    }
    
    damageBase(player, damage) {
        this.structureManager.damageBase(player, damage);
    }
    
    renderGrid() {
        if (this.gridManager) {
            this.gridManager.renderGrid();
        }
    }
    
    initializePieces() {
        // 此方法不再使用，棋子初始化已移至initializeGame方法中
    }
    
    /**
     * 轻骑兵不能进入/放置在山脉格（terrainType === 'mountain'）。
     *
     * 与 MovementManager.isCavalryMountainBlocked 共用同一判定（布阵放置、在线 prepPlace、AI 布阵、
     * 招募/训练等所有经过 placePiece 的入口）。只限制 cavalry，不限制 knight / knight_apprentice。
     * 读档恢复不走 placePiece，因此旧存档里的位置不会被改动（无需迁移）。
     *
     * @param {string} type - 待放置单位类型
     * @param {number} row - 目标行
     * @param {number} col - 目标列
     * @returns {boolean} true 表示该轻骑兵不能放在该格
     */
    _isCavalryMountainBlockedAt(type, row, col) {
        if (type !== 'cavalry') return false;
        let cell = null;
        if (this.gridManager && typeof this.gridManager.getCellData === 'function') {
            cell = this.gridManager.getCellData(row, col);
        } else if (this.cellData && this.cellData[row]) {
            cell = this.cellData[row][col] || null;
        }
        const mm = this.movementManager;
        if (mm && typeof mm.isCavalryMountainBlocked === 'function') {
            return mm.isCavalryMountainBlocked({ type }, cell);
        }
        return !!(cell && cell.terrainType === 'mountain');
    }
    
    placePiece(row, col, player, type = 'civilian', direction = null) {
        // 轻骑兵不能进入/放置在山脉格：任何经 placePiece 的入口（本地布阵 / 在线 prepPlace / AI 布阵）统一在此拒绝；
        // 返回 null 后由调用方回滚金币、不落子（见 building_manager.placeDeploymentUnit / match._doPrepPlace）。
        if (this._isCavalryMountainBlockedAt(type, row, col)) {
            return null;
        }
        
        // 半区规则：准备阶段玩家1在左（col < midCol）、玩家2在右（col >= midCol）
        // 这适用于人机所有放置路径，AI 和人共用同一道检查
        if (this.isPreparationPhase) {
            const midCol = Math.floor(this.gridSizeX / 2);
            if (player === 1 && col >= midCol) return null;
            if (player === 2 && col < midCol) return null;
        }
        if (this.isOnlineMode && this.isPreparationPhase && !this._onlinePrepReceiving) {
            if (this.simultaneousPreparation) {
                // 在线排兵布阵：双方同时放置，只允许操作自己的单位
                if (player !== this.onlinePlayerId) return null;
            } else {
                if (this.preparationPhasePlayer !== this.onlinePlayerId) {
                    return null;
                }
                if (player !== this.onlinePlayerId) {
                    return null;
                }
            }
        }

        if (this.gameMode !== 'deployment') {
            const currentUnitCount = this.structureManager.getCurrentUnitCount(player);
            const unitLimit = this.structureManager.getUnitLimit(player);
            
            if (currentUnitCount >= unitLimit) {
                return null;
            }
        }

        // 象兵：P1 默认朝右、P2 默认朝左；放置时就决定两格占位
        const spawnDirection = direction || (type === 'elephant_warrior' ? (player === 2 ? 'left' : 'right') : null);
        const occupiedCells = this.getUnitOccupiedCells(type, row, col, spawnDirection);
        
        for (const cell of occupiedCells) {
            if (cell.row < 0 || cell.row >= this.gridSizeY || cell.col < 0 || cell.col >= this.gridSizeX) {
                return null;
            }
            const cellContent = this.grid[cell.row][cell.col];
            if (cellContent && !cellContent.isDead) {
                return null;
            }
        }
        
        const targetBase = this.structureManager.getLocationBase(row, col);
        if (targetBase && targetBase.player !== player) {
            if (this.structureManager.hasOpponentUnitsInEnemyBase(player)) {
                return null;
            }
        }
        
        const piece = new Unit(player, row, col, type);
        piece.name = this.nameManager.generateUniqueName();
        piece.id = `unit_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        if (spawnDirection) piece.direction = spawnDirection;
        
        if (this.gridManager) {
            const cellData = this.gridManager.getCellData(row, col);
            piece.updateHeight(cellData);
        }
        
        piece.occupiedCells = occupiedCells;
        
        for (const cell of occupiedCells) {
            this.grid[cell.row][cell.col] = piece;
        }
        if (this.unitRegistry) {
            this.unitRegistry.add(piece);
        } else {
            this.pieces.push(piece);
            if (this.aliveUnits) {
                this.aliveUnits.add(piece);
            }
        }
        this.playerManager.players[player].units.push(piece);
        
        // 服务端权威模式不做渲染；初始化阶段也跳过逐单位迷雾/阵型刷新（由 ServerMatch 统一补一次）
        if (!this.isServerMode) {
            this.renderPiece(row, col, player, piece.id);
        }

        if (this.fogOfWarManager && !this.isPreparationPhase && !this._deferWorldEffects) {
            this.fogOfWarManager.updateFog();
        }
        
        eventBus.emit('piece:place', {
            piece,
            row,
            col,
            player,
            type
        });
        
        if (this.formationManager && !this._deferWorldEffects) {
            this.formationManager.checkAllFormations(player);
        }
        
        if (!this._deferWorldEffects) {
            setTimeout(() => {
                this.formationManager.checkAllHexagramFormations();
            }, 0);
        }

        if (this.isOnlineMode && this.isPreparationPhase && !this._onlinePrepReceiving && this.onlineBattle && this.onlineBattle.connected) {
            const unitData = {
                row, col, type, player,
                direction: piece.direction || null
            };
            this.onlineBattle.sendPrepPlace(unitData);
        }

        return piece;
    }
    
    handlePieceClick(piece, row, col) {
        // 选卡目标态统一交给 CardManager：map 卡可点任意格（含敌我棋子格），unit 卡只认己方合法单位；
        // 必须先于“不能操作对手单位/非己方回合”拦截（在线权威只发 playCard 意图，由服务端判定）。
        if (this.cardManager && this.cardManager.usingCard) {
            if (this.cardManager.usingCard.type === 'map') this.cardManager.handleMapClick(row, col);
            else this.cardManager.handlePieceClick(piece, row, col);
            return true;
        }
        // 选中满弦床弩后点击敌方单位：棋子 DOM 的 click 被 stopPropagation，到不了 document 上的
        // 床弩 handleCellClick。这里统一转给床弩尝试发射；未满足条件时返回 false，继续走正常选中。
        if ((!this.cardManager || !this.cardManager.usingCard) &&
            (!this.buildingManager || !this.buildingManager.deleteMode) &&
            this.selectedPiece && this.ballistaManager &&
            typeof this.ballistaManager.tryHandlePieceClick === 'function') {
            if (this.ballistaManager.tryHandlePieceClick(piece, row, col)) return true;
        }
        if (this.isOnlineMode && piece && piece.player !== this.onlinePlayerId) {
            this.displayManager.showMessage('无法操作对手的单位');
            return false;
        }
        if (this.isOnlineMode && this.playerManager.currentPlayerId !== this.onlinePlayerId) {
            this.displayManager.showMessage('现在是对手的回合');
            return true;
        }
        if (this.buildingManager && this.buildingManager.deleteMode) {
            this.buildingManager.deletePieceAt(row, col);
            return true;
        }

        this.selectionManager.selectPiece(row, col, piece.id);
        return true;
    }
    

    
    removePieceFromLayer(row, col, pieceId = null) {
        this.displayManager.removePieceFromLayer(row, col, pieceId);
    }
    
    renderPiece(row, col, player, pieceId) {
        this.displayManager.renderPiece(row, col, player, pieceId);
    }
    
    // _createGhostPieces 已由投影管理器替代
    // 每份投影的 pieces-layer 在 createProjection 时通过 _syncPiecesToProjection 同步现有棋子
    // 新棋子通过 renderPiece 中的 addPieceToAllProjections 同步
    
    updatePiecePosition(pieceElement, row, col) {
        this.displayManager.updatePiecePosition(pieceElement, row, col);
    }
    
    getCellElement(row, col) {
        return this.displayManager.getCellElement(row, col);
    }

    getPieceElement(row, col) {
        return this.displayManager.getPieceElement(row, col);
    }
    
    isValidPosition(row, col) {
        return this.gridManager.isValidPosition(row, col);
    }

    safeGetGridCell(row, col) {
        return this.gridManager.safeGetGridCell(row, col);
    }

    // ─── 滚筒地图工具（新算法） ───

    /** 列归一化: 任意整数 → [0, gridSizeX) */
    ncol(c) {
        return this.gridManager.ncol(c);
    }

    ringDelta(c1, c2) {
        return this.gridManager.ringDelta(c1, c2);
    }

    ringDist(r1, c1, r2, c2) {
        return this.gridManager.ringDist(r1, c1, r2, c2);
    }

    forEachAlivePiece(callback) {
        if (this.unitRegistry) {
            this.unitRegistry.forEach(callback);
            return;
        }
        for (let i = 0, len = this.pieces.length; i < len; i++) {
            const p = this.pieces[i];
            if (p && !p.isDead) {
                callback(p);
            }
        }
    }
    
    getUnitOccupiedCells(type, row, col, direction = null) {
        return this.gridManager.getUnitOccupiedCells(type, row, col, direction);
    }
    
    
    showUnitInfoOnHover(piece) {
        this.displayManager.showUnitInfoOnHover(piece);
    }
    
    updateUnitInfo(piece) {
        this.displayManager.updateUnitInfo(piece);
    }
    
    hideUnitInfo() {
        this.displayManager.hideUnitInfo();
    }
    
    checkForAttacks() {
        this.battleManager.checkForAttacks();
    }
    
    animatePieceRemoval(row, col, pieceId = null) {
        this.battleManager.animatePieceRemoval(row, col, pieceId);
    }
    
    handleUnitDeath(piece) {
        if (piece.isDead) return;
        // ★ 委托给 DeadUnitBoard：清 grid + 记录死亡 + 清理集合
        if (this.deadUnitBoard) {
            this.deadUnitBoard.recordDeath(piece, undefined, 'attack');
            // DeadUnitBoard 已清理 grid + unitRegistry + selectedPieces + playerUnits，
            // 以下代码仅在 DeadUnitBoard 不存在时执行
        } else {
            // 降级路径（未初始化 deadUnitBoard 时保留原逻辑）
            piece.isDead = true;
            if (this.aliveUnits) this.aliveUnits.delete(piece);
            if (this.deadUnits) this.deadUnits.add(piece);
            if (piece.formations) piece.formations.clear();
            piece.formationStatus = false;
            
            // 清理 grid（DeadUnitBoard 已做，降级路径才需要）
            if (piece.occupiedCells && piece.occupiedCells.length > 0) {
                for (const cell of piece.occupiedCells) {
                    if (this.grid[cell.row] && this.grid[cell.row][cell.col] === piece) {
                        this.grid[cell.row][cell.col] = null;
                    }
                }
            } else {
                this.grid[piece.row][piece.col] = null;
            }
            
            if (this.unitRegistry) {
                this.unitRegistry.remove(piece);
            } else {
                const pieceIndex = this.pieces.indexOf(piece);
                if (pieceIndex !== -1) {
                    this.pieces.splice(pieceIndex, 1);
                }
            }
            
            const playerUnits = this.playerManager.players[piece.player].units;
            const unitIndex = playerUnits.indexOf(piece);
            if (unitIndex !== -1) {
                playerUnits.splice(unitIndex, 1);
            }
        }

        if (this.isOnlineMode && this.onlineSync) {
            this.onlineSync.broadcast('piece_death', {
                pieceId: piece.id,
                row: piece.row,
                col: piece.col,
                player: piece.player
            });
        }
        
        // DeadUnitBoard 已处理 grid/registry/playerUnits 清理，降级路径在 else 分支中处理
        
        if (this.fogOfWarManager) {
            this.fogOfWarManager.updateFog();
        }
        
        if (this.nameManager && piece.name) {
            this.nameManager.unregisterName(piece.name);
        }
        
        this.deadPieces.push(piece);
        
        if (this.formationManager) {
            this.formationManager.clearAttackBox();
            this.formationManager.checkAllFormations(piece.player);
        }
        
        const indicators = document.querySelectorAll(
            '.attack-indicator, .attack-box, .thrower-attack-indicator, ' +
            '.axe-warrior-attack, .armor-destroyer-attack, .spearman-attack, ' +
            '.strongman-attack, .archer-attack, .cavalry-attack, .knight-attack'
        );
        
        indicators.forEach(el => {
            if (el.dataset && (el.dataset.row == piece.row && el.dataset.col == piece.col)) {
                el.remove();
            }
        });
        
        this.animatePieceRemoval(piece.row, piece.col, piece.id);
        
        if (this.mouseHandler) {
            // selectedPiece 可能是 {row, col, id} 结构或 piece 对象
            const selPiece = this.selectedPiece;
            const isSelected = selPiece && (
                selPiece.id === piece.id ||
                (selPiece.id === undefined && selPiece.row === piece.row && selPiece.col === piece.col)
            );
            
            const isInBatchSelected = this.selectedPieces.some(p =>
                p.id === piece.id ||
                (p.row === piece.row && p.col === piece.col && piece.id !== undefined)
            );
            
            if (isSelected || isInBatchSelected) {
                this.selectionManager.clearSelection();
                return;
            }
        }
        
        if (this.throwerManager) {
            this.throwerManager.updateNearestEnemyDisplay();
        }
        
        if (this.fogOfWarManager) {
            this.fogOfWarManager.updateFog();
        }
    }
    
    applyDamageToPiece(piece, damage, attackingPlayer = null, attacker = null, isRangedAttack = false, skipArmor = false, skipArmorPenetration = false) {
        return this.battleManager.applyDamageToPiece(piece, damage, attackingPlayer, attacker, isRangedAttack, skipArmor, skipArmorPenetration);
    }
    
    applyDamageWithShieldProtection(targetPiece, damage, attackingPlayer, attacker, isRangedAttack = false, skipArmor = false, skipArmorPenetration = false, extraArmorPenetration = 0) {
        return this.battleManager.applyDamageWithShieldProtection(targetPiece, damage, attackingPlayer, attacker, isRangedAttack, skipArmor, skipArmorPenetration, extraArmorPenetration);
    }
    
    checkAndHandleDeath(row, col) {
        const piece = this.grid[row][col];
        if (!piece) return false;
        if (piece.health !== undefined && piece.health <= 0 && !piece.isDead) {
            this.handleUnitDeath(piece);
            return true;
        }
        return false;
    }
    
    removeDeadUnits() {
        const deadUnits = [];
        
        // 优先用 registry 遍历（高效）
        if (this.unitRegistry) {
            this.unitRegistry.forEach(piece => {
                if (piece.health !== undefined && piece.health <= 0 && !piece.isDead) {
                    deadUnits.push(piece);
                }
            });
        } else {
            // fallback：遍历 pieces 数组
            for (let i = 0, len = this.pieces.length; i < len; i++) {
                const piece = this.pieces[i];
                if (piece && piece.health !== undefined && piece.health <= 0 && !piece.isDead) {
                    deadUnits.push(piece);
                }
            }
        }

        for (let i = 0, len = deadUnits.length; i < len; i++) {
            this.handleUnitDeath(deadUnits[i]);
        }

        return deadUnits.length;
    }
    
    getDeadPieces(player = null) {
        if (!this.deadUnits) {
            return this.deadPieces || [];
        }
        const deadUnitsArray = Array.from(this.deadUnits);
        if (player === null) {
            return deadUnitsArray;
        }
        return deadUnitsArray.filter(p => p.player === player);
    }
    
    getAlivePieces(player = null) {
        if (this.unitRegistry) {
            if (player === null) return this.unitRegistry.getAll();
            return this.unitRegistry.getByPlayer(player);
        }
        // fallback
        if (!this.aliveUnits) return this.pieces || [];
        const arr = Array.from(this.aliveUnits);
        return player === null ? arr : arr.filter(p => p.player === player);
    }
    
    clearDeadPieces() {
        this.deadPieces = [];
        if (this.deadUnits) {
            this.deadUnits.clear();
        }
    }
    
    damageSelectedUnit(damage) {
        return this.battleManager.damageSelectedUnit(damage);
    }
    
    willBeAttacked(targetRow, targetCol, player) {
        return this.battleManager.willBeAttacked(targetRow, targetCol, player);
    }
    
    endTurn() {
        if (this.mercenaryManager?.pending) return;
        if (this.isOnlineMode && this.playerManager.currentPlayerId !== this.onlinePlayerId) {
            return;
        }
        // 单机人机：AI 回合期间忽略玩家点滑轨。
        // 否则玩家在 AI 思考/行动时点一下，会把 currentPlayerId 翻回玩家，
        // AI 桥随后按“当前玩家”给玩家方单位下令 —— 表现就是「AI 互相打、玩家接不上回合」
        if (!this.isOnlineMode && this.turnManager && typeof this.turnManager._isAITurn === 'function'
            && this.turnManager._isAITurn(this.playerManager.currentPlayerId)) {
            return;
        }
        // 服务端权威：回合由服务器结算（本地照常切换，用于即时反馈）
        if (this.isOnlineMode && this.authorityMode && this.onlineBattle) {
            this.onlineBattle.sendIntent({ type: 'endTurn' });
        }
        if (this.isOnlineMode) {
            this._waitingForTurnAck = true;
            this._showSyncOverlay('正在同步回合数据...');
            if (this._turnAckTimeout) clearTimeout(this._turnAckTimeout);
            this._turnAckTimeout = setTimeout(() => {
                if (this._waitingForTurnAck) {
                    this._showSyncOverlay('同步中，请稍候...');
                }
            }, 3000);
            this._turnAckTimeout2 = setTimeout(() => {
                if (this._waitingForTurnAck) {
                    this._showSyncOverlay('对手未响应，仍在等待...');
                }
            }, 8000);
            // 30 秒超时保护：断连时自动隐藏覆盖层并继续
            this._turnAckTimeout3 = setTimeout(() => {
                if (this._waitingForTurnAck) {
                    console.warn('[Online] 回合同步超时（30s），继续游戏');
                    this._hideSyncOverlay();
                    this.displayManager.showMessage('同步超时，继续游戏中...');
                }
            }, 30000);
        }
        this.turnManager.endTurn();
    }

    _showSyncOverlay(text) {
        this.displayManager.showSyncOverlay(text);
    }

    _hideSyncOverlay() {
        this.displayManager.hideSyncOverlay();
    }
    
    getAttackRecordKey(attackingPlayer, attackBoxKey, targetRow, targetCol, unitType = null) {
        return this.turnManager.getAttackRecordKey(attackingPlayer, attackBoxKey, targetRow, targetCol, unitType);
    }
    
    hasAttacked(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        return this.turnManager.hasAttacked(attackingPlayer, attackBoxKey, targetRow, targetCol);
    }
    
    recordAttack(attackingPlayer, attackBoxKey, targetRow, targetCol) {
        this.turnManager.recordAttack(attackingPlayer, attackBoxKey, targetRow, targetCol);
    }
    
    processStunnedStatus() {
        this.turnManager.processStunnedStatus();
    }
    
    detectFormationStatusAtTurnStart() {
        this.formationTurnManager.detectFormationStatusAtTurnStart();
    }

    detectFormationStatusForActionPoints() {
        this.formationTurnManager.detectFormationStatusForActionPoints();
    }


    updateAttackBoxVisibility() {
        this.displayManager.updateAttackBoxVisibility();
    }
    
    updateGameInfo() {
        this.displayManager.updateGameInfo();
        if (this.shieldBearerManager) {
            this.shieldBearerManager.updateAllShieldBearersProtectionRange();
        }
        // 3.0 城墙/箭塔/军旗：修复单位离开/阵亡后的结构占位，并同步箭塔光环（高度+3/灵活射击）
        if (this.fortificationManager && typeof this.fortificationManager.syncSentinels === 'function') {
            try { this.fortificationManager.syncSentinels(); } catch (_) { /* 结构同步不应阻断 UI 刷新 */ }
        }
    }
    
    updateCardPoolDebugInfo() {
        this.displayManager.updateCardPoolDebugInfo();
    }
    
    checkGameEnd() {
        // 在线权威模式：胜负只能由服务端判定；客户端拿到的快照是按迷雾裁剪的，
        // 直接按“看不到对手单位”判负/判胜会误发 game_over（服务端会当成投降）。
        if (this.isOnlineMode && this.authorityMode) return false;
        return this.battleManager.checkGameEnd();
    }

    checkDeploymentGameEnd() {
        return this.battleManager.checkDeploymentGameEnd();
    }

    checkEnemyInBase(player) {
        return this.battleManager.checkEnemyInBase(player);
    }
    
    /** 刷新页面后重新拉取联机地图（sessionStorage 里的地图数据已被消费） */
    async restoreOnlineMap() {
        const mapName = sessionStorage.getItem('online_map_name');
        if (!mapName) return;
        try {
            const res = await fetch('/api/maps/' + encodeURIComponent(mapName));
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const text = await res.text();
            sessionStorage.setItem('load_map_data', text);
            sessionStorage.setItem('load_map_mode', sessionStorage.getItem('online_map_mode') || 'standard');
            console.log('[Online] 已按名字重新取得地图:', mapName);
        } catch (err) {
            console.error('[Online] 重新拉取联机地图失败:', err.message);
        }
    }

    /* ───────────────────────── 热座·在线测试（v3.1.0.1）───────────────────────── */
    /** 开发者测试预置：最多3张指定锦囊替换P1初始手牌；可选强制下一公共事件（进入战斗即开启）。 */
    applyDeveloperTestPreset() {
        if (this.rulesVersion !== '3.2' || this._developerPresetApplied) return false;
        const preset = this._developerTestPreset || (window.DeveloperTestPreset && window.DeveloperTestPreset.read && window.DeveloperTestPreset.read()) || null;
        if (!preset) return false;
        let changed = false;
        if (Array.isArray(preset.cards) && preset.cards.length && this.cardManager) changed = this.cardManager.applyDeveloperTestCards(preset.cards) || changed;
        if (preset.event && this.publicEventManager && this.publicEventManager.queueForcedEvent(preset.event)) changed = true;
        this._developerPresetApplied = true; return changed;
    }
    _hotseatCloudActiveSeat() { return this.isPreparationPhase ? (Number(this.preparationPhasePlayer) === 2 ? 2 : 1) : (Number(this.playerManager && this.playerManager.currentPlayerId) === 2 ? 2 : 1); }
    _syncHotseatOnlineActor() {
        if (!this.hotseatOnlineTest) return;
        const seat = this._hotseatCloudActiveSeat(); this.onlinePlayerId = seat;
        try { if (this.hotseatAuthorityClient) { this.hotseatAuthorityClient.playerId = seat; } } catch (_) {}
        try { const p1 = document.querySelector('.player-info.player1 .player-label'), p2 = document.querySelector('.player-info.player2 .player-label'); if (p1) p1.textContent = '玩家1' + (seat === 1 ? ' · 当前操作' : ''); if (p2) p2.textContent = '玩家2' + (seat === 2 ? ' · 当前操作' : ''); } catch (_) {}
    }
    _setHotseatOnlineStatus(text,state) {
        try {
            const center = document.querySelector('.center-controls'); let badge = document.getElementById('hotseat-online-badge');
            if (!badge && center) { badge = document.createElement('div'); badge.id = 'hotseat-online-badge'; badge.className = 'hotseat-online-badge'; center.insertBefore(badge, center.firstChild); }
            if (badge) { badge.dataset.state = state || 'connecting'; badge.textContent = '在线测试 · ' + (text || '连接云端权威'); }
            document.body.classList.toggle('hotseat-online-test-mode', !!this.hotseatOnlineTest);
            document.body.dataset.hotseatCloud = state || 'connecting';
        } catch (_) {}
    }
    _applyHotseatCloudSnapshot(payload) {
        this.authorityMode = true;
        // 快照中的迷雾/探索按当前实际座位解释：先切与本地预测一致的座位，再套完整快照。
        if (this.hotseatOnlineTest) this._syncHotseatOnlineActor();
        this.applyAuthoritySnapshot(payload);
        if (this.hotseatOnlineTest) {
            this.simultaneousPreparation = false;
            if (this.isPreparationPhase) { try { this.gameInitManager.showPreparationPhaseUI(this.preparationPhasePlayer || 1); this.gameInitManager.syncInitialGoldButtons && this.gameInitManager.syncInitialGoldButtons(); } catch (_) {} }
            this._syncHotseatOnlineActor();
        }
    }
    _startHotseatOnlineTestIfNeeded() {
        if (this.isServerMode || this.isOnlineMode || this.hotseatOnlineTest || this.loadedFromSave) return false;
        let wanted = false; try { wanted = sessionStorage.getItem('hotseat_online_test') === '1'; } catch (_) {}
        if (!wanted) return false;
        if (this.gameModeType !== 'hotseat' || this.aiPlayerId || this.aiVersusAi || this.gameMode !== 'deployment') { this._setHotseatOnlineStatus('仅热座排兵布阵可用','error'); if (this.displayManager) this.displayManager.showMessage('热座·在线测试仅支持热座排兵布阵新局'); return false; }
        if (typeof HotseatAuthorityClient !== 'function') { this._setHotseatOnlineStatus('客户端脚本缺失','error'); return false; }
        let token = ''; try { token = (window.AccountPanel && window.AccountPanel.getToken && window.AccountPanel.getToken()) || localStorage.getItem('warpiece.account.token') || ''; } catch (_) {}
        if (!token) { this._setHotseatOnlineStatus('需登录账号','error'); if (this.displayManager) this.displayManager.showMessage('在线测试需要登录账号（与在线对战一致）；已按普通热座开局'); return false; }
        // 热座随机地图是本地即时生成、不会落 pendingMapData；从已初始化格数据导出同一张地形图上传。
        if (!this._hotseatCloudMapData) {
            try { this._hotseatCloudMapData = { width: Number(this.gridSizeX), height: Number(this.gridSizeY), cells: this.cellData.map(row => row.map(c => ({ terrainType: c.terrainType, height: c.height, states: Array.isArray(c.states) ? c.states.slice() : [] }))) }; } catch (_) { this._hotseatCloudMapData = null; }
        }
        if (!this._hotseatCloudMapData || !Array.isArray(this._hotseatCloudMapData.cells) || this._hotseatCloudMapData.cells.length !== this._hotseatCloudMapData.height) { this._setHotseatOnlineStatus('缺少地图数据','error'); if (this.displayManager) this.displayManager.showMessage('在线测试无法取得当前随机地图数据，已按普通热座继续'); return false; }
        this.hotseatOnlineTest = true; this.isOnlineMode = true; this.authorityMode = true; this.simultaneousPreparation = false;
        this._syncHotseatOnlineActor(); this._setHotseatOnlineStatus('连接云端权威…','connecting'); this._showSyncOverlay('在线测试：正在上传地图/选卡，等待云端权威…');
        this._hotseatRejectedSeq = null;
        const c = new HotseatAuthorityClient(this); this.hotseatAuthorityClient = c; this.onlineBattle = c; this.onlineSync = new OnlineSyncManager(this);
        c.on('onAuthorityReady', () => { this.authorityMode = true; this._setHotseatOnlineStatus('校验选卡与初始状态…','connecting'); });
        c.on('onAuthoritySnapshot', (payload) => {
            this.authorityMode = true; this._applyHotseatCloudSnapshot(payload);
            if (!this.hotseatOnlineTestReady) { this.hotseatOnlineTestReady = true; this.displayManager.showMessage('在线测试：云端权威已接管，双方操作均由服务器结算'); }
            // 同序号的回滚快照不代表又有操作成功。等新操作得到权威确认再清除拒绝提示。
            if (this._hotseatRejectedSeq == null || c.authoritySeq > this._hotseatRejectedSeq) {
                this._hotseatRejectedSeq = null;
                this._setHotseatOnlineStatus('云端权威','synced');
            }
        });
        c.on('onIntentAck', (p) => {
            if (p && p.intentType === 'endTurn') { this._waitingForTurnAck = false; this._hideSyncOverlay(); if (this._hotseatRejectedSeq == null) this._setHotseatOnlineStatus('云端权威','synced'); }
            if (p && p.intentType === 'playCard' && p.accepted && p.accepted.message) this.displayManager.showMessage(p.accepted.message);
            if (p && p.intentType === 'drawCard' && p.accepted && p.accepted.message) this.displayManager.showMessage(p.accepted.message);
            if (p && p.intentType === 'chooseCardDraft' && p.accepted && p.accepted.message) this.displayManager.showMessage(p.accepted.message);
            if (p && p.intentType === 'discardCard' && p.accepted) this.displayManager.showMessage('已弃掉：' + (p.accepted.cardName || '一张卡牌'));
        });
        c.on('onIntentRejected', (payload) => {
            this._hotseatRejectedSeq = Number(payload && payload.seq) || c.authoritySeq;
            const msg = (payload && payload.error) || '云端判定操作不合法'; try { console.warn('[HotseatOnlineTest] 云端拒绝:', msg, payload && payload.code); } catch (_) {}
            if (payload && payload.snapshot) this._applyHotseatCloudSnapshot({ snapshot: payload.snapshot });
            this._waitingForTurnAck = false; this._hideSyncOverlay(); this._setHotseatOnlineStatus('云端拒绝 · 已回滚','rejected'); this.displayManager.showMessage('在线测试 · 云端拒绝：' + msg);
        });
        c.on('onConnectionChange', (ok) => {
            if (ok) { this.hotseatOnlineTestReady = true; this.authorityMode = true; this._waitingForTurnAck = false; this._hideSyncOverlay(); this._syncHotseatOnlineActor(); this._setHotseatOnlineStatus('云端权威','synced'); }
            else if (!c.destroyed) { this._setHotseatOnlineStatus('连接已断开','disconnected'); this.displayManager.showMessage('在线测试：与云端连接已断开，请重新开局'); }
        });
        c.on('onGameOver', (data) => { this._setHotseatOnlineStatus('对局已结算','finished'); this.handleRemoteGameOver(data && data.winner); });
        c.on('onError', (d) => { this._setHotseatOnlineStatus((d && d.message) || '连接错误','error'); if (d && d.message) this.displayManager.showMessage('在线测试：' + d.message); });
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'; c.connect(`${protocol}//${window.location.host}`); return true;
    }

    setupOnlineBattle() {
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${window.location.host}`;
        const reconnectRoomId = sessionStorage.getItem('online_room_id') || '';

        this.onlineBattle = new OnlineBattle();
        this.onlineSync = new OnlineSyncManager(this);

        let reconnected = false;
        let reconnectAttempts = 0;
        let reconnectTimer = null;
        let reconnectWsTimer = null;
        this._onlineLeaving = false;

        const currentAccount = () => {
            try {
                const A = (typeof window !== 'undefined' && window.AccountSession) || (typeof AccountSession !== 'undefined' ? AccountSession : null);
                return A && typeof A.current === 'function' ? A.current() : null;
            } catch (_) { return null; }
        };
        const rememberResume = (data) => {
            try {
                const acct = currentAccount();
                if (!acct || !acct.id || !data || !data.resumeId || !data.sealedCheckpoint) return false;
                this._currentResume = {
                    resumeId: data.resumeId,
                    playerId: Number(data.playerId) || this.onlinePlayerId || 1,
                    accountId: String(acct.id)
                };
                if (!window.OnlineResumeStore || typeof window.OnlineResumeStore.save !== 'function') return false;
                window.OnlineResumeStore.save(acct.id, {
                    resumeId: data.resumeId,
                    roomId: data.roomId || null,
                    originRoomId: data.originRoomId || data.roomId || null,
                    playerId: this._currentResume.playerId,
                    resumeToken: data.resumeToken,
                    sealedCheckpoint: data.sealedCheckpoint,
                    checkpointHash: data.checkpointHash || null,
                    stateHash: data.stateHash || null,
                    seq: data.seq,
                    round: data.round,
                    currentPlayerId: data.currentPlayerId,
                    phase: data.phase,
                    mapName: data.mapName,
                    mode: data.mode,
                    opponentName: data.opponentName || null,
                    expiresAt: data.expiresAt,
                    issuedAt: data.issuedAt,
                    reason: data.reason || 'checkpoint',
                    state: 'active',
                    savedAt: Date.now()
                });
                return true;
            } catch (_) { return false; }
        };
        const markResumeDisconnected = () => {
            try {
                const acct = currentAccount();
                const cur = this._currentResume;
                if (acct && acct.id && cur && window.OnlineResumeStore) {
                    window.OnlineResumeStore.markDisconnected(acct.id, cur.resumeId, cur.playerId);
                }
            } catch (_) { /* ignore */ }
        };
        const removeResumeRecord = () => {
            try {
                const acct = currentAccount();
                const cur = this._currentResume;
                if (acct && acct.id && cur && window.OnlineResumeStore) {
                    window.OnlineResumeStore.remove(acct.id, cur.resumeId, cur.playerId);
                }
            } catch (_) { /* ignore */ }
        };
        const scheduleAutoReconnect = () => {
            if (this._onlineLeaving || reconnectWsTimer) return;
            if (!this.gameActive && !this.isPreparationPhase) return;
            reconnectWsTimer = setTimeout(() => {
                reconnectWsTimer = null;
                if (this._onlineLeaving || !this.onlineBattle || this.onlineBattle.connected) return;
                try {
                    console.warn('[Online] 连接中断，尝试自动重连…');
                    this.onlineBattle.connect(wsUrl);
                } catch (err) {
                    scheduleAutoReconnect();
                }
            }, 1500);
        };
        try {
            window.addEventListener('pagehide', () => { markResumeDisconnected(); });
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') markResumeDisconnected(); });
        } catch (_) { /* ignore */ }

        // 大厅跳进对局页会换一条 WebSocket：连着就立刻坐回原座位，失败就退避重试
        const tryReconnect = () => {
            if (reconnected || !reconnectRoomId) return;
            if (!this.onlineBattle || !this.onlineBattle.connected) return;
            if (reconnectAttempts >= 8) {
                this.displayManager.showMessage('无法回到原房间；进度已保存在本机，请到在线大厅点「继续上局」');
                this._onlineLeaving = true;
                try {
                    sessionStorage.removeItem('online_room_id');
                    sessionStorage.removeItem('online_battle_active');
                } catch (_) { /* ignore */ }
                setTimeout(() => { try { window.location.href = 'start.html'; } catch (_) { /* ignore */ } }, 2200);
                return;
            }
            reconnectAttempts++;
            this.onlineBattle._send({
                type: 'reconnect',
                roomId: reconnectRoomId,
                playerId: this.onlinePlayerId
            });
            if (reconnectTimer) clearTimeout(reconnectTimer);
            reconnectTimer = setTimeout(tryReconnect, 1200);
        };

        this.onlineBattle.on('onConnectionChange', (connected) => {
            if (connected) {
                if (reconnectWsTimer) { clearTimeout(reconnectWsTimer); reconnectWsTimer = null; }
                tryReconnect();
            } else {
                // 连接断开后允许下一次“自动重连成功”重新走 reconnect 握手
                reconnected = false;
                markResumeDisconnected();
                if (this.gameActive) {
                    this.displayManager.showMessage('与服务器的连接已断开，正在尝试重连；当前进度已保存在本机');
                }
                scheduleAutoReconnect();
            }
        });

        this.onlineBattle.on('onReconnectOk', (data) => {
            reconnected = true;
            reconnectAttempts = 0;
            this._onlineLeaving = false;
            try {
                const acct = currentAccount();
                const cur = this._currentResume;
                if (acct && cur && window.OnlineResumeStore) window.OnlineResumeStore.markActive(acct.id, cur.resumeId, cur.playerId);
            } catch (_) { /* ignore */ }
            if (reconnectTimer) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
        });

        this.onlineBattle.on('onOpponentReconnected', () => {
            this.displayManager.showMessage('对手已重新连接');
        });

        this.onlineBattle.on('onRoomClosed', (d) => {
            const reason = d && d.reason;
            this._onlineLeaving = true;
            if (reconnectWsTimer) { clearTimeout(reconnectWsTimer); reconnectWsTimer = null; }
            if (reason === 'resumed') {
                // 这一局已被双方在大厅用新房间续上，旧标签页回大厅
                try { window.location.href = 'start.html'; } catch (_) { /* ignore */ }
                return;
            }
            if (reason === 'host_left') {
                removeResumeRecord();
                this.displayManager.showMessage('房主已离开，房间已解散');
            } else if (reason === 'reconnect_timeout') {
                markResumeDisconnected();
                this.displayManager.showMessage('房间已关闭；本机已保存进度，双方可在在线大厅点「继续上局」');
            } else {
                this.displayManager.showMessage('房间已关闭');
            }
            setTimeout(() => { try { window.location.href = 'start.html'; } catch (_) { /* ignore */ } }, 2000);
        });

        this.onlineBattle.on('onOpponentLeft', () => {
            this._onlineLeaving = true;
            removeResumeRecord();
            this.displayManager.showMessage('对手已退出对局');
            setTimeout(() => { try { window.location.href = 'start.html'; } catch (_) { /* ignore */ } }, 1500);
        });

        this.onlineBattle.on('onError', (err) => {
            const msg = (err && err.message) || '未知错误';
            console.warn('[Online] 服务器提示: ' + msg);
        });

        this.onlineBattle.on('onGameStateUpdate', (stateData, fromPlayer) => {
            this.applyOnlineGameState(stateData);
        });

        this.onlineBattle.on('onOpponentOp', (op, opData, fromPlayer) => {
            this.onlineSync.receive(op, opData);
        });

        this.onlineBattle.on('onPrepPlace', (unitData, fromPlayer) => {
            if (!this.isPreparationPhase) return;
            this._onlinePrepReceiving = true;
            this.placePiece(unitData.row, unitData.col, unitData.player, unitData.type);
            if (unitData.direction) {
                const piece = this.grid[unitData.row][unitData.col];
                if (piece) {
                    piece.direction = unitData.direction;
                }
            }
            if (this.reloadAllPieces) {
                this.reloadAllPieces();
            }
            this._onlinePrepReceiving = false;
        });

        this.onlineBattle.on('onPrepSkip', (stateData, fromPlayer) => {
            this.handleOnlinePrepSkip(stateData, fromPlayer);
        });

        this.onlineBattle.on('onGameOver', (data) => {
            this.handleRemoteGameOver(data.winner);
        });

        this.onlineBattle.on('onTurnAck', () => {
            this._hideSyncOverlay();
        });

        this.onlineBattle.on('onOpponentDisconnected', () => {
            markResumeDisconnected();
            this.displayManager.showMessage('对手已断开连接，对局已暂停并保存进度；可等待对手重连，或回大厅双方选择「继续上局」');
        });

        /* ── 服务端权威通道 ── */
        this.onlineBattle.on('onAuthorityReady', (payload) => {
            this.authorityMode = true;
            this.displayManager.showMessage('已连接权威服务器，规则判定以服务器为准');
        });

        this.onlineBattle.on('onAuthoritySnapshot', (payload) => {
            // 能收到权威快照就说明这局由服务端判定（重连后也走这条路）
            this.authorityMode = true;
            this.applyAuthoritySnapshot(payload);
        });

        this.onlineBattle.on('onAuthorityEvents', (events) => {
            this.onlineSync.receiveBatch(events);
        });

        this.onlineBattle.on('onIntentAck', (payload) => {
            if (payload && payload.intentType === 'endTurn') {
                this._waitingForTurnAck = false;
                this._hideSyncOverlay();
            }
            if (payload && payload.intentType === 'playCard') {
                const msg = payload.accepted && payload.accepted.message;
                if (msg) this.displayManager.showMessage(msg);
            }
            if (payload && payload.intentType === 'drawCard') {
                const a = payload.accepted || {};
                if (a.message) this.displayManager.showMessage(a.message);
            }
            if (payload && payload.intentType === 'chooseCardDraft') {
                const a = payload.accepted || {}; if (a.message) this.displayManager.showMessage(a.message);
            }
            if (payload && payload.intentType === 'discardCard') {
                const a = payload.accepted || {};
                this.displayManager.showMessage('已弃掉：' + (a.cardName || '一张卡牌'));
            }
        });

        /* ── 断线续玩检查点 ── */
        this.onlineBattle.on('onResumeCheckpoint', (data) => {
            if (data) rememberResume(data);
        });

        this.onlineBattle.on('onIntentRejected', (payload) => {
            const message = (payload && payload.error) || '服务器判定该操作不合法';
            let intentType = null;
            let lastIntent = null;
            try {
                const last = this.onlineBattle.recentIntents && this.onlineBattle.recentIntents.length
                    ? this.onlineBattle.recentIntents[this.onlineBattle.recentIntents.length - 1].intent : null;
                lastIntent = last || null;
                intentType = last && last.type ? last.type : null;
                this.recordFailedOperation('SERVER_REJECTED', {
                    code: payload && payload.code,
                    error: message,
                    intentType,
                    intent: lastIntent
                });
            } catch (_) { /* ignore */ }
            // 静默拒绝：服务端判定不合法只写入控制台日志 / 快照的
            // onlineBattle.recentFailures + game.failedOperations(SERVER_REJECTED)，
            // 用权威快照回滚本地预测即可；不再弹可见提示条干扰操作。
            try {
                console.warn(`[Authority] 服务器静默拒绝 intent=${intentType || '?'} code=${(payload && payload.code) || '?'}: ${message}`);
            } catch (_) { /* ignore */ }
            if (payload && payload.snapshot) {
                this.applyAuthoritySnapshot({ snapshot: payload.snapshot });
            } else {
                // 没有随拒绝下发快照（极旧服务端/连接错误）时，也保持本地与上次权威状态一致
                if (this.lastAuthoritySnapshot && this.lastAuthoritySnapshot.save) {
                    try { this.applyAuthoritySnapshot({ snapshot: { save: this.lastAuthoritySnapshot.save, meta: this.lastAuthoritySnapshot.meta } }); } catch (_) { /* ignore */ }
                }
            }
        });

        this.onlineBattle.connect(wsUrl);

        this.updateOnlinePlayerLabels();
    }

    /** 应用服务端权威快照（开局/回合边界/重连/被拒回滚都走这里） */
    applyAuthoritySnapshot(payload) {
        const snapshot = payload && payload.snapshot;
        if (!snapshot || !snapshot.save) return;
        // 卡牌表现（光武附体等）播放期间暂存权威快照，动画结束后再由 CardManager 应用，
        // 保证客户端「先动画、后结算」且伤害只由服务端权威结算一次。
        if (!this._flushingCardFxSnapshot && this.cardManager &&
            typeof this.cardManager.shouldDeferSnapshot === 'function' &&
            this.cardManager.shouldDeferSnapshot(payload)) return;
        // 续玩/刷新进入新局页时，权威首帧可能早于 initializeGame 到达：先排队，等棋盘就绪再应用
        const ready = this._gameInitialized === true && Array.isArray(this.grid) && this.grid.length > 0 && !!this.turnManager;
        if (!ready) {
            this._pendingAuthoritySnapshot = payload;
            const tries = this._pendingAuthoritySnapshotTries || 0;
            if (tries < 80) {
                this._pendingAuthoritySnapshotTries = tries + 1;
                if (this._pendingAuthoritySnapshotTimer) clearTimeout(this._pendingAuthoritySnapshotTimer);
                this._pendingAuthoritySnapshotTimer = setTimeout(() => {
                    this._pendingAuthoritySnapshotTimer = null;
                    const pending = this._pendingAuthoritySnapshot;
                    this._pendingAuthoritySnapshot = null;
                    if (pending) this.applyAuthoritySnapshot(pending);
                }, 250);
            }
            return;
        }
        this._pendingAuthoritySnapshotTries = 0;
        // 快照会重建单位/清空选择：先记住选择，移动/同步后同一回合内恢复，
        // 否则多选移动一次后选中状态就被服务端快照清掉了。
        const prevPlayer = this.playerManager ? this.playerManager.currentPlayerId : null;
        const prevSelectedIds = (this.selectedPieces || []).map(p => p && p.id).filter(Boolean);
        const prevFocusSerial = this.turnManager.focusSerial;
        const wasPreparing = this.isPreparationPhase;
        const prevSingleId = this.selectedPiece && this.selectedPiece.id;
        try {
            this.saveManager.applySaveData(snapshot.save);
            this.reloadAllPieces();
            // 快照会重建手牌/清空选卡：清掉可能残留的选卡提示/预览/选中态
            try {
                if (this.cardManager) {
                    if (typeof this.cardManager.resetAfterSnapshot === 'function') this.cardManager.resetAfterSnapshot();
                    else if (typeof this.cardManager.cancelSelection === 'function') this.cardManager.cancelSelection();
                }
                document.querySelectorAll('.card.selected').forEach(el => el.classList.remove('selected'));
            } catch (_) { /* ignore */ }
            // 滚动联通：中途通过卡牌/快照开启滚筒地图时，补建主投影并刷新
            try {
                if (this.scrollingMap && this.projectionManager) {
                    if (!this.projectionManager.projections || !this.projectionManager.projections.has(0)) {
                        this.projectionManager.createPrimaryProjection();
                    }
                    this.projectionManager.updateProjections();
                }
            } catch (err) { console.warn('[Online] 恢复滚动地图投影失败:', err.message); }
            // 首帧权威快照/续玩慢机补偿：实时对局尚未完成初始镜头定位时补对准己方半场
            if (!this._cameraInitialized && this.isOnlineMode && this.onlinePlayerId && this.mapWindowManager &&
                typeof this.mapWindowManager.centerOnPlayerBase === 'function') {
                try {
                    if (this.mapWindowManager.centerOnPlayerBase(Number(this.onlinePlayerId) === 2 ? 2 : 1)) {
                        this._cameraInitialized = true;
                    }
                } catch (_) { /* ignore */ }
            }
            if (!this.hotseatOnlineTest) this.updateOnlinePlayerLabels();
            if (this.playerManager) this.playerManager.updatePlayerUI();
            if (this.displayManager) {
                this.displayManager.updateGameInfo();
                this.displayManager.updatePersistentDisplay && this.displayManager.updatePersistentDisplay();
            }
            if (this.fogOfWarManager) this.fogOfWarManager.updateFog();
            if (this.isOnlineMode && !this.isPreparationPhase &&
                (wasPreparing || this.turnManager.focusSerial !== prevFocusSerial)) {
                this.turnManager.focusTurn?.(this.playerManager.currentPlayerId);
            }
            this._restoreSelectionAfterSnapshot(prevPlayer, prevSelectedIds, prevSingleId);
            this._waitingForTurnAck = false;
            this._hideSyncOverlay();
            this.authorityMeta = snapshot.meta || null;
            // 供 BUG 速记附带「服务端权威状态」：和客户端本地状态一起交，联机不同步问题能直接对比
            this.lastAuthoritySnapshot = {
                at: new Date().toISOString(),
                reason: (payload && payload.reason) || null,
                meta: snapshot.meta || null,
                save: snapshot.save
            };
            this._authoritySnapshotApplied = true;
            // 续玩首帧到达前可能误弹了在线选卡；若快照已带本局 loadout，立即关闭
            this._dismissStaleOnlineLoadoutAfterSnapshot();
            if (this.isOnlineMode && this.onlineBattle && !this.hotseatOnlineTest) {
                if ('opponentPreview' in snapshot) this.onlineBattle.opponentPreview = snapshot.opponentPreview;
                window.LoadoutSelection?.syncOnline?.(this.onlineBattle, this);
            }
        } catch (err) {
            console.error('[Online] 应用权威快照失败:', err);
        }
    }

    /** 权威快照应用后恢复同一回合内的选择（尤其是多选移动后的继续移动） */
    _restoreSelectionAfterSnapshot(prevPlayer, selectedIds, singleId) {
        try {
            if (!this.playerManager || this.playerManager.currentPlayerId !== prevPlayer) return;
            const findPiece = (id) => {
                if (!id) return null;
                if (this.unitRegistry && this.unitRegistry.getById) {
                    const p = this.unitRegistry.getById(id);
                    if (p && !p.isDead) return p;
                }
                for (let r = 0; r < this.gridSizeY; r++) {
                    for (let c = 0; c < this.gridSizeX; c++) {
                        const p = this.grid[r][c];
                        if (p && p.id === id && !p.isDead) return p;
                    }
                }
                return null;
            };
            if (selectedIds && selectedIds.length > 1) {
                const pieces = selectedIds.map(findPiece).filter(Boolean);
                if (pieces.length > 1) {
                    this.selectedPieces = pieces;
                    this.selectedPiece = null;
                    if (this.selectionManager && typeof this.selectionManager.showAttackIndicatorsForMultiple === 'function') {
                        this.selectionManager.showAttackIndicatorsForMultiple(pieces);
                    }
                }
            } else if (singleId) {
                const piece = findPiece(singleId);
                if (piece && this.selectionManager) {
                    this.selectionManager.selectPiece(piece.row, piece.col, piece.id);
                }
            }
        } catch (_) { /* 选择恢复失败不影响对局 */ }
    }

    /** 服务端下发的一条规则事件（对手侧渲染入口） */
    handleAuthorityEvent(op, data) {
        switch (op) {
            case 'move_piece':
            case 'attack':
            case 'piece_death':
            case 'draw_card':
            case 'upgrade_base':
                this.onlineSync.receive(op, data);
                return;

            case 'prep_place': {
                this._onlinePrepReceiving = true;
                try {
                    this.placePiece(data.row, data.col, data.player, data.type);
                    if (data.direction) {
                        const piece = this.grid[data.row] && this.grid[data.row][data.col];
                        if (piece) piece.direction = data.direction;
                    }
                    if (this.reloadAllPieces) this.reloadAllPieces();
                } finally {
                    this._onlinePrepReceiving = false;
                }
                return;
            }

            case 'prep_place_building': {
                // 3.0 在线权威：对手/服务端下发建筑（军旗/城墙/箭塔/篝火）落位
                const st = (data && (data.structure || data)) || null;
                if (st && this.fortificationManager && typeof this.fortificationManager.applyRemotePlacement === 'function') {
                    this._onlinePrepReceiving = true;
                    try {
                        this.fortificationManager.applyRemotePlacement(st);
                        if (this.buildingManager && this.buildingManager.updateDeploymentPanel) {
                            try { this.buildingManager.updateDeploymentPanel(); } catch (_) { /* ignore */ }
                        }
                        if (this.updateGameInfo) this.updateGameInfo();
                    } finally {
                        this._onlinePrepReceiving = false;
                    }
                }
                return;
            }

            case 'play_card': {
                const cardName = (data && data.cardName) || '一张卡';
                if (data && data.player === this.onlinePlayerId && data.message) {
                    // 极少数情况下自己的事件回流；正常发起方走 intent_ack
                    if (this.displayManager) this.displayManager.showMessage(data.message);
                } else if (this.displayManager) {
                    const detail = data && data.message ? ' — ' + data.message : '';
                    this.displayManager.showMessage('对手使用了卡牌：' + cardName + detail);
                }
                return;
            }

            case 'discard_card': {
                const cardName = (data && data.cardName) || '一张卡牌';
                if (this.displayManager) this.displayManager.showMessage('对手弃掉了：' + cardName);
                return;
            }

            case 'card_fx': {
                // 在线卡牌表现事件（光武附体陨石落点等）：只做客户端动画，不改规则状态
                if (this.cardManager && typeof this.cardManager.handleRemoteCardFx === 'function') {
                    this.cardManager.handleRemoteCardFx(data);
                }
                return;
            }

            case 'recruit': {
                // 对手招募的援兵：本地补一个同名单位（随后还有整状态快照对齐）
                this._onlinePrepReceiving = true;
                try {
                    this.placePiece(data.row, data.col, data.player, 'civilian');
                } finally {
                    this._onlinePrepReceiving = false;
                }
                return;
            }

            case 'game_over':
                this.handleRemoteGameOver(data && data.winner);
                return;

            default:
                // prep_skip / turn_end / attack_summary 由随后的权威快照体现
                return;
        }
    }

    handleOnlinePrepSkip(stateData, fromPlayer) {
        this._onlinePrepReceiving = true;
        this.saveManager.applySaveData(stateData);
        this.reloadAllPieces();

        if (this.isPreparationPhase) {
            if (fromPlayer === 1) {
                this.player1PreparationComplete = true;
                this.preparationPhasePlayer = 2;
                this.playerManager.currentPlayerId = 2;
                this.playerManager.updatePlayerUI();
                if (this.gameInitManager) {
                    this.gameInitManager.showPreparationPhaseUI(2);
                }
                if (this.buildingManager) {
                    this.buildingManager.exitBuildingMode();
                    this.buildingManager.selectedDeploymentIndex = 0;
                    this.buildingManager.updateDeploymentSelection();
                    this.buildingManager.updateDeploymentPanel();
                }
            } else {
                this.player2PreparationComplete = true;
                if (this.gameInitManager) {
                    this.gameInitManager.endPreparationPhase();
                }
                this.displayManager.showMessage('准备阶段结束，战斗开始！');
            }
        }

        this._onlinePrepReceiving = false;
    }

    updateOnlinePlayerLabels() {
        const p1Label = document.querySelector('.player-info.player1 .player-label');
        const p2Label = document.querySelector('.player-info.player2 .player-label');

        if (this.onlinePlayerId === 1) {
            if (p1Label) p1Label.textContent = '玩家1 (我方)';
            if (p2Label) p2Label.textContent = '玩家2 (对手)';
        } else {
            if (p1Label) p1Label.textContent = '玩家1 (对手)';
            if (p2Label) p2Label.textContent = '玩家2 (我方)';
        }

        const centerControls = document.querySelector('.center-controls');
        if (centerControls) {
            let badge = document.getElementById('online-badge');
            if (!badge) {
                badge = document.createElement('div');
                badge.id = 'online-badge';
                badge.className = 'online-badge';
                centerControls.insertBefore(badge, centerControls.firstChild);
            }
            badge.textContent = '在线对战';
        }
    }

    applyOnlineGameState(stateData) {
        if (!stateData) return;
        // 重连时服务端可能在本局初始化完成前就推状态：先存着，等棋盘就绪再应用
        const ready = Array.isArray(this.grid) && this.grid.length > 0 && this.turnManager;
        if (!ready) {
            this._pendingOnlineState = stateData;
            const tries = this._pendingOnlineStateTries || 0;
            if (tries < 20) {
                this._pendingOnlineStateTries = tries + 1;
                if (this._pendingOnlineStateTimer) clearTimeout(this._pendingOnlineStateTimer);
                this._pendingOnlineStateTimer = setTimeout(() => {
                    this._pendingOnlineStateTimer = null;
                    const pending = this._pendingOnlineState;
                    this._pendingOnlineState = null;
                    if (pending) this.applyOnlineGameState(pending);
                }, 500);
            }
            return;
        }
        this._pendingOnlineStateTries = 0;
        try {
            this.saveManager.applySaveData(stateData);
            this._authoritySnapshotApplied = true;
            this._dismissStaleOnlineLoadoutAfterSnapshot();

            this.reloadAllPieces();

            this.updateOnlinePlayerLabels();

            if (this.playerManager) {
                this.playerManager.updatePlayerUI();
            }
            if (this.displayManager) {
                this.displayManager.updateGameInfo();
            }
            if (this.fogOfWarManager) {
                this.fogOfWarManager.updateFog();
            }
            if (this.displayManager) {
                this.displayManager.showMessage('收到对手的回合数据');
            }

            if (this.onlineBattle && this.onlineBattle.connected) {
                this.onlineBattle.sendTurnAck();
            }
        } catch (e) {
            console.error('应用对手状态失败:', e);
        }
    }

    reloadAllPieces() {
        this.displayManager.reloadAllPieces();
    }

    handleRemoteGameOver(winner) {
        this._onlineLeaving = true;
        try { if (typeof window !== 'undefined' && window.LocalAutoResume && window.LocalAutoResume.clear) window.LocalAutoResume.clear(); } catch (_) { /* ignore */ }
        try {
            const acct = (typeof window !== 'undefined' && window.AccountSession) || (typeof AccountSession !== 'undefined' ? AccountSession : null);
            const cur = this._currentResume;
            if (acct && cur && window.OnlineResumeStore) {
                const a = acct.current ? acct.current() : null;
                if (a && a.id) window.OnlineResumeStore.remove(a.id, cur.resumeId, cur.playerId);
            }
        } catch (_) { /* ignore */ }
        this.gameActive = false;
        const isMe = winner === this.onlinePlayerId;
        const text = this.hotseatOnlineTest ? ('在线测试结算：玩家' + (Number(winner) === 2 ? '2' : '1') + '获胜！') : (isMe ? '你赢了！' : '你输了...');
        this.displayManager.showVictoryScreen(text);
        if (this._victoryReturnTimer) clearTimeout(this._victoryReturnTimer);
        this._victoryReturnTimer = setTimeout(() => {
            this._victoryReturnTimer = null;
            window.location.href = 'start.html';
        }, 5000);
    }

    endGame(winner) {
        // 在线权威模式：本地不结算胜负，也不向服务端发 game_over（服务端会把它当投降）。
        if (this.isOnlineMode && this.authorityMode) {
            console.warn('[Online] 忽略客户端本地 endGame，等待服务端判定:', winner);
            return;
        }
        if (this._endGameReturnTimer) {
            clearTimeout(this._endGameReturnTimer);
            this._endGameReturnTimer = null;
        }
        // 对局已结束：清掉本机刷新自动续玩快照，刷新不会把已结束的对局重新开起来
        try { if (typeof window !== 'undefined' && window.LocalAutoResume && window.LocalAutoResume.clear) window.LocalAutoResume.clear(); } catch (_) { /* ignore */ }
        this.gameActive = false;
        const rounds = this.turnManager ? this.turnManager.roundNumber : 1;

        // 保存录像
        this._saveReplay(winner, rounds);

        if (this.isOnlineMode && this.onlineBattle && this.onlineBattle.connected) {
            this.onlineBattle.declareGameOver(winner);
            const isMe = winner === this.onlinePlayerId;
            const text = isMe ? '你赢了！' : '你输了...';
            this.displayManager.showVictoryScreen(text);
            if (this._victoryReturnTimer) clearTimeout(this._victoryReturnTimer);
            this._victoryReturnTimer = setTimeout(() => {
                this._victoryReturnTimer = null;
                window.location.href = 'start.html';
            }, 5000);
        } else {
            // 热座 / 人机 / 单机：显示胜利遮罩并 5 秒后自动回主菜单（此前只弹居中文字，永不返回）
            const text = winner === 1 ? '玩家1获胜！' : (winner === 2 ? '玩家2获胜！' : '平局！');
            if (this.displayManager && typeof this.displayManager.showVictoryScreen === 'function') {
                this.displayManager.showVictoryScreen(text);
            } else if (this.displayManager && typeof this.displayManager.showMessage === 'function') {
                this.displayManager.showMessage(text);
            }
            this._endGameReturnTimer = setTimeout(() => {
                this._endGameReturnTimer = null;
                try {
                    // 权威引擎沙箱无真实页面导航；真实浏览器才跳回主菜单
                    if (typeof window === 'undefined' || !window.location) return;
                    if (window.navigator && window.navigator.userAgent === 'warpiece-authoritative') return;
                    window.location.href = 'start.html';
                } catch (_) { /* ignore */ }
            }, 5000);
            // Node 测试环境：unref 定时器，避免仅因等待自动返回而挂住进程
            if (this._endGameReturnTimer && typeof this._endGameReturnTimer.unref === 'function') {
                this._endGameReturnTimer.unref();
            }
        }
    }

    /* ─── 录像录制 ─── */
    _initReplay() {
        this._replayActions = [];
        this._replayStep = 0;
        this._replayPid = 0;
        // 收集初始单位
        this._replayInitialUnits = [];
        for (let r = 0; r < this.gridSizeY; r++) {
            for (let c = 0; c < this.gridSizeX; c++) {
                const p = this.grid[r][c];
                if (p && !p.isDead) {
                    this._replayInitialUnits.push({
                        uid: p.id || p.uid,
                        type: p.type,
                        player: p.player,
                        row: r, col: c,
                    });
                }
            }
        }
    }

    _recordAction(actionType, unitId, targetRow, targetCol, deployType) {
        if (!this._replayActions) this._initReplay();
        const phase = this.isPreparationPhase ? 'preparation' : 'battle';
        this._replayActions.push({
            step: this._replayStep++,
            player: this.playerManager.currentPlayerId || 1,
            phase: phase,
            action_type: actionType,
            deploy_type: deployType || '',
            unit_id: unitId || '',
            target_row: targetRow || -1,
            target_col: targetCol || -1,
        });
        // 同步进 BUG 快照的操作流水（再点同格不会被上面的去重误伤：类型/坐标一致但时间差通常 >400ms）
        this.recordOperation(actionType, {
            unitId: unitId || null,
            row: (targetRow !== undefined && targetRow !== null) ? targetRow : null,
            col: (targetCol !== undefined && targetCol !== null) ? targetCol : null,
            deployType: deployType || null
        });
    }

    _saveReplay(winner, rounds) {
        if (!this._replayActions || this._replayActions.length === 0) return;
        const replayData = {
            type: 'replay',
            version: '3.0',
            timestamp: new Date().toISOString(),
            seed: Date.now(),
            grid_data: null,
            initial_units: this._replayInitialUnits || [],
            actions: this._replayActions,
            total_steps: this._replayStep,
            result: { winner, rounds, total_steps: this._replayStep },
        };
        // POST to server
        fetch('/api/replay', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(replayData),
        }).then(r => r.json()).then(res => {
            console.log(`[Replay] 已保存: ${res.filename}`);
        }).catch(err => {
            console.error('[Replay] 保存失败:', err);
        });
    }

    /* ─── Python AI 桥接 ─── */
    async _requestAIAction(stateData) {
        try {
            const res = await fetch('/api/ai_action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(stateData),
                timeout: 35000,
            });
            if (!res.ok) return null;
            return await res.json();
        } catch {
            return null;
        }
    }

    /**
     * 收集 AI 桥接状态（2026-12-21 修复版）：
     * - 地形/高度完整传给 Python（grid_data）；宽高显式传 grid_width/grid_height；
     * - 单位从 unitRegistry 收集并按 id 去重（多格单位不再重复计数）；缺 registry 时遍历 grid 也按 id 去重；
     * - 传真实已攻击状态（aiAttackedUnits / attackedUnits / 兵种标记 / 冷却），避免 AI 选择已攻击单位再动；
     * - 战争迷雾：只把 AI 当前视野内的敌军交给 Python（computeFogGridFor(pid)），不利用隐藏敌人实时位置；
     * - 传首移 AP/回合开始阵型人数/金币等，使 Python 模拟器 AP 与真实对局一致。
     */
    async _collectAIBridgeState(playerId) {
        // 显式传 pid：AI 回合里必须按「排队的 AI 玩家」取状态，
        // 不能读实时的 currentPlayerId（中途被玩家操作改掉时会把玩家方单位喂给 AI）
        const pid = (playerId === 1 || playerId === 2) ? playerId : this.playerManager.currentPlayerId;
        const gx = Number(this.gridSizeX) || 50;
        const gy = Number(this.gridSizeY) || 30;
        const pm = this.playerManager;
        const mm = this.movementManager;

        // 1) 地形/高度（每格至少 {terrainType,height}；保留 states 无必要）
        const gridData = [];
        for (let r = 0; r < gy; r++) {
            const row = [];
            for (let c = 0; c < gx; c++) {
                let cell = null;
                try { cell = (this.gridManager && typeof this.gridManager.getCellData === 'function') ? this.gridManager.getCellData(r, c) : null; } catch (_) { cell = null; }
                row.push({
                    terrainType: (cell && cell.terrainType) || 'plains',
                    height: (cell && typeof cell.height === 'number') ? cell.height : 0
                });
            }
            gridData.push(row);
        }

        // 2) 战争迷雾可见格（仅对 AI 当前玩家；未开启/无迷雾时返回 null = 全可见）
        let fogGrid = null;
        try {
            const fog = this.fogOfWarManager;
            if (fog && fog.fogEnabled !== false && !this.isPreparationPhase && typeof fog.computeFogGridFor === 'function') {
                fogGrid = fog.computeFogGridFor(pid);
            }
        } catch (_) { fogGrid = null; }
        const isEnemyVisible = (u) => {
            if (!u || u.player === pid) return true;
            if (!fogGrid) return true;
            try {
                const idx = Number(u.row) * gx + Number(u.col);
                return fogGrid[idx] === 1;
            } catch (_) { return true; }
        };

        // 3) 单位去重收集：优先 unitRegistry；否则按 grid 扫描并用 id 去重（首个锚点）
        const seen = new Map();
        const collect = (u) => {
            if (!u || u.isDead || u.health <= 0) return;
            const key = String(u.id || u.uid || '');
            if (!key || seen.has(key)) return;
            seen.set(key, u);
        };
        if (this.unitRegistry && typeof this.unitRegistry.getAll === 'function') {
            for (const u of this.unitRegistry.getAll()) collect(u);
        } else {
            for (let r = 0; r < gy; r++) {
                for (let c = 0; c < gx; c++) {
                    const p = this.grid && this.grid[r] ? this.grid[r][c] : null;
                    if (p) collect(p);
                }
            }
        }

        const attackedByAi = this.aiAttackedUnits;
        const isUnitAttacked = (u) => {
            const id = String(u.id || u.uid || '');
            if (u.hasAttacked || u.attackedShieldThisTurn) return true;
            if (attackedByAi && attackedByAi.has(id)) return true;
            if (u.attacksThisTurn > 0) return true;
            if (u.type === 'elephant_warrior' && u.elephantHasAttackedThisTurn) return true;
            if (u.type === 'ballista' && (u.ballistaHasAttackedThisTurn || u.ballistaSpacePressedThisTurn)) return true;
            try {
                if (pm && typeof pm.hasUnitAttacked === 'function' && (pm.hasUnitAttacked(id) || pm.hasUnitAttacked(String(id)))) return true;
            } catch (_) { /* ignore */ }
            // 兵种管理器本回合使用标记（治疗/骑兵/盾兵/弓弩等）
            try {
                const mgrByType = {
                    healer: this.healerManager, cavalry: this.cavalryManager,
                    shield_bearer: this.shieldBearerManager, archer: this.archerManager,
                    crossbowman: this.crossbowmanManager, mage: this.mageManager,
                    ballista: this.ballistaManager, elephant_warrior: this.elephantWarriorManager,
                    thrower: this.throwerManager, strongman: this.strongmanManager,
                    sword_warrior: this.swordWarriorManager, spearman: this.spearmanManager,
                    axe_warrior: this.axeWarriorManager, armor_destroyer: this.armorDestroyerManager,
                    knight: this.knightManager, knight_apprentice: this.knightApprenticeManager
                };
                const mgr = mgrByType[u.type];
                if (mgr && mgr.usedThisTurn && typeof mgr.usedThisTurn.has === 'function' && mgr.usedThisTurn.has(id)) return true;
            } catch (_) { /* ignore */ }
            return false;
        };
        const maxTurnStartFormationSize = (u) => {
            let best = 0;
            try {
                const tsf = u.turnStartFormations;
                if (tsf && typeof tsf.forEach === 'function') {
                    tsf.forEach((val, key) => {
                        const m = /#(\d+)/.exec(String(key));
                        if (m) best = Math.max(best, Number(m[1]) || 0);
                    });
                }
            } catch (_) { /* ignore */ }
            return best;
        };
        const cooldownOf = (u) => {
            const cand = [u.currentCooldown, u.ballistaCurrentCooldown, u.mageCurrentCooldown, u.healerCurrentCooldown, u.crossbowmanCurrentCooldown];
            for (const v of cand) if (typeof v === 'number' && v > 0) return v;
            return 0;
        };
        const attackCooldownOf = (u) => {
            const cand = [u.attackCooldown, u.ballistaAttackCooldown, u.mageAttackCooldown, u.healerAttackCooldown];
            for (const v of cand) if (typeof v === 'number' && v > 0) return v;
            return 0;
        };

        const units = [];
        for (const u of seen.values()) {
            if (!isEnemyVisible(u)) continue;
            let unitHeight = (typeof u.height === 'number') ? u.height : null;
            if (unitHeight === null) {
                try { const cd = this.gridManager && this.gridManager.getCellData(u.row, u.col); unitHeight = cd && typeof cd.height === 'number' ? cd.height : 0; } catch (_) { unitHeight = 0; }
            }
            const armorVal = u.armor ? (Number(u.armor.value) || 0) : 0;
            const armorDur = u.armor && Number.isFinite(Number(u.armor.durability)) ? Number(u.armor.durability) : 0;
            let firstMoveCost = 1.0;
            try {
                if (mm && typeof mm.getActionPointCost === 'function') {
                    const c = Number(mm.getActionPointCost(u));
                    if (Number.isFinite(c) && c >= 0) firstMoveCost = c;
                }
            } catch (_) { firstMoveCost = 1.0; }
            let movesThisTurn = Number(u.movesThisTurn) || 0;
            try {
                if (mm && typeof mm.getPieceMoves === 'function') movesThisTurn = Math.max(movesThisTurn, Number(mm.getPieceMoves(u.id)) || 0);
                else if (mm && mm.pieceMoves && u.id in mm.pieceMoves) movesThisTurn = Math.max(movesThisTurn, Number(mm.pieceMoves[u.id]) || 0);
            } catch (_) { /* ignore */ }
            let statuses = {};
            try {
                if (u.statuses && typeof u.statuses.forEach === 'function') {
                    u.statuses.forEach((val, key) => { statuses[String(key).toLowerCase()] = true; });
                } else if (u.statuses && typeof u.statuses === 'object') {
                    for (const k of Object.keys(u.statuses)) statuses[String(k).toLowerCase()] = true;
                }
            } catch (_) { statuses = {}; }
            const occ = [];
            try {
                if (Array.isArray(u.occupiedCells)) {
                    for (const cell of u.occupiedCells) if (cell && typeof cell.row === 'number' && typeof cell.col === 'number') occ.push({ row: cell.row, col: cell.col });
                }
                if (occ.length === 0) occ.push({ row: u.row, col: u.col });
            } catch (_) { occ.push({ row: u.row, col: u.col }); }

            units.push({
                uid: String(u.id || u.uid),
                type: u.type,
                player: u.player,
                row: u.row,
                col: u.col,
                hp: Number(u.health) || 0,
                max_hp: Number(u.maxHealth) || (typeof u.getMaxHealth === 'function' ? Number(u.getMaxHealth()) : Number(u.health)) || 1,
                damage: Number(u.attackPower) || 0,
                speed: Number(u.moveSpeed) || 0,
                attack_range: Number(u.attackRange) || 1,
                armor_value: armorVal,
                armor_durability: armorDur,
                penetration: Number(u.armorPenetration) || 0,
                armor_penetration: Number(u.armorPenetration) || 0,
                armor_break: Number(u.armorBreak) || 0,
                impact: Number(u.impact) || 0,
                magic_attack: !!u.magicAttack,
                flexible_attack: !!u.flexibleAttack,
                first_attack_immunity: !!u.firstAttackImmunity,
                shield_mode: u.shieldMode || 'raised',
                cavalry_mode: u.cavalryMode || 'melee',
                direction: u.direction || (u.player === 1 ? 'right' : 'left'),
                height: unitHeight,
                moves_this_turn: movesThisTurn,
                has_moved: movesThisTurn > 0 || !!u.hasMoved,
                has_attacked: isUnitAttacked(u),
                attacked_shield_this_turn: !!u.attackedShieldThisTurn,
                current_cooldown: cooldownOf(u),
                attack_cooldown: attackCooldownOf(u),
                first_move_ap_cost: firstMoveCost,
                turn_start_formation_size: maxTurnStartFormationSize(u),
                occupied_cells: occ,
                statuses
            });
        }

        // 4) 基础/升级条件（仅当 JS 真实客户端可升级时才允许 Python 枚举 UPGRADE）
        let canUpgradeBase = false;
        let baseLevels = {};
        try {
            const sm = this.structureManager;
            if (sm && typeof sm.getBase === 'function') {
                for (const p of [1, 2]) {
                    const b = sm.getBase(p);
                    if (b) baseLevels[p] = { level: Number(b.level) || 1, maxLevel: Number(b.maxLevel) || 2 };
                }
                const b = sm.getBase(pid);
                const roundNo = this.turnManager ? Number(this.turnManager.roundNumber) || 1 : 1;
                const day = Math.floor((roundNo - 1) / 24) + 1;
                const cost = day >= 2 ? 256 : 128;
                const unitCount = (pm && pm.players && pm.players[pid] && pm.players[pid].units ? pm.players[pid].units.filter(x => x && !x.isDead).length : 0);
                canUpgradeBase = !!(b && (Number(b.level) || 1) < (Number(b.maxLevel) || 2) && unitCount >= 32 && pm.getGold(pid) >= cost);
            }
        } catch (_) { canUpgradeBase = false; }

        let goldP1 = 0, goldP2 = 0;
        try {
            goldP1 = pm ? Number(pm.getGold(1)) || 0 : 0;
            goldP2 = pm ? Number(pm.getGold(2)) || 0 : 0;
        } catch (_) { /* ignore */ }

        // 5) 军旗/城墙/箭塔等工事也交给 Python 模拟器作为不可移动目标。
        // 每个工事只需一个未被单位占据的格子作为可攻击锚点（军旗/城墙其余格由
        // blocked_cells 阻止通行；箭塔其余格仍可登塔）。没有空格的工事跳过锚点，
        // 其中驻守单位本身仍是正常目标。
        const fortifications = [];
        try {
            const fm = this.fortificationManager;
            if (fm && fm.structures && typeof fm.structures.values === 'function') {
                for (const s of fm.structures.values()) {
                    if (!s || s.isDestroyed || Number(s.health) <= 0) continue;
                    const cells = (Array.isArray(s.cells) && s.cells.length)
                        ? s.cells.map(c => ({ row: Number(c.row), col: Number(c.col) }))
                        : [{ row: Number(s.row), col: Number(s.col) }];
                    let anchor = null;
                    let bestDistance = Infinity;
                    for (const c of cells) {
                        if (!Number.isInteger(c.row) || !Number.isInteger(c.col)) continue;
                        if (!this.grid[c.row] || this.grid[c.row][c.col] === undefined) continue;
                        const occupant = this.grid[c.row][c.col];
                        if (!occupant || occupant.isStructure) {
                            // 用离 AI 己方单位最近的可用格作伪单位锚点：
                            // 这样从某一侧贴近宽建筑（尤其 1×3 军旗）时，模拟器也认为可攻击。
                            let dist = Infinity;
                            for (const u of seen.values()) {
                                if (!u || u.player !== pid || u.isDead) continue;
                                dist = Math.min(dist, Math.abs(Number(u.row) - c.row) + Math.abs(Number(u.col) - c.col));
                            }
                            if (dist < bestDistance) { bestDistance = dist; anchor = c; }
                        }
                    }
                    if (!anchor) continue;
                    fortifications.push({
                        id: String(s.id || ''), type: String(s.type || ''),
                        player: Number(s.player) === 2 ? 2 : 1,
                        row: anchor.row, col: anchor.col,
                        hp: Number(s.health) || 0,
                        max_hp: Number(s.maxHealth) || Number(s.health) || 1,
                        cells
                    });
                }
            }
        } catch (_) { /* 工事枚举失败不应影响 AI 主流程 */ }

        return {
            player_id: pid,
            round: this.turnManager ? this.turnManager.roundNumber : 1,
            grid_width: gx,
            grid_height: gy,
            grid_data: gridData,
            action_points_p1: pm ? pm.getActionPoints(1) : 8,
            action_points_p2: pm ? pm.getActionPoints(2) : 8,
            gold_p1: goldP1,
            gold_p2: goldP2,
            can_upgrade_base: canUpgradeBase,
            base_levels: baseLevels,
            // 迷雾开启时敌方单位是“当前可见集合”，不等于全部存活敌人；AI 不能据此判定已经消灭对方。
            fog_limited: !!fogGrid,
            units,
            fortifications
        };
    }

    // 处理招募援兵按钮点击
    
    setupEventListeners() {
        if (window.KeyboardHandler) {
            if (this.keyboardHandler) {
                this.keyboardHandler.destroy();
            }
            this.keyboardHandler = new KeyboardHandler(this);
        }
        
        if (window.MouseHandler) {
            if (this.mouseHandler) {
                this.mouseHandler.destroy();
            }
            this.mouseHandler = new MouseHandler(this);
            // selectionManager 已由 ManagerLoader.loadAllManagers 创建，无需重复创建
        }
    }
    
    setupSaveButton() {
        const saveButton = document.getElementById('save-game-button');
        if (saveButton) {
            if (this.isOnlineMode) {
                saveButton.style.display = 'none';
                return;
            }
            saveButton.addEventListener('click', () => {
                this.showSaveModal();
            });
        }
    }

    /**
     * 当前是否处于 AI 控制的回合/布阵阶段。
     * 这类时点棋盘状态是 AI 的中间态，手动存档读回无法保证可续跑，统一禁止保存；
     * 旧版本遗留的这类存档由 GameInitManager.resumeAITurnIfNeeded() 兜底恢复。
     */
    isAIControlledTurn() {
        if (this.isOnlineMode) return true;
        if (this.aiVersusAi) return true;
        if (this.gameModeType !== 'ai' && !this.aiPlayerId) return false;
        if (this.isPreparationPhase) {
            return !!(this.gameInitManager && typeof this.gameInitManager._isAIDeploymentTurn === 'function'
                && this.gameInitManager._isAIDeploymentTurn());
        }
        return !!(this.turnManager && typeof this.turnManager._isAITurn === 'function'
            && this.turnManager._isAITurn(this.playerManager.currentPlayerId));
    }
    
    setupSurrenderButton() {
        const btn = document.getElementById('surrender-button');
        if (!btn) return;
        // 默认投降功能
        btn.textContent = '投降';
        btn.title = '投降';
        btn.onclick = () => this.showSurrenderConfirm();
    }

    /** AI 回合时将投降按钮切换为加速按钮 */
    setupAIAccelerateButton() {
        this.displayManager.setupAIAccelerateButton();
    }

    restoreSurrenderButton() {
        this.displayManager.restoreSurrenderButton();
    }
    
    showSurrenderConfirm() {
        this.displayManager.showSurrenderConfirm();
    }
    
    showSaveModal() {
        if (this.isAIControlledTurn && this.isAIControlledTurn()) {
            if (this.displayManager && this.displayManager.showMessage) {
                this.displayManager.showMessage('AI 回合进行中，请等你的回合再存档');
            }
            return;
        }
        this.displayManager.showSaveModal();
    }
    
    // setupPieceEventListeners 已弃用 — renderPiece 已通过 addEventListener 绑定事件
    
    cancelSelection() {
        this.cardManager.cancelSelection();
    }
    
    updateHealthBar(pieceElement, piece) {
        this.healthBarController.updateUnitHealthBar(pieceElement, piece);
    }
    

}

window.WarPieceGame = WarPieceGame;
