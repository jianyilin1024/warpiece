/**
 * SaveManager - 存档管理器
 * 负责游戏存档的保存、加载，使用文件下载/上传方式
 */
class SaveManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
    }

    /**
     * 创建存档数据对象
     * @param {string} saveName - 存档名称
     * @returns {Object} 存档数据
     */
    createSaveData(saveName) {
        // 必须用真实 Unit 对象：unitRegistry.snapshot() 会丢掉 statuses/formations 两个字段，
        // 导致存档里的状态效果全部为空
        const units = this.game.unitRegistry
            ? this.game.unitRegistry.getAll()
            : (this.game.pieces || []);
        const piecesData = units.map(p => this.serializePiece(p));
        
        const gridData = [];
        for (let row = 0; row < this.game.gridSizeY; row++) {
            gridData[row] = [];
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const cellData = this.game.gridManager.getCellData(row, col);
                if (cellData) {
                    gridData[row][col] = {
                        terrainType: cellData.terrainType || 'plains',
                        height: cellData.height || 0,
                        states: cellData.states || []
                    };
                } else {
                    gridData[row][col] = {
                        terrainType: 'plains',
                        height: 0,
                        states: []
                    };
                }
            }
        }
        
        const basesData = {};
        [1, 2].forEach(player => {
            const base = this.game.structureManager.getBase(player);
            if (base) {
                basesData[player] = {
                    id: base.id,
                    type: base.type,
                    player: base.player,
                        health: base.health,
                        maxHealth: base.maxHealth,
                        level: base.level,
                        maxLevel: base.maxLevel != null ? base.maxLevel : 2,
                        isUpgrading: !!base.isUpgrading,
                        upgradeTurnsRemaining: base.upgradeTurnsRemaining || 0,
                        unitLimit: base.unitLimit != null ? base.unitLimit : 32,
                        centerRow: base.centerRow,
                        centerCol: base.centerCol,
                        startRow: base.startRow,
                        startCol: base.startCol,
                        endRow: base.endRow,
                        endCol: base.endCol,
                        flattenedHeight: base.flattenedHeight != null ? base.flattenedHeight : null,
                        armor: base.armor ? { ...base.armor } : null,
                        actionPointBonus: base.actionPointBonus || 0,
                        // 真实字段叫 trainingCampBonus（trainingPointBonus 仅为旧测试/旧档兼容别名）
                        trainingCampBonus: base.trainingCampBonus || base.trainingPointBonus || 0,
                        trainingPointBonus: base.trainingCampBonus || base.trainingPointBonus || 0,
                        unitLimitBonus: base.unitLimitBonus || 0
                };
            }
        });
        
        const trainingCampsData = {};
        Object.keys(this.game.structureManager.trainingCamps).forEach(key => {
            const camp = this.game.structureManager.trainingCamps[key];
            trainingCampsData[key] = {
                id: camp.id,
                type: 'training_camp',
                player: camp.player,
                centerRow: camp.centerRow,
                centerCol: camp.centerCol,
                startRow: camp.startRow,
                startCol: camp.startCol,
                endRow: camp.endRow,
                endCol: camp.endCol,
                health: camp.health,
                maxHealth: camp.maxHealth
            };
        });
        
        const campfiresData = {};
        Object.keys(this.game.structureManager.campfires).forEach(key => {
            const campfire = this.game.structureManager.campfires[key];
            campfiresData[key] = {
                id: campfire.id,
                player: campfire.player,
                row: campfire.row,
                col: campfire.col,
                health: campfire.health,
                maxHealth: campfire.maxHealth,
                visionRange: campfire.visionRange
            };
        });
        
        const cardsData = {};
        [1, 2].forEach(player => {
            const playerCardIds = this.game.cardManager.getPlayerCards(player);
            cardsData[player] = playerCardIds;
        });
        
        const cardPoolData = [...this.game.cardManager.cardPool];
        
        const cardStates = {
            hasDrawnCard: this.game.cardManager.hasDrawnCard,
            draft: this.game.cardManager.draft ? JSON.parse(JSON.stringify(this.game.cardManager.draft)) : null,
            temporaryCards: {
                1: [...this.game.cardManager.temporaryCards[1]],
                2: [...this.game.cardManager.temporaryCards[2]]
            },
            // v3.1：v2 每玩家独立锦囊剩余池（共享公共池仍由 cardPool 保存）
            tacticPools: {
                1: Array.isArray(this.game.cardManager.playerCardPools && this.game.cardManager.playerCardPools[1]) ? [...this.game.cardManager.playerCardPools[1]] : [],
                2: Array.isArray(this.game.cardManager.playerCardPools && this.game.cardManager.playerCardPools[2]) ? [...this.game.cardManager.playerCardPools[2]] : []
            }
        };
        
        let fogOfWarData = null;
        if (this.game.fogOfWarManager) {
            fogOfWarData = this.game.fogOfWarManager.getSaveData();
        }
        
        const turnData = this.game.turnManager && this.game.turnManager.getSaveData
            ? this.game.turnManager.getSaveData()
            : {};
        
        return {
            name: saveName,
            timestamp: Date.now(),
            version: '1.0',
            type: 'game_save',
            gameMode: this.game.gameMode || 'standard',
            // 对局模式类型（hotseat / ai / ai_vs_ai）：不存的话读档后 AI 局会退化成热座
            gameModeType: this.game.gameModeType || null,
            aiPlayerId: this.game.aiPlayerId != null ? this.game.aiPlayerId : null,
            aiVersusAi: !!this.game.aiVersusAi,
            gridSizeX: this.game.gridSizeX,
            gridSizeY: this.game.gridSizeY,
            // 地图名称（用于存档库按“地图文件夹”归档；旧存档无该字段时按地形指纹分组）
            mapName: this.game.mapName || '',
            currentPlayer: this.game.playerManager.currentPlayerId,
            roundNumber: this.game.turnManager.roundNumber,
            isDaytime: this.game.turnManager.isDaytime,
            forcedNightUntilRound: turnData.forcedNightUntilRound || 0,
            forcedDayUntilRound: turnData.forcedDayUntilRound || 0,
            pieces: piecesData,
            grid: gridData,
            bases: basesData,
            trainingCamps: trainingCampsData,
            campfires: campfiresData,
            playerStats: {
                1: {
                    actionPoints: this.game.playerManager.getActionPoints(1),
                    gold: this.game.playerManager.getGold(1),
                    trainingPoints: this.game.playerManager.getTrainingPoints(1),
                    restAndRecoverTurns: this.game.playerManager.players[1]?.restAndRecoverTurns || 0
                },
                2: {
                    actionPoints: this.game.playerManager.getActionPoints(2),
                    gold: this.game.playerManager.getGold(2),
                    trainingPoints: this.game.playerManager.getTrainingPoints(2),
                    restAndRecoverTurns: this.game.playerManager.players[2]?.restAndRecoverTurns || 0
                }
            },
            // 运行态：回合内已行动/攻击记录、各管理器本回合集合、卡牌持续效果等
            runtime: this.collectRuntimeState(),
            cards: cardsData,
            cardPool: cardPoolData,
            cardStates: cardStates,
            usedNames: Array.from(this.game.nameManager.usedNames),
            fogOfWar: fogOfWarData,
            formationStates: (this.game.formationManager && this.game.formationManager.getFormationStateForSave)
                ? this.game.formationManager.getFormationStateForSave()
                : null,
            isPreparationPhase: this.game.isPreparationPhase || false,
            preparationPhasePlayer: this.game.preparationPhasePlayer || 1,
            player1PreparationComplete: this.game.player1PreparationComplete || false,
            player2PreparationComplete: this.game.player2PreparationComplete || false,
            actionPointIncrement: this.game.deploymentConfig?.actionPointIncrement || null,
            deploymentConfig: this.game.deploymentConfig ? { ...this.game.deploymentConfig } : null,
            pieceMoves: this.game.movementManager ? { ...this.game.movementManager.pieceMoves } : {},
            movedPieces: this.game.movementManager ? Array.from(this.game.movementManager.movedPieces) : [],
            hasMovedPiece: this.game.movementManager?.hasMovedPiece || false
        };
    }

    /**
     * 收集跨回合/回合内需要随存档保存的运行态（纯 JSON 结构）。
     * 旧存档缺少 runtime 时按默认值恢复；读取端统一用 Array.from 归一化。
     */
    collectRuntimeState() {
        const g = this.game;
        const pm = g.playerManager || {};
        const tm = g.turnManager || {};
        const mm = g.movementManager || {};
        const am = g.attackManager || {};
        const mapEntries = (m) => (m instanceof Map ? Array.from(m.entries()) : []);
        const setValues = (s) => (s instanceof Set ? Array.from(s.values()) : (Array.isArray(s) ? [...s] : []));
        const managers = {};
        const grab = (key, fn) => { try { managers[key] = fn(); } catch (_) { managers[key] = null; } };
        grab('thrower', () => ({ usedThisTurn: setValues(g.throwerManager.usedThisTurn), usedThrowers: setValues(g.throwerManager.usedThrowers) }));
        grab('armorDestroyer', () => ({ usedThisTurn: setValues(g.armorDestroyerManager.usedThisTurn) }));
        grab('axeWarrior', () => ({ usedThisTurn: setValues(g.axeWarriorManager.usedThisTurn) }));
        grab('healer', () => ({ usedThisTurn: setValues(g.healerManager.usedThisTurn) }));
        grab('mage', () => ({ usedThisTurn: setValues(g.mageManager.usedThisTurn) }));
        grab('ballista', () => ({ usedThisTurn: setValues(g.ballistaManager.usedThisTurn) }));
        grab('knight', () => ({ moveDirections: mapEntries(g.knightManager.moveDirections), firstAttackImmunity: mapEntries(g.knightManager.firstAttackImmunity) }));
        grab('knightApprentice', () => ({
            wedgeFormationBonusUsed: setValues(g.knightApprenticeManager.wedgeFormationBonusUsed),
            // 矢型阵 2026-12-22 新规则的本回合移动状态（Map 用 entries 往返，恢复端 asMap）
            arrowFirstMoveDirs: mapEntries(g.knightApprenticeManager.arrowFirstMoveDirs),
            arrowAllMovesAsMember: mapEntries(g.knightApprenticeManager.arrowAllMovesAsMember),
            arrowAffiliatedDir: mapEntries(g.knightApprenticeManager.arrowAffiliatedDir)
        }));
        grab('spearman', () => ({
            attacksThisTurn: setValues(g.spearmanManager.attacksThisTurn),
            groupsAttackedInOwnTurn: setValues(g.spearmanManager.groupsAttackedInOwnTurn),
            groupAttacksThisTurn: mapEntries(g.spearmanManager.groupAttacksThisTurn)
        }));
        grab('swordWarrior', () => ({
            groupAttacksThisTurn: mapEntries(g.swordWarriorManager.groupAttacksThisTurn),
            groupDamageDealt: mapEntries(g.swordWarriorManager.groupDamageDealt),
            groupsAttackedInOwnTurn: setValues(g.swordWarriorManager.groupsAttackedInOwnTurn)
        }));
        grab('strongman', () => ({ usedThisTurn: setValues(g.strongmanManager.usedThisTurn), throwUsedThisTurn: setValues(g.strongmanManager.throwUsedThisTurn) }));
        grab('shieldBearer', () => ({ usedThisTurn: setValues(g.shieldBearerManager.usedThisTurn) }));
        grab('crossbowman', () => ({ attackingCrossbowmen: setValues(g.crossbowmanManager.attackingCrossbowmen) }));
        grab('cavalry', () => ({ usedThisTurn: setValues(g.cavalryManager.usedThisTurn), cavalryModes: mapEntries(g.cavalryManager.cavalryModes) }));
        grab('elephant', () => ({ attackingElephants: setValues(g.elephantWarriorManager.attackingElephants) }));
        grab('fortification', () => (g.fortificationManager && typeof g.fortificationManager.getSaveData === 'function')
            ? g.fortificationManager.getSaveData() : null);
        return {
            fullRoundCounter: g.fullRoundCounter || 0,
            turnFocus: tm.saveFocus?.(),
            mercenaries: g.mercenaryManager?.save(),
            playerTurnsInCurrentFullRound: setValues(g.playerTurnsInCurrentFullRound),
            // 两套抽卡标记在旧代码里可能不同步；保存/恢复时都对齐到同一值
            hasDrawnCard: !!(g.cardManager?.hasDrawnCard || g.hasDrawnCard),
            chargeForwardActive: !!g.chargeForwardActive,
            globalViewPlayers: setValues(g.globalViewPlayers),
            scrollingMap: !!g.scrollingMap,
            baseActionPoints: g.baseActionPoints && typeof g.baseActionPoints === 'object'
                ? { 1: Number(g.baseActionPoints[1]) || 0, 2: Number(g.baseActionPoints[2]) || 0 }
                : null,
            lastPlayer: pm.lastPlayer != null ? pm.lastPlayer : null,
            attackedUnits: setValues(pm.attackedUnits),
            strongCivilianAttackRecords: mapEntries(pm.strongCivilianAttackRecords),
            damageRecords: mapEntries(pm.damageRecords),
            formationGroups: mapEntries(pm.formationGroups),
            attackRecords: mapEntries(pm.attackRecords),
            mageHexagramTurnCount: tm.mageHexagramTurnCount && typeof tm.mageHexagramTurnCount === 'object'
                ? { ...tm.mageHexagramTurnCount } : {},
            movement: {
                moveDistance: mm.moveDistance && typeof mm.moveDistance === 'object' ? { ...mm.moveDistance } : {},
                lastPhaseMoveDistance: mm.lastPhaseMoveDistance && typeof mm.lastPhaseMoveDistance === 'object' ? { ...mm.lastPhaseMoveDistance } : {},
                enteredWaterThisTurn: setValues(mm.enteredWaterThisTurn),
                startedTurnInWater: setValues(mm.startedTurnInWater),
                synchronizedUnitsMovedThisTurn: setValues(mm.synchronizedUnitsMovedThisTurn)
            },
            attack: {
                attackRecords: setValues(am._attackRecords),
                targetDamageThisTurn: mapEntries(am._targetDamageThisTurn)
            },
            managers,
            persistentEffects: g.persistentEffectManager ? g.persistentEffectManager.getSaveData() : null,
            publicEvents: g.publicEventManager ? g.publicEventManager.getSaveData() : null,
            rulesVersion: g.rulesVersion || null
        };
    }

    /**
     * 序列化单位数据
     * @param {Unit} piece - 单位对象
     * @returns {Object} 序列化后的单位数据
     */
    serializePiece(piece) {
        const pieceData = {
            id: piece.id,
            name: piece.name,
            player: piece.player,
            row: piece.row,
            col: piece.col,
            type: piece.type,
            health: piece.health,
            maxHealth: piece.maxHealth,
            moveSpeed: piece.moveSpeed,
            attackPower: piece.attackPower,
            attackRange: piece.attackRange,
            direction: piece.direction,
            height: piece.height,
            movesThisTurn: piece.movesThisTurn,
            attacksThisTurn: piece.attacksThisTurn || 0,
            lastTurnMoves: piece.lastTurnMoves || 0,
            lastTurnAttacks: piece.lastTurnAttacks || 0,
            totalMoves: piece.totalMoves || 0,
            totalAttacks: piece.totalAttacks || 0,
            damageDealt: piece.damageDealt || 0,
            damageTaken: piece.damageTaken || 0,
            formationStatus: piece.formationStatus,
            turnStartFormationStatus: piece.turnStartFormationStatus,
  turnStartFormations: piece.turnStartFormations instanceof Map
  ? Array.from(piece.turnStartFormations.entries())
  : (Array.isArray(piece.turnStartFormations) ? piece.turnStartFormations : []),
  autoAttackRangeLock: piece.autoAttackRangeLock ? JSON.parse(JSON.stringify(piece.autoAttackRangeLock)) : null,
            proficiency: piece.proficiency,
            armor: piece.armor ? { ...piece.armor } : null,
            maxArmorDurability: piece.maxArmorDurability != null
                ? piece.maxArmorDurability
                : (piece.armor ? piece.armor.durability : 0),
            tempHealth: piece.tempHealth,
            tempHealthArmor: piece.tempHealthArmor || 0,
            extraMoves: piece.extraMoves || 0,
            shieldMode: piece.shieldMode,
            shieldBroken: !!piece.shieldBroken,
            shield: piece.shield ? {
                health: piece.shield.health,
                maxHealth: piece.shield.maxHealth != null ? piece.shield.maxHealth : 16,
                armor: piece.shield.armor != null ? piece.shield.armor : 6,
                durability: piece.shield.durability
            } : null,
            armorPenetration: piece.armorPenetration,
            attackMode: piece.attackMode || 'normal',
            hasAttacked: !!piece.hasAttacked,
            attackedShieldThisTurn: !!piece.attackedShieldThisTurn,
            statuses: piece.statuses && typeof piece.statuses.entries === 'function' ? Array.from(piece.statuses.entries()) : [],
            occupiedCells: (() => {
                // 单格单位的 oc 永远等于自己当前 row/col。
                // 移动只改 piece.row/col（多格单位才维护 oc），若这里原样带出旧 oc，
                // 联机快照/整状态同步的接收端会按旧格判主格，移动过的单位就渲染不出来
                const oc = piece.occupiedCells;
                if (!oc || oc.length <= 1) return [{ row: piece.row, col: piece.col }];
                return oc.map(c => ({ ...c }));
            })(),
            isDead: piece.isDead || false,
            formations: piece.formations ? Array.from(piece.formations.entries()) : []
        };
        
        if (piece.type === 'cavalry') {
            pieceData.cavalryMode = piece.cavalryMode || 'melee';
        }
        
        if (piece.type === 'ballista') {
            pieceData.ballistaHasMovedThisTurn = piece.ballistaHasMovedThisTurn || false;
            pieceData.ballistaHasAttackedThisTurn = piece.ballistaHasAttackedThisTurn || false;
            pieceData.ballistaSpacePressedThisTurn = piece.ballistaSpacePressedThisTurn || false;
            pieceData.ballistaState = piece.ballistaState !== undefined ? piece.ballistaState : 0;
            pieceData.ballistaAnimationFrame = piece.ballistaAnimationFrame || 0;
            pieceData.ballistaAttackCooldown = piece.ballistaAttackCooldown || 3;
            pieceData.ballistaCurrentCooldown = piece.ballistaCurrentCooldown || 0;
            pieceData.crossbowRotation = piece.crossbowRotation || 0;
        }
        
        if (piece.type === 'mage' || piece.type === 'healer') {
            pieceData.lastCombatRound = piece.lastCombatRound || 0;
        }

        if (piece.type === 'mage') pieceData.mageCurrentCooldown = piece.mageCurrentCooldown || 0;
        if (piece.type === 'healer') pieceData.healerCurrentCooldown = piece.healerCurrentCooldown || 0;

        if (piece.type === 'crossbowman') {
            pieceData.crossbowmanState = piece.crossbowmanState || 0;
            pieceData.crossbowmanSpacePressedThisTurn = !!piece.crossbowmanSpacePressedThisTurn;
        }
        
        if (piece.type === 'elephant_warrior') {
            pieceData.elephantHasAttackedThisTurn = piece.elephantHasAttackedThisTurn || false;
            pieceData.elephantHasRangedAttackedThisTurn = piece.elephantHasRangedAttackedThisTurn || false;
        }
        
        return pieceData;
    }

    /** 当前登录账号：账号面板尚未校验完成时回退本地 profile（与 AccountSession 同源） */
    _currentSaveAccount() {
        try {
            if (window.AccountSession && typeof window.AccountSession.current === 'function') {
                return window.AccountSession.current();
            }
            const raw = localStorage.getItem('warpiece.account.profile');
            const p = raw ? JSON.parse(raw) : null;
            return (p && typeof p === 'object' && p.id && p.username) ? p : null;
        } catch (_) { return null; }
    }

    /**
     * 保存游戏：按当前登录账号存入玩家本机浏览器（IndexedDB，禁用时 localStorage），
     * 不向服务器上传；本机存储失败/空间不足时自动下载 .warpiece.json 文件兜底。
     * @param {string} saveName - 存档名称
     * @returns {Promise<{ok:boolean, savedLocally?:boolean, downloaded?:boolean, filename?:string, name?:string, id?:string, error?:string}>}
     */
    async saveGame(saveName) {
        let compact;
        try {
            compact = SaveCodec.toCompact(this.createSaveData(saveName));
        } catch (e) {
            console.error('生成存档失败:', e);
            return { ok: false, error: `生成存档失败: ${e.message}` };
        }
        const account = this._currentSaveAccount();
        if (!account || !account.id) {
            return { ok: false, needLogin: true, error: '请先登录账号后再保存（存档按账号保存在本机浏览器）' };
        }
        const store = window.LocalSaveStore;
        if (!store || typeof store.save !== 'function') {
            return { ok: false, error: '本机存档模块未加载' };
        }
        try {
            const meta = await store.save(account.id, {
                name: saveName,
                compact,
                accountUsername: account.username || ''
            });
            return {
                ok: true,
                savedLocally: true,
                accountId: account.id,
                accountUsername: account.username || '',
                id: meta.id,
                name: meta.name,
                filename: `${meta.name || saveName}.warpiece.json`,
                meta
            };
        } catch (localError) {
            console.warn('保存到本机浏览器失败，改为下载存档文件:', localError && localError.message);
            try {
                const filename = this.downloadSave(saveName, compact);
                return { ok: true, savedLocally: false, downloaded: true, filename, error: localError && localError.message };
            } catch (e) {
                return { ok: false, error: `本机保存失败（${(localError && localError.message) || '未知错误'}），下载文件也失败：${e.message}` };
            }
        }
    }

    /** 兼容旧调用：同步语义已改为 Promise，返回值改为结果对象 */
    saveToFile(saveName) {
        return this.saveGame(saveName);
    }

    /** 把存档下载成 .warpiece.json 文件（本机存储失败/导出时的兜底） */
    downloadSave(saveName, compact) {
        if (window.SaveFile && typeof window.SaveFile.downloadCompact === 'function') {
            return window.SaveFile.downloadCompact(compact, saveName);
        }
        // 极端降级（SaveFile 未加载）：保持最小可用下载
        const json = JSON.stringify(compact, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const safeBase = String(saveName || '存档').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 100) || '存档';
        const filename = `${safeBase}.warpiece.json`;
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 60000);
        return filename;
    }

    /**
     * 从文件加载游戏
     * @param {File} file - 存档文件
     * @returns {Promise<boolean>} 是否加载成功
     */
    loadFromFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            
            reader.onload = (e) => {
                try {
                    const saveData = SaveCodec.decode(e.target.result, SaveCodec.detectFormatFromFilename(file.name));
                    
                    // validate 现在同时接受紧凑格式与展开后的对象
                    if (!saveData || saveData.type === 'map_editor_save' || !SaveCodec.validate(saveData, 'game_save')) {
                        reject(new Error('无效的存档文件类型'));
                        return;
                    }
                    
                    this.applySaveData(saveData);
                    resolve(true);
                } catch (err) {
                    console.error('解析存档文件失败:', err);
                    reject(err);
                }
            };
            
            reader.onerror = () => {
                reject(new Error('读取文件失败'));
            };
            
            reader.readAsText(file);
        });
    }

    /**
     * 从存档数据加载游戏（用于从文件加载后）
     * @param {Object} saveData - 存档数据
     */
    applySaveData(saveData) {
        this.game.loadedFromSave = true;
        this.game.gameMode = saveData.gameMode || 'standard';
        // 先按存档恢复规则，再反序列化牌池，避免上一局的三选一状态污染旧存档。
        this.game.rulesVersion = this.game.gameMode === 'deployment' && saveData.runtime?.rulesVersion === '3.2' ? '3.2' : null;
        // 恢复对局模式（人机/双AI/热座）：否则从主菜单读一个 AI 存档会变成两个人类
        if (saveData.gameModeType && !this.game.isOnlineMode) {
            this.game.gameModeType = saveData.gameModeType;
            this.game.aiPlayerId = (saveData.aiPlayerId !== undefined && saveData.aiPlayerId !== null)
                ? Number(saveData.aiPlayerId) : null;
            this.game.aiVersusAi = !!saveData.aiVersusAi;
            try {
                sessionStorage.setItem('game_mode', saveData.gameModeType);
                if (this.game.aiPlayerId != null) sessionStorage.setItem('ai_player', String(this.game.aiPlayerId));
                else sessionStorage.removeItem('ai_player');
            } catch (_) { /* 隐私模式忽略 */ }
        }
        this.game.gridSizeX = saveData.gridSizeX || 20;
        this.game.gridSizeY = saveData.gridSizeY || 20;
        this.game.mapName = saveData.mapName || '';
        
        this.game.gridManager.setGridData(saveData.grid || []);
        
        // 读档前清空玩家单位列表：否则第二次读档会把单位追加成两份（影响上限显示与胜负判定）
        for (const pid of [1, 2]) {
            const p = this.game.playerManager.players[pid];
            if (p && Array.isArray(p.units)) p.units.length = 0;
        }
        
        if (this.game.unitRegistry) {
            this.game.unitRegistry.clear();
        } else {
            this.game.pieces = [];
            this.game.aliveUnits = new Set();
        }
        this.game.deadUnits = new Set();
        // 权威快照/回滚会恢复整盘存活状态：清掉本地死亡记录（尤其本地预测击杀后被拒绝回滚的单位），
        // 否则残留的 deadUnitBoard 记录会让该单位下一次真实死亡被当成重复死亡而留在场上。
        if (this.game.deadUnitBoard && typeof this.game.deadUnitBoard.clear === 'function') {
            this.game.deadUnitBoard.clear();
        }
        const piecesLayer = document.getElementById('pieces-layer');
        if (piecesLayer) piecesLayer.innerHTML = '';
        
        this.game.playerManager.setPlayerStats(1, saveData.playerStats && saveData.playerStats[1] || {
            actionPoints: 3,
            gold: 32,
            trainingPoints: 0
        });
        this.game.playerManager.setPlayerStats(2, saveData.playerStats && saveData.playerStats[2] || {
            actionPoints: 3,
            gold: 32,
            trainingPoints: 0
        });
        
        (saveData.pieces || []).forEach((pieceData, index) => {
            const piece = this.deserializePiece(pieceData);
            
            if (piece.isDead) {
                // 死亡单位只进死单位集合，不进存活注册表（否则会被算作在场单位）
                this.game.deadUnits.add(piece);
                return;
            }
            
            if (this.game.unitRegistry) {
                this.game.unitRegistry.add(piece);
            } else {
                this.game.pieces.push(piece);
            }
            
            if (!this.game.unitRegistry && this.game.aliveUnits) {
                this.game.aliveUnits.add(piece);
            }

            if (piece.row >= 0 && piece.row < this.game.gridSizeY &&
                piece.col >= 0 && piece.col < this.game.gridSizeX) {

                this.game.grid[piece.row][piece.col] = piece;

                if (piece.occupiedCells && piece.occupiedCells.length > 1) {
                    for (const cell of piece.occupiedCells) {
                        if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                            cell.col >= 0 && cell.col < this.game.gridSizeX) {
                            this.game.grid[cell.row][cell.col] = piece;
                        }
                    }
                }

                this.game.renderPiece(piece.row, piece.col, piece.player, piece.id);

                if (this.game.playerManager.players[piece.player]) {
                    this.game.playerManager.players[piece.player].units.push(piece);
                }
            }
        });
        
        this.game.structureManager.structures = {};
        this.game.structureManager.trainingCamps = {};
        // 同页重复应用（联机快照/权威回滚）时先清掉旧建筑 DOM，避免已摧毁建筑残留或同 id 重复
        document.querySelectorAll('#map-container .training-camp, #map-container .campfire').forEach(el => el.remove());
        
        Object.keys(saveData.bases || {}).forEach(player => {
            const baseData = saveData.bases[player];
            const centerRow = baseData.centerRow != null ? baseData.centerRow : Math.floor(this.game.gridSizeY / 2);
            const centerCol = baseData.centerCol != null
                ? baseData.centerCol
                : (Number(player) === 1
                    ? Math.max(3, Math.floor(this.game.gridSizeX * 0.1))
                    : Math.min(this.game.gridSizeX - 4, Math.floor(this.game.gridSizeX * 0.9)));
            const baseLevel = baseData.level || 1;
            const baseHealth = baseData.health != null ? baseData.health : 128;
            const base = {
                id: baseData.id || `base_${player}`,
                type: 'base',
                player: Number(player),
                health: baseHealth,
                maxHealth: baseData.maxHealth != null ? baseData.maxHealth : Math.max(baseLevel >= 2 ? 160 : 128, baseHealth),
                level: baseLevel,
                maxLevel: baseData.maxLevel != null ? baseData.maxLevel : 2,
                isUpgrading: !!baseData.isUpgrading,
                upgradeTurnsRemaining: baseData.upgradeTurnsRemaining || 0,
                unitLimit: baseData.unitLimit != null ? baseData.unitLimit : (baseLevel >= 2 ? 64 : 32),
                centerRow, centerCol,
                startRow: centerRow - 2, startCol: centerCol - 2,
                endRow: centerRow + 2, endCol: centerCol + 2,
                flattenedHeight: baseData.flattenedHeight != null ? baseData.flattenedHeight : undefined,
                armor: baseData.armor ? { ...baseData.armor } : null,
                actionPointBonus: baseData.actionPointBonus != null ? baseData.actionPointBonus : (baseLevel >= 2 ? 4 : 0),
                trainingCampBonus: baseData.trainingCampBonus != null ? baseData.trainingCampBonus
                    : (baseData.trainingPointBonus != null ? baseData.trainingPointBonus : (baseLevel >= 2 ? 2 : 0)),
                trainingPointBonus: baseData.trainingPointBonus != null ? baseData.trainingPointBonus
                    : (baseData.trainingCampBonus != null ? baseData.trainingCampBonus : (baseLevel >= 2 ? 2 : 0)),
                unitLimitBonus: baseData.unitLimitBonus || 0
            };
            this.game.structureManager.structures[`base_${player}`] = base;
        });
        
        Object.keys(saveData.trainingCamps || {}).forEach(key => {
            const campData = saveData.trainingCamps[key];
            const centerRow = campData.centerRow != null ? campData.centerRow : (campData.startRow + 1);
            const centerCol = campData.centerCol != null ? campData.centerCol : (campData.startCol + 1);
            const camp = {
                id: campData.id || key,
                type: 'training_camp',
                player: campData.player,
                centerRow, centerCol,
                startRow: campData.startRow != null ? campData.startRow : centerRow - 1,
                startCol: campData.startCol != null ? campData.startCol : centerCol - 1,
                endRow: campData.endRow != null ? campData.endRow : centerRow + 1,
                endCol: campData.endCol != null ? campData.endCol : centerCol + 1,
                health: campData.health != null ? campData.health : 40,
                maxHealth: campData.maxHealth != null ? campData.maxHealth : 40
            };
            this.game.structureManager.trainingCamps[key] = camp;
            this.game.structureManager.renderTrainingCamp(camp);
            
            const campNumber = parseInt(String(key).replace('training_camp_', ''));
            if (campNumber > this.game.structureManager.trainingCampCounter) {
                this.game.structureManager.trainingCampCounter = campNumber;
            }
        });
        
        this.game.structureManager.campfires = {};
        Object.keys(saveData.campfires || {}).forEach(key => {
            const campfireData = saveData.campfires[key];
            const campfire = {
                id: campfireData.id || key,
                type: 'campfire',
                player: campfireData.player,
                row: campfireData.row,
                col: campfireData.col,
                health: campfireData.health != null ? campfireData.health : 12,
                maxHealth: campfireData.maxHealth != null ? campfireData.maxHealth : 12,
                visionRange: campfireData.visionRange != null ? campfireData.visionRange : 7
            };
            this.game.structureManager.campfires[key] = campfire;
            this.game.structureManager.renderCampfire(campfire);
            if (typeof this.game.structureManager.updateCampfireHealthBar === 'function') {
                this.game.structureManager.updateCampfireHealthBar(campfire);
            }
            
            const campfireNumber = parseInt(String(key).replace('campfire_', ''));
            if (campfireNumber > this.game.structureManager.campfireCounter) {
                this.game.structureManager.campfireCounter = campfireNumber;
            }
        });
        
        const base1 = this.game.structureManager.getBase(1);
        const base2 = this.game.structureManager.getBase(2);
        if (base1) {
            this.game.player1Base = base1;
        }
        if (base2) {
            this.game.player2Base = base2;
        }
        
        // 回合状态（含夜战/强制白天卡片的剩余回合）统一交给 TurnManager 恢复
        if (this.game.turnManager.applySaveData) {
            this.game.turnManager.applySaveData({
                roundNumber: saveData.roundNumber || 1,
                isDaytime: saveData.isDaytime !== undefined ? saveData.isDaytime : true,
                forcedNightUntilRound: saveData.forcedNightUntilRound || 0,
                forcedDayUntilRound: saveData.forcedDayUntilRound || 0
            });
        } else {
            this.game.turnManager.roundNumber = saveData.roundNumber || 1;
            this.game.turnManager.isDaytime = saveData.isDaytime !== undefined ? saveData.isDaytime : true;
        }
        this.game.playerManager.currentPlayerId = saveData.currentPlayer || 1;
        this.game.playerManager.currentRoundId = saveData.roundNumber || 1;
        
        this.game.playerManager.updatePlayerUI();
        
        const roundNumberEl = document.getElementById('round-number');
        if (roundNumberEl) {
            roundNumberEl.textContent = this.game.turnManager.roundNumber || 1;
        }
        
        this.game.cardManager.setCardsData(saveData.cards || { 1: [], 2: [] }, saveData.cardPool || [], saveData.cardStates || null);
        
        if (saveData.cardStates) {
            this.game.cardManager.hasDrawnCard = saveData.cardStates.hasDrawnCard || false;
            this.game.hasDrawnCard = this.game.cardManager.hasDrawnCard;
            
            if (saveData.cardStates.temporaryCards) {
                this.game.cardManager.temporaryCards = {
                    1: Array.isArray(saveData.cardStates.temporaryCards[1]) ? [...saveData.cardStates.temporaryCards[1]] : [],
                    2: Array.isArray(saveData.cardStates.temporaryCards[2]) ? [...saveData.cardStates.temporaryCards[2]] : []
                };
            } else {
                this.game.cardManager.temporaryCards = { 1: [], 2: [] };
            }
        } else {
            this.game.cardManager.hasDrawnCard = false;
            this.game.hasDrawnCard = false;
            this.game.cardManager.temporaryCards = { 1: [], 2: [] };
        }
        
        // 读档/快照统一清选牌状态（不在读档时伪造还牌/退款）：卡牌定义与手牌由 saveData 决定
        if (this.game.cardManager) {
            if (typeof this.game.cardManager.resetAfterSnapshot === 'function') {
                this.game.cardManager.resetAfterSnapshot();
            } else {
                this.game.cardManager.usingCard = null;
                this.game.cardManager.currentCardIndex = null;
            }
            this.game.cardManager.recruitMode = false;
        }
        
        this.game.nameManager.usedNames = new Set(saveData.usedNames || []);

        if (saveData.isPreparationPhase !== undefined) {
            this.game.isPreparationPhase = saveData.isPreparationPhase;
        } else if (saveData.gameMode === 'deployment') {
            this.game.isPreparationPhase = false;
        }
        if (saveData.preparationPhasePlayer !== undefined) {
            this.game.preparationPhasePlayer = saveData.preparationPhasePlayer;
        }
        if (saveData.player1PreparationComplete !== undefined) {
            this.game.player1PreparationComplete = saveData.player1PreparationComplete;
        } else if (saveData.gameMode === 'deployment') {
            this.game.player1PreparationComplete = true;
        }
        if (saveData.player2PreparationComplete !== undefined) {
            this.game.player2PreparationComplete = saveData.player2PreparationComplete;
        } else if (saveData.gameMode === 'deployment') {
            this.game.player2PreparationComplete = true;
        }

        // 布阵阶段（尤其是联机权威快照）恢复“P”滑轨和部署中线；否则快照会把它们覆盖成回合 1/无中线
        if (this.game.isPreparationPhase) {
            // 在线布阵：准备阶段玩家字段可能仍是 1，但双方都应该能操作自己的半场
            if (this.game.isOnlineMode && this.game.gameMode === 'deployment' && !this.game.hotseatOnlineTest) {
                this.game.simultaneousPreparation = true;
            }
            const prepPlayer = (this.game.isOnlineMode && this.game.simultaneousPreparation)
                ? this.game.onlinePlayerId
                : (this.game.preparationPhasePlayer || this.game.playerManager.currentPlayerId || 1);
            if (roundNumberEl) {
                roundNumberEl.textContent = 'P';
                roundNumberEl.style.fontSize = '14px';
                roundNumberEl.style.fontWeight = 'bold';
            }
            if (this.game.gameInitManager && typeof this.game.gameInitManager.showPreparationPhaseUI === 'function') {
                this.game.gameInitManager.showPreparationPhaseUI(prepPlayer);
            }
        } else if (this.game.gameInitManager && typeof this.game.gameInitManager.hideOnlinePreparationReadyUI === 'function') {
            // 双方都准备后（含服务端权威快照）进入战斗：完整退出布阵交互，
            // 之前只隐藏“准备完成”小面板，残留的布阵点击监听/放置模式/按钮/cursor/title
            // 会让玩家开战后仍能点地图放子，或滑轨悬停仍显示“玩家1准备阶段”。
            this.game.gameInitManager.hideOnlinePreparationReadyUI();
            if (this.game.gameMode === 'deployment') {
                const bm = this.game.buildingManager;
                if (bm) {
                    if (typeof bm.exitDeleteMode === 'function') bm.exitDeleteMode();
                    if (typeof bm.exitBuildingMode === 'function') bm.exitBuildingMode();
                }
                const prepUI = document.getElementById('preparation-phase-ui');
                if (prepUI) prepUI.style.display = 'none';
                const unitInfo = document.getElementById('unit-info-container');
                if (unitInfo) unitInfo.style.display = 'block';
                const midLine = document.getElementById('deployment-mid-line');
                if (midLine && midLine.parentNode) midLine.parentNode.removeChild(midLine);
                if (typeof this.game.gameInitManager.clearAllDeploymentZoneHighlights === 'function') {
                    this.game.gameInitManager.clearAllDeploymentZoneHighlights();
                }
                if (bm && typeof bm.generateDeploymentPanel === 'function') {
                    bm.generateDeploymentPanel();
                }
            }
            const sliderBall = document.getElementById('slider-ball');
            if (sliderBall) {
                sliderBall.title = '';
                sliderBall.style.cursor = 'pointer';
            }
            if (roundNumberEl) {
                // hideOnlinePreparationReadyUI 会把 round-number 改成 1；恢复为存档/当前回合数
                roundNumberEl.textContent = String(this.game.turnManager?.roundNumber || saveData.roundNumber || 1);
                roundNumberEl.style.fontSize = '';
                roundNumberEl.style.fontWeight = '';
            }
        }

        if (saveData.fogOfWar && this.game.fogOfWarManager) {
            this.game.fogOfWarManager.applySaveData(saveData.fogOfWar);
        } else if (this.game.fogOfWarManager) {
            // 旧存档/裁剪档没有 fogOfWar：恢复为“雾开启、按当前局面重算”，
            // 不能调用不存在的 reset()（真实 FogOfWarManager 没有该方法，会抛错中断读档）。
            const fog = this.game.fogOfWarManager;
            fog.fogEnabled = true;
            if (fog.canvas && typeof fog.updateFog === 'function') {
                try { fog.updateFog(); } catch (_) { /* 新局初始化阶段还未建雾层时交给 initializeGame */ }
            }
        }

        // 阵型对象攻击消耗状态：暂存，下一次阵型刷新时贴回对象并同步管理器门禁
        if (this.game.formationManager && this.game.formationManager.setPendingFormationStates) {
            this.game.formationManager.setPendingFormationStates(saveData.formationStates || null);
        }
        
        // 读档后清掉残留选中状态（存档不保存选择）
        if (this.game.selectionManager && this.game.selectionManager.clearSelection) {
            this.game.selectionManager.clearSelection();
        }
        
        // 服务端沙箱恢复部署模式快照时 bases 为空（无 player1Base/player2Base），
        // 无条件调 updateBaseHealthBar 会读 baseInfo.maxHealth 抛错导致恢复失败。
        if (this.game.player1Base) this.game.healthBarController.updateBaseHealthBar(1);
        if (this.game.player2Base) this.game.healthBarController.updateBaseHealthBar(2);
        
        this.game.updateGameInfo();
        this.game.cardManager.updateCardsDisplay();
        
        this.game.structureManager.updateAllBaseHighlights();
        
        const unitInfoSection = document.querySelector('.unit-info-section');
        if (unitInfoSection) {
            unitInfoSection.classList.remove('active');
        }
        
        setTimeout(() => {
            if (!this.game.directionArrowManager) return;
            const units = this.game.unitRegistry ? this.game.unitRegistry.getAll() : this.game.pieces;
            for (const piece of units) {
                if (piece && piece.direction) {
                    const pieceElement = document.querySelector(`.piece[data-row="${piece.row}"][data-col="${piece.col}"]`);
                    if (pieceElement) {
                        this.game.directionArrowManager.createDirectionArrow(pieceElement, piece.direction);
                    }
                }
            }
        }, 200);
        
        if (saveData.deploymentConfig) {
            this.game.deploymentConfig = saveData.deploymentConfig;
        }
        if (saveData.actionPointIncrement && this.game.deploymentConfig) {
            this.game.deploymentConfig.actionPointIncrement = saveData.actionPointIncrement;
        }
        
        if (saveData.pieceMoves && this.game.movementManager) {
            this.game.movementManager.pieceMoves = { ...saveData.pieceMoves };
        }
        if (saveData.movedPieces && this.game.movementManager) {
            this.game.movementManager.movedPieces = new Set(saveData.movedPieces);
        }
        if (saveData.hasMovedPiece !== undefined && this.game.movementManager) {
            this.game.movementManager.hasMovedPiece = saveData.hasMovedPiece;
        }
        
        // 注意：不要在这里调用 updateBallistaCooldowns()（那是“回合开始递减冷却”的逻辑）：
        // 读档恢复的是存档中的冷却值，再调用一次会让床弩冷却凭空减少（3×3 占位格曾重复扣成 0）。

        // 运行态（回合限次、卡牌持续效果、管理器集合等）必须在阵型注册表重建前恢复
        try {
            this.applyRuntimeState(saveData.runtime || null);
        } catch (err) {
            console.warn('[读档] 恢复运行态失败（继续读取旧字段）:', err && err.message);
        }

        // 读档后立即重建阵型对象并贴回攻击消耗状态（管理器门禁同步在 registry 内完成）
        if (this.game.formationManager && typeof this.game.formationManager.refreshRegistry === 'function') {
            this.game.formationManager.refreshRegistry();
        }
        
        // 注意：这里不再重复注册 slider/操作/死亡监听 —— 它们在 GameInitManager.initializeGame
        // 里已经注册过一次，重复注册会导致一次点击触发多次 endTurn / 招募。
    }
    

    /**
     * 反序列化单位数据
     * @param {Object} pieceData - 序列化的单位数据
     * @returns {Unit} 单位对象
     */
    deserializePiece(pieceData) {
        const piece = new Unit(pieceData.player, pieceData.row, pieceData.col, pieceData.type);
        
        piece.id = pieceData.id;
        piece.name = pieceData.name;
        // 旧存档可能没有 maxHealth/health：用兵种表兜底，避免 NaN 传播到血条与胜负判定
        piece.maxHealth = pieceData.maxHealth || piece.getMaxHealth();
        piece.health = pieceData.health != null ? pieceData.health : piece.maxHealth;
        piece.moveSpeed = pieceData.moveSpeed != null ? pieceData.moveSpeed : piece.moveSpeed;
        piece.attackPower = pieceData.attackPower != null ? pieceData.attackPower : piece.attackPower;
        piece.attackRange = pieceData.attackRange != null ? pieceData.attackRange : piece.attackRange;
        piece.direction = pieceData.direction || piece.direction;
        piece.height = pieceData.height || 0;
        piece.movesThisTurn = pieceData.movesThisTurn || 0;
        piece.attacksThisTurn = pieceData.attacksThisTurn || 0;
        piece.lastTurnMoves = pieceData.lastTurnMoves || 0;
        piece.lastTurnAttacks = pieceData.lastTurnAttacks || 0;
        piece.totalMoves = pieceData.totalMoves || 0;
        piece.totalAttacks = pieceData.totalAttacks || 0;
        piece.damageDealt = pieceData.damageDealt || 0;
        piece.damageTaken = pieceData.damageTaken || 0;
        piece.formationStatus = pieceData.formationStatus;
        piece.turnStartFormationStatus = pieceData.turnStartFormationStatus;
  piece.turnStartFormations = new Map(pieceData.turnStartFormations || []);
  piece.autoAttackRangeLock = pieceData.autoAttackRangeLock ? JSON.parse(JSON.stringify(pieceData.autoAttackRangeLock)) : null;
        piece.proficiency = pieceData.proficiency;
        piece.armor = pieceData.armor ? { ...pieceData.armor } : null;
        piece.maxArmorDurability = pieceData.maxArmorDurability != null
            ? pieceData.maxArmorDurability
            : (piece.armor ? piece.armor.durability : 0);
        piece.tempHealth = pieceData.tempHealth;
        piece.tempHealthArmor = pieceData.tempHealthArmor || 0;
        piece.extraMoves = pieceData.extraMoves || 0;
        piece.shieldMode = pieceData.shieldMode || piece.shieldMode;
        piece.shieldBroken = !!pieceData.shieldBroken;
        // 盾血归一：旧版客户端把斧兵破盾加成算成 undefined→NaN，JSON 落成 null；
        // 读档/权威快照回放时必须恢复成有限值（NaN/null 按满盾兜底），否则血条/单位信息一直显示 NaN。
        piece.shield = pieceData.shield ? (() => {
            const raw = pieceData.shield;
            const rawMax = Number(raw.maxHealth);
            const maxHealth = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 16;
            const rawHealth = raw.health;
            const parsedHealth = Number(rawHealth);
            const health = (rawHealth === null || rawHealth === undefined || !Number.isFinite(parsedHealth))
                ? maxHealth
                : Math.max(0, Math.min(parsedHealth, maxHealth));
            const rawArmor = Number(raw.armor);
            return {
                health,
                maxHealth,
                armor: Number.isFinite(rawArmor) ? rawArmor : 6,
                durability: raw.durability != null ? raw.durability : Infinity
            };
        })() : null;
        if (pieceData.armorPenetration !== undefined) piece.armorPenetration = pieceData.armorPenetration;
        if (pieceData.attackMode) piece.attackMode = pieceData.attackMode;
        piece.hasAttacked = !!pieceData.hasAttacked;
        piece.attackedShieldThisTurn = !!pieceData.attackedShieldThisTurn;
        piece.statuses = new Map(pieceData.statuses || []);
        {
            const oc = Array.isArray(pieceData.occupiedCells) ? pieceData.occupiedCells : null;
            // 单格单位归一化到自身 row/col：兼容旧存档/旧快照里可能带出来的过期 oc
            piece.occupiedCells = (oc && oc.length > 1)
                ? oc.map(c => ({ row: c.row, col: c.col }))
                : [{ row: pieceData.row, col: pieceData.col }];
            // 象兵必须占两格：旧存档/旧紧凑存档可能没 oc 或只有 1 格；不补全则读档后朝向格空着，
            // 别的单位能站到象兵头部格。按 8 向方向补全（与 calculateOccupiedCells 一致）。
            if (piece.type === 'elephant_warrior' && piece.occupiedCells.length < 2) {
                const dir = piece.direction || (piece.player === 2 ? 'left' : 'right');
                const off = { right: [0, 1], left: [0, -1], up: [-1, 0], down: [1, 0],
                    'up-left': [-1, -1], 'up-right': [-1, 1], 'down-left': [1, -1], 'down-right': [1, 1] }[dir] || [0, 1];
                piece.occupiedCells = [{ row: piece.row, col: piece.col },
                    { row: piece.row + off[0], col: piece.col + off[1] }];
                piece.direction = dir;
            }
        }
        piece.isDead = pieceData.isDead || false;
        piece.formations = new Map(pieceData.formations || []);
        
        if (piece.type === 'cavalry') {
            piece.cavalryMode = pieceData.cavalryMode || 'melee';
            if (piece.cavalryMode === 'melee' && piece.attackPower === 12) piece.attackPower = 8;
        }
        
        if (piece.type === 'ballista') {
            piece.ballistaHasMovedThisTurn = pieceData.ballistaHasMovedThisTurn || false;
            piece.ballistaHasAttackedThisTurn = pieceData.ballistaHasAttackedThisTurn || false;
            piece.ballistaSpacePressedThisTurn = pieceData.ballistaSpacePressedThisTurn || false;
            piece.ballistaState = pieceData.ballistaState !== undefined ? pieceData.ballistaState : 0;
            piece.ballistaAnimationFrame = pieceData.ballistaAnimationFrame || 0;
            piece.ballistaAttackCooldown = pieceData.ballistaAttackCooldown || 3;
            piece.ballistaCurrentCooldown = pieceData.ballistaCurrentCooldown || 0;
            piece.crossbowRotation = pieceData.crossbowRotation || 0;
        }
        
        if (piece.type === 'mage' || piece.type === 'healer') {
            piece.lastCombatRound = pieceData.lastCombatRound || 0;
            if (piece.type === 'mage' && pieceData.mageCurrentCooldown !== undefined) {
                piece.mageCurrentCooldown = pieceData.mageCurrentCooldown;
            }
            if (piece.type === 'healer' && pieceData.healerCurrentCooldown !== undefined) {
                piece.healerCurrentCooldown = pieceData.healerCurrentCooldown;
            }
        }

        if (piece.type === 'crossbowman') {
            piece.crossbowmanState = pieceData.crossbowmanState !== undefined ? pieceData.crossbowmanState : 0;
            piece.crossbowmanSpacePressedThisTurn = !!pieceData.crossbowmanSpacePressedThisTurn;
        }
        
        if (piece.type === 'elephant_warrior') {
            piece.elephantHasAttackedThisTurn = pieceData.elephantHasAttackedThisTurn || false;
            piece.elephantHasRangedAttackedThisTurn = pieceData.elephantHasRangedAttackedThisTurn || false;
        }
        
        return piece;
    }

    /**
     * 保存地图编辑器数据到文件
     * @param {string} saveName - 存档名称
     * @param {Object} mapData - 地图数据
     * @returns {boolean} 是否保存成功
     */
    saveMapToFile(saveName, mapData) {
        try {
            const saveData = {
                name: saveName,
                timestamp: Date.now(),
                version: '1.0',
                type: 'map_editor_save',
                width: mapData.width,
                height: mapData.height,
                cells: mapData.cells
            };
            
            const encodedData = SaveCodec.encode(saveData);
            const extension = '.warpiece';
            
            const blob = new Blob([encodedData], { type: 'text/plain' });
            const url = URL.createObjectURL(blob);
            
            const a = document.createElement('a');
            a.href = url;
            a.download = `${saveName}${extension}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            
            return true;
        } catch (e) {
            console.error('保存地图失败:', e);
            return false;
        }
    }

    /**
     * 恢复 SaveManager.collectRuntimeState() 产出的运行态。
     * 缺字段（旧存档）按默认空值处理：不会把新档的旧字段残留带进读档结果。
     */
    applyRuntimeState(runtime) {
        const g = this.game;
        const rt = runtime && typeof runtime === 'object' ? runtime : {};
        const asMap = (entries) => new Map(Array.isArray(entries) ? entries : []);
        const asSet = (arr) => new Set(Array.isArray(arr) ? arr : []);
        const asObj = (obj) => (obj && typeof obj === 'object' && !Array.isArray(obj)) ? { ...obj } : {};
        const pidNow = g.playerManager.currentPlayerId || 1;

        g.fullRoundCounter = Number(rt.fullRoundCounter) || 0;
        g.turnManager?.restoreFocus?.(rt.turnFocus);
        g.mercenaryManager?.load(rt.mercenaries);
        g.playerTurnsInCurrentFullRound = asSet(rt.playerTurnsInCurrentFullRound);
        // 旧存档没有 runtime：按回合语义推断（P2 回合意味着 P1 本全回合已结束）
        if (!Array.isArray(rt.playerTurnsInCurrentFullRound) && pidNow === 2) {
            g.playerTurnsInCurrentFullRound.add(1);
        }
        g.chargeForwardActive = !!rt.chargeForwardActive;
        g.globalViewPlayers = asSet(rt.globalViewPlayers);
        g.scrollingMap = !!rt.scrollingMap;
        g.baseActionPoints = rt.baseActionPoints && typeof rt.baseActionPoints === 'object'
            ? { 1: Number(rt.baseActionPoints[1]) || 0, 2: Number(rt.baseActionPoints[2]) || 0 }
            : null;
        // 两套抽卡标记统一：旧存档用 cardStates.hasDrawnCard；新档 runtime 优先
        const drawn = rt.hasDrawnCard !== undefined
            ? !!rt.hasDrawnCard
            : !!(g.cardManager && g.cardManager.hasDrawnCard);
        if (g.cardManager) g.cardManager.hasDrawnCard = drawn;
        g.hasDrawnCard = drawn;

        const pm = g.playerManager;
        if (pm) {
            if (rt.lastPlayer != null) pm.lastPlayer = rt.lastPlayer;
            pm.attackedUnits = asSet(rt.attackedUnits);
            pm.strongCivilianAttackRecords = asMap(rt.strongCivilianAttackRecords);
            pm.damageRecords = asMap(rt.damageRecords);
            pm.formationGroups = asMap(rt.formationGroups);
            pm.attackRecords = asMap(rt.attackRecords);
        }

        if (g.turnManager) {
            g.turnManager.mageHexagramTurnCount = asObj(rt.mageHexagramTurnCount);
        }

        if (g.movementManager) {
            const mv = rt.movement && typeof rt.movement === 'object' ? rt.movement : {};
            g.movementManager.moveDistance = asObj(mv.moveDistance);
            g.movementManager.lastPhaseMoveDistance = asObj(mv.lastPhaseMoveDistance);
            g.movementManager.enteredWaterThisTurn = asSet(mv.enteredWaterThisTurn);
            g.movementManager.startedTurnInWater = asSet(mv.startedTurnInWater);
            g.movementManager.synchronizedUnitsMovedThisTurn = asSet(mv.synchronizedUnitsMovedThisTurn);
        }

        if (g.attackManager) {
            const atk = rt.attack && typeof rt.attack === 'object' ? rt.attack : {};
            g.attackManager._attackRecords = asSet(atk.attackRecords);
            g.attackManager._targetDamageThisTurn = asMap(atk.targetDamageThisTurn);
        }

        const mg = rt.managers && typeof rt.managers === 'object' ? rt.managers : {};
        const restoreMgr = (key, fn) => { try { if (mg[key]) fn(mg[key]); } catch (_) { /* 单个管理器失败不阻断读档 */ } };
        restoreMgr('thrower', (s) => {
            g.throwerManager.usedThisTurn = asSet(s.usedThisTurn);
            g.throwerManager.usedThrowers = asSet(s.usedThrowers);
        });
        restoreMgr('armorDestroyer', (s) => { g.armorDestroyerManager.usedThisTurn = asSet(s.usedThisTurn); });
        restoreMgr('axeWarrior', (s) => { g.axeWarriorManager.usedThisTurn = asSet(s.usedThisTurn); });
        restoreMgr('healer', (s) => { g.healerManager.usedThisTurn = asSet(s.usedThisTurn); });
        restoreMgr('mage', (s) => { g.mageManager.usedThisTurn = asSet(s.usedThisTurn); });
        restoreMgr('ballista', (s) => { g.ballistaManager.usedThisTurn = asSet(s.usedThisTurn); });
        restoreMgr('knight', (s) => {
            g.knightManager.moveDirections = asMap(s.moveDirections);
            g.knightManager.firstAttackImmunity = asMap(s.firstAttackImmunity);
        });
        restoreMgr('knightApprentice', (s) => {
            g.knightApprenticeManager.wedgeFormationBonusUsed = asSet(s.wedgeFormationBonusUsed);
            g.knightApprenticeManager.arrowFirstMoveDirs = asMap(s.arrowFirstMoveDirs);
            g.knightApprenticeManager.arrowAllMovesAsMember = asMap(s.arrowAllMovesAsMember);
            g.knightApprenticeManager.arrowAffiliatedDir = asMap(s.arrowAffiliatedDir);
        });
        restoreMgr('spearman', (s) => {
            g.spearmanManager.attacksThisTurn = asSet(s.attacksThisTurn);
            g.spearmanManager.groupsAttackedInOwnTurn = asSet(s.groupsAttackedInOwnTurn);
            g.spearmanManager.groupAttacksThisTurn = asMap(s.groupAttacksThisTurn);
        });
        restoreMgr('swordWarrior', (s) => {
            g.swordWarriorManager.groupAttacksThisTurn = asMap(s.groupAttacksThisTurn);
            g.swordWarriorManager.groupDamageDealt = asMap(s.groupDamageDealt);
            g.swordWarriorManager.groupsAttackedInOwnTurn = asSet(s.groupsAttackedInOwnTurn);
        });
        restoreMgr('strongman', (s) => {
            g.strongmanManager.usedThisTurn = asSet(s.usedThisTurn);
            g.strongmanManager.throwUsedThisTurn = asSet(s.throwUsedThisTurn);
        });
        restoreMgr('shieldBearer', (s) => { g.shieldBearerManager.usedThisTurn = asSet(s.usedThisTurn); });
        restoreMgr('crossbowman', (s) => { g.crossbowmanManager.attackingCrossbowmen = asSet(s.attackingCrossbowmen); });
        restoreMgr('cavalry', (s) => {
            g.cavalryManager.usedThisTurn = asSet(s.usedThisTurn);
            g.cavalryManager.cavalryModes = asMap(s.cavalryModes);
        });
        restoreMgr('elephant', (s) => { g.elephantWarriorManager.attackingElephants = asSet(s.attackingElephants); });
        try { if (g.persistentEffectManager && rt.persistentEffects) g.persistentEffectManager.applySaveData(rt.persistentEffects); } catch (_) {}
        if (g.publicEventManager) {
            if (g.rulesVersion === '3.2' && rt.publicEvents) g.publicEventManager.applySaveData(rt.publicEvents);
            else g.publicEventManager.reset();
        }
        restoreMgr('fortification', (s) => {
            if (g.fortificationManager && typeof g.fortificationManager.applySaveData === 'function') {
                // 单位/阵型恢复之后：重建“单位站在墙/塔上”的关系，并补回空格的占位对象
                g.fortificationManager.applySaveData(s);
            }
        });
    }

    /**
     * 从文件加载地图
     * @param {File} file - 地图文件
     * @returns {Promise<Object>} 地图数据
     */
    loadMapFromFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            
            reader.onload = (e) => {
                try {
                    const format = SaveCodec.detectFormatFromFilename(file.name);
                    const saveData = SaveCodec.decode(e.target.result, format);
                    
                    if (saveData.type !== 'map_editor_save') {
                        reject(new Error('无效的地图文件类型'));
                        return;
                    }
                    
                    resolve(saveData);
                } catch (err) {
                    console.error('解析地图文件失败:', err);
                    reject(err);
                }
            };
            
            reader.onerror = () => {
                reject(new Error('读取文件失败'));
            };
            
            reader.readAsText(file);
        });
    }
}

window.SaveManager = SaveManager;
