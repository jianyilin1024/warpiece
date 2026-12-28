/**
 * 管理器配置文件
 * 定义游戏主类所需的属性、管理器列表和游戏配置常量
 */

/**
 * 游戏配置常量
 * 定义游戏的核心数值参数
 */
// 优先从 data/data_loader.js 加载的 JSON 数据读取，fallback 到硬编码值
var GAME_CONFIG = window.GAME_CONFIG || {
    GAME: {
        ACTION_POINT_LIMIT: 10
    },
    
    GRID: {
        CELL_SIZE: 30,
        GAP: 1,
        WIDTH: 50,
        HEIGHT: 30
    },
    
    BASE: {
        CENTER_ROW: 15,
        PLAYER1_BASE_COL: 5,
        PLAYER2_BASE_COL: 45,
        SIZE: 5,
        DAMAGE: 1
    },
    
    TRAINING: {
        STRONGMAN_REQ: 4,
        KNIGHT_REQ: 6,
        CAVALRY_REQ: 5,
        SWIFT_CIVILIAN_STRONG: 2,
        SWIFT_CIVILIAN_KNIGHT: 5,
        THROWER_CIVILIAN: 2,
        SWIFT_CIVILIAN_STRONG_LV2: 3,
        KNIGHT_APPRENTICE_REQ: 2,
        CIVILIAN_REQ: 3,
        AXE_WARRIOR_REQ: 2,
        SWIFT_CIVILIAN_ARCHER: 2,
        THROWER_CIVILIAN_RANGE: 2,
        SPEARMAN_REQ: 2
    },
    
    BATTLE: {
        SHIELD_DAMAGE: 4,
        AXE_EXTRA_DAMAGE: 4
    },
    
    INITIAL: {
        PLAYER1_START_ROW: 10,
        PLAYER1_START_COL: 20,
        PLAYER2_START_ROW: 10,
        PLAYER2_START_COL: 30,
        INITIAL_UNITS_COUNT: 3
    },
    
    FORMATION: {
        HEXAGRAM_DAMAGE: 8,
        ARMOR_DESTROYER_DAMAGE: 24,
        THROWER_ATTACK_POWER: 6
    },
    
    ANIMATION: {
        DELAY_MS: 100,
        DEATH_DELAY: 500
    }
};

/**
 * 单位类型 → 管理器属性名 映射表
 * 所有模块统一引用此映射，避免重复定义导致的不同步
 * 民用单位（civilian/swift_civilian/strong_civilian/thrower_civilian）无专用管理器
 */
/**
 * 发射操作类型 — 用于 EventBus 的统一操作事件名
 */
const OPERATION_TYPES = {
    PIECE_DEATH: 'piece:death'
};

const UNIT_TYPE_TO_MANAGER = {
    'axe_warrior': 'axeWarriorManager',
    'armor_destroyer': 'armorDestroyerManager',
    'sword_warrior': 'swordWarriorManager',
    'spearman': 'spearmanManager',
    'strongman': 'strongmanManager',
    'shield_bearer': 'shieldBearerManager',
    'archer': 'archerManager',
    'crossbowman': 'crossbowmanManager',
    'cavalry': 'cavalryManager',
    'knight': 'knightManager',
    'knight_apprentice': 'knightApprenticeManager',
    'mage': 'mageManager',
    'healer': 'healerManager',
    'ballista': 'ballistaManager',
    'elephant_warrior': 'elephantWarriorManager'
};

const MANAGER_CONFIG = {
    gameProperties: {
        gridSizeX: () => GAME_CONFIG.GRID.WIDTH,
        gridSizeY: () => GAME_CONFIG.GRID.HEIGHT,
        actionPointLimit: () => GAME_CONFIG.GAME.ACTION_POINT_LIMIT,
        grid: () => [],
        pieces: () => [],
        deadPieces: () => [],
        selectedPiece: null,
        selectedBase: null,
        gameActive: true,
        pieceCounter: 0,
        attackBox: null,
        hasDrawnCard: false,
        scrollingMap: false,
        activeAnimations: () => new Map(),
        animationCounter: 0,
        fullRoundCounter: 0,
        playerTurnsInCurrentFullRound: () => new Set(),
        selectedPieces: [],
        justDidBoxSelection: false,
        chargeForwardActive: false,
        damageCalculator: () => DamageCalculator,
        gameMode: 'standard',
        isPreparationPhase: false,
        preparationPhasePlayer: 1,
        player1PreparationComplete: false,
        player2PreparationComplete: false
    },
    
    managers: [
        { name: 'nameManager', class: NameManager },
        { name: 'gridManager', class: GridManager },
        { name: 'playerManager', class: PlayerManager },
        { name: 'unitRegistry', class: UnitRegistry },
        { name: 'aiManager', class: AIManager },
        { name: 'aiMovementManager', class: AIMovementManager },
        { name: 'cardManager', class: CardManager },
        { name: 'publicEventManager', class: PublicEventManager },
        { name: 'mercenaryManager', class: MercenaryManager },
        { name: 'formationManager', class: FormationManager },
        { name: 'formationTurnManager', class: FormationTurnManager },
        { name: 'throwerManager', class: ThrowerManager },
        { name: 'healthBarController', class: HealthBarController },
        { name: 'directionArrowManager', class: DirectionArrowManager },
        { name: 'structureManager', class: StructureManager },
        { name: 'fortificationManager', class: FortificationManager },
        { name: 'persistentEffectManager', class: PersistentEffectManager },
        { name: 'formationEffectsManager', class: FormationEffectsManager },
        { name: 'trainingManager', class: TrainingManager },
        { name: 'movementManager', class: MovementManager },
        { name: 'mapWindowManager', class: MapWindowManager },
        { name: 'projectionManager', class: MapProjectionManager },
        { name: 'fogOfWarManager', class: FogOfWarManager },
        { name: 'axeWarriorManager', class: AxeWarriorManager },
        { name: 'armorDestroyerManager', class: ArmorDestroyerManager },
        { name: 'swordWarriorManager', class: SwordWarriorManager },
        { name: 'spearmanManager', class: SpearmanManager },
        { name: 'strongmanManager', class: StrongmanManager },
        { name: 'cavalryManager', class: CavalryManager },
        { name: 'knightManager', class: KnightManager },
        { name: 'knightApprenticeManager', class: KnightApprenticeManager },
        { name: 'mageManager', class: MageManager },
        { name: 'healerManager', class: HealerManager },
        { name: 'ballistaManager', class: BallistaManager },
        { name: 'elephantWarriorManager', class: ElephantWarriorManager },
        { name: 'shieldBearerManager', class: ShieldBearerManager },
        { name: 'archerManager', class: ArcherManager },
        { name: 'crossbowmanManager', class: CrossbowmanManager },
        { name: 'statusManager', class: StatusManager },
        { name: 'displayManager', class: DisplayManager },
        { name: 'debugManager', class: DebugManager },
        { name: 'gameInitManager', class: GameInitManager },
        { name: 'battleManager', class: BattleManager },
        { name: 'attackManager', class: AttackManager },
        { name: 'aimedAttackManager', class: AimedAttackManager },
        { name: 'turnManager', class: TurnManager },
        { name: 'selectionManager', class: SelectionManager },
        { name: 'overlayManager', class: OverlayManager },
        { name: 'actionManager', class: ActionManager },
        { name: 'buildingManager', class: BuildingManager },
        { name: 'saveManager', class: SaveManager },
        { name: 'aiDeploymentManager', class: AIDeploymentManager },
        { name: 'deadUnitBoard', class: DeadUnitBoard }
    ],
    
    lateInitManagers: [
        'keyboardHandler',
        'mouseHandler'
    ]
};

window.MANAGER_CONFIG = MANAGER_CONFIG;
window.GAME_CONFIG = GAME_CONFIG;
window.UNIT_TYPE_TO_MANAGER = UNIT_TYPE_TO_MANAGER;
