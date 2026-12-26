/**
 * engine_coverage_test.js — 权威引擎「兵种攻击覆盖」体检
 *
 * 目的：把 19 个兵种逐个放进同一套布阵对局里，让服务端执行一次攻击，
 * 输出「服务端能否完整判定该兵种攻击」的覆盖矩阵。
 * 主动攻击、治疗与明确禁止的动作分别校验。意外失败返回非零退出码。
 *
 * 用法：node tests/engine_coverage_test.js
 */
'use strict';

const { skipPrep } = require('./_prep_helpers');
const { AuthoritativeMatch, CONTEXT_UNITS } = require('../server/engine/match');
const { globalValue } = require('../server/engine/sandbox');

const UNIT_TYPES = [
    'civilian', 'strong_civilian', 'swift_civilian', 'thrower_civilian',
    'axe_warrior', 'armor_destroyer', 'sword_warrior', 'spearman', 'strongman',
    'shield_bearer', 'archer', 'crossbowman', 'cavalry', 'knight',
    'knight_apprentice', 'mage', 'healer', 'ballista', 'elephant_warrior'
];

/** 需要先进入装填/特殊状态的兵种（服务端只跑规则，不做 UI 装填） */
const NEEDS_PREP = {
    crossbowman: '需先装填（弩手两段式）',
    ballista: '需先装填（床弩三段式）',
    spearman: '需先结楔形阵',
    strongman: '需先结投掷阵'
};

/** 用兵种自己的范围/目标 API 挑一个「确实能打到」的格子，再把靶子摆过去 */
function pickLegalTargetCell(g, attacker, managerName, victim) {
    const mgr = managerName ? g[managerName] : null;
    const home = { row: victim.row, col: victim.col };
    const candidates = [];
    for (let dr = -3; dr <= 3; dr++) {
        for (let dc = -3; dc <= 3; dc++) {
            if (dr === 0 && dc === 0) continue;
            const row = attacker.row + dr;
            const col = attacker.col + dc;
            if (row < 0 || row >= g.gridSizeY || col < 0 || col >= g.gridSizeX) continue;
            if (g.grid[row][col]) continue;
            candidates.push({ row, col });
        }
    }
    const matches = (row, col) => {
        if (!mgr) return false;
        if (typeof mgr.getAttackTargets === 'function') {
            const list = mgr.getAttackTargets(attacker) || [];
            if (list.some(t => t.row === row && t.col === col)) return true;
        }
        // 各兵种的范围接口名字不一样（障碍/骑兵/床弩），逐个试
        const rangeFns = ['getAttackRange', 'getMeleeAttackRange', 'getArcherAttackRange', 'getBallistaAttackTargets'];
        for (const fn of rangeFns) {
            if (typeof mgr[fn] !== 'function') continue;
            let list = [];
            try { list = mgr[fn](attacker) || []; } catch { list = []; }
            if (list.some(t => t.row === row && t.col === col)) return true;
        }
        return false;
    };
    for (const cell of candidates) {
        g.grid[victim.row][victim.col] = null;
        victim.row = cell.row;
        victim.col = cell.col;
        g.grid[cell.row][cell.col] = victim;
        if (matches(cell.row, cell.col)) return cell;
    }
    // 都不行：还原
    g.grid[victim.row][victim.col] = null;
    victim.row = home.row;
    victim.col = home.col;
    g.grid[home.row][home.col] = victim;
    return null;
}

/** 这些兵种被拒是规则使然（需要阵型/装填），不是服务端缺口 */
const CONDITIONAL = {
    spearman: '未结楔形阵不能攻击',
    strongman: '未结投掷阵不能攻击',
    ballista: '未完成三段装填不能发射',
    knight: '仅随移动攻击',
    knight_apprentice: '仅随移动攻击'
};

async function probe(type) {
    const dep = new AuthoritativeMatch({ mapName: '完全平原.json', mode: 'deployment' });
    const g = dep.game;

    try {
        const placed = await dep.applyIntent(1, { type: 'prepPlace', row: 14, col: 6, unitType: type, direction: 'right' });
        if (!placed.ok) return { type, ok: false, reason: `无法放置: ${placed.code}` };
        if (type === 'sword_warrior') {
            // 剑兵要成对（2x2 对角）才有攻击权，补一个同伴
            await dep.applyIntent(1, { type: 'prepPlace', row: 13, col: 7, unitType: 'sword_warrior' });
        }
        if (type === 'thrower_civilian') {
            for (const [row,col] of [[14,7],[16,6],[16,7]]) {
                if (!(await dep.applyIntent(1, {type:'prepPlace',row,col,unitType:type})).ok) throw new Error('投掷者组阵失败');
            }
        }
        const ally = type === 'healer' && await dep.applyIntent(1, { type:'prepPlace',row:14,col:7,unitType:'civilian' });
        if (!(await skipPrep(dep, 1)).ok) throw new Error('P1 未能结束准备');
        const victim = await dep.applyIntent(2, { type: 'prepPlace', row: 14, col: 30, unitType: 'civilian' });
        if (!victim.ok) return { type, ok: false, reason: `目标放置失败: ${victim.code}` };
        if (!(await skipPrep(dep, 2)).ok) throw new Error('P2 未能结束准备');

        const attacker = dep.unitById(placed.accepted.pieceId);
        const target = dep.unitById((ally || victim).accepted.pieceId);
        if (!attacker || !target) return { type, ok: false, reason: '放子后找不到单位' };

        const managerName = (globalValue(dep.sandbox, 'UNIT_TYPE_TO_MANAGER') || {})[type];
        let cell = null;

        // 剑兵：攻击格来自「成对阵型」的 getAttackPositions(group)，得先把靶子摆到那里
        if (type === 'healer') {
            target.health = 1;
        } else if (type === 'thrower_civilian' || type === 'cavalry') {
            g.grid[target.row][target.col] = null;
            target.row = type === 'cavalry' ? 14 : 15;
            target.col = type === 'cavalry' ? 7 : 10;
            g.grid[target.row][target.col] = target;
        } else if (type === 'sword_warrior') {
            const mgr = g.swordWarriorManager;
            const groups = mgr.findSwordWarriorFormationGroups(1) || [];
            const group = groups.find(gr => (gr.pieces || []).some(p => p.id === attacker.id));
            if (!group) return { type, ok: false, code: 'no_group', reason: '没找到剑兵成对数组（摆位不满足阵型）' };
            const positions = (mgr.getAttackPositions(group) || []).filter(p => !g.grid[p.row] || !g.grid[p.row][p.col]);
            if (!positions.length) return { type, ok: false, code: 'no_legal_cell', reason: '成对后没有可攻击格' };
            const spot = positions[0];
            g.grid[target.row][target.col] = null;
            target.row = spot.row;
            target.col = spot.col;
            g.grid[spot.row][spot.col] = target;
            cell = spot;
        } else if (managerName && !CONTEXT_UNITS.has(type)) {
            cell = pickLegalTargetCell(g, attacker, managerName, target);
            if (!cell) return { type, ok: false, code: 'no_legal_cell', reason: '规则上当前没有可攻击格（可能需要阵型/装填）' };
        } else {
            // 无专属管理器的兵种（民夫/盾兵）：攻击走统一伤害管线，任意相邻空格即可
            // 多格单位（床弩/象兵）周围 3x3 都被自己占着，放宽到距离 2
            for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
                const row = attacker.row + dr;
                const col = attacker.col + dc;
                if (row < 0 || row >= g.gridSizeY || col < 0 || col >= g.gridSizeX) continue;
                if (g.grid[row][col]) continue;
                g.grid[target.row][target.col] = null;
                target.row = row;
                target.col = col;
                g.grid[row][col] = target;
                cell = { row, col };
                break;
            }
            if (!cell) return { type, ok: false, code: 'no_legal_cell', reason: '周围没有空格' };
        }

        const hpBefore = target.health;
        const apBefore = g.playerManager.getActionPoints(1);
        const res = await dep.applyIntent(1, {
            type: 'attack',
            from: { row: attacker.row, col: attacker.col },
            target: { row: target.row, col: target.col }
        });
        const gained = target.health - hpBefore;
        const apSpent = apBefore - g.playerManager.getActionPoints(1);
        if (CONDITIONAL[type]) {
            const rejected = !res.ok && res.code === 'illegal_attack' && gained === 0 && apSpent === 0;
            return { type, ok: rejected, code: res.code, reason: '预期拒绝且不扣血、不扣 AP', detail: '规则正确拒绝：' + CONDITIONAL[type] };
        }
        const ok = res.ok && (type === 'healer' ? gained === 6 && apSpent === 1 : gained < 0);

        return {
            type,
            ok,
            code: res.ok ? 'ok' : res.code,
            reason: res.ok ? '未按预期改变生命值' : res.error,
            detail: ok ? `HP ${hpBefore}→${target.health}，AP ${apBefore}→${g.playerManager.getActionPoints(1)}` : ''
        };
    } finally { dep.dispose(); }
}

async function main() {
    console.log('\n权威引擎 · 兵种攻击覆盖体检\n' + '='.repeat(52));
    const rows = [];
    for (const type of UNIT_TYPES) {
        rows.push(await probe(type));
    }

    let supported = 0;
    let unsupported = 0;
    for (const row of rows) {
        if (row.ok) {
            supported++;
            console.log(`  ✅ ${row.type.padEnd(18)} ${row.detail}`);
        } else {
            unsupported++;
            const hint = NEEDS_PREP[row.type] ? `（${NEEDS_PREP[row.type]}）` : '';
            console.log(`  ⚠️  ${row.type.padEnd(18)} ${row.code}: ${row.reason}${hint}`);
        }
    }

    console.log('\n' + '─'.repeat(52));
    console.log(`预期结算或明确拒绝的兵种: ${supported} / ${UNIT_TYPES.length}`);
    if (unsupported > 0) {
        console.log(`待补兵种: ${rows.filter(r => !r.ok).map(r => r.type).join('、')}`);
    }
    process.exitCode = unsupported > 0 ? 1 : 0;
}

main().catch((err) => {
    console.error('体检异常终止:', err);
    process.exitCode = 1;
});
