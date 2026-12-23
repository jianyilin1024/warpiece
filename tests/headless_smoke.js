/**
 * headless_smoke.js — 主游戏（index.html 体系）无头冒烟测试
 *
 * 主游戏没有任何自动化测试。本脚本用最小 DOM stub 在 Node 里按 index.html 的
 * <script src> 顺序加载全部脚本，然后：
 *   1. 断言所有类都已定义（加载期无异常）
 *   2. 用 MANAGER_CONFIG 逐个实例化管理器（构造期无异常）
 *   3. SaveCodec 存档往返（单位字段不丢失）
 *   4. 单位数值表与 data/units.json 一致
 *
 * 用法： node tests/headless_smoke.js
 * 退出码：0 全通过，1 有失败
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;

function check(name, fn) {
    try {
        const detail = fn();
        passed++;
        console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
    } catch (e) {
        failed++;
        console.log(`  ❌ ${name} — ${e.message}`);
    }
}

/** 独立的计数器（其他无头测试文件复用同一套输出格式） */
function createChecker(label = '结果') {
    let ok = 0;
    let bad = 0;
    return {
        check(name, fn) {
            try {
                const detail = fn();
                ok++;
                console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
            } catch (e) {
                bad++;
                console.log(`  ❌ ${name} — ${e.message}`);
            }
        },
        summary() {
            console.log(`\n═══ ${label}: ${ok} 通过 / ${bad} 失败 ═══`);
            return bad;
        },
        get failed() { return bad; },
        get passed() { return ok; }
    };
}

/* ─── 最小 DOM stub ─── */
function makeElement(tag = 'div') {
    const el = {
        tagName: String(tag).toUpperCase(),
        id: '',
        className: '',
        style: {
            setProperty(k, v) { this[k] = v; },
            removeProperty(k) { delete this[k]; }
        },
        dataset: {},
        children: [],
        parentNode: null,
        textContent: '',
        innerHTML: '',
        src: '',
        classList: {
            _set: new Set(),
            add(...c) { c.forEach(x => this._set.add(x)); },
            remove(...c) { c.forEach(x => this._set.delete(x)); },
            contains(c) { return this._set.has(c); },
            toggle(c) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); }
        },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        insertBefore(child) { this.children.unshift(child); child.parentNode = this; return child; },
        removeChild(child) { this.children = this.children.filter(c => c !== child); child.parentNode = null; return child; },
        remove() { if (this.parentNode) this.parentNode.removeChild(this); },
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k]; },
        removeAttribute(k) { delete this[k]; },
        addEventListener() {},
        removeEventListener() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 30, height: 30, right: 30, bottom: 30 }; },
        getContext() { return makeContext2D(); },
        focus() {},
        click() {},
        contains() { return false; }
    };
    return el;
}

function makeContext2D() {
    const noop = () => {};
    return new Proxy({
        canvas: { width: 1, height: 1 },
        measureText: () => ({ width: 0 }),
        createImageData: () => ({ data: [] }),
        getImageData: () => ({ data: [] })
    }, {
        get(target, prop) {
            if (prop in target) return target[prop];
            return noop;
        },
        set(target, prop, value) { target[prop] = value; return true; }
    });
}

const storage = () => {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k),
        clear: () => m.clear(),
        get length() { return m.size; },
        key: i => Array.from(m.keys())[i] ?? null
    };
};

function createSandbox() {
    const documentStub = {
        _byId: new Map(),
        body: makeElement('body'),
        head: makeElement('head'),
        documentElement: makeElement('html'),
        getElementById(id) {
            if (!this._byId.has(id)) {
                const el = makeElement();
                el.id = id;
                this._byId.set(id, el);
            }
            return this._byId.get(id);
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        createElement: tag => makeElement(tag),
        createTextNode: text => ({ textContent: text }),
        contains: () => true,
        addEventListener() {},
        removeEventListener() {},
        createDocumentFragment: () => makeElement('fragment')
    };

    const windowStub = {
        location: { protocol: 'http:', host: '127.0.0.1:3000', search: '', href: 'http://127.0.0.1:3000/index.html' },
        addEventListener() {},
        removeEventListener() {},
        requestAnimationFrame: cb => setTimeout(cb, 0),
        cancelAnimationFrame: id => clearTimeout(id),
        getComputedStyle: () => ({ getPropertyValue: () => '0', transform: 'none' }),
        devicePixelRatio: 1,
        innerWidth: 1920,
        innerHeight: 1080,
        localStorage: storage(),
        sessionStorage: storage(),
        alert() {},
        confirm: () => true,
        prompt: () => '',
        fetch: () => Promise.reject(new Error('fetch disabled in smoke test'))
    };
    windowStub.window = windowStub;

    const sandbox = {
        console: {
            log() {},
            warn() {},
            error: (...a) => { sandbox.__errors.push(a.map(String).join(' ')); },
            info() {},
            debug() {}
        },
        __errors: [],
        window: windowStub,
        document: documentStub,
        location: windowStub.location,
        navigator: { userAgent: 'node-smoke' },
        localStorage: windowStub.localStorage,
        sessionStorage: windowStub.sessionStorage,
        requestAnimationFrame: windowStub.requestAnimationFrame,
        cancelAnimationFrame: windowStub.cancelAnimationFrame,
        getComputedStyle: windowStub.getComputedStyle,
        setTimeout, clearTimeout, setInterval, clearInterval,
        alert() {},
        confirm: () => true,
        prompt: () => '',
        fetch: windowStub.fetch,
        Image: class { },
        WebSocket: class { constructor() { this.readyState = 1; } send() {} close() {} },
        URLSearchParams,
        TextDecoder,
        TextEncoder,
        atob: s => Buffer.from(s, 'base64').toString('binary'),
        btoa: s => Buffer.from(s, 'binary').toString('base64'),
        performance: { now: () => Date.now() },
        XMLHttpRequest: class {
            open() { }
            send() { this.status = 404; }
            overrideMimeType() { }
        },
        JSON, Math, Date, Object, Array, Map, Set, Promise, Error, TypeError, ReferenceError,
        String, Number, Boolean, RegExp, isNaN, parseInt, parseFloat, Infinity, NaN, undefined
    };
    sandbox.globalThis = sandbox;
    return vm.createContext(sandbox);
}

/* ─── 从 index.html 读取脚本顺序 ─── */
function scriptList() {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    return [...html.matchAll(/<script src="([^"?]+)(?:\?[^"]*)?"/g)].map(m => m[1]);
}

/**
 * 新建一个装好全部游戏脚本的沙箱（无浏览器、无 Canvas、无渲染）。
 * 其他无头测试文件（如 headless_gameplay.js）复用它。
 * @returns {{sandbox:Object, scripts:string[], loaded:string[]}}
 */
function boot() {
    const sandbox = createSandbox();
    const scripts = scriptList();
    const loaded = [];
    for (const src of scripts) {
        const file = path.join(ROOT, src);
        if (!fs.existsSync(file)) throw new Error(`缺少文件 ${src}`);
        const code = fs.readFileSync(file, 'utf8');
        vm.runInContext(code, sandbox, { filename: src, displayErrors: true });
        loaded.push(src);
    }
    return { sandbox, scripts, loaded };
}

function main() {
    console.log('═══ 主游戏无头冒烟测试 ═══\n');

    const sandbox = createSandbox();
    const scripts = scriptList();
    const loaded = [];

    console.log('── 1. 加载 index.html 引用的脚本 ──');
    check(`共 ${scripts.length} 个脚本可全部加载`, () => {
        for (const src of scripts) {
            const file = path.join(ROOT, src);
            if (!fs.existsSync(file)) throw new Error(`缺少文件 ${src}`);
            const code = fs.readFileSync(file, 'utf8');
            try {
                vm.runInContext(code, sandbox, { filename: src, displayErrors: true });
                loaded.push(src);
            } catch (e) {
                throw new Error(`${src}: ${e.message}`);
            }
        }
        return `${loaded.length} loaded`;
    });

    console.log('\n── 2. 关键类均已定义 ──');
    const required = [
        'WarPieceGame', 'Unit', 'UnitManager', 'UnitRegistry', 'SaveCodec', 'BattleManager',
        'AttackManager', 'MovementManager', 'GridManager', 'TurnManager', 'PlayerManager',
        'StructureManager', 'FormationManager', 'CardManager', 'TrainingManager'
    ];
    for (const name of required) {
        check(`${name} 已定义`, () => {
            if (!isDefined(sandbox, name)) throw new Error('未定义');
        });
    }

    console.log('\n── 3. 管理器可实例化 ──');
    check('MANAGER_CONFIG 全部管理器构造成功', () => {
        const game = makeFakeGame(sandbox);
        const cfg = globalValue(sandbox, 'window.MANAGER_CONFIG');
        const errors = [];
        for (const entry of cfg.managers) {
            const Cls = globalValue(sandbox, entry.class.name);
            if (typeof Cls !== 'function') { errors.push(`${entry.name}: 类 ${entry.class.name} 不存在`); continue; }
            try { new Cls(game); } catch (e) { errors.push(`${entry.name}: ${e.message}`); }
        }
        if (errors.length) throw new Error(errors.slice(0, 5).join(' | '));
        return `${cfg.managers.length} managers`;
    });

    console.log('\n── 4. SaveCodec 存档往返 ──');
    check('单位字段在 encode→decode 后不丢失', () => {
        const Unit = globalValue(sandbox, 'Unit');
        const SaveCodec = globalValue(sandbox, 'SaveCodec');
        const u = new Unit(2, 7, 9, 'knight');
        u.id = 'unit_test_1';
        u.name = '测试骑士';
        u.health = 11;
        u.maxHealth = 16;
        u.direction = 'up';
        u.movesThisTurn = 1;
        u.armor = { value: 5, durability: 13 };
        u.statuses.set('burning', { type: 'burning', value: 2 });

        const data = {
            type: 'game_save', gridSizeX: 5, gridSizeY: 5, grid: [],
            pieces: [u],
            playerStats: {
                1: { actionPoints: 8, gold: 32, trainingPoints: 0 },
                2: { actionPoints: 3, gold: 40, trainingPoints: 1 }
            },
            bases: { 1: { health: 120, level: 1, centerRow: 2, centerCol: 2, armor: null } }
        };
        const round = SaveCodec.decode(SaveCodec.encode(data), 'latest');
        const p = round.pieces[0];
        const bad = [];
        if (p.id !== 'unit_test_1') bad.push(`id=${p.id}`);
        if (p.player !== 2) bad.push(`player=${p.player}`);
        if (p.row !== 7) bad.push(`row=${p.row}`);
        if (p.col !== 9) bad.push(`col=${p.col}`);
        if (p.type !== 'knight') bad.push(`type=${p.type}`);
        if (p.name !== '测试骑士') bad.push(`name=${p.name}`);
        if (p.health !== 11) bad.push(`health=${p.health}`);
        if (p.direction !== 'up') bad.push(`direction=${p.direction}`);
        if (!p.armor || p.armor.value !== 5) bad.push(`armor=${JSON.stringify(p.armor)}`);
        if (bad.length) throw new Error(bad.join(', '));
        return `${p.type} hp=${p.health} id=${p.id}`;
    });

    check('基地往返后 health 与 maxHealth 均为数字', () => {
        const SaveCodec = globalValue(sandbox, 'SaveCodec');
        const data = {
            type: 'game_save', gridSizeX: 5, gridSizeY: 5, grid: [], pieces: [],
            playerStats: { 1: {}, 2: {} },
            bases: { 1: { health: 120, level: 1, centerRow: 2, centerCol: 2, armor: null } }
        };
        const round = SaveCodec.decode(SaveCodec.encode(data), 'latest');
        const b = round.bases[1];
        if (!b) throw new Error('基地丢失');
        if (typeof b.health !== 'number') throw new Error('health 非数字');
        if (typeof b.maxHealth !== 'number') throw new Error(`maxHealth=${b.maxHealth}`);
        return `hp=${b.health}/${b.maxHealth}`;
    });

    console.log('\n── 5. 单位数值一致性（units.js vs data/units.json）──');
    check('units.js 的 HP/攻击/移速 与 units.json 一致', () => {
        const Unit = globalValue(sandbox, 'Unit');
        const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/units.json'), 'utf8'));
        const diffs = [];
        for (const [type, def] of Object.entries(json)) {
            if (type === '_comment') continue;
            const u = new Unit(1, 0, 0, type);
            if (u.maxHealth !== def.hp) diffs.push(`${type}: hp ${u.maxHealth}≠${def.hp}`);
            if (u.attackPower !== def.damage) diffs.push(`${type}: atk ${u.attackPower}≠${def.damage}`);
            if (u.moveSpeed !== def.speed) diffs.push(`${type}: spd ${u.moveSpeed}≠${def.speed}`);
        }
        if (diffs.length) throw new Error(diffs.slice(0, 6).join(' | ') + (diffs.length > 6 ? ` …共${diffs.length}处` : ''));
        return `${Object.keys(json).length - 1} 个单位一致`;
    });

    console.log('\n── 6. AttackManager 回合重置 ──');
    check('回合切换会调用 attackManager.resetTurnUsage()', () => {
        const TurnManager = globalValue(sandbox, 'TurnManager');
        const game = makeFakeGame(sandbox);
        let cleared = 0;
        game.attackManager = { resetTurnUsage() { cleared++; } };
        game.archerManager = { resetTurnUsage() { cleared++; } };
        game.knightManager = null;
        game.playerManager = { currentPlayerId: 1, attackedUnits: new Set() };
        const tm = new TurnManager(game);
        tm.resetAllManagersTurnUsage(1, 2);
        if (cleared !== 2) throw new Error(`只有 ${cleared}/2 个管理器被重置`);
        return 'attackManager + archerManager 已重置';
    });

    console.log('\n── 7. 存档往返（SaveManager → 紧凑格式 → 读档）──');
    check('createSaveData 不丢状态并完整还原（单位/基地/营地/营火/回合）', () => {
        const Unit = globalValue(sandbox, 'Unit');
        const SaveCodec = globalValue(sandbox, 'SaveCodec');
        const SaveManager = globalValue(sandbox, 'SaveManager');
        const source = makeSaveGame(sandbox);

        // 地形（首行水域，其余平原）
        source.gridManager.setGridData(Array.from({ length: 6 }, (_, r) =>
            Array.from({ length: 8 }, () => ({
                terrainType: r === 0 ? 'water' : 'plains',
                height: r === 0 ? -1 : 0,
                states: []
            }))
        ));

        // 单位：带护甲/状态/阵型的骑士、立盾盾兵、一个死亡单位
        const knight = new Unit(2, 2, 3, 'knight');
        knight.id = 'u1'; knight.name = '骑士甲';
        knight.health = 7; knight.maxHealth = 16;
        knight.armor = { value: 6, durability: 9 };
        knight.direction = 'up';
        knight.statuses.set('burning', { type: 'burning', value: 2 });
        knight.formations.set('f1', { cells: [[2, 3]] });
        source.unitRegistry.add(knight);
        source.grid[2][3] = knight;
        source.playerManager.players[2].units.push(knight);

        const shield = new Unit(1, 4, 1, 'shield_bearer');
        shield.id = 'u2'; shield.shieldMode = 'erected'; shield.shield = { health: 11 };
        source.unitRegistry.add(shield);
        source.grid[4][1] = shield;
        source.playerManager.players[1].units.push(shield);

        const dead = new Unit(1, 0, 0, 'civilian');
        dead.id = 'u3'; dead.isDead = true;

        // 结构
        source.structureManager.structures.base_1 = {
            id: 'base_1', type: 'base', player: 1, health: 60, maxHealth: 160, level: 2,
            centerRow: 3, centerCol: 1, armor: { value: 2, durability: 4 },
            actionPointBonus: 2, trainingPointBonus: 1, unitLimitBonus: 4
        };
        source.structureManager.structures.base_2 = {
            id: 'base_2', type: 'base', player: 2, health: 128, maxHealth: 128, level: 1,
            centerRow: 3, centerCol: 6, armor: null, actionPointBonus: 0, trainingPointBonus: 0, unitLimitBonus: 0
        };
        source.structureManager.trainingCamps.training_camp_1 = {
            id: 'training_camp_1', player: 1, centerRow: 1, centerCol: 2,
            startRow: 0, startCol: 1, endRow: 2, endCol: 3, health: 33, maxHealth: 40
        };
        source.structureManager.campfires.campfire_1 = {
            id: 'campfire_1', player: 2, row: 5, col: 6, health: 9, maxHealth: 12, visionRange: 7
        };

        // 回合/玩家/名字
        source.turnManager.roundNumber = 12;
        source.turnManager.isDaytime = false;
        source.turnManager.forcedNightUntilRound = 15;
        source.playerManager.players[1].gold = 77;
        source.playerManager.players[1].actionPoints = 5;
        source.playerManager.players[2].gold = 21;
        source.nameManager.usedNames = new Set(['名字A']);

        const manager = new SaveManager(source);
        const compact = SaveCodec.toCompact(manager.createSaveData('测试存档'));
        const json = JSON.stringify(compact);

        // 用一份全新的 game 读档
        const target = makeSaveGame(sandbox);
        new SaveManager(target).applySaveData(SaveCodec.decode(json, 'latest'));

        const problems = [];
        const knight2 = target.unitRegistry.getById('u1');
        if (!knight2) problems.push('骑士丢失');
        else {
            if (knight2.health !== 7) problems.push(`骑士血量=${knight2.health}`);
            if (knight2.maxHealth !== 16) problems.push(`骑士最大血量=${knight2.maxHealth}`);
            if (!knight2.statuses || knight2.statuses.size !== 1) problems.push(`状态丢失(${knight2.statuses && knight2.statuses.size})`);
            if (!knight2.armor || knight2.armor.durability !== 9) problems.push(`护甲=${JSON.stringify(knight2.armor)}`);
            if (knight2.direction !== 'up') problems.push(`朝向=${knight2.direction}`);
            if (target.grid[2][3] !== knight2) problems.push('读档后网格未指向该单位');
        }
        const shield2 = target.unitRegistry.getById('u2');
        if (!shield2) problems.push('盾兵丢失');
        else {
            if (!shield2.shield || shield2.shield.health !== 11) problems.push(`盾牌=${JSON.stringify(shield2.shield)}`);
            if (shield2.shieldMode !== 'erected') problems.push(`盾牌模式=${shield2.shieldMode}`);
        }
        if (target.unitRegistry.getById('u3')) problems.push('死亡单位混入存活注册表');
        if (target.unitRegistry.getCount() !== 2) problems.push(`存活单位数=${target.unitRegistry.getCount()}`);

        const b1 = target.structureManager.getBase(1);
        if (!b1) problems.push('基地1丢失');
        else {
            if (b1.health !== 60) problems.push(`基地血量=${b1.health}`);
            if (b1.maxHealth !== 160) problems.push(`基地最大血量=${b1.maxHealth}`);
            if (b1.level !== 2) problems.push(`基地等级=${b1.level}`);
            if (b1.actionPointBonus !== 2) problems.push(`基地行动点加成=${b1.actionPointBonus}`);
            if (b1.unitLimitBonus !== 4) problems.push(`基地上限加成=${b1.unitLimitBonus}`);
            if (b1.endRow !== b1.centerRow + 2) problems.push('基地范围未重建');
        }

        const camp = target.structureManager.trainingCamps.training_camp_1;
        if (!camp) problems.push('训练营丢失');
        else {
            if (camp.health !== 33) problems.push(`训练营血量=${camp.health}`);
            if (camp.startRow !== 0 || camp.endRow !== 2) problems.push('训练营范围未重建');
        }

        const fire = target.structureManager.campfires.campfire_1;
        if (!fire) problems.push('营火丢失');
        else {
            if (fire.health !== 9) problems.push(`营火血量=${fire.health}`);
            if (fire.maxHealth !== 12) problems.push(`营火最大血量=${fire.maxHealth}`);
            if (fire.row !== 5 || fire.col !== 6) problems.push('营火坐标错误');
        }

        if (target.turnManager.roundNumber !== 12) problems.push(`回合=${target.turnManager.roundNumber}`);
        if (target.turnManager.isDaytime !== false) problems.push('昼夜状态错误');
        if (target.turnManager.forcedNightUntilRound !== 15) problems.push('强制夜战回合丢失');
        if (target.playerManager.players[1].gold !== 77) problems.push(`金币=${target.playerManager.players[1].gold}`);
        if (target.playerManager.players[1].actionPoints !== 5) problems.push(`行动点=${target.playerManager.players[1].actionPoints}`);
        if (!target.nameManager.usedNames.has('名字A')) problems.push('已用名字丢失');
        if (target.gridSizeX !== 8 || target.gridSizeY !== 6) problems.push(`地图尺寸=${target.gridSizeX}×${target.gridSizeY}`);

        if (problems.length) throw new Error(problems.join('; '));

        // 二次读档：单位不能在玩家列表/注册表里翻倍（历史 bug）
        new SaveManager(target).applySaveData(SaveCodec.decode(json, 'latest'));
        if (target.unitRegistry.getCount() !== 2) throw new Error(`二次读档后存活单位=${target.unitRegistry.getCount()}`);
        if (target.playerManager.players[1].units.length !== 1) {
            throw new Error(`二次读档后 P1 单位列表=${target.playerManager.players[1].units.length}`);
        }

        return '2 单位 / 2 基地 / 1 营地 / 1 营火 / 回合状态全部还原（二次读档不翻倍）';
    });

    check('SaveCodec.validate 同时接受紧凑格式与展开格式', () => {
        const SaveCodec = globalValue(sandbox, 'SaveCodec');
        const compact = { _v: '3.0', type: 'game_save', w: 5, h: 5, g: 'd25' };
        const expanded = SaveCodec.fromCompact(compact);
        if (!SaveCodec.validate(compact)) throw new Error('紧凑格式被判无效');
        if (!SaveCodec.validate(expanded)) throw new Error('展开格式被判无效（loadFromFile 会永远报「无效的存档文件类型」）');
        try { SaveCodec.decode('{"_v":"3.0","type":"game_save","w":2,"h":2,"g":"d4"}', 'base64'); }
        catch (e) { throw new Error('JSON 文本按 base64 解码时未被自动纠正: ' + e.message); }
        return '两种格式均通过';
    });

    console.log('\n── 8. 兵种管理器（指示器 / 空格攻击 / 动画基类）──');
    check('方向工具支持中文与斜向', () => {
        const UnitManager = globalValue(sandbox, 'UnitManager');
        const mgr = new UnitManager(makeFakeGame(sandbox));
        const cases = [
            ['up', -1, 0], ['下', 1, 0], ['left', 0, -1], ['右', 0, 1],
            ['up-left', -1, -1], ['down-right', 1, 1]
        ];
        for (const [dir, row, col] of cases) {
            const offset = mgr.getDirectionOffset(dir);
            if (offset.row !== row || offset.col !== col) throw new Error(`${dir} → ${JSON.stringify(offset)}`);
        }
        if (mgr.getOppositeDirection('right') !== 'left') throw new Error('反向错误');
        if (mgr.getRightDirection('up') !== 'right') throw new Error('右转错误');
        if (mgr.getPerpendicularOffsets('right').length !== 2) throw new Error('垂直偏移错误');
        if (mgr.getDirectionRotation('down') !== 90) throw new Error('旋转角度错误');
        return '6 个方向 + 反向/转向/垂直/角度';
    });

    check('弓箭手指示器：只画到首个目标，且不误清其他兵种的指示器', () => {
        const ArcherManager = globalValue(sandbox, 'ArcherManager');
        const CrossbowmanManager = globalValue(sandbox, 'CrossbowmanManager');
        const Unit = globalValue(sandbox, 'Unit');
        const game = makeUnitGame(sandbox);
        const archerMgr = new ArcherManager(game);
        const crossbowMgr = new CrossbowmanManager(game);

        const archer = new Unit(1, 2, 2, 'archer');
        archer.id = 'archer1'; archer.direction = 'right';
        game.grid[2][2] = archer;
        const enemy = new Unit(2, 2, 5, 'civilian');
        enemy.id = 'enemy1';
        game.grid[2][5] = enemy;

        const created = archerMgr.showAttackIndicators(archer);
        if (created !== 3) throw new Error(`应画 3 格（2 空 + 1 敌），实际 ${created}`);
        if (archerMgr.attackIndicators.length !== 3) throw new Error('指示器数组与创建数不一致');
        const last = archerMgr.attackIndicators[2];
        if (last.dataset.row !== 2 || last.dataset.col !== 5) throw new Error('最后一个指示器不在敌人格');
        if (!String(last.style.border).includes('yellow')) throw new Error(`敌人格未高亮: ${last.style.border}`);

        // 弩手（未处于可发射状态）只清自己的，不能清掉弓箭手的
        crossbowMgr.clearAttackIndicators();
        if (archerMgr.attackIndicators.length !== 3) throw new Error('其他兵种清空时误清了弓箭手指示器');

        archerMgr.clearAttackIndicators();
        if (archerMgr.attackIndicators.length !== 0) throw new Error('自身清理失败');
        if (archerMgr.attackIndicators.some(el => el.parentNode)) throw new Error('指示器未从 DOM 移除');
        return '3 格 / 敌人格高亮 / 跨兵种隔离';
    });

    check('弓箭手 getAttackRange 与指示器一致（历史 bug：敌军格永远不高亮）', () => {
        const ArcherManager = globalValue(sandbox, 'ArcherManager');
        const Unit = globalValue(sandbox, 'Unit');
        const game = makeUnitGame(sandbox);
        const mgr = new ArcherManager(game);
        const archer = new Unit(1, 3, 1, 'archer');
        archer.id = 'a2'; archer.direction = 'down';
        game.grid[3][1] = archer;
        const enemy = new Unit(2, 6, 1, 'sword_warrior');
        enemy.id = 'e2';
        game.grid[6][1] = enemy;

        const range = mgr.getAttackRange(archer);
        if (range.length !== 1) throw new Error(`射程目标数=${range.length}`);
        if (range[0].piece !== enemy) throw new Error('射程目标不是敌人单位');
        const created = mgr.showAttackIndicators(archer);
        if (created !== 3) throw new Error(`指示器格数=${created}（应为 3：2 空 + 1 敌）`);
        return `range=${range.length} cells=${created}`;
    });

    check('空格攻击统一入口：命中最近目标 / 已用与归属拦截', () => {
        const ArcherManager = globalValue(sandbox, 'ArcherManager');
        const Unit = globalValue(sandbox, 'Unit');
        const game = makeUnitGame(sandbox);
        const mgr = new ArcherManager(game);
        const archer = new Unit(1, 1, 1, 'archer');
        archer.id = 'a3'; archer.direction = 'right';
        game.grid[1][1] = archer;
        const enemy = new Unit(2, 1, 3, 'civilian');
        enemy.id = 'e3';
        game.grid[1][3] = enemy;
        game.selectedPiece = { row: 1, col: 1 };

        let called = null;
        mgr.executeAttack = (piece, target) => { called = { piece, target }; };

        if (mgr.handleSpaceKey() !== true) throw new Error('空格攻击未触发');
        if (!called || called.target.piece !== enemy) throw new Error('未命中最近敌人');

        called = null;
        mgr.markUsed(archer);
        if (mgr.handleSpaceKey() !== false) throw new Error('已行动的单位仍可再次攻击');

        mgr.usedThisTurn.clear();
        game.playerManager.currentPlayerId = 2;
        if (mgr.handleSpaceKey() !== false) throw new Error('非当前玩家回合仍可攻击');

        game.playerManager.currentPlayerId = 1;
        game.selectedPiece = null;
        if (mgr.handleSpaceKey() !== false) throw new Error('未选中单位仍可攻击');
        return '触发 / 已用拦截 / 回合拦截 / 未选中拦截';
    });

    check('攻击动画：无配置时同步回调，帧动画配置可被基类读取', () => {
        const UnitManager = globalValue(sandbox, 'UnitManager');
        const ArcherManager = globalValue(sandbox, 'ArcherManager');
        const base = new UnitManager(makeFakeGame(sandbox));
        let fired = 0;
        base.playAttackAnimation({ row: 0, col: 0 }, () => fired++);
        if (fired !== 1) throw new Error('基类未同步回调');

        const archerFx = ArcherManager.ATTACK_FRAMES;
        if (!archerFx || !Array.isArray(archerFx.frames) || archerFx.frames.length !== 4) {
            throw new Error('弓箭手帧动画配置缺失');
        }
        const game = makeUnitGame(sandbox);
        const mgr = new ArcherManager(game);
        let done = 0;
        mgr.playFrameSequence({ row: 0, col: 0 }, archerFx, () => done++);  // 无 DOM 元素 → 立即回调
        if (done !== 1) throw new Error('无贴图元素时未兜底回调');
        return `frames=${archerFx.frames.length}`;
    });

    console.log('\n── 9. 读档不会重置基地/迷雾（历史 bug：读档后基地满血、迷雾重置）──');
    check('loadedFromSave 时 initializeGame 跳过新开局初始化', () => {
        const GameInitManager = globalValue(sandbox, 'GameInitManager');
        const game = makeFakeGame(sandbox);
        game.gridSizeX = 10;
        game.gridSizeY = 10;
        game.gameMode = 'standard';
        game.loadedFromSave = true;
        game.cardManager = { updateCardsDisplay() {} };
        game.projectionManager = null;
        game.fogOfWarManager = { initializeFog() { calls.fog++; } };
        game.onOperation = () => {};
        const calls = { base: 0, all: 0, fog: 0 };
        const init = new GameInitManager(game);
        // 用 spy 替换三个初始化步骤
        init.initializePlayerBase = () => calls.base++;
        init.initializeAll = () => calls.all++;
        init.initializeFogOfWar = () => calls.fog++;
        init.setupSliderBallListener = () => {};
        init.setupDebugManager = () => {};
        init.initializeActionManager = () => {};
        init.setupOperationListeners = () => {};
        init.setupDeathListener = () => {};
        init.delayedInitialization = () => {};
        game.renderGrid = () => {};

        init.initializeGame(true);
        if (calls.base || calls.all) {
            throw new Error(`读档仍执行了新开局初始化 base=${calls.base} all=${calls.all}`);
        }
        // 读档时如果雾层还没建（canvas 缺失），补建一次是期望行为：否则读档后视野系统整体失效
        if (calls.fog !== 1) {
            throw new Error(`读档时雾层缺失应补建一次，实际 fog=${calls.fog}`);
        }

        // 迷雾已由存档恢复（canvas 存在）→ 不应再重算覆盖
        calls.base = calls.all = calls.fog = 0;
        game.fogOfWarManager.canvas = {};
        init.initializeGame(true);
        if (calls.fog) {
            throw new Error(`迷雾已恢复时不应重新初始化：fog=${calls.fog}`);
        }

        // 对照：新开局必须执行
        calls.base = calls.all = calls.fog = 0;
        game.loadedFromSave = false;
        init.initializeGame(true);
        if (!calls.base || !calls.all || !calls.fog) {
            throw new Error(`新开局未初始化 base=${calls.base} all=${calls.all} fog=${calls.fog}`);
        }
        return '读档跳过基地/单位，雾层按需补建；新开局执行';
    });

    check('楔形阵水中判定不再依赖不存在的 window.game', () => {
        const Unit = globalValue(sandbox, 'Unit');
        // 空阵眼 (3,3)；三面同兵种（上=被测单位、下、左），右侧空 → 缺口方向
        // 缺口两侧（2,2）/(4,2）保持空，才算有效楔形阵
        const build = () => {
            const grid = Array.from({ length: 7 }, () => new Array(7).fill(null));
            const mk = (r, c) => { const u = new Unit(1, r, c, 'axe_warrior'); u.id = `w${r}${c}`; grid[r][c] = u; return u; };
            const self = mk(2, 3);
            mk(4, 3);
            mk(3, 2);
            return { grid, self };
        };
        const land = build();
        const wedge = land.self.isInWedgeFormation(land.grid, 7, 7, {
            getCellData: () => ({ terrainType: 'plains', height: 0 })
        });
        if (!wedge) throw new Error('陆地上未判定为楔形阵');

        const water = build();
        const rejected = water.self.isInWedgeFormation(water.grid, 7, 7, {
            getCellData: () => ({ terrainType: 'water', height: 0 })
        });
        if (rejected) throw new Error('水中的楔形阵未被拒绝');
        return '陆地成阵 / 水中拒绝';
    });

    console.log('\n── 10. 伤害管线唯一化（battle_manager 委托 attack_manager）──');
    check('护甲/临时生命/魔法抗性/骑士免疫/盾牌在两条入口上结果一致', () => {
        const Unit = globalValue(sandbox, 'Unit');
        const makeGame = () => makeBattleGame(sandbox);

        // ① 护甲：10 伤 - 4 甲 = 6，耐久 3→2
        {
            const game = makeGame();
            const target = new Unit(2, 1, 1, 'axe_warrior');
            target.id = 't1';
            target.health = 12;
            target.armor = { value: 4, durability: 3 };
            const viaBattle = game.battleManager.applyDamageToPiece(target, 10, 1, { player: 1, type: 'civilian' });
            if (viaBattle !== 6) throw new Error(`battle 入口伤害=${viaBattle}（应为 6）`);
            if (target.health !== 6) throw new Error(`血量=${target.health}`);
            if (target.armor.durability !== 2) throw new Error(`护甲耐久=${target.armor.durability}`);

            const target2 = new Unit(2, 1, 2, 'axe_warrior');
            target2.id = 't2';
            target2.health = 12;
            target2.armor = { value: 4, durability: 3 };
            const r = game.attackManager._applyDamageToPiece(target2, 10, { player: 1 }, { skipStatusCheck: true });
            if (r.actualDamage !== viaBattle) throw new Error(`两条入口不一致: ${r.actualDamage} vs ${viaBattle}`);
        }

        // ② 临时生命：先算护甲 → 再扣临时血
        {
            const game = makeGame();
            const target = new Unit(2, 2, 2, 'sword_warrior');
            target.id = 't3';
            target.health = 8;
            target.armor = { value: 2, durability: 5 };
            target.tempHealth = 3;
            target.tempHealthArmor = 0;
            const dealt = game.battleManager.applyDamageToPiece(target, 5, 1, { player: 1 });
            if (dealt !== 3) throw new Error(`临时生命吸收后伤害=${dealt}（应为 3）`);
            if (target.tempHealth !== 0) throw new Error(`临时生命=${target.tempHealth}`);
            if (target.health !== 8) throw new Error(`血量不应变化，实际 ${target.health}`);
        }

        // ③ 魔法抗性（远程）与非致命（色欲）
        {
            const game = makeGame();
            game.statusManager.getMagicResistance = () => 2;
            const target = new Unit(2, 3, 3, 'civilian');
            target.id = 't4';
            target.health = 8;
            const dealt = game.attackManager._applyDamageToPiece(target, 5, { player: 1 }, { isRangedAttack: true }).actualDamage;
            if (dealt !== 3) throw new Error(`魔法抗性后=${dealt}（应为 3）`);

            game.statusManager.hasStatus = (piece, status) => status === 'lustful';
            game.statusManager.getStatusValue = () => 1;
            game.statusManager.limitDamageToNonLethal = (piece, dmg) =>
                piece.health <= dmg ? Math.max(0, piece.health - 1) : dmg;
            const target2 = new Unit(2, 4, 4, 'civilian');
            target2.id = 't5';
            target2.health = 2;
            const dealt2 = game.attackManager._applyDamageToPiece(target2, 5, { player: 1 }, {}).actualDamage;
            if (dealt2 !== 1) throw new Error(`色欲不可击杀 impose 后=${dealt2}（应为 1）`);
            if (target2.health !== 1) throw new Error(`色欲目标不应死亡，血量=${target2.health}`);
        }

        // ④ 骑士首击免疫：两条入口都只免疫一次
        {
            const game = makeGame();
            let immune = true;
            game.knightManager = {
                hasFirstAttackImmunity: () => immune,
                consumeFirstAttackImmunity: () => { immune = false; }
            };
            const knight = new Unit(2, 5, 5, 'knight');
            knight.id = 'k1';
            knight.health = 16;
            const first = game.battleManager.applyDamageToPiece(knight, 8, 1, { player: 1 });
            if (first !== 0) throw new Error(`首击免疫未生效（伤害=${first}）`);
            const second = game.battleManager.applyDamageToPiece(knight, 8, 1, { player: 1 });
            if (second <= 0) throw new Error('第二次攻击仍被免疫');
        }

        // ⑤ 盾牌吸收：10 伤 - 6 盾甲 = 4 全部进盾，目标不掉血
        {
            const game = makeGame();
            const bearer = new Unit(1, 6, 6, 'shield_bearer');
            bearer.id = 'sb1';
            bearer.shield = { health: 8, armor: 6 };
            bearer.shieldMode = 'erected';
            game.battleManager.checkShieldProtection = () => bearer;
            game.battleManager.updateShieldHealthBar = () => {};
            game.battleManager.updateShieldDestroyedVisuals = () => { bearer.shieldMode = 'broken'; };
            const target = new Unit(2, 7, 7, 'civilian');
            target.id = 't6';
            target.health = 8;
            const dealt = game.battleManager.applyDamageWithShieldProtection(target, 10, 2, { player: 2, type: 'civilian' }, false);
            if (dealt !== 0) throw new Error(`盾牌吸收后对目标伤害=${dealt}（应为 0）`);
            if (bearer.shield.health !== 4) throw new Error(`盾牌剩余=${bearer.shield.health}（应为 4）`);
            if (target.health !== 8) throw new Error(`目标血量=${target.health}（不应变化）`);
        }

        return '护甲 / 临时生命 / 魔抗 / 骑士免疫 / 盾牌 五项一致';
    });

    console.log('\n── 11. 阵型：攻击判定单一实现 + 楔形框坐标（历史 NaN 框）──');
    check('canAttackAtWithType 与 WithReason 结果一致', () => {
        const FormationManager = globalValue(sandbox, 'FormationManager');
        const Unit = globalValue(sandbox, 'Unit');
        const game = makeUnitGame(sandbox);
        game.scrollingMap = false;
        game.ncol = c => c;
        const fm = new FormationManager(game);

        const resetGrid = () => {
            game.grid = Array.from({ length: 10 }, () => new Array(10).fill(null));
            game.cellData = Array.from({ length: 10 }, () =>
                Array.from({ length: 10 }, () => ({ terrainType: 'plains', height: 0, states: [] })));
        };
        const place = (row, col, type, player = 1) => {
            const u = new Unit(player, row, col, type);
            u.id = `${type}_${row}_${col}`;
            game.grid[row][col] = u;
            return u;
        };
        // 两种实现必须在同一局面下比较（避免前一场景改动棋盘）
        const compare = (label, row, col, player, type) => {
            const plain = fm.canAttackAtWithType(row, col, player, type);
            const reason = fm.canAttackAtWithTypeWithReason(row, col, player, type);
            if (plain !== reason.success) {
                throw new Error(`${label}: plain=${plain} reason=${reason.success}（${reason.reason || '无原因'}）`);
            }
            return plain;
        };

        // ① 空区域
        resetGrid();
        if (compare('空区域', 1, 1, 1, 'sword_warrior') !== false) throw new Error('空区域应不可攻击');

        // ② 两个剑兵对角
        resetGrid();
        place(2, 2, 'sword_warrior');
        place(2, 3, 'civilian');
        place(3, 2, 'civilian');
        place(3, 3, 'sword_warrior');
        if (compare('剑兵对角', 2, 2, 1, 'sword_warrior') !== true) throw new Error('剑兵对角应可攻击');

        // ③ 区域内混入己方战斧兵
        resetGrid();
        place(2, 2, 'axe_warrior');
        place(2, 3, 'sword_warrior');
        place(3, 2, 'sword_warrior');
        if (compare('混入战斧兵', 2, 2, 1, 'axe_warrior') !== false) throw new Error('战斧兵应被排除');

        // ④ 水域内
        resetGrid();
        game.cellData[4][4] = { terrainType: 'water', height: -1, states: [] };
        place(4, 4, 'sword_warrior');
        place(4, 5, 'sword_warrior');
        place(5, 4, 'sword_warrior');
        place(5, 5, 'sword_warrior');
        if (compare('水域内', 4, 4, 1, 'sword_warrior') !== false) throw new Error('水域内应不可攻击');

        return '4 种局面一致（空 / 剑兵对角 / 战斧兵 / 水域）';
    });

    check('楔形攻击框用数字坐标生成（原先把阵型对象当 row 用 → NaN 框）', () => {
        const FormationManager = globalValue(sandbox, 'FormationManager');
        const game = makeUnitGame(sandbox);
        const fm = new FormationManager(game);
        let captured = null;
        fm.markWedgeAttackBox = (...args) => { captured = args; };
        fm.markWedgeAttackBoxForFormation({ center: { row: 2, col: 3 }, missingSide: { row: 2, col: 4 } });
        if (!captured) throw new Error('未调用 4 参版本');
        if (captured.some(v => typeof v !== 'number' || Number.isNaN(v))) {
            throw new Error(`坐标非法: ${captured.join(', ')}`);
        }
        if (captured[0] !== 2 || captured[1] !== 3) throw new Error(`框起点=${captured[0]},${captured[1]}`);
        return `row=${captured[0]} col=${captured[1]} w=${captured[2]} h=${captured[3]}`;
    });

    console.log('\n── 12. 伤害数字显示（每次命中只弹一个 + 标签/颜色正确）──');
    check('命中单位只弹一个数字；基地与临时生命各自一个', () => {
        const Unit = globalValue(sandbox, 'Unit');

        // ① 普通命中
        {
            const game = makeBattleGame(sandbox);
            const atk = new Unit(1, 2, 2, 'sword_warrior'); atk.id = 'a1'; atk.attackPower = 8;
            const def = new Unit(2, 2, 3, 'civilian'); def.id = 'd1'; def.health = 8;
            game.grid[2][3] = def;
            game.getPieceElement(2, 3);
            game.attackManager.executeAttack(atk, [{ row: 2, col: 3 }], { baseDamage: 8 });
            const nums = damageNumbersAt(game, 2, 3);
            if (nums.length !== 1) throw new Error(`普通命中数字=${nums.length}（应为 1）`);
            if (nums[0].textContent !== '-8') throw new Error(`普通命中文本=${nums[0].textContent}`);
            // CSS 用 .damage-number.normal 上红色，类名必须保持 normal
            if (!String(nums[0].className).includes('normal')) {
                throw new Error(`普通命中未用 normal 样式（CSS 红色会失效）: ${nums[0].className}`);
            }
        }

        // ② 攻击基地格（无棋子 DOM）
        {
            const game = makeBattleGame(sandbox);
            game.structureManager.getLocationBase = () => ({ player: 2, id: 'base_2' });
            game.damageBase = () => {};
            const atk = new Unit(1, 2, 2, 'sword_warrior'); atk.id = 'a2';
            game.attackManager.executeAttack(atk, [{ row: 2, col: 3 }], { baseDamage: 8 });
            const nums = damageNumbersAt(game, 2, 3);
            if (nums.length !== 1) throw new Error(`基地伤害数字=${nums.length}（应为 1）`);
            if (nums[0].textContent !== '-8') throw new Error(`基地伤害文本=${nums[0].textContent}`);
        }

        // ③ 临时生命完全吸收 → 只弹一个蓝色临时数字
        {
            const game = makeBattleGame(sandbox);
            const atk = new Unit(1, 2, 2, 'sword_warrior'); atk.id = 'a3';
            const def = new Unit(2, 2, 3, 'civilian'); def.id = 'd3'; def.health = 8; def.tempHealth = 5;
            game.grid[2][3] = def;
            game.getPieceElement(2, 3);
            game.attackManager.executeAttack(atk, [{ row: 2, col: 3 }], { baseDamage: 4 });
            const nums = damageNumbersAt(game, 2, 3);
            if (nums.length !== 1) throw new Error(`临时生命数字=${nums.length}（应为 1）`);
            if (!String(nums[0].className).includes('temp')) throw new Error('临时生命未使用 temp 样式');
            if (nums[0].textContent !== '-4') throw new Error(`临时生命文本=${nums[0].textContent}`);
            if (def.health !== 8) throw new Error('临时生命吸收时不应扣血');
        }

        // ④ 基类 applyDamage 路径（长矛/投掷者/象兵踩踏）
        {
            const game = makeBattleGame(sandbox);
            const UnitManager = globalValue(sandbox, 'UnitManager');
            const mgr = new UnitManager(game);
            const atk = new Unit(1, 2, 2, 'spearman'); atk.id = 'a4';
            const def = new Unit(2, 2, 3, 'civilian'); def.id = 'd4'; def.health = 8;
            game.grid[2][3] = def;
            game.getPieceElement(2, 3);
            mgr.applyDamage(def, 6, atk);
            const nums = damageNumbersAt(game, 2, 3);
            if (nums.length !== 1) throw new Error(`基类路径数字=${nums.length}（应为 1）`);
            if (nums[0].textContent !== '-6') throw new Error(`基类路径文本=${nums[0].textContent}`);
        }

        return '4 种命中路径各 1 个';
    });

    check('治疗显示 +N（绿色 heal）；盾牌吸收只弹一次且目标不掉血', () => {
        const Unit = globalValue(sandbox, 'Unit');

        // 治疗
        {
            const game = makeBattleGame(sandbox);
            const HealerManager = globalValue(sandbox, 'HealerManager');
            const mgr = new HealerManager(game);
            const target = new Unit(1, 3, 3, 'civilian'); target.id = 'h1'; target.health = 4; target.maxHealth = 8;
            game.grid[3][3] = target;
            mgr.applyHeal(target, 4, null);
            const nums = damageNumbersAt(game, 3, 3);
            if (nums.length !== 1) throw new Error(`治疗数字=${nums.length}（应为 1）`);
            if (nums[0].textContent !== '+4') throw new Error(`治疗文本=${nums[0].textContent}（应为 +4）`);
            if (!String(nums[0].className).includes('heal')) throw new Error('治疗未使用 heal 样式');
        }

        // 盾牌吸收（立盾盾兵自身被侧后方攻击）
        {
            const game = makeBattleGame(sandbox);
            const bearer = new Unit(1, 1, 1, 'shield_bearer');
            bearer.id = 'sb1';
            bearer.shield = { health: 10, armor: 6 };
            bearer.shieldMode = 'erected';
            bearer.direction = 'right';
            game.unitRegistry = { getAll: () => [bearer], add() {}, remove() {} };
            game.shieldBearerManager = {
                getProtectionRange: () => [{ row: 1, col: 1 }],
                getAttackDirection: () => 'down'
            };
            game.battleManager.updateShieldHealthBar = () => {};
            game.battleManager.updateShieldDestroyedVisuals = () => {};
            game.grid[1][1] = bearer;
            game.getPieceElement(1, 1);
            const atk = new Unit(2, 2, 2, 'sword_warrior'); atk.id = 'a5';
            game.attackManager.executeAttack(atk, [{ row: 1, col: 1 }], { baseDamage: 7 });
            const nums = damageNumbersAt(game, 1, 1);
            if (nums.length !== 1) throw new Error(`盾牌吸收数字=${nums.length}（应为 1）`);
            if (bearer.shield.health !== 9) throw new Error(`盾牌血量=${bearer.shield.health}（应为 9）`);
            if (bearer.health !== 16) throw new Error(`盾兵血量=${bearer.health}（不应掉血）`);
        }

        return 'heal=+4 / 盾牌吸收 1 个且不穿盾';
    });

    check('语义文案原样显示（盾-/护甲/免疫），不再叠加前导负号', () => {
        const game = makeBattleGame(sandbox);
        const mh = game.mouseHandler;
        mh.showDamageNumber(4, 4, '盾-4', false, '#ffaa00');
        mh.showDamageNumber(4, 5, '-2护甲', false, '#ff6600');
        mh.showDamageNumber(4, 6, '免疫', { kind: 'block' });
        const shield = damageNumbersAt(game, 4, 4)[0];
        const armor = damageNumbersAt(game, 4, 5)[0];
        const block = damageNumbersAt(game, 4, 6)[0];
        if (!shield || shield.textContent !== '盾-4') throw new Error(`盾牌文案=${shield && shield.textContent}`);
        if (!armor || armor.textContent !== '-2护甲') throw new Error(`护甲文案=${armor && armor.textContent}`);
        if (!block || block.textContent !== '免疫') throw new Error(`免疫文案=${block && block.textContent}`);
        return '盾-4 / -2护甲 / 免疫';
    });

    console.log(`\n═══ 结果: ${passed} 通过 / ${failed} 失败 ═══`);
    if (sandbox.__errors.length) {
        console.log(`\n控制台 error 输出 ${sandbox.__errors.length} 条（前 3 条）:`);
        sandbox.__errors.slice(0, 3).forEach(e => console.log('  ' + e.split('\n')[0]));
    }
    process.exit(failed ? 1 : 0);
}

/** 供管理器构造使用的最小 game 对象 */
function makeFakeGame(sandbox) {
    const game = {
        gridSizeX: 50,
        gridSizeY: 30,
        grid: Array.from({ length: 30 }, () => new Array(50).fill(null)),
        selectedPiece: null,
        selectedPieces: [],
        scrollingMap: false,
        gameMode: 'standard',
        pieces: [],
        deadPieces: [],
        actionPointLimit: 10,
        activeAnimations: new Map(),
        playerTurnsInCurrentFullRound: new Set(),
        damageCalculator: sandbox.DamageCalculator,
        getCellElement: () => null,
        getPieceElement: () => null,
        updateUnitInfo() {},
        updateGameInfo() {},
        updateHealthBar() {},
        checkGameEnd: () => false,
        ncol: c => c,
        emitOperation() {},
        onOperation() {},
        emit() {},
        on() {}
    };
    game.game = game;
    return game;
}

/** 读档往返测试用的 game 桩：保留真实 UnitRegistry，其余管理器用最小实现 */
function makeSaveGame(sandbox) {
    const UnitRegistry = globalValue(sandbox, 'UnitRegistry');
    const game = makeFakeGame(sandbox);
    game.gridSizeX = 8;
    game.gridSizeY = 6;
    game.grid = Array.from({ length: 6 }, () => new Array(8).fill(null));
    game.cellData = [];
    game.loadedFromSave = false;
    game.isPreparationPhase = false;
    game.deploymentConfig = null;
    game.deadUnits = new Set();
    game.deadPieces = [];
    game.unitRegistry = new UnitRegistry(game);
    game.gridManager = {
        setGridData(cells) {
            game.cellData = cells;
            game.gridSizeX = cells[0] ? cells[0].length : 0;
            game.gridSizeY = cells.length;
            game.grid = cells.map(row => row.map(() => null));
        },
        getCellData(r, c) {
            return (game.cellData[r] && game.cellData[r][c]) || null;
        }
    };
    game.playerManager = {
        currentPlayerId: 1,
        currentRoundId: 1,
        players: {
            1: { units: [], gold: 0, actionPoints: 0, trainingPoints: 0 },
            2: { units: [], gold: 0, actionPoints: 0, trainingPoints: 0 }
        },
        setPlayerStats(pid, stats) { Object.assign(this.players[pid], stats); },
        updatePlayerUI() {},
        getActionPoints(pid) { return this.players[pid].actionPoints; },
        getGold(pid) { return this.players[pid].gold; },
        getTrainingPoints(pid) { return this.players[pid].trainingPoints; }
    };
    game.structureManager = {
        structures: {},
        trainingCamps: {},
        campfires: {},
        trainingCampCounter: 0,
        campfireCounter: 0,
        getBase(pid) { return this.structures[`base_${pid}`] || null; },
        renderTrainingCamp() {},
        renderCampfire() {},
        updateAllBaseHighlights() {}
    };
    game.turnManager = {
        roundNumber: 1,
        isDaytime: true,
        forcedNightUntilRound: 0,
        forcedDayUntilRound: 0,
        getSaveData() {
            return {
                roundNumber: this.roundNumber,
                isDaytime: this.isDaytime,
                forcedNightUntilRound: this.forcedNightUntilRound,
                forcedDayUntilRound: this.forcedDayUntilRound
            };
        },
        applySaveData(data) {
            if (data.roundNumber !== undefined) this.roundNumber = data.roundNumber;
            if (data.isDaytime !== undefined) this.isDaytime = data.isDaytime;
            this.forcedNightUntilRound = data.forcedNightUntilRound || 0;
            this.forcedDayUntilRound = data.forcedDayUntilRound || 0;
        }
    };
    game.cardManager = {
        cardPool: [],
        hasDrawnCard: false,
        temporaryCards: { 1: [], 2: [] },
        cardTypes: {},
        usingCard: null,
        currentCardIndex: null,
        recruitMode: false,
        rollingConnection: false,
        setCardsData() {},
        updateCardsDisplay() {},
        getPlayerCards() { return []; }
    };
    game.nameManager = { usedNames: new Set() };
    game.fogOfWarManager = {
        applied: null,
        resetCalled: false,
        getSaveData() { return { fogEnabled: true }; },
        applySaveData(data) { this.applied = data; },
        reset() { this.resetCalled = true; }
    };
    game.movementManager = { pieceMoves: {}, movedPieces: new Set(), hasMovedPiece: false };
    game.healthBarController = { updateBaseHealthBar() {} };
    game.ballistaManager = { updateBallistaCooldowns() {} };
    game.directionArrowManager = null;
    game.selectionManager = { clearSelection() {} };
    game.displayManager = { updateGameInfo() {}, updateUnitInfo() {} };
    game.renderPiece = () => {};
    game.updateGameInfo = () => {};
    return game;
}

/** 兵种管理器功能测试用的 game 桩：提供格子元素、地形、战斗/状态/玩家最小实现 */
function makeUnitGame(sandbox) {
    const game = makeFakeGame(sandbox);
    const doc = globalValue(sandbox, 'document');
    game.gridSizeX = 10;
    game.gridSizeY = 10;
    game.grid = Array.from({ length: 10 }, () => new Array(10).fill(null));
    game.cellData = Array.from({ length: 10 }, () =>
        Array.from({ length: 10 }, () => ({ terrainType: 'plains', height: 0, states: [] })));
    game.cells = new Map();
    game.getCellElement = (r, c) => {
        const key = `${r},${c}`;
        if (!game.cells.has(key)) {
            const el = doc.createElement('div');
            el.className = 'cell';
            el.dataset.row = r;
            el.dataset.col = c;
            game.cells.set(key, el);
        }
        return game.cells.get(key);
    };
    game.getPieceElement = () => null;
    game.gridManager = {
        getCellData: (r, c) => (game.cellData[r] && game.cellData[r][c]) || null,
        isValidPosition: (r, c) => r >= 0 && r < 10 && c >= 0 && c < 10
    };
    game.structureManager = {
        getLocationBase: () => null,
        isPositionInTrainingCamp: () => null,
        getTrainingCampAt: () => null,
        getBase: () => null,
        damageTrainingCamp() {}
    };
    game.isPositionInBase = () => false;
    game.battleManager = {
        checkShieldProtectionAtPosition: () => null,
        checkShieldProtection: () => null,
        attackShieldAtPosition: () => ({ shieldDamage: 0, shieldDestroyed: false })
    };
    game.statusManager = {
        isStunned: () => false,
        hasFlexibleShot: () => false,
        getFlexibleShotRange: () => 12,
        hasStatus: () => false,
        getStatusValue: () => 0,
        canAttackTarget: () => true,
        canDealDamageToTarget: () => true,
        canDealDamage: () => true,
        checkAngryAttack: () => true,
        limitDamageToNonLethal: (piece, dmg) => dmg,
        getMagicResistance: () => 0,
        getArmorPenetrationValue: () => 0,
        getArmorBreakValue: () => 0,
        addStatus() {},
        removeStatus() {},
        onKill() {}
    };
    game.playerManager = {
        currentPlayerId: 1,
        getActionPoints: () => 10,
        consumeActionPoints: () => true,
        hasUnitAttacked: () => false,
        recordUnitAttack() {}
    };
    game.attackManager = {
        executeAttack: () => ({ totalDamage: 0, hits: [], killedUnits: [], damagedShields: [] })
    };
    game.mouseHandler = {
        showDamageNumber() {},
        showDamageEffect() {},
        showDamageNumberForPiece() {}
    };
    game.updateUnitInfo = () => {};
    game.updateGameInfo = () => {};
    game.updateHealthBar = () => {};
    game.checkGameEnd = () => false;
    game.handleUnitDeath = () => {};
    game.emitOperation = () => {};
    return game;
}

/** 伤害管线测试：真实 AttackManager + BattleManager + MouseHandler，其余用桩 */
function makeBattleGame(sandbox) {
    const game = makeUnitGame(sandbox);
    const AttackManager = globalValue(sandbox, 'AttackManager');
    const BattleManager = globalValue(sandbox, 'BattleManager');
    const MouseHandler = globalValue(sandbox, 'MouseHandler');
    const UnitRegistry = globalValue(sandbox, 'UnitRegistry');
    const doc = globalValue(sandbox, 'document');
    game.damageCalculator = globalValue(sandbox, 'DamageCalculator');
    game.unitRegistry = new UnitRegistry(game);
    game.healthBarController = { updateUnitHealthBar() {} };
    game.knightManager = null;
    game.battleManager = new BattleManager(game);
    game.attackManager = new AttackManager(game);
    game.turnManager = { roundNumber: 1 };
    game.animationCounter = 0;
    game.activeAnimations = new Map();
    game.mouseHandler = new MouseHandler(game);
    // 棋子 DOM（伤害动画挂载点）
    game.pieceEls = new Map();
    game.getPieceElement = (r, c) => {
        const key = `${r},${c}`;
        if (!game.pieceEls.has(key)) {
            const el = doc.createElement('div');
            el.className = 'piece';
            el.dataset.row = r;
            el.dataset.col = c;
            game.pieceEls.set(key, el);
        }
        return game.pieceEls.get(key);
    };
    game.applyDamageWithShieldProtection = (target, dmg, pid, attacker, ranged, skipArmor, skipPen, extraPen) =>
        game.battleManager.applyDamageWithShieldProtection(target, dmg, pid, attacker, ranged, skipArmor, skipPen, extraPen);
    game.applyDamageToPiece = (target, dmg, pid, attacker, ranged, skipArmor, skipPen, extraPen) =>
        game.battleManager.applyDamageToPiece(target, dmg, pid, attacker, ranged, skipArmor, skipPen, extraPen);
    return game;
}

/** 取某格上的伤害数字元素 */
function damageNumbersAt(game, row, col) {
    const cell = game.getCellElement(row, col);
    return (cell.children || []).filter(el => String(el.className).startsWith('damage-number'));
}

/** 顶层 class 声明在 vm 里是词法绑定，不在全局对象上 —— 用求值取回 */
function globalValue(sandbox, expr) {
    try {
        return vm.runInContext(`(typeof ${expr} !== 'undefined' ? ${expr} : undefined)`, sandbox);
    } catch {
        return undefined;
    }
}

function isDefined(sandbox, name) {
    return globalValue(sandbox, name) !== undefined;
}

// 作为脚本运行时执行测试；被其他测试文件 require 时只导出沙箱/桩工具
module.exports = {
    ROOT,
    check,
    createChecker,
    createSandbox,
    scriptList,
    boot,
    globalValue,
    isDefined,
    makeFakeGame,
    makeSaveGame,
    makeUnitGame,
    makeBattleGame,
    damageNumbersAt
};

if (require.main === module) {
    main();
}
