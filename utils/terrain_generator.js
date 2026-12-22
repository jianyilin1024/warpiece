/**
 * TerrainGenerator — 主游戏/地图编辑器共用的噪声地形生成器（2026-12-20 权重版）。
 *
 * 依赖 utils/FastNoiseLite.js（MIT，已 vendored）。
 * 输出与旧生成器兼容的 terrainMap/riverMap/riverDepth。
 *
 * 设计：
 *  - OpenSimplex2 fBm 作为基础海拔，domain warp 让海岸线/山谷更自然；
 *  - Ridged 噪声作为山脊掩码；
 *  - **按权重控制目标占比**（水体 / 平原 / 高原 / 山地），用分位数分配保证“拖多水体就真的更多水”；
 *  - 高度数字不再默认大量堆在高平原（plains:1/2）；默认权重对齐「经典山地1」：
 *    以平原为主（约 8 成），约 8% 水体、9% 山地、少量低地/高原；
 *  - “均匀型”权重（uniform）控制地形分布：越高越用高频/分散的图案，避免大片扎堆；
 *  - 基地半径内强制平原，双方基地之间保证可步行连通。
 *
 * 注意：旧版调用 T.generate(seed, w, h, { basePositions }) 完全兼容；不传 weights 时使用 DEFAULT_WEIGHTS。
 */
const TerrainGenerator = {
    colors: {
        water: { '-2': '#1565C0', '-1': '#42A5F5' },
        plains: { '-1': '#1F5A2E', '0': '#3F8F3F', '1': '#8FB43A', '2': '#C89B45' },
        mountain: { '1': '#7A7A7A', '2': '#555555', '3': '#333333' }
    },

    /** 四项地形权重（0~100；生成时按总和归一为占比；默认值和「经典山地1」的分布对齐） */
    WEIGHT_KEYS: ['water', 'plains', 'highlands', 'mountains'],
    DEFAULT_WEIGHTS: Object.freeze({ water: 8, plains: 82, highlands: 1, mountains: 9, uniform: 35 }),

    /** 可拖拽权重预设（UI 与测试共用；所有预设四项合计 100） */
    PRESETS: Object.freeze({
        classic: {
            label: '经典山地（默认）',
            weights: { water: 8, plains: 82, highlands: 1, mountains: 9, uniform: 35 }
        },
        water: {
            label: '多水体',
            weights: { water: 32, plains: 44, highlands: 4, mountains: 20, uniform: 38 }
        },
        plains: {
            label: '多平原',
            weights: { water: 3, plains: 89, highlands: 5, mountains: 3, uniform: 30 }
        },
        highlands: {
            label: '多高原',
            weights: { water: 5, plains: 36, highlands: 35, mountains: 24, uniform: 38 }
        },
        mountains: {
            label: '多山地',
            weights: { water: 6, plains: 32, highlands: 8, mountains: 54, uniform: 35 }
        },
        uniform: {
            label: '均匀型',
            weights: { water: 12, plains: 54, highlands: 19, mountains: 15, uniform: 100 }
        }
    }),

    /** 地图尺寸可选项（随机地图面板/测试共用；2026-12-22 起最小 10×10，最大不变） */
    SIZE_LIMITS: Object.freeze({
        minWidth: 10, maxWidth: 72, minHeight: 10, maxHeight: 48,
        defaultWidth: 50, defaultHeight: 30
    }),

    cell(terrain, height) {
        return { terrain, height };
    },

    clamp01(v) { return Math.max(0, Math.min(1, v)); },

    smoothstep(a, b, x) {
        const t = this.clamp01((x - a) / (b - a));
        return t * t * (3 - 2 * t);
    },

    makeNoise(seed, frequency, octaves, ridged) {
        const n = new FastNoiseLite(seed);
        n.SetNoiseType(FastNoiseLite.NoiseType.OpenSimplex2);
        n.SetFractalType(ridged ? FastNoiseLite.FractalType.Ridged : FastNoiseLite.FractalType.FBm);
        n.SetFractalOctaves(octaves);
        n.SetFractalLacunarity(2.0);
        n.SetFractalGain(0.5);
        n.SetFrequency(frequency);
        return n;
    },

    /** 读取/合并/限制权重；未知/非数值字段回退默认值。 */
    resolveWeights(weights) {
        const src = (weights && typeof weights === 'object') ? weights : {};
        const out = {};
        for (const key of this.WEIGHT_KEYS) {
            const v = Number(src[key]);
            out[key] = Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : this.DEFAULT_WEIGHTS[key];
        }
        const u = Number(src.uniform);
        out.uniform = Number.isFinite(u) ? Math.max(0, Math.min(100, u)) : this.DEFAULT_WEIGHTS.uniform;
        if (out.water + out.plains + out.highlands + out.mountains <= 0) {
            for (const key of this.WEIGHT_KEYS) out[key] = this.DEFAULT_WEIGHTS[key];
        }
        return out;
    },

    /** 取预设权重副本（未知名称回退 classic）。 */
    getPresetWeights(name) {
        const preset = this.PRESETS[name] || this.PRESETS.classic;
        return Object.assign({}, preset.weights);
    },

    /**
     * 把原始权重变为安全的目标占比：
     *  - 水体 ≤ 36%，山地 ≤ 45%，高原 ≤ 40%，平原至少 12%（避免全水/全山无法游玩；
     *    超出部分回补给平原或按比例压缩）；
     *  - 低地算在平原内部（约占平原的 5%，上限 4.5%）；
     *  - 四项占比之和恒为 1。
     */
    targetShares(weights) {
        const w = this.resolveWeights(weights);
        const sum = w.water + w.plains + w.highlands + w.mountains || 1;
        let water = w.water / sum;
        let highlands = w.highlands / sum;
        let mountains = w.mountains / sum;
        let plains = w.plains / sum;

        // 上限 + 把超出部分先补给平原
        const cap = (v, mx) => {
            if (v > mx) { plains += v - mx; return mx; }
            return v;
        };
        water = cap(water, 0.36);
        mountains = cap(mountains, 0.45);
        highlands = cap(highlands, 0.40);

        // 平原至少 12%：不足时按比例压缩三类非平原
        const minPlains = 0.12;
        if (plains < minPlains) {
            const over = plains; // 当前平原
            const need = minPlains - over;
            const rest = water + highlands + mountains;
            if (rest > 0) {
                const scale = Math.max(0, (rest - need) / rest);
                water *= scale;
                highlands *= scale;
                mountains *= scale;
            }
            plains = Math.max(minPlains, 1 - water - highlands - mountains);
        }
        // 浮点归一，剩余误差给平原
        const total = water + highlands + mountains + plains;
        water /= total; highlands /= total; mountains /= total;
        plains = Math.max(0, 1 - water - highlands - mountains);

        // 「均匀型」权重 > 40 时，除了提高高频分散度，还逐步把地形构成拉向“均衡构成”：
        // 水 12% / 平原 54% / 高原 19% / 山地 15%。默认 35 不受影响，保持经典山地1的分布。
        const uniformBlend = Math.max(0, Math.min(1, (w.uniform - 40) / 60)) * 0.75;
        if (uniformBlend > 0) {
            const target = { water: 0.12, plains: 0.54, highlands: 0.19, mountains: 0.15 };
            water = water * (1 - uniformBlend) + target.water * uniformBlend;
            highlands = highlands * (1 - uniformBlend) + target.highlands * uniformBlend;
            mountains = mountains * (1 - uniformBlend) + target.mountains * uniformBlend;
            plains = Math.max(0.12, 1 - water - highlands - mountains);
        }
        const lowlandShare = Math.min(0.045, Math.max(0.008, plains * 0.05));
        return { water, plains, highlands, mountains, lowlands: lowlandShare, uniform: w.uniform / 100 };
    },

    generate(seed, width, height, options = {}) {
        seed = Number.isFinite(Number(seed)) ? Number(seed) : Math.floor(Math.random() * 1000000);
        // 最小 10×10（与 SIZE_LIMITS / 地图编辑器 MIN_WIDTH/MIN_HEIGHT 一致）
        width = Math.max(10, Math.floor(Number(width) || 50));
        height = Math.max(10, Math.floor(Number(height) || 30));
        const weights = this.resolveWeights(options.weights || options);
        const shares = this.targetShares(weights);

        const base = this.makeNoise(seed, 0.045, 5, false);
        const warp = this.makeNoise(seed + 101, 0.025, 3, false);
        const ridge = this.makeNoise(seed + 202, 0.04, 4, true);
        // 均匀型（uniform）混入的高频细颗粒噪声：越高越分散，越低越保留大片自然带
        const grain = this.makeNoise(seed + 303, 0.16, 3, false);

        const N = width * height;
        const cells = new Array(N);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const wx = x + warp.GetNoise(x, y) * 4.5;
                const wy = y + warp.GetNoise(x + 1000, y + 1000) * 4.5;
                const raw = (base.GetNoise(wx, wy) + 1) / 2;
                const nx = (x / Math.max(1, width - 1)) * 2 - 1;
                const ny = (y / Math.max(1, height - 1)) * 2 - 1;
                const edge = Math.max(Math.abs(nx), Math.abs(ny));
                const falloff = 1 - 0.42 * this.smoothstep(0.72, 1.0, edge);
                const hRaw = this.clamp01(raw * falloff);
                const ridgeNorm = this.clamp01((ridge.GetNoise(x, y) + 1) / 2);
                const grainNorm = this.clamp01((grain.GetNoise(x, y) + 1) / 2);
                const mix = 0.62 * shares.uniform;
                const hScore = this.clamp01(hRaw * (1 - mix) + grainNorm * mix);
                const mBase = ridgeNorm * 0.58 + hRaw * 0.42;
                const mScore = this.clamp01(mBase * (1 - mix * 0.72) + grainNorm * mix * 0.72);
                cells[y * width + x] = { i: y * width + x, x, y, h: hScore, m: mScore };
            }
        }

        const hAsc = cells.slice().sort((a, b) => a.h - b.h || a.i - b.i);
        const mAsc = cells.slice().sort((a, b) => b.m - a.m || a.i - b.i);
        const out = new Array(N).fill(null);

        // 1) 水体：最低海拔的一段；深水/浅水按内部顺序分（约 42% 深水）
        const waterCount = Math.round(N * shares.water);
        for (let k = 0; k < waterCount; k++) {
            const s = hAsc[k];
            out[s.i] = this.cell('water', k < Math.round(waterCount * 0.42) ? -2 : -1);
        }

        // 2) 山地：山脊得分最高的一段（排除已分配水体）；高/中山/低山按内部顺序约 14%/24%/62%
        const mountainCount = Math.round(N * shares.mountains);
        let mc = 0;
        for (let k = 0; k < mAsc.length && mc < mountainCount; k++) {
            const s = mAsc[k];
            if (out[s.i]) continue;
            const frac = mc / Math.max(1, mountainCount);
            out[s.i] = this.cell('mountain', frac < 0.14 ? 3 : (frac < 0.38 ? 2 : 1));
            mc++;
        }

        // 3) 高原（高地 height=1 / 丘陵 height=2）：剩余陆地中海拔最高的一段；其中约 30% 为丘陵
        const highlandCount = Math.round(N * shares.highlands);
        let hc = 0;
        for (let k = hAsc.length - 1; k >= 0 && hc < highlandCount; k--) {
            const s = hAsc[k];
            if (out[s.i]) continue;
            out[s.i] = this.cell('plains', hc < Math.round(highlandCount * 0.3) ? 2 : 1);
            hc++;
        }

        // 4) 低地：剩余陆地中海拔最低的一段（占平原内部的 lowlands 比例）
        const lowlandCount = Math.round(N * shares.lowlands);
        let lc = 0;
        for (let k = 0; k < hAsc.length && lc < lowlandCount; k++) {
            const s = hAsc[k];
            if (out[s.i]) continue;
            out[s.i] = this.cell('plains', -1);
            lc++;
        }

        // 5) 剩余全部为平原（height=0）——默认权重下这是绝对主体（约 7~8 成）
        for (let i = 0; i < N; i++) if (!out[i]) out[i] = this.cell('plains', 0);

        const terrainMap = [];
        for (let y = 0; y < height; y++) {
            const row = [];
            for (let x = 0; x < width; x++) row.push(out[y * width + x]);
            terrainMap.push(row);
        }

        this.removeSpeckles(terrainMap, width, height);
        this.protectBases(terrainMap, width, height, options.basePositions || []);
        this.connectBases(terrainMap, width, height, options.basePositions || []);

        const riverMap = Array.from({ length: height }, () => new Array(width).fill(false));
        const riverDepth = Array.from({ length: height }, () => new Array(width).fill(0));
        return { seed, terrainMap, riverMap, riverDepth, weights, shares };
    },

    /** 统计一张地形图的高度分布（测试/预览工具用；返回计数与百分比） */
    analyze(terrainMap) {
        const counts = {};
        let total = 0;
        for (const row of terrainMap || []) {
            for (const c of row || []) {
                if (!c) continue;
                const key = `${c.terrain}:${c.height}`;
                counts[key] = (counts[key] || 0) + 1;
                total++;
            }
        }
        const percents = {};
        for (const k of Object.keys(counts)) percents[k] = total ? counts[k] * 100 / total : 0;
        const highPlains = (counts['plains:1'] || 0) + (counts['plains:2'] || 0);
        return {
            counts, percents, total,
            highPlainsPct: total ? highPlains * 100 / total : 0,
            plains0Pct: total ? (counts['plains:0'] || 0) * 100 / total : 0,
            waterPct: total ? ((counts['water:-2'] || 0) + (counts['water:-1'] || 0)) * 100 / total : 0,
            mountainPct: total ? ((counts['mountain:1'] || 0) + (counts['mountain:2'] || 0) + (counts['mountain:3'] || 0)) * 100 / total : 0
        };
    },

    /** 去掉孤立单格水/山，避免低分辨率下的“胡椒点”；只处理四面无同类邻格的单格。 */
    removeSpeckles(terrainMap, width, height) {
        const copy = terrainMap.map(row => row.map(c => ({ ...c })));
        const at = (r, c) => (r >= 0 && r < height && c >= 0 && c < width) ? terrainMap[r][c] : null;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const c = terrainMap[y][x];
                const n = [at(y - 1, x), at(y + 1, x), at(y, x - 1), at(y, x + 1)].filter(Boolean);
                if (c.terrain === 'mountain') {
                    const same = n.filter(v => v.terrain === 'mountain').length;
                    if (same < 1) copy[y][x] = this.cell('plains', 0);
                } else if (c.terrain === 'water') {
                    const same = n.filter(v => v.terrain === 'water').length;
                    if (same < 1) copy[y][x] = this.cell('plains', 0);
                }
            }
        }
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) terrainMap[y][x] = copy[y][x];
    },

    protectBases(terrainMap, width, height, bases) {
        for (const b of bases) {
            const radius = Math.max(3, Math.min(5, b.radius || 5));
            for (let dy = -radius; dy <= radius; dy++) {
                for (let dx = -radius; dx <= radius; dx++) {
                    const r = b.row + dy, c = b.col + dx;
                    if (r < 0 || r >= height || c < 0 || c >= width) continue;
                    if (dx * dx + dy * dy > radius * radius) continue;
                    terrainMap[r][c] = this.cell('plains', 0);
                }
            }
        }
    },

    /** 确保双方基地在“高度差≤1”的可步行图上连通；断开时只开一条低干扰走廊 */
    connectBases(terrainMap, width, height, bases) {
        if (!bases || bases.length < 2) return;
        const start = bases[0], target = bases[bases.length - 1];
        if (this.canReach(terrainMap, width, height, start, target)) return;
        let r = start.row, c = start.col;
        let guard = width * height;
        while ((r !== target.row || c !== target.col) && guard-- > 0) {
            const dr = Math.sign(target.row - r);
            const dc = Math.sign(target.col - c);
            if (Math.abs(target.row - r) >= Math.abs(target.col - c) && dr) r += dr;
            else if (dc) c += dc;
            else if (dr) r += dr;
            const cur = terrainMap[r][c];
            if (!cur || cur.terrain === 'mountain' || cur.height <= -2) {
                terrainMap[r][c] = this.cell('plains', 0);
            }
        }
    },

    canReach(terrainMap, width, height, start, target) {
        const key = (r, c) => r * width + c;
        const seen = new Uint8Array(width * height);
        const queue = [[start.row, start.col]];
        seen[key(start.row, start.col)] = 1;
        const passable = (a, b) => Math.abs(a.height - b.height) <= 1;
        while (queue.length) {
            const [r, c] = queue.shift();
            if (r === target.row && c === target.col) return true;
            const cur = terrainMap[r][c];
            for (const [nr, nc] of [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]]) {
                if (nr < 0 || nr >= height || nc < 0 || nc >= width || seen[key(nr, nc)]) continue;
                if (!passable(cur, terrainMap[nr][nc])) continue;
                seen[key(nr, nc)] = 1;
                queue.push([nr, nc]);
            }
        }
        return false;
    }
};

if (typeof globalThis !== 'undefined') globalThis.TerrainGenerator = TerrainGenerator;
if (typeof module !== 'undefined' && module.exports) module.exports = TerrainGenerator;
