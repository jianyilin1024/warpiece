let GRID_WIDTH = 50;
let GRID_HEIGHT = 30;
const CELL_SIZE = 30;
const MIN_WIDTH = 10;
const MIN_HEIGHT = 10;
const MAX_WIDTH = 100;
const MAX_HEIGHT = 100;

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

// 当前选择的玩家（用于放置单位）
let currentPlayer = 1;

// 单位定义（渲染由 UnitRenderer 统一管理）
const DEPLOYMENT_UNITS = [
    { id: 'civilian', name: '民夫', basePrice: 6 },
    { id: 'strong_civilian', name: '健壮民夫', basePrice: 8 },
    { id: 'swift_civilian', name: '迅捷民夫', basePrice: 4 },
    { id: 'thrower_civilian', name: '投掷者民夫', basePrice: 6 },
    { id: 'axe_warrior', name: '战斧兵', basePrice: 10 },
    { id: 'armor_destroyer', name: '破甲锥手', basePrice: 4 },
    { id: 'sword_warrior', name: '剑士', basePrice: 6 },
    { id: 'spearman', name: '长矛兵', basePrice: 7 },
    { id: 'strongman', name: '壮汉', basePrice: 8 },
    { id: 'shield_bearer', name: '盾兵', basePrice: 12 },
    { id: 'archer', name: '弓箭手', basePrice: 6 },
    { id: 'crossbowman', name: '弩手', basePrice: 6 },
    { id: 'cavalry', name: '轻骑兵', basePrice: 16 },
    { id: 'knight', name: '骑士', basePrice: 36 },
    { id: 'knight_apprentice', name: '骑士学徒', basePrice: 8 },
    { id: 'mage', name: '魔法师', basePrice: 32 },
    { id: 'healer', name: '治疗师', basePrice: 32 },
    { id: 'ballista', name: '床弩', basePrice: 32 },
    { id: 'elephant_warrior', name: '象兵', basePrice: 100 }
];

let mapData = [];
let selectedCellIndex = 4;

let placedUnits = [];
let selectedUnitIndex = -1;

let isDragging = false;
let isDraggingMap = false;
let isPainting = false;
let lastMouseX = 0;
let lastMouseY = 0;

const mapTransform = { x: 0, y: 0, scale: 1 };

let history = [];
let isUndoRedo = false;

function saveState() {
    if (isUndoRedo) return;
    const state = JSON.stringify(mapData);
    history.push(state);
    if (history.length > 50) history.shift();
}

function undo() {
    if (history.length === 0) return;
    isUndoRedo = true;
    const prevState = history.pop();
    mapData = JSON.parse(prevState);
    renderMap();
    isUndoRedo = false;
}

document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'z') {
        e.preventDefault();
        undo();
    }
});

function initCellButtons() {
    const container = document.getElementById('cell-buttons');
    container.innerHTML = '';
    
    CELL_TYPES.forEach((cellType, index) => {
        const btn = document.createElement('div');
        btn.className = 'cell-btn' + (index === selectedCellIndex ? ' selected' : '');
        btn.style.backgroundColor = cellType.color;
        btn.textContent = cellType.name;
        btn.onclick = () => selectCell(index);
        container.appendChild(btn);
    });
}

function selectCell(index) {
    selectedCellIndex = index;
    selectedUnitIndex = -1;
    document.querySelectorAll('.cell-btn').forEach((btn, i) => {
        btn.classList.toggle('selected', i === index);
    });
    document.querySelectorAll('.unit-btn').forEach((btn) => {
        btn.classList.remove('selected');
    });
}

function initUnitButtons() {
    const container = document.getElementById('unit-buttons');
    container.innerHTML = '';
    DEPLOYMENT_UNITS.forEach((unit, index) => {
        const btn = document.createElement('div');
        btn.className = 'unit-btn' + (index === selectedUnitIndex ? ' selected' : '');
        
        const preview = document.createElement('div');
        preview.style.cssText = 'width:24px;height:24px;flex-shrink:0;position:relative;margin-right:8px;';
        UnitRenderer.render(preview, { type: unit.id, player: currentPlayer, direction: 'right' }, null, { imagePrefix: '../' });
        
        const text = document.createElement('span');
        text.textContent = `${unit.name} (${unit.basePrice}金币)`;
        
        btn.appendChild(preview);
        btn.appendChild(text);
        btn.title = `${unit.name} - ${unit.basePrice}金币 (玩家${currentPlayer})`;
        btn.onclick = () => selectUnit(index);
        btn.style.display = 'flex';
        btn.style.alignItems = 'center';
        container.appendChild(btn);
    });
}

function selectPlayer(player) {
    currentPlayer = player;
    
    const p1Btn = document.getElementById('player1-btn');
    const p2Btn = document.getElementById('player2-btn');
    
    if (player === 1) {
        p1Btn.style.border = '2px solid #3b82f6';
        p1Btn.style.background = 'rgba(59, 130, 246, 0.3)';
        p1Btn.style.color = '#fff';
        p2Btn.style.border = '2px solid #666';
        p2Btn.style.background = 'transparent';
        p2Btn.style.color = '#ccc';
    } else {
        p2Btn.style.border = '2px solid #ef4444';
        p2Btn.style.background = 'rgba(239, 68, 68, 0.3)';
        p2Btn.style.color = '#fff';
        p1Btn.style.border = '2px solid #666';
        p1Btn.style.background = 'transparent';
        p1Btn.style.color = '#ccc';
    }
    
    const unitBtns = document.querySelectorAll('.unit-btn');
    unitBtns.forEach((btn, index) => {
        const unit = DEPLOYMENT_UNITS[index];
        if (unit) {
            const preview = btn.querySelector('div:first-child');
            if (preview) {
                preview.innerHTML = '';
                UnitRenderer.render(preview, { type: unit.id, player: currentPlayer, direction: 'right' }, null, { imagePrefix: '../' });
            }
            btn.title = `${unit.name} - ${unit.basePrice}金币 (玩家${currentPlayer})`;
        }
    });
}

function selectUnit(index) {
    selectedUnitIndex = index;
    selectedCellIndex = -1;
    document.querySelectorAll('.unit-btn').forEach((btn, i) => {
        btn.classList.toggle('selected', i === index);
    });
    document.querySelectorAll('.cell-btn').forEach((btn) => {
        btn.classList.remove('selected');
    });
}

function initMapData() {
    mapData = [];
    for (let row = 0; row < GRID_HEIGHT; row++) {
        mapData[row] = [];
        for (let col = 0; col < GRID_WIDTH; col++) {
            mapData[row][col] = {
                terrainType: 'plains',
                height: 0,
                states: []
            };
        }
    }
}

/**
 * 调整地图尺寸
 * @param {number} newWidth - 新宽度
 * @param {number} newHeight - 新高度
 * @param {string} anchor - 锚点位置 ('center', 'topleft', 'topright', 'bottomleft', 'bottomright')
 */
function resizeMap(newWidth, newHeight, anchor = 'center') {
    // 限制尺寸范围
    newWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, newWidth));
    newHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, newHeight));
    
    if (newWidth === GRID_WIDTH && newHeight === GRID_HEIGHT) {
        return;
    }
    
    saveState();
    
    const oldData = mapData;
    const oldUnits = placedUnits;
    const oldWidth = GRID_WIDTH;
    const oldHeight = GRID_HEIGHT;
    
    // 更新尺寸
    GRID_WIDTH = newWidth;
    GRID_HEIGHT = newHeight;
    
    // 创建新地图数据
    initMapData();
    
    // 计算偏移量
    let offsetRow = 0, offsetCol = 0;
    switch (anchor) {
        case 'center':
            offsetRow = Math.floor((newHeight - oldHeight) / 2);
            offsetCol = Math.floor((newWidth - oldWidth) / 2);
            break;
        case 'topleft':
            offsetRow = 0;
            offsetCol = 0;
            break;
        case 'topright':
            offsetRow = 0;
            offsetCol = newWidth - oldWidth;
            break;
        case 'bottomleft':
            offsetRow = newHeight - oldHeight;
            offsetCol = 0;
            break;
        case 'bottomright':
            offsetRow = newHeight - oldHeight;
            offsetCol = newWidth - oldWidth;
            break;
    }
    
    // 复制旧数据到新地图
    for (let row = 0; row < oldHeight; row++) {
        for (let col = 0; col < oldWidth; col++) {
            const newRow = row + offsetRow;
            const newCol = col + offsetCol;
            if (newRow >= 0 && newRow < newHeight && newCol >= 0 && newCol < newWidth) {
                mapData[newRow][newCol] = oldData[row][col];
            }
        }
    }
    
    // 调整单位位置
    placedUnits = [];
    for (const unit of oldUnits) {
        const newRow = unit.row + offsetRow;
        const newCol = unit.col + offsetCol;
        if (newRow >= 0 && newRow < newHeight && newCol >= 0 && newCol < newWidth) {
            placedUnits.push({
                ...unit,
                row: newRow,
                col: newCol
            });
        }
    }
    
    renderMap();
}

/**
 * 显示调整尺寸对话框
 */
function showResizeModal() {
    const existingModal = document.querySelector('.resize-modal-overlay');
    if (existingModal) {
        existingModal.remove();
    }
    
    const overlay = document.createElement('div');
    overlay.className = 'save-modal-overlay resize-modal-overlay';
    
    const modal = document.createElement('div');
    modal.className = 'save-modal';
    
    modal.innerHTML = `
        <h3 class="save-modal-title">调整地图尺寸</h3>
        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #ccc;">宽度 (${MIN_WIDTH}-${MAX_WIDTH})</label>
            <input type="number" class="save-modal-input" id="map-width-input" 
                   value="${GRID_WIDTH}" min="${MIN_WIDTH}" max="${MAX_WIDTH}">
        </div>
        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #ccc;">高度 (${MIN_HEIGHT}-${MAX_HEIGHT})</label>
            <input type="number" class="save-modal-input" id="map-height-input" 
                   value="${GRID_HEIGHT}" min="${MIN_HEIGHT}" max="${MAX_HEIGHT}">
        </div>
        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #ccc;">锚点位置</label>
            <select class="save-modal-input" id="map-anchor-select" style="cursor: pointer;">
                <option value="center">中心 (保持中心不变)</option>
                <option value="topleft">左上角</option>
                <option value="topright">右上角</option>
                <option value="bottomleft">左下角</option>
                <option value="bottomright">右下角</option>
            </select>
        </div>
        <div class="save-modal-buttons">
            <button class="save-modal-btn confirm" id="confirm-resize">调整</button>
            <button class="save-modal-btn cancel" id="cancel-resize">取消</button>
        </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    const widthInput = modal.querySelector('#map-width-input');
    const heightInput = modal.querySelector('#map-height-input');
    const anchorSelect = modal.querySelector('#map-anchor-select');
    const confirmBtn = modal.querySelector('#confirm-resize');
    const cancelBtn = modal.querySelector('#cancel-resize');
    
    const closeModal = () => {
        overlay.remove();
    };
    
    const doResize = () => {
        const newWidth = parseInt(widthInput.value);
        const newHeight = parseInt(heightInput.value);
        const anchor = anchorSelect.value;
        
        if (isNaN(newWidth) || isNaN(newHeight)) {
            alert('请输入有效的数字！');
            return;
        }
        
        resizeMap(newWidth, newHeight, anchor);
        closeModal();
    };
    
    confirmBtn.addEventListener('click', doResize);
    cancelBtn.addEventListener('click', closeModal);
    
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            closeModal();
        }
    });
}

function updateMapTransform() {
    const container = document.getElementById('map-container');
    if (container) {
        container.style.transform = `translate(${mapTransform.x}px, ${mapTransform.y}px) scale(${mapTransform.scale})`;
    }
}

function renderMap() {
    const container = document.getElementById('map-container');
    container.innerHTML = '';
    
    const midCol = Math.floor(GRID_WIDTH / 2);
    
    for (let row = 0; row < GRID_HEIGHT; row++) {
        for (let col = 0; col < GRID_WIDTH; col++) {
            const cellData = mapData[row][col];
            const cell = document.createElement('div');
            cell.className = 'map-cell';
            cell.style.left = (col * CELL_SIZE) + 'px';
            cell.style.top = (row * CELL_SIZE) + 'px';
            cell.style.backgroundColor = getCellColor(cellData.terrainType, cellData.height);
            cell.dataset.row = row;
            cell.dataset.col = col;
            
            cell.addEventListener('mousedown', handleCellMouseDown);
            cell.addEventListener('mouseenter', handleCellMouseEnter);
            cell.addEventListener('contextmenu', handleCellRightClick);
            cell.addEventListener('dragstart', (e) => e.preventDefault());

            container.appendChild(cell);
        }
    }
    
    const divider = document.createElement('div');
    divider.className = 'map-divider';
    divider.style.left = (midCol * CELL_SIZE - 1) + 'px';
    divider.title = '玩家分界线';
    container.appendChild(divider);
    
    for (const unit of placedUnits) {
        renderPlacedUnit(unit, container);
    }
    
    const totalGold = placedUnits.reduce((sum, u) => sum + getUnitPrice(u.type), 0);
    document.getElementById('map-info').textContent = `${GRID_WIDTH} x ${GRID_HEIGHT}  |  单位: ${placedUnits.length}  |  总消耗: ${totalGold}金币`;
    updateMapTransform();
}

function getOccupiedCellsForEditor(type, row, col, direction) {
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
        const dir = direction || 'right';
        switch (dir) {
            case 'right': return [{ row, col }, { row, col: col + 1 }];
            case 'up': return [{ row, col }, { row: row - 1, col }];
            case 'left': return [{ row, col }, { row, col: col - 1 }];
            case 'down': return [{ row, col }, { row: row + 1, col }];
            default: return [{ row, col }, { row, col: col + 1 }];
        }
    }
    return [{ row, col }];
}

function getUnitBoundingBox(occupiedCells) {
    if (!occupiedCells || occupiedCells.length <= 1) return null;
    const rows = occupiedCells.map(c => c.row);
    const cols = occupiedCells.map(c => c.col);
    return {
        minRow: Math.min(...rows),
        minCol: Math.min(...cols),
        maxRow: Math.max(...rows),
        maxCol: Math.max(...cols),
        width: Math.max(...cols) - Math.min(...cols) + 1,
        height: Math.max(...rows) - Math.min(...rows) + 1
    };
}

function renderPlacedUnit(unit, container) {
    const unitDef = DEPLOYMENT_UNITS.find(u => u.id === unit.type);
    if (!unitDef) return null;

    const occupiedCells = getOccupiedCellsForEditor(unit.type, unit.row, unit.col);
    const box = getUnitBoundingBox(occupiedCells);

    const unitEl = document.createElement('div');
    unitEl.className = 'placed-unit';
    unitEl.dataset.unitIndex = placedUnits.indexOf(unit);
    unitEl.title = `${unitDef.name} (玩家${unit.player})`;

    if (box) {
        unitEl.style.left = (box.minCol * CELL_SIZE) + 'px';
        unitEl.style.top = (box.minRow * CELL_SIZE) + 'px';
        unitEl.style.width = (box.width * CELL_SIZE) + 'px';
        unitEl.style.height = (box.height * CELL_SIZE) + 'px';
        unitEl.style.zIndex = '10';
    } else {
        unitEl.style.left = (unit.col * CELL_SIZE) + 'px';
        unitEl.style.top = (unit.row * CELL_SIZE) + 'px';
        unitEl.style.width = CELL_SIZE + 'px';
        unitEl.style.height = CELL_SIZE + 'px';
    }
    UnitRenderer.render(unitEl, { type: unit.type, player: unit.player, direction: unit.direction || 'right', occupiedCells }, null, { imagePrefix: '../' });
    if (container) container.appendChild(unitEl);
    return unitEl;
}

function removeUnitDOM(index) {
    const el = document.querySelector(`.placed-unit[data-unit-index="${index}"]`);
    if (el) el.remove();
}

function findUnitByOccupiedCell(row, col) {
    for (let i = placedUnits.length - 1; i >= 0; i--) {
        const unit = placedUnits[i];
        const occ = getOccupiedCellsForEditor(unit.type, unit.row, unit.col);
        if (occ.some(c => c.row === row && c.col === col)) return i;
    }
    return -1;
}

function getUnitPrice(unitType) {
    const found = DEPLOYMENT_UNITS.find(u => u.id === unitType);
    return found ? found.basePrice : 0;
}

function getCellColor(terrainType, height) {
    const cellType = CELL_TYPES.find(ct => ct.terrain === terrainType && ct.height === height);
    return cellType ? cellType.color : '#3F8F3F';
}

function handleCellMouseDown(e) {
    if (e.ctrlKey) return;
    if (e.button === 2) return;
    isPainting = true;
    
    if (selectedUnitIndex >= 0) {
        placeUnitAt(e.target);
    } else {
        paintCell(e.target);
    }
}

function handleCellMouseEnter(e) {
    if (isPainting) {
        if (selectedUnitIndex >= 0) {
            placeUnitAt(e.target);
        } else {
            paintCell(e.target);
        }
    }
}

function handleCellRightClick(e) {
    e.preventDefault();
    const row = parseInt(e.target.dataset.row);
    const col = parseInt(e.target.dataset.col);
    if (isNaN(row) || isNaN(col)) return;
    
    const idx = findUnitByOccupiedCell(row, col);
    if (idx >= 0) {
        removeUnitDOM(idx);
        placedUnits.splice(idx, 1);
    }
}

function paintCell(cell) {
    if (!cell.dataset.row) return;
    const row = parseInt(cell.dataset.row);
    const col = parseInt(cell.dataset.col);
    
    const cellType = CELL_TYPES[selectedCellIndex];
    
    const hasChanged = mapData[row][col].terrainType !== cellType.terrain || 
                       mapData[row][col].height !== cellType.height;
    if (hasChanged) {
        saveState();
    }
    
    mapData[row][col].terrainType = cellType.terrain;
    mapData[row][col].height = cellType.height;
    
    cell.style.backgroundColor = cellType.color;
}

function placeUnitAt(cell) {
    if (!cell.dataset.row) return;
    const row = parseInt(cell.dataset.row);
    const col = parseInt(cell.dataset.col);
    const unitDef = DEPLOYMENT_UNITS[selectedUnitIndex];
    if (!unitDef) return;

    const newOccupied = getOccupiedCellsForEditor(unitDef.id, row, col);
    for (const oc of newOccupied) {
        if (oc.row < 0 || oc.row >= GRID_HEIGHT || oc.col < 0 || oc.col >= GRID_WIDTH) return;
    }

    const container = document.getElementById('map-container');
    for (let i = placedUnits.length - 1; i >= 0; i--) {
        const existing = placedUnits[i];
        const existingOcc = getOccupiedCellsForEditor(existing.type, existing.row, existing.col);
        const overlap = existingOcc.some(ec => newOccupied.some(nc => nc.row === ec.row && nc.col === ec.col));
        if (overlap) {
            removeUnitDOM(i);
            placedUnits.splice(i, 1);
        }
    }

    const newIndex = placedUnits.length;
    placedUnits.push({
        type: unitDef.id,
        player: currentPlayer,
        row: row,
        col: col
    });

    const freshUnit = placedUnits[newIndex];
    const el = renderPlacedUnit(freshUnit, container);
    if (el) el.dataset.unitIndex = newIndex;
}

document.addEventListener('mouseup', () => {
    isDragging = false;
    isDraggingMap = false;
    isPainting = false;
    const viewport = document.getElementById('map-viewport');
    if (viewport) viewport.style.cursor = '';
});

const viewport = document.getElementById('map-viewport');

viewport.addEventListener('mousedown', (e) => {
    if (e.ctrlKey || e.button === 1) {
        isDraggingMap = true;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        viewport.style.cursor = 'grabbing';
        return;
    }
});

document.addEventListener('mousemove', (e) => {
    if (isDraggingMap) {
        const deltaX = e.clientX - lastMouseX;
        const deltaY = e.clientY - lastMouseY;
        mapTransform.x += deltaX;
        mapTransform.y += deltaY;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        updateMapTransform();
    }
});

viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    const zoomIntensity = 0.1;
    const zoom = Math.exp((e.deltaY > 0 ? -1 : 1) * zoomIntensity);

    mapTransform.x -= (mouseX - mapTransform.x) * (zoom - 1);
    mapTransform.y -= (mouseY - mapTransform.y) * (zoom - 1);
    mapTransform.scale = Math.max(0.3, Math.min(3, mapTransform.scale * zoom));

    updateMapTransform();
}, { passive: false });

function showSaveMapModal() {
    const existingModal = document.querySelector('.save-modal-overlay');
    if (existingModal) {
        existingModal.remove();
    }
    
    const overlay = document.createElement('div');
    overlay.className = 'save-modal-overlay';
    
    const modal = document.createElement('div');
    modal.className = 'save-modal';
    
    const defaultName = `地图_${new Date().toLocaleString('zh-CN').replace(/[/:]/g, '-')}`;
    
    modal.innerHTML = `
        <h3 class="save-modal-title">保存地图</h3>
        <input type="text" class="save-modal-input" id="map-save-name" 
               placeholder="输入地图名称" value="${defaultName}">
        <div class="save-modal-buttons">
            <button class="save-modal-btn confirm" id="confirm-map-save">保存到服务器</button>
            <button class="save-modal-btn success" id="confirm-map-archive" title="保存到当前账号的本机存档库（可在主菜单「存档库」里找到并用于新对局）">保存到本机存档库</button>
            <button class="save-modal-btn success" id="confirm-map-download">下载到本地</button>
            <button class="save-modal-btn cancel" id="cancel-map-save">取消</button>
        </div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    
    const saveNameInput = modal.querySelector('#map-save-name');
    const confirmBtn = modal.querySelector('#confirm-map-save');
    const archiveBtn = modal.querySelector('#confirm-map-archive');
    const downloadBtn = modal.querySelector('#confirm-map-download');
    const cancelBtn = modal.querySelector('#cancel-map-save');
    
    saveNameInput.focus();
    saveNameInput.select();
    
    const closeModal = () => {
        overlay.remove();
    };
    
    const doSaveServer = () => {
        const saveName = saveNameInput.value.trim();
        if (!saveName) {
            alert('请输入地图名称！');
            return;
        }
        saveMapToFile(saveName);
        closeModal();
    };
    
    const doDownload = () => {
        const saveName = saveNameInput.value.trim();
        if (!saveName) {
            alert('请输入地图名称！');
            return;
        }
        downloadMapToLocal(saveName);
        closeModal();
    };

    const doSaveArchive = async () => {
        const saveName = saveNameInput.value.trim();
        if (!saveName) {
            alert('请输入地图名称！');
            return;
        }
        const ok = await saveMapToArchive(saveName);
        if (ok) closeModal();
    };
    
    confirmBtn.addEventListener('click', doSaveServer);
    archiveBtn.addEventListener('click', doSaveArchive);
    downloadBtn.addEventListener('click', doDownload);
    cancelBtn.addEventListener('click', closeModal);
    
    saveNameInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            doSaveServer();
        }
    });
    
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            closeModal();
        }
    });
}

function saveMapToFile(saveName) {
    const compact = SaveCodec.mapToCompact({
        name: saveName,
        width: GRID_WIDTH,
        height: GRID_HEIGHT,
        cells: mapData,
        units: placedUnits
    });

    ApiClient.saveMap(compact).then(result => {
        if (result.success) {
            alert(`地图 "${saveName}" 保存成功到服务器！`);
        }
    }).catch(err => {
        alert('保存地图失败: ' + err.message);
    });
}

/** 保存地图到当前账号的本机存档库（2026-12-21 存档库合并地图/存档）。
 *  主菜单「存档库」会按地图文件夹展示；同一张地图（地形指纹相同）只保留一个地图文件夹，
 *  共用这张地图的存档也会归到一起。需先在主菜单登录账号。 */
async function saveMapToArchive(saveName) {
    const account = (window.AccountSession && typeof AccountSession.current === 'function') ? AccountSession.current() : null;
    if (!account || !account.id) {
        alert('请先在主菜单登录账号，再将地图保存到本机存档库。\n（也可以点「保存到服务器」作为公共地图，或「下载到本地」保存为文件。）');
        return false;
    }
    if (!window.LocalArchiveStore) {
        alert('本机存档库模块未加载，无法保存地图。');
        return false;
    }
    try {
        const compact = SaveCodec.mapToCompact({
            name: saveName,
            width: GRID_WIDTH,
            height: GRID_HEIGHT,
            cells: mapData,
            units: placedUnits
        });
        const meta = await LocalArchiveStore.saveMap(account.id, {
            name: saveName,
            compact,
            accountUsername: account.username || ''
        });
        alert(`地图 "${saveName}" 已保存到本机存档库（@${account.username}）。\n可在主菜单「存档库」中查看，并用它开始新对局；共用这张地图的存档会自动归在同一个地图文件夹里。`);
        return true;
    } catch (err) {
        alert('保存地图到本机存档库失败: ' + (err && err.message || err));
        return false;
    }
}

function downloadMapToLocal(saveName) {
    const compact = SaveCodec.mapToCompact({
        name: saveName,
        width: GRID_WIDTH,
        height: GRID_HEIGHT,
        cells: mapData,
        units: placedUnits
    });

    const json = JSON.stringify(compact, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `${saveName}.warpiecemap.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    alert(`地图 "${saveName}" 已下载到本地！`);
}

function showLoadMapModal() {
    ApiClient.listMaps().then(maps => {
        if (!maps || maps.length === 0) {
            alert('服务器上没有地图文件');
            return;
        }

        const mapNames = maps.map((m, i) => `${i + 1}. ${m.name || m.filename}`).join('\n');
        const choice = prompt(`选择地图 (输入编号 1-${maps.length}):\n${mapNames}`);
        if (!choice) return;

        const index = parseInt(choice) - 1;
        if (index < 0 || index >= maps.length) {
            alert('无效的选择');
            return;
        }

        ApiClient.loadMap(maps[index].filename).then(data => {
            if (String(data._v) === '2.0' || String(data._v) === '3.0') {
                const decompacted = SaveCodec.mapFromCompact(data);
                mapData = decompacted.cells;
                placedUnits = decompacted.units || [];
                GRID_WIDTH = decompacted.width;
                GRID_HEIGHT = decompacted.height;
                renderMap();
                alert(`地图加载成功！`);
            } else if (data.cells && data.cells.length > 0) {
                mapData = data.cells;
                placedUnits = data.units || [];
                renderMap();
                alert(`地图加载成功！`);
            } else {
                alert('无效的地图数据');
            }
        }).catch(err => {
            alert('加载地图失败: ' + err.message);
        });
    }).catch(err => {
        alert('获取地图列表失败: ' + err.message);
    });
}

function handleLoadMapFile(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            const format = SaveCodec.detectFormatFromFilename(file.name);
            const data = SaveCodec.decode(event.target.result, format);
            
            if (data.type === 'map_editor_save' && data.cells) {
                // 读取地图尺寸
                if (data.width && data.height) {
                    GRID_WIDTH = data.width;
                    GRID_HEIGHT = data.height;
                } else if (data.cells && data.cells.length > 0) {
                    GRID_HEIGHT = data.cells.length;
                    GRID_WIDTH = data.cells[0].length;
                }
                mapData = data.cells;
                placedUnits = data.units || [];
                renderMap();
                alert(`地图 "${data.name || '未命名'}" 加载成功！\n尺寸: ${GRID_WIDTH} x ${GRID_HEIGHT}`);
            } else if (data.cells && data.cells.length > 0) {
                // 读取地图尺寸
                GRID_HEIGHT = data.cells.length;
                GRID_WIDTH = data.cells[0].length;
                mapData = data.cells;
                placedUnits = data.units || [];
                renderMap();
                alert(`地图加载成功！\n尺寸: ${GRID_WIDTH} x ${GRID_HEIGHT}`);
            } else {
                alert('无效的地图文件！');
            }
        } catch (err) {
            alert('加载失败: ' + err.message);
        }
    };
    reader.readAsText(file);
    e.target.value = '';
}

function exportMap() {
    const data = {
        width: GRID_WIDTH,
        height: GRID_HEIGHT,
        cells: mapData
    };
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'map_data_' + Date.now() + '.json';
    a.click();
    URL.revokeObjectURL(url);
}

function importMap() {
    document.getElementById('import-file').click();
}

function handleImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            const data = JSON.parse(event.target.result);
            if (data.cells && data.cells.length > 0) {
                // 读取地图尺寸
                if (data.width && data.height) {
                    GRID_WIDTH = data.width;
                    GRID_HEIGHT = data.height;
                } else {
                    GRID_HEIGHT = data.cells.length;
                    GRID_WIDTH = data.cells[0].length;
                }
                mapData = data.cells;
                placedUnits = data.units || [];
                renderMap();
                alert(`地图导入成功！\n尺寸: ${GRID_WIDTH} x ${GRID_HEIGHT}`);
            }
        } catch (err) {
            alert('导入失败: ' + err.message);
        }
    };
    reader.readAsText(file);
}

function clearMap() {
    if (confirm('确定要清除所有地图数据吗？')) {
        initMapData();
        placedUnits = [];
        renderMap();
    }
}

function clearPlacedUnits() {
    if (confirm('确定要清除所有放置的单位吗？')) {
        placedUnits = [];
        renderMap();
    }
}

function centerMap() {
    const viewport = document.getElementById('map-viewport');
    mapTransform.x = (viewport.clientWidth - GRID_WIDTH * CELL_SIZE) / 2;
    mapTransform.y = (viewport.clientHeight - GRID_HEIGHT * CELL_SIZE) / 2;
    mapTransform.scale = 1;
    updateMapTransform();
}

document.addEventListener('DOMContentLoaded', function() {
    initCellButtons();
    initUnitButtons();
    initMapData();
    
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('autoImport') === 'true') {
        const importedData = localStorage.getItem('importedMapData');
        if (importedData) {
            try {
                const data = JSON.parse(importedData);
                if (data.cells && data.cells.length > 0) {
                    mapData = data.cells;
                    renderMap();
                    centerMap();
                    localStorage.removeItem('importedMapData');
                    return;
                }
            } catch (err) {
                console.error('导入地图失败:', err);
            }
        }
    }
    
    centerMap();
});

function generateRandomMap() {
    console.log('generateRandomMap called');
    const seedInput = document.getElementById('seed-input');
    console.log('seedInput:', seedInput);
    let seed = parseInt(seedInput.value);
    if (!seed || isNaN(seed)) {
        seed = Math.floor(Math.random() * 100000);
    }
    
    seedInput.value = seed;
    
    console.log('MapGenerator:', MapGenerator);
    console.log('seed:', seed);
    
    try {
        const result = MapGenerator.generate(seed);
        console.log('result:', result);
        mapData = result.mapData;
        placedUnits = [];
        renderMap();
        centerMap();
        console.log('生成随机地图成功，种子:', seed);
    } catch (err) {
        console.error('生成随机地图失败:', err);
    }
}

function randomizeSeed() {
    const seedInput = document.getElementById('seed-input');
    seedInput.value = Math.floor(Math.random() * 100000);
}
