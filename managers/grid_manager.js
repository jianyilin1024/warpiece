/**
 * GridManager - 网格管理器
 * 负责管理游戏地图格子的渲染、纹理和地形生成
 * 包括山脉、河流、湖泊等地形的程序化生成
 */
class GridManager {
    /**
     * @param {WarPieceGame} game - 游戏主实例
     */
    constructor(game) {
        this.game = game;
        this.renderGridCallCount = 0;
        this.noiseTextures = {};
        this.terrainTextures = {};
        this.initializeTerrainTextures();
        this.initHeightDisplay();
        
        /**
         * 地形类型常量
         */
        this.TERRAIN_TYPES = {
            PLAINS: 'plains',
            WATER: 'water',
            MOUNTAIN: 'mountain'
        };
        
        /**
         * 高度等级范围
         */
        this.HEIGHT_LEVELS = {
            MIN: -2,
            MAX: 3
        };
        
        /**
         * 格子类型配置
         * 定义不同地形和高度组合的属性
         */
        this.CELL_TYPES = [
            { terrain: 'water', height: -2, name: '深水', color: '#1565C0' },
            { terrain: 'water', height: -1, name: '浅水', color: '#42A5F5' },
            { terrain: 'plains', height: -1, name: '低地', color: '#1F5A2E' },
            { terrain: 'plains', height: 0, name: '平原', color: '#3F8F3F' },
            { terrain: 'plains', height: 1, name: '高地', color: '#8FB43A' },
            { terrain: 'plains', height: 2, name: '丘陵', color: '#C89B45' },
            { terrain: 'mountain', height: 1, name: '低山', color: '#757575' },
            { terrain: 'mountain', height: 2, name: '中山', color: '#616161' },
            { terrain: 'mountain', height: 3, name: '高山', color: '#424242' }
        ];

        /**
         * 统一地形规则表（全地形规则的唯一事实来源）
         * 客户端运行时、控制范围、AI、sim 端均引用同一套规则：
         *  - passable: 该地形+高度组合是否可通行
         *  - moveCost: 进入该格消耗的移动步数
         * 规则：通过性只由高度差决定——单位只能进入"比自身高或低 1 个高度（含相等）"的格子；
         *      地形类型不封锁移动（山地/水域在高度窗口内均可通行）；进入所有地形消耗 1 步。
         */
        this.TERRAIN_RULES = {
            'water:-2':   { passable: true, moveCost: 1, name: '深水' },
            'water:-1':   { passable: true, moveCost: 1, name: '浅水' },
            'plains:-1':  { passable: true, moveCost: 1, name: '低地' },
            'plains:0':   { passable: true, moveCost: 1, name: '平原' },
            'plains:1':   { passable: true, moveCost: 1, name: '高地' },
            'plains:2':   { passable: true, moveCost: 1, name: '丘陵' },
            'mountain:1': { passable: true, moveCost: 1, name: '低山' },
            'mountain:2': { passable: true, moveCost: 1, name: '中山' },
            'mountain:3': { passable: true, moveCost: 1, name: '高山' }
        };
    }
    
    
    /** 只控制标签可见性，不改变“高度数字”设置（Shift 临时显示用） */
    _setHeightLabelsVisible(visible) {
        const labels = document.querySelectorAll('.height-label');
        labels.forEach(label => {
            label.style.display = visible ? 'block' : 'none';
        });
    }

    /** 显示偏好与设置面板共用 localStorage['wp.settings.v1']（Shift 临时显示不写入） */
    _persistDisplayPrefs() {
        try {
            if (typeof localStorage === 'undefined') return;
            let prefs = {};
            try { prefs = JSON.parse(localStorage.getItem('wp.settings.v1') || '{}') || {}; } catch (_) { prefs = {}; }
            prefs.heightNumbers = this.heightDisplayActive === true;
            prefs.heightEdges = this.showHeightEdges !== false;
            prefs.gridLines = this.showGridLines !== false;
            localStorage.setItem('wp.settings.v1', JSON.stringify(prefs));
        } catch (_) { /* 隐私模式忽略 */ }
    }

    /**
     * 显示高度标签（同时打开“高度数字”设置）
     */
    showHeightLabels() {
        this.heightDisplayActive = true;
        this._setHeightLabelsVisible(true);
        this._syncStylePanel();
        this._persistDisplayPrefs();
    }
    
    /**
     * 隐藏高度标签（同时关闭“高度数字”设置）
     */
    hideHeightLabels() {
        this.heightDisplayActive = false;
        if (!this.shiftHeightActive) this._setHeightLabelsVisible(false);
        this._syncStylePanel();
        this._persistDisplayPrefs();
    }

    /** 切换高度数字显示（保留给旧调用/脚本） */
    toggleHeightLabels() {
        if (this.heightDisplayActive) this.hideHeightLabels();
        else this.showHeightLabels();
    }

    /** 等高边缘开关 */
    setHeightEdgesVisible(visible) {
        this.showHeightEdges = !!visible;
        this._applyDisplayOptions();
        this._syncStylePanel();
        this._persistDisplayPrefs();
    }

    /** 格线开关 */
    setGridLinesVisible(visible) {
        this.showGridLines = !!visible;
        this._applyDisplayOptions();
        this._syncStylePanel();
        this._persistDisplayPrefs();
    }

    /** 高度数字开关 */
    setHeightNumbersVisible(visible) {
        if (visible) this.showHeightLabels();
        else this.hideHeightLabels();
    }

    /**
     * 等高边缘宽度：固定 3px（旧接口保留，忽略传入参数；不再提供 4/5/6px 选项）
     */
    setHeightEdgeWidth() {
        this.heightEdgeWidth = 3;
        const grid = document.getElementById('game-grid');
        if (grid) this._applyHeightEdges(grid, this.game.gridSizeX, this.game.gridSizeY);
        this._syncStylePanel();
    }

    /** 把显示设置同步到网格 CSS class */
    _applyDisplayOptions() {
        const grid = document.getElementById('game-grid');
        if (!grid) return;
        grid.classList.toggle('no-height-edges', this.showHeightEdges === false);
        grid.classList.toggle('no-grid-lines', this.showGridLines === false);
    }

    /** 同步样式选项卡里的复选框状态 */
    _syncStylePanel() {
        const bind = (id, checked) => {
            const el = document.getElementById(id);
            if (el && el.checked !== checked) el.checked = checked;
        };
        bind('toggle-height-edges', this.showHeightEdges !== false);
        bind('toggle-grid-lines', this.showGridLines !== false);
        bind('toggle-height-numbers', this.heightDisplayActive === true);
    }

    /** 打开样式选项卡 */
    openStylePanel() {
        const panel = document.getElementById('style-panel');
        if (!panel) return;
        this.stylePanelOpen = true;
        panel.classList.add('open');
        panel.setAttribute('aria-hidden', 'false');
        this._syncStylePanel();
    }

    /** 关闭样式选项卡 */
    closeStylePanel() {
        const panel = document.getElementById('style-panel');
        if (!panel) return;
        this.stylePanelOpen = false;
        panel.classList.remove('open');
        panel.setAttribute('aria-hidden', 'true');
    }

    /** H 键：打开/关闭样式选项卡 */
    toggleStylePanel() {
        if (this.stylePanelOpen) this.closeStylePanel();
        else this.openStylePanel();
    }

    /**
     * 初始化地形纹理配置
     * 定义各种地形的颜色变体
     */
    initializeTerrainTextures() {
        this.terrainTextures = {
            plains: [
                { color: '#1F5A2E', name: '深绿色' },
                { color: '#3F8F3F', name: '绿色' },
                { color: '#8FB43A', name: '中绿色' }
            ],
            water: [
                { color: '#1565C0', name: '深蓝色' },
                { color: '#42A5F5', name: '浅蓝色' }
            ],
            mountain: [
                { color: '#3E2723', name: '深褐' },
                { color: '#5D4037', name: '褐色' },
                { color: '#795548', name: '中褐色' },
                { color: '#8D6E63', name: '浅褐色' }
            ]
        };
    }

    /**
     * 创建噪声纹理
     * 为格子生成带有随机噪声的纹理效果
     * @param {string} baseColor - 基础颜色（十六进制）
     * @param {number} noiseRange - 噪声范围
     * @param {number} size - 纹理尺寸
     * @param {number|null} seed - 随机种子，null表示使用真随机
     * @returns {string} 纹理的DataURL
     */
    createNoiseTexture(baseColor, noiseRange, size, seed = null) {
        const cacheKey = `${baseColor}_${noiseRange}_${size}_${seed}`;
        if (seed === null && this.noiseTextures[cacheKey]) {
            return this.noiseTextures[cacheKey];
        }

        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');

        const rgb = {
            r: parseInt(baseColor.slice(1, 3), 16),
            g: parseInt(baseColor.slice(3, 5), 16),
            b: parseInt(baseColor.slice(5, 7), 16)
        };

        const random = this.createRandom(seed);

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const noiseR = (random() - 0.5) * 2 * noiseRange;
                const noiseG = (random() - 0.5) * 2 * noiseRange;
                const noiseB = (random() - 0.5) * 2 * noiseRange;

                const r = Math.max(0, Math.min(255, Math.round(rgb.r + noiseR)));
                const g = Math.max(0, Math.min(255, Math.round(rgb.g + noiseG)));
                const b = Math.max(0, Math.min(255, Math.round(rgb.b + noiseB)));

                ctx.fillStyle = `rgb(${r},${g},${b})`;
                ctx.fillRect(x, y, 1, 1);
            }
        }

        const dataUrl = canvas.toDataURL();
        if (seed === null) {
            this.noiseTextures[cacheKey] = dataUrl;
        }
        return dataUrl;
    }
    
    /**
     * 创建地形纹理
     * 为特定地形类型生成带有装饰效果的纹理
     * @param {string} baseColor - 基础颜色
     * @param {number} noiseRange - 噪声范围
     * @param {number} size - 纹理尺寸
     * @param {string} terrainType - 地形类型
     * @param {number|null} seed - 随机种子
     * @returns {string} 纹理的DataURL
     */
    createTerrainTexture(baseColor, noiseRange, size, terrainType, seed = null) {
        const cacheKey = `${baseColor}_${noiseRange}_${size}_${terrainType}_${seed}`;
        if (seed === null && this.noiseTextures[cacheKey]) {
            return this.noiseTextures[cacheKey];
        }

        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');

        const rgb = {
            r: parseInt(baseColor.slice(1, 3), 16),
            g: parseInt(baseColor.slice(3, 5), 16),
            b: parseInt(baseColor.slice(5, 7), 16)
        };

        const random = this.createRandom(seed);
        
        const hasDecoration = random() < 0.3;

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const noiseR = (random() - 0.5) * 2 * noiseRange;
                const noiseG = (random() - 0.5) * 2 * noiseRange;
                const noiseB = (random() - 0.5) * 2 * noiseRange;

                let r = Math.max(0, Math.min(255, Math.round(rgb.r + noiseR)));
                let g = Math.max(0, Math.min(255, Math.round(rgb.g + noiseG)));
                let b = Math.max(0, Math.min(255, Math.round(rgb.b + noiseB)));

                if (hasDecoration && terrainType === 'mountain' && random() < 0.06) {
                    r = Math.max(0, Math.min(255, r + Math.floor(random() * 60)));
                    g = Math.max(0, Math.min(255, g + Math.floor(random() * 100) + 50));
                    b = Math.max(0, Math.min(255, b + Math.floor(random() * 40)));
                }
                
                if (hasDecoration && terrainType === 'plains' && random() < 0.04) {
                    const colorType = random();
                    if (colorType < 0.4) {
                        r = Math.max(0, Math.min(255, 200 + Math.floor(random() * 55)));
                        g = Math.max(0, Math.min(255, 100 + Math.floor(random() * 50)));
                        b = Math.max(0, Math.min(255, 50 + Math.floor(random() * 50)));
                    } else {
                        r = Math.max(0, Math.min(255, 200 + Math.floor(random() * 55)));
                        g = Math.max(0, Math.min(255, 180 + Math.floor(random() * 50)));
                        b = Math.max(0, Math.min(255, 50 + Math.floor(random() * 50)));
                    }
                }

                ctx.fillStyle = `rgb(${r},${g},${b})`;
                ctx.fillRect(x, y, 1, 1);
            }
        }

        const dataUrl = canvas.toDataURL();
        if (seed === null) {
            this.noiseTextures[cacheKey] = dataUrl;
        }
        return dataUrl;
    }

    /**
     * 创建伪随机数生成器
     * @param {number|null} seed - 随机种子
     * @returns {Function} 随机数生成函数
     */
    createRandom(seed) {
        if (seed === null) {
            return Math.random;
        }
        let s = seed;
        return function() {
            s = (s * 1103515245 + 12345) & 0x7fffffff;
            return s / 0x7fffffff;
        };
    }

    /**
     * 创建带种子的伪随机数生成器
     * @param {number} seed - 随机种子
     * @returns {Function} 随机数生成函数
     */
    seededRandom(seed) {
        return function() {
            seed = (seed * 9301 + 49297) % 233280;
            return seed / 233280;
        };
    }

    /**
     * 生成地形图
     * 程序化生成包含山脉、丘陵、高地、平原、河流和湖泊的完整地形
     * @param {number} seed - 随机种子
     * @param {Array} basePositions - 基地位置数组，用于避开地形生成
     * @returns {Object} 包含terrainMap、riverMap、riverDepth的对象
     */
    generateTerrainMap(seed, basePositions, options = {}) {
        const GRID_WIDTH = this.game.gridSizeX;
        const GRID_HEIGHT = this.game.gridSizeY;
        // 统一使用噪声地形生成器（地图编辑器/运行时同一实现）
        if (typeof TerrainGenerator !== 'undefined') {
            return TerrainGenerator.generate(seed, GRID_WIDTH, GRID_HEIGHT, {
                basePositions: basePositions || [],
                weights: options.weights || (options && options.water != null ? options : undefined)
            });
        }
        const rng = this.seededRandom(seed);
        
        const terrainMap = [];
        for (let y = 0; y < GRID_HEIGHT; y++) {
            terrainMap[y] = new Array(GRID_WIDTH).fill(null);
        }
        
        this.generateMountainRanges(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT);
        this.generateHills(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT);
        this.generateHighlands(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT);
        this.fillRemainingPlains(terrainMap, GRID_WIDTH, GRID_HEIGHT);
        
        const regions = this.findPassableRegions(terrainMap);
        this.connectRegions(regions, terrainMap, rng);
        
        this.ensureMiddleMountainRange(terrainMap, rng);
        this.generateLowlands(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT);
        
        const { riverMap, riverDepth } = this.generateRiversAndLakes(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT);
        
        // 统一规则下的最终连通性保障：
        // connectRegions 只打通山地，且中间山脉/河流湖泊都在其后生成，可能重新封死通道。
        // 因此全部地形生成完毕后，按统一规则（山地 + 深水都不可通行）重新分区并开凿山口/渡口。
        this.ensureGlobalConnectivity(terrainMap, riverMap, riverDepth, rng);
        
        return { terrainMap, riverMap, riverDepth };
    }

    /**
     * 生成山脉
     * @param {Array} terrainMap - 地形图
     * @param {Function} rng - 随机数生成器
     * @param {Array} basePositions - 基地位置
     * @param {number} GRID_WIDTH - 网格宽度
     * @param {number} GRID_HEIGHT - 网格高度
     */
    generateMountainRanges(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT) {
        const numMountainRanges = 3 + Math.floor(rng() * 3);
        
        for (let r = 0; r < numMountainRanges; r++) {
            let startX, startY;
            let attempts = 0;
            do {
                startX = Math.floor(rng() * GRID_WIDTH);
                startY = Math.floor(rng() * GRID_HEIGHT);
                attempts++;
            } while (this.isNearBase(startX, startY, basePositions) && attempts < 50);
            
            const angle = rng() * Math.PI;
            const length = 12 + Math.floor(rng() * 20);
            const width = 1 + Math.floor(rng() * 2);
            
            let x = startX;
            let y = startY;
            let currentAngle = angle;
            let gapCounter = 0;
            let inGap = false;
            let gapLength = 0;
            
            for (let step = 0; step < length; step++) {
                if (x < 0 || x >= GRID_WIDTH || y < 0 || y >= GRID_HEIGHT) break;
                
                if (!inGap) {
                    for (let wy = -width; wy <= width; wy++) {
                        for (let wx = -width; wx <= width; wx++) {
                            const tx = Math.floor(x + wx);
                            const ty = Math.floor(y + wy);
                            if (tx < 0 || tx >= GRID_WIDTH || ty < 0 || ty >= GRID_HEIGHT) continue;
                            
                            if (this.isNearBase(tx, ty, basePositions)) continue;
                            
                            const distFromCenter = Math.sqrt(wx * wx + wy * wy);
                            if (distFromCenter > width) continue;
                            
                            const falloff = 1 - (distFromCenter / (width + 1));
                            const noise = (rng() - 0.5) * 0.3;
                            const heightVal = falloff + noise;
                            
                            if (heightVal > 0.7) {
                                if (!terrainMap[ty][tx] || terrainMap[ty][tx].height < 3) {
                                    terrainMap[ty][tx] = this.CELL_TYPES[8];
                                }
                            } else if (heightVal > 0.4) {
                                if (!terrainMap[ty][tx] || terrainMap[ty][tx].height < 2) {
                                    terrainMap[ty][tx] = this.CELL_TYPES[7];
                                }
                            } else if (heightVal > 0.1) {
                                if (!terrainMap[ty][tx] || terrainMap[ty][tx].height < 1) {
                                    terrainMap[ty][tx] = this.CELL_TYPES[6];
                                }
                            }
                        }
                    }
                    
                    if (rng() < 0.12) {
                        const branchAngle = currentAngle + (rng() - 0.5) * Math.PI * 0.8;
                        const branchLength = 4 + Math.floor(rng() * 8);
                        let bx = x;
                        let by = y;
                        let bAngle = branchAngle;
                        
                        for (let bs = 0; bs < branchLength; bs++) {
                            const btx = Math.floor(bx);
                            const bty = Math.floor(by);
                            
                            if (btx < 0 || btx >= GRID_WIDTH || bty < 0 || bty >= GRID_HEIGHT) break;
                            if (this.isNearBase(btx, bty, basePositions)) break;
                            
                            if (!terrainMap[bty][btx] || terrainMap[bty][btx].height < 2) {
                                const branchHeight = rng();
                                if (branchHeight > 0.5) {
                                    terrainMap[bty][btx] = this.CELL_TYPES[7];
                                } else {
                                    terrainMap[bty][btx] = this.CELL_TYPES[6];
                                }
                            }
                            
                            bAngle += (rng() - 0.5) * 0.4;
                            bx += Math.cos(bAngle);
                            by += Math.sin(bAngle);
                        }
                    }
                    
                    gapCounter++;
                    if (gapCounter > 5 && rng() < 0.15) {
                        inGap = true;
                        gapLength = 2 + Math.floor(rng() * 3);
                        gapCounter = 0;
                    }
                } else {
                    gapLength--;
                    if (gapLength <= 0) {
                        inGap = false;
                    }
                }
                
                currentAngle += (rng() - 0.5) * 0.5;
                x += Math.cos(currentAngle) * 1.5;
                y += Math.sin(currentAngle) * 1.5;
            }
        }
    }

    /**
     * 生成丘陵
     */
    generateHills(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT) {
        const numHills = 10 + Math.floor(rng() * 10);
        for (let i = 0; i < numHills; i++) {
            let cx, cy;
            let attempts = 0;
            do {
                cx = Math.floor(rng() * GRID_WIDTH);
                cy = Math.floor(rng() * GRID_HEIGHT);
                attempts++;
            } while (this.isNearBase(cx, cy, basePositions) && attempts < 30);
            
            const radius = 3 + Math.floor(rng() * 5);
            const aspectX = 0.7 + rng() * 0.6;
            const aspectY = 0.7 + rng() * 0.6;
            const angle = rng() * Math.PI;
            
            for (let dy = -radius * 2; dy <= radius * 2; dy++) {
                for (let dx = -radius * 2; dx <= radius * 2; dx++) {
                    const x = cx + dx;
                    const y = cy + dy;
                    if (x < 0 || x >= GRID_WIDTH || y < 0 || y >= GRID_HEIGHT) continue;
                    if (terrainMap[y][x]) continue;
                    if (this.isNearBase(x, y, basePositions)) continue;
                    
                    const rotDx = dx * Math.cos(angle) - dy * Math.sin(angle);
                    const rotDy = dx * Math.sin(angle) + dy * Math.cos(angle);
                    
                    const dist = Math.sqrt((rotDx / aspectX) ** 2 + (rotDy / aspectY) ** 2);
                    if (dist > radius) continue;
                    
                    const falloff = 1 - (dist / radius);
                    if (falloff > 0.4) {
                        terrainMap[y][x] = this.CELL_TYPES[5];
                    } else if (falloff > 0.2) {
                        terrainMap[y][x] = this.CELL_TYPES[4];
                    }
                }
            }
        }
    }

    /**
     * 生成高地
     */
    generateHighlands(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT) {
        const numHighlands = 12 + Math.floor(rng() * 12);
        for (let i = 0; i < numHighlands; i++) {
            let cx, cy;
            let attempts = 0;
            do {
                cx = Math.floor(rng() * GRID_WIDTH);
                cy = Math.floor(rng() * GRID_HEIGHT);
                attempts++;
            } while (this.isNearBase(cx, cy, basePositions) && attempts < 30);
            
            const radius = 4 + Math.floor(rng() * 6);
            const aspectX = 0.6 + rng() * 0.8;
            const aspectY = 0.6 + rng() * 0.8;
            const angle = rng() * Math.PI;
            
            for (let dy = -radius * 2; dy <= radius * 2; dy++) {
                for (let dx = -radius * 2; dx <= radius * 2; dx++) {
                    const x = cx + dx;
                    const y = cy + dy;
                    if (x < 0 || x >= GRID_WIDTH || y < 0 || y >= GRID_HEIGHT) continue;
                    if (terrainMap[y][x]) continue;
                    if (this.isNearBase(x, y, basePositions)) continue;
                    
                    const rotDx = dx * Math.cos(angle) - dy * Math.sin(angle);
                    const rotDy = dx * Math.sin(angle) + dy * Math.cos(angle);
                    
                    const dist = Math.sqrt((rotDx / aspectX) ** 2 + (rotDy / aspectY) ** 2);
                    if (dist > radius) continue;
                    
                    const falloff = 1 - (dist / radius);
                    if (falloff > 0.3) {
                        terrainMap[y][x] = this.CELL_TYPES[4];
                    }
                }
            }
        }
    }

    /**
     * 填充剩余平原
     */
    fillRemainingPlains(terrainMap, GRID_WIDTH, GRID_HEIGHT) {
        for (let y = 0; y < GRID_HEIGHT; y++) {
            for (let x = 0; x < GRID_WIDTH; x++) {
                if (!terrainMap[y][x]) {
                    terrainMap[y][x] = this.CELL_TYPES[3];
                }
            }
        }
    }

    /**
     * 连接被隔离的区域
     */
    connectRegions(regions, terrainMap, rng) {
        let maxIterations = 10;
        
        while (regions.length > 1 && maxIterations > 0) {
            regions.sort((a, b) => b.length - a.length);
            
            for (let i = 1; i < regions.length; i++) {
                this.createPassage(regions[0], regions[i], terrainMap, rng);
            }
            
            // 重要：必须重新计算分区，否则循环永远基于过期的分区列表，
            // 山脉打通后不会合并，可能留下完全孤立的区域（重构回归，已修复）
            regions = this.findPassableRegions(terrainMap);
            maxIterations--;
        }
    }

    /**
     * 生成低地
     */
    generateLowlands(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT) {
        const numLowlands = 8 + Math.floor(rng() * 8);
        for (let i = 0; i < numLowlands; i++) {
            let cx, cy;
            let attempts = 0;
            do {
                cx = Math.floor(rng() * GRID_WIDTH);
                cy = Math.floor(rng() * GRID_HEIGHT);
                attempts++;
            } while (this.isNearBase(cx, cy, basePositions) && attempts < 30);
            
            const radius = 3 + Math.floor(rng() * 4);
            
            for (let dy = -radius; dy <= radius; dy++) {
                for (let dx = -radius; dx <= radius; dx++) {
                    const x = cx + dx;
                    const y = cy + dy;
                    if (x < 0 || x >= GRID_WIDTH || y < 0 || y >= GRID_HEIGHT) continue;
                    if (this.isNearBase(x, y, basePositions)) continue;
                    
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist > radius) continue;
                    
                    const falloff = 1 - (dist / radius);
                    if (falloff > 0.5 && terrainMap[y][x].terrain === 'plains' && terrainMap[y][x].height <= 0) {
                        terrainMap[y][x] = this.CELL_TYPES[2];
                    }
                }
            }
        }
    }

    /**
     * 生成河流和湖泊
     */
    generateRiversAndLakes(terrainMap, rng, basePositions, GRID_WIDTH, GRID_HEIGHT) {
        const riverMap = [];
        const riverDepth = [];
        for (let y = 0; y < GRID_HEIGHT; y++) {
            riverMap[y] = new Array(GRID_WIDTH).fill(false);
            riverDepth[y] = new Array(GRID_WIDTH).fill(0);
        }
        
        const actualRiverCount = 2 + Math.floor(rng() * 4);
        
        for (let r = 0; r < actualRiverCount; r++) {
            let startX = -1, startY = -1;
            
            for (let attempt = 0; attempt < 100; attempt++) {
                const sx = Math.floor(rng() * GRID_WIDTH);
                const sy = Math.floor(rng() * (GRID_HEIGHT / 2));
                
                if (!this.isNearBase(sx, sy, basePositions) && 
                    (terrainMap[sy][sx].terrain === 'mountain' || 
                    (terrainMap[sy][sx].terrain === 'plains' && terrainMap[sy][sx].height >= 1))) {
                    startX = sx;
                    startY = sy;
                    break;
                }
            }
            
            if (startX < 0) continue;
            
            let x = startX;
            let y = startY;
            let lastDir = 0;
            let depth = 1;
            
            for (let step = 0; step < 100; step++) {
                if (x < 0 || x >= GRID_WIDTH || y < 0 || y >= GRID_HEIGHT) break;
                if (this.isNearBase(x, y, basePositions)) break;
                
                if (riverMap[y][x]) {
                    riverDepth[y][x]++;
                    depth = Math.max(depth, riverDepth[y][x] + 1);
                } else {
                    riverMap[y][x] = true;
                    riverDepth[y][x] = depth;
                }
                
                if (y > GRID_HEIGHT / 2) {
                    depth = Math.max(depth, 2);
                }
                
                if (terrainMap[y][x].terrain === 'plains' && terrainMap[y][x].height <= 0 && step > 10) {
                    if (x > 0 && !this.isNearBase(x - 1, y, basePositions)) {
                        riverMap[y][x - 1] = true;
                        riverDepth[y][x - 1] = Math.max(riverDepth[y][x - 1] || 1, depth);
                    }
                    if (x < GRID_WIDTH - 1 && !this.isNearBase(x + 1, y, basePositions)) {
                        riverMap[y][x + 1] = true;
                        riverDepth[y][x + 1] = Math.max(riverDepth[y][x + 1] || 1, depth);
                    }
                    break;
                }
                
                const dirs = [
                    { dx: 0, dy: 1 },
                    { dx: -1, dy: 1 },
                    { dx: 1, dy: 1 },
                    { dx: -1, dy: 0 },
                    { dx: 1, dy: 0 }
                ];
                
                let bestDir = dirs[0];
                let bestScore = -1;
                
                for (let d = 0; d < dirs.length; d++) {
                    const nx = x + dirs[d].dx;
                    const ny = y + dirs[d].dy;
                    if (nx < 0 || nx >= GRID_WIDTH || ny < 0 || ny >= GRID_HEIGHT) continue;
                    if (this.isNearBase(nx, ny, basePositions)) continue;
                    
                    const cell = terrainMap[ny][nx];
                    let score = 0;
                    
                    if (cell.terrain === 'plains') score += 2;
                    if (cell.terrain === 'mountain') score += 1;
                    
                    score += (2 - cell.height) * 0.5;
                    
                    if (d === lastDir) score += 0.5;
                    
                    if (score > bestScore) {
                        bestScore = score;
                        bestDir = dirs[d];
                    }
                }
                
                lastDir = dirs.findIndex(d => d.dx === bestDir.dx && d.dy === bestDir.dy);
                x += bestDir.dx;
                y += bestDir.dy;
            }
        }
        
        this.generateLakes(terrainMap, riverMap, riverDepth, rng, basePositions, GRID_WIDTH, GRID_HEIGHT);
        
        return { riverMap, riverDepth };
    }

    /**
     * 生成湖泊
     */
    generateLakes(terrainMap, riverMap, riverDepth, rng, basePositions, GRID_WIDTH, GRID_HEIGHT) {
        const numLakes = 1 + Math.floor(rng() * 3);
        for (let l = 0; l < numLakes; l++) {
            let lakeX = -1, lakeY = -1;
            
            for (let attempt = 0; attempt < 50; attempt++) {
                const lx = Math.floor(rng() * GRID_WIDTH);
                const ly = Math.floor(GRID_HEIGHT / 2 + rng() * (GRID_HEIGHT / 2));
                
                if (!this.isNearBase(lx, ly, basePositions) && 
                    terrainMap[ly][lx].terrain === 'plains' && 
                    terrainMap[ly][lx].height <= 0) {
                    lakeX = lx;
                    lakeY = ly;
                    break;
                }
            }
            
            if (lakeX < 0) continue;
            
            const lakeRadius = 2 + Math.floor(rng() * 3);
            
            for (let dy = -lakeRadius; dy <= lakeRadius; dy++) {
                for (let dx = -lakeRadius; dx <= lakeRadius; dx++) {
                    const x = lakeX + dx;
                    const y = lakeY + dy;
                    if (x < 0 || x >= GRID_WIDTH || y < 0 || y >= GRID_HEIGHT) continue;
                    if (this.isNearBase(x, y, basePositions)) continue;
                    
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist <= lakeRadius) {
                        terrainMap[y][x] = this.CELL_TYPES[0];
                        riverMap[y][x] = true;
                        riverDepth[y][x] = 2;
                    }
                }
            }
            
            let rx = lakeX;
            let ry = lakeY - lakeRadius - 1;
            if (ry > 0 && !this.isNearBase(rx, ry, basePositions)) {
                let riverY = ry;
                while (riverY > 0 && !riverMap[riverY][rx]) {
                    if (this.isNearBase(rx, riverY, basePositions)) break;
                    riverMap[riverY][rx] = true;
                    riverDepth[riverY][rx] = 1;
                    riverY--;
                }
            }
        }
    }
    
    /**
     * 检查位置是否靠近基地
     * @param {number} x - X坐标
     * @param {number} y - Y坐标
     * @param {Array} basePositions - 基地位置数组
     * @returns {boolean} 是否靠近基地
     */
    isNearBase(x, y, basePositions) {
        for (const base of basePositions) {
            const dx = x - base.col;
            const dy = y - base.row;
            if (Math.abs(dx) <= base.radius && Math.abs(dy) <= base.radius) {
                return true;
            }
        }
        return false;
    }
    
    /**
     * 确保中间区域有山脉
     * 用于分隔两个玩家的区域
     * @param {Array} terrainMap - 地形图
     * @param {Function} rng - 随机数生成器
     */
    ensureMiddleMountainRange(terrainMap, rng) {
        const GRID_WIDTH = this.game.gridSizeX;
        const GRID_HEIGHT = this.game.gridSizeY;
        const middleColStart = Math.floor(GRID_WIDTH * 0.35);
        const middleColEnd = Math.floor(GRID_WIDTH * 0.65);
        
        for (let col = middleColStart; col < middleColEnd; col++) {
            let hasMountain = false;
            for (let row = 0; row < GRID_HEIGHT; row++) {
                if (terrainMap[row][col] && terrainMap[row][col].terrain === 'mountain') {
                    hasMountain = true;
                    break;
                }
            }
            
            if (!hasMountain) {
                const startRow = Math.floor(GRID_HEIGHT * 0.2 + rng() * GRID_HEIGHT * 0.6);
                const length = 5 + Math.floor(rng() * 10);
                let row = startRow;
                
                for (let step = 0; step < length; step++) {
                    if (row < 0 || row >= GRID_HEIGHT) break;
                    
                    const mountainType = rng() > 0.5 ? this.CELL_TYPES[7] : this.CELL_TYPES[6];
                    terrainMap[row][col] = mountainType;
                    
                    if (rng() < 0.3 && col > 0) {
                        terrainMap[row][col - 1] = mountainType;
                    }
                    if (rng() < 0.3 && col < GRID_WIDTH - 1) {
                        terrainMap[row][col + 1] = mountainType;
                    }
                    
                    row += rng() > 0.5 ? 1 : -1;
                    if (rng() < 0.3) row += rng() > 0.5 ? 1 : -1;
                }
            }
        }
    }
    
    /**
     * 确保水域可访问性
     * 调整水域周围的地形以确保可通行
     */
    ensureWaterAccessibility() {
        const GRID_WIDTH = this.game.gridSizeX;
        const GRID_HEIGHT = this.game.gridSizeY;
        
        for (let y = 0; y < GRID_HEIGHT; y++) {
            for (let x = 0; x < GRID_WIDTH; x++) {
                const cell = this.game.cellData[y][x];
                if (cell.terrainType === 'water' && cell.height <= -1) {
                    const neighbors = [
                        { nx: x - 1, ny: y },
                        { nx: x + 1, ny: y },
                        { nx: x, ny: y - 1 },
                        { nx: x, ny: y + 1 }
                    ];
                    
                    let hasHeight0Neighbor = false;
                    for (const n of neighbors) {
                        if (n.nx < 0 || n.nx >= GRID_WIDTH || n.ny < 0 || n.ny >= GRID_HEIGHT) continue;
                        const neighbor = this.game.cellData[n.ny][n.nx];
                        if (neighbor.terrainType !== 'water' && neighbor.height === 0) {
                            hasHeight0Neighbor = true;
                            break;
                        }
                    }
                    
                    if (!hasHeight0Neighbor) {
                        for (const n of neighbors) {
                            if (n.nx < 0 || n.nx >= GRID_WIDTH || n.ny < 0 || n.ny >= GRID_HEIGHT) continue;
                            const neighbor = this.game.cellData[n.ny][n.nx];
                            if (neighbor.terrainType === 'plains' && neighbor.height >= 1) {
                                this.game.cellData[n.ny][n.nx] = {
                                    terrainType: 'plains',
                                    height: 0,
                                    states: []
                                };
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
    
    /**
     * 查找可通行区域
     * 使用洪水填充算法找到所有非山脉的连通区域
     * @param {Array} terrainMap - 地形图
     * @returns {Array} 可通行区域数组
     */
    findPassableRegions(terrainMap) {
        const GRID_WIDTH = this.game.gridSizeX;
        const GRID_HEIGHT = this.game.gridSizeY;
        
        const visited = [];
        for (let y = 0; y < GRID_HEIGHT; y++) {
            visited[y] = new Array(GRID_WIDTH).fill(false);
        }
        
        const regions = [];
        
        for (let y = 0; y < GRID_HEIGHT; y++) {
            for (let x = 0; x < GRID_WIDTH; x++) {
                if (visited[y][x]) continue;
                if (terrainMap[y][x].terrain === 'mountain') continue;
                
                const region = [];
                const queue = [{x, y}];
                visited[y][x] = true;
                
                while (queue.length > 0) {
                    const curr = queue.shift();
                    region.push(curr);
                    
                    const neighbors = [
                        {x: curr.x - 1, y: curr.y},
                        {x: curr.x + 1, y: curr.y},
                        {x: curr.x, y: curr.y - 1},
                        {x: curr.x, y: curr.y + 1}
                    ];
                    
                    for (const n of neighbors) {
                        if (n.x < 0 || n.x >= GRID_WIDTH || n.y < 0 || n.y >= GRID_HEIGHT) continue;
                        if (visited[n.y][n.x]) continue;
                        if (terrainMap[n.y][n.x].terrain === 'mountain') continue;
                        
                        visited[n.y][n.x] = true;
                        queue.push(n);
                    }
                }
                
                if (region.length > 0) {
                    regions.push(region);
                }
            }
        }
        
        return regions;
    }
    
    /**
     * 创建通道
     * 在两个区域之间创建通道，打通山脉阻隔
     * @param {Array} region1 - 第一个区域
     * @param {Array} region2 - 第二个区域
     * @param {Array} terrainMap - 地形图
     * @param {Function} rng - 随机数生成器
     */
    createPassage(region1, region2, terrainMap, rng) {
        let minDist = Infinity;
        let bestPair = null;
        
        const sampleSize = Math.min(50, region1.length, region2.length);
        const sample1 = region1.slice(0, sampleSize);
        const sample2 = region2.slice(0, sampleSize);
        
        for (const p1 of sample1) {
            for (const p2 of sample2) {
                const dist = Math.abs(p1.x - p2.x) + Math.abs(p1.y - p2.y);
                if (dist < minDist) {
                    minDist = dist;
                    bestPair = {p1, p2};
                }
            }
        }
        
        if (!bestPair) return;
        
        let x = bestPair.p1.x;
        let y = bestPair.p1.y;
        const targetX = bestPair.p2.x;
        const targetY = bestPair.p2.y;
        
        while (x !== targetX || y !== targetY) {
            if (terrainMap[y][x].terrain === 'mountain') {
                terrainMap[y][x] = this.CELL_TYPES[3];
            }
            
            const dx = targetX - x;
            const dy = targetY - y;
            
            const moveX = dx !== 0 && (dy === 0 || rng() < 0.5 + (Math.abs(dx) / (Math.abs(dx) + Math.abs(dy)) - 0.5));
            
            if (moveX && dx !== 0) {
                x += dx > 0 ? 1 : -1;
            } else if (dy !== 0) {
                y += dy > 0 ? 1 : -1;
            }
        }
        
        if (terrainMap[targetY] && terrainMap[targetY][targetX] && terrainMap[targetY][targetX].terrain === 'mountain') {
            terrainMap[targetY][targetX] = this.CELL_TYPES[3];
        }
    }

    /**
     * 统一规则下的格子判定（最终连通性保障使用）
     * 通过性只由高度差决定：地形类型不封锁，高度一律用原始绝对高度
     * （河流/湖泊取 -1 浅水 / -2 深水，深水与平原 0 差 2，自然不可直达）
     */
    _cellBlockInfo(terrainMap, riverMap, riverDepth, r, c) {
        const cell = terrainMap[r][c];
        // 注意：河流标记优先于 terrainMap（河流流经山地的格在渲染时是浅水）
        const isRiver = riverMap[r] && riverMap[r][c];
        if (isRiver) {
            const depth = (riverDepth[r] && riverDepth[r][c]) || 1;
            return { blocked: false, height: depth >= 2 ? -2 : -1 };
        }
        return { blocked: false, height: cell.height };
    }

    /**
     * 查找可通行区域（统一规则版）
     * 相邻格高度差 ≤ 1（含上下双向）即可互通，与运行时移动规则完全一致
     */
    findPassableRegionsFull(terrainMap, riverMap, riverDepth) {
        const GRID_WIDTH = this.game.gridSizeX;
        const GRID_HEIGHT = this.game.gridSizeY;

        const info = (r, c) => this._cellBlockInfo(terrainMap, riverMap, riverDepth, r, c);

        const visited = [];
        for (let y = 0; y < GRID_HEIGHT; y++) {
            visited[y] = new Array(GRID_WIDTH).fill(false);
        }

        const regions = [];

        for (let y = 0; y < GRID_HEIGHT; y++) {
            for (let x = 0; x < GRID_WIDTH; x++) {
                if (visited[y][x]) continue;
                if (info(y, x).blocked) continue;

                const region = [];
                const queue = [{x, y}];
                visited[y][x] = true;

                while (queue.length > 0) {
                    const curr = queue.shift();
                    region.push(curr);
                    const curH = info(curr.y, curr.x).height;

                    const neighbors = [
                        {x: curr.x - 1, y: curr.y},
                        {x: curr.x + 1, y: curr.y},
                        {x: curr.x, y: curr.y - 1},
                        {x: curr.x, y: curr.y + 1}
                    ];

                    for (const n of neighbors) {
                        if (n.x < 0 || n.x >= GRID_WIDTH || n.y < 0 || n.y >= GRID_HEIGHT) continue;
                        if (visited[n.y][n.x]) continue;
                        const ni = info(n.y, n.x);
                        if (ni.blocked) continue;
                        if (Math.abs(ni.height - curH) > 1) continue; // 高度差 > 1（上下双向）不可通行

                        visited[n.y][n.x] = true;
                        queue.push(n);
                    }
                }

                if (region.length > 0) {
                    regions.push(region);
                }
            }
        }

        return regions;
    }

    /**
     * 创建通道（统一规则版）
     * 打通山地（→ 平原）、深水（→ 浅水渡口），并削平上行高度差 > 1 的高度墙，
     * 保证开凿出的走廊完全可步行
     */
    createFullPassage(region1, region2, terrainMap, riverMap, riverDepth, rng) {
        let minDist = Infinity;
        let bestPair = null;

        const sampleSize = Math.min(50, region1.length, region2.length);
        const sample1 = region1.slice(0, sampleSize);
        const sample2 = region2.slice(0, sampleSize);

        for (const p1 of sample1) {
            for (const p2 of sample2) {
                const dist = Math.abs(p1.x - p2.x) + Math.abs(p1.y - p2.y);
                if (dist < minDist) {
                    minDist = dist;
                    bestPair = {p1, p2};
                }
            }
        }

        if (!bestPair) return;

        // 注意：CELL_TYPES 是共享对象，只能整体替换，不能修改其 height/terrain
        const plainsAt = (h) => ({ terrain: 'plains', height: h, name: '平原', color: '#3F8F3F' });

        // 返回钳制后的高度（保证走廊每步与上一步高度差 ≤ 1，双向可步行）
        const carve = (x, y, curHeight) => {
            const cell = terrainMap[y][x];
            const isRiver = riverMap[y] && riverMap[y][x];
            let effHeight = isRiver
                ? (((riverDepth[y] && riverDepth[y][x]) || 1) >= 2 ? -2 : -1)
                : cell.height;
            // 高度墙双向钳制：走廊格高度钳到上一步 ±1（削高或抬低），
            // 否则向下坡方向行走时不会修整，走廊变成单向通道
            if (curHeight !== null) {
                if (effHeight > curHeight + 1) effHeight = curHeight + 1;
                if (effHeight < curHeight - 1) effHeight = curHeight - 1;
            }
            if (isRiver || cell.terrain === 'water') {
                if (effHeight >= 0) {
                    // 走廊从高地走进水域：把水面填成平地渡口（保证与两侧高度差 ≤ 1）
                    const h = Math.max(-1, Math.min(2, effHeight));
                    if (isRiver) riverMap[y][x] = false;
                    terrainMap[y][x] = plainsAt(h);
                    return h;
                }
                // 水域走廊：深水渡口 → 浅水（保持水域类型，高度 -2 → -1）
                if (isRiver) {
                    riverDepth[y][x] = effHeight === -1 ? 1 : 2;
                } else {
                    terrainMap[y][x] = effHeight === -1 ? this.CELL_TYPES[1] : this.CELL_TYPES[0];
                }
                return effHeight;
            }
            if (effHeight !== cell.height) {
                // 削山为山口 / 抬低为平地：走廊格换为钳制高度的平原
                const h = Math.max(-1, Math.min(2, effHeight));
                terrainMap[y][x] = plainsAt(h);
                return h;
            }
            return effHeight;
        };

        let x = bestPair.p1.x;
        let y = bestPair.p1.y;
        const targetX = bestPair.p2.x;
        const targetY = bestPair.p2.y;
        let curHeight = null;

        while (x !== targetX || y !== targetY) {
            curHeight = carve(x, y, curHeight);

            const dx = targetX - x;
            const dy = targetY - y;

            const moveX = dx !== 0 && (dy === 0 || rng() < 0.5 + (Math.abs(dx) / (Math.abs(dx) + Math.abs(dy)) - 0.5));

            if (moveX && dx !== 0) {
                x += dx > 0 ? 1 : -1;
            } else if (dy !== 0) {
                y += dy > 0 ? 1 : -1;
            }
        }

        if (terrainMap[targetY] && terrainMap[targetY][targetX]) {
            carve(targetX, targetY, curHeight);
        }
    }

    /**
     * 全局连通性保障（统一规则）
     * 对每个孤立区域开凿山口/渡口，确保地图任意两区域（含两基地区域）可步行互通
     */
    ensureGlobalConnectivity(terrainMap, riverMap, riverDepth, rng) {
        let regions = this.findPassableRegionsFull(terrainMap, riverMap, riverDepth);
        let maxIterations = 10;

        while (regions.length > 1 && maxIterations > 0) {
            regions.sort((a, b) => b.length - a.length);

            for (let i = 1; i < regions.length; i++) {
                this.createFullPassage(regions[0], regions[i], terrainMap, riverMap, riverDepth, rng);
            }

            regions = this.findPassableRegionsFull(terrainMap, riverMap, riverDepth);
            maxIterations--;
        }
    }

    /**
     * 创建格子数据
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @returns {Object} 格子数据对象
     */
    createCellData(row, col) {
        return {
            row: row,
            col: col,
            terrainType: this.TERRAIN_TYPES.PLAINS,
            height: 0,
            states: []
        };
    }

    /**
     * 获取地形颜色
     * @param {string} terrainType - 地形类型
     * @returns {string} 颜色值
     */
    getTerrainColor(terrainType) {
        const textures = this.terrainTextures[terrainType];
        if (!textures || textures.length === 0) {
            return '#1F5A2E';
        }
        return textures[0].color;
    }

    _buildColorCache() {
        if (this._colorCache) return this._colorCache;
        const colorCache = {};
        for (const cellType of this.CELL_TYPES) {
            if (cellType.terrain === 'mountain') {
                colorCache[cellType.color] = this.createTerrainTexture(cellType.color, 10, 30, 'mountain', null);
            } else if (cellType.terrain === 'plains') {
                colorCache[cellType.color] = this.createTerrainTexture(cellType.color, 10, 30, 'plains', null);
            } else {
                colorCache[cellType.color] = this.createNoiseTexture(cellType.color, 10, 30, null);
            }
        }
        colorCache['#1565C0'] = this.createNoiseTexture('#1565C0', 10, 30, null);
        colorCache['#42A5F5'] = this.createNoiseTexture('#42A5F5', 10, 30, null);
        this._colorCache = colorCache;
        return colorCache;
    }

    _createCellElement(row, col, terrain, height, color, colorCache) {
        const cell = document.createElement('div');
        cell.className = 'cell';
        if (terrain === 'water') cell.classList.add('terrain-water');
        cell.dataset.row = row;
        cell.dataset.col = col;

        cell.style.backgroundImage = `url(${colorCache[color] || colorCache['#1F5A2E']})`;
        cell.style.backgroundSize = 'cover';
        cell.style.opacity = '1';

        const heightLabel = document.createElement('div');
        heightLabel.className = 'height-label';
        heightLabel.textContent = height;
        // 2026-12-20：高度数字移到格子右下角，去掉深色衬底；小号、低对比，尽量不抢地形与单位的视觉注意力
        heightLabel.style.cssText = 'position:absolute;right:3px;bottom:1px;left:auto;top:auto;transform:none;' +
            'pointer-events:none;z-index:3;display:' + (this.heightDisplayActive ? 'block' : 'none') + ';';
        cell.appendChild(heightLabel);

        return cell;
    }

    renderGrid() {
        const gridElement = domCache.get('game-grid');
        gridElement.innerHTML = '';

        const GRID_WIDTH = this.game.gridSizeX;
        const GRID_HEIGHT = this.game.gridSizeY;

        

        // 根据实际网格尺寸设置 CSS grid-template（覆盖 styles/grid.css 中的固定 50×30）
        const cellSize = GAME_CONFIG.GRID.CELL_SIZE || 30;
        const gap = GAME_CONFIG.GRID.GAP || 1;
        // 把间距并入格宽（track = CELL_SIZE + GAP = 32），gap=0：
        // 相邻格边界直接贴合，等高边缘才能紧贴格子分界线，不再被 gap/border 隔开。
        const track = cellSize + gap;
        gridElement.style.gridTemplateColumns = `repeat(${GRID_WIDTH}, ${track}px)`;
        gridElement.style.gridTemplateRows = `repeat(${GRID_HEIGHT}, ${track}px)`;
        gridElement.style.gap = '0px';

        let basePositions;
        if (this.game.gameMode === 'deployment') {
            basePositions = [];
        } else {
            const midRow = Math.floor(GRID_HEIGHT / 2);
            const p1Col = Math.max(3, Math.floor(GRID_WIDTH * 0.1));
            const p2Col = Math.min(GRID_WIDTH - 4, Math.floor(GRID_WIDTH * 0.9));
            basePositions = [
                { row: midRow, col: p1Col, radius: 5 },
                { row: midRow, col: p2Col, radius: 5 }
            ];
        }

        // 随机地图设置（未读取存档/地图时）：种子/长宽/权重来自模式选择页；默认权重对齐经典山地1
        const mapOpts = this.game.randomMapOptions || {};
        const seed = (mapOpts.seed != null && Number.isFinite(Number(mapOpts.seed)))
            ? Number(mapOpts.seed)
            : Math.floor(Math.random() * 1000000000);
        this.game._lastTerrainSeed = seed;
        this.game._lastTerrainWeights = mapOpts.weights ? Object.assign({}, mapOpts.weights) : null;
        const { terrainMap, riverMap, riverDepth } = this.generateTerrainMap(seed, basePositions, mapOpts);

        const colorCache = this._buildColorCache();

        this.game.grid = [];
        this.game.cellData = [];
        if (this.game.unitRegistry) {
            this.game.unitRegistry.clear();
        } else {
            this.game.aliveUnits = new Set();
        }
        this.game.deadUnits = new Set();

        const fragment = document.createDocumentFragment();

        // 第一阶段：仅构建纯数据（grid + cellData），暂不渲染 DOM
        for (let row = 0; row < GRID_HEIGHT; row++) {
            this.game.grid[row] = [];
            this.game.cellData[row] = [];
            for (let col = 0; col < GRID_WIDTH; col++) {
                const cellType = terrainMap[row][col];
                const isRiver = riverMap[row][col];
                const rDepth = riverDepth[row][col];

                let terrain, height;
                if (isRiver) {
                    terrain = 'water';
                    height = rDepth >= 2 ? -2 : -1;
                } else {
                    terrain = cellType.terrain;
                    height = cellType.height;
                }

                this.game.grid[row][col] = null;
                this.game.cellData[row][col] = {
                    row, col,
                    terrainType: terrain,
                    height,
                    states: []
                };
            }
        }

        // 第二阶段：在数据阶段修正水域可达性（必须在渲染前，否则 DOM 与数据不同步）
        this.ensureWaterAccessibility();

        // 第三阶段：按修正后的 cellData 渲染 DOM
        for (let row = 0; row < GRID_HEIGHT; row++) {
            for (let col = 0; col < GRID_WIDTH; col++) {
                const cd = this.game.cellData[row][col];

                let color;
                if (cd.terrainType === 'water') {
                    color = cd.height <= -2 ? '#1565C0' : '#42A5F5';
                } else {
                    const ct = this.CELL_TYPES.find(c => c.terrain === cd.terrainType && c.height === cd.height);
                    color = ct ? ct.color : '#1F5A2E';
                }

                const cell = this._createCellElement(row, col, cd.terrainType, cd.height, color, colorCache);
                cell.id = `cell-${row}-${col}`;
                fragment.appendChild(cell);
            }
        }
        gridElement.appendChild(fragment);
        this._applyGridLines(gridElement, GRID_WIDTH, GRID_HEIGHT);
        this._applyHeightEdges(gridElement, GRID_WIDTH, GRID_HEIGHT);
        this._applyDisplayOptions();
        // 新随机地图的列×行可能在管理器构造后才确定（如紧凑模式 32×32）：
        // 重建格子后同步 #map-container 尺寸，避免沿用默认 50×30 的 1600×960 露出绿色幕布。
        this._syncMapContainerSize();
    }

    /** 让 #map-container / 滚筒投影跟随当前 gridSizeX×gridSizeY（无投影管理器时静默跳过） */
    _syncMapContainerSize() {
        const pm = this.game && this.game.projectionManager;
        if (pm && typeof pm.syncMapSize === 'function') {
            try {
                pm.syncMapSize();
            } catch (err) {
                console.warn('[Grid] 同步地图容器尺寸失败:', err && err.message);
            }
        }
    }

    /** 格子基础色（与 CELL_TYPES / 水域色一致） */
    _cellBaseColor(cd) {
        if (!cd) return '#3F8F3F';
        if (cd.terrainType === 'water') return cd.height <= -2 ? '#1565C0' : '#42A5F5';
        const ct = this.CELL_TYPES.find(c => c.terrain === cd.terrainType && c.height === cd.height);
        return ct ? ct.color : '#3F8F3F';
    }

    /** 取更暗的那个基础色（按感知亮度），保证相邻异色格共用最深的线 */
    _darkerColor(a, b) {
        const lum = (hex) => {
            const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
            if (!m) return 0;
            return 0.2126 * parseInt(m[1], 16) + 0.7152 * parseInt(m[2], 16) + 0.0722 * parseInt(m[3], 16);
        };
        return lum(a) <= lum(b) ? a : b;
    }

    /** 把基础色压暗为格线色（比当前格稍深，而不是纯黑） */
    _gridLineColor(a, b) {
        const base = b ? this._darkerColor(a, b) : a;
        const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(base || '');
        if (!m) return '#0f172a';
        const k = 0.58;
        const c = (v) => Math.max(0, Math.round(parseInt(v, 16) * k)).toString(16).padStart(2, '0');
        return '#' + c(m[1]) + c(m[2]) + c(m[3]);
    }

    /**
     * 格线：每格只画上/左两条 1px 线（最后一行补下、最后一列补右），
     * 相邻格共用一条线；异色相邻时取两边基础色里更暗的那个再压暗。
     */
    _applyGridLines(gridElement, width, height) {
        if (!gridElement || !this.game.cellData) return;
        const cells = gridElement.children;
        for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
                const cd = this.game.cellData[row] && this.game.cellData[row][col];
                const cell = cells[row * width + col];
                if (!cd || !cell || cd.terrainType === 'water') continue;
                const color = this._cellBaseColor(cd);
                const above = row > 0 ? this.game.cellData[row - 1] && this.game.cellData[row - 1][col] : null;
                const left = col > 0 ? this.game.cellData[row] && this.game.cellData[row][col - 1] : null;
                const aboveWater = !!(above && above.terrainType === 'water');
                const leftWater = !!(left && left.terrainType === 'water');
                // 水域内/水岸线一律不画；land 朝水的那一侧也跳过
                if (!aboveWater) {
                    cell.style.setProperty('--grid-top-w', '1px');
                    cell.style.setProperty('--grid-top-c', this._gridLineColor(color, above ? this._cellBaseColor(above) : null));
                } else {
                    cell.style.setProperty('--grid-top-w', '0px');
                }
                if (!leftWater) {
                    cell.style.setProperty('--grid-left-w', '1px');
                    cell.style.setProperty('--grid-left-c', this._gridLineColor(color, left ? this._cellBaseColor(left) : null));
                } else {
                    cell.style.setProperty('--grid-left-w', '0px');
                }
                if (row === height - 1) {
                    cell.style.setProperty('--grid-bottom-w', '1px');
                    cell.style.setProperty('--grid-bottom-c', this._gridLineColor(color));
                }
                if (col === width - 1) {
                    cell.style.setProperty('--grid-right-w', '1px');
                    cell.style.setProperty('--grid-right-c', this._gridLineColor(color));
                }
            }
        }
    }

    /**
     * 等高边缘：统一左上角光照。
     * - 高侧朝上/左（迎光）：亮边；朝下/右（背光）：暗边
     * - 低侧朝高处（崖底阴影）：暗边
     * - 陆地与水域交界：保留海岸等高边（只画在陆地一侧，水域内部仍零边线）
     * - 水域-水域：不画
     */
    _applyHeightEdges(gridElement, width, height) {
        if (!gridElement || !this.game.cellData) return;
        const cells = gridElement.children;
        const setEdge = (cell, side, kind) => {
            if (!cell) return;
            cell.classList.add('has-height-edge');
            cell.style.setProperty(`--edge-${side}-w`, '3px');
            cell.style.setProperty(`--edge-${side}-c`, kind === 'light' ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.86)');
        };
        for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
                const cd = this.game.cellData[row] && this.game.cellData[row][col];
                if (!cd || cd.terrainType === 'water') continue;
                const cell = cells[row * width + col];
                if (!cell) continue;

                const neighbors = [
                    ['top', row - 1, col],
                    ['bottom', row + 1, col],
                    ['left', row, col - 1],
                    ['right', row, col + 1]
                ];
                for (const [side, nr, nc] of neighbors) {
                    if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
                    const n = this.game.cellData[nr] && this.game.cellData[nr][nc];
                    if (!n) continue;

                    if (n.terrainType === 'water') {
                        // 海岸线：陆地一侧保留等高边（陆地视为高侧；迎光面亮、背光面暗）
                        const lit = side === 'top' || side === 'left';
                        setEdge(cell, side, lit ? 'light' : 'dark');
                        continue;
                    }
                    if (n.height === cd.height) continue;
                    if (cd.height > n.height) {
                        // 高的一侧：迎光面（上/左）亮，背光面（下/右）暗
                        const lit = side === 'top' || side === 'left';
                        setEdge(cell, side, lit ? 'light' : 'dark');
                    } else {
                        // 低的一侧：崖底/投影，统一暗边
                        setEdge(cell, side, 'dark');
                    }
                }
            }
        }
    }

    /**
     * 获取格子数据
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @returns {Object|null} 格子数据对象
     */
    getCellData(row, col) {
        // 滚筒地图：列包装
        if (this.game.scrollingMap && this.game.ncol) col = this.game.ncol(col);
        if (this.game.cellData && this.game.cellData[row] && this.game.cellData[row][col]) {
            return this.game.cellData[row][col];
        }
        return null;
    }

    /**
     * 设置地形类型
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @param {string} terrainType - 地形类型
     */
    setTerrainType(row, col, terrainType) {
        const cellData = this.getCellData(row, col);
        if (cellData) {
            cellData.terrainType = terrainType;
        }
    }

    /**
     * 设置高度
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @param {number} height - 高度值
     */
    setHeight(row, col, height) {
        const cellData = this.getCellData(row, col);
        if (cellData) {
            cellData.height = Math.max(this.HEIGHT_LEVELS.MIN, Math.min(this.HEIGHT_LEVELS.MAX, height));
        }
    }

    /**
     * 添加格子状态
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @param {string} state - 状态名称
     */
    addState(row, col, state) {
        const cellData = this.getCellData(row, col);
        if (cellData && !cellData.states.includes(state)) {
            cellData.states.push(state);
        }
    }

    /**
     * 移除格子状态
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @param {string} state - 状态名称
     */
    removeState(row, col, state) {
        const cellData = this.getCellData(row, col);
        if (cellData) {
            cellData.states = cellData.states.filter(s => s !== state);
        }
    }

    /**
     * 检查格子是否有指定状态
     * @param {number} row - 行号
     * @param {number} col - 列号
     * @param {string} state - 状态名称
     * @returns {boolean} 是否有该状态
     */
    hasState(row, col, state) {
        const cellData = this.getCellData(row, col);
        return cellData ? cellData.states.includes(state) : false;
    }

    setGridData(gridData) {
        const gridElement = domCache.get('game-grid');
        gridElement.innerHTML = '';

        // 根据加载的地图尺寸设置 CSS grid-template（覆盖 styles/grid.css 中的固定 50×30）
        const rows = gridData.length;
        const cols = rows > 0 ? gridData[0].length : 0;
        const cellSize = GAME_CONFIG.GRID.CELL_SIZE || 30;
        const gap = GAME_CONFIG.GRID.GAP || 1;
        const track = cellSize + gap;
        gridElement.style.gridTemplateColumns = `repeat(${cols}, ${track}px)`;
        gridElement.style.gridTemplateRows = `repeat(${rows}, ${track}px)`;
        gridElement.style.gap = '0px';

        const colorCache = this._buildColorCache();

        this.game.cellData = [];
        this.game.grid = [];
        if (this.game.unitRegistry) {
            this.game.unitRegistry.clear();
        } else {
            this.game.aliveUnits = new Set();
        }
        this.game.deadUnits = new Set();

        const fragment = document.createDocumentFragment();
        for (let row = 0; row < gridData.length; row++) {
            this.game.cellData[row] = [];
            this.game.grid[row] = [];

            for (let col = 0; col < cols; col++) {
                const src = gridData[row][col];

                let color;
                const terrain = src.terrainType || 'plains';
                const height = src.height || 0;

                if (terrain === 'water') {
                    color = height <= -2 ? '#1565C0' : '#42A5F5';
                } else if (terrain === 'mountain') {
                    const ct = this.CELL_TYPES.find(c => c.terrain === 'mountain' && c.height === height);
                    color = ct ? ct.color : '#5D4037';
                } else {
                    const ct = this.CELL_TYPES.find(c => c.terrain === 'plains' && c.height === height);
                    color = ct ? ct.color : '#1F5A2E';
                }

                const cell = this._createCellElement(row, col, terrain, height, color, colorCache);
                cell.id = `cell-${row}-${col}`;
                fragment.appendChild(cell);

                this.game.cellData[row][col] = {
                    row, col,
                    terrainType: terrain,
                    height,
                    states: src.states || []
                };
                this.game.grid[row][col] = null;
            }
        }
        gridElement.appendChild(fragment);
        this._applyGridLines(gridElement, cols, rows);
        this._applyHeightEdges(gridElement, cols, rows);
        this._applyDisplayOptions();
        // 读档/读地图：格子已按存档列×行重建，同步容器尺寸（含滚筒投影），避免旧容器尺寸露出幕布
        this._syncMapContainerSize();
    }

    /* ════════════════════════════════════════
       控制范围系统 (Control Range)
       Shift + 选中单位时显示
       ════════════════════════════════════════ */

    /** 控制范围覆盖层容器 */
    _controlRangeLayer = null;
    _controlRangeVisible = false;

    _DIRECTION_OFFSETS = {
        'up': { row: -1, col: 0 },
        'down': { row: 1, col: 0 },
        'left': { row: 0, col: -1 },
        'right': { row: 0, col: 1 },
        'up-left': { row: -1, col: -1 },
        'up-right': { row: -1, col: 1 },
        'down-left': { row: 1, col: -1 },
        'down-right': { row: 1, col: 1 }
    };

    _MAIN_DIRECTIONS = ['up', 'down', 'left', 'right'];
    _DIAG_DIRECTIONS = ['up-left', 'up-right', 'down-left', 'down-right'];
    _ALL_DIRECTIONS = [...this._MAIN_DIRECTIONS, ...this._DIAG_DIRECTIONS];

    _getDirOffset(dir) {
        return this._DIRECTION_OFFSETS[dir] || { row: 0, col: 1 };
    }

    _getSubDirections(dir) {
        const subMap = {
            'up': ['up-left', 'up-right'],
            'down': ['down-left', 'down-right'],
            'left': ['up-left', 'down-left'],
            'right': ['up-right', 'down-right'],
            'up-left': ['up', 'left'],
            'up-right': ['up', 'right'],
            'down-left': ['down', 'left'],
            'down-right': ['down', 'right']
        };
        return subMap[dir] || [];
    }

    /**
     * 检查单位类型是否可以组成阵型
     * 如果可组阵型但当前没在阵型中 → 控制范围为0
     */
    _canUnitFormFormation(unit) {
        if (!unit) return false;
        const formationTypes = new Set([
            'civilian', 'strong_civilian', 'swift_civilian',
            'thrower_civilian',
            'sword_warrior',
            'spearman',
            'strongman',
            'knight_apprentice'
        ]);
        return formationTypes.has(unit.type);
    }

    /**
     * 找到与指定单位同阵型的所有单位
     */
    _getFormationUnits(unit) {
        if (!unit || !unit.formations || unit.formations.size === 0) return [unit];
        const formationIds = new Set(unit.formations.keys());
        const partners = [];
        const units = this.game.unitRegistry ? this.game.unitRegistry.getAll() : (this.game.pieces || []);
        for (const p of units) {
            if (p && !p.isDead && p.formations) {
                for (const fid of formationIds) {
                    if (p.formations.has(fid)) {
                        partners.push(p);
                        break;
                    }
                }
            }
        }
        return partners.length > 1 ? partners : [unit];
    }

    /**
     * 计算阵型包围盒
     * @returns {{ minRow, minCol, maxRow, maxCol, anchorRow, anchorCol, cells: Set<string> }}
     */
    _getFormationBoundingBox(units) {
        if (units.length === 0) return null;
        let minRow = Infinity, minCol = Infinity;
        let maxRow = -Infinity, maxCol = -Infinity;
        const cells = new Set();
        for (const u of units) {
            if (u.row < minRow) minRow = u.row;
            if (u.col < minCol) minCol = u.col;
            if (u.row > maxRow) maxRow = u.row;
            if (u.col > maxCol) maxCol = u.col;
            cells.add(`${u.row},${u.col}`);
        }
        return {
            minRow, minCol, maxRow, maxCol,
            anchorRow: minRow, anchorCol: minCol,
            width: maxCol - minCol + 1,
            height: maxRow - minRow + 1,
            cells
        };
    }

    /**
     * 检查阵型整体能否放置在新锚点位置
     */
    _canPlaceFormationAt(anchorRow, anchorCol, box, unit) {
        const dr = anchorRow - box.anchorRow;
        const dc = anchorCol - box.anchorCol;
        const gridRows = this.game.gridSizeY;
        const gridCols = this.game.gridSizeX;
        let targetHeight = null;
        for (const cellKey of box.cells) {
            const [r, c] = cellKey.split(',').map(Number);
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nr >= gridRows || nc < 0 || nc >= gridCols) return false;
            if (!this._isCellPassable(nr, nc, unit, r, c)) return false;
            if (targetHeight === null) {
                const cd = this.getCellData(nr, nc);
                targetHeight = cd ? cd.height || 0 : 0;
            } else {
                const cd = this.getCellData(nr, nc);
                const h = cd ? cd.height || 0 : 0;
                if (h !== targetHeight) return false;
            }
        }
        return true;
    }

    /**
     * 为阵型单位计算控制范围
     * 将整个阵型视为多格整体进行BFS
     */
    _calculateFormationControlRange(unit) {
        const units = this._getFormationUnits(unit);
        const box = this._getFormationBoundingBox(units);
        if (!box) return new Map();

        let baseHeight = null;
        for (const u of units) {
            const cd = this.getCellData(u.row, u.col);
            const h = cd ? cd.height || 0 : 0;
            if (baseHeight === null) {
                baseHeight = h;
            } else if (h !== baseHeight) {
                return new Map();
            }
        }

        const isDirectionalFormation = unit.type === 'spearman' || unit.type === 'strongman' || unit.type === 'thrower_civilian';
        const isSwordFormation = unit.type === 'sword_warrior' && units.length === 2;

        const moveSpeed = unit.moveSpeed || 3;
        const gridRows = this.game.gridSizeY;
        const gridCols = this.game.gridSizeX;
        const result = new Map();

        const addCell = (r, c, s) => {
            if (r >= 0 && r < gridRows && c >= 0 && c < gridCols) {
                const key = `${r},${c}`;
                if (!result.has(key) || s < result.get(key)) {
                    result.set(key, s);
                }
            }
        };

        const add2x2Block = (baseRow, baseCol, dr1, dc1, dr2, dc2, ns) => {
            for (let d1 = 0; d1 <= 1; d1++) {
                for (let d2 = 0; d2 <= 1; d2++) {
                    addCell(baseRow + dr1 * d1 + dr2 * d2, baseCol + dc1 * d1 + dc2 * d2, ns);
                }
            }
        };

        const processPosition = (ar, ac, ns) => {
            const dr = ar - box.anchorRow;
            const dc = ac - box.anchorCol;
            for (let r = box.minRow; r <= box.maxRow; r++) {
                for (let c = box.minCol; c <= box.maxCol; c++) {
                    addCell(r + dr, c + dc, ns);
                }
            }
            if (isSwordFormation) {
                 const p1 = units[0], p2 = units[1];
                 const rud = p2.row - p1.row, cud = p2.col - p1.col;
                 if (rud === -1 && cud === 1) {
                     add2x2Block(p1.row + dr, p1.col + 1 + dc, 0, 1, 1, 0, ns);
                     add2x2Block(p2.row + dr, p2.col - 1 + dc, 0, -1, -1, 0, ns);
                 } else if (rud === 1 && cud === -1) {
                     add2x2Block(p1.row + dr, p1.col - 1 + dc, 0, -1, -1, 0, ns);
                     add2x2Block(p2.row + dr, p2.col + 1 + dc, 0, 1, 1, 0, ns);
                 } else if (rud === -1 && cud === -1) {
                     add2x2Block(p1.row + dr, p1.col - 1 + dc, 0, -1, 1, 0, ns);
                     add2x2Block(p2.row + dr, p2.col + 1 + dc, 0, 1, -1, 0, ns);
                 } else if (rud === 1 && cud === 1) {
                     add2x2Block(p1.row + dr, p1.col + 1 + dc, 0, 1, -1, 0, ns);
                     add2x2Block(p2.row + dr, p2.col - 1 + dc, 0, -1, 1, 0, ns);
                 }
             }
             if (isDirectionalFormation) {
                for (const u of units) {
                    const ur = u.row + dr;
                    const uc = u.col + dc;
                    const attackable = this._getAttackableCells(ur, uc, u.direction || 'right', u);
                    for (const cell of attackable) {
                        addCell(cell.row, cell.col, ns);
                    }
                }
            }
        };

        processPosition(box.anchorRow, box.anchorCol, 0);

        const visited = new Set();
        const queue = [{ ar: box.anchorRow, ac: box.anchorCol, s: 0 }];

        while (queue.length > 0) {
            const { ar, ac, s } = queue.shift();
            const stateKey = `${ar},${ac}`;
            if (visited.has(stateKey)) continue;
            visited.add(stateKey);
            if (s >= moveSpeed) continue;

            for (const dir of this._ALL_DIRECTIONS) {
                const off = this._getDirOffset(dir);
                const nar = ar + off.row;
                const nac = ac + off.col;
                const nk = `${nar},${nac}`;
                if (visited.has(nk)) continue;

                if (this._canPlaceFormationAt(nar, nac, box, unit)) {
                    const ns = s + this.terrainMoveCost(this.getCellData(nar, nac));
                    queue.push({ ar: nar, ac: nac, s: ns });
                    processPosition(nar, nac, ns);
                }
            }
        }

        return result;
    }

    /**
     * 计算指定单位的控制范围
     * BFS in (row, col, direction) state space
     * @param {Object} unit - 单位对象
     * @returns {Map<string, number>} "row,col" -> 最小移动步数
     */
    calculateControlRange(unit) {
        if (!unit) return new Map();

        if (this._canUnitFormFormation(unit)) {
            const hasFormation = unit.formations && unit.formations.size > 0;
            if (!hasFormation) {
                return new Map();
            }
            return this._calculateFormationControlRange(unit);
        }

        const isKnightLocked = unit.type === 'knight';

        const moveSpeed = unit.moveSpeed || 3;
        const startRow = unit.row;
        const startCol = unit.col;
        const startDir = unit.direction || 'right';
        const gridRows = this.game.gridSizeY;
        const gridCols = this.game.gridSizeX;

        const result = new Map();
        const visited = new Set();
        const queue = [{ r: startRow, c: startCol, d: startDir, s: 0 }];

        while (queue.length > 0) {
            const { r, c, d, s } = queue.shift();
            const stateKey = isKnightLocked ? `${r},${c}` : `${r},${c},${d}`;
            if (visited.has(stateKey)) continue;
            visited.add(stateKey);

            const attackable = this._getAttackableCells(r, c, d, unit);
            for (const cell of attackable) {
                const cellKey = `${cell.row},${cell.col}`;
                if (!result.has(cellKey) || s < result.get(cellKey)) {
                    result.set(cellKey, s);
                }
            }

            if (s >= moveSpeed) continue;

            const fwd = this._getDirOffset(d);
            const nr = r + fwd.row, nc = c + fwd.col;
            if (nr >= 0 && nr < gridRows && nc >= 0 && nc < gridCols) {
                if (this._isCellPassable(nr, nc, unit, r, c)) {
                    const nk = isKnightLocked ? `${nr},${nc}` : `${nr},${nc},${d}`;
                    if (!visited.has(nk)) queue.push({ r: nr, c: nc, d, s: s + this.terrainMoveCost(this.getCellData(nr, nc)) });
                }
            }

            if (isKnightLocked && s >= 1) continue;

            for (const dir of this._ALL_DIRECTIONS) {
                if (dir === d) continue;
                const off = this._getDirOffset(dir);
                const dr = r + off.row, dc = c + off.col;
                if (dr >= 0 && dr < gridRows && dc >= 0 && dc < gridCols) {
                    if (this._isCellPassable(dr, dc, unit, r, c)) {
                        const nk = isKnightLocked ? `${dr},${dc}` : `${dr},${dc},${dir}`;
                        if (!visited.has(nk)) queue.push({ r: dr, c: dc, d: dir, s: s + 1 });
                    }
                }
            }

            for (const dir of this._ALL_DIRECTIONS) {
                if (dir === d) continue;
                const turnKey = isKnightLocked ? `${r},${c}` : `${r},${c},${dir}`;
                if (!visited.has(turnKey)) queue.push({ r, c, d: dir, s: s + 1 });
            }
        }

        return result;
    }

    /**
     * 检查两点间是否有高地阻挡
     * 射线途经格或目标格的高度高于射手所在格 → 阻挡（规则文档 10.2）
     * 用于床弩的全向远程攻击；弩手/象兵为直线射线，直接在遍历中截断
     */
    _hasLineOfSight(r0, c0, r1, c1, unit) {
        const shooterHeight = unit.height || 0;
        const dr = r1 - r0;
        const dc = c1 - c0;
        const steps = Math.max(Math.abs(dr), Math.abs(dc));
        for (let i = 1; i <= steps; i++) {
            const r = r0 + Math.round((dr * i) / steps);
            const c = c0 + Math.round((dc * i) / steps);
            const cellData = this.getCellData(r, c);
            if (cellData && typeof cellData.height === 'number' && cellData.height > shooterHeight) {
                return false;
            }
        }
        return true;
    }

    /**
     * 获取某个方向的顺时针/逆时针垂直方向
     */
    _getPerpendicularDirection(dir, sign) {
        const perpMap = {
            'up': ['left', 'right'],
            'down': ['right', 'left'],
            'left': ['down', 'up'],
            'right': ['up', 'down']
        };
        const perps = perpMap[dir];
        if (!perps) return null;
        return sign === -1 ? perps[0] : perps[1];
    }

    /**
     * 计算单位从某位置某方向能攻击到的格子
     * 按每种单位类型的具体攻击形态计算（纯几何，不依赖网格内容）
     */
    _getAttackableCells(row, col, direction, unit) {
        const results = [];
        const gridRows = this.game.gridSizeY;
        const gridCols = this.game.gridSizeX;

        const addCell = (r, c) => {
            if (r >= 0 && r < gridRows && c >= 0 && c < gridCols) {
                results.push({ row: r, col: c });
            }
        };

        const type = unit.type;
        const off = this._getDirOffset(direction);
        const isMain = this._MAIN_DIRECTIONS.includes(direction);

        if (type === 'axe_warrior') {
            addCell(row + off.row, col + off.col);
            return results;
        }

        if (type === 'armor_destroyer') {
            if (!isMain) return results;
            const leftDir = this._getPerpendicularDirection(direction, -1);
            const rightDir = this._getPerpendicularDirection(direction, 1);
            if (leftDir) {
                const loff = this._getDirOffset(leftDir);
                addCell(row + loff.row, col + loff.col);
            }
            if (rightDir) {
                const roff = this._getDirOffset(rightDir);
                addCell(row + roff.row, col + roff.col);
            }
            return results;
        }

        if (type === 'strongman') {
            addCell(row + off.row * 2, col + off.col * 2);
            return results;
        }

        if (type === 'spearman') {
            addCell(row + off.row * 3, col + off.col * 3);
            addCell(row + off.row * 4, col + off.col * 4);
            return results;
        }

        if (type === 'thrower_civilian') {
             for (let i = 1; i <= 8; i++) {
                 const tr = row + off.row * i;
                 const tc = col + off.col * i;
                 if (tr < 0 || tr >= gridRows || tc < 0 || tc >= gridCols) break;
                 addCell(tr, tc);
             }
             return results;
         }

        if (type === 'archer') {
            if (!isMain) return results;
            for (let i = 1; i <= 12; i++) {
                const tr = row + off.row * i;
                const tc = col + off.col * i;
                if (tr < 0 || tr >= gridRows || tc < 0 || tc >= gridCols) break;
                addCell(tr, tc);
            }
            return results;
        }

        if (type === 'crossbowman') {
            for (let i = 1; i <= 16; i++) {
                const tr = row + off.row * i;
                const tc = col + off.col * i;
                if (tr < 0 || tr >= gridRows || tc < 0 || tc >= gridCols) break;
                addCell(tr, tc);
                // 规则文档 10.2：弩手的远程攻击会被高于自身的高地阻挡
                const cellData = this.getCellData(tr, tc);
                if (cellData && typeof cellData.height === 'number' && cellData.height > (unit.height || 0)) break;
            }
            return results;
        }

        if (type === 'knight' || type === 'knight_apprentice') {
            if (!isMain) return results;
            for (let i = 1; i <= 3; i++) {
                addCell(row + off.row * i, col + off.col * i);
            }
            const leftDir = this._getPerpendicularDirection(direction, -1);
            const rightDir = this._getPerpendicularDirection(direction, 1);
            if (leftDir) {
                const loff = this._getDirOffset(leftDir);
                addCell(row + off.row + loff.row, col + off.col + loff.col);
            }
            if (rightDir) {
                const roff = this._getDirOffset(rightDir);
                addCell(row + off.row + roff.row, col + off.col + roff.col);
            }
            return results;
        }

        if (type === 'elephant_warrior') {
            const range = unit.attackRange || 16;
            for (let i = 1; i <= range; i++) {
                const tr = row + off.row * i;
                const tc = col + off.col * i;
                if (tr < 0 || tr >= gridRows || tc < 0 || tc >= gridCols) break;
                addCell(tr, tc);
                const cellData = this.getCellData(tr, tc);
                if (cellData && typeof cellData.height === 'number' && cellData.height > (unit.height || 0)) break;
            }
            return results;
        }

        if (type === 'cavalry') {
            const mode = unit.cavalryMode || 'melee';
            if (mode === 'archer') {
                if (!isMain) return results;
                for (let i = 1; i <= 12; i++) {
                    const tr = row + off.row * i;
                    const tc = col + off.col * i;
                    if (tr < 0 || tr >= gridRows || tc < 0 || tc >= gridCols) break;
                    addCell(tr, tc);
                }
            } else {
                addCell(row + off.row, col + off.col);
                if (direction === 'up' || direction === 'down') {
                    addCell(row + off.row, col + off.col - 1);
                    addCell(row + off.row, col + off.col + 1);
                } else if (direction === 'left' || direction === 'right') {
                    addCell(row + off.row - 1, col + off.col);
                    addCell(row + off.row + 1, col + off.col);
                } else {
                    const subs = this._getSubDirections(direction);
                    for (const sub of subs) {
                        const soff = this._getDirOffset(sub);
                        addCell(row + soff.row, col + soff.col);
                    }
                }
            }
            return results;
        }

        if (type === 'ballista') {
            const range = unit.attackRange || 15;
            for (let r = 0; r < gridRows; r++) {
                for (let c = 0; c < gridCols; c++) {
                    if (r === row && c === col) continue;
                    const dist = Math.sqrt((r - row) ** 2 + (c - col) ** 2);
                    // 规则文档 10.2：床弩的远程攻击会被高于自身的高地阻挡
                    if (dist <= range && this._hasLineOfSight(row, col, r, c, unit)) {
                        addCell(r, c);
                    }
                }
            }
            return results;
        }

        if (type === 'mage') {
            const range = unit.attackRange || 20;
            for (let r = 0; r < gridRows; r++) {
                for (let c = 0; c < gridCols; c++) {
                    if (r === row && c === col) continue;
                    const dist = Math.sqrt((r - row) ** 2 + (c - col) ** 2);
                    if (dist <= range) {
                        addCell(r, c);
                    }
                }
            }
            return results;
        }

        if (type === 'healer') {
            const range = unit.attackRange || 12;
            for (let r = 0; r < gridRows; r++) {
                for (let c = 0; c < gridCols; c++) {
                    if (r === row && c === col) continue;
                    const dist = Math.sqrt((r - row) ** 2 + (c - col) ** 2);
                    if (dist <= range) {
                        addCell(r, c);
                    }
                }
            }
            return results;
        }

        const attackRange = unit.attackRange || 1;
        const isMainDir = this._MAIN_DIRECTIONS.includes(direction);
        const hasFlexibleAttack = unit.statuses && unit.statuses.has('flexible_attack');
        const isDiagonal = this._DIAG_DIRECTIONS.includes(direction);

        if (attackRange === 1) {
            if (isMainDir || isDiagonal) {
                addCell(row + off.row, col + off.col);
                if (isMainDir || hasFlexibleAttack) {
                    const subs = this._getSubDirections(direction);
                    for (const sub of subs) {
                        const soff = this._getDirOffset(sub);
                        addCell(row + soff.row, col + soff.col);
                    }
                }
            }
        } else {
            for (let i = 1; i <= attackRange; i++) {
                const rr = row + off.row * i;
                const rc = col + off.col * i;
                if (rr < 0 || rr >= gridRows || rc < 0 || rc >= gridCols) break;
                addCell(rr, rc);
            }
        }

        return results;
    }

    /**
     * 获取格子的地形规则
     * 通过性只由高度差决定，未知组合统一按平原兜底（可通行，消耗 1 步）
     */
    getTerrainRule(cellData) {
        if (!cellData) return this.TERRAIN_RULES['plains:0'];
        const key = `${cellData.terrainType}:${cellData.height}`;
        return this.TERRAIN_RULES[key] || this.TERRAIN_RULES['plains:0'];
    }

    /**
     * 移动/爬坡判定用高度：原始绝对高度（无地形特例）
     * 深水 -2 与平原 0 差 2 → 自然不可直达；浅水 -1 与平原 0 差 1 → 可通行
     */
    effectiveHeight(cellData) {
        if (!cellData) return 0;
        return cellData.height || 0;
    }

    /**
     * 统一地形可通行判定（不传 fromCellData 时只判地形本身——地形类型不封锁，恒可通行）
     * 规则：单位只能进入"比自身（所在格）高或低 1 个高度（含相等）"的格子，
     *       即 |目标高度 − 所在格高度| ≤ 1，上下双向一致
     */
    isTerrainPassable(cellData, fromCellData) {
        if (!cellData) return true;
        const rule = this.getTerrainRule(cellData);
        if (!rule.passable) return false;
        if (fromCellData) {
            const heightDiff = this.effectiveHeight(cellData) - this.effectiveHeight(fromCellData);
            if (heightDiff > 1 || heightDiff < -1) return false;
        }
        return true;
    }

    /**
     * 进入某格消耗的移动步数（统一 1 步）
     */
    terrainMoveCost(cellData) {
        return this.getTerrainRule(cellData).moveCost || 1;
    }

    /**
     * 检查格子是否可通行
     */
    _isCellPassable(row, col, unit, fromRow, fromCol) {
        const piece = this.game.grid && this.game.grid[row] && this.game.grid[row][col];
        if (piece && !piece.isDead) return false;

        const cellData = this.getCellData(row, col);
        if (!cellData) return true;

        const fromCellData = (fromRow !== undefined && fromCol !== undefined)
            ? this.getCellData(fromRow, fromCol)
            : null;
        return this.isTerrainPassable(cellData, fromCellData);
    }

    /**
     * 显示控制范围
     */
    showControlRange(unit) {
        this.hideControlRange();

        if (!unit || unit.isDead) return;

        const controlRange = this.calculateControlRange(unit);
        if (controlRange.size === 0) return;

        this._controlRangeVisible = true;

        const gridElement = domCache.get('game-grid');
        const overlay = document.createElement('div');
        overlay.id = 'control-range-overlay';
        overlay.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;z-index:50;';
        this._controlRangeLayer = overlay;

        const cellSize = 30;
        const gap = 2;
        const pitch = cellSize + gap;

        const stepColors = {
            0: 'rgba(255, 255, 0, 0.35)',     // 黄 - 无需移动
            1: 'rgba(255, 200, 0, 0.30)',     // 橙黄
            2: 'rgba(255, 150, 0, 0.25)',     // 橙
            3: 'rgba(255, 80, 0, 0.20)',      // 红橙
            4: 'rgba(255, 0, 0, 0.15)',       // 红
            5: 'rgba(200, 0, 0, 0.12)',       // 深红
        };

        for (const [key, steps] of controlRange) {
            const [cr, cc] = key.split(',').map(Number);
            const el = document.createElement('div');
            const color = stepColors[Math.min(steps, 5)] || 'rgba(128, 0, 0, 0.10)';
            el.style.cssText = [
                'position:absolute',
                `left:${cc * pitch}px`,
                `top:${cr * pitch}px`,
                `width:${pitch}px`,
                `height:${pitch}px`,
                `background:${color}`,
                'border:1px solid rgba(255, 255, 0, 0.3)',
                'box-sizing:border-box'
            ].join(';');

            const label = document.createElement('span');
            label.textContent = steps;
            label.style.cssText = 'position:absolute;top:1px;right:2px;font-size:9px;color:rgba(255,255,255,0.8);font-weight:bold;text-shadow:1px 1px 1px rgba(0,0,0,0.5);pointer-events:none;';
            el.appendChild(label);

            overlay.appendChild(el);
        }

        gridElement.appendChild(overlay);
    }

    /**
     * 隐藏控制范围
     */
    hideControlRange() {
        this._controlRangeVisible = false;
        if (this._controlRangeLayer && this._controlRangeLayer.parentNode) {
            this._controlRangeLayer.parentNode.removeChild(this._controlRangeLayer);
        }
        this._controlRangeLayer = null;
    }

    /**
     * 切换控制范围显示
     */
    toggleControlRange(unit) {
        if (this._controlRangeVisible) {
            this.hideControlRange();
        } else if (unit) {
            this.showControlRange(unit);
        }
    }

    /**
     * 初始化高度显示和控制范围功能
     */
    initHeightDisplay() {
        this.heightDisplayActive = false;
        this.shiftHeightActive = false;
        this.controlRangeActive = false;
        this.stylePanelOpen = false;
        if (this.showHeightEdges === undefined) this.showHeightEdges = true;
        if (this.showGridLines === undefined) this.showGridLines = true;
        // 等高边缘固定 3px（不再提供 4/5/6px 档位）
        this.heightEdgeWidth = 3;

        // 样式选项卡：H 打开；三个开关即时生效
        const panel = document.getElementById('style-panel');
        if (panel) {
            const bind = (id, handler) => {
                const el = document.getElementById(id);
                if (el) el.addEventListener('change', () => handler(el.checked));
            };
            bind('toggle-height-edges', v => this.setHeightEdgesVisible(v));
            bind('toggle-grid-lines', v => this.setGridLinesVisible(v));
            bind('toggle-height-numbers', v => this.setHeightNumbersVisible(v));
            const closeBtn = document.getElementById('style-panel-close');
            if (closeBtn) closeBtn.addEventListener('click', () => this.closeStylePanel());
            // 点击面板外关闭
            document.addEventListener('click', (e) => {
                if (!this.stylePanelOpen) return;
                if (panel.contains(e.target)) return;
                if (e.target && e.target.closest && e.target.closest('#style-panel')) return;
                this.closeStylePanel();
            });
        }
        this._syncStylePanel();

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Shift' && !this.heightDisplayActive && !this.controlRangeActive && !this.shiftHeightActive) {
                const selectedPiece = this._getSelectedPiece();
                if (selectedPiece) {
                    this.showControlRange(selectedPiece);
                    this.controlRangeActive = true;
                } else {
                    this._setHeightLabelsVisible(true);
                    this.shiftHeightActive = true;
                }
            }
        });

        document.addEventListener('keyup', (e) => {
            if (e.key === 'Shift') {
                if (this.controlRangeActive) {
                    this.hideControlRange();
                    this.controlRangeActive = false;
                }
                if (this.shiftHeightActive) {
                    this.shiftHeightActive = false;
                    // 只在“高度数字”未开启时隐藏 Shift 临时显示
                    if (!this.heightDisplayActive) this._setHeightLabelsVisible(false);
                }
            }
        });
    }

    /**
     * 获取当前选中的单位（优先取单个选中，其次批量选中的第一个）
     */
    _getSelectedPiece() {
        if (this.game.selectedPiece && this.game.grid[this.game.selectedPiece.row] &&
            this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col]) {
            return this.game.grid[this.game.selectedPiece.row][this.game.selectedPiece.col];
        }
        if (this.game.selectionManager) {
            const selected = this.game.selectionManager.getSelectedUnits();
            if (selected && selected.length > 0) {
                return selected[0];
            }
        }
        if (this.game.selectedPieces && this.game.selectedPieces.length > 0) {
            return this.game.selectedPieces[0];
        }
        return null;
    }

    // ════════════════════════════════════════════
    //  网格工具（从 game.js 迁移）
    // ════════════════════════════════════════════

    /** 列归一化: 任意整数 → [0, gridSizeX) */
    ncol(c) {
        return ((c % this.game.gridSizeX) + this.game.gridSizeX) % this.game.gridSizeX;
    }

    /** 环形列差（有符号最短弧） */
    ringDelta(c1, c2) {
        const W = this.game.gridSizeX;
        const raw = c2 - c1;
        const w = ((raw + W / 2) % W + W) % W - W / 2;
        return Math.abs(w) <= Math.abs(raw) ? w : raw;
    }

    /** 环形曼哈顿距离 */
    ringDist(r1, c1, r2, c2) {
        return Math.abs(r1 - r2) + Math.abs(this.ringDelta(c1, c2));
    }

    /** 检查坐标是否在网格范围内 */
    isValidPosition(row, col) {
        return row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX;
    }

    /** 安全获取网格单元格 */
    safeGetGridCell(row, col) {
        if (row >= 0 && row < this.game.gridSizeY && col >= 0 && col < this.game.gridSizeX) {
            return this.game.grid[row][col];
        }
        return null;
    }

    /** 获取单位占用的单元格列表（多格单位如象兵/床弩） */
    getUnitOccupiedCells(type, row, col, direction = null) {
        const multiCellUnits = ['ballista'];

        if (multiCellUnits.includes(type)) {
            const cells = [];
            for (let r = row - 1; r <= row + 1; r++) {
                for (let c = col - 1; c <= col + 1; c++) {
                    cells.push({ row: r, col: c });
                }
            }
            return cells;
        }

        if (type === 'elephant_warrior') {
            const dir = direction || (this.game.playerManager && this.game.playerManager.currentPlayerId === 1 ? 'right' : 'left');
            // 与 ElephantWarriorManager.calculateOccupiedCells 完全一致：支持 8 向。
            // 此前只写了 right/up/left/down，斜向（down-left 等）落到 default 被当成 right，
            // 导致放置/读地图/权威 prepPlace 带斜向朝向时：占的是锚点右侧格，真正的朝向格空着，
            // 别的单位就能站到象兵头部格上（占位不一致）。
            const delta = {
                'right': { row: 0, col: 1 },
                'left': { row: 0, col: -1 },
                'up': { row: -1, col: 0 },
                'down': { row: 1, col: 0 },
                'up-left': { row: -1, col: -1 },
                'up-right': { row: -1, col: 1 },
                'down-left': { row: 1, col: -1 },
                'down-right': { row: 1, col: 1 }
            }[dir] || { row: 0, col: 1 };
            return [{ row, col }, { row: row + delta.row, col: col + delta.col }];
        }

        return [{ row, col }];
    }
}

window.GridManager = GridManager;
