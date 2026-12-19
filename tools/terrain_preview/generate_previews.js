'use strict';
/**
 * 生成地形对比图用的数据（当前生成器 vs FastNoiseLite 方案）。
 * 输出 JSON 给 render_previews.py 画 PNG。
 *
 * 用法：node tools/terrain_preview/generate_previews.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const FastNoiseLite = require('../../utils/FastNoiseLite.js');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'images', 'terrain-preview');
const W = 50;
const H = 30;
const SEEDS = [20261213, 7, 42];

function loadCurrentGenerator() {
    const code = fs.readFileSync(path.join(ROOT, 'map_editor', 'map_generator.js'), 'utf8');
    const ctx = { console, GRID_WIDTH: W, GRID_HEIGHT: H };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(code, ctx, { filename: 'map_generator.js' });
    const generator = ctx.window.MapGenerator || ctx.MapGenerator;
    if (!generator) throw new Error('无法加载 MapGenerator');
    return generator;
}

function clamp01(v) { return Math.max(0, Math.min(1, v)); }
function smoothstep(a, b, x) {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
}

function makeNoise(seed, opts) {
    const n = new FastNoiseLite(seed);
    n.SetNoiseType(FastNoiseLite.NoiseType.OpenSimplex2);
    n.SetFractalType(opts.ridged ? FastNoiseLite.FractalType.Ridged : FastNoiseLite.FractalType.FBm);
    n.SetFractalOctaves(opts.octaves || 5);
    n.SetFractalLacunarity(2.0);
    n.SetFractalGain(0.5);
    n.SetFrequency(opts.frequency || 0.06);
    return n;
}

function falloff(x, y) {
    const nx = (x / (W - 1)) * 2 - 1;
    const ny = (y / (H - 1)) * 2 - 1;
    const edge = Math.max(Math.abs(nx), Math.abs(ny));
    // 只压低最外圈，不要把整张图都压成海
    return 1 - 0.42 * smoothstep(0.72, 1.0, edge);
}

function classify(height, mountain, falloffMask, kind) {
    const h = clamp01(height * falloffMask);
    if (h < 0.24) return { terrain: 'water', height: -2 };
    if (h < 0.31) return { terrain: 'water', height: -1 };
    // ridged 用山脊噪声；普通 FBM 用高度本身的高值当山
    const mountainScore = kind === 'ridged' ? mountain : height;
    const threshold = kind === 'ridged' ? 0.38 : 0.76;
    if (mountainScore > threshold) {
        const t = (mountainScore - threshold) / (1 - threshold);
        const mh = t > 0.62 ? 3 : t > 0.28 ? 2 : 1;
        return { terrain: 'mountain', height: mh };
    }
    if (h > 0.62) return { terrain: 'plains', height: 2 };
    if (h > 0.49) return { terrain: 'plains', height: 1 };
    if (h > 0.37) return { terrain: 'plains', height: 0 };
    return { terrain: 'plains', height: -1 };
}

function generateNoiseVariant(kind, seed) {
    const base = makeNoise(seed, { frequency: 0.045, octaves: 5 });
    const warp = makeNoise(seed + 101, { frequency: 0.025, octaves: 3 });
    const ridge = makeNoise(seed + 202, { frequency: 0.04, octaves: 4, ridged: true });
    const rows = [];
    const stats = { water: 0, plains: 0, mountain: 0 };
    for (let y = 0; y < H; y++) {
        const row = [];
        for (let x = 0; x < W; x++) {
            let wx = x, wy = y;
            if (kind === 'warped' || kind === 'ridged') {
                wx += warp.GetNoise(x, y) * 4.5;
                wy += warp.GetNoise(x + 1000, y + 1000) * 4.5;
            }
            const baseRaw = (base.GetNoise(wx, wy) + 1) / 2;
            const ridgeRaw = ridge.GetNoise(x, y);
            const mountain = kind === 'ridged' ? ridgeRaw : 0;
            const cell = classify(baseRaw, mountain, falloff(x, y), kind);
            row.push(cell);
            if (cell.terrain === 'water') stats.water++;
            else if (cell.terrain === 'mountain') stats.mountain++;
            else stats.plains++;
        }
        rows.push(row);
    }
    return { seed, cells: rows, stats };
}

function currentVariant(generator, seed) {
    const result = generator.generate(seed);
    const stats = { water: 0, plains: 0, mountain: 0 };
    const rows = result.mapData.map(row => row.map(cell => {
        if (cell.terrainType === 'water') stats.water++;
        else if (cell.terrainType === 'mountain') stats.mountain++;
        else stats.plains++;
        return { terrain: cell.terrainType, height: cell.height };
    }));
    return { seed, cells: rows, stats };
}

function main() {
    fs.mkdirSync(OUT, { recursive: true });
    const generator = loadCurrentGenerator();
    const variants = [
        { key: 'current', label: '当前生成器（随机游走 + 台地）' },
        { key: 'fbm', label: 'FastNoiseLite fBm（OpenSimplex2 + 边缘衰减）' },
        { key: 'warped', label: 'FastNoiseLite fBm + 域扭曲' },
        { key: 'ridged', label: 'FastNoiseLite fBm + Ridged 山脉' }
    ].map(v => ({ ...v, seeds: SEEDS.map(seed => v.key === 'current' ? currentVariant(generator, seed) : generateNoiseVariant(v.key, seed)) }));
    const payload = { width: W, height: H, seeds: SEEDS, variants };
    const outFile = path.join(OUT, 'terrain-preview-data.json');
    fs.writeFileSync(outFile, JSON.stringify(payload), 'utf8');
    for (const v of variants) {
        console.log(v.label);
        for (const s of v.seeds) {
            const total = W * H;
            console.log(`  seed ${s.seed}: water ${(s.stats.water / total * 100).toFixed(1)}% / plains ${(s.stats.plains / total * 100).toFixed(1)}% / mountain ${(s.stats.mountain / total * 100).toFixed(1)}%`);
        }
    }
    console.log('data:', outFile);
}

main();
