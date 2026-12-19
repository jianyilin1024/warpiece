const MapGenerator = {
    // 使用当前编辑器中的尺寸
    get GRID_WIDTH() { return typeof GRID_WIDTH !== 'undefined' ? GRID_WIDTH : 50; },
    get GRID_HEIGHT() { return typeof GRID_HEIGHT !== 'undefined' ? GRID_HEIGHT : 30; },
    
    CELL_TYPES: [
        { terrain: 'water', height: -2, name: '深水', color: '#1565C0' },
        { terrain: 'water', height: -1, name: '浅水', color: '#42A5F5' },
        { terrain: 'plains', height: -1, name: '低地', color: '#1F5A2E' },
        { terrain: 'plains', height: 0, name: '平原', color: '#3F8F3F' },
        { terrain: 'plains', height: 1, name: '高地', color: '#8FB43A' },
        { terrain: 'plains', height: 2, name: '丘陵', color: '#C89B45' },
        { terrain: 'mountain', height: 1, name: '低山', color: '#424242' },
        { terrain: 'mountain', height: 2, name: '中山', color: '#616161' },
        { terrain: 'mountain', height: 3, name: '高山', color: '#757575' }
    ],
    
    rng: null,
    
    seededRandom(seed) {
        return function() {
            seed = (seed * 9301 + 49297) % 233280;
            return seed / 233280;
        };
    },
    
    generate(seed) {
        if (!seed || isNaN(seed)) {
            seed = Math.floor(Math.random() * 100000);
        }
        
        this.rng = this.seededRandom(seed);
        
        // 与运行时共用同一套噪声地形生成器；无 TerrainGenerator 时保留旧实现兜底
        if (typeof TerrainGenerator !== 'undefined') {
            const result = TerrainGenerator.generate(seed, this.GRID_WIDTH, this.GRID_HEIGHT, { basePositions: [] });
            return { seed, mapData: this.convertToMapData(result.terrainMap, result.riverMap, result.riverDepth) };
        }
        
        const terrainMap = [];
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            terrainMap[y] = new Array(this.GRID_WIDTH).fill(null);
        }
        
        this.generateMountainRanges(terrainMap);
        this.generateSmallPlateaus(terrainMap);
        this.fillEmptyCells(terrainMap);
        this.generatePlateaus(terrainMap);
        this.connectRegions(terrainMap);
        this.ensureMiddleMountainRange(terrainMap);
        this.generateLowlands(terrainMap);
        const { riverMap, riverDepth } = this.generateRivers(terrainMap);
        this.generateLakes(terrainMap);
        
        // 水域高度统一为绝对高度：-2 深水（不可通行）、-1 浅水（可通行，消耗 2 步）
        // 与运行时 TERRAIN_RULES、存档编码、sim TERRAIN_MAP 完全一致（重构前的“相对深度+参考陆地高度”机制已删除）
        const mapData = this.convertToMapData(terrainMap, riverMap, riverDepth);
        this.ensureWaterAccessibility(mapData);
        
        return { seed, mapData };
    },
    
    generateMountainRanges(terrainMap) {
        const numMountainRanges = 3 + Math.floor(this.rng() * 3);
        
        for (let r = 0; r < numMountainRanges; r++) {
            const startX = Math.floor(this.rng() * this.GRID_WIDTH);
            const startY = Math.floor(this.rng() * this.GRID_HEIGHT);
            const angle = this.rng() * Math.PI;
            const length = 12 + Math.floor(this.rng() * 20);
            const width = 1 + Math.floor(this.rng() * 2);
            
            let x = startX;
            let y = startY;
            let currentAngle = angle;
            let gapCounter = 0;
            let inGap = false;
            let gapLength = 0;
            
            for (let step = 0; step < length; step++) {
                if (x < 0 || x >= this.GRID_WIDTH || y < 0 || y >= this.GRID_HEIGHT) break;
                
                if (!inGap) {
                    for (let wy = -width; wy <= width; wy++) {
                        for (let wx = -width; wx <= width; wx++) {
                            const tx = Math.floor(x + wx);
                            const ty = Math.floor(y + wy);
                            if (tx < 0 || tx >= this.GRID_WIDTH || ty < 0 || ty >= this.GRID_HEIGHT) continue;
                            
                            const distFromCenter = Math.sqrt(wx * wx + wy * wy);
                            if (distFromCenter > width) continue;
                            
                            const falloff = 1 - (distFromCenter / (width + 1));
                            const noise = (this.rng() - 0.5) * 0.3;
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
                    
                    if (this.rng() < 0.12) {
                        const branchAngle = currentAngle + (this.rng() - 0.5) * Math.PI * 0.8;
                        const branchLength = 4 + Math.floor(this.rng() * 8);
                        let bx = x;
                        let by = y;
                        let bAngle = branchAngle;
                        
                        for (let bs = 0; bs < branchLength; bs++) {
                            const btx = Math.floor(bx);
                            const bty = Math.floor(by);
                            
                            if (btx < 0 || btx >= this.GRID_WIDTH || bty < 0 || bty >= this.GRID_HEIGHT) break;
                            
                            if (!terrainMap[bty][btx] || terrainMap[bty][btx].height < 2) {
                                const branchHeight = this.rng();
                                if (branchHeight > 0.5) {
                                    terrainMap[bty][btx] = this.CELL_TYPES[7];
                                } else {
                                    terrainMap[bty][btx] = this.CELL_TYPES[6];
                                }
                            }
                            
                            bAngle += (this.rng() - 0.5) * 0.4;
                            bx += Math.cos(bAngle);
                            by += Math.sin(bAngle);
                        }
                    }
                    
                    gapCounter++;
                    if (gapCounter > 5 && this.rng() < 0.15) {
                        inGap = true;
                        gapLength = 2 + Math.floor(this.rng() * 3);
                        gapCounter = 0;
                    }
                } else {
                    gapLength--;
                    if (gapLength <= 0) {
                        inGap = false;
                    }
                }
                
                currentAngle += (this.rng() - 0.5) * 0.5;
                x += Math.cos(currentAngle) * 1.5;
                y += Math.sin(currentAngle) * 1.5;
            }
        }
    },
    
    // 生成有机形状台地（径向扰动）
    organicPlateau(terrainMap, cx, cy, baseRad, ringW) {
        const np = 8;
        const pert = [];
        for (let i = 0; i < np; i++) {
            pert[i] = Math.max(1, baseRad * (0.55 + this.rng() * 0.5));
        }
        const maxR = Math.ceil(baseRad * 1.5) + ringW;
        const cells = [];
        for (let dy = -maxR; dy <= maxR; dy++) {
            for (let dx = -maxR; dx <= maxR; dx++) {
                const x = cx + dx, y = cy + dy;
                if (x < 0 || x >= this.GRID_WIDTH || y < 0 || y >= this.GRID_HEIGHT) continue;
                const ang = Math.atan2(dy, dx);
                const fa = (((ang % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * np;
                const fi = Math.floor(fa) % np;
                const t = fa - Math.floor(fa);
                const nxt = (fi + 1) % np;
                const maxDist = pert[fi] * (1 - t) + pert[nxt] * t;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist <= maxDist + ringW) {
                    cells.push({x, y, dist, isRing: dist > maxDist});
                }
            }
        }
        if (cells.length < 5) return;
        for (const c of cells) {
            if (c.isRing) {
                terrainMap[c.y][c.x] = this.rng() < 0.5 ? this.CELL_TYPES[7] : this.CELL_TYPES[6];
            } else {
                terrainMap[c.y][c.x] = this.rng() < 0.3 ? this.CELL_TYPES[5] : this.CELL_TYPES[4];
            }
        }
    },

    generateSmallPlateaus(terrainMap) {
        const numPlateaus = 8 + Math.floor(this.rng() * 5);
        for (let p = 0; p < numPlateaus; p++) {
            const cx = Math.floor(this.rng() * this.GRID_WIDTH);
            const cy = Math.floor(this.rng() * this.GRID_HEIGHT);
            const rad = 2 + Math.floor(this.rng() * 3);
            this.organicPlateau(terrainMap, cx, cy, rad, 1);
        }
    },
    
    generatePlateaus(terrainMap) {
        const numPlateaus = 1 + Math.floor(this.rng() * 2);
        for (let p = 0; p < numPlateaus; p++) {
            const cx = Math.floor(this.rng() * this.GRID_WIDTH * 0.6 + this.GRID_WIDTH * 0.2);
            const cy = Math.floor(this.rng() * this.GRID_HEIGHT * 0.4 + this.GRID_HEIGHT * 0.1);
            const rad = 4 + Math.floor(this.rng() * 5);
            this.organicPlateau(terrainMap, cx, cy, rad, 1 + Math.floor(this.rng() * 1));
        }
    },
    
    fillEmptyCells(terrainMap) {
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            for (let x = 0; x < this.GRID_WIDTH; x++) {
                if (!terrainMap[y][x]) {
                    terrainMap[y][x] = this.CELL_TYPES[3];
                }
            }
        }
    },
    
    findPassableRegions(terrainMap) {
        const visited = [];
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            visited[y] = new Array(this.GRID_WIDTH).fill(false);
        }
        
        const regions = [];
        
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            for (let x = 0; x < this.GRID_WIDTH; x++) {
                if (visited[y][x]) continue;
                
                const region = [];
                const queue = [{x, y}];
                visited[y][x] = true;
                
                while (queue.length > 0) {
                    const curr = queue.shift();
                    region.push(curr);
                    const curH = terrainMap[curr.y][curr.x].height;
                    
                    const neighbors = [
                        {x: curr.x - 1, y: curr.y},
                        {x: curr.x + 1, y: curr.y},
                        {x: curr.x, y: curr.y - 1},
                        {x: curr.x, y: curr.y + 1}
                    ];
                    
                    for (const n of neighbors) {
                        if (n.x < 0 || n.x >= this.GRID_WIDTH || n.y < 0 || n.y >= this.GRID_HEIGHT) continue;
                        if (visited[n.y][n.x]) continue;
                        // 通过性只由高度差决定：相邻格高度差 ≤ 1（上下双向）即可互通
                        if (Math.abs(terrainMap[n.y][n.x].height - curH) > 1) continue;
                        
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
    },
    
    createPassage(terrainMap, region1, region2) {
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
        
        // 高度墙双向钳制：走廊格高度钳到上一步 ±1（削高或抬低），保证走廊完全可步行
        const carve = (x, y, curHeight) => {
            const cell = terrainMap[y][x];
            let h = cell.height;
            if (curHeight !== null) {
                if (h > curHeight + 1) h = curHeight + 1;
                if (h < curHeight - 1) h = curHeight - 1;
            }
            h = Math.max(-1, Math.min(2, h));
            if (h !== cell.height) {
                terrainMap[y][x] = plainsAt(h); // 削山为山口 / 抬低为平地
            }
            return h;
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
            
            const moveX = dx !== 0 && (dy === 0 || this.rng() < 0.5 + (Math.abs(dx) / (Math.abs(dx) + Math.abs(dy)) - 0.5));
            
            if (moveX && dx !== 0) {
                x += dx > 0 ? 1 : -1;
            } else if (dy !== 0) {
                y += dy > 0 ? 1 : -1;
            }
        }
        
        if (terrainMap[targetY] && terrainMap[targetY][targetX]) {
            carve(targetX, targetY, curHeight);
        }
    },
    
    connectRegions(terrainMap) {
        let regions = this.findPassableRegions(terrainMap);
        let maxIterations = 10;
        
        while (regions.length > 1 && maxIterations > 0) {
            regions.sort((a, b) => b.length - a.length);
            
            for (let i = 1; i < regions.length; i++) {
                this.createPassage(terrainMap, regions[0], regions[i]);
            }
            
            regions = this.findPassableRegions(terrainMap);
            maxIterations--;
        }
    },
    
    ensureMiddleMountainRange(terrainMap) {
        const middleColStart = Math.floor(this.GRID_WIDTH * 0.35);
        const middleColEnd = Math.floor(this.GRID_WIDTH * 0.65);
        
        for (let col = middleColStart; col < middleColEnd; col++) {
            let hasMountain = false;
            for (let row = 0; row < this.GRID_HEIGHT; row++) {
                if (terrainMap[row][col] && terrainMap[row][col].terrain === 'mountain') {
                    hasMountain = true;
                    break;
                }
            }
            
            if (!hasMountain) {
                const startRow = Math.floor(this.GRID_HEIGHT * 0.2 + this.rng() * this.GRID_HEIGHT * 0.6);
                const length = 5 + Math.floor(this.rng() * 10);
                let row = startRow;
                
                for (let step = 0; step < length; step++) {
                    if (row < 0 || row >= this.GRID_HEIGHT) break;
                    
                    const mountainType = this.rng() > 0.5 ? this.CELL_TYPES[7] : this.CELL_TYPES[6];
                    terrainMap[row][col] = mountainType;
                    
                    if (this.rng() < 0.3 && col > 0) {
                        terrainMap[row][col - 1] = mountainType;
                    }
                    if (this.rng() < 0.3 && col < this.GRID_WIDTH - 1) {
                        terrainMap[row][col + 1] = mountainType;
                    }
                    
                    row += this.rng() > 0.5 ? 1 : -1;
                    if (this.rng() < 0.3) row += this.rng() > 0.5 ? 1 : -1;
                }
            }
        }
    },
    
    generateLowlands(terrainMap) {
        const numLowlands = 5 + Math.floor(this.rng() * 5);
        for (let i = 0; i < numLowlands; i++) {
            const cx = Math.floor(this.rng() * this.GRID_WIDTH);
            const cy = Math.floor(this.rng() * this.GRID_HEIGHT);
            const radius = 3 + Math.floor(this.rng() * 4);
            
            for (let dy = -radius; dy <= radius; dy++) {
                for (let dx = -radius; dx <= radius; dx++) {
                    const x = cx + dx;
                    const y = cy + dy;
                    if (x < 0 || x >= this.GRID_WIDTH || y < 0 || y >= this.GRID_HEIGHT) continue;
                    
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist > radius) continue;
                    
                    const falloff = 1 - (dist / radius);
                    if (falloff > 0.5 && terrainMap[y][x].terrain === 'plains' && terrainMap[y][x].height <= 0) {
                        terrainMap[y][x] = this.CELL_TYPES[2];
                    }
                }
            }
        }
    },
    
    generateRivers(terrainMap) {
        const riverMap = [];
        const riverDepth = [];
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            riverMap[y] = new Array(this.GRID_WIDTH).fill(false);
            riverDepth[y] = new Array(this.GRID_WIDTH).fill(0);
        }
        
        const actualRiverCount = 2 + Math.floor(this.rng() * 4);
        
        for (let r = 0; r < actualRiverCount; r++) {
            let startX = -1, startY = -1;
            
            for (let attempt = 0; attempt < 100; attempt++) {
                const sx = Math.floor(this.rng() * this.GRID_WIDTH);
                const sy = Math.floor(this.rng() * (this.GRID_HEIGHT / 2));
                
                if (terrainMap[sy][sx].terrain === 'mountain' || 
                    (terrainMap[sy][sx].terrain === 'plains' && terrainMap[sy][sx].height >= 1)) {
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
                if (x < 0 || x >= this.GRID_WIDTH || y < 0 || y >= this.GRID_HEIGHT) break;
                
                if (riverMap[y][x]) {
                    riverDepth[y][x]++;
                    depth = Math.max(depth, riverDepth[y][x] + 1);
                } else {
                    riverMap[y][x] = true;
                    riverDepth[y][x] = depth;
                }
                
                if (y > this.GRID_HEIGHT / 2) {
                    depth = Math.max(depth, 2);
                }
                
                if (terrainMap[y][x].terrain === 'plains' && terrainMap[y][x].height <= 0 && step > 10) {
                    if (x > 0) {
                        riverMap[y][x - 1] = true;
                        riverDepth[y][x - 1] = Math.max(riverDepth[y][x - 1] || 1, depth);
                    }
                    if (x < this.GRID_WIDTH - 1) {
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
                    if (nx < 0 || nx >= this.GRID_WIDTH || ny < 0 || ny >= this.GRID_HEIGHT) continue;
                    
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
        
        return { riverMap, riverDepth };
    },
    
    generateLakes(terrainMap) {
        const numLakes = 1 + Math.floor(this.rng() * 3);
        for (let l = 0; l < numLakes; l++) {
            let lakeX = -1, lakeY = -1;
            
            for (let attempt = 0; attempt < 50; attempt++) {
                const lx = Math.floor(this.rng() * this.GRID_WIDTH);
                const ly = Math.floor(this.GRID_HEIGHT / 2 + this.rng() * (this.GRID_HEIGHT / 2));
                
                if (terrainMap[ly][lx].terrain === 'plains' && terrainMap[ly][lx].height <= 0) {
                    lakeX = lx;
                    lakeY = ly;
                    break;
                }
            }
            
            if (lakeX < 0) continue;
            
            const lakeRadius = 2 + Math.floor(this.rng() * 3);
            
            for (let dy = -lakeRadius; dy <= lakeRadius; dy++) {
                for (let dx = -lakeRadius; dx <= lakeRadius; dx++) {
                    const x = lakeX + dx;
                    const y = lakeY + dy;
                    if (x < 0 || x >= this.GRID_WIDTH || y < 0 || y >= this.GRID_HEIGHT) continue;
                    
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist <= lakeRadius) {
                        terrainMap[y][x] = this.CELL_TYPES[0];
                    }
                }
            }
        }
    },
    
    convertToMapData(terrainMap, riverMap, riverDepth) {
        const mapData = [];
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            mapData[y] = [];
            for (let x = 0; x < this.GRID_WIDTH; x++) {
                const cellType = terrainMap[y][x];
                const isRiver = riverMap && riverMap[y] && riverMap[y][x];
                const rDepth = riverDepth && riverDepth[y] ? riverDepth[y][x] : 0;
                
                let terrain, height;
                if (isRiver) {
                    terrain = 'water';
                    height = rDepth >= 2 ? -2 : -1;
                } else {
                    terrain = cellType.terrain;
                    height = cellType.height;
                }
                
                mapData[y][x] = {
                    terrainType: terrain,
                    height: height,
                    states: []
                };
            }
        }
        return mapData;
    },
    
    // 水域高度为绝对高度：-2 深水（不可通行）、-1 浅水（可通行，消耗 2 步）
    // 重构前曾使用“相对深度 + 参考陆地高度”机制，与运行时绝对高度语义矛盾，已删除
    ensureWaterAccessibility(mapData) {
        for (let y = 0; y < this.GRID_HEIGHT; y++) {
            for (let x = 0; x < this.GRID_WIDTH; x++) {
                const cell = mapData[y][x];
                if (cell.terrainType === 'water' && cell.height <= -1) {
                    const neighbors = [
                        { nx: x - 1, ny: y },
                        { nx: x + 1, ny: y },
                        { nx: x, ny: y - 1 },
                        { nx: x, ny: y + 1 }
                    ];
                    
                    let hasHeight0Neighbor = false;
                    for (const n of neighbors) {
                        if (n.nx < 0 || n.nx >= this.GRID_WIDTH || n.ny < 0 || n.ny >= this.GRID_HEIGHT) continue;
                        const neighbor = mapData[n.ny][n.nx];
                        if (neighbor.terrainType !== 'water' && neighbor.height === 0) {
                            hasHeight0Neighbor = true;
                            break;
                        }
                    }
                    
                    if (!hasHeight0Neighbor) {
                        for (const n of neighbors) {
                            if (n.nx < 0 || n.nx >= this.GRID_WIDTH || n.ny < 0 || n.ny >= this.GRID_HEIGHT) continue;
                            const neighbor = mapData[n.ny][n.nx];
                            if (neighbor.terrainType !== 'water') {
                                mapData[n.ny][n.nx] = {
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
};

if (typeof window !== 'undefined') {
    window.MapGenerator = MapGenerator;
}
