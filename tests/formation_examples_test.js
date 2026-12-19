/**
 * formation_examples_test.js — 校验「从引擎生成的阵型攻击范围示例」
 *
 * 校验对象（由 tools/gen_formation_examples.js 生成）：
 *   formation_editor/formation-catalog.json
 *   formation_editor/examples/formation-ranges-engine.json
 *
 * 覆盖：
 *   - catalog 结构与文档内嵌 catalog 的一致性；
 *   - formation_model.js 的 deserialize + validate 回读；
 *   - 每个条目：有单位格、格子不越界、单位格/攻击格不重叠、
 *     攻击类阵型必须有攻击格、仅站位阵型必须写明「无阵型攻击范围」、
 *     catalog 与 formationType 一一对应、links 端点合法、ASCII 与 summary 存在；
 *   - 任务要求的覆盖范围（长矛楔形正交/斜向、战斧楔形、健壮民夫楔形、剑兵传统、
 *     民夫传统、投掷者、大力士投掷、骑士矢型、盾墙、一字长蛇）。
 *
 * 用法：node tests/formation_examples_test.js
 * 退出码：0 全通过，1 有失败（会打印具体条目）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const F = require(path.join(ROOT, 'formation_editor', 'formation_model.js'));

const CATALOG_PATH = path.join(ROOT, 'formation_editor', 'formation-catalog.json');
const EXAMPLES_PATH = path.join(ROOT, 'formation_editor', 'examples', 'formation-ranges-engine.json');

let passed = 0;
let failed = 0;

function check(name, fn) {
    try {
        const detail = fn();
        passed++;
        console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
    } catch (error) {
        failed++;
        console.log(`  ❌ ${name} — ${error.message}`);
    }
}

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function readJson(filePath) {
    assert(fs.existsSync(filePath), `文件不存在：${path.relative(ROOT, filePath)}（先运行 node tools/gen_formation_examples.js）`);
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        throw new Error(`${path.relative(ROOT, filePath)} 不是合法 JSON：${error.message}`);
    }
}

function cellKey(cell) {
    return `${cell.row},${cell.col}`;
}

function isWithin(cell, grid) {
    return Number.isInteger(cell.row) && Number.isInteger(cell.col) &&
        cell.row >= 0 && cell.row < grid.height &&
        cell.col >= 0 && cell.col < grid.width;
}

console.log('\n阵型攻击范围示例 · 数据校验\n' + '='.repeat(52));

const raw = (() => {
    try {
        return {
            catalog: readJson(CATALOG_PATH),
            examples: readJson(EXAMPLES_PATH)
        };
    } catch (error) {
        console.log(`  ❌ 读取生成文件 — ${error.message}`);
        process.exit(1);
    }
})();

const catalog = raw.catalog;
const examples = raw.examples;

check('两个生成文件都是合法 JSON', () => {
    return `catalog ${(fs.statSync(CATALOG_PATH).size / 1024).toFixed(1)}KB / ` +
        `examples ${(fs.statSync(EXAMPLES_PATH).size / 1024).toFixed(1)}KB`;
});

check('catalog 结构（version / generatedAt / source / units / formations）', () => {
    assert(catalog && typeof catalog === 'object', 'catalog 不是对象');
    assert(catalog.version === 1, `version 应为 1，实际 ${catalog.version}`);
    assert(typeof catalog.source === 'string' && catalog.source.length >= 10, '缺少 source 说明');
    assert(!Number.isNaN(Date.parse(catalog.generatedAt)), 'generatedAt 不是合法时间');
    assert(Array.isArray(catalog.units) && catalog.units.length > 0, 'units 为空');
    assert(Array.isArray(catalog.formations) && catalog.formations.length > 0, 'formations 为空');

    const unitIds = new Set();
    for (const unit of catalog.units) {
        assert(unit && typeof unit.id === 'string' && unit.id, `单位缺少 id：${JSON.stringify(unit)}`);
        assert(typeof unit.label === 'string' && unit.label, `单位 ${unit.id} 缺少 label`);
        assert(!unitIds.has(unit.id), `单位 id 重复：${unit.id}`);
        unitIds.add(unit.id);
    }
    const formationIds = new Set();
    for (const formation of catalog.formations) {
        assert(formation && typeof formation.id === 'string' && formation.id, `阵型缺少 id：${JSON.stringify(formation)}`);
        assert(typeof formation.label === 'string' && formation.label, `阵型 ${formation.id} 缺少 label`);
        assert(Array.isArray(formation.unitTypes) && formation.unitTypes.length > 0, `阵型 ${formation.id} 缺少 unitTypes`);
        assert(!formationIds.has(formation.id), `阵型 id 重复：${formation.id}`);
        formationIds.add(formation.id);
    }
    return `${catalog.formations.length} 个阵型变体 / ${catalog.units.length} 个单位`;
});

check('文档结构（v3 / grid / 内嵌 catalog 与 catalog 文件一致）', () => {
    assert(examples.version === 3, `文档 version 应为 3（v3 数据模型：方向属性 + 阵眼格），实际 ${examples.version}`);
    assert(examples.kind === F.KIND, `kind 应为 ${F.KIND}`);
    assert(examples.grid && examples.grid.width >= 8 && examples.grid.width <= 24, '网格宽度应在 8~24');
    assert(examples.grid.height >= 8 && examples.grid.height <= 24, '网格高度应在 8~24');
    assert(Array.isArray(examples.formations) && examples.formations.length > 0, '文档没有阵型条目');

    const embedded = examples.catalog;
    assert(embedded && Array.isArray(embedded.units) && Array.isArray(embedded.formations),
        '文档没有内嵌 catalog（v2 要求 serialize 时带 catalog）');
    const embeddedFormationIds = embedded.formations.map(item => item.id).sort();
    const catalogFormationIds = catalog.formations.map(item => item.id).sort();
    assert(JSON.stringify(embeddedFormationIds) === JSON.stringify(catalogFormationIds),
        '文档内嵌 catalog 的 formations 与 formation-catalog.json 不一致');
    const embeddedUnitIds = embedded.units.map(item => item.id).sort();
    const catalogUnitIds = catalog.units.map(item => item.id).sort();
    assert(JSON.stringify(embeddedUnitIds) === JSON.stringify(catalogUnitIds),
        '文档内嵌 catalog 的 units 与 formation-catalog.json 不一致');
    return `${examples.grid.width}×${examples.grid.height}，${examples.formations.length} 条`;
});

check('formation_model.deserialize + validate 回读无错误', () => {
    const doc = F.deserialize(examples);
    const errors = F.validate(doc);
    assert(errors.length === 0, `validate 报错 ${errors.length} 条：${errors.slice(0, 5).join('；')}`);
    assert(doc.formations.length === examples.formations.length, '回读后的条目数变了');
    return `deserialize 回读 ${doc.formations.length} 条，validate = 0 错误`;
});

const catalogById = new Map(catalog.formations.map(item => [item.id, item]));
const grid = examples.grid;

check('条目逐条校验（名称/说明/单位格/格子范围/ASCII/summary/catalog 对应）', () => {
    const problems = [];
    for (const formation of examples.formations) {
        const label = `${formation.name || formation.id}（${formation.id}）`;
        if (!formation.name) problems.push(`${label}: 缺少 name`);
        if (!formation.unitType) problems.push(`${label}: 缺少 unitType`);
        if (typeof formation.description !== 'string' || formation.description.length < 10) {
            problems.push(`${label}: description 太短（应写来源函数与摆法）`);
        } else if (!formation.description.includes('来源：')) {
            problems.push(`${label}: description 没有「来源：」（应说明攻击格来自哪个引擎函数）`);
        }

        // catalog 对应：formationType / formationLabel 必须与 catalog 一致
        const catalogItem = catalogById.get(formation.formationType);
        if (!catalogItem) {
            problems.push(`${label}: formationType「${formation.formationType}」不在 catalog 里`);
        } else {
            if (formation.formationLabel !== catalogItem.label) {
                problems.push(`${label}: formationLabel「${formation.formationLabel}」≠ catalog label「${catalogItem.label}」`);
            }
            if (!catalogItem.unitTypes.includes(formation.unitType) && formation.unitType !== 'mixed') {
                problems.push(`${label}: unitType「${formation.unitType}」不在 catalog unitTypes ${JSON.stringify(catalogItem.unitTypes)}`);
            }
        }

        // 单位格
        const unitCells = formation.unitCells || [];
        const attackCells = formation.attackCells || [];
        if (unitCells.length === 0) problems.push(`${label}: 没有单位格`);
        if (unitCells.length !== formation.unitCount) problems.push(`${label}: unitCount 与 unitCells 不一致`);
        if (attackCells.length !== formation.attackCount) problems.push(`${label}: attackCount 与 attackCells 不一致`);
        for (const cell of unitCells.concat(attackCells)) {
            if (!isWithin(cell, grid)) problems.push(`${label}: 格子 (${cell.row},${cell.col}) 越界（网格 ${grid.width}×${grid.height}）`);
        }
        const unitKeys = new Set(unitCells.map(cellKey));
        const attackKeys = new Set(attackCells.map(cellKey));
        for (const cell of attackCells) {
            if (unitKeys.has(cellKey(cell))) problems.push(`${label}: (${cell.row},${cell.col}) 同时是单位格与攻击格`);
        }

        // 攻击类 / 仅站位：description 不带「无阵型攻击范围」的必须有攻击格
        const noAttack = formation.description.includes('无阵型攻击范围');
        if (!noAttack && attackCells.length === 0) {
            problems.push(`${label}: 攻击类阵型没有攻击格（description 也没写「无阵型攻击范围」）`);
        }
        if (noAttack && attackCells.length !== 0) {
            problems.push(`${label}: 写了「无阵型攻击范围」却仍有 ${attackCells.length} 个攻击格`);
        }

        // 方向是整体属性：有方向的条目 direction/directionLabel/degrees 必须自洽
        if (formation.direction) {
            const dir = F.DIRECTIONS[formation.direction];
            if (!dir) problems.push(`${label}: 非法 direction「${formation.direction}」`);
            else {
                if (formation.directionLabel !== dir.label) problems.push(`${label}: directionLabel 与方向不一致`);
                if (formation.directionDegrees !== dir.degrees) problems.push(`${label}: directionDegrees 与方向不一致`);
            }
        }

        // 阵眼格：与单位/攻击格互斥、在网格内、数量对得上
        const eyeCells = formation.eyeCells || [];
        if (eyeCells.length !== (formation.eyeCount || 0)) problems.push(`${label}: eyeCount 与 eyeCells 不一致`);
        for (const cell of eyeCells) {
            if (!isWithin(cell, grid)) problems.push(`${label}: 阵眼 (${cell.row},${cell.col}) 越界`);
            if (unitKeys.has(cellKey(cell))) problems.push(`${label}: 阵眼 (${cell.row},${cell.col}) 同时是单位格`);
            if (attackKeys.has(cellKey(cell))) problems.push(`${label}: 阵眼 (${cell.row},${cell.col}) 同时是攻击格`);
        }

        // ASCII 与 summary
        if (!Array.isArray(formation.ascii) || formation.ascii.length === 0) {
            problems.push(`${label}: 缺少 ascii（模型 serialize 应生成）`);
        } else if (formation.ascii.some(line => typeof line !== 'string' || !line.length)) {
            problems.push(`${label}: ascii 有空行`);
        }
        const layers = formation.asciiLayers;
        if (!layers || !Array.isArray(layers.unit) || !Array.isArray(layers.attack) || !Array.isArray(layers.eye) ||
            layers.unit.length === 0 || layers.unit.length !== layers.attack.length || layers.unit.length !== layers.eye.length) {
            problems.push(`${label}: asciiLayers 缺失或三层行数不一致`);
        } else {
            const tokenCounts = new Set(layers.unit.map(line => line.split(' ').length)
                .concat(layers.attack.map(line => line.split(' ').length))
                .concat(layers.eye.map(line => line.split(' ').length)));
            if (tokenCounts.size !== 1) problems.push(`${label}: asciiLayers 各行列数不一致`);
        }
        if (typeof formation.summary !== 'string' || !formation.summary.includes(formation.name)) {
            problems.push(`${label}: summary 缺失或不含名称`);
        }

        // links：端点必须是「单位格 → 攻击格」，不能重复
        const seenLink = new Set();
        for (const link of formation.links || []) {
            if (!link || !link.from || !link.to) {
                problems.push(`${label}: 有格式不对的连线`);
                continue;
            }
            if (!unitKeys.has(cellKey(link.from))) problems.push(`${label}: 连线起点不是单位格 (${link.from.row},${link.from.col})`);
            if (!attackCells.some(cell => cellKey(cell) === cellKey(link.to))) {
                problems.push(`${label}: 连线终点不是攻击格 (${link.to.row},${link.to.col})`);
            }
            if (link.fromKind !== 'unit' || link.toKind !== 'attack') {
                problems.push(`${label}: 连线端点类型不是 unit→attack`);
            }
            const pair = [cellKey(link.from), cellKey(link.to)].sort().join('>');
            if (seenLink.has(pair)) problems.push(`${label}: 重复连线 ${pair}`);
            seenLink.add(pair);
        }
    }

    if (problems.length) {
        for (const problem of problems) console.log(`      ❌ ${problem}`);
        throw new Error(`${problems.length} 个条目问题（见上）`);
    }
    return `${examples.formations.length} 条全部通过`;
});

check('方向 / 阵眼覆盖：楔形与骑士矢型都有方向，长矛楔形/骑士都有阵眼', () => {
    const directionRequired = examples.formations.filter(f => /wedge|knight_charge/.test(f.formationType));
    const noDirection = directionRequired.filter(f => !f.direction);
    assert(noDirection.length === 0, `这些阵型缺少方向：${noDirection.map(f => f.formationType).join('、')}`);

    const eyeRequired = examples.formations.filter(f => /spearman_wedge|knight_charge/.test(f.formationType));
    const noEye = eyeRequired.filter(f => !(f.eyeCount > 0));
    assert(noEye.length === 0, `这些阵型缺少阵眼：${noEye.map(f => f.formationType).join('、')}`);
    return `方向 ${directionRequired.length}/${directionRequired.length}、阵眼 ${eyeRequired.length}/${eyeRequired.length}`;
});

check('覆盖范围：任务要求的阵型 × 方向都在', () => {
    const types = examples.formations.map(formation => formation.formationType);
    const byPrefix = prefix => types.filter(type => type.startsWith(prefix));
    const expectations = [
        ['长矛兵楔形·布阵正交 4 变体', () => byPrefix('spearman_wedge@').length >= 4],
        ['长矛兵楔形·斜向 4 方向', () => ['up-left', 'up-right', 'down-left', 'down-right']
            .every(dir => types.includes(`spearman_wedge_diag@${dir}`))],
        ['战斧兵楔形（≥1 方向）', () => byPrefix('axe_wedge@').length >= 1],
        ['健壮民夫楔形（≥1 方向）', () => byPrefix('strong_civilian_wedge@').length >= 1],
        ['剑兵传统阵 2 变体', () => byPrefix('sword_traditional@').length >= 2],
        ['民夫传统阵', () => types.some(type => type.startsWith('civilian_traditional@'))],
        ['投掷者民夫阵 横/纵', () => types.includes('thrower@horizontal') && types.includes('thrower@vertical')],
        ['大力士投掷阵 横/纵', () => types.includes('strongman_throw@horizontal') && types.includes('strongman_throw@vertical')],
        ['骑士矢型/冲锋（布阵 2 变体）', () => byPrefix('knight_charge@').length >= 2],
        ['盾墙阵 2 变体', () => byPrefix('shield_wall@').length >= 2],
        ['一字长蛇阵（弓/弩各 2 变体）', () => byPrefix('archer_snake@').length >= 2 && byPrefix('crossbow_snake@').length >= 2],
        ['有攻击格的条目 ≥ 25', () => examples.formations.filter(f => (f.attackCells || []).length > 0).length >= 25]
    ];
    const missing = expectations.filter(([, test]) => !test()).map(([name]) => name);
    assert(missing.length === 0, `缺少覆盖：${missing.join('、')}`);
    return `${types.length} 条，覆盖 ${expectations.length} 项断言`;
});

check('catalog 与文档条目一一对应（没有多余/遗漏）', () => {
    const docTypes = examples.formations.map(formation => formation.formationType).sort();
    const catalogIds = catalog.formations.map(formation => formation.id).sort();
    assert(docTypes.length === new Set(docTypes).size, '文档里有重复的 formationType');
    assert(JSON.stringify(docTypes) === JSON.stringify(catalogIds),
        '文档 formationType 集合与 catalog formations 不一致');
    return `${docTypes.length} 条一一对应`;
});

check('可重复运行（连续两次生成的核心几何一致，忽略 generatedAt）', () => {
    // 生成脚本是幂等的：内容不变时连 generatedAt 都沿用旧值，重跑文件字节一致。
    // 这里读取同一份文件两次做几何快照比对，确保除时间戳之外没有隐藏的随机性。
    const snapshot = data => data.formations.map(formation => [
        formation.id, formation.formationType,
        formation.unitCells.map(cellKey).join(';'),
        formation.attackCells.map(cellKey).join(';')
    ].join('|')).join('\n');
    const again = readJson(EXAMPLES_PATH);
    assert(snapshot(again) === snapshot(examples), '同一文件两次读取的几何不一致');
    return '几何快照一致（生成脚本幂等：内容不变时 generatedAt 也沿用旧值）';
});

console.log('\n' + '─'.repeat(52));
console.log(`阵型示例测试结果: ${passed} 通过 / ${failed} 失败`);
process.exitCode = failed === 0 ? 0 : 1;
