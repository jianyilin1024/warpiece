/**
 * TerrainGenerator — 主游戏/地图编辑器共用的噪声地形生成器。
 *
 * 依赖 utils/FastNoiseLite.js（MIT，已 vendored）。
 * 输出与旧生成器兼容的 terrainMap/riverMap/riverDepth。
 *
 * 设计：
 *  - OpenSimplex2 fBm 作为基础海拔
 *  - domain warp 让海岸线/山谷更自然
 *  - Ridged 噪声作为山脊掩码
 *  - 基地半径内强制平原，双方基地之间保证可步行连通
 *  - 不再生成“随机圆形湖泊”；水域来自连续高度场
 */
const TerrainGenerator = {
    colors: {
        water: { '-2': '#1565C0', '-1': '#42A5F5' },
        plains: { '-1': '#1F5A2E', '0': '#3F8F3F', '1': '#8FB43A', '2': '#C89B45' },
        mountain: { '1': '#7A7A7A', '2': '#555555', '3': '#333333' }
    },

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

    generate(seed, width, height, options = {}) {
        seed = Number.isFinite(Number(seed)) ? Number(seed) : Math.floor(Math.random() * 1000000);
        const base = this.makeNoise(seed, 0.045, 5, false);
        const warp = this.makeNoise(seed + 101, 0.025, 3, false);
        const ridge = this.makeNoise(seed + 202, 0.04, 4, true);
        const terrainMap = [];

        for (let y = 0; y < height; y++) {
            const row = [];
            for (let x = 0; x < width; x++) {
                const wx = x + warp.GetNoise(x, y) * 4.5;
                const wy = y + warp.GetNoise(x + 1000, y + 1000) * 4.5;
                const raw = (base.GetNoise(wx, wy) + 1) / 2;
                const nx = (x / Math.max(1, width - 1)) * 2 - 1;
                const ny = (y / Math.max(1, height - 1)) * 2 - 1;
                const edge = Math.max(Math.abs(nx), Math.abs(ny));
                const falloff = 1 - 0.42 * this.smoothstep(0.72, 1.0, edge);
                const h = this.clamp01(raw * falloff);
                const ridgeRaw = ridge.GetNoise(x, y);

                let cell;
                if (h < 0.24) cell = this.cell('water', -2);
                else if (h < 0.31) cell = this.cell('water', -1);
                else if (ridgeRaw > 0.38) {
                    const t = (ridgeRaw - 0.38) / 0.62;
                    cell = this.cell('mountain', t > 0.62 ? 3 : t > 0.28 ? 2 : 1);
                } else if (h > 0.62) cell = this.cell('plains', 2);
                else if (h > 0.49) cell = this.cell('plains', 1);
                else if (h > 0.37) cell = this.cell('plains', 0);
                else cell = this.cell('plains', -1);
                row.push(cell);
            }
            terrainMap.push(row);
        }

        this.removeSpeckles(terrainMap, width, height);
        this.protectBases(terrainMap, width, height, options.basePositions || []);
        this.connectBases(terrainMap, width, height, options.basePositions || []);

        const riverMap = Array.from({ length: height }, () => new Array(width).fill(false));
        const riverDepth = Array.from({ length: height }, () => new Array(width).fill(0));
        return { seed, terrainMap, riverMap, riverDepth };
    },

    /** 去掉单格水/山，避免 50×30 低分辨率下的“胡椒点” */
    removeSpeckles(terrainMap, width, height) {
        const copy = terrainMap.map(row => row.map(c => ({ ...c })));
        const at = (r, c) => (r >= 0 && r < height && c >= 0 && c < width) ? terrainMap[r][c] : null;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const c = terrainMap[y][x];
                const n = [at(y - 1, x), at(y + 1, x), at(y, x - 1), at(y, x + 1)].filter(Boolean);
                if (c.terrain === 'mountain') {
                    const same = n.filter(v => v.terrain === 'mountain').length;
                    if (same < 2) copy[y][x] = this.cell('plains', 1);
                } else if (c.terrain === 'water') {
                    const same = n.filter(v => v.terrain === 'water').length;
                    if (same < 2) copy[y][x] = this.cell('plains', 0);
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
