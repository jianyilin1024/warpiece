/**
 * formation_model.js — 阵型攻击范围标注的数据模型（v3）
 *
 * 与界面解耦的纯数据层：网格、阵型、单位格、攻击范围格、阵眼格、方向属性、连线、ASCII 与 JSON 序列化。
 * 浏览器里挂到 window.FormationModel；Node 里可以 require，便于测试。
 *
 * 坐标约定：row 向下递增、col 向右递增，左上角为 (0,0)。
 *
 * 版本变化：
 *   v1：朝向是「画在网格上的箭头格」（direction + directionCell）。
 *   v2：移除画在网格上的朝向，改为每个阵型选一个「适用阵型」formationType / formationLabel。
 *   v3（当前）：
 *     - **方向回归为阵型的整体属性**：`direction`（八向字符串，可为空），不画在网格上、不占格子；
 *     - 新增**阵眼格** `eyeCells`（网格符号 `@`），与单位/攻击范围互斥；
 *     - 移除框选建阵型（界面层不再有 select 笔刷，模型也不依赖选择集）。
 *   导入 v1 文档时：direction 保留为方向属性，directionCell 丢弃（不再画箭头）。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FormationModel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const VERSION = 3;
    const KIND = 'warpiece-formation-attack-ranges';

    /** 八个方向：阵型的整体属性（不画在网格上） */
    const DIRECTIONS = {
        up:         { key: 'up',         label: '上',   glyph: '↑', degrees: 0 },
        up_right:   { key: 'up_right',   label: '右上', glyph: '↗', degrees: 45 },
        right:      { key: 'right',      label: '右',   glyph: '→', degrees: 90 },
        down_right: { key: 'down_right', label: '右下', glyph: '↘', degrees: 135 },
        down:       { key: 'down',       label: '下',   glyph: '↓', degrees: 180 },
        down_left:  { key: 'down_left',  label: '左下', glyph: '↙', degrees: 225 },
        left:       { key: 'left',       label: '左',   glyph: '←', degrees: 270 },
        up_left:    { key: 'up_left',    label: '左上', glyph: '↖', degrees: 315 }
    };
    const DIRECTION_KEYS = Object.keys(DIRECTIONS);

    const CELL_UNIT = 'unit';
    const CELL_ATTACK = 'attack';
    const CELL_EYE = 'eye';

    let idCounter = 0;

    function nextId(prefix) {
        idCounter += 1;
        return `${prefix || 'f'}_${Date.now().toString(36)}_${idCounter}`;
    }

    function keyOf(row, col) {
        return `${row},${col}`;
    }

    function isInt(value) {
        return typeof value === 'number' && Number.isInteger(value);
    }

    function sortCells(cells) {
        return (cells || [])
            .slice()
            .sort((a, b) => (a.row - b.row) || (a.col - b.col));
    }

    /** 只保留合法的 {row,col} 整数坐标，排序并去重 */
    function normalizeCells(cells) {
        const seen = new Set();
        const out = [];
        for (const c of (Array.isArray(cells) ? cells : [])) {
            if (!c || !isInt(c.row) || !isInt(c.col)) continue;
            const k = keyOf(c.row, c.col);
            if (seen.has(k)) continue;
            seen.add(k);
            out.push({ row: c.row, col: c.col });
        }
        return sortCells(out);
    }

    /**
     * 规范化 catalog（阵型/单位目录）。
     * 结构：{ units: [{id,label}], formations: [{id,label,unitTypes?,direction?}] }
     * 传 null/不合法时返回 null（界面用内置列表兜底）。
     */
    function normalizeCatalog(catalog) {
        if (!catalog || typeof catalog !== 'object') return null;
        const pick = (list) => (Array.isArray(list) ? list : [])
            .filter(item => item && typeof item.id === 'string' && item.id)
            .map(item => {
                const out = { id: item.id, label: String(item.label || item.id) };
                if (Array.isArray(item.unitTypes)) out.unitTypes = item.unitTypes.filter(t => typeof t === 'string');
                if (typeof item.direction === 'string' && DIRECTIONS[item.direction]) out.direction = item.direction;
                return out;
            });
        const units = pick(catalog.units);
        const formations = pick(catalog.formations);
        if (!units.length && !formations.length) return null;
        return { units, formations };
    }

    /* ───────────────────────── 文档 ───────────────────────── */

    function createDoc(width, height, catalog) {
        return {
            version: VERSION,
            kind: KIND,
            grid: {
                width: Math.max(2, Math.min(24, Number(width) || 8)),
                height: Math.max(2, Math.min(24, Number(height) || 8))
            },
            catalog: normalizeCatalog(catalog),
            formations: []
        };
    }

    function normalizeDirection(direction) {
        return DIRECTIONS[direction] ? direction : '';
    }

    function createFormation(preset) {
        const p = preset || {};
        return {
            id: p.id || nextId('form'),
            name: p.name || '未命名阵型',
            description: p.description || '',
            unitType: p.unitType || '',
            // 适用阵型：空字符串 = 未指定（不强制填）
            formationType: typeof p.formationType === 'string' ? p.formationType : '',
            formationLabel: typeof p.formationLabel === 'string' ? p.formationLabel : '',
            // 方向是阵型的整体属性，不占格子、不画箭头
            direction: normalizeDirection(p.direction),
            unitCells: normalizeCells(p.unitCells),
            attackCells: normalizeCells(p.attackCells),
            eyeCells: normalizeCells(p.eyeCells),
            // 连接线：把「某个单位/阵型」和它带来的攻击范围格连起来
            links: Array.isArray(p.links)
                ? p.links
                    .filter(l => l && l.from && l.to && isInt(l.from.row) && isInt(l.from.col) && isInt(l.to.row) && isInt(l.to.col))
                    .map(l => ({
                        id: l.id || nextId('link'),
                        from: { row: l.from.row, col: l.from.col },
                        to: { row: l.to.row, col: l.to.col },
                        note: l.note || ''
                    }))
                : []
        };
    }

    function getFormation(doc, id) {
        return (doc.formations || []).find(f => f.id === id) || null;
    }

    function addFormation(doc, preset) {
        const formation = createFormation(preset);
        doc.formations.push(formation);
        return formation;
    }

    function removeFormation(doc, id) {
        const before = doc.formations.length;
        doc.formations = doc.formations.filter(f => f.id !== id);
        return doc.formations.length !== before;
    }

    /* ───────────────────────── 格子操作 ───────────────────────── */

    /** 一格同时只属于一种：单位 / 攻击范围 / 阵眼 */
    function cellState(formation, row, col) {
        if (!formation) return null;
        if ((formation.eyeCells || []).some(c => c.row === row && c.col === col)) return CELL_EYE;
        if ((formation.unitCells || []).some(c => c.row === row && c.col === col)) return CELL_UNIT;
        if ((formation.attackCells || []).some(c => c.row === row && c.col === col)) return CELL_ATTACK;
        return null;
    }

    function removeAt(list, row, col) {
        return (list || []).filter(c => !(c.row === row && c.col === col));
    }

    /**
     * 切换某格标记。
     * @param {object} formation
     * @param {'unit'|'attack'|'eye'|null} kind 传 null 表示擦除
     */
    function toggleCell(formation, kind, row, col) {
        if (!formation) return formation;
        const current = cellState(formation, row, col);
        formation.unitCells = removeAt(formation.unitCells, row, col);
        formation.attackCells = removeAt(formation.attackCells, row, col);
        formation.eyeCells = removeAt(formation.eyeCells, row, col);

        if (kind === CELL_UNIT && current !== CELL_UNIT) {
            formation.unitCells.push({ row, col });
        } else if (kind === CELL_ATTACK && current !== CELL_ATTACK) {
            formation.attackCells.push({ row, col });
        } else if (kind === CELL_EYE && current !== CELL_EYE) {
            formation.eyeCells.push({ row, col });
        }
        formation.unitCells = sortCells(formation.unitCells);
        formation.attackCells = sortCells(formation.attackCells);
        formation.eyeCells = sortCells(formation.eyeCells);
        return formation;
    }

    function setCells(formation, kind, cells) {
        if (!formation) return formation;
        if (kind === CELL_UNIT) formation.unitCells = normalizeCells(cells);
        if (kind === CELL_ATTACK) formation.attackCells = normalizeCells(cells);
        if (kind === CELL_EYE) formation.eyeCells = normalizeCells(cells);
        // 已被其它标记占用的格子要去掉
        const unitKeys = new Set((formation.unitCells || []).map(c => keyOf(c.row, c.col)));
        const eyeKeys = new Set((formation.eyeCells || []).map(c => keyOf(c.row, c.col)));
        if (kind !== CELL_UNIT) formation.unitCells = formation.unitCells.filter(c => !eyeKeys.has(keyOf(c.row, c.col)));
        formation.attackCells = (formation.attackCells || []).filter(c => !unitKeys.has(keyOf(c.row, c.col)) && !eyeKeys.has(keyOf(c.row, c.col)));
        formation.eyeCells = (formation.eyeCells || []).filter(c => !unitKeys.has(keyOf(c.row, c.col)));
        return formation;
    }

    /* ───────────────────────── 方向（整体属性，v3） ───────────────────────── */

    /** 设置阵型方向；传 '' / null / 非法值表示不指定 */
    function setDirection(formation, direction) {
        if (!formation) return formation;
        formation.direction = normalizeDirection(direction);
        return formation;
    }

    function clearDirection(formation) {
        if (formation) formation.direction = '';
        return formation;
    }

    function hasDirection(formation) {
        return !!(formation && DIRECTIONS[formation.direction]);
    }

    /* ───────────────────────── 适用阵型（v2） ───────────────────────── */

    /**
     * 设置适用阵型（catalog 里的 id + 中文名）。
     * 传 null/'' 表示清除选择。
     */
    function setFormationType(formation, formationType, formationLabel) {
        if (!formation) return formation;
        formation.formationType = typeof formationType === 'string' ? formationType : '';
        formation.formationLabel = typeof formationLabel === 'string' ? formationLabel : '';
        return formation;
    }

    function hasFormationType(formation) {
        return !!(formation && formation.formationType);
    }

    /* ───────────────────────── 连接线 ───────────────────────── */

    function sameCell(a, b) {
        return !!a && !!b && a.row === b.row && a.col === b.col;
    }

    /** 找 a、b 之间的连接（不区分方向） */
    function findLink(formation, a, b) {
        if (!formation) return null;
        return (formation.links || []).find(l =>
            (sameCell(l.from, a) && sameCell(l.to, b)) || (sameCell(l.from, b) && sameCell(l.to, a))
        ) || null;
    }

    function addLink(formation, from, to, note) {
        if (!formation || !from || !to) return null;
        if (!isInt(from.row) || !isInt(from.col) || !isInt(to.row) || !isInt(to.col)) return null;
        if (sameCell(from, to)) return null;             // 不与自身连线
        if (findLink(formation, from, to)) return null;   // 不重复连
        const link = {
            id: nextId('link'),
            from: { row: from.row, col: from.col },
            to: { row: to.row, col: to.col },
            note: note || ''
        };
        if (!Array.isArray(formation.links)) formation.links = [];
        formation.links.push(link);
        return link;
    }

    function removeLink(formation, from, to) {
        const found = findLink(formation, from, to);
        if (!found) return false;
        formation.links = formation.links.filter(l => l !== found);
        return true;
    }

    /** 点击两次的两个格子：已有连线就删，没有就建。返回 'added' | 'removed' | 'none' */
    function toggleLink(formation, from, to) {
        if (removeLink(formation, from, to)) return 'removed';
        return addLink(formation, from, to) ? 'added' : 'none';
    }

    /** 参与连线的格子（去重），UI 用 */
    function linkCells(formation) {
        const seen = new Set();
        const out = [];
        for (const l of (formation && formation.links) || []) {
            for (const c of [l.from, l.to]) {
                const k = c.row + ',' + c.col;
                if (seen.has(k)) continue;
                seen.add(k);
                out.push({ row: c.row, col: c.col });
            }
        }
        return out;
    }

    /**
     * 清掉「端点已经不是单位/范围/阵眼格」的连线（擦掉格子后自动调用）。
     * @returns {number} 清掉的条数
     */
    function pruneLinks(formation) {
        if (!formation || !Array.isArray(formation.links)) return 0;
        const before = formation.links.length;
        formation.links = formation.links.filter(l =>
            !!cellState(formation, l.from.row, l.from.col) && !!cellState(formation, l.to.row, l.to.col)
        );
        return before - formation.links.length;
    }

    /** 给某个格子起个中文标签（单位/攻击范围/阵眼/空） */
    function cellLabel(formation, cell) {
        const state = cellState(formation, cell.row, cell.col);
        if (state === CELL_UNIT) return '单位';
        if (state === CELL_ATTACK) return '范围';
        if (state === CELL_EYE) return '阵眼';
        return '空';
    }

    /* ───────────────────────── 渲染辅助 ───────────────────────── */

    /** 所有有标记的格子的包围盒；空阵型返回 null */
    function boundingBox(formation) {
        if (!formation) return null;
        const cells = [];
        (formation.unitCells || []).forEach(c => cells.push(c));
        (formation.attackCells || []).forEach(c => cells.push(c));
        (formation.eyeCells || []).forEach(c => cells.push(c));
        linkCells(formation).forEach(c => cells.push(c));
        if (!cells.length) return null;

        let minRow = Infinity, maxRow = -Infinity, minCol = Infinity, maxCol = -Infinity;
        for (const cell of cells) {
            minRow = Math.min(minRow, cell.row);
            maxRow = Math.max(maxRow, cell.row);
            minCol = Math.min(minCol, cell.col);
            maxCol = Math.max(maxCol, cell.col);
        }
        return { minRow, maxRow, minCol, maxCol, rows: maxRow - minRow + 1, cols: maxCol - minCol + 1 };
    }

    /** 生成 ASCII 图（裁到包围盒）：⚪ 单位、* 攻击范围、@ 阵眼、. 空格 */
    function toAscii(formation, options) {
        const opts = options || {};
        const box = boundingBox(formation);
        if (!box) return [];

        const glyph = {
            unit: opts.unitGlyph || '⚪',
            attack: opts.attackGlyph || '*',
            eye: opts.eyeGlyph || '@',
            empty: opts.emptyGlyph || '.'
        };
        const lines = [];

        for (let row = box.minRow; row <= box.maxRow; row++) {
            const parts = [];
            for (let col = box.minCol; col <= box.maxCol; col++) {
                const state = cellState(formation, row, col);
                parts.push(
                    state === CELL_UNIT ? glyph.unit
                        : state === CELL_ATTACK ? glyph.attack
                            : state === CELL_EYE ? glyph.eye
                                : glyph.empty
                );
            }
            lines.push(parts.join(' '));
        }
        return lines;
    }

    /** 分层 ASCII（机器友好）：unit / attack / eye 各一张同尺寸图，互不覆盖 */
    function toAsciiLayers(formation) {
        const box = boundingBox(formation);
        if (!box) return { unit: [], attack: [], eye: [] };
        const unit = [];
        const attack = [];
        const eye = [];
        for (let row = box.minRow; row <= box.maxRow; row++) {
            const u = [], a = [], e = [];
            for (let col = box.minCol; col <= box.maxCol; col++) {
                const state = cellState(formation, row, col);
                u.push(state === CELL_UNIT ? '⚪' : '.');
                a.push(state === CELL_ATTACK ? '*' : '.');
                e.push(state === CELL_EYE ? '@' : '.');
            }
            unit.push(u.join(' '));
            attack.push(a.join(' '));
            eye.push(e.join(' '));
        }
        return { unit, attack, eye };
    }

    /** 整张网格的 ASCII（坐标对不上时需要） */
    function toAsciiFull(doc, formation, options) {
        const opts = options || {};
        const glyph = {
            unit: opts.unitGlyph || '⚪',
            attack: opts.attackGlyph || '*',
            eye: opts.eyeGlyph || '@',
            empty: opts.emptyGlyph || '.'
        };
        const lines = [];
        for (let row = 0; row < doc.grid.height; row++) {
            const parts = [];
            for (let col = 0; col < doc.grid.width; col++) {
                const state = cellState(formation, row, col);
                parts.push(
                    state === CELL_UNIT ? glyph.unit
                        : state === CELL_ATTACK ? glyph.attack
                            : state === CELL_EYE ? glyph.eye
                                : glyph.empty
                );
            }
            lines.push(parts.join(' '));
        }
        return lines;
    }

    /** 一句话摘要（给人工和 AI 看都方便） */
    function describe(formation) {
        if (!formation) return '';
        const units = (formation.unitCells || []).length;
        const attacks = (formation.attackCells || []).length;
        const eyes = (formation.eyeCells || []).length;
        const type = formation.unitType ? ` ${formation.unitType}` : ' 未指定单位';
        const fmName = formation.formationLabel || formation.formationType;
        const fmText = fmName ? `，适用「${fmName}」` : '，未指定适用阵型';
        const dir = DIRECTIONS[formation.direction];
        const dirText = dir ? `，方向${dir.label}（${dir.degrees}°）` : '';
        const eyeText = eyes ? `，阵眼 ${eyes} 格` : '';
        const linkText = (formation.links || []).length ? `，${formation.links.length} 条连接` : '';
        return `${formation.name}：${type} ${units} 格${fmText}${dirText}，攻击范围 ${attacks} 格${eyeText}${linkText}`;
    }

    /* ───────────────────────── 序列化 ───────────────────────── */

    /** 序列化成给人/AI 读的 JSON（带图例、目录、ASCII、摘要） */
    function serialize(doc) {
        const out = {
            version: VERSION,
            kind: KIND,
            generatedAt: new Date().toISOString(),
            grid: {
                width: doc.grid.width,
                height: doc.grid.height,
                origin: '左上角为 (0,0)，row 向下递增，col 向右递增'
            },
            legend: {
                unit: '⚪ 单位占位格',
                attack: '* 攻击范围格',
                eye: '@ 阵眼格（阵型几何中心/缺口，不放单位）',
                empty: '. 空格',
                direction: 'direction 是阵型的整体属性（八向之一，可为空），不画在网格上、不占格子；directionLabel/directionDegrees 是同一属性的中文名与角度（以上为 0，顺时针）',
                formationType: 'formationType / formationLabel = 这张图对应游戏里的哪个阵型（来自 data/formations.json 等引擎数据的 id 与中文名）；空字符串表示未指定',
                catalog: 'catalog 是（可选的）阵型/单位目录，由游戏引擎生成，界面下拉框用它；文档可脱离 catalog 单独阅读',
                cells: 'cells 为 {row,col} 数组；同一格不会既算单位、攻击范围又算阵眼',
                links: 'links 是连线：from 连到 to，表示「这一格攻击范围来自该单位/阵型」。fromKind/toKind = unit | attack | eye | empty'
            },
            formations: (doc.formations || []).map(f => {
                const dir = DIRECTIONS[f.direction] || null;
                return {
                    id: f.id,
                    name: f.name,
                    description: f.description || '',
                    unitType: f.unitType || '',
                    formationType: f.formationType || '',
                    formationLabel: f.formationLabel || '',
                    direction: f.direction || '',
                    directionLabel: dir ? dir.label : '',
                    directionDegrees: dir ? dir.degrees : null,
                    unitCells: sortCells(f.unitCells),
                    attackCells: sortCells(f.attackCells),
                    eyeCells: sortCells(f.eyeCells),
                    unitCount: (f.unitCells || []).length,
                    attackCount: (f.attackCells || []).length,
                    eyeCount: (f.eyeCells || []).length,
                    links: (f.links || []).map(l => ({
                        from: { row: l.from.row, col: l.from.col },
                        to: { row: l.to.row, col: l.to.col },
                        fromKind: cellState(f, l.from.row, l.from.col) || 'empty',
                        toKind: cellState(f, l.to.row, l.to.col) || 'empty',
                        note: l.note || ''
                    })),
                    linksText: (f.links || []).map(l =>
                        `${cellLabel(f, l.from)}(${l.from.row},${l.from.col}) → ${cellLabel(f, l.to)}(${l.to.row},${l.to.col})`
                    ),
                    ascii: toAscii(f),
                    asciiLayers: toAsciiLayers(f),
                    summary: describe(f)
                };
            })
        };
        const catalog = normalizeCatalog(doc.catalog);
        if (catalog) out.catalog = catalog;
        return out;
    }

    function deserialize(raw) {
        const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!data || typeof data !== 'object') throw new Error('JSON 结构不对');

        const width = data.grid && data.grid.width ? data.grid.width : (data.width || 8);
        const height = data.grid && data.grid.height ? data.grid.height : (data.height || 8);
        const doc = createDoc(width, height, data.catalog);

        const list = Array.isArray(data.formations) ? data.formations : [];
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            // v1 的 direction 是「画在网格上的箭头」，现在只保留为整体属性；directionCell 丢弃
            const direction = normalizeDirection(item.direction);
            doc.formations.push(createFormation({
                id: item.id,
                name: item.name,
                description: item.description,
                unitType: item.unitType,
                formationType: item.formationType,
                formationLabel: item.formationLabel || item.directionLabel || '',
                direction,
                unitCells: Array.isArray(item.unitCells) ? item.unitCells : [],
                attackCells: Array.isArray(item.attackCells) ? item.attackCells : [],
                eyeCells: Array.isArray(item.eyeCells) ? item.eyeCells : [],
                links: Array.isArray(item.links) ? item.links : []
            }));
        }
        return doc;
    }

    /** 基本校验：返回错误列表（空数组表示没问题） */
    function validate(doc) {
        const errors = [];
        if (!doc || !doc.grid) {
            errors.push('缺少 grid');
            return errors;
        }
        if (doc.grid.width < 2 || doc.grid.height < 2) errors.push('网格至少 2x2');
        const seen = new Set();
        for (const f of doc.formations || []) {
            if (!f.name) errors.push(`阵型 ${f.id} 缺少名称`);
            if (seen.has(f.id)) errors.push(`阵型 id 重复: ${f.id}`);
            seen.add(f.id);
            if (f.direction && !DIRECTIONS[f.direction]) errors.push(`阵型 ${f.name} 的方向非法: ${f.direction}`);
            if (f.formationType && typeof f.formationType !== 'string') errors.push(`阵型 ${f.name} 的适用阵型不合法`);

            const all = (f.unitCells || []).concat(f.attackCells || []).concat(f.eyeCells || []);
            const outOfBounds = all.filter(c => !isInt(c.row) || !isInt(c.col)
                || c.row < 0 || c.row >= doc.grid.height || c.col < 0 || c.col >= doc.grid.width);
            if (outOfBounds.length) errors.push(`阵型 ${f.name} 有 ${outOfBounds.length} 个格子越界`);

            const keys = new Map();
            for (const c of all) {
                const k = keyOf(c.row, c.col);
                if (keys.has(k)) errors.push(`阵型 ${f.name} 的格子 (${c.row},${c.col}) 同时属于多种标记`);
                keys.set(k, true);
            }

            if (!(f.unitCells || []).length) errors.push(`阵型 ${f.name} 没有单位格`);

            // 连接线：不能自连、不能重复、不能越界
            const seenLink = new Set();
            for (const l of f.links || []) {
                if (!l || !l.from || !l.to) { errors.push(`阵型 ${f.name} 有格式不对的连接`); continue; }
                if (sameCell(l.from, l.to)) errors.push(`阵型 ${f.name} 有自己连自己的线 (${l.from.row},${l.from.col})`);
                const outside = [l.from, l.to].some(c => c.row < 0 || c.row >= doc.grid.height || c.col < 0 || c.col >= doc.grid.width);
                if (outside) errors.push(`阵型 ${f.name} 有越界的连接`);
                const pair = [l.from, l.to].map(c => c.row + ',' + c.col).sort().join('-');
                if (seenLink.has(pair)) errors.push(`阵型 ${f.name} 有重复连接`);
                seenLink.add(pair);
            }
        }
        return errors;
    }

    return {
        VERSION,
        KIND,
        DIRECTIONS,
        DIRECTION_KEYS,
        CELL_UNIT,
        CELL_ATTACK,
        CELL_EYE,
        createDoc,
        createFormation,
        addFormation,
        removeFormation,
        getFormation,
        cellState,
        toggleCell,
        setCells,
        setDirection,
        clearDirection,
        hasDirection,
        setFormationType,
        hasFormationType,
        findLink,
        addLink,
        removeLink,
        toggleLink,
        linkCells,
        pruneLinks,
        cellLabel,
        boundingBox,
        toAscii,
        toAsciiLayers,
        toAsciiFull,
        describe,
        serialize,
        deserialize,
        validate,
        normalizeCatalog,
        normalizeCells,
        sortCells,
        keyOf
    };
});
