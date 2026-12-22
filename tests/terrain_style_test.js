#!/usr/bin/env node
/**
 * terrain_style_test.js — 随机地图地形权重 / 经典山地分布 / 长宽 回归（2026-12-20）
 *
 * 覆盖：
 *  - 默认（不传 weights）分布对齐「经典山地1」：以 plains:0 平原为主，高原（plains:1/2）占比很低；
 *  - 可拖拽权重：多水体 / 多平原 / 多高原 / 多山地 / 均匀型 分别把对应占比/分散度拉高；
 *  - 同 seed 可复现、不同权重结果不同、四项总和归一、极端权重安全钳制；
 *  - 自定义长宽（32~72 × 20~48）与基地保护/连通；
 *  - UI 默认值/预设合计 100、尺寸限制与生成器一致。
 */
'use strict';
const H = require('./headless_smoke.js');
const { sandbox } = H.boot();
const TG = H.globalValue(sandbox, 'TerrainGenerator');
let passed = 0, failed = 0;
async function check(name, fn) {
    try { const d = await fn(); passed++; console.log(`  OK    ${name}${d ? ' — ' + d : ''}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name} — ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m || '断言失败'); }
function q(v) { try { return JSON.stringify(v); } catch (_) { return String(v); } }
function basesFor(w, h) {
    const mid = Math.floor(h / 2);
    return [{ row: mid, col: Math.max(3, Math.floor(w * 0.1)), radius: 5 }, { row: mid, col: Math.min(w - 4, Math.floor(w * 0.9)), radius: 5 }];
}
function measure(weights, w = 50, h = 30, seeds = [1009, 2027, 3041, 4057, 5077, 6089, 7103, 8117], options = {}) {
    const bases = basesFor(w, h);
    let water = 0, plains0 = 0, high = 0, mountain = 0, reach = 0, transitions = 0;
    for (const seed of seeds) {
        const g = TG.generate(seed, w, h, Object.assign({ basePositions: bases, weights }, options));
        const a = TG.analyze(g.terrainMap);
        water += a.waterPct; plains0 += a.plains0Pct; high += a.highPlainsPct; mountain += a.mountainPct;
        if (TG.canReach(g.terrainMap, w, h, bases[0], bases[1])) reach++;
        // 相邻格地形变化率：均匀型越高应越大（分散、不扎堆）
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const c = g.terrainMap[y][x], k = c.terrain + ':' + c.height;
            if (x + 1 < w) { if (k !== g.terrainMap[y][x + 1].terrain + ':' + g.terrainMap[y][x + 1].height) transitions++; }
            if (y + 1 < h) { if (k !== g.terrainMap[y + 1][x].terrain + ':' + g.terrainMap[y + 1][x].height) transitions++; }
        }
    }
    const n = seeds.length;
    return { water: water / n, plains0: plains0 / n, high: high / n, mountain: mountain / n, reach, transitions: transitions / n / (w * h * 2), n };
}

(async () => {
    console.log('\n随机地图地形权重 / 经典山地分布测试\n' + '='.repeat(56));

    await check('T1 默认地形（无 weights）对齐经典山地1：平原为主、高平原很低、水体/山地约一成、基地连通', async () => {
        const m = measure(undefined);
        assert(m.reach === m.n, '基地连通失败：' + m.reach + '/' + m.n);
        assert(m.plains0 >= 73 && m.plains0 <= 86, 'plain:0 占比应约 7~8 成，实际 ' + m.plains0.toFixed(1) + '%');
        assert(m.high >= 0.1 && m.high <= 5, '高平原（plains:1/2）应很少（≤5%），实际 ' + m.high.toFixed(2) + '%');
        assert(m.water >= 4 && m.water <= 12, '水体应约 4~12%，实际 ' + m.water.toFixed(1) + '%');
        assert(m.mountain >= 4 && m.mountain <= 13, '山地应约 4~13%，实际 ' + m.mountain.toFixed(1) + '%');
        // 经典山地1：plains:0 79.3% / 高平原 0.1% / 水 8.4% / 山 8.8%
        return `avg: 水 ${m.water.toFixed(1)}% / 平原0 ${m.plains0.toFixed(1)}% / 高原 ${m.high.toFixed(1)}% / 山地 ${m.mountain.toFixed(1)}% / 连通 ${m.reach}/${m.n}（经典山地1：8.4 / 79.3 / 0.1 / 8.8）`;
    });

    await check('T2 预设权重：多水体 / 多平原 / 多高原 / 多山地 各自拉高对应占比', async () => {
        const classic = measure(TG.getPresetWeights('classic'));
        const water = measure(TG.getPresetWeights('water'));
        const plains = measure(TG.getPresetWeights('plains'));
        const high = measure(TG.getPresetWeights('highlands'));
        const mountain = measure(TG.getPresetWeights('mountains'));
        assert(water.water > classic.water + 10, '多水体应显著提高水体：' + water.water.toFixed(1) + ' vs ' + classic.water.toFixed(1));
        assert(plains.plains0 > classic.plains0 + 2 && plains.water < classic.water, '多平原应提高平原0并减少水：' + q({ p: plains.plains0, w: plains.water }));
        assert(high.high > classic.high + 15, '多高原应显著提高高平原：' + high.high.toFixed(1) + ' vs ' + classic.high.toFixed(1));
        assert(mountain.mountain > classic.mountain + 20, '多山地应显著提高山地：' + mountain.mountain.toFixed(1) + ' vs ' + classic.mountain.toFixed(1));
        for (const [name, m] of [['water', water], ['plains', plains], ['highlands', high], ['mountains', mountain]]) {
            assert(m.reach === m.n, name + ' 预设连通失败：' + m.reach + '/' + m.n);
        }
        return `水 ${water.water.toFixed(0)}% / 平原0 ${plains.plains0.toFixed(0)}% / 高原 ${high.high.toFixed(0)}% / 山地 ${mountain.mountain.toFixed(0)}%（默认 ${classic.water.toFixed(0)}/${classic.plains0.toFixed(0)}/${classic.high.toFixed(1)}/${classic.mountain.toFixed(0)}）`;
    });

    await check('T3 均匀型：同一 seed 下相邻格地形变化率显著高于经典权重（更分散、不扎堆），且分布仍成立', async () => {
        const classic = measure(TG.getPresetWeights('classic'));
        const uniform = measure(TG.getPresetWeights('uniform'));
        const lowU = measure(Object.assign({}, TG.getPresetWeights('classic'), { uniform: 0 }));
        const highU = measure(Object.assign({}, TG.getPresetWeights('classic'), { uniform: 100 }));
        assert(highU.transitions > lowU.transitions * 1.5, '均匀型权重应显著提高地形分散度：' + highU.transitions.toFixed(3) + ' vs ' + lowU.transitions.toFixed(3));
        assert(uniform.transitions > classic.transitions * 1.4, '均匀型预设应比经典更分散：' + uniform.transitions.toFixed(3) + ' vs ' + classic.transitions.toFixed(3));
        assert(uniform.reach === uniform.n, '均匀型基地连通失败');
        return `相邻变化率：经典 ${classic.transitions.toFixed(3)} / 均匀预设 ${uniform.transitions.toFixed(3)}；同权重 uniform 0→${lowU.transitions.toFixed(3)}、100→${highU.transitions.toFixed(3)}`;
    });

    await check('T4 权重复现/归一/极端钳制：同 seed 同权重一致；全零回退默认；超限不会出现全水/无平原；自定义高水体生效', async () => {
        const bases = basesFor(50, 30);
        const a = TG.generate(424242, 50, 30, { basePositions: bases, weights: { water: 22, plains: 52, highlands: 8, mountains: 18, uniform: 40 } });
        const b = TG.generate(424242, 50, 30, { basePositions: bases, weights: { water: 22, plains: 52, highlands: 8, mountains: 18, uniform: 40 } });
        assert(q(a.terrainMap) === q(b.terrainMap), '同 seed 同权重结果应完全一致');
        const def = TG.generate(424242, 50, 30, { basePositions: bases });
        assert(q(a.terrainMap) !== q(def.terrainMap), '自定义权重应与默认不同');
        const zeros = TG.generate(7, 50, 30, { basePositions: bases, weights: { water: 0, plains: 0, highlands: 0, mountains: 0, uniform: 35 } });
        const az = TG.analyze(zeros.terrainMap);
        assert(az.plains0Pct > 60, '全零权重应回退默认（平原为主），实际 ' + az.plains0Pct.toFixed(1));
        const extreme = TG.generate(8, 50, 30, { basePositions: bases, weights: { water: 100, plains: 0, highlands: 0, mountains: 0, uniform: 20 } });
        const ae = TG.analyze(extreme.terrainMap);
        assert(ae.plains0Pct >= 5, '全水极端权重应被钳制并保留至少约 12% 平原（含基地/连通），实际 ' + ae.plains0Pct.toFixed(1));
        assert(TG.canReach(extreme.terrainMap, 50, 30, bases[0], bases[1]), '极端权重下基地仍应连通');
        const customHigh = measure({ water: 6, plains: 34, highlands: 38, mountains: 22, uniform: 30 });
        assert(customHigh.high > 15, '自定义多高原权重应提高高平原，实际 ' + customHigh.high.toFixed(1));
        return `同 seed 复现；全零回退默认（平原 ${az.plains0Pct.toFixed(0)}%）；100% 水被钳制后平原 ${ae.plains0Pct.toFixed(0)}% 且连通；自定义高原 ${customHigh.high.toFixed(0)}%`;
    });

    await check('T5 自定义长宽：64×24 / 36×40 / 边界 32×20 与 72×48 均生成正确尺寸且基地连通', async () => {
        const cases = [[64, 24], [36, 40], [32, 20], [72, 48]];
        const out = [];
        for (const [w, h] of cases) {
            const bases = basesFor(w, h);
            const g = TG.generate(20261220 + w, w, h, { basePositions: bases, weights: TG.getPresetWeights('classic') });
            assert(g.terrainMap.length === h && g.terrainMap[0].length === w, `${w}×${h} 尺寸不对`);
            assert(TG.canReach(g.terrainMap, w, h, bases[0], bases[1]), `${w}×${h} 基地不连通`);
            for (const b of bases) {
                const c = g.terrainMap[b.row][b.col];
                assert(c.terrain === 'plains' && c.height === 0, `${w}×${h} 基地安全区不是 plains:0`);
            }
            out.push(w + '×' + h);
        }
        return out.join(' / ') + ' 均正确且连通';
    });

    await check('T6 预设/默认权重与 UI 约定：四项合计 100、尺寸限制与默认值一致、预设标签齐全', async () => {
        const names = ['classic', 'water', 'plains', 'highlands', 'mountains', 'uniform'];
        for (const name of names) {
            const p = TG.PRESETS[name];
            assert(p && p.label && p.weights, '缺少预设 ' + name);
            const sum = p.weights.water + p.weights.plains + p.weights.highlands + p.weights.mountains;
            assert(sum === 100, `${name} 四项权重合计应为 100，实际 ${sum}`);
            assert(p.weights.uniform >= 0 && p.weights.uniform <= 100, `${name}.uniform 超出范围`);
        }
        const dsum = TG.DEFAULT_WEIGHTS.water + TG.DEFAULT_WEIGHTS.plains + TG.DEFAULT_WEIGHTS.highlands + TG.DEFAULT_WEIGHTS.mountains;
        assert(dsum === 100, '默认四项权重合计应为 100，实际 ' + dsum);
        assert(TG.SIZE_LIMITS.defaultWidth === 50 && TG.SIZE_LIMITS.defaultHeight === 30, '默认尺寸应为 50×30');
            // 3.0 大更新：最小地图允许 10×10（最大/默认不变）
            assert(TG.SIZE_LIMITS.minWidth === 10 && TG.SIZE_LIMITS.maxWidth === 72 && TG.SIZE_LIMITS.minHeight === 10 && TG.SIZE_LIMITS.maxHeight === 48, '尺寸限制不对');
        return `预设 ${names.length} 个（四项合计 100）；尺寸 ${TG.SIZE_LIMITS.minWidth}~${TG.SIZE_LIMITS.maxWidth} × ${TG.SIZE_LIMITS.minHeight}~${TG.SIZE_LIMITS.maxHeight}，默认 50×30`;
    });

    console.log('\n' + '─'.repeat(56));
    console.log(`随机地图地形权重测试结果: ${passed} 通过 / ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试脚本异常：', e); process.exit(1); });
