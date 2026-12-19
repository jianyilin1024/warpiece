const CELL_TYPES = [
    { terrain: 'water', height: -2, name: '深水', color: '#1565C0' },
    { terrain: 'water', height: -1, name: '浅水', color: '#42A5F5' },
    { terrain: 'plains', height: -1, name: '低地', color: '#1F5A2E' },
    { terrain: 'plains', height: 0, name: '平原', color: '#3F8F3F' },
    { terrain: 'plains', height: 1, name: '高地', color: '#8FB43A' },
    { terrain: 'plains', height: 2, name: '丘陵', color: '#C89B45' },
    { terrain: 'mountain', height: 1, name: '低山', color: '#424242' },
    { terrain: 'mountain', height: 2, name: '中山', color: '#616161' },
    { terrain: 'mountain', height: 3, name: '高山', color: '#757575' }
];

const DEPLOYMENT_UNITS = [
    { id: 'civilian', name: '民夫', symbol: '民', basePrice: 6 },
    { id: 'strong_civilian', name: '健壮民夫', symbol: '健', basePrice: 8 },
    { id: 'swift_civilian', name: '迅捷民夫', symbol: '迅', basePrice: 4 },
    { id: 'thrower_civilian', name: '投掷者民夫', symbol: '投', basePrice: 6 },
    { id: 'axe_warrior', name: '战斧兵', symbol: '斧', basePrice: 10 },
    { id: 'armor_destroyer', name: '破甲锥手', symbol: '破', basePrice: 4 },
    { id: 'sword_warrior', name: '剑士', symbol: '剑', basePrice: 6 },
    { id: 'spearman', name: '长矛兵', symbol: '矛', basePrice: 7 },
    { id: 'strongman', name: '壮汉', symbol: '壮', basePrice: 8 },
    { id: 'shield_bearer', name: '盾兵', symbol: '盾', basePrice: 12 },
    { id: 'archer', name: '弓箭手', symbol: '弓', basePrice: 6 },
    { id: 'crossbowman', name: '弩手', symbol: '弩', basePrice: 6 },
    { id: 'cavalry', name: '轻骑兵', symbol: '骑', basePrice: 16 },
    { id: 'knight', name: '骑士', symbol: '骑', basePrice: 36 },
    { id: 'knight_apprentice', name: '骑士学徒', symbol: '学', basePrice: 8 },
    { id: 'healer', name: '治疗师', symbol: '治', basePrice: 32 },
    { id: 'ballista', name: '床弩', symbol: '弩', basePrice: 32 },
    { id: 'elephant_warrior', name: '象兵', symbol: '象', basePrice: 100 }
];

const AI_DIFFICULTIES = [
    { id: 'casual', name: '休闲' },
    { id: 'normal', name: '普通' },
    { id: 'expert', name: '专家' },
    { id: 'master', name: '大师' }
];

let campaign = { name: '', levels: [] };
let currentLevelIndex = -1;
let gridWidth = 20, gridHeight = 15;
let mapData = [];
let placedUnits = [];
let objectives = [];

let selectedCellIndex = 4;
let selectedUnitIndex = -1;
let selectedObjType = null;
let currentPlayer = 1;
let isDragging = false;

let selectedBehaviorUnitIndex = -1;
let placingPatrolPath = false;

function init() {
    initCellButtons();
    initUnitButtons();
    initObjTypes();
    newCampaign();
}

function initCellButtons() {
    const c = document.getElementById('cell-buttons');
    c.innerHTML = '';
    CELL_TYPES.forEach((ct, i) => {
        const btn = document.createElement('div');
        btn.className = 'cell-btn' + (i === selectedCellIndex ? ' selected' : '');
        btn.style.backgroundColor = ct.color;
        btn.textContent = ct.name;
        btn.onclick = () => {
            selectedCellIndex = i; selectedUnitIndex = -1; selectedObjType = null;
            document.querySelectorAll('.cell-btn').forEach((b, j) => b.classList.toggle('selected', j === i));
            document.querySelectorAll('.unit-btn').forEach(b => b.classList.remove('selected'));
            document.querySelectorAll('.obj-btn').forEach(b => b.classList.remove('selected'));
        };
        c.appendChild(btn);
    });
}

function initUnitButtons() {
    const c = document.getElementById('unit-buttons');
    c.innerHTML = '';
    DEPLOYMENT_UNITS.forEach((unit, i) => {
        const btn = document.createElement('div');
        btn.className = 'unit-btn' + (i === selectedUnitIndex ? ' selected' : '');
        btn.textContent = `${unit.symbol} ${unit.name}`;
        btn.onclick = () => {
            selectedUnitIndex = i; selectedCellIndex = -1; selectedObjType = null;
            document.querySelectorAll('.unit-btn').forEach((b, j) => b.classList.toggle('selected', j === i));
            document.querySelectorAll('.cell-btn').forEach(b => b.classList.remove('selected'));
            document.querySelectorAll('.obj-btn').forEach(b => b.classList.remove('selected'));
        };
        c.appendChild(btn);
    });
}

function initObjTypes() {
    document.querySelectorAll('.obj-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.obj-btn').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            selectedObjType = btn.dataset.type;
            selectedCellIndex = -1; selectedUnitIndex = -1;
            document.querySelectorAll('.cell-btn').forEach(b => b.classList.remove('selected'));
            document.querySelectorAll('.unit-btn').forEach(b => b.classList.remove('selected'));
            updateObjDetail();
        });
    });
}

function switchTab(tab) {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-content').forEach(c => c.style.display = 'none');
    document.getElementById('tab-' + tab).style.display = 'flex';
    if (currentLevelIndex < 0) return;
    if (tab === 'units') renderUnitsMap();
    else if (tab === 'objectives') renderObjMap();
    else if (tab === 'behavior') renderBehaviorMap();
    else renderTerrainMap();
}

function newCampaign() {
    campaign = { name: '', levels: [] };
    currentLevelIndex = -1;
    document.getElementById('campaign-name').value = '';
    document.getElementById('level-list').innerHTML = '';
    document.getElementById('level-editor-section').style.display = 'none';
    document.getElementById('star-section').style.display = 'none';
    document.getElementById('ai-section').style.display = 'none';
    clearMap();
}

function addLevel() {
    const level = {
        id: 'level_' + (campaign.levels.length + 1),
        name: '第' + (campaign.levels.length + 1) + '关',
        description: '',
        gridWidth: 20, gridHeight: 15,
        cells: [], units: [], objectives: [],
        starLimits: { threeStar: 10, twoStar: 15, oneStar: 25 },
        player1Gold: 48, player2Gold: 48,
        aiDifficulty: 'normal'
    };
    initLevelCells(level);
    campaign.levels.push(level);
    updateLevelList();
    selectLevel(campaign.levels.length - 1);
}

function initLevelCells(level) {
    level.cells = [];
    for (let r = 0; r < level.gridHeight; r++) {
        level.cells[r] = [];
        for (let c = 0; c < level.gridWidth; c++) {
            level.cells[r][c] = { terrainType: 'plains', height: 0 };
        }
    }
}

function deleteLevel(index) {
    if (!confirm('确定删除第' + (index + 1) + '关？')) return;
    campaign.levels.splice(index, 1);
    if (currentLevelIndex === index) {
        currentLevelIndex = -1;
        document.getElementById('level-editor-section').style.display = 'none';
        document.getElementById('star-section').style.display = 'none';
        document.getElementById('ai-section').style.display = 'none';
        clearMap();
    } else if (currentLevelIndex > index) currentLevelIndex--;
    updateLevelList();
    if (currentLevelIndex >= 0) selectLevel(currentLevelIndex);
}

function updateLevelList() {
    const list = document.getElementById('level-list');
    list.innerHTML = '';
    campaign.levels.forEach((lv, i) => {
        const item = document.createElement('div');
        item.className = 'level-item' + (i === currentLevelIndex ? ' active' : '');
        item.innerHTML = `<div class="level-num">${i + 1}</div><div class="level-name-text">${lv.name}</div><button class="level-del-btn" onclick="event.stopPropagation();deleteLevel(${i})">x</button>`;
        item.onclick = () => selectLevel(i);
        list.appendChild(item);
    });
}

function selectLevel(index) {
    if (index < 0 || index >= campaign.levels.length) return;
    currentLevelIndex = index;
    const lv = campaign.levels[index];
    document.getElementById('level-editor-section').style.display = 'block';
    document.getElementById('star-section').style.display = 'block';
    document.getElementById('ai-section').style.display = 'block';
    document.getElementById('level-name').value = lv.name;
    document.getElementById('level-desc').value = lv.description || '';
    document.getElementById('map-width').value = lv.gridWidth;
    document.getElementById('map-height').value = lv.gridHeight;
    document.getElementById('player1-gold').value = lv.player1Gold;
    document.getElementById('player2-gold').value = lv.player2Gold;
    document.getElementById('star-3').value = lv.starLimits.threeStar;
    document.getElementById('star-2').value = lv.starLimits.twoStar;
    document.getElementById('star-1').value = lv.starLimits.oneStar;
    document.getElementById('ai-difficulty').value = lv.aiDifficulty || 'normal';
    gridWidth = lv.gridWidth; gridHeight = lv.gridHeight;
    mapData = lv.cells; placedUnits = lv.units; objectives = lv.objectives;
    updateLevelList();
    const activeTab = document.querySelector('.tab-btn.active');
    switchTab(activeTab ? activeTab.dataset.tab : 'terrain');
    updateObjList();
}

function updateCurrentLevel() {
    if (currentLevelIndex < 0) return;
    const lv = campaign.levels[currentLevelIndex];
    lv.name = document.getElementById('level-name').value;
    lv.description = document.getElementById('level-desc').value;
    lv.player1Gold = parseInt(document.getElementById('player1-gold').value) || 0;
    lv.player2Gold = parseInt(document.getElementById('player2-gold').value) || 0;
    lv.starLimits = {
        threeStar: parseInt(document.getElementById('star-3').value) || 10,
        twoStar: parseInt(document.getElementById('star-2').value) || 15,
        oneStar: parseInt(document.getElementById('star-1').value) || 25
    };
    lv.aiDifficulty = document.getElementById('ai-difficulty').value || 'normal';
    updateLevelList();
}

function resizeMap() {
    if (currentLevelIndex < 0) return;
    const newW = Math.max(5, parseInt(document.getElementById('map-width').value) || 20);
    const newH = Math.max(5, parseInt(document.getElementById('map-height').value) || 15);
    const lv = campaign.levels[currentLevelIndex];
    const newCells = [];
    for (let r = 0; r < newH; r++) {
        newCells[r] = [];
        for (let c = 0; c < newW; c++) {
            newCells[r][c] = (lv.cells[r] && lv.cells[r][c]) ? { ...lv.cells[r][c] } : { terrainType: 'plains', height: 0 };
        }
    }
    lv.cells = newCells; lv.gridWidth = newW; lv.gridHeight = newH;
    lv.units = lv.units.filter(u => u.row < newH && u.col < newW);
    lv.objectives = lv.objectives.filter(o => o.row < newH && o.col < newW);
    gridWidth = newW; gridHeight = newH;
    mapData = newCells; placedUnits = lv.units; objectives = lv.objectives;
    renderTerrainMap();
}

/* ─── Map Rendering ─── */
function renderTerrainMap() {
    renderCells('map-container', mapData, gridWidth, gridHeight, handleCellMouseDown, handleCellMouseEnter, handleCellRightClick, false, false);
}

function renderUnitsMap() {
    renderCells('map-container-units', mapData, gridWidth, gridHeight, handleUnitPlaceCellDown, handleUnitPlaceCellEnter, handleUnitRightClick, true, false);
}

function renderObjMap() {
    renderCells('map-container-obj', mapData, gridWidth, gridHeight, handleObjCellDown, null, handleObjRightClick, false, true);
}

function renderBehaviorMap() {
    renderCells('map-container-behavior', mapData, gridWidth, gridHeight, handleBehaviorCellDown, null, handleBehaviorRightClick, true, false);
}

function getCellColor(t, h) {
    const f = CELL_TYPES.find(ct => ct.terrain === t && ct.height === h);
    return f ? f.color : '#3F8F3F';
}

function renderCells(containerId, cells, w, h, onDown, onEnter, onRightClick, showUnits, showObjs) {
    const container = document.getElementById(containerId);
    container.innerHTML = '';
    const midCol = Math.floor(w / 2);
    for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
            const cd = cells[r] && cells[r][c] ? cells[r][c] : { terrainType: 'plains', height: 0 };
            const cell = document.createElement('div');
            cell.className = 'map-cell';
            cell.style.cssText = `width:30px;height:30px;left:${c*31}px;top:${r*31}px;background-color:${getCellColor(cd.terrainType, cd.height)};`;
            cell.dataset.row = r; cell.dataset.col = c;
            if (onDown) cell.addEventListener('mousedown', onDown);
            if (onEnter) cell.addEventListener('mouseenter', onEnter);
            if (onRightClick) cell.addEventListener('contextmenu', onRightClick);
            container.appendChild(cell);
        }
    }
    if (w > 2) {
        const div = document.createElement('div');
        div.className = 'map-divider';
        div.style.cssText = `position:absolute;top:0;left:${midCol*31-1}px;width:3px;height:100%;background:repeating-linear-gradient(to bottom,rgba(255,200,50,0.7) 0px,rgba(255,200,50,0.7) 8px,transparent 8px,transparent 16px);pointer-events:none;z-index:5;`;
        container.appendChild(div);
    }
    if (showUnits && placedUnits) {
        for (const u of placedUnits) {
            const el = document.createElement('div');
            el.className = 'placed-unit';
            el.style.cssText = `position:absolute;width:28px;height:28px;left:${u.col*31+1}px;top:${u.row*31+1}px;z-index:10;pointer-events:none;`;
            const isBehaviorView = containerId === 'map-container-behavior';
            if (isBehaviorView) {
                el.style.borderRadius = '50%';
                el.style.display = 'flex';
                el.style.alignItems = 'center';
                el.style.justifyContent = 'center';
                el.style.fontSize = '14px';
                el.style.border = u.player === 1 ? '2px solid #3b82f6' : '2px solid #ef4444';
                el.style.background = u.player === 1 ? 'rgba(59,130,246,0.3)' : 'rgba(239,68,68,0.3)';
                const def = DEPLOYMENT_UNITS.find(d => d.id === u.type);
                el.textContent = def ? def.symbol : '?';
                if (u.behaviors && u.behaviors.length > 0) {
                    el.style.boxShadow = '0 0 8px rgba(234,179,8,0.8)';
                }
            } else {
                UnitRenderer.render(el, { type: u.type, player: u.player, direction: 'right', occupiedCells: null }, null, { imagePrefix: '../' });
                el.style.borderRadius = '50%';
                el.style.overflow = 'hidden';
            }
            el.dataset.unitRow = u.row;
            el.dataset.unitCol = u.col;
            container.appendChild(el);
        }
    }
    if (showObjs && objectives) {
        for (const o of objectives) {
            const el = document.createElement('div');
            el.className = 'placed-obj';
            el.style.cssText = `position:absolute;width:32px;height:32px;left:${o.col*31}px;top:${o.row*31}px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:16px;z-index:12;pointer-events:none;`;
            el.style.border = o.player === 1 ? '3px solid #3b82f6' : '3px solid #ef4444';
            if (o.type === 'move_to') { el.style.background = 'rgba(34,197,94,0.85)'; el.textContent = '目'; }
            else if (o.type === 'attack') { el.style.background = 'rgba(239,68,68,0.85)'; el.textContent = '攻'; }
            container.appendChild(el);
        }
    }
}

/* ─── Terrain ─── */
function handleCellMouseDown(e) {
    if (e.button === 2 || selectedCellIndex < 0) return;
    isDragging = true; paintCell(e.target);
}
function handleCellMouseEnter(e) {
    if (isDragging && selectedCellIndex >= 0) paintCell(e.target);
}
function paintCell(cell) {
    if (!cell.dataset) return;
    const r = parseInt(cell.dataset.row), c = parseInt(cell.dataset.col);
    if (isNaN(r) || isNaN(c) || !mapData[r] || !mapData[r][c]) return;
    const ct = CELL_TYPES[selectedCellIndex];
    mapData[r][c].terrainType = ct.terrain; mapData[r][c].height = ct.height;
    cell.style.backgroundColor = ct.color;
}
function handleCellRightClick(e) { e.preventDefault(); }
document.addEventListener('mouseup', () => { isDragging = false; });

/* ─── Unit Placement ─── */
function handleUnitPlaceCellDown(e) {
    if (e.button === 2 || selectedUnitIndex < 0) return;
    isDragging = true; placeUnitAt(e.target);
}
function handleUnitPlaceCellEnter(e) {
    if (isDragging && selectedUnitIndex >= 0) placeUnitAt(e.target);
}

function setPlayer(p) {
    currentPlayer = p;
    document.querySelectorAll('.player-btn').forEach(b => b.classList.toggle('active', parseInt(b.dataset.player) === p));
}

function placeUnitAt(cell) {
    if (!cell.dataset) return;
    const r = parseInt(cell.dataset.row), c = parseInt(cell.dataset.col);
    if (isNaN(r) || isNaN(c)) return;
    const def = DEPLOYMENT_UNITS[selectedUnitIndex];
    if (!def) return;
    const idx = placedUnits.findIndex(u => u.row === r && u.col === c);
    if (idx >= 0) placedUnits.splice(idx, 1);
    placedUnits.push({ type: def.id, player: currentPlayer, row: r, col: c, behaviors: [] });
    placedUnits = [...placedUnits];
    renderUnitsMap();
    syncUnitsToLevel();
}

function handleUnitRightClick(e) {
    e.preventDefault();
    const cell = e.target;
    if (!cell.dataset) return;
    const r = parseInt(cell.dataset.row), c = parseInt(cell.dataset.col);
    const idx = placedUnits.findIndex(u => u.row === r && u.col === c);
    if (idx >= 0) { placedUnits.splice(idx, 1); renderUnitsMap(); syncUnitsToLevel(); }
}

function clearUnits() {
    placedUnits = []; renderUnitsMap();
    if (currentLevelIndex >= 0) campaign.levels[currentLevelIndex].units = [];
}

function syncUnitsToLevel() {
    if (currentLevelIndex >= 0) campaign.levels[currentLevelIndex].units = [...placedUnits];
}

function clearMap() {
    mapData = [];
    placedUnits = [];
    objectives = [];
    for (let r = 0; r < gridHeight; r++) {
        mapData[r] = [];
        for (let c = 0; c < gridWidth; c++) {
            mapData[r][c] = { terrainType: 'plains', height: 0 };
        }
    }
    renderTerrainMap();
}

/* ─── Objectives ─── */
function selectObjectiveType(type) {
    selectedObjType = type;
    document.querySelectorAll('.obj-btn').forEach(b => b.classList.remove('selected'));
    document.querySelector('.obj-btn[data-type="' + type + '"]')?.classList.add('selected');
    updateObjDetail();
}
function updateObjDetail() {
    const detail = document.getElementById('obj-detail');
    if (!selectedObjType) { detail.innerHTML = '<span style="color:#64748b;">选择一个目标类型</span>'; return; }
    if (selectedObjType === 'move_to') {
        detail.innerHTML = '<div>移动到目标点</div><div style="font-size:12px;color:#94a3b8;margin-top:4px;">在地图上点击放置目标点。玩家单位到达该位置即达成。</div>';
    } else if (selectedObjType === 'attack') {
        detail.innerHTML = `<div>摧毁目标</div><div style="margin-top:6px;"><label style="font-size:12px;">目标生命值: </label><input type="number" id="obj-target-hp" value="10" min="1" style="width:60px;padding:4px;background:#0f172a;border:1px solid #475569;color:#e2e8f0;border-radius:3px;"></div><div style="font-size:12px;color:#94a3b8;margin-top:4px;">在地图上点击放置可攻击目标。</div>`;
    } else if (selectedObjType === 'defeat_all') {
        detail.innerHTML = '<div>消灭所有敌人</div><div style="font-size:12px;color:#94a3b8;margin-top:4px;">消灭地图上所有敌方单位即达成。</div>';
    } else if (selectedObjType === 'survive') {
        detail.innerHTML = `<div>存活N回合</div><div style="margin-top:6px;"><label style="font-size:12px;">需要存活回合数: </label><input type="number" id="obj-survive-turns" value="10" min="1" style="width:60px;padding:4px;background:#0f172a;border:1px solid #475569;color:#e2e8f0;border-radius:3px;"></div><div style="font-size:12px;color:#94a3b8;margin-top:4px;">存活指定回合数即达成。</div>`;
    }
}
function handleObjCellDown(e) {
    if (e.button === 2 || !selectedObjType || selectedObjType === 'defeat_all' || selectedObjType === 'survive') return;
    isDragging = true; placeObjAt(e.target);
}
function placeObjAt(cell) {
    if (!cell.dataset) return;
    const r = parseInt(cell.dataset.row), c = parseInt(cell.dataset.col);
    if (isNaN(r) || isNaN(c)) return;
    const idx = objectives.findIndex(o => o.row === r && o.col === c);
    if (idx >= 0) objectives.splice(idx, 1);
    const player = currentPlayer;
    const obj = { type: selectedObjType, row: r, col: c, player };
    if (selectedObjType === 'attack') obj.targetHealth = parseInt(document.getElementById('obj-target-hp')?.value) || 10;
    if (selectedObjType === 'survive') obj.turns = parseInt(document.getElementById('obj-survive-turns')?.value) || 10;
    objectives.push(obj);
    if (currentLevelIndex >= 0) campaign.levels[currentLevelIndex].objectives = [...objectives];
    renderObjMap(); updateObjList();
}
function handleObjRightClick(e) {
    e.preventDefault();
    const cell = e.target;
    if (!cell.dataset) return;
    const r = parseInt(cell.dataset.row), c = parseInt(cell.dataset.col);
    const idx = objectives.findIndex(o => o.row === r && o.col === c);
    if (idx >= 0) { objectives.splice(idx, 1); renderObjMap(); updateObjList(); if (currentLevelIndex >= 0) campaign.levels[currentLevelIndex].objectives = [...objectives]; }
}
function removeObj(index) {
    objectives.splice(index, 1); renderObjMap(); updateObjList();
    if (currentLevelIndex >= 0) campaign.levels[currentLevelIndex].objectives = [...objectives];
}
function updateObjList() {
    const list = document.getElementById('obj-list');
    let html = '<h4>已添加目标</h4>';
    if (objectives.length === 0) html += '<div style="font-size:12px;color:#64748b;padding:8px;">暂无目标</div>';
    objectives.forEach((o, i) => {
        let label = '';
        if (o.type === 'move_to') label = '移动到 (' + o.row + ',' + o.col + ')';
        else if (o.type === 'attack') label = '摧毁 (' + o.row + ',' + o.col + ') HP:' + o.targetHealth;
        else if (o.type === 'defeat_all') label = '消灭所有敌人';
        else if (o.type === 'survive') label = '存活' + o.turns + '回合';
        html += '<div class="obj-list-item"><span>' + label + '</span><button class="obj-del-btn" onclick="removeObj(' + i + ')">x</button></div>';
    });
    list.innerHTML = html;
}

/* ─── Unit Behaviors (Patrol / Attack-at-position / Detect-enemy) ─── */
function selectBehaviorUnit(row, col) {
    const idx = placedUnits.findIndex(u => u.row === row && u.col === col);
    if (idx < 0) return;
    selectedBehaviorUnitIndex = idx;
    const unit = placedUnits[idx];
    const panel = document.getElementById('behavior-panel');
    panel.style.display = 'block';
    const def = DEPLOYMENT_UNITS.find(d => d.id === unit.type);
    let html = `<h4>行为设定: ${def ? def.name : '单位'} (${unit.row},${unit.col}) 玩家${unit.player}</h4>`;
    if (!unit.behaviors) unit.behaviors = [];
    const behaviorList = ['patrol', 'attack_at', 'detect_attack'];
    const behaviorLabels = { patrol: '循环移动', attack_at: '定点攻击', detect_attack: '遇敌攻击' };
    for (const bt of behaviorList) {
        const existing = unit.behaviors.find(b => b.type === bt);
        const checked = existing ? 'checked' : '';
        html += `<label style="display:block;margin:6px 0;font-size:13px;"><input type="checkbox" class="behavior-chk" data-behavior="${bt}" ${checked}> ${behaviorLabels[bt]}</label>`;
        if (bt === 'patrol' && existing) {
            const pathStr = (existing.path || []).map(p => `(${p.row},${p.col})`).join(' → ');
            html += `<div style="font-size:12px;color:#94a3b8;margin-left:20px;">路径: ${pathStr || '未设定'}<br><button class="action-btn secondary" style="font-size:11px;padding:2px 8px;margin-top:4px;" onclick="startPatrolPath(${idx})">设定路径</button></div>`;
        }
        if (bt === 'attack_at' && existing) {
            html += `<div style="font-size:12px;color:#94a3b8;margin-left:20px;">攻击位置: (${existing.targetRow},${existing.targetCol})<br><button class="action-btn secondary" style="font-size:11px;padding:2px 8px;margin-top:4px;" onclick="startAttackAtPlace(${idx})">设定位置</button></div>`;
        }
        if (bt === 'detect_attack' && existing) {
            html += `<div style="font-size:12px;color:#94a3b8;margin-left:20px;">在 <input type="number" id="detect-range-${idx}" value="${existing.range || 3}" min="1" max="10" style="width:50px;padding:2px;background:#0f172a;border:1px solid #475569;color:#e2e8f0;border-radius:2px;"> 格范围内检测到敌人时攻击</div>`;
        }
    }
    html += `<button class="action-btn primary" style="margin-top:8px;width:100%;font-size:12px;" onclick="applyBehaviors(${idx})">应用</button>`;
    html += `<button class="action-btn" style="margin-top:4px;width:100%;font-size:12px;" onclick="closeBehaviorPanel()">完成</button>`;
    panel.innerHTML = html;
    renderBehaviorMap();
}

function startPatrolPath(idx) {
    placingPatrolPath = true;
    selectedBehaviorUnitIndex = idx;
    alert('请依次点击地图上的格子设定巡逻路径（右键结束）');
}

function startAttackAtPlace(idx) {
    selectedBehaviorUnitIndex = idx;
    const unit = placedUnits[idx];
    if (!unit.behaviors) unit.behaviors = [];
    let behavior = unit.behaviors.find(b => b.type === 'attack_at');
    if (!behavior) { behavior = { type: 'attack_at', targetRow: unit.row, targetCol: unit.col }; unit.behaviors.push(behavior); }
    alert('请点击地图上的目标位置');
    window._pendingAttackAt = true;
}

function handleBehaviorCellDown(e) {
    if (e.button === 2) return;
    const cell = e.target;
    if (!cell.dataset) return;
    const r = parseInt(cell.dataset.row), c = parseInt(cell.dataset.col);
    if (isNaN(r) || isNaN(c)) return;
    if (placingPatrolPath && selectedBehaviorUnitIndex >= 0) {
        const unit = placedUnits[selectedBehaviorUnitIndex];
        if (!unit.behaviors) unit.behaviors = [];
        let patrol = unit.behaviors.find(b => b.type === 'patrol');
        if (!patrol) { patrol = { type: 'patrol', path: [] }; unit.behaviors.push(patrol); }
        if (!patrol.path) patrol.path = [];
        if (patrol.path.length === 0 || (patrol.path[patrol.path.length - 1].row !== r || patrol.path[patrol.path.length - 1].col !== c)) {
            patrol.path.push({ row: r, col: c });
        }
        renderBehaviorMap();
        selectBehaviorUnit(r, c);
        return;
    }
    if (window._pendingAttackAt && selectedBehaviorUnitIndex >= 0) {
        const unit = placedUnits[selectedBehaviorUnitIndex];
        if (!unit.behaviors) unit.behaviors = [];
        let behavior = unit.behaviors.find(b => b.type === 'attack_at');
        if (!behavior) { behavior = { type: 'attack_at' }; unit.behaviors.push(behavior); }
        behavior.targetRow = r; behavior.targetCol = c;
        window._pendingAttackAt = false;
        renderBehaviorMap();
        selectBehaviorUnit(r, c);
        return;
    }
    selectBehaviorUnit(r, c);
}

function handleBehaviorRightClick(e) {
    e.preventDefault();
    if (placingPatrolPath) {
        placingPatrolPath = false;
        renderBehaviorMap();
        return;
    }
    if (window._pendingAttackAt) {
        window._pendingAttackAt = false;
        return;
    }
}

function applyBehaviors(idx) {
    const unit = placedUnits[idx];
    if (!unit) return;
    if (!unit.behaviors) unit.behaviors = [];
    const checkboxes = document.querySelectorAll('.behavior-chk');
    const appliedTypes = new Set();
    checkboxes.forEach(cb => {
        if (cb.checked) {
            appliedTypes.add(cb.dataset.behavior);
        }
    });
    const detectRangeInput = document.getElementById(`detect-range-${idx}`);
    const detectRange = detectRangeInput ? parseInt(detectRangeInput.value) || 3 : 3;
    unit.behaviors = unit.behaviors.filter(b => appliedTypes.has(b.type));
    for (const bt of appliedTypes) {
        if (!unit.behaviors.find(b => b.type === bt)) {
            const newB = { type: bt };
            if (bt === 'patrol') newB.path = [];
            if (bt === 'detect_attack') newB.range = detectRange;
            if (bt === 'attack_at') newB.targetRow = unit.row; newB.targetCol = unit.col;
            unit.behaviors.push(newB);
        }
    }
    const detectB = unit.behaviors.find(b => b.type === 'detect_attack');
    if (detectB) detectB.range = detectRange;
    syncUnitsToLevel();
    renderBehaviorMap();
    alert('行为已保存！');
}

function closeBehaviorPanel() {
    document.getElementById('behavior-panel').style.display = 'none';
    selectedBehaviorUnitIndex = -1;
}

/* ─── Save / Load ─── */
function saveCampaign() {
    const name = document.getElementById('campaign-name').value.trim();
    if (!name) { alert('请输入关卡包名称！'); return; }
    campaign.name = name;
    if (currentLevelIndex >= 0) updateCurrentLevel();
    const payload = { n: name, levels: campaign.levels.map(lv => ({
        i: lv.id, n: lv.name, d: lv.description,
        w: lv.gridWidth, h: lv.gridHeight,
        c: SaveCodec.encodeGrid(lv.cells, lv.gridWidth, lv.gridHeight),
        u: lv.units.map(u => ({ t: u.type, p: u.player, r: u.row, col: u.col, b: u.behaviors })),
        o: lv.objectives,
        s: lv.starLimits,
        g1: lv.player1Gold, g2: lv.player2Gold,
        ai: lv.aiDifficulty || 'normal'
    }))};
    ApiClient.saveCampaign(name, payload).then(r => {
        if (r.success) alert('关卡包保存成功！');
    }).catch(err => alert('保存失败: ' + err.message));
}

function showLoadCampaignModal() {
    ApiClient.listCampaigns().then(campaigns => {
        if (!campaigns || campaigns.length === 0) { alert('服务器上没有关卡包'); return; }
        const names = campaigns.map((m, i) => `${i + 1}. ${m.name || m.filename}`).join('\n');
        const choice = prompt(`选择关卡包 (输入编号 1-${campaigns.length}):\n${names}`);
        if (!choice) return;
        const index = parseInt(choice) - 1;
        if (index < 0 || index >= campaigns.length) { alert('无效的选择'); return; }
        ApiClient.loadCampaign(campaigns[index].filename).then(data => {
            if (data.levels) {
                campaign = { name: data.n || '', levels: data.levels.map(lv => ({
                    id: lv.i, name: lv.n, description: lv.d || '',
                    gridWidth: lv.w, gridHeight: lv.h,
                    cells: SaveCodec.decodeGrid(lv.c, lv.w, lv.h),
                    units: (lv.u || []).map(ud => ({ type: ud.t, player: ud.p, row: ud.r, col: ud.col || ud.c, behaviors: ud.b || [] })),
                    objectives: lv.o || [],
                    starLimits: lv.s || { threeStar: 10, twoStar: 15, oneStar: 25 },
                    player1Gold: lv.g1 || 48, player2Gold: lv.g2 || 48,
                    aiDifficulty: lv.ai || 'normal'
                }))};
                document.getElementById('campaign-name').value = campaign.name;
                updateLevelList();
                if (campaign.levels.length > 0) selectLevel(0);
                alert('关卡包加载成功！');
            } else { alert('无效的关卡包数据'); }
        }).catch(err => alert('加载失败: ' + err.message));
    }).catch(err => alert('获取列表失败: ' + err.message));
}

function handleLoadCampaignFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
        try { const data = JSON.parse(ev.target.result); if (data.levels) { /* same as above */ } } catch(err) { alert('加载失败: ' + err.message); }
    }; reader.readAsText(file); e.target.value = '';
}

document.addEventListener('DOMContentLoaded', init);
