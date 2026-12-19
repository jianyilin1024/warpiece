#!/usr/bin/env node
/**
 * formation_model_test.js — 阵型标注器数据模型测试（v3）
 *
 * v3 变化：
 *  - 方向是阵型的整体属性（direction），不画在网格上、不占格子
 *  - 新增阵眼格 eyeCells（网格符号 @），与单位/攻击范围互斥
 *  - 移除框选/选择集相关逻辑（界面层），模型不依赖选择集
 *
 * 用法：node tests/formation_model_test.js
 * 退出码：0 全通过，1 有失败
 */
'use strict';

const path = require('path');
const F = require(path.join(__dirname, '..', 'formation_editor', 'formation_model.js'));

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

console.log('\n阵型标注器 · 数据模型测试（v3）');
console.log('='.repeat(46));

const catalog = {
    units: [{ id: 'spearman', label: '长矛兵' }, { id: 'archer', label: '弓箭手' }],
    formations: [
        { id: 'spearman_wedge@0', label: '长矛兵楔形阵·攻击向左', unitTypes: ['spearman'], direction: 'left' },
        { id: 'spearman_wedge@1', label: '长矛兵楔形阵·攻击向右', unitTypes: ['spearman'], direction: 'right' }
    ]
};

check('创建文档：版本 v3 / 网格 / catalog 规范化', () => {
    const doc = F.createDoc(10, 9, catalog);
    assert(doc.version === 3, 'version 应为 3，实际 ' + doc.version);
    assert(doc.grid.width === 10 && doc.grid.height === 9, '网格尺寸不对');
    assert(doc.catalog && doc.catalog.formations.length === 2, 'catalog formations 应保留 2 项');
    assert(doc.catalog.formations[0].direction === 'left', 'catalog 的 direction 应保留');
    assert(F.normalizeCatalog(null) === null, 'null catalog 应为 null');
    return '10×9 / v3';
});

check('方向是整体属性：设置 / 清除 / 摘要包含方向，不产生格子', () => {
    const doc = F.createDoc(8, 8);
    const f = F.addFormation(doc, { name: '方向测试', unitCells: [{ row: 2, col: 2 }] });
    F.setDirection(f, 'up_right');
    assert(f.direction === 'up_right', 'direction 没设上');
    assert(F.hasDirection(f), 'hasDirection 应为 true');
    assert(f.unitCells.length === 1 && f.attackCells.length === 0 && f.eyeCells.length === 0,
        '方向不应产生任何格子');
    const summary = F.describe(f);
    assert(summary.includes('方向右上') && summary.includes('45°'), '摘要应包含方向：' + summary);
    F.setDirection(f, 'bogus');
    assert(f.direction === '', '非法方向应归空');
    F.setDirection(f, 'down');
    F.clearDirection(f);
    assert(!F.hasDirection(f), '清除后应为空');
    return summary;
});

check('阵眼格：点 @ 放置 / 再点取消 / 与单位互斥', () => {
    const doc = F.createDoc(8, 8);
    const f = F.addFormation(doc, { name: '阵眼测试' });
    F.toggleCell(f, F.CELL_EYE, 3, 3);
    assert(F.cellState(f, 3, 3) === F.CELL_EYE, '应标记为 eye');
    assert(f.eyeCells.length === 1, 'eyeCells 应为 1');
    F.toggleCell(f, F.CELL_UNIT, 3, 3);
    assert(F.cellState(f, 3, 3) === F.CELL_UNIT, '单位应替换阵眼');
    assert(f.eyeCells.length === 0, 'eyeCells 应被清空');
    F.toggleCell(f, F.CELL_EYE, 3, 3);
    assert(F.cellState(f, 3, 3) === F.CELL_EYE, '阵眼应替换单位');
    assert(f.unitCells.length === 0, 'unitCells 应被清空');
    F.toggleCell(f, null, 3, 3);
    assert(F.cellState(f, 3, 3) === null, '擦除后应为空');
    return '互斥与切换正常';
});

check('阵眼与攻击范围互斥', () => {
    const doc = F.createDoc(8, 8);
    const f = F.addFormation(doc, {
        name: '阵眼攻击互斥',
        unitCells: [{ row: 1, col: 1 }],
        attackCells: [{ row: 2, col: 2 }]
    });
    F.toggleCell(f, F.CELL_EYE, 2, 2);
    assert(F.cellState(f, 2, 2) === F.CELL_EYE, '阵眼应替换攻击格');
    assert(!f.attackCells.some(c => c.row === 2 && c.col === 2), '攻击格应被移除');
    return '同格只保留一种';
});

check('ASCII 三层：unit / attack / eye 互不覆盖', () => {
    const doc = F.createDoc(8, 8);
    const f = F.addFormation(doc, {
        name: 'ASCII',
        unitCells: [{ row: 3, col: 2 }],
        attackCells: [{ row: 2, col: 2 }],
        eyeCells: [{ row: 2, col: 3 }]
    });
    const ascii = F.toAscii(f);
    assert(JSON.stringify(ascii) === JSON.stringify(['* @', '⚪ .']), 'ascii 不对：' + JSON.stringify(ascii));
    const layers = F.toAsciiLayers(f);
    assert(layers.eye && layers.eye.length === 2, '应有三层 ascii（含 eye）');
    assert(layers.eye[0] === '. @', 'eye 层不对：' + JSON.stringify(layers.eye));
    assert(!('direction' in layers), '不应再有 direction 层');
    return ascii.join(' / ');
});

check('序列化：direction/directionLabel/degrees + eyeCells/eyeCount', () => {
    const doc = F.createDoc(8, 8, catalog);
    const f = F.addFormation(doc, {
        name: '序列化测试',
        unitType: 'spearman',
        formationType: 'spearman_wedge@0',
        formationLabel: '长矛兵楔形阵·攻击向左',
        direction: 'left',
        unitCells: [{ row: 4, col: 4 }],
        attackCells: [{ row: 4, col: 3 }],
        eyeCells: [{ row: 4, col: 5 }]
    });
    F.addLink(f, { row: 4, col: 4 }, { row: 4, col: 3 });
    const json = F.serialize(doc);
    const item = json.formations[0];
    assert(json.version === 3, 'version 应为 3');
    assert(item.direction === 'left' && item.directionLabel === '左' && item.directionDegrees === 270, '方向字段不对');
    assert(item.eyeCells.length === 1 && item.eyeCount === 1, '阵眼字段不对');
    assert(item.asciiLayers && item.asciiLayers.eye, 'asciiLayers 缺 eye');
    assert(!('directionCell' in item), '不应再写 directionCell');
    assert(json.legend.eye && json.legend.direction, 'legend 应说明 eye/direction');
    assert(item.summary.includes('方向左') && item.summary.includes('阵眼 1 格'), 'summary 不对：' + item.summary);
    return item.summary.slice(0, 48);
});

check('JSON 往返（serialize → deserialize → 再序列化一致）', () => {
    const doc = F.createDoc(8, 8, catalog);
    const f = F.addFormation(doc, {
        name: '往返', unitType: 'archer',
        formationType: 'spearman_wedge@1', formationLabel: '长矛兵楔形阵·攻击向右',
        direction: 'right',
        unitCells: [{ row: 1, col: 1 }, { row: 2, col: 2 }],
        attackCells: [{ row: 0, col: 1 }],
        eyeCells: [{ row: 1, col: 2 }]
    });
    F.addLink(f, { row: 1, col: 1 }, { row: 0, col: 1 });
    const json1 = F.serialize(doc);
    const doc2 = F.deserialize(JSON.stringify(json1));
    const json2 = F.serialize(doc2);
    const strip = (o) => { const c = JSON.parse(JSON.stringify(o)); delete c.generatedAt; return JSON.stringify(c); };
    assert(strip(json1) === strip(json2), '往返后内容不一致');
    return '往返一致';
});

check('v1 兼容：directionCell 丢弃，direction 保留为整体属性', () => {
    const v1 = {
        version: 1,
        kind: 'warpiece-formation-attack-ranges',
        grid: { width: 8, height: 8 },
        formations: [{
            id: 'old1', name: '旧文档阵型', unitType: 'spearman',
            direction: 'up_right', directionLabel: '右上', directionCell: { row: 2, col: 2 },
            unitCells: [{ row: 2, col: 2 }], attackCells: [{ row: 1, col: 2 }]
        }]
    };
    const doc = F.deserialize(JSON.stringify(v1));
    const f = doc.formations[0];
    assert(f.unitCells.length === 1, '单位格应保留');
    assert(f.direction === 'up_right', 'v1 的 direction 应保留为整体属性');
    assert(!('directionCell' in f), '不应保留 directionCell');
    const json = F.serialize(doc);
    assert(json.version === 3 && json.formations[0].directionLabel === '右上', '导入后版本/方向不对');
    return 'direction=up_right / directionCell 已丢弃';
});

check('v2 兼容：formationType 保留、方向为空', () => {
    const v2 = {
        version: 2, grid: { width: 8, height: 8 },
        formations: [{
            id: 'v2f', name: 'v2 阵型', unitType: 'spearman',
            formationType: 'spearman_wedge@0', formationLabel: '长矛兵楔形阵·攻击向左',
            unitCells: [{ row: 2, col: 2 }], attackCells: [], links: []
        }]
    };
    const doc = F.deserialize(JSON.stringify(v2));
    assert(doc.formations[0].formationType === 'spearman_wedge@0', 'formationType 丢了');
    assert(doc.formations[0].direction === '', 'v2 没有方向属性，应为空');
    return 'formationType 保留 / direction 空';
});

check('校验：越界 / 缺名 / 无单位格 / 方向非法 / 同格多标记', () => {
    const doc = F.createDoc(8, 8);
    F.addFormation(doc, { name: '合法', unitCells: [{ row: 1, col: 1 }] });
    assert(F.validate(doc).length === 0, '合法文档不应报错：' + F.validate(doc).join('；'));
    doc.formations.push({
        id: 'raw_no_name', name: '', unitType: '', formationType: '', formationLabel: '',
        direction: 'sideways', unitCells: [{ row: 1, col: 1 }], attackCells: [], eyeCells: [], links: []
    });
    const bad = F.addFormation(doc, { name: '坏格子', unitCells: [{ row: 9, col: 9 }] });
    F.addFormation(doc, { name: '无单位格' });
    const overlap = F.addFormation(doc, { name: '同格多标记', unitCells: [{ row: 2, col: 2 }] });
    overlap.attackCells.push({ row: 2, col: 2 });
    const errors = F.validate(doc);
    assert(errors.some(e => e.includes('缺少名称')), '应报缺名');
    assert(errors.some(e => e.includes('方向非法')), '应报方向非法');
    assert(errors.some(e => e.includes('越界')), '应报越界');
    assert(errors.some(e => e.includes('没有单位格')), '应报无单位格');
    assert(errors.some(e => e.includes('同时属于多种标记')), '应报同格多标记');
    assert(bad, '');
    return errors.length + ' 条错误';
});

check('连接线：增删查、去重、自连被拒、阵眼端点可连', () => {
    const doc = F.createDoc(8, 8);
    const f = F.addFormation(doc, {
        name: '连线',
        unitCells: [{ row: 3, col: 3 }],
        attackCells: [{ row: 2, col: 4 }],
        eyeCells: [{ row: 3, col: 4 }]
    });
    assert(F.addLink(f, { row: 3, col: 3 }, { row: 2, col: 4 }), '应能建线');
    assert(!F.addLink(f, { row: 3, col: 3 }, { row: 2, col: 4 }), '重复建线应被拒');
    assert(!F.addLink(f, { row: 3, col: 3 }, { row: 3, col: 3 }), '自连应被拒');
    assert(F.addLink(f, { row: 3, col: 3 }, { row: 3, col: 4 }), '阵眼格也可以作为连线端点');
    assert(F.toggleLink(f, { row: 3, col: 3 }, { row: 2, col: 4 }) === 'removed', '再点同一对应断开');
    const json = F.serialize(doc);
    const links = json.formations[0].links;
    assert(links.length === 1 && links[0].fromKind === 'unit' && links[0].toKind === 'eye',
        '阵眼端点连线类型不对：' + JSON.stringify(links));
    return json.formations[0].linksText.join(' | ');
});

check('擦掉端点后连接自动清理（pruneLinks）', () => {
    const doc = F.createDoc(8, 8);
    const f = F.addFormation(doc, { name: '清理', unitCells: [{ row: 1, col: 1 }], attackCells: [{ row: 1, col: 2 }] });
    F.addLink(f, { row: 1, col: 1 }, { row: 1, col: 2 });
    F.toggleCell(f, null, 1, 2);
    const pruned = F.pruneLinks(f);
    assert(pruned === 1 && f.links.length === 0, '应清掉 1 条');
    return '端点被擦 → 连线自动消失';
});

const passed = results.filter(r => r.ok).length;
const failed = results.length - passed;
console.log('\n' + '─'.repeat(46));
console.log('阵型模型测试结果: ' + passed + ' 通过 / ' + failed + ' 失败');
process.exit(failed ? 1 : 0);
