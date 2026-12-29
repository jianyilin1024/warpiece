class BuildingManager {
    constructor(game) {
        this.game = game;
        this.buildingMode = false;
        this.selectedBuilding = null;
        this.buildingClickListener = null;
        this.placementHistory = [];
        this.availableBuildings = (window._BUILDINGS_AVAILABLE) || [
            { id: 'campfire', name: '篝火', icon: '🔥', price: 6, visionRange: 7, health: 12, size: 1 },
            { id: 'recruit', name: '招募援兵', actionPoints: 3 },
            { id: 'upgrade', name: '升级大营', type: 'upgrade' }
        ];
        this.deploymentUnits = (window._BUILDINGS_DEPLOYMENT_UNITS) || [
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
            { id: 'healer', name: '治疗师', basePrice: 32 },
            { id: 'ballista', name: '床弩', basePrice: 32 },
            { id: 'elephant_warrior', name: '象兵', basePrice: 100 }
        ];
        this.selectedDeploymentIndex = 0;
        this.deleteMode = false;
        // ── 选卡系统 + 开局建筑（2026-12-22）────────────────────────────
        // 部署面板只显示当前玩家 loadout 里的单位与建筑；军旗免费固定、不占卡槽。
        this._panelUnits = null;                 // 本次生成部署面板时该玩家的可用单位（与按钮顺序一致）
        this.selectedDeploymentBuildingId = null; // 当前选中的开局建筑（campfire/wall/arrow_tower/banner）
        this.deploymentBuildingDirection = 'right'; // wall: right|left|down|up；banner: horizontal|vertical
        this._deploymentBuildingCatalog = [
            { id: 'campfire', name: '篝火', icon: '🔥', price: 6, width: 1, height: 1, health: 12, category: 'fortification', desc: '开局布设，点亮周围 7 格视野' },
            { id: 'wall', name: '城墙', icon: '🧱', price: 8, width: 4, height: 1, health: 32, category: 'fortification', desc: '4×1 城墙，可旋转方向，只留一面出入口' },
            { id: 'arrow_tower', name: '箭塔', icon: '🏹', price: 12, width: 2, height: 2, health: 40, category: 'fortification', desc: '2×2 箭塔：其上单位灵活射击，高度 +2' }
        ];
        this.DEPLOYMENT_BANNER = { id: 'banner', name: '军旗', icon: '🚩', price: 0, width: 1, height: 3, health: 100, category: 'banner', desc: '1×3 军旗，免费且必定携带；被击倒或我方单位全灭即失败' };
    }

    /** 选卡模块（浏览器 / headless / server 沙箱都通过 window.DeploymentLoadout 暴露） */
    _loadoutApi() {
        try { if (typeof window !== 'undefined' && window.DeploymentLoadout) return window.DeploymentLoadout; } catch (_) { /* ignore */ }
        try { if (typeof DeploymentLoadout !== 'undefined' && DeploymentLoadout) return DeploymentLoadout; } catch (_) { /* ignore */ }
        return null;
    }

    /** 当前玩家可用的部署单位（按 loadout 过滤；legacy 无选卡 → 全部） */
    getDeploymentUnitsForPlayer(playerId) {
        const dl = this._loadoutApi();
        if (!dl) return this.deploymentUnits;
        let loadout = null;
        try { loadout = dl.getLoadout(this.game, playerId); } catch (_) { loadout = null; }
        if (!loadout || loadout.legacy) return this.deploymentUnits;
        const allowed = new Set(loadout.units || []);
        return this.deploymentUnits.filter(u => allowed.has(u.id));
    }

    /** 当前玩家可用的开局建筑（按 loadout 过滤；legacy 无选卡 → 全部三种） */
    getDeploymentBuildingsForPlayer(playerId) {
        const dl = this._loadoutApi();
        if (!dl) return [];
        let loadout = null;
        try { loadout = dl.getLoadout(this.game, playerId); } catch (_) { loadout = null; }
        if (!loadout || loadout.legacy) return this._deploymentBuildingCatalog.slice();
        const allowed = new Set(loadout.buildings || []);
        return this._deploymentBuildingCatalog.filter(b => allowed.has(b.id));
    }

    /** 当前布阵玩家可用的单位列表（供键盘 W/S、高亮、面板生成共用） */
    _navDeploymentUnits() {
        return Array.isArray(this._panelUnits) ? this._panelUnits : this.getDeploymentUnitsForPlayer(this.getActivePreparationPlayer());
    }

    initializeDeploymentMode() {
        this.selectedDeploymentIndex = 0;
        this.deleteMode = false;
        this.selectedDeploymentBuildingId = null;
        this.exitBuildingMode();
        
        // 只自动选中当前玩家 loadout 里有的单位（legacy 无 loadout → 全部）
        const units = this._navDeploymentUnits();
        this._panelUnits = units;
        if (units.length > 0) {
            const unit = units[0];
            this.enterDeploymentMode(unit);
        }
        this.updateDeploymentSelection();
    }
    
    setupListeners() {
        this.setupBuildingPanelListeners();
        this.setupKeyboardListeners();
    }

    setupKeyboardListeners() {
        document.addEventListener('keydown', (e) => {
            if (e.ctrlKey && e.key === 'z' && this.game.isPreparationPhase) {
                e.preventDefault();
                if (this.undoLastPlacement()) {
                    console.log('Undo successful');
                } else {
                    console.log('Nothing to undo');
                }
            }
            
            if (this.game.gameMode === 'deployment' && this.game.isPreparationPhase) {
                if (e.key === 'h' || e.key === 'H') {
                    this.handleDeploymentKeyH();
                } else if (e.key === 'w' || e.key === 'W') {
                    this.handleDeploymentKeyW();
                } else if (e.key === 's' || e.key === 'S') {
                    this.handleDeploymentKeyS();
                } else if (e.key === 'r' || e.key === 'R') {
                    // 开局建筑朝向：城墙 4 向 / 军旗横竖（也可点面板里的「旋转朝向」按钮）
                    this.rotateDeploymentBuildingDirection();
                }
            }
        });
    }
    
    handleDeploymentKeyH() {
        if (this.deleteMode) {
            this.exitDeleteMode();
            this.game.displayManager.showMessage('已退出删除模式');
        }
    }
    
    handleDeploymentKeyW() {
        const units = this._navDeploymentUnits();
        if (units.length === 0) return;
        this.selectedDeploymentBuildingId = null;

        if (this.selectedDeploymentIndex < 0) {
            this.selectedDeploymentIndex = 0;
        } else {
            this.selectedDeploymentIndex--;
            if (this.selectedDeploymentIndex < 0) {
                this.selectedDeploymentIndex = units.length;
            }
        }

        this.updatePlacementMode();
        this.updateDeploymentSelection();
    }

    handleDeploymentKeyS() {
        const units = this._navDeploymentUnits();
        if (units.length === 0) return;
        this.selectedDeploymentBuildingId = null;

        if (this.selectedDeploymentIndex < 0) {
            this.selectedDeploymentIndex = 0;
        } else {
            this.selectedDeploymentIndex++;
            if (this.selectedDeploymentIndex > units.length) {
                this.selectedDeploymentIndex = 0;
            }
        }

        this.updatePlacementMode();
        this.updateDeploymentSelection();
    }

    updatePlacementMode() {
        const units = this._navDeploymentUnits();
        if (this.selectedDeploymentIndex === units.length) {
            if (!this.deleteMode) {
                this.exitBuildingMode();
                this.enterDeleteMode();
            }
        } else if (this.selectedDeploymentIndex >= 0) {
            const unit = units[this.selectedDeploymentIndex];
            if (!unit) return;
            if (this.deleteMode) {
                this.exitDeleteMode();
            }
            if (!this.buildingMode || this.selectedBuilding?.id !== unit.id) {
                this.enterDeploymentMode(unit);
            }
        }
    }
    
    updateDeploymentSelection() {
        // 没有进入放置/删除模式时不显示选中高亮，避免“看起来选了战斧兵但实际没选”
        const showSelection = this.buildingMode || this.deleteMode;
        let selectedButton = null;
        const units = this._navDeploymentUnits();
        units.forEach((unit, index) => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (button) {
                if (showSelection && !this.deleteMode && !this.selectedDeploymentBuildingId && index === this.selectedDeploymentIndex) {
                    button.classList.add('selected-deployment-unit');
                    selectedButton = button;
                } else {
                    button.classList.remove('selected-deployment-unit');
                }
            }
        });

        // 开局建筑 / 军旗按钮高亮
        document.querySelectorAll('#building-panel-content .deploy-building-button').forEach(button => {
            const bid = button.getAttribute('data-deploy-building');
            if (showSelection && !this.deleteMode && this.selectedDeploymentBuildingId === bid) {
                button.classList.add('selected-deployment-unit');
            } else {
                button.classList.remove('selected-deployment-unit');
            }
        });

        const deleteButton = document.getElementById('deploy-unit-delete');
        if (deleteButton) {
            if (showSelection && this.deleteMode && this.selectedDeploymentIndex === units.length) {
                deleteButton.classList.add('selected-deployment-unit');
                selectedButton = deleteButton;
            } else {
                deleteButton.classList.remove('selected-deployment-unit');
            }
        }

        if (selectedButton) {
            selectedButton.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        this.updateDeploymentDirectionUI();
    }
    
    getSelectedDeploymentUnit() {
        const units = this._navDeploymentUnits();
        if (this.selectedDeploymentIndex >= 0 && this.selectedDeploymentIndex < units.length) {
            return units[this.selectedDeploymentIndex];
        }
        return null;
    }
    
    setupBuildingPanelListeners() {
        if (this.game.gameMode === 'deployment') {
            this.setupDeploymentPanelListeners();
        } else {
            this.availableBuildings.forEach(building => {
                const button = document.getElementById(`building-${building.id}`);
                if (button) {
                    button.addEventListener('click', () => {
                        this.handleBuildingSelect(building);
                    });
                }
            });
        }
    }
    
    setupDeploymentPanelListeners() {
        // 幂等：initializeGame 里 initializeActionManager → buildingManager.setupListeners 会再调一次；
        // 同一批按钮只绑一次，否则建筑/军旗按钮会被“选中→再点取消”连点两次而失效。
        const panel = document.getElementById('building-panel-content');
        if (panel && panel.getAttribute('data-deploy-listeners') === '1') return;
        if (panel) panel.setAttribute('data-deploy-listeners', '1');
        const units = this._navDeploymentUnits();
        units.forEach((unit, index) => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (button) {
                button.addEventListener('click', () => {
                    this.selectedDeploymentBuildingId = null;
                    this.selectedDeploymentIndex = index;
                    this.updatePlacementMode();
                    this.updateDeploymentSelection();
                });
            }
        });

        // 开局建筑（篝火/城墙/箭塔）与免费军旗：选中后点击地图放置
        document.querySelectorAll('#building-panel-content .deploy-building-button').forEach(button => {
            const bid = button.getAttribute('data-deploy-building');
            if (!bid) return;
            button.addEventListener('click', () => {
                this.selectDeploymentBuilding(bid);
            });
        });
        const rotateBtn = document.getElementById('deploy-rotate-direction');
        if (rotateBtn) {
            rotateBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.rotateDeploymentBuildingDirection();
            });
        }

        const deleteButton = document.getElementById('deploy-unit-delete');
        if (deleteButton) {
            deleteButton.addEventListener('click', () => {
                this.selectedDeploymentBuildingId = null;
                this.selectedDeploymentIndex = units.length;
                this.updatePlacementMode();
                this.updateDeploymentSelection();
            });
        }
    }

    enterDeleteMode() {
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) return;
        this.exitBuildingMode();
        this.deleteMode = true;
        this.setupBuildingClickListener();
        this.game.displayManager.showMessage('删除模式：点击地图上的单位删除');
    }

    exitDeleteMode() {
        this.deleteMode = false;
        this.removeBuildingClickListener();
    }

    handleDeploymentUnitSelect(unit) {
        const index = this.deploymentUnits.findIndex(u => u.id === unit.id);
        if (index >= 0) {
            this.selectedDeploymentIndex = index;
            this.updateDeploymentSelection();
        }
    }
    
    checkDeploymentUnitLimit(unitId, player) {
        if (unitId === 'elephant_warrior') {
            const playerUnits = this.game.playerManager.players[player].units;
            const elephantCount = playerUnits.filter(u => u.type === 'elephant_warrior' && !u.isDead).length;
            if (elephantCount >= 2) {
                return { allowed: false, message: '每个玩家最多只能拥有2个象兵！' };
            }
        }
        return { allowed: true };
    }
    
    /** 当前应该操作/展示哪个玩家：在线同时布阵时是本人，否则按准备阶段玩家 */
    getActivePreparationPlayer() {
        if (this.game.isPreparationPhase) {
            if (this.game.isOnlineMode && this.game.simultaneousPreparation) return this.game.onlinePlayerId || this.game.preparationPhasePlayer || 1;
            return this.game.preparationPhasePlayer;
        }
        return this.game.playerManager.currentPlayerId;
    }

    /* ───────────────────────── M3/V06：无副作用放置幽灵预览 ───────────────────────── */
    /** 选中卡牌对应的纯校验（不扣金币/不改 grid/不入 registry/不发 intent），供预览与正式放置共用判定语义。 */
    checkDeploymentPlacement(row, col, unitId, playerId) {
        const def = (this.deploymentUnits || []).find(u => u.id === unitId);
        if (!def) return { ok: false, reason: 'unknown_unit', cells: [] };
        const r = Number(row), c = Number(col);
        const dl = this._loadoutApi();
        if (dl) { try { if (!dl.isUnitAllowed(this.game, playerId, unitId)) return { ok: false, reason: 'not_in_loadout', cells: [] }; } catch (_) {} }
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) return { ok: false, reason: 'not_preparation', cells: [] };
        if (this.game.isOnlineMode && this.game.onlinePlayerId) {
            const allowed = this.game.simultaneousPreparation ? this.game.onlinePlayerId : (this.game.preparationPhasePlayer || this.game.onlinePlayerId);
            if (Number(playerId) !== Number(this.game.onlinePlayerId) || Number(playerId) !== Number(allowed)) return { ok: false, reason: 'not_your_turn', cells: [] };
        }
        const limit = this.checkDeploymentUnitLimit(unitId, playerId);
        if (!limit.allowed) return { ok: false, reason: 'unit_limit', message: limit.message, cells: [] };
        if (this.game._isCavalryMountainBlockedAt && this.game._isCavalryMountainBlockedAt(unitId, r, c)) return { ok: false, reason: 'cavalry_mountain', cells: [] };
        if ((this.game.playerManager ? this.game.playerManager.getGold(playerId) : 0) < def.basePrice) return { ok: false, reason: 'not_enough_gold', cells: [] };
        if (this.game.isPreparationPhase) {
            const mid = Math.floor(this.game.gridSizeX / 2);
            if ((playerId === 1 && c >= mid) || (playerId === 2 && c < mid)) return { ok: false, reason: 'out_of_zone', cells: [] };
        }
        const dir = unitId === 'elephant_warrior' ? (playerId === 2 ? 'left' : 'right') : null;
        const cells = typeof this.game.getUnitOccupiedCells === 'function' ? this.game.getUnitOccupiedCells(unitId, r, c, dir) : [{ row: r, col: c }];
        for (const cell of cells) {
            if (cell.row < 0 || cell.row >= this.game.gridSizeY || cell.col < 0 || cell.col >= this.game.gridSizeX) return { ok: false, reason: 'out_of_bounds', cells };
            const content = this.game.grid[cell.row] && this.game.grid[cell.row][cell.col];
            if (content && !content.isDead) return { ok: false, reason: 'occupied', cells };
            const sm = this.game.structureManager;
            if (sm && typeof sm.getCampfireAt === 'function' && sm.getCampfireAt(cell.row, cell.col)) return { ok: false, reason: 'occupied', cells };
        }
        const tb = this.game.structureManager && this.game.structureManager.getLocationBase ? this.game.structureManager.getLocationBase(r, c) : null;
        if (tb && tb.player !== playerId && this.game.structureManager.hasOpponentUnitsInEnemyBase && this.game.structureManager.hasOpponentUnitsInEnemyBase(playerId)) return { ok: false, reason: 'enemy_base', cells };
        return { ok: true, reason: '', cells };
    }

    hidePlacementGhost() {
        this._ghostHover = null;
        if (this._placementGhost) this._placementGhost.style.display = 'none';
        if (this._placementGhost) this._placementGhost.dataset.visible = 'false';
    }

    _destroyPlacementGhost() {
        this.hidePlacementGhost();
        if (this._placementGhost && this._placementGhost.parentNode) this._placementGhost.parentNode.removeChild(this._placementGhost);
        this._placementGhost = null;
    }

    _ensurePlacementGhost(layer) {
        if (!layer || typeof document === 'undefined') return null;
        if (!this._placementGhost) {
            const g = document.createElement('div'); g.id = 'wp-placement-ghost'; g.className = 'wp-placement-ghost'; g.setAttribute('aria-hidden', 'true');
            g.style.pointerEvents = 'none'; g.style.display = 'none'; this._placementGhost = g;
        }
        if (this._placementGhost.parentNode !== layer) layer.appendChild(this._placementGhost);
        return this._placementGhost;
    }

    /** 根据当前选中与朝向刷新幽灵内容/合法性（只读校验）。 */
    refreshPlacementGhost() {
        if (!this.buildingMode || !this.selectedBuilding || !this._ghostHover) return false;
        const hover = this._ghostHover; const row = hover.row, col = hover.col;
        const unit = this.selectedBuilding; const player = this.getActivePreparationPlayer();
        const isStructure = ['campfire', 'wall', 'arrow_tower', 'banner'].indexOf(unit.id) !== -1;
        const g = this._placementGhost; if (!g) return false;
        let check;
        if (isStructure && this.game.fortificationManager && typeof this.game.fortificationManager._validatePlacement === 'function') {
            check = this.game.fortificationManager._validatePlacement(unit.id, player, row, col, this.deploymentBuildingDirection);
        } else if (this.game.gameMode === 'deployment') {
            check = this.checkDeploymentPlacement(row, col, unit.id, player);
        } else return false;
        if (!isStructure) { const mounted = this.getSelectedDeploymentUnit(); if (!mounted) return false; }
        const pitch = GAME_CONFIG.GRID.CELL_SIZE + GAME_CONFIG.GRID.GAP;
        g.className = 'wp-placement-ghost ' + (check.ok ? 'preview-valid' : 'preview-invalid') + ' ' + (isStructure ? 'ghost-structure' : 'ghost-unit');
        g.dataset.previewOk = check.ok ? 'true' : 'false'; g.dataset.row = String(row); g.dataset.col = String(col); g.dataset.selectedId = unit.id; g.dataset.previewKind = isStructure ? 'structure' : 'unit'; g.dataset.reason = check.reason || ''; g.dataset.visible = 'true';
        g.style.display = 'block'; g.style.opacity = '1'; g.style.left = ''; g.style.top = ''; g.style.width = ''; g.style.height = ''; g.innerHTML = '';
        if (isStructure) {
            const cells = check.cells && check.cells.length ? check.cells : (this.game.fortificationManager ? this.game.fortificationManager._cellsFor(unit.id, row, col, this.deploymentBuildingDirection) : [{ row, col }]);
            const minR = Math.min(...cells.map(c => c.row)), maxR = Math.max(...cells.map(c => c.row)); const minC = Math.min(...cells.map(c => c.col)), maxC = Math.max(...cells.map(c => c.col));
            g.style.left = (minC * pitch) + 'px'; g.style.top = (minR * pitch) + 'px'; g.style.width = ((maxC - minC + 1) * pitch - GAME_CONFIG.GRID.GAP) + 'px'; g.style.height = ((maxR - minR + 1) * pitch - GAME_CONFIG.GRID.GAP) + 'px';
            let img = 'images/structures/campfire.png';
            if (unit.id === 'banner') { const vert = this.deploymentBuildingDirection === 'vertical' || this.deploymentBuildingDirection === 'down' || this.deploymentBuildingDirection === 'up'; img = `images/structures/banner_${vert ? 'vertical' : 'horizontal'}_p${player}.png`; }
            else if (unit.id === 'wall') { const vert = this.deploymentBuildingDirection === 'down' || this.deploymentBuildingDirection === 'up'; img = `images/structures/wall_${vert ? 'vertical' : 'horizontal'}.png`; }
            else if (unit.id === 'arrow_tower') img = 'images/structures/arrow_tower.png';
            const im = document.createElement('img'); im.src = img; im.alt = ''; im.draggable = false; im.className = 'wp-ghost-img'; g.appendChild(im);
            if (unit.id === 'wall') {
                const flip = this.deploymentBuildingDirection === 'left' ? 'scaleY(-1)' : (this.deploymentBuildingDirection === 'up' ? 'scaleX(-1)' : '');
                if (flip) im.style.transform = flip;
            }
        } else {
            const oc = check.cells && check.cells.length ? check.cells : [{ row, col }];
            const minR = Math.min(...oc.map(c => c.row)), minC = Math.min(...oc.map(c => c.col));
            // 大单位按真实棋子 DOM 的尺寸/锚点（不是逻辑中心）：床弩 3×3=94×94，象兵横向61×30。
            const isBallista = unit.id === 'ballista', isElephant = unit.id === 'elephant_warrior';
            const gw = isBallista ? 94 : (isElephant ? 61 : 26); const gh = isBallista ? 94 : (isElephant ? 30 : 26);
            g.style.left = (minC * pitch + 3) + 'px'; g.style.top = (minR * pitch + 3) + 'px'; g.style.width = gw + 'px'; g.style.height = gh + 'px';
            const sprite = document.createElement('span'); sprite.className = 'wp-ghost-sprite'; sprite.style.width = '100%'; sprite.style.height = '100%'; g.appendChild(sprite);
            try { if (typeof UnitRenderer !== 'undefined' && UnitRenderer && UnitRenderer.render) UnitRenderer.render(sprite, { type: unit.id, direction: dirForGhost(unit.id, player), occupiedCells: oc }, player, {}); if (isElephant) { const gi=sprite.querySelector('img'); if(gi){ gi.style.transformOrigin='center center'; gi.style.transform = player === 1 ? 'scaleX(-1)' : 'scaleX(1)'; } } } catch (_) { sprite.textContent = '◈'; }
            function dirForGhost(id, pid) { return id === 'elephant_warrior' && pid === 2 ? 'left' : 'right'; }
        }
        return true;
    }

    setupPlacementGhostListeners() {
        this._removePlacementGhostListeners();
        if (typeof document === 'undefined') return;
        this._ghostMoveHandler = (e) => {
            if (!this.buildingMode || !this.selectedBuilding) { this.hidePlacementGhost(); return; }
            if (e.pointerType && e.pointerType !== 'mouse') { this.hidePlacementGhost(); return; }
            if (this.game.gameMode !== 'deployment' && !this.selectedBuilding) return;
            const target = e.target; let cell = target && target.closest ? target.closest('.cell') : null;
            if (!cell && typeof document !== 'undefined' && document.elementsFromPoint && Number.isFinite(e.clientX)) {
                const stack = document.elementsFromPoint(e.clientX, e.clientY) || [];
                for (const el of stack) { const c = el && el.closest ? el.closest('.cell') : null; if (c) { cell = c; break; } }
            }
            if (!cell) { this.hidePlacementGhost(); return; }
            const row = Number(cell.dataset.row), col = Number(cell.dataset.col);
            if (!Number.isInteger(row) || !Number.isInteger(col)) { this.hidePlacementGhost(); return; }
            const proj = cell.closest ? cell.closest('.map-projection') : null;
            const layer = proj ? proj.querySelector('.pieces-layer') : document.getElementById('pieces-layer');
            if (!layer) { this.hidePlacementGhost(); return; }
            const changedCell = !this._ghostHover || this._ghostHover.row !== row || this._ghostHover.col !== col || this._ghostHover.layer !== layer;
            this._ghostHover = { row, col, layer, target: cell };
            if (!this._ensurePlacementGhost(layer)) return;
            if (changedCell) this.refreshPlacementGhost();
        };
        this._ghostLeaveHandler = () => this.hidePlacementGhost();
        this._ghostBlurHandler = () => this.hidePlacementGhost();
        document.addEventListener('pointermove', this._ghostMoveHandler, { passive: true });
        document.addEventListener('pointerleave', this._ghostLeaveHandler, { passive: true });
        window.addEventListener('blur', this._ghostBlurHandler);
    }

    _removePlacementGhostListeners() {
        try { if (this._ghostMoveHandler) document.removeEventListener('pointermove', this._ghostMoveHandler); } catch (_) {}
        try { if (this._ghostLeaveHandler) document.removeEventListener('pointerleave', this._ghostLeaveHandler); } catch (_) {}
        try { if (this._ghostBlurHandler) window.removeEventListener('blur', this._ghostBlurHandler); } catch (_) {}
        this._ghostMoveHandler = null; this._ghostLeaveHandler = null; this._ghostBlurHandler = null;
    }

    getPlacementGhostState() {
        const g = this._placementGhost; if (!g) return null; const r = g.getBoundingClientRect();
        return { visible: g.dataset.visible === 'true' && g.style.display !== 'none', ok: g.dataset.previewOk === 'true', reason: g.dataset.reason || '', row: Number(g.dataset.row), col: Number(g.dataset.col), selectedId: g.dataset.selectedId, kind: g.dataset.previewKind, rect: { left: r.left, top: r.top, width: r.width, height: r.height }, layerId: g.parentNode && g.parentNode.id, layerClass: g.parentNode && g.parentNode.className };
    }

    enterDeploymentMode(unit) {
        const pemEnter=this.game.persistentEffectManager;
        const reinforceEnter=!!(pemEnter && pemEnter.isReinforcementsActive && pemEnter.isReinforcementsActive() && this.deploymentUnits && this.deploymentUnits.some(u=>u.id===unit.id));
        if (!this.game.isPreparationPhase && !reinforceEnter) {
            if (typeof alert === 'function') alert('准备阶段已结束，无法放置单位！');
            return false;
        }

        const currentPlayer = this.getActivePreparationPlayer();

        const limitCheck = this.checkDeploymentUnitLimit(unit.id, currentPlayer);
        if (!limitCheck.allowed) {
            alert(limitCheck.message);
            return false;
        }

        this.buildingMode = true;
        this.selectedBuilding = unit;

        this.setupBuildingClickListener();
        this.setupPlacementGhostListeners();
        this.hidePlacementGhost();
        this.updateDeploymentSelection();
        return true;
    }
    
    updateDeploymentButtons() {
        this.deploymentUnits.forEach(unit => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (!button) return;
            
            if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === unit.id) {
                button.classList.add('selected-deployment-unit');
                button.classList.remove('selected');
            } else {
                button.classList.remove('selected-deployment-unit');
                button.classList.remove('selected');
            }
        });
    }
    
    handleBuildingSelect(building) {
        if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === building.id) {
            this.exitBuildingMode();
            return;
        }
        
        if (building.id === 'recruit') {
            this.handleRecruitSelect();
            return;
        }
        
        if (building.id === 'upgrade') {
            this.handleUpgradeSelect();
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        
        if (player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法建造建筑！');
            return;
        }
        
        const gold = this.game.playerManager.getGold(currentPlayer);
        if (gold < building.price) {
            alert(`金币不足！建造${building.name}需要${building.price}金币。`);
            return;
        }
        
        if (!this.hasStrongmanInVision(currentPlayer)) {
            alert('建造篝火需要在大力士的视野范围内！');
            return;
        }
        
        this.enterBuildingMode(building);
    }
    
    handleRecruitSelect() {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const player = this.game.playerManager.players[currentPlayer];
        
        if (player.restAndRecoverTurns > 0) {
            alert('休养生息期间无法招募援兵！');
            return;
        }
        
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);
        if (actionPoints < 3) {
            alert('行动点不足！招募援兵需要3行动点。');
            return;
        }
        
        this.exitBuildingMode();
        this.game.actionManager.enterRecruitMode();
    }
    
    handleUpgradeSelect() {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const base = this.game.structureManager.getBase(currentPlayer);
        
        if (!base) {
            alert('找不到己方大营！');
            return;
        }
        
        if (base.level >= base.maxLevel) {
            alert('大营已达最高等级！');
            return;
        }
        
        const unitCount = this.game.playerManager.players[currentPlayer].units.length;
        const maxUnits = 32;
        
        if (unitCount < maxUnits) {
            alert(`单位数量不足！升级大营需要达到单位上限(${maxUnits}个)，当前有${unitCount}个单位。`);
            return;
        }
        
        const roundNumber = this.game.turnManager ? this.game.turnManager.roundNumber : 1;
        const currentDay = Math.floor((roundNumber - 1) / 24) + 1;
        const upgradeCost = currentDay >= 2 ? 256 : 128;
        
        const gold = this.game.playerManager.getGold(currentPlayer);
        
        if (gold < upgradeCost) {
            alert(`金币不足！升级大营需要${upgradeCost}金币。`);
            return;
        }
        
        const success = this.game.playerManager.consumeGold(currentPlayer, upgradeCost);
        
        if (success) {
            // 与 StructureManager.completeBaseUpgrade 的 2 级大营效果保持一致：
            // 等级、生命上限/当前生命、单位上限、行动点加成、训练营上限一起提升；
            // 否则只涨 level，存档恢复后这些“隐藏加成”也从没生效过。
            base.level = 2;
            base.maxLevel = base.maxLevel || 2;
            base.maxHealth = (base.maxHealth || 128) + 32;
            base.health = Math.min((base.health || 0) + 32, base.maxHealth);
            base.unitLimit = 64;
            base.actionPointBonus = 4;
            base.trainingCampBonus = 2;
            if (this.game.healthBarController && typeof this.game.healthBarController.updateBaseHealthBar === 'function') {
                this.game.healthBarController.updateBaseHealthBar(currentPlayer);
            }
            if (this.game.structureManager && typeof this.game.structureManager.updateBaseUpgradeDisplay === 'function') {
                this.game.structureManager.updateBaseUpgradeDisplay(base);
            }
            this.game.updateGameInfo();

            if (this.game.isOnlineMode && this.game.onlineSync) {
                this.game.onlineSync.broadcast('upgrade_base', {
                    player: currentPlayer,
                    level: base.level
                });
            }

            alert('大营升级成功！已升级为2级大营。');
        }
    }
    
    hasStrongmanInVision(player) {
        const strongmen = this.game.strongmanManager?.getStrongmenByPlayer?.(player) || [];
        if (strongmen.length === 0) return false;
        return true;
    }
    
    isInStrongmanVision(row, col, player) {
        const strongmen = this.game.strongmanManager?.getStrongmenByPlayer?.(player) || [];
        
        for (const strongman of strongmen) {
            const visionRange = this.game.fogOfWarManager?.getUnitVisionRange?.(strongman) || (strongman.speed + 3);
            // 滚动联通：视野距离必须走环形列距（同 FogOfWarManager 的环向视野），否则最右列壮汉
            // 看不到/建不到最左列（列差 49 而不是 1）。
            const distance = (this.game.scrollingMap && typeof this.game.ringDist === 'function')
                ? this.game.ringDist(strongman.row, strongman.col, row, col)
                : Math.abs(strongman.row - row) + Math.abs(strongman.col - col);
            
            if (distance <= visionRange) {
                return true;
            }
        }
        
        return false;
    }
    
    enterBuildingMode(building) {
        this.buildingMode = true;
        this.selectedBuilding = building;
        document.body.classList.add('building-mode');
        
        this.markAvailableBuildingPositions();
        this.setupBuildingClickListener();
        this.updateBuildingButtons();
    }
    
    exitBuildingMode() {
        this._removePlacementGhostListeners();
        this._destroyPlacementGhost();
        this.buildingMode = false;
        this.selectedBuilding = null;
        document.body.classList.remove('building-mode');
        
        this.clearAvailableBuildingPositions();
        this.removeBuildingClickListener();
        
        if (this.game.gameMode === 'deployment') {
            this.updateDeploymentButtons();
            this.selectedDeploymentBuildingId = null;
            this.updateDeploymentSelection();
        } else {
            this.updateBuildingButtons();
        }
    }
    
    markAvailableBuildingPositions() {
        const currentPlayer = this.game.playerManager.currentPlayerId;
        
        for (let row = 0; row < this.game.gridSizeY; row++) {
            for (let col = 0; col < this.game.gridSizeX; col++) {
                const cell = document.querySelector(`.cell[data-row="${row}"][data-col="${col}"]`);
                if (!cell) continue;
                
                const piece = this.game.grid[row][col];
                const isOccupied = piece !== null && piece !== undefined && !piece?.isDead;
                const hasCampfire = this.game.structureManager.getCampfireAt(row, col) !== null;
                
                if (!isOccupied && !hasCampfire && this.isInStrongmanVision(row, col, currentPlayer)) {
                    cell.classList.add('available-building');
                }
            }
        }
    }
    
    clearAvailableBuildingPositions() {
        const availableCells = document.querySelectorAll('.available-building');
        availableCells.forEach(cell => cell.classList.remove('available-building'));
    }
    
    setupBuildingClickListener() {
        const gameContainer = document.querySelector('.game-container');

        if (this.buildingClickListener) {
            gameContainer.removeEventListener('click', this.buildingClickListener);
        }

        this.buildingClickListener = (e) => {
            // Ctrl/⌘ 拖图会平移地图；浏览器 mouseup 后仍会合成 click，必须抑制，
            // 否则拖图松手会被当成“点击格子放置单位”（真实布阵阶段也会误放）。
            if (e.ctrlKey || e.metaKey || (e.button != null && e.button !== 0)) return;
            if (this.game.mapWindowManager && typeof this.game.mapWindowManager.shouldSuppressClick === 'function'
                && this.game.mapWindowManager.shouldSuppressClick(e)) return;

            // 部署模式普通放置只允许准备阶段；整军待援期间保留单位补兵模式（建筑仍不可放置）。
            const pemClick=this.game.persistentEffectManager;
            const reinforceClick=!!(pemClick && pemClick.isReinforcementsActive && pemClick.isReinforcementsActive() && this.selectedBuilding && this.deploymentUnits && this.deploymentUnits.some(u=>u.id===this.selectedBuilding.id));
            if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase && !reinforceClick) {
                this.deleteMode = false;
                this.exitBuildingMode();
                return;
            }
            // 联机对局：对手回合不允许本地建造/放置任何东西
            if (this.game.isOnlineMode && !this.game.isPreparationPhase && !this.game.simultaneousPreparation &&
                this.game.onlinePlayerId && Number(this.game.playerManager.currentPlayerId) !== Number(this.game.onlinePlayerId)) {
                if (this.game.displayManager) this.game.displayManager.showMessage('现在是对手的回合');
                return;
            }
            if (this.game.isOnlineMode && this.game.isPreparationPhase &&
                this.game.onlinePlayerId && !this.game.simultaneousPreparation &&
                Number(this.getActivePreparationPlayer()) !== Number(this.game.onlinePlayerId)) return;

            const cell = e.target.closest('.cell');
            if (!cell) {
                if (this.deleteMode) {
                    return;
                }
                this.exitBuildingMode();
                return;
            }

            const row = parseInt(cell.dataset.row);
            const col = parseInt(cell.dataset.col);

            if (this.deleteMode) {
                this.deletePieceAt(row, col);
                return;
            }

            if (this.game.gameMode !== 'deployment') {
                if (!cell.classList.contains('available-building')) {
                    alert('该位置不可建造！需要在大力士的视野范围内。');
                    this.exitBuildingMode();
                    return;
                }
            }

            this.placeBuilding(row, col);
        };

        gameContainer.addEventListener('click', this.buildingClickListener);
    }

    deletePieceAt(row, col) {
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) return;
        const piece = this.game.grid[row]?.[col];
        if (!piece || piece.isDead) {
            this.game.displayManager.showMessage('该位置没有可删除的单位');
            return;
        }

        const currentPlayer = this.getActivePreparationPlayer();

        if (this.game.isOnlineMode && this.game.onlinePlayerId) {
            const active = this.game.isPreparationPhase && this.game.simultaneousPreparation
                ? this.game.onlinePlayerId
                : this.getActivePreparationPlayer();
            if (Number(currentPlayer) !== Number(this.game.onlinePlayerId) || Number(currentPlayer) !== Number(active)) {
                this.game.displayManager.showMessage('现在不能删除该单位');
                return;
            }
        }

        if (piece.player !== currentPlayer) {
            this.game.displayManager.showMessage('只能删除自己的单位');
            return;
        }

        const unitData = this.deploymentUnits.find(u => u.id === piece.type);
        const refund = unitData ? unitData.basePrice : 0;

        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            for (const cell of piece.occupiedCells) {
                if (cell.row >= 0 && cell.row < this.game.gridSizeY &&
                    cell.col >= 0 && cell.col < this.game.gridSizeX) {
                    this.game.grid[cell.row][cell.col] = null;
                }
            }
        } else {
            this.game.grid[row][col] = null;
        }

        if (this.game.unitRegistry) {
            this.game.unitRegistry.remove(piece);
        } else {
            const pieceIndex = this.game.pieces.indexOf(piece);
            if (pieceIndex > -1) {
                this.game.pieces.splice(pieceIndex, 1);
            }
        }

        if (this.game.isOnlineMode && this.game.onlineSync) {
            this.game.onlineSync.broadcast('delete_piece', { row, col, player: currentPlayer, pieceId: piece.id });
        }

        const playerUnits = this.game.playerManager.players[currentPlayer].units;
        const unitIndex = playerUnits.indexOf(piece);
        if (unitIndex > -1) {
            playerUnits.splice(unitIndex, 1);
        }

        const pieceElement = document.querySelector(`.piece[data-piece-id="${piece.id}"]`);
        if (pieceElement) {
            pieceElement.remove();
        }

        if (piece.occupiedCells && piece.occupiedCells.length > 1) {
            for (const cell of piece.occupiedCells) {
                const cellElement = this.game.getCellElement(cell.row, cell.col);
                if (cellElement) {
                    const cellPiece = cellElement.querySelector('.piece');
                    if (cellPiece) {
                        cellPiece.remove();
                    }
                }
            }
        }

        if (refund > 0) {
            this.game.playerManager.addGold(currentPlayer, refund);
        }

        this.game.updateGameInfo();
        this.updateDeploymentPanel();
        this.game.displayManager.showMessage(`已删除${piece.name || piece.type}，返还${refund}金币`);
    }
    
    removeBuildingClickListener() {
        const gameContainer = document.querySelector('.game-container');
        
        if (this.buildingClickListener) {
            gameContainer.removeEventListener('click', this.buildingClickListener);
            this.buildingClickListener = null;
        }
    }
    
    /**
     * 统一部署单位放置入口 — 玩家和 AI 共用同一路径
     * @param {number} row - 目标行
     * @param {number} col - 目标列
     * @param {string} unitId - 单位类型ID
     * @param {number} playerId - 放置玩家
     * @returns {Object|null} 放置成功的棋子对象，失败返回 null
     */
    placeDeploymentUnit(row, col, unitId, playerId) {
        const def = this.deploymentUnits.find(u => u.id === unitId);
        if (!def) return null;

        // 选卡限制：只能放置自己 loadout 里选中的单位（legacy 无 loadout → 全量允许）
        const dl = this._loadoutApi();
        if (dl) {
            let allowed = true;
            try { allowed = dl.isUnitAllowed(this.game, playerId, unitId); } catch (_) { allowed = true; }
            if (!allowed) {
                if (this.game.displayManager) this.game.displayManager.showMessage(`「${def.name}」不在你的出征选卡中`);
                return null;
            }
        }

        // 阶段与归属门禁：普通部署只允许准备阶段；整军待援生效时允许己方军旗3格内正常价补兵。
        const pem = this.game.persistentEffectManager;
        const reinforceCheck = pem && pem.isReinforcementsActive && pem.isReinforcementsActive() ? pem.canReinforcePlace(playerId, unitId, row, col) : null;
        const reinforceMode = !!(reinforceCheck && reinforceCheck.ok);
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase && !reinforceMode) return null;
        if (this.game.isOnlineMode && this.game.onlinePlayerId) {
            const allowed = this.game.simultaneousPreparation
                ? this.game.onlinePlayerId
                : (this.game.preparationPhasePlayer || this.game.onlinePlayerId);
            if (Number(playerId) !== Number(this.game.onlinePlayerId)) return null;
            if (!reinforceMode && Number(playerId) !== Number(allowed)) return null;
        }

        // 轻骑兵不能放在山脉格（与 game.placePiece / 在线权威 _doPrepPlace 同一判定）。
        // 在扣金币之前拒绝，避免“先扣再退”的瞬时状态；placePiece 内仍有同一道兜底（失败会退回金币）。
        if (typeof this.game._isCavalryMountainBlockedAt === 'function' &&
            this.game._isCavalryMountainBlockedAt(unitId, row, col)) {
            return null;
        }

        const gold = this.game.playerManager.getGold(playerId);
        if (gold < def.basePrice) return null;
        if (!this.game.playerManager.consumeGold(playerId, def.basePrice)) return null;

        let placedPiece = null;
        const prevOnlinePrepFlag = this.game._onlinePrepReceiving;
        if (reinforceMode) this.game._onlinePrepReceiving = true;
        try { placedPiece = this.game.placePiece(row, col, playerId, unitId); } finally { if (reinforceMode) this.game._onlinePrepReceiving = prevOnlinePrepFlag; }
        if (placedPiece) {
            if (this.game.isPreparationPhase) {
                this.placementHistory.push({
                    type: 'unit', player: playerId, piece: placedPiece,
                    row, col, cost: def.basePrice
                });
            }
            this.game.updateGameInfo();
            this.updateDeploymentPanel();
            if (reinforceMode && this.game.isOnlineMode && !this.game.isServerMode && !this.game._reinforceReceiving && this.game.onlineBattle && typeof this.game.onlineBattle.sendIntent === 'function') {
                try { this.game.onlineBattle.sendIntent({ type: 'reinforcePlace', unitId, row, col }); } catch (_) {}
            }
            return placedPiece;
        }
        // placePiece 失败 → 回滚金币（玩家和 AI 都适用）
        this.game.playerManager.addGold(playerId, def.basePrice);
        return null;
    }

    placeBuilding(row, col) {
        if (!this.selectedBuilding) return;

        const currentPlayer = this.getActivePreparationPlayer();

        if (this.game.gameMode === 'deployment') {
            const pemB=this.game.persistentEffectManager;
            const canReinforceNow=!!(pemB && pemB.isReinforcementsActive && pemB.isReinforcementsActive() && this.selectedBuilding && this.selectedBuilding.id && this.deploymentUnits && this.deploymentUnits.some(u=>u.id===this.selectedBuilding.id));
            if (!this.game.isPreparationPhase && !canReinforceNow) {
                this.exitBuildingMode();
                return;
            }
            if (this.game.isOnlineMode && this.game.onlinePlayerId &&
                Number(this.game.playerManager.currentPlayerId) !== Number(this.game.onlinePlayerId) &&
                !this.game.simultaneousPreparation) {
                if (this.game.displayManager) this.game.displayManager.showMessage('现在是对手的回合');
                return;
            }
            const unit = this.selectedBuilding;
            if (unit && (unit.category === 'fortification' || unit.category === 'banner' || unit.id === 'banner')) {
                // 篝火 / 城墙 / 箭塔 / 军旗：交给 fortificationManager 原子校验金币与占格
                const resPlace = this.placeDeploymentBuilding(unit, row, col, currentPlayer);
                if (resPlace && resPlace.ok) this.hidePlacementGhost();
                return;
            }
            const placedNow = this.placeDeploymentUnit(row, col, unit.id, currentPlayer);
            if (placedNow) this.hidePlacementGhost();
            return;
        }

        if (this.selectedBuilding.id === 'campfire') {
            // 先校验金币再建造：否则 createCampfire 成功后 consumeGold 失败会白拿营火
            if (!this.game.playerManager.consumeGold(currentPlayer, this.selectedBuilding.price)) {
                alert('金币不足，无法建造营火。');
                return;
            }
            const campfire = this.game.structureManager.createCampfire(currentPlayer, row, col);

            if (campfire) {
                if (this.game.isPreparationPhase) {
                    this.placementHistory.push({
                        type: 'campfire',
                        player: currentPlayer,
                        structure: campfire,
                        row: row,
                        col: col,
                        cost: this.selectedBuilding.price
                    });
                }
                if (this.game.isOnlineMode && this.game.onlineSync) {
                    this.game.onlineSync.broadcast('place_building', { row, col, player: currentPlayer, buildingId: this.selectedBuilding.id });
                }
                this.game.updateGameInfo();
                this.exitBuildingMode();

                if (this.game.fogOfWarManager && !this.game.isPreparationPhase) {
                    this.game.fogOfWarManager.updateFog();
                }
            } else {
                // 建造失败退还金币
                this.game.playerManager.players[currentPlayer].gold += this.selectedBuilding.price;
                alert('建造失败！该位置可能被占用。');
            }
        }
    }

    /* ───────────────────────── 选卡系统：开局建筑 / 军旗 / 朝向 ───────────────────────── */

    /** 在部署面板里选中一个开局建筑（campfire/wall/arrow_tower）或免费军旗（banner）。 */
    selectDeploymentBuilding(buildingId) {
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) {
            if (this.game.displayManager) this.game.displayManager.showMessage('准备阶段已结束，无法放置建筑');
            return false;
        }
        const player = this.getActivePreparationPlayer();
        let def = null;
        if (buildingId === 'banner') {
            def = this.DEPLOYMENT_BANNER;
        } else {
            const allowed = this.getDeploymentBuildingsForPlayer(player);
            def = allowed.find(b => b.id === buildingId) || null;
        }
        if (!def) {
            if (this.game.displayManager) this.game.displayManager.showMessage('该建筑不在你的出征选卡中');
            return false;
        }
        // 再点一次已选中的建筑 → 取消选中
        if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === def.id) {
            this.exitBuildingMode();
            this.updateDeploymentSelection();
            return true;
        }
        this.exitDeleteMode();
        const price = Number(def.price) || 0;
        if (price > 0 && this.game.playerManager.getGold(player) < price) {
            this.selectedDeploymentBuildingId = null;
            if (this.game.displayManager) this.game.displayManager.showMessage(`金币不足！${def.name}需要 ${price} 金币`);
            return false;
        }
        this.selectedDeploymentBuildingId = def.id;
        if (def.id === 'banner' && this.deploymentBuildingDirection !== 'vertical') this.deploymentBuildingDirection = 'horizontal';
        if (def.id === 'wall' && ['right', 'left', 'down', 'up'].indexOf(this.deploymentBuildingDirection) === -1) this.deploymentBuildingDirection = 'right';
        const ok = this.enterDeploymentMode(def);
        if (!ok) this.selectedDeploymentBuildingId = null;
        this.updateDeploymentSelection();
        return !!ok;
    }

    /** 旋转当前建筑朝向：城墙 right→left→down→up；军旗 horizontal↔vertical。 */
    rotateDeploymentBuildingDirection() {
        if (!this.buildingMode || !this.selectedBuilding) return false;
        const id = this.selectedBuilding.id;
        if (id === 'wall') {
            const order = ['right', 'left', 'down', 'up'];
            const i = order.indexOf(this.deploymentBuildingDirection);
            this.deploymentBuildingDirection = order[(i + 1) % order.length];
        } else if (id === 'banner') {
            this.deploymentBuildingDirection = this.deploymentBuildingDirection === 'vertical' ? 'horizontal' : 'vertical';
        } else {
            return false;
        }
        this.refreshPlacementGhost();
        this.updateDeploymentDirectionUI();
        if (this.game.displayManager) this.game.displayManager.showMessage(`${this.selectedBuilding.name}朝向：${this.getDeploymentDirectionLabel()}`);
        return true;
    }

    getDeploymentDirectionLabel() {
        switch (this.deploymentBuildingDirection) {
            case 'left': return '← 横向 · 入口在上';
            case 'down': return '↓ 纵向 · 入口在右';
            case 'up': return '↑ 纵向 · 入口在左';
            case 'vertical': return '↕ 竖向（1×3）';
            case 'horizontal': return '↔ 横向（3×1）';
            case 'right':
            default: return '→ 横向 · 入口在下';
        }
    }

    /** 刷新面板里的朝向按钮（只在选中城墙/军旗时显示）。 */
    updateDeploymentDirectionUI() {
        const row = document.getElementById('deploy-direction-row');
        if (!row) return;
        const b = this.selectedBuilding;
        const needs = !!(this.buildingMode && b && (b.id === 'wall' || b.id === 'banner'));
        if (!needs) {
            row.classList.add('deploy-direction-row-hidden');
            return;
        }
        row.classList.remove('deploy-direction-row-hidden');
        const btn = document.getElementById('deploy-rotate-direction');
        if (btn) {
            btn.textContent = '旋转朝向 (R)：' + this.getDeploymentDirectionLabel();
            btn.setAttribute('data-direction', this.deploymentBuildingDirection || '');
        }
    }

    /**
     * 统一开局建筑放置入口（UI 点击 / 测试 / AI 均可调用）。
     * - 军旗免费固定、不占卡槽、不受 loadout 限制；其余建筑必须在玩家 loadout.buildings 内。
     * - 金币/准备阶段/半区/地形/重叠均由 game.fortificationManager.placeDeploymentBuilding 原子校验并扣费，
     *   本方法不重复扣钱；fortificationManager 未就绪时明确提示并返回 ok:false。
     * @param {object|string} item 建筑对象或 id（campfire|wall|arrow_tower|banner）
     * @returns {{ok:boolean, reason?:string, message?:string, structure?:object, cost?:number}}
     */
    placeDeploymentBuilding(item, row, col, playerId) {
        const id = (typeof item === 'string') ? item : (item && item.id);
        const pid = Number(playerId) === 2 ? 2 : 1;
        if (!id) return { ok: false, reason: 'bad_item', message: '无效的建筑' };
        const meta = (id === 'banner')
            ? this.DEPLOYMENT_BANNER
            : (this._deploymentBuildingCatalog.find(b => b.id === id) || { id, name: id, price: 0 });
        const fail = (reason, message) => {
            if (message && this.game.displayManager) this.game.displayManager.showMessage(message);
            return { ok: false, reason, message };
        };
        if (this.game.gameMode === 'deployment' && !this.game.isPreparationPhase) {
            return fail('not_preparation', '准备阶段已结束，无法放置建筑');
        }
        if (this.game.isOnlineMode && this.game.onlinePlayerId &&
            Number(this.game.onlinePlayerId) !== pid) {
            return fail('not_your_seat', '只能在自己的回合布阵');
        }
        // 半区校验（提前反馈；fortificationManager 内部还有同一道校验）
        if (this.game.gameMode === 'deployment' && typeof this.game.gridSizeX === 'number') {
            const midCol = Math.floor(this.game.gridSizeX / 2);
            if ((pid === 1 && Number(col) >= midCol) || (pid === 2 && Number(col) < midCol)) {
                return fail('out_of_zone', '只能把建筑放在己方半场');
            }
        }
        if (id !== 'banner') {
            const dl = this._loadoutApi();
            if (dl && !dl.isBuildingAllowed(this.game, pid, id)) {
                return fail('not_in_loadout', `「${meta.name}」不在你的出征选卡中`);
            }
        }
        const fm = this.game.fortificationManager;
        const hasUnified = !!(fm && typeof fm.placeDeploymentBuilding === 'function');
        const individualApi = {
            campfire: 'placeCampfire', wall: 'placeWall', arrow_tower: 'placeArrowTower', banner: 'placeBanner'
        }[id];
        const hasIndividual = !!(fm && individualApi && typeof fm[individualApi] === 'function');
        if (!hasUnified && !hasIndividual) {
            return fail('fortification_unavailable', '建筑系统尚未就绪，暂时无法放置' + meta.name + '（请稍后再试或向维护者反馈）');
        }
        let direction;
        if (id === 'wall') {
            direction = ['right', 'left', 'down', 'up'].indexOf(this.deploymentBuildingDirection) !== -1
                ? this.deploymentBuildingDirection : 'right';
        } else if (id === 'banner') {
            direction = this.deploymentBuildingDirection === 'vertical' ? 'vertical' : 'horizontal';
        }
        // 3.0 在线权威：规则事件只发给对手（room_runtime），发起方必须像单位布阵一样先本地预测，
        // 否则布阵者看不到自己放的军旗/箭塔/城墙，直到后续权威快照才突然出现（在线 BUG xmr8 / 军旗放置）。
        // 服务端仍是权威：本地预测结构会随后续快照对齐；若服务端拒绝，权威回滚快照会清掉/恢复。
        if (this.game.isOnlineMode && (this.game.authorityMode || this.game.isOnlineMode) &&
            this.game.onlineBattle && typeof this.game.onlineBattle.sendIntent === 'function') {
            if (!this.game.onlineBattle.connected) {
                return fail('offline', '尚未连接服务器，稍后再试');
            }
            let localRes = null;
            try {
                localRes = fm.placeDeploymentBuilding(id, row, col, pid, direction);
            } catch (e) {
                return fail('error', `放置${meta.name}时出错：${e && e.message ? e.message : '未知错误'}`);
            }
            if (!localRes || !localRes.ok) {
                const reason = (localRes && localRes.reason) || 'rejected';
                const fallback = reason === 'not_enough_gold'
                    ? `金币不足！${meta.name}需要 ${meta.price} 金币`
                    : (reason === 'banner_exists' ? '每方只能放置一面军旗' : `无法在此放置${meta.name}`);
                return fail(reason, (localRes && localRes.message) || fallback);
            }
            const localCost = (localRes.cost != null) ? localRes.cost : (Number(meta.price) || 0);
            if (this.game.updateGameInfo) this.game.updateGameInfo();
            try { this.updateDeploymentPanel(); } catch (_) { /* ignore */ }
            if (this.game.displayManager) {
                this.game.displayManager.showMessage(`已放置${meta.name}${localCost > 0 ? '（-' + localCost + ' 金币）' : ''}`);
            }
            this.game.onlineBattle.sendIntent({ type: 'prepPlaceBuilding', buildingId: id, row, col, direction });
            return localRes;
        }
        let res = null;
        try {
            if (hasUnified) {
                res = fm.placeDeploymentBuilding(id, row, col, pid, direction);
            } else {
                // 兼容只有独立 API 的 fortificationManager：
                //   placeCampfire(player,row,col) / placeWall(player,row,col,direction) /
                //   placeArrowTower(player,row,col) / placeBanner(player,row,col,direction)
                // 返回值可能是结构对象、null，或 {ok:false,reason,message}。
                let raw;
                if (id === 'banner') raw = fm.placeBanner(pid, row, col, direction);
                else if (id === 'wall') raw = fm.placeWall(pid, row, col, direction);
                else if (id === 'arrow_tower') raw = fm.placeArrowTower(pid, row, col);
                else raw = fm.placeCampfire(pid, row, col);
                if (raw && raw.ok === false) {
                    res = raw;
                } else if (raw) {
                    const structure = raw.structure || raw;
                    const rawCost = raw.cost != null ? raw.cost : structure.cost;
                    res = { ok: true, structure: structure, cost: rawCost != null ? rawCost : (Number(meta.price) || 0) };
                } else {
                    res = { ok: false, reason: 'rejected', message: `无法在此放置${meta.name}（位置被占、超出半场或金币不足）` };
                }
            }
        } catch (e) {
            console.warn('[BuildingManager] 放置开局建筑异常:', e && e.message);
            return fail('error', `放置${meta.name}时出错：${e && e.message ? e.message : '未知错误'}`);
        }
        if (!res || !res.ok) {
            const reason = (res && res.reason) || 'rejected';
            const fallback = reason === 'not_enough_gold'
                ? `金币不足！${meta.name}需要 ${meta.price} 金币`
                : (reason === 'banner_exists' ? '每方只能放置一面军旗' : `无法在此放置${meta.name}`);
            const message = (res && res.message) || fallback;
            if (this.game.displayManager) this.game.displayManager.showMessage(message);
            return { ok: false, reason, message };
        }
        const cost = (res.cost != null) ? res.cost : (Number(meta.price) || 0);
        // 记录历史：只有 fortificationManager 提供可撤销入口时才压栈，避免 Ctrl+Z 弹出却撤不掉
        const canUndo = typeof fm.removeDeploymentBuilding === 'function' || typeof fm.undoLastPlacement === 'function'
            || typeof fm.removeStructure === 'function' || typeof fm.removeStructureById === 'function';
        // 军旗不进撤销栈（移除军旗会触发 bannerDestroyed / 判负）；其余建筑可 Ctrl+Z 撤销并返还金币
        if (canUndo && id !== 'banner' && Array.isArray(this.placementHistory)) {
            this.placementHistory.push({
                type: 'fortification', buildingId: id, player: pid, row, col, cost,
                structure: res.structure || null, meta
            });
        }
        if (this.game.updateGameInfo) this.game.updateGameInfo();
        try { this.updateDeploymentPanel(); } catch (_) { /* ignore */ }
        if (this.game.displayManager) {
            this.game.displayManager.showMessage(`已放置${meta.name}${cost > 0 ? '（-' + cost + ' 金币）' : ''}`);
        }
        return res;
    }

    undoLastPlacement() {
        if (!this.game.isPreparationPhase) {
            return false;
        }

        // 服务端权威：撤销历史只存在于本端，服务端没有对应的放置记录，
        // 强行撤销会在下一次权威快照被还原，所以联机下改用「点单位删除」这条权威路径
        if (this.game.isOnlineMode && this.game.authorityMode) {
            if (this.game.displayManager) {
                this.game.displayManager.showMessage('联机对局请用「删除」按钮撤销布阵（Ctrl+Z 仅单机可用）');
            }
            return false;
        }

        if (this.placementHistory.length === 0) {
            return false;
        }

        const lastAction = this.placementHistory.pop();

        if (lastAction.type === 'unit') {
            const piece = lastAction.piece;
            if (piece && !piece.isDead) {
                for (const cell of piece.occupiedCells) {
                    this.game.grid[cell.row][cell.col] = null;
                }

                if (this.game.unitRegistry) {
                    this.game.unitRegistry.remove(piece);
                } else {
                    const index = this.game.pieces.indexOf(piece);
                    if (index > -1) {
                        this.game.pieces.splice(index, 1);
                    }
                }

                const playerUnits = this.game.playerManager.players[lastAction.player].units;
                const unitIndex = playerUnits.indexOf(piece);
                if (unitIndex > -1) {
                    playerUnits.splice(unitIndex, 1);
                }

                const pieceElement = document.querySelector(`.piece[data-piece-id="${piece.id}"]`);
                if (pieceElement) {
                    pieceElement.remove();
                }

                this.game.playerManager.players[lastAction.player].gold += lastAction.cost;
                this.game.updateGameInfo();

                return true;
            }
        } else if (lastAction.type === 'campfire') {
            if (lastAction.structure) {
                // 营火存在 structureManager.campfires 里，必须用 removeCampfire（会一并删 DOM）
                this.game.structureManager.removeCampfire(lastAction.structure.id);
                this.game.playerManager.players[lastAction.player].gold += lastAction.cost;
                this.game.updateGameInfo();
                return true;
            }
        } else if (lastAction.type === 'fortification') {
            // 开局建筑（城墙/箭塔/篝火）：走 fortificationManager 撤销，返还金币
            const fm = this.game.fortificationManager;
            const structure = lastAction.structure;
            let removed = false;
            try {
                if (fm) {
                    if (lastAction.buildingId === 'campfire' && this.game.structureManager &&
                        typeof this.game.structureManager.removeCampfire === 'function' &&
                        structure && structure.id) {
                        removed = !!this.game.structureManager.removeCampfire(structure.id);
                    }
                    if (!removed && typeof fm.removeDeploymentBuilding === 'function' && structure) {
                        removed = !!fm.removeDeploymentBuilding(structure);
                    }
                    if (!removed && typeof fm.removeStructure === 'function' && structure) {
                        removed = !!fm.removeStructure(structure);
                    }
                }
            } catch (e) { console.warn('[BuildingManager] 撤销开局建筑失败:', e && e.message); }
            if (removed) {
                if (lastAction.cost > 0) this.game.playerManager.addGold(lastAction.player, lastAction.cost);
                if (this.game.updateGameInfo) this.game.updateGameInfo();
                try { this.updateDeploymentPanel(); } catch (_) { /* ignore */ }
                if (this.game.displayManager) {
                    this.game.displayManager.showMessage(`已撤销${lastAction.meta && lastAction.meta.name ? lastAction.meta.name : '建筑'}，返还${lastAction.cost || 0}金币`);
                }
                return true;
            }
        }

        return false;
    }
    
    updateBuildingButtons() {
        this.availableBuildings.forEach(building => {
            const button = document.getElementById(`building-${building.id}`);
            if (!button) return;
            
            if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id === building.id) {
                button.classList.add('selected');
            } else {
                button.classList.remove('selected');
            }
        });
    }
    
    updateBuildingPanel() {
        if (this.game.gameMode === 'deployment') {
            this.updateDeploymentPanel();
            return;
        }
        
        const currentPlayer = this.game.playerManager.currentPlayerId;
        const gold = this.game.playerManager.getGold(currentPlayer);
        const actionPoints = this.game.playerManager.getActionPoints(currentPlayer);
        const base = this.game.structureManager.getBase(currentPlayer);
        
        this.availableBuildings.forEach(building => {
            const button = document.getElementById(`building-${building.id}`);
            if (!button) return;
            
            const costElement = button.querySelector('.building-cost');
            if (costElement) {
                if (building.id === 'upgrade' && base) {
                    const roundNumber = this.game.turnManager ? this.game.turnManager.roundNumber : 1;
                    const currentDay = Math.floor((roundNumber - 1) / 24) + 1;
                    const upgradeCost = currentDay >= 2 ? 256 : 128;
                    
                    const unitCount = this.game.playerManager.players[currentPlayer].units.length;
                    const maxUnits = 32;
                    
                    costElement.textContent = `${upgradeCost}金币`;
                    costElement.style.color = gold >= upgradeCost ? '#4ade80' : '#ef4444';

                    if (base.level >= base.maxLevel) {
                        button.disabled = true;
                        button.style.opacity = '0.5';
                        costElement.textContent = '已满级';
                    } else if (unitCount < maxUnits) {
                        button.disabled = true;
                        button.style.opacity = '0.5';
                    } else {
                        button.disabled = false;
                        button.style.opacity = '1';
                    }
                } else if (building.price !== undefined) {
                    costElement.textContent = `${building.price}金币`;
                    costElement.style.color = gold >= building.price ? '#4ade80' : '#ef4444';
                } else if (building.actionPoints !== undefined) {
                    costElement.textContent = `${building.actionPoints}行动点`;
                    costElement.style.color = actionPoints >= building.actionPoints ? '#4ade80' : '#ef4444';
                }
            }
        });
    }
    
    generateDeploymentPanel() {
        const panelContent = document.getElementById('building-panel-content');
        if (!panelContent) return;

        const currentPlayer = this.getActivePreparationPlayer();
        const gold = this.game.playerManager.getGold(currentPlayer);
        const isPreparation = this.game.isPreparationPhase;
        const _pem=this.game.persistentEffectManager; const reinforceActive=!!(_pem && _pem.isReinforcementsActive && _pem.isReinforcementsActive()); const canDeployUnits=isPreparation||reinforceActive;
        // 按当前布阵玩家的 12 槽选卡过滤：只显示选中的单位 + 建筑（legacy 无 loadout → 全量）
        const deployUnits = this.getDeploymentUnitsForPlayer(currentPlayer);
        const deployBuildings = this.getDeploymentBuildingsForPlayer(currentPlayer);
        this._panelUnits = deployUnits;

        // 面板重生成后修正下标 / 清理已不适用于当前玩家的选中建筑
        if (this.selectedDeploymentIndex > deployUnits.length) this.selectedDeploymentIndex = deployUnits.length;
        if (this.buildingMode && this.selectedBuilding && this.selectedBuilding.id !== 'banner' &&
            ['campfire', 'wall', 'arrow_tower'].indexOf(this.selectedBuilding.id) !== -1 &&
            !deployBuildings.some(b => b.id === this.selectedBuilding.id)) {
            this.exitBuildingMode();
            this.selectedDeploymentBuildingId = null;
        }

        let html = '';

        html += `<div class="deploy-section-label"><span>单位</span><span class="deploy-section-hint">只显示选卡内的单位</span></div>`;
        if (deployUnits.length === 0) {
            html += `<div class="deploy-empty-hint">你的选卡中没有单位，仍可布设建筑与军旗</div>`;
        }
        deployUnits.forEach(unit => {
            const canAfford = gold >= unit.basePrice;
            const costColor = canAfford ? '#4ade80' : '#ef4444';
            const disabled = !canDeployUnits ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : '';

            html += `
                <button class="building-button deploy-unit-button" id="deploy-unit-${unit.id}" title="${unit.name} - ${unit.basePrice}金币" ${disabled}>
                    <div class="building-unit-icon" id="deploy-unit-img-${unit.id}" data-unit-type="${unit.id}"></div>
                    <span class="building-name">${unit.name}</span>
                    <span class="building-cost" style="color: ${costColor}">${unit.basePrice}金币</span>
                </button>
            `;
        });

        // ── 开局建筑（篝火 / 城墙 / 箭塔）：占卡槽，按 loadout 过滤 ──────────
        // 军旗（免费 · 不占卡槽 · 每方 1 面）与建筑同区，始终显示（不受 loadout 限制）。
        const buildingDisabled = !isPreparation ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : '';
        html += `<div class="deploy-section-label"><span>开局建筑 · 军旗</span><span class="deploy-section-hint">建筑占槽 · 军旗免费</span></div>`;
        if (deployBuildings.length === 0) {
            html += `<div class="deploy-empty-hint">未选建筑；军旗免费固定携带</div>`;
        }
        deployBuildings.forEach(b => {
            const bColor = gold >= b.price ? '#4ade80' : '#ef4444';
            html += `
                <button class="building-button deploy-building-button" id="deploy-building-${b.id}" data-deploy-building="${b.id}" title="${b.name} - ${b.price}金币 · 占 ${b.width}×${b.height} 格" ${buildingDisabled}>
                    <span class="building-icon deploy-building-icon" aria-hidden="true">${b.icon}</span>
                    <span class="building-name">${b.name}</span>
                    <span class="building-cost" style="color: ${bColor}">${b.price}金·${b.width}×${b.height}</span>
                </button>
            `;
        });
        html += `
            <button class="building-button deploy-building-button deploy-banner-button" id="deploy-building-banner" data-deploy-building="banner" title="军旗 - 免费 · 1×3 · 每方 1 面；被击倒或我方单位全灭即失败" ${buildingDisabled}>
                <span class="building-icon deploy-building-icon" aria-hidden="true">${this.DEPLOYMENT_BANNER.icon}</span>
                <span class="building-name">军旗</span>
                <span class="building-cost" style="color: #f7c948">免费·1×3</span>
            </button>
        `;

        // 朝向控制（选中城墙 / 军旗时显示；R 键同效）
        const b = this.selectedBuilding;
        const needsDirection = !!(this.buildingMode && b && (b.id === 'wall' || b.id === 'banner'));
        html += `
            <div class="deploy-direction-row${needsDirection ? '' : ' deploy-direction-row-hidden'}" id="deploy-direction-row">
                <button type="button" class="deploy-rotate-button" id="deploy-rotate-direction">旋转朝向 (R)：${this.getDeploymentDirectionLabel()}</button>
                <span class="deploy-direction-hint">城墙只留一面可进出；军旗占 1×3</span>
            </div>
        `;

        const deleteDisabled = !isPreparation ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : '';
        html += `
            <button class="building-button deploy-unit-button delete-button" id="deploy-unit-delete" title="删除单位 - 点击地图上的单位删除" ${deleteDisabled}>
                <span class="building-icon">🗑️</span>
                <span class="building-name">删除</span>
                <span class="building-cost" style="color: #ff6666">退回金币</span>
            </button>
        `;

        panelContent.classList.add('deployment-panel-content');
        panelContent.setAttribute('data-deploy-listeners', '0');
        panelContent.innerHTML = html;

        // 渲染每个单位的图片素材（多层叠加）
        if (typeof UnitRenderer !== 'undefined') {
            deployUnits.forEach(unit => {
                const imgContainer = document.getElementById(`deploy-unit-img-${unit.id}`);
                if (!imgContainer) return;
                try {
                    UnitRenderer.render(imgContainer, {
                        type: unit.id,
                        direction: 'right',
                        occupiedCells: null
                    }, currentPlayer, {});
                } catch (e) {
                    console.warn(`[BuildingManager] 渲染单位图片失败: ${unit.id}`, e);
                }
            });
        }

        if (canDeployUnits) {
            this.setupDeploymentPanelListeners();
        }
        this.updateDeploymentDirectionUI();
    }
    
    updateDeploymentPanel() {
        const currentPlayer = this.getActivePreparationPlayer();
        const gold = this.game.playerManager.getGold(currentPlayer);
        
        this._navDeploymentUnits().forEach(unit => {
            const button = document.getElementById(`deploy-unit-${unit.id}`);
            if (!button) return;
            
            const costElement = button.querySelector('.building-cost');
            if (costElement) {
                costElement.style.color = gold >= unit.basePrice ? '#4ade80' : '#ef4444';
            }
        });
        this.getDeploymentBuildingsForPlayer(currentPlayer).forEach(b => {
            const button = document.getElementById(`deploy-building-${b.id}`);
            if (!button) return;
            const costElement = button.querySelector('.building-cost');
            if (costElement) costElement.style.color = gold >= b.price ? '#4ade80' : '#ef4444';
        });
        this.updateDeploymentDirectionUI();
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = BuildingManager;
}

window.BuildingManager = BuildingManager;
