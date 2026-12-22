#!/usr/bin/env node
/**
 * ai_bridge_test.js — AI 桥接采集端（game.js `_collectAIBridgeState`）与执行端回归（2026-12-21）
 *
 * 覆盖：
 *  - 非正方形地图：grid_width/grid_height 与 grid_data[row][col]{terrainType,height} 完整；
 *  - 多格单位（同一对象占多格）按单位 ID 去重，只上报一次并带 occupied_cells；
 *  - has_attacked：hasAttacked / playerManager.attackedUnits / aiAttackedUnits / 兵种标记 / 冷却；
 *  - 战争迷雾：AI 视野外敌军不进入桥接 payload（己方始终可见）；
 *  - 回合执行端源码包含 ROTATE/HEAL/MODE/SHIELD/UPGRADE 分支（真实浏览器执行另由 E2E 覆盖）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const H = require('./headless_smoke.js');

let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
function eq(actual, expected, msg) { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${msg || '不相等'}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`); }

(async () => {
    const { sandbox } = H.boot();
    const WarPieceGame = H.globalValue(sandbox, 'WarPieceGame');
    assert(WarPieceGame && WarPieceGame.prototype && typeof WarPieceGame.prototype._collectAIBridgeState === 'function', 'WarPieceGame._collectAIBridgeState 不存在');

    function makeCollector(opts) {
        const g = Object.create(WarPieceGame.prototype);
        const w = opts.w || 10, h = opts.h || 6;
        g.gridSizeX = w; g.gridSizeY = h;
        g.isPreparationPhase = false;
        g.grid = Array.from({ length: h }, () => new Array(w).fill(null));
        g.cellData = Array.from({ length: h }, () => Array.from({ length: w }, () => ({ terrainType: 'plains', height: 0, states: [] })));
        g.cellData[1][1] = { terrainType: 'water', height: -2, states: [] };
        g.cellData[2][3] = { terrainType: 'mountain', height: 2, states: [] };
        g.cellData[4][5] = { terrainType: 'plains', height: 1, states: [] };
        g.gridManager = { getCellData: (r, c) => g.cellData[r] && g.cellData[r][c] };
        g.playerManager = {
            currentPlayerId: 1,
            players: { 1: { units: [] }, 2: { units: [] } },
            attackedUnits: new Set(opts.attackedUnits || []),
            hasUnitAttacked(id) { return this.attackedUnits.has(id); },
            getActionPoints(p) { return p === 1 ? 6 : 2.5; },
            getGold(p) { return p === 1 ? 150 : 20; }
        };
        g.movementManager = {
            getPieceMoves: id => (opts.moves && opts.moves[id]) || 0,
            getActionPointCost: u => (opts.apCost && opts.apCost[u.id]) || 1
        };
        g.turnManager = { roundNumber: 3 };
        g.aiAttackedUnits = new Set(opts.aiAttackedUnits || []);
        g.fogOfWarManager = opts.fogGrid ? {
            fogEnabled: true,
            computeFogGridFor: pid => opts.fogGrid
        } : { fogEnabled: false };
        g.structureManager = {
            getBase: p => ({ level: p === 1 ? 1 : 2, maxLevel: 2 }),
        };
        g._recordAction = () => {};
        return g;
    }

    function mkUnit(id, type, player, row, col, extra) {
        return Object.assign({
            id, uid: id, type, player, row, col, health: 8, maxHealth: 10, attackPower: 8,
            moveSpeed: 3, attackRange: 1, armor: { value: 6, durability: 10 }, armorPenetration: 2,
            direction: player === 1 ? 'right' : 'left', height: 0, movesThisTurn: 0, hasAttacked: false,
            shieldMode: 'raised', cavalryMode: 'melee', occupiedCells: [{ row, col }], isDead: false,
            statuses: new Map()
        }, extra || {});
    }

    await check('地形/宽高完整传入 + 单位去重 + 已攻击/隐藏敌军过滤', () => {
        const g = makeCollector({ w: 10, h: 6 });
        const multi = mkUnit('multi', 'ballista', 1, 2, 2, { occupiedCells: [{ row: 2, col: 2 }, { row: 2, col: 3 }], height: 0 });
        const attacked1 = mkUnit('att1', 'archer', 1, 3, 2, {});
        const attacked2 = mkUnit('att2', 'axe_warrior', 1, 3, 3, {});
        const tested = mkUnit('test1', 'axe_warrior', 1, 4, 2, { attackedShieldThisTurn: true, movesThisTurn: 2 });
        const shieldErect = mkUnit('sh1', 'shield_bearer', 1, 4, 4, { shieldMode: 'erected' });
        const hiddenEnemy = mkUnit('eHidden', 'archer', 2, 3, 7, {});
        const visibleEnemy = mkUnit('eSeen', 'archer', 2, 4, 7, {});
        g.grid[2][2] = multi; g.grid[2][3] = multi; // 同一对象占两格
        g.grid[3][2] = attacked1; g.grid[3][3] = attacked2; g.grid[4][2] = tested;
        g.grid[4][4] = shieldErect; g.grid[3][7] = hiddenEnemy; g.grid[4][7] = visibleEnemy;
        // 无 unitRegistry → 走 grid 遍历回退，必须按 ID 去重
        g.playerManager.attackedUnits = new Set(['att1']);
        g.aiAttackedUnits = new Set(['att2']);
        // 视野：eHidden 所在格 (3,7) 不可见；eSeen 所在格 (4,7) 可见
        const fog = new Array(10 * 6).fill(1);
        fog[3 * 10 + 7] = 0;
        g.fogOfWarManager = { fogEnabled: true, computeFogGridFor: () => fog };
        return g._collectAIBridgeState(1).then(p => {
            eq([p.grid_width, p.grid_height], [10, 6], '宽高');
            eq(p.grid_data.length, 6, 'grid_data rows');
            eq(p.grid_data[0].length, 10, 'grid_data cols');
            eq(p.grid_data[1][1], { terrainType: 'water', height: -2 }, 'water地形');
            eq(p.grid_data[2][3], { terrainType: 'mountain', height: 2 }, 'mountain地形');
            eq(p.grid_data[4][5], { terrainType: 'plains', height: 1 }, 'height地形');
            eq(p.player_id, 1, 'player_id');
            eq(p.fog_limited, true, 'fog_limited（迷雾下敌军只是可见集合，不能据此判胜）');
            eq([p.action_points_p1, p.action_points_p2], [6, 2.5], 'AP');
            const ids = p.units.map(u => u.uid);
            assert(ids.filter(x => x === 'multi').length === 1, '多格单位重复上报: ' + JSON.stringify(ids));
            assert(!ids.includes('eHidden'), '视野外敌军泄漏进 payload');
            assert(ids.includes('eSeen'), '可见敌军缺失');
            const byId = Object.fromEntries(p.units.map(u => [u.uid, u]));
            assert(byId.multi.occupied_cells.length === 2, 'occupied_cells 未保留');
            assert(byId.att1.has_attacked === true, 'attackedUnits 未映射为 has_attacked');
            assert(byId.att2.has_attacked === true, 'aiAttackedUnits 未映射为 has_attacked');
            assert(byId.test1.has_attacked === true, 'attackedShieldThisTurn 未映射');
            assert(byId.test1.attacked_shield_this_turn === true, 'attacked_shield_this_turn');
            assert(byId.att1.moves_this_turn === 0, 'moves_this_turn');
            assert(byId.multi.first_move_ap_cost === 1, 'first_move_ap_cost');
            assert(byId.multi.armor_value === 6 && byId.multi.armor_durability === 10, 'armor 字段');
            assert(byId.sh1.shield_mode === 'erected', 'shield_mode');
            return `${p.units.length} units, 无重复/无泄漏`;
        });
    });

    await check('unitRegistry 优先收集（不依赖 grid 占位）', () => {
        const g = makeCollector({ w: 8, h: 6 });
        const a = mkUnit('uA', 'archer', 1, 2, 2, {});
        const b = mkUnit('uB', 'axe_warrior', 2, 4, 4, {});
        g.grid[2][2] = a; g.grid[4][4] = b;
        g.unitRegistry = { getAll: () => [a, b, a] }; // 故意重复
        g.fogOfWarManager = { fogEnabled: false };
        return g._collectAIBridgeState(1).then(p => {
            eq(p.units.map(u => u.uid).sort(), ['uA', 'uB'], 'registry 去重');
            assert(p.grid_data[0].length === 8 && p.grid_data.length === 6, '地图尺寸');
        });
    });

    await check('执行端支持 ROTATE/HEAL/MODE/SHIELD/UPGRADE 且保留原有动作', () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'managers', 'turn_manager.js'), 'utf8');
        for (const t of ['MOVE', 'ATTACK', 'DEPLOY', 'ROTATE', 'HEAL', 'MODE', 'SHIELD', 'UPGRADE']) {
            assert(src.includes(`action_type === '${t}'`) || src.includes(`action_type === '${t}'`), `缺少 ${t} 执行分支`);
        }
        assert(src.includes('changeDirection('), 'ROTATE 未使用 movementManager.changeDirection（会绕过 AP/步数）');
        assert(src.includes('healerManager.executeAttack('), 'HEAL 未走 healerManager.executeAttack');
        assert(src.includes('toggleCavalryMode(') && src.includes('toggleShieldMode('), 'MODE/SHIELD 未走真实管理器');
        // 不应再用通用伤害兜底已注册专属管理器的兵种
        assert(src.includes('dedicatedAttackTypes.has(piece.type)'), '专属兵种兜底守卫缺失');
    });

    await check('JS 桥接采集的 payload 可被 Python ai_bridge 解析并返回合法动作（跨语言 smoke）', async () => {
        const { spawnSync } = require('child_process');
        const g = makeCollector({ w: 12, h: 8 });
        const own = mkUnit('own1', 'archer', 1, 3, 4, { health: 6, maxHealth: 6, attackPower: 6, moveSpeed: 2, attackRange: 12, armor: { value: 0, durability: 0 } });
        const enemy = mkUnit('enemy1', 'archer', 2, 3, 10, { health: 6, maxHealth: 6, attackPower: 6, moveSpeed: 2, attackRange: 12, armor: { value: 0, durability: 0 } });
        g.grid[3][4] = own; g.grid[3][10] = enemy;
        g.unitRegistry = { getAll: () => [own, enemy] };
        g.fogOfWarManager = { fogEnabled: false };
        return g._collectAIBridgeState(1).then(p => {
            p.ai_strategy = 'tactical';
            p.ai_time_budget_ms = 80;
            if (process.env.DEBUG_AI) fs.writeFileSync(path.join(__dirname, '..', '.out', 'qa', 'bridge_payload_debug.json'), JSON.stringify(p, null, 1));
            const py = process.platform === 'win32' ? 'python' : 'python3';
            const res = spawnSync(py, [path.join(__dirname, '..', 'ai_bridge.py')], {
                input: JSON.stringify(p), encoding: 'utf8', timeout: 15000,
                env: Object.assign({}, process.env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' })
            });
            assert(res.status === 0, `ai_bridge 退出码 ${res.status}: ${res.stderr || ''}`);
            const out = JSON.parse((res.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop());
            assert(['ATTACK', 'MOVE', 'ROTATE', 'END_TURN', 'HEAL', 'MODE', 'SHIELD', 'UPGRADE'].includes(out.action_type), '未知动作 ' + JSON.stringify(out));
            assert(out.action_type === 'ATTACK' && out.target_row === 3 && out.target_col === 10, '应识别 12x8 场景中弓手可直射敌人: ' + JSON.stringify(out));
        });
    });

    console.log(`\nAI bridge JS tests: ${passed}/${passed + failed} passed`);
    if (failed) process.exit(1);
})();
