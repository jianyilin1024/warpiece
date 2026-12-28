/**
 * server/engine/match.js — 一局「服务端权威」对局
 *
 * 服务端在 vm 沙箱里跑与浏览器完全相同的规则代码（server/engine/sandbox.js），
 * 客户端只发意图（move / attack / endTurn / prepPlace / prepSkip），
 * 由这里校验并执行，再把结果事件与状态快照下发给两端。
 *
 * 关键点：
 *  - 规则只有一份：直接调用 movementManager / 各兵种 manager / attackManager / turnManager
 *  - 事件来源复用现有广播点：把 onlineSync.broadcast 换成收集器，
 *    规则代码里本来发给对手的 move_piece / attack / piece_death 等事件被原样收进 events
 *  - 远程兵种的伤害在动画回调里结算（sandbox 把动画计时压到 1ms），
 *    因此 applyIntent 是异步的：应用后等事件静默，再判定成败
 *  - 拒绝时返回带快照的 error，客户端据此回滚
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, createSandbox, globalValue } = require('./sandbox');
const { loadNameList } = require('./name_list');
const MatchConfig = require('../../utils/match_config.js');

const MAPS_DIR = path.join(ROOT, 'data', 'maps');

/** 近战/自选目标型兵种：管理器自己算 getAttackTargets，调用 executeAttack(piece) */
const SELF_TARGET_UNITS = new Set([
    'axe_warrior', 'armor_destroyer', 'strongman', 'spearman',
    'knight', 'knight_apprentice', 'cavalry', 'elephant_warrior'
]);

/** 远程型：键盘处理器里已有统一分发（含 AP/冷却/装填状态处理） */
const RANGED_UNITS = new Set(['archer', 'crossbowman', 'ballista']);

/** 治疗师：executeAttack(attacker, targets[]) */
const AOE_SINGLE_UNITS = new Set(['healer']);

/**
 * 依赖阵型/装填/动画回调/友方目标的兵种：专用路径在服务端跑不通时，
 * 按「射程内单点」近似结算（伤害/扣点/射程仍由服务端判定）。
 * 第一版取舍 —— 法师的 3x3 范围、剑兵成对攻击、长矛楔形阵、床弩装填等
 * 兵种特化留到第二版接线，清单见 docs/部署说明.md。
 */
const CONTEXT_UNITS = new Set([
    'sword_warrior', 'spearman', 'strongman', 'knight_apprentice', 'healer',
    'mage', 'cavalry', 'ballista', 'shield_bearer'
]);

const MAX_EVENTS = 600;
const SETTLE_QUIET_MS = 25;
const SETTLE_MAX_MS = 1200;

function listMapFiles() {
    try {
        return fs.readdirSync(MAPS_DIR).filter(f => f.toLowerCase().endsWith('.json'));
    } catch {
        return [];
    }
}

function resolveMapPath(name) {
    const file = path.basename(String(name || ''));
    if (!/\.json$/i.test(file)) return null;
    const dir = path.resolve(MAPS_DIR);
    const full = path.resolve(dir, file);
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) return null;
    return full;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class AuthoritativeMatch {
    /**
     * @param {{mapName?:string, mode?:string}} opts
     */
    constructor(opts = {}) {
        const requested = path.basename(String(opts.mapName || ''));
        const customMap = (opts.mapData && typeof opts.mapData === 'object' && Number.isInteger(opts.mapData.width) && Number.isInteger(opts.mapData.height) && Array.isArray(opts.mapData.cells)) ? opts.mapData : null;
        const mapPath = customMap ? null : resolveMapPath(requested || listMapFiles()[0] || '');
        if (!mapPath && !customMap) throw new Error(`地图不存在: ${opts.mapName}`);

        this.mapName = customMap ? String(opts.mapName || '热座测试地图') : path.basename(mapPath);
        this.mode = opts.mode === 'deployment' ? 'deployment' : 'standard';
        this.events = [];
        this.finished = false;
        this.winner = null;
        this.rejections = 0;
        this.createdAt = Date.now();
        this.seq = 0;
        this._busy = false;
        // 3.0 大更新：正式在线房间强制先提交公开 6+4 卡槽 loadout（测试/旧调用方默认不强制，保持兼容）
        this.hotseatTest = !!opts.hotseatTest;
        this.rulesVersion = this.mode === 'deployment' && opts.rulesVersion === '3.2' ? '3.2' : null;
        this.developerPreset = opts.developerPreset || null;
        this.enforceLoadout = !!opts.enforceLoadout;
        // 一旦任意一方提交过 loadout，本房间进入“公开选卡模式”：双方都必须先提交并只能放已选单位
        this.loadoutMode = false;

        const { sandbox, errors } = createSandbox();
        this.sandbox = sandbox;
        this.sandboxErrors = errors;
        const g = expr => globalValue(sandbox, expr);

        const WarPieceGame = g('WarPieceGame');
        const ManagerLoader = g('ManagerLoader');
        const SaveCodec = g('SaveCodec');
        const KeyboardHandler = g('KeyboardHandler');
        if (!WarPieceGame || !ManagerLoader || !SaveCodec) {
            throw new Error('规则脚本加载失败（WarPieceGame/ManagerLoader/SaveCodec 缺失）');
        }

        const game = new WarPieceGame();
        game.managerLoader = new ManagerLoader(game);
        game.managerLoader.loadAllManagers();
        // 名字表：在线权威端也使用 data/names.txt 生成真实姓名（此前未注入 → 全是 Unit-<时间戳>）
        try {
            if (game.nameManager && typeof game.nameManager.setNameList === 'function') {
                game.nameManager.setNameList(loadNameList(ROOT));
            }
        } catch (err) {
            if (process.env.AUTH_DEBUG) console.error('[authority] 加载名字表失败:', err.message);
        }

        // ★ 服务端快速模式：不做 DOM 渲染、不逐单位刷新迷雾/阵型；
        //   初始化完成后统一补一次（房间创建从 ~2s 降到 ~0.2s 的关键）。
        game.isServerMode = true;
        game._deferWorldEffects = true;

        // ── 事件收集器：规则代码里的 onlineSync.broadcast 全部收进 this.events ──
        game.isOnlineMode = true;
        game.onlineSync = {
            _receiving: false,
            broadcast: (op, data) => this._pushEvent({ op, data }),
            receive() {}
        };
        game.onlineBattle = {
            connected: true,
            playerId: 1,
            roomId: 'authority',
            _send() {},
            sendGameOp() {},
            sendGameAction() {},
            syncGameState() {},
            sendPrepPlace() {},
            sendPrepSkip() {},
            sendTurnAck() {},
            declareGameOver() {}
        };
        game.keyboardHandler = new KeyboardHandler(game);

        // 胜负捕获
        const origEndGame = game.endGame ? game.endGame.bind(game) : null;
        game.endGame = (winner) => {
            if (!this.finished) {
                this.finished = true;
                this.winner = Number(winner) || null;
                this._pushEvent({ op: 'game_over', data: { winner: this.winner } });
            }
            try { if (origEndGame) origEndGame(winner); } catch { /* 表现层失败不影响对局 */ }
        };

        // ── 地图 ──
        const raw = customMap ? null : fs.readFileSync(mapPath, 'utf8');
        const map = customMap || SaveCodec.decode(raw, SaveCodec.detectFormat(raw));
        game.gridSizeX = map.width;
        game.gridSizeY = map.height;
        game.gridManager.setGridData(map.cells);
        game.pendingMapData = map;
        game.gameMode = this.mode;
        game.skipModeSelection = true;
        if (this.mode === 'deployment') {
            game.isPreparationPhase = true;
            game.preparationPhasePlayer = 1;
            game.player1PreparationComplete = false;
            game.player2PreparationComplete = false;
            // v3.1 在线权威初始金币：房主建房选择的 512/1024 由服务端归一化后写入权威 configuration。
            game.deploymentConfig = Object.assign({}, game.deploymentConfig || {}, { initialGold: MatchConfig.normalizeRoomGold(this.mode, opts.initialGold) });
        }
        game.initializeGame(true);

        // 初始化期间挂起了逐单位的迷雾/阵型刷新，这里一次性补齐（只读规则状态，保持与客户端一致）
        game._deferWorldEffects = false;
        try {
            if (game.formationManager) {
                game.formationManager.checkAllFormations(1, true);
                game.formationManager.checkAllFormations(2, true);
                game.formationManager.checkAllHexagramFormations();
            }
            if (game.fogOfWarManager && typeof game.fogOfWarManager.updateFog === 'function') {
                game.fogOfWarManager.updateFog();
            }
        } catch (err) {
            console.warn('[authority] 初始化阵型/迷雾刷新失败:', err.message);
        }

        if (this.rulesVersion === '3.2') { game.rulesVersion = '3.2'; game._developerTestPreset = this.developerPreset; }
        game.mercenaryManager.enabled = this.mode === 'deployment' && !!opts.mercenaries;
        if (this.hotseatTest) {
            // 热座在线测试沿用热座顺序布阵 UI，但所有结算仍由同一权威 match 完成。
            game.simultaneousPreparation = false;
            game.hotseatOnlineTest = true;
        }
        this.game = game;

        // 服务端不做动画：把「播动画 → 回调里结算」的链条直接短路，意图立即落定
        this._disarmAnimations();

        // 续玩：从服务器密封检查点里的完整 save/meta 恢复（不接受客户端自造的裁剪快照）
        if (opts.resumeState) {
            this.restoreState(opts.resumeState);
        }
    }

    /**
     * 通用「动画短路」：管理器里所有 play* 方法一律只跑回调、不跑帧。
     * 服务端的规则结算大多挂在动画回调里（法师火球、箭矢飞行、攻击帧序列），
     * 不短路就会「扣了行动点但没打到」。纯视觉方法（无回调）保持原样。
     */
    /**
     * 服务端不做动画：把「播动画 → 回调里结算」的几条链直接短路。
     * 只挑有回调的动画入口，不动其它方法（避免误伤依赖异步时序的兵种逻辑）。
     */
    _disarmAnimations() {
        const immediate = (pieceOrPieces, cb) => { if (typeof cb === 'function') cb(); };
        for (const key of Object.keys(this.game)) {
            const mgr = this.game[key];
            if (!mgr || typeof mgr !== 'object' || Array.isArray(mgr)) continue;
            if (typeof mgr.playAttackAnimation === 'function') mgr.playAttackAnimation = immediate;
            if (typeof mgr.playFrameSequence === 'function') {
                mgr.playFrameSequence = (piece, fx, cb) => { if (typeof cb === 'function') cb(); };
            }
            if (typeof mgr.playMageAttackAnimation === 'function') {
                mgr.playMageAttackAnimation = (attacker, row, col, cb) => { if (typeof cb === 'function') cb(); };
            }
            if (typeof mgr.createMagicProjectile === 'function') {
                mgr.createMagicProjectile = (attacker, row, col, cb) => { if (typeof cb === 'function') cb(); };
            }
            if (typeof mgr.flyProjectile === 'function') {
                mgr.flyProjectile = (opts) => {
                    if (opts && typeof opts.onDone === 'function') opts.onDone();
                    return true;
                };
            }
        }
    }

    /* ───────────────────────── 只读信息 ───────────────────────── */

    get currentPlayerId() {
        return this.game.playerManager ? this.game.playerManager.currentPlayerId : 1;
    }

    get round() {
        return this.game.turnManager ? this.game.turnManager.roundNumber : 1;
    }

    get isPreparationPhase() {
        return !!this.game.isPreparationPhase;
    }

    get preparationPhasePlayer() {
        return this.game.preparationPhasePlayer;
    }

    mapInfo() {
        return { name: this.mapName, width: this.game.gridSizeX, height: this.game.gridSizeY, mode: this.mode };
    }

    meta() {
        return {
            round: this.round,
            currentPlayerId: this.currentPlayerId,
            phase: this.isPreparationPhase ? 'preparation' : 'battle',
            preparationPhasePlayer: this.isPreparationPhase ? this.preparationPhasePlayer : null,
            finished: this.finished,
            winner: this.winner,
            mapName: this.mapName,
            mode: this.mode,
            seq: this.seq,
            actionPoints: this.actionPoints()
        };
    }

    actionPoints() {
        try {
            return {
                1: this.game.playerManager.getActionPoints(1),
                2: this.game.playerManager.getActionPoints(2)
            };
        } catch {
            return { 1: 0, 2: 0 };
        }
    }

    /** 玩家视野网格（无迷雾/未初始化时返回 null） */
    _visibilityGridFor(playerId) {
        const fog = this.game.fogOfWarManager;
        if (!fog || !fog.canvas) return null;
        if (this.game.globalViewPlayers && typeof this.game.globalViewPlayers.has === 'function'
            && this.game.globalViewPlayers.has(Number(playerId) === 2 ? 2 : 1)) {
            return new Array(this.game.gridSizeY * this.game.gridSizeX).fill(1);
        }
        if (!fog.fogEnabled) return null;
        try {
            return fog.computeFogGridFor(playerId);
        } catch {
            return null;
        }
    }

    /** 服务端雾战校验：目标格对该玩家是否可见 */
    isCellVisibleTo(playerId, row, col) {
        const grid = this._visibilityGridFor(playerId);
        if (!grid) return true;
        if (!Number.isInteger(row) || !Number.isInteger(col)) return false;
        if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) return false;
        return grid[row * this.game.gridSizeX + col] === 1;
    }

    /**
     * 防作弊：过滤发给某玩家的规则事件。
     * 事件涉及的格子都不在视野内 → 不下发；否则对手会通过事件日志看到雾内单位位置。
     */
    filterEventsForPlayer(playerId, events) {
        const list = Array.isArray(events) ? events : [];
        const grid = this._visibilityGridFor(playerId);
        if (!grid) return list.slice();
        const cols = this.game.gridSizeX;
        const rows = this.game.gridSizeY;
        const visible = (r, c) => Number.isInteger(r) && Number.isInteger(c) &&
            r >= 0 && r < rows && c >= 0 && c < cols && grid[r * cols + c] === 1;

        return list.filter(ev => {
            if (!ev || typeof ev !== 'object') return true;
            const d = ev.data || {};
            if (ev.op === 'attack') {
                // 攻击者不在视野内 → 不告诉对手攻击来自哪里/攻击者是谁
                if (Number.isInteger(d.attackerRow) && Number.isInteger(d.attackerCol) &&
                    !visible(d.attackerRow, d.attackerCol)) {
                    return false;
                }
                return true;
            }
            if (ev.op === 'move_piece') {
                return visible(d.fromRow, d.fromCol) || visible(d.toRow, d.toCol);
            }
            const coords = [];
            if (Number.isInteger(d.row) && Number.isInteger(d.col)) coords.push([d.row, d.col]);
            if (Number.isInteger(d.toRow) && Number.isInteger(d.toCol)) coords.push([d.toRow, d.toCol]);
            if (Number.isInteger(d.targetRow) && Number.isInteger(d.targetCol)) coords.push([d.targetRow, d.targetCol]);
            if (d.target && Number.isInteger(d.target.row) && Number.isInteger(d.target.col)) coords.push([d.target.row, d.target.col]);
            if (Number.isInteger(d.fromRow) && Number.isInteger(d.fromCol)) coords.push([d.fromRow, d.fromCol]);
            if (!coords.length) return true;
            return coords.some(([r, c]) => visible(r, c));
        });
    }

    /** 完整权威状态（客户端 applySaveData 直接吃） */
    snapshot(privateCheckpoint = false) {
        let save = null;
        try {
            save = this.game.saveManager.createSaveData('authority');
            if (privateCheckpoint === true) save.runtime.mercenaries = this.game.mercenaryManager.save(true);
        } catch {
            save = null;
        }
        return { save, meta: this.meta() };
    }

    /**
     * 按玩家视野过滤的权威快照（防作弊）：
     *  - 己方单位/卡牌信息保留；
     *  - 敌方单位只有「任一占用格在己方视野内」才下发；
     *  - fogOfWar 使用按该玩家重新计算的视野网格（不能复用上一位玩家的 fogGrid）；
     *  - 没有迷雾（fog 未启用/未初始化）时退回完整快照。
     */
    snapshotFor(playerId) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        const full = this.snapshot();
        if (!full || !full.save) return full;

        const fog = this.game.fogOfWarManager;
        const focus = full.save.runtime?.turnFocus;
        const trimFocus = (visibleIds, visibleCell) => {
            if (!focus) return;
            for (const key of ['now', 'last']) {
                focus[key] = focus[key].filter(p => Number(p.player) === pid ||
                    (p.dead ? visibleCell(p) : visibleIds.has(p.id)));
            }
        };
        if (!fog || !fog.canvas) {
            trimFocus(new Set(), () => false);
            return full;
        }
        let grid = null;
        const cols0 = this.game.gridSizeX;
        const rows0 = this.game.gridSizeY;
        if (this.game.globalViewPlayers && typeof this.game.globalViewPlayers.has === 'function'
            && this.game.globalViewPlayers.has(pid)) {
            // 纵观全局：仅对施放者本人全图可见；仍必须执行下面的裁剪（对手手牌/隐藏阵型/迷雾网格）
            grid = new Array(rows0 * cols0).fill(1);
        } else if (!fog.fogEnabled) {
            // 迷雾关闭时也绝不直接下发 full（会泄露对手手牌/隐藏阵型）；
            // 地图与单位全可见，但对手隐藏信息仍裁剪。
            grid = new Array(rows0 * cols0).fill(1);
        } else {
            try {
                grid = fog.computeFogGridFor(pid);
            } catch {
                grid = null;
            }
        }
        if (!grid) {
            trimFocus(new Set(), () => false);
            return full;
        }

        const cols = this.game.gridSizeX;
        const rows = this.game.gridSizeY;
        const visibleAt = (cell) => {
            if (!cell) return false;
            const r = cell.row, c = cell.col;
            return r >= 0 && r < rows && c >= 0 && c < cols && grid[r * cols + c] === 1;
        };

        const save = full.save;
        save.pieces = (save.pieces || []).filter(piece => {
            if (Number(piece.player) === pid) return true;
            const cells = Array.isArray(piece.occupiedCells) && piece.occupiedCells.length > 0
                ? piece.occupiedCells
                : [{ row: piece.row, col: piece.col }];
            return cells.some(visibleAt);
        });
        trimFocus(new Set(save.pieces.map(p => p.id)), visibleAt);
        save.fogOfWar = (typeof fog.toSaveDataForPlayer === 'function')
            ? fog.toSaveDataForPlayer(pid, grid)
            : fog.toSaveData(grid);
        // 让客户端知道这份视图是否应显示迷雾（globalView 的 all-visible 网格仍是“已全亮”）

        // 防作弊：对手手牌/临时卡是隐藏信息，不下发；公共卡池保留
        const other = pid === 1 ? 2 : 1;
        if (save.cards && typeof save.cards === 'object') save.cards[other] = [];
        if (save.cardStates && save.cardStates.temporaryCards && typeof save.cardStates.temporaryCards === 'object') {
            save.cardStates.temporaryCards[other] = [];
        }
        if (save.cardStates && save.cardStates.draft && Number(save.cardStates.draft.owner) !== pid) save.cardStates.draft = null;
        // v3.1：对手的锦囊剩余池属隐藏信息，不下发；公共共享池 save.cardPool 可保留。
        if (save.cardStates && save.cardStates.tacticPools && typeof save.cardStates.tacticPools === 'object') {
            save.cardStates.tacticPools[other] = [];
        }
        // 选卡结果公开。只复制已验证的卡组；仍裁剪对方手牌、余牌、抽牌候选。
        if (save.deploymentConfig?.loadouts) {
            save.deploymentConfig = { ...save.deploymentConfig, loadouts: JSON.parse(JSON.stringify(save.deploymentConfig.loadouts)) };
        }
        // 阵型对象状态也只下发自己的（避免通过阵型成员 id 推断敌方位置）
        if (save.formationStates && Array.isArray(save.formationStates.entries)) {
            save.formationStates.entries = save.formationStates.entries.filter(e => Number(e.player) === pid);
        }

        return {
            save,
            meta: full.meta,
            viewerPlayerId: pid
        };
    }

    unitById(id) {
        for (const unit of this.game.unitRegistry.getAll()) {
            if (unit.id === id) return unit;
        }
        return null;
    }

    publicUnits() {
        return this.game.unitRegistry.getAll()
            .filter(u => !u.isDead)
            .map(u => ({
                id: u.id,
                type: u.type,
                player: u.player,
                row: u.row,
                col: u.col,
                health: u.health,
                maxHealth: u.maxHealth,
                direction: u.direction
            }));
    }

    /* ───────────────────────── 意图入口 ───────────────────────── */

    /**
     * 执行一个意图（异步：等规则/动画回调全部落定再返回）。
     * @param {number} playerId 1|2
     * @param {{type:string}} intent
     * @returns {Promise<{ok:boolean, events?:Array, error?:string, code?:string, snapshot?:Object, accepted?:Object, meta?:Object}>}
     */
    async applyIntent(playerId, intent) {
        const pid = Number(playerId) === 2 ? 2 : 1;
        if (this.finished) return this._reject('game_finished', '对局已结束', false);
        if (!intent || typeof intent !== 'object' || !intent.type) {
            return this._reject('bad_intent', '意图格式错误', false);
        }
        if (this._busy) return this._reject('busy', '上一条操作还在结算', false);

        const guard = this._guard(pid, intent);
        if (!guard.ok) return this._reject(guard.code, guard.error, true);

        this._busy = true;
        this.events = [];
        this.game.onlinePlayerId = pid;
        const before = this._captureSnapshot(pid, intent);

        let outcome = null;
        let thrown = null;
        try {
            outcome = this._dispatch(pid, intent);
        } catch (err) {
            thrown = err;
            if (process.env.AUTH_DEBUG) console.error('[authority] 意图执行异常:', err.stack);
        }
        if (!thrown) await this._settle();
        this._busy = false;

        if (thrown) return this._reject('engine_error', `规则执行异常: ${thrown.message}`, true);

        // 规则代码自己的软失败（该格没单位 / 放置非法 等）
        if (outcome && outcome.code) {
            return this._reject(outcome.code, outcome.error || '操作不合法', true);
        }

        const after = this._captureSnapshot(pid, intent);
        const verdict = this._judge(intent, before, after, outcome);
        if (!verdict.ok) return this._reject(verdict.code, verdict.error, true);

        this.seq++;
        return {
            ok: true,
            events: this.events.slice(),
            accepted: verdict.accepted || {},
            meta: this.meta(),
            seq: this.seq
        };
    }

    /** 应用意图（同步启动规则代码；远程动画的回调由 _settle 等待） */
    _dispatch(pid, intent) {
        switch (intent.type) {
            case 'move': return this._doMove(pid, intent);
            case 'moveGroup': return this._doGroupMove(pid, intent);
            case 'rotate': return this._doRotate(pid, intent);
            case 'attack': return this._doAttack(pid, intent);
            case 'surrender': return this._doSurrender(pid);
            case 'endTurn': return this._doEndTurn(pid);
        case 'prepPlace': return this._doPrepPlace(pid, intent);
        case 'reinforcePlace': return this._doReinforcePlace(pid, intent);
        case 'prepPlaceBuilding': return this._doPrepPlaceBuilding(pid, intent);
        case 'setLoadout': return this._doSetLoadout(pid, intent);
            case 'prepReady': return this._doPrepReady(pid);
            case 'prepSkip': return this._doPrepSkip(pid);
            case 'ballistaWind': return this._doBallistaWind(pid, intent);
            case 'crossbowWind': return this._doCrossbowWind(pid, intent);
            case 'toggleShield': return this._doToggleShield(pid, intent);
            case 'toggleCavalry': return this._doToggleCavalry(pid, intent);
            case 'toggleAttackMode': return this._doToggleAttackMode(pid, intent);
            case 'drawCard': return this._doDrawCard(pid);
            case 'chooseCardDraft': return this._doChooseCardDraft(pid, intent);
            case 'publicEventBid': return this._doPublicEventBid(pid, intent);
            case 'mercenaryBid': return this.game.mercenaryManager.submit(pid, intent.amounts);
            case 'upgradeBase': return this._doUpgradeBase(pid);
            case 'recruit': return this._doRecruit(pid, intent);
            case 'placeBuilding': return this._doPlaceBuilding(pid, intent);
            case 'playCard': return this._doPlayCard(pid, intent);
            case 'discardCard': return this._doDiscardCard(pid, intent);
            case 'deletePiece': return this._doDeletePiece(pid, intent);
            default: throw new Error(`未知意图: ${intent.type}`);
        }
    }

    /** 通用前置校验：阶段与回合归属 */
    _guard(pid, intent) {
        // 投降在任意阶段/回合都可以发起
        if (intent.type === 'surrender') return { ok: true };
        if (this.game.mercenaryManager.pending) {
            if (intent.type === 'mercenaryBid') return {ok:true};
            return {ok:false,code:'auction_pending',error:'请等待双方雇佣报价完成'};
        }
        if (intent.type === 'mercenaryBid') return {ok:false,code:'no_auction',error:'没有待处理的竞拍'};
        if (this.isPreparationPhase) {
            // 热座在线测试：两位玩家依次布阵，但两个座位的公开 loadout 都必须在开局前注入。
            if (this.hotseatTest && intent.type === 'setLoadout') return { ok: true };
            if (this.game.simultaneousPreparation) {
                // 在线排兵布阵：双方同时放置；各自点准备，双方都准备后开战
                if (intent.type === 'setLoadout' || intent.type === 'prepPlace' || intent.type === 'prepPlaceBuilding' || intent.type === 'deletePiece' ||
                    intent.type === 'prepReady' || intent.type === 'prepSkip') {
                    return { ok: true };
                }
                return { ok: false, code: 'bad_phase', error: '布阵阶段只能布阵、删除或准备' };
            }
            if (intent.type === 'setLoadout' || intent.type === 'prepPlace' || intent.type === 'prepPlaceBuilding' || intent.type === 'prepSkip' || intent.type === 'deletePiece') {
                if (this.preparationPhasePlayer !== pid) {
                    return { ok: false, code: 'not_your_prep', error: '现在不是你的布阵阶段' };
                }
                return { ok: true };
            }
            return { ok: false, code: 'bad_phase', error: '布阵阶段只能布阵、删除或跳过' };
        }
        if (intent.type === 'prepPlace' || intent.type === 'prepSkip' || intent.type === 'prepReady') {
            return { ok: false, code: 'bad_phase', error: '已经进入战斗阶段' };
        }
        // 布阵模式的“删除并退金币”只属于准备阶段，战斗中不能靠删除意图退款
        if (intent.type === 'deletePiece' && this.mode === 'deployment') {
            return { ok: false, code: 'bad_phase', error: '布阵模式的删除只能在准备阶段使用' };
        }
        // v3.2 公共事件竞付窗口：双方均可决定；窗口结束前禁止行动。
        const pemBid = this.game.publicEventManager;
        if (pemBid && pemBid.isAwaitingBids()) {
            if (intent.type === 'publicEventBid') return { ok: true };
            return { ok: false, code: 'awaiting_event_bid', error: '公共事件等待双方决定支付，尚未进入行动阶段' };
        }
        if (intent.type === 'publicEventBid') return { ok: false, code: 'no_event', error: '当前没有待决定的公共事件' };
        if (this.game.cardManager && this.game.cardManager.draft) {
            if (intent.type === 'chooseCardDraft' && this.game.cardManager.draft.owner === pid) return { ok: true };
            return { ok: false, code: 'awaiting_draft_choice', error: '请先从三张锦囊中选择一张' };
        }
        if (intent.type === 'chooseCardDraft') return { ok: false, code: 'no_draft', error: '当前没有待选锦囊' };
        if (this.currentPlayerId !== pid) {
            return { ok: false, code: 'not_your_turn', error: '现在不是你的回合' };
        }
        return { ok: true };
    }

    /* ───────────────────────── 移动 ───────────────────────── */

    /**
     * 轻骑兵不能进入山脉格：与客户端共用 MovementManager.isCavalryMountainBlocked 的判定。
     * 在调用 movePiece / batchMovePieces 之前先做显式预检，保证被拒意图在扣点/改位置/改朝向/发事件
     * 之前就返回 illegal_move，重复提交同一意图也不会产生任何累积副作用。
     */
    _isCavalryMountainTarget(piece, row, col) {
        const mm = this.game && this.game.movementManager;
        if (!mm || typeof mm.isCavalryMountainBlocked !== 'function') return false;
        const gm = this.game.gridManager;
        const cell = gm && typeof gm.getCellData === 'function' ? gm.getCellData(row, col) : null;
        return mm.isCavalryMountainBlocked(piece, cell);
    }

    /**
     * 轻骑兵不能放置在山脉格：与 game.placePiece / MovementManager 同一判定。
     * 布阵 prepPlace 在扣金币、调用 placePiece 之前先预检，返回明确错误并保持金币/棋盘零变化。
     */
    _isCavalryMountainPlacementBlocked(type, row, col) {
        if (type !== 'cavalry') return false;
        if (typeof this.game._isCavalryMountainBlockedAt === 'function') {
            return this.game._isCavalryMountainBlockedAt(type, row, col);
        }
        const mm = this.game && this.game.movementManager;
        const gm = this.game.gridManager;
        const cell = gm && typeof gm.getCellData === 'function' ? gm.getCellData(row, col) : null;
        return !!(mm && typeof mm.isCavalryMountainBlocked === 'function' &&
            mm.isCavalryMountainBlocked({ type }, cell));
    }

    _doMove(pid, intent) {
        const from = intent.from || {};
        const to = intent.to || {};
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (!Number.isInteger(to.row) || !Number.isInteger(to.col)) {
            return { code: 'bad_target', error: '目标格非法' };
        }
        if (to.row < 0 || to.row >= this.game.gridSizeY || to.col < 0 || to.col >= this.game.gridSizeX) {
            return { code: 'bad_target', error: '目标格越界' };
        }
        if (this._isCavalryMountainTarget(piece, to.row, to.col)) {
            return { code: 'illegal_move', error: '轻骑兵无法进入山脉格' };
        }
        this.game.movementManager.movePiece(from.row, from.col, to.row, to.col);
        return this._movementResult(piece, from);
    }

    // 反击可在 movePiece 返回前将阵亡单位移出 registry。只信服务器上的实体及其实际落点。
    _movementResult(piece, from) {
        const result = { pieceId: piece.id, fromRow: from.row, fromCol: from.col };
        if ((piece.isDead || piece.health <= 0) && (piece.row !== from.row || piece.col !== from.col)) {
            result.fallenAt = { row: piece.row, col: piece.col };
        }
        return result;
    }

    _acceptedMove(before, result) {
        if (!result) return null;
        const pieceId = result.pieceId;
        const b = before.units.get(pieceId);
        const end = result.fallenAt || this.unitById(pieceId);
        if (!b || b.isDead || !end || (b.row === end.row && b.col === end.col)) return null;
        const move = { pieceId, from: { row:b.row, col:b.col }, to: { row:end.row, col:end.col } };
        if (result.fallenAt) move.fallen = true;
        return move;
    }

    /**
     * 批量移动（多选单位一起走）：
     * 客户端把这一批作为一个意图发来，服务端先校验整组的起点，再交给 MovementManager.batchMovePieces，
     * 避免“前一个单位已经离开，下一个单位按旧起点找不到”的假拒绝，也避免逐个移动时目标格互相占用。
     */
    _doGroupMove(pid, intent) {
        const rawMoves = Array.isArray(intent.moves) ? intent.moves.slice(0, 30) : [];
        if (rawMoves.length === 0) return { code: 'bad_intent', error: '批量移动没有单位' };

        const pieces = [];
        const parsed = [];
        const fromKeys = new Set();
        for (const m of rawMoves) {
            const from = (m && m.from) || {};
            const to = (m && m.to) || {};
            if (!Number.isInteger(from.row) || !Number.isInteger(from.col) ||
                !Number.isInteger(to.row) || !Number.isInteger(to.col)) {
                return { code: 'bad_target', error: '批量移动坐标非法' };
            }
            if (to.row < 0 || to.row >= this.game.gridSizeY || to.col < 0 || to.col >= this.game.gridSizeX) {
                return { code: 'bad_target', error: '批量移动目标越界' };
            }
            const key = `${from.row},${from.col}`;
            if (fromKeys.has(key)) return { code: 'bad_intent', error: '批量移动起点重复' };
            fromKeys.add(key);
            const piece = this._ownedPieceAt(pid, from.row, from.col);
            if (!piece) return { code: 'no_piece', error: '当前位置没有你的单位' };
            pieces.push(piece);
            parsed.push({ pieceId: piece.id, from: { row: from.row, col: from.col }, to: { row: to.row, col: to.col } });
        }

        const dr = parsed[0].to.row - parsed[0].from.row;
        const dc = parsed[0].to.col - parsed[0].from.col;
        if (!parsed.every(m => m.to.row - m.from.row === dr && m.to.col - m.from.col === dc)) {
            return { code: 'bad_intent', error: '批量移动必须是同一个位移' };
        }
        if (dr === 0 && dc === 0) return { code: 'bad_intent', error: '批量移动没有位移' };

        // 整组预检：任一轻骑兵的目标格是山脉 → 整组拒绝（不进入 batchMovePieces、不扣点/不位移/不发事件）。
        for (let i = 0; i < parsed.length; i++) {
            const m = parsed[i];
            if (this._isCavalryMountainTarget(pieces[i], m.to.row, m.to.col)) {
                return { code: 'illegal_move', error: '轻骑兵无法进入山脉格' };
            }
        }

        const oldSelected = this.game.selectedPieces;
        let moves = [];
        try {
            this.game.selectedPieces = pieces;
            this.game.movementManager.batchMovePieces(dr, dc);
            moves = parsed.map((m, i) => this._movementResult(pieces[i], m.from));
        } finally {
            this.game.selectedPieces = oldSelected;
        }
        return { moves, requested: parsed.length };
    }

    /** 原地转向（不移动、只改朝向）；客户端按方向键后按空格攻击前必须先同步这一步 */
    _doRotate(pid, intent) {
        const from = intent.from || {};
        const dir = String(intent.direction || '');
        const valid = ['up', 'down', 'left', 'right', 'up-left', 'up-right', 'down-left', 'down-right'];
        if (!valid.includes(dir)) return { code: 'bad_direction', error: '方向非法' };
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        const changed = this.game.movementManager.changeDirection(piece, dir);
        return { pieceId: piece.id, direction: piece.direction, changed: !!changed };
    }

    /** 联机权威：盾兵立盾/收盾（目标模式由客户端乐观切换后上报，服务端按同一规则裁定） */
    _doToggleShield(pid, intent) {
        const from = intent.from || {};
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (piece.type !== 'shield_bearer') return { code: 'bad_unit', error: '该单位不是盾兵' };
        const mgr = this.game.shieldBearerManager;
        if (!mgr || typeof mgr.toggleShieldMode !== 'function') {
            return { code: 'engine_error', error: '盾兵管理器未初始化' };
        }
        const cur = piece.shieldMode || 'raised';
        if (cur === 'broken' || piece.shieldBroken) {
            return { code: 'shield_broken', error: '盾牌已破碎，无法切换模式' };
        }
        const requested = intent.mode === 'erected' || intent.mode === 'raised' ? intent.mode : null;
        const want = requested || (cur === 'raised' ? 'erected' : 'raised');
        if (cur === want) return { code: 'already_mode', error: '盾牌已处于该模式' };
        if (!mgr.toggleShieldMode(piece, { skipDom: true })) {
            return { code: 'cannot_toggle_shield', error: '当前不能切换盾牌模式（已移动/本回合已切换）' };
        }
        return {
            ok: true,
            pieceId: piece.id,
            shieldMode: piece.shieldMode,
            shieldHealth: piece.shield ? piece.shield.health : 0
        };
    }

    /** 联机权威：轻骑兵在近战/骑射之间切换（计一次移动并消耗对应 AP，由同一管理器结算） */
    _doToggleCavalry(pid, intent) {
        const from = intent.from || {};
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (piece.type !== 'cavalry') return { code: 'bad_unit', error: '该单位不是轻骑兵' };
        const mgr = this.game.cavalryManager;
        if (!mgr || typeof mgr.toggleCavalryMode !== 'function') {
            return { code: 'engine_error', error: '骑兵管理器未初始化' };
        }
        const cur = piece.cavalryMode === 'archer' ? 'archer' : 'melee';
        const requested = intent.mode === 'archer' || intent.mode === 'melee' ? intent.mode : null;
        const want = requested || (cur === 'melee' ? 'archer' : 'melee');
        if (cur === want) return { code: 'already_mode', error: '轻骑兵已处于该模式' };
        if (!mgr.toggleCavalryMode(piece, { skipVisual: true })) {
            return { code: 'cannot_toggle_cavalry', error: '当前不能切换轻骑兵模式（移动次数已用完/行动点不足）' };
        }
        return {
            ok: true,
            pieceId: piece.id,
            fromMode: cur,
            cavalryMode: piece.cavalryMode,
            attackPower: piece.attackPower,
            armorPenetration: piece.armorPenetration
        };
    }

    /** 在线骑士攻击模式：normal（3格扇形）/ extended（4格直线）；空格切换零成本，进入权威状态。 */
    _doToggleAttackMode(pid, intent) {
        const from = intent.from || {};
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (piece.type !== 'knight') return { code: 'bad_unit', error: '该单位不是骑士' };
        const oldMode = piece.attackMode === 'extended' ? 'extended' : 'normal';
        const mode = oldMode === 'normal' ? 'extended' : 'normal';
        piece.attackMode = mode;
        return { ok: true, pieceId: piece.id, fromMode: oldMode, mode, attackMode: mode };
    }

    /** 投降：服务端标记结束并广播给双方，对手自动获胜 */
    _doSurrender(pid) {
        const winner = pid === 1 ? 2 : 1;
        this.game.endGame(winner);
        return { player: pid, winner };
    }

    /* ───────────────────────── 攻击 ───────────────────────── */

    _doAttack(pid, intent) {
        const at = intent.from || {};
        const target = intent.target || {};
        const piece = this._ownedPieceAt(pid, at.row, at.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (!Number.isInteger(target.row) || !Number.isInteger(target.col)) {
            return { code: 'bad_target', error: '目标格非法' };
        }
        if (target.row < 0 || target.row >= this.game.gridSizeY || target.col < 0 || target.col >= this.game.gridSizeX) {
            return { code: 'bad_target', error: '目标格越界' };
        }
        // 瞄准射击（塔上灵活射击的弓/弩/骑射 + 床弩）：目标格 = 玩家瞄准的格子，允许空放；
        // 服务端按 intent.aimAngle 重放同一条射线，并在重放时按攻击者视野过滤命中目标（防雾内透视）。
        const aimMgr = this.game.aimedAttackManager;
        const aimedFlexible = !!(aimMgr && typeof aimMgr.isFlexibleAimed === 'function' && aimMgr.isFlexibleAimed(piece));
        const aimedBallista = piece.type === 'ballista' && intent.aimed === true;
        const aimed = aimedFlexible || aimedBallista;
        // 雾战防作弊：非瞄准攻击不能攻击自己看不见的格子（否则客户端可以靠猜测/脚本打雾内单位）
        if (!aimed && !this.isCellVisibleTo(pid, target.row, target.col)) {
            return { code: 'not_visible', error: '目标不在视野内' };
        }
        const targetPiece = this.game.grid[target.row] && this.game.grid[target.row][target.col];
        if (!targetPiece || targetPiece.isDead) {
            const structure = this.game.structureManager.getLocationBase(target.row, target.col)
                || this.game.structureManager.getTrainingCampAt(target.row, target.col);
            if (!structure && !aimed) {
                // 盾牌保护范围即便没有单位也是合法攻击目标：由同一套盾保护判定确认该格
                // 确实会被来自攻击者位置的敌方盾牌挡下（普通空地仍拒绝）。
                const shieldBearer = this.game.battleManager && typeof this.game.battleManager.getEnemyShieldBlockingAttack === 'function'
                    ? this.game.battleManager.getEnemyShieldBlockingAttack(target.row, target.col, piece)
                    : null;
                if (!shieldBearer) return { code: 'no_target', error: '目标格没有可攻击对象' };
            }
        }
        const handled = this._dispatchAttack(piece, target, targetPiece, intent);
        return {
            pieceId: piece.id,
            targetRow: target.row,
            targetCol: target.col,
            targetId: targetPiece ? targetPiece.id : null,
            aimed,
            handled: handled !== false
        };
    }

    /**
     * 按兵种分派到真实规则实现。
     * 原则：能让兵种管理器判定的就交给它（阵型/冷却/装填/状态都算），
     * 判不了才退到「射程内单点近似」，绝不让客户端自算生效。
     */
    _dispatchAttack(piece, target, targetPiece, intent = null) {
        const typeMap = globalValue(this.sandbox, 'UNIT_TYPE_TO_MANAGER') || {};
        const managerName = typeMap[piece.type];
        const mgr = managerName ? this.game[managerName] : null;
        const targetInfo = targetPiece
            ? { row: targetPiece.row, col: targetPiece.col, type: targetPiece.type, piece: targetPiece }
            : { row: target.row, col: target.col, type: 'base' };

        // 塔上灵活射击的弓/弩/骑射：统一交给 AimedAttackManager 重放瞄准射线
        // （与客户端同一角度 → 同一批格子 → 同一批目标；盾保护格/高地/基地/训练营/首个阻挡物判定共用）。
        // 权威重放时注入视野过滤：雾内单位/盾牌/建筑不参与命中（与客户端拿到的过滤快照一致）。
        const aimMgr = this.game.aimedAttackManager;
        if (aimMgr && typeof aimMgr.isFlexibleAimed === 'function' && aimMgr.isFlexibleAimed(piece)) {
            const prevFilter = this.game._aimedVisibilityFilter;
            this.game._aimedVisibilityFilter = (row, col) => this.isCellVisibleTo(piece.player, row, col);
            try {
                return typeof aimMgr.dispatchFromIntent === 'function'
                    ? aimMgr.dispatchFromIntent(piece, target, intent) !== false
                    : false;
            } finally {
                this.game._aimedVisibilityFilter = prevFilter;
            }
        }

        switch (piece.type) {
            // 投掷者民夫：4 人方阵投掷攻击。与客户端共用 ThrowerManager 的阵型组/攻击范围/已用门禁；
            // 不扣 AP（客户端投掷本就不扣 AP）；伤害走统一 AttackManager 管线（基地/训练营/单位/护盾）。
            // 旧实现没有该分支且客户端发不出 intent（三条分支都不 broadcast）→ 投掷攻击从未被权威重放。
            case 'thrower_civilian': {
                const tm = this.game.throwerManager;
                const fm = this.game.formationManager;
                if (!tm || !fm) return false;
                try { tm.checkThrowerFormations(); } catch (_) { /* 表现/DOM 失败不影响规则 */ }
                let chosenId = null;
                let chosenGroup = null;
                for (const [gid, grp] of tm.throwerGroups.entries()) {
                    if (!grp || !Array.isArray(grp.throwerPieces) || grp.player !== piece.player) continue;
                    if (tm.usedThisTurn && tm.usedThisTurn.has(gid)) continue;
                    if (!grp.throwerPieces.some(u => u && u.id === piece.id)) continue;
                    const cells = grp.attackRange || [];
                    if (!cells.some(c => c.row === target.row && c.col === target.col)) continue;
                    chosenId = gid;
                    chosenGroup = grp;
                    break;
                }
                if (!chosenGroup) return false;
                // 目标合法性（空攻击范围格不是合法目标；敌方单位/基地/训练营/盾牌保护格才行）
                if (this.game.attackManager && typeof this.game.attackManager._validateTarget === 'function') {
                    const v = this.game.attackManager._validateTarget(target.row, target.col, piece.player, piece);
                    if (!v || !v.valid) return false;
                }
                const attacker = chosenGroup.throwerPieces.find(p => p && !p.isDead) || chosenGroup.throwerPieces[0];
                if (!attacker) return false;
                this.game.attackManager.executeAttack(attacker, [{ row: target.row, col: target.col }], {
                    baseDamage: 6,
                    isRangedAttack: true,
                    showVisualEffect: false
                });
                tm.markGroupAttackUsed(chosenId);
                tm.markThrowersAsUsed(chosenGroup.throwerPieces);
                return true;
            }

            // 远程：键盘处理器里已有统一分发（含 AP/装填状态）
            case 'archer':
            case 'crossbowman':
                if (mgr && this.game.keyboardHandler) {
                    this.game.keyboardHandler.executeRangedAttackWithCallback(piece, targetInfo, mgr, piece.type, () => {});
                    return true;
                }
                break;

            // 剑兵：必须成对（2x2 对角）才有攻击权，按真实阵型组算
            case 'sword_warrior': {
                if (!mgr || typeof mgr.findSwordWarriorFormationGroups !== 'function') break;
                // 与客户端共用同一个「单位→阵型组」入口，避免权威端自己再写一套检测
                const group = typeof mgr.getFormationGroupForPiece === 'function'
                    ? mgr.getFormationGroupForPiece(piece)
                    : (mgr.findSwordWarriorFormationGroups(piece.player) || [])
                        .find(g => (g.pieces || []).some(p => p.id === piece.id));
                if (!group) return false;
                const positions = typeof mgr.getAttackPositions === 'function' ? (mgr.getAttackPositions(group) || []) : [];
                if (positions.length && !positions.some(c => c.row === target.row && c.col === target.col)) return false;
                return mgr.executeAttack(group) !== false;
            }

            // 法师：3x3 范围伤害（动画已被短路，回调里结算）
            case 'mage':
                if (mgr && typeof mgr.executeAttack === 'function') {
                    mgr.executeAttack(piece, [targetInfo]);
                    return true;
                }
                break;

            // 骑兵：冲锋/近战两态由管理器自己分派
            case 'cavalry':
                if (mgr && typeof mgr.attack === 'function') {
                    return mgr.attack(piece) !== false;
                }
                break;

            // 骑士/骑士学徒：没有独立主动攻击入口（客户端空格只有「骑士切换攻击模式」），
            // 伤害全部来自移动后在 movement_manager 里触发的 autoAttack，随 move 意图由权威重放。
            // 旧实现落入 _simpleAttack → 无视射程扣 1 AP 打 6 伤（骑士还能隔 4 格命中），
            // 是「攻击回放错结算」；单独 attack intent 一律判非法，不扣 AP/不造成伤害。
            case 'knight':
            case 'knight_apprentice':
                return false;

            // 象兵：真实规则是「近战 3×3 践踏（默认启用且有目标时优先）/远程 16 格直线」二选一，
            // 共用 elephantHasAttackedThisTurn 一回合一次。旧实现落入 _simpleAttack（扣 1 AP、6 伤、
            // 无视射程与攻击形态）。这里按客户端 handleSpaceKey 同一优先级重放：
            // 只接受本次真实攻击形态覆盖的目标格，再走管理器自身的 executeMeleeAttack / executeRangedAttack
            //（内部设置已攻击标记、通过 AttackManager 广播/结算；与客户端本地预测同管线）。
            case 'elephant_warrior': {
                if (!mgr || typeof mgr.getAttackRange !== 'function' ||
                    typeof mgr.executeMeleeAttack !== 'function' || typeof mgr.executeRangedAttack !== 'function') {
                    return false;
                }
                if (piece.elephantHasAttackedThisTurn) return false;
                const meleeEnabledRaw = globalValue(this.sandbox, 'ELEPHANT_MELEE_ENABLED');
                const meleeEnabled = meleeEnabledRaw === undefined ? true : !!meleeEnabledRaw;
                const targets = mgr.getAttackRange(piece) || [];
                const meleeTargets = targets.filter(t => t.attackType === 'melee');
                const rangedTargets = targets.filter(t => t.attackType === 'ranged');
                if (meleeEnabled && meleeTargets.length > 0) {
                    // 意图目标必须落在本次近战 3×3 内（否则不是客户端这次攻击/被篡改）
                    if (!meleeTargets.some(t => t.row === target.row && t.col === target.col)) return false;
                    const dir = piece.direction || 'right';
                    const offset = typeof mgr.getDirectionOffset === 'function' ? mgr.getDirectionOffset(dir) : null;
                    const directionCell = typeof mgr.getDirectionCell === 'function' ? mgr.getDirectionCell(piece.occupiedCells) : null;
                    if (!offset || !directionCell) return false;
                    const centerRow = directionCell.row + offset.row;
                    const centerCol = directionCell.col + offset.col;
                    return mgr.executeMeleeAttack(piece, centerRow, centerCol) !== false;
                }
                if (rangedTargets.length > 0) {
                    const hit = rangedTargets.find(t => t.row === target.row && t.col === target.col);
                    if (!hit) return false;
                    return mgr.executeRangedAttack(piece, hit) !== false;
                }
                return false;
            }

            // 自管理执行的近战/重装（阵型不满足时管理器自己返回 false）
            case 'axe_warrior':
            case 'armor_destroyer':
            case 'spearman':
                if (mgr && typeof mgr.executeAttack === 'function') {
                    if (this._isInManagerRange(mgr, piece, target) === false) return false;
                    return mgr.executeAttack(piece) !== false;
                }
                break;

            // 壮汉：投掷阵的 target 必须是 checkPushFormation 给出的真实目标；
            // 斜向阵则必须是 getAttackTargets 当前目标。两种情况都只由一次 attack intent 重放位移/伤害。
            case 'strongman': {
                if (!mgr || typeof mgr.executeAttack !== 'function') break;
                const pushFormation = typeof mgr.checkPushFormation === 'function' ? mgr.checkPushFormation(piece) : null;
                if (pushFormation) {
                    const list = Array.isArray(pushFormation) ? pushFormation : [pushFormation];
                    if (!list.some(pt => pt && pt.targetRow === target.row && pt.targetCol === target.col)) return false;
                    return mgr.executeAttack(piece) !== false;
                }
                const targets = typeof mgr.getAttackTargets === 'function' ? mgr.getAttackTargets(piece) : [];
                if (!Array.isArray(targets) || !targets.some(pt => pt && pt.row === target.row && pt.col === target.col)) return false;
                return mgr.executeAttack(piece) !== false;
            }

            // 床弩：只有三段装填完成（state=3）才能发射；发射消耗 8 金币
            case 'ballista': {
                if (!mgr || typeof mgr.getBallistaState !== 'function' || mgr.getBallistaState(piece) !== 3
                    || typeof mgr.executeBallistaAttack !== 'function') return false;
                // 与客户端同一套发射门禁：本回合已上弦/已移动/已攻击/冷却中/眩晕均不能发射
                if (piece.ballistaSpacePressedThisTurn || piece.ballistaHasMovedThisTurn || piece.ballistaHasAttackedThisTurn) return false;
                if (piece.ballistaCurrentCooldown > 0) return false;
                if (this.game.statusManager && this.game.statusManager.isStunned(piece)) return false;
                if (typeof this.game.playerManager.getGold === 'function' &&
                    this.game.playerManager.getGold(piece.player) < 8) return false;
                // 权威端按射击意图重放：优先使用显式 aimAngle（与客户端同一角度 → 同一射线，空放/多目标都一致）；
                // 旧客户端/旧路径没有 aimAngle 时退回按目标格定向，再走共享射线结算。
                const hasAimAngle = !!(intent && intent.aimAngle !== undefined && intent.aimAngle !== null &&
                    Number.isFinite(Number(intent.aimAngle)));
                if (hasAimAngle && typeof mgr._aimAtAngle === 'function') {
                    mgr._aimAtAngle(piece, Number(intent.aimAngle));
                } else if (typeof mgr._aimAtCell === 'function') {
                    mgr._aimAtCell(piece, target.row, target.col);
                }
                // 与灵活射击同一套视野过滤：雾内单位/盾牌不参与床弩贯穿命中
                const prevFilter = this.game._aimedVisibilityFilter;
                this.game._aimedVisibilityFilter = (row, col) => this.isCellVisibleTo(piece.player, row, col);
                try {
                    return mgr.executeBallistaAttack(piece) !== false;
                } finally {
                    this.game._aimedVisibilityFilter = prevFilter;
                }
            }

            // 治疗师：只对友方、且要能治；否则不算合法攻击
            case 'healer':
                if (!mgr || !targetPiece || targetPiece.player !== piece.player || !mgr.canAttack(piece)) return false;
                // 客户端只提供锚点，治疗名单、距离、上限和冷却均重新计算。
                const allies = mgr.getHealerTargets(piece);
                if (!allies.some(t => t.piece === targetPiece)) return false;
                return mgr.executeAttack(piece, allies);

            default:
                break;
        }

        // 兜底：射程内单点近似 / 民夫等无管理器单位（仍由服务端扣点、判射程、走统一伤害管线）
        if (CONTEXT_UNITS.has(piece.type)) {
            return this._approximateAttack(piece, target);
        }
        return this._simpleAttack(piece, target, 1);
    }

    /** 管理器给了范围就先按范围挡一道；给不出范围时不做额外限制 */
    _isInManagerRange(mgr, piece, target) {
        if (typeof mgr.getAttackRange !== 'function') return null;
        const range = mgr.getAttackRange(piece);
        if (!Array.isArray(range) || range.length === 0) return null;
        return range.some(c => c.row === target.row && c.col === target.col);
    }

    /** 射程内单点近似（阵型/装填类兵种的过渡方案） */
    _approximateAttack(piece, target) {
        const range = Math.max(1, piece.attackRange || 1);
        const dist = Math.max(Math.abs(target.row - piece.row), Math.abs(target.col - piece.col));
        if (dist > range) return false;
        const apCost = piece.type === 'mage' ? 3 : 1;
        return this._simpleAttack(piece, target, apCost);
    }

    /** 统一伤害管线 + 扣行动点（失败退回） */
    _simpleAttack(piece, target, apCost) {
        const player = piece.player;
        if (!this.game.playerManager.consumeActionPoints(player, apCost)) return false;
        const r = this.game.attackManager.executeAttack(piece, [{ row: target.row, col: target.col }], {
            baseDamage: piece.attackPower || 6,
            isRangedAttack: (piece.attackRange || 1) > 1,
            showVisualEffect: false
        });
        const hit = !!(r && r.hits && r.hits.length);
        if (!hit && typeof this.game.playerManager.refundActionPoints === 'function') {
            this.game.playerManager.refundActionPoints(player, apCost);
        }
        return hit;
    }

    /* ───────────────────────── 回合 ───────────────────────── */

    _doEndTurn(pid) {
        const before = this.currentPlayerId;
        // 纵观全局只持续施放者自己的这个回合
        try {
            if (this.game.globalViewPlayers && this.game.globalViewPlayers.delete) this.game.globalViewPlayers.delete(pid);
        } catch (_) { /* ignore */ }
        this.game.endTurn();
        const after = this.currentPlayerId;
        if (after !== before) {
            this._pushEvent({ op: 'turn_end', data: { fromPlayer: before, toPlayer: after, round: this.round } });
            this._checkGameEnd();
        }
        return { fromPlayer: before };
    }

    /* ───────────────────────── 布阵 ───────────────────────── */

    _loadoutApi() {
        try { return globalValue(this.sandbox, 'DeploymentLoadout') || null; } catch (_) { return null; }
    }

    _loadoutFor(pid) {
        const cfg = this.game && this.game.deploymentConfig;
        const lo = cfg && cfg.loadouts && cfg.loadouts[Number(pid)];
        return lo && typeof lo === 'object' ? lo : null;
    }

    /**
     * 3.0 公开选卡：在线准备阶段提交本方 6+4 卡槽 loadout。
     * - 只保存在服务端 game.deploymentConfig.loadouts[pid]，不接受对手代填；
     * - snapshotFor(other) 也包含本方 loadout；
     * - 提交后按新卡池重抽该玩家初始手牌（CardManager.applyPlayerLoadout）；
     * - 已开始布阵/已准备后不可更换（防“看到对手出兵再改选”）。
     */
    _doSetLoadout(pid, intent) {
        if (this.mode !== 'deployment') return { code: 'bad_mode', error: '只有排兵布阵模式需要选卡' };
        if (!this.game.isPreparationPhase) return { code: 'bad_phase', error: '已经进入战斗阶段' };
        if (pid === 1 ? this.game.player1PreparationComplete : this.game.player2PreparationComplete) {
            return { code: 'already_ready', error: '已准备完成，不能更换选卡' };
        }
        const bm = this.game.buildingManager;
        let placedByMe = !!(bm && Array.isArray(bm.placementHistory) &&
            bm.placementHistory.some(h => h && Number(h.player) === pid));
        try {
            const ur = this.game.unitRegistry;
            if (ur && typeof ur.getByPlayer === 'function') {
                placedByMe = placedByMe || ur.getByPlayer(pid).some(u => u && !u.isDead && !u.isStructure);
            }
        } catch (_) { /* ignore */ }
        let placedFort = false;
        try {
            const fm = this.game.fortificationManager;
            if (fm && typeof fm.getStructuresByPlayer === 'function') {
                placedFort = (fm.getStructuresByPlayer(pid) || []).length > 0;
            }
        } catch (_) { /* manager 未加载 */ }
        if (placedByMe || placedFort) return { code: 'already_placed', error: '已开始布阵，不能更换选卡' };

        const raw = intent && (intent.loadout || intent.data || null);
        if (!raw || typeof raw !== 'object') return { code: 'bad_loadout', error: '选卡数据格式错误' };
        const DL = this._loadoutApi();
        let normalized = null, v = null;
        if (DL && typeof DL.normalizeLoadout === 'function') {
            try { normalized = DL.normalizeLoadout(raw); } catch (_) { normalized = null; }
            try { v = DL.validateLoadout(raw); } catch (_) { v = null; }
        }
        if (!normalized || normalized.version !== 2 || !v || v.valid !== true) {
            return { code: 'bad_loadout', error: (v && v.errors && v.errors[0]) || '选卡必须是6个单位/建筑槽+4个锦囊槽的 v2 数据' };
        }
        // 只重新组装合法字段，丢弃额外键。
        normalized = { version: 2, units: normalized.units.slice(), buildings: normalized.buildings.slice(), tactics: normalized.tactics.slice() };
        const cfg = this.game.deploymentConfig = this.game.deploymentConfig || {};
        cfg.loadouts = cfg.loadouts || {};
        const prev = cfg.loadouts[pid];
        if (prev && JSON.stringify({ version: prev.version, units: prev.units || [], buildings: prev.buildings || [], tactics: prev.tactics || [] }) !== JSON.stringify({ version: normalized.version, units: normalized.units, buildings: normalized.buildings, tactics: normalized.tactics })) {
            return { code: 'loadout_locked', error: '本局选卡已提交，不能更换' };
        }
        this.loadoutMode = true;
        cfg.loadouts[pid] = normalized;
        // 服务端 CardManager 在 match 构造时已抽过默认初始手牌；按新 loadout 重抽本方初始手牌
        try {
            const cm = this.game.cardManager;
            if (cm && typeof cm.applyPlayerLoadout === 'function') cm.applyPlayerLoadout(pid);
            else if (cm && typeof cm.refreshPlayerPool === 'function') cm.refreshPlayerPool(pid);
            if (this.developerPreset && cfg.loadouts[1] && cfg.loadouts[2] && typeof this.game.applyDeveloperTestPreset === 'function') this.game.applyDeveloperTestPreset();
        } catch (err) {
            if (process.env.AUTH_DEBUG) console.error('[authority] applyPlayerLoadout 失败:', err.message);
        }
        return { ok: true, player: pid, loadout: normalized };
    }

    /** v3.1 M6 整军待援：权威校验己方军旗3格、正常金币/空位/可站立并落子。 */
    _doReinforcePlace(pid, intent) {
        if (this.isPreparationPhase) return { code: 'bad_phase', error: '准备阶段不走整军待援补兵' };
        const pem=this.game.persistentEffectManager; if(!pem||!pem.isReinforcementsActive()) return { code:'not_active', error:'整军待援未生效' };
        const row=Number(intent.row),col=Number(intent.col),type=String(intent.unitId||intent.unitType||''); if(!Number.isInteger(row)||!Number.isInteger(col)||!type) return { code:'bad_target', error:'补兵坐标/单位非法' };
        const chk=pem.canReinforcePlace(pid,type,row,col); if(!chk.ok) return { code:chk.reason||'illegal_reinforce', error:'该位置不能整军补兵（须己方军旗3格内、合法空位且金币足够）' };
        const price=this._unitPrice(type); const goldBefore=this.game.playerManager.getGold(pid); if(price>0&&goldBefore<price) return { code:'not_enough_gold', error:'金币不足' };
        this.game._reinforceReceiving=true; let piece=null; try{ piece=this.game.buildingManager.placeDeploymentUnit(row,col,type,pid); } finally { this.game._reinforceReceiving=false; }
        if(!piece) return { code:'illegal_place', error:'该位置不能补兵' };
        this._pushEvent({ op:'prep_place', data:{ row,col,player:pid,type,direction:piece.direction||null,price,gold:this.game.playerManager.getGold(pid),reinforcement:true } });
        return { pieceId:piece.id,row,col,type,direction:piece.direction||null,price,gold:this.game.playerManager.getGold(pid) };
    }

    _doPrepPlace(pid, intent) {
        if (!this.isPreparationPhase) return { code: 'bad_phase', error: '已经进入战斗阶段' };
        if (this.mode !== 'deployment') return { code: 'bad_mode', error: '当前不是排兵布阵模式' };
        const row = intent.row;
        const col = intent.col;
        const type = String(intent.unitType || 'civilian');
        if (!Number.isInteger(row) || !Number.isInteger(col)) {
            return { code: 'bad_target', error: '布阵坐标非法' };
        }
        if (this._isCavalryMountainPlacementBlocked(type, row, col)) {
            return { code: 'illegal_place', error: '轻骑兵无法进入山脉格' };
        }
        // 3.0 公开选卡：正式在线房间强制先提交 loadout，且只能放已选单位；
        // 非正式/旧测试（enforceLoadout=false）若带了 loadout 也按 loadout 限制，无 loadout 则兼容旧全量。
        if (this.loadoutMode) {
            const lo = this._loadoutFor(pid);
            if (!lo) {
                return { code: 'no_loadout', error: '请先选择并提交 6+4 卡槽单位/卡牌/建筑' };
            }
            if (!(Array.isArray(lo.units) && lo.units.includes(type))) {
                return { code: 'unit_not_selected', error: `未选入 12 卡槽的单位不能放置: ${type}` };
            }
        }

        // 布阵阶段放兵要花钱：价格以 data/buildings.json 为唯一来源
        const price = this._unitPrice(type);
        const goldBefore = this.game.playerManager.getGold(pid);
        if (price > 0 && goldBefore < price) {
            return { code: 'not_enough_gold', error: `金币不足（${type} 需要 ${price}）` };
        }
        if (price > 0 && !this.game.playerManager.consumeGold(pid, price)) {
            return { code: 'not_enough_gold', error: `金币不足（${type} 需要 ${price}）` };
        }

        this.game._onlinePrepReceiving = true;
        let piece = null;
        try {
            piece = this.game.placePiece(row, col, pid, type, intent.direction || null);
        } finally {
            this.game._onlinePrepReceiving = false;
        }
        if (!piece) {
            if (price > 0 && typeof this.game.playerManager.refundGold === 'function') {
                this.game.playerManager.refundGold(pid, price);
            }
            return { code: 'illegal_place', error: '该位置不能放置该单位' };
        }
        // placePiece 本身不广播（浏览器端由 game.js 发），权威侧补一条
        this._pushEvent({
            op: 'prep_place',
            data: { row, col, player: pid, type, direction: piece.direction || null, price, gold: this.game.playerManager.getGold(pid) }
        });
        return { pieceId: piece.id, row, col, type, direction: piece.direction || null, price, gold: this.game.playerManager.getGold(pid) };
    }

    /**
     * 3.0 大更新：在线布阵放置开局建筑/军旗（篝火/城墙/箭塔/军旗）。
     * 服务端用共享 FortificationManager 原子校验半区/地形/占格/金币/loadout；成功后广播结构快照。
     */
    _doPrepPlaceBuilding(pid, intent) {
        if (!this.isPreparationPhase) return { code: 'bad_phase', error: '已经进入战斗阶段' };
        if (this.mode !== 'deployment') return { code: 'bad_mode', error: '当前不是排兵布阵模式' };
        const buildingId = String(intent.buildingId || intent.itemType || intent.type || '');
        if (!['banner', 'wall', 'arrow_tower', 'campfire'].includes(buildingId)) {
            return { code: 'bad_building', error: '未知建筑类型: ' + buildingId };
        }
        const row = intent.row, col = intent.col;
        if (!Number.isInteger(row) || !Number.isInteger(col)) return { code: 'bad_target', error: '布阵坐标非法' };
        if (buildingId !== 'banner') {
            const lo = this._loadoutFor(pid);
            if (this.loadoutMode && !lo) return { code: 'no_loadout', error: '请先选择并提交 6+4 卡槽单位/卡牌/建筑' };
            if (lo && !(Array.isArray(lo.buildings) && lo.buildings.includes(buildingId))) {
                return { code: 'building_not_selected', error: `未选入 12 卡槽的建筑不能放置: ${buildingId}` };
            }
        } else if (pid === 1 ? this.game.player1PreparationComplete : this.game.player2PreparationComplete) {
            return { code: 'already_ready', error: '已准备完成，不能再放置军旗' };
        }
        const fm = this.game.fortificationManager;
        if (!fm || typeof fm.placeDeploymentBuilding !== 'function') {
            return { code: 'no_fortification', error: '建筑系统未就绪' };
        }
        const res = fm.placeDeploymentBuilding(buildingId, row, col, pid, intent.direction || null);
        if (!res || !res.ok) {
            return { code: 'illegal_place', error: (res && res.message) || '该位置不能放置该建筑' };
        }
        const s = res.structure;
        const plain = {
            id: s.id, type: s.type || buildingId, player: pid, row: s.row != null ? s.row : row, col: s.col != null ? s.col : col,
            direction: s.direction || intent.direction || null,
            cells: Array.isArray(s.cells) ? s.cells : [{ row, col }],
            health: s.health, maxHealth: s.maxHealth, cost: res.cost != null ? res.cost : (s.cost || 0)
        };
        this._pushEvent({ op: 'prep_place_building', data: { player: pid, buildingId, structure: plain } });
        return {
            ok: true, buildingId, structureId: s.id, row: plain.row, col: plain.col,
            direction: plain.direction, cost: plain.cost, gold: this.game.playerManager.getGold(pid),
            structure: plain
        };
    }

    /** 布阵单位价格（data/buildings.json → deploymentUnits.basePrice） */
    _unitPrice(type) {
        if (this._prices) return this._prices[type] || 0;
        this._prices = {};
        try {
            const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'buildings.json'), 'utf8'));
            for (const unit of raw.deploymentUnits || []) {
                if (unit && unit.id) this._prices[unit.id] = Number(unit.basePrice) || 0;
            }
        } catch (err) {
            if (process.env.AUTH_DEBUG) console.error('[authority] 读取布阵价格失败:', err.message);
        }
        return this._prices[type] || 0;
    }

    /* ───────────────────────── 出牌 ───────────────────────── */

    /**
     * 打出一张手牌。卡牌效果同样跑客户端那份卡牌代码：
     *  - instant：card.apply(game, cardManager)
     *  - unit   ：需要一个己方单位作为目标 → card.apply(game, cardManager, piece)
     *  - map    ：需要一个格子作为目标 → card.apply(game, cm) 进入模式后再 applyMapClick(row, col)
     */
    _doPlayCard(pid, intent) {
        const cm = this.game.cardManager;
        if (!cm || !cm.cardTypes) return { code: 'no_card_manager', error: '卡牌模块不可用' };
        let cardId = String(intent.cardId || '');
        let card = cm.cardTypes[cardId];
        if (!card) return { code: 'unknown_card', error: `没有这张卡: ${cardId}` };
        try {
            if (this.game.playerManager.players && this.game.playerManager.players[pid] &&
                Number(this.game.playerManager.players[pid].restAndRecoverTurns) > 0) {
                return { code: 'resting', error: '休养生息期间无法使用指令卡' };
            }
        } catch (_) { /* ignore */ }

        const pm = this.game.playerManager;
        const goldBefore = pm.getGold(pid);
        const beforeHand = Array.isArray(cm.playerCards[pid]) ? [...cm.playerCards[pid]] : [];
        const beforeTemp = Array.isArray(cm.temporaryCards && cm.temporaryCards[pid]) ? [...cm.temporaryCards[pid]] : [];

        // 手牌或临时卡（六芒星「光武附体」走 temporaryCards，index 形如 temp_0）
        const tempCards = cm.temporaryCards && cm.temporaryCards[pid] ? cm.temporaryCards[pid] : [];
        let fromTemp = false;
        let index = -1;
        if (typeof intent.index === 'string' && intent.index.startsWith('temp_')) {
            const ti = parseInt(intent.index.slice(5), 10);
            const tmpId = Number.isInteger(ti) ? tempCards[ti] : null;
            const tmpCard = tmpId ? cm.cardTypes[tmpId] : null;
            if (tempCards[ti] && tmpCard && (cardId === tmpId || cardId === tmpCard.id)) {
                fromTemp = true; index = ti; cardId = tmpId; card = tmpCard;
            }
        } else {
            const hand = cm.playerCards[pid] || [];
            index = Number.isInteger(intent.index) ? intent.index : hand.indexOf(cardId);
            if (hand[index] !== cardId) index = hand.indexOf(cardId);
        }
        if (index < 0) return { code: 'not_in_hand', error: '手牌里没有这张卡' };

        const cost = typeof cm.getScaledCardCost === 'function' ? cm.getScaledCardCost(card) : (card.cost || 0);
        const apBefore = pm.getActionPoints(pid);
        if (apBefore < cost) return { code: 'not_enough_ap', error: `行动点不足（需要 ${cost}）` };

        const target = intent.target && typeof intent.target === 'object' ? intent.target : null;
        const targetless = card.type === 'instant' || (card.type === 'map' && card.needsTarget === false);
        if (!targetless && target) {
            if (!Number.isInteger(target.row) || !Number.isInteger(target.col)
                || target.row < 0 || target.row >= this.game.gridSizeY
                || target.col < 0 || target.col >= this.game.gridSizeX) {
                return { code: 'bad_target', error: '目标坐标非法或越界' };
            }
        }
        if (!targetless && card.type === 'unit') {
            const piece = target && this.game.grid[target.row] ? this.game.grid[target.row][target.col] : null;
            if (!piece || piece.isDead || piece.player !== pid) {
                return { code: 'bad_target', error: '这张卡需要指定一个我方单位' };
            }
            if (cardId === 'transcendent_awakening' && piece.type !== 'knight_apprentice') {
                return { code: 'bad_target', error: '只能选择骑士学徒' };
            }
        }
        if (cardId === 'japanese_apology') {
            const piece = target && this.game.grid[target.row] ? this.game.grid[target.row][target.col] : null;
            if (!piece || piece.isDead || piece.player === pid) {
                return { code: 'bad_target', error: '日式道歉需要选择一个敌方单位' };
            }
        }
        if (!targetless && card.type === 'map' && (!target || !Number.isInteger(target.row) || !Number.isInteger(target.col))) {
            return { code: 'bad_target', error: '这张卡需要指定一个目标格' };
        }
        // 雾战：带目标的卡不能指定自己视野外的格子（视野内/无迷雾时放行）
        if (!targetless && target && typeof this.isCellVisibleTo === 'function'
            && !this.isCellVisibleTo(pid, target.row, target.col)) {
            return { code: 'not_visible', error: '目标格不在你的视野内' };
        }

        // ── 先结算效果，成功后才移出手牌 + 扣行动点（不再“先删牌/扣点再返还”） ──
        let ok = false;
        try {
            if (targetless) {
                ok = card.apply(this.game, cm) !== false;
            } else if (card.type === 'unit') {
                const piece = this.game.grid[target.row][target.col];
                ok = card.apply(this.game, cm, piece) !== false;
            } else if (card.type === 'map') {
                cm.usingCard = card;
                cm.currentCardIndex = fromTemp ? 'temp_' + index : index;
                try {
                    ok = typeof card.applyMapClick === 'function'
                        ? (card.applyMapClick(this.game, cm, target.row, target.col) !== false)
                        : false;
                } finally {
                    if (cm.usingCard === card) cm.usingCard = null;
                    cm.currentCardIndex = null;
                }
            }
        } catch (err) {
            ok = false;
            if (process.env.AUTH_DEBUG) console.error('[authority] 卡牌结算异常:', err.stack);
        }

        if (!ok) {
            // 失败/非法目标：卡牌从未移出、AP 从未扣减 → 卡留在手里、不扣 AP、无“删除再返还”
            // 仅还原效果代码可能误改的金币（如超凡觉醒扣金后异常）并做防御性数组校验。
            try { if (pm.getGold(pid) !== goldBefore && typeof pm.setGold === 'function') pm.setGold(pid, goldBefore); } catch (_) { /* ignore */ }
            if (JSON.stringify(cm.playerCards[pid] || []) !== JSON.stringify(beforeHand)) cm.playerCards[pid] = beforeHand;
            if (cm.temporaryCards && JSON.stringify(cm.temporaryCards[pid] || []) !== JSON.stringify(beforeTemp)) cm.temporaryCards[pid] = beforeTemp;
            cm.updateCardsDisplay && cm.updateCardsDisplay();
            return { code: 'cannot_play', error: '卡牌效果没有生效（目标不合法或当前状态不允许），卡牌已保留' };
        }

        // 使用成功：此时才真正从手牌/临时区移除，并消耗行动点
        if (cost > 0) {
            const paid = pm.consumeActionPoints(pid, cost);
            if (!paid) {
                try { if (pm.getGold(pid) !== goldBefore && typeof pm.setGold === 'function') pm.setGold(pid, goldBefore); } catch (_) { /* ignore */ }
                return { code: 'not_enough_ap', error: `行动点不足（需要 ${cost}）` };
            }
        }
        cm.removeCardFromHand(pid, cardId, fromTemp ? 'temp_' + index : index);
        cm.updateCardsDisplay && cm.updateCardsDisplay();

        this.game.updateGameInfo && this.game.updateGameInfo();
        this._checkGameEnd();
        const message = this._cardResultMessage(cardId, pid, target);
        // 事件只发给对手，不能携带 target（雾战中可能暴露隐藏单位/手牌信息）
        this._pushEvent({
            op: 'play_card',
            data: { player: pid, cardId, cardName: card.name, cost, message }
        });
        const handAfter = cm.playerCards[pid] || [];
        return {
            pid,
            cardId,
            cardName: card.name,
            cardType: card.type,
            cost,
            ap: pm.getActionPoints(pid),
            handSize: handAfter.length,
            fromTemp,
            message,
            target: target ? { row: target.row, col: target.col } : null
        };
    }

    /** 卡牌完成后的简短结果文案（仅 ack / 事件展示用，不参与规则判定） */
    _cardResultMessage(cardId, pid, target) {
        const map = {
            battle_armor: '护甲修复：范围内我方单位护甲已修复',
            battle_medic: '战地医疗：范围内我方单位/基地已治疗',
            quick_action: '快速行动：行动点已补满，每回合行动点 +1',
            rolling_connection: '滚动联通已激活：左右边界环形连接',
            charge_forward: '一鼓作气：本回合我方单位移动无视行动点限制',
            japanese_apology: `玩家${pid}：红豆泥私密马赛`,
            light_possession: '光武附体：陨石轰击了最密集的区域',
            light_possession_temp: '光武附体：陨石轰击了最密集的区域',
            global_view: '纵观全局：本回合你的视野全图可见',
            eternal_night: '永夜诅咒：本日剩余回合全部为黑夜',
            sunshine: '阳光普照：本日剩余回合全部为白天',
            rest_and_recover: '休养生息：5 回合内金币收入三倍，但无法购买/使用指令卡',
            armor_piercing_edge: '破甲兵锋：范围内敌方单位护甲耐久 -9',
            voodoo_doll: '扎小人：范围内单位被施加诅咒 2',
            fire_attack: '火攻：范围内我方远程单位升级为火焰单位',
            transcendent_awakening: '超凡觉醒：骑士学徒已觉醒为魔法师（消耗 42 金币）'
        };
        return map[cardId] || (cardId + ' 已生效');
    }

    /** 弃牌（Ctrl+点手牌）：在线只由服务端移牌；不扣 AP */
    _doDiscardCard(pid, intent) {
        const cm = this.game.cardManager;
        if (!cm || !cm.cardTypes) return { code: 'no_card_manager', error: '卡牌模块不可用' };
        const cardId = String(intent.cardId || '');
        const card = cm.cardTypes[cardId];
        if (!card) return { code: 'unknown_card', error: `没有这张卡: ${cardId}` };
        const tempCards = cm.temporaryCards && cm.temporaryCards[pid] ? cm.temporaryCards[pid] : [];
        let fromTemp = false;
        let index = -1;
        if (typeof intent.index === 'string' && intent.index.startsWith('temp_')) {
            const ti = parseInt(intent.index.slice(5), 10);
            if (Number.isInteger(ti) && tempCards[ti] === cardId) { fromTemp = true; index = ti; }
        } else {
            const hand = cm.playerCards[pid] || [];
            index = Number.isInteger(intent.index) ? intent.index : hand.indexOf(cardId);
            if (hand[index] !== cardId) index = hand.indexOf(cardId);
        }
        if (index < 0) return { code: 'not_in_hand', error: '手牌里没有这张卡' };
        cm.removeCardFromHand(pid, cardId, fromTemp ? 'temp_' + index : index);
        cm.updateCardsDisplay && cm.updateCardsDisplay();
        this._pushEvent({ op: 'discard_card', data: { player: pid, cardId, cardName: card.name, fromTemp } });
        return { cardId, cardName: card.name, fromTemp, handSize: (cm.playerCards[pid] || []).length };
    }

    /* ───────────────────────── 删除布阵单位 ───────────────────────── */

    _doDeletePiece(pid, intent) {
        const row = intent.row;
        const col = intent.col;
        if (!Number.isInteger(row) || !Number.isInteger(col)) {
            return { code: 'bad_target', error: '删除坐标非法' };
        }
        const piece = this._ownedPieceAt(pid, row, col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        const goldBefore = this.game.playerManager.getGold(pid);
        const removed = this.game.buildingManager.deletePieceAt(row, col);
        const gone = !(this.game.grid[row] && this.game.grid[row][col]);
        if (!gone) return { code: 'cannot_delete', error: '删除没有生效' };
        this._pushEvent({
            op: 'delete_piece',
            data: { row, col, player: pid, pieceId: piece.id, type: piece.type }
        });
        return { row, col, player: pid, type: piece.type, refund: this.game.playerManager.getGold(pid) - goldBefore };
    }

    /* ───────────────────────── 招募 / 建造 ───────────────────────── */

    _doRecruit(pid, intent) {
        if (this.game.playerManager.players && this.game.playerManager.players[pid] &&
            Number(this.game.playerManager.players[pid].restAndRecoverTurns) > 0) {
            return { code: 'resting', error: '休养生息期间无法招募援兵' };
        }
        const row = intent.row;
        const col = intent.col;
        if (!Number.isInteger(row) || !Number.isInteger(col)) {
            return { code: 'bad_target', error: '招募坐标非法' };
        }
        const manager = this.game.actionManager;
        if (!manager || typeof manager.createRecruitedUnit !== 'function') {
            return { code: 'no_manager', error: '招募模块不可用' };
        }
        // 管理器自己校验「基地范围内 / 格子空着 / 3 行动点」，并完成扣点与落子
        const ok = manager.createRecruitedUnit(row, col);
        if (!ok) return { code: 'cannot_recruit', error: '该位置不能招募（需在己方基地内、格子为空、3 行动点）' };
        const piece = this.game.grid[row] && this.game.grid[row][col];
        this._pushEvent({ op: 'recruit', data: { row, col, player: pid, pieceId: piece ? piece.id : null } });
        return { row, col, player: pid, pieceId: piece ? piece.id : null, ap: this.game.playerManager.getActionPoints(pid) };
    }

    _doPlaceBuilding(pid, intent) {
        if (this.game.playerManager.players && this.game.playerManager.players[pid] &&
            Number(this.game.playerManager.players[pid].restAndRecoverTurns) > 0) {
            return { code: 'resting', error: '休养生息期间无法建造建筑' };
        }
        const row = intent.row;
        const col = intent.col;
        const buildingId = String(intent.buildingId || 'campfire');
        if (!Number.isInteger(row) || !Number.isInteger(col)) {
            return { code: 'bad_target', error: '建造坐标非法' };
        }
        const manager = this.game.buildingManager;
        if (!manager || typeof manager.placeBuilding !== 'function') {
            return { code: 'no_manager', error: '建造模块不可用' };
        }
        const building = this._buildingById(buildingId);
        if (!building) return { code: 'unknown_building', error: `没有这种建筑: ${buildingId}` };

        // 与客户端一致的前置条件：篝火要在大力士视野内
        if (buildingId === 'campfire' && typeof manager.hasStrongmanInVision === 'function'
            && !manager.hasStrongmanInVision(pid)) {
            return { code: 'no_vision', error: '建造篝火需要大力的视野' };
        }
        const gold = this.game.playerManager.getGold(pid);
        const price = Number(building.price || 0);
        if (price > 0 && gold < price) return { code: 'not_enough_gold', error: `金币不足（需要 ${price}）` };

        const before = this.game.structureManager.getCampfireAt
            ? this.game.structureManager.getCampfireAt(row, col) : null;
        manager.selectedBuilding = building;
        try {
            manager.placeBuilding(row, col);
        } finally {
            manager.selectedBuilding = null;
        }
        const after = this.game.structureManager.getCampfireAt ? this.game.structureManager.getCampfireAt(row, col) : null;
        if (!after || after === before) {
            return { code: 'cannot_build', error: '建造失败（位置被占用或前置条件不满足）' };
        }
        this._pushEvent({ op: 'place_building', data: { row, col, player: pid, buildingId } });
        return { row, col, player: pid, buildingId, price, gold: this.game.playerManager.getGold(pid) };
    }

    /** 可用建筑表（data/buildings.json → availableBuildings） */
    _buildingById(id) {
        if (!this._buildings) {
            this._buildings = {};
            try {
                const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'buildings.json'), 'utf8'));
                for (const b of raw.availableBuildings || []) {
                    if (b && b.id) this._buildings[b.id] = b;
                }
            } catch (err) {
                if (process.env.AUTH_DEBUG) console.error('[authority] 读取建筑表失败:', err.message);
            }
        }
        return this._buildings[id] || null;
    }
    /** 排兵布阵：必须先在己方半场放置军旗，才能结束准备状态（_doPrepSkip / _doPrepReady 共用） */
    _prepBannerGate(pid) {
        if (this.mode !== 'deployment' || !this.game.isPreparationPhase) return null;
        const fm = this.game.fortificationManager;
        const banner = fm && typeof fm.getBanner === 'function' ? fm.getBanner(pid) : null;
        const alive = banner && !banner.isDead && !banner.isDestroyed && !banner.destroyed &&
            !(typeof banner.health === 'number' && banner.health <= 0);
        if (!alive) {
            return { code: 'banner_required', error: '请先放置军旗，才能结束准备状态' };
        }
        return null;
    }

    _doPrepSkip(pid) {
        if (this.game.simultaneousPreparation) return this._doPrepReady(pid);
        const gate = this._prepBannerGate(pid);
        if (gate) return gate;
        const before = this.preparationPhasePlayer;
        this.game.gameInitManager.skipPreparationPhase();
        return { fromPlayer: before };
    }

    /** 在线床弩上弦：一回合只允许一次，服务端维护 ballistaState */
    _doBallistaWind(pid, intent) {
        const from = intent.from || {};
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (piece.type !== 'ballista') return { code: 'bad_unit', error: '该单位不是床弩' };
        const mgr = this.game.ballistaManager;
        if (!mgr || typeof mgr.getBallistaState !== 'function' || typeof mgr.setBallistaState !== 'function') {
            return { code: 'engine_error', error: '床弩管理器未初始化' };
        }
        // 冷却只限制发射（见 _dispatchAttack['ballista']）；冷却回合仍可继续上弦装填
        if (piece.ballistaHasMovedThisTurn) return { code: 'moved', error: '床弩移动后本回合不能上弦' };
        if (piece.ballistaSpacePressedThisTurn) return { code: 'already_wound', error: '本回合已经上过弦' };
        const state = mgr.getBallistaState(piece);
        if (state >= 3) return { code: 'already_loaded', error: '床弩已经装填完成' };
        if (typeof this.game.playerManager.consumeActionPoints === 'function' &&
            !this.game.playerManager.consumeActionPoints(pid, 1)) {
            return { code: 'not_enough_ap', error: '行动点不足，无法给床弩上弦' };
        }
        mgr.setBallistaState(piece, state + 1);
        piece.ballistaSpacePressedThisTurn = true;
        this._pushEvent({
            op: 'ballista_wind',
            data: { row: piece.row, col: piece.col, player: pid, state: state + 1, pieceId: piece.id }
        });
        return { pieceId: piece.id, row: piece.row, col: piece.col, state: state + 1 };
    }

    /**
     * 在线弩手上弦（两段操作第一段）：不扣 AP/金币，只把装填状态 1 持久化到权威状态。
     * 旧实现只在客户端本地置 state=1，服务端快照未记录 → 下一回合被重置为未上弦（BUG 4xvi）。
     */
    _doCrossbowWind(pid, intent) {
        const from = intent.from || {};
        const piece = this._ownedPieceAt(pid, from.row, from.col);
        if (!piece) return { code: 'no_piece', error: '该格没有你的单位' };
        if (piece.type !== 'crossbowman') return { code: 'bad_unit', error: '该单位不是弩手' };
        const mgr = this.game.crossbowmanManager;
        if (!mgr || typeof mgr.getCrossbowmanState !== 'function' || typeof mgr.setCrossbowmanState !== 'function') {
            return { code: 'engine_error', error: '弩手管理器未初始化' };
        }
        if (piece.health <= 0 || piece.isDead) return { code: 'dead_unit', error: '该单位已阵亡' };
        if (this.game.statusManager && typeof this.game.statusManager.isStunned === 'function' && this.game.statusManager.isStunned(piece)) {
            return { code: 'stunned', error: '单位被眩晕，无法上弦' };
        }
        const state = mgr.getCrossbowmanState(piece);
        if (state >= 1) return { code: 'already_loaded', error: '弩手已经上弦' };
        if (piece.crossbowmanSpacePressedThisTurn) return { code: 'already_wound', error: '本回合已经上过弦' };
        mgr.setCrossbowmanState(piece, 1);
        piece.crossbowmanSpacePressedThisTurn = true;
        this._pushEvent({
            op: 'crossbow_wind',
            data: { row: piece.row, col: piece.col, player: pid, state: 1, pieceId: piece.id }
        });
        return { pieceId: piece.id, row: piece.row, col: piece.col, state: 1 };
    }

    /** 在线同时布阵：记录单方准备；双方都准备后进入战斗，P1 先手 */
    _doPrepReady(pid) {
        if (!this.game.simultaneousPreparation) {
            const gate = this._prepBannerGate(pid);
            if (gate) return gate;
        }
        if (this.game.simultaneousPreparation && this.mode === 'deployment') {
            const gate = this._prepBannerGate(pid);
            if (gate) return gate;
        }
        const field = pid === 2 ? 'player2PreparationComplete' : 'player1PreparationComplete';
        if (this.game[field]) {
            return { player: pid, alreadyReady: true, bothReady: !!(this.game.player1PreparationComplete && this.game.player2PreparationComplete) };
        }
        this.game[field] = true;
        this._pushEvent({ op: 'prep_ready', data: { player: pid } });
        const bothReady = !!(this.game.player1PreparationComplete && this.game.player2PreparationComplete);
        if (bothReady) {
            this.game.simultaneousPreparation = false;
            this.game.gameInitManager.endPreparationPhase();
        }
        return {
            player: pid,
            alreadyReady: false,
            bothReady,
            phaseOver: bothReady,
            player1PreparationComplete: !!this.game.player1PreparationComplete,
            player2PreparationComplete: !!this.game.player2PreparationComplete
        };
    }

    /* ───────────────────────── 抽卡 / 升级大营 ───────────────────────── */

    _doDrawCard(pid) {
        // 与客户端抽卡前置规则一致：本回合移动过单位则不能抽卡
        try {
            if (this.game.movementManager && typeof this.game.movementManager.getHasMovedPiece === 'function'
                && this.game.movementManager.getHasMovedPiece()) {
                return { code: 'moved_this_turn', error: '本回合已移动单位，无法抽卡' };
            }
        } catch (_) { /* ignore */ }
        if (this.game.hasDrawnCard) return { code: 'already_drawn', error: '本回合已经抽过卡' };
        const cm = this.game.cardManager;
        const ok = cm && cm.drawCard(pid);
        if (!ok) return { code: 'cannot_draw', error: '当前不能抽卡（手牌已满或可选锦囊不足）' };
        this.game.hasDrawnCard = true;
        cm.updateCardsDisplay && cm.updateCardsDisplay();
        this._pushEvent({ op: 'draw_card', data: { player: pid } });
        const cards = cm.playerCards ? (cm.playerCards[pid] || []) : [];
        if (cm._isV32 && cm._isV32()) {
            return { player: pid, handSize: cards.length, drawnCardId: null, draft: cm.draft ? { owner: cm.draft.owner, count: cm.draft.options.length } : null, message: '翻开三张锦囊，请选择一张加入手牌' };
        }
        const drawnCardId = cards[cards.length - 1] || null;
        const drawnCard = drawnCardId && cm.cardTypes ? cm.cardTypes[drawnCardId] : null;
        return {
            player: pid,
            handSize: cards.length,
            drawnCardId,
            message: drawnCard ? ('抽到了「' + drawnCard.name + '」') : '抽了一张卡牌'
        };
    }

    _doChooseCardDraft(pid, intent) { const cm=this.game.cardManager; if(!cm||typeof cm.resolveCardDraft!=='function')return {code:'no_card_manager',error:'卡牌模块不可用'}; const id=String(intent.cardId||''); if(!cm.draft)return {code:'no_draft',error:'当前没有待选锦囊'}; if(cm.draft.owner!==pid)return {code:'not_your_draft',error:'这不是你的选牌'}; if(!cm.resolveCardDraft(pid,id))return {code:'cannot_choose_draft',error:'该锦囊不在本次三张候选中，或手牌已满'}; this._pushEvent({op:'choose_card_draft',data:{player:pid,cardId:id}}); return {player:pid,cardId:id,cardName:cm.cardTypes[id]&&cm.cardTypes[id].name||id,handSize:(cm.playerCards[pid]||[]).length,message:'选取了「'+(cm.cardTypes[id]&&cm.cardTypes[id].name||id)+'」加入手牌'}; }
    _doPublicEventBid(pid, intent) { const pem=this.game.publicEventManager; if(!pem)return {code:'no_event_manager',error:'公共事件模块不可用'}; const out=pem.submitBid(pid,intent.choice); if(!out||!out.ok)return {code:(out&&out.code)||'bid_rejected',error:(out&&out.error)||'支付决定未被接受'}; return {player:pid,choice:intent.choice,pending:pem.isAwaitingBids(),result:pem.state.pending?null:(pem.state.lastResult||null)}; }

    _doUpgradeBase(pid) {
        if (this.game.playerManager.players && this.game.playerManager.players[pid] &&
            Number(this.game.playerManager.players[pid].restAndRecoverTurns) > 0) {
            return { code: 'resting', error: '休养生息期间无法升级大营' };
        }
        const base = this.game.structureManager.getBase(pid);
        if (!base) return { code: 'no_base', error: '找不到大营' };
        if ((base.level || 1) >= 2) return { code: 'already_upgraded', error: '大营已是 2 级' };
        const round = this.round;
        const cost = round >= 2 ? 256 : 128;   // 与 building_manager 的定价一致
        const gold = this.game.playerManager.getGold(pid);
        if (gold < cost) return { code: 'not_enough_gold', error: `金币不足（需要 ${cost}）` };
        this.game.playerManager.consumeGold(pid, cost);
        base.level = 2;
        base.maxLevel = base.maxLevel || 2;
        base.maxHealth = (base.maxHealth || 128) + 32;
        base.health = Math.min((base.health || 0) + 32, base.maxHealth);
        base.unitLimit = 64;
        base.actionPointBonus = 4;
        base.trainingCampBonus = 2;
        this._pushEvent({ op: 'upgrade_base', data: { player: pid, level: 2 } });
        return { player: pid, level: 2, gold: this.game.playerManager.getGold(pid) };
    }

    /* ───────────────────────── 结果判定 ───────────────────────── */

    _captureSnapshot(pid, intent) {
        const snap = { ap: this.actionPoints(), units: new Map(), currentPlayerId: this.currentPlayerId, round: this.round };
        if (intent && (intent.type === 'attack' || intent.type === 'playCard' || intent.type === 'drawCard' || intent.type === 'discardCard')) {
            const cm = this.game.cardManager || {};
            if (intent.type !== 'attack') {
                snap.hand = Array.isArray(cm.playerCards && cm.playerCards[pid]) ? [...cm.playerCards[pid]] : [];
                snap.temp = Array.isArray(cm.temporaryCards && cm.temporaryCards[pid]) ? [...cm.temporaryCards[pid]] : [];
            }
            snap.gold = this.game.playerManager.getGold(pid);
            if (intent.type !== 'attack') {
                snap.hasDrawnCard = !!this.game.hasDrawnCard;
                snap.poolLen = Array.isArray(cm.cardPool) ? cm.cardPool.length : 0;
            }
        }
        for (const u of this.game.unitRegistry.getAll()) {
            const shieldHealth = u.shield ? (u.shield.health !== undefined ? u.shield.health : u.shield) : 0;
            snap.units.set(u.id, {
                health: u.health, row: u.row, col: u.col, isDead: !!u.isDead,
                shieldHealth, shieldMode: u.shieldMode || 'raised',
                armorDurability: u.armor ? (Number(u.armor.durability) || 0) : 0
            });
        }
        if (intent && (intent.type === 'attack' || intent.type === 'move')) {
            const row = (intent.from || {}).row;
            const col = (intent.from || {}).col;
            const piece = (row != null && col != null) ? this.game.grid[row]?.[col] : null;
            snap.pieceId = piece ? piece.id : null;
        }
        if (intent && intent.type === 'attack' && intent.target) {
            const tp = this.game.grid[intent.target.row]?.[intent.target.col];
            snap.targetId = tp ? tp.id : null;
        }
        if (intent && intent.type === 'rotate') {
            const row = (intent.from || {}).row;
            const col = (intent.from || {}).col;
            const piece = (row != null && col != null) ? this.game.grid[row]?.[col] : null;
            snap.pieceId = piece ? piece.id : null;
            snap.direction = piece ? piece.direction : null;
        }
        snap.preparationPhasePlayer = this.preparationPhasePlayer;
        snap.isPreparationPhase = this.isPreparationPhase;
        snap.finished = this.finished;
        snap.winner = this.winner;
        return snap;
    }

    _judge(intent, before, after, outcome) {
        const produced = this.events.length > 0;
        switch (intent.type) {
            case 'move': {
                if (!before.pieceId || !outcome || before.pieceId !== outcome.pieceId) return { ok: false, code: 'no_piece', error: '该格没有你的单位' };
                const move = this._acceptedMove(before, outcome);
                if (!move) return { ok: false, code: 'illegal_move', error: '规则不允许这次移动' };
                return { ok: true, accepted: { ...move, ap: after.ap } };
            }
            case 'moveGroup': {
                const moves = (outcome && Array.isArray(outcome.moves)) ? outcome.moves : [];
                if (moves.length === 0) {
                    return { ok: false, code: 'illegal_move', error: '规则不允许这次批量移动' };
                }
                const acceptedMoves = moves.map(m => this._acceptedMove(before, m)).filter(Boolean);
                if (acceptedMoves.length === 0) {
                    return { ok: false, code: 'illegal_move', error: '规则不允许这次批量移动' };
                }
                return { ok: true, accepted: { moves: acceptedMoves, pieceId: acceptedMoves[0].pieceId, to: acceptedMoves[0].to, ap: after.ap } };
            }
            case 'rotate': {
                const piece = outcome && outcome.pieceId ? this.unitById(outcome.pieceId) : null;
                if (!before.pieceId || !piece) return { ok: false, code: 'no_piece', error: '该格没有你的单位' };
                if (piece.direction === before.direction) {
                    return { ok: false, code: 'illegal_rotate', error: '原地转向没有生效' };
                }
                return { ok: true, accepted: { pieceId: piece.id, direction: piece.direction } };
            }
            case 'toggleShield': {
                if (!outcome || !outcome.ok || !outcome.pieceId) {
                    return { ok: false, code: 'illegal_shield_toggle', error: '盾牌模式切换没有生效' };
                }
                return { ok: true, accepted: { pieceId: outcome.pieceId, shieldMode: outcome.shieldMode, shieldHealth: outcome.shieldHealth } };
            }
            case 'toggleCavalry': {
                if (!outcome || !outcome.ok || !outcome.pieceId) {
                    return { ok: false, code: 'illegal_cavalry_toggle', error: '轻骑兵模式切换没有生效' };
                }
                return { ok: true, accepted: { pieceId: outcome.pieceId, cavalryMode: outcome.cavalryMode, previousMode: outcome.fromMode, ap: after.ap } };
            }
            case 'toggleAttackMode': {
                const p = outcome && outcome.pieceId ? this.unitById(outcome.pieceId) : null;
                if (!p || !outcome || p.attackMode !== outcome.mode || outcome.fromMode === outcome.mode) {
                    return { ok: false, code: 'illegal_attack_mode', error: '骑士攻击模式切换没有生效' };
                }
                return { ok: true, accepted: outcome };
            }
            case 'surrender': {
                if (!this.finished || !this.winner || Number(this.winner) === Number(outcome && outcome.player)) {
                    return { ok: false, code: 'illegal_surrender', error: '投降没有生效' };
                }
                return { ok: true, accepted: { winner: this.winner, surrenderBy: outcome.player } };
            }
            case 'attack': {
                const targetUnit = outcome && outcome.targetId ? this.unitById(outcome.targetId) : null;
                const targetBefore = outcome && outcome.targetId ? before.units.get(outcome.targetId) : null;
                const damaged = targetUnit && targetBefore ? targetUnit.health < targetBefore.health : false;
                const apSpent = before.ap[1] !== after.ap[1] || before.ap[2] !== after.ap[2];
                // 空射（瞄准射击打空/只被盾甲完全格挡）没有单位掉血也必须有“资源已消耗”的证据：
                // 弓/弩/骑射扣 AP，弩/床弩扣金币（床弩不扣 AP）。_captureSnapshot 为 attack 记录了 gold。
                const goldSpent = before.gold != null && after.gold != null && after.gold < before.gold;
                // 盾牌保护范围里的空格/盾兵本体被攻击时，单位血量可能完全不变（伤害全进盾），
                // 但盾牌耐久下降/破盾同样是一次生效的攻击。
                const shieldDamaged = (() => {
                    for (const [id, b] of before.units) {
                        if (!b || !(b.shieldHealth > 0)) continue;
                        const a = after.units.get(id);
                        if (a && (a.shieldHealth < b.shieldHealth || a.shieldMode === 'broken')) return true;
                    }
                    return false;
                })();
                // 命中但生命未变的情况同样可能是一次生效攻击：
                //  - 护甲耐久被削（斧兵/近战碎甲）；
                //  - 伤害被护甲/临时生命完全吸收、骑士首击免疫、只附加状态（火焰攻击灼烧）等，
                //    此时会有 attack（或状态）事件产出，且目标仍存活。
                const armorDamaged = (() => {
                    if (!outcome || !outcome.targetId) return false;
                    const b = before.units.get(outcome.targetId);
                    const a = after.units.get(outcome.targetId);
                    if (!b || !a) return false;
                    return (Number(a.armorDurability) || 0) < (Number(b.armorDurability) || 0);
                })();
                const hitWithEffect = produced && !!targetUnit;
                const structureDamaged = produced && !targetUnit && !shieldDamaged;
                if (!damaged && !apSpent && !goldSpent && !structureDamaged && !shieldDamaged && !armorDamaged && !hitWithEffect) {
                    return { ok: false, code: 'illegal_attack', error: '规则不允许这次攻击（射程/行动点/状态限制）' };
                }
                return {
                    ok: true,
                    accepted: {
                        pieceId: outcome ? outcome.pieceId : null,
                        targetId: outcome ? outcome.targetId : null,
                        targetHp: targetUnit ? targetUnit.health : null,
                        ap: after.ap,
                        damaged: !!damaged,
                        shieldDamaged
                    }
                };
            }
            case 'endTurn': {
                if (before.currentPlayerId === after.currentPlayerId) {
                    return { ok: false, code: 'illegal_end_turn', error: '结束回合没有生效' };
                }
                return { ok: true, accepted: { currentPlayerId: after.currentPlayerId, round: after.round } };
            }
            case 'prepPlace':
            case 'reinforcePlace': {
                if (!outcome.pieceId) return { ok: false, code: (!outcome.code ? 'illegal_place' : outcome.code), error: (outcome.error || '布阵没有生效') };
                return {
                    ok: true,
                    accepted: {
                        pieceId: outcome.pieceId, row: outcome.row, col: outcome.col, type: outcome.type,
                        price: outcome.price, gold: outcome.gold
                    }
                };
            }
            case 'setLoadout': {
                if (!outcome || outcome.ok === false) {
                    return { ok: false, code: (outcome && outcome.code) || 'bad_loadout', error: (outcome && outcome.error) || '选卡没有生效' };
                }
                return { ok: true, accepted: { player: (outcome && outcome.player) || null, loadout: outcome.loadout } };
            }
            case 'prepPlaceBuilding': {
                if (!outcome || outcome.ok === false || !outcome.structureId) {
                    return { ok: false, code: (outcome && outcome.code) || 'illegal_place', error: (outcome && outcome.error) || '建筑放置没有生效' };
                }
                return { ok: true, accepted: outcome };
            }
            case 'prepSkip': {
                // 在线同时布阵时 prepSkip 被当成单方准备
                if (outcome && Object.prototype.hasOwnProperty.call(outcome, 'bothReady')) {
                    return { ok: true, accepted: outcome };
                }
                const changed = before.preparationPhasePlayer !== after.preparationPhasePlayer
                    || before.isPreparationPhase !== after.isPreparationPhase;
                if (!changed) return { ok: false, code: 'illegal_prep_skip', error: '跳过布阵没有生效' };
                return {
                    ok: true,
                    accepted: {
                        phaseOver: !after.isPreparationPhase,
                        preparationPhasePlayer: after.preparationPhasePlayer
                    }
                };
            }
            case 'prepReady': {
                if (!outcome || (!outcome.alreadyReady && !outcome.player1PreparationComplete && !outcome.player2PreparationComplete)) {
                    return { ok: false, code: 'illegal_prep_ready', error: '准备没有生效' };
                }
                return { ok: true, accepted: outcome };
            }
            case 'ballistaWind': {
                if (!outcome || !outcome.state) return { ok: false, code: 'illegal_wind', error: '上弦没有生效' };
                return { ok: true, accepted: outcome };
            }
            case 'crossbowWind': {
                const p = outcome && outcome.pieceId ? this.unitById(outcome.pieceId) : null;
                if (!p || !outcome || outcome.state !== 1 || this.game.crossbowmanManager.getCrossbowmanState(p) !== 1) {
                    return { ok: false, code: 'illegal_wind', error: '上弦没有生效' };
                }
                return { ok: true, accepted: outcome };
            }
            case 'drawCard': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'cannot_draw', error: (outcome && outcome.error) || '抽卡没有生效' };
                const cm=this.game.cardManager;
                if (cm && cm._isV32 && cm._isV32()) {
                    if (!cm.draft || cm.draft.owner !== outcome.player || !Array.isArray(cm.draft.options) || !cm.draft.options.length || !after.hasDrawnCard) return { ok: false, code: 'illegal_draw', error: '三选一锦囊没有正确开启' };
                    return { ok: true, accepted: outcome };
                }
                const grew = (after.hand ? after.hand.length : 0) === (before.hand ? before.hand.length : 0) + 1;
                if (!grew || !after.hasDrawnCard) return { ok: false, code: 'illegal_draw', error: '抽卡没有生效' };
                return { ok: true, accepted: outcome };
            }
            case 'chooseCardDraft': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'cannot_choose_draft', error: (outcome && outcome.error) || '选锦囊没有生效' };
                const cm=this.game.cardManager;
                if (!cm || cm.draft || !Array.isArray(cm.playerCards[outcome.player]) || !cm.playerCards[outcome.player].includes(outcome.cardId)) return { ok: false, code: 'illegal_draft_choice', error: '锦囊未正确加入手牌' };
                return { ok: true, accepted: outcome };
            }
            case 'mercenaryBid':
            case 'publicEventBid': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'bid_rejected', error: (outcome && outcome.error) || '公共事件支付决定没有生效' };
                return { ok: true, accepted: outcome };
            }
            case 'upgradeBase': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'cannot_upgrade', error: (outcome && outcome.error) || '升级没有生效' };
                return { ok: true, accepted: outcome };
            }
            case 'deletePiece':
            case 'recruit':
            case 'placeBuilding': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'cannot_apply', error: (outcome && outcome.error) || '操作没有生效' };
                return { ok: true, accepted: outcome };
            }
            case 'playCard': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'cannot_play', error: (outcome && outcome.error) || '出牌没有生效' };
                const pid = Number(outcome.pid || intent.pid || 0) || null;
                // 以捕获快照核对：AP 减少必须等于 cost；普通手牌或临时卡必须恰好少 1 张
                const cost = Number(outcome.cost) || 0;
                const apSpent = Number(before.ap[1]) - Number(after.ap[1]);
                const apSpent2 = Number(before.ap[2]) - Number(after.ap[2]);
                const spent = apSpent > 0 ? apSpent : apSpent2;
                const handDelta = (before.hand ? before.hand.length : 0) - (after.hand ? after.hand.length : 0);
                const tempDelta = (before.temp ? before.temp.length : 0) - (after.temp ? after.temp.length : 0);
                const removed = outcome.fromTemp ? (tempDelta === 1 && handDelta === 0) : (handDelta === 1 && tempDelta === 0);
                if (!removed) return { ok: false, code: 'illegal_card', error: '出牌没有正确扣减手牌' };
                if (cost > 0 && spent !== cost) return { ok: false, code: 'illegal_card', error: '出牌行动点扣除异常' };
                if (cost === 0 && spent !== 0) return { ok: false, code: 'illegal_card', error: '0 费卡不应扣行动点' };
                return { ok: true, accepted: outcome };
            }
            case 'discardCard': {
                if (!outcome || outcome.code) return { ok: false, code: (outcome && outcome.code) || 'cannot_discard', error: (outcome && outcome.error) || '弃牌没有生效' };
                const handDelta = (before.hand ? before.hand.length : 0) - (after.hand ? after.hand.length : 0);
                const tempDelta = (before.temp ? before.temp.length : 0) - (after.temp ? after.temp.length : 0);
                if (handDelta + tempDelta !== 1) return { ok: false, code: 'illegal_discard', error: '弃牌没有生效' };
                return { ok: true, accepted: outcome };
            }
            default:
                return { ok: false, code: 'unknown_intent', error: `未知意图: ${intent.type}` };
        }
    }

    /** 等规则回调（动画计时被压到 1ms）与事件流静默下来 */
    async _settle() {
        const started = Date.now();
        let last = this.events.length;
        let quiet = 0;
        while (Date.now() - started < SETTLE_MAX_MS) {
            await sleep(SETTLE_QUIET_MS);
            if (this.events.length === last) {
                if (++quiet >= 2) return;
            } else {
                quiet = 0;
                last = this.events.length;
            }
            if (this.finished) return;
        }
    }

    /* ───────────────────────── 内部工具 ───────────────────────── */

    /** 释放沙箱引用，便于 GC 回收（房间关闭时调用） */
    dispose() {
        this.events = [];
        this.game = null;
        this.sandbox = null;
    }

    /**
     * 从服务器签发的完整检查点恢复对局（断线续玩用）。
     * state = { save: 完整 saveData(非 snapshotFor 裁剪), meta: match.meta() }
     * 恢复后重算 meta 并与封包 meta 校验；任何不一致/已结束状态都拒绝。
     */
    restoreState(state) {
        if (!state || typeof state !== 'object' || !state.save || typeof state.save !== 'object' || !state.meta) {
            throw new Error('续玩检查点结构不完整');
        }
        const meta = state.meta;
        if (meta.finished) throw new Error('对局已结束，不能续玩');
        const stateMap = path.basename(String(meta.mapName || ''));
        if (stateMap !== this.mapName) throw new Error(`续玩地图不匹配: ${stateMap} ≠ ${this.mapName}`);
        const stateMode = meta.mode === 'deployment' ? 'deployment' : 'standard';
        if (stateMode !== this.mode) throw new Error(`续玩模式不匹配: ${stateMode} ≠ ${this.mode}`);
        if (state.save.viewerPlayerId != null) throw new Error('不能使用按玩家视野裁剪的快照恢复');

        // 深拷贝，避免恢复过程/后续对局反向修改封包对象
        const saveCopy = JSON.parse(JSON.stringify(state.save));
        this.game.isServerMode = true;
        this.game._deferWorldEffects = false;
        try {
            this.game.saveManager.applySaveData(saveCopy);
        } catch (err) {
            throw new Error('恢复对局状态失败: ' + err.message);
        }
        // 清理运行期临时字段，重新同步单位注册表/阵型/迷雾
        try {
            this.game.cardManager.usingCard = null;
            this.game.cardManager.currentCardIndex = null;
            if (this.game.cardManager.updateCardsDisplay) this.game.cardManager.updateCardsDisplay();
            if (this.game.selectionManager && this.game.selectionManager.clearSelection) this.game.selectionManager.clearSelection();
            if (this.game.formationManager) {
                this.game.formationManager.checkAllFormations(1, true);
                this.game.formationManager.checkAllFormations(2, true);
                this.game.formationManager.checkAllHexagramFormations();
            }
            if (this.game.fogOfWarManager && typeof this.game.fogOfWarManager.updateFog === 'function') {
                this.game.fogOfWarManager.updateFog();
            }
        } catch (err) {
            if (process.env.AUTH_DEBUG) console.error('[authority] 恢复后刷新失败:', err.message);
        }

        this.seq = Number.isFinite(Number(meta.seq)) ? Number(meta.seq) : 0;
        this.finished = false;
        this.winner = null;
        this.events = [];
        this.rejections = 0;
        this._busy = false;

        const actual = this.meta();
        const problems = [];
        if (actual.round !== meta.round) problems.push(`round ${actual.round}≠${meta.round}`);
        if (actual.currentPlayerId !== meta.currentPlayerId) problems.push(`currentPlayer ${actual.currentPlayerId}≠${meta.currentPlayerId}`);
        if (actual.phase !== meta.phase) problems.push(`phase ${actual.phase}≠${meta.phase}`);
        if ((actual.preparationPhasePlayer == null ? null : actual.preparationPhasePlayer)
            !== (meta.preparationPhasePlayer == null ? null : meta.preparationPhasePlayer)) {
            problems.push(`prepPlayer ${actual.preparationPhasePlayer}≠${meta.preparationPhasePlayer}`);
        }
        if (meta.actionPoints) {
            for (const p of [1, 2]) {
                if (Number(actual.actionPoints[p]) !== Number(meta.actionPoints[p])) {
                    problems.push(`ap${p} ${actual.actionPoints[p]}≠${meta.actionPoints[p]}`);
                }
            }
        }
        if (problems.length) throw new Error('续玩检查点与恢复后的状态不一致: ' + problems.join(', '));
        return actual;
    }

    _checkGameEnd() {
        try { this.game.checkGameEnd(); } catch { /* 表现层可能抛错 */ }
    }

    _ownedPieceAt(pid, row, col) {
        if (!Number.isInteger(row) || !Number.isInteger(col)) return null;
        const piece = this.game.grid[row] && this.game.grid[row][col];
        if (!piece || piece.isDead || piece.player !== pid) return null;
        return piece;
    }

    _pushEvent(event) {
        this.events.push(event);
        if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
        // 事件里游戏结束也要捕获（单位管理器可能自己调 endGame）
        if (event.op === 'game_over' && !this.finished) {
            this.finished = true;
            this.winner = event.data && event.data.winner ? Number(event.data.winner) : this.winner;
        }
    }

    _reject(code, error, withSnapshot) {
        this.rejections++;
        const out = { ok: false, code, error, events: [], meta: this.meta() };
        if (withSnapshot) out.snapshot = this.snapshot();
        return out;
    }
}

module.exports = {
    AuthoritativeMatch,
    SELF_TARGET_UNITS,
    RANGED_UNITS,
    AOE_SINGLE_UNITS,
    CONTEXT_UNITS,
    listMapFiles,
    resolveMapPath
};
