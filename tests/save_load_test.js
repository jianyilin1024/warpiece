#!/usr/bin/env node
/**
 * save_load_test.js — 存档/读档链路回归测试（无头）
 *
 * 覆盖这次修的几处：
 *  - 存档保留对局模式类型（hotseat/ai/ai_vs_ai）与 AI 玩家，读档后不会把 AI 局变成热座
 *  - 读档恢复会话里的 game_mode / ai_player（刷新后还能继续）
 *  - 迷雾读档恢复：雾层没初始化时先建雾层，再按存档的可见格恢复（而不是 0 可见/全亮）
 *  - 读档落在布阵阶段时恢复布阵 UI（否则读出来找不到放兵面板）
 *  - 读档解码兼容紧凑字符串 / 展开对象字符串 / 对象 / 坏数据
 *
 * 用法：node tests/save_load_test.js
 * 退出码：0 全通过，1 有失败
 */
'use strict';

const { boot, globalValue, makeSaveGame, makeFakeGame } = require('./headless_smoke.js');
const { sandbox } = boot();
const g = (n) => globalValue(sandbox, n);

const results = [];
function check(name, fn) {
    try {
        const detail = fn();
        results.push({ ok: true, name, detail });
        console.log('  ✅ ' + name + (detail ? ' — ' + detail : ''));
    } catch (err) {
        results.push({ ok: false, name, detail: err.message });
        console.log('  ❌ ' + name + ' — ' + err.message);
    }
}
function assert(cond, msg) {
    if (!cond) throw new Error(msg || '断言失败');
}

console.log('\n存档 / 读档回归测试');
console.log('='.repeat(46));

check('存档保留对局模式/回合/昼夜/布阵/卡牌状态', () => {
    const SaveManager = g('SaveManager');
    const SaveCodec = g('SaveCodec');
    const src = makeSaveGame(sandbox);
    src.gameMode = 'standard';
    src.gameModeType = 'ai';
    src.aiPlayerId = 2;
    src.aiVersusAi = false;
    src.playerManager.currentPlayerId = 2;
    src.turnManager.roundNumber = 6;
    src.turnManager.isDaytime = false;
    src.turnManager.forcedNightUntilRound = 9;
    src.isPreparationPhase = true;
    src.preparationPhasePlayer = 2;
    src.player1PreparationComplete = true;
    src.player2PreparationComplete = false;
    src.cardManager.playerCards = { 1: ['battle_armor', 'quick_action'], 2: ['sunshine'] };
    src.cardManager.cardPool = ['fire_attack', 'sunshine'];
    src.cardManager.hasDrawnCard = true;
    src.cardManager.temporaryCards = { 1: ['temp_1'], 2: [] };

    const save = new SaveManager(src).createSaveData('模式测试');
    const compact = SaveCodec.toCompact(save);
    const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(compact)));

    assert(back.gameModeType === 'ai', 'gameModeType 丢了：' + back.gameModeType);
    assert(back.aiPlayerId === 2, 'aiPlayerId 丢了：' + back.aiPlayerId);
    assert(back.currentPlayer === 2 && back.roundNumber === 6, '回合/当前玩家丢了');
    assert(back.isDaytime === false && back.forcedNightUntilRound === 9, '昼夜状态丢了');
    assert(back.isPreparationPhase === true && back.preparationPhasePlayer === 2, '布阵阶段状态丢了');
    assert(JSON.stringify(back.cards) === JSON.stringify(save.cards), '手牌丢了：' + JSON.stringify(back.cards));
    assert(JSON.stringify(back.cardPool) === JSON.stringify(save.cardPool), '卡池丢了');
    assert(back.cardStates && back.cardStates.hasDrawnCard === true, '抽卡标记丢了');
    assert(JSON.stringify(back.cardStates.temporaryCards['1']) === JSON.stringify(['temp_1']), '临时卡丢了');
    return '模式=ai / 回合6 / P2 / 夜 / 手牌3张';
});

check('存档保留阵型对象攻击消耗状态（紧凑格式往返 + 读档回填）', () => {
    const SaveManager = g('SaveManager');
    const SaveCodec = g('SaveCodec');
    const formationStates = {
        version: 1,
        entries: [{
            id: 'spearman_wedge|1|a,b,c', kind: 'spearman_wedge', player: 1,
            memberIds: ['a', 'b', 'c'], attackUsedThisTurn: true
        }]
    };
    const src = makeSaveGame(sandbox);
    src.formationManager = { getFormationStateForSave: () => formationStates };
    const compact = SaveCodec.toCompact(new SaveManager(src).createSaveData('阵型状态'));
    const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(compact)));
    assert(JSON.stringify(back.formationStates) === JSON.stringify(formationStates),
        '紧凑格式丢了 formationStates：' + JSON.stringify(back.formationStates));

    const target = makeSaveGame(sandbox);
    let applied = null;
    target.formationManager = { setPendingFormationStates: (state) => { applied = state; } };
    new SaveManager(target).applySaveData(back);
    assert(applied && applied.entries[0].attackUsedThisTurn === true, '读档没有回填阵型攻击消耗状态');
    return '1 个阵型 / 已用阵型攻击 往返一致';
});

check('存档保留回合开始阵型快照（长蛇阵行动点折扣不丢）', () => {
    const SaveManager = g('SaveManager');
    const SaveCodec = g('SaveCodec');
    const Unit = g('Unit');
    const src = makeSaveGame(sandbox);
    const p = new Unit(1, 1, 1, 'civilian');
    p.id = 'snake_unit_1';
    p.turnStartFormationStatus = true;
    p.turnStartFormations = new Map([['snake_horizontal-1,1-1,2-1,3', 'snake_formation']]);
    src.unitRegistry.add(p);
    src.grid[1][1] = p;
    const compact = SaveCodec.toCompact(new SaveManager(src).createSaveData('长蛇快照'));
    const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(compact)));
    const saved = back.pieces.find(x => x.id === 'snake_unit_1');
    assert(saved && saved.turnStartFormationStatus === true, '紧凑格式丢了 turnStartFormationStatus');
    assert(saved.turnStartFormations instanceof Map && saved.turnStartFormations.size === 1, '紧凑格式丢了 turnStartFormations');

    const target = makeSaveGame(sandbox);
    new SaveManager(target).applySaveData(back);
    const restored = target.unitRegistry.getAll().find(x => x.id === 'snake_unit_1');
    assert(restored && restored.turnStartFormationStatus === true, '读档后没有恢复回合开始阵型状态');
    assert(restored.turnStartFormations instanceof Map && restored.turnStartFormations.size === 1, '读档后没有恢复回合开始阵型表');
    return '长蛇阵回合开始快照往返一致';
});

check('读档恢复对局模式 + 写回 sessionStorage（AI 局不会变热座）', () => {
    const SaveManager = g('SaveManager');
    const SaveCodec = g('SaveCodec');
    const src = makeSaveGame(sandbox);
    src.gameModeType = 'ai';
    src.aiPlayerId = 2;
    const compact = SaveCodec.toCompact(new SaveManager(src).createSaveData('AI存档'));

    const target = makeSaveGame(sandbox);
    target.gameModeType = 'hotseat';
    target.aiPlayerId = null;
    const ss = globalValue(sandbox, 'sessionStorage');
    try { ss.clear(); } catch (_) {}
    new SaveManager(target).applySaveData(SaveCodec.decode(JSON.stringify(compact), 'latest'));

    assert(target.gameModeType === 'ai', '读档后模式应为 ai，实际 ' + target.gameModeType);
    assert(target.aiPlayerId === 2, '读档后 AI 玩家应为 2，实际 ' + target.aiPlayerId);
    assert(ss.getItem('game_mode') === 'ai', 'session game_mode 没写回：' + ss.getItem('game_mode'));
    assert(ss.getItem('ai_player') === '2', 'session ai_player 没写回：' + ss.getItem('ai_player'));
    return 'gameModeType=ai / session=ai,2';
});

check('读档解码：紧凑字符串 / 展开对象字符串 / 对象 / 坏数据', () => {
    const SaveManager = g('SaveManager');
    const SaveCodec = g('SaveCodec');
    const WarPieceGame = g('WarPieceGame');
    const src = makeSaveGame(sandbox);
    const expanded = new SaveManager(src).createSaveData('解码');
    const compact = SaveCodec.toCompact(expanded);
    const decoder = Object.create(WarPieceGame.prototype);

    const fromCompact = decoder._decodeSaveData(JSON.stringify(compact));
    assert(fromCompact && fromCompact.pieces, '紧凑字符串解不出来');
    const fromExpanded = decoder._decodeSaveData(JSON.stringify(expanded));
    assert(fromExpanded && fromExpanded.grid, '展开对象字符串解不出来');
    const fromObject = decoder._decodeSaveData(expanded);
    assert(fromObject && fromObject.grid, '展开对象解不出来');
    assert(decoder._decodeSaveData('{"hello":1}') === null, '坏数据应为 null');
    assert(decoder._decodeSaveData('') === null, '空字符串应为 null');
    return '紧凑 / 展开 / 对象 / 坏数据=null';
});

check('迷雾读档：雾层缺失时先建层，再恢复存档可见格', () => {
    const FogOfWarManager = g('FogOfWarManager');
    const makeFogGame = () => {
        const game = makeFakeGame(sandbox);
        game.gridSizeX = 8;
        game.gridSizeY = 6;
        game.scrollingMap = false;
        game.turnManager = { isDaytime: true, _isAITurn: () => false };
        game.playerManager = { currentPlayerId: 1 };
        game.structureManager = {
            getBase: () => null,
            trainingCamps: {}, campfires: {},
            getTrainingCampsByPlayer: () => [],
            getCampfiresByPlayer: () => [],
            getAllCampfires: () => []
        };
        game.getAlivePieces = () => [];
        return game;
    };

    // 源雾层：手工点亮几格
    const srcFog = new FogOfWarManager(makeFogGame());
    srcFog.initializeFog();
    assert(srcFog.canvas, '源雾层 canvas 没建出来');
    srcFog.fogGrid[0] = 1;
    srcFog.fogGrid[1] = 1;
    srcFog.fogGrid[2] = 1;
    const saved = JSON.parse(JSON.stringify(srcFog.getSaveData()));

    // 目标：新雾层（canvas 为空）直接 applySaveData —— 以前 _gridRows=0 恢复不上
    const targetFog = new FogOfWarManager(makeFogGame());
    assert(!targetFog.canvas, '前置条件：目标雾层应尚未初始化');
    targetFog.applySaveData(saved);
    assert(targetFog.canvas, '读档后雾层应被初始化');
    assert(targetFog._gridRows === 6 && targetFog._gridCols === 8, '雾层网格尺寸不对');
    const visible = targetFog.fogGrid.filter(v => v === 1).length;
    assert(visible === 3, '恢复的可见格数应为 3，实际 ' + visible);
    return '3/48 格可见 + canvas 已建';
});

check('读档落在布阵阶段：恢复布阵 UI', () => {
    const GameInitManager = g('GameInitManager');
    const game = makeFakeGame(sandbox);
    game.gridSizeX = 10;
    game.gridSizeY = 10;
    game.gameMode = 'deployment';
    game.loadedFromSave = true;
    game.isPreparationPhase = true;
    game.preparationPhasePlayer = 2;
    game.cardManager = { updateCardsDisplay() {} };
    game.fogOfWarManager = { canvas: {}, initializeFog() {}, updateFog() {} };
    game.projectionManager = null;
    game.playerManager = { updatePlayerUI() {} };
    game.buildingManager = { generateDeploymentPanel() {}, initializeDeploymentMode() {}, updateDeploymentPanel() {} };
    game.onOperation = () => {};
    game.displayManager = { updateGameInfo() {} };

    const init = new GameInitManager(game);
    init.initializePlayerBase = () => { throw new Error('读档不应重建基地'); };
    init.initializeAll = () => { throw new Error('读档不应重建单位'); };
    init.setupSliderBallListener = () => {};
    init.setupDebugManager = () => {};
    init.initializeActionManager = () => {};
    init.setupOperationListeners = () => {};
    init.setupDeathListener = () => {};
    init.delayedInitialization = () => {};
    init.setupPreparationPhaseListeners = () => {};

    let restoreCalls = 0;
    const origRestore = init.restorePreparationPhaseUI.bind(init);
    init.restorePreparationPhaseUI = () => { restoreCalls++; origRestore(); };
    init.initializeGame(true);
    assert(restoreCalls === 1, '布阵阶段读档应调用 restorePreparationPhaseUI，实际 ' + restoreCalls);
    return 'restorePreparationPhaseUI=1';
});

check('紧凑编码：AP=0 / 冷却 / 装填 / 骑士模式 / 护盾 / 状态空表 / 基地新字段 全量往返', () => {
    const SaveCodec = g('SaveCodec');
    const grid = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ({ terrainType: 'plains', height: 0, states: [] })));
    const pieces = [
        {
            id: 'p_xb', player: 1, row: 1, col: 1, type: 'crossbowman', health: 5, maxHealth: 6,
            name: '弩手甲', direction: 'left', proficiency: 3, movesThisTurn: 1, attacksThisTurn: 1,
            crossbowmanState: 1, crossbowmanSpacePressedThisTurn: true, armorPenetration: 4,
            attackMode: 'extended', hasAttacked: true, attackedShieldThisTurn: true,
            shieldMode: 'erected', shieldBroken: true, shield: { health: 9, maxHealth: 16, armor: 6, durability: Infinity },
            healerCurrentCooldown: 2, mageCurrentCooldown: 1,
            statuses: [], formations: [], turnStartFormations: []
        },
        {
            id: 'p_axe', player: 1, row: 2, col: 2, type: 'axe_warrior', health: 10, maxHealth: 10,
            statuses: [['poisoned', { type: 'poisoned', value: 2 }]], formations: [], turnStartFormations: []
        },
        {
            id: 'p_mage', player: 1, row: 3, col: 2, type: 'mage', health: 6, maxHealth: 6,
            mageCurrentCooldown: 1, lastCombatRound: 3, statuses: [['magic_attack', { type: 'magic_attack', value: true }]], formations: [], turnStartFormations: []
        },
        {
            id: 'p_healer', player: 1, row: 3, col: 3, type: 'healer', health: 6, maxHealth: 6,
            healerCurrentCooldown: 2, lastCombatRound: 2, statuses: [], formations: [], turnStartFormations: []
        }
    ];
    const bases = {
        1: { health: 100, maxHealth: 160, level: 2, maxLevel: 2, isUpgrading: true, upgradeTurnsRemaining: 2, unitLimit: 64, trainingCampBonus: 2, actionPointBonus: 4, centerRow: 1, centerCol: 1, armor: { value: 3, durability: 1 } },
        2: { health: 128, maxHealth: 128, level: 1, maxLevel: 2, unitLimit: 32, trainingCampBonus: 0, actionPointBonus: 0, centerRow: 2, centerCol: 2 }
    };
    const save = {
        type: 'game_save', gridSizeX: 4, gridSizeY: 4, grid, pieces, bases, trainingCamps: {}, campfires: {},
        playerStats: { 1: { actionPoints: 0, gold: 0, trainingPoints: 0, restAndRecoverTurns: 3 }, 2: { actionPoints: 0, gold: 5, trainingPoints: 2, restAndRecoverTurns: 2 } },
        runtime: {
            fullRoundCounter: 5, playerTurnsInCurrentFullRound: [1], hasDrawnCard: true, chargeForwardActive: true, scrollingMap: true,
            baseActionPoints: { 1: 6, 2: 4 }, lastPlayer: 2, attackedUnits: ['1-8,4', 'p_axe'], strongCivilianAttackRecords: [['strong_civilian-1', true]],
            damageRecords: [['1-3-4', 7]], formationGroups: [['k', { positions: [{ row: 1, col: 1 }], player: 1, timestamp: 1 }]], attackRecords: [['1-k-1,1', { roundId: 2, timestamp: 3 }]],
            mageHexagramTurnCount: { 1: 2 }, movement: { moveDistance: { p_axe: 3 }, lastPhaseMoveDistance: { p_axe: 2 }, enteredWaterThisTurn: ['p_axe'], startedTurnInWater: ['p_axe'], synchronizedUnitsMovedThisTurn: [2] },
            attack: { attackRecords: ['1-k-1,1'], targetDamageThisTurn: [['1-1-1', 6]] }, managers: { knight: { moveDirections: [['p_axe', 'up']], firstAttackImmunity: [['p_axe', false]] } }
        }
    };
    const compact = SaveCodec.toCompact(save);
    assert(compact.ps['1'].ap === 0, 'AP=0 未写入紧凑档：' + JSON.stringify(compact.ps));
    assert(compact.ps['1'].rr === 3 && compact.ps['2'].rr === 2, '休养生息回合未写入：' + JSON.stringify(compact.ps));
    assert(compact.rt && compact.rt.chargeForwardActive === true && compact.rt.scrollingMap === true && compact.rt.fullRoundCounter === 5, 'runtime 未写入紧凑档');
    const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(compact)));
    const xb = back.pieces.find(p => p.id === 'p_xb');
    const axe = back.pieces.find(p => p.id === 'p_axe');
    const mage = back.pieces.find(p => p.id === 'p_mage');
    const healer = back.pieces.find(p => p.id === 'p_healer');
    assert(back.playerStats[1].actionPoints === 0, 'AP=0 读回变成 ' + back.playerStats[1].actionPoints);
    assert(back.playerStats[1].gold === 0 && back.playerStats[2].gold === 5 && back.playerStats[1].restAndRecoverTurns === 3, '金币/休养回合不对：' + JSON.stringify(back.playerStats));
    assert(xb.crossbowmanState === 1 && xb.crossbowmanSpacePressedThisTurn === true && xb.armorPenetration === 4 && xb.attackMode === 'extended', '弩手/骑士/穿透字段丢失：' + JSON.stringify({ s: xb.crossbowmanState, p: xb.crossbowmanSpacePressedThisTurn, pen: xb.armorPenetration, mode: xb.attackMode }));
    assert(xb.hasAttacked === true && xb.attackedShieldThisTurn === true && xb.shieldBroken === true, '攻击/破盾标记丢失');
    assert(mage && mage.mageCurrentCooldown === 1 && mage.lastCombatRound === 3, '法师冷却丢失：' + (mage && mage.mageCurrentCooldown));
    assert(healer && healer.healerCurrentCooldown === 2 && healer.lastCombatRound === 2, '治疗师冷却丢失：' + (healer && healer.healerCurrentCooldown));
    assert(xb.shield && xb.shield.health === 9 && xb.shield.maxHealth === 16 && xb.shield.armor === 6 && xb.shield.durability === Infinity, '盾牌完整字段丢失：' + JSON.stringify(xb.shield));
    assert(xb.statuses instanceof Map && xb.statuses.size === 0, '空 statuses 读档后复活了默认状态：' + JSON.stringify(Array.from(xb.statuses.keys())));
    assert(axe.statuses instanceof Map && axe.statuses.size === 1 && axe.statuses.get('poisoned').value === 2, '非空状态值丢失：' + JSON.stringify(Array.from(axe.statuses.entries())));
    assert(back.bases[1].maxLevel === 2 && back.bases[1].isUpgrading === true && back.bases[1].upgradeTurnsRemaining === 2 && back.bases[1].unitLimit === 64 && back.bases[1].trainingCampBonus === 2 && back.bases[1].maxHealth === 160, '基地新字段丢失：' + JSON.stringify(back.bases[1]));
    assert(back.runtime && back.runtime.fullRoundCounter === 5 && back.runtime.playerTurnsInCurrentFullRound[0] === 1 && back.runtime.scrollingMap === true && back.runtime.movement.moveDistance.p_axe === 3 && back.runtime.managers.knight.moveDirections[0][0] === 'p_axe', 'runtime 往返丢失：' + JSON.stringify(back.runtime).slice(0, 200));
    return 'AP0/冷却/装填/模式/盾/空状态/基地/运行态 全保留';
});

check('旧档兼容：缺字段/缺 runtime 旧基地推断；v2.0/base64 解码；非法紧凑档与地图类型校验', () => {
    const SaveCodec = g('SaveCodec');
    // 旧 base（只有 h/l）→ 按等级推断真实字段
    const oldCompact = { _v: '3.0', type: 'game_save', w: 4, h: 4, g: 'd16', n: '旧档', b: { 1: { h: 160, l: 2 }, 2: { h: 128, l: 1 } } };
    assert(SaveCodec.validate(oldCompact, 'game_save'), '旧紧凑档应校验通过');
    const old = SaveCodec.fromCompact(JSON.parse(JSON.stringify(oldCompact)));
    assert(old.playerStats[1].actionPoints === 8 && old.playerStats[2].actionPoints === 0, '旧档缺 AP 默认应为 P1=8/P2=0');
    assert(old.runtime === null && old.bases[1].maxLevel === 2 && old.bases[1].unitLimit === 64 && old.bases[1].trainingCampBonus === 2 && old.bases[1].actionPointBonus === 4, '旧基地推断不对：' + JSON.stringify(old.bases[1]));
    assert(old.bases[1].maxHealth === 160 && old.bases[2].maxHealth === 128, '旧基地 maxHealth 推断不对');
    // 截断/空/类型错误
    assert(!SaveCodec.validate({ _v: '3.0', type: 'game_save', w: 4, h: 4, g: 'd' }, 'game_save'), '截断网格不应通过校验');
    assert(!SaveCodec.validate({ _v: '3.0' }, 'game_save'), '空 v3 不应通过校验');
    assert(!SaveCodec.validate({ _v: '3.0', type: 'map_editor_save', w: 4, h: 4, g: 'd16' }, 'game_save'), '地图档不应按游戏档通过');
    assert(SaveCodec.validate({ _v: '3.0', type: 'map_editor_save', w: 4, h: 4, g: 'd16' }, 'map_editor_save'), '地图档按地图应通过');
    let threw = false;
    try { SaveCodec.decode(JSON.stringify({ _v: '3.0', type: 'game_save', w: 4, h: 4, g: 'd' }), 'latest'); } catch (_) { threw = true; }
    assert(threw, 'decode 截断档应抛错');
    const mapDecoded = SaveCodec.decode(JSON.stringify({ _v: '3.0', type: 'map_editor_save', w: 4, h: 4, g: 'd16', n: 'm' }), 'latest');
    assert(mapDecoded && mapDecoded.type === 'map_editor_save' && mapDecoded.cells.length === 4, '地图紧凑档解码失败');
    // v2.0：RLE v2 段（字符=重复次数 + 地形数字）
    const v2 = { _v: '2.0', type: 'game_save', w: 4, h: 1, g: 'a3a3a3a3', n: 'v2档' };
    assert(SaveCodec.validate(v2, 'game_save'), 'v2.0 紧凑档校验失败');
    const v2d = SaveCodec.decode(JSON.stringify(v2), 'latest');
    assert(v2d.gridSizeX === 4 && v2d.grid[0][0].terrainType === 'plains' && v2d.grid[0][3].height === 0, 'v2 格网解码不对');
    // base64（v3 与 v2）
    const b64 = Buffer.from(JSON.stringify({ _v: '3.0', type: 'game_save', w: 4, h: 4, g: 'd16', n: 'b64档' }), 'utf8').toString('base64');
    const fromB64 = SaveCodec.decode(b64, 'base64');
    assert(fromB64.name === 'b64档' && fromB64.gridSizeX === 4, 'base64 v3 解码失败');
    const b64v2 = Buffer.from(JSON.stringify(v2), 'utf8').toString('base64');
    const fromB64v2 = SaveCodec.decode(b64v2, 'base64');
    assert(fromB64v2.gridSizeX === 4 && fromB64v2.grid[0].length === 4, 'base64 v2 解码失败');
    return '旧基地推断/旧档默认/截断拒绝/类型校验/v2/base64 全部正确';
});

check('深状态字段逐项：恢复运行态（真实 SaveManager.applySaveData 的 runtime 回填）', () => {
    const SaveCodec = g('SaveCodec');
    const SaveManager = g('SaveManager');
    const src = makeSaveGame(sandbox);
    // 直接设置 runtime 产出的保存对象并回填
    const full = new SaveManager(src).createSaveData('runtime');
    full.runtime = {
        fullRoundCounter: 4, playerTurnsInCurrentFullRound: [1], hasDrawnCard: true, chargeForwardActive: true, scrollingMap: false,
        baseActionPoints: { 1: 6, 2: 4 }, lastPlayer: 1,
        attackedUnits: ['k1', 'p1'], strongCivilianAttackRecords: [], damageRecords: [], formationGroups: [], attackRecords: [],
        mageHexagramTurnCount: { 1: 2 }, movement: { moveDistance: { k1: 3 }, lastPhaseMoveDistance: { k1: 2 }, enteredWaterThisTurn: ['k1'], startedTurnInWater: ['k1'], synchronizedUnitsMovedThisTurn: [2] },
        attack: { attackRecords: ['1-k1-1,1'], targetDamageThisTurn: [['1-1-1', 6]] }, managers: {}
    };
    full.playerStats[1].actionPoints = 0; full.playerStats[1].restAndRecoverTurns = 3;
    const target = makeSaveGame(sandbox);
    target.attackManager = { _attackRecords: new Set(), _targetDamageThisTurn: new Map() };
    target.movementManager.enteredWaterThisTurn = new Set(); target.movementManager.startedTurnInWater = new Set(); target.movementManager.synchronizedUnitsMovedThisTurn = new Set();
    target.movementManager.moveDistance = {}; target.movementManager.lastPhaseMoveDistance = {};
    target.playerManager.attackedUnits = new Set(); target.playerManager.strongCivilianAttackRecords = new Map(); target.playerManager.damageRecords = new Map(); target.playerManager.formationGroups = new Map(); target.playerManager.attackRecords = new Map();
    target.playerManager.players[1].restAndRecoverTurns = 9;
    const back = SaveCodec.fromCompact(JSON.parse(JSON.stringify(SaveCodec.toCompact(full))));
    new SaveManager(target).applySaveData(back);
    assert(target.playerManager.players[1].actionPoints === 0, 'AP=0 读档后变成 ' + target.playerManager.players[1].actionPoints);
    assert(target.playerManager.players[1].restAndRecoverTurns === 3, '休养生息未回填：' + target.playerManager.players[1].restAndRecoverTurns);
    assert(target.fullRoundCounter === 4 && target.playerTurnsInCurrentFullRound.has(1), '整轮状态未回填');
    assert(target.chargeForwardActive === true && target.hasDrawnCard === true && target.cardManager.hasDrawnCard === true, '持续状态/抽卡标记未回填');
    assert(target.movementManager.moveDistance.k1 === 3 && target.movementManager.enteredWaterThisTurn.has('k1') && target.movementManager.synchronizedUnitsMovedThisTurn.has(2), '移动运行态未回填');
    assert(target.attackManager._attackRecords.has('1-k1-1,1') && target.attackManager._targetDamageThisTurn.get('1-1-1') === 6, '攻击运行态未回填');
    assert(target.playerManager.attackedUnits.has('p1') && target.playerManager.strongCivilianAttackRecords.size === 0, '玩家运行态未回填');
    assert(target.baseActionPoints && target.baseActionPoints[1] === 6 && target.turnManager.mageHexagramTurnCount[1] === 2, '快速行动/六芒星计数未回填');
    return 'runtime/AP0/休养/整轮/移动/攻击/抽卡 全部回填';
});

const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '─'.repeat(46));
console.log('存档/读档测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
