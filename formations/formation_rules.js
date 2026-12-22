/**
 * formation_rules.js — 主游戏与 RTS 共用的阵型规则（唯一实现）
 *
 * 目标：阵型的**识别、方向、阵眼、攻击范围、攻击归属**只在这里实现一次；
 * 主游戏（formations/formation_registry.js）和 RTS（rts/engine.js）都调用它，
 * 不再各自维护一份“移植版”，避免两边规则再次分叉。
 *
 * 纯几何/规则层，不依赖 DOM、不依赖任何一方的管理器：
 * 调用方传入一个 adapter：
 *   width, height, units(), get(row,col), alive(u), type(u), player(u), row(u), col(u),
 *   dir(u) -> 'up'|'up-right'|...|null, height(u), isWater(row,col), isHexagram(u)
 * 返回 descriptors：
 *   { id, kind, player, memberIds, members, cells, direction, eye,
 *     attackMode: 'formation'|'unit'|'none',
 *     unitRangeMode: 'replace'|'disabled'|'none',
 *     rangeSwitch: { mode, ranges },  // 阵型对成员攻击范围的切换结果
 *     formationAttackRange,           // 阵型自身提供的攻击范围
 *     attackCells, formationAttackCells, unitAttackRanges,
 *     attackProfile }
 *
 * 浏览器里挂到 window.FormationRules；Node 里可 require。
 * RTS 的阵型逻辑（rts/units.js 的 RTS_FORMATIONS）只保留“编组/移动/性格”元数据，
 * 识别与攻击范围一律以本文件为准。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.FormationRules = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const DIRS = {
        up: { row: -1, col: 0 },
        'up-right': { row: -1, col: 1 },
        right: { row: 0, col: 1 },
        'down-right': { row: 1, col: 1 },
        down: { row: 1, col: 0 },
        'down-left': { row: 1, col: -1 },
        left: { row: 0, col: -1 },
        'up-left': { row: -1, col: -1 }
    };
    const DIR_KEYS = Object.keys(DIRS);

    /** 阵型优先级：具体阵型先占单位，长蛇这类通用阵型最后（与主游戏 check 顺序/RTS 优先级一致） */
    const PRIORITY = {
        knight_charge: 100,
        axe_wedge: 95,
        strong_civilian_wedge: 94,
        spearman_wedge: 90,
        spearman_wedge_diagonal: 89,
        thrower: 80,
        strongman_throw: 75,
        strongman_diagonal: 70,
        sword_traditional: 65,
        civilian_traditional: 60,
        swift_civilian_traditional: 60,
        strong_civilian_traditional: 60,
        mixed_traditional: 60,
        snake: 50
    };

    /** 每种阵型归属：formation=阵型攻击范围；unit=各成员各自的单位攻击范围；none=不攻击 */
    const OWNERSHIP = {
        knight_charge: 'unit',
        axe_wedge: 'unit',
        strong_civilian_wedge: 'formation',
        spearman_wedge: 'unit',
        spearman_wedge_diagonal: 'unit',
        thrower: 'formation',
        strongman_throw: 'formation',
        strongman_diagonal: 'unit',
        sword_traditional: 'formation',
        civilian_traditional: 'formation',
        swift_civilian_traditional: 'formation',
        strong_civilian_traditional: 'formation',
        mixed_traditional: 'formation',
        snake: 'none'
    };

    const KIND_META = {
        knight_charge: { label: '骑士矢型冲锋阵', unitTypes: ['knight', 'knight_apprentice'] },
        axe_wedge: { label: '战斧兵楔形阵', unitTypes: ['axe_warrior'] },
        strong_civilian_wedge: { label: '健壮民夫楔形阵', unitTypes: ['strong_civilian'] },
        spearman_wedge: { label: '长矛兵楔形阵（正交）', unitTypes: ['spearman'] },
        spearman_wedge_diagonal: { label: '长矛兵楔形阵（斜向）', unitTypes: ['spearman'] },
        thrower: { label: '投掷者方阵', unitTypes: ['thrower_civilian'] },
        strongman_throw: { label: '大力士投掷阵', unitTypes: ['strongman'] },
        strongman_diagonal: { label: '大力士斜向格斗阵', unitTypes: ['strongman'] },
        sword_traditional: { label: '剑兵传统阵', unitTypes: ['sword_warrior'] },
        civilian_traditional: { label: '民夫传统阵', unitTypes: ['civilian'] },
        swift_civilian_traditional: { label: '迅捷民夫传统阵', unitTypes: ['swift_civilian'] },
        strong_civilian_traditional: { label: '健壮民夫传统阵', unitTypes: ['strong_civilian'] },
        mixed_traditional: { label: '民夫/迅捷民夫混合传统阵', unitTypes: ['civilian', 'swift_civilian'] },
        snake: { label: '一字长蛇阵', unitTypes: [] }
    };

    function context(api) {
        const width = api.width || api.gridWidth || 0;
        const height = api.height || api.gridHeight || 0;
        const alive = api.alive || (u => !!(u && !u.isDead && !u.dead));
        const type = api.type || (u => u && u.type);
        const player = api.player || (u => u && u.player);
        const row = api.row || (u => u && u.row);
        const col = api.col || (u => u && u.col);
        const dir = api.dir || (u => (u && (u.direction || u.dir)) || '');
        const unitHeight = api.heightOf || (u => (u && (u.height || 0)) || 0);
        const get = api.get || (() => null);
        const isWater = api.isWater || (() => false);
        const isHexagram = api.isHexagram || (() => false);
        // 主游戏 opt-in 严格校验（矢型阵 2026-12-22 规则1）；RTS 等旧调用方不传 → 保持旧行为。
        const strictKnightArrow = api.strictKnightArrow === true;
        const arrowFirstMoveDir = api.arrowFirstMoveDir || (() => undefined);
        // 主游戏 opt-in：破甲锥手全连续线 >=2 成一字长蛇并重置攻击范围为两端外侧格。
        // RTS 等旧调用方不传该标志 → 仍保持旧长蛇规则（同玩家连续 3~5、无攻击范围）。
        const armorSnakeSpecial = !!api.armorSnakeSpecial;

        const ctx = {
            width, height,
            units: () => {
                // 多格单位可能在多个网格格里出现：成员/人数统计按唯一单位去重
                const seen = new Set();
                const list = (api.units ? api.units() : []).filter(alive);
                return list.filter(u => {
                    const key = u && u.id != null ? String(u.id) : u;
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            },
            get: (r, c) => (r >= 0 && r < height && c >= 0 && c < width ? get(r, c) : null),
            type, player, row, col, dir, heightOf: unitHeight, alive,
            isWater, isHexagram,
            armorSnakeSpecial,
            strictKnightArrow,
            arrowFirstMoveDir: u => arrowFirstMoveDir(u),
            inBounds: (r, c) => r >= 0 && r < height && c >= 0 && c < width,
            isDead: u => !alive(u),
            id: u => String(u.id != null ? u.id : `${type(u)}_${player(u)}_${row(u)}_${col(u)}`),
            posKey: u => `${row(u)},${col(u)}`,
            cellKey: (r, c) => `${r},${c}`,
            dirOffset: d => DIRS[d] || { row: 0, col: 1 },
            cell: (r, c) => ({ row: r, col: c })
        };
        return ctx;
    }

    function keyOf(kind, player, memberIds) {
        return `${kind}|${player}|${memberIds.slice().sort().join(',')}`;
    }

    function dirFromDelta(dr, dc) {
        if (dr < 0 && dc === 0) return 'up';
        if (dr < 0 && dc > 0) return 'up-right';
        if (dr === 0 && dc > 0) return 'right';
        if (dr > 0 && dc > 0) return 'down-right';
        if (dr > 0 && dc === 0) return 'down';
        if (dr > 0 && dc < 0) return 'down-left';
        if (dr === 0 && dc < 0) return 'left';
        if (dr < 0 && dc < 0) return 'up-left';
        return '';
    }

    function oppositeDir(d) {
        const off = DIRS[d];
        return off ? dirFromDelta(-off.row, -off.col) : '';
    }

    function samePlayer(ctx, units) {
        const p = ctx.player(units[0]);
        return units.every(u => ctx.player(u) === p);
    }

    /* ───────────────────────── 候选阵型构建 ───────────────────────── */

    // 多格单位（象兵/床弩）占据多个网格格：不能按格子重复计为一字长蛇成员
    function isMultiCellUnit(u) {
        return !!(u && (u.type === 'ballista' || u.type === 'elephant_warrior' ||
            (Array.isArray(u.occupiedCells) && u.occupiedCells.length > 1)));
    }

    function buildCandidates(ctx) {
        const out = [];
        const all = ctx.units();

        // 1) 骑士矢型：阵眼(空 4 邻) + 3 名骑士/学徒，方向 = 阵眼缺失侧的对面
        for (let er = 0; er < ctx.height; er++) {
            for (let ec = 0; ec < ctx.width; ec++) {
                if (ctx.get(er, ec) !== null) continue;   // 阵眼必须为空
                const neighbors = fourNeighbors(ctx, er, ec).map(p => ({
                    pos: p,
                    unit: ctx.get(p.row, p.col)
                }));
                if (neighbors.length !== 4) continue;
                const members = [];
                let missing = null;
                let ok = true;
                for (const n of neighbors) {
                    const u = n.unit;
                    if (u && (ctx.type(u) === 'knight' || ctx.type(u) === 'knight_apprentice') && !ctx.isDead(u)) {
                        members.push(u);
                    } else if (!missing) {
                        missing = n.pos;
                        if (u) { ok = false; break; }   // 缺位必须是空格
                    } else {
                        ok = false;
                        break;
                    }
                }
                if (!ok || members.length !== 3 || !missing) continue;
                if (!samePlayer(ctx, members)) continue;
                const formationDir = oppositeDir(dirFromDelta(missing.row - er, missing.col - ec));
                if (!formationDir) continue;
                // 主游戏 opt-in 严格校验（RTS 不启用）：只校验本回合首次移动方向（若已移动）
                // 必须等于阵型方向（后退/横移/斜移都不算），另与 isInReverseWedgeFormation 一致：
                // 成员所在格不能是水域。2026-12-22 澄清：不再校验成员当前 facing（任意朝向均生效）。
                // 目的：让注册表 / 回合开始 AP 快照与真正攻击门禁的成员资格一致。
                if (ctx.strictKnightArrow) {
                    if (members.some(u => {
                        const firstDir = ctx.arrowFirstMoveDir(u);
                        if (firstDir === undefined || firstDir === null) return false;
                        return normalizeDir(firstDir) !== formationDir;
                    })) continue;
                    if (members.some(u => ctx.isWater(ctx.row(u), ctx.col(u)))) continue;
                }
                out.push(makeCandidate(ctx, 'knight_charge', members, {
                    direction: formationDir,
                    eye: { row: er, col: ec }
                }));
            }
        }

        // 2) 战斧 / 健壮民夫楔形：阵眼制（阵眼必须为空，3 名同类型单位环列）
        for (let er = 0; er < ctx.height; er++) {
            for (let ec = 0; ec < ctx.width; ec++) {
                if (ctx.get(er, ec) !== null) continue;   // 阵眼必须严格为空
                const neighbors = fourNeighbors(ctx, er, ec).map(p => ({
                    pos: p,
                    unit: ctx.get(p.row, p.col)
                }));
                if (neighbors.length !== 4) continue;
                const units = neighbors.filter(n => n.unit && !ctx.isDead(n.unit)).map(n => n.unit);
                if (units.length !== 3) continue;
                const type0 = ctx.type(units[0]);
                if (type0 !== 'axe_warrior' && type0 !== 'strong_civilian') continue;
                if (!units.every(u => ctx.type(u) === type0) || !samePlayer(ctx, units)) continue;
                const missing = neighbors.find(n => !n.unit || n.unit === undefined);
                const missingPos = neighbors.find(n => !n.unit);
                if (!missingPos) continue;
                // 额外格守卫（主游戏 getExtraCellsForWedge）：阵眼后侧两对角不得有同种单位
                if (extraHasSameTypeForPlayer(ctx, er, ec, missingPos.pos, type0, ctx.player(units[0]))) continue;
                if (!sameHeight(ctx, units)) continue;
                if (units.some(u => ctx.isWater(ctx.row(u), ctx.col(u)))) continue;
                const kind = type0 === 'axe_warrior' ? 'axe_wedge' : 'strong_civilian_wedge';
                out.push(makeCandidate(ctx, kind, units, {
                    direction: dirFromDelta(missingPos.pos.row - er, missingPos.pos.col - ec),
                    eye: { row: er, col: ec },
                    missingSide: missingPos.pos
                }));
            }
        }

        // 3) 长矛兵楔形（正交 + 斜向）
        for (let r = 0; r < ctx.height - 1; r++) {
            for (let c = 0; c < ctx.width - 1; c++) {
                // 斜向：2×2 里 3 个长矛兵 + 1 个非长矛兵格（空/友方）
                const quad = [
                    { row: r, col: c }, { row: r, col: c + 1 },
                    { row: r + 1, col: c }, { row: r + 1, col: c + 1 }
                ].map(p => ({ ...p, u: ctx.get(p.row, p.col) }));
                const spears = quad.filter(q => q.u && ctx.type(q.u) === 'spearman' && !ctx.isDead(q.u));
                if (spears.length === 3 && samePlayer(ctx, spears.map(q => q.u))) {
                    const gap = quad.find(q => !q.u || ctx.type(q.u) !== 'spearman');
                    const gapOk = gap && (!gap.u ||
                        (ctx.player(gap.u) === ctx.player(spears[0].u) && !ctx.isDead(gap.u)));
                    if (gapOk && sameHeight(ctx, spears.map(q => q.u)) &&
                        !spears.some(q => ctx.isWater(q.row, q.col))) {
                        out.push(makeCandidate(ctx, 'spearman_wedge_diagonal', spears.map(q => q.u), {
                            direction: diagDirectionFromCorner(gap.row - r, gap.col - c),
                            eye: { row: gap.row, col: gap.col }
                        }));
                    }
                }
            }
        }
        // 正交：阵眼可空/可站友方；3 名长矛兵环列，缺口方向 = 阵型攻击方向
        for (let er = 0; er < ctx.height; er++) {
            for (let ec = 0; ec < ctx.width; ec++) {
                const eyeUnit = ctx.get(er, ec);
                if (eyeUnit && (ctx.isDead(eyeUnit) || ctx.player(eyeUnit) === undefined)) continue;
                if (eyeUnit && !ctx.alive(eyeUnit)) continue;
                const neighbors = fourNeighbors(ctx, er, ec).map(p => ({
                    pos: p,
                    unit: ctx.get(p.row, p.col)
                }));
                if (neighbors.length !== 4) continue;
                const spears = neighbors.filter(n => n.unit && ctx.type(n.unit) === 'spearman' && !ctx.isDead(n.unit));
                const missing = neighbors.filter(n => !n.unit || ctx.type(n.unit) !== 'spearman');
                if (spears.length !== 3 || missing.length !== 1) continue;
                if (!samePlayer(ctx, spears.map(n => n.unit))) continue;
                // 敌方/友方站在阵眼里，必须与成员同玩家（主游戏 canBeEmpty）
                if (eyeUnit && ctx.player(eyeUnit) !== ctx.player(spears[0].unit)) continue;
                if (!sameHeight(ctx, spears.map(n => n.unit))) continue;
                if (spears.some(n => ctx.isWater(n.pos.row, n.pos.col))) continue;
                const missingPos = missing[0].pos;
                if (extraHasSameTypeForPlayer(ctx, er, ec, missingPos, 'spearman', ctx.player(spears[0].unit))) continue;
                const direction = dirFromDelta(missingPos.row - er, missingPos.col - ec);
                if (!direction) continue;
                out.push(makeCandidate(ctx, 'spearman_wedge', spears.map(n => n.unit), {
                    direction,
                    eye: { row: er, col: ec }
                }));
            }
        }

        // 4) 投掷者方阵：3×2 或 2×3 中空环
        for (let r = 0; r < ctx.height - 2; r++) {
            for (let c = 0; c < ctx.width - 1; c++) {
                const cells = [
                    { row: r, col: c }, { row: r, col: c + 1 },
                    { row: r + 2, col: c }, { row: r + 2, col: c + 1 }
                ];
                const mids = [{ row: r + 1, col: c }, { row: r + 1, col: c + 1 }];
                const throwers = cells.map(p => ctx.get(p.row, p.col));
                if (throwers.every(u => u && ctx.type(u) === 'thrower_civilian') &&
                    mids.every(m => !ctx.get(m.row, m.col)) && samePlayer(ctx, throwers)) {
                    out.push(makeCandidate(ctx, 'thrower', throwers, {
                        direction: 'right',
                        targets: [{ row: r + 1, col: c }, { row: r + 1, col: c + 1 }]
                    }));
                }
            }
        }
        for (let r = 0; r < ctx.height - 1; r++) {
            for (let c = 0; c < ctx.width - 2; c++) {
                const cells = [
                    { row: r, col: c }, { row: r + 1, col: c },
                    { row: r, col: c + 2 }, { row: r + 1, col: c + 2 }
                ];
                const mids = [{ row: r, col: c + 1 }, { row: r + 1, col: c + 1 }];
                const throwers = cells.map(p => ctx.get(p.row, p.col));
                if (throwers.every(u => u && ctx.type(u) === 'thrower_civilian') &&
                    mids.every(m => !ctx.get(m.row, m.col)) && samePlayer(ctx, throwers)) {
                    out.push(makeCandidate(ctx, 'thrower', throwers, {
                        direction: 'down',
                        targets: [{ row: r, col: c + 1 }, { row: r + 1, col: c + 1 }]
                    }));
                }
            }
        }

        // 5) 大力士投掷：两人夹一格
        for (const unit of all) {
            if (ctx.type(unit) !== 'strongman') continue;
            for (const axis of [[0, 1], [1, 0]]) {
                const p2 = { row: ctx.row(unit) + axis[0] * 2, col: ctx.col(unit) + axis[1] * 2 };
                const partner = ctx.get(p2.row, p2.col);
                const mid = ctx.get(ctx.row(unit) + axis[0], ctx.col(unit) + axis[1]);
                if (partner && ctx.type(partner) === 'strongman' && ctx.player(partner) === ctx.player(unit) && !mid) {
                    out.push(makeCandidate(ctx, 'strongman_throw', [unit, partner], {
                        direction: axis[0] ? 'down' : 'right',
                        eye: { row: ctx.row(unit) + axis[0], col: ctx.col(unit) + axis[1] }
                    }));
                }
            }
        }

        // 6) 大力士斜向格斗：斜向相邻
        for (const unit of all) {
            if (ctx.type(unit) !== 'strongman') continue;
            for (const d of ['up-left', 'up-right', 'down-left', 'down-right']) {
                const off = DIRS[d];
                const partner = ctx.get(ctx.row(unit) + off.row, ctx.col(unit) + off.col);
                if (partner && ctx.type(partner) === 'strongman' && ctx.player(partner) === ctx.player(unit)) {
                    out.push(makeCandidate(ctx, 'strongman_diagonal', [unit, partner], {
                        direction: d
                    }));
                }
            }
        }

        // 7) 剑兵传统阵：2×2 内对角两名剑兵
        for (let r = 0; r < ctx.height - 1; r++) {
            for (let c = 0; c < ctx.width - 1; c++) {
                const quad = quadCells(r, c);
                // 按玩家分组：2×2 内若有敌方剑兵/其他单位（如站在攻击格上）不应把己方两名对角剑兵踢出候选阵型
                const byPlayer = new Map();
                for (const p of quad) {
                    const u = ctx.get(p.row, p.col);
                    if (!u || ctx.isDead(u) || ctx.type(u) !== 'sword_warrior') continue;
                    const pl = ctx.player(u);
                    if (!byPlayer.has(pl)) byPlayer.set(pl, []);
                    byPlayer.get(pl).push(u);
                }
                for (const swords of byPlayer.values()) {
                    if (swords.length !== 2) continue;
                    const a = swords[0], b = swords[1];
                    if (ctx.row(a) === ctx.row(b) || ctx.col(a) === ctx.col(b)) continue;
                    out.push(makeCandidate(ctx, 'sword_traditional', [a, b], {
                        direction: dirFromDelta(ctx.row(b) - ctx.row(a), ctx.col(b) - ctx.col(a))
                    }));
                }
            }
        }

        // 8) 民夫传统阵：2×2 内对角两名同类型（或民夫+迅捷混合）
        for (let r = 0; r < ctx.height - 1; r++) {
            for (let c = 0; c < ctx.width - 1; c++) {
                const quad = quadCells(r, c);
                // 按玩家分组：敌方单位（甚至敌方民夫）站在 2×2 攻击格内时，不应破坏己方对角民夫的候选阵型
                const byPlayer = new Map();
                for (const p of quad) {
                    const u = ctx.get(p.row, p.col);
                    if (!u || ctx.isDead(u) || !['civilian', 'swift_civilian', 'strong_civilian'].includes(ctx.type(u))) continue;
                    const pl = ctx.player(u);
                    if (!byPlayer.has(pl)) byPlayer.set(pl, []);
                    byPlayer.get(pl).push(u);
                }
                for (const civs of byPlayer.values()) {
                    if (civs.length !== 2) continue;
                    const a = civs[0], b = civs[1];
                    if (ctx.row(a) === ctx.row(b) || ctx.col(a) === ctx.col(b)) continue;
                    const ta = ctx.type(a), tb = ctx.type(b);
                    if (ta !== tb && !(new Set([ta, tb]).size === 2 && !ta.includes('strong') && !tb.includes('strong'))) continue;
                    const kinds = [ta, tb].sort();
                    const kind = kinds[0] === kinds[1]
                        ? (kinds[0] === 'civilian' ? 'civilian_traditional'
                            : kinds[0] === 'swift_civilian' ? 'swift_civilian_traditional'
                                : 'strong_civilian_traditional')
                        : 'mixed_traditional';
                    out.push(makeCandidate(ctx, kind, [a, b], { direction: '' }));
                }
            }
        }

        // 9) 一字长蛇（旧通用）：横向/纵向连续 3~5 名同玩家单位（同高度、非水）。
        //    主游戏 opt-in 且整段全为破甲锥手时，由下方 9b) 的破甲锥长蛇候选代表（同成员不重复出候选）。
        const seenLine = new Set();
        for (const unit of all) {
            const u = unit;
            if (isMultiCellUnit(u)) continue;
            // 横向从最左开始
            let left = ctx.col(u);
            while (left > 0) {
                const p = ctx.get(ctx.row(u), left - 1);
                if (p && ctx.player(p) === ctx.player(u) && !ctx.isDead(p) && !isMultiCellUnit(p) && !ctx.isWater(ctx.row(u), left - 1)) left--;
                else break;
            }
            const hKey = `h:${left},${ctx.row(u)}`;
            if (!seenLine.has(hKey)) {
                const line = [];
                let c = left;
                while (c < ctx.width) {
                    const p = ctx.get(ctx.row(u), c);
                    if (p && ctx.player(p) === ctx.player(u) && !ctx.isDead(p) && !isMultiCellUnit(p)) { line.push(p); c++; } else break;
                }
                const allArmor = ctx.armorSnakeSpecial && line.length > 0 && line.every(p => ctx.type(p) === 'armor_destroyer');
                if (line.length >= 3 && line.length <= 5 && !allArmor && sameHeight(ctx, line)) {
                    seenLine.add(hKey);
                    out.push(makeCandidate(ctx, 'snake', line, { direction: 'horizontal' }));
                }
            }
            // 纵向
            let top = ctx.row(u);
            while (top > 0) {
                const p = ctx.get(top - 1, ctx.col(u));
                if (p && ctx.player(p) === ctx.player(u) && !ctx.isDead(p) && !isMultiCellUnit(p) && !ctx.isWater(top - 1, ctx.col(u))) top--;
                else break;
            }
            const vKey = `v:${ctx.col(u)},${top}`;
            if (!seenLine.has(vKey)) {
                const line = [];
                let r = top;
                while (r < ctx.height) {
                    const p = ctx.get(r, ctx.col(u));
                    if (p && ctx.player(p) === ctx.player(u) && !ctx.isDead(p) && !isMultiCellUnit(p)) { line.push(p); r++; } else break;
                }
                const allArmor = ctx.armorSnakeSpecial && line.length > 0 && line.every(p => ctx.type(p) === 'armor_destroyer');
                if (line.length >= 3 && line.length <= 5 && !allArmor && sameHeight(ctx, line)) {
                    seenLine.add(vKey);
                    out.push(makeCandidate(ctx, 'snake', line, { direction: 'vertical' }));
                }
            }
        }

        // 9b) 破甲锥特殊一字长蛇（主游戏 opt-in）：只沿同玩家 armor_destroyer 的连续段走，
        //     遇非 armor_destroyer、其他玩家或空格立即断开；段长 >=2 即成一字长蛇（不限旧 3~5 上限）。
        //     独立于 9) 通用长蛇：混合线可同时存在旧通用蛇（3~5 人）与破甲锥段蛇，
        //     例如 [弓, 破甲锥, 破甲锥] → 通用 3 人蛇 (none) + 2 人破甲锥蛇 (unit，两端端格)。
        if (ctx.armorSnakeSpecial) {
            const seenArmorLine = new Set();
            const isArmor = (p, player) => p && !ctx.isDead(p) && ctx.player(p) === player && ctx.type(p) === 'armor_destroyer';
            for (const unit of all) {
                if (ctx.type(unit) !== 'armor_destroyer') continue;
                const player = ctx.player(unit);
                // 横向 armor 段：只从该段最左端生成一次
                let left = ctx.col(unit);
                while (left > 0 && isArmor(ctx.get(ctx.row(unit), left - 1), player)) left--;
                const hKey = `h:${ctx.row(unit)},${left}`;
                if (!seenArmorLine.has(hKey)) {
                    const line = [];
                    let c = left;
                    while (c < ctx.width && isArmor(ctx.get(ctx.row(unit), c), player)) { line.push(ctx.get(ctx.row(unit), c)); c++; }
                    if (line.length >= 2 && sameHeight(ctx, line) && !line.some(p => ctx.isWater(ctx.row(p), ctx.col(p)))) {
                        seenArmorLine.add(hKey);
                        out.push(makeCandidate(ctx, 'snake', line, { direction: 'horizontal', armorSnake: true, attackMode: 'unit' }));
                    }
                }
                // 纵向 armor 段：只从该段最上端生成一次
                let top = ctx.row(unit);
                while (top > 0 && isArmor(ctx.get(top - 1, ctx.col(unit)), player)) top--;
                const vKey = `v:${ctx.col(unit)},${top}`;
                if (!seenArmorLine.has(vKey)) {
                    const line = [];
                    let r = top;
                    while (r < ctx.height && isArmor(ctx.get(r, ctx.col(unit)), player)) { line.push(ctx.get(r, ctx.col(unit))); r++; }
                    if (line.length >= 2 && sameHeight(ctx, line) && !line.some(p => ctx.isWater(ctx.row(p), ctx.col(p)))) {
                        seenArmorLine.add(vKey);
                        out.push(makeCandidate(ctx, 'snake', line, { direction: 'vertical', armorSnake: true, attackMode: 'unit' }));
                    }
                }
            }
        }

        return out;
    }

    /* ───────────────────────── 候选辅助 ───────────────────────── */

        /** 同一个阵眼里是否有同类型单位（不需要 player 参数：调用方已保证同 player） */
    function extraHasSameTypeForPlayer(ctx, er, ec, missingPos, type, player) {
        const dir = dirFromDelta(missingPos.row - er, missingPos.col - ec);
        const off = DIRS[dir];
        if (!off) return false;
        const lv = { row: off.col, col: -off.row };
        const cells = [
            { row: er + lv.row - off.row, col: ec + lv.col - off.col },
            { row: er - lv.row - off.row, col: ec - lv.col - off.col }
        ];
        return cells.some(c => {
            const u = ctx.get(c.row, c.col);
            return u && !ctx.isDead(u) && ctx.type(u) === type && ctx.player(u) === player;
        });
    }

    function quadCells(r, c) {
        return [
            { row: r, col: c }, { row: r, col: c + 1 },
            { row: r + 1, col: c }, { row: r + 1, col: c + 1 }
        ];
    }

    function fourNeighbors(ctx, r, c) {
        return [
            { row: r - 1, col: c }, { row: r + 1, col: c },
            { row: r, col: c - 1 }, { row: r, col: c + 1 }
        ].filter(p => ctx.inBounds(p.row, p.col));
    }

    /** 找到某个单位可以围绕的“空阵眼”（上下左右任一空格的 4 邻） */
    function findEmptyEye(ctx, unit) {
        for (const d of ['up', 'down', 'left', 'right']) {
            const off = DIRS[d];
            const r = ctx.row(unit) + off.row, c = ctx.col(unit) + off.col;
            if (!ctx.inBounds(r, c)) continue;
            if (ctx.get(r, c) !== null) continue;
            return { row: r, col: c };
        }
        return null;
    }

    function missingSide(ctx, eye) {
        for (const d of ['up', 'down', 'left', 'right']) {
            const off = DIRS[d];
            const r = eye.row + off.row, c = eye.col + off.col;
            if (!ctx.inBounds(r, c)) continue;
            if (!ctx.get(r, c)) return { row: r, col: c };
        }
        return null;
    }

    function wedgeMembers(ctx, eye, type) {
        const out = [];
        for (const d of ['up', 'down', 'left', 'right']) {
            const off = DIRS[d];
            const u = ctx.get(eye.row + off.row, eye.col + off.col);
            if (u && ctx.type(u) === type) out.push(u);
        }
        return out;
    }

    function sameHeight(ctx, units) {
        const h0 = ctx.heightOf(units[0]);
        return units.every(u => ctx.heightOf(u) === h0);
    }

    function diagDirectionFromCorner(dr, dc) {
        // dr/dc 为缺角在 2x2 内的行列偏移(0|1)：左上/右上/左下/右下
        if (dr === 0 && dc === 0) return 'up-left';
        if (dr === 0 && dc === 1) return 'up-right';
        if (dr === 1 && dc === 0) return 'down-left';
        return 'down-right';
    }

    function normalizeDir(d) {
        if (!d) return '';
        if (DIRS[d]) return d;
        return DIRS[{
            '上': 'up', '下': 'down', '左': 'left', '右': 'right',
            '左上': 'up-left', '右上': 'up-right', '左下': 'down-left', '右下': 'down-right'
        }[d]] ? ({
            '上': 'up', '下': 'down', '左': 'left', '右': 'right',
            '左上': 'up-left', '右上': 'up-right', '左下': 'down-left', '右下': 'down-right'
        }[d]) : '';
    }

    /** 构建候选（攻击范围/归属在最终分配后统一算，避免重复单位） */
    function makeCandidate(ctx, kind, members, extra) {
        const ids = members.map(u => ctx.id(u));
        const armorSnake = !!(extra && extra.armorSnake);
        const candidate = {
            id: keyOf(kind, ctx.player(members[0]), ids),
            kind,
            player: ctx.player(members[0]),
            memberIds: ids.slice().sort(),
            members,
            cells: members.map(u => ({ row: ctx.row(u), col: ctx.col(u) })),
            direction: (extra && extra.direction) || '',
            eye: (extra && extra.eye) || null,
            missingSide: (extra && extra.missingSide) || null,
            targets: (extra && extra.targets) || null,
            priority: PRIORITY[kind] || 0,
            attackMode: (extra && extra.attackMode) || OWNERSHIP[kind] || 'none',
            // 阵型对成员攻击范围的处理：
            //  replace  = 用阵型给出的每成员格替换该单位原本的攻击范围（长矛楔形等）
            //  disabled = 单位自身不能攻击，只能使用阵型攻击范围（剑兵传统阵等）
            //  none     = 不攻击
            unitRangeMode: 'none',
            attackCells: [],
            formationAttackCells: [],
            unitAttackRanges: {},
            // 统一给 UI/管理器看的两个能力：切换后的成员攻击范围 + 阵型攻击范围
            rangeSwitch: null,
            formationAttackRange: []
        };
        if (armorSnake) {
            candidate.armorSnake = true;
            // 端点来源标注（文档 links）：最外端成员 → 该端外侧攻击格。
            // 2026-12-22 澄清：攻击范围是单独的——只有首尾两名成员各自拥有本端外侧格，
            // 中间成员没有攻击范围；links 同时说明端格归属哪名端点成员。
            candidate.links = buildArmorSnakeLinks(ctx, members, candidate.direction === 'horizontal');
        }
        return candidate;
    }

    /** 破甲锥一字长蛇的端格连线：左/上端成员→外侧格，右/下端成员→外侧格（越界端忽略） */
    function buildArmorSnakeLinks(ctx, members, horizontal) {
        if (!members || members.length < 2) return [];
        const sorted = members.slice().sort((a, b) => horizontal
            ? ctx.col(a) - ctx.col(b) || ctx.row(a) - ctx.row(b)
            : ctx.row(a) - ctx.row(b) || ctx.col(a) - ctx.col(b));
        const first = sorted[0];
        const last = sorted[sorted.length - 1];
        const pairs = horizontal
            ? [
                { from: first, to: { row: ctx.row(first), col: ctx.col(first) - 1 } },
                { from: last, to: { row: ctx.row(last), col: ctx.col(last) + 1 } }
            ]
            : [
                { from: first, to: { row: ctx.row(first) - 1, col: ctx.col(first) } },
                { from: last, to: { row: ctx.row(last) + 1, col: ctx.col(last) } }
            ];
        const links = [];
        for (const pair of pairs) {
            if (!ctx.inBounds(pair.to.row, pair.to.col)) continue;
            links.push({
                from: { row: ctx.row(pair.from), col: ctx.col(pair.from) },
                to: { row: pair.to.row, col: pair.to.col },
                fromKind: 'unit',
                toKind: 'attack'
            });
        }
        return links;
    }

    /* ───────────────────────── 攻击范围 ───────────────────────── */

    function computeAttackProfile(ctx, f) {
        if (f.attackMode === 'none') {
            f.unitRangeMode = 'none';
            f.rangeSwitch = { mode: 'none', ranges: {} };
            f.formationAttackRange = [];
            return;
        }
        // 阵型攻击：单位自身不能攻击，攻击范围由阵型提供
        // 单位攻击：阵型切换每个成员的攻击范围（替换默认范围）
        f.unitRangeMode = f.attackMode === 'formation' ? 'disabled' : 'replace';
        computeAttackProfileInner(ctx, f);
        f.rangeSwitch = { mode: f.unitRangeMode, ranges: f.unitAttackRanges };
        f.formationAttackRange = f.formationAttackCells.slice();
    }

    function computeAttackProfileInner(ctx, f) {
        const mode = f.attackMode;
        if (mode === 'none') return;
        const dir = DIRS[f.direction] || DIRS.right;
        const members = f.members;

        if (f.kind === 'snake' && f.armorSnake) {
            // 破甲锥一字长蛇：无视每名成员自身方向；只有首尾两名成员各有攻击范围
            // （横向：最左成员→左侧外格、最右成员→右侧外格；纵向同理），中间成员 = []。
            // 十字交叉/共用多条长蛇时，各候选分别给出自己分配给成员的端格，由注册表/管理器取并集。
            const horizontal = f.direction === 'horizontal';
            f.unitAttackRanges = {};
            for (const u of members) f.unitAttackRanges[ctx.id(u)] = [];
            const sorted = members.slice().sort((a, b) => horizontal
                ? ctx.col(a) - ctx.col(b) || ctx.row(a) - ctx.row(b)
                : ctx.row(a) - ctx.row(b) || ctx.col(a) - ctx.col(b));
            if (sorted.length >= 2) {
                const first = sorted[0];
                const last = sorted[sorted.length - 1];
                const firstCell = horizontal
                    ? { row: ctx.row(first), col: ctx.col(first) - 1 }
                    : { row: ctx.row(first) - 1, col: ctx.col(first) };
                const lastCell = horizontal
                    ? { row: ctx.row(last), col: ctx.col(last) + 1 }
                    : { row: ctx.row(last) + 1, col: ctx.col(last) };
                if (ctx.inBounds(firstCell.row, firstCell.col)) {
                    f.unitAttackRanges[ctx.id(first)] = [{ row: firstCell.row, col: firstCell.col }];
                }
                if (ctx.inBounds(lastCell.row, lastCell.col)) {
                    f.unitAttackRanges[ctx.id(last)] = [{ row: lastCell.row, col: lastCell.col }];
                }
            }
            f.attackCells = unionRanges(f.unitAttackRanges);
            return;
        }

        if (f.kind === 'spearman_wedge' || f.kind === 'spearman_wedge_diagonal') {
            const distances = f.kind === 'spearman_wedge_diagonal' ? [2, 3] : [3, 4];
            f.unitAttackRanges = {};
            for (const u of members) {
                const cells = [];
                for (const distance of distances) {
                    const cell = { row: ctx.row(u) + dir.row * distance, col: ctx.col(u) + dir.col * distance };
                    if (ctx.inBounds(cell.row, cell.col)) cells.push(cell);
                }
                f.unitAttackRanges[ctx.id(u)] = cells;
            }
            f.attackCells = unionRanges(f.unitAttackRanges);
            return;
        }

        if (f.kind === 'axe_wedge') {
            f.unitAttackRanges = {};
            for (const u of members) {
                const cells = [];
                for (const distance of [1, 2]) {
                    const cell = { row: ctx.row(u) + dir.row * distance, col: ctx.col(u) + dir.col * distance };
                    if (ctx.inBounds(cell.row, cell.col)) cells.push(cell);
                }
                f.unitAttackRanges[ctx.id(u)] = cells;
            }
            f.attackCells = unionRanges(f.unitAttackRanges);
            return;
        }

        if (f.kind === 'strong_civilian_wedge') {
            const cells = [];
            if (f.eye) cells.push({ row: f.eye.row, col: f.eye.col });
            if (f.missingSide) cells.push({ row: f.missingSide.row, col: f.missingSide.col });
            f.formationAttackCells = cells.filter(c => ctx.inBounds(c.row, c.col));
            f.attackCells = f.formationAttackCells.slice();
            return;
        }

        if (f.kind === 'knight_charge') {
            f.unitAttackRanges = {};
            for (const u of members) {
                const cells = [];
                // 主游戏（strict）：攻击方向一律按阵型方向，与成员自身 facing 无关（2026-12-22 澄清）；
                // RTS 等未 opt-in 的旧调用方保持旧行为：按成员自身朝向。
                const unitDir = ctx.strictKnightArrow
                    ? (f.direction || 'right')
                    : (normalizeDir(ctx.dir(u)) || f.direction);
                const off = DIRS[unitDir] || DIRS.right;
                const side = { row: off.col, col: -off.row };
                for (let i = 1; i <= 3; i++) {
                    const front = { row: ctx.row(u) + off.row * i, col: ctx.col(u) + off.col * i };
                    if (ctx.inBounds(front.row, front.col)) cells.push(front);
                    if (i === 1) {
                        const l = { row: front.row + side.row, col: front.col + side.col };
                        const r = { row: front.row - side.row, col: front.col - side.col };
                        if (ctx.inBounds(l.row, l.col)) cells.push(l);
                        if (ctx.inBounds(r.row, r.col)) cells.push(r);
                    }
                }
                f.unitAttackRanges[ctx.id(u)] = cells;
            }
            f.attackCells = unionRanges(f.unitAttackRanges);
            return;
        }

        if (f.kind === 'strongman_diagonal') {
            f.unitAttackRanges = {};
            for (const u of members) {
                const unitDir = DIRS[normalizeDir(ctx.dir(u))] || DIRS.right;
                const cell = { row: ctx.row(u) + unitDir.row * 2, col: ctx.col(u) + unitDir.col * 2 };
                f.unitAttackRanges[ctx.id(u)] = ctx.inBounds(cell.row, cell.col) ? [cell] : [];
            }
            f.attackCells = unionRanges(f.unitAttackRanges);
            return;
        }

        if (f.kind === 'strongman_throw') {
            const eye = f.eye || { row: Math.round((ctx.row(members[0]) + ctx.row(members[1])) / 2), col: Math.round((ctx.col(members[0]) + ctx.col(members[1])) / 2) };
            const horizontal = ctx.row(members[0]) === ctx.row(members[1]);
            const cells = horizontal
                ? [{ row: eye.row - 1, col: eye.col }, { row: eye.row + 1, col: eye.col }]
                : [{ row: eye.row, col: eye.col - 1 }, { row: eye.row, col: eye.col + 1 }];
            f.eye = eye;
            f.formationAttackCells = cells.filter(c => ctx.inBounds(c.row, c.col));
            f.attackCells = f.formationAttackCells.slice();
            return;
        }

        if (f.kind === 'thrower') {
            const cells = [];
            const targets = f.targets && f.targets.length ? f.targets
                : [{ row: Math.round((ctx.row(members[0]) + ctx.row(members[3])) / 2), col: Math.round((ctx.col(members[0]) + ctx.col(members[3])) / 2) }];
            const horizontal = f.direction === 'right' || f.direction === 'left';
            for (const target of targets) {
                for (let i = 1; i <= 8; i++) {
                    if (horizontal) {
                        for (const dc of [-i, i]) {
                            const c = target.col + dc;
                            if (c >= 0 && c < ctx.width) cells.push({ row: target.row, col: c });
                        }
                    } else {
                        for (const dr of [-i, i]) {
                            const r = target.row + dr;
                            if (r >= 0 && r < ctx.height) cells.push({ row: r, col: target.col });
                        }
                    }
                }
            }
            f.formationAttackCells = dedupeCells(cells.filter(c => ctx.inBounds(c.row, c.col)));
            f.attackCells = f.formationAttackCells.slice();
            return;
        }

        if (f.kind === 'sword_traditional') {
            const a = members[0], b = members[1];
            const r1 = ctx.row(a), c1 = ctx.col(a), r2 = ctx.row(b), c2 = ctx.col(b);
            let bases = [];
            if (r2 === r1 - 1 && c2 === c1 + 1) {
                bases = [{ base: a, d1: 'right', d2: 'down' }, { base: b, d1: 'left', d2: 'up' }];
            } else if (r2 === r1 + 1 && c2 === c1 - 1) {
                bases = [{ base: a, d1: 'left', d2: 'up' }, { base: b, d1: 'right', d2: 'down' }];
            } else if (r2 === r1 - 1 && c2 === c1 - 1) {
                bases = [{ base: a, d1: 'left', d2: 'down' }, { base: b, d1: 'right', d2: 'up' }];
            } else if (r2 === r1 + 1 && c2 === c1 + 1) {
                bases = [{ base: a, d1: 'right', d2: 'up' }, { base: b, d1: 'left', d2: 'down' }];
            }
            const cells = [];
            for (const entry of bases) {
                const o1 = DIRS[entry.d1], o2 = DIRS[entry.d2];
                const br = ctx.row(entry.base) + o1.row, bc = ctx.col(entry.base) + o1.col;
                for (let d1 = 0; d1 <= 1; d1++) {
                    for (let d2 = 0; d2 <= 1; d2++) {
                        const cell = { row: br + o1.row * d1 + o2.row * d2, col: bc + o1.col * d1 + o2.col * d2 };
                        if (ctx.inBounds(cell.row, cell.col)) cells.push(cell);
                    }
                }
            }
            f.formationAttackCells = dedupeCells(cells);
            f.attackCells = f.formationAttackCells.slice();
            return;
        }

        if (f.kind.endsWith('_traditional')) {
            const a = members[0], b = members[1];
            const cells = [];
            for (const cell of quadCells(Math.min(ctx.row(a), ctx.row(b)), Math.min(ctx.col(a), ctx.col(b)))) {
                if ((cell.row === ctx.row(a) && cell.col === ctx.col(a)) || (cell.row === ctx.row(b) && cell.col === ctx.col(b))) continue;
                if (ctx.inBounds(cell.row, cell.col)) cells.push(cell);
            }
            f.formationAttackCells = dedupeCells(cells);
            f.attackCells = f.formationAttackCells.slice();
        }
    }

    function unionRanges(ranges) {
        const seen = new Set();
        const out = [];
        for (const cells of Object.values(ranges || {})) {
            for (const cell of cells) {
                const key = cell.row + ',' + cell.col;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push({ row: cell.row, col: cell.col });
            }
        }
        return out;
    }

    function dedupeCells(cells) {
        const seen = new Set();
        const out = [];
        for (const cell of cells || []) {
            const key = cell.row + ',' + cell.col;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ row: cell.row, col: cell.col });
        }
        return out;
    }

    function isDead(ctx, u) {
        return !ctx.alive(u);
    }

    /* ───────────────────────── 主入口 ───────────────────────── */

    /** 收集当前棋盘上所有合法候选阵型（未做单位独占分配），按优先级/ID 稳定排序；同 ID 去重。 */
    function collectCandidates(api) {
        const ctx = context(api);
        const seen = new Set();
        const candidates = [];
        for (const c of buildCandidates(ctx)
            .filter(c => c && c.members && c.members.length && samePlayer(ctx, c.members))
            .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))) {
            if (seen.has(c.id)) continue;
            seen.add(c.id);
            computeAttackProfile(ctx, c);
            candidates.push(c);
        }
        candidates.sort((a, b) => (a.player - b.player) || (PRIORITY[b.kind] - PRIORITY[a.kind]) || a.id.localeCompare(b.id));
        return candidates;
    }

    /**
     * 候选阵型模式（主游戏阵型注册表使用）：
     * 一个单位可以同时属于多个不同方向/不同成员的候选阵型，所有候选阵型都有效；
     * 单位可拥有来自各候选阵型的多种攻击范围（叠加由调用方处理）。
     */
    function detectAllCandidates(api) {
        return collectCandidates(api);
    }

    /**
     * 独占模式（RTS / 旧调用方兼容）：
     * 每个单位只会分到优先级最高的一个阵型（避免同一单位被多个阵型重复计算）。
     */
    function detectAll(api) {
        const candidates = collectCandidates(api);
        const assigned = new Set();
        const formations = [];
        for (const candidate of candidates) {
            const ids = candidate.memberIds;
            if (ids.some(id => assigned.has(id))) continue;
            for (const id of ids) assigned.add(id);
            formations.push(candidate);
        }
        return formations;
    }

    /** 供引擎/UI 查规则元数据 */
    function getKindMeta(kind) {
        return KIND_META[kind] ? { ...KIND_META[kind], kind, priority: PRIORITY[kind] || 0, ownership: OWNERSHIP[kind] || 'none' } : null;
    }

    return {
        DIRS,
        DIR_KEYS,
        PRIORITY,
        OWNERSHIP,
        KIND_META,
        KEY: 'warpiece-formation-rules',
        VERSION: 1,
        detectAll,
        detectAllCandidates,
        getKindMeta,
        dirFromDelta,
        oppositeDir,
        normalizeDir,
        makeId: keyOf
    };
});
