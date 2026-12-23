/**
 * data_loader.js — 配置数据加载器
 *
 * 在 <head> 中同步执行，在所有其他 JS 之前加载 JSON 配置文件。
 * 数据写入 window 全局变量，后续脚本直接引用。
 * 如果 JSON 加载失败，保留各 JS 文件内硬编码的 fallback 值。
 */
(function () {
    'use strict';

    function loadJSON(url) {
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', url, false);  // 同步
            xhr.overrideMimeType('application/json');
            xhr.send(null);
            if (xhr.status >= 200 && xhr.status < 300) {
                return JSON.parse(xhr.responseText);
            }
            console.warn('[DataLoader] ' + url + ' 加载失败 (HTTP ' + xhr.status + ')，使用默认值');
        } catch (e) {
            console.warn('[DataLoader] ' + url + ' 同步加载失败:', e.message);
        }
        return null;
    }

    // ─── 单位数据 ───
    var units = loadJSON('data/units.json');
    if (units) {
        window.UNIT_DATA = {};
        for (var id in units) {
            if (id === '_comment') continue;
            var u = units[id];
            window.UNIT_DATA[id] = {
                name: u.name,
                damage: u.damage,
                armor: u.armor || 0,
                penetration: u.penetration || 0,
                basePrice: u.basePrice
            };
        }
        // 也从 JSON 构建 GAME_CONFIG.UNITS 段（攻击/血量/移速/射程）
        window._UNITS_HP = {};
        window._UNITS_SPEED = {};
        window._UNITS_RANGE = {};
        window._UNITS_ATTACK = {};
        for (var id in units) {
            if (id === '_comment') continue;
            var u = units[id];
            var key = id.toUpperCase().replace(/-/g, '_');
            window._UNITS_ATTACK[key] = u.damage;
            window._UNITS_HP[key] = u.hp;
            window._UNITS_SPEED[key] = u.speed;
            window._UNITS_RANGE[key] = u.range;
        }
        window._UNITS_PROPERTIES = {};
        for (var id in units) {
            if (id === '_comment') continue;
            if (units[id].properties) {
                window._UNITS_PROPERTIES[id] = units[id].properties;
            }
        }
        console.log('[DataLoader] units.json 已加载 (' + Object.keys(units).length + ' 个单位)');
    }

    // ─── 游戏全局配置 ───
    var cfg = loadJSON('data/game_config.json');
    if (cfg) {
        window.GAME_CONFIG = {
            GAME: { ACTION_POINT_LIMIT: cfg.game.actionPointLimit },
            GRID: {
                CELL_SIZE: cfg.grid.cellSize,
                GAP: cfg.grid.gap,
                WIDTH: cfg.grid.width,
                HEIGHT: cfg.grid.height
            },
            BASE: {
                CENTER_ROW: cfg.base.centerRow,
                PLAYER1_BASE_COL: cfg.base.player1BaseCol,
                PLAYER2_BASE_COL: cfg.base.player2BaseCol,
                SIZE: cfg.base.size,
                DAMAGE: cfg.base.damage
            },
            TRAINING: cfg.training,
            // data/game_config.json 使用小写 shieldDamage/axeExtraDamage；旧代码直接透传后，
            // AttackManager 读取大写 SHIELD_DAMAGE 得到 undefined → 斧兵打盾 damage 变 NaN
            // （在线实测 b93d：盾生命值 NaN、破盾失效）。同时保留原字段以兼容其他读取方。
            BATTLE: Object.assign({}, cfg.battle, {
                SHIELD_DAMAGE: cfg.battle.shieldDamage != null ? cfg.battle.shieldDamage : (cfg.battle.SHIELD_DAMAGE != null ? cfg.battle.SHIELD_DAMAGE : 4),
                AXE_EXTRA_DAMAGE: cfg.battle.axeExtraDamage != null ? cfg.battle.axeExtraDamage : (cfg.battle.AXE_EXTRA_DAMAGE != null ? cfg.battle.AXE_EXTRA_DAMAGE : 4)
            }),
            INITIAL: cfg.initial,
            ANIMATION: cfg.animation,
            UNITS: {
                BASE_ATTACK: window._UNITS_ATTACK || {},
                BASE_HEALTH: window._UNITS_HP || {},
                MOVE_SPEED: window._UNITS_SPEED || {},
                ATTACK_RANGE: window._UNITS_RANGE || {}
            },
            FORMATION: {
                HEXAGRAM_DAMAGE: cfg.formation.hexagramDamage,
                ARMOR_DESTROYER_DAMAGE: cfg.formation.armorDestroyerDamage,
                THROWER_ATTACK_POWER: cfg.formation.throwerAttackPower
            }
        };
        window._GAME_CONFIG_RAW = cfg;  // 保留原始结构供未来使用
        console.log('[DataLoader] game_config.json 已加载');
    }

    // ─── 阵型定义 ───
    var fm = loadJSON('data/formations.json');
    if (fm) {
        // 从 JSON offset 数据重建 getPositions 函数
        var result = {};
        for (var key in fm) {
            if (key === '_comment') continue;
            var def = fm[key];
            result[key] = {
                id: def.id,
                units: def.units,
                cost: def.cost,
                line: def.line,
                minCount: def.minCount,
                variantCount: def.variants.length,
                getPositions: (function (variants) {
                    return function (ar, ac, v) {
                        if (v < 0 || v >= variants.length) return [];
                        return variants[v].map(function (offset) {
                            return { r: ar + offset.dr, c: ac + offset.dc, u: null };
                        });
                    };
                })(def.variants)
            };
        }
        window.AI_FORMATIONS = result;
        console.log('[DataLoader] formations.json 已加载 (' + Object.keys(result).length + ' 个阵型)');
    }

    // ─── 建筑/部署面板 ───
    var bld = loadJSON('data/buildings.json');
    if (bld) {
        window._BUILDINGS_DEPLOYMENT_UNITS = bld.deploymentUnits;
        window._BUILDINGS_AVAILABLE = bld.availableBuildings;
        console.log('[DataLoader] buildings.json 已加载 (' + bld.deploymentUnits.length + ' 个部署单位)');
    }

    console.log('[DataLoader] 全部配置加载完成');
})();
