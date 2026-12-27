/**
 * AimedAttackManager — 床弩式瞄准射线的唯一共享实现
 *
 * 用户要求：床弩的攻击代码可复用，所有「灵活射击」远程单位（站在箭塔上的远程单位）
 * 都按床弩的方式瞄准/发射。本模块把原先散落在 BallistaManager 里的射线几何、目标收集
 * 与盾牌/高地/建筑判定集中到一处，并负责灵活射击单位的鼠标瞄准、射线指示器与在线意图。
 *
 * 统一语义（与各兵种原规则一致，只共享实现，不改变数值）：
 *   · 射程 = 各兵种自身射程：床弩 20 / 弩手 16 / 弓箭手 12 / 骑射（轻骑兵 archer 形态）12；
 *     箭塔的 flexible_shot 状态只表示“可灵活射击”，不再拿 status 的 12 覆盖弩手 16。
 *   · 射线 = 从单位所在格指向瞄准格方向、长度 = 射程的连线，用超覆盖采样得到经过的格子；
 *     高地上的格子（高度 > 攻击者高度）挡住射线。
 *   · 只有床弩穿透（路径上所有敌方目标都命中）；弓箭手/弩手/骑射仍是「命中射线首个阻挡物即停」。
 *   · 敌方盾牌保护格（且来向被盾挡住）是射线上的首个阻挡物：箭矢由盾牌吸收，盾后目标不受伤；
 *     从非阻挡方向来 / 盾已破 / 弓弩目标格本身不是保护格时按原逻辑结算。
 *   · 敌方的基地、训练营、单位/建筑按原顺序成为目标；友军不阻挡也不受伤。
 *
 * 接口分四层：
 *   1. 纯几何（静态，可单测）：cellsOnLine / angleBetween / endCellFor
 *   2. 目标收集：collectAimTargets(piece, angleDeg, opts) → { cells, targets }
 *   3. 瞄准状态与 UI：getCurrentAim / aimAtCell / showAimIndicators / handleMouseMove / handleClick
 *   4. 在线意图：sendAimedIntent / shouldSuppressBroadcast / dispatchFromIntent（服务端重放）
 *
 * 各兵种管理器仍保留自己的消耗/装填/AP/金币/冷却与动画，通过 executeAimedAttackWithCallback 接入。
 */
class AimedAttackManager {
    static RULES = {
        // pierce 仅床弩为 true；其余兵种命中首个阻挡物即停（包含盾牌保护格）
        archer: { maxRange: 12, pierce: false },
        crossbowman: { maxRange: 16, pierce: false },
        cavalry: { maxRange: 12, pierce: false },
        ballista: { maxRange: 20, pierce: true }
    };

    constructor(game) {
        this.game = game;
        // 在线：本地预测期间，抑制命中级 attack 广播，改为整次瞄准射击只发一条显式 intent
        this._suppressAttackerId = null;
        // 玩家本端枪口/弓口角度（按单位 id 记住，供权威快照重绘/换 DOM 后恢复朝向；不参与规则结算）
        this._pointerAimByPiece = new Map();
        this._boundHandleMouseMove = this.handleMouseMove.bind(this);
        this._boundHandleClick = this.handleClick.bind(this);
        this.initEventListeners();
    }

    initEventListeners() {
        if (typeof document === 'undefined' || !document.addEventListener) return;
        document.addEventListener('mousemove', this._boundHandleMouseMove);
        document.addEventListener('click', this._boundHandleClick);
    }

    destroy() {
        if (typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('mousemove', this._boundHandleMouseMove);
            document.removeEventListener('click', this._boundHandleClick);
        }
    }

    /* ═══════════ 1. 纯几何（静态） ═══════════ */

    /**
     * 超覆盖线段：返回从 (r0,c0) 到 (r1,c1) 连线经过的所有格子（含起点）。
     * 从 BallistaManager._cellsOnLine 原样迁出：陡峭角度下不漏格，恰好穿格角时包含角旁格。
     */
    static cellsOnLine(r0, c0, r1, c1) {
        const cells = [];
        const dr = r1 - r0, dc = c1 - c0;
        const nr = Math.abs(dr), nc = Math.abs(dc);
        const sr = dr > 0 ? 1 : dr < 0 ? -1 : 0;
        const sc = dc > 0 ? 1 : dc < 0 ? -1 : 0;
        let r = r0, c = c0;
        cells.push([r, c]);
        if (nr === 0 && nc === 0) return cells;
        if (nr === 0) {
            for (let i = 1; i <= nc; i++) cells.push([r, c + sc * i]);
            return cells;
        }
        if (nc === 0) {
            for (let i = 1; i <= nr; i++) cells.push([r + sr * i, c]);
            return cells;
        }
        let ix = 0, iy = 0;
        while (ix < nr || iy < nc) {
            const decision = (1 + 2 * ix) * nc - (1 + 2 * iy) * nr;
            if (decision === 0) {
                // 恰好穿过格角：包含角旁格，并从对角格继续
                if (ix < nr) { r += sr; ix++; cells.push([r, c]); }
                if (iy < nc) { c += sc; iy++; cells.push([r, c]); }
            } else if (decision < 0) {
                r += sr; ix++; cells.push([r, c]);
            } else {
                c += sc; iy++; cells.push([r, c]);
            }
        }
        return cells;
    }

    /** 从 (r0,c0) 指向 (r1,c1) 的角度（度；0=右，90=下，与屏幕坐标一致） */
    static angleBetween(r0, c0, r1, c1) {
        return Math.atan2(r1 - r0, c1 - c0) * (180 / Math.PI);
    }

    /** 角度 → 射程末端格（与旧床弩伪代码一致：origin + round(sin/cos * maxRange)） */
    static endCellFor(r0, c0, angleDeg, maxRange) {
        const rad = angleDeg * (Math.PI / 180);
        return {
            row: r0 + Math.round(Math.sin(rad) * maxRange),
            col: c0 + Math.round(Math.cos(rad) * maxRange)
        };
    }

    /**
     * 可复用的指针朝向纯几何（原床弩 handleMouseMove 的坐标换算）：
     * pieceRect 与 mapRect 均为 getBoundingClientRect()；map 的 CSS transform scale 可按原实现传入。
     * 返回屏幕坐标系角度：0°=右，90°=下，-90°=上。
     */
    static pointerAngleFromRects(pieceRect, mapRect, clientX, clientY, scale = 1) {
        if (!pieceRect || !mapRect || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
        if (!(pieceRect.width > 0) || !(pieceRect.height > 0) || !(mapRect.width > 0) || !(mapRect.height > 0)) return null;
        const s = Number(scale) > 0 ? Number(scale) : 1;
        const cx = (pieceRect.left - mapRect.left + pieceRect.width / 2) / s;
        const cy = (pieceRect.top - mapRect.top + pieceRect.height / 2) / s;
        const mx = (clientX - mapRect.left) / s;
        const my = (clientY - mapRect.top) / s;
        return Math.atan2(my - cy, mx - cx) * (180 / Math.PI);
    }

    /** 读取真实 DOM 的武器根部/棋子中心并换算鼠标指针方向；床弩与塔上弓弩手共用这一实现。 */
    static pointerAngle(game, piece, event) {
        if (!game || !piece || !event || typeof document === 'undefined') return null;
        const mapContainer = document.getElementById('map-container');
        if (!mapContainer || typeof mapContainer.getBoundingClientRect !== 'function') return null;
        let pieceElement = typeof game.getPieceElement === 'function' ? game.getPieceElement(piece.row, piece.col) : null;
        if (!pieceElement && piece.occupiedCells && piece.occupiedCells.length > 1) {
            const minRow = Math.min(...piece.occupiedCells.map(c => c.row));
            const minCol = Math.min(...piece.occupiedCells.map(c => c.col));
            pieceElement = typeof game.getPieceElement === 'function' ? game.getPieceElement(minRow, minCol) : null;
        }
        if (!pieceElement || typeof pieceElement.getBoundingClientRect !== 'function') return null;
        const mapRect = mapContainer.getBoundingClientRect();
        const pieceRect = pieceElement.getBoundingClientRect();
        let scale = 1;
        try {
            const computed = typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(mapContainer) : null;
            const transform = computed && computed.transform;
            if (transform && transform !== 'none') {
                const matrix = transform.match(/matrix\(([^)]+)\)/);
                if (matrix) {
                    const values = matrix[1].split(',').map(parseFloat);
                    if (Number.isFinite(values[0]) && values[0] > 0) scale = values[0];
                }
            }
        } catch (_) { /* 无样式环境退回 scale=1 */ }
        return AimedAttackManager.pointerAngleFromRects(pieceRect, mapRect, event.clientX, event.clientY, scale);
    }

    /* ═══════════ 2. 兵种规则与目标收集 ═══════════ */

    getRule(piece, opts = {}) {
        if (!piece || !piece.type) return null;
        const rule = AimedAttackManager.RULES[piece.type];
        if (!rule) return null;
        // 轻骑兵只有 archer（骑射）形态才吃瞄准射线；melee 形态仍走近战
        if (piece.type === 'cavalry' && piece.cavalryMode !== 'archer' && !opts.ignoreArcherMode) return null;
        return rule;
    }

    /** 站在箭塔上获得 flexible_shot 的远程单位（不含床弩自身——床弩本来就是瞄准单位） */
    isFlexibleAimed(piece) {
        if (!piece || piece.isDead) return false;
        if (!this.getRule(piece)) return false;
        if (!piece || piece.type === 'ballista') return false;
        const sm = this.game.statusManager;
        return !!(sm && typeof sm.hasFlexibleShot === 'function' && sm.hasFlexibleShot(piece));
    }

    isOwnTurn(piece) {
        return !!(piece && this.game.playerManager && piece.player === this.game.playerManager.currentPlayerId);
    }

    /** 攻击者高度：自身高度（塔上 +3 / 兵种高度）与该格地形高度取大；修复“站在高地上被脚下格挡住” */
    getAttackerHeight(piece) {
        let h = (typeof piece.height === 'number') ? piece.height : 0;
        if (this.game.gridManager && typeof this.game.gridManager.getCellData === 'function') {
            const own = this.game.gridManager.getCellData(piece.row, piece.col);
            if (own && typeof own.height === 'number' && own.height > h) h = own.height;
        }
        return h;
    }

    /** 该格对攻击者是否可见（服务端重放用 match.isCellVisibleTo 注入；客户端用迷雾层；无雾全可见） */
    isCellVisibleForAim(row, col) {
        const filter = this.game._aimedVisibilityFilter;
        if (typeof filter === 'function') return !!filter(row, col);
        const fog = this.game.fogOfWarManager;
        if (fog && fog.fogEnabled && typeof fog.isCellVisible === 'function') return !!fog.isCellVisible(row, col);
        return true;
    }

    /**
     * 沿角度收集射线经过的格子与实际命中目标。
     * @returns {{cells:Array<{row,col,kind,distance?}>, targets:Array}}
     */
    collectAimTargets(piece, angleDeg, opts = {}) {
        const rule = this.getRule(piece, opts);
        const empty = { cells: [], targets: [] };
        if (!rule) return empty;
        const g = this.game;
        const maxRange = Number.isFinite(opts.maxRange) ? opts.maxRange : rule.maxRange;
        const pierce = opts.pierce !== undefined ? !!opts.pierce : rule.pierce;
        const end = AimedAttackManager.endCellFor(piece.row, piece.col, angleDeg, maxRange);
        const rawCells = AimedAttackManager.cellsOnLine(piece.row, piece.col, end.row, end.col);
        const attackerHeight = (typeof opts.attackerHeight === 'number') ? opts.attackerHeight : this.getAttackerHeight(piece);
        const cells = [];
        const targets = [];
        const enemyPlayer = piece.player === 1 ? 2 : 1;

        const stop = (info) => {
            cells.push(info);
            targets.push(info);
            return true; // 停止扫描
        };

        for (let i = 1; i < rawCells.length; i++) {
            const [row, col] = rawCells[i];
            if (row < 0 || row >= g.gridSizeY || col < 0 || col >= g.gridSizeX) break;

            const info = { row, col, distance: i, kind: 'empty' };

            // 高地阻挡：目标格地形高度高于攻击者
            if (g.gridManager && typeof g.gridManager.getCellData === 'function') {
                const cellData = g.gridManager.getCellData(row, col);
                if (cellData && typeof cellData.height === 'number' && cellData.height > attackerHeight) {
                    info.kind = 'height';
                    cells.push(info);
                    break;
                }
            }

            // 敌方盾牌保护格：来自被盾阻挡方向的箭矢先打在盾上（盾后目标/保护格后的单位不受伤）
            const shieldBearer = g.battleManager
                ? (typeof g.battleManager.getEnemyShieldBlockingAttack === 'function'
                    ? g.battleManager.getEnemyShieldBlockingAttack(row, col, piece)
                    : g.battleManager.checkShieldProtectionAtPosition(row, col, piece))
                : null;
            if (shieldBearer && shieldBearer.player !== piece.player && shieldBearer.shield &&
                this.isCellVisibleForAim(row, col)) {
                info.kind = 'shield';
                info.type = 'shield';
                info.shieldBearer = shieldBearer;
                if (stop(info)) break;
                continue;
            }

            const base = g.structureManager && typeof g.structureManager.getLocationBase === 'function'
                ? g.structureManager.getLocationBase(row, col) : null;
            if (base && base.player !== piece.player) {
                info.kind = 'base';
                info.type = 'base';
                cells.push(info);
                targets.push(info);
                if (!pierce) break;
                continue;
            }

            const camp = g.structureManager && typeof g.structureManager.isPositionInTrainingCamp === 'function'
                ? g.structureManager.isPositionInTrainingCamp(row, col) : null;
            if (camp && camp.player !== piece.player) {
                info.kind = 'trainingCamp';
                info.type = 'trainingCamp';
                info.trainingCampId = camp.id;
                cells.push(info);
                targets.push(info);
                if (!pierce) break;
                continue;
            }

            // 城墙是实体屏障：无论敌我、也无论垛口朝向，射线击中墙面即停止；
            // 床弩的贯穿只能穿过单位/基地/训练营，不能穿墙（盾牌在其上方已先行拦截）。
            let wallHere = null;
            try {
                const st = g.fortificationManager && typeof g.fortificationManager.getStructureAt === 'function'
                    ? g.fortificationManager.getStructureAt(row, col) : null;
                if (st && st.type === 'wall' && !st.isDestroyed && !(Number(st.health) <= 0)) wallHere = st;
            } catch (_) { /* ignore */ }

            const targetPiece = g.grid[row] && g.grid[row][col];
            if (targetPiece && !targetPiece.isDead) {
                if (targetPiece.player === piece.player) {
                    // 友军不阻挡射线，也不作为目标；但友军所在格的城墙仍是屏障
                    cells.push(info);
                    if (wallHere) { info.kind = 'wall'; break; }
                    continue;
                }
                if (targetPiece.health > 0 && this.isCellVisibleForAim(row, col)) {
                    info.kind = 'unit';
                    info.piece = targetPiece;
                    cells.push(info);
                    targets.push(info);
                    if (!pierce || wallHere) break;
                    continue;
                }
            }

            if (wallHere) {
                info.kind = 'wall';
                cells.push(info);
                break;
            }

            cells.push(info);
        }

        return { cells, targets };
    }

    /* ═══════════ 3. 瞄准状态、指示器与鼠标交互 ═══════════ */

    /** 默认瞄准格：上一次鼠标/点击瞄准的格；没有则对准射程内最近的敌方单位；再没有则沿当前朝向 */
    getDefaultAimCell(piece) {
        const g = this.game;
        const rule = this.getRule(piece);
        if (!rule) return { row: piece.row, col: piece.col };
        if (piece.aimTarget && Number.isFinite(piece.aimTarget.row) && Number.isFinite(piece.aimTarget.col)) {
            return { row: piece.aimTarget.row, col: piece.aimTarget.col };
        }
        // 射程内最近的敌方单位（与旧灵活射击一致的目标选择；射线仍按首个阻挡物结算）
        const maxRange = rule.maxRange;
        let best = null;
        let bestDist = Infinity;
        for (let row = 0; row < g.gridSizeY; row++) {
            for (let col = 0; col < g.gridSizeX; col++) {
                if (row === piece.row && col === piece.col) continue;
                const tp = g.grid[row][col];
                if (!tp || tp.isDead || tp.player === piece.player) continue;
                if (tp.health !== undefined && tp.health <= 0) continue;
                if (!this.isCellVisibleForAim(row, col)) continue;
                const dr = row - piece.row, dc = col - piece.col;
                const d = Math.sqrt(dr * dr + dc * dc);
                if (d > maxRange) continue;
                if (d < bestDist || (d === bestDist && best && (row < best.row || (row === best.row && col < best.col)))) {
                    bestDist = d;
                    best = { row, col };
                }
            }
        }
        if (best) return best;
        const dirDeg = (typeof UnitManager !== 'undefined' && UnitManager.DIRECTION_DEGREES && UnitManager.DIRECTION_DEGREES[piece.direction] !== undefined)
            ? UnitManager.DIRECTION_DEGREES[piece.direction] : 0;
        return AimedAttackManager.endCellFor(piece.row, piece.col, dirDeg, rule.maxRange);
    }

    /** 当前瞄准状态：{ cell, angle, preview } —— 射线完全由 angle 决定，服务端用同一 angle 重放 */
    getCurrentAim(piece, opts = {}) {
        const rule = this.getRule(piece, opts);
        if (!rule) return null;
        let cell;
        let angle;
        if (piece.aimAngle !== undefined && piece.aimAngle !== null && Number.isFinite(Number(piece.aimAngle)) &&
            !(opts.useCellOnly)) {
            angle = Number(piece.aimAngle);
            cell = (piece.aimTarget && Number.isFinite(piece.aimTarget.row) && Number.isFinite(piece.aimTarget.col))
                ? { row: piece.aimTarget.row, col: piece.aimTarget.col }
                : AimedAttackManager.endCellFor(piece.row, piece.col, angle, rule.maxRange);
        } else {
            cell = this.getDefaultAimCell(piece);
            angle = AimedAttackManager.angleBetween(piece.row, piece.col, cell.row, cell.col);
        }
        const preview = this.collectAimTargets(piece, angle, opts);
        return { cell, angle, cells: preview.cells, targets: preview.targets };
    }

    /** 兼容名：当前瞄准方向实际会命中的目标（不再是“射程内所有敌人”） */
    getCurrentAimTargets(piece) {
        const aim = this.getCurrentAim(piece);
        return aim ? aim.targets : [];
    }

    /** 把瞄准方向设为指向某格（鼠标/点击用）。同时记录绝对瞄准格，空格发射时沿用 */
    aimAtCell(piece, row, col) {
        if (!piece || !Number.isFinite(row) || !Number.isFinite(col)) return null;
        const angle = AimedAttackManager.angleBetween(piece.row, piece.col, row, col);
        piece.aimAngle = angle;
        piece.aimTarget = { row, col };
        this._rememberAim(piece, angle, piece.aimTarget);
        this._rotateAimedWeaponVisual(piece, angle);
        return angle;
    }

    /** 鼠标事件 → 棋盘格子（兼容缩放/平移；与旧床弩 _eventToCell 一致） */
    eventToCell(event) {
        if (typeof document === 'undefined' || !event) return null;
        const grid = document.getElementById('game-grid');
        if (!grid) return null;
        const rect = grid.getBoundingClientRect();
        if (!rect || !rect.width || !rect.height) return null;
        const fx = (event.clientX - rect.left) / rect.width;
        const fy = (event.clientY - rect.top) / rect.height;
        if (fx < 0 || fy < 0 || fx >= 1 || fy >= 1) return null;
        return {
            row: Math.min(this.game.gridSizeY - 1, Math.max(0, Math.floor(fy * this.game.gridSizeY))),
            col: Math.min(this.game.gridSizeX - 1, Math.max(0, Math.floor(fx * this.game.gridSizeX)))
        };
    }

    /** 当前选中的、可瞄准的己方单位（床弩自己由 BallistaManager 处理） */
    getSelectedAimedPiece() {
        const sel = this.game.selectedPiece;
        if (!sel || sel.row === undefined || sel.col === undefined) return null;
        const piece = this.game.grid[sel.row] && this.game.grid[sel.row][sel.col];
        if (!piece || piece.isDead) return null;
        if (!this.isFlexibleAimed(piece)) return null;
        return piece;
    }

    /**
     * 当前选中的全部可灵活瞄准己方单位（已排除床弩；床弩由 BallistaManager 自己管理）。
     * 单选取 selectedPiece；框选取 selectedPieces。多选只为让每把弓/弩各自指向同一鼠标指针，
     * 不改变任何单位是否行动、消耗或结算规则。
     */
    getSelectedAimedPieces() {
        const g = this.game;
        let source = [];
        if (g.selectedPiece) {
            const piece = g.grid[g.selectedPiece.row] && g.grid[g.selectedPiece.row][g.selectedPiece.col];
            if (piece) source = [piece];
        } else if (Array.isArray(g.selectedPieces) && g.selectedPieces.length > 0) {
            source = g.selectedPieces;
        }
        const seen = new Set(), out = [];
        for (const piece of source) {
            if (!piece || piece.isDead) continue;
            if (piece.id != null && seen.has(piece.id)) continue;
            if (!this.isFlexibleAimed(piece) || !this.isOwnTurn(piece)) continue;
            if (piece.id != null) seen.add(piece.id);
            out.push(piece);
        }
        return out;
    }

    _rememberAim(piece, angle, target) {
        if (!piece || piece.id == null || !Number.isFinite(Number(angle))) return;
        this._pointerAimByPiece.set(String(piece.id), {
            angle: Number(angle),
            target: target && Number.isFinite(Number(target.row)) && Number.isFinite(Number(target.col))
                ? { row: Number(target.row), col: Number(target.col) } : null
        });
    }

    /** 把武器覆盖层转到真实角度（弓手 .bow-flash；弩手 .crossbow-flash；其余仍是固定八向）。 */
    _rotateAimedWeaponVisual(piece, angle, pieceElement = null) {
        if (!piece || !Number.isFinite(Number(angle))) return false;
        const selector = piece.type === 'archer' ? '.bow-flash' : (piece.type === 'crossbowman' ? '.crossbow-flash' : null);
        if (!selector) return false;
        let root = pieceElement;
        if (!root && this.game && typeof this.game.getPieceElement === 'function') root = this.game.getPieceElement(piece.row, piece.col);
        const overlay = root && typeof root.querySelector === 'function' ? root.querySelector(selector) : null;
        if (!overlay || !overlay.style) return false;
        overlay.style.transformOrigin = 'center center';
        overlay.style.transform = `rotate(${angle}deg)`;
        return true;
    }

    /** 权威快照/读档重绘后恢复已记录的指针朝向（旋转只是本地表现，不改服务端规则状态）。 */
    restoreAimVisual(piece, pieceElement = null) {
        if (!piece || !this.isFlexibleAimed(piece)) return false;
        const rec = piece.id != null ? this._pointerAimByPiece.get(String(piece.id)) : null;
        if (!rec) return false;
        piece.aimAngle = rec.angle;
        if (rec.target) piece.aimTarget = { row: rec.target.row, col: rec.target.col };
        this._rotateAimedWeaponVisual(piece, rec.angle, pieceElement);
        return true;
    }

    /**
     * 塔上弓/弩的指针瞄准：武器沿真实鼠标像素方向连续旋转（不再吸附到目标格中心），
     * 同时把该角度写入 aimAngle，空格/批量齐射仍由原 AimedAttackManager 射线规则结算。
     */
    aimAtPointer(piece, event) {
        if (!piece || !this.isFlexibleAimed(piece)) return null;
        const angle = AimedAttackManager.pointerAngle(this.game, piece, event);
        if (angle === null || !Number.isFinite(angle)) return null;
        const rule = this.getRule(piece);
        const cell = this.eventToCell(event);
        const target = cell || AimedAttackManager.endCellFor(piece.row, piece.col, angle, rule ? rule.maxRange : 12);
        piece.aimAngle = angle;
        piece.aimTarget = { row: target.row, col: target.col };
        this._rememberAim(piece, angle, target);
        this._rotateAimedWeaponVisual(piece, angle);
        return angle;
    }

    /** 鼠标移动：所有选中的塔上弓/弩各按自己的武器中心计算，指向同一个鼠标指针。 */
    refreshSelectedAimFromPointer(event) {
        if (!event) return 0;
        const pieces = this.getSelectedAimedPieces();
        if (pieces.length === 0) return 0;
        let updated = 0;
        for (const piece of pieces) {
            if (this.aimAtPointer(piece, event) !== null) updated++;
        }
        if (updated > 0) {
            const sm = this.game.selectionManager;
            if (sm && typeof sm.updateAttackIndicators === 'function') sm.updateAttackIndicators();
        }
        return updated;
    }

    /** 该单位此刻是否显示瞄准射线（弩手未上弦时不显示；其余灵活射击单位常显） */
    canShowAim(piece) {
        if (!piece || !this.isFlexibleAimed(piece)) return false;
        if (!this.isOwnTurn(piece)) return false;
        if (piece.type === 'crossbowman') {
            const mgr = this.game.crossbowmanManager;
            return !!(mgr && mgr.getCrossbowmanState(piece) === 1);
        }
        return true;
    }

    /** 渲染瞄准射线（=实际命中路径，不再只画目标格）。使用各兵种 manager.showRangeCells 统一渲染/清理 */
    showAimIndicators(piece, opts = {}) {
        if (!piece || !this.isFlexibleAimed(piece)) return 0;
        if (opts.readyOnly !== false && !this.canShowAim(piece)) return 0;
        const mgr = this.game[(typeof UNIT_TYPE_TO_MANAGER !== 'undefined' && UNIT_TYPE_TO_MANAGER[piece.type]) || ''];
        if (!mgr || typeof mgr.showRangeCells !== 'function') return 0;
        const aim = this.getCurrentAim(piece);
        if (!aim || !aim.cells || aim.cells.length === 0) {
            if (typeof mgr.clearOwnIndicators === 'function') mgr.clearOwnIndicators();
            return 0;
        }
        const targetByKey = new Map();
        for (const t of aim.targets) targetByKey.set(`${t.row},${t.col}`, t);
        const colorByKind = {
            shield: { border: '2px solid #4169E1', backgroundColor: 'rgba(65, 105, 225, 0.42)' },
            base: { border: '2px solid #ff6600', backgroundColor: 'rgba(255, 102, 0, 0.4)' },
            trainingCamp: { border: '2px solid #ff6600', backgroundColor: 'rgba(255, 102, 0, 0.4)' },
            unit: { border: '2px solid yellow', backgroundColor: 'rgba(255, 255, 0, 0.42)' }
        };
        const cells = aim.cells.map(c => {
            const t = targetByKey.get(`${c.row},${c.col}`);
            const kind = t ? (t.type === 'shield' ? 'shield' : (t.piece ? 'unit' : (t.type || 'base'))) : 'empty';
            return {
                row: c.row,
                col: c.col,
                style: colorByKind[kind] || { border: '2px solid rgba(255, 69, 0, 0.85)', backgroundColor: 'rgba(255, 69, 0, 0.25)' }
            };
        });
        const count = mgr.showRangeCells(cells, {
            className: `attack-indicator aimed-attack-indicator ${piece.type}-attack-indicator`,
            append: !!opts.append,
            baseStyle: {
                left: '0', top: '0', width: '100%', height: '100%',
                border: '2px solid rgba(255, 69, 0, 0.85)',
                backgroundColor: 'rgba(255, 69, 0, 0.25)', zIndex: '1'
            }
        });
        if (this.game.scrollingMap && this.game.projectionManager && typeof this.game.projectionManager.syncAttackIndicators === 'function') {
            try { this.game.projectionManager.syncAttackIndicators(); } catch (_) { /* 滚筒投影刷新失败不影响规则 */ }
        }
        return count;
    }

    clearAimIndicators(piece) {
        const type = piece && piece.type;
        const mgr = type && typeof UNIT_TYPE_TO_MANAGER !== 'undefined' && this.game[UNIT_TYPE_TO_MANAGER[type]];
        if (mgr && typeof mgr.clearOwnIndicators === 'function') mgr.clearOwnIndicators();
    }

    handleMouseMove(event) {
        return this.refreshSelectedAimFromPointer(event) > 0;
    }

    handleClick(event) {
        if (!event) return false;
        if (event.ctrlKey || event.metaKey || (event.button != null && event.button !== 0)) return false;
        const target = event.target;
        if (target && typeof target.closest === 'function') {
            if (!target.closest('#game-grid, .cell, .piece')) return false;
            if (target.closest('.modal-overlay, .save-modal-overlay, #ap-modal, #bn-panel, .bug-notebook, .style-panel, .building-panel, button, input, textarea, select, a')) return false;
        }
        const piece = this.getSelectedAimedPiece();
        if (!piece || !this.isOwnTurn(piece)) return false;
        if (this.game.isOnlineMode && this.game.onlinePlayerId != null &&
            this.game.playerManager.currentPlayerId !== this.game.onlinePlayerId) return false;
        const cell = this.eventToCell(event);
        if (!cell) return false;
        if (cell.row === piece.row && cell.col === piece.col) return false;
        // 与床弩一致：点击鼠标所在格时也采用当前指针的精确方向（武器一直在跟指针，不能点击瞬间跳回格心）。
        if (this.aimAtPointer(piece, event) === null) this.aimAtCell(piece, cell.row, cell.col);
        return this.fireAtCurrentAim(piece);
    }

    /** 按当前瞄准方向发射（空格/点击共用）。失败（资源/装填/回合）不改变状态 */
    fireAtCurrentAim(piece, opts = {}) {
        if (!piece || !this.isFlexibleAimed(piece)) return false;
        const mgr = this.getManager(piece);
        if (!mgr || typeof mgr.executeAimedAttackWithCallback !== 'function') return false;
        const aim = this.getCurrentAim(piece);
        if (!aim) return false;
        return mgr.executeAimedAttackWithCallback(piece, { cell: aim.cell, angle: aim.angle }, opts.callback || null) !== false;
    }

    /** 点击某格/单位发射（供测试与其它管理器调用） */
    fireAtCell(piece, row, col, opts = {}) {
        if (!piece || !this.isFlexibleAimed(piece)) return false;
        if (!Number.isFinite(row) || !Number.isFinite(col)) return false;
        if (row < 0 || row >= this.game.gridSizeY || col < 0 || col >= this.game.gridSizeX) return false;
        if (row === piece.row && col === piece.col) return false;
        this.aimAtCell(piece, row, col);
        return this.fireAtCurrentAim(piece, opts);
    }

    getManager(piece) {
        const map = (typeof UNIT_TYPE_TO_MANAGER !== 'undefined') ? UNIT_TYPE_TO_MANAGER : {};
        const name = piece && map[piece.type];
        return name ? this.game[name] : null;
    }

    /** 供各兵种 executeAimedAttackWithCallback 使用：同步算出本次射击的格子/角度/目标 */
    prepareShot(piece, aim) {
        const cell = (aim && aim.cell && Number.isFinite(aim.cell.row) && Number.isFinite(aim.cell.col))
            ? { row: aim.cell.row, col: aim.cell.col }
            : (aim && Number.isFinite(aim.angle) ? AimedAttackManager.endCellFor(piece.row, piece.col, aim.angle, this.getRule(piece).maxRange) : null);
        let angle;
        if (aim && aim.angle !== undefined && aim.angle !== null && Number.isFinite(Number(aim.angle))) {
            angle = Number(aim.angle);
        } else if (cell) {
            angle = AimedAttackManager.angleBetween(piece.row, piece.col, cell.row, cell.col);
        } else {
            const cur = this.getCurrentAim(piece);
            return { cell: cur.cell, angle: cur.angle, targets: cur.targets, cells: cur.cells };
        }
        const rawAngle = angle;
        let landing = cell || AimedAttackManager.endCellFor(piece.row, piece.col, angle, this.getRule(piece).maxRange);
        let effectAngle = angle;
        const pem = this.game && this.game.persistentEffectManager;
        if (pem && pem.isWindActive && pem.isWindActive()) {
            const drift = pem.getWindArrowDrift(piece.row, piece.col, landing.row, landing.col);
            if (drift.row < 0 || drift.row >= this.game.gridSizeY || drift.col < 0 || drift.col >= this.game.gridSizeX) {
                return { cell: { row: drift.row, col: drift.col }, angle: rawAngle, rawAngle, rawCell: landing, targets: [], cells: [], windDrift: drift };
            }
            const dist = Math.max(Math.abs(drift.row - piece.row), Math.abs(drift.col - piece.col));
            effectAngle = AimedAttackManager.angleBetween(piece.row, piece.col, drift.row, drift.col);
            const drifted = this.collectAimTargets(piece, effectAngle, { maxRange: Math.max(1, dist) });
            return { cell: { row: drift.row, col: drift.col }, angle: effectAngle, rawAngle, rawCell: landing, targets: drifted.targets, cells: drifted.cells, windDrift: drift };
        }
        const preview = this.collectAimTargets(piece, effectAngle);
        return {
            cell: landing,
            angle: effectAngle,
            rawAngle,
            rawCell: landing,
            targets: preview.targets,
            cells: preview.cells
        };
    }

    /* ═══════════ 4. 在线权威：恰好一条意图 + 服务端重放 ═══════════ */

    isOnlineSender() {
        return !!(this.game && !this.game.isServerMode && this.game.isOnlineMode && this.game.authorityMode &&
            this.game.onlineBattle && this.game.onlineBattle.connected &&
            typeof this.game.onlineBattle.sendIntent === 'function' &&
            !(this.game.onlineSync && this.game.onlineSync._receiving));
    }

    /** 意图目标格必须落在棋盘内（空射瞄准射程末端可能越界；服务端用 aimAngle 重放射线，target 仅作校验/兜底） */
    clampCell(row, col) {
        const r = Math.max(0, Math.min(this.game.gridSizeY - 1, Math.round(Number(row) || 0)));
        const c = Math.max(0, Math.min(this.game.gridSizeX - 1, Math.round(Number(col) || 0)));
        return { row: r, col: c };
    }

    /**
     * 客户端本地预测前调用：发一条显式 attack intent（目标格 = 瞄准格；angle = 与本地射线完全相同的角度）。
     * 空射也发，保证服务端能扣 AP/金币并重放；本地此次命中的自动 broadcast 会被抑制，避免重复意图。
     */
    sendAimedIntent(piece, shot) {
        if (!this.isOnlineSender()) return false;
        if (!piece || !shot) return false;
        try {
            // 风偏由客户端与服务端共用状态各应用一次；意图传原始瞄准角/格，避免双重偏移。
            const rawCell = shot.rawCell || shot.cell; const target = this.clampCell(rawCell.row, rawCell.col);
            this.game.onlineBattle.sendIntent({
                type: 'attack',
                from: { row: piece.row, col: piece.col },
                target: { row: target.row, col: target.col },
                aimed: true,
                aimAngle: shot.rawAngle != null ? shot.rawAngle : shot.angle
            });
            return true;
        } catch (_) { return false; }
    }

    beginSuppressBroadcast(piece) {
        if (piece && piece.id != null) this._suppressAttackerId = String(piece.id);
    }

    endSuppressBroadcast(piece) {
        if (!piece || this._suppressAttackerId === String(piece.id)) this._suppressAttackerId = null;
    }

    shouldSuppressBroadcast(attacker) {
        if (this._suppressAttackerId == null) return false;
        return !!(attacker && attacker.id != null && String(attacker.id) === this._suppressAttackerId);
    }

    /** 服务端权威重放（_dispatchAttack 调用）：用 intent.aimAngle（或 目标格方向）重算同一射线并结算 */
    dispatchFromIntent(piece, target, intent) {
        const mgr = this.getManager(piece);
        if (!mgr || typeof mgr.executeAimedAttackWithCallback !== 'function') return false;
        let angle;
        if (intent && intent.aimAngle !== undefined && intent.aimAngle !== null && Number.isFinite(Number(intent.aimAngle))) {
            angle = Number(intent.aimAngle);
        } else {
            angle = AimedAttackManager.angleBetween(piece.row, piece.col, target.row, target.col);
        }
        return mgr.executeAimedAttackWithCallback(piece, {
            cell: { row: target.row, col: target.col },
            angle
        }, null);
    }
}

if (typeof window !== 'undefined') window.AimedAttackManager = AimedAttackManager;
